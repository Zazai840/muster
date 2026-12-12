import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import type { Agent } from "../src/agents.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { runFleet } from "../src/fleet.ts";
import { inbox } from "../src/inbox.ts";
import { outputFor } from "../src/output.ts";
import { DEFAULT_CAPS, overCap, type Caps } from "../src/cap.ts";
import { changeSettings, DEFAULT_SETTINGS, notices, snapshot } from "../src/serve.ts";
import { fixtureRepo } from "./helpers.ts";

// Intent: "Settings holds a per-job and per-day cap; an agent over it is stopped and its result flagged as over its cost cap, counting tokens where a subscription reports no dollars."

const REPORT = "Title: feat: add it\n## Intent\ni\n## What changed\nc\n## Verified\nv\n## Risk\nlow\n## Not done\nn";
const NONE: Caps = { jobUsd: null, dayUsd: null, jobTokens: null, dayTokens: null };
const dollars = (n: number) => ({ cost_usd: n, input_tokens: 10, output_tokens: 10 });
const tokens = (n: number) => ({ cost_usd: null, input_tokens: n, output_tokens: 0 });

test("a job is over its cap in dollars when it has a price, and in tokens when it has none", () => {
  const caps = { ...NONE, jobUsd: 5, jobTokens: 1000 };
  assert.equal(overCap(caps, dollars(5), []), null, "exactly at the cap is not over");
  assert.match(overCap(caps, dollars(5.01), [])!, /^Over its cost cap: this job spent \$5\.01, over the \$5\.00 a job may cost\.$/);
  assert.match(overCap(caps, tokens(1500), [])!, /^Over its cost cap: this job used 1,500 tokens, over the 1,000 tokens a job may use\.$/);
  // 9,999 tokens next to a price: the price is the job's spend, so its tokens are not counted again.
  assert.equal(overCap(caps, { cost_usd: 1, input_tokens: 9999, output_tokens: 0 }, []), null);
  assert.equal(overCap(NONE, dollars(1e6), []), null, "a cap that is off never stops anyone");
});

test("a day is the sum of today's jobs, dollars with dollars and tokens with tokens", () => {
  const caps = { ...NONE, dayUsd: 10, dayTokens: 1000 };
  assert.match(overCap(caps, dollars(4), [dollars(4), dollars(3)])!, /today's agents spent \$11\.00, over the \$10\.00 a day may cost/);
  assert.equal(overCap(caps, dollars(4), [dollars(4), tokens(999_999)]), "Over its cost cap: today's agents used 999,999 tokens, over the 1,000 tokens a day may use.");
  assert.equal(overCap(caps, dollars(4), [dollars(3), tokens(900)]), null);
});

test("Settings keeps caps, a blank cap is off, and a value that is not a positive number is refused", () => {
  assert.deepEqual(DEFAULT_SETTINGS.caps, DEFAULT_CAPS);
  const next = changeSettings(DEFAULT_SETTINGS, { caps: { jobUsd: 2.5, dayTokens: null } });
  assert.deepEqual(next.caps, { ...DEFAULT_CAPS, jobUsd: 2.5, dayTokens: null });
  assert.throws(() => changeSettings(DEFAULT_SETTINGS, { caps: { jobUsd: 0 } }), /jobUsd/);
  assert.throws(() => changeSettings(DEFAULT_SETTINGS, { caps: { dayUsd: "5" } }), /dayUsd/);
});

async function run(goals: string[], caps: Caps, agent: Agent) {
  const fx = fixtureRepo([], { "muster.json": JSON.stringify({ gate: "true" }) });
  const store = new Store(join(fx.dir, ".muster", "muster.db"));
  const id = store.createRun("claude", 1, await currentCommit(fx.dir), goals);
  return { fx, store, id, go: () => runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, caps: () => caps }) };
}

const spender = (usage: { costUsd: number | null; inputTokens: number | null; outputTokens: number | null }, calls: string[] = []): Agent =>
  async (c) => {
    calls.push(c.goal);
    writeFileSync(join(c.cwd, `f${calls.length}.txt`), "x");
    return { summary: REPORT, ...usage };
  };

test("an agent never starts on a job already over its cap, and the job waits on the person with the reason", async () => {
  const calls: string[] = [];
  const { store, id, go } = await run(["add a thing"], { ...NONE, jobUsd: 5 }, spender({ costUsd: 1, inputTokens: 1, outputTokens: 1 }, calls));
  // A routed job arrives carrying what the routing call cost.
  store.update(store.tasks(id)[0].id, { cost_usd: 6 });
  await go();
  const t = store.tasks(id)[0];
  assert.equal(calls.length, 0, "the agent was not started");
  assert.equal(t.status, "needs-you");
  assert.equal(t.error, "Over its cost cap: this job spent $6.00, over the $5.00 a job may cost.");
  assert.equal(t.branch, null);
  assert.equal(outputFor(t)!.state, "needs-you");
  assert.equal(outputFor(t)!.note, `Flagged: ${t.error}`);
  assert.equal(inbox(store, id).flagged.length + inbox(store, id).ready.length, 0, "no proof, so nothing to merge");
  const team = snapshot(store, DEFAULT_SETTINGS).team[0];
  assert.equal(team.state, "Waits on you");
  assert.equal(team.overCap, t.error);
});

test("the day's cap stops the next job and flags the one that crossed it, dollars", async () => {
  const calls: string[] = [];
  const { store, id, go } = await run(["one", "two", "three"], { ...NONE, dayUsd: 5 }, spender({ costUsd: 3, inputTokens: 1, outputTokens: 1 }, calls));
  const before = snapshot(store, DEFAULT_SETTINGS);
  await go();
  const [one, two, three] = store.tasks(id);
  assert.equal(calls.length, 2, "the third job's agent never started");
  assert.deepEqual([one.status, two.status, three.status], ["done", "done", "needs-you"]);
  assert.equal(three.error, "Over its cost cap: today's agents spent $6.00, over the $5.00 a day may cost.");
  // The first stayed under the cap; the second crossed it while it ran and is flagged, not lost.
  const flags = Object.fromEntries([...inbox(store, id).flagged, ...inbox(store, id).ready].map((i) => [i.id, i.flag]));
  assert.equal(flags[one.id], undefined);
  assert.equal(flags[two.id], "Flagged: Over its cost cap: today's agents spent $6.00, over the $5.00 a day may cost.");
  // The stopped one is told to the person as a stuck-or-over-cap notice, not as a question.
  const after = snapshot(store, DEFAULT_SETTINGS);
  const n = notices(before, after).filter((x) => x.id === three.id);
  assert.deepEqual(n.map((x) => x.kind), ["stuck"]);
  assert.equal(n[0].text, `Flagged: ${three.error}`);
  assert.deepEqual(notices(before, snapshot(store, changeSettings(DEFAULT_SETTINGS, { notify: { stuck: false } }))).filter((x) => x.id === three.id), []);
});

test("a subscription that reports no dollars is capped on tokens", async () => {
  const calls: string[] = [];
  const { store, id, go } = await run(["one", "two", "three"], { ...NONE, dayTokens: 1000 }, spender({ costUsd: null, inputTokens: 500, outputTokens: 100 }, calls));
  await go();
  const t = store.tasks(id);
  assert.equal(calls.length, 2);
  assert.equal(t[2].status, "needs-you");
  assert.equal(t[2].error, "Over its cost cap: today's agents used 1,200 tokens, over the 1,000 tokens a day may use.");
});

test("with the caps off every job finishes", async () => {
  const { store, id, go } = await run(["one", "two"], NONE, spender({ costUsd: 1e6, inputTokens: 1e9, outputTokens: 1e9 }));
  await go();
  assert.deepEqual(store.tasks(id).map((t) => t.status), ["done", "done"]);
});

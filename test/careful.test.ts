import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import type { Agent, AgentCtx } from "../src/agents.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { runFleet } from "../src/fleet.ts";
import type { Facts } from "../src/checks.ts";
import { fixtureRepo } from "./helpers.ts";

// Intent: MUST-11 muster-careful-review - reviewer in a fresh space, auto-fix findings back to the builder with each fix reviewed
// on its own difference, one gate run read by the reviewer, ask-you findings wait for the person, nothing merges.
const REPORT = "Title: feat: add it\n## Intent\ni\n## What changed\nc\n## Verified\nv\n## Risk\nlow\n## Not done\nn";
const usage = { costUsd: 0.1, inputTokens: 1, outputTokens: 1 };
const put = (cwd: string, name: string, body: string) => (mkdirSync(join(cwd, name, ".."), { recursive: true }), writeFileSync(join(cwd, name), body));

interface Call { role?: string; goal: string; cwd: string; sawBuilderFile: boolean }

async function careful(files: Record<string, string>, reviews: string[], opts: { reviewAgent?: Agent; build?: (c: AgentCtx, n: number) => void } = {}) {
  const fx = fixtureRepo([], files);
  const store = new Store(join(fx.dir, ".muster", "muster.db"));
  const id = store.createRun("claude", 1, await currentCommit(fx.dir), ["careful: add a and b"]);
  const calls: Call[] = [];
  let builds = 0;
  let reviewN = 0;
  const builder: Agent = async (c) => {
    calls.push({ role: c.role, goal: c.goal, cwd: c.cwd, sawBuilderFile: existsSync(join(c.cwd, "a.txt")) });
    if (c.role === "review") return { summary: reviews[reviewN++] ?? "Verdict: pass", ...usage };
    opts.build ? opts.build(c, builds) : put(c.cwd, builds === 0 ? "a.txt" : "b.txt", "x");
    builds++;
    return { summary: REPORT, ...usage };
  };
  const agents = { other: opts.reviewAgent ?? builder };
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: builder, agents });
  const task = store.tasks(id)[0];
  return { fx, task, calls, facts: JSON.parse(task.facts!) as Facts };
}
const GATE = '{"gate":"true"}';

test("a clean review and a passing gate read by the reviewer pass the task; the reviewer works in a fresh space on the committed work", async () => {
  const r = await careful({ "muster.json": GATE }, ["Verdict: pass", "Verdict: pass"]);
  assert.equal(r.task.status, "done");
  assert.deepEqual([r.facts.review!.state, r.facts.review!.fixes], ["passed", 0]);
  assert.equal(r.facts.review!.commit, r.fx.git("rev-parse", r.task.branch!).trim());
  const reviews = r.calls.filter((c) => c.role === "review");
  assert.equal(reviews.length, 2, "one code review and one proof read");
  const builder = r.calls.find((c) => c.role === "code")!;
  assert.ok(reviews.every((c) => c.cwd !== builder.cwd && c.sawBuilderFile), "fresh space, holding the committed file");
  assert.match(reviews[0].goal, /\+\+\+ b\/a\.txt/);
  assert.match(reviews[1].goal, /state: passed, exit 0/);
});

test("auto-fix findings go back to the builder; the fix is reviewed on its own difference and the proof covers the fixed commit", async () => {
  const r = await careful({ "muster.json": GATE }, ["Verdict: changes\n- [auto-fix] a.txt: needs a b.txt beside it", "Verdict: pass", "Verdict: pass"]);
  assert.equal(r.task.status, "done");
  assert.equal(r.facts.review!.fixes, 1);
  const code = r.calls.filter((c) => c.role === "code");
  assert.match(code[1].goal, /a\.txt: needs a b\.txt beside it/);
  const reviews = r.calls.filter((c) => c.role === "review");
  assert.equal(reviews.length, 3);
  assert.match(reviews[1].goal, /\+\+\+ b\/b\.txt/);
  assert.doesNotMatch(reviews[1].goal, /a\.txt\n/, "the fix review reads only the fix's own difference");
  assert.equal(r.fx.git("rev-list", "--count", `${r.facts.review!.commit}`).trim(), "3", "init, the work, the fix");
  assert.equal(r.facts.review!.commit, r.fx.git("rev-parse", r.task.branch!).trim());
});

test("an ask-you finding leaves the task waiting for the person: no proof read, never done", async () => {
  const r = await careful({ "muster.json": GATE }, ["Verdict: pass\n- [ask-you] rename the old field, or keep it?"]);
  assert.equal(r.task.status, "needs-you");
  assert.deepEqual(r.facts.review!.askYou, ["rename the old field, or keep it?"]);
  assert.equal(r.calls.filter((c) => c.role === "review").length, 1);
  assert.equal(r.facts.gate.state, "passed", "the gate fact is still recorded");
});

test("findings that never clear fail the task after three fixes", async () => {
  const bad = "Verdict: changes\n- [auto-fix] a.txt: still wrong";
  const r = await careful({ "muster.json": GATE }, [bad, bad, bad, bad], { build: (c, n) => put(c.cwd, `f${n}.txt`, "x") });
  assert.equal(r.task.status, "failed");
  assert.equal(r.facts.review!.fixes, 3);
  assert.match(r.task.error!, /after 3 fixes/);
});

test("a failed gate or no gate never passes; a reviewer that edits a file or gives no verdict fails the review", async () => {
  const failedGate = await careful({ "muster.json": '{"gate":"exit 1"}' }, ["Verdict: pass"]);
  assert.equal(failedGate.task.status, "failed");
  assert.equal(failedGate.calls.filter((c) => c.role === "review").length, 1, "a failed gate needs no proof read");
  const noGate = await careful({}, ["Verdict: pass"]);
  assert.equal(noGate.task.status, "needs-you");
  assert.match(noGate.facts.review!.reason!, /no gate/);
  const silent = await careful({ "muster.json": GATE }, ["looks fine"]);
  assert.equal(silent.task.status, "failed");
  const editor: Agent = async (c) => (put(c.cwd, "a.txt", "tampered"), { summary: "Verdict: pass", ...usage });
  const tampered = await careful({ "muster.json": '{"gate":"true","reviewer":"other"}' }, [], { reviewAgent: editor });
  assert.equal(tampered.task.status, "failed");
  assert.match(tampered.task.error!, /changed files/);
});

test("muster.json names the reviewer agent; a proof read that says changes fails the task", async () => {
  const seen: string[] = [];
  const other: Agent = async (c) => (seen.push(c.role!), { summary: seen.length === 1 ? "Verdict: pass" : "Verdict: changes\n- [auto-fix] proof: empty", ...usage });
  const r = await careful({ "muster.json": '{"gate":"true","reviewer":"other"}' }, [], { reviewAgent: other });
  assert.deepEqual(seen, ["review", "review"]);
  assert.equal(r.task.status, "failed");
  assert.match(r.task.error!, /did not accept the gate run/);
});

test("a careful task that changes nothing is not passed", async () => {
  const r = await careful({ "muster.json": GATE }, [], { build: () => {} });
  assert.equal(r.task.status, "needs-you");
  assert.equal(r.calls.filter((c) => c.role === "review").length, 0);
});

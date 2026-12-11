import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import { fakeAgent, type Agent, type AgentCtx } from "../src/agents.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { runFleet } from "../src/fleet.ts";
import { approve, inbox, sendBack } from "../src/inbox.ts";
import { conflictFixer } from "../src/conflict.ts";
import { fixtureRepo } from "./helpers.ts";

const report = (n: string) => `Title: feat: ${n}\n## Intent\nPeople asked for ${n}.\n## What changed\nWrites shared.txt.\n## Verified\nRan the gate.\n## Risk\nlow\n## Not done\nnothing`;
const GATE = { "muster.json": JSON.stringify({ gate: "printf '# pass 5\\n# fail 0\\n'" }) };

/** One done result that wrote shared.txt, with the agent calls it saw kept for the tests to read. */
async function setup(verdict = "Verdict: pass") {
  const fx = fixtureRepo([], GATE);
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  const calls: AgentCtx[] = [];
  const agent: Agent = async (c) => {
    calls.push(c);
    if (c.role === "merge") return fakeAgent(c);
    if (c.role === "review") return { summary: verdict, costUsd: 0.01, inputTokens: 1, outputTokens: 1 };
    const note = /note: (.*)$/m.exec(c.brief ?? "")?.[1];
    writeFileSync(join(c.cwd, "shared.txt"), note ? `result\n${note}\n` : "result\n");
    return { summary: report(note ? "redo" : "first"), costUsd: 0.1, inputTokens: 1, outputTokens: 1, session: `s${calls.length}` };
  };
  const id = store.createRun("claude", 2, await currentCommit(fx.dir), ["write the shared file"]);
  const run = () => runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, agents: { claude: agent } });
  await run();
  return { fx, store, id, calls, agent, run, fixer: conflictFixer(store, { agents: { claude: agent } }) };
}

const conflictOnMain = (fx: ReturnType<typeof fixtureRepo>) => {
  writeFileSync(join(fx.dir, "shared.txt"), "main\n");
  fx.git("add", "-A");
  fx.git("commit", "-qm", "main writes shared.txt too");
};

// Intent: the captain's rule "Nothing should be merging by itself" - a forced conflict is fixed and reviewed only after Approve and merge, and lands under that approval.
test("a conflict is fixed by the same agent, the senior review agrees, and the merge lands under the one approval", async () => {
  const { fx, store, fixer, calls } = await setup();
  conflictOnMain(fx);
  const before = fx.git("rev-parse", "HEAD");
  assert.deepEqual(await approve(store, fx.dir, 1), { ok: false, error: "Couldn't merge task 1: a conflict. Nothing changed." }, "no fixer keeps the old refusal");
  assert.equal(fx.git("rev-parse", "HEAD"), before);

  assert.deepEqual(await approve(store, fx.dir, 1, fixer), { ok: true });
  assert.equal(readFileSync(join(fx.dir, "shared.txt"), "utf8"), "main\nresult\n");
  assert.equal(store.task(1)!.verdict, "merged");
  assert.equal(store.task(1)!.merging, null);
  assert.deepEqual(calls.filter((c) => c.role === "merge" || c.role === "review").map((c) => c.role), ["merge", "review"]);
  assert.match(calls.at(-1)!.goal, /Senior/, "the reviewer plays the Senior");
  assert.equal(fx.git("branch", "--list", "muster/*").trim(), "", "no fix branch is left behind");
  assert.equal(store.tasks(1).length, 1);
  store.close();
});

// Intent: A41/A71 - a review that does not agree leaves main untouched and the result returns to the Inbox with the reason as its first sentence.
test("a senior review that disagrees merges nothing and returns the result flagged with the reason first", async () => {
  const { fx, store, fixer } = await setup("Verdict: changes\n- [ask-you] both lines were kept but the order looks wrong");
  conflictOnMain(fx);
  const before = fx.git("rev-parse", "HEAD");
  const r = await approve(store, fx.dir, 1, fixer);
  assert.equal(r.ok, false);
  assert.equal(fx.git("rev-parse", "HEAD"), before, "main moved without an agreeing review");
  assert.equal(store.task(1)!.verdict, null);
  const [item] = inbox(store, 1).flagged;
  assert.equal(item.flag, "Flagged: the merge conflicted and the senior review did not agree with the fix: both lines were kept but the order looks wrong.");
  assert.ok(item.body.startsWith(item.flag!));
  assert.equal(fx.git("branch", "--list", "muster/*-fix").trim(), "");
  store.close();
});

// Intent: review finding - a review that says "changes" with only reject lines is not agreement, and the fix lands under the result's own title.
test("a changes verdict with only reject lines does not land the fix", async () => {
  const { fx, store, fixer } = await setup("Verdict: changes\n- [reject 1] not needed");
  conflictOnMain(fx);
  const before = fx.git("rev-parse", "HEAD");
  assert.equal((await approve(store, fx.dir, 1, fixer)).ok, false);
  assert.equal(fx.git("rev-parse", "HEAD"), before);
  store.close();
});

test("a landed fix carries the result's report title, like a clean merge, and a fix whose process died stops hiding the result", async () => {
  const { fx, store, fixer } = await setup();
  conflictOnMain(fx);
  assert.deepEqual(await approve(store, fx.dir, 1, fixer), { ok: true });
  assert.equal(fx.git("log", "-1", "--format=%s").trim(), "feat: first");
  store.update(1, { verdict: null, merging: "fixing|99999|never-started" });
  assert.equal(inbox(store, 1).ready.length, 1, "a dead owner does not hide the result");
  store.setMerging(1, "fixing");
  assert.equal(inbox(store, 1).ready.length, 0, "a live owner does");
  store.close();
});

// Intent: A41 - a fix that still has conflict markers never reaches review or main.
test("a fix that leaves conflict markers is refused before any review", async () => {
  const { fx, store, calls } = await setup();
  const sloppy: Agent = async (c) => (c.role === "merge" ? { summary: "done", costUsd: null, inputTokens: null, outputTokens: null } : fakeAgent(c));
  conflictOnMain(fx);
  const before = fx.git("rev-parse", "HEAD");
  const r = await approve(store, fx.dir, 1, conflictFixer(store, { agents: { claude: sloppy } }));
  assert.deepEqual(r, { ok: false, error: "Flagged: the merge conflicted and the agent left conflict markers in shared.txt." });
  assert.equal(fx.git("rev-parse", "HEAD"), before);
  assert.equal(calls.filter((c) => c.role === "review").length, 0);
  store.close();
});

// Intent: the goal - Send back: a note goes to the same agent kind on the result's branch in a fresh space, resuming its session; the result leaves the Inbox and returns only with new proof.
test("send back queues the note on the result's branch, resumes its session, and the redo returns with its own proof", async () => {
  const { fx, store, run, calls } = await setup();
  const head = fx.git("rev-parse", "HEAD");
  assert.equal(inbox(store, 1).ready.length, 1);
  assert.deepEqual(await sendBack(store, fx.dir, 1, "  "), { ok: false, error: "Say what to change: a send back needs a note." });
  assert.equal(inbox(store, 1).ready.length, 1, "an empty note changed nothing");

  const r = await sendBack(store, fx.dir, 1, "also say hello");
  assert.deepEqual(r, { ok: true, newId: 2 });
  assert.deepEqual(inbox(store, 1), { flagged: [], ready: [], mergedToday: 0 }, "the result leaves the Inbox and nothing is in it until proof returns");
  assert.equal(store.task(1)!.verdict, "sent-back");
  assert.equal(fx.git("rev-parse", "HEAD"), head, "sending back merged something");
  assert.deepEqual(await sendBack(store, fx.dir, 1, "again"), { ok: false, error: "task 1 is not in the inbox" });

  await run();
  const redo = calls.filter((c) => c.role === "code").at(-1)!;
  assert.equal(redo.resume, "s1", "the first agent's session is offered");
  assert.match(redo.brief!, /note: also say hello/);
  assert.equal(store.task(2)!.parent, 1);
  assert.equal(fx.git("show", "muster/r1-t2:shared.txt"), "result\nalso say hello\n", "built on the result's branch, not main");
  assert.equal(fx.git("branch", "--list", "muster/r1-t1").trim(), "", "the old branch is gone once the redo has its own");
  const box = inbox(store, 1);
  assert.deepEqual(box.ready.map((i) => i.id), [2]);
  assert.equal(await approve(store, fx.dir, 2).then((x) => x.ok), true);
  assert.equal(readFileSync(join(fx.dir, "shared.txt"), "utf8"), "result\nalso say hello\n");
  store.close();
});

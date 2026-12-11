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

async function careful(files: Record<string, string>, reviews: string[], opts: { reviewAgent?: Agent; build?: (c: AgentCtx, n: number) => string | void } = {}) {
  const fx = fixtureRepo([], files);
  const store = new Store(join(fx.dir, ".muster", "muster.db"));
  const id = store.createRun("claude", 1, await currentCommit(fx.dir), ["careful: add a and b"]);
  const calls: Call[] = [];
  let builds = 0;
  let reviewN = 0;
  const builder: Agent = async (c) => {
    calls.push({ role: c.role, goal: c.goal, cwd: c.cwd, sawBuilderFile: existsSync(join(c.cwd, "a.txt")) });
    if (c.role === "tests") return put(c.cwd, "test/held.test.mjs", 'import { test } from "node:test";\nimport { existsSync } from "node:fs";\ntest("a exists", () => { if (!existsSync("a.txt")) throw new Error("missing"); });\n'), { summary: "", ...usage };
    if (c.role === "review") return { summary: reviews[reviewN++] ?? "Verdict: pass", ...usage };
    const said = opts.build ? opts.build(c, builds) : put(c.cwd, builds === 0 ? "a.txt" : "b.txt", "x");
    builds++;
    return { summary: typeof said === "string" ? said : REPORT, ...usage };
  };
  const agents = { other: opts.reviewAgent ?? builder, codex: opts.reviewAgent ?? builder };
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: builder, agents });
  const task = store.tasks(id)[0];
  return { fx, task, calls, facts: JSON.parse(task.facts!) as Facts };
}
const GATE = '{"gate":"true","testCommand":"node --test"}';

test("a clean review and a passing gate read by the reviewer pass the task; the reviewer works in a fresh space on the committed work", async () => {
  const r = await careful({ "muster.json": GATE }, []);
  assert.equal(r.task.status, "done");
  assert.deepEqual([r.facts.review!.state, r.facts.review!.fixes], ["passed", 0]);
  assert.equal(r.facts.review!.commit, r.fx.git("rev-parse", r.task.branch!).trim());
  const reviews = r.calls.filter((c) => c.role === "review");
  assert.equal(reviews.length, 3, "the Senior, the Principal, then the proof read");
  const builder = r.calls.find((c) => c.role === "code")!;
  assert.ok(reviews.every((c) => c.cwd !== builder.cwd && c.sawBuilderFile), "fresh space, holding the committed file");
  assert.match(reviews[0].goal, /\+\+\+ b\/a\.txt/);
  assert.match(reviews[2].goal, /state: passed, exit 0/);
  assert.match(reviews[0].goal, /You are the Senior/);
  assert.match(reviews[1].goal, /You are the Principal/);
  assert.match(reviews[2].goal, /You are the Principal/);
});

test("auto-fix findings go back to the builder; the fix is reviewed on its own difference and the proof covers the fixed commit", async () => {
  const r = await careful({ "muster.json": GATE }, ["Verdict: changes\n- [auto-fix] a.txt: needs a b.txt beside it"]);
  assert.equal(r.task.status, "done");
  assert.equal(r.facts.review!.fixes, 1);
  const code = r.calls.filter((c) => c.role === "code");
  assert.match(code[1].goal, /a\.txt: needs a b\.txt beside it/);
  const reviews = r.calls.filter((c) => c.role === "review");
  assert.equal(reviews.length, 5, "two reviewers before the fix, two on the fix, one proof read");
  assert.match(reviews[2].goal, /\+\+\+ b\/b\.txt/);
  assert.doesNotMatch(reviews[2].goal, /a\.txt\n/, "the fix review reads only the fix's own difference");
  assert.equal(r.fx.git("rev-list", "--count", `${r.facts.review!.commit}`).trim(), "3", "init, the work, the fix");
  assert.equal(r.facts.review!.commit, r.fx.git("rev-parse", r.task.branch!).trim());
});

test("an ask-you finding leaves the task waiting for the person: no proof read, never done", async () => {
  const r = await careful({ "muster.json": GATE }, ["Verdict: pass\n- [ask-you] rename the old field, or keep it?"]);
  assert.equal(r.task.status, "needs-you");
  assert.deepEqual(r.facts.review!.askYou, ["rename the old field, or keep it?"]);
  assert.equal(r.calls.filter((c) => c.role === "review").length, 2, "no proof read");
  assert.equal(r.facts.gate.state, "passed", "the gate fact is still recorded");
});

test("findings that never clear fail the task after three fixes", async () => {
  const bad = "Verdict: changes\n- [auto-fix] a.txt: still wrong";
  const r = await careful({ "muster.json": GATE }, [bad, "Verdict: pass", bad, "Verdict: pass", bad, "Verdict: pass", bad], { build: (c, n) => put(c.cwd, `f${n}.txt`, "x") });
  assert.equal(r.task.status, "failed");
  assert.equal(r.facts.review!.fixes, 3);
  assert.match(r.task.error!, /after 3 fixes/);
});

test("a failed gate or no gate never passes; a reviewer that edits a file or gives no verdict fails the review", async () => {
  const failedGate = await careful({ "muster.json": '{"gate":"exit 1"}' }, []);
  assert.equal(failedGate.task.status, "needs-you");
  assert.match(failedGate.facts.review!.reason!, /gate failed/);
  assert.equal(failedGate.calls.filter((c) => c.role === "review").length, 2, "a failed gate needs no proof read");
  const noGate = await careful({}, []);
  assert.equal(noGate.task.status, "needs-you");
  assert.match(noGate.facts.review!.reason!, /no gate/);
  const silent = await careful({ "muster.json": GATE }, ["looks fine"]);
  assert.equal(silent.task.status, "failed");
  const silentPrincipal = await careful({ "muster.json": GATE }, ["Verdict: pass", "looks fine"]);
  assert.equal(silentPrincipal.task.status, "failed");
  const editor: Agent = async (c) => (put(c.cwd, "a.txt", "tampered"), { summary: "Verdict: pass", ...usage });
  const tampered = await careful({ "muster.json": '{"gate":"true","roles":{"senior":"other"}}' }, [], { reviewAgent: editor });
  assert.equal(tampered.task.status, "failed");
  assert.match(tampered.task.error!, /changed files or gave/);
});

test("muster.json names the agent for a role; a Principal proof read that says changes fails the task", async () => {
  const seen: string[] = [];
  const other: Agent = async (c) => (seen.push(c.role!), { summary: seen.length === 1 ? "Verdict: pass" : "Verdict: changes\n- [auto-fix] proof: empty", ...usage });
  const r = await careful({ "muster.json": '{"gate":"true","roles":{"principal":"other"}}' }, [], { reviewAgent: other });
  assert.deepEqual(seen, ["review", "review"]);
  assert.equal(r.task.status, "needs-you");
  assert.match(r.facts.review!.reason!, /did not accept the gate run/);
});

test("a careful task that changes nothing is not passed", async () => {
  const r = await careful({ "muster.json": GATE }, [], { build: () => {} });
  assert.equal(r.task.status, "needs-you");
  assert.equal(r.calls.filter((c) => c.role === "review").length, 0);
});

test("the Principal sees the Senior's findings numbered and can reject one; the Senior never sees the Principal's work", async () => {
  const senior = "Verdict: changes\n- [auto-fix] a.txt: rename it\n- [ask-you] drop b?";
  const r = await careful({ "muster.json": GATE }, [senior, "Verdict: changes\n- [reject 1] renaming is not asked for\n- [reject 2] out of scope"]);
  const reviews = r.calls.filter((c) => c.role === "review");
  assert.doesNotMatch(reviews[0].goal, /Senior's findings/);
  assert.match(reviews[1].goal, /1\. a\.txt: rename it\n2\. drop b\?/);
  assert.equal(r.task.status, "done", "both findings were rejected, so no fix and no question remain");
  assert.equal(r.facts.review!.fixes, 0);
});

test("the Junior is told who reviewed it and may dispute a finding in its report; the Principal's own findings also go to the Junior", async () => {
  const r = await careful({ "muster.json": GATE }, ["Verdict: pass", "Verdict: changes\n- [auto-fix] a.txt: add b.txt too"]);
  const fix = r.calls.filter((c) => c.role === "code")[1];
  assert.match(fix.goal, /The Senior and the Principal reviewed your work/);
  assert.match(fix.goal, /a\.txt: add b\.txt too/);
  assert.match(fix.goal, /You are the Junior.*under Not done/);
});

test("a question raised while reading the proof is kept and the task waits for the person, never done", async () => {
  const r = await careful({ "muster.json": GATE }, ["Verdict: pass", "Verdict: pass", "Verdict: pass\n- [ask-you] ship it without the migration?"]);
  assert.equal(r.task.status, "needs-you");
  assert.deepEqual(r.facts.review!.askYou, ["ship it without the migration?"]);
});

test("every role's prompt carries the repository rules for its own agent, and the fix prompt asks for no report", async () => {
  const r = await careful({ "muster.json": GATE, "AGENTS.md": "RULE: tabs only" }, ["Verdict: changes\n- [auto-fix] a.txt: fix it"]);
  const prompts = r.calls.filter((c) => c.role !== "tests").map((c) => [c.role, c.goal] as const);
  assert.equal(prompts.length, 7);
  assert.ok(prompts.every(([, g]) => /RULE: tabs only/.test(g)), "builder, Senior, Principal, fix and proof prompts");
  assert.doesNotMatch(r.calls.filter((c) => c.role === "code")[1].goal, /same report/);
});

test("a Junior that disputes every finding and changes nothing leaves the task waiting, with its dispute shown; its fix report is what the next reviewer reads", async () => {
  let builds = 0;
  const r = await careful({ "muster.json": GATE }, ["Verdict: changes\n- [auto-fix] a.txt: wrong name"], {
    build: (c) => { if (builds++ === 0) put(c.cwd, "a.txt", "x"); },
  });
  assert.equal(r.task.status, "needs-you");
  assert.match(r.facts.review!.askYou[0], /The Junior disputes the findings and changed nothing: Title: feat: add it/);
  const fix = r.calls.filter((c) => c.role === "code")[1];
  assert.match(fix.goal, /## Intent/, "the fix prompt asks for a report");
});

test("the fix round's report reaches the next review", async () => {
  const r = await careful({ "muster.json": GATE }, ["Verdict: changes\n- [auto-fix] a.txt: needs b"], {
    build: (c, n) => (put(c.cwd, n === 0 ? "a.txt" : "b.txt", "x"), n === 0 ? REPORT : "Title: fix: add the b file\n## Intent\ni"),
  });
  const second = r.calls.filter((c) => c.role === "review")[2];
  assert.match(second.goal, /--- The Junior's report ---\nTitle: fix: add the b file/);
});

test("roles apply to Careful tasks only: a default task builds with the run's agent even when muster.json names a Junior", async () => {
  const fx = fixtureRepo([], { "muster.json": '{"roles":{"junior":"other"}}' });
  const store = new Store(join(fx.dir, ".muster", "muster.db"));
  const id = store.createRun("claude", 1, await currentCommit(fx.dir), ["add a"]);
  const who: string[] = [];
  const mk = (n: string): Agent => async (c) => (who.push(n), put(c.cwd, "a.txt", "x"), { summary: REPORT, ...usage });
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: mk("run"), agents: { other: mk("other") } });
  assert.deepEqual(who, ["run"]);
});

test("the first build gets the rules chosen for the Junior's own agent, not the run's", async () => {
  const seen: string[] = [];
  const codex: Agent = async (c) => (c.role === "review" ? { summary: "Verdict: pass", ...usage } : (seen.push(c.goal), put(c.cwd, "a.txt", "x"), { summary: REPORT, ...usage }));
  const cfg = '{"gate":"true","roles":{"junior":"codex"}}';
  await careful({ "muster.json": cfg, "AGENTS.md": "RULE: tabs only" }, [], { reviewAgent: codex });
  await careful({ "muster.json": cfg, "CLAUDE.md": "RULE: claude file" }, [], { reviewAgent: codex });
  assert.doesNotMatch(seen[0], /RULE:/, "codex reads AGENTS.md itself, so the prompt must not repeat it");
  assert.match(seen[1], /RULE: claude file/, "codex does not read CLAUDE.md");
});

// Intent: captain's answer on the MUST-13 review - always wait for the person when no held-out tests ran.
test("a Careful task whose review passed but ran no held-out tests waits for the person, never done", async () => {
  const r = await careful({ "muster.json": '{"gate":"true"}' }, []);
  assert.equal(r.task.status, "needs-you");
  assert.equal(r.facts.review!.state, "needs-you");
  assert.match(r.facts.review!.reason!, /no held-out tests ran \(no testCommand in muster\.json\)/);
});

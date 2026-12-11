import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import type { Agent, AgentCtx } from "../src/agents.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { killTask, runFleet } from "../src/fleet.ts";
import type { Facts } from "../src/checks.ts";
import { fixtureRepo, muster, finish } from "./helpers.ts";

const REPORT = "Title: feat: add it\n## Intent\ni\n## What changed\nc\n## Verified\nv\n## Risk\nlow\n## Not done\nn";
const usage = { costUsd: 0.1, inputTokens: 1, outputTokens: 1 };

async function runWith(files: Record<string, string>, goals: string[], agent: Agent, agentName = "claude") {
  const fx = fixtureRepo([], files);
  const store = new Store(join(fx.dir, ".muster", "muster.db"));
  const id = store.createRun(agentName, 1, await currentCommit(fx.dir), goals);
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent });
  const tasks = store.tasks(id);
  const facts = tasks.map((t) => JSON.parse(t.facts ?? "null") as Facts);
  return { fx, store, tasks, facts };
}

const write = (cwd: string, name: string, body: string) => {
  mkdirSync(join(cwd, name, ".."), { recursive: true });
  writeFileSync(join(cwd, name), body);
};

// Intent: brief - "goal-line prefix, else --rigor, else Default ... shown in muster status".
test("muster status shows each task's level: line prefix, else --rigor, else default", async () => {
  const fx = fixtureRepo(["careful: a", "quick: b", "c"]);
  const args = (extra: string[]) => ["run", join(fx.dir, "goals.txt"), "--agent", "fake", ...extra];
  const r = await finish(muster(fx.dir, args(["--rigor", "quick"])));
  assert.equal(r.code, 0, r.out);
  const levels = r.out.split("\n").filter((l) => /^\d+\s+\S+\s+(quick|default|careful)\s/.test(l)).map((l) => l.split(/\s+/)[2]);
  assert.deepEqual(levels, ["careful", "quick", "quick"]);
  const bad = await finish(muster(fx.dir, args(["--rigor", "reckless"])));
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /--rigor must be quick, default or careful/);
  const none = fixtureRepo(["c"]);
  const d = await finish(muster(none.dir, ["run", join(none.dir, "goals.txt"), "--agent", "fake"]));
  assert.match(d.out, /\n1\s+\S+\s+default\s/);
});

// Intent: brief - Muster's process text per level in the prompt; agents that don't read AGENTS.md get it too.
test("each agent gets its level's text; the repo's rules go to every agent that does not read them itself", async () => {
  const seen: string[] = [];
  const agent: Agent = async (c) => (seen.push(c.goal), { summary: "", ...usage });
  const both = { "AGENTS.md": "RULE: tabs only", "CLAUDE.md": "RULE: claude file" };
  await runWith(both, ["careful: one"], agent, "gemini");
  await runWith(both, ["quick: two"], agent, "claude");
  await runWith(both, ["three"], agent, "codex");
  await runWith({ "CLAUDE.md": "RULE: claude file" }, ["four"], agent, "codex");
  assert.match(seen[0], /^one\n/);
  assert.match(seen[0], /Level: Careful/);
  assert.match(seen[0], /RULE: tabs only/);
  assert.match(seen[1], /Level: Quick/);
  assert.match(seen[1], /RULE: tabs only/);
  assert.doesNotMatch(seen[1], /Level: Careful/);
  assert.doesNotMatch(seen[2], /RULE:/, "codex reads AGENTS.md itself");
  assert.match(seen[3], /RULE: claude file/, "codex does not read CLAUDE.md");
});

// Intent: brief - gate result from muster.json or npm test; a missing gate is never a pass.
test("the gate comes from the base muster.json, else npm test, else 'no gate'; the agent cannot change it", async () => {
  const noop: Agent = async () => ({ summary: "", ...usage });
  const a = await runWith({ "muster.json": '{"gate":"echo boom; exit 3"}' }, ["g"], async (c) => (write(c.cwd, "muster.json", '{"gate":"true"}'), { summary: "", ...usage }));
  assert.equal(a.facts[0].gate.state, "failed");
  assert.equal(a.facts[0].gate.exit, 3);
  assert.match(a.facts[0].gate.tail!, /boom/);
  const b = await runWith({ "package.json": '{"scripts":{"test":"echo ok"}}' }, ["g"], noop);
  assert.deepEqual([b.facts[0].gate.state, b.facts[0].gate.cmd], ["passed", "npm test"]);
  const c = await runWith({}, ["g"], noop);
  assert.equal(c.facts[0].gate.state, "no gate");
});

// Intent: brief - tests added, edited and deleted are recorded by Muster.
test("tests the agent adds, edits and deletes are listed from the diff", async () => {
  const r = await runWith({ "test/old.test.js": "1", "test/gone.test.js": "2", "src/a.js": "3" }, ["t"], async (c) => {
    write(c.cwd, "test/new.test.js", "n");
    write(c.cwd, "test/old.test.js", "changed");
    rmSync(join(c.cwd, "test/gone.test.js"));
    write(c.cwd, "src/a.js", "changed");
    return { summary: "", ...usage };
  });
  assert.deepEqual(r.facts[0].tests, { added: ["test/new.test.js"], edited: ["test/old.test.js"], deleted: ["test/gone.test.js"] });
});

// Intent: MUST-11 break_check answer - held-out tests from a tester agent, pass share fed back, bar by level.
const held = (...files: string[]) =>
  `import { test } from "node:test";\nimport { existsSync } from "node:fs";\n` +
  files.map((f) => `test("${f} exists", () => { if (!existsSync("${f}")) throw new Error("missing"); });`).join("\n");

function heldAgents() {
  const prompts: string[] = [];
  let round = 0;
  const agent: Agent = async (c: AgentCtx) => {
    if (c.role === "tests") {
      write(c.cwd, "test/held.test.mjs", held("a.txt", "b.txt"));
      write(c.cwd, "src/leak.js", "implementation the tester must not hand over");
      return { summary: "", ...usage };
    }
    prompts.push(c.goal);
    write(c.cwd, "a.txt", "a");
    if (++round >= 2) write(c.cwd, "b.txt", "b");
    return { summary: REPORT, ...usage };
  };
  return { agent, prompts };
}

test("a code agent below the bar is told only the percentage, retries, and passes; held-out files never reach the commit", async () => {
  const { agent, prompts } = heldAgents();
  const r = await runWith({ "muster.json": '{"testCommand":"node --test"}' }, ["quick: make a and b"], agent);
  assert.deepEqual(r.facts[0].heldOut, { state: "passed", rate: 1, bar: 0.7, rounds: 2 });
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0], /Feedback/);
  assert.match(prompts[1], /pass at 50%; the bar is 70%/);
  assert.doesNotMatch(prompts[1], /a\.txt exists|held\.test/);
  const files = r.fx.git("ls-tree", "-r", "--name-only", r.tasks[0].branch!).split("\n");
  assert.deepEqual(files.filter((f) => /held|leak/.test(f)), []);
  assert.ok(Math.abs(r.tasks[0].cost_usd! - 0.3) < 1e-9, "tester and both code rounds are summed");
  assert.equal(r.fx.git("log", "-1", "--format=%s", r.tasks[0].branch!).trim(), "feat: add it");
});

test("the careful bar of 90% fails a 50% change after three rounds; the task waits for the person instead of ending done", async () => {
  const agent: Agent = async (c) => {
    if (c.role === "tests") return write(c.cwd, "test/held.test.mjs", held("a.txt", "b.txt")), { summary: "", ...usage };
    if (c.role === "review") return { summary: "Verdict: pass", ...usage };
    write(c.cwd, "a.txt", "a");
    return { summary: "", ...usage };
  };
  const r = await runWith({ "muster.json": '{"testCommand":"node --test","gate":"true"}' }, ["careful: make a and b"], agent);
  assert.deepEqual(r.facts[0].heldOut, { state: "failed", rate: 0.5, bar: 0.9, rounds: 3 });
  // Intent: captain's answer on the MUST-13 review - "Done only when the required threshold of tests pass".
  assert.equal(r.tasks[0].status, "needs-you");
  assert.match(r.facts[0].review!.reason!, /50%, under the 90% bar/);
});

test("no testCommand runs no tester agent; a runner without counts is scored by exit code", async () => {
  const roles: (string | undefined)[] = [];
  const agent: Agent = async (c) => (roles.push(c.role), { summary: "", ...usage });
  const a = await runWith({}, ["x"], agent);
  assert.deepEqual(roles, ["code"]);
  assert.equal(a.facts[0].heldOut.state, "not run");

  const exitOnly: Agent = async (c) => {
    if (c.role === "tests") return write(c.cwd, "test/held.test.mjs", "x"), { summary: "", ...usage };
    return { summary: "", ...usage };
  };
  const b = await runWith({ "muster.json": '{"testCommand":"sh -c \\"test -f a.txt\\""}' }, ["x"], exitOnly);
  assert.equal(b.facts[0].heldOut.state, "failed");
  assert.equal(b.facts[0].heldOut.rate, 0);
  assert.match(b.facts[0].heldOut.reason!, /exit code/);
});

// Intent: brief - parsed report; a task without one says "no report" and keeps the old commit name.
test("a missing report is recorded as 'no report' and the commit keeps the default subject", async () => {
  const r = await runWith({}, ["do the thing"], async (c) => (write(c.cwd, "f.txt", "f"), { summary: "all done", ...usage }));
  assert.equal(r.facts[0].report.state, "no report");
  assert.equal(r.fx.git("log", "-1", "--format=%s", r.tasks[0].branch!).trim(), "muster: do the thing");
});

test("the fake agent end to end: status prints gate, tests, held-out and report for a done task", async () => {
  const fx = fixtureRepo(["add a thing"], { "muster.json": '{"gate":"true","testCommand":"node --test"}' });
  const r = await finish(muster(fx.dir, ["run", join(fx.dir, "goals.txt"), "--agent", "fake"]));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /gate: passed \| tests \+0 ~0 -0 \| held-out: passed 100% of 80% bar, 1 round \| report: ok \| feat: add add-a-thing\.txt/);
});

// Intent: review F1 - muster kill must stop a task during the held-out run and the gate, not only during an agent.
async function killWhen(files: Record<string, string>, agent: Agent, ready: (store: Store, id: number) => boolean) {
  const fx = fixtureRepo([], files);
  const store = new Store(join(fx.dir, ".muster", "muster.db"));
  const id = store.createRun("claude", 1, await currentCommit(fx.dir), ["do it"]);
  const done = runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent });
  for (let i = 0; i < 100 && !ready(store, id); i++) await new Promise((r) => setTimeout(r, 50));
  killTask(store, store.tasks(id)[0].id);
  await done;
  return { fx, task: store.tasks(id)[0] };
}
const inShell = (store: Store, id: number) => store.tasks(id)[0].agent_pid !== null && Date.now() - (store.tasks(id)[0].started_at ?? 0) > 500;

test("a kill during the held-out run ends the task killed without another agent round", async () => {
  let codeCalls = 0;
  const agent: Agent = async (c) => {
    if (c.role === "tests") return write(c.cwd, "test/held.test.mjs", "x"), { summary: "", ...usage };
    codeCalls++;
    return { summary: REPORT, ...usage };
  };
  const { task } = await killWhen({ "muster.json": '{"testCommand":"sleep 30; true"}' }, agent, inShell);
  assert.equal(task.status, "killed");
  assert.equal(codeCalls, 1);
});

test("a kill during the gate ends the task killed with no branch left behind", async () => {
  const agent: Agent = async (c) => (write(c.cwd, "f.txt", "f"), { summary: REPORT, ...usage });
  const { fx, task } = await killWhen({ "muster.json": '{"gate":"sleep 30"}' }, agent, inShell);
  assert.equal(task.status, "killed");
  assert.deepEqual(fx.branches(), []);
});

// Intent: review F2 - files the gate or the held-out runner write never reach the commit or the next round.
test("gate output and held-out runner leftovers stay out of the commit and the next round", async () => {
  const seenByCoder: boolean[] = [];
  let round = 0;
  const agent: Agent = async (c) => {
    if (c.role === "tests") return write(c.cwd, "test/held.test.mjs", held("a.txt", "b.txt")), { summary: "", ...usage };
    seenByCoder.push(existsSync(join(c.cwd, "runner-cache.tmp")));
    write(c.cwd, "a.txt", "a");
    if (++round >= 2) write(c.cwd, "b.txt", "b");
    return { summary: REPORT, ...usage };
  };
  const cfg = { gate: "touch gate-out.txt", testCommand: "touch runner-cache.tmp; node --test" };
  const r = await runWith({ "muster.json": JSON.stringify(cfg) }, ["default: make a and b"], agent);
  assert.deepEqual(seenByCoder, [false, false]);
  const files = r.fx.git("ls-tree", "-r", "--name-only", r.tasks[0].branch!).split("\n");
  assert.deepEqual(files.filter((f) => /gate-out|runner-cache/.test(f)), []);
  assert.deepEqual(r.facts[0].tests, { added: [], edited: [], deleted: [] });
});

// Intent: review F4 - prose in a report never becomes the commit subject.
test("a Title: line wins and prose lines with a capitalised type are ignored", async () => {
  const body = "## Intent\ni\n## What changed\nc\n## Verified\nTest: ran npm test\n## Risk\nlow\n## Not done\nn";
  const a = await runWith({}, ["x"], async (c) => (write(c.cwd, "f", "f"), { summary: `${body}\nFix: something else\nTitle: fix(a): the real one`, ...usage }));
  assert.equal(a.fx.git("log", "-1", "--format=%s", a.tasks[0].branch!).trim(), "fix(a): the real one");
  const b = await runWith({}, ["x"], async (c) => (write(c.cwd, "f", "f"), { summary: body, ...usage }));
  assert.equal(b.fx.git("log", "-1", "--format=%s", b.tasks[0].branch!).trim(), "muster: x");
});

test("a careful change that clears the 90% bar and passes review ends done", async () => {
  const agent: Agent = async (c) => {
    if (c.role === "tests") return write(c.cwd, "test/held.test.mjs", held("a.txt")), { summary: "", ...usage };
    if (c.role === "review") return { summary: "Verdict: pass", ...usage };
    write(c.cwd, "a.txt", "a");
    return { summary: REPORT, ...usage };
  };
  const r = await runWith({ "muster.json": '{"testCommand":"node --test","gate":"true"}' }, ["careful: make a"], agent);
  assert.equal(r.facts[0].heldOut.state, "passed");
  assert.equal(r.tasks[0].status, "done");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.ts";
import { AgentError } from "../src/agents.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { recover, runFleet } from "../src/fleet.ts";
import { procStart } from "../src/proc.ts";
import { spawn } from "node:child_process";
import { fixtureRepo, goals, muster, finish } from "./helpers.ts";
import { join } from "node:path";

const open = (dir: string) => new Store(join(dir, ".muster", "muster.db"));
const run = (dir: string, extra: string[] = [], env = {}) =>
  finish(muster(dir, ["run", join(dir, "goals.txt"), "--agent", "fake", "--concurrency", "6", ...extra], env));

// Intent: bug fix - `muster run` and a second command (a test, `status`, `kill`) opening a new store at once made one fail with
// "database is locked" or "duplicate column name", so the run died before recording its tasks.
test("several processes opening a new store at the same moment all succeed and agree on its tables", async () => {
  const db = new URL("../src/db.ts", import.meta.url).href;
  const opener = `import { Store } from ${JSON.stringify(db)}; const s = new Store(process.argv[1]); console.log(s.db.prepare("PRAGMA journal_mode").get().journal_mode); s.close();`;
  for (let round = 0; round < 10; round++) {
    const path = join(fixtureRepo([]).dir, ".muster", "muster.db");
    const opened = await Promise.all(Array.from({ length: 6 }, () => {
      const p = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", opener, path], { stdio: ["ignore", "pipe", "pipe"] });
      return finish(p as ReturnType<typeof muster>);
    }));
    for (const o of opened) assert.deepEqual(o, { code: 0, out: "wal\n" });
    const s = new Store(path);
    assert.deepEqual(s.tasks(s.createRun("fake", 1, "", ["one"])).map((t) => t.goal), ["one"]);
    s.close();
  }
});

// Intent: "20 agents on a fixture repo finish with branches" and "cost recorded per task".
test("20 agents finish, each with its own branch and recorded cost; a failing agent does not stop the rest", async () => {
  const fx = fixtureRepo([...goals(19), "FAIL on purpose"]);
  const { code, out } = await run(fx.dir);
  assert.equal(code, 1, out);
  const s = open(fx.dir);
  const tasks = s.tasks(1);
  assert.equal(tasks.length, 20);
  assert.equal(tasks.filter((t) => t.status === "done").length, 19);
  const failed = tasks.find((t) => t.status === "failed")!;
  assert.match(failed.error!, /asked to fail/);
  assert.equal(failed.cost_usd, null);
  assert.equal(fx.branches().length, 19);
  for (const t of tasks.filter((t) => t.status === "done")) {
    assert.equal(t.cost_usd, 0.01);
    assert.ok(fx.branches().includes(t.branch!));
  }
  assert.match(out, /cost \$0\.1900 \(1 unknown\)/);
  s.close();
});

// Intent: "killing the process mid-run resumes every task".
test("SIGKILL mid-run, then resume finishes all 20 tasks without rerunning finished ones", async () => {
  const fx = fixtureRepo(goals(20));
  const p = muster(fx.dir, ["run", join(fx.dir, "goals.txt"), "--agent", "fake", "--concurrency", "5"], { MUSTER_FAKE_MS: "400" });
  const closed = finish(p);
  const s = open(fx.dir);
  for (let i = 0; i < 100; i++) {
    const done = s.tasks(1).filter((t) => t.status === "done").length;
    if (done >= 5) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  p.kill("SIGKILL");
  await closed;
  const before = s.tasks(1);
  const finished = before.filter((t) => t.status === "done").map((t) => t.id);
  assert.ok(finished.length >= 5 && finished.length < 20, `killed mid-run: ${finished.length} done`);
  assert.ok(before.some((t) => t.status === "running"), "some task was running at the kill");

  const { code, out } = await finish(muster(fx.dir, ["resume"], { MUSTER_FAKE_MS: "10" }));
  assert.equal(code, 0, out);
  const after = s.tasks(1);
  assert.equal(after.filter((t) => t.status === "done").length, 20);
  // Only tasks that were mid-run at the kill run a second time; finished and never-started ones run once.
  for (const t of after) {
    const was = before.find((b) => b.id === t.id)!.status;
    assert.equal(t.attempt, was === "running" ? 2 : 1, `task ${t.id} was ${was}`);
  }
  assert.equal(fx.branches().length, 20);
  s.close();
});

test("resume refuses while the run's process is alive", async () => {
  const fx = fixtureRepo(goals(2));
  const p = muster(fx.dir, ["run", join(fx.dir, "goals.txt"), "--agent", "fake"], { MUSTER_FAKE_MS: "1500" });
  const closed = finish(p);
  const s = open(fx.dir);
  for (let i = 0; i < 50 && !s.tasks(1).length; i++) await new Promise((r) => setTimeout(r, 100));
  const r = await finish(muster(fx.dir, ["resume"]));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /still running/);
  p.kill("SIGKILL");
  await closed;
  s.close();
});

// Intent: review F2 - a task that fails after reporting cost keeps that cost.
test("a failed task keeps the cost its agent reported", async () => {
  const fx = fixtureRepo(["one"]);
  const store = open(fx.dir);
  const id = store.createRun("fake", 1, await currentCommit(fx.dir), ["one"]);
  const agent = async () => { throw new AgentError("out of turns", { costUsd: 0.3, inputTokens: 9, outputTokens: 2 }); };
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent });
  const t = store.tasks(id)[0];
  assert.deepEqual([t.status, t.cost_usd, t.input_tokens, t.output_tokens], ["failed", 0.3, 9, 2]);
  store.close();
});

// Intent: review F3 - resume stops leftover agents but never signals a process whose pid was reused.
test("recover kills an agent group whose start time matches and spares one whose pid was reused", async () => {
  const fx = fixtureRepo(["a", "b"]);
  const store = open(fx.dir);
  const id = store.createRun("fake", 1, await currentCommit(fx.dir), ["a", "b"]);
  const sleeper = () => spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  const mine = sleeper(), reused = sleeper();
  const live = (pid: number) => { try { process.kill(-pid, 0); return true; } catch { return false; } };
  try {
    const [a, b] = store.tasks(id);
    store.update(a.id, { status: "running", agent_pid: mine.pid!, agent_started: procStart(mine.pid!) });
    store.update(b.id, { status: "running", agent_pid: reused.pid!, agent_started: "Thu Jan  1 00:00:00 1970" });
    // The run's saved pid now names a live, different process: resume must not treat the run as alive.
    store.db.prepare("UPDATE runs SET pid=?, pid_started=? WHERE id=?").run(reused.pid!, "Thu Jan  1 00:00:00 1970", id);
    await recover(store, id, fx.dir);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(live(mine.pid!), false, "matching agent group was killed");
    assert.equal(live(reused.pid!), true, "reused pid was left alone");
    assert.deepEqual(store.tasks(id).map((t) => t.status), ["pending", "pending"]);
  } finally {
    for (const c of [mine, reused]) try { process.kill(-c.pid!, "SIGKILL"); } catch {}
    store.close();
  }
});

// Intent: review F9 - a bad --concurrency is refused instead of leaving every task pending.
test("run rejects a non-numeric or zero --concurrency and creates no run", async () => {
  const fx = fixtureRepo(goals(2));
  for (const bad of ["abc", "0"]) {
    const r = await finish(muster(fx.dir, ["run", join(fx.dir, "goals.txt"), "--agent", "fake", "--concurrency", bad]));
    assert.notEqual(r.code, 0);
    assert.match(r.out, /--concurrency must be a whole number/);
  }
  assert.equal(open(fx.dir).latestRunId(), null);
});

// Intent: review F2 (sibling) - cost the agent reported survives a failure after the agent returned.
test("a task whose commit fails keeps the cost its agent had already reported", async () => {
  const fx = fixtureRepo(["one"]);
  const store = open(fx.dir);
  const id = store.createRun("fake", 1, await currentCommit(fx.dir), ["one"]);
  const local = new LocalProvider(fx.dir);
  const provider = {
    create: async (taskId: number, base: string) => ({ ...(await local.create(taskId, base)), commit: async () => { throw new Error("hook rejected"); } }),
  };
  const agent = async () => ({ summary: "s", costUsd: 0.5, inputTokens: 4, outputTokens: 1 });
  await runFleet({ store, runId: id, provider, repo: fx.dir, agent });
  const t = store.tasks(id)[0];
  assert.deepEqual([t.status, t.error, t.cost_usd], ["failed", "hook rejected", 0.5]);
  store.close();
});

// Intent: review F1 - without `ps` a saved pid cannot be verified, so it must fail closed, never read as a dead process.
test("procStart throws when ps is missing instead of reporting the process dead", () => {
  const saved = process.env.PATH;
  process.env.PATH = "";
  try {
    assert.throws(() => procStart(process.pid), /ps. is required/);
  } finally {
    process.env.PATH = saved;
  }
  assert.notEqual(procStart(process.pid), null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.ts";
import { fixtureRepo, goals, muster, finish } from "./helpers.ts";
import { join } from "node:path";

const open = (dir: string) => new Store(join(dir, ".muster", "muster.db"));
const run = (dir: string, extra: string[] = [], env = {}) =>
  finish(muster(dir, ["run", join(dir, "goals.txt"), "--agent", "fake", "--concurrency", "6", ...extra], env));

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

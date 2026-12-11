import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { runFleet } from "../src/fleet.ts";
import { fixtureRepo, muster, finish } from "./helpers.ts";

const homeDir = () => mkdtempSync(join(tmpdir(), "muster-home-"));
const cli = (home: string, args: string[]) => finish(muster(home, args, { MUSTER_HOME: home }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Intent: MUST-8 spec part 1 - project add/list/set/remove; name defaults to the folder, spaces to 2.
test("project add, list, set and remove keep a list with names, other names and a space count", async () => {
  const home = homeDir();
  const web = fixtureRepo([]);
  const add = await cli(home, ["project", "add", web.dir, "--name", "web", "--aka", "site, frontend"]);
  assert.equal(add.code, 0, add.out);
  assert.match((await cli(home, ["project", "list"])).out, /^web\s+2 spaces\s+also: site, frontend\s+/);
  assert.equal((await cli(home, ["project", "set", "web", "--spaces", "4"])).code, 0);
  assert.equal((await cli(home, ["project", "set", "web", "--aka", "ui"])).code, 0);
  const s = new Store(join(home, "muster.db"));
  assert.deepEqual(s.projects().map((p) => [p.name, p.spaces, p.aliases, p.repo]), [["web", 4, ["ui"], realpathSync(web.dir)]]);
  s.close();
  assert.equal((await cli(home, ["project", "remove", "web"])).code, 0);
  assert.match((await cli(home, ["project", "list"])).out, /No projects yet/);
});

// Intent: MUST-8 spec - name defaults to the folder name; a name or other name belongs to one project only,
// so routing can tell them apart; a folder that is not a git repo is refused.
test("project add defaults the name to the folder and refuses clashes, bad counts and non-repos", async () => {
  const home = homeDir();
  const a = fixtureRepo([]), b = fixtureRepo([]);
  assert.equal((await cli(home, ["project", "add", a.dir, "--name", "web", "--aka", "site"])).code, 0);
  const clash = await cli(home, ["project", "add", b.dir, "--name", "api", "--aka", "Site"]);
  assert.notEqual(clash.code, 0);
  assert.match(clash.out, /"site" already names project web/);
  const bad = await cli(home, ["project", "add", b.dir, "--spaces", "0"]);
  assert.match(bad.out, /--spaces must be a whole number of 1 or more/);
  assert.match((await cli(home, ["project", "add", a.dir, "--name", "again"])).out, /already project web/);
  assert.match((await cli(home, ["project", "add", tmpdir()])).out, /not inside a git repo/);
  const folder = b.dir.split("/").pop()!;
  assert.equal((await cli(home, ["project", "add", b.dir])).code, 0);
  assert.match((await cli(home, ["project", "list"])).out, new RegExp(`${folder}\\s+2 spaces`));
});

// Intent: MUST-8 spec - a project with unfinished tasks cannot be removed from under them.
test("project remove refuses while the project has an unfinished task", async () => {
  const fx = fixtureRepo([]);
  const store = new Store(join(homeDir(), "muster.db"));
  store.addProject({ name: "web", repo: fx.dir, aliases: [], spaces: 1 });
  store.createRun("fake", 1, await currentCommit(fx.dir), ["a"], "default", { name: "web", base: await currentCommit(fx.dir) });
  assert.throws(() => store.removeProject("web"), /1 unfinished task/);
  store.close();
});

/** An agent that notes how many agents of each repo work at once, and where. */
function watcher(repos: Record<string, string>) {
  const now: Record<string, number> = {}, most: Record<string, number> = {}, cwds: Record<string, Set<string>> = {};
  const agent = async (ctx: { cwd: string }) => {
    const name = Object.keys(repos).find((n) => ctx.cwd.startsWith(repos[n]))!;
    now[name] = (now[name] ?? 0) + 1;
    most[name] = Math.max(most[name] ?? 0, now[name]);
    (cwds[name] ??= new Set()).add(ctx.cwd);
    writeFileSync(join(ctx.cwd, `${name}.txt`), "x");
    await sleep(150);
    now[name]--;
    return { summary: "s", costUsd: 0.01, inputTokens: 1, outputTokens: 1 };
  };
  return { agent, most, cwds };
}

// Intent: MUST-8 spec - a task starts only when its project has a free space; a busy project's tasks wait
// without slowing the others; tasks land in their project's repo, based on that repo's HEAD when queued.
test("two projects: each runs at most its space count at once, in its own repo and numbered spaces", async () => {
  const a = fixtureRepo([]), b = fixtureRepo([]);
  const store = new Store(join(homeDir(), "muster.db"));
  store.addProject({ name: "web", repo: a.dir, aliases: [], spaces: 1 });
  store.addProject({ name: "api", repo: b.dir, aliases: [], spaces: 2 });
  const [baseA, baseB] = [await currentCommit(a.dir), await currentCommit(b.dir)];
  const id = store.createRun("fake", 8, baseA, ["a1", "a2", "a3"], "default", { name: "web", base: baseA });
  for (const g of ["b1", "b2", "b3", "b4"]) store.db.prepare("INSERT INTO tasks (run_id, goal, project, base) VALUES (?,?,?,?)").run(id, g, "api", baseB);
  const w = watcher({ web: a.dir, api: b.dir });
  await runFleet({
    store, runId: id, provider: new LocalProvider(a.dir), repo: a.dir, agent: w.agent,
    projects: { web: { repo: a.dir, spaces: 1, warm: true }, api: { repo: b.dir, spaces: 2, warm: true } },
  });
  assert.deepEqual(store.tasks(id).map((t) => t.status), Array(7).fill("done"));
  assert.deepEqual([w.most.web, w.most.api], [1, 2]);
  assert.deepEqual([...w.cwds.web], [join(a.dir, ".muster", "spaces", "web", "1")]);
  assert.deepEqual([...w.cwds.api].sort(), [join(b.dir, ".muster", "spaces", "api", "1"), join(b.dir, ".muster", "spaces", "api", "2")]);
  assert.equal(a.branches().length, 3);
  assert.equal(b.branches().length, 4);
  for (const t of store.tasks(id)) assert.equal(t.base, t.project === "web" ? baseA : baseB);
  store.close();
});

// Intent: the captain chose a kept-ready set: spaces stay set up between tasks, reset to the base commit,
// ignored files such as installs stay. The gate leaves an untracked file after the commit; only clean removes it.
test("a kept-ready space is reset between tasks but keeps ignored files", async () => {
  const fx = fixtureRepo([], { ".gitignore": "node_modules\n.muster\n", "muster.json": '{"gate": "touch gate-output.txt"}' });
  const store = new Store(join(homeDir(), "muster.db"));
  store.addProject({ name: "web", repo: fx.dir, aliases: [], spaces: 1 });
  const base = await currentCommit(fx.dir);
  const id = store.createRun("fake", 1, base, ["one", "two"], "default", { name: "web", base });
  const seen: string[] = [];
  let n = 0;
  const agent = async (ctx: { cwd: string }) => {
    n++;
    seen.push([existsSync(join(ctx.cwd, "node_modules", "dep")), existsSync(join(ctx.cwd, "junk.txt")) || existsSync(join(ctx.cwd, "gate-output.txt"))].join());
    if (n === 1) {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(ctx.cwd, "node_modules"), { recursive: true });
      writeFileSync(join(ctx.cwd, "node_modules", "dep"), "installed");
      writeFileSync(join(ctx.cwd, "junk.txt"), "left over");
    }
    return { summary: "s", costUsd: null, inputTokens: null, outputTokens: null };
  };
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: true } } });
  assert.deepEqual(seen, ["false,false", "true,false"]);
  assert.ok(existsSync(join(fx.dir, ".muster", "spaces", "web", "1")), "the space is still there after the run");
  store.close();
});

// Intent: MUST-8 spec - the allocation counts every live run's tasks; a dead run's leftovers hold nothing.
test("a task waits while another live run holds the project's only space, and not for a dead run's", async () => {
  const fx = fixtureRepo([]);
  const store = new Store(join(homeDir(), "muster.db"));
  store.addProject({ name: "web", repo: fx.dir, aliases: [], spaces: 1 });
  const base = await currentCommit(fx.dir);
  const p = { name: "web", base };
  const holder = store.createRun("fake", 1, base, ["holder"], "default", p);
  const [held] = store.tasks(holder);
  store.update(held.id, { status: "running", space: "web/1" });
  const waiter = store.createRun("fake", 1, base, ["waiter"], "default", p);
  const opts = { store, runId: waiter, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: async () => ({ summary: "s", costUsd: null, inputTokens: null, outputTokens: null }), projects: { web: { repo: fx.dir, spaces: 1, warm: true } } };

  store.setRunPid(holder, process.pid);
  const done = runFleet(opts);
  await sleep(700);
  assert.equal(store.tasks(waiter)[0].status, "pending");
  store.update(held.id, { status: "done" });
  await done;
  assert.equal(store.tasks(waiter)[0].status, "done");

  const second = store.createRun("fake", 1, base, ["again"], "default", p);
  store.update(held.id, { status: "running" });
  store.setRunPid(holder, null);
  await runFleet({ ...opts, runId: second });
  assert.equal(store.tasks(second)[0].status, "done");
  store.close();
});

// Intent: a task naming a project that was removed fails with a reason instead of waiting forever.
test("a task whose project is not registered fails with that reason", async () => {
  const fx = fixtureRepo([]);
  const store = new Store(join(homeDir(), "muster.db"));
  const base = await currentCommit(fx.dir);
  const id = store.createRun("fake", 1, base, ["x"], "default", { name: "gone", base });
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: async () => ({ summary: "", costUsd: null, inputTokens: null, outputTokens: null }) });
  assert.deepEqual(store.tasks(id).map((t) => [t.status, t.error]), [["failed", "project gone is not registered"]]);
  store.close();
});

// Intent: MUST-8 spec - `muster run` in a registered repo records project, base and space; status shows
// the project column and "N of M spaces busy"; an unregistered repo still runs as a one-off project.
test("muster run records each task's project and base; status shows both and the spaces busy", async () => {
  const home = homeDir();
  const web = fixtureRepo(["one", "two"]);
  await cli(home, ["project", "add", web.dir, "--name", "web", "--spaces", "1"]);
  const r = await finish(muster(web.dir, ["run", join(web.dir, "goals.txt"), "--agent", "fake", "--concurrency", "4"], { MUSTER_HOME: home }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\n1\s+web\s+default\s+done/);
  assert.match(r.out, /web: 0 of 1 spaces busy/);
  const s = new Store(join(home, "muster.db"));
  const head = web.git("rev-parse", "HEAD").trim();
  assert.deepEqual(s.tasks(1).map((t) => [t.project, t.base, t.space]), [["web", head, "web/1"], ["web", head, "web/1"]]);
  s.close();

  const lone = fixtureRepo(["x"]);
  const o = await finish(muster(lone.dir, ["run", join(lone.dir, "goals.txt"), "--agent", "fake", "--concurrency", "3"], { MUSTER_HOME: home }));
  assert.match(o.out, new RegExp(`${lone.dir.split("/").pop()}: 0 of 3 spaces busy`));
});

// Intent: MUST-8 - "a task starts only when its project has a free space": for any order of starts and
// finishes, no project ever holds more tasks than its spaces, and no two hold the same numbered space.
test("property: claims never exceed a project's spaces or share a numbered space (seeded, 300 sequences)", async () => {
  const fx = fixtureRepo([]);
  let seed = 20260612;
  // High bits only: the low bit of this generator alternates 0,1,0,1.
  const rnd = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 16) % n;
  const base = await currentCommit(fx.dir);
  for (let seq = 0; seq < 300; seq++) {
    const store = new Store(":memory:");
    const spaces: Record<string, number> = { web: 1 + rnd(3), api: 1 + rnd(3), cli: 1 + rnd(3) };
    const names = Object.keys(spaces);
    const id = store.createRun("fake", 99, base, [], "default");
    for (let i = 0; i < 4 + rnd(12); i++) store.db.prepare("INSERT INTO tasks (run_id, goal, project, base) VALUES (?,?,?,?)").run(id, `g${i}`, names[rnd(3)], base);
    store.setRunPid(id, process.pid);
    for (let step = 0; step < 40; step++) {
      if (rnd(2)) store.claim(id, (p) => ({ spaces: spaces[p!], warm: true }));
      else {
        const running = store.tasks(id).filter((t) => t.status === "running");
        if (running.length) store.update(running[rnd(running.length)].id, { status: "done" });
      }
      const running = store.tasks(id).filter((t) => t.status === "running");
      for (const n of names) {
        const mine = running.filter((t) => t.project === n);
        assert.ok(mine.length <= spaces[n], `seq ${seq}: ${n} holds ${mine.length} of ${spaces[n]}`);
      }
      const held = running.map((t) => t.space);
      assert.equal(new Set(held).size, held.length, `seq ${seq}: a space is held twice: ${held}`);
      for (const t of running) assert.match(t.space!, new RegExp(`^${t.project}/[1-${spaces[t.project!]}]$`));
    }
    store.close();
  }
});

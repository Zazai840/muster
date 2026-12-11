import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import { fakeAgent } from "../src/agents.ts";
import { startServe } from "../src/serve.ts";
import { BIG_MISSION, isQuestion, progress, readPlan } from "../src/mission.ts";
import { fixtureRepo } from "./helpers.ts";

// Intent: A134 - a question is answered under the bar; a request is not.
test("a line is a question when it ends in ? or opens with a question word", () => {
  for (const q of ["What does the router do?", "how do I add a space", "Is it safe?", "  Why is CI red"]) assert.equal(isQuestion(q), true, q);
  for (const r of ["Add rate limits to the API", "Do the migration", "Whenever it fails, retry", "Whoever"]) assert.equal(isQuestion(r), false, r);
});

// Intent: A132 - the planner's answer splits a goal; an answer that cannot be used is refused, not guessed at.
test("readPlan keeps jobs that name a known project and refuses anything else", () => {
  const ok = '{"jobs":[{"goal":"add a limiter","project":"api"},{"goal":" document it ","project":"docs"}]}';
  assert.deepEqual(readPlan(`Here you go: ${ok}`, ["api", "docs"]), [{ goal: "add a limiter", project: "api" }, { goal: "document it", project: "docs" }]);
  assert.deepEqual(readPlan('{"jobs":[{"goal":"x"}]}', ["api"]), [{ goal: "x", project: "api" }], "one project needs no name");
  assert.equal(readPlan('{"jobs":[{"goal":"x","project":"nope"}]}', ["api", "docs"]), null);
  assert.equal(readPlan('{"jobs":[]}', ["api"]), null);
  assert.equal(readPlan("no json", ["api"]), null);
});

// Intent: A133, A173, A174 - one bar of done, running, waiting on you; queued is the unfilled part; failed does not pin a mission.
test("progress counts a mission's jobs by the Team table's states", () => {
  const c = progress(["Merged", "Ready", "Running", "Queued", "Queued", "Waits on you", "Failed", "Stopped", "Merging", "Sent back"]);
  assert.deepEqual(c, { total: 10, done: 4, running: 2, waits: 2, finished: false });
  assert.equal(progress(["Merged", "Failed", "Dropped"]).finished, true);
  assert.equal(progress(["Waits on you"]).finished, false);
});

async function serving(t: TestContext, spaces = 2) {
  const web = fixtureRepo([]);
  const api = fixtureRepo([]);
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  store.addProject({ name: "web", repo: web.dir, aliases: [], spaces });
  store.addProject({ name: "api", repo: api.dir, aliases: [], spaces });
  const s = await startServe({ store, repo: web.dir, home, pollMs: 50, agent: "fake", agents: { fake: fakeAgent } });
  const call = (path: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${s.port}${path}`, { method: body === undefined ? "GET" : "POST", headers: { cookie: `muster=${s.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
  const until = async (ok: (st: any) => boolean) => {
    for (let i = 0; i < 100; i++) {
      const st = await call("/api/state");
      if (ok(st)) return st;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail("state never matched");
  };
  t.after(async () => { await s.close(); store.close(); });
  return { store, call, until };
}

// Intent: A134 - an agent answers a question; nothing is queued, and an empty answer comes back empty (A169).
test("a question gets an answer and starts nothing", async (t) => {
  const { store, call } = await serving(t);
  assert.deepEqual(await call("/api/ask", { text: "What does web do?" }), { kind: "answer", text: "Answer: What does web do?" });
  assert.deepEqual(await call("/api/ask", { text: "What is NOANSWER?" }), { kind: "answer", text: "" });
  assert.equal(store.runIds().length, 0);
  assert.equal(store.missions().length, 0);
});

// Intent: A135, A171 - when Muster cannot tell the project, it asks before anything starts; a pick starts the whole request.
test("an unsure request waits for a pick, then starts", async (t) => {
  const { store, call, until } = await serving(t);
  const r = await call("/api/ask", { text: "tidy things up" });
  assert.equal(r.kind, "pick");
  assert.deepEqual(r.projects, ["api", "web"]);
  assert.equal(store.runIds().length, 0, "something started before the pick");
  assert.deepEqual(await call("/api/ask", { text: "tidy things up", projects: ["nope"] }), { error: "There is no project nope." });
  assert.equal((await call("/api/ask", { text: "tidy things up", projects: ["api"] })).kind, "started");
  const st = await until((s) => s.team.length === 1 && s.team[0].state === "Done");
  assert.equal(st.team[0].project, "api");
});

// Intent: A132, A156 - up to 10 jobs start at once; 11 show their split first, and nothing runs until approved.
test("a mission of 10 jobs starts at once; one of 11 waits for approval or can be dropped", async (t) => {
  const { store, call, until } = await serving(t, 4);
  const jobs = (n: number) => `@web ${Array.from({ length: n }, (_, i) => `job number ${i + 1}`).join("; ")}`;
  assert.equal((await call("/api/ask", { text: jobs(BIG_MISSION) })).kind, "started");
  await until((s) => s.team.length === 10 && s.missions.length === 0);

  const big = await call("/api/ask", { text: jobs(BIG_MISSION + 1) });
  assert.equal(big.kind, "proposed");
  const st = await call("/api/state");
  assert.equal(st.team.length, 10, "an unapproved split queued jobs");
  assert.equal(st.missions[0].state, "proposed");
  assert.equal(st.missions[0].jobs.length, 11);
  assert.deepEqual(await call("/api/mission/approve", { id: big.mission }), { ok: true });
  await until((s) => s.team.length === 21 && s.missions.length === 0);
  assert.deepEqual(await call("/api/mission/approve", { id: big.mission }), { error: `mission ${big.mission} is not waiting for approval` });

  const runs = store.runIds().length;
  const dropped = await call("/api/ask", { text: jobs(BIG_MISSION + 1) });
  await call("/api/mission/drop", { id: dropped.mission });
  assert.equal((await call("/api/state")).missions.length, 0);
  assert.equal(store.runIds().length, runs, "a dropped split started a run");
});

// Intent: A132, A175 - any job of a started mission can be stopped, queued or running.
test("stopping a running job and a queued job leaves the rest of the mission going", async (t) => {
  process.env.MUSTER_FAKE_MS = "1500";
  t.after(() => { delete process.env.MUSTER_FAKE_MS; });
  const { call, until } = await serving(t, 1);
  await call("/api/ask", { text: "@web one; two; three" });
  const st = await until((s) => s.missions[0]?.jobs.some((j: any) => j.state === "Running"));
  assert.deepEqual(st.missions[0].counts, { total: 3, done: 0, running: 1, waits: 0, finished: false });
  const [running, queued] = [st.missions[0].jobs.find((j: any) => j.state === "Running"), st.missions[0].jobs.find((j: any) => j.state === "Queued")];
  await call("/api/stop", { id: queued.id });
  await call("/api/stop", { id: running.id });
  await until((s) => s.team.filter((r: any) => r.state === "Stopped").length === 2);
  await until((s) => s.team.some((r: any) => r.state === "Done") && s.missions.length === 0);
});

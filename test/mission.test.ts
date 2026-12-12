import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import { fakeAgent } from "../src/agents.ts";
import { startServe } from "../src/serve.ts";
import { BIG_MISSION, progress, readPlan } from "../src/mission.ts";
import { fixtureRepo } from "./helpers.ts";

// Intent: A132 - the planner's answer splits a goal; an answer that cannot be used is refused, not guessed at.
test("readPlan keeps jobs that name a known project and refuses anything else", () => {
  const ok = '{"jobs":[{"goal":"add a limiter","project":"api"},{"goal":" document it ","project":"docs"}]}';
  assert.deepEqual(readPlan(`Here you go: ${ok}`, ["api", "docs"]), [{ goal: "add a limiter", project: "api", kind: "change" }, { goal: "document it", project: "docs", kind: "change" }]);
  assert.deepEqual(readPlan('{"jobs":[{"goal":"x"}]}', ["api"]), [{ goal: "x", project: "api", kind: "change" }], "one project needs no name; no label reads as a change");
  assert.equal(readPlan('{"jobs":[{"goal":"x","project":"nope"}]}', ["api", "docs"]), null);
  assert.equal(readPlan('{"jobs":[]}', ["api"]), null);
  assert.equal(readPlan("no json", ["api"]), null);
});

// Intent: the goal - the Planner labels each job Answer, Change or Propose; a label it does not know is refused, not guessed.
test("readPlan reads each job's kind", () => {
  const plan = '{"jobs":[{"goal":"explain it","kind":"answer"},{"goal":"build it","kind":"change"},{"goal":"options","kind":"propose"}]}';
  assert.deepEqual(readPlan(plan, ["api"])!.map((j) => j.kind), ["answer", "change", "propose"]);
  assert.equal(readPlan('{"jobs":[{"goal":"x","kind":"test"}]}', ["api"]), null);
  assert.equal(readPlan('{"jobs":[{"goal":"x","kind":7}]}', ["api"]), null);
});

// Intent: A133, A173, A174 - one bar of done, running, waiting on you; queued is the unfilled part; failed does not pin a mission.
test("progress counts a mission's jobs by the Team table's states", () => {
  const c = progress(["Merged", "Ready", "Running", "Queued", "Queued", "Waits on you", "Failed", "Stopped", "Merging", "Sent back"]);
  assert.deepEqual(c, { total: 10, done: 4, running: 2, waits: 2, finished: false });
  assert.equal(progress(["Merged", "Failed", "Dropped"]).finished, true);
  assert.equal(progress(["Waits on you"]).finished, false);
});

async function serving(t: TestContext, spaces = 2, files: Record<string, string> = {}) {
  const web = fixtureRepo([], files);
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

// Intent: the captain's ask - "show me how muster works" must end in a drawn page, with no file changed and no branch to merge.
test("an Answer job ends in one output page and leaves no branch", async (t) => {
  const { store, call, until } = await serving(t);
  const r = await call("/api/ask", { text: "show me how web works" });
  assert.deepEqual([r.kind, r.answers], ["started", 1]);
  const st = await until((s) => s.outputs.length === 1);
  const task = store.task(st.outputs[0].id)!;
  assert.deepEqual([task.kind, task.branch, st.outputs[0].state, st.outputs[0].seen], ["answer", null, "done", false]);
  assert.deepEqual([st.inbox.flagged.length, st.inbox.ready.length], [0, 0]);
  const page = await call(`/api/output?id=${task.id}`);
  assert.match(page.html, /<svg/);
  assert.deepEqual(await call("/api/outputs/seen", { id: task.id }), { ok: true });
  assert.equal((await call("/api/state")).outputs[0].seen, true);
});

// Intent: the goal - an Answer job runs read-only: a changed space fails the job, and its one output says so.
test("an Answer job that changes a file fails and still has an output", async (t) => {
  const { store, call, until } = await serving(t);
  await call("/api/ask", { text: "show me what web does CHANGES" });
  const st = await until((s) => s.outputs.length === 1);
  assert.equal(st.outputs[0].state, "failed");
  assert.equal(store.task(st.outputs[0].id)!.branch, null);
  assert.match((await call(`/api/output?id=${st.outputs[0].id}`)).html, /read-only space/);
});

// Intent: the goal - an Answer whose agent sent no page still gets one, written by Muster from its words.
test("an Answer with no page from the agent gets Muster's page", async (t) => {
  const { call, until } = await serving(t);
  await call("/api/ask", { text: "what is NOANSWER in web" });
  const st = await until((s) => s.outputs.length === 1);
  const { html } = await call(`/api/output?id=${st.outputs[0].id}`);
  assert.match(html, /<h1>/);
  assert.match(html, /<svg/);
});

// Intent: the goal - a Propose job brings options to Proposals and starts no task.
test("a Propose job makes a proposal and no task", async (t) => {
  const { store, call } = await serving(t);
  const r = await call("/api/ask", { text: "@web propose a settings page" });
  assert.equal(r.kind, "proposal");
  assert.equal(store.proposals().length, 1);
  assert.equal(store.runIds().length, 0);
});

// Intent: the goal - a Change keeps the pull-request shape in the Inbox, gains the page, and nothing merges by itself.
test("a Change job waits in the Inbox as before and also has an output", async (t) => {
  const { store, call, until } = await serving(t, 2, { "muster.json": JSON.stringify({ gate: "printf '# pass 2\\n# fail 0\\n'" }) });
  const r = await call("/api/ask", { text: "@web add a limiter" });
  assert.deepEqual([r.kind, r.answers], ["started", 0]);
  const st = await until((s) => s.outputs.length === 1 && s.inbox.ready.length === 1);
  const task = store.task(st.outputs[0].id)!;
  assert.equal(task.kind, "change");
  assert.ok(task.branch, "a change has its branch");
  assert.equal(st.inbox.mergedToday, 0);
  assert.equal(st.inbox.ready[0].id, task.id);
  assert.match((await call(`/api/output?id=${task.id}`)).html, /<h1>/);
});

// Intent: the goal - Ask a follow-up starts a new Answer job in the project; Save as a doc starts a Change job.
test("a follow-up on an output starts a new job of the chosen kind", async (t) => {
  const { store, call, until } = await serving(t);
  await call("/api/ask", { text: "show me how web works" });
  const first = (await until((s) => s.outputs.length === 1)).outputs[0].id;
  assert.deepEqual(await call("/api/outputs/follow-up", { id: first, kind: "answer", text: "and the tests?" }), { ok: true });
  assert.deepEqual(await call("/api/outputs/follow-up", { id: first, kind: "change", text: "" }), { ok: true });
  await until((s) => s.team.length === 3 && s.outputs.length >= 2);
  assert.deepEqual(store.tasks(store.runIds()[1]).map((x) => x.kind), ["answer"]);
  assert.deepEqual(store.tasks(store.runIds()[2]).map((x) => x.kind), ["change"]);
  assert.match((await call("/api/outputs/follow-up", { id: first, kind: "answer", text: " " })).error, /Say what/);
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

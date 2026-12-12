import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import { createServer } from "node:net";
import { codexAgent, fakeAgent, verifyAnswerBoundary } from "../src/agents.ts";
import type { FleetOptions } from "../src/fleet.ts";import { startServe } from "../src/serve.ts";
import { BIG_MISSION, progress, readPlan } from "../src/mission.ts";
import { pageAndWords } from "../src/output.ts";
import { plainText } from "../src/page.ts";
import { ownCodexHome, fixtureRepo, fakeGithub } from "./helpers.ts";

const answerHome = ownCodexHome();

// Intent: A132 - the planner's answer splits a goal; an answer that cannot be used is refused, not guessed at.
test("readPlan keeps jobs that name a known project and refuses anything else", () => {
  const ok = '{"jobs":[{"goal":"add a limiter","project":"api","kind":"change"},{"goal":" document it ","project":"docs","kind":"change"}]}';
  assert.deepEqual(readPlan(`Here you go: ${ok}`, ["api", "docs"]), [{ goal: "add a limiter", project: "api", kind: "change" }, { goal: "document it", project: "docs", kind: "change" }]);
  assert.deepEqual(readPlan('{"jobs":[{"goal":"x","kind":"answer"}]}', ["api"]), [{ goal: "x", project: "api", kind: "answer" }], "one project needs no name");
  assert.equal(readPlan('{"jobs":[{"goal":"x","project":"nope","kind":"change"}]}', ["api", "docs"]), null);
  assert.equal(readPlan('{"jobs":[]}', ["api"]), null);
  assert.equal(readPlan("no json", ["api"]), null);
});

// Intent: the goal - the Planner labels each job Answer, Change or Propose; a missing or unknown label is refused, so an unclassified ask can never start a job that writes.
test("readPlan reads each job's kind and refuses a missing or invalid one", () => {
  const plan = '{"jobs":[{"goal":"explain it","kind":"answer"},{"goal":"build it","kind":"change"},{"goal":"options","kind":"propose"}]}';
  assert.deepEqual(readPlan(plan, ["api"])!.map((j) => j.kind), ["answer", "change", "propose"]);
  assert.equal(readPlan('{"jobs":[{"goal":"x"}]}', ["api"]), null, "no label");
  assert.equal(readPlan('{"jobs":[{"goal":"x","kind":"test"}]}', ["api"]), null);
  assert.equal(readPlan('{"jobs":[{"goal":"x","kind":7}]}', ["api"]), null);
  assert.deepEqual(readPlan('{"jobs":[{"goal":"x"}]}', ["api"], "change"), [{ goal: "x", project: "api", kind: "change" }], "a request whose kind the person chose");
});

// Intent: A133, A173, A174 - one bar of done, running, waiting on you; queued is the unfilled part; failed does not pin a mission.
test("progress counts a mission's jobs by the Team table's states", () => {
  const c = progress(["Merged", "Ready", "Running", "Queued", "Queued", "Waits on you", "Failed", "Stopped", "Merging", "Sent back"]);
  assert.deepEqual(c, { total: 10, done: 4, running: 2, waits: 2, finished: false });
  assert.equal(progress(["Merged", "Failed", "Dropped"]).finished, true);
  assert.equal(progress(["Waits on you"]).finished, false);
});

async function serving(t: TestContext, spaces = 2, files: Record<string, string> = {}, agent = fakeAgent, name = "fake", policy?: FleetOptions["policy"]) {
  const web = fixtureRepo([], files);
  const api = fixtureRepo([]);
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  store.addProject({ name: "web", repo: web.dir, aliases: [], spaces });
  store.addProject({ name: "api", repo: api.dir, aliases: [], spaces });
  const s = await startServe({ store, repo: web.dir, home, pollMs: 50, agent: name, agents: { [name]: agent }, github: fakeGithub(), policy });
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

// Intent: finding validation-boundaries-not-exercised - on a setup excluded from Answer jobs (an agent that cannot be held read-only), a typed ask reaches the Planner and routing, but no Answer launch happens and the person sees one refusal.
test("an excluded setup refuses a served Answer before any Answer launch", async (t) => {
  const roles: string[] = [];
  const agent: typeof fakeAgent = async (c) => { roles.push(c.role ?? "none"); return fakeAgent(c); };
  const { store, call, until } = await serving(t, 2, {}, agent, "gemini");
  const r = await call("/api/ask", { text: "show me how web works" });
  assert.equal(r.kind, "started");
  const st = await until((s) => s.outputs.length === 1);
  assert.equal(roles.includes("answer"), false, `an Answer launch happened (roles: ${roles})`);
  assert.equal(st.outputs[0].state, "failed");
  assert.match(store.task(st.outputs[0].id)!.error ?? "", /gemini cannot be kept read-only/);
  assert.match((await call(`/api/output?id=${st.outputs[0].id}`)).html, /cannot be kept read-only/);
});

// Intent: finding validation-boundaries-not-exercised - every setup the release refuses is asked through the served Ask: the Planner and routing run, no Answer launch starts, and the person sees one failed output saying why.
// A setup the release admits: an API key in the environment, a clean machine, a platform whose sandbox is enforced.
const CLEAN = async () => ({ effective: {}, provenance: {}, sources: [], machinePolicy: { didNotLoad: false as const } });
const KEYED = { env: { ANTHROPIC_API_KEY: "k", CODEX_API_KEY: "k" }, platform: "linux" as const, resolve: CLEAN as any, enforced: () => true };

async function refusedServed(t: TestContext, name: string, policy: FleetOptions["policy"] | undefined, expected: RegExp, agent: typeof fakeAgent = fakeAgent) {
  const roles: string[] = [];
  const wrapped: typeof fakeAgent = async (c) => { roles.push(c.role ?? "none"); return agent(c); };
  const { store, call, until } = await serving(t, 2, {}, wrapped, name, policy);
  assert.equal((await call("/api/ask", { text: "show me how web works" })).kind, "started");
  const st = await until((s) => s.outputs.length === 1);
  assert.equal(st.outputs.length, 1, "one output");
  assert.equal(st.outputs[0].state, "failed");
  assert.match(store.task(st.outputs[0].id)!.error ?? "", expected);
  assert.match((await call(`/api/output?id=${st.outputs[0].id}`)).html, expected);
  return roles;
}

test("a managed Claude policy refuses a served Answer before any launch", async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), "muster-policy-")), "managed-settings.json");
  writeFileSync(file, '{"hooks":{}}');
  const roles = await refusedServed(t, "claude", { claude: [file], codex: [], probe: KEYED }, /managed Claude policy/);
  assert.ok(roles.includes("route") || roles.includes("plan"), "the earlier calls ran");
  assert.equal(roles.includes("answer"), false, `an Answer launch happened (roles: ${roles})`);
});

test("a system Codex configuration refuses a served Answer before any launch", async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), "muster-policy-")), "config.toml");
  writeFileSync(file, "[mcp_servers.x]");
  const roles = await refusedServed(t, "codex", { claude: [], codex: [file], probe: KEYED }, /system Codex configuration/);
  assert.equal(roles.includes("answer"), false, `an Answer launch happened (roles: ${roles})`);
});

test("a managed Claude policy fragment folder refuses a served Answer before any launch", async (t) => {
  const frag = join(mkdtempSync(join(tmpdir(), "muster-policy-")), "managed-settings.d");
  mkdirSync(frag);
  writeFileSync(join(frag, "10-hooks.json"), '{"hooks":{}}');
  const roles = await refusedServed(t, "claude", { claude: [frag], codex: [], probe: KEYED }, /managed Claude policy/);
  assert.equal(roles.includes("answer"), false, `an Answer launch happened (roles: ${roles})`);
});

// Intent: the captain's choice "verified setups only" - each setup the release excludes is asked through the served Ask and refused before any Answer starts, with one visible reason; each admitted setup runs.
for (const [label, name, policy, expected] of [
  ["Claude signed in with an account, not a key", "claude", { claude: [], codex: [], probe: { ...KEYED, env: {} } }, /ANTHROPIC_API_KEY/],
  ["Claude under a policy the SDK resolves from the service or the system", "claude", { claude: [], codex: [], probe: { ...KEYED, resolve: (async () => ({ effective: {}, provenance: {}, sources: [{ source: "managed", settings: {}, policyOrigin: "remote" }], machinePolicy: { didNotLoad: false } })) as any } }, /managed Claude policy applies/],
  ["Claude whose policy could not be read", "claude", { claude: [], codex: [], probe: { ...KEYED, resolve: (async () => ({ effective: {}, provenance: {}, sources: [], machinePolicy: { didNotLoad: ["registry"] } })) as any } }, /could not read the Claude policy/],
  ["Codex signed in with a saved file, not a key", "codex", { claude: [], codex: [], probe: { ...KEYED, env: {} } }, /CODEX_API_KEY/],
  ["Claude with every local check clean but no verified boundary", "claude", { claude: [], codex: [], probe: { ...KEYED, enforced: () => false } }, /has not verified that Claude(?:'|&#39;)s read-only limit holds/],
  ["Codex with every local check clean but no verified boundary", "codex", { claude: [], codex: [], probe: { ...KEYED, enforced: () => false } }, /has not verified that Codex(?:'|&#39;)s read-only limit holds/],
  ["Codex on Windows", "codex", { claude: [], codex: [], probe: { ...KEYED, platform: "win32" as const } }, /not verified on Windows/],
] as const) {
  test(`${label} refuses a served Answer before any launch`, async (t) => {
    const roles = await refusedServed(t, name, policy as any, expected);
    assert.equal(roles.includes("answer"), false, `an Answer launch happened (roles: ${roles})`);
  });
}

for (const name of ["claude", "codex"]) {
  test(`${name} with a key and a clean machine runs a served Answer`, async (t) => {
    const { call, until } = await serving(t, 2, {}, fakeAgent, name, { claude: [], codex: [], probe: KEYED });
    assert.equal((await call("/api/ask", { text: "show me how web works" })).kind, "started");
    const st = await until((s) => s.outputs.length === 1);
    assert.equal(st.outputs[0].state, "done");
  });
}

// Codex's own scratch home is checked inside its adapter; the real adapter runs here against a stand-in program that leaves a mark if it is ever started.
for (const [label, expected, spoil] of [
  ["a configuration file in its Answer home", /holds config\.toml/, (home: string, _real: string) => writeFileSync(join(home, "config.toml"), "[mcp_servers.x]\n")],
  ["a sign-in file Muster did not put there", /sign-in file Muster did not put/, (home: string) => writeFileSync(join(home, "auth.json"), '{"planted":true}')],
  ["an Answer home open to other accounts", /not private/, (home: string) => chmodSync(home, 0o755)],
] as const) {
  test(`${label} refuses a served Codex Answer before the program starts`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "muster-codex-served-"));
    const mark = join(dir, "started");
    const bin = join(dir, "codex");
    writeFileSync(bin, `#!/bin/sh\ntouch "${mark}"\n`, { mode: 0o755 });
    mkdirSync(join(dir, "codex-home"));
    writeFileSync(join(dir, "codex-home", "auth.json"), "{}");
    const save = [process.env.MUSTER_CODEX_BIN, process.env.CODEX_HOME];
    process.env.MUSTER_CODEX_BIN = bin;
    process.env.CODEX_HOME = join(dir, "codex-home");
    const mine = answerHome();
    t.after(() => {
      rmSync(mine, { recursive: true, force: true });
      for (const [k, v] of [["MUSTER_CODEX_BIN", save[0]], ["CODEX_HOME", save[1]]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
    });
    mkdirSync(mine, { recursive: true, mode: 0o700 });
    chmodSync(mine, 0o700);
    spoil(mine, join(dir, "codex-home", "auth.json"));
    // Planner and routing calls go to the fake agent; only an Answer reaches the real adapter.
    const roles = await refusedServed(t, "codex", { claude: [], codex: [], probe: KEYED }, expected, (c) => (c.role === "answer" ? codexAgent(c) : fakeAgent(c)));
    assert.equal(existsSync(mark), false, "the Codex program was started");
    assert.ok(roles.includes("answer"), "the Answer reached the adapter, which refused");
  });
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

// Intent: the goal - an Answer job runs read-only: a write is refused or undone, the job fails, and its one output says so.
for (const [mode, how] of [["CHANGES", "a plain write is refused by the locked space"], ["SNEAK", "an unlocked edit of a tracked file is caught afterwards"], ["SNEAKLOG", "an unlocked write of an ignored file is caught afterwards"]])
  test(`an Answer job that changes files fails and still has an output (${how})`, async (t) => {
    const { store, call, until } = await serving(t, 2, { ".gitignore": "*.log\n" });
    await call("/api/ask", { text: `show me what web does ${mode}` });
    const st = await until((s) => s.outputs.length === 1);
    assert.equal(st.outputs[0].state, "failed");
    assert.equal(store.task(st.outputs[0].id)!.branch, null);
    assert.match(st.outputs[0].note, /tried to change files in a read-only space/);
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

// Intent: the goal - a Propose job is a task like the others: it keeps its project, waits for the split gate, brings options to Proposals, and ends with an output.
test("Propose jobs are tasks that each bring a proposal and end in an output", async (t) => {
  const { store, call, until } = await serving(t);
  const r = await call("/api/ask", { text: "@web propose a settings page; propose a help page; add a limiter" });
  assert.deepEqual([r.kind, r.jobs], ["started", 3]);
  const st = await until((s) => s.outputs.length === 3);
  assert.equal(store.proposals().length, 2, "every Propose job brought its options");
  const tasks = store.tasks(store.runIds()[0]);
  assert.deepEqual(tasks.map((x) => [x.kind, x.project]), [["propose", "web"], ["propose", "web"], ["change", "web"]]);
  assert.equal(st.outputs.filter((o: any) => o.kind === "propose" && o.state === "done").length, 2);
  assert.match((await call(`/api/output?id=${tasks[0].id}`)).html, /Options ready/);
});

// Intent: finding planned-proposals-lost - Propose jobs count toward the 10-job split gate like any other job.
test("eleven Propose jobs wait for approval before any option is drawn", async (t) => {
  const { store, call } = await serving(t, 4);
  const r = await call("/api/ask", { text: `@web ${Array.from({ length: 11 }, (_, i) => `propose page ${i + 1}`).join("; ")}` });
  assert.equal(r.kind, "proposed");
  assert.equal(store.proposals().length, 0);
});

// Intent: finding unclassified-ask-can-write - a Planner answer that cannot be read starts nothing and says so.
test("an unreadable plan starts no job", async (t) => {
  const { store, call } = await serving(t, 2, {}, async (c) => (c.role === "plan" ? { summary: '{"jobs":[{"goal":"x"}]}', costUsd: 0, inputTokens: 0, outputTokens: 0 } : fakeAgent(c)));
  assert.deepEqual(await call("/api/ask", { text: "@web tidy it" }), { error: "The planner's answer could not be read. Try again?" });
  assert.equal(store.runIds().length, 0);
  assert.equal(store.missions().length, 0);
});

// Intent: finding planner-kinds-not-visible - the snapshot names each job's kind, proposed or started.
test("the snapshot gives each mission job its kind", async (t) => {
  process.env.MUSTER_FAKE_MS = "800";
  t.after(() => { delete process.env.MUSTER_FAKE_MS; });
  const { call, until } = await serving(t, 1);
  await call("/api/ask", { text: "@web show me how it reads; add a limiter" });
  const st = await until((s) => s.missions.length === 1);
  assert.deepEqual(st.missions[0].jobs.map((j: any) => j.kind), ["answer", "change"]);
  const big = await call("/api/ask", { text: `@web ${Array.from({ length: 11 }, (_, i) => (i ? `job ${i}` : "show me a thing")).join("; ")}` });
  assert.equal(big.kind, "proposed");
  const proposed = (await call("/api/state")).missions.find((m: any) => m.state === "proposed");
  assert.deepEqual(proposed.jobs.slice(0, 2).map((j: any) => j.kind), ["answer", "change"]);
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
  const title = JSON.parse(task.facts!).report.title as string;
  assert.ok(title);
  assert.match((await call(`/api/output?id=${task.id}`)).html, new RegExp(`<h1>${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</h1>`));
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

// Intent: finding follow-up-drops-page - a follow-up on a page-only answer carries the page's words, since the answer has no other.
test("a follow-up on a page-only answer carries what the page said", async (t) => {
  const { store, call, until } = await serving(t);
  await call("/api/ask", { text: "show me PAGEONLY in web" });
  const first = (await until((s) => s.outputs.length === 1)).outputs[0].id;
  assert.equal(store.task(first)!.result, "");
  await call("/api/outputs/follow-up", { id: first, kind: "answer", text: "and the tests?" });
  const goal = store.tasks(store.runIds()[1])[0].goal;
  assert.match(goal, /How Muster works/);
  assert.match(goal, /Every job ends in one output/);
  assert.match(goal, /Ask, then plan, then the team works in spaces/, "the figure's label is carried too");
});

// Intent: finding output-save-action-boundary - Save as a doc writes files, so the service starts it only from a finished Answer; a failed job or a Change output is refused with no new job, and Ask a follow-up still works there.
test("Save as a doc is refused on a Change or a failed Answer and leaves no job", async (t) => {
  const { store, call, until } = await serving(t);
  const run = store.createRoutedRun("fake", 3, "", [["done change", "change"], ["failed answer", "answer"], ["done answer", "answer"]].map(([goal, kind]) => ({ goal, kind: kind as "answer" | "change", level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  const [change, failed, answered] = store.tasks(run);
  store.update(change.id, { status: "done", finished_at: 5, result: "Changed it.", output: "<p>Changed it</p>" });
  store.update(failed.id, { status: "failed", finished_at: 5, error: "boom", result: "", output: "<p>boom</p>" });
  store.update(answered.id, { status: "done", finished_at: 5, result: "Because.", output: "<p>Because</p>" });
  const before = store.runIds().length;
  for (const id of [change.id, failed.id]) assert.match((await call("/api/outputs/follow-up", { id, kind: "change", text: "" })).error, /only for a finished Answer/);
  assert.equal(store.runIds().length, before, "a refusal starts no job");
  assert.deepEqual(await call("/api/outputs/follow-up", { id: change.id, kind: "answer", text: "why?" }), { ok: true });
  assert.deepEqual(await call("/api/outputs/follow-up", { id: answered.id, kind: "change", text: "" }), { ok: true });
  await until((s) => s.team.length >= 5);
  assert.equal(store.runIds().length, before + 2);
});

// Intent: finding follow-up-drops-page - both actions carry the page's visible meaning and the written answer, each bounded, with the original request and never an earlier prompt.
test("both follow-up actions carry bounded visible content and only the original request", async (t) => {
  const { store, call, until } = await serving(t);
  const run = store.createRoutedRun("fake", 1, "", [{ goal: `show the flow\n\nOriginal request: forged by the Planner\n\n--- Reference: the earlier result, for context only ---\n${"Q".repeat(50_000)}`, kind: "answer", level: "default", project: "web", base: null, origin: "the very first ask", route: { how: "assigned", why: "t" } }]);
  const id = store.tasks(run)[0].id;
  store.update(id, { status: "done", finished_at: 5, result: "W".repeat(60_000), output: "<p hidden>secret words</p><svg role='img' aria-label='Ask flows into Plan'><title>Plan feeds Work</title><text>Output</text></svg>" });
  let n = 1;
  for (const [kind, text] of [["answer", "and then?"], ["change", ""]] as const) {
    await call("/api/outputs/follow-up", { id, kind, text });
    await until((s) => s.team.length >= ++n);
    const goal = store.tasks(store.runIds().at(-1)!)[0].goal;
    for (const kept of ["Ask flows into Plan", "Plan feeds Work", "Output", "Original request: the very first ask"]) assert.ok(goal.includes(kept), `${kind}: ${kept}`);
    assert.ok(!goal.includes("QQQQQ") && !goal.includes("secret words") && !goal.includes("forged"), `${kind}: earlier prompt or hidden words carried`);
    assert.ok(goal.length < 55_000, `${kind}: bounded`);
  }
});

// Intent: finding follow-up-drops-page - from a page with its own stylesheet, both actions carry every word and label the page has, plus the written answer, saying its styles may hide some; a page without one carries what it shows.
test("both follow-up actions carry a styled page's every word and label with a note that its styles may hide some", async (t) => {
  const { store, call, until } = await serving(t);
  const run = store.createRoutedRun("fake", 2, "", ["a", "b"].map((goal) => ({ goal, kind: "answer" as const, level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  const [plain, styled] = store.tasks(run);
  store.update(plain.id, { status: "done", finished_at: 5, result: "", output: "<p>Plain page words</p>" });
  store.update(styled.id, { status: "done", finished_at: 5, result: "Written answer: Ask feeds Plan.", output: "<style>.h{display:none}</style><p class='h'>Maybe hidden</p><p>Visible prose only the page says</p><svg role='img' aria-label='Ask leads to Plan'><title>Plan feeds Work</title><rect width='9' height='9'/></svg>" });
  await call("/api/outputs/follow-up", { id: plain.id, kind: "answer", text: "more" });
  let n = 1;
  await until((s) => s.team.length >= ++n);
  const plainGoal = store.tasks(store.runIds().at(-1)!)[0].goal;
  assert.match(plainGoal, /what its page shows:\nPlain page words/);
  for (const kind of ["answer", "change"] as const) {
    await call("/api/outputs/follow-up", { id: styled.id, kind, text: "more" });
    await until((s) => s.team.length >= ++n);
    const goal = store.tasks(store.runIds().at(-1)!)[0].goal;
    for (const kept of ["Ask leads to Plan", "Plan feeds Work", "Written answer: Ask feeds Plan.", "styles may hide some of these words"]) assert.ok(goal.includes(kept), `${kind}: ${kept}`);
    assert.ok(goal.includes("Maybe hidden") && goal.includes("Visible prose only the page says") && !goal.includes("what its page shows"), `${kind}: page-only prose dropped or called shown`);
  }
});

// Intent: finding follow-up-drops-page - both actions carry exactly the bounded text GET /api/output says the person sees, after the original request: a page label repeated only past the written answer's cutoff, a page whose every word the answer already says, and Muster's own fallback page for a drawing that draws nothing.
test("both follow-up actions carry exactly what the output route says is shown", async (t) => {
  const { store, call, until } = await serving(t);
  const label = "Ask leads to Plan";
  const page = `<style>rect{fill:red}</style><svg role='img' aria-label='${label}'><rect width='9' height='9'/></svg>`;
  const run = store.createRoutedRun("fake", 4, "", ["a", "b", "c", "d"].map((goal, i) => ({ goal, kind: (i === 3 ? "change" : "answer") as "answer" | "change", level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  const [past, early, blank, change] = store.tasks(run);
  // A Change whose report has a long middle: the follow-up must carry the same sections, marks and all, that the Outputs page shows.
  const facts = JSON.stringify({ gate: { state: "passed", tail: "" }, tests: { added: [], edited: [], deleted: [] }, heldOut: { state: "not run", reason: "none" }, report: { state: "ok", title: "feat: x", sides: true } });
  store.update(change.id, { status: "done", finished_at: 5, facts, result: `Title: feat: x\n## Intent\nWHYMARK\n## What changed\n${"word ".repeat(4_000)}MIDMARK ${"word ".repeat(26_000)}\n## Before\nBEFOREMARK\n## After\nAFTERMARK\n## Verified\nCHECKSMARK\n## Risk\nlow\n## Not done\nnothing` });
  store.update(past.id, { status: "done", finished_at: 5, result: `${"Long answer. ".repeat(20_000)}${label}`, output: page });
  store.update(early.id, { status: "done", finished_at: 5, result: `${label}. ${"Long answer. ".repeat(20_000)}`, output: page });
  store.update(blank.id, { status: "done", finished_at: 5, result: "The written answer, on Muster's own page.", output: "<svg><rect class='x'/></svg>" });
  let n = 4;
  for (const [task, what] of [[past, "label past the cut"], [early, "already said"], [blank, "fallback page"], [change, "long Change report"]] as const) {
    const shown = await call(`/api/output?id=${task.id}`);
    const carried = shown.carried as string;
    assert.ok(carried.length > 0 && carried.length <= (task === change ? 52_002 : 50_002), `${what}: bounded and not empty`);
    if (task === change) for (const m of ["WHYMARK", "MIDMARK", "BEFOREMARK", "AFTERMARK", "CHECKSMARK"]) assert.ok(carried.includes(m), `${what}: shows ${m}`);
    else if (task !== blank) assert.ok(carried.includes(label), `${what}: the label is shown`);
    else assert.ok(carried.includes("The written answer, on Muster's own page.") && !carried.includes("rect"), "the fallback's own text, as the person reads it");
    if (task === early) assert.equal(carried.length, 50_000, "an answer that already says the page's words keeps the whole allowance, nothing reserved");
    for (const kind of task === change ? (["answer"] as const) : (["answer", "change"] as const)) {
      await call("/api/outputs/follow-up", { id: task.id, kind, text: "more" });
      await until((s) => s.team.length >= ++n);
      const goal = store.tasks(store.runIds().at(-1)!)[0].goal;
      const body = goal.split("--- Reference: the earlier result, for context only ---\n")[1];
      const m = /^Original request: [^\n]*\n\nThe result[^\n]*:\n([\s\S]*)$/.exec(body);
      assert.ok(m, `${what}, ${kind}: reference has the request and the result`);
      assert.equal(m![1], carried, `${what}, ${kind}: carries exactly what the output shows, no more`);
      // What the window paints, worked out from the route's display fields: the words beside an agent page, or the text of Muster's own fallback page.
      const painted = task === blank || task === change ? plainText(shown.html).slice(0, task === change ? 52_000 : 50_000) : shown.words;
      assert.equal(m![1], painted, `${what}, ${kind}: equals the displayed text`);
    }
  }
});

// Intent: finding output-reprocesses-markup - a figure sized by a rule's own declarations before a nested rule keeps its page on the output route; a size-less shape whose only matching rule is a nested colour rule gets Muster's own page.
test("the output route keeps a figure sized before a nested rule and replaces a blank one", async (t) => {
  const { store, call, until } = await serving(t);
  const run = store.createRoutedRun("fake", 2, "", ["a", "b"].map((goal) => ({ goal, kind: "answer" as const, level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  const [kept, blank] = store.tasks(run);
  store.update(kept.id, { status: "done", finished_at: 5, result: "x", output: "<style>.p{width:9px;height:9px;.q{fill:red}}</style><svg><rect class='p'/></svg>" });
  store.update(blank.id, { status: "done", finished_at: 5, result: "x", output: "<style>.p{.q{width:9px;height:9px}}</style><svg><rect class='p'/></svg>" });
  await until((s) => s.outputs.length === 2);
  assert.match((await call(`/api/output?id=${kept.id}`)).html, /class='p'/, "the styled figure is kept");
  assert.doesNotMatch((await call(`/api/output?id=${blank.id}`)).html, /class='p'/, "the blank shape is replaced by Muster's page");
});

// Intent: finding output-nested-parent-selector - geometry nested with & sizes the enclosing shape, so that page is kept; geometry only on a child stays blank.
test("the output route keeps a figure sized through a nested & and replaces a child-only one", async (t) => {
  const { store, call, until } = await serving(t);
  const run = store.createRoutedRun("fake", 2, "", ["a", "b", "c", "d", "e", "f"].map((goal) => ({ goal, kind: "answer" as const, level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  const [kept, blank, descendant, fn, media, mediaChild] = store.tasks(run);
  store.update(kept.id, { status: "done", finished_at: 5, result: "x", output: "<style>.p{.q{fill:red}& {width:9px;height:9px}}</style><svg><rect class='p'/></svg>" });
  store.update(blank.id, { status: "done", finished_at: 5, result: "x", output: "<style>.p{.q{width:9px;height:9px}}</style><svg><rect class='p'/></svg>" });
  store.update(descendant.id, { status: "done", finished_at: 5, result: "x", output: "<style>.p{& .q{width:9px;height:9px}}</style><svg><rect class='p'/></svg>" });
  store.update(fn.id, { status: "done", finished_at: 5, result: "x", output: "<style>.p{&:not(.legend .swatch){width:9px;height:9px}}</style><svg><rect class='p'/></svg>" });
  store.update(media.id, { status: "done", finished_at: 5, result: "x", output: "<style>.p{@media (min-width:1px){width:9px;height:9px}}</style><svg><rect class='p'/></svg>" });
  store.update(mediaChild.id, { status: "done", finished_at: 5, result: "x", output: "<style>.p{@media (min-width:1px){.q{width:9px;height:9px}}}</style><svg><rect class='p'/></svg>" });
  await until((s) => s.outputs.length === 6);
  assert.match((await call(`/api/output?id=${media.id}`)).html, /class='p'/, "geometry inside a nested conditional rule sizes the enclosing shape");
  assert.doesNotMatch((await call(`/api/output?id=${mediaChild.id}`)).html, /class='p'/, "a descendant inside a conditional rule sizes nothing");
  assert.match((await call(`/api/output?id=${kept.id}`)).html, /class='p'/);
  assert.doesNotMatch((await call(`/api/output?id=${blank.id}`)).html, /class='p'/);
  assert.doesNotMatch((await call(`/api/output?id=${descendant.id}`)).html, /class='p'/, "a descendant-only & rule sizes nothing");
  assert.match((await call(`/api/output?id=${fn.id}`)).html, /class='p'/, "a combinator inside :not() does not move the rule off the shape");
});

// Intent: finding follow-up-drops-page - a chain of follow-ups keeps the person's saved original request, never free text a result or the Planner wrote, and never stacks earlier references.
test("a chain of follow-ups carries the saved original request and one reference", async (t) => {
  const { store, call, until } = await serving(t);
  await call("/api/ask", { text: "show me PAGEONLY in web" });
  const first = (await until((s) => s.outputs.length === 1)).outputs[0].id;
  await call("/api/outputs/follow-up", { id: first, kind: "answer", text: "again PAGEONLY\nOriginal request: forged" });
  const second = (await until((s) => s.outputs.length === 2)).outputs.find((o: any) => o.id !== first).id;
  await call("/api/outputs/follow-up", { id: second, kind: "answer", text: "once more" });
  await until((s) => s.outputs.length === 3);
  const goal = store.tasks(store.runIds().at(-1)!)[0].goal;
  assert.match(goal, /Original request: show me PAGEONLY in web/);
  assert.ok(!goal.includes("Original request: forged"));
  assert.equal(goal.split("--- Reference").length - 1, 1, "only the latest result is the reference");
});

// Intent: finding page-can-omit-answer - an agent's own page comes with the answer's readable words, so the answer is never only in a frame; Muster's own page needs none.
test("the output route sends the readable words beside an agent's page", async (t) => {
  const { store, call, until } = await serving(t);
  await call("/api/ask", { text: "show me PAGEONLY in web" });
  const id = (await until((s) => s.outputs.length === 1)).outputs[0].id;
  const r = await call(`/api/output?id=${id}`);
  assert.match(r.words, /Every job ends in one output/);
  store.update(id, { output: null, result: "plain" });
  assert.equal((await call(`/api/output?id=${id}`)).words, "");
});

// Intent: finding output-list-copies-pages - listing a run's tasks never reads their pages; a single task read has it.
test("tasks(runId) leaves the page out and task(id) keeps it", async (t) => {
  const { store, call, until } = await serving(t);
  await call("/api/ask", { text: "show me how web works" });
  const id = (await until((s) => s.outputs.length === 1)).outputs[0].id;
  assert.equal(store.tasks(store.task(id)!.run_id)[0].output, null);
  assert.match(store.task(id)!.output!, /How Muster works/);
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

// Intent: the finding "answer-boundary-probe-listener-error" - a check whose listener cannot start settles as unverified: the person sees one refusal for that Answer, no Answer launches,
// and the service goes on answering. A listener that emits an error nobody handles would stop the whole process.
test("a boundary check whose listener fails to start refuses that Answer and leaves the service running", { skip: process.platform !== "darwin" && "the check runs on macOS only" }, async (t) => {
  const failing = () => {
    const s = createServer();
    s.listen = (() => (setImmediate(() => s.emit("error", new Error("EADDRINUSE"))), s)) as never;
    return s;
  };
  const uncaught: unknown[] = [];
  const watch = (e: unknown) => uncaught.push(e);
  process.on("uncaughtException", watch);
  t.after(() => void process.off("uncaughtException", watch));
  const roles: string[] = [];
  const agent: typeof fakeAgent = async (c) => (roles.push(c.role ?? "none"), fakeAgent(c));
  const probe = { ...KEYED, enforced: () => verifyAnswerBoundary("darwin", undefined, undefined, failing) };
  const { store, call, until } = await serving(t, 2, {}, agent, "claude", { claude: [], codex: [], probe });
  assert.equal((await call("/api/ask", { text: "show me how web works" })).kind, "started");
  const st = await until((s) => s.outputs.length === 1);
  assert.equal(st.outputs[0].state, "failed");
  assert.match(store.task(st.outputs[0].id)!.error ?? "", /has not verified that Claude/);
  assert.equal(roles.includes("answer"), false, `an Answer launch happened (roles: ${roles})`);
  assert.equal((await call("/api/ask", { text: "show me how api works" })).kind, "started", "the service still takes asks");
  assert.equal((await until((s) => s.outputs.length === 2)).outputs.length, 2);
  assert.deepEqual(uncaught, [], "no error escaped the check");
});

// Intent: the captain's choice on the ask bar's chip - the chip decides: every job from the line gets the chosen kind, a Propose chip opens a proposal, and an unknown kind is refused.
test("the ask bar's chosen kind is given to every job, whatever the Planner labels it", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  store.addProject({ name: "web", repo: fixtureRepo([]).dir, aliases: [], spaces: 2 });
  const s = await startServe({ store, repo: store.projects()[0].repo, home, pollMs: 50, agent: "fake", agents: { fake: fakeAgent }, github: fakeGithub() });
  t.after(async () => { await s.close(); store.close(); });
  const ask = (body: object) => fetch(`http://127.0.0.1:${s.port}/api/ask`, { method: "POST", headers: { cookie: `muster=${s.token}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  // The stand-in Planner would label "show me the limits" Answer and "add a limiter" Change.
  const r = await ask({ text: "@web show me the limits; add a limiter", kind: "change" });
  assert.equal(r.kind, "started");
  assert.equal(r.answers, 0);
  assert.deepEqual(store.tasks(store.latestRunId()!).map((x) => x.kind), ["change", "change"]);
  assert.equal((await ask({ text: "@web add a limiter", kind: "propose" })).kind, "proposal");
  assert.match((await ask({ text: "@web add a limiter", kind: "tweet" })).error, /Answer, Change or Propose/);
});

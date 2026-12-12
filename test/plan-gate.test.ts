import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import { fakeAgent, type Agent } from "../src/agents.ts";
import { startServe } from "../src/serve.ts";
import { fixtureRepo, fakeGithub } from "./helpers.ts";
import { gatePlan } from "../validation/plan-gate.ts";
import { servedEnv } from "../validation/served-env.ts";
import { startCheckService, applyServedEnv, CHECK_PROJECT } from "../validation/serve-check.ts";

// Intent: the paid production check's finding "production-check-gate-dispatch-evidence" - the Planner's reply decides whether anything starts, so this runs the gate through the
// real service: a reply that is not exactly one Answer on the one project creates no job and launches no Answer, and a qualifying reply starts exactly one, unchanged.
const reply = (text: string): Agent => async (c) => (c.role === "plan" ? { summary: text, costUsd: 0, inputTokens: 0, outputTokens: 0 } : fakeAgent(c));
const plan = (jobs: object[]): Agent => reply(JSON.stringify({ jobs }));

async function serving(t: TestContext, planner: Agent) {
  const roles: string[] = [];
  const agent: Agent = gatePlan(async (c) => (roles.push(c.role ?? "none"), planner(c)), "web");
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  for (const name of ["web", "api"]) store.addProject({ name, repo: fixtureRepo([]).dir, aliases: [], spaces: 2 });
  const s = await startServe({ store, repo: store.projects()[0].repo, home, pollMs: 50, agent: "fake", agents: { fake: agent }, github: fakeGithub() });
  t.after(async () => { await s.close(); store.close(); });
  const ask = (text: string) =>
    fetch(`http://127.0.0.1:${s.port}/api/ask`, { method: "POST", headers: { cookie: `muster=${s.token}`, "content-type": "application/json" }, body: JSON.stringify({ text }) }).then((r) => r.json());
  return { store, roles, ask };
}

const answer = { goal: "show how web works", project: "web", kind: "answer" };
const REJECTED: [string, object[]][] = [
  ["two jobs", [answer, { ...answer, goal: "and again" }]],
  ["a Change", [{ ...answer, kind: "change" }]],
  ["a Propose", [{ ...answer, kind: "propose" }]],
  ["another project", [{ ...answer, project: "api" }]],
  ["no project", [{ goal: answer.goal, kind: "answer" }]],
  ["no label", [{ goal: answer.goal, project: "web" }]],
  ["an empty jobs list", []],
];

for (const [name, jobs] of REJECTED) {
  test(`a plan of ${name} starts no job and launches no Answer`, async (t) => {
    const { store, roles, ask } = await serving(t, plan(jobs));
    const r = await ask("@web show me how web works");
    assert.ok(r.error, `the ask was refused: ${JSON.stringify(r)}`);
    assert.equal(store.runIds().length, 0);
    assert.equal(store.missions().length, 0);
    assert.equal(roles.includes("answer"), false);
  });
}

test("a Planner reply that is prose with no JSON starts no job and launches no Answer", async (t) => {
  const { store, roles, ask } = await serving(t, reply("Sure, I will show you how it works."));
  assert.ok((await ask("@web show me how web works")).error);
  assert.equal(store.runIds().length, 0);
  assert.equal(roles.includes("answer"), false);
});

test("a plan of exactly one Answer on the one project reaches start once, unchanged", async (t) => {
  const { store, roles, ask } = await serving(t, plan([answer]));
  const r = await ask("@web show me how web works");
  assert.equal(r.kind, "started");
  assert.equal(r.jobs, 1);
  assert.equal(store.missions().length, 1);
  for (let i = 0; i < 100 && !roles.includes("answer"); i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(roles.filter((x) => x === "answer").length, 1);
});

// Intent: the finding "production-check-resource-isolation" - the served environment keeps only the one key and Muster's own settings, under a disposable home.
test("the served environment drops provider routing and every other variable", () => {
  const env = servedEnv(
    { PATH: "/usr/bin", ANTHROPIC_API_KEY: "k", MUSTER_FAKE_MS: "5", ANTHROPIC_BASE_URL: "https://x", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", AWS_PROFILE: "p", HOME: "/Users/real", CLAUDE_CONFIG_DIR: "/Users/real/.claude" },
    "/tmp/disposable",
  );
  assert.deepEqual(env, { PATH: "/usr/bin", ANTHROPIC_API_KEY: "k", MUSTER_FAKE_MS: "5", HOME: "/tmp/disposable", CLAUDE_CONFIG_DIR: "/tmp/disposable" });
});

// Intent: the finding "production-check-resource-isolation" - the launcher the paid check uses routes the exact typed ask by its words (no routing call), sends the gated plan
// through the stand-in GitHub, and starts the one Answer; the environment it applies is the scrubbed one.
test("the check launcher routes the exact ask with no routing call and starts one Answer", async (t) => {
  const roles: string[] = [];
  const agent: Agent = async (c) => (roles.push(c.role ?? "none"), c.role === "plan" ? { summary: JSON.stringify({ jobs: [{ goal: "explain it", project: CHECK_PROJECT, kind: "answer" }] }), costUsd: 0, inputTokens: 0, outputTokens: 0 } : fakeAgent(c));
  const s = await startCheckService({ repo: fixtureRepo([]).dir, agent, agentName: "fake" });
  t.after(async () => { await s.close(); s.store.close(); });
  const r = await fetch(`http://127.0.0.1:${s.port}/api/ask`, { method: "POST", headers: { cookie: `muster=${s.token}`, "content-type": "application/json" }, body: JSON.stringify({ text: "show me how muster works" }) }).then((x) => x.json());
  assert.equal(r.kind, "started");
  assert.equal(roles.includes("route"), false, "no routing model call");
  for (let i = 0; i < 100 && !roles.includes("answer"); i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(roles.filter((x) => x === "answer").length, 1);
});

test("the launcher replaces the process environment with the scrubbed one", () => {
  const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", ANTHROPIC_API_KEY: "k", CLAUDE_CODE_USE_VERTEX: "1", HOME: "/Users/real" };
  applyServedEnv(env, "/tmp/disposable");
  assert.deepEqual(env, { PATH: "/usr/bin", ANTHROPIC_API_KEY: "k", HOME: "/tmp/disposable", CLAUDE_CONFIG_DIR: "/tmp/disposable" });
});

test("the check launcher puts the plan gate in front of dispatch: two jobs create none", async (t) => {
  const roles: string[] = [];
  const job = { goal: "explain it", project: CHECK_PROJECT, kind: "answer" };
  const agent: Agent = async (c) => (roles.push(c.role ?? "none"), c.role === "plan" ? { summary: JSON.stringify({ jobs: [job, job] }), costUsd: 0, inputTokens: 0, outputTokens: 0 } : fakeAgent(c));
  const s = await startCheckService({ repo: fixtureRepo([]).dir, agent, agentName: "fake" });
  t.after(async () => { await s.close(); s.store.close(); });
  const r = await fetch(`http://127.0.0.1:${s.port}/api/ask`, { method: "POST", headers: { cookie: `muster=${s.token}`, "content-type": "application/json" }, body: JSON.stringify({ text: "show me how muster works" }) }).then((x) => x.json());
  assert.ok(r.error);
  assert.equal(s.store.runIds().length, 0);
  assert.equal(roles.includes("answer"), false);
});

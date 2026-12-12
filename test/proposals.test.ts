import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import { fakeAgent } from "../src/agents.ts";
import { approveOption, hold, propose, readOptions, startRevision } from "../src/proposals.ts";
import { DEFAULT_SETTINGS, changeSettings, notices, snapshot } from "../src/serve.ts";
import { fixtureRepo } from "./helpers.ts";

const mock = (extra = {}) => ({ title: "A", summary: "s", kind: "mockup", screens: [{ name: "Main", elements: [{ label: "Go", goTo: "Next" }] }, { name: "Next", elements: [{ label: "Back" }] }], ...extra });
const diagram = { title: "B", summary: "s", kind: "diagram", nodes: [{ label: "x" }, { label: "y" }], edges: [[0, 1]] };
const read = (...o: unknown[]) => readOptions(JSON.stringify({ options: o }));

// Intent: A31 - options are mock-ups or diagrams; an answer that would draw a dead click or a stray arrow is refused whole.
test("readOptions keeps valid mock-ups and diagrams and refuses broken ones", () => {
  assert.equal(read(mock(), diagram)?.length, 2);
  assert.equal(read(mock({ screens: [{ name: "Main", elements: [{ label: "Go", goTo: "Missing" }] }] })), null, "link to a screen that is not there");
  assert.equal(read({ ...diagram, edges: [[0, 5]] }), null, "arrow to a box that is not there");
  assert.equal(read({ ...diagram, nodes: [{ label: "x" }] }), null, "one box has nothing to link");
  assert.equal(read({ title: "C", summary: "s", kind: "essay" }), null);
  assert.equal(readOptions("no json"), null);
});

function setup() {
  const web = fixtureRepo([]);
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  store.addProject({ name: "web", repo: web.dir, aliases: [], spaces: 2 });
  return { store, d: { store, agent: fakeAgent, agentName: "fake" } };
}

// Intent: A33, A129, A40 - notes go back to the same agent; the proposal is Revising meanwhile; the new version joins the old.
test("notes mark a proposal Revising, then add a version and keep the old one", async () => {
  process.env.MUSTER_FAKE_MS = "1";
  const { store, d } = setup();
  const id = await propose(d, "A settings page");
  assert.equal(store.proposal(id)!.state, "ready");
  const run = startRevision(d, id, [{ option: 0, kind: "element", target: "Main › Go", text: "make it bigger" }]);
  assert.equal(store.proposal(id)!.state, "revising");
  assert.throws(() => startRevision(d, id, [{ option: 0, kind: "text", target: "x", text: "y" }]), /not open for notes/);
  await run();
  const p = store.proposal(id)!;
  assert.equal(p.state, "ready");
  assert.deepEqual(p.versions.map((v) => v[0].title), ["Short form", "Short form (revised)"]);
  assert.equal(p.notes[0].version, 0);
  assert.throws(() => startRevision(d, id, [{ option: 9, kind: "text", target: "x", text: "y" }]), /needs its option/);
});

// Intent: A33 - a revision that cannot be read leaves the old version and says so, so the notes are not lost.
test("a failed revision returns the proposal to ready with its error", async () => {
  const { store, d } = setup();
  const id = await propose(d, "A page");
  const run = startRevision({ ...d, agent: async () => ({ summary: "nope", costUsd: 0, inputTokens: 0, outputTokens: 0 }) }, id, [{ option: 0, kind: "text", target: "x", text: "y" }]);
  await run();
  const p = store.proposal(id)!;
  assert.equal(p.state, "ready");
  assert.equal(p.versions.length, 1);
  assert.match(p.error!, /Revising didn't finish/);
});

// Intent: A128, A139 - Approve starts the picked option's mission through the Planner; Hold sets it aside and it can still be approved.
test("approving the picked option starts a mission; a held proposal can still be approved", async () => {
  const { store, d } = setup();
  const id = await propose(d, "A settings page");
  hold(store, id);
  assert.equal(store.proposal(id)!.state, "held");
  const started: number[] = [];
  const r = await approveOption({ ...d, start: (m) => started.push(m) }, id, 1, ["web"]);
  assert.equal(r.kind, "started");
  const p = store.proposal(id)!;
  assert.equal(p.state, "approved");
  assert.equal(p.picked, 1);
  assert.deepEqual(started, [p.mission_id]);
  assert.match(store.mission(p.mission_id!)!.jobs[0].goal, /Service/);
  await assert.rejects(approveOption({ ...d, start: () => {} }, id, 0, ["web"]), /cannot be approved/);
});

// Intent: finding proposal-approval-reclassifies-build - approving an option always builds, whatever label the Planner gives the request.
test("approving an option makes Change jobs even when the Planner labels the request an answer or a proposal", async () => {
  const { store, d } = setup();
  const id = await propose(d, "A settings page");
  const labelling = (kind: string): typeof d.agent => async (c) =>
    c.role === "plan" ? { summary: JSON.stringify({ jobs: [{ goal: "Build the option", kind }, { goal: "Also draw it", kind: "propose" }] }), costUsd: 0, inputTokens: 0, outputTokens: 0 } : d.agent(c);
  const r = await approveOption({ ...d, agent: labelling("answer"), start: () => {} }, id, 0, ["web"]);
  assert.equal(r.kind, "started");
  const kinds = store.mission((r as { mission: number }).mission)!.jobs.map((j) => j.kind);
  assert.deepEqual(kinds, ["change", "change"]);
});

// Intent: finding planned-proposal-project-lost - a planned Propose job's project is kept, so approving its option builds there with no second routing; any other proposal keeps the project pick.
test("approving a planned proposal builds in its own project; others still ask", async () => {
  const { store, d } = setup();
  store.addProject({ name: "api", repo: fixtureRepo([]).dir, aliases: [], spaces: 2 });
  const options = (await propose(d, "x").then((id) => store.proposal(id)!.versions[0]));
  const planned = store.addProposal("A settings page", options, "fake", "api");
  const r = await approveOption({ ...d, start: () => {} }, planned, 0);
  assert.equal(r.kind, "started");
  assert.deepEqual(store.mission((r as { mission: number }).mission)!.jobs.map((j) => j.project), ["api"]);
  assert.deepEqual(store.mission((await approveOption({ ...d, start: () => {} }, store.addProposal("A page", options, "fake", "api"), 0, ["web"]) as { mission: number }).mission)!.jobs.map((j) => j.project), ["api"], "a project named in the request cannot move a planned proposal");
  const alone = store.addProposal("A settings page", options, "fake");
  assert.equal((await approveOption({ ...d, start: () => {} }, alone, 0)).kind, "pick", "a standalone proposal is routed or picked as before");
  const gone = store.addProposal("A settings page", options, "fake", "removed-project");
  assert.equal((await approveOption({ ...d, start: () => {} }, gone, 0)).kind, "pick", "an unavailable project is picked again");
});

// Intent: A47 - a proposal that is ready, new or revised, notifies; the Settings switch turns it off.
test("notices lists a new proposal and a revised one, and honours the switch", async () => {
  process.env.MUSTER_FAKE_MS = "1";
  const { store, d } = setup();
  const empty = snapshot(store, DEFAULT_SETTINGS);
  const id = await propose(d, "A page");
  const one = snapshot(store, DEFAULT_SETTINGS);
  assert.deepEqual(notices(empty, one).map((n) => [n.kind, n.id]), [["proposal", id]]);
  const run = startRevision(d, id, [{ option: 0, kind: "text", target: "x", text: "y" }]);
  assert.equal(notices(one, snapshot(store, DEFAULT_SETTINGS)).length, 0, "revising is not ready");
  await run();
  const two = snapshot(store, DEFAULT_SETTINGS);
  assert.match(notices(one, two)[0].text, /revised/);
  assert.equal(notices(one, { ...two, settings: changeSettings(DEFAULT_SETTINGS, { notify: { proposal: false } }) }).length, 0);
});

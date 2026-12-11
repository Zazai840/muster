import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { timeLeft, oneTimeCode, isSignedOut } from "../src/spaces.ts";
import { startServe } from "../src/serve.ts";
import { fakeGithub, fixtureRepo, served } from "./helpers.ts";

type Proj = { name: string; repo: string; spaces: number; slots: { n: number; state: string; job?: string }[]; setup: null | { steps: { label: string; state: string; error?: string }[]; eta: number | null } };
const state = async (call: Awaited<ReturnType<typeof served>>["call"]) => (await (await call("/api/state")).json()) as { projects: Proj[]; github: { state: string; user: string | null; signIn: unknown } };
async function until<T>(f: () => Promise<T | false>): Promise<T> {
  const limit = Date.now() + 15000;
  for (;;) {
    const r = await f();
    if (r) return r;
    if (Date.now() > limit) assert.fail("timed out waiting for the state to change");
    await new Promise((ok) => setTimeout(ok, 50));
  }
}
const ready = (name: string) => async (c: Parameters<typeof state>[0]) => {
  const p = (await state(c)).projects.find((x) => x.name === name);
  return !!p && p.slots.every((x) => x.state === "ready") && p.setup?.steps.every((x) => x.state === "done") ? p : false;
};

// Intent: A105 - starting a space shows a time left; it shrinks as steps finish, and follows the pace so far.
test("time left sums the steps still to do, scaled by how fast the finished steps ran", () => {
  assert.equal(timeLeft([20000, 8000, 8000], []), 36000);
  assert.equal(timeLeft([20000, 8000, 8000], [10000]), 8000, "the first step took half its estimate, so the rest is expected to as well");
  assert.equal(timeLeft([20000, 8000, 8000], [20000, 8000, 8000]), 0);
});

// Intent: A117, A114 - the code on the sign-in screen is the one gh prints; a network failure is not a signed-out gh.
test("gh's words: the one-time code is found, and only an auth failure counts as signed out", () => {
  assert.equal(oneTimeCode("! First copy your one-time code: 1A2B-3C4D\nPress Enter to open github.com in your browser..."), "1A2B-3C4D");
  assert.equal(oneTimeCode("Logging in to github.com"), null);
  assert.ok(isSignedOut("To get started with GitHub CLI, please run:  gh auth login"));
  assert.ok(isSignedOut("gh: Bad credentials (HTTP 401)"));
  assert.equal(isSignedOut("error connecting to api.github.com"), false);
});

// Intent: A114 - sign in, pick repos, spaces created; each project gets its own spaces (A17).
test("adding a repo fetches it, creates its spaces and lists each as ready", async () => {
  const web = fixtureRepo([]), api = fixtureRepo([]);
  const gh = fakeGithub({ "me/web": web.dir, "me/api": api.dir });
  const { call, home, store, done } = await served(0, gh);
  assert.deepEqual(await (await call("/api/repos")).json().then((r: { fullName: string }[]) => r.map((x) => x.fullName)), ["me/web", "me/api"]);
  const r = await (await call("/api/projects", { repos: ["me/web", "me/api"], spaces: 2 })).json();
  assert.deepEqual(r, [{ ok: true, name: "web" }, { ok: true, name: "api" }]);
  const w = await until(() => ready("web")(call));
  await until(() => ready("api")(call));
  assert.equal(w.repo, join(home, "projects", "web"));
  assert.deepEqual(w.slots.map((s) => s.state), ["ready", "ready"]);
  for (const n of [1, 2]) assert.ok(existsSync(join(w.repo, ".muster", "spaces", "web", String(n), "README.md")), `space web/${n} holds the repo`);
  assert.match(readFileSync(join(w.repo, ".git", "info", "exclude"), "utf8"), /\.muster/);
  assert.deepEqual(store.projects().map((p) => [p.name, p.spaces]), [["api", 2], ["web", 2]]);
  assert.deepEqual(gh.st.cloned.sort(), ["me/api", "me/web"]);
  await done();
});

// Intent: A79 - a failed step says what happened and what next; Retry carries on without starting over.
test("a failed fetch shows on its step, and Retry finishes the spaces", async () => {
  const web = fixtureRepo([]);
  const { call, done } = await served(0, fakeGithub({ "me/web": web.dir }, { failClone: ["me/web"] }));
  await call("/api/projects", { repos: ["me/web"], spaces: 1 });
  const bad = await until(async () => (await state(call)).projects[0]?.setup?.steps.find((s) => s.state === "failed"));
  assert.ok(bad);
  assert.equal(bad.label, "Fetch web");
  assert.match(bad.error!, /could not read from remote repository me\/web/);
  assert.equal((await call("/api/projects/retry", { name: "web" })).status, 200);
  await until(() => ready("web")(call));
  await done();
});

// Intent: A45 - closing a space removes the last one only when it is idle, and a project keeps one.
test("closing a space removes the last idle space; a busy one, the only one and an unknown project are refused", async () => {
  const web = fixtureRepo([]);
  const { call, store, done } = await served(0, fakeGithub({ "me/web": web.dir }));
  await call("/api/projects", { repos: ["me/web"], spaces: 3 });
  const p = await until(() => ready("web")(call));
  const run = store.createRun("claude", 1, "base", ["job"], "default", { name: "web", base: "base" });
  store.update(store.tasks(run)[0].id, { status: "running", space: "web/3" });
  const busy = await call("/api/spaces/close", { name: "web" });
  assert.equal(busy.status, 400);
  assert.match((await busy.json()).error, /web\/3 is running a job/);
  store.update(store.tasks(run)[0].id, { status: "done", space: "web/3" });
  assert.equal((await call("/api/spaces/close", { name: "web" })).status, 200);
  assert.equal(store.project("web")!.spaces, 2);
  assert.equal(existsSync(join(p.repo, ".muster", "spaces", "web", "3")), false);
  assert.ok(existsSync(join(p.repo, ".muster", "spaces", "web", "2", ".git")));
  assert.equal((await call("/api/spaces/close", { name: "web" })).status, 200);
  const last = await call("/api/spaces/close", { name: "web" });
  assert.match((await last.json()).error, /keeps at least one space/);
  assert.equal((await call("/api/spaces/close", { name: "nope" })).status, 400);
  await done();
});

// Intent: A117 - a sign-in that was held and is gone shows the full sign-in screen; a sign-in never made is first use; no network changes nothing.
test("GitHub state: never, in, expired, and an unreachable GitHub keeps what was known", async () => {
  const gh = fakeGithub({}, { user: null });
  const { call, s, store, fx, home, done } = await served(0, gh);
  assert.equal((await state(call)).github.state, "never");
  assert.equal((await call("/api/repos")).status, 401);
  assert.deepEqual(await (await call("/api/github/sign-in", {})).json(), { code: "ABCD-1234", url: "https://github.com/login/device" });
  assert.equal((await state(call)).github.signIn !== null, true);
  gh.st.user = "me";
  const g = await until(async () => { const x = (await state(call)).github; return x.state === "in" && x; });
  assert.deepEqual(g, { state: "in", user: "me", signIn: null });
  assert.equal(JSON.parse(readFileSync(join(home, "github.json"), "utf8")).user, "me");

  const relaunch = async () => {
    await s.close();
    const again = await startServe({ store, repo: fx.dir, home, pollMs: 50, github: gh });
    return { again, get: async () => ((await (await fetch(`http://127.0.0.1:${again.port}/api/state`, { headers: { cookie: `muster=${again.token}` } })).json()) as { github: { state: string } }).github.state };
  };
  gh.st.offline = true;
  let r = await relaunch();
  assert.equal(await r.get(), "in", "no network is not an expired sign-in");
  gh.st.offline = false;
  gh.st.user = null;
  await r.again.close();
  r = await relaunch();
  assert.equal(await r.get(), "expired");
  await r.again.close();
  store.close();
});

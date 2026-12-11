import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import { startServe, snapshot, notices, changeSettings, DEFAULT_SETTINGS, serveFile } from "../src/serve.ts";
import { served, fakeGithub } from "./helpers.ts";
import { seedMany } from "./seed.ts";

// Intent: brief - the service answers only a window that holds this launch's token, on its own host and origin.
test("a request without the launch token, or from another host or origin, is refused", async () => {
  const { s, call, home, done } = await served(2);
  const url = `http://127.0.0.1:${s.port}`;
  assert.equal((await fetch(`${url}/api/state`)).status, 401);
  assert.equal((await fetch(`${url}/api/state`, { headers: { cookie: `muster=${"0".repeat(48)}` } })).status, 401);
  assert.equal((await call("/api/state", undefined, { origin: "http://evil.example" })).status, 403);
  // fetch will not send a made-up Host header, so a raw request stands in for a rebinding page.
  const rebound = await new Promise<number>((ok) => request({ port: s.port, host: "127.0.0.1", path: "/api/state", headers: { host: "evil.example", cookie: `muster=${s.token}` } }, (r) => { r.resume(); ok(r.statusCode!); }).end());
  assert.equal(rebound, 403);
  assert.equal((await fetch(`${url}/api/approve`, { method: "POST", body: "{}" })).status, 401);
  const ok = await fetch(`${url}/?token=${s.token}`, { redirect: "manual" });
  assert.equal(ok.status, 302);
  assert.match(ok.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict/);
  assert.equal(JSON.parse(readFileSync(serveFile(home), "utf8")).token, s.token);
  await done();
  assert.equal(existsSync(serveFile(home)), false);
});

// Intent: brief - the store's inbox actions run through the service, and nothing merges until a request names it.
test("approve, ready pile and drop work over the service; a flagged result is not in the pile", async () => {
  const { fx, call, done } = await served(6);
  const head = fx.git("rev-parse", "HEAD");
  const st = await (await call("/api/state")).json();
  assert.deepEqual(st.inbox.flagged.map((i: { id: number }) => i.id), [3]);
  assert.equal(st.inbox.ready.length, 5);
  assert.equal(fx.git("rev-parse", "HEAD"), head, "serving merged something");

  const pile = await (await call("/api/approve-ready", {})).json();
  assert.equal(pile.length, 5);
  assert.ok(pile.every((r: { ok: boolean }) => r.ok));
  assert.equal(fx.git("ls-files", "f3.txt").trim(), "");
  assert.equal((await (await call("/api/state")).json()).inbox.mergedToday, 5);
  assert.deepEqual(await (await call("/api/drop", { id: 3 })).json(), { ok: true });
  assert.deepEqual(await (await call("/api/approve", { id: 3 })).json(), { ok: false, error: "task 3 is not in the inbox" });
  await done();
});

// Intent: brief - live updates, and a system notification when a flagged result arrives.
test("a change in the store reaches a listening window as a state event, and a new flag as a notify event", async () => {
  const { store, call, done } = await served(2);
  const res = await call("/api/events");
  const reader = res.body!.getReader();
  let text = "";
  let pending = reader.read();
  const until = async (re: RegExp) => {
    const limit = Date.now() + 5000;
    while (!re.test(text)) {
      if (Date.now() > limit) assert.fail(`no event matching ${re}; got: ${text}`);
      const got = await Promise.race([pending, new Promise<null>((ok) => setTimeout(ok, 200, null))]);
      if (got) { text += new TextDecoder().decode(got.value); pending = reader.read(); }
    }
  };
  await until(/event: state/);
  store.update(1, { facts: JSON.stringify({ ...JSON.parse(store.task(1)!.facts!), gate: { state: "failed", tail: "# fail 1" } }) });
  await until(/event: notify\ndata: .*"kind":"flag".*"id":1/);
  assert.match(text, /Flagged: the checks fail\./);
  await reader.cancel();
  await done();
});

// Intent: A47 - notify only for the four events; each can be switched off in Settings.
test("notices lists new flagged results and waiting agents, and honours the switches", () => {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  seedMany(store, 20);
  const after = snapshot(store, DEFAULT_SETTINGS);
  const empty = { ...after, inbox: { ...after.inbox, flagged: [] }, team: after.team.filter((r) => r.state !== "Waits on you") };
  const found = notices(empty, after);
  assert.equal(found.filter((n) => n.kind === "flag").length, after.inbox.flagged.length);
  assert.equal(found.filter((n) => n.kind === "question").length, 2);
  assert.equal(notices(after, after).length, 0);
  const quiet = { ...after, settings: changeSettings(DEFAULT_SETTINGS, { notify: { flag: false, question: false } }) };
  assert.equal(notices(empty, quiet).length, 0);
  store.close();
});

// Intent: A137, A66 - Appearance and Cost are saved; nothing but known values gets in.
test("settings change only to known values and persist across a restart", async () => {
  assert.throws(() => changeSettings(DEFAULT_SETTINGS, { theme: "neon" }), /theme/);
  assert.throws(() => changeSettings(DEFAULT_SETTINGS, { subscriptions: ["Bard"] }), /subscriptions/);
  assert.throws(() => changeSettings(DEFAULT_SETTINGS, { allowanceUsd: -1 }), /allowanceUsd/);
  const { call, home, done, store, fx, s } = await served(1);
  assert.equal((await call("/api/settings", { theme: "light", currency: "gbp" })).status, 200);
  assert.equal((await call("/api/settings", { theme: "neon" })).status, 400);
  await s.close();
  const again = await startServe({ store, repo: fx.dir, home, github: fakeGithub() });
  const r = await fetch(`http://127.0.0.1:${again.port}/api/state`, { headers: { cookie: `muster=${again.token}` } });
  const j = await r.json();
  assert.equal(j.settings.theme, "light");
  assert.equal(j.settings.currency, "gbp");
  await again.close();
  store.close();
  void home; void done;
});

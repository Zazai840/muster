import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const launcher = join(import.meta.dirname, "..", "electron", "smoke.mjs");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Bounded: a launcher that never exits is killed after `ms`, so a broken guard fails the assertion instead of hanging the run.
const finished = (p: ReturnType<typeof spawn>, ms = 60_000) => new Promise<{ code: number | null; err: string }>((ok) => {
  let err = "";
  const timer = setTimeout(() => { p.kill("SIGKILL"); ok({ code: null, err: `${err}\nthe launch check did not exit within ${ms} ms` }); }, ms);
  p.stderr!.on("data", (d) => (err += d));
  p.on("error", (e) => { clearTimeout(timer); ok({ code: null, err: `${err}\n${e.message}` }); });
  p.on("exit", (code) => { clearTimeout(timer); ok({ code, err }); });
});

// The launcher makes its disposable folder under the temp directory, so each test gives it a private one and counts only what that folder holds.
function scratch() {
  const root = mkdtempSync(join(tmpdir(), "muster-smoke-test-"));
  const temp = join(root, "tmp");
  mkdirSync(temp);
  const env = { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp };
  const left = () => readdirSync(temp).filter((n) => n.startsWith("muster-smoke-"));
  return { root, env, left, done: () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}

// Intent: finding output-smoke-cleanup - a launch check whose service cannot be started ends with a clear failure and leaves no folder. It starts no window, so it covers only the service's own startup.
test("the launch check fails cleanly and leaves no folder when its service cannot start", async () => {
  const s = scratch();
  try {
    const p = spawn(process.execPath, [launcher], { env: { ...s.env, MUSTER_SMOKE_NODE: join(s.root, "missing-node") }, stdio: ["ignore", "ignore", "pipe"] });
    const r = await finished(p);
    assert.equal(r.code, 1);
    assert.match(r.err, /could not start \(ENOENT\)/);
    assert.deepEqual(s.left(), []);
  } finally { s.done(); }
});

// Intent: finding output-smoke-cleanup - interrupting the check before its service is ready, twice, while the service is slow to leave, ends with no service and no folder. A signal reaches a Node handler only on POSIX systems.
test("the launch check stops a slow-to-leave service and removes its folder when interrupted before ready", { skip: process.platform === "win32" }, async () => {
  const s = scratch();
  let p: ReturnType<typeof spawn> | undefined;
  try {
    const service = join(s.root, "service.mjs");
    writeFileSync(service, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(s.root, "pid"))}, String(process.pid));
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 2000)); setTimeout(() => process.exit(0), 90000); setInterval(() => {}, 1000);`);
    p = spawn(process.execPath, [launcher], { env: { ...s.env, MUSTER_SMOKE_SERVICE: service, MUSTER_SMOKE_READY_MS: "30000" }, stdio: ["ignore", "ignore", "pipe"] });
    const out = finished(p);
    for (let i = 0; i < 300 && !existsSync(join(s.root, "pid")); i++) await new Promise((ok) => setTimeout(ok, 100));
    const pid = Number(readFileSync(join(s.root, "pid"), "utf8"));
    p.kill("SIGINT");
    await new Promise((ok) => setTimeout(ok, 300));
    p.kill("SIGTERM");
    const r = await out;
    assert.equal(r.code, 1);
    assert.match(r.err, /launch check was stopped/);
    assert.equal(alive(pid), false, "the service is gone when the launcher exits");
    assert.deepEqual(s.left(), [], "the disposable folder is gone");
  } finally {
    // The stand-in and the launcher are this test's own children: whatever a broken launcher left running is stopped here.
    if (p && p.exitCode === null) p.kill("SIGKILL");
    try { process.kill(Number(readFileSync(join(s.root, "pid"), "utf8")), "SIGKILL"); } catch { /* already gone, or never started */ }
    s.done();
  }
});

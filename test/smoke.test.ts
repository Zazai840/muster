import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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

/** The pid the stand-in service published, only while it is alive and its command line names the fixture's own program; otherwise 0. */
function standIn(root: string, program: string): number {
  try {
    const pid = Number(readFileSync(join(root, "pid"), "utf8"));
    if (!Number.isInteger(pid) || pid <= 1 || !alive(pid)) return 0;
    return execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }).includes(program) ? pid : 0;
  } catch { return 0; }
}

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
  const service = join(s.root, "service.mjs");
  try {
    // The pid is published by a rename once the signal handler exists, so a reader sees all of it or none, and a pid means the handler is installed.
    writeFileSync(service, `import { renameSync, writeFileSync } from "node:fs";
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 2000)); setTimeout(() => process.exit(0), 90000); setInterval(() => {}, 1000);
writeFileSync(${JSON.stringify(join(s.root, "pid.tmp"))}, String(process.pid)); renameSync(${JSON.stringify(join(s.root, "pid.tmp"))}, ${JSON.stringify(join(s.root, "pid"))});`);
    p = spawn(process.execPath, [launcher], { env: { ...s.env, MUSTER_SMOKE_SERVICE: service, MUSTER_SMOKE_READY_MS: "30000" }, stdio: ["ignore", "ignore", "pipe"] });
    const out = finished(p);
    for (let i = 0; i < 300 && !existsSync(join(s.root, "pid")); i++) await new Promise((ok) => setTimeout(ok, 100));
    const pid = standIn(s.root, service);
    assert.ok(pid, "the stand-in service started");
    p.kill("SIGINT");
    await new Promise((ok) => setTimeout(ok, 300));
    p.kill("SIGTERM");
    const r = await out;
    assert.equal(r.code, 1);
    assert.match(r.err, /launch check was stopped/);
    assert.equal(alive(pid), false, "the service is gone when the launcher exits");
    assert.deepEqual(s.left(), [], "the disposable folder is gone");
  } finally {
    // The stand-in and the launcher are this test's own children: whatever a broken launcher left running is stopped here. Each stop is best effort (the process may have just exited) and the folder is removed regardless.
    try { if (p && p.exitCode === null) p.kill("SIGKILL"); } catch { /* already gone */ }
    // Only a pid that is a whole number above 1 and still names this fixture's own program is signalled; a missing, partial or reused pid is left alone.
    try { const left = standIn(s.root, service); if (left) process.kill(left, "SIGKILL"); } catch { /* exited between the check and the signal */ }
    s.done();
  }
});

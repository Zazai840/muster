import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const launcher = join(import.meta.dirname, "..", "electron", "smoke.mjs");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const folders = () => new Set(readdirSync(tmpdir()).filter((n) => n.startsWith("muster-smoke-")));

// A service stand-in that records its pid and takes two seconds to leave after SIGTERM, so the launcher's cleanup is still running when a second interrupt arrives.
function standIn(dir: string) {
  const file = join(dir, "service.mjs");
  writeFileSync(file, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(dir, "pid"))}, String(process.pid));
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 2000)); setInterval(() => {}, 1000);`);
  return file;
}
const finished = (p: ReturnType<typeof spawn>) => new Promise<{ code: number | null; err: string }>((ok) => { let err = ""; p.stderr!.on("data", (d) => (err += d)); p.on("exit", (code) => ok({ code, err })); });

// Intent: finding output-smoke-cleanup - one shared cleanup for every way out: an interrupt during startup, repeated while the service is slow to leave, ends with no service and no folder; a failed spawn does too.
test("the launch check leaves no service or folder after repeated interrupts or a failed spawn", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "muster-smoke-test-"));
  const before = folders();
  try {
    const p = spawn(process.execPath, [launcher], { env: { ...process.env, MUSTER_SMOKE_SERVICE: standIn(scratch), MUSTER_SMOKE_READY_MS: "30000" }, stdio: ["ignore", "ignore", "pipe"] });
    const out = finished(p);
    for (let i = 0; i < 300 && !existsSync(join(scratch, "pid")); i++) await new Promise((ok) => setTimeout(ok, 100));
    const pid = Number(readFileSync(join(scratch, "pid"), "utf8"));
    p.kill("SIGINT");
    await new Promise((ok) => setTimeout(ok, 300));
    p.kill("SIGTERM");
    const r = await out;
    assert.equal(r.code, 1);
    assert.match(r.err, /launch check was stopped/);
    assert.equal(alive(pid), false, "the service is gone when the launcher exits");
    assert.deepEqual([...folders()].filter((n) => !before.has(n)), [], "the disposable folder is gone");

    const bad = spawn(process.execPath, [launcher], { env: { ...process.env, MUSTER_SMOKE_NODE: join(scratch, "missing-node") }, stdio: ["ignore", "ignore", "pipe"] });
    const b = await finished(bad);
    assert.equal(b.code, 1);
    assert.match(b.err, /could not start \(ENOENT\)/);
    assert.deepEqual([...folders()].filter((n) => !before.has(n)), []);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

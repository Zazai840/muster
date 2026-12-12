// The launch check's lifecycle. It owns everything it starts: the disposable home and profile, the service from the moment it is spawned, and Electron.
// Every way out (done, failed, stalled, interrupted) stops both and deletes the folder, and the whole run is bounded.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "muster-smoke-"));
const home = join(dir, "home");
mkdirSync(home);
mkdirSync(join(dir, "gh-config"));
const env = { ...process.env, MUSTER_SMOKE_DIR: dir, MUSTER_HOME: home, MUSTER_SMOKE: "1",
  // The service answers as a signed-in "smoke" itself, so no `gh` program runs on any platform.
  MUSTER_GITHUB_STANDIN: "1",
  // Independent of the service's own code: a real `gh`, were one ever started, finds an empty configuration and no token, so it reads no account.
  GH_CONFIG_DIR: join(dir, "gh-config") };
for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]) delete env[k];
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const procs = [];
const stop = async (p) => {
  if (p.exitCode !== null || p.signalCode) return;
  const gone = new Promise((ok) => p.once("exit", ok));
  p.kill("SIGTERM");
  if ((await Promise.race([gone, sleep(3000).then(() => "late")])) === "late") { p.kill("SIGKILL"); await Promise.race([gone, sleep(2000)]); }
};
let code = 1;
async function run() {
  if (spawnSync("node", [join(root, "electron", "smoke-seed.ts")], { env, cwd: root, timeout: 30_000 }).status !== 0) throw new Error("the launch check could not prepare its output");
  // MUSTER_SMOKE_SERVICE points a test at a stand-in program; the check then proves what it does when the service never becomes ready.
  const service = process.env.MUSTER_SMOKE_SERVICE ? [process.env.MUSTER_SMOKE_SERVICE] : [join(root, "bin", "muster"), "serve", "--repo", process.cwd()];
  const svc = spawn("node", service, { env, stdio: "ignore", windowsHide: true });
  procs.push(svc);
  let exited = false;
  svc.once("exit", () => (exited = true));
  const wait = Number(process.env.MUSTER_SMOKE_READY_MS) || 10_000;
  for (let t = 0; !existsSync(join(home, "serve.json")); t += 100) {
    if (exited) throw new Error("muster serve stopped before it was ready; is node 24 or newer on the PATH?");
    if (t >= wait) throw new Error("muster serve did not become ready in time");
    await sleep(100);
  }
  const electron = (await import("electron")).default;
  const win = spawn(electron, [root, "--smoke", ...process.argv.slice(2)], { stdio: "inherit", env });
  procs.push(win);
  const timer = setTimeout(() => win.kill("SIGKILL"), 120_000);
  code = await new Promise((ok) => { win.on("exit", (c) => ok(c ?? 1)); win.on("error", () => ok(1)); });
  clearTimeout(timer);
}
const done = async (c) => {
  for (const p of procs.reverse()) await stop(p);
  // Electron's helper processes may still be writing their profile for a moment after it exits.
  await sleep(1000);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(c);
};
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => done(1));
await run().catch((e) => { console.error(String(e.message ?? e)); code = 1; });
await done(code);

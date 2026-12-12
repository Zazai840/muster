// The launch check's lifecycle: it owns the disposable folder and the service, bounds the whole run, and cleans up on every way out.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "muster-smoke-"));
const electron = (await import("electron")).default;
const child = spawn(electron, [join(import.meta.dirname, ".."), "--smoke", ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, MUSTER_SMOKE_DIR: dir } });
let timedOut = false;
const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 120_000);
const code = await new Promise((ok) => { child.on("exit", (c) => ok(c ?? 1)); child.on("error", () => ok(1)); });
clearTimeout(timer);
// The service may outlive a killed window, so it is stopped by the pid it recorded in the disposable home.
try { process.kill(JSON.parse(readFileSync(join(dir, "home", "serve.json"), "utf8")).pid); } catch {}
await new Promise((ok) => setTimeout(ok, 1500));
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
if (timedOut) console.error("the launch check took too long and was stopped");
process.exit(timedOut ? 1 : code);

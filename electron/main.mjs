// The window. The team lives in `muster serve`, a separate process this file starts once and never stops,
// so closing or quitting the window leaves the team running.
import { app, BrowserWindow, Notification } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { guardFrames } from "./guard.mjs";

const smoke = process.argv.includes("--smoke");
let child = null;
if (smoke) {
  // A launch check touches no account: its own home, its own Electron profile, and a GitHub stand-in inside the service, so no GitHub sign-in is read.
  // The launcher (electron/smoke.mjs) owns this folder and deletes it once Electron and its helper processes are gone.
  const dir = process.env.MUSTER_SMOKE_DIR;
  if (!dir) { console.error("run the launch check with npm run smoke"); process.exit(1); }
  process.env.MUSTER_HOME = join(dir, "home");
  mkdirSync(process.env.MUSTER_HOME);
  app.setPath("userData", join(dir, "profile"));
  // The service reads this and answers as a signed-in "smoke" itself, so no `gh` program runs on any platform.
  process.env.MUSTER_GITHUB_STANDIN = "1";
  process.env.MUSTER_SMOKE = "1";
  // Independent of the service's own code: a real `gh`, were one ever started, finds an empty configuration and no token, so it is signed out and reads no account.
  mkdirSync(join(dir, "gh-config"));
  process.env.GH_CONFIG_DIR = join(dir, "gh-config");
  for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]) delete process.env[k];
}
const home = process.env.MUSTER_HOME || join(homedir(), ".muster");
const root = join(import.meta.dirname, "..");
// The launch check needs a finished output to look at, in its own disposable home.
if (smoke && spawnSync("node", [join(root, "electron", "smoke-seed.ts")], { env: process.env, cwd: root }).status !== 0) { console.error("the launch check could not prepare its output"); process.exit(1); }
const serveFile = join(home, "serve.json");
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function alive() {
  try {
    const s = JSON.parse(readFileSync(serveFile, "utf8"));
    process.kill(s.pid, 0);
    const r = await fetch(`http://127.0.0.1:${s.port}/api/state`, { headers: { cookie: `muster=${s.token}` } });
    return r.ok ? s : null;
  } catch {
    return null;
  }
}

async function ensureServe() {
  let s = await alive();
  if (s) return s;
  // The service outlives the window, except under the launch check, which keeps a handle on it so it can stop it on every way out.
  child = spawn("node", [join(root, "bin", "muster"), "serve", "--repo", process.env.MUSTER_REPO || process.cwd()], { detached: !smoke, stdio: "ignore", windowsHide: true, env: { ...process.env, MUSTER_HOME: home } });
  if (!smoke) child.unref();
  // Ten seconds, and a service that has already exited is not waited for.
  let gone = false;
  child.once("exit", () => (gone = true));
  for (let i = 0; i < 100 && !gone && !(s = existsSync(serveFile) && (await alive())); i++) await sleep(100);
  if (!s) throw new Error("muster serve did not start; is node 24 or newer on the PATH?");
  return s;
}

let win = null;
let player = null;
let svc = null;
const url = () => `http://127.0.0.1:${svc.port}/?token=${svc.token}`;

function openWindow() {
  if (win && !win.isDestroyed()) return win.show();
  win = new BrowserWindow({ width: 1280, height: 800, minWidth: 640, minHeight: 480, title: "Muster", show: !smoke || process.argv.includes("--show") });
  // A page in an Outputs frame may carry a link; the frame may show its own page and nothing else.
  guardFrames(win.webContents);
  win.loadURL(url());
  win.on("closed", () => (win = null));
  return win;
}

// The tick plays from a window of its own so it sounds even while the main window is closed.
async function tick() {
  if (!player || player.isDestroyed()) {
    player = new BrowserWindow({ show: false, webPreferences: { autoplayPolicy: "no-user-gesture-required" } });
    await player.loadURL(url());
  }
  player.webContents.executeJavaScript("new Audio('/tick.wav').play()").catch(() => {});
}

// Notices come from the service's event stream, the same one the window reads.
async function listen() {
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${svc.port}/api/events`, { headers: { cookie: `muster=${svc.token}` } });
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let end;
        while ((end = buf.indexOf("\n\n")) >= 0) {
          const [ev, data] = buf.slice(0, end).split("\n");
          buf = buf.slice(end + 2);
          if (ev !== "event: notify") continue;
          const n = JSON.parse(data.slice(6));
          const note = new Notification({ title: n.title, body: n.text, silent: true });
          note.on("click", openWindow);
          note.show();
          tick();
        }
      }
    } catch {}
    await sleep(2000);
  }
}

// The launch check's look at a real Outputs frame: it is sealed, carries nothing that runs or leads away, and a navigation attempt leaves it on its own page.
async function checkOutputFrame() {
  const js = (code) => win.webContents.executeJavaScript(code);
  // The stand-in answered for GitHub, so no real sign-in was read.
  let user = null;
  for (let i = 0; i < 50 && user !== "smoke"; i++) {
    user = await js("fetch('/api/state').then((r) => r.json()).then((s) => s.github?.user ?? null)").catch(() => null);
    if (user !== "smoke") await sleep(100);
  }
  if (user !== "smoke") throw new Error(`the launch check did not run on its GitHub stand-in `);
  await js("location.hash = '#outputs'");
  let frame = null;
  for (let i = 0; i < 50 && !frame; i++) {
    frame = await js("(() => { const f = document.querySelector('iframe.outframe'); return f && f.srcdoc ? { sandbox: f.getAttribute('sandbox'), srcdoc: f.srcdoc } : null; })()");
    if (!frame) await sleep(100);
  }
  if (!frame) throw new Error("the Outputs screen never showed an output frame");
  if (frame.sandbox !== "") throw new Error(`the output frame is not sealed (sandbox=${JSON.stringify(frame.sandbox)})`);
  if (!frame.srcdoc.includes("Smoke output") || !frame.srcdoc.includes("<rect")) throw new Error("the output frame lost the figure it was given");
  if (/<script|href=["']?http|<a\b/i.test(frame.srcdoc)) throw new Error("the output frame still carries a script or a link");
  // srcdoc wins over src, so it goes first: what is tried is a real navigation of the frame to the service.
  await js("(() => { const f = document.querySelector('iframe.outframe'); f.removeAttribute('srcdoc'); f.src = location.origin + '/api/state'; })()");
  await sleep(800);
  const urls = win.webContents.mainFrame.frames.map((f) => f.url);
  if (!urls.length || urls.some((u) => !/^about:(srcdoc|blank)$/.test(u))) throw new Error(`the output frame left its page: ${urls.join(", ")}`);
}

// Under the launch check every exit stops the service it started and deletes its disposable home and profile; the real app's service lifetime is untouched.
async function finish(code) {
  if (smoke) {
    for (const pid of new Set([child?.pid, svc?.pid])) if (pid) try { process.kill(pid); } catch {}
    if (child && child.exitCode === null) await Promise.race([new Promise((ok) => child.once("exit", ok)), sleep(3000)]);
  }
  app.exit(code);
}

app.whenReady().then(async () => {
  // A launch check that cannot start its service fails at once instead of waiting.
  try { svc = await ensureServe(); } catch (e) {
    if (!smoke) throw e;
    console.error(String(e));
    return finish(1);
  }
  openWindow();
  if (smoke) {
    // Launch check for CI: the window must reach the Inbox heading, then the app exits.
    try {
      for (let i = 0; i < 100; i++) {
        const h = await win.webContents.executeJavaScript("document.querySelector('main h1')?.textContent").catch(() => null);
        if (h === "Inbox") {
          await checkOutputFrame();
          console.log("SMOKE OK: window shows Inbox and a sealed Output frame that cannot leave its page");
          return finish(0);
        }
        await sleep(200);
      }
      throw new Error("the window never showed the Inbox");
    } catch (e) {
      console.error(String(e));
      return finish(1);
    }
  }
  listen();
});
app.on("activate", () => svc && openWindow());
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());

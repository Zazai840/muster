// The window. The team lives in `muster serve`, a separate process this file starts once and never stops,
// so closing or quitting the window leaves the team running.
import { app, BrowserWindow, Notification } from "electron";
import { spawn } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { allowFrameNavigation } from "./guard.mjs";

const smoke = process.argv.includes("--smoke");
if (smoke) process.env.MUSTER_HOME = mkdtempSync(join(tmpdir(), "muster-smoke-"));
const home = process.env.MUSTER_HOME || join(homedir(), ".muster");
const root = join(import.meta.dirname, "..");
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
  spawn("node", [join(root, "bin", "muster"), "serve", "--repo", process.env.MUSTER_REPO || process.cwd()], { detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, MUSTER_HOME: home } }).unref();
  for (let i = 0; i < 100 && !(s = existsSync(serveFile) && (await alive())); i++) await sleep(100);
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
  win.webContents.on("will-frame-navigate", (e) => {
    if (!allowFrameNavigation(e)) e.preventDefault();
  });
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

app.whenReady().then(async () => {
  svc = await ensureServe();
  openWindow();
  if (smoke) {
    // Launch check for CI: the window must reach the Inbox heading, then the app exits.
    try {
      for (let i = 0; i < 100; i++) {
        const h = await win.webContents.executeJavaScript("document.querySelector('main h1')?.textContent").catch(() => null);
        if (h === "Inbox") {
          console.log("SMOKE OK: window shows Inbox");
          process.kill(svc.pid);
          return app.exit(0);
        }
        await sleep(200);
      }
      throw new Error("the window never showed the Inbox");
    } catch (e) {
      console.error(String(e));
      try { process.kill(svc.pid); } catch {}
      return app.exit(1);
    }
  }
  listen();
});
app.on("activate", () => svc && openWindow());
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());

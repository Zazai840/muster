// node record.mjs [clip-id ...]  → out/<id>.mp4, 1920x1080, 30 fps, H.264.
// Each frame is a screenshot of the scene at an exact time, so a clip's length is frames/30 and cannot drift.
import { chromium } from "playwright-core";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ffmpeg from "ffmpeg-static";

const here = dirname(fileURLToPath(import.meta.url));
const FPS = 30, TOLERANCE = 0.5;
const clips = JSON.parse(readFileSync(join(here, "clips.json"), "utf8"));
const wanted = process.argv.slice(2);
const out = join(here, "out");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
let failed = false;
for (const c of clips.filter((c) => !wanted.length || wanted.includes(c.id))) {
  const frames = join(out, `${c.id}-frames`);
  rmSync(frames, { recursive: true, force: true });
  mkdirSync(frames);
  await page.goto(pathToFileURL(join(here, "scenes", `${c.id}.html`)).href + "?seek");
  await page.evaluate(() => document.fonts.ready);
  const duration = await page.evaluate(() => window.DURATION);
  if (Math.abs(duration - c.seconds) > TOLERANCE) throw new Error(`${c.id}: scene says ${duration}s, slot is ${c.seconds}s`);
  const n = Math.round(c.seconds * FPS);
  for (let f = 0; f < n; f++) {
    await page.evaluate((t) => window.seek(t), f / FPS);
    await page.screenshot({ path: join(frames, String(f).padStart(5, "0") + ".png") });
  }
  const mp4 = join(out, `${c.id}.mp4`);
  execFileSync(ffmpeg, ["-y", "-v", "error", "-framerate", String(FPS), "-i", join(frames, "%05d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-movflags", "+faststart", "-an", mp4]);
  rmSync(frames, { recursive: true });
  const info = spawnSync(ffmpeg, ["-i", mp4], { encoding: "utf8" }).stderr; // -i alone exits non-zero by design
  const [, h, m, sec] = /Duration: (\d+):(\d+):([\d.]+)/.exec(info);
  const len = +h * 3600 + +m * 60 + +sec;
  const size = /, (\d{3,5}x\d{3,5})/.exec(info)?.[1];
  const ok = Math.abs(len - c.seconds) <= TOLERANCE && size === "1920x1080";
  failed ||= !ok;
  console.log(`${ok ? "ok  " : "FAIL"} ${c.id}  ${len.toFixed(2)} s (slot ${c.seconds} s)  ${size}`);
}
await browser.close();
process.exitCode = failed ? 1 : 0;

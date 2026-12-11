// node cut.mjs --voice <voice.wav> --timings <voice.timings.json> --out <cut.mp4> [--face <face.mp4>]
// Cuts the Muster intro: the face slot (0:00 to 0:04), then the nine screen clips in clips.json order,
// under the 60 s voice-over, with its lines burned in as captions. 1920x1080, 30 fps, H.264, AAC.
// Without --face the face slot is a labelled stand-in card, so the cut runs before the face-cam take exists.
import ffmpegPath from "ffmpeg-static";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    voice: { type: "string" },
    timings: { type: "string" },
    face: { type: "string" },
    out: { type: "string" },
    temp: { type: "string" },
  },
});
if (!values.voice || !values.timings || !values.out) {
  throw new Error("usage: node cut.mjs --voice <wav> --timings <json> --out <mp4> [--face <mp4>] [--temp <dir>]");
}

const FACE_SECONDS = 4, TOTAL = 60, FPS = 30, TOLERANCE = 0.5;
const clips = JSON.parse(readFileSync(join(here, "clips.json"), "utf8"));
const timings = JSON.parse(readFileSync(values.timings, "utf8"));
const temp = resolve(values.temp ?? join(here, "out", "cut"));
rmSync(temp, { recursive: true, force: true });
mkdirSync(temp, { recursive: true });

const toSeconds = (mmss) => {
  const [m, s] = mmss.split(":").map(Number);
  return m * 60 + s;
};
const ff = (args, cwd = temp) => execFileSync(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd, stdio: "inherit" });
const encode = ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(FPS), "-an"];

// Segments in cut order: the face slot, then each screen clip at its slot's start, checked against the slots.
const slots = [
  { id: "face", start: 0, seconds: FACE_SECONDS, file: values.face ? resolve(values.face) : null },
  ...clips
    .map((c) => ({ id: c.id, start: toSeconds(c.start), seconds: c.seconds, file: join(here, "out", `${c.id}.mp4`) }))
    .sort((a, b) => a.start - b.start),
];
let at = 0;
for (const s of slots) {
  if (Math.abs(s.start - at) > TOLERANCE) throw new Error(`${s.id} starts at ${s.start}s, previous slots end at ${at}s`);
  at = s.start + s.seconds;
}
if (Math.abs(at - TOTAL) > TOLERANCE) throw new Error(`slots add to ${at}s, not ${TOTAL}s`);

const parts = [];
for (const [i, s] of slots.entries()) {
  const part = join(temp, `part-${String(i).padStart(2, "0")}.mp4`);
  if (s.file) {
    ff(["-i", s.file, "-t", String(s.seconds), "-vf", "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1", ...encode, part]);
  } else {
    // Stand-in face slot: says so on screen until the captain's take is cut in.
    ff([
      "-f", "lavfi", "-i", `color=c=0x0d1117:s=1920x1080:r=${FPS}:d=${s.seconds}`,
      "-vf", `drawtext=fontfile=/System/Library/Fonts/Supplemental/Arial.ttf:text='Face cam to come':fontcolor=0xe6edf3:fontsize=72:x=(w-tw)/2:y=(h-th)/2`,
      ...encode, part,
    ]);
  }
  parts.push(part);
}
const list = join(temp, "parts.txt");
writeFileSync(list, parts.map((p) => `file '${p}'`).join("\n"));
ff(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "picture.mp4"]);

// Captions: one per voice-over line, at the time the voice speaks it.
const stamp = (t) => {
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  const f = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(f).padStart(3, "0")}`;
};
const srt = timings.cues
  .map((c, i) => `${i + 1}\n${stamp(c.measuredStart)} --> ${stamp(c.measuredEnd)}\n${c.text}\n`)
  .join("\n");
writeFileSync(join(temp, "captions.srt"), srt);

// Sizes are in the subtitle script's 288-line units (about 3.75 px each at 1080 lines), so 13 is about 49 px.
const style = "FontName=Arial,FontSize=13,PrimaryColour=&HFFFFFF&,OutlineColour=&H00000000&,BackColour=&H80000000&,BorderStyle=4,Outline=0,Shadow=0,Alignment=2,MarginV=18,MarginL=40,MarginR=40";
ff([
  "-i", "picture.mp4",
  "-i", resolve(values.voice),
  "-filter_complex", `[0:v]subtitles=captions.srt:force_style='${style}'[v];[1:a]apad,atrim=0:${TOTAL},asetpts=PTS-STARTPTS[a]`,
  "-map", "[v]", "-map", "[a]",
  "-t", String(TOTAL),
  "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(FPS),
  "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
  "-movflags", "+faststart",
  resolve(values.out),
]);

// Self-check: the file is 1920x1080 and 60 +/- 2 s, or the cut fails.
// ffmpeg with only an input exits non-zero; its report is on stderr.
const info = spawnSync(ffmpegPath, ["-hide_banner", "-i", resolve(values.out)], { encoding: "utf8" }).stderr;
const dur = info.match(/Duration: (\d+):(\d+):([\d.]+)/);
const seconds = Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]);
const size = info.match(/, (\d{3,5})x(\d{3,5})[ ,]/);
if (!size || size[1] !== "1920" || size[2] !== "1080") throw new Error(`cut is ${size?.[0]}, not 1920x1080`);
if (Math.abs(seconds - TOTAL) > 2) throw new Error(`cut is ${seconds}s, not ${TOTAL} +/- 2`);
console.log(`ok   ${resolve(values.out)}  ${seconds.toFixed(2)} s  1920x1080`);

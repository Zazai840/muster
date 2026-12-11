import { appendFileSync } from "node:fs";
// Marker: written before anything else, so a run that fails at once still leaves proof it started.
mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
appendFileSync(new URL("./out/started.log", import.meta.url), `${new Date().toISOString()} pid=${process.pid} ${process.argv.slice(2).join(" ")}\n`);
// Generates the Muster intro voice-over with ElevenLabs, timed to the shot list in clips.json.
// The key comes only from the ELEVENLABS_API_KEY environment variable, never a file or argument.
//
//   node narrate.mjs voices                          list voices: id, name, category
//   node narrate.mjs sample <voiceId>... --out DIR   a short sample WAV per voice
//   node narrate.mjs render <voiceId> --out DIR      the full 60 s ElevenLabs take, one WAV, plus timings
//   node narrate.mjs say <macOS voice>... --out DIR  the full take in each macOS voice, no key needed
//
// Each line is synthesised on its own, so it starts exactly on its shot's slot. A line that would run
// into the next slot is re-synthesised a little faster (capped at MAX_SPEED) and the speed is recorded.
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const API = "https://api.elevenlabs.io/v1";
const MODEL = "eleven_multilingual_v2";
const RATE = 24000; // 16-bit mono PCM from ElevenLabs, written as WAV
const TOTAL = 60; // seconds; the end card runs from 0:55 to 1:00
const GAP = 0.25; // silence kept before the next slot starts
const MAX_SPEED = 1.15;
const SILENCE_DB = -40; // what counts as sound when measuring the output

const clips = JSON.parse(readFileSync(join(here, "clips.json"), "utf8"));
const script = readFileSync(join(here, "script.txt"), "utf8").replace(/\s+/g, " ");

// Line i starts at slot i: slot 0 is the full-frame opening, slots 1 to 8 are clips.json's shots 2 to 9.
const LINES = [
  "Imagine you're the lead engineer for a product.",
  "You don't have time to write code, so you speak to principals, and they coordinate their teams.",
  "Well, Muster's similar. You give mission commands, and Muster spawns an engineering team of agents, or multiple teams, to get the work done for you.",
  "You see proposals, progress and timelines on projects, and approve work that aligns with your goals.",
  "Each job runs one agent in its own space. Careful work is reviewed by a Principal and a Senior agent before it reaches you.",
  "Your inbox shows only the few results that need you, each with proof the tests really ran.",
  "And nothing merges by itself. You approve, it merges.",
  "It runs on the Claude, Codex and Gemini subscriptions you already have.",
  "That's Muster. Give the mission, approve the work.",
];

function toSeconds(mmss) {
  const [m, s] = mmss.split(":").map(Number);
  return m * 60 + s;
}

const STARTS = [0, ...clips.map((c) => toSeconds(c.start))];
if (STARTS.length !== LINES.length) throw new Error(`${LINES.length} lines but ${STARTS.length} slots`);

// The voice must say the approved teleprompter words, so every line must appear in script.txt.
for (const line of LINES) {
  if (!script.includes(line)) throw new Error(`not in script.txt: ${line}`);
}

function apiKey() {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error("ELEVENLABS_API_KEY is not set");
  return key;
}

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { "xi-api-key": apiKey(), ...(init.headers || {}) },
  });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status} on ${path.split("?")[0]}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

async function listVoices() {
  const { voices } = await (await api("/voices")).json();
  return voices;
}

// One line of speech as 16-bit PCM, trimmed to its first and last spoken character.
async function synth(voiceId, text, speed = 1) {
  const res = await api(`/text-to-speech/${voiceId}/with-timestamps?output_format=pcm_${RATE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text,
      model_id: MODEL,
      voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed },
    }),
  });
  const { audio_base64, alignment } = await res.json();
  const chars = alignment.characters;
  const first = chars.findIndex((c) => c.trim() !== "");
  const last = chars.length - 1 - [...chars].reverse().findIndex((c) => c.trim() !== "");
  const pcm = Buffer.from(audio_base64, "base64");
  const samples = new Int16Array(pcm.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2);
  return {
    samples,
    speechStart: alignment.character_start_times_seconds[first],
    speechEnd: alignment.character_end_times_seconds[last],
    speed,
  };
}

// Re-synthesise faster until the line fits its window with the gap kept free. `speed` is the engine's own
// control: ElevenLabs' speed factor, or macOS say's words per minute. Each step grows by at least 2%, so it ends.
async function fitLine(synthFn, text, windowSeconds, startSpeed, maxSpeed) {
  let speed = startSpeed;
  for (;;) {
    const cue = await synthFn(text, speed);
    const length = cue.speechEnd - cue.speechStart;
    if (length <= windowSeconds - GAP) return { ...cue, length };
    if (speed >= maxSpeed) {
      throw new Error(`line runs ${length.toFixed(2)} s in a ${windowSeconds} s window even at speed ${speed}: ${text}`);
    }
    speed = Math.min(maxSpeed, speed * Math.max(1.02, length / (windowSeconds - GAP)));
  }
}

// The macOS voice engine: `say` renders one line to a 24 kHz WAV, which is read back and measured.
// No key and no network, so it works without ElevenLabs.
const SAY = { label: "macOS say", startSpeed: 175, maxSpeed: 240, synth: sayLine };

function sayLine(voice, text, rate) {
  const dir = join(here, "out", "say");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `line-${process.pid}-${Date.now()}.wav`);
  const words = String(Math.round(rate));
  execFileSync("say", ["-v", voice, "-r", words, "--file-format=WAVE", "--data-format=LEI16@24000", "-o", file, text]);
  try {
    const samples = readWav(file);
    const heard = measureSound(samples, 0, samples.length / RATE);
    if (!heard) throw new Error(`say produced no sound for ${voice}: ${text}`);
    return { samples, speechStart: heard.start, speechEnd: heard.end, speed: Number(words) };
  } finally {
    unlinkSync(file);
  }
}

// Reads the 16-bit mono data chunk of a WAV written by say, refusing any other sample rate.
function readWav(path) {
  const bytes = readFileSync(path);
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.readUInt32LE(24) !== RATE) {
    throw new Error(`${path} is not a ${RATE} Hz WAV`);
  }
  for (let p = 12; p + 8 <= bytes.length; ) {
    const id = bytes.toString("ascii", p, p + 4);
    const size = bytes.readUInt32LE(p + 4);
    if (id === "data") {
      const n = Math.min(size, bytes.length - p - 8) >> 1;
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = bytes.readInt16LE(p + 8 + i * 2);
      return samples;
    }
    p += 8 + size + (size & 1);
  }
  throw new Error(`${path} has no data chunk`);
}

function writeWav(path, samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(samples[i], i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([header, data]));
}

// Reads the written file back: first and last sound inside each slot, to check the timings by ear-free measure.
function measureSound(samples, fromSeconds, toSeconds) {
  const threshold = 32767 * 10 ** (SILENCE_DB / 20);
  const from = Math.round(fromSeconds * RATE);
  const to = Math.min(samples.length, Math.round(toSeconds * RATE));
  let first = -1;
  let last = -1;
  for (let i = from; i < to; i++) {
    if (Math.abs(samples[i]) > threshold) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return first < 0 ? null : { start: (first - from) / RATE + fromSeconds, end: (last + 1) / RATE };
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const ELEVENLABS = { label: `ElevenLabs ${MODEL}`, startSpeed: 1, maxSpeed: MAX_SPEED, synth };

// Renders the full take with one engine: each line is placed on its slot, then the written file is measured.
async function render(engine, voice, outDir, name) {
  const samples = new Int16Array(TOTAL * RATE);
  const cues = [];
  for (let i = 0; i < LINES.length; i++) {
    const start = STARTS[i];
    const windowSeconds = (STARTS[i + 1] ?? TOTAL) - start;
    const cue = await fitLine((text, speed) => engine.synth(voice, text, speed), LINES[i], windowSeconds, engine.startSpeed, engine.maxSpeed);
    const offset = Math.round(start * RATE);
    const from = Math.round(cue.speechStart * RATE);
    const to = Math.min(cue.samples.length, Math.round(cue.speechEnd * RATE));
    for (let j = from; j < to && offset + j - from < samples.length; j++) samples[offset + j - from] = cue.samples[j];
    cues.push({
      slot: i,
      slotStart: mmss(start),
      slotEnd: mmss(start + windowSeconds),
      speed: cue.speed,
      speechLength: Number(cue.length.toFixed(2)),
      text: LINES[i],
    });
  }
  const file = join(outDir, `${name}.wav`);
  writeWav(file, samples);
  // Measure the written take, so the timings describe the file rather than the API's answer.
  for (let i = 0; i < cues.length; i++) {
    const start = STARTS[i];
    const windowEnd = STARTS[i + 1] ?? TOTAL;
    const heard = measureSound(samples, start, windowEnd - GAP / 2);
    cues[i].measuredStart = Number(heard.start.toFixed(2));
    cues[i].measuredEnd = Number(heard.end.toFixed(2));
  }
  writeFileSync(join(outDir, `${name}.timings.json`), JSON.stringify({ voice, engine: engine.label, file, cues }, null, 2));
  return { file, cues };
}

const args = process.argv.slice(2);
const mode = args.shift();
const outIndex = args.indexOf("--out");
const outDir = outIndex >= 0 ? args.splice(outIndex, 2)[1] : join(here, "out", "narration");
mkdirSync(outDir, { recursive: true });

if (mode === "credits") {
  const sub = await (await api("/user/subscription")).json();
  const credits = { tier: sub.tier, characterCount: sub.character_count, characterLimit: sub.character_limit, remaining: sub.character_limit - sub.character_count, nextReset: sub.next_character_count_reset_unix };
  writeFileSync(join(outDir, "credits.json"), JSON.stringify(credits, null, 2));
  console.log(JSON.stringify(credits));
} else if (mode === "voices") {
  const lines = (await listVoices()).map((v) => [v.voice_id, v.name, v.category, Object.values(v.labels || {}).join(", ")].join("\t"));
  writeFileSync(join(outDir, "voices.tsv"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
} else if (mode === "sample") {
  // Two opening lines: about nine seconds, enough to hear the voice's pace and tone.
  const text = `${LINES[0]} ${LINES[1]}`;
  for (const voiceId of args) {
    const cue = await synth(voiceId, text, 1);
    const voices = await listVoices();
    const name = voices.find((v) => v.voice_id === voiceId)?.name ?? voiceId;
    const file = join(outDir, `sample-${slug(name)}.wav`);
    writeWav(file, cue.samples);
    console.log(JSON.stringify({ voice: name, file, seconds: Number(((cue.samples.length) / RATE).toFixed(2)) }));
  }
} else if (mode === "render") {
  const [voiceId] = args;
  if (!voiceId) throw new Error("render needs a voice id");
  const { file, cues } = await render(ELEVENLABS, voiceId, outDir, "muster-intro-voiceover");
  console.log(JSON.stringify({ file, cues }, null, 2));
} else if (mode === "say") {
  // One full take per macOS voice, no key needed. Names are as `say -v '?'` lists them.
  if (args.length === 0) throw new Error("say needs at least one macOS voice name");
  for (const voice of args) {
    const { file, cues } = await render(SAY, voice, outDir, `muster-intro-voiceover-${slug(voice)}`);
    console.log(JSON.stringify({ voice, file, cues: cues.map(({ slotStart, speed, measuredStart, measuredEnd }) => ({ slotStart, speed, measuredStart, measuredEnd })) }));
  }
} else {
  throw new Error("usage: narrate.mjs voices | sample <voiceId>... | render <voiceId> | say <macOS voice>... [--out DIR]");
}

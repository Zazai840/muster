import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { killGroup } from "./proc.ts";
import { passRate, type Report } from "./rigor.ts";
import type { ReviewFact } from "./careful.ts";
import { fileAtCommit } from "./space.ts";

/** What a repo commits in muster.json. Read at the run's base commit, never from an agent's space. */
export interface Config {
  /** Command that must pass after the agent; else `npm test` when package.json has a test script. */
  gate?: string;
  /** Runs held-out test files given as arguments, e.g. `node --test`. Without it no tester agent runs. */
  testCommand?: string;
  /** Careful work: the agent (claude, codex, gemini) that plays each role; a role not named uses the run's agent. The Junior builds, the Senior and Principal review. */
  roles?: { principal?: string; senior?: string; junior?: string };
}

export async function loadConfig(repo: string, base: string): Promise<Config> {
  const cfg: Config = JSON.parse((await fileAtCommit(repo, base, "muster.json")) ?? "{}");
  if (cfg.gate) return cfg;
  const pkg = JSON.parse((await fileAtCommit(repo, base, "package.json")) ?? "{}");
  return pkg.scripts?.test ? { ...cfg, gate: "npm test" } : cfg;
}

export interface ShellResult {
  /** null when the command was stopped by the timeout or an abort. */
  code: number | null;
  out: string;
}

export function runShell(cmd: string, cwd: string, signal: AbortSignal, onPid: (pid: number) => void, timeoutMs = 600_000): Promise<ShellResult> {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", cmd], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid) onPid(child.pid);
    let out = "";
    const keep = (d: Buffer) => (out = (out + d).slice(-20_000));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const stop = () => child.pid && killGroup(child.pid);
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener("abort", stop, { once: true });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve({ code, out });
    });
  });
}

export interface GateFact {
  state: "passed" | "failed" | "no gate";
  cmd?: string;
  exit?: number | null;
  tail?: string;
  /** Everything the gate printed, as far back as the run kept it; absent on a result saved before the log was kept. */
  log?: string;
}

export async function runGate(cfg: Config, cwd: string, signal: AbortSignal, onPid: (pid: number) => void): Promise<GateFact> {
  if (!cfg.gate) return { state: "no gate" };
  const r = await runShell(cfg.gate, cwd, signal, onPid);
  return { state: r.code === 0 ? "passed" : "failed", cmd: cfg.gate, exit: r.code, tail: r.out.trim().split("\n").slice(-15).join("\n"), log: r.out.trim() };
}

export interface HeldOutFact {
  state: "passed" | "failed" | "not run";
  /** Share of held-out tests passing in the last round; absent when not run. */
  rate?: number;
  bar?: number;
  rounds?: number;
  reason?: string;
}

/** Copies held-out files in, runs the test command on them, then puts the space back as it was. */
export async function runHeldOut(
  files: Map<string, Buffer>,
  testCommand: string,
  cwd: string,
  signal: AbortSignal,
  onPid: (pid: number) => void,
): Promise<{ rate: number; how: "counts" | "exit code" }> {
  const untracked = () => execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd, encoding: "utf8" }).split("\n").filter(Boolean);
  const leftBefore = new Set(untracked());
  const before = new Map<string, Buffer | null>();
  for (const [p, data] of files) {
    const f = join(cwd, p);
    before.set(p, existsSync(f) ? readFileSync(f) : null);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, data);
  }
  try {
    const args = [...files.keys()].map((p) => `'${p.replaceAll("'", `'\\''`)}'`).join(" ");
    const r = await runShell(`${testCommand} ${args}`, cwd, signal, onPid);
    const rate = passRate(r.out);
    return rate === null ? { rate: r.code === 0 ? 1 : 0, how: "exit code" } : { rate, how: "counts" };
  } finally {
    for (const [p, old] of before) old ? writeFileSync(join(cwd, p), old) : rmSync(join(cwd, p), { force: true });
    // Caches and snapshots the runner wrote must not reach the next round's agent or the commit.
    for (const p of untracked()) if (!leftBefore.has(p)) rmSync(join(cwd, p), { force: true });
  }
}

/** Everything Muster itself measured about a task; agents give reports, never verdicts. */
export interface Facts {
  gate: GateFact;
  tests: { added: string[]; edited: string[]; deleted: string[] };
  heldOut: HeldOutFact;
  report: Report;
  /** Careful tasks only. */
  review?: ReviewFact;
  /** Why the last Approve and merge went nowhere after a conflict fix; the first sentence of the flag until the result is decided. */
  returned?: string;
  /** Set when the job finished over a cost cap: the whole sentence, which flags the result. */
  overCap?: string;
}

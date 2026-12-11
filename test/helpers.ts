import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BIN = join(import.meta.dirname, "..", "bin", "muster");

export function fixtureRepo(goals: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "muster-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  g("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "fixture\n");
  g("add", "-A");
  g("commit", "-qm", "init");
  writeFileSync(join(dir, "goals.txt"), goals.join("\n") + "\n");
  return { dir, branches: () => g("branch", "--list", "muster/*").toString().split("\n").map((s) => s.trim()).filter(Boolean) };
}

export const goals = (n: number) => Array.from({ length: n }, (_, i) => `add feature number ${i + 1}`);

export function muster(dir: string, args: string[], env: Record<string, string> = {}) {
  return spawn(BIN, [...args, "--repo", dir], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
}

export function finish(p: ReturnType<typeof muster>): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = "";
    p.stdout!.on("data", (d) => (out += d));
    p.stderr!.on("data", (d) => (out += d));
    p.on("close", (code) => resolve({ code, out }));
  });
}

export function script(dir: string, name: string, body: string) {
  const f = join(dir, name);
  writeFileSync(f, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o755);
  return f;
}

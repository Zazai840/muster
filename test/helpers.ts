import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Under `node --test` this makes nested runners print machine format instead of the pass/fail summary Muster reads.
delete process.env.NODE_TEST_CONTEXT;

const BIN = join(import.meta.dirname, "..", "bin", "muster");

export function fixtureRepo(goals: string[], files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "muster-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  g("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "fixture\n");
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  g("add", "-A");
  g("commit", "-qm", "init");
  writeFileSync(join(dir, "goals.txt"), goals.join("\n") + "\n");
  return { dir, git: (...a: string[]) => g(...a).toString(), branches: () => g("branch", "--list", "muster/*").toString().split("\n").map((s) => s.trim()).filter(Boolean) };
}

export const goals = (n: number) => Array.from({ length: n }, (_, i) => `add feature number ${i + 1}`);

export function muster(dir: string, args: string[], env: Record<string, string> = {}) {
  // The store is one global file; each test repo gets its own home so tests never touch the real ~/.muster.
  return spawn(BIN, [...args, "--repo", dir], { env: { ...process.env, MUSTER_HOME: join(dir, ".muster"), ...env }, stdio: ["ignore", "pipe", "pipe"] });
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

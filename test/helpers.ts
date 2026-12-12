import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync, realpathSync } from "node:fs";
import { after } from "node:test";
import assert from "node:assert/strict";
import { codexAnswerHome } from "../src/agents.ts";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Store } from "../src/db.ts";
import type { Agent } from "../src/agents.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { runFleet } from "../src/fleet.ts";
import { startServe } from "../src/serve.ts";
import type { GitHub } from "../src/spaces.ts";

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

const report = (n: number) => `Title: feat: add feature ${n}\n## Intent\nPeople asked for feature ${n}.\n## What changed\nAdds f${n}.txt.\n## Verified\nRan the gate.\n## Risk\nlow\n## Not done\nnothing`;
const GATE = { "muster.json": JSON.stringify({ gate: "test ! -e FAIL && printf '# pass 5\\n# fail 0\\n'" }) };

/** A stand-in for gh: each "GitHub repo" is a local git repo, so a clone is a real `git clone`. */
export function fakeGithub(remotes: Record<string, string> = {}, o: { user?: string | null; failClone?: string[] } = {}) {
  const st = { user: o.user === undefined ? "me" : o.user, failClone: new Set(o.failClone ?? []), offline: false, delayMs: 0, cloned: [] as string[] };
  const gh: GitHub = {
    async user() {
      if (st.offline) throw new Error("getaddrinfo ENOTFOUND api.github.com");
      return st.user;
    },
    async signIn() {
      return { code: "ABCD-1234", url: "https://github.com/login/device" };
    },
    async repos() {
      return Object.keys(remotes).map((fullName) => ({ name: fullName.split("/")[1], fullName, description: "", private: fullName.startsWith("me/priv") }));
    },
    async clone(fullName, dest) {
      if (st.failClone.delete(fullName)) throw new Error(`could not read from remote repository ${fullName}`);
      await new Promise((ok) => setTimeout(ok, st.delayMs));
      execFileSync("git", ["clone", "-q", remotes[fullName], dest]);
      st.cloned.push(fullName);
    },
  };
  return Object.assign(gh, { st });
}

/** A served team of `n` finished agents in a fixture repo; the 3rd fails the gate, so it is the one flagged result. */
export async function served(n: number, github: GitHub = fakeGithub()) {
  const fx = fixtureRepo([], GATE);
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  const id = store.createRun("claude", 8, await currentCommit(fx.dir), Array.from({ length: n }, (_, i) => `add feature ${i + 1}`));
  const agent: Agent = async (c) => {
    const k = Number(/feature (\d+)/.exec(c.brief ?? "")![1]);
    writeFileSync(join(c.cwd, `f${k}.txt`), `${k}\n`);
    if (k === 3) writeFileSync(join(c.cwd, "FAIL"), "x");
    return { summary: report(k), costUsd: 0.1, inputTokens: 1, outputTokens: 1 };
  };
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent });
  const s = await startServe({ store, repo: fx.dir, home, pollMs: 50, github });
  const cookie = `muster=${s.token}`;
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${s.port}${path}`, { method: body === undefined ? "GET" : "POST", headers: { cookie, "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { fx, store, s, home, call, done: async () => { await s.close(); store.close(); } };
}


/**
 * The Codex Answer home is a fixed folder under the temp directory. A test file calls this once so that folder, and everything it deletes, is under a temp directory of the file's own on every platform (Windows reads TEMP and TMP, not TMPDIR).
 * Returns the home after checking it resolves inside that directory; a fixture touches the home only through the returned function.
 */
export function ownCodexHome(): () => string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "muster-test-")));
  for (const k of ["TMPDIR", "TMP", "TEMP"]) process.env[k] = root;
  after(() => rmSync(root, { recursive: true, force: true }));
  return answerHomeIn(root);
}

/** The Answer home the adapter would use, checked to be under `root`; it only computes the path, so a wrong target is refused before any directory is made or removed. */
export function answerHomeIn(root: string): () => string {
  return () => {
    const home = codexAnswerHome();
    assert.ok(home.startsWith(join(root, "muster-codex-answer-")), `the Answer home ${home} is not under this file's own temp directory ${root}`);
    return home;
  };
}

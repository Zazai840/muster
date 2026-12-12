// The one executable the paid production check starts: `node validation/run-check.ts`. It scrubs this process's environment before anything that could read it is loaded (the
// agent adapters and the Claude SDK are imported after), owns its disposable home and repository until it exits, and prints one JSON line - port, token, home - once serving.
// MUSTER_CHECK_AGENT=stand-in runs the same startup with an agent that records the environment each call was launched with, so isolation is observed without an account.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyServedEnv } from "./served-env.ts";

const standIn = process.env.MUSTER_CHECK_AGENT === "stand-in";
const home = mkdtempSync(join(tmpdir(), "muster-check-"));
applyServedEnv(process.env, home);

const { claudeAgent, fakeAgent } = await import("../src/agents.ts");
const { startCheckService, CHECK_PROJECT } = await import("./serve-check.ts");

const repo = join(home, "repo");
mkdirSync(repo);
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=check", "-c", "user.email=check@example.invalid", ...a], { stdio: "ignore" });
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "README.md"), "# muster check\n");
git("add", "-A");
git("commit", "-q", "-m", "init");

const recorder: typeof fakeAgent = async (c) => {
  writeFileSync(join(home, `launch-env-${c.role ?? "none"}.json`), JSON.stringify(process.env));
  if (c.role === "plan") return { summary: JSON.stringify({ jobs: [{ goal: "show how muster works", project: CHECK_PROJECT, kind: "answer" }] }), costUsd: 0, inputTokens: 0, outputTokens: 0 };
  return fakeAgent(c);
};
const s = await startCheckService({ repo, agent: standIn ? recorder : claudeAgent(), agentName: standIn ? "fake" : "claude", home });

let closing = false;
const stop = async () => {
  if (closing) return;
  closing = true;
  try { await s.close(); s.store.close(); } finally { rmSync(home, { recursive: true, force: true }); process.exit(0); }
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
console.log(JSON.stringify({ port: s.port, token: s.token, home }));

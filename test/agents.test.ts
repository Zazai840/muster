import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeAgent, codexAgent, geminiAgent } from "../src/agents.ts";
import { Store } from "../src/db.ts";
import { fixtureRepo, goals, muster, finish, script } from "./helpers.ts";
import { join } from "node:path";

const ctx = (cwd: string, isolated = false) => ({
  goal: "do it", cwd, signal: new AbortController().signal, isolated, onPid() {}, log() {},
});

// Intent: the captain asked for Claude, Codex and Gemini from the start.
test("claude adapter reads cost and tokens from the SDK result and fails on an error result", async () => {
  const seen: any[] = [];
  const ok = claudeAgent(async function* (a) {
    seen.push(a.options);
    yield { type: "assistant" };
    yield { type: "result", subtype: "success", result: "done", total_cost_usd: 0.42, usage: { input_tokens: 10, output_tokens: 3 } };
  });
  assert.deepEqual(await ok(ctx("/w")), { summary: "done", costUsd: 0.42, inputTokens: 10, outputTokens: 3 });
  await ok(ctx("/w", true));
  assert.equal(seen[0].permissionMode, "acceptEdits");
  assert.equal(seen[1].permissionMode, "bypassPermissions");
  const bad = claudeAgent(async function* () { yield { type: "result", subtype: "error_max_turns" }; });
  await assert.rejects(bad(ctx("/w")), /error_max_turns/);
});

test("codex adapter sums tokens from JSON events and reports no price", async () => {
  const fx = fixtureRepo([]);
  process.env.MUSTER_CODEX_BIN = script(fx.dir, "codex", `echo '{"type":"item.completed","item":{"type":"agent_message","text":"fixed"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":50,"output_tokens":7}}'`);
  assert.deepEqual(await codexAgent(ctx(fx.dir)), { summary: "fixed", costUsd: null, inputTokens: 50, outputTokens: 7 });
  process.env.MUSTER_CODEX_BIN = script(fx.dir, "codex-bad", "echo boom >&2; exit 3");
  await assert.rejects(codexAgent(ctx(fx.dir)), /exited 3: boom/);
});

test("gemini adapter reads the response and token stats, and rejects non-JSON output", async () => {
  const fx = fixtureRepo([]);
  process.env.MUSTER_GEMINI_BIN = script(fx.dir, "gemini", `echo '{"response":"ok","stats":{"models":{"m":{"tokens":{"prompt":30,"candidates":4}}}}}'`);
  assert.deepEqual(await geminiAgent(ctx(fx.dir)), { summary: "ok", costUsd: null, inputTokens: 30, outputTokens: 4 });
  process.env.MUSTER_GEMINI_BIN = script(fx.dir, "gemini-bad", "echo not json");
  await assert.rejects(geminiAgent(ctx(fx.dir)), /no JSON/);
});

// Intent: "kill" is a required command; it must stop the agent process and leave the other tasks running.
test("muster kill stops one task's agent process group and the rest still finish", async () => {
  const fx = fixtureRepo(["slow one", "quick two", "quick three"]);
  const codex = script(fx.dir, "codex", `case "$*" in *slow*) sleep 30 & echo $! > "${fx.dir}/child.pid"; wait;; *) echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'; echo x > made.txt;; esac`);
  const p = muster(fx.dir, ["run", join(fx.dir, "goals.txt"), "--agent", "codex"], { MUSTER_CODEX_BIN: codex });
  const closed = finish(p);
  const s = new Store(join(fx.dir, ".muster", "muster.db"));
  for (let i = 0; i < 100 && !(s.task(1)?.agent_pid && s.task(2)?.status === "done"); i++) await new Promise((r) => setTimeout(r, 100));
  const out = await finish(muster(fx.dir, ["kill", "1"]));
  assert.match(out.out, /task 1 killed/);
  // A grandchild left alive would hold the output pipe open, so the run could not end promptly.
  const ended = await Promise.race([closed, new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
  assert.equal(ended?.code, 0, "run ended within 10s of the kill");
  assert.deepEqual(s.tasks(1).map((t) => t.status), ["killed", "done", "done"]);
  const { readFileSync } = await import("node:fs");
  const child = Number(readFileSync(join(fx.dir, "child.pid"), "utf8"));
  assert.throws(() => process.kill(child, 0), "the sleeping grandchild is gone");
  assert.match((await finish(muster(fx.dir, ["kill", "2"]))).out, /already done/);
  s.close();
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentError, claudeAgent, codexAgent, geminiAgent } from "../src/agents.ts";
import { procStart } from "../src/proc.ts";
import { Store } from "../src/db.ts";
import { fixtureRepo, muster, finish, script } from "./helpers.ts";
import { join } from "node:path";

const ctx = (cwd: string, isolated = false) => ({
  goal: "do it", cwd, signal: new AbortController().signal, isolated, onPid() {},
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

// Intent: review F2 - money spent by an agent that then fails must still be recorded.
test("a failed Claude result and a failed codex run keep the cost and tokens they reported", async () => {
  const bad = claudeAgent(async function* () {
    yield { type: "result", subtype: "error_max_turns", total_cost_usd: 0.3, usage: { input_tokens: 9, output_tokens: 2 } };
  });
  const e1 = await bad(ctx("/w")).catch((e) => e);
  assert.ok(e1 instanceof AgentError);
  assert.deepEqual(e1.usage, { costUsd: 0.3, inputTokens: 9, outputTokens: 2 });

  const fx = fixtureRepo([]);
  process.env.MUSTER_CODEX_BIN = script(fx.dir, "codex", `echo '{"type":"turn.completed","usage":{"input_tokens":50,"output_tokens":7}}'; exit 3`);
  const e2 = await codexAgent(ctx(fx.dir)).catch((e) => e);
  assert.match(e2.message, /exited 3/);
  assert.equal(e2.usage.inputTokens, 50);
  assert.equal(e2.usage.outputTokens, 7);
});

// Intent: review F4 - the Claude process must be a recorded process group so kill and resume reach it.
test("the Claude adapter spawns its process in its own group, reports the pid and kills the group on abort", async () => {
  const pids: number[] = [];
  const ac = new AbortController();
  const agent = claudeAgent(async function* (a) {
    const spawnIt = a.options.spawnClaudeCodeProcess as (o: unknown) => { pid: number };
    const child = spawnIt({ command: "sh", args: ["-c", "sleep 30"], cwd: "/", env: process.env, signal: ac.signal });
    assert.notEqual(procStart(child.pid), null);
    process.kill(-child.pid, 0); // throws unless the child leads its own group
    ac.abort();
    await new Promise((r) => setTimeout(r, 300));
    assert.throws(() => process.kill(-child.pid, 0), "group gone after abort");
    yield { type: "result", subtype: "success", result: "ok" };
  });
  await agent({ ...ctx("/w"), signal: ac.signal, onPid: (p) => pids.push(p) });
  assert.equal(pids.length, 1);
});

// Intent: review F10 - a goal that starts with "-" must reach codex as the goal, not as a flag.
test("codex receives the goal after --", async () => {
  const fx = fixtureRepo([]);
  process.env.MUSTER_CODEX_BIN = script(fx.dir, "codex", `echo '{}'; printf '%s\\n' "$@" > "${fx.dir}/args.txt"`);
  await codexAgent({ ...ctx(fx.dir), goal: "--help me" });
  const { readFileSync } = await import("node:fs");
  const args = readFileSync(join(fx.dir, "args.txt"), "utf8").split("\n");
  assert.deepEqual(args.slice(-3, -1), ["--", "--help me"]);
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

// Intent: Send back resumes the agent's session where the agent allows; Claude's session may not exist in the fresh space, so it must start fresh then.
test("claude reports its session, resumes one when asked, and starts fresh when that session is not found", async () => {
  const seen: any[] = [];
  const agent = claudeAgent(async function* (a) {
    seen.push(a.options.resume);
    if (a.options.resume === "gone") throw new Error("no conversation found");
    yield { type: "result", subtype: "success", result: "done", session_id: "s2" };
  });
  assert.equal((await agent(ctx("/w"))).session, "s2");
  assert.equal((await agent({ ...ctx("/w"), resume: "s1" })).session, "s2");
  assert.equal((await agent({ ...ctx("/w"), resume: "gone" })).summary, "done");
  assert.deepEqual(seen, [undefined, "s1", "gone", undefined]);
});

// Intent: review finding - only a missing session earns a fresh start; any other failure may have spent money on real work and must surface once.
test("a resumed claude run that fails for another reason is not run again, and a fresh start adds what the first try spent", async () => {
  let calls = 0;
  const failing = claudeAgent(async function* () { calls++; yield { type: "result", subtype: "error_max_turns", total_cost_usd: 0.5 }; });
  await assert.rejects(failing({ ...ctx("/w"), resume: "s1" }), (e) => e instanceof AgentError && e.usage.costUsd === 0.5);
  assert.equal(calls, 1);
  let n = 0;
  const lost = claudeAgent(async function* () {
    if (n++ === 0) throw new AgentError("No conversation found with session ID s1", { costUsd: 0.25 });
    yield { type: "result", subtype: "success", result: "done", total_cost_usd: 0.5 };
  });
  assert.equal((await lost({ ...ctx("/w"), resume: "s1" })).costUsd, 0.75);
});

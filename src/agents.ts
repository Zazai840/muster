import { spawn } from "node:child_process";

export interface AgentCtx {
  goal: string;
  cwd: string;
  signal: AbortSignal;
  /** True when the sandbox keeps the agent away from the engineer's machine. */
  isolated: boolean;
  onPid(pid: number): void;
  log(type: string, data?: unknown): void;
}

export interface AgentResult {
  summary: string;
  /** null means the agent did not report a price; shown as unknown, never as zero. */
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

export type Agent = (ctx: AgentCtx) => Promise<AgentResult>;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(new Error("aborted"))), { once: true });
  });

/** Test agent: writes a file, waits MUSTER_FAKE_MS, reports a fixed cost. A goal containing FAIL fails. */
export const fakeAgent: Agent = async ({ goal, cwd, signal }) => {
  const { writeFileSync } = await import("node:fs");
  await sleep(Number(process.env.MUSTER_FAKE_MS ?? 50), signal);
  if (goal.includes("FAIL")) throw new Error("fake agent asked to fail");
  writeFileSync(`${cwd}/${goal.replace(/\W+/g, "-").slice(0, 40)}.txt`, goal + "\n");
  return { summary: `wrote a file for: ${goal}`, costUsd: 0.01, inputTokens: 100, outputTokens: 20 };
};

interface ClaudeResult {
  type: string;
  subtype?: string;
  result?: string;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number };
}
type ClaudeQuery = (a: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<ClaudeResult>;

/** Claude through the Agent SDK. `queryFn` is injectable so tests need no network or key. */
export function claudeAgent(queryFn?: ClaudeQuery): Agent {
  return async ({ goal, cwd, signal, isolated }) => {
    const query: ClaudeQuery =
      queryFn ?? ((await import("@anthropic-ai/claude-agent-sdk")).query as unknown as ClaudeQuery);
    const abortController = new AbortController();
    signal.addEventListener("abort", () => abortController.abort(), { once: true });
    // Outside an isolated sandbox the agent may edit files but not run arbitrary commands unprompted.
    const options = isolated
      ? { cwd, abortController, permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true }
      : { cwd, abortController, permissionMode: "acceptEdits" };
    for await (const m of query({ prompt: goal, options })) {
      if (m.type !== "result") continue;
      if (m.subtype !== "success") throw new Error(`claude ended with ${m.subtype}`);
      return {
        summary: m.result ?? "",
        costUsd: m.total_cost_usd ?? null,
        inputTokens: m.usage?.input_tokens ?? null,
        outputTokens: m.usage?.output_tokens ?? null,
      };
    }
    throw new Error("claude finished without a result message");
  };
}

/** Runs a CLI agent in its own process group so kill and crash recovery can stop its children too. */
export function runProcess(bin: string, args: string[], ctx: AgentCtx): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: ctx.cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid) ctx.onPid(child.pid);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const stop = () => child.pid && killGroup(child.pid);
    ctx.signal.addEventListener("abort", stop, { once: true });
    child.on("error", reject);
    child.on("close", (code) => {
      ctx.signal.removeEventListener("abort", stop);
      if (ctx.signal.aborted) return reject(new Error("aborted"));
      if (code !== 0) return reject(new Error(`${bin} exited ${code}: ${(err || out).slice(-500)}`));
      resolve(out);
    });
  });
}

export function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

/** JSON lines or one JSON document; returns every object that parsed. */
function jsonObjects(text: string): Record<string, any>[] {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const parsed = lines.flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  if (parsed.length) return parsed;
  try {
    return [JSON.parse(text)];
  } catch {
    return [];
  }
}

/** Codex CLI: `codex exec --json`. Tokens come from turn.completed events; no price is reported. */
export const codexAgent: Agent = async (ctx) => {
  const bin = process.env.MUSTER_CODEX_BIN ?? "codex";
  const out = await runProcess(bin, ["exec", "--json", "--full-auto", "-C", ctx.cwd, ctx.goal], ctx);
  let input = 0, output = 0, summary = "", seen = false;
  for (const e of jsonObjects(out)) {
    const u = e.usage ?? e.msg?.usage;
    if (u) (seen = true, (input += u.input_tokens ?? 0), (output += u.output_tokens ?? 0));
    const text = e.item?.type === "agent_message" ? e.item.text : e.msg?.type === "agent_message" ? e.msg.message : undefined;
    if (text) summary = text;
  }
  return { summary: summary || out.slice(-500), costUsd: null, inputTokens: seen ? input : null, outputTokens: seen ? output : null };
};

/** Gemini CLI: `gemini -p`, JSON output with per-model token stats. No price is reported. */
export const geminiAgent: Agent = async (ctx) => {
  const bin = process.env.MUSTER_GEMINI_BIN ?? "gemini";
  const mode = ctx.isolated ? "yolo" : "auto_edit";
  const out = await runProcess(bin, ["-p", ctx.goal, "--output-format", "json", "--approval-mode", mode], ctx);
  const doc = jsonObjects(out)[0];
  if (!doc) throw new Error(`gemini printed no JSON: ${out.slice(-300)}`);
  let input = 0, output = 0, seen = false;
  for (const m of Object.values<any>(doc.stats?.models ?? {})) {
    const t = m.tokens;
    if (t) (seen = true, (input += t.prompt ?? t.input ?? 0), (output += t.candidates ?? t.output ?? 0));
  }
  return { summary: String(doc.response ?? ""), costUsd: null, inputTokens: seen ? input : null, outputTokens: seen ? output : null };
};

export const AGENTS: Record<string, Agent> = {
  claude: claudeAgent(),
  codex: codexAgent,
  gemini: geminiAgent,
  fake: fakeAgent,
};

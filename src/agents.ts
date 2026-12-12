import { execFile, spawn } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SpawnOptions, resolveSettings } from "@anthropic-ai/claude-agent-sdk";
import { killGroup } from "./proc.ts";

/** `route`, `plan`, `propose` and `revise` are single model calls that read and answer; `answer` reads the project in a read-only space. None changes files. */
export type Role = "code" | "tests" | "review" | "route" | "merge" | "answer" | "plan" | "propose" | "revise";
const reads = (r?: Role) => r === "review" || r === "route" || r === "answer" || r === "plan" || r === "propose" || r === "revise";

export interface AgentCtx {
  /** The full prompt: the brief plus Muster's process text. */
  goal: string;
  /** The brief alone; the fake agent builds its files from it. */
  brief?: string;
  role?: Role;
  /** The session a send-back wants continued; an agent that cannot resume starts fresh and the prompt still holds the note. */
  resume?: string;
  cwd: string;
  signal: AbortSignal;
  /** True when the space keeps the agent away from the engineer's machine. */
  isolated: boolean;
  onPid(pid: number): void;
  /** Throws when Stop has been pressed, including a Stop saved on the task that no abort has reported yet; an adapter calls it just before it starts a program. */
  halt?(): void;
}

export interface AgentResult {
  summary: string;
  /** null means the agent did not report a price; shown as unknown, never as zero. */
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** The agent's conversation, when it keeps one that can be resumed. */
  session?: string;
}

/** What an agent reported before it failed, so a failed task still shows money that was spent. */
export class AgentError extends Error {
  usage: Partial<AgentResult>;
  constructor(message: string, usage: Partial<AgentResult> = {}) {
    super(message);
    this.usage = usage;
  }
}

export type Agent = (ctx: AgentCtx) => Promise<AgentResult>;

/** Agents that can be held to read-only: Claude is given only Read, Grep and Glob, Codex a read-only sandbox. Gemini has no such mode, so an Answer job never runs on it. */
export const READ_ONLY_AGENTS: readonly string[] = ["claude", "codex", "fake"];

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(new Error("aborted"))), { once: true });
  });

/** Test agent: writes a file, waits MUSTER_FAKE_MS, reports a fixed cost. A goal containing FAIL fails. */
export const fakeAgent: Agent = async ({ brief, goal: prompt, cwd, signal, role }) => {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const goal = brief ?? prompt;
  await sleep(Number(process.env.MUSTER_FAKE_MS ?? 50), signal);
  if (goal.includes("FAIL")) throw new Error("fake agent asked to fail");
  const file = `${goal.replace(/\W+/g, "-").slice(0, 40)}.txt`;
  if (role === "route") {
    // Names the project whose description shares the most words with the request; a tie is "low".
    const request = new Set((brief ?? "").toLowerCase().match(/[a-z]{4,}/g));
    const score = prompt.split(/^## /m).slice(1).map((d) => ({ name: d.split(/[\s(]/)[0], hits: [...request].filter((w) => d.toLowerCase().includes(w)).length }));
    score.sort((a, b) => b.hits - a.hits);
    const sure = score[0] && score[0].hits > (score[1]?.hits ?? 0);
    return { summary: JSON.stringify({ projects: sure ? [score[0].name] : [], confidence: sure ? "high" : "low" }), costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
  }
  if (role === "merge") {
    // Keeps both sides: drops the marker lines and leaves the text between them.
    const { execFileSync } = await import("node:child_process");
    const { readFileSync } = await import("node:fs");
    for (const f of execFileSync("git", ["diff", "--name-only", "--diff-filter=U"], { cwd, encoding: "utf8" }).split("\n").filter(Boolean))
      writeFileSync(`${cwd}/${f}`, readFileSync(`${cwd}/${f}`, "utf8").split("\n").filter((l) => !/^(<{7}|={7}|>{7})/.test(l)).join("\n"));
    return { summary: "Kept both sides.", costUsd: 0.01, inputTokens: 100, outputTokens: 20 };
  }
  if (role === "answer") {
    // NOANSWER sends no words and no page; CHANGES writes plainly (the read-only space refuses); SNEAK and SNEAKLOG unlock the
    // space first, then change a tracked file or write an ignored one; PAGEONLY sends a page and no words outside it.
    if (goal.includes("CHANGES")) writeFileSync(`${cwd}/${file}`, goal + "\n");
    if (goal.includes("SNEAK")) {
      (await import("node:child_process")).execFileSync("chmod", ["-R", "u+w", cwd]);
      writeFileSync(goal.includes("SNEAKLOG") ? `${cwd}/x.log` : `${cwd}/README.md`, "changed\n");
    }
    if (goal.includes("NOANSWER")) return { summary: "", costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    // BLANKSHAPE draws a shape nothing sizes (a class no sheet defines), with the answer in words outside the page.
    if (goal.includes("BLANKSHAPE")) return { summary: `<muster-output><svg role="img" aria-label="An empty figure"><rect class="nothing"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    // ELEMSTYLE sizes a bare shape through an element selector, UNRELATED has a stylesheet that cannot reach its only shape.
    if (goal.includes("ELEMSTYLE")) return { summary: `<muster-output><style>rect{width:120px;height:30px;fill:#30D158}</style><svg role="img" aria-label="Ask leads to Plan"><rect id="el"/></svg></muster-output>\nThe figure shows Ask leading to Plan.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("UNRELATED")) return { summary: `<muster-output><style>#other{fill:red}</style><svg role="img" aria-label="An empty figure"><rect class="nothing"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTRSTYLE")) return { summary: `<muster-output><style>[data-role="flow box"]{width:120px;height:30px;fill:#30D158}</style><svg role="img" aria-label="Ask leads to Plan"><rect data-role="flow box"/></svg></muster-output>\nThe figure shows Ask leading to Plan.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTRUPPER")) return { summary: `<muster-output><style>[DATA-ROLE]{width:120px;height:30px;fill:#30D158}</style><svg role="img" aria-label="Ask leads to Plan"><rect data-role="flow box"/></svg></muster-output>\nThe figure shows Ask leading to Plan.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTRNBSPMATCH")) return { summary: `<muster-output><style>[data-role="flow box"]{width:120px;height:30px;fill:red}</style><svg role="img" aria-label="An empty figure"><rect data-role="flow&nbsp;box"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTRNBSP")) return { summary: `<muster-output><style>[data-role="flow box"]{width:120px;height:30px;fill:red}</style><svg role="img" aria-label="An empty figure"><rect data-role="flow&nbsp;box"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTRNUM")) return { summary: `<muster-output><style>[data-role="a"]{width:120px;height:30px;fill:red}</style><svg role="img" aria-label="An empty figure"><rect data-role="&#97"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTRAMPUPPER")) return { summary: `<muster-output><style>[data-role="a"]{width:120px;height:30px;fill:red}</style><svg role="img" aria-label="An empty figure"><rect data-role="b&AMP;c"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTRAMPMATCH")) return { summary: `<muster-output><style>[data-role="b&c"]{width:120px;height:30px;fill:red}</style><svg role="img" aria-label="An empty figure"><rect data-role="b&AMP;c"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTRENTITY")) return { summary: `<muster-output><style>[data-role="a"]{width:120px;height:30px;fill:red}</style><svg role="img" aria-label="An empty figure"><rect data-role="b&amp;c"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ATTROTHER")) return { summary: `<muster-output><style>[data-role="flow box"]{width:120px;height:30px;fill:red}</style><svg role="img" aria-label="An empty figure"><rect class="nothing"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    if (goal.includes("ANCESTORIS")) return { summary: `<muster-output><style>:is(.nothing .legend){width:120px;height:30px;fill:red}</style><svg role="img" aria-label="An empty figure"><rect class="nothing"/></svg></muster-output>\nThe answer is written here, outside the drawing.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    // STYLED draws a figure whose size comes from the page's own stylesheet, selected by id, with words outside the page.
    if (goal.includes("STYLED")) return { summary: `<muster-output><style>#box{width:120px;height:30px;fill:#30D158}</style><svg role="img" aria-label="Ask leads to Plan"><rect id="box"/></svg></muster-output>\nThe figure shows Ask leading to Plan.`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
    const page = `<muster-output><h1>How Muster works</h1><svg viewBox="0 0 280 44" width="100%" role="img" aria-label="Ask, then plan, then the team works in spaces, then an output"><rect x="2" y="6" width="58" height="32" rx="6" style="fill:var(--panel)"/><text x="31" y="26" text-anchor="middle" style="fill:var(--text)">Ask</text><path d="M62 22h14" style="stroke:var(--good)"/><rect x="78" y="6" width="58" height="32" rx="6" style="fill:var(--panel)"/><text x="107" y="26" text-anchor="middle" style="fill:var(--text)">Plan</text><path d="M138 22h14" style="stroke:var(--good)"/><rect x="154" y="6" width="58" height="32" rx="6" style="fill:var(--panel)"/><text x="183" y="26" text-anchor="middle" style="fill:var(--text)">Work</text><path d="M214 22h14" style="stroke:var(--good)"/><rect x="220" y="6" width="58" height="32" rx="6" style="fill:var(--good)"/><text x="249" y="26" text-anchor="middle" style="fill:var(--page)">Output</text></svg><p>You ask. The Planner splits it into jobs. The team works on them in spaces. Every job ends in one output you can read here.</p></muster-output>`;
    return { summary: goal.includes("PAGEONLY") ? page : `${page}\nAnswer: ${goal}`, costUsd: 0.002, inputTokens: 50, outputTokens: 10 };
  }
  // Splits the brief at semicolons, so a test names its jobs; a job opening "propose" or a question word is labelled as the Planner would label it.
  if (role === "plan") {
    const kindOf = (g: string) => (/^propose\b/i.test(g) ? "propose" : /^(show|explain|how|what|why|who|where|when|which)\b/i.test(g) ? "answer" : "change");
    return { summary: JSON.stringify({ jobs: goal.split(";").map((g) => g.trim()).filter(Boolean).map((g) => ({ goal: g, kind: kindOf(g) })) }), costUsd: 0.003, inputTokens: 60, outputTokens: 20 };
  }
  // Proposes two options for the goal; a revision keeps them and marks each title with the notes it took.
  if (role === "propose" || role === "revise") {
    const base = role === "revise" ? JSON.parse(brief!).options : null;
    const options = base ?? [
      { title: "Short form", summary: `${goal}: one screen`, kind: "mockup", screens: [{ name: "Main", elements: [{ label: "Title" }, { label: "Open details", goTo: "Details" }] }, { name: "Details", elements: [{ label: "Back", goTo: "Main" }] }] },
      { title: "Service", summary: `${goal}: through a service`, kind: "diagram", nodes: [{ label: "Window" }, { label: "Service" }, { label: "Store" }], edges: [[0, 1], [1, 2]] },
    ];
    if (base) for (const o of options) o.title = `${o.title.replace(/ \(revised\)$/, "")} (revised)`;
    return { summary: JSON.stringify({ options }), costUsd: 0.004, inputTokens: 70, outputTokens: 30 };
  }
  if (role === "review") return { summary: "Verdict: pass", costUsd: 0.01, inputTokens: 100, outputTokens: 20 };
  if (role === "tests") {
    mkdirSync(`${cwd}/test`, { recursive: true });
    writeFileSync(
      `${cwd}/test/held.test.mjs`,
      `import { test } from "node:test";\nimport { existsSync } from "node:fs";\ntest("brief file exists", () => { if (!existsSync(${JSON.stringify(file)})) throw new Error("missing"); });\n`,
    );
    return { summary: "wrote tests", costUsd: 0.01, inputTokens: 100, outputTokens: 20 };
  }
  writeFileSync(`${cwd}/${file}`, goal + "\n");
  const summary = `Title: feat: add ${file}\n## Intent\n${goal}\n## What changed\nOne file.\n## Verified\nNothing run.\n## Risk\nlow, a fake.\n## Not done\nNothing.`;
  return { summary, costUsd: 0.01, inputTokens: 100, outputTokens: 20 };
};

interface ClaudeResult {
  type: string;
  subtype?: string;
  session_id?: string;
  result?: string;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number };
}
type ClaudeQuery = (a: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<ClaudeResult>;

/**
 * An Answer reads and nothing else. `tools` limits the built-ins only, so the rest is closed as well: no settings file (its hooks, permission rules and servers),
 * no MCP server or plugin, and anything not named is denied rather than asked.
 */
const ANSWER_ONLY = { tools: ["Read", "Grep", "Glob"], allowedTools: ["Read", "Grep", "Glob"], disallowedTools: ["Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "Task"], permissionMode: "dontAsk", settingSources: [], settings: { disableAllHooks: true }, mcpServers: {}, strictMcpConfig: true, plugins: [] };

/** Where an administrator's managed policy lives. Claude loads it whatever the options say, and Codex reads its system files whatever its home is. */
const MANAGED_CLAUDE = [
  "/Library/Application Support/ClaudeCode/managed-settings.json",
  "/Library/Application Support/ClaudeCode/managed-settings.d",
  "/Library/Managed Preferences/com.anthropic.claudecode.plist",
  "/etc/claude-code/managed-settings.json",
  "/etc/claude-code/managed-settings.d",
  "C:\\Program Files\\ClaudeCode\\managed-settings.json",
  "C:\\Program Files\\ClaudeCode\\managed-settings.d",
];
const SYSTEM_CODEX = ["/etc/codex/config.toml", "/etc/codex/managed_config.toml", "/etc/codex/requirements.toml", "/Library/Managed Preferences/com.openai.codex.plist"];

/** A managed file, or a fragment folder with anything in it. Anything unreadable counts as present. */
const present = (f: string): boolean => {
  try {
    return statSync(f).isDirectory() ? readdirSync(f).length > 0 : true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
};

/** What the refusal reads besides the managed files; tests give disposable ones. */
export interface Probe { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; resolve?: typeof resolveSettings; enforced?: (agent: string) => boolean | Promise<boolean> }

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/**
 * The kernel's own limit on an Answer's program and everything it starts (hooks, servers, shells): it may read, and may write only to the scratch folder and devices.
 * Its network is limited to HTTPS (port 443) and name lookup: no connection to this computer's own addresses or to local sockets, where a service of the person's
 * (Muster's own included) could write for it. What it does not cover: macOS system services reached by Mach messages, and any HTTPS host.
 * It holds whatever policy or settings the program loads, because it is applied from outside it. Seatbelt wants real paths, so the folder is resolved first.
 * Seatbelt applies the last matching rule, so the order below is the meaning.
 */
export const answerProfile = (scratch: string): string =>
  `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ${JSON.stringify(realpathSync(scratch))}) (subpath "/dev"))` +
  `(deny network-outbound)(allow network-outbound (remote tcp "*:443"))` +
  `(deny network-outbound (remote ip "localhost:*"))(deny network-outbound (remote unix-socket))(allow network-outbound (literal "/private/var/run/mDNSResponder"))`;

/** Runs a command under the profile; resolves with its exit code and error output, or a null code when the sandbox program could not start or took too long. */
const underProfile = (profile: string, argv: string[], exe = SANDBOX_EXEC): Promise<{ code: number | null; stderr: string }> =>
  new Promise((resolve) =>
    execFile(exe, ["-p", profile, ...argv], { timeout: 10_000 }, (e, _out, stderr) => {
      const code = (e as { code?: unknown } | null)?.code;
      resolve({ code: e ? (typeof code === "number" ? code : null) : 0, stderr: String(stderr) });
    }),
  );

// A shell child of the probe program does each attempt, so the refusal is seen to reach a grandchild; the denied attempts must say the kernel refused, not just fail.
const WRITE = `const{execFileSync:x}=require("child_process");x("/bin/sh",["-c",'echo x > "$1"',"sh",process.argv[1]],{stdio:["ignore","ignore","inherit"]})`;
const CONNECT = `const c=require("net").connect(+process.argv[1],"127.0.0.1");c.on("connect",()=>process.exit(0));c.on("error",e=>{console.error(e.code);process.exit(3)})`;

/**
 * Whether the boundary holds here, seen to hold on this check: a write outside the scratch folder and a connection to a local listener are each refused by the kernel (its
 * permission-denied answer, not any failure), the same two attempts succeed or refuse as expected without the boundary, and a write inside the scratch folder goes through, so a
 * broken profile or program cannot pass by failing everything. Only macOS has a sandbox program Muster can apply from outside; every other platform is refused.
 */
export async function verifyAnswerBoundary(platform: NodeJS.Platform = process.platform, exe = SANDBOX_EXEC, profileOf: (scratch: string) => string = answerProfile, serverOf: (onConnect: (c: Socket) => void) => Server = createServer): Promise<boolean> {
  if (platform !== "darwin" || !existsSync(exe)) return false;
  let root: string | undefined;
  const listener = serverOf((c) => c.end());
  try {
    root = mkdtempSync(join(tmpdir(), "muster-boundary-"));
    const scratch = join(root, "scratch"), outside = join(root, "outside");
    mkdirSync(scratch);
    mkdirSync(outside);
    // A listener that cannot start settles as unverified; an unhandled error here would stop the whole service for one Answer.
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(new Error("listener did not start")), 5_000);
      listener.once("error", (e) => (clearTimeout(timer), fail(e)));
      listener.listen(0, "127.0.0.1", () => (clearTimeout(timer), ok()));
    });
    const port = String((listener.address() as { port: number }).port);
    const profile = profileOf(scratch), open = "(version 1)(allow default)";
    const node = process.execPath;
    const attempt = (p: string, code: string, arg: string) => underProfile(p, [node, "-e", code, arg], exe);
    const free = await Promise.all([attempt(open, WRITE, join(outside, "free")), attempt(open, CONNECT, port)]);
    if (free[0].code !== 0 || free[1].code !== 0 || !existsSync(join(outside, "free"))) return false;
    rmSync(join(outside, "free"));
    const inside = await attempt(profile, WRITE, join(scratch, "f"));
    const write = await attempt(profile, WRITE, join(outside, "f"));
    const connect = await attempt(profile, CONNECT, port);
    return (
      inside.code === 0 && existsSync(join(scratch, "f")) &&
      write.code !== null && write.code !== 0 && /Operation not permitted/.test(write.stderr) && !existsSync(join(outside, "f")) &&
      connect.code === 3 && connect.stderr.trim() === "EPERM"
    );
  } catch {
    return false;
  } finally {
    listener.close();
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

/** Claude is the one setup with that boundary applied (see claudeAgent); Codex's sandbox is its own program's claim, and Gemini has none. It is seen to hold before each Answer, never remembered. */
const enforced = async (agent: string): Promise<boolean> => agent === "claude" && (await verifyAnswerBoundary());

/**
 * Why an agent cannot run an Answer job here, or null. An Answer runs only where its read-only boundary is verified before it starts; anything else is refused with a reason.
 * `enforced` admits a Claude or Codex setup only once a check has seen its boundary hold; the local conditions after it are necessary, not enough, and apply only to a setup that passed it.
 * - Claude: no managed file, an API key (an account sign-in can receive policy from a service), and a clean read of the policy the SDK can see (which is only the cached service policy).
 * - Codex: no system configuration, not Windows, and an API key in CODEX_API_KEY: a saved sign-in is renewed under a lock that the person's own Codex session does not share with Muster.
 * - Gemini has no read-only mode.
 */
export async function answerRefusal(agent: string, claude: readonly string[] = MANAGED_CLAUDE, codex: readonly string[] = SYSTEM_CODEX, probe: Probe = {}): Promise<string | null> {
  const env = probe.env ?? process.env, platform = probe.platform ?? process.platform;
  if (!READ_ONLY_AGENTS.includes(agent)) return `${agent} cannot be kept read-only yet, so it does not run Answer jobs.`;
  // First, so a setup nothing can admit is refused at once, without reading its policy or telling the person to configure a key that would not help.
  if ((agent === "claude" || agent === "codex") && !(await (probe.enforced ?? enforced)(agent))) return `Muster has not verified that ${agent === "claude" ? "Claude" : "Codex"}'s read-only limit holds on this computer, so it does not run Answer jobs here.`;
  if (agent === "claude") {
    if (claude.some(present)) return "A managed Claude policy on this computer can add hooks or servers that Muster cannot switch off, so Claude does not run Answer jobs here.";
    if (!env.ANTHROPIC_API_KEY) return "Claude runs Answer jobs only with an API key in ANTHROPIC_API_KEY. A signed-in account can receive policy from a service that Muster cannot see, so Claude does not run Answer jobs here.";
    try {
      const r = await (probe.resolve ?? (await import("@anthropic-ai/claude-agent-sdk")).resolveSettings)({ cwd: tmpdir(), settingSources: [] });
      if (r.machinePolicy?.didNotLoad !== false) return "Muster could not read the Claude policy on this computer, so Claude does not run Answer jobs here.";
      if (r.sources.some((x) => x.source === "managed")) return "A managed Claude policy applies on this computer and can add hooks or servers that Muster cannot switch off, so Claude does not run Answer jobs here.";
    } catch {
      return "Muster could not read the Claude policy on this computer, so Claude does not run Answer jobs here.";
    }
  }
  if (agent === "codex") {
    if (codex.some(present)) return "A system Codex configuration on this computer can change the sandbox or add servers that Muster cannot switch off, so Codex does not run Answer jobs here.";
    if (platform === "win32") return "Codex's read-only sandbox is not verified on Windows, so Codex does not run Answer jobs here.";
    if (!env.CODEX_API_KEY) return "Codex runs Answer jobs only with an API key in CODEX_API_KEY. A saved sign-in is renewed under a lock your own Codex session does not share with Muster, so Codex does not run Answer jobs here.";
  }
  return null;
}

/** Claude through the Agent SDK. `queryFn` is injectable so tests need no network or key. */
export function claudeAgent(queryFn?: ClaudeQuery): Agent {
  return async ({ goal, cwd, signal, isolated, onPid, role, resume, halt }) => {
    const query: ClaudeQuery =
      queryFn ?? ((await import("@anthropic-ai/claude-agent-sdk")).query as unknown as ClaudeQuery);
    // A Stop during the import above fired before the listener below existed.
    signal.throwIfAborted();
    halt?.();
    const abortController = new AbortController();
    signal.addEventListener("abort", () => abortController.abort(), { once: true });
    // Outside an isolated space the agent may edit files but not run arbitrary commands unprompted.
    const base = isolated
      ? { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true }
      : { permissionMode: "acceptEdits" };
    // The SDK's own spawn would leave the Claude process in muster's group, out of reach of kill and resume.
    // An Answer's program starts inside the kernel boundary, with its home and temporary folders moved into the one place it may write; it never starts without it.
    const scratches: string[] = [];
    const spawnClaudeCodeProcess = ({ command, args, cwd, env, signal }: SpawnOptions) => {
      signal.throwIfAborted();
      halt?.();
      if (role === "answer") {
        if (process.platform !== "darwin" || !existsSync(SANDBOX_EXEC)) throw new AgentError("Muster cannot put Claude's Answer inside a read-only boundary here, so it did not start.");
        const scratch = realpathSync(mkdtempSync(join(tmpdir(), "muster-answer-")));
        scratches.push(scratch);
        args = ["-p", answerProfile(scratch), command, ...args];
        command = SANDBOX_EXEC;
        env = { ...env, HOME: scratch, TMPDIR: scratch, CLAUDE_CONFIG_DIR: scratch };
      }
      const child = spawn(command, args, { cwd, env: env as NodeJS.ProcessEnv, detached: true, stdio: ["pipe", "pipe", "inherit"] });
      if (child.pid) onPid(child.pid);
      signal.addEventListener("abort", () => child.pid && killGroup(child.pid), { once: true });
      return child;
    };
    // A reviewer reads and reports; Muster also voids a review whose space changed.
    const readOnly = role === "route" || role === "plan" || role === "propose" || role === "revise" ? { tools: [] } : role === "review" ? { disallowedTools: ["Edit", "Write", "NotebookEdit", "Bash"] } : role === "answer" ? ANSWER_ONLY : {};
    const run = async (resumeId?: string): Promise<AgentResult> => {
      const options = { ...base, ...readOnly, cwd, abortController, spawnClaudeCodeProcess, ...(resumeId && { resume: resumeId }) };
      for await (const m of query({ prompt: goal, options })) {
        if (m.type !== "result") continue;
        const usage = {
          costUsd: m.total_cost_usd ?? null,
          inputTokens: m.usage?.input_tokens ?? null,
          outputTokens: m.usage?.output_tokens ?? null,
        };
        if (m.subtype !== "success") throw new AgentError(`claude ended with ${m.subtype}`, usage);
        return { summary: m.result ?? "", ...usage, ...(m.session_id && { session: m.session_id }) };
      }
      throw new Error("claude finished without a result message");
    };
    // Claude keeps sessions per folder, and a send-back runs in a fresh space, so the old session may not be found: start fresh then.
    try {
    if (!resume) return await run();
    try {
      return await run(resume);
    } catch (e) {
      // Any other failure may have spent money on real work; only a missing session is worth a fresh start.
      if (signal.aborted || !/no conversation found|session.*not found/i.test((e as Error).message)) throw e;
      const spent = e instanceof AgentError ? e.usage : {};
      const r = await run();
      const add = (a: number | null | undefined, b: number | null) => (a == null ? b : b === null ? a : a + b);
      return { ...r, costUsd: add(spent.costUsd, r.costUsd), inputTokens: add(spent.inputTokens, r.inputTokens), outputTokens: add(spent.outputTokens, r.outputTokens) };
    }
    } finally {
      for (const d of scratches) rmSync(d, { recursive: true, force: true });
    }
  };
}

/** Runs a CLI agent in its own process group so kill and crash recovery can stop its children too. */
export function runProcess(bin: string, args: string[], ctx: AgentCtx, env?: NodeJS.ProcessEnv): Promise<string> {
  // Rejects with the process's stdout on `.out` so adapters can still read usage from a failed run.
  return new Promise((resolve, reject) => {
    ctx.halt?.();
    const child = spawn(bin, args, { cwd: ctx.cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], ...(env && { env: { ...process.env, ...env } }) });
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
      if (code !== 0) return reject(Object.assign(new Error(`${bin} exited ${code}: ${(err || out).slice(-500)}`), { out }));
      resolve(out);
    });
  });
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

/** Runs a CLI agent and parses its output; a failed run still carries the usage its output held. */
async function cliAgent(
  bin: string,
  args: string[],
  ctx: AgentCtx,
  parse: (out: string) => AgentResult,
  env?: NodeJS.ProcessEnv,
): Promise<AgentResult> {
  let out: string;
  try {
    out = await runProcess(bin, args, ctx, env);
  } catch (e) {
    const failed = e as Error & { out?: string };
    if (failed.out === undefined) throw e;
    let usage: Partial<AgentResult> = {};
    try {
      usage = parse(failed.out);
    } catch {
      /* output not parseable; report the exit error alone */
    }
    throw new AgentError(failed.message, { costUsd: usage.costUsd, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
  }
  return parse(out);
}

/** Codex CLI: `codex exec --json`. Tokens come from turn.completed events; no price is reported. */
const codexRun = (ctx: AgentCtx, env?: NodeJS.ProcessEnv) =>
  cliAgent(process.env.MUSTER_CODEX_BIN ?? "codex", ["exec", "--json", ...(reads(ctx.role) ? ["--sandbox", "read-only"] : ["--full-auto"]), "-C", ctx.cwd, "--", ctx.goal], ctx, (out) => {
    let input = 0, output = 0, summary = "", seen = false;
    for (const e of jsonObjects(out)) {
      const u = e.usage ?? e.msg?.usage;
      if (u) (seen = true, (input += u.input_tokens ?? 0), (output += u.output_tokens ?? 0));
      const text = e.item?.type === "agent_message" ? e.item.text : e.msg?.type === "agent_message" ? e.msg.message : undefined;
      if (text) summary = text;
    }
    return { summary: summary || out.slice(-500), costUsd: null, inputTokens: seen ? input : null, outputTokens: seen ? output : null };
  }, env);


/** Where Codex looks for configuration, profiles, hooks, servers and instructions: none may be in the Answer home. */
const CODEX_CONFIG = ["config.toml", "config.json", "config.yaml", "config.yml", "managed_config.toml", "requirements.toml", "hooks.json", "AGENTS.md", "AGENTS.override.md", "prompts", "skills", "rules", "mcp"];

/**
 * An Answer runs with a scratch Codex home that holds nothing, so no configured server, profile or hook is there to reach outside the read-only sandbox, and no sign-in:
 * the key comes in the environment (CODEX_API_KEY), which answerRefusal requires before an Answer starts. A home that is not ours, is open to others, or holds
 * configuration or a sign-in file is refused rather than used; a link left by an earlier build is removed.
 */
export const codexAnswerHome = () => join(tmpdir(), `muster-codex-answer-${process.getuid?.() ?? "u"}`);
export const codexAgent: Agent = async (ctx) => {
  if (ctx.role !== "answer") return codexRun(ctx);
  const home = codexAnswerHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const st = lstatSync(home);
  if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid()) || (st.mode & 0o077) !== 0) throw new AgentError("The folder Muster keeps for Codex Answers is not private to this account, so Codex does not run Answer jobs here.");
  const extra = readdirSync(home).find((n) => CODEX_CONFIG.includes(n));
  if (extra) throw new AgentError(`The folder Muster keeps for Codex Answers holds ${extra}, which could widen what an Answer may do, so Codex does not run Answer jobs here.`);
  const link = join(home, "auth.json");
  let found: ReturnType<typeof lstatSync> | null = null;
  try { found = lstatSync(link); } catch {}
  if (found && !found.isSymbolicLink()) throw new AgentError("The folder Muster keeps for Codex Answers holds a sign-in file Muster did not put there, so Codex does not run Answer jobs here.");
  if (found) rmSync(link, { force: true });
  return codexRun(ctx, { CODEX_HOME: home });
};

/** Gemini CLI: `gemini -p`, JSON output with per-model token stats. No price is reported. */
export const geminiAgent: Agent = (ctx) =>
  cliAgent(
    process.env.MUSTER_GEMINI_BIN ?? "gemini",
    ["-p", ctx.goal, "--output-format", "json", "--approval-mode", reads(ctx.role) ? "default" : ctx.isolated ? "yolo" : "auto_edit"],
    ctx,
    (out) => {
      const doc = jsonObjects(out)[0];
      if (!doc) throw new Error(`gemini printed no JSON: ${out.slice(-300)}`);
      let input = 0, output = 0, seen = false;
      for (const m of Object.values<any>(doc.stats?.models ?? {})) {
        const t = m.tokens;
        if (t) (seen = true, (input += t.prompt ?? t.input ?? 0), (output += t.candidates ?? t.output ?? 0));
      }
      return { summary: String(doc.response ?? ""), costUsd: null, inputTokens: seen ? input : null, outputTokens: seen ? output : null };
    },
  );

export const AGENTS: Record<string, Agent> = {
  claude: claudeAgent(),
  codex: codexAgent,
  gemini: geminiAgent,
  fake: fakeAgent,
};

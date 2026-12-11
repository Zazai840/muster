import { readFileSync } from "node:fs";
import { join } from "node:path";

export const LEVELS = ["quick", "default", "careful"] as const;
export type Level = (typeof LEVELS)[number];

/** Share of held-out tests that must pass, by level. Higher stakes, higher bar. */
export const BAR: Record<Level, number> = { quick: 0.7, default: 0.8, careful: 0.9 };

export const isLevel = (s: string): s is Level => (LEVELS as readonly string[]).includes(s);

/** `careful: fix the timeout` -> level careful, goal "fix the timeout". No prefix: `fallback`. */
export function parseGoalLine(line: string, fallback: Level): { goal: string; level: Level } {
  const m = /^(quick|default|careful)\s*:\s*(.+)$/i.exec(line);
  return m ? { level: m[1].toLowerCase() as Level, goal: m[2].trim() } : { level: fallback, goal: line };
}

const processDir = join(import.meta.dirname, "..", "process");
const text = (name: string) => readFileSync(join(processDir, `${name}.md`), "utf8").trim();

const REPORT_HEADINGS = ["Intent", "What changed", "Verified", "Risk", "Not done"] as const;

const reportFormat = (level: Level) =>
  `${level === "quick" ? "A report is welcome" : "A report is required"}. Finish your last message with this, and nothing after it:
Title: <type>(<scope>): <summary>   (type is feat, fix, chore, test, refactor, docs or perf; scope optional)
${REPORT_HEADINGS.map((h) => `## ${h}`).join("\n")}
Under Verified, say what you checked and what you could not. Risk is low, medium or high with one sentence.`;

const HELD_OUT_NOTE = (bar: number) =>
  `Another agent is writing tests from this same brief and you cannot see them. Muster runs them on your work and tells you what share pass; ${Math.round(bar * 100)}% must. Read the brief closely instead of guessing at them.`;

export interface PromptInput {
  brief: string;
  level: Level;
  /** The repo's own rules, only for agents that do not read them themselves. */
  rules?: string;
  heldOut: boolean;
  feedback?: { rate: number };
}

export function buildPrompt(i: PromptInput): string {
  const parts = [i.brief, `--- Muster process ---\n${text(i.level)}`];
  if (i.heldOut) parts.push(HELD_OUT_NOTE(BAR[i.level]));
  parts.push(reportFormat(i.level));
  if (i.rules) parts.push(`--- Repository rules (these win where they differ from the process above) ---\n${i.rules}`);
  if (i.feedback)
    parts.push(
      `--- Feedback ---\nThe held-out tests pass at ${Math.round(i.feedback.rate * 100)}%; the bar is ${Math.round(BAR[i.level] * 100)}%. Re-read the brief, find what your work misses, and fix it.`,
    );
  return parts.join("\n\n");
}

export const buildTesterPrompt = (brief: string) => `${brief}\n\n--- Muster: your role ---\n${text("tester")}`;

export interface Report {
  state: "ok" | "incomplete" | "no report";
  /** Conventional commit title, when the agent gave one. */
  title?: string;
  missing?: string[];
}

const TITLE_BODY = "(?:feat|fix|chore|test|refactor|docs|perf)(?:\\([^)\\n]+\\))?!?: \\S.*";
// The `Title:` line wins; a bare line is a fallback and, like the type words, must be lowercase so prose such as "Test: ran it" never matches.
const TITLED = new RegExp(`^[Tt]itle\\s*:\\s*(${TITLE_BODY})$`, "m");
const BARE = new RegExp(`^(${TITLE_BODY})$`, "m");

/** Reads a heading as `## X`, `**X**` or `X:` on its own line. */
export function parseReport(summary: string): Report {
  const title = (TITLED.exec(summary) ?? BARE.exec(summary))?.[1].trim();
  const missing = REPORT_HEADINGS.filter(
    (h) => !new RegExp(`^\\s*(?:#{1,6}\\s*|\\*\\*|__)?${h}(?:\\*\\*|__)?\\s*:?\\s*$`, "im").test(summary),
  );
  if (missing.length === REPORT_HEADINGS.length) return { state: "no report", title };
  return { state: missing.length ? "incomplete" : "ok", title, missing };
}

/** A path that holds tests: a test directory, `*.test.*`, `*.spec.*` or `*_test.*`. */
export const isTestPath = (p: string) => /(^|\/)(tests?|__tests__)\//.test(p) || /\.(test|spec)\.[^/]+$|_test\.[^/]+$/.test(p);

/** Pass share from a runner's summary (node's `# pass 3`, `ℹ fail 1`); null when none is printed. */
export function passRate(out: string): number | null {
  const n = (k: string) => Number(new RegExp(`^(?:#|ℹ)\\s*${k}\\s+(\\d+)`, "m").exec(out)?.[1] ?? 0);
  const total = n("pass") + n("fail") + n("cancelled");
  return total ? n("pass") / total : null;
}

const DIFF_CAP = 60_000;
const clip = (s: string, cap: number) => (s.length > cap ? `${s.slice(0, cap)}\n[muster: ${s.length - cap} more characters cut; read the rest in the space]` : s);

export const buildReviewPrompt = (brief: string, diff: string, report: string) =>
  `${brief}\n\n--- Muster: your role ---\n${text("reviewer")}\n\n--- The builder's report ---\n${report || "(none)"}\n\n--- The difference to review ---\n${clip(diff, DIFF_CAP)}`;

export const buildProofReviewPrompt = (brief: string, gate: { cmd?: string; state: string; exit?: number | null; tail?: string }) =>
  `${brief}\n\n--- Muster: your role ---\n${text("reviewer")}\n\nThe code already passed review. Muster ran the project's gate once on the final commit; judge only whether this proves the brief works. A failing or empty run is a verdict of changes.\n\n--- Gate run ---\ncommand: ${gate.cmd}\nstate: ${gate.state}, exit ${gate.exit}\n${gate.tail ?? ""}`;

export const buildFixPrompt = (brief: string, level: Level, findings: string[]) =>
  `${brief}\n\n--- Muster process ---\n${text(level)}\n\n--- Review findings ---\nAn independent reviewer found these in your work. Fix each one, and only these.\n${findings.map((f) => `- ${f}`).join("\n")}\n\nFinish with the same report as before.`;

export interface ReviewRead {
  kind: "pass" | "auto-fix" | "invalid";
  autoFix: string[];
  askYou: string[];
}

/** Fails closed: no verdict line, or "changes" with nothing to act on, is invalid, never a pass. */
export function parseReview(out: string): ReviewRead {
  const verdict = /^[\s*]*Verdict[\s*]*:[\s*]*(pass|changes)\b/im.exec(out)?.[1].toLowerCase();
  const items = (tag: string) => [...out.matchAll(new RegExp(`^\\s*[-*]\\s*\\[${tag}\\]\\s*(.+)$`, "gim"))].map((m) => m[1].trim());
  const autoFix = items("auto-fix");
  const askYou = items("ask-you");
  if (autoFix.length) return { kind: "auto-fix", autoFix, askYou };
  if (!verdict || (verdict === "changes" && !askYou.length)) return { kind: "invalid", autoFix, askYou };
  return { kind: "pass", autoFix, askYou };
}

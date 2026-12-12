import type { Kind, Task } from "./db.ts";
import type { Facts } from "./checks.ts";
import { flagFor, section } from "./inbox.ts";

import { drawsSomething } from "./page.ts";

export { OUTPUT_BRIEF, splitOutput } from "./page.ts";

/** Where a job ended, for the Outputs list. */
export type EndState = "done" | "failed" | "stopped" | "needs-you";

export interface Output {
  /** The job's task id: one output per job. */
  id: number;
  kind: Kind;
  state: EndState;
  title: string;
  project: string;
  mission: number | null;
  at: number;
  cost: number | null;
  seen: boolean;
  /** Muster's own word on how the job ended, shown above the agent's page so a page can never make a failure look like a success; null when the job simply finished. */
  note: string | null;
}

/** A job has ended when it is done, failed or stopped, or an agent flagged it; a job still waiting for a project has not. */
const endState = (t: Task): EndState | null =>
  t.status === "done" ? "done" : t.status === "failed" ? "failed" : t.status === "killed" ? "stopped" : t.status === "needs-you" && t.finished_at !== null ? "needs-you" : null;

const first = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const titleOf = (t: Task) => first((t.facts && (JSON.parse(t.facts) as Facts).report.title) || t.goal.split("\n")[0], 120);

const noteFor = (t: Task, state: EndState): string | null => {
  if (state === "failed") return t.error || "The agent stopped before it finished.";
  if (state === "stopped") return "You stopped this job.";
  if (state === "needs-you") return (t.facts && flagFor(t, JSON.parse(t.facts) as Facts)) || "Flagged: the agent needs you.";
  return null;
};

/** The output of one job, or null while it has not ended. Every end state has one, with or without a page from the agent. */
export function outputFor(t: Task, mission: number | null = null): Output | null {
  const state = endState(t);
  if (!state) return null;
  return { id: t.id, kind: t.kind, state, title: titleOf(t), project: t.project ?? "-", mission, at: t.finished_at ?? t.started_at ?? 0, cost: t.cost_usd, seen: t.seen === 1, note: noteFor(t, state) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Every paragraph is shown; only a wall of text past this is cut. */
const WORDS_CAP = 50_000;
const WORDS: Record<EndState, string> = { done: "Done", failed: "Failed", stopped: "Stopped", "needs-you": "Needs you" };
const TONE: Record<EndState, string> = { done: "ok", failed: "bad", stopped: "muted", "needs-you": "warn" };

/** The page Muster writes when the agent sent none: a three-step track that ends in the job's state, then a few words. */
function fallbackPage(t: Task, state: EndState): string {
  const answered = t.kind === "answer" && state === "done";
  const label = answered ? "Answered" : t.kind === "propose" && state === "done" ? "Options ready" : state === "done" && !t.branch ? "Done, no files changed" : WORDS[state];
  const node = (x: number, text: string, cls: string) => `<rect x="${x}" y="8" width="150" height="40" rx="6" class="${cls}"/><text x="${x + 75}" y="33" text-anchor="middle">${esc(text)}</text>`;
  const track = `<figure><svg class="track" viewBox="0 0 520 56" role="img" aria-label="Asked, then worked, then ${esc(label)}" width="100%">
    ${node(0, "Asked", "node")}<path d="M156 28h28" class="edge"/>${node(184, t.kind === "answer" ? "Read" : t.kind === "propose" ? "Drew" : "Built", "node")}<path d="M340 28h28" class="edge"/>${node(370, label.length > 18 ? WORDS[state] : label, `node ${TONE[state]}`)}</svg></figure>`;
  const f = t.facts ? (JSON.parse(t.facts) as Facts) : null;
  const stats = [t.cost_usd !== null ? ["Cost", `$${t.cost_usd.toFixed(2)}`] : null, t.started_at && t.finished_at ? ["Time", `${Math.max(1, Math.round((t.finished_at - t.started_at) / 1000))} s`] : null, f?.gate.state && f.gate.state !== "no gate" ? ["Checks", f.gate.state] : null]
    .filter((x): x is string[] => x !== null)
    .map(([k, v]) => `<div class="stat"><b>${esc(v)}</b><span>${k}</span></div>`)
    .join("");
  const r = t.result ?? "";
  // A change's report reads Why / What changed / After; an answer is plain words.
  const said = t.kind === "change" && f ? [section(r, "Intent") || t.goal, section(r, "What changed"), section(r, "Verified")].filter(Boolean).join("\n\n") : r;
  const words = state === "failed" ? `${t.error || "The agent stopped."} Ask again from the bar to retry.` : state === "stopped" ? "You stopped this job before it finished." : said;
  const body = words.trim() ? words.slice(0, WORDS_CAP).split(/\n{2,}/).map((p) => `<p>${esc(p.replace(/^#+\s*/gm, "").trim())}</p>`).join("") : `<p>The agent sent no words.</p>`;
  return `<h1>${esc(titleOf(t))}</h1>${track}${stats ? `<div class="stats">${stats}</div>` : ""}${body}`;
}

/** The HTML fragment to draw for a job's output: the agent's own page, or the one Muster writes. */
export function pageFor(t: Task): string | null {
  const state = endState(t);
  if (!state) return null;
  return t.output && drawsSomething(t.output) ? t.output : fallbackPage(t, state);
}

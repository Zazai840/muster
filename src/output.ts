import { activeMerge, type Kind, type Task } from "./db.ts";
import type { Facts } from "./checks.ts";
import { flagFor, reportSections } from "./inbox.ts";
import { OVER_CAP } from "./cap.ts";

import { drawing, plainText } from "./page.ts";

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
  /** The proposal this job made, when it was a Propose job. */
  proposal: number | null;
  /** Muster's own word on how the job ended, shown above the agent's page so a page can never make a failure look like a success; null when the job simply finished. */
  note: string | null;
}

const factsOf = (t: Task): Facts | null => (t.facts ? (JSON.parse(t.facts) as Facts) : null);

/** The person's decision on a result, or a merge under way: it leaves the Inbox, so its flag no longer applies. */
const decided = (t: Task) => t.verdict !== null || activeMerge(t) !== null;

/**
 * A job has ended when it is done, failed or stopped, or an agent flagged it; a job still waiting for a project has not.
 * A Change that the Inbox still holds as flagged (failed checks, held-out tests under the bar, an incomplete report, a returned merge) needs the person, from the same facts;
 * once the person has decided it, or a merge is under way, it is done.
 */
const endState = (t: Task): EndState | null => {
  const open = !decided(t);
  if (t.status === "done") return open && t.kind === "change" && factsOf(t) && flagFor(t, factsOf(t)!) ? "needs-you" : "done";
  if (t.status === "needs-you") return t.finished_at === null ? null : open ? "needs-you" : "done";
  return t.status === "failed" ? "failed" : t.status === "killed" ? "stopped" : null;
};

const first = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const titleOf = (t: Task) => first((t.facts && (JSON.parse(t.facts) as Facts).report.title) || t.goal.split("\n")[0], 120);

const noteFor = (t: Task, state: EndState): string | null => {
  if (state === "failed") return t.error || "The agent stopped before it finished.";
  if (state === "stopped") return "You stopped this job.";
  if (t.verdict === "merged") return "Merged.";
  if (t.verdict === "dropped") return "You dropped this result. It was not merged.";
  if (t.verdict === "sent-back") return "You sent this back.";
  if (activeMerge(t)) return "Being merged.";
  // A returned merge's own words can carry file names and merge detail; Outputs says only that it did not merge.
  if (state === "needs-you" && t.error?.startsWith(OVER_CAP)) return `Flagged: ${t.error}`;
  if (state === "needs-you") return factsOf(t)?.returned ? "Flagged: this change did not merge and needs your attention." : (factsOf(t) && flagFor(t, factsOf(t)!)) || "Flagged: the agent needs you.";
  return null;
};

/** The output of one job, or null while it has not ended. Every end state has one, with or without a page from the agent. */
export function outputFor(t: Task, mission: number | null = null): Output | null {
  const state = endState(t);
  if (!state) return null;
  return { id: t.id, kind: t.kind, state, title: titleOf(t), project: t.project ?? "-", mission, at: t.finished_at ?? t.started_at ?? 0, cost: t.cost_usd, seen: t.seen === 1, proposal: t.proposal, note: noteFor(t, state) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Every paragraph is shown; only a wall of text past this is cut. */
const WORDS_CAP = 50_000;
/** Room beyond the body for what Muster's own page adds around it: title, figure description, stats and section headings. */
const CONTEXT_CAP = 2_000;
const WORDS: Record<EndState, string> = { done: "Done", failed: "Failed", stopped: "Stopped", "needs-you": "Needs you" };
const TONE: Record<EndState, string> = { done: "ok", failed: "bad", stopped: "muted", "needs-you": "warn" };

/** Cuts each text to its fair part of `cap`: a short one keeps all it has and the rest share what it leaves, so no long section crowds a later one out. */
function shares(texts: string[], cap: number): string[] {
  const take = texts.map(() => 0);
  let left = cap, n = texts.length;
  for (const i of texts.map((_, i) => i).sort((a, b) => texts[a].length - texts[b].length)) {
    take[i] = Math.min(texts[i].length, Math.floor(left / n--));
    left -= take[i];
  }
  return texts.map((x, i) => x.slice(0, take[i]));
}

/** The page Muster writes when the agent sent none: a three-step track that ends in the job's state, then a few words. */
function fallbackPage(t: Task, state: EndState): string {
  // The report is read whole for its sections first (the Inbox reads it whole), then one budget shares WORDS_CAP among them; the title, figure description and stats around it are small, so carried text keeps the whole body.
  const whole = t.result?.trim() || plainText(t.output ?? "");
  const r = whole.slice(0, WORDS_CAP);
  // An Answer that delivered neither words nor a page says so; it is not "Answered".
  const empty = t.kind === "answer" && state === "done" && !r;
  const label = empty ? "No answer" : t.kind === "answer" && state === "done" ? "Answered" : t.kind === "propose" && state === "done" ? "Options ready" : state === "done" && !t.branch ? "Done, no files changed" : WORDS[state];
  const node = (x: number, text: string, cls: string) => `<rect x="${x}" y="8" width="150" height="40" rx="6" class="${cls}"/><text x="${x + 75}" y="33" text-anchor="middle">${esc(text)}</text>`;
  const track = `<figure><svg class="track" viewBox="0 0 520 56" role="img" aria-label="Asked, then worked, then ${esc(label)}" width="100%">
    ${node(0, "Asked", "node")}<path d="M156 28h28" class="edge"/>${node(184, t.kind === "answer" ? "Read" : t.kind === "propose" ? "Drew" : "Built", "node")}<path d="M340 28h28" class="edge"/>${node(370, label.length > 18 ? WORDS[state] : label, `node ${empty ? "warn" : TONE[state]}`)}</svg></figure>`;
  const f = t.facts ? (JSON.parse(t.facts) as Facts) : null;
  const stats = [t.cost_usd !== null ? ["Cost", `$${t.cost_usd.toFixed(2)}`] : null, t.started_at && t.finished_at ? ["Time", `${Math.max(1, Math.round((t.finished_at - t.started_at) / 1000))} s`] : null, f?.gate.state && f.gate.state !== "no gate" ? ["Checks", f.gate.state] : null]
    .filter((x): x is string[] => x !== null)
    .map(([k, v]) => `<div class="stat"><b>${esc(v)}</b><span>${k}</span></div>`)
    .join("");
  const paras = (text: string) => text.split(/\n{2,}/).map((p) => `<p>${esc(p.replace(/^#+\s*/gm, "").trim())}</p>`).join("");
  // A change reads Why, What changed, Before and After of the change itself, then the checks apart, exactly as the Inbox does; an answer is plain words.
  const found = t.kind === "change" && f ? reportSections(whole, t.goal, f.report.sides === undefined).filter(([, x]) => x) : [];
  const kept = shares(found.map(([, x]) => x), WORDS_CAP);
  const sections = found.map(([h], i) => [h, kept[i]] as const);
  const body = state === "failed" ? paras(`${(t.error || "The agent stopped.").slice(0, WORDS_CAP)} Ask again from the bar to retry.`)
    : state === "stopped" ? paras("You stopped this job before it finished.")
    : empty ? paras("The agent finished without giving an answer. Ask again from the bar to retry.")
    : sections.length ? sections.map(([h, x]) => `<h2>${h}</h2>${paras(x)}`).join("")
    : r ? paras(r) : "<p>The agent sent no words.</p>";
  return `<h1>${esc(titleOf(t))}</h1>${track}${stats ? `<div class="stats">${stats}</div>` : ""}${body}`;
}

/** The HTML fragment to draw for a job's output: the agent's own page, or the one Muster writes. */
export function pageFor(t: Task): string | null {
  return pageAndWords(t)?.html ?? null;
}

/**
 * The one bounded readable companion of a result: its written answer, then every word and figure label its page carries (a stylesheet may hide some).
 * The display and both follow-up actions use it, so none can carry words the other does not show; each part keeps its share of the cap.
 */
export function readableOf(t: Task): { said: string; drawn: string; words: string } {
  const said0 = t.result?.trim() ?? "", drawn0 = t.output ? plainText(t.output) : "";
  // When the retained written answer (up to the whole cap) already says every page word, nothing is reserved for the page.
  const full = said0.slice(0, WORDS_CAP);
  if (!drawn0 || full.includes(drawn0)) return { said: full, drawn: "", words: full };
  // Otherwise the answer keeps at least half of the cap, and more when the page's words are short. A page word is left out only when the answer kept on display already says it.
  const said = said0.length + drawn0.length <= WORDS_CAP ? said0 : said0.slice(0, Math.max(WORDS_CAP / 2, WORDS_CAP - drawn0.length));
  const drawn = !said.includes(drawn0) ? drawn0.slice(0, WORDS_CAP - said.length) : "";
  return { said, drawn, words: [said, drawn].filter(Boolean).join("\n\n") };
}

/** The page, and for an agent's own page the answer's words too: the window keeps them readable beside the frame, since no server-side test can say what a browser will show. */
export function pageAndWords(t: Task): { html: string; words: string; open: boolean; carried: string } | null {
  const state = endState(t);
  if (!state) return null;
  const d = t.output ? drawing(t.output) : null;
  if (t.output && d?.some) {
    // One reading of the answer and its page serves the displayed words and what a follow-up carries.
    const carried = readableOf(t).words;
    // A bare drawing says so instead of being given words it did not write.
    // A page whose drawing may be blank (shapes sized only by its stylesheet, or by nothing it says) has its words open, never collapsed behind it.
    return { html: t.output, words: carried || "The agent sent no explanation with this drawing.", carried, open: !d.surely || /<style\b/i.test(t.output) };
  }
  // Muster's own page is fully visible, so what a follow-up carries is its own text: the title, figure label and sections the person reads.
  const html = fallbackPage(t, state);
  return { html, words: "", open: false, carried: plainText(html).slice(0, WORDS_CAP + CONTEXT_CAP) };
}

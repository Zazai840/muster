import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Store, type Task } from "./db.ts";
import type { Facts } from "./checks.ts";
import { branchFor } from "./fleet.ts";
import { deleteBranch } from "./space.ts";

const sh = promisify(execFile);
const git = (repo: string, ...a: string[]) => sh("git", ["-c", "user.name=muster", "-c", "user.email=muster@localhost", ...a], { cwd: repo });

/** One result waiting for the person. `flag` is the whole first sentence, present only for a flagged result. */
export interface Item {
  id: number;
  title: string;
  flag?: string;
  /** Pull-request-style text: the flag sentence, Why, What changed, After, then one proof line. No diff. */
  body: string;
  proof: string;
}

const pct = (r: number) => `${Math.round(r * 100)}%`;

/** The proof line, from the gate's own output; null when no gate ran, which keeps the result out of the inbox. */
function proofLine(f: Facts): string | null {
  const g = f.gate;
  if (g.state === "no gate") return null;
  const n = (k: string) => Number(new RegExp(`^(?:#|ℹ)\\s*${k}\\s+(\\d+)`, "m").exec(g.tail ?? "")?.[1] ?? 0);
  const [pass, fail] = [n("pass"), n("fail")];
  if (g.state === "passed") return pass ? `Tests ran: ${pass} passed.` : "Checks ran and passed.";
  return fail ? `Tests ran: ${pass} passed, ${fail} failed.` : "Checks ran and failed.";
}

/** Why a result needs the person, as a sentence; undefined for one that does not. */
function flagFor(t: Task, f: Facts): string | undefined {
  if (f.review && f.review.state !== "passed") return `Flagged: ${f.review.reason ?? "the review needs you"}.`.replace(/\.\.$/, ".");
  if (f.gate.state === "failed") return "Flagged: the checks fail.";
  if (f.heldOut.state === "failed") return `Flagged: held-out tests at ${pct(f.heldOut.rate!)}, under the ${pct(f.heldOut.bar!)} bar.`;
  if (t.status === "needs-you") return "Flagged: the agent needs you.";
  if (f.report.state !== "ok") return "Flagged: the agent's report is incomplete.";
  return undefined;
}

/** The text under one heading of the agent's report, or "". */
function section(report: string, heading: string): string {
  const m = new RegExp(`^[ \\t]*(?:#{1,6}[ \\t]*|\\*\\*|__)?${heading}(?:\\*\\*|__)?[ \\t]*:?[ \\t]*$([\\s\\S]*?)(?=^[ \\t]*(?:#{1,6}[ \\t]*|\\*\\*|__)?(?:Intent|What changed|Before|Verified|Risk|Not done)(?:\\*\\*|__)?[ \\t]*:?[ \\t]*$|(?![\\s\\S]))`, "im").exec(report);
  return m?.[1].trim() ?? "";
}

function itemFor(t: Task): Item | null {
  if ((t.status !== "done" && t.status !== "needs-you") || t.verdict || !t.branch || !t.facts) return null;
  const f = JSON.parse(t.facts) as Facts;
  const proof = proofLine(f);
  if (!proof) return null;
  const flag = flagFor(t, f);
  const r = t.result ?? "";
  const parts: string[] = [];
  if (flag) parts.push(flag);
  for (const [head, from] of [["Why", "Intent"], ["What changed", "What changed"], ["Before", "Before"], ["After", "Verified"]] as const) {
    parts.push(`## ${head}\n${(from === "Intent" ? section(r, from) || t.goal : section(r, from)) || ""}`.trimEnd());
  }
  parts.push(proof);
  const body = parts.filter((p) => !/^## [^\n]+$/.test(p)).join("\n\n");
  return { id: t.id, title: f.report.title ?? t.goal, ...(flag && { flag }), body, proof };
}

/** Flagged results come one by one; the rest, which have proof and no flag, are the ready pile. */
export function inbox(store: Store, runId: number) {
  const items = store.tasks(runId).map(itemFor).filter((i): i is Item => i !== null);
  const dayAgo = Date.now() - 86_400_000;
  return {
    flagged: items.filter((i) => i.flag),
    ready: items.filter((i) => !i.flag),
    mergedToday: store.tasks(runId).filter((t) => t.verdict === "merged" && t.decided_at! > dayAgo).length,
  };
}

/** One repo for every result, or the repo each result's project lives in. */
export type RepoFor = string | ((t: Task) => string);
const repoOf = (r: RepoFor, t: Task) => (typeof r === "string" ? r : r(t));

export type Outcome = { ok: true } | { ok: false; error: string };

/** The only place a result merges, and only for a result the person named: approve is never called by the fleet. */
export async function approve(store: Store, repoFor: RepoFor, id: number): Promise<Outcome> {
  const t = store.task(id);
  if (!t || !itemFor(t)) return { ok: false, error: `task ${id} is not in the inbox` };
  const repo = repoOf(repoFor, t);
  try {
    await git(repo, "merge", "--no-ff", "-m", (JSON.parse(t.facts!) as Facts).report.title ?? t.goal, t.branch!);
  } catch {
    await git(repo, "merge", "--abort").catch(() => {});
    return { ok: false, error: `Couldn't merge task ${id}: a conflict. Nothing changed.` };
  }
  store.update(id, { verdict: "merged", decided_at: Date.now() });
  store.event(id, "merged");
  await deleteBranch(repo, t.branch!);
  return { ok: true };
}

/** The ready pile in one press. A flagged result is never in it. */
export async function approveReady(store: Store, repo: RepoFor, runId: number): Promise<Outcome[]> {
  const out: Outcome[] = [];
  for (const i of inbox(store, runId).ready) out.push(await approve(store, repo, i.id));
  return out;
}

export async function drop(store: Store, repoFor: RepoFor, id: number): Promise<Outcome> {
  const t = store.task(id);
  if (!t || !itemFor(t)) return { ok: false, error: `task ${id} is not in the inbox` };
  const repo = repoOf(repoFor, t);
  store.update(id, { verdict: "dropped", decided_at: Date.now() });
  store.event(id, "dropped");
  await deleteBranch(repo, branchFor(t));
  return { ok: true };
}

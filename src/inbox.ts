import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Store, activeMerge, type Task } from "./db.ts";
import type { Facts } from "./checks.ts";
import { branchFor } from "./fleet.ts";
import { deleteBranch, git as spaceGit } from "./space.ts";
import { step, waiting, type MergeState } from "./merge.ts";
import type { ConflictFixer } from "./conflict.ts";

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
export function flagFor(t: Task, f: Facts): string | undefined {
  if (f.returned) return `Flagged: ${f.returned}`;
  if (f.overCap) return `Flagged: ${f.overCap}`;
  if (f.review && f.review.state !== "passed") return `Flagged: ${f.review.reason ?? "the review needs you"}.`.replace(/\.\.$/, ".");
  if (f.gate.state === "failed") return "Flagged: the checks fail.";
  if (f.heldOut.state === "failed") return `Flagged: held-out tests at ${pct(f.heldOut.rate!)}, under the ${pct(f.heldOut.bar!)} bar.`;
  if (t.status === "needs-you") return "Flagged: the agent needs you.";
  if (f.report.state !== "ok") return "Flagged: the agent's report is incomplete.";
  return undefined;
}

/** The text under one heading of the agent's report, or "". */
export function section(report: string, heading: string): string {
  const m = new RegExp(`^[ \\t]*(?:#{1,6}[ \\t]*|\\*\\*|__)?${heading}(?:\\*\\*|__)?[ \\t]*:?[ \\t]*$([\\s\\S]*?)(?=^[ \\t]*(?:#{1,6}[ \\t]*|\\*\\*|__)?(?:Intent|What changed|Before|After|Verified|Risk|Not done)(?:\\*\\*|__)?[ \\t]*:?[ \\t]*$|(?![\\s\\S]))`, "im").exec(report);
  return m?.[1].trim() ?? "";
}

/** The title of a result's merge commit, and of its row. */
export const titleOf = (t: Task) => (JSON.parse(t.facts!) as Facts).report.title ?? t.goal;

/**
 * The headings a change's result is read under, shared by the Inbox and the output page so both say the same. A report saved before Before and After were asked for
 * (`sides` unset) keeps its Verified under After and has no Before to name, as it always did. A newer one has its own Before and After, or says which it did not give,
 * and its Verified is the checks apart.
 */
export function reportSections(report: string, goal: string, legacy: boolean): (readonly [string, string])[] {
  return [
    ["Why", section(report, "Intent") || goal],
    ["What changed", section(report, "What changed")],
    ["Before", section(report, "Before") || (legacy ? "" : "The report did not say how it was before.")],
    ["After", legacy ? section(report, "Verified") : section(report, "After") || "The report did not say how it is now."],
    ["Checks", legacy ? "" : section(report, "Verified")],
  ];
}

function itemFor(t: Task): Item | null {
  if ((t.status !== "done" && t.status !== "needs-you") || t.verdict || activeMerge(t) || !t.branch || !t.facts) return null;
  const f = JSON.parse(t.facts) as Facts;
  const proof = proofLine(f);
  if (!proof) return null;
  const flag = flagFor(t, f);
  const r = t.result ?? "";
  const parts: string[] = [];
  if (flag) parts.push(flag);
  const heads = reportSections(r, t.goal, f.report.sides === undefined);
  for (const [head, text] of heads) parts.push(`## ${head}\n${text}`.trimEnd());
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

export type Outcome = { ok: true; fixing?: true } | { ok: false; error: string };

/** How callers keep git steps from overlapping: the service queues them; a lone command needs no queue. */
export interface MergeOptions {
  lock?: <T>(f: () => Promise<T>) => Promise<T>;
  /** Called once a conflict fix is under way and the result is hidden from the Inbox. */
  marked?: () => void;
}
const direct = <T,>(f: () => Promise<T>) => f();

/**
 * The only place a result merges, and only for a result the person named: approve is never called by the fleet.
 * A conflict goes to `fixer` when there is one: the fix merges only if its review agrees, under this same approval.
 * Only git steps take `lock`; the fix and its review, which take minutes, run outside it.
 */
export async function approve(store: Store, repoFor: RepoFor, id: number, fixer?: ConflictFixer, o: MergeOptions = {}): Promise<Outcome> {
  const lock = o.lock ?? direct;
  const t0 = store.task(id);
  const repo = t0 && repoOf(repoFor, t0);
  let s: MergeState = step(waiting(), { t: "approve" });
  const first = await lock<Outcome | "conflict">(async () => {
    // Checked under the lock so a second Approve of the same result finds it already claimed.
    const t = store.task(id);
    if (!t || !itemFor(t)) return { ok: false, error: `task ${id} is not in the inbox` };
    // The merge is staged, not committed, until the rules have allowed it.
    const staged = await git(repo!, "merge", "--no-ff", "--no-commit", t.branch!).then(() => true, () => false);
    if (staged) {
      try {
        s = step(s, { t: "clean" });
      } catch (e) {
        await git(repo!, "merge", "--abort").catch(() => {});
        throw e;
      }
      // A branch already in main stages nothing, and there is then nothing to commit.
      const pending = await git(repo!, "rev-parse", "-q", "--verify", "MERGE_HEAD").then(() => true, () => false);
      if (pending)
        try {
          await git(repo!, "commit", "-m", titleOf(t));
        } catch {
          await git(repo!, "merge", "--abort").catch(() => {});
          return { ok: false, error: `Couldn't merge task ${id}. Nothing changed.` };
        }
      store.update(id, { verdict: "merged", decided_at: Date.now() });
      store.event(id, "merged");
      await deleteBranch(repo!, t.branch!);
      return { ok: true };
    }
    const conflicted = (await git(repo!, "diff", "--name-only", "--diff-filter=U").catch(() => ({ stdout: "" }))).stdout.trim() !== "";
    await git(repo!, "merge", "--abort").catch(() => {});
    if (!conflicted || !fixer) return { ok: false, error: `Couldn't merge task ${id}. Nothing changed.` };
    s = step(s, { t: "conflict" });
    store.setMerging(id, "fixing");
    store.event(id, "conflict");
    return "conflict";
  });
  if (first !== "conflict") return first;
  o.marked?.();
  const r = await fixConflict(store, store.task(id)!, repo!, fixer!, s, lock);
  if (r.s.phase === "returned") return { ok: false, error: `Flagged: ${r.reason}` };
  store.update(id, { verdict: "merged", decided_at: Date.now(), merging: null });
  store.event(id, "merged");
  await lock(() => deleteBranch(repo!, store.task(id)!.branch!));
  return { ok: true };
}

/** Fix, review, then land the fix; a result that does not make it all the way is flagged for the person with the reason. */
async function fixConflict(store: Store, t: Task, repo: string, fixer: ConflictFixer, s: MergeState, lock: NonNullable<MergeOptions["lock"]>): Promise<{ s: MergeState; reason: string }> {
  const flag = (why: string, to: MergeState) => {
    const reason = `merging needed a fix and ${why.replace(/\.+$/, "")}.`;
    store.update(t.id, { merging: null, facts: JSON.stringify({ ...(JSON.parse(store.task(t.id)!.facts!) as Facts), returned: reason }) });
    store.event(t.id, "returned", { why });
    return { s: to, reason };
  };
  try {
    const base = (await spaceGit(repo, "rev-parse", "HEAD")).stdout.trim();
    const fix = await fixer.fix(t, repo);
    if (!("commit" in fix)) return flag(fix.reason, step(s, { t: "nofix" }));
    s = step(s, { t: "fixed", commit: fix.commit });
    store.setMerging(t.id, "reviewing");
    const r = await fixer.review(t, repo, fix.commit);
    s = step(s, { t: "review", commit: fix.commit, agrees: r.agrees });
    if (s.phase === "returned") return flag(`the senior review did not agree with the fix: ${r.reason}`, s);
    // Only git steps hold the lock. If main moved while the fix was made, the reviewed fix commit is merged onto the new main when that is clean.
    return await lock(async () => {
      const moved = (await spaceGit(repo, "rev-parse", "HEAD")).stdout.trim() !== base;
      s = step(s, { t: "landed", commit: fix.commit });
      try {
        await git(repo, "merge", ...(moved ? ["--no-ff", "-m", titleOf(t)] : ["--ff-only"]), fix.commit);
      } catch (e) {
        await git(repo, "merge", "--abort").catch(() => {});
        return flag(moved ? "the project moved on while it was made and it no longer merges cleanly" : `it could not be merged: ${(e as Error).message.split("\n")[0]}`, { ...s, phase: "returned" });
      }
      return { s, reason: "" };
    });
  } catch (e) {
    return flag(`the fix failed: ${(e as Error).message.split("\n")[0]}`, { ...s, phase: "returned" });
  } finally {
    await deleteBranch(repo, `${branchFor(t)}-fix`);
  }
}

/** The person's note goes back to the same agent, on this result's branch, as a new job; the result leaves the Inbox and a new one returns with its own proof. */
export async function sendBack(store: Store, repoFor: RepoFor, id: number, note: string): Promise<Outcome & { newId?: number }> {
  const t = store.task(id);
  if (!t || !itemFor(t)) return { ok: false, error: `task ${id} is not in the inbox` };
  if (!note.trim()) return { ok: false, error: "Say what to change: a send back needs a note." };
  const base = (await git(repoOf(repoFor, t), "rev-parse", t.branch!)).stdout.trim();
  const newId = store.sendBack(t, note.trim(), base);
  store.update(id, { verdict: "sent-back", decided_at: Date.now() });
  store.event(id, "sent-back", { to: newId });
  return { ok: true, newId };
}

/** The ready pile in one press. A flagged result is never in it. */
export async function approveReady(store: Store, repo: RepoFor, runId: number, fixer?: ConflictFixer, o: MergeOptions = {}): Promise<Outcome[]> {
  const out: Outcome[] = [];
  for (const i of inbox(store, runId).ready) out.push(await approve(store, repo, i.id, fixer, o));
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

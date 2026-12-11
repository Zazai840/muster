import type { AgentResult } from "./agents.ts";
import type { GateFact } from "./checks.ts";
import { buildFixPrompt, buildProofReviewPrompt, buildReviewPrompt, parseReview, type Level, type ReviewRead, type Role } from "./rigor.ts";
import { startReview, step, type ReviewState } from "./review.ts";
import type { Space, SpaceProvider } from "./space.ts";

export interface ReviewFact {
  state: "passed" | "needs-you" | "failed";
  /** The commit the review and proof cover. */
  commit: string;
  fixes: number;
  askYou: string[];
  reason?: string;
}

export interface CarefulInput {
  taskId: number;
  brief: string;
  level: Level;
  base: string;
  report: string;
  /** The repository's rules for the agent that plays `role`, when it does not read them itself. */
  rules(role: Role): string | undefined;
  space: Space;
  provider: SpaceProvider;
  /** The builder, in its own space. */
  build(prompt: string): Promise<AgentResult>;
  /** A reviewing role's agent, in the fresh space it is given. */
  review(role: Role, prompt: string, space: Space): Promise<AgentResult>;
  commit(message: string): Promise<boolean>;
  gate(): Promise<GateFact>;
}

/** The Junior builds; the Senior and the Principal review in fresh spaces, the Principal also judging the Senior's findings; auto-fix findings go back to the Junior, then one gate run is read by the Principal. */
export async function carefulReview(i: CarefulInput): Promise<{ review: ReviewFact; gate: GateFact }> {
  let s: ReviewState = startReview(await i.space.head());
  let from = i.base;
  let n = 0;
  const askYou: string[] = [];
  let findings: string[] = [];
  let reason: string | undefined;
  let report = i.report;

  /** Runs the reviewer on `commit` in a space made from it; a reviewer that changes a file voids its own verdict. */
  async function consult(role: Role, prompt: string, commit: string) {
    const rs = await i.provider.create(i.taskId, commit, `-review${++n}`);
    try {
      const r = await i.review(role, prompt, rs);
      return (await rs.changes(commit)).length ? null : r.summary;
    } finally {
      await rs.destroy().catch(() => {});
    }
  }

  /** Senior first; the Principal then reads the diff and the Senior's findings and may reject some. Either failing to give a verdict fails the review. */
  async function panel(commit: string, diff: string): Promise<ReviewRead> {
    const invalid: ReviewRead = { kind: "invalid", autoFix: [], askYou: [], rejects: [] };
    const sOut = await consult("senior", buildReviewPrompt(i.brief, "senior", diff, report, [], i.rules("senior")), commit);
    const sen = sOut === null ? invalid : parseReview(sOut);
    if (sen.kind === "invalid") return invalid;
    const items = [...sen.autoFix.map((t) => ({ t, auto: true })), ...sen.askYou.map((t) => ({ t, auto: false }))];
    const pOut = await consult("principal", buildReviewPrompt(i.brief, "principal", diff, report, items.map((x) => x.t), i.rules("principal")), commit);
    const pri = pOut === null ? invalid : parseReview(pOut);
    if (pri.kind === "invalid") return invalid;
    const kept = items.filter((_, n) => !pri.rejects.includes(n + 1));
    const autoFix = [...kept.filter((x) => x.auto).map((x) => x.t), ...pri.autoFix];
    const askYou = [...kept.filter((x) => !x.auto).map((x) => x.t), ...pri.askYou];
    return { kind: autoFix.length ? "auto-fix" : "pass", autoFix, askYou, rejects: pri.rejects };
  }

  while (s.phase === "reviewing" || s.phase === "fixing") {
    if (s.phase === "reviewing") {
      const read = await panel(s.head, await i.space.diff(from));
      if (read.kind === "invalid") reason = "a reviewer changed files or gave no usable verdict";
      askYou.push(...read.askYou);
      findings = read.autoFix;
      from = s.head;
      s = step(s, { t: "review", commit: s.head, kind: read.kind, ask: read.askYou.length });
      if (s.phase === "failed" && read.kind === "auto-fix") reason = `review still had findings after ${s.fixes} fixes`;
    } else {
      const fix = await i.build(buildFixPrompt(i.brief, i.level, findings, i.rules("junior")));
      report = fix.summary;
      const changed = await i.commit(`fix: address review findings (round ${s.fixes + 1})`);
      s = changed ? step(s, { t: "fixed", commit: await i.space.head() }) : step(s, { t: "nofix" });
      if (!changed) {
        reason = "the Junior changed nothing for the findings";
        askYou.push(`The Junior disputes the findings and changed nothing: ${fix.summary.trim().slice(-600) || "(no report)"}`);
      }
    }
  }

  // One run on the final commit, after the code review, however the review ended; a review that did not pass proves nothing.
  const gate = await i.gate();
  if (s.phase === "proving") {
    let result: "pass" | "fail" = "fail";
    let ask = 0;
    if (gate.state === "passed") {
      const out = await consult("principal", buildProofReviewPrompt(i.brief, gate, i.rules("principal")), s.head);
      const read = out === null ? null : parseReview(out);
      ask = read?.askYou.length ?? 0;
      askYou.push(...(read?.askYou ?? []));
      result = read?.kind === "pass" ? "pass" : "fail";
      if (ask) reason = "the proof read raised questions only you can settle";
      else if (result === "fail") reason = "the reviewer did not accept the gate run as proof";
    } else reason = gate.state === "failed" ? "the gate failed on the final commit" : "no gate is configured, so there is nothing to run as proof";
    s = step(s, { t: "proof", commit: s.head, result, ask });
  } else if (s.phase === "needs-you") reason ??= "the reviewer raised questions only you can settle";
  return { review: { state: s.phase as ReviewFact["state"], commit: s.head, fixes: s.fixes, askYou, reason }, gate };
}

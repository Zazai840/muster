import type { AgentResult } from "./agents.ts";
import type { GateFact } from "./checks.ts";
import { buildFixPrompt, buildProofReviewPrompt, buildReviewPrompt, parseReview, type Level } from "./rigor.ts";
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
  space: Space;
  provider: SpaceProvider;
  /** The builder, in its own space. */
  build(prompt: string): Promise<AgentResult>;
  /** The reviewer, in the fresh space it is given. */
  review(prompt: string, space: Space): Promise<AgentResult>;
  commit(message: string): Promise<boolean>;
  gate(): Promise<GateFact>;
}

/** Reviews the committed work in fresh spaces, sends auto-fix findings back to the builder, then reads one gate run. */
export async function carefulReview(i: CarefulInput): Promise<{ review: ReviewFact; gate: GateFact }> {
  let s: ReviewState = startReview(await i.space.head());
  let from = i.base;
  let n = 0;
  const askYou: string[] = [];
  let findings: string[] = [];
  let reason: string | undefined;

  /** Runs the reviewer on `commit` in a space made from it; a reviewer that changes a file voids its own verdict. */
  async function ask(prompt: string, commit: string) {
    const rs = await i.provider.create(i.taskId, commit, `-review${++n}`);
    try {
      const r = await i.review(prompt, rs);
      return (await rs.changes(commit)).length ? null : r.summary;
    } finally {
      await rs.destroy().catch(() => {});
    }
  }

  while (s.phase === "reviewing" || s.phase === "fixing") {
    if (s.phase === "reviewing") {
      const out = await ask(buildReviewPrompt(i.brief, await i.space.diff(from), i.report), s.head);
      const read = out === null ? { kind: "invalid" as const, autoFix: [], askYou: [] } : parseReview(out);
      if (read.kind === "invalid") reason = out === null ? "the reviewer changed files" : "the reviewer gave no usable verdict";
      askYou.push(...read.askYou);
      findings = read.autoFix;
      from = s.head;
      s = step(s, { t: "review", commit: s.head, kind: read.kind, ask: read.askYou.length });
      if (s.phase === "failed" && read.kind === "auto-fix") reason = `review still had findings after ${s.fixes} fixes`;
    } else {
      await i.build(buildFixPrompt(i.brief, i.level, findings));
      const changed = await i.commit(`fix: address review findings (round ${s.fixes + 1})`);
      s = changed ? step(s, { t: "fixed", commit: await i.space.head() }) : step(s, { t: "nofix" });
      if (!changed) reason = "the builder changed nothing for the findings";
    }
  }

  // One run on the final commit, after the code review, however the review ended; a review that did not pass proves nothing.
  const gate = await i.gate();
  if (s.phase === "proving") {
    let result: "pass" | "fail" | "no-gate" = "no-gate";
    if (gate.state === "failed") (result = "fail"), (reason = "the gate failed on the final commit");
    else if (gate.state === "passed") {
      const out = await ask(buildProofReviewPrompt(i.brief, gate), s.head);
      result = out !== null && parseReview(out).kind === "pass" ? "pass" : "fail";
      if (result === "fail") reason = "the reviewer did not accept the gate run as proof";
    } else reason = "no gate is configured, so there is nothing to run as proof";
    s = step(s, { t: "proof", commit: s.head, result });
  } else if (s.phase === "needs-you") reason ??= "the reviewer raised questions only you can settle";
  return { review: { state: s.phase as ReviewFact["state"], commit: s.head, fixes: s.fixes, askYou, reason }, gate };
}

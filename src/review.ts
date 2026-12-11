/** Phases of a Careful task's review. `passed` is the only one that may be shown as passed and waiting. */
export type Phase = "reviewing" | "fixing" | "proving" | "passed" | "needs-you" | "failed";

export interface ReviewState {
  phase: Phase;
  /** The commit a review or proof is about now. */
  head: string;
  /** The commit a passing review last covered; null before any. */
  reviewed: string | null;
  /** ask-you findings raised so far; the person must settle them before anything passes. */
  askOpen: number;
  fixes: number;
}

export type ReviewEvent =
  | { t: "review"; commit: string; kind: "pass" | "auto-fix" | "invalid"; ask: number }
  | { t: "fixed"; commit: string }
  | { t: "nofix" }
  | { t: "proof"; commit: string; result: "pass" | "fail"; ask: number };

export const MAX_FIXES = 3;

export const startReview = (head: string): ReviewState => ({ phase: "reviewing", head, reviewed: null, askOpen: 0, fixes: 0 });

/** Throws on a move the phase does not allow, so a driver bug cannot fake a pass. */
export function step(s: ReviewState, e: ReviewEvent): ReviewState {
  const bad = () => new Error(`review: ${e.t} not allowed in ${s.phase}`);
  switch (e.t) {
    case "review": {
      if (s.phase !== "reviewing" || e.commit !== s.head) throw bad();
      const askOpen = s.askOpen + e.ask;
      if (e.kind === "invalid") return { ...s, askOpen, phase: "failed" };
      if (e.kind === "auto-fix") return { ...s, askOpen, phase: s.fixes >= MAX_FIXES ? "failed" : "fixing" };
      return { ...s, askOpen, reviewed: s.head, phase: askOpen ? "needs-you" : "proving" };
    }
    case "fixed":
      if (s.phase !== "fixing" || e.commit === s.head) throw bad();
      return { ...s, head: e.commit, fixes: s.fixes + 1, phase: "reviewing" };
    case "nofix":
      if (s.phase !== "fixing") throw bad();
      return { ...s, phase: "needs-you" };
    case "proof":
      if (s.phase !== "proving" || e.commit !== s.head || s.reviewed !== s.head) throw bad();
      // A failed or missing proof, or a question raised while reading it, waits for the person; it is not a failure of the review.
      return { ...s, askOpen: s.askOpen + e.ask, phase: e.result === "pass" && !e.ask ? "passed" : "needs-you" };
  }
}

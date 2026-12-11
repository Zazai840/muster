/**
 * The rules of merging a result:
 *  1. Nothing merges unless the person approved that result.
 *  2. A merge that needed a conflict fix lands only under that same approval and only after a review agreed with that exact fix.
 *  3. A fix the review did not agree with, or could not make, merges nothing and returns the result to the person.
 */
export type Phase = "waiting" | "merging" | "fixing" | "reviewing" | "landing" | "merged" | "returned" | "sent-back";

export interface MergeState {
  phase: Phase;
  approved: boolean;
  /** The conflict fix under review or landing. */
  fix: string | null;
}

export type MergeEvent =
  | { t: "approve" }
  | { t: "send-back" }
  | { t: "clean" }
  | { t: "conflict" }
  | { t: "fixed"; commit: string }
  | { t: "nofix" }
  | { t: "review"; commit: string; agrees: boolean }
  | { t: "landed"; commit: string }
  | { t: "failed" };

export const waiting = (): MergeState => ({ phase: "waiting", approved: false, fix: null });

/** Throws on a move the phase does not allow, so a driver bug cannot merge anything. */
export function step(s: MergeState, e: MergeEvent): MergeState {
  const bad = () => new Error(`merge: ${e.t} not allowed in ${s.phase}`);
  switch (e.t) {
    case "approve":
      if (s.phase !== "waiting") throw bad();
      return { ...s, phase: "merging", approved: true };
    case "send-back":
      if (s.phase !== "waiting") throw bad();
      return { ...s, phase: "sent-back" };
    case "clean":
      if (s.phase !== "merging" || !s.approved) throw bad();
      return { ...s, phase: "merged" };
    case "conflict":
      if (s.phase !== "merging") throw bad();
      return { ...s, phase: "fixing" };
    case "fixed":
      if (s.phase !== "fixing") throw bad();
      return { ...s, phase: "reviewing", fix: e.commit };
    case "nofix":
    case "failed":
      if (s.phase !== "fixing" && s.phase !== "landing") throw bad();
      return { ...s, phase: "returned" };
    case "review":
      if (s.phase !== "reviewing" || e.commit !== s.fix) throw bad();
      return { ...s, phase: e.agrees ? "landing" : "returned" };
    case "landed":
      if (s.phase !== "landing" || !s.approved || e.commit !== s.fix) throw bad();
      return { ...s, phase: "merged" };
  }
}

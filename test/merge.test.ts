import { test } from "node:test";
import assert from "node:assert/strict";
import { step, waiting, type MergeEvent, type MergeState } from "../src/merge.ts";

// Intent: the captain's rule "Nothing should be merging by itself" and MUST-21 piece 2 - no merge without the person's approval, and a conflict fix merges
// only under that approval plus a passing review of that exact fix.
// Bounded check: every legal event order from a waiting result, with fix commits f0..f2, up to the end of each path. Illegal events must throw.
const FIXES = ["f0", "f1", "f2"];
const EVENTS: MergeEvent[] = [
  { t: "approve" }, { t: "send-back" }, { t: "clean" }, { t: "conflict" }, { t: "nofix" }, { t: "failed" },
  ...FIXES.flatMap((commit): MergeEvent[] => [{ t: "fixed", commit }, { t: "review", commit, agrees: true }, { t: "review", commit, agrees: false }, { t: "landed", commit }]),
];

/** From the trace alone: did the person approve, and, when a conflict fix landed, did a review agree with that same fix after it was made? */
function mergeIsLegal(trace: MergeEvent[]): boolean {
  if (!trace.some((e) => e.t === "approve")) return false;
  if (!trace.some((e) => e.t === "conflict")) return true;
  const landed = trace.find((e) => e.t === "landed");
  if (!landed || landed.t !== "landed") return false;
  const made = trace.findIndex((e) => e.t === "fixed" && e.commit === landed.commit);
  const agreed = trace.findIndex((e, i) => i > made && e.t === "review" && e.commit === landed.commit && e.agrees);
  return made >= 0 && agreed > made;
}

function walk(next: (s: MergeState, e: MergeEvent) => MergeState) {
  let paths = 0, merged = 0, fixMerged = 0, illegal = 0;
  const go = (s: MergeState, trace: MergeEvent[]) => {
    for (const e of EVENTS) {
      let n: MergeState;
      try {
        n = next(s, e);
      } catch {
        illegal++;
        continue;
      }
      const t = [...trace, e];
      paths++;
      if (n.phase === "merged") {
        merged++;
        if (t.some((x) => x.t === "conflict")) fixMerged++;
        assert.ok(mergeIsLegal(t), `merged without approval or an agreeing review: ${JSON.stringify(t)}`);
      } else if (!["returned", "sent-back"].includes(n.phase)) go(n, t);
    }
  };
  go(waiting(), []);
  return { paths, merged, fixMerged, illegal };
}

test("no order of events merges without approval, and a conflict fix merges only after a review agreed with that exact fix", () => {
  const r = walk(step);
  assert.ok(r.merged > 0 && r.fixMerged > 0 && r.illegal > r.paths, JSON.stringify(r));
});

test("the check fails against a version that lands a fix without waiting for its review, and one that merges before approval", () => {
  const skipsReview = (s: MergeState, e: MergeEvent): MergeState => (s.phase === "reviewing" && e.t === "landed" ? { ...s, phase: "merged" } : step(s, e));
  assert.throws(() => walk(skipsReview), /merged without approval or an agreeing review/);
  const noApproval = (s: MergeState, e: MergeEvent): MergeState => (s.phase === "waiting" && e.t === "clean" ? { ...s, phase: "merged" } : step(s, e));
  assert.throws(() => walk(noApproval), /merged without approval or an agreeing review/);
  const wrongFix = (s: MergeState, e: MergeEvent): MergeState => (s.phase === "landing" && e.t === "landed" ? { ...s, phase: "merged" } : step(s, e));
  assert.throws(() => walk(wrongFix), /merged without approval or an agreeing review/);
});

test("a review that disagrees returns the result, and a send back is possible only before approval", () => {
  let s = step(step(step(waiting(), { t: "approve" }), { t: "conflict" }), { t: "fixed", commit: "f0" });
  assert.equal(step(s, { t: "review", commit: "f0", agrees: false }).phase, "returned");
  assert.throws(() => step(s, { t: "review", commit: "f1", agrees: true }));
  s = step(waiting(), { t: "approve" });
  assert.throws(() => step(s, { t: "send-back" }));
});

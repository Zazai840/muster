import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_FIXES, startReview, step, type ReviewEvent, type ReviewState } from "../src/review.ts";
import { parseReview } from "../src/rigor.ts";

// Intent: MUST-11 muster-careful-review - "a Careful task never reaches passed-and-waiting without a passing review of its final commit".
// Bounded check: every legal event order from a first commit, with commits c0..c3, up to the end of each path. Illegal events must throw.
const COMMITS = ["c0", "c1", "c2", "c3"];
const EVENTS: ReviewEvent[] = [
  ...COMMITS.flatMap((commit) =>
    (["pass", "auto-fix", "invalid"] as const).flatMap((kind) => [0, 1].map((ask): ReviewEvent => ({ t: "review", commit, kind, ask }))),
  ),
  ...COMMITS.map((commit): ReviewEvent => ({ t: "fixed", commit })),
  { t: "nofix" },
  ...COMMITS.flatMap((commit) => (["pass", "fail"] as const).flatMap((result) => [0, 1].map((ask): ReviewEvent => ({ t: "proof", commit, result, ask })))),
];

/** From the event trace alone: did a passing review cover the final commit, with no question left and a passing proof after it? */
function coveredByTrace(trace: ReviewEvent[]): boolean {
  let head = "c0";
  let reviewedHead = false;
  let asks = 0;
  let proved = false;
  for (const e of trace) {
    if (e.t === "fixed") (head = e.commit), (reviewedHead = false), (proved = false);
    if (e.t === "review") asks += e.ask, (reviewedHead = e.kind === "pass" && e.commit === head);
    if (e.t === "proof") asks += e.ask, proved = e.result === "pass" && reviewedHead && e.commit === head;
  }
  return proved && asks === 0;
}

test("no order of events shows passed unless a passing review covers the final commit", () => {
  let paths = 0;
  let passedPaths = 0;
  let illegal = 0;
  const walk = (s: ReviewState, trace: ReviewEvent[]) => {
    for (const e of EVENTS) {
      let n: ReviewState;
      try {
        n = step(s, e);
      } catch {
        illegal++;
        continue;
      }
      const t = [...trace, e];
      paths++;
      if (n.phase === "passed") {
        passedPaths++;
        assert.ok(coveredByTrace(t), `passed without a covering review: ${JSON.stringify(t)}`);
      }
      if (n.phase !== "passed" && n.phase !== "failed" && n.phase !== "needs-you") walk(n, t);
    }
  };
  walk(startReview("c0"), []);
  assert.ok(passedPaths > 0 && illegal > paths, `explored ${paths} paths, ${passedPaths} passed`);
});

test("a fix is reviewed on its own commit: a review of the old commit is refused, and at most three fixes are allowed", () => {
  let s = startReview("c0");
  s = step(s, { t: "review", commit: "c0", kind: "auto-fix", ask: 0 });
  s = step(s, { t: "fixed", commit: "c1" });
  assert.throws(() => step(s, { t: "review", commit: "c0", kind: "pass", ask: 0 }));
  for (let i = 1; i <= MAX_FIXES; i++) {
    s = step(s, { t: "review", commit: `c${i}`, kind: "auto-fix", ask: 0 });
    if (i < MAX_FIXES) s = step(s, { t: "fixed", commit: `c${i + 1}` });
  }
  assert.equal(s.phase, "failed");
});

test("a review that passes with an ask-you finding waits for the person and never reaches proof", () => {
  const s = step(startReview("c0"), { t: "review", commit: "c0", kind: "pass", ask: 1 });
  assert.equal(s.phase, "needs-you");
  assert.throws(() => step(s, { t: "proof", commit: "c0", result: "pass", ask: 0 }));
});

test("a failed proof, or a question raised reading it, waits for the person instead of passing", () => {
  const proving = step(startReview("c0"), { t: "review", commit: "c0", kind: "pass", ask: 0 });
  assert.equal(step(proving, { t: "proof", commit: "c0", result: "fail", ask: 0 }).phase, "needs-you");
  assert.equal(step(proving, { t: "proof", commit: "c0", result: "pass", ask: 1 }).phase, "needs-you");
});

test("a reviewer's last message is read for its verdict and findings; no verdict is never a pass", () => {
  const out = "Looked at it.\nVerdict: changes\n- [auto-fix] src/a.ts: missing null check\n- [ask-you] keep the old name?";
  assert.deepEqual(parseReview(out), { kind: "auto-fix", autoFix: ["src/a.ts: missing null check"], askYou: ["keep the old name?"], rejects: [] });
  assert.equal(parseReview("**Verdict:** pass").kind, "pass");
  assert.equal(parseReview("Verdict: pass\n- [auto-fix] a: b").kind, "auto-fix");
  assert.equal(parseReview("looks fine to me").kind, "invalid");
  assert.equal(parseReview("Verdict: changes").kind, "invalid");
  assert.deepEqual(parseReview("Verdict: changes\n- [ask-you] which one?"), { kind: "pass", autoFix: [], askYou: ["which one?"], rejects: [] });
  assert.deepEqual(parseReview("Verdict: changes\n- [reject 2] not asked for").rejects, [2]);
});

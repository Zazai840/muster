import { test } from "node:test";
import assert from "node:assert/strict";
import { BAR, buildPrompt, isTestPath, parseGoalLine, parseReport, passRate } from "../src/rigor.ts";

// Intent: brief - "goal-line prefix, else --rigor, else Default".
test("a goal-line prefix sets the level and is stripped; no prefix takes the fallback", () => {
  assert.deepEqual(parseGoalLine("careful: Fix the login timeout", "quick"), { goal: "Fix the login timeout", level: "careful" });
  assert.deepEqual(parseGoalLine("QUICK : rename a flag", "default"), { goal: "rename a flag", level: "quick" });
  assert.deepEqual(parseGoalLine("careful about spacing in the footer", "default"), { goal: "careful about spacing in the footer", level: "default" });
  assert.deepEqual(parseGoalLine("fix: the build", "quick"), { goal: "fix: the build", level: "quick" });
});

// Intent: MUST-11 break_check answer - quick 70%, default 80%, careful 90%.
test("the held-out bar rises with the level", () => {
  assert.deepEqual(BAR, { quick: 0.7, default: 0.8, careful: 0.9 });
});

// Intent: brief - "the agent's parsed five-heading report and conventional commit title".
test("parseReport reads headings in three markups and finds the conventional title", () => {
  const full = "Title: fix(login): stop the timeout\n## Intent\nx\n**What changed**\ny\nVerified:\nz\n### Risk\nlow\n__Not done__\nnone";
  assert.deepEqual(parseReport(full), { state: "ok", title: "fix(login): stop the timeout", missing: [], sides: false });
  assert.deepEqual(parseReport("feat!: drop v1\n## Intent\nx\n## Verified\ny"), {
    state: "incomplete",
    title: "feat!: drop v1",
    missing: ["What changed", "Risk", "Not done"],
    sides: false,
  });
  assert.deepEqual(parseReport("I did it, all good."), { state: "no report", title: undefined, sides: false });
  assert.equal(parseReport("Title: update stuff\n## Intent\n").title, undefined);
});

test("isTestPath matches test directories and test file names only", () => {
  for (const p of ["test/a.js", "src/__tests__/a.ts", "a.test.ts", "pkg/x.spec.js", "pkg/x_test.go"]) assert.ok(isTestPath(p), p);
  for (const p of ["src/latest.ts", "contest/a.js", "README.md"]) assert.ok(!isTestPath(p), p);
});

test("passRate reads node's summary lines and returns null when there are none", () => {
  assert.equal(passRate("ℹ tests 4\nℹ pass 3\nℹ fail 1\nℹ cancelled 0"), 0.75);
  assert.equal(passRate("# pass 1\n# fail 1\n# cancelled 2"), 0.25);
  assert.equal(passRate("ok"), null);
  assert.equal(passRate("ℹ pass 0\nℹ fail 0"), null);
});

// Intent: brief - each level gets its own process text; the held-out note only where tests are held out.
test("the prompt starts with the brief and carries only its level's text", () => {
  const p = buildPrompt({ brief: "do X", level: "careful", heldOut: true });
  assert.ok(p.startsWith("do X"));
  assert.match(p, /Level: Careful/);
  assert.doesNotMatch(p, /Level: Quick|Level: Default/);
  assert.match(p, /90% must/);
  assert.match(p, /report is required/);
  assert.match(buildPrompt({ brief: "do X", level: "quick", heldOut: false }), /report is welcome/);
  assert.doesNotMatch(buildPrompt({ brief: "do X", level: "quick", heldOut: false }), /held-out|cannot see them/);
});

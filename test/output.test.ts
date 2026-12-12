import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, type Kind, type Status, type Task } from "../src/db.ts";
import { OUTPUT_BRIEF, outputFor, pageFor, splitOutput } from "../src/output.ts";
import { DEFAULT_SETTINGS, snapshot } from "../src/serve.ts";
import { buildPrompt } from "../src/rigor.ts";

const FACTS = JSON.stringify({ gate: { state: "passed", tail: "# pass 3\n# fail 0" }, tests: { added: [], edited: [], deleted: [] }, heldOut: { state: "not run", reason: "no testCommand in muster.json" }, report: { state: "ok", title: "feat: add a limiter" } });

const task = (over: Partial<Task>): Task => ({
  id: 1, run_id: 1, goal: "add a limiter", level: "default", facts: null, status: "pending", branch: null, attempt: 1, cost_usd: null, input_tokens: null, output_tokens: null,
  result: null, error: null, agent_pid: null, agent_started: null, kill_requested: 0, project: "web", base: null, route: null, space: null, verdict: null, decided_at: null,
  session: null, parent: null, merging: null, started_at: 1, finished_at: null, kind: "change", output: null, seen: 0, ...over,
});

// Intent: the goal - "a bounded check covers every job end state yielding exactly one output".
test("every way a job can end has one output with a page; a job still going has none", () => {
  const statuses: Status[] = ["pending", "running", "done", "needs-you", "failed", "killed"];
  const kinds: Kind[] = ["answer", "change"];
  const verdicts: Task["verdict"][] = [null, "merged", "dropped", "sent-back"];
  let ended = 0, going = 0;
  for (const status of statuses)
    for (const kind of kinds)
      for (const project of [null, "web"])
        for (const finished_at of [null, 5])
          for (const output of [null, "", "   ", "<svg></svg>"])
            for (const branch of [null, "muster/r1-t1"])
              for (const verdict of verdicts)
                for (const facts of [null, FACTS])
                  for (const result of [null, "It reads the project and draws it."])
                    for (const error of [null, "boom"]) {
                      const t = task({ status, kind, project, finished_at, output, branch, verdict, facts, result, error });
                      const label = JSON.stringify({ status, kind, project, finished_at, output, branch, verdict, facts: !!facts, result: !!result, error });
                      // Typed from the rule, not from the code: a job has ended when it is done, failed or stopped, or an agent flagged it after working.
                      const over = status === "done" || status === "failed" || status === "killed" || (status === "needs-you" && finished_at !== null);
                      const o = outputFor(t), page = pageFor(t);
                      if (!over) {
                        assert.deepEqual([o, page], [null, null], label);
                        going++;
                        continue;
                      }
                      ended++;
                      assert.equal(o?.id, 1, label);
                      assert.ok(page && page.trim().length > 0, label);
                      // The agent's own page wins when it sent one that holds something.
                      assert.equal(page === "<svg></svg>", output === "<svg></svg>", label);
                    }
  assert.equal(ended + going, 6 * 2 * 2 * 2 * 4 * 2 * 4 * 2 * 2 * 2);
  assert.ok(ended > 0 && going > 0);
});

// Intent: the goal - the list shows one output per ended job: a sent-back result and its redo each have theirs.
test("the snapshot lists each ended job once, newest first", () => {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  const run = store.createRoutedRun("fake", 2, "", ["a", "b", "c", "d"].map((goal) => ({ goal, level: "default", project: "web", base: null, route: { how: "assigned", why: "t" } })));
  const [a, b, c, d] = store.tasks(run).map((t) => t.id);
  store.update(a, { status: "done", finished_at: 10, verdict: "sent-back" });
  store.update(b, { status: "failed", finished_at: 30, error: "boom" });
  store.update(c, { status: "killed", finished_at: 20 });
  store.update(d, { status: "running" });
  const { outputs } = snapshot(store, DEFAULT_SETTINGS);
  assert.deepEqual(outputs.map((o) => [o.id, o.state]), [[b, "failed"], [c, "stopped"], [a, "done"]]);
  store.close();
});

// Intent: the goal - an agent's page travels in one block, and the words around it stay as they were.
test("splitOutput takes the page out of a message and refuses an oversized one", () => {
  const m = "<muster-output>\n<svg></svg>\n</muster-output>\nTitle: feat: x\n## Intent\nwhy";
  assert.deepEqual(splitOutput(m), { text: "Title: feat: x\n## Intent\nwhy", page: "<svg></svg>" });
  assert.deepEqual(splitOutput("just words"), { text: "just words", page: null });
  assert.equal(splitOutput(`<muster-output>${"x".repeat(200_001)}</muster-output>`).page, null);
  assert.equal(splitOutput("<muster-output>  </muster-output>").page, null);
});

// Intent: the goal - every agent prompt that builds ends with the output brief, before the report.
test("a build prompt carries the output brief", () => {
  assert.ok(buildPrompt({ brief: "add a limiter", level: "default", heldOut: false }).includes(OUTPUT_BRIEF));
});

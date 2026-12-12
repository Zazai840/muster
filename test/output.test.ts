import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, type Kind, type Status, type Task } from "../src/db.ts";
import { fakeAgent, type Agent } from "../src/agents.ts";
import { killTask, runFleet } from "../src/fleet.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { fixtureRepo } from "./helpers.ts";
import { OUTPUT_BRIEF, outputFor, pageFor, splitOutput, type EndState } from "../src/output.ts";
import { DEFAULT_SETTINGS, snapshot } from "../src/serve.ts";
import { buildPrompt } from "../src/rigor.ts";

const FACTS = JSON.stringify({ gate: { state: "passed", tail: "# pass 3\n# fail 0" }, tests: { added: [], edited: [], deleted: [] }, heldOut: { state: "not run", reason: "no testCommand in muster.json" }, report: { state: "ok", title: "feat: add a limiter" } });

const task = (over: Partial<Task>): Task => ({
  id: 1, run_id: 1, goal: "add a limiter", level: "default", facts: null, status: "pending", branch: null, attempt: 1, cost_usd: null, input_tokens: null, output_tokens: null,
  result: null, error: null, agent_pid: null, agent_started: null, kill_requested: 0, project: "web", base: null, route: null, space: null, verdict: null, decided_at: null,
  session: null, parent: null, merging: null, started_at: 1, finished_at: null, kind: "change", output: null, seen: 0, ...over,
});

// Intent: the goal - "a bounded check covers every job end state yielding exactly one output".
test("every way a job can end has one output with a page that draws something; a job still going has none", () => {
  const statuses: Status[] = ["pending", "running", "done", "needs-you", "failed", "killed"];
  const kinds: Kind[] = ["answer", "change", "propose"];
  const verdicts: Task["verdict"][] = [null, "merged", "dropped", "sent-back"];
  // Pages an agent might send: empty, blank, a wrapper that draws nothing, and two that draw.
  const drawn = ["<svg><rect width='4' height='4'/></svg>", "<p>words</p>"];
  const pages = [null, "", "   ", "<svg></svg>", "<div><svg viewBox='0 0 4 4'></svg></div>", ...drawn];
  let ended = 0, going = 0;
  for (const status of statuses)
    for (const kind of kinds)
      for (const finished_at of [null, 5])
        for (const output of pages)
          for (const verdict of verdicts)
            for (const facts of [null, FACTS])
              for (const result of [null, "It reads the project and draws it."])
                for (const error of [null, "boom"]) {
                  const t = task({ status, kind, finished_at, output, verdict, facts, result, error });
                  const label = JSON.stringify({ status, kind, finished_at, output, verdict, facts: !!facts, result: !!result, error });
                  // Typed from the rule: a job has ended when it is done, failed or stopped, or an agent flagged it after working.
                  const over = status === "done" || status === "failed" || status === "killed" || (status === "needs-you" && finished_at !== null);
                  const o = outputFor(t), page = pageFor(t);
                  if (!over) {
                    assert.deepEqual([o, page], [null, null], label);
                    going++;
                    continue;
                  }
                  ended++;
                  assert.equal(o?.id, 1, label);
                  // What a person sees: the agent's page when it holds a shape or words, else Muster's page, which always has a title and a track.
                  if (output !== null && drawn.includes(output)) assert.equal(page, output, label);
                  else assert.ok(page!.startsWith("<h1>") && page!.includes("<svg"), label);
                  // A failure or a stop is said by Muster above the page, whatever the page looks like.
                  assert.equal(o!.note !== null, status !== "done", label);
                }
  assert.equal(ended + going, 6 * 3 * 2 * 7 * 4 * 2 * 2 * 2);
  assert.ok(ended > 0 && going > 0);
});

// Intent: finding page-can-omit-answer - no paragraph of the words is dropped by the fallback page.
test("the fallback page keeps every paragraph of a long answer", () => {
  const paras = Array.from({ length: 9 }, (_, i) => `Paragraph ${i + 1} ${"word ".repeat(120)}`.trim());
  const page = pageFor(task({ status: "done", kind: "answer", finished_at: 5, result: paras.join("\n\n") }))!;
  for (const p of paras) assert.ok(page.includes(p), p.slice(0, 12));
});

// Intent: finding page-can-omit-answer - a block that draws nothing, or is too big, leaves its words in the message instead of losing them.
test("a block that draws nothing keeps its words in the text", () => {
  assert.deepEqual(splitOutput("<muster-output><svg></svg></muster-output>\nAnswer: 4"), { text: "Answer: 4", page: null });
  assert.deepEqual(splitOutput("<muster-output><div><p>It is <b>four</b> &amp; five.</p></div></muster-output>").page, "<div><p>It is <b>four</b> &amp; five.</p></div>");
  const big = splitOutput(`<muster-output><p>${"word ".repeat(50_000)}</p></muster-output>`);
  assert.equal(big.page, null);
  assert.ok(big.text.startsWith("word word") && big.text.length > 200_000 - 1000, "an oversized page-only answer keeps its words");
});

// Intent: the goal - every end state of a real job, reached through the fleet, yields exactly one output that draws something.
test("jobs that really end each way through the fleet have exactly one output with a page", async () => {
  const fx = fixtureRepo([], { ".gitignore": "*.log\n" });
  const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
  const base = await currentCommit(fx.dir);
  const cases: [string, Kind, "default" | "careful", EndState, RegExp?][] = [
    ["add a limiter", "change", "default", "done"],
    ["add FAIL thing", "change", "default", "failed", /fake agent asked to fail/],
    ["show how it reads", "answer", "default", "done"],
    ["show PAGEONLY", "answer", "default", "done"],
    ["show NOANSWER", "answer", "default", "done"],
    ["show CHANGES", "answer", "default", "failed", /read-only space/],
    ["show SNEAK", "answer", "default", "failed", /read-only space/],
    ["show SNEAKLOG", "answer", "default", "failed", /read-only space/],
    ["propose a limiter screen", "propose", "default", "done"],
    ["add a careful thing", "change", "careful", "needs-you", /Flagged/],
    ["stop me", "change", "default", "stopped", /You stopped/],
  ];
  const run = store.createRoutedRun("fake", 3, base, cases.map(([goal, kind, level]) => ({ goal, kind, level, project: "web", base, route: { how: "assigned" as const, why: "t" } })));
  const ids = store.tasks(run).map((t) => t.id);
  assert.match(killTask(store, ids[10]), /killed/);
  await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: fakeAgent, projects: { web: { repo: fx.dir, spaces: 3, warm: false } } });
  const { outputs } = snapshot(store, DEFAULT_SETTINGS);
  assert.equal(outputs.length, cases.length, "one output per job");
  assert.equal(new Set(outputs.map((o) => o.id)).size, cases.length);
  cases.forEach(([goal, kind, , state, note], i) => {
    const o = outputs.find((x) => x.id === ids[i])!;
    assert.deepEqual([o.kind, o.state], [kind, state], goal);
    if (note) assert.match(o.note!, note, goal);
    const page = pageFor(store.task(ids[i])!)!;
    assert.ok(/<h1>|<svg/.test(page) && /\w{3}/.test(page.replace(/<[^>]*>/g, "")), goal);
  });
  const page = (i: number) => pageFor(store.task(ids[i])!)!;
  assert.match(page(2), /How it reads/, "the agent's own page");
  assert.match(page(3), /How it reads/, "a page with no words outside it");
  assert.match(page(5), /read-only space/, "a failed answer says why in its page");
  // Nothing an answer did reaches the project, and no answer leaves a branch.
  assert.equal(readFileSync(join(fx.dir, "README.md"), "utf8"), "fixture\n");
  assert.deepEqual(fx.branches().filter((b) => [2, 3, 4, 5, 6, 7].some((i) => b.includes(`-t${ids[i]}`))), []);
  assert.equal(store.proposals().length, 1);
  assert.equal(store.task(ids[8])!.result, "Options are ready on Proposals.");
  store.close();
});

// Intent: finding careful-output-stale - a Careful job shows the page of its last repair, never the superseded first one, and Muster's own note says it still needs the person.
for (const [name, fixPage, expected] of [["the repair's page", "<h1>Second</h1><p>repaired</p>", /Second/], ["no stale page when the repair sent none", "", /<h1>feat: add a thing<\/h1>/]] as const)
  test(`a Careful job's output follows its repairs: ${name}`, async () => {
    const fx = fixtureRepo([]);
    const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
    const base = await currentCommit(fx.dir);
    let builds = 0;
    const report = "Title: feat: add a thing\n## Intent\nwhy\n## What changed\nit\n## Verified\nran\n## Risk\nlow\n## Not done\nnothing";
    const agent: Agent = async (c) => {
      const usage = { costUsd: 0, inputTokens: 1, outputTokens: 1 };
      if (c.role === "review") return { summary: builds > 1 ? "Verdict: pass" : "Verdict: changes\n- [auto-fix] tidy it", ...usage };
      if (c.role !== "code") return fakeAgent(c);
      builds++;
      writeFileSync(join(c.cwd, `f${builds}.txt`), "x\n");
      return { summary: builds === 1 ? `<muster-output><h1>First</h1><p>before repair</p></muster-output>\n${report}` : `${fixPage ? `<muster-output>${fixPage}</muster-output>\n` : ""}${report}`, ...usage };
    };
    const run = store.createRoutedRun("fake", 1, base, [{ goal: "add a thing", kind: "change", level: "careful", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
    await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } } });
    const t = store.tasks(run)[0];
    assert.ok(builds >= 2, "the review sent a repair back");
    assert.match(pageFor(store.task(t.id)!)!, expected);
    assert.doesNotMatch(pageFor(store.task(t.id)!)!, /First/);
    assert.equal(outputFor(t)!.state, "needs-you");
    assert.match(outputFor(t)!.note!, /Flagged/);
    store.close();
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
  assert.deepEqual(splitOutput(m.replace("<svg></svg>", "<svg><path d='M0 0h4'/></svg>")), { text: "Title: feat: x\n## Intent\nwhy", page: "<svg><path d='M0 0h4'/></svg>" });
  assert.deepEqual(splitOutput("just words"), { text: "just words", page: null });
  assert.equal(splitOutput(`<muster-output>${"x".repeat(200_001)}</muster-output>`).page, null);
  assert.equal(splitOutput("<muster-output>  </muster-output>").page, null);
  assert.equal(splitOutput("<muster-output><svg></svg></muster-output>").page, null);
});

// Intent: the goal - every agent prompt that builds ends with the output brief, before the report.
test("a build prompt carries the output brief", () => {
  assert.ok(buildPrompt({ brief: "add a limiter", level: "default", heldOut: false }).includes(OUTPUT_BRIEF));
});

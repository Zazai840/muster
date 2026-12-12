import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, lstatSync, mkdirSync, symlinkSync, rmSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, type Kind, type Status, type Task } from "../src/db.ts";
import { execFile } from "node:child_process";
import { answerProfile, answerRefusal, verifyAnswerBoundary, claudeAgent, codexAgent, fakeAgent, type Agent } from "../src/agents.ts";
import { killTask, runFleet } from "../src/fleet.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { ownCodexHome, answerHomeIn, fixtureRepo } from "./helpers.ts";
import { OUTPUT_BRIEF, outputFor, pageAndWords, readableOf, pageFor, splitOutput, type EndState } from "../src/output.ts";
import { drawing, drawsSomething, drawsSurely, plainText } from "../src/page.ts";
import { inbox, section, sendBack } from "../src/inbox.ts";
import { DEFAULT_SETTINGS, snapshot } from "../src/serve.ts";
import { buildPrompt, parseReport } from "../src/rigor.ts";

const answerHome = ownCodexHome();

const FACTS = JSON.stringify({ gate: { state: "passed", tail: "# pass 3\n# fail 0" }, tests: { added: [], edited: [], deleted: [] }, heldOut: { state: "not run", reason: "no testCommand in muster.json" }, report: { state: "ok", title: "feat: add a limiter", sides: true } });

const task = (over: Partial<Task>): Task => ({
  id: 1, run_id: 1, goal: "add a limiter", level: "default", facts: null, status: "pending", branch: null, attempt: 1, cost_usd: null, input_tokens: null, output_tokens: null,
  result: null, error: null, agent_pid: null, agent_started: null, kill_requested: 0, project: "web", base: null, route: null, space: null, verdict: null, decided_at: null,
  session: null, parent: null, merging: null, started_at: 1, finished_at: null, kind: "change", output: null, seen: 0, proposal: null, origin: null, ...over,
});

const BAD_GATE = JSON.stringify({ ...JSON.parse(FACTS), gate: { state: "failed", tail: "# fail 2" } });
const BAD_HELD = JSON.stringify({ ...JSON.parse(FACTS), heldOut: { state: "failed", rate: 0.5, bar: 0.9, rounds: 3 } });
const NO_REPORT = JSON.stringify({ ...JSON.parse(FACTS), report: { state: "incomplete", title: "feat: x", missing: ["Risk"] } });
const RETURNED = JSON.stringify({ ...JSON.parse(FACTS), returned: "the merge went nowhere" });

// Intent: the goal - "a bounded check covers every job end state yielding exactly one output". Each situation lists the state a person must see, typed here, not derived from the code.
test("every situation a job can end in has one output with a page that draws something, in the state a person must see", () => {
  const situations: [string, Partial<Task>, EndState | null][] = [
    ["still waiting for a project", { status: "pending" }, null],
    ["agent working", { status: "running" }, null],
    ["flagged by an agent but not yet finished", { status: "needs-you", finished_at: null }, null],
    ["an answer, done", { status: "done", kind: "answer", finished_at: 5 }, "done"],
    ["a proposal, done", { status: "done", kind: "propose", finished_at: 5 }, "done"],
    ["a change with proof", { status: "done", finished_at: 5, facts: FACTS }, "done"],
    ["a change whose checks fail", { status: "done", finished_at: 5, facts: BAD_GATE }, "needs-you"],
    ["a change whose held-out tests fall short", { status: "done", finished_at: 5, facts: BAD_HELD }, "needs-you"],
    ["a change with an incomplete report", { status: "done", finished_at: 5, facts: NO_REPORT }, "needs-you"],
    ["a change whose merge went nowhere", { status: "done", finished_at: 5, facts: RETURNED }, "needs-you"],
    ["flagged by an agent after working", { status: "needs-you", finished_at: 5, facts: FACTS }, "needs-you"],
    ["failed", { status: "failed", finished_at: 5, error: "boom" }, "failed"],
    ["stopped", { status: "killed", finished_at: 5 }, "stopped"],
  ];
  // Pages an agent might send: nothing, blanks, wrappers that draw nothing (also words only inside what the window removes), and two that draw.
  const drawn = ["<svg><rect width='4' height='4'/></svg>", "<p>words</p>"];
  const pages = [null, "", "   ", "<svg></svg>", "<div><svg viewBox='0 0 4 4'></svg></div>", "<template><p>hidden words</p></template>", "<a href='http://x'></a>", ...drawn];
  let n = 0;
  for (const [name, over, expected] of situations)
    for (const kind of ["answer", "change", "propose"] as Kind[])
      for (const output of pages)
        for (const result of [null, "It reads the project and draws it."])
          for (const verdict of [null, "merged", "dropped", "sent-back"] as Task["verdict"][]) {
            // A flag shown from facts only means something for a change; an answer or a proposal carries none.
            const t = task({ kind, output, result, verdict, ...over, ...(over.kind && { kind: over.kind }) });
            const label = `${name} / ${kind} / ${JSON.stringify(output)} / ${result ? "words" : "no words"} / ${verdict}`;
            const o = outputFor(t), page = pageFor(t);
            n++;
            if (expected === null) { assert.deepEqual([o, page], [null, null], label); continue; }
            // A flag means something only for a change; and once the person has decided a finished result it leaves the Inbox, so it no longer needs them.
            const finished = over.status === "done" || over.status === "needs-you";
            const decided = verdict !== null && finished;
            const flagged = expected === "needs-you" && (t.kind === "change" || over.status === "needs-you");
            const want: EndState = flagged && !decided ? "needs-you" : expected === "needs-you" ? "done" : expected;
            assert.equal(o?.id, 1, label);
            assert.equal(o!.state, want, label);
            // The agent's page when it holds a shape or words; otherwise Muster's, which always has a title and a track.
            if (output !== null && drawn.includes(output)) assert.equal(page, output, label);
            else assert.ok(page!.startsWith("<h1>") && page!.includes("<svg"), label);
            // Muster's own word on how the job ended is there for everything but a plain success.
            assert.equal(o!.note !== null, want !== "done" || decided, label);
            if (decided) assert.match(o!.note!, { merged: /Merged/, dropped: /dropped/, "sent-back": /sent this back/ }[verdict], label);
          }
  assert.ok(n > 1000);
});

// Intent: finding page-can-omit-answer - an answer with no words and no page is not called answered, and a wild numeric entity cannot crash the page.
test("an answer that delivered nothing says so, and odd entities read safely", () => {
  const page = pageFor(task({ status: "done", kind: "answer", finished_at: 5, result: "", output: null }))!;
  assert.match(page, /No answer/);
  assert.doesNotMatch(page, /Answered/);
  assert.match(page, /without giving an answer/);
  assert.doesNotThrow(() => splitOutput("<muster-output><p>a &#99999999999; b &#xD800; &#65;</p></muster-output>"));
  assert.equal(splitOutput("<muster-output><p>a &#99999999999; &#65;</p></muster-output>").page, "<p>a &#99999999999; &#65;</p>");
  // Words only inside what the window removes are not a page: the answer's own words stay in the text.
  assert.deepEqual(splitOutput("<muster-output><template><p>hidden</p></template></muster-output>\nAnswer: 4"), { text: "Answer: 4", page: null });
});

// Intent: finding output-flag-disagrees-with-inbox - a done Change the Inbox flags shows as needing the person, with the Inbox's own reason.
test("a flagged Change shows the Inbox's reason on its output", () => {
  const o = outputFor(task({ status: "done", finished_at: 5, facts: BAD_GATE }))!;
  assert.deepEqual([o.state, o.note], ["needs-you", "Flagged: the checks fail."]);
  assert.match(pageFor(task({ status: "done", finished_at: 5, facts: BAD_GATE }))!, /Needs you/);
});

// Intent: finding change-output-lacks-before-after - the fallback page shows the change's Before and After, with the check results apart; a report that gave no Before says so.
test("a Change's fallback page shows Before and After and keeps the checks apart", () => {
  const result = "Title: feat: x\n## Intent\nPeople asked.\n## What changed\nAdds f.\n## Before\nNothing.\n## Verified\nRan the gate.\n## Risk\nlow\n## Not done\nnothing";
  const page = pageFor(task({ status: "done", finished_at: 5, facts: FACTS, result }))!;
  for (const [head, said] of [["Why", "People asked."], ["What changed", "Adds f."], ["Before", "Nothing."], ["After", "The report did not say how it is now."], ["Checks", "Ran the gate."]]) assert.match(page, new RegExp(`<h2>${head}</h2><p>${said.replace(".", "\\.")}</p>`));
  const none = pageFor(task({ status: "done", finished_at: 5, facts: FACTS, result: result.replace("## Before\nNothing.\n", "") }))!;
  assert.match(none, /<h2>Before<\/h2><p>The report did not say how it was before\./);
  const withAfter = pageFor(task({ status: "done", finished_at: 5, facts: FACTS, result: result.replace("## Verified", "## After\nIt limits.\n## Verified") }))!;
  assert.match(withAfter, /<h2>After<\/h2><p>It limits\.<\/p><h2>Checks<\/h2><p>Ran the gate\./);
  // A report saved before Before and After were asked for keeps its Verified under After and names no missing Before.
  const legacy = pageFor(task({ status: "done", finished_at: 5, facts: FACTS.replace(',"sides":true', ""), result: result.replace("## Before\nNothing.\n", "") }))!;
  assert.match(legacy, /<h2>After<\/h2><p>Ran the gate\.<\/p>/);
  assert.doesNotMatch(legacy, /<h2>Before<\/h2>|<h2>Checks<\/h2>/);
});

// Intent: finding output-exposes-merge-diagnostics - a returned merge's own words never reach Outputs.
test("a returned merge shows a host-written note, never its raw reason", () => {
  const facts = JSON.stringify({ ...JSON.parse(FACTS), returned: "<<<<<<< HEAD in src/secret/file.ts could not be merged" });
  const o = outputFor(task({ status: "done", finished_at: 5, facts }))!;
  assert.equal(o.note, "Flagged: this change did not merge and needs your attention.");
  assert.doesNotMatch(JSON.stringify([o, pageFor(task({ status: "done", finished_at: 5, facts }))]), /<<<<<<<|secret/);
});

// Intent: finding change-output-lacks-before-after - the report asks for Before and After apart, and an explicit After is never read as part of Before.
test("a report's Before and After are read apart", () => {
  const r = "## Intent\nwhy\n## What changed\nit\n## Before\nslow\n## After\nfast\n## Verified\nran";
  assert.deepEqual([section(r, "Before"), section(r, "After"), section(r, "What changed")], ["slow", "fast", "it"]);
  assert.match(buildPrompt({ brief: "b", level: "default", heldOut: false }), /## Before\n## After\n## Verified/);
});

// Intent: finding change-output-lacks-before-after - the Inbox shows the report's real Before and After apart from its checks; a report saved before they were asked for keeps Verified under After, and a new report that omits After says so instead of showing the checks as After.
const withSides = (sides: boolean | undefined) => JSON.stringify({ ...JSON.parse(FACTS), report: { state: "ok", title: "feat: add a limiter", ...(sides === undefined ? {} : { sides }) } });
for (const [name, sides, report, want, not] of [
  ["new with both", true, "## Intent\nwhy\n## What changed\nit\n## Before\nslow\n## After\nfast\n## Verified\nran 5", ["## Before\nslow", "## After\nfast", "## Checks\nran 5"], "## After\nran 5"],
  ["new without After", true, "## Intent\nwhy\n## What changed\nit\n## Before\nslow\n## Verified\nran 5", ["## Before\nslow", "## After\nThe report did not say how it is now.", "## Checks\nran 5"], "## After\nran 5"],
  ["new without either", false, "## Intent\nwhy\n## What changed\nit\n## Verified\nran 5", ["## After\nThe report did not say how it is now.", "## Checks\nran 5"], "## After\nran 5"],
  ["saved legacy", undefined, "## Intent\nwhy\n## What changed\nit\n## Before\nslow\n## Verified\nran 5", ["## Before\nslow", "## After\nran 5"], "## Checks"],
] as const)
  test(`the Inbox reads Before and After from a ${name} report`, () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
    const run = store.createRoutedRun("fake", 1, "", [{ goal: "add a limiter", kind: "change", level: "default", project: "web", base: null, route: { how: "assigned" as const, why: "t" } }]);
    const id = store.tasks(run)[0].id;
    store.update(id, { status: "done", finished_at: 5, branch: "muster/x", facts: withSides(sides), result: `Title: feat: add a limiter\n${report}` });
    const body = inbox(store, run).ready[0].body;
    for (const w of want) assert.ok(body.includes(w), w);
    assert.ok(!body.includes(not), `${not} found`);
    store.close();
  });

// Intent: finding change-output-lacks-before-after - parsing a report records whether it gave a Before or After, so a new omission is told apart from an older report.
test("a parsed report records whether it has Before or After", () => {
  assert.equal(parseReport("## Intent\n## What changed\n## Before\n## Verified\n## Risk\n## Not done").sides, true);
  assert.equal(parseReport("## Intent\n## What changed\n## Verified\n## Risk\n## Not done").sides, false);
});

// Intent: finding output-fallback-cutoff-mismatch - a near-limit answer on Muster's own page is carried whole, including its last words, beside the title and figure description.
test("the fallback carries the tail of an answer near the display limit", () => {
  const tail = "TAILMARKER";
  const result = `${"word ".repeat(9_990)}${tail}`;
  const out = pageAndWords(task({ kind: "answer", status: "done", finished_at: 5, result, output: null }))!;
  assert.ok(out.html.includes(tail), "the page shows the tail");
  assert.ok(out.carried.includes(tail), "a follow-up carries the tail");
});

// Intent: finding output-fallback-cutoff-mismatch - sections are read from the whole report before the display budget, so a long Why or report never hides Before and After, and the carried copy is the displayed text.
test("a long Change report keeps Before and After and the carried copy matches the page", () => {
  // Marks typed at known depths, so a cut that keeps only a short head of a long section loses them.
  const long = `${"word ".repeat(4_000)}MIDMARK ${"word ".repeat(26_000)}ENDMARK`;
  const report = (why: string) => `Title: feat: x\n## Intent\n${why}\n## What changed\n${long}\n## Before\nBEFOREMARK\n## After\nAFTERMARK\n## Verified\nCHECKSMARK\n## Risk\nlow\n## Not done\nnothing`;
  const goal = `${"goal ".repeat(2_000)}WHYMARK ${"goal ".repeat(38_000)}GOALTAIL`;
  for (const t of [task({ status: "done", finished_at: 5, facts: FACTS, result: report("People asked.") }), task({ status: "done", finished_at: 5, facts: FACTS, goal, result: report("").replace("## Intent\n\n", "") })]) {
    const out = pageAndWords(t)!;
    const marks = ["BEFOREMARK", "AFTERMARK", "CHECKSMARK", "MIDMARK", ...(t.goal === goal ? ["WHYMARK"] : [])];
    for (const m of marks) { assert.ok(out.html.includes(m), `the page shows ${m}`); assert.ok(out.carried.includes(m), `a follow-up carries ${m}`); }
    // Each short section sits under its own heading, in the order a person reads them, with the long ones before them not swallowing them.
    const at = (h: string) => out.html.indexOf(`<h2>${h}</h2>`);
    assert.ok(at("Why") < at("What changed") && at("What changed") < at("Before") && at("Before") < at("After") && at("After") < at("Checks"), "sections in order");
    assert.ok(out.html.slice(at("Before"), at("After")).includes("BEFOREMARK") && out.html.slice(at("After"), at("Checks")).includes("AFTERMARK"), "each mark under its own heading");
    assert.ok(out.carried.length <= 50_000 + 2_000, `carried ${out.carried.length}`);
    assert.equal(out.carried, plainText(out.html).slice(0, 52_000), "what is carried is what the page shows");
  }
});

// Intent: finding page-can-omit-answer - a report with neither After nor What changed says so in the fallback instead of leaving After out.
test("the fallback page says when the report gave no After", () => {
  const page = pageFor(task({ status: "done", finished_at: 5, facts: FACTS, result: "Title: feat: x\n## Intent\nwhy" }))!;
  assert.match(page, /The report did not say how it is now\./);
});

// Intent: finding page-can-omit-answer - a drawing's words are the agent's own, every word its page carries, or a plain statement that none was supplied.
test("a drawing's readable words are the agent's own or say none were sent", () => {
  const svg = "<svg viewBox='0 0 9 9'><rect class='a'/></svg>";
  assert.equal(drawsSomething(svg), false, "a class with no stylesheet to size it is a known blank");
  assert.equal(drawsSomething(`<style>.a{width:9px;height:9px}</style>${svg}`), true, "geometry may come from the page's stylesheet");
  assert.equal(drawsSomething(`<style>#other{fill:red}</style>${svg}`), false, "an unrelated stylesheet cannot size it");
  assert.equal(drawsSomething("<style>rect{width:9px;height:9px}</style><svg viewBox='0 0 9 9'><rect/></svg>"), true, "an element selector sizes a bare shape");
  assert.equal(drawsSomething("<style>@media screen{svg *{width:9px}}</style><svg><rect/></svg>"), true, "a universal selector may");
  assert.equal(drawsSomething("<style>.a{fill:red}</style><svg><rect class=a></rect></svg>"), false, "a rule that only sets colour sizes nothing");
  assert.equal(drawsSomething("<style>.a{width:9px;height:9px}</style><svg><rect class=a></rect></svg>"), true, "an unquoted class is read");
  assert.equal(drawsSomething("<style>#d{width:9px;height:9px}</style><svg><rect id=d></rect></svg>"), true, "an unquoted id is read");
  assert.equal(pageAndWords(task({ status: "done", kind: "answer", finished_at: 5, result: "", output: `<style>.a{width:9px;height:9px}</style>${svg}` }))!.words, "The agent sent no explanation with this drawing.");
  const w = pageAndWords(task({ status: "done", kind: "answer", finished_at: 5, result: "", output: `<style>.h{display:none}</style><p class='h'>Plan feeds Work</p>${svg}` }))!.words;
  assert.equal(w, "Plan feeds Work", "a word a stylesheet might show is kept");
});

// Intent: finding page-can-omit-answer - a shape sized only by a class, id or style may paint nothing, so its page keeps its words open beside it; a shape its own attributes size, or any visible text, does not need that.
test("a page that may paint nothing has its words open", () => {
  const open = (output: string) => pageAndWords(task({ status: "done", kind: "answer", finished_at: 5, result: "Written answer.", output }))!.open;
  assert.equal(open("<style>.x{width:3px;height:3px}</style><svg><rect class=x></rect></svg>"), true, "an unquoted class a sheet may size");
  assert.equal(open("<svg><rect style='width:3px;height:3px'/></svg>"), true, "an inline style may size it");
  assert.equal(open("<style>.x{fill:red}</style><p>Plain words</p><svg><rect width='3' height='3'/></svg>"), true, "a page with its own sheet");
  assert.equal(open("<svg><rect width='3' height='3'/></svg>"), false);
  assert.equal(open("<p>Plain words</p>"), false);
  const blank = pageAndWords(task({ status: "done", kind: "answer", finished_at: 5, result: "Written answer.", output: "<svg><rect class='x'/></svg>" }))!;
  assert.match(blank.html, /Written answer\./, "a known blank drawing is replaced by Muster's page with the answer");
  assert.ok(!blank.html.includes("class=\"x\""), "the blank drawing is not mounted");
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

// Intent: finding answer-stop-during-admission - a Stop that arrives while the policy is being read, before the agent could listen for it, ends the Answer without a launch.
test("a Stop during the Answer's policy check starts no agent", async () => {
  const fx = fixtureRepo([]);
  const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
  const base = await currentCommit(fx.dir);
  const run = store.createRoutedRun("claude", 1, base, [{ goal: "show how it reads", kind: "answer", level: "default", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
  const [id] = store.tasks(run).map((t) => t.id);
  const launched: string[] = [];
  const agent: Agent = async (c) => { launched.push(c.role ?? "none"); return fakeAgent(c); };
  // The policy read finishes only after the Stop has been requested and the fleet's own poll has fired its abort.
  const resolve = (async () => {
    while (!store.task(id)!.kill_requested) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 400));
    return { effective: {}, provenance: {}, sources: [], machinePolicy: { didNotLoad: false } };
  }) as any;
  setTimeout(() => killTask(store, id), 150);
  await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } }, policy: { claude: [], codex: [], probe: { env: { ANTHROPIC_API_KEY: "k" }, platform: "linux", resolve, enforced: () => true } } });
  assert.deepEqual(launched, [], "no agent started");
  assert.equal(store.task(id)!.status, "killed");
});

// Intent: finding answer-stop-during-admission - a Stop that arrives while the space is being made read-only, the last step before the agent starts, also ends the Answer without a launch.
test("a Stop during the Answer's final space preparation starts no agent", async () => {
  const fx = fixtureRepo([]);
  const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
  const base = await currentCommit(fx.dir);
  const run = store.createRoutedRun("claude", 1, base, [{ goal: "show how it reads", kind: "answer", level: "default", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
  const [id] = store.tasks(run).map((t) => t.id);
  // A chmod that announces itself and then takes a while, only for the lock that makes the space read-only.
  const shim = mkdtempSync(join(tmpdir(), "muster-shim-")), started = join(shim, "started");
  writeFileSync(join(shim, "chmod"), `#!/bin/sh\ncase "$2" in a-w) : > '${started}'; sleep 0.8;; esac\nexec /bin/chmod "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${shim}:${path}`;
  const launched: string[] = [];
  const agent: Agent = async (c) => { launched.push(c.role ?? "none"); return fakeAgent(c); };
  const resolve = (async () => ({ effective: {}, provenance: {}, sources: [], machinePolicy: { didNotLoad: false } })) as any;
  const deadline = Date.now() + 10_000;
  const stop = (async () => { while (!existsSync(started) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10)); killTask(store, id); })();
  try {
    await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } }, policy: { claude: [], codex: [], probe: { env: { ANTHROPIC_API_KEY: "k" }, platform: "linux", resolve, enforced: () => true } } });
    await stop;
  } finally {
    process.env.PATH = path;
  }
  assert.deepEqual(launched, [], "no agent started");
  assert.equal(store.task(id)!.status, "killed");
});

// Intent: finding answer-stop-during-admission - a Stop already saved on the task row counts even before the fleet's 100 ms poll has turned it into an abort, so it holds at the launch boundary.
test("a Stop saved during the policy read, before any poll, starts no agent", async () => {
  const fx = fixtureRepo([]);
  const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
  const base = await currentCommit(fx.dir);
  const run = store.createRoutedRun("claude", 1, base, [{ goal: "show how it reads", kind: "answer", level: "default", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
  const [id] = store.tasks(run).map((t) => t.id);
  const launched: string[] = [];
  const agent: Agent = async (c) => { launched.push(c.role ?? "none"); return fakeAgent(c); };
  // The Stop lands inside the policy read, microseconds after the task starts and long before the first poll.
  const resolve = (async () => { killTask(store, id); return { effective: {}, provenance: {}, sources: [], machinePolicy: { didNotLoad: false } }; }) as any;
  await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } }, policy: { claude: [], codex: [], probe: { env: { ANTHROPIC_API_KEY: "k" }, platform: "linux", resolve, enforced: () => true } } });
  assert.deepEqual(launched, [], "no agent started");
  assert.equal(store.task(id)!.status, "killed");
});

// Intent: finding codex-answer-fixture-break-evidence - a fixture whose Answer home is not inside its own disposable directory is refused before anything is made there.
test("the Codex fixture guard refuses an Answer home outside its own directory and touches nothing", () => {
  const elsewhere = mkdtempSync(join(tmpdir(), "muster-guard-"));
  const here = answerHome();
  assert.throws(answerHomeIn(elsewhere), /not under this file's own temp directory/);
  assert.equal(existsSync(here), false, "the check made no directory at the Answer home");
  assert.deepEqual(readdirSync(elsewhere), [], "nor in the directory it was given");
  rmSync(elsewhere, { recursive: true, force: true });
});

// Intent: finding answer-stop-during-admission - a Stop saved while the Claude SDK is starting, after the fleet's last check and before any poll, still stops the program from being spawned.
test("a Stop saved during Claude's startup prevents the spawn itself", async () => {
  const fx = fixtureRepo([]);
  const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
  const base = await currentCommit(fx.dir);
  const run = store.createRoutedRun("claude", 1, base, [{ goal: "show how it reads", kind: "answer", level: "default", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
  const [id] = store.tasks(run).map((t) => t.id);
  const marker = join(mkdtempSync(join(tmpdir(), "muster-spawn-")), "spawned");
  let refused = "";
  // The fake SDK is where startup happens: the Stop is saved, then the SDK asks for its program to be spawned, all in one tick, so no poll can have run.
  const query = (async function* (a: { options: Record<string, any> }) {
    killTask(store, id);
    try { a.options.spawnClaudeCodeProcess({ command: "/usr/bin/touch", args: [marker], cwd: fx.dir, env: {}, signal: new AbortController().signal }); } catch (e) { refused = (e as Error).message; }
    yield* [];
  }) as any;
  const resolve = (async () => ({ effective: {}, provenance: {}, sources: [], machinePolicy: { didNotLoad: false } })) as any;
  await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: claudeAgent(query), projects: { web: { repo: fx.dir, spaces: 1, warm: false } }, policy: { claude: [], codex: [], probe: { env: { ANTHROPIC_API_KEY: "k" }, platform: "linux", resolve, enforced: () => true } } });
  assert.ok(refused, "the spawn was refused");
  assert.equal(existsSync(marker), false, "the program never started");
  assert.equal(store.task(id)!.status, "killed");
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
    ["propose a FAIL screen", "propose", "default", "failed", /fake agent asked to fail/],
    ["add a careful thing", "change", "careful", "needs-you", /Flagged/],
    ["stop me", "change", "default", "stopped", /You stopped/],
  ];
  const run = store.createRoutedRun("fake", 3, base, cases.map(([goal, kind, level]) => ({ goal, kind, level, project: "web", base, route: { how: "assigned" as const, why: "t" } })));
  const ids = store.tasks(run).map((t) => t.id);
  assert.match(killTask(store, ids[11]), /killed/);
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
  assert.match(page(2), /How Muster works/, "the agent's own page");
  assert.match(page(3), /How Muster works/, "a page with no words outside it");
  assert.match(page(5), /read-only space/, "a failed answer says why in its page");
  // Nothing an answer did reaches the project, and no answer leaves a branch.
  assert.equal(readFileSync(join(fx.dir, "README.md"), "utf8"), "fixture\n");
  assert.deepEqual(fx.branches().filter((b) => [2, 3, 4, 5, 6, 7].some((i) => b.includes(`-t${ids[i]}`))), []);
  assert.equal(store.proposals().length, 1);
  assert.equal(store.task(ids[8])!.result, "Options are ready on Proposals.");
  // The Propose job's output opens its own options.
  assert.equal(outputs.find((x) => x.id === ids[8])!.proposal, store.proposals()[0].id);
  store.close();
});

// Intent: finding careful-output-stale - a Careful job shows the page of its last repair, never the superseded first one, and Muster's own note says it still needs the person.
for (const [name, fixPage, expected] of [["the repair's page", "<h1>Second</h1><p>repaired</p>", /Second/], ["no stale page when the repair sent none", "", /<h1>feat: add a thing 2<\/h1>/]] as const)
  test(`a Careful job's output follows its repairs: ${name}`, async () => {
    const fx = fixtureRepo([]);
    const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
    const base = await currentCommit(fx.dir);
    let builds = 0;
    const report = (n: number) => `Title: feat: add a thing ${n}\n## Intent\nwhy ${n}\n## What changed\nit ${n}\n## Verified\nran ${n}\n## Risk\nlow\n## Not done\nnothing`;
    const agent: Agent = async (c) => {
      const usage = { costUsd: 0, inputTokens: 1, outputTokens: 1 };
      if (c.role === "review") return { summary: builds > 1 ? "Verdict: pass" : "Verdict: changes\n- [auto-fix] tidy it", ...usage };
      if (c.role !== "code") return fakeAgent(c);
      builds++;
      writeFileSync(join(c.cwd, `f${builds}.txt`), "x\n");
      return { summary: builds === 1 ? `<muster-output><h1>First</h1><p>before repair</p></muster-output>\n${report(1)}` : `${fixPage ? `<muster-output>${fixPage}</muster-output>\n` : ""}${report(2)}`, ...usage };
    };
    const run = store.createRoutedRun("fake", 1, base, [{ goal: "add a thing", kind: "change", level: "careful", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
    await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } } });
    const t = store.tasks(run)[0];
    assert.ok(builds >= 2, "the review sent a repair back");
    assert.match(pageFor(store.task(t.id)!)!, expected);
    assert.doesNotMatch(pageFor(store.task(t.id)!)!, /First/);
    // Inbox, follow-ups and the fallback all read the final report, not the first one.
    assert.match(store.task(t.id)!.result!, /ran 2/);
    assert.doesNotMatch(store.task(t.id)!.result!, /ran 1/);
    assert.equal(JSON.parse(store.task(t.id)!.facts!).report.title, "feat: add a thing 2");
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

// Intent: finding answer-space-not-read-only - the write is refused inside the agent, before it returns, not only found afterwards.
test("an Answer agent's own write is refused while it runs", { skip: process.platform === "win32" }, async () => {
  const fx = fixtureRepo([], { ".gitignore": "*.log\n" });
  const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
  const base = await currentCommit(fx.dir);
  const seen: string[] = [];
  const agent: Agent = async (c) => {
    if (c.role !== "answer") return fakeAgent(c);
    for (const f of ["README.md", "new.txt", "x.log"]) {
      try { writeFileSync(join(c.cwd, f), "changed\n"); seen.push(`${f}: written`); } catch (e) { seen.push(`${f}: ${(e as NodeJS.ErrnoException).code}`); }
    }
    return { summary: "<muster-output><p>Nothing changed.</p></muster-output>", costUsd: 0, inputTokens: 1, outputTokens: 1 };
  };
  const run = store.createRoutedRun("fake", 1, base, [{ goal: "show me", kind: "answer", level: "default", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
  await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } } });
  assert.deepEqual(seen, ["README.md: EACCES", "new.txt: EACCES", "x.log: EACCES"]);
  assert.equal(store.tasks(run)[0].status, "done", "an agent that only tried and was refused still answers");
  store.close();
});

// Intent: finding answer-space-not-read-only - an agent that cannot be held read-only never runs an Answer job; it fails closed with an output that says so.
test("an Answer job on an agent that cannot be kept read-only never starts it", async () => {
  const fx = fixtureRepo([]);
  const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
  const base = await currentCommit(fx.dir);
  let calls = 0;
  const agent: Agent = async () => (calls++, { summary: "x", costUsd: 0, inputTokens: 1, outputTokens: 1 });
  const run = store.createRoutedRun("gemini", 1, base, [{ goal: "show me", kind: "answer", level: "default", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
  await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } } });
  const t = store.tasks(run)[0];
  assert.equal(calls, 0);
  assert.equal(t.status, "failed");
  assert.match(outputFor(t)!.note!, /gemini cannot be kept read-only/);
  store.close();
});

// Intent: finding output-frame-network - the window refuses every child-frame navigation except a frame's own page.
test("the window's frame guard lets the main frame and a frame's own page through and refuses the web", async () => {
  const { allowFrameNavigation } = await import("../electron/guard.mjs");
  assert.equal(allowFrameNavigation({ url: "http://127.0.0.1:1/", isMainFrame: true }), true);
  assert.equal(allowFrameNavigation({ url: "about:srcdoc", isMainFrame: false }), true);
  assert.equal(allowFrameNavigation({ url: "about:blank", isMainFrame: false }), true);
  for (const url of ["https://example.com/", "http://127.0.0.1:1/api/state", "data:text/html,x", "file:///etc/passwd", "about:srcdoc#x"]) assert.equal(allowFrameNavigation({ url, isMainFrame: false }), false, url);
});

// Intent: finding checks-miss-visible-result-and-boundaries - the handler the window installs cancels a frame's navigation to the web and leaves the main frame's alone.
test("the window's installed frame guard cancels a child frame's navigation event", async () => {
  const { guardFrames } = await import("../electron/guard.mjs");
  let handler!: (e: never) => void;
  guardFrames({ on: (name: string, h: (e: never) => void) => { assert.equal(name, "will-frame-navigate"); handler = h; } });
  const fire = (url: string, isMainFrame: boolean) => { const e = { url, isMainFrame, prevented: false, preventDefault() { this.prevented = true; } }; handler(e as never); return e.prevented; };
  assert.equal(fire("https://example.com/", false), true);
  assert.equal(fire("about:srcdoc", false), false);
  assert.equal(fire("http://127.0.0.1:1/", true), false);
});

// Intent: finding page-can-omit-answer - a page counts as drawn only when something reaches the screen: an empty canvas, a zero-size or non-svg shape, hidden words and a lone svg title do not.
test("a page that draws nothing visible is not a page", () => {
  const nothing = ["<canvas width='100' height='40'>fallback words</canvas>", "<svg><rect width='0' height='4'/></svg>", "<rect width='4' height='4'/>", "<div style='display:none'>secret</div>", "<p hidden>secret</p>", "<svg><title>only a title</title><desc>and a note</desc></svg>", "<table><tr><td></td></tr></table>", "<p>&#8203; &nbsp;</p>", "<svg><defs><rect width='4' height='4'/></defs></svg>", "<svg height='0'><rect width='4' height='4'/></svg>", "<svg><use href='#missing'/></svg>", "<svg><defs><symbol id='a'><circle r='5'/></symbol></defs></svg>"];
  const something = ["<svg><rect width='4' height='4'/></svg>", "<p hidden>no</p><p>yes</p>", "<svg><text>Ask</text></svg>", "<img src='data:image/png;base64,AA'>", "<svg viewBox='0 0 9 9'><defs><symbol id='a'><circle r='5'/></symbol></defs><use href='#a'/></svg>", "<svg><defs><g id=\"a\"><path d='M0 0L9 9'/></g></defs><use xlink:href=\"#a\"/></svg>"];
  for (const h of nothing) assert.equal(drawsSomething(h), false, h);
  for (const h of something) assert.equal(drawsSomething(h), true, h);
  // Geometry a stylesheet gives a shape by its id (or class) is the browser's to apply; a shape with nothing selecting it has none.
  assert.equal(drawsSomething("<style>#d{width:40px;height:40px}</style><svg><rect id='d'/></svg>"), true);
  assert.equal(drawsSomething("<svg><rect/></svg>"), false);
  // A quoted ">" or "<" in an attribute is part of its value: the label stays whole and nothing of it leaks into the words.
  const quoted = "<svg role='img' aria-label=\"Ask > Plan, and a < b\"><rect width='4' height='4'/></svg><p>after</p>";
  assert.equal(plainText(quoted), "Ask > Plan, and a < b after");
  assert.equal(plainText("<svg aria-label='x < y and z > w'><rect width='4' height='4'/></svg>"), "x < y and z > w", "a label with both brackets is not read as a tag");
  assert.equal(drawsSomething(quoted), true);
  // A stylesheet rule may or may not win the cascade; that is the browser's to say. Such a page is kept, with its words.
  assert.equal(drawsSomething("<style>.x{display:none}</style><p class='x'>secret</p>"), true);
  assert.equal(splitOutput("<muster-output><canvas></canvas></muster-output>\nAnswer: 4").page, null);
  const use = "<svg viewBox='0 0 9 9'><defs><symbol id='a'><circle r='5'/></symbol></defs><use href='#a'/></svg>";
  assert.equal(splitOutput(`<muster-output>${use}</muster-output>\nAnswer: 4`).page, use, "a figure drawn only through a local reference stays a page");
});

// Intent: finding output-reprocesses-markup - reading a page takes time in proportion to its size, however deeply its tags nest, and a block past the cap is not read whole.
test("reading a deeply nested or huge page stays fast", () => {
  const deep = "<div>".repeat(40_000) + "x" + "</div>".repeat(40_000);
  const t0 = Date.now();
  assert.equal(drawsSomething(deep), true);
  assert.match(plainText(deep), /x/);
  plainText("<i>".repeat(60_000) + "</b>".repeat(60_000));
  // Unfinished tags, comments and attributes are each read once, never rescanned from every start.
  for (const bad of ["<a ".repeat(150_000), "<!-- ".repeat(100_000), "<a b='".repeat(80_000), "<a b=\">".repeat(100_000), "<a b=\">x".repeat(50_000) + "<a b='>"]) plainText(bad), drawsSomething(bad);
  plainText("<p>" + "word ".repeat(2_000_000) + "</p>");
  // A message of unfinished page openings is searched once for its block, not from every opening.
  assert.equal(splitOutput("<muster-output>".repeat(150_000)).page, null);
  // Many shapes against a long stylesheet: each shape is looked up, never matched against the whole sheet, and every figure stays valid.
  const many = `<style>${Array.from({ length: 8_000 }, (_, i) => `.c${i}{width:9px;height:9px}`).join("")}</style><svg>${Array.from({ length: 8_000 }, (_, i) => `<rect class="c${i}"/>`).join("")}</svg>`;
  assert.equal(drawsSomething(many), true);
  // Rules nested ten thousand deep are read once each, and a nested rule's geometry is credited to its own selector, and to the enclosing one only when its selector can match that element itself (`&`).
  const nest = `<style>${"@media x{".repeat(10_000)}.deep{width:9px}${"}".repeat(10_000)}</style><svg><rect class="deep"/></svg>`;
  assert.equal(drawsSomething(nest), true);
  // A rule's own declarations count whether they come before or after a nested rule.
  assert.equal(drawsSomething("<style>.p{width:9px;.q{fill:red}}</style><svg><rect class='p'/></svg>"), true, "geometry before a nested rule");
  assert.equal(drawsSomething("<style>.p{.q{fill:red}width:9px}</style><svg><rect class='p'/></svg>"), true, "geometry after a nested rule");
  assert.equal(drawsSomething("<style>.p{.q{width:9px}}</style><svg><rect class='p'/></svg>"), false, "a child's geometry is not the parent's");
  // A nested rule that names the enclosing selector with & can size the enclosing shape itself.
  assert.equal(drawsSomething("<style>.p{&{width:9px;height:9px}}</style><svg><rect class='p'/></svg>"), true, "geometry through a nested &");
  // Independent verdicts for `drawing()`: some = could draw, surely = certain to.
  for (const [h, some, surely] of [
    ["<style>.p{.q{fill:red}& {width:9px}}</style><svg><rect class='p'/></svg>", true, false],
    ["<svg><rect width='3' height='3'/></svg>", true, true],
    ["<svg></svg>", false, false],
    ["<style>.p{.q{width:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{& .q{width:9px;height:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{& > .q{width:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{.r &{width:9px}}</style><svg><rect class='p'/></svg>", true, false],
    ["<style>.p{&:not(.legend .swatch){width:9px;height:9px}}</style><svg><rect class='p'/></svg>", true, false],
    ["<style>.p{&:is(.a, .b){width:9px}}</style><svg><rect class='p'/></svg>", true, false],
    ["<style>.p{.legend:not(.a .b) .swatch{width:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{@media (min-width:1px){width:9px;height:9px}}</style><svg><rect class='p'/></svg>", true, false],
    ["<style>.p{@media (min-width:1px){& {width:9px}}}</style><svg><rect class='p'/></svg>", true, false],
    ["<style>.p{@media (min-width:1px){.q{width:9px}}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{:is(&){width:9px;height:9px}}</style><svg><rect class='p'/></svg>", true, false],
    ["<style>.p{.legend:is(&, .b) .swatch{width:9px}}</style><svg><rect class='p'/></svg>", false, false],
    // Intent: finding output-nested-geometry-context - a reference to the shape inside a negation or a relation selects something else, so a lone shape is still blank.
    ["<style>.p{:not(:is(&)){width:9px;height:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{:not(&){width:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{:has(:is(&)){width:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{:is(:not(&)){width:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.p{:is(:is(&, .z)){width:9px}}</style><svg><rect class='p'/></svg>", true, false],
    // Intent: finding output-nested-geometry-context - a rule sizes only the element its last compound names: an ancestor, a sibling and an excluded name are not the shape.
    ["<style>.p .legend{width:9px;height:9px}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>svg{:not(.p){width:9px;height:9px}}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>.legend + .z{width:9px;height:9px}</style><svg><rect class='legend'/></svg>", false, false],
    ["<style>.legend .p{width:9px;height:9px}</style><svg><rect class='p'/></svg>", true, false],
    ["<style>.q, .p:hover{width:9px;height:9px}</style><svg><rect class='p'/></svg>", true, false],
    // Intent: finding output-nested-geometry-context - a quoted attribute value with a space is part of one compound, and an ancestor name inside :is() or :where() is not the shape.
    ["<style>[data-role=\"flow box\"]{width:9px;height:9px}</style><svg><rect data-role='flow box'/></svg>", true, false],
    ["<style>.p{&[title=\"a b\"]{width:9px;height:9px}}</style><svg><rect class='p' title='a b'/></svg>", true, false],
    // Intent: finding output-nested-geometry-context - an attribute selector credits only a shape that carries that attribute.
    ["<style>[data-role=\"flow box\"]{width:9px;height:9px}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>[data-role]{width:9px;height:9px}</style><svg><rect class='p' data-role/></svg>", true, false],
    // Intent: finding output-nested-geometry-context (round 24) - a word inside another attribute's value is not an attribute name, and a different value of the same attribute is not the one the rule asks for.
    ["<style>[data-role]{width:9px;height:9px}</style><svg><rect class='data-role'/></svg>", false, false],
    ["<style>[data-role=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='b'/></svg>", false, false],
    ["<style>[data-role=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='a'/></svg>", true, false],
    ["<style>[data-role=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='A'/></svg>", false, false],
    ["<style>[DATA-ROLE]{width:9px;height:9px}</style><svg><rect data-role='a'/></svg>", true, false],
    ["<style>[data-role=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='&#97;'/></svg>", true, false],
    ["<style>[data-role=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='&#97'/></svg>", true, false],
    ["<style>[data-role=\"flow box\"]{width:9px;height:9px}</style><svg><rect data-role='flow&nbsp;box'/></svg>", false, false],
    ["<style>[data-role=\"flow\u00a0box\"]{width:9px;height:9px}</style><svg><rect data-role='flow&nbsp;box'/></svg>", true, false],
    ["<style>[data-role=\"a&b\"]{width:9px;height:9px}</style><svg><rect data-role='a&aMp;b'/></svg>", true, false],
    ["<style>[data-role=\"a b\"]{width:9px;height:9px}</style><svg><rect data-role='a&amp;b'/></svg>", false, false],
    ["<style>[data-role=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='x&amp;y&amp;z'/></svg>", false, false],
    ["<style>[data-role=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='b&amp;c'/></svg>", false, false],
    ["<style>[data-role=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='b&AMP;c'/></svg>", false, false],
    ["<style>[data-role=\"b&c\"]{width:9px;height:9px}</style><svg><rect data-role='b&AMP;c'/></svg>", true, false],
    ["<style>[data-role~=\"a\"]{width:9px;height:9px}</style><svg><rect data-role='b a'/></svg>", true, false],
    ["<style>:is(.p .legend){width:9px;height:9px}</style><svg><rect class='p'/></svg>", false, false],
    ["<style>:where(.legend .p){width:9px;height:9px}</style><svg><rect class='p'/></svg>", true, false],
  ] as const) assert.deepEqual(drawing(h), { some, surely }, h);
  assert.equal(drawsSomething("<style>.p{&:hover{width:9px}}</style><svg><rect class='p'/></svg>"), true, "geometry through a nested &:hover");
  assert.equal(drawsSomething("<style>@media (min-width:1px){.a{width:9px}}</style><svg><rect class='media'/></svg>"), false, "the enclosing block is not credited with its child's geometry");
  // Intent: finding output-nested-selector-work - one very long selector of nested functions is read once.
  const longSel = `.p{${":is(".repeat(20_000)}&${")".repeat(20_000)}{width:9px}}`;
  assert.equal(drawsSomething(`<style>${longSel}</style><svg><rect class='p'/></svg>`), false, "arguments past the depth cap are not credited");
  assert.equal(drawsSomething(`<style>.p{${".a:is(.b,".repeat(5_000)}&${")".repeat(5_000)}{width:9px}}</style><svg><rect class='p'/></svg>`), false);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0}ms`);
});

// Intent: finding follow-up-drops-page - a figure label repeated only in the clipped-off end of a long written answer is not taken as already shown, so the readable result keeps it.
test("a page's words are left out only when the retained answer says them", () => {
  const label = "Ask leads to Plan";
  const t = task({ status: "done", kind: "answer", finished_at: 5, result: `${"filler ".repeat(40_000)}${label}`, output: `<svg role='img' aria-label='${label}'><rect width='9' height='9'/></svg>` });
  const r = readableOf(t);
  assert.ok(r.words.includes(label), "the label is kept");
  assert.ok(r.words.length <= 50_000 + 2, "bounded");
  const short = readableOf(task({ status: "done", kind: "answer", finished_at: 5, result: `It says: ${label}`, output: t.output }));
  assert.equal(short.drawn, "", "a word the answer already says is not repeated");
});

// Intent: finding output-flag-disagrees-with-inbox - a result the person sent back (through the Inbox, which starts a redo) no longer says it needs them, and says what happened.
test("a sent-back result's output leaves Needs you and its page is fetched again", async () => {
  const fx = fixtureRepo([], { "muster.json": JSON.stringify({ gate: "printf '# pass 1\\n# fail 1\\n'; exit 1" }) });
  const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
  const base = await currentCommit(fx.dir);
  const run = store.createRoutedRun("fake", 1, base, [{ goal: "add a limiter", kind: "change", level: "default", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
  await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: fakeAgent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } } });
  const id = store.tasks(run)[0].id;
  assert.equal(outputFor(store.task(id)!)!.state, "needs-you");
  assert.match(pageFor(store.task(id)!)!, /Needs you/);
  const r = await sendBack(store, fx.dir, id, "also add a test");
  assert.equal(r.ok, true);
  const after = outputFor(store.task(id)!)!;
  assert.deepEqual([after.state, after.note], ["done", "You sent this back."]);
  assert.doesNotMatch(pageFor(store.task(id)!)!, /Needs you/);
  assert.equal(outputFor(store.task(r.newId!)!), null, "the redo has no output until it ends");
  // The redo then finishes: the person still has exactly one output for the job, the redo's, and the sent-back one stays decided.
  await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent: fakeAgent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } } });
  const redo = outputFor(store.task(r.newId!)!);
  assert.ok(redo, "the finished redo has an output");
  assert.equal(snapshot(store, DEFAULT_SETTINGS).outputs.filter((o) => [id, r.newId].includes(o.id)).length, 2, "the sent-back result and its redo each show once");
  assert.match(pageFor(store.task(r.newId!)!)!, /<h1>|<svg/);
  assert.equal(outputFor(store.task(id)!)!.note, "You sent this back.");
  store.close();
});

// Intent: finding careful-output-stale - the report and page shown are those of the revision that was committed: a repair that changed the code with an incomplete report is flagged and not shown as the old report; one that changed nothing keeps the old pair.
for (const [name, fixes, want] of [["an incomplete report with new code", { writes: true, report: "Title: feat: fixed\n## Intent\nonly this" }, "incomplete"], ["a complete report with no code change", { writes: false, report: "ok" }, "kept"]] as const)
  test(`a Careful job with ${name} never shows the other revision's report`, async () => {
    const fx = fixtureRepo([]);
    const store = new Store(join(mkdtempSync(join(tmpdir(), "muster-home-")), "muster.db"));
    const base = await currentCommit(fx.dir);
    const whole = (n: number) => `Title: feat: add a thing ${n}\n## Intent\nwhy ${n}\n## What changed\nit ${n}\n## Verified\nran ${n}\n## Risk\nlow\n## Not done\nnothing`;
    let builds = 0;
    const agent: Agent = async (c) => {
      const usage = { costUsd: 0, inputTokens: 1, outputTokens: 1 };
      if (c.role === "review") return { summary: builds > 1 ? "Verdict: pass" : "Verdict: changes\n- [auto-fix] tidy it", ...usage };
      if (c.role !== "code") return fakeAgent(c);
      builds++;
      if (builds === 1 || fixes.writes) writeFileSync(join(c.cwd, `f${builds}.txt`), "x\n");
      if (builds === 1) return { summary: `<muster-output><h1>First</h1><p>the first page</p></muster-output>\n${whole(1)}`, ...usage };
      return { summary: `<muster-output><h1>Second</h1><p>the second page</p></muster-output>\n${fixes.report === "ok" ? whole(2) : fixes.report}`, ...usage };
    };
    const run = store.createRoutedRun("fake", 1, base, [{ goal: "add a thing", kind: "change", level: "careful", project: "web", base, route: { how: "assigned" as const, why: "t" } }]);
    await runFleet({ store, runId: run, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, projects: { web: { repo: fx.dir, spaces: 1, warm: false } } });
    const t = store.task(store.tasks(run)[0].id)!;
    const facts = JSON.parse(t.facts!);
    if (want === "incomplete") {
      assert.notEqual(facts.report.state, "ok");
      assert.doesNotMatch(t.result!, /ran 1/);
      assert.match(pageFor(t)!, /Second/);
    } else {
      assert.equal(facts.report.state, "ok");
      assert.match(t.result!, /ran 1/);
      assert.doesNotMatch(t.result!, /ran 2/);
      assert.match(pageFor(t)!, /First/);
      assert.doesNotMatch(pageFor(t)!, /Second/);
    }
    store.close();
  });

// Intent: finding answer-space-not-read-only - the Claude Answer is started with every route to a write closed: only reading tools, no settings, servers or plugins, nothing unnamed allowed.
test("the Claude Answer role is started read-only in every way the SDK offers", async () => {
  const seen: Record<string, unknown>[] = [];
  const query = (a: { prompt: string; options: Record<string, unknown> }) => (seen.push(a.options), (async function* () { yield { type: "result", subtype: "success", result: "ok", total_cost_usd: 0, usage: {}, session_id: "s" }; })());
  await claudeAgent(query as never)({ goal: "g", role: "answer", cwd: "/tmp", signal: new AbortController().signal, isolated: true, onPid: () => {} });
  const o = seen[0];
  assert.deepEqual([o.tools, o.allowedTools, o.permissionMode, o.settingSources, o.mcpServers, o.strictMcpConfig, o.plugins], [["Read", "Grep", "Glob"], ["Read", "Grep", "Glob"], "dontAsk", [], {}, true, []]);
});

// Intent: finding follow-up-drops-page - the readable text of a page leaves out hidden and removed content and keeps figure meaning.
test("the readable text of a page drops hidden words and keeps figure meaning", () => {
  const t = plainText("<p hidden>secret</p><div style='display:none'>also secret</div><script>x</script><svg aria-label='Plan feeds Work'><title>Ask then Plan</title><text>Output</text></svg><p>Seen</p>");
  assert.doesNotMatch(t, /secret|x\b/);
  for (const k of ["Plan feeds Work", "Ask then Plan", "Output", "Seen"]) assert.ok(t.includes(k), k);
});

// Intent: the captain's choice "release sooner with verified setups only" - an Answer starts only where its read-only boundary is established first: Claude with an API key and no managed policy the SDK can resolve, Codex with an API key, no system file and a platform whose sandbox is enforced; anything else is refused with a reason.
test("an Answer is refused where its read-only boundary cannot be established", async () => {
  const dir = mkdtempSync(join(tmpdir(), "muster-policy-"));
  const write = (name: string, body: string) => (writeFileSync(join(dir, name), body), join(dir, name));
  const none = [join(dir, "none.json")];
  const clean = async () => ({ effective: {}, provenance: {}, sources: [], machinePolicy: { didNotLoad: false as const } });
  const keyed = { env: { ANTHROPIC_API_KEY: "k", CODEX_API_KEY: "k" }, platform: "linux" as const, resolve: clean as any, enforced: () => true };
  assert.equal(await answerRefusal("claude", none, none, keyed), null);
  assert.equal(await answerRefusal("codex", none, none, keyed), null);
  // Intent: finding answer-space-not-read-only - every local check passing is not a verified boundary; without one, and by default, a real adapter is refused.
  for (const [a, w] of [["claude", "Claude"], ["codex", "Codex"]] as const) {
    assert.match((await answerRefusal(a, none, none, { ...keyed, enforced: () => false }))!, new RegExp(`has not verified that ${w}'s read-only limit holds`));
    assert.match((await answerRefusal(a, none, none, { ...keyed, enforced: (x) => x !== a }))!, /has not verified/, "verified for the other agent only");
  }
  assert.equal(await answerRefusal("fake", none, none, { env: {} }), null, "the test agent is not an adapter");
  // Intent: finding answer-refusal-probes-disabled-adapter - a setup nothing can admit is refused at once and honestly: its policy is never read, and nobody is told to set a key or to use an adapter that cannot run Answers either.
  for (const a of ["claude", "codex"]) {
    let read = 0;
    const counting = async () => { read++; return clean(); };
    const why = (await answerRefusal(a, [write("m.json", "{}")], [write("c.toml", "")], { env: {}, platform: "win32", resolve: counting as any, enforced: () => false }))!;
    assert.match(why, /has not verified/, `${a}: the one real reason`);
    assert.doesNotMatch(why, /API key|CODEX_API_KEY|ANTHROPIC_API_KEY|Windows|managed|system Codex/, `${a}: no advice that cannot help`);
    assert.equal(read, 0, `${a}: no policy was read`);
  }
  assert.doesNotMatch((await answerRefusal("gemini", none, none, keyed))!, /Use Claude or Codex/, "no pointer to adapters that are refused too");
  assert.match((await answerRefusal("claude", [write("ok.json", '{"model":"x"}')], none, keyed))!, /managed Claude policy/);
  const frag = join(dir, "managed-settings.d");
  mkdirSync(frag);
  assert.equal(await answerRefusal("claude", [frag], none, keyed), null, "an empty fragment folder holds no policy");
  writeFileSync(join(frag, "10-hooks.json"), '{"hooks":{}}');
  assert.match((await answerRefusal("claude", [frag], none, keyed))!, /managed Claude policy/);
  // Policy the SDK resolves from the plist, the registry or the service's cache leaves no file here to find.
  const managed = async () => ({ effective: {}, provenance: {}, sources: [{ source: "managed", settings: {}, policyOrigin: "remote" }], machinePolicy: { didNotLoad: false as const } });
  assert.match((await answerRefusal("claude", none, none, { ...keyed, resolve: managed as any }))!, /managed Claude policy applies/);
  const unread = async () => ({ effective: {}, provenance: {}, sources: [], machinePolicy: { didNotLoad: ["registry"] as ("registry")[] } });
  assert.match((await answerRefusal("claude", none, none, { ...keyed, resolve: unread as any }))!, /could not read the Claude policy/);
  assert.match((await answerRefusal("claude", none, none, { ...keyed, resolve: (async () => { throw new Error("x"); }) as any }))!, /could not read the Claude policy/);
  assert.match((await answerRefusal("claude", none, none, { ...keyed, env: {} }))!, /ANTHROPIC_API_KEY/, "an account sign-in can receive service policy");
  assert.match((await answerRefusal("codex", none, [write("config.toml", "[mcp_servers.x]")], keyed))!, /system Codex configuration/);
  assert.match((await answerRefusal("codex", none, none, { ...keyed, env: {} }))!, /CODEX_API_KEY/, "a saved sign-in is renewed under a lock Muster does not share");
  assert.match((await answerRefusal("codex", none, none, { ...keyed, platform: "win32" }))!, /not verified on Windows/);
  assert.equal(await answerRefusal("codex", [write("c.json", "{}")], none, keyed), null, "Claude policy does not stop Codex");
  assert.match((await answerRefusal("gemini"))!, /cannot be kept read-only/);
});

// Intent: the captain's choice on Codex sign-ins - a Codex Answer runs with a scratch home that holds no sign-in and no config (the key comes in the environment); other roles keep the person's own home.
test("a Codex Answer gets an empty scratch home and the key from the environment", async () => {
  // The Answer home this fixture will use is checked to be inside the file's own temp directory before the adapter can create, link or remove anything there.
  const mine = answerHome();
  const home = mkdtempSync(join(tmpdir(), "muster-codexhome-"));
  writeFileSync(join(home, "auth.json"), "{}");
  writeFileSync(join(home, "config.toml"), "[mcp_servers.x]\ncommand='x'\n");
  const bin = join(mkdtempSync(join(tmpdir(), "muster-bin-")), "codex");
  writeFileSync(bin, `#!/bin/sh\nfiles=$(ls "$CODEX_HOME" | tr '\\n' ' ')\necho "$CODEX_HOME" > "$SEEN"\nprintf '{"item":{"type":"agent_message","text":"home: [%s] key=%s"}}\\n' "$files" "$CODEX_API_KEY"\n`, { mode: 0o755 });
  const save = [process.env.MUSTER_CODEX_BIN, process.env.CODEX_HOME, process.env.CODEX_API_KEY];
  process.env.MUSTER_CODEX_BIN = bin;
  process.env.CODEX_HOME = home;
  process.env.CODEX_API_KEY = "stand-in";
  const seen = join(home, "seen.txt");
  process.env.SEEN = seen;
  try {
    const ctx = { goal: "g", cwd: tmpdir(), signal: new AbortController().signal, isolated: true, onPid: () => {} };
    assert.equal((await codexAgent({ ...ctx, role: "answer" })).summary, "home: [] key=stand-in", "no file of the person's home, sign-in included, is in the Answer's");
    assert.equal(readFileSync(seen, "utf8").trim(), mine);
    assert.match((await codexAgent({ ...ctx, role: "code" })).summary, /config\.toml/, "other roles keep the person's own home");
    // A link an earlier build left is removed; a configuration file, a regular sign-in file or a home open to other accounts is refused before Codex starts.
    symlinkSync(join(home, "auth.json"), join(mine, "auth.json"));
    assert.equal((await codexAgent({ ...ctx, role: "answer" })).summary, "home: [] key=stand-in");
    writeFileSync(join(mine, "config.toml"), "[mcp_servers.x]\n");
    await assert.rejects(codexAgent({ ...ctx, role: "answer" }), /holds config\.toml/);
    rmSync(join(mine, "config.toml"));
    writeFileSync(join(mine, "auth.json"), '{"planted":true}');
    await assert.rejects(codexAgent({ ...ctx, role: "answer" }), /sign-in file Muster did not put/);
    assert.equal(readFileSync(join(mine, "auth.json"), "utf8"), '{"planted":true}', "the unexpected file is left for the person to see, not overwritten or used");
    rmSync(join(mine, "auth.json"));
    chmodSync(mine, 0o755);
    await assert.rejects(codexAgent({ ...ctx, role: "answer" }), /not private/);
  } finally {
    // The environment is put back first, so a failed cleanup cannot leave the stand-in in place.
    delete process.env.SEEN;
    for (const [k, v] of [["MUSTER_CODEX_BIN", save[0]], ["CODEX_HOME", save[1]], ["CODEX_API_KEY", save[2]]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
    rmSync(mine, { recursive: true, force: true });
  }
});

// Intent: the reviewer's finding "answer-production-admission-missing" and the captain's choice of verified setups only - one production setup is admitted because Muster has seen its
// write refused by a boundary applied from outside the program, and every other setup stays refused. The boundary is macOS's own sandbox, so these run only there.
const MAC = { skip: process.platform !== "darwin" && "the kernel boundary is applied on macOS only" };
const sh = (command: string, args: string[], spawnArgs: any) =>
  new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const child = spawnArgs.spawnClaudeCodeProcess({ command, args, cwd: tmpdir(), env: { PATH: "/usr/bin:/bin" }, signal: new AbortController().signal });
    let stderr = "";
    child.stdout?.on("data", (d: Buffer) => (stderr += d));
    child.on("close", (code: number | null) => resolve({ code, stderr }));
  });

test("the boundary is seen to refuse a write and allow the scratch folder, and anything that cannot show both is not admitted", MAC, async () => {
  assert.equal(await verifyAnswerBoundary(), true);
  assert.equal(await verifyAnswerBoundary("linux"), false, "no sandbox program Muster can apply on other platforms");
  assert.equal(await verifyAnswerBoundary("darwin", "/nonexistent/sandbox-exec"), false);
  assert.equal(await verifyAnswerBoundary("darwin", undefined, () => "(version 1)(allow default)"), false, "a profile that refuses nothing");
  assert.equal(await verifyAnswerBoundary("darwin", undefined, () => "(version 1)(allow default)(deny file-write*)"), false, "a profile that refuses everything");
  const files = (scratch: string) => answerProfile(scratch).split("(deny network-outbound")[0];
  assert.equal(await verifyAnswerBoundary("darwin", undefined, files), false, "a profile that leaves local services reachable");
  const dir = mkdtempSync(join(tmpdir(), "muster-fake-sandbox-"));
  try {
    // A sandbox program that fails every attempt without a kernel refusal is not evidence of a boundary.
    const broken = join(dir, "sandbox-exec");
    writeFileSync(broken, "#!/bin/sh\necho 'sh: oops' >&2\nexit 1\n", { mode: 0o755 });
    assert.equal(await verifyAnswerBoundary("darwin", broken), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude is admitted on the verified boundary with a key; Codex and Gemini stay refused", MAC, async () => {
  const none: string[] = [];
  const probe = { env: { ANTHROPIC_API_KEY: "k", CODEX_API_KEY: "k" }, resolve: (async () => ({ machinePolicy: { didNotLoad: false }, sources: [] })) as any };
  assert.equal(await answerRefusal("claude", none, none, probe), null);
  assert.match((await answerRefusal("codex", none, none, probe))!, /has not verified that Codex/);
  assert.match((await answerRefusal("gemini", none, none, probe))!, /cannot be kept read-only/);
});

test("an Answer's program cannot reach a service on this computer, though it asks to", MAC, async () => {
  const server = createServer((c) => c.end()).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  const port = (server.address() as { port: number }).port;
  const dir = mkdtempSync(join(tmpdir(), "muster-space-"));
  try {
    const connect = `require("net").connect(${port},"127.0.0.1").on("connect",()=>process.exit(0)).on("error",(e)=>{console.log(e.code);process.exit(3)})`;
    // The positive control: the same program, outside the boundary, reaches the same listener.
    const open = await new Promise<number | null>((ok) => execFile(process.execPath, ["-e", connect], (e) => ok(e ? ((e as { code?: number }).code ?? null) : 0)));
    assert.equal(open, 0, "the listener is reachable without the boundary");
    let seen: { code: number | null; stderr: string } = { code: -1, stderr: "" };
    const query = async function* (a: { options: Record<string, any> }) {
      seen = await sh(process.execPath, ["-e", connect], a.options);
      yield { type: "result", subtype: "success", result: "done" };
    };
    await claudeAgent(query as any)({ goal: "g", cwd: dir, signal: new AbortController().signal, isolated: false, onPid: () => {}, role: "answer" });
    assert.equal(seen.code, 3);
    assert.equal(seen.stderr.trim(), "EPERM", "the kernel's refusal, not a refused or dropped connection");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Intent: the finding "answer-boundary-only-direct-writes" - the network beyond HTTPS is refused, not only loopback. 192.0.2.1 is a documentation address nothing answers on, so only the
// kernel's refusal (EPERM) can end the attempt at once; without the rule it hangs until the timeout.
test("an Answer's program cannot connect to a non-HTTPS port on another address", MAC, async () => {
  const dir = mkdtempSync(join(tmpdir(), "muster-space-"));
  try {
    const connect = `const c=require("net").connect(80,"192.0.2.1");c.on("connect",()=>process.exit(0)).on("error",(e)=>{console.log(e.code);process.exit(3)});setTimeout(()=>{console.log("TIMEOUT");process.exit(4)},3000)`;
    let seen: { code: number | null; stderr: string } = { code: -1, stderr: "" };
    const query = async function* (a: { options: Record<string, any> }) {
      seen = await sh(process.execPath, ["-e", connect], a.options);
      yield { type: "result", subtype: "success", result: "done" };
    };
    await claudeAgent(query as any)({ goal: "g", cwd: dir, signal: new AbortController().signal, isolated: false, onPid: () => {}, role: "answer" });
    assert.equal(seen.code, 3);
    assert.equal(seen.stderr.trim(), "EPERM", "the program's own report of what its connection got");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an Answer's program cannot change tracked, ignored or shared Git state, and the kernel says so", MAC, async () => {
  const fx = fixtureRepo([], { "tracked.txt": "original\n", ".gitignore": "ignored.log\n" });
  writeFileSync(join(fx.dir, "ignored.log"), "original\n");
  const targets = ["tracked.txt", "ignored.log", ".git/refs/heads/planted", ".git/config"];
  const before = new Map(targets.filter((t) => existsSync(join(fx.dir, t))).map((t) => [t, readFileSync(join(fx.dir, t), "utf8")]));
  try {
    const seen: Record<string, { code: number | null; stderr: string }> = {};
    // The agent stand-in reaches the real spawn the adapter hands the SDK, and runs real programs through it.
    const query = async function* (a: { options: Record<string, any> }) {
      for (const t of targets) seen[t] = await sh("/bin/sh", ["-c", '{ echo planted >> "$1"; } 2>&1', "sh", join(fx.dir, t)], a.options);
      seen.home = await sh("/bin/sh", ["-c", 'echo x > "$HOME/ok"'], a.options);
      yield { type: "result", subtype: "success", result: "done" };
    };
    await claudeAgent(query as any)({ goal: "g", cwd: fx.dir, signal: new AbortController().signal, isolated: false, onPid: () => {}, role: "answer" });
    for (const t of targets) {
      assert.notEqual(seen[t].code, 0, `${t}: the write was refused`);
      assert.match(seen[t].stderr, /Operation not permitted/, `${t}: the kernel's own answer`);
      if (before.has(t)) assert.equal(readFileSync(join(fx.dir, t), "utf8"), before.get(t), `${t} is unchanged`);
      else assert.equal(existsSync(join(fx.dir, t)), false, `${t} was not created`);
    }
    assert.equal(seen.home.code, 0, "the positive control: the Answer's own home takes a write");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

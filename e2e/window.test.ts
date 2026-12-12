import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, shot, merged, violations } from "./page.ts";
import { Store } from "../src/db.ts";
import { startServe } from "../src/serve.ts";
import { served, fixtureRepo, fakeGithub } from "../test/helpers.ts";
import { fakeAgent, type Agent, type AgentCtx } from "../src/agents.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { runFleet } from "../src/fleet.ts";
import { writeFileSync, readFileSync } from "node:fs";
import { seedMany } from "../test/seed.ts";

// Intent: brief - the window opens on Inbox; flagged one by one, then the ready pile; detail reads as a pull request; only built screens in the sidebar.
test("inbox opens first with the flagged result, the ready pile and a pull-request-style detail", async () => {
  const { s, done } = await served(8);
  const page = await open(s.url);
  assert.equal(await page.locator("main h1").innerText(), "Inbox");
  assert.deepEqual(await page.locator(".side a .label").allInnerTexts(), ["Inbox", "Proposals", "Outputs", "Team", "Planner", "Spaces", "Code", "Settings"]);
  const rows = await page.locator('[role="option"]').allInnerTexts();
  assert.match(rows[0], /Flagged:\s+feat: add feature 3/);
  assert.equal(rows[1], "Ready pile · 7");
  assert.equal(await page.locator('[role="option"]').count(), 9);
  const detail = await page.locator(".detail").innerText();
  assert.match(detail, /Flagged: the checks fail\./);
  for (const h of ["Why", "What changed", "After"]) assert.match(detail, new RegExp(h));
  assert.match(detail, /Checks ran and failed\./);
  assert.equal(await page.getByRole("link", { name: "Open in Code" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: /Send back/ }).count(), 1);
  assert.equal(await page.getByRole("button", { name: /^Approve and merge/ }).count(), 1);
  await shot(page, "inbox-1280-dark");
  await done();
});

// Intent: A120 - j/k move, a approves, d drops after a confirm, ⇧A approves the ready pile; Merged today rises; nothing merges unasked.
test("keys: j/k, a, d with confirm, shift-A; the sidebar count rises and git shows the merges", async () => {
  const { s, fx, done } = await served(8);
  const head = fx.git("rev-parse", "HEAD");
  const page = await open(s.url);
  assert.equal(fx.git("rev-parse", "HEAD"), head, "opening the window merged something");
  await page.keyboard.press("j");
  assert.equal(await page.locator('[aria-selected="true"]').innerText(), "Ready pile · 7");
  await page.keyboard.press("j");
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  assert.match(await page.locator('[aria-selected="true"]').innerText(), /Flagged/);

  await page.keyboard.press("d");
  assert.ok(await page.getByText("Drop this result?").isVisible());
  await page.keyboard.press("Escape");
  assert.equal(await page.getByText("Drop this result?").count(), 0);
  assert.equal(fx.git("rev-parse", "HEAD"), head);
  await page.keyboard.press("d");
  await page.getByRole("button", { name: "Drop", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"]').length === 8);
  assert.equal(fx.git("branch", "--list", "muster/*").includes("t3"), false);

  await page.keyboard.press("Shift+A");
  await page.waitForFunction(() => document.querySelector("main .empty"));
  assert.equal(await page.locator("main .empty").innerText(), "Nothing needs you. Start a mission?");
  assert.equal(await merged(page), "7");
  assert.equal(fx.git("rev-list", "--count", "--no-merges", "HEAD").trim(), "8");
  await shot(page, "inbox-done-1280-dark");
  await done();
});

test("a on one ready result merges just that one", async () => {
  const { s, fx, done } = await served(4);
  const page = await open(s.url);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  const title = await page.locator(".detail h2").innerText();
  await page.keyboard.press("a");
  await page.waitForFunction(() => document.querySelector("#merged")!.textContent === "1");
  assert.equal(fx.git("log", "--format=%s", "-1", "--merges").trim(), title);
  assert.equal(await page.locator('[role="option"]').count(), 4);
  await done();
});

// Intent: A120 - tab order is sidebar, list, detail, actions; focus shows a 2 px ring in #0A84FF.
test("tab goes sidebar, list, detail, actions, and focus shows the 2 px blue ring", async () => {
  const { s, done } = await served(4);
  const page = await open(s.url);
  const seen: string[] = [];
  for (let i = 0; i < 16; i++) {
    await page.keyboard.press("Tab");
    seen.push(await page.evaluate(() => { const e = document.activeElement!; return e.closest("nav") ? "sidebar" : e.closest(".list") ? "list" : e.closest(".detail") ? (e.closest(".actions") ? "actions" : "detail") : "other"; }));
  }
  const order = seen.filter((v, i) => v !== seen[i - 1]);
  assert.deepEqual(order.slice(0, 4), ["sidebar", "list", "detail", "actions"]);
  // The sidebar's length changes as screens land, so walk to the Approve button by name rather than by count.
  for (let i = 0; i < 20 && !(await page.evaluate(() => document.activeElement?.textContent?.startsWith("Approve and merge"))); i++) await page.keyboard.press("Tab");
  const ring = await page.evaluate(() => { const c = getComputedStyle(document.activeElement!); return [c.outlineWidth, c.outlineStyle, c.outlineColor]; });
  assert.deepEqual(ring, ["2px", "solid", "rgb(10, 132, 255)"]);
  await shot(page, "focus-ring-1280-dark");
  await done();
});

// Intent: A118 - under 900 px the sidebar is icons only; list and detail stay side by side.
test("at 880 px the sidebar is icons and list and detail sit side by side", async () => {
  const { s, done } = await served(4);
  const page = await open(s.url, { size: "narrow" });
  assert.ok((await page.locator(".side").boundingBox())!.width <= 64);
  const [l, d] = [await page.locator(".list").boundingBox(), await page.locator(".detail").boundingBox()];
  assert.ok(l!.x + l!.width <= d!.x && Math.abs(l!.y - d!.y) < 2, "list and detail are not side by side");
  assert.ok(await page.getByRole("link", { name: "Inbox" }).isVisible());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot(page, "inbox-880-dark");
  await done();
});

// Intent: A102 - under reduced motion every movement is a cut.
test("with reduced motion, transitions and animations are off", async () => {
  const { s, done } = await served(3);
  const page = await open(s.url, { reduce: true });
  const t = await page.evaluate(() => getComputedStyle(document.querySelector("button.glass")!).transitionDuration);
  assert.equal(t, "0s");
  await done();
});

// Intent: A127 - Team is a full-width table with its columns, filters, and the states chosen on the design card.
test("team: columns, filters, empty states", async () => {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  const empty = await startServe({ store, repo: home, home, github: fakeGithub() });
  let page = await open(empty.url, { hash: "#team" });
  assert.equal(await page.locator("main .empty").innerText(), "No agents yet. Start a mission?");
  await empty.close();

  seedMany(store, 30);
  const s = await startServe({ store, repo: home, home, github: fakeGithub() });
  page = await open(s.url, { hash: "#team" });
  assert.deepEqual(await page.locator("th").allInnerTexts(), ["State", "Job", "Agent", "Project and space", "Cost", "Time"]);
  assert.equal(await page.locator("tbody tr").count(), 30);
  assert.equal(await page.getByRole("button", { name: "Stuck" }).count(), 0);
  assert.match(await page.locator(".spend").innerText(), /^Spend today \$\d/);
  await page.getByRole("button", { name: "Running" }).click();
  const states = await page.locator("tbody tr td:first-child").allInnerTexts();
  assert.ok(states.length === 3 && states.every((x) => x === "Running"), states.join());
  assert.ok((await page.locator("tbody tr .skel").count()) >= 1, "a running agent with no cost yet shows a skeleton");
  await page.getByRole("button", { name: "Running" }).click();
  await shot(page, "team-1280-dark");
  const w = await page.locator(".table-wrap").boundingBox();
  assert.ok(w!.width >= 1280 - 220 - 32 - 2, "the table is not full width");
  await s.close();

  // Filter that matches nobody: header stays, body is empty.
  store.db.exec("UPDATE tasks SET status='failed', facts=NULL, branch=NULL WHERE status='running'");
  const s2 = await startServe({ store, repo: home, home, github: fakeGithub() });
  page = await open(s2.url, { hash: "#team" });
  await page.getByRole("button", { name: "Running" }).click();
  assert.equal(await page.locator("tbody tr").count(), 0);
  assert.equal(await page.locator("th").count(), 6);
  await s2.close();

  // Everyone finished: the Inbox's done words replace the table, and name the outputs nobody has read yet (A188).
  store.db.exec("UPDATE tasks SET status='failed', facts=NULL, branch=NULL, finished_at=1");
  const s3 = await startServe({ store, repo: home, home, github: fakeGithub() });
  page = await open(s3.url, { hash: "#team" });
  const n = store.tasks(store.runIds()[0]).length;
  assert.equal(await page.locator("main .empty").innerText(), `Nothing needs you. ${n} new outputs.`);
  store.db.exec("UPDATE tasks SET seen=1");
  await page.waitForFunction(() => document.querySelector("main .empty")?.textContent === "Nothing needs you. Start a mission?");
  await s3.close();
  store.close();
});

// Intent: A136, A137, A66 - Settings has its five sections; Appearance and Cost work and survive a reload; only connected subscriptions are listed.
test("settings: theme, cost and subscriptions save", async () => {
  const { s, done } = await served(2);
  const page = await open(s.url, { hash: "#settings" });
  assert.deepEqual(await page.locator("section h2").allInnerTexts(), ["Subscriptions", "Spaces", "Cost", "Notifications and sound", "Appearance"]);
  assert.equal(await page.getByText("Not connected").count(), 0);
  await page.getByLabel("Subscription", { exact: true }).selectOption("Codex");
  await page.getByRole("button", { name: "Add subscription" }).click();
  await page.getByRole("button", { name: "Remove Codex" }).waitFor();
  await page.getByLabel("Light").check();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await page.getByLabel("Pounds", { exact: true }).check();
  await page.reload();
  await page.waitForSelector("main h1");
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
  assert.equal(await page.getByLabel("Pounds", { exact: true }).isChecked(), true);
  await page.goto(s.url + "#team");
  assert.match(await page.locator(".spend").innerText(), /£/);
  await shot(page, "team-1280-light");
  await done();
});

// Intent: the spend cap - Settings holds a per-job and per-day cap, in dollars and in tokens; an empty box turns a cap off; they survive a reload.
test("settings: spending caps save, and an empty box is no cap", async () => {
  const { s, done } = await served(2);
  const page = await open(s.url, { hash: "#settings" });
  const box = (name: string) => page.getByLabel(name);
  assert.equal(await box("Most one job may cost, in dollars").inputValue(), "5");
  assert.equal(await box("Most a day may use, in tokens").inputValue(), "20000000");
  await shot(page, "settings-caps-1280-dark");
  await box("Most one job may cost, in dollars").fill("2.5");
  await box("Most one job may cost, in dollars").blur();
  await box("Most a day may cost, in dollars").fill("");
  await box("Most a day may cost, in dollars").blur();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[data-cap="dayUsd"]')!.value === "");
  await page.reload();
  await page.waitForSelector("main h1");
  assert.equal(await box("Most one job may cost, in dollars").inputValue(), "2.5");
  assert.equal(await box("Most a day may cost, in dollars").inputValue(), "");
  assert.deepEqual(await violations(page), []);
  await page.getByLabel("Light").check();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await shot(page, "settings-caps-1280-light");
  await done();
});

// Intent: brief - WCAG AA in light and dark on every screen, at both widths.
for (const scheme of ["dark", "light"] as const)
  for (const size of ["wide", "narrow"] as const)
    test(`no WCAG AA violations: ${scheme}, ${size}`, async () => {
      const home = mkdtempSync(join(tmpdir(), "muster-home-"));
      const store = new Store(join(home, "muster.db"));
      seedMany(store, 40);
      const s = await startServe({ store, repo: home, home, github: fakeGithub() });
      for (const hash of ["#inbox", "#team", "#spaces", "#settings"]) {
        const page = await open(s.url, { scheme, size, hash });
        if (hash === "#inbox") await page.keyboard.press("d");
        if (hash === "#settings") await page.getByLabel("Subscription", { exact: true }).selectOption("Gemini").then(() => page.getByRole("button", { name: "Add subscription" }).click());
        assert.deepEqual(await violations(page), [], `${scheme} ${size} ${hash}`);
        await shot(page, `${hash.slice(1)}-${size}-${scheme}`);
      }
      await s.close();
      store.close();
    });

// Intent: brief - break-ui: 200 agents and very long titles must not overflow, hide rows or crash.
test("200 agents with long unbroken titles: no overflow, every row present, scroll stays inside the panels", async () => {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  seedMany(store, 200);
  const s = await startServe({ store, repo: home, home, github: fakeGithub() });
  for (const size of ["wide", "narrow"] as const) {
    let page = await open(s.url, { size, hash: "#team" });
    assert.equal(await page.locator("tbody tr").count(), 200);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `team overflows at ${size}`);
    await shot(page, `team-200-${size}`);
    page = await open(s.url, { size });
    const rows = await page.locator('[role="option"]').count();
    assert.ok(rows > 100, `rows: ${rows}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".list")!.scrollWidth <= document.querySelector(".list")!.clientWidth), true, `inbox overflows at ${size}`);
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    assert.equal(await page.evaluate(() => document.querySelector(".detail")!.scrollWidth <= document.querySelector(".detail")!.clientWidth), true);
    await shot(page, `inbox-200-${size}`);
  }
  await s.close();
  store.close();
});

test("offline: a banner shows and deciding is disabled", async () => {
  const { s, done } = await served(3);
  const page = await open(s.url);
  await page.context().setOffline(true);
  await page.evaluate(() => dispatchEvent(new Event("offline")));
  assert.ok(await page.getByText("You're offline. Deciding waits until you're back.").isVisible());
  assert.equal(await page.getByRole("button", { name: /^Approve and merge/ }).isDisabled(), true);
  await done();
});

/** Two finished results that both write shared files; the second is the one a test sends back or merges. Agents are scripted: no model runs. */
async function scripted(verdict = "Verdict: pass") {
  const fx = fixtureRepo([], { "muster.json": JSON.stringify({ gate: "printf '# pass 5\\n# fail 0\\n'" }) });
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  const calls: AgentCtx[] = [];
  const agent: Agent = async (c) => {
    calls.push(c);
    if (c.role === "merge") return fakeAgent(c);
    if (c.role === "review") return { summary: verdict, costUsd: 0.01, inputTokens: 1, outputTokens: 1 };
    const k = /feature (\d+)/.exec(c.brief ?? "")![1];
    const note = /note: (.*)$/m.exec(c.brief ?? "")?.[1];
    await new Promise((ok) => setTimeout(ok, c.brief?.includes("note:") ? 300 : 0));
    writeFileSync(join(c.cwd, `f${k}.txt`), note ? `${k}\n${note}\n` : `${k}\n`);
    const title = `feat: add feature ${k}${note ? " again" : ""}`;
    return { summary: `Title: ${title}\n## Intent\nPeople asked for feature ${k}.\n## What changed\nAdds f${k}.txt.\n## Verified\nRan the gate.\n## Risk\nlow\n## Not done\nnothing`, costUsd: 0.1, inputTokens: 1, outputTokens: 1, session: `s${k}` };
  };
  const slow: Agent = async (c) => (c.role === "merge" ? (await new Promise((ok) => setTimeout(ok, 1200)), agent(c)) : agent(c));
  const id = store.createRun("claude", 2, await currentCommit(fx.dir), ["add feature 1", "add feature 2"]);
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent, agents: { claude: agent } });
  const s = await startServe({ store, repo: fx.dir, home, pollMs: 50, agents: { claude: slow }, github: fakeGithub() });
  return { fx, store, s, calls, done: async () => { await s.close(); store.close(); } };
}

// Intent: the goal - Send back (key s) beside Approve and merge: a note goes to the same agent on the result's branch; the result leaves the Inbox and returns only with new proof.
test("send back: s opens the note, the result leaves the Inbox, the redo returns on its own proof, nothing merged", async () => {
  const { s, fx, store, calls, done } = await scripted();
  const head = fx.git("rev-parse", "HEAD");
  const page = await open(s.url);
  assert.equal(await page.locator('[role="option"]').count(), 3);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  const title = await page.locator(".detail h2").innerText();
  await page.keyboard.press("s");
  assert.equal(await page.evaluate(() => document.activeElement!.id), "note");
  await shot(page, "send-back-note-1280-dark");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#note").count(), 0);
  await page.getByRole("button", { name: /^Send back/ }).click();
  const ys = await page.locator(".actions button").evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().top)));
  assert.equal(new Set(ys).size, 1, "Approve and merge, Send back and Drop stay in one row beside the open note");
  assert.ok((await page.locator("#note").boundingBox())!.y < ys[0], "the note sits above the buttons");
  await page.getByRole("button", { name: /^Send back/ }).click();
  assert.equal(await page.locator('[role="option"]').count(), 3, "an empty note sends nothing");
  assert.match(await page.locator(".err").innerText(), /needs a note/);
  await page.locator("#note").fill("also say hello");
  await page.getByRole("button", { name: /^Send back/ }).click();
  await page.waitForFunction((t) => ![...document.querySelectorAll('[role="option"]')].some((o) => o.textContent === t) , title);
  assert.equal(fx.git("rev-parse", "HEAD"), head, "sending back merged something");
  await page.waitForFunction(() => [...document.querySelectorAll('[role="option"]')].some((o) => /again/.test(o.textContent!)));
  assert.equal(store.task(2)!.verdict, "sent-back");
  const redo = calls.filter((c) => c.role === "code").at(-1)!;
  assert.match(redo.brief!, /note: also say hello/);
  assert.equal(redo.resume, "s2");
  await shot(page, "send-back-returned-1280-dark");
  await page.evaluate(() => (location.hash = "#team"));
  await page.waitForSelector("tbody tr");
  assert.ok((await page.locator("tbody tr td:first-child").allInnerTexts()).includes("Sent back"));
  await done();
});

// Intent: A41, A71 - Approve and merge on a conflict: the same agent fixes it, a senior review agrees, and the merge lands under that approval; the fix shows in Team only (captain's answer 4).
test("a forced conflict is fixed and merged under the one approval, with the fix visible in Team and not in the Inbox", async () => {
  const { s, fx, done } = await scripted();
  writeFileSync(join(fx.dir, "f1.txt"), "main\n");
  fx.git("add", "-A");
  fx.git("commit", "-qm", "main writes f1.txt too");
  const page = await open(s.url);
  await page.keyboard.press("j");
  assert.match(await page.locator(".detail h2").innerText(), /feature 1/);
  await page.getByRole("button", { name: /^Approve and merge/ }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('[role="option"]')].length <= 2);
  assert.equal(await page.locator('[role="option"]').allInnerTexts().then((r) => r.filter((x) => /feature 1/.test(x)).length), 0, "the fix shows no Inbox row");
  await page.evaluate(() => (location.hash = "#team"));
  await page.getByText("Merging", { exact: true }).waitFor();
  await shot(page, "conflict-fixing-team-1280-dark");
  await page.waitForFunction(() => [...document.querySelectorAll("tbody td:first-child")].some((c) => c.textContent === "Merged"));
  assert.equal(readFileSync(join(fx.dir, "f1.txt"), "utf8"), "main\n1\n");
  assert.equal(fx.git("status", "--porcelain").trim(), "");
  await shot(page, "conflict-merged-team-1280-dark");
  await done();
});

// Intent: A71 - a review that does not agree leaves main alone and returns the result flagged, the reason as the first sentence.
test("a conflict fix the senior review rejects returns the result to the Inbox flagged with the reason first", async () => {
  const { s, fx, done } = await scripted("Verdict: changes\n- [ask-you] the second line replaced main's text");
  writeFileSync(join(fx.dir, "f1.txt"), "main\n");
  fx.git("add", "-A");
  fx.git("commit", "-qm", "main writes f1.txt too");
  const head = fx.git("rev-parse", "HEAD");
  const page = await open(s.url);
  await page.keyboard.press("j");
  assert.match(await page.locator(".detail h2").innerText(), /feature 1/);
  await page.getByRole("button", { name: /^Approve and merge/ }).click();
  await page.getByRole("option", { name: /Flagged/ }).click();
  assert.equal(await page.locator(".detail .flag-line").first().innerText(), "Flagged: merging needed a fix and the senior review did not agree with the fix: the second line replaced main's text.");
  assert.equal(fx.git("rev-parse", "HEAD"), head);
  await shot(page, "conflict-flagged-1280-dark");
  await done();
});

// Intent: approved plan MUST-41 - each Inbox result has Description, Changes and Gate log tabs, read only, beside Approve and merge.
test("a result's Changes and Gate log tabs show its files, diff and full gate output", async () => {
  const { s, fx, done } = await served(2);
  try {
    const head = fx.git("rev-parse", "HEAD");
    const page = await open(s.url);
    await page.keyboard.press("j");
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await page.waitForSelector(".file-head");
    assert.equal(await page.locator(".file-head").innerText().then((t) => t.replace(/\s+/g, " ")), "f1.txt +1");
    assert.match(await page.locator(".diff-inline .dl.p").innerText(), /^\+\nAdded line 1:\n1$/, "the first file opens");
    await page.locator(".file-head").click();
    assert.equal(await page.locator(".dl.p").count(), 0, "a click closes it");
    await page.locator(".file-head").click();
    assert.equal(await page.locator(".diff-inline .dl.p").count(), 1);
    assert.equal(await page.locator("textarea").count(), 0, "read only");
    await shot(page, "inbox-changes-1280-dark");
    await page.getByRole("button", { name: "Gate log", exact: true }).click();
    assert.equal(await page.locator(".gatelog").innerText(), "# pass 5\n# fail 0");
    await shot(page, "inbox-gate-log-1280-dark");
    assert.deepEqual(await violations(page), []);
    assert.equal(await page.getByRole("button", { name: /^Approve and merge/ }).count(), 1);
    await page.getByRole("button", { name: "Description", exact: true }).click();
    assert.match(await page.locator(".detail").innerText(), /Tests ran: 5 passed\./);
    assert.equal(fx.git("rev-parse", "HEAD"), head);
  } finally {
    await done();
  }
});

// Intent: brief - Code is reached from a result's Open in Code, shows its diff and files read only, takes notes on lines, and Send notes back goes through Send back; nothing merges, no editing (A29).
test("Open in Code shows the diff read only; a note on a line goes back with Send notes back", async () => {
  const { s, fx, store, calls, done } = await scripted();
  try {
    const head = fx.git("rev-parse", "HEAD");
    const page = await open(s.url);
    await page.keyboard.press("j");
    await page.getByRole("link", { name: "Open in Code" }).click();
    await page.waitForSelector(".diff .dl");
    assert.match(page.url(), /#code\/1$/);
    assert.equal(await page.locator("main h1").innerText(), "Code");
    assert.deepEqual(await page.locator('[aria-label="Changed files"] .row').allInnerTexts().then((r) => r.map((x) => x.replace(/\s+/g, " "))), ["f1.txt +1"]);
    assert.equal(await page.locator(".dl.p").first().innerText(), "+\n1");
    assert.equal(await page.locator("textarea, [contenteditable]").count(), 0, "Code offers no way to edit");
    const send = page.getByRole("button", { name: "Send notes back" });
    assert.equal(await send.isDisabled(), true, "no notes, nothing to send");
    await page.getByRole("button", { name: /Added line 1: 1/ }).click();
    assert.equal(await page.evaluate(() => document.activeElement!.id), "cnote");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#cnote").count(), 0);
    await page.getByRole("button", { name: /Added line 1: 1/ }).click();
    await page.locator("#cnote").fill("name this better");
    await shot(page, "code-note-1280-dark");
    await page.getByRole("button", { name: "Add note" }).click();
    assert.equal(await page.locator(".cnote.saved").innerText().then((t) => t.split("\n")[0]), "name this better");
    assert.equal(await page.locator(".actions .muted").innerText(), "1 note");
    assert.deepEqual(await violations(page), []);
    await shot(page, "code-notes-1280-dark");
    await send.click();
    await page.waitForFunction(() => location.hash === "#inbox");
    await page.waitForFunction(() => [...document.querySelectorAll('[role="option"]')].some((o) => /again/.test(o.textContent!)));
    assert.equal(store.task(1)!.verdict, "sent-back");
    assert.equal(fx.git("rev-parse", "HEAD"), head, "sending notes merged something");
    const redo = calls.filter((c) => c.role === "code").at(-1)!;
    assert.match(redo.brief!, /f1\.txt, line 1 \(1\): name this better/);
  } finally {
    await done();
  }
});

// Intent: A138 - Code handles loading, error and offline as the Inbox does; a result already decided has no code to read.
test("Code says so when its result is gone, and shows offline", async () => {
  const { s, done } = await scripted();
  try {
    const page = await open(s.url, { hash: "#code/99" });
    await page.waitForSelector("main .err");
    assert.match(await page.locator("main .err").innerText(), /isn't in the Inbox any more\. Back to the Inbox/);
    await page.evaluate(() => (location.hash = "#code/1"));
    await page.waitForSelector(".diff .dl");
    await page.evaluate(() => dispatchEvent(new Event("offline")));
    assert.equal(await page.getByRole("button", { name: "Send notes back" }).isDisabled(), true);
  } finally {
    await done();
  }
});

// Intent: A118, A158 - Code at 880 px and in light mode keeps the Inbox's side-by-side list and detail and passes contrast.
test("Code at 880 px light mode: files and diff side by side, no overflow, no accessibility violations", async () => {
  const { s, done } = await scripted();
  try {
    const page = await open(s.url, { size: "narrow", scheme: "light", hash: "#code/1" });
    await page.waitForSelector(".diff .dl");
    const [l, d] = [await page.locator(".list").boundingBox(), await page.locator(".detail").boundingBox()];
    assert.ok(l!.x + l!.width <= d!.x && Math.abs(l!.y - d!.y) < 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole("button", { name: /Added line 1: 1/ }).click();
    await page.locator("#cnote").fill("x");
    await page.getByRole("button", { name: "Add note" }).click();
    assert.deepEqual(await violations(page), []);
    await shot(page, "code-880-light");
  } finally {
    await done();
  }
});

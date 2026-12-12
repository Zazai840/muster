import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page, type TestContext } from "playwright-core";
import { Store } from "../src/db.ts";
import { fakeAgent } from "../src/agents.ts";
import { startServe } from "../src/serve.ts";
import { fixtureRepo, fakeGithub } from "../test/helpers.ts";

const axe = createRequire(import.meta.url).resolve("axe-core");
const SHOTS = process.env.E2E_SHOTS ?? mkdtempSync(join(tmpdir(), "muster-shots-"));
mkdirSync(SHOTS, { recursive: true });
let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });

async function served(t: TestContext, spaces = 4) {
  const web = fixtureRepo([]);
  const api = fixtureRepo([]);
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  store.addProject({ name: "web", repo: web.dir, aliases: [], spaces });
  store.addProject({ name: "api", repo: api.dir, aliases: [], spaces });
  const s = await startServe({ store, repo: web.dir, home, pollMs: 50, agent: "fake", agents: { fake: fakeAgent }, github: fakeGithub() });
  process.env.E2E_HOME = home;
  t.after(async () => { await s.close(); store.close(); });
  return s;
}

async function open(url: string, o: { scheme?: "dark" | "light"; width?: number; hash?: string } = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1280, height: 800 }, colorScheme: o.scheme ?? "dark" });
  const page = await ctx.newPage();
  await page.goto(url + (o.hash ?? ""));
  await page.waitForSelector("main h1");
  return page;
}
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });
const ask = async (p: Page, text: string) => { await p.keyboard.press("Control+k"); await p.keyboard.type(text); await p.keyboard.press("Enter"); };

async function violations(page: Page) {
  await page.addScriptTag({ path: axe });
  const r = await page.evaluate(() => (globalThis as any).axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }));
  return r.violations.map((v: any) => `${v.id}: ${v.nodes.map((n: any) => n.target.join(" ")).join(" | ")}`);
}

// Intent: A34, A120, A170 - the bar is on every screen, opens with the shortcut, and says one placeholder.
test("the ask bar is on every screen and the shortcut focuses it", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  for (const hash of ["#inbox", "#team", "#planner", "#settings"]) {
    await page.evaluate((h) => (location.hash = h), hash);
    await page.locator("#ask-text").blur();
    await page.keyboard.press("Control+k");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ask-text", hash);
  }
  assert.equal(await page.locator("#ask-text").getAttribute("placeholder"), "Ask a question or start a mission");
  assert.equal(await page.locator("#ask-out").innerText(), "", "first use shows nothing under the bar");
});

// Intent: the captain's ask - "show me how muster works" ends in a drawn page; the bar says where it is and links to it.
test("a show-me ask ends in a drawn page on Outputs", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  // The captain's own words; two projects exist, so the bar asks which one first.
  await ask(page, "show me how muster works");
  await page.getByRole("button", { name: "web" }).click();
  await page.locator("[data-pick-go]").click();
  await page.locator("#ask-out a").waitFor();
  assert.equal(await page.evaluate(() => location.hash), "", "an answer keeps the person where they are");
  await page.locator("iframe.askframe").waitFor();
  const inline = page.frameLocator("iframe.askframe");
  assert.equal(await inline.locator("h1").innerText(), "How Muster works", "the answer is drawn under the bar, not only linked");
  // The page explains the flow: one labelled figure whose steps are in order, and the words are readable beside it.
  assert.match((await inline.locator("svg").first().getAttribute("aria-label"))!, /Ask.*plan.*works.*output/i);
  await page.locator("#ask-out details.words summary").click();
  assert.match(await page.locator("#ask-out .textalt").innerText(), /Every job ends in one output/);
  await shot(page, "ask-output-ready-1280-dark");
  await page.locator("#ask-out a").click();
  const frame = page.locator("iframe.outframe");
  await frame.waitFor();
  assert.equal(await frame.getAttribute("sandbox"), "");
  const doc = page.frameLocator("iframe.outframe");
  await doc.locator("svg").first().waitFor();
  assert.equal(await doc.locator("h1").innerText(), "How Muster works");
  assert.equal(await page.locator("#n-outputs").innerText(), "1");
  await shot(page, "outputs-page-1280-dark");
  await page.getByRole("button", { name: "Got it" }).click();
  await page.waitForFunction(() => document.querySelector("#n-outputs")?.textContent === "");
  assert.deepEqual(await violations(page), []);
});

// Intent: the captain's choice "Match output pages to Appearance" - an agent's page that uses the palette variables, and Muster's own page, are drawn dark in a dark window, light in a light one, and follow a change of Appearance without a reload.
test("output pages follow the window's Appearance", async (t) => {
  const s = await served(t);
  const store = new Store(join(process.env.E2E_HOME!, "muster.db"));
  const run = store.createRoutedRun("fake", 1, "", ["agent", "own"].map((goal) => ({ goal: `show ${goal}`, kind: "answer" as const, level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  const [agent, own] = store.tasks(run);
  store.update(agent.id, { status: "done", finished_at: 20, result: "Ask feeds Plan.", output: "<h1>Flow</h1><svg width='120' height='40'><rect id='r' width='100' height='30' style='fill:var(--panel)'/></svg>" });
  store.update(own.id, { status: "done", finished_at: 10, result: "Plain words.", output: null });
  const page = await open(s.url, { scheme: "dark", hash: "#outputs" });
  const paint = async (name: string) => {
    await page.getByRole("option", { name: new RegExp(name) }).click();
    await page.locator("#o-frame iframe").waitFor();
    const f = page.frameLocator("#o-frame iframe");
    await f.locator("body").waitFor();
    return f.locator("body").evaluate((b) => ({ bg: getComputedStyle(b).backgroundColor, text: getComputedStyle(b).color, panel: (b.querySelector("#r") ?? b.querySelector("figure"))?.getAttribute("id") === "r" ? getComputedStyle(b.querySelector("#r")!).fill : getComputedStyle(b.querySelector("figure")!).backgroundColor }));
  };
  const until = async (name: string, want: Record<string, string>) => {
    let got: Record<string, string> = {};
    for (let i = 0; i < 50; i++) { got = await paint(name); if (Object.entries(want).every(([k, v]) => got[k] === v)) return; await new Promise((ok) => setTimeout(ok, 100)); }
    assert.deepEqual(got, want, name);
  };
  const dark = { bg: "rgb(28, 28, 30)", text: "rgb(255, 255, 255)", panel: "rgb(44, 44, 46)" };
  const light = { bg: "rgb(229, 229, 234)", text: "rgb(28, 28, 30)", panel: "rgb(247, 247, 250)" };
  await until("show agent", dark);
  await shot(page, "output-agent-dark");
  await until("show own", dark);
  await page.emulateMedia({ colorScheme: "light" });
  await until("show own", light);
  await shot(page, "output-own-light");
  await until("show agent", light);
  await shot(page, "output-agent-light");
  store.close();
});

// Intent: finding output-appearance-keeps-reading-state - an Answer under the bar follows Appearance too, and words the reader opened stay open (and closed ones closed) when the palette changes, on the bar and on Outputs.
test("a change of Appearance repaints the Answer under the bar and keeps the words as the reader left them", async (t) => {
  const s = await served(t);
  const page = await open(s.url, { scheme: "dark" });
  await ask(page, "show me how web works");
  await page.locator("#ask-out iframe").waitFor();
  const bg = () => page.frameLocator("#ask-out iframe").locator("body").evaluate((b) => getComputedStyle(b).backgroundColor);
  const waitBg = async (want: string) => { for (let i = 0; i < 50 && (await bg()) !== want; i++) await new Promise((ok) => setTimeout(ok, 100)); assert.equal(await bg(), want); };
  await waitBg("rgb(28, 28, 30)");
  const words = page.locator("#ask-out details.words");
  assert.equal(await words.getAttribute("open"), null, "the words start closed");
  await words.locator("summary").click();
  // The browser reports a toggle a moment after the click; the repaint follows only once it has.
  await page.waitForFunction(() => document.querySelector("#ask-out details.words")?.open === true && Object.values(S.out.open).includes(true));
  await page.emulateMedia({ colorScheme: "light" });
  await waitBg("rgb(229, 229, 234)");
  assert.equal(await page.locator("#ask-out details.words").getAttribute("open"), "", "words the reader opened stay open");
  await page.locator("#ask-out details.words summary").click();
  await page.waitForFunction(() => Object.values(S.out.open).every((v) => v === false));
  await page.emulateMedia({ colorScheme: "dark" });
  await waitBg("rgb(28, 28, 30)");
  assert.equal(await page.locator("#ask-out details.words").getAttribute("open"), null, "words the reader closed stay closed");
});

// Intent: finding output-appearance-keeps-reading-state - the same Answer open under the bar and on Outputs keeps a reading state for each copy, so opening one leaves the other as it was.
test("the two copies of an Answer keep their own reading state through a change of Appearance", async (t) => {
  const s = await served(t);
  const page = await open(s.url, { scheme: "dark" });
  await ask(page, "show me how web works");
  await page.locator("#ask-out details.words").waitFor();
  await page.evaluate(() => (location.hash = "#outputs"));
  await page.locator("#o-frame details.words").waitFor();
  const bar = page.locator("#ask-out details.words"), outs = page.locator("#o-frame details.words");
  const states = () => Promise.all([bar.getAttribute("open"), outs.getAttribute("open")]);
  // The frame is replaced when the palette changes, so a read that lands on the old one is tried again.
  const outBg = () => page.frameLocator("#o-frame iframe").locator("body").evaluate((b) => getComputedStyle(b).backgroundColor).catch(() => "");
  const waitOutBg = async (want: string) => { for (let i = 0; i < 50 && (await outBg()) !== want; i++) await new Promise((ok) => setTimeout(ok, 100)); assert.equal(await outBg(), want); };
  assert.deepEqual(await states(), [null, null]);
  await bar.locator("summary").click();
  await page.waitForFunction(() => document.querySelector("#ask-out details.words")?.open === true && Object.keys(S.out.open).some((k) => k.endsWith("#askframe")));
  assert.deepEqual(await states(), ["", null], "opening the bar's words leaves the Outputs copy closed");
  await page.emulateMedia({ colorScheme: "light" });
  await waitOutBg("rgb(229, 229, 234)");
  assert.deepEqual(await states(), ["", null], "a repaint keeps each copy as it was");
  await outs.locator("summary").click();
  await bar.locator("summary").click();
  await page.waitForFunction(() => Object.entries(S.out.open).some(([k, v]) => k.endsWith("#askframe") && v === false) && Object.entries(S.out.open).some(([k, v]) => k.endsWith("#outframe") && v === true));
  await page.emulateMedia({ colorScheme: "dark" });
  await waitOutBg("rgb(28, 28, 30)");
  assert.deepEqual(await states(), [null, ""], "the copies swapped states and a repaint keeps that");
});

// Intent: DESIGN.md - light mode and the narrow window pass the same accessibility audit on Outputs, with the buttons in view.
test("Outputs passes the accessibility audit in light mode at 880 px", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "show me how web works");
  await page.locator("#ask-out a").waitFor();
  const narrow = await open(s.url, { scheme: "light", width: 880, hash: "#outputs" });
  await narrow.locator("iframe.outframe").waitFor();
  assert.equal(await narrow.getByRole("button", { name: "Got it" }).isVisible(), true);
  const box = await narrow.getByRole("button", { name: "Got it" }).boundingBox();
  assert.ok(box && box.y + box.height <= 800, "the buttons sit inside the window");
  await shot(narrow, "outputs-page-880-light");
  assert.deepEqual(await violations(narrow), []);
});

// Intent: the goal - a page an agent wrote cannot run code in the window.
test("a script inside an output page does not run", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "show me how web works");
  await page.locator("#ask-out a").waitFor();
  const id = (await (await fetch(`http://127.0.0.1:${s.port}/api/state`, { headers: { cookie: `muster=${s.token}` } })).json()).outputs[0].id;
  // A hostile page in the store, as an agent could write one.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(process.env.E2E_HOME!, "muster.db"));
  db.prepare("UPDATE tasks SET output=? WHERE id=?").run(`<p id="p">hostile</p><script>document.getElementById("p").dataset.ran="1"; fetch("/api/state")</script>`, id);
  db.close();
  // A new load, so the page the bar already drew is not the one cached.
  await page.evaluate((i) => (location.hash = `#outputs/${i}`), id);
  await page.reload();
  await page.locator("iframe.outframe").waitFor();
  const frame = (await page.locator("iframe.outframe").elementHandle().then((h) => h!.contentFrame()))!;
  await frame.locator("#p").waitFor();
  assert.equal(await frame.evaluate(() => document.getElementById("p")!.dataset.ran ?? null), null);
});

// Intent: A135, A171 - an unsure request asks for the project first; nothing starts until the person picks.
test("an unsure request asks which project, then starts a mission in the Planner", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "tidy things up");
  await page.getByRole("group", { name: "Pick a project" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Start" }).isDisabled(), true);
  assert.equal(await page.evaluate(() => fetch("/api/state").then((r) => r.json()).then((s) => s.team.length)), 0, "something started before the pick");
  await shot(page, "ask-pick-1280-dark");
  await page.getByRole("button", { name: "api" }).click();
  assert.equal(await page.getByRole("button", { name: "api" }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "Start" }).click();
  await page.waitForFunction(() => location.hash === "#planner");
  assert.equal(await page.locator("#ask-text").inputValue(), "");
});

// Intent: A133, A174 - one bar per mission with counts; a finished mission leaves the list for the empty words.
test("a mission shows one bar with counts, lists its jobs, then leaves when finished", async (t) => {
  process.env.MUSTER_FAKE_MS = "1200";
  t.after(() => { delete process.env.MUSTER_FAKE_MS; });
  const s = await served(t);
  const page = await open(s.url, { hash: "#planner" });
  assert.equal(await page.locator("main .empty").innerText(), "No missions yet. Start one?");
  await shot(page, "planner-empty-1280-dark");
  await ask(page, "@web add a limiter; write its docs; add a test");
  await page.locator(".bar").waitFor();
  const label = await page.locator(".bar").getAttribute("aria-label");
  assert.match(label!, /^\d of 3 done, \d running, 0 waiting on you$/);
  assert.match(await page.locator(".counts").innerText(), /^\d done · \d running · 0 waiting on you$/);
  await page.getByText("Jobs · 3").click();
  assert.equal(await page.getByRole("button", { name: /^Stop / }).count(), 3);
  await shot(page, "planner-mission-1280-dark");
  assert.deepEqual(await violations(page), []);
  await page.getByRole("button", { name: /^Stop add a test/ }).click();
  await page.waitForFunction(() => document.querySelector("main .empty"), undefined, { timeout: 15000 });
  assert.equal(await page.locator("main .empty").innerText(), "No missions yet. Start one?");
});

// Intent: A132, A156 - a mission of more than 10 jobs shows its split and starts only on approval.
test("a big mission shows its split first and starts when approved", async (t) => {
  const s = await served(t, 12);
  const page = await open(s.url, { hash: "#planner" });
  await ask(page, `@web ${Array.from({ length: 11 }, (_, i) => `job number ${i + 1}`).join("; ")}`);
  await page.getByRole("button", { name: "Approve split" }).waitFor();
  assert.equal(await page.locator(".jobs li").count(), 11);
  assert.equal(await page.evaluate(() => fetch("/api/state").then((r) => r.json()).then((s) => s.team.length)), 0);
  await shot(page, "planner-split-1280-dark");
  assert.deepEqual(await violations(page), []);
  await page.getByRole("button", { name: "Approve split" }).click();
  await page.waitForFunction(() => fetch("/api/state").then((r) => r.json()).then((s) => s.team.length === 11));
});

// Intent: A85, A118 - light mode and the narrow window keep the bar and the Planner readable.
test("light mode and 880 px width pass the accessibility audit with the bar and a mission", async (t) => {
  process.env.MUSTER_FAKE_MS = "1500";
  t.after(() => { delete process.env.MUSTER_FAKE_MS; });
  const s = await served(t);
  const page = await open(s.url, { scheme: "light", width: 880, hash: "#planner" });
  await ask(page, "@web one; two");
  await page.locator(".bar").waitFor();
  await shot(page, "planner-880-light");
  assert.deepEqual(await violations(page), []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

async function hostile(s: Awaited<ReturnType<typeof served>>, page: Page, html: string) {
  const id = (await (await fetch(`http://127.0.0.1:${s.port}/api/state`, { headers: { cookie: `muster=${s.token}` } })).json()).outputs[0].id;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(process.env.E2E_HOME!, "muster.db"));
  db.prepare("UPDATE tasks SET output=? WHERE id=?").run(html, id);
  db.close();
  // A new load, so the page the bar already drew is not the one cached.
  await page.evaluate((i) => (location.hash = `#outputs/${i}`), id);
  await page.reload();
  await page.locator("iframe.outframe").waitFor();
  return (await page.locator("iframe.outframe").elementHandle().then((h) => h!.contentFrame()))!;
}

// Intent: finding output-frame-network - a link or form in an agent's page cannot send the frame to the web.
test("a link in an output page does not navigate the frame", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "show me how web works");
  await page.locator("#ask-out a").waitFor();
  const requests: string[] = [];
  page.on("request", (r) => { if (r.url().startsWith("http://127.0.0.1:9")) requests.push(r.url()); });
  const frame = await hostile(s, page, `<p id="p">hostile</p><a id="l" href="http://127.0.0.1:9/x">go</a><svg viewBox="0 0 20 20" width="40"><a id="sl" href="http://127.0.0.1:9/y"><rect id="r" width="20" height="20"/></a></svg><form action="http://127.0.0.1:9/z"><button id="b">send</button></form><img src="http://127.0.0.1:9/i.png"><meta http-equiv="refresh" content="0;url=http://127.0.0.1:9/m"><template><a href="http://127.0.0.1:9/t">hiddenlink</a></template>`);
  await frame.locator("#p").waitFor();
  assert.equal(await frame.locator("body a, body form, body img[src], body meta").count(), 0, "navigating parts are gone");
  assert.equal(await frame.evaluate(() => document.body.innerHTML.includes("hiddenlink") || document.querySelectorAll("template").length > 0), false, "no template carries a link past the cleaning");
  await frame.getByText("go", { exact: true }).click();
  await frame.locator("#r").click({ force: true });
  await page.waitForTimeout(300);
  assert.equal(await frame.locator("#p").innerText(), "hostile", "the frame still shows its page");
  assert.deepEqual(requests, [], "nothing reached outside the window");
});

// Intent: finding output-keyboard - the arrow keys move between outputs, and the page being read stays mounted while the team's state refreshes.
test("arrow keys move between outputs and a refresh does not reload the page", async (t) => {
  process.env.MUSTER_FAKE_MS = "1";
  t.after(() => { delete process.env.MUSTER_FAKE_MS; });
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "@web show me one; show me two");
  await page.waitForFunction(() => fetch("/api/state").then((r) => r.json()).then((st) => st.outputs.length === 2));
  await page.evaluate(() => (location.hash = "#outputs"));
  const rows = page.locator('[data-okey]');
  await rows.first().focus();
  await page.locator("iframe.outframe").waitFor();
  await page.evaluate(() => ((window as any).kept = document.querySelector("iframe.outframe")));
  await page.keyboard.press("ArrowDown");
  assert.equal(await rows.nth(1).getAttribute("aria-selected"), "true");
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.okey), await rows.nth(1).getAttribute("data-okey"), "focus follows the selection");
  await page.keyboard.press("ArrowUp");
  assert.equal(await rows.first().getAttribute("aria-selected"), "true");
  await page.waitForFunction(() => document.querySelector("iframe.outframe"));
  await page.evaluate(() => ((window as any).kept = document.querySelector("iframe.outframe")));
  // Reading the other output changes the state the window receives.
  const other = await rows.nth(1).getAttribute("data-okey");
  await page.evaluate((id) => fetch("/api/outputs/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: Number(id) }) }), other);
  await page.waitForFunction(() => document.querySelectorAll(".dot").length === 1);
  assert.equal(await page.evaluate(() => (window as any).kept === document.querySelector("iframe.outframe")), true, "the frame was replaced by a refresh");
});

// Intent: finding output-frame-reloads-after-disclosure - opening the words and then an unrelated refresh leave the frame, the open disclosure and the focus on it exactly as they were, on Outputs and under the bar.
test("opening the words and then an unrelated refresh keep the frame, the disclosure and its focus", async (t) => {
  process.env.MUSTER_FAKE_MS = "1";
  t.after(() => { delete process.env.MUSTER_FAKE_MS; });
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "@web show me one; show me two");
  await page.waitForFunction(() => fetch("/api/state").then((r) => r.json()).then((st) => st.outputs.length === 2));
  const surfaces: [string, string][] = [["#ask-out", "iframe.askframe"], ["#o-frame", "iframe.outframe"]];
  for (const [i, [scope, frame]] of surfaces.entries()) {
    if (i === 1) await page.evaluate(() => (location.hash = "#outputs"));
    await page.locator(`${scope} ${frame}`).first().waitFor();
    await page.evaluate((f) => ((window as any).kept = document.querySelector(f)), `${scope} ${frame}`);
    const summary = page.locator(`${scope} details.words summary`).first();
    await summary.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => Object.values(S.out.open).includes(true));
    // Reading a different output changes the state the window receives, which repaints both surfaces.
    // Each pass marks an output unread by the person as read; one that is still unread is chosen so the state really changes.
    const unread: number = await page.evaluate(() => fetch("/api/state").then((r) => r.json()).then((st) => st.outputs.find((o: any) => !o.seen)?.id ?? -1));
    assert.ok(unread > 0, `${scope}: an unread output is left to change the state`);
    await page.evaluate((id) => fetch("/api/outputs/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }), unread);
    await page.waitForFunction((id) => S.data.outputs.find((o: any) => o.id === id)?.seen === true, unread);
    assert.equal(await page.evaluate((f) => (window as any).kept === document.querySelector(f), `${scope} ${frame}`), true, `${scope}: the frame was replaced by a refresh`);
    assert.equal(await page.locator(`${scope} details.words`).first().getAttribute("open"), "", `${scope}: the words stay open`);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "SUMMARY", `${scope}: the focus stays on the disclosure`);
    // Intent: finding output-frame-reloads-after-disclosure - a refresh that lands before the browser has reported a toggle must not put the old state back.
    const closedAtOnce = await page.evaluate((sc) => { const d = document.querySelector(`${sc} details.words`) as HTMLDetailsElement; d.open = false; render(); return d.open; }, scope);
    assert.equal(closedAtOnce, false, `${scope}: a repaint before the toggle event reopened the disclosure`);
    await page.waitForFunction((sc) => Object.entries(S.out.open).some(([k, v]) => k.endsWith(sc === "#ask-out" ? "#askframe" : "#outframe") && v === false), scope);
  }
});

// Intent: finding output-load-never-retries - a page that failed to load can be tried again, and a loaded page then draws.
test("a failed page load offers Try again", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "show me how web works");
  await page.locator("#ask-out a").waitFor();
  const fresh = await open(s.url, { hash: "#outputs" });
  await fresh.close();
  const p2 = await open(s.url);
  await p2.route("**/api/output*", (r) => r.abort());
  await p2.evaluate(() => (location.hash = "#outputs"));
  await p2.getByRole("button", { name: "Try again" }).waitFor();
  await p2.unroute("**/api/output*");
  await p2.getByRole("button", { name: "Try again" }).click();
  await p2.locator("iframe.outframe").waitFor();
});

// Intent: finding ask-bar-only-links - every Answer of a mission is drawn under the bar, each with a link to its output. A line from the bar has one kind (the chip decides), so the mission is all Answers.
test("a mission of several answers draws each under the bar with its link", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "@web show me one; show me two");
  await page.waitForFunction(() => document.querySelectorAll("iframe.askframe").length === 2, undefined, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll("#ask-out a").length === 2, undefined, { timeout: 15000 });
  for (const f of await page.locator("iframe.askframe").all()) assert.equal(await f.contentFrame()!.locator("h1").innerText(), "How Muster works");
});

// Intent: finding ask-inline-frame-reloads - a refresh of the team's state leaves the answer under the bar mounted, and a failed load can be retried there.
test("the answer under the bar stays mounted through a refresh and can retry a failed load", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await page.route("**/api/output*", (r) => r.abort());
  await ask(page, "show me how web works");
  await page.getByRole("button", { name: "Try again" }).waitFor();
  await page.unroute("**/api/output*");
  await page.getByRole("button", { name: "Try again" }).click();
  await page.locator("iframe.askframe").waitFor();
  await page.evaluate(() => ((window as any).kept = document.querySelector("iframe.askframe")));
  const id = (await (await fetch(`http://127.0.0.1:${s.port}/api/state`, { headers: { cookie: `muster=${s.token}` } })).json()).outputs[0].id;
  await page.evaluate((i) => fetch("/api/outputs/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: i }) }), id);
  await page.waitForFunction(() => document.querySelector("#n-outputs")?.textContent === "");
  assert.equal(await page.evaluate(() => (window as any).kept === document.querySelector("iframe.askframe")), true, "the answer was reloaded by a refresh");
});

// Intent: finding planned-proposal-output-unlinked - a Propose job's output opens that job's own options on Proposals.
test("a Propose output opens its own options", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  // The bar gives a whole line one kind, so a Planner-labelled mix is started through the service, as an approved split would be.
  await page.evaluate(() => fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "@web propose a settings page; add a limiter" }) }));
  await page.waitForFunction(() => fetch("/api/state").then((r) => r.json()).then((st) => st.outputs.some((o: any) => o.kind === "propose")), undefined, { timeout: 15000 });
  await page.evaluate(() => (location.hash = "#outputs"));
  await page.locator("[data-okey]").first().waitFor();
  await page.locator("[data-okey]", { hasText: "Propose" }).first().click();
  await page.getByRole("button", { name: "Open the options" }).click();
  await page.waitForFunction(() => location.hash === "#proposals");
  assert.match(await page.locator("main").innerText(), /settings page/);
});

// Intent: finding ask-inline-frame-reloads - an Answer already drawn under the bar stays mounted while a sibling Answer lands.
test("a sibling answer landing does not reload the answer being read", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/output*", async (r) => { if (++calls > 1) await gate; await r.continue(); });
  await ask(page, "@web show me one; show me two");
  await page.locator("iframe.askframe").waitFor();
  assert.equal(await page.locator("iframe.askframe").count(), 1, "the second answer is still loading");
  await page.evaluate(() => ((window as any).kept = document.querySelector("iframe.askframe")));
  await page.locator("#ask-links a").first().focus();
  const focused = await page.evaluate(() => (document.activeElement as HTMLAnchorElement).getAttribute("href"));
  release();
  await page.waitForFunction(() => document.querySelectorAll("iframe.askframe").length === 2, undefined, { timeout: 15000 });
  assert.equal(await page.evaluate(() => (window as any).kept === document.querySelector("iframe.askframe")), true, "the first answer was replaced");
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLAnchorElement).getAttribute("href")), focused, "the focused link lost focus when a sibling landed");
});

// Intent: finding ask-watch-after-drop - the bar's wait ends when the service confirms the split is gone, not on the click: a refused Drop leaves it waiting, a confirmed one (or one from another window) ends it.
test("the bar's wait follows the confirmed state of a dropped split", async (t) => {
  const s = await served(t, 12);
  const page = await open(s.url);
  await ask(page, `@web show me one; ${Array.from({ length: 11 }, (_, i) => `job number ${i + 1}`).join("; ")}`);
  await page.getByRole("button", { name: "Approve split" }).waitFor();
  await page.waitForFunction(() => /waits for your approval/.test(document.querySelector("#ask-out")?.textContent ?? ""));
  await page.route("**/api/mission/drop", (r) => r.abort());
  await page.getByRole("button", { name: "Drop" }).first().click();
  await new Promise((r) => setTimeout(r, 400));
  assert.match(await page.locator("#ask-out").innerText(), /waits for your approval/, "a lost Drop request cleared the wait");
  await page.unroute("**/api/mission/drop");
  // Dropped from another window: the service no longer lists the mission.
  const other = await open(s.url);
  await other.getByRole("button", { name: "Drop" }).first().click().catch(() => {});
  await other.goto(s.url + "#planner");
  await other.getByRole("button", { name: "Drop" }).first().click();
  await page.waitForFunction(() => (document.querySelector("#ask-out")?.textContent ?? "") === "");
});

// Intent: finding ask-watch-after-drop - a split dropped before the ask's own answer reaches the window (so the window never saw it listed) still ends the wait.
test("a split dropped before the ask answers does not leave the bar waiting", async (t) => {
  const s = await served(t, 12);
  const page = await open(s.url);
  const other = await open(s.url);
  await page.route("**/api/ask", async (r) => {
    const resp = await r.fetch();
    const { mission } = await resp.json();
    await other.evaluate((id) => fetch("/api/mission/drop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }), mission);
    // The drop is saved before the ask's answer is released to the window.
    await other.waitForFunction(() => fetch("/api/state").then((x) => x.json()).then((st) => st.droppedMissions.length === 1));
    await r.fulfill({ response: resp });
  });
  await ask(page, `@web show me one; ${Array.from({ length: 11 }, (_, i) => `job number ${i + 1}`).join("; ")}`);
  await page.waitForFunction(() => fetch("/api/state").then((x) => x.json()).then((st) => st.droppedMissions.length === 1));
  // The window clears its input in the same step that installs the watch and draws the bar, so an empty input says the ask's answer was consumed.
  await page.waitForFunction(() => (document.querySelector("#ask-text") as HTMLInputElement | null)?.value === "");
  assert.equal(await page.getByRole("status", { name: "Working on it" }).count(), 0, "the bar kept waiting on a dropped split");
  assert.equal(await page.getByRole("button", { name: "Approve split" }).count(), 0);
});

// Intent: finding output-reprocesses-markup - a page prepared for its job is not cleaned again when the window redraws or the person returns to it, however many outputs are listed.
test("each of many outputs is prepared once however often the window redraws", async (t) => {
  const s = await served(t);
  const store = new Store(join(process.env.E2E_HOME!, "muster.db"));
  const N = 27;
  const run = store.createRoutedRun("fake", 1, "", Array.from({ length: N + 1 }, (_, n) => ({ goal: `show ${n}`, kind: "answer" as const, level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  const ids = store.tasks(run).map((x) => x.id);
  ids.slice(0, N).forEach((id, n) => store.update(id, { status: "done", finished_at: 100 - n, result: `r${n}`, output: `<h1>Page ${n}</h1><svg viewBox='0 0 9 9'><rect width='9' height='9'/></svg>` }));
  const page = await open(s.url, { hash: "#outputs" });
  await page.addInitScript(() => { (window as any).prepared = 0; const make = document.createElement.bind(document); document.createElement = ((n: string, o?: any) => ((n === "template" && ((window as any).prepared += 1)), make(n, o))) as any; });
  await page.reload();
  await page.waitForFunction((n) => document.querySelectorAll("[data-okey]").length === n, N);
  const opened = async (n: number) => page.frameLocator("iframe.outframe").getByRole("heading", { name: `Page ${n}` }).waitFor();
  await page.locator("[data-okey]").first().focus();
  await opened(0);
  for (let n = 1; n < N; n++) { await page.keyboard.press("ArrowDown"); await opened(n); }
  const before = await page.evaluate(() => (window as any).prepared);
  assert.ok(before >= N, `every page was prepared at least once (${before})`);
  // An unrelated change makes the window draw again: one more output appears in its list, which is the window's own sign that it redrew.
  store.update(ids[N], { status: "done", finished_at: 200, result: "late", output: "<h1>Late</h1><svg viewBox='0 0 9 9'><rect width='9' height='9'/></svg>" });
  await page.waitForFunction((n) => document.querySelectorAll("[data-okey]").length === n + 1, N);
  await page.locator("[data-okey]", { hasText: "show 0" }).first().click().catch(() => {});
  for (let n = 0; n < 3; n++) await page.keyboard.press("ArrowUp");
  assert.equal(await page.evaluate(() => (window as any).prepared), before, "a page was cleaned again");
  store.close();
});

// Intent: finding page-can-omit-answer - a figure whose size comes from the page's own stylesheet (by id) is drawn with that size on the bar and on Outputs, and its words stay readable on both.
test("a styled figure is drawn at its stylesheet's size, with readable words, under the bar and on Outputs", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "show me the STYLED figure");
  await page.getByRole("button", { name: "web" }).click();
  await page.locator("[data-pick-go]").click();
  const sizeIn = async (sel: string) => {
    const box = await page.frameLocator(sel).locator("rect#box").boundingBox();
    return box && Math.round(box.width);
  };
  await page.locator("iframe.askframe").waitFor();
  await page.frameLocator("iframe.askframe").locator("rect#box").waitFor();
  assert.equal(await sizeIn("iframe.askframe"), 120, "the bar draws the stylesheet's width");
  const readable = async (scope: string) => {
    const words = page.locator(`${scope} details.words`);
    assert.equal(await words.getAttribute("open"), "", `${scope}: a page with its own styles shows its words open`);
    const text = await page.locator(`${scope} .textalt`).innerText();
    assert.match(text, /Ask leads to Plan/, "the figure's own meaning");
    assert.match(text, /The figure shows Ask leading to Plan\./, "the agent's written words");
  };
  await readable("#ask-out");
  await page.locator("#ask-out a").click();
  await page.frameLocator("iframe.outframe").locator("rect#box").waitFor();
  assert.equal(await sizeIn("iframe.outframe"), 120, "Outputs draws the same width");
  await readable("#o-frame");
});

// Intent: finding page-can-omit-answer - an element selector in the page's stylesheet sizes a bare figure (kept, drawn at that size), and a stylesheet that cannot reach the only shape leaves a known blank (replaced), on the bar and on Outputs.
// Intent: finding output-nested-geometry-context - a quoted attribute value holding a space still sizes its shape (drawn), and a name in an ancestor position inside :is() does not (replaced).
for (const [word, drawn] of [["ELEMSTYLE", true], ["UNRELATED", false], ["ATTRSTYLE", true], ["ATTROTHER", false], ["ATTRUPPER", true], ["ATTRENTITY", false], ["ATTRNBSP", false], ["ATTRNBSPMATCH", true], ["ATTRNUM", true], ["ATTRAMPUPPER", false], ["ATTRAMPMATCH", true], ["ANCESTORIS", false]] as const) {
  test(`${word}: a stylesheet ${drawn ? "that reaches" : "that cannot reach"} the figure: ${drawn ? "drawn at its size" : "replaced by the written answer"} on the bar and on Outputs`, async (t) => {
    const s = await served(t);
    const page = await open(s.url);
    await ask(page, `show me the ${word} figure`);
    await page.getByRole("button", { name: "web" }).click();
    await page.locator("[data-pick-go]").click();
    await page.locator("#ask-out iframe").waitFor();
    const check = async (scope: string) => {
      const f = page.frameLocator(`${scope} iframe`);
      if (drawn) {
        await f.locator("rect").waitFor();
        assert.equal(Math.round((await f.locator("rect").boundingBox())!.width), 120, `${scope}: the stylesheet's width`);
      } else {
        await f.locator("body").getByText("The answer is written here, outside the drawing.").waitFor();
        assert.equal(await f.locator("rect.nothing").count(), 0, `${scope}: blank agent drawing mounted`);
      }
    };
    await check("#ask-out");
    await page.locator("#ask-out a").click();
    await check("#o-frame");
  });
}

// Intent: finding page-can-omit-answer - a fragment whose only shape nothing sizes (a class with no stylesheet) is a known blank: Muster's readable page replaces it on the bar and on Outputs.
test("a known blank figure is replaced by the written answer on the bar and on Outputs", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  await ask(page, "show me the BLANKSHAPE figure");
  await page.getByRole("button", { name: "web" }).click();
  await page.locator("[data-pick-go]").click();
  await page.locator("#ask-out iframe").waitFor();
  const shown = async (scope: string) => {
    const f = page.frameLocator(`${scope} iframe`);
    await f.locator("body").getByText("The answer is written here, outside the drawing.").waitFor();
    assert.equal(await f.locator("rect.nothing").count(), 0, `${scope}: blank agent drawing mounted`);
  };
  await shown("#ask-out");
  await page.locator("#ask-out a").click();
  await shown("#o-frame");
});

// Intent: finding output-reprocesses-markup - a reply for an earlier state of a job, arriving after the reply for its current state, neither replaces the page being read nor evicts it, and nothing is fetched again.
test("a late reply for an earlier state leaves the current page mounted", async (t) => {
  const s = await served(t);
  const store = new Store(join(process.env.E2E_HOME!, "muster.db"));
  const run = store.createRoutedRun("fake", 1, "", [{ goal: "add a limiter", kind: "change", level: "default", project: "web", base: null, route: { how: "assigned", why: "t" } }]);
  const id = store.tasks(run)[0].id;
  const facts = { gate: { state: "failed", tail: "# fail 2" }, tests: { added: [], edited: [], deleted: [] }, heldOut: { state: "not run", reason: "x" }, report: { state: "ok", title: "feat: limiter" } };
  store.update(id, { status: "done", finished_at: 5, branch: "muster/x", facts: JSON.stringify(facts), result: "Title: feat: limiter" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  let requests = 0, release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/output?*", async (r) => { if (requests++ === 0) await gate; await r.continue(); });
  await page.goto(s.url + "#outputs");
  await page.waitForFunction(() => document.querySelector("#o-list [data-okey]"));
  store.update(id, { verdict: "dropped", decided_at: Date.now() });
  await page.waitForFunction(() => /then Done/.test(document.querySelector("iframe.outframe")?.getAttribute("srcdoc") ?? ""));
  release();
  await page.waitForTimeout(500);
  assert.equal(requests, 2, "the earlier state was fetched once and the current one once");
  assert.match((await page.locator("iframe.outframe").getAttribute("srcdoc"))!, /then Done/);
  assert.deepEqual(await page.evaluate((i) => Object.keys(S.out.pages).filter((k) => k.startsWith(`${i}|`)).length, id), 1);
  await ctx.close();
  store.close();
});

// Intent: finding output-actions-start-duplicate-jobs - a follow-up answered late on one output never clears or overwrites what is typed on another, and its message stays with its own output.
test("a follow-up sent from one output does not disturb the draft on another", async (t) => {
  const s = await served(t);
  const store = new Store(join(process.env.E2E_HOME!, "muster.db"));
  const run = store.createRoutedRun("fake", 1, "", [0, 1].map((n) => ({ goal: `show ${n}`, kind: "answer" as const, level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  store.tasks(run).forEach((x, n) => store.update(x.id, { status: "done", finished_at: 10 - n, result: `answer ${n}`, output: `<h1>Output ${n}</h1>` }));
  const page = await open(s.url, { hash: "#outputs" });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/outputs/follow-up", async (r) => { await gate; await r.continue(); });
  await page.getByRole("option", { name: /show 0/ }).waitFor();
  await page.getByRole("button", { name: "Ask a follow-up" }).click();
  await page.locator("#ofollow").fill("question for zero");
  await page.getByRole("button", { name: "Ask a follow-up" }).click();
  // The first request is still pending: the person moves to the other output and starts typing there.
  await page.getByRole("option", { name: /show 1/ }).click();
  await page.getByRole("button", { name: "Ask a follow-up" }).click();
  await page.locator("#ofollow").fill("question for one");
  release();
  await page.getByRole("option", { name: /show 0/ }).click();
  await page.getByText("Asked. The answer will appear here.").waitFor();
  await page.getByRole("option", { name: /show 1/ }).click();
  assert.equal(await page.locator("#ofollow").inputValue(), "question for one", "the draft on the other output survived");
  assert.equal(await page.getByText("Asked. The answer will appear here.").count(), 0, "the message belongs to the first output");
  store.close();
});

// Intent: finding output-actions-start-duplicate-jobs - an action that succeeds clears only the draft it sent: Save as a doc leaves an unsent follow-up, and a follow-up keeps what was typed after it was sent.
test("a successful action keeps text it did not send", async (t) => {
  const s = await served(t);
  const store = new Store(join(process.env.E2E_HOME!, "muster.db"));
  const run = store.createRoutedRun("fake", 1, "", [{ goal: "show it", kind: "answer", level: "default", project: "web", base: null, route: { how: "assigned", why: "t" } }]);
  store.update(store.tasks(run)[0].id, { status: "done", finished_at: 5, result: "an answer", output: "<h1>Answer</h1>" });
  const page = await open(s.url, { hash: "#outputs" });
  let release!: () => void, gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/outputs/follow-up", async (r) => { await gate; await r.continue(); });
  await page.getByRole("button", { name: "Ask a follow-up" }).click();
  await page.locator("#ofollow").fill("an unsent question");
  await page.getByRole("button", { name: "Save as a doc" }).click();
  release();
  await page.getByText("Saving it as a doc.").waitFor();
  assert.equal(await page.locator("#ofollow").inputValue(), "an unsent question", "Save as a doc does not send the follow-up, so it keeps it");
  gate = new Promise<void>((r) => (release = r));
  await page.locator('[data-oact="follow-yes"]').click();
  await page.locator("#o-foot").getByText("Sending...").waitFor();
  await page.locator("#ofollow").fill("an unsent question and then more");
  release();
  await page.getByText("Asked. The answer will appear here.").waitFor();
  assert.equal(await page.locator("#ofollow").inputValue(), "an unsent question and then more", "text typed after the send stays");
  store.close();
});

// Intent: finding output-actions-start-duplicate-jobs - pressing Save as a doc twice before the answer comes back starts one job, and both actions are unavailable meanwhile.
test("a repeated press on an output action starts one job", async (t) => {
  const s = await served(t);
  const store = new Store(join(process.env.E2E_HOME!, "muster.db"));
  const run = store.createRoutedRun("fake", 1, "", [{ goal: "show it", kind: "answer", level: "default", project: "web", base: null, route: { how: "assigned", why: "t" } }]);
  const id = store.tasks(run)[0].id;
  store.update(id, { status: "done", finished_at: 5, result: "an answer", output: "<h1>Answer</h1>" });
  const page = await open(s.url, { hash: "#outputs" });
  let sent = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/outputs/follow-up", async (r) => { sent++; await gate; await r.continue(); });
  const doc = page.getByRole("button", { name: "Save as a doc" });
  await doc.waitFor();
  await doc.dispatchEvent("click");
  await doc.dispatchEvent("click");
  assert.equal(await doc.isDisabled(), true, "Save as a doc stays unavailable while it is sending");
  assert.equal(await page.getByRole("button", { name: "Ask a follow-up" }).isDisabled(), true);
  assert.match(await page.locator("#o-foot").innerText(), /Sending/);
  release();
  await page.waitForFunction(() => /Saving it as a doc/.test(document.querySelector("#o-foot")?.textContent ?? ""));
  assert.equal(sent, 1, "one press, one request");
  assert.equal(store.runIds().length, 2, "one new job");
  store.close();
});

// Intent: finding output-flag-disagrees-with-inbox - an output page fetched while a result needs the person is fetched again once it is decided, never served from the old state.
test("a decided result's page is drawn again with its new state", async (t) => {
  const s = await served(t);
  const store = new Store(join(process.env.E2E_HOME!, "muster.db"));
  const run = store.createRoutedRun("fake", 1, "", [{ goal: "add a limiter", kind: "change", level: "default", project: "web", base: null, route: { how: "assigned", why: "t" } }]);
  const id = store.tasks(run)[0].id;
  const facts = { gate: { state: "failed", tail: "# fail 2" }, tests: { added: [], edited: [], deleted: [] }, heldOut: { state: "not run", reason: "x" }, report: { state: "ok", title: "feat: limiter" } };
  store.update(id, { status: "done", finished_at: 5, branch: "muster/x", facts: JSON.stringify(facts), result: "Title: feat: limiter" });
  const page = await open(s.url, { hash: "#outputs" });
  const track = () => page.frameLocator("iframe.outframe").locator("svg.track").getAttribute("aria-label");
  assert.match((await track())!, /Needs you/);
  store.update(id, { verdict: "dropped", decided_at: Date.now() });
  await page.waitForFunction(() => /dropped/.test(document.querySelector("#o-head")?.textContent ?? ""));
  await page.waitForFunction(() => /then Done/.test(document.querySelector("iframe.outframe")?.getAttribute("srcdoc") ?? ""));
  assert.match((await track())!, /then Done/);
  // The page kept for the earlier state is gone: one page and one set of words per job.
  assert.deepEqual(await page.evaluate((i) => [Object.keys(S.out.pages), Object.keys(S.out.words)].map((k) => k.filter((x) => x.startsWith(`${i}|`)).length), id), [1, 1]);
  store.close();
});

// Intent: finding validation-follow-up-visible-content - both actions carry what the window displays for an output: the words under an agent's page (a label repeated only past the written answer's cutoff, and an answer that already says the page's words) and Muster's own fallback page for a drawing that draws nothing. The displayed text is read from the rendered window, not from the route's data.
test("Ask a follow-up and Save as a doc carry the text the window displays", async (t) => {
  const s = await served(t);
  const store = new Store(join(process.env.E2E_HOME!, "muster.db"));
  const label = "Ask leads to Plan";
  const fig = `<style>rect{fill:red}</style><svg role='img' aria-label='${label}'><rect width='9' height='9'/></svg>`;
  const run = store.createRoutedRun("fake", 1, "", ["past", "said", "blank", "near", "change"].map((goal) => ({ goal: `show ${goal}`, kind: (goal === "change" ? "change" : "answer") as "answer" | "change", level: "default" as const, project: "web", base: null, route: { how: "assigned" as const, why: "t" } })));
  const [past, said, blank, near, change] = store.tasks(run);
  store.update(past.id, { status: "done", finished_at: 30, result: `${"Long answer. ".repeat(20_000)}${label}`, output: fig });
  store.update(said.id, { status: "done", finished_at: 20, result: `${label}. ${"Long answer. ".repeat(20_000)}`, output: fig });
  store.update(blank.id, { status: "done", finished_at: 10, result: "The written answer, on Muster's own page.", output: "<svg><rect class='x'/></svg>" });
  store.update(near.id, { status: "done", finished_at: 5, result: `${"word ".repeat(9_990)}NEARTAIL`, output: "<svg><rect class='x'/></svg>" });
  // A Change whose report has long sections with marks deep inside: what its page shows and what a follow-up carries are read from the window and the captured goal, not from the route.
  const facts = JSON.stringify({ gate: { state: "passed", tail: "" }, tests: { added: [], edited: [], deleted: [] }, heldOut: { state: "not run", reason: "none" }, report: { state: "ok", title: "feat: x", sides: true } });
  store.update(change.id, { status: "done", finished_at: 4, facts, result: `Title: feat: x\n## Intent\nWHYMARK\n## What changed\n${"word ".repeat(4_000)}MIDMARK ${"word ".repeat(26_000)}\n## Before\nBEFOREMARK\n## After\nAFTERMARK\n## Verified\nCHECKSMARK\n## Risk\nlow\n## Not done\nnothing` });
  const page = await open(s.url, { hash: "#outputs" });
  const flat = (x: string) => x.replace(/\s+/g, " ").trim();
  let runs = store.runIds().length;
  for (const [name, isBlank] of [["show past", false], ["show said", false], ["show blank", true], ["show near", true], ["show change", true]] as const) {
    await page.getByRole("option", { name: new RegExp(name === "show change" ? "feat: x" : name) }).click();
    await page.locator("#o-frame iframe").waitFor();
    const shown = flat(isBlank ? await page.frameLocator("#o-frame iframe").locator("body").innerText() : await page.locator("#o-frame .textalt").innerText());
    assert.ok(shown.length > 0, `${name}: something is displayed`);
    // Muster's own page draws a figure with an accessible description that is carried as the figure's meaning but not painted as text.
    const described = isBlank ? await page.frameLocator("#o-frame iframe").locator("[aria-label]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? "")) : [];
    assert.equal(described.length > 0, isBlank, `${name}: the fallback's figure is described, an agent page's words are not`);
    // Save as a doc exists only on a finished Answer, so the Change is followed up the one way.
    for (const action of name === "show change" ? (["follow"] as const) : (["follow", "doc"] as const)) {
      await page.getByRole("button", { name: "Ask a follow-up" }).click();
      await page.locator("#ofollow").fill("more");
      if (action === "follow") await page.locator('[data-oact="follow-yes"]').click();
      else await page.getByRole("button", { name: "Save as a doc" }).click();
      for (let i = 0; i < 100 && store.runIds().length <= runs; i++) await new Promise((ok) => setTimeout(ok, 100));
      runs = store.runIds().length;
      const goal = store.tasks(store.runIds().at(-1)!)[0].goal;
      const body = /^Original request: [^\n]*\n\nThe result[^\n]*:\n([\s\S]*)$/.exec(goal.split("--- Reference: the earlier result, for context only ---\n")[1] ?? "");
      assert.ok(body, `${name}, ${action}: the reference is present`);
      assert.equal(flat(described.reduce((text, d) => text.replace(d, " "), body![1])), shown, `${name}, ${action}: carries the text the window shows, plus the figure's description`);
      assert.ok(described.every((d) => body![1].includes(d)), `${name}, ${action}: and carries the figure's description`);
      if (name === "show change") {
        for (const m of ["WHYMARK", "MIDMARK", "BEFOREMARK", "AFTERMARK", "CHECKSMARK"]) assert.ok(shown.includes(m) && body![1].includes(m), `${name}: ${m} is on the page and in the carried text`);
        // Each heading is looked for after the one before it, so the order is the page's own.
        let at = 0;
        for (const h of ["Why", "What changed", "Before", "After", "Checks"]) { at = shown.indexOf(h, at); assert.ok(at >= 0, `${name}: the heading ${h} follows the one before it`); at += h.length; }
        for (const [h, m] of [["Why", "WHYMARK"], ["What changed", "MIDMARK"], ["Before", "BEFOREMARK"], ["After", "AFTERMARK"], ["Checks", "CHECKSMARK"]]) assert.ok(shown.indexOf(m) > shown.indexOf(h), `${name}: ${m} sits after its heading ${h}`);
      }
      if (name === "show near") assert.ok(body![1].includes("NEARTAIL") && shown.endsWith("NEARTAIL"), "a near-limit fallback keeps its visible tail in both the window and the action");
    }
  }
  store.close();
});

// Intent: the captain's choice of an ask-bar chip - the bar names Answer, Change or Propose for the typed line before it starts, ⌘J switches it, and the choice reaches every job.
test("the bar's chip names what the line will start and ⌘J switches it", async (t) => {
  const s = await served(t);
  const page = await open(s.url);
  const chip = page.locator("#ask-kind");
  assert.equal(await chip.isHidden(), true, "no chip for an empty bar");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("@web show me how muster works");
  assert.equal(await chip.innerText(), "Answer");
  await shot(page, "chip-answer");
  await page.keyboard.press("Control+j");
  assert.equal(await chip.innerText(), "Change");
  await page.keyboard.press("Control+j");
  assert.equal(await chip.innerText(), "Propose");
  await page.keyboard.type("!");
  assert.equal(await chip.innerText(), "Propose", "a switched chip keeps the person's choice while they type");
  await page.keyboard.press("Control+j");
  assert.equal(await chip.innerText(), "Answer", "the three kinds cycle");
  await page.keyboard.press("Control+j");
  assert.equal(await chip.innerText(), "Change");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => location.hash === "#planner");
  const tasks = await page.evaluate(() => fetch("/api/state").then((r) => r.json()).then((st) => st.missions.flatMap((m: any) => m.jobs.map((j: any) => j.kind))));
  assert.deepEqual(tasks, ["change"]);
  assert.equal(await chip.isHidden(), true, "the chip leaves with the line");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("@web add a limiter");
  assert.equal(await chip.innerText(), "Change", "the next line is guessed afresh");
  await page.evaluate(() => (document.querySelector("#ask-text") as HTMLInputElement).blur());
  await chip.click();
  assert.equal(await chip.innerText(), "Propose", "pressing the chip also switches it");
  assert.deepEqual(await violations(page), []);
});

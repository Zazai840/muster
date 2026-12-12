import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { Store } from "../src/db.ts";
import { fakeAgent } from "../src/agents.ts";
import { startServe } from "../src/serve.ts";
import { fixtureRepo, fakeGithub } from "../test/helpers.ts";
import { open, shot, violations } from "./page.ts";

async function served(t: TestContext) {
  const web = fixtureRepo([]);
  const api = fixtureRepo([]);
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  store.addProject({ name: "web", repo: web.dir, aliases: [], spaces: 2 });
  store.addProject({ name: "api", repo: api.dir, aliases: [], spaces: 2 });
  const s = await startServe({ store, repo: web.dir, home, pollMs: 50, agent: "fake", agents: { fake: fakeAgent }, github: fakeGithub() });
  t.after(async () => { await s.close(); store.close(); });
  return s;
}
const ask = async (p: import("playwright-core").Page, text: string) => { await p.keyboard.press("Control+k"); await p.keyboard.type(text); await p.keyboard.press("Enter"); };

// Intent: A31, A130, A33, A129, A40, A128, A139 - the whole journey on one screen: options, a note on an element, Revising, old and new, approve, and the person stays on Proposals.
test("a proposal: note an element, watch it revise, compare versions, approve, stay on Proposals", async (t) => {
  process.env.MUSTER_FAKE_MS = "1500";
  t.after(() => { delete process.env.MUSTER_FAKE_MS; });
  const s = await served(t);
  const page = await open(s.url, { hash: "#proposals" });
  assert.equal(await page.locator("main .empty").innerText(), 'No proposals yet. Ask the bar to "Propose …" something.');
  await ask(page, "Propose a settings page");
  await page.waitForFunction(() => location.hash === "#proposals" && document.querySelector(".opt"));
  assert.equal(await page.locator(".opt").count(), 2, "options sit side by side");
  assert.equal(await page.getByRole("button", { name: "Approve" }).isDisabled(), true, "nothing is approved before a pick");
  await shot(page, "proposals-ready-1280-dark");
  assert.deepEqual(await violations(page), []);

  // Try it: a linked element opens its screen; Notes mode: a click leaves a note.
  await page.getByRole("button", { name: "Try it" }).click();
  await page.getByRole("button", { name: /^Open details/ }).click();
  assert.equal(await page.getByRole("group", { name: "Details" }).count(), 1);
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await page.getByRole("button", { name: /^Title/ }).click();
  await page.locator("#pnote").fill("Make the title larger");
  await page.getByRole("button", { name: "Add note" }).click();
  assert.equal(await page.locator(".el.noted").count(), 1);
  await page.getByRole("button", { name: /^Service/ }).click();
  await page.locator("#pnote").fill("Name the store");
  await page.getByRole("button", { name: "Add note" }).click();
  await shot(page, "proposals-notes-1280-dark");
  await page.getByRole("button", { name: "Send notes · 2" }).click();

  // Revising: it stays in the list with a bar.
  await page.locator(".prow .bar").waitFor();
  assert.match(await page.locator(".prow").first().innerText(), /Revising/);
  assert.equal(await page.getByRole("button", { name: "Approve" }).isDisabled(), true);
  await shot(page, "proposals-revising-1280-dark");
  await page.waitForFunction(() => !document.querySelector(".prow .bar"), undefined, { timeout: 15000 });

  // Old and new side by side.
  await page.getByRole("button", { name: "Old and new" }).click();
  assert.equal(await page.locator(".pane").count(), 4);
  assert.deepEqual(await page.locator(".pane .otitle").allInnerTexts(), ["Short form", "Short form (revised)", "Service", "Service (revised)"]);
  await shot(page, "proposals-old-new-1280-dark");
  assert.deepEqual(await violations(page), []);

  // Approve: Muster cannot tell the project, so it asks; the person stays on Proposals.
  await page.getByLabel("Option B").check();
  await page.getByRole("button", { name: "Approve B" }).click();
  await page.getByRole("group", { name: "Pick a project" }).waitFor();
  await page.getByRole("button", { name: "api" }).click();
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByText(/^Approved: Service \(revised\)/).waitFor();
  assert.equal(await page.evaluate(() => location.hash), "#proposals");
  assert.equal(await page.evaluate(() => fetch("/api/state").then((r) => r.json()).then((s) => s.missions.length)), 1);
  await shot(page, "proposals-approved-1280-dark");
});

// Intent: A130 - highlighting words in a mock-up leaves a note on them, as clicking an element does.
test("highlighting words opens a note on them", async (t) => {
  const s = await served(t);
  const page = await open(s.url, { hash: "#proposals" });
  await ask(page, "Propose a settings page");
  await page.locator(".opt").first().waitFor();
  await page.getByRole("button", { name: /^Open details/ }).first().dblclick();
  await page.waitForSelector("#pnote");
  const label = await page.locator("label[for=pnote]").innerText();
  assert.match(label, /Note on “/);
  assert.match(label, /\(option A\)/);
});

// Intent: A85, A118, A47 - light mode and a narrow window stay readable; Hold keeps a proposal in the list.
test("light mode at 880 px passes the audit, and Hold keeps the proposal", async (t) => {
  const s = await served(t);
  const page = await open(s.url, { scheme: "light", size: "narrow", hash: "#proposals" });
  await ask(page, "Propose a settings page");
  await page.locator(".opt").first().waitFor();
  await page.getByRole("button", { name: "Hold" }).click();
  await page.getByText("Held. Approve it when you're ready.").waitFor();
  await shot(page, "proposals-held-880-light");
  assert.deepEqual(await violations(page), []);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, shot, violations } from "./page.ts";
import { Store } from "../src/db.ts";
import { startServe } from "../src/serve.ts";
import { fakeGithub, fixtureRepo } from "../test/helpers.ts";

/** A service with no team yet: the state of someone opening Muster for the first time. */
async function bare(github: ReturnType<typeof fakeGithub>, signedBefore = false) {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  if (signedBefore) writeFileSync(join(home, "github.json"), JSON.stringify({ user: "me" }));
  const store = new Store(join(home, "muster.db"));
  const s = await startServe({ store, repo: home, home, github, pollMs: 100 });
  return { s, store, home, done: async () => { await s.close(); store.close(); } };
}
const repos = () => ({ "me/web": fixtureRepo([]).dir, "me/api": fixtureRepo([]).dir, "me/docs": fixtureRepo([]).dir });
const mainButtons = (p: Awaited<ReturnType<typeof open>>) => p.locator("main button.main:visible").count();

// Intent: A114, A24 - first use on the Inbox: sign in, pick repos, spaces created; from sign-in to the first space ready well inside 2 minutes.
test("first use: sign in, pick repos, watch the spaces start, land on the Inbox", async () => {
  const gh = fakeGithub(repos(), { user: null });
  gh.st.delayMs = 1500;
  const { s, done } = await bare(gh);
  const page = await open(s.url);
  assert.equal(await page.locator("main h1").innerText(), "Inbox");
  assert.deepEqual(await page.locator(".firstrun h2").allInnerTexts(), ["Sign in to GitHub", "Pick repos", "Spaces created"]);
  assert.equal(await mainButtons(page), 1);
  await shot(page, "first-use-1-sign-in-dark");

  const t0 = Date.now();
  await page.getByRole("button", { name: "Sign in to GitHub" }).click();
  await page.getByText("ABCD-1234").waitFor();
  assert.match(await page.locator(".firstrun").innerText(), /github\.com\/login\/device/);
  gh.st.user = "me";
  await page.getByLabel("me/web").waitFor({ timeout: 8000 });
  assert.match(await page.locator(".firstrun").innerText(), /Signed in as me\./);
  assert.equal(await page.getByRole("button", { name: "Add project" }).isDisabled(), true);
  await page.getByLabel("me/web").check();
  await page.getByLabel("me/api").check();
  await page.getByLabel("Spaces for each project").fill("2");
  await shot(page, "first-use-2-pick-dark");
  await page.getByRole("button", { name: "Add 2 projects" }).click();

  const bar = page.getByRole("progressbar", { name: "Starting spaces" });
  await bar.waitFor();
  assert.match(await page.locator(".setup > p").first().innerText(), /^About \d+m \d\ds left$/);
  const [b, steps] = [await bar.boundingBox(), await page.locator(".steps").boundingBox()];
  assert.ok(b!.y + b!.height < steps!.y, "the bar and time left sit above the steps");
  assert.ok((await page.locator(".steps li").allInnerTexts()).some((t) => /Fetch web\s+Starting/.test(t)));
  await shot(page, "first-use-3-starting-dark");

  await page.waitForFunction(() => document.querySelector("main .empty:not(.first)"), null, { timeout: 15000 });
  assert.equal(await page.locator("main .empty").innerText(), "Nothing needs you. Start a mission?");
  assert.ok(Date.now() - t0 < 120_000, "first run took over 2 minutes");
  await done();
});

// Intent: A117 - the sign-in expired: only a full sign-in screen shows until the person signs in.
test("an expired sign-in replaces the whole window until the person signs in again", async () => {
  const gh = fakeGithub(repos(), { user: null });
  const { s, done } = await bare(gh, true);
  const page = await open(s.url);
  assert.equal(await page.locator("main h1").innerText(), "Sign in to GitHub");
  assert.equal(await page.locator(".side").isVisible(), false);
  assert.equal(await mainButtons(page), 1);
  await shot(page, "no-access-dark");
  await page.getByRole("button", { name: "Sign in to GitHub" }).click();
  await page.getByText("ABCD-1234").waitFor();
  gh.st.user = "me";
  await page.waitForSelector(".side:visible", { timeout: 8000 });
  assert.equal(await page.locator("main h1").innerText(), "Inbox");
  await done();
});

// Intent: A121, A105, A45 - Spaces is list and detail with Add project as its one main action; starting shows bar and time left above the steps; closing confirms first.
test("spaces: list and detail, Add project sheet, steps above, close asks first", async () => {
  const gh = fakeGithub(repos());
  gh.st.delayMs = 1200;
  const { s, store, done } = await bare(gh, true);
  const page = await open(s.url, { hash: "#spaces" });
  assert.equal(await page.locator("main h1").innerText(), "Spaces");
  assert.ok(await page.getByText("No projects yet.").isVisible());
  assert.equal(await mainButtons(page), 1);

  await page.getByRole("button", { name: "Add project" }).click();
  const dialog = page.getByRole("dialog", { name: "Add project" });
  await dialog.waitFor();
  await dialog.getByLabel("me/web").waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Add project" }).count(), 1);
  await page.getByLabel("Search your repos").fill("do");
  assert.deepEqual(await dialog.locator(".repos label").allInnerTexts(), ["me/docs"]);
  await page.getByLabel("Search your repos").fill("zzz");
  assert.equal(await dialog.locator("#repo-list").innerText(), "No repos match “zzz”.");
  assert.equal(await dialog.locator("#repo-list button").count(), 0);
  await page.getByLabel("Search your repos").fill("do");
  await page.waitForTimeout(400);
  await shot(page, "spaces-sheet-dark");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.count(), 0);

  await page.getByRole("button", { name: "Add project" }).click();
  await dialog.getByLabel("me/web").check();
  await dialog.getByLabel("Spaces for each project").fill("3");
  await dialog.getByRole("button", { name: "Add project" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("progressbar").waitFor();
  assert.match(await page.locator('[role="option"]').first().innerText(), /web\s+\d of 3 spaces ready/);
  await shot(page, "spaces-starting-dark");
  await page.getByText("About", { exact: false }).first().waitFor();
  // Done: the window goes to the Inbox at once (A168).
  await page.waitForFunction(() => location.hash === "#inbox", null, { timeout: 15000 });
  assert.equal(await page.locator("main h1").innerText(), "Inbox");
  await page.getByRole("link", { name: "Spaces" }).click();
  await page.locator(".slots li").first().waitFor();
  assert.deepEqual(await page.locator(".slots li").allInnerTexts(), ["web/1\nReady", "web/2\nReady", "web/3\nReady"]);
  await shot(page, "spaces-ready-dark");

  await page.getByRole("button", { name: "Close space" }).click();
  assert.ok(await page.getByText("Close space web/3?").isVisible());
  assert.equal(store.project("web")!.spaces, 3, "closing happened before the confirm");
  await page.getByRole("button", { name: "Keep" }).click();
  assert.equal(store.project("web")!.spaces, 3);
  await page.getByRole("button", { name: "Close space" }).click();
  await shot(page, "spaces-close-confirm-dark");
  await page.locator(".confirm").getByRole("button", { name: "Close space" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".slots li").length === 2);
  assert.equal(store.project("web")!.spaces, 2);
  await done();
});

// Intent: A79 - a failed step shows under its item: what happened, then what next.
test("spaces: a failed fetch shows its line and Retry finishes it", async () => {
  const { s, done } = await bare(fakeGithub({ "me/web": fixtureRepo([]).dir }, { failClone: ["me/web"] }), true);
  const page = await open(s.url, { hash: "#spaces" });
  await page.getByRole("button", { name: "Add project" }).click();
  await page.getByLabel("me/web").check();
  await page.getByRole("dialog").getByRole("button", { name: "Add project" }).click();
  const line = page.getByRole("alert").filter({ hasText: "Fetch web didn't finish" });
  await line.waitFor();
  assert.match(await line.innerText(), /could not read from remote repository me\/web\. Retry\?/);
  await shot(page, "spaces-failed-dark");
  await page.getByRole("button", { name: "Retry" }).click();
  await page.waitForFunction(() => location.hash === "#inbox");
  await done();
});

// Intent: brief - WCAG AA in light and dark, at both widths, on the new screens and states.
for (const scheme of ["dark", "light"] as const)
  for (const size of ["wide", "narrow"] as const)
    test(`no WCAG AA violations on Spaces, first use and sign-in: ${scheme}, ${size}`, async () => {
      const gh = fakeGithub(repos(), { user: null });
      const a = await bare(gh);
      let page = await open(a.s.url, { scheme, size });
      assert.deepEqual(await violations(page), [], `first use, sign in ${scheme} ${size}`);
      await page.getByRole("button", { name: "Sign in to GitHub" }).click();
      await page.getByText("ABCD-1234").waitFor();
      assert.deepEqual(await violations(page), [], `first use, code ${scheme} ${size}`);
      gh.st.user = "me";
      await page.getByLabel("me/web").waitFor({ timeout: 8000 });
      await page.getByLabel("me/web").check();
      assert.deepEqual(await violations(page), [], `first use, pick ${scheme} ${size}`);
      await shot(page, `first-use-pick-${size}-${scheme}`);
      await a.done();

      const b = await bare(fakeGithub(repos()), true);
      page = await open(b.s.url, { scheme, size, hash: "#spaces" });
      assert.deepEqual(await violations(page), [], `spaces empty ${scheme} ${size}`);
      await page.getByRole("button", { name: "Add project" }).click();
      await page.getByLabel("me/web").waitFor();
      await page.waitForTimeout(500);
      assert.deepEqual(await violations(page), [], `sheet ${scheme} ${size}`);
      await page.getByLabel("me/web").check();
      await page.getByRole("dialog").getByRole("button", { name: "Add project" }).click();
      await page.waitForFunction(() => location.hash === "#inbox");
      await page.getByRole("link", { name: "Spaces" }).click();
      await page.locator(".slots li").first().waitFor();
      assert.deepEqual(await violations(page), [], `spaces detail ${scheme} ${size}`);
      await shot(page, `spaces-${size}-${scheme}`);
      await b.done();

      const c = await bare(fakeGithub(repos(), { user: null }), true);
      page = await open(c.s.url, { scheme, size });
      assert.deepEqual(await violations(page), [], `no access ${scheme} ${size}`);
      await shot(page, `no-access-${size}-${scheme}`);
      await c.done();
    });

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, shot, violations } from "./page.ts";
import { Store } from "../src/db.ts";
import { startServe } from "../src/serve.ts";
import { fakeGithub } from "../test/helpers.ts";

// Intent: A28 - Muster is open source and shows its licence text; A196 - the text is one link at the foot of Settings, with a Back control.
test("Settings opens the licence text from the LICENSE file, and Back returns to Settings", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const store = new Store(join(home, "muster.db"));
  const s = await startServe({ store, repo: home, home, github: fakeGithub(), pollMs: 100 });
  t.after(async () => { await s.close(); store.close(); });
  const page = await open(s.url, { hash: "#settings" });
  await page.getByRole("link", { name: "Licence" }).scrollIntoViewIfNeeded();
  await shot(page, "settings-licence-link");
  await page.getByRole("link", { name: "Licence" }).click();
  await page.waitForSelector(".licence");
  assert.equal(await page.locator("main h1").innerText(), "Licence");
  const file = readFileSync(join(import.meta.dirname, "..", "LICENSE"), "utf8");
  assert.equal(await page.locator(".licence").textContent(), file);
  assert.deepEqual(await violations(page), []);
  await shot(page, "licence-page");
  await page.getByRole("button", { name: "Back" }).click();
  await page.waitForFunction(() => document.querySelector("main h1")?.textContent === "Settings");
  assert.equal(await page.locator("main h1").innerText(), "Settings");
  assert.equal(await page.locator(".licence").count(), 0);
});

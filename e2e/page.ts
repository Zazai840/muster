import { before, after } from "node:test";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

const axe = createRequire(import.meta.url).resolve("axe-core");
const SHOTS = process.env.E2E_SHOTS ?? mkdtempSync(join(tmpdir(), "muster-shots-"));
mkdirSync(SHOTS, { recursive: true });
let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });

const SIZES = { wide: { width: 1280, height: 800 }, narrow: { width: 880, height: 700 } } as const;

export async function open(url: string, o: { size?: keyof typeof SIZES; scheme?: "dark" | "light"; reduce?: boolean; hash?: string } = {}) {
  const ctx = await browser.newContext({ viewport: SIZES[o.size ?? "wide"], colorScheme: o.scheme ?? "dark", reducedMotion: o.reduce ? "reduce" : "no-preference" });
  const page = await ctx.newPage();
  await page.goto(url + (o.hash ?? ""));
  await page.waitForSelector("main h1");
  return page;
}
export const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });
export const merged = (p: Page) => p.locator("#merged").innerText();

export async function violations(page: Page) {
  await page.addScriptTag({ path: axe });
  const r = await page.evaluate(() => (globalThis as any).axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }));
  return r.violations.map((v: any) => `${v.id}: ${v.nodes.map((n: any) => n.target.join(" ") + (n.any[0]?.message ? ` (${n.any[0].message})` : "")).join(" | ")}`);
}


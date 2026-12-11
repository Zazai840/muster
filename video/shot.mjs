// node shot.mjs <scene-id> <seconds...>  → out/<id>@<t>.png, for looking at a scene without recording it.
import { chromium } from "playwright-core";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdirSync } from "node:fs";
const here = dirname(fileURLToPath(import.meta.url));
const [id, ...times] = process.argv.slice(2);
mkdirSync(join(here, "out"), { recursive: true });
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
await page.goto(pathToFileURL(join(here, "scenes", `${id}.html`)).href + "?seek");
for (const t of times) {
  await page.evaluate((t) => window.seek(t), Number(t));
  await page.screenshot({ path: join(here, "out", `${id}@${t}.png`) });
}
await browser.close();

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, type Project } from "../src/db.ts";
import { readAnswer, routeByRules, routeLines } from "../src/route.ts";
import { fixtureRepo, muster, finish } from "./helpers.ts";

const project = (name: string, aliases: string[], repo = `/work/${name}`): Project => ({ name, aliases, repo, spaces: 2, provider: "local" });
const team = [project("web", ["site", "frontend"]), project("api", ["backend", "server"]), project("webhooks", ["hooks"])];
const pick = (r: ReturnType<typeof routeByRules>) => (r && "projects" in r.pick ? [r.pick.route.how, ...r.pick.projects] : r?.pick);

// Intent: MUST-8 spec part 2, step 1 - a leading @name, after a rigour prefix, names the project and is not part of the goal.
test("step 1: a leading @name or other name picks the project and leaves the goal", () => {
  assert.deepEqual(pick(routeByRules("@web fix the login timeout", "/elsewhere", team)), ["at-name", "web"]);
  assert.equal(routeByRules("@Site fix the login timeout", "/elsewhere", team)!.goal, "fix the login timeout");
  assert.deepEqual(routeByRules("@webhooks retry failures", "/elsewhere", team)!.pick, { projects: ["webhooks"], route: { how: "at-name", why: "@webhooks names webhooks" } });
  const typo = routeByRules("@wbe fix it", "/elsewhere", team)!.pick;
  assert.equal("how" in typo && typo.how, "unsure", "an @name that is no project is a question, not a guess");
});

// Intent: spec - the folder you ask from wins over words; a project inside another is found from its own folder.
test("step 2: the current folder picks its project, the innermost when nested", () => {
  const nested = [project("mono", [], "/work/mono"), project("tool", [], "/work/mono/tools/cli")];
  assert.deepEqual(pick(routeByRules("fix the site", "/work/mono/src", nested)), ["folder", "mono"]);
  assert.deepEqual(pick(routeByRules("fix the site", "/work/mono/tools/cli/src", nested)), ["folder", "tool"]);
  assert.equal(routeByRules("fix the site", "/work/monorepo", nested), null, "a folder that only shares a name prefix is not inside");
});

// Intent: spec step 3 - whole words, case-insensitive; two projects named is unsure, never a pick.
test("step 3: whole-word name or other name; overlapping names and two matches do not guess", () => {
  assert.deepEqual(pick(routeByRules("The SITE header is broken", "/x", team)), ["words", "web"]);
  assert.match((routeByRules("fix the site header", "/x", team)!.pick as { route: { why: string } }).route.why, /"site" is web's other name/);
  assert.deepEqual(pick(routeByRules("retry the hooks that failed", "/x", team)), ["words", "webhooks"]);
  assert.deepEqual(pick(routeByRules("make web faster", "/x", team)), ["words", "web"]);
  assert.equal(routeByRules("the website needs work", "/x", team), null, "web is not a whole word in website");
  assert.equal(routeByRules("add the field to the api and show it on the site", "/x", team), null, "two projects named: left to the model, which may split");
  assert.equal(routeByRules("tidy the build scripts", "/x", team), null);
});

// Intent: spec step 4 - the model answers names and a confidence; only a confident answer naming real projects counts.
test("step 4 answer: only a confident answer naming registered projects is taken", () => {
  assert.deepEqual(readAnswer('Sure: {"projects":["API"],"confidence":"high"}', team), { names: ["api"] });
  assert.deepEqual(readAnswer('{"projects":["web","api","web"],"confidence":"high"}', team), { names: ["web", "api"] });
  for (const bad of ['{"projects":["api"],"confidence":"low"}', '{"projects":["nope"],"confidence":"high"}', '{"projects":[],"confidence":"high"}', "api, I think", '{"projects":["api"]']) assert.equal(readAnswer(bad, team), null, bad);
});

// Intent: the captain chose "one task per project" for a request that touches two, and "ask me" when unsure.
test("routeLines: a split makes one task per project, an unsure line waits, a failing model call asks", async () => {
  const web = fixtureRepo([]), api = fixtureRepo([]);
  const projects = [project("web", ["site"], realpathSync(web.dir)), project("api", [], realpathSync(api.dir))];
  const env = (answer: () => Promise<{ summary: string }>) => ({
    cwd: "/nowhere", projects, headOf: async (n: string) => `head-of-${n}`,
    agent: async () => ({ costUsd: 0.5, inputTokens: 9, outputTokens: 3, ...(await answer()) }),
  });
  const two = await routeLines(["careful: add the field and show it"], "default", env(async () => ({ summary: '{"projects":["api","web"],"confidence":"high"}' })));
  assert.deepEqual(two.map((t) => [t.project, t.base, t.level, t.usage?.costUsd]), [["api", "head-of-api", "careful", 0.5], ["web", "head-of-web", "careful", undefined]]);
  assert.match(two[1].goal, /^add the field and show it\n\n\(This request needs api and web\. Do only the part that belongs in web\.\)$/);
  assert.equal(two[0].route.how, "split");

  const vague = await routeLines(["tidy up"], "default", env(async () => ({ summary: '{"projects":["web"],"confidence":"low"}' })));
  assert.deepEqual([vague[0].project, vague[0].route.how, vague[0].usage?.costUsd], [null, "unsure", 0.5]);
  const broke = await routeLines(["tidy up"], "default", env(async () => { throw new Error("offline"); }));
  assert.match(broke[0].route.why, /model call failed: offline/);
  const none = await routeLines(["tidy up"], "default", { ...env(async () => ({ summary: "" })), projects: [] });
  assert.equal(none[0].route.how, "unsure");
});

// Intent: MUST-8 spec - one end-to-end run with two projects whose tasks land in the right repos, each routing
// step shown in status with its reason, an unsure task waiting, and muster assign sending it on.
test("end to end: lines route by @name, words, model, then wait; assign and resume finish the last", async () => {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const away = realpathSync(mkdtempSync(join(tmpdir(), "muster-away-")));
  const web = fixtureRepo([], { "README.md": "# Storefront\nCheckout pages, the cart and login screens.\n" });
  const api = fixtureRepo([], { "README.md": "# Billing service\nInvoices, ledgers and the orders endpoint.\n" });
  const run = (args: string[]) => finish(muster(away, args, { MUSTER_HOME: home }));
  for (const [d, n, aka] of [[web.dir, "web", "site"], [api.dir, "api", "backend"]]) assert.equal((await run(["project", "add", d, "--name", n, "--aka", aka])).code, 0);
  const goalsFile = join(away, "goals.txt");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(goalsFile, ["@web fix the login timeout", "speed up the backend queries", "careful: reconcile the invoices ledger", "tidy things up"].join("\n") + "\n");

  const r = await run(["run", goalsFile, "--agent", "fake"]);
  const out = r.out;
  assert.match(out, /\n1\s+web\s+default\s+done/);
  assert.match(out, /\n2\s+api\s+default\s+done/);
  assert.match(out, /\n3\s+api\s+careful\s+/);
  assert.match(out, /\n4\s+\?\s+default\s+needs-you/);
  assert.match(out, /project: at-name: @web names web/);
  assert.match(out, /project: words: "backend" is api's other name/);
  assert.match(out, /project: model: read api's README, files and commits/);
  assert.match(out, /project: unsure: the model was not sure which of api, web\n\s+choose with: muster assign 4 <project>/);
  assert.equal(web.branches().length, 1);
  assert.equal(api.branches().length, 2);

  const s = new Store(join(home, "muster.db"));
  assert.ok(s.task(3)!.cost_usd! > 0.002, "the routing call's cost is on the task");
  assert.equal(s.task(4)!.cost_usd, 0.002, "an unsure task still records what its routing call cost");
  s.close();

  assert.match((await run(["assign", "4", "nope"])).out, /no project nope/);
  assert.match((await run(["assign", "1", "web"])).out, /task 1 is not waiting for a project/);
  assert.match((await run(["assign", "4", "web"])).out, /Task 4 goes to web/);
  const again = await run(["resume"]);
  assert.match(again.out, /\n4\s+web\s+default\s+done/);
  assert.match(again.out, /project: assigned: you assigned it to web/);
  assert.equal(web.branches().length, 2);
});

// Intent: spec - `muster ask` routes one request the same way and runs it.
test("muster ask routes one request from the words and runs it in that project", async () => {
  const home = mkdtempSync(join(tmpdir(), "muster-home-"));
  const away = realpathSync(mkdtempSync(join(tmpdir(), "muster-away-")));
  const web = fixtureRepo([]);
  const run = (args: string[]) => finish(muster(away, args, { MUSTER_HOME: home }));
  await run(["project", "add", web.dir, "--name", "web", "--aka", "site"]);
  const r = await run(["ask", "quick: shrink the site logo", "--agent", "fake"]);
  assert.match(r.out, /\n1\s+web\s+quick\s+done/);
  assert.match(r.out, /project: words: "site" is web's other name/);
});

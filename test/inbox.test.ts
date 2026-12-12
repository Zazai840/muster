import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import type { Agent } from "../src/agents.ts";
import { LocalProvider, currentCommit } from "../src/space.ts";
import { runFleet } from "../src/fleet.ts";
import { approve, approveReady, drop, inbox } from "../src/inbox.ts";
import { fixtureRepo } from "./helpers.ts";

const report = (n: number) => `Title: feat: add feature ${n}\n## Intent\nPeople asked for feature ${n}.\n## What changed\nAdds f${n}.txt.\n## Verified\nRan the gate.\n## Risk\nlow\n## Not done\nnothing`;
// Every 7th task writes FAIL, which the gate rejects; the others pass with 5 tests.
const GATE = { "muster.json": JSON.stringify({ gate: "test ! -e FAIL && printf '# pass 5\\n# fail 0\\n'" }) };

async function fleet(n: number, files: Record<string, string>) {
  const fx = fixtureRepo([], files);
  const store = new Store(join(fx.dir, ".muster", "muster.db"));
  const goals = Array.from({ length: n }, (_, i) => `add feature ${i + 1}`);
  const id = store.createRun("claude", 8, await currentCommit(fx.dir), goals);
  const agent: Agent = async (c) => {
    const k = Number(/feature (\d+)/.exec(c.brief ?? "")![1]);
    writeFileSync(join(c.cwd, `f${k}.txt`), `${k}\n`);
    if (k % 7 === 0) writeFileSync(join(c.cwd, "FAIL"), "x");
    return { summary: report(k), costUsd: 0.1, inputTokens: 1, outputTokens: 1 };
  };
  await runFleet({ store, runId: id, provider: new LocalProvider(fx.dir), repo: fx.dir, agent });
  return { fx, store, id };
}

// Intent: brief - 50 fixture tasks put only the flagged ones in the one-by-one list, the rest in the ready pile, and none merges unapproved.
test("50 tasks: the 7 flagged come one by one, 43 wait in the ready pile, and nothing merges until approved", async () => {
  const { fx, store, id } = await fleet(50, GATE);
  const head = fx.git("rev-parse", "HEAD");
  const box = inbox(store, id);
  assert.deepEqual(box.flagged.map((i) => i.id), [7, 14, 21, 28, 35, 42, 49]);
  assert.equal(box.ready.length, 43);
  assert.equal(box.flagged[0].flag, "Flagged: the checks fail.");
  assert.equal(fx.git("rev-parse", "HEAD"), head, "running the team merged something");

  // One press clears the ready pile and leaves every flagged result alone.
  const rs = await approveReady(store, fx.dir, id);
  assert.equal(rs.length, 43);
  assert.ok(rs.every((r) => r.ok), JSON.stringify(rs));
  assert.equal(fx.git("rev-list", "--count", "--no-merges", "HEAD").trim(), "44");
  assert.equal(fx.git("ls-files", "FAIL").trim(), "");
  const after = inbox(store, id);
  assert.equal(after.ready.length, 0);
  assert.equal(after.flagged.length, 7);
  assert.equal(after.mergedToday, 43);

  // A flagged result merges only when named; a dropped one never does.
  assert.deepEqual(await approve(store, fx.dir, 7), { ok: true });
  assert.deepEqual(await drop(store, fx.dir, 14), { ok: true });
  assert.equal(inbox(store, id).flagged.length, 5);
  assert.deepEqual(await approve(store, fx.dir, 7), { ok: false, error: "task 7 is not in the inbox" });
  store.close();
});

// Intent: A115 - a result without proof stays out of the inbox; A113, A123-A125 - the detail is a pull request body, no diff.
test("a result with no gate has no proof and stays out; a detail reads like a pull request", async () => {
  const none = await fleet(3, {});
  const b = inbox(none.store, none.id);
  assert.equal(b.flagged.length + b.ready.length, 0);
  none.store.close();

  const { store, id } = await fleet(8, GATE);
  const { ready, flagged } = inbox(store, id);
  assert.equal(
    ready[0].body,
    "## Why\nPeople asked for feature 1.\n\n## What changed\nAdds f1.txt.\n\n## Before\nThe report did not say how it was before.\n\n## After\nThe report did not say how it is now.\n\n## Checks\nRan the gate.\n\nTests ran: 5 passed.",
  );
  assert.ok(flagged[0].body.startsWith("Flagged: the checks fail.\n\n## Why"));
  assert.ok(flagged[0].body.endsWith("Checks ran and failed."));
  assert.doesNotMatch(flagged[0].body, /diff --git|@@/);
  store.close();
});

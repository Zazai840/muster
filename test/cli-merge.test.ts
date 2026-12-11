import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureRepo, muster, finish } from "./helpers.ts";

const run = async (dir: string, ...args: string[]) => finish(muster(dir, args));
const GATE = { "muster.json": JSON.stringify({ gate: "printf '# pass 5\\n# fail 0\\n'" }) };

// Intent: the goal - Send back and the conflict fix also as CLI commands.
test("muster send-back runs the note as a new job; muster approve fixes a conflict, has it reviewed and merges", async () => {
  const fx = fixtureRepo([], GATE);
  writeFileSync(join(fx.dir, "goals.txt"), "write the shared file\n");
  assert.equal((await run(fx.dir, "run", join(fx.dir, "goals.txt"), "--agent", "fake")).code, 0);
  // The fake agent names its file from the first 40 characters of the brief, and the redo's brief carries the note.
  const file = join(fx.dir, `${"write the shared file\n\nThe person sent this back with this note: mention hello".replace(/\W+/g, "-").slice(0, 40)}.txt`);

  let r = await run(fx.dir, "send-back", "1", "");
  assert.equal(r.code, 1);
  assert.match(r.out, /needs a note/);
  r = await run(fx.dir, "send-back", "1", "mention hello");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Sent back as task 2/);
  assert.match((await run(fx.dir, "inbox")).out, /Ready pile: 1/);
  assert.match(fx.git("grep", "-h", "mention hello", "muster/r1-t2"), /mention hello/);

  writeFileSync(file, "main's own text\n");
  fx.git("add", "-A");
  fx.git("commit", "-qm", "main writes the same file");
  const head = fx.git("rev-parse", "HEAD");
  r = await run(fx.dir, "approve", "2");
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.trim(), "Merged.");
  assert.notEqual(fx.git("rev-parse", "HEAD"), head);
  assert.match(readFileSync(file, "utf8"), /main's own text\n[\s\S]*mention hello/);
});

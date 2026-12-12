import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDiff } from "../src/diff.ts";
import { served } from "./helpers.ts";

// Intent: brief - Code is a read-only diff; a removed line that itself starts with "-- " must not be read as a file header.
test("parseDiff numbers lines, counts changes and keeps a removed '-- ' line as content", () => {
  const text = [
    "diff --git a/src/a.ts b/src/a.ts", "index 1..2 100644", "--- a/src/a.ts", "+++ b/src/a.ts",
    "@@ -3,3 +3,3 @@ fn", " keep", "--- sql comment", "+++ new line", " tail",
    "@@ -20,1 +20,2 @@", " last", "+added",
    "diff --git a/img.png b/img.png", "Binary files a/img.png and b/img.png differ", "",
  ].join("\n");
  assert.deepEqual(parseDiff(text), {
    truncated: false,
    files: [
      { path: "src/a.ts", add: 2, del: 1, binary: false, hunks: [
        [{ t: " ", n: 3, s: "keep" }, { t: "-", n: 4, s: "-- sql comment" }, { t: "+", n: 4, s: "++ new line" }, { t: " ", n: 5, s: "tail" }],
        [{ t: " ", n: 20, s: "last" }, { t: "+", n: 21, s: "added" }],
      ] },
      { path: "img.png", add: 0, del: 0, binary: true, hunks: [] },
    ],
  });
});

test("parseDiff stops at the line cap and says so", () => {
  const d = parseDiff("diff --git a/x b/x\n@@ -0,0 +1,5 @@\n+1\n+2\n+3\n+4\n+5\n", 3);
  assert.equal(d.files[0].hunks[0].length, 3);
  assert.equal(d.truncated, true);
});

// Intent: brief - the service gives the Code screen a result's diff against main without merging anything, and only for a result in the Inbox.
test("/api/diff returns a result's changes, refuses a result not in the Inbox, and leaves main alone", async () => {
  const { fx, call, done } = await served(2);
  const head = fx.git("rev-parse", "HEAD");
  const d = await (await call("/api/diff?id=1")).json();
  assert.equal(d.title, "feat: add feature 1");
  assert.deepEqual(d.files.map((f: { path: string; add: number }) => [f.path, f.add]), [["f1.txt", 1]]);
  assert.deepEqual(d.files[0].hunks, [[{ t: "+", n: 1, s: "1" }]]);
  // Intent: approved plan MUST-41 - the full gate log sits behind the one-line proof.
  assert.deepEqual(d.gate, { state: "passed", cmd: "test ! -e FAIL && printf '# pass 5\\n# fail 0\\n'", exit: 0, log: "# pass 5\n# fail 0" });
  const gone = await call("/api/diff?id=99");
  assert.equal(gone.status, 404);
  assert.deepEqual(await gone.json(), { error: "That result isn't in the Inbox any more." });
  assert.equal(fx.git("rev-parse", "HEAD"), head);
  await done();
});

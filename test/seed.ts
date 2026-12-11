import type { Store } from "../src/db.ts";

/** A team of `n` agents in every state, with some very long titles; results get facts but no real branch to merge. */
export function seedMany(store: Store, n: number): number {
  const run = store.createRun("claude", 8, "base", Array.from({ length: n }, (_, i) => `job ${i + 1}`));
  const now = Date.now();
  store.tasks(run).forEach((t, i) => {
    const title = i % 13 === 0 ? `feat: ${"extraordinarily-long-unbroken-title-".repeat(6)}${i}` : `feat: add feature ${i + 1} to the ${["web", "api", "docs"][i % 3]} project`;
    const done = i % 10 >= 4;
    const gate = i % 10 === 4 ? { state: "failed", tail: "# pass 3\n# fail 1" } : { state: "passed", tail: "# pass 5\n# fail 0" };
    const facts = { gate, tests: { added: [], edited: [], deleted: [] }, heldOut: { state: "not run", reason: "none" }, report: { state: "ok", title } };
    store.update(t.id, {
      status: (["running", "pending", "needs-you", "failed"][i % 10] ?? "done") as never,
      project: ["web", "api", "docs"][i % 3],
      space: i % 10 === 0 ? `${["web", "api", "docs"][i % 3]}/1` : null,
      started_at: now - (i + 1) * 60_000,
      finished_at: done || i % 10 === 3 ? now - i * 30_000 : null,
      cost_usd: i % 10 === 0 ? null : 0.05 * ((i % 7) + 1),
      branch: done ? `muster/r${run}-t${t.id}` : null,
      facts: done ? JSON.stringify(facts) : null,
      result: done ? `Title: ${title}\n## Intent\nPeople asked for job ${i + 1}.\n## What changed\nAdds f${i}.txt.\n## Before\nNo f${i}.txt.\n## Verified\nRan the gate.\n## Risk\nlow\n## Not done\nnothing` : null,
    });
  });
  return run;
}

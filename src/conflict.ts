import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, Task } from "./db.ts";
import { AGENTS, type Agent, type AgentCtx } from "./agents.ts";
import { loadConfig } from "./checks.ts";
import { buildReviewPrompt, parseReview } from "./rigor.ts";
import { fileAtCommit, git, sharedProvider } from "./space.ts";
import { titleOf } from "./inbox.ts";
import { branchFor } from "./fleet.ts";

/** What approve needs to fix a merge conflict: make the fix, then have it read. Each says why when it cannot. */
export interface ConflictFixer {
  fix(t: Task, repo: string): Promise<{ commit: string } | { reason: string }>;
  review(t: Task, repo: string, commit: string): Promise<{ agrees: boolean; reason: string }>;
}

const MARKER = /^(<{7} |={7}$|>{7} )/m;

const fixPrompt = (goal: string, files: string[]) =>
  `${goal}\n\n--- Muster: merge conflict ---\nThis work was finished on its own branch, and merging it into the project's main line conflicts in:\n${files.map((f) => `- ${f}`).join("\n")}\nA merge is in progress in this folder, with conflict markers in those files. Resolve every conflict so that what the work set out to do and what main already has both survive. Remove every marker. Change nothing else, and do not commit.`;

/** Fixes conflicts with the agent that did the work, and has the Senior of muster.json's roles (else that same agent) read the fix. */
export function conflictFixer(store: Store, o: { agents?: Record<string, Agent> } = {}): ConflictFixer {
  const provider = sharedProvider;
  const agent = (name: string) => {
    const a = (o.agents ?? AGENTS)[name];
    if (!a) throw new Error(`unknown agent: ${name}`);
    return a;
  };
  const ctx = (goal: string, role: AgentCtx["role"], cwd: string, isolated: boolean): AgentCtx => ({ goal, brief: goal, role, cwd, isolated, signal: new AbortController().signal, onPid: () => {} });
  const spend = (t: Task, cost: number | null) => cost !== null && store.update(t.id, { cost_usd: (store.task(t.id)!.cost_usd ?? 0) + cost });

  return {
    async fix(t, repo) {
      const head = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
      const space = await provider(repo).create(t.id, head, "-merge");
      // The agent that built it, chosen as the fleet chooses it: Careful tasks may have had a Junior of their own.
      const cfg = await loadConfig(repo, t.base ?? store.run(t.run_id).base);
      const who = (t.level === "careful" ? cfg.roles?.junior : undefined) ?? store.run(t.run_id).agent;
      try {
        await git(space.path, "merge", "--no-commit", "--no-ff", t.branch!).catch(() => {});
        const files = (await git(space.path, "diff", "--name-only", "--diff-filter=U")).stdout.split("\n").filter(Boolean);
        if (!files.length) return { reason: "the merge failed without a conflict to fix" };
        const r = await agent(who)(ctx(fixPrompt(t.goal, files), "merge", space.path, space.isolated));
        spend(t, r.costUsd);
        const left = files.filter((f) => MARKER.test(readFileSync(join(space.path, f), "utf8")));
        if (left.length) return { reason: `the agent left conflict markers in ${left.join(", ")}` };
        await git(space.path, "add", "-A");
        await git(space.path, "commit", "-m", titleOf(t));
        const commit = (await git(space.path, "rev-parse", "HEAD")).stdout.trim();
        // A branch keeps the commit alive once the space is gone.
        await git(repo, "branch", "-f", `${branchFor(t)}-fix`, commit);
        return { commit };
      } catch (e) {
        return { reason: `the agent could not fix it: ${(e as Error).message}` };
      } finally {
        await space.destroy().catch(() => {});
      }
    },

    async review(t, repo, commit) {
      // The roles come from main, not from the fix: the result must not choose its own reviewer.
      const cfg = await loadConfig(repo, `${commit}^1`);
      const who = cfg.roles?.senior ?? store.run(t.run_id).agent;
      const space = await provider(repo).create(t.id, commit, "-merge-review");
      try {
        const diff = await space.diff(`${commit}^1`);
        const rules = (await fileAtCommit(repo, commit, "AGENTS.md")) ?? (await fileAtCommit(repo, commit, "CLAUDE.md")) ?? undefined;
        const brief = `${t.goal}\n\nThis work conflicted with the project's main line when merged. The difference below is the merge: judge only whether the conflicts were resolved so that both the work and main keep what they set out to do.`;
        const r = await agent(who)(ctx(buildReviewPrompt(brief, "senior", diff, "", [], rules), "review", space.path, space.isolated));
        spend(t, r.costUsd);
        if ((await space.changes(commit)).length) return { agrees: false, reason: "the reviewer changed files, which voids its verdict" };
        const read = parseReview(r.summary);
        if (read.kind === "pass" && !read.askYou.length && !read.rejects.length) return { agrees: true, reason: "" };
        const why = [...read.autoFix, ...read.askYou][0];
        return { agrees: false, reason: read.kind === "invalid" ? "the reviewer gave no usable verdict" : (why ?? "the reviewer raised questions") };
      } finally {
        await space.destroy().catch(() => {});
      }
    },
  };
}

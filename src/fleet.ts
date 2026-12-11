import { Store, type Run, type Task } from "./db.ts";
import { AGENTS, AgentError, type Agent, type AgentResult } from "./agents.ts";
import { killGroup, procStart, sameProcess } from "./proc.ts";
import { deleteBranch, fileAtCommit, type Space, type SpaceProvider } from "./space.ts";
import { BAR, type Role, buildPrompt, buildTesterPrompt, isTestPath, parseReport } from "./rigor.ts";
import { carefulReview, type ReviewFact } from "./careful.ts";
import { loadConfig, runGate, runHeldOut, type Facts, type HeldOutFact } from "./checks.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface FleetOptions {
  store: Store;
  runId: number;
  provider: SpaceProvider;
  agent?: Agent;
  /** Agents by name; tests inject here. */
  agents?: Record<string, Agent>;
  repo: string;
}

/** Most code-agent attempts per task to reach the held-out bar. */
const ROUNDS = 3;

const sum = (a: number | null, b: number | null | undefined) => (a === null && (b ?? null) === null ? null : (a ?? 0) + (b ?? 0));

async function testChanges(space: Space, base: string) {
  const changed = await space.changes(base);
  const by = (status: string) => changed.filter((c) => c.status === status && isTestPath(c.path)).map((c) => c.path);
  return { added: by("A"), edited: by("M"), deleted: by("D") };
}

export const branchFor = (t: Pick<Task, "id" | "run_id">) => `muster/r${t.run_id}-t${t.id}`;

const runAlive = (run: Run) => sameProcess(run.pid, run.pid_started);

/**
 * Makes a crashed run restartable: stops agents the dead process left behind and puts
 * unfinished tasks back to pending. Throws if the run's process is still alive.
 */
export async function recover(store: Store, runId: number, repo: string) {
  const run = store.run(runId);
  if (run.pid && run.pid !== process.pid && runAlive(run)) throw new Error(`run ${runId} is still running (pid ${run.pid})`);
  for (const t of store.tasks(runId)) {
    if (t.status !== "running") continue;
    if (t.agent_pid) killGroup(t.agent_pid, t.agent_started);
    await deleteBranch(repo, branchFor(t));
    store.update(t.id, { status: "pending", agent_pid: null, agent_started: null, branch: null });
    store.event(t.id, "recovered", { attempt: t.attempt });
  }
}

/** Runs pending tasks of one run to completion with up to `concurrency` agents at once. */
export async function runFleet(o: FleetOptions): Promise<void> {
  const { store, runId, provider, repo } = o;
  const run = store.run(runId);
  const agent = o.agent ?? AGENTS[run.agent];
  if (!agent) throw new Error(`unknown agent: ${run.agent}`);
  store.setRunPid(runId, process.pid);
  const controllers = new Map<number, AbortController>();

  // `muster kill` lives in another process; it flags the row and this loop turns the flag into an abort.
  const poll = setInterval(() => {
    for (const [id, c] of controllers) if (store.task(id)?.kill_requested) c.abort();
  }, 100);

  async function runTask(t: Task) {
    const ac = new AbortController();
    controllers.set(t.id, ac);
    const branch = branchFor(t);
    store.event(t.id, "started", { attempt: t.attempt });
    let space: Space | undefined;
    const total: AgentResult = { summary: "", costUsd: null, inputTokens: null, outputTokens: null };
    const spend = (u: Partial<AgentResult> = {}) => {
      total.costUsd = sum(total.costUsd, u.costUsd);
      total.inputTokens = sum(total.inputTokens, u.inputTokens);
      total.outputTokens = sum(total.outputTokens, u.outputTokens);
    };
    const onPid = (pid: number) => store.update(t.id, { agent_pid: pid, agent_started: procStart(pid) });
    const call = async (ctx: Parameters<Agent>[0], who: Agent = agent) => {
      try {
        const r = await who(ctx);
        spend(r);
        return r;
      } catch (e) {
        if (e instanceof AgentError) spend(e.usage);
        throw e;
      }
    };
    try {
      await deleteBranch(repo, branch);
      const cfg = await loadConfig(repo, run.base);
      // Codex reads AGENTS.md itself; the Claude SDK and Gemini read neither AGENTS.md nor CLAUDE.md.
      const agentsMd = await fileAtCommit(repo, run.base, "AGENTS.md");
      const claudeMd = await fileAtCommit(repo, run.base, "CLAUDE.md");
      const rulesFor = (agentName: string) => (agentName === "codex" ? (agentsMd ? null : claudeMd) : (agentsMd ?? claudeMd)) ?? undefined;
      // Roles apply to Careful tasks only; every other level builds with the run's agent.
      const rolesOn = t.level === "careful";
      const agentName = (r: Role) => (rolesOn ? cfg.roles?.[r] : undefined) ?? run.agent;
      const rules = rulesFor(agentName("junior"));
      const bar = BAR[t.level];
      const roleAgent = (r: Role): Agent => {
        const a = agentName(r) === run.agent ? agent : (o.agents ?? AGENTS)[agentName(r)];
        if (!a) throw new Error(`unknown agent for the ${r}: ${agentName(r)}`);
        return a;
      };

      // Held-out tests: a tester agent writes them from the brief alone, in a space the code agent never sees.
      const heldFiles = new Map<string, Buffer>();
      let heldOut: HeldOutFact = { state: "not run", reason: "no testCommand in muster.json" };
      if (cfg.testCommand) {
        const tspace = await provider.create(t.id, run.base, "-tests");
        try {
          await call({ goal: buildTesterPrompt(t.goal), brief: t.goal, role: "tests", cwd: tspace.path, signal: ac.signal, isolated: tspace.isolated, onPid });
          for (const c of await tspace.changes(run.base))
            if (c.status !== "D" && isTestPath(c.path)) heldFiles.set(c.path, readFileSync(join(tspace.path, c.path)));
        } finally {
          await tspace.destroy().catch(() => {});
        }
        if (!heldFiles.size) heldOut = { state: "not run", reason: "the tester agent wrote no tests" };
      }

      space = await provider.create(t.id, run.base);
      let res!: AgentResult;
      let feedback: { rate: number } | undefined;
      for (let round = 1; round <= ROUNDS; round++) {
        // Shell runs resolve on abort instead of throwing, so a kill must be noticed here.
        ac.signal.throwIfAborted();
        const prompt = buildPrompt({ brief: t.goal, level: t.level, rules, heldOut: heldFiles.size > 0, feedback });
        res = await call({ goal: prompt, brief: t.goal, role: "code", cwd: space.path, signal: ac.signal, isolated: space.isolated, onPid }, roleAgent("junior"));
        if (!heldFiles.size) break;
        const r = await runHeldOut(heldFiles, cfg.testCommand!, space.path, ac.signal, onPid);
        ac.signal.throwIfAborted();
        const passed = r.rate >= bar;
        heldOut = { state: passed ? "passed" : "failed", rate: r.rate, bar, rounds: round, ...(r.how === "exit code" && { reason: "runner printed no counts; scored by exit code" }) };
        if (passed) break;
        feedback = { rate: r.rate };
      }

      let tests = await testChanges(space, run.base);
      const report = parseReport(res.summary);
      const committed = await space.commit(branch, report.title ?? `muster: ${t.goal.slice(0, 60)}`);
      // After the commit, so whatever the gate writes stays out of the branch and the tests fact.
      let gate: Facts["gate"];
      let review: ReviewFact | undefined;
      const runTheGate = () => runGate(cfg, space!.path, ac.signal, onPid);
      if (t.level === "careful" && committed) {
        const sp = space;
        ({ review, gate } = await carefulReview({
          taskId: t.id, brief: t.goal, level: t.level, base: run.base, report: res.summary, rules: (r) => rulesFor(agentName(r)), space: sp, provider,
          build: (prompt) => call({ goal: prompt, brief: t.goal, role: "code", cwd: sp.path, signal: ac.signal, isolated: sp.isolated, onPid }, roleAgent("junior")),
          review: (role, prompt, rs) => call({ goal: prompt, brief: t.goal, role: "review", cwd: rs.path, signal: ac.signal, isolated: rs.isolated, onPid }, roleAgent(role)),
          commit: (m) => sp.commit(branch, m),
          gate: runTheGate,
        }));
        ac.signal.throwIfAborted();
        // The fixes changed files after the held-out run, so measure again.
        if (review.fixes && heldFiles.size) {
          const r = await runHeldOut(heldFiles, cfg.testCommand!, sp.path, ac.signal, onPid);
          heldOut = { state: r.rate >= bar ? "passed" : "failed", rate: r.rate, bar, rounds: heldOut.rounds, reason: "measured again after review fixes" };
        }
        if (review.fixes) tests = await testChanges(sp, run.base);
        // The person's rule: Careful is done only when the held-out bar is met, however the review went; no held-out run cannot meet it.
        if (review.state === "passed" && heldOut.state !== "passed")
          review = { ...review, state: "needs-you", reason: heldOut.state === "failed" ? `held-out tests at ${Math.round(heldOut.rate! * 100)}%, under the ${Math.round(bar * 100)}% bar` : `no held-out tests ran (${heldOut.reason})` };
      } else {
        gate = await runTheGate();
        if (t.level === "careful") review = { state: "needs-you", commit: "", fixes: 0, askYou: [], reason: "the agent made no changes to review" };
      }
      ac.signal.throwIfAborted();
      const facts: Facts = { gate, tests, heldOut, report, ...(review && { review }) };
      const stopped = review && review.state !== "passed";
      store.update(t.id, {
        status: review?.state === "failed" ? "failed" : stopped ? "needs-you" : "done",
        error: review?.state === "failed" ? `review: ${review.reason}` : null,
        branch: committed ? branch : null,
        result: res.summary,
        facts: JSON.stringify(facts),
        cost_usd: total.costUsd,
        input_tokens: total.inputTokens,
        output_tokens: total.outputTokens,
        agent_pid: null,
        agent_started: null,
        finished_at: Date.now(),
      });
      store.event(t.id, committed ? "done" : "done-no-changes");
    } catch (e) {
      const killed = ac.signal.aborted || store.task(t.id)?.kill_requested;
      store.update(t.id, {
        status: killed ? "killed" : "failed",
        error: killed ? null : String((e as Error).message),
        cost_usd: total.costUsd,
        input_tokens: total.inputTokens,
        output_tokens: total.outputTokens,
        agent_pid: null,
        agent_started: null,
        finished_at: Date.now(),
      });
      store.event(t.id, killed ? "killed" : "failed", killed ? undefined : { error: String((e as Error).message) });
      if (killed) await deleteBranch(repo, branch);
    } finally {
      controllers.delete(t.id);
      await space?.destroy().catch(() => {});
    }
  }

  const active = new Set<Promise<void>>();
  try {
    for (;;) {
      while (active.size < run.concurrency) {
        const t = store.claim(runId);
        if (!t) break;
        const p = runTask(t).finally(() => active.delete(p));
        active.add(p);
      }
      if (!active.size) break;
      await Promise.race(active);
    }
  } finally {
    clearInterval(poll);
    store.setRunPid(runId, null);
  }
}

/** Flags a task for kill. A task no process is running ends killed at once. */
export function killTask(store: Store, id: number): string {
  const t = store.task(id);
  if (!t) return `no task ${id}`;
  if (t.status === "done" || t.status === "failed" || t.status === "killed" || t.status === "needs-you") return `task ${id} already ${t.status}`;
  store.update(id, { kill_requested: 1 });
  const run = store.run(t.run_id);
  if (t.status === "pending" || !runAlive(run)) {
    if (t.agent_pid) killGroup(t.agent_pid, t.agent_started);
    store.update(id, { status: "killed", agent_pid: null, agent_started: null, finished_at: Date.now() });
    store.event(id, "killed");
  }
  return `task ${id} killed`;
}

import { Store, type Run, type Task } from "./db.ts";
import { AGENTS, AgentError, type Agent, type AgentResult } from "./agents.ts";
import { killGroup, procStart, sameProcess } from "./proc.ts";
import { deleteBranch, type SandboxProvider } from "./sandbox.ts";

export interface FleetOptions {
  store: Store;
  runId: number;
  provider: SandboxProvider;
  agent?: Agent;
  repo: string;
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
    let sandbox;
    let res: AgentResult | undefined;
    try {
      await deleteBranch(repo, branch);
      sandbox = await provider.create(t.id, run.base);
      res = await agent({
        goal: t.goal,
        cwd: sandbox.path,
        signal: ac.signal,
        isolated: sandbox.isolated,
        onPid: (pid) => store.update(t.id, { agent_pid: pid, agent_started: procStart(pid) }),
      });
      const committed = await sandbox.commit(branch, `muster: ${t.goal.slice(0, 60)}`);
      store.update(t.id, {
        status: "done",
        branch: committed ? branch : null,
        result: res.summary,
        cost_usd: res.costUsd,
        input_tokens: res.inputTokens,
        output_tokens: res.outputTokens,
        agent_pid: null,
        agent_started: null,
        finished_at: Date.now(),
      });
      store.event(t.id, committed ? "done" : "done-no-changes");
    } catch (e) {
      const usage = e instanceof AgentError ? e.usage : res ?? {};
      const killed = ac.signal.aborted || store.task(t.id)?.kill_requested;
      store.update(t.id, {
        status: killed ? "killed" : "failed",
        error: killed ? null : String((e as Error).message),
        cost_usd: usage.costUsd ?? null,
        input_tokens: usage.inputTokens ?? null,
        output_tokens: usage.outputTokens ?? null,
        agent_pid: null,
        agent_started: null,
        finished_at: Date.now(),
      });
      store.event(t.id, killed ? "killed" : "failed", killed ? undefined : { error: String((e as Error).message) });
    } finally {
      controllers.delete(t.id);
      await sandbox?.destroy().catch(() => {});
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
  if (t.status === "done" || t.status === "failed" || t.status === "killed") return `task ${id} already ${t.status}`;
  store.update(id, { kill_requested: 1 });
  const run = store.run(t.run_id);
  if (t.status === "pending" || !runAlive(run)) {
    if (t.agent_pid) killGroup(t.agent_pid, t.agent_started);
    store.update(id, { status: "killed", agent_pid: null, agent_started: null, finished_at: Date.now() });
    store.event(id, "killed");
  }
  return `task ${id} killed`;
}

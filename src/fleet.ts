import { Store, type Run, type Task } from "./db.ts";
import { AGENTS, AgentError, answerRefusal, type Agent, type AgentResult, type Probe } from "./agents.ts";
import { killGroup, procStart, sameProcess } from "./proc.ts";
import { sharedProvider, deleteBranch, fileAtCommit, git, type Space, type SpaceProvider } from "./space.ts";
import { BAR, type Role, buildAnswerPrompt, buildPrompt, buildTesterPrompt, isTestPath, parseReport } from "./rigor.ts";
import { carefulReview, type ReviewFact } from "./careful.ts";
import { loadConfig, runGate, runHeldOut, type Facts, type HeldOutFact } from "./checks.ts";
import { splitOutput } from "./page.ts";
import { readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { proposePrompt, readOptions } from "./proposals.ts";
import { join } from "node:path";
import { OverCap, overCap, startOfToday, type Caps } from "./cap.ts";

/** What the scheduler needs to know of each project a run's tasks name. */
export type ProjectMap = Record<string, { repo: string; spaces: number; /** Registered projects keep their spaces ready; a one-off repo makes each fresh. */ warm: boolean }>;

export interface FleetOptions {
  store: Store;
  runId: number;
  provider: SpaceProvider;
  agent?: Agent;
  /** Agents by name; tests inject here. */
  agents?: Record<string, Agent>;
  /** The repo of tasks that name no project, which may use `--concurrency` spaces. */
  repo: string;
  projects?: ProjectMap;
  /** Where managed Claude and system Codex policy is looked for; tests point it at disposable files. */
  /** Read before every agent starts, so a change in Settings counts at once. */
  caps?: () => Caps;
  policy?: { claude?: readonly string[]; codex?: readonly string[]; probe?: Probe };
}

/** Most code-agent attempts per task to reach the held-out bar. */
const ROUNDS = 3;
const READ_ONLY_BROKEN = "The agent tried to change files in a read-only space, so its answer was thrown away.";
const exec = promisify(execFile);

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
export async function recover(store: Store, runId: number, repo: string, projects: ProjectMap = {}) {
  const run = store.run(runId);
  if (run.pid && run.pid !== process.pid && runAlive(run)) throw new Error(`run ${runId} is still running (pid ${run.pid})`);
  for (const t of store.tasks(runId)) {
    if (t.status !== "running") continue;
    if (t.agent_pid) killGroup(t.agent_pid, t.agent_started);
    await deleteBranch(projects[t.project ?? ""]?.repo ?? repo, branchFor(t));
    store.update(t.id, { status: "pending", agent_pid: null, agent_started: null, branch: null, space: null });
    store.event(t.id, "recovered", { attempt: t.attempt });
  }
}

/** Runs pending tasks of one run to completion with up to `concurrency` agents at once. */
export async function runFleet(o: FleetOptions): Promise<void> {
  const { store, runId } = o;
  const run = store.run(runId);
  const agent = o.agent ?? AGENTS[run.agent];
  if (!agent) throw new Error(`unknown agent: ${run.agent}`);
  const projects = o.projects ?? {};
  const place = (t: Task) => (t.project === null ? { repo: o.repo, spaces: run.concurrency, warm: false } : projects[t.project]);
  const providers = new Map<string, SpaceProvider>([[o.repo, o.provider]]);
  const providerFor = (repo: string) => providers.get(repo) ?? providers.set(repo, sharedProvider(repo)).get(repo)!;
  store.setRunPid(runId, process.pid);
  // A task naming a project that is no longer registered can never start; say so instead of waiting on it.
  for (const t of store.tasks(runId)) {
    if (t.status === "pending" && !place(t)) {
      store.update(t.id, { status: "failed", error: `project ${t.project} is not registered`, finished_at: Date.now() });
      store.event(t.id, "failed", { error: `project ${t.project} is not registered` });
    }
  }
  const controllers = new Map<number, AbortController>();

  // `muster kill` lives in another process; it flags the row and this loop turns the flag into an abort.
  const poll = setInterval(() => {
    for (const [id, c] of controllers) if (store.task(id)?.kill_requested) c.abort();
  }, 100);

  async function runTask(t: Task) {
    const ac = new AbortController();
    controllers.set(t.id, ac);
    const { repo } = place(t);
    const provider = providerFor(repo);
    const base = t.base ?? run.base;
    const branch = branchFor(t);
    store.event(t.id, "started", { attempt: t.attempt });
    let space: Space | undefined;
    // A routed task already carries what the routing model call cost.
    let session = t.session;
    const total: AgentResult = { summary: "", costUsd: t.cost_usd, inputTokens: t.input_tokens, outputTokens: t.output_tokens };
    const spend = (u: Partial<AgentResult> = {}) => {
      total.costUsd = sum(total.costUsd, u.costUsd);
      total.inputTokens = sum(total.inputTokens, u.inputTokens);
      total.outputTokens = sum(total.outputTokens, u.outputTokens);
    };
    // The day's other jobs count at the price they were saved with; one still running adds its spend when it ends, so a day cap can be passed by what runs side by side.
    const overNow = () => {
      const caps = o.caps?.();
      if (!caps) return null;
      const today = store.runIds().flatMap((r) => store.tasks(r)).filter((x) => x.id !== t.id && (x.started_at ?? 0) >= startOfToday());
      return overCap(caps, { cost_usd: total.costUsd, input_tokens: total.inputTokens, output_tokens: total.outputTokens }, today);
    };
    const onPid = (pid: number) => store.update(t.id, { agent_pid: pid, agent_started: procStart(pid) });
    // A Stop saved by `muster kill` or Planner is read from the row itself, so it counts before the 100 ms poll has turned it into an abort.
    const halt = () => {
      if (store.task(t.id)?.kill_requested) ac.abort();
      ac.signal.throwIfAborted();
    };
    const call = async (ctx: Parameters<Agent>[0], who: Agent = agent) => {
      try {
        // An agent never starts once Stop has been pressed, however late in the preparation.
        halt();
        // An agent already over a cap never starts; one that crosses it mid-call is flagged when the job ends.
        const why = overNow();
        if (why) throw new OverCap(why);
        const r = await who({ ...ctx, halt });
        spend(r);
        if (ctx.role === "code" && r.session) session = r.session;
        return r;
      } catch (e) {
        if (e instanceof AgentError) spend(e.usage);
        throw e;
      }
    };
    try {
      await deleteBranch(repo, branch);
      const cfg = await loadConfig(repo, base);
      // Codex reads AGENTS.md itself; the Claude SDK and Gemini read neither AGENTS.md nor CLAUDE.md.
      const agentsMd = await fileAtCommit(repo, base, "AGENTS.md");
      const claudeMd = await fileAtCommit(repo, base, "CLAUDE.md");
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

      if (t.kind === "propose") {
        // Options are drawn on Proposals; nothing is built, so no space is made.
        const r = await call({ goal: proposePrompt(t.goal), brief: t.goal, role: "propose", cwd: realpathSync(tmpdir()), signal: ac.signal, isolated: false, onPid });
        ac.signal.throwIfAborted();
        const options = readOptions(r.summary);
        if (!options) throw new Error("The agent's options could not be read.");
        store.finishPropose(t.id, t.goal, options, run.agent, { status: "done", branch: null, result: "Options are ready on Proposals.", cost_usd: total.costUsd, input_tokens: total.inputTokens, output_tokens: total.outputTokens, agent_pid: null, agent_started: null, finished_at: Date.now() }, t.project);
        store.event(t.id, "done-no-changes");
        return;
      }

      if (t.kind === "answer") {
        // Fail closed: an agent that cannot be held to read-only never starts an Answer.
        const refusal = await answerRefusal(run.agent, o.policy?.claude, o.policy?.codex, o.policy?.probe);
        if (refusal) throw new Error(refusal);
        // A Stop that came during the check above fired before the agent could listen for it, so it is read here, and again once the space exists.
        halt();
        // A fresh space of its own (never a kept-ready one, whose ignored files could hide a change), locked against writes while the agent works.
        space = await provider.create(t.id, base, "-answer");
        halt();
        const dir = space.path;
        const chmod = (mode: string) => (process.platform === "win32" ? Promise.resolve() : exec("chmod", ["-R", mode, dir]));
        let r!: AgentResult;
        await chmod("a-w");
        try {
          // A Stop during the permission change above is the last one the agent could miss.
          halt();
          try {
            r = await call({ goal: buildAnswerPrompt(t.goal), brief: t.goal, role: "answer", cwd: dir, signal: ac.signal, isolated: space.isolated, onPid });
          } catch (e) {
            if (!ac.signal.aborted && /EACCES|EPERM|permission denied|read-only file system/i.test(String((e as Error).message))) throw new Error(READ_ONLY_BROKEN);
            throw e;
          }
        } finally {
          await chmod("u+w");
        }
        halt();
        // --ignored: an ignored file is a change too. A moved HEAD is one as well.
        const touched = (await git(dir, "status", "--porcelain", "--ignored")).stdout.trim() || (await space.head()) !== base;
        if (touched) throw new Error(READ_ONLY_BROKEN);
        const { text, page } = splitOutput(r.summary);
        const capped = overNow();
        store.update(t.id, { status: capped ? "needs-you" : "done", error: capped, branch: null, result: text, output: page, cost_usd: total.costUsd, input_tokens: total.inputTokens, output_tokens: total.outputTokens, agent_pid: null, agent_started: null, finished_at: Date.now() });
        store.event(t.id, "done-no-changes");
        return;
      }

      // Held-out tests: a tester agent writes them from the brief alone, in a space the code agent never sees.
      const heldFiles = new Map<string, Buffer>();
      let heldOut: HeldOutFact = { state: "not run", reason: "no testCommand in muster.json" };
      if (cfg.testCommand) {
        const tspace = await provider.create(t.id, base, "-tests");
        try {
          await call({ goal: buildTesterPrompt(t.goal), brief: t.goal, role: "tests", cwd: tspace.path, signal: ac.signal, isolated: tspace.isolated, onPid });
          for (const c of await tspace.changes(base))
            if (c.status !== "D" && isTestPath(c.path)) heldFiles.set(c.path, readFileSync(join(tspace.path, c.path)));
        } finally {
          await tspace.destroy().catch(() => {});
        }
        if (!heldFiles.size) heldOut = { state: "not run", reason: "the tester agent wrote no tests" };
      }

      space = await provider.create(t.id, base, "", t.space ?? undefined);
      let res!: AgentResult;
      let feedback: { rate: number } | undefined;
      for (let round = 1; round <= ROUNDS; round++) {
        // Shell runs resolve on abort instead of throwing, so a kill must be noticed here.
        ac.signal.throwIfAborted();
        const prompt = buildPrompt({ brief: t.goal, level: t.level, rules, heldOut: heldFiles.size > 0, feedback });
        res = await call({ goal: prompt, brief: t.goal, role: "code", cwd: space.path, signal: ac.signal, isolated: space.isolated, onPid, ...(round === 1 && t.session && { resume: t.session }) }, roleAgent("junior"));
        if (!heldFiles.size) break;
        const r = await runHeldOut(heldFiles, cfg.testCommand!, space.path, ac.signal, onPid);
        ac.signal.throwIfAborted();
        const passed = r.rate >= bar;
        heldOut = { state: passed ? "passed" : "failed", rate: r.rate, bar, rounds: round, ...(r.how === "exit code" && { reason: "runner printed no counts; scored by exit code" }) };
        if (passed) break;
        feedback = { rate: r.rate };
      }

      // The page leaves the message first, so the report parses and reads as before.
      const { text: said, page: firstPage } = splitOutput(res.summary);
      res = { ...res, summary: said };
      // Careful repairs rewrite the work after this message. The report and page belong to the revision that was committed: a repair's pair is adopted only when
      // its commit changed the branch, whole or not, so a report that was never about the final code is never shown as current and an incomplete one is flagged.
      let page = firstPage;
      let finalReport = res.summary;
      let repair: { page: string | null; report: string } | null = null;
      let tests = await testChanges(space, base);
      const report = parseReport(res.summary);
      const committed = await space.commit(branch, report.title ?? `muster: ${t.goal.slice(0, 60)}`);
      // After the commit, so whatever the gate writes stays out of the branch and the tests fact.
      let gate: Facts["gate"];
      let review: ReviewFact | undefined;
      const runTheGate = () => runGate(cfg, space!.path, ac.signal, onPid);
      if (t.level === "careful" && committed) {
        const sp = space;
        ({ review, gate } = await carefulReview({
          taskId: t.id, brief: t.goal, level: t.level, base, report: res.summary, rules: (r) => rulesFor(agentName(r)), space: sp, provider,
          build: async (prompt) => {
            const r = await call({ goal: prompt, brief: t.goal, role: "code", cwd: sp.path, signal: ac.signal, isolated: sp.isolated, onPid }, roleAgent("junior"));
            const split = splitOutput(r.summary);
            repair = { page: split.page, report: split.text };
            return { ...r, summary: split.text };
          },
          review: (role, prompt, rs) => call({ goal: prompt, brief: t.goal, role: "review", cwd: rs.path, signal: ac.signal, isolated: rs.isolated, onPid }, roleAgent(role)),
          commit: async (m) => {
            const changed = await sp.commit(branch, m);
            if (changed && repair) ({ page, report: finalReport } = repair);
            repair = null;
            return changed;
          },
          gate: runTheGate,
        }));
        ac.signal.throwIfAborted();
        // The fixes changed files after the held-out run, so measure again.
        if (review.fixes && heldFiles.size) {
          const r = await runHeldOut(heldFiles, cfg.testCommand!, sp.path, ac.signal, onPid);
          heldOut = { state: r.rate >= bar ? "passed" : "failed", rate: r.rate, bar, rounds: heldOut.rounds, reason: "measured again after review fixes" };
        }
        if (review.fixes) tests = await testChanges(sp, base);
        // The person's rule: Careful is done only when the held-out bar is met, however the review went; no held-out run cannot meet it.
        if (review.state === "passed" && heldOut.state !== "passed")
          review = { ...review, state: "needs-you", reason: heldOut.state === "failed" ? `held-out tests at ${Math.round(heldOut.rate! * 100)}%, under the ${Math.round(bar * 100)}% bar` : `no held-out tests ran (${heldOut.reason})` };
      } else {
        gate = await runTheGate();
        if (t.level === "careful") review = { state: "needs-you", commit: "", fixes: 0, askYou: [], reason: "the agent made no changes to review" };
      }
      ac.signal.throwIfAborted();
      const capped = overNow();
      const facts: Facts = { gate, tests, heldOut, report, ...(review && { review }), ...(capped && { overCap: capped }) };
      const stopped = review && review.state !== "passed";
      res = { ...res, summary: finalReport };
      facts.report = parseReport(finalReport);
      store.update(t.id, {
        status: review?.state === "failed" ? "failed" : stopped ? "needs-you" : "done",
        error: review?.state === "failed" ? `review: ${review.reason}` : null,
        branch: committed ? branch : null,
        result: res.summary,
        output: page,
        session,
        facts: JSON.stringify(facts),
        cost_usd: total.costUsd,
        input_tokens: total.inputTokens,
        output_tokens: total.outputTokens,
        agent_pid: null,
        agent_started: null,
        finished_at: Date.now(),
      });
      store.event(t.id, committed ? "done" : "done-no-changes");
      // The sent-back result's own branch is no longer needed once its redo has a branch of its own.
      if (committed && t.parent) await deleteBranch(repo, branchFor(store.task(t.parent)!));
    } catch (e) {
      const killed = ac.signal.aborted || store.task(t.id)?.kill_requested;
      // A stop for a cap is the person's to decide on, not a failure.
      const capped = !killed && e instanceof OverCap;
      store.update(t.id, {
        status: killed ? "killed" : capped ? "needs-you" : "failed",
        error: killed ? null : String((e as Error).message),
        cost_usd: total.costUsd,
        input_tokens: total.inputTokens,
        output_tokens: total.outputTokens,
        agent_pid: null,
        agent_started: null,
        finished_at: Date.now(),
      });
      store.event(t.id, killed ? "killed" : capped ? "over-cap" : "failed", killed ? undefined : { error: String((e as Error).message) });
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
        const t = store.claim(runId, (project) => place({ project } as Task)!);
        if (!t) break;
        const p = runTask(t).finally(() => active.delete(p));
        active.add(p);
      }
      if (!active.size) {
        if (!store.hasPending(runId)) break;
        // Another run's tasks hold every space of the project; wait for one to free up.
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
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

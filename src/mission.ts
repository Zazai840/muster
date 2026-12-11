import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import type { Agent, AgentResult } from "./agents.ts";
import type { Routed, Store } from "./db.ts";
import { routeLines, type Route } from "./route.ts";
import { currentCommit } from "./space.ts";

/** A mission of more than this many jobs shows its split for approval first [A132, A156]. */
export const BIG_MISSION = 10;

const QUESTION_WORD = /^(what|why|how|who|whom|whose|where|when|which)\b/i;

/** A line ending in a question mark, or opening with a question word, is a question; everything else is a request. */
export const isQuestion = (text: string) => /\?\s*$/.test(text) || QUESTION_WORD.test(text.trim());

export const askPrompt = (question: string, projects: string[]) =>
  `Answer this question briefly, in plain words, from what you know. You cannot read the person's code.${projects.length ? ` The person works on: ${projects.join(", ")}.` : ""}\n\nQuestion: ${question}`;

export const planPrompt = (goal: string, projects: string[]) =>
  `Split this goal into jobs. Each job is one piece of work for one coding agent in one project, and the jobs do not wait on each other. Answer with one JSON object and nothing else:
{"jobs": [{"goal": "<what the agent does, as a brief>", "project": "<project name>"}]}
Use one job when the goal is already small.

Goal: ${goal}

Projects: ${projects.join(", ")}`;

export interface Job {
  goal: string;
  project: string;
}

/** Reads the planner's answer; null when it is not usable, so the caller falls back to one job per project. */
export function readPlan(text: string, projects: string[]): Job[] | null {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return null;
  let a: { jobs?: unknown };
  try {
    a = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(a.jobs) || !a.jobs.length) return null;
  const jobs: Job[] = [];
  for (const j of a.jobs as { goal?: unknown; project?: unknown }[]) {
    if (typeof j?.goal !== "string" || !j.goal.trim()) return null;
    const project = projects.length === 1 ? projects[0] : projects.find((p) => p === j.project);
    if (!project) return null;
    jobs.push({ goal: j.goal.trim(), project });
  }
  return jobs;
}

/** What one job is doing, in the Team table's words. */
export interface Counts {
  total: number;
  done: number;
  running: number;
  waits: number;
  /** True when nothing is queued, running or waiting; a failed job is shown in Team and does not hold a mission in the list. */
  finished: boolean;
}

/** A bar's segments: finished and ready jobs are done; a failed job waits on you; queued jobs are the bar's unfilled part [A173]. */
export function progress(states: string[]): Counts {
  const n = (...s: string[]) => states.filter((x) => s.includes(x)).length;
  const waits = n("Waits on you", "Failed");
  // A result being merged is still the team at work.
  const running = n("Running", "Merging");
  return {
    total: states.length,
    done: n("Merged", "Dropped", "Sent back", "Ready", "Done", "Stopped"),
    running,
    waits,
    finished: running + n("Queued") + n("Waits on you") === 0,
  };
}

export type Reply =
  | { kind: "answer"; text: string }
  | { kind: "pick"; why: string; projects: string[] }
  | { kind: "started" | "proposed"; mission: number };

export interface AskDeps {
  store: Store;
  agent: Agent;
  agentName: string;
  /** Turns a mission into a run and drives it. */
  start(missionId: number): void;
}

const sum = (a: number | null | undefined, b: number | null | undefined) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));
const addUsage = (u: Routed["usage"], r: AgentResult): NonNullable<Routed["usage"]> => ({
  costUsd: sum(u?.costUsd, r.costUsd),
  inputTokens: sum(u?.inputTokens, r.inputTokens),
  outputTokens: sum(u?.outputTokens, r.outputTokens),
});

/**
 * What the ask bar does with a line. A question is answered by an agent. A request is routed to a project
 * (or the person's pick), split into jobs, and either started at once or, past BIG_MISSION jobs, proposed.
 * Nothing starts while the project is unsure [A135].
 */
export async function askBar(d: AskDeps, text: string, picked?: string[]): Promise<Reply> {
  text = text.trim();
  if (!text) throw new Error("Ask something first.");
  const { store, agent } = d;
  const projects = store.projects();
  const quiet = { cwd: realpathSync(tmpdir()), signal: new AbortController().signal, isolated: false, onPid: () => {} };

  if (!picked?.length && isQuestion(text)) {
    const r = await agent({ goal: askPrompt(text, projects.map((p) => p.name)), brief: text, role: "ask", ...quiet });
    return { kind: "answer", text: r.summary.trim() };
  }

  let goal = text;
  let chosen: string[];
  let route: Route;
  let usage: Routed["usage"];
  if (picked?.length) {
    const bad = picked.find((n) => !store.project(n));
    if (bad) throw new Error(`There is no project ${bad}.`);
    chosen = [...new Set(picked)];
    route = { how: "assigned", why: `you picked ${chosen.join(" and ")}` };
  } else {
    const routed = await routeLines([text], "default", { cwd: quiet.cwd, projects, agent, headOf: (n) => currentCommit(store.project(n)!.repo) });
    if (routed[0].project === null) return { kind: "pick", why: routed[0].route.why, projects: projects.map((p) => p.name) };
    chosen = routed.map((r) => r.project!);
    if (routed.length === 1) goal = routed[0].goal;
    route = routed[0].route as Route;
    usage = routed[0].usage;
  }

  const plan = await agent({ goal: planPrompt(goal, chosen), brief: goal, role: "plan", ...quiet });
  usage = addUsage(usage, plan);
  const jobs =
    readPlan(plan.summary, chosen) ??
    chosen.map((project) => ({ goal: chosen.length > 1 ? `${goal}\n\n(This request needs ${chosen.join(" and ")}. Do only the part that belongs in ${project}.)` : goal, project }));
  const tasks: Routed[] = await Promise.all(
    jobs.map(async (j, i) => ({ goal: j.goal, level: "default" as const, project: j.project, base: await currentCommit(store.project(j.project)!.repo), route, usage: i === 0 ? usage : undefined })),
  );
  const id = store.addMission(goal, tasks, d.agentName);
  if (tasks.length > BIG_MISSION) return { kind: "proposed", mission: id };
  d.start(id);
  return { kind: "started", mission: id };
}

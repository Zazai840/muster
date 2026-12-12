import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import type { Agent, AgentResult } from "./agents.ts";
import type { Kind, Routed, Store } from "./db.ts";
import { plainText } from "./page.ts";
import { routeLines, type Route } from "./route.ts";
import { outputFor } from "./output.ts";
import { currentCommit } from "./space.ts";

/** A mission of more than this many jobs shows its split for approval first [A132, A156]. */
export const BIG_MISSION = 10;
const FOLLOW_CAP = 40_000;

export const planPrompt = (goal: string, projects: string[]) =>
  `Split this goal into jobs. Each job is one piece of work for one agent in one project, and the jobs do not wait on each other. Label each job with its kind:
- "answer": the agent reads the project and explains, shows or finds something; it changes no files. Use it for questions and for "show me", "explain" or "how does" asks.
- "change": the agent changes the project's files; the person reviews and merges the result.
- "propose": the agent brings two to four options to compare before anything is built.
Answer with one JSON object and nothing else:
{"jobs": [{"goal": "<what the agent does, as a brief>", "project": "<project name>", "kind": "answer" | "change" | "propose"}]}
Use one job when the goal is already small.

Goal: ${goal}

Projects: ${projects.join(", ")}`;

export type JobKind = "answer" | "change" | "propose";
const KINDS: readonly string[] = ["answer", "change", "propose"];

export interface Job {
  goal: string;
  project: string;
  kind: JobKind;
}

/**
 * Reads the planner's answer; null when it is not usable. Every job must carry a valid label: a missing or unknown one
 * is refused, never guessed, so an unclassified ask cannot start a job that writes. `defaultKind` is for a request
 * whose kind the person already chose (an approved option builds).
 */
export function readPlan(text: string, projects: string[], defaultKind?: JobKind): Job[] | null {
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
  for (const j of a.jobs as { goal?: unknown; project?: unknown; kind?: unknown }[]) {
    if (typeof j?.goal !== "string" || !j.goal.trim()) return null;
    if (j.kind === undefined ? !defaultKind : typeof j.kind !== "string" || !KINDS.includes(j.kind)) return null;
    const project = projects.length === 1 ? projects[0] : projects.find((p) => p === j.project);
    if (!project) return null;
    jobs.push({ goal: j.goal.trim(), project, kind: (j.kind as JobKind | undefined) ?? defaultKind! });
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
  | { kind: "pick"; why: string; projects: string[] }
  /** `answers` counts the mission's Answer jobs: their pages appear on Outputs, and the bar says so. */
  | { kind: "started"; mission: number; answers: number; jobs: number }
  | { kind: "proposed"; mission: number; answers: number };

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
 * What the ask bar does with a line: it is routed to a project (or the person's pick), split into jobs the
 * Planner labels Answer, Change or Propose, and either started at once or, past BIG_MISSION jobs, proposed.
 * Every job's result reaches the person as an output. Nothing starts while the project is unsure [A135].
 */
export async function askBar(d: AskDeps, text: string, picked?: string[], opts: { forceChange?: boolean } = {}): Promise<Reply> {
  text = text.trim();
  if (!text) throw new Error("Ask something first.");
  const { store, agent } = d;
  const projects = store.projects();
  const quiet = { cwd: realpathSync(tmpdir()), signal: new AbortController().signal, isolated: false, onPid: () => {} };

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
  const fallback = () => chosen.map((project) => ({ goal: chosen.length > 1 ? `${goal}\n\n(This request needs ${chosen.join(" and ")}. Do only the part that belongs in ${project}.)` : goal, project, kind: "change" as const }));
  let jobs: Job[];
  if (opts.forceChange) {
    // The person already picked what to build: every job changes files, whatever the Planner labels it.
    jobs = (readPlan(plan.summary, chosen, "change") ?? fallback()).map((j) => ({ ...j, kind: "change" as const }));
  } else {
    const read = readPlan(plan.summary, chosen);
    if (!read) throw new Error("The planner's answer could not be read. Try again?");
    jobs = read;
  }
  // Propose jobs are tasks too: they run with the rest, bring options to Proposals, and count toward the split gate.
  const tasks: Routed[] = await Promise.all(
    jobs.map(async (j, i) => ({ goal: j.goal, level: "default" as const, kind: j.kind as Kind, project: j.project, base: await currentCommit(store.project(j.project)!.repo), route, origin: text, usage: i === 0 ? usage : undefined })),
  );
  const id = store.addMission(goal, tasks, d.agentName);
  if (tasks.length > BIG_MISSION) return { kind: "proposed", mission: id, answers: tasks.filter((t) => t.kind === "answer").length };
  d.start(id);
  return { kind: "started", mission: id, answers: tasks.filter((t) => t.kind === "answer").length, jobs: tasks.length };
}

/** A follow-up on a finished job's output starts a new job in the same project: an Answer job asks more, a Change job turns the output into files. */
export async function followUp(d: AskDeps, id: number, kind: Kind, text: string): Promise<number> {
  const t = d.store.task(id);
  if (!t || !outputFor(t)) throw new Error("There is no output to follow up.");
  const project = t.project && d.store.project(t.project);
  if (!project) throw new Error("That project is no longer in Muster.");
  const ask = text.trim() || (kind === "change" ? "Save this as a document in the project's docs folder." : "");
  if (!ask) throw new Error("Say what to ask next.");
  // Reference data, each part bounded: the person's original request (carried forward from the first ask, never rebuilt from earlier prompts), what the page shows
  // (hidden content left out, figure meaning kept) and the written answer, each cut on its own so a long answer cannot take the figures' share.
  const said = t.result?.trim() ?? "";
  // A page with its own stylesheet may hide any of its words and Muster cannot render it, so only what the page says about its figures (labels, titles, descriptions) is carried from it.
  const styled = /<style\b/i.test(t.output ?? "");
  const drawn = plainText(t.output ?? "", styled);
  const cut = (x: string) => (x.length > FOLLOW_CAP ? `${x.slice(0, FOLLOW_CAP)}\n[Cut here: the full result is on the output page.]` : x);
  const origin = (t.origin ?? d.store.missions().find((m) => m.run_id === t.run_id)?.goal ?? t.goal).replace(/\s+/g, " ").slice(0, 2000);
  const reference = [origin ? `Original request: ${origin}` : "", drawn && !said.includes(drawn) ? `${styled ? "What the page says about its figures (its own styles may hide its other words, so only labels are carried)" : "What the page shows"}:\n${cut(drawn)}` : "", said ? `Written answer:\n${cut(said)}` : ""].filter(Boolean).join("\n\n");
  const goal = `${ask}\n\n--- Reference: the earlier result, for context only ---\n${reference}`;
  const job: Routed = { goal, level: "default", kind, project: project.name, base: await currentCommit(project.repo), route: { how: "assigned", why: "you followed up on an output" }, origin: origin || undefined };
  const mission = d.store.addMission(ask, [job], d.agentName);
  d.start(mission);
  return mission;
}

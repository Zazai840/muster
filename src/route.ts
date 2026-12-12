import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpathSync } from "node:fs";
import { sep } from "node:path";
import { tmpdir } from "node:os";
import type { Agent, AgentResult } from "./agents.ts";
import type { Project, Routed } from "./db.ts";
import { parseGoalLine, type Level } from "./rigor.ts";
import { fileAtCommit } from "./space.ts";

const sh = promisify(execFile);

/** Where a request went and why, in words the person reads in `muster status`. */
export interface Route {
  how: "at-name" | "folder" | "words" | "model" | "split" | "assigned";
  why: string;
}

/** `unsure` is not a pick: the request waits for the person (`muster assign`). */
export type Unsure = { how: "unsure"; why: string };

export type Choice = { projects: string[]; route: Route } | Unsure;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = (p: Project) => [p.name, ...p.aliases];
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const inside = (dir: string, repo: string) => dir === repo || dir.startsWith(repo + sep);

/** The name a project is called in `word`, or undefined. */
const called = (p: Project, word: string) => names(p).find((n) => sameName(n, word));

/**
 * Steps 1 to 3, free and certain: a leading @name, the folder the person is in, a whole-word name in the
 * request; `oneOff` names the unregistered repo the person is in, if any. Returns the request without its @name, and null when no step answers. Two projects named in the
 * words is null too: it may be a split, which only the model step can tell from a mistake.
 */
export function routeByRules(request: string, cwd: string, projects: Project[], oneOff?: string): { goal: string; pick: Choice } | null {
  const at = /^@(\S+)\s*(.*)$/s.exec(request);
  if (at) {
    const p = projects.find((q) => called(q, at[1]));
    if (!p) return { goal: request, pick: { how: "unsure", why: `@${at[1]} is not a project; add it with muster project add` } };
    return { goal: at[2].trim() || request, pick: { projects: [p.name], route: { how: "at-name", why: `@${at[1]} names ${p.name}` } } };
  }

  // Longest repo path wins, so a project nested in another is still found from its own folder.
  const here = projects
    .filter((p) => inside(cwd, p.repo))
    .sort((a, b) => b.repo.length - a.repo.length)[0];
  if (here) return { goal: request, pick: { projects: [here.name], route: { how: "folder", why: `you asked from inside ${here.name}'s folder` } } };

  if (oneOff) return { goal: request, pick: { projects: [oneOff], route: { how: "folder", why: `you asked from inside ${oneOff}, which is not a registered project, so it runs as a one-off` } } };

  const hits = projects.flatMap((p) => {
    const n = names(p).find((x) => new RegExp(`(?<![\\w-])${escape(x)}(?![\\w-])`, "i").test(request));
    return n ? [{ p, n }] : [];
  });
  if (hits.length === 1) {
    const { p, n } = hits[0];
    return { goal: request, pick: { projects: [p.name], route: { how: "words", why: sameName(n, p.name) ? `"${n}" is the project's name` : `"${n}" is ${p.name}'s other name` } } };
  }
  return null;
}

/** What the model reads about one project: names, README head, top-level files, recent commit subjects. */
export async function describeProject(p: Project): Promise<string> {
  const git = (...a: string[]) => sh("git", ["-C", p.repo, ...a]).then((r) => r.stdout, () => "");
  const readme = ((await fileAtCommit(p.repo, "HEAD", "README.md")) ?? "").split("\n").slice(0, 40).join("\n");
  const files = (await git("ls-tree", "--name-only", "HEAD")).trim().split("\n").join(", ");
  const commits = (await git("log", "-20", "--format=%s")).trim();
  return `## ${p.name}${p.aliases.length ? ` (also called: ${p.aliases.join(", ")})` : ""}\nREADME, first 40 lines:\n${readme}\nTop-level files: ${files}\nRecent commits:\n${commits}`;
}

export const routePrompt = (request: string, described: string[]) =>
  `You decide which project a request is about. Answer with one JSON object and nothing else:
{"projects": ["<project name>", ...], "confidence": "high" or "low"}
Name several projects only when the request needs work in each. Say "low" when you are not sure.

Request: ${request}

--- Projects ---
${described.join("\n\n")}`;

/** Reads the model's answer; anything that is not a confident answer naming real projects is unsure. */
export function readAnswer(text: string, projects: Project[]): { names: string[] } | null {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return null;
  let a: { projects?: unknown; confidence?: unknown };
  try {
    a = JSON.parse(json);
  } catch {
    return null;
  }
  if (a.confidence !== "high" || !Array.isArray(a.projects) || !a.projects.length) return null;
  const found = a.projects.map((n) => projects.find((p) => typeof n === "string" && sameName(p.name, n))?.name);
  return found.every((n): n is string => !!n) ? { names: [...new Set(found as string[])] } : null;
}

/** Step 4: one call to the run's agent, with no space of its own and no tools. */
export async function routeByModel(request: string, projects: Project[], agent: Agent): Promise<{ pick: Choice; usage: Pick<AgentResult, "costUsd" | "inputTokens" | "outputTokens"> }> {
  const described = await Promise.all(projects.map(describeProject));
  const res = await agent({ goal: routePrompt(request, described), brief: request, role: "route", cwd: realpathSync(tmpdir()), signal: new AbortController().signal, isolated: false, onPid: () => {} });
  const usage = { costUsd: res.costUsd, inputTokens: res.inputTokens, outputTokens: res.outputTokens };
  const answer = readAnswer(res.summary, projects);
  if (!answer) return { pick: { how: "unsure", why: `the model was not sure which of ${projects.map((p) => p.name).join(", ")}` }, usage };
  const how = answer.names.length > 1 ? "split" : "model";
  const why = answer.names.length > 1 ? `the request needs ${answer.names.join(" and ")}, one task each` : `read ${answer.names[0]}'s README, files and commits`;
  return { pick: { projects: answer.names, route: { how, why } }, usage };
}

export interface RouteEnv {
  cwd: string;
  projects: Project[];
  agent: Agent;
  /** The git repo the person is in when it is not a registered project; its tasks run as a one-off. */
  oneOff?: { name: string; base: string };
  /** A registered project's HEAD, which its tasks build on. */
  headOf(project: string): Promise<string>;
}

/** Routes every request line; each splits into one task per project, or waits for the person. */
export async function routeLines(lines: string[], level: Level, env: RouteEnv): Promise<Routed[]> {
  const baseOf = async (name: string) => (name === env.oneOff?.name ? env.oneOff.base : env.headOf(name));
  const routeOne = async (line: string): Promise<Routed[]> => {
    const { goal: request, level: lvl } = parseGoalLine(line, level);
    const unsure = (why: string, goal = request, usage?: Routed["usage"]): Routed[] => [{ goal, level: lvl, project: null, base: null, route: { how: "unsure", why }, usage }];
    const rules = routeByRules(request, env.cwd, env.projects, env.oneOff?.name);
    let goal = rules?.goal ?? request;
    let pick = rules?.pick;
    let usage: Routed["usage"];
    if (!pick) {
      if (!env.projects.length) return unsure("no projects are registered; add one with muster project add");
      try {
        ({ pick, usage } = await routeByModel(request, env.projects, env.agent));
      } catch (e) {
        pick = { how: "unsure", why: `the model call failed: ${(e as Error).message}` };
      }
    }
    const chosen = pick;
    if ("how" in chosen) return unsure(chosen.why, goal, usage);
    const split = chosen.projects.length > 1;
    return Promise.all(
      chosen.projects.map(async (project, i): Promise<Routed> => ({
        goal: split ? `${goal}\n\n(This request needs ${chosen.projects.join(" and ")}. Do only the part that belongs in ${project}.)` : goal,
        level: lvl,
        project,
        base: await baseOf(project),
        route: chosen.route,
        // The one routing call is paid once, so it sits on the first task of a split.
        usage: i === 0 ? usage : undefined,
      })),
    );
  };
  // Each task keeps the person's own typed request, whatever the router rewrote its goal into.
  return (await Promise.all(lines.map(async (line) => (await routeOne(line)).map((r) => ({ ...r, origin: r.origin ?? parseGoalLine(line, level).goal }))))).flat();
}

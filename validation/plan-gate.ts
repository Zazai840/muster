// Validation-only gate for the paid production check; no product code imports it. It wraps the agent the service is given, reads the Planner's genuine reply, and throws
// before the service creates any job unless the reply is exactly one job, labelled "answer", naming the one disposable project.
// It reads the raw reply itself: Muster's own plan reader substitutes the sole selected project and would hide a mismatch. A qualifying reply passes through unchanged.
import type { Agent } from "../src/agents.ts";

export function judgePlan(text: string, project: string): string | null {
  const json = /\{[\s\S]*\}/.exec(String(text))?.[0];
  if (!json) return "the reply holds no JSON object";
  let doc: { jobs?: { kind?: unknown; project?: unknown }[] };
  try { doc = JSON.parse(json); } catch { return "the reply is not valid JSON"; }
  const jobs = doc?.jobs;
  if (!Array.isArray(jobs)) return "the reply has no jobs list";
  if (jobs.length !== 1) return `the plan has ${jobs.length} jobs, not one`;
  if (jobs[0]?.kind !== "answer") return `the one job is labelled ${JSON.stringify(jobs[0]?.kind)}, not "answer"`;
  if (jobs[0]?.project !== project) return `the one job names project ${JSON.stringify(jobs[0]?.project)}, not ${JSON.stringify(project)}`;
  return null;
}

export const gatePlan = (agent: Agent, project: string): Agent => async (ctx) => {
  const r = await agent(ctx);
  if (ctx.role !== "plan") return r;
  const why = judgePlan(r.summary, project);
  if (why) throw new Error(`plan gate: ${why}`);
  return r;
};

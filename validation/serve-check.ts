// The one launcher the paid production check starts the service through; no product code imports it. It owns what the ordinary `muster serve` leaves open for a paid run:
// the scrubbed environment (applied first by run-check.ts), the plan gate around the agent the service is given, the built-in GitHub stand-in so no account is read, and a disposable project
// named "muster" so the exact typed ask "show me how muster works" is routed by its words, with no routing model call.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/db.ts";
import type { Agent } from "../src/agents.ts";
import { standinGithub } from "../src/spaces.ts";
import { startServe, type Serving } from "../src/serve.ts";
import { gatePlan } from "./plan-gate.ts";
export { applyServedEnv } from "./served-env.ts";

export const CHECK_PROJECT = "muster";

export async function startCheckService(o: { repo: string; agent: Agent; agentName: string; home?: string; github?: Parameters<typeof startServe>[0]["github"] }): Promise<Serving & { store: Store }> {
  const home = o.home ?? mkdtempSync(join(tmpdir(), "muster-check-"));
  const store = new Store(join(home, "muster.db"));
  store.addProject({ name: CHECK_PROJECT, repo: o.repo, aliases: [], spaces: 1 });
  const s = await startServe({ store, repo: o.repo, home, agent: o.agentName, agents: { [o.agentName]: gatePlan(o.agent, CHECK_PROJECT) }, github: o.github ?? standinGithub });
  return Object.assign(s, { store });
}

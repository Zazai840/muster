// The environment the paid production check starts the service with: only what it needs, a disposable home and Claude configuration folder, and no provider routing
// that could send the three calls (route, plan, answer) through an account or endpoint other than the one key whose vendor cap was confirmed.
const KEEP = ["PATH", "ANTHROPIC_API_KEY"];
const KEEP_PREFIX = "MUSTER_";

export function servedEnv(base: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && (KEEP.includes(k) || k.startsWith(KEEP_PREFIX))) env[k] = v;
  return { ...env, HOME: home, CLAUDE_CONFIG_DIR: home };
}

/** Replaces a process environment, in place, with the scrubbed one; the paid check's process is dedicated, so nothing else reads what is gone. */
export function applyServedEnv(target: NodeJS.ProcessEnv, home: string): void {
  const next = servedEnv(target, home);
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, next);
}

/** What one agent's work may spend. null turns a cap off. Dollars count where an agent reports a price; tokens count where it does not (subscription runs). */
export interface Caps {
  jobUsd: number | null;
  dayUsd: number | null;
  jobTokens: number | null;
  dayTokens: number | null;
}

export const DEFAULT_CAPS: Caps = { jobUsd: 5, dayUsd: 50, jobTokens: 2_000_000, dayTokens: 20_000_000 };

export interface Usage {
  cost_usd: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
}

/** A job's whole spend is judged in one unit: its price when it has one, otherwise its tokens, so a job is never counted twice. */
const spent = (u: Usage) => (u.cost_usd !== null ? { usd: u.cost_usd, tokens: 0 } : { usd: 0, tokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0) });

const usd = (n: number) => `$${n.toFixed(2)}`;
const tokens = (n: number) => `${Math.round(n).toLocaleString("en-US")} tokens`;

/** The marker a stopped job's saved error starts with; the Team row, Output and notification read it back. */
export const OVER_CAP = "Over its cost cap";

export const startOfToday = () => new Date(new Date().setHours(0, 0, 0, 0)).getTime();

/** Thrown before an agent starts when its job or the day is already over a cap. */
export class OverCap extends Error {}

/** Why this job must stop, or null. `today` holds the other jobs that started today; `job` is this job's own running total. */
export function overCap(caps: Caps, job: Usage, today: Usage[]): string | null {
  const mine = spent(job);
  const day = today.map(spent).reduce((a, b) => ({ usd: a.usd + b.usd, tokens: a.tokens + b.tokens }), mine);
  if (caps.jobUsd !== null && mine.usd > caps.jobUsd) return `${OVER_CAP}: this job spent ${usd(mine.usd)}, over the ${usd(caps.jobUsd)} a job may cost.`;
  if (caps.jobTokens !== null && mine.tokens > caps.jobTokens) return `${OVER_CAP}: this job used ${tokens(mine.tokens)}, over the ${tokens(caps.jobTokens)} a job may use.`;
  if (caps.dayUsd !== null && day.usd > caps.dayUsd) return `${OVER_CAP}: today's agents spent ${usd(day.usd)}, over the ${usd(caps.dayUsd)} a day may cost.`;
  if (caps.dayTokens !== null && day.tokens > caps.dayTokens) return `${OVER_CAP}: today's agents used ${tokens(day.tokens)}, over the ${tokens(caps.dayTokens)} a day may use.`;
  return null;
}

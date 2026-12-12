import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import type { Agent } from "./agents.ts";
import type { Store } from "./db.ts";
import { askBar, type AskDeps, type Reply } from "./mission.ts";

/** What an agent brings: a clickable mock-up of screens, or a diagram of boxes and arrows [A31]. */
export type Option = { title: string; summary: string } & (
  | { kind: "mockup"; screens: { name: string; elements: { label: string; /** The screen a click on this element opens. */ goTo?: string }[] }[] }
  | { kind: "diagram"; nodes: { label: string }[]; /** Pairs of node positions. */ edges: [number, number][] }
);

/** A note on a highlighted piece of text or a clicked element of one option [A130]. */
export interface Note {
  /** Index into `versions`: the version the note was written on. */
  version: number;
  option: number;
  kind: "text" | "element";
  /** The highlighted words, or "Screen › label" for an element. */
  target: string;
  text: string;
}

export interface Proposal {
  id: number;
  goal: string;
  /** `revising`: the agent has the notes. `held`: set aside, can still be approved. `approved`: its mission started. */
  state: "ready" | "revising" | "held" | "approved";
  /** Every version, oldest first, so old and new sit side by side [A40]. */
  versions: Option[][];
  notes: Note[];
  picked: number | null;
  mission_id: number | null;
  /** Why the last revision failed; the proposal is back to ready with its old version. */
  error: string | null;
  agent: string;
  /** The project a planned Propose job was routed to; null for a proposal asked on its own. */
  project: string | null;
  created_at: number;
  /** When the state last changed; a revising proposal's bar counts from here. */
  updated_at: number;
}

const SHAPE = `{"options": [
  {"title": "<short name>", "summary": "<one sentence>", "kind": "mockup", "screens": [{"name": "<screen>", "elements": [{"label": "<what the person sees>", "goTo": "<screen it opens, optional>"}]}]},
  {"title": "...", "summary": "...", "kind": "diagram", "nodes": [{"label": "<box>"}], "edges": [[0, 1]]}
]}`;

export const proposePrompt = (goal: string) =>
  `Propose 2 to 4 different options for this goal. Show each as a clickable mock-up (screens of labelled elements) or an architecture diagram (boxes and arrows), never as prose. Keep labels short. Answer with one JSON object and nothing else, shaped like:\n${SHAPE}\n\nGoal: ${goal}`;

export const revisePrompt = (goal: string, notes: Note[]) =>
  `You proposed options for a goal; the person left notes. Revise the options to answer them. Keep the same number of options in the same order. Answer with one JSON object and nothing else, shaped like:\n${SHAPE}\n\nGoal: ${goal}\n\nNotes:\n${notes.map((n) => `- On option ${n.option + 1}, ${n.kind === "text" ? `the words "${n.target}"` : n.target}: ${n.text}`).join("\n")}`;

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

/** Reads an agent's answer into options; null when anything is off, so a half-valid proposal never reaches the screen. */
export function readOptions(answer: string): Option[] | null {
  const json = /\{[\s\S]*\}/.exec(answer)?.[0];
  if (!json) return null;
  let a: { options?: unknown };
  try { a = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(a.options) || a.options.length < 1 || a.options.length > 4) return null;
  const out: Option[] = [];
  for (const o of a.options as Record<string, any>[]) {
    const title = text(o?.title, 60), summary = text(o?.summary, 200);
    if (!title || !summary) return null;
    if (o.kind === "mockup") {
      if (!Array.isArray(o.screens) || o.screens.length < 1 || o.screens.length > 4) return null;
      const screens: Extract<Option, { kind: "mockup" }>["screens"] = [];
      for (const s of o.screens) {
        const name = text(s?.name, 40);
        if (!name || !Array.isArray(s.elements) || s.elements.length < 1 || s.elements.length > 8) return null;
        const elements: { label: string; goTo?: string }[] = [];
        for (const e of s.elements) {
          const label = text(e?.label, 80);
          if (!label) return null;
          elements.push(e.goTo === undefined ? { label } : { label, goTo: String(e.goTo) });
        }
        screens.push({ name, elements });
      }
      // A link to a screen that does not exist would be a dead click in the mock-up.
      if (screens.some((s) => s.elements.some((e) => e.goTo !== undefined && !screens.some((t) => t.name === e.goTo)))) return null;
      out.push({ kind: "mockup", title, summary, screens });
    } else if (o.kind === "diagram") {
      if (!Array.isArray(o.nodes) || o.nodes.length < 2 || o.nodes.length > 8 || !Array.isArray(o.edges) || o.edges.length > 12) return null;
      const nodes: (string | null)[] = o.nodes.map((n: any) => text(n?.label, 40));
      if (nodes.includes(null)) return null;
      const edges = o.edges as unknown[];
      if (!edges.every((e) => Array.isArray(e) && e.length === 2 && e.every((i) => Number.isInteger(i) && i >= 0 && i < nodes.length))) return null;
      out.push({ kind: "diagram", title, summary, nodes: (nodes as string[]).map((label) => ({ label })), edges: edges as [number, number][] });
    } else return null;
  }
  return out;
}

export interface ProposeDeps {
  store: Store;
  agent: Agent;
  agentName: string;
}

const quiet = () => ({ cwd: realpathSync(tmpdir()), signal: new AbortController().signal, isolated: false, onPid: () => {} });

/** An agent brings options for a goal; the proposal is ready when they are drawn. */
export async function propose(d: ProposeDeps, goal: string): Promise<number> {
  goal = goal.trim();
  if (!goal) throw new Error("Say what to propose options for.");
  const r = await d.agent({ goal: proposePrompt(goal), brief: goal, role: "propose", ...quiet() });
  const options = readOptions(r.summary);
  if (!options) throw new Error("The agent's options could not be read.");
  return d.store.addProposal(goal, options, d.agentName);
}

/** Marks the proposal Revising at once, then the same agent answers the notes; the caller awaits only the revision. */
export function startRevision(d: ProposeDeps, id: number, notes: Omit<Note, "version">[]): () => Promise<void> {
  const p = d.store.proposal(id);
  if (!p || (p.state !== "ready" && p.state !== "held")) throw new Error("This proposal is not open for notes.");
  const version = p.versions.length - 1;
  const current = p.versions[version];
  if (!notes.length || notes.length > 50) throw new Error("Add at least one note first.");
  const clean: Note[] = notes.map((n) => {
    const target = text(n.target, 300), body = text(n.text, 2000);
    if (!target || !body || (n.kind !== "text" && n.kind !== "element") || !Number.isInteger(n.option) || n.option < 0 || n.option >= current.length) throw new Error("A note needs its option, its target and its words.");
    return { version, option: n.option, kind: n.kind, target, text: body };
  });
  const all = [...p.notes, ...clean];
  d.store.setProposal(id, "revising", { notes: all });
  return async () => {
    try {
      const r = await d.agent({ goal: revisePrompt(p.goal, clean), brief: JSON.stringify({ options: current }), role: "revise", ...quiet() });
      const options = readOptions(r.summary);
      if (!options || options.length !== current.length) throw new Error("The revised options could not be read.");
      d.store.setProposal(id, "ready", { versions: [...p.versions, options] });
    } catch (e) {
      // Back to ready with the old version: the notes stay recorded and the person can send them again.
      d.store.setProposal(id, "ready", { error: `Revising didn't finish: ${(e as Error).message}` });
    }
  };
}

export function hold(store: Store, id: number) {
  const p = store.proposal(id);
  if (p?.state !== "ready") throw new Error("Only a proposal that is ready can be held.");
  store.setProposal(id, "held");
}

/** Approving the picked option hands it to the Planner like any request: small missions start at once, big ones show their split first [A132]. */
export async function approveOption(d: AskDeps, id: number, option: number, projects?: string[]): Promise<Reply> {
  const p = d.store.proposal(id);
  if (!p || (p.state !== "ready" && p.state !== "held")) throw new Error("This proposal cannot be approved now.");
  const o = p.versions.at(-1)![option];
  if (!o) throw new Error("Pick an option first.");
  const notes = p.notes.filter((n) => n.option === option);
  const request = `Build: ${p.goal}\n\nChosen option: ${o.title}. ${o.summary}${notes.length ? `\n\nNotes to keep:\n${notes.map((n) => `- ${n.target}: ${n.text}`).join("\n")}` : ""}\n\nBuild this option.`;
  // A planned proposal builds in the project it was routed to while that project exists, whatever the request names; any other is routed or picked as before.
  const planned = p.project && d.store.project(p.project) ? [p.project] : undefined;
  const reply = await askBar(d, request, planned ?? projects, { forceChange: true });
  if (reply.kind === "started" || reply.kind === "proposed") d.store.setProposal(id, "approved", { picked: option, mission_id: reply.mission });
  return reply;
}

/** A proposal whose revision died with the service cannot finish; it is ready again with its old version. */
export function settleStale(store: Store) {
  for (const p of store.proposals()) if (p.state === "revising") store.setProposal(p.id, "ready", { error: "Revising stopped when Muster closed. Send the notes again?" });
}

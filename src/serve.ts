import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { Store, activeMerge, musterHome, type Kind, type Task } from "./db.ts";
import { approve, approveReady, drop, inbox, sendBack, type Item, type Outcome } from "./inbox.ts";
import { conflictFixer } from "./conflict.ts";
import { diffOf } from "./diff.ts";
import { killTask, runFleet, type FleetOptions, type ProjectMap } from "./fleet.ts";
import { sharedProvider } from "./space.ts";
import { sameProcess } from "./proc.ts";
import type { Facts } from "./checks.ts";
import { ghCli, localSteps, slots, closeSpace, Setups, type GitHub, type Slot, type SetupView } from "./spaces.ts";

/** "in": signed in. "expired": it was once and is not now, so the window shows only a sign-in screen. "never": first use. */
export interface GithubView {
  state: "in" | "expired" | "never";
  user: string | null;
  /** The one-time code to enter while a sign-in is waiting. */
  signIn: { code: string; url: string } | null;
}
const NO_GITHUB: GithubView = { state: "never", user: null, signIn: null };
import { AGENTS, type Agent } from "./agents.ts";
import { DEFAULT_CAPS, OVER_CAP, startOfToday, type Caps } from "./cap.ts";
import { askBar, followUp, progress, type Counts } from "./mission.ts";
import { outputFor, pageAndWords } from "./output.ts";
import { approveOption, hold, propose, settleStale, startRevision } from "./proposals.ts";

export interface Settings {
  theme: "system" | "dark" | "light";
  currency: "usd" | "gbp" | "share";
  /** Pounds per dollar, for showing costs in £. */
  gbpPerUsd: number;
  /** Dollars of subscription allowance per month, the whole for "share of the subscription". */
  allowanceUsd: number;
  subscriptions: string[];
  /** The four events that notify; each can be switched off. */
  notify: { question: boolean; proposal: boolean; flag: boolean; stuck: boolean };
  /** What a job and a day of agents may spend before an agent is stopped. */
  caps: Caps;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  currency: "usd",
  gbpPerUsd: 0.79,
  allowanceUsd: 100,
  subscriptions: [],
  notify: { question: true, proposal: true, flag: true, stuck: true },
  caps: DEFAULT_CAPS,
};

const SUBSCRIPTIONS = ["Claude", "Codex", "Gemini"];

export const settingsFile = (home = musterHome()) => join(home, "settings.json");
/** Where a running service tells the window how to reach it; the token is per launch. */
export const serveFile = (home = musterHome()) => join(home, "serve.json");

export function loadSettings(home = musterHome()): Settings {
  try {
    const s = JSON.parse(readFileSync(settingsFile(home), "utf8"));
    return { ...DEFAULT_SETTINGS, ...s, notify: { ...DEFAULT_SETTINGS.notify, ...s.notify }, caps: { ...DEFAULT_CAPS, ...s.caps } };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

/** Throws on a value the screen can never send; only known keys are kept. */
export function changeSettings(cur: Settings, patch: Record<string, unknown>): Settings {
  const next = structuredClone(cur);
  if ("theme" in patch) {
    if (!["system", "dark", "light"].includes(patch.theme as string)) throw new Error("theme must be system, dark or light");
    next.theme = patch.theme as Settings["theme"];
  }
  if ("currency" in patch) {
    if (!["usd", "gbp", "share"].includes(patch.currency as string)) throw new Error("currency must be usd, gbp or share");
    next.currency = patch.currency as Settings["currency"];
  }
  for (const k of ["gbpPerUsd", "allowanceUsd"] as const) {
    if (k in patch) {
      if (typeof patch[k] !== "number" || !(patch[k] > 0)) throw new Error(`${k} must be a number above 0`);
      next[k] = patch[k];
    }
  }
  if ("subscriptions" in patch) {
    const subs = patch.subscriptions;
    if (!Array.isArray(subs) || subs.some((s) => !SUBSCRIPTIONS.includes(s))) throw new Error("subscriptions must be Claude, Codex or Gemini");
    next.subscriptions = [...new Set(subs as string[])];
  }
  if ("caps" in patch) {
    const c = patch.caps as Record<string, unknown>;
    for (const k of Object.keys(next.caps) as (keyof Caps)[]) {
      if (!(k in c)) continue;
      if (c[k] !== null && (typeof c[k] !== "number" || !(c[k] > 0))) throw new Error(`${k} must be a number above 0, or null for no cap`);
      next.caps[k] = c[k] as number | null;
    }
  }
  if ("notify" in patch) {
    const n = patch.notify as Record<string, unknown>;
    for (const k of Object.keys(next.notify) as (keyof Settings["notify"])[]) if (k in n) next.notify[k] = n[k] === true;
  }
  return next;
}

export interface TeamRow {
  id: number;
  /** Waits on you, Running, Ready, Queued, Merged, Dropped, Failed or Stopped. */
  state: string;
  job: string;
  agent: string;
  project: string;
  space: string | null;
  cost: number | null;
  /** Why an agent was stopped for its cost cap; null for any other job. */
  overCap: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}


export interface MissionView {
  id: number;
  goal: string;
  state: "proposed" | "started";
  /** `id` is null while the split waits for approval: no task exists yet. */
  jobs: { id: number | null; title: string; project: string; kind: Kind; state: string }[];
  counts: Counts | null;
}

/** Everything the window draws, from the store alone. */
export function snapshot(store: Store, settings: Settings, github: GithubView = NO_GITHUB, setups = new Setups()) {
  const runIds = store.runIds();
  const boxes = runIds.map((r) => inbox(store, r));
  const box = { flagged: boxes.flatMap((b) => b.flagged), ready: boxes.flatMap((b) => b.ready), mergedToday: boxes.reduce((n, b) => n + b.mergedToday, 0) };
  const tasks = runIds.flatMap((r) => store.tasks(r));
  const agents = new Map(runIds.map((r) => [r, store.run(r).agent]));
  const flagged = new Set(box.flagged.map((i) => i.id));
  const ready = new Set(box.ready.map((i) => i.id));
  const stateOf = (t: Task) =>
    t.verdict === "merged" ? "Merged" : t.verdict === "dropped" ? "Dropped" : t.verdict === "sent-back" ? "Sent back"
    : activeMerge(t) ? "Merging"
    : flagged.has(t.id) || t.status === "needs-you" ? "Waits on you"
    : ready.has(t.id) ? "Ready"
    : ({ pending: "Queued", running: "Running", failed: "Failed", killed: "Stopped", done: "Done" } as Record<string, string>)[t.status];
  const team: TeamRow[] = tasks.map((t) => ({
    id: t.id,
    state: stateOf(t),
    job: (t.facts && (JSON.parse(t.facts) as Facts).report.title) || t.goal,
    agent: agents.get(t.run_id)!,
    project: t.project ?? "-",
    space: t.space,
    cost: t.cost_usd,
    overCap: t.status === "needs-you" && t.error?.startsWith(OVER_CAP) ? t.error : null,
    startedAt: t.started_at,
    finishedAt: t.finished_at,
  }));
  const row = new Map(team.map((r) => [r.id, r]));
  const missionOfRun = new Map(store.missions().flatMap((m) => (m.run_id === null ? [] : [[m.run_id, m.id] as const])));
  // The page itself is fetched on demand: pages can be large and this snapshot goes out on every change.
  const outputs = tasks.flatMap((t) => outputFor(t, missionOfRun.get(t.run_id) ?? null) ?? []).sort((a, b) => b.at - a.at || b.id - a.id);
  const missions = store.missions().flatMap((m): MissionView[] => {
    if (m.state === "dropped") return [];
    if (m.state === "proposed") return [{ id: m.id, goal: m.goal, state: "proposed", jobs: m.jobs.map((j) => ({ id: null, title: j.goal, project: j.project!, kind: j.kind ?? "change", state: "Proposed" })), counts: null }];
    const jobs = store.tasks(m.run_id!).map((t) => ({ id: t.id, title: row.get(t.id)!.job, project: t.project!, kind: t.kind, state: row.get(t.id)!.state }));
    const counts = progress(jobs.map((j) => j.state));
    // A finished mission leaves the list; its results live in the Inbox, Outputs and Team [A174].
    return counts.finished ? [] : [{ id: m.id, goal: m.goal, state: "started", jobs, counts }];
  });
  const today = startOfToday();
  const spendToday = tasks.filter((t) => (t.started_at ?? 0) >= today).reduce((s, t) => s + (t.cost_usd ?? 0), 0);
  return {
    inbox: box,
    team,
    missions,
    // Dropped missions are not listed above; a window that started waiting on one learns it is gone from here, whenever it began to wait.
    droppedMissions: store.missions().filter((m) => m.state === "dropped").map((m) => m.id),
    proposals: store.proposals(),
    outputs,
    spendToday,
    projects: store.projects().map((p) => ({ name: p.name, spaces: p.spaces, repo: p.repo, slots: slots(store, setups, p.name, store.latestRunId()) as Slot[], setup: setups.get(p.name) as SetupView | null })),
    github,
    settings,
  };
}

export type Snapshot = ReturnType<typeof snapshot>;

export interface Notice {
  kind: "question" | "flag" | "proposal" | "stuck";
  id: number;
  title: string;
  text: string;
}

/** What is new since `before`: a flagged result that arrived, or an agent that now waits on the person. */
export function notices(before: Snapshot, after: Snapshot): Notice[] {
  const flagSeen = new Set(before.inbox.flagged.map((i: Item) => i.id));
  const askSeen = new Set(before.team.filter((r) => r.state === "Waits on you").map((r) => r.id));
  const out: Notice[] = [];
  for (const i of after.inbox.flagged) if (!flagSeen.has(i.id)) out.push({ kind: "flag", id: i.id, title: i.title, text: i.flag! });
  const flagged = new Set(after.inbox.flagged.map((i: Item) => i.id));
  for (const r of after.team)
    if (r.state === "Waits on you" && !flagged.has(r.id) && !askSeen.has(r.id)) out.push(r.overCap ? { kind: "stuck", id: r.id, title: r.job, text: `Flagged: ${r.overCap}` } : { kind: "question", id: r.id, title: r.job, text: "An agent asks something." });
  // A proposal is ready when it is new, or when a revision brought a new version back.
  const versions = new Map(before.proposals.map((p) => [p.id, p.versions.length]));
  for (const p of after.proposals) if (p.state !== "revising" && p.versions.length > (versions.get(p.id) ?? 0)) out.push({ kind: "proposal", id: p.id, title: p.goal, text: p.versions.length > 1 ? "A revised proposal is ready." : "A proposal is ready." });
  return out.filter((n) => after.settings.notify[n.kind === "flag" ? "flag" : n.kind]);
}

const UI = join(import.meta.dirname, "ui");
// The licence text Settings shows (A28); it ships at the package root beside src/.
const LICENCE = join(import.meta.dirname, "..", "LICENSE");
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wav": "audio/wav" };

export interface ServeOptions {
  store: Store;
  /** The repo a result merges into when its project is not registered. */
  repo: string;
  home?: string;
  port?: number;
  /** How often the store is read for changes; tests shorten it. */
  pollMs?: number;
  /** The agent that answers the ask bar, plans missions and builds their jobs. */
  agent?: string;
  /** Agents by name; tests inject here. */
  agents?: Record<string, Agent>;
  /** Where repos come from; tests give a stand-in for the gh command line. */
  github?: GitHub;
  /** As FleetOptions.policy. */
  policy?: FleetOptions["policy"];
}

export interface Serving {
  url: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

export async function startServe(o: ServeOptions): Promise<Serving> {
  const home = o.home ?? musterHome();
  const token = randomBytes(24).toString("hex");
  let settings = loadSettings(home);
  const repoFor = (t: Task) => o.store.project(t.project ?? "")?.repo ?? o.repo;
  // Merges run one at a time: two git merges in one repo would fight over its index.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(f: () => Promise<T>): Promise<T> => {
    const r = queue.then(f);
    queue = r.catch(() => {});
    return r;
  };

  const fixer = conflictFixer(o.store, { agents: o.agents });
  const agentName = o.agent ?? "claude";
  const drivers = new Set<Promise<void>>();
  const approving = new Set<number>();
  // A sent-back result or a started mission is a run; this service drives it unless another process is already running that run.
  const driving = new Set<number>();
  const kick = (runId: number) => {
    const run = o.store.run(runId);
    if (driving.has(runId) || (run.pid && run.pid !== process.pid && sameProcess(run.pid, run.pid_started))) return;
    const projects: ProjectMap = {};
    for (const t of o.store.tasks(runId)) if (t.project) projects[t.project] = { repo: repoFor(t), spaces: o.store.project(t.project)?.spaces ?? run.concurrency, warm: !!o.store.project(t.project) };
    driving.add(runId);
    const d = runFleet({ store: o.store, runId, provider: sharedProvider(o.repo), repo: o.repo, agent: o.agents?.[run.agent], agents: o.agents, projects, policy: o.policy, caps: () => settings.caps })
      .catch(() => {})
      .finally(() => (driving.delete(runId), drivers.delete(d)));
    drivers.add(d);
  };
  const start = (missionId: number) => {
    const m = o.store.mission(missionId)!;
    const runId = o.store.createRoutedRun(m.agent, 8, "", m.jobs);
    o.store.setMission(m.id, "started", runId);
    kick(runId);
  };

  settleStale(o.store);
  const git = o.github ?? ghCli;
  const setups = new Setups();
  /** Which GitHub repo each new project came from, for a retry of its fetch. */
  const cameFrom = new Map<string, string>();
  const seenFile = join(home, "github.json");
  const everSignedIn = () => existsSync(seenFile);
  const known = (): string | null => {
    try { return JSON.parse(readFileSync(seenFile, "utf8")).user ?? null; } catch { return null; }
  };
  // Until gh answers, someone who signed in before is taken to still be: an offline launch must not show the sign-in screen.
  let gh: GithubView = everSignedIn() ? { state: "in", user: known(), signIn: null } : { state: "never", user: null, signIn: null };
  // A failed read (no network) keeps what was known: an offline laptop must not look like an expired sign-in.
  const checkGithub = async () => {
    try {
      const user = await git.user();
      if (user) {
        if (!everSignedIn()) writeFileSync(seenFile, JSON.stringify({ user }));
        gh = { state: "in", user, signIn: null };
      } else gh = { state: everSignedIn() ? "expired" : "never", user: null, signIn: gh.signIn };
    } catch {}
    refresh();
  };
  const clients = new Set<ServerResponse>();
  let last = snapshot(o.store, settings, gh, setups);
  let lastJson = JSON.stringify(last);
  const push = (event: string, data: unknown) => {
    for (const c of clients) c.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const refresh = () => {
    const now = snapshot(o.store, settings, gh, setups);
    const json = JSON.stringify(now);
    if (json === lastJson) return;
    for (const n of notices(last, now)) push("notify", n);
    last = now;
    lastJson = json;
    push("state", now);
  };
  setups.onChange = () => refresh();
  const timer = setInterval(refresh, o.pollMs ?? 1000);
  let checkedAt = Date.now();
  const ghTimer = setInterval(() => {
    if (gh.signIn || Date.now() - checkedAt > 60_000) checkedAt = Date.now(), void checkGithub();
  }, 2000);
  await checkGithub();

  let port = 0;
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const cookieOf = (req: IncomingMessage) => /(?:^|;\s*)muster=([0-9a-f]+)/.exec(req.headers.cookie ?? "")?.[1] ?? "";
  const send = (res: ServerResponse, code: number, body: unknown, type = "application/json") => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const readJson = async (req: IncomingMessage) => {
    let s = "";
    for await (const c of req) if ((s += c).length > 100_000) throw new Error("request too large");
    return s ? JSON.parse(s) : {};
  };
  const outcome = (res: ServerResponse, r: Outcome | Outcome[]) => {
    refresh();
    send(res, 200, r);
  };

  const server = createServer(async (req, res) => {
    try {
      // Host and Origin checks keep a web page in another tab from reaching a service that sits on localhost.
      if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, { error: "wrong host" });
      const origin = req.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${port}`) return send(res, 403, { error: "wrong origin" });
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const given = url.searchParams.get("token");
      if (given && same(given, token) && req.method === "GET" && url.pathname === "/") {
        res.writeHead(302, { location: "/", "set-cookie": `muster=${token}; HttpOnly; SameSite=Strict; Path=/` });
        return res.end();
      }
      if (!same(cookieOf(req), token)) return send(res, 401, { error: "Open Muster from its window, or with the link muster serve printed." });

      if (req.method === "GET" && url.pathname === "/api/state") return send(res, 200, last);
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write(`event: state\ndata: ${lastJson}\n\n`);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/licence") {
        if (!existsSync(LICENCE)) return send(res, 404, { error: "The licence file is missing." });
        return send(res, 200, { text: readFileSync(LICENCE, "utf8") });
      }
      if (req.method === "GET" && url.pathname === "/api/repos") {
        if (gh.state !== "in") return send(res, 401, { error: "Sign in to GitHub first." });
        return send(res, 200, await git.repos());
      }
      if (req.method === "GET" && url.pathname === "/api/output") {
        const t = o.store.task(Number(url.searchParams.get("id")));
        const page = t && pageAndWords(t);
        if (!page) return send(res, 404, { error: "That output isn't ready." });
        return send(res, 200, page);
      }
      if (req.method === "GET" && url.pathname === "/api/diff") {
        const id = Number(url.searchParams.get("id"));
        const t = o.store.task(id);
        // Only a result waiting in the Inbox has a branch to read; a decided one's branch is gone.
        const waiting = last.inbox.flagged.concat(last.inbox.ready).some((i) => i.id === id);
        if (!t?.branch || !waiting) return send(res, 404, { error: "That result isn't in the Inbox any more." });
        const g = (JSON.parse(t.facts!) as Facts).gate;
        const gate = { state: g.state, cmd: g.cmd, exit: g.exit, log: g.log ?? g.tail ?? "" };
        return send(res, 200, { title: last.inbox.flagged.concat(last.inbox.ready).find((i) => i.id === id)!.title, gate, ...(await diffOf(repoFor(t), t.branch)) });
      }
      if (req.method === "GET") {
        const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        if (/^[\w.-]+$/.test(file) && TYPES[extname(file)] && existsSync(join(UI, file))) return send(res, 200, readFileSync(join(UI, file)), TYPES[extname(file)]);
        return send(res, 404, { error: "not found" });
      }
      if (req.method !== "POST") return send(res, 405, { error: "method" });

      const body = await readJson(req);
      const id = Number(body.id);
      if (url.pathname === "/api/approve") {
        // A conflict fix takes minutes: answer once the result is marked as being fixed, and let it finish in the background.
        let mark!: () => void;
        const marked = new Promise<"fixing">((ok) => (mark = () => ok("fixing")));
        const done = approve(o.store, repoFor, id, fixer, { lock: serial, marked: mark });
        const first = await Promise.race([done, marked]);
        if (first !== "fixing") return outcome(res, first);
        done.catch(() => {}).finally(refresh);
        return outcome(res, { ok: true, fixing: true });
      }
      if (url.pathname === "/api/drop") return outcome(res, await serial(() => drop(o.store, repoFor, id)));
      if (url.pathname === "/api/approve-ready") {
        const out: Outcome[] = [];
        for (const r of o.store.runIds()) out.push(...(await approveReady(o.store, repoFor, r, fixer, { lock: serial })));
        return outcome(res, out);
      }
      if (url.pathname === "/api/send-back") {
        const r = await serial(() => sendBack(o.store, repoFor, id, String(body.note ?? "")));
        if (r.ok) kick(o.store.task(id)!.run_id);
        return outcome(res, r);
      }
      if (url.pathname === "/api/github/sign-in") {
        const r = await git.signIn();
        gh = { ...gh, signIn: r };
        refresh();
        return send(res, 200, r);
      }
      if (url.pathname === "/api/projects") {
        const spaces = Number(body.spaces);
        if (!Number.isInteger(spaces) || spaces < 1 || spaces > 20) throw new Error("Spaces must be a whole number from 1 to 20.");
        const picked: unknown = body.repos;
        if (!Array.isArray(picked) || !picked.length || picked.some((r) => typeof r !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(r))) throw new Error("Pick at least one repo.");
        const results = (picked as string[]).map((full) => {
          const name = full.split("/")[1];
          try {
            o.store.addProject({ name, repo: join(home, "projects", name), aliases: [], spaces });
            cameFrom.set(name, full);
            void setups.start(name, localSteps(o.store, git, home, name, full));
            return { ok: true, name };
          } catch (e) {
            return { ok: false, name, error: (e as Error).message };
          }
        });
        refresh();
        return send(res, 200, results);
      }
      if (url.pathname === "/api/projects/retry") {
        const name = String(body.name);
        if (!o.store.project(name)) throw new Error(`There is no project ${name}. Refresh the list.`);
        if (setups.running(name)) throw new Error(`${name} is already starting its spaces.`);
        const full = cameFrom.get(name) ?? null;
        if (!full && !existsSync(join(o.store.project(name)!.repo, ".git"))) throw new Error(`Muster no longer knows where ${name} came from. Remove it and add it again.`);
        void setups.start(name, localSteps(o.store, git, home, name, full));
        refresh();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/projects/remove") {
        o.store.removeProject(String(body.name));
        setups.clear(String(body.name));
        refresh();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/spaces/close") {
        await closeSpace(o.store, setups, String(body.name), o.store.latestRunId());
        refresh();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/ask") {
        const agent = (o.agents ?? AGENTS)[agentName];
        if (!agent) throw new Error(`unknown agent: ${agentName}`);
        // "Propose ..." asks an agent for options to compare instead of starting work.
        // The ask bar's chip sends the kind the person chose; without one, the words decide as before.
        const kind = body.kind === undefined ? undefined : (["answer", "change", "propose"] as const).find((k) => k === body.kind);
        if (body.kind !== undefined && !kind) throw new Error("The kind is Answer, Change or Propose.");
        const asked = kind === "propose" ? ([, String(body.text ?? "").trim().replace(/^propose\b[:\s]*/i, "")] as const) : kind ? null : /^propose\b[:\s]*(.*)$/is.exec(String(body.text ?? "").trim());
        if (asked) {
          const proposal = await propose({ store: o.store, agent, agentName }, asked[1]);
          refresh();
          return send(res, 200, { kind: "proposal", proposal });
        }
        const r = await askBar({ store: o.store, agent, agentName, start }, String(body.text ?? ""), Array.isArray(body.projects) ? body.projects.map(String) : undefined, { kind: kind as "answer" | "change" | undefined });
        refresh();
        return send(res, 200, r);
      }
      if (url.pathname === "/api/outputs/seen") {
        if (!o.store.task(id)) throw new Error("There is no such output.");
        o.store.update(id, { seen: 1 });
        refresh();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/outputs/follow-up") {
        const agent = (o.agents ?? AGENTS)[agentName];
        if (!agent) throw new Error(`unknown agent: ${agentName}`);
        if (body.kind !== "answer" && body.kind !== "change") throw new Error("A follow-up is an answer or a change.");
        await followUp({ store: o.store, agent, agentName, start }, id, body.kind, String(body.text ?? ""));
        refresh();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/mission/approve" || url.pathname === "/api/mission/drop") {
        if (o.store.mission(id)?.state !== "proposed") throw new Error(`mission ${id} is not waiting for approval`);
        if (url.pathname.endsWith("approve")) start(id);
        else o.store.setMission(id, "dropped");
        refresh();
        return send(res, 200, { ok: true });
      }
      if (url.pathname.startsWith("/api/proposals/")) {
        const agent = (o.agents ?? AGENTS)[agentName];
        if (!agent) throw new Error(`unknown agent: ${agentName}`);
        const deps = { store: o.store, agent, agentName };
        const act = url.pathname.slice("/api/proposals/".length);
        if (act === "hold") hold(o.store, id);
        else if (act === "revise") {
          const run = startRevision(deps, id, Array.isArray(body.notes) ? body.notes : []);
          const d = run().finally(() => (drivers.delete(d), refresh()));
          drivers.add(d);
        } else if (act === "approve") {
          if (approving.has(id)) throw new Error("This proposal is already being approved.");
          approving.add(id);
          try {
            const r = await approveOption({ ...deps, start }, id, Number(body.option), Array.isArray(body.projects) ? body.projects.map(String) : undefined);
            refresh();
            return send(res, 200, r);
          } finally {
            approving.delete(id);
          }
        } else return send(res, 404, { error: "not found" });
        refresh();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/stop") {
        const message = killTask(o.store, id);
        refresh();
        return send(res, 200, { ok: true, message });
      }
      if (url.pathname === "/api/settings") {
        settings = changeSettings(settings, body);
        writeFileSync(settingsFile(home), JSON.stringify(settings, null, 2));
        refresh();
        return send(res, 200, settings);
      }
      return send(res, 404, { error: "not found" });
    } catch (e) {
      send(res, 400, { error: (e as Error).message });
    }
  });
  await new Promise<void>((ok) => server.listen(o.port ?? 0, "127.0.0.1", ok));
  port = (server.address() as { port: number }).port;
  writeFileSync(serveFile(home), JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 });

  return {
    url: `http://127.0.0.1:${port}/?token=${token}`,
    port,
    token,
    async close() {
      clearInterval(timer);
      clearInterval(ghTimer);
      await Promise.all(drivers);
      for (const c of clients) c.end();
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      rmSync(serveFile(home), { force: true });
    },
  };
}

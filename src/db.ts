import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { procStart, sameProcess } from "./proc.ts";
import { parseGoalLine, type Level } from "./rigor.ts";
import type { Route, Unsure } from "./route.ts";
import type { Proposal } from "./proposals.ts";

/** Where Muster keeps its one store; MUSTER_HOME moves it (tests use a folder of their own). */
export const musterHome = () => process.env.MUSTER_HOME || join(homedir(), ".muster");

export interface Project {
  name: string;
  /** The git repo's top folder. */
  repo: string;
  /** Other names the person calls it by. */
  aliases: string[];
  /** How many tasks may work in this project at once; each has a kept-ready space `name/1..N`. */
  spaces: number;
  provider: "local";
}

/** One task of a routed run: `project` is null while it waits for the person. */
export interface Routed {
  goal: string;
  level: Level;
  /** Missing on a mission saved before jobs had kinds: it reads as a change. */
  kind?: Kind;
  project: string | null;
  base: string | null;
  route: Route | Unsure;
  /** The person's own words that started the work, carried unchanged through follow-ups; the goal may hold Planner or follow-up text instead. */
  origin?: string;
  /** What the model call that routed it cost. */
  usage?: { costUsd: number | null; inputTokens: number | null; outputTokens: number | null };
}

/** What a job is for: an Answer reads the project and changes nothing; a Change builds on a branch. */
export type Kind = "answer" | "change" | "propose";

export type Status = "pending" | "running" | "done" | "needs-you" | "failed" | "killed";

export interface Task {
  id: number;
  run_id: number;
  goal: string;
  level: Level;
  /** JSON of Facts: what Muster itself recorded about the work. */
  facts: string | null;
  status: Status;
  branch: string | null;
  attempt: number;
  cost_usd: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  result: string | null;
  error: string | null;
  agent_pid: number | null;
  agent_started: string | null;
  kill_requested: number;
  /** The project the task belongs to; null for a library caller that names none. */
  project: string | null;
  /** The project's HEAD when the task was queued; the task builds on it. */
  base: string | null;
  /** JSON of Route: how and why the project was chosen. */
  route: string | null;
  /** The kept-ready space the task holds while running, such as web/2. */
  space: string | null;
  /** What the person did with the result: null while it waits for them. */
  verdict: "merged" | "dropped" | "sent-back" | null;
  decided_at: number | null;
  /** The person's own words that started the work, carried through follow-ups and redos; the goal holds Planner or follow-up text instead. */
  origin: string | null;
  /** The agent's conversation, so a send-back can resume it where the agent allows. */
  session: string | null;
  /** The result this task redoes after the person sent it back. */
  parent: number | null;
  /** Set while a merge conflict is being fixed, as `phase|pid|started` of the process fixing it; read it with `activeMerge`. */
  merging: string | null;
  started_at: number | null;
  finished_at: number | null;
  kind: Kind;
  /** The visual page the agent drew, as the HTML it sent; null when it sent none, and Muster then writes one (see output.ts). */
  output: string | null;
  /** 1 once the person pressed Got it on this job's output. */
  seen: number;
  /** The proposal a Propose job made, so its output can open those exact options. */
  proposal: number | null;
}

/** A goal split into jobs. `proposed` waits for the person to approve the split; `started` has a run. */
export interface Mission {
  id: number;
  goal: string;
  jobs: Routed[];
  state: "proposed" | "started" | "dropped";
  run_id: number | null;
  agent: string;
  created_at: number;
}

export interface Run {
  id: number;
  agent: string;
  concurrency: number;
  base: string;
  pid: number | null;
  pid_started: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, agent TEXT NOT NULL, concurrency INTEGER NOT NULL,
  base TEXT NOT NULL, pid INTEGER, pid_started TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), goal TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'default', facts TEXT,
  status TEXT NOT NULL DEFAULT 'pending', branch TEXT, attempt INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL, input_tokens INTEGER, output_tokens INTEGER, result TEXT, error TEXT,
  agent_pid INTEGER, agent_started TEXT, kill_requested INTEGER NOT NULL DEFAULT 0, verdict TEXT, decided_at INTEGER, started_at INTEGER, finished_at INTEGER);
CREATE TABLE IF NOT EXISTS projects (
  name TEXT PRIMARY KEY, repo TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]',
  spaces INTEGER NOT NULL, provider TEXT NOT NULL DEFAULT 'local');
CREATE TABLE IF NOT EXISTS missions (
  id INTEGER PRIMARY KEY, goal TEXT NOT NULL, jobs TEXT NOT NULL, state TEXT NOT NULL,
  run_id INTEGER, agent TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY, goal TEXT NOT NULL, state TEXT NOT NULL, versions TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '[]',
  picked INTEGER, mission_id INTEGER, error TEXT, agent TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, project TEXT);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, task_id INTEGER, ts INTEGER NOT NULL, type TEXT NOT NULL, data TEXT);
`;

/** The phase a conflict fix is in, or null; a fix whose process has died counts as not running, so its result is not hidden for ever. */
export function activeMerge(t: Pick<Task, "merging">): "fixing" | "reviewing" | null {
  if (!t.merging) return null;
  const [phase, pid, started] = t.merging.split("|");
  return sameProcess(Number(pid), started || null) ? (phase as "fixing" | "reviewing") : null;
}

const PAUSE = new Int32Array(new SharedArrayBuffer(4));

export class Store {
  db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // WAL + busy timeout let `status` and `kill` run from other processes while a run writes.
    this.db.exec("PRAGMA busy_timeout=5000");
    // Several processes switching a new file to WAL at once can each fail with "database is locked": SQLite does not wait
    // there, as waiting while holding a read lock would deadlock, and the busy timeout does not cover it. Retry with a pause
    // until one switch lands (a switch that finds the file already WAL succeeds).
    for (let tries = 0; ; tries++) {
      try {
        this.db.exec("PRAGMA journal_mode=WAL");
        break;
      } catch (e) {
        if (tries >= 200) throw e;
        Atomics.wait(PAUSE, 0, 0, 25);
      }
    }
    // One write transaction around create and migrate: two processes opening a new file at once would otherwise both read a column as missing and both add it.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.migrate();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private migrate() {
    this.db.exec(SCHEMA);
    // Databases made before rigour levels lack these columns.
    const cols = (this.db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("level")) this.db.exec("ALTER TABLE tasks ADD COLUMN level TEXT NOT NULL DEFAULT 'default'");
    if (!cols.includes("facts")) this.db.exec("ALTER TABLE tasks ADD COLUMN facts TEXT");
    for (const c of ["project", "base", "route", "space"]) if (!cols.includes(c)) this.db.exec(`ALTER TABLE tasks ADD COLUMN ${c} TEXT`);
    if (!cols.includes("session")) this.db.exec("ALTER TABLE tasks ADD COLUMN session TEXT; ALTER TABLE tasks ADD COLUMN parent INTEGER; ALTER TABLE tasks ADD COLUMN merging TEXT");
    if (!cols.includes("kind")) this.db.exec("ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'change'; ALTER TABLE tasks ADD COLUMN output TEXT; ALTER TABLE tasks ADD COLUMN seen INTEGER NOT NULL DEFAULT 0");
    if (!cols.includes("origin")) this.db.exec("ALTER TABLE tasks ADD COLUMN origin TEXT");
    if (!cols.includes("proposal")) this.db.exec("ALTER TABLE tasks ADD COLUMN proposal INTEGER");
    if (!cols.includes("verdict")) this.db.exec("ALTER TABLE tasks ADD COLUMN verdict TEXT; ALTER TABLE tasks ADD COLUMN decided_at INTEGER");
    const pcols = (this.db.prepare("PRAGMA table_info(proposals)").all() as { name: string }[]).map((c) => c.name);
    if (!pcols.includes("project")) this.db.exec("ALTER TABLE proposals ADD COLUMN project TEXT");
  }

  private newRun(agent: string, concurrency: number, base: string): number {
    const run = this.db
      .prepare("INSERT INTO runs (agent, concurrency, base, pid, pid_started, created_at) VALUES (?,?,?,?,?,?)")
      .run(agent, concurrency, base, process.pid, procStart(process.pid), Date.now());
    return Number(run.lastInsertRowid);
  }

  /** Each goal line may start `quick:`, `default:` or `careful:`; otherwise it takes `level`. */
  createRun(agent: string, concurrency: number, base: string, goals: string[], level: Level = "default", project?: { name: string; base: string }): number {
    const runId = this.newRun(agent, concurrency, base);
    const ins = this.db.prepare("INSERT INTO tasks (run_id, goal, level, project, base) VALUES (?,?,?,?,?)");
    for (const line of goals) {
      const g = parseGoalLine(line, level);
      ins.run(runId, g.goal, g.level, project?.name ?? null, project?.base ?? null);
    }
    return runId;
  }

  /** A run whose tasks were already routed. A task with no project waits as needs-you until `assign`. */
  createRoutedRun(agent: string, concurrency: number, base: string, tasks: Routed[]): number {
    const runId = this.newRun(agent, concurrency, base);
    const ins = this.db.prepare("INSERT INTO tasks (run_id, goal, level, project, base, route, status, cost_usd, input_tokens, output_tokens, kind, origin) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const t of tasks)
      ins.run(runId, t.goal, t.level, t.project, t.base, JSON.stringify(t.route), t.project ? "pending" : "needs-you", t.usage?.costUsd ?? null, t.usage?.inputTokens ?? null, t.usage?.outputTokens ?? null, t.kind ?? "change", t.origin ?? null);
    return runId;
  }

  addMission(goal: string, jobs: Routed[], agent: string): number {
    const r = this.db.prepare("INSERT INTO missions (goal, jobs, state, agent, created_at) VALUES (?,?,'proposed',?,?)").run(goal, JSON.stringify(jobs), agent, Date.now());
    return Number(r.lastInsertRowid);
  }

  missions(): Mission[] {
    return (this.db.prepare("SELECT * FROM missions ORDER BY id").all() as unknown as (Omit<Mission, "jobs"> & { jobs: string })[]).map((m) => ({ ...m, jobs: JSON.parse(m.jobs) }));
  }

  mission(id: number): Mission | undefined {
    return this.missions().find((m) => m.id === id);
  }

  setMission(id: number, state: Mission["state"], runId: number | null = null) {
    this.db.prepare("UPDATE missions SET state=?, run_id=? WHERE id=?").run(state, runId, id);
  }

  /** `project` is the one a planned Propose job was routed to; a standalone proposal has none and is routed when approved. */
  addProposal(goal: string, options: Proposal["versions"][number], agent: string, project: string | null = null): number {
    const now = Date.now();
    const r = this.db.prepare("INSERT INTO proposals (goal, state, versions, agent, created_at, updated_at, project) VALUES (?,'ready',?,?,?,?,?)").run(goal, JSON.stringify([options]), agent, now, now, project);
    return Number(r.lastInsertRowid);
  }

  /** A Propose job ends with its proposal and its link to it saved together, so a crash cannot leave one without the other. */
  finishPropose(taskId: number, goal: string, options: Proposal["versions"][number], agent: string, fields: Partial<Task>, project: string | null = null): number {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const id = this.addProposal(goal, options, agent, project);
      this.update(taskId, { ...fields, proposal: id });
      this.db.exec("COMMIT");
      return id;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  proposals(): Proposal[] {
    type Row = Omit<Proposal, "versions" | "notes"> & { versions: string; notes: string };
    return (this.db.prepare("SELECT * FROM proposals ORDER BY id").all() as unknown as Row[]).map((p) => ({ ...p, versions: JSON.parse(p.versions), notes: JSON.parse(p.notes) }));
  }

  proposal(id: number): Proposal | undefined {
    return this.proposals().find((p) => p.id === id);
  }

  /** Changes a proposal's state, and optionally its versions, notes, pick, mission or error; `error` is cleared unless given. */
  setProposal(id: number, state: Proposal["state"], f: Partial<Pick<Proposal, "versions" | "notes" | "picked" | "mission_id" | "error">> = {}) {
    const p = this.proposal(id)!;
    this.db
      .prepare("UPDATE proposals SET state=?, versions=?, notes=?, picked=?, mission_id=?, error=?, updated_at=? WHERE id=?")
      .run(state, JSON.stringify(f.versions ?? p.versions), JSON.stringify(f.notes ?? p.notes), f.picked ?? p.picked, f.mission_id ?? p.mission_id, f.error ?? null, Date.now(), id);
  }

  runIds(): number[] {
    return (this.db.prepare("SELECT id FROM runs ORDER BY id").all() as { id: number }[]).map((r) => r.id);
  }

  /** Answers a task waiting for a project: it takes the project and goes back to pending. */
  assign(id: number, project: Project, base: string) {
    const t = this.task(id);
    if (!t) throw new Error(`no task ${id}`);
    if (t.status !== "needs-you" || t.project !== null) throw new Error(`task ${id} is not waiting for a project`);
    const route: Route = { how: "assigned", why: `you assigned it to ${project.name}` };
    this.update(id, { project: project.name, base, route: JSON.stringify(route), status: "pending" });
    this.event(id, "assigned", { project: project.name });
  }

  run(id: number): Run {
    return this.db.prepare("SELECT * FROM runs WHERE id=?").get(id) as unknown as Run;
  }

  latestRunId(): number | null {
    const r = this.db.prepare("SELECT MAX(id) AS id FROM runs").get() as { id: number | null };
    return r.id;
  }

  setRunPid(id: number, pid: number | null) {
    this.db.prepare("UPDATE runs SET pid=?, pid_started=? WHERE id=?").run(pid, pid === null ? null : procStart(pid), id);
  }

  /** Every task of a run without its page: pages can be large and this is read on every poll. `task(id)` has the page. */
  tasks(runId: number): Task[] {
    const cols = (this.db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name).filter((n) => n !== "output");
    return this.db.prepare(`SELECT ${cols.join(", ")}, NULL AS output FROM tasks WHERE run_id=? ORDER BY id`).all(runId) as unknown as Task[];
  }

  task(id: number): Task | undefined {
    return this.db.prepare("SELECT * FROM tasks WHERE id=?").get(id) as unknown as Task | undefined;
  }

  /** Tasks holding a space: this run's, plus those of other runs whose process is still alive. */
  busy(project: string | null, runId: number): Task[] {
    const rows = this.db.prepare("SELECT * FROM tasks WHERE status='running' AND project IS ?").all(project) as unknown as Task[];
    const alive = new Map<number, boolean>();
    return rows.filter((t) => {
      if (t.run_id === runId) return true;
      if (project === null) return false;
      if (!alive.has(t.run_id)) {
        const r = this.run(t.run_id);
        alive.set(t.run_id, sameProcess(r.pid, r.pid_started));
      }
      return alive.get(t.run_id)!;
    });
  }

  /**
   * Atomically takes the next pending task whose project has a free space; BEGIN IMMEDIATE keeps two
   * claimers, even in different processes, from taking the same row or the same space. A task of a
   * full project is skipped, so it waits without holding up the others.
   */
  claim(runId: number, limits: (project: string | null) => { spaces: number; warm: boolean }): Task | undefined {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const pending = this.db
        .prepare("SELECT * FROM tasks WHERE run_id=? AND status='pending' AND kill_requested=0 ORDER BY id")
        .all(runId) as unknown as Task[];
      let taken: Task | undefined;
      for (const t of pending) {
        const { spaces, warm } = limits(t.project);
        const busy = this.busy(t.project, runId);
        if (busy.length >= spaces) continue;
        let space: string | null = null;
        if (warm) {
          const used = new Set(busy.map((b) => b.space));
          for (let n = 1; n <= spaces && !space; n++) if (!used.has(`${t.project}/${n}`)) space = `${t.project}/${n}`;
        }
        this.db
          .prepare("UPDATE tasks SET status='running', attempt=attempt+1, started_at=?, error=NULL, space=? WHERE id=?")
          .run(Date.now(), space, t.id);
        taken = t;
        break;
      }
      this.db.exec("COMMIT");
      return taken && this.task(taken.id);
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** A new task for the same run that redoes `from` on its branch tip, with the person's note. */
  sendBack(from: Task, note: string, base: string): number {
    const goal = `${from.goal}\n\nThe person sent this back with this note: ${note}`;
    const r = this.db
      .prepare("INSERT INTO tasks (run_id, goal, level, project, base, route, session, parent, origin) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(from.run_id, goal, from.level, from.project, base, from.route, from.session, from.id, from.origin ?? from.goal);
    return Number(r.lastInsertRowid);
  }

  /** Marks a result as being fixed by this process; "fixing" or "reviewing". Null clears it. */
  setMerging(id: number, phase: "fixing" | "reviewing" | null) {
    this.update(id, { merging: phase && `${phase}|${process.pid}|${procStart(process.pid)}` });
  }

  /** True while a task of this run could still start. */
  hasPending(runId: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM tasks WHERE run_id=? AND status='pending' AND kill_requested=0").get(runId);
  }

  projects(): Project[] {
    return (this.db.prepare("SELECT * FROM projects ORDER BY name").all() as unknown as (Omit<Project, "aliases"> & { aliases: string })[]).map((p) => ({ ...p, aliases: JSON.parse(p.aliases) }));
  }

  project(name: string): Project | undefined {
    return this.projects().find((p) => p.name === name);
  }

  /** Throws when a name or other name is taken: routing could not tell the two projects apart. */
  private checkNames(name: string, aliases: string[]) {
    const mine = [name, ...aliases].map((n) => n.toLowerCase());
    if (new Set(mine).size !== mine.length) throw new Error(`"${name}" and its other names must all differ`);
    for (const p of this.projects()) {
      if (p.name === name) continue;
      const clash = [p.name, ...p.aliases].find((n) => mine.includes(n.toLowerCase()));
      if (clash) throw new Error(`"${clash}" already names project ${p.name}`);
    }
  }

  addProject(p: Omit<Project, "provider">) {
    if (!/^[A-Za-z0-9][\w.-]*$/.test(p.name)) throw new Error(`"${p.name}" is not a usable project name: letters, digits, . _ - only`);
    if (!Number.isInteger(p.spaces) || p.spaces < 1) throw new Error(`spaces must be a whole number of 1 or more, got "${p.spaces}"`);
    if (this.project(p.name)) throw new Error(`project ${p.name} already exists`);
    this.checkNames(p.name, p.aliases);
    this.db.prepare("INSERT INTO projects (name, repo, aliases, spaces, provider) VALUES (?,?,?,?, 'local')").run(p.name, p.repo, JSON.stringify(p.aliases), p.spaces);
  }

  setProject(name: string, change: { spaces?: number; aliases?: string[] }) {
    const p = this.project(name);
    if (!p) throw new Error(`no project ${name}`);
    const spaces = change.spaces ?? p.spaces;
    const aliases = change.aliases ?? p.aliases;
    if (!Number.isInteger(spaces) || spaces < 1) throw new Error(`spaces must be a whole number of 1 or more, got "${spaces}"`);
    this.checkNames(name, aliases);
    this.db.prepare("UPDATE projects SET spaces=?, aliases=? WHERE name=?").run(spaces, JSON.stringify(aliases), name);
  }

  /** Refuses while the project has tasks that have not finished: they would lose their repo. */
  removeProject(name: string) {
    if (!this.project(name)) throw new Error(`no project ${name}`);
    const open = this.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE project=? AND status IN ('pending','running')").get(name) as { n: number };
    if (open.n) throw new Error(`project ${name} has ${open.n} unfinished task${open.n === 1 ? "" : "s"}`);
    this.db.prepare("DELETE FROM projects WHERE name=?").run(name);
  }

  update(id: number, fields: Partial<Task>) {
    const keys = Object.keys(fields);
    const sql = `UPDATE tasks SET ${keys.map((k) => `${k}=?`).join(",")} WHERE id=?`;
    this.db.prepare(sql).run(...(keys.map((k) => (fields as Record<string, never>)[k] ?? null) as never[]), id);
  }

  event(taskId: number | null, type: string, data?: unknown) {
    this.db
      .prepare("INSERT INTO events (task_id, ts, type, data) VALUES (?,?,?,?)")
      .run(taskId, Date.now(), type, data === undefined ? null : JSON.stringify(data));
  }


  close() {
    this.db.close();
  }
}

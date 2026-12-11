import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { procStart } from "./proc.ts";
import { parseGoalLine, type Level } from "./rigor.ts";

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
  /** What the person did with the result: null while it waits for them. */
  verdict: "merged" | "dropped" | null;
  decided_at: number | null;
  started_at: number | null;
  finished_at: number | null;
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
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, task_id INTEGER, ts INTEGER NOT NULL, type TEXT NOT NULL, data TEXT);
`;

export class Store {
  db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // WAL + busy timeout let `status` and `kill` run from other processes while a run writes.
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
    this.db.exec(SCHEMA);
    // Databases made before rigour levels lack these columns.
    const cols = (this.db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("level")) this.db.exec("ALTER TABLE tasks ADD COLUMN level TEXT NOT NULL DEFAULT 'default'");
    if (!cols.includes("facts")) this.db.exec("ALTER TABLE tasks ADD COLUMN facts TEXT");
    if (!cols.includes("verdict")) this.db.exec("ALTER TABLE tasks ADD COLUMN verdict TEXT; ALTER TABLE tasks ADD COLUMN decided_at INTEGER");
  }

  /** Each goal line may start `quick:`, `default:` or `careful:`; otherwise it takes `level`. */
  createRun(agent: string, concurrency: number, base: string, goals: string[], level: Level = "default"): number {
    const now = Date.now();
    const run = this.db
      .prepare("INSERT INTO runs (agent, concurrency, base, pid, pid_started, created_at) VALUES (?,?,?,?,?,?)")
      .run(agent, concurrency, base, process.pid, procStart(process.pid), now);
    const runId = Number(run.lastInsertRowid);
    const ins = this.db.prepare("INSERT INTO tasks (run_id, goal, level) VALUES (?,?,?)");
    for (const line of goals) {
      const g = parseGoalLine(line, level);
      ins.run(runId, g.goal, g.level);
    }
    return runId;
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

  tasks(runId: number): Task[] {
    return this.db.prepare("SELECT * FROM tasks WHERE run_id=? ORDER BY id").all(runId) as unknown as Task[];
  }

  task(id: number): Task | undefined {
    return this.db.prepare("SELECT * FROM tasks WHERE id=?").get(id) as unknown as Task | undefined;
  }

  /** Atomically takes the next pending task; BEGIN IMMEDIATE keeps two claimers from taking the same row. */
  claim(runId: number): Task | undefined {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const t = this.db
        .prepare("SELECT * FROM tasks WHERE run_id=? AND status='pending' AND kill_requested=0 ORDER BY id LIMIT 1")
        .get(runId) as unknown as Task | undefined;
      if (t) {
        this.db
          .prepare("UPDATE tasks SET status='running', attempt=attempt+1, started_at=?, error=NULL WHERE id=?")
          .run(Date.now(), t.id);
      }
      this.db.exec("COMMIT");
      return t && this.task(t.id);
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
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

import { parseArgs } from "node:util";
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { resolve, join, basename } from "node:path";
import { realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Store, musterHome, type Task } from "./db.ts";
import { AGENTS } from "./agents.ts";
import { LocalProvider, currentCommit } from "./space.ts";
import { isLevel, type Level } from "./rigor.ts";
import type { Facts } from "./checks.ts";
import { killTask, recover, runFleet, type ProjectMap } from "./fleet.ts";
import { approve, approveReady, drop, inbox, sendBack } from "./inbox.ts";
import { conflictFixer } from "./conflict.ts";
import { routeLines } from "./route.ts";
import { loadSettings, startServe } from "./serve.ts";
import { standinGithub } from "./spaces.ts";

const USAGE = `usage:
  muster run <goals.txt> [--agent claude|codex|gemini|fake] [--concurrency N] [--rigor quick|default|careful] [--repo DIR]
  muster ask "<request>" [--agent ...] [--concurrency N] [--rigor ...] [--repo DIR]
  muster assign <task-id> <project>
  muster project add <dir> [--name NAME] [--spaces N] [--aka a,b]
  muster project list
  muster project set <name> [--spaces N] [--aka a,b]
  muster project remove <name>
  muster status
  muster kill <task-id>
  muster resume [--repo DIR]
  muster inbox [task-id] [--repo DIR]
  muster approve <task-id> [--repo DIR]
  muster approve-ready [--repo DIR]
  muster send-back <task-id> "<note>" [--repo DIR]
  muster drop <task-id> [--repo DIR]
  muster serve [--port N] [--repo DIR]`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: "string", default: "claude" },
    concurrency: { type: "string", default: "8" },
    rigor: { type: "string", default: "default" },
    repo: { type: "string", default: "." },
    name: { type: "string" },
    spaces: { type: "string" },
    aka: { type: "string" },
    port: { type: "string" },
  },
});
const [cmd, arg, arg2] = positionals;
const repo = resolve(values.repo!);
const store = new Store(join(musterHome(), "muster.db"));

const wholeNumber = (v: string, what: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${what} must be a whole number of 1 or more, got "${v}"`);
  return n;
};
const names = (v: string) => v.split(",").map((a) => a.trim()).filter(Boolean);
const inside = (dir: string, top: string) => { const d = realpathSync(dir), t = realpathSync(top); return d === t || d.startsWith(t + "/"); };
const sameDir = (a: string, b: string) => realpathSync(a) === realpathSync(b);

/** The project a run in `repo` belongs to: the registered one for that folder, else a one-off named for the folder. */
function projectFor(repo: string, concurrency: number): { name: string; spaces: number; warm: boolean } {
  const reg = store.projects().find((p) => sameDir(p.repo, repo));
  if (reg) return { name: reg.name, spaces: reg.spaces, warm: true };
  const base = basename(repo);
  return { name: store.project(base) ? `${base}-oneoff` : base, spaces: concurrency, warm: false };
}

/** Every project a run can name: the registered ones, and this folder as a one-off. */
function projectMap(runId: number): ProjectMap {
  const map: ProjectMap = {};
  for (const p of store.projects()) map[p.name] = { repo: p.repo, spaces: p.spaces, warm: true };
  const run = store.run(runId);
  for (const t of store.tasks(runId)) if (t.project && !map[t.project] && t.project === projectFor(repo, run.concurrency).name) map[t.project] = { repo, spaces: run.concurrency, warm: false };
  return map;
}

const repoFor = (t: Task) => store.project(t.project ?? "")?.repo ?? repo;

function ignoreMusterDir(repo: string) {
  const f = join(repo, ".git", "info", "exclude");
  if (existsSync(f) && !readFileSync(f, "utf8").includes(".muster")) appendFileSync(f, "\n.muster\n");
}

const fmtCost = (c: number | null) => (c === null ? "unknown" : `$${c.toFixed(4)}`);

const pct = (r: number) => `${Math.round(r * 100)}%`;

/** One line of what Muster itself measured. */
function factsLine(f: Facts): string {
  const g = f.gate.state === "no gate" ? "gate: no gate" : `gate: ${f.gate.state}`;
  const n = f.tests;
  const h = f.heldOut;
  const held = h.state === "not run" ? `held-out: not run (${h.reason})` : `held-out: ${h.state} ${pct(h.rate!)} of ${pct(h.bar!)} bar, ${h.rounds} round${h.rounds === 1 ? "" : "s"}`;
  const r = f.report;
  const rep = r.state === "ok" ? "report: ok" : r.state === "no report" ? "report: no report" : `report: missing ${r.missing!.join(", ")}`;
  const v = f.review;
  const rev = v ? ` | review: ${v.state}${v.fixes ? `, ${v.fixes} fix${v.fixes === 1 ? "" : "es"}` : ""}${v.reason ? ` (${v.reason})` : ""}${v.askYou.length ? ` | for you: ${v.askYou.join("; ")}` : ""}` : "";
  return `${g} | tests +${n.added.length} ~${n.edited.length} -${n.deleted.length} | ${held} | ${rep}${r.title ? ` | ${r.title}` : ""}${rev}`;
}

function status(runId: number) {
  const tasks = store.tasks(runId);
  const run = store.run(runId);
  console.log(`run ${runId}  agent=${run.agent}  base=${run.base.slice(0, 8)}`);
  console.log("id    project      level    status    cost       tokens(in/out)  branch / error");
  for (const t of tasks) {
    const tok = t.input_tokens === null ? "-" : `${t.input_tokens}/${t.output_tokens}`;
    console.log(
      `${String(t.id).padEnd(5)} ${(t.project ?? "?").padEnd(12)} ${t.level.padEnd(8)} ${t.status.padEnd(9)} ${fmtCost(t.cost_usd).padEnd(10)} ${tok.padEnd(15)} ${t.branch ?? t.error ?? ""}`,
    );
    if (t.route) {
      const r = JSON.parse(t.route) as { how: string; why: string };
      console.log(`      project: ${r.how}: ${r.why}`);
      if (r.how === "unsure") console.log(`      choose with: muster assign ${t.id} <project>`);
    }
    if (t.facts) console.log(`      ${factsLine(JSON.parse(t.facts))}`);
  }
  // A task still waiting for a project holds no space anywhere.
  for (const name of [...new Set(tasks.filter((t) => t.project !== null || !t.route).map((t) => t.project))]) {
    const m = name === null ? { spaces: run.concurrency } : (store.project(name) ?? { spaces: run.concurrency });
    console.log(`${name ?? "-"}: ${store.busy(name, runId).length} of ${m.spaces} spaces busy`);
  }
  const counts: Record<string, number> = {};
  for (const t of tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
  const known = tasks.filter((t: Task) => t.cost_usd !== null);
  const total = known.reduce((s, t) => s + t.cost_usd!, 0);
  console.log(
    `${tasks.length} tasks: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}; cost $${total.toFixed(4)}` +
      (known.length < tasks.length ? ` (${tasks.length - known.length} unknown)` : ""),
  );
}

async function drive(runId: number) {
  const provider = new LocalProvider(repo);
  await runFleet({ store, runId, provider, repo, projects: projectMap(runId), caps: () => loadSettings().caps });
  status(runId);
  const failed = store.tasks(runId).some((t) => t.status === "failed");
  process.exitCode = failed ? 1 : 0;
}

if (cmd === "project") {
  if (arg === "add" && arg2) {
    const dir = resolve(arg2);
    let top: string;
    try {
      top = realpathSync(execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
    } catch {
      throw new Error(`${dir} is not inside a git repo with a commit`);
    }
    execFileSync("git", ["-C", top, "rev-parse", "HEAD"], { stdio: "ignore" });
    const dup = store.projects().find((p) => sameDir(p.repo, top));
    if (dup) throw new Error(`${top} is already project ${dup.name}`);
    const spaces = values.spaces === undefined ? 2 : wholeNumber(values.spaces, "--spaces");
    store.addProject({ name: values.name ?? basename(top), repo: top, aliases: names(values.aka ?? ""), spaces });
    ignoreMusterDir(top);
    console.log(`Added ${values.name ?? basename(top)} with ${spaces} spaces.`);
  } else if (arg === "list") {
    const ps = store.projects();
    if (!ps.length) console.log("No projects yet. Add one with: muster project add <dir>");
    for (const p of ps) console.log(`${p.name.padEnd(14)} ${String(p.spaces).padStart(2)} spaces  also: ${p.aliases.join(", ") || "-"}  ${p.repo}`);
  } else if (arg === "set" && arg2) {
    if (values.spaces === undefined && values.aka === undefined) throw new Error("project set needs --spaces N or --aka a,b");
    store.setProject(arg2, { spaces: values.spaces === undefined ? undefined : wholeNumber(values.spaces, "--spaces"), aliases: values.aka === undefined ? undefined : names(values.aka) });
    console.log(`Updated ${arg2}.`);
  } else if (arg === "remove" && arg2) {
    store.removeProject(arg2);
    console.log(`Removed ${arg2}. Its folder is untouched.`);
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} else if ((cmd === "run" && arg) || (cmd === "ask" && arg)) {
  if (!AGENTS[values.agent!]) throw new Error(`unknown agent: ${values.agent}`);
  const goals = cmd === "ask" ? [arg.trim()] : readFileSync(arg, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!goals.length || !goals[0]) throw new Error(`${arg} holds no goals`);
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error(`--concurrency must be a whole number of 1 or more, got "${values.concurrency}"`);
  if (!isLevel(values.rigor!)) throw new Error(`--rigor must be quick, default or careful, got "${values.rigor}"`);
  const inRepo = await currentCommit(repo).catch(() => null);
  const registered = store.projects().find((p) => inside(repo, p.repo));
  if (inRepo !== null && !registered) ignoreMusterDir(repo);
  const oneOff = inRepo !== null && !registered ? { name: projectFor(repo, concurrency).name, base: inRepo } : undefined;
  const tasks = await routeLines(goals, values.rigor as Level, {
    cwd: realpathSync(repo), projects: store.projects(), agent: AGENTS[values.agent!], oneOff,
    headOf: (name) => currentCommit(store.project(name)!.repo),
  });
  const runId = store.createRoutedRun(values.agent!, concurrency, inRepo ?? "", tasks);
  await drive(runId);
} else if (cmd === "assign" && arg && arg2) {
  const p = store.project(arg2);
  if (!p) throw new Error(`no project ${arg2}`);
  store.assign(Number(arg), p, await currentCommit(p.repo));
  console.log(`Task ${arg} goes to ${p.name}. Start it with: muster resume`);
} else if (cmd === "status") {
  const id = store.latestRunId();
  if (id === null) console.log("no runs yet");
  else status(id);
} else if (cmd === "kill" && arg) {
  console.log(killTask(store, Number(arg)));
} else if (cmd === "resume") {
  const id = store.latestRunId();
  if (id === null) throw new Error("no runs to resume");
  await recover(store, id, repo, projectMap(id));
  await drive(id);
} else if (cmd === "inbox") {
  const id = store.latestRunId();
  const box = id === null ? null : inbox(store, id);
  const all = box ? [...box.flagged, ...box.ready] : [];
  if (arg) console.log(all.find((i) => i.id === Number(arg))?.body ?? `task ${arg} is not in the inbox`);
  else if (!box || !all.length) console.log("Nothing needs you. Start a mission?");
  else {
    console.log(`${box.flagged.length} need${box.flagged.length === 1 ? "s" : ""} you. Merged today: ${box.mergedToday}`);
    for (const i of box.flagged) console.log(`  ${String(i.id).padEnd(4)} ${i.title}\n       ${i.flag}`);
    if (box.ready.length) console.log(`Ready pile: ${box.ready.length} with proof and no flag. Approve with: muster approve-ready`);
  }
} else if (cmd === "approve" && arg) {
  const r = await approve(store, repoFor, Number(arg), conflictFixer(store));
  console.log(r.ok ? "Merged." : r.error);
  process.exitCode = r.ok ? 0 : 1;
} else if (cmd === "approve-ready") {
  const id = store.latestRunId();
  const rs = id === null ? [] : await approveReady(store, repoFor, id, conflictFixer(store));
  const bad = rs.filter((r) => !r.ok);
  console.log(`Merged ${rs.length - bad.length}.${bad.map((r) => `\n${(r as { error: string }).error}`).join("")}`);
  process.exitCode = bad.length ? 1 : 0;
} else if (cmd === "send-back" && arg) {
  const r = await sendBack(store, repoFor, Number(arg), arg2 ?? "");
  console.log(r.ok ? `Sent back as task ${r.newId}. Running it now.` : r.error);
  process.exitCode = r.ok ? 0 : 1;
  if (r.ok) await drive(store.task(Number(arg))!.run_id);
} else if (cmd === "drop" && arg) {
  const r = await drop(store, repoFor, Number(arg));
  console.log(r.ok ? "Dropped." : r.error);
  process.exitCode = r.ok ? 0 : 1;
} else if (cmd === "serve") {
  const port = values.port === undefined ? 0 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port must be a number from 0 to 65535, got "${values.port}"`);
  // A launch check says so, and may then run on nothing but the stand-in: without it the service refuses to start rather than reach for the real tool.
  if (process.env.MUSTER_SMOKE && !process.env.MUSTER_GITHUB_STANDIN) throw new Error("A launch check needs the GitHub stand-in.");
  const s = await startServe({ store, repo, port, agent: values.agent, github: process.env.MUSTER_GITHUB_STANDIN ? standinGithub : undefined });
  console.log(`Muster is on ${s.url}`);
  // The service outlives any window: it stops only when told to.
  const stop = async () => {
    await s.close();
    store.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await new Promise(() => {});
} else {
  console.error(USAGE);
  process.exitCode = 2;
}
store.close();

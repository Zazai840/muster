import { parseArgs } from "node:util";
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { Store, type Task } from "./db.ts";
import { AGENTS } from "./agents.ts";
import { LocalProvider, currentCommit } from "./space.ts";
import { isLevel, type Level } from "./rigor.ts";
import type { Facts } from "./checks.ts";
import { killTask, recover, runFleet } from "./fleet.ts";
import { approve, approveReady, drop, inbox } from "./inbox.ts";

const USAGE = `usage:
  muster run <goals.txt> [--agent claude|codex|gemini|fake] [--concurrency N] [--rigor quick|default|careful] [--repo DIR]
  muster status [--repo DIR]
  muster kill <task-id> [--repo DIR]
  muster resume [--repo DIR]
  muster inbox [task-id] [--repo DIR]
  muster approve <task-id> [--repo DIR]
  muster approve-ready [--repo DIR]
  muster drop <task-id> [--repo DIR]`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: "string", default: "claude" },
    concurrency: { type: "string", default: "8" },
    rigor: { type: "string", default: "default" },
    repo: { type: "string", default: "." },
  },
});
const [cmd, arg] = positionals;
const repo = resolve(values.repo!);
const store = new Store(join(repo, ".muster", "muster.db"));

function ignoreMusterDir() {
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
  console.log("id    level    status    cost       tokens(in/out)  branch / error");
  for (const t of tasks) {
    const tok = t.input_tokens === null ? "-" : `${t.input_tokens}/${t.output_tokens}`;
    console.log(
      `${String(t.id).padEnd(5)} ${t.level.padEnd(8)} ${t.status.padEnd(9)} ${fmtCost(t.cost_usd).padEnd(10)} ${tok.padEnd(15)} ${t.branch ?? t.error ?? ""}`,
    );
    if (t.facts) console.log(`      ${factsLine(JSON.parse(t.facts))}`);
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
  await runFleet({ store, runId, provider, repo });
  status(runId);
  const failed = store.tasks(runId).some((t) => t.status === "failed");
  process.exitCode = failed ? 1 : 0;
}

if (cmd === "run" && arg) {
  if (!AGENTS[values.agent!]) throw new Error(`unknown agent: ${values.agent}`);
  const goals = readFileSync(arg, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!goals.length) throw new Error(`${arg} holds no goals`);
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error(`--concurrency must be a whole number of 1 or more, got "${values.concurrency}"`);
  if (!isLevel(values.rigor!)) throw new Error(`--rigor must be quick, default or careful, got "${values.rigor}"`);
  ignoreMusterDir();
  const runId = store.createRun(values.agent!, concurrency, await currentCommit(repo), goals, values.rigor as Level);
  await drive(runId);
} else if (cmd === "status") {
  const id = store.latestRunId();
  if (id === null) console.log("no runs yet");
  else status(id);
} else if (cmd === "kill" && arg) {
  console.log(killTask(store, Number(arg)));
} else if (cmd === "resume") {
  const id = store.latestRunId();
  if (id === null) throw new Error("no runs to resume");
  await recover(store, id, repo);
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
  const r = await approve(store, repo, Number(arg));
  console.log(r.ok ? "Merged." : r.error);
  process.exitCode = r.ok ? 0 : 1;
} else if (cmd === "approve-ready") {
  const id = store.latestRunId();
  const rs = id === null ? [] : await approveReady(store, repo, id);
  const bad = rs.filter((r) => !r.ok);
  console.log(`Merged ${rs.length - bad.length}.${bad.map((r) => `\n${(r as { error: string }).error}`).join("")}`);
  process.exitCode = bad.length ? 1 : 0;
} else if (cmd === "drop" && arg) {
  const r = await drop(store, repo, Number(arg));
  console.log(r.ok ? "Dropped." : r.error);
  process.exitCode = r.ok ? 0 : 1;
} else {
  console.error(USAGE);
  process.exitCode = 2;
}
store.close();

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Store } from "./db.ts";
import { LocalProvider, currentCommit, removeWorktree } from "./space.ts";

const sh = promisify(execFile);

export interface Repo {
  name: string;
  fullName: string;
  description: string;
  private: boolean;
}

/** Where the person's repos come from. The window never sees a token: it asks the service, which asks this. */
export interface GitHub {
  /** The signed-in login, or null when signed out. Throws when GitHub cannot be reached, so a patchy network is never read as an expired sign-in. */
  user(): Promise<string | null>;
  /** Starts the browser sign-in; resolves with the one-time code to enter. */
  signIn(): Promise<{ code: string; url: string }>;
  repos(): Promise<Repo[]>;
  clone(fullName: string, dest: string): Promise<void>;
}

/** Stand-in for launch checks: signed in as "smoke", offers no repositories, runs no program, so no real sign-in is read on any platform. */
export const standinGithub: GitHub = {
  async user() { return "smoke"; },
  async signIn() { throw new Error("The launch check has no GitHub sign-in."); },
  async repos() { return []; },
  async clone() { throw new Error("The launch check clones nothing."); },
};

/** gh answers "not logged in" and "token rejected" in words, and exits 1 for a network failure too. */
export function isSignedOut(stderr: string): boolean {
  return /gh auth login|HTTP 401|Bad credentials|not logged in|authentication token/i.test(stderr);
}

export function oneTimeCode(output: string): string | null {
  return /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(output)?.[1] ?? null;
}

let signing: ReturnType<typeof spawn> | null = null;

export const ghCli: GitHub = {
  async user() {
    try {
      return (await sh("gh", ["api", "user", "--jq", ".login"], { timeout: 15000 })).stdout.trim() || null;
    } catch (e) {
      const err = e as { stderr?: string; code?: string };
      if (err.code === "ENOENT" || isSignedOut(err.stderr ?? "")) return null;
      throw e;
    }
  },
  signIn() {
    signing?.kill();
    const p = spawn("gh", ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"], { stdio: ["pipe", "ignore", "pipe"] });
    signing = p;
    setTimeout(() => p.kill(), 15 * 60_000).unref();
    return new Promise((ok, fail) => {
      let out = "";
      p.on("error", () => fail(new Error("The GitHub command line tool (gh) is not installed. Install it from cli.github.com, then sign in again.")));
      p.on("close", () => fail(new Error("GitHub sign-in stopped before it gave a code. Try Sign in again.")));
      p.stderr!.on("data", (d) => {
        out += d;
        const code = oneTimeCode(out);
        if (code) {
          p.stdin!.write("\n");
          ok({ code, url: "https://github.com/login/device" });
        }
      });
    });
  },
  async repos() {
    const { stdout } = await sh("gh", ["repo", "list", "--limit", "200", "--no-archived", "--json", "name,nameWithOwner,description,isPrivate"], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    return (JSON.parse(stdout) as { name: string; nameWithOwner: string; description: string | null; isPrivate: boolean }[]).map((r) => ({ name: r.name, fullName: r.nameWithOwner, description: r.description ?? "", private: r.isPrivate }));
  },
  async clone(fullName, dest) {
    await sh("gh", ["repo", "clone", fullName, dest], { timeout: 10 * 60_000 });
  },
};

export interface Step {
  label: string;
  /** Rough milliseconds, used only for the time left until real timings arrive. */
  estMs: number;
  run(): Promise<void>;
}

export interface StepView {
  label: string;
  state: "waiting" | "running" | "done" | "failed";
  error?: string;
}

export interface SetupView {
  steps: StepView[];
  /** When the setup should end, from the steps done so far; null once it has ended. */
  eta: number | null;
}

interface Setup {
  steps: Step[];
  view: StepView[];
  took: number[];
  eta: number | null;
}

/** Remaining steps' estimates, scaled by how long the finished ones took against their estimates. */
export function timeLeft(est: number[], took: number[]): number {
  const done = took.length;
  const spent = took.reduce((a, b) => a + b, 0);
  const planned = est.slice(0, done).reduce((a, b) => a + b, 0);
  const pace = done && planned ? spent / planned : 1;
  return est.slice(done).reduce((a, b) => a + b, 0) * pace;
}

/** What a space of the local kind takes to set up: fetch the repo once, then one worktree per space. A Docker kind lists its own steps (pull the image, start each container) in the same shape. */
export function localSteps(store: Store, git: GitHub, home: string, name: string, repoFullName: string | null): Step[] {
  const p = store.project(name)!;
  const provider = new LocalProvider(p.repo);
  const steps: Step[] = [];
  if (repoFullName) {
    steps.push({
      label: `Fetch ${name}`,
      estMs: 20_000,
      async run() {
        if (!existsSync(join(p.repo, ".git"))) {
          rmSync(p.repo, { recursive: true, force: true });
          mkdirSync(join(home, "projects"), { recursive: true });
          await git.clone(repoFullName, p.repo);
        }
        const f = join(p.repo, ".git", "info", "exclude");
        if (existsSync(f) && !readFileSync(f, "utf8").includes(".muster")) appendFileSync(f, "\n.muster\n");
      },
    });
  }
  for (let n = 1; n <= p.spaces; n++) {
    steps.push({
      label: `Start space ${name}/${n}`,
      estMs: 8_000,
      async run() {
        if (!existsSync(join(p.repo, ".muster", "spaces", name, String(n), ".git"))) await provider.create(0, await currentCommit(p.repo), "", `${name}/${n}`);
      },
    });
  }
  return steps;
}

export class Setups {
  private all = new Map<string, Setup>();
  /** Called whenever a step starts or ends, so the window hears at once. */
  onChange: () => void = () => {};

  start(name: string, steps: Step[]): Promise<void> {
    const s: Setup = { steps, view: steps.map((x) => ({ label: x.label, state: "waiting" })), took: [], eta: null };
    this.all.set(name, s);
    return this.run(s);
  }

  private async run(s: Setup) {
    const est = s.steps.map((x) => x.estMs);
    for (let i = 0; i < s.steps.length; i++) {
      s.view[i].state = "running";
      s.eta = Date.now() + timeLeft(est, s.took);
      this.onChange();
      const t0 = Date.now();
      try {
        await s.steps[i].run();
      } catch (e) {
        s.view[i] = { label: s.steps[i].label, state: "failed", error: (e as Error).message.split("\n")[0] };
        s.eta = null;
        this.onChange();
        return;
      }
      s.took.push(Date.now() - t0);
      s.view[i].state = "done";
    }
    s.eta = null;
    this.onChange();
  }

  get(name: string): SetupView | null {
    const s = this.all.get(name);
    return s ? { steps: s.view.map((v) => ({ ...v })), eta: s.eta } : null;
  }

  running(name: string): boolean {
    return !!this.all.get(name)?.view.some((v) => v.state === "running");
  }

  clear(name: string) {
    this.all.delete(name);
  }
}

export type SlotState = "ready" | "in use" | "starting" | "missing";

export interface Slot {
  n: number;
  state: SlotState;
  /** The job holding it, while in use. */
  job?: string;
}

export function slots(store: Store, setups: Setups, name: string, runId: number | null): Slot[] {
  const p = store.project(name)!;
  const busy = new Map(store.busy(name, runId ?? 0).map((t) => [t.space, t.goal]));
  const view = setups.get(name);
  return Array.from({ length: p.spaces }, (_, i) => {
    const n = i + 1;
    const job = busy.get(`${name}/${n}`);
    if (job !== undefined) return { n, state: "in use" as const, job };
    if (existsSync(join(p.repo, ".muster", "spaces", name, String(n), ".git"))) return { n, state: "ready" as const };
    return { n, state: view?.steps.some((x) => x.state === "running" || x.state === "waiting") ? ("starting" as const) : ("missing" as const) };
  });
}

/** Closes the highest-numbered space: spaces are `name/1..N` and claiming walks that range, so a gap in the middle would never be used. */
export async function closeSpace(store: Store, setups: Setups, name: string, runId: number | null): Promise<void> {
  const p = store.project(name);
  if (!p) throw new Error(`There is no project ${name}. Refresh the list.`);
  if (p.spaces < 2) throw new Error("A project keeps at least one space. Remove the project to close its last space.");
  if (setups.running(name)) throw new Error(`${name} is still starting its spaces. Close one when they are ready.`);
  const last = slots(store, setups, name, runId).at(-1)!;
  if (last.state === "in use") throw new Error(`Space ${name}/${last.n} is running a job. Stop that job first, then close the space.`);
  await removeWorktree(p.repo, join(p.repo, ".muster", "spaces", name, String(last.n)));
  store.setProject(name, { spaces: p.spaces - 1 });
}

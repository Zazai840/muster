import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { existsSync, mkdirSync, rmSync } from "node:fs";

const sh = promisify(execFile);

/** What an agent gets: a directory holding a copy of the repo at the run's base commit. */
export interface Space {
  path: string;
  /** True when the agent cannot reach the engineer's machine; gates permissive agent modes. */
  isolated: boolean;
  /** Files changed against `base`, staged first so new files count. Renames show as a delete plus an add. */
  changes(base: string): Promise<{ status: "A" | "M" | "D"; path: string }[]>;
  /** The commit the space is on. */
  head(): Promise<string>;
  /** What changed from `from` to the space's commit, as a unified diff. */
  diff(from: string): Promise<string>;
  /** Commits whatever the agent changed on `branch`. Returns false when nothing changed. */
  commit(branch: string, message: string): Promise<boolean>;
  destroy(): Promise<void>;
}

export interface SpaceProvider {
  /**
   * `label` lets one task hold more than one space (the held-out tester gets its own).
   * `keptReady` names a project's numbered space such as `web/2`: it stays set up between tasks and
   * is reset to `base` instead of being made fresh, so ignored files such as installs survive.
   */
  create(taskId: number, base: string, label?: string, keptReady?: string): Promise<Space>;
}

export const git = (cwd: string, ...args: string[]) =>
  sh("git", ["-c", "user.name=muster", "-c", "user.email=muster@localhost", ...args], { cwd });

/** git worktrees inside `<repo>/.muster/spaces`; a project's numbered spaces sit in `<project>/<n>` there. Not isolated: the agent runs as the engineer. */
export class LocalProvider implements SpaceProvider {
  private lock: Promise<unknown> = Promise.resolve();

  private repo: string;
  constructor(repo: string) {
    this.repo = repo;
  }

  // git takes locks on shared worktree metadata; serialising add/remove avoids "unable to lock" races at 20+ agents.
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lock.then(fn, fn);
    this.lock = next.catch(() => {});
    return next;
  }

  async create(taskId: number, base: string, label = "", keptReady?: string): Promise<Space> {
    const path = keptReady ? join(this.repo, ".muster", "spaces", ...keptReady.split("/")) : join(this.repo, ".muster", "spaces", `t${taskId}${label}`);
    mkdirSync(dirname(path), { recursive: true });
    await this.serial(async () => {
      if (keptReady && existsSync(join(path, ".git"))) {
        // -f drops what the last task left in tracked files; clean -fd leaves ignored files alone.
        await git(path, "checkout", "-f", "--detach", base);
        await git(path, "clean", "-fd");
        return;
      }
      await removeWorktree(this.repo, path);
      await git(this.repo, "worktree", "add", "--detach", path, base);
    });
    const repo = this.repo;
    const provider = this;
    return {
      path,
      isolated: false,
      async changes(base) {
        await git(path, "add", "-A");
        const { stdout } = await git(path, "-c", "core.quotePath=false", "diff", "--cached", "--name-status", "--no-renames", base);
        return stdout.split("\n").filter(Boolean).map((l) => ({ status: l[0] as "A" | "M" | "D", path: l.slice(2) }));
      },
      head: async () => (await git(path, "rev-parse", "HEAD")).stdout.trim(),
      diff: async (from) => (await sh("git", ["-C", path, "diff", from, "HEAD"], { maxBuffer: 64 * 1024 * 1024 })).stdout,
      async commit(branch, message) {
        await git(path, "add", "-A");
        const { stdout } = await git(path, "status", "--porcelain");
        if (!stdout.trim()) return false;
        await git(path, "commit", "-m", message);
        await git(path, "branch", "-f", branch, "HEAD");
        return true;
      },
      destroy: () => (keptReady ? Promise.resolve() : provider.serial(() => removeWorktree(repo, path))),
    };
  }
}

const shared = new Map<string, LocalProvider>();
/** One provider per repo for the whole process: its lock is what keeps concurrent worktree add and prune calls from colliding. */
export const sharedProvider = (repo: string): LocalProvider => shared.get(repo) ?? shared.set(repo, new LocalProvider(repo)).get(repo)!;

export async function removeWorktree(repo: string, path: string) {
  rmSync(path, { recursive: true, force: true });
  await git(repo, "worktree", "prune");
}

export async function deleteBranch(repo: string, branch: string) {
  await git(repo, "branch", "-D", branch).catch(() => {});
}

export async function currentCommit(repo: string): Promise<string> {
  return (await git(repo, "rev-parse", "HEAD")).stdout.trim();
}

/** A file's text at a commit, or null when it does not exist there. */
export async function fileAtCommit(repo: string, commit: string, file: string): Promise<string | null> {
  return git(repo, "show", `${commit}:${file}`).then((r) => r.stdout, () => null);
}

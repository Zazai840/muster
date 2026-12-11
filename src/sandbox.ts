import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { mkdirSync, rmSync } from "node:fs";

const sh = promisify(execFile);

/** What an agent gets: a directory holding a copy of the repo at the run's base commit. */
export interface Sandbox {
  path: string;
  /** True when the agent cannot reach the engineer's machine; gates permissive agent modes. */
  isolated: boolean;
  /** Commits whatever the agent changed on `branch`. Returns false when nothing changed. */
  commit(branch: string, message: string): Promise<boolean>;
  destroy(): Promise<void>;
}

export interface SandboxProvider {
  name: string;
  create(taskId: number, base: string): Promise<Sandbox>;
}

const git = (cwd: string, ...args: string[]) =>
  sh("git", ["-c", "user.name=muster", "-c", "user.email=muster@localhost", ...args], { cwd });

/** git worktrees inside `<repo>/.muster/sandboxes`. Not isolated: the agent runs as the engineer. */
export class LocalProvider implements SandboxProvider {
  name = "local";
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

  async create(taskId: number, base: string): Promise<Sandbox> {
    const path = join(this.repo, ".muster", "sandboxes", `t${taskId}`);
    mkdirSync(join(this.repo, ".muster", "sandboxes"), { recursive: true });
    await this.serial(async () => {
      await removeWorktree(this.repo, path);
      await git(this.repo, "worktree", "add", "--detach", path, base);
    });
    const repo = this.repo;
    const provider = this;
    return {
      path,
      isolated: false,
      async commit(branch, message) {
        await git(path, "add", "-A");
        const { stdout } = await git(path, "status", "--porcelain");
        if (!stdout.trim()) return false;
        await git(path, "commit", "-m", message);
        await git(path, "branch", "-f", branch, "HEAD");
        return true;
      },
      destroy: () => provider.serial(() => removeWorktree(repo, path)),
    };
  }
}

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

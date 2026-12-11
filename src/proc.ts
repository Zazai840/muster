import { execFileSync } from "node:child_process";

/**
 * A process's start time as `ps` prints it, or null when no such process exists.
 * Stored beside every saved pid: a pid alone can name a different process after a reboot or wraparound.
 */
export function procStart(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim() || null;
  } catch (e) {
    // Without `ps` every process would look dead; fail closed rather than let resume kill a live run's agents.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new Error("`ps` is required to verify saved process ids but was not found");
    return null;
  }
}

/** True only when `pid` is still the process that was saved with start time `started`. */
export function sameProcess(pid: number | null, started: string | null): boolean {
  return !!pid && !!started && procStart(pid) === started;
}

/**
 * SIGKILLs the process group led by `pid`. A live leader with a different start time is a reused
 * pid and is left alone; a dead leader is fine to signal, since its group id cannot be reused while members live.
 */
export function killGroup(pid: number, started?: string | null) {
  if (started !== undefined) {
    const now = procStart(pid);
    if (now !== null && now !== started) return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

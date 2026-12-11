import { git } from "./space.ts";

/** `n` is the line's number in the new file, or in the old file for a removed line. */
export interface DiffLine { t: " " | "+" | "-"; n: number; s: string }
export interface DiffFile { path: string; add: number; del: number; binary: boolean; hunks: DiffLine[][] }
export interface Diff { files: DiffFile[]; truncated: boolean }

/** Lines past this are cut so one huge result cannot freeze the window. */
export const MAX_LINES = 4000;

/** Parses `git diff` output; a line is content only when it starts with a space, + or -, which no header does inside a hunk. */
export function parseDiff(text: string, max = MAX_LINES): Diff {
  const files: DiffFile[] = [];
  let f: DiffFile | null = null;
  let hunk: DiffLine[] | null = null;
  let o = 0, n = 0, total = 0, truncated = false;
  for (const line of text.split("\n")) {
    const head = /^diff --git a\/.+ b\/(.+)$/.exec(line);
    if (head) {
      f = { path: head[1], add: 0, del: 0, binary: false, hunks: [] };
      files.push(f);
      hunk = null;
    } else if (!f) continue;
    else if (line.startsWith("Binary files ")) f.binary = true;
    else if (line.startsWith("@@")) {
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (!h) continue;
      [o, n] = [Number(h[1]), Number(h[2])];
      hunk = [];
      f.hunks.push(hunk);
    } else if (hunk && /^[ +-]/.test(line)) {
      if (total >= max) { truncated = true; continue; }
      total++;
      const t = line[0] as DiffLine["t"];
      if (t === "+") f.add++;
      else if (t === "-") f.del++;
      hunk.push({ t, n: t === "-" ? o : n, s: line.slice(1) });
      if (t !== "+") o++;
      if (t !== "-") n++;
    }
  }
  return { files, truncated };
}

/** What a result's branch changes against the project's current branch, for reading only. */
export async function diffOf(repo: string, branch: string): Promise<Diff> {
  const r = await git(repo, "-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--no-renames", "-U5", `HEAD...${branch}`);
  return parseDiff(r.stdout);
}

# Muster

Runs one coding agent per task, each in its own sandbox, and tracks the whole fleet in SQLite.

```
muster run goals.txt --agent claude --concurrency 8   # one goal per line; # starts a comment
muster status                                         # state, branch, cost and tokens per task
muster kill <task-id>                                 # stop one agent (its whole process group)
muster resume                                         # after a crash: recover and finish the run
```

Run it from inside a git repo with at least one commit (or pass `--repo DIR`). Each task gets a
branch `muster/r<run>-t<task>` holding one commit. State lives in `.muster/muster.db`.

Needs Node 24 or newer (uses `node:sqlite` and type stripping; no build step) and `ps` (checks that a saved process id is still the same process).

## Agents

| `--agent` | Driven through | Cost reported |
|---|---|---|
| `claude` | Claude Agent SDK | USD and tokens |
| `codex` | `codex exec --json` | tokens only |
| `gemini` | `gemini -p --output-format json` | tokens only |
| `fake` | built in, for tests | fixed |

Cost shows `unknown`, never `$0`, when an agent reports no price. Override CLI paths with
`MUSTER_CODEX_BIN` and `MUSTER_GEMINI_BIN`.

## Sandboxes

`SandboxProvider` (`src/sandbox.ts`) is the seam. Only the local provider exists: git worktrees under
`.muster/sandboxes`. It is **not isolated**; the agent runs as you, so Claude runs in `acceptEdits`
and Gemini in `auto_edit` mode there, and they are only given full permissions on an isolated
provider. Codex always runs with `--full-auto` (its own workspace sandbox is its only limit) and
takes the goal after `--`. A cloud provider is not built yet; development stays free on the local one.

## Crash recovery

A run records its process id and start time, and so does every agent process (Claude's too); a saved pid
whose process started at a different time is treated as reused and never signalled.
`muster resume` refuses while the run process is alive; otherwise it kills
agent process groups left behind, puts unfinished tasks back to pending (deleting their partial
branch) and runs them again. Finished tasks are never rerun.

## Development

`npm test`, `npm run typecheck`.

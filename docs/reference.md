# Muster reference

The full reference for people who run Muster from the command line or want every rule. For what Muster is and how to install it, see the [README](../README.md).

Runs one coding agent per task, each in its own space, and tracks the whole fleet in SQLite.

```
muster run goals.txt --agent claude --concurrency 8   # one goal per line; # starts a comment
muster run goals.txt --rigor careful                  # level for lines with no prefix
muster ask "<request>"                                # route one request to its project, then run it
muster assign <task> <project>                          # answer a task waiting for a project, then muster resume
muster project add <dir> [--name web] [--spaces 4] [--aka site,frontend]   # give a repo its own spaces
muster project list | set <name> --spaces N --aka a,b | remove <name>
muster status                                         # project, state, branch, cost and tokens per task; spaces busy per project
muster kill <task-id>                                 # stop one agent (its whole process group)
muster resume                                         # after a crash: recover and finish the run
muster inbox [task-id]                                # flagged results one by one, then the ready pile; a result's detail
muster approve <task-id>                              # merge one result
muster approve-ready                                  # merge the whole ready pile in one press
muster send-back <task-id> "<note>"                    # send a result back to the same agent with a note, then run the redo
muster drop <task-id>                                 # discard a result
muster serve [--port N]                               # the service the window talks to, on 127.0.0.1
npm run desktop                                       # the desktop window (Electron); starts muster serve if none runs
```

Run it from inside a git repo with at least one commit (or pass `--repo DIR`). Each task gets a
branch `muster/r<run>-t<task>` holding one commit (a Careful task gets one more per review fix). State lives in one store, `~/.muster/muster.db` (`MUSTER_HOME` moves it); runs and projects from every repo share it. Each task records its project and the project's HEAD when it was queued (its base).

Needs Node 24 or newer (uses `node:sqlite` and type stripping; no build step) and `ps` (checks that a saved process id is still the same process).

## Install

Download the installer for your computer from the latest [release](https://github.com/Zazai840/muster/releases/latest): a `.dmg` for macOS, an `.exe` for Windows, an `.AppImage` for Linux. It carries its own Node, so nothing else is needed to open the window and start the team. Muster runs the agent programs you already use, so have Git and an agent such as Claude Code signed in.

The installers are not signed or notarised yet, so the first open needs one extra step:
- macOS: open the app with right-click, Open, then Open again (or run `xattr -dr com.apple.quarantine /Applications/Muster.app`).
- Windows: SmartScreen says "Windows protected your PC"; choose More info, then Run anyway.
- Linux: `chmod +x Muster-*.AppImage`, then run it.

A maintainer cuts a release by pushing a tag such as `v0.1.0`; the `release` workflow builds the three installers and attaches them. `npm run dist` builds one for the computer you are on.

## Inbox

Nothing merges by itself: only `approve` and `approve-ready` merge, and only results the person approves. A done or `needs-you` result reaches the inbox only when a gate ran on it (its proof); with no gate it stays out. Flagged results (failed gate, held-out tests under the bar, a review or the agent needing you, an incomplete report) are listed one by one with a first sentence saying why. The rest are the ready pile, which `approve-ready` merges in one press and which never holds a flagged result. A detail reads like a pull request (Why, What changed, After, then one proof line such as `Tests ran: 212 passed.`), with no diff; the branch holds the diff. **Send back** (`muster send-back`, or `s` in the window) hands the result's branch and the person's note to the same agent kind as a new job in a fresh space, offering the agent's earlier session (Claude resumes it when it can find it, otherwise starts fresh with the note in the brief; Codex and Gemini always start fresh). The result leaves the inbox and a redo returns only with its own gate proof. **A merge conflict** on `approve` is fixed by the same agent in a space; the Senior of `muster.json` `roles` (else the same agent) reads the fix; the fix and its review run outside the service's merge queue, so other results can be approved meanwhile; the merge lands, under the approval already given, only if that review agrees; if `main` moved meanwhile (a result approved in the meantime moves it), the reviewed fix is merged onto the new `main` when that is clean, otherwise nothing merges and the result returns flagged. Otherwise nothing merges and the result returns to the inbox flagged, with the reason as its first sentence. While the fix runs it shows in Team only, as "Merging"; the words never mention a conflict. The rules are in `src/merge.ts` and checked over every event order in `test/merge.test.ts`.

## Desktop window

`muster serve` puts the store and the inbox actions on `127.0.0.1` with a token made at each launch, and pushes changes to the window as they happen. It prints a link holding the token and writes `serve.json` (port, token, pid) in the Muster home, mode 0600. It runs as its own process: closing the window, or quitting the app, leaves the team running. `npm run desktop` opens the window, starting the service first if none is running (it needs `node` 24+ on the PATH). Set `MUSTER_REPO` for the repo a result merges into when its project is not registered.

The window has Inbox, Proposals, Outputs, Team, Planner, Spaces and Settings, with an ask bar on every screen (`⌘K`, or `Ctrl+K`). Any words go to the bar: the planner labels each job Answer, Change or Propose. An Answer job reads the project in a fresh read-only space, and runs only where Muster has verified that boundary before it starts; anything else is refused with a reason on its output, and no agent starts. One setup can launch today, as a candidate: Claude on macOS (the only platform with a sandbox program Muster applies from outside) with an API key in `ANTHROPIC_API_KEY`, no managed policy file or fragment, a clean read of the policy the SDK can see, and a boundary check that passes immediately before that Answer; any other setup that passes a check of its own boundary may qualify later (Claude is not required). Its program starts inside the system's own sandbox (`sandbox-exec`) with its home and temporary folders moved into a scratch folder. The tests show the kernel refusing, with its own "Operation not permitted", a write by a shell the program starts to the project's tracked files, ignored files and `.git` state and to the person's home, while a write to the scratch folder succeeds; they show the kernel refusing (`EPERM`) a TCP connection to a local listener and to a non-HTTPS port on another address. The profile allows outbound connections only to port 443 on any host and to the name-lookup service; that is an exception, not a limit on what an HTTPS host can be told. Not covered, and not tested: writes delegated through macOS system services, writes sent to an HTTPS host, UDP and IPv6 paths, and anything beyond the stand-in programs the check runs. No real Claude Answer has run under it, so it is not yet a release-ready setup. Codex (its own sandbox is its program's claim until a check sees it deny a write), Gemini (no read-only mode), Windows and Linux refuse an Answer with a reason, and only the built-in test agent runs one there. The routing and Planner calls that come before an Answer still run, so a refusal can follow them; no Answer-role agent starts. A setup is added only with a check that watches its boundary deny a write and its page appears on Outputs, and also in a small sealed frame under the bar, one frame per Answer; a Change job still waits in the Inbox as a pull request; a Propose job brings options to Proposals, and its output opens them. Typing "propose ..." as the first word opens a proposal directly, without the Planner. Every finished job, including a failed or stopped one, has exactly one output page on Outputs: sealed HTML (the agent's page, or one Muster writes), cleaned of links, forms and scripts and drawn in a frame with no network, with the answer's words readable under it ("Read it as text"; a page whose only drawing is a local `<use>` reference still counts as a page, and a page that draws nothing, or only a shape no attribute or stylesheet can size, is replaced by Muster's own page), with Muster's own note on how the job ended above it (`Got it` marks it read). A result you have decided (merged, dropped, sent back) says so there and no longer shows as needing you. The page follows the window's Appearance: agents are told to colour it with the palette variables (`var(--page)`, `var(--panel)`, `var(--text)`, `var(--muted)`, `var(--good)`, `var(--caution)`, `var(--bad)`), and Muster's own pages use them. A page that fixes its own colours keeps them. There are no notes on a figure; Ask a follow-up is the way to comment on one. Proposals are not sealed pages: they use Muster's own rendering. A Propose job is a task like the others and its output says the options are ready. A request is routed to a project (the bar asks you to pick when it cannot tell), split into jobs by the agent `muster serve --agent` names, and started at once; a split of more than 10 jobs waits on the Planner for your approval. The Planner shows one progress bar per mission, and each job under it can be stopped. Inbox keys: `j`/`k` move, `a` approve and merge, `s` send back (asks for a note), `d` drop (asks first), `⇧A` approve the whole ready pile. Notifications with a short tick sound arrive for a flagged result and for an agent that waits on you, while the app is open; each can be switched off in Settings. Settings keeps its values in `settings.json` beside the store. `npm run e2e` drives the window in a headless browser at 1280 and 880 px; `npm run smoke` launches the real Electron window in a disposable home and Electron profile with a GitHub stand-in built into the service on every platform (no sign-in is read, no `gh` runs) and one finished output, and exits once the Inbox draws and the Outputs frame is seen sealed, free of scripts and links, and unable to navigate away.

Spaces lists projects and their spaces; Add project picks repos from GitHub, fetches each into `projects/` in the Muster home and starts its spaces, with a bar and time left above the steps. It reaches GitHub through the `gh` command line tool, so `gh` must be installed; first use on the Inbox walks through sign in, pick repos, spaces created, and a sign-in that has ended shows a full sign-in screen. Close space removes a project's highest-numbered idle space after asking. Inbox keys: `j`/`k` move, `a` approve and merge, `d` drop (asks first), `⇧A` approve the whole ready pile. Notifications with a short tick sound arrive for a flagged result and for an agent that waits on you, while the app is open; each can be switched off in Settings. Settings keeps its values in `settings.json` beside the store. `npm run e2e` drives the window in a headless browser at 1280 and 880 px; `npm run smoke` launches the real Electron window in a disposable home and Electron profile with a GitHub stand-in built into the service on every platform (no sign-in is read, no `gh` runs) and one finished output, and exits once the Inbox draws and the Outputs frame is seen sealed, free of scripts and links, and unable to navigate away.

## Rigour levels

Every task has a level: `quick:`, `default:` or `careful:` at the start of its goal line, else `--rigor`, else Default.
`muster status` shows it. Muster's own process text for the level (`process/*.md`) follows the goal in the agent's prompt; Agents that do not read the repo's rules themselves (Claude through the SDK, Gemini; Codex only when the repo has just a `CLAUDE.md`) get `AGENTS.md`, else `CLAUDE.md`, in the prompt too, and the repo's rules win where they differ.

After the agent, Muster records these facts itself (shown under each task in `muster status`):

- **gate**: the `gate` command in a committed `muster.json`, else `npm test` when `package.json` has a test script, else `no gate` (never a pass). Both are read at the run's base commit, so the command is fixed, but the scripts `npm test` runs come from the agent's work. The gate runs in the space after the agent, so a repo that needs an install puts it in the command (`npm ci && npm test`).
- **tests**: test files the change adds, edits or deletes.
- **held-out tests**: with `testCommand` in `muster.json` (a command that takes test files as arguments, e.g. `node --test`), a tester agent writes tests from the goal alone in its own space; the coding agent never sees them. Muster runs them on the result and tells the coder only the pass percentage, up to 3 rounds. The bar is 70% Quick, 80% Default, 90% Careful. Without `testCommand`, no tester runs and the fact reads `not run`. Counts come from the runner's `pass`/`fail` summary lines; a runner that prints none is scored by exit code.
- **report**: the agent's five-heading report (Intent, What changed, Verified, Risk, Not done) and its conventional commit title, which becomes the commit subject; `no report` when missing.

Agents run no commands in local spaces; Muster runs the gate and the held-out tests itself, as you.

### Careful review

A Careful task's committed work is reviewed before it can pass; nothing merges.

1. Three roles. The Junior builds and fixes. The Senior reviews the Junior's work against the brief; the Principal reviews it too, and also reviews the Senior's numbered findings, rejecting the ones that are wrong. The Junior reviews their findings in return: it disputes a wrong one in its report instead of changing code, and the next review reads that. Each review runs in a fresh space made from the commit, and a role's agent is set in `muster.json` (`"roles": {"junior": "claude", "senior": "codex", "principal": "claude"}`); a role left out uses the run's agent in a new session. Reviewers are told to change nothing (Claude loses its edit and shell tools, Codex runs `--sandbox read-only`), and a review whose space changed counts as failed.
2. Findings come back as `[auto-fix]` or `[ask-you]`. Auto-fix findings go to the Junior in its own space; each fix becomes a commit and is reviewed on its own difference. After 3 fixes with findings left, the task fails.
3. Once the code passes, Muster runs the gate once on the final commit and the Principal reads that run. A failed gate, a proof the Principal rejects, a question raised in the proof read, or no gate at all leaves the task waiting for you (`needs-you`) with the reason.
4. `[ask-you]` findings stop the task as `needs-you`, with the questions shown under it in `muster status`.

Only `done` means passed: a Careful task is `done` only when a passing review covers its final commit, the gate run passed and, the held-out tests ran and met the 90% bar (below it, or with none run, the task is `needs-you`). The review part of that rule lives in `src/review.ts`, a small state machine whose every legal event order up to the end of each path is checked in `test/review.test.ts`; the held-out part is in `src/fleet.ts`, covered by fake-agent tests.

Not yet built: a person's answer to an `ask-you` finding (it only waits).

```json
{ "gate": "npm ci && npm test", "testCommand": "node --test", "roles": { "senior": "codex" } }
```

## Agents

| `--agent` | Driven through | Cost reported |
|---|---|---|
| `claude` | Claude Agent SDK | USD and tokens |
| `codex` | `codex exec --json` | tokens only |
| `gemini` | `gemini -p --output-format json` | tokens only |
| `fake` | built in, for tests | fixed |

Cost shows `unknown`, never `$0`, when an agent reports no price. Override CLI paths with
`MUSTER_CODEX_BIN` and `MUSTER_GEMINI_BIN`.

## Spaces

`SpaceProvider` (`src/space.ts`) is the seam. Only the local provider exists: git worktrees under
`.muster/spaces`. It is **not isolated**; the agent runs as you, so Claude runs in `acceptEdits`
and Gemini in `auto_edit` mode there, and they are only given full permissions on an isolated
provider. Codex runs with `--full-auto` (Codex's own sandbox is its only limit), except an Answer, which uses `--sandbox read-only`, and
takes the goal after `--`. A cloud provider is not built yet; development stays free on the local one.

## Projects

A project is a repo with a name, other names and a space count (default 2). A task starts only when its project has a free space and `--concurrency` allows it; a full project's tasks wait without slowing other projects. The count is tasks, so a Careful task's tester and review spaces never count against it. Registered projects keep their spaces ready: `<repo>/.muster/spaces/<name>/1..N` stay set up between tasks and are reset with `git checkout -f --detach <base>` and `git clean -fd`, so ignored files such as installs stay; tester and review spaces are always fresh. A run inside a repo that is not a project is a one-off project with `--concurrency` fresh spaces. 
### Routing a request

`muster ask "<request>"` and each line of a goals file go to a project by the first step that answers:

1. A leading `@name` (a name or other name), after any rigour prefix: `careful: @web fix the timeout`.
2. The folder you ran from: a registered project's folder, else an unregistered repo, which runs as a one-off project.
3. A project's name or other name as a whole word in the request, case-insensitive. Two projects named is not a pick; it goes to step 4.
4. One call to the run's agent with no tools and no space, reading each project's README (first 40 lines), top-level files and last 20 commit subjects. It names one project, or several for a split (one task per project), and must say it is sure.
5. Otherwise the task waits as `needs-you` with no project. `muster assign <task> <project>` puts it back to pending; `muster resume` starts it.

`muster status` shows each task's project and how and why it was chosen. The routing call's cost is on the task. `muster assign` only reaches the latest run's `muster resume`. Runs from the old per-repo `.muster/muster.db` are not carried over.

## Crash recovery

A run records its process id and start time, and so does every agent process (Claude's too); a saved pid
whose process started at a different time is treated as reused and never signalled.
`muster resume` refuses while the run process is alive; otherwise it kills
agent process groups left behind, puts unfinished tasks back to pending (deleting their partial
branch) and runs them again. Finished tasks are never rerun.

## Development

`npm test`, `npm run typecheck`.

## Licence

Muster is released under the MIT licence. See `LICENSE`.

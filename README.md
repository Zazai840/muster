# Muster

Muster runs one coding agent per task and shows you the proof before anything merges.

Give it work, and it sends each task to a coding agent such as Claude Code, Codex or Gemini. Each agent works in its own space, a separate copy of your project. When it finishes, Muster runs the project's tests itself, shows you what changed and what ran, and waits. Nothing merges until you approve it.

## Why Muster

Most agent tools show you the agent's own word that the work is done. Muster shows you the evidence:

- **Tests that really ran.** Muster runs the project's test command after the agent finishes. The agent does not get to say they passed.
- **Hidden tests.** If the project names a test command, a separate tester agent writes tests from the goal alone. The coding agent never sees them, and it learns only the pass rate.
- **A second review.** Work marked Careful is reviewed by two more agents before it can pass. Their findings are shown to you.
- **One inbox.** Only results that need you are flagged. The rest wait in a ready pile you can approve in one press.
- **Nothing merges by itself.** Every merge waits for your approval.
- **Every finished job has an output.** Each one ends in a page you can read, including the ones that failed or were stopped.

## Install

Download the installer for your computer from the [latest release](https://github.com/Zazai840/muster/releases/latest):

| Computer | File |
|---|---|
| Mac | `.dmg` |
| Windows | `.exe` |
| Linux | `.AppImage` |

The installers carry their own Node, so you do not need to install anything else to open Muster. The installers are not signed yet, so your computer asks you to confirm the first open:

- **Mac:** right-click the app, choose Open, then Open again. Or run `xattr -dr com.apple.quarantine /Applications/Muster.app` in Terminal.
- **Windows:** SmartScreen says "Windows protected your PC". Choose More info, then Run anyway.
- **Linux:** make the file runnable with `chmod +x Muster-*.AppImage`, then run it.

You also need:

- **Git**, with your project in a Git repository.
- **An agent**, signed in: Claude Code, Codex or Gemini.
- **GitHub CLI (`gh`)**, signed in, if you want to add repositories from GitHub.

## Your first run

1. Open Muster. The first launch walks you through signing in to GitHub, picking a repository and creating its spaces.
2. Press `⌘K` (or `Ctrl+K`) and describe a task, such as "fix the login timeout". Muster picks the project and starts an agent in one of its spaces.
3. When a result arrives in the Inbox, read its summary, its tests and its review. Press `a` to approve it and merge it, or `s` to send it back to the agent with a note.

## What is in this release

- The Inbox, with changes and gate log for each result.
- A Team view of every running agent, with cost and tokens.
- Proposals, Outputs, Spaces and Settings, with a spend cap per job and per day that stops a runaway agent.
- A command line, `muster`, that does the same things from a terminal.

## Limits

- **Spaces are not sandboxes.** Each space is a separate Git worktree on your computer. It keeps each agent's changes apart, but the agent runs as you and can reach your files. Read a result before you trust it.
- **Answer jobs are limited.** An Answer job reads a project without changing it. Muster runs one only where it can verify that read-only limit, which today means Claude on a Mac with an API key. Everywhere else it refuses with a reason.
- **Agents are not included.** Muster uses the agent programs you already pay for and sign in to.
- **Cloud agents are not planned for this release.** Everything runs on your computer.

## Command line

```
muster run goals.txt --agent claude --concurrency 8   # one goal per line
muster ask "<request>"                                  # route one request to its project, then run it
muster inbox                                            # results that need you
muster approve <task-id>                                # merge one result
muster status                                           # every task, its state, cost and tokens
```

The full command reference, the rules for each check and the crash recovery are in [the reference](docs/reference.md).

## Build from source

Muster needs Node 24 or newer.

```
npm ci
npm run desktop     # opens the window
npm test            # runs the test suite
```

## Licence

Muster is free and released under the MIT licence. See [LICENSE](LICENSE).

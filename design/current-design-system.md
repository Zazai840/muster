# Muster: current design system, screen by screen

Read this file alone and you should know what Muster looks like, how each screen is laid out, and how a person moves between screens. It describes the state of `main` as of this commit. It changes no screen or code.

Muster is a desktop app (Mac, Windows, Linux). One engineer runs a team of AI coding agents. Each agent works on one job in its own space. Results come back to the person as pull requests with proof. The person approves, sends back or drops each result. Nothing merges by itself.

## How to read the status tags

- **Built**: the screen exists in the window on `main` (`src/ui/index.html`, `src/ui/app.js`, `src/ui/style.css`).
- **Designed only**: the screen is specified in `design/screens/*.md` and `design/flows.md` but has no code on `main`.
- **In flight**: another task is building it now. Its decisions are recorded in the In flight section at the end. Do not treat in-flight items as built.

Built screens: **Inbox**, **Proposals**, **Team**, **Spaces**, **Settings**. Designed only: **Code**, **Planner**, **Ask bar**.

Words in quotes are exact strings in the built UI or the design files.

---

## 1. The shared system

### 1.1 Colour

Muster has a dark mode and a light mode. It follows the computer's setting. The person can override it in Settings > Appearance. The app sets `data-theme` on the root element.

| Role | Dark | Light |
| --- | --- | --- |
| Page (behind everything) | `#1C1C1E` | `#E5E5EA` |
| Surface (sidebar, table header) | `#2C2C2E` | `#F7F7FA` |
| Text | `#FFFFFF` | `#1C1C1E` |
| Muted text | `#AEAEB2` | `#636366` |
| Success (Ready state) | `#30D158` | `#1E7B34` |
| Warning (Waits on you, flag line) | `#FFD60A` | `#A05A00` |
| Danger (failed, error line) | `#FF6961` | `#C4001A` |
| Primary edge (main button only) | `#F5F5F7` | `#1C1C1E` |
| Focus ring | `#0A84FF`, 2 px | same |

- Panels: frosted glass. Dark fill `rgba(255,255,255,.06)`, edge `rgba(255,255,255,.14)`. Light: solid `#F7F7FA`, edge `rgba(0,0,0,.14)`.
- Glass buttons: dark fill `rgba(255,255,255,.16)`, hover `.24`, pressed `.10`, edge `rgba(255,255,255,.4)`. Light: fill `rgba(0,0,0,.05)`, hover `.09`, pressed `.12`, edge `rgba(0,0,0,.35)`.
- Selected row fill: dark `rgba(255,255,255,.12)`, light `rgba(0,0,0,.10)`.
- Empty-state shapes: two soft circles, `rgba(255,255,255,.06)` and `.08` (dark), black at `.05` and `.07` (light).
- The accent (primary edge) marks one action per screen only.

### 1.2 Type, size, shape, icons

- Font: `-apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", system-ui, sans-serif`. Mac uses SF Pro. Windows and Linux use their own system font.
- Body 13 px, line height 1.45. Headings 17 px, weight 600. Result section headings (h3) 13 px, weight 600.
- Spacing: only 8, 12, 16 and 24 px.
- Corners: 6 px on panels, rows, buttons and the banner.
- Row height 32 px. Button height 36 px. Buttons only; rows stay 32 px.
- Icons: outline, 20 px box, 2 px stroke, round caps and joins (sidebar icons).
- Long titles wrap and rows grow taller at the largest text size.

### 1.3 Motion

- Presses shrink to scale 0.97 over 160 ms. Hovers and presses stay fast.
- Success: a thin white edge glow on the detail panel, `0 0 0 1px rgba(255,255,255,.9), 0 0 12px rgba(255,255,255,.35)`, over 300 ms.
- Big moments use the spring `cubic-bezier(0.34,1.56,0.64,1)` over 320 ms (a result leaving the list). Built as a CSS class `leaving`, but nothing in the built app adds it yet, so the leave movement is not visible today.
- A wait of 1 to 3 s shows a skeleton of the content (pulsing grey bars). A wait over 3 s shows a progress bar with time left (designed; not built anywhere yet).
- Reduced motion: every animation and transition is removed (`cut`).
- Sound: only with notifications, a short low tick (`tick.wav`), played inside the window.

### 1.4 Components (used by the built screens)

- **Sidebar** (`nav.side`): 220 px wide, surface colour, right edge line. Items are a 32 px row with an icon and a label. The active item has the selected-row fill and bold text, and `aria-current="page"`.
- **Glass button** (`button.glass`): 36 px high, 16 px side padding, 6 px radius. The **main button** (`button.main`) adds a primary-colour edge and bold text. A keyboard hint sits to its right in muted text (`<kbd>`).
- **Panel** (`.panel`): glass panel with a 1 px edge and a 6 px radius.
- **List row** (`.row`): 32 px minimum height, 6 px vertical padding, 12 px side padding. Selected row gets the selected fill.
- **Banner** (`.banner`): full-width line under the page heading, panel fill, warning-colour text.
- **Error line** (`.err`): danger-colour text under the buttons of the item it belongs to. It is never a toast.
- **Empty state** (`.empty`): centred text inside soft glass circles.
- **Skeleton** (`.skel-row`, `.skel`): pulsing grey bar, the height of a row.
- **Page heading** (`.head h1`): screen name, 17 px, weight 600, at the top of `main`.
- **Chip** (`button.chip`): glass button used as a filter. Pressed state uses the selected-row fill.

### 1.5 Global rules

- One main button per screen.
- Notifications only for four events: an agent asks something, a proposal is ready, a flagged result arrives, an agent is stuck or over its cost cap.
- Errors say what happened, then what next, in calm words, under the item they belong to.
- Visual look: layered glass on a dark ground, never flashy, toy-like, corporate, cluttered or sluggish. Never look AI-generated or like another IDE.
- Keyboard focus is always a 2 px `#0A84FF` ring.

---

## 2. The window layout (all screens)

Built on `main`. Two regions: a sidebar on the left and the page on the right.

```
+------------------+----------------------------------------------------+
| [collapse]       |  Page heading (17 px, e.g. "Inbox")                |
|                  |  [banner, only when offline]                       |
| Inbox      [N]   |                                                    |
| Team             |  Screen content (fills the rest, padding 16 px)    |
|                  |                                                    |
|                  |                                                    |
|                  |                                                    |
| ------------     |                                                    |
| Merged today  0  |                                                    |
| Settings         |                                                    |
+------------------+----------------------------------------------------+
```

- The sidebar is 220 px. Items: **Inbox** (with a count of flagged results, hidden at zero), **Team**. This overview is older than the later screens: the current sidebar and every screen's rules are in `DESIGN.md` and `design/screens/` (Inbox, Proposals, Outputs, Team, Planner, Spaces, Code, Settings). At the foot: **Merged today** (a count, from the server) and **Settings**.
- The collapse button at the top of the sidebar toggles it to 64 px, icons only (labels are visually hidden; `aria-pressed` tracks state).
- Under 900 px wide the sidebar is always 64 px, icons only. List and detail still sit side by side.
- The page (`main`) fills the rest. It has padding 16 px and a 12 px gap between the heading, banner and content.
- The app opens on **Inbox** (`#inbox` is the default hash). Each screen is a hash route: `#inbox`, `#team`, `#settings`.

**Not in the sidebar yet:** Code. Proposals and Outputs sit between Inbox and Team (`#proposals`, `#outputs`); `design/screens/` has the current rules. The design (`DESIGN.md`) puts them between Inbox and Team, in this order: Inbox, Proposals, Team, Spaces, Code, Planner, with Settings last. The Ask bar (⌘K) sits on every screen in the design; it is not built.

---

## 3. Built screens

### 3.1 Inbox (built)

**Purpose.** Clear the results that need the person. Approve and merge is the one main action.

**Layout.** A list on the left and the full result on the right, both in panels, side by side.

```
Inbox
+-----------------------------+  +--------------------------------------------+
| Needs you · 2               |  | Result title (h2, wraps)                    |
|  Flagged: Result A title    |  | Flagged: checks still fail after 2 retries. |  <- flag line, warning
|  Result B title             |  |                                            |
| Ready                       |  | Why                       (h3)             |
|  Ready pile · 3             |  | paragraph                                  |
|  Result C title             |  | What changed              (h3)             |
|  Result D title             |  | paragraph                                  |
|                             |  | Before / After            (h3, paragraphs) |
|                             |  | Tests ran: 212 passed.    <- proof, muted  |
|                             |  |                                            |
|                             |  | [Approve and merge  A]  [Drop  D]          |
+-----------------------------+  +--------------------------------------------+
 list: 320 px panel, 8 px padding    detail: flexible panel, 24 px padding
```

**Elements, top to bottom.**
- List (`role="listbox"`, label "Results"):
  - Group label "Needs you · N" above the flagged results (only when there are some). Each flagged result's row starts with a visually hidden "Flagged: " prefix before its title.
  - Group label "Ready", then a row "Ready pile · N" (only when some results are ready), then the ready results.
  - The selected row has the selected-row fill.
- Detail (`aria-label="Result"`):
  - Title as h2, wrapping.
  - For a flagged result: the first paragraph is the flag sentence, in warning colour and bold.
  - Body sections: `## heading` lines become h3 headings with their paragraph; the last paragraph is the proof line, in muted text.
  - Buttons: **Approve and merge** (main, key A) and **Drop** (key D). Drop opens an inline confirm: "Drop this result? It will not merge." with **Drop** and **Keep**. Escape cancels.
  - Error line under the buttons, if the last action failed.
- Ready pile detail (selected "Ready pile · N"): heading "Ready pile", text "N results with proof and no flag.", a list of the titles, and one main button **Approve and merge all N** (key Shift+A). It has no per-result detail.

**Actions and their effects.**
- Approve (A on a result, or the main button): approves the result and merges it (server call). On success the detail panel gets the success glow for 300 ms, then the list moves to the next result.
- Approve ready pile (Shift+A, or the pile's button, or A with the pile selected): approves every ready result in one press.
- Drop (D, then confirm): drops the result. It does not merge.

**Keys (built).** `j` moves to the next result and `k` to the previous one, from anywhere on the screen. The arrow keys do the same when a list row has focus. `a` approves the selected result (or the pile). `Shift+A` approves the ready pile. `d` asks to drop. `Escape` cancels a pending drop. Tab order: sidebar, list, detail, actions.

**Not built from the design:** `s` (Send back), the **Open in Code** link, ⌘K (Ask bar), the per-result **Send back** button.

**Result text.** The detail shows the result body exactly as the server writes it: flag sentence first when flagged, then Why, What changed, Before, After headings, then one proof line such as "Tests ran: 212 passed." There is no diff view in the design. Results are written like pull requests. No merge-conflict text is shown to the person (see In flight, MUST-26).

**States.**

| State | Built? | What the person sees |
| --- | --- | --- |
| Ideal | Built | The list and the selected result, as above. |
| No results | Built (shares Done) | Empty state: "Nothing needs you. Start a mission?" centred in glass circles. The words are plain text, not a button. |
| First use | Not built | Design: setup steps (sign in, pick repos, spaces created). Built shows the same empty words as Done. Built: first use shows sign in, pick repos, spaces created on the Inbox. |
| Loading | Built | Before the first data arrives: heading "Inbox" and three grey skeleton rows. |
| Partial | Designed as server-side | A result with no proof is kept out of the Inbox until proof arrives. Nothing is shown in the UI. |
| Error | Built | Error line in danger colour under the result's buttons, from the server's message. |
| Offline | Built | Banner: "You're offline. Deciding waits until you're back." Buttons are disabled. |
| Done | Built | Empty state: "Nothing needs you. Start a mission?" |
| No access | Built | A full sign-in screen replaces the window until the GitHub sign-in is back. |

### 3.2 Team (built)

**Purpose.** See the whole team's state at a glance, so the person knows nothing is stuck.

**Layout.** A filter row above a full-width table.

```
Team
[Waits on you] [Running] [Ready]                         Spend today $X.XX
+-----------------------------------------------------------------------------+
| State        | Job         | Agent   | Project and space | Cost   | Time   |  <- sticky header
|--------------+-------------+---------+-------------------+--------+--------|
| Waits on you | ...         | ...     | project · space   | $1.20  | 04m 12s|
| Running      | ...         | ...     | project · space   | skel   | 01m 03s|
| Ready        | ...         | ...     | project · space   | $0.45  | 02m 10s|
+-----------------------------------------------------------------------------+
  full width panel, scrolls inside itself; the whole table is the region
```

**Elements.**
- Filter chips: "Waits on you", "Running", "Ready". Pressing a chip toggles it (`aria-pressed`). Only one filter at a time. Built code has no "Stuck" filter, and the design's "spend today" is text, not a filter.
- "Spend today" on the right of the filter row, as money in the Settings currency.
- Table columns, in order: **State**, **Job**, **Agent**, **Project and space**, **Cost** (right-aligned), **Time** (right-aligned).
  - State colours: "Waits on you" in warning; "Failed" in danger; "Ready" in success; other states in normal text.
  - Project and space: "project · space" (space shown only when set).
  - Cost: a money value; a grey skeleton bar while a running or queued agent's cost is not in yet; "–" when no cost.
  - Time: a live counter for running agents (updates each second); the total for finished ones; "–" when not started.
- The design also lists a Mission column (`design/screens/team.md`). It is not built.

**States.**

| State | Built? | What the person sees |
| --- | --- | --- |
| Ideal | Built | Filter row and the table. |
| No results (a filter matches nothing) | Built | Table header kept, empty body, no words (A161). |
| First use (no agents) | Built | Empty state: "No agents yet. Start a mission?" in glass circles. |
| Loading | Built (shared) | Heading and skeleton rows, as Inbox. |
| Partial (cost or time not known) | Built | Skeleton bar in that cell until it arrives. |
| Done (every agent finished, nothing busy) | Built | Table replaced by the Inbox's done words: "Nothing needs you. Start a mission?" |
| Error, offline, no access | Built as banner (offline); error and no access as Inbox | See Inbox. |

Team has no detail panel and no keys of its own.

### 3.3 Settings (built)

**Purpose.** Connect model subscriptions, see projects and their spaces, and set cost display, notifications and appearance.

**Layout.** One column, maximum width 640 px, five stacked panels with 12 px gaps. Each panel has a heading (17 px) and 16 px padding. Changes save at once: there is no save button.

```
Settings
+-------------------------------------------------+
| Subscriptions                                    |
|   Claude                         [Remove]        |
|   [select: Codex v] [Add subscription]           |
+-------------------------------------------------+
| Spaces                                          |
|   project name · 2 spaces                       |
+-------------------------------------------------+
| Cost                                            |
|   ( ) Dollars  ( ) Pounds  ( ) Share of the subscription |
|   [Pounds per dollar]         (when Pounds)     |
|   [Monthly allowance in dollars] (when Share)   |
+-------------------------------------------------+
| Notifications and sound                         |
|   [x] An agent asks something                   |
|   [x] A proposal is ready                       |
|   [x] A flagged result arrives                  |
|   [x] An agent is stuck or over its cost cap    |
|   A short low tick plays with each notification.|
+-------------------------------------------------+
| Appearance                                      |
|   ( ) Follow the computer  ( ) Dark  ( ) Light  |
+-------------------------------------------------+
```

**Elements.**
- **Subscriptions:** a list of added subscriptions, each with a glass **Remove** button. A select of the subscriptions not yet added (Claude, Codex, Gemini) and **Add subscription** appear only when some are left to add.
- **Spaces:** a list of projects, each as "name · N spaces" (singular "space" for one). When none: "No projects yet." This is a read-only list. The Spaces screen has the full list and Add project.
- **Cost:** three radio options (Dollars, Pounds, Share of the subscription). Pounds shows a rate field; Share shows a monthly allowance field in dollars.
- **Notifications and sound:** four checkboxes, one per notification event, and a muted note about the tick.
- **Appearance:** three radio options, "Follow the computer", "Dark", "Light".

**States.**

| State | Built? | What the person sees |
| --- | --- | --- |
| Ideal | Built | The five panels above. |
| No results | Not applicable | Settings has no search. |
| First use / partial (no subscriptions or no projects) | Built | Subscriptions: the select with all three and Add. Spaces: "No projects yet." |
| Loading | Built (shared) | Heading and skeleton rows. |
| Error, offline | Built (shared) | Banner (offline); save errors are not shown on this screen. |
| Done | Not applicable | Settings has no end state. |

No keys of its own.

### 3.4 Spaces (built)

**Purpose.** Set up repos and spaces. A space is one isolated environment where one agent works on one job. Each project has its own spaces. Main action: **Add project**.

**Designed layout.** A list of projects on the left and the selected project's detail on the right (same pattern as Inbox).

**Designed elements.**
- Add project: one sheet, not three steps (answer A154). Steps show with a bar and time left above them.
- Starting a space shows its steps, with a bar and time left above them. The person can keep working elsewhere.
- Closing a space asks to confirm first.
- First use: setup steps (sign in to GitHub, pick repos, spaces created). Target: first agent running within 2 minutes.
- No access: a full sign-in screen until the person signs in (A117).

**Open states, answered and built.** The captain picked:
- No results (repo search matches nothing): "No repos match" with the search text. Clear, nothing to press.
- Partial (some of a project's spaces ready, some starting): the project shows "2 of 3 spaces ready" and the bar keeps going. Ready spaces take work at once.
- Done (every space ready): switch to the Inbox at once.

### 3.5 Proposals

**Purpose.** Review and annotate mock-ups and architecture proposals from agents, then approve one option. This is the first top task in the design.

**Designed layout.** Options sit side by side: clickable mock-ups, architecture diagrams, or several written options. The captain picked the Columns layout [A180]: the proposals list on the left, the options as equal columns on the right.

**Designed elements and behaviour.**
- The person highlights text, or clicks an element of a mock-up or diagram, to leave a note on it. A clicked element highlights like text.
- Notes go back to the same agent, which revises.
- While revising, the proposal stays in the list, marked "Revising", with a progress bar.
- A new version arrives; old and new versions sit side by side. The person sees whether each note was handled.
- Main action: **Approve the picked option**. The picked option's mission's jobs then start. Also **Hold**.
- After approval the person stays on Proposals.

**States.** The design gives ideal, partial ("Revising") and error/offline/no-access handling from the shared rules. Other states are "open" in the design. Not built.

### 3.6 Code (designed only)

**Purpose.** Read an agent's code and leave notes. Main action: **Send notes back**.

**Designed behaviour.** Read and annotate only; agents make every change. The person reaches Code from a result's **Open in Code** link in the Inbox. The layout is still open in `DESIGN.md`. Not built.

### 3.7 Planner (designed only; in flight as MUST-28)

**Purpose.** Turn one big goal into jobs and start them. A mission is one goal split into jobs.

**Designed behaviour.**
- The person gives a big goal. The planner splits it into jobs.
- A small mission's jobs start at once. Any job can be stopped.
- A big mission (more than 10 jobs, answer A156) shows its split first, for the person to approve.
- One progress bar per mission, with counts: done, running, waiting on you. A failed job counts as waiting on you.

The layout is not stated in `design/screens/planner.md`. Not built.

### 3.8 Ask bar (designed only; in flight as MUST-28)

**Purpose.** Ask a question or give a request from any screen. Opened with ⌘K. It sits on every screen.

**Designed behaviour.**
- A question is answered by an agent right under the bar.
- A request goes to a space. When Muster cannot tell which space, it asks the person to pick before anything starts.
- Loading, error, offline and no-access use the Inbox's handling.

Not built. Nothing in the built window opens with ⌘K.

---

## 4. Journeys between screens

Status per step. "Built" means the built window does it today.

| Journey | Steps | Status |
| --- | --- | --- |
| **Open each morning** | App opens on Inbox (the default). Nothing extra is shown after time away. | Built |
| **Clear the inbox** | Inbox > flagged results one by one (Needs you group) > ready pile approved in one press (Shift+A) > Inbox done state "Nothing needs you. Start a mission?" | Built, except the "Start a mission?" text does not start anything yet |
| **Check proof, then approve** | Inbox > result detail (flag sentence first, then Why, What changed, Before, After, then proof line) > Approve and merge > success glow > next result | Built. "Open in Code" and Send back are not built. |
| **Drop a result** | Inbox > Drop > confirm "Drop this result? It will not merge." > Drop or Keep | Built |
| **Check the team** | Sidebar Team > filter chip (optional) > table of agents | Built |
| **Change a setting** | Sidebar Settings > change a control; saves at once | Built |
| **Connect a subscription** | Settings > Subscriptions > select > Add subscription; Remove to disconnect | Built |
| **Notifications** | Settings > Notifications and sound > four checkboxes. The window sends a silent system notification with the tick. | Settings built; the window's notification path is built in `electron/main.mjs`. Which events the server emits was not traced. |
| **Set up repos and spaces** | Spaces > Add project (one sheet) > steps with a bar and time left > first agent running within 2 minutes | Built |
| **First run** | Inbox > setup steps: sign in, pick repos, spaces created | Built. |
| **No access** | GitHub sign-in expires > full sign-in screen until signed in | Built |
| **Start a mission** | Planner > goal > jobs split > small mission starts at once, big one waits for approval > one progress bar per mission | Designed only (In flight: MUST-28) |
| **Ask a question** | ⌘K Ask bar on any screen > answer under the bar | Designed only (In flight: MUST-28) |
| **Review a proposal** | Notification: proposal ready > Proposals > notes on the option > agent revises ("Revising") > new version side by side > Approve the picked option > stay on Proposals | Built |
| **Read the code** | Inbox result > Open in Code > Code > notes > Send notes back | Designed only |
| **Destructive confirm** | Drop a result (Inbox, built); close a space (Spaces, built) | Both built |
| **Merge conflict** | Approve and merge fails on a conflict > the same agent fixes it > if the senior review agrees, the approval stands and the result merges. The person sees no conflict text. | Not built in the UI. In flight: MUST-26. |

---

## 5. Words

Use these words exactly. "Space", never "sandbox". "Team", never "fleet".

| Word | Meaning | Where |
| --- | --- | --- |
| Team | The set of agents the person runs | Sidebar item, Team screen |
| Agent | One coding agent | Team table |
| Job | One unit of agent work, in one space | Team table, Planner |
| Mission | A big goal split into many jobs | Planner, Team (design) |
| Result | An agent's finished piece of work, shown like a pull request | Inbox |
| Proposal | An agent's options for the person to pick, such as mock-ups or diagrams | Proposals |
| Proof | The line that shows tests ran, e.g. "Tests ran: 212 passed." | Inbox |
| Project | A repository the person works on | Settings > Spaces, Team |
| Space | One isolated environment where one agent works; each project has its own | Team column, Spaces |
| Flagged | A result that needs the person; its first sentence says why | Inbox |
| Ready pile | Results with proof and no flag, approved together | Inbox |

Built strings you should reuse as they are:
- "Nothing needs you. Start a mission?" (Inbox done and empty; Team done)
- "No agents yet. Start a mission?" (Team first use)
- "Approve and merge" (main button); "Approve and merge all N" (ready pile)
- "Drop" and "Keep"; "Drop this result? It will not merge."
- "Needs you · N"; "Ready"; "Ready pile · N"
- "Waits on you", "Running", "Queued", "Ready", "Failed" (Team states)
- "Merged today" (sidebar label under the count)
- "Spend today $X"
- "You're offline. Deciding waits until you're back."
- "Follow the computer", "Dark", "Light"
- "Dollars", "Pounds", "Share of the subscription"

Dates use `11 Dec 2026, 2:46 pm`. Cost is `$`, `£` or share of the subscription, switched in Settings.

---

## 6. In flight (other tasks, not built on `main`)

Do not design against these as if they were settled. Each one is still changing its screen.

- **MUST-26, Send back and agent-fixed merge conflicts** (running). Touches Inbox and Team. Merge conflicts are handled by the same agent, which is reviewed by a senior model; the person sees no conflict text. Results are shown as pull requests. The captain picked the Send back note above the buttons. Team needs state words for a conflict fix and for a sent-back result. The captain has not answered the words question yet; options are "Fixing conflict, Reviewing fix, Sent back" (as the plan lists) or "Fixing conflict, Checking fix, Redoing". Until that is answered, Team's new state words are unknown.
- **MUST-27, Spaces screen, Add project and first run** (running; waiting on the window end-to-end run). Builds Spaces (list and detail, Add project as the main action), the first-run setup steps on Inbox, and the no-access sign-in screen. Captain's answers for Spaces open states: no results = "No repos match" with the search text; partial = "2 of 3 spaces ready" with the bar still going; done = switch to Inbox at once. It will add a Spaces item to the sidebar. Design files will be updated by that task.
- **MUST-28, Ask bar and Planner** (running; PR #12 open per its record). Builds the ⌘K Ask bar and the Planner. Captain's answers: Ask bar with no answer = the answer area stays closed; first use = one placeholder "Ask a question or start a mission"; partial = nothing starts, the person picks the project for the unsure part, then both start. Planner first use = soft glass shapes and "No missions yet. Start one?"; partial = the bar's unfilled part is the queue, with no fourth count; done = the mission leaves the list, its results are in Inbox and Team. Any job is stopped from the Planner, where a mission's jobs open under its bar, each with Stop.
- MUST-29 is blocked by MUST-28 (per its record). Its scope was not read for this file.

---

## 7. Gaps between the design files and the built screens

These are differences a builder should know about. They are not decisions.

- Inbox: no `s` key, no Send back button, no Open in Code link, no ⌘K. The `leaving` motion class exists but is never applied.
- Inbox: first-use setup steps and no-access sign-in screen are not built.
- Inbox: the result detail does not add the Why / What changed / Before / After headings itself. It renders the `##` headings the server writes.
- Team: no Mission column, no "stuck" filter, no progress bar for slow waits over 3 s.
- Settings: no save-error message on screen; the Spaces section is a read-only list, not the Spaces screen.
- Sidebar: Code is not in the sidebar. Settings sits in the footer, as the design says.
- Under 900 px the built sidebar is always icons only (a CSS media query), which matches the design. The manual collapse toggle works at every width.

## 8. Sources

- `DESIGN.md`, `PRODUCT.md` (tokens, layout, motion, words, values)
- `design/flows.md` (journeys), `design/words.md` (voice and glossary)
- `design/screens/ask-bar.md`, `code.md`, `inbox.md`, `planner.md`, `proposals.md`, `settings.md`, `spaces.md`, `team.md`
- `design/answers.md` (answers A1 to A165, cited above as "A…")
- Built UI on `main`: `src/ui/index.html`, `src/ui/app.js`, `src/ui/style.css`; window `electron/main.mjs`; result text in `src/inbox.ts`; settings and API in `src/serve.ts`
- In-flight tasks read from the task record: MUST-26, MUST-27, MUST-28

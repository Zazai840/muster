# Design answers

## Prompt

lets use product engineering to help build tools similar to infinitary that can help software engineers manage really large teams fo agent

## A1 · prepare · 2026-12-11
asked: Who is it for, and what job does it serve?
picked: software engineers; manage really large teams of agents
said: "help software engineers manage really large teams fo agent"
from prompt: yes

## A2 · prepare · 2026-12-11
asked: Who uses it?
picked: one engineer with a huge fleet
said: "One engineer with a huge fleet" (Muster plan card, audience)
from card: Muster plan card, confirmed in round 1 step 0

## A3 · prepare · 2026-12-11
asked: What is the unit of work?
picked: fleet first; the planner splits big goals into separate tasks
said: "Fleet first; the planner splits big goals into separate tasks" (Muster plan card, reading)
from card: Muster plan card, confirmed in round 1 step 0

## A4 · prepare · 2026-12-11
asked: Where do agents run?
picked: cloud sandboxes, one per agent
said: "Cloud sandboxes, one per agent" (Muster plan card, runs_on)
from card: Muster plan card, confirmed in round 1 step 0
refined by: A197 (cloud is out of scope; spaces stay local)

## A5 · prepare · 2026-12-11
asked: Which agents?
picked: Claude, Codex and Gemini from the start
said: "Claude, Codex and Gemini from the start" (Muster plan card, agents)
from card: Muster plan card, confirmed in round 1 step 0

## A6 · prepare · 2026-12-11
asked: What is the first screen?
picked: attention inbox: only flagged work reaches you
said: "Attention inbox: only flagged work reaches you" (Muster plan card, wedge)
from card: Muster plan card, confirmed in round 1 step 0

## A7 · prepare · 2026-12-11
asked: Platform?
picked: desktop app for Mac, Windows and Linux
said: "Desktop app for Mac, Windows and Linux" (screens plan card, surface)
from card: screens plan card, confirmed in round 1 step 0

## A8 · prepare · 2026-12-11
asked: Inbox layout and defaults
picked: inbox version A (triage list on the left, full item on the right, keys j/k/a/s/d); width desktop; flag at risk 50+; Fleet filter "you"
said: muster_preview {"inbox_version":"a","width":"desktop","screen":"inbox","risk_threshold":50,"fleet_filter":"you"} (screens plan card)
from card: screens plan card, confirmed in round 1 step 0

## A9 · round 1 · 2026-12-11
asked: How many agents were running at once, the last real time?
shown: 2 to 10; 10 to 50; 50 to 200; over 200
picked: 2 to 10
where: card muster-interview-round, round 1

## A10 · round 1 · 2026-12-11
asked: What made you open the agents that time?
shown: an alert; usual check-in; agents reported done; something broke or cost too much; not sure
picked: agents reported they were done
where: card muster-interview-round, round 1

## A11 · round 1 · 2026-12-11
asked: Job stories ("When …, I want …, so I can …")
shown: review; trust; unblock; glance; spend; launch
picked: all six:
- When results pile up, I want to see only the few that need me, so I can clear them in minutes
- When an agent says done, I want proof the tests really ran, so I can merge without rereading everything
- When an agent asks something, I want to answer it fast, so the fleet keeps moving
- When I step away, I want to see the whole fleet's state at a glance, so I know nothing is stuck
- When spend climbs, I want runaway agents stopped, so a night's run cannot cost a fortune
- When I have a big goal, I want it split into many tasks and started, so I don't write each prompt
said: "I also want to see mock ups, architecture proposals, which i can easily annotate"
where: card muster-interview-round, round 1

## A12 · round 1 · 2026-12-11
asked: Which tools and habits must keep working beside Muster?
shown: GitHub PRs; terminal/tmux/CLIs; editor; Infinitary; Slack or chat; keyboard-only
picked: GitHub pull requests and reviews
said: "A new desktop IDE conducive to running 100s of agents at high velocity"
where: card muster-interview-round, round 1

## A13 · round 1 · 2026-12-11
asked: How often would you open Muster on a working day?
shown: open all day; every hour; a few times; once a day
picked: open all day
where: card muster-interview-round, round 1

## A14 · round 1 · 2026-12-11
asked: Conditions that change use
shown: long sessions; second monitor; small laptop; interruptions; low vision; slow network
picked: slow or patchy network
where: card muster-interview-round, round 1

## A15 · round 1 · 2026-12-11
asked: What would make you give up?
shown: needless pings; a bad change let through; slower than GitHub; setup and sandboxes a chore; not sure
picked: setup and sandboxes are a chore
where: card muster-interview-round, round 1

## A16 · round 1 · 2026-12-11
asked: Where does Muster's window usually sit?
shown: laptop at arm's length; large monitor; both
picked: laptop screen, at arm's length
where: card muster-interview-round, round 1

## A17 · round 2 thread · 2026-12-11
asked: (captain's own words under round 2) What are sandboxes called, and how do they relate to projects?
picked: sandboxes are called "spaces"; spaces are allocated to each project; when the user asks something, Muster works out which space they mean
said: "Let’s change the name for sandboxes, let’s call them spaces, and you can allocate spaces to each project for example, then when a user queries, muster will automatically know what space the user is talking about"
where: card muster-interview-round-2, thread message 292

## A18 · round 2 · 2026-12-11
asked: Which fleet size should the screens be designed for?
shown: up to 10; about 50; about 200; 1,000 or more
picked: about 200, as in the plan card's preview
where: card muster-interview-round-2

## A19 · round 2 · 2026-12-11
asked: Is Muster the desktop IDE you wrote in?
shown: A yes, own editor; B beside my editor; B now A later
picked: A · yes, Muster is the IDE, with its own editor
where: card muster-interview-round-2

## A20 · round 2 · 2026-12-11
asked: Which tasks matter most?
shown: clear inbox; check proof then merge; answer question; fleet at a glance; stop spend; split goal and start; review and annotate mock-ups and proposals; set up repos and spaces
picked: clear the inbox of results that need me; check proof, then merge; review mock-ups and architecture proposals, and annotate them; set up repos and spaces
where: card muster-interview-round-2

## A21 · round 2 · 2026-12-11
asked: Which one is first?
shown: the eight tasks above
picked: review and annotate mock-ups and proposals
where: card muster-interview-round-2

## A22 · round 2 · 2026-12-11
asked: Which stay out of the first version?
shown: phone app; several people sharing a fleet; local agents; editing code by hand inside Muster; billing
picked: a phone app; several people sharing one fleet; editing code by hand inside Muster; billing and plans
where: card muster-interview-round-2

## A23 · round 2 · 2026-12-11
asked: Clearing a typical inbox should take at most
shown: 2 min; 5 min; 15 min
picked: 5 minutes
where: card muster-interview-round-2

## A24 · round 2 · 2026-12-11
asked: From install to the first agent running should take at most
shown: 2 min; 10 min; 30 min
picked: 2 minutes
where: card muster-interview-round-2

## A25 · round 2 · 2026-12-11
asked: Answering an agent's question should take
shown: one click when it offers choices; under 10 s; under a minute
picked: one click when it offers choices
where: card muster-interview-round-2

## A26 · round 2 · 2026-12-11
asked: Bad changes merged without you seeing them tolerated
shown: none; 1 in 500; 1 in 100
picked: none, ever
where: card muster-interview-round-2

## A27 · round 2 · 2026-12-11
asked: Which one signal says Muster is working?
shown: happiness; engagement; adoption; retention; task success
picked: adoption: I move all agent work into it
where: card muster-interview-round-2

## A28 · round 2 · 2026-12-11
asked: What is already fixed?
shown: the name Muster; a logo exists; open source with licence text; nothing yet
picked: the name “Muster”; open source, with its licence text shown
where: card muster-interview-round-2

## A29 · round 3 · 2026-12-11
asked: IDE with its own editor, but editing code by hand is out of scope: which wins?
shown: read and annotate only, agents make changes; edit by hand too
picked: read and annotate only; agents make changes
where: card muster-interview-round-3

## A30 · round 3 · 2026-12-11
asked: Does the map of things match? (project has spaces and missions; mission splits into jobs; a job runs one agent in a space and yields a result or a proposal; agents ask questions)
shown: yes; something else
picked: yes
where: card muster-interview-round-3

## A31 · round 3 · 2026-12-11
asked: Which kinds of proposal should agents bring you?
shown: clickable screen mock-ups; architecture diagrams; written plans and specs; several options side by side
picked: screen mock-ups, clickable; architecture diagrams; several options side by side to pick from
where: card muster-interview-round-3

## A32 · round 3 · 2026-12-11
asked: How do you want to annotate?
shown: pin a comment; draw freehand; highlight text; box an area
picked: highlight text
where: card muster-interview-round-3

## A33 · round 3 · 2026-12-11
asked: After you annotate, what happens?
shown: notes back to the same agent; approve and build starts; both
picked: notes go back to the same agent, which revises
where: card muster-interview-round-3

## A34 · round 3 · 2026-12-11
asked: Which screens belong in the first version?
shown: Inbox; Proposals; Fleet; Spaces; Code; Goal planner; Ask bar on every screen
picked: Inbox; Proposals; Fleet; Spaces; Code; Goal planner; Ask bar on every screen
where: card muster-interview-round-3

## A35 · round 3 · 2026-12-11
asked: Where does Muster open each morning?
shown: Inbox; Proposals; Fleet; wherever I left it
picked: Inbox
where: card muster-interview-round-3

## A36 · round 3 · 2026-12-11
asked: What do you call an agent's finished piece of work?
shown: result; review; change
picked: Result
where: card muster-interview-round-3

## A37 · round 3 · 2026-12-11
asked: What do you call one unit of agent work?
shown: task; job; run
picked: Job
where: card muster-interview-round-3

## A38 · round 3 · 2026-12-11
asked: What do you call a big aim that splits into many jobs?
shown: goal; mission; project
picked: Mission
where: card muster-interview-round-3

## A39 · round 4 · 2026-12-11
asked: Flow 1: when you are happy with a proposal, what ends the loop?
shown: pick an option and its mission's jobs start; mark accepted and start later; not sure
picked: written in
said: "both can hold task or approve"
where: card muster-interview-round-4

## A40 · round 4 · 2026-12-11
asked: Flow 1: how do you see whether your notes were handled?
shown: each note done or not; old and new side by side; both; not sure
picked: old and new versions side by side
where: card muster-interview-round-4

## A41 · round 4 · 2026-12-11
asked: Flow 2: you approve but the merge fails; what happens?
shown: same agent fixes, back only if still flagged; back to my inbox with reason; not sure
picked: written in
said: "same agent fixes along with review from a senior model"
where: card muster-interview-round-4

## A42 · round 4 · 2026-12-11
asked: Flow 3: proof is missing or tests were edited; what does Muster do?
shown: block Approve; rerun tests then ask; warn only; not sure
picked: written in
said: "option shouldn’t appear"
where: card muster-interview-round-4

## A43 · round 4 · 2026-12-11
asked: Flow 4: how do agents get model access?
shown: existing subscriptions; API keys; either per agent; not sure
picked: my existing Claude, Codex and Gemini subscriptions
where: card muster-interview-round-4

## A44 · round 4 · 2026-12-11
asked: Flow 4: a space is slow to start on a patchy network; what do you see?
shown: progress per step, keep working elsewhere; quiet retries; not sure
picked: progress per step, and I can keep working elsewhere
where: card muster-interview-round-4

## A45 · round 4 · 2026-12-11
asked: Dropping a job or closing a space
shown: confirm first; do it and offer Undo; not sure
picked: confirm first
where: card muster-interview-round-4

## A46 · round 4 · 2026-12-11
asked: The planner splits a mission into jobs; before they start
shown: I see the list and press Start; they start at once and I can stop any; not sure
picked: they start at once; I can stop any
where: card muster-interview-round-4

## A47 · round 4 · 2026-12-11
asked: Which events get a system notification in the background?
shown: agent asks; proposal ready; flagged result; stuck or over cap; none
picked: an agent asks me something; a proposal is ready; a flagged result arrives; an agent is stuck or over its cost cap
where: card muster-interview-round-4

## A48 · round 4 · 2026-12-11
asked: First run, before any repo, the Inbox shows
shown: setup steps; the ask bar; not sure
picked: open
where: card muster-interview-round-4

## A49 · round 4 · 2026-12-11
asked: Coming back after hours away, the Inbox also shows
shown: a while-you-were-away line; nothing extra; not sure
picked: nothing extra; just the inbox
where: card muster-interview-round-4

## A50 · round 5 · 2026-12-11
asked: You wrote “option shouldn’t appear” (A42). Which did you mean?
shown: Approve is not shown until proof exists; the result never reaches me without proof
picked: Approve is not shown until proof exists
refines: A42
where: card muster-interview-round-5

## A51 · round 5 · 2026-12-11
asked: You wrote “both can hold task or approve” (A39). Read as: on any proposal I can either hold it, or approve it and its jobs start. Right?
picked: yes
refines: A39
where: card muster-interview-round-5

## A52 · round 5 · 2026-12-11
asked: What does Muster stand for, in your own words?
picked: open
where: card muster-interview-round-5

## A53 · round 5 · 2026-12-11
asked: Pick up to three values
shown: honest; transparent; fast; bold; reliable; in control; calm; crafted; sturdy; no-nonsense; open
picked: reliable; in control; futuristic; polymathic
said: "Futuristic, polymathic"
where: card muster-interview-round-5

## A54 · round 5 · 2026-12-11
asked: Which value ranks first, and second?
picked: first polymathic; second in control
said: "polymathic"
where: card muster-interview-round-5

## A55 · round 5 · 2026-12-11
asked: What must Muster never feel like?
shown: flashy; naggy; toy-like; corporate; magic; cluttered; sluggish
picked: flashy; naggy, always pinging; toy-like; corporate; cluttered; sluggish
where: card muster-interview-round-5

## A56 · round 5 · 2026-12-11
asked: Which is polymathic to you?
shown: A one workbench for every kind of work; B many expert eyes on each result
picked: B · many expert eyes on each result
where: card muster-interview-round-5b

## A57 · round 5 · 2026-12-11
asked: Which is in control to you?
shown: A cockpit, every lever in view; B conductor, quiet until you decide
picked: B · conductor: quiet until you decide
where: card muster-interview-round-5b

## A58 · round 5 · 2026-12-11
asked: Which is reliable to you?
shown: A sealed, every check shown and locked; B steady, the same shape every time
picked: A · sealed: every check shown and locked
where: card muster-interview-round-5b

## A59 · round 5 · 2026-12-11
asked: Which is futuristic to you?
shown: A layered glass and depth (dark ground, translucent panels); B precise instrument, mono, fine grid
picked: A · layered glass and depth
where: card muster-interview-round-5b

## A60 · round 5 · 2026-12-11
asked: Which ranks third?
shown: reliable; futuristic; not sure
picked: futuristic (so reliable ranks fourth)
where: card muster-interview-round-5b

## A61 · round 5 · 2026-12-11
asked: In which moment should Muster feel most polymathic?
shown: reviewing a proposal; judging a result; splitting a mission across 200 agents
picked: splitting a mission across 200 agents
where: card muster-interview-round-5b

## A62 · round 6 · 2026-12-11
asked: Read-back: it stands for polymathic (many expert eyes), in control (quiet conductor), futuristic (layered glass, depth), reliable (sealed checks); never flashy, naggy, toy-like, corporate, cluttered, sluggish. Is this Muster?
picked: yes
where: card muster-interview-round-6

## A63 · round 6 · 2026-12-11
asked: Which voice is Muster's?
shown:
- A expert colleague: "Morning. Three results need you; the security lens flagged one." / "Merged. Tests ran, 212 passed, and the senior review agreed." / "The space didn't start: the network dropped. Retrying, step 2 of 4."
- B quiet conductor: "3 need you." / "Merged." / "Space didn't start. Retry?"
- C sealed record: "3 of 200 flagged · 188 merged · 9 running" / "Merged · 212/212 tests · proof logged" / "Space start failed · network · retry 2/4"
- D mission control: "Fleet steady. Three decisions are waiting on you." / "Change landed on main." / "Space launch interrupted by the network. Relaunching."
expresses: A54, A56 (A); A57 (B); A58 (C); A59, A60 (D)
picked: B · quiet conductor
where: card muster-interview-round-6

## A64 · round 6 · 2026-12-11
asked: Glossary: space, job, mission, result, proposal, proof, agent, project, fleet. Are these Muster's words?
picked: yes, except fleet is called team
said: "make fleet -> team"
where: card muster-interview-round-6

## A65 · round 6 · 2026-12-11
asked: Dates and times
shown: 11 Dec 2026, 14:46; 11 Dec 2026, 2:46 pm; 2026-12-11 14:46; follow my computer
picked: 11 Dec 2026, 2:46 pm
where: card muster-interview-round-6

## A66 · round 6 · 2026-12-11
asked: Cost of a job, shown as
shown: $4.80; £3.80; share of my subscription (3% of today's limit)
picked: a setting that switches between them
said: "Ability to toggle\nbetween in settings"
where: card muster-interview-round-6

## A67 · round 6 · 2026-12-11
asked: The main button on a result
shown: Approve and merge; Merge; Approve
picked: Approve and merge
where: card muster-interview-round-6

## A68 · round 6 · 2026-12-11
asked: The empty inbox says
shown: "Nothing needs you. 188 merged on their own today."; "All clear."; "Nothing needs you. Start a mission?"
picked: "Nothing needs you. Start a mission?"
said: "Nothing should be merging by itself, but all Nothing needs you. Start a mission? is good"
refines: A8 auto-merge (nothing merges by itself; results under the risk threshold no longer merge on their own)
where: card muster-interview-round-6

## A69 · round 6 · 2026-12-11
asked: An error, in the shape "what happened, then what next"
shown: "Couldn't merge: a conflict in billing.ts. Sent back to Claude with a senior review."; "Merge conflict in billing.ts. Claude is fixing it."
picked: written in
said: "merge conflicts should be fixed, find out how infinatary does it and replicate it or adapt it to musters operating principle"
where: card muster-interview-round-6

## A70 · round 7 · 2026-12-11
asked: How should results that are not flagged reach you?
shown: A flagged one by one, then a ready pile approved in one click; B one list by risk, each approved alone
picked: A · flagged one by one, then a ready pile approved in one click
refines: A8 flag rule
where: card muster-interview-round-7

## A71 · round 7 · 2026-12-11
asked: After an agent fixes a conflict, does the result need your Approve and merge again?
shown: no, approval stands if the senior review agrees; only if the fix changed lines beyond the clash; yes always
picked: no: my approval stands if the senior review agrees
where: card muster-interview-round-7

## A72 · round 7 · 2026-12-11
asked: Three words Muster must feel like
shown: expert (A56); quiet (A57); deep (A59); sealed (A58); precise (A57, A58); warm (outside values)
picked: deep; sealed; precise
where: card muster-interview-round-7

## A73 · round 7 · 2026-12-11
asked: Which surface is Muster's? (same inbox, grey, dark ground)
shown: A subtle frosted panels, rgba(255,255,255,.06) fill, rgba(255,255,255,.14) edge, 6 px radius (expresses A59, A55); B deep glass, rgba(255,255,255,.09) fill, rgba(255,255,255,.35) edge, 12 px radius, light orbs (A59); C flat solid panels, #ffffff on #e9e9e9, 4 px (outside values); D Liquid Glass, Apple 2025, rgba(255,255,255,.16) fill, rgba(255,255,255,.55) edge, 18 px
picked: A · subtle frosted panels (fill rgba(255,255,255,.06), edge rgba(255,255,255,.14))
where: card muster-interview-round-7

## A74 · round 7 · 2026-12-11
asked: Slider: calm to lively (1 to 5)
shown: 1 to 5, not sure
picked: 4 · somewhat lively
where: card muster-interview-round-7

## A75 · round 7 · 2026-12-11
asked: Slider: serious to playful (1 to 5)
shown: 1 to 5, not sure
picked: 4 · somewhat playful
where: card muster-interview-round-7

## A76 · round 7 · 2026-12-11
asked: Slider: spare to rich (1 to 5)
shown: 1 to 5, not sure
picked: 3 · middle
where: card muster-interview-round-7

## A77 · round 7 · 2026-12-11
asked: Slider: familiar to unusual (1 to 5)
shown: 1 to 5, not sure
picked: 1 · very familiar
where: card muster-interview-round-7

## A78 · round 7 · 2026-12-11
asked: When something goes right, it should feel
shown: silent, item leaves; small quiet tick; brief glow on the glass
picked: a brief glow on the glass
where: card muster-interview-round-7

## A79 · round 7 · 2026-12-11
asked: When something goes wrong, it should feel
shown: calm and clear: what happened, what next; firm: it stops me
picked: calm and clear: what happened, what next
where: card muster-interview-round-7

## A80 · round 7 · 2026-12-11
asked: Two products whose look you admire; one you dislike
shown: Linear; Raycast; Arc; Apple visionOS; Cursor; Zed; Warp; Infinitary
picked: admire: Linear, Apple visionOS; dislike: open
where: card muster-interview-round-7

## A81 · round 8 · 2026-12-11
asked: Which modes does Muster need?
shown: dark only; light only; both, following my computer
picked: both, following my computer
where: card muster-interview-round-8

## A82 · round 8 · 2026-12-11
asked: Which palette is Muster's? (drawn on dark)
shown: A visionOS: bg #1C1C1E, surface #2C2C2E, text #FFFFFF, muted #AEAEB2, accent #F5F5F7, on accent #1C1C1E, success #30D158, warning #FFD60A, danger #FF6961 (from reference A80); B Linear: bg #08090A, surface #141516, text #F7F8F8, muted #8A8F98, accent #5E6AD2, on #FFFFFF, success #4CB782, warning #F2C94C, danger #EB5757 (from A80); C graphite and amber: #111214, #1C1D20, #ECEDEF, #959AA3, accent #F5A524, on #1A1000, #3DD68C, #FFD166, #FF6B6B (expresses A72, A57); D deep navy and green: #0A1020, #121A2E, #E6EBF5, #8D98AF, accent #2FBF8F, on #04150E, #4ADE80, #FBBF24, #F87171 (A72, A58, A59); E ink and violet: #0E0B1A, #19152B, #EEEAFB, #9C94B8, accent #7A52F0, on #FFFFFF, #34D399, #FBBF24, #F87171 (A72, A74); F warm paper and orange: #F6F3EE, #FFFFFF, #2B2A27, #6B665E, accent #C2410C, on #FFFFFF, #15803D, #A16207, #B91C1C (outside values); G Liquid Glass, Apple 2025: #1E1E20, #2A2A2D, #FFFFFF, #98989D, accent #0A6CFF, on #FFFFFF, #30D158, #FFD60A, #FF6961
picked: A · visionOS (dark): background #1C1C1E, surface #2C2C2E, text #FFFFFF, muted #AEAEB2, accent #F5F5F7, text on accent #1C1C1E, success #30D158, warning #FFD60A, danger #FF6961
where: card muster-interview-round-8

## A83 · round 8 · 2026-12-11
asked: How much of a screen does the accent cover?
shown: one action only; headings and actions; large fills
picked: one action only
where: card muster-interview-round-8

## A84 · round 8 · 2026-12-11
asked: Which typeface is Muster's?
shown: Inter (from A80); SF Pro, -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif (from A80, Apple 2025); Geist (A72, A59); IBM Plex Sans (A72, A58); Space Grotesk (A59, A74); Nunito (outside values)
picked: SF Pro: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif
where: card muster-interview-round-8

## A85 · round 8 · 2026-12-11
asked: Which light palette goes with your dark one?
shown: A white and black: bg #F2F2F7, surface #FFFFFF, text #000000, muted #6C6C70, accent #1C1C1E, on accent #FFFFFF, success #1E7B34, warning #A05A00, danger #D70015 (expresses A82); B soft grey frost: bg #E5E5EA, surface #F7F7FA, text #1C1C1E, muted #636366, accent #1C1C1E, on accent #F5F5F7, success #1E7B34, warning #A05A00, danger #C4001A (A73); C warm paper (outside values); D Liquid Glass light, Apple 2025: bg #ECECF0, surface #FFFFFF, text #000000, muted #6E6E73, accent #0060DF
picked: B · soft grey frost (light): background #E5E5EA, surface #F7F7FA, text #1C1C1E, muted #636366, accent #1C1C1E, text on accent #F5F5F7, success #1E7B34, warning #A05A00, danger #C4001A
where: card muster-interview-round-9

## A86 · round 8 · 2026-12-11
asked: Type size and weight in SF Pro
shown: A body 12 px, heading 15 px semibold; B body 13 px, heading 17 px semibold; C body 15 px, heading 19 px bold
picked: B · body 13 px, heading 17 px semibold (600)
where: card muster-interview-round-9

## A87 · round 9 · 2026-12-11
asked: Which corners?
shown: A soft 6 px (A72); B round 12 px (A80); C pill buttons, 18 px panels (Liquid Glass 2025); D square 0 px (outside values)
picked: A · soft, 6 px
where: card muster-interview-round-9

## A88 · round 9 · 2026-12-11
asked: How dense are lists?
shown: A tight 25 px rows, spacing 4/8/12/16; B medium 32 px rows, spacing 8/12/16/24; C airy 42 px rows, spacing 12/16/24/32
picked: B · medium: 32 px rows, spacing 8 / 12 / 16 / 24
where: card muster-interview-round-9

## A89 · round 9 · 2026-12-11
asked: How are rows separated inside a panel?
shown: A thin lines; B space alone; C fill on the selected row (rgba(255,255,255,.12) on dark)
picked: C · fill on the selected row
where: card muster-interview-round-9

## A90 · round 9 · 2026-12-11
asked: Which button form?
shown: A solid white #F5F5F7, 8 px (A72); B solid pill (A80, Liquid Glass 2025); C frosted glass: fill rgba(255,255,255,.16), hover rgba(255,255,255,.24), pressed rgba(255,255,255,.10), edge rgba(255,255,255,.4), white text, 8 px (A72, A73)
picked: C · frosted glass: fill rgba(255,255,255,.16), hover .24, pressed .10, edge rgba(255,255,255,.4), white text
where: card muster-interview-round-9

## A91 · round 9 · 2026-12-11
asked: How do you move between Inbox, Proposals, Team, Spaces, Code and Planner?
shown: A left sidebar, as Linear (A80); B floating vertical tab bar, as visionOS (A80); C top tabs, as the plan card preview
picked: A · left sidebar, as Linear
where: card muster-interview-round-9

## A92 · round 9 · 2026-12-11
asked: Smallest button or row height
shown: 28 px; 32 px; 36 px
picked: 36 px
where: card muster-interview-round-9

## A93 · round 10 · 2026-12-11
asked: Main button: solid accent on one action, or frosted glass?
shown: A main action solid #F5F5F7, others frosted glass; B all glass, the main one marked by a white edge (#F5F5F7) and bold text
picked: B · all glass; the main one marked by a white edge and bold text
refines: A83 accent use; A90
where: card muster-interview-round-10

## A94 · round 10 · 2026-12-11
asked: Rows are 32 px but targets are 36 px: which wins?
shown: rows grow to 36 px; rows stay 32 px, 36 px applies to buttons only
picked: rows stay 32 px; 36 px applies to buttons only
refines: A92
where: card muster-interview-round-10

## A95 · round 10 · 2026-12-11
asked: How much should move? (approving a result)
shown: A none; B small: fade and 8 px slide, 160 ms, cubic-bezier(0.23,1,0.32,1); C expressive: slide 60 px with scale .96 and spring cubic-bezier(0.34,1.56,0.64,1), 420 ms
picked: C · expressive: slides off with a spring, cubic-bezier(0.34,1.56,0.64,1)
where: card muster-interview-round-10

## A96 · round 10 · 2026-12-11
asked: How fast? (opening a result's detail panel)
shown: 120 ms; 200 ms; 320 ms, ease cubic-bezier(0.23,1,0.32,1)
picked: 320 ms
where: card muster-interview-round-10

## A97 · round 10 · 2026-12-11
asked: How does a press respond?
shown: shrinks to 0.97 for 160 ms; glass darkens only
picked: shrinks to 0.97 for 160 ms
where: card muster-interview-round-10

## A98 · round 10 · 2026-12-11
asked: Which glow on success?
shown: thin white edge glows, 300 ms (0 0 0 1px rgba(255,255,255,.9), 0 0 12px rgba(255,255,255,.35)); panel brightens softly, 600 ms
picked: a thin white edge glows, 300 ms: box-shadow 0 0 0 1px rgba(255,255,255,.9), 0 0 12px rgba(255,255,255,.35)
refines: A78
where: card muster-interview-round-10

## A99 · round 10 · 2026-12-11
asked: Where does a failure show?
shown: a line under the item it belongs to (danger colour); a toast at the bottom
picked: a line under the item it belongs to
where: card muster-interview-round-10

## A100 · round 10 · 2026-12-11
asked: Short wait, 1 to 3 seconds
shown: spinner; skeleton of the content; nothing
picked: skeleton of the content
where: card muster-interview-round-10

## A101 · round 10 · 2026-12-11
asked: Long wait, over 3 seconds
shown: progress steps everywhere; a progress bar with time left
picked: a progress bar with time left
where: card muster-interview-round-10

## A102 · round 10 · 2026-12-11
asked: Under reduced motion, movement becomes
shown: a cut; a short fade
picked: a cut: things appear and leave at once
where: card muster-interview-round-10

## A103 · round 10 · 2026-12-11
asked: Keyboard focus ring
shown: white; system blue #0A84FF; double ring
picked: system blue #0A84FF, 2 px
where: card muster-interview-round-10

## A104 · round 11 · 2026-12-11
asked: Expressive 320 ms motion against never sluggish or flashy: which wins?
shown: keep everywhere; expressive and 320 ms for big moments, presses and hovers stay fast; never sluggish wins
picked: expressive and 320 ms for big moments (a result leaving, a panel opening); presses and hovers stay fast
refines: A95, A96
where: card muster-interview-round-11

## A105 · round 11 · 2026-12-11
asked: Starting a space shows
shown: both: steps with a bar and time left above; steps only; bar only
picked: both: the steps, with a bar and time left above them
refines: A44, A101
where: card muster-interview-round-11

## A106 · round 11 · 2026-12-11
asked: Which font on each platform?
shown: SF Pro on Mac, system font elsewhere; SF Pro on Mac, Inter on Windows and Linux; Inter everywhere
picked: SF Pro on Mac; each system’s own font elsewhere (Segoe UI, Linux default): -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", system-ui, sans-serif
refines: A84
where: card muster-interview-round-11

## A107 · round 11 · 2026-12-11
asked: Which icon style?
shown: A thin outline 1.5 px (A72, A57); B regular outline 2 px (A80); C filled (A72, A58); D duotone (A75); E heavy, square ends (outside values); F SF Symbols, Apple 2025
picked: B · regular outline, 2 px stroke, round caps and joins
where: card muster-interview-round-11

## A108 · round 11 · 2026-12-11
asked: In the sidebar, icons are
shown: with a label; alone with label on hover; with labels, sidebar can collapse to icons only
picked: with labels; the sidebar can collapse to icons only
where: card muster-interview-round-11

## A109 · round 11 · 2026-12-11
asked: Imagery in empty states and first run
shown: words only (A57); small icon (A72); soft abstract glass shapes (A72, A59); friendly illustrations (outside values)
picked: C · soft abstract glass shapes (circles of rgba(255,255,255,.06) and .08 behind the words)
where: card muster-interview-round-11

## A110 · round 11 · 2026-12-11
asked: Does Muster make sounds?
shown: none; soft click on Approve and merge only; only with notifications
picked: only with notifications: a question, a proposal, a flag, a stuck agent
where: card muster-interview-round-11

## A111 · round 11 · 2026-12-11
asked: Logo
shown: wordmark at top of sidebar; leave open, design a logo later as its own task
picked: leave the mark open; design a logo later as its own task
where: card muster-interview-round-11

## A112 · round 12 · 2026-12-11
asked: On the Inbox, your goal is to clear what needs you; the one main action is Approve and merge. Right?
shown: yes; something else
picked: yes
where: card muster-interview-round-12a

## A113 · round 12 · 2026-12-11
asked: Order in the result detail
shown: A why, proof, diff, actions; B actions under title, then why, proof, diff; C proof, why, diff, actions
picked: written in
said: "Just simply explain it, no need to have a structure. Shouldn’t need to see diff, just pr body message which is written like how prs are written here"
refines: A8 item detail (no diff, no structured risk parts)
where: card muster-interview-round-12a

## A114 · round 12 · 2026-12-11
asked: First use, before any repo
shown: setup steps; the ask bar
picked: setup steps: sign in, pick repos, spaces created
refines: A48
where: card muster-interview-round-12a

## A115 · round 12 · 2026-12-11
asked: Partial: proof has not arrived yet
shown: show it with Approve hidden; keep it out of the inbox until proof arrives
picked: keep it out of the inbox until proof arrives
refines: A50
where: card muster-interview-round-12a

## A116 · round 12 · 2026-12-11
asked: Offline
shown: banner, can still decide and approvals send later; banner, deciding waits until back online
picked: a banner; deciding waits until I am back online
where: card muster-interview-round-12a

## A117 · round 12 · 2026-12-11
asked: No access: the GitHub sign-in expired
shown: banner with Sign in again; full sign-in screen
picked: a full sign-in screen until I sign in
where: card muster-interview-round-12a

## A118 · round 12 · 2026-12-11
asked: When the window is narrow, under 900 px
shown: sidebar collapses to icons, list and detail side by side; sidebar collapses and detail opens over list
picked: the sidebar collapses to icons; list and detail stay side by side
where: card muster-interview-round-12a

## A119 · round 12 · 2026-12-11
asked: At the largest text size, long titles
shown: wrap and rows grow; one line ending in …
picked: wrap, and rows grow taller
where: card muster-interview-round-12a

## A120 · round 12 · 2026-12-11
asked: Keys and focus: j/k move, a approve, s send back, d drop, ⇧A approve ready pile, ⌘K ask bar; tab order sidebar → list → detail → actions
shown: yes; not sure
picked: yes
where: card muster-interview-round-12a

## A121 · round 12 · 2026-12-11
asked: Do Team and Spaces follow the Inbox list-and-detail pattern?
shown: yes as drawn; Spaces yes, Team a full-width table
picked: Spaces yes (goal: set up repos and spaces; main action: Add project); Team should be a full-width table instead
where: card muster-interview-round-12a

## A122 · round 12 · 2026-12-11
asked: Inbox preview settings at send
shown: (preview controls)
picked: {"mode":"dark","state":"ideal","order":"b","side":"coll","text":"normal"}
where: card muster-interview-round-12a

## A123 · round 12 · 2026-12-11
asked: How should a result's explanation read?
shown: A headed (Why, What changed, Before, After); B plain paragraphs
picked: A · Headed, as pull requests here: Why, What changed, Before, After (refines: A113)
where: card muster-interview-round-12b

## A124 · round 12 · 2026-12-11
asked: Where does the reason a result was flagged go?
shown: one line above the title (Risk 85); a first sentence
picked: A first sentence: "Flagged: checks still fail after 2 retries."
where: card muster-interview-round-12b

## A125 · round 12 · 2026-12-11
asked: How is proof shown, now results arrive only with proof?
shown: one closing line; not shown
picked: One closing line: "Tests ran: 212 passed."
where: card muster-interview-round-12b

## A126 · round 12 · 2026-12-11
asked: How is the diff reached?
shown: Open in Code link; not reachable
picked: Not shown; an "Open in Code" link reaches it
where: card muster-interview-round-12b

## A127 · round 12 · 2026-12-11
asked: Team columns and filters
shown: as drawn (state, job, agent, project and space, cost, time; filters waits on you, running, stuck, ready; spend today); add Mission column
picked: Yes, as drawn
where: card muster-interview-round-12b

## A128 · round 12 · 2026-12-11
asked: Proposals: goal is pick the right option and shape it with notes. Main action?
shown: approve picked option; send notes
picked: Approve the picked option; its mission's jobs start
where: card muster-interview-round-12b

## A129 · round 12 · 2026-12-11
asked: While the agent revises after notes, the proposal
shown: leaves and returns; stays marked Revising with a progress bar
picked: Stays, marked "Revising", with a progress bar
where: card muster-interview-round-12b

## A130 · round 12 · 2026-12-11
asked: Highlighting a part of a mock-up or diagram that is not text
shown: text only; click the element
picked: Click the element, and it highlights like text
where: card muster-interview-round-12b

## A131 · round 12 · 2026-12-11
asked: Code: goal read an agent's code and leave notes; main action Send notes back
shown: yes as drawn
picked: Yes, as drawn
where: card muster-interview-round-12b

## A132 · round 12 · 2026-12-11
asked: A mission's jobs start at once [A46] or after approving the split [A51]?
shown: A at once; B approve split; by size
picked: Small missions start at once; big ones show the split first (refines: A46, A51)
where: card muster-interview-round-12c

## A133 · round 12 · 2026-12-11
asked: While a mission runs, the Planner shows
shown: tree of jobs; one progress bar per mission with counts
picked: One progress bar per mission, with counts: done, running, waiting on you
where: card muster-interview-round-12c

## A134 · round 12 · 2026-12-11
asked: Ask bar: when the request is a question
shown: agent answers under the bar; becomes a job in the inbox
picked: An agent answers right under the bar
where: card muster-interview-round-12c

## A135 · round 12 · 2026-12-11
asked: Ask bar: when Muster cannot tell the space
shown: asks me to pick; best guess I can change
picked: It asks me to pick, before anything starts (refines: A17)
where: card muster-interview-round-12c

## A136 · round 12 · 2026-12-11
asked: Settings sections
shown: Subscriptions, Spaces, Cost, Notifications and sound, Appearance
picked: Yes, as drawn
where: card muster-interview-round-12c

## A137 · round 12 · 2026-12-11
asked: Dark or light when the app opens
shown: follow the computer, override; dark until switched
picked: Follow the computer's setting; I can override it
where: card muster-interview-round-12c

## A138 · round 12 · 2026-12-11
asked: Coverage: can undecided states reuse the Inbox's answer?
shown: yes
picked: Yes: same loading, error, offline and no-access handling everywhere
where: card muster-interview-round-12c

## A139 · round 13 · 2026-12-11
asked: Top task 1 in the prototype: note on a proposal, then approve an option
shown: did it as expected; not tried; hesitated (write-in)
picked: hesitated
said: "It should stay on proposals after approval"
where: card muster-interview-round-13

## A140 · round 13 · 2026-12-11
asked: Top task 2: clear the inbox
shown: did it as expected; not tried; hesitated
picked: Did it; it went as I expected
where: card muster-interview-round-13

## A141 · round 13 · 2026-12-11
asked: Top task 3: read a result's proof, then Approve and merge
shown: did it as expected; not tried; hesitated
picked: Did it; it went as I expected
where: card muster-interview-round-13

## A142 · round 13 · 2026-12-11
asked: Top task 4: add a project and its spaces
shown: did it as expected; not tried; hesitated
picked: Did it; it went as I expected
where: card muster-interview-round-13

## A143 · round 13 · 2026-12-11
asked: Error prevention conflict: one press merges the whole ready pile (188) vs measure zero unseen bad merges [A26]
shown: keep one press; press then confirm; one project at a time
picked: Keep one press for all of them (confirms A70)
where: card muster-interview-round-13

## A144 · round 13 · 2026-12-11
asked: Visibility of status conflict: a merge's only sign is a 300 ms glow [A98]
shown: keep; add a Merged today count in the sidebar
picked: Also add a Merged today count in the sidebar (refines: A98)
where: card muster-interview-round-13

## A145 · round 13 · 2026-12-11
asked: Where does a big mission start? [A132]
shown: more than 10 jobs; cost over $50; either; not sure
picked: open
where: card muster-interview-round-13

## A146 · round 13 · 2026-12-11
asked: What here is not you?
shown: (free text)
picked: The colours and how the screen and UI feel
said: "The colours and how the screen and UI feel"
where: card muster-interview-round-13

## A147 · round 13 · 2026-12-11
asked: What would you miss if it went?
shown: (free text)
picked: The layout
said: "The layout "
where: card muster-interview-round-13

## A148 · round 13 · 2026-12-11
asked: What should a builder never do to this product?
shown: (free text)
picked: Make it look AI generated; make it look like other IDEs
said: "Make it looks AI generated, make it look like other ides etc "
where: card muster-interview-round-13

## A149 · round 13 · 2026-12-11
asked: Is this Muster?
shown: yes, write the files; not yet, corrections
picked: Yes: this is Muster; write the files
where: card muster-interview-round-13

## A150 · round 13 · 2026-12-11
asked: Prototype state at send
shown: (prototype)
picked: {"mode":"dark","width":"wide","state":"ideal","screen":"planner","done":["merge","inbox"]}
where: card muster-interview-round-13

## A151 · round 13 · 2026-12-11
asked: A146 said the colours and feel are "not you", yet A149 confirmed "this is Muster". Which did you mean?
shown: read it as "what here is you": keep the colours and feel; the colours and feel are not me: ask again
picked: I read the question as "what here is you": the colours and feel are right; keep them
refines: A146 (the colours and feel are what is most the person's own)
where: card muster-interview-round-13b

## A152 · desktop build · 2026-12-11
asked: Which desktop shell draws the window?
picked: Electron: same look everywhere, bigger app
where: card muster-desktop-plan

## A153 · desktop build · 2026-12-11
asked: Where agents' questions appear
picked: In the Inbox: one place to clear, but you go there to answer (refines: A47)
where: card muster-desktop-plan

## A154 · desktop build · 2026-12-11
asked: Add project: one sheet or three steps?
picked: One sheet: fewest clicks toward the 2-minute first run, no room to explain
where: card muster-desktop-plan

## A155 · desktop build · 2026-12-11
asked: Where a merge-conflict fix shows
picked: Team only: the Inbox shows only what needs you, the fix is out of sight (refines: A41)
where: card muster-desktop-plan

## A156 · desktop build · 2026-12-11
asked: How big is a big mission?
picked: More than 10 jobs (answers: A145)
where: card muster-desktop-plan

## A157 · desktop build · 2026-12-11
asked: Where Settings opens from
picked: Sidebar foot: always visible, one more sidebar item
where: card muster-desktop-open-design

## A158 · desktop build · 2026-12-11
asked: Light-mode glass, panel and selected-row fills
picked: Solid surface-light panel, faint dark glass: glass .05, edge .35; selected .10. Hover .09 and pressed .12 are the builder's own steps
where: card muster-desktop-open-design

## A159 · desktop build · 2026-12-11
asked: Notification sound
picked: A short low tick bundled with Muster: quietest, easy to miss (answers: A110)
where: card muster-desktop-open-design

## A160 · desktop build · 2026-12-11
asked: Inbox, no results
picked: Same words as done: "Nothing needs you. Start a mission?"
where: card muster-desktop-open-design

## A161 · desktop build · 2026-12-11
asked: Team, no results (a filter matches no agent)
picked: Keep the table header and show an empty body, no words
where: card muster-desktop-open-design

## A162 · desktop build · 2026-12-11
asked: Team, first use
picked: Soft glass shapes and "No agents yet. Start a mission?"
where: card muster-desktop-open-design

## A163 · desktop build · 2026-12-11
asked: Team, partial (cost or time not known yet)
picked: Show a skeleton bar in that cell until it arrives
where: card muster-desktop-open-design

## A164 · desktop build · 2026-12-11
asked: Team, done (every agent finished)
picked: Replace the table with the Inbox's done words: "Nothing needs you. Start a mission?"
where: card muster-desktop-open-design

## A165 · desktop build · 2026-12-11
asked: Settings, first use and partial (subscriptions)
picked: List only connected ones, with one Add subscription button. Settings has no search, so no results is not built
where: card muster-desktop-open-design

## A166 · desktop build · 2026-12-11
asked: Where a merge-conflict fix and its senior review show
picked: B · Team only: the Inbox shows only what needs you, the fix is out of sight
where: card muster-desktop-plan (question 4)

## A167 · desktop build · 2026-12-11
asked: Where the Send back note is typed
picked: A · The note opens above the buttons; Approve and merge, Send back and Drop stay in one row. Send back opens it, a second press sends, Escape closes it
where: card send-back-note-layout

## A168 · desktop build · 2026-12-11
asked: Team words for a merge-conflict fix and a sent-back result
picked: Written in: "don't need to mention conflicts to user. completed work is presented in the form of prs". So no word mentions a conflict: Team shows Merging while a fix and its review run, a returned result's flag reads "merging needed a fix and ...", and a sent-back result reads Sent back (builder's reading of the answer)
where: card team-state-words
## A169 · spaces build · 2026-12-11
asked: Spaces, no results (the repo search in Add project matches no repo)
picked: "No repos match" and the search text; nothing to press
where: card muster-spaces-open-states

## A170 · spaces build · 2026-12-11
asked: Spaces, partial (some spaces ready, some still starting)
picked: The project shows "2 of 3 spaces ready" and the bar keeps going; ready spaces take work at once
where: card muster-spaces-open-states

## A171 · spaces build · 2026-12-11
asked: Spaces, done (every space of a new project is ready)
picked: Switch to the Inbox at once: fastest to the first agent
where: card muster-spaces-open-states

## A172 · spaces build · 2026-12-11
builder's calls, not asked: Close space closes the highest-numbered idle space, because claiming walks `name/1..N` and a gap would never be used; a project keeps at least one space; Add project gives 1 to 20 spaces, 3 by default; a failed step shows its line with Retry and Remove project; the sign-in screen shows only when a sign-in was held before and gh now says it is gone (never signed in is first use).
where: spaces build


## A173 · desktop build · 2026-12-11
asked: Ask bar, no results (the agent has no answer)
picked: Nothing: the answer area stays closed
where: card muster-ask-planner-open-design

## A174 · desktop build · 2026-12-11
asked: Ask bar, first use
picked: One placeholder: "Ask a question or start a mission"
where: card muster-ask-planner-open-design

## A175 · desktop build · 2026-12-11
asked: Ask bar, partial (a request needs two projects and Muster is sure of only one)
picked: Nothing starts; you pick the project for the unsure part; then both start (refines: A135)
where: card muster-ask-planner-open-design

## A176 · desktop build · 2026-12-11
asked: Planner, first use
picked: Soft glass shapes and "No missions yet. Start one?"
where: card muster-ask-planner-open-design

## A177 · desktop build · 2026-12-11
asked: Planner, partial (some jobs wait for a free space)
picked: The bar's unfilled part is the queue; no fourth count
where: card muster-ask-planner-open-design

## A178 · desktop build · 2026-12-11
asked: Planner, done (every job of a mission has finished)
picked: Leaves the list; its results are in the Inbox and Team
where: card muster-ask-planner-open-design

## A179 · desktop build · 2026-12-11
asked: Where one job is stopped (refines: A132)
picked: In the Planner: a mission's jobs open under its bar, each with Stop
where: card muster-ask-planner-open-design

## A180 · proposals build · 2026-12-11
asked: Proposals layout (three playable layouts, none recommended)
shown: A Columns; B Strip and stage; C Two-up
picked: A · Columns: every option is a column; all visible at once, each thin
where: card proposals-layout

## A181 · proposals build · 2026-12-11
builder's calls, not asked, each open in design/screens/proposals.md:
- Entry: a line starting "Propose" in the ask bar asks an agent for 1 to 4 options, each a mock-up (screens of labelled elements, some linking to another screen) or a diagram (boxes and arrows); the app draws them in its own look, so nothing an agent writes runs in the window.
- Notes: Notes mode (click an element or highlight words opens a note box) and Try it mode (a linked element opens its screen); notes gather under the options and go together with Send notes; only the newest version takes notes.
- Revising: the bar assumes a minute and stops at 90% (no agent reports progress); the text counts the time so far. A revision that fails returns to Ready with its old version and "Revising didn't finish: …".
- Approve needs a pick; when Muster cannot tell the project it asks, as the ask bar does; the chosen option and the notes on it go to the Planner as the request.
- Empty: "No proposals yet. Ask the bar to "Propose …" something."; the sidebar badge counts Ready proposals; a restart turns a stuck Revising back to Ready.
where: proposals build

## A182 · desktop build · 2026-12-11
asked: Layout of Code (the diff, files and notes)
shown: A · Files left, diff right; B · One scroll, notes in the margin; C · One change at a time (playable, none recommended)
picked: A · Files left, diff right: the Inbox's list-and-detail pattern; one file at a time
where: card muster-code-layout

## A183 · desktop build · 2026-12-11
asked: Code typeface and changed-line marks, which DESIGN.md leaves open
shown: monospace with coloured text; monospace with a faint tint; the body font with +/− signs
picked: The body font at 13 px, with +/− signs in success and danger
where: card muster-code-layout

## A184 · desktop build · 2026-12-11
asked: Code, states the design left open (no results, first use, partial, done)
picked: Builder's reading, not asked: with no result open, Code says "Open a result in Code from the Inbox."; a result already decided says "That result isn't in the Inbox any more." with a link back; no first use, partial or done screen of its own. Notes written on a result stay in the window until sent. A note travels to the agent as "path, line n (the line): note"
where: builder's reading of A131, A138

## A185 · outputs build · 2026-12-12
asked: How is a job's output drawn?
shown: A · Lavish-style page inside Muster in a sealed frame; B · open each output in Lavish Editor; C · Muster's own figure blocks, as Proposals
picked: A · Lavish-style page inside Muster: any figure, a look that varies
where: card MUST-37 plan (question 1)
note: this changes A181's rule that nothing an agent writes runs in the window, for outputs only. The frame has no scripts, no network and no reach into Muster; Proposals still draw in Muster's own look.

## A186 · outputs build · 2026-12-12
asked: Where do job outputs appear?
shown: own Outputs screen in the sidebar; a group at the top of the Inbox (none recommended)
picked: Own Outputs screen in the sidebar: a calm Inbox, one more place to check
where: card MUST-37 plan (question 2)

## A187 · outputs build · 2026-12-12
asked: Which further ideas go in, each as its own later change?
picked: Show "Answer", "Change" or "Propose" in the bar before it starts, switchable with one key
where: card MUST-37 plan (question 3); not built in part 1, which starts after it merges
note: open team rows to their output, a recap output, and export to Lavish were not picked.

## A188 · outputs build · 2026-12-12
builder's calls, not asked, each open in design/screens/outputs.md:
- Sidebar: Outputs sits after Proposals (the order the plan card's mock-up showed), with a chart icon and a badge counting outputs not yet marked Got it.
- Page palette: see A191, which replaced the first build's dark-only page.
- Buttons: Got it is the one main button; Ask a follow-up (an Answer job in the same project, words typed first, as Send back asks for a note) and Save as a doc (a Change job; Answer outputs that finished only) are glass.
- Notes on a page's elements and Send notes, drawn on the plan card's mock-up, are not built: see A190.
- States: empty "No outputs yet. Ask the bar something."; loading, error and offline use the Inbox's handling [A138]; a job that failed, was stopped or needs you has a page Muster writes (a three-step track ending in the state, with cost and time).
- Ask bar: an Answer shows a loading line under the bar, then the drawn answer in a small frame with a link to each output of its mission; the person stays on their screen. A mission with any other job also opens the Planner, and each of its Answers still shows under the bar.
- Team's idle view says how many outputs are new instead of hiding them.
- A Propose job in a plan is a task like the others: it brings options to Proposals and its output says they are ready.
where: outputs build

- Review repairs, same build: a job the Planner leaves without a valid label starts nothing and the bar says the answer could not be read; approving a proposal's option always builds; Propose jobs are tasks that count toward the split gate; an Answer job runs in a fresh locked space and its result is checked for any change, ignored files included; the ask bar shows the drawn answer under it with a link to every output of the mission; the Inbox detail links to the output page.

## A189 · outputs build · 2026-12-12
asked: How widely should Muster support read-only Answers in this release?
shown: launch after local checks only (comparison); verified setups only (recommended); build and verify file protection on more setups first
picked: Release sooner with verified setups only
where: card review of MUST-38 (question 1)
note: an Answer starts only where Muster has verified its read-only boundary before it starts; anything else is refused with a visible reason and no agent starts. One setup can launch today, as a candidate: Claude on macOS with an API key in ANTHROPIC_API_KEY, no managed policy file and a clean SDK policy read, and a boundary check that passes just before that Answer; any other setup that passes a check of its own boundary may qualify later, and Claude is not required (the captain's choice). Its program starts inside the system's own sandbox with its home and temporary folders moved into a scratch folder. Tests show the kernel refusing ("Operation not permitted") a write from a shell the program starts to tracked, ignored and shared Git files and to the person's home, with a write to the scratch folder succeeding as the positive control, and refusing (EPERM) a TCP connection to a local listener and to a non-HTTPS port. The profile still allows outbound port 443 on any host and name lookup. Not covered or tested: writes delegated through macOS system services or sent to an HTTPS host, UDP and IPv6 paths, and anything beyond stand-in programs; no real Claude Answer has run, so this is a candidate, not a release-ready setup. Codex needs a check that sees its own sandbox deny a write, so it is refused, as are Gemini and every other platform. A service can still send Claude policy, but it cannot widen what the boundary allows. The routing and Planner calls before an Answer still run; no Answer-role agent starts on a refused setup.

## A190 · outputs build · 2026-12-12
asked: Should you be able to leave a note on a specific figure?
shown: keep general follow-ups only; add figure notes and Send notes (none recommended)
picked: Keep general follow-ups only
where: card review of MUST-38 (question 3)
note: closes the open note in A188; the frame stays sealed and Ask a follow-up carries the person's words back.

## A191 · outputs build · 2026-12-12
asked: Should output pages follow Muster's light and dark appearance?
shown: keep output pages dark in both themes; match output pages to Appearance (none recommended)
picked: Match output pages to Appearance
where: card review of MUST-38 (question 4)
note: replaces the dark-only page in A188. The frame defines the palette as variables for the window's current theme ({colors.neutral} and {colors.surface} in dark; the light values in DESIGN.md), agents are told to use them, Muster's own page is drawn from them, and a change of Appearance draws the frames again. A page that fixes its own colours keeps them.

## A192 · outputs build · 2026-12-12
asked: How should Codex Answers treat a saved sign-in, which is renewed under a lock the person's own Codex session does not share with Muster?
shown: link the saved sign-in as before; refuse Codex Answers unless renewals can coordinate (recommended)
picked: Refuse Codex Answers unless renewals can coordinate
where: card review of MUST-38 (question 2)
note: Codex Answers need an API key in CODEX_API_KEY, which is never renewed. The saved sign-in is not linked or copied into the Answer home; a home that holds a sign-in file Muster did not put there is refused. The refusal is checked with disposable credentials only.

## A193 · intent chip · 2026-12-12
asked: Does the ask bar's chip decide the kind, or only predict it?
shown: decides; predicts; something else (none recommended)
picked: Decides: the chip is your choice. Every job from that line gets that kind, so the Planner only splits it
where: card intent-chip-questions (question 1)
note: so one line from the bar is all Answer, all Change or a Propose; a line the Planner would label as a mix is no longer started from the bar. The chip shows a guess from the words until the person switches it, and the guess is what is sent if they do not.

## A194 · intent chip · 2026-12-12
asked: Which key switches the chip?
shown: Tab; ⌘↓ and ⌘↑; ⌘J; something else (none recommended)
picked: ⌘J, cycling
where: card intent-chip-questions (question 2)
note: cycles Answer, Change, Propose while the bar has focus (Ctrl+J off a Mac); pressing the chip does the same.

## A195 · intent chip · 2026-12-12
asked: Where does the chip sit?
shown: inside the bar before ⌘K; a line under the bar (none recommended)
picked: Inside the bar, right side before ⌘K
where: card intent-chip-questions (question 3)
note: shown only while the bar holds words. A leading @project is ignored when guessing. Builder's call: a rounded pill in the bar's glass look, same text size.

## A196 · free tool · 2026-12-12
asked: Should Muster be released as a free tool, and what should it compete on?
shown: free tool, compete on visibility and trust (recommended); paid tool; free tool, compete on where agents run
picked: Free tool, compete on visibility and trust
said: "i want to release it as a free tool ... we jsut want better visibility and trust than whats available out there" (MUST-41 plan card, free-release step)
where: card MUST-41 plan (record-free-tool step)
note: the standing direction d:d-1lmtib says the same. Muster is free to use, with no billing or plans. Trust is shown as proof on each finished job, not the agent's word.

## A197 · free tool · 2026-12-12
asked: Where do agents run? (refines A4)
shown: A · scrap cloud, keep Docker as an optional local space after the first release (recommended); B · worktrees only, cloud dropped for good; C · keep cloud planned as the first step toward it
picked: A · Scrap cloud; keep Docker as an optional local space after the first release
said: "maybe scrap the idea for cloud agents" (MUST-41 captain words)
where: card MUST-41 plan (cloud question)
note: refines A4. Cloud sandboxes and cloud agents are out of scope; spaces stay local for the first release, and Docker may follow later as an optional local space.

## A198 · changes and proof view · 2026-12-12
asked: Where do changed files and the gate log sit in an Inbox result?
shown: A · after the pull-request text in one scroll; B · three tabs, Description, Changes, Gate log; C · two buttons that slide a panel over the result
picked: B · Three tabs on the result: Description, Changes, Gate log
where: card changes-proof-layout
note: reverses A113 and A126 (the Inbox shows no diff), as the approved free-tool plan asks; the result is still written like a pull request. The gate now keeps its whole output (to the 20,000 characters the run holds), so a result saved before this shows the last 15 lines. Builder's calls, not asked: the first changed file opens by default; the tab choice and fetched changes are kept per result while the window is open.

## A199 · licence · 2026-12-12
asked: Where the licence text shows in Settings
shown: a new Licence section at the foot of Settings; a Licence link at the foot that opens the full text in place of the sections, with a Back control; something else
picked: A Licence link at the foot of Settings that opens the full text in place of the sections, with a Back control
where: card muster-licence-placement
note: Settings keeps its five sections as drawn; the link sits below them and the text is at #settings/licence.

## A200 · spend cap · 2026-12-12
asked: Spend cap that stops runaway agents (part of the free-release plan; refines A11, A47, A66)
picked: A per-job and a per-day cap in Settings; an agent over it is stopped and its result flagged as over its cost cap; where a subscription reports no dollars, tokens are counted
where: card muster-free-release-plan (part 4)
note: builder's calls, not asked. Four caps in Settings under Cost: most one job may cost and most a day may cost, in dollars, and the same two in tokens. Dollars count for an agent that reports a price and tokens for one that does not, so a job is counted in one unit only. Defaults are $5 a job, $50 a day, 2,000,000 tokens a job and 20,000,000 a day; an empty box is no cap. An agent that has crossed a cap never starts its next step (the held-out tester, a code round, a review); an agent that crosses it inside one call cannot be interrupted and is caught when that call ends. A job stopped before it finished waits on the person (Team: Waits on you; Outputs: Flagged: Over its cost cap, with the numbers) and notifies under "An agent is stuck or over its cost cap". A change that finished but crossed a cap keeps its proof and is flagged in the Inbox instead of joining the ready pile. Caps are always entered in dollars and tokens whatever Cost shows, as the allowance and exchange rate already are.

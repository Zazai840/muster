# Filming the Muster intro (one page)

You film only your face. The screen clips are made; the cut adds them around you.

**Setup (5 minutes)**
- Any webcam or phone, landscape (sideways), 1080p, 30 fps, camera at eye level.
- Face a window or put a lamp behind the camera, in front of you. No light behind you.
- Quiet room; turn off fans and notifications. Plain, tidy background.
- Sit so your head and shoulders fill the middle of the frame, with space above your head.
- Eyes on the lens. Put `script.txt` on a screen right under the camera, or use a teleprompter app.

**Record**
1. Read `script.txt` once through, start to finish, in one go: about 58 seconds.
2. Do 2 or 3 full takes. Do not stop for a slip; pause, then repeat the line.
3. Hold still and silent for 2 seconds at the start and end of each take.
4. Say "Muster" like "MUS-ter", the same each time.

**Where you are on screen** (so you know which lines are heard over clips)

| Time | You say | Screen |
|---|---|---|
| 0:00 | Imagine you're the lead engineer... | You, full frame |
| 0:04 | You don't have time to write code... | Diagram, you in a corner circle |
| 0:11 | Well, Muster's similar... | Planner clip |
| 0:22 | You see proposals, progress... | Proposals, then Planner bars |
| 0:29 | Each job runs one agent... | Proposals, one picked, approved |
| 0:39 | Your inbox shows only... | Inbox |
| 0:46 | And nothing merges by itself... | Approve and merge |
| 0:50 | It runs on the Claude, Codex... | Settings |
| 0:55 | That's Muster... | You, then end card |

**Send**: the raw video file of your best take (or all takes), unedited. The cut adds captions.

**Notes for the cut** (not for you)
- Clips are 1920x1080, 30 fps, silent; lengths match the slots above (7, 11, 7, 10, 7, 4, 5, 5 s). Rebuild them with `npm install && CHROME=<chromium path> npm run record` in `video/`.
- Keep the bottom-right 200x200 px of every clip clear for your corner circle. Screens carry an "In design" tag until the app is built.
- End card shows the waitlist button only; pass the sign-up address as `09-endcard.html?url=...` once it exists.

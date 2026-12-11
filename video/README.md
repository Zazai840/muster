# Muster intro video: screen clips

HTML scenes in Muster's look (`../DESIGN.md`, `../design/words.md`) for the 1-minute intro. Each scene is a pure
function of time, so `record.mjs` captures exact frames and encodes 1920x1080, 30 fps H.264 clips into `out/`
(ignored by git) and fails if a clip is not within 0.5 s of its slot in `clips.json`.

    npm install
    CHROME=/path/to/chromium npm run record        # all clips, or pass ids: node record.mjs 05-terminal
    node shot.mjs 06-inbox 2 5.5                   # PNG stills at those seconds, to look without recording

Open any `scenes/*.html` in a browser to watch it play live. The terminal clip reproduces the real `muster status`
format from `src/cli.ts`; the other app screens are mock-ups, tagged "In design". `script.txt` and `FILMING.md` are for filming.

---
name: Muster
colors:
  primary: "#F5F5F7" # [A82]
  neutral: "#1C1C1E" # [A82]
  surface: "#2C2C2E" # [A82]
  on-neutral: "#FFFFFF" # [A82]
  muted: "#AEAEB2" # [A82]
  success: "#30D158" # [A82]
  warning: "#FFD60A" # [A82]
  danger: "#FF6961" # [A82]
  primary-light: "#1C1C1E" # [A85]
  neutral-light: "#E5E5EA" # [A85]
  surface-light: "#F7F7FA" # [A85]
  on-neutral-light: "#1C1C1E" # [A85]
  muted-light: "#636366" # [A85]
  success-light: "#1E7B34" # [A85]
  warning-light: "#A05A00" # [A85]
  danger-light: "#C4001A" # [A85]
  panel-fill: "rgba(255,255,255,.06)" # [A73]
  panel-edge: "rgba(255,255,255,.14)" # [A73]
  row-selected: "rgba(255,255,255,.12)" # [A89]
  glass-fill: "rgba(255,255,255,.16)" # [A90]
  glass-hover: "rgba(255,255,255,.24)" # [A90]
  glass-pressed: "rgba(255,255,255,.10)" # [A90]
  glass-edge: "rgba(255,255,255,.4)" # [A90]
  panel-fill-light: "#F7F7FA" # [A158]
  panel-edge-light: "rgba(0,0,0,.14)" # [A158]
  row-selected-light: "rgba(0,0,0,.10)" # [A158]
  glass-fill-light: "rgba(0,0,0,.05)" # [A158]
  glass-hover-light: "rgba(0,0,0,.09)" # [A158]
  glass-pressed-light: "rgba(0,0,0,.12)" # [A158]
  glass-edge-light: "rgba(0,0,0,.35)" # [A158]
  focus: "#0A84FF" # [A103]
typography:
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", system-ui, sans-serif' # [A106]
    fontSize: 13px # [A86]
  heading:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", system-ui, sans-serif' # [A106]
    fontSize: 17px # [A86]
    fontWeight: 600 # [A86]
rounded:
  md: 6px # [A87]
spacing:
  sm: 8px # [A88]
  md: 12px # [A88]
  lg: 16px # [A88]
  xl: 24px # [A88]
size:
  row: 32px # [A88, A94]
  button: 36px # [A92, A94]
  focus-ring: 2px # [A103]
  icon-stroke: 2px # [A107]
motion:
  spring: "cubic-bezier(0.34,1.56,0.64,1)" # [A95]
  duration-big: 320ms # [A96, A104]
  press-duration: 160ms # [A97]
  press-scale: 0.97 # [A97]
  success-duration: 300ms # [A98]
  success-glow: "0 0 0 1px rgba(255,255,255,.9), 0 0 12px rgba(255,255,255,.35)" # [A98]
  reduced: cut # [A102]
components:
  panel:
    backgroundColor: "{colors.panel-fill}"
    borderColor: "{colors.panel-edge}"
    rounded: "{rounded.md}"
  button:
    backgroundColor: "{colors.glass-fill}"
    hoverColor: "{colors.glass-hover}"
    pressedColor: "{colors.glass-pressed}"
    borderColor: "{colors.glass-edge}"
    textColor: "{colors.on-neutral}"
    height: "{size.button}"
    rounded: "{rounded.md}"
  button-main:
    backgroundColor: "{colors.glass-fill}"
    borderColor: "{colors.primary}"
    fontWeight: bold # [A93]
    height: "{size.button}"
    rounded: "{rounded.md}"
  list-row:
    height: "{size.row}"
    selectedColor: "{colors.row-selected}"
    rounded: "{rounded.md}"
---

## Overview
- Muster feels deep, sealed and precise. [A72]
- Keep the colours and the feel as set here. [A151]
- Futuristic means layered glass and depth: a dark ground with translucent panels. [A59]
- It is somewhat lively, somewhat playful, between spare and rich, and very familiar. [A74, A75, A76, A77]
- Admired looks: Linear and Apple visionOS. [A80]
- Never flashy, naggy, toy-like, corporate, cluttered or sluggish. [A55]

## Colors
- Muster has a dark mode and a light mode; it follows the computer's setting, and the person can override it in Settings. [A81, A137]
- Dark mode uses {colors.neutral} for the page, {colors.surface} for panels, {colors.on-neutral} for text and {colors.muted} for secondary text. [A82]
- Light mode uses {colors.neutral-light}, {colors.surface-light}, {colors.on-neutral-light} and {colors.muted-light} in the same roles. [A85]
- {colors.primary} marks one action only: the main button's edge; light mode uses {colors.primary-light}. [A83, A85, A93]
- Success, warning and danger use {colors.success}, {colors.warning} and {colors.danger}; light mode uses their -light values. [A82, A85]
- Keyboard focus is a {size.focus-ring} ring in {colors.focus}. [A103]
- Light mode panels are the solid {colors.panel-fill-light}; buttons are a faint dark glass, {colors.glass-fill-light} with a {colors.glass-edge-light} edge. The success glow and the empty-state circles turn dark in light mode, since white would not show. [A158]

## Typography
- Mac uses SF Pro; Windows and Linux use the system's own font, through the {typography.body} family stack. [A106]
- Body text is 13 px; headings are 17 px at weight 600. [A86]

## Layout
- Keep the layout: the person would miss it if it went. [A147]
- A left sidebar, as in Linear, moves between Inbox, Proposals, Outputs, Team, Spaces, Code and Planner. [A34, A64, A91, A186]
- Sidebar items carry icons with labels; the sidebar can collapse to icons only. [A108]
- The sidebar shows a Merged today count. Settings is the last item of the sidebar, below it. [A144, A157]
- The ask bar sits on every screen. [A34]
- Inbox and Spaces use a list on the left and the full item on the right. [A8, A121]
- Proposals uses a list on the left and, on the right, the options as equal columns side by side; old and new versions sit side by side inside each column. [A180]
- Team is a full-width table. [A121]
- Under 900 px wide, the sidebar collapses to icons, and list and detail stay side by side. [A118]
- Spacing uses {spacing.sm}, {spacing.md}, {spacing.lg} and {spacing.xl} only. [A88]
- List rows are {size.row} high; rows are separated by a fill on the selected row only, {colors.row-selected}. [A88, A89, A94]
- At the largest text size, long titles wrap and rows grow taller. [A119]

## Elevation & Depth
- Panels are subtle frosted glass: the panel component. [A73]

## Shapes
- Corners are {rounded.md} on panels, rows and buttons. [A73, A87]
- Empty states and first run show soft abstract glass shapes: circles of rgba(255,255,255,.06) and .08 behind the words. [A109]

## Motion
- Big moments, a result leaving and a panel opening, use {motion.spring} over {motion.duration-big}. [A95, A96, A104]
- Presses shrink to {motion.press-scale} over {motion.press-duration}; presses and hovers stay fast. [A97, A104]
- Success is a thin white edge glow, {motion.success-glow}, over {motion.success-duration}. [A78, A98]
- A failure shows as a line under the item it belongs to: calm and clear, what happened and what next. [A79, A99]
- A short wait of 1 to 3 seconds shows a skeleton of the content. [A100]
- A wait over 3 seconds shows a progress bar with time left. [A101]
- Starting a space shows its steps, with a bar and time left above them. [A105]
- Under reduced motion, every movement is a cut. [A102]
- Sound plays only with notifications: a question, a proposal, a flag, a stuck agent. The sound is a short low tick. [A110, A159]

## Icons and Imagery
- Icons are regular outline, {size.icon-stroke} stroke, round caps and joins. [A107]

## Components
- Every button is glass: the button component. [A90, A93]
- The main button on a screen is button-main: a {colors.primary} edge and bold text. [A93]
- Buttons are {size.button} high; that height applies to buttons only. [A92, A94]
- Rows are the list-row component. [A88, A89, A94]

## Outputs
- Outputs uses a list on the left and the page on the right, in a frame with no scripts and no network. Pages follow Appearance: on {colors.neutral} with {colors.surface} panels in dark, on {colors.neutral-light} with {colors.surface-light} panels in light. Got it is the one main button. [A185, A186, A188, A191]

## Code
- Code reads a result's diff: changed files in a list on the left, the picked file's changes on the right, as the Inbox lays out list and detail. Type is the body font; added and removed lines carry a + or − sign in success or danger, with no fill behind them. [A182, A183]

## Do's and Don'ts
- Do keep one main button per screen. [A83, A93]
- Don't make it look AI generated. [A148]
- Don't make it look like other IDEs. [A148]
- Don't ping: notify only for the four events. [A47, A55]

## Open
- The text-on-accent colours: no filled accent remains since all buttons became glass
- A product whose look the person dislikes
- The logo

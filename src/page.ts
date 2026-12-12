/** Every agent whose work reaches the person is asked to end with this; Muster draws what comes back (design/screens/outputs.md). */
export const OUTPUT_BRIEF = `--- Muster: your output page ---
The person reads a visual page of your work before any words. Put one block in your last message, before anything else you were asked to finish with:
<muster-output>
one self-contained HTML fragment
</muster-output>
Figures first: inline SVG diagrams, flows, tables or stat rows. At most one short sentence beside each figure. No scripts, no external files, no links, no network. Colours: page #1C1C1E, panels #2C2C2E, text #FFFFFF, muted text #AEAEB2, good #30D158, caution #FFD60A, bad #FF6961. Never mention merge conflicts.`;

const BLOCK = /<muster-output>([\s\S]*?)<\/muster-output>/i;
/** A page past this size is not drawn; the person gets the page Muster writes instead. */
export const PAGE_CAP = 200_000;

/** Splits an agent's message into its words and its page; the page is null when none came or it is too big. */
export function splitOutput(message: string): { text: string; page: string | null } {
  const m = BLOCK.exec(message);
  if (!m) return { text: message, page: null };
  const page = m[1].trim();
  return { text: message.replace(BLOCK, "").trim(), page: page && page.length <= PAGE_CAP ? page : null };
}

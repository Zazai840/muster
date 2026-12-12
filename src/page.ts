/** Every agent whose work reaches the person is asked to end with this; Muster draws what comes back (design/screens/outputs.md). */
export const OUTPUT_BRIEF = `--- Muster: your output page ---
The person reads a visual page of your work before any words. Put one block in your last message, before anything else you were asked to finish with:
<muster-output>
one self-contained HTML fragment
</muster-output>
Figures first: inline SVG diagrams, flows, tables or stat rows. At most one short sentence beside each figure. No scripts, no external files, no links, no network. Colours: page #1C1C1E, panels #2C2C2E, text #FFFFFF, muted text #AEAEB2, good #30D158, caution #FFD60A, bad #FF6961. Never mention merge conflicts.`;

const BLOCK = /<muster-output>([\s\S]*?)<\/muster-output>/i;
/** A page past this size is not drawn; its words are kept instead. */
export const PAGE_CAP = 200_000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The words of an HTML fragment, scripts and styles dropped, for places that cannot draw a page. */
export function plainText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|tr|figcaption|table|ul|ol)>|<br\s*\/?>/gi, "\n\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e.toLowerCase()] ?? m)))
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A page draws something when it has words or a shape; an empty svg or a lone wrapper draws nothing. */
export function drawsSomething(html: string): boolean {
  return plainText(html) !== "" || /<(rect|circle|ellipse|line|path|polygon|polyline|image|img|table|canvas)\b/i.test(html);
}

/** Splits an agent's message into its words and its page. A block that is too big or draws nothing is not a page: its words stay in the text. */
export function splitOutput(message: string): { text: string; page: string | null } {
  const m = BLOCK.exec(message);
  if (!m) return { text: message, page: null };
  const page = m[1].trim();
  if (page && page.length <= PAGE_CAP && drawsSomething(page)) return { text: message.replace(BLOCK, "").trim(), page };
  return { text: message.replace(BLOCK, plainText(page)).trim(), page: null };
}

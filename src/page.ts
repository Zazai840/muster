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
const codePoint = (n: number, m: string) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m);

/** What the window removes from a page before drawing it (app.js `GONE`); words inside these never reach the person, so they never count as the page. */
const GONE = "script|style|template|iframe|frame|frameset|object|embed|noscript|form|audio|video|portal|head|map";
/** Drawn nowhere, but a figure's title and description say what it means, so they are carried with the words. */
const UNDRAWN = "title|desc";
const dropped = (names: string) => new RegExp(`<(${names})\\b[\\s\\S]*?</\\1\\s*>`, "gi");
const ATTR = /\b(?:aria-label|alt|title)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function decode(text: string): string {
  return text.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? codePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10), m) : (ENTITIES[e.toLowerCase()] ?? m)));
}

/** The words of an HTML fragment as a reader gets them for a follow-up or a document: what the window removes is dropped; figure titles, descriptions and labels (aria-label, alt, title) are kept, in either quote. */
export function plainText(html: string): string {
  return decode(
    html
      .replace(dropped(GONE), " ")
      .replace(/<[^>]*>/g, (tag) => (/^<\/?(?:svg:)?(?:title|desc)\b/i.test(tag) ? "\n" : `${tag} ${[...tag.matchAll(ATTR)].map((m) => m[1] ?? m[2]).join(" ")} `))
      .replace(/<\/(p|div|h[1-6]|li|tr|figcaption|table|ul|ol|text)>|<br\s*\/?>/gi, "\n\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const VOID = new Set(["img", "br", "hr", "input", "meta", "link", "image", "rect", "circle", "ellipse", "line", "path", "polygon", "polyline", "stop", "use"]);
const HIDDEN = /(?:^|\s)hidden(?:\s|=|$)|display\s*[:=]\s*["']?none|visibility\s*[:=]\s*["']?hidden|opacity\s*[:=]\s*["']?0(?![.\d])|font-size\s*:\s*0(?![.\d])/i;
const num = (attrs: string, name: string) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']?\\s*(-?[\\d.]+)`, "i").exec(attrs);
  return m ? Number(m[1]) : null;
};
const has = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']?[^"'\\s]`, "i").test(attrs);

/** Whether a shape has size: a rect needs width and height, a circle a radius, a path its data. */
function sized(tag: string, attrs: string): boolean {
  if (tag === "rect") return (num(attrs, "width") ?? 0) > 0 && (num(attrs, "height") ?? 0) > 0;
  if (tag === "circle") return (num(attrs, "r") ?? 0) > 0;
  if (tag === "ellipse") return (num(attrs, "rx") ?? 0) > 0 && (num(attrs, "ry") ?? 0) > 0;
  if (tag === "path") return has(attrs, "d");
  if (tag === "polygon" || tag === "polyline") return has(attrs, "points");
  return true;
}

/**
 * What a page actually draws: words that are not hidden, shapes with size inside an svg, and data images.
 * Anything the window removes, an element that is hidden, an empty canvas, a zero-size shape or one outside an svg draws nothing.
 */
export function drawsSomething(html: string): boolean {
  const out = { text: "", shapes: 0 };
  const stack: { tag: string; off: boolean }[] = [];
  const off = () => stack.some((e) => e.off);
  const gone = new RegExp(`^(?:${GONE}|${UNDRAWN}|canvas)$`);
  let at = 0;
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)([^>]*)>/gi)) {
    if (!off()) out.text += html.slice(at, m.index);
    at = m.index + m[0].length;
    if (m[0].startsWith("<!--")) continue;
    const tag = m[2].toLowerCase().replace(/^svg:/, "");
    const attrs = m[3];
    if (m[1]) {
      const i = stack.findLastIndex((e) => e.tag === tag);
      if (i >= 0) stack.length = i;
      continue;
    }
    const hidden = gone.test(tag) || HIDDEN.test(attrs);
    if (!off() && !hidden) {
      const inSvg = stack.some((e) => e.tag === "svg") || tag === "svg";
      if (inSvg && /^(?:rect|circle|ellipse|line|path|polygon|polyline)$/.test(tag) && sized(tag, attrs)) out.shapes++;
      if (/^(?:img|image)$/.test(tag) && /\b(?:src|href)\s*=\s*["']\s*data:image\//i.test(attrs)) out.shapes++;
    }
    if (!VOID.has(tag) && !/\/\s*$/.test(attrs)) stack.push({ tag, off: hidden });
  }
  if (!off()) out.text += html.slice(at);
  return out.shapes > 0 || decode(out.text.replace(/<[^>]*>/g, " ")).replace(/[\s\u200b-\u200f\u2060\ufeff]/g, "") !== "";
}

/** Splits an agent's message into its words and its page. A block that is too big or draws nothing is not a page: its words stay in the text. */
export function splitOutput(message: string): { text: string; page: string | null } {
  const m = BLOCK.exec(message);
  if (!m) return { text: message, page: null };
  const page = m[1].trim();
  if (page && page.length <= PAGE_CAP && drawsSomething(page)) return { text: message.replace(BLOCK, "").trim(), page };
  return { text: message.replace(BLOCK, plainText(page)).trim(), page: null };
}

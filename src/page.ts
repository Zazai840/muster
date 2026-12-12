/** Every agent whose work reaches the person is asked to end with this; Muster draws what comes back (design/screens/outputs.md). */
export const OUTPUT_BRIEF = `--- Muster: your output page ---
The person reads a visual page of your work before any words. Put one block in your last message, before anything else you were asked to finish with:
<muster-output>
one self-contained HTML fragment
</muster-output>
Figures first: inline SVG diagrams, flows, tables or stat rows. At most one short sentence beside each figure. No scripts, no external files, no links, no network. For a change, draw its Before and its After as the first two figures (how it looked or worked, then how it does now), and give the check results apart from them. Colours: page #1C1C1E, panels #2C2C2E, text #FFFFFF, muted text #AEAEB2, good #30D158, caution #FFD60A, bad #FF6961. Never mention merge conflicts.`;

const BLOCK = /<muster-output>([\s\S]*?)<\/muster-output>/i;
/** A page past this size is not drawn; its words are kept instead. */
export const PAGE_CAP = 200_000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const codePoint = (n: number, m: string) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m);

/** What the window removes from a page before drawing it (app.js `GONE`); words inside these never reach the person, so they never count as the page. */
const GONE = "script|style|template|iframe|frame|frameset|object|embed|noscript|form|audio|video|portal|head|map";
/** Never drawn, but a figure's title and description say what it means, so the readable text keeps them. */
const UNDRAWN = "title|desc";
/** Shapes in these are definitions, not drawings. */
const DEFS = "defs|symbol|clippath|mask|pattern|marker|lineargradient|radialgradient|filter";
const ATTR = /\b(?:aria-label|alt|title)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function decode(text: string): string {
  return text.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? codePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10), m) : (ENTITIES[e.toLowerCase()] ?? m)));
}

const VOID = new Set(["img", "br", "hr", "input", "meta", "link", "image", "rect", "circle", "ellipse", "line", "path", "polygon", "polyline", "stop", "use"]);
const BLOCK_END = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "figcaption", "table", "ul", "ol", "text"]);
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
 * One pass over a fragment, skipping what the window removes and what is hidden. With `labels`, figure titles, descriptions and labels
 * (aria-label, alt, title, either quote) are read too: that is the page's meaning for a reader. Without, only what is drawn is counted.
 */
function walk(html: string, labels: boolean): { text: string; shapes: number } {
  const out = { text: "", shapes: 0 };
  const stack: { tag: string; off: boolean; defs: boolean }[] = [];
  const off = () => stack.some((e) => e.off);
  const gone = new RegExp(`^(?:${GONE}|canvas${labels ? "" : `|${UNDRAWN}`})$`);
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
      if (labels && !off() && (BLOCK_END.has(tag) || tag === "title" || tag === "desc")) out.text += "\n\n";
      continue;
    }
    const hidden = gone.test(tag) || HIDDEN.test(attrs) || (tag === "svg" && (num(attrs, "width") === 0 || num(attrs, "height") === 0));
    if (!off() && !hidden) {
      if (labels) out.text += ` ${[...attrs.matchAll(ATTR)].map((x) => x[1] ?? x[2]).join(" ")} `;
      const inDefs = stack.some((e) => e.defs) || new RegExp(`^(?:${DEFS})$`).test(tag);
      const inSvg = stack.some((e) => e.tag === "svg") || tag === "svg";
      if (!inDefs && inSvg && /^(?:rect|circle|ellipse|line|path|polygon|polyline)$/.test(tag) && sized(tag, attrs)) out.shapes++;
      if (!inDefs && /^(?:img|image)$/.test(tag) && /\b(?:src|href)\s*=\s*["']\s*data:image\//i.test(attrs)) out.shapes++;
      if (labels && tag === "br") out.text += "\n\n";
    }
    if (!VOID.has(tag) && !/\/\s*$/.test(attrs)) stack.push({ tag, off: hidden, defs: new RegExp(`^(?:${DEFS})$`).test(tag) });
  }
  if (!off()) out.text += html.slice(at);
  return out;
}

/** The words of an HTML fragment as a reader gets them for a follow-up or a document: hidden and removed content is left out, figure meaning is kept. */
export function plainText(html: string): string {
  return decode(walk(html, true).text.replace(/<[^>]*>/g, " "))
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * A coarse test, not a renderer: a page counts as drawing something when it has words or a shape with size outside hidden, removed and definition content.
 * Anything it cannot know (a stylesheet may still hide words) is why the window always keeps the answer's words readable beside the frame.
 */
export function drawsSomething(html: string): boolean {
  const r = walk(html, false);
  return r.shapes > 0 || decode(r.text.replace(/<[^>]*>/g, " ")).replace(/[\s​-‏⁠﻿]/g, "") !== "";
}

/** Splits an agent's message into its words and its page. A block that is too big or draws nothing is not a page: its words stay in the text. */
export function splitOutput(message: string): { text: string; page: string | null } {
  const m = BLOCK.exec(message);
  if (!m) return { text: message, page: null };
  const page = m[1].trim();
  if (page && page.length <= PAGE_CAP && drawsSomething(page)) return { text: message.replace(BLOCK, "").trim(), page };
  return { text: message.replace(BLOCK, plainText(page)).trim(), page: null };
}

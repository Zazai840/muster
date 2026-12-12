/** Every agent whose work reaches the person is asked to end with this; Muster draws what comes back (design/screens/outputs.md). */
export const OUTPUT_BRIEF = `--- Muster: your output page ---
The person reads a visual page of your work before any words. Put one block in your last message, before anything else you were asked to finish with:
<muster-output>
one self-contained HTML fragment
</muster-output>
Figures first: inline SVG diagrams, flows, tables or stat rows. At most one short sentence beside each figure. No scripts, no external files, no links, no network. For a change, draw its Before and its After as the first two figures (how it looked or worked, then how it does now), and give the check results apart from them. Say each figure's relationships in words in its aria-label (for example "Ask leads to Plan, Plan leads to Work"). Colours follow the person's light or dark window, so use these variables and no fixed colour: var(--page) background, var(--panel) panels, var(--text) text, var(--muted) muted text, var(--good), var(--caution), var(--bad). Set them in a style attribute or a <style> block (style="fill:var(--panel)"), because a fill="..." attribute cannot read a variable. Never mention merge conflicts.`;

const OPEN = /<muster-output>/i, CLOSE = /<\/muster-output>/i;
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
/** Input past this is not read when judging or extracting a page. */
const WALK_CAP = 500_000;
/** The longest a tag is read to be when a quoted ">" stretches it. */
const TAG_CAP = 5000;
/** The quote character of an attribute value still open at the end of a tag's text, or null. */
const unclosed = (attrs: string): string | null => {
  let q: string | null = null;
  for (const m of attrs.matchAll(/=\s*(?:"[^"]*"|'[^']*'|(["'])[^]*$)/g)) q = m[1] ?? null;
  return q;
};
const ATTR = /\b(?:aria-label|alt|title)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function decode(text: string): string {
  return text.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? codePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10), m) : (ENTITIES[e.toLowerCase()] ?? m)));
}

// An attribute value as the HTML parser reads it. `unsure` marks a reference this reader cannot resolve
// exactly (a named entity beyond the five core ones, a semicolon-less name, a remapped numeric code), so the
// caller keeps the drawing instead of judging a value it cannot know.
function attrValue(raw: string): { text: string; unsure: boolean } {
  const core: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", AMP: "&", LT: "<", GT: ">", QUOT: '"' };
  let unsure = false;
  const text = raw.replace(/&(#x[\da-f]+;?|#\d+;?|[a-z][a-z\d]*;?)/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!(n >= 1 && n <= 0x10ffff) || (n >= 0x80 && n <= 0x9f) || (n >= 0xd800 && n <= 0xdfff)) { unsure = true; return m; }
      return String.fromCodePoint(n);
    }
    const c = e.endsWith(";") ? core[e.slice(0, -1)] : undefined;
    if (c === undefined) unsure = true;
    return c ?? m;
  });
  return { text, unsure };
}

const VOID = new Set(["img", "br", "hr", "input", "meta", "link", "image", "rect", "circle", "ellipse", "line", "path", "polygon", "polyline", "stop", "use"]);
const BLOCK_END = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "figcaption", "table", "ul", "ol", "text"]);
const HIDDEN = /(?:^|\s)hidden(?:\s|=|$)|display\s*[:=]\s*["']?none|visibility\s*[:=]\s*["']?hidden|opacity\s*[:=]\s*["']?0(?![.\d])|font-size\s*:\s*0(?![.\d])/i;
const num = (attrs: string, name: string) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']?\\s*(-?[\\d.]+)`, "i").exec(attrs);
  return m ? Number(m[1]) : null;
};
const has = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']?[^"'\\s]`, "i").test(attrs);

const GEOMETRY = /(?:^|[;\s])(?:width|height|r|rx|ry|d|points|x1|x2|y1|y2)\s*:/i;
type Rules = { any: boolean; names: Set<string>; attrs: Map<string, Set<string> | true> };

/**
 * Whether a nested selector can match the enclosing element itself: in some comma-separated part, the last compound has `&`, or an `:is()` / `:where()` whose own selector list can.
 * `& .q` and `& > .q` only match descendants; `.legend:not(.a .b) .swatch` ends in a different element; `:not(&)` and `:has(&)` do not select the element itself.
 * One pass: each character is read once, and arguments nested past depth 3 are skipped by counting parentheses, never by recursing.
 */
/** The index just past an attribute selector that starts at `i` (`[`), so a quoted value holding spaces, commas or brackets is never read as selector syntax. */
function pastAttr(sel: string, i: number): number {
  let q = "";
  for (; i < sel.length; i++) {
    const ch = sel[i];
    if (q) { if (ch === q) q = ""; } else if (ch === '"' || ch === "'") q = ch; else if (ch === "]") return i + 1;
  }
  return i;
}

function matchesSelf(sel: string): boolean {
  let i = 0;
  const list = (depth: number): boolean => {
    // `moved` is set by a combinator after a compound and takes effect at the next character of the selector, so trailing space leaves the last compound as it was.
    let any = false, self = false, seen = false, moved = false, ident = "";
    for (; i < sel.length; i++) {
      const ch = sel[i];
      if (ch === ")") return any || self;
      if (ch === "[") { if (moved) { self = false; seen = false; } moved = false; seen = true; i = pastAttr(sel, i) - 1; continue; }
      if (/[\s>+~]/.test(ch)) { moved ||= seen; ident = ""; continue; }
      if (moved && ch !== ",") { self = false; seen = false; }
      moved = false;
      if (ch === ",") { any ||= self; self = false; seen = false; ident = ""; }
      else if (ch === "(") {
        i++;
        if (depth < 3) { const inner = list(depth + 1); if (/^(?:is|where)$/i.test(ident) && inner) self = true; }
        else for (let d = 1; i < sel.length && d; i++) d += sel[i] === "(" ? 1 : sel[i] === ")" ? -1 : 0;
        if (depth >= 3) i--;
        seen = true; ident = "";
      } else { seen = true; if (ch === "&") self = true; if (ch === ":") ident = ""; else if (/[\w-]/.test(ch)) ident += ch; }
    }
    return any || self;
  };
  return list(0);
}

/** The part of a selector that names the element a rule sizes: each list item's last compound, with `:not()`, `:has()` and other functions dropped (`:is()` and `:where()` kept), so an ancestor, a sibling or an excluded name is never credited. */
function subject(sel: string, level = 0): string {
  let out = "", cur = "", depth = 0, moved = false;
  const start = () => { if (moved && !depth) { cur = ""; moved = false; } };
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === "[") { start(); const j = pastAttr(sel, i); cur += sel.slice(i, j); i = j - 1; continue; }
    if (ch === ":") {
      const m = /^:{1,2}([\w-]+)\(/.exec(sel.slice(i, i + 40));
      if (m) {
        let d = 0, j = i + m[0].length - 1;
        for (; j < sel.length; j++) { if (sel[j] === "(") d++; else if (sel[j] === ")" && --d === 0) break; }
        start();
        // :is() and :where() are read the same way as the whole selector, so a name in an ancestor position inside them is not credited either.
        // Past three levels the arguments are credited whole: a few extra names keep a drawing, and the work stays one pass per level.
        if (/^(?:is|where|matches)$/i.test(m[1])) { const args = sel.slice(i + m[0].length, j); cur += " " + (level < 3 ? subject(args, level + 1) : args) + " "; }
        i = j; continue;
      }
    }
    if (ch === "(") depth++; else if (ch === ")") depth = Math.max(0, depth - 1);
    if (!depth && ch === ",") { out += " " + cur; cur = ""; moved = false; continue; }
    if (!depth && /[\s>+~]/.test(ch)) { moved = true; continue; }
    start();
    cur += ch;
  }
  return out + " " + cur;
}

/**
 * What the page's stylesheets can size, read once in a single pass: the names (tags, `.class`, `#id`) in the selectors of rules that set a geometry property.
 * `any` is set by a universal selector of such a rule; `attrs` holds each attribute its attribute selectors test: the exact values an `[a=v]` accepts, or true when any value may match. null when the page has no stylesheet. A rule that only sets colour sizes nothing.
 */
function rulesOf(html: string): Rules | null {
  if (!/<style\b/i.test(html)) return null;
  const r: Rules = { any: false, names: new Set(), attrs: new Map() };
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)(?:<\/style>|$)/gi)) {
    const css = m[1].replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ");
    // Each open block keeps its selector and whether its own declarations, either side of a nested rule, set geometry; every span is read once.
    const open: { sel: string; geo: boolean }[] = [];
    let chunk = 0;
    // An attribute selector credits only a shape carrying that attribute, with the value when it is a plain `=`.
    const name = (sel: string) => { for (const t of sel.matchAll(/\[\s*([\w:-]+)(?:"[^"]*"|'[^']*'|[^\]"'])*\]?|([.#]?)([\w-]+)|\*/g)) { if (t[1]) { const k = t[1].toLowerCase(), v = /^\[\s*[\w:-]+\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*\]?$/.exec(t[0]), had = r.attrs.get(k); if (!v) r.attrs.set(k, true); else if (had !== true) { const w = v[1] ?? v[2] ?? v[3]; if (w.includes("\\")) r.attrs.set(k, true); else r.attrs.set(k, (had ?? new Set<string>()).add(w)); } } else if (t[3]) r.names.add(`${t[2]}${t[3].toLowerCase()}`); else r.any = true; } };
    for (let i = 0; i < css.length; i++) {
      const c = css.charCodeAt(i);
      if (c === 123) {
        const head = css.slice(chunk, i), cut = head.lastIndexOf(";") + 1;
        // What precedes a nested rule's selector is the enclosing block's own declarations.
        if (open.length && cut && GEOMETRY.test(head.slice(0, cut))) open[open.length - 1].geo = true;
        open.push({ sel: head.slice(cut), geo: false });
        chunk = i + 1;
      } else if (c === 125) {
        const o = open.pop();
        if (o && (o.geo || GEOMETRY.test(css.slice(chunk, i)))) {
          // A conditional or other at-rule has no elements of its own: inside a rule, what it sets applies to that rule's element; at the top level its inner rules name themselves.
          if (o.sel.trim().startsWith("@")) { if (open.length) open[open.length - 1].geo = true; chunk = i + 1; continue; }
          name(subject(o.sel));
          // A nested selector whose last compound is `&` (`&`, `&:hover`, `.q &`) can match the enclosing shape itself, so its geometry may size that shape; `& .q` and `& > .q` only match descendants.
          if (open.length && matchesSelf(o.sel)) open[open.length - 1].geo = true;
        }
        chunk = i + 1;
      }
    }
  }
  return r;
}

const attr = (attrs: string, name: string) => { const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:["']([^"']*)|([^\\s"'>]+))`, "i").exec(attrs); return m ? (m[1] ?? m[2]).toLowerCase() : ""; };

/** Whether a rule that sets geometry could match this shape: its tag, a class or the id it carries (quoted or not), an attribute it carries that a selector tests, or any universal selector. */
function selects(r: Rules, tag: string, attrs: string): boolean {
  if (r.any || r.names.has(tag)) return true;
  const id = attr(attrs, "id");
  // Names are read from the attribute list itself, so a word inside another attribute's value is not an attribute.
  if (r.attrs.size) for (const m of attrs.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) { const want = r.attrs.get(m[1].toLowerCase()), v = attrValue(m[2] ?? m[3] ?? m[4] ?? ""); if (want === true || (want && (v.unsure || want.has(v.text)))) return true; }
  return (!!id && r.names.has(`#${id}`)) || attr(attrs, "class").split(/\s+/).some((c) => c && r.names.has(`.${c}`));
}

/** How sure a shape is to have size: 2 when its own attributes give it (a rect needs width and height, a circle a radius, a path its data), 1 when only a style attribute may, or a class or id may and the page has a stylesheet (the stylesheet is the browser's to apply; with none, a class or id sizes nothing), 0 when nothing can. */
function sized(tag: string, attrs: string, rules: Rules | null): 0 | 1 | 2 {
  const own = tag === "rect" ? (num(attrs, "width") ?? 0) > 0 && (num(attrs, "height") ?? 0) > 0
    : tag === "circle" ? (num(attrs, "r") ?? 0) > 0
    : tag === "ellipse" ? (num(attrs, "rx") ?? 0) > 0 && (num(attrs, "ry") ?? 0) > 0
    : tag === "path" ? has(attrs, "d")
    : tag === "polygon" || tag === "polyline" ? has(attrs, "points")
    : true;
  return own ? 2 : has(attrs, "style") || (rules !== null && selects(rules, tag, attrs)) ? 1 : 0;
}

/**
 * One pass over a fragment, skipping what the window removes and what is hidden by attribute or inline style; the page's stylesheet is read only for shapes that may have geometry, never for visibility.
 * With `labels`, figure titles, descriptions and labels (aria-label, alt, title, either quote) are read too: that is the page's meaning for a reader.
 * Without, only what is drawn is counted. Work is linear: ancestor facts are counters, and input past `WALK_CAP` is not read.
 */
function walk(html: string, labels: boolean, only = false): { text: string; shapes: number; maybe: number } {
  html = html.slice(0, WALK_CAP);
  // A tag needs a closing ">" after it, so nothing past the last one is a tag: each opening is then matched once, never searched for to the end of the input.
  const end = html.lastIndexOf(">") + 1;
  let tail = html.slice(end).replace(/<!--[\s\S]*$/, "");
  html = html.slice(0, end);
  const out = { text: "", shapes: 0, maybe: 0 };
  // Shapes are counted only when the page is read for drawing; reading it for words skips the stylesheet.
  const rules = labels ? null : rulesOf(html);
  let metaN = 0;
  const stack: { tag: string; off: boolean; defs: boolean; svg: boolean; meta: boolean }[] = [];
  let offN = 0, defsN = 0, svgN = 0;
  const ids = new Set<string>(), uses: string[] = [];
  const gone = new RegExp(`^(?:${GONE}|canvas${labels ? "" : `|${UNDRAWN}`})$`);
  const isDefs = new RegExp(`^(?:${DEFS})$`);
  const open = new Map<string, number>();
  const pop = () => { const e = stack.pop()!; open.set(e.tag, open.get(e.tag)! - 1); offN -= +e.off; defsN -= +e.defs; svgN -= +e.svg; metaN -= +e.meta; };
  let at = 0;
  const re = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)([^>]*)>/gi;
  for (let m: RegExpExecArray | null; (m = re.exec(html)); ) {
    if (!offN && (!only || metaN)) out.text += html.slice(at, m.index);
    let attrs = m[3] ?? "";
    // A ">" inside a quoted attribute value ends the match early: read on to the closing quote and the next ">" (within a tag's own length) so the value stays whole.
    for (let q = unclosed(attrs), tries = 0; q && tries < 8; q = unclosed(attrs), tries++) {
      const close = html.indexOf(q, re.lastIndex), gt = close < 0 ? -1 : html.indexOf(">", close);
      if (gt < 0 || gt - m.index > TAG_CAP) break;
      attrs += html.slice(re.lastIndex - 1, gt);
      re.lastIndex = gt + 1;
      m[0] = html.slice(m.index, gt + 1);
    }
    at = m.index + m[0].length;
    if (m[0].startsWith("<!--")) { if (!/-->$/.test(m[0])) tail = ""; continue; }
    const tag = m[2].toLowerCase().replace(/^svg:/, "");
    if (m[1]) {
      const i = open.get(tag) ? stack.findLastIndex((e) => e.tag === tag) : -1;
      if (i >= 0) while (stack.length > i) pop();
      if (labels && !offN && (BLOCK_END.has(tag) || tag === "title" || tag === "desc")) out.text += "\n\n";
      continue;
    }
    const id = /\bid\s*=\s*["']([^"']*)/i.exec(attrs)?.[1].toLowerCase();
    if (id && !offN) ids.add(id);
    const hidden = gone.test(tag) || HIDDEN.test(attrs) || (tag === "svg" && (num(attrs, "width") === 0 || num(attrs, "height") === 0));
    if (!offN && !hidden) {
      if (labels) out.text += ` ${[...attrs.matchAll(ATTR)].map((x) => (x[1] ?? x[2]).replace(/</g, "&lt;").replace(/>/g, "&gt;")).join(" ")} `;
      const drawable = !defsN && !isDefs.test(tag);
      const inSvg = svgN > 0 || tag === "svg";
      if (drawable && inSvg && /^(?:rect|circle|ellipse|line|path|polygon|polyline)$/.test(tag)) { const z = sized(tag, attrs, rules); if (z === 2) out.shapes++; else if (z === 1) out.maybe++; }
      // A local reference (`<use href="#shape">`) draws what it points at, which the window allows.
      if (drawable && inSvg && tag === "use") { const to = /\b(?:xlink:)?href\s*=\s*["']#([\w-]+)/i.exec(attrs)?.[1]; if (to) uses.push(to.toLowerCase()); }
      if (drawable && /^(?:img|image)$/.test(tag) && /\b(?:src|href)\s*=\s*["']\s*data:image\//i.test(attrs)) out.shapes++;
      if (labels && tag === "br") out.text += "\n\n";
    }
    if (!VOID.has(tag) && !/\/\s*$/.test(attrs)) {
      const e = { tag, off: hidden, defs: isDefs.test(tag), svg: tag === "svg", meta: labels && (tag === "title" || tag === "desc") };
      stack.push(e);
      open.set(tag, (open.get(tag) ?? 0) + 1);
      offN += +e.off; defsN += +e.defs; svgN += +e.svg; metaN += +e.meta;
    }
  }
  if (!offN && !only) out.text += html.slice(at) + tail;
  // A reference draws only what it points at: one to nothing in this fragment draws nothing.
  out.shapes += uses.filter((u) => ids.has(u)).length;
  return out;
}

/** The words of an HTML fragment as a reader gets them for a follow-up or a document: content hidden or removed by an attribute is left out and figure meaning is kept; a stylesheet's hiding is not judged here, so every word a page may show stays. */
export function plainText(html: string, labelsOnly = false): string {
  return decode(walk(html, true, labelsOnly).text.replace(/<[^<>]*>/g, " "))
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
  return drawing(html).some;
}

/** Both drawing verdicts from one pass over the page: `some` is drawsSomething, `surely` is drawsSurely. */
export function drawing(html: string): { some: boolean; surely: boolean } {
  // The stylesheet is used only to see whether a rule could give a shape geometry; whether it wins the cascade or hides anything is the browser's to say, so a page is never dropped on that guess.
  const r = walk(html, false);
  const words = decode(r.text.replace(/<[^<>]*>/g, " ")).replace(/[\s​-‏⁠﻿]/g, "") !== "";
  return { some: r.shapes > 0 || r.maybe > 0 || words, surely: r.shapes > 0 || words };
}

/** Splits an agent's message into its words and its page. A block that is too big or draws nothing is not a page: its words stay in the text. */
export function splitOutput(message: string): { text: string; page: string | null } {
  // The first opening and the first closing after it, each found once: a message of unfinished openings is never searched from every one of them.
  const open = OPEN.exec(message);
  if (!open) return { text: message, page: null };
  const from = open.index + open[0].length, close = CLOSE.exec(message.slice(from));
  if (!close) return { text: message, page: null };
  const page = message.slice(from, from + close.index).trim(), before = message.slice(0, open.index), after = message.slice(from + close.index + close[0].length);
  if (page && page.length <= PAGE_CAP && drawsSomething(page)) return { text: (before + after).trim(), page };
  return { text: (before + plainText(page) + after).trim(), page: null };
}

/** Whether the server can say the page paints: words, or a shape its own attributes size. A shape sized only by a class, id or style may paint nothing, so such a page's words are shown open beside it. */
export function drawsSurely(html: string): boolean {
  return drawing(html).surely;
}

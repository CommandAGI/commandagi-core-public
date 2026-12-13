/**
 * DECK RICH TEXT — the structured content of a text element, and the inline-HTML INGEST path.
 *
 * ## Why content and layout are split
 *
 * When each backend decides line breaks (pdf-lib against Helvetica metrics, pptxgenjs through
 * PowerPoint's layout engine, the browser through the DOM), the same deck breaks its lines in three
 * places. So the split here is deliberate and it is the whole point of this file:
 *
 *   • CONTENT is deck semantics and stays ours — paragraphs, runs, bullets, links, per-run styling.
 *     `parseInlineHtml` still exists, because a `contentEditable` produces HTML and that is real deck
 *     input. It is an IMPORTER.
 *   • LAYOUT is not ours. A {@link RichText} becomes styled runs and goes into `layoutText()` from
 *     `@commandagi/2d-core/text`; the resulting `TextLayoutPlan` is what every backend consumes.
 *     Nothing in this file measures a glyph or breaks a line.
 *
 * ## Colours stay as authored
 *
 * A run's `color` is the CSS string the author wrote. It is NOT normalized here: a table of 23 named
 * colours resolves everything else (`cornflowerblue` included) to opaque black with nothing in the log.
 * Parsing happens once, in the scene compiler, through `parseCssColor`, which
 * returns `null` for input it does not understand so the compiler can REPORT it.
 */

/** One styled inline span. Absent fields inherit from the element (and, through it, the theme). */
export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** A CSS colour AS AUTHORED — parsed by the scene compiler, never here. */
  color?: string;
  /** Per-run em size in slide units, overriding the element's. */
  sizePx?: number;
  /** Per-run family stack, overriding the element's (and the theme's). */
  fontFamily?: string;
  /** An absolute href — carried to PDF/PPTX/HTML link annotations through the layout plan's style. */
  link?: string;
}

export type BulletKind = "none" | "disc" | "number";

/** A paragraph: one block of runs. Paragraphs stack top→bottom inside the element's box. */
export interface TextParagraph {
  runs: TextRun[];
  /** Indent depth for a list item. 0 (or absent) is not a list item. */
  listLevel?: number;
  bullet?: BulletKind;
}

/** The content of a text element. Always at least one paragraph, possibly empty. */
export interface RichText {
  paragraphs: TextParagraph[];
}

export const emptyRichText = (): RichText => ({ paragraphs: [{ runs: [] }] });

export function richTextFromPlain(text: string): RichText {
  return {
    paragraphs: text.split("\n").map((line) => ({ runs: line ? [{ text: line }] : [] })),
  };
}

/** The accessibility / search text: paragraphs joined by newlines. */
export function plainText(rt: RichText): string {
  return rt.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n");
}

export function isRichText(v: unknown): v is RichText {
  return !!v && typeof v === "object" && Array.isArray((v as RichText).paragraphs);
}

// ── inline HTML → RichText (INGEST ONLY) ──────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
  "#34": '"',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, e: string) => {
    if (e[0] === "#") {
      const code =
        e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? whole;
  });
}

type RunStyle = Omit<TextRun, "text">;

/** Read the run-relevant declarations out of a `style="…"` attribute (and legacy `<font color>`). */
function styleAttr(tag: string, base: RunStyle): RunStyle {
  const s: RunStyle = { ...base };
  const style =
    tag.match(/style\s*=\s*"([^"]*)"/i)?.[1] ?? tag.match(/style\s*=\s*'([^']*)'/i)?.[1];
  if (style) {
    const color = style.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i)?.[1];
    if (color) s.color = color.trim();
    const fw = style
      .match(/font-weight\s*:\s*([^;]+)/i)?.[1]
      ?.trim()
      .toLowerCase();
    if (fw && (fw === "bold" || fw === "bolder" || Number(fw) >= 600)) s.bold = true;
    if (fw === "normal" || Number(fw) === 400) s.bold = false;
    if (/font-style\s*:\s*italic/i.test(style)) s.italic = true;
    if (/text-decoration[^;]*underline/i.test(style)) s.underline = true;
    if (/text-decoration[^;]*line-through/i.test(style)) s.strike = true;
    const fs = style.match(/font-size\s*:\s*([\d.]+)(px|pt)?/i);
    if (fs)
      s.sizePx =
        fs[2]?.toLowerCase() === "pt" ? parseFloat(fs[1]!) * (96 / 72) : parseFloat(fs[1]!);
    const ff = style.match(/font-family\s*:\s*([^;]+)/i)?.[1];
    if (ff) s.fontFamily = ff.trim();
  }
  const fc =
    tag.match(/\bcolor\s*=\s*"([^"]+)"/i)?.[1] ?? tag.match(/\bcolor\s*=\s*'([^']+)'/i)?.[1];
  if (fc && !s.color) s.color = fc.trim();
  return s;
}

/**
 * Parse sanitized inline HTML into {@link RichText}: `b`/`strong`, `i`/`em`, `u`, `s`/`strike`,
 * `a[href]`, `br`, `span`/`font[style|color]`, `p`/`div` block breaks, and `ul`/`ol`/`li` lists.
 * Unknown tags are dropped but their text is kept. Never throws; a plain string becomes one run.
 *
 * This is an IMPORTER. It decides what the runs ARE; it decides nothing about where they go.
 */
export function parseInlineHtml(html: string | undefined | null): RichText {
  const paragraphs: TextParagraph[] = [{ runs: [] }];
  if (!html) return { paragraphs };

  const stack: RunStyle[] = [{}];
  /** Open list contexts, innermost last — `ol` numbers, `ul` bullets. */
  const lists: BulletKind[] = [];
  const cur = (): RunStyle => stack[stack.length - 1]!;
  const last = (): TextParagraph => paragraphs[paragraphs.length - 1]!;

  const pushRun = (text: string): void => {
    if (!text) return;
    const st = cur();
    last().runs.push({ text, ...st });
  };
  const newParagraph = (): void => {
    const p: TextParagraph = { runs: [] };
    if (lists.length) {
      p.listLevel = lists.length;
      p.bullet = lists[lists.length - 1]!;
    }
    paragraphs.push(p);
  };
  /** Start a fresh paragraph only if the current one already has content. */
  const breakBlock = (): void => {
    if (last().runs.length > 0) newParagraph();
    else if (lists.length) {
      last().listLevel = lists.length;
      last().bullet = lists[lists.length - 1]!;
    }
  };

  const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?\/?>/g;
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m.index > cursor) pushRun(decodeEntities(html.slice(cursor, m.index)));
    cursor = re.lastIndex;
    const raw = m[0]!;
    const name = m[1]!.toLowerCase();
    const closing = raw.startsWith("</");
    const selfClose = raw.endsWith("/>") || name === "br";

    switch (name) {
      case "br":
        newParagraph();
        continue;
      case "ul":
      case "ol":
        if (closing) lists.pop();
        else lists.push(name === "ol" ? "number" : "disc");
        breakBlock();
        continue;
      case "li":
        if (!closing) breakBlock();
        continue;
      case "p":
      case "div":
      case "section":
        breakBlock();
        continue;
      default:
        break;
    }
    if (selfClose) continue;
    if (closing) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    let st: RunStyle = { ...cur() };
    switch (name) {
      case "b":
      case "strong":
        st.bold = true;
        break;
      case "i":
      case "em":
        st.italic = true;
        break;
      case "u":
        st.underline = true;
        break;
      case "s":
      case "strike":
      case "del":
        st.strike = true;
        break;
      case "a": {
        const href =
          raw.match(/href\s*=\s*"([^"]*)"/i)?.[1] ?? raw.match(/href\s*=\s*'([^']*)'/i)?.[1];
        if (href) st.link = href;
        st.underline = true;
        st = styleAttr(raw, st);
        break;
      }
      default:
        // span / font / anything else: still honour an inline style or colour attribute.
        st = styleAttr(raw, st);
        break;
    }
    stack.push(st);
  }
  if (cursor < html.length) pushRun(decodeEntities(html.slice(cursor)));

  while (paragraphs.length > 1 && last().runs.length === 0) paragraphs.pop();
  return { paragraphs };
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string): string => escapeHtml(s).replace(/"/g, "&quot;");

/**
 * Serialize {@link RichText} back to inline HTML — for seeding a `contentEditable` and for nothing
 * else. The HTML EXPORT does not go through here: it renders the compiled scene, because a browser
 * re-laying-out this markup is exactly the second layout authority this refactor removed.
 */
export function richTextToInlineHtml(rt: RichText): string {
  return rt.paragraphs
    .map((p) => {
      const inner = p.runs.map(runToHtml).join("") || "<br>";
      return p.listLevel
        ? `<div style="margin-left:${p.listLevel * 24}px">${inner}</div>`
        : `<div>${inner}</div>`;
    })
    .join("");
}

function runToHtml(r: TextRun): string {
  const style: string[] = [];
  if (r.color) style.push(`color:${r.color}`);
  if (r.sizePx) style.push(`font-size:${r.sizePx}px`);
  if (r.fontFamily) style.push(`font-family:${r.fontFamily}`);
  if (r.strike) style.push("text-decoration:line-through");
  let out = escapeHtml(r.text);
  if (r.bold) out = `<b>${out}</b>`;
  if (r.italic) out = `<i>${out}</i>`;
  if (r.underline && !r.link) out = `<u>${out}</u>`;
  if (r.link) out = `<a href="${escapeAttr(r.link)}">${out}</a>`;
  return style.length ? `<span style="${escapeAttr(style.join(";"))}">${out}</span>` : out;
}

/** The bullet prefix a list paragraph is laid out with, at the given 1-based ordinal. */
export function bulletPrefix(p: TextParagraph, ordinal: number): string {
  switch (p.bullet) {
    case "number":
      return `${ordinal}. `;
    case "disc":
      return "• ";
    default:
      return "";
  }
}

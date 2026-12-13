/**
 * THE TEXT LAYOUT ENGINE — the one place that decides where a glyph goes.
 *
 * It answers exactly one question and answers it for everybody: given styled runs, a box, an alignment
 * and a metrics provider, where does every glyph sit? Browser, canvas, SVG, PDF, PPTX, video overlay,
 * thumbnail and eval all call this and then draw the result.
 *
 * IT DOES NOT SHAPE. Shaping belongs to the metrics PROVIDER, behind `FontMetricsProvider.shape`, and
 * this engine only folds the result back onto its cells. What the provider that ships here does — GSUB
 * single and ligature substitution, cursive form selection, GPOS mark attachment — and the five things
 * it does not — GSUB 5/6, GPOS 3, GPOS 5, GPOS 7/8, and any reordering — are ENUMERATED in
 * `plan.shaper.capabilities`, and `plan.shaper.openTypeShaping` is DERIVED from that record here and
 * assigned nowhere. So Devanagari, Bengali, Khmer, Myanmar and Tai Tham are still wrong (a pre-base
 * matra is stored after its consonant and must be drawn before it), and the plan says which capability
 * is missing rather than leaving a caller to guess from a single boolean.
 *
 * A shaped run is addressed by CLUSTER: the cells stay 1:1 with codepoints, so every caret, bidi level
 * and break opportunity keeps meaning what it did, and a cluster's glyphs hang off its first cell. That
 * is what makes one-to-many and reordering expressible at all — and it is HarfBuzz's own contract, so a
 * full shaper is a drop-in behind the same hook with no consumer changing.
 *
 * What it DOES do itself: PAIR KERNING, when — and only
 * when — the metrics provider offers a `kern`. That is positioning, not substitution, so it does not
 * make `openTypeShaping` true; `plan.shaper.kerning` names it separately and exactly. The adjustment
 * is applied to the LEFT glyph's advance for adjacent codepoints in one style run at an even (LTR)
 * bidi level. RTL is excluded on purpose rather than approximated: line layout accumulates advances in
 * VISUAL order, so adjusting the logically-preceding glyph in a reversed run moves the wrong side of
 * the pair, and a kern applied to the wrong side is worse than no kern.
 */

import { digest } from "../digest.js";
import { bidi, reorderVisual } from "./bidi.js";
import { lineBreakOpportunities } from "./linebreak.js";
import { itemizeScripts, type ScriptCode } from "./script.js";
import {
  builtinMetricsProvider,
  type FontMetricsProvider,
  type ShapeRequest,
} from "./metrics.js";
import type {
  CaretPosition,
  FontIdentity,
  GlyphRun,
  LineBox,
  PositionedGlyph,
  ShaperIdentity,
  ShapingCapabilities,
  TextBlock,
  TextDirection,
  TextLayoutPlan,
  TextStyle,
} from "./types.js";
import {
  fontKey,
  FULL_OPENTYPE_SHAPING,
  isOpenTypeShaping,
  missingShapingCapabilities,
  NO_SHAPING,
} from "./types.js";

const ELLIPSIS = 0x2026;

export interface LayoutOptions {
  provider?: FontMetricsProvider;
  /** Tab stop width in em units of the run's font. Default 4 (what every editor in this repo assumes). */
  tabSizeEm?: number;
}

interface Cell {
  cp: number;
  /** UTF-16 index of this codepoint's first code unit in `plainText`. */
  index: number;
  /** Number of UTF-16 code units this codepoint occupies (2 for astral). */
  units: number;
  runIndex: number;
  style: TextStyle;
  font: FontIdentity;
  script: ScriptCode;
  level: number;
  advance: number;
  glyphId: number;
  exact: boolean;
  hasGlyph: boolean;
  /**
   * True for a codepoint whose glyph was consumed by a LIGATURE on an earlier cell.
   *
   * The cell survives with a zero advance rather than being deleted, which keeps the cell array 1:1
   * with codepoints — so every index, caret position, bidi level and line-break opportunity computed
   * before shaping still refers to the character it did. Deleting it would make a caret between `f`
   * and `i` unrepresentable.
   */
  absorbed: boolean;
  /**
   * The glyphs of the CLUSTER that starts at this cell, in output order, in block units.
   *
   * Undefined where nothing shaped this cell, and then the cell draws its own `glyphId` — which is the
   * whole of Latin through a provider with no `shape`.
   *
   * A list rather than a glyph because a cluster is not one glyph and never was: a ligature is many
   * codepoints to one, a decomposition is one codepoint to many, and Indic reordering swaps the drawing
   * order of glyphs INSIDE a cluster. The cell array stays 1:1 with codepoints — every caret, bidi
   * level and break opportunity computed before shaping still refers to the character it did — and the
   * cluster's glyphs hang off its first cell.
   */
  glyphs?: ClusterGlyph[];
}

/** One glyph of a cluster, in block units. `dx`/`dy` are ink offsets from this glyph's own pen. */
interface ClusterGlyph {
  glyphId: number;
  advance: number;
  dx: number;
  dy: number;
  /** Whether the shaper actually ATTACHED this glyph — see `PositionedGlyph.attached`. */
  attached: boolean;
}

/** Flatten styled runs into per-codepoint cells, plus the plain text they index into. */
function flatten(block: TextBlock): { text: string; cells: Omit<Cell, "level" | "script" | "advance" | "glyphId" | "exact" | "hasGlyph" | "font" | "absorbed">[] } {
  let text = "";
  const cells: Omit<Cell, "level" | "script" | "advance" | "glyphId" | "exact" | "hasGlyph" | "font" | "absorbed">[] = [];
  block.runs.forEach((run, runIndex) => {
    for (const ch of run.text) {
      const cp = ch.codePointAt(0)!;
      cells.push({ cp, index: text.length, units: ch.length, runIndex, style: run.style });
      text += ch;
    }
  });
  return { text, cells };
}

/** Resolved vertical metrics for one style, in block units. */
function lineMetrics(
  style: TextStyle,
  font: FontIdentity,
  provider: FontMetricsProvider,
): { ascent: number; descent: number; height: number } {
  const m = provider.metrics(font);
  const ascent = m.ascent * style.sizePx;
  const descent = m.descent * style.sizePx;
  const natural = (m.ascent + m.descent + m.lineGap) * style.sizePx;
  const height = style.lineHeight != null ? style.lineHeight * style.sizePx : natural;
  return { ascent, descent, height };
}

/**
 * Lay out a block of styled text.
 *
 * The result is a complete description — line boxes, glyph runs, positions, the faces actually used,
 * what was missing — with no reference to any drawing API. That is the whole point: a `TextLayoutPlan`
 * is as meaningful in a PDF writer as on a canvas.
 */
export function layoutText(block: TextBlock, options: LayoutOptions = {}): TextLayoutPlan {
  const provider = options.provider ?? builtinMetricsProvider();
  const tabSizeEm = options.tabSizeEm ?? 4;
  const { text, cells: raw } = flatten(block);

  const codepoints = raw.map((c) => c.cp);
  const scripts = itemizeScripts(codepoints);
  const baseLevel = block.direction === "auto" ? undefined : block.direction === "rtl" ? 1 : 0;
  const { levels, paragraphLevel } = bidi(codepoints, baseLevel);

  const fonts = new Map<string, FontIdentity>();
  const substitutions: Array<{ requested: string; used: string }> = [];
  const missing = new Set<number>();
  let approximate = 0;

  const cells: Cell[] = raw.map((c, i) => {
    const font = provider.resolve(c.style.font, c.cp);
    const key = fontKey(font);
    if (!fonts.has(key)) {
      fonts.set(key, font);
      if (font.source === "substituted" && font.resolved && font.resolved !== c.style.font.family) {
        substitutions.push({ requested: c.style.font.family, used: font.resolved });
      }
    }
    const a = provider.advance(font, c.cp);
    if (!a.exact) approximate++;
    if (!a.hasGlyph && c.cp > 0x20) missing.add(c.cp);
    let advance = a.advance * c.style.sizePx;
    if (c.cp === 0x0009) advance = tabSizeEm * c.style.sizePx;
    if (c.style.letterSpacing) advance += c.style.letterSpacing;
    if (c.style.wordSpacing && c.cp === 0x20) advance += c.style.wordSpacing;
    return {
      ...c,
      font,
      script: scripts[i]!,
      level: levels[i]!,
      advance,
      glyphId: a.glyphId,
      exact: a.exact,
      hasGlyph: a.hasGlyph,
      absorbed: false,
    };
  });

  // ── shaping ──────────────────────────────────────────────────────────────────────────────────
  // Over each maximal span sharing one FACE, one SCRIPT and one bidi LEVEL — shaping across any of
  // those boundaries would apply one font's lookups to another's glyph ids, one script's features to
  // another's letters, or walk an RTL run as if it were LTR.
  //
  // A provider with no `shape` (the AFM tables, a canvas) leaves this untouched, so a plan laid out
  // before shaping existed is byte-identical to one laid out after it.
  let shapedConformance: string | null = null;
  const shapedFeatures = new Set<string>();
  const shapingRefusals: string[] = [];
  if (provider.shape) {
    let start = 0;
    while (start < cells.length) {
      const head = cells[start]!;
      const face = fontKey(head.font);
      let end = start + 1;
      while (
        end < cells.length &&
        fontKey(cells[end]!.font) === face &&
        cells[end]!.script === head.script &&
        cells[end]!.level === head.level
      )
        end++;
      const span = cells.slice(start, end);
      const request: ShapeRequest = {
        font: head.font,
        codepoints: span.map((c) => c.cp),
        script: head.script,
        // From the RESOLVED bidi level, never re-derived by the shaper: two answers to one question is
        // the failure this package exists to prevent.
        direction: head.level % 2 === 1 ? "rtl" : "ltr",
        // Both were on `TextStyle` and were dropped on the floor before this — a document could ask for
        // `["liga", "onum"]` and nothing downstream ever saw it.
        ...(head.style.language ?? block.language ? { language: head.style.language ?? block.language } : {}),
        ...(head.style.features ? { features: head.style.features } : {}),
      };
      const result = provider.shape(request);
      if (result) {
        shapedConformance = result.conformance;
        for (const f of result.applied) shapedFeatures.add(f);
        applyShapedRun(span, result.glyphs, shapingRefusals);
      }
      start = end;
    }
  }

  // ── kerning ──────────────────────────────────────────────────────────────────────────────────
  // A provider that knows nothing about pairs (`builtinMetricsProvider`, a canvas) has no `kern`, and
  // this loop does not run — so a plan laid out before this existed is byte-identical to one laid out
  // after it.
  let kernedPairs = 0;
  let kerningOff = 0;
  if (provider.kern) {
    for (let i = 0; i + 1 < cells.length; i++) {
      const a = cells[i]!;
      const b = cells[i + 1]!;
      if (a.runIndex !== b.runIndex) continue;
      if (a.level % 2 === 1 || b.level !== a.level) continue;
      if (a.cp === 0x0a || b.cp === 0x0a || a.cp === 0x0d || b.cp === 0x0d) continue;
      if (fontKey(a.font) !== fontKey(b.font)) continue;
      // A LIGATURE is not a pair. `kern` is asked by CODEPOINT, so without this the pair that the
      // ligature replaced is still found and its adjustment applied to a glyph that no longer has two
      // sides — measured on the fixture, an `AB` ligature came out 5px narrower than the ligature
      // glyph's own advance because the `A`/`B` kern pair fired anyway. Neither an absorbed cell nor
      // the ligature that ate it takes part.
      if (a.absorbed || b.absorbed) continue;
      // A style that asks for no kerning (Illustrator's Kerning: 0) keeps the font's own advances.
      if (a.style.kerning === "none") {
        kerningOff++;
        continue;
      }
      const k = provider.kern(a.font, a.cp, b.cp);
      if (!k) continue;
      a.advance += k * a.style.sizePx;
      kernedPairs++;
    }
  }

  const breaks = lineBreakOpportunities(codepoints);
  const wrapWidth = block.width && block.width > 0 ? block.width : Infinity;
  const para = block.paragraph ?? {};
  const indentLeft = para.indentLeft ?? 0;
  const indentRight = para.indentRight ?? 0;
  const firstIndent = para.firstLineIndent ?? 0;
  const rtlParagraph = paragraphLevel % 2 === 1;
  // The width a line may fill: the box less both indents, and less the first-line indent on a paragraph's first line.
  const lineLimit = (first: boolean) => wrapWidth - indentLeft - indentRight - (first ? firstIndent : 0);

  // ── break into lines ─────────────────────────────────────────────────────────────────────────
  interface RawLine {
    from: number;
    to: number;
    hard: boolean;
    first: boolean;
  }
  const rawLines: RawLine[] = [];
  let paraFirst = true;
  let lineStart = 0;
  let width = 0;
  let lastBreak = -1;
  let widthAtBreak = 0;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]!;
    if (c.cp === 0x0a) {
      rawLines.push({ from: lineStart, to: i, hard: true, first: paraFirst });
      paraFirst = true;
      lineStart = i + 1;
      width = 0;
      lastBreak = -1;
      continue;
    }
    if (c.cp === 0x0d) continue;
    if (i > lineStart && breaks[i] === "allowed") {
      lastBreak = i;
      widthAtBreak = width;
    }
    const next = width + c.advance;
    if (next > lineLimit(paraFirst) && i > lineStart) {
      if (lastBreak > lineStart) {
        rawLines.push({ from: lineStart, to: lastBreak, hard: false, first: paraFirst });
        lineStart = lastBreak;
        // Re-measure the tail we just pushed back onto the next line.
        width = 0;
        for (let k = lineStart; k <= i; k++) width += cells[k]!.advance;
        void widthAtBreak;
      } else {
        // An unbreakable word longer than the box: break at the overflow point rather than run off
        // forever. UAX#14 has no opportunity here, so this is our own rule and it is reported by the
        // plan's `overflowed` flag when the resulting line still exceeds the box.
        rawLines.push({ from: lineStart, to: i, hard: false, first: paraFirst });
        lineStart = i;
        width = c.advance;
      }
      paraFirst = false;
      lastBreak = -1;
      continue;
    }
    width = next;
  }
  rawLines.push({ from: lineStart, to: cells.length, hard: true, first: paraFirst });

  // ── position each line ───────────────────────────────────────────────────────────────────────
  const lines: LineBox[] = [];
  let y = 0;
  for (let li = 0; li < rawLines.length; li++) {
    const rl = rawLines[li]!;
    // Space before a paragraph (not the first) and after one (not the last), between their line boxes.
    if (rl.first && li > 0) y += para.spaceBefore ?? 0;
    const line = buildLine(cells, text, rl.from, rl.to, li, rl.hard, block, paragraphLevel, provider, lineLimit(rl.first));
    // Indents are literal left and right; the first-line indent is at the paragraph's start (its left in LTR; in RTL
    // it narrows the box on the right, where the line starts).
    const indentX = indentLeft + (rl.first && !rtlParagraph ? firstIndent : 0);
    if (indentX) {
      line.x += indentX;
      for (const run of line.runs) {
        run.x += indentX;
        for (const g of run.glyphs) g.x += indentX;
      }
    }
    line.y = y;
    for (const run of line.runs) run.baseline = y + line.baseline;
    // `+ g.markDy` is load-bearing: this pass rebases every glyph onto the line's baseline, which is
    // right for everything that sits ON the baseline and would drop an attached diacritic back onto it.
    for (const run of line.runs) for (const g of run.glyphs) g.y = y + line.baseline + g.markDy;
    y += line.height;
    if (rl.hard && li < rawLines.length - 1) y += para.spaceAfter ?? 0;
    lines.push(line);
  }
  // The block's height runs from its top to the last line's foot, the paragraph spacing included.
  const extent = (ls: LineBox[]) => (ls.length ? ls[ls.length - 1]!.y + ls[ls.length - 1]!.height : 0);

  // ── overflow ─────────────────────────────────────────────────────────────────────────────────
  const totalHeight = extent(lines);
  const maxWidth = lines.reduce((n, l) => Math.max(n, l.x + l.width), 0);
  let overflowed = block.height != null && totalHeight > block.height + 1e-6;
  if (Number.isFinite(wrapWidth) && maxWidth > wrapWidth + 1e-6) overflowed = true;

  let visible = lines;
  if (block.height != null && block.overflow !== "visible") {
    visible = [];
    for (const l of lines) {
      if (l.y + l.height > block.height + 1e-6) break;
      visible.push(l);
    }
    if (visible.length < lines.length) {
      if (visible.length === 0 && lines.length > 0) visible = [lines[0]!];
      const last = visible[visible.length - 1];
      if (last) {
        last.truncated = true;
        if (block.overflow === "ellipsis") appendEllipsis(last, wrapWidth, provider);
      }
    }
  }

  // ── vertical alignment ───────────────────────────────────────────────────────────────────────
  if (block.height != null) {
    const slack = block.height - extent(visible);
    const dy = block.verticalAlign === "middle" ? slack / 2 : block.verticalAlign === "bottom" ? slack : 0;
    if (dy !== 0) {
      for (const l of visible) {
        l.y += dy;
        for (const run of l.runs) {
          run.baseline += dy;
          for (const g of run.glyphs) g.y += dy;
        }
      }
    }
  }

  // The provider's DECLARED capabilities, and the boolean DERIVED from them. Nothing here may assign
  // `openTypeShaping`: it used to be a hand-written `false`, which was the right answer and could not
  // have become the wrong one honestly — dropping a real shaper in behind the provider would have left
  // it `false` too, because no code path connected the flag to the thing it describes.
  const capabilities: ShapingCapabilities = provider.shape
    ? (provider.shapingCapabilities ?? NO_SHAPING)
    : NO_SHAPING;
  const missingCapabilities = missingShapingCapabilities(capabilities);
  const shaper: ShaperIdentity = {
    id: "commandagi/graphics-text",
    version: "1",
    metrics: `${provider.id}@${provider.version}`,
    bidi: "UAX#9 P2-P3, X1-X8, W1-W7, N0-N2, I1-I2, L1-L2 (isolates as embeddings)",
    lineBreak: "UAX#14 pair-table (no dictionary breaking for Thai/Lao/Khmer/Burmese)",
    capabilities,
    openTypeShaping: isOpenTypeShaping(capabilities),
    substitution:
      (shapedConformance
        ? `${shapedConformance}${
            missingCapabilities.length
              ? `. NOT SHAPED: ${missingCapabilities.join(", ")} — ${missingCapabilities
                  .map((k) => SHAPING_GAP_COSTS[k])
                  .join("; ")}. Ask \`plan.shaper.capabilities\`, never this sentence`
              : ""
          }`
        : null) ??
      "none — the metrics provider does not shape, so glyphs are cmap lookups and a cursive script renders in isolated forms",
    // The PROVIDER states which tables it read; this engine states where it applied them. Neither
    // half can honestly be written by the other, which is why the string is assembled from both.
    kerning: provider.kern
      ? `${provider.kerningConformance ?? "unnamed pair kerning from the metrics provider"}; applied to adjacent codepoints in one style run at an even (LTR) bidi level; ${kernedPairs} pair(s) adjusted${kerningOff ? `; ${kerningOff} pair(s) left unkerned by a style with kerning "none"` : ""}`
      : provider.kerningConformance
        ? // A provider with no `kern` may still have something to say — a face whose kerning lives in
          // a subtable format this package refuses has NO pairs and a refusal that must stay visible.
          `${provider.kerningConformance}; no pairs were available to apply`
        : "none - this metrics provider supplies no kerning",
  };
  if (shapingRefusals.length) shaper.substitution += `; REFUSED: ${shapingRefusals.join("; ")}`;

  const plan: Omit<TextLayoutPlan, "digest"> = {
    block,
    plainText: text,
    lines: visible,
    width: visible.reduce((n, l) => Math.max(n, l.x + l.width), 0),
    height: extent(visible),
    paragraphLevel,
    fonts: [...fonts.values()],
    missingCodepoints: [...missing].sort((a, b) => a - b),
    substitutions,
    overflowed,
    shaper,
    approximateAdvances: approximate,
  };
  return { ...plan, digest: digest({ ...plan, block: blockDigestInput(block) }) };
}

/** The block, reduced to what actually changes a layout — so an unrelated field cannot bust the cache. */
function blockDigestInput(block: TextBlock): unknown {
  return {
    align: block.align,
    direction: block.direction,
    width: block.width,
    height: block.height,
    verticalAlign: block.verticalAlign,
    overflow: block.overflow,
    language: block.language,
    paragraph: block.paragraph,
    runs: block.runs.map((r) => ({ text: r.text, style: r.style })),
  };
}

/**
 * Fold one run's shaped glyphs back onto its cells, CLUSTER by cluster.
 *
 * The cells stay 1:1 with codepoints — that is what keeps every caret, level and break opportunity
 * meaningful — and each cluster's glyphs hang off the cluster's FIRST cell. Cells inside a cluster
 * carry no glyph and no advance, exactly as an absorbed ligature component always did.
 *
 * Cluster extents are derived rather than declared: the distinct cluster starts, sorted ascending,
 * each running to the next. A shaper cannot then state an extent that disagrees with its own glyphs.
 */
function applyShapedRun(
  span: Cell[],
  glyphs: readonly { glyph: number; cluster: number; advance: number; dx?: number; dy?: number }[],
  refusals: string[],
): void {
  if (!glyphs.length) return;
  const byCluster = new Map<number, ClusterGlyph[]>();
  for (const g of glyphs) {
    const cell = span[g.cluster];
    if (!cell) {
      // Out of range for the run that was requested. Named rather than dropped: a shaper answering
      // about codepoints nobody asked for is a bug in the shaper, and swallowing it hides it.
      const name = "shaped-cluster-out-of-range";
      if (!refusals.includes(name)) refusals.push(name);
      continue;
    }
    let list = byCluster.get(g.cluster);
    if (!list) byCluster.set(g.cluster, (list = []));
    list.push({
      glyphId: g.glyph,
      advance: g.advance * cell.style.sizePx,
      dx: (g.dx ?? 0) * cell.style.sizePx,
      dy: (g.dy ?? 0) * cell.style.sizePx,
      // `?? 0` above is where "no anchor was found" and "the anchor resolved to (0,0)" become the same
      // number, so the presence of the field is captured BEFORE the default erases it. The shaper
      // already draws that line — `placeMarks` returns a null offset for a mark that found no anchor,
      // and `fontFile.ts` omits dx/dy entirely rather than sending zeros — and this is the one place
      // downstream that could lose it.
      attached: g.dx !== undefined || g.dy !== undefined,
    });
  }
  if (!byCluster.size) return;

  const starts = [...byCluster.keys()].sort((a, b) => a - b);
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i]!;
    const to = i + 1 < starts.length ? starts[i + 1]! : span.length;
    const carrier = span[from]!;
    const list = byCluster.get(from)!;
    carrier.glyphs = list;
    carrier.glyphId = list[0]!.glyphId;
    carrier.absorbed = false;
    carrier.advance =
      list.reduce((n, g) => n + g.advance, 0) +
      (carrier.style.letterSpacing ?? 0) +
      (carrier.style.wordSpacing && carrier.cp === 0x20 ? carrier.style.wordSpacing : 0);
    for (let k = from + 1; k < to; k++) {
      const eaten = span[k]!;
      // A codepoint THE FACE HAS NO GLYPH FOR is not absorbed: this shaper drops such a codepoint from
      // its output rather than emitting .notdef, so absorbing it would make a missing character vanish
      // silently instead of drawing the box that says a character is missing. A shaper that emits
      // .notdef itself gives it its own cluster and never reaches this branch.
      if (!eaten.hasGlyph) continue;
      eaten.absorbed = true;
      eaten.advance = 0;
      eaten.glyphId = -1;
      eaten.glyphs = undefined;
    }
  }
}

function buildLine(
  cells: Cell[],
  text: string,
  from: number,
  to: number,
  index: number,
  hard: boolean,
  block: TextBlock,
  paragraphLevel: number,
  provider: FontMetricsProvider,
  wrapWidth: number,
): LineBox {
  // L1's trailing-whitespace rule already reset those levels; here we simply do not COUNT trailing
  // whitespace in the line's width, which is what makes centred text look centred.
  let end = to;
  while (end > from && isSpace(cells[end - 1]!.cp)) end--;

  const levels = cells.map((c) => c.level);
  const order = reorderVisual(levels, from, end);

  let ascent = 0;
  let descent = 0;
  let height = 0;
  for (let i = from; i < end; i++) {
    const c = cells[i]!;
    const m = lineMetrics(c.style, c.font, provider);
    ascent = Math.max(ascent, m.ascent);
    descent = Math.max(descent, m.descent);
    height = Math.max(height, m.height);
  }
  if (end === from) {
    // An empty line still occupies a line box, sized by the style that would have been used there.
    const style = cells[from]?.style ?? cells[from - 1]?.style ?? block.runs[0]?.style;
    const font = cells[from]?.font ?? cells[from - 1]?.font ?? style?.font;
    if (style && font) {
      const m = lineMetrics(style, font, provider);
      ascent = m.ascent;
      descent = m.descent;
      height = m.height;
    }
  }

  // Group the visual order into maximal runs of one (runIndex, level, script, font).
  const runs: GlyphRun[] = [];
  let x = 0;
  let current: GlyphRun | null = null;
  for (const i of order) {
    const c = cells[i]!;
    const dir: TextDirection = c.level % 2 === 1 ? "rtl" : "ltr";
    const sameRun =
      current !== null &&
      current.runIndex === c.runIndex &&
      current.level === c.level &&
      current.script === c.script &&
      fontKey(current.font) === fontKey(c.font);
    if (!sameRun) {
      current = {
        runIndex: c.runIndex,
        style: c.style,
        font: c.font,
        direction: dir,
        level: c.level,
        script: c.script,
        glyphs: [],
        x,
        baseline: ascent,
        width: 0,
        ascent,
        descent,
        start: c.index,
        end: c.index + c.units,
      };
      runs.push(current);
    }
    // An ABSORBED cell drew nothing — its glyph is part of the ligature on an earlier cell — but it
    // still extends the run's text range, so a selection over `fi` covers both characters and a caret
    // can sit between them even though only one glyph was emitted.
    if (!c.absorbed) {
      if (c.glyphs) {
        // A CLUSTER: its glyphs are drawn in the order the shaper returned, each from the running pen
        // inside the cluster, each displaced by its own ink offset. One glyph is the common case and
        // several is what a decomposition or a reordered matra looks like.
        //
        // In a right-to-left cell the cluster is drawn in VISUAL order, its last glyph first: the
        // shaper returns codepoint order, and its mark offsets (`placeMarks`, direction "rtl") are
        // stated for a mark drawn to the LEFT of its base — a decomposed letter's dot included.
        const drawn = c.level % 2 === 1 ? [...c.glyphs].reverse() : c.glyphs;
        let gx = x;
        for (let gi = 0; gi < drawn.length; gi++) {
          const cg = drawn[gi]!;
          // The LAST glyph of a cluster takes the remainder of the CELL's advance, so the glyph
          // advances always sum to it. Everything applied to the cell after shaping — letter spacing,
          // word spacing, a kern — lives on the cell, and a glyph array whose advances did not add up
          // to the pen the line actually used would put a caret and a selection in different places
          // from the ink.
          const last = gi === drawn.length - 1;
          const advance = last ? c.advance - (gx - x) : cg.advance;
          current!.glyphs.push({
            glyphId: cg.glyphId,
            codepoint: c.cp,
            cluster: c.index,
            x: gx + cg.dx,
            y: ascent + cg.dy,
            advance,
            markDx: cg.dx,
            markDy: cg.dy,
            attached: cg.attached,
          });
          gx += advance;
        }
      } else {
        const glyph: PositionedGlyph = {
          glyphId: c.glyphId,
          codepoint: c.cp,
          cluster: c.index,
          x,
          y: ascent,
          advance: c.advance,
          markDx: 0,
          markDy: 0,
          attached: false,
        };
        current!.glyphs.push(glyph);
      }
    }
    current!.width += c.advance;
    current!.start = Math.min(current!.start, c.index);
    current!.end = Math.max(current!.end, c.index + c.units);
    x += c.advance;
  }

  const lineWidth = x;
  const line: LineBox = {
    index,
    x: 0,
    y: 0,
    width: lineWidth,
    height: height || 0,
    baseline: ascent,
    ascent,
    descent,
    runs,
    start: cells[from]?.index ?? text.length,
    end: cells[to - 1] ? cells[to - 1]!.index + cells[to - 1]!.units : (cells[from]?.index ?? text.length),
    hardBreak: hard,
    truncated: false,
  };

  applyAlignment(line, block, paragraphLevel, wrapWidth, hard);
  return line;
}

function isSpace(cp: number): boolean {
  return cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d || cp === 0x3000;
}

/** Resolve `start`/`end` against the paragraph direction, then shift or justify the line. */
function applyAlignment(
  line: LineBox,
  block: TextBlock,
  paragraphLevel: number,
  wrapWidth: number,
  hard: boolean,
): void {
  const rtl = paragraphLevel % 2 === 1;
  const align =
    block.align === "start" ? (rtl ? "right" : "left")
    : block.align === "end" ? (rtl ? "left" : "right")
    : block.align;
  if (!Number.isFinite(wrapWidth)) {
    // With no box there is nothing to align against; RTL text still lays out right-to-left visually,
    // which the bidi reorder already did.
    return;
  }
  if (align === "justify" && !hard && line.runs.length) {
    const slack = wrapWidth - line.width;
    const gaps = countJustifiableGaps(line);
    if (slack > 0 && gaps > 0) {
      let extra = 0;
      for (const run of line.runs) {
        run.x += extra;
        for (const g of run.glyphs) {
          g.x += extra;
          if (isSpace(g.codepoint)) {
            const add = slack / gaps;
            g.advance += add;
            extra += add;
          }
        }
        run.width = run.glyphs.reduce((n, g) => n + g.advance, 0);
      }
      line.width = wrapWidth;
      return;
    }
  }
  const dx = align === "center" ? (wrapWidth - line.width) / 2 : align === "right" ? wrapWidth - line.width : 0;
  if (dx === 0) return;
  line.x += dx;
  for (const run of line.runs) {
    run.x += dx;
    for (const g of run.glyphs) g.x += dx;
  }
}

function countJustifiableGaps(line: LineBox): number {
  let n = 0;
  for (const run of line.runs)
    for (let i = 0; i < run.glyphs.length; i++) if (isSpace(run.glyphs[i]!.codepoint)) n++;
  return n;
}

/** Replace the tail of a truncated line with a real ellipsis glyph, measured like any other. */
function appendEllipsis(line: LineBox, wrapWidth: number, provider: FontMetricsProvider): void {
  const run = line.runs[line.runs.length - 1];
  if (!run) return;
  const a = provider.advance(run.font, ELLIPSIS);
  const ellipsisWidth = a.advance * run.style.sizePx;
  if (Number.isFinite(wrapWidth)) {
    let total = line.width;
    while (total + ellipsisWidth > wrapWidth && run.glyphs.length > 0) {
      const removed = run.glyphs.pop()!;
      total -= removed.advance;
      run.width -= removed.advance;
    }
    line.width = total;
  }
  const x = run.x + run.width;
  run.glyphs.push({
    glyphId: a.glyphId,
    codepoint: ELLIPSIS,
    cluster: run.end,
    x,
    y: run.baseline,
    advance: ellipsisWidth,
    // An ellipsis is not a mark and attaches to nothing.
    markDx: 0,
    markDy: 0,
    attached: false,
  });
  run.width += ellipsisWidth;
  line.width += ellipsisWidth;
}

// ── caret and hit testing over a plan ─────────────────────────────────────────────────────────────

/** The caret for a source index — what a text editor needs from the very plan the renderer used. */
export function caretAt(plan: TextLayoutPlan, index: number): CaretPosition {
  for (const line of plan.lines) {
    if (index > line.end && line !== plan.lines[plan.lines.length - 1]) continue;
    for (const run of line.runs) {
      for (const g of run.glyphs) {
        if (g.cluster === index) {
          return {
            x: run.direction === "rtl" ? g.x + g.advance : g.x,
            y: line.y,
            height: line.height,
            line: line.index,
            direction: run.direction,
          };
        }
      }
    }
    const last = line.runs[line.runs.length - 1];
    return {
      x: last ? (last.direction === "rtl" ? last.x : last.x + last.width) : line.x,
      y: line.y,
      height: line.height,
      line: line.index,
      direction: last?.direction ?? "ltr",
    };
  }
  return { x: 0, y: 0, height: 0, line: 0, direction: "ltr" };
}

/** The source index nearest a point — the other half of a text editor's needs. */
export function indexAtPoint(plan: TextLayoutPlan, x: number, y: number): number {
  let target = plan.lines[0];
  for (const line of plan.lines) {
    if (y >= line.y && y < line.y + line.height) {
      target = line;
      break;
    }
    if (y >= line.y) target = line;
  }
  if (!target) return 0;
  let best = target.start;
  let bestDist = Infinity;
  for (const run of target.runs) {
    for (const g of run.glyphs) {
      const mid = g.x + g.advance / 2;
      const d = Math.abs(x - mid);
      if (d < bestDist) {
        bestDist = d;
        best = x > mid ? g.cluster + 1 : g.cluster;
      }
    }
  }
  return best;
}

/** The rectangles covering a source range — a selection highlight, in block coordinates. */
export function selectionRects(
  plan: TextLayoutPlan,
  from: number,
  to: number,
): Array<{ x: number; y: number; width: number; height: number }> {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const out: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (const line of plan.lines) {
    for (const run of line.runs) {
      let x0 = Infinity;
      let x1 = -Infinity;
      for (const g of run.glyphs) {
        if (g.cluster < lo || g.cluster >= hi) continue;
        x0 = Math.min(x0, g.x);
        x1 = Math.max(x1, g.x + g.advance);
      }
      if (x1 > x0) out.push({ x: x0, y: line.y, width: x1 - x0, height: line.height });
    }
  }
  return out;
}

/**
 * WHAT AN ABSENT SHAPING CAPABILITY COSTS REAL TEXT.
 *
 * One sentence per entry of {@link FULL_OPENTYPE_SHAPING}, and the reason it is a MAP rather than a
 * paragraph: the list of what is missing is derived from the plan's own capability record, so a
 * capability that lands drops out of the report on its own. A hand-written "no Indic reordering"
 * clause goes on being printed after reordering ships — which is precisely what happened to the
 * "no lookupFlag glyph filtering" clause that used to sit beside it.
 *
 * `satisfies` rather than an index signature, so adding a capability without saying what its absence
 * costs is a type error rather than an `undefined` in a report.
 */
const SHAPING_GAP_COSTS = {
  contextualForms:
    "Arabic and every connected script render as a row of ISOLATED letters, which is not readable text",
  ligatures: "the MANDATORY Arabic lam-alef is not formed, which is a spelling error and not a nicety",
  contextualSubstitution:
    "a `ccmp` or `calt` rule cannot fire, so a font's own conditional spellings are lost",
  markAttachment:
    "every combining mark sits at the PEN rather than over its letterform — for a zero-advance mark, at the base glyph's origin",
  markToLigature:
    "a mark cannot be placed on ONE COMPONENT of a ligature, so it lands on the whole thing",
  cursiveAttachment: "Nastaliq and every sloping connected script sit on the baseline, not on their joining path",
  contextualPositioning: "a font's positional rules that depend on context do not run",
  reordering:
    "Devanagari, Bengali, Khmer, Myanmar and Tai Tham are WRONG: a pre-base matra is stored after its consonant and must be drawn before it",
  glyphFiltering:
    "a lookup that declares IgnoreMarks does not match across a mark, so a font's rules stop firing on text that carries a diacritic",
} satisfies Record<(typeof FULL_OPENTYPE_SHAPING)[number], string>;

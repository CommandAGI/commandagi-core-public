/**
 * THE TEXT LAYOUT PLAN — one canonical answer to "where do the glyphs go".
 *
 * Before this there were four answers and none of them was authoritative. Draw's pure renderer drew a
 * filled BOX where text should be while its canvas renderer drew real glyphs, so the same document had
 * two fidelity envelopes depending on where it was evaluated. Decks parsed inline HTML into runs and
 * then let pdf-lib, pptxgenjs and the browser each decide independently where the lines broke. Video
 * shipped `textDraw.ts` whose own header says the browser and headless copies must be kept in lockstep
 * BY HAND — which is a confession that the canonical layout does not exist.
 *
 * So: `layoutText()` produces a `TextLayoutPlan`, and browser, canvas, SVG, PDF, PPTX, video, thumbnail
 * and eval paths all CONSUME it. They may rasterize glyphs differently — a Skia hinted glyph and a
 * browser glyph will never be bit-identical, and claiming otherwise is the lie this design refuses to
 * tell. They may NOT independently choose line breaks, fallback fonts or glyph placement.
 */

import type { Rgba } from "../color/css.js";

/** A requested — and, after resolution, an actual — font face. */
export interface FontIdentity {
  /** The requested family name. After fallback, `resolved` says what was actually used. */
  family: string;
  /** CSS numeric weight, 100..900. */
  weight: number;
  style: "normal" | "italic" | "oblique";
  /** CSS font-stretch as a percentage; 100 is normal. */
  stretch?: number;
  /** The face actually used, when it differs from `family` (a fallback fired). */
  resolved?: string;
  /** Content digest of the font resource, when the provider knows one. Participates in cache identity:
   *  the same document with a different build of the same-named font is a different layout. */
  digest?: string;
  /** Where the face came from — an embedded font and a system font of the same name are not the same. */
  source?: "system" | "embedded" | "web" | "builtin-metrics" | "substituted";
}

export function fontKey(f: FontIdentity): string {
  return [f.resolved ?? f.family, f.weight, f.style, f.stretch ?? 100, f.digest ?? ""].join("/");
}

/** Everything that can vary within a run of text. */
export interface TextStyle {
  font: FontIdentity;
  /** Em size in block units (px for a screen document, slide units for a deck). */
  sizePx: number;
  /** Line height as a MULTIPLE of `sizePx`. Absent means "derive from the font's own metrics", which
   *  is the only setting that stays correct when a fallback face with different metrics fires. */
  lineHeight?: number;
  /** Extra tracking between glyphs, in block units. */
  letterSpacing?: number;
  /** Extra space added to each word separator, in block units. */
  wordSpacing?: number;
  color?: Rgba;
  underline?: boolean;
  strikethrough?: boolean;
  /** An absolute href — carried through to PDF/PPTX/HTML link annotations. */
  link?: string;
  /** BCP-47 language tag. Affects nothing in this shaper yet and is CARRIED so that a shaper that does
   *  use it (Turkish dotted-i casing, CJK vertical forms) is a swap, not a schema change. */
  language?: string;
  /** OpenType feature tags to enable, e.g. `["liga", "kern"]`. Carried for the same reason. */
  features?: string[];
  /** Pair kerning: `auto` (absent) applies the provider's pairs when it has them; `none` keeps the plain advances. */
  kerning?: "auto" | "none";
}

/**
 * How each paragraph (text between hard breaks) sits in its block, in block units. `indentLeft` and `indentRight`
 * are literal sides; `firstLineIndent` is at the paragraph's start (negative: a hanging indent). `spaceBefore`
 * goes before every paragraph but the first, `spaceAfter` after every paragraph but the last.
 */
export interface ParagraphStyle {
  indentLeft?: number;
  indentRight?: number;
  firstLineIndent?: number;
  spaceBefore?: number;
  spaceAfter?: number;
}

export interface StyledRun {
  text: string;
  style: TextStyle;
}

export type TextAlign = "start" | "end" | "left" | "center" | "right" | "justify";
export type TextDirection = "ltr" | "rtl";
export type VerticalAlign = "top" | "middle" | "bottom";
export type TextOverflow = "visible" | "clip" | "ellipsis";

/** A block of text to lay out: the runs, the box, and how text sits in it. */
export interface TextBlock {
  runs: StyledRun[];
  align: TextAlign;
  /** `auto` runs UAX#9 rule P2/P3 to pick the paragraph level from the first strong character. */
  direction: TextDirection | "auto";
  /** Wrap width in block units. Absent means no wrapping (only explicit newlines break lines). */
  width?: number;
  /** Box height in block units — needed for vertical alignment and for clip/ellipsis. */
  height?: number;
  verticalAlign: VerticalAlign;
  overflow: TextOverflow;
  language?: string;
  /** Indents and spacing of each paragraph. */
  paragraph?: ParagraphStyle;
}

/**
 * One placed glyph. `x`/`y` are where the glyph's origin is DRAWN — the pen position, plus any GPOS
 * mark attachment offset, so a renderer that knows nothing about attachment still puts a diacritic in
 * the right place. `y` is therefore on the baseline for every glyph EXCEPT an attached mark.
 */
export interface PositionedGlyph {
  /** The provider's glyph id, or -1 when the face has no glyph for this codepoint (.notdef). */
  glyphId: number;
  codepoint: number;
  /** Index of the first UTF-16 code unit of this glyph's cluster in the block's plain text. */
  cluster: number;
  x: number;
  y: number;
  advance: number;
  /**
   * How much of `x`/`y` is GPOS mark attachment rather than the pen — 0 for everything that is not an
   * attached mark.
   *
   * Present because the two passes that rebase a line into block coordinates would otherwise ERASE the
   * attachment: they assign `g.y = lineBaseline`, which is correct for every glyph that sits on the
   * baseline and silently drops a diacritic back onto it. It is also what a caller needs to recover the
   * unattached pen position, e.g. to draw a caret.
   */
  markDx: number;
  markDy: number;

  /**
   * Whether GPOS mark attachment actually PLACED this glyph — true only when the shaper returned an
   * anchor pair for it.
   *
   * Separate from `markDx`/`markDy` because those cannot answer it, in two independent ways, and a
   * test that inferred attachment from them was wrong in both directions:
   *
   *  - **A legitimate anchor can be (0, 0).** `dx ?? 0` in `applyShapedRun` turns "no anchor found"
   *    and "the anchor resolved to zero" into the same number. The shaper draws that line — it
   *    returns a null offset for a mark that found none, and omits the fields rather than sending
   *    zeros — and this field is what carries it the rest of the way.
   *  - **`markDx` is not purely an anchor offset in LTR.** The intervening advances are folded into
   *    it (`fontFile.ts` `placeMarks`), so a mark that attached at (0, 0) still shows a non-zero
   *    `markDx` from the `-baseAdvance` correction alone. Going forward they are subtracted, going
   *    backward added, so in RTL there is nothing in between and the same value IS the anchor offset.
   *    `markDx !== 0` therefore means different things in the two directions.
   */
  attached: boolean;
}

/** A maximal span with one style, one script, one direction — the unit a rasterizer draws. */
export interface GlyphRun {
  /** Index into the block's `runs` this span came from. */
  runIndex: number;
  style: TextStyle;
  /** The face actually used for this span, after fallback. */
  font: FontIdentity;
  direction: TextDirection;
  /** The resolved bidi embedding level (even = LTR, odd = RTL). */
  level: number;
  script: string;
  glyphs: PositionedGlyph[];
  /** Left edge and baseline of the span, in block coordinates. */
  x: number;
  baseline: number;
  width: number;
  ascent: number;
  descent: number;
  /** Source range in the block's plain text (UTF-16 code units, half-open). */
  start: number;
  end: number;
}

export interface LineBox {
  index: number;
  /** Top-left of the line box, in block coordinates. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Baseline offset from the line box's TOP. */
  baseline: number;
  ascent: number;
  descent: number;
  runs: GlyphRun[];
  /** Source range in the block's plain text (UTF-16 code units, half-open). */
  start: number;
  end: number;
  /** True when this line ended at an explicit newline rather than a wrap. */
  hardBreak: boolean;
  /** True when the line was clipped or replaced by an ellipsis under `overflow`. */
  truncated: boolean;
}

/**
 * THE NAMED THINGS A SHAPER EITHER DOES OR DOES NOT DO.
 *
 * This record exists because {@link ShaperIdentity.openTypeShaping} used to be a hand-written literal.
 * A boolean somebody types is a claim nothing can check; the honest answer stayed honest only for as
 * long as whoever edited the file remembered to keep it so — and, worse, a REAL shaper dropped in
 * behind {@link FontMetricsProvider} would not have made it true either, because no code path
 * connected the flag to the thing it describes.
 *
 * So the flag is DERIVED from this record ({@link isOpenTypeShaping}) and the record is declared next
 * to the implementation it describes. A shaper that does six of the seven cannot report `true` by
 * forgetting, and a caller that needs exactly one of them (`reordering`, say, for Devanagari) asks for
 * that one instead of for the conjunction.
 *
 * A declaration is still a claim, and a claim needs evidence: `text/fixtures/shaping.ts` is the corpus
 * that has to pass before any of these may be set, and `shaping.test.ts` is what runs it.
 */
export interface ShapingCapabilities {
  /** GSUB 1/4 through `init`/`medi`/`fina`/`isol` — Arabic joins into words rather than a row of
   *  isolated letters. */
  contextualForms: boolean;
  /** GSUB 4 (`liga`/`rlig`/`ccmp`) — `fi`, and the MANDATORY Arabic lam-alef. */
  ligatures: boolean;
  /** GSUB 5/6, contextual and chaining contextual substitution — where a `ccmp` or an Indic font does
   *  most of its real work. */
  contextualSubstitution: boolean;
  /** GPOS 4/6 (`mark`/`mkmk`) — a diacritic over its letterform instead of over the pen. */
  markAttachment: boolean;
  /** GPOS 5 — a mark on ONE COMPONENT of a ligature. Needs component indices tracked through GSUB. */
  markToLigature: boolean;
  /** GPOS 3 — cursive attachment, which is what makes Nastaliq and every sloping connected script sit
   *  on its joining path. */
  cursiveAttachment: boolean;
  /** GPOS 7/8 — contextual and chaining contextual positioning. */
  contextualPositioning: boolean;
  /**
   * The LOOKUP FLAG's glyph filtering — IgnoreBaseGlyphs, IgnoreLigatures, IgnoreMarks,
   * MarkAttachmentType and UseMarkFilteringSet, resolved against GDEF.
   *
   * A capability rather than a clause in a prose conformance string, which is what it used to be.
   * The prose could stop being true and nothing could go red; here the corpus's own rule applies —
   * declared `true`, therefore proven by a face this repository BUILDS. And it is not a nicety: a
   * lookup that cannot see marks MATCHES ACROSS them, so without it a shaper can implement GSUB 4,
   * 5 and 6 and GPOS 3 exactly and still get real text wrong, because a font's rules are written on
   * the assumption that the flag is honoured.
   */
  glyphFiltering: boolean;
  /** The script-specific reordering Devanagari, Bengali, Khmer, Myanmar and Tai Tham require: a
   *  pre-base matra is STORED after its consonant and DRAWN before it. Nothing else can substitute. */
  reordering: boolean;
  /**
   * OpenType Font Variations — shaping at a named point in a variable face's design space
   * (`fvar`/`gvar`/`HVAR`, and the `rvrn` feature).
   *
   * Reported, and deliberately NOT part of {@link FULL_OPENTYPE_SHAPING}: a face with no `fvar` cannot
   * be varied, so requiring it would make the conjunction depend on the FACE rather than on the
   * shaper, and every static font would then read as "not shaping".
   */
  variations: boolean;
}

/** Nothing declared. What a provider with no `shape` hook gets. */
export const NO_SHAPING: ShapingCapabilities = {
  contextualForms: false,
  ligatures: false,
  contextualSubstitution: false,
  markAttachment: false,
  markToLigature: false,
  cursiveAttachment: false,
  contextualPositioning: false,
  reordering: false,
  glyphFiltering: false,
  variations: false,
};

/**
 * The capabilities that must ALL hold before a plan may say `openTypeShaping: true`.
 *
 * `variations` is excluded on purpose — see {@link ShapingCapabilities.variations}.
 */
export const FULL_OPENTYPE_SHAPING = [
  "contextualForms",
  "ligatures",
  "contextualSubstitution",
  "markAttachment",
  "markToLigature",
  "cursiveAttachment",
  "contextualPositioning",
  "reordering",
  "glyphFiltering",
] as const satisfies readonly (keyof ShapingCapabilities)[];

/** The single derivation of the boolean. Nothing else may compute it, and nothing may assign it. */
export function isOpenTypeShaping(c: ShapingCapabilities): boolean {
  return FULL_OPENTYPE_SHAPING.every((k) => c[k]);
}

/** One of the capabilities the conjunction is over. NOT every key of the record: `variations` is a
 *  fact about the FACE and is deliberately outside {@link FULL_OPENTYPE_SHAPING}. */
export type ShapingRequirement = (typeof FULL_OPENTYPE_SHAPING)[number];

/**
 * The capabilities a plan is missing before it could claim full OpenType shaping.
 *
 * Typed as `ShapingRequirement[]` and not `Array<keyof ShapingCapabilities>`, because the wider type
 * is a lie the callers pay for: it can never contain `variations`, and a consumer that wants to say
 * what each gap COSTS would otherwise have to write a sentence for a key this function cannot return.
 */
export function missingShapingCapabilities(c: ShapingCapabilities): ShapingRequirement[] {
  return FULL_OPENTYPE_SHAPING.filter((k) => !c[k]);
}

/** Which shaper produced a plan, and to what conformance. A report quotes this verbatim. */
export interface ShaperIdentity {
  id: string;
  version: string;
  /** The metrics provider's identity — the same text with different metrics is a different layout. */
  metrics: string;
  /** Named conformance, not a boolean: "UAX#9 P2-P3, X1-X8, W1-W7, N0-N2, I1-I2, L1-L2". */
  bidi: string;
  lineBreak: string;
  /**
   * What the shaper behind this plan DECLARES it implements, item by item.
   *
   * This is the primary fact; {@link ShaperIdentity.openTypeShaping} is a function of it. Ask this
   * record for the capability you actually need — `capabilities.reordering` is the question "is
   * Devanagari safe", and the conjunction is not.
   */
  capabilities: ShapingCapabilities;
  /**
   * True when the shaper does real OpenType SHAPING — every entry of {@link FULL_OPENTYPE_SHAPING}.
   *
   * DERIVED, never assigned: `layoutText` computes it with {@link isOpenTypeShaping} from
   * `capabilities`, so a shaper that implements six of the seven cannot report `true`. Kerning is
   * POSITIONING, not substitution, and is reported separately by {@link ShaperIdentity.kerning}:
   * applying a GPOS pair adjustment does not make a shaper, and collapsing the two into one boolean is
   * how an overclaim gets made.
   */
  openTypeShaping: boolean;
  /** Named conformance for the horizontal positioning actually applied, in the same style as `bidi`:
   *  e.g. "none (the metrics provider supplies no kerning)" or
   *  "GPOS PairPos formats 1-2 + legacy kern format 0, all scripts, adjacent pairs only". */
  kerning: string;
  /**
   * A NAMED conformance for GLYPH SUBSTITUTION — which GSUB lookup types ran, which were refused, and
   * which features actually changed a glyph — or why none did.
   *
   * Separate from {@link ShaperIdentity.openTypeShaping} for the reason `kerning` is separate: doing
   * SOME of what a shaper does is not being a shaper, and a boolean cannot say which part. A caller
   * deciding whether Arabic is safe and whether Devanagari is not needs the sentence.
   */
  substitution: string;
}

export interface TextLayoutPlan {
  /** Content-addressed identity of the whole plan — part of every render cache key. */
  digest: string;
  block: TextBlock;
  /** The block's runs joined — the accessibility text, and the index space every `cluster` refers to. */
  plainText: string;
  lines: LineBox[];
  /** The measured ink+line box of all lines together. */
  width: number;
  height: number;
  /** The paragraph embedding level actually used (0 = LTR, 1 = RTL). */
  paragraphLevel: number;
  /** Every face actually used, with digests — cache identity and the report's font list. */
  fonts: FontIdentity[];
  /** Codepoints no face in the chain could render. Non-empty means a report MUST say so. */
  missingCodepoints: number[];
  /** Faces that were substituted for an unavailable request. */
  substitutions: Array<{ requested: string; used: string }>;
  /** How many advances the metrics provider ESTIMATED rather than knew. Non-zero means the layout is
   *  approximate, and a report must say so — an estimate that nothing counts is a lie by omission. */
  approximateAdvances: number;
  /** True when the laid-out text did not fit the block's box. */
  overflowed: boolean;
  shaper: ShaperIdentity;
}

/** Where a caret sits for a source index — what a text editor needs from the same plan a renderer uses. */
export interface CaretPosition {
  x: number;
  y: number;
  height: number;
  line: number;
  /** The direction of the run the caret is in, which is what decides which side of a glyph it draws on. */
  direction: TextDirection;
}

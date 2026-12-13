/**
 * FONT METRICS PROVIDERS — where advance widths come from, made a dependency instead of an assumption.
 *
 * The layout engine never measures anything itself. It asks a provider, and the provider's identity is
 * part of the layout plan's digest, because the SAME text laid out against browser metrics and against
 * AFM metrics is genuinely two different layouts and a cache that conflates them is a bug that shows
 * up as a deck exporting with different line breaks than it displays.
 *
 * Two ship here:
 *
 * - {@link builtinMetricsProvider} — deterministic, no DOM, no font files. Exact for the 14 standard
 *   PDF faces; an explicit, reported ESTIMATE for anything else. This is what the api Worker, the eval
 *   Lambdas and every test use, and it is why a headless render is reproducible.
 * - {@link canvasMetricsProvider} — wraps any Canvas2D-ish `measureText`, so the browser (and
 *   `@napi-rs/canvas` in a Lambda) measures with the real installed face.
 */

import { AFM_FACES, base14Name, type AfmFace } from "./afm.js";
import type { FontIdentity, ShapingCapabilities, TextDirection } from "./types.js";
import { NO_SHAPING } from "./types.js";

/** Vertical metrics, normalized so that 1 = one em. */
export interface FontMetrics {
  ascent: number;
  descent: number;
  lineGap: number;
  capHeight: number;
  xHeight: number;
}

/** One advance, and whether the provider actually knows it. */
export interface AdvanceResult {
  /** Advance in em units (multiply by the font size to get block units). */
  advance: number;
  /** False when the value is an estimate. A plan counts these and a report names the count. */
  exact: boolean;
  /** False when no face in the chain has a glyph for this codepoint. */
  hasGlyph: boolean;
  /** A stable glyph identifier where the provider has one; -1 otherwise. */
  glyphId: number;
}

/**
 * ONE GLYPH A SHAPER PRODUCED — addressed by CLUSTER, not by codepoint index.
 *
 * The earlier shape of this was `{ index, length }`: "this glyph came from codepoint `index` and ate
 * `length` of them". That can say `fi`, and it cannot say either of the two things a real shaper does
 * every day:
 *
 *   ONE TO MANY   a codepoint that becomes several glyphs. Two glyphs would carry the same `index`,
 *                 and the consumer — which stored a glyph ON a per-codepoint cell — kept the last one.
 *   REORDERING    Devanagari stores a pre-base matra AFTER its consonant and DRAWS it before. Output
 *                 order and codepoint order differ, and an array indexed by codepoint cannot hold that.
 *
 * So: glyphs come back in OUTPUT ORDER, and each names the first codepoint of its CLUSTER. Several
 * glyphs may share a cluster; a cluster may span several codepoints. This is HarfBuzz's own contract,
 * and it is the reason reordering is safe to express — a shaper MERGES clusters when it reorders, so
 * reordering is always contained inside one cluster and never crosses a boundary the layout uses for
 * line breaking or for a caret.
 */
export interface ShapedRunGlyph {
  glyph: number;
  /**
   * Index, into the request's `codepoints`, of the FIRST codepoint of this glyph's cluster.
   *
   * A cluster runs from here to the next distinct cluster start (in ascending codepoint order,
   * whatever the output order is), so `length` no longer has to be stated and cannot disagree.
   */
  cluster: number;
  /** Advance in EM units, so the caller scales by `sizePx` exactly as it does for `advance()`. */
  advance: number;
  /**
   * Where this glyph's INK goes relative to ITS OWN pen, in EM units, y DOWN like everything else in a
   * layout. Set by GPOS mark attachment and by cursive attachment.
   *
   * "Its own pen" is the load-bearing half. An anchor pair is stated relative to the BASE's origin, so
   * a shaper must fold the advances between the base and the mark into this number — subtracting them
   * going forward, adding them going back. Leaving that out puts a Latin diacritic exactly one base
   * advance to the right, i.e. over the NEXT letter, which is what this package did until the fixture
   * corpus measured it.
   *
   * Separate from `advance` because they are different quantities: attachment moves ink and leaves the
   * pen alone, which is exactly what a zero-advance combining mark needs. A shaper that folded the two
   * would push every glyph after the mark sideways.
   */
  dx?: number;
  dy?: number;
}

export interface ShapedRun {
  /** In OUTPUT order — left to right for an LTR run, and for an RTL run in the order the run's glyphs
   *  are drawn once the line has been reordered. */
  glyphs: ShapedRunGlyph[];
  /** Feature tags that actually changed a glyph. */
  applied: string[];
  /** The NAMED conformance for what shaping did and did not do — quoted verbatim into the plan. */
  conformance: string;
}

/**
 * EVERYTHING A SHAPER NEEDS TO SHAPE ONE RUN.
 *
 * The previous signature was `(font, codepoints)`, which is enough for `cmap` plus a joining table and
 * not enough for anything else. A full shaper selects lookups by SCRIPT and by LANGUAGE, needs the
 * run's DIRECTION to know which way to walk and which way to fold attachment offsets, and applies the
 * FEATURES the document asked for. `TextStyle.features` and `TextStyle.language` existed on the schema
 * and were dropped on the floor before this: the document could say `["liga", "onum"]` and nothing
 * downstream ever saw it.
 *
 * Script and direction come from the ENGINE's own itemization and bidi resolution rather than from the
 * shaper guessing again — two answers to one question is the failure this package exists to prevent.
 */
export interface ShapeRequest {
  font: FontIdentity;
  codepoints: readonly number[];
  /** ISO 15924, from `itemizeScripts` — the run is one script by construction. */
  script: string;
  /** From the resolved UAX#9 level of the run, never re-derived. */
  direction: TextDirection;
  /** BCP-47, from the style or the block. */
  language?: string;
  /** OpenType feature tags the document asked to enable. */
  features?: readonly string[];
  /** Variable-font axis coordinates in user units, keyed by four-character axis tag. */
  variations?: Readonly<Record<string, number>>;
}

export interface FontMetricsProvider {
  readonly id: string;
  readonly version: string;
  /**
   * What this provider's shaper implements, item by item — the fact `plan.shaper.openTypeShaping` is
   * DERIVED from. Absent means {@link NO_SHAPING}.
   *
   * It lives on the provider rather than on a `ShapedRun` because it must not flicker per run: a face
   * with no GSUB does not make the shaper less capable, it makes the face emptier, and those are
   * different sentences. What the FACE offered for one run is `ShapedRun.conformance`.
   */
  readonly shapingCapabilities?: ShapingCapabilities;
  /** A NAMED conformance for whatever `kern` implements — "GPOS PairPos formats 1-2 ...", not a
   *  boolean. A layout plan quotes it verbatim in `shaper.kerning`, so the claim lives where the
   *  knowledge is: only the provider knows which tables it actually read. Absent when `kern` is. */
  readonly kerningConformance?: string;
  /** Resolve a request to the face actually used for `codepoint` (this is where fallback happens). */
  resolve(font: FontIdentity, codepoint: number): FontIdentity;
  metrics(font: FontIdentity): FontMetrics;
  advance(font: FontIdentity, codepoint: number): AdvanceResult;
  /**
   * Shape a whole run: contextual form selection and ligature substitution.
   *
   * RUN-AWARE, unlike `advance`, because that is the nature of the problem — which form an Arabic
   * letter takes depends on its neighbours, and a ligature is by definition several codepoints. A
   * provider that cannot shape omits this, and `layoutText` then uses `cmap` glyphs unchanged, which
   * is correct for Latin and visibly wrong for Arabic exactly as it was before.
   *
   * It returns ADVANCES as well as glyphs because only the provider can measure a glyph it just
   * substituted: a ligature's advance is the ligature glyph's, not the sum of its components'.
   */
  shape?(request: ShapeRequest): ShapedRun | null;
  /** Optional kerning between an adjacent pair, in em units. */
  kern?(font: FontIdentity, left: number, right: number): number;
}

const DEFAULT_LINE_GAP = 0.12;

function isItalic(f: FontIdentity): boolean {
  return f.style === "italic" || f.style === "oblique";
}

// ── the built-in, deterministic provider ─────────────────────────────────────────────────────────

/**
 * Estimated advances for what the AFM tables do not cover, by category. Every one of these is REPORTED
 * as inexact — the point is not that they are good, it is that a caller can tell the difference between
 * "measured" and "guessed", which no previous path in this repo could.
 */
function estimateAdvance(cp: number, face: AfmFace): number {
  if (cp === 0x0009) return face.widths[0]! / 1000; // tab measured as a space; the layout expands it
  if (cp === 0x00a0 || cp === 0x202f || cp === 0x2007) return face.widths[0]! / 1000;
  // Combining marks and zero-width formatting take no space at all.
  if ((cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x064b && cp <= 0x065f) || (cp >= 0xfe00 && cp <= 0xfe0f))
    return 0;
  if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return 0;
  // Fullwidth / CJK / Hangul / emoji: one em.
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
    return 1;
  // Latin-1 supplement, Greek, Cyrillic and the rest of the BMP: the face's lowercase-`n` advance, which
  // is the closest single number to an average letter in any of them.
  return face.widths["n".charCodeAt(0) - 32]! / 1000;
}

/**
 * A deterministic provider backed by the Adobe base-14 metrics.
 *
 * `source` on the resolved font says which happened: `builtin-metrics` when the requested family maps
 * onto a base-14 face by name, `substituted` when it does not and the metrics are a stand-in.
 */
export function builtinMetricsProvider(): FontMetricsProvider {
  const faceFor = (f: FontIdentity): AfmFace =>
    AFM_FACES[base14Name(f.family, f.weight, isItalic(f))]!;

  return {
    id: "commandagi/builtin-afm",
    version: "1",
    // Stated rather than omitted: the AFM tables are advance widths and nothing else, and there is no
    // font file behind them to shape with.
    shapingCapabilities: NO_SHAPING,
    resolve(font) {
      const name = base14Name(font.family, font.weight, isItalic(font));
      const direct = font.family.trim().toLowerCase();
      const exactBase14 = Object.keys(AFM_FACES).some((k) => k.toLowerCase() === direct)
        || /^(helvetica|arial|times|times new roman|courier|courier new)$/.test(direct);
      return {
        ...font,
        resolved: name,
        source: exactBase14 ? "builtin-metrics" : "substituted",
        digest: `afm:${name}`,
      };
    },
    metrics(font) {
      const face = faceFor(font);
      return {
        ascent: face.ascent / 1000,
        descent: -face.descent / 1000,
        lineGap: DEFAULT_LINE_GAP,
        capHeight: face.capHeight / 1000,
        xHeight: face.xHeight / 1000,
      };
    },
    advance(font, codepoint) {
      const face = faceFor(font);
      if (codepoint >= 32 && codepoint <= 126) {
        return {
          advance: face.widths[codepoint - 32]! / 1000,
          exact: true,
          hasGlyph: true,
          glyphId: codepoint,
        };
      }
      const printable = codepoint >= 32 && codepoint !== 0x7f;
      return {
        advance: printable ? estimateAdvance(codepoint, face) : 0,
        exact: false,
        hasGlyph: printable,
        glyphId: printable ? codepoint : -1,
      };
    },
  };
}

// ── the canvas-backed provider ───────────────────────────────────────────────────────────────────

/** The minimal surface both a DOM `CanvasRenderingContext2D` and `@napi-rs/canvas` satisfy. */
export interface TextMeasureContext {
  font: string;
  measureText(text: string): {
    width: number;
    actualBoundingBoxAscent?: number;
    actualBoundingBoxDescent?: number;
    fontBoundingBoxAscent?: number;
    fontBoundingBoxDescent?: number;
  };
}

/** The CSS `font` shorthand for a face at 1000px — measuring at a large size and dividing keeps the
 *  sub-pixel quantisation of `measureText` from rounding a per-glyph advance to nothing. */
export function cssFontString(font: FontIdentity, sizePx: number): string {
  const style = font.style === "normal" ? "" : `${font.style} `;
  const stretch = font.stretch && font.stretch !== 100 ? `${font.stretch}% ` : "";
  return `${style}${stretch}${font.weight} ${sizePx}px ${font.resolved ?? font.family}`;
}

const MEASURE_EM = 1000;

/**
 * Measure with a real Canvas2D context. `fallbackFamilies` is the chain appended to every request, so a
 * codepoint the primary face lacks is measured against the face that will actually draw it.
 *
 * The `id` includes the caller-supplied `platform` string because the same code measuring on macOS and
 * on a Linux Lambda produces different numbers, and a cache that cannot tell them apart is a cache that
 * serves a macOS layout to a Linux renderer.
 */
export function canvasMetricsProvider(
  ctx: TextMeasureContext,
  options: { platform: string; fallbackFamilies?: string[] } = { platform: "unknown" },
): FontMetricsProvider {
  const chain = options.fallbackFamilies ?? [];
  const advances = new Map<string, AdvanceResult>();
  const metricsCache = new Map<string, FontMetrics>();
  const builtin = builtinMetricsProvider();

  const familyList = (font: FontIdentity): string =>
    [font.resolved ?? font.family, ...chain].filter(Boolean).join(", ");

  return {
    id: `commandagi/canvas-metrics:${options.platform}`,
    version: "1",
    // A Canvas2D context shapes internally when it DRAWS a string, and exposes none of it: there is no
    // way to ask it for a glyph id, a cluster or an attachment offset. So this provider shapes nothing,
    // and the browser backend draws the plan's glyphs one at a time exactly as every other backend does.
    shapingCapabilities: NO_SHAPING,
    resolve(font) {
      return { ...font, resolved: familyList(font), source: font.source ?? "system" };
    },
    metrics(font) {
      const key = familyList(font);
      const cached = metricsCache.get(key);
      if (cached) return cached;
      ctx.font = cssFontString({ ...font, resolved: key }, MEASURE_EM);
      const m = ctx.measureText("Hxg");
      const ascent = (m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent ?? 800) / MEASURE_EM;
      const descent = (m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent ?? 200) / MEASURE_EM;
      const capM = ctx.measureText("H");
      const xM = ctx.measureText("x");
      const out: FontMetrics = {
        ascent,
        descent,
        lineGap: DEFAULT_LINE_GAP,
        capHeight: (capM.actualBoundingBoxAscent ?? ascent * MEASURE_EM) / MEASURE_EM,
        xHeight: (xM.actualBoundingBoxAscent ?? 0.5 * MEASURE_EM) / MEASURE_EM,
      };
      metricsCache.set(key, out);
      return out;
    },
    advance(font, codepoint) {
      const key = `${familyList(font)}|${font.weight}|${font.style}|${codepoint}`;
      const cached = advances.get(key);
      if (cached) return cached;
      if (codepoint < 32) {
        const zero: AdvanceResult = { advance: 0, exact: true, hasGlyph: false, glyphId: -1 };
        advances.set(key, zero);
        return zero;
      }
      ctx.font = cssFontString({ ...font, resolved: familyList(font) }, MEASURE_EM);
      const width = ctx.measureText(String.fromCodePoint(codepoint)).width / MEASURE_EM;
      // A face with no glyph draws .notdef, which measures as SOMETHING. Canvas cannot tell us it missed, so we
      // compare against what a character of the last private-use plane measures (no face draws one: it is the
      // fallback box itself) and flag a match as a probable miss rather than claiming certainty. U+FFFD is no
      // probe: a face that draws it gives its own width (DejaVu Sans: 1.03 em, its box 0.60 em), so a miss there
      // was never flagged (measured 2026-11-08).
      const probe = 0x10fffd;
      const notdef = ctx.measureText(String.fromCodePoint(probe)).width / MEASURE_EM;
      const suspect = width > 0 && Math.abs(width - notdef) < 1e-6 && codepoint !== probe;
      const out: AdvanceResult = {
        advance: width,
        exact: !suspect,
        hasGlyph: !suspect,
        glyphId: codepoint,
      };
      advances.set(key, out);
      return out;
    },
    kern: builtin.kern,
  };
}

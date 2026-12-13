/**
 * A REAL FONT FILE AS A METRICS PROVIDER AND AN OUTLINE SOURCE.
 *
 * `builtinMetricsProvider` is exact for the 14 standard PDF faces and an honest, counted ESTIMATE for
 * everything else — which is the right floor for a package that ships no font files, and the wrong
 * answer the moment a caller HAS the bytes of the face the document actually names. This is that other
 * answer: advances straight out of `hmtx`, glyph ids straight out of `cmap`, vertical metrics straight
 * out of `head`/`hhea`/`OS/2`, kerning out of the legacy `kern` table and GPOS `PairPos`, and real
 * outlines out of `glyf` or `CFF `. `AdvanceResult.exact` is TRUE here, and `plan.approximateAdvances`
 * for a document laid out against it is zero.
 *
 * ## Identity, and why the digest is in it
 *
 * The provider's `id` carries a digest of the font's own BYTES. Two builds of one family — a hinting
 * pass, a subset, a different version of the same name — are different layouts, and a cache keyed on
 * the family name would serve one document's positions to the other. That is the same rule the rest of
 * this package already lives by; it just has more teeth here, because a subset font really does have
 * different advances for the glyphs it dropped.
 *
 * ## How a backend finds the outlines
 *
 * A `TextLayoutPlan` is a value, not a handle: it carries `FontIdentity` records with digests, not
 * parsed fonts. So outlines are looked up from a REGISTRY keyed by that digest, which
 * {@link fontFileMetricsProvider} populates as a matter of construction — the provider is the thing
 * that stamps the digest onto every resolved face, so registering anywhere else could disagree with it.
 * The lookup is by content digest ONLY: there is no match-by-family-name fallback, because a
 * near-match here is a document rendered in the wrong typeface with nothing in the report to say so. A
 * plan whose faces are not registered gets `glyph-outlines-unavailable`, by name, exactly as before.
 *
 * This is deliberately a package-level registry rather than a field on `ResourceResolver`, and the
 * trade is worth stating: a resolver field would be explicit per render and impossible to forget,
 * while a content-addressed registry is global state. What makes the registry defensible is that its
 * key is a content digest, so it can never answer with the wrong font — only with no font.
 */

import { digest } from "../digest.js";
import { pathBounds, transformPath, type Mat2D, type Path } from "../2d/geometry.js";
import { readCff, type CffOutlines } from "./cff.js";
import { fontName, parseSfnt, sfntFaceCount, NAME_ID, type SfntFont } from "./sfnt.js";
import { GlyfOutlines, readCmap, type CmapSubtable } from "./truetype.js";
import type {
  AdvanceResult,
  FontMetrics,
  FontMetricsProvider,
  ShapeRequest,
  ShapedRun,
} from "./metrics.js";
import { readGsub } from "./gsub.js";
import {
  glyphSkipper,
  lookupFlagNames,
  readClassDef,
  readCoverage,
  readGdef,
  readLookupHeader,
  SKIP_NOTHING,
  type GdefTable,
  type GlyphSkip,
} from "./otlayout.js";
import { NATIVE_SHAPING_CAPABILITIES, shapeRun, substitutionConformance } from "./shape.js";
import type { FontIdentity, TextDirection } from "./types.js";

// ── the parsed font ───────────────────────────────────────────────────────────────────────────────

export interface ParsedFont {
  sfnt: SfntFont;
  /** A content digest of the face's bytes. Part of every identity this font participates in. */
  digest: string;
  /** The family name the font itself declares (name id 16, falling back to id 1). */
  family: string;
  /** The subfamily / style name (id 17, falling back to id 2). */
  subfamily: string;
  postScriptName: string;
  /** `head`'s design units per em. Advances, side bearings, kerning and vertical metrics are in these. */
  unitsPerEm: number;
  /**
   * Non-null when a CFF `FontMatrix` disagrees with `head` about the em — a real non-conformance, in
   * real shipped fonts (Hiragino: `head` 1083, `FontMatrix` 1000, 12 of the 788 faces on one machine).
   *
   * `head` WINS, and that is measured rather than assumed: the raw charstring top of 'H' in Hiragino
   * Sans GB is 766, and `OS/2`'s `sCapHeight` — defined in `head` units — is also exactly 766. So the
   * matrix is stale metadata. This field exists so the disagreement is visible instead of silently
   * resolved; applying the matrix instead would draw those faces 8.3% too large.
   */
  fontMatrixUnitsPerEm: number | null;
  numGlyphs: number;
  cmap: CmapSubtable;
  outlines: GlyfOutlines | CffOutlines;
  outlineFormat: "glyf" | "cff";
  /** Advance widths in font units, indexed by glyph id. */
  advances: Int32Array;
  /** Left side bearings in font units, indexed by glyph id. */
  leftSideBearings: Int32Array;
  metrics: FontMetrics;
  kerning: KerningTable;
  /** Where the kerning came from, for the report and for the shaper's conformance string. */
  kerningSource: "none" | "kern" | "gpos" | "kern+gpos";
  /** GPOS mark attachment — where a diacritic goes relative to what it attaches to. */
  marks: GposMarks;
  /** GPOS cursive attachment — the joining path a connected script's glyphs sit on. */
  cursive: GposCursive;
  /**
   * GDEF's glyph classes, mark attachment classes and mark glyph sets.
   *
   * On `ParsedFont` rather than read where it is used, because THREE readers need it and they must
   * agree: a lookup's filter is a function of the flag AND of this table, and two readers with two
   * copies of the classification is the defect `MarkSubtable` documents one level down.
   */
  gdef: GdefTable;
}

/**
 * Kerning, QUERIED rather than expanded.
 *
 * The obvious representation — one map entry per glyph pair — is what the first version of this file
 * did, and it is quadratic in exactly the fonts that need kerning most: a GPOS PairPos format 2 table
 * states a value per CLASS pair, and a Nastaliq or CJK face has hundreds of classes holding thousands
 * of glyphs each. Expanding `DecoTypeNastaleeqUrdu` that way exceeded V8's maximum Map size and threw
 * `Map maximum size exceeded`, which is a memory failure wearing a parser's clothes.
 *
 * So explicit pairs stay a map (there are never many) and class tables stay CLASS TABLES, resolved at
 * lookup. The measured difference is 2 of 788 faces going from "unreadable" to "reads in under a millisecond".
 */
export interface KerningTable {
  /** The advance adjustment for an adjacent glyph pair, in FONT UNITS. 0 when nothing applies. */
  lookup(left: number, right: number): number;
  /** Explicit pairs read from the legacy `kern` table and from GPOS PairPos format 1. */
  readonly explicitPairs: number;
  /** GPOS PairPos format 2 class matrices, which are never expanded per pair. */
  readonly classTables: number;
  /** Subtables refused BY NAME. A font that kerns in a way this package does not read says so here,
   *  and stays USABLE — refusing the whole face over an unreadable kern subtable cost 13 of 788. */
  readonly refusals: readonly string[];
  readonly isEmpty: boolean;
}

interface PairPosClasses {
  coverage: Set<number>;
  classDef1: Map<number, number>;
  classDef2: Map<number, number>;
  class2Count: number;
  values: Int16Array;
}

function makeKerningTable(
  pairs: Map<number, number>,
  classes: PairPosClasses[],
  refusals: string[],
): KerningTable {
  return {
    explicitPairs: pairs.size,
    classTables: classes.length,
    refusals,
    isEmpty: pairs.size === 0 && classes.length === 0,
    lookup(left, right) {
      const explicit = pairs.get(pairKey(left, right));
      if (explicit != null) return explicit;
      for (const c of classes) {
        if (!c.coverage.has(left)) continue;
        const c1 = c.classDef1.get(left) ?? 0;
        const c2 = c.classDef2.get(right) ?? 0;
        const v = c.values[c1 * c.class2Count + c2] ?? 0;
        if (v !== 0) return v;
      }
      return 0;
    },
  };
}

export interface ParseFontOptions {
  /** Which face of a `ttcf` collection to read. */
  faceIndex?: number;
}

/**
 * Parse a font file into everything a layout and a renderer need.
 *
 * Refusals are BY NAME throughout — an unreadable wrapper, an unreadable `cmap` format, a CFF2 table,
 * a composite glyph placed by point-matching. Nothing degrades silently into a plausible glyph.
 */
export function parseFont(bytes: Uint8Array, options: ParseFontOptions = {}): ParsedFont {
  const faceIndex = options.faceIndex ?? 0;
  const sfnt = parseSfnt(bytes, faceIndex);
  const cmap = readCmap(sfnt);

  const outlines: GlyfOutlines | CffOutlines =
    sfnt.flavour === "cff" ? readCff(sfnt) : new GlyfOutlines(sfnt);
  const outlineFormat: "glyf" | "cff" = sfnt.flavour === "cff" ? "cff" : "glyf";

  const { advances, leftSideBearings } = readHmtx(sfnt);
  const kern = readKernTable(sfnt);
  const gpos = readGposKerning(sfnt);
  const gdef = readGdef(sfnt);
  const marks = readGposMarks(sfnt);
  const cursive = readGposCursive(sfnt, gdef);
  const pairs = new Map<number, number>(kern.pairs);
  for (const [k, v] of gpos.pairs) pairs.set(k, v);
  const kerning = makeKerningTable(pairs, gpos.classes, [...kern.refusals, ...gpos.refusals]);
  const fromKern = kern.pairs.size > 0;
  const fromGpos = gpos.pairs.size > 0 || gpos.classes.length > 0;
  const kerningSource: ParsedFont["kerningSource"] =
    fromKern && fromGpos ? "kern+gpos" : fromGpos ? "gpos" : fromKern ? "kern" : "none";

  const family = fontName(sfnt, NAME_ID.typographicFamily) ?? fontName(sfnt, NAME_ID.family) ?? "";
  const subfamily = fontName(sfnt, NAME_ID.typographicSubfamily) ?? fontName(sfnt, NAME_ID.subfamily) ?? "";
  const postScriptName = fontName(sfnt, NAME_ID.postScriptName) ?? family;

  const parsed: ParsedFont = {
    sfnt,
    digest: digest({ bytes, faceIndex }),
    family,
    subfamily,
    postScriptName,
    unitsPerEm: sfnt.head.unitsPerEm,
    fontMatrixUnitsPerEm:
      outlineFormat === "cff" && outlines.unitsPerEm !== sfnt.head.unitsPerEm
        ? outlines.unitsPerEm
        : null,
    numGlyphs: sfnt.numGlyphs,
    cmap,
    outlines,
    outlineFormat,
    advances,
    leftSideBearings,
    metrics: { ascent: 0, descent: 0, lineGap: 0, capHeight: 0, xHeight: 0 },
    kerning,
    kerningSource,
    marks,
    cursive,
    gdef,
  };
  parsed.metrics = deriveMetrics(parsed);
  return parsed;
}

/** How many faces a `ttcf` collection holds. 1 for a plain font file. */
export { sfntFaceCount };

function readHmtx(font: SfntFont): { advances: Int32Array; leftSideBearings: Int32Array } {
  const rec = font.tables.get("hmtx");
  if (!rec) throw new Error("corrupt font: no 'hmtx' table");
  const n = font.numGlyphs;
  const runs = font.hhea.numberOfHMetrics;
  if (runs < 1) throw new Error("corrupt font: 'hhea' declares zero horizontal metrics");
  const advances = new Int32Array(n);
  const lsbs = new Int32Array(n);
  const view = new DataView(font.bytes.buffer, font.bytes.byteOffset, font.bytes.byteLength);
  let at = rec.offset;
  let last = 0;
  for (let g = 0; g < n; g++) {
    if (g < runs) {
      last = view.getUint16(at, false);
      advances[g] = last;
      lsbs[g] = view.getInt16(at + 2, false);
      at += 4;
    } else {
      // Past numberOfHMetrics the table degenerates into left-side bearings only, and every remaining
      // glyph shares the LAST advance — that is how a monospaced or CJK font stays small.
      advances[g] = last;
      lsbs[g] = at + 1 < rec.offset + rec.length ? view.getInt16(at, false) : 0;
      at += 2;
    }
  }
  return { advances, leftSideBearings: lsbs };
}

const USE_TYPO_METRICS = 0x0080;

/**
 * Vertical metrics in em units.
 *
 * Which numbers: `OS/2`'s sTypo* when the face sets USE_TYPO_METRICS (fsSelection bit 7), which is the
 * face saying "these are the line metrics I mean"; `hhea` otherwise, because that is what every
 * rasterizer has historically used and matching it is what keeps a headless line box the same height
 * as a browser's. `usWin*` is the last resort, for the small number of faces whose `hhea` is zero.
 *
 * `capHeight`/`xHeight` come from `OS/2` version 2 when published and are otherwise MEASURED from the
 * 'H' and 'x' outlines — an exact number from the font, not a ratio-of-em guess.
 */
function deriveMetrics(font: ParsedFont): FontMetrics {
  const upem = font.unitsPerEm;
  const { hhea, os2 } = font.sfnt;
  const typo = os2 && (os2.fsSelection & USE_TYPO_METRICS) !== 0;
  let ascent = typo && os2 ? os2.sTypoAscender : hhea.ascender;
  let descent = typo && os2 ? -os2.sTypoDescender : -hhea.descender;
  let lineGap = typo && os2 ? os2.sTypoLineGap : hhea.lineGap;
  if (ascent === 0 && descent === 0 && os2) {
    ascent = os2.usWinAscent;
    descent = os2.usWinDescent;
    lineGap = 0;
  }
  const capHeight = os2?.sCapHeight ?? glyphTopFor(font, 0x48) ?? ascent;
  const xHeight = os2?.sxHeight ?? glyphTopFor(font, 0x78) ?? Math.round(ascent * 0.5);
  return {
    ascent: ascent / upem,
    descent: descent / upem,
    lineGap: lineGap / upem,
    capHeight: capHeight / upem,
    xHeight: xHeight / upem,
  };
}

/** The top of a codepoint's outline in font units — an exact measurement, or null if it has none. */
function glyphTopFor(font: ParsedFont, codepoint: number): number | null {
  const gid = font.cmap.map.get(codepoint);
  if (gid == null) return null;
  const bounds = pathBounds(font.outlines.path(gid));
  // Outlines are y-UP here, so the visual top is the MAXIMUM y.
  return bounds && bounds.height > 0 ? Math.round(bounds.y + bounds.height) : null;
}

// ── kerning ───────────────────────────────────────────────────────────────────────────────────────

const pairKey = (left: number, right: number): number => left * 65536 + right;

/**
 * The legacy `kern` table, format 0 only.
 *
 * Both container shapes are read: the Microsoft one (`version` 0, 16-bit subtable lengths) and Apple's
 * (`version` 0x00010000, 32-bit lengths and a different coverage byte order). Format 2 — a class-based
 * two-dimensional array — is REFUSED BY NAME rather than skipped, because skipping it would silently
 * produce an unkerned line from a font that says it kerns. Cross-stream and minimum-value subtables
 * are likewise refused: they are not advance adjustments and treating them as such would be wrong.
 */
function readKernTable(font: SfntFont): { pairs: Map<number, number>; refusals: string[] } {
  const rec = font.tables.get("kern");
  const out = new Map<number, number>();
  const refusals: string[] = [];
  if (!rec) return { pairs: out, refusals };
  const view = new DataView(font.bytes.buffer, font.bytes.byteOffset, font.bytes.byteLength);
  const apple = view.getUint32(rec.offset, false) === 0x00010000;
  let at = rec.offset + (apple ? 8 : 4);
  const nTables = apple ? view.getUint32(rec.offset + 4, false) : view.getUint16(rec.offset + 2, false);
  const end = rec.offset + rec.length;

  for (let t = 0; t < nTables && at + 6 <= end; t++) {
    let format: number;
    let horizontal: boolean;
    let crossStream: boolean;
    let minimum: boolean;
    let length: number;
    let dataAt: number;
    if (apple) {
      length = view.getUint32(at, false);
      const coverage = view.getUint16(at + 4, false);
      format = coverage & 0x00ff;
      horizontal = (coverage & 0x8000) === 0;
      crossStream = (coverage & 0x4000) !== 0;
      minimum = false;
      dataAt = at + 8;
    } else {
      length = view.getUint16(at + 2, false);
      const coverage = view.getUint16(at + 4, false);
      format = coverage >> 8;
      horizontal = (coverage & 0x0001) !== 0;
      minimum = (coverage & 0x0002) !== 0;
      crossStream = (coverage & 0x0004) !== 0;
      dataAt = at + 6;
    }
    if (length <= 0) break;
    if (!horizontal || crossStream || minimum) {
      // Named, and SKIPPED rather than fatal: a vertical or cross-stream subtable is not an advance
      // adjustment at all, and refusing the whole face over it made 5 of 788 installed faces
      // unreadable for a reason that only affects their kerning.
      refusals.push(
        `'kern' subtable ${t}: ${!horizontal ? "vertical" : crossStream ? "cross-stream" : "minimum-value"}, which is not a horizontal advance adjustment`,
      );
      at += length;
      continue;
    }
    if (format !== 0) {
      refusals.push(
        `'kern' subtable ${t}: format ${format} (only format 0, the sorted pair list, is read; 1 is an Apple state machine, 2 a class array, 3 a compact array)`,
      );
      at += length;
      continue;
    }
    const nPairs = view.getUint16(dataAt, false);
    let p = dataAt + 8; // nPairs, searchRange, entrySelector, rangeShift
    for (let k = 0; k < nPairs && p + 6 <= end; k++, p += 6) {
      const left = view.getUint16(p, false);
      const right = view.getUint16(p + 2, false);
      const value = view.getInt16(p + 4, false);
      if (value !== 0) out.set(pairKey(left, right), value);
    }
    at += length;
  }
  return { pairs: out, refusals };
}

/**
 * GPOS `PairPos`, formats 1 (explicit pairs) and 2 (class pairs), for every lookup a `kern` feature
 * names — in every script, because the alternative is a script-selection policy this shaper does not
 * have and a claim it could not keep.
 *
 * Only the first value record's X ADVANCE is taken. `XPlacement`/`YPlacement`, device tables, and a
 * second glyph's value record are read for their SIZE (so the record stride is right) and otherwise
 * ignored: this is a kerning provider, not a positioning engine, and pretending otherwise is how a
 * half-shaper gets shipped. Lookup type 9 (Extension) is followed. Mark attachment (types 4-6),
 * cursive attachment (3) and contextual positioning (7-8) are NOT applied, and the shaper's
 * conformance string says so.
 */
interface GposKerning {
  pairs: Map<number, number>;
  classes: PairPosClasses[];
  refusals: string[];
}

function readGposKerning(font: SfntFont): GposKerning {
  const out: GposKerning = { pairs: new Map(), classes: [], refusals: [] };
  const rec = font.tables.get("GPOS");
  if (!rec) return out;
  const b = font.bytes;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (at: number): number => view.getUint16(at, false);
  const i16 = (at: number): number => view.getInt16(at, false);
  const base = rec.offset;
  if (u16(base) !== 1) throw new Error(`unsupported GPOS major version ${u16(base)} (only 1 is defined)`);
  const featureListAt = base + u16(base + 6);
  const lookupListAt = base + u16(base + 8);

  const wanted = new Set<number>();
  const featureCount = u16(featureListAt);
  for (let i = 0; i < featureCount; i++) {
    const recAt = featureListAt + 2 + i * 6;
    const tag =
      String.fromCharCode(b[recAt]!) + String.fromCharCode(b[recAt + 1]!) +
      String.fromCharCode(b[recAt + 2]!) + String.fromCharCode(b[recAt + 3]!);
    if (tag !== "kern") continue;
    const featureAt = featureListAt + u16(recAt + 4);
    const n = u16(featureAt + 2);
    for (let k = 0; k < n; k++) wanted.add(u16(featureAt + 4 + k * 2));
  }
  if (!wanted.size) return out;

  const lookupCount = u16(lookupListAt);
  for (const index of wanted) {
    if (index >= lookupCount) continue;
    const lookupAt = lookupListAt + u16(lookupListAt + 2 + index * 2);
    const type = u16(lookupAt);
    const subCount = u16(lookupAt + 4);
    for (let s = 0; s < subCount; s++) {
      let subAt = lookupAt + u16(lookupAt + 6 + s * 2);
      let effectiveType = type;
      if (type === 9) {
        // Extension: the real lookup type and a 32-bit offset from the extension subtable itself.
        effectiveType = u16(subAt + 2);
        subAt = subAt + view.getUint32(subAt + 4, false);
      }
      if (effectiveType !== 2) {
        // Named once per lookup type, so a face whose kerning lives in a contextual lookup says so
        // rather than quietly coming out unkerned.
        const name = `GPOS lookup type ${effectiveType}`;
        if (!out.refusals.includes(name)) out.refusals.push(`${name} is not applied (only PairPos is)`);
        continue;
      }
      readPairPos(u16, i16, subAt, out);
    }
  }
  return out;
}

const VALUE_X_ADVANCE = 0x0004;

function valueRecordSize(format: number): number {
  let n = 0;
  for (let bit = 0; bit < 8; bit++) if (format & (1 << bit)) n += 2;
  return n;
}

/** The X advance inside a value record, or 0 when the format does not carry one. */
function xAdvanceOf(i16: (at: number) => number, at: number, format: number): number {
  if (!(format & VALUE_X_ADVANCE)) return 0;
  let offset = 0;
  if (format & 0x0001) offset += 2; // XPlacement
  if (format & 0x0002) offset += 2; // YPlacement
  return i16(at + offset);
}

function readPairPos(
  u16: (at: number) => number,
  i16: (at: number) => number,
  at: number,
  out: GposKerning,
): void {
  const format = u16(at);
  const coverage = readCoverage(u16, at + u16(at + 2));
  const valueFormat1 = u16(at + 4);
  const valueFormat2 = u16(at + 6);
  const size1 = valueRecordSize(valueFormat1);
  const size2 = valueRecordSize(valueFormat2);

  if (format === 1) {
    const pairSetCount = u16(at + 8);
    for (let i = 0; i < pairSetCount && i < coverage.length; i++) {
      const left = coverage[i]!;
      const setAt = at + u16(at + 10 + i * 2);
      const pairCount = u16(setAt);
      const stride = 2 + size1 + size2;
      for (let k = 0; k < pairCount; k++) {
        const p = setAt + 2 + k * stride;
        const right = u16(p);
        const adj = xAdvanceOf(i16, p + 2, valueFormat1);
        if (adj !== 0) out.pairs.set(pairKey(left, right), adj);
      }
    }
    return;
  }
  if (format === 2) {
    const classDef1 = readClassDef(u16, at + u16(at + 8));
    const classDef2 = readClassDef(u16, at + u16(at + 10));
    const class1Count = u16(at + 12);
    const class2Count = u16(at + 14);
    const stride = size1 + size2;
    const recordsAt = at + 16;
    // The class matrix is stored AS a matrix and resolved at lookup. Expanding it into per-glyph
    // pairs is quadratic in the class sizes, which is fine for a Latin face and fatal for a Nastaliq
    // one — see the `KerningTable` doc for the face that proved it.
    const values = new Int16Array(class1Count * class2Count);
    let nonZero = 0;
    for (let c1 = 0; c1 < class1Count; c1++) {
      for (let c2 = 0; c2 < class2Count; c2++) {
        const adj = xAdvanceOf(i16, recordsAt + (c1 * class2Count + c2) * stride, valueFormat1);
        values[c1 * class2Count + c2] = adj;
        if (adj !== 0) nonZero++;
      }
    }
    if (nonZero > 0)
      out.classes.push({
        coverage: new Set(coverage),
        classDef1,
        classDef2,
        class2Count,
        values,
      });
    return;
  }
  throw new Error(`unsupported GPOS PairPos format ${format} (only 1 and 2 are defined)`);
}

// ── GPOS mark attachment (types 4 and 6) ──────────────────────────────────────────────────────────

/**
 * MARK ATTACHMENT — where a diacritic actually goes.
 *
 * Without it a shaper that has done cmap, joining and ligatures still puts every Arabic vowel mark, every
 * Devanagari matra and every stacked accent at the pen position, which for a zero-advance mark means on
 * top of the base glyph's ORIGIN rather than over its letterform. Latin mostly survives this because its
 * accented letters are precomposed glyphs in `cmap`; Arabic does not, which is why `harakat` sat wrong.
 *
 * Two lookup types, one shape:
 *
 *   - **type 4, MarkToBase** (`mark` feature) — a mark attaches to the preceding BASE glyph.
 *   - **type 6, MarkToMark** (`mkmk` feature) — a mark attaches to the preceding MARK, which is how
 *     two stacked marks avoid landing on each other.
 *
 * Each carries a MarkArray (every covered mark's CLASS and its own anchor) and a base/mark2 array (per
 * covered glyph, one anchor per class). The offset is `baseAnchor - markAnchor`, in font units.
 *
 * NOT implemented, and named in the conformance string rather than silently missing: type 5
 * (MarkToLigature — a mark attaching to a specific component of a ligature), type 3 (cursive
 * attachment), and types 7-8 (contextual). MarkToLigature needs component indices this shaper does not
 * track through GSUB, and guessing a component is worse than not attaching: it puts the mark
 * confidently in the wrong place.
 */
export interface MarkAnchor {
  /** The mark class — SCOPED TO ONE SUBTABLE, which is the whole reason {@link MarkSubtable} exists. */
  cls: number;
  x: number;
  y: number;
}

/**
 * ONE MarkBasePos / MarkMarkPos SUBTABLE, kept whole.
 *
 * A mark CLASS index is defined by the subtable it appears in and means nothing outside it: subtable A
 * may number its classes 0..3 and subtable B 0..0, and they are unrelated. This reader used to merge
 * every subtable into one pair of maps, which is unsound in two ways at once — a base covered by both
 * lost the first subtable's anchors to `Map.set`, and a mark's class index then subscripted the WRONG
 * subtable's anchor array. Measured on macOS `.SF Arabic` (two MarkToBase lookups, classCount 4 and 1):
 * a fatha over a beh attached to NOTHING, so the diacritic sat at the pen — the exact defect mark
 * attachment was added to fix. The other outcome is worse than nothing: an in-range collision places
 * the mark confidently at another class's anchor.
 */
export interface MarkSubtable {
  /** The glyph that MOVES: glyph -> its class in this subtable, and its own attachment point. */
  moving: Map<number, MarkAnchor>;
  /** The glyph it moves ONTO: glyph -> one anchor per mark class of THIS subtable (null where none). */
  onto: Map<number, Array<{ x: number; y: number } | null>>;
}

export interface GposMarks {
  /** MarkToBase (type 4) subtables, in lookup order — `mark`. */
  base: MarkSubtable[];
  /** MarkToMark (type 6) subtables, in lookup order — `mkmk`. */
  mkmk: MarkSubtable[];
  refusals: string[];
}

const EMPTY_MARKS: GposMarks = { base: [], mkmk: [], refusals: [] };

export function gposMarksAreEmpty(m: GposMarks): boolean {
  return !m.base.some((t) => t.moving.size > 0) && !m.mkmk.some((t) => t.moving.size > 0);
}

function readGposMarks(font: SfntFont): GposMarks {
  const rec = font.tables.get("GPOS");
  if (!rec) return EMPTY_MARKS;
  const b = font.bytes;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (at: number): number => view.getUint16(at, false);
  const i16 = (at: number): number => view.getInt16(at, false);
  const base = rec.offset;
  if (u16(base) !== 1) throw new Error(`unsupported GPOS major version ${u16(base)} (only 1 is defined)`);
  const featureListAt = base + u16(base + 6);
  const lookupListAt = base + u16(base + 8);
  const out: GposMarks = { base: [], mkmk: [], refusals: [] };

  const wanted = new Map<number, string>();
  const featureCount = u16(featureListAt);
  for (let i = 0; i < featureCount; i++) {
    const recAt = featureListAt + 2 + i * 6;
    const tag =
      String.fromCharCode(b[recAt]!) + String.fromCharCode(b[recAt + 1]!) +
      String.fromCharCode(b[recAt + 2]!) + String.fromCharCode(b[recAt + 3]!);
    if (tag !== "mark" && tag !== "mkmk") continue;
    const featureAt = featureListAt + u16(recAt + 4);
    const n = u16(featureAt + 2);
    // A lookup named by BOTH features keeps the first tag it was seen under; in practice a face never
    // shares one, and the lookup's own TYPE is what decides how it is read below anyway.
    for (let k = 0; k < n; k++) if (!wanted.has(u16(featureAt + 4 + k * 2))) wanted.set(u16(featureAt + 4 + k * 2), tag);
  }
  if (!wanted.size) return out;

  const lookupCount = u16(lookupListAt);
  for (const index of wanted.keys()) {
    if (index >= lookupCount) continue;
    const lookupAt = lookupListAt + u16(lookupListAt + 2 + index * 2);
    const type = u16(lookupAt);
    const subCount = u16(lookupAt + 4);
    for (let s = 0; s < subCount; s++) {
      let subAt = lookupAt + u16(lookupAt + 6 + s * 2);
      let effectiveType = type;
      if (type === 9) {
        effectiveType = u16(subAt + 2);
        subAt = subAt + view.getUint32(subAt + 4, false);
      }
      // The lookup TYPE decides the reading, never the feature tag it was reached through: a face is
      // free to put a MarkToMark lookup in `mark`, and reading it as MarkToBase would attach every
      // stacked mark to the letter instead of to the mark below it.
      if (effectiveType === 4 || effectiveType === 6) {
        // A SUBTABLE of its own, never merged into a previous one: see {@link MarkSubtable}.
        const table: MarkSubtable = { moving: new Map(), onto: new Map() };
        readMarkAttachment(u16, i16, subAt, table, out.refusals);
        if (table.moving.size) (effectiveType === 4 ? out.base : out.mkmk).push(table);
      } else if (effectiveType === 5) {
        const name = "GPOS MarkToLigature (type 5)";
        if (!out.refusals.includes(name)) out.refusals.push(`${name} is not applied`);
      }
    }
  }
  return out;
}

/**
 * MarkBasePos (type 4) and MarkMarkPos (type 6) — byte-identical layouts, so one reader.
 *
 * Both are: two coverages, a class count, a MarkArray for the glyph that MOVES, and an array of
 * per-class anchors for the glyph it moves ONTO.
 */
function readMarkAttachment(
  u16: (at: number) => number,
  i16: (at: number) => number,
  at: number,
  table: MarkSubtable,
  refusals: string[],
): void {
  const { moving, onto } = table;
  const format = u16(at);
  if (format !== 1) {
    const name = `GPOS mark attachment format ${format}`;
    if (!refusals.includes(name)) refusals.push(`${name} is not applied (only 1 is defined)`);
    return;
  }
  const movingCoverage = readCoverage(u16, at + u16(at + 2));
  const ontoCoverage = readCoverage(u16, at + u16(at + 4));
  const classCount = u16(at + 6);
  const markArrayAt = at + u16(at + 8);
  const ontoArrayAt = at + u16(at + 10);

  const markCount = u16(markArrayAt);
  for (let i = 0; i < markCount && i < movingCoverage.length; i++) {
    const recAt = markArrayAt + 2 + i * 4;
    const anchorOffset = u16(recAt + 2);
    // A zero offset is "this mark declares no anchor", not "an anchor at the array's start".
    if (!anchorOffset) continue;
    const a = readAnchor(u16, i16, markArrayAt + anchorOffset);
    if (!a) continue;
    moving.set(movingCoverage[i]!, { cls: u16(recAt), x: a.x, y: a.y });
  }

  const ontoCount = u16(ontoArrayAt);
  for (let i = 0; i < ontoCount && i < ontoCoverage.length; i++) {
    const recAt = ontoArrayAt + 2 + i * classCount * 2;
    const anchors: Array<{ x: number; y: number } | null> = [];
    for (let c = 0; c < classCount; c++) {
      const off = u16(recAt + c * 2);
      anchors.push(off ? readAnchor(u16, i16, ontoArrayAt + off) : null);
    }
    onto.set(ontoCoverage[i]!, anchors);
  }
}

/**
 * An Anchor table. Formats 1, 2 and 3 all begin with the same (x, y) and this reads exactly that.
 *
 * Format 2's `anchorPoint` is a contour point index — a hint for hinted rendering that overrides the
 * coordinates at a specific ppem, and it needs the rasterized outline to use. Format 3's device tables
 * are ppem-specific deltas. Both are ignored on purpose: this layout is resolution independent, so
 * there is no ppem to look either of them up at, and the design coordinates they refine are exactly
 * what a scalable layout wants.
 */
function readAnchor(
  u16: (at: number) => number,
  i16: (at: number) => number,
  at: number,
): { x: number; y: number } | null {
  const format = u16(at);
  if (format < 1 || format > 3) return null;
  return { x: i16(at + 2), y: i16(at + 4) };
}

/**
 * APPLY mark attachment to a shaped glyph sequence, in FONT UNITS, y UP (font space).
 *
 * A mark attaches to the nearest preceding glyph it has an anchor pair with, IN THE SAME SUBTABLE: a
 * base for `mark`, another mark for `mkmk`. Four rules make this behave on real text rather than on a
 * fixture:
 *
 *   - a mark class means nothing outside its own subtable, so each subtable is searched whole and the
 *     first that yields both a mark anchor and an anchor on something before it wins. Merging them
 *     silently reads one subtable's class index into another's anchor array.
 *   - a mark's offset is relative to the glyph it attached to, so a mark on a mark INHERITS that mark's
 *     own offset. Stacked Arabic vowels otherwise all land on the base and pile up on each other.
 *   - THE INTERVENING ADVANCES ARE FOLDED IN. An anchor pair says "put the mark's anchor on the base's
 *     anchor", which is a statement about the BASE's origin, while the returned offset is relative to
 *     the MARK's own pen. Those differ by everything between them. Going FORWARD the advances are
 *     subtracted; going BACKWARD they are added — the same split HarfBuzz's
 *     `propagate_attachment_offsets` makes, and for the same reason. Without it a Latin combining acute
 *     lands one full base advance to the right, i.e. over the NEXT letter: measured at 44.4px too far
 *     on `e`+U+0301 in Times New Roman at 100px. RTL hid it, because a zero-advance mark reversed to
 *     just before its base has no intervening advance at all, which is why Arabic looked right and
 *     Latin did not.
 *   - a mark that finds no anchor is left where it is, and `attached` does not count it, so the
 *     conformance string can say attachment ran without claiming it placed everything.
 *
 * Advances are untouched: a mark glyph's advance is whatever `hmtx` says (0 for a combining mark), and
 * attachment moves ink, not the pen.
 */
export interface MarkPlacement {
  /** Per input glyph, the offset in FONT UNITS, y UP. Null where nothing attached. */
  offsets: Array<{ x: number; y: number } | null>;
  attached: number;
}

export interface PlaceMarksOptions {
  /** Each glyph's advance, in FONT UNITS — the same space the anchors are in. */
  advances: readonly number[];
  /** The run's resolved direction. It decides the SIGN of the intervening-advance correction. */
  direction: TextDirection;
  /**
   * Offsets already placed on these glyphs by an earlier GPOS pass — in practice cursive attachment.
   *
   * Seeded rather than summed afterwards, and that is the whole point: a mark reads its base's offset
   * out of this array as `carried`, so a diacritic over a cursively raised letter RISES WITH IT.
   * Adding the two results at the end would instead leave the mark on the baseline the letter left.
   */
  seed?: ReadonlyArray<{ x: number; y: number } | null>;
}

export function placeMarks(
  glyphs: readonly number[],
  marks: GposMarks,
  options: PlaceMarksOptions,
): MarkPlacement {
  const offsets: Array<{ x: number; y: number } | null> = glyphs.map(
    (_, i) => options.seed?.[i] ?? null,
  );
  let attached = 0;
  if (gposMarksAreEmpty(marks)) return { offsets, attached };
  const adv = options.advances;

  /** The correction that turns "relative to the glyph at `from`'s origin" into "relative to `to`'s pen". */
  const between = (from: number, to: number): number => {
    let sum = 0;
    if (options.direction === "rtl") {
      for (let k = from + 1; k <= to; k++) sum += adv[k] ?? 0;
      return sum;
    }
    for (let k = from; k < to; k++) sum -= adv[k] ?? 0;
    return sum;
  };

  /** Attach glyph `i` using one subtable, or return false. `stopAtNonMark` is the mkmk rule. */
  const attach = (i: number, table: MarkSubtable, stopAtNonMark: boolean): boolean => {
    const self = table.moving.get(glyphs[i]!);
    if (!self) return false;
    for (let k = i - 1; k >= 0; k--) {
      const anchors = table.onto.get(glyphs[k]!);
      if (!anchors) {
        // mkmk means "on the mark immediately before", so stop rather than search past a base and
        // stack this mark onto a different cluster. `mark` skips what it does not cover.
        if (stopAtNonMark && !isAnyMark(marks, glyphs[k]!)) break;
        continue;
      }
      const a = anchors[self.cls];
      if (!a) break;
      const carried = offsets[k];
      offsets[i] = {
        x: (carried?.x ?? 0) + a.x - self.x + between(k, i),
        // Vertical needs no correction: a horizontal run advances only in x.
        y: (carried?.y ?? 0) + a.y - self.y,
      };
      attached++;
      return true;
    }
    return false;
  };

  for (let i = 0; i < glyphs.length; i++) {
    // mkmk FIRST: a glyph covered by both is a mark that can sit on another mark, and the nearer
    // anchor is the right one.
    let done = false;
    for (const table of marks.mkmk) if ((done = attach(i, table, true))) break;
    if (done) continue;
    for (const table of marks.base) if (attach(i, table, false)) break;
  }
  return { offsets, attached };
}

// ── GPOS cursive attachment (type 3) ──────────────────────────────────────────────────────────────

/**
 * CURSIVE ATTACHMENT — the joining PATH a connected script is written along.
 *
 * Mark attachment answers "where does this diacritic sit on that letter". Cursive attachment answers
 * a different question: where does one letter's stroke LEAVE, and where does the next letter's stroke
 * ARRIVE. Each covered glyph declares an EXIT anchor and an ENTRY anchor, and the spec's rule is that
 * one glyph's exit and the next glyph's entry COINCIDE.
 *
 * Two things follow, and the second is why this cannot be folded into `placeMarks`:
 *
 *   - horizontally the two anchors are brought together by REWRITING THE ADVANCE, not by an ink
 *     offset. A mark moves ink and never the pen; a cursive join moves both, and that is what pulls
 *     the letters of a Nastaliq word into each other instead of leaving them side by side.
 *   - vertically one glyph of the pair MOVES and the other does not, and WHICH ONE is decided by the
 *     lookup's RIGHT_TO_LEFT flag (bit 0 of `lookupFlag`) — which is a property of the LOOKUP and not
 *     of the run's direction. A font may set it in text that runs left to right. Reading the run's
 *     direction instead builds the joining path from the wrong end, so a whole word slopes the wrong
 *     way rather than being visibly broken.
 *
 * The offsets CHAIN: the glyph that moves takes the offset of the glyph it attached to, so a word of
 * six letters climbs rather than sawtoothing back to the baseline at every join.
 *
 * The lookup's GLYPH FILTERING is honoured, and for this lookup type it is not optional: a `curs`
 * lookup in a real Arabic face declares IgnoreMarks, and a join made only between ADJACENT glyphs —
 * which is what this did — silently stops joining the moment a word carries a harakat. The letters
 * then sit side by side instead of on the joining path, in exactly the text that needed the join.
 *
 * NOT implemented, and named: vertical writing, where the roles of x and y swap.
 */
export interface CursiveAnchors {
  /** Covered glyph -> its entry and exit anchors in font units, y UP. Either may be absent. */
  glyphs: Map<number, { entry: { x: number; y: number } | null; exit: { x: number; y: number } | null }>;
  /** The lookup's RIGHT_TO_LEFT flag: set means the FIRST glyph of a pair is the one that moves. */
  rightToLeft: boolean;
  /** The lookup's glyph filter — which glyphs a join reaches ACROSS. */
  skip: GlyphSkip;
}

export interface GposCursive {
  subtables: CursiveAnchors[];
  refusals: string[];
  /** The lookupFlag filtering bits a `curs` lookup in this face actually set. */
  filtering: string[];
}

const EMPTY_CURSIVE: GposCursive = { subtables: [], refusals: [], filtering: [] };

export function gposCursiveIsEmpty(c: GposCursive): boolean {
  return !c.subtables.some((t) => t.glyphs.size > 0);
}

function readGposCursive(font: SfntFont, gdef: GdefTable): GposCursive {
  const rec = font.tables.get("GPOS");
  if (!rec) return EMPTY_CURSIVE;
  const b = font.bytes;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (at: number): number => view.getUint16(at, false);
  const i16 = (at: number): number => view.getInt16(at, false);
  const base = rec.offset;
  if (u16(base) !== 1) throw new Error(`unsupported GPOS major version ${u16(base)} (only 1 is defined)`);
  const featureListAt = base + u16(base + 6);
  const lookupListAt = base + u16(base + 8);
  const out: GposCursive = { subtables: [], refusals: [], filtering: [] };

  const wanted = new Set<number>();
  const featureCount = u16(featureListAt);
  for (let i = 0; i < featureCount; i++) {
    const recAt = featureListAt + 2 + i * 6;
    const tag =
      String.fromCharCode(b[recAt]!) + String.fromCharCode(b[recAt + 1]!) +
      String.fromCharCode(b[recAt + 2]!) + String.fromCharCode(b[recAt + 3]!);
    if (tag !== "curs") continue;
    const featureAt = featureListAt + u16(recAt + 4);
    const n = u16(featureAt + 2);
    for (let k = 0; k < n; k++) wanted.add(u16(featureAt + 4 + k * 2));
  }
  if (!wanted.size) return out;

  const lookupCount = u16(lookupListAt);
  for (const index of wanted) {
    if (index >= lookupCount) continue;
    const lookupAt = lookupListAt + u16(lookupListAt + 2 + index * 2);
    const header = readLookupHeader(u16, lookupAt);
    const type = header.type;
    const flags = header.flag;
    const skip = glyphSkipper(gdef, flags, header.markFilteringSet);
    for (const name of lookupFlagNames(flags))
      if (!out.filtering.includes(name)) out.filtering.push(name);
    for (const offset of header.subtableOffsets) {
      let subAt = lookupAt + offset;
      let effectiveType = type;
      if (type === 9) {
        effectiveType = u16(subAt + 2);
        subAt = subAt + view.getUint32(subAt + 4, false);
      }
      if (effectiveType !== 3) continue;
      const format = u16(subAt);
      if (format !== 1) {
        const name = `GPOS CursivePos format ${format}`;
        if (!out.refusals.includes(name)) out.refusals.push(`${name} is not applied (only 1 is defined)`);
        continue;
      }
      const coverage = readCoverage(u16, subAt + u16(subAt + 2));
      const count = u16(subAt + 4);
      const table: CursiveAnchors = { glyphs: new Map(), rightToLeft: (flags & 0x0001) !== 0, skip };
      for (let i = 0; i < count && i < coverage.length; i++) {
        const recordAt = subAt + 6 + i * 4;
        const entryOffset = u16(recordAt);
        const exitOffset = u16(recordAt + 2);
        // A ZERO offset is "this glyph declares no such anchor", never "an anchor at the subtable's
        // start" — a word's first letter has no entry and its last has no exit.
        const entry = entryOffset ? readAnchor(u16, i16, subAt + entryOffset) : null;
        const exit = exitOffset ? readAnchor(u16, i16, subAt + exitOffset) : null;
        if (!entry && !exit) continue;
        table.glyphs.set(coverage[i]!, { entry, exit });
      }
      if (table.glyphs.size) out.subtables.push(table);
    }
  }
  return out;
}

export interface CursivePlacement {
  /** Per input glyph, the ink offset in FONT UNITS, y UP. Null where nothing joined. */
  offsets: Array<{ x: number; y: number } | null>;
  /** Advances in FONT UNITS, REWRITTEN where a join paid for itself out of the pen. */
  advances: number[];
  /** How many joins were made. */
  joined: number;
}

export interface PlaceCursiveOptions {
  advances: readonly number[];
  /** The run's resolved direction. It decides which side of a pair pays for the horizontal join. */
  direction: TextDirection;
}

/**
 * Apply cursive attachment to a shaped glyph sequence, in FONT UNITS, y UP.
 *
 * The glyphs arrive in LOGICAL order and a join is made between each ADJACENT pair where the first
 * declares an exit anchor and the second an entry anchor in the same subtable.
 *
 * The horizontal half is a statement about the pen and is paid for out of the advances; which side
 * pays depends on the RUN's direction, because in a right-to-left run the pen reaches the second
 * glyph first. The vertical half is a statement about ink; which glyph moves depends on the LOOKUP's
 * RIGHT_TO_LEFT flag, which is a different question with a different answer.
 */
export function placeCursive(
  glyphs: readonly number[],
  cursive: GposCursive,
  options: PlaceCursiveOptions,
): CursivePlacement {
  const advances = [...options.advances];
  const dx = glyphs.map(() => 0);
  const dyLocal = glyphs.map(() => 0);
  // Which glyph each moving glyph took its offset from, so the chain can be summed once at the end.
  const parent = glyphs.map(() => -1);
  let joined = 0;
  if (gposCursiveIsEmpty(cursive)) return { offsets: glyphs.map(() => null), advances, joined };

  for (const table of cursive.subtables) {
    for (let i = 0; i + 1 < glyphs.length; i++) {
      if (table.skip(glyphs[i]!)) continue;
      // The next glyph THIS LOOKUP CAN SEE, which under IgnoreMarks is not `i + 1`. A `curs` lookup
      // in a real Arabic face sets that flag, and a join made only between adjacent glyphs stops
      // joining at the first harakat — in exactly the word that needed it.
      let j = i + 1;
      while (j < glyphs.length && table.skip(glyphs[j]!)) j++;
      if (j >= glyphs.length) continue;
      const exit = table.glyphs.get(glyphs[i]!)?.exit;
      const entry = table.glyphs.get(glyphs[j]!)?.entry;
      if (!exit || !entry) continue;
      if (options.direction === "rtl") {
        const d = exit.x + dx[i]!;
        advances[i] = advances[i]! - d;
        dx[i] = dx[i]! - d;
        advances[j] = entry.x + dx[j]!;
      } else {
        advances[i] = exit.x + dx[i]!;
        const d = entry.x + dx[j]!;
        advances[j] = advances[j]! - d;
        dx[j] = dx[j]! - d;
      }
      if (table.rightToLeft) {
        parent[i] = j;
        dyLocal[i] = entry.y - exit.y;
      } else {
        parent[j] = i;
        dyLocal[j] = exit.y - entry.y;
      }
      joined++;
    }
  }

  // Sum each chain. A malformed font could describe a cycle; the seen-set makes that a bounded
  // wrong answer rather than a hang.
  const resolved = glyphs.map(() => 0);
  const done = glyphs.map(() => false);
  for (let i = 0; i < glyphs.length; i++) {
    if (done[i]) continue;
    const chain: number[] = [];
    const seen = new Set<number>();
    let at = i;
    while (at >= 0 && !done[at] && !seen.has(at)) {
      seen.add(at);
      chain.push(at);
      at = parent[at]!;
    }
    let carried = at >= 0 && done[at] ? resolved[at]! : 0;
    for (let k = chain.length - 1; k >= 0; k--) {
      carried += dyLocal[chain[k]!]!;
      resolved[chain[k]!] = carried;
      done[chain[k]!] = true;
    }
  }

  const offsets = glyphs.map((_, i) =>
    dx[i] !== 0 || resolved[i] !== 0 ? { x: dx[i]!, y: resolved[i]! } : null,
  );
  return { offsets, advances, joined };
}

/** True when any subtable treats this glyph as a mark — the mkmk walk-back rule needs to know. */
function isAnyMark(marks: GposMarks, glyph: number): boolean {
  for (const t of marks.base) if (t.moving.has(glyph)) return true;
  for (const t of marks.mkmk) if (t.moving.has(glyph) || t.onto.has(glyph)) return true;
  return false;
}

// ── outlines, in this package's geometry vocabulary ───────────────────────────────────────────────

/**
 * One glyph's outline as a `Path`, in BLOCK units at `sizePx`, y DOWN, origin on the baseline at the
 * glyph's own origin.
 *
 * Two conversions and nothing else: divide by `unitsPerEm` and multiply by the size, and flip y —
 * font units are y-up and everything in `2d/geometry` is y-down. There is no flattening here, because
 * the outline is already exact cubics and the rasterizer applies its own tolerance later.
 */
export function glyphPath(font: ParsedFont, glyphId: number, sizePx: number): Path {
  // `head`'s em, even when a CFF `FontMatrix` claims otherwise — see `fontMatrixUnitsPerEm`, where the
  // measurement that settles it is written down.
  const k = sizePx / font.unitsPerEm;
  const m: Mat2D = [k, 0, 0, -k, 0, 0];
  return transformPath(m, font.outlines.path(glyphId));
}

/** What a backend needs to draw a glyph, with no dependency on how the font was parsed. */
export interface GlyphOutlineSource {
  /** The digest this source is registered under — the same one the plan's `FontIdentity` carries. */
  readonly id: string;
  readonly unitsPerEm: number;
  /** True when the glyph id is within the face. A blank glyph is present and has an EMPTY path. */
  has(glyphId: number): boolean;
  /** The glyph outline at `sizePx`, y down, origin on the baseline. */
  path(glyphId: number, sizePx: number): Path;
}

const OUTLINE_REGISTRY = new Map<string, GlyphOutlineSource>();

/** Make a parsed font's outlines findable by the digest its `FontIdentity` records carry. */
export function registerGlyphOutlines(source: GlyphOutlineSource): void {
  OUTLINE_REGISTRY.set(source.id, source);
}

export function unregisterGlyphOutlines(id: string): void {
  OUTLINE_REGISTRY.delete(id);
}

/** Drop every registration. Tests use this; nothing else should need it. */
export function clearGlyphOutlines(): void {
  OUTLINE_REGISTRY.clear();
}

/**
 * The outlines for a face, BY CONTENT DIGEST ONLY.
 *
 * There is deliberately no match on family name. A near-match would render a document in a typeface
 * nobody asked for while every report said the fonts resolved — which is the exact class of silent
 * substitution this package exists to make impossible.
 */
export function glyphOutlinesFor(font: FontIdentity): GlyphOutlineSource | null {
  return font.digest ? OUTLINE_REGISTRY.get(font.digest) ?? null : null;
}

/** A parsed font as an outline source, without the metrics provider. */
export function outlineSource(font: ParsedFont): GlyphOutlineSource {
  return {
    id: font.digest,
    unitsPerEm: font.unitsPerEm,
    has: (gid) => font.outlines.has(gid),
    path: (gid, sizePx) => glyphPath(font, gid, sizePx),
  };
}

// ── the provider ──────────────────────────────────────────────────────────────────────────────────

/**
 * Exactly what was read, per source — the string a layout plan quotes and a report prints.
 *
 * Every clause here is a claim this file can defend, and the second half of each is the part that
 * keeps it from being an overclaim: PairPos is positioning and nothing else, GSUB is not read at all,
 * and no lookup type beyond PairPos (through an Extension) is applied.
 */
const KERNING_CONFORMANCE: Record<ParsedFont["kerningSource"], string> = {
  none: "none",
  kern: "legacy 'kern' table, format 0 (horizontal advance pairs only)",
  gpos:
    "GPOS 'kern' feature, PairPos formats 1-2 (XAdvance of the first value record only), all scripts, " +
    "Extension lookups followed; no GSUB substitution, no mark/cursive attachment, no contextual positioning",
  "kern+gpos":
    "GPOS 'kern' feature, PairPos formats 1-2 (XAdvance of the first value record only), all scripts, " +
    "Extension lookups followed, merged over the legacy 'kern' table format 0; no GSUB substitution, " +
    "no mark/cursive attachment, no contextual positioning",
};

/** What was read AND what was refused — a refusal nobody can see is the thing this package refuses. */
function kerningConformanceOf(font: ParsedFont): string {
  const read = KERNING_CONFORMANCE[font.kerningSource];
  const refused = font.kerning.refusals;
  return refused.length ? `${read}; REFUSED: ${refused.join("; ")}` : read;
}

export interface FontFileProviderOptions {
  /** Where the caller got the bytes. Reported verbatim; it is not inferable from the file. */
  source?: FontIdentity["source"];
  /** Register the outlines so a backend can draw real glyphs. Default true; see the file header. */
  registerOutlines?: boolean;
}

/**
 * A `FontMetricsProvider` backed by a parsed font file. Every advance is EXACT.
 *
 * `resolve` reports a SUBSTITUTION when the requested family is not this font's own name — the layout
 * still uses this face (it is the only one the provider has), and the plan says so, which is the whole
 * difference between a fallback and a lie.
 */
export function fontFileMetricsProvider(
  font: ParsedFont,
  options: FontFileProviderOptions = {},
): FontMetricsProvider {
  if (options.registerOutlines !== false) registerGlyphOutlines(outlineSource(font));
  const own = (font.family || font.postScriptName).trim().toLowerCase();

  const gidFor = (codepoint: number): number | null => font.cmap.map.get(codepoint) ?? null;

  // Read once per provider, not per run: a GSUB walk is table parsing, and a chart relaying out on
  // every pointer move would pay it sixty times a second.
  const gsub = readGsub(font.sfnt, font.gdef);
  // Mark anchors count: a face with GPOS attachment and no GSUB still has shaping to do, and refusing
  // to expose `shape` would leave every diacritic at the pen position.
  const canShape =
    gsub.single.size > 0 ||
    gsub.ligature.size > 0 ||
    gsub.contextual.size > 0 ||
    gsub.refusals.length > 0 ||
    !gposMarksAreEmpty(font.marks) ||
    !gposCursiveIsEmpty(font.cursive);

  return {
    id: `commandagi/font-file:${font.digest}`,
    version: "1",
    // Declared where it is implemented, and NOT here: `shape.ts` and this file are one shaper, so the
    // record lives beside the code and is imported, never restated.
    shapingCapabilities: NATIVE_SHAPING_CAPABILITIES,
    kerningConformance: kerningConformanceOf(font),
    resolve(request) {
      const asked = (request.family ?? "").trim().toLowerCase();
      return {
        ...request,
        resolved: font.family || font.postScriptName,
        source: asked === own ? options.source ?? "embedded" : "substituted",
        digest: font.digest,
      };
    },
    metrics() {
      return font.metrics;
    },
    advance(_request, codepoint): AdvanceResult {
      if (codepoint < 0x20 && codepoint !== 0x09)
        return { advance: 0, exact: true, hasGlyph: false, glyphId: -1 };
      const gid = gidFor(codepoint);
      if (gid == null) {
        // .notdef is what this face would actually draw, and its advance is what it would actually
        // take. `hasGlyph: false` is what makes the codepoint land in `plan.missingCodepoints`.
        return {
          advance: (font.advances[0] ?? 0) / font.unitsPerEm,
          exact: true,
          hasGlyph: false,
          glyphId: -1,
        };
      }
      return {
        advance: (font.advances[gid] ?? 0) / font.unitsPerEm,
        exact: true,
        hasGlyph: true,
        glyphId: gid,
      };
    },
    /**
     * Contextual form selection and ligature substitution for a whole run.
     *
     * Present only when the face HAS a GSUB this reader can use — a provider that always answered
     * "no substitutions" would make `plan.shaper.substitution` claim shaping ran and changed nothing,
     * which is a different and more confident statement than "this face has no GSUB".
     */
    ...(canShape
      ? {
          shape(request: ShapeRequest): ShapedRun {
            const applied = new Set<string>();
            const r = shapeRun(request.codepoints, {
              glyphFor: (cp) => font.cmap.map.get(cp),
              gsub,
            });
            const glyphIds = r.glyphs.map((g) => g.glyph);
            const cmapAdvances = glyphIds.map((g) => font.advances[g] ?? 0);
            for (const f of r.applied) applied.add(f);
            // CURSIVE FIRST, because it rewrites ADVANCES and mark attachment's
            // intervening-advance correction is measured in them. Running it second would fold a
            // pre-join advance into every diacritic on a joined letter.
            const joined = placeCursive(glyphIds, font.cursive, {
              advances: cmapAdvances,
              direction: request.direction,
            });
            if (joined.joined) applied.add("curs");
            const advances = joined.advances;
            // AFTER substitution, never before: a mark's anchor is keyed by the glyph that will
            // actually be drawn, and `ccmp` routinely swaps a mark for a positional variant.
            const placed = placeMarks(glyphIds, font.marks, {
              advances,
              direction: request.direction,
              seed: joined.offsets,
            });
            if (placed.attached) applied.add("mark");
            return {
              // This shaper is strictly many-to-one and never reorders, so OUTPUT order is codepoint
              // order and a cluster is exactly the span a ligature ate. `cluster` is the general
              // contract all the same — a shaper that DOES reorder writes the same field.
              glyphs: r.glyphs.map((g, i) => {
                const off = placed.offsets[i];
                return {
                  glyph: g.glyph,
                  cluster: g.cluster,
                  // The SUBSTITUTED glyph's advance. A ligature's width is the ligature glyph's, not the
                  // sum of what its components would have measured — which is the whole reason this
                  // returns advances rather than letting the caller look them up by codepoint.
                  advance: advances[i]! / font.unitsPerEm,
                  // Font space is y UP and a layout is y DOWN, so the sign flips here and nowhere else.
                  ...(off ? { dx: off.x / font.unitsPerEm, dy: -off.y / font.unitsPerEm } : {}),
                };
              }),
              applied: [...applied],
              conformance: substitutionConformance(gsub, r.applied, {
                gdef: font.gdef,
                marks: font.marks,
                attached: placed.attached,
                cursive: font.cursive,
                joined: joined.joined,
              }),
            };
          },
        }
      : {}),
    // A font that declares no kerning gets NO `kern` method, rather than one that always answers zero.
    // The difference is visible in the plan: `shaper.kerning` then reads "none", which is the truth,
    // instead of claiming kerning was applied and adjusting nothing.
    ...(font.kerning.isEmpty
      ? {}
      : {
          kern(_request: FontIdentity, left: number, right: number): number {
            const l = gidFor(left);
            const r = gidFor(right);
            if (l == null || r == null) return 0;
            return font.kerning.lookup(l, r) / font.unitsPerEm;
          },
        }),
  };
}

/**
 * THE COMMON TABLES GSUB AND GPOS SHARE — Coverage, ClassDef, GDEF, and the LOOKUP FLAG.
 *
 * The OpenType spec calls these the "Common Table Formats" and both layout tables subscript them, so
 * one reader serves both. Before this file there were two byte-identical `readCoverage`s and two
 * `readClassDef`s, in `gsub.ts` and `fontFile.ts`, which is how the third copy gets written.
 *
 * ## The lookup flag, and why it is not a detail
 *
 * Every Lookup carries a `lookupFlag`. Four of its bits say WHICH GLYPHS THE LOOKUP DOES NOT SEE:
 *
 *   IGNORE_BASE_GLYPHS      0x0002   "skips over base glyphs"
 *   IGNORE_LIGATURES        0x0004   "skips over ligatures"
 *   IGNORE_MARKS            0x0008   "skips over all combining marks"
 *   USE_MARK_FILTERING_SET  0x0010   "skips over all mark glyphs not in the mark filtering set"
 *   MARK_ATTACHMENT_TYPE    0xFF00   "if not zero, skips over all marks of attachment type
 *                                     different from specified"
 *
 * (The quotations are the spec's own wording, OpenType 1.9 §Lookup Table. The fixtures in
 * `fixtures/shaping.ts` assert exactly those sentences and nothing this package computed.)
 *
 * A lookup that cannot see marks MATCHES ACROSS THEM. That is not an optimisation: it is how every
 * Arabic face joins two letters that have a harakat between them, and how a `liga`/`calt` rule keeps
 * firing on text that has been given a diacritic. Without it a package can implement GSUB 4, GSUB
 * 5/6 and GPOS 3 correctly — as this one did — and still shape real text wrongly, because the rules
 * a font wrote are written on the assumption that the shaper honours the flag.
 *
 * ## What a glyph's class means, and where it comes from
 *
 * ONLY from GDEF. A font with no GDEF, or with no GlyphClassDef in it, has no base/ligature/mark
 * distinction to filter on, so every skip predicate over such a face SKIPS NOTHING — which is both
 * the honest answer and the reason adding this file changed the behaviour of no face that lacks the
 * table. Deriving "is a mark" from a zero advance or from GPOS mark coverage would be inventing the
 * classification the font declined to declare, and would silently skip a zero-advance glyph the font
 * calls a base.
 */

import type { SfntFont } from "./sfnt.js";

// ── Coverage and ClassDef ────────────────────────────────────────────────────────────────────────

/**
 * Coverage, formats 1 and 2, as an array indexed by COVERAGE INDEX.
 *
 * Dense and in order, because that index is what PairPos format 1, MarkArray and every rule-set array
 * subscript — a hole would silently shift every entry after it onto the wrong glyph.
 */
export function readCoverage(u16: (at: number) => number, at: number): number[] {
  const format = u16(at);
  const out: number[] = [];
  if (format === 1) {
    const count = u16(at + 2);
    for (let i = 0; i < count; i++) out.push(u16(at + 4 + i * 2));
    return out;
  }
  if (format === 2) {
    const rangeCount = u16(at + 2);
    const byIndex = new Map<number, number>();
    let highest = -1;
    for (let i = 0; i < rangeCount; i++) {
      const r = at + 4 + i * 6;
      const start = u16(r);
      const end = u16(r + 2);
      const startIndex = u16(r + 4);
      for (let g = start; g <= end; g++) {
        const idx = startIndex + (g - start);
        byIndex.set(idx, g);
        if (idx > highest) highest = idx;
      }
    }
    for (let i = 0; i <= highest; i++) out.push(byIndex.get(i) ?? 0);
    return out;
  }
  throw new Error(`unsupported Coverage format ${format} (only 1 and 2 are defined)`);
}

/**
 * ClassDef, formats 1 and 2.
 *
 * A glyph the table does not mention is class 0, so the map deliberately holds only what was written:
 * class 0 is the unbounded default class the format defines, and enumerating it is impossible.
 */
export function readClassDef(u16: (at: number) => number, at: number): Map<number, number> {
  const format = u16(at);
  const out = new Map<number, number>();
  if (format === 1) {
    const start = u16(at + 2);
    const count = u16(at + 4);
    for (let i = 0; i < count; i++) {
      const c = u16(at + 6 + i * 2);
      if (c) out.set(start + i, c);
    }
    return out;
  }
  if (format === 2) {
    const rangeCount = u16(at + 2);
    for (let i = 0; i < rangeCount; i++) {
      const r = at + 4 + i * 6;
      const c = u16(r + 4);
      if (!c) continue;
      for (let g = u16(r); g <= u16(r + 2); g++) out.set(g, c);
    }
    return out;
  }
  throw new Error(`unsupported ClassDef format ${format} (only 1 and 2 are defined)`);
}

// ── GDEF ─────────────────────────────────────────────────────────────────────────────────────────

/** GDEF GlyphClassDef values. A glyph the table does not mention is UNCLASSED and filters over it. */
export const GLYPH_CLASS_BASE = 1;
export const GLYPH_CLASS_LIGATURE = 2;
export const GLYPH_CLASS_MARK = 3;
export const GLYPH_CLASS_COMPONENT = 4;

export interface GdefTable {
  /** Whether the face declares a GDEF at all — a different claim from "it classes no glyphs". */
  present: boolean;
  /** glyph -> GlyphClassDef value. Absent means class 0, which no filter matches. */
  glyphClass: ReadonlyMap<number, number>;
  /** glyph -> mark attachment class, for the MARK_ATTACHMENT_TYPE bits. */
  markAttachClass: ReadonlyMap<number, number>;
  /** MarkGlyphSets, by set index, for USE_MARK_FILTERING_SET. */
  markGlyphSets: ReadonlyArray<ReadonlySet<number>>;
  /** Shapes present that this reader does not use. Named, never silent. */
  refusals: string[];
}

export const EMPTY_GDEF: GdefTable = {
  present: false,
  glyphClass: new Map(),
  markAttachClass: new Map(),
  markGlyphSets: [],
  refusals: [],
};

/**
 * Read GDEF's three filtering tables. AttachList, LigCaretList and the item variation store are not
 * read: the first two are hinting and caret hints, the third is variations, and none of the three can
 * change which glyphs a lookup sees.
 */
export function readGdef(font: SfntFont): GdefTable {
  const rec = font.tables.get("GDEF");
  if (!rec) return EMPTY_GDEF;
  const b = font.bytes;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (at: number): number => view.getUint16(at, false);
  const at = rec.offset;
  const refusals: string[] = [];
  const major = u16(at);
  const minor = u16(at + 2);
  if (major !== 1) {
    return { ...EMPTY_GDEF, present: true, refusals: [`unsupported GDEF major version ${major}`] };
  }
  const glyphClass = new Map<number, number>();
  const markAttachClass = new Map<number, number>();
  const markGlyphSets: Array<ReadonlySet<number>> = [];
  const read = (offset: number, into: Map<number, number>, what: string): void => {
    if (!offset) return;
    try {
      for (const [g, c] of readClassDef(u16, at + offset)) into.set(g, c);
    } catch (err) {
      refusals.push(`GDEF ${what} (${err instanceof Error ? err.message : String(err)})`);
    }
  };
  read(u16(at + 4), glyphClass, "GlyphClassDef");
  read(u16(at + 10), markAttachClass, "MarkAttachClassDef");
  // MarkGlyphSetsDef arrived in GDEF 1.2, so the field only exists from that minor version on.
  // Reading it out of a 1.0 table walks into whatever follows the header.
  if (minor >= 2) {
    const setsOffset = u16(at + 12);
    if (setsOffset) {
      const setsAt = at + setsOffset;
      const format = u16(setsAt);
      if (format !== 1) refusals.push(`GDEF MarkGlyphSets format ${format} is not applied`);
      else {
        const count = u16(setsAt + 2);
        for (let i = 0; i < count; i++) {
          // Offset32 from the START OF THE MARKGLYPHSETS TABLE, not from GDEF — the one 32-bit
          // offset in this table, and reading it as 16 bits lands in the middle of a coverage.
          const off = view.getUint32(setsAt + 4 + i * 4, false);
          try {
            markGlyphSets.push(new Set(off ? readCoverage(u16, setsAt + off) : []));
          } catch (err) {
            refusals.push(`GDEF MarkGlyphSet ${i} (${err instanceof Error ? err.message : String(err)})`);
            markGlyphSets.push(new Set());
          }
        }
      }
    }
  }
  return { present: true, glyphClass, markAttachClass, markGlyphSets, refusals };
}

// ── the lookup flag ──────────────────────────────────────────────────────────────────────────────

export const LOOKUP_RIGHT_TO_LEFT = 0x0001;
export const LOOKUP_IGNORE_BASE_GLYPHS = 0x0002;
export const LOOKUP_IGNORE_LIGATURES = 0x0004;
export const LOOKUP_IGNORE_MARKS = 0x0008;
export const LOOKUP_USE_MARK_FILTERING_SET = 0x0010;
export const LOOKUP_MARK_ATTACHMENT_TYPE = 0xff00;

/** Does this lookup see this glyph? `true` means SKIP IT — walk past as if it were not there. */
export type GlyphSkip = (glyph: number) => boolean;

/** The filter of a lookup with no filtering bits set, and of every lookup in a face with no GDEF. */
export const SKIP_NOTHING: GlyphSkip = () => false;

/**
 * The skip predicate for one lookup.
 *
 * Order matters in one place only: the three MARK filters (IGNORE_MARKS, USE_MARK_FILTERING_SET,
 * MARK_ATTACHMENT_TYPE) apply to marks and to nothing else, so a base glyph is never skipped for
 * being outside a mark filtering set. A reader that tested the filtering set first would skip every
 * base glyph in the font, which is a lookup that matches nothing.
 */
export function glyphSkipper(gdef: GdefTable, flag: number, markFilteringSet: number): GlyphSkip {
  const ignoreBase = (flag & LOOKUP_IGNORE_BASE_GLYPHS) !== 0;
  const ignoreLigatures = (flag & LOOKUP_IGNORE_LIGATURES) !== 0;
  const ignoreMarks = (flag & LOOKUP_IGNORE_MARKS) !== 0;
  const useSet = (flag & LOOKUP_USE_MARK_FILTERING_SET) !== 0;
  const attachType = (flag & LOOKUP_MARK_ATTACHMENT_TYPE) >> 8;
  if (!ignoreBase && !ignoreLigatures && !ignoreMarks && !useSet && !attachType) return SKIP_NOTHING;
  // With no GlyphClassDef there is no base/ligature/mark distinction to filter on, and inventing one
  // is worse than honouring nothing: see the file header.
  if (!gdef.glyphClass.size) return SKIP_NOTHING;
  const set = useSet ? (gdef.markGlyphSets[markFilteringSet] ?? null) : null;
  return (glyph: number): boolean => {
    const cls = gdef.glyphClass.get(glyph) ?? 0;
    if (ignoreBase && cls === GLYPH_CLASS_BASE) return true;
    if (ignoreLigatures && cls === GLYPH_CLASS_LIGATURE) return true;
    if (cls !== GLYPH_CLASS_MARK) return false;
    if (ignoreMarks) return true;
    // "skips over all mark glyphs not in the mark filtering set indicated" — a lookup that names a
    // set the font does not have therefore skips EVERY mark, which is the reading that keeps a
    // malformed face from quietly behaving like an unfiltered one.
    if (useSet && !(set?.has(glyph) ?? false)) return true;
    if (attachType && (gdef.markAttachClass.get(glyph) ?? 0) !== attachType) return true;
    return false;
  };
}

/** Human-readable naming of the filtering bits one lookup actually set, for a conformance string. */
export function lookupFlagNames(flag: number): string[] {
  const names: string[] = [];
  if (flag & LOOKUP_IGNORE_BASE_GLYPHS) names.push("IgnoreBaseGlyphs");
  if (flag & LOOKUP_IGNORE_LIGATURES) names.push("IgnoreLigatures");
  if (flag & LOOKUP_IGNORE_MARKS) names.push("IgnoreMarks");
  if (flag & LOOKUP_USE_MARK_FILTERING_SET) names.push("UseMarkFilteringSet");
  if (flag & LOOKUP_MARK_ATTACHMENT_TYPE) names.push("MarkAttachmentType");
  return names;
}

/**
 * The header of one Lookup: its type, its flag, its subtable offsets and its mark filtering set.
 *
 * `markFilteringSet` is a uint16 that FOLLOWS the subtable-offset array and exists only when
 * USE_MARK_FILTERING_SET is set. Reading it unconditionally reads whatever the next lookup begins
 * with.
 */
export interface LookupHeader {
  type: number;
  flag: number;
  markFilteringSet: number;
  subtableOffsets: number[];
}

export function readLookupHeader(u16: (at: number) => number, lookupAt: number): LookupHeader {
  const type = u16(lookupAt);
  const flag = u16(lookupAt + 2);
  const count = u16(lookupAt + 4);
  const subtableOffsets: number[] = [];
  for (let s = 0; s < count; s++) subtableOffsets.push(u16(lookupAt + 6 + s * 2));
  const markFilteringSet =
    (flag & LOOKUP_USE_MARK_FILTERING_SET) !== 0 ? u16(lookupAt + 6 + count * 2) : 0;
  return { type, flag, markFilteringSet, subtableOffsets };
}

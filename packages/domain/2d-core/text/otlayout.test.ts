/**
 * THE COMMON TABLES, read from bytes written here from the spec's own layouts.
 *
 * Everything asserted below is a sentence from OpenType 1.9 turned into a number, never a value this
 * package produced. Three of these cases exist because a mutation of the reader stayed GREEN against
 * the shaping corpus: the corpus exercises one well-formed font, and a reader that walks off the end
 * of a table or ignores a version gate is only visible on bytes deliberately shaped to catch it.
 */

import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  EMPTY_GDEF,
  glyphSkipper,
  readGdef,
  readLookupHeader,
  LOOKUP_IGNORE_BASE_GLYPHS,
  LOOKUP_IGNORE_LIGATURES,
  LOOKUP_IGNORE_MARKS,
  LOOKUP_MARK_ATTACHMENT_TYPE,
  LOOKUP_RIGHT_TO_LEFT,
  LOOKUP_USE_MARK_FILTERING_SET,
  GLYPH_CLASS_BASE,
  GLYPH_CLASS_LIGATURE,
  GLYPH_CLASS_MARK,
  type GdefTable,
} from "./otlayout.js";
import type { SfntFont } from "./sfnt.js";

const bytesOf = (...u16: number[]): Uint8Array => {
  const b = new Uint8Array(u16.length * 2);
  u16.forEach((v, i) => {
    b[i * 2] = (v >> 8) & 0xff;
    b[i * 2 + 1] = v & 0xff;
  });
  return b;
};
const reader = (b: Uint8Array): ((at: number) => number) => {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return (at: number) => view.getUint16(at, false);
};

// ── the lookup flag's bit values, which are the spec's ───────────────────────────────────────────

test("the lookupFlag bit values are the spec's, not this package's", () => {
  // OpenType 1.9, "Lookup Table", lookupFlag. Written out because every other assertion in this file
  // and in the shaping corpus is stated in terms of them, and a transposed constant would make every
  // one of those cases test the wrong bit while still passing.
  assert.equal(LOOKUP_RIGHT_TO_LEFT, 0x0001);
  assert.equal(LOOKUP_IGNORE_BASE_GLYPHS, 0x0002);
  assert.equal(LOOKUP_IGNORE_LIGATURES, 0x0004);
  assert.equal(LOOKUP_IGNORE_MARKS, 0x0008);
  assert.equal(LOOKUP_USE_MARK_FILTERING_SET, 0x0010);
  assert.equal(LOOKUP_MARK_ATTACHMENT_TYPE, 0xff00);
  // GDEF GlyphClassDef values, same source.
  assert.equal(GLYPH_CLASS_BASE, 1);
  assert.equal(GLYPH_CLASS_LIGATURE, 2);
  assert.equal(GLYPH_CLASS_MARK, 3);
});

test("markFilteringSet is read ONLY when USE_MARK_FILTERING_SET is set", () => {
  // The spec: the field "is only present if the USE_MARK_FILTERING_SET lookup flag is set". So a
  // reader that takes it unconditionally reads whatever follows the subtable-offset array — in a real
  // font, the next lookup's own header.
  //
  // Both byte strings below are IDENTICAL except for the flag, and the uint16 after the offsets is a
  // loud 0x0777. A reader that ignores the condition returns 1911 for the second case.
  const withSet = bytesOf(4, LOOKUP_USE_MARK_FILTERING_SET, 1, 10, 3, 0x0777);
  const withoutSet = bytesOf(4, 0, 1, 8, 0x0777, 0x0777);

  const a = readLookupHeader(reader(withSet), 0);
  assert.equal(a.flag, LOOKUP_USE_MARK_FILTERING_SET);
  assert.deepEqual(a.subtableOffsets, [10]);
  assert.equal(a.markFilteringSet, 3, "the field the flag promises");

  const b = readLookupHeader(reader(withoutSet), 0);
  assert.equal(b.flag, 0);
  assert.deepEqual(b.subtableOffsets, [8]);
  assert.equal(b.markFilteringSet, 0, "no flag, no field — 0x0777 is NOT a mark filtering set");
});

test("a lookup header reads every subtable offset, and the flag out of the second uint16", () => {
  const three = bytesOf(6, LOOKUP_IGNORE_MARKS | 0x0200, 3, 8, 40, 90);
  const h = readLookupHeader(reader(three), 0);
  assert.equal(h.type, 6);
  assert.equal(h.flag, 0x0208);
  assert.deepEqual(h.subtableOffsets, [8, 40, 90]);
  assert.equal(h.markFilteringSet, 0);
});

// ── GDEF ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The bytes as `readGdef` sees them.
 *
 * `readGdef` reads exactly two things off an `SfntFont` — the table directory entry and the file
 * bytes — so a case can hand it a GDEF alone instead of a whole font. Building a real sfnt here
 * would mean writing a `head`, an `hmtx` and a `cmap` that no assertion in this file mentions, and
 * the point of these cases is bytes chosen to catch a reader, not a font.
 */
function fontWithGdef(gdef: Uint8Array): SfntFont {
  return {
    bytes: gdef,
    tables: new Map([["GDEF", { tag: "GDEF", offset: 0, length: gdef.length, checksum: 0 }]]),
  } as unknown as SfntFont;
}

/** GlyphClassDef format 2: glyphs 1-2 base, glyph 7 ligature, glyphs 4-5 mark. */
const GLYPH_CLASS_DEF = bytesOf(2, 3, 1, 2, GLYPH_CLASS_BASE, 4, 5, GLYPH_CLASS_MARK, 7, 7, GLYPH_CLASS_LIGATURE);
/** MarkAttachClassDef format 2: glyph 4 -> 1, glyph 5 -> 2. */
const MARK_ATTACH = bytesOf(2, 2, 4, 4, 1, 5, 5, 2);
/** MarkGlyphSets: format 1, one set, Offset32 8, then Coverage format 1 holding glyph 5. */
const MARK_GLYPH_SETS = new Uint8Array([...bytesOf(1, 1), 0, 0, 0, 8, ...bytesOf(1, 1, 5)]);

test("GDEF 1.2 reads all three filtering tables", () => {
  const header = 14;
  const classAt = header;
  const attachAt = classAt + GLYPH_CLASS_DEF.length;
  const setsAt = attachAt + MARK_ATTACH.length;
  const gdef = new Uint8Array([
    ...bytesOf(1, 2, classAt, 0, 0, attachAt, setsAt),
    ...GLYPH_CLASS_DEF,
    ...MARK_ATTACH,
    ...MARK_GLYPH_SETS,
  ]);
  const t = readGdef(fontWithGdef(gdef));
  assert.equal(t.present, true);
  assert.equal(t.glyphClass.get(1), GLYPH_CLASS_BASE);
  assert.equal(t.glyphClass.get(4), GLYPH_CLASS_MARK);
  assert.equal(t.glyphClass.get(7), GLYPH_CLASS_LIGATURE);
  assert.equal(t.glyphClass.get(9), undefined, "a glyph the table omits is class 0, not stored");
  assert.equal(t.markAttachClass.get(4), 1);
  assert.equal(t.markAttachClass.get(5), 2);
  assert.deepEqual([...(t.markGlyphSets[0] ?? [])], [5]);
  assert.deepEqual(t.refusals, []);
});

test("MarkGlyphSets coverage offsets are Offset32 — the one 32-bit offset in GDEF", () => {
  // Read as 16 bits, `0x00000008` becomes `0x0000` and the set is empty (or lands mid-coverage in a
  // bigger table). Asserted as its own case because the shaping corpus's set contains one glyph, and
  // "the set is empty" and "the glyph is not in the set" produce the same shaping for that one font.
  const header = 14;
  const gdef = new Uint8Array([
    ...bytesOf(1, 2, header, 0, 0, 0, header + GLYPH_CLASS_DEF.length),
    ...GLYPH_CLASS_DEF,
    ...MARK_GLYPH_SETS,
  ]);
  assert.deepEqual([...(readGdef(fontWithGdef(gdef)).markGlyphSets[0] ?? [])], [5]);
});

test("a GDEF below 1.2 has NO MarkGlyphSets field, and reading one walks into the next table", () => {
  // MarkGlyphSetsDef arrived in GDEF 1.2. In a 1.0 table the header is 12 bytes and the two bytes a
  // reader would take as that offset are the FIRST TWO BYTES OF WHATEVER FOLLOWS — here the
  // GlyphClassDef, whose format uint16 is 2. A reader without the version gate therefore looks for a
  // MarkGlyphSets table at offset 2 and finds nonsense.
  const header = 12;
  const gdef = new Uint8Array([...bytesOf(1, 0, header, 0, 0, 0), ...GLYPH_CLASS_DEF]);
  const t = readGdef(fontWithGdef(gdef));
  assert.equal(t.glyphClass.get(4), GLYPH_CLASS_MARK, "the 1.0 tables still read");
  assert.deepEqual(t.markGlyphSets, [], "a 1.0 table declares no mark glyph sets");
  assert.deepEqual(t.refusals, [], "and that is not a refusal — the field does not exist at 1.0");
});

test("a face with no GDEF is EMPTY_GDEF, which is not the same claim as an empty GlyphClassDef", () => {
  const none = readGdef(fontWithGdef(bytesOf(1, 0, 0, 0, 0, 0)));
  assert.equal(none.present, true, "the table is there");
  assert.equal(none.glyphClass.size, 0, "and it classes nothing");
  assert.equal(EMPTY_GDEF.present, false, "whereas an absent table is not present at all");
});

// ── the skip predicate ───────────────────────────────────────────────────────────────────────────

const GDEF: GdefTable = {
  present: true,
  glyphClass: new Map([
    [1, GLYPH_CLASS_BASE],
    [7, GLYPH_CLASS_LIGATURE],
    [4, GLYPH_CLASS_MARK],
    [5, GLYPH_CLASS_MARK],
  ]),
  markAttachClass: new Map([
    [4, 1],
    [5, 2],
  ]),
  markGlyphSets: [new Set([5])],
  refusals: [],
};

test("each filtering bit skips exactly what the spec says it skips, and nothing else", () => {
  // One row per sentence in OpenType 1.9's lookupFlag table. Glyph 1 is a base, 7 a ligature, 4 and 5
  // marks (attach classes 1 and 2; only 5 is in mark glyph set 0), 9 is unclassed.
  const cases: Array<{ flag: number; set?: number; skips: number[]; why: string }> = [
    { flag: 0, skips: [], why: "no bits set skips nothing" },
    { flag: LOOKUP_IGNORE_BASE_GLYPHS, skips: [1], why: '"skips over base glyphs"' },
    { flag: LOOKUP_IGNORE_LIGATURES, skips: [7], why: '"skips over ligatures"' },
    { flag: LOOKUP_IGNORE_MARKS, skips: [4, 5], why: '"skips over all combining marks"' },
    {
      flag: 0x0100,
      skips: [5],
      why: '"skips over all marks of attachment type different from specified" — 5 is class 2, not 1',
    },
    {
      flag: 0x0200,
      skips: [4],
      why: "the same sentence with type 2 specified, which selects the OTHER mark",
    },
    {
      flag: LOOKUP_USE_MARK_FILTERING_SET,
      set: 0,
      skips: [4],
      why: '"skips over all mark glyphs not in the mark filtering set" — 4 is outside set 0',
    },
    {
      flag: LOOKUP_IGNORE_BASE_GLYPHS | LOOKUP_IGNORE_LIGATURES | LOOKUP_IGNORE_MARKS,
      skips: [1, 7, 4, 5],
      why: "the bits are independent and compose",
    },
  ];
  for (const c of cases) {
    const skip = glyphSkipper(GDEF, c.flag, c.set ?? 0);
    const skipped = [1, 7, 4, 5, 9].filter((g) => skip(g));
    assert.deepEqual(skipped.sort(), [...c.skips].sort(), c.why);
    assert.equal(skip(9), false, "an UNCLASSED glyph is class 0 and no bit names it");
  }
});

test("a mark filter never touches a non-mark", () => {
  // The ordering hazard: MARK_ATTACHMENT_TYPE and USE_MARK_FILTERING_SET are stated about marks. A
  // reader that tests the filtering set before the class skips every base glyph in the font, which is
  // a lookup that matches nothing — and which the shaping corpus cannot see, because its ligature
  // components would simply stop fusing in a way that looks like the flag working.
  for (const flag of [0x0100, LOOKUP_USE_MARK_FILTERING_SET]) {
    const skip = glyphSkipper(GDEF, flag, 0);
    assert.equal(skip(1), false, "a base is not a mark of the wrong attachment type");
    assert.equal(skip(7), false, "nor is a ligature");
    assert.equal(skip(9), false, "nor is an unclassed glyph");
  }
});

test("with no GlyphClassDef there is nothing to filter on, so every lookup skips NOTHING", () => {
  // The honest answer, and the reason adding filtering changed no face that lacks the table. The
  // alternative — inferring "is a mark" from a zero advance — would skip a zero-advance glyph the
  // font calls a base.
  const skip = glyphSkipper(EMPTY_GDEF, LOOKUP_IGNORE_MARKS, 0);
  for (const g of [1, 4, 5, 7, 9]) assert.equal(skip(g), false);
});

test("a lookup naming a mark filtering set the face does not have skips EVERY mark", () => {
  // "skips over all mark glyphs not in the mark filtering set indicated" — with no such set, no mark
  // is in it. The other reading (treat a missing set as no filtering) makes a malformed face behave
  // like a well-formed unfiltered one, which is the failure mode this package refuses everywhere else.
  const skip = glyphSkipper(GDEF, LOOKUP_USE_MARK_FILTERING_SET, 7);
  assert.equal(skip(4), true);
  assert.equal(skip(5), true);
  assert.equal(skip(1), false, "and still only marks");
});

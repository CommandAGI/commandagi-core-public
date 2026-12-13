/**
 * A GENUINELY VALID TRUETYPE FONT, WRITTEN BY HAND FROM THE SPEC.
 *
 * Every font on a developer's machine is licensed and none of them may enter this repository, so the
 * test fixture is not a font file — it is a font BUILDER. The bytes below come from the OpenType
 * specification's table layouts, not from anything this package parses, which makes the round trip an
 * independent anchor in both directions: the writer states what the spec says the bytes mean, the
 * parser recovers it, and neither one is derived from the other. A fixture captured from the parser's
 * own output would instead lock in whatever the parser happens to do.
 *
 * The font deliberately exercises the parts that are easy to get subtly wrong:
 *
 * - a `glyf` SIMPLE glyph with an OFF-CURVE point, so the quadratic-to-cubic degree elevation has
 *   something to be exact about;
 * - a second simple glyph encoded with the REPEAT flag and one-byte deltas whose SIGN comes from a
 *   different flag bit, which is the encoding a naive reader gets backwards;
 * - a COMPOSITE glyph with two components, one plain `ARGS_ARE_XY_VALUES` offset and one with
 *   `WE_HAVE_A_SCALE`;
 * - `cmap` in format 4 and format 12, so the two can be asserted to agree;
 * - `loca` in the long format;
 * - a legacy `kern` format 0 pair AND a GPOS `kern` feature with one PairPos format 1 lookup and one
 *   PairPos format 2 (class-based) lookup;
 * - a GPOS `mark`/`mkmk` pair of lookups — MarkBasePos (type 4) over THREE mark classes and
 *   MarkMarkPos (type 6) — with two ZERO-ADVANCE mark glyphs, one lifted by its anchor pair and one
 *   whose anchor pair is flat (dy exactly 0) because its own outline carries the height;
 * - real table checksums and a real `checkSumAdjustment`.
 *
 * `FIXTURE` below states, in plain numbers, exactly what was written. A test asserts the parser
 * recovers those numbers — not "some path", those numbers.
 */

// ── byte writing ──────────────────────────────────────────────────────────────────────────────────

class Writer {
  private readonly parts: number[] = [];

  u8(v: number): this {
    this.parts.push(v & 0xff);
    return this;
  }

  u16(v: number): this {
    this.parts.push((v >> 8) & 0xff, v & 0xff);
    return this;
  }

  i16(v: number): this {
    return this.u16(v < 0 ? v + 0x10000 : v);
  }

  u32(v: number): this {
    this.parts.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
    return this;
  }

  tag(s: string): this {
    for (let i = 0; i < 4; i++) this.parts.push(s.charCodeAt(i) & 0xff);
    return this;
  }

  bytes(b: ArrayLike<number>): this {
    for (let i = 0; i < b.length; i++) this.parts.push(b[i]! & 0xff);
    return this;
  }

  zeros(n: number): this {
    for (let i = 0; i < n; i++) this.parts.push(0);
    return this;
  }

  /** UTF-16BE, which is how a platform-3 `name` string is stored. */
  utf16(s: string): this {
    for (let i = 0; i < s.length; i++) this.u16(s.charCodeAt(i));
    return this;
  }

  get length(): number {
    return this.parts.length;
  }

  done(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

const u16s = (...vs: number[]): Uint8Array => {
  const w = new Writer();
  for (const v of vs) w.u16(v);
  return w.done();
};

const i16s = (...vs: number[]): Uint8Array => {
  const w = new Writer();
  for (const v of vs) w.i16(v);
  return w.done();
};

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function pad4(b: Uint8Array): Uint8Array {
  const n = (4 - (b.length % 4)) % 4;
  if (!n) return b;
  const out = new Uint8Array(b.length + n);
  out.set(b, 0);
  return out;
}

// ── what the fixture states, in numbers a test can assert against ────────────────────────────────

export const FIXTURE = {
  unitsPerEm: 1000,
  numGlyphs: 6,
  family: "CommandAGI Fixture",
  subfamily: "Regular",
  postScriptName: "CommandAGIFixture-Regular",
  /**
   * codepoint -> glyph id, as the cmap is written.
   *
   * Two ranges, because a mark fixture has to be reachable in BOTH directions and a direction is not
   * a parameter a caller may set: it is resolved from the bidi level of the actual characters. `A`..`E`
   * gives an LTR run; U+064A..U+064C (Arabic yeh, fathatan, dammatan) gives the same three glyphs in an
   * RTL one. The Arabic codepoints are chosen for being CONTIGUOUS and for the second and third being
   * bidi class NSM, so the mark takes its base's level rather than starting a run of its own.
   *
   * U+0641..U+0643 (feh, qaf, kaf) reach glyphs 1..3 — the SAME three glyphs `A`..`C` reach, in
   * characters that resolve RTL. That is what lets one set of cursive anchors be asserted in both
   * directions: the main-direction half of GPOS CursivePos is the half whose sign flips, and a
   * fixture that could only be written LTR would prove exactly the branch that cannot be wrong.
   * All three are DUAL-JOINING, so they are also a real connected sequence rather than three
   * isolates that happen to be Arabic.
   *
   * U+0915 (ka) and U+093F (i-matra) reach glyphs 1 and 2, both with a non-zero advance, so an Indic
   * reordering case can assert a POSITION and not only an order. They are two single-codepoint
   * ranges rather than one span because Devanagari does not store them adjacently and a fixture that
   * pretended otherwise would be asserting against a font nobody would ever ship.
   */
  cmap: {
    0x41: 1,
    0x42: 2,
    0x43: 3,
    0x44: 4,
    0x45: 5,
    0x641: 1,
    0x642: 2,
    0x643: 3,
    0x64a: 3,
    0x64b: 4,
    0x64c: 5,
    0x915: 1,
    0x93f: 2,
  } as Record<number, number>,
  /**
   * Advance widths in font units, by glyph id.
   *
   * Glyphs 4 and 5 advance ZERO. That is what a combining mark is — it moves ink, not the pen — and it
   * is load-bearing for the mark fixtures twice over: the intervening-advance correction has the base's
   * 800 to subtract in LTR and the mark's own 0 to add in RTL, which is the whole asymmetry.
   */
  advances: [500, 600, 700, 800, 0, 0],
  leftSideBearings: [0, 100, 0, -50, 0, 0],
  ascender: 800,
  descender: -200,
  lineGap: 100,
  capHeight: 700,
  xHeight: 500,
  /** Glyph 1: a triangle whose apex is a single OFF-curve (quadratic) control point. */
  glyph1: {
    start: { x: 100, y: 0 },
    control: { x: 400, y: 800 },
    end: { x: 700, y: 0 },
    /** The exact degree-elevated cubic controls: P +- 2/3 (Q - P). */
    cubic1: { x: 300, y: 1600 / 3 },
    cubic2: { x: 500, y: 1600 / 3 },
  },
  /** Glyph 2: a 200x200 square, written with the REPEAT flag and signed one-byte deltas. */
  glyph2Square: { x: 0, y: 0, size: 200 },
  /** Glyph 3: glyph 2 offset by (200, 100), plus glyph 1 at half scale offset by (-100, 0). */
  glyph3: {
    componentOffset: { x: 200, y: 100 },
    scaledComponent: { scale: 0.5, offset: { x: -100, y: 0 } },
  },
  /**
   * Glyphs 4 and 5: the two zero-advance MARKS, each a 120x120 box.
   *
   * Glyph 4 sits ON the baseline and is lifted by its anchor pair. Glyph 5 sits at y 700..820 — its own
   * OUTLINE carries the height — and its anchor pair is deliberately flat. A real face does it both
   * ways, and the second is the one an implementation gets wrong: see `gposMarks.flat` below.
   */
  glyph4Box: { x: 0, y: 0, w: 120, h: 120 },
  glyph5Box: { x: 0, y: 700, w: 120, h: 120 },
  /** `kern` format 0: one pair. */
  kernPair: { left: 1, right: 2, value: -50 },
  /** GPOS `kern` feature: PairPos format 1, then PairPos format 2 (class-based). */
  gposPairPos1: { left: 2, right: 3, value: -30 },
  gposPairPos2: { left: 1, right: 3, value: -20 },
  /**
   * GSUB, written from the spec so a shaper can be tested without shipping a licensed Arabic face.
   *
   * `fina` is a SingleSubst FORMAT 1 — a delta — because that is how a real font maps a whole
   * alphabet's final forms, and a delta is the form a reader is most likely to get wrong (it is
   * signed and applied modulo 65536). `medi` is FORMAT 2, an explicit list, so both formats are
   * exercised. `liga` fuses glyph 1 + glyph 2 into glyph 3, which is the `fi` case.
   */
  gsub: {
    /** `fina`: glyph + 1, so glyph 1 becomes 2 and glyph 2 becomes 3. */
    finaDelta: 1,
    finaCoverage: [1, 2] as number[],
    /** `medi`: an explicit list — glyph 1 becomes 3. */
    mediFrom: 1,
    mediTo: 3,
    /** `liga`: [1, 2] becomes 3. */
    ligature: { first: 1, rest: [2] as number[], glyph: 3 },
  },
  /**
   * GPOS mark attachment, opt-in via `marks: true`, written from the spec.
   *
   * Glyph 3 is the BASE, glyph 2 is the MARK, and glyph 1 is a second mark that stacks onto glyph 2 via
   * `mkmk` — the three-glyph case, because MarkToBase alone would not show that a stacked mark inherits
   * the offset of the mark below it. The numbers are deliberately not round and not equal to each
   * other, so an implementation that swapped x for y, dropped the subtraction, or forgot the y-flip
   * fails rather than coincidentally passing.
   *
   * THREE mark classes, not one. A class index is meaningless outside its subtable and is used to
   * SUBSCRIPT the base's anchor array, so a single-class subtable cannot tell a reader that indexes
   * correctly from one that always reads element 0 — and every real face has several classes (a face
   * puts its above-marks and its below-marks on different anchors of the same letter).
   */
  gposMarks: {
    base: 3,
    /** The base's anchor for mark class 0, in font units, y UP. */
    baseAnchor: { x: 350, y: 720 },
    mark: 2,
    markClass: 0,
    /** The mark's OWN attachment point — the offset is `baseAnchor - markAnchor`. */
    markAnchor: { x: 90, y: -40 },
    stacked: 1,
    /** The mark's anchor as a mark2 (what the stacked mark lands on). */
    mark2Anchor: { x: 110, y: 260 },
    /** The stacked mark's own attachment point. */
    stackedAnchor: { x: 70, y: -25 },
    /**
     * A ZERO-ADVANCE mark whose anchor pair LIFTS it: dy is 525, and the mark's own box sits on the
     * baseline. The ordinary case, and the one that says the vertical offset is applied at all.
     *
     * dx is `305 - 60 = 245` and dy is `655 - 130 = 525`. In an LTR run the base's 800-unit advance is
     * subtracted (`245 - 800 = -555`); in an RTL run the mark's own advance is added instead
     * (`245 + 0 = 245`). Same anchors, same final ink position, two different `markDx` — which is the
     * asymmetry that let a missing correction hide in Arabic while Latin was a full letter wrong.
     */
    lifted: {
      glyph: 4,
      cls: 1,
      baseAnchor: { x: 305, y: 655 },
      markAnchor: { x: 60, y: 130 },
    },
    /**
     * A ZERO-ADVANCE mark whose anchor pair is FLAT: dy is exactly 0, and the mark's own outline (a box
     * at y 700..820) carries the height instead.
     *
     * This is legitimate — an anchor pair is a registration point, not a lift — and it is the case that
     * made `markDy !== 0` an unsound test for attachment. Two assertions inferring attachment from the
     * composed offset were removed in f022c7ec1 for exactly this; `PositionedGlyph.attached` is the
     * sound question and this pair is what keeps the answer honest on every host.
     *
     * dx is `290 - 55 = 235`; dy is `0 - 0 = 0`.
     */
    flat: {
      glyph: 5,
      cls: 2,
      baseAnchor: { x: 290, y: 0 },
      markAnchor: { x: 55, y: 0 },
    },
    /**
     * A SECOND mkmk pair, and the one that makes mark-to-mark a claim about DIACRITICS rather than
     * about arithmetic: glyph 5 stacks onto glyph 4, and BOTH advance zero.
     *
     * `stacked` above (glyph 1 onto glyph 2) proves the inheritance rule on glyphs that advance 500
     * and 600, which is fine as arithmetic and is not what a stacked Arabic vowel looks like. Here
     * the whole stack contributes nothing to the pen, so the two marks would land on top of each
     * other unless the upper one inherits the lower one's offset — which is the actual defect the
     * inheritance rule exists to prevent.
     *
     * Glyph 5 therefore carries TWO different mark anchors: `flat.markAnchor` in the MarkToBase
     * subtable and `ontoLifted.markAnchor` here. A reader that merged subtables would keep one of
     * them and place the mark confidently in the wrong place.
     */
    ontoLifted: {
      glyph: 5,
      cls: 0,
      /** The anchor on glyph 4 that a mark of class 0 lands on, in glyph 4's design space. */
      mark2Anchor: { x: 75, y: 415 },
      /** Glyph 5's own attachment point IN THIS SUBTABLE — deliberately not its MarkToBase one. */
      markAnchor: { x: 62, y: 705 },
    },
  },
  /**
   * GPOS CURSIVE ATTACHMENT (type 3, the `curs` feature), opt-in via `cursive`.
   *
   * Each covered glyph declares an ENTRY anchor (where the previous glyph's stroke arrives) and an
   * EXIT anchor (where its own stroke leaves). The spec's rule is that one glyph's exit anchor and
   * the next glyph's entry anchor COINCIDE — which in a horizontal run is a statement about x that
   * is paid for out of the ADVANCE, and a statement about y that is paid for out of the offset.
   * That split is the whole of cursive attachment and it is why this cannot be folded into mark
   * attachment: a mark moves ink and never the pen, and a cursive join moves both.
   *
   * The numbers are unequal, non-round and rising, so a reader that swapped entry for exit, dropped
   * the chaining, or ignored the RIGHT_TO_LEFT lookup flag produces a different answer rather than a
   * coincidentally equal one. Glyph 1 has NO entry anchor and glyph 3 has NO exit anchor, because a
   * word's first and last letters really are written that way and a zero offset in an EntryExitRecord
   * means "there is none", not "there is one at the origin".
   */
  cursive: {
    /**
     * The LEFT-TO-RIGHT face: a stroke leaves near the right edge of a glyph and arrives near the
     * left edge of the next one, which is how a connected script that runs left to right is drawn.
     */
    ltr: {
      glyph1: { entry: null, exit: { x: 480, y: 120 } },
      glyph2: { entry: { x: 40, y: 60 }, exit: { x: 560, y: 300 } },
      glyph3: { entry: { x: 20, y: 210 }, exit: null },
    },
    /**
     * The RIGHT-TO-LEFT face, and NOT the same numbers mirrored by the reader.
     *
     * In a script written right to left the next letter is drawn to the LEFT, so a glyph's exit
     * anchor sits at low x and its entry at high x — the opposite end from the LTR face. A fixture
     * that reused the LTR anchors would make the run's total advance come out NEGATIVE, which is
     * how it was caught: the main-direction branch is not a mirror of the other one, it is the same
     * identity solved for the other side of the pair.
     */
    rtl: {
      glyph1: { entry: null, exit: { x: 40, y: 90 } },
      glyph2: { entry: { x: 560, y: 200 }, exit: { x: 50, y: 330 } },
      glyph3: { entry: { x: 660, y: 415 }, exit: null },
    },
  },
  /**
   * GSUB CONTEXTUAL SUBSTITUTION (types 5 and 6), opt-in via `contextual`, ONE FORMAT PER FONT.
   *
   * Six formats, six separate fonts, because a contextual rule is defined by what it does NOT fire
   * on and six rules sharing five glyphs could not be made mutually exclusive without inventing
   * triggers no font would use. One format per build keeps every case's control text exact.
   *
   * In each font the substitution lookup is reachable ONLY from inside the contextual rule — no
   * feature names it. So the substituted glyph is proof the CONTEXT matched, and not proof that a
   * SingleSubst ran: a reader that ignores types 5 and 6 entirely leaves the text untouched.
   *
   * Type 5 (plain context): the input sequence is glyphs 1, 2, 3 and the nested lookup rewrites the
   * THIRD of them, so a reader that applies the nested lookup at the wrong sequence index changes a
   * different glyph rather than the same one.
   *
   * Type 6 (chained context): input glyph 3, backtrack glyphs 2 then 1, lookahead glyph 4. The
   * backtrack array is stored NEAREST-FIRST — the reversal a reader is most likely to get wrong —
   * so the control text swaps those two characters and must NOT substitute.
   */
  contextual: {
    /** Type 5: `A B C` becomes `A B E`. */
    plain: { input: [1, 2, 3] as number[], at: 2, from: 3, to: 5 },
    /** Type 6: `A B C D` becomes `A B E D`. Backtrack is [nearest, next] = [2, 1]. */
    chained: {
      backtrack: [2, 1] as number[],
      input: 3,
      lookahead: [4] as number[],
      at: 0,
      from: 3,
      to: 5,
    },
    /**
     * The nested SingleSubst, as a FORMAT 1 DELTA over two glyphs rather than a one-entry list.
     *
     * A delta, because the decoy below needs the nested lookup to be able to change the glyph it
     * lands on: a control whose substitution is a no-op cannot tell "the rule did not fire" from
     * "the rule fired and had nothing to do", which is the failure that left the coverage constraint
     * with no control at all. `3 + 2 = 5` is what the positive cases assert; `1 + 2 = 3` is what
     * makes the decoy visible.
     */
    nested: { coverage: [1, 3] as number[], delta: 2 },
    /**
     * GLYPHS GIVEN THE RULE'S CLASS AND LEFT OUT OF THE COVERAGE — the blind spot a format 2
     * subtable has and the other formats do not.
     *
     * In a class-keyed subtable the coverage and the ClassDef are separate tables and BOTH constrain
     * the anchoring position. A reader that consulted only the class matches a sequence the font
     * never described, and every positive case in this corpus still passes: the decoy is the only
     * text that can tell the difference.
     */
    decoy: { plain: 4, chained: 1 },
  },
  /**
   * The Devanagari pair, for the reordering case. `ka` is glyph 1 and the pre-base `i` matra is
   * glyph 2, both with a non-zero advance so the case can assert a POSITION rather than only an
   * order.
   */
  indic: { consonant: 0x915, preBaseMatra: 0x93f },
} as const;

/**
 * The CFF variant of the same face: an `OTTO` sfnt with every table above except `glyf`/`loca`,
 * replaced by a `CFF ` table whose Type 2 charstrings say exactly this.
 *
 * Glyph 1 opens with `hstem`, so the optional leading WIDTH argument arrives on a stem operator rather
 * than a moveto — the case a width parser gets wrong. Glyph 2 opens with `hstemhm` + `hintmask`, so the
 * mask byte has to be skipped by a count derived from the stems, and draws two of its four sides from a
 * LOCAL subroutine and a GLOBAL one, so both bias calculations are exercised.
 */
/**
 * WHAT THE FILTERING FACE'S GDEF DECLARES — the numbers a `filtering` fixture asserts against.
 *
 * Separate from {@link FIXTURE} because it is only meaningful for the `filtering` faces, and because
 * a reader tracing "why is glyph 4 skipped" should land on the DECLARATION rather than on a table
 * writer. Nothing here is inferable from the outlines: a mark is a mark because GDEF says so.
 */
export const GDEF_FIXTURE = {
  /** GlyphClassDef values, from the spec: 1 base, 2 ligature, 3 mark, 4 component. */
  baseClass: 1,
  markClass: 3,
  /** The two marks, glyphs 4 and 5 — the zero-advance boxes {@link FIXTURE} already defines. */
  markA: 4,
  markB: 5,
  /** Different MarkAttachClassDef classes, so MarkAttachmentType can select BETWEEN them. */
  markAAttachClass: 1,
  markBAttachClass: 2,
  /** The lookup's `markFilteringSet` index, whose set holds `markB` and NOT `markA`. */
  markGlyphSet: 0,
  /** The `liga` lookup's MarkAttachmentType value, matching `markAAttachClass`. */
  attachmentTypeSelected: 1,
} as const;

export const CFF_FIXTURE = {
  /** Charstring widths, which are independent of `hmtx` and are what the charstring itself declares. */
  widths: [0, 600, 700, 0, 0, 0],
  glyph1: {
    start: { x: 100, y: 0 },
    lineTo: { x: 700, y: 0 },
    curve: { c1: { x: 600, y: 400 }, c2: { x: 300, y: 800 }, to: { x: 100, y: 0 } },
  },
  glyph2: {
    corners: [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 200 },
      { x: 0, y: 200 },
    ],
  },
} as const;

// ── the tables ────────────────────────────────────────────────────────────────────────────────────

const GLYF_GLYPH1 = pad4(
  concat(
    i16s(1, 100, 0, 700, 800), // numberOfContours, xMin, yMin, xMax, yMax
    u16s(2, 0), //               endPtsOfContours[0] = 2, instructionLength = 0
    Uint8Array.from([0x01, 0x00, 0x01]), // on-curve, OFF-curve, on-curve; all deltas are int16
    i16s(100, 300, 300), //      x deltas
    i16s(0, 800, -800), //       y deltas
  ),
);

const GLYF_GLYPH2 = pad4(
  concat(
    i16s(1, 0, 0, 200, 200),
    u16s(3, 0), // endPtsOfContours[0] = 3, instructionLength = 0
    // 0x37 = ON_CURVE|X_SHORT|Y_SHORT|X_SAME_OR_POSITIVE|Y_SAME_OR_POSITIVE, with REPEAT (0x08) set
    // and a repeat count of 2 — so points 0, 1 and 2 share it. Point 3 clears X_SAME_OR_POSITIVE,
    // which is what makes its one-byte 200 mean MINUS 200.
    Uint8Array.from([0x3f, 0x02, 0x27]),
    Uint8Array.from([0, 200, 0, 200]), // x deltas: 0, +200, 0, -200
    Uint8Array.from([0, 0, 200, 0]), //   y deltas: 0, 0, +200, 0
  ),
);

const ARG_1_AND_2_ARE_WORDS = 0x0001;
const ARGS_ARE_XY_VALUES = 0x0002;
const WE_HAVE_A_SCALE = 0x0008;
const MORE_COMPONENTS = 0x0020;

const GLYF_GLYPH3 = pad4(
  concat(
    i16s(-1, -50, 0, 400, 400), // numberOfContours < 0 => composite
    u16s(ARG_1_AND_2_ARE_WORDS | ARGS_ARE_XY_VALUES | MORE_COMPONENTS, 2),
    i16s(200, 100),
    u16s(ARG_1_AND_2_ARE_WORDS | ARGS_ARE_XY_VALUES | WE_HAVE_A_SCALE, 1),
    i16s(-100, 0),
    i16s(0.5 * 16384), // F2Dot14
  ),
);

/** An axis-aligned box as one closed contour of four on-curve points, all deltas int16. */
function boxGlyph(box: { x: number; y: number; w: number; h: number }): Uint8Array {
  return pad4(
    concat(
      i16s(1, box.x, box.y, box.x + box.w, box.y + box.h),
      u16s(3, 0), // endPtsOfContours[0] = 3, instructionLength = 0
      Uint8Array.from([0x01, 0x01, 0x01, 0x01]), // all on-curve, every delta an int16
      i16s(box.x, box.w, 0, -box.w),
      i16s(box.y, 0, box.h, 0),
    ),
  );
}

/** Glyph 4: the mark that its anchor pair LIFTS — its own box sits on the baseline. */
const GLYF_GLYPH4 = boxGlyph(FIXTURE.glyph4Box);

/**
 * Glyph 5: the mark whose anchor pair is FLAT — the box is already at cap height, so the outline and
 * not the anchor is what puts the ink above the letter. A face really is written this way, and a test
 * that reads "attached" off a non-zero dy calls this one unattached.
 */
const GLYF_GLYPH5 = boxGlyph(FIXTURE.glyph5Box);

/** Glyph 0 (.notdef) is deliberately EMPTY — a zero-length `loca` entry is a legitimate blank glyph. */
const GLYF = concat(GLYF_GLYPH1, GLYF_GLYPH2, GLYF_GLYPH3, GLYF_GLYPH4, GLYF_GLYPH5);

function locaLong(): Uint8Array {
  const w = new Writer();
  const g1 = 0;
  const g2 = g1 + GLYF_GLYPH1.length;
  const g3 = g2 + GLYF_GLYPH2.length;
  const g4 = g3 + GLYF_GLYPH3.length;
  const g5 = g4 + GLYF_GLYPH4.length;
  const end = g5 + GLYF_GLYPH5.length;
  // glyph 0 occupies [0, 0) — an empty glyph, which is not the same as a missing one.
  w.u32(0).u32(g1).u32(g2).u32(g3).u32(g4).u32(g5).u32(end);
  return w.done();
}

function head(unitsPerEm: number): Uint8Array {
  const w = new Writer();
  w.u32(0x00010000); // version 1.0
  w.u32(0x00010000); // fontRevision 1.0
  w.u32(0); //         checkSumAdjustment, patched after the whole file is assembled
  w.u32(0x5f0f3cf5); // magicNumber
  w.u16(0x000b); //    flags: baseline at y=0, lsb at x=0, scale to ppem
  w.u16(unitsPerEm);
  w.u32(0).u32(0); // created
  w.u32(0).u32(0); // modified
  // xMin, yMin, xMax, yMax — over EVERY glyph, and glyph 5's box reaches y=820.
  w.i16(-50).i16(0).i16(700).i16(820);
  w.u16(0); //  macStyle
  w.u16(8); //  lowestRecPPEM
  w.i16(2); //  fontDirectionHint
  w.i16(1); //  indexToLocFormat: LONG
  w.i16(0); //  glyphDataFormat
  return w.done();
}

function hhea(): Uint8Array {
  const w = new Writer();
  w.u32(0x00010000);
  w.i16(FIXTURE.ascender).i16(FIXTURE.descender).i16(FIXTURE.lineGap);
  w.u16(800); // advanceWidthMax
  w.i16(-50).i16(0).i16(700); // minLeftSideBearing, minRightSideBearing, xMaxExtent
  w.i16(1).i16(0).i16(0); //     caretSlopeRise, caretSlopeRun, caretOffset
  w.i16(0).i16(0).i16(0).i16(0); // reserved
  w.i16(0); // metricDataFormat
  w.u16(FIXTURE.numGlyphs); // numberOfHMetrics
  return w.done();
}

function maxp(): Uint8Array {
  const w = new Writer();
  w.u32(0x00010000);
  w.u16(FIXTURE.numGlyphs);
  w.u16(4).u16(1); //   maxPoints, maxContours
  w.u16(8).u16(2); //   maxCompositePoints, maxCompositeContours
  w.u16(2).u16(0); //   maxZones, maxTwilightPoints
  w.u16(0).u16(0).u16(0).u16(0).u16(0); // storage, function/instruction defs, stack, instruction size
  w.u16(2).u16(1); //   maxComponentElements, maxComponentDepth
  return w.done();
}

function os2(): Uint8Array {
  const w = new Writer();
  w.u16(4); //   version
  w.i16(650); // xAvgCharWidth
  w.u16(400).u16(5).u16(0); // usWeightClass, usWidthClass, fsType
  for (let i = 0; i < 8; i++) w.i16(0); // sub/superscript sizes and offsets
  w.i16(50).i16(300); //                  yStrikeoutSize, yStrikeoutPosition
  w.i16(0); //                            sFamilyClass
  w.zeros(10); //                         panose
  w.u32(1).u32(0).u32(0).u32(0); //       ulUnicodeRange1-4
  w.tag("CAGI");
  w.u16(0x0040); // fsSelection: REGULAR (USE_TYPO_METRICS deliberately CLEAR, so hhea wins)
  // usFirstCharIndex, usLastCharIndex — DERIVED from the cmap's true extremes rather than typed, so
  // adding a range cannot leave the two disagreeing about the same font.
  w.u16(Math.min(...CMAP_RANGES.map((r) => r.start)));
  w.u16(Math.max(...CMAP_RANGES.map((r) => r.end)));
  w.i16(FIXTURE.ascender).i16(FIXTURE.descender).i16(FIXTURE.lineGap); // sTypo*
  w.u16(800).u16(200); // usWinAscent, usWinDescent
  w.u32(1).u32(0); //     ulCodePageRange1-2
  w.i16(FIXTURE.xHeight).i16(FIXTURE.capHeight);
  w.u16(0).u16(32).u16(1); // usDefaultChar, usBreakChar, usMaxContext
  return w.done();
}

function hmtx(): Uint8Array {
  const w = new Writer();
  for (let g = 0; g < FIXTURE.numGlyphs; g++) {
    w.u16(FIXTURE.advances[g]!);
    w.i16(FIXTURE.leftSideBearings[g]!);
  }
  return w.done();
}

function post(): Uint8Array {
  const w = new Writer();
  w.u32(0x00030000); // version 3.0: no glyph names at all
  w.u32(0); //          italicAngle
  w.i16(-100).i16(50); // underlinePosition, underlineThickness
  w.u32(0); //          isFixedPitch
  w.u32(0).u32(0).u32(0).u32(0);
  return w.done();
}

function nameTable(): Uint8Array {
  const strings: Array<{ nameId: number; value: string }> = [
    { nameId: 1, value: FIXTURE.family },
    { nameId: 2, value: FIXTURE.subfamily },
    { nameId: 4, value: `${FIXTURE.family} ${FIXTURE.subfamily}` },
    { nameId: 6, value: FIXTURE.postScriptName },
  ];
  const storage = new Writer();
  const records: Array<{ nameId: number; offset: number; length: number }> = [];
  for (const s of strings) {
    const offset = storage.length;
    storage.utf16(s.value);
    records.push({ nameId: s.nameId, offset, length: s.value.length * 2 });
  }
  const w = new Writer();
  w.u16(0); //                  format 0
  w.u16(records.length); //     count
  w.u16(6 + records.length * 12); // stringOffset, from the start of this table
  for (const r of records) {
    w.u16(3).u16(1).u16(0x0409); // Windows, Unicode BMP, en-US
    w.u16(r.nameId).u16(r.length).u16(r.offset);
  }
  return concat(w.done(), storage.done());
}

/**
 * The two ranges the fixture maps, each as one contiguous run of codepoints onto one contiguous run of
 * glyph ids. `A`..`E` -> 1..5, and U+064A..U+064C -> 3..5 (the same base and the same two marks, in
 * characters whose bidi class puts them in an RTL run).
 *
 * Sorted by `end`, which the format 4 binary search requires and the format 12 group list does too.
 */
const CMAP_RANGES: ReadonlyArray<{ start: number; end: number; glyph: number }> = [
  { start: 0x41, end: 0x45, glyph: 1 },
  { start: 0x641, end: 0x643, glyph: 1 },
  { start: 0x64a, end: 0x64c, glyph: 3 },
  { start: 0x915, end: 0x915, glyph: 1 },
  { start: 0x93f, end: 0x93f, glyph: 2 },
];

/** `cmap` format 4: one segment per range, plus the mandatory 0xFFFF terminator segment. */
function cmapFormat4(): Uint8Array {
  const w = new Writer();
  const segCount = CMAP_RANGES.length + 1;
  // 7 uint16 of header, the reservedPad, and four uint16 arrays of segCount each.
  const length = 7 * 2 + 2 + segCount * 8;
  const entrySelector = Math.floor(Math.log2(segCount));
  const searchRange = 2 * 2 ** entrySelector;
  w.u16(4); //            format
  w.u16(length);
  w.u16(0); //            language
  w.u16(segCount * 2);
  w.u16(searchRange)
    .u16(entrySelector)
    .u16(segCount * 2 - searchRange);
  for (const r of CMAP_RANGES) w.u16(r.end);
  w.u16(0xffff); //                     endCode of the terminator
  w.u16(0); //                          reservedPad
  for (const r of CMAP_RANGES) w.u16(r.start);
  w.u16(0xffff); //                     startCode of the terminator
  // idDelta, applied modulo 65536: 0x41 -> 1, and 0x64A -> 3.
  for (const r of CMAP_RANGES) w.i16(r.glyph - r.start);
  w.i16(1); //                          the terminator maps 0xFFFF to glyph 0
  for (let i = 0; i < segCount; i++) w.u16(0); // idRangeOffset: every segment is a plain delta
  const out = w.done();
  if (out.length !== length)
    throw new Error(`fixture bug: cmap format 4 is ${out.length} bytes, not ${length}`);
  return out;
}

/** `cmap` format 12: the same mappings, one group per range. */
function cmapFormat12(): Uint8Array {
  const w = new Writer();
  const length = 16 + CMAP_RANGES.length * 12;
  w.u16(12).u16(0); // format, reserved
  w.u32(length);
  w.u32(0); //        language
  w.u32(CMAP_RANGES.length);
  for (const r of CMAP_RANGES) w.u32(r.start).u32(r.end).u32(r.glyph);
  const out = w.done();
  if (out.length !== length)
    throw new Error(`fixture bug: cmap format 12 is ${out.length} bytes, not ${length}`);
  return out;
}

function cmapTable(which: 4 | 12 | "both"): Uint8Array {
  const subtables: Array<{ platformId: number; encodingId: number; bytes: Uint8Array }> = [];
  if (which === 4 || which === "both")
    subtables.push({ platformId: 3, encodingId: 1, bytes: cmapFormat4() });
  if (which === 12 || which === "both")
    subtables.push({ platformId: 3, encodingId: 10, bytes: cmapFormat12() });
  const headerLength = 4 + subtables.length * 8;
  const w = new Writer();
  w.u16(0).u16(subtables.length);
  let at = headerLength;
  for (const s of subtables) {
    w.u16(s.platformId).u16(s.encodingId).u32(at);
    at += s.bytes.length;
  }
  return concat(w.done(), ...subtables.map((s) => s.bytes));
}

/**
 * Legacy `kern`, Microsoft container, one format-0 subtable with one pair — plus, optionally, a second
 * subtable in a format this package does not read, so the "named but NOT fatal" path has a fixture.
 * Thirteen of the 788 faces on one machine carry exactly that shape.
 */
function kernTable(withUnreadable: boolean): Uint8Array {
  const w = new Writer();
  w.u16(0).u16(withUnreadable ? 2 : 1); // version 0, subtable count
  w.u16(0); //            subtable version
  w.u16(20); //           subtable length
  w.u16(0x0001); //       coverage: format 0 (high byte), horizontal (bit 0)
  w.u16(1); //            nPairs
  w.u16(6).u16(0).u16(0); // searchRange, entrySelector, rangeShift
  w.u16(FIXTURE.kernPair.left).u16(FIXTURE.kernPair.right).i16(FIXTURE.kernPair.value);
  if (withUnreadable) {
    w.u16(0).u16(10).u16(0x0201); // format 2 (a class array), horizontal; body deliberately inert
    w.u32(0);
  }
  return w.done();
}

/**
 * A GPOS with one `kern` feature naming two lookups: PairPos format 1 (an explicit pair) and PairPos
 * format 2 (a class pair). Both formats matter, and a parser that reads only one of them silently
 * unkerns half the fonts in the world.
 */
/**
 * A GSUB with three lookups behind three features, written by hand from the spec.
 *
 * ScriptList names DFLT only, and the reader gathers lookups from the FeatureList regardless of
 * script — so a fixture with one script exercises the same path a multi-script font takes.
 */
function gsubTable(): Uint8Array {
  const scriptList = concat(
    u16s(1),
    new Writer().tag("DFLT").done(),
    u16s(8),
    u16s(4, 0),
    u16s(0, 0xffff, 3, 0, 1, 2), // LangSys naming features 0, 1, 2
  );

  const featureList = concat(
    u16s(3),
    new Writer().tag("fina").done(),
    u16s(3 * 6 + 2), //                       featureOffset for `fina`
    new Writer().tag("liga").done(),
    u16s(3 * 6 + 2 + 6), //                   `liga`
    new Writer().tag("medi").done(),
    u16s(3 * 6 + 2 + 12), //                  `medi`
    u16s(0, 1, 0), //                         Feature `fina`: lookup [0]
    u16s(0, 1, 1), //                         Feature `liga`: lookup [1]
    u16s(0, 1, 2), //                         Feature `medi`: lookup [2]
  );

  // Lookup 0 — SingleSubst format 1 (delta) over glyphs 1 and 2.
  const covFina = u16s(1, FIXTURE.gsub.finaCoverage.length, ...FIXTURE.gsub.finaCoverage);
  const single1 = concat(u16s(1, 6), i16s(FIXTURE.gsub.finaDelta), covFina);
  const lookup0 = concat(u16s(1, 0, 1, 8), single1);

  // Lookup 1 — LigatureSubst: glyph 1 + glyph 2 -> glyph 3.
  const covLiga = u16s(1, 1, FIXTURE.gsub.ligature.first);
  const ligature = concat(
    u16s(FIXTURE.gsub.ligature.glyph, FIXTURE.gsub.ligature.rest.length + 1),
    u16s(...FIXTURE.gsub.ligature.rest),
  );
  const ligatureSet = concat(u16s(1, 4), ligature);
  const ligSubstHeader = 6 + 2;
  const ligSubst = concat(
    u16s(1, ligSubstHeader, 1, ligSubstHeader + covLiga.length),
    covLiga,
    ligatureSet,
  );
  const lookup1 = concat(u16s(4, 0, 1, 8), ligSubst);

  // Lookup 2 — SingleSubst format 2 (explicit list): glyph 1 -> glyph 3.
  const covMedi = u16s(1, 1, FIXTURE.gsub.mediFrom);
  const single2 = concat(u16s(2, 8, 1, FIXTURE.gsub.mediTo), covMedi);
  const lookup2 = concat(u16s(1, 0, 1, 8), single2);

  const lookupListHeader = 2 + 3 * 2;
  const lookupList = concat(
    u16s(
      3,
      lookupListHeader,
      lookupListHeader + lookup0.length,
      lookupListHeader + lookup0.length + lookup1.length,
    ),
    lookup0,
    lookup1,
    lookup2,
  );

  const header = 10;
  return concat(
    u16s(1, 0, header, header + scriptList.length, header + scriptList.length + featureList.length),
    scriptList,
    featureList,
    lookupList,
  );
}

function gposTable(): Uint8Array {
  // ScriptList: DFLT -> a default LangSys naming feature 0.
  const scriptList = concat(
    u16s(1), //            scriptCount
    new Writer().tag("DFLT").done(),
    u16s(8), //            scriptOffset, from the start of the ScriptList
    u16s(4, 0), //         Script: defaultLangSysOffset = 4, langSysCount = 0
    u16s(0, 0xffff, 1, 0), // LangSys: lookupOrder, requiredFeatureIndex, featureIndexCount, [0]
  );

  const featureList = concat(
    u16s(1),
    new Writer().tag("kern").done(),
    u16s(8), //     featureOffset
    u16s(0, 2, 0, 1), // Feature: featureParams, lookupIndexCount, lookupListIndices [0, 1]
  );

  // Lookup 0 -- PairPos format 1: glyph 2 followed by glyph 3 gets -30.
  const cov1 = u16s(1, 1, FIXTURE.gposPairPos1.left); // Coverage format 1, one glyph
  const pairSet = concat(u16s(1, FIXTURE.gposPairPos1.right), i16s(FIXTURE.gposPairPos1.value));
  const pp1Header = 10 + 2; // through pairSetOffsets[1]
  const pairPos1 = concat(u16s(1, pp1Header, 0x0004, 0, 1, pp1Header + cov1.length), cov1, pairSet);
  const lookup0 = concat(u16s(2, 0, 1, 8), pairPos1);

  // Lookup 1 -- PairPos format 2: class 1 (glyph 1) followed by class 1 (glyph 3) gets -20.
  const cov2 = u16s(1, 1, FIXTURE.gposPairPos2.left);
  const classDef1 = u16s(2, 1, FIXTURE.gposPairPos2.left, FIXTURE.gposPairPos2.left, 1);
  const classDef2 = u16s(2, 1, FIXTURE.gposPairPos2.right, FIXTURE.gposPairPos2.right, 1);
  const pp2Header = 16 + 2 * 2 * 2; // fields + class1Count * class2Count * one int16 value record
  const pairPos2 = concat(
    u16s(
      2,
      pp2Header,
      0x0004,
      0,
      pp2Header + cov2.length,
      pp2Header + cov2.length + classDef1.length,
      2,
      2,
    ),
    i16s(0, 0, 0, FIXTURE.gposPairPos2.value),
    cov2,
    classDef1,
    classDef2,
  );
  const lookup1 = concat(u16s(2, 0, 1, 8), pairPos2);

  const lookupListHeader = 2 + 2 * 2;
  const lookupList = concat(
    u16s(2, lookupListHeader, lookupListHeader + lookup0.length),
    lookup0,
    lookup1,
  );

  const gposHeader = 10;
  return concat(
    u16s(
      1,
      0,
      gposHeader,
      gposHeader + scriptList.length,
      gposHeader + scriptList.length + featureList.length,
    ),
    scriptList,
    featureList,
    lookupList,
  );
}

/**
 * A GPOS carrying `mark` (MarkToBase, type 4) and `mkmk` (MarkToMark, type 6) and nothing else.
 *
 * A SEPARATE table from `gposTable()` rather than an addition to it, for the reason `gsub` is opt-in:
 * this fixture is shared, and a face that suddenly attaches marks changes what every kerning and
 * layout test measures. A test that wants attachment asks for it.
 */
function gposMarksTable(): Uint8Array {
  const M = FIXTURE.gposMarks;
  const scriptList = concat(
    u16s(1),
    new Writer().tag("DFLT").done(),
    u16s(8),
    u16s(4, 0),
    u16s(0, 0xffff, 2, 0, 1), // two features: [0] mark, [1] mkmk
  );
  const featureList = concat(
    u16s(2),
    new Writer().tag("mark").done(),
    u16s(2 + 2 * 6), //        featureOffset for "mark"
    new Writer().tag("mkmk").done(),
    u16s(2 + 2 * 6 + 6), //    featureOffset for "mkmk" — Feature "mark" above is SIX bytes, not eight
    u16s(0, 1, 0), //          Feature "mark": lookupListIndices [0]
    u16s(0, 1, 1), //          Feature "mkmk": lookupListIndices [1]
  );

  type Anchor = { readonly x: number; readonly y: number };

  // An Anchor format 1 is six bytes: format, x, y.
  const ANCHOR_SIZE = 6;
  const anchor = (a: Anchor): Uint8Array => concat(u16s(1), i16s(a.x, a.y));

  /**
   * MarkArray: `markCount`, then one MarkRecord per mark — `{ uint16 markClass; Offset16 anchor }`,
   * the offset measured from the START of the MarkArray. The records are in COVERAGE order, because
   * the class and anchor of the i-th covered glyph are read from the i-th record.
   */
  const markArray = (marks: ReadonlyArray<{ cls: number; anchor: Anchor }>): Uint8Array => {
    const recordsSize = 2 + marks.length * 4;
    const w = new Writer();
    w.u16(marks.length);
    marks.forEach((m, i) => w.u16(m.cls).u16(recordsSize + i * ANCHOR_SIZE));
    return concat(w.done(), ...marks.map((m) => anchor(m.anchor)));
  };

  /**
   * BaseArray / Mark2Array: `count`, then one record per covered glyph holding `markClassCount`
   * anchor offsets — the anchor a mark of THAT class lands on. A zero offset is "this glyph declares
   * no anchor for that class", which is why the array is written offsets-first and anchors after.
   */
  const ontoArray = (
    rows: ReadonlyArray<ReadonlyArray<Anchor | null>>,
    classCount: number,
  ): Uint8Array => {
    const recordsSize = 2 + rows.length * classCount * 2;
    const anchors: Anchor[] = [];
    const w = new Writer();
    w.u16(rows.length);
    for (const row of rows) {
      if (row.length !== classCount)
        throw new Error("fixture bug: a base record must hold one offset per class");
      for (const a of row) {
        if (!a) {
          w.u16(0);
          continue;
        }
        w.u16(recordsSize + anchors.length * ANCHOR_SIZE);
        anchors.push(a);
      }
    }
    return concat(w.done(), ...anchors.map(anchor));
  };

  /**
   * One MarkBasePos / MarkMarkPos subtable, format 1. Byte-identical layouts, so one writer:
   * posFormat, the two coverage offsets, markClassCount, and the two array offsets.
   *
   * Both coverage tables are format 1 and therefore must list glyph ids in INCREASING order.
   */
  const build = (
    moving: ReadonlyArray<{ glyph: number; cls: number; anchor: Anchor }>,
    onto: ReadonlyArray<{ glyph: number; anchors: ReadonlyArray<Anchor | null> }>,
    classCount: number,
  ): Uint8Array => {
    const sorted = [...moving].sort((a, b) => a.glyph - b.glyph);
    const ontoSorted = [...onto].sort((a, b) => a.glyph - b.glyph);
    const header = 12; // format, 2 coverage offsets, classCount, 2 array offsets
    const covA = u16s(1, sorted.length, ...sorted.map((m) => m.glyph));
    const covB = u16s(1, ontoSorted.length, ...ontoSorted.map((o) => o.glyph));
    const ma = markArray(sorted);
    const oa = ontoArray(
      ontoSorted.map((o) => o.anchors),
      classCount,
    );
    return concat(
      u16s(
        1, //                                     posFormat
        header, //                                markCoverageOffset
        header + covA.length, //                  baseCoverageOffset
        classCount, //                            markClassCount
        header + covA.length + covB.length, //    markArrayOffset
        header + covA.length + covB.length + ma.length, // baseArrayOffset
      ),
      covA,
      covB,
      ma,
      oa,
    );
  };

  // MarkToBase: THREE classes on one base. Class 0 is the original 600-advance mark; classes 1 and 2
  // are the zero-advance marks, one with a lifting anchor pair and one whose pair is flat.
  const sub0 = build(
    [
      { glyph: M.mark, cls: M.markClass, anchor: M.markAnchor },
      { glyph: M.lifted.glyph, cls: M.lifted.cls, anchor: M.lifted.markAnchor },
      { glyph: M.flat.glyph, cls: M.flat.cls, anchor: M.flat.markAnchor },
    ],
    [{ glyph: M.base, anchors: [M.baseAnchor, M.lifted.baseAnchor, M.flat.baseAnchor] }],
    3,
  );
  // MarkToMark: TWO pairs. Glyph 1 onto glyph 2 is the arithmetic case (both advance); glyph 5 onto
  // glyph 4 is the diacritic case (both advance ZERO), which is the one where a missing inheritance
  // rule stacks two vowels in the same place instead of one above the other.
  const sub1 = build(
    [
      { glyph: M.stacked, cls: M.markClass, anchor: M.stackedAnchor },
      { glyph: M.ontoLifted.glyph, cls: M.ontoLifted.cls, anchor: M.ontoLifted.markAnchor },
    ],
    [
      { glyph: M.mark, anchors: [M.mark2Anchor] },
      { glyph: M.lifted.glyph, anchors: [M.ontoLifted.mark2Anchor] },
    ],
    1,
  );
  const lookup0 = concat(u16s(4, 0, 1, 8), sub0);
  const lookup1 = concat(u16s(6, 0, 1, 8), sub1);
  const lookupListHeader = 2 + 2 * 2;
  const lookupList = concat(
    u16s(2, lookupListHeader, lookupListHeader + lookup0.length),
    lookup0,
    lookup1,
  );

  const gposHeader = 10;
  return concat(
    u16s(
      1,
      0,
      gposHeader,
      gposHeader + scriptList.length,
      gposHeader + scriptList.length + featureList.length,
    ),
    scriptList,
    featureList,
    lookupList,
  );
}

/**
 * A GPOS carrying ONLY the `curs` feature: one CursivePos (type 3) format 1 subtable over glyphs
 * 1, 2 and 3, with the anchors `FIXTURE.cursive` declares.
 *
 * Its own table for the reason `mark`/`mkmk` has one — cursive attachment REWRITES ADVANCES, so a
 * face that carried it would change the width every kerning and layout test measures.
 *
 * `rightToLeft` sets the lookup's RIGHT_TO_LEFT flag (bit 0), which is NOT the run's direction and is
 * the thing a reader is most likely to conflate with it: the flag decides which glyph of a joined
 * pair MOVES vertically — the second one when it is clear, the first when it is set — and a font may
 * set it in an LTR run and clear it in an RTL one.
 */
function gposCursiveTable(kind: CursiveKind): Uint8Array {
  const rightToLeft = kind === "right-to-left-lookup";
  const face = kind === "rtl" ? FIXTURE.cursive.rtl : FIXTURE.cursive.ltr;
  // The one case where the JOIN itself has to reach across a glyph. Every real Arabic `curs` lookup
  // sets IgnoreMarks, and a join made only between adjacent glyphs stops joining at the first
  // harakat — the letters then sit side by side in exactly the word that needed the join.
  const flag = rightToLeft ? 0x0001 : kind === "ltr-ignore-marks" ? 0x0008 : 0;
  const scriptList = concat(
    u16s(1),
    new Writer().tag("DFLT").done(),
    u16s(8),
    u16s(4, 0),
    u16s(0, 0xffff, 1, 0),
  );
  const featureList = concat(u16s(1), new Writer().tag("curs").done(), u16s(8), u16s(0, 1, 0));

  type Anchor = { readonly x: number; readonly y: number } | null;
  const records: Array<{ glyph: number; entry: Anchor; exit: Anchor }> = [
    { glyph: 1, ...face.glyph1 },
    { glyph: 2, ...face.glyph2 },
    { glyph: 3, ...face.glyph3 },
  ];
  const ANCHOR_SIZE = 6;
  const header = 6 + records.length * 4; // posFormat, coverageOffset, entryExitCount, the records
  const coverage = u16s(1, records.length, ...records.map((r) => r.glyph));
  const anchorsAt = header + coverage.length;
  const anchors: Array<{ x: number; y: number }> = [];
  const offsetFor = (a: Anchor): number => {
    // A ZERO offset is "this record declares no such anchor", never "an anchor at the array's start".
    if (!a) return 0;
    const at = anchorsAt + anchors.length * ANCHOR_SIZE;
    anchors.push(a);
    return at;
  };
  // posFormat, coverageOffset (measured from the subtable start; the coverage sits AFTER the
  // records), entryExitCount — then one EntryExitRecord per covered glyph.
  const recordBytes = new Writer();
  for (const r of records) recordBytes.u16(offsetFor(r.entry)).u16(offsetFor(r.exit));
  const subtable = concat(
    u16s(1, header, records.length),
    recordBytes.done(),
    coverage,
    ...anchors.map((a) => concat(u16s(1), i16s(a.x, a.y))),
  );
  const lookup0 = concat(u16s(3, flag, 1, 8), subtable);
  const lookupList = concat(u16s(1, 4), lookup0);

  const gposHeader = 10;
  return concat(
    u16s(
      1,
      0,
      gposHeader,
      gposHeader + scriptList.length,
      gposHeader + scriptList.length + featureList.length,
    ),
    scriptList,
    featureList,
    lookupList,
  );
}

/** Which cursive face a build emits; see `FIXTURE.cursive` and `TestFontOptions.cursive`. */
/**
 * WHICH LOOKUP FLAG the `filtering` face's one LigatureSubst lookup carries.
 *
 * Every kind writes the SAME ligature (glyph 1 + glyph 2 -> glyph 3) and the SAME GDEF; only the
 * lookup's flag differs, which is what makes the pairs below a controlled experiment rather than five
 * unrelated fonts. `"none"` is the flag-free control and `"ignore-marks-no-gdef"` is the same
 * IgnoreMarks lookup over a face with NO GDEF at all.
 */
export type FilteringKind =
  | "none"
  | "ignore-marks"
  | "ignore-base-glyphs"
  | "mark-attachment-type"
  | "mark-filtering-set"
  | "ignore-marks-no-gdef";

const FILTERING_FLAG: Record<FilteringKind, number> = {
  // The bit values are the spec's (OpenType 1.9, "Lookup Table"): 0x0002 IGNORE_BASE_GLYPHS,
  // 0x0004 IGNORE_LIGATURES, 0x0008 IGNORE_MARKS, 0x0010 USE_MARK_FILTERING_SET, and the high byte
  // is MARK_ATTACHMENT_TYPE.
  none: 0x0000,
  "ignore-marks": 0x0008,
  "ignore-base-glyphs": 0x0002,
  // markAttachmentType = 1, so a mark of attach class 1 is SEEN and every other mark is skipped.
  "mark-attachment-type": 0x0100,
  "mark-filtering-set": 0x0010,
  "ignore-marks-no-gdef": 0x0008,
};

/**
 * GDEF 1.2 for the filtering face.
 *
 * The classification is DECLARED, never inferred: glyphs 1-3 are bases and glyphs 4-5 are marks,
 * which is what makes "IgnoreMarks skipped glyph 4" a statement about the font rather than about a
 * zero advance. Glyphs 4 and 5 carry DIFFERENT mark attachment classes (1 and 2) and only glyph 5 is
 * in mark glyph set 0 — so one font can prove that MarkAttachmentType and UseMarkFilteringSet select
 * BETWEEN two marks, which a single-mark fixture cannot distinguish from "skips every mark".
 */
function gdefTable(): Uint8Array {
  // ClassDef format 2: ranges of (start, end, class).
  const glyphClassDef = u16s(2, 2, 1, 3, GDEF_FIXTURE.baseClass, 4, 5, GDEF_FIXTURE.markClass);
  const markAttachClassDef = u16s(
    2,
    2,
    GDEF_FIXTURE.markA,
    GDEF_FIXTURE.markA,
    GDEF_FIXTURE.markAAttachClass,
    GDEF_FIXTURE.markB,
    GDEF_FIXTURE.markB,
    GDEF_FIXTURE.markBAttachClass,
  );
  // MarkGlyphSets: format, count, then one Offset32 per set FROM THE START OF THIS TABLE.
  const markGlyphSetCoverage = u16s(1, 1, GDEF_FIXTURE.markB);
  const markGlyphSets = concat(u16s(1, 1), new Writer().u32(8).done(), markGlyphSetCoverage);

  const header = 14; // 1.2: version, GlyphClassDef, AttachList, LigCaretList, MarkAttachClassDef, MarkGlyphSets
  const glyphClassAt = header;
  const markAttachAt = glyphClassAt + glyphClassDef.length;
  const markSetsAt = markAttachAt + markAttachClassDef.length;
  return concat(
    u16s(1, 2, glyphClassAt, 0, 0, markAttachAt, markSetsAt),
    glyphClassDef,
    markAttachClassDef,
    markGlyphSets,
  );
}

/**
 * A GSUB carrying ONE `liga` LigatureSubst lookup whose lookupFlag is the whole experiment.
 *
 * `markFilteringSet` is a uint16 that FOLLOWS the subtable-offset array and exists ONLY when
 * USE_MARK_FILTERING_SET is set, so the subtable offset is 10 rather than 8 for that one kind. A
 * writer that emitted it unconditionally would produce a font every other reader rejects, and one
 * that never emitted it would make the flag unreadable.
 */
function gsubFilteringTable(kind: FilteringKind): Uint8Array {
  const scriptList = concat(
    u16s(1),
    new Writer().tag("DFLT").done(),
    u16s(8),
    u16s(4, 0),
    u16s(0, 0xffff, 1, 0),
  );
  const featureList = concat(u16s(1), new Writer().tag("liga").done(), u16s(8), u16s(0, 1, 0));

  const covLiga = u16s(1, 1, FIXTURE.gsub.ligature.first);
  const ligature = concat(
    u16s(FIXTURE.gsub.ligature.glyph, FIXTURE.gsub.ligature.rest.length + 1),
    u16s(...FIXTURE.gsub.ligature.rest),
  );
  const ligatureSet = concat(u16s(1, 4), ligature);
  const ligSubstHeader = 6 + 2;
  const ligSubst = concat(
    u16s(1, ligSubstHeader, 1, ligSubstHeader + covLiga.length),
    covLiga,
    ligatureSet,
  );
  const flag = FILTERING_FLAG[kind];
  const usesSet = (flag & 0x0010) !== 0;
  const lookup0 = usesSet
    ? concat(u16s(4, flag, 1, 10, GDEF_FIXTURE.markGlyphSet), ligSubst)
    : concat(u16s(4, flag, 1, 8), ligSubst);

  const lookupList = concat(u16s(1, 4), lookup0);
  const header = 10;
  return concat(
    u16s(1, 0, header, header + scriptList.length, header + scriptList.length + featureList.length),
    scriptList,
    featureList,
    lookupList,
  );
}

export type CursiveKind = "ltr" | "rtl" | "right-to-left-lookup" | "ltr-ignore-marks";

/** Which contextual GSUB shape a build emits — one per font; see `FIXTURE.contextual`. */
export type ContextualFormat = "5.1" | "5.2" | "5.3" | "6.1" | "6.2" | "6.3";

/**
 * A GSUB whose ONLY feature-reachable lookup is a contextual one (type 5 or type 6), plus a
 * SingleSubst that NO feature names and that therefore runs only when the context matches.
 *
 * That separation is what makes the case discriminating: a reader with no support for types 5 and 6
 * leaves the text exactly as `cmap` gave it, and cannot accidentally pass by applying the nested
 * lookup unconditionally.
 */
function gsubContextualTable(kind: ContextualFormat): Uint8Array {
  const C = FIXTURE.contextual;
  const cov = (...glyphs: number[]): Uint8Array => u16s(1, glyphs.length, ...glyphs);
  /** ClassDef format 2, one range per glyph, sorted by start as the format requires. */
  const classDef = (entries: ReadonlyArray<readonly [number, number]>): Uint8Array => {
    const sorted = [...entries].sort((a, b) => a[0] - b[0]);
    return concat(u16s(2, sorted.length), ...sorted.map(([g, c]) => u16s(g, g, c)));
  };
  /** SequenceLookupRecord: where in the matched input to apply which lookup. */
  const record = (sequenceIndex: number, lookupIndex: number): Uint8Array =>
    u16s(sequenceIndex, lookupIndex);
  /** A RuleSet holding exactly one rule, whose offset is therefore always 4. */
  const ruleSet = (rule: Uint8Array): Uint8Array => concat(u16s(1, 4), rule);

  const NESTED = 1; // the lookup list index of the SingleSubst below

  let subtable: Uint8Array;
  let lookupType: number;
  switch (kind) {
    case "5.1": {
      lookupType = 5;
      // glyphCount counts the coverage glyph, so inputSequence holds the remaining two.
      const rule = concat(
        u16s(C.plain.input.length, 1, ...C.plain.input.slice(1)),
        record(C.plain.at, NESTED),
      );
      const coverage = cov(C.plain.input[0]!);
      const header = 8; // format, coverageOffset, seqRuleSetCount, one offset
      subtable = concat(u16s(1, header, 1, header + coverage.length), coverage, ruleSet(rule));
      break;
    }
    case "5.2": {
      lookupType = 5;
      // Every input glyph gets its OWN class number, so a reader that read the wrong ClassDef or
      // mixed up class and glyph produces a rule that does not fire.
      // The decoy shares the FIRST input glyph's class and is deliberately absent from the coverage.
      const cd = classDef([
        ...C.plain.input.map((g, i) => [g, i + 1] as const),
        [C.decoy.plain, 1] as const,
      ]);
      const coverage = cov(C.plain.input[0]!);
      // The coverage glyph's class selects the rule set, and its class is 1 — so set 0 is empty.
      const header = 12; // format, coverage, classDef, count, two offsets
      const rule = concat(
        u16s(C.plain.input.length, 1, ...C.plain.input.map((_, i) => i + 1).slice(1)),
        record(C.plain.at, NESTED),
      );
      subtable = concat(
        u16s(2, header, header + coverage.length, 2, 0, header + coverage.length + cd.length),
        coverage,
        cd,
        ruleSet(rule),
      );
      break;
    }
    case "5.3": {
      lookupType = 5;
      const coverages = C.plain.input.map((g) => cov(g));
      const header = 6 + coverages.length * 2 + 4;
      let at = header;
      const offsets = coverages.map((c) => {
        const here = at;
        at += c.length;
        return here;
      });
      subtable = concat(
        u16s(3, coverages.length, 1, ...offsets),
        record(C.plain.at, NESTED),
        ...coverages,
      );
      break;
    }
    case "6.1": {
      lookupType = 6;
      const coverage = cov(C.chained.input);
      const rule = concat(
        u16s(C.chained.backtrack.length, ...C.chained.backtrack),
        u16s(1), // inputGlyphCount, counting the coverage glyph; nothing follows it
        u16s(C.chained.lookahead.length, ...C.chained.lookahead),
        u16s(1),
        record(C.chained.at, NESTED),
      );
      const header = 8;
      subtable = concat(u16s(1, header, 1, header + coverage.length), coverage, ruleSet(rule));
      break;
    }
    case "6.2": {
      lookupType = 6;
      const coverage = cov(C.chained.input);
      // THREE ClassDefs, numbering the same glyphs DIFFERENTLY on purpose: a reader that used one
      // of them for all three positions matches the wrong sequence rather than none.
      const backtrackCd = classDef(C.chained.backtrack.map((g, i) => [g, i + 1] as const));
      // Same decoy trick on the input ClassDef: the right class, outside the coverage.
      const inputCd = classDef([
        [C.chained.input, 1],
        [C.decoy.chained, 1],
      ]);
      const lookaheadCd = classDef(C.chained.lookahead.map((g) => [g, 1] as const));
      const header = 16; // format, coverage, three classDefs, count, two offsets
      const rule = concat(
        u16s(C.chained.backtrack.length, ...C.chained.backtrack.map((_, i) => i + 1)),
        u16s(1),
        u16s(C.chained.lookahead.length, ...C.chained.lookahead.map(() => 1)),
        u16s(1),
        record(C.chained.at, NESTED),
      );
      let at = header + coverage.length;
      const backtrackAt = at;
      at += backtrackCd.length;
      const inputAt = at;
      at += inputCd.length;
      const lookaheadAt = at;
      at += lookaheadCd.length;
      subtable = concat(
        u16s(2, header, backtrackAt, inputAt, lookaheadAt, 2, 0, at),
        coverage,
        backtrackCd,
        inputCd,
        lookaheadCd,
        ruleSet(rule),
      );
      break;
    }
    case "6.3": {
      lookupType = 6;
      const backtrack = C.chained.backtrack.map((g) => cov(g));
      const input = [cov(C.chained.input)];
      const lookahead = C.chained.lookahead.map((g) => cov(g));
      const header =
        2 +
        (2 + backtrack.length * 2) +
        (2 + input.length * 2) +
        (2 + lookahead.length * 2) +
        2 +
        4;
      let at = header;
      const place = (tables: Uint8Array[]): number[] =>
        tables.map((t) => {
          const here = at;
          at += t.length;
          return here;
        });
      const backtrackOffsets = place(backtrack);
      const inputOffsets = place(input);
      const lookaheadOffsets = place(lookahead);
      subtable = concat(
        u16s(3, backtrack.length, ...backtrackOffsets),
        u16s(input.length, ...inputOffsets),
        u16s(lookahead.length, ...lookaheadOffsets),
        u16s(1),
        record(C.chained.at, NESTED),
        ...backtrack,
        ...input,
        ...lookahead,
      );
      break;
    }
  }

  // The nested lookup, named by NO feature: a SingleSubst FORMAT 1 — a signed delta over a coverage
  // of two glyphs, so it can change the decoy as well as the intended target.
  const nested = concat(u16s(1, 6), i16s(C.nested.delta), cov(...C.nested.coverage));

  const lookup0 = concat(u16s(lookupType, 0, 1, 8), subtable);
  const lookup1 = concat(u16s(1, 0, 1, 8), nested);
  const lookupListHeader = 2 + 2 * 2;
  const lookupList = concat(
    u16s(2, lookupListHeader, lookupListHeader + lookup0.length),
    lookup0,
    lookup1,
  );

  const scriptList = concat(
    u16s(1),
    new Writer().tag("DFLT").done(),
    u16s(8),
    u16s(4, 0),
    u16s(0, 0xffff, 1, 0),
  );
  const featureList = concat(u16s(1), new Writer().tag("calt").done(), u16s(8), u16s(0, 1, 0));
  const header = 10;
  return concat(
    u16s(1, 0, header, header + scriptList.length, header + scriptList.length + featureList.length),
    scriptList,
    featureList,
    lookupList,
  );
}

// ── the CFF variant ───────────────────────────────────────────────────────────────────────────────

/** A Type 2 / DICT operand, in the shortest encoding that holds it — three of the four forms. */
function csNum(v: number): number[] {
  if (v >= -107 && v <= 107) return [v + 139];
  if (v >= 108 && v <= 1131) {
    const d = v - 108;
    return [247 + (d >> 8), d & 0xff];
  }
  if (v <= -108 && v >= -1131) {
    const d = -v - 108;
    return [251 + (d >> 8), d & 0xff];
  }
  return [28, (v >> 8) & 0xff, v & 0xff];
}

/** The fixed five-byte integer form, so a DICT holding a forward offset has a STABLE size. */
function dictInt32(v: number): number[] {
  return [29, (v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

/** A CFF INDEX: count, offset size, 1-based offsets, then the concatenated entries. */
function cffIndex(entries: Uint8Array[], offSize = 2): Uint8Array {
  if (!entries.length) return u16s(0);
  const w = new Writer();
  w.u16(entries.length).u8(offSize);
  let offset = 1;
  const write = (v: number): void => {
    for (let k = offSize - 1; k >= 0; k--) w.u8((v >> (8 * k)) & 0xff);
  };
  write(offset);
  for (const e of entries) {
    offset += e.length;
    write(offset);
  }
  return concat(w.done(), ...entries);
}

const CS = {
  hstem: 1,
  rlineto: 5,
  rrcurveto: 8,
  callsubr: 10,
  ret: 11,
  endchar: 14,
  hstemhm: 18,
  hintmask: 19,
  rmoveto: 21,
  callgsubr: 29,
} as const;

/** Subr number -107 addresses index 0 when the bias is 107, which it is for any INDEX under 1240. */
const SUBR_ZERO = -107;

function cffTable(): Uint8Array {
  const notdef = Uint8Array.from([CS.endchar]);
  const glyphA = Uint8Array.from([
    ...csNum(CFF_FIXTURE.widths[1]!),
    ...csNum(100),
    ...csNum(50),
    CS.hstem, // width arrives on a STEM op
    ...csNum(100),
    ...csNum(0),
    CS.rmoveto,
    ...csNum(600),
    ...csNum(0),
    CS.rlineto,
    ...csNum(-100),
    ...csNum(400),
    ...csNum(-300),
    ...csNum(400),
    ...csNum(-200),
    ...csNum(-800),
    CS.rrcurveto,
    CS.endchar,
  ]);
  const glyphB = Uint8Array.from([
    ...csNum(CFF_FIXTURE.widths[2]!),
    ...csNum(100),
    ...csNum(50),
    CS.hstemhm,
    CS.hintmask,
    0x00, //                       one stem declared => exactly one mask byte to skip
    ...csNum(0),
    ...csNum(0),
    CS.rmoveto,
    ...csNum(200),
    ...csNum(0),
    CS.rlineto,
    ...csNum(SUBR_ZERO),
    CS.callsubr, //        the top side, from a LOCAL subr
    ...csNum(SUBR_ZERO),
    CS.callgsubr, //       the left side, from a GLOBAL subr
    CS.endchar,
  ]);
  // Glyphs 3, 4 and 5 draw nothing in the CFF variant: this table exists to exercise the CHARSTRING
  // interpreter, and their shapes are already covered by `glyf`. What they must do is EXIST, so the
  // CharStrings INDEX has one entry per glyph and `numGlyphs` agrees with `maxp`.
  const glyphC = Uint8Array.from([CS.endchar]);
  const glyphD = Uint8Array.from([CS.endchar]);
  const glyphE = Uint8Array.from([CS.endchar]);

  const localSubr = Uint8Array.from([...csNum(0), ...csNum(200), CS.rlineto, CS.ret]);
  const globalSubr = Uint8Array.from([...csNum(-200), ...csNum(0), CS.rlineto, CS.ret]);

  const header = Uint8Array.from([1, 0, 4, 1]); // major 1, minor 0, hdrSize 4, offSize 1
  const nameIndex = cffIndex([
    Uint8Array.from([...FIXTURE.postScriptName].map((c) => c.charCodeAt(0))),
  ]);
  const stringIndex = cffIndex([]);
  const gsubrIndex = cffIndex([globalSubr]);
  const charStrings = cffIndex([notdef, glyphA, glyphB, glyphC, glyphD, glyphE]);

  // The Private DICT's Subrs offset is relative to the Private DICT itself, and its own size is fixed
  // because every offset is written in the five-byte form.
  const privateDict = Uint8Array.from([
    ...dictInt32(0),
    19, //  Subrs, patched below
    ...csNum(0),
    20, //      defaultWidthX
    ...csNum(0),
    21, //      nominalWidthX
  ]);
  privateDict.set(dictInt32(privateDict.length), 0);
  const localSubrIndex = cffIndex([localSubr]);

  const topDictFor = (charStringsAt: number, privateAt: number): Uint8Array =>
    Uint8Array.from([
      ...dictInt32(charStringsAt),
      17,
      ...dictInt32(privateDict.length),
      ...dictInt32(privateAt),
      18,
    ]);
  const topDictSize = topDictFor(0, 0).length;
  const topDictIndexSize = cffIndex([new Uint8Array(topDictSize)]).length;

  const charStringsAt =
    header.length + nameIndex.length + topDictIndexSize + stringIndex.length + gsubrIndex.length;
  const privateAt = charStringsAt + charStrings.length;
  return concat(
    header,
    nameIndex,
    cffIndex([topDictFor(charStringsAt, privateAt)]),
    stringIndex,
    gsubrIndex,
    charStrings,
    privateDict,
    localSubrIndex,
  );
}

// ── assembly ──────────────────────────────────────────────────────────────────────────────────────

function checksum(bytes: Uint8Array, offset: number, length: number): number {
  let sum = 0;
  for (let i = offset; i < offset + length; i += 4) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const b3 = bytes[i + 3] ?? 0;
    sum = (sum + (((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3)) >>> 0;
  }
  return sum >>> 0;
}

export interface TestFontOptions {
  /** Which `cmap` subtable formats to emit. Default: both, so the two can be asserted to agree. */
  cmap?: 4 | 12 | "both";
  /**
   * The legacy `kern` table: `true` writes one readable format-0 subtable, `false` writes none, and
   * `"with-unreadable"` adds a second subtable in a format this package refuses BY NAME.
   */
  kern?: boolean | "with-unreadable";
  /**
   * Emit the `GSUB` table (default OFF).
   *
   * Opt-in because this fixture is SHARED and a GSUB changes what every test's font does: its `liga`
   * lookup fuses glyphs 1 and 2, so a kerning test laying out those two characters silently measures
   * one ligature instead of two kerned glyphs. A fixture that quietly changes behaviour for tests that
   * did not ask is worse than no fixture.
   */
  gsub?: boolean;
  /**
   * Override `head`'s units per em WITHOUT changing the outline coordinates. With `outlines: "cff"`
   * that reproduces the real non-conformance in Hiragino, where `head` and the CFF `FontMatrix`
   * disagree about the em — and `head` is the one that is right.
   */
  headUnitsPerEm?: number;
  /** Emit the GPOS `kern` feature. Default true. */
  gpos?: boolean;
  /**
   * Emit a GPOS carrying `mark`/`mkmk` attachment INSTEAD of the kerning one (default OFF).
   *
   * Opt-in and exclusive for the same reason `gsub` is: the fixture is shared, and a face that
   * suddenly attaches marks moves glyphs in every layout test that never asked about attachment.
   */
  marks?: boolean;
  /**
   * Emit a GPOS carrying `curs` (CursivePos, type 3) INSTEAD of the kerning one (default OFF).
   *
   * `"ltr"` and `"rtl"` differ in the ANCHORS, not in a flag: a right-to-left script leaves a glyph
   * at low x and arrives at the next one at high x, the opposite end from a left-to-right one.
   * `"right-to-left-lookup"` is the LTR face with the lookup's RIGHT_TO_LEFT flag SET, which decides
   * WHICH glyph of a joined pair moves vertically and is a different question from the run's
   * direction — a font may set it in text that runs left to right.
   *
   * Opt-in and exclusive for the reason `marks` is, and one more: cursive attachment changes
   * ADVANCES, so a face carrying it silently changes the width of every layout test.
   */
  cursive?: CursiveKind;
  /**
   * Emit a GSUB carrying ONE contextual lookup shape and the SingleSubst it nests (default none).
   *
   * Exclusive with `gsub`: a contextual case is defined by the text it does NOT fire on, and a font
   * carrying both would need trigger sequences chosen to dodge the ligature rather than chosen to
   * exercise the format.
   */
  contextual?: ContextualFormat;
  /**
   * Emit a GSUB carrying ONE `liga` LigatureSubst lookup with a chosen LOOKUP FLAG, plus (for every
   * kind but `"ignore-marks-no-gdef"`) the GDEF that flag is resolved against. Default none.
   *
   * Exclusive with `gsub` and `contextual` for the reason those two are exclusive with each other:
   * the whole point of these faces is that they differ in ONE field, so a second GSUB would make the
   * comparison between them meaningless.
   */
  filtering?: FilteringKind;
  /** Wrap the result as a two-face `ttcf` collection sharing one pool of tables. Default false. */
  collection?: boolean;
  /**
   * Which outline table to emit. `glyf` produces a `0x00010000` TrueType font; `cff` produces an
   * `OTTO` font carrying the SAME face with Type 2 charstrings instead. Default `glyf`.
   */
  outlines?: "glyf" | "cff";
}

/** Assemble the fixture into a real sfnt: sorted table directory, real checksums, real head fixup. */
export function buildTestFont(options: TestFontOptions = {}): Uint8Array {
  const cff = options.outlines === "cff";
  const tables: Array<{ tag: string; bytes: Uint8Array }> = [
    { tag: "OS/2", bytes: os2() },
    { tag: "cmap", bytes: cmapTable(options.cmap ?? "both") },
    { tag: "head", bytes: head(options.headUnitsPerEm ?? FIXTURE.unitsPerEm) },
    { tag: "hhea", bytes: hhea() },
    { tag: "hmtx", bytes: hmtx() },
    { tag: "maxp", bytes: maxp() },
    { tag: "name", bytes: nameTable() },
    { tag: "post", bytes: post() },
  ];
  if (cff) tables.push({ tag: "CFF ", bytes: cffTable() });
  else tables.push({ tag: "glyf", bytes: GLYF }, { tag: "loca", bytes: locaLong() });
  if ([options.gsub, options.contextual, options.filtering].filter(Boolean).length > 1)
    throw new Error(
      "fixture bug: `gsub`, `contextual` and `filtering` are exclusive — see TestFontOptions",
    );
  if (options.marks && options.cursive)
    throw new Error("fixture bug: `marks` and `cursive` are exclusive — see TestFontOptions");
  if (options.gsub) tables.push({ tag: "GSUB", bytes: gsubTable() });
  else if (options.contextual)
    tables.push({ tag: "GSUB", bytes: gsubContextualTable(options.contextual) });
  else if (options.filtering) {
    tables.push({ tag: "GSUB", bytes: gsubFilteringTable(options.filtering) });
    // The one kind that deliberately omits GDEF: a lookup may declare IgnoreMarks over a face that
    // classifies nothing, and then the filtering is INERT rather than wrong.
    if (options.filtering !== "ignore-marks-no-gdef")
      tables.push({ tag: "GDEF", bytes: gdefTable() });
  }
  if (options.marks) tables.push({ tag: "GPOS", bytes: gposMarksTable() });
  else if (options.cursive) {
    tables.push({ tag: "GPOS", bytes: gposCursiveTable(options.cursive) });
    // A lookup flag with nothing to resolve it against filters NOTHING, so the IgnoreMarks cursive
    // face needs the same GDEF the GSUB filtering faces use — glyphs 4 and 5 are marks there.
    if (options.cursive === "ltr-ignore-marks") tables.push({ tag: "GDEF", bytes: gdefTable() });
  }
  else if (options.gpos !== false) tables.push({ tag: "GPOS", bytes: gposTable() });
  if (options.kern !== false)
    tables.push({ tag: "kern", bytes: kernTable(options.kern === "with-unreadable") });
  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const collection = options.collection === true;
  const ttcHeader = collection ? 12 + 4 * 2 : 0;
  const directoryAt = ttcHeader;
  const directoryLength = 12 + tables.length * 16;
  // Every table starts on a four-byte boundary; a checksum is defined over whole uint32s.
  let at = directoryAt + directoryLength;
  const placed = tables.map((t) => {
    const offset = at;
    at += t.bytes.length + ((4 - (t.bytes.length % 4)) % 4);
    return { ...t, offset };
  });

  const file = new Uint8Array(at);
  if (collection) {
    const w = new Writer();
    w.tag("ttcf").u16(1).u16(0).u32(2).u32(directoryAt).u32(directoryAt);
    file.set(w.done(), 0);
  }

  const dir = new Writer();
  const entrySelector = Math.floor(Math.log2(tables.length));
  const searchRange = 16 * 2 ** entrySelector;
  dir.u32(cff ? 0x4f54544f : 0x00010000); // 'OTTO' for CFF outlines, 1.0 for TrueType
  dir
    .u16(tables.length)
    .u16(searchRange)
    .u16(entrySelector)
    .u16(tables.length * 16 - searchRange);
  for (const t of placed) {
    dir.tag(t.tag).u32(0).u32(t.offset).u32(t.bytes.length);
  }
  file.set(dir.done(), directoryAt);
  for (const t of placed) file.set(t.bytes, t.offset);

  // Now that the bytes are in place, write each table's real checksum back into the directory.
  const view = new DataView(file.buffer);
  placed.forEach((t, i) => {
    const recordAt = directoryAt + 12 + i * 16 + 4;
    view.setUint32(recordAt, checksum(file, t.offset, t.bytes.length), false);
  });

  // And the whole-file adjustment, which is defined as 0xB1B0AFBA minus the sum of everything with
  // this field itself read as zero.
  const headTable = placed.find((t) => t.tag === "head")!;
  view.setUint32(headTable.offset + 8, 0, false);
  const whole = checksum(file, 0, file.length);
  view.setUint32(headTable.offset + 8, (0xb1b0afba - whole) >>> 0, false);
  return file;
}

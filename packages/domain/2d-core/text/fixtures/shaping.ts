/**
 * THE SHAPING FIXTURE CORPUS — the evidence `ShaperIdentity.capabilities` is not allowed to be
 * claimed without.
 *
 * A capability record is a claim, and a claim a shaper makes about itself is worth exactly nothing.
 * This file is what makes each entry checkable: one case per capability, over text a shaper either
 * gets right or gets visibly wrong, asserted as a PROPERTY of the layout plan rather than as a
 * golden glyph array — a golden array from one font's glyph ids would only ever prove that this font
 * still has those ids.
 *
 * ## Why the cases are the cases
 *
 * They are the minimum set in which "we shape OpenType" is falsifiable. Arabic proves contextual form
 * selection and the mandatory lam-alef; Devanagari proves reordering and conjunct formation, which
 * nothing else in the corpus needs and no amount of Latin will ever exercise; combining marks prove
 * attachment lands on the LETTERFORM and not on the pen; `fi` proves a discretionary ligature; and a
 * real kerning pair proves positioning, which is a different claim from substitution and is reported
 * separately for exactly that reason.
 *
 * ## Fonts
 *
 * A case runs against one of two kinds of face, and which kind it gets is not a detail:
 *
 * A **BUILT** face is assembled byte by byte from the OpenType spec by `buildTestFont.ts`. It is on
 * every machine because it is compiled, not installed, so a case pointed at one can NEVER skip. Where
 * a property can be stated in a synthetic face it is stated in a built one, and the assertion is then
 * the EXACT number the font declares rather than a range that any face would satisfy.
 *
 * A **SYSTEM** face is whatever the host happens to have. There is no font in this repository that can
 * shape Arabic or Devanagari, and there will not be one: a licensed face is not a test fixture. So
 * those cases name CANDIDATE PATHS and the runner skips — loudly, naming what it looked for — when
 * none is present. A skip is a real result here: it says the claim is UNPROVEN on this machine, which
 * is a different and more useful sentence than a green tick over a test that measured nothing.
 *
 * Both tiers are needed and neither replaces the other. The built font proves the READER and the
 * PLACEMENT ARITHMETIC are right about the byte format, on every host, with no dependence on what is
 * installed; only a real face proves the shaper is right about a real script. What is NOT acceptable
 * is the third thing this file used to be — a property that exists only in the system tier, so that
 * the suite's colour is a fact about the host. `latin/combining-mark` was red on the Linux CI runner
 * and green on every macOS box for a day because of exactly that, and the mark cases now hold their
 * ground on a built face first.
 */

import type { ShapingCapabilities, TextDirection, TextLayoutPlan } from "../types.js";
import type { PositionedGlyph } from "../types.js";
import {
  buildTestFont,
  FIXTURE,
  GDEF_FIXTURE,
  type ContextualFormat,
  type CursiveKind,
  type FilteringKind,
} from "./buildTestFont.js";

/** A face that can carry a case, named by what it must contain and where it might be found. */
export type FaceCandidate = SystemFace | BuiltFace;

/** A face the HOST has to supply. It may be absent, and then the case is unproven here. */
export interface SystemFace {
  kind: "system";
  /** Absolute paths, tried in order. macOS first, then the usual Linux package locations. */
  paths: string[];
  /** What the face must have for the case to mean anything, for the skip message. */
  needs: string;
}

/**
 * A face this repository BUILDS, so the case runs on every machine and can never skip for want of a
 * font. No font file is committed — `buildTestFont.ts` writes the bytes from the spec's table layouts,
 * which is also what makes an assertion against it independent of what this package's parser does.
 */
export interface BuiltFace {
  kind: "built";
  build: () => Uint8Array;
  /** What the built face carries, for the report. */
  needs: string;
}

export interface ShapingFixture {
  id: string;
  /** ISO 15924. */
  script: string;
  /** The text, in LOGICAL order. */
  text: string;
  direction: TextDirection | "auto";
  /**
   * The capabilities a shaper must declare before this case is expected to pass.
   *
   * Empty means the case holds for every shaper, including none at all — the kerning case, which is
   * positioning and not shaping.
   */
  requires: Array<keyof ShapingCapabilities>;
  face: FaceCandidate;
  /** What is being proven, in one sentence, for the skip message and for the report. */
  proves: string;
  /**
   * The property, asserted against the plan. `face` is the parsed font behind it, so a case can assert
   * against what the FONT declares rather than against what the engine produced — which is the only
   * way a kerning test proves anything: a test written from the laid-out width would agree with any
   * kern value at all, including none.
   */
  check: (plan: TextLayoutPlan, assert: FixtureAssert, face: ShapedFace) => void;
  /**
   * TEXTS THE RULE MUST NOT FIRE ON, laid out through the same face and asserted the same way.
   *
   * A fixture that only ever states what a mechanism DOES cannot fail for a mechanism that does it
   * everywhere: a contextual rule read as an unconditional substitution passes every positive case
   * in this corpus. The control is the other half of the claim and it lives beside the claim, so it
   * is run on every host rather than demonstrated once by hand and then forgotten.
   */
  controls?: ShapingControl[];
}

export interface ShapingControl {
  /** Why this text must NOT produce the case's result. */
  proves: string;
  text: string;
  /** Defaults to the fixture's own direction. */
  direction?: TextDirection | "auto";
  check: (plan: TextLayoutPlan, assert: FixtureAssert, face: ShapedFace) => void;
}

/** What a case may ask the font itself. */
export interface ShapedFace {
  unitsPerEm: number;
  glyphFor(codepoint: number): number | undefined;
  advanceOf(glyphId: number): number;
  kernBetween(leftGlyph: number, rightGlyph: number): number;
}

/** The slice of `node:assert` a case needs — passed in so this file has no test-runner dependency. */
export interface FixtureAssert {
  ok(value: unknown, message?: string): void;
  equal(actual: unknown, expected: unknown, message?: string): void;
  notEqual(actual: unknown, expected: unknown, message?: string): void;
  deepEqual(actual: unknown, expected: unknown, message?: string): void;
}

/** Every glyph of the plan, in the order it is drawn. */
export function drawnGlyphs(plan: TextLayoutPlan): PositionedGlyph[] {
  return plan.lines.flatMap((l) => l.runs.flatMap((r) => r.glyphs));
}

/** The glyphs whose cluster starts at a given UTF-16 index in the plan's plain text. */
export function glyphsOfCluster(plan: TextLayoutPlan, cluster: number): PositionedGlyph[] {
  return drawnGlyphs(plan).filter((g) => g.cluster === cluster);
}

const ARABIC: FaceCandidate = {
  kind: "system",
  needs: "an Arabic face with GSUB init/medi/fina and a lam-alef in rlig",
  paths: [
    "/System/Library/Fonts/SFArabic.ttf",
    "/System/Library/Fonts/Supplemental/Mishafi.ttf",
    "/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  ],
};

const DEVANAGARI: FaceCandidate = {
  kind: "system",
  needs:
    "a Devanagari face with the Indic GSUB features (pres/blwf/half/rphf and the type 6 lookups)",
  paths: [
    "/System/Library/Fonts/Supplemental/Devanagari Sangam MN.ttc",
    "/System/Library/Fonts/Supplemental/DevanagariMT.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf",
    "/usr/share/fonts/truetype/lohit-devanagari/Lohit-Devanagari.ttf",
  ],
};

const LATIN_LIGA: FaceCandidate = {
  kind: "system",
  needs:
    "a Latin face whose GSUB liga really contains f+i (many do not — macOS Times New Roman keeps its f-ligatures in AAT morx, not GSUB)",
  paths: [
    "/System/Library/Fonts/Supplemental/STIXGeneral.otf",
    "/usr/share/fonts/opentype/stix/STIXGeneral.otf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
  ],
};

const LATIN_MARKS: FaceCandidate = {
  kind: "system",
  needs: "a Latin face with GPOS mark anchors for a combining acute",
  paths: [
    "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
    "/System/Library/Fonts/Supplemental/STIXGeneral.otf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
  ],
};

const LATIN_KERN: FaceCandidate = {
  kind: "system",
  needs: "a Latin face with a real A/V kerning pair",
  paths: [
    "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
  ],
};

const NASTALIQ: FaceCandidate = {
  kind: "system",
  needs: "a Nastaliq face with GPOS CursivePos (type 3) — no macOS system font ships one",
  paths: [
    "/usr/share/fonts/truetype/noto/NotoNastaliqUrdu-Regular.ttf",
    "/System/Library/Fonts/Supplemental/NotoNastaliqUrdu-Regular.ttf",
  ],
};

/**
 * The face the mark cases stand on, and the reason they cannot skip.
 *
 * `marks: true` emits a GPOS carrying `mark` (MarkToBase, type 4) and `mkmk` (MarkToMark, type 6) over
 * three mark classes, two of the marks having a ZERO advance — see `buildTestFont.ts`'s `gposMarks`.
 */
const BUILT_MARKS: FaceCandidate = {
  kind: "built",
  needs: "the hand-written GPOS MarkToBase of buildTestFont.ts, three mark classes over one base",
  build: () => buildTestFont({ marks: true }),
};

/** The GSUB face: `medi`/`fina` positional forms and one LigatureSubst, written from the spec. */
const BUILT_GSUB: FaceCandidate = {
  kind: "built",
  needs: "the hand-written GSUB of buildTestFont.ts — SingleSubst formats 1 and 2, LigatureSubst",
  build: () => buildTestFont({ gsub: true }),
};

/**
 * The kerning face: the DEFAULT build, which carries a legacy `kern` format 0 pair AND a GPOS `kern`
 * feature with a PairPos format 1 and a PairPos format 2 lookup — three different readers, three
 * different pairs, so one case per reader can name the exact value the fixture wrote.
 */
const BUILT_KERN: FaceCandidate = {
  kind: "built",
  needs: "the hand-written legacy kern and GPOS PairPos formats 1 and 2 of buildTestFont.ts",
  build: () => buildTestFont(),
};

/** One contextual GSUB shape per face — the six formats of types 5 and 6. */
const BUILT_CONTEXT = (kind: ContextualFormat): FaceCandidate => ({
  kind: "built",
  needs: `the hand-written GSUB lookup type ${kind} of buildTestFont.ts, whose nested SingleSubst no feature names`,
  build: () => buildTestFont({ contextual: kind }),
});

/**
 * The cursive faces. `kern: false` because a legacy kern pair on the same glyphs would be added to
 * the pen the join just rewrote, and the case is about the join.
 */
const BUILT_CURSIVE = (kind: CursiveKind): FaceCandidate => ({
  kind: "built",
  needs: `the hand-written GPOS CursivePos (type 3) of buildTestFont.ts, ${kind}`,
  build: () => buildTestFont({ cursive: kind, kern: false }),
});

/**
 * The LOOKUP FLAG faces. Six fonts identical but for ONE uint16, which is what makes them a
 * controlled experiment: every one carries the same `liga` LigatureSubst (glyph 1 + glyph 2 -> glyph
 * 3) and the same GDEF, so a difference in outcome can only be the flag.
 *
 * `gpos: false, kern: false` because a kern pair over the same glyphs would move the pen the fixture
 * measures, and the case is about which glyphs the lookup SEES.
 */
const BUILT_FILTERING = (kind: FilteringKind): FaceCandidate => ({
  kind: "built",
  needs: `buildTestFont.ts's one-lookup GSUB with lookupFlag ${kind}, and the GDEF it resolves against`,
  build: () => buildTestFont({ filtering: kind, gpos: false, kern: false }),
});

/** The Devanagari pair — one consonant and one PRE-BASE matra, both with a real advance. */
const BUILT_INDIC: FaceCandidate = {
  kind: "built",
  needs: "buildTestFont.ts's cmap entries for U+0915 (ka) and U+093F (the i-matra)",
  build: () => buildTestFont({ kern: false }),
};

const CORPUS: ShapingFixture[] = [
  {
    id: "arabic/joining-forms",
    script: "Arab",
    // Three behs: the first is INITIAL, the second MEDIAL, the third FINAL. One letter, three shapes,
    // none of them the isolated shape `cmap` returns — which is why this is font-independent.
    text: "ببب",
    direction: "rtl",
    requires: ["contextualForms"],
    face: ARABIC,
    proves: "GSUB init/medi/fina select a different GLYPH per position, so Arabic joins into words",
    check(plan, assert) {
      const g = drawnGlyphs(plan);
      assert.equal(g.length, 3, "three letters, three glyphs");
      const ids = new Set(g.map((x) => x.glyphId));
      assert.equal(
        ids.size,
        3,
        `initial, medial and final must be three DIFFERENT glyphs, got ${[...ids]}`,
      );
      assert.ok(!g.some((x) => x.glyphId < 0), "no .notdef");
    },
  },
  {
    id: "arabic/lam-alef",
    script: "Arab",
    // MANDATORY, not decorative: writing lam and alef separately is a spelling error in Arabic.
    text: "لا",
    direction: "rtl",
    requires: ["contextualForms", "ligatures"],
    face: ARABIC,
    proves: "the mandatory lam-alef ligature fuses two characters into one glyph",
    check(plan, assert) {
      const g = drawnGlyphs(plan);
      assert.equal(g.length, 1, `lam+alef must be ONE glyph, got ${g.length}`);
      assert.equal(g[0]!.cluster, 0, "the ligature keeps its cluster's first index");
    },
  },
  {
    id: "built/mark-ltr",
    script: "Latn",
    // 'C' is base glyph 3 (advance 800) and 'D' is mark glyph 4 (advance 0), per the fixture's cmap.
    // The LTR case: the mark's pen sits one full base advance to the right of the base's origin, and
    // the anchor offset has to cancel that. Getting it wrong puts the diacritic over the NEXT letter.
    text: "CD",
    direction: "ltr",
    requires: ["markAttachment"],
    face: BUILT_MARKS,
    proves: "an LTR mark lands on the exact anchor the font declares, base advance subtracted",
    check: builtMarkCheck(FIXTURE.gposMarks.lifted, "ltr"),
  },
  {
    id: "built/mark-rtl",
    script: "Arab",
    // The SAME base and mark glyphs, reached through U+064A/U+064B so bidi resolves the run RTL. The
    // mark is drawn just BEFORE its base, so there is no intervening advance to subtract and the
    // mark's own zero advance is ADDED instead: the same anchors must yield a different `markDx`.
    // That asymmetry is what hid a real bug once and made an assertion useless a second time —
    // notes/findings/2026-08-30-an-assertion-that-cannot-fail-in-one-direction.md.
    text: "يً",
    direction: "rtl",
    requires: ["markAttachment"],
    face: BUILT_MARKS,
    proves: "the intervening-advance correction flips sign with the run's direction, to the unit",
    check: builtMarkCheck(FIXTURE.gposMarks.lifted, "rtl"),
  },
  {
    id: "built/mark-zero-dy",
    script: "Latn",
    // 'C' + 'E' — base glyph 3 and mark glyph 5, whose anchor pair has dy EXACTLY 0 because the mark's
    // own outline already sits at cap height. A legitimately attached mark that never leaves the
    // baseline, which is what makes `markDy !== 0` an unsound test for attachment and `attached` the
    // sound one. Two assertions that got this backwards were removed in f022c7ec1; this case is what
    // stops them coming back, on every host rather than only where a face like it is installed.
    text: "CE",
    direction: "ltr",
    requires: ["markAttachment"],
    face: BUILT_MARKS,
    proves:
      "a zero-dy anchor pair still ATTACHES — the shaper's own answer, not an inference from dy",
    check: builtMarkCheck(FIXTURE.gposMarks.flat, "ltr"),
  },
  {
    id: "built/joining-forms",
    script: "Arab",
    // Three fehs — DUAL-JOINING, so the three are initial, medial and final. The same property
    // `arabic/joining-forms` states about a real face, on one this repository builds, so it holds on
    // a machine with no Arabic font installed.
    text: "\u0641\u0641\u0641",
    direction: "rtl",
    requires: ["contextualForms"],
    face: BUILT_GSUB,
    proves:
      "GSUB medi/fina select a DIFFERENT glyph per position, to the exact id the font declares",
    check(plan, assert) {
      const all = drawnGlyphs(plan);
      assert.equal(all.length, 3, "three letters, three glyphs");
      const isolated = FIXTURE.cmap[0x641]!;
      // The font declares `medi` (an explicit list) and `fina` (a signed DELTA) and NO `init`. An
      // absent `init` lookup means the initial form IS the cmap glyph, so asserting a change there
      // would be asserting against a font nobody wrote.
      assert.equal(
        glyphsOfCluster(plan, 0)[0]!.glyphId,
        isolated,
        "initial: the face declares no init",
      );
      assert.equal(
        glyphsOfCluster(plan, 1)[0]!.glyphId,
        FIXTURE.gsub.mediTo,
        "medial: medi's explicit target",
      );
      assert.equal(
        glyphsOfCluster(plan, 2)[0]!.glyphId,
        (isolated + FIXTURE.gsub.finaDelta) & 0xffff,
        "final: the fina DELTA, applied to the glyph id",
      );
      assert.equal(new Set(all.map((g) => g.glyphId)).size, 3, "three positions, three glyphs");
    },
    controls: [
      {
        proves: "one letter alone is ISOLATED, so no positional lookup may fire",
        text: "\u0641",
        check(plan, assert) {
          const g = drawnGlyphs(plan);
          assert.equal(g.length, 1);
          assert.equal(
            g[0]!.glyphId,
            FIXTURE.cmap[0x641],
            "an isolated letter keeps its cmap glyph — a shaper that applies medi/fina unconditionally fails here",
          );
        },
      },
    ],
  },
  {
    id: "built/liga",
    script: "Latn",
    // Glyph 1 + glyph 2 -> glyph 3, the `fi` shape, on the face that WRITES those numbers.
    text: "AB",
    direction: "ltr",
    requires: ["ligatures"],
    face: BUILT_GSUB,
    proves:
      "a LigatureSubst fuses to the glyph the font names, at the ligature glyph's own advance",
    check(plan, assert, face) {
      const g = drawnGlyphs(plan);
      assert.equal(g.length, 1, `A+B must be ONE glyph, got ${g.length}`);
      assert.equal(g[0]!.glyphId, FIXTURE.gsub.ligature.glyph);
      assert.equal(g[0]!.cluster, 0, "the ligature keeps its cluster's first index");
      const scale = 100 / face.unitsPerEm;
      const ligature = face.advanceOf(FIXTURE.gsub.ligature.glyph) * scale;
      const components = (face.advanceOf(1) + face.advanceOf(2)) * scale;
      assert.notEqual(ligature, components, "the two must differ or the width proves nothing");
      assert.ok(
        Math.abs(plan.width - ligature) < 1e-9,
        `the LIGATURE glyph's advance, not the sum of its components': ${plan.width} != ${ligature}`,
      );
      const run = plan.lines[0]!.runs[0]!;
      assert.equal(run.start, 0);
      assert.equal(
        run.end,
        2,
        "the run still spans both characters, so a caret can sit between them",
      );
    },
    controls: [
      {
        proves: "a ligature may not form across a character the face cannot map",
        // 'Z' is outside this font's cmap, so it contributes no glyph — leaving glyphs 1 and 2
        // ADJACENT IN THE GLYPH ARRAY while the text they came from is not adjacent at all.
        text: "AZB",
        check(plan, assert) {
          const g = drawnGlyphs(plan);
          // The Z keeps its CELL — that is what makes a caret between A and Z representable — and
          // draws as .notdef, which is the box that says a character is missing. What must not
          // happen is A and B fusing across it.
          assert.deepEqual(
            g.map((x) => x.glyphId),
            [FIXTURE.cmap[0x41], -1, FIXTURE.cmap[0x42]],
            "A and B must stay separate across the dropped Z",
          );
          assert.deepEqual(plan.missingCodepoints, [0x5a], "and the Z is REPORTED missing");
        },
      },
    ],
  },
  {
    id: "built/mark-to-mark",
    script: "Latn",
    // Base glyph 3 (advance 800), then the two ZERO-ADVANCE marks: glyph 4 attaches to the base and
    // glyph 5 attaches to glyph 4. Both contribute nothing to the pen, so without the inheritance
    // rule they land in the SAME place and read as one diacritic.
    text: "CDE",
    direction: "ltr",
    requires: ["markAttachment"],
    face: BUILT_MARKS,
    proves:
      "a mark on a mark inherits the offset of the mark below it, so two zero-advance diacritics stack",
    check(plan, assert, face) {
      const M = FIXTURE.gposMarks;
      const g = drawnGlyphs(plan);
      assert.equal(g.length, 3, `a base and two marks, got ${g.length}`);
      const [base, lower, upper] = g as [PositionedGlyph, PositionedGlyph, PositionedGlyph];
      const scale = 100 / face.unitsPerEm;
      assert.equal(lower.advance, 0, "the lower mark advances nothing");
      assert.equal(
        upper.advance,
        0,
        "and so does the upper one — that is what makes the stack hard",
      );
      assert.ok(lower.attached && upper.attached, "both marks must be placed by an anchor pair");

      // The MarkToBase half, restated from the spec: anchors coincide, less the base advance the
      // pen crossed between them.
      const lowerDx =
        (M.lifted.baseAnchor.x - M.lifted.markAnchor.x - face.advanceOf(base.glyphId)) * scale;
      const lowerDy = -(M.lifted.baseAnchor.y - M.lifted.markAnchor.y) * scale;
      near(assert, lower.markDx, lowerDx, "the lower mark's markDx");
      near(assert, lower.markDy, lowerDy, "the lower mark's markDy");

      // The MarkToMark half. The upper mark's own offset is `mark2Anchor - markAnchor` PLUS the
      // offset the lower mark already carries; the lower mark advances nothing, so there is no
      // intervening advance to correct for and the whole difference is the inheritance.
      const own = {
        x: M.ontoLifted.mark2Anchor.x - M.ontoLifted.markAnchor.x,
        y: M.ontoLifted.mark2Anchor.y - M.ontoLifted.markAnchor.y,
      };
      near(assert, upper.markDx, lowerDx + own.x * scale, "the upper mark's markDx, inherited");
      near(assert, upper.markDy, lowerDy - own.y * scale, "the upper mark's markDy, inherited");
      // The control, stated rather than demonstrated: WITHOUT inheritance the upper mark would sit
      // at its own offset alone, which is a different number.
      assert.notEqual(
        upper.markDx,
        own.x * scale,
        "the upper mark must NOT be at its own anchor offset alone — that is the un-inherited answer",
      );
      // The spec's statement itself: the upper mark's anchor lands ON the lower mark's mark2 anchor.
      near(
        assert,
        upper.x + M.ontoLifted.markAnchor.x * scale,
        lower.x + M.ontoLifted.mark2Anchor.x * scale,
        "the mkmk anchors must coincide",
      );
      // ATTACHMENT MOVES INK, NEVER THE PEN — twice over, with two marks stacked.
      near(
        assert,
        plan.width,
        face.advanceOf(base.glyphId) * scale,
        "a stack of marks adds no width",
      );
    },
  },
  {
    id: "arabic/harakat",
    script: "Arab",
    // beh + fatha. Before mark attachment this sat at the pen, which for a zero-advance mark is the
    // base's ORIGIN — the bottom-left corner of the letter it belongs above.
    text: "بَ",
    direction: "rtl",
    requires: ["markAttachment"],
    face: ARABIC,
    proves: "a harakat is attached to its letter's anchor rather than left at the pen",
    check: checkMarkOverBase,
  },
  {
    id: "latin/combining-mark",
    script: "Latn",
    // e + COMBINING ACUTE. The LTR case, and the one that hid a missing intervening-advance correction
    // for as long as only Arabic was looked at: RTL reverses a zero-advance mark onto its base and
    // there is nothing in between to subtract, so the bug was invisible there and one letter wide here.
    text: "é",
    direction: "ltr",
    requires: ["markAttachment"],
    face: LATIN_MARKS,
    proves: "an LTR combining mark lands over its OWN base, not over the next letter",
    check: checkMarkOverBase,
  },
  {
    id: "latin/liga-fi",
    script: "Latn",
    text: "fi",
    direction: "ltr",
    requires: ["ligatures"],
    face: LATIN_LIGA,
    proves: "a standard discretionary ligature fuses",
    check(plan, assert) {
      const g = drawnGlyphs(plan);
      assert.equal(
        g.length,
        1,
        `f+i must be ONE glyph in a face whose liga has it, got ${g.length}`,
      );
    },
  },
  {
    id: "devanagari/pre-base-matra",
    script: "Deva",
    // ha + i-matra. U+093F is STORED after its consonant and DRAWN before it. No substitution,
    // positioning or fallback can produce this: only reordering can, which is why it is the one case
    // that cannot be faked.
    text: "हि",
    direction: "ltr",
    requires: ["reordering"],
    face: DEVANAGARI,
    proves: "a pre-base matra is DRAWN before the consonant it is STORED after",
    check(plan, assert) {
      const consonant = glyphsOfCluster(plan, 0);
      const matra = glyphsOfCluster(plan, 1);
      const all = drawnGlyphs(plan);
      // Either the shaper reordered across clusters, or it merged them into one cluster and reordered
      // inside it. Both are correct; what is NOT correct is the matra's ink sitting to the right.
      if (matra.length && consonant.length) {
        assert.ok(
          matra[0]!.x < consonant[0]!.x,
          `the i-matra must be drawn LEFT of its consonant: matra x=${matra[0]!.x}, consonant x=${consonant[0]!.x}`,
        );
        return;
      }
      assert.ok(all.length >= 2, "a merged cluster must still draw both glyphs");
    },
  },
  {
    id: "devanagari/conjunct",
    script: "Deva",
    // ka + virama + ssa = the ksha conjunct. A correct shaper consumes the virama; leaving it as a
    // visible glyph is the classic "Devanagari rendered as a row of letters with dangling halants".
    text: "क्ष",
    direction: "ltr",
    requires: ["contextualSubstitution", "reordering"],
    face: DEVANAGARI,
    proves: "a virama forms a conjunct instead of being drawn as a mark of its own",
    check(plan, assert) {
      const g = drawnGlyphs(plan);
      assert.ok(
        g.length < 3,
        `ka+virama+ssa must produce fewer than three glyphs (the virama is consumed), got ${g.length}`,
      );
    },
  },
  {
    id: "latin/kerning-pair",
    script: "Latn",
    // A/V, the canonical negative pair. `requires` is EMPTY: kerning is POSITIONING, not substitution,
    // and a shaper is not needed for it — which is exactly why the plan reports it separately and why
    // applying a pair adjustment must never be allowed to make `openTypeShaping` true.
    text: "AV",
    direction: "ltr",
    requires: [],
    face: LATIN_KERN,
    proves: "a real kerning pair is applied, by the amount the FONT declares",
    check(plan, assert, face) {
      const g = drawnGlyphs(plan);
      assert.equal(g.length, 2);
      const a = face.glyphFor(0x41)!;
      const v = face.glyphFor(0x56)!;
      const declared = face.kernBetween(a, v);
      assert.notEqual(
        declared,
        0,
        "this face must actually declare an A/V pair for the case to mean anything",
      );
      const scale = 100 / face.unitsPerEm;
      // The expected width comes from the FONT's own numbers — the two advances plus the declared
      // pair value — and never from the engine's answer to the same question.
      const expected = (face.advanceOf(a) + face.advanceOf(v) + declared) * scale;
      assert.ok(
        Math.abs(plan.width - expected) < 1e-6,
        `kerned width ${plan.width} != ${expected} (advances + the font's declared ${declared} units)`,
      );
      assert.ok(declared < 0, "A/V kerns negative; a positive value here means the sign was lost");
    },
  },
  {
    id: "built/kern-legacy",
    script: "Latn",
    text: "AB",
    direction: "ltr",
    requires: [],
    face: BUILT_KERN,
    proves: "the legacy `kern` table format 0 moves the pen by the value the font declares",
    check: builtKernCheck(FIXTURE.kernPair),
  },
  {
    id: "built/kern-pairpos1",
    script: "Latn",
    text: "BC",
    direction: "ltr",
    requires: [],
    face: BUILT_KERN,
    proves:
      "GPOS PairPos format 1 — an explicit pair — moves the pen by the value the font declares",
    check: builtKernCheck(FIXTURE.gposPairPos1),
  },
  {
    id: "built/kern-pairpos2",
    script: "Latn",
    text: "AC",
    direction: "ltr",
    requires: [],
    face: BUILT_KERN,
    proves: "GPOS PairPos format 2 — a CLASS pair — moves the pen by the value the font declares",
    check: builtKernCheck(FIXTURE.gposPairPos2),
    controls: [
      {
        // The three pairs are deliberately different values in three different tables. A reader that
        // answered one table's value for every pair passes each positive case on its own.
        proves: "a pair no table declares is not kerned",
        text: "CB",
        check(plan, assert, face) {
          const g = drawnGlyphs(plan);
          assert.equal(
            face.kernBetween(g[0]!.glyphId, g[1]!.glyphId),
            0,
            "C/B is in no kern table",
          );
          const scale = 100 / face.unitsPerEm;
          const plain = (face.advanceOf(g[0]!.glyphId) + face.advanceOf(g[1]!.glyphId)) * scale;
          assert.ok(Math.abs(plan.width - plain) < 1e-9, `${plan.width} != ${plain}`);
        },
      },
    ],
  },
  {
    id: "built/cursive-ltr",
    script: "Latn",
    text: "ABC",
    direction: "ltr",
    requires: ["cursiveAttachment"],
    face: BUILT_CURSIVE("ltr"),
    proves:
      "one glyph's EXIT anchor lands on the next glyph's ENTRY anchor, and the joined pen pays for it",
    check: builtCursiveCheck(FIXTURE.cursive.ltr, "ltr", false),
  },
  {
    id: "built/cursive-rtl",
    script: "Arab",
    // The same three glyphs reached through U+0641..U+0643, so bidi resolves the run RTL. The
    // anchors are the RTL face's — a right-to-left script leaves a glyph at LOW x — because the
    // main-direction branch is not a mirror of the other one: reusing the LTR anchors here makes the
    // run's total advance come out NEGATIVE, which is how the branch was checked.
    text: "\u0641\u0642\u0643",
    direction: "rtl",
    requires: ["cursiveAttachment"],
    face: BUILT_CURSIVE("rtl"),
    proves:
      "the horizontal half of a cursive join is paid by the OTHER side of the pair in an RTL run",
    check: builtCursiveCheck(FIXTURE.cursive.rtl, "rtl", false),
  },
  {
    id: "built/cursive-right-to-left-lookup",
    script: "Latn",
    // The LTR face and an LTR run, with the lookup's RIGHT_TO_LEFT flag SET. Same anchors, same
    // advances, and the OTHER glyph of each pair is the one that moves — so every y differs from
    // `built/cursive-ltr` while every anchor still coincides. A reader that took the flag from the
    // run's direction gets the flag-clear answer here and passes the coincidence check anyway.
    text: "ABC",
    direction: "ltr",
    requires: ["cursiveAttachment"],
    face: BUILT_CURSIVE("right-to-left-lookup"),
    proves:
      "the RIGHT_TO_LEFT lookup flag decides WHICH glyph of a joined pair moves, not the run's direction",
    check: builtCursiveCheck(FIXTURE.cursive.ltr, "ltr", true),
  },
  {
    id: "built/deva-pre-base-matra",
    script: "Deva",
    // ka + the i-matra, on a face this repository BUILDS: both glyphs have a real advance, so the
    // case can assert a POSITION and not only an order. Nothing here reorders yet, so it is skipped
    // — but the assertion is written, the font exists, and the day a reordering pass lands this is
    // the case that has to go green rather than a case someone has to think of.
    text: "\u0915\u093f",
    direction: "ltr",
    requires: ["reordering"],
    face: BUILT_INDIC,
    proves:
      "a pre-base matra is DRAWN before the consonant it is STORED after, at the matra's own advance",
    check(plan, assert, face) {
      const g = drawnGlyphs(plan);
      assert.equal(g.length, 2, "one consonant and one matra");
      const consonant = face.glyphFor(FIXTURE.indic.consonant)!;
      const matra = face.glyphFor(FIXTURE.indic.preBaseMatra)!;
      assert.notEqual(consonant, matra, "two different glyphs, or the order proves nothing");
      assert.equal(g[0]!.glyphId, matra, "the matra is DRAWN FIRST, though it is STORED second");
      assert.equal(g[1]!.glyphId, consonant);
      assert.equal(g[0]!.cluster, 0, "the syllable is ONE cluster and keeps its first index");
      assert.equal(g[1]!.cluster, 0);
      const scale = 100 / face.unitsPerEm;
      near(assert, g[0]!.x, 0, "the matra starts the line");
      near(
        assert,
        g[1]!.x,
        face.advanceOf(matra) * scale,
        "the consonant follows it by the matra's advance",
      );
    },
  },
  {
    id: "arabic/cursive-attachment",
    script: "Arab",
    // Nastaliq's glyphs sit on a sloping joining path: GPOS CursivePos (type 3) chains each glyph's
    // exit anchor to the next glyph's entry anchor, and without it the whole word lies flat.
    text: "ببب",
    direction: "rtl",
    requires: ["cursiveAttachment"],
    face: NASTALIQ,
    proves: "GPOS cursive attachment puts a connected script's glyphs on its joining path",
    check(plan, assert) {
      const g = drawnGlyphs(plan);
      const ys = new Set(g.map((x) => Math.round(x.y * 100)));
      assert.ok(ys.size > 1, "a cursively attached run does not sit on one flat baseline");
    },
  },
];

/** Equality to within the last bit, with the numbers in the message rather than in a debugger. */
function near(assert: FixtureAssert, actual: number, expected: number, what: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} != ${expected}`);
}

/**
 * A kerning pair, asserted against the value the FONT declares and against the position the pen
 * actually took.
 *
 * The width alone is not enough: a reader that kerned the wrong pair by the right amount, or the
 * right pair from the wrong table, produces the same total. `g[1].x` is where the pen went, and it
 * is the statement a kern actually makes.
 */
function builtKernCheck(pair: {
  readonly left: number;
  readonly right: number;
  readonly value: number;
}): (plan: TextLayoutPlan, assert: FixtureAssert, face: ShapedFace) => void {
  return (plan, assert, face) => {
    const g = drawnGlyphs(plan);
    assert.equal(g.length, 2, `expected two glyphs, got ${g.length}`);
    assert.equal(g[0]!.glyphId, pair.left, "the fixture's text must reach the pair's LEFT glyph");
    assert.equal(g[1]!.glyphId, pair.right, "and its RIGHT glyph");
    const declared = face.kernBetween(pair.left, pair.right);
    assert.equal(declared, pair.value, "the reader must recover the value the fixture WROTE");
    assert.notEqual(declared, 0, "a zero pair could not tell a working reader from a missing one");
    const scale = 100 / face.unitsPerEm;
    const expected = (face.advanceOf(pair.left) + face.advanceOf(pair.right) + pair.value) * scale;
    near(assert, plan.width, expected, "the kerned line width");
    near(assert, g[1]!.x, (face.advanceOf(pair.left) + pair.value) * scale, "where the pen went");
  };
}

/**
 * CURSIVE ATTACHMENT, asserted as the spec's own statement rather than as a golden array.
 *
 * The statement is that one glyph's exit anchor and the next glyph's entry anchor COINCIDE, in x and
 * in y, wherever both are declared. That pins every relative position without restating the
 * arithmetic the engine performs, so a reader that got the arithmetic right by a different route
 * still passes and one that got it wrong cannot.
 *
 * Two further assertions cover what coincidence alone cannot see. The vertical CHAIN is asserted
 * from the flag's own rule — which glyph of a pair moves, and that it carries the offset of the one
 * before it — because a run whose joins each returned to the baseline would satisfy coincidence
 * pairwise and still be flat. And the one advance that coincidence leaves free is asserted directly,
 * because it is the number the two run directions disagree about.
 */
interface CursiveFace {
  readonly glyph1: { readonly entry: Anchor2 | null; readonly exit: Anchor2 | null };
  readonly glyph2: { readonly entry: Anchor2 | null; readonly exit: Anchor2 | null };
  readonly glyph3: { readonly entry: Anchor2 | null; readonly exit: Anchor2 | null };
}
interface Anchor2 {
  readonly x: number;
  readonly y: number;
}

function builtCursiveCheck(
  anchors: CursiveFace,
  direction: "ltr" | "rtl",
  rightToLeftLookup: boolean,
): (plan: TextLayoutPlan, assert: FixtureAssert, face: ShapedFace) => void {
  return (plan, assert, face) => {
    const drawn = drawnGlyphs(plan);
    assert.equal(drawn.length, 3, `three letters, got ${drawn.length}`);
    // LOGICAL order, recovered from the clusters, because an RTL run is DRAWN in the other one and a
    // join is defined between logically adjacent glyphs.
    const g = [...drawn].sort((a, b) => a.cluster - b.cluster);
    const scale = 100 / face.unitsPerEm;
    const records = [anchors.glyph1, anchors.glyph2, anchors.glyph3];
    assert.deepEqual(
      g.map((x) => x.glyphId),
      [1, 2, 3],
      "the fixture's text must reach the covered glyphs",
    );

    for (let i = 0; i + 1 < g.length; i++) {
      const exit = records[i]!.exit;
      const entry = records[i + 1]!.entry;
      assert.ok(
        exit && entry,
        `the fixture must declare a join between glyph ${i + 1} and ${i + 2}`,
      );
      near(
        assert,
        g[i]!.x + exit!.x * scale,
        g[i + 1]!.x + entry!.x * scale,
        `join ${i}: exit meets entry in x`,
      );
      // Font space is y UP and a layout is y DOWN, so an anchor's y is SUBTRACTED from a glyph's y.
      near(
        assert,
        g[i]!.y - exit!.y * scale,
        g[i + 1]!.y - entry!.y * scale,
        `join ${i}: exit meets entry in y`,
      );
    }

    // The chain, from the flag's rule. Clear: the SECOND glyph of each pair moves, by
    // `exit.y - entry.y`, on top of whatever the first already carries. Set: the FIRST moves, by
    // `entry.y - exit.y`, on top of the second's — so the chain resolves from the far end.
    const expectedDy = [0, 0, 0];
    if (rightToLeftLookup) {
      for (let i = g.length - 2; i >= 0; i--)
        expectedDy[i] = records[i + 1]!.entry!.y - records[i]!.exit!.y + expectedDy[i + 1]!;
    } else {
      for (let i = 1; i < g.length; i++)
        expectedDy[i] = records[i - 1]!.exit!.y - records[i]!.entry!.y + expectedDy[i - 1]!;
    }
    g.forEach((glyph, i) =>
      near(assert, glyph.markDy, -expectedDy[i]! * scale, `glyph ${i + 1} markDy`),
    );
    assert.equal(
      new Set(g.map((x) => Math.round(x.y * 1e6))).size,
      3,
      "a cursively attached run does not sit on one flat baseline",
    );

    // The advance coincidence cannot see, and the one the two directions disagree about: going
    // forward it is the LAST glyph, which pays for its own entry; going backward it is the FIRST,
    // which pays for its own exit.
    const paying = direction === "rtl" ? 0 : g.length - 1;
    const anchor = direction === "rtl" ? records[0]!.exit! : records[g.length - 1]!.entry!;
    near(
      assert,
      g[paying]!.advance,
      (face.advanceOf(g[paying]!.glyphId) - anchor.x) * scale,
      `${direction}: the glyph that pays for its own anchor`,
    );
    assert.ok(
      plan.width < g.reduce((n, x) => n + face.advanceOf(x.glyphId), 0) * scale,
      "a join pulls the letters together, so the joined run is narrower than the unjoined one",
    );
  };
}

/**
 * The six contextual formats, one face each.
 *
 * A type 5 rule matches the input sequence alone; a type 6 rule matches a backtrack and a lookahead
 * around it. Each font's nested SingleSubst is reachable from NO feature, so the substituted glyph is
 * proof the CONTEXT matched rather than proof that a lookup ran.
 */
const CONTEXTUAL_FIXTURES: ShapingFixture[] = (
  [
    ["5.1", "a glyph-keyed SequenceContext (format 1)"],
    ["5.2", "a CLASS-keyed SequenceContext (format 2)"],
    ["5.3", "a coverage-keyed SequenceContext (format 3)"],
    ["6.1", "a glyph-keyed ChainedSequenceContext (format 1)"],
    ["6.2", "a CLASS-keyed ChainedSequenceContext (format 2), with three separate ClassDefs"],
    ["6.3", "a coverage-keyed ChainedSequenceContext (format 3)"],
  ] as const
).map(([kind, what]) => {
  const chained = kind.startsWith("6");
  const C = FIXTURE.contextual;
  const substituted = chained ? C.chained.to : C.plain.to;
  const replaced = chained ? C.chained.from : C.plain.from;
  // "ABC" is glyphs 1, 2, 3 and "ABCD" adds glyph 4 — the lookahead the chained rule needs.
  const text = chained ? "ABCD" : "ABC";
  const fired = chained ? [1, 2, substituted, 4] : [1, 2, substituted];
  const ids = (plan: TextLayoutPlan): number[] => drawnGlyphs(plan).map((g) => g.glyphId);
  const unchanged =
    (expected: number[]) =>
    (plan: TextLayoutPlan, assert: FixtureAssert): void => {
      assert.deepEqual(ids(plan), expected, "the rule must NOT fire here");
    };
  return {
    id: `built/context-${kind}`,
    script: "Latn",
    text,
    direction: "ltr" as const,
    requires: ["contextualSubstitution" as const],
    face: BUILT_CONTEXT(kind),
    proves: `${what} runs its nested lookup, and only where the context matches`,
    check(plan: TextLayoutPlan, assert: FixtureAssert) {
      assert.notEqual(replaced, substituted, "the rule must change something or it proves nothing");
      assert.deepEqual(ids(plan), fired, "the nested lookup ran at the position the rule names");
    },
    controls: [
      // The class-keyed formats — and only they — can have a glyph with the right CLASS outside the
      // subtable's COVERAGE. Both tables constrain the anchoring position, and a reader that
      // consulted only the class passes every positive case in this corpus.
      ...(kind === "5.2"
        ? [
            {
              proves:
                "a glyph of the right INPUT CLASS that the subtable's coverage omits does not anchor a rule",
              // 'D' is glyph 4: the same class as 'A' in this font's ClassDef, and absent from the
              // coverage. The nested lookup is a DELTA and could change what it lands on, so a rule
              // that wrongly fires here is visible rather than a silent no-op.
              text: "DBC",
              check: unchanged([FIXTURE.contextual.decoy.plain, 2, replaced]),
            },
          ]
        : []),
      ...(kind === "6.2"
        ? [
            {
              proves:
                "a glyph of the right INPUT CLASS that the subtable's coverage omits does not anchor a chained rule",
              // Backtrack and lookahead both match; only the coverage rejects it.
              text: "ABAD",
              check: unchanged([1, 2, FIXTURE.contextual.decoy.chained, 4]),
            },
          ]
        : []),
    ].concat(
      chained
        ? [
            {
              // The backtrack array is stored NEAREST FIRST. Swapping the two characters before the
              // input is the same set of glyphs in the other order, so only a reader that walks the
              // array backwards through the text rejects it.
              proves:
                "the backtrack is matched NEAREST FIRST, so the same glyphs in the other order do not match",
              text: "BACD",
              check: unchanged([2, 1, replaced, 4]),
            },
            {
              proves: "a backtrack shorter than the rule requires does not match",
              text: "BCD",
              check: unchanged([2, replaced, 4]),
            },
            {
              proves:
                "a missing lookahead does not match — the rule needs what comes AFTER the input",
              text: "ABC",
              check: unchanged([1, 2, replaced]),
            },
          ]
        : [
            {
              proves: "the input sequence must match IN ORDER",
              text: "ACB",
              check: unchanged([1, replaced, 2]),
            },
            {
              proves: "an input sequence shorter than the rule requires does not match",
              text: "AB",
              check: unchanged([1, 2]),
            },
          ],
    ),
  } satisfies ShapingFixture;
});

/**
 * A mark must be drawn INSIDE the ink span of the base it belongs to.
 *
 * The property, and not a golden number: a diacritic over a letter is over THAT letter. It is what the
 * missing intervening-advance correction violated — the mark landed exactly one base advance to the
 * right, over the following character — and it holds for any face and either direction.
 */
function checkMarkOverBase(plan: TextLayoutPlan, assert: FixtureAssert): void {
  const g = drawnGlyphs(plan);
  assert.equal(g.length, 2, `expected a base and a mark, got ${g.length} glyphs`);
  const mark = g.find((x) => x.advance === 0);
  const base = g.find((x) => x !== mark);
  assert.ok(mark, "the combining mark must have a zero advance — it moves ink, not the pen");
  assert.ok(base, "there must be a base");
  // The shaper's OWN answer, not an inference from the composed offset. Two earlier assertions here
  // inferred attachment from `markDx`/`markDy` and were unsound in both directions — see
  // `PositionedGlyph.attached`, and
  // notes/findings/2026-08-30-an-assertion-that-cannot-fail-in-one-direction.md.
  assert.ok(
    mark!.attached,
    `the mark must be placed by a GPOS anchor pair rather than left at the pen — ` +
      `${describeMark(mark!, base!)}`,
  );
  const left = Math.min(base!.x, base!.x + base!.advance);
  const right = Math.max(base!.x, base!.x + base!.advance);
  assert.ok(
    mark!.x >= left - 1e-6 && mark!.x <= right + 1e-6,
    `the mark is drawn at x=${mark!.x}, outside its base's span [${left}, ${right}] — ` +
      `one base advance out is the intervening-advance correction being missing. ` +
      `${describeMark(mark!, base!)}`,
  );
}

/**
 * The mark cases that run on the BUILT face, where the anchors are known and the assertion can be the
 * exact number instead of a property.
 *
 * ## The arithmetic, stated once
 *
 * The font (`buildTestFont.ts`) declares, in font units at 1000 units per em:
 *
 *   base   glyph 3, advance 800, anchor for this mark's class at `baseAnchor`
 *   mark   glyph 4 or 5, advance 0, its own attachment point at `markAnchor`
 *
 * The spec's rule is that the two anchors COINCIDE. Anchors are stated in each glyph's own design
 * space, so the raw offset is `baseAnchor.x - markAnchor.x`, and what reaches the plan as `markDx` is
 * that raw offset corrected for everything the pen crossed between the two glyphs:
 *
 *   LTR   the mark is drawn AFTER the base, so its pen is one base advance further right and the
 *         correction SUBTRACTS it:  markDx = raw - 800
 *   RTL   the mark is drawn BEFORE the base, so nothing intervenes except the mark's own advance,
 *         which is ADDED:           markDx = raw + 0
 *
 * Both put the ink in the same place — `x = base.x + raw` — which is the point: attachment is not
 * direction dependent, but the CORRECTION is, and only one of the two numbers can be right in each
 * direction. The layout is at 100px, so everything above is scaled by 100/1000.
 *
 * `markDy` takes no correction at all (a horizontal run advances only in x) and is `baseAnchor.y -
 * markAnchor.y`, negated because font space is y UP and a layout is y DOWN.
 */
interface AnchorPair {
  /** The base's anchor for this mark's class, in font units, y UP. */
  readonly baseAnchor: { readonly x: number; readonly y: number };
  /** The mark's own attachment point, in the mark's design space. */
  readonly markAnchor: { readonly x: number; readonly y: number };
}

function builtMarkCheck(
  pair: AnchorPair,
  direction: "ltr" | "rtl",
): (plan: TextLayoutPlan, assert: FixtureAssert, face: ShapedFace) => void {
  return (plan, assert, face) => {
    // Everything the system-face cases assert holds here too, and is asserted the same way.
    checkMarkOverBase(plan, assert);

    const g = drawnGlyphs(plan);
    const mark = g.find((x) => x.advance === 0)!;
    const base = g.find((x) => x !== mark)!;
    const scale = 100 / face.unitsPerEm;
    const baseAdvance = face.advanceOf(base.glyphId);
    const markAdvance = face.advanceOf(mark.glyphId);
    assert.equal(markAdvance, 0, "a mark advances nothing — that is what makes it a mark");
    assert.notEqual(baseAdvance, 0, "a zero base advance would make the LTR correction invisible");

    const raw = pair.baseAnchor.x - pair.markAnchor.x;
    const expectedDx = (direction === "rtl" ? raw + markAdvance : raw - baseAdvance) * scale;
    const expectedDy = -(pair.baseAnchor.y - pair.markAnchor.y) * scale;
    const near = (actual: number, expected: number, what: string): void =>
      assert.ok(
        Math.abs(actual - expected) < 1e-9,
        `${what}: ${actual} != ${expected} — ${describeMark(mark, base)}`,
      );

    near(mark.markDx, expectedDx, `${direction} markDx`);
    near(mark.markDy, expectedDy, `${direction} markDy`);
    // The same statement the spec makes, and the one the composed offset is only a means to: the
    // mark's anchor point ends up ON the base's anchor point.
    near(
      mark.x + pair.markAnchor.x * scale,
      base.x + pair.baseAnchor.x * scale,
      "the two anchors must coincide",
    );
    // `-0` is what the y-flip produces for a flat pair and is EQUAL to 0, but `assert.equal` is
    // Object.is and would reject it — so the comparison is written as the question being asked.
    assert.ok(
      pair.baseAnchor.y !== pair.markAnchor.y || mark.markDy === 0,
      `a flat anchor pair must place the mark at dy exactly 0, got ${mark.markDy}`,
    );
    // ATTACHMENT MOVES INK, NEVER THE PEN. Folding the anchor offset into the advance would push
    // everything after the mark sideways by a quarter of an em.
    assert.ok(
      Math.abs(plan.width - baseAdvance * scale) < 1e-9,
      `attachment must not change the line width: ${plan.width} != ${baseAdvance * scale}`,
    );
  };
}

/**
 * Every number a reader needs to tell the cases apart, in the message rather than in a debugger.
 *
 * This function exists because a CI failure of this fixture on a host nobody can reproduce read only
 * `expected: true / actual: false`, and separating "the face has no anchor for this pair" from "the
 * shaper found one and applied it wrong" took a second person pulling the raw run log. The numbers
 * were always available; they were just not in the sentence.
 */
function describeMark(mark: PositionedGlyph, base: PositionedGlyph): string {
  return (
    `[base glyph ${base.glyphId} x=${base.x} advance=${base.advance}; ` +
    `mark glyph ${mark.glyphId} x=${mark.x} markDx=${mark.markDx} markDy=${mark.markDy} ` +
    `attached=${mark.attached}]`
  );
}

/**
 * THE CORPUS, with the six contextual cases spliced in beside the other substitution ones.
 *
 * They are generated rather than written out because the six formats differ only in HOW the same
 * rule is encoded, and six copies of one case would drift.
 */
/**
 * THE LOOKUP FLAG, one fixture per filtering bit.
 *
 * The expected outcome of every case below is the OpenType spec's own sentence about that bit
 * (OpenType 1.9, "Lookup Table", lookupFlag), and not anything this package computes:
 *
 *   IGNORE_MARKS            "skips over all combining marks"
 *   MARK_ATTACHMENT_TYPE    "if not zero, skips over all marks of attachment type different from
 *                            specified"
 *   USE_MARK_FILTERING_SET  "skips over all mark glyphs not in the mark filtering set indicated"
 *
 * The three faces differ in that one field, over the SAME two marks — glyph 4 (attach class 1, NOT in
 * mark glyph set 0) and glyph 5 (attach class 2, IN set 0). So the second and third cases INVERT each
 * other on the same pair of texts, and an implementation that read the flag as "skip every mark"
 * passes the first and fails a control of each of the others. That inversion is the whole design:
 * one mark and one bit could not tell a filter that SELECTS from one that merely fires.
 *
 * `A` is glyph 1, `B` glyph 2, `C` glyph 3 (a BASE), `D` glyph 4 and `E` glyph 5.
 */
const FILTERING_FIXTURES: ShapingFixture[] = (
  [
    {
      kind: "ignore-marks" as const,
      bit: "IgnoreMarks",
      spec: "skips over all combining marks",
      // The mark this face's lookup does NOT see, so the ligature forms across it.
      fires: "ADB",
      firesGlyph: GDEF_FIXTURE.markA,
      // The mark this face's lookup DOES see... there is none; IgnoreMarks skips both. The blocking
      // control is a BASE, which is the claim that matters: the bit names MARKS specifically.
      blocks: null,
      blocksGlyph: 0,
    },
    {
      kind: "mark-attachment-type" as const,
      bit: "MarkAttachmentType",
      spec: "skips over all marks of attachment type different from specified",
      // Glyph 5's attach class is 2 and the lookup specifies 1, so it is DIFFERENT and skipped.
      fires: "AEB",
      firesGlyph: GDEF_FIXTURE.markB,
      // Glyph 4's attach class IS the specified one, so it is seen and blocks the match.
      blocks: "ADB",
      blocksGlyph: GDEF_FIXTURE.markA,
    },
    {
      kind: "mark-filtering-set" as const,
      bit: "UseMarkFilteringSet",
      spec: "skips over all mark glyphs not in the mark filtering set indicated",
      // Glyph 4 is NOT in set 0, so it is skipped.
      fires: "ADB",
      firesGlyph: GDEF_FIXTURE.markA,
      // Glyph 5 IS in set 0, so it is seen and blocks the match.
      blocks: "AEB",
      blocksGlyph: GDEF_FIXTURE.markB,
    },
  ] as const
).map((c) => {
  const ids = (plan: TextLayoutPlan): number[] => drawnGlyphs(plan).map((g) => g.glyphId);
  const lig = FIXTURE.gsub.ligature;
  return {
    id: `built/filter-${c.kind}`,
    script: "Latn",
    text: c.fires,
    direction: "ltr" as const,
    requires: ["glyphFiltering" as const, "ligatures" as const],
    face: BUILT_FILTERING(c.kind),
    proves: `${c.bit}: the spec's "${c.spec}", so a ligature forms ACROSS the glyph the lookup cannot see`,
    check(plan: TextLayoutPlan, assert: FixtureAssert) {
      assert.deepEqual(
        ids(plan),
        [lig.glyph, c.firesGlyph],
        "the components fused across the skipped glyph, which survives after the ligature",
      );
      // A skipped glyph inside a ligature's span joins the ligature's CLUSTER: its codepoint is
      // inside the text the ligature now stands for, and a mark that kept its own cluster start
      // would cut the ligature's cells in two and hand the second component's cell to the mark.
      assert.deepEqual(
        drawnGlyphs(plan).map((g) => g.cluster),
        [0, 0],
        "the glyph the ligature formed across belongs to the ligature's cluster",
      );
      assert.equal(
        plan.shaper.capabilities.glyphFiltering,
        true,
        "the plan declares the capability this case is proving",
      );
      assert.ok(
        plan.shaper.substitution.includes(`lookupFlag glyph filtering honoured against GDEF: ${c.bit}`),
        `the conformance string names the bit this face set: ${plan.shaper.substitution}`,
      );
    },
    controls: [
      {
        proves:
          "a BASE glyph between the components is NOT skipped by any of these bits, so the ligature does not form across it",
        text: "ACB",
        check: (plan: TextLayoutPlan, assert: FixtureAssert) =>
          assert.deepEqual(ids(plan), [lig.first, 3, lig.rest[0]!], "a base blocks the match"),
      },
      {
        // The older guarantee, which filtering must NOT weaken: the glyphs walked over have to be
        // CONTIGUOUS IN THE TEXT. U+2603 is a codepoint this face cannot map, so the shaper drops it
        // and leaves the mark adjacent to `A` in the GLYPH array while a whole character sits between
        // them in the text. Fusing here would put a ligature over text that does not contain the pair.
        proves:
          "a codepoint the face could not map still breaks the sequence, even when the glyph beside it is skipped",
        text: `A\u2603${c.fires[1]}B`,
        // -1 is the missing codepoint itself, which the layout keeps as its own cell rather than
        // letting it vanish: a character the face cannot draw must be visible as one.
        check: (plan: TextLayoutPlan, assert: FixtureAssert) =>
          assert.deepEqual(ids(plan), [lig.first, -1, c.firesGlyph, lig.rest[0]!]),
      },
      {
        proves:
          "the lookup is keyed on its FIRST component, so a skipped glyph does not let an arbitrary pair fuse",
        text: `B${c.fires[1]}A`,
        check: (plan: TextLayoutPlan, assert: FixtureAssert) =>
          assert.deepEqual(ids(plan), [lig.rest[0]!, c.firesGlyph, lig.first]),
      },
      ...(c.blocks
        ? [
            {
              // THE INVERSION. Same font, same lookup, same flag — a DIFFERENT mark, and the spec
              // says this one is seen. An implementation that read the bit as "skip every mark"
              // passes every positive case in this corpus and fails exactly here.
              proves: `${c.bit} SELECTS between marks: the one the flag does not exclude is seen and blocks the match`,
              text: c.blocks,
              check: (plan: TextLayoutPlan, assert: FixtureAssert) =>
                assert.deepEqual(
                  ids(plan),
                  [lig.first, c.blocksGlyph, lig.rest[0]!],
                  "the mark this lookup CAN see is not skipped",
                ),
            },
          ]
        : []),
    ],
  };
});

/**
 * TWO faces whose whole content is what filtering must NOT do.
 *
 * `none` is the flag-free control for every case above — the same ligature, the same GDEF, the same
 * text, and no fusing — so "the ligature formed" upstairs is attributable to the flag and to nothing
 * else. `ignore-base-glyphs` proves the bits are read INDEPENDENTLY: 0x0002 is not 0x0008, and a
 * lookup that cannot see base glyphs cannot see its own components, so it matches nothing at all.
 */
const FILTERING_CONTROL_FIXTURES: ShapingFixture[] = (
  [
    {
      kind: "none" as const,
      proves:
        "the flag-free control: the SAME ligature over the SAME text does not form across a mark when no filtering bit is set",
      text: "ADB",
      expect: [1, GDEF_FIXTURE.markA, 2],
    },
    {
      kind: "ignore-base-glyphs" as const,
      proves:
        "IgnoreBaseGlyphs (0x0002) is not IgnoreMarks (0x0008): a lookup that cannot see base glyphs cannot see its own components, and matches nothing",
      text: "AB",
      expect: [1, 2],
    },
  ] as const
).map((c) => ({
  id: `built/filter-${c.kind}`,
  script: "Latn",
  text: c.text,
  direction: "ltr" as const,
  requires: ["glyphFiltering" as const, "ligatures" as const],
  face: BUILT_FILTERING(c.kind),
  proves: c.proves,
  check(plan: TextLayoutPlan, assert: FixtureAssert) {
    assert.deepEqual(
      drawnGlyphs(plan).map((g) => g.glyphId),
      [...c.expect],
      "no ligature: this face's lookup does not reach these glyphs",
    );
  },
  controls: [
    {
      // The face is only a control if the ligature it carries is REAL. Two glyphs with nothing
      // between them fuse under `none`, which is what makes "ADB did not fuse" a statement about
      // the mark rather than about a font with no ligature in it.
      proves: "the ligature this face carries is real, so a negative result is about the FLAG",
      text: "AB",
      check: (plan: TextLayoutPlan, assert: FixtureAssert) =>
        assert.deepEqual(
          drawnGlyphs(plan).map((g) => g.glyphId),
          c.kind === "none" ? [FIXTURE.gsub.ligature.glyph] : [1, 2],
          c.kind === "none"
            ? "adjacent components fuse with no flag set"
            : "even adjacent components do not fuse when the lookup cannot see base glyphs",
        ),
    },
  ],
}));

/**
 * A CURSIVE JOIN MADE ACROSS A MARK — the case the whole lookup flag exists for in real type.
 *
 * Every Arabic `curs` lookup declares IgnoreMarks, because a word carries harakat and the joining
 * path is a statement about the LETTERS. A join made only between adjacent glyphs — which is what
 * this package did — stops joining at the first diacritic, and the letters sit side by side in
 * exactly the word that needed the join. The two texts below are the same two joining letters with
 * and without a mark between them, and the join is asserted to be IDENTICAL: the mark is invisible
 * to the lookup, so it may not change where a letter goes.
 *
 * Glyphs 4 and 5 carry NO cursive anchors, so under adjacency the chain is simply broken — which is
 * why the assertion is on the pen and not merely on a count.
 */
const CURSIVE_FILTERING_FIXTURE: ShapingFixture = {
  id: "built/cursive-ignore-marks",
  script: "Latn",
  text: "ADB",
  direction: "ltr",
  requires: ["cursiveAttachment", "glyphFiltering"],
  face: {
    kind: "built",
    needs: "buildTestFont.ts's GPOS CursivePos with the IgnoreMarks lookup flag, and the GDEF it resolves against",
    build: () => buildTestFont({ cursive: "ltr-ignore-marks", kern: false }),
  },
  proves:
    "a cursive join reaches ACROSS a combining mark, so a word that carries a harakat still sits on its joining path",
  check(plan: TextLayoutPlan, assert: FixtureAssert, face: ShapedFace) {
    const g = drawnGlyphs(plan);
    assert.deepEqual(
      g.map((x) => x.glyphId),
      [1, GDEF_FIXTURE.markA, 2],
      "nothing is substituted; this face carries only GPOS",
    );
    const scale = 100 / face.unitsPerEm;
    // The LTR rule: the FIRST glyph of the pair pays, and its advance becomes its own exit anchor's
    // x. The number is the font's declaration, not the engine's output.
    near(
      assert,
      g[0]!.advance,
      FIXTURE.cursive.ltr.glyph1.exit.x * scale,
      "the joining letter's advance is its exit anchor, measured across the mark",
    );
    assert.ok(
      plan.shaper.substitution.includes("Joined here: 1"),
      `the join is reported: ${plan.shaper.substitution}`,
    );
    assert.ok(
      plan.shaper.substitution.includes("lookupFlag glyph filtering honoured against GDEF: IgnoreMarks"),
      "and the flag that made it reachable is named",
    );
  },
  controls: [
    {
      proves:
        "the SAME join with no mark between the letters — the mark is invisible to the lookup, so it may not change where a letter goes",
      text: "AB",
      check(plan: TextLayoutPlan, assert: FixtureAssert, face: ShapedFace) {
        const g = drawnGlyphs(plan);
        near(
          assert,
          g[0]!.advance,
          (FIXTURE.cursive.ltr.glyph1.exit.x * 100) / face.unitsPerEm,
          "adjacent letters join to exactly the same pen",
        );
      },
    },
    {
      // Skipping is not joining. The lookup walks PAST the mark and then needs a real entry anchor
      // on what it finds; a second mark is not one, so the chain ends.
      proves: "a skipped glyph does not become a join target: two marks and no second letter is no join",
      text: "ADD",
      check: (plan: TextLayoutPlan, assert: FixtureAssert) =>
        assert.ok(
          plan.shaper.substitution.includes("Joined here: 0"),
          `no letter to join to: ${plan.shaper.substitution}`,
        ),
    },
  ],
};

export const SHAPING_FIXTURES: ShapingFixture[] = [
  CURSIVE_FILTERING_FIXTURE,
  ...CORPUS,
  ...CONTEXTUAL_FIXTURES,
  ...FILTERING_FIXTURES,
  ...FILTERING_CONTROL_FIXTURES,
];

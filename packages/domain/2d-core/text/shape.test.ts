// GSUB reading and shaping, against a font written from the spec — so the numbers asserted are the
// numbers the fixture WROTE, not whatever the reader happened to produce.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { parseSfnt } from "./sfnt.js";
import { emptyGsub, readGsub, type GlyphMatch, type GsubTable } from "./gsub.js";
import { EMPTY_GDEF, type GlyphSkip } from "./otlayout.js";
import { shapeRun, substitutionConformance } from "./shape.js";
import { buildTestFont, FIXTURE } from "./fixtures/buildTestFont.js";
import { parseFont, fontFileMetricsProvider, placeCursive, placeMarks } from "./fontFile.js";
import { layoutText } from "./layout.js";

const font = () => parseSfnt(buildTestFont({ gsub: true }));
const gsubOf = () => readGsub(font());

test("SingleSubst format 1 is a signed DELTA over its coverage", () => {
  // The fixture writes `fina` as a delta of +1 over glyphs [1, 2]. A reader that treats format 1 as a
  // list of substitutes reads the coverage offset as a glyph id and produces nonsense.
  const g = gsubOf();
  const fina = g.single.get("fina")!;
  assert.equal(fina.get(1), 1 + FIXTURE.gsub.finaDelta);
  assert.equal(fina.get(2), 2 + FIXTURE.gsub.finaDelta);
  assert.equal(fina.get(3), undefined, "glyph 3 is outside the coverage");
});

test("SingleSubst format 2 is an explicit list", () => {
  const medi = gsubOf().single.get("medi")!;
  assert.equal(medi.get(FIXTURE.gsub.mediFrom), FIXTURE.gsub.mediTo);
  assert.equal(medi.get(2), undefined);
});

test("LigatureSubst stores componentCount MINUS ONE components", () => {
  // `componentCount` counts the first glyph, which lives in the coverage rather than in the array. A
  // reader that takes it at face value walks past the end of the subtable and into whatever follows.
  const liga = gsubOf().ligature.get("liga")!;
  assert.equal(liga.length, 1, "one LigatureSubst lookup, kept whole with its own lookup flag");
  const list = liga[0]!.first.get(FIXTURE.gsub.ligature.first)!;
  assert.equal(list.length, 1);
  assert.deepEqual(list[0]!.rest, FIXTURE.gsub.ligature.rest);
  assert.equal(list[0]!.glyph, FIXTURE.gsub.ligature.glyph);
});

test("a font with no GSUB shapes to plain cmap glyphs, and says nothing was applied", () => {
  const gsub = emptyGsub();
  const r = shapeRun([0x41, 0x42], { glyphFor: (cp) => FIXTURE.cmap[cp], gsub });
  assert.deepEqual(
    r.glyphs.map((x) => x.glyph),
    [1, 2],
  );
  assert.deepEqual(r.applied, []);
});

test("a ligature fuses its components and keeps the FIRST index, spanning both", () => {
  // Index and length are in INPUT CODEPOINTS, because that is what a caret and a selection map to.
  const r = shapeRun([0x41, 0x42], { glyphFor: (cp) => FIXTURE.cmap[cp], gsub: gsubOf() });
  assert.equal(r.glyphs.length, 1, "two codepoints became one glyph");
  assert.equal(r.glyphs[0]!.glyph, FIXTURE.gsub.ligature.glyph);
  assert.equal(r.glyphs[0]!.index, 0);
  assert.equal(r.glyphs[0]!.length, 2);
  assert.ok(r.applied.includes("liga"));
});

test("a sequence that does not match a ligature is left alone", () => {
  const r = shapeRun([0x42, 0x41], { glyphFor: (cp) => FIXTURE.cmap[cp], gsub: gsubOf() });
  assert.deepEqual(
    r.glyphs.map((x) => x.glyph),
    [2, 1],
  );
  assert.deepEqual(r.applied, []);
});

test("a codepoint the face lacks contributes no glyph rather than glyph 0", () => {
  // Glyph 0 is `.notdef` and drawing it is a visible box. Dropping the codepoint leaves the gap for
  // `layoutText`'s `missingCodepoints` to report, which is where a caller can act on it.
  const r = shapeRun([0x41, 0x5a, 0x42], { glyphFor: (cp) => FIXTURE.cmap[cp], gsub: gsubOf() });
  assert.deepEqual(
    r.glyphs.map((x) => x.glyph),
    [1, 2],
    "Z dropped; A and B did not ligate across it",
  );
});

test("shaping can be turned OFF, and then it is exactly cmap", () => {
  const r = shapeRun([0x41, 0x42], {
    glyphFor: (cp) => FIXTURE.cmap[cp],
    gsub: gsubOf(),
    enabled: false,
  });
  assert.deepEqual(
    r.glyphs.map((x) => x.glyph),
    [1, 2],
  );
});

test("the conformance string names what ran AND what was refused", () => {
  // The whole point of the string: "we substituted glyphs" and "we shape OpenType" are different
  // claims, and only the first is true here. A reader must be able to tell which scripts are safe.
  const s = substitutionConformance(emptyGsub(), ["liga"]);
  assert.match(s, /Applied here: liga/);
  assert.match(s, /SequenceContext \(type 5, formats 1-3\)/);
  assert.match(s, /ChainedSequenceContext \(type 6, formats 1-3\)/);
  // What is ABSENT is named by `layoutText`, DERIVED from the plan's own capability record rather
  // than typed here — see `shaping.test.ts`, "the three capabilities this shaper lacks are
  // REPORTED". A hand-written clause in this string is exactly what went stale: it said "no
  // lookupFlag glyph filtering" and would have gone on saying it after filtering landed. So this
  // string must NOT carry one, and that is asserted rather than assumed.
  assert.ok(!/no Indic reordering|no lookupFlag glyph filtering/.test(s), s);
  // The capabilities that are still absent stay NAMED. Dropping a clause here is how a shaper starts
  // claiming a script it cannot draw.
  assert.match(s, /no reverse chaining \(8\)/);
  // Filtering is now HONOURED, and the string distinguishes three states a single sentence used to
  // collapse: no lookup set a filtering bit, bits were set and GDEF resolved them, bits were set and
  // the face has no GlyphClassDef to resolve them against.
  assert.match(s, /lookupFlag glyph filtering honoured \(no lookup reached here sets a filtering bit\)/);
  assert.match(
    substitutionConformance({ ...emptyGsub(), filtering: ["IgnoreMarks"] }, [], {
      gdef: { ...EMPTY_GDEF, present: true, glyphClass: new Map([[4, 3]]) },
    }),
    /lookupFlag glyph filtering honoured against GDEF: IgnoreMarks/,
  );
  // A font that asks for filtering it gave the shaper no way to perform is the case worth naming
  // loudest: nothing is skipped, the lookup silently behaves as if unfiltered, and a string that
  // said "honoured" would be describing an operation that did not happen.
  assert.match(
    substitutionConformance({ ...emptyGsub(), filtering: ["IgnoreMarks"] }, [], { gdef: EMPTY_GDEF }),
    /lookupFlag glyph filtering INERT: lookups here set IgnoreMarks and this face declares no GDEF/,
  );
  // With no mark or cursive table passed, the string must say the FACE has no anchors — not that
  // attachment ran and moved nothing, which is a different and more confident claim.
  assert.match(s, /no mark attachment \(this face declares no GPOS mark\/mkmk anchors\)/);
  assert.match(s, /no cursive attachment \(this face declares no GPOS curs anchors\)/);

  const refused = substitutionConformance(
    { ...emptyGsub(), refusals: ["GSUB lookup type 2 is not applied"] },
    [],
  );
  assert.match(refused, /Applied here: none/);
  assert.match(refused, /REFUSED: GSUB lookup type 2/);
});

test("an unreadable subtable loses ITS substitutions, not the whole face", () => {
  // A font that shapes partially beats one that will not load, and the reason is recorded rather than
  // swallowed. Built by corrupting a SingleSubst format byte in an otherwise valid font.
  const bytes = buildTestFont({ gsub: true });
  const f = parseSfnt(bytes);
  const gsubRec = f.tables.get("GSUB")!;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Walk to lookup 0's first subtable and give it an impossible format.
  const base = gsubRec.offset;
  const lookupListAt = base + view.getUint16(base + 8, false);
  const lookup0 = lookupListAt + view.getUint16(lookupListAt + 2, false);
  const sub0 = lookup0 + view.getUint16(lookup0 + 6, false);
  view.setUint16(sub0, 99, false);

  const g = readGsub(parseSfnt(bytes));
  assert.equal(g.single.get("fina"), undefined, "the broken lookup contributed nothing");
  assert.ok(
    g.refusals.some((r) => r.includes("SingleSubst format 99")),
    JSON.stringify(g.refusals),
  );
  assert.ok(g.ligature.get("liga"), "and the OTHER lookups still read");
});

test("shaping reaches the PLAN — a ligature is one glyph spanning two characters", () => {
  // The end-to-end claim, and the reason the shaper is wired into `layoutText` rather than sitting
  // beside it: a mechanism nothing calls is not a capability.
  const font = parseFont(buildTestFont({ gsub: true }));
  const provider = fontFileMetricsProvider(font, { registerOutlines: false });
  const plan = layoutText(
    {
      runs: [
        {
          text: "AB",
          style: { font: { family: FIXTURE.family, weight: 400, style: "normal" }, sizePx: 100 },
        },
      ],
      align: "start",
      direction: "ltr",
      verticalAlign: "top",
      overflow: "visible",
    },
    { provider },
  );

  const glyphs = plan.lines[0]!.runs.flatMap((r) => r.glyphs);
  assert.equal(glyphs.length, 1, "two characters, one glyph");
  assert.equal(glyphs[0]!.glyphId, FIXTURE.gsub.ligature.glyph);

  // The run still SPANS both characters, so a selection over "AB" covers both and a caret can sit
  // between them. Deleting the absorbed cell would make that position unrepresentable.
  const run = plan.lines[0]!.runs[0]!;
  assert.equal(run.start, 0);
  assert.equal(run.end, 2);

  // The width is the LIGATURE glyph's advance, not the sum of what A and B would have measured.
  const ligAdvance =
    ((FIXTURE.advances[FIXTURE.gsub.ligature.glyph] ?? 0) / FIXTURE.unitsPerEm) * 100;
  assert.ok(Math.abs(plan.width - ligAdvance) < 1e-6, `${plan.width} != ${ligAdvance}`);

  // …and the plan SAYS what happened, without claiming to be a shaper.
  assert.equal(plan.shaper.openTypeShaping, false);
  assert.match(plan.shaper.substitution, /Applied here: .*liga/);
  assert.match(plan.shaper.substitution, /NOT SHAPED: markToLigature, contextualPositioning, reordering/);
});

test("a provider that cannot shape says so, and the plan is unchanged", () => {
  // The AFM tables have no font file and therefore no GSUB. A plan laid out against them must be
  // byte-identical to one laid out before shaping existed — which is what makes this safe to add.
  const plan = layoutText({
    runs: [
      {
        text: "AB",
        style: { font: { family: "Helvetica", weight: 400, style: "normal" }, sizePx: 100 },
      },
    ],
    align: "start",
    direction: "ltr",
    verticalAlign: "top",
    overflow: "visible",
  });
  assert.equal(plan.lines[0]!.runs.flatMap((r) => r.glyphs).length, 2, "still two glyphs");
  assert.match(plan.shaper.substitution, /^none —/);
});

test("a font with GSUB but nothing to substitute reports that it ran and changed nothing", () => {
  // "Applied here: none" and "this provider does not shape" are different facts, and a reader
  // deciding whether a script is safe needs to tell them apart.
  const font = parseFont(buildTestFont({ gsub: true }));
  const provider = fontFileMetricsProvider(font, { registerOutlines: false });
  const plan = layoutText(
    {
      // "C" is glyph 3 — outside every coverage table in the fixture.
      runs: [
        {
          text: "C",
          style: { font: { family: FIXTURE.family, weight: 400, style: "normal" }, sizePx: 100 },
        },
      ],
      align: "start",
      direction: "ltr",
      verticalAlign: "top",
      overflow: "visible",
    },
    { provider },
  );
  assert.match(plan.shaper.substitution, /Applied here: none/);
  assert.doesNotMatch(plan.shaper.substitution, /^none —/);
});

// ── GPOS cursive attachment, and where it meets mark attachment ───────────────────────────────────

test("a mark attaches to a glyph a cursive join already moved, and RISES WITH IT", () => {
  // The composition no single face in this corpus declares, and the reason `placeMarks` takes a
  // SEED rather than having its result added to the cursive one afterwards. A diacritic sits on its
  // base's anchor; if the base has been lifted onto a joining path, the diacritic is lifted with it.
  // Adding the two offsets at the end gives the same answer only because addition is what the seed
  // does for the ATTACHED glyph — it is the wrong answer for a mark, which reads its base's offset
  // as `carried` and must not also be given its own copy of it.
  const marks = parseFont(buildTestFont({ marks: true })).marks;
  const M = FIXTURE.gposMarks;
  const glyphs = [M.base, M.lifted.glyph];
  const advances = [FIXTURE.advances[M.base]!, 0];
  // A cursive pass raised the BASE by 400 units and shifted it 25 to the left. The mark declares
  // nothing about either.
  const seed = [{ x: -25, y: 400 }, null];
  const withJoin = placeMarks(glyphs, marks, { advances, direction: "ltr", seed });
  const without = placeMarks(glyphs, marks, { advances, direction: "ltr" });

  assert.equal(withJoin.attached, 1);
  assert.equal(without.attached, 1);
  const raw = {
    x: M.lifted.baseAnchor.x - M.lifted.markAnchor.x - advances[0]!,
    y: M.lifted.baseAnchor.y - M.lifted.markAnchor.y,
  };
  assert.deepEqual(without.offsets[1], raw, "unjoined: the anchor pair alone");
  assert.deepEqual(
    withJoin.offsets[1],
    { x: raw.x + seed[0]!.x, y: raw.y + seed[0]!.y },
    "joined: the mark carries the base's cursive offset, so it stays on the letterform",
  );
  assert.deepEqual(withJoin.offsets[0], seed[0], "and the base keeps the offset the join gave it");
  assert.notDeepEqual(
    withJoin.offsets[1],
    without.offsets[1],
    "a seed that did nothing would leave the diacritic on the baseline its letter left",
  );
});

// ── GPOS mark attachment ──────────────────────────────────────────────────────────────────────────

/**
 * A DIACRITIC GOES WHERE THE FONT SAYS, NOT AT THE PEN.
 *
 * Everything before this — cmap, joining forms, ligatures, kerning — leaves a combining mark at the
 * pen position, which for a zero-advance mark means over the base glyph's ORIGIN rather than over its
 * letterform. Latin mostly hides it (its accented letters are precomposed glyphs in `cmap`); Arabic
 * does not, which is why `harakat` sat visibly wrong.
 *
 * The expected values are computed here from the fixture's declared anchors by the spec's own rule
 * (`baseAnchor - markAnchor`), not copied from what the reader produced. The fixture's anchors are
 * deliberately unequal and not round, so swapping x for y, dropping the subtraction, or missing the
 * y-flip between font space and layout space each fail.
 */
test("MarkToBase puts a mark's anchor ON the base's anchor, advances folded in", () => {
  const M = FIXTURE.gposMarks;
  const font = parseFont(buildTestFont({ marks: true }));
  const advances = [FIXTURE.advances[M.base]!, FIXTURE.advances[M.mark]!];
  const placed = placeMarks([M.base, M.mark], font.marks, { advances, direction: "ltr" });
  assert.equal(placed.attached, 1);
  assert.equal(placed.offsets[0], null, "the base itself does not move");
  // THE SPEC'S OWN SENTENCE, not this code's output: the mark is placed so that its anchor point
  // coincides with the base's. Anchors are stated in each glyph's OWN design space, so with the base
  // pen at 0 the mark's pen is at the base's advance, and the offset must cancel it.
  const basePen = 0;
  const markPen = basePen + advances[0]!;
  const markDrawnAt = markPen + placed.offsets[1]!.x;
  assert.equal(markDrawnAt + M.markAnchor.x, basePen + M.baseAnchor.x, "anchors must coincide");
  assert.equal(
    placed.offsets[1]!.y,
    M.baseAnchor.y - M.markAnchor.y,
    "vertical takes no correction",
  );
  assert.notEqual(advances[0], 0, "a zero base advance would make this test vacuous");
});

test("the intervening-advance correction flips sign with the run's direction", () => {
  // RTL reverses the line, so a mark that follows its base LOGICALLY is drawn just BEFORE it — and the
  // advances between them are added rather than subtracted. Getting this wrong is invisible in Arabic
  // (a zero-advance mark reversed onto its base has nothing in between) and one full letter wrong in
  // Latin, which is exactly how it stayed wrong here.
  const M = FIXTURE.gposMarks;
  const font = parseFont(buildTestFont({ marks: true }));
  const advances = [FIXTURE.advances[M.base]!, FIXTURE.advances[M.mark]!];
  const ltr = placeMarks([M.base, M.mark], font.marks, { advances, direction: "ltr" });
  const rtl = placeMarks([M.base, M.mark], font.marks, { advances, direction: "rtl" });
  const raw = M.baseAnchor.x - M.markAnchor.x;
  assert.equal(ltr.offsets[1]!.x, raw - advances[0]!);
  assert.equal(rtl.offsets[1]!.x, raw + advances[1]!);
});

test("MarkToMark stacks onto the mark below it, inheriting that mark's own offset", () => {
  // The property a naive implementation gets wrong: a second mark that attaches to the first must end
  // up ABOVE it, which means adding the first mark's offset to its own. Attaching both to the base
  // would stack them in the same place, and the text would look like one mark.
  const M = FIXTURE.gposMarks;
  const font = parseFont(buildTestFont({ marks: true }));
  const advances = [
    FIXTURE.advances[M.base]!,
    FIXTURE.advances[M.mark]!,
    FIXTURE.advances[M.stacked]!,
  ];
  const placed = placeMarks([M.base, M.mark, M.stacked], font.marks, {
    advances,
    direction: "ltr",
  });
  assert.equal(placed.attached, 2);
  const first = {
    x: M.baseAnchor.x - M.markAnchor.x - advances[0]!,
    y: M.baseAnchor.y - M.markAnchor.y,
  };
  assert.deepEqual(placed.offsets[1], first);
  assert.deepEqual(placed.offsets[2], {
    x: first.x + M.mark2Anchor.x - M.stackedAnchor.x - advances[1]!,
    y: first.y + M.mark2Anchor.y - M.stackedAnchor.y,
  });
  assert.notDeepEqual(
    placed.offsets[2],
    placed.offsets[1],
    "two stacked marks must not land together",
  );
});

test("a mark's CLASS subscripts the base's anchor array — three classes, three different anchors", () => {
  // The failure this catches: a reader that ignores `markClass` and always takes the base's first
  // anchor. With one class per subtable that reader is indistinguishable from a correct one, which is
  // why the fixture's MarkBasePos declares THREE and every real face declares several (a letter carries
  // one anchor for its above-marks and another for its below-marks).
  const M = FIXTURE.gposMarks;
  const font = parseFont(buildTestFont({ marks: true }));
  const pairs = [
    { mark: M.mark, base: M.baseAnchor, self: M.markAnchor },
    { mark: M.lifted.glyph, base: M.lifted.baseAnchor, self: M.lifted.markAnchor },
    { mark: M.flat.glyph, base: M.flat.baseAnchor, self: M.flat.markAnchor },
  ];
  const seen = new Set<string>();
  for (const p of pairs) {
    const advances = [FIXTURE.advances[M.base]!, FIXTURE.advances[p.mark]!];
    const placed = placeMarks([M.base, p.mark], font.marks, { advances, direction: "ltr" });
    assert.equal(placed.attached, 1, `glyph ${p.mark} must attach`);
    assert.deepEqual(placed.offsets[1], {
      x: p.base.x - p.self.x - advances[0]!,
      y: p.base.y - p.self.y,
    });
    seen.add(JSON.stringify(placed.offsets[1]));
  }
  assert.equal(seen.size, 3, "three classes must yield three DIFFERENT offsets, not one repeated");
});

test("a zero-dy anchor pair attaches, and says so — dy is not what attachment means", () => {
  // An anchor pair is a REGISTRATION POINT, not a lift: glyph 5's own outline sits at cap height and
  // its pair is flat, so it attaches correctly at dy exactly 0. Two assertions that inferred
  // attachment from `markDy !== 0` were removed in f022c7ec1 because of exactly this shape of face;
  // the fixture now contains one, so the unsound version cannot come back green.
  const M = FIXTURE.gposMarks;
  const font = parseFont(buildTestFont({ marks: true }));
  const advances = [FIXTURE.advances[M.base]!, FIXTURE.advances[M.flat.glyph]!];
  assert.equal(advances[1], 0, "the flat mark is a real mark: it advances nothing");
  const placed = placeMarks([M.base, M.flat.glyph], font.marks, { advances, direction: "ltr" });
  assert.equal(placed.attached, 1, "a flat pair is an attachment");
  assert.equal(placed.offsets[1]!.y, 0, "and its vertical offset is exactly zero");
  assert.equal(placed.offsets[1]!.x, M.flat.baseAnchor.x - M.flat.markAnchor.x - advances[0]!);
  // The horizontal correction is still real, so "nothing moved" is not an explanation for the zero.
  assert.notEqual(placed.offsets[1]!.x, 0);
});

test("a mark with no base before it is left where it is, and is not counted as attached", () => {
  const M = FIXTURE.gposMarks;
  const font = parseFont(buildTestFont({ marks: true }));
  const placed = placeMarks([M.mark], font.marks, {
    advances: [FIXTURE.advances[M.mark]!],
    direction: "ltr",
  });
  assert.equal(placed.attached, 0);
  assert.equal(placed.offsets[0], null);
});

test("attachment reaches the PLAN, y flipped, scaled to the size — and does not move the pen", () => {
  const M = FIXTURE.gposMarks;
  const font = parseFont(buildTestFont({ marks: true }));
  const provider = fontFileMetricsProvider(font, { registerOutlines: false });
  // "CB" is base glyph 3 then mark glyph 2, per the fixture's cmap.
  const block = {
    runs: [
      {
        text: "CB",
        style: {
          font: { family: FIXTURE.family, weight: 400, style: "normal" as const },
          sizePx: 100,
        },
      },
    ],
    align: "start" as const,
    direction: "ltr" as const,
    verticalAlign: "top" as const,
    overflow: "visible" as const,
  };
  const plan = layoutText(block, { provider });
  const glyphs = plan.lines[0]!.runs.flatMap((r) => r.glyphs);
  assert.equal(glyphs.length, 2);

  const scale = 100 / FIXTURE.unitsPerEm;
  const baseX = glyphs[0]!.x;
  const baseY = glyphs[0]!.y;
  const expectedDx = (M.baseAnchor.x - M.markAnchor.x) * scale;
  // FONT space is y UP and a LAYOUT is y DOWN, so a mark above the baseline has a NEGATIVE dy.
  const expectedDy = -(M.baseAnchor.y - M.markAnchor.y) * scale;
  assert.ok(
    expectedDy < 0,
    "the fixture's mark must sit above the baseline for this to mean anything",
  );

  const advance = (FIXTURE.advances[M.base] ?? 0) * scale;
  // ASSERTED AS THE SPEC STATES IT — the two anchors coincide — and NOT as `pen + (base - mark)`,
  // which is what this test used to say and is what let the missing advance correction ship: the mark
  // landed one full base advance to the right, over the next letter, and the test agreed with it
  // because the test had been written from the output.
  assert.ok(
    Math.abs(glyphs[1]!.x + M.markAnchor.x * scale - (baseX + M.baseAnchor.x * scale)) < 1e-6,
    `mark anchor ${glyphs[1]!.x + M.markAnchor.x * scale} != base anchor ${baseX + M.baseAnchor.x * scale}`,
  );
  assert.ok(advance > 0, "a zero base advance would make the correction invisible");
  assert.ok(
    Math.abs(glyphs[1]!.y - (baseY + expectedDy)) < 1e-6,
    `mark y ${glyphs[1]!.y} != ${baseY + expectedDy}`,
  );

  // THE PEN IS UNMOVED. Attachment moves ink; folding it into the advance would push everything after
  // the mark sideways by the anchor difference, which for this fixture is a quarter of an em.
  assert.equal(glyphs[1]!.advance, (FIXTURE.advances[M.mark] ?? 0) * scale);
  assert.ok(Math.abs(plan.width - (advance + (FIXTURE.advances[M.mark] ?? 0) * scale)) < 1e-6);

  // …and the plan SAYS attachment ran, and how much of it.
  assert.match(plan.shaper.substitution, /MarkToBase \(type 4\) and MarkToMark \(type 6\)/);
  assert.match(plan.shaper.substitution, /Attached here: 1/);
});

test("a face with no mark anchors says so, rather than claiming attachment ran and moved nothing", () => {
  const font = parseFont(buildTestFont({ gsub: true }));
  const provider = fontFileMetricsProvider(font, { registerOutlines: false });
  const plan = layoutText(
    {
      runs: [
        {
          text: "AC",
          style: { font: { family: FIXTURE.family, weight: 400, style: "normal" }, sizePx: 100 },
        },
      ],
      align: "start",
      direction: "ltr",
      verticalAlign: "top",
      overflow: "visible",
    },
    { provider },
  );
  assert.match(
    plan.shaper.substitution,
    /no mark attachment \(this face declares no GPOS mark\/mkmk anchors\)/,
  );
});

// ── the matcher's own arithmetic, over hand-written lookups ──────────────────────────────────────

/**
 * A `GsubTable` written here rather than compiled from font bytes.
 *
 * The cases below are about WHERE the matcher looks after skipping, and a font that exercises them
 * would need a chained context, a nested lookup and a GDEF whose only purpose is to make one glyph
 * invisible — bytes whose correctness would then be the thing under test. Stating the rule directly
 * keeps the expectation the SPEC's ("the lookahead sequence begins after the last glyph of the input
 * sequence") rather than this code's.
 */
const skipsGlyph4: GlyphSkip = (g) => g === 4;

function contextualTable(rule: {
  input: number[];
  lookahead?: number[];
  backtrack?: number[];
  from: number;
  to: number;
}): GsubTable {
  const set = (g: number): GlyphMatch => ({ kind: "glyphs", glyphs: new Set([g]) });
  return {
    ...emptyGsub(),
    contextual: new Map([
      [
        "calt",
        [
          {
            skip: skipsGlyph4,
            rules: [
              {
                backtrack: (rule.backtrack ?? []).map(set),
                input: rule.input.map(set),
                lookahead: (rule.lookahead ?? []).map(set),
                coverage: null,
                lookups: [{ at: 0, lookup: 9 }],
              },
            ],
          },
        ],
      ],
    ]),
    nested: new Map([[9, { type: 1, map: new Map([[rule.from, rule.to]]), skip: skipsGlyph4 }]]),
  };
}

test("the lookahead begins after the LAST MATCHED INPUT, which under skipping is not i + input.length", () => {
  // The spec: a chained rule's lookahead sequence begins after the last glyph of the input sequence.
  // With a skipped glyph INSIDE the input, those two positions differ — input [1, 2] matches at
  // glyph positions 0 and 2 over `1 4 2 3`, so the lookahead starts at 3 and not at 2. A matcher that
  // computes `i + input.length` looks at the second input glyph instead and the rule never fires.
  const gsub = contextualTable({ input: [1, 2], lookahead: [3], from: 1, to: 5 });
  const glyphFor = (cp: number): number | undefined => ({ 0x41: 1, 0x44: 4, 0x42: 2, 0x43: 3 })[cp];
  const fired = shapeRun([0x41, 0x44, 0x42, 0x43], { glyphFor, gsub });
  assert.deepEqual(
    fired.glyphs.map((g) => g.glyph),
    [5, 4, 2, 3],
    "the nested lookup ran at input position 0",
  );
  // The control: the same text with the lookahead glyph absent must NOT fire.
  const notFired = shapeRun([0x41, 0x44, 0x42], { glyphFor, gsub });
  assert.deepEqual(
    notFired.glyphs.map((g) => g.glyph),
    [1, 4, 2],
    "no lookahead, no match",
  );
});

test("the backtrack skips the same glyphs the input does, NEAREST FIRST", () => {
  const gsub = contextualTable({ backtrack: [1], input: [2], from: 2, to: 5 });
  const glyphFor = (cp: number): number | undefined => ({ 0x41: 1, 0x44: 4, 0x42: 2, 0x43: 3 })[cp];
  assert.deepEqual(
    shapeRun([0x41, 0x44, 0x42], { glyphFor, gsub }).glyphs.map((g) => g.glyph),
    [1, 4, 5],
    "glyph 4 is invisible to this lookup, so glyph 1 is the nearest backtrack position",
  );
  assert.deepEqual(
    shapeRun([0x43, 0x44, 0x42], { glyphFor, gsub }).glyphs.map((g) => g.glyph),
    [3, 4, 2],
    "the wrong glyph behind the skipped one still rejects the rule",
  );
});

test("a lookup is anchored only at a glyph it can SEE, even when the font says otherwise", () => {
  // A self-contradictory but legal font: a LigatureSubst keyed on glyph 4, in a lookup that skips
  // glyph 4. The spec's iterator never presents an ignored glyph as a match position, so the
  // ligature is unreachable. Dropping the cursor guard makes the shaper fuse a sequence starting at
  // a glyph the lookup declared it cannot see.
  const gsub: GsubTable = {
    ...emptyGsub(),
    ligature: new Map([
      ["liga", [{ first: new Map([[4, [{ rest: [2], glyph: 5 }]]]), skip: skipsGlyph4 }]],
    ]),
  };
  const glyphFor = (cp: number): number | undefined => ({ 0x44: 4, 0x42: 2 })[cp];
  assert.deepEqual(
    shapeRun([0x44, 0x42], { glyphFor, gsub }).glyphs.map((g) => g.glyph),
    [4, 2],
    "the lookup cannot anchor at a glyph it skips",
  );
});

test("a subtable's COVERAGE constrains the first visible glyph, not the ignored one the cursor passed", () => {
  // Found by a differential fuzz of the cursor guard: 1 sequence in 20000 shapes differently without
  // it, and this is the shape. A class- or coverage-keyed subtable states its coverage about
  // `input[0]`, and `input[0]` is the first glyph the lookup CAN SEE. A matcher that evaluates
  // coverage at whatever position the cursor is standing on will fire a rule whenever an IGNORED
  // glyph happens to be covered — applying a substitution the font never wrote.
  const gsub: GsubTable = {
    ...emptyGsub(),
    contextual: new Map([
      [
        "calt",
        [
          {
            skip: skipsGlyph4,
            rules: [
              {
                backtrack: [],
                input: [{ kind: "glyphs", glyphs: new Set([2]) }],
                lookahead: [],
                // Glyph 4 is COVERED and INVISIBLE at the same time — legal, and the whole point.
                coverage: new Set([4]),
                lookups: [{ at: 0, lookup: 9 }],
              },
            ],
          },
        ],
      ],
    ]),
    nested: new Map([[9, { type: 1, map: new Map([[2, 5]]), skip: skipsGlyph4 }]]),
  };
  const glyphFor = (cp: number): number | undefined => ({ 0x41: 1, 0x44: 4, 0x42: 2 })[cp];
  assert.deepEqual(
    shapeRun([0x41, 0x44, 0x42], { glyphFor, gsub }).glyphs.map((g) => g.glyph),
    [1, 4, 2],
    "glyph 2 is not in the coverage, so nothing fires — the covered glyph 4 is not a match position",
  );
});

test("a cursive join is anchored only at a glyph the lookup can see", () => {
  // The mirror of the GSUB case above, in GPOS. A font may cover a mark in `curs` and still declare
  // IgnoreMarks on the lookup; the anchors are then unreachable, and joining from the mark would put
  // a letter where the font's own flag says nothing happens.
  const anchors = (entry: number | null, exit: number | null) => ({
    entry: entry === null ? null : { x: entry, y: 0 },
    exit: exit === null ? null : { x: exit, y: 0 },
  });
  const cursive = {
    refusals: [],
    filtering: ["IgnoreMarks"],
    subtables: [
      {
        rightToLeft: false,
        skip: skipsGlyph4,
        // Glyph 4 declares a real exit anchor AND is skipped by this lookup.
        glyphs: new Map([
          [4, anchors(null, 100)],
          [2, anchors(30, null)],
        ]),
      },
    ],
  };
  const seen = placeCursive([4, 2], cursive, { advances: [0, 600], direction: "ltr" });
  assert.equal(seen.joined, 0, "the lookup cannot join from a glyph it skips");
  assert.deepEqual(seen.advances, [0, 600], "and no pen was rewritten");

  // The control: the SAME anchors on a glyph the lookup can see do join, so the assertion above is
  // about the flag and not about an unreachable subtable.
  const visible = {
    ...cursive,
    subtables: [{ ...cursive.subtables[0]!, skip: () => false }],
  };
  assert.equal(placeCursive([4, 2], visible, { advances: [0, 600], direction: "ltr" }).joined, 1);
});

test("a glyph absorbed into a ligature's cluster STAYS in it when it is itself fused later", () => {
  // The one place `cluster` and `index` genuinely diverge, and the reason they are separate fields.
  //
  // `ccmp` (IgnoreMarks) fuses A+B across the two marks between them, so both marks join cluster 0
  // while keeping their own codepoint indices 1 and 2 — which the contiguity check still needs.
  // `liga` then fuses those two marks with each other. The new ligature inherits the CLUSTER of the
  // glyph it is anchored at, not that glyph's codepoint index: everything here stands for one span
  // of text, and a second cluster start at 1 would cut the first ligature's cells in half.
  const marks: GlyphSkip = (g) => g === 4 || g === 5;
  const gsub: GsubTable = {
    ...emptyGsub(),
    ligature: new Map([
      ["ccmp", [{ first: new Map([[1, [{ rest: [2], glyph: 3 }]]]), skip: marks }]],
      ["liga", [{ first: new Map([[4, [{ rest: [5], glyph: 6 }]]]), skip: () => false }]],
    ]),
  };
  const glyphFor = (cp: number): number | undefined =>
    ({ 0x41: 1, 0x44: 4, 0x45: 5, 0x42: 2 })[cp];
  const r = shapeRun([0x41, 0x44, 0x45, 0x42], { glyphFor, gsub });
  assert.deepEqual(
    r.glyphs.map((g) => g.glyph),
    [3, 6],
    "A+B fused across both marks, then the marks fused with each other",
  );
  assert.deepEqual(r.glyphs.map((g) => g.cluster), [0, 0], "one span of text, one cluster");
  assert.deepEqual(
    r.glyphs.map((g) => g.index),
    [0, 1],
    "and each glyph still knows which codepoint it came from, which is what contiguity is checked on",
  );
});

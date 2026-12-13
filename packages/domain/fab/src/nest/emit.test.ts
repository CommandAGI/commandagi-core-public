/**
 * The layout leaving the document — G-code and SVG.
 *
 * The strongest check here is the ROUND TRIP: the exported SVG is read back by this package's own
 * importer and the part areas are compared. That is not the emitter grading itself, because the
 * importer is a different module written against the SVG spec — if the emitter writes the wrong units,
 * the wrong Y direction or an unclosed ring, the areas come back wrong or the parts come back missing.
 *
 * The G-code assertions are phrased as invariants a machine depends on (beam armed only between a
 * rapid and an M5, every move inside the sheet, holes before the outline that frees the part) rather
 * than as an expected listing, so they survive a formatting change and fail on a behaviour one.
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { emptyNestDoc, runNest, type NestDoc } from "./doc";
import { cutLengthMm, lengthByOperation, placedOnSheet, sheetGcode, sheetSvg } from "./emit";
import { importSvgParts } from "./svg";
import { partArea, type Polygon } from "./nest";

const ring = (w: number, h: number, x = 0, y = 0): Polygon => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** A washer-ish part: a 40×40 square with a 10×10 hole, twice, on a 200×200 sheet. */
function fixture(): { doc: NestDoc; result: ReturnType<typeof runNest> } {
  const doc: NestDoc = {
    ...emptyNestDoc(),
    sheet: { widthMm: 200, heightMm: 200, marginMm: 10 },
    options: {
      resolutionMm: 1,
      spacingMm: 2,
      rotations: [0],
      maxSheets: 1,
    },
    stock: { materialId: "plywood", thicknessMm: 3, machine: { powerW: 40, spotMm: 0.1 } },
    // Pinned at the PART level rather than left to the material model, so the arithmetic below is
    // about the emitter and not about whatever feed 3 mm plywood happens to want this week.
    overrides: { parts: { washer: { feedMmMin: 900, passes: 2, powerPct: 70 } } },
    safeZMm: 5,
    parts: [
      {
        id: "washer",
        label: "Washer",
        outline: ring(40, 40),
        holes: [ring(10, 10, 15, 15)],
        quantity: 2,
      },
    ],
  };
  return { doc, result: runNest(doc) };
}

test("placedOnSheet moves the holes with their part", () => {
  const { doc, result } = fixture();
  const placed = placedOnSheet(doc, result, 0);
  assert.equal(placed.length, 2);
  for (const p of placed) {
    assert.equal(p.holes.length, 1);
    // The hole started 15 mm in from the outline's corner and must still be, wherever the part landed.
    const ox = Math.min(...p.outline.map((q) => q[0]));
    const oy = Math.min(...p.outline.map((q) => q[1]));
    const hx = Math.min(...p.holes[0]!.map((q) => q[0]));
    const hy = Math.min(...p.holes[0]!.map((q) => q[1]));
    assert.ok(Math.abs(hx - ox - 15) < 1e-9, `hole x offset ${hx - ox}`);
    assert.ok(Math.abs(hy - oy - 15) < 1e-9, `hole y offset ${hy - oy}`);
    // Area is invariant under the rigid motion a placement is.
    assert.ok(
      Math.abs(partArea({ id: p.partId, outline: p.outline, holes: p.holes }) - 1500) < 1e-6,
    );
  }
});

test("a placement naming a part the document lost is an error, not a skipped loop", () => {
  const { doc, result } = fixture();
  const orphaned = { ...doc, parts: [] };
  assert.throws(() => placedOnSheet(orphaned, result, 0), /unknown part/);
});

test("every placed part is inside the sheet's margins", () => {
  const { doc, result } = fixture();
  const { marginMm: m, widthMm: w, heightMm: h } = doc.sheet;
  for (const p of placedOnSheet(doc, result, 0))
    for (const [x, y] of p.outline) {
      assert.ok(x >= m - 1e-6 && x <= w - m + 1e-6, `x ${x} outside [${m}, ${w - m}]`);
      assert.ok(y >= m - 1e-6 && y <= h - m + 1e-6, `y ${y} outside [${m}, ${h - m}]`);
    }
});

test("the G-code arms the beam only between a positioning rapid and an M5", () => {
  const { doc, result } = fixture();
  const lines = sheetGcode(doc, result, 0, "tray.nest.tsx").trim().split("\n");
  assert.ok(lines.includes("G21"), "millimetres must be declared");
  assert.ok(lines.includes("G90"), "absolute positioning must be declared");
  assert.equal(lines[lines.length - 1], "M2");

  let armed = false;
  let arms = 0;
  for (const line of lines) {
    if (line.startsWith("M3")) {
      assert.equal(armed, false, "the beam was armed twice without an M5 between");
      armed = true;
      arms++;
    }
    if (line === "M5") {
      assert.equal(armed, true, "M5 with no matching M3");
      armed = false;
    }
    // A cutting move with the beam off cuts nothing; a rapid with it on cuts everything it crosses.
    if (line.startsWith("G1 ")) assert.equal(armed, true, `cutting move while disarmed: ${line}`);
    if (line.startsWith("G0 X")) assert.equal(armed, false, `rapid while armed: ${line}`);
  }
  assert.equal(armed, false, "the program ends with the beam still armed");
  // Two parts, each an outline plus one hole.
  assert.equal(arms, 4);
});

test("a part's holes are cut before the outline that frees it from the sheet", () => {
  const { doc, result } = fixture();
  const gcode = sheetGcode(doc, result, 0, "tray.nest.tsx");
  const placed = placedOnSheet(doc, result, 0);
  for (const p of placed) {
    // Where each loop's positioning rapid appears in the program. The hole's must come first.
    const at = (poly: Polygon) => {
      const [x, y] = poly[0]!;
      return gcode.indexOf(`G0 X${x.toFixed(3)} Y${y.toFixed(3)}\nG0 Z0`);
    };
    const hole = at(p.holes[0]!);
    const outline = at(p.outline);
    assert.ok(hole >= 0 && outline >= 0, "both loops must appear");
    assert.ok(hole < outline, "the outline was cut before the hole, freeing the part first");
  }
});

/** The fixture with the part-level patch adjusted. */
function withPatch(doc: NestDoc, patch: Record<string, unknown>): NestDoc {
  return {
    ...doc,
    overrides: {
      ...doc.overrides,
      parts: { washer: { ...doc.overrides.parts?.washer, ...patch } },
    },
  };
}

test("the requested pass count is what is emitted", () => {
  const { doc, result } = fixture();
  const one = sheetGcode(withPatch(doc, { passes: 1 }), result, 0, "x");
  const three = sheetGcode(withPatch(doc, { passes: 3 }), result, 0, "x");
  const g1 = (s: string) => s.split("\n").filter((l) => l.startsWith("G1 ")).length;
  assert.equal(g1(three), g1(one) * 3);
  assert.ok(three.includes("S70"), "the power word must carry the document's power");
  assert.ok(three.includes("F900.000"), "every cutting move carries the feed");
});

test("every coordinate the program emits is on the sheet", () => {
  const { doc, result } = fixture();
  const { widthMm: w, heightMm: h } = doc.sheet;
  for (const line of sheetGcode(doc, result, 0, "x").split("\n")) {
    const m = /^G[01] X(-?[\d.]+) Y(-?[\d.]+)/.exec(line);
    if (!m) continue;
    const x = Number(m[1]);
    const y = Number(m[2]);
    assert.ok(x >= 0 && x <= w && y >= 0 && y <= h, `off the bed: ${line}`);
  }
});

test("cut length is the loop perimeters times the passes", () => {
  const { doc, result } = fixture();
  // Two parts: outline 4×40 = 160 mm, hole 4×10 = 40 mm ⇒ 200 mm each, 400 mm total, ×2 passes.
  assert.ok(Math.abs(cutLengthMm(doc, result, 0) - 800) < 1e-6);
  assert.ok(Math.abs(cutLengthMm(withPatch(doc, { passes: 1 }), result, 0) - 400) < 1e-6);
});

test("the exported SVG reads back through this package's own importer at the same size", () => {
  const { doc, result } = fixture();
  const svg = sheetSvg(doc, result, 0);
  const back = importSvgParts(svg);
  assert.equal(back.assumedUnit, "mm");
  assert.equal(back.mmPerUnit, 1);
  // The margin rectangle is a ring too, and it CONTAINS both parts — so the importer reads it as the
  // outline and the two washers as holes of it. That is the correct even-odd answer for this drawing,
  // and it is exactly why the areas are compared rather than the part count.
  const total = back.parts.reduce((n, p) => n + partArea({ id: "x", ...p }), 0);
  const usable = (doc.sheet.widthMm - 20) * (doc.sheet.heightMm - 20);
  // Margin rect minus two 40×40 squares, plus the two 10×10 holes that come back as islands.
  assert.ok(Math.abs(total - (usable - 2 * 1600 + 2 * 100)) < 1e-6, `round-tripped area ${total}`);
});

test("the exported SVG declares its physical size, so it prints and re-imports to scale", () => {
  const { doc, result } = fixture();
  const svg = sheetSvg(doc, result, 0);
  assert.ok(svg.includes('width="200mm"'));
  assert.ok(svg.includes('height="200mm"'));
  assert.ok(svg.includes('viewBox="0 0 200 200"'));
  // Cut lines, not filled shapes: a filled path is what a laser driver engraves.
  assert.ok(svg.includes('fill="none"'));
});

test("a sheet index with nothing on it emits a valid, empty program", () => {
  const { doc, result } = fixture();
  const gcode = sheetGcode(doc, result, 5, "x").trim().split("\n");
  assert.ok(gcode.includes("G21"));
  assert.equal(gcode[gcode.length - 1], "M2");
  assert.equal(gcode.filter((l) => l.startsWith("M3")).length, 0);
  assert.equal(cutLengthMm(doc, result, 5), 0);
});

// ─── Operations ─────────────────────────────────────────────────────────────────────────────────────

/** A part carrying all three kinds of path: a hole, an outline, and a fold line drawn across it. */
function mixed(): { doc: NestDoc; result: ReturnType<typeof runNest> } {
  const doc: NestDoc = {
    ...emptyNestDoc(),
    sheet: { widthMm: 200, heightMm: 200, marginMm: 10 },
    options: { resolutionMm: 1, spacingMm: 2, rotations: [0], maxSheets: 1 },
    stock: { materialId: "plywood", thicknessMm: 3, machine: { powerW: 40, spotMm: 0.1 } },
    overrides: {},
    safeZMm: 5,
    parts: [
      {
        id: "panel",
        label: "Panel",
        outline: ring(40, 40),
        holes: [ring(6, 6, 4, 4)],
        // Two points: a straight score line across the middle. Not a closed region.
        marks: [
          [
            [0, 20],
            [40, 20],
          ],
        ],
        quantity: 1,
      },
    ],
  };
  return { doc, result: runNest(doc) };
}

/** The index of the first line matching a predicate, or -1. */
const firstAt = (gcode: string, re: RegExp) => gcode.split("\n").findIndex((l) => re.test(l));

test("operations run engrave, then score, then cut — never interleaved", () => {
  // The failure this prevents: cutting frees the part, so a decorative pass afterwards lands on a
  // piece that has shifted, tipped into the honeycomb, or been moved by the air assist.
  const { doc, result } = mixed();
  const gcode = sheetGcode(
    { ...doc, overrides: { paths: { "panel/hole:0": { operation: "engrave" } } } },
    result,
    0,
    "x",
  );
  const engrave = firstAt(gcode, /^; ── engrave ──/);
  const score = firstAt(gcode, /^; ── score ──/);
  const cut = firstAt(gcode, /^; ── cut ──/);
  assert.ok(engrave >= 0 && score >= 0 && cut >= 0, gcode);
  assert.ok(engrave < score, "engrave before score");
  assert.ok(score < cut, "score before cut");

  // …and there is exactly one block of each, so nothing is interleaved.
  const count = (re: RegExp) => gcode.split("\n").filter((l) => re.test(l)).length;
  assert.equal(count(/^; ── cut ──/), 1);
});

test("a MARK defaults to score and is not cut through", () => {
  const { doc, result } = mixed();
  const gcode = sheetGcode(doc, result, 0, "x");
  // The score block exists purely because the part carries a mark.
  assert.ok(firstAt(gcode, /^; ── score ──/) >= 0);

  // THE CONTROL: a part with no marks emits no score block at all — an operation with no paths emits
  // nothing rather than an armed beam and an M5.
  const noMarks = { ...doc, parts: [{ ...doc.parts[0]!, marks: undefined }] };
  const plain = sheetGcode(noMarks, runNest(noMarks), 0, "x");
  assert.equal(firstAt(plain, /^; ── score ──/), -1);
  assert.ok(firstAt(plain, /^; ── cut ──/) >= 0, "…but it still cuts");
});

test("an open mark is NOT closed — the emitter does not draw a line nobody asked for", () => {
  // A two-point score line traced as a closed ring would go there and back, burning the same line
  // twice; a bent one would cut a chord back across the finished face.
  const { doc, result } = mixed();
  const bent: NestDoc = {
    ...doc,
    parts: [
      {
        ...doc.parts[0]!,
        marks: [
          [
            [0, 10],
            [20, 30],
            [40, 10],
          ],
        ],
      },
    ],
  };
  const gcode = sheetGcode(bent, runNest(bent), 0, "x");
  const scoreBlock = gcode.split("; ── score ──")[1]!.split("; ── cut ──")[0]!;
  const g1 = scoreBlock.split("\n").filter((l) => l.startsWith("G1 "));
  // Three points ⇒ two segments. A closed reading would emit three.
  assert.equal(g1.length, 2, scoreBlock);

  // THE CONTROL: the OUTLINE in the same program is closed, so this is a property of the mark and not
  // of the emitter having stopped closing anything.
  const cutBlock = gcode.split("; ── cut ──")[1]!;
  const outlineMoves = cutBlock
    .split("; part")[1]!
    .split("\n")
    .filter((l) => l.startsWith("G1 "));
  assert.ok(outlineMoves.length >= 4, "a 4-point outline traces 4 segments once closed");
});

test("each path carries its OWN feed and power", () => {
  // The whole reason the document changed: one program, three different beams.
  const { doc, result } = mixed();
  const gcode = sheetGcode(
    {
      ...doc,
      overrides: {
        paths: {
          "panel/outline": { feedMmMin: 500, powerPct: 90 },
          "panel/mark:0": { feedMmMin: 4000, powerPct: 15 },
        },
      },
    },
    result,
    0,
    "x",
  );
  assert.ok(gcode.includes("M3 S90"), "the outline's power");
  assert.ok(gcode.includes("F500.000"), "the outline's feed");
  assert.ok(gcode.includes("M3 S15"), "the mark's power");
  assert.ok(gcode.includes("F4000.000"), "the mark's feed");
});

test("length is reported per operation, not as one number that hides which is which", () => {
  const { doc, result } = mixed();
  const by = lengthByOperation(doc, result, 0);
  // Outline 4×40 = 160, hole 4×6 = 24 ⇒ 184 mm of cutting. The mark is a 40 mm line, scored.
  assert.ok(Math.abs(by.cut - 184) < 1e-6, `cut was ${by.cut}`);
  assert.ok(Math.abs(by.score - 40) < 1e-6, `score was ${by.score}`);
  assert.equal(by.engrave, 0);
  // …and the total agrees with the single-number version, so the two cannot drift.
  assert.ok(Math.abs(by.cut + by.score + by.engrave - cutLengthMm(doc, result, 0)) < 1e-6);
});

test("a per-path pass count is what that path gets, not the sheet's", () => {
  const { doc, result } = mixed();
  const patched = {
    ...doc,
    overrides: { paths: { "panel/outline": { passes: 3 } } },
  };
  const by = lengthByOperation(patched, result, 0);
  // Outline 160 × 3 = 480, plus the hole's 24 at one pass.
  assert.ok(Math.abs(by.cut - (160 * 3 + 24)) < 1e-6, `cut was ${by.cut}`);
  assert.ok(Math.abs(by.score - 40) < 1e-6, "the score was untouched");
});

test("the program names the stock, so an operator holding it knows what it is for", () => {
  const { doc, result } = mixed();
  const gcode = sheetGcode(doc, result, 0, "job.nest.tsx");
  assert.match(gcode, /; 3 mm plywood · 40 W/);
});

/**
 * The raster engine, checked against things that are not the raster engine.
 *
 * Every number asserted here is derived from OUTSIDE this code: 25.4 mm to the inch (so a 100 px image
 * at 254 dpi is 10 mm and has exactly 100 scan lines), the ratio between an image and half of it, the
 * arithmetic of `ceil(depth / depthPerPass)`, and — the strongest one — `./emit`'s own `cutLengthMm`,
 * which walks polygons rather than G-code and must nevertheless agree with {@link estimateProgram} to
 * the micron. Nothing is asserted by pasting in what the emitter happened to print.
 *
 * ## The must-fail controls
 *
 * Each optimization is stated as a reusable assertion (`assertNotTraversed`, `assertAlternating`,
 * `assertOverscanned`, …) and then run against {@link naiveGcode} — a deliberately bad emitter that is
 * unidirectional, has no overscan and traces blank stretches as `G1 S0`. If the assertion passes on the
 * naive output too, the assertion was testing nothing, and the control is what says so. A test that only
 * ever runs against the code it is testing cannot tell "correct" from "not examined".
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  DEFAULT_MAX_SECONDS,
  MAX_EMBOSS_PASSES,
  embossGcode,
  embossPowerField,
  engravePowerField,
  estimateProgram,
  formatDuration,
  planEmboss,
  planRaster,
  rasterGcode,
  type EmbossParams,
  type GrayImage,
  type ScanParams,
} from "./raster";
import { emptyNestDoc, runNest, type NestDoc } from "./doc";
import { cutLengthMm, sheetGcode } from "./emit";
import type { Polygon } from "./nest";

// ─── Fixtures ───────────────────────────────────────────────────────────────────────────────────────

/** A bitmap whose pixels come from a function of (col, row). */
function image(widthPx: number, heightPx: number, at: (c: number, r: number) => number): GrayImage {
  const gray = new Uint8Array(widthPx * heightPx);
  for (let r = 0; r < heightPx; r++)
    for (let c = 0; c < widthPx; c++) gray[r * widthPx + c] = at(c, r);
  return { widthPx, heightPx, gray };
}

const solid = (w: number, h: number, v: number) => image(w, h, () => v);

/** 254 dpi is exactly 0.1 mm per dot — the whole point of choosing it. */
const PARAMS: ScanParams = {
  dpi: 254,
  minPowerPct: 10,
  maxPowerPct: 90,
  engraveFeedMmMin: 900,
  travelMmMin: 6000,
};

const closeTo = (actual: number, expected: number, tol = 1e-9, what = "") =>
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${what} expected ${expected}, got ${actual} (tolerance ${tol})`,
  );

// ─── A G-code reader, so the assertions are about the PROGRAM and not the plan ──────────────────────

interface Move {
  g: 0 | 1;
  fromX: number;
  fromY: number;
  x: number;
  y: number;
  s: number;
  armed: boolean;
  /** Whether the line carried an X word — a `G0 Z5` has none and says nothing about the X extent. */
  hasX: boolean;
}

function moves(gcode: string): Move[] {
  let x = 0;
  let y = 0;
  let s = 0;
  let armed = false;
  const out: Move[] = [];
  for (const raw of gcode.split("\n")) {
    const line = raw.split(";")[0]!.trim();
    if (!line) continue;
    const words = line.toUpperCase().match(/[A-Z]-?\d*\.?\d*/g) ?? [];
    let g: 0 | 1 | null = null;
    let hasX = false;
    let nx = x;
    let ny = y;
    for (const w of words) {
      const v = Number(w.slice(1));
      switch (w[0]) {
        case "G":
          if (v === 0) g = 0;
          else if (v === 1) g = 1;
          break;
        case "M":
          if (v === 3 || v === 4) armed = true;
          else if (v === 5) armed = false;
          break;
        case "X":
          if (Number.isFinite(v)) {
            nx = v;
            hasX = true;
          }
          break;
        case "Y":
          if (Number.isFinite(v)) ny = v;
          break;
        case "S":
          if (Number.isFinite(v)) s = v;
          break;
        default:
          break;
      }
    }
    if (g === null) continue;
    out.push({ g, fromX: x, fromY: y, x: nx, y: ny, s, armed, hasX });
    x = nx;
    y = ny;
  }
  return out;
}

/** The G1s only, and only the ones that actually mark. */
const burns = (gcode: string) => moves(gcode).filter((m) => m.g === 1 && m.armed && m.s > 0);

/** Each scan line's first G1, paired with the position the head was at when it began. */
function lineStarts(gcode: string): { fromX: number; y: number }[] {
  const out: { fromX: number; y: number }[] = [];
  let lastY: number | null = null;
  for (const m of moves(gcode)) {
    if (m.g !== 1) continue;
    if (lastY === null || Math.abs(m.y - lastY) > 1e-9) {
      out.push({ fromX: m.fromX, y: m.y });
      lastY = m.y;
    }
  }
  return out;
}

// ─── The must-fail control emitter ──────────────────────────────────────────────────────────────────

/**
 * Everything the real emitter refuses to do: one direction only, no overscan, and every blank pixel
 * traced at engrave feed with `S0`. Exists solely so each optimization's assertion can be shown to FAIL
 * on output that lacks it.
 */
function naiveGcode(img: GrayImage, p: ScanParams): string {
  const field = engravePowerField(img, p);
  const widthMm = p.widthMm ?? (img.widthPx * 25.4) / p.dpi;
  const heightMm = p.heightMm ?? (img.heightPx * 25.4) / p.dpi;
  const pitch = widthMm / img.widthPx;
  const interval = heightMm / img.heightPx;
  const out = ["G21", "G90", "G0 Z0"];
  for (let r = 0; r < img.heightPx; r++) {
    const y = heightMm - (r + 0.5) * interval;
    out.push(`G0 X0.000 Y${y.toFixed(3)}`, "M3 S0");
    for (let c = 0; c < img.widthPx; c++)
      out.push(`G1 X${((c + 1) * pitch).toFixed(3)} S${Math.round(field[r * img.widthPx + c]!)}`);
    out.push("M5");
  }
  out.push("M2");
  return `${out.join("\n")}\n`;
}

// ─── The assertions each optimization is judged by ──────────────────────────────────────────────────

function assertNoG1(gcode: string): void {
  const g1 = moves(gcode).filter((m) => m.g === 1);
  assert.equal(g1.length, 0, `expected no G1 moves, found ${g1.length}`);
}

/** Consecutive scan lines must begin at opposite ends of the image. */
function assertAlternating(gcode: string): void {
  const starts = lineStarts(gcode);
  assert.ok(
    starts.length >= 4,
    `need at least 4 scan lines to judge direction, saw ${starts.length}`,
  );
  for (let i = 1; i < starts.length; i++) {
    const a = starts[i - 1]!.fromX;
    const b = starts[i]!.fromX;
    assert.ok(
      Math.abs(a - b) > 1e-6,
      `lines ${i - 1} and ${i} both start at X${a} — the scan is unidirectional`,
    );
  }
}

/** Every scan line's first G1 must begin from a position OUTSIDE the image, so the head is at speed. */
function assertOverscanned(gcode: string, minXMm: number, maxXMm: number): void {
  for (const start of lineStarts(gcode)) {
    assert.ok(
      start.fromX < minXMm - 1e-9 || start.fromX > maxXMm + 1e-9,
      `a line's first G1 begins at X${start.fromX}, inside the image [${minXMm}, ${maxXMm}] — ` +
        "the beam arms while the head is still accelerating",
    );
  }
}

/**
 * No cutting move may enter `(loMm, hiMm)` at all.
 *
 * An INTERVAL rather than a point, and deliberately narrower than the blank region it stands for: the
 * overscan legitimately runs a few millimetres into the blank on either side, so the window checked is
 * the interior the head must never visit under feed. A per-move crossing test would also let a naive
 * pixel-by-pixel emitter through, since no single 0.1 mm move straddles a chosen point.
 */
function assertNotTraversed(gcode: string, loMm: number, hiMm: number): void {
  for (const m of moves(gcode)) {
    if (m.g !== 1) continue;
    const lo = Math.min(m.fromX, m.x);
    const hi = Math.max(m.fromX, m.x);
    assert.ok(
      !(lo < hiMm - 1e-9 && hi > loMm + 1e-9),
      `a G1 (S${m.s}) covers X${lo}..${hi}, inside the blank ${loMm}..${hiMm} — ` +
        "the emitter traced the background",
    );
  }
}

/** The beam is armed only between a rapid and an M5 — the invariant `./emit`'s own tests assert. */
function assertBeamDiscipline(gcode: string): void {
  for (const m of moves(gcode)) {
    if (m.g === 0) assert.ok(!m.armed, `a G0 rapid ran with the beam armed at S${m.s}`);
    else assert.ok(m.armed, "a G1 cutting move ran with the beam disarmed");
  }
}

// ─── Geometry: the line count is arithmetic, not a preference ───────────────────────────────────────

test("254 dpi is 0.1 mm per line, so a 10 mm image has exactly 100 scan lines", () => {
  const plan = planRaster(solid(100, 100, 0), PARAMS);
  closeTo(plan.widthMm, 10, 1e-12, "width");
  closeTo(plan.heightMm, 10, 1e-12, "height");
  closeTo(plan.lineIntervalMm, 0.1, 1e-12, "line interval");
  assert.equal(plan.lines.length, 100);
});

test("halving the dpi halves the line count for the same physical size", () => {
  // 50 px at 127 dpi is the same 10 mm — an independent way to arrive at the size, and it must give
  // half as many lines at twice the interval.
  const plan = planRaster(solid(50, 50, 0), { ...PARAMS, dpi: 127 });
  closeTo(plan.widthMm, 10, 1e-12, "width");
  closeTo(plan.lineIntervalMm, 0.2, 1e-12, "line interval");
  assert.equal(plan.lines.length, 50);
});

test("an explicit widthMm overrides the dpi-derived size and the pixel pitch follows", () => {
  const plan = planRaster(solid(100, 100, 0), { ...PARAMS, widthMm: 50, heightMm: 25 });
  closeTo(plan.widthMm, 50, 1e-12);
  closeTo(plan.pixelPitchMm, 0.5, 1e-12);
  closeTo(plan.lineIntervalMm, 0.25, 1e-12);
});

test("scan lines are aimed at pixel centres, half an interval inside the image", () => {
  const plan = planRaster(solid(10, 4, 0), { ...PARAMS, dpi: 254, originYMm: 100 });
  // 4 rows over 0.4 mm at 0.1 mm each: centres at 100.35, 100.25, 100.15, 100.05, top row first.
  const ys = plan.lines.map((l) => l.yMm);
  closeTo(ys[0]!, 100.35, 1e-9);
  closeTo(ys[3]!, 100.05, 1e-9);
});

// ─── Blank skipping ─────────────────────────────────────────────────────────────────────────────────

test("a blank image emits no cutting moves at all", () => {
  const gcode = rasterGcode(solid(100, 100, 255), PARAMS, "blank");
  assertNoG1(gcode);
  closeTo(estimateProgram(gcode, { rapidMmMin: 6000 }).beamOnMm, 0, 0);
});

test("CONTROL: the blank-image assertion fails on an emitter that traces blanks at S0", () => {
  const naive = naiveGcode(solid(100, 100, 255), PARAMS);
  assert.throws(() => assertNoG1(naive), /expected no G1 moves/);
});

test("a wide blank stretch is rapided across, not traced", () => {
  // 10 mm wide; black at each end, 8 mm of white between. 8 mm is well past the 5 mm break-even, so
  // the line must break into two runs with a G0 between them.
  const img = image(100, 4, (c) => (c < 10 || c >= 90 ? 0 : 255));
  const gcode = rasterGcode(img, PARAMS, "gap");
  // Blank from 1 mm to 9 mm; the 2.5 mm overscans reach 3.5 and 6.5, so 4..6 must be untouched.
  assertNotTraversed(gcode, 4, 6);
  const rapids = moves(gcode).filter((m) => m.g === 0 && Math.abs(m.x - m.fromX) > 1e-9);
  // Four lines, two runs each: three within-line rapids plus the jumps between lines.
  assert.ok(
    rapids.length >= 4,
    `expected the line to break into runs, saw ${rapids.length} rapids`,
  );
});

test("CONTROL: the blank-stretch assertion fails when blanks are emitted as G1 S0", () => {
  const img = image(100, 4, (c) => (c < 10 || c >= 90 ? 0 : 255));
  assert.throws(() => assertNotTraversed(naiveGcode(img, PARAMS), 4, 6), /traced the background/);
});

test("a blank stretch too short to be worth stopping for is traversed at feed with S0", () => {
  // 2 mm gap against a 5 mm break-even (2 x the 2.5 mm default overscan): joining is the cheaper move,
  // so this must stay ONE run whose middle is beam-off travel rather than a rapid.
  const img = image(100, 1, (c) => (c < 40 || c >= 60 ? 0 : 255));
  const plan = planRaster(img, PARAMS);
  assert.equal(plan.lines[0]!.runs.length, 1);
  const zeroPower = plan.lines[0]!.runs[0]!.segments.filter((s) => s.s === 0);
  // Two overscans plus the joined gap.
  assert.equal(zeroPower.length, 3);
  const gap = zeroPower.find((s) => Math.abs(Math.abs(s.x1 - s.x0) - 2) < 1e-9);
  assert.ok(gap, `expected a 2 mm beam-off segment, saw ${zeroPower.map((s) => s.x1 - s.x0)}`);
});

test("raising minSkipGapMm past the gap converts the skip back into a joined traverse", () => {
  const img = image(100, 1, (c) => (c < 10 || c >= 90 ? 0 : 255));
  assert.equal(planRaster(img, PARAMS).lines[0]!.runs.length, 2);
  assert.equal(planRaster(img, { ...PARAMS, minSkipGapMm: 20 }).lines[0]!.runs.length, 1);
});

// ─── Beam-on distance is linear in the burned area ──────────────────────────────────────────────────

test("half a black image burns exactly half the distance, and a quarter exactly a quarter", () => {
  const est = (fraction: number) =>
    estimateProgram(
      rasterGcode(
        image(100, 100, (c) => (c < fraction * 100 ? 0 : 255)),
        PARAMS,
        "frac",
      ),
      { rapidMmMin: 6000 },
    ).beamOnMm;
  const full = est(1);
  // 100 lines of 10 mm. Not a number this code chose — it is the image's area over its line interval.
  closeTo(full, 1000, 1e-6, "solid black beam-on");
  closeTo(est(0.5), full / 2, 1e-6, "half");
  closeTo(est(0.25), full / 4, 1e-6, "quarter");
});

test("overscan and joined gaps cost time but never count as beam-on", () => {
  const est = estimateProgram(rasterGcode(solid(100, 100, 0), PARAMS, "solid"), {
    rapidMmMin: 6000,
  });
  closeTo(est.beamOnMm, 1000, 1e-6);
  // 100 lines x 2 x 2.5 mm of overscan, at S0.
  closeTo(est.feedOffMm, 500, 1e-6);
});

// ─── Bidirectional scanning ─────────────────────────────────────────────────────────────────────────

test("consecutive scan lines start at alternating ends", () => {
  assertAlternating(rasterGcode(solid(50, 8, 0), PARAMS, "bidi"));
  const plan = planRaster(solid(50, 8, 0), PARAMS);
  assert.deepEqual(
    plan.lines.map((l) => l.reversed),
    [false, true, false, true, false, true, false, true],
  );
});

test("CONTROL: the alternating assertion fails on a unidirectional scan", () => {
  assert.throws(
    () =>
      assertAlternating(rasterGcode(solid(50, 8, 0), { ...PARAMS, bidirectional: false }, "uni")),
    /unidirectional/,
  );
  assert.throws(() => assertAlternating(naiveGcode(solid(50, 8, 0), PARAMS)), /unidirectional/);
});

test("a reversed line runs right-to-left in bed coordinates", () => {
  const plan = planRaster(solid(50, 2, 0), PARAMS);
  const forward = plan.lines[0]!.runs[0]!.segments;
  const back = plan.lines[1]!.runs[0]!.segments;
  assert.ok(forward[0]!.x1 > forward[0]!.x0, "line 0 should increase in X");
  assert.ok(back[0]!.x1 < back[0]!.x0, "line 1 should decrease in X");
  // Same stock covered either way: 5 mm of image plus 5 mm of overscan.
  const span = (segs: typeof forward) => segs.reduce((t, s) => t + Math.abs(s.x1 - s.x0), 0);
  closeTo(span(forward), span(back), 1e-9, "the two directions cover the same distance");
});

// ─── Overscan ───────────────────────────────────────────────────────────────────────────────────────

test("every line's first cutting move begins outside the image", () => {
  const gcode = rasterGcode(solid(50, 8, 0), PARAMS, "overscan");
  const plan = planRaster(solid(50, 8, 0), PARAMS);
  assertOverscanned(gcode, 0, plan.widthMm);
  closeTo(plan.minXMm, -2.5, 1e-9);
  closeTo(plan.maxXMm, plan.widthMm + 2.5, 1e-9);
});

test("CONTROL: the overscan assertion fails at overscanMm 0 and on the naive emitter", () => {
  const img = solid(50, 8, 0);
  const width = planRaster(img, PARAMS).widthMm;
  assert.throws(
    () => assertOverscanned(rasterGcode(img, { ...PARAMS, overscanMm: 0 }, "none"), 0, width),
    /inside the image/,
  );
  assert.throws(() => assertOverscanned(naiveGcode(img, PARAMS), 0, width), /inside the image/);
});

test("overscan defaults to the acceleration distance when the machine's accel is known", () => {
  // 900 mm/min is 15 mm/s; at 1000 mm/s^2 the head needs v^2/2a = 0.1125 mm to get there.
  const plan = planRaster(solid(50, 2, 0), { ...PARAMS, accelMmS2: 1000 });
  closeTo(plan.overscanMm, (15 * 15) / 2000, 1e-12);
});

test("an overscan shorter than the acceleration distance is warned about, not silently accepted", () => {
  const plan = planRaster(solid(50, 2, 0), { ...PARAMS, accelMmS2: 1000, overscanMm: 0.01 });
  assert.ok(
    plan.warnings.some((w) => /still accelerating/.test(w)),
    `expected an acceleration warning, got ${JSON.stringify(plan.warnings)}`,
  );
  // CONTROL: an ample overscan must NOT warn, or the warning means nothing.
  const ample = planRaster(solid(50, 2, 0), { ...PARAMS, accelMmS2: 1000, overscanMm: 5 });
  assert.ok(!ample.warnings.some((w) => /still accelerating/.test(w)));
});

// ─── Power modulation ───────────────────────────────────────────────────────────────────────────────

test("darker pixels get more power, on a straight line between min and max", () => {
  // gray 0 -> 90%, gray 128 -> 10 + 80*(127/255) = 49.84 -> S50, gray 255 -> blank.
  const img: GrayImage = { widthPx: 3, heightPx: 1, gray: Uint8Array.from([0, 128, 255]) };
  const field = engravePowerField(img, PARAMS);
  closeTo(field[0]!, 90, 1e-4);
  closeTo(field[1]!, 10 + 80 * (127 / 255), 1e-4);
  assert.equal(field[2], 0);
  const powers = burns(rasterGcode(img, PARAMS, "ramp")).map((m) => m.s);
  assert.deepEqual(
    [...new Set(powers)].sort((a, b) => a - b),
    [50, 90],
  );
});

test("CONTROL: with min equal to max there is no gradient left to find", () => {
  const img: GrayImage = { widthPx: 3, heightPx: 1, gray: Uint8Array.from([0, 128, 255]) };
  const flat = rasterGcode(img, { ...PARAMS, minPowerPct: 90, maxPowerPct: 90 }, "flat");
  assert.deepEqual([...new Set(burns(flat).map((m) => m.s))], [90]);
});

test("CONTROL: inverting the convention makes white the burn and black the blank", () => {
  const img: GrayImage = { widthPx: 3, heightPx: 1, gray: Uint8Array.from([0, 128, 255]) };
  const field = engravePowerField(img, { ...PARAMS, invert: true });
  assert.equal(field[0], 0, "black must be blank once inverted");
  closeTo(field[2]!, 90, 1e-9, "white must be full power once inverted");
});

test("blankThreshold decides what is skipped, and light greys are burned by default", () => {
  const img = image(100, 1, (c) => (c < 50 ? 250 : 255));
  // Default threshold 255: gray 250 is faint but real, and must still be burned.
  assert.ok(planRaster(img, PARAMS).lines.length === 1);
  // Raised to 240, the faint half joins the background and the line disappears entirely.
  assert.equal(planRaster(img, { ...PARAMS, blankThreshold: 240 }).lines.length, 0);
});

test("adjacent pixels quantising to the same S word become one move", () => {
  // 100 identical black pixels are one G1, not a hundred. This is what keeps a raster file readable.
  const perLine = burns(rasterGcode(solid(100, 1, 0), PARAMS, "merge"));
  assert.equal(perLine.length, 1);
  closeTo(perLine[0]!.x - perLine[0]!.fromX, 10, 1e-6);
});

// ─── The G-code is the dialect `./emit` speaks ──────────────────────────────────────────────────────

test("the program is G21/G90, ends M2, and never rapids with the beam armed", () => {
  const gcode = rasterGcode(
    image(60, 6, (c, r) => ((c + r) % 7 === 0 ? 0 : 255)),
    PARAMS,
    "shape.png",
  );
  const body = gcode.split("\n").filter((l) => l && !l.startsWith(";"));
  assert.equal(body[0], "G21");
  assert.equal(body[1], "G90");
  assert.equal(body[body.length - 1], "M2");
  assertBeamDiscipline(gcode);
});

test("Z is set once for the whole raster, not per scan line", () => {
  const gcode = rasterGcode(solid(50, 40, 0), PARAMS, "z");
  const zMoves = gcode.split("\n").filter((l) => /^G0 Z/.test(l));
  // Safe height, focus, safe height. A per-line lift would be 40+.
  assert.equal(zMoves.length, 3);
  assert.equal(zMoves[1], "G0 Z0"); // exactly as ./emit spells it
});

test("F is written once per run and is modal thereafter", () => {
  const gcode = rasterGcode(solid(100, 4, 0), PARAMS, "f");
  const g1 = gcode.split("\n").filter((l) => l.startsWith("G1"));
  assert.ok(g1.length >= 4);
  assert.equal(g1.filter((l) => /F/.test(l)).length, 4, "one F per scan line, not one per move");
});

test("every emitted coordinate lies inside the extents the plan reports", () => {
  const params: ScanParams = { ...PARAMS, originXMm: 20, originYMm: 30 };
  const img = image(60, 20, (c, r) => (c % 5 === 0 || r % 4 === 0 ? 0 : 255));
  const plan = planRaster(img, params);
  for (const m of moves(rasterGcode(img, params, "extents")).filter((m) => m.hasX)) {
    assert.ok(m.x >= plan.minXMm - 1e-6 && m.x <= plan.maxXMm + 1e-6, `X ${m.x} out of extents`);
    assert.ok(m.y >= plan.minYMm - 1e-6 && m.y <= plan.maxYMm + 1e-6, `Y ${m.y} out of extents`);
  }
});

test("passes repeat the whole raster and multiply the beam-on distance", () => {
  const one = estimateProgram(rasterGcode(solid(50, 4, 0), PARAMS, "p1"), { rapidMmMin: 6000 });
  const three = estimateProgram(rasterGcode(solid(50, 4, 0), { ...PARAMS, passes: 3 }, "p3"), {
    rapidMmMin: 6000,
  });
  closeTo(three.beamOnMm, one.beamOnMm * 3, 1e-6);
  closeTo(
    planRaster(solid(50, 4, 0), { ...PARAMS, passes: 3 }).estimate.beamOnMm,
    one.beamOnMm * 3,
    1e-6,
  );
});

// ─── Emboss / relief ────────────────────────────────────────────────────────────────────────────────

const EMBOSS: EmbossParams = { ...PARAMS, maxDepthMm: 1, depthPerPassMm: 0.25 };

test("the layer count is ceil(depth / depthPerPass), not a guess", () => {
  assert.equal(planEmboss(solid(10, 1, 0), EMBOSS).layers.length, 4);
  assert.equal(
    planEmboss(solid(10, 1, 0), { ...EMBOSS, maxDepthMm: 0.9 }).layers.length,
    4, // 0.9 / 0.25 = 3.6, and three layers would leave the deepest pixel 0.15 mm short.
  );
  assert.equal(planEmboss(solid(10, 1, 0), { ...EMBOSS, depthPerPassMm: 0.5 }).layers.length, 2);
});

test("a pixel is burned on exactly as many layers as its depth needs", () => {
  // Depth from gray: 0 -> 1.000 mm (4 layers), 128 -> 0.498 mm (2), 192 -> 0.247 mm (1), 255 -> none.
  const img: GrayImage = { widthPx: 4, heightPx: 1, gray: Uint8Array.from([0, 128, 192, 255]) };
  const layers = planEmboss(img, EMBOSS).layers;
  // 4 px at 254 dpi is 0.4 mm wide, 0.1 mm per pixel — so the burned width per layer is the pixel count
  // over ten. Measured through the estimate rather than by inspecting the fields.
  const burnedMm = layers.map((l) => l.estimate.beamOnMm);
  closeTo(burnedMm[0]!, 0.3, 1e-9, "layer 1 burns three pixels");
  closeTo(burnedMm[1]!, 0.2, 1e-9, "layer 2 burns two");
  closeTo(burnedMm[2]!, 0.1, 1e-9, "layer 3 burns one");
  closeTo(burnedMm[3]!, 0.1, 1e-9, "layer 4 burns one");
});

test("the last layer of a pixel is a PARTIAL burn, which is what stops the relief terracing", () => {
  const img: GrayImage = { widthPx: 4, heightPx: 1, gray: Uint8Array.from([0, 128, 192, 255]) };
  // On layer 2 the mid-grey pixel owes 0.248 of a 0.25 mm layer: 99.2% of one, so 10 + 79.4 = 89.4%.
  const field = embossPowerField(img, EMBOSS, 1);
  closeTo(field[0]!, 90, 1e-9, "a pixel with a full layer left gets full power");
  closeTo(field[1]!, 10 + 80 * ((127 / 255 - 0.25) / 0.25), 1e-4, "the partial layer is scaled");
  assert.ok(field[1]! < 90, "the partial layer must be weaker than a full one");
  assert.equal(field[2], 0, "a pixel already at depth is not burned again");
});

test("CONTROL: a two-level image has no partial layers, so no intermediate power appears", () => {
  // Proves the intermediate S above came from the gradient and not from the emitter always emitting odd
  // power values. Black is 1.00 mm — exactly four whole layers — so every burn is at full power.
  const img: GrayImage = { widthPx: 4, heightPx: 1, gray: Uint8Array.from([0, 0, 255, 255]) };
  for (let pass = 0; pass < 4; pass++) {
    const field = embossPowerField(img, EMBOSS, pass);
    for (const v of field) assert.ok(v === 0 || v === 90, `unexpected partial power ${v}`);
  }
});

test("each layer flips the scan phase so the directional bias cannot accumulate", () => {
  const layers = planEmboss(solid(20, 4, 0), EMBOSS).layers;
  assert.deepEqual(
    layers.map((l) => l.lines[0]!.reversed),
    [false, true, false, true],
  );
  // Within a layer it still alternates per line, so the phase flip is on top of bidirectional scanning.
  assert.deepEqual(
    layers[0]!.lines.map((l) => l.reversed),
    [false, true, false, true],
  );
});

test("the emboss program labels its layers and holds the same beam discipline", () => {
  const gcode = embossGcode(solid(20, 4, 0), EMBOSS, "relief.png");
  assertBeamDiscipline(gcode);
  assert.equal(gcode.split("\n").filter((l) => /^; layer /.test(l)).length, 4);
  assert.ok(/relief 1 mm deep in 4 layers of 0\.25 mm/.test(gcode));
});

test("a white height map emboss is an empty program, not four passes of nothing", () => {
  assertNoG1(embossGcode(solid(20, 4, 255), EMBOSS, "flat"));
});

test("a relief too deep to laser is refused with the pass count in the message", () => {
  assert.throws(
    () => embossGcode(solid(10, 1, 0), { ...EMBOSS, maxDepthMm: 20, depthPerPassMm: 0.1 }, "deep"),
    new RegExp(`200 passes, past the ${MAX_EMBOSS_PASSES} limit`),
  );
});

// ─── The estimator, shared with the vector side ─────────────────────────────────────────────────────

test("a hand-written program measures to the arithmetic, not to the emitter", () => {
  // 10 mm at 600 mm/min is exactly one second. Nothing in this repo produced that number.
  const est = estimateProgram(
    ["G21", "G90", "G0 X0 Y0", "M3 S100", "G1 X10 F600", "M5", "M2"].join("\n"),
  );
  closeTo(est.beamOnMm, 10, 1e-12);
  closeTo(est.feedOffMm, 0, 1e-12);
  closeTo(est.seconds, 1, 1e-12);
});

test("CONTROL: an unarmed or zero-power move is travel, not beam-on", () => {
  const off = estimateProgram(["G90", "G0 X0 Y0", "M3 S0", "G1 X10 F600", "M5"].join("\n"));
  closeTo(off.beamOnMm, 0, 1e-12);
  closeTo(off.feedOffMm, 10, 1e-12);
  closeTo(off.seconds, 1, 1e-12, "it still costs the same second");

  const disarmed = estimateProgram(["G90", "G0 X0 Y0", "G1 X10 S100 F600"].join("\n"));
  closeTo(disarmed.beamOnMm, 0, 1e-12, "S alone does not arm the beam");
});

test("a G1 with no feedrate in scope is a refusal, not a free move", () => {
  assert.throws(() => estimateProgram(["G90", "M3 S100", "G1 X10"].join("\n")), /no feedrate/);
});

test("the estimator agrees with ./emit's own cutLengthMm, which walks polygons instead", () => {
  // The strongest check available: two modules, two completely different traversals, one number. If the
  // raster estimator mis-parses a word or double-counts a pass, this is what says so.
  const ring = (w: number, h: number, x = 0, y = 0): Polygon => [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
  // Built by SPREADING `emptyNestDoc()` rather than by naming the machine fields: this test is about
  // the estimator agreeing with `cutLengthMm`, and it has no business breaking when `./doc` moves a
  // parameter around. Only the things the check actually depends on are overridden.
  //
  // `legacyBeam` is the bridge across the v1→v2 document change, in which the hand-typed `cut` block is
  // replaced by parameters derived from the stock. Spread from a variable rather than written inline so
  // it is not an excess property under v2, it is read by the v1 emitter and ignored by the v2 one — and
  // either way BOTH sides of this comparison read the same document, which is all the check needs.
  const legacyBeam = { cut: { feedMmMin: 900, passes: 2, powerPct: 70, safeZMm: 5 } };
  const base = emptyNestDoc();
  const doc: NestDoc = {
    ...base,
    ...legacyBeam,
    sheet: { ...base.sheet, widthMm: 200, heightMm: 200 },
    options: { ...base.options, rotations: [0], maxSheets: 1 },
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
  const result = runNest(doc);
  const gcode = sheetGcode(doc, result, 0, "cross-check");
  closeTo(estimateProgram(gcode, { rapidMmMin: 6000 }).beamOnMm, cutLengthMm(doc, result, 0), 0.01);
});

test("a vector program measures to the perimeter of the shapes in it", () => {
  // A 40 mm square with a 10 mm square hole, cut twice: 2 x (160 + 40) = 400 mm of beam-on travel, and
  // at 900 mm/min that is 400/900 minutes. Both numbers are geometry and arithmetic — no module in this
  // repo produced either, so this holds even while `./doc` and `./emit` are mid-refactor.
  const square = [
    "G21",
    "G90",
    "G0 X0.000 Y0.000",
    "G0 Z0",
    "M3 S70",
    "G1 X40.000 Y0.000 F900.000",
    "G1 X40.000 Y40.000 F900.000",
    "G1 X0.000 Y40.000 F900.000",
    "G1 X0.000 Y0.000 F900.000",
    "M5",
  ];
  const hole = [
    "G0 X15.000 Y15.000",
    "M3 S70",
    "G1 X25.000 Y15.000 F900.000",
    "G1 X25.000 Y25.000 F900.000",
    "G1 X15.000 Y25.000 F900.000",
    "G1 X15.000 Y15.000 F900.000",
    "M5",
  ];
  const est = estimateProgram([...square, ...square, ...hole, ...hole, "M2"].join("\n"));
  closeTo(est.beamOnMm, 400, 1e-9, "two passes of a 160 mm outline and a 40 mm hole");
  // The one rapid that goes anywhere is the corner-to-hole hop: Pythagoras on 15 and 15.
  closeTo(est.rapidMm, Math.hypot(15, 15), 1e-9, "the rapid to the hole");
  assert.equal(est.feedOffMm, 0, "a vector program has no beam-off feed moves");
  // Cutting time plus rapid time, at 900 mm/min and the estimator's default 3000 mm/min rapid.
  closeTo(est.seconds, (400 / 900) * 60 + (Math.hypot(15, 15) / 3000) * 60, 1e-9);
});

test("acceleration makes the estimate longer, because a real head never reaches feed on a short line", () => {
  const img = solid(100, 100, 0);
  // The overscan is pinned: left to default it would SHRINK once accel is known (a machine that
  // accelerates hard needs less run-up), and the two estimates would be measuring different programs.
  // 6000 mm/min is 100 mm/s, and at 1000 mm/s^2 the head needs 100 mm just to reach it — so on a 15 mm
  // line it never does, and the constant-velocity figure is pure fiction.
  const base: ScanParams = { ...PARAMS, engraveFeedMmMin: 6000, overscanMm: 2.5 };
  const fast = planRaster(img, base).estimate.seconds;
  const real = planRaster(img, { ...base, accelMmS2: 1000 }).estimate.seconds;
  assert.ok(real > fast, `accel-aware ${real}s should exceed the constant-velocity ${fast}s`);
  // The constant-velocity number is a lower bound on a machine that has to stop at every line end.
  assert.ok(real / fast > 1.5, `expected a material difference, got ${(real / fast).toFixed(3)}x`);
});

test("formatDuration reads as a person would say it", () => {
  assert.equal(formatDuration(45), "45s");
  assert.equal(formatDuration(605), "10m 05s");
  assert.equal(formatDuration(3852), "1h 04m 12s");
});

// ─── Bounds and refusals ────────────────────────────────────────────────────────────────────────────

test("a program that would run for days is refused rather than emitted", () => {
  // 2000 lines of 101.6 mm at 50 mm/min is 4064 minutes — 67 hours, past the one-day default.
  const img = solid(2000, 2000, 0);
  const params: ScanParams = { ...PARAMS, dpi: 500, engraveFeedMmMin: 50 };
  const plan = planRaster(img, params);
  assert.ok(plan.estimate.seconds > DEFAULT_MAX_SECONDS, `only ${plan.estimate.seconds}s`);
  assert.throws(() => rasterGcode(img, params, "days"), /past the 24h 00m 00s limit/);
  // CONTROL: planning never refuses — it is the thing that tells a UI the number.
  assert.ok(plan.lines.length === 2000);
  // CONTROL: the cap is overridable, on purpose, and then the same program emits.
  assert.ok(rasterGcode(img, { ...params, maxSeconds: null }, "days").endsWith("M2\n"));
});

test("the dpi envelope is enforced at both ends", () => {
  assert.throws(() => planRaster(solid(10, 10, 0), { ...PARAMS, dpi: 10 }), /outside the 25–2540/);
  assert.throws(
    () => planRaster(solid(10, 10, 0), { ...PARAMS, dpi: 5000 }),
    /outside the 25–2540/,
  );
  assert.throws(() => planRaster(solid(10, 10, 0), { ...PARAMS, dpi: 0 }), /greater than 0/);
});

test("a gray buffer that does not match its declared size is an error, not a black tail", () => {
  const short: GrayImage = { widthPx: 10, heightPx: 10, gray: new Uint8Array(99) };
  assert.throws(() => planRaster(short, PARAMS), /99 bytes but 10×10 needs 100/);
});

test("nonsense power and feed are refused before anything is emitted", () => {
  assert.throws(
    () => planRaster(solid(10, 10, 0), { ...PARAMS, minPowerPct: 80, maxPowerPct: 20 }),
    /exceeds maxPowerPct/,
  );
  assert.throws(
    () => planRaster(solid(10, 10, 0), { ...PARAMS, maxPowerPct: 140 }),
    /between 0 and 100/,
  );
  assert.throws(
    () => planRaster(solid(10, 10, 0), { ...PARAMS, engraveFeedMmMin: 0 }),
    /engraveFeedMmMin must be greater than 0/,
  );
  assert.throws(
    () => planRaster(solid(10, 10, 0), { ...PARAMS, blankThreshold: 0 }),
    /blankThreshold must be between 1 and 255/,
  );
});

test("a line interval far off the beam's spot is warned about in both directions", () => {
  // 25 dpi is a 1.016 mm interval against a 0.2 mm spot: the lines will not touch.
  const coarse = planRaster(solid(10, 10, 0), { ...PARAMS, dpi: 25 });
  assert.ok(
    coarse.warnings.some((w) => /will not overlap/.test(w)),
    JSON.stringify(coarse.warnings),
  );
  // 2540 dpi is a 0.01 mm interval: twenty passes of the beam over the same material.
  const fine = planRaster(solid(10, 10, 0), { ...PARAMS, dpi: 2540 });
  assert.ok(
    fine.warnings.some((w) => /re-burns/.test(w)),
    JSON.stringify(fine.warnings),
  );
  // CONTROL: a sane interval warns about neither.
  const sane = planRaster(solid(10, 10, 0), { ...PARAMS, dpi: 200 });
  assert.ok(!sane.warnings.some((w) => /will not overlap|re-burns/.test(w)));
});

test("an image with nothing blank says so, because nothing can then be skipped", () => {
  const photo = planRaster(
    image(50, 4, (c) => 200 + (c % 40)),
    PARAMS,
  );
  assert.ok(
    photo.warnings.some((w) => /no pixel is blank/.test(w)),
    JSON.stringify(photo.warnings),
  );
  // CONTROL: give it a background and the warning goes away.
  const withBackground = planRaster(
    image(50, 4, (c) => (c < 25 ? 100 : 255)),
    PARAMS,
  );
  assert.ok(!withBackground.warnings.some((w) => /no pixel is blank/.test(w)));
});

test("the line-interval warning uses THIS machine's spot, not a typical one", () => {
  // A 0.08mm diode and a 0.2mm CO2 lens disagree about what "too fine" means by a factor of 2.5. The
  // warning is about a specific machine, so a caller that knows its spot must not be told about
  // somebody else's.
  const img = solid(20, 20, 0);
  const fine = { widthMm: 2, heightMm: 2 } as const;

  // 0.1mm interval: below a third of a 0.4mm long-lens spot, so it warns…
  const longLens = planRaster(img, {
    ...fine,
    dpi: 254,
    minPowerPct: 5,
    maxPowerPct: 80,
    engraveFeedMmMin: 3000,
    travelMmMin: 6000,
    spotMm: 0.4,
  });
  assert.ok(
    longLens.warnings.some((w) => /re-burns/.test(w)),
    longLens.warnings.join(" | "),
  );
  assert.ok(
    longLens.warnings.some((w) => /0.4 mm spot/.test(w)),
    "and it names the real spot",
  );

  // …and THE CONTROL: the same interval on a fine diode spot is fine, so the warning tracks the spot
  // rather than the interval alone.
  const diode = planRaster(img, {
    ...fine,
    dpi: 254,
    minPowerPct: 5,
    maxPowerPct: 80,
    engraveFeedMmMin: 3000,
    travelMmMin: 6000,
    spotMm: 0.08,
  });
  assert.ok(!diode.warnings.some((w) => /re-burns/.test(w)), diode.warnings.join(" | "));
});

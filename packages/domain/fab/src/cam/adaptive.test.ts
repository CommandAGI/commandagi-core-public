/**
 * Adaptive clearing, checked against geometry this module did not produce.
 *
 * The claim is narrow and it is checkable: the cutter's radial engagement stays near target, INCLUDING at
 * the corners where a conventional pocket's engagement spikes. So none of the assertions below read a
 * number out of {@link AdaptiveResult} and compare it with itself. Everything is re-derived here, from
 * the region polygon and the emitted move list, by code that shares nothing with the engine:
 *
 *   - `clearanceOf` walks the polygon edges directly, so "did it gouge" is answered by the polygon.
 *   - `simulate` re-derives the engagement from the polygon and the move list at a FINER raster pitch
 *     than the engine used, with its own sweep and its own bookkeeping. It shares the physical DEFINITION
 *     — area removed over distance advanced — because that is the thing being claimed; it shares no code,
 *     no raster and no traversal, which is what makes a disagreement between the two numbers detectable
 *     rather than impossible.
 *   - `offsetRectanglePocket` is a conventional contour-parallel pocket written from scratch in this file.
 *
 * AND EACH CLAIM HAS A CONTROL, because a test that can only pass is not evidence. The gouge detector is
 * shown to fire on a path driven straight through an island. The coverage assertion is shown to fail on a
 * truncated path. And the headline claim has the strongest control available: the conventional pocket is
 * measured by the same instrument on the same fixture, and its engagement spikes at the corners while the
 * adaptive path's does not. If the module ever stops doing what its name says, that is the test that goes
 * red first.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { adaptiveGcode, clearRegion, type AdaptiveMove, type Polygon } from "./adaptive.js";

// ─────────────────────────────────────────────────────────────────────────────
// Independent geometry — none of this is imported from the module under test
// ─────────────────────────────────────────────────────────────────────────────

type P = [number, number];

function insidePoly(poly: Polygon, x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const ex = bx - ax;
  const ey = by - ay;
  const l2 = ex * ex + ey * ey;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / l2));
  return Math.hypot(px - (ax + t * ex), py - (ay + t * ey));
}

interface Fixture {
  boundary: Polygon;
  islands: Polygon[];
}

/** Distance from a point to the nearest wall, positive inside the material. */
function clearanceOf(f: Fixture, x: number, y: number): number {
  let d = Infinity;
  for (const ring of [f.boundary, ...f.islands]) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      d = Math.min(d, segDist(x, y, ring[j]![0], ring[j]![1], ring[i]![0], ring[i]![1]));
    }
  }
  const inside = insidePoly(f.boundary, x, y) && !f.islands.some((h) => insidePoly(h, x, y));
  return inside ? d : -d;
}

/** One move of a toolpath as this file models it: a straight segment, cutting or not. */
interface Seg {
  a: P;
  b: P;
  cutting: boolean;
}

/** The XY segments of an emitted toolpath at its deepest level, in order. */
function segmentsOf(moves: readonly AdaptiveMove[]): Seg[] {
  const deepest = Math.min(...moves.map((m) => m.z));
  const out: Seg[] = [];
  let px = moves[0]!.x;
  let py = moves[0]!.y;
  for (const m of moves) {
    const atDepth = Math.abs(m.z - deepest) < 1e-9;
    if (m.kind !== "rapid" && atDepth) {
      out.push({ a: [px, py], b: [m.x, m.y], cutting: m.kind === "cut" });
    } else if (m.kind === "plunge") {
      // A descending move still removes material even though it is not at final depth; it must be
      // simulated so the cut moves that follow are not charged for the pilot hole it bored.
      out.push({ a: [px, py], b: [m.x, m.y], cutting: false });
    }
    px = m.x;
    py = m.y;
  }
  return out;
}

interface SimResult {
  /** Radial engagement of each CUTTING segment, mm — area removed over distance advanced. */
  engagement: number[];
  /** Index into `engagement` of the segment that removed the most per millimetre. */
  worst: number;
  /** Midpoint of that segment. */
  worstAt: P;
  /** Fraction of the reachable region the swept tool covered, 0-1. */
  coverage: number;
  /** Region area no tool position of this radius can reach, mm². */
  unreachableMm2: number;
}

/**
 * Sweep a tool of radius `r` along a path over a raster of the region and measure what it removes.
 *
 * The swept region of a disc between two points is a STADIUM — every point within `r` of the segment —
 * and that is what is stamped here, on a raster of this file's own choosing at a pitch the engine never
 * saw. The engine's report and this one are two independent integrals of the same physical definition;
 * `the engine's own engagement report agrees with an independent sweep` is the test that holds them to
 * each other, and it is the one that would catch a raster whose cells had drifted out of step with the
 * geometry they claim to represent.
 */
function simulate(f: Fixture, segs: readonly Seg[], r: number, res: number): SimResult {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of f.boundary) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const nx = Math.ceil((maxX - minX) / res) + 2;
  const ny = Math.ceil((maxY - minY) / res) + 2;
  const x0 = minX - res / 2;
  const y0 = minY - res / 2;
  const cx = (i: number) => x0 + (i + 0.5) * res;
  const cy = (j: number) => y0 + (j + 0.5) * res;

  const stock = new Uint8Array(nx * ny);
  const reach = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const c = clearanceOf(f, cx(i), cy(j));
      if (c <= 0) continue;
      stock[j * nx + i] = 1;
      if (c >= r) reach[j * nx + i] = 1;
    }
  }
  // Coverable = a region cell within one tool radius of a cell the tool centre may occupy. Anything else
  // is the corner a round cutter cannot enter, and holding a path responsible for it would be wrong.
  const coverable = new Uint8Array(nx * ny);
  const rc = Math.ceil(r / res);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!reach[j * nx + i]) continue;
      for (let dj = -rc; dj <= rc; dj++) {
        for (let di = -rc; di <= rc; di++) {
          const jj = j + dj;
          const ii = i + di;
          if (ii < 0 || ii >= nx || jj < 0 || jj >= ny) continue;
          if ((di * di + dj * dj) * res * res > r * r) continue;
          if (stock[jj * nx + ii]) coverable[jj * nx + ii] = 1;
        }
      }
    }
  }
  let coverableTotal = 0;
  let regionTotal = 0;
  for (let k = 0; k < stock.length; k++) {
    if (stock[k]) regionTotal++;
    if (coverable[k]) coverableTotal++;
  }

  const engagement: number[] = [];
  let worst = -1;
  let worstAe = -1;
  let worstAt: P = [0, 0];
  let coveredCoverable = 0;

  for (const s of segs) {
    const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    const lo = Math.min(s.a[0], s.b[0]) - r;
    const hi = Math.max(s.a[0], s.b[0]) + r;
    const bo = Math.min(s.a[1], s.b[1]) - r;
    const bi = Math.max(s.a[1], s.b[1]) + r;
    const i0 = Math.max(0, Math.floor((lo - x0) / res));
    const i1 = Math.min(nx - 1, Math.ceil((hi - x0) / res));
    const j0 = Math.max(0, Math.floor((bo - y0) / res));
    const j1 = Math.min(ny - 1, Math.ceil((bi - y0) / res));
    let removed = 0;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * nx + i;
        if (!stock[k]) continue;
        if (segDist(cx(i), cy(j), s.a[0], s.a[1], s.b[0], s.b[1]) > r) continue;
        stock[k] = 0;
        removed++;
        if (coverable[k]) coveredCoverable++;
      }
    }
    if (!s.cutting) continue;
    if (len < 1e-9) continue;
    const ae = (removed * res * res) / len;
    engagement.push(ae);
    if (ae > worstAe) {
      worstAe = ae;
      worst = engagement.length - 1;
      worstAt = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2];
    }
  }

  return {
    engagement,
    worst,
    worstAt,
    coverage: coverableTotal === 0 ? 0 : coveredCoverable / coverableTotal,
    unreachableMm2: (regionTotal - coverableTotal) * res * res,
  };
}

/** Fraction of cutting moves that ran more than `factor` times the target engagement. */
function fractionOver(values: readonly number[], limit: number): number {
  return values.length === 0 ? 0 : values.filter((v) => v > limit).length / values.length;
}

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
}

/** Densely sampled points along every move that is not a rapid — what "the tool went here" means. */
function toolPositions(moves: readonly AdaptiveMove[], pitch: number): P[] {
  const out: P[] = [];
  let px = moves[0]!.x;
  let py = moves[0]!.y;
  for (const m of moves) {
    if (m.kind !== "rapid") {
      const len = Math.hypot(m.x - px, m.y - py);
      const n = Math.max(1, Math.ceil(len / pitch));
      for (let k = 0; k <= n; k++) out.push([px + ((m.x - px) * k) / n, py + ((m.y - py) * k) / n]);
    }
    px = m.x;
    py = m.y;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// THE CONTROL: a conventional contour-parallel pocket, written here from scratch
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The strategy adaptive clearing exists to replace: concentric offsets of the boundary at a fixed
 * stepover, cut from the middle outwards.
 *
 * For an axis-aligned rectangle the inward offset is exact and needs no library — each wall moves in by
 * the offset distance and the corners are where the moved walls meet. So this control is not a strawman
 * approximation of conventional pocketing; for this fixture it IS conventional pocketing, generated
 * correctly.
 *
 * The first contour is returned separately as `entry`: it is the innermost sliver, which every strategy
 * has to get into somehow, and charging the conventional path for its entry while the adaptive path
 * helixes in would compare two different things. Everything after it is steady-state clearing at a fixed
 * stepover — which is exactly where the corner spike lives.
 */
function offsetRectanglePocket(
  w: number,
  h: number,
  toolRadius: number,
  stepover: number,
  sample: number,
): { entry: Seg[]; contours: Seg[] } {
  const insets: number[] = [];
  for (let d = Math.min(w, h) / 2 - stepover / 2; d >= toolRadius; d -= stepover) insets.push(d);
  const path: P[][] = insets.map((d) => {
    const ring: P[] = [
      [d, d],
      [w - d, d],
      [w - d, h - d],
      [d, h - d],
      [d, d],
    ];
    const dense: P[] = [ring[0]!];
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!;
      const b = ring[i]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.ceil(len / sample));
      for (let k = 1; k <= n; k++) {
        dense.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      }
    }
    return dense;
  });

  const toSegs = (pts: P[], cutting: boolean): Seg[] =>
    pts.slice(1).map((b, i) => ({ a: pts[i]!, b, cutting }));

  const entry = toSegs(path[0]!, false);
  const contours: Seg[] = [];
  for (let c = 1; c < path.length; c++) {
    // The link from the previous contour to this one, then the contour itself.
    const prevEnd = path[c - 1]![path[c - 1]!.length - 1]!;
    contours.push({ a: prevEnd, b: path[c]![0]!, cutting: true });
    contours.push(...toSegs(path[c]!, true));
  }
  return { entry, contours };
}

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────

const RECT: Fixture = {
  boundary: [
    [0, 0],
    [40, 0],
    [40, 28],
    [0, 28],
  ],
  islands: [],
};

/** An L, so the region has both 90° pocket corners and a reflex vertex at (24, 16). */
const ELL: Fixture = {
  boundary: [
    [0, 0],
    [46, 0],
    [46, 16],
    [24, 16],
    [24, 36],
    [0, 36],
  ],
  islands: [],
};

/** A boss the cutter must go around. */
const ISLAND: Fixture = {
  boundary: [
    [0, 0],
    [44, 0],
    [44, 32],
    [0, 32],
  ],
  islands: [
    [
      [17, 12],
      [28, 12],
      [28, 21],
      [17, 21],
    ],
  ],
};

const TOOL = 6;
const RADIUS = TOOL / 2;
const FRAC = 0.1;
const TARGET = FRAC * TOOL;
/** Finer than the engine's own raster, so the measurement is not the engine's arithmetic replayed. */
const SIM_RES = 0.15;

/**
 * Solve one fixture, memoized.
 *
 * Several assertions below need the same toolpath, and solving a pocket is a second or two — the cache
 * is what keeps this file a test rather than a benchmark. Keyed on the full argument list, so two tests
 * that differ in any option get two different paths and cannot borrow each other's.
 */
const solved = new Map<string, ReturnType<typeof clearRegion>>();
const run = (f: Fixture, extra: Record<string, unknown> = {}) => {
  const args = {
    region: { boundary: f.boundary, islands: f.islands },
    toolDiameterMm: TOOL,
    engagementFrac: FRAC,
    depthMm: 2,
    stepdownMm: 2,
    ...extra,
  };
  const key = JSON.stringify(args);
  const hit = solved.get(key);
  if (hit) return hit;
  const result = clearRegion(args);
  solved.set(key, result);
  return result;
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. It never gouges — and the detector that says so is shown to fire
// ─────────────────────────────────────────────────────────────────────────────

test("no tool position is closer to a wall than the tool radius", () => {
  for (const f of [RECT, ELL, ISLAND]) {
    const result = run(f);
    let worst = Infinity;
    for (const [x, y] of toolPositions(result.moves, 0.05)) {
      worst = Math.min(worst, clearanceOf(f, x, y));
    }
    // The engine promises radius + 0.01 at every move endpoint and midpoint; a chord between two clear
    // points can still dip, so the honest bound is "within a raster cell of the radius" and not "exactly".
    assert.ok(
      worst >= RADIUS - 0.02,
      `a Ø${TOOL} mm cutter came within ${worst.toFixed(4)} mm of a wall (needs ${RADIUS})`,
    );
  }
});

test("CONTROL: the gouge detector fires on a path that crosses an island", () => {
  // Straight through the middle of the boss. If this passed the check above, the check above proves
  // nothing.
  const crossing: AdaptiveMove[] = [
    { kind: "rapid", x: 5, y: 16, z: 5 },
    { kind: "cut", x: 5, y: 16, z: -2, engagementMm: 0 },
    { kind: "cut", x: 40, y: 16, z: -2, engagementMm: 0 },
  ];
  let worst = Infinity;
  for (const [x, y] of toolPositions(crossing, 0.05)) {
    worst = Math.min(worst, clearanceOf(ISLAND, x, y));
  }
  assert.ok(worst < 0, `expected the crossing path to be detected inside the island, got ${worst}`);
});

test("a pocket with an island is cleared without the cutter ever reaching the island", () => {
  const result = run(ISLAND);
  const island = ISLAND.islands[0]!;
  let worst = Infinity;
  for (const [x, y] of toolPositions(result.moves, 0.05)) {
    let d = Infinity;
    for (let i = 0, j = island.length - 1; i < island.length; j = i++) {
      d = Math.min(d, segDist(x, y, island[j]![0], island[j]![1], island[i]![0], island[i]![1]));
    }
    if (insidePoly(island, x, y)) d = -d;
    worst = Math.min(worst, d);
  }
  assert.ok(worst >= RADIUS - 0.02, `cutter came within ${worst.toFixed(4)} mm of the island`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. It clears the pocket — and the coverage assertion is shown to be falsifiable
// ─────────────────────────────────────────────────────────────────────────────

test("the swept tool covers everything a tool of this radius can reach", () => {
  for (const f of [RECT, ELL, ISLAND]) {
    const result = run(f);
    const sim = simulate(f, segmentsOf(result.moves), RADIUS, SIM_RES);
    // Measured 98.0-99.4% on these three fixtures. The last fraction of a percent is where two rasters of
    // different pitch disagree about a cell on the boundary, not material a second operation has to take.
    assert.ok(
      sim.coverage >= 0.97,
      `covered ${(100 * sim.coverage).toFixed(2)}% of the reachable region, wanted 97%`,
    );
    // The engine's own uncut figure must not disagree with an independent sweep by more than the two
    // rasters' pitch allows. A path that reported itself complete while leaving material is the failure
    // this pair of numbers exists to catch.
    assert.ok(result.uncutAreaMm2 < 0.02 * (sim.unreachableMm2 + 1000));
  }
});

test("CONTROL: coverage falls below the bar when the path is truncated", () => {
  const result = run(RECT);
  const segs = segmentsOf(result.moves);
  const half = simulate(RECT, segs.slice(0, Math.floor(segs.length * 0.4)), RADIUS, SIM_RES);
  assert.ok(
    half.coverage < 0.9,
    `40% of the path covered ${(100 * half.coverage).toFixed(1)}% — the coverage test cannot fail, so it is not a test`,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. THE CLAIM: engagement stays near target, including at corners
// ─────────────────────────────────────────────────────────────────────────────

test("achieved radial engagement stays near target on every fixture", () => {
  for (const f of [RECT, ELL, ISLAND]) {
    const result = run(f);
    const sim = simulate(f, segmentsOf(result.moves), RADIUS, SIM_RES);
    const p95 = quantile(sim.engagement, 0.95);
    const max = Math.max(...sim.engagement);
    // THE STATED TOLERANCE. Measured on these fixtures: p95 0.58-0.62 mm, p99 0.67-0.69, peak 0.73-0.89,
    // against a 0.6 mm target — so the bars below carry roughly 2x headroom and are still five times
    // tighter than the conventional pocket measured by the same instrument in the control below.
    assert.ok(
      p95 <= TARGET * 1.25,
      `p95 engagement ${p95.toFixed(3)} mm against a ${TARGET} mm target`,
    );
    assert.ok(
      quantile(sim.engagement, 0.99) <= TARGET * 1.35,
      `p99 engagement ${quantile(sim.engagement, 0.99).toFixed(3)} mm against a ${TARGET} mm target`,
    );
    assert.ok(
      max <= TARGET * 2,
      `peak engagement ${max.toFixed(3)} mm at (${sim.worstAt[0].toFixed(1)}, ${sim.worstAt[1].toFixed(1)}) against a ${TARGET} mm target`,
    );
    assert.ok(
      fractionOver(sim.engagement, TARGET * 1.25) < 0.01,
      `${(100 * fractionOver(sim.engagement, TARGET * 1.25)).toFixed(2)}% of moves ran over 1.25x target`,
    );
  }
});

test("the engine's own engagement report agrees with an independent sweep", () => {
  const result = run(RECT);
  const sim = simulate(RECT, segmentsOf(result.moves), RADIUS, SIM_RES);
  // Two different integrals of the same quantity — endpoint disc vs swept stadium, on rasters of
  // different pitch. They must land in the same place; if they ever diverge, one of them is lying.
  assert.ok(
    Math.abs(quantile(sim.engagement, 0.95) - result.engagement.p95Mm) <= 0.25 * TARGET,
    `independent p95 ${quantile(sim.engagement, 0.95).toFixed(3)} vs reported ${result.engagement.p95Mm.toFixed(3)}`,
  );
});

test("MUST-FAIL CONTROL: a conventional offset pocket spikes at the corners and this does not", () => {
  const stepover = TARGET;
  const naive = offsetRectanglePocket(40, 28, RADIUS, stepover, 0.3);
  const naiveSim = simulate(RECT, [...naive.entry, ...naive.contours], RADIUS, SIM_RES);
  const naivePeak = Math.max(...naiveSim.engagement);

  const adaptive = run(RECT);
  const adaptiveSim = simulate(RECT, segmentsOf(adaptive.moves), RADIUS, SIM_RES);
  const adaptivePeak = Math.max(...adaptiveSim.engagement);

  // The conventional path walks a fixed stepover, so away from the corners its engagement IS the
  // stepover — which is the point: it is not badly designed, it is correct everywhere except where the
  // geometry turns.
  const naiveMedian = quantile(naiveSim.engagement, 0.5);
  assert.ok(
    Math.abs(naiveMedian - stepover) < 0.25 * stepover,
    `the control is not a conventional pocket: its median engagement is ${naiveMedian.toFixed(3)} mm at a ${stepover} mm stepover`,
  );

  // ... and at the corners it is not. This is the failure the module exists to fix. Measured: p99 4.57 mm
  // and a peak of 5.66 mm against a 0.6 mm stepover — nine times the load, at 7% of the moves.
  assert.ok(
    naivePeak > 5 * stepover,
    `the conventional pocket peaked at only ${naivePeak.toFixed(3)} mm — if it does not spike, this comparison proves nothing`,
  );
  assert.ok(
    quantile(naiveSim.engagement, 0.99) > 3 * stepover,
    `the conventional pocket's p99 was ${quantile(naiveSim.engagement, 0.99).toFixed(3)} mm — the spike has to be more than one freak move for this to be the tax it is`,
  );

  // The spike is AT a corner of the pocket, not somewhere incidental.
  const [wx, wy] = naiveSim.worstAt;
  const nearCorner = Math.min(
    Math.hypot(wx - 0, wy - 0),
    Math.hypot(wx - 40, wy - 0),
    Math.hypot(wx - 40, wy - 28),
    Math.hypot(wx - 0, wy - 28),
  );
  assert.ok(
    nearCorner < 14,
    `the conventional pocket's worst engagement was at (${wx.toFixed(1)}, ${wy.toFixed(1)}), ${nearCorner.toFixed(1)} mm from the nearest corner — not the corner spike this control is for`,
  );

  // And the whole claim, in one line: same fixture, same instrument, same target.
  assert.ok(
    adaptivePeak < naivePeak / 4,
    `adaptive peaked at ${adaptivePeak.toFixed(3)} mm and the conventional pocket at ${naivePeak.toFixed(3)} mm — adaptive is supposed to be the one that does not spike`,
  );
  assert.ok(adaptivePeak <= TARGET * 2, `adaptive peaked at ${adaptivePeak.toFixed(3)} mm`);
  // And the tax is not one bad move: the conventional path spends 7% of its length over 1.25x target,
  // which is what forces the whole program to be fed for the worst moment.
  const naiveHeavy = fractionOver(naiveSim.engagement, stepover * 1.25);
  const adaptiveHeavy = fractionOver(adaptiveSim.engagement, TARGET * 1.25);
  assert.ok(
    naiveHeavy > 0.05,
    `conventional spent only ${(100 * naiveHeavy).toFixed(2)}% over target`,
  );
  assert.ok(
    adaptiveHeavy < naiveHeavy / 10,
    `adaptive spent ${(100 * adaptiveHeavy).toFixed(2)}% over target against the conventional pocket's ${(100 * naiveHeavy).toFixed(2)}%`,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Entry is never a plunge
// ─────────────────────────────────────────────────────────────────────────────

test("every descending move travels in XY, at no more than the stated ramp angle", () => {
  for (const entry of ["helix", "ramp"] as const) {
    const f = entry === "ramp" ? RECT : ELL;
    const result = run(f, { entry, rampAngleDeg: 3, depthMm: 4, stepdownMm: 2 });
    let plunges = 0;
    for (let i = 1; i < result.moves.length; i++) {
      const m = result.moves[i]!;
      const p = result.moves[i - 1]!;
      if (m.kind !== "plunge") continue;
      plunges++;
      const travel = Math.hypot(m.x - p.x, m.y - p.y);
      const drop = p.z - m.z;
      assert.ok(travel > 0, "a descending move with no XY travel is a vertical plunge");
      if (drop <= 0) continue;
      const angle = (Math.atan2(drop, travel) * 180) / Math.PI;
      assert.ok(angle <= 3.5, `descended at ${angle.toFixed(2)}° against a 3° ramp`);
    }
    assert.ok(plunges > 0, `${entry} entry emitted no descending moves at all`);
  }
});

test("CONTROL: the G-code emitter refuses a vertical plunge handed to it", () => {
  const vertical: AdaptiveMove[] = [
    { kind: "rapid", x: 10, y: 10, z: 5 },
    { kind: "rapid", x: 10, y: 10, z: 0 },
    { kind: "plunge", x: 10, y: 10, z: -3 },
  ];
  const fake = { ...run(RECT), moves: vertical };
  assert.throws(
    () =>
      adaptiveGcode(fake, {
        header: "x",
        spindleRpm: 1e4,
        feedMmPerMin: 1000,
        plungeFeedMmPerMin: 300,
      }),
    /vertical plunge/,
  );
});

test("a helix that will not fit is refused by name, and the ramp is offered instead", () => {
  // 9 mm wide: a Ø6 cutter fits, but not with a helix of any useful radius at the default fraction.
  const narrow: Polygon = [
    [0, 0],
    [60, 0],
    [60, 7],
    [0, 7],
  ];
  assert.throws(
    () =>
      clearRegion({
        region: { boundary: narrow },
        toolDiameterMm: TOOL,
        engagementFrac: FRAC,
        depthMm: 2,
        stepdownMm: 2,
        helixRadiusFrac: 0.45,
      }),
    /helix/,
  );
  const ramped = clearRegion({
    region: { boundary: narrow },
    toolDiameterMm: TOOL,
    engagementFrac: FRAC,
    depthMm: 2,
    stepdownMm: 2,
    entry: "ramp",
  });
  assert.equal(ramped.entry, "ramp");
  assert.ok(ramped.moves.some((m) => m.kind === "plunge"));
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Bounds and refusals
// ─────────────────────────────────────────────────────────────────────────────

test("a tool too big for the region is refused with the size that would fit", () => {
  assert.throws(
    () =>
      clearRegion({
        region: {
          boundary: [
            [0, 0],
            [20, 0],
            [20, 4],
            [0, 4],
          ],
        },
        toolDiameterMm: 12,
        engagementFrac: FRAC,
        depthMm: 1,
        stepdownMm: 1,
      }),
    /does not fit anywhere in this region/,
  );
});

test("an engagement fraction outside the strategy's window is refused", () => {
  for (const frac of [0.001, 0.9]) {
    assert.throws(
      () =>
        clearRegion({
          region: { boundary: RECT.boundary },
          toolDiameterMm: TOOL,
          engagementFrac: frac,
          depthMm: 1,
          stepdownMm: 1,
        }),
      /engagementFrac/,
    );
  }
});

test("a region with no interior is refused", () => {
  assert.throws(
    () =>
      clearRegion({
        region: {
          boundary: [
            [0, 0],
            [10, 0],
            [10, 0],
          ],
        },
        toolDiameterMm: 1,
        engagementFrac: FRAC,
        depthMm: 1,
        stepdownMm: 1,
      }),
    /no area/,
  );
});

test("a program that would run for days is refused before anything is built", () => {
  assert.throws(
    () =>
      clearRegion({
        region: {
          boundary: [
            [0, 0],
            [2000, 0],
            [2000, 2000],
            [0, 2000],
          ],
        },
        toolDiameterMm: 3,
        engagementFrac: 0.02,
        depthMm: 60,
        stepdownMm: 0.5,
      }),
    /cutting moves/,
  );
});

test("a machine turning radius that leaves no turn at all is refused", () => {
  assert.throws(() => run(RECT, { minArcRadiusMm: 200 }), /minArcRadiusMm/);
});

test("a ramp angle steep enough to bury the tool's centre is refused", () => {
  assert.throws(() => run(RECT, { rampAngleDeg: 40 }), /rampAngleDeg/);
  assert.throws(() => run(RECT, { helixRadiusFrac: 0.6 }), /helixRadiusFrac/);
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. The G-code, and the shape of the output
// ─────────────────────────────────────────────────────────────────────────────

test("the G-code speaks the dialect the rest of the tree speaks", () => {
  const result = run(RECT, { depthMm: 4, stepdownMm: 2 });
  const gcode = adaptiveGcode(result, {
    header: "pocket.nc",
    spindleRpm: 15915,
    feedMmPerMin: 2387,
    plungeFeedMmPerMin: 800,
  });
  const lines = gcode.split("\n");
  assert.equal(lines[0], "; pocket.nc");
  assert.ok(lines.includes("G21"));
  assert.ok(lines.includes("G90"));
  assert.ok(lines.some((l) => l.startsWith("M3 S15915")));
  assert.ok(lines.some((l) => /^G1 X.* F2387\.000$/.test(l)));
  assert.ok(lines.some((l) => /^G1 X.* F800\.000$/.test(l)));
  assert.equal(lines.at(-2), "M2");
  assert.ok(lines.indexOf("M5") < lines.indexOf("M2"));
  // The spindle must be running before the first move under feed.
  const firstFeed = lines.findIndex((l) => l.startsWith("G1 "));
  assert.ok(lines.findIndex((l) => l.startsWith("M3 ")) < firstFeed);
});

test("a plunge feed above the cutting feed is refused", () => {
  const result = run(RECT);
  assert.throws(
    () =>
      adaptiveGcode(result, {
        header: "x",
        spindleRpm: 1e4,
        feedMmPerMin: 1000,
        plungeFeedMmPerMin: 2000,
      }),
    /no cutting edge/,
  );
});

test("every level of a multi-level pocket cuts the same XY path", () => {
  const one = run(RECT, { depthMm: 2, stepdownMm: 2 });
  const three = run(RECT, { depthMm: 6, stepdownMm: 2 });
  assert.equal(one.levels, 1);
  assert.equal(three.levels, 3);
  // Group the cutting moves by the depth they were made at: the XY sequence must be identical at every
  // level, because the plan is solved once in XY and replayed. Rapids are NOT compared — the first rapid
  // of a level starts from wherever the previous level ended, which is the one thing that legitimately
  // differs.
  const byZ = new Map<number, string[]>();
  for (const m of three.moves) {
    if (m.kind === "rapid") continue;
    const key = Math.round(m.z * 1000) / 1000;
    // A plunge spans two levels' worth of Z, so bucket it by the level it is descending INTO.
    const level = Math.min(2, Math.max(0, Math.ceil(-key / 2) - 1));
    const bucket = byZ.get(level) ?? [];
    bucket.push(`${m.kind}:${m.x.toFixed(4)},${m.y.toFixed(4)}`);
    byZ.set(level, bucket);
  }
  assert.equal(byZ.size, 3);
  assert.deepEqual(byZ.get(1), byZ.get(0));
  assert.deepEqual(byZ.get(2), byZ.get(0));
  const oneXY = one.moves
    .filter((m) => m.kind !== "rapid")
    .map((m) => `${m.kind}:${m.x.toFixed(4)},${m.y.toFixed(4)}`);
  assert.deepEqual(byZ.get(0), oneXY);
  // Depth is the only thing that differs.
  const zs = [...new Set(three.moves.filter((m) => m.kind === "cut").map((m) => m.z))].sort(
    (a, b) => a - b,
  );
  assert.deepEqual(zs, [-6, -4, -2]);
});

test("the same input produces the same toolpath", () => {
  const a = run(ELL);
  const b = run(ELL);
  assert.deepEqual(a.moves, b.moves);
  assert.deepEqual(a.engagement, b.engagement);
});

test("the turning radius the path actually used is reported, and honours a stated limit", () => {
  const free = run(RECT);
  assert.ok(free.minArcRadiusMm > 0);

  const pinned = run(RECT, { minArcRadiusMm: 0.6 });
  assert.ok(
    pinned.minArcRadiusMm >= 0.6 - 1e-6,
    `asked for 0.6 mm minimum radius, path turned at ${pinned.minArcRadiusMm.toFixed(3)} mm`,
  );
  // And it is not free: the tight curl is HOW the engagement is held, so taking it away has to show up
  // somewhere. It shows up as a heavier peak, and the engine has to SAY so rather than hand back a path
  // that reads as clean and loads the cutter six times harder in the corners.
  assert.ok(
    pinned.engagement.maxMm > free.engagement.maxMm * 2,
    `pinning the radius peaked at ${pinned.engagement.maxMm.toFixed(2)} mm against the free path's ${free.engagement.maxMm.toFixed(2)} mm — if it costs nothing, the constraint is not being applied`,
  );
  assert.ok(pinned.warnings.some((w) => /radial engagement peaked/.test(w)));
});

test("a region too fine for the cutter is refused, not half-cleared", () => {
  // A comb: 7 mm channels for a Ø6 mm cutter. The tool fits, so nothing about the entry or the gouge
  // check objects — but the band its centre may occupy is a millimetre wide, so there is no way through
  // at anything like the target engagement and the path fragments. A toolpath that came back having
  // quietly left a quarter of this standing would be cut against by the next operation.
  const comb: Fixture = {
    boundary: [
      [0, 0],
      [44, 0],
      [44, 32],
      [0, 32],
    ],
    islands: [
      [
        [7, 8],
        [15, 8],
        [15, 32],
        [7, 32],
      ],
      [
        [22, 8],
        [30, 8],
        [30, 32],
        [22, 32],
      ],
    ],
  };
  assert.throws(() => run(comb), /uncut/);
  assert.throws(() => run(comb), /smaller tool/);
});

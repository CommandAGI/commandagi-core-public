/**
 * A TRACE OUTLINE AGAINST ITS CLOSED FORM — not against this code's own previous output.
 *
 * A track of width w is the Minkowski sum of its centreline with a disk of radius r = w/2 (round joins,
 * round caps: KiCad's and every fab's reading of a track). Its boundary is exactly the set of points at
 * distance r from the centreline, which is a definition that owes nothing to any polygon code, so it is
 * the reference here:
 *
 *   • AREA — closed forms where they exist (a leg: 2rL + πr²; an arc of radius R > r: 2rRθ + πr²; a
 *     polyline whose legs outrun its joins: 2rL + πr² + Σ r²(θᵢ/2 − tan θᵢ/2)), and otherwise an exact
 *     SCANLINE integral: a vertical line meets each leg's capsule in one interval (a capsule is convex),
 *     so the covered length at x is the measure of a union of analytic intervals. The two derivations
 *     are checked against each other below before either is trusted.
 *   • HAUSDORFF — the emitted boundary is sampled (vertices and chord interiors) and each sample's
 *     EXACT distance to the centreline compared with r; the true boundary is sampled (offset legs, join
 *     and cap circles, offset arcs — keeping only points no other part of the track covers) and each
 *     sample's distance to the emitted boundary taken. The larger of the two is the Hausdorff distance
 *     between the outlines. `inward` is how far the emitted boundary sits INSIDE the true one (the
 *     track drawn thinner than it is — for a clearance, copper closer to a foreign net than the rule).
 *
 * Set TRACE_OUTLINE_TABLE=1 to print the table the finding records
 * (docs/records/findings/2026-09-11-eda-trace-outlines-were-a-second-chain-offset.md).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { arcThroughThreePoints, evaluateGeometry } from "@commandagi/2d-core/geometry";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import {
  type Chain,
  type ChainSegment,
  arcSweep,
  chainIsSimple,
  chainLength,
  chainValue,
  chainVertices,
  polylineChain,
} from "@commandagi/2d-core/geometry/values";
import { ringSignedArea } from "@commandagi/2d-core/geometry/measure";
import { registerClipperKernel } from "@commandagi/polygon-core";
import { traceCopper, union, type Ring } from "./clipper";
import type { Pt } from "./geometry";
import { importedBoard } from "../../model/kicad-raw.test-util";
import { demoBoard } from "../../demoBoard";
import { readConductors } from "../../model/circuit";

import { literals } from "@commandagi/document/graph";
/* ── the reference ─────────────────────────────────────────────────────────────────────────────── */

const TAU = 2 * Math.PI;
const norm = (a: number): number => ((a % TAU) + TAU) % TAU;

function distToSegment(p: Pt, s: ChainSegment): number {
  if (s.kind === "line") {
    const dx = s.to.x - s.from.x;
    const dy = s.to.y - s.from.y;
    const L2 = dx * dx + dy * dy;
    const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.from.x) * dx + (p.y - s.from.y) * dy) / L2));
    return Math.hypot(p.x - (s.from.x + t * dx), p.y - (s.from.y + t * dy));
  }
  const a0 = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x);
  const ap = Math.atan2(p.y - s.center.y, p.x - s.center.x);
  const along = s.ccw ? norm(ap - a0) : norm(a0 - ap);
  if (along <= arcSweep(s)) return Math.abs(Math.hypot(p.x - s.center.x, p.y - s.center.y) - s.radius);
  return Math.min(Math.hypot(p.x - s.from.x, p.y - s.from.y), Math.hypot(p.x - s.to.x, p.y - s.to.y));
}

/** EXACT distance from `p` to the centreline. */
function distToChain(p: Pt, chain: Chain): number {
  let d = Number.POSITIVE_INFINITY;
  for (const s of chain.segments) d = Math.min(d, distToSegment(p, s));
  return d;
}

/** The y-interval a vertical line x = X cuts from the capsule of leg [a, b] at radius r, or null. */
function capsuleInterval(X: number, a: Pt, b: Pt, r: number): [number, number] | null {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const c of [a, b]) {
    const dx = X - c.x;
    if (Math.abs(dx) <= r) {
      const s = Math.sqrt(r * r - dx * dx);
      lo = Math.min(lo, c.y - s);
      hi = Math.max(hi, c.y + s);
    }
  }
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  if (L > 0) {
    const nx = (-(b.y - a.y) / L) * r;
    const ny = ((b.x - a.x) / L) * r;
    const q = [
      { x: a.x + nx, y: a.y + ny },
      { x: b.x + nx, y: b.y + ny },
      { x: b.x - nx, y: b.y - ny },
      { x: a.x - nx, y: a.y - ny },
    ];
    for (let i = 0; i < 4; i++) {
      const p0 = q[i]!;
      const p1 = q[(i + 1) % 4]!;
      if ((X - p0.x) * (X - p1.x) > 0) continue;
      if (p0.x === p1.x) {
        lo = Math.min(lo, p0.y, p1.y);
        hi = Math.max(hi, p0.y, p1.y);
      } else {
        const y = p0.y + ((X - p0.x) / (p1.x - p0.x)) * (p1.y - p0.y);
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

/** Exact-per-scanline area of a polyline's round-capped, round-joined outline (midpoint rule in x). */
function scanlineArea(pts: readonly Pt[], r: number): number {
  const xs = pts.map((p) => p.x);
  const x0 = Math.min(...xs) - r;
  const x1 = Math.max(...xs) + r;
  const legs: Array<[Pt, Pt]> = [];
  for (let i = 0; i + 1 < pts.length; i++) legs.push([pts[i]!, pts[i + 1]!]);
  if (legs.length === 0) legs.push([pts[0]!, pts[0]!]);
  // The covered length JUMPS where a leg's rectangle has a vertical side, and a midpoint rule across a
  // jump is wrong by up to h·jump/2 (it was 1.9e-4 mm² on a right angle). So the x-range is split at
  // every abscissa where a piece starts or stops — disc extremes, rectangle corners — and each piece,
  // on which the length is continuous, is integrated on its own.
  const breaks = new Set<number>([x0, x1]);
  for (const [a, b] of legs) {
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const nx = L > 0 ? (-(b.y - a.y) / L) * r : 0;
    for (const c of [a, b]) for (const x of [c.x - r, c.x, c.x + r, c.x + nx, c.x - nx]) breaks.add(x);
  }
  const xsSorted = [...breaks].filter((x) => x >= x0 && x <= x1).sort((p, q) => p - q);
  const total = Math.min(400_000, Math.max(40_000, Math.ceil((x1 - x0) / (r / 400))));
  let area = 0;
  const iv: Array<[number, number]> = [];
  for (let s = 0; s + 1 < xsSorted.length; s++) {
    const lo = xsSorted[s]!;
    const hi = xsSorted[s + 1]!;
    if (hi - lo < 1e-15) continue;
    const n = Math.max(64, Math.ceil((total * (hi - lo)) / (x1 - x0)));
    const h = (hi - lo) / n;
    for (let k = 0; k < n; k++) area += h * coveredLength(lo + (k + 0.5) * h);
  }
  return area;

  function coveredLength(X: number): number {
    iv.length = 0;
    for (const [a, b] of legs) {
      const i = capsuleInterval(X, a, b, r);
      if (i) iv.push(i);
    }
    if (!iv.length) return 0;
    iv.sort((p, q) => p[0] - q[0]);
    let [lo, hi] = iv[0]!;
    let len = 0;
    for (let j = 1; j < iv.length; j++) {
      const [l, u] = iv[j]!;
      if (l > hi) {
        len += hi - lo;
        lo = l;
        hi = u;
      } else hi = Math.max(hi, u);
    }
    return len + (hi - lo);
  }
}

/** Closed form for a polyline whose every leg outruns the joins at both its ends (and nothing overlaps). */
function polylineClosedFormArea(pts: readonly Pt[], r: number): number {
  let L = 0;
  let joins = 0;
  for (let i = 0; i + 1 < pts.length; i++) L += Math.hypot(pts[i + 1]!.x - pts[i]!.x, pts[i + 1]!.y - pts[i]!.y);
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = Math.atan2(pts[i]!.y - pts[i - 1]!.y, pts[i]!.x - pts[i - 1]!.x);
    const b = Math.atan2(pts[i + 1]!.y - pts[i]!.y, pts[i + 1]!.x - pts[i]!.x);
    let th = Math.abs(b - a);
    if (th > Math.PI) th = TAU - th;
    joins += r * r * (th / 2 - Math.tan(th / 2));
  }
  return 2 * r * L + Math.PI * r * r + joins;
}

/** Points on the TRUE outline: every candidate at distance r from some part, kept only if nothing covers it. */
function trueBoundarySamples(chain: Chain, r: number): Pt[] {
  const out: Pt[] = [];
  const cand: Pt[] = [];
  const circle = (c: Pt): void => {
    for (let k = 0; k < 96; k++) cand.push({ x: c.x + r * Math.cos((TAU * k) / 96), y: c.y + r * Math.sin((TAU * k) / 96) });
  };
  for (const s of chain.segments) {
    circle(s.from);
    circle(s.to);
    if (s.kind === "line") {
      const L = Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y);
      if (L === 0) continue;
      const nx = -(s.to.y - s.from.y) / L;
      const ny = (s.to.x - s.from.x) / L;
      const k = Math.max(8, Math.ceil(L / (r / 4)));
      for (let i = 0; i <= k; i++) {
        const t = i / k;
        const x = s.from.x + t * (s.to.x - s.from.x);
        const y = s.from.y + t * (s.to.y - s.from.y);
        cand.push({ x: x + nx * r, y: y + ny * r }, { x: x - nx * r, y: y - ny * r });
      }
    } else {
      const a0 = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x);
      const sw = arcSweep(s) * (s.ccw ? 1 : -1);
      for (let i = 0; i <= 64; i++) {
        const a = a0 + (sw * i) / 64;
        for (const R of [s.radius + r, s.radius - r])
          if (R > 0) cand.push({ x: s.center.x + R * Math.cos(a), y: s.center.y + R * Math.sin(a) });
      }
    }
  }
  for (const p of cand) if (distToChain(p, chain) >= r * (1 - 1e-9)) out.push(p);
  return out;
}

function distToEdges(p: Pt, rings: readonly Ring[]): number {
  let d = Number.POSITIVE_INFINITY;
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++)
      d = Math.min(d, distToSegment(p, { kind: "line", from: ring[i]!, to: ring[(i + 1) % ring.length]! }));
  return d;
}

/** Nonzero winding over every ring — the union's holes wind the other way, so they read as outside. */
function insideRegion(p: Pt, rings: readonly Ring[]): boolean {
  let w = 0;
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      const cross = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
      if (a.y <= p.y) {
        if (b.y > p.y && cross > 0) w++;
      } else if (b.y <= p.y && cross < 0) w--;
    }
  return w !== 0;
}

interface Measure {
  exactArea: number;
  area: number;
  /** Between the two BOUNDARY curves. */
  hausdorff: number;
  /** Between the two REGIONS — what a clearance sees: how far either reaches beyond the other. */
  regionHausdorff: number;
  inward: number;
  outward: number;
  vertices: number;
}

function measure(rings: readonly Ring[], chain: Chain, r: number, exactArea: number, cap: "round" | "square"): Measure {
  const area = Math.abs(rings.reduce((t, ring) => t + ringSignedArea(ring), 0));
  const vertices = rings.reduce((t, ring) => t + ring.length, 0);
  if (cap !== "round" || rings.length === 0) {
    const inf = rings.length === 0 ? Number.POSITIVE_INFINITY : Number.NaN;
    return { exactArea, area, hausdorff: inf, regionHausdorff: inf, inward: inf, outward: inf, vertices };
  }
  let inward = 0;
  let outward = 0;
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      for (let k = 0; k < 8; k++) {
        const p = { x: a.x + ((b.x - a.x) * k) / 8, y: a.y + ((b.y - a.y) * k) / 8 };
        const d = distToChain(p, chain);
        inward = Math.max(inward, r - d);
        outward = Math.max(outward, d - r);
      }
    }
  let back = 0;
  let missed = 0;
  for (const p of trueBoundarySamples(chain, r)) {
    const d = distToEdges(p, rings);
    back = Math.max(back, d);
    if (!insideRegion(p, rings)) missed = Math.max(missed, d);
  }
  return {
    exactArea,
    area,
    hausdorff: Math.max(inward, outward, back),
    regionHausdorff: Math.max(outward, missed),
    inward,
    outward,
    vertices,
  };
}

/* ── the corpus ────────────────────────────────────────────────────────────────────────────────── */

interface Case {
  name: string;
  group?: string;
  chain: Chain;
  width: number;
  cap: "round" | "square";
  exactArea: number;
}

const P = (x: number, y: number): Pt => ({ x, y });

function lineCase(name: string, pts: Pt[], width: number, how: "closed" | "scan", group?: string): Case {
  const r = width / 2;
  const chain = polylineChain(pts.length === 1 ? [pts[0]!, pts[0]!] : pts);
  return {
    name,
    group,
    chain,
    width,
    cap: "round",
    exactArea: how === "closed" ? polylineClosedFormArea(pts, r) : scanlineArea(pts, r),
  };
}

function arcCase(name: string, start: Pt, mid: Pt, end: Pt, width: number): Case {
  const chain = arcThroughThreePoints([start, mid, end]);
  if ("kind" in chain) throw new Error(chain.detail);
  // `arcThroughThreePoints` may split at the mid point, so the closed form sums R·θ over every arc.
  const r = width / 2;
  let RTheta = 0;
  for (const s of chain.segments) {
    if (s.kind !== "arc") throw new Error("not an arc");
    assert.ok(r < s.radius, "the arc closed form needs r < R");
    RTheta += s.radius * arcSweep(s);
  }
  return { name, chain, width, cap: "round", exactArea: 2 * r * RTheta + Math.PI * r * r };
}

function corpus(): Case[] {
  const out: Case[] = [];
  // A REAL board: every track leg of interf_u (KiCad's own demo), 2-point legs as TrackView projects them.
  const board = importedBoard(
    readFileSync(fileURLToPath(new URL("../../model/__fixtures__/interf_u.kicad_pcb", import.meta.url)), "utf8"),
  );
  for (const t of board.tracks()) {
    const [a, b] = t.points;
    const r = t.widthMm / 2;
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    out.push({
      name: t.id,
      group: `interf_u.kicad_pcb legs`,
      chain: polylineChain(L === 0 ? [a, a] : [a, b]),
      width: t.widthMm,
      cap: "round",
      exactArea: 2 * r * L + Math.PI * r * r,
    });
  }
  // The seeded demo (Rail monitor): whole multi-point RUNS, 45° corners, as the router and diffpair hand them.
  for (const c of readConductors(demoBoard())) {
    const src = c.params;
    if (src.kind !== "run" || src.points.length < 2) continue;
    out.push(lineCase(c.node.id, src.points.map((p) => P(p.x, p.y)), src.widthMm, "scan", "Rail monitor runs"));
  }
  // Synthetic stress cases — each one a way a chain offset goes wrong.
  out.push(lineCase("straight 10 mm, w 0.25", [P(0, 0), P(10, 0)], 0.25, "closed"));
  out.push(lineCase("45° dogleg, w 0.2", [P(0, 0), P(5, 0), P(8, 3), P(12, 3)], 0.2, "closed"));
  out.push(lineCase("right angle, w 0.5", [P(0, 0), P(4, 0), P(4, 4)], 0.5, "closed"));
  out.push(lineCase("right angle, w 2.0", [P(0, 0), P(10, 0), P(10, 10)], 2.0, "closed"));
  out.push(lineCase("acute 20° V, w 0.3", [P(0, 0), P(6, 0), P(0, 6 * Math.tan(Math.PI / 9))], 0.3, "scan"));
  out.push(lineCase("very short legs, w 0.25", [P(0, 0), P(0.05, 0), P(0.08, 0.04), P(0.3, 0)], 0.25, "scan"));
  const stairs: Pt[] = [P(0, 0)];
  for (let i = 0; i < 20; i++) stairs.push(P(stairs[stairs.length - 1]!.x + 0.02, stairs[stairs.length - 1]!.y + (i % 2 ? 0.02 : 0)));
  out.push(lineCase("0.02 mm staircase, w 0.2", stairs, 0.2, "scan"));
  out.push(lineCase("hairpin, gap 0.1 < w 0.25", [P(0, 0), P(5, 0), P(5, 0.1), P(0, 0.1)], 0.25, "scan"));
  out.push(lineCase("exact reversal, w 0.3", [P(0, 0), P(5, 0), P(2, 0)], 0.3, "scan"));
  out.push(lineCase("self-crossing Z, w 0.3", [P(0, 0), P(4, 4), P(4, 0), P(0, 4)], 0.3, "scan"));
  out.push(lineCase("self-crossing loop with a hole, w 0.3", [P(1, -1), P(1, 3), P(3, 3), P(3, 1), P(-1, 1)], 0.3, "scan"));
  out.push(lineCase("zero-length leg (a dot), w 0.3", [P(1, 1), P(1, 1)], 0.3, "closed"));
  out.push(arcCase("90° arc R 2, w 0.25", P(2, 0), P(Math.SQRT2, Math.SQRT2), P(0, 2), 0.25));
  out.push(arcCase("tight 180° arc R 0.3, w 0.25", P(0.3, 0), P(0, 0.3), P(-0.3, 0), 0.25));
  // Square caps: no capsule can draw one, so only the op is measured, against 2r(L + 2r).
  out.push({ name: "square caps, 5 mm, w 0.4", chain: polylineChain([P(0, 0), P(5, 0)]), width: 0.4, cap: "square", exactArea: 0.4 * 5.4 });
  return out;
}

/* ── the two ways ──────────────────────────────────────────────────────────────────────────────── */

const registry = registerClipperKernel(builtinGeometryOperators(), { scale: 1e6 });

type Method = { name: string; run(c: Case): Ring[] | null };

function offsetOp(c: Case, tolerance: number): Ring[] {
  const out = evaluateGeometry(
    registry,
    "offset",
    { width: c.width, join: "round", cap: c.cap, tolerance },
    chainValue(c.chain),
    { dim: "1D", vertexCount: chainVertices(c.chain).length, closed: false, simple: chainIsSimple(c.chain) },
    { allowNonPortable: true, allowRemote: false, determinism: "required" },
  );
  if (out.kind === "refuse") throw new Error(`${c.name}: ${out.detail}`);
  if (out.value.dim !== "2D") throw new Error(`${c.name}: returned ${out.value.dim}`);
  return union(out.value.region.rings.map((r) => [...r]));
}

const METHODS: Method[] = [
  { name: "graphics offset, exact width, tol 0.005", run: (c) => offsetOp(c, TOL) },
  { name: "traceCopper (offset, keep-out side)", run: (c) => (c.cap !== "round" ? null : traceCopper(c.chain, c.width)) },
];

/* ── the checks ────────────────────────────────────────────────────────────────────────────────── */

/** KiCad's default `maxError`, the tolerance `traceCopper` declares — restated here, not imported. */
const TOL = 0.005;
/** Integer-nanometre grid rounding in the kernel, plus float noise. */
const GRID = 1e-6;
/** An upper bound on the true outline's perimeter: both flanks of every leg and a whole circle. */
const perimeterBound = (c: Case): number => 2 * chainLength(c.chain) + 2 * Math.PI * (c.width / 2);

test("graphics' offset at EDA's 0.005 mm is within 5 µm of the true outline on EVERY corpus case", () => {
  const cases = corpus();
  assert.ok(cases.length > 700, `only ${cases.length} cases — the board corpora did not load`);
  for (const c of cases) {
    const rings = offsetOp(c, TOL);
    assert.ok(rings.length > 0, `${c.name}: no copper`);
    const m = measure(rings, c.chain, c.width / 2, c.exactArea, c.cap);
    const d = m.area - m.exactArea;
    if (c.cap === "square") {
      // No flattening anywhere in a square-capped straight leg: the area is exact.
      assert.ok(Math.abs(d) < 1e-9, `${c.name}: ${m.area} vs ${m.exactArea}`);
      continue;
    }
    assert.ok(m.hausdorff <= TOL + GRID, `${c.name}: outlines ${m.hausdorff * 1000} µm apart`);
    assert.ok(Math.abs(d) <= TOL * perimeterBound(c), `${c.name}: area off by ${d} mm²`);
  }
});

test("traceCopper CONTAINS the true copper and reaches at most 5 µm beyond it — a keep-out on the safe side", () => {
  for (const c of corpus()) {
    if (c.cap !== "round") continue;
    const m = measure(traceCopper(c.chain, c.width), c.chain, c.width / 2, c.exactArea, c.cap);
    assert.ok(m.inward <= GRID, `${c.name}: the outline is ${m.inward * 1000} µm INSIDE the copper`);
    assert.ok(m.outward <= TOL + GRID, `${c.name}: the outline is ${m.outward * 1000} µm outside the copper`);
    assert.ok(m.regionHausdorff <= TOL + GRID, `${c.name}: regions ${m.regionHausdorff * 1000} µm apart`);
    assert.ok(m.area >= m.exactArea - GRID, `${c.name}: ${m.area} < ${m.exactArea}`);
    assert.ok(m.area - m.exactArea <= TOL * perimeterBound(c), `${c.name}: ${m.area - m.exactArea} mm² of extra clearance`);
  }
});

test("traceCopper takes a point list, a single point and an exact chain — and refuses a non-positive width", () => {
  const leg = traceCopper([P(0, 0), P(10, 0)], 0.25);
  const dot = traceCopper([P(1, 1)], 0.3);
  assert.equal(leg.length, 1);
  assert.equal(dot.length, 1, "a lone point is a dot of copper, not nothing");
  assert.throws(() => traceCopper([P(0, 0), P(1, 0)], 0), /positive finite width/);
  assert.throws(() => traceCopper([P(0, 0), P(1, 0)], Number.NaN), /positive finite width/);
});

test("the two reference derivations agree: scanline integral vs closed form, to 3e-6 mm²", () => {
  for (const [pts, w] of [
    [[P(0, 0), P(10, 0)], 0.25],
    [[P(0, 0), P(5, 0), P(8, 3), P(12, 3)], 0.2],
    [[P(0, 0), P(4, 0), P(4, 4)], 0.5],
    [[P(0, 0), P(10, 0), P(10, 10)], 2.0],
  ] as Array<[Pt[], number]>) {
    const scan = scanlineArea(pts, w / 2);
    const closed = polylineClosedFormArea(pts, w / 2);
    assert.ok(Math.abs(scan - closed) < 3e-6, `${JSON.stringify(pts)} w ${w}: scan ${scan} vs closed ${closed}`);
  }
});

test("print the accuracy table (TRACE_OUTLINE_TABLE=1)", () => {
  if (!process.env.TRACE_OUTLINE_TABLE) return;
  const rows: string[] = [];
  const cases = corpus();
  const groups = new Map<string, Case[]>();
  for (const c of cases) {
    const key = c.group ?? c.name;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const um = (x: number): string => (Number.isFinite(x) ? (x * 1000).toFixed(2) : Number.isNaN(x) ? "n/a" : "EMPTY");
  rows.push("| case | n | method | exact area mm² | Δarea mm² (worst) | Δarea rel (worst) | Hausdorff µm (outlines) | Hausdorff µm (regions) | inward µm | outward µm | vertices |");
  rows.push("| --- | --: | --- | --: | --: | --: | --: | --: | --: | --: | --: |");
  for (const [key, cs] of groups) {
    for (const m of METHODS) {
      let worstDelta = 0;
      let worstRel = 0;
      let h = 0;
      let hr = 0;
      let inw = 0;
      let outw = 0;
      let v = 0;
      let exact = 0;
      let na = false;
      for (const c of cs) {
        const rings = m.run(c);
        if (rings === null) {
          na = true;
          break;
        }
        const x = measure(rings, c.chain, c.width / 2, c.exactArea, c.cap);
        const d = x.area - x.exactArea;
        if (Math.abs(d) >= Math.abs(worstDelta)) worstDelta = d;
        worstRel = Math.max(worstRel, Math.abs(d) / x.exactArea);
        h = Number.isNaN(x.hausdorff) || Number.isNaN(h) ? Number.NaN : Math.max(h, x.hausdorff);
        hr = Number.isNaN(x.regionHausdorff) || Number.isNaN(hr) ? Number.NaN : Math.max(hr, x.regionHausdorff);
        inw = Number.isNaN(x.inward) || Number.isNaN(inw) ? Number.NaN : Math.max(inw, x.inward);
        outw = Number.isNaN(x.outward) || Number.isNaN(outw) ? Number.NaN : Math.max(outw, x.outward);
        v += x.vertices;
        exact += x.exactArea;
      }
      if (na) {
        rows.push(`| ${key} | ${cs.length} | ${m.name} | — | cannot draw this cap | | | | | | |`);
        continue;
      }
      rows.push(
        `| ${key} | ${cs.length} | ${m.name} | ${exact.toFixed(5)} | ${worstDelta.toExponential(2)} | ${worstRel.toExponential(2)} | ${um(h)} | ${um(hr)} | ${um(inw)} | ${um(outw)} | ${v} |`,
      );
    }
  }
  console.log(rows.join("\n"));
});

// THE FIXTURES. Each states its geometry once, in the Geometry op form, and its invariants. We author all of them
// (CC0 data; docs/geometry-conformance.md); generated families are a generator and a seed, never stored meshes.
// Coordinates follow the 2026-10-14 experiments (docs/research/sources/2026-10-14/experiments): primitives stand on
// z = 0, centred in x and y, so the references measured there apply unchanged.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { readStepPmi, writeStepPmi } from "@commandagi/3d-core/step-pmi";
import { graphDifference, pmiGraph } from "@commandagi/3d-core/step-pmi-graph";
import type { Body, Frame, Geometry, Op, Profile, Selector, Tolerance, Vec3 } from "../../src/ui/model/geometry";
import { isRefusal, occFromRead, refuse } from "../../src/ui/model/geometry";
import { type RebuildResult, rebuild } from "../../src/ui/model/rebuild";
import type { Loop2D } from "../../src/ui/model/sketch/loops";
import { curveStations, frameTurn, sampleCurve, splineAt, splineOf } from "../../src/ui/model/space-curve";
import { threadGroove } from "../../src/ui/model/thread-profile";
import { type Ctx, type Fixture, Refused } from "./harness";

const PI = Math.PI;
const deg = (d: number) => (d * PI) / 180;
const Z: Vec3 = [0, 0, 1];

// ── builders ───────────────────────────────────────────────────────────────────────────────────────

/** A box standing on `at` (the centre of its bottom face). */
const boxOp = (size: Vec3, at: Vec3): Op => ({ op: "box", size, center: [at[0], at[1], at[2] + size[2] / 2] });
const box = (c: Ctx, x: number, y: number, z: number, at: Vec3 = [0, 0, 0]) => c.op(boxOp([x, y, z], at));
const cyl = (c: Ctx, r: number, h: number, at: Vec3 = [0, 0, 0], axis: Vec3 = Z) => c.op({ op: "cylinder", radius: r, height: h, at, axis });
const fuse = (c: Ctx, ...bs: Body[]) => c.op({ op: "fuse", bodies: bs.map((_, i) => `b${i}`) }, Object.fromEntries(bs.map((b, i) => [`b${i}`, b])));
const cut = (c: Ctx, a: Body, ...tools: Body[]) =>
  c.op({ op: "cut", body: "a", tools: tools.map((_, i) => `t${i}`) }, { a, ...Object.fromEntries(tools.map((b, i) => [`t${i}`, b])) });
const intersect = (c: Ctx, a: Body, b: Body) => c.try({ op: "intersect", bodies: ["a", "b"] }, { a, b });
const fillet = (c: Ctx, b: Body, edges: Selector, radius: number, continuity?: "G1" | "G2" | "G3") =>
  c.op({ op: "fillet", body: "b", edges, radius, continuity }, { b });
const rot = (c: Ctx, b: Body, degrees: number, origin: Vec3 = [0, 0, 0], axis: Vec3 = Z) =>
  c.op({ op: "rotate", body: "b", axisOrigin: origin, axisDir: axis, angle: deg(degrees) }, { b });
const move = (c: Ctx, b: Body, by: Vec3) => c.op({ op: "translate", body: "b", by }, { b });
const within = (min: Vec3, max: Vec3): Selector => ({ by: "within", min, max });
const and = (...of: Selector[]): Selector => ({ by: "and", of });

/** Sketch planes: XY, and XZ (its normal is −y, so (x, z) turn counter-clockwise about it). */
const XY: Frame = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
const XZ: Frame = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0] };
const at = (f: Frame, origin: Vec3): Frame => ({ ...f, origin });
const polygon = (pts: [number, number][]): Loop2D => pts.map((a, i) => ({ type: "line", a, b: pts[(i + 1) % pts.length]! }));
/** One region of straight edges, with holes. */
const profile = (frame: Frame, outer: [number, number][], ...holes: [number, number][][]): Profile => ({
  frame,
  regions: [{ outer: polygon(outer), holes: holes.map(polygon) }],
});
const square = (a: number): [number, number][] => [[-a / 2, -a / 2], [a / 2, -a / 2], [a / 2, a / 2], [-a / 2, a / 2]];

/** Closed forms. */
const roundedEdge = (r: number, len: number) => (1 - PI / 4) * r * r * len;
const roundedBox = (a: number, b: number, c: number, r: number) =>
  a * b * c - (4 - PI) * r * r * (a + b + c - 6 * r) - (8 - (4 * PI) / 3) * r * r * r;

// ── the heat sink (after FuruRok; experiments/heatsink.py) ───────────────────────────────────────────

const FINS = [-28, -14, 0, 14, 28];
const HS_R = 2;
const HOLE_R = 2.5;
const heatSink = (c: Ctx) => fuse(c, box(c, 70, 40, 5), ...FINS.map((x) => box(c, 2, 40, 15, [x, 0, 5])));
/** The ten concave fin-root edges: along y, at z = 5, between the outer fins' outer faces. */
const ROOTS: Selector = and(within([-29.5, -21, 5], [29.5, 21, 5]), { by: "parallel", axis: [0, 1, 0] });
const hole = (c: Ctx, gap: number) => cyl(c, HOLE_R, 20, [1 + HS_R + gap + HOLE_R, 0, -5]);
const HEAT_SINK_CLEAR = 14000 + 6000 + 10 * roundedEdge(HS_R, 40) - PI * HOLE_R * HOLE_R * 5;

function rootsFilleted(c: Ctx, b: Body): Body {
  c.check("ten fin-root edges", c.count(b, "edges", ROOTS) === 10, `${c.count(b, "edges", ROOTS)}`);
  return fillet(c, b, ROOTS, HS_R);
}
const holeThenFillet = (c: Ctx, gap: number) => rootsFilleted(c, cut(c, heatSink(c), hole(c, gap)));
const filletThenHole = (c: Ctx, gap: number) => cut(c, rootsFilleted(c, heatSink(c)), hole(c, gap));

// ── the saddle (experiments/g2blend.py) ──────────────────────────────────────────────────────────────

const saddle = (c: Ctx) => fuse(c, cyl(c, 10, 40, [-20, 0, 0], [1, 0, 0]), cyl(c, 5, 16));
/** The intersection curve of the boss and the main cylinder: z between 8.66 and 10, spanning the boss. */
const SADDLE_EDGE: Selector = within([-5.01, -5.01, 8.0], [5.01, 5.01, 10.01]);

// ── the blade wheel (experiments/seam.py) ────────────────────────────────────────────────────────────

const HUB_R = 15, HUB_H = 10, BLADES = 5, T = 3, L = 12;
const HALF = (Math.asin(T / 2 / HUB_R) * 180) / PI;

function wheel(c: Ctx, theta: number, z0: number, z1: number, rounded: boolean): Body {
  let hub = rot(c, cyl(c, HUB_R, HUB_H), theta);
  const blades: Body[] = [];
  for (let i = 0; i < BLADES; i++) {
    let blade = box(c, L + 1, T, z1 - z0, [HUB_R - 1 + (L + 1) / 2, 0, z0]);
    if (rounded) blade = fillet(c, blade, { by: "parallel", axis: [1, 0, 0] }, 1);
    blades.push(rot(c, blade, (360 * i) / BLADES));
  }
  hub = fuse(c, hub, ...blades);
  return hub;
}
const BLADE_ROOTS: Selector = {
  by: "onCylinder",
  origin: [0, 0, 0],
  axis: Z,
  radius: HUB_R,
  sectors: Array.from({ length: BLADES }, (_, i) => ({ from: (360 * i) / BLADES - HALF, to: (360 * i) / BLADES + HALF })),
};

/** One seam sweep: the same solid at every theta; the success set and the volume must not move. */
function seamSweep(c: Ctx, full: boolean, z0: number, z1: number, rounded: boolean, expectEdges: number) {
  const thetas = full ? Array.from({ length: 25 }, (_, i) => i * 3) : [0, 6, 12, 21, 36, 66];
  const volumes: number[] = [];
  const failed: number[] = [];
  for (const theta of thetas) {
    c.scope = `theta=${theta}`;
    let r: Body | ReturnType<typeof c.try>;
    try {
      const w = wheel(c, theta, z0, z1, rounded);
      const n = c.count(w, "edges", BLADE_ROOTS);
      c.check(`theta ${theta}: ${expectEdges} or more root edges`, n >= expectEdges, `${n}`);
      r = c.try({ op: "fillet", body: "w", edges: BLADE_ROOTS, radius: 1 }, { w });
    } catch (e) {
      failed.push(theta);
      continue;
    }
    if (isRefusal(r)) {
      failed.push(theta);
      c.value(`theta=${theta}`, `refused:${r.code}`);
      continue;
    }
    const m = c.record(`theta=${theta}`, r);
    if (m.volume !== null) volumes.push(m.volume);
  }
  c.scope = "";
  c.value("built", `${thetas.length - failed.length}/${thetas.length}`);
  c.value("failed thetas", failed.join(",") || "none");
  c.check("every seam position builds", failed.length === 0, `failed at ${failed.join(", ")}`);
  if (volumes.length > 1) {
    const spread = (Math.max(...volumes) - Math.min(...volumes)) / Math.max(...volumes);
    c.value("volume spread (rel)", spread, false);
    c.check("one volume at every seam position (1e-6 relative)", spread <= 1e-6, spread.toExponential(2));
  }
}

// ── boolean identities on seeded pairs ───────────────────────────────────────────────────────────────

/** mulberry32: a seeded generator, so a pair list is a seed, never stored geometry. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pairs of boxes and cylinders on a 1 mm grid, so faces coincide and cylinders touch boxes often. */
function pairOps(seed: number): [Op, Op] {
  const r = prng(seed);
  const i = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const shape = (): Op => {
    const at: Vec3 = [i(-3, 3), i(-3, 3), i(0, 3)];
    return r() < 0.5
      ? boxOp([i(2, 8), i(2, 8), i(2, 8)], at)
      : { op: "cylinder", radius: i(1, 4), height: i(2, 8), at };
  };
  return [shape(), shape()];
}

function identities(c: Ctx, pairs: number, tolRel: number) {
  let checked = 0;
  for (let seed = 1; seed <= pairs; seed++) {
    c.scope = `pair ${seed}`;
    const [oa, ob] = pairOps(seed);
    const a = c.op(oa);
    const b = c.op(ob);
    const va = c.measure(a).volume!;
    const vb = c.measure(b).volume!;
    const u = c.try({ op: "fuse", bodies: ["a", "b"] }, { a, b });
    const n = intersect(c, a, b);
    const d = c.try({ op: "cut", body: "a", tools: ["b"] }, { a, b });
    // An empty intersection is refused as "no solid": its volume is 0. The identities still catch a wrong one.
    const vi = isRefusal(n) ? (n.code === "invalid_result" ? 0 : null) : c.measure(n).volume;
    const vu = isRefusal(u) ? null : c.measure(u).volume;
    const vd = isRefusal(d) ? (d.code === "invalid_result" ? 0 : null) : c.measure(d).volume;
    const scale = Math.max(va, vb);
    if (vu === null || vi === null || vd === null) {
      c.check(`pair ${seed}: every boolean answers`, false, `union ${vu}, intersection ${vi}, difference ${vd}`);
      continue;
    }
    c.check(`pair ${seed}: V(A∪B) + V(A∩B) = V(A) + V(B)`, Math.abs(vu + vi - va - vb) <= tolRel * scale, `${vu} + ${vi} vs ${va} + ${vb}`);
    c.check(`pair ${seed}: V(A−B) = V(A) − V(A∩B)`, Math.abs(vd - (va - vi)) <= tolRel * scale, `${vd} vs ${va} − ${vi}`);
    c.value(`pair ${seed}`, `${vu.toPrecision(10)}|${vi.toPrecision(10)}|${vd.toPrecision(10)}`);
    checked++;
  }
  c.scope = "";
  c.value("pairs checked", checked);
}

// ── the fixtures ─────────────────────────────────────────────────────────────────────────────────────

/** Issue #10's part: a 50 x 50 x 30 box, its four top edges R3. */
const roundedTopBox = (c: Ctx) => fillet(c, box(c, 50, 50, 30), within([-26, -26, 30], [26, 26, 30]), 3);
const TOP_FACE: Selector = within([-26, -26, 30], [26, 26, 30]);

/**
 * Where two R-rounded edges meet at a sharp vertical corner, the two removed regions overlap by
 * ∫₀ᴿ (R − √(R² − t²))² dt = R³(5/3 − π/2): added back once per corner.
 */
const cornerOverlap = (r: number) => r ** 3 * (5 / 3 - PI / 2);
/** Issue #10's outer solid: 50 × 50 × 30, the four top edges R3, the vertical edges sharp. */
const ROUNDED_TOP = 50 * 50 * 30 - 4 * roundedEdge(3, 50) + 4 * cornerOverlap(3);
/**
 * The open shell: the outer solid less its cavity. The cavity is 46 × 46 × 28 (z 2–30) less, along each of its four
 * top sides, the strip outside the inner R1 round (y 22–23, z 27–30: 3 − π/4 per unit length) and the opening's
 * rim above it, with the corners' overlaps added back (the R1 overlap below z = 28, a 1 × 1 × 2 block above).
 */
const OPEN_SHELL = ROUNDED_TOP - (46 * 46 * 28 - 4 * 46 * (3 - PI / 4) + 4 * (cornerOverlap(1) + 2));
/** The closed shell: the outer solid less its inward offset, 46 × 46 × 26 with top edges R1. */
const CLOSED_SHELL = ROUNDED_TOP - (46 * 46 * 26 - 4 * roundedEdge(1, 46) + 4 * cornerOverlap(1));

// ── sweeps along curves in space (2026-10-22) ────────────────────────────────────────────────────────────

const unit3 = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const V3 = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k],
};
/** The plane through `origin` normal to `tangent`, its u axis `x` projected onto it. */
function normalPlane(origin: Vec3, tangent: Vec3, x: Vec3 = [0, 0, 1]): Frame {
  const n = unit3(tangent);
  let u: Vec3 = [x[0] - n[0] * dot3(x, n), x[1] - n[1] * dot3(x, n), x[2] - n[2] * dot3(x, n)];
  if (Math.hypot(...u) < 1e-9) u = [1, 0, 0];
  u = unit3(u);
  return { origin, u, v: cross3(n, u), n };
}
const discAt = (f: Frame, r: number): Profile => ({ frame: f, regions: [{ outer: [{ type: "circle", center: [0, 0], radius: r }], holes: [] }] });
const ringAt = (f: Frame, ro: number, ri: number): Profile => ({
  frame: f,
  regions: [{ outer: [{ type: "circle", center: [0, 0], radius: ro }], holes: [[{ type: "circle", center: [0, 0], radius: ri }]] }],
});
const rectAt = (f: Frame, w: number, h: number): Profile => profile(f, [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]);
/** A right-handed helix about z through (R, 0, 0) at z = 0: its point and unit tangent at angle φ. */
const helixAt = (R: number, pitch: number, phi: number) => {
  const c = pitch / (2 * PI);
  return { p: [R * Math.cos(phi), R * Math.sin(phi), c * phi] as Vec3, t: unit3([-R * Math.sin(phi), R * Math.cos(phi), c]) };
};
const helixLength = (R: number, pitch: number, turns: number) => turns * Math.hypot(2 * PI * R, pitch);
/** The planar face of a body whose centre is nearest `point`, and the direction of its longest straight edge. */
function endFace(c: Ctx, b: Body, point: Vec3): { center: Vec3; long: Vec3 | null } {
  const r = c.g.read;
  const faces = r.getFaces(b.handle as number).filter((f) => r.getFaceType(f) === "plane");
  const face = faces.reduce((best, f) => (Math.hypot(...r.faceCenter(f).map((v, i) => v - point[i]!)) < Math.hypot(...r.faceCenter(best).map((v, i) => v - point[i]!)) ? f : best));
  let long: Vec3 | null = null;
  let most = 0;
  for (const e of r.getEdges(face)) {
    const pts = r.discretizeEdge(e, 2);
    const a = pts[0]!, b = pts[pts.length - 1]!;
    const l = Math.hypot(...b.map((v, i) => v - a[i]!));
    if (l > most) {
      most = l;
      long = unit3(b.map((v, i) => v - a[i]!) as Vec3);
    }
  }
  return { center: r.faceCenter(face), long };
}

export const FIXTURES: Fixture[] = [
  {
    id: "F01",
    title: "one box edge, G1, R4",
    families: ["analytic", "validity", "differential"],
    reference: "closed form 8000 − (1 − π/4)·16·20 = 7931.327412 (both kernels, 2026-10-14)",
    run(c) {
      const b = fillet(c, box(c, 20, 20, 20), { by: "near", point: [0, 10, 20] }, 4);
      c.near("volume", c.record("result", b).volume, 8000 - roundedEdge(4, 20), 1e-6);
    },
  },
  {
    id: "F02",
    title: "twelve box edges, G1, R4",
    families: ["analytic", "validity", "differential"],
    reference: "closed form abc − (4−π)R²(a+b+c−6R) − (8−4π/3)R³ = 7261.639942",
    run(c) {
      const b = fillet(c, box(c, 20, 20, 20), { by: "all" }, 4);
      c.near("volume", c.record("result", b).volume, roundedBox(20, 20, 20, 4), 1e-6);
    },
  },
  {
    id: "F03",
    title: "cylinder–cylinder saddle, G1, R1.5",
    families: ["validity", "differential"],
    reference: "OCCT 8.0.1 13071.909914, SMLib 13071.858903 (2026-10-14; they differ by 3.9e-6)",
    run(c) {
      const s = saddle(c);
      c.check("one saddle edge", c.count(s, "edges", SADDLE_EDGE) >= 1, `${c.count(s, "edges", SADDLE_EDGE)}`);
      const b = fillet(c, s, SADDLE_EDGE, 1.5);
      c.near("volume against OCCT 8.0.1's", c.record("result", b).volume, 13071.909914, 1e-5);
    },
  },
  {
    id: "F04",
    title: "one box edge, G2 and G3 blends",
    families: ["validity", "differential"],
    reference: "between the sharp edge and the G1 round: 7931.33 < V < 8000 (SMLib 7956.69 / 7966.08)",
    run(c) {
      for (const k of ["G2", "G3"] as const) {
        const b = fillet(c, box(c, 20, 20, 20), { by: "near", point: [0, 10, 20] }, 4, k);
        const v = c.record(k, b).volume ?? NaN;
        c.check(`${k}: volume between the G1 round and the sharp box`, v > 8000 - roundedEdge(4, 20) && v < 8000, `${v}`);
      }
    },
  },
  {
    id: "F05",
    title: "saddle, G2 and G3 blends",
    families: ["validity", "differential"],
    reference: "volume between the G1 round and the unrounded union (SMLib, 2026-10-14)",
    run(c) {
      const vSharp = c.measure(saddle(c)).volume!;
      for (const k of ["G2", "G3"] as const) {
        const b = fillet(c, saddle(c), SADDLE_EDGE, 1.5, k);
        const v = c.record(k, b).volume ?? NaN;
        // A concave blend adds material: more than the sharp union, less than the G1 round.
        c.check(`${k}: volume between the sharp union and the G1 round`, v > vSharp && v < 13071.91, `${vSharp} < ${v} < 13071.91`);
      }
    },
  },
  {
    id: "F06",
    title: "heat sink, fillet clear of the hole, both orders",
    families: ["analytic", "order", "validity", "differential"],
    reference: "closed form 14000 + 6000 + 10·40·(4−π) − 6.25π·5 = 20245.188168",
    run(c) {
      c.near("hole then fillet", c.record("hole-first", holeThenFillet(c, 1)).volume, HEAT_SINK_CLEAR, 1e-6);
      c.near("fillet then hole", c.record("fillet-first", filletThenHole(c, 1)).volume, HEAT_SINK_CLEAR, 1e-6);
    },
  },
  {
    id: "F07",
    title: "heat sink, fillet foot touching the hole, hole first",
    families: ["refusal-honesty", "validity", "differential"],
    reference: "a clean refusal, or the fillet-then-hole result (both kernels refused, 2026-10-14)",
    run(c) {
      const reference = c.measure(filletThenHole(c, 0)).volume!;
      const p = cut(c, heatSink(c), hole(c, 0));
      const r = c.try({ op: "fillet", body: "p", edges: ROOTS, radius: HS_R }, { p });
      if (isRefusal(r)) c.value("answer", `refused:${r.code}`);
      else c.near("equals fillet-then-hole", c.record("result", r).volume, reference, 1e-6);
    },
  },
  {
    id: "F08",
    title: "heat sink, fillet overlapping the hole by 0.5, hole first",
    families: ["order", "validity", "differential"],
    reference: "equals fillet-then-hole within 1e-6 (20245.173230 in both kernels); OCCT 8.0.1 gave 20245.009466",
    run(c) {
      const reference = c.record("fillet-first", filletThenHole(c, -0.5)).volume!;
      c.near("hole first equals fillet first", c.record("hole-first", holeThenFillet(c, -0.5)).volume, reference, 1e-6);
    },
  },
  {
    id: "F09",
    title: "issue #10: rounded box shelled 2 inward, top open",
    families: ["determinism", "validity", "differential"],
    reference:
      "closed form 15775.2 (each kept face moved 2 inward, the opening's side faces standing on its edge; a grid integration gives 15774.6). " +
      "Measured 2026-10-14: OCCT 8.0.1 18356.51 (20 of 20), SMLib 17017.92 (19) and 17055.61 (1); OCCT 7.4's 18356.51 fails OCCT's own check",
    run(c) {
      const b = roundedTopBox(c);
      const s = c.op({ op: "shell", body: "b", thickness: 2, openings: TOP_FACE }, { b });
      c.near("volume", c.record("result", s).volume, OPEN_SHELL, 1e-6);
    },
  },
  {
    id: "F10",
    title: "rounded box shelled closed",
    families: ["determinism", "validity", "differential"],
    reference: "closed form 19647.18: the rounded box less its inward offset (46 × 46 × 26, top edges R1); both kernels 19647.17 (2026-10-14)",
    run(c) {
      const b = roundedTopBox(c);
      const s = c.op({ op: "shell", body: "b", thickness: 2, openings: null }, { b });
      c.near("volume", c.record("result", s).volume, CLOSED_SHELL, 1e-6);
    },
  },
  {
    id: "F11",
    title: "issue #1: a solid fused with its mirror across trimmed coincident faces",
    families: ["boolean-identities", "validity", "differential"],
    reference: "V(A∪A') = 2·V(A): the mirror shares only a face (V(A∩A') = 0)",
    run(c) {
      // A slab against x = 0 with a half hole cut into that face, so the shared face is trimmed.
      const a = cut(c, box(c, 20, 20, 10, [10, 0, 0]), cyl(c, 3, 10, [0, 0, 0]));
      const m = c.op({ op: "mirror", body: "a", planeOrigin: [0, 0, 0], planeNormal: [1, 0, 0] }, { a });
      const va = c.record("A", a).volume!;
      const u = c.op({ op: "fuse", bodies: ["a", "m"] }, { a, m });
      const mu = c.record("union", u);
      c.near("V(A∪A') = 2·V(A)", mu.volume, 2 * va, 1e-9);
      c.check("one solid", mu.solids === 1, `${mu.solids}`);
    },
  },
  {
    id: "F12",
    title: "issue #2: a fillet given another body's edges",
    families: ["atomicity", "refusal-honesty"],
    reference: "refused, and both bodies unchanged",
    run(c) {
      const a = box(c, 10, 10, 10);
      const b = box(c, 10, 10, 10, [30, 0, 0]);
      const before = [c.record("A", a), c.record("B", b)];
      // The edges of B, asked of A: nothing on A lies there.
      const r = c.try({ op: "fillet", body: "a", edges: within([24, -6, 9], [36, 6, 11]), radius: 1 }, { a, b });
      c.check("refused", isRefusal(r), isRefusal(r) ? r.code : "succeeded");
      const after = [c.measure(a), c.measure(b)];
      c.check("A unchanged", after[0].volume === before[0].volume && after[0].faces === before[0].faces);
      c.check("B unchanged", after[1].volume === before[1].volume && after[1].faces === before[1].faces);
    },
  },
  {
    id: "F13",
    title: "issue #3: oblique linear extrusion",
    families: ["analytic", "validity", "differential"],
    reference: "volume = profile area × height: 100 · 20/√2",
    run(c) {
      const d = Math.SQRT1_2;
      const b = c.op({ op: "extrude", profile: profile(XY, square(10)), direction: [d, 0, d], distance: 20 });
      c.near("volume", c.record("result", b).volume, 100 * 20 * d, 1e-9);
    },
  },
  {
    id: "F14",
    title: "issue #4: operands moved before the boolean, then filleted",
    families: ["rigid-motion", "validity", "differential"],
    reference: "the same volume and counts as the unmoved build",
    run(c) {
      const build = (by: Vec3, turn: number) => {
        const plate = rot(c, move(c, box(c, 40, 30, 8), by), turn, by);
        const boss = rot(c, move(c, cyl(c, 6, 12, [0, 0, 8]), by), turn, by);
        const u = fuse(c, plate, boss);
        // The boss's foot circle, wherever it was moved: in the plane z = 8 above the moved origin, within 7 of it.
        const foot = within([by[0] - 7, by[1] - 7, by[2] + 8], [by[0] + 7, by[1] + 7, by[2] + 8]);
        return fillet(c, u, and(foot, { by: "round" }), 1);
      };
      const home = c.record("home", build([0, 0, 0], 0));
      const moved = c.record("moved", build([37.3, -12.1, 5.7], 30));
      c.near("volume after the move", moved.volume, home.volume!, 1e-9);
      c.check("same faces", moved.faces === home.faces, `${moved.faces} vs ${home.faces}`);
    },
  },
  {
    id: "F15",
    title: "five straight blade roots, seam swept through a blade pitch",
    families: ["seam-invariance", "validity", "differential"],
    reference: "one success set and one volume (2026-10-14: OCCT 25/25; SMLib refused at 6, 9, 63, 66°)",
    timeoutMs: 600_000,
    run(c, { full }) {
      seamSweep(c, full, 0, HUB_H, false, 2 * BLADES);
    },
  },
  {
    id: "F16",
    title: "smooth closed blade-root chains, seam swept",
    families: ["seam-invariance", "validity", "differential"],
    reference: "one success set and one volume (2026-10-14: OCCT 25/25 with a 2.5e-6 spread; SMLib 19/25)",
    timeoutMs: 900_000,
    run(c, { full }) {
      seamSweep(c, full, 2, 8, true, 8 * BLADES);
    },
  },
  {
    id: "F17",
    title: "remove a fillet",
    families: ["analytic", "validity", "differential"],
    reference: "back to the unrounded box: 30·20·10 = 6000, 6 faces (KNOWN_ISSUES: remove_fillet removed nothing)",
    run(c) {
      const b = fillet(c, box(c, 30, 20, 10), { by: "parallel", axis: Z }, 3);
      const r = c.op({ op: "removeFaces", body: "b", faces: { by: "round" } }, { b });
      const m = c.record("result", r);
      c.near("volume", m.volume, 6000, 1e-9);
      c.check("six faces", m.faces === 6, `${m.faces}`);
    },
  },
  {
    id: "F18",
    title: "issue #8: fillet on a 0.001 mm box",
    families: ["refusal-honesty", "validity"],
    reference: "an answer or a refusal within 10 s",
    timeoutMs: 10_000,
    run(c) {
      const s = 0.001;
      const b = box(c, s, s, s);
      const r = c.try({ op: "fillet", body: "b", edges: { by: "all" }, radius: s * 0.2 }, { b });
      if (isRefusal(r)) c.value("answer", `refused:${r.code}`);
      else c.near("volume", c.record("result", r).volume, roundedBox(s, s, s, s * 0.2), 1e-6);
    },
  },
  {
    id: "F19",
    title: "boolean identities on seeded pairs of boxes and cylinders",
    families: ["boolean-identities", "validity", "differential"],
    reference: "V(A∪B) + V(A∩B) = V(A) + V(B); V(A−B) = V(A) − V(A∩B), within 1e-6 of the larger operand; seeds 1–50 (mulberry32)",
    timeoutMs: 300_000,
    run(c, { full }) {
      identities(c, full ? 200 : 50, 1e-6);
    },
  },
  {
    id: "F20",
    title: "chained sheet-metal flanges, unfolded",
    families: ["analytic", "validity", "differential"],
    reference:
      "flat length = base + Σ (wall + bend allowance), volume = t × 50 × flat length; folded volume = sheet + Σ (bend + wall) " +
      "(docs/research/cad-kernels.md § weakness 3); a plate 40·30·2 with a flange (wall 10, R2, 90°) and one on that " +
      "flange's end, 3600 + 180π, unfolded with k = 0.5 (bends develop θ(r + t/2)) keeps its volume and is 2 thick",
    run(c) {
      const t = 2, r = 2;
      {
        // Base 50 × 30 × 2; flange A (20, 90°) on the front edge; flange B (10, 90°) on A's far inner edge, which
        // stands at y = -15 - r, z = t + r + 20.
        const k = 0.44, a = 20, b = 10;
        const flange = (point: Vec3, length: number) => ({ edge: { by: "near" as const, point }, length, angle: PI / 2, thickness: t, bendRadius: r });
        const A = flange([0, -15, t], a);
        const B = flange([0, -15 - r, t + r + a], b);
        const sheet = box(c, 50, 30, t);
        const withA = c.op({ op: "flange", body: "b", ...A }, { b: sheet });
        const bend = (PI / 4) * ((r + t) ** 2 - r ** 2) * 50;
        const folded = c.record("folded", c.op({ op: "flange", body: "b", ...B }, { b: withA }));
        c.near("folded volume", folded.volume, 50 * 30 * t + 2 * bend + (a + b) * t * 50, 1e-6);
        const dev = (wall: number) => wall + (PI / 2) * (r + k * t);
        const length = 30 + dev(a) + dev(b);
        const unfold: Op = { op: "unfold", body: "s", flanges: [{ ...A, on: "s" }, { ...B, on: "a" }], kFactor: k };
        const flat = c.record("flat", c.op(unfold, { s: sheet, a: withA }));
        const size = flat.bounds ? [0, 1, 2].map((i) => flat.bounds!.max[i]! - flat.bounds!.min[i]!) : null;
        c.near("flat length", size?.[1] ?? null, length, 1e-9);
        c.near("flat width", size?.[0] ?? null, 50, 1e-9);
        c.near("flat thickness", size?.[2] ?? null, t, 1e-9);
        c.near("flat volume", flat.volume, t * 50 * length, 1e-6);
      }
      {
        const wall = 10;
        const bent = 2400 + 2 * ((PI / 4) * ((r + t) ** 2 - r * r) * 30) + 2 * t * wall * 30;
        const plate = box(c, 40, 30, t);
        const first = { edge: { by: "near" as const, point: [20, 0, t] as Vec3 }, length: wall, angle: PI / 2, thickness: t, bendRadius: r };
        const one = c.op({ op: "flange", body: "b", ...first }, { b: plate });
        c.near("one flange", c.record("one flange", one).volume, 2400 + (PI / 4) * 12 * 30 + t * wall * 30, 1e-6);
        // The first wall stands on x ∈ [22, 24] up to z = t + r + wall = 14; the second flange bends off its outer top edge.
        const second = { edge: { by: "near" as const, point: [20 + r + t, 0, t + r + wall] as Vec3 }, length: wall, angle: PI / 2, thickness: t, bendRadius: r };
        const two = c.op({ op: "flange", body: "b", ...second }, { b: one });
        c.near("two flanges", c.record("two flanges", two).volume, bent, 1e-6);
        const unfold: Op = { op: "unfold", body: "p", flanges: [{ ...first, on: "p" }, { ...second, on: "o" }], kFactor: 0.5 };
        const m = c.record("end flat", c.op(unfold, { p: plate, o: one }));
        c.near("the flat keeps the volume", m.volume, bent, 1e-6);
        const ext = m.bounds ? Math.min(...m.bounds.max.map((x, i) => x - m.bounds!.min[i]!)) : null;
        c.near("the flat is one sheet thick", ext, t, 1e-6);
      }
    },
  },
  // ── beyond the first twenty ──────────────────────────────────────────────────────────────────────
  {
    id: "F21",
    title: "rigid motion: the heat sink moved and turned",
    families: ["rigid-motion", "validity"],
    reference: "the same volume and counts as the heat sink at home",
    run(c) {
      const home = c.record("home", filletThenHole(c, 1));
      const m = c.op(
        { op: "rotate", body: "b", axisOrigin: [3, -2, 1], axisDir: [1, 1, 1], angle: deg(37) },
        { b: move(c, filletThenHole(c, 1), [101.5, -47.25, 12.125]) },
      );
      const moved = c.record("moved", m);
      c.near("volume", moved.volume, home.volume!, 1e-9);
      c.check("same faces and edges", moved.faces === home.faces && moved.edges === home.edges, `${moved.faces}/${moved.edges} vs ${home.faces}/${home.edges}`);
    },
  },
  {
    id: "F22",
    title: "order: the fins fused in three orders",
    families: ["order", "validity"],
    reference: "one volume and one face count whatever the order",
    run(c) {
      const orders = [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [2, 0, 4, 1, 3]];
      const ms = orders.map((o, i) =>
        c.record(`order ${i}`, fuse(c, box(c, 70, 40, 5), ...o.map((k) => box(c, 2, 40, 15, [FINS[k], 0, 5])))),
      );
      for (const m of ms.slice(1)) {
        c.near("volume", m.volume, ms[0].volume!, 1e-12);
        c.check("faces", m.faces === ms[0].faces, `${m.faces} vs ${ms[0].faces}`);
      }
    },
  },
  {
    id: "F23",
    title: "refusal honesty: a fillet larger than the part",
    families: ["refusal-honesty", "atomicity"],
    reference: "refused (never a success with a broken body), the box unchanged",
    run(c) {
      const b = box(c, 10, 10, 10);
      const r = c.try({ op: "fillet", body: "b", edges: { by: "all" }, radius: 6 }, { b });
      c.check("refused", isRefusal(r), isRefusal(r) ? r.code : `succeeded, volume ${c.measure(r as Body).volume}`);
      c.near("box unchanged", c.measure(b).volume, 1000, 0);
    },
  },
  {
    id: "F24",
    title: "refusal honesty: a shell thicker than the part",
    families: ["refusal-honesty", "atomicity"],
    reference: "refused, the box unchanged",
    run(c) {
      const b = box(c, 10, 10, 10);
      const r = c.try({ op: "shell", body: "b", thickness: 6, openings: within([-6, -6, 10], [6, 6, 10]) }, { b });
      c.check("refused", isRefusal(r), isRefusal(r) ? r.code : `succeeded, volume ${c.measure(r as Body).volume}`);
      c.near("box unchanged", c.measure(b).volume, 1000, 0);
    },
  },
  {
    id: "F25",
    title: "one box edge chamfered 2",
    families: ["analytic", "validity", "differential"],
    reference: "closed form 8000 − ½·2·2·20 = 7960",
    run(c) {
      const b = c.op({ op: "chamfer", body: "b", edges: { by: "near", point: [0, 10, 20] }, distance: 2 }, { b: box(c, 20, 20, 20) });
      c.near("volume", c.record("result", b).volume, 7960, 1e-9);
    },
  },
  {
    id: "F26",
    title: "primitives against their closed forms",
    families: ["analytic", "validity", "differential"],
    reference: "cylinder πr²h and 2πr(r+h); sphere 4/3πr³; frustum πh/3(R²+Rr+r²)",
    run(c) {
      const cy = c.record("cylinder", cyl(c, 7, 13));
      c.near("cylinder volume", cy.volume, PI * 49 * 13, 1e-9);
      c.near("cylinder area", c.measure(cyl(c, 7, 13)).area, 2 * PI * 7 * 20, 1e-9);
      c.near("sphere volume", c.record("sphere", c.op({ op: "sphere", radius: 9 })).volume, (4 / 3) * PI * 729, 1e-6);
      c.near(
        "frustum volume",
        c.record("frustum", c.op({ op: "cone", radius1: 8, radius2: 3, height: 11 })).volume,
        ((PI * 11) / 3) * (64 + 24 + 9),
        1e-9,
      );
    },
  },
  {
    id: "F27",
    title: "an extruded profile with a hole, and a revolved one",
    families: ["analytic", "validity", "differential"],
    reference: "prism (A_outer − A_hole)·h; Pappus 2π·x̄·A for the revolved square",
    run(c) {
      const outer: [number, number][] = [[0, 0], [30, 0], [30, 20], [0, 20]];
      const holeLoop: [number, number][] = [[10, 5], [20, 5], [20, 15], [10, 15]];
      const p = c.op({ op: "extrude", profile: profile(XY, outer, holeLoop), direction: Z, distance: 7 });
      c.near("prism volume", c.record("prism", p).volume, (600 - 100) * 7, 1e-9);
      const sq: [number, number][] = [[10, 0], [14, 0], [14, 4], [10, 4]];
      const t = c.op({ op: "revolve", profile: profile(XZ, sq), axisOrigin: [0, 0, 0], axisDir: Z, angle: 2 * PI });
      c.near("revolved volume", c.record("revolved", t).volume, 2 * PI * 12 * 16, 1e-9);
    },
  },
  {
    id: "F28",
    title: "mirror and scale keep the closed form",
    families: ["rigid-motion", "analytic", "validity"],
    reference: "a mirrored rounded box keeps its volume; scaled by 2 it has 8 times it",
    run(c) {
      const b = fillet(c, box(c, 20, 20, 20), { by: "all" }, 4);
      const m = c.op({ op: "mirror", body: "b", planeOrigin: [3, 0, 0], planeNormal: [1, 2, 0] }, { b });
      c.near("mirrored", c.record("mirrored", m).volume, roundedBox(20, 20, 20, 4), 1e-6);
      const s = c.op({ op: "scale", body: "b", center: [1, 2, 3], factor: 2 }, { b });
      c.near("scaled by 2", c.record("scaled", s).volume, 8 * roundedBox(20, 20, 20, 4), 1e-6);
    },
  },
  {
    id: "F29",
    title: "boxes fused across a whole coincident face",
    families: ["boolean-identities", "validity", "differential"],
    reference: "V = V(A) + V(B); one solid",
    run(c) {
      const u = fuse(c, box(c, 10, 10, 10), box(c, 10, 10, 10, [10, 0, 0]), box(c, 10, 10, 10, [5, 0, 10]));
      const m = c.record("union", u);
      c.near("volume", m.volume, 3000, 1e-12);
      c.check("one solid", m.solids === 1, `${m.solids}`);
    },
  },
  {
    id: "F30",
    title: "an ambiguous edge pick is refused",
    families: ["refusal-honesty", "atomicity"],
    reference: "two edges equally near the point: ambiguous_reference, never the first one found",
    run(c) {
      const b = box(c, 10, 10, 10);
      // Midway between the top front edge and the top back edge's neighbours: (0, 0, 10) is 5 from both long top edges.
      const r = c.try({ op: "fillet", body: "b", edges: { by: "near", point: [0, 0, 10] }, radius: 1 }, { b });
      c.check("refused as ambiguous", isRefusal(r) && r.code === "ambiguous_reference", isRefusal(r) ? r.code : "succeeded");
    },
  },
  // ── the operations of tier 1 (2026-10-15): sweep, loft, draft, flange, STEP, history ─────────────────
  {
    id: "F31",
    title: "a circle swept along a line and along a quarter arc",
    families: ["analytic", "validity", "differential"],
    reference: "πr²L along the line; Pappus πr² · (π/2)·R along the arc (r = 2, L = 30, R = 20)",
    run(c) {
      const disc: Profile = { frame: XY, regions: [{ outer: [{ type: "circle", center: [0, 0], radius: 2 }], holes: [] }] };
      const line = c.op({ op: "sweep", profile: disc, path: { frame: XZ, loop: [{ type: "line", a: [0, 0], b: [0, 30] }] } });
      c.near("along the line", c.record("line", line).volume, PI * 4 * 30, 1e-6);
      // Counter-clockwise about XZ's normal from (0, 0) about (20, 0): down to (20, −20), leaving (0, 0) along −z.
      const arc = c.op({ op: "sweep", profile: disc, path: { frame: XZ, loop: [{ type: "arc", center: [20, 0], start: [0, 0], end: [20, -20] }] } });
      c.near("along the arc", c.record("arc", arc).volume, PI * 4 * (PI / 2) * 20, 1e-6);
    },
  },
  {
    id: "F32",
    title: "a ruled loft between two squares",
    families: ["analytic", "validity", "differential"],
    reference: "the frustum of a pyramid: h/3·(A₁ + A₂ + √(A₁A₂)) = 10/3·(100 + 16 + 40) = 520",
    run(c) {
      const sq = (a: number, z: number) => ({ frame: at(XY, [0, 0, z]), region: { outer: polygon(square(a)), holes: [] } });
      const b = c.op({ op: "loft", sections: [sq(10, 0), sq(4, 10)], ruled: true });
      const m = c.record("loft", b);
      c.near("volume", m.volume, 520, 1e-9);
      c.check("six faces", m.faces === 6, `${m.faces}`);
    },
  },
  {
    id: "F33",
    title: "the four sides of a box drafted 5° about its base",
    families: ["analytic", "validity", "differential"],
    reference: "a positive draft narrows the part along the pull: a frustum 20² at z = 0 to (20 − 20·tan 5°)² at z = 10",
    run(c) {
      const b = box(c, 20, 20, 10);
      const sides: Selector = { by: "or", of: [{ by: "parallel", axis: [1, 0, 0] }, { by: "parallel", axis: [0, 1, 0] }] };
      const d = c.op({ op: "draft", body: "b", faces: sides, pull: Z, neutral: [0, 0, 0], angle: deg(5) }, { b });
      const top = 20 - 2 * 10 * Math.tan(deg(5));
      c.near("volume", c.record("drafted", d).volume, (10 / 3) * (400 + top * top + 20 * top), 1e-9);
    },
  },
  {
    id: "F34",
    title: "a rounded box written as STEP and read back",
    families: ["validity", "differential"],
    reference: "one solid with the same volume (1e-6) and the same faces",
    run(c) {
      const b = fillet(c, box(c, 20, 20, 20), { by: "all" }, 4);
      const before = c.record("written", b);
      const back = c.stepRoundTrip([b]);
      c.check("one solid back", back.length === 1, `${back.length}`);
      const after = c.record("read", back[0]!);
      c.near("volume", after.volume, before.volume!, 1e-6);
      c.check("the same faces", after.faces === before.faces, `${before.faces} → ${after.faces}`);
    },
  },
  {
    id: "F35",
    title: "face history of a box edge fillet and of a move",
    families: ["validity", "differential"],
    reference:
      "the fillet: 7 faces, exactly one generated (the round, a cylinder), none deleted, no input face kept twice; " +
      "the move: 6 faces, none generated, none deleted",
    run(c) {
      const b = box(c, 30, 20, 10);
      const { body, history } = c.withHistory({ op: "fillet", body: "b", edges: { by: "near", point: [15, 0, 10] }, radius: 4 }, { b });
      const faces = c.g.read.getFaces(body.handle as number);
      c.check("one entry per face", history.faces.length === faces.length && faces.length === 7, `${history.faces.length} entries, ${faces.length} faces`);
      const generated = history.faces.flatMap((f, i) => (f.how === "generated" ? [i] : []));
      c.check("one generated face", generated.length === 1, JSON.stringify(history.faces.map((f) => f.how)));
      if (generated.length === 1) c.check("the generated face is the round", String(c.g.read.getFaceType(faces[generated[0]!]!)) === "cylinder");
      c.check("none deleted", history.deleted.length === 0, JSON.stringify(history.deleted));
      const kept = history.faces.flatMap((f) => (f.how === "kept" && f.from ? [f.from.face] : []));
      c.check("no input face kept twice", new Set(kept).size === kept.length, JSON.stringify(kept));
      c.value("fillet history", history.faces.map((f) => f.how[0]).join(""));
      const moved = c.withHistory({ op: "translate", body: "b", by: [1, 2, 3] }, { b });
      c.check("a move generates and deletes nothing", moved.history.faces.length === 6 && moved.history.faces.every((f) => f.how !== "generated") && moved.history.deleted.length === 0,
        JSON.stringify(moved.history));
    },
  },
  {
    id: "F36",
    title: "one flange on a plate",
    families: ["analytic", "validity", "differential"],
    reference: "plate 40·30·2, wall 10 after an R2 90° bend: 2400 + (π/4)((r+t)² − r²)·30 + t·10·30",
    run(c) {
      const plate = box(c, 40, 30, 2);
      const f = c.op({ op: "flange", body: "b", edge: { by: "near", point: [20, 0, 2] }, length: 10, angle: PI / 2, thickness: 2, bendRadius: 2 }, { b: plate });
      const m = c.record("flange", f);
      c.near("volume", m.volume, 2400 + (PI / 4) * 12 * 30 + 600, 1e-6);
      c.near("height", m.bounds ? m.bounds.max[2] : null, 2 + 2 + 10, 1e-6);
    },
  },
  {
    id: "F37",
    title: "a square swept where it is drawn, off a bent path",
    families: ["analytic", "validity", "differential"],
    reference:
      "the profile stays where it is drawn and turns with the path: a 2·2 square 3 inside the bend of " +
      "line 30, R20 quarter, line 30 sweeps 4·(60 + (π/2)·17); 3 outside, 4·(60 + (π/2)·23)",
    run(c) {
      const YZ: Frame = { origin: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] };
      // In XZ (x, z): along +x, a quarter turn counter-clockwise about (30, 20) up to (50, 20), then up +z.
      const path = {
        frame: XZ,
        loop: [
          { type: "line" as const, a: [0, 0] as [number, number], b: [30, 0] as [number, number] },
          { type: "arc" as const, center: [30, 20] as [number, number], start: [30, 0] as [number, number], end: [50, 20] as [number, number] },
          { type: "line" as const, a: [50, 20] as [number, number], b: [50, 50] as [number, number] },
        ],
      };
      const inside = c.op({ op: "sweep", profile: profile(YZ, [[-1, 2], [1, 2], [1, 4], [-1, 4]]), path });
      c.near("inside the bend", c.record("inside", inside).volume, 4 * (60 + (PI / 2) * 17), 1e-6);
      const outside = c.op({ op: "sweep", profile: profile(YZ, [[-1, -4], [1, -4], [1, -2], [-1, -2]]), path });
      c.near("outside the bend", c.record("outside", outside).volume, 4 * (60 + (PI / 2) * 23), 1e-6);
    },
  },
  {
    id: "F38",
    title: "a box offset outward and inward",
    families: ["analytic", "validity", "differential"],
    reference:
      "every point at the distance: 10·20·30 grown by 2 is abc + 2d(ab+bc+ca) + πd²(a+b+c) + (4/3)πd³; shrunk by 2, 6·16·26",
    run(c) {
      const b = box(c, 10, 20, 30);
      const grown = c.op({ op: "offset", body: "b", distance: 2 }, { b });
      c.near("grown", c.record("grown", grown).volume, 6000 + 4 * 1100 + PI * 4 * 60 + (4 / 3) * PI * 8, 1e-6);
      const shrunk = c.op({ op: "offset", body: "b", distance: -2 }, { b });
      c.near("shrunk", c.record("shrunk", shrunk).volume, 6 * 16 * 26, 1e-9);
    },
  },
  {
    id: "F39",
    title: "a circle swept along a helix, in the minimal and the Frenet frame",
    families: ["analytic", "validity", "differential"],
    reference:
      "a tube's volume is its section's area times its centre line's length (Pappus–Guldin, the section's centroid on " +
      "the line): π·1²·1.25·√((2π·10)² + 8²) for r = 1 about a helix of R = 10, pitch 8, 1.25 turns; it reaches R + r = 11 from the axis",
    run(c) {
      const R = 10, pitch = 8, turns = 1.25, r = 1;
      const h = helixAt(R, pitch, 0);
      const helix = { kind: "helix" as const, origin: [0, 0, 0] as Vec3, axis: Z, radius: R, pitch, turns, start: [1, 0, 0] as Vec3 };
      const expected = PI * r * r * helixLength(R, pitch, turns);
      for (const frame of ["minimal", "frenet"] as const) {
        const tube = c.op({ op: "sweep", profile: discAt(normalPlane(h.p, h.t), r), path: { curve: helix }, frame });
        const m = c.record(frame, tube);
        c.near(`${frame}: volume`, m.volume, expected, 1e-5);
        c.near(`${frame}: reach from the axis (x max)`, m.bounds ? m.bounds.max[0] : null, R + r, 1e-3);
      }
    },
  },
  {
    id: "F40",
    title: "a hose (an annulus) swept along a spline through 13 points of a helix turn, with the helix's end tangents",
    families: ["analytic", "validity", "differential"],
    reference:
      "π(2² − 1.5²)·L, L the length of the spline handed to the kernel (its exact poles and knots, integrated here " +
      "at 0.01 mm steps, not by the kernel): a tube's volume is its section's area times its centre line's length; " +
      "the hollow is swept with the wall. The spline is within 1e-3 of the helix's length (R 20, pitch 30, one turn)",
    run(c) {
      const R = 20, pitch = 30, turns = 1;
      const points = Array.from({ length: 12 * turns + 1 }, (_, i) => helixAt(R, pitch, (2 * PI * i) / 12).p);
      const t0 = helixAt(R, pitch, 0).t, t1 = helixAt(R, pitch, 2 * PI * turns).t;
      const curve = { kind: "spline" as const, points, startTangent: t0, endTangent: t1 };
      const L = sampleCurve(curve, 0.01).length;
      c.near("the spline follows the helix", L, helixLength(R, pitch, turns), 1e-3);
      const hose = c.op({ op: "sweep", profile: ringAt(normalPlane(points[0]!, t0), 2, 1.5), path: { curve } });
      const m = c.record("hose", hose);
      c.near("volume", m.volume, PI * (4 - 2.25) * L, 1e-5);
      // The tangents are directions: scaled, the curve and the hose are the same.
      const scaled = c.op({ op: "sweep", profile: ringAt(normalPlane(points[0]!, t0), 2, 1.5), path: { curve: { ...curve, startTangent: t0.map((v) => v * 40) as Vec3 } } });
      c.near("the same hose with the start tangent scaled", c.record("scaled", scaled).volume, m.volume!, 1e-9);
    },
  },
  {
    id: "F41",
    title: "a wire along a 3D polyline with its corners bent to a radius",
    families: ["analytic", "validity", "differential"],
    reference:
      "πr²·L with L the lines less the bends' tangent lengths plus the bends' arcs: four 90° bends of R 5 on a path of " +
      "40 + 30 + 25 + 30 + 20, L = 145 − 4·10 + 4·(π/2)·5, r = 1.5",
    run(c) {
      const points: Vec3[] = [[0, 0, 0], [40, 0, 0], [40, 30, 0], [40, 30, 25], [10, 30, 25], [10, 10, 25]];
      const wire = c.op({ op: "sweep", profile: discAt(normalPlane(points[0]!, [1, 0, 0]), 1.5), path: { curve: { kind: "polyline", points, bendRadius: 5 } } });
      c.near("volume", c.record("wire", wire).volume, PI * 2.25 * (145 - 40 + 4 * (PI / 2) * 5), 1e-6);
    },
  },
  {
    id: "F42",
    title: "a bar's frame: twisted a quarter turn along a line; a flat yarn on a helix in the Frenet frame; kept level by an up direction",
    families: ["analytic", "validity", "differential"],
    reference:
      "a section turned about its own centroid keeps the volume area × length (Cavalieri): a 2·6 bar twisted 90° along " +
      "a line of 30 is 360 and its end face is turned 90°; a 1·3 yarn on a helix (R 10, pitch 20, 2 turns) is 3·L in " +
      "every frame, and in the Frenet frame its long side stays radial; a 1·4 strip along a level bent polyline with up " +
      "z keeps its long side horizontal",
    run(c) {
      const dir = unit3([1, 2, 2]);
      const end: Vec3 = [dir[0] * 30, dir[1] * 30, dir[2] * 30];
      const start = normalPlane([0, 0, 0], dir);
      const bar = c.op({ op: "sweep", profile: rectAt(start, 2, 6), path: { curve: { kind: "polyline", points: [[0, 0, 0], end] } }, twist: PI / 2 });
      c.near("twisted bar: volume", c.record("twisted bar", bar).volume, 360, 1e-5);
      const face = endFace(c, bar, end);
      // Untwisted, the long side (6) lies along the start plane's v; a quarter turn about the path puts it along ±u.
      c.check("twisted bar: the end face's long side turned 90°", !!face.long && Math.abs(Math.abs(dot3(face.long, start.u)) - 1) < 1e-3,
        `${JSON.stringify(face.long)} against u ${JSON.stringify(start.u)}`);

      const R = 10, pitch = 20, turns = 2;
      const h0 = helixAt(R, pitch, 0);
      const helix = { kind: "helix" as const, origin: [0, 0, 0] as Vec3, axis: Z, radius: R, pitch, turns, start: [1, 0, 0] as Vec3 };
      // The long side (3) radial: along x at the start, where the helix leaves (10, 0, 0).
      const yarn = c.op({ op: "sweep", profile: rectAt(normalPlane(h0.p, h0.t, [1, 0, 0]), 3, 1), path: { curve: helix }, frame: "frenet" });
      c.near("yarn: volume", c.record("yarn", yarn).volume, 3 * helixLength(R, pitch, turns), 1e-5);
      const tip = helixAt(R, pitch, 2 * PI * turns).p;
      const yarnEnd = endFace(c, yarn, tip);
      const radial = unit3([tip[0], tip[1], 0]);
      c.check("yarn: its long side still radial at the end", !!yarnEnd.long && Math.abs(Math.abs(dot3(yarnEnd.long, radial)) - 1) < 1e-3,
        `${JSON.stringify(yarnEnd.long)} against ${JSON.stringify(radial)}`);
      const twisted = c.op({ op: "sweep", profile: rectAt(normalPlane(h0.p, h0.t, [1, 0, 0]), 3, 1), path: { curve: helix }, twist: PI });
      c.near("yarn twisted half a turn: volume", c.record("twisted yarn", twisted).volume, 3 * helixLength(R, pitch, turns), 1e-4);

      const level: Vec3[] = [[0, 0, 5], [30, 0, 5], [30, 20, 5]];
      const strip = c.op({ op: "sweep", profile: rectAt(normalPlane(level[0]!, [1, 0, 0], [0, 1, 0]), 4, 1), path: { curve: { kind: "polyline", points: level, bendRadius: 6 } }, frame: { up: Z } });
      c.near("level strip: volume", c.record("strip", strip).volume, 4 * (50 - 12 + (PI / 2) * 6), 1e-6);
      const stripEnd = endFace(c, strip, [30, 20, 5]);
      c.check("level strip: its long side horizontal at the end", !!stripEnd.long && Math.abs(stripEnd.long[2]) < 1e-6, JSON.stringify(stripEnd.long));
    },
  },
  {
    id: "F43",
    title: "sweeps along curves that would cross themselves, and curves that cannot be made",
    families: ["refusal-honesty"],
    reference:
      "refused with a code, never a body: a tube of radius 3 round a bend of radius 2, and about a helix of pitch 4 " +
      "(its turns overlap) are self_intersection; a bend of 10 between points 5 apart is radius_too_large; a twist " +
      "along a closed curve is not_supported; a spline with one end tangent is no_solution",
    run(c) {
      // An engine with no sweep in space says so once, rather than failing each case with not_supported.
      if (!c.g.supports.has("sweep:space")) throw new Refused(refuse("not_supported", `${c.g.engine} has no sweep:space`), "sweep:space");
      const expect = (name: string, code: string, r: Body | ReturnType<typeof c.try>) =>
        c.check(name, isRefusal(r) && r.code === code, isRefusal(r) ? `${r.code}: ${r.message}` : "succeeded");
      const bend: Vec3[] = [[0, 0, 0], [30, 0, 0], [30, 30, 10]];
      const at0 = normalPlane([0, 0, 0], [1, 0, 0]);
      expect("a tube thicker than its bend", "self_intersection", c.try({ op: "sweep", profile: discAt(at0, 3), path: { curve: { kind: "polyline", points: bend, bendRadius: 2 } } }));
      const h = helixAt(10, 4, 0);
      expect("a coil whose turns overlap", "self_intersection",
        c.try({ op: "sweep", profile: discAt(normalPlane(h.p, h.t), 3), path: { curve: { kind: "helix", origin: [0, 0, 0], axis: Z, radius: 10, pitch: 4, turns: 3 } } }));
      expect("a bend that does not fit", "radius_too_large",
        c.try({ op: "sweep", profile: discAt(at0, 1), path: { curve: { kind: "polyline", points: [[0, 0, 0], [5, 0, 0], [5, 5, 3]], bendRadius: 10 } } }));
      const loop: Vec3[] = [[0, 0, 0], [30, 0, 5], [30, 30, 0], [0, 30, 5]];
      expect("a twist along a closed curve", "not_supported",
        c.try({ op: "sweep", profile: discAt(normalPlane([0, 0, 0], [1, 0, 0]), 1), path: { curve: { kind: "spline", points: loop, closed: true } }, twist: 1 }));
      expect("a spline with one end tangent", "no_solution",
        c.try({ op: "sweep", profile: discAt(at0, 1), path: { curve: { kind: "spline", points: bend, startTangent: [1, 0, 0] } } }));
    },
  },
  // ── what an engineer meets first (2026-10-22): a sketch's hole as a region of its own ───────────────
  {
    id: "F44",
    title: "a plate's round hole and the disc in it, extruded apart and together",
    families: ["analytic", "validity", "differential"],
    reference:
      "40·30 with an r 8 circle, 5 thick: the ring (1200 − 64π)·5, the disc 64π·5, both regions in one extrude 1200·5 " +
      "as one solid (the two regions share the circle)",
    run(c) {
      const circle = { type: "circle" as const, center: [0, 0] as [number, number], radius: 8 };
      const ring = { outer: polygon([[-20, -15], [20, -15], [20, 15], [-20, 15]]), holes: [[circle]] };
      const disc = { outer: [circle], holes: [] };
      const extrude = (regions: (typeof ring | typeof disc)[]) => c.op({ op: "extrude", profile: { frame: XY, regions }, direction: Z, distance: 5 });
      c.near("the ring", c.record("ring", extrude([ring])).volume, (1200 - 64 * PI) * 5, 1e-9);
      c.near("the disc", c.record("disc", extrude([disc])).volume, 64 * PI * 5, 1e-9);
      const both = c.record("both", extrude([ring, disc]));
      c.near("both", both.volume, 6000, 1e-9);
      c.check("one solid", both.solids === 1, `${both.solids}`);
    },
  },
  // ── a thread's groove: a V screwed about the axis, cut from a tapped hole and from a shaft ────────────
  {
    id: "F45",
    title: "a thread's V groove screwed, and cut inside a hole and on a shaft",
    families: ["analytic", "validity", "differential"],
    reference:
      "a screw of a region in a plane through the axis sweeps turns · 2π · r̄ · A (Pappus along the helix); the cut " +
      "removes the part of the V inside the material: 8 turns of pitch 1, depth 0.54, half-width 0.45, on r 3",
    run(c) {
      const R = 3, P = 1, D = 0.54, H = 0.45, L = 8, clear = 0.135, wide = H * (1 + clear / D), turns = L / P;
      const screwed = (area: number, rBar: number) => turns * 2 * PI * rBar * area;
      // The V in the plane y = 0 through the axis, (u, v) = (along z, out along x); its base `clear` into the air.
      const frame: Frame = { origin: [R, 0, 0], u: [0, 0, 1], v: [1, 0, 0], n: [0, -1, 0] };
      const vee = (into: 1 | -1): Profile => ({ frame, regions: [{ outer: polygon([[-wide, -into * clear], [wide, -into * clear], [0, into * D]]), holes: [] }] });
      const screw = { axisOrigin: [0, 0, 0] as Vec3, axisDir: Z, pitch: P, height: L };
      for (const into of [1, -1] as const) {
        const name = into === 1 ? "hole" : "shaft";
        const g = c.op({ op: "screw", profile: vee(into), ...screw });
        c.near(`${name}: the groove`, c.record(`${name} groove`, g).volume, screwed(wide * (D + clear), R + (into * D - 2 * into * clear) / 3), 1e-6);
        // The stock reaches 2 past the groove's ends, so the cut is all of the V inside the material.
        const stock = into === 1 ? cut(c, box(c, 20, 20, L + 4, [0, 0, -2]), cyl(c, R, L + 6, [0, 0, -3])) : cyl(c, R, L + 4, [0, 0, -2]);
        const before = c.record(`${name} stock`, stock).volume!;
        const after = c.record(`${name} threaded`, c.op({ op: "screwCut", body: "s", profile: vee(into), ...screw }, { s: stock })).volume!;
        // A difference of two volumes 100 times the V's: 1e-5 of the V is 1e-7 of the stock.
        c.near(`${name}: the cut removes the V`, before - after, screwed(H * D, R + (into * D) / 3), 1e-5);
      }
    },
  },
  {
    id: "F46",
    title: "a thread at the floor of a counterbore, started at two angles",
    families: ["analytic", "validity", "differential"],
    reference:
      "a tube 25 / 23 with a floor at z = 48 (the Sensor canister's lid seat), an internal V of depth 0.92, pitch 1.5, " +
      "12 long from the floor: the cut removes 8 · 2π · (23 + 0.92/3) · 0.675 · 0.92 less the V below the floor, the " +
      "same at every start angle (OCCT's single boolean removed nothing at −90°)",
    run(c) {
      const R = 23, P = 1.5, D = 0.92, H = 0.675, clear = 0.23, wide = H * (1 + clear / D);
      const tube = cut(c, cyl(c, 25, 60), cyl(c, R, 14, [0, 0, 48]));
      const before = c.record("tube", tube).volume!;
      const removed: number[] = [];
      for (const deg of [0, -90]) {
        const out: Vec3 = [Math.cos((deg * PI) / 180), Math.sin((deg * PI) / 180), 0];
        const frame: Frame = { origin: [R * out[0], R * out[1], 48], u: Z, v: out, n: [out[1], -out[0], 0] };
        const vee: Profile = { frame, regions: [{ outer: polygon([[-wide, -clear], [wide, -clear], [0, D]]), holes: [] }] };
        const t = c.op({ op: "screwCut", body: "s", profile: vee, axisOrigin: [0, 0, 48], axisDir: Z, pitch: P, height: 12 }, { s: tube });
        removed.push(before - c.record(`threaded at ${deg}°`, t).volume!);
      }
      const whole = 8 * 2 * PI * (R + D / 3) * H * D;
      // The V's start is half below the floor, where there is material too: what is removed lies between the V less one
      // turn and all of it, and does not depend on where the turn starts.
      for (const [i, r] of removed.entries()) c.check(`start ${i}: removes the V`, r > (whole * 7) / 8 && r <= whole * (1 + 1e-6), `${r} of ${whole}`);
      c.near("the same at both starts", removed[1]!, removed[0]!, 1e-6);
    },
  },
  // ── a thread's groove as the rebuild makes it: the ISO 68-1 basic profile (2026-10-22) ────────────────
  {
    id: "F47",
    title: "an ISO 68-1 thread cut on a shaft and in a hole at the basic depth",
    families: ["analytic", "validity", "differential"],
    reference:
      "M6×1 at the basic depth 5H/8 (H = √3/2·P), 8 long: the groove inside the material is a trapezoid 7P/8 wide at a " +
      "shaft's surface and P/4 at its root (3P/4 and P/8 in a hole); the cut removes turns · 2π · r̄ · A (Pappus along " +
      "the helix), r̄ the trapezoid's centroid radius",
    run(c) {
      const R = 3, P = 1, L = 8, turns = L / P, H = (Math.sqrt(3) / 2) * P, D = (5 / 8) * H;
      const frame: Frame = { origin: [R, 0, 0], u: [0, 0, 1], v: [1, 0, 0], n: [0, -1, 0] };
      const screw = { axisOrigin: [0, 0, 0] as Vec3, axisDir: Z, pitch: P, height: L };
      for (const internal of [false, true]) {
        const name = internal ? "hole" : "shaft";
        const groove = threadGroove(P, D, internal);
        const [mouth, root] = internal ? [(3 * P) / 4, P / 8] : [(7 * P) / 8, P / 4];
        c.near(`${name}: the root is ISO's`, groove.root, root, 1e-12);
        const area = ((mouth + root) / 2) * D;
        // The trapezoid's centroid, from the surface into the material.
        const depthOfCentroid = (D * (mouth + 2 * root)) / (3 * (mouth + root));
        const rBar = internal ? R + depthOfCentroid : R - depthOfCentroid;
        const profile: Profile = { frame, regions: [{ outer: polygon(groove.outline), holes: [] }] };
        const stock = internal ? cut(c, box(c, 20, 20, L + 4, [0, 0, -2]), cyl(c, R, L + 6, [0, 0, -3])) : cyl(c, R, L + 4, [0, 0, -2]);
        const before = c.record(`${name} stock`, stock).volume!;
        const after = c.record(`${name} threaded`, c.op({ op: "screwCut", body: "s", profile, ...screw }, { s: stock })).volume!;
        c.near(`${name}: the cut removes the ISO groove`, before - after, turns * 2 * PI * rBar * area, 1e-5);
      }
    },
  },
  // ── sweeps along curves in space: what was left (2026-10-23) ─────────────────────────────────────────
  {
    id: "F48",
    title: "a circle swept along a closed spline",
    families: ["analytic", "validity", "differential"],
    reference:
      "π·1²·L, L the length of the closed spline handed to the kernel (its exact poles and knots, integrated here at " +
      "0.01 mm steps): a tube's volume is its section's area times its centre line's length. The spline is periodic " +
      "and C2 through four points, so the tube closes on itself with no crease: at its join the curve leaves and " +
      "arrives with one first and one second derivative",
    run(c) {
      const curve = { kind: "spline" as const, points: [[0, 0, 0], [30, 0, 5], [30, 30, 0], [0, 30, 5]] as Vec3[], closed: true };
      const spec = splineOf(curve);
      const end = spec.knots.at(-1)!, h = 1e-4;
      const d = (t: number) => splineAt(spec, t).d;
      const second = (t: number, dir: 1 | -1) => d(t + dir * h).map((v, i) => (dir * (v - d(t)[i]!)) / h) as Vec3;
      const gap = (a: Vec3, b: Vec3) => Math.hypot(...a.map((v, i) => v - b[i]!)) / Math.max(1e-12, Math.hypot(...b));
      c.check("C1 at the join", gap(d(0), d(end)) < 1e-9, `${JSON.stringify(d(0))} against ${JSON.stringify(d(end))}`);
      // A one-sided difference of step h is off by about h·|third derivative|: 1e-4 of a curvature of 1/20 is well inside 1e-2.
      c.check("C2 at the join", gap(second(0, 1), second(end, -1)) < 1e-2, `${JSON.stringify(second(0, 1))} against ${JSON.stringify(second(end, -1))}`);
      const first = sampleCurve(curve, 0.01).pieces[0]!;
      const L = first.at(-1)!.s;
      const ring = c.op({ op: "sweep", profile: discAt(normalPlane(first[0]!.point, first[0]!.tangent), 1), path: { curve } });
      c.near("volume", c.record("ring", ring).volume, PI * L, 1e-5);
    },
  },
  {
    id: "F49",
    title: "a spline's tangents: at an inner point, and held looser or tighter at its ends",
    families: ["analytic", "validity", "differential"],
    reference:
      "three points on a line with the line's direction at every one are the line: π·1²·20; a tangent at the middle " +
      "point turned 45° bends the tube, π·1²·L with L its exact length; a cubic from (0,0,0) to (20,0,0) leaving 45° up " +
      "and arriving 45° down at speed k (Hermite) rises h·k/(4√2) at its middle, and its tube is π·1²·L(k); leaving at " +
      "speed 2 and arriving at speed 1 (one scale per tangent) it rises h·2/(3√6), at t = 1 − 1/√3",
    run(c) {
      const X: Vec3 = [1, 0, 0];
      const at0 = normalPlane([0, 0, 0], X);
      const line = { kind: "spline" as const, points: [[0, 0, 0], [10, 0, 0], [20, 0, 0]] as Vec3[], startTangent: X, endTangent: X, tangents: [{ at: 1, direction: X }] };
      const rod = c.op({ op: "sweep", profile: discAt(at0, 1), path: { curve: line } });
      c.near("the tangents of a line give the line", c.record("rod", rod).volume, PI * 20, 1e-6);
      const bent = { ...line, tangents: [{ at: 1, direction: [1, 1, 0] as Vec3 }] };
      const first = sampleCurve(bent, 0.01).pieces[0]!;
      const turned = first.find((x) => Math.abs(x.point[0] - 10) < 1e-9 && Math.abs(x.point[1]) < 1e-9);
      c.check("the bent spline passes the middle point at 45°", !!turned && Math.abs(turned.tangent[0] - Math.SQRT1_2) < 1e-9 && Math.abs(turned.tangent[1] - Math.SQRT1_2) < 1e-9,
        JSON.stringify(turned?.tangent));
      const tube = c.op({ op: "sweep", profile: discAt(at0, 1), path: { curve: bent } });
      c.near("the bent tube: volume", c.record("bent", tube).volume, PI * first.at(-1)!.s, 1e-5);
      for (const k of [1, 2]) {
        const hook = { kind: "spline" as const, points: [[0, 0, 0], [20, 0, 0]] as Vec3[], startTangent: [1, 1, 0] as Vec3, endTangent: [1, -1, 0] as Vec3, tangentScale: k };
        const arch = c.op({ op: "sweep", profile: discAt(normalPlane([0, 0, 0], [1, 1, 0]), 1), path: { curve: hook } });
        const path = sampleCurve(hook, 0.01).pieces[0]!;
        const top = Math.max(...path.map((x) => x.point[1]));
        c.near(`speed ${k}: the curve rises 20·${k}/(4√2)`, top, (20 * k) / (4 * Math.SQRT2), 1e-6);
        c.near(`speed ${k}: volume`, c.record(`arch at speed ${k}`, arch).volume, PI * path.at(-1)!.s, 1e-5);
      }
      // y(t) = (20/√2)·(2(t³ − 2t² + t) + (t² − t³)) = (20/√2)·t(t − 1)(t − 2): its top is (20/√2)·2/(3√3).
      const lopsided = { kind: "spline" as const, points: [[0, 0, 0], [20, 0, 0]] as Vec3[], startTangent: [1, 1, 0] as Vec3, endTangent: [1, -1, 0] as Vec3, tangentScale: [2, 1] };
      const leaning = sampleCurve(lopsided, 0.01).pieces[0]!;
      const peak = leaning.reduce((m, x) => (x.point[1] > m.point[1] ? x : m));
      c.near("speeds 2 and 1: the top", peak.point[1], 40 / (3 * Math.sqrt(6)), 1e-6);
      const leant = c.op({ op: "sweep", profile: discAt(normalPlane([0, 0, 0], [1, 1, 0]), 1), path: { curve: lopsided } });
      c.near("speeds 2 and 1: volume", c.record("lopsided arch", leant).volume, PI * leaning.at(-1)!.s, 1e-5);
    },
  },
  {
    id: "F50",
    title: "a twist on top of the Frenet frame and of an up direction",
    families: ["analytic", "validity", "differential"],
    reference:
      "a section turned about its own centroid keeps the volume area × length (Cavalieri): a 1·3 yarn on a helix (R 10, " +
      "pitch 20, 2 turns) in the Frenet frame twisted 90° is 3·L and its long side, radial at the start, ends across " +
      "the radius; a 4·1 strip along a level bent polyline kept level by up z and twisted 90° is 4·L and ends with " +
      "its long side vertical; a Frenet twist along a straight path is refused (no normal there)",
    run(c) {
      const R = 10, pitch = 20, turns = 2;
      const h0 = helixAt(R, pitch, 0);
      const helix = { kind: "helix" as const, origin: [0, 0, 0] as Vec3, axis: Z, radius: R, pitch, turns, start: [1, 0, 0] as Vec3 };
      const yarn = c.op({ op: "sweep", profile: rectAt(normalPlane(h0.p, h0.t, [1, 0, 0]), 3, 1), path: { curve: helix }, frame: "frenet", twist: PI / 2 });
      c.near("yarn: volume", c.record("yarn", yarn).volume, 3 * helixLength(R, pitch, turns), 1e-4);
      const tip = helixAt(R, pitch, 2 * PI * turns);
      const end = endFace(c, yarn, tip.p);
      const radial = unit3([tip.p[0], tip.p[1], 0]);
      c.check("yarn: its long side ends across the radius", !!end.long && Math.abs(dot3(end.long, radial)) < 1e-3 && Math.abs(dot3(end.long, tip.t)) < 1e-3,
        `${JSON.stringify(end.long)} against the radial ${JSON.stringify(radial)}`);

      const level: Vec3[] = [[0, 0, 5], [30, 0, 5], [30, 20, 5]];
      const strip = c.op({
        op: "sweep",
        profile: rectAt(normalPlane(level[0]!, [1, 0, 0], [0, 1, 0]), 4, 1),
        path: { curve: { kind: "polyline", points: level, bendRadius: 6 } },
        frame: { up: Z },
        twist: PI / 2,
      });
      c.near("strip: volume", c.record("strip", strip).volume, 4 * (50 - 12 + (PI / 2) * 6), 1e-5);
      const stripEnd = endFace(c, strip, [30, 20, 5]);
      c.check("strip: its long side ends vertical", !!stripEnd.long && Math.abs(Math.abs(stripEnd.long[2]) - 1) < 1e-3, JSON.stringify(stripEnd.long));

      const straight = c.try({ op: "sweep", profile: rectAt(normalPlane([0, 0, 0], [1, 0, 0]), 3, 1), path: { curve: { kind: "polyline", points: [[0, 0, 0], [30, 0, 0]] } }, frame: "frenet", twist: 1 });
      c.check("a Frenet twist on a straight path: no_solution", isRefusal(straight) && straight.code === "no_solution", isRefusal(straight) ? `${straight.code}: ${straight.message}` : "succeeded");
    },
  },
  {
    id: "F51",
    title: "copies placed along a curve in space, as a path pattern places them",
    families: ["analytic", "validity", "rigid-motion"],
    reference:
      "curveStations puts n places evenly by length: on a helix (R 10, pitch 8, 1 turn) the k-th of 5 is at angle " +
      "2π·k/4; a 6·1·1 bar along x at the start, turned by the minimal frame's turn from the start to each place " +
      "(frameTurn), lies along the helix's tangent there, its centre on the helix and its volume 6",
    run(c) {
      const R = 10, pitch = 8;
      const helix = { kind: "helix" as const, origin: [0, 0, 0] as Vec3, axis: Z, radius: R, pitch, turns: 1, start: [1, 0, 0] as Vec3 };
      const stations = curveStations(helix, 5);
      const h0 = helixAt(R, pitch, 0);
      // The bar's long side along the helix's start tangent, its centre at the start.
      const bar0 = c.op({ op: "sweep", profile: rectAt(normalPlane(V3.sub(h0.p, V3.scale(h0.t, 3)), h0.t), 1, 1), path: { curve: { kind: "polyline", points: [V3.sub(h0.p, V3.scale(h0.t, 3)), V3.add(h0.p, V3.scale(h0.t, 3))] } } });
      stations.forEach((st, k) => {
        const want = helixAt(R, pitch, (2 * PI * k) / 4);
        const off = Math.hypot(...st.point.map((v, i) => v - want.p[i]!));
        c.check(`place ${k} on the helix`, off < 1e-3, `${off} from it`);
        const moved = move(c, bar0, V3.sub(st.point, stations[0]!.point));
        const turn = frameTurn(stations[0]!, st);
        const placed = turn ? c.op({ op: "rotate", body: "b", axisOrigin: st.point, axisDir: turn.axis, angle: turn.angle }, { b: moved }) : moved;
        const m = c.record(`copy ${k}`, placed);
        c.near(`copy ${k}: volume`, m.volume, 6, 1e-9);
        const away = m.centroid ? Math.hypot(...m.centroid.map((v, i) => v - want.p[i]!)) : Infinity;
        c.check(`copy ${k}: its centre on the helix`, away < 1e-3, `${away} from it`);
        // The end face 3 ahead of the centre along the tangent, where the bar's far end is when it lies along it.
        const end = endFace(c, placed, V3.add(st.point, V3.scale(want.t, 3))).center;
        const along = m.centroid ? unit3(V3.sub(end, m.centroid)) : null;
        c.check(`copy ${k}: along the helix's tangent`, !!along && dot3(along, want.t) > 1 - 1e-6, `${JSON.stringify(along)} against ${JSON.stringify(want.t)}`);
      });
    },
  },
  {
    id: "F52",
    title: "the tube rule tells a bend's inside from its outside; sharp corners are mitred",
    families: ["analytic", "validity", "refusal-honesty", "differential"],
    reference:
      "Pappus on the profile's own path (as F37): a 2·2 square 3 to 5 outside a bend of R 4 sweeps " +
      "4·(52 + (π/2)·8), and 1 to 3 inside it 4·(52 + (π/2)·2); 3 to 5 inside reaches past the bend's centre " +
      "(self_intersection). A mitred corner keeps area × the centre line's length: a 2·2 square along a sharp L of " +
      "30 + 30, along an oblique corner of 30 + 30, and along 3D zigzags of 30 + 3 + 30 and 30 + 2.1 + 30 sweeps 240, " +
      "240, 252 and 248.4 (the first and last parts, 2.1 apart, are held to their sections, not to the profile's reach); " +
      "a zigzag whose middle part (1.9) is shorter than its two mitres cut back (2) is self_intersection. A tube of " +
      "radius 3 about a helix of R 10 clears its next turn at pitch 6.5 (π·3²·L) and overlaps it at pitch 5.5",
    run(c) {
      if (!c.g.supports.has("sweep:space")) throw new Refused(refuse("not_supported", `${c.g.engine} has no sweep:space`), "sweep:space");
      const YZ: Frame = { origin: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] };
      // In YZ (y, z); the bend turns toward +y, so +y is its inside.
      const at = (y0: number, y1: number) => profile(YZ, [[y0, -1], [y1, -1], [y1, 1], [y0, 1]]);
      const bend = { kind: "polyline" as const, points: [[0, 0, 0], [30, 0, 0], [30, 30, 0]] as Vec3[], bendRadius: 4 };
      const outside = c.op({ op: "sweep", profile: at(-5, -3), path: { curve: bend } });
      c.near("3 to 5 outside the bend", c.record("outside", outside).volume, 4 * (52 + (PI / 2) * 8), 1e-6);
      const inside = c.op({ op: "sweep", profile: at(1, 3), path: { curve: bend } });
      c.near("1 to 3 inside the bend", c.record("inside", inside).volume, 4 * (52 + (PI / 2) * 2), 1e-6);
      const past = c.try({ op: "sweep", profile: at(3, 5), path: { curve: bend } });
      c.check("3 to 5 inside the bend: self_intersection", isRefusal(past) && past.code === "self_intersection", isRefusal(past) ? `${past.code}: ${past.message}` : "succeeded");

      const sq = at(-1, 1);
      for (const [name, points, length] of [
        ["a sharp L", [[0, 0, 0], [30, 0, 0], [30, 30, 0]], 60],
        ["an oblique corner", [[0, 0, 0], [30, 0, 0], [50, 20, 10]], 60],
        ["a 3D zigzag", [[0, 0, 0], [30, 0, 0], [30, 3, 0], [30, 3, 30]], 63],
        ["a tight 3D zigzag", [[0, 0, 0], [30, 0, 0], [30, 2.1, 0], [30, 2.1, 30]], 62.1],
      ] as [string, Vec3[], number][]) {
        const bar = c.op({ op: "sweep", profile: sq, path: { curve: { kind: "polyline", points } } });
        c.near(`${name}: mitred`, c.record(name, bar).volume, 4 * length, 1e-9);
      }
      const short = c.try({ op: "sweep", profile: sq, path: { curve: { kind: "polyline", points: [[0, 0, 0], [30, 0, 0], [30, 1.9, 0], [30, 1.9, 30]] } } });
      c.check("a middle part shorter than its mitres: self_intersection", isRefusal(short) && short.code === "self_intersection", isRefusal(short) ? `${short.code}: ${short.message}` : "succeeded");
      for (const [pitch, clears] of [[6.5, true], [5.5, false]] as [number, boolean][]) {
        const h = helixAt(10, pitch, 0);
        const spring = c.try({ op: "sweep", profile: discAt(normalPlane(h.p, h.t), 3), path: { curve: { kind: "helix", origin: [0, 0, 0], axis: Z, radius: 10, pitch, turns: 2 } } });
        if (clears) c.near(`a spring of pitch ${pitch}: it clears its next turn`, isRefusal(spring) ? null : c.record(`spring ${pitch}`, spring).volume, PI * 9 * helixLength(10, pitch, 2), 1e-4);
        else c.check(`a spring of pitch ${pitch}: self_intersection`, isRefusal(spring) && spring.code === "self_intersection", isRefusal(spring) ? `${spring.code}: ${spring.message}` : "succeeded");
      }
    },
  },
  {
    id: "F53",
    title: "an offset sweep keeps the profile where it was drawn",
    families: ["analytic", "validity", "differential"],
    reference: "A 2 by 2 bar, y 3 to 5 and z -1 to 1, along a 30 mm straight path has volume 120 and keeps those bounds; an offset square tube has volume 90. Along a planar spline turning clockwise through π/2, the bar centred 4 outside has volume 4·(L + 4·π/2), from Pappus on its own path.",
    run(c) {
      const frame: Frame = { origin: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] };
      for (const hollow of [false, true]) {
        const section = profile(frame, [[3, -1], [5, -1], [5, 1], [3, 1]], ...(hollow ? [[[3.5, -0.5], [4.5, -0.5], [4.5, 0.5], [3.5, 0.5]]] as [number, number][][] : []));
        const bar = c.op({ op: "sweep", profile: section, path: { curve: { kind: "polyline", points: [[0, 0, 0], [30, 0, 0]] } } });
        const m = c.record(hollow ? "tube" : "bar", bar);
        c.near("volume", m.volume, hollow ? 90 : 120, 1e-8);
        c.near("y min", m.bounds?.min[1] ?? null, 3, 1e-7);
        c.near("y max", m.bounds?.max[1] ?? null, 5, 1e-7);
      }
      const curve = { kind: "spline" as const, points: [[0, 0, 0], [20, 10, 0], [40, 0, 0]] as Vec3[], startTangent: [1, 1, 0] as Vec3, endTangent: [1, -1, 0] as Vec3 };
      const section = profile(normalPlane([0, 0, 0], [1, 1, 0], [-1, 1, 0]), [[3, -1], [5, -1], [5, 1], [3, 1]]);
      const bent = c.op({ op: "sweep", profile: section, path: { curve } });
      c.near("outside the spline", c.record("bent", bent).volume, 4 * (sampleCurve(curve, 0.001).length + 2 * PI), 1e-5);
    },
  },
  // ── a hole on the face `farthest` chooses, through the rebuild (2026-11-04) ─────────────────────────
  // On 2026-10-15 a hole whose `farthest: [0, 0, 1]` also saw a higher body crashed the editor's kernel with
  // `wasmTable.get(...) is not a function`. This runs the document's own rebuild (selector, hole, cut) on the engine.
  {
    id: "F54",
    title: "a hole on the face farthest chooses, with a higher body beside it and a later one above it",
    families: ["refusal-honesty", "analytic", "atomicity"],
    reference: "A 40·40·10 base under a 40·40·10 lid, a later 20·20·40 tower. Two Ø6.6 holes through the lid on its top and two Ø5 × 9 holes in the base, each on the top `farthest: [0, 0, 1]` chooses among the bodies it consumes: 16000 − 2·π·3.3²·10 and 16000 − 2·π·2.5²·9. With no consumes the base's holes see the lid, whose top is higher: their places move onto it, inside the lid's Ø6.6 holes; that hole cuts nothing and fails by name, and every body is as it was.",
    run(c) {
      const top = { kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } };
      const lidHoles = [[-12, -12, 20], [12, -12, 20]];
      const features = (tapConsumes: boolean) => [
        { id: "base", type: "box", center: [0, 0, 5], size: [40, 40, 10], operation: "new" },
        { id: "lid", type: "box", center: [0, 0, 15], size: [40, 40, 10], operation: "new" },
        { id: "clearance", type: "hole", face: top, positions: lidHoles, diameter: 6.6, through: true, consumes: ["lid"] },
        { id: "tap", type: "hole", face: top, positions: lidHoles.map(([x, y]) => [x, y, 10]), diameter: 5, depth: 9, ...(tapConsumes ? { consumes: ["base"] } : {}) },
        { id: "tower", type: "box", center: [0, 0, 40], size: [20, 20, 40], operation: "new" },
      ];
      const lid = 16000 - 2 * PI * 3.3 ** 2 * 10;
      for (const consumes of [true, false]) {
        c.scope = consumes ? "consumes" : "no consumes";
        const built = rebuildIn(c, features(consumes));
        const volume = (id: string) => {
          const b = built.bodies.find((x) => x.featureIds[0] === id);
          return b ? c.record(`${c.scope} ${id}`, { engine: c.g.engine, handle: b.shape } as Body).volume : null;
        };
        c.near(`${c.scope}: the lid`, volume("lid"), lid, 1e-9);
        c.near(`${c.scope}: the later tower`, volume("tower"), 16000, 1e-9);
        if (consumes) {
          c.check("consumes: every feature built", Object.keys(built.errors).length === 0, JSON.stringify(built.errors));
          c.near("consumes: the base", volume("base"), 16000 - 2 * PI * 2.5 ** 2 * 9, 1e-9);
        } else {
          const why = built.errors.tap ?? "";
          c.check("no consumes: the hole fails by name", /removes nothing/.test(why), why || JSON.stringify(built.errors));
          c.check("no consumes: only the hole fails", Object.keys(built.errors).join() === "tap", JSON.stringify(built.errors));
          c.near("no consumes: the base is whole", volume("base"), 16000, 1e-9);
        }
      }
      c.scope = "";
    },
  },
  // ── a pattern of a cut cuts the bodies the cut consumes (2026-11-04) ───────────────────────────────
  // Until 2026-11-04 `<linearPattern>` and `<circularPattern>` took no `operation` and the rebuild did not scope them to
  // `consumes`: a pattern of a cut cut EVERY body of the part (bunker's gantry). A pattern combines as the feature it
  // repeats does, with that feature's `consumes` unless it names its own.
  ...patternOfCut("F55", "a circular pattern of a cut on one of two stacked bodies", "four Ø4 holes turned about z through the lower box", 4,
    { type: "circularPattern", axis: { type: "datumAxis", axis: "Z" }, count: 4 }, [10, 0, -5]),
  ...patternOfCut("F56", "a linear pattern of a cut on one of two stacked bodies", "three Ø4 holes in a row through the lower box", 3,
    { type: "linearPattern", direction: [1, 0, 0], spacing: 10, count: 3 }, [-10, 0, -5]),
  // ── a STEP file's semantic PMI survives the engine's export (2026-11-06) ────────────────────────────
  // AP242 PMI names faces (docs/engineering.md § PMI in STEP): it comes back only when the engine's export keeps the
  // faces it read. NIST's CTC 01 (public domain; packages/domain/3d-core/fixtures/step-pmi/nist) is read by the engine,
  // written by it, and its PMI, read from the file, is written onto the engine's faces.
  {
    id: "F57",
    title: "a STEP file's semantic PMI is written whole onto the engine's export of the file",
    families: ["interchange", "validity"],
    reference: "NIST MBE PMI CTC 01: one solid; its 23 PMI roots (tolerances, datums, dimensions, notes on faces and edges) on the export are the file's, root by root, and nothing is left unread or unplaced.",
    run(c) {
      const text = readFileSync(fileURLToPath(new URL("../../../../domain/3d-core/fixtures/step-pmi/nist/nist_ctc_01_asme1_ap242-e1.stp", import.meta.url)), "utf8");
      const bodies = c.g.importStep(text);
      if (isRefusal(bodies)) throw new Refused(bodies, "step:import");
      c.check("one solid", bodies.length === 1, `${bodies.length} bodies`);
      for (const b of bodies) c.honest(b, "step:import");
      const exported = c.g.exportStep(bodies);
      if (isRefusal(exported)) throw new Refused(exported, "step:export");
      const read = readStepPmi(text);
      c.check("the file's PMI reads whole", read.unread.length === 0, read.unread.join("; "));
      const out = writeStepPmi(exported, { annotations: read.annotations });
      c.check("each annotation is on a face or an edge of the export", out.unplaced.length === 0, JSON.stringify(out.unplaced.slice(0, 3)));
      const before = pmiGraph(text);
      const diff = graphDifference(before, pmiGraph(out.text));
      c.check("23 roots", before.nodes.length === 23, `${before.nodes.length}`);
      c.check("the export's PMI graph is the file's", !diff.onlyA.length && !diff.onlyB.length, `${diff.onlyA.length} only in the file, ${diff.onlyB.length} only in the export: ${(diff.onlyA[0] ?? diff.onlyB[0] ?? "").slice(0, 200)}`);
    },
  },
  {
    id: "F58",
    title: "a plate of 64 holes, cut by one square inside a hole and one around another",
    families: ["analytic", "validity", "differential"],
    reference: "closed forms: the plate less 64 prisms; a square inside a hole removes nothing; one around a hole replaces it",
    run(c) {
      const T = 2, R = 3;
      const holes: Body[] = [];
      for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) holes.push(cyl(c, R, 4, [-35 + 10 * i, -35 + 10 * j, -1]));
      const plate = cut(c, box(c, 90, 90, T), ...holes);
      const holed = 90 * 90 * T - holes.length * PI * R * R * T;
      c.near("the holes", c.record("holes", plate).volume, holed, 1e-6);
      const inside = cut(c, plate, box(c, 4, 4, 4, [-35, -35, -1]));
      c.near("a square inside a hole", c.record("inside", inside).volume, holed, 1e-6);
      const around = cut(c, plate, box(c, 8, 8, 4, [35, 35, -1]));
      c.near("a square around a hole", c.record("around", around).volume, holed - (64 - PI * R * R) * T, 1e-6);
    },
  },
];

/**
 * Two 40 · 40 · 10 boxes, `a` on z 0..10 and `b` on z 20..30, and a Ø4 cut of `a` 50 high that reaches `b` too, patterned
 * `count` times. A hole is π·2²·10 in a box: 16000 − count·40π. What the pattern acts on:
 *   its own `consumes` or the cut's: `a` alone, `b` is whole and still named;
 *   its own `operation: "cut"` too;
 *   a cut that names no `consumes`, and a pattern that names none: both boxes are cut.
 */
function patternOfCut(id: string, title: string, what: string, count: number, pattern: Record<string, unknown>, at: Vec3): Fixture[] {
  return [
    {
      id,
      title,
      families: ["refusal-honesty", "analytic", "atomicity"],
      reference: `Two 40·40·10 boxes a (z 0..10) and b (z 20..30); a Ø4 × 50 cut of a, patterned: ${what}. With consumes (the cut's or the pattern's own) and with operation "cut": a = 16000 − ${count}·40π, b = 16000 and still its own body. With no consumes anywhere both boxes are cut: ${count}·40π out of each.`,
      run(c) {
        const features = (cutConsumes: boolean, own: Record<string, unknown>) => [
          { id: "a", type: "box", center: [0, 0, 5], size: [40, 40, 10], operation: "new" },
          { id: "b", type: "box", center: [0, 0, 25], size: [40, 40, 10], operation: "new" },
          { id: "cut", type: "cylinder", center: at, axis: Z, radius: 2, height: 50, operation: "cut", ...(cutConsumes ? { consumes: ["a"] } : {}) },
          { id: "pattern", seedFeature: "cut", ...pattern, ...own },
        ];
        const whole = 16000, holed = 16000 - count * 40 * PI;
        const cases: [string, boolean, Record<string, unknown>, number][] = [
          ["the cut's consumes", true, {}, whole],
          ["the pattern's own consumes", true, { consumes: ["a"] }, whole],
          ["operation cut", true, { operation: "cut" }, whole],
          ["no consumes anywhere", false, {}, holed],
        ];
        for (const [name, cutConsumes, own, b] of cases) {
          c.scope = name;
          const built = rebuildIn(c, features(cutConsumes, own));
          const volume = (fid: string) => {
            const body = built.bodies.find((x) => x.featureIds[0] === fid);
            return body ? c.record(`${name} ${fid}`, { engine: c.g.engine, handle: body.shape } as Body).volume : null;
          };
          c.check(`${name}: every feature built`, Object.keys(built.errors).length === 0, JSON.stringify(built.errors));
          c.check(`${name}: two bodies, named a and b`, built.bodies.map((x) => x.id).sort().join() === "a,b", built.bodies.map((x) => x.id).join());
          c.near(`${name}: a`, volume("a"), holed, 1e-9);
          c.near(`${name}: b`, volume("b"), b, 1e-9);
        }
        c.scope = "";
      },
    },
  ];
}

/**
 * A document of `features` rebuilt by the rebuild (`model/rebuild.ts`) on the fixture's engine, every solid it makes
 * checked for honesty as `Ctx.op` checks it.
 */
function rebuildIn(c: Ctx, features: Record<string, unknown>[]): RebuildResult {
  const g = c.g;
  const checked: Geometry = Object.create(g, {
    run: {
      value: (o: Op, inputs: Readonly<Record<string, Body>>, tol?: Tolerance) => {
        const a = g.run(o, inputs, tol);
        if (!isRefusal(a)) c.honest(a.body, o.op);
        return a;
      },
    },
  });
  let doc = newDocument("F54");
  for (const f of features) doc = addFeature(doc, { name: f.id, ...f } as never);
  return rebuild(doc, { geometry: checked, occ: occFromRead(checked), gcs: null } as never);
}

// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Polygon boolean ops, region offsetting and trace outlines in millimetre space.
//
// THE KERNEL IS NOT HERE ANY MORE. This file used to call clipper-lib directly; the booleans and the
// region offset now go through `@commandagi/2d-core`' geometry registry (`boolean`, `inset`,
// `outset`), with clipper-lib registered as their class-C implementation by `@commandagi/polygon-core`
// — see ./geometry-registry.ts. The function names and semantics every EDA engine calls are unchanged:
// nanometre grid (scale 1e6), NonZero fill, ClipperOffset's miter limit 2.
//
// ONE deliberate change: the ROUND-JOIN ARC TOLERANCE is 0.005 mm (KiCad's default max error), not the
// 0.25 mm this file passed before. Clipper clamps it to d/4, so a 0.25 mm clearance was being flattened
// with a sagitta of up to 0.0625 mm — and a chord-flattened outset lies INSIDE the true one, so a
// cleared region came out up to a quarter of its clearance too small at every rounded corner. Measured
// in ./clipper.test.ts ("the round outset is within 5 µm of the true Minkowski sum").
//
// What stays here is EDA's own shape vocabulary — trace copper, pad polygons, round rects — built on
// top. A trace outline is graphics' `offset` (1D → 2D) through the same registry: see traceCopper.
import { type Chain, polylineChain } from "@commandagi/2d-core/geometry/values";
import { Pt } from "./geometry";
import { chainOp, regionOp } from "./geometry-registry";

export type Ring = Pt[];

export function union(subj: Ring[], clip: Ring[] = []): Ring[] {
  return regionOp("boolean", { op: "union", clip: { rings: clip } }, subj);
}
export function intersect(subj: Ring[], clip: Ring[]): Ring[] {
  return regionOp("boolean", { op: "intersect", clip: { rings: clip } }, subj);
}
export function difference(subj: Ring[], clip: Ring[]): Ring[] {
  return regionOp("boolean", { op: "difference", clip: { rings: clip } }, subj);
}

/** Max deviation of a round join from the true arc — KiCad's default `maxError`. */
const ROUND_JOIN_TOLERANCE_MM = 0.005;

/** Inflate (positive) or deflate (negative) polygons by `delta` mm. */
export function offset(
  rings: Ring[],
  delta: number,
  join: "round" | "miter" | "square" = "round",
): Ring[] {
  if (!rings.length) return [];
  return regionOp(
    delta >= 0 ? "outset" : "inset",
    { distance: Math.abs(delta), join, miterLimit: 2, tolerance: ROUND_JOIN_TOLERANCE_MM },
    rings,
  );
}

/**
 * The tolerance every trace outline is held to: KiCad's default `maxError`, the same number the region
 * offsets above use. See {@link traceCopper} for which SIDE of the true outline it falls on.
 */
const TRACE_OUTLINE_TOLERANCE_MM = 0.005;

/**
 * A track's COPPER as a region: its centreline offset by its width through `@commandagi/2d-core`'
 * ONE `offset` operator — round joins and round caps, which is what a track is (KiCad's and every
 * fab's reading) — and never an outline smaller than the copper.
 *
 * ── WHAT THIS REPLACED ────────────────────────────────────────────────────────────────────────────
 *
 * `strokeToPolys`: a capsule per leg, unioned — a SECOND chain offset beside graphics' op, and a wrong
 * one. Its caps were swept through the wrong half-turn, so every "capsule" was a rectangle with a
 * half-disc BITTEN OUT of each end: a free end was short by r, and the outer corner of every bend was
 * notched down to the centreline vertex, because neither rectangle reaches it and the round end that
 * should have did not. Every zone fill cleared, and the autorouter kept out of, that notched shape.
 * Measured for a 0.25 mm track under a 0.2 mm rule, the pour came 59 µm inside the rule at a
 * right-angle bend, 17 µm at a 45° bend and 171 µm at a free end; the outline itself sat r·√2 from the
 * true one on every case in `./trace-outline.test.ts`
 * (docs/records/findings/2026-09-11-eda-trace-outlines-were-a-second-chain-offset.md).
 *
 * ── WHY THE OUTLINE IS GROWN BY THE TOLERANCE ──────────────────────────────────────────────────────
 *
 * Every caller is a KEEP-OUT — a zone fill subtracting foreign copper, the router's obstacles, a diff
 * pair's primary. A flattened round join lies INSIDE the true arc, so an outline exact "within 5 µm"
 * can still be 5 µm short, and for a clearance short is the wrong side. So the op is asked for HALF the
 * tolerance and the radius grown by the other half: the op's outline is within 2.5 µm of the grown
 * one on EITHER side (on an arc the flattened centreline pushes the inner edge OUT, so "inside" is not
 * a direction the op promises), which puts every emitted boundary point between the true outline and
 * 5 µm outside it — KiCad's ERROR_OUTSIDE: it contains the copper and is within the tolerance of it.
 * Growing by the whole tolerance at the whole tolerance was the first version, and the harness measured
 * 9.3 µm outside on a 90° arc. Arc tracks took this care before (a hand-written `+ 0.02` on the width,
 * against the op's then-fixed 0.01); now they share this one rule.
 *
 * A self-crossing centreline is not special here: the registry hands it to polygon-core's clipper
 * offset, because graphics' portable offset refuses it. The result is unioned so the rings are SIMPLE
 * (outer and hole loops by winding) — the portable offset's rings are nonzero-fill outlines whose tight
 * joins overlap themselves, and every consumer downstream treats a ring as a simple polygon.
 */
export function traceCopper(centreline: readonly Pt[] | Chain, widthMm: number): Ring[] {
  const chain: Chain = Array.isArray(centreline)
    ? polylineChain(centreline.length === 1 ? [centreline[0], centreline[0]] : centreline)
    : (centreline as Chain);
  if (!Number.isFinite(widthMm) || widthMm <= 0) throw new Error(`a track needs a positive finite width, got ${widthMm}`);
  const rings = chainOp(
    "offset",
    {
      width: widthMm + TRACE_OUTLINE_TOLERANCE_MM,
      join: "round",
      cap: "round",
      tolerance: TRACE_OUTLINE_TOLERANCE_MM / 2,
    },
    chain,
  );
  return union(rings);
}

/**
 * A circle as a polygon. Its vertices are on the circle, so its chords lie inside it; `outside` puts the chords on
 * the circle's tangents instead (the vertices at r / cos(π/segs)), so the ring CONTAINS the circle, as a keep-out must
 * (KiCad's ERROR_OUTSIDE; see {@link traceCopper}).
 */
export function circlePoly(c: Pt, r: number, segs = 32, outside = false): Ring {
  const ring: Pt[] = [];
  const rv = outside ? r / Math.cos(Math.PI / segs) : r;
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * 2 * Math.PI;
    ring.push({ x: c.x + rv * Math.cos(a), y: c.y + rv * Math.sin(a) });
  }
  return ring;
}

export function rectPoly(cx: number, cy: number, w: number, h: number, rot = 0): Ring {
  const hw = w / 2;
  const hh = h / 2;
  const corners = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ];
  const r = (-rot * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return corners.map((p) => ({ x: cx + p.x * c - p.y * s, y: cy + p.x * s + p.y * c }));
}

export function roundRectPoly(
  cx: number,
  cy: number,
  w: number,
  h: number,
  radius: number,
  rot = 0,
  outside = false,
): Ring {
  const hw = w / 2 - radius;
  const hh = h / 2 - radius;
  const ring: Pt[] = [];
  const segs = 8;
  // `outside`: each corner's chords on the arc's tangents, so the ring contains the shape (as circlePoly's).
  const rv = outside ? radius / Math.cos(Math.PI / (4 * segs)) : radius;
  const cs = [
    { x: hw, y: hh, a0: 0 },
    { x: -hw, y: hh, a0: Math.PI / 2 },
    { x: -hw, y: -hh, a0: Math.PI },
    { x: hw, y: -hh, a0: (3 * Math.PI) / 2 },
  ];
  for (const c of cs) {
    for (let i = 0; i <= segs; i++) {
      const a = c.a0 + (i / segs) * (Math.PI / 2);
      ring.push({ x: c.x + rv * Math.cos(a), y: c.y + rv * Math.sin(a) });
    }
  }
  const r = (-rot * Math.PI) / 180;
  const co = Math.cos(r);
  const si = Math.sin(r);
  return ring.map((p) => ({ x: cx + p.x * co - p.y * si, y: cy + p.x * si + p.y * co }));
}

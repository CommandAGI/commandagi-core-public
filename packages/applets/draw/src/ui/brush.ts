// THE PAINTBRUSH'S BRUSHES (Illustrator's calligraphic and art brushes, after vectorcraft's `crates/brush`), as filled
// outlines. A brushed stroke is written into the code as the `<path d>` of its outline, filled with the stroke colour,
// so the file says what is drawn and nothing has to be recomputed to read it.
//
// Calligraphic: an elliptical nib swept along the path. The swept area of an ellipse moving along a curve is bounded
// by its support points in the directions normal to the path; at a corner the tangent is fanned so the outer edge
// follows the nib around it, and the ends are the nib's own half-outlines.
// Art: an outline drawn along a unit length (x 0..1, y −½..½), stretched along the path and scaled across it.
// Both are unioned through the polygon kernel (self-overlaps of a tight curve vanish) and fitted back to curves.
//
// PURE: no DOM.

import { evaluateGeometry, type GeometryOperatorRegistry, type GeometryPolicy } from "@commandagi/2d-core/geometry";
import { regionValue, type Ring } from "@commandagi/2d-core/geometry/values";
import type { SubPath, Vec2 } from "../types.js";
import { fitPolyline, flatten, ringsToSubpaths } from "./pathops.js";

export interface CalligraphicBrush {
  kind: "calligraphic";
  /** The nib's angle, degrees counter-clockwise on the page. */
  angle: number;
  /** Minor over major diameter, 0..1 (1 is round). */
  roundness: number;
  /** The nib's major diameter, px. */
  size: number;
}

export interface ArtBrush {
  kind: "art";
  art: "taper" | "taper-end" | "ribbon";
  /** The art's width across the path, px. */
  size: number;
}

export type Brush = CalligraphicBrush | ArtBrush;

/** The brushes the Paintbrush offers; each id names its label in the catalog (`tools.paintbrush.values.brush.<id>`). */
export const BRUSH_LIBRARY: { id: string; brush: Brush }[] = [
  { id: "calligraphic45", brush: { kind: "calligraphic", angle: 45, roundness: 0.2, size: 5 } },
  { id: "calligraphicRound", brush: { kind: "calligraphic", angle: 0, roundness: 1, size: 5 } },
  { id: "taper", brush: { kind: "art", art: "taper", size: 8 } },
  { id: "taperEnd", brush: { kind: "art", art: "taper-end", size: 8 } },
  { id: "ribbon", brush: { kind: "art", art: "ribbon", size: 8 } },
];

const POLICY: GeometryPolicy = { allowNonPortable: true, allowRemote: false, determinism: "required" };

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x;
const len = (a: Vec2) => Math.hypot(a.x, a.y);
const unit = (a: Vec2): Vec2 => {
  const l = len(a);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 1, y: 0 };
};
/** The left normal of a direction. */
const normal = (v: Vec2): Vec2 => ({ x: -v.y, y: v.x });
/** `base` turned by `angle` towards its left normal. */
const rot = (base: Vec2, angle: number): Vec2 => add(mul(base, Math.cos(angle)), mul(normal(base), Math.sin(angle)));

/** A corner sharper than this fans the nib around it. */
const CORNER = (20 * Math.PI) / 180;

/** The pointer's points as a smoothed polyline: fitted to curves (as the pencil), then flattened finely. */
function track(points: readonly Vec2[], size: number): Vec2[] {
  const fitted = fitPolyline(points, false, Math.max(0.5, size * 0.08), (60 * Math.PI) / 180);
  if (!fitted) return [];
  const pts = flatten(fitted, Math.max(0.02, size * 0.01));
  // Evenly dense: the curve fit of the outline needs points along a long straight edge too.
  const step = Math.max(0.5, size / 4);
  const out: Vec2[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last) out.push(p);
    else {
      const d = len(sub(p, last));
      if (d < 1e-6) continue;
      const k = Math.ceil(d / step);
      for (let i = 1; i <= k; i++) out.push(add(last, mul(sub(p, last), i / k)));
    }
  }
  return out;
}

/** Samples of point and tangent along a polyline, fanned at corners. */
function samples(pts: readonly Vec2[]): { p: Vec2; t: Vec2 }[] {
  const out: { p: Vec2; t: Vec2 }[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = i > 0 ? unit(sub(pts[i]!, pts[i - 1]!)) : null;
    const b = i < n - 1 ? unit(sub(pts[i + 1]!, pts[i]!)) : null;
    if (a && b) {
      const turn = Math.atan2(cross(a, b), dot(a, b));
      if (Math.abs(turn) > CORNER) {
        const steps = Math.max(1, Math.ceil(Math.abs(turn) / ((10 * Math.PI) / 180)));
        for (let k = 0; k <= steps; k++) out.push({ p: pts[i]!, t: rot(a, (turn * k) / steps) });
      } else out.push({ p: pts[i]!, t: unit(add(a, b)) });
    } else out.push({ p: pts[i]!, t: (a ?? b)! });
  }
  return out;
}

/** The support point of an elliptical nib in direction `d`. */
function nibSupport(b: CalligraphicBrush, size: number, d: Vec2): Vec2 {
  const th = (b.angle * Math.PI) / 180;
  const u = { x: Math.cos(th), y: -Math.sin(th) };
  const v = normal(u);
  const ra = Math.max(1e-4, size / 2), rb = Math.max(1e-4, ra * Math.max(0.01, Math.min(1, b.roundness)));
  const du = dot(u, d), dv = dot(v, d);
  const den = Math.max(1e-12, Math.hypot(ra * du, rb * dv));
  return add(mul(u, (ra * ra * du) / den), mul(v, (rb * rb * dv) / den));
}

function sweep(pts: readonly Vec2[], b: CalligraphicBrush, size: number): Ring[] {
  const s = samples(pts);
  if (!s.length) return [];
  const left = s.map(({ p, t }) => add(p, nibSupport(b, size, normal(t))));
  const right = s.map(({ p, t }) => add(p, nibSupport(b, size, mul(normal(t), -1))));
  const cap = (p: Vec2, t: Vec2, from: number, to: number, out: Vec2[]) => {
    const steps = 16;
    for (let k = 1; k < steps; k++) out.push(add(p, nibSupport(b, size, rot(t, from + ((to - from) * k) / steps))));
  };
  const half = Math.PI / 2;
  const poly = [...left];
  const end = s[s.length - 1]!, start = s[0]!;
  cap(end.p, end.t, half, -half, poly);
  poly.push(...[...right].reverse());
  cap(start.p, start.t, -half, -3 * half, poly);
  return [poly];
}

/** The art's half-width at `x` (0..1 along), as a fraction of its width; `notch` for the ribbon's ends. */
function artProfile(art: ArtBrush["art"]): { top: (x: number) => number; ends?: number } {
  switch (art) {
    case "taper":
      return { top: (x) => 0.5 * Math.sin(Math.PI * x) };
    case "taper-end": {
      // A round start a tenth of the length, then a straight thinning to a point.
      const r = 0.1;
      return { top: (x) => (x < r ? 0.5 * Math.sqrt(Math.max(0, 1 - ((r - x) / r) ** 2)) : (0.5 * (1 - x)) / (1 - r)) };
    }
    case "ribbon":
      return { top: () => 0.5, ends: 0.04 };
  }
}

function warp(pts: readonly Vec2[], b: ArtBrush, size: number): Ring[] {
  const n = pts.length;
  if (n < 2) return [];
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1]! + len(sub(pts[i]!, pts[i - 1]!)));
  const L = cum[n - 1]!;
  if (L < 1e-6) return [];
  // Vertex tangents (the mean of the two segments), interpolated along each segment, so the art bends smoothly.
  const tangents = pts.map((_, i) => unit(add(i > 0 ? unit(sub(pts[i]!, pts[i - 1]!)) : { x: 0, y: 0 }, i < n - 1 ? unit(sub(pts[i + 1]!, pts[i]!)) : { x: 0, y: 0 })));
  let seg = 0;
  const map = (x: number, y: number): Vec2 => {
    const s = Math.max(0, Math.min(L, x * L));
    while (seg > 0 && cum[seg]! > s) seg--;
    while (seg < n - 2 && cum[seg + 1]! < s) seg++;
    const f = (s - cum[seg]!) / Math.max(1e-12, cum[seg + 1]! - cum[seg]!);
    const p = add(pts[seg]!, mul(sub(pts[seg + 1]!, pts[seg]!), f));
    const t = unit(add(mul(tangents[seg]!, 1 - f), mul(tangents[seg + 1]!, f)));
    return add(p, mul(normal(t), y * size));
  };
  const { top, ends } = artProfile(b.art);
  const steps = Math.max(64, Math.ceil(L / 2));
  const xs = Array.from({ length: steps + 1 }, (_, k) => k / steps);
  const ring: Vec2[] = [];
  if (ends) ring.push(map(ends, 0));
  for (const x of xs) ring.push(map(x, top(x)));
  if (ends) ring.push(map(1 - ends, 0));
  for (const x of [...xs].reverse()) ring.push(map(x, -top(x)));
  return [ring];
}

/**
 * The filled outline of a brushed stroke through `points` (the pointer's raw points): the nib swept, or the art
 * stretched, along the smoothed path, unioned and fitted to curves. `weight` scales the brush's size.
 */
export function brushOutline(registry: GeometryOperatorRegistry, points: readonly Vec2[], brush: Brush, weight = 1): SubPath[] {
  const size = brush.size * weight;
  const pts = track(points, size);
  if (pts.length < 2) return [];
  const rings = (brush.kind === "calligraphic" ? sweep(pts, brush, size) : warp(pts, brush, size)).filter((r) => r.length >= 3);
  if (!rings.length) return [];
  const out = evaluateGeometry(
    registry,
    "boolean",
    { op: "union", clip: { rings: [] } },
    regionValue({ rings }),
    { dim: "2D", vertexCount: rings.reduce((t, r) => t + r.length, 0) },
    POLICY,
  );
  if (out.kind === "refuse") throw new Error(out.detail);
  if (out.value.dim !== "2D") throw new Error(`the brush's union returned ${out.value.dim}, not a region`);
  return ringsToSubpaths(out.value.region.rings, Math.max(0.05, Math.min(0.25, size * 0.02)));
}

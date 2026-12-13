/**
 * A BOARD'S MAGNETIC NEAR FIELD — what a near-field probe held over the copper would read, computed from the copper.
 *
 * Every straight piece of a current path is a finite filament, and its field has a closed form (Biot–Savart
 * integrated along the piece):
 *
 *   H(P) = I / (4 pi d) · (cos a1 − cos a2) · (u × rhô)
 *
 * where u is the piece's direction, d the distance from P to the piece's line, rhô the unit vector from the line to
 * P, and cos a1, cos a2 the projections of P−A and P−B on u over their lengths. The field of a path is the sum over
 * its pieces, and a closed loop's sum is exact for any loop made of straight pieces.
 *
 * ── WHERE THE CURRENT FLOWS ─────────────────────────────────────────────────────────────────────────
 *
 * A current is not a property of a net: it is a property of a PATH. {@link copperPath} finds the path the copper
 * gives between two points of a net — tracks and the vias between layers, joined where their ends meet — as the
 * shortest by length. That is the path of least inductance only approximately (it is the lowest-resistance path on
 * equal widths, and current at a switching frequency follows the loop of least area); every caller records it as an
 * assumption. A path's pieces are 3-D: a via is a vertical piece from one layer's height to the other's.
 *
 * ── WHAT IT IS NOT ──────────────────────────────────────────────────────────────────────────────────
 *
 * Magnetostatic: the field of a current at one instant, with no retardation, so it holds within about a tenth of a
 * wavelength of the copper (a probe over the board, never an antenna's far field). No radiation pattern, no
 * displacement current, no field of a plane's spread return current (a board with a plane needs its image or its
 * mesh; this sums only the pieces it is given). Not EMC sign-off.
 *
 * PURE: geometry. No DOM, no IO, no clock.
 */

import { MU0 } from "./parasitics";

export type Vec3 = readonly [number, number, number];

/** One straight piece of a current path, mm, carrying `amps` from `a` to `b`. */
export interface CurrentPiece {
  a: Vec3;
  b: Vec3;
  amps: number;
  /** Where it came from (a net, a part's body), for a report. */
  label?: string;
}

/**
 * H (A/m) at point p (mm) from one finite straight filament. Zero on the filament's own line (the closed form is
 * singular there, and a filament has no field on its axis by symmetry).
 */
export function pieceField(piece: CurrentPiece, p: Vec3): [number, number, number] {
  const [ax, ay, az] = piece.a, [bx, by, bz] = piece.b;
  let ux = bx - ax, uy = by - ay, uz = bz - az;
  const len = Math.hypot(ux, uy, uz);
  if (!(len > 0) || piece.amps === 0) return [0, 0, 0];
  ux /= len; uy /= len; uz /= len;
  // Work in metres.
  const r1x = (p[0] - ax) * 1e-3, r1y = (p[1] - ay) * 1e-3, r1z = (p[2] - az) * 1e-3;
  const r2x = (p[0] - bx) * 1e-3, r2y = (p[1] - by) * 1e-3, r2z = (p[2] - bz) * 1e-3;
  const t1 = r1x * ux + r1y * uy + r1z * uz;
  const t2 = r2x * ux + r2y * uy + r2z * uz;
  const rhox = r1x - t1 * ux, rhoy = r1y - t1 * uy, rhoz = r1z - t1 * uz;
  const d = Math.hypot(rhox, rhoy, rhoz);
  if (d < 1e-12) return [0, 0, 0];
  const n1 = Math.hypot(r1x, r1y, r1z), n2 = Math.hypot(r2x, r2y, r2z);
  const mag = (piece.amps / (4 * Math.PI * d)) * (t1 / n1 - t2 / n2);
  // Direction u × rhô.
  const cx = (uy * rhoz - uz * rhoy) / d, cy = (uz * rhox - ux * rhoz) / d, cz = (ux * rhoy - uy * rhox) / d;
  return [mag * cx, mag * cy, mag * cz];
}

/** H (A/m) at p (mm) from every piece, summed in the order given (so the sum is the same bits every run). */
export function fieldAt(pieces: readonly CurrentPiece[], p: Vec3): [number, number, number] {
  let hx = 0, hy = 0, hz = 0;
  for (const piece of pieces) {
    const [x, y, z] = pieceField(piece, p);
    hx += x; hy += y; hz += z;
  }
  return [hx, hy, hz];
}

/** A horizontal scan plane: `nx × ny` points over [x0, x1] × [y0, y1] mm at height z mm. */
export interface ScanPlane {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  z: number;
  nx: number;
  ny: number;
}

export interface NearFieldScan {
  plane: ScanPlane;
  /** H components (A/m), row-major [j * nx + i], y from y0 at j = 0. */
  hx: Float64Array;
  hy: Float64Array;
  hz: Float64Array;
  /** |H| (A/m). */
  magnitude: Float64Array;
  peak: { value: number; at: Vec3 };
}

/** |H| over a plane above (or through) the board. */
export function scanNearField(pieces: readonly CurrentPiece[], plane: ScanPlane): NearFieldScan {
  const { nx, ny } = plane;
  if (!(nx >= 2 && ny >= 2)) throw new Error("near-field scan: at least 2 × 2 points");
  const n = nx * ny;
  const hx = new Float64Array(n), hy = new Float64Array(n), hz = new Float64Array(n), magnitude = new Float64Array(n);
  let peak = { value: -1, at: [0, 0, 0] as Vec3 };
  for (let j = 0; j < ny; j++) {
    const y = plane.y0 + ((plane.y1 - plane.y0) * j) / (ny - 1);
    for (let i = 0; i < nx; i++) {
      const x = plane.x0 + ((plane.x1 - plane.x0) * i) / (nx - 1);
      const k = j * nx + i;
      const [a, b, c] = fieldAt(pieces, [x, y, plane.z]);
      hx[k] = a; hy[k] = b; hz[k] = c;
      magnitude[k] = Math.hypot(a, b, c);
      if (magnitude[k]! > peak.value) peak = { value: magnitude[k]!, at: [x, y, plane.z] };
    }
  }
  return { plane, hx, hy, hz, magnitude, peak };
}

/**
 * The flux (Wb per metre of victim, or Wb for a loop) is not computed here; what a victim line picks up magnetically
 * is the mutual inductance of its loop with the aggressor's, which needs the victim's return. This gives the field at
 * the victim's copper, the number a layout review compares.
 */
export function fieldAlong(pieces: readonly CurrentPiece[], a: Vec3, b: Vec3, samples = 16): { mean: number; max: number } {
  let sum = 0, max = 0;
  for (let s = 0; s < samples; s++) {
    const t = (s + 0.5) / samples;
    const p: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const h = Math.hypot(...fieldAt(pieces, p));
    sum += h;
    if (h > max) max = h;
  }
  return { mean: sum / samples, max };
}

// ── The copper a current takes ──────────────────────────────────────────────────────────────────────

/** A straight track piece of one net on one layer, mm. */
export interface CopperTrack {
  a: { x: number; y: number };
  b: { x: number; y: number };
  layer: string;
  net: string;
}

export interface CopperVia {
  at: { x: number; y: number };
  net: string;
  /** The copper layers it joins (a through via: all of them). */
  layers: readonly string[];
}

/** A point a path starts or ends at: a pad's centre on its layer(s), with a reach (mm) a track end must fall within. */
export interface CopperTerminal {
  at: { x: number; y: number };
  layers: readonly string[];
  reachMm: number;
}

/**
 * The shortest path of one net's copper between two terminals, as 3-D pieces from `from` to `to`; null when the
 * copper does not join them. `layerZ` gives each copper layer's height (mm). Ends meet within `snapMm` (default
 * 1 µm). The pieces start at the `from` terminal's centre and end at the `to` terminal's centre (a pad's own copper
 * joins the track's end to its centre).
 */
export function copperPath(
  tracks: readonly CopperTrack[],
  vias: readonly CopperVia[],
  net: string,
  from: CopperTerminal,
  to: CopperTerminal,
  layerZ: Readonly<Record<string, number>>,
  snapMm = 1e-3,
): Vec3[] | null {
  const key = (layer: string, x: number, y: number) => `${layer}|${Math.round(x / snapMm)}|${Math.round(y / snapMm)}`;
  const pos = new Map<string, Vec3>();
  const adj = new Map<string, { to: string; w: number }[]>();
  const node = (layer: string, x: number, y: number) => {
    const z = layerZ[layer];
    if (z === undefined) throw new Error(`copper path: no height for layer ${layer}`);
    const k = key(layer, x, y);
    if (!pos.has(k)) {
      pos.set(k, [x, y, z]);
      adj.set(k, []);
    }
    return k;
  };
  const link = (p: string, q: string) => {
    if (p === q) return;
    const [ax, ay, az] = pos.get(p)!, [bx, by, bz] = pos.get(q)!;
    const w = Math.hypot(bx - ax, by - ay, bz - az);
    adj.get(p)!.push({ to: q, w });
    adj.get(q)!.push({ to: p, w });
  };
  for (const t of tracks) if (t.net === net) link(node(t.layer, t.a.x, t.a.y), node(t.layer, t.b.x, t.b.y));
  // A via joins the track ends at its position on each of its layers.
  for (const v of vias) {
    if (v.net !== net) continue;
    const ks = v.layers.filter((l) => layerZ[l] !== undefined).map((l) => node(l, v.at.x, v.at.y));
    for (let i = 0; i + 1 < ks.length; i++) link(ks[i]!, ks[i + 1]!);
  }
  const terminal = (t: CopperTerminal) => {
    const k = node(t.layers[0]!, t.at.x, t.at.y);
    // A track end within the snap distance is the pad's centre exactly, so a loop closes bit for bit.
    pos.set(k, [t.at.x, t.at.y, layerZ[t.layers[0]!]!]);
    const hits: string[] = [];
    for (const [q, [x, y, z]] of pos) {
      if (q === k) continue;
      const onLayer = t.layers.some((l) => layerZ[l] === z);
      if (onLayer && Math.hypot(x - t.at.x, y - t.at.y) <= t.reachMm) hits.push(q);
    }
    for (const q of hits.sort()) link(k, q);
    return k;
  };
  const s = terminal(from), e = terminal(to);
  // Dijkstra, ties broken by key so the path is the same every run.
  const dist = new Map<string, number>([[s, 0]]), prev = new Map<string, string>(), done = new Set<string>();
  for (;;) {
    let best: string | null = null, bd = Infinity;
    for (const [k, d] of dist) if (!done.has(k) && (d < bd || (d === bd && best !== null && k < best))) { best = k; bd = d; }
    if (best === null) return null;
    if (best === e) break;
    done.add(best);
    for (const { to: q, w } of adj.get(best)!) {
      const nd = bd + w;
      if (nd < (dist.get(q) ?? Infinity)) {
        dist.set(q, nd);
        prev.set(q, best);
      }
    }
  }
  const keys = [e];
  while (keys[0] !== s) keys.unshift(prev.get(keys[0]!)!);
  return keys.map((k) => pos.get(k)!);
}

/** A polyline of points as pieces carrying `amps` along it. */
export function piecesAlong(points: readonly Vec3[], amps: number, label?: string): CurrentPiece[] {
  const out: CurrentPiece[] = [];
  for (let i = 0; i + 1 < points.length; i++) out.push({ a: points[i]!, b: points[i + 1]!, amps, label });
  return out;
}

/** The method the near-field scan names, as `model/methods.ts` lists it. */
export const NEAR_FIELD_METHOD = "magnetostatic Biot–Savart over straight current pieces (finite-filament closed form)";

/** μ0 · H: the flux density (T) a probe reads, for a caller who wants B. */
export const fluxDensity = (h: number) => MU0 * h;

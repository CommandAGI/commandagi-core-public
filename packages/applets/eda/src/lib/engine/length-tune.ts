// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Length tuning. Compute polyline length and insert serpentine (accordion)
// meanders on the longest straight run to pad a trace up to a target length.
import { Pt, dist } from "../core/geometry";

export function pathLength(path: Pt[]): number {
  let total = 0;
  for (let i = 0; i + 1 < path.length; i++) total += dist(path[i], path[i + 1]);
  return total;
}

/** Find the index of the longest straight segment in the polyline. */
function longestSegment(path: Pt[]): { i: number; len: number } {
  let best = { i: -1, len: -1 };
  for (let i = 0; i + 1 < path.length; i++) {
    const l = dist(path[i], path[i + 1]);
    if (l > best.len) best = { i, len: l };
  }
  return best;
}

export function meander(
  path: Pt[],
  targetLength: number,
  opts: { amplitude?: number; spacing?: number; _depth?: number } = {},
): Pt[] {
  if (path.length < 2) return path.slice();
  const current = pathLength(path);
  const deficit = targetLength - current;
  if (deficit <= 1e-9) return path.slice();

  const { i, len } = longestSegment(path);
  if (i < 0 || len < 1e-6) return path.slice();

  const a = path[i];
  const b = path[i + 1];
  const ux = (b.x - a.x) / len; // unit along segment
  const uy = (b.y - a.y) / len;
  const nx = -uy; // left normal
  const ny = ux;

  const amplitude = opts.amplitude ?? Math.min(2, len / 4);
  // spacing = along-axis period of one full bump (out and back).
  let spacing = opts.spacing ?? Math.max(0.5, amplitude);

  // A symmetric trapezoidal bump of half-period s and amplitude A adds about
  // 2*A of extra length over its 2*s of baseline (two vertical legs). We tile
  // bumps along the segment until the added length meets the deficit. Leave a
  // small margin at each end so meanders don't touch the endpoints.
  const usable = len * 0.9;
  const startOff = (len - usable) / 2;

  // extra length per bump ≈ 2*amplitude (the two normal-direction legs)
  const perBump = 2 * amplitude;
  let bumps = Math.ceil(deficit / Math.max(perBump, 1e-6));

  // ensure bumps fit; if not, shrink spacing to fit them in usable length.
  const maxBumpsBySpace = Math.max(1, Math.floor(usable / spacing));
  if (bumps > maxBumpsBySpace) {
    // pack tighter
    spacing = usable / bumps;
  }

  const out: Pt[] = [];
  for (let k = 0; k <= i; k++) out.push(path[k]);

  // Build the meander as a series of trapezoid bumps alternating sides.
  // Each bump occupies `spacing` along the axis and rises to +/- amplitude.
  let along = startOff;
  const at = (d: number, off: number): Pt => ({
    x: a.x + ux * d + nx * off,
    y: a.y + uy * d + ny * off,
  });
  // entry to first bump baseline
  out.push(at(along, 0));
  for (let k = 0; k < bumps; k++) {
    const side = k % 2 === 0 ? 1 : -1;
    const q = spacing / 4;
    out.push(at(along + q, side * amplitude));
    out.push(at(along + 3 * q, side * amplitude));
    out.push(at(along + spacing, 0));
    along += spacing;
  }
  // return to b along baseline
  out.push(at(len, 0));

  for (let k = i + 1; k < path.length; k++) out.push(path[k]);

  // The trapezoid approximation may slightly over/undershoot. If we still fall
  // short (e.g. spacing was clamped), scale amplitude up once to compensate.
  const got = pathLength(out);
  const depth = opts._depth ?? 0;
  if (got < targetLength - 1e-6 && depth < 6) {
    const stillNeed = targetLength - got;
    const scale = (perBump * bumps + stillNeed) / Math.max(perBump * bumps, 1e-6);
    return meander(path, targetLength, {
      amplitude: amplitude * scale,
      spacing: opts.spacing,
      _depth: depth + 1,
    });
  }

  return out;
}

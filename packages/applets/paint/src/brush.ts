/**
 * THE BRUSH ENGINE — turning a pointer path into pixels. No Photo/Draw equivalent: this is the genuinely
 * new thing Paint adds to the shared op-graph/raster substrate.
 *
 * Pure function of `(backdrop, stroke) → new Surface2D`. No DOM, no canvas element, no `Math.random()` —
 * it operates purely on float `Surface2D` math so it runs identically in the browser
 * (accumulating live `PointerEvent`s into `StrokePoint[]`) and in the headless eval Lambda, and so a
 * document renders the same stroke the same way forever, on any machine.
 *
 * ## The algorithm, once
 *
 *  1. RESAMPLE the path to evenly spaced STAMPS (`spacing * size` px apart) — the raw pointer samples are
 *     too sparse at drag speed to look like a continuous stroke otherwise. Pressure (and tilt, if given)
 *     are linearly interpolated between the two straddling points. `stroke.mirror` doubles the stamp set
 *     at evaluate time (never baked into `points`), so a symmetry stroke is still one node.
 *  2. Each stamp gets a KIND-SPECIFIC coverage kernel (see {@link kernelCoverage}), sized by pressure —
 *     pressure modulates the brush RADIUS, not just opacity, which is what makes a stroke taper.
 *  3. For every colour-depositing kind (round/soft/flat/dryInk/texture/eraser): stamps are composited
 *     into a STROKE-LOCAL buffer first, by MAX-alpha accumulation (`max(existing, coverage*flow)` per
 *     pixel, never additive) — so a stroke that loops back over itself never exceeds its own flow
 *     ceiling. That finished stroke-local buffer is composited onto the backdrop exactly ONCE, at
 *     `brush.opacity`. The two ceilings compose (`flow` bounds the stroke-local alpha, `opacity` scales
 *     it going onto the backdrop), so a stroke can never deposit more than `brush.opacity` alpha no
 *     matter how many times it crosses itself. `eraser` is not a blend mode — it's an alpha SUBTRACTION,
 *     so it gets its own tiny pass rather than being forced through `compositeSurface`.
 *  4. `smudge` is fundamentally different: it reads-and-drags existing pixels rather than depositing new
 *     colour, so it runs stamp-by-stamp SEQUENTIALLY on a mutated working copy of the backdrop — no
 *     stroke-local buffer, no two-pass. See {@link renderSmudgeStroke}.
 *
 * Determinism (`dryInk`'s per-stamp variance, `texture`'s grain, `jitter`'s wobble) comes from a tiny
 * seeded PRNG keyed by the stroke's own point count + stamp index — never `Math.random()` — because this
 * file may run in the headless eval Lambda, where two renders of the same stroke must produce the same
 * bytes.
 */

import { clamp01 } from "@commandagi/2d-core/color";
import { cloneSurface, compositeSurface, type Surface2D } from "@commandagi/2d-core/image";
import { floatSamples, paintSurface } from "./surface";

export const BRUSH_KINDS = [
  "round",
  "soft",
  "flat",
  "dryInk",
  "texture",
  "eraser",
  "smudge",
] as const;
export type BrushKind = (typeof BRUSH_KINDS)[number];

export interface BrushSnapshot {
  kind: BrushKind;
  /** px, brush diameter at full pressure. */
  size: number;
  /** 0..1, the stroke's overall alpha ceiling. */
  opacity: number;
  /** 0..1, per-stamp deposit rate (distinct from opacity — see the module doc's step 3). */
  flow: number;
  /** 0..1, stamp interval as a fraction of `size` (0.15 = a stamp every 15% of the brush diameter). */
  spacing: number;
  /** 0..1, random per-stamp size/position wobble — the `texture`/`dryInk` feel. */
  jitter: number;
  /** radians, for `flat` — the brush rectangle's own rotation offset before it follows stroke direction. */
  angle?: number;
  /** 0..1, how sharp a round brush's edge is (1: a one-pixel edge; absent: 0.85). */
  hardness?: number;
}

export interface StrokePoint {
  x: number;
  y: number;
  /** 0..1, from `PointerEvent.pressure` (default 0.5 for a mouse with no pressure). */
  pressure: number;
  /** degrees, from `PointerEvent.tiltX`/`tiltY`, optional. */
  tiltX?: number;
  tiltY?: number;
  /** ms since stroke start, for velocity-based dynamics. */
  t: number;
}

export interface StrokeParams {
  points: StrokePoint[];
  brush: BrushSnapshot;
  /** Straight alpha, sRGB 0..1 — ignored by "smudge". */
  color: [number, number, number, number];
  /** Symmetry: mirror across a vertical (`axis:"x"`, `center` = the x coordinate of the mirror line) or
   *  horizontal line, in DOCUMENT pixel space. */
  mirror?: { axis: "x" | "y"; center: number } | null;
}

// ── A tiny deterministic PRNG, keyed by the stroke's own shape — never Math.random() ──────────────

function seedFor(pointCount: number, stampIndex: number): number {
  let h = (pointCount * 2654435761) ^ (stampIndex * 2246822519);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h ^= h >>> 13;
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── A cheap deterministic 2D value-noise field, for `texture` ──────────────────────────────────────

function hash2(x: number, y: number): number {
  let h = x * 374761393 + y * 668265263;
  h = (h ^ (h >>> 13)) * 1274126177;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function smoothStep(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise2D(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const sx = smoothStep(x - x0);
  const sy = smoothStep(y - y0);
  const n00 = hash2(x0, y0);
  const n10 = hash2(x0 + 1, y0);
  const n01 = hash2(x0, y0 + 1);
  const n11 = hash2(x0 + 1, y0 + 1);
  const ix0 = n00 + (n10 - n00) * sx;
  const ix1 = n01 + (n11 - n01) * sx;
  return ix0 + (ix1 - ix0) * sy;
}

// ── Step 1: resample the path to evenly spaced stamps ──────────────────────────────────────────────

interface Stamp {
  x: number;
  y: number;
  pressure: number;
  tiltX?: number;
  tiltY?: number;
  /** Unit direction of travel at this stamp (for `flat`/`dryInk`'s rotated rectangle). */
  dirX: number;
  dirY: number;
  /** Stable per-stamp index, for the seeded PRNG. */
  index: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function resamplePath(points: StrokePoint[], brush: BrushSnapshot): Stamp[] {
  if (points.length === 0) return [];
  const interval = Math.max(0.5, brush.spacing * brush.size);
  const first = points[0]!;
  const angle0 = brush.angle ?? 0;
  const stamps: Stamp[] = [
    {
      x: first.x,
      y: first.y,
      pressure: first.pressure,
      tiltX: first.tiltX,
      tiltY: first.tiltY,
      dirX: Math.cos(angle0),
      dirY: Math.sin(angle0),
      index: 0,
    },
  ];
  let carry = interval;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const segDx = b.x - a.x;
    const segDy = b.y - a.y;
    const segLen = Math.hypot(segDx, segDy);
    if (segLen <= 0) continue;
    let travelled = 0;
    while (carry <= segLen - travelled) {
      travelled += carry;
      const t = travelled / segLen;
      const x = a.x + segDx * t;
      const y = a.y + segDy * t;
      const pressure = lerp(a.pressure, b.pressure, t);
      const tiltX = a.tiltX != null && b.tiltX != null ? lerp(a.tiltX, b.tiltX, t) : undefined;
      const tiltY = a.tiltY != null && b.tiltY != null ? lerp(a.tiltY, b.tiltY, t) : undefined;
      const prev = stamps[stamps.length - 1]!;
      let dx = x - prev.x;
      let dy = y - prev.y;
      const dlen = Math.hypot(dx, dy);
      if (dlen > 1e-6) {
        dx /= dlen;
        dy /= dlen;
      } else {
        dx = prev.dirX;
        dy = prev.dirY;
      }
      stamps.push({ x, y, pressure, tiltX, tiltY, dirX: dx, dirY: dy, index: stamps.length });
      carry = interval;
    }
    carry -= segLen - travelled;
  }
  return stamps;
}

/** Add the mirrored stamp set (step 1's symmetry doubling) — never baked into `points`. */
function withMirror(stamps: Stamp[], mirror: StrokeParams["mirror"]): Stamp[] {
  if (!mirror) return stamps;
  const mirrored: Stamp[] = stamps.map((s, i) => ({
    x: mirror.axis === "x" ? 2 * mirror.center - s.x : s.x,
    y: mirror.axis === "y" ? 2 * mirror.center - s.y : s.y,
    pressure: s.pressure,
    tiltX: s.tiltX,
    tiltY: s.tiltY,
    dirX: mirror.axis === "x" ? -s.dirX : s.dirX,
    dirY: mirror.axis === "y" ? -s.dirY : s.dirY,
    index: stamps.length + i,
  }));
  return [...stamps, ...mirrored];
}

function buildStamps(points: StrokePoint[], brush: BrushSnapshot, mirror: StrokeParams["mirror"]): Stamp[] {
  return withMirror(resamplePath(points, brush), mirror);
}

// ── Step 2: kind-specific coverage kernels ──────────────────────────────────────────────────────────

/** One stamp's 0..1 coverage at document-space offset `(dx, dy)` from its own centre. */
function kernelCoverage(kind: BrushKind, dx: number, dy: number, r: number, dirX: number, dirY: number, hardness = 0.85): number {
  const dist = Math.hypot(dx, dy);
  switch (kind) {
    case "round":
    case "eraser":
      // The edge is the soft (1 - hardness) of the radius, never an antialiasing-free hard circle.
      return clamp01((r - dist) / Math.max(1, r * (1 - clamp01(hardness))));
    case "soft":
    case "texture": {
      const sigma = r * 0.5;
      return Math.exp(-(dist * dist) / (2 * sigma * sigma));
    }
    case "flat":
    case "dryInk": {
      // A rotated rectangle aligned to the stroke's local direction: width = r*2, height = r*0.55.
      const width = r * 2;
      const height = r * 0.55;
      const len = Math.hypot(dirX, dirY) || 1;
      const ux = dirX / len;
      const uy = dirY / len;
      const u = dx * ux + dy * uy; // along the direction of travel
      const v = -dx * uy + dy * ux; // perpendicular
      const covU = clamp01((width / 2 - Math.abs(u)) / Math.max(1, width * 0.08));
      const covV = clamp01((height / 2 - Math.abs(v)) / Math.max(1, height * 0.15));
      return covU * covV;
    }
    case "smudge":
      return 0; // handled entirely separately — see renderSmudgeStroke
    default:
      return 0;
  }
}

// ── Steps 2+3: round/soft/flat/dryInk/texture/eraser — the two-pass, colour-depositing kinds ───────

function renderDepositStroke(backdrop: Surface2D, stroke: StrokeParams): Surface2D {
  const { brush, points, color } = stroke;
  const { width: w, height: h } = backdrop.descriptor.extent;
  const strokeLocal = paintSurface(w, h);
  const local = floatSamples(strokeLocal);
  const stamps = buildStamps(points, brush, stroke.mirror);
  const jitterAmt = clamp01(brush.jitter);

  for (const stamp of stamps) {
    const rng = mulberry32(seedFor(points.length, stamp.index));
    const baseR = Math.max(1, (brush.size / 2) * (0.25 + 0.75 * clamp01(stamp.pressure)));
    const sizeJitter = jitterAmt > 0 ? 1 + (rng() * 2 - 1) * jitterAmt * 0.4 : 1;
    const r = Math.max(1, baseR * sizeJitter);
    const cx = stamp.x + (jitterAmt > 0 ? (rng() * 2 - 1) * jitterAmt * baseR * 0.25 : 0);
    const cy = stamp.y + (jitterAmt > 0 ? (rng() * 2 - 1) * jitterAmt * baseR * 0.25 : 0);
    // dryInk's own per-stamp variance — ONE random draw per stamp, not per pixel, which is what gives
    // it a broken, catch-on-the-canvas texture rather than uniform grain.
    const dryMul = brush.kind === "dryInk" ? 0.4 + 0.6 * rng() : 1;

    const minX = Math.max(0, Math.floor(cx - r - 2));
    const maxX = Math.min(w - 1, Math.ceil(cx + r + 2));
    const minY = Math.max(0, Math.floor(cy - r - 2));
    const maxY = Math.min(h - 1, Math.ceil(cy + r + 2));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const dx = px + 0.5 - cx;
        const dy = py + 0.5 - cy;
        let coverage = kernelCoverage(brush.kind, dx, dy, r, stamp.dirX, stamp.dirY, brush.hardness);
        if (coverage <= 0) continue;
        if (brush.kind === "dryInk") coverage *= dryMul;
        if (brush.kind === "texture") coverage *= 0.35 + 0.65 * valueNoise2D(px / 6, py / 6);
        const stampAlpha = clamp01(coverage) * clamp01(brush.flow);
        if (stampAlpha <= 0) continue;
        const i = (py * w + px) * 4;
        const existing = local[i + 3]!;
        if (stampAlpha <= existing) continue; // MAX accumulation: a self-overlap never darkens past flow
        local[i] = color[0];
        local[i + 1] = color[1];
        local[i + 2] = color[2];
        local[i + 3] = stampAlpha;
      }
    }
  }

  const result = cloneSurface(backdrop);
  if (brush.kind === "eraser") {
    // Not a blend mode — a plain alpha subtraction. Colour channels are left alone even at alpha 0,
    // which is fine: they are meaningless once nothing is left to show them.
    const out = floatSamples(result);
    const opacity = clamp01(brush.opacity);
    for (let i = 0; i < out.length; i += 4) {
      const erase = local[i + 3]! * opacity;
      out[i + 3] = clamp01(out[i + 3]! - erase);
    }
    return result;
  }
  compositeSurface(result, strokeLocal, { mode: "normal", opacity: clamp01(brush.opacity) });
  return result;
}

// ── Step 4: smudge — sequential, stateful, never invents a colour ──────────────────────────────────

/** Kernel-weighted average RGBA around `(cx, cy)`, weighted further by each sample's own alpha (a fully
 *  transparent neighbour carries no real colour and must not dilute the average toward black). */
function sampleSoftAverage(
  surface: Surface2D,
  cx: number,
  cy: number,
  r: number,
): { r: number; g: number; b: number; a: number } {
  const { width, height } = surface.descriptor.extent;
  const data = floatSamples(surface);
  const sigma = r * 0.5;
  const minX = Math.max(0, Math.floor(cx - r - 2));
  const maxX = Math.min(width - 1, Math.ceil(cx + r + 2));
  const minY = Math.max(0, Math.floor(cy - r - 2));
  const maxY = Math.min(height - 1, Math.ceil(cy + r + 2));
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let aSum = 0;
  let wSum = 0;
  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const dx = px + 0.5 - cx;
      const dy = py + 0.5 - cy;
      const weight = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
      if (weight <= 0) continue;
      const i = (py * width + px) * 4;
      const a = data[i + 3]!;
      const aw = weight * a;
      rSum += data[i]! * aw;
      gSum += data[i + 1]! * aw;
      bSum += data[i + 2]! * aw;
      aSum += aw;
      wSum += weight;
    }
  }
  if (aSum <= 1e-6) return { r: 0, g: 0, b: 0, a: 0 };
  return { r: rSum / aSum, g: gSum / aSum, b: bSum / aSum, a: clamp01(aSum / wSum) };
}

function renderSmudgeStroke(backdrop: Surface2D, stroke: StrokeParams): Surface2D {
  const { brush, points } = stroke;
  const working = cloneSurface(backdrop);
  const { width, height } = working.descriptor.extent;
  const stamps = buildStamps(points, brush, stroke.mirror);
  if (stamps.length < 2) return working;

  for (let s = 1; s < stamps.length; s++) {
    const prev = stamps[s - 1]!;
    const cur = stamps[s]!;
    const r = Math.max(1, (brush.size / 2) * (0.25 + 0.75 * clamp01(cur.pressure)));
    // Sample from the PREVIOUS position, deposit at the CURRENT one — dragging paint from behind you.
    const sampled = sampleSoftAverage(working, prev.x, prev.y, r);
    if (sampled.a <= 0) continue;

    const sigma = r * 0.5;
    const patch = paintSurface(width, height);
    const patchData = floatSamples(patch);
    const minX = Math.max(0, Math.floor(cur.x - r - 2));
    const maxX = Math.min(width - 1, Math.ceil(cur.x + r + 2));
    const minY = Math.max(0, Math.floor(cur.y - r - 2));
    const maxY = Math.min(height - 1, Math.ceil(cur.y + r + 2));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const dx = px + 0.5 - cur.x;
        const dy = py + 0.5 - cur.y;
        const coverage = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
        if (coverage <= 0) continue;
        const i = (py * width + px) * 4;
        patchData[i] = sampled.r;
        patchData[i + 1] = sampled.g;
        patchData[i + 2] = sampled.b;
        patchData[i + 3] = clamp01(coverage) * sampled.a;
      }
    }
    // Blended in at `flow` strength, stamp by stamp, directly into the working copy — smudge reads its
    // own output as it goes, which is what makes it drag rather than just re-stamp a fixed sample.
    compositeSurface(working, patch, { mode: "normal", opacity: clamp01(brush.flow) });
  }
  return working;
}

/** Composite one stroke onto `backdrop` (does NOT mutate it — returns a new surface), at document
 *  pixel scale. See the module doc for the algorithm. */
export function renderStroke(backdrop: Surface2D, stroke: StrokeParams): Surface2D {
  if (stroke.points.length === 0) return cloneSurface(backdrop);
  if (stroke.brush.kind === "smudge") return renderSmudgeStroke(backdrop, stroke);
  return renderDepositStroke(backdrop, stroke);
}

/**
 * THE GHOST AND THE NUMBER — the pure half of the sketch hover layer.
 *
 * Everything here answers one question: given where the cursor landed on the sketch plane and what the
 * pending gesture has collected so far, what shape is about to be committed and what is its driving
 * dimension? That is the entire content of a CAD editor's live preview, and none of it needs three.js,
 * a camera or the DOM — so it lives out here where it can be checked against closed-form geometry
 * instead of against a screenshot.
 *
 * The projector is structurally `THREE.Vector3`'s `{x, y, z}` and deliberately not typed as one: the
 * caller in `Viewport.tsx` passes its own plane mapping, and this module stays free of the 3D runtime.
 */
import type { Vec2 } from "../kernel/geom";

/**
 * Format a dimension value to <= 2 decimals, trimming trailing zeros — graphics'
 * `formatSketchDimension`, so the live readout and a sketch's written dimensions (in this viewport and
 * in any 2D scene or export of it) can never format one number two ways.
 */
import { formatSketchDimension } from "@commandagi/2d-core/sketch";
export const formatDim = formatSketchDimension;

export type Projector = (uv: Vec2) => { x: number; y: number; z: number };

/**
 * The signed sweep from `a0` to `a1`, taking the SHORT way round — in (-pi, pi].
 *
 * Two angles describe two arcs and the one the user means is the one they are dragging through.
 * Normalising here is what makes a preview follow the cursor across the ±pi seam rather than flip to
 * the long way at the moment the cursor crosses it.
 */
export function shortestSweep(a0: number, a1: number): number {
  let delta = a1 - a0;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta <= -Math.PI) delta += Math.PI * 2;
  return delta;
}

/** Line segments (x,y,z per endpoint, two endpoints per segment) around a full circle. */
export function circlePreview(w: Projector, c: Vec2, r: number, n = 48): number[] {
  return sweepPositions(w, c, r, 0, Math.PI * 2, n);
}

/** The short sweep from `a0` to `a1` about `c`, as line segments. */
export function arcPreview(
  w: Projector,
  c: Vec2,
  r: number,
  a0: number,
  a1: number,
  n = 48,
): number[] {
  return sweepPositions(w, c, r, a0, shortestSweep(a0, a1), n);
}

/**
 * A full ellipse's outline, as line segments — centre, semi-axes and the rotation of the major axis.
 *
 * Takes the drawing form rather than the model's centre/focus form because that is what the pending
 * gesture holds: at preview time there is no segment yet, only three clicks.
 */
export function ellipsePreview(
  w: Projector,
  c: Vec2,
  a: number,
  b: number,
  rotation: number,
  n = 64,
): number[] {
  const ca = Math.cos(rotation);
  const sa = Math.sin(rotation);
  const at = (t: number): Vec2 => {
    const x = Math.cos(t) * a;
    const y = Math.sin(t) * b;
    return [c[0] + x * ca - y * sa, c[1] + x * sa + y * ca];
  };
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = w(at((i / n) * Math.PI * 2));
    const p1 = w(at(((i + 1) / n) * Math.PI * 2));
    out.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
  }
  return out;
}

/**
 * A slot's outline: two flanks parallel to the a→b centreline at distance `r`, closed by a half turn
 * at each end. The caps sweep OUTWARD (away from the other end), which is what makes the outline a
 * closed convex profile rather than a bowtie.
 */
export function slotPreview(w: Projector, a: Vec2, b: Vec2, r: number, n = 24): number[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const off = (p: Vec2, sign: number): Vec2 => [p[0] + nx * r * sign, p[1] + ny * r * sign];
  const out: number[] = [];
  const seg = (p: Vec2, q: Vec2) => {
    const wp = w(p);
    const wq = w(q);
    out.push(wp.x, wp.y, wp.z, wq.x, wq.y, wq.z);
  };
  seg(off(a, 1), off(b, 1));
  seg(off(a, -1), off(b, -1));
  // The normal points at angle `base`; the a→b tangent is `base - pi/2`. Sweeping -pi from `base` at
  // `b` therefore passes through the tangent, i.e. around the far side of b. The cap at `a` starts a
  // half turn away and sweeps the same direction, so it rounds the other end.
  const base = Math.atan2(ny, nx);
  for (const [centre, from] of [[b, base] as const, [a, base + Math.PI] as const]) {
    out.push(...sweepPositions(w, centre, r, from, -Math.PI, n));
  }
  return out;
}

function sweepPositions(
  w: Projector,
  c: Vec2,
  r: number,
  from: number,
  delta: number,
  n: number,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = from + delta * (i / n);
    const t1 = from + delta * ((i + 1) / n);
    const p0 = w([c[0] + Math.cos(t0) * r, c[1] + Math.sin(t0) * r]);
    const p1 = w([c[0] + Math.cos(t1) * r, c[1] + Math.sin(t1) * r]);
    out.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
  }
  return out;
}

/**
 * What the pending gesture has collected. Mirrors the fields the click handlers keep — `chain`'s last
 * point, `pendingStart`, `arcPts`, `slotPts` — so the number reported and the number committed come
 * from one source. A readout that disagrees with the click is worse than no readout: it is a number
 * the user will trust and then have to undo.
 */
export interface PendingGesture {
  tool: string;
  /** Where the cursor is, already snapped, in sketch space. */
  hover: Vec2;
  /** The line/spline chain's last committed point, or a two-point tool's first corner/centre. */
  from?: Vec2 | null;
  /** Arc / three-point-arc clicks so far. */
  arcPts?: readonly Vec2[];
  /** Slot clicks so far (centreline start, centreline end). */
  slotPts?: readonly Vec2[];
  polygonSides?: number;
}

/**
 * The DRIVING DIMENSION of the pending gesture, or null when the gesture has not started.
 *
 * Symbols and numbers only, never words — that is what keeps a control that updates at pointer rate
 * out of the message catalogs entirely, and `R12.5 ⌀25` is what a mechanical engineer reads anyway.
 * The decimal separator is `.` to match every other dimension this editor draws (see `formatDim`).
 */
export function sketchMeasure(g: PendingGesture): string | null {
  const { hover } = g;
  const span = (from: Vec2): string => {
    const dx = hover[0] - from[0];
    const dy = hover[1] - from[1];
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    return `${formatDim(Math.hypot(dx, dy))} ∠ ${formatDim(deg)}°`;
  };
  const radiusFrom = (from: Vec2) => Math.hypot(hover[0] - from[0], hover[1] - from[1]);
  const arcPts = g.arcPts ?? [];
  const slotPts = g.slotPts ?? [];

  switch (g.tool) {
    case "line":
    case "spline":
      return g.from ? span(g.from) : null;
    case "rectangle":
      return g.from
        ? `${formatDim(Math.abs(hover[0] - g.from[0]))} × ${formatDim(Math.abs(hover[1] - g.from[1]))}`
        : null;
    case "circle": {
      if (!g.from) return null;
      const r = radiusFrom(g.from);
      return `R${formatDim(r)} ⌀${formatDim(r * 2)}`;
    }
    case "ellipse": {
      const centre = arcPts[0];
      if (!centre) return null;
      const major = arcPts[1];
      if (!major) return `R${formatDim(radiusFrom(centre))}`;
      const dx = major[0] - centre[0];
      const dy = major[1] - centre[1];
      const a = Math.hypot(dx, dy) || 1;
      const b = Math.abs((-dy / a) * (hover[0] - centre[0]) + (dx / a) * (hover[1] - centre[1]));
      return `${formatDim(a)} × ${formatDim(b)} ∠ ${formatDim((Math.atan2(dy, dx) * 180) / Math.PI)}°`;
    }
    case "polygon":
      return g.from
        ? `R${formatDim(radiusFrom(g.from))} ×${Math.max(3, g.polygonSides ?? 6)}`
        : null;
    case "arc": {
      const centre = arcPts[0];
      if (!centre) return null;
      const start = arcPts[1];
      if (!start) return `R${formatDim(radiusFrom(centre))}`;
      const r = Math.hypot(start[0] - centre[0], start[1] - centre[1]);
      const sweep = shortestSweep(
        Math.atan2(start[1] - centre[1], start[0] - centre[0]),
        Math.atan2(hover[1] - centre[1], hover[0] - centre[0]),
      );
      return `R${formatDim(r)} ∠ ${formatDim(Math.abs((sweep * 180) / Math.PI))}°`;
    }
    case "arc3": {
      const a = arcPts[0];
      const b = arcPts[1];
      if (!a || !b) return null;
      const cc = circumcenter(a, b, hover);
      return cc ? `R${formatDim(Math.hypot(a[0] - cc[0], a[1] - cc[1]))}` : null;
    }
    case "slot": {
      const a = slotPts[0];
      if (!a) return null;
      const b = slotPts[1];
      if (!b) return span(a);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      const r = Math.abs((-dy / len) * (hover[0] - a[0]) + (dx / len) * (hover[1] - a[1]));
      return `R${formatDim(r)} ⌀${formatDim(r * 2)}`;
    }
    default:
      return null;
  }
}

/** The centre of the circle through three points, or null when they are collinear. */
export function circumcenter(a: Vec2, b: Vec2, c: Vec2): Vec2 | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return [ux, uy];
}

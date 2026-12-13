/**
 * THE OPERATIONS A PAINTING CHAINS ON A PIXEL LAYER BESIDE ITS STROKES — the Paint Bucket, the Gradient and the Move
 * tool — and the one that bounds an adjustment layer by a selection.
 *
 * Each is a node chained on its layer like a `paint.stroke` (`<bucket>`, `<gradientFill>`, `<move>` in the code) and a
 * semantic operator here, so it re-renders from its parameters forever: a fill is its seed point and colour, never
 * the pixels it filled. Each takes an optional `selection` (`./select.ts`) and changes only what it selects.
 *
 *   <bucket x={420} y={300} tolerance={32} contiguous color={[0.2, 0.4, 0.9, 1]} />
 *   <gradientFill shape="linear" from={[0, 0]} to={[0, 1080]} stops={[{ at: 0, color: [0, 0, 0, 1] }, { at: 1, color: [1, 1, 1, 1] }]} />
 *   <move dx={40} dy={-12} selection={[{ rect: [100, 100, 200, 160] }]} />
 *
 * Coordinates are document pixels. The tool's Opacity is the colours' own alpha: no second number says it.
 */

import { createSurface, type Surface2D } from "@commandagi/2d-core/image";
import type { OperatorImplementation, OperatorRegistry, OperatorRunContext } from "@commandagi/2d-core/operators";
import { floodMask, selectionCoverage, selectionSupport, withinSelection, asSelection, DEFAULT_TOLERANCE, type Selection } from "./select";

export const PAINT_BUCKET_OPERATOR = "paint.bucket";
export const PAINT_GRADIENT_OPERATOR = "paint.gradientFill";
export const PAINT_MOVE_OPERATOR = "paint.move";
export const PAINT_ERASE_OPERATOR = "paint.erase";
export const PAINT_FREE_TRANSFORM_OPERATOR = "paint.freeTransform";
/** An adjustment layer's selection: its content's alpha times the coverage, so it changes only what is selected. */
export const PAINT_SELECT_OPERATOR = "paint.select";

type Rgba = [number, number, number, number];

export interface BucketParams {
  x: number;
  y: number;
  tolerance?: number;
  contiguous?: boolean;
  color: Rgba;
  selection?: Selection;
}

export interface GradientStop {
  at: number;
  color: Rgba;
}

export interface GradientFillParams {
  shape?: "linear" | "radial";
  from: [number, number];
  to: [number, number];
  stops: GradientStop[];
  selection?: Selection;
}

export interface MoveParams {
  dx: number;
  dy: number;
  selection?: Selection;
}

export interface EraseParams {
  /** The region cleared; absent, the whole layer. */
  selection?: Selection;
}

export interface FreeTransformParams {
  /** The pivot, in document pixels: what stays put as the pixels are scaled and turned. */
  cx: number;
  cy: number;
  /** Pixels moved after the turn (document pixels). */
  dx?: number;
  dy?: number;
  scaleX?: number;
  scaleY?: number;
  /** Degrees, clockwise (CSS's, and the Transform frame's). */
  angle?: number;
}

const windowOf = (s: Surface2D, ctx: OperatorRunContext) => ({ ...s.descriptor.extent, origin: ctx.origin, scale: ctx.scale });

/** Each pixel of `input` under `paint(i, j, out)` (straight RGBA) at `cover(k)` of its alpha, composited normally. */
function paintOver(input: Surface2D, cover: (k: number) => number, paint: (i: number, j: number, out: number[]) => void): Surface2D {
  const out = createSurface(input.descriptor);
  const a = input.data as Float32Array, o = out.data as Float32Array;
  o.set(a);
  const { width, height } = input.descriptor.extent;
  const c = [0, 0, 0, 0];
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const k = j * width + i, cv = cover(k);
      if (cv <= 0) continue;
      paint(i, j, c);
      const sa = c[3]! * cv;
      if (sa <= 0) continue;
      const p = k * 4, da = a[p + 3]!, oa = sa + da * (1 - sa);
      o[p + 3] = oa;
      if (oa > 1e-7) for (let ch = 0; ch < 3; ch++) o[p + ch] = (c[ch]! * sa + a[p + ch]! * da * (1 - sa)) / oa;
    }
  return out;
}

function sampleStops(stops: readonly GradientStop[], t: number, out: number[]) {
  const s = [...stops].sort((x, y) => x.at - y.at);
  if (!s.length) return void out.fill(0);
  let lo = s[0]!, hi = s[s.length - 1]!;
  if (t <= lo.at) hi = lo;
  else if (t >= hi.at) lo = hi;
  else
    for (let k = 0; k + 1 < s.length; k++)
      if (t >= s[k]!.at && t <= s[k + 1]!.at) {
        lo = s[k]!;
        hi = s[k + 1]!;
        break;
      }
  const u = hi.at > lo.at ? (t - lo.at) / (hi.at - lo.at) : 0;
  for (let ch = 0; ch < 4; ch++) out[ch] = lo.color[ch]! + (hi.color[ch]! - lo.color[ch]!) * u;
}

/** The Paint Bucket: the seed's like pixels (and the selection's) filled with `color`. */
export function renderBucket(input: Surface2D, p: BucketParams, ctx: OperatorRunContext): Surface2D {
  const win = windowOf(input, ctx);
  const sx = Math.floor((p.x - ctx.origin.x) * ctx.scale), sy = Math.floor((p.y - ctx.origin.y) * ctx.scale);
  const flood = floodMask(input, sx, sy, p.tolerance ?? DEFAULT_TOLERANCE, p.contiguous !== false);
  const sel = asSelection(p.selection);
  const cov = sel ? selectionCoverage(sel, win, input) : null;
  const color = p.color ?? [0, 0, 0, 1];
  return paintOver(input, (k) => flood[k]! * (cov ? cov[k]! : 1), (_i, _j, out) => {
    out[0] = color[0]; out[1] = color[1]; out[2] = color[2]; out[3] = color[3];
  });
}

/** The Gradient: from `from` to `to` (radial: centred on `from`, `to` on its edge), over the layer or its selection. */
export function renderGradientFill(input: Surface2D, p: GradientFillParams, ctx: OperatorRunContext): Surface2D {
  const sel = asSelection(p.selection);
  const cov = sel ? selectionCoverage(sel, windowOf(input, ctx), input) : null;
  const [fx, fy] = p.from ?? [0, 0], [tx, ty] = p.to ?? [1, 1];
  const vx = tx - fx, vy = ty - fy, len2 = vx * vx + vy * vy || 1, radius = Math.sqrt(len2) || 1;
  const stops = p.stops ?? [];
  return paintOver(input, (k) => (cov ? cov[k]! : 1), (i, j, out) => {
    const x = ctx.origin.x + (i + 0.5) / ctx.scale, y = ctx.origin.y + (j + 0.5) / ctx.scale;
    const t = p.shape === "radial" ? Math.hypot(x - fx, y - fy) / radius : ((x - fx) * vx + (y - fy) * vy) / len2;
    sampleStops(stops, Math.min(1, Math.max(0, t)), out);
  });
}

/**
 * The Move tool: the layer's pixels (or the selected ones, lifted out of the layer) moved by (dx, dy). What moves past
 * the canvas edge is cut, as the layer has no pixels there; consecutive moves are one `<move>`, so dragging back
 * brings it all back.
 */
export function renderMove(input: Surface2D, p: MoveParams, ctx: OperatorRunContext): Surface2D {
  const { width, height } = input.descriptor.extent;
  const a = input.data as Float32Array;
  const sel = asSelection(p.selection);
  const cov = sel ? selectionCoverage(sel, windowOf(input, ctx), input) : null;
  const ox = Math.round((p.dx ?? 0) * ctx.scale), oy = Math.round((p.dy ?? 0) * ctx.scale);
  const out = createSurface(input.descriptor);
  const o = out.data as Float32Array;
  // What stays: the layer, less what the selection lifts.
  if (cov) {
    o.set(a);
    for (let k = 0; k < cov.length; k++) o[k * 4 + 3] = a[k * 4 + 3]! * (1 - cov[k]!);
  }
  for (let j = 0; j < height; j++) {
    const sj = j - oy;
    if (sj < 0 || sj >= height) continue;
    for (let i = 0; i < width; i++) {
      const si = i - ox;
      if (si < 0 || si >= width) continue;
      const s = sj * width + si, sp = s * 4, dp = (j * width + i) * 4;
      const sa = a[sp + 3]! * (cov ? cov[s]! : 1);
      if (sa <= 0) continue;
      const da = o[dp + 3]!, oa = sa + da * (1 - sa);
      for (let ch = 0; ch < 3; ch++) o[dp + ch] = (a[sp + ch]! * sa + o[dp + ch]! * da * (1 - sa)) / oa;
      o[dp + 3] = oa;
    }
  }
  return out;
}

/**
 * Delete: the layer's alpha cleared where `selection` is (the whole layer without one). Colour is left as it is, so
 * what two half-covered neighbours share at the edge is the same colour less alpha, not black.
 */
export function renderErase(input: Surface2D, p: EraseParams, ctx: OperatorRunContext): Surface2D {
  const sel = asSelection(p.selection);
  const out = createSurface(input.descriptor);
  const o = out.data as Float32Array;
  o.set(input.data as Float32Array);
  if (!sel) {
    for (let k = 0; k < o.length; k += 4) o[k + 3] = 0;
    return out;
  }
  const cov = selectionCoverage(sel, windowOf(input, ctx), input);
  for (let k = 0; k < cov.length; k++) o[k * 4 + 3] = o[k * 4 + 3]! * (1 - cov[k]!);
  return out;
}

/**
 * Free Transform: the layer's pixels scaled by `scaleX`/`scaleY` and turned by `angle` about (`cx`, `cy`), then moved
 * by (`dx`, `dy`); each output pixel reads the source bilinearly, and what the turn leaves empty is transparent.
 */
export function renderFreeTransform(input: Surface2D, p: FreeTransformParams, ctx: OperatorRunContext): Surface2D {
  const out = createSurface(input.descriptor);
  const { width, height } = input.descriptor.extent;
  const a = input.data as Float32Array, o = out.data as Float32Array;
  const sx = Math.abs(p.scaleX ?? 1) < 1e-4 ? 1e-4 : (p.scaleX ?? 1);
  const sy = Math.abs(p.scaleY ?? 1) < 1e-4 ? 1e-4 : (p.scaleY ?? 1);
  const theta = ((p.angle ?? 0) * Math.PI) / 180;
  const cos = Math.cos(-theta), sin = Math.sin(-theta);
  const scale = ctx.scale;
  const originX = ctx.origin.x, originY = ctx.origin.y;
  const cx = p.cx, cy = p.cy;
  const dx = p.dx ?? 0, dy = p.dy ?? 0;
  const sample = (fx: number, fy: number, out4: number[]) => {
    if (fx < -0.5 || fy < -0.5 || fx > width - 0.5 || fy > height - 0.5) return out4.fill(0);
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
    const ax = Math.min(1, Math.max(0, fx - x0)), ay = Math.min(1, Math.max(0, fy - y0));
    const at = (x: number, y: number) => (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4;
    const p00 = at(x0, y0), p10 = at(x1, y0), p01 = at(x0, y1), p11 = at(x1, y1);
    for (let ch = 0; ch < 4; ch++) {
      const top = a[p00 + ch]! * (1 - ax) + a[p10 + ch]! * ax;
      const bottom = a[p01 + ch]! * (1 - ax) + a[p11 + ch]! * ax;
      out4[ch] = top * (1 - ay) + bottom * ay;
    }
  };
  const c = [0, 0, 0, 0];
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      // The output pixel in document pixels, taken back through the turn, the scale and the move to its source.
      const qx = originX + (i + 0.5) / scale - cx - dx;
      const qy = originY + (j + 0.5) / scale - cy - dy;
      const rx = (qx * cos - qy * sin) / sx;
      const ry = (qx * sin + qy * cos) / sy;
      sample((cx + rx - originX) * scale - 0.5, (cy + ry - originY) * scale - 0.5, c);
      const at = (j * width + i) * 4;
      o[at] = c[0]!;
      o[at + 1] = c[1]!;
      o[at + 2] = c[2]!;
      o[at + 3] = c[3]!;
    }
  }
  return out;
}

/** An adjustment's content kept only where its selection is: its alpha times the coverage. */
export function renderSelect(input: Surface2D, sel: Selection, ctx: OperatorRunContext): Surface2D {
  const cov = selectionCoverage(sel, windowOf(input, ctx), input);
  const out = createSurface(input.descriptor);
  const o = out.data as Float32Array;
  o.set(input.data as Float32Array);
  for (let k = 0; k < cov.length; k++) o[k * 4 + 3] = o[k * 4 + 3]! * cov[k]!;
  return out;
}

/** A stroke's pixels bounded by its selection (the brush, the eraser and the smudge alike). */
export function strokeWithin(input: Surface2D, painted: Surface2D, sel: Selection, ctx: OperatorRunContext): Surface2D {
  return withinSelection(input, painted, selectionCoverage(sel, windowOf(input, ctx), input));
}

const supportOf = (sel: unknown, own: number): number | "global" => {
  const s = selectionSupport(asSelection(sel));
  return s === "global" ? "global" : Math.max(own, s);
};

function impl(operator: string, run: OperatorImplementation["run"], support: OperatorImplementation["support"]): OperatorImplementation {
  return {
    id: `${operator.replace(".", "/")}-cpu`,
    operator,
    version: "1",
    backend: "cpu-exact",
    sampleFormats: ["rgba32f"],
    colorSpaces: ["srgb"],
    expectedError: { metric: "max-abs-channel", value: 0 },
    deterministic: true,
    dataLocality: "local",
    support,
    // Each may change any pixel its input or its seed reaches; the cheap answer would be a guess.
    bounds: () => "global",
    run,
  };
}

/** Define and register the bucket, gradient, move, erase, free-transform and select operators on a registry. */
export function registerChainOperators(registry: OperatorRegistry): OperatorRegistry {
  registry.defineOperator({ id: PAINT_BUCKET_OPERATOR, summary: "Fill the pixels like a seed pixel with a colour.", params: { x: "number", y: "number", tolerance: "number", contiguous: "boolean", color: "object", selection: "object" }, intrinsicallyDeterministic: true });
  registry.defineOperator({ id: PAINT_GRADIENT_OPERATOR, summary: "Paint a linear or radial gradient over a layer.", params: { shape: "string", from: "object", to: "object", stops: "object", selection: "object" }, intrinsicallyDeterministic: true });
  registry.defineOperator({ id: PAINT_MOVE_OPERATOR, summary: "Move a layer's pixels, or its selected pixels.", params: { dx: "number", dy: "number", selection: "object" }, intrinsicallyDeterministic: true });
  registry.defineOperator({ id: PAINT_ERASE_OPERATOR, summary: "Clear a layer's pixels, or its selected pixels.", params: { selection: "object" }, intrinsicallyDeterministic: true });
  registry.defineOperator({ id: PAINT_FREE_TRANSFORM_OPERATOR, summary: "Scale, turn and move a layer's pixels about a pivot.", params: { cx: "number", cy: "number", dx: "number", dy: "number", scaleX: "number", scaleY: "number", angle: "number" }, intrinsicallyDeterministic: true });
  registry.defineOperator({ id: PAINT_SELECT_OPERATOR, summary: "Keep a layer's content only where a selection is.", params: { selection: "object" }, intrinsicallyDeterministic: true });
  // A flood fill reads the whole layer: no tile of it can be filled alone.
  registry.register(impl(PAINT_BUCKET_OPERATOR, (input, p, ctx) => renderBucket(input, p as unknown as BucketParams, ctx), () => "global"));
  registry.register(impl(PAINT_GRADIENT_OPERATOR, (input, p, ctx) => renderGradientFill(input, p as unknown as GradientFillParams, ctx), (p) => supportOf(p.selection, 0)));
  registry.register(
    impl(PAINT_MOVE_OPERATOR, (input, p, ctx) => renderMove(input, p as unknown as MoveParams, ctx), (p) => supportOf(p.selection, Math.ceil(Math.max(Math.abs(Number(p.dx) || 0), Math.abs(Number(p.dy) || 0))))),
  );
  registry.register(impl(PAINT_ERASE_OPERATOR, (input, p, ctx) => renderErase(input, p as unknown as EraseParams, ctx), (p) => supportOf(p.selection, 0)));
  registry.register(impl(PAINT_FREE_TRANSFORM_OPERATOR, (input, p, ctx) => renderFreeTransform(input, p as unknown as FreeTransformParams, ctx), () => "global"));
  registry.register(impl(PAINT_SELECT_OPERATOR, (input, p, ctx) => renderSelect(input, asSelection(p.selection) ?? [{ all: true }], ctx), (p) => supportOf(p.selection, 0)));
  return registry;
}

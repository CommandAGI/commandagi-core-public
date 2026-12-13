/**
 * LAYER STYLES (Photoshop's fx) — drop shadow, inner shadow, outer glow, inner glow, bevel and emboss, satin, stroke,
 * colour overlay, gradient overlay and pattern overlay, drawn from a layer's own pixels at render time. A style is data on the layer (`fx`, declared in the code as
 * `<fx><dropShadow … /></fx>` inside the layer's element); the layer's pixels never change.
 *
 * Every style reads the layer's coverage (alpha), so it is an operator over the layer's rendered content
 * (`paint.fx`) with a neighbourhood: a shadow reads up to its distance plus its blur away, a stroke up to its size.
 * `fxSupport` declares that reach, so a tiled render inflates each tile by it and crops back (no seam at a tile edge).
 *
 * The parts are stacked as Photoshop stacks them, inside the layer: drop shadow, outer glow and an outside stroke
 * under the content; the overlays, satin, inner glow, the bevel and the inner shadow on the content; an inside or
 * centred stroke over it. Pattern and gradient overlays read document coordinates, so the pieces of a tiled render
 * agree. Each part
 * is laid "over" the one under it, with its own blend mode when it has one (its own part, not the layers below: the
 * layer's own blend mode composites the whole into the stack). A gradient overlay runs across the canvas (its ends are
 * the canvas's), so it is the same on every tile; `align: "layer"` runs it across the layer's box instead.
 *
 * Sizes and distances are in document pixels; a preview at scale k draws them k times as large in device pixels.
 */

import type { Surface2D } from "@commandagi/2d-core/image";
import type { OperatorImplementation, OperatorRegistry } from "@commandagi/2d-core/operators";
import { cloneSurface } from "@commandagi/2d-core/image";
import { type BlendMode, blendRgb } from "@commandagi/2d-core/color";
import { floatSamples } from "../photo/surface";
import { blurChannel as blur } from "../photo/local";

type Rgb = [number, number, number];

/** What every style carries: the eye, and the blend mode it lays its own part over what is under it inside the layer. */
interface StyleCommon {
  visible?: boolean;
  blend?: BlendMode;
}

export type LayerStyle =
  | (StyleCommon & { type: "dropShadow"; color: Rgb; opacity: number; angle: number; distance: number; spread: number; size: number })
  | (StyleCommon & { type: "innerShadow"; color: Rgb; opacity: number; angle: number; distance: number; choke: number; size: number })
  | (StyleCommon & { type: "outerGlow"; color: Rgb; opacity: number; spread: number; size: number })
  | (StyleCommon & { type: "innerGlow"; color: Rgb; opacity: number; choke: number; size: number; source?: "edge" | "center" })
  | (StyleCommon & {
      type: "bevelEmboss";
      opacity: number;
      kind: "outer" | "inner" | "emboss";
      depth: number;
      direction: "up" | "down";
      size: number;
      soften: number;
      angle: number;
      altitude: number;
      highlight: Rgb;
      shadow: Rgb;
      /** How the lit side and the shaded side blend with what is under them ("screen" and "multiply" when absent). */
      highlightBlend?: BlendMode;
      shadowBlend?: BlendMode;
    })
  | (StyleCommon & { type: "satin"; color: Rgb; opacity: number; angle: number; distance: number; size: number; invert?: boolean })
  | (StyleCommon & { type: "stroke"; color: Rgb; opacity: number; size: number; position: "outside" | "inside" | "center" })
  | (StyleCommon & { type: "colorOverlay"; color: Rgb; opacity: number })
  | (StyleCommon & { type: "gradientOverlay"; from: Rgb; to: Rgb; opacity: number; angle: number; align?: "canvas" | "layer" })
  | (StyleCommon & { type: "patternOverlay"; pattern: "checks" | "stripes" | "dots" | "grid"; color: Rgb; opacity: number; angle: number; size: number });

export type LayerStyleType = LayerStyle["type"];

/**
 * The order the styles are listed in (Photoshop's Layer Style list, bottom of the stack first). A style of a kind
 * added later is appended rather than moved, so two of a kind keep the order they were added in.
 */
export const STYLE_TYPES = [
  "dropShadow",
  "innerShadow",
  "outerGlow",
  "innerGlow",
  "bevelEmboss",
  "satin",
  "stroke",
  "colorOverlay",
  "gradientOverlay",
  "patternOverlay",
] as const satisfies readonly LayerStyleType[];

/** A new style, as Photoshop starts it. */
export function defaultStyle(type: LayerStyleType): LayerStyle {
  switch (type) {
    case "dropShadow":
      return { type, color: [0, 0, 0], opacity: 0.75, angle: 120, distance: 8, spread: 0, size: 10 };
    case "innerShadow":
      return { type, color: [0, 0, 0], opacity: 0.75, angle: 120, distance: 5, choke: 0, size: 5 };
    case "outerGlow":
      return { type, color: [1, 1, 0.75], opacity: 0.75, spread: 0, size: 12 };
    case "innerGlow":
      return { type, color: [1, 1, 0.75], opacity: 0.75, choke: 0, size: 12, source: "edge" };
    case "bevelEmboss":
      return { type, kind: "inner", depth: 1, direction: "up", size: 5, soften: 0, angle: 120, altitude: 30, highlight: [1, 1, 1], shadow: [0, 0, 0], opacity: 0.75 };
    case "satin":
      return { type, color: [0, 0, 0], opacity: 0.5, angle: 19, distance: 11, size: 14, blend: "multiply" };
    case "stroke":
      return { type, color: [0, 0, 0], opacity: 1, size: 3, position: "outside" };
    case "colorOverlay":
      return { type, color: [1, 0, 0], opacity: 1 };
    case "gradientOverlay":
      return { type, from: [0, 0, 0], to: [1, 1, 1], opacity: 1, angle: 90 };
    case "patternOverlay":
      return { type, pattern: "checks", color: [0, 0, 0], opacity: 1, angle: 0, size: 8 };
  }
}

/** The styles of a layer that draw something. */
export function liveStyles(fx: unknown): LayerStyle[] {
  return Array.isArray(fx) ? (fx as LayerStyle[]).filter((s) => s && typeof s === "object" && s.visible !== false && (STYLE_TYPES as readonly string[]).includes(s.type)) : [];
}

const sigmaOf = (size: number) => Math.max(0, size) / 2;

/** How far outside a pixel the styles read, in document pixels. */
export function fxSupport(fx: unknown): number {
  let reach = 0;
  for (const s of liveStyles(fx)) {
    if (s.type === "dropShadow" || s.type === "innerShadow") reach = Math.max(reach, Math.abs(s.distance) + 3 * sigmaOf(s.size) + 1);
    else if (s.type === "outerGlow") reach = Math.max(reach, 3 * sigmaOf(s.size) + 1);
    else if (s.type === "innerGlow") reach = Math.max(reach, 3 * sigmaOf(s.size) + 1);
    else if (s.type === "satin") reach = Math.max(reach, Math.abs(s.distance) + 3 * sigmaOf(s.size) + 1);
    else if (s.type === "bevelEmboss") reach = Math.max(reach, (s.kind === "inner" ? 0 : Math.max(1, s.size)) + 3 * sigmaOf(s.soften) + 1);
    else if (s.type === "stroke") reach = Math.max(reach, s.size + 2);
  }
  return Math.ceil(reach);
}

// ── Single-channel helpers ──────────────────────────────────────────────────────────────────────────────────────

/** `a` moved by (dx, dy) pixels (bilinear), with `fill` where nothing comes in. */
function shift(a: Float32Array, w: number, h: number, dx: number, dy: number, fill: number): Float32Array {
  if (!dx && !dy) return a;
  const out = new Float32Array(a.length);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? fill : a[y * w + x]!);
  const fx = Math.floor(dx), fy = Math.floor(dy), tx = dx - fx, ty = dy - fy;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = x - fx, sy = y - fy;
      out[y * w + x] = at(sx, sy) * (1 - tx) * (1 - ty) + at(sx - 1, sy) * tx * (1 - ty) + at(sx, sy - 1) * (1 - tx) * ty + at(sx - 1, sy - 1) * tx * ty;
    }
  return out;
}

/** Exact Euclidean distance (pixels) from each pixel to the nearest pixel where `inside` holds (Felzenszwalb). */
function distanceTo(inside: (i: number) => boolean, w: number, h: number): Float32Array {
  const INF = 1e12;
  const d = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = inside(i) ? 0 : INF;
  const f = new Float64Array(Math.max(w, h)), out = new Float64Array(Math.max(w, h));
  const v = new Int32Array(Math.max(w, h)), z = new Float64Array(Math.max(w, h) + 1);
  const pass = (n: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
      while (s <= z[k]!) {
        k--;
        s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1]! < q) k++;
      out[q] = (q - v[k]!) * (q - v[k]!) + f[v[k]!]!;
    }
  };
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = d[y * w + x]!;
    pass(h);
    for (let y = 0; y < h; y++) d[y * w + x] = out[y]!;
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = d[y * w + x]!;
    pass(w);
    for (let x = 0; x < w; x++) d[y * w + x] = out[x]!;
  }
  const r = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) r[i] = Math.sqrt(d[i]!);
  return r;
}

// ── The operator ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where the window sits: `origin` in document pixels, `scale` device pixels per document pixel, the document's size,
 * and the layer's own box (in document pixels) for a gradient aligned to the layer.
 */
export interface FxPlacement {
  origin: { x: number; y: number };
  scale: number;
  extent: { width: number; height: number };
  layer?: { x: number; y: number; width: number; height: number };
}

/** Whether the pattern `s` inks the document point (x, y); its tile grid turns about the canvas centre, so every
 * piece of a tiled render measures the same grid. */
function patternAt(s: Extract<LayerStyle, { type: "patternOverlay" }>, x: number, y: number, cx: number, cy: number): number {
  const tile = Math.max(1, s.size);
  const rad = (s.angle * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const dx = x - cx, dy = y - cy;
  const gu = (dx * cos + dy * sin) / tile, gv = (-dx * sin + dy * cos) / tile;
  const tx = gu - Math.floor(gu), ty = gv - Math.floor(gv);
  switch (s.pattern) {
    case "checks":
      return (((Math.floor(gu) + Math.floor(gv)) % 2) + 2) % 2 === 0 ? 1 : 0;
    case "stripes":
      return ty < 0.5 ? 1 : 0;
    case "dots":
      return (tx - 0.5) ** 2 + (ty - 0.5) ** 2 <= 0.35 * 0.35 ? 1 : 0;
    case "grid":
      return tx < 0.08 || ty < 0.08 ? 1 : 0;
  }
}

/** `content` with its styles drawn, in a new surface (straight alpha, as every paint surface). */
export function applyStyles(content: Surface2D, fx: unknown, where: FxPlacement): Surface2D {
  const styles = liveStyles(fx);
  if (!styles.length) return content;
  const out = cloneSurface(content);
  const { width: w, height: h } = content.descriptor.extent;
  const src = floatSamples(content);
  const k = where.scale;
  const A = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) A[i] = Math.max(0, Math.min(1, src[i * 4 + 3]!));

  // Premultiplied accumulators: under the content, then the content, then over it.
  const under = new Float32Array(w * h * 4);
  /**
   * A style's part laid over the accumulator `dst` (premultiplied) with coverage `cov` and its own blend mode. The
   * backdrop is what is already there (the content, or the part under this one): a style's blend stays inside the
   * layer, it is not multiplied with the layers below.
   */
  const lay = (dst: Float32Array, color: readonly number[], cov: (i: number) => number, blend?: BlendMode) => {
    for (let i = 0; i < w * h; i++) {
      const a = cov(i);
      if (a <= 0) continue;
      const o = i * 4, ab = dst[o + 3]!, keep = 1 - a;
      let cs0 = color[0]!, cs1 = color[1]!, cs2 = color[2]!;
      if (blend && blend !== "normal" && ab > 0) {
        const c = blendRgb(blend, [dst[o]! / ab, dst[o + 1]! / ab, dst[o + 2]! / ab], [cs0, cs1, cs2]);
        cs0 = c[0]; cs1 = c[1]; cs2 = c[2];
      }
      dst[o] = keep * dst[o]! + a * (ab * cs0 + (1 - ab) * color[0]!);
      dst[o + 1] = keep * dst[o + 1]! + a * (ab * cs1 + (1 - ab) * color[1]!);
      dst[o + 2] = keep * dst[o + 2]! + a * (ab * cs2 + (1 - ab) * color[2]!);
      dst[o + 3] = a + ab * keep;
    }
  };
  const by = (t: LayerStyleType) => styles.filter((s) => s.type === t) as never[];
  const spreadOf = (m: Float32Array, spread: number) => {
    if (spread <= 0) return m;
    const s = Math.min(0.99, spread);
    return m.map((v) => Math.min(1, v / (1 - s)));
  };
  let distOut: Float32Array | null = null, distIn: Float32Array | null = null;
  const outside = () => (distOut ??= distanceTo((i) => A[i]! >= 0.5, w, h));
  const insideD = () => (distIn ??= distanceTo((i) => A[i]! < 0.5, w, h));

  for (const s of by("dropShadow") as Extract<LayerStyle, { type: "dropShadow" }>[]) {
    const rad = (s.angle * Math.PI) / 180;
    const m = spreadOf(blur(shift(A, w, h, -Math.cos(rad) * s.distance * k, Math.sin(rad) * s.distance * k, 0), w, h, sigmaOf(s.size) * k), s.spread);
    lay(under, s.color, (i) => m[i]! * s.opacity, s.blend);
  }
  for (const s of by("outerGlow") as Extract<LayerStyle, { type: "outerGlow" }>[]) {
    const m = spreadOf(blur(A, w, h, sigmaOf(s.size) * k), s.spread);
    lay(under, s.color, (i) => m[i]! * s.opacity, s.blend);
  }
  for (const s of by("stroke") as Extract<LayerStyle, { type: "stroke" }>[]) {
    if (s.position === "inside") continue;
    const reach = (s.position === "center" ? s.size / 2 : s.size) * k;
    const d = outside();
    lay(under, s.color, (i) => Math.max(0, Math.min(1, reach + 0.5 - d[i]!)) * s.opacity, s.blend);
  }

  // The content, with its overlays and inner shadow, over what is under it.
  const top = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = A[i]!;
    top[i * 4] = src[i * 4]! * a;
    top[i * 4 + 1] = src[i * 4 + 1]! * a;
    top[i * 4 + 2] = src[i * 4 + 2]! * a;
    top[i * 4 + 3] = a;
  }
  /** `color` blended into the content's own colour by `amount`, keeping the content's alpha (an overlay, an inner shadow). */
  const tint = (color: (i: number) => readonly number[], weight: number | ((i: number) => number), blend?: BlendMode) => {
    for (let i = 0; i < w * h; i++) {
      const a = A[i]!;
      const amount = typeof weight === "function" ? weight(i) : weight;
      if (a <= 0 || amount <= 0) continue;
      const o = i * 4, c = color(i);
      let cs0 = c[0]!, cs1 = c[1]!, cs2 = c[2]!;
      if (blend && blend !== "normal") {
        const b = blendRgb(blend, [top[o]! / a, top[o + 1]! / a, top[o + 2]! / a], [cs0, cs1, cs2]);
        cs0 = b[0]; cs1 = b[1]; cs2 = b[2];
      }
      top[o] = top[o]! * (1 - amount) + cs0 * a * amount;
      top[o + 1] = top[o + 1]! * (1 - amount) + cs1 * a * amount;
      top[o + 2] = top[o + 2]! * (1 - amount) + cs2 * a * amount;
    }
  };
  for (const s of by("colorOverlay") as Extract<LayerStyle, { type: "colorOverlay" }>[]) tint(() => s.color, s.opacity, s.blend);
  for (const s of by("gradientOverlay") as Extract<LayerStyle, { type: "gradientOverlay" }>[]) {
    const rad = (s.angle * Math.PI) / 180, ux = Math.cos(rad), uy = -Math.sin(rad);
    // Across the layer's own box when it says so (a gradient that follows the content), else across the canvas.
    const B = s.align === "layer" && where.layer ? where.layer : { x: 0, y: 0, ...where.extent };
    const cx = B.x + B.width / 2, cy = B.y + B.height / 2;
    const half = (Math.abs(ux) * B.width + Math.abs(uy) * B.height) / 2 || 1;
    tint(
      (i) => {
        const x = where.origin.x + ((i % w) + 0.5) / k - cx, y = where.origin.y + (Math.floor(i / w) + 0.5) / k - cy;
        const t = Math.max(0, Math.min(1, ((x * ux + y * uy) / half + 1) / 2));
        return [s.from[0] + (s.to[0] - s.from[0]) * t, s.from[1] + (s.to[1] - s.from[1]) * t, s.from[2] + (s.to[2] - s.from[2]) * t];
      },
      s.opacity,
      s.blend,
    );
  }
  for (const s of by("patternOverlay") as Extract<LayerStyle, { type: "patternOverlay" }>[]) {
    const cx = where.extent.width / 2, cy = where.extent.height / 2;
    tint(() => s.color, (i) => patternAt(s, where.origin.x + ((i % w) + 0.5) / k, where.origin.y + (Math.floor(i / w) + 0.5) / k, cx, cy) * s.opacity, s.blend);
  }
  for (const s of by("satin") as Extract<LayerStyle, { type: "satin" }>[]) {
    // `invert` shades the other side of the shape: the offset turns half a turn.
    const rad = ((s.angle + (s.invert ? 180 : 0)) * Math.PI) / 180;
    const inv = A.map((v) => 1 - v);
    const m = blur(shift(inv, w, h, -Math.cos(rad) * s.distance * k, Math.sin(rad) * s.distance * k, 1), w, h, sigmaOf(s.size) * k);
    // Only where the blurred inverse is past half: a soft band inside the edge the offset moved away from.
    tint(() => s.color, (i) => Math.max(0, Math.min(1, (m[i]! - 0.5) * 2)) * s.opacity, s.blend);
  }
  for (const s of by("innerGlow") as Extract<LayerStyle, { type: "innerGlow" }>[]) {
    const inv = A.map((v) => 1 - v);
    const m = spreadOf(blur(s.source === "center" ? A : inv, w, h, sigmaOf(s.size) * k), s.choke);
    tint(() => s.color, (i) => (s.source === "center" ? 1 - m[i]! : m[i]!) * s.opacity, s.blend);
  }
  for (const s of by("bevelEmboss") as Extract<LayerStyle, { type: "bevelEmboss" }>[]) {
    const rad = (s.angle * Math.PI) / 180, alt = (s.altitude * Math.PI) / 180;
    const depth = Math.max(0.01, s.depth), size = Math.max(0.01, s.size);
    const dIn = insideD(), dOut = outside();
    // A height field over the layer's edge: inside the shape for an inner bevel, outside for an outer one, and
    // signed across the edge for an emboss. Flat ground reads as 0 light, so only the slope draws.
    const height = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const inShape = A[i]! >= 0.5;
      const hIn = Math.min(1, dIn[i]! / size), hOut = Math.min(1, dOut[i]! / size);
      height[i] = s.kind === "inner" ? (inShape ? hIn : 0) : s.kind === "outer" ? (inShape ? 1 : 1 - hOut) : (inShape ? 0.5 + 0.5 * hIn : 0.5 - 0.5 * hOut);
    }
    const hgt = s.soften > 0 ? blur(height, w, h, sigmaOf(s.soften) * k) : height;
    const lx = Math.cos(rad) * Math.cos(alt), ly = -Math.sin(rad) * Math.cos(alt), lz = Math.sin(alt);
    const sign = s.direction === "down" ? -1 : 1;
    // The slope of the height field, in height units per bevel width: a full rise across `size` px is a 45° wall at
    // depth 1, which is what makes the edge read as an edge rather than a faint tint.
    const slope = depth * size;
    const light = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const gx = (hgt[y * w + Math.min(w - 1, x + 1)]! - hgt[y * w + Math.max(0, x - 1)]!) * 0.5 * slope;
        const gy = (hgt[Math.min(h - 1, y + 1) * w + x]! - hgt[Math.max(0, y - 1) * w + x]!) * 0.5 * slope;
        // N·L - Lz: the slope's own tilt against the light, zero where the ground is flat.
        light[i] = sign * ((-gx * lx - gy * ly + lz) / Math.hypot(gx, gy, 1) - lz);
      }
    // The light on the edge falls on the layer's content (above it) and on its surroundings (under it): an inner
    // bevel lights only the content, an outer one only what lies around it.
    const over = (i: number) => (A[i]! >= 0.5 && s.kind !== "outer" ? 1 : 0), around = (i: number) => (A[i]! < 0.5 && s.kind !== "inner" ? 1 : 0);
    const litBlend = s.highlightBlend ?? "screen", shadeBlend = s.shadowBlend ?? "multiply";
    tint(() => s.highlight, (i) => Math.max(0, light[i]!) * over(i) * s.opacity, litBlend);
    lay(under, s.highlight, (i) => Math.max(0, light[i]!) * around(i) * s.opacity, litBlend);
    tint(() => s.shadow, (i) => Math.max(0, -light[i]!) * over(i) * s.opacity, shadeBlend);
    lay(under, s.shadow, (i) => Math.max(0, -light[i]!) * around(i) * s.opacity, shadeBlend);
  }
  for (const s of by("innerShadow") as Extract<LayerStyle, { type: "innerShadow" }>[]) {
    const rad = (s.angle * Math.PI) / 180;
    const inv = A.map((v) => 1 - v);
    const m = spreadOf(blur(shift(inv, w, h, -Math.cos(rad) * s.distance * k, Math.sin(rad) * s.distance * k, 1), w, h, sigmaOf(s.size) * k), s.choke);
    for (let i = 0; i < w * h; i++) {
      const t = m[i]! * s.opacity, a = A[i]!;
      if (t <= 0 || a <= 0) continue;
      const o = i * 4;
      let cs = s.color;
      if (s.blend && s.blend !== "normal") cs = blendRgb(s.blend, [top[o]! / a, top[o + 1]! / a, top[o + 2]! / a], s.color);
      for (let ch = 0; ch < 3; ch++) top[o + ch] = top[o + ch]! * (1 - t) + cs[ch]! * a * t;
    }
  }
  for (const s of by("stroke") as Extract<LayerStyle, { type: "stroke" }>[]) {
    if (s.position === "outside") continue;
    const reach = (s.position === "center" ? s.size / 2 : s.size) * k;
    const d = insideD();
    lay(top, s.color, (i) => Math.max(0, Math.min(1, reach + 0.5 - d[i]!)) * A[i]! * s.opacity, s.blend);
  }

  const dst = floatSamples(out);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4, ta = top[o + 3]!, ua = under[o + 3]!;
    const a = ta + ua * (1 - ta);
    if (a <= 1e-6) {
      dst[o] = dst[o + 1] = dst[o + 2] = dst[o + 3] = 0;
      continue;
    }
    for (let ch = 0; ch < 3; ch++) dst[o + ch] = (top[o + ch]! + under[o + ch]! * (1 - ta)) / a;
    dst[o + 3] = a;
  }
  return out;
}

/** The operator id a layer's styles compile to. */
export const PAINT_FX_OPERATOR = "paint.fx";

const fxCpu: OperatorImplementation = {
  id: "paint/fx-cpu",
  operator: PAINT_FX_OPERATOR,
  version: "1",
  backend: "cpu-exact",
  sampleFormats: ["rgba32f"],
  colorSpaces: ["srgb"],
  expectedError: { metric: "max-abs-channel", value: 0 },
  deterministic: true,
  dataLocality: "local",
  support: (params) => fxSupport(params.fx),
  // Every part lies inside the layer's content or within `support` of it; outside, the output is the (transparent) input.
  bounds: () => "input",
  run(input, params, context) {
    const extent = params.extent as { width: number; height: number };
    return applyStyles(input, params.fx, { origin: context.origin, scale: context.scale, extent, ...(params.layer ? { layer: params.layer as { x: number; y: number; width: number; height: number } } : {}) });
  },
};

/** Add the styles operator to a registry (paint's catalog). */
export function registerFxOperator(registry: OperatorRegistry): OperatorRegistry {
  registry.defineOperator({
    id: PAINT_FX_OPERATOR,
    summary: "Draw a layer's styles (shadows, glows, bevel, satin, stroke, overlays) from its own pixels.",
    params: { fx: "object", extent: "object", layer: "object" },
    intrinsicallyDeterministic: true,
  });
  registry.register(fxCpu);
  return registry;
}

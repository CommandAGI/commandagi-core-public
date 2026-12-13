// Draw 2D op-graph — the VALUES that flow along the graph's edges, and the small color/coercion helpers
// the ops share. This is the domain vocabulary the universal substrate (`../../graph`) stays ignorant of:
// every Draw port carries a `Draw2DValue`, tagged `"vector2d"` or `"raster2d"`.
//
//   • VECTOR — a `VectorValue`: an ordered set of styled shapes (bézier subpaths + fill/stroke, an
//     optional affine transform, opacity, and canvas blend). A "brush stroke" is just a shape whose
//     stroke carries a {@link Brush}; a text run is a shape carrying a `text` payload. This mirrors the
//     drawing scene-graph node styling so the web canvas renderer and the pure rasterizer agree.
//   • RASTER — a `RasterValue`: a `Surface2D` from `@commandagi/2d-core`. It used to be a bare
//     `Uint8ClampedArray`, and that byte coupling was stated as an architecture ("Draw is the uint8
//     engine"). It never was one: a surface's sample format is a REQUEST, so a thumbnail of a drawing
//     asks for `rgba8` and a print export asks for `rgba32f`, through the same ops.
//
// Ports are typed but the registry coerces freely (a raster op rasterizes a vector input; a vector op
// wraps a raster as a single full-frame shape) — see `context.ts` `asRaster` / `asVector`.

import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import {
  createSurface,
  defaultDescriptor,
  type Surface2D,
  type SurfaceDescriptor,
} from "@commandagi/2d-core/image";
import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import type { Brush, Paint, StrokeStyle, SubPath, Transform } from "../types.js";

/** The two Draw port value tags (extend the substrate's open {@link import("../../graph/types").PortType}). */
export const PORT_VECTOR = "vector2d" as const;
export const PORT_RASTER = "raster2d" as const;

/** A text payload carried on a {@link VShape} (rendered by the canvas renderer; a placeholder box by the
 *  pure rasterizer — an honest limit, glyph outlining is not done in the pure core). Carries the full
 *  typographic spec (wrap width, line height, letter spacing, alignment) so a browser renderer can lay
 *  out multi-line wrapped text exactly; the pure core only box-draws, but every field round-trips. */
export interface ShapeText {
  value: string;
  family: string;
  size: number;
  weight?: number;
  italic?: boolean;
  align?: "left" | "center" | "right";
  /** Optional wrap width (px). Absent ⇒ auto/no-wrap. */
  w?: number;
  /** Leading: px from baseline to baseline (Illustrator's). Absent ⇒ Auto, the font's own. */
  leading?: number;
  /** Tracking in 1/1000 em (Illustrator's unit). Absent ⇒ 0. */
  tracking?: number;
  /** Pair kerning: `auto` (absent) uses the font's pairs; `none` keeps the plain advances. */
  kerning?: "auto" | "none";
  /** Paragraph indents and spacing, px. */
  indentLeft?: number;
  indentRight?: number;
  /** The first line's indent from `indentLeft` (negative: a hanging indent). */
  indentFirst?: number;
  spaceBefore?: number;
  spaceAfter?: number;
}

/** A text run's box as the editor estimates it before layout: its widest line by character count, every line. */
export function textExtent(t: ShapeText): { w: number; h: number } {
  const lines = t.value.split("\n");
  const longest = lines.reduce((n, l) => Math.max(n, l.length), 0);
  const w = t.w ?? Math.max(40, longest * t.size * 0.55) + (t.indentLeft ?? 0) + Math.max(0, t.indentFirst ?? 0) + (t.indentRight ?? 0);
  const h = lines.length * (t.leading ?? 1.2 * t.size) + (lines.length - 1) * ((t.spaceBefore ?? 0) + (t.spaceAfter ?? 0));
  return { w, h };
}

/** One styled shape in a {@link VectorValue}: geometry (bézier subpaths) + paint + placement. */
export interface VShape {
  subpaths: SubPath[];
  fill?: Paint;
  stroke?: StrokeStyle;
  transform?: Transform;
  opacity?: number;
  /** Canvas globalCompositeOperation (e.g. `"destination-out"` for an eraser stroke). */
  blend?: string;
  /** When present this shape is a text run drawn at the subpath origin (or transform). */
  text?: ShapeText;
  /**
   * A clipping mask: regions in PAGE coordinates (not under `transform`), each a list of closed subpaths filled
   * nonzero. The shape draws only where it is inside every region (a mask inside a mask adds a region). Set by
   * the `clip` op; an op that places the shape (`transform`, `array`, `mirror`) places its regions with it.
   */
  clip?: SubPath[][];
}

/** A vector value: an ordered shape list (front-to-back = draw order, first drawn first / underneath).
 *  A `blend` tag (a group node's blend mode) rides on the value so the compositor applies it against the
 *  backdrop — a group's opacity is baked into its output, but its blend must act at composite time. */
export interface VectorValue {
  kind: "vector";
  shapes: VShape[];
  /** Canvas globalCompositeOperation the compositor should use when laying this value onto the backdrop. */
  blend?: string;
  /**
   * A value a SUBSTRATE BUILDER already compiled, placed in document px — today only a `sketch` node's
   * `sketchToScene2D` fragment (`./sketch.ts`). When present, every render path draws THIS rather than
   * `shapes` (`vectorNodes` in `../scene.ts`), so a sketch's construction dashes, constraint glyphs and
   * dimensions come from graphics' one sketch renderer instead of a second one here. `shapes` still
   * hold the drawn geometry for bounds, hit-testing, connectors and every downstream op — and an op
   * that builds a new value (`transform`, `mirror`, …) drops this field, so a sketch fed through one is
   * its geometry, not its annotations.
   */
  scene?: SceneNode;
  /**
   * A linked drawing (`./link.ts`): `scene` is the whole picture and `shapes` is only its frame, the box of the
   * linked artboard. `transform` places the picture with the frame; any other op sees the frame.
   */
  framed?: true;
  /** The pixels the images inside `scene` name, by image id (a linked drawing's placed images). */
  surfaces?: Record<string, Surface2D>;
}

/** A raster value: a `Surface2D`, plus how it lands on the backdrop. */
export interface RasterValue {
  kind: "raster";
  surface: Surface2D;
  /** Blend mode the compositor uses when laying this value onto the backdrop. */
  blend?: string;
  /** Optional document-space placement transform (a rotated placed image). */
  transform?: Transform;
}

/** Draw's working surface descriptor: float32, sRGB, straight alpha — the same request Photo and Paint
 *  make, for the same reason (an op chain quantised at every step bands visibly). */
export function drawDescriptor(width: number, height: number): SurfaceDescriptor {
  return {
    ...defaultDescriptor(Math.max(1, Math.round(width)), Math.max(1, Math.round(height))),
    sampleFormat: "rgba32f",
    colorSpace: "srgb",
    alphaMode: "straight",
  };
}

export const rasterWidth = (r: RasterValue): number => r.surface.descriptor.extent.width;
export const rasterHeight = (r: RasterValue): number => r.surface.descriptor.extent.height;
/** The raw samples. Float32 in 0..1 — NOT the 0..255 bytes this used to be. */
export const rasterSamples = (r: RasterValue): Float32Array => {
  if (!(r.surface.data instanceof Float32Array)) {
    throw new Error(`draw operates on float surfaces; got ${r.surface.descriptor.sampleFormat}`);
  }
  return r.surface.data;
};

/** Wrap a surface as a raster value. */
export function rasterOf(surface: Surface2D, blend?: string, transform?: Transform): RasterValue {
  return { kind: "raster", surface, ...(blend ? { blend } : {}), ...(transform ? { transform } : {}) };
}

export type Draw2DValue = VectorValue | RasterValue;

export function isVector(v: Draw2DValue | undefined | null): v is VectorValue {
  return !!v && v.kind === "vector";
}
export function isRaster(v: Draw2DValue | undefined | null): v is RasterValue {
  return !!v && v.kind === "raster";
}

export function vector(shapes: VShape[]): VectorValue {
  return { kind: "vector", shapes };
}
export function emptyVector(): VectorValue {
  return { kind: "vector", shapes: [] };
}

export function blankRaster(width: number, height: number): RasterValue {
  return { kind: "raster", surface: createSurface(drawDescriptor(width, height)) };
}

export function cloneRaster(r: RasterValue): RasterValue {
  const out = createSurface(r.surface.descriptor);
  (out.data as Float32Array).set(rasterSamples(r));
  return { ...r, surface: out };
}

// ── color helpers ─────────────────────────────────────────────────────────────────────────────────────
/**
 * Parse any authored colour to straight-alpha RGBA in 0..1.
 *
 * Draw used to carry its own hex-only parser that answered opaque black for anything it did not
 * understand — including every CSS named colour, every `rgb()` and every `hsl()`. There is now ONE
 * parser (`@commandagi/2d-core/color`), it understands all of those, and it returns `null` rather than
 * inventing a colour. Draw's fallback for an unparseable authored colour is stated HERE, once, where a
 * reader can see it, instead of being buried in a parser.
 */
export function parseColor(input: string | undefined): Rgba {
  return parseCssColor(input) ?? [0, 0, 0, 1];
}

/** The representative solid color of a paint (first gradient stop / solid), or null for `none`/pattern. */
export function paintColor(p: Paint | undefined): Rgba | null {
  if (!p) return null;
  switch (p.kind) {
    case "none":
      return null;
    case "solid": {
      const c = parseColor(p.color);
      if (p.opacity != null) c[3] = c[3] * Math.max(0, Math.min(1, p.opacity));
      return c;
    }
    case "linear":
    case "radial":
      return p.stops.length ? parseColor(p.stops[0]!.color) : [0, 0, 0, 1];
    default:
      return null;
  }
}

// ── geometry: axis-aligned bounds (used by connectors to route between bound nodes) ─────────────────────
/** An axis-aligned bounding box in DOCUMENT px. */
export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Apply a {@link Transform} to a point (same matrix convention as the rasterizer: rotate∘scale∘translate). */
function applyTransformPoint(
  t: Transform | undefined,
  p: { x: number; y: number },
): { x: number; y: number } {
  if (!t) return p;
  const r = t.rotation ?? 0;
  const sx = t.scaleX ?? 1;
  const sy = t.scaleY ?? 1;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return { x: cos * sx * p.x - sin * sy * p.y + t.x, y: sin * sx * p.x + cos * sy * p.y + t.y };
}

/** Every control point of a shape (subpath anchors + bézier handles + a text box), transformed. Conservative
 *  for béziers (handles bound the curve), which is exactly what a connector anchor needs. */
function shapePoints(s: VShape): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  for (const sp of s.subpaths) {
    pts.push(sp.start);
    for (const seg of sp.segs) {
      pts.push(seg.to);
      if (seg.c1) pts.push(seg.c1);
      if (seg.c2) pts.push(seg.c2);
    }
  }
  if (s.text) {
    const o = s.subpaths[0]?.start ?? { x: 0, y: 0 };
    const { w, h } = textExtent(s.text);
    pts.push(o, { x: o.x + w, y: o.y + h });
  }
  return pts.map((p) => applyTransformPoint(s.transform, p));
}

/** The AABB of control points, or null when there are none. */
function boundsOfPoints(pts: readonly { x: number; y: number }[]): Bounds | null {
  if (!pts.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** The AABB of one shape (in document px), or null if it has no geometry. A clipped shape's box is cut to each region's. */
export function shapeBounds(s: VShape): Bounds | null {
  let b = boundsOfPoints(shapePoints(s));
  for (const region of s.clip ?? []) {
    if (!b) return null;
    const r = boundsOfPoints(region.flatMap((sp) => [sp.start, ...sp.segs.flatMap((g) => [g.to, ...(g.c1 ? [g.c1] : []), ...(g.c2 ? [g.c2] : [])])]));
    if (!r) return null;
    const x0 = Math.max(b.x, r.x), y0 = Math.max(b.y, r.y);
    const x1 = Math.min(b.x + b.w, r.x + r.w), y1 = Math.min(b.y + b.h, r.y + r.h);
    if (x1 < x0 || y1 < y0) return null;
    b = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  return b;
}

/** The AABB of a whole vector value (union of its shapes' bounds), or null if empty. */
export function vectorBounds(v: VectorValue | undefined | null): Bounds | null {
  if (!v || !v.shapes.length) return null;
  let out: Bounds | null = null;
  for (const s of v.shapes) {
    const b = shapeBounds(s);
    if (!b) continue;
    if (!out) {
      out = { ...b };
    } else {
      const minX = Math.min(out.x, b.x);
      const minY = Math.min(out.y, b.y);
      const maxX = Math.max(out.x + out.w, b.x + b.w);
      const maxY = Math.max(out.y + out.h, b.y + b.h);
      out = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
  }
  return out;
}

export type { Brush, Paint, StrokeStyle, SubPath, Transform };

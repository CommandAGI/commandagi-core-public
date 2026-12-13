// Draw 2D op-graph — the OP REGISTRY: the per-domain catalog of 2D node types that give the universal
// substrate its meaning for "3D for 2D". Every node's `evaluate` produces a {@link Draw2DValue} (a vector
// shape set or a raster buffer); the substrate topo-sorts + memoizes them and the editor composites the
// terminal outputs. `./input-spec.ts` is the catalog of each op's settings.
//
// Categories: source · vector · raster · composite. Port value tags: "vector2d" | "raster2d".

import {
  createOpRegistry,
  type OpDef,
  type OpRegistry,
} from "@commandagi/document/graph/registry";
import { channelValues } from "@commandagi/document/graph";
import type { InputSpec } from "@commandagi/document/graph/input-spec";
import { group as sceneGroup } from "@commandagi/2d-core/2d/scene";
import { linkedValue } from "./linked.js";
import { LINK_NODE } from "./link.js";
import type { GraphNode } from "@commandagi/document/graph/types";
import type { Paint, StrokeStyle, SubPath, Transform, Vec2 } from "../types.js";
import type { DrawEvalCtx } from "./context.js";
// The param SPECS — the one declaration of what each op's settings are. See ./input-spec.
import * as P from "./input-spec.js";
import { compositeValues } from "./context.js";
import type { Bounds, Draw2DValue, RasterValue, VectorValue, VShape } from "./values.js";
import {
  cloneRaster,
  emptyVector,
  isRaster,
  isVector,
  rasterHeight,
  rasterSamples,
  rasterWidth,
  textExtent,
  vector,
  vectorBounds,
} from "./values.js";
import {
  adjust,
  alphaMask,
  boxBlur,
  cropRaster,
  floodFill,
  levels,
  placeRaster,
  threshold,
} from "./raster.js";
import {
  IDENTITY,
  applyPoint,
  fromTRS,
  multiply,
  type Mat2D,
} from "@commandagi/2d-core/2d/geometry";
import type { GeometryOperatorRegistry } from "@commandagi/2d-core/geometry";
// Pure (no DOM): the editor's Pathfinder and these ops are one path through the kernel.
import { offsetPath, pathfinder, placedSubpaths } from "../ui/pathops.js";
import {
  circularArray,
  linearArray,
  mirrorAcross,
  toTRS,
} from "@commandagi/2d-core/geometry/placement";
import { SKETCH_NODE_TYPE, sketchValue } from "./sketch.js";

/** A Draw op: it DECLARES its settings (`./input-spec.ts`) and never says what a fresh node holds twice —
 *  `defaultInputs` comes from the spec, so it is not a field a Draw op can set. */
export type DrawOpDef = Omit<OpDef<DrawEvalCtx>, "inputSpec" | "defaultInputs"> & { inputSpec: InputSpec };
export type DrawOpRegistry = OpRegistry<DrawEvalCtx>;

const PV = "vector2d";
const PR = "raster2d";

// ── param helpers ─────────────────────────────────────────────────────────────────────────────────────
const num = (p: Record<string, unknown>, k: string, d: number): number =>
  typeof p[k] === "number" ? (p[k] as number) : d;
const str = (p: Record<string, unknown>, k: string, d: string): string =>
  typeof p[k] === "string" ? (p[k] as string) : d;
const bool = (p: Record<string, unknown>, k: string, d = false): boolean =>
  typeof p[k] === "boolean" ? (p[k] as boolean) : d;

/** Character and Paragraph: the settings a `text` node declares beyond its font, only those it sets. */
function textSettings(p: Record<string, unknown>): Partial<VShape["text"] & object> {
  const out: Record<string, unknown> = {};
  for (const k of ["leading", "tracking", "indentLeft", "indentRight", "indentFirst", "spaceBefore", "spaceAfter"])
    if (typeof p[k] === "number" && Number.isFinite(p[k])) out[k] = p[k];
  if (p.kerning === "none" || p.kerning === "auto") out.kerning = p.kerning;
  return out;
}

function toPaint(v: unknown, fallback: Paint = { kind: "none" }): Paint {
  if (v == null) return fallback;
  if (typeof v === "string") return v === "none" ? { kind: "none" } : { kind: "solid", color: v };
  if (typeof v === "object" && "kind" in (v as object)) return v as Paint;
  return fallback;
}
function toStroke(p: Record<string, unknown>): StrokeStyle | undefined {
  if (p.stroke && typeof p.stroke === "object" && "paint" in (p.stroke as object))
    return p.stroke as StrokeStyle;
  const color = typeof p.strokeColor === "string" ? (p.strokeColor as string) : undefined;
  const width = typeof p.strokeWidth === "number" ? (p.strokeWidth as number) : undefined;
  if (color == null && width == null) return undefined;
  return { paint: { kind: "solid", color: color ?? "#111111" }, width: width ?? 2 };
}

// ── geometry builders ───────────────────────────────────────────────────────────────────────────────
function rectSubpath(x: number, y: number, w: number, h: number): SubPath {
  return {
    start: { x, y },
    segs: [{ to: { x: x + w, y } }, { to: { x: x + w, y: y + h } }, { to: { x, y: y + h } }],
    closed: true,
  };
}
const KAPPA = 0.5522847498;
function ellipseSubpath(cx: number, cy: number, rx: number, ry: number): SubPath {
  const ox = rx * KAPPA;
  const oy = ry * KAPPA;
  return {
    start: { x: cx - rx, y: cy },
    segs: [
      { to: { x: cx, y: cy - ry }, c1: { x: cx - rx, y: cy - oy }, c2: { x: cx - ox, y: cy - ry } },
      { to: { x: cx + rx, y: cy }, c1: { x: cx + ox, y: cy - ry }, c2: { x: cx + rx, y: cy - oy } },
      { to: { x: cx, y: cy + ry }, c1: { x: cx + rx, y: cy + oy }, c2: { x: cx + ox, y: cy + ry } },
      { to: { x: cx - rx, y: cy }, c1: { x: cx - ox, y: cy + ry }, c2: { x: cx - rx, y: cy + oy } },
    ],
    closed: true,
  };
}
function polySubpath(points: Vec2[]): SubPath {
  return {
    start: points[0] ?? { x: 0, y: 0 },
    segs: points.slice(1).map((to) => ({ to })),
    closed: true,
  };
}
function readPoints(p: Record<string, unknown>): Vec2[] {
  const raw = p.points;
  if (Array.isArray(raw))
    return raw.filter(
      (q): q is Vec2 => !!q && typeof q === "object" && typeof (q as Vec2).x === "number",
    );
  return [];
}

/**
 * A shape PLACED by `m`, applied after its own transform — the one composition `transform`, `mirror` and
 * `array` share, over graphics' matrices (`geometry/placement.ts`).
 *
 * These nodes used to compose field by field, adding translations and rotations and multiplying scales,
 * which is right only for a shape with no transform of its own: a mirror of a placed path, or a transform
 * over a rotated rect, landed in the wrong place. Now the matrices multiply, and the result goes back to
 * fields (`toTRS`). When it has none — a non-uniform scale of a rotated shape is a SHEAR — the matrix goes
 * into the control points instead, which is exact for Bézier geometry; the stroke width takes the mean
 * scale, since a canvas stroke under a shear would be anisotropic and a baked one cannot be. A sheared
 * TEXT run refuses: glyphs are not control points.
 */
function placeShape(shape: VShape, m: Mat2D): VShape {
  const total = multiply(m, shape.transform ? fromTRS(shape.transform) : IDENTITY);
  const trs = toTRS(total);
  const clip = placeRegions(shape.clip, m);
  if (trs) return { ...shape, transform: trs, ...(clip ? { clip } : {}) };
  if (shape.text) {
    throw new Error(
      "a text run cannot be sheared: a non-uniform scale of rotated text has no transform fields, and glyphs are not control points",
    );
  }
  const k = Math.sqrt(Math.abs(total[0] * total[3] - total[1] * total[2]));
  const at = (p: Vec2): Vec2 => applyPoint(total, p);
  return {
    ...shape,
    transform: undefined,
    subpaths: shape.subpaths.map((sp) => ({
      start: at(sp.start),
      segs: sp.segs.map((sg) => ({
        to: at(sg.to),
        ...(sg.c1 ? { c1: at(sg.c1) } : {}),
        ...(sg.c2 ? { c2: at(sg.c2) } : {}),
      })),
      closed: sp.closed,
    })),
    ...(shape.stroke ? { stroke: { ...shape.stroke, width: shape.stroke.width * k } } : {}),
    ...(clip ? { clip } : {}),
  };
}

/** The host's kernel, or a refusal that names how a host installs one. Never a quiet rasterization. */
function kernelOf(ctx: DrawEvalCtx, what: string): GeometryOperatorRegistry {
  if (ctx.geometry) return ctx.geometry;
  throw new Error(
    `${what} needs a polygon kernel, and this build has none — the host installs one with installGeometryKernel(registerClipperKernel(builtinGeometryOperators())) from @commandagi/polygon-core`,
  );
}

/** A value's shapes as outlines for a polygon op, or why one cannot be (pixels, a text run, a clipped shape). */
function outlinesOf(v: Draw2DValue | undefined, what: string): VShape[] {
  if (!v) return [];
  if (isRaster(v)) throw new Error(`${what}: pixels have no outline; it takes vector shapes`);
  return v.shapes.map((s, i) => {
    if (s.text) throw new Error(`${what}: shape ${i + 1} is a text run, which has no outline here`);
    if (s.clip?.length) throw new Error(`${what}: shape ${i + 1} is clipped by a mask; release the mask first`);
    return s;
  });
}

/** A compound's operations, as `.draw.tsx` writes them, and the Pathfinder operation each one is. */
export const COMPOUND_OPS = { unite: "unite", minus: "minusFront", intersect: "intersect", exclude: "exclude" } as const;
export type CompoundOp = keyof typeof COMPOUND_OPS;

/** A compound's own paint: the fill and stroke set on it, which are drawn in place of its kept shape's. */
function compoundPaint(p: Record<string, unknown>): Pick<VShape, "fill" | "stroke"> {
  const out: Pick<VShape, "fill" | "stroke"> = {};
  if (typeof p.fill === "string" && p.fill) out.fill = toPaint(p.fill);
  if (typeof p.strokeColor === "string" && p.strokeColor) {
    const width = typeof p.strokeWidth === "number" ? p.strokeWidth : 1;
    out.stroke = width > 0 ? { paint: toPaint(p.strokeColor), width } : undefined;
  }
  return out;
}

/** The paint a polygon op's result keeps from `s`: fill, stroke and opacity. */
const paintOf = (s: VShape | undefined): Pick<VShape, "fill" | "stroke" | "opacity"> =>
  s ? { ...(s.fill ? { fill: s.fill } : {}), ...(s.stroke ? { stroke: s.stroke } : {}), ...(s.opacity !== undefined ? { opacity: s.opacity } : {}) } : {};

/**
 * A clipping mask's region in page coordinates: the OUTLINE of every mask shape whatever its paint (each subpath
 * closed, nonzero), as Illustrator reads a clipping path. One shape is its own subpaths, exact; several are united
 * through the kernel. A text run as a mask refuses by name.
 */
function maskRegion(mask: VectorValue, ctx: DrawEvalCtx): SubPath[] {
  const shapes = mask.shapes.map((s, i) => {
    if (s.text) throw new Error(`clip: mask shape ${i + 1} is a text run; a mask is a path`);
    return s;
  });
  const regions = shapes.map((s) => {
    const own = placedSubpaths(s).map((sp) => ({ ...sp, closed: true }));
    // A clipped mask shape masks only where it is drawn.
    return s.clip?.length ? intersectRegions(own, s.clip, ctx) : own;
  });
  if (regions.length === 1) return regions[0]!;
  if (!regions.length) return [];
  return offsetPath(kernelOf(ctx, "clip by several mask shapes"), regions.map((subpaths) => ({ subpaths })), 0);
}

/** A region cut to other regions, through the kernel. */
function intersectRegions(own: SubPath[], clips: SubPath[][], ctx: DrawEvalCtx): SubPath[] {
  const k = kernelOf(ctx, "a clipped mask");
  let acc = own;
  for (const c of clips) acc = acc.length ? pathfinder(k, "intersect", [[{ subpaths: acc }], [{ subpaths: c }]]) : acc;
  return acc;
}

/** A clip region carried through a placement: its points mapped by `m` (regions are in page coordinates). */
function placeRegions(clip: SubPath[][] | undefined, m: Mat2D): SubPath[][] | undefined {
  if (!clip) return clip;
  const at = (p: Vec2): Vec2 => applyPoint(m, p);
  return clip.map((region) =>
    region.map((sp) => ({
      start: at(sp.start),
      segs: sp.segs.map((g) => ({ to: at(g.to), ...(g.c1 ? { c1: at(g.c1) } : {}), ...(g.c2 ? { c2: at(g.c2) } : {}) })),
      closed: sp.closed,
    })),
  );
}

// ── rotation about a shape's own bounding-box center ──────────────────────────────────────────────────
// A source op emits ABSOLUTE geometry with no transform; a `rotation` param (radians) rotates the shape
// about its OWN world-space bbox center, composed onto any existing placement/transform (path carries one)
// so the shape's position is preserved. The result is a plain `Transform` (rotate∘scale∘translate) that the
// canvas renderer, the pure rasterizer, and `vectorBounds` all already honor (so nodeBounds stays correct).
// The matrices are graphics' (`2d/geometry`, `geometry/placement`); this file used to carry a private copy.
/** Compose a rotation of `theta` radians about world point `c` ONTO an existing transform: R_c ∘ existing.
 *  A rotation composed after translate∘rotate∘scale never shears, so the fields always exist. */
export function rotateAbout(existing: Transform | undefined, c: Vec2, theta: number): Transform {
  const r = circularArray({ count: 2, center: c, sweep: theta })[1] ?? IDENTITY;
  return toTRS(multiply(r, existing ? fromTRS(existing) : IDENTITY))!;
}
/** World-space AABB center of a shape's geometry (control points + text box), honoring its own transform. */
function worldCenter(shape: VShape): Vec2 | null {
  const m = shape.transform ? fromTRS(shape.transform) : IDENTITY;
  const pts: Vec2[] = [];
  for (const sp of shape.subpaths) {
    pts.push(sp.start);
    for (const seg of sp.segs) {
      pts.push(seg.to);
      if (seg.c1) pts.push(seg.c1);
      if (seg.c2) pts.push(seg.c2);
    }
  }
  if (shape.text) {
    const o = shape.subpaths[0]?.start ?? { x: 0, y: 0 };
    const { w, h } = textExtent(shape.text);
    pts.push(o, { x: o.x + w, y: o.y + h });
  }
  if (!pts.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p0 of pts) {
    const p = applyPoint(m, p0);
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}
/** Rotate a vector shape about its own bounding-box center by `rotation` radians (no-op if 0/absent). */
function withRotation(shape: VShape, rotation: number): VShape {
  if (!rotation) return shape;
  const c = worldCenter(shape);
  if (!c) return shape;
  return { ...shape, transform: rotateAbout(shape.transform, c, rotation) };
}

// ── connector geometry ──────────────────────────────────────────────────────────────────────────────
type ConnectorAnchor = "auto" | "top" | "right" | "bottom" | "left" | "center";
interface ConnectorEnd {
  anchor: ConnectorAnchor;
  dx: number;
  dy: number;
}
function readEnd(v: unknown): ConnectorEnd {
  const o = (v && typeof v === "object" ? (v as Record<string, unknown>) : {}) as Record<
    string,
    unknown
  >;
  const anchor = (typeof o.anchor === "string" ? o.anchor : "auto") as ConnectorAnchor;
  return {
    anchor,
    dx: typeof o.dx === "number" ? o.dx : 0,
    dy: typeof o.dy === "number" ? o.dy : 0,
  };
}
const addv = (p: Vec2, e: ConnectorEnd): Vec2 => ({ x: p.x + e.dx, y: p.y + e.dy });
const asVectorValue = (v: unknown): VectorValue | null =>
  isVector(v as Draw2DValue) ? (v as VectorValue) : null;
/** The anchor point on a box for a side; `auto` faces `toward`. */
function anchorPoint(b: Bounds, anchor: ConnectorAnchor, toward: Vec2): Vec2 {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  let a = anchor;
  if (a === "auto") {
    const ddx = toward.x - cx;
    const ddy = toward.y - cy;
    a =
      Math.abs(ddx) * b.h >= Math.abs(ddy) * b.w
        ? ddx >= 0
          ? "right"
          : "left"
        : ddy >= 0
          ? "bottom"
          : "top";
  }
  switch (a) {
    case "top":
      return { x: cx, y: b.y };
    case "bottom":
      return { x: cx, y: b.y + b.h };
    case "left":
      return { x: b.x, y: cy };
    case "right":
      return { x: b.x + b.w, y: cy };
    default:
      return { x: cx, y: cy };
  }
}
/** Build the routed polyline/curve subpath between two points. */
function routeSubpath(from: Vec2, to: Vec2, routing: string): SubPath {
  if (routing === "orthogonal") {
    const midx = (from.x + to.x) / 2;
    return {
      start: from,
      segs: [{ to: { x: midx, y: from.y } }, { to: { x: midx, y: to.y } }, { to }],
      closed: false,
    };
  }
  if (routing === "curved") {
    const mx = (from.x + to.x) / 2;
    return {
      start: from,
      segs: [{ to, c1: { x: mx, y: from.y }, c2: { x: mx, y: to.y } }],
      closed: false,
    };
  }
  return { start: from, segs: [{ to }], closed: false }; // straight
}
/** A small cap shape (arrow head / dot) at `tip`, pointing along `dir` (unit-ish), filled `color`. */
function capShape(tip: Vec2, dir: Vec2, cap: string, color: string, size: number): VShape | null {
  if (cap === "none" || !cap) return null;
  const len = Math.hypot(dir.x, dir.y) || 1;
  const ux = dir.x / len;
  const uy = dir.y / len;
  if (cap === "dot") {
    const r = size * 0.5;
    const c = { x: tip.x, y: tip.y };
    return { subpaths: [ellipseSubpath(c.x, c.y, r, r)], fill: { kind: "solid", color } };
  }
  // arrow: triangle from tip back along -dir, spread perpendicular.
  const bx = tip.x - ux * size;
  const by = tip.y - uy * size;
  const px = -uy * size * 0.5;
  const py = ux * size * 0.5;
  return {
    subpaths: [
      {
        start: tip,
        segs: [{ to: { x: bx + px, y: by + py } }, { to: { x: bx - px, y: by - py } }],
        closed: true,
      },
    ],
    fill: { kind: "solid", color },
  };
}

// ── the registry ────────────────────────────────────────────────────────────────────────────────────
export function createDrawRegistry(): DrawOpRegistry {
  const reg = createOpRegistry<DrawEvalCtx>();
  // A fresh node starts from its op's spec, always — `defaultInputsOf` writes every declared input except the
  // ones the spec marks `absent` ("none" is a missing key, which no value can say). An op never holds a second
  // declaration of its own defaults, so it takes none.
  const def = (d: DrawOpDef) => reg.register(d);

  // ── SOURCES ─────────────────────────────────────────────────────────────────────────────────────
  def({
    type: "rect",
    inputSpec: P.RECT,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Shape", type: PV }],
    evaluate(node, inputs) {
      const p = inputs;
      const shape: VShape = {
        subpaths: [rectSubpath(num(p, "x", 0), num(p, "y", 0), num(p, "w", 100), num(p, "h", 100))],
        fill: toPaint(p.fill, { kind: "solid", color: "#d4d4d8" }),
        stroke: toStroke(p),
      };
      return { out: vector([withRotation(shape, num(p, "rotation", 0))]) };
    },
  });

  def({
    type: "ellipse",
    inputSpec: P.ELLIPSE,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Shape", type: PV }],
    evaluate(node, inputs) {
      const p = inputs;
      const shape: VShape = {
        subpaths: [
          ellipseSubpath(
            num(p, "cx", 100),
            num(p, "cy", 100),
            num(p, "rx", 100),
            num(p, "ry", 100),
          ),
        ],
        fill: toPaint(p.fill, { kind: "solid", color: "#d4d4d8" }),
        stroke: toStroke(p),
      };
      return { out: vector([withRotation(shape, num(p, "rotation", 0))]) };
    },
  });

  def({
    type: "polygon",
    inputSpec: P.POLYGON,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Shape", type: PV }],
    evaluate(node, inputs) {
      const p = inputs;
      let pts = readPoints(p);
      if (pts.length < 2) {
        const n = Math.max(3, Math.round(num(p, "sides", 5)));
        const r = num(p, "radius", 100);
        const cx = num(p, "cx", 100);
        const cy = num(p, "cy", 100);
        pts = Array.from({ length: n }, (_, i) => {
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
          return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
        });
      }
      const shape: VShape = {
        subpaths: [polySubpath(pts)],
        fill: toPaint(p.fill, { kind: "solid", color: "#d4d4d8" }),
        stroke: toStroke(p),
      };
      return { out: vector([withRotation(shape, num(p, "rotation", 0))]) };
    },
  });

  def({
    type: "path",
    inputSpec: P.PATH,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Path", type: PV }],
    evaluate(node, inputs) {
      const p = inputs;
      const subpaths = (Array.isArray(p.subpaths) ? p.subpaths : []) as SubPath[];
      const shape: VShape = {
        subpaths,
        fill: toPaint(p.fill),
        stroke: toStroke(p) ?? { paint: { kind: "solid", color: "#111111" }, width: 2 },
        ...(p.transform ? { transform: p.transform as Transform } : {}),
      };
      return { out: vector([withRotation(shape, num(p, "rotation", 0))]) };
    },
  });

  def({
    type: "text",
    inputSpec: P.TEXT,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Text", type: PV }],
    evaluate(node, inputs) {
      const p = inputs;
      const x = num(p, "x", 0);
      const y = num(p, "y", 0);
      const shape: VShape = {
        subpaths: [{ start: { x, y }, segs: [] }],
        fill: toPaint(p.fill, { kind: "solid", color: "#111111" }),
        text: {
          value: str(p, "text", ""),
          family: str(p, "family", "Inter, system-ui, sans-serif"),
          size: num(p, "size", 48),
          weight: typeof p.weight === "number" ? (p.weight as number) : undefined,
          italic: bool(p, "italic"),
          align: str(p, "align", "left") as "left" | "center" | "right",
          w: typeof p.w === "number" ? (p.w as number) : undefined,
          ...textSettings(p),
        },
      };
      return { out: vector([withRotation(shape, num(p, "rotation", 0))]) };
    },
  });

  def({
    type: "image",
    inputSpec: P.IMAGE,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Image", type: PR }],
    // A placeable picture: `x,y,w,h` place it in vector space; `src` is its
    // embed/link source ({kind:"embed",assetId} | {kind:"link",fileId}). Pixels are injected via
    // ctx.rasters[id] (embedded blob / streaming ref). No placement params ⇒ raw pixels.
    evaluate(node, inputs, ctx) {
      const px = ctx.rasters?.[node.id];
      if (!px) return { out: ctx.blank() };
      const p = inputs;
      const hasPlacement =
        typeof p.x === "number" ||
        typeof p.y === "number" ||
        typeof p.w === "number" ||
        typeof p.h === "number";
      const base = hasPlacement
        ? placeRaster(px, ctx.width, ctx.height, ctx.scale, {
            x: num(p, "x", 0),
            y: num(p, "y", 0),
            w: num(p, "w", rasterWidth(px)),
            h: num(p, "h", rasterHeight(px)),
          })
        : px;
      const rotation = num(p, "rotation", 0);
      if (!rotation) return { out: base };
      // Rotation of a placed raster rides on the value's `transform` (honored by the canvas renderer; the
      // pure core places translate+scale only — see raster.ts `placeRaster`). Rotate about the placement box
      // center (in document px), or the document center when the pixels are unplaced.
      const cx = hasPlacement ? num(p, "x", 0) + num(p, "w", rasterWidth(px)) / 2 : ctx.width / 2;
      const cy = hasPlacement ? num(p, "y", 0) + num(p, "h", rasterHeight(px)) / 2 : ctx.height / 2;
      return { out: { ...base, transform: rotateAbout(undefined, { x: cx, y: cy }, rotation) } };
    },
  });

  def({
    type: "raster-layer",
    inputSpec: P.RASTER_LAYER,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Pixels", type: PR }],
    evaluate(node, _in, ctx) {
      const px = ctx.rasters?.[node.id];
      return { out: px ?? ctx.blank() };
    },
  });

  // A link to another drawing (`./link.ts`): the linked artboard as that file draws it now, placed at `x`, `y`. The
  // file is loaded before evaluation (`ctx.resolver`, `prepareLinks`); a link whose file is not loaded draws nothing.
  def({
    type: LINK_NODE,
    inputSpec: P.INSTANCE,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Drawing", type: PV }],
    evaluate(node, _inputs, ctx) {
      return { out: linkedValue(node, ctx) };
    },
  });

  // A CONSTRAINED SKETCH: a `@commandagi/2d-core` `Sketch` placed on the page (./sketch.ts). Its value
  // carries graphics' own `sketchToScene2D` drawing plus its geometry as shapes. Evaluation never solves —
  // the stored positions ARE the last solve; the editor and the eval Lambda solve on commit.
  def({
    type: SKETCH_NODE_TYPE,
    inputSpec: P.SKETCH,
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: "Sketch", type: PV }],
    evaluate(node, inputs) {
      return { out: sketchValue(node.id, inputs) };
    },
  });

  // ── VECTOR OPS ──────────────────────────────────────────────────────────────────────────────────
  def({
    type: "compound",
    inputSpec: P.COMPOUND,
    category: "vector",
    inputs: [],
    variadic: [{ id: "children", name: "Shape", type: PV }],
    outputs: [{ id: "out", name: "Result", type: PV }],
    evaluate(node, resolved, ctx) {
      // A compound shape: Illustrator's Pathfinder kept live. Its shapes stay in the file and in the editor; what is
      // drawn is their exact polygon boolean fitted back to curves. Unite, intersect and exclude take the front
      // (last) shape's paint, minus the back (first) shape's; the compound's own fill and stroke, when set, win.
      const op = str(resolved, "op", "unite");
      const kernelOp = COMPOUND_OPS[op as CompoundOp];
      if (!kernelOp) throw new Error(`compound.op is unite, minus, intersect or exclude, not "${op}"`);
      const inputs = channelValues(node, "children", resolved)
        .map((v) => outlinesOf(v as Draw2DValue | undefined, "compound"))
        .filter((shapes) => shapes.length);
      if (!inputs.length) return { out: emptyVector() };
      const k = kernelOf(ctx, "compound");
      const subpaths = inputs.length === 1 ? offsetPath(k, inputs[0]!, 0) : pathfinder(k, kernelOp, inputs);
      const keep = op === "minus" ? inputs[0]![0] : inputs[inputs.length - 1]!.at(-1);
      const own = compoundPaint(resolved);
      return { out: vector(subpaths.length ? [{ subpaths, ...paintOf(keep), ...own }] : []) };
    },
  });

  def({
    type: "transform",
    inputSpec: P.TRANSFORM,
    category: "vector",
    inputs: [{ id: "in", name: "In", type: PV }],
    outputs: [{ id: "out", name: "Out", type: PV }],
    evaluate(node, resolved, ctx) {
      const v = resolved.in as Draw2DValue | undefined;
      const p = resolved;
      if (v && isRaster(v)) return { out: v }; // raster transform: pass-through (pixels already placed)
      const m = fromTRS({
        x: num(p, "x", 0),
        y: num(p, "y", 0),
        rotation: num(p, "rotation", 0),
        scaleX: num(p, "scaleX", 1),
        scaleY: num(p, "scaleY", 1),
      });
      const placed = vector(ctx.asVector(v).shapes.map((s) => placeShape(s, m)));
      // A linked drawing is its picture: the picture is placed with its frame.
      if (v && isVector(v) && v.framed && v.scene)
        return { out: { ...placed, framed: true, scene: sceneGroup(`${node.id}:placed`, [v.scene], { transform: m }), ...(v.surfaces ? { surfaces: v.surfaces } : {}) } };
      return { out: placed };
    },
  });

  def({
    type: "offset",
    inputSpec: P.OFFSET,
    category: "vector",
    inputs: [{ id: "in", name: "In", type: PV }],
    outputs: [{ id: "out", name: "Out", type: PV }],
    evaluate(node, resolved, ctx) {
      // Offset Path: each shape's region grown (delta > 0) or shrunk (< 0) through the kernel, keeping its paint.
      const delta = num(resolved, "delta", 8);
      const join = str(resolved, "join", "miter");
      if (join !== "miter" && join !== "round") throw new Error(`offset.join is miter or round, not "${join}"`);
      const shapes = outlinesOf(resolved.in as Draw2DValue | undefined, "offset");
      if (!shapes.length) return { out: emptyVector() };
      const k = kernelOf(ctx, "offset");
      const out: VShape[] = [];
      for (const s of shapes) {
        const subpaths = offsetPath(k, [s], delta, join);
        if (!subpaths.length) continue;
        const { transform: _t, subpaths: _s, ...rest } = s;
        out.push({ ...rest, subpaths });
      }
      return { out: vector(out) };
    },
  });

  def({
    type: "array",
    inputSpec: P.ARRAY_OP,
    category: "vector",
    inputs: [{ id: "in", name: "In", type: PV }],
    outputs: [{ id: "out", name: "Out", type: PV }],
    evaluate(node, resolved, ctx) {
      const p = resolved;
      const kind = str(p, "kind", "grid");
      if (kind !== "grid" && kind !== "circular") throw new Error(`array.kind must be "grid" or "circular", got "${kind}"`);
      // The placements are graphics' (geometry/placement.ts): a grid row by row, or copies turned about a
      // centre — the original's place first either way.
      const placements =
        kind === "circular"
          ? circularArray({
              count: Math.max(1, Math.round(num(p, "count", 6))),
              center: { x: num(p, "cx", 0), y: num(p, "cy", 0) },
              sweep: num(p, "sweep", 2 * Math.PI),
            })
          : linearArray({
              countX: Math.max(1, Math.round(num(p, "countX", 3))),
              countY: Math.max(1, Math.round(num(p, "countY", 1))),
              dx: num(p, "dx", 120),
              dy: num(p, "dy", 0),
            });
      const vv = ctx.asVector(resolved.in as Draw2DValue | undefined);
      const out: VShape[] = [];
      for (const m of placements) for (const s of vv.shapes) out.push(placeShape(s, m));
      return { out: vector(out) };
    },
  });

  def({
    type: "mirror",
    inputSpec: P.MIRROR,
    category: "vector",
    inputs: [{ id: "in", name: "In", type: PV }],
    outputs: [{ id: "out", name: "Out", type: PV }],
    evaluate(node, resolved, ctx) {
      const axis = str(resolved, "axis", "x");
      if (axis !== "x" && axis !== "y") throw new Error(`mirror.axis must be "x" or "y", got "${axis}"`);
      const m = mirrorAcross(axis, num(resolved, "at", 0));
      const vv = ctx.asVector(resolved.in as Draw2DValue | undefined);
      return { out: vector([...vv.shapes, ...vv.shapes.map((s) => placeShape(s, m))]) };
    },
  });

  def({
    type: "stroke",
    inputSpec: P.STROKE,
    category: "vector",
    inputs: [{ id: "in", name: "In", type: PV }],
    outputs: [{ id: "out", name: "Out", type: PV }],
    evaluate(node, resolved, ctx) {
      const stroke = toStroke(resolved) ?? {
        paint: { kind: "solid", color: "#111111" },
        width: 4,
      };
      const vv = ctx.asVector(resolved.in as Draw2DValue | undefined);
      return { out: vector(vv.shapes.map((s) => ({ ...s, stroke }))) };
    },
  });

  def({
    type: "fill",
    inputSpec: P.FILL,
    category: "vector",
    inputs: [{ id: "in", name: "In", type: PV }],
    outputs: [{ id: "out", name: "Out", type: PV }],
    evaluate(node, resolved, ctx) {
      const fill = toPaint(resolved.fill, { kind: "solid", color: "#3b82f6" });
      const vv = ctx.asVector(resolved.in as Draw2DValue | undefined);
      return { out: vector(vv.shapes.map((s) => ({ ...s, fill }))) };
    },
  });

  def({
    type: "clip",
    inputSpec: P.CLIP,
    category: "vector",
    inputs: [
      { id: "content", name: "Content", type: PR },
      { id: "mask", name: "Mask", type: PV },
    ],
    outputs: [{ id: "out", name: "Out", type: PR }],
    evaluate(node, resolved, ctx) {
      const contentV = resolved.content as Draw2DValue | undefined;
      const maskV = resolved.mask as Draw2DValue | undefined;
      // VECTOR content: a clipping mask. Each shape keeps its fill, stroke and text and draws only inside the
      // mask's outline (`VShape.clip`); the mask itself is not drawn. An empty mask clips everything away.
      if (contentV && maskV && isVector(contentV) && isVector(maskV)) {
        const region = maskRegion(maskV, ctx);
        if (!region.length) return { out: emptyVector() };
        return { out: vector(contentV.shapes.map((s) => ({ ...s, clip: [...(s.clip ?? []), region] }))) };
      }
      // RASTER content: pixels have no outline to intersect, so their alpha is masked by the mask's coverage.
      const content = ctx.asRaster(contentV);
      const mask = alphaMask(ctx.asRaster(maskV));
      const out: RasterValue = cloneRaster(content);
      const od = rasterSamples(out);
      for (let i = 0; i < rasterWidth(out) * rasterHeight(out); i++)
        od[i * 4 + 3] = od[i * 4 + 3]! * mask[i]!;
      return { out };
    },
  });

  // ── CONNECTOR (diagram edge between two bound nodes) ──────────────────────────────────────────────
  def({
    type: "connector",
    inputSpec: P.CONNECTOR,
    category: "vector",
    inputs: [
      { id: "from", name: "From", type: PV },
      { id: "to", name: "To", type: PV },
    ],
    outputs: [{ id: "out", name: "Connector", type: PV }],
    evaluate(node, resolved, _ctx) {
      const p = resolved;
      const fromEnd = readEnd(p.fromEnd);
      const toEnd = readEnd(p.toEnd);
      const fromBounds = vectorBounds(asVectorValue(resolved.from));
      const toBounds = vectorBounds(asVectorValue(resolved.to));
      // Provisional centers (for `auto` anchor facing) — a box center, or the raw dx/dy fallback point.
      const fromCenter: Vec2 = fromBounds
        ? { x: fromBounds.x + fromBounds.w / 2, y: fromBounds.y + fromBounds.h / 2 }
        : { x: fromEnd.dx, y: fromEnd.dy };
      const toCenter: Vec2 = toBounds
        ? { x: toBounds.x + toBounds.w / 2, y: toBounds.y + toBounds.h / 2 }
        : { x: toEnd.dx, y: toEnd.dy };
      // Resolve endpoints: bound → anchor on the box (+dx,dy offset); unbound (missing node) → raw dx,dy.
      const a: Vec2 = fromBounds
        ? addv(anchorPoint(fromBounds, fromEnd.anchor, toCenter), fromEnd)
        : { x: fromEnd.dx, y: fromEnd.dy };
      const b: Vec2 = toBounds
        ? addv(anchorPoint(toBounds, toEnd.anchor, fromCenter), toEnd)
        : { x: toEnd.dx, y: toEnd.dy };
      const routing = str(p, "routing", "straight");
      const stroke =
        toStroke(p) ??
        (p.stroke && typeof p.stroke === "object"
          ? (p.stroke as StrokeStyle)
          : { paint: { kind: "solid", color: "#111111" }, width: 2 });
      const color = stroke.paint.kind === "solid" ? stroke.paint.color : "#111111";
      const line: VShape = {
        subpaths: [routeSubpath(a, b, routing)],
        stroke,
        fill: { kind: "none" },
      };
      const shapes: VShape[] = [line];
      const capSize = Math.max(6, stroke.width * 3);
      const startCap = capShape(
        a,
        { x: a.x - b.x, y: a.y - b.y },
        str(p, "startCap", "none"),
        color,
        capSize,
      );
      const endCap = capShape(
        b,
        { x: b.x - a.x, y: b.y - a.y },
        str(p, "endCap", "arrow"),
        color,
        capSize,
      );
      if (startCap) shapes.push(startCap);
      if (endCap) shapes.push(endCap);
      const label = typeof p.label === "string" ? (p.label as string) : "";
      if (label) {
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        shapes.push({
          subpaths: [{ start: mid, segs: [] }],
          fill: { kind: "solid", color },
          text: { value: label, family: "Inter, system-ui, sans-serif", size: 14, align: "center" },
        });
      }
      return { out: vector(shapes) };
    },
  });

  // ── GROUP (named layer / nested group) ────────────────────────────────────────────────────────────
  def({
    type: "group",
    inputSpec: P.GROUP,
    category: "composite",
    inputs: [],
    variadic: [{ id: "children", name: "Child", type: PV }],
    outputs: [{ id: "out", name: "Group", type: PR }],
    // A user-facing "layer" == a group feeding the terminal composite. Composites its z-ordered children
    // into one value honoring `visible` (invisible ⇒ empty), `opacity` (baked into the output alpha), and
    // `blend` (tagged on the output so the parent compositor applies it against the backdrop). Nests.
    evaluate(node, resolved, ctx) {
      const p = resolved;
      const visible = bool(p, "visible", true);
      if (!visible) return { out: emptyVector() };
      const children = channelValues(node, "children", resolved).filter(Boolean) as Draw2DValue[];
      const opacity0 = num(p, "opacity", 1);
      const blend0 = str(p, "blend", "source-over");
      // A group of plain vector shapes is those shapes, in order: a clipping mask, a compound and an export then see
      // outlines, not pixels. Opacity, a blend or a sketch's own drawing need the composite below.
      if (
        opacity0 >= 0.999 &&
        (blend0 === "source-over" || blend0 === "normal") &&
        children.every((c) => isVector(c) && !c.scene && (!c.blend || c.blend === "source-over" || c.blend === "normal"))
      )
        return { out: vector(children.flatMap((c) => (c as VectorValue).shapes)) };
      const out = compositeValues(
        ctx,
        children.map((value) => ({ value })),
      );
      const opacity = num(p, "opacity", 1);
      if (opacity < 0.999) {
        const od = rasterSamples(out);
        for (let i = 3; i < od.length; i += 4)
          od[i] = od[i]! * Math.max(0, Math.min(1, opacity));
      }
      const blend = str(p, "blend", "source-over");
      if (blend && blend !== "source-over") out.blend = blend;
      return { out };
    },
  });

  // ── RASTER OPS ──────────────────────────────────────────────────────────────────────────────────
  def({
    type: "brush-stroke",
    inputSpec: P.BRUSH_STROKE,
    category: "raster",
    inputs: [],
    outputs: [{ id: "out", name: "Stroke", type: PV }],
    evaluate(node, inputs) {
      const p = inputs;
      const pts = readPoints(p);
      if (pts.length === 0) return { out: emptyVector() };
      const subpath: SubPath = { start: pts[0]!, segs: pts.slice(1).map((to) => ({ to })) };
      const opacity = num(p, "opacity", 1);
      const erase = bool(p, "erase");
      const shape: VShape = {
        subpaths: [subpath],
        stroke: {
          paint: { kind: "solid", color: str(p, "color", "#111111") },
          width: num(p, "width", 8),
          cap: "round",
          join: "round",
          brush: {
            texture: str(p, "texture", "round") as "round" | "soft" | "marker" | "pencil" | "ink",
            spacing: num(p, "spacing", 0.35),
            ...(Array.isArray(p.pressure) ? { pressure: p.pressure as number[] } : {}),
          },
        },
        opacity,
        ...(erase ? { blend: "destination-out" } : {}),
      };
      return { out: vector([shape]) };
    },
  });

  def({
    type: "bucket-fill",
    inputSpec: P.BUCKET_FILL,
    category: "raster",
    inputs: [{ id: "in", name: "In", type: PR }],
    outputs: [{ id: "out", name: "Out", type: PR }],
    evaluate(node, resolved, ctx) {
      const src = ctx.asRaster(resolved.in as Draw2DValue | undefined);
      const p = resolved;
      return {
        out: floodFill(
          src,
          num(p, "x", 0) * ctx.scale,
          num(p, "y", 0) * ctx.scale,
          str(p, "color", "#111111"),
          num(p, "tolerance", 16),
        ),
      };
    },
  });

  def({
    type: "blur",
    inputSpec: P.BLUR,
    category: "raster",
    inputs: [{ id: "in", name: "In", type: PR }],
    outputs: [{ id: "out", name: "Out", type: PR }],
    evaluate(node, resolved, ctx) {
      return {
        out: boxBlur(
          ctx.asRaster(resolved.in as Draw2DValue | undefined),
          num(resolved, "radius", 4) * ctx.scale,
        ),
      };
    },
  });

  def({
    type: "levels",
    inputSpec: P.LEVELS,
    category: "raster",
    inputs: [{ id: "in", name: "In", type: PR }],
    outputs: [{ id: "out", name: "Out", type: PR }],
    evaluate(node, resolved, ctx) {
      const p = resolved;
      return {
        out: levels(ctx.asRaster(resolved.in as Draw2DValue | undefined), {
          inBlack: num(p, "inBlack", 0),
          inWhite: num(p, "inWhite", 255),
          gamma: num(p, "gamma", 1),
          outBlack: num(p, "outBlack", 0),
          outWhite: num(p, "outWhite", 255),
        }),
      };
    },
  });

  def({
    type: "threshold",
    inputSpec: P.THRESHOLD,
    category: "raster",
    inputs: [{ id: "in", name: "In", type: PR }],
    outputs: [{ id: "out", name: "Out", type: PR }],
    evaluate(node, resolved, ctx) {
      return {
        out: threshold(
          ctx.asRaster(resolved.in as Draw2DValue | undefined),
          num(resolved, "level", 128),
        ),
      };
    },
  });

  def({
    type: "adjust",
    inputSpec: P.ADJUST,
    category: "raster",
    inputs: [{ id: "in", name: "In", type: PR }],
    outputs: [{ id: "out", name: "Out", type: PR }],
    evaluate(node, resolved, ctx) {
      const p = resolved;
      return {
        out: adjust(ctx.asRaster(resolved.in as Draw2DValue | undefined), {
          brightness: num(p, "brightness", 0),
          contrast: num(p, "contrast", 0),
          saturation: num(p, "saturation", 0),
          hue: num(p, "hue", 0),
          exposure: num(p, "exposure", 0),
          temperature: num(p, "temperature", 0),
          vibrance: num(p, "vibrance", 0),
        }),
      };
    },
  });

  def({
    type: "crop",
    inputSpec: P.CROP,
    category: "raster",
    inputs: [{ id: "in", name: "In", type: PR }],
    outputs: [{ id: "out", name: "Out", type: PR }],
    evaluate(node, resolved, ctx) {
      const p = resolved;
      const s = ctx.scale;
      // Crop the SOURCE raster at its own resolution (a raster input is used raw, not resampled to the page)
      // so a page-resizing crop stays pixel-exact and re-editable: the crop rect is in the source's document
      // coordinates and the page is resized to match, rather than the pixels being baked.
      const inV = resolved.in as Draw2DValue | undefined;
      const src = inV && isRaster(inV) ? inV : ctx.asRaster(inV);
      return {
        out: cropRaster(
          src,
          num(p, "x", 0) * s,
          num(p, "y", 0) * s,
          num(p, "w", 100) * s,
          num(p, "h", 100) * s,
        ),
      };
    },
  });

  // ── COMPOSITE (terminal) ───────────────────────────────────────────────────────────────────────
  def({
    type: "composite",
    inputSpec: P.COMPOSITE,
    category: "composite",
    inputs: [],
    variadic: [{ id: "layers", name: "Layer", type: PR }],
    outputs: [{ id: "out", name: "Scene", type: PR }],
    evaluate(node, resolved, ctx) {
      const arr = channelValues(node, "layers", resolved).filter(Boolean) as Draw2DValue[];
      const bg =
        typeof resolved.background === "string" ? (resolved.background as string) : undefined;
      return {
        out: compositeValues(
          ctx,
          arr.map((value) => ({ value })),
          bg,
        ),
      };
    },
  });

  return reg;
}

/** A frozen shared registry (the catalog is static). Create a new one only if you need to extend it. */
export const drawRegistry: DrawOpRegistry = createDrawRegistry();

export type { GraphNode };

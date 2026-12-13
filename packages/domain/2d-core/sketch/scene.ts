/**
 * `sketchToScene2D` — a sketch as a drawing any 2D surface can show and any backend can export.
 *
 * Work item S10 of `docs/platform/GEOMETRY_2D_OPS.md` § "The sketch". Until 2026-09-11 a sketch could
 * only be drawn by app-3d-design's three.js viewport, which sampled every segment itself; a PCB view, a
 * Draw page or an SVG/PDF export had nothing to call. Now there is ONE sampling of a sketch — the
 * functions below — and two consumers of it: this builder, which emits a `Scene2D`, and the viewport,
 * which lifts the same samples onto the sketch's plane.
 *
 * WHAT A BUILDER CAN HONESTLY REPORT. A `RenderReport` is a backend's account of a render (region,
 * scale, surface, fonts, cache), so a scene builder cannot produce one without inventing half of it. It
 * returns the part it owns instead, in the report's own vocabulary: a `Degradation` for everything in
 * the sketch it could not put in the scene (a segment naming a point that does not exist, a dimension
 * with nothing to attach to), each with the entity's id. Rendering the scene then yields the backend's
 * `RenderReport` as usual — the pair is the whole account.
 *
 * Scene space is the sketch's own units with Y pointing DOWN, as every 2D backend expects; a sketch's Y
 * points up, so points are emitted as (x, -y). Flipping with a transform instead would turn every label
 * upside down.
 */

import type { Vec2, Path, Rect } from "../2d/geometry.js";
import { group, pathNode, textNode, solid, type Scene2D, type SceneNode, type SceneUnit, type Stroke } from "../2d/scene.js";
import type { Degradation } from "../2d/runtime.js";
import type { Rgba } from "../color/css.js";
import { ellipseFrame, ellipsePoint, sampleEllipse, sampleEllipseArc } from "../geometry/curves/ellipse.js";
import { sampleNurbs } from "../geometry/curves/nurbs.js";
import { sampleSpline } from "../geometry/curves/spline.js";
import { layoutText } from "../text/layout.js";
import type { FontMetricsProvider } from "../text/metrics.js";
import type { FontIdentity, TextBlock } from "../text/types.js";
import type { Sketch, SketchConstraint, SketchId, SketchSegment } from "./model.js";
import { chamferDimensionCorner } from "./palette.js";

/* ── the one sampling of a sketch ──────────────────────────────────────────────────────────────── */

/** A point being dragged: its live position overrides the stored one, so connected segments follow. */
export interface SketchDragOverride {
  id: SketchId;
  at: Vec2;
}

const CIRCLE_CHORDS = 48;
const ARC_CHORDS = 24;
const ELLIPSE_SAMPLES = 64;
const ELLIPSE_ARC_SAMPLES = 32;

/**
 * The polyline a segment is DRAWN as, in sketch coordinates: a circle as 48 chords, an arc as 24 on its
 * start radius, an ellipse as 64 samples closed back on its first, an elliptical arc as 32, a spline as
 * its curve (a NURBS is drawn as the curve, never as its control polygon — poles are not on it). Empty
 * when a point the segment names does not exist.
 *
 * These are the viewport's numbers, moved rather than re-chosen: the 3D sketch layer lifts exactly
 * these samples onto its plane, so a sketch looks the same in the model, in a 2D view and in an export.
 */
export function sketchSegmentSamples(sketch: Sketch, segId: SketchId, drag?: SketchDragOverride | null): Vec2[] {
  const seg = sketch.segments[segId];
  if (!seg) return [];
  const pt = (id: SketchId): Vec2 | null => {
    if (drag && drag.id === id) return drag.at;
    const p = sketch.points[id];
    return p ? { x: p.x, y: p.y } : null;
  };
  switch (seg.type) {
    case "line": {
      const a = pt(seg.a);
      const b = pt(seg.b);
      return a && b ? [a, b] : [];
    }
    case "circle": {
      const c = pt(seg.center);
      if (!c) return [];
      const out: Vec2[] = [];
      for (let i = 0; i <= CIRCLE_CHORDS; i++) {
        const t = (i / CIRCLE_CHORDS) * Math.PI * 2;
        out.push({ x: c.x + Math.cos(t) * seg.radius, y: c.y + Math.sin(t) * seg.radius });
      }
      return out;
    }
    case "arc": {
      const c = pt(seg.center);
      const st = pt(seg.start);
      const en = pt(seg.end);
      if (!c || !st || !en) return [];
      const r = Math.hypot(st.x - c.x, st.y - c.y);
      const a0 = Math.atan2(st.y - c.y, st.x - c.x);
      let a1 = Math.atan2(en.y - c.y, en.x - c.x);
      if (a1 <= a0) a1 += Math.PI * 2;
      const out: Vec2[] = [];
      for (let i = 0; i <= ARC_CHORDS; i++) {
        const t = a0 + ((a1 - a0) * i) / ARC_CHORDS;
        out.push({ x: c.x + Math.cos(t) * r, y: c.y + Math.sin(t) * r });
      }
      return out;
    }
    case "spline": {
      const ctrl: Vec2[] = [];
      for (const id of seg.points) {
        const p = pt(id);
        if (p) ctrl.push(p);
      }
      if (ctrl.length < 2) return [];
      return seg.nurbs ? sampleNurbs(ctrl, seg.nurbs) : sampleSpline(ctrl, seg.closed);
    }
    case "ellipse":
    case "ellipseArc": {
      const c = pt(seg.center);
      const f = pt(seg.focus);
      if (!c || !f) return [];
      const frame = ellipseFrame(c, f, seg.minorRadius);
      if (seg.type === "ellipse") {
        const out = sampleEllipse(frame, ELLIPSE_SAMPLES);
        out.push(ellipsePoint(frame, 0));
        return out;
      }
      const st = pt(seg.start);
      const en = pt(seg.end);
      return st && en ? sampleEllipseArc(frame, st, en, ELLIPSE_ARC_SAMPLES) : [];
    }
  }
}

/* ── dimensions ─────────────────────────────────────────────────────────────────────────────────── */

/** A dimension value as a sketch shows it: at most two decimals, trailing zeros trimmed. */
export function formatSketchDimension(v: number): string {
  return Number(v.toFixed(2)).toString();
}

/**
 * Where a DIMENSIONAL constraint's value is written, and the text — or null for a geometric kind, or
 * when an entity it names is gone. Distances sit between their two points; a radius at 45° on the
 * circle ("R…"); an angle at its first line's midpoint, in degrees.
 */
export function sketchDimensionLabel(sketch: Sketch, c: SketchConstraint): { at: Vec2; text: string } | null {
  const label = dimensionLabel(sketch, c);
  // A driven (reference) dimension is written in parentheses, as drawings write one.
  return label && c.reference ? { ...label, text: `(${label.text})` } : label;
}

function dimensionLabel(sketch: Sketch, c: SketchConstraint): { at: Vec2; text: string } | null {
  if (c.value == null) return null;
  const [e0, e1] = c.entities;
  switch (c.kind) {
    case "distance":
    case "horizontalDistance":
    case "verticalDistance": {
      const pa = e0 === undefined ? undefined : sketch.points[e0];
      const pb = e1 === undefined ? undefined : sketch.points[e1];
      if (!pa || !pb) return null;
      // A signed distance's sign says which side; a drawing writes its size.
      return { at: { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }, text: formatSketchDimension(Math.abs(c.value)) };
    }
    case "radius":
    case "diameter": {
      const seg = e0 === undefined ? undefined : sketch.segments[e0];
      if (!seg || (seg.type !== "circle" && seg.type !== "arc")) return null;
      const ctr = sketch.points[seg.center];
      if (!ctr) return null;
      return {
        at: { x: ctr.x + seg.radius * 0.707, y: ctr.y + seg.radius * 0.707 },
        text: `${c.kind === "diameter" ? "D" : "R"}${formatSketchDimension(c.value)}`,
      };
    }
    case "pointLineDistance": {
      const p = e0 === undefined ? undefined : sketch.points[e0];
      const l = e1 === undefined ? undefined : sketch.segments[e1];
      const a = l?.type === "line" ? sketch.points[l.a] : undefined;
      const b = l?.type === "line" ? sketch.points[l.b] : undefined;
      if (!p || !a || !b) return null;
      // Halfway along the perpendicular from the point to the line.
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy || 1;
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
      const foot = { x: a.x + dx * t, y: a.y + dy * t };
      return { at: { x: (p.x + foot.x) / 2, y: (p.y + foot.y) / 2 }, text: formatSketchDimension(Math.abs(c.value)) };
    }
    case "ordinateX":
    case "ordinateY": {
      const p = e0 === undefined ? undefined : sketch.points[e0];
      const d = e1 === undefined ? undefined : sketch.points[e1];
      if (!p || !d) return null;
      // On the datum's line: an x ordinate where the point's x meets the datum's horizontal, a y ordinate where its y
      // meets the datum's vertical, so the ordinates of one datum line up as a drawing writes them.
      return { at: c.kind === "ordinateX" ? { x: p.x, y: d.y } : { x: d.x, y: p.y }, text: formatSketchDimension(Math.abs(c.value)) };
    }
    case "axisAngle": {
      const l = e0 === undefined ? undefined : sketch.segments[e0];
      const a = l?.type === "line" ? sketch.points[l.a] : undefined;
      const b = l?.type === "line" ? sketch.points[l.b] : undefined;
      if (!a || !b) return null;
      return { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, text: `∠${formatSketchDimension((c.value * 180) / Math.PI)}°` };
    }
    case "chamferDistance": {
      const at = chamferDimensionCorner(sketch, e0, e1);
      const ch = e0 === undefined ? undefined : sketch.segments[e0];
      const end = ch?.type === "line" ? sketch.points[ch.a === at?.startId ? ch.b : ch.a] : undefined;
      if (!at || !end) return null;
      // Its distance and its angle to the line it cuts back, as a drawing writes a chamfer ("2 × 45°").
      const ux = at.corner.x - at.start.x, uy = at.corner.y - at.start.y, vx = end.x - at.start.x, vy = end.y - at.start.y;
      const angle = Math.acos(Math.min(1, Math.abs(ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1)));
      return {
        at: { x: (at.start.x + at.corner.x) / 2, y: (at.start.y + at.corner.y) / 2 },
        text: `${formatSketchDimension(Math.abs(c.value))} × ${formatSketchDimension((angle * 180) / Math.PI)}°`,
      };
    }
    case "conicRho": {
      const seg = e0 === undefined ? undefined : sketch.segments[e0];
      if (seg?.type !== "spline" || seg.points.length !== 3) return null;
      // At the conic's shoulder: rho of the way from its chord's middle to its apex.
      const [a, m, b] = seg.points.map((id) => sketch.points[id]);
      if (!a || !m || !b) return null;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return { at: { x: mid.x + (m.x - mid.x) * c.value, y: mid.y + (m.y - mid.y) * c.value }, text: `rho ${formatSketchDimension(c.value)}` };
    }
    case "arcLength": {
      const seg = e0 === undefined ? undefined : sketch.segments[e0];
      if (seg?.type !== "arc") return null;
      const ctr = sketch.points[seg.center];
      const st = sketch.points[seg.start];
      const en = sketch.points[seg.end];
      if (!ctr || !st || !en) return null;
      // On the arc's middle, outside it: the length is read along the curve.
      let sweep = Math.atan2(en.y - ctr.y, en.x - ctr.x) - Math.atan2(st.y - ctr.y, st.x - ctr.x);
      while (sweep <= 0) sweep += 2 * Math.PI;
      const mid = Math.atan2(st.y - ctr.y, st.x - ctr.x) + sweep / 2;
      const r = seg.radius * 1.15;
      return { at: { x: ctr.x + Math.cos(mid) * r, y: ctr.y + Math.sin(mid) * r }, text: `⌒${formatSketchDimension(c.value)}` };
    }
    case "angle": {
      const l1 = e0 === undefined ? undefined : sketch.segments[e0];
      if (!l1 || l1.type !== "line") return null;
      const a = sketch.points[l1.a];
      const b = sketch.points[l1.b];
      if (!a || !b) return null;
      return {
        at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        text: `${formatSketchDimension((c.value * 180) / Math.PI)}°`,
      };
    }
    default:
      return null;
  }
}

/* ── geometric-constraint glyphs ───────────────────────────────────────────────────────────────── */

/**
 * The mark each GEOMETRIC kind is drawn with. Plain ASCII on purpose: a label has to render in the 14
 * standard PDF faces with exact metrics, and ∥ ⊥ ⦿ are not in them — a glyph that falls back to a box
 * is a mark that says nothing.
 */
const GLYPH: Partial<Record<SketchConstraint["kind"], string>> = {
  coincident: "C",
  horizontal: "H",
  vertical: "V",
  parallel: "//",
  perpendicular: "L",
  tangent: "T",
  equal: "=",
  pointOnLine: "o",
  midpoint: "M",
  pointOnCircle: "o",
  symmetric: "S",
  concentric: "O",
  collinear: "--",
};

/** A GEOMETRIC constraint's mark and where it goes, or null (a dimension, or nothing left to mark). */
export function sketchConstraintGlyph(sketch: Sketch, c: SketchConstraint): { at: Vec2; text: string } | null {
  if (c.value != null) return null;
  const text = GLYPH[c.kind];
  const at = glyphAnchor(sketch, c);
  return text && at ? { at, text } : null;
}

/** Where a geometric constraint's glyph goes: its first segment's middle sample, or its first point. */
function glyphAnchor(sketch: Sketch, c: SketchConstraint): Vec2 | null {
  for (const id of c.entities) {
    if (sketch.segments[id]) {
      const samples = sketchSegmentSamples(sketch, id);
      const mid = samples[Math.floor(samples.length / 2)];
      if (mid) return mid;
    }
  }
  for (const id of c.entities) {
    const p = sketch.points[id];
    if (p) return { x: p.x, y: p.y };
  }
  return null;
}

/* ── the scene ─────────────────────────────────────────────────────────────────────────────────── */

export interface SketchSceneStyle {
  /** Profile geometry. */
  real: Rgba;
  /** Construction (reference) geometry: drawn dashed as well as in this colour. */
  construction: Rgba;
  /** Geometry the MODEL generated (a live projection's output: `from` is set). */
  derived: Rgba;
  /** A point whose position a mount decides (app-3d-design's pinned points). */
  pinned: Rgba;
  glyph: Rgba;
  dimension: Rgba;
}

const hex = (n: number, a = 1): Rgba => [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a];

/** The 3D editor's sketch colours, so a sketch reads as the same object in either view. */
export const SKETCH_SCENE_STYLE: SketchSceneStyle = {
  real: hex(0x38bdf8),
  construction: hex(0x64748b),
  derived: hex(0xff8c42),
  pinned: hex(0xffab40),
  glyph: hex(0x94a3b8),
  dimension: hex(0xe2e8f0),
};

export interface SketchSceneOptions {
  /** What one sketch unit means. Default `mm`, the CAD sketch's length unit. */
  unit?: SceneUnit;
  /** Stroke width in sketch units. Default 0.25. */
  strokeWidth?: number;
  /** Label height in sketch units. Default 2.5 (ISO lettering). */
  textSize?: number;
  /** Draw a glyph for each geometric constraint. Default true. */
  glyphs?: boolean;
  /** Write the value of each dimensional constraint. Default true. */
  dimensions?: boolean;
  /**
   * Points to draw a marker at (pinned points, in app-3d-design) — the builder cannot know which points
   * a mount decides, since that is an extension of the sketch. Default none.
   */
  markPoints?: ReadonlySet<SketchId>;
  style?: SketchSceneStyle;
  font?: FontIdentity;
  /** Metrics for label layout. Omit for the deterministic built-in (AFM) provider. */
  metrics?: FontMetricsProvider;
  /** Empty space around the drawing, in sketch units. Default twice the text size. */
  margin?: number;
}

export interface SketchScene {
  scene: Scene2D;
  /** What the sketch holds that the scene does not, each naming the entity (`nodeId`). */
  degradations: Degradation[];
}

const LABEL_FONT: FontIdentity = { family: "Helvetica", weight: 400, style: "normal" };
const KAPPA = 0.5522847498307936;

/** Sketch (Y up) to scene (Y down). */
const toScene = (p: Vec2): Vec2 => ({ x: p.x, y: -p.y });

function polylinePath(pts: readonly Vec2[]): Path {
  const [first, ...rest] = pts.map(toScene);
  return { subpaths: first ? [{ start: first, segments: rest.map((to) => ({ to })) }] : [] };
}

/** A circle of radius `r` about `c` (scene space) as four exact-to-1e-4 cubic quarter arcs. */
function discPath(c: Vec2, r: number): Path {
  const k = r * KAPPA;
  return {
    subpaths: [
      {
        start: { x: c.x + r, y: c.y },
        segments: [
          { c1: { x: c.x + r, y: c.y + k }, c2: { x: c.x + k, y: c.y + r }, to: { x: c.x, y: c.y + r } },
          { c1: { x: c.x - k, y: c.y + r }, c2: { x: c.x - r, y: c.y + k }, to: { x: c.x - r, y: c.y } },
          { c1: { x: c.x - r, y: c.y - k }, c2: { x: c.x - k, y: c.y - r }, to: { x: c.x, y: c.y - r } },
          { c1: { x: c.x + k, y: c.y - r }, c2: { x: c.x + r, y: c.y - k }, to: { x: c.x + r, y: c.y } },
        ],
        closed: true,
      },
    ],
  };
}

function segmentColour(seg: SketchSegment, style: SketchSceneStyle): Rgba {
  if (seg.construction) return style.construction;
  return seg.from != null ? style.derived : style.real;
}

/**
 * The sketch as a `Scene2D`: its geometry (profile, construction dashed, model-generated), markers at
 * `markPoints`, a glyph per geometric constraint and the value of every dimension. Every node carries
 * the sketch entity it came from (`source.node`), so a hit on the drawing resolves to the entity.
 * Reference (driven) dimensions are written in parentheses, the drafting convention for a value that
 * is measured rather than imposed.
 */
export function sketchToScene2D(sketch: Sketch, options: SketchSceneOptions = {}): SketchScene {
  const style = options.style ?? SKETCH_SCENE_STYLE;
  const width = options.strokeWidth ?? 0.25;
  const textSize = options.textSize ?? 2.5;
  const margin = options.margin ?? textSize * 2;
  const degradations: Degradation[] = [];
  const extent: Vec2[] = [];

  const geometry: SceneNode[] = [];
  for (const id of sketch.segmentOrder) {
    const seg = sketch.segments[id];
    if (!seg) {
      degradations.push({
        code: "sketch-segment-missing",
        detail: `segmentOrder lists "${id}", which has no record`,
        severity: "dropped",
        nodeId: id,
      });
      continue;
    }
    const samples = sketchSegmentSamples(sketch, id);
    if (samples.length < 2) {
      degradations.push({
        code: "sketch-segment-unresolved",
        detail: `${seg.type} "${id}" names a point the sketch does not have`,
        severity: "dropped",
        nodeId: id,
      });
      continue;
    }
    extent.push(...samples);
    const stroke: Stroke = {
      paint: solid(segmentColour(seg, style)),
      width,
      cap: "round",
      join: "round",
      ...(seg.construction ? { dash: [width * 6, width * 4] } : {}),
    };
    geometry.push(
      pathNode(`seg:${id}`, polylinePath(samples), {
        stroke,
        source: { domain: "sketch", node: id },
        label: seg.construction ? `${seg.type} (construction)` : seg.type,
      }),
    );
  }

  const markers: SceneNode[] = [];
  for (const id of options.markPoints ?? []) {
    const p = sketch.points[id];
    if (!p) continue;
    extent.push({ x: p.x, y: p.y });
    markers.push(
      pathNode(`pt:${id}`, discPath(toScene(p), width * 3), {
        fill: solid(style.pinned),
        source: { domain: "sketch", node: id },
      }),
    );
  }

  const label = (nodeId: string, entity: SketchId, text: string, at: Vec2, colour: Rgba, size: number): SceneNode => {
    const block: TextBlock = {
      runs: [{ text, style: { font: options.font ?? LABEL_FONT, sizePx: size, lineHeight: 1.2, color: colour } }],
      align: "start",
      direction: "ltr",
      verticalAlign: "middle",
      overflow: "visible",
    };
    const layout = layoutText(block, options.metrics ? { provider: options.metrics } : {});
    const s = toScene(at);
    extent.push(at);
    return textNode(nodeId, layout, { x: s.x - layout.width / 2, y: s.y - layout.height / 2 }, {
      fill: solid(colour),
      label: text,
      source: { domain: "sketch", node: entity },
    });
  };

  const glyphs: SceneNode[] = [];
  const dimensions: SceneNode[] = [];
  for (const cid of sketch.constraintOrder) {
    const c = sketch.constraints[cid];
    if (!c) continue;
    if (c.value != null) {
      if (options.dimensions === false) continue;
      const dim = sketchDimensionLabel(sketch, c);
      if (!dim) {
        degradations.push({
          code: "sketch-dimension-unplaced",
          detail: `${c.kind} "${cid}" has no entity to write its value beside`,
          severity: "dropped",
          nodeId: cid,
        });
        continue;
      }
      dimensions.push(label(`dim:${cid}`, cid, dim.text, dim.at, style.dimension, textSize));
      continue;
    }
    if (options.glyphs === false) continue;
    const glyph = sketchConstraintGlyph(sketch, c);
    const mark = glyph?.text;
    const at = glyph?.at;
    if (!mark || !at) {
      degradations.push({
        code: "sketch-glyph-unplaced",
        detail: `${c.kind} "${cid}" has no entity to mark`,
        severity: "dropped",
        nodeId: cid,
      });
      continue;
    }
    glyphs.push(label(`glyph:${cid}`, cid, mark, at, style.glyph, textSize * 0.6));
  }

  return {
    scene: {
      bounds: boundsOf(extent.map(toScene), margin),
      unit: options.unit ?? "mm",
      source: { domain: "sketch" },
      nodes: [
        group("geometry", geometry),
        group("points", markers),
        group("glyphs", glyphs),
        group("dimensions", dimensions),
      ],
    },
    degradations,
  };
}

function boundsOf(pts: readonly Vec2[], margin: number): Rect {
  if (pts.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0 - margin, y: y0 - margin, width: x1 - x0 + 2 * margin, height: y1 - y0 + 2 * margin };
}

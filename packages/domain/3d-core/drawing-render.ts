/**
 * DRAW A SHEET: a `DrawingSheet` (./drawing-sheet.ts), the rebuilt document and its observation → the lines and the
 * text of the drawing, in sheet millimetres.
 *
 * Pure: no kernel, no DOM. It takes what a rebuild already answered: the observation (each body's exact edges as
 * polylines, its circles as centre, normal and radius, its bounds and its mass) and the body meshes (the triangles
 * that hide an edge). So the same code draws a sheet in the 3D service, on a host and in a test.
 *
 * How each thing is found:
 *   edges        the body's own edges, projected. A seam (an edge that only one face has) is not an edge of the
 *                solid and is left out.
 *   silhouettes  where a curved face turns away from the viewer. They are no edge of the solid, so they come from
 *                the mesh: a mesh edge between a triangle that faces the viewer and one that does not, across a
 *                smooth bend. They are as fine as the tessellation.
 *   hidden       a piece of an edge is hidden when triangles of the shown bodies lie between it and the viewer on
 *                both of its sides. An edge under an outline (a plate's back edge under its front edge) has
 *                nothing on one side: it is drawn solid, where the outline is.
 *   sections     the meshes and the edges are clipped to the side of the cutting plane that stays. The cut face is
 *                where the triangles cross the plane; it hides what is behind it and is hatched (even–odd).
 *   details      the lines of the view they enlarge, about the detail's centre, clipped to its circle.
 *   dimensions   measured here, on the rebuilt geometry: each view's overall size from the bodies' bounds; each
 *                hole from the circles on its axis; each round from the arcs of under half a turn that face the
 *                view; the document's own dimensions (`annotations`) from their anchors, each found again on the
 *                rebuilt body it was put on.
 *
 * The frame of the views is the viewport's (Z up, `standardViews.ts` in the 3D editor): the front view stands on the −Y
 * side with +Z up, the top view looks down from +Z with +Y up, the right view stands on the +X side with +Z up.
 *
 * A sheet is drawn in two passes: each view about its own centre first, so its extent (with its dimensions and
 * labels) is known; then each view in its place. A view that crosses the frame or the title block is a warning.
 */
import type { Anchor, Annotation } from "./annotations";
import { anchorPoint, annotationAnchorPoint, annotationText, GDT_CHARACTERISTICS } from "./annotations";
import { toleranceSuffix } from "./tolerances";
import { sheetViewProblems, type DrawingSection, type DrawingSheet, type DrawingViewName, type DrawingViewSpec } from "./drawing-sheet";
import { bodyMetaOf, findMaterial, type EngineeringMaterial } from "./engineering";
import { checkBodies, selects } from "./design-checks";
import type { BodyObservation, DocumentObservation, HoleObservation } from "./observation";
import type { ThreeDDocument } from "./types";

type V3 = [number, number, number];
type V2 = [number, number];

/** The triangles of one body, as a rebuild meshes it: flat `[x, y, z, …]` positions and triangle indices. */
export interface SheetMesh {
  id: string;
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

export type SheetLineKind = "visible" | "hidden" | "center" | "dimension" | "frame" | "thin" | "hatch" | "arrow";

/** A polyline on the sheet, millimetres from its lower left corner, y up. An `arrow` is a filled triangle. */
export interface SheetLine {
  kind: SheetLineKind;
  points: V2[];
  /** The view it belongs to (absent: the sheet's frame and title block). */
  view?: string;
}

/** A line of text on the sheet. `at` is its baseline's start, middle or end, by `anchor`. */
export interface SheetText {
  kind: "dimension" | "title" | "label" | "value" | "note";
  at: V2;
  text: string;
  /** Capital height, mm. */
  height: number;
  anchor: "start" | "middle" | "end";
  /** Counter-clockwise turn of the baseline, degrees. */
  rotate?: number;
  view?: string;
}

/** One dimension the sheet shows, as a value: what a reader checks against the model. */
export interface SheetDimension {
  view: string;
  /** `location`: one hole's tag and its place in the hole table. `notes` is the view of the sheet's general notes. */
  kind: "overall" | "hole" | "location" | "linear" | "radial" | "angular" | "note" | "frame" | "datum" | "finish" | "round" | "balloon";
  /** The measured value: mm for a length or a diameter, degrees for an angle. Absent for a note. */
  value?: number;
  text: string;
  /** The annotation, the hole features (comma separated) or the chamfers it came from, when it has any. */
  of?: string;
  /** A hole's place from the view's datum corner (its lower left): across and up the view. @unit mm */
  at?: [number, number];
  /** How many equal holes one callout stands for. */
  count?: number;
}

/**
 * A view as drawn: where it is and at what scale, and how a point of the sheet goes back into the model. A sheet
 * point `q` is the model point `centre + (q − at) / scale` across and up the view's `basis`
 * (`./drawing-pick.ts`). A detail draws only within `clip` of `at` (sheet mm); a section's material on the
 * +normal side of its plane is cut away.
 */
export interface SheetView {
  id: string;
  view: DrawingViewName;
  at: V2;
  scale: number;
  width: number;
  height: number;
  visible: number;
  hidden: number;
  basis: ViewBasis;
  /** The view's own point (model mm across and up its basis) that is drawn at `at`. */
  centre: V2;
  clip?: number;
  section?: { point: V3; normal: V3 };
}

/** A drawn sheet: its lines and text in sheet millimetres, and what it measured. */
export interface SheetScene {
  id: string;
  /** @unit mm */
  width: number;
  /** @unit mm */
  height: number;
  lines: SheetLine[];
  texts: SheetText[];
  views: SheetView[];
  dimensions: SheetDimension[];
  /** What the title block says, by its field. */
  title: Record<string, string>;
  /** What the sheet could not show as declared (views that do not fit, a dimension with no view). */
  warnings: string[];
  /**
   * Further sheets of the same size, each with its frame and title block: the rows of the hole table that do not fit
   * beside the views (the table takes at most a third of the sheet's width, so the views keep their room).
   */
  continued?: SheetScene[];
}

/** ISO 216 sheets, landscape, mm. */
export const SHEET_SIZES: Record<DrawingSheet["size"], V2> = {
  A4: [297, 210],
  A3: [420, 297],
  A2: [594, 420],
  A1: [841, 594],
  A0: [1189, 841],
  // ANSI/ASME Y14.1, landscape: 11 × 8.5, 17 × 11, 22 × 17, 34 × 22 and 44 × 34 inches.
  "ANSI A": [279.4, 215.9],
  "ANSI B": [431.8, 279.4],
  "ANSI C": [558.8, 431.8],
  "ANSI D": [863.6, 558.8],
  "ANSI E": [1117.6, 863.6],
};

/** ISO 5455 scales, largest first. */
export const ISO_SCALES: readonly number[] = [50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const times = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** A view named by the side of the model the viewer stands on. */
export type StandardView = Exclude<DrawingViewName, "section" | "detail">;

/** The six orthographic views: the ones that look along an axis, so the only ones a hole can be called out in. */
const STANDARD_VIEWS: readonly StandardView[] = ["front", "back", "right", "left", "top", "bottom"];

/** Where the viewer stands and which way is up, for each standard view. */
export const VIEW_FRAMES: Record<StandardView, { toViewer: V3; up: V3 }> = {
  front: { toViewer: [0, -1, 0], up: [0, 0, 1] },
  back: { toViewer: [0, 1, 0], up: [0, 0, 1] },
  right: { toViewer: [1, 0, 0], up: [0, 0, 1] },
  left: { toViewer: [-1, 0, 0], up: [0, 0, 1] },
  top: { toViewer: [0, 0, 1], up: [0, 1, 0] },
  bottom: { toViewer: [0, 0, -1], up: [0, -1, 0] },
  iso: { toViewer: unit([1, -1, 1]), up: [0, 0, 1] },
};

/** A view's projection: a point's place across (x) and up (y) in the view, and how near the viewer it is. */
export interface ViewBasis {
  right: V3;
  up: V3;
  toViewer: V3;
}
const basisOf = (toViewer: V3, up: V3): ViewBasis => {
  const t = unit(toViewer);
  const right = unit(cross(up, t));
  return { right, up: cross(t, right), toViewer: t };
};
export function viewBasis(view: StandardView): ViewBasis {
  const f = VIEW_FRAMES[view];
  return basisOf(f.toViewer, f.up);
}
/** A section's projection: the viewer on the +normal side; up +Z, or as in the top or bottom view when the normal is within 25° of ±Z. */
export function sectionBasis(normal: V3): ViewBasis {
  const n = unit(normal);
  const up: V3 = Math.abs(n[2]) > Math.cos((25 * Math.PI) / 180) ? (n[2] > 0 ? [0, 1, 0] : [0, -1, 0]) : [0, 0, 1];
  return basisOf(n, up);
}
const project = (b: ViewBasis, p: V3): V3 => [dot(p, b.right), dot(p, b.up), dot(p, b.toViewer)];

// ── hidden lines ────────────────────────────────────────────────────────────────────────────────────────────

interface Tri {
  a: V3;
  b: V3;
  c: V3;
}

/** The projected triangles in a grid over the view, so a point asks only the triangles above it. */
class Occluders {
  private readonly cells = new Map<number, Tri[]>();
  private readonly min: V2 = [Infinity, Infinity];
  private size = 1;
  private nx = 1;
  constructor(tris: Tri[]) {
    const max: V2 = [-Infinity, -Infinity];
    for (const t of tris)
      for (const p of [t.a, t.b, t.c])
        for (const k of [0, 1] as const) {
          this.min[k] = Math.min(this.min[k], p[k]);
          max[k] = Math.max(max[k], p[k]);
        }
    if (!tris.length) return;
    const span = Math.max(max[0] - this.min[0], max[1] - this.min[1], 1e-9);
    const n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(tris.length))));
    this.size = span / n;
    this.nx = n + 2;
    for (const t of tris) {
      const x0 = this.cell(Math.min(t.a[0], t.b[0], t.c[0]), 0), x1 = this.cell(Math.max(t.a[0], t.b[0], t.c[0]), 0);
      const y0 = this.cell(Math.min(t.a[1], t.b[1], t.c[1]), 1), y1 = this.cell(Math.max(t.a[1], t.b[1], t.c[1]), 1);
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          const key = y * this.nx + x;
          const list = this.cells.get(key);
          if (list) list.push(t);
          else this.cells.set(key, [t]);
        }
    }
  }
  private cell(v: number, k: 0 | 1): number {
    return Math.max(0, Math.min(this.nx - 1, Math.floor((v - this.min[k]) / this.size)));
  }
  /** Whether a triangle lies between the point and the viewer, by more than `eps`. */
  hides(p: V3, eps: number): boolean {
    for (const t of this.cells.get(this.cell(p[1], 1) * this.nx + this.cell(p[0], 0)) ?? []) {
      const d = (t.b[1] - t.c[1]) * (t.a[0] - t.c[0]) + (t.c[0] - t.b[0]) * (t.a[1] - t.c[1]);
      if (Math.abs(d) < 1e-12) continue;
      const u = ((t.b[1] - t.c[1]) * (p[0] - t.c[0]) + (t.c[0] - t.b[0]) * (p[1] - t.c[1])) / d;
      const v = ((t.c[1] - t.a[1]) * (p[0] - t.c[0]) + (t.a[0] - t.c[0]) * (p[1] - t.c[1])) / d;
      const w = 1 - u - v;
      if (u < -1e-9 || v < -1e-9 || w < -1e-9) continue;
      // A triangle that holds the point itself (the faces an edge lies between) is as near as the point, not nearer.
      if (u * t.a[2] + v * t.b[2] + w * t.c[2] > p[2] + eps) return true;
    }
    return false;
  }
}

/** Whether a point is inside the region that segments bound, by the even–odd rule. */
function insideSegments(segs: readonly [V2, V2][], p: V2): boolean {
  let odd = false;
  for (const [a, b] of segs)
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) odd = !odd;
  return odd;
}

/** The 3D polylines a view draws for one body: its edges without seams, and its silhouettes in this view. */
function bodyCurves(body: BodyObservation, mesh: SheetMesh | undefined, basis: ViewBasis): V3[][] {
  const out: V3[][] = [];
  // An edge of a solid lies between two faces. An edge that only one face has is the seam of a closed surface.
  const faces = new Map<number, number>();
  let adjacency = false;
  for (const f of body.faces)
    // A face lists its seam twice (once each way round): the count is of faces, not of mentions.
    for (const e of new Set(f.edges ?? [])) {
      adjacency = true;
      faces.set(e, (faces.get(e) ?? 0) + 1);
    }
  for (const e of body.edges) {
    if (adjacency && (faces.get(e.index) ?? 0) < 2) continue;
    const pts: V3[] = [];
    for (let i = 0; i + 2 < e.polyline.length; i += 3) pts.push([e.polyline[i]!, e.polyline[i + 1]!, e.polyline[i + 2]!]);
    if (pts.length >= 2) out.push(pts);
  }
  if (!mesh) return out;
  // Silhouettes: mesh edges where the surface turns away from the viewer across a smooth bend (under 40°).
  const P = mesh.positions, I = mesh.indices;
  const at = (i: number): V3 => [P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!];
  const edges = new Map<string, { a: V3; b: V3; normals: V3[] }>();
  for (let t = 0; t + 2 < I.length; t += 3) {
    const v = [at(I[t]!), at(I[t + 1]!), at(I[t + 2]!)] as const;
    const n = cross(sub(v[1], v[0]), sub(v[2], v[0]));
    if (len(n) < 1e-12) continue;
    const normal = unit(n);
    for (let k = 0; k < 3; k++) {
      const a = v[k]!, b = v[(k + 1) % 3]!;
      const ka = key3(a), kb = key3(b);
      const id = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const e = edges.get(id);
      if (e) e.normals.push(normal);
      else edges.set(id, { a, b, normals: [normal] });
    }
  }
  const smooth = Math.cos((40 * Math.PI) / 180);
  for (const e of edges.values()) {
    if (e.normals.length !== 2) continue;
    // A facet seen exactly edge on counts as facing the viewer, so the bend on one side of it is the silhouette.
    const faces0 = dot(e.normals[0]!, basis.toViewer) >= -1e-9, faces1 = dot(e.normals[1]!, basis.toViewer) >= -1e-9;
    if (faces0 !== faces1 && dot(e.normals[0]!, e.normals[1]!) > smooth) out.push([e.a, e.b]);
  }
  return out;
}
const key3 = (p: V3) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;

interface ViewDrawing {
  /** Polylines in the view's own millimetres (model scale), each visible or hidden. */
  lines: { hidden: boolean; points: V2[] }[];
  min: V2;
  max: V2;
}

/** A section's cut face as a view sees it: its outline's pieces, and how near the viewer it is. */
export interface SectionCap {
  segments: [V2, V2][];
  depth: number;
}

/**
 * One view of the bodies: every edge and silhouette, cut into its visible and its hidden pieces. A section's cut face
 * (`cap`) hides what lies behind it too.
 */
export function projectView(bodies: BodyObservation[], meshes: SheetMesh[], basis: ViewBasis, hiddenLines: boolean, cap?: SectionCap): ViewDrawing {
  const tris: Tri[] = [];
  for (const m of meshes) {
    const P = m.positions, I = m.indices;
    const at = (i: number): V3 => project(basis, [P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!]);
    for (let t = 0; t + 2 < I.length; t += 3) tris.push({ a: at(I[t]!), b: at(I[t + 1]!), c: at(I[t + 2]!) });
  }
  const occluders = new Occluders(tris);
  const min: V2 = [Infinity, Infinity], max: V2 = [-Infinity, -Infinity];
  const curves: V3[][] = [];
  for (const body of bodies)
    for (const curve of bodyCurves(body, meshes.find((m) => m.id === body.id), basis)) {
      const pts = curve.map((p) => project(basis, p));
      for (const p of pts)
        for (const k of [0, 1] as const) {
          min[k] = Math.min(min[k], p[k]);
          max[k] = Math.max(max[k], p[k]);
        }
      curves.push(pts);
    }
  if (!curves.length) return { lines: [], min: [0, 0], max: [0, 0] };
  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1]) || 1;
  // A piece is tested beside its middle, on both sides: it is hidden when a nearer triangle covers both. An outline
  // or a silhouette has nothing on one side, so the faces that meet at it never hide it. The depth tolerance is
  // above the tessellation's own error on a curved face.
  const step = diagonal / 300, eps = diagonal * 2e-3, beside = diagonal * 1e-4;
  const hides = (p: V3) => occluders.hides(p, eps) || (!!cap && p[2] < cap.depth - eps && insideSegments(cap.segments, [p[0], p[1]]));
  const lines: ViewDrawing["lines"] = [];
  for (const pts of curves) {
    let run: { hidden: boolean; points: V2[] } | null = null;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!, b = pts[i + 1]!;
      const flat = Math.hypot(b[0] - a[0], b[1] - a[1]);
      // An edge seen end on is a point: it draws nothing.
      if (flat < 1e-9) continue;
      const n = Math.max(1, Math.ceil(flat / step));
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n, tm = (t0 + t1) / 2;
        const mid: V3 = [a[0] + (b[0] - a[0]) * tm, a[1] + (b[1] - a[1]) * tm, a[2] + (b[2] - a[2]) * tm];
        const nx = (-(b[1] - a[1]) / flat) * beside, ny = ((b[0] - a[0]) / flat) * beside;
        const hidden = hides([mid[0] + nx, mid[1] + ny, mid[2]]) && hides([mid[0] - nx, mid[1] - ny, mid[2]]);
        const p0: V2 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
        const p1: V2 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
        if (run && run.hidden === hidden) {
          // Along one straight piece of the curve the run only grows: its last point moves.
          if (k > 0 && run.points.length >= 2) run.points[run.points.length - 1] = p1;
          else run.points.push(p1);
        } else {
          if (run) lines.push(run);
          run = { hidden, points: [p0, p1] };
        }
      }
    }
    if (run) lines.push(run);
  }
  return { lines: dropRepeatedSegments(hiddenLines ? lines : lines.filter((l) => !l.hidden), diagonal * 1e-6), min, max };
}

/**
 * An edge that is also an outline or a silhouette is found twice, once per curve. A segment with the same two ends as
 * an earlier one is dropped (a visible one wins over a hidden one), and segments on one line that overlap — the same
 * edge split at different points by two curves — are merged, so a DXF holds each piece of each line once.
 */
export function dropRepeatedSegments(lines: ViewDrawing["lines"], tol: number): ViewDrawing["lines"] {
  const q = (p: V2) => `${Math.round(p[0] / tol)},${Math.round(p[1] / tol)}`;
  // The exact duplicates go first (a visible one wins over a hidden one). What is left is merged per line: each
  // segment becomes an interval on the line it lies on (its endpoints' projections along the line's unit
  // direction), overlapping intervals of one hiddenness become one, and a hidden interval is cut where a visible
  // one covers it.
  const segs: { a: V2; b: V2; hidden: boolean }[] = [];
  const seen = new Set<string>();
  for (const line of [...lines.filter((l) => !l.hidden), ...lines.filter((l) => l.hidden)]) {
    for (let i = 0; i + 1 < line.points.length; i++) {
      const a = line.points[i]!, b = line.points[i + 1]!;
      const [ka, kb] = [q(a), q(b)];
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(key)) continue;
      seen.add(key);
      segs.push({ a, b, hidden: line.hidden });
    }
  }
  type Piece = { t0: number; t1: number };
  type Line = { d: V2; at: V2; visible: Piece[]; hidden: Piece[] };
  const lines_ = new Map<string, Line>();
  for (const seg of segs) {
    const len = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]);
    if (!(len > tol)) continue; // a point, or shorter than the drawing's own tolerance
    let d: V2 = [(seg.b[0] - seg.a[0]) / len, (seg.b[1] - seg.a[1]) / len];
    // The direction's sign is fixed, so both ends of one segment — and both drawings of one line, whatever their
    // own directions — name the same line.
    let a = seg.a, b = seg.b;
    if (d[0] < -1e-12 || (Math.abs(d[0]) <= 1e-12 && d[1] < 0)) {
      d = [-d[0], -d[1]];
      a = seg.b;
      b = seg.a;
    }
    const n: V2 = [d[1], -d[0]];
    const key = `${q(n)}|${q([n[0] * a[0] + n[1] * a[1], 0])}`;
    let line = lines_.get(key);
    if (!line) {
      line = { d, at: a, visible: [], hidden: [] };
      lines_.set(key, line);
    }
    const t = (p: V2) => p[0] * line!.d[0] + p[1] * line!.d[1] - (line!.d[0] * line!.at[0] + line!.d[1] * line!.at[1]);
    (seg.hidden ? line.hidden : line.visible).push({ t0: t(a), t1: t(b) });
  }
  // Overlapping intervals of one list become one, along the line they lie on.
  const union = (pieces: Piece[]): [number, number][] => {
    const sorted = pieces.map((p) => [Math.min(p.t0, p.t1), Math.max(p.t0, p.t1)] as [number, number]).sort((x, y) => x[0] - y[0]);
    const out: [number, number][] = [];
    for (const [lo, hi] of sorted) {
      const last = out[out.length - 1];
      if (last && lo <= last[1] + tol) last[1] = Math.max(last[1], hi);
      else out.push([lo, hi]);
    }
    return out;
  };
  const out: ViewDrawing["lines"] = [];
  for (const { d, at, visible, hidden } of lines_.values()) {
    const point = (t: number): V2 => [at[0] + d[0] * t, at[1] + d[1] * t];
    // One run per stretch of the line: consecutive intervals are chained, as the segments it was fed were.
    const place = (intervals: [number, number][], was: boolean) => {
      let run: V2[] | null = null;
      for (const [lo, hi] of intervals) {
        const a = point(lo), b = point(hi);
        if (run && Math.hypot(a[0] - run[run.length - 1]![0], a[1] - run[run.length - 1]![1]) <= tol) run.push(b);
        else {
          run = [a, b];
          out.push({ hidden: was, points: run });
        }
      }
    };
    // A piece is hidden or not as a whole, so the two hiddennesses are merged each on its own: the view judged
    // each piece's hiddenness, and this pass only removes lines drawn twice.
    place(union(visible), false);
    place(union(hidden), true);
  }
  return out;
}

// ── sections ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The bodies cut by a plane: their meshes and edges on the side that stays (behind the plane, as the viewer on the
 * +normal side sees it), and the cut face's outline, as segments where the triangles cross the plane. The segments
 * are also kept per body, so each body's cut face is hatched on its own (ISO 128-50: adjacent parts of an assembly are
 * told apart by the hatch's direction, and two bodies that overlap would cancel each other's outline read as one).
 */
function cutBodies(bodies: BodyObservation[], meshes: SheetMesh[], point: V3, normal: V3): { bodies: BodyObservation[]; meshes: SheetMesh[]; segments: [V3, V3][]; areas: { body: string; segments: [V3, V3][] }[] } {
  const n = unit(normal);
  const side = (p: V3) => dot(sub(p, point), n);
  // A point on the plane stays. Each vertex is on one side only, so two triangles that share an edge agree on it.
  const stays = (p: V3) => side(p) <= 0;
  // The crossing of an edge is computed from its ends in one order, so two triangles that share the edge get one point.
  const crossing = (p: V3, q: V3): V3 => {
    const [a, b] = key3(p) < key3(q) ? [p, q] : [q, p];
    const sa = side(a), sb = side(b);
    return add(a, times(sub(b, a), sa / (sa - sb)));
  };
  const segments: [V3, V3][] = [];
  const areas: { body: string; segments: [V3, V3][] }[] = [];
  const cutMeshes = meshes.map((m) => {
    const P = m.positions, I = m.indices;
    const at = (i: number): V3 => [P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!];
    const positions: number[] = [], indices: number[] = [], mine: [V3, V3][] = [];
    for (let t = 0; t + 2 < I.length; t += 3) {
      const v = [at(I[t]!), at(I[t + 1]!), at(I[t + 2]!)];
      const kept: V3[] = [], cut: V3[] = [];
      for (let k = 0; k < 3; k++) {
        const a = v[k]!, b = v[(k + 1) % 3]!;
        if (stays(a)) kept.push(a);
        if (stays(a) !== stays(b)) {
          const c = crossing(a, b);
          kept.push(c);
          cut.push(c);
        }
      }
      if (cut.length === 2 && key3(cut[0]!) !== key3(cut[1]!)) {
        segments.push([cut[0]!, cut[1]!]);
        mine.push([cut[0]!, cut[1]!]);
      }
      for (let k = 1; k + 1 < kept.length; k++) {
        const base = positions.length / 3;
        positions.push(...kept[0]!, ...kept[k]!, ...kept[k + 1]!);
        indices.push(base, base + 1, base + 2);
      }
    }
    if (mine.length) areas.push({ body: m.id, segments: mine });
    return { id: m.id, positions, indices };
  });
  const cut = bodies.map((b) => ({
    ...b,
    edges: b.edges.flatMap((e) => {
      const pts: V3[] = [];
      for (let i = 0; i + 2 < e.polyline.length; i += 3) pts.push([e.polyline[i]!, e.polyline[i + 1]!, e.polyline[i + 2]!]);
      const pieces: V3[][] = [];
      let run: V3[] | null = null;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        if (stays(p)) {
          if (!run) {
            run = [];
            if (i > 0) run.push(crossing(pts[i - 1]!, p));
          }
          run.push(p);
        } else if (run) {
          run.push(crossing(run[run.length - 1]!, p));
          pieces.push(run);
          run = null;
        }
      }
      if (run) pieces.push(run);
      return pieces.filter((q) => q.length >= 2).map((q) => ({ ...e, polyline: q.flat() }));
    }),
  }));
  return { bodies: cut, meshes: cutMeshes, segments, areas };
}

/** Segments chained into polylines, end to end. */
function chain(segments: [V2, V2][]): V2[][] {
  const k = (p: V2) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
  const at = new Map<string, number[]>();
  segments.forEach(([a, b], i) => {
    for (const p of [a, b]) at.set(k(p), [...(at.get(k(p)) ?? []), i]);
  });
  const used = new Set<number>();
  const next = (p: V2): V2 | null => {
    for (const i of at.get(k(p)) ?? []) {
      if (used.has(i)) continue;
      used.add(i);
      const [a, b] = segments[i]!;
      return k(a) === k(p) ? b : a;
    }
    return null;
  };
  const out: V2[][] = [];
  segments.forEach(([a, b], i) => {
    if (used.has(i)) return;
    used.add(i);
    const line: V2[] = [a, b];
    for (let p = next(b); p; p = next(line[line.length - 1]!)) line.push(p);
    for (let p = next(a); p; p = next(line[0]!)) line.unshift(p);
    out.push(line);
  });
  return out;
}

/**
 * Hatching of the region that segments bound (even–odd): thin lines along `dir`, a unit vector, `pitch` apart. 45° is
 * ISO 128-50's first direction; the next body of a section is hatched at 135°.
 */
function hatch(segments: readonly [V2, V2][], pitch: number, dir: V2 = [Math.SQRT1_2, Math.SQRT1_2]): [V2, V2][] {
  const [dx, dy] = dir;
  const along = (p: V2) => p[0] * dx + p[1] * dy, across = (p: V2) => p[0] * dy - p[1] * dx;
  let lo = Infinity, hi = -Infinity;
  for (const seg of segments)
    for (const p of seg) {
      lo = Math.min(lo, across(p));
      hi = Math.max(hi, across(p));
    }
  const out: [V2, V2][] = [];
  if (!segments.length || (hi - lo) / pitch > 1e5) return out;
  // Half a pitch off the origin, so a scanline never runs through a vertex the plane's grid puts on whole numbers.
  for (let k = Math.floor(lo / pitch - 0.5); (k + 0.5) * pitch <= hi; k++) {
    const c = (k + 0.5) * pitch;
    const ts: number[] = [];
    for (const [a, b] of segments) {
      const ca = across(a), cb = across(b);
      if (ca <= c !== cb <= c) ts.push(along(a) + ((along(b) - along(a)) * (c - ca)) / (cb - ca));
    }
    ts.sort((x, y) => x - y);
    const point = (t: number): V2 => [t * dx + c * dy, t * dy - c * dx];
    for (let i = 0; i + 1 < ts.length; i += 2) out.push([point(ts[i]!), point(ts[i + 1]!)]);
  }
  return out;
}

/** The pieces of a polyline inside a circle. */
function clipToCircle(points: V2[], c: V2, r: number): V2[][] {
  const out: V2[][] = [];
  let run: V2[] | null = null;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!, b = points[i + 1]!;
    const d: V2 = [b[0] - a[0], b[1] - a[1]], f: V2 = [a[0] - c[0], a[1] - c[1]];
    const A = d[0] * d[0] + d[1] * d[1], B = f[0] * d[0] + f[1] * d[1], C = f[0] * f[0] + f[1] * f[1] - r * r;
    const disc = B * B - A * C;
    if (A < 1e-18 || disc <= 0) {
      if (run) out.push(run);
      run = null;
      continue;
    }
    const lo = Math.max(0, (-B - Math.sqrt(disc)) / A), hi = Math.min(1, (-B + Math.sqrt(disc)) / A);
    if (lo >= hi) {
      if (run) out.push(run);
      run = null;
      continue;
    }
    const p0: V2 = [a[0] + d[0] * lo, a[1] + d[1] * lo], p1: V2 = [a[0] + d[0] * hi, a[1] + d[1] * hi];
    if (run && lo === 0) run.push(p1);
    else {
      if (run) out.push(run);
      run = [p0, p1];
    }
    if (hi < 1) {
      out.push(run);
      run = null;
    }
  }
  if (run) out.push(run);
  return out;
}

// ── holes ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether a point is inside the solid the meshes bound: a ray from it crosses their triangles an odd number of times. */
function inside(meshes: SheetMesh[], p: V3): boolean {
  // A direction no face of a machined part is likely to be parallel to.
  const d = unit([0.5773, 0.4619, 0.6733]);
  let hits = 0;
  for (const m of meshes) {
    const P = m.positions, I = m.indices;
    const at = (i: number): V3 => [P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!];
    for (let t = 0; t + 2 < I.length; t += 3) {
      const a = at(I[t]!), e1 = sub(at(I[t + 1]!), a), e2 = sub(at(I[t + 2]!), a);
      const h = cross(d, e2), det = dot(e1, h);
      if (Math.abs(det) < 1e-12) continue;
      const s = sub(p, a), u = dot(s, h) / det;
      if (u < 0 || u > 1) continue;
      const q = cross(s, e1), v = dot(d, q) / det;
      if (v < 0 || u + v > 1) continue;
      if (dot(e2, q) / det > 1e-9) hits++;
    }
  }
  return hits % 2 === 1;
}

/** A hole's centre in a view (view millimetres) and the radius its centre lines reach past. */
interface Mark {
  center: V2;
  r: number;
}

/**
 * A round recess no hole feature made (a cylinder cut), read from the round edges on one axis: what one row of the
 * hole table says. Two opposed recesses on one axis are two rows; a recess through, with a wider recess at each end,
 * is the hole with its near head and a row for the far one.
 */
interface CutHole {
  center: V2;
  diameter: number;
  through: boolean;
  /** From the entry face to the bottom. Absent: the recess has one round edge, so its far end is no edge. */
  depth?: number;
  /** A wider recess at the entry: a counterbore (it has a depth) or a countersink (it has none). */
  head?: { diameter: number; depth?: number };
  /** The entry is on the side of the model away from the viewer. */
  farSide: boolean;
}

/** The hole features a view looks along, as marks: each centre, with the hole's widest radius. */
function featureMarks(holes: readonly HoleObservation[], basis: ViewBasis): Mark[] {
  return holes.flatMap((h) =>
    Math.abs(dot(unit(h.axis), basis.toViewer)) < 0.9999 ? [] : h.centres.map((c) => ({ center: project(basis, c).slice(0, 2) as V2, r: Math.max(h.diameter, h.headDiameter ?? 0) / 2 })),
  );
}

/** A round edge on an axis: its radius, its depth along the view, a point of the axis there, and a way off the axis that stays on the edge. */
interface Rim {
  radius: number;
  depth: number;
  centre: V3;
  toward: V3;
  /** How much of a turn the edges at this radius and depth make (2π for a full circle). */
  turn: number;
}
/** A cylindrical wall of a recess, between two rims of its radius. */
interface Bore {
  radius: number;
  near: number;
  far: number;
}

/**
 * The round recesses a view looks down that no hole feature made, one row each (`CutHole`).
 *
 * A rim is a full circle whose plane faces the viewer, or arcs of one circle that make half a turn or more (a pocket
 * whose rim another cut broke into). A rim on a hole feature's axis within 1 mm of its widest radius is that hole's
 * (its wall, its head, an edge break on its rim) and is left out. Between two rims of one radius is a wall when it is
 * void between it and the next smaller radius and solid just outside it. Walls that meet along the axis are one
 * recess; a recess open at neither end is inside the part and is not called out. Its narrowest wall is the drill, a
 * wider wall at an open end its counterbore. A rim past an open end that no wall continues is an edge break when it is
 * at most 1 mm wider than the wall (the depth is from it), else a countersink.
 */
function cutHolesIn(bodies: BodyObservation[], meshes: SheetMesh[], basis: ViewBasis, drilled: readonly Mark[]): CutHole[] {
  const q = (n: number) => Math.round(n * 1e3) / 1e3;
  const n = basis.toViewer, side = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const axes = new Map<string, { center: V2; rims: Map<string, Rim> }>();
  for (const body of bodies)
    for (const e of body.edges) {
      const curve = e.curve;
      if ((curve?.type !== "circle" && curve?.type !== "arc") || Math.abs(dot(unit(curve.normal), n)) < 0.9999) continue;
      const c = project(basis, curve.center);
      if (drilled.some((m) => Math.hypot(m.center[0] - c[0], m.center[1] - c[1]) < 1e-2 && curve.radius <= m.r + 1)) continue;
      const key = `${q(c[0])},${q(c[1])}`;
      const axis = axes.get(key) ?? { center: [c[0], c[1]] as V2, rims: new Map<string, Rim>() };
      axes.set(key, axis);
      const turn = curve.type === "circle" ? 2 * Math.PI : curve.angle;
      // An arc is probed toward its middle, where the rim is whole.
      const off = curve.type === "arc" ? sub(e.midpoint, curve.center) : side;
      const toward = unit(sub(off, times(n, dot(off, n))));
      const rimKey = `${q(curve.radius)}|${q(c[2])}`;
      const rim = axis.rims.get(rimKey);
      if (!rim) axis.rims.set(rimKey, { radius: curve.radius, depth: c[2], centre: curve.center, toward, turn });
      else {
        if (turn > rim.turn) rim.toward = toward;
        rim.turn += turn;
      }
    }
  const holes: CutHole[] = [];
  for (const axis of axes.values()) {
    const rims = [...axis.rims.values()].filter((r) => r.turn >= Math.PI - 1e-6);
    if (!rims.length) continue;
    const radii = [...new Set(rims.map((r) => q(r.radius)))].sort((a, b) => a - b);
    const at = (rim: Rim, depth: number, radius: number): V3 => add(add(rim.centre, times(n, depth - rim.depth)), times(rim.toward, radius));
    const delta = (r: number) => Math.min(0.05, Math.max(r * 0.05, 1e-3));
    // The walls: between consecutive rims of one radius, void between it and the next smaller radius, solid outside.
    const bores: Bore[] = [];
    const walled = new Set<Rim>();
    for (const r of radii) {
      const these = rims.filter((x) => q(x.radius) === r).sort((a, b) => b.depth - a.depth);
      const inner = radii.filter((x) => x < r).at(-1) ?? 0;
      for (let i = 0; i + 1 < these.length; i++) {
        const a = these[i]!, b = these[i + 1]!;
        const probe = a.turn < b.turn ? a : b;
        const mid = (a.depth + b.depth) / 2;
        if (inside(meshes, at(probe, mid, (r + inner) / 2)) || !inside(meshes, at(probe, mid, r + delta(r)))) continue;
        const last = bores.at(-1);
        if (last && q(last.radius) === r && Math.abs(last.far - a.depth) < 1e-6) last.far = b.depth;
        else bores.push({ radius: r, near: a.depth, far: b.depth });
        walled.add(a).add(b);
      }
    }
    if (!bores.length) {
      // A recess with one round edge (its far end leaves through a face that does not face the view): no depth.
      const rim = rims.find((x) => q(x.radius) === radii[0]);
      if (!rim) continue;
      const p = at(rim, rim.depth, rim.radius / 2), d = delta(rim.radius);
      if (!inside(meshes, add(p, times(n, d))) && !inside(meshes, add(p, times(n, -d)))) holes.push({ center: axis.center, diameter: radii[0]! * 2, through: false, farSide: false });
      continue;
    }
    // Walls that meet along the axis are one recess, nearest the viewer first.
    bores.sort((a, b) => b.near - a.near);
    const recesses: Bore[][] = [];
    for (const b of bores) {
      const last = recesses.at(-1);
      if (last && Math.min(...last.map((x) => x.far)) - b.near < 1e-3) last.push(b);
      else recesses.push([b]);
    }
    for (const walls of recesses) {
      const top = walls[0]!, bottom = walls.reduce((a, b) => (b.far < a.far ? b : a));
      const probeRim = rims.find((x) => walled.has(x) && q(x.radius) === q(top.radius))!;
      const open = (depth: number, radius: number) => !inside(meshes, at(probeRim, depth, radius / 2));
      // Rims just past an end (no deeper than twice their step out) that no wall continues: an edge break (at most
      // 1 mm wider than the wall) or a countersink.
      const end = (wall: Bore, depth: number, sign: 1 | -1): { entry: number; sink?: number } => {
        const face = rims
          .filter((x) => !walled.has(x) && x.radius > wall.radius + 1e-6 && sign * (x.depth - depth) > 1e-6 && sign * (x.depth - depth) <= 2 * (x.radius - wall.radius) + 1e-6)
          .sort((a, b) => sign * (b.depth - a.depth))[0];
        if (!face) return { entry: depth };
        return face.radius - wall.radius <= 1 + 1e-6 ? { entry: face.depth } : { entry: face.depth, sink: face.radius * 2 };
      };
      const nearOpen = open(top.near + delta(top.radius), top.radius), farOpen = open(bottom.far - delta(bottom.radius), bottom.radius);
      if (!nearOpen && !farOpen) continue;
      const drill = Math.min(...walls.map((w) => w.radius));
      const drills = walls.filter((w) => q(w.radius) === q(drill));
      const drillNear = Math.max(...drills.map((w) => w.near)), drillFar = Math.min(...drills.map((w) => w.far));
      const near = end(top, top.near, 1), far = end(bottom, bottom.far, -1);
      const head = (wall: Bore, sink: number | undefined, depth: number) =>
        q(wall.radius) > q(drill) ? { diameter: wall.radius * 2, depth } : sink !== undefined ? { diameter: sink } : undefined;
      const through = nearOpen && farOpen;
      if (nearOpen) {
        const h = head(top, near.sink, near.entry - drillNear);
        holes.push({ center: axis.center, diameter: drill * 2, through, ...(through ? {} : { depth: near.entry - drillFar }), ...(h ? { head: h } : {}), farSide: false });
        // A wider recess at the far end of a hole through is a row of its own, as a hole feature drilled from there is.
        const back = through ? head(bottom, far.sink, drillFar - far.entry) : undefined;
        if (back?.depth !== undefined) holes.push({ center: axis.center, diameter: back.diameter, through: false, depth: back.depth, farSide: true });
        else if (back) holes.push({ center: axis.center, diameter: drill * 2, through: true, head: back, farSide: true });
      } else {
        const h = head(bottom, far.sink, drillFar - far.entry);
        holes.push({ center: axis.center, diameter: drill * 2, through: false, depth: drillNear - far.entry, ...(h ? { head: h } : {}), farSide: true });
      }
    }
  }
  return holes;
}

/** A hole's callout, as the shop reads it: `Ø6.6 THRU CBORE Ø11 ↧8 FAR SIDE (M6 normal fit)`, `3× Ø9.98 +0.01/0 ↧5`. */
function holeText(h: { diameter: number; through: boolean; depth?: number; head?: { diameter: number; depth?: number; angle?: number }; farSide: boolean; size?: string; tolerance?: string }, count: number): string {
  const head = h.head
    ? h.head.depth !== undefined
      ? `CBORE Ø${fmt(h.head.diameter)} ↧${fmt(h.head.depth)}`
      : `CSK Ø${fmt(h.head.diameter)}${h.head.angle !== undefined ? ` × ${fmt(h.head.angle)}°` : ""}`
    : "";
  return [
    `${count > 1 ? `${count}× ` : ""}Ø${fmt(h.diameter)}${h.tolerance ?? ""}`,
    h.through ? "THRU" : h.depth !== undefined ? `↧${fmt(h.depth)}` : "",
    head,
    h.farSide ? "FAR SIDE" : "",
    h.size ? `(${h.size})` : "",
  ].filter(Boolean).join(" ");
}

/** A hole feature's head, from what it declares: a counterbore's depth, a countersink's angle. */
function headOf(h: HoleObservation): { diameter: number; depth?: number; angle?: number } | undefined {
  if (h.style === "simple" || !h.headDiameter || !h.headDepth) return undefined;
  return h.style === "counterbore"
    ? { diameter: h.headDiameter, depth: h.headDepth }
    : { diameter: h.headDiameter, angle: (2 * Math.atan((h.headDiameter - h.diameter) / 2 / h.headDepth) * 180) / Math.PI };
}

/** A hole feature's callout as a shop reads it, read from the side the viewer is on (`FAR SIDE` when not the drilled one). */
function featureCallout(h: HoleObservation, farSide: boolean): string {
  const head = headOf(h);
  // A tapped hole is called out by its thread first, as a shop taps it: `M6x1 ↧12 ⌴ Ø5 ↧16`.
  const tapped = h.thread ? `${h.thread.callout}${h.thread.length === undefined ? " THRU" : ` ↧${fmt(h.thread.length)}`} ⌴ ` : "";
  return tapped + holeText(
    {
      diameter: h.diameter,
      through: h.through,
      ...(h.depth !== undefined ? { depth: h.depth } : {}),
      ...(head ? { head } : {}),
      farSide,
      ...(h.size ? { size: h.size } : {}),
      ...(h.tolerance ? { tolerance: toleranceSuffix(h.diameter, h.tolerance) } : {}),
    },
    1,
  );
}

/** One callout: equal holes in one view, the text a shop reads, and each hole's centre in the view. */
interface HoleGroup {
  view: string;
  text: string;
  diameter: number;
  /** The hole features it stands for (none for a recess read from the circles). */
  features: string[];
  centres: V2[];
  /** The drill's radius, where the leader ends. */
  r: number;
}

/**
 * The holes a sheet calls out, one callout per group of equal holes. A hole feature is called out once, in the first
 * view that looks along it from the face it was drilled from; when no view does, in the first view that looks along
 * it from the other side, and the callout says FAR SIDE (for a blind hole or a head: a plain hole through reads the
 * same from both faces). A section calls a hole out when its cutting plane meets the hole's bore, so a hole at an
 * angle to every standard view is called out in a section along its axis. A recess no feature made is called out in
 * each standard view that looks down it.
 */
function holeGroups(views: Projected[], holes: readonly HoleObservation[], bodies: BodyObservation[], meshes: SheetMesh[]): { groups: HoleGroup[]; marks: Map<Projected, Mark[]> } {
  const along = views.filter((v) => v.spec.view !== "section" && v.spec.view !== "detail" && v.spec.view !== "iso");
  const looking = views.filter((v) => v.spec.view !== "detail" && v.spec.view !== "iso");
  const marks = new Map<Projected, Mark[]>(views.map((v) => [v, []]));
  const groups = new Map<string, HoleGroup>();
  const add = (view: string, text: string, diameter: number, feature: string | undefined, centres: V2[]) => {
    const key = `${view}|${text}`;
    const g = groups.get(key) ?? { view, text, diameter, features: [], centres: [], r: diameter / 2 };
    if (feature && !g.features.includes(feature)) g.features.push(feature);
    g.centres.push(...centres);
    groups.set(key, g);
  };
  for (const v of along) marks.get(v)!.push(...featureMarks(holes, v.basis));
  for (const h of holes) {
    const seen = looking.filter((v) => Math.abs(dot(unit(h.axis), v.basis.toViewer)) >= 0.9999 && (v.spec.view !== "section" || planeMeetsBore(v.spec.section!, h)));
    const v = seen.find((w) => dot(h.axis, w.basis.toViewer) < 0) ?? seen[0];
    if (!v) continue;
    // A section's centre lines are the called-out holes' only: it shows no other hole along the axis.
    if (v.spec.view === "section") marks.get(v)!.push(...featureMarks([h], v.basis));
    const farSide = dot(h.axis, v.basis.toViewer) > 0 && (!h.through || !!headOf(h));
    add(v.spec.id, featureCallout(h, farSide), h.diameter, h.feature, h.centres.map((c) => project(v.basis, c).slice(0, 2) as V2));
  }
  for (const v of along) {
    for (const c of cutHolesIn(bodies, meshes, v.basis, marks.get(v)!)) {
      marks.get(v)!.push({ center: c.center, r: Math.max(c.diameter, c.head?.diameter ?? 0) / 2 });
      add(v.spec.id, holeText(c, 1), c.diameter, undefined, [c.center]);
    }
  }
  // Each centre in reading order (top row first, left to right), so the tags run as a shop reads the view.
  const list = [...groups.values()];
  for (const g of list) g.centres.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  list.sort((a, b) => looking.findIndex((v) => v.spec.id === a.view) - looking.findIndex((v) => v.spec.id === b.view) || b.centres[0]![1] - a.centres[0]![1] || a.centres[0]![0] - b.centres[0]![0]);
  return { groups: list, marks };
}

/**
 * Whether a section's cutting plane meets a hole's bore: the plane crosses the hole's axis within the bore. A through
 * hole's bore meets any plane across the body; a blind hole's only within its depth of the hole's centre, since the
 * material past its end is solid and the section draws no hole there.
 */
function planeMeetsBore(section: DrawingSection, h: HoleObservation): boolean {
  const normal = unit(section.normal), across = dot(unit(h.axis), normal);
  if (Math.abs(across) < 1e-9) return false;
  if (h.through) return true;
  const reach = (h.depth ?? 0) + h.diameter / 2;
  return h.centres.some((c) => Math.abs(dot(sub(c, section.point), normal) / across) <= reach);
}

// ── anchors ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The bodies an anchor's feature made, or every body when it names none (or none of them). */
const madeBy = (feature: string | undefined, bodies: BodyObservation[]) => {
  const made = feature ? bodies.filter((b) => b.featureIds.includes(feature)) : [];
  return made.length ? made : bodies;
};

/**
 * Where an annotation's anchor is on the rebuilt bodies. A point stays where it is. A topology reference is found
 * again: the face, edge or vertex of its kind nearest to where it was captured, on the body its feature made when it
 * names one. So a dimension follows the geometry it was put on.
 */
export function resolveAnchor(anchor: Anchor, bodies: BodyObservation[]): V3 {
  if (anchor.type === "point") return anchor.at;
  // The centre of a round edge (AP242 CENTRE_OF_SYMMETRY of one feature): the circle's centre as the rebuild has it,
  // so a bolt circle measured between two holes' centres follows the holes.
  const centre = centreOf(anchor, bodies);
  if (centre) return centre;
  // A feature of several faces, supplemental geometry, another annotation's feature: where it was read.
  if (anchor.type !== "topo") return anchorPoint(anchor);
  const ref = anchor.ref;
  const from = ref.signature.point;
  let best: V3 = from, d = Infinity;
  const take = (p: V3) => {
    const dist = len(sub(p, from));
    if (dist < d) {
      d = dist;
      best = p;
    }
  };
  for (const b of madeBy(ref.feature, bodies)) {
    if (ref.kind === "face") for (const f of b.faces) take(f.center);
    else if (ref.kind === "edge") for (const e of b.edges) take(e.midpoint);
    else for (const v of b.vertices) take(v.position);
  }
  return best;
}

/** The centre a `{ type: "group", kind: "centre", of: [<a round edge>] }` anchor names, on the rebuild. */
function centreOf(anchor: Anchor, bodies: BodyObservation[]): V3 | null {
  if (anchor.type !== "group" || anchor.kind !== "centre" || anchor.of?.length !== 1) return null;
  return resolveCircle(anchor.of[0]!, bodies)?.center ?? null;
}

/** The outward normal of the face a topology anchor names, found again on the rebuilt bodies. A point anchor has none. */
function faceNormal(anchor: Anchor, bodies: BodyObservation[]): V3 | null {
  if (anchor.type !== "topo" || anchor.ref.kind !== "face") return null;
  const from = anchor.ref.signature.point;
  let best: V3 | null = null, d = Infinity;
  for (const b of madeBy(anchor.ref.feature, bodies))
    for (const f of b.faces) {
      const dist = len(sub(f.center, from));
      if (dist < d) {
        d = dist;
        best = unit(f.normal);
      }
    }
  return best ?? (anchor.ref.signature.normal ? unit(anchor.ref.signature.normal) : null);
}

/** The circle an edge anchor names, found again on the rebuilt bodies: the circular edge nearest where it was captured. */
export function resolveCircle(anchor: Anchor, bodies: BodyObservation[]): { center: V3; normal: V3; radius: number } | null {
  if (anchor.type !== "topo" || anchor.ref.kind !== "edge") return null;
  const from = anchor.ref.signature.point;
  let best: { center: V3; normal: V3; radius: number } | null = null, d = Infinity;
  for (const b of madeBy(anchor.ref.feature, bodies))
    for (const e of b.edges) {
      if (e.curve?.type !== "circle") continue;
      const dist = len(sub(e.midpoint, from));
      if (dist < d) {
        d = dist;
        best = { center: e.curve.center, normal: unit(e.curve.normal), radius: e.curve.radius };
      }
    }
  return best;
}

// ── the sheet ───────────────────────────────────────────────────────────────────────────────────────────────

const fmt = (n: number) => String(Number(n.toFixed(2)));
/** Where a standard view sits around the front view: across (+1 right) and up (+1 above), by projection method. */
const SLOTS: Record<"first-angle" | "third-angle", Record<Exclude<StandardView, "iso">, V2>> = {
  "first-angle": { front: [0, 0], top: [0, -1], bottom: [0, 1], right: [-1, 0], left: [1, 0], back: [2, 0] },
  "third-angle": { front: [0, 0], top: [0, 1], bottom: [0, -1], right: [1, 0], left: [-1, 0], back: [2, 0] },
};
/** GAP: between two views' extents (their dimensions included). PAD: between the views and the frame or the title block. */
const TEXT = 3.5, GAP = 12, PAD = 5, MARGIN = 10, TITLE_W = 180, TITLE_ROW = 9, TITLE_ROWS = 5;
/** The section hatching's pitch on the sheet (ISO 128-50), mm. */
const HATCH_PITCH = 3;

export interface SheetInput {
  sheet: DrawingSheet;
  doc: ThreeDDocument;
  observation: DocumentObservation;
  meshes?: SheetMesh[];
  /** Materials tables along the document's search path, nearest first (the shipped one is read after them). */
  materials?: readonly EngineeringMaterial[];
}

/** A view projected from the rebuild: its lines in its own model millimetres, at no scale yet. */
interface Projected {
  spec: DrawingViewSpec;
  basis: ViewBasis;
  lines: { hidden: boolean; points: V2[] }[];
  min: V2;
  max: V2;
  centre: V2;
  /** The cut face's outline (a section, or a detail of one), in the view's millimetres. */
  cut: [V2, V2][];
  /** Each cut body's own outline, and the direction its hatch lines run: the next body's are square to it. */
  areas: { segments: [V2, V2][]; dir: V2 }[];
  /** The holes it looks along: their centre lines. A detail has its view's. */
  marks: Mark[];
  /** A section's or a detail's letter. */
  letter?: string;
  /** A detail's view, its centre in that view and its radius. */
  detail?: { parent: Projected; c: V2; r: number };
}

interface Prepared {
  input: SheetInput;
  bodies: BodyObservation[];
  shown: SheetMesh[];
  warnings: string[];
  views: Projected[];
  /** The hole callouts, in the order they are tagged. */
  groups: HoleGroup[];
  /** The document's annotations the sheet draws. */
  annotations: Annotation[];
  /** The sheet's general notes, each with the features it stands for. */
  notes: { text: string; of: string[] }[];
  /** The rounds each view calls out. */
  rounds: Map<Projected, Round[]>;
}

/** A round the sheet calls out: its radius, and each place in the view as the arc's middle and its centre (view mm). */
interface Round {
  radius: number;
  text: string;
  places: { mid: V2; center: V2 }[];
}

/**
 * The rounds no view of the sheet shows, one for each radius of a body: an arc of under half a turn whose plane no
 * view looks along. A shop told nothing about a round cuts a sharp corner.
 */
function unsaidRounds(
  rims: Map<string, { body: string; radius: number; normal: V3; turn: number }>,
  said: Set<string>,
  views: readonly Projected[],
): Map<string, { body: string; radius: number; normal: V3 }> {
  const unsaid = new Map<string, { body: string; radius: number; normal: V3 }>();
  for (const [key, rim] of rims) {
    if (said.has(key) || rim.turn >= Math.PI - 1e-6) continue;
    if (views.some((v) => Math.abs(dot(rim.normal, v.basis.toViewer)) >= 0.9999)) continue;
    unsaid.set(`${rim.body}|${Math.round(rim.radius * 1e3)}`, rim);
  }
  return unsaid;
}

/** The standard view that shows a round whose plane faces `normal`, for the sentence that asks for it. */
function addViewWords(normal: V3): string {
  const name = (Object.keys(VIEW_FRAMES) as StandardView[]).find((v) => v !== "iso" && Math.abs(dot(unit(VIEW_FRAMES[v].toViewer), normal)) >= 0.9999);
  return name ? `a ${name} view` : "a view along its axis";
}

/** Everything a sheet draws that does not depend on its scale: the views' projections, the sections' cuts, the holes. */
function prepare(input: SheetInput): Prepared {
  const { sheet, observation, meshes = [] } = input;
  const warnings: string[] = [];
  // `bodies` names a body as a check does (its id, name or part number, `*` for any text), or by a feature that made it.
  const named = checkBodies(input.doc, observation.bodies.map((b) => ({ id: b.id, featureIds: b.featureIds, volume: b.mass.volume, area: b.mass.surfaceArea, bounds: b.bounds })));
  const bodies = sheet.bodies
    ? observation.bodies.filter((b, i) => sheet.bodies!.some((s) => b.featureIds.includes(s) || selects(s, named[i]!)))
    : observation.bodies;
  if (!bodies.length) warnings.push(sheet.bodies ? `no body is one of ${sheet.bodies.join(", ")} (a body's id, name or part number, or a feature that made it)` : "the document has no body to draw");
  const shown = meshes.filter((m) => bodies.some((b) => b.id === m.id));
  // A hole feature is called out from the rebuild, not from the mesh, so a body with no mesh keeps its callouts; the
  // round recesses no feature made are the ones the mesh alone can find.
  if (bodies.length && shown.length < bodies.length) warnings.push("a body has no mesh: its edges are all drawn as visible, no silhouette is drawn, and a round recess no hole feature made is not called out");
  const problems = sheetViewProblems(sheet.views);
  warnings.push(...problems);
  const specs = sheet.views.filter((v) => !problems.some((p) => p.startsWith(`view ${v.id} `)));

  // Letters: those the sheet gives, then A, B, C … in the order of the views, skipping the letters taken.
  const taken = new Set(specs.flatMap((v) => (v.view === "section" ? v.section!.label : v.view === "detail" ? v.detail!.label : undefined) ?? []));
  const letters = new Map<string, string>();
  let next = 0;
  for (const v of specs) {
    if (v.view !== "section" && v.view !== "detail") continue;
    let letter = v.view === "section" ? v.section!.label : v.detail!.label;
    if (!letter) {
      while (taken.has(String.fromCharCode(65 + next))) next++;
      letter = String.fromCharCode(65 + next++);
    }
    letters.set(v.id, letter);
  }

  const views: Projected[] = [];
  for (const spec of specs) {
    if (spec.view === "detail") continue;
    let basis: ViewBasis, drawing: ViewDrawing, cut: [V2, V2][] = [];
    let areas: Projected["areas"] = [];
    if (spec.view === "section") {
      const { point, normal } = spec.section!;
      basis = sectionBasis(normal);
      const parts = cutBodies(bodies, shown, point, normal);
      const onto = ([a, b]: [V3, V3]): [V2, V2] => [project(basis, a).slice(0, 2) as V2, project(basis, b).slice(0, 2) as V2];
      cut = parts.segments.map(onto);
      // Each part of the section keeps its own cut face: an assembly's parts are hatched at 45° and 135° in turn
      // (ISO 128-50), and two parts whose faces overlap are both hatched, where one even–odd outline of them all would
      // leave the overlap blank.
      const s = Math.SQRT1_2;
      areas = parts.areas.map((area, i) => ({ segments: area.segments.map(onto), dir: (i % 2 ? [-s, s] : [s, s]) as V2 }));
      drawing = projectView(parts.bodies, parts.meshes, basis, spec.hiddenLines ?? false, { segments: cut, depth: dot(point, basis.toViewer) });
      // The outline of the cut face is a visible edge of the section.
      for (const line of chain(cut)) {
        drawing.lines.push({ hidden: false, points: line });
        for (const p of line)
          for (const k of [0, 1] as const) {
            drawing.min[k] = Math.min(drawing.min[k], p[k]);
            drawing.max[k] = Math.max(drawing.max[k], p[k]);
          }
      }
      if (!drawing.lines.length) drawing = { lines: [], min: [0, 0], max: [0, 0] };
      // A plane that crosses no body cuts nothing: the view shows the bodies uncut, or nothing at all, and says no
      // hatch. A shop would read it as a section that found the part hollow.
      if (!areas.length && bodies.length)
        warnings.push(`view ${spec.id} has no cut face: its cutting plane at [${point.map(fmt).join(", ")}] with normal [${normal.map(fmt).join(", ")}] crosses no body the section can draw, so nothing is hatched: check its point and normal`);
    } else {
      basis = viewBasis(spec.view);
      drawing = projectView(bodies, shown, basis, spec.hiddenLines ?? sheet.hiddenLines);
    }
    views.push({ spec, basis, ...drawing, centre: [(drawing.min[0] + drawing.max[0]) / 2, (drawing.min[1] + drawing.max[1]) / 2], cut, areas, marks: [], ...(letters.has(spec.id) ? { letter: letters.get(spec.id)! } : {}) });
  }
  for (const spec of specs) {
    if (spec.view !== "detail") continue;
    const { of, center, radius: r } = spec.detail!;
    const parent = views.find((v) => v.spec.id === of)!;
    const p = project(parent.basis, center);
    const c: V2 = [p[0], p[1]];
    const lines = parent.lines.flatMap((l) => clipToCircle(l.points, c, r).map((points) => ({ hidden: l.hidden, points })));
    // A detail whose circle holds nothing of its view is an empty oval a shop could read as a feature with no edges.
    if (!lines.length && !parent.areas.some((area) => area.segments.some(([a, b]) => clipToCircle([a, b], c, r).length)))
      warnings.push(`view ${spec.id} draws nothing: no edge of view ${of} is within ${fmt(r)} mm of [${center.map(fmt).join(", ")}]: move its centre or enlarge its radius`);
    views.push({ spec, basis: parent.basis, lines, min: [c[0] - r, c[1] - r], max: [c[0] + r, c[1] + r], centre: c, cut: parent.cut, areas: parent.areas, marks: [], letter: letters.get(spec.id)!, detail: { parent, c, r } });
  }
  // The views in the sheet's order.
  views.sort((a, b) => specs.indexOf(a.spec) - specs.indexOf(b.spec));

  // The holes: from the hole features of the shown bodies; a round recess no feature made, from its circles. A recess
  // is told from a boss by the solid around its axis, which only the mesh says.
  let groups: HoleGroup[] = [];
  if (sheet.holeCallouts && bodies.length) {
    const drilled = (observation.holes ?? []).filter((h) => bodies.some((b) => b.id === h.body));
    const found = holeGroups(views, drilled, shown.length === bodies.length ? bodies : [], shown);
    groups = found.groups;
    for (const v of views) v.marks = v.detail ? found.marks.get(v.detail.parent)! : found.marks.get(v)!;
    // A hole feature no view looks along is a hole the sheet does not call out, so a shop would make the part
    // without it: name it with its size and where it is, and say what would call it out (another view, or a section
    // along its axis). An oblique hole also says how far off the standard views it lies. A sheet with no standard
    // view says that once, not once a hole: every hole is lost for the same reason.
    const called = new Set(groups.flatMap((g) => g.features));
    const uncalled = drilled.filter((h) => !called.has(h.feature));
    const along = views.filter((v) => v.spec.view !== "section" && v.spec.view !== "detail" && v.spec.view !== "iso");
    if (uncalled.length && !along.length) warnings.push("the sheet has no standard view (front, top, right, left, bottom or back), so the hole table calls no hole out: add the view that looks along a hole");
    else
      for (const feature of new Set(uncalled.map((h) => h.feature))) {
        const hole = drilled.find((h) => h.feature === feature)!;
        const c = hole.centres[0];
        const size = `${hole.centres.length > 1 ? `${hole.centres.length} × ` : ""}${featureCallout(hole, false)}${c ? ` at [${c.map(fmt).join(", ")}]` : ""}`;
        const axis = unit(hole.axis);
        const looksOn = STANDARD_VIEWS.filter((v) => Math.abs(dot(axis, viewBasis(v).toViewer)) >= 0.9999);
        const at = looksOn.find((v) => dot(axis, viewBasis(v).toViewer) < 0) ?? looksOn[0];
        const off = Math.min(...along.map((v) => (Math.acos(Math.min(1, Math.abs(dot(axis, v.basis.toViewer)))) * 180) / Math.PI));
        warnings.push(
          at
            ? `hole feature ${feature} (${size}) is not called out: no view of this sheet looks along its axis (a ${at} view would)`
            : `hole feature ${feature} (${size}) lies ${fmt(off)}° off every standard view: no view of this sheet looks along it (a section along its axis would call it out)`,
        );
      }
  }

  // The rounds: each arc of under half a turn on the shown bodies whose plane faces the view, called out with its
  // radius. A rim of half a turn or more is a hole's (the table calls it out), and a full circle is a boss's. A round
  // the sheet never gives gets cut sharp, so each round no view of the sheet shows says so.
  const rounds = new Map<Projected, Round[]>();
  const rimKey = (body: string, c: { center: V3; normal: V3; radius: number }) =>
    `${body}|${key3(c.center)}|${Math.round(c.radius * 1e3)}|${key3(c.normal.map(Math.abs) as V3)}`;
  // Arcs of one circle and depth are one rim, in pieces: a pocket's broken rim, a corner round split at a seam.
  const rims = new Map<string, { body: string; radius: number; normal: V3; turn: number }>();
  for (const b of bodies)
    for (const e of b.edges) {
      const c = e.curve;
      if (c?.type !== "arc") continue;
      const key = rimKey(b.id, c), rim = rims.get(key);
      if (rim) rim.turn += c.angle;
      else rims.set(key, { body: b.id, radius: c.radius, normal: unit(c.normal), turn: c.angle });
    }
  const said = new Set<string>();
  for (const v of views) {
    if (v.spec.view === "section" || v.spec.view === "detail" || v.spec.view === "iso") continue;
    // A place is a circle in the view: the top face's arc and the bottom face's under it are one place there.
    const places = new Map<string, { radius: number; mid: V2; centre: V2; rims: string[] }>();
    for (const b of bodies)
      for (const e of b.edges) {
        const c = e.curve;
        if (c?.type !== "arc" || Math.abs(dot(unit(c.normal), v.basis.toViewer)) < 0.9999) continue;
        const key = rimKey(b.id, c), rim = rims.get(key);
        if (!rim || rim.turn >= Math.PI - 1e-6) continue;
        const at = project(v.basis, c.center), mid = project(v.basis, e.midpoint);
        const place = `${b.id}|${Math.round(at[0] * 1e3)},${Math.round(at[1] * 1e3)}|${Math.round(c.radius * 1e3)}`;
        const seen = places.get(place);
        if (seen) seen.rims.push(key);
        else places.set(place, { radius: c.radius, mid: [mid[0], mid[1]], centre: [at[0], at[1]], rims: [key] });
      }
    // A place an earlier view called out is not called out again: the front and back views show one rim alike.
    const fresh = [...places.values()].filter((p) => !p.rims.every((r) => said.has(r)));
    if (!fresh.length) continue;
    for (const place of fresh) for (const rim of place.rims) said.add(rim);
    // Equal radii in one view are one callout: `4× R5`, a leader to the first place.
    const byRadius = new Map<number, Round>();
    for (const place of fresh) {
      const r = Math.round(place.radius * 1e3) / 1e3;
      const group = byRadius.get(r) ?? { radius: r, text: "", places: [] };
      group.places.push({ mid: place.mid, center: place.centre });
      byRadius.set(r, group);
    }
    for (const group of byRadius.values()) group.text = `${group.places.length > 1 ? `${group.places.length}× ` : ""}R${fmt(group.radius)}`;
    rounds.set(v, [...byRadius.values()].sort((a, b) => b.radius - a.radius));
  }
  for (const rim of unsaidRounds(rims, said, views).values())
    warnings.push(
      `round R${fmt(rim.radius)} on ${rim.body}: no view of the sheet shows it, so the sheet gives no radius for it (add ${addViewWords(rim.normal)})`,
    );

  // The document's annotations that lie on the shown bodies: a sheet of one part does not draw an assembly's stack-up.
  const annotations = (input.doc.annotations ?? []).filter((a) => a.visible !== false && (bodies.length === observation.bodies.length || onBodies(a, bodies, observation.bodies)));

  // An edge break is a note, never read as a countersink: each chamfer of up to 1 mm on the shown bodies.
  const notes = new Map<string, string[]>();
  for (const f of Object.values(input.doc.features)) {
    if (f.type !== "chamfer" || f.suppressed || f.distance > 1 || !bodies.some((b) => b.featureIds.includes(f.id))) continue;
    const text = `BREAK EDGES ${fmt(f.distance)}${f.distance2 !== undefined && Math.abs(f.distance2 - f.distance) > 1e-9 ? ` × ${fmt(f.distance2)}` : " × 45°"}`;
    notes.set(text, [...(notes.get(text) ?? []), f.id]);
  }
  return { input, bodies, shown, warnings, views, groups, annotations, rounds, notes: [...notes].map(([text, of]) => ({ text, of })) };
}

/** Whether every anchor of an annotation lies on the shown bodies: a point in one's box, a topology on one. */
function onBodies(ann: Annotation, shown: BodyObservation[], all: BodyObservation[]): boolean {
  const anchors = (["a", "b", "center", "rim", "vertex", "anchor"] as const).map((k) => (ann as unknown as Record<string, Anchor | undefined>)[k]).filter((x): x is Anchor => !!x && typeof x === "object" && "type" in x);
  return anchors.every((anchor) => {
    if (anchor.type !== "point" && anchor.type !== "topo") return true;
    if (anchor.type === "point") {
      return shown.some((b) => {
        const tol = 1e-3 * Math.hypot(...sub(b.bounds.max, b.bounds.min)) + 1e-2;
        return [0, 1, 2].every((k) => anchor.at[k]! >= b.bounds.min[k]! - tol && anchor.at[k]! <= b.bounds.max[k]! + tol);
      });
    }
    const feature = anchor.ref.feature;
    if (feature && all.some((b) => b.featureIds.includes(feature))) return shown.some((b) => b.featureIds.includes(feature));
    // No feature says which body: the body whose entity of the anchor's kind is nearest to where it was captured.
    let best: BodyObservation | undefined, d = Infinity;
    for (const b of all) {
      const p = resolveAnchor({ ...anchor, ref: { ...anchor.ref, feature: undefined } } as Anchor, [b]);
      const dist = len(sub(p, anchor.ref.signature.point));
      if (dist < d) [d, best] = [dist, b];
    }
    return !!best && shown.includes(best);
  });
}

/** The corners of the box a text takes on the sheet (its width estimated from its length). */
export function textCorners(t: SheetText): V2[] {
  const w = t.text.length * t.height * 0.75, h = t.height;
  const x0 = t.anchor === "start" ? 0 : t.anchor === "middle" ? -w / 2 : -w;
  const a = ((t.rotate ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  return ([[x0, -0.3 * h], [x0 + w, -0.3 * h], [x0 + w, 1.1 * h], [x0, 1.1 * h]] as V2[]).map(([x, y]) => [t.at[0] + x * cos - y * sin, t.at[1] + x * sin + y * cos]);
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** Whether segment a–b passes through the inside of a box (Liang–Barsky). */
function crosses(a: V2, b: V2, r: Box): boolean {
  let lo = 0, hi = 1;
  const d: V2 = [b[0] - a[0], b[1] - a[1]];
  for (const [p, q] of [[-d[0], a[0] - r.x0], [d[0], r.x1 - a[0]], [-d[1], a[1] - r.y0], [d[1], r.y1 - a[1]]] as const) {
    if (Math.abs(p) < 1e-12) {
      if (q <= 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) lo = Math.max(lo, t);
    else hi = Math.min(hi, t);
    if (lo >= hi) return false;
  }
  return true;
}

/** The scale a view is drawn at when the sheet's is `s`. A detail keeps its ratio to the view it enlarges. */
function scaleOf(v: Projected, s: number, declared: number): number {
  if (!v.detail) return v.spec.scale ?? s;
  const parent = v.detail.parent.spec.scale ?? s;
  return v.spec.scale ? (v.spec.scale * parent) / (v.detail.parent.spec.scale ?? declared) : 2 * parent;
}

/** Draw a prepared sheet at scale `s`. */
function compose(p: Prepared, s: number): SheetScene & { fits: boolean } {
  const { doc, materials = [] } = p.input;
  const sheet = { ...p.input.sheet, scale: s };
  const [W, H] = SHEET_SIZES[sheet.size];
  const { bodies } = p;
  const warnings = [...p.warnings];
  const scales = new Map(p.views.map((v) => [v, scaleOf(v, s, p.input.sheet.scale)]));
  // Each hole's tag (H1, H2 …), in the order of the callouts: the view and the hole table name it alike.
  let tagged = 0;
  const tags = new Map(p.groups.map((g) => [g, g.centres.map(() => `H${++tagged}`)]));
  const table = holeTable(p, H);
  const parts = sheet.partsList ? partsList(p, table ? table.x0 : W - MARGIN) : null;
  /** The view the balloons go in: the iso view, else the first view that is no detail. */
  const balloonView = parts ? p.views.find((v) => v.spec.view === "iso") ?? p.views.find((v) => !v.detail) : undefined;
  /** Set when a view has no room to put a tag beside every hole; said in `warnings` once, after the drawing. */
  let tagProblem: string | undefined;

  /** Every view drawn with its centre at `atOf(view)`. */
  const draw = (atOf: (v: Projected) => V2) => {
    const lines: SheetLine[] = [];
    const texts: SheetText[] = [];
    const dimensions: SheetDimension[] = [];
    const views: SheetScene["views"] = [];
    /** A model axis (0 x, 1 y, 2 z) that an earlier view already gave the overall size of. */
    const sized = new Set<number>();
    const noted = new Set<string>();
    for (const v of p.views) {
      const at = atOf(v), scale = scales.get(v)!, id = v.spec.id, kind = v.spec.view;
      const standard = kind !== "section" && kind !== "detail";
      /** A point of the view's plane (model mm) on the sheet. */
      const on = (q: V2 | V3): V2 => [at[0] + (q[0] - v.centre[0]) * scale, at[1] + (q[1] - v.centre[1]) * scale];
      const w = (v.max[0] - v.min[0]) * scale, h = (v.max[1] - v.min[1]) * scale;
      const firstLine = lines.length, firstText = texts.length;
      let visible = 0, hidden = 0;
      for (const l of v.lines) {
        lines.push({ kind: l.hidden ? "hidden" : "visible", points: l.points.map(on), view: id });
        if (l.hidden) hidden++;
        else visible++;
      }
      views.push({
        id, view: kind, at, scale, width: w, height: h, visible, hidden, basis: v.basis, centre: v.centre,
        ...(v.detail ? { clip: v.detail.r * scale } : {}),
        ...(kind === "section" && v.spec.section ? { section: { point: v.spec.section.point, normal: unit(v.spec.section.normal) } } : {}),
      });
      // The cut face's hatching, at its pitch on the sheet whatever the view's scale, a body at a time.
      for (const area of v.areas)
        for (const [a, b] of hatch(area.segments, HATCH_PITCH / scale, area.dir))
          for (const piece of v.detail ? clipToCircle([a, b], v.detail.c, v.detail.r) : [[a, b]]) lines.push({ kind: "hatch", points: piece.map(on), view: id });
      // A detail: the hole centre lines of its view, and its circle.
      if (v.detail) {
        for (const mark of v.marks) {
          const r = mark.r + 2 / scale, c = mark.center;
          for (const line of [[[c[0] - r, c[1]], [c[0] + r, c[1]]], [[c[0], c[1] - r], [c[0], c[1] + r]]] as V2[][])
            for (const piece of clipToCircle(line, v.detail.c, v.detail.r)) lines.push({ kind: "center", points: piece.map(on), view: id });
        }
        lines.push({ kind: "thin", points: circle(at, v.detail.r * scale), view: id });
      }
      // The cutting line of each section whose plane a standard view sees edge on; the circle of each detail of this view.
      for (const o of p.views) {
        if (o.spec.view === "section" && standard && kind !== "iso") cuttingLine(o, v, on, scale, lines, texts);
        if (o.detail?.parent === v) {
          const c = on(o.detail.c), r = o.detail.r * scale;
          lines.push({ kind: "thin", points: circle(c, r), view: id });
          texts.push({ kind: "label", at: [c[0] + (r + 1) * Math.SQRT1_2, c[1] + (r + 1) * Math.SQRT1_2], text: o.letter!, height: TEXT, anchor: "start", view: id });
        }
      }

      // A view that sits in its place around the front view is named by that place (ISO 128-3). A view put elsewhere,
      // an iso view, a view at its own scale, a section and a detail get their name, under everything the view draws.
      const label = () => {
        let text: string;
        if (kind === "section") text = `SECTION ${v.letter}-${v.letter}${scale === s ? "" : ` (${scaleText(scale)})`}`;
        else if (kind === "detail") text = `DETAIL ${v.letter} (${scaleText(scale)})`;
        else if (!v.spec.at && kind !== "iso" && scale === s) return;
        else text = `${kind.toUpperCase()}${scale === s ? "" : ` (${scaleText(scale)})`}`;
        let low = at[1] - h / 2;
        for (const l of lines.slice(firstLine)) for (const q of l.points) low = Math.min(low, q[1]);
        for (const t of texts.slice(firstText)) low = Math.min(low, t.at[1] - 0.3 * t.height);
        texts.push({ kind: "label", at: [at[0], low - 7], text, height: 2.5, anchor: "middle", view: id });
      };
      if (parts && v === balloonView) balloons(parts, v, on, scale, bodies, lines, texts, dimensions, id);
      if (standard && kind !== "iso") for (const axis of roundAxes(bodies, v.basis)) lines.push({ kind: "center", points: axis.map(on), view: id });
      if (kind === "iso" || kind === "detail" || !bodies.length) {
        label();
        continue;
      }
      const box = { x0: at[0] - w / 2, x1: at[0] + w / 2, y0: at[1] - h / 2, y1: at[1] + h / 2 };
      // A view that shows no dimensions still tags its holes: a tag is where the hole table points, not a dimension, and
      // a table row whose tag is on no view sends a shop looking for a mark that is not there.
      const dimensionsOn = v.spec.dimensions !== false;

      // Each round's radius, on a leader to its arc, with a count when the view shows several places. The text stands
      // inside the view (toward the arc's centre, in the material or in the pocket), so a round never pushes a view
      // that fits off its paper. A round is a dimension, so a view that shows no dimensions draws none.
      for (const group of dimensionsOn ? p.rounds.get(v) ?? [] : []) {
        const arc = group.places[0]!, mid = on(arc.mid), centre = on(arc.center);
        const out: V2 = [mid[0] - centre[0], mid[1] - centre[1]], reach = Math.hypot(out[0], out[1]) || 1;
        const text: SheetText = { kind: "dimension", at: [mid[0] - (out[0] / reach) * 12, mid[1] - (out[1] / reach) * 12], text: group.text, height: TEXT, anchor: "middle", view: id };
        const taken = boundsOf([], [text])!;
        text.at = [
          text.at[0] + (taken.x0 < box.x0 ? box.x0 - taken.x0 : taken.x1 > box.x1 ? box.x1 - taken.x1 : 0),
          text.at[1] + (taken.y0 < box.y0 ? box.y0 - taken.y0 : taken.y1 > box.y1 ? box.y1 - taken.y1 : 0),
        ];
        lines.push({ kind: "dimension", points: [text.at, mid], view: id });
        arrow(lines, mid, out, id);
        texts.push(text);
        dimensions.push({ view: id, kind: "round", value: group.radius, text: group.text });
      }

      if (dimensionsOn && standard && sheet.overallDimensions) {
        // The model axis a view's direction runs along: each axis gets its overall size once, in the first view that shows it.
        const axisOf = (d: V3) => d.findIndex((c) => Math.abs(Math.abs(c) - 1) < 1e-9);
        const across = axisOf(v.basis.right), up = axisOf(v.basis.up);
        if (across >= 0 && !sized.has(across)) {
          sized.add(across);
          const value = v.max[0] - v.min[0];
          linear(lines, texts, [box.x0, box.y0], [box.x1, box.y0], [0, -1], 10, fmt(value), id);
          dimensions.push({ view: id, kind: "overall", value, text: fmt(value) });
        }
        if (up >= 0 && !sized.has(up)) {
          sized.add(up);
          const value = v.max[1] - v.min[1];
          linear(lines, texts, [box.x1, box.y0], [box.x1, box.y1], [1, 0], 10, fmt(value), id);
          dimensions.push({ view: id, kind: "overall", value, text: fmt(value) });
        }
      }

      // Every hole the view looks along gets its centre lines.
      for (const m of v.marks) {
        const c = on(m.center), r = m.r * scale + 2;
        lines.push({ kind: "center", points: [[c[0] - r, c[1]], [c[0] + r, c[1]]], view: id }, { kind: "center", points: [[c[0], c[1] - r], [c[0], c[1] + r]], view: id });
      }
      const mine = p.groups.filter((g) => g.view === id);
      if (mine.length) {
        // Each hole's tag beside it, at the first place round it that overlaps no other tag and no hole; its place from
        // the datum corner (the view's lower left) is in the hole table.
        const datum = on(v.min);
        lines.push({ kind: "dimension", points: circle(datum, 1.5), view: id }, { kind: "dimension", points: [[datum[0] - 2.5, datum[1]], [datum[0] + 2.5, datum[1]]], view: id }, { kind: "dimension", points: [[datum[0], datum[1] - 2.5], [datum[0], datum[1] + 2.5]], view: id });
        texts.push({ kind: "label", at: [datum[0] - 2.5, datum[1] - 4.5], text: "0,0", height: 2, anchor: "end", view: id });
        const boxes: Box[] = v.marks.map((m) => {
          const c = on(m.center), r = m.r * scale;
          return { x0: c[0] - r, x1: c[0] + r, y0: c[1] - r, y1: c[1] + r };
        });
        /** Each tag placed, so one that found no free place can be named in the sheet's warnings. */
        const placed: { at: Box; tag: string }[] = [];
        const collides = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
        for (const g of mine)
          g.centres.forEach((centre, i) => {
            const own = Math.max(g.r, ...v.marks.filter((m) => Math.hypot(m.center[0] - centre[0], m.center[1] - centre[1]) < 1e-3).map((m) => m.r));
            const c = on(centre), r = own * scale + 0.6, tag = tags.get(g)![i]!;
            const tries: [number, number, "start" | "middle" | "end"][] = [[1, 1, "start"], [-1, 1, "end"], [1, -1, "start"], [-1, -1, "end"], [0, 1.6, "middle"], [0, -1.6, "middle"], [1.6, 0, "start"], [-1.6, 0, "end"]];
            let chosen: SheetText | undefined;
            for (const [sx, sy, anchor] of tries) {
              const t: SheetText = { kind: "label", at: [c[0] + sx * r, c[1] + (sy > 0 ? sy * r : sy * r - 2) - (sy === 0 ? 1 : 0)], text: tag, height: 2, anchor, view: id };
              const b = boundsOf([], [t])!;
              if (!boxes.some((o) => collides(o, b))) {
                chosen = t;
                break;
              }
            }
            chosen ??= { kind: "label", at: [c[0] + r, c[1] + r], text: tag, height: 2, anchor: "start", view: id };
            const place = boundsOf([], [chosen])!;
            // No place round the hole was free: the tag goes there anyway, and the sheet says what it covers.
            if (!tagProblem) {
              const hit = placed.find((o) => collides(o.at, place));
              const covers = boxes.slice(0, v.marks.length).find((o) => collides(o, place));
              if (hit) tagProblem = `hole tags ${hit.tag} and ${tag} overlap on the ${id} view: this scale leaves no room for a tag beside every hole`;
              else if (covers) tagProblem = `hole tag ${tag} covers a hole on the ${id} view: this scale leaves no room for a tag beside every hole`;
            }
            boxes.push(place);
            placed.push({ at: place, tag });
            texts.push(chosen);
            dimensions.push({ view: id, kind: "location", text: tag, at: [Number(fmt(centre[0] - v.min[0])), Number(fmt(centre[1] - v.min[1]))], ...(g.features.length ? { of: g.features.join(", ") } : {}) });
          });
        // The callouts are the hole table's SIZE column, not leaders: a leader's text is the same size at any scale,
        // so a view with many kinds of hole would not fit beside the table at any scale.
        for (const g of mine) dimensions.push({ view: id, kind: "hole", value: g.diameter, text: `${g.centres.length > 1 ? `${g.centres.length}× ` : ""}${g.text}`, count: g.centres.length, ...(g.features.length ? { of: g.features.join(", ") } : {}) });
      }

      // The document's own dimensions, each in the views it lies in.
      const shownAnnotations = dimensionsOn ? p.annotations : [];
      let offset = 20;
      for (const ann of shownAnnotations) {
        const shownAs = annotationOn(ann, bodies, v.basis);
        if (!shownAs) continue;
        if (shownAs.kind === "note") {
          if (noted.has(ann.id)) continue;
          noted.add(ann.id);
          texts.push({ kind: "note", at: on(shownAs.at), text: shownAs.text, height: TEXT, anchor: "start", view: id });
          dimensions.push({ view: id, kind: "note", text: shownAs.text, of: ann.id });
        } else if (shownAs.kind === "finish") {
          // A surface finish: the ISO 1302 symbol on a leader to the surface, its Ra above the long leg and the process
          // under it. The basic symbol is the check; a bar across it is material removal required, a circle prohibited.
          if (noted.has(ann.id)) continue;
          noted.add(ann.id);
          const p = on(shownAs.at);
          const v: V2 = [p[0] + 9, p[1] + 4.5], short: V2 = [v[0] - 2.5, v[1] + 4.33], long: V2 = [v[0] + 3.5, v[1] + 6.06];
          lines.push({ kind: "dimension", points: [p, v], view: id }, { kind: "dimension", points: [v, short], view: id }, { kind: "dimension", points: [v, long], view: id });
          arrow(lines, p, [p[0] - v[0], p[1] - v[1]], id);
          if (shownAs.requirement === "required") lines.push({ kind: "dimension", points: [short, [v[0] + ((short[1] - v[1]) / (long[1] - v[1])) * (long[0] - v[0]), short[1]]], view: id });
          if (shownAs.requirement === "prohibited") lines.push({ kind: "dimension", points: circle([v[0] + 1, v[1] + 4], 2), view: id });
          if (shownAs.roughness !== undefined) texts.push({ kind: "dimension", at: [long[0] + 1, long[1] - 0.8], text: `Ra ${fmt(shownAs.roughness)}`, height: 2.5, anchor: "start", view: id });
          if (shownAs.process) texts.push({ kind: "dimension", at: [long[0] + 1, long[1] - 3.8], text: shownAs.process, height: 2, anchor: "start", view: id });
          dimensions.push({ view: id, kind: "finish", text: annotationText(ann), of: ann.id });
        } else if (shownAs.kind === "frame") {
          // A feature control frame: its cells boxed in a row, a leader from its left end to the feature (ISO 1101).
          if (noted.has(ann.id)) continue;
          noted.add(ann.id);
          const anchor = on(shownAs.anchor), origin: V2 = [anchor[0] + 8, anchor[1] + 6];
          const h = TEXT + 2.4;
          boxLines(lines, origin[0], origin[1], h, h, id);
          for (const points of symbolLines(shownAs.characteristic, origin[0] + h / 2, origin[1] + h / 2, TEXT * 1.15)) lines.push({ kind: "dimension", points, view: id });
          let x = origin[0] + h;
          for (const cell of shownAs.cells) {
            const w = cellWidth(cell);
            boxLines(lines, x, origin[1], w, h, id);
            texts.push({ kind: "dimension", at: [x + w / 2, origin[1] + 1.2], text: cell, height: TEXT, anchor: "middle", view: id });
            x += w;
          }
          lines.push({ kind: "dimension", points: [[origin[0], origin[1] + h / 2], [anchor[0], origin[1] + h / 2], anchor], view: id });
          arrow(lines, anchor, [0, anchor[1] - (origin[1] + h / 2)], id);
          dimensions.push({ view: id, kind: "frame", text: [GDT_CHARACTERISTICS[shownAs.characteristic as keyof typeof GDT_CHARACTERISTICS]?.symbol ?? shownAs.characteristic, ...shownAs.cells].join(" | "), of: ann.id });
        } else if (shownAs.kind === "datum") {
          // A datum feature: its letter boxed, joined to a filled triangle on the feature (ISO 5459).
          if (noted.has(ann.id)) continue;
          noted.add(ann.id);
          const anchor = on(shownAs.anchor), w = cellWidth(shownAs.letter), h = TEXT + 2.4, bx = anchor[0] - w / 2, by = anchor[1] + 7;
          boxLines(lines, bx, by, w, h, id);
          texts.push({ kind: "dimension", at: [anchor[0], by + 1.2], text: shownAs.letter, height: TEXT, anchor: "middle", view: id });
          lines.push({ kind: "dimension", points: [[anchor[0], by], [anchor[0], anchor[1] + 2]], view: id });
          lines.push({ kind: "arrow", points: [[anchor[0] - 1.5, anchor[1]], [anchor[0] + 1.5, anchor[1]], [anchor[0], anchor[1] + 2]], view: id });
          dimensions.push({ view: id, kind: "datum", text: shownAs.letter, of: ann.id });
        } else if (shownAs.kind === "linear") {
          const a = on(shownAs.a), b = on(shownAs.b);
          const along: V2 = [b[0] - a[0], b[1] - a[1]];
          const l = Math.hypot(along[0], along[1]);
          if (l < 1e-6) continue;
          // Put the dimension line outside the view, on the side its middle is nearer to.
          let normal: V2 = [-along[1] / l, along[0] / l];
          const mid: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          if ((mid[0] - at[0]) * normal[0] + (mid[1] - at[1]) * normal[1] < 0) normal = [-normal[0], -normal[1]];
          const reach = Math.max(0, normal[0] > 0.5 ? box.x1 - mid[0] : normal[0] < -0.5 ? mid[0] - box.x0 : normal[1] > 0.5 ? box.y1 - mid[1] : mid[1] - box.y0);
          linear(lines, texts, a, b, normal, reach + offset, shownAs.text, id, shownAs.basic);
          offset += TEXT + 4.5;
          dimensions.push({ view: id, kind: "linear", value: shownAs.value, text: shownAs.text, of: ann.id });
        } else if (shownAs.kind === "radial") {
          const c = on(shownAs.center), rim = on(shownAs.rim);
          const d: V2 = [rim[0] - c[0], rim[1] - c[1]];
          const l = Math.hypot(d[0], d[1]) || 1;
          if (shownAs.pitch) lines.push({ kind: "center", points: circle(c, l), view: id });
          const end: V2 = [rim[0] + (d[0] / l) * 12, rim[1] + (d[1] / l) * 12];
          lines.push({ kind: "dimension", points: [shownAs.diameter ? [c[0] - d[0], c[1] - d[1]] : c, end], view: id });
          arrow(lines, rim, [c[0] - rim[0], c[1] - rim[1]], id);
          const tx: V2 = [end[0] + (d[0] >= 0 ? 1 : -1), end[1] - TEXT / 2.6];
          texts.push({ kind: "dimension", at: tx, text: shownAs.text, height: TEXT, anchor: d[0] >= 0 ? "start" : "end", view: id });
          if (shownAs.basic) {
            const w = cellWidth(shownAs.text);
            boxLines(lines, d[0] >= 0 ? tx[0] - 1 : tx[0] - w + 1, tx[1] - 1.2, w, TEXT + 2.4, id);
          }
          dimensions.push({ view: id, kind: "radial", value: shownAs.value, text: shownAs.text, of: ann.id });
        } else {
          angular(lines, texts, on(shownAs.vertex), on(shownAs.a), on(shownAs.b), shownAs.text, id);
          dimensions.push({ view: id, kind: "angular", value: shownAs.value, text: shownAs.text, of: ann.id });
        }
      }
      label();
    }
    return { lines, texts, dimensions, views };
  };

  // Pass one: each view about the sheet's origin, for its extent with everything it draws.
  const first = draw(() => [0, 0]);
  const extent = new Map<Projected, Box>();
  for (const v of p.views) extent.set(v, boundsOf(first.lines.filter((l) => l.view === v.spec.id), first.texts.filter((t) => t.view === v.spec.id)) ?? { x0: 0, y0: 0, x1: 0, y1: 0 });

  // Where each view goes: its own `at`; else a standard view's place around the front view; else (iso, section,
  // detail) a column right of them. The whole is centred in the frame above the title block.
  const area = { x0: MARGIN * 2 + PAD, y0: MARGIN + TITLE_ROW * TITLE_ROWS + PAD, x1: W - MARGIN - PAD, y1: H - MARGIN - PAD };
  const slotOf = (v: Projected) => SLOTS[sheet.projection][v.spec.view as keyof (typeof SLOTS)["first-angle"]];
  const auto = p.views.filter((v) => !v.spec.at);
  const grid = auto.filter((v) => slotOf(v)), column = auto.filter((v) => !slotOf(v));
  const cols = [...new Set(grid.map((v) => slotOf(v)[0]))].sort((a, b) => a - b);
  const rows = [...new Set(grid.map((v) => slotOf(v)[1]))].sort((a, b) => a - b);
  const colL = cols.map((c) => Math.max(...grid.filter((v) => slotOf(v)[0] === c).map((v) => -extent.get(v)!.x0)));
  const colR = cols.map((c) => Math.max(...grid.filter((v) => slotOf(v)[0] === c).map((v) => extent.get(v)!.x1)));
  const rowB = rows.map((r) => Math.max(...grid.filter((v) => slotOf(v)[1] === r).map((v) => -extent.get(v)!.y0)));
  const rowT = rows.map((r) => Math.max(...grid.filter((v) => slotOf(v)[1] === r).map((v) => extent.get(v)!.y1)));
  const gridW = cols.reduce((sum, _, i) => sum + colL[i]! + colR[i]!, 0) + GAP * Math.max(0, cols.length - 1);
  const gridH = rows.reduce((sum, _, i) => sum + rowB[i]! + rowT[i]!, 0) + GAP * Math.max(0, rows.length - 1);
  const columnW = Math.max(0, ...column.map((v) => extent.get(v)!.x1 - extent.get(v)!.x0));
  const columnH = column.reduce((sum, v) => sum + extent.get(v)!.y1 - extent.get(v)!.y0, 0) + GAP * Math.max(0, column.length - 1);
  const totalW = gridW + (grid.length && column.length ? GAP : 0) + columnW;
  // The hole table is a step on the title block, not a wall: a block of views right of its left edge stands above it.
  // The first placement that holds both blocks is taken: centred beside the table, centred on the sheet, then against
  // the frame's left edge.
  // The hole table and the parts list are steps on the title block: a block of views over one stands above it.
  const steps = [table, parts].filter((b): b is NonNullable<typeof b> => !!b);
  const floorOf = (x0: number, x1: number) => Math.max(area.y0, ...steps.filter((b) => x1 > b.x0 - PAD && x1 > x0).map((b) => b.y1 + PAD));
  const placement = (left: number) => {
    const gridX1 = left + gridW, columnX0 = gridX1 + (grid.length && column.length ? GAP : 0);
    const gridFloor = floorOf(left, gridX1), columnFloor = floorOf(columnX0, columnX0 + columnW);
    const holds = left >= area.x0 - 1e-6 && left + totalW <= area.x1 + 1e-6 && gridH <= area.y1 - gridFloor && columnH <= area.y1 - columnFloor;
    return { left, gridMiddle: (gridFloor + area.y1) / 2, columnMiddle: (columnFloor + area.y1) / 2, holds };
  };
  const tableX = steps.length ? Math.min(...steps.map((b) => b.x0)) - PAD : area.x1;
  const candidates = [placement((area.x0 + tableX) / 2 - totalW / 2), placement((area.x0 + area.x1) / 2 - totalW / 2), placement(area.x0)];
  const { left, gridMiddle, columnMiddle, holds } = candidates.find((c) => c.holds) ?? candidates[0]!;
  const places = new Map<Projected, V2>();
  for (const v of grid) {
    const c = cols.indexOf(slotOf(v)[0]), r = rows.indexOf(slotOf(v)[1]);
    let x = left;
    for (let i = 0; i < c; i++) x += colL[i]! + colR[i]! + GAP;
    let y = gridMiddle - gridH / 2;
    for (let i = 0; i < r; i++) y += rowB[i]! + rowT[i]! + GAP;
    places.set(v, [x + colL[c]!, y + rowB[r]!]);
  }
  let top = columnMiddle + columnH / 2;
  const columnX = left + gridW + (grid.length ? GAP : 0) + columnW / 2;
  for (const v of column) {
    const e = extent.get(v)!;
    places.set(v, [columnX - (e.x0 + e.x1) / 2, top - e.y1]);
    top -= e.y1 - e.y0 + GAP;
  }

  // Pass two: each view in its place.
  const { lines, texts, dimensions, views } = draw((v) => v.spec.at ?? places.get(v)!);
  if (tagProblem) warnings.push(tagProblem);
  for (const ann of p.annotations)
    if ((ann.type === "linearDimension" || ann.type === "radialDimension" || ann.type === "angularDimension") && !dimensions.some((d) => d.of === ann.id))
      warnings.push(`dimension ${ann.id} lies in none of the sheet's views`);
  // A finish on a face no view looks at finds no leader: a shop told nothing about it polishes nothing.
  for (const ann of p.annotations)
    if (ann.type === "surfaceFinish" && !dimensions.some((d) => d.of === ann.id))
      warnings.push(`surface finish ${ann.id} is on a face no view of the sheet shows: add the view that looks at it`);
  if (dimensions.some((d) => d.kind === "frame") && !sheet.title?.standard?.trim())
    warnings.push("the sheet draws geometric tolerance frames and names no standard: give title.standard (ISO 1101:2017, ASME Y14.5-2018)");

  // A view fits when everything it draws is inside the frame and off the title block and the hole table.
  const frame: Box = { x0: MARGIN * 2, y0: MARGIN, x1: W - MARGIN, y1: H - MARGIN };
  const titleBox: Box = { x0: W - MARGIN - TITLE_W, y0: MARGIN, x1: W - MARGIN, y1: MARGIN + TITLE_ROW * TITLE_ROWS };
  const out = (q: V2) => q[0] < frame.x0 - 1e-6 || q[0] > frame.x1 + 1e-6 || q[1] < frame.y0 - 1e-6 || q[1] > frame.y1 + 1e-6;
  const polygons = [...lines.filter((l) => l.view).map((l) => ({ view: l.view!, pts: l.points })), ...texts.filter((t) => t.view).map((t) => ({ view: t.view!, pts: [...textCorners(t), textCorners(t)[0]!] }))];
  // The table is drawn after this, so what is tested here is only the views.
  const blocked = [titleBox, ...steps];
  // Each view that draws off the paper, or on the title block or the hole table, by its id.
  const over = new Set(polygons.filter(({ pts }) => pts.some(out) || pts.some((q, i) => i > 0 && blocked.some((b) => crosses(pts[i - 1]!, q, b)))).map((x) => x.view));
  const roomy = auto.length === 0 || holds;
  const fits = roomy && steps.every((b) => b.y1 <= frame.y1) && over.size === 0;
  const beside = table ? " beside the hole table" : "";
  // A view at its own `at` is where the document put it: a smaller scale does not move it (IC2-17).
  const fixed = p.views.filter((v) => v.spec.at && over.has(v.spec.id));
  for (const v of fixed)
    warnings.push(`view ${v.spec.id} at [${v.spec.at!.map(fmt).join(", ")}] (its fixed \`at\`) draws off the ${sheet.size} sheet or on its title block${table ? " or hole table" : ""}: move its \`at\`, or leave \`at\` out to place the view`);
  const placedOver = auto.filter((v) => over.has(v.spec.id)).map((v) => v.spec.id);
  if (!roomy || placedOver.length) {
    const all = boundsOf(lines.filter((l) => auto.some((v) => v.spec.id === l.view)), texts.filter((t) => auto.some((v) => v.spec.id === t.view))) ?? { x0: 0, y0: 0, x1: 0, y1: 0 };
    warnings.push(`the views are ${fmt(all.x1 - all.x0)} × ${fmt(all.y1 - all.y0)} mm at this scale and do not fit the ${sheet.size} sheet${beside}: choose a smaller scale or a larger sheet${placedOver.length ? ` (${placedOver.join(", ")} ${placedOver.length === 1 ? "draws" : "draw"} over the edge)` : ""}`);
  }

  // The rows the table has no room for here go on further sheets of the same size, each block beside the last.
  const rest = table ? table.rows.slice(1 + table.shown) : [];
  const tableW = table ? table.widths.reduce((a, b) => a + b, 0) : 0;
  const perSheet = table ? table.perBlock * Math.max(1, Math.floor((W - 3 * MARGIN - PAD) / tableW)) : 1;
  const count = 1 + Math.ceil(rest.length / perSheet);
  const title = titleOf(sheet, doc, bodies, materials);
  const titled = (n: number) => (count > 1 ? { ...title, sheet: `${sheet.size} ${n}/${count}` } : title);

  // The hole table, the general notes, the frame, and the title block from the document's own data.
  if (parts) drawPartsList(parts, lines, texts);
  if (table) {
    drawTable(table, lines, texts);
    if (rest.length) {
      // Under the last block's header, in the row it left free.
      const last = Math.ceil(table.shown / table.perBlock) - 1, rowsThere = table.shown - last * table.perBlock;
      texts.push({ kind: "note", at: [table.x1 - (last + 1) * tableW + 1.5, table.y0 + (rowsThere + 1) * TABLE_ROW + 1.4], text: `CONTINUED ON SHEET 2`, height: TABLE_TEXT, anchor: "start", view: "holes" });
    }
  }
  if (p.notes.length) {
    let y = MARGIN + TITLE_ROW * TITLE_ROWS - 5;
    texts.push({ kind: "note", at: [MARGIN * 2 + 4, y], text: "NOTES", height: 2.5, anchor: "start" });
    p.notes.forEach((note, i) => {
      y -= 4.5;
      texts.push({ kind: "note", at: [MARGIN * 2 + 4, y], text: `${i + 1}. ${note.text}`, height: 2.5, anchor: "start" });
      dimensions.push({ view: "notes", kind: "note", text: note.text, of: note.of.join(", ") });
    });
  }
  lines.push(frameLine(W, H));
  zones(W, H, lines, texts);
  titleBlock(lines, texts, titled(1), W - MARGIN - TITLE_W, MARGIN);
  const continued: SheetScene[] = [];
  for (let n = 2, at = 0; at < rest.length; n++, at += perSheet) {
    const chunk = rest.slice(at, at + perSheet);
    const more = { lines: [frameLine(W, H)] as SheetLine[], texts: [] as SheetText[] };
    zones(W, H, more.lines, more.texts);
    const blocks = Math.ceil(chunk.length / table!.perBlock);
    drawTable({ ...table!, rows: [table!.rows[0]!, ...chunk], callouts: table!.callouts.slice(table!.shown + at, table!.shown + at + chunk.length), shown: chunk.length, x0: W - MARGIN - blocks * tableW, x1: W - MARGIN }, more.lines, more.texts);
    // Below the table, left of the title block: the room the table leaves free there.
    more.texts.push({ kind: "note", at: [MARGIN * 2 + 4, MARGIN + 4], text: `HOLE TABLE, ${chunk[0]![0]} TO ${chunk[chunk.length - 1]![0]} (CONTINUED FROM SHEET ${n - 1}${n < count ? `, ON SHEET ${n + 1}` : ""})`, height: TABLE_TEXT, anchor: "start", view: "holes" });
    titleBlock(more.lines, more.texts, titled(n), W - MARGIN - TITLE_W, MARGIN);
    continued.push({ id: sheet.id, width: W, height: H, lines: more.lines, texts: more.texts, views: [], dimensions: [], title: titled(n), warnings: [] });
  }
  return { id: sheet.id, width: W, height: H, lines, texts, views, dimensions, title: titled(1), warnings, ...(continued.length ? { continued } : {}), fits };
}

/** The sheet's frame: its border inside the margins (a wider one on the left, for binding). */
const frameLine = (W: number, H: number): SheetLine => ({ kind: "frame", points: [[MARGIN * 2, MARGIN], [W - MARGIN, MARGIN], [W - MARGIN, H - MARGIN], [MARGIN * 2, H - MARGIN], [MARGIN * 2, MARGIN]] });

/**
 * The frame's zones (ISO 5457): the field between the paper's edge and the frame is cut into zones about 50 mm long,
 * numbered from the left along the top and the bottom and lettered from the top down both sides, so "C4" names a place
 * on the sheet. Each zone's bounds are a tick from the frame to the edge's margin line.
 */
function zones(W: number, H: number, lines: SheetLine[], texts: SheetText[]): void {
  const x0 = MARGIN * 2, x1 = W - MARGIN, y0 = MARGIN, y1 = H - MARGIN;
  const count = (length: number) => Math.max(2, 2 * Math.round(length / 100));
  const cols = count(x1 - x0), rows = count(y1 - y0);
  const cw = (x1 - x0) / cols, rh = (y1 - y0) / rows;
  // The margin line round the frame, half the margin out: the ticks and the zone names stand between it and the frame.
  const m = MARGIN / 2;
  lines.push({ kind: "thin", points: [[x0 - m, y0 - m], [x1 + m, y0 - m], [x1 + m, y1 + m], [x0 - m, y1 + m], [x0 - m, y0 - m]] });
  const LETTERS = "ABCDEFGHJKLMNPRSTUVWXYZ"; // I and O are left out: they read as 1 and 0.
  for (let i = 0; i < cols; i++) {
    const x = x0 + i * cw;
    if (i) lines.push({ kind: "thin", points: [[x, y1], [x, y1 + m]] }, { kind: "thin", points: [[x, y0 - m], [x, y0]] });
    for (const y of [y1 + m / 2 - 1.1, y0 - m / 2 - 1.1]) texts.push({ kind: "label", at: [x + cw / 2, y], text: String(i + 1), height: 2.5, anchor: "middle" });
  }
  for (let j = 0; j < rows; j++) {
    const y = y1 - j * rh;
    if (j) lines.push({ kind: "thin", points: [[x0 - m, y], [x0, y]] }, { kind: "thin", points: [[x1, y], [x1 + m, y]] });
    for (const x of [x0 - m / 2, x1 + m / 2]) texts.push({ kind: "label", at: [x, y - rh / 2 - 1.1], text: LETTERS[j % LETTERS.length]!, height: 2.5, anchor: "middle" });
  }
}

/**
 * The centre line of each round feature a standard view sees from the side: a hole's, a boss's, a bore's axis, along
 * its length and 2 mm past each end (ISO 128-2). Round edges on one axis are one feature, so a hub, its bore and the
 * disc under it share one line.
 */
function roundAxes(bodies: BodyObservation[], basis: ViewBasis): V2[][] {
  const axes = new Map<string, { across: number; along: V2; dir: V2 }>();
  for (const b of bodies)
    for (const e of b.edges) {
      // A rim of half a turn or more is a round feature's; a fillet's quarter arc is not.
      if (e.curve?.type !== "circle" || e.length < Math.PI * e.curve.radius * 0.999) continue;
      const n = unit(e.curve.normal);
      // Seen from the side: the axis lies flat in the view.
      if (Math.abs(dot(n, basis.toViewer)) > 1e-6) continue;
      const c = project(basis, e.curve.center), d: V2 = [dot(n, basis.right), dot(n, basis.up)];
      const dl = Math.hypot(d[0], d[1]) || 1, dir: V2 = [d[0] / dl, d[1] / dl];
      // A line's place: its direction (either way) and its distance from the view's origin across it.
      const sign = dir[0] < -1e-9 || (Math.abs(dir[0]) <= 1e-9 && dir[1] < 0) ? -1 : 1;
      const u: V2 = [dir[0] * sign, dir[1] * sign];
      const across = c[0] * -u[1] + c[1] * u[0], t = c[0] * u[0] + c[1] * u[1];
      const key = `${u[0].toFixed(4)},${u[1].toFixed(4)},${across.toFixed(3)}`;
      const a = axes.get(key);
      if (a) a.along = [Math.min(a.along[0], t), Math.max(a.along[1], t)];
      else axes.set(key, { across, along: [t, t], dir: u });
    }
  const out: V2[][] = [];
  for (const { across, along, dir } of axes.values()) {
    if (along[1] - along[0] < 1e-6) continue;
    const at = (t: number): V2 => [dir[0] * t - dir[1] * across, dir[1] * t + dir[0] * across];
    out.push([at(along[0] - 2), at(along[1] + 2)]);
  }
  return out;
}

/** The parts list: its rows (a header, then one per kind of body) and its box on the title block. */
interface PartsList extends Box {
  rows: string[][];
  widths: number[];
  /** Each item's bodies, in item order. */
  items: BodyObservation[][];
}

/** One kind of body: the same part number, else the same name, with the same material. */
function partsList(p: Prepared, right: number): PartsList {
  const { doc } = p.input;
  const kinds = new Map<string, { bodies: BodyObservation[]; row: string[] }>();
  for (const b of p.bodies) {
    const eng = bodyMetaOf(doc, b)?.engineering;
    const number = b.partNumber ?? eng?.partNumber ?? "";
    // A part's one body is the part: it is called by the document's name, not by the feature that made it ("Disc").
    const name = (!b.declaredId && p.bodies.length === 1 ? doc.name : undefined) ?? b.name ?? b.declaredId ?? b.id;
    const material = eng?.material ?? "";
    const key = `${number}|${number ? "" : name}|${material}`;
    const kind = kinds.get(key);
    if (kind) kind.bodies.push(b);
    else kinds.set(key, { bodies: [b], row: [number, name, material] });
  }
  const list = [...kinds.values()];
  const rows = [["ITEM", "PART NUMBER", "NAME", "MATERIAL", "QTY"], ...list.map((k, i) => [String(i + 1), k.row[0]!, k.row[1]!, k.row[2]!, String(k.bodies.length)])];
  const widths = [0, 1, 2, 3, 4].map((k) => Math.max(...rows.map((r) => r[k]!.length * TABLE_TEXT * 0.9)) + 3);
  const width = widths.reduce((a, b) => a + b, 0), y0 = MARGIN + TITLE_ROW * TITLE_ROWS;
  return { x0: right - width, x1: right, y0, y1: y0 + rows.length * TABLE_ROW, rows, widths, items: list.map((k) => k.bodies) };
}

/** The parts list drawn as ISO 7573 has it: its header on the title block, item 1 above it, and up. */
function drawPartsList(t: PartsList, lines: SheetLine[], texts: SheetText[]): void {
  const width = t.widths.reduce((a, b) => a + b, 0);
  t.rows.forEach((row, r) => {
    const y = t.y0 + r * TABLE_ROW;
    lines.push({ kind: "thin", points: [[t.x0, y + TABLE_ROW], [t.x0 + width, y + TABLE_ROW]], view: "parts" });
    let x = t.x0;
    row.forEach((cell, k) => {
      const number = k === 0 || k === 4;
      if (cell) texts.push({ kind: r ? "value" : "label", at: [number ? x + t.widths[k]! / 2 : x + 1.5, y + 1.4], text: cell, height: TABLE_TEXT, anchor: number ? "middle" : "start", view: "parts" });
      x += t.widths[k]!;
    });
  });
  let x = t.x0;
  for (const w of [0, ...t.widths]) {
    x += w;
    lines.push({ kind: "thin", points: [[x, t.y0], [x, t.y1]], view: "parts" });
  }
}

/**
 * A balloon for each item of the parts list in view `v`: a circle with the item's number, on a leader whose arrow ends
 * on an edge of one of its bodies — the edge furthest up and right in the view, so the leader runs out of the part.
 */
function balloons(t: PartsList, v: Projected, on: (q: V2 | V3) => V2, scale: number, bodies: BodyObservation[], lines: SheetLine[], texts: SheetText[], dimensions: SheetDimension[], view: string): void {
  const R = 4;
  const middle = on([(v.min[0] + v.max[0]) / 2, (v.min[1] + v.max[1]) / 2]);
  const half = (Math.hypot(v.max[0] - v.min[0], v.max[1] - v.min[1]) * scale) / 2;
  const used: V2[] = [];
  t.items.forEach((kind, i) => {
    const body = kind.find((b) => bodies.includes(b)) ?? kind[0]!;
    let tip: V2 | null = null;
    for (const e of body.edges) {
      const q = on(project(v.basis, e.midpoint));
      if (!tip || q[0] + q[1] > tip[0] + tip[1]) tip = q;
    }
    if (!tip) return;
    const d: V2 = [tip[0] - middle[0], tip[1] - middle[1]];
    const l = Math.hypot(d[0], d[1]) || 1;
    let dir: V2 = l < 1e-6 ? [Math.SQRT1_2, Math.SQRT1_2] : [d[0] / l, d[1] / l];
    // A balloon a step round from any earlier one, so two items' numbers never sit on each other.
    let c: V2 = [middle[0] + dir[0] * (half + 8), middle[1] + dir[1] * (half + 8)];
    for (let turn = 0; used.some((u) => Math.hypot(u[0] - c[0], u[1] - c[1]) < 2.5 * R) && turn < 12; turn++) {
      const a = Math.atan2(dir[1], dir[0]) + Math.PI / 8;
      dir = [Math.cos(a), Math.sin(a)];
      c = [middle[0] + dir[0] * (half + 8), middle[1] + dir[1] * (half + 8)];
    }
    used.push(c);
    const toTip: V2 = [tip[0] - c[0], tip[1] - c[1]], tl = Math.hypot(toTip[0], toTip[1]) || 1;
    lines.push({ kind: "dimension", points: circle(c, R), view }, { kind: "dimension", points: [[c[0] + (toTip[0] / tl) * R, c[1] + (toTip[1] / tl) * R], tip], view });
    arrow(lines, tip, toTip, view);
    texts.push({ kind: "dimension", at: [c[0], c[1] - TEXT / 2], text: String(i + 1), height: TEXT, anchor: "middle", view });
    dimensions.push({ view, kind: "balloon", value: i + 1, text: String(i + 1), of: kind.map((b) => b.id).join(", ") });
  });
}

/** The hole table's text height and row height, mm. */
const TABLE_TEXT = 2.5, TABLE_ROW = 5;

/** The hole table's place and rows: one row per hole (tag, X, Y from its view's datum corner, and its callout once per callout). */
interface HoleTable extends Box {
  rows: string[][];
  /** Each body row's group callout, aligned with `rows.slice(1)`: the SIZE column repeats it on the first row after a break. */
  callouts: string[];
  widths: number[];
  /** Rows under one header; more rows go in another block to the left. */
  perBlock: number;
  /** The rows (after the header) drawn on this sheet; the rest go on further sheets. */
  shown: number;
}

/**
 * Where the hole table goes: at the sheet's right edge, on the title block, as tall as the room above it allows, in
 * blocks side by side when it is taller, at most a third of the sheet's width (one block at least): the rows past
 * that go on further sheets, so a part with hundreds of holes still has room for its views (IC1-17). Null when the
 * sheet calls out no hole. It does not depend on the scale.
 */
function holeTable(p: Prepared, H: number): HoleTable | null {
  if (!p.groups.length) return null;
  const W = SHEET_SIZES[p.input.sheet.size][0];
  const views = new Set(p.groups.map((g) => g.view));
  const datums = new Map(p.views.map((v) => [v.spec.id, v.min]));
  // A row names the view it is located in when the sheet locates holes in more than one: a section by its letter,
  // since its caption is `SECTION A-A`.
  const name = (id: string) => {
    const v = p.views.find((x) => x.spec.id === id)!;
    return v.spec.view === "section" ? `SECTION ${v.letter}` : id.toUpperCase();
  };
  const rows: string[][] = [["HOLE", "X", "Y", "SIZE"]];
  const callouts: string[] = [];
  let tag = 0;
  for (const g of p.groups) {
    const min = datums.get(g.view)!;
    const callout = `${views.size > 1 ? `${name(g.view)}: ` : ""}${g.text}`;
    g.centres.forEach((c, i) => {
      rows.push([`H${++tag}`, fmt(c[0] - min[0]), fmt(c[1] - min[1]), i ? "" : callout]);
      callouts.push(callout);
    });
  }
  const widths = [0, 1, 2, 3].map((k) => Math.max(...rows.map((r) => r[k]!.length * TABLE_TEXT * 0.9)) + 3);
  const y0 = MARGIN + TITLE_ROW * TITLE_ROWS;
  const perBlock = Math.max(2, Math.floor((H - MARGIN - y0) / TABLE_ROW) - 1);
  const width = widths.reduce((a, b) => a + b, 0);
  const room = Math.max(1, Math.floor((W - 3 * MARGIN) / 3 / width));
  const blocks = Math.min(Math.ceil((rows.length - 1) / perBlock), room);
  // A table that goes on: the last block here leaves its last row free for the words that say so.
  const shown = rows.length - 1 > blocks * perBlock ? blocks * perBlock - 1 : rows.length - 1;
  return { x0: W - MARGIN - blocks * width, x1: W - MARGIN, y0, y1: y0 + (Math.min(perBlock, shown) + 1) * TABLE_ROW, rows, callouts, widths, perBlock, shown };
}

/**
 * The hole table drawn: a grid of thin lines, a header row on each block. The first row after a break (another block,
 * the next sheet) repeats its group's callout: the size column is the only place a hole's size appears, so a shop
 * reading the later sheet would otherwise have no diameter for the holes listed after the break.
 */
function drawTable(t: HoleTable, lines: SheetLine[], texts: SheetText[]): void {
  const [header, ...all] = t.rows;
  const body = all.slice(0, t.shown);
  const width = t.widths.reduce((a, b) => a + b, 0);
  for (let b = 0; b * t.perBlock < body.length; b++) {
    const rows = [header!, ...body.slice(b * t.perBlock, (b + 1) * t.perBlock)];
    const x0 = t.x1 - (b + 1) * width, top = t.y0 + rows.length * TABLE_ROW;
    rows.forEach((row, r) => {
      const y = top - (r + 1) * TABLE_ROW;
      lines.push({ kind: "thin", points: [[x0, y], [x0 + width, y]], view: "holes" });
      let x = x0;
      const first = r === 1 ? t.callouts[b * t.perBlock] : undefined;
      row.forEach((cell, k) => {
        const text = k === 3 && !cell ? first : cell;
        if (text) texts.push({ kind: r ? "value" : "label", at: [k === 1 || k === 2 ? x + t.widths[k]! - 1.5 : x + 1.5, y + 1.4], text, height: TABLE_TEXT, anchor: k === 1 || k === 2 ? "end" : "start", view: "holes" });
        x += t.widths[k]!;
      });
    });
    lines.push({ kind: "thin", points: [[x0, top], [x0 + width, top]], view: "holes" });
    let x = x0;
    for (const w of [0, ...t.widths]) {
      x += w;
      lines.push({ kind: "thin", points: [[x, t.y0], [x, top]], view: "holes" });
    }
  }
}

/** Draw a sheet. */
export function renderSheet(input: SheetInput): SheetScene {
  const { fits: _, ...scene } = compose(prepare(input), input.sheet.scale);
  return scene;
}

/**
 * The largest ISO 5455 scale at which the sheet's views fit (no "do not fit" warning). A view at its own scale keeps
 * it; a detail keeps its ratio to the view it enlarges. When none fits, the smallest scale.
 */
export function fitScale(input: Omit<SheetInput, "sheet"> & { sheet: DrawingSheet }): number {
  const prepared = prepare(input);
  return ISO_SCALES.find((s) => compose(prepared, s).fits) ?? ISO_SCALES[ISO_SCALES.length - 1]!;
}

/** The box round lines and texts, or null when there are none. */
function boundsOf(lines: SheetLine[], texts: SheetText[]): Box | null {
  const b: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const take = (q: V2) => {
    b.x0 = Math.min(b.x0, q[0]);
    b.y0 = Math.min(b.y0, q[1]);
    b.x1 = Math.max(b.x1, q[0]);
    b.y1 = Math.max(b.y1, q[1]);
  };
  for (const l of lines) l.points.forEach(take);
  for (const t of texts) textCorners(t).forEach(take);
  return Number.isFinite(b.x0) ? b : null;
}

/** A circle as a closed polyline. */
const circle = (c: V2, r: number): V2[] => Array.from({ length: 65 }, (_, i) => [c[0] + r * Math.cos((i / 64) * 2 * Math.PI), c[1] + r * Math.sin((i / 64) * 2 * Math.PI)] as V2);

/**
 * A section's cutting line on a view that sees its plane edge on (ISO 128-44): a thin chain line with thick ends,
 * across the view, an arrow at each end in the direction the section's viewer looks, and the letter at each end.
 */
function cuttingLine(section: Projected, v: Projected, on: (q: V2) => V2, scale: number, lines: SheetLine[], texts: SheetText[]): void {
  const { point, normal } = section.spec.section!;
  const n = unit(normal);
  if (Math.abs(dot(n, v.basis.toViewer)) > 1e-6) return;
  const p = project(v.basis, point);
  const d2 = project(v.basis, cross(n, v.basis.toViewer)), n2 = project(v.basis, n);
  const dl = Math.hypot(d2[0], d2[1]) || 1, nl = Math.hypot(n2[0], n2[1]) || 1;
  const d: V2 = [d2[0] / dl, d2[1] / dl], look: V2 = [-n2[0] / nl, -n2[1] / nl];
  // Across the view: from its corner furthest one way along the line to the corner furthest the other way.
  const corners: V2[] = [[v.min[0], v.min[1]], [v.max[0], v.min[1]], [v.min[0], v.max[1]], [v.max[0], v.max[1]]];
  const ts = corners.map((q) => (q[0] - p[0]) * d[0] + (q[1] - p[1]) * d[1]);
  const over = 4 / scale;
  const a = on([p[0] + d[0] * (Math.min(...ts) - over), p[1] + d[1] * (Math.min(...ts) - over)]);
  const b = on([p[0] + d[0] * (Math.max(...ts) + over), p[1] + d[1] * (Math.max(...ts) + over)]);
  const id = v.spec.id;
  lines.push({ kind: "center", points: [a, b], view: id });
  for (const [end, outward] of [[a, [-d[0], -d[1]]], [b, d]] as [V2, V2][]) {
    lines.push({ kind: "visible", points: [end, [end[0] - outward[0] * 5, end[1] - outward[1] * 5]], view: id });
    const tip: V2 = [end[0] + look[0] * 7, end[1] + look[1] * 7];
    lines.push({ kind: "dimension", points: [end, tip], view: id });
    arrow(lines, tip, look, id);
    texts.push({ kind: "label", at: [tip[0] + outward[0] * 3, tip[1] + outward[1] * 3 - TEXT / 2], text: section.letter!, height: TEXT, anchor: "middle", view: id });
  }
}

/** An angular dimension at a vertex: an arc between the two rays, arrowheads at its ends, the angle beside it. */
function angular(lines: SheetLine[], texts: SheetText[], v: V2, a: V2, b: V2, text: string, view: string): void {
  const la = Math.hypot(a[0] - v[0], a[1] - v[1]), lb = Math.hypot(b[0] - v[0], b[1] - v[1]);
  if (la < 1e-6 || lb < 1e-6) return;
  const ua: V2 = [(a[0] - v[0]) / la, (a[1] - v[1]) / la], ub: V2 = [(b[0] - v[0]) / lb, (b[1] - v[1]) / lb];
  const theta = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1])));
  const turn = ua[0] * ub[1] - ua[1] * ub[0] >= 0 ? 1 : -1;
  // The arc sits inside the shorter ray; where it would be cramped, beyond the rays, which extension lines reach.
  const r = Math.max(10, 0.6 * Math.min(la, lb));
  const start = Math.atan2(ua[1], ua[0]);
  const at = (phi: number, rr = r): V2 => [v[0] + rr * Math.cos(phi), v[1] + rr * Math.sin(phi)];
  for (const [u, l] of [[ua, la], [ub, lb]] as [V2, number][])
    if (r > l) lines.push({ kind: "dimension", points: [[v[0] + u[0] * (l + 1.5), v[1] + u[1] * (l + 1.5)], [v[0] + u[0] * (r + 2), v[1] + u[1] * (r + 2)]], view });
  const steps = Math.max(8, Math.ceil(theta / 0.05));
  lines.push({ kind: "dimension", points: Array.from({ length: steps + 1 }, (_, i) => at(start + (turn * theta * i) / steps)), view });
  const end = start + turn * theta;
  arrow(lines, at(start), [Math.sin(start) * turn, -Math.cos(start) * turn], view);
  arrow(lines, at(end), [-Math.sin(end) * turn, Math.cos(end) * turn], view);
  const mid = at(start + (turn * theta) / 2, r + 3);
  texts.push({ kind: "dimension", at: [mid[0], mid[1] - TEXT / 2.6], text, height: TEXT, anchor: mid[0] >= v[0] ? "start" : "end", view });
}

const scaleText = (s: number) => (s >= 1 ? `${fmt(s)}:1` : `1:${fmt(1 / s)}`);

/** The width of a boxed cell of text (a frame's cell, a datum letter, a basic dimension). */
const cellWidth = (text: string) => Math.max(TEXT * 1.6, text.length * TEXT * 0.72 + 2.4);

/** A rectangle of thin lines, its lower left corner at (x, y). */
function boxLines(lines: SheetLine[], x: number, y: number, w: number, h: number, view: string): void {
  lines.push({ kind: "dimension", points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], view });
}

/**
 * A frame's cells after its symbol: the zone (Ø, its size, a material condition), then each datum. A material
 * condition is written (M) or (L): the sheet's fonts (Helvetica in a PDF, a DXF's text style) have no circled letter.
 */
function frameCells(ann: Extract<Annotation, { type: "featureControlFrame" }>): string[] {
  const m = (x?: string) => (x === "M" ? " (M)" : x === "L" ? " (L)" : "");
  return [`${ann.diameterZone ? "Ø" : ""}${fmt(ann.tolerance)}${m(ann.modifier)}`, ...(ann.datums ?? []).map((d) => `${d.letter}${m(d.modifier)}`)];
}

/**
 * A characteristic's symbol (ISO 1101 / ASME Y14.5) as lines in a square of side `s` about (cx, cy). Drawn, not
 * typed: no font of the sheet's three outputs has these glyphs, and a line is the same in SVG, DXF and PDF.
 */
function symbolLines(c: string, cx: number, cy: number, s: number): V2[][] {
  const h = s / 2;
  const circle = (r: number, x = cx, y = cy): V2[] => Array.from({ length: 25 }, (_, i) => [x + r * Math.cos((i * Math.PI) / 12), y + r * Math.sin((i * Math.PI) / 12)] as V2);
  const arc = (r: number, y: number, close: boolean): V2[] => {
    const pts = Array.from({ length: 13 }, (_, i) => [cx + r * Math.cos((i * Math.PI) / 12), y + r * Math.sin((i * Math.PI) / 12)] as V2);
    return close ? [...pts, pts[0]!] : pts;
  };
  const arrowHead = (x: number, y: number): V2[] => [[x - h * 0.3, y - h * 0.35], [x, y], [x + h * 0.05, y - h * 0.45]];
  switch (c) {
    case "straightness": return [[[cx - h, cy], [cx + h, cy]]];
    case "flatness": return [[[cx - h, cy - h * 0.45], [cx + h * 0.5, cy - h * 0.45], [cx + h, cy + h * 0.45], [cx - h * 0.5, cy + h * 0.45], [cx - h, cy - h * 0.45]]];
    case "circularity": return [circle(h * 0.8)];
    case "cylindricity": return [circle(h * 0.6), [[cx - h, cy - h * 0.9], [cx - h * 0.2, cy + h * 0.9]], [[cx + h * 0.2, cy - h * 0.9], [cx + h, cy + h * 0.9]]];
    case "profileLine": return [arc(h * 0.85, cy - h * 0.5, false)];
    case "profileSurface": return [arc(h * 0.85, cy - h * 0.5, true)];
    case "angularity": return [[[cx + h, cy - h * 0.8], [cx - h, cy - h * 0.8], [cx + h * 0.6, cy + h * 0.8]]];
    case "perpendicularity": return [[[cx - h, cy - h * 0.8], [cx + h, cy - h * 0.8]], [[cx, cy - h * 0.8], [cx, cy + h * 0.9]]];
    case "parallelism": return [[[cx - h * 0.7, cy - h * 0.8], [cx - h * 0.1, cy + h * 0.8]], [[cx + h * 0.1, cy - h * 0.8], [cx + h * 0.7, cy + h * 0.8]]];
    case "position": return [circle(h * 0.6), [[cx - h, cy], [cx + h, cy]], [[cx, cy - h], [cx, cy + h]]];
    case "concentricity": return [circle(h * 0.35), circle(h * 0.8)];
    case "symmetry": return [[[cx - h * 0.5, cy + h * 0.6], [cx + h * 0.5, cy + h * 0.6]], [[cx - h, cy], [cx + h, cy]], [[cx - h * 0.5, cy - h * 0.6], [cx + h * 0.5, cy - h * 0.6]]];
    case "circularRunout": return [[[cx - h * 0.5, cy - h * 0.8], [cx + h * 0.4, cy + h * 0.8]], arrowHead(cx + h * 0.4, cy + h * 0.8)];
    case "totalRunout": return [[[cx - h * 0.8, cy - h * 0.8], [cx, cy + h * 0.8]], [[cx - h * 0.1, cy - h * 0.8], [cx + h * 0.7, cy + h * 0.8]], [[cx - h * 0.8, cy - h * 0.8], [cx - h * 0.1, cy - h * 0.8]], arrowHead(cx, cy + h * 0.8), arrowHead(cx + h * 0.7, cy + h * 0.8)];
    default: return [];
  }
}

/** How a view shows one of the document's annotations, or null when the annotation does not lie in the view. */
function annotationOn(ann: Annotation, bodies: BodyObservation[], basis: ViewBasis):
  | { kind: "linear"; a: V3; b: V3; value: number; text: string; basic: boolean }
  | { kind: "radial"; center: V3; rim: V3; value: number; text: string; diameter: boolean; basic: boolean; pitch: boolean }
  | { kind: "angular"; vertex: V3; a: V3; b: V3; value: number; text: string }
  | { kind: "note"; at: V3; text: string }
  | { kind: "finish"; at: V3; roughness?: number; requirement: "any" | "required" | "prohibited"; process?: string }
  | { kind: "frame"; anchor: V3; characteristic: string; cells: string[] }
  | { kind: "datum"; anchor: V3; letter: string }
  | null {
  if (ann.type === "featureControlFrame") return { kind: "frame", anchor: project(basis, resolveAnchor(ann.anchor, bodies)), characteristic: ann.characteristic, cells: frameCells(ann) };
  if (ann.type === "datumFeature") return { kind: "datum", anchor: project(basis, resolveAnchor(ann.anchor, bodies)), letter: ann.letter };
  if (ann.type === "surfaceFinish") {
    // A finish goes on the surface it names: a view turned away from that face would put its leader on another
    // face's line, and a shop would finish the wrong surface. A point anchor names no face, so every view may draw it.
    const face = faceNormal(ann.anchor, bodies);
    if (face && dot(face, basis.toViewer) < -1e-6) return null;
    return { kind: "finish", at: project(basis, resolveAnchor(ann.anchor, bodies)), ...(ann.roughness !== undefined ? { roughness: ann.roughness } : {}), requirement: ann.requirement ?? "any", ...(ann.process ? { process: ann.process } : {}) };
  }
  const flat = (d: V3) => Math.abs(dot(d, basis.toViewer)) <= 1e-6 * Math.max(1, len(d));
  if (ann.type === "linearDimension") {
    const a = resolveAnchor(ann.a, bodies), b = resolveAnchor(ann.b, bodies);
    let d = sub(b, a);
    if (ann.axis) {
      // Along one axis: the dimension is that axis's part of the distance, and the view must hold that axis.
      const i = ann.axis === "x" ? 0 : ann.axis === "y" ? 1 : 2;
      const e: V3 = [0, 0, 0];
      e[i] = 1;
      if (!flat(e)) return null;
      d = [0, 0, 0];
      d[i] = b[i] - a[i];
    } else if (!flat(d)) return null;
    const value = len(d);
    const pa = project(basis, a), pd = project(basis, d);
    return { kind: "linear", a: pa, b: [pa[0] + pd[0], pa[1] + pd[1], pa[2]], value, text: ann.label ?? `${fmt(value)}${toleranceSuffix(value, ann.tolerance)}`, basic: ann.tolerance?.basic === true };
  }
  if (ann.type === "radialDimension") {
    const diameter = ann.measure === "diameter";
    let c: V3, r: V3;
    if (ann.rim) {
      c = resolveAnchor(ann.center, bodies);
      r = resolveAnchor(ann.rim, bodies);
      // About a round feature's centre (a bolt circle round a bore): the radius is square to its axis, so the rim is
      // taken into the plane of the centre's circle (a hole's rim on the flange's face, the bore's on the hub's top).
      const axis = ann.center.type === "group" && ann.center.kind === "centre" && ann.center.of?.length === 1 ? resolveCircle(ann.center.of[0]!, bodies)?.normal : undefined;
      // It is drawn where the circle is one: in the views that look along the axis.
      if (axis && Math.abs(dot(axis, basis.toViewer)) < 0.9999) return null;
      if (axis) {
        // The leader goes to the circle between two holes (30° below across the view), never through one.
        const radius = len(sub(sub(r, times(axis, dot(sub(r, c), axis))), c));
        r = add(c, add(times(basis.right, radius * Math.cos(Math.PI / 6)), times(basis.up, -radius * Math.sin(Math.PI / 6))));
      }
      if (!flat(sub(r, c))) return null;
    } else {
      // A circular edge picked in the editor: its centre, normal and radius as the rebuild has them now.
      const edge = resolveCircle(ann.center, bodies);
      if (!edge || Math.abs(dot(edge.normal, basis.toViewer)) < 0.9999) return null;
      c = edge.center;
      r = add(c, times(add(basis.right, basis.up), edge.radius * Math.SQRT1_2));
    }
    const radius = len(sub(r, c));
    const value = diameter ? radius * 2 : radius;
    // Between two centres (a bolt circle): the circle through the holes is drawn as a centre line.
    const pitch = !!ann.rim && !!centreOf(ann.center, bodies) && !!centreOf(ann.rim, bodies);
    return { kind: "radial", center: project(basis, c), rim: project(basis, r), value, diameter, text: ann.label ?? `${diameter ? "Ø" : "R"}${fmt(value)}${toleranceSuffix(value, ann.tolerance)}`, basic: ann.tolerance?.basic === true, pitch };
  }
  if (ann.type === "angularDimension" && ann.vertex) {
    const v = resolveAnchor(ann.vertex, bodies), a = resolveAnchor(ann.a, bodies), b = resolveAnchor(ann.b, bodies);
    const da = sub(a, v), db = sub(b, v), normal = cross(da, db);
    if (len(normal) < 1e-9 * Math.max(1, len(da) * len(db)) || Math.abs(dot(unit(normal), basis.toViewer)) < 1 - 1e-6) return null;
    const value = (Math.acos(Math.max(-1, Math.min(1, dot(da, db) / (len(da) * len(db))))) * 180) / Math.PI;
    return { kind: "angular", vertex: project(basis, v), a: project(basis, a), b: project(basis, b), value, text: ann.label ?? `${value.toFixed(1)}°` };
  }
  const at = ann.textAt ?? ("anchor" in ann && ann.anchor ? resolveAnchor(ann.anchor, bodies) : annotationAnchorPoint(ann));
  return { kind: "note", at: project(basis, at), text: annotationText(ann) };
}

/** A filled arrowhead with its tip at `tip`, pointing along `dir`. */
function arrow(lines: SheetLine[], tip: V2, dir: V2, view?: string): void {
  const l = Math.hypot(dir[0], dir[1]) || 1;
  const u: V2 = [dir[0] / l, dir[1] / l], n: V2 = [-u[1], u[0]];
  const back: V2 = [tip[0] - u[0] * 3, tip[1] - u[1] * 3];
  lines.push({ kind: "arrow", points: [tip, [back[0] + n[0] * 0.5, back[1] + n[1] * 0.5], [back[0] - n[0] * 0.5, back[1] - n[1] * 0.5]], ...(view ? { view } : {}) });
}

/** A linear dimension between two sheet points: extension lines, the dimension line `distance` out along `normal`, arrows and the text. */
function linear(lines: SheetLine[], texts: SheetText[], a: V2, b: V2, normal: V2, distance: number, text: string, view: string, boxed = false): void {
  const out = (p: V2, d: number): V2 => [p[0] + normal[0] * d, p[1] + normal[1] * d];
  const da = out(a, distance), db = out(b, distance);
  lines.push({ kind: "dimension", points: [out(a, 1.5), out(a, distance + 2)], view }, { kind: "dimension", points: [out(b, 1.5), out(b, distance + 2)], view }, { kind: "dimension", points: [da, db], view });
  arrow(lines, da, [da[0] - db[0], da[1] - db[1]], view);
  arrow(lines, db, [db[0] - da[0], db[1] - da[1]], view);
  const mid: V2 = [(da[0] + db[0]) / 2, (da[1] + db[1]) / 2];
  // The text reads from the bottom or from the right of the sheet (ISO 129-1): along the line, above it.
  let angle = (Math.atan2(db[1] - da[1], db[0] - da[0]) * 180) / Math.PI;
  if (angle > 90 || angle <= -90) angle += angle > 0 ? -180 : 180;
  const rad = (angle * Math.PI) / 180;
  const at: V2 = [mid[0] - Math.sin(rad) * 1.2, mid[1] + Math.cos(rad) * 1.2];
  texts.push({ kind: "dimension", at, text, height: TEXT, anchor: "middle", ...(Math.abs(angle) > 1e-9 ? { rotate: angle } : {}), view });
  if (boxed) {
    // A basic dimension's text is boxed: the box turns with the text about the text's baseline middle.
    const w = cellWidth(text), c = Math.cos(rad), s = Math.sin(rad);
    const corner = (u: number, v: number): V2 => [at[0] + u * c - v * s, at[1] + u * s + v * c];
    lines.push({ kind: "dimension", points: [corner(-w / 2, -1.2), corner(w / 2, -1.2), corner(w / 2, TEXT + 1.2), corner(-w / 2, TEXT + 1.2), corner(-w / 2, -1.2)], view });
  }
}

/** What the title block says: the sheet's own words, then the document's data. An unknown field is empty, never guessed. */
function titleOf(sheet: DrawingSheet, doc: ThreeDDocument, bodies: BodyObservation[], materials: readonly EngineeringMaterial[]): Record<string, string> {
  const t = sheet.title ?? {};
  const data = bodies.map((b) => bodyMetaOf(doc, b)?.engineering);
  /** A field every shown body agrees on. */
  const same = <T>(pick: (e: NonNullable<(typeof data)[number]>) => T | undefined): T | undefined => {
    const values = data.map((e) => (e ? pick(e) : undefined));
    return values.length && values.every((v) => v !== undefined && v === values[0]) ? values[0] : undefined;
  };
  const material = same((e) => e.material);
  const row = material ? findMaterial(material, materials) : null;
  const grams = bodies.map((b) => b.mass.grams);
  const mass = grams.length && grams.every((g) => g !== undefined) ? grams.reduce((a, g) => a! + g!, 0)! : undefined;
  return {
    title: t.title ?? doc.name,
    number: t.drawingNumber ?? same((e) => e.partNumber) ?? "",
    revision: t.revision ?? "",
    material: material ? (row?.designationEn ? `${material} (${row.designationEn})` : material) : "",
    finish: same((e) => e.finish) ?? "",
    mass: mass === undefined ? "" : mass >= 1000 ? `${fmt(mass / 1000)} kg` : `${fmt(mass)} g`,
    scale: scaleText(sheet.scale),
    sheet: sheet.size,
    projection: sheet.projection === "first-angle" ? "FIRST ANGLE" : "THIRD ANGLE",
    units: "mm",
    tolerance: t.tolerance ?? "",
    standard: t.standard ?? "",
    drawnBy: t.drawnBy ?? "",
    checkedBy: t.checkedBy ?? "",
    date: t.date ?? "",
    company: t.company ?? "",
  };
}

/**
 * A sans character's advance as a share of the text's height. `height` is a capital's and the SVG's font is 1.4 times it
 * (drawing-output.ts); Helvetica's average advance is about 0.5 of its size. Taken wide, so measured text fits.
 */
const CHAR_ADVANCE = 0.7;
/** The smallest capital height a value is set at on one line before it wraps onto two (mm). */
const READABLE = 1.8;

/**
 * A title-block value set inside its cell of `width` mm: on one line at `base`, or smaller down to {@link READABLE}, or,
 * when that is not enough (a finish such as "waterjet cut, holes drilled and tapped …", 77 characters in a 55 mm cell),
 * on two lines split at a space, at the height that fits the longer. Never under 1.2 mm.
 */
function valueLines(value: string, base: number, width: number): { lines: string[]; height: number } {
  const room = width - 3;
  const one = Math.min(base, room / (CHAR_ADVANCE * Math.max(1, value.length)));
  const spaces = [...value.matchAll(/ /g)].map((m) => m.index!);
  if (one >= READABLE || !spaces.length) return { lines: [value], height: Math.max(1.2, one) };
  const at = spaces.reduce((best, i) => (Math.abs(i - value.length / 2) < Math.abs(best - value.length / 2) ? i : best));
  const lines = [value.slice(0, at), value.slice(at + 1)];
  const longest = Math.max(lines[0]!.length, lines[1]!.length);
  return { lines, height: Math.max(1.2, Math.min(READABLE + 0.4, room / (CHAR_ADVANCE * longest))) };
}

/** The title block: a grid at the sheet's lower right, each cell a small label over its value. */
function titleBlock(lines: SheetLine[], texts: SheetText[], t: Record<string, string>, x: number, y: number): void {
  const rows: [string, string, number][][] = [
    [["DRAWN", t.drawnBy!, 45], ["CHECKED", t.checkedBy!, 45], ["DATE", t.date!, 45], ["PROJECTION", t.projection!, 45]],
    [["SCALE", t.scale!, 30], ["SHEET", t.sheet!, 30], ["UNITS", t.units!, 30], ["GENERAL TOLERANCE", t.tolerance!, 40], ["GD&T STANDARD", t.standard!, 50]],
    [["MATERIAL", t.material!, 90], ["FINISH", t.finish!, 55], ["MASS", t.mass!, 35]],
    [["DRAWING NO.", t.number!, 110], ["REV", t.revision!, 20], ["COMPANY", t.company!, 50]],
    [["TITLE", t.title!, TITLE_W]],
  ];
  const h = TITLE_ROW * rows.length;
  lines.push({ kind: "frame", points: [[x, y], [x + TITLE_W, y], [x + TITLE_W, y + h], [x, y + h], [x, y]] });
  rows.forEach((cells, r) => {
    const y0 = y + r * TITLE_ROW;
    if (r) lines.push({ kind: "thin", points: [[x, y0], [x + TITLE_W, y0]] });
    let cx = x;
    for (const [label, value, w] of cells) {
      if (cx > x) lines.push({ kind: "thin", points: [[cx, y0], [cx, y0 + TITLE_ROW]] });
      texts.push({ kind: "label", at: [cx + 1.2, y0 + TITLE_ROW - 2.6], text: label, height: 1.8, anchor: "start" });
      if (value) {
        const { lines: set, height } = valueLines(value, label === "TITLE" ? 3.6 : 3, w);
        // One line stands on the cell's floor at 1.8 mm; two stand 1.4 heights apart, the second above the first, below the label.
        set.forEach((text, i) => texts.push({ kind: label === "TITLE" ? "title" : "value", at: [cx + 1.5, y0 + (set.length > 1 ? 1 + (set.length - 1 - i) * height * 1.4 : 1.8)], text, height, anchor: "start" }));
      }
      cx += w;
    }
  });
}

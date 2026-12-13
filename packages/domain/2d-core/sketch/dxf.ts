/**
 * `sketchToDxf` — a sketch as a DXF drawing, the 2D CAD interchange every laser cutter, CNC post, CAM
 * package and drafting tool reads.
 *
 * WHY THIS IS NOT A SCENE BACKEND. SVG and PDF are pictures: they are rendered from `sketchToScene2D`'s
 * `Scene2D`, where a circle has already become a polyline of 48 chords. DXF is a GEOMETRY format — a
 * machine reading it wants the circle, the arc and the ellipse themselves, because a tool path cut
 * along 48 chords is 48 facets on the part. So this writer reads the `Sketch` directly and emits each
 * segment as the exact DXF entity that is the same curve:
 *
 *   line → LINE · circle → CIRCLE · arc → ARC · ellipse / ellipseArc → ELLIPSE
 *   spline with `nurbs` → SPLINE (its own degree, knots and weights)
 *   spline without `nurbs` (the Catmull-Rom interpolant) → SPLINE, EXACTLY: each Catmull-Rom span is a
 *   cubic, and a cubic is a Bézier, so the chain is written as a degree-3 B-spline with triple interior
 *   knots. Nothing is fitted; the DXF curve is the sketch's curve.
 *
 * `curves: "polyline"` is the other honest mode, for the many cutter front-ends that cannot read
 * SPLINE or ELLIPSE: every segment becomes an LWPOLYLINE, arcs and circles through BULGES (which are
 * exact), ellipses and splines through the sketch's own samples (`sketchSegmentSamples` — the drawing
 * the user sees), and each flattened curve is reported as an `approximation`.
 *
 * THE FILE. DXF R2000 (AC1015), because ELLIPSE, SPLINE and LWPOLYLINE do not exist in R12. An R2000
 * file is only readable when its skeleton is complete — handles, owner pointers, the nine symbol
 * tables, the two block records and their blocks, the root dictionary — so all of it is written, and
 * `$HANDSEED` names the first handle not used. Units travel in `$INSUNITS`. Each entity carries its
 * sketch id as XDATA under the writing application's name (`application`, default `COMMANDAGI`), so a re-import can
 * tell which segment it is.
 *
 * WHAT DOES NOT TRAVEL, SAID. A DXF has no constraint model: dimensions and geometric constraints are
 * relations, and a DXF LINE is two numbers. They are reported (one `info` degradation with the count)
 * rather than dropped silently. Sketch coordinates are Y-up and so is DXF, so nothing is flipped.
 *
 * Domain-free and dependency-free, like everything in `packages/domain/2d-core`
 * (`scripts/check-graphics-boundary.mjs`).
 */

import type { Vec2 } from "../2d/geometry.js";
import type { Degradation } from "../2d/runtime.js";
import { ellipseFrame, ellipseParam, type EllipseFrame } from "../geometry/curves/ellipse.js";
import { expandKnots, knotVectorFor } from "../geometry/curves/nurbs.js";
import type { Sketch, SketchId, SketchSegment } from "./model.js";
import { sketchSegmentSamples } from "./scene.js";

/** Drawing units, as `$INSUNITS` codes them. */
export type SketchDxfUnit = "unitless" | "in" | "ft" | "mm" | "cm" | "m";

const INSUNITS: Record<SketchDxfUnit, number> = { unitless: 0, in: 1, ft: 2, mm: 4, cm: 5, m: 6 };

export interface SketchDxfOptions {
  /** What one sketch unit is. Default `mm`, the CAD sketch's length unit. */
  unit?: SketchDxfUnit;
  /**
   * `exact` (default): each segment as the DXF entity that IS its curve. `polyline`: everything as
   * LWPOLYLINE — exact for lines, arcs and circles (bulges), sampled for ellipses and splines.
   */
  curves?: "exact" | "polyline";
  /** Write construction geometry (on its own dashed layer). Default true. */
  construction?: boolean;
  /**
   * The registered application the XDATA is filed under: the product that writes the file, as a DXF name (upper case,
   * letters, digits and `_`). Default `COMMANDAGI`.
   */
  application?: string;
}

/** The layers a sketch is written on. Construction is dashed; projected geometry is the model's. */
const SKETCH_DXF_LAYERS = {
  profile: "PROFILE",
  construction: "CONSTRUCTION",
  projected: "PROJECTED",
} as const;

export interface SketchDxf {
  /** The DXF file, CRLF line endings, ASCII. */
  dxf: string;
  /** What the sketch holds that the file does not, each naming the entity where there is one. */
  degradations: Degradation[];
  /** Entities written to the ENTITIES section — one per exported segment. */
  entities: number;
}

/** The XDATA application every entity's sketch id is filed under, unless the writer names its own. */
const SKETCH_DXF_APPID = "COMMANDAGI";
/** A product's name as a DXF symbol name: upper case, letters, digits and `_` (an empty name is the default). */
const dxfAppId = (name: string | undefined): string => (name ?? "").toUpperCase().replace(/[^A-Z0-9_]+/g, "_").slice(0, 31) || SKETCH_DXF_APPID;

/* ── the group-code writer ────────────────────────────────────────────────────────────────────── */

/**
 * A number as DXF text: never an exponent (not every reader parses one), never `-0`, at most ten
 * decimals — a nanometre on a millimetre drawing, far below any machine's resolution.
 */
function num(v: number): string {
  if (!Number.isFinite(v))
    throw new Error(`sketchToDxf: a non-finite coordinate (${v}) reached the writer`);
  // `toFixed`, not `String`: String(1e-10) is "1e-10", which is the exponent this function exists to
  // refuse. Trailing zeros are trimmed; a value that rounds to zero is written "0", never "-0".
  const s = v.toFixed(10).replace(/\.?0+$/, "");
  return s === "" || s === "-0" || s === "0" ? "0" : s;
}

/** One handle sequence for the whole file; every section's writer allocates from it. */
interface Handles {
  next: number;
}

class Writer {
  private readonly out: string[] = [];
  constructor(private readonly handles: Handles) {}
  /** Allocate a handle. Hex, upper-case, as AutoCAD writes them. */
  handle(): string {
    return (this.handles.next++).toString(16).toUpperCase();
  }
  /** The first handle not yet allocated — `$HANDSEED`. */
  get seed(): string {
    return this.handles.next.toString(16).toUpperCase();
  }
  pair(code: number, value: string | number): void {
    this.out.push(String(code), typeof value === "number" ? num(value) : value);
  }
  /** An integer-valued group (70, 71, 90 …) — written without the decimal formatter. */
  int(code: number, value: number): void {
    this.out.push(String(code), String(Math.trunc(value)));
  }
  xy(code: number, p: Vec2): void {
    this.pair(code, p.x);
    this.pair(code + 10, p.y);
    this.pair(code + 20, 0);
  }
  text(): string {
    return this.out.join("\r\n") + "\r\n";
  }
}

/* ── curve conversions ────────────────────────────────────────────────────────────────────────── */

const TAU = Math.PI * 2;
const wrapAngle = (a: number): number => ((a % TAU) + TAU) % TAU;
const deg = (rad: number): number => (wrapAngle(rad) * 180) / Math.PI;

/**
 * The Catmull-Rom interpolant (`geometry/curves/spline.ts`) as a chain of cubic Béziers.
 *
 * Span i runs p1 → p2 with tangents (p2 − p0)/2 and (p3 − p1)/2, so its Bézier handles are
 * p1 + (p2 − p0)/6 and p2 − (p3 − p1)/6 — the Hermite-to-Bézier identity, exact. The neighbour lookup
 * is `sampleSpline`'s own, INCLUDING its closed-curve indexing (the closing point is appended before
 * indices wrap), because the point of this conversion is to be the same curve the sketch draws, not a
 * tidier one.
 */
function catmullRomBeziers(control: readonly Vec2[], closed = false): Vec2[] {
  if (control.length < 2) return [];
  if (control.length === 2) {
    const [a, b] = [control[0]!, control[1]!];
    const at = (t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    return [a, at(1 / 3), at(2 / 3), b];
  }
  const pts = closed ? [...control, control[0]!] : [...control];
  const n = pts.length;
  const get = (i: number): Vec2 =>
    closed ? pts[(i + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!;
  const out: Vec2[] = [get(0)];
  for (let i = 0; i < n - 1; i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    out.push(
      { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p2,
    );
  }
  return out;
}

interface DxfSpline {
  degree: number;
  knots: number[];
  poles: Vec2[];
  weights: number[] | null;
  closed: boolean;
  periodic: boolean;
}

/** A Bézier chain (3k+1 points) as a clamped degree-3 B-spline: knots 0⁴ 1³ 2³ … k⁴. */
function bezierChainSpline(bez: Vec2[], closed: boolean): DxfSpline {
  const spans = (bez.length - 1) / 3;
  const knots = [0, 0, 0, 0];
  for (let i = 1; i < spans; i++) knots.push(i, i, i);
  knots.push(spans, spans, spans, spans);
  return { degree: 3, knots, poles: bez, weights: null, closed, periodic: false };
}

/**
 * A sketch NURBS as a DXF spline. Clamped curves go across as they are. A PERIODIC curve is stored
 * the OCCT way (`nPoles` poles, `nPoles + 1` knots) and DXF wants the unwrapped form de Boor runs on,
 * so the first `degree` poles are repeated and the knot vector extended by one period at each end —
 * the same closure `geometry/curves/nurbs.ts` evaluates over.
 */
function nurbsSpline(poles: Vec2[], seg: Extract<SketchSegment, { type: "spline" }>): DxfSpline {
  const nurbs = seg.nurbs!;
  const flat = expandKnots(knotVectorFor(nurbs, poles.length));
  const w = nurbs.weights ?? null;
  const rational = !!w && w.some((x) => Math.abs(x - w[0]!) > 1e-12);
  if (!nurbs.periodic) {
    return {
      degree: nurbs.degree,
      knots: flat,
      poles,
      weights: rational ? w : null,
      closed: false,
      periodic: false,
    };
  }
  const d = nurbs.degree;
  const n = poles.length;
  const period = flat[flat.length - 1]! - flat[0]!;
  const outPoles = [...poles];
  const outW = w ? [...w] : null;
  const outFlat = [...flat];
  for (let i = 0; i < d; i++) {
    outPoles.push(poles[i % n]!);
    if (outW) outW.push(w![i % n]!);
    outFlat.push(flat[i + 1]! + period);
  }
  const head: number[] = [];
  for (let i = 0; i < d; i++) head.unshift(flat[flat.length - 2 - i]! - period);
  return {
    degree: d,
    knots: [...head, ...outFlat],
    poles: outPoles,
    weights: rational ? outW : null,
    closed: true,
    periodic: true,
  };
}

/* ── the file ─────────────────────────────────────────────────────────────────────────────────── */

/**
 * The sketch as a DXF R2000 file: one entity per segment (exact curves by default), layers
 * `PROFILE` / `CONSTRUCTION` (dashed) / `PROJECTED`, the sketch id on every entity as XDATA.
 */
export function sketchToDxf(sketch: Sketch, options: SketchDxfOptions = {}): SketchDxf {
  const unit = options.unit ?? "mm";
  const mode = options.curves ?? "exact";
  const withConstruction = options.construction ?? true;
  const appId = dxfAppId(options.application);
  const degradations: Degradation[] = [];
  const pt = (id: SketchId): Vec2 | null => {
    const p = sketch.points[id];
    return p ? { x: p.x, y: p.y } : null;
  };

  // Which segments are written, resolved first so the tables and extents can be computed from them.
  const written: { seg: SketchSegment; layer: string; samples: Vec2[] }[] = [];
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
    if (seg.construction && !withConstruction) continue;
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
    const layer = seg.construction
      ? SKETCH_DXF_LAYERS.construction
      : seg.from != null
        ? SKETCH_DXF_LAYERS.projected
        : SKETCH_DXF_LAYERS.profile;
    written.push({ seg, layer, samples });
  }
  const constraints = sketch.constraintOrder.filter((c) => sketch.constraints[c]).length;
  if (constraints > 0) {
    degradations.push({
      code: "dxf-constraints-not-exported",
      detail: `${constraints} constraint(s) and dimension(s) are relations; DXF has no constraint model, so only the solved geometry is written`,
      severity: "info",
    });
  }

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const w of written) {
    for (const p of w.samples) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
  }
  if (!Number.isFinite(x0)) x0 = y0 = x1 = y1 = 0;

  const handles: Handles = { next: 1 };
  const w = new Writer(handles);
  // Handles for the skeleton, allocated up front so owner pointers can name them.
  const h = {
    vportTable: w.handle(),
    ltypeTable: w.handle(),
    layerTable: w.handle(),
    styleTable: w.handle(),
    viewTable: w.handle(),
    ucsTable: w.handle(),
    appidTable: w.handle(),
    dimstyleTable: w.handle(),
    blockRecordTable: w.handle(),
    rootDict: w.handle(),
    groupDict: w.handle(),
    plotStyleDict: w.handle(),
    plotStyleNormal: w.handle(),
    modelRecord: w.handle(),
    paperRecord: w.handle(),
  };

  const body = new Writer(handles);

  const table = (
    name: string,
    handle: string,
    count: number,
    entries: () => void,
    extra?: () => void,
  ) => {
    body.pair(0, "TABLE");
    body.pair(2, name);
    body.pair(5, handle);
    body.pair(330, "0");
    body.pair(100, "AcDbSymbolTable");
    body.int(70, count);
    extra?.();
    entries();
    body.pair(0, "ENDTAB");
  };
  const record = (type: string, owner: string, subclass: string, name: string, handleCode = 5) => {
    body.pair(0, type);
    body.pair(handleCode, body.handle());
    body.pair(330, owner);
    body.pair(100, "AcDbSymbolTableRecord");
    body.pair(100, subclass);
    body.pair(2, name);
    body.int(70, 0);
  };

  body.pair(0, "SECTION");
  body.pair(2, "CLASSES");
  body.pair(0, "ENDSEC");

  body.pair(0, "SECTION");
  body.pair(2, "TABLES");
  table("VPORT", h.vportTable, 1, () => {
    record("VPORT", h.vportTable, "AcDbViewportTableRecord", "*ACTIVE");
    body.pair(10, 0);
    body.pair(20, 0);
    body.pair(11, 1);
    body.pair(21, 1);
    body.pair(12, (x0 + x1) / 2);
    body.pair(22, (y0 + y1) / 2);
    body.pair(40, Math.max(y1 - y0, 1) * 1.2);
    body.pair(41, Math.max((x1 - x0) / Math.max(y1 - y0, 1e-9), 1e-3));
  });
  table("LTYPE", h.ltypeTable, 4, () => {
    const ltype = (name: string, description: string, pattern: number[]) => {
      record("LTYPE", h.ltypeTable, "AcDbLinetypeTableRecord", name);
      body.pair(3, description);
      body.int(72, 65);
      body.int(73, pattern.length);
      body.pair(
        40,
        pattern.reduce((s, x) => s + Math.abs(x), 0),
      );
      for (const e of pattern) {
        body.pair(49, e);
        body.int(74, 0);
      }
    };
    ltype("ByBlock", "", []);
    ltype("ByLayer", "", []);
    ltype("Continuous", "Solid line", []);
    ltype("DASHED", "Dashed __ __ __", [3, -1.5]);
  });
  const layers: { name: string; colour: number; ltype: string }[] = [
    { name: "0", colour: 7, ltype: "Continuous" },
    { name: SKETCH_DXF_LAYERS.profile, colour: 7, ltype: "Continuous" },
    { name: SKETCH_DXF_LAYERS.construction, colour: 8, ltype: "DASHED" },
    { name: SKETCH_DXF_LAYERS.projected, colour: 30, ltype: "Continuous" },
  ];
  table("LAYER", h.layerTable, layers.length, () => {
    for (const l of layers) {
      record("LAYER", h.layerTable, "AcDbLayerTableRecord", l.name);
      body.int(62, l.colour);
      body.pair(6, l.ltype);
      body.int(370, -3);
      body.pair(390, h.plotStyleNormal);
    }
  });
  table("STYLE", h.styleTable, 1, () => {
    record("STYLE", h.styleTable, "AcDbTextStyleTableRecord", "Standard");
    body.pair(40, 0);
    body.pair(41, 1);
    body.pair(50, 0);
    body.int(71, 0);
    body.pair(42, 2.5);
    body.pair(3, "txt");
    body.pair(4, "");
  });
  table("VIEW", h.viewTable, 0, () => {});
  table("UCS", h.ucsTable, 0, () => {});
  table("APPID", h.appidTable, 2, () => {
    record("APPID", h.appidTable, "AcDbRegAppTableRecord", "ACAD");
    record("APPID", h.appidTable, "AcDbRegAppTableRecord", appId);
  });
  table(
    "DIMSTYLE",
    h.dimstyleTable,
    1,
    () => record("DIMSTYLE", h.dimstyleTable, "AcDbDimStyleTableRecord", "Standard", 105),
    () => {
      body.pair(100, "AcDbDimStyleTable");
      body.int(71, 0);
    },
  );
  table("BLOCK_RECORD", h.blockRecordTable, 2, () => {
    for (const [handle, name] of [
      [h.modelRecord, "*Model_Space"],
      [h.paperRecord, "*Paper_Space"],
    ] as const) {
      body.pair(0, "BLOCK_RECORD");
      body.pair(5, handle);
      body.pair(330, h.blockRecordTable);
      body.pair(100, "AcDbSymbolTableRecord");
      body.pair(100, "AcDbBlockTableRecord");
      body.pair(2, name);
    }
  });
  body.pair(0, "ENDSEC");

  body.pair(0, "SECTION");
  body.pair(2, "BLOCKS");
  for (const [owner, name, paper] of [
    [h.modelRecord, "*Model_Space", false],
    [h.paperRecord, "*Paper_Space", true],
  ] as const) {
    body.pair(0, "BLOCK");
    body.pair(5, body.handle());
    body.pair(330, owner);
    body.pair(100, "AcDbEntity");
    if (paper) body.int(67, 1);
    body.pair(8, "0");
    body.pair(100, "AcDbBlockBegin");
    body.pair(2, name);
    body.int(70, 0);
    body.xy(10, { x: 0, y: 0 });
    body.pair(3, name);
    body.pair(1, "");
    body.pair(0, "ENDBLK");
    body.pair(5, body.handle());
    body.pair(330, owner);
    body.pair(100, "AcDbEntity");
    if (paper) body.int(67, 1);
    body.pair(8, "0");
    body.pair(100, "AcDbBlockEnd");
  }
  body.pair(0, "ENDSEC");

  body.pair(0, "SECTION");
  body.pair(2, "ENTITIES");
  let entities = 0;
  const begin = (type: string, layer: string, subclass: string) => {
    body.pair(0, type);
    body.pair(5, body.handle());
    body.pair(330, h.modelRecord);
    body.pair(100, "AcDbEntity");
    body.pair(8, layer);
    body.pair(100, subclass);
    entities++;
  };
  const xdata = (id: SketchId) => {
    body.pair(1001, appId);
    body.pair(1000, id);
  };
  const lwpolyline = (
    id: SketchId,
    layer: string,
    verts: { p: Vec2; bulge?: number }[],
    closed: boolean,
  ) => {
    begin("LWPOLYLINE", layer, "AcDbPolyline");
    body.int(90, verts.length);
    body.int(70, closed ? 1 : 0);
    body.pair(43, 0);
    for (const v of verts) {
      body.pair(10, v.p.x);
      body.pair(20, v.p.y);
      if (v.bulge) body.pair(42, v.bulge);
    }
    xdata(id);
  };
  const spline = (id: SketchId, layer: string, s: DxfSpline) => {
    begin("SPLINE", layer, "AcDbSpline");
    body.pair(210, 0);
    body.pair(220, 0);
    body.pair(230, 1);
    body.int(70, 8 | (s.closed ? 1 : 0) | (s.periodic ? 2 : 0) | (s.weights ? 4 : 0));
    body.int(71, s.degree);
    body.int(72, s.knots.length);
    body.int(73, s.poles.length);
    body.int(74, 0);
    body.pair(42, 1e-10);
    body.pair(43, 1e-10);
    for (const k of s.knots) body.pair(40, k);
    if (s.weights) for (const x of s.weights) body.pair(41, x);
    for (const p of s.poles) body.xy(10, p);
    xdata(id);
  };
  const ellipse = (id: SketchId, layer: string, f: EllipseFrame, t0: number, t1: number) => {
    begin("ELLIPSE", layer, "AcDbEllipse");
    body.xy(10, f.center);
    body.xy(11, { x: f.majorDir.x * f.a, y: f.majorDir.y * f.a });
    body.pair(210, 0);
    body.pair(220, 0);
    body.pair(230, 1);
    body.pair(40, f.a > 0 ? f.b / f.a : 1);
    body.pair(41, t0);
    body.pair(42, t1);
    xdata(id);
  };

  for (const { seg, layer, samples } of written) {
    const id = seg.id;
    switch (seg.type) {
      case "line": {
        const a = pt(seg.a)!;
        const b = pt(seg.b)!;
        if (mode === "polyline") {
          lwpolyline(id, layer, [{ p: a }, { p: b }], false);
          break;
        }
        begin("LINE", layer, "AcDbLine");
        body.xy(10, a);
        body.xy(11, b);
        xdata(id);
        break;
      }
      case "circle": {
        const c = pt(seg.center)!;
        if (mode === "polyline") {
          // Two half-circle bulges (tan(π/4) = 1): the exact circle, closed.
          lwpolyline(
            id,
            layer,
            [
              { p: { x: c.x + seg.radius, y: c.y }, bulge: 1 },
              { p: { x: c.x - seg.radius, y: c.y }, bulge: 1 },
            ],
            true,
          );
          break;
        }
        begin("CIRCLE", layer, "AcDbCircle");
        body.xy(10, c);
        body.pair(40, seg.radius);
        xdata(id);
        break;
      }
      case "arc": {
        // The drawn arc: CCW from start, on the START radius (`sketchSegmentSamples`), to the end's angle.
        const c = pt(seg.center)!;
        const st = pt(seg.start)!;
        const en = pt(seg.end)!;
        const r = Math.hypot(st.x - c.x, st.y - c.y);
        const a0 = Math.atan2(st.y - c.y, st.x - c.x);
        let a1 = Math.atan2(en.y - c.y, en.x - c.x);
        if (a1 <= a0) a1 += TAU;
        if (mode === "polyline") {
          const endOnRadius = { x: c.x + Math.cos(a1) * r, y: c.y + Math.sin(a1) * r };
          lwpolyline(
            id,
            layer,
            [{ p: st, bulge: Math.tan((a1 - a0) / 4) }, { p: endOnRadius }],
            false,
          );
          break;
        }
        begin("ARC", layer, "AcDbCircle");
        body.xy(10, c);
        body.pair(40, r);
        body.pair(100, "AcDbArc");
        body.pair(50, deg(a0));
        body.pair(51, deg(a1));
        xdata(id);
        break;
      }
      case "ellipse":
      case "ellipseArc": {
        if (mode === "polyline") {
          degradations.push({
            code: "dxf-curve-flattened",
            detail: `${seg.type} "${id}" written as ${samples.length - 1} chords`,
            severity: "approximation",
            nodeId: id,
          });
          const closedPts = seg.type === "ellipse" ? samples.slice(0, -1) : samples;
          lwpolyline(
            id,
            layer,
            closedPts.map((p) => ({ p })),
            seg.type === "ellipse",
          );
          break;
        }
        const f = ellipseFrame(pt(seg.center)!, pt(seg.focus)!, seg.minorRadius);
        if (seg.type === "ellipse") {
          ellipse(id, layer, f, 0, TAU);
        } else {
          const t0 = ellipseParam(f, pt(seg.start)!);
          let t1 = ellipseParam(f, pt(seg.end)!);
          if (t1 <= t0) t1 += TAU;
          ellipse(id, layer, f, wrapAngle(t0), wrapAngle(t0) + (t1 - t0));
        }
        break;
      }
      case "spline": {
        const ctrl = seg.points.map(pt).filter((p): p is Vec2 => !!p);
        if (mode === "polyline") {
          degradations.push({
            code: "dxf-curve-flattened",
            detail: `spline "${id}" written as ${samples.length - 1} chords`,
            severity: "approximation",
            nodeId: id,
          });
          const closed = !!seg.closed && !seg.nurbs;
          lwpolyline(
            id,
            layer,
            (closed ? samples.slice(0, -1) : samples).map((p) => ({ p })),
            closed,
          );
          break;
        }
        spline(
          id,
          layer,
          seg.nurbs
            ? nurbsSpline(ctrl, seg)
            : bezierChainSpline(
                catmullRomBeziers(ctrl, seg.closed),
                !!seg.closed && ctrl.length > 2,
              ),
        );
        break;
      }
    }
  }
  body.pair(0, "ENDSEC");

  body.pair(0, "SECTION");
  body.pair(2, "OBJECTS");
  body.pair(0, "DICTIONARY");
  body.pair(5, h.rootDict);
  body.pair(330, "0");
  body.pair(100, "AcDbDictionary");
  body.int(281, 1);
  body.pair(3, "ACAD_GROUP");
  body.pair(350, h.groupDict);
  body.pair(3, "ACAD_PLOTSTYLENAME");
  body.pair(350, h.plotStyleDict);
  body.pair(0, "DICTIONARY");
  body.pair(5, h.groupDict);
  body.pair(330, h.rootDict);
  body.pair(100, "AcDbDictionary");
  body.int(281, 1);
  body.pair(0, "ACDBDICTIONARYWDFLT");
  body.pair(5, h.plotStyleDict);
  body.pair(330, h.rootDict);
  body.pair(100, "AcDbDictionary");
  body.int(281, 1);
  body.pair(3, "Normal");
  body.pair(350, h.plotStyleNormal);
  body.pair(100, "AcDbDictionaryWithDefault");
  body.pair(340, h.plotStyleNormal);
  body.pair(0, "ACDBPLACEHOLDER");
  body.pair(5, h.plotStyleNormal);
  body.pair(330, h.plotStyleDict);
  body.pair(0, "ENDSEC");
  body.pair(0, "EOF");

  // The header last in code, first in the file: `$HANDSEED` must name a handle nothing above used.
  const head = new Writer(handles);
  head.pair(0, "SECTION");
  head.pair(2, "HEADER");
  head.pair(9, "$ACADVER");
  head.pair(1, "AC1015");
  head.pair(9, "$HANDSEED");
  head.pair(5, body.seed);
  head.pair(9, "$INSUNITS");
  head.int(70, INSUNITS[unit]);
  head.pair(9, "$MEASUREMENT");
  head.int(70, unit === "in" || unit === "ft" ? 0 : 1);
  head.pair(9, "$EXTMIN");
  head.xy(10, { x: x0, y: y0 });
  head.pair(9, "$EXTMAX");
  head.xy(10, { x: x1, y: y1 });
  head.pair(0, "ENDSEC");

  return { dxf: head.text() + body.text(), degradations, entities };
}

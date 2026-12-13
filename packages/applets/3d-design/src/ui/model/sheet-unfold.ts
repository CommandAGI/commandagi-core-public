/**
 * SHEET METAL ON THE KERNEL: edge flanges (a bend position, end offsets, bend reliefs, corner reliefs), folds along a
 * line (through a cutout too), a thin-walled part recognised as base + flanges, and the flat pattern of the whole part
 * or of chosen bends, with its bend lines, and its refold (docs/research/cad-kernels.md § CommandAGI's weaknesses 3).
 *
 * The flat pattern is developed step by step, in the order the part was built. The part is held as PIECES, each a
 * solid in the folded part's coordinates with the CHAIN of motions that take it to its place in the result (nearest
 * first). A flattened flange's tab is built on its parent piece and moved by the parent's chain; its wall joins the
 * pieces with its own unfold motion first. A flange left bent is built on the parent and moved with it. A fold splits
 * every piece at its bend: what moved gets the fold's unfold motion (and, left bent, the fold again where the parent now
 * is). A motion is a rotation about an axis, then a shift. Flat length along a chain = base + Σ (wall + bend
 * allowance) − Σ setbacks.
 *
 * A bend zone whose strip is not a whole rectangle (a hole or a notch crosses the fold line) is bent as slices of at most
 * 5°, each turned rigidly to its place on the neutral fibre and made to overlap its neighbours by the gap the outer face
 * would open: a faceted bend, the cutout carried through it.
 */
import type { EdgeHandle, FaceHandle, OccApi, ShapeHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";
import { bendAllowance } from "./sheetmetal";

export type FlangePosition = "outside" | "materialInside" | "materialOutside";

/** A bend relief: its kind, its width along the bend and how far it runs past the bend. */
export interface Relief {
  kind: "none" | "rectangular" | "obround";
  width: number;
  depth: number;
}

/** A corner relief: where two bends meet, the shape cut from the sheet at their corner, into the sheet along `inward`. */
export interface CornerCut {
  kind: "square" | "round" | "tear";
  /** The corner, on the face the flanges rise from. */
  point: Vec3;
  /** The two directions into the sheet from the corner, along each bend line. */
  inward: [Vec3, Vec3];
  size: number;
}

export interface FlangeSpec {
  length: number;
  angle: number;
  thickness?: number;
  bendRadius?: number;
  position?: FlangePosition;
  startOffset?: number;
  endOffset?: number;
  relief?: Relief;
  corners?: CornerCut[];
}

export interface FoldSpec {
  /** The fold line's ends, on a face of the sheet. */
  line: [Vec3, Vec3];
  angle: number;
  bendRadius: number;
  thickness?: number;
  kFactor: number;
  /** Move the sheet on the other side of the line. */
  flip?: boolean;
  /** Bend to the sheet's other face. */
  reverse?: boolean;
  /** The side that moves and the side it bends to, given outright (a refold): they override `flip` and `reverse`. */
  toward?: Vec3;
  side?: Vec3;
  /** Only this stretch along the line bends (distances from `line[0]`): a refolded flange's width. */
  span?: [number, number];
}

/** One step of a sheet-metal part, on the folded body it was built on; `flat` false leaves it bent. */
export type SheetStep =
  | { kind: "flange"; name: string; body: ShapeHandle; edge: EdgeHandle; spec: FlangeSpec; flat?: boolean }
  | { kind: "fold"; name: string; body: ShapeHandle; spec: FoldSpec; flat?: boolean };

/** A bend as the developed part holds it, in the developed part's coordinates. */
export interface FlatBend {
  name: string;
  /** The bend angle (radians, unsigned). */
  angle: number;
  radius: number;
  thickness: number;
  kFactor: number;
  /** The developed length of the bend zone. */
  allowance: number;
  /** Toward the flat's normal (the face it is seen from), or away. */
  up: boolean;
  /** Where the bend zone starts and ends, each a line across the sheet. */
  lines: [[Vec3, Vec3], [Vec3, Vec3]];
  /** Across the zone, from where it starts to where it ends (the side that bends), and the side it bends to. */
  toward: Vec3;
  side: Vec3;
}

export interface Developed {
  shape: ShapeHandle;
  bends: FlatBend[];
  /** The normal of the flat's face the pattern is drawn from (the base sheet's face the first bend rises from). */
  normal: Vec3;
}

interface Motion {
  origin: Vec3;
  axis: Vec3;
  angle: number;
  shift: Vec3;
}

interface Piece {
  solid: ShapeHandle;
  chain: Motion[];
}

/** How near (mm) a step's line lies to the piece it is built on. */
const ON = 1e-4;

// ── vectors ──────────────────────────────────────────────────────────────────────────────────────────────────────

const { add, sub, scale: scl, dot, cross, normalize: unit, len } = V;

/** `p` turned by `angle` about the axis through `origin` along unit `axis` (Rodrigues). */
function turn(p: Vec3, origin: Vec3, axis: Vec3, angle: number): Vec3 {
  const v = sub(p, origin);
  const c = Math.cos(angle), s = Math.sin(angle);
  const r = add(add(scl(v, c), scl(cross(axis, v), s)), scl(axis, dot(axis, v) * (1 - c)));
  return add(origin, r);
}
const turnDir = (d: Vec3, axis: Vec3, angle: number): Vec3 => turn(d, [0, 0, 0], axis, angle);

const mapPoint = (chain: readonly Motion[], p: Vec3): Vec3 => chain.reduce((q, m) => add(turn(q, m.origin, m.axis, m.angle), m.shift), p);
const mapDir = (chain: readonly Motion[], d: Vec3): Vec3 => chain.reduce((q, m) => turnDir(q, m.axis, m.angle), d);

function move(occ: OccApi, shape: ShapeHandle, m: Motion): ShapeHandle {
  return occ.translate(occ.rotate(shape, m.origin, m.axis, m.angle), m.shift);
}
const moveAll = (occ: OccApi, shape: ShapeHandle, chain: readonly Motion[]) => chain.reduce((s, m) => move(occ, s, m), shape);

/** A prism: the polygon `q` swept `depth` along `dir`. */
function prism(occ: OccApi, q: Vec3[], dir: Vec3, depth: number): ShapeHandle {
  return occ.extrude(occ.makeFace(occ.makePolygon(q)), dir, depth);
}

/** Whether a shape holds any material (an empty cut answers an empty compound). */
function solidOrNull(occ: OccApi, s: ShapeHandle): ShapeHandle | null {
  try {
    return occ.getVolume(s) > 1e-9 ? s : null;
  } catch {
    return null;
  }
}

// ── the edge flange ──────────────────────────────────────────────────────────────────────────────────────────────

/** An edge flange as the kernel builds it: its bend line, frame, trim and the rim face the bend turns. */
export interface FlangeGeometry {
  A: Vec3;
  B: Vec3;
  D: Vec3;
  N: Vec3;
  W: Vec3;
  t: number;
  r: number;
  /** The bend angle signed so a turn about D takes W toward N; `theta` unsigned. */
  angle: number;
  theta: number;
  hinge: Vec3;
  rim: ShapeHandle;
  /** What the flange removes from its parent (the setback, the reliefs, the corner reliefs), or null. */
  trim: ShapeHandle | null;
}

/** The inner bend radius a flange uses: the given one, else the thickness (never zero: a bend needs a radius). */
const radiusOf = (t: number, r: number | undefined) => (r === undefined || r < 1e-3 ? Math.max(0.5, t) : r);

/** How far each bend position sets the bend line back from the edge (the mould-line setback, tan(θ/2)·…). */
export function flangeSetback(position: FlangePosition | undefined, theta: number, r: number, t: number): number {
  if (!position || position === "outside") return 0;
  const k = Math.tan(theta / 2);
  return position === "materialInside" ? (r + t) * k : r * k;
}

/** Where a flange's bend line lies (without building anything): its ends, frame, thickness and radius. */
export function flangeBendLine(occ: OccApi, shape: ShapeHandle, edge: EdgeHandle, spec: FlangeSpec): { A: Vec3; B: Vec3; D: Vec3; N: Vec3; W: Vec3; t: number; r: number } {
  const bend = occ.sheetBend(shape, edge, spec.angle, spec.thickness, spec.bendRadius);
  const t = bend.thickness, r = radiusOf(t, spec.bendRadius ?? bend.radius);
  const d = flangeSetback(spec.position, Math.abs(spec.angle), r, t);
  const edgeLength = len(sub(bend.end, bend.start));
  const s0 = spec.startOffset ?? 0, s1 = edgeLength - (spec.endOffset ?? 0);
  const at = (s: number) => add(add(bend.start, scl(bend.axis, s)), scl(bend.outward, -d));
  return { A: at(s0), B: at(s1), D: bend.axis, N: bend.normal, W: bend.outward, t, r };
}

/** The shape a corner relief cuts, through a sheet of thickness `t` under the face of normal `N`. */
function cornerTool(occ: OccApi, c: CornerCut, N: Vec3, t: number): ShapeHandle {
  const e = 0.01;
  const top = add(c.point, scl(N, e));
  if (c.kind === "square") {
    const [a, b] = c.inward.map((v) => scl(unit(v), c.size)) as [Vec3, Vec3];
    return prism(occ, [top, add(top, a), add(add(top, a), b), add(top, b)], scl(N, -1), t + 2 * e);
  }
  // A round is a hole of radius `size` at the corner; a tear a narrow one, `size` wide.
  const radius = c.kind === "round" ? c.size : c.size / 2;
  return occ.makeCylinder(top, scl(N, -1), radius, t + 2 * e);
}

function flangeGeometry(occ: OccApi, shape: ShapeHandle, edge: EdgeHandle, spec: FlangeSpec, what: string): FlangeGeometry {
  const bend = occ.sheetBend(shape, edge, spec.angle, spec.thickness, spec.bendRadius);
  const t = bend.thickness;
  const r = radiusOf(t, spec.bendRadius ?? bend.radius);
  const D = bend.axis, N = bend.normal, W = bend.outward;
  const theta = Math.abs(spec.angle);
  if (spec.position && spec.position !== "outside" && theta > 0.75 * Math.PI)
    throw new Error(`${what}: a bend of ${Math.round((theta * 180) / Math.PI)}° sits outside the edge; set its position to "outside"`);
  const edgeLength = len(sub(bend.end, bend.start));
  const s0 = spec.startOffset ?? 0, s1 = edgeLength - (spec.endOffset ?? 0);
  if (s1 - s0 < 1e-3) throw new Error(`${what}: its offsets (${s0} and ${spec.endOffset ?? 0} mm) leave nothing of the ${edgeLength.toFixed(2)} mm edge`);
  const d = flangeSetback(spec.position, theta, r, t);
  const at = (s: number, w: number, n = 0) => add(add(add(bend.start, scl(D, s)), scl(W, w)), scl(N, n));
  const A = at(s0, -d), B = at(s1, -d);
  const rim = occ.makeFace(occ.makePolygon([A, B, sub(B, scl(N, t)), sub(A, scl(N, t))]));
  let trim: ShapeHandle | null = null;
  const addTrim = (s: ShapeHandle) => (trim = trim ? occ.fuse(trim, s) : s);
  if (d > 1e-9) {
    // The setback: the material between the bend line and the edge, through the sheet with a margin each side.
    const e = 0.01, out = 1;
    const box = (sa: number, sb: number, wFrom: number) =>
      prism(occ, [at(sa, wFrom, e), at(sb, wFrom, e), at(sb, out, e), at(sa, out, e)], scl(N, -1), t + 2 * e);
    addTrim(box(s0, s1, -d));
    const relief = spec.relief;
    if (relief && relief.kind !== "none" && relief.width > 0) {
      // A relief where the bend stops short of the edge's end: the sheet beside it would tear without one.
      const w = relief.width, reach = d + relief.depth;
      const notch = (sa: number, sb: number) => {
        if (relief.kind === "rectangular") return box(sa, sb, -reach);
        const straight = box(sa, sb, -(reach - w / 2));
        const round = occ.makeCylinder(at((sa + sb) / 2, -(reach - w / 2), e), scl(N, -1), w / 2, t + 2 * e);
        return occ.fuse(straight, round);
      };
      if (s0 > 1e-6) addTrim(notch(Math.max(0, s0 - w), s0));
      if (edgeLength - s1 > 1e-6) addTrim(notch(s1, Math.min(edgeLength, s1 + w)));
    }
  }
  for (const c of spec.corners ?? []) addTrim(cornerTool(occ, c, N, t));
  return { A, B, D, N, W, t, r, angle: bend.angle, theta, hinge: add(A, scl(N, r)), rim, trim };
}

/** The flange's bend and wall, as one solid in the part's coordinates. */
function flangeWall(occ: OccApi, g: FlangeGeometry, length: number): ShapeHandle {
  const bend = occ.revolve(g.rim, g.hinge, g.D, g.angle);
  const Wbent = add(scl(g.W, Math.cos(g.theta)), scl(g.N, Math.sin(g.theta)));
  const wall = occ.extrude(occ.rotate(g.rim, g.hinge, g.D, g.angle), Wbent, length);
  return occ.fuse(bend, wall);
}

/** The sheet with an edge flange on `edge`: set back and relieved as its position, offsets and corners say. */
export function flangeSheet(occ: OccApi, shape: ShapeHandle, edge: EdgeHandle, spec: FlangeSpec, what = "flange"): ShapeHandle {
  const g = flangeGeometry(occ, shape, edge, spec, what);
  const parent = g.trim ? occ.cut(shape, g.trim) : shape;
  return occ.fuse(parent, flangeWall(occ, g, spec.length));
}

// ── the fold ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface FoldGeometry {
  D: Vec3;
  N: Vec3;
  W: Vec3;
  /** The side the sheet bends to: N, or −N reversed. */
  M: Vec3;
  t: number;
  r: number;
  kFactor: number;
  angle: number;
  theta: number;
  allowance: number;
  hinge: Vec3;
  /** The line on the sheet's face, its middle where the fold line is. */
  P: Vec3;
  Q: Vec3;
  /** Everything at s ≥ `from` (toward +1) or s ≤ `from` (toward −1) within the span, as a prism to cut with. */
  half: (from: number, toward: 1 | -1) => ShapeHandle;
}

/** The planar face of `shape` the line lies in (the largest such face), and its outward normal. */
function faceUnder(occ: OccApi, shape: ShapeHandle, P: Vec3, Q: Vec3, what: string): { normal: Vec3; level: number } {
  let best: { normal: Vec3; level: number; area: number } | null = null;
  for (const f of occ.getFaces(shape)) {
    let data;
    try {
      data = occ.getFaceGeometryData(f);
    } catch {
      continue;
    }
    if (data.type !== "plane") continue;
    const n = unit(occ.faceNormal(f));
    const c = occ.faceCenter(f);
    if (Math.abs(dot(sub(P, c), n)) > 1e-4 || Math.abs(dot(sub(Q, c), n)) > 1e-4) continue;
    const area = occ.getSurfaceArea(f);
    if (!best || area > best.area) best = { normal: n, level: dot(c, n), area };
  }
  if (!best) throw new Error(`${what}: its line does not lie on a flat face of the sheet`);
  return best;
}

/** The sheet's thickness under a face of normal `n` at `level`: the nearest parallel face facing the other way. */
function thicknessUnder(occ: OccApi, shape: ShapeHandle, n: Vec3, level: number): number {
  let best = Infinity;
  for (const f of occ.getFaces(shape)) {
    const m = unit(occ.faceNormal(f));
    if (dot(m, n) > -0.9999) continue;
    const gap = level - dot(occ.faceCenter(f), n);
    if (gap > 1e-6 && gap < best) best = gap;
  }
  if (!Number.isFinite(best)) throw new Error("the sheet has no face opposite the fold's face");
  return best;
}

function foldGeometry(occ: OccApi, shape: ShapeHandle, spec: FoldSpec, what: string): FoldGeometry {
  const [P, Q] = spec.line;
  if (len(sub(Q, P)) < 1e-6) throw new Error(`${what}: its line has no length`);
  const D = unit(sub(Q, P));
  const face = faceUnder(occ, shape, P, Q, what);
  const N = face.normal;
  const t = spec.thickness ?? thicknessUnder(occ, shape, N, face.level);
  const r = radiusOf(t, spec.bendRadius);
  const theta = Math.abs(spec.angle);
  const allowance = bendAllowance(theta, r, t, spec.kFactor);
  let W = spec.toward ? unit(sub(spec.toward, scl(D, dot(spec.toward, D)))) : unit(cross(N, D));
  if (!spec.toward && spec.flip) W = scl(W, -1);
  const M = spec.side ? (dot(spec.side, N) >= 0 ? N : scl(N, -1)) : spec.reverse ? scl(N, -1) : N;
  const angle = dot(cross(D, W), M) >= 0 ? theta : -theta;
  // The line's points on the sheet's face (a sketch on that face has them there already).
  const lift = (p: Vec3) => add(p, scl(N, face.level - dot(p, N)));
  const p0 = lift(P), q0 = lift(Q);
  const nearSide = sub(p0, scl(W, allowance / 2));
  const hinge = dot(M, N) < 0 ? add(nearSide, scl(N, -(t + r))) : add(nearSide, scl(N, r));
  // Half-spaces as big prisms: everything of the sheet past a plane through the line, normal W; within the span, if any.
  const { min, max } = occ.getBoundingBox(shape);
  const big = 4 * (len(sub(max, min)) + allowance + 10);
  const [a0, a1] = spec.span ? [spec.span[0] - 1e-3, spec.span[1] + 1e-3] : [-big, big];
  const half = (s: number, toward: 1 | -1) => {
    const o = add(add(p0, scl(W, s)), scl(N, big / 2));
    const a = add(o, scl(D, a0)), b = add(o, scl(D, a1));
    return prism(occ, [a, b, add(b, scl(W, toward * big)), add(a, scl(W, toward * big))], scl(N, -1), big);
  };
  return { D, N, W, M, t, r, kFactor: spec.kFactor, angle, theta, allowance, hinge, P: p0, Q: q0, half };
}

/** The fold's own unfold motion, and the rigid motion that folds the far side. */
function foldMotions(g: FoldGeometry): { unfold: Motion; fold: Motion } {
  const turned = add(scl(g.W, Math.cos(g.theta)), scl(g.M, Math.sin(g.theta)));
  return {
    unfold: { origin: g.hinge, axis: g.D, angle: -g.angle, shift: scl(g.W, g.allowance) },
    fold: { origin: g.hinge, axis: g.D, angle: g.angle, shift: scl(turned, -g.allowance) },
  };
}

/**
 * The bend zone of `shape` bent: the strip between the zone's two sides, turned as one revolve when it is a whole
 * rectangle across the sheet, else as overlapping slices of at most 5° (a cutout crosses the zone).
 */
function foldBend(occ: OccApi, g: FoldGeometry, shape: ShapeHandle): ShapeHandle | null {
  const h = g.allowance / 2;
  const strip = solidOrNull(occ, occ.cut(occ.cut(shape, g.half(-h, -1)), g.half(h, 1)));
  if (!strip) return null;
  const pts = occ.getVertices(strip).map((v) => occ.vertexPosition(v));
  const along = pts.map((p) => dot(sub(p, g.P), g.D));
  const a = Math.min(...along), b = Math.max(...along);
  const whole = (b - a) * g.allowance * g.t;
  const at = (x: number, s: number, n: number) => add(add(add(g.P, scl(g.D, x)), scl(g.W, s)), scl(g.N, n));
  // The rim spans the sheet's two faces under the line (the face is at n = 0, the other at −t).
  if (Math.abs(occ.getVolume(strip) - whole) <= 1e-6 * Math.max(1, whole)) {
    const rim = occ.makeFace(occ.makePolygon([at(a, -h, 0), at(b, -h, 0), at(b, -h, -g.t), at(a, -h, -g.t)]));
    return occ.revolve(rim, g.hinge, g.D, g.angle);
  }
  const n = Math.max(8, Math.ceil(g.theta / (Math.PI / 36)));
  const step = g.allowance / n;
  // Turned rigidly, neighbouring slices meet on the neutral fibre and open toward the outer face: each overlaps by that gap.
  const gap = Math.max(1e-3, (1 - g.kFactor) * g.t * (g.theta / n));
  let bent: ShapeHandle | null = null;
  for (let i = 0; i < n; i++) {
    const lo = -h + i * step - gap, hi = -h + (i + 1) * step + gap;
    const slice = solidOrNull(occ, occ.cut(occ.cut(strip, g.half(Math.max(-h, lo), -1)), g.half(Math.min(h, hi), 1)));
    if (!slice) continue;
    const mid = (i + 0.5) * step;
    const placed = occ.rotate(occ.translate(slice, scl(g.W, -mid)), g.hinge, g.D, g.angle * (mid / g.allowance));
    bent = bent ? occ.fuse(bent, placed) : placed;
  }
  return bent;
}

/** The sheet bent along the fold line: the near side stays, the bend zone turns, the far side follows it. */
export function foldSheet(occ: OccApi, shape: ShapeHandle, spec: FoldSpec, what = "fold"): ShapeHandle {
  const g = foldGeometry(occ, shape, spec, what);
  const h = g.allowance / 2;
  const near = solidOrNull(occ, occ.cut(shape, g.half(-h, 1)));
  const far = solidOrNull(occ, occ.cut(shape, g.half(h, -1)));
  if (!near || !far) throw new Error(`${what}: the line does not cross the sheet (one side of it is empty)`);
  const bend = foldBend(occ, g, shape);
  const m = foldMotions(g).fold;
  let out = occ.fuse(near, move(occ, far, m));
  if (bend) out = occ.fuse(out, bend);
  return out;
}

/** A refold: each bend an unfold flattened (in the unfolded part's coordinates), bent again, the last first. */
export function refoldSheet(occ: OccApi, shape: ShapeHandle, bends: readonly FlatBend[]): ShapeHandle {
  let out = shape;
  for (const b of [...bends].reverse()) {
    const [[a0, a1], [b0, b1]] = b.lines;
    const P = scl(add(a0, b0), 0.5), Q = scl(add(a1, b1), 0.5);
    // Only the bend's own width bends: what lies beyond the zone's centre line outside it is not this bend's.
    out = foldSheet(occ, out, {
      line: [P, Q], angle: b.angle, bendRadius: b.radius, thickness: b.thickness, kFactor: b.kFactor,
      toward: b.toward, side: b.side, span: [0, len(sub(Q, P))],
    }, `refold of ${b.name}`);
  }
  return out;
}

// ── the flat pattern ─────────────────────────────────────────────────────────────────────────────────────────────

/** The piece a step's line lies on (newest first), or a refusal naming the step. */
function pieceUnder(occ: OccApi, pieces: readonly Piece[], a: Vec3, b: Vec3, name: string, whole = false): Piece {
  // A flange's edge is probed at its middle: an edge that ends on a neighbouring flange touches it without growing from
  // it. A fold's line is probed whole: its middle may be over a hole.
  const mid = scl(add(a, b), 0.5);
  const d = scl(unit(sub(b, a)), 1e-3);
  const probe = whole ? occ.makeLineEdge(a, b) : occ.makeLineEdge(sub(mid, d), add(mid, d));
  for (let i = pieces.length - 1; i >= 0; i--) if (occ.measureDistance(probe, pieces[i]!.solid) <= ON) return pieces[i]!;
  throw new Error(`unfold: ${name} lies on no sheet of the part`);
}

/**
 * The part of `base` (the flat sheet before the first step) with `steps`, in the order they were built, developed: each
 * step marked `flat` (every one when none is marked) flattened, the others left bent where their parents now are. Its
 * flattened bends, in its coordinates. Throws when a step grows from nothing the steps before it made.
 */
export function developSheet(occ: OccApi, base: ShapeHandle, steps: readonly SheetStep[], kFactor: number): Developed {
  let pieces: Piece[] = [{ solid: base, chain: [] }];
  let model = base;
  let normal: Vec3 | null = null;
  const bends: FlatBend[] = [];
  const all = !steps.some((s) => s.flat !== undefined);
  for (const step of steps) {
    const flat = all || !!step.flat;
    if (step.kind === "flange") {
      const g = flangeGeometry(occ, step.body, step.edge, step.spec, step.name);
      const parent = pieceUnder(occ, pieces, g.A, g.B, `the edge of ${step.name}`);
      normal ??= mapDir(parent.chain, g.N);
      const allowance = bendAllowance(g.theta, g.r, g.t, kFactor);
      if (g.trim) model = occ.cut(model, moveAll(occ, g.trim, parent.chain));
      const wall = flangeWall(occ, g, step.spec.length);
      if (!flat) {
        model = occ.fuse(model, moveAll(occ, wall, parent.chain));
        pieces.push({ solid: wall, chain: parent.chain });
        continue;
      }
      model = occ.fuse(model, moveAll(occ, occ.extrude(g.rim, g.W, step.spec.length + allowance), parent.chain));
      const own: Motion = { origin: g.hinge, axis: g.D, angle: -g.angle, shift: scl(g.W, allowance) };
      pieces.push({ solid: wall, chain: [own, ...parent.chain] });
      const at = (s: number): [Vec3, Vec3] => [mapPoint(parent.chain, add(g.A, scl(g.W, s))), mapPoint(parent.chain, add(g.B, scl(g.W, s)))];
      const side = mapDir(parent.chain, g.N);
      bends.push({
        name: step.name, angle: g.theta, radius: g.r, thickness: g.t, kFactor, allowance,
        up: dot(side, normal) > 0, lines: [at(0), at(allowance)], toward: mapDir(parent.chain, g.W), side,
      });
      continue;
    }
    const spec = { ...step.spec, kFactor };
    const g = foldGeometry(occ, step.body, spec, step.name);
    const parent = pieceUnder(occ, pieces, g.P, g.Q, `the line of ${step.name}`, true);
    normal ??= mapDir(parent.chain, g.N);
    const { unfold, fold } = foldMotions(g);
    const h = g.allowance / 2;
    // Left bent, the fold is made again where its parent now is: its line, sides and bend moved with the parent.
    let again: Motion | null = null;
    if (!flat) {
      const where: FoldSpec = {
        ...spec, line: [mapPoint(parent.chain, g.P), mapPoint(parent.chain, g.Q)],
        toward: mapDir(parent.chain, g.W), side: mapDir(parent.chain, g.M),
      };
      model = foldSheet(occ, model, where, step.name);
      again = foldMotions(foldGeometry(occ, model, { ...where, line: where.line }, step.name)).fold;
    }
    const bend = foldBend(occ, g, parent.solid);
    // Every piece is split at the bend: what lies beyond it moves with the fold, and unfolds by its motion first.
    const next: Piece[] = [];
    for (const p of pieces) {
      const stays = solidOrNull(occ, occ.cut(p.solid, g.half(-h, 1)));
      const goes = solidOrNull(occ, occ.cut(p.solid, g.half(h, -1)));
      if (stays) next.push({ solid: stays, chain: p.chain });
      if (goes) next.push({ solid: move(occ, goes, fold), chain: again ? [unfold, ...p.chain, again] : [unfold, ...p.chain] });
    }
    if (bend) next.push({ solid: bend, chain: parent.chain });
    pieces = next;
    if (!flat) continue;
    const at = (s: number): [Vec3, Vec3] => [mapPoint(parent.chain, add(g.P, scl(g.W, s))), mapPoint(parent.chain, add(g.Q, scl(g.W, s)))];
    const side = mapDir(parent.chain, g.M);
    bends.push({
      name: step.name, angle: g.theta, radius: g.r, thickness: g.t, kFactor, allowance: g.allowance,
      up: dot(side, normal) > 0, lines: [at(-h), at(h)], toward: mapDir(parent.chain, g.W), side,
    });
  }
  return { shape: occ.unifyFaces(model), bends, normal: normal ?? [0, 0, 1] };
}

/**
 * The bends of the developed parts this process built, by the shape: the rebuild reads them for the flat pattern's
 * drawing, its table and a refold (the boundary answers a body; the bends are what that body was developed from). Bounded.
 */
const DEVELOPED = new Map<ShapeHandle, Developed>();
export function rememberDeveloped(d: Developed): void {
  DEVELOPED.set(d.shape, d);
  while (DEVELOPED.size > 64) DEVELOPED.delete(DEVELOPED.keys().next().value!);
}
export const developedOf = (shape: ShapeHandle): Developed | undefined => DEVELOPED.get(shape);

// ── convert to sheet metal ───────────────────────────────────────────────────────────────────────────────────────

/** A thin-walled part as sheet metal: its base plate and the flanges that rebuild its walls, in the order to build them. */
export interface Converted {
  plate: ShapeHandle;
  thickness: number;
  /** Each flange: a point at the middle of its edge on the plate's inner face (where the walls rise from), its spec. */
  flanges: { at: Vec3; spec: FlangeSpec }[];
}

/**
 * Recognise a thin-walled part from a face of its base wall: the base wall (its outer face's outline, one thickness), and
 * each wall joined to it along a straight edge of that outline, by a sharp edge (bent at `bendRadius`) or by a
 * cylindrical bend (its own radius). Each wall becomes an edge flange set inside the outline (its outer face where the
 * wall's was), as long as the wall is. Walls whose ends meet are ripped there: the later one starts where the earlier
 * one's setback leaves the sheet. Refuses a wall that is not planar or not of the base's thickness.
 */
export function recognizeSheet(occ: OccApi, shape: ShapeHandle, picked: FaceHandle, bendRadius: number | undefined): Converted {
  const faces = occ.getFaces(shape);
  const plane = (f: FaceHandle) => {
    try {
      return occ.getFaceGeometryData(f).type === "plane";
    } catch {
      return false;
    }
  };
  if (!plane(picked)) throw new Error("convert: pick a flat face of the base wall");
  // The base wall's two faces: the picked one and the parallel one facing the other way, nearest; the outer is the larger.
  const n0 = unit(occ.faceNormal(picked)), c0 = occ.faceCenter(picked);
  let other: { f: FaceHandle; gap: number } | null = null;
  for (const f of faces) {
    if (f === picked || !plane(f) || dot(unit(occ.faceNormal(f)), n0) > -0.9999) continue;
    const gap = dot(sub(c0, occ.faceCenter(f)), n0);
    if (gap > 1e-6 && (!other || gap < other.gap)) other = { f, gap };
  }
  if (!other) throw new Error("convert: the picked face has no face opposite it: this is not a wall of one thickness");
  const t = other.gap;
  const outer = occ.getSurfaceArea(picked) >= occ.getSurfaceArea(other.f) ? picked : other.f;
  const nOut = unit(occ.faceNormal(outer));
  // The plate: the outer face's outline, made `t` thick inward.
  const plate = occ.extrude(occ.makeFace(occ.makeWire(outerLoop(occ, outer))), scl(nOut, -1), t);
  const r0 = bendRadius ?? t;
  const flanges: Converted["flanges"] = [];
  for (const e of outerLoop(occ, outer)) {
    const data = occ.getEdgeGeometryData(e);
    if (data.type !== "line") continue;
    const P0 = data.start, P1 = data.end;
    const D = unit(sub(P1, P0));
    // The face across this edge: a wall's outer face (a sharp edge), or a cylinder (a bend) and the wall beyond it.
    const across = faces.find((f) => f !== outer && occ.getEdges(f).some((x) => sameEdge(occ, x, e)));
    if (across === undefined) continue;
    let wall: FaceHandle | undefined, r = r0;
    if (plane(across)) wall = across;
    else {
      const g = occ.getFaceGeometryData(across);
      if (g.type !== "cylinder") throw new Error("convert: a wall meets the base through a face that is neither flat nor a cylinder");
      r = (g as { radius: number }).radius - t;
      // The wall is the flat face beyond the bend: it shares the bend's other straight edge.
      const far = occ.getEdges(across).filter((x) => {
        if (sameEdge(occ, x, e)) return false;
        const d = occ.getEdgeGeometryData(x);
        return d.type === "line" && Math.abs(Math.abs(dot(unit(sub(d.end, d.start)), D)) - 1) < 1e-6;
      });
      wall = faces.find((f) => f !== across && plane(f) && occ.getEdges(f).some((x) => far.some((y) => sameEdge(occ, x, y))));
      if (r < 1e-3) throw new Error("convert: a bend's radius is smaller than the wall's thickness");
    }
    if (wall === undefined) continue;
    const nW = unit(occ.faceNormal(wall));
    if (Math.abs(dot(nW, D)) > 1e-6) throw new Error("convert: a wall is not square to its edge of the base");
    const theta = Math.acos(Math.max(-1, Math.min(1, dot(nOut, nW))));
    if (theta < 1e-3) continue;
    // The wall's direction away from the base, and its length from the virtual sharp (the base's outer edge line).
    const out = unit(cross(D, nW));
    const dirUp = dot(out, nOut) < 0 ? out : scl(out, -1);
    const reach = Math.max(...occ.getVertices(wall).map((v) => dot(sub(occ.vertexPosition(v), P0), dirUp)));
    // The wall must be one thickness: a face parallel to it, facing the other way, `t` inside.
    const wc = occ.faceCenter(wall);
    const backs = faces.filter((f) => f !== wall && plane(f) && dot(unit(occ.faceNormal(f)), nW) < -0.9999).map((f) => dot(sub(wc, occ.faceCenter(f)), nW)).filter((g) => g > 1e-6);
    const backing = backs.length ? Math.min(...backs) : Infinity;
    if (Math.abs(backing - t) > 1e-4)
      throw new Error(`convert: a wall is ${Number.isFinite(backing) ? `${backing.toFixed(3)} mm` : "not"} thick where the base is ${t.toFixed(3)} mm: the walls must be one thickness`);
    const length = reach - (r + t) * Math.tan(theta / 2);
    if (length <= 1e-6) continue;
    // The flange's edge: this edge's twin on the plate's inner face.
    const at = add(scl(add(P0, P1), 0.5), scl(nOut, -t));
    flanges.push({ at, spec: { length, angle: theta, thickness: t, bendRadius: r, position: "materialInside" } });
  }
  if (!flanges.length) throw new Error("convert: no wall rises from the picked face's wall: there is nothing to make flanges of");
  return { plate, thickness: t, flanges };
}

/** The edges of a face's outer loop (the loop of the longest boundary, when it has holes). */
function outerLoop(occ: OccApi, face: FaceHandle): EdgeHandle[] {
  const edges = occ.getEdges(face);
  const ends = edges.map((e) => occ.getVertices(e).map((v) => occ.vertexPosition(v)));
  const root = edges.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++) if (ends[i]!.some((p) => ends[j]!.some((q) => len(sub(p, q)) < 1e-6))) root[find(i)] = find(j);
  const loops = new Map<number, EdgeHandle[]>();
  edges.forEach((e, i) => loops.set(find(i), [...(loops.get(find(i)) ?? []), e]));
  return [...loops.values()].map((l) => ({ l, size: l.reduce((s, e) => s + occ.edgeLength(e), 0) })).sort((a, b) => b.size - a.size)[0]!.l;
}

/** Whether two edge handles are one edge (the same ends and length). */
function sameEdge(occ: OccApi, a: EdgeHandle, b: EdgeHandle): boolean {
  if (a === b) return true;
  if (Math.abs(occ.edgeLength(a) - occ.edgeLength(b)) > 1e-6) return false;
  return len(sub(occ.edgeMidpoint(a), occ.edgeMidpoint(b))) < 1e-6;
}

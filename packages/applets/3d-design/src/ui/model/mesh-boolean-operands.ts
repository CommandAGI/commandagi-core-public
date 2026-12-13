/**
 * A BODY'S STEPS AS SOLIDS THE PAGE CAN MESH (`./mesh-boolean.ts`). The mesh-boolean preview evaluates a body again
 * from its document: each feature in the body's lineage becomes a solid and the boolean that joins it. This file reads
 * those solids from the document and the last build, the way the rebuild makes them (`./rebuild.ts`):
 *
 *   a primitive          as it is stated;
 *   an extrude           its profile's regions, solved on the page (`./sketch/solver.ts`, PlaneGCS), moved along the
 *                        sketch's normal, one side, two sides or symmetric, with its draft about the sketch plane;
 *   a revolve            its regions turned about its axis (a world axis, two points, a line of its sketch, an edge);
 *   a through-all cut    its regions moved past the body's box and the edit's reach on both sides;
 *   a hole               a drill (and a counterbore or countersink) at each place, on the plane its last build drilled;
 *   a linear or circular pattern   its seed's solid, copied;
 *   a fillet, a chamfer or a shell   no solid: made again on the body as the steps before it leave it
 *                        (`./mesh-boolean-rounds.ts`), when the chain is made from the body's first step.
 *
 * A step the page cannot make (a through-all join, an up-to-face extrude, a tapped hole, a feature that picks a face
 * after an edited step) makes the body wait for its build: `bodyChain` answers null.
 */
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import type { Id } from "@commandagi/3d-core/ids";
import type { HoleObservation } from "@commandagi/3d-core/observation";
import type { GcsApi } from "@commandagi/gcs-core";
import { profileRegions, sketchRegions, type Edge2D } from "./sketch/loops";
import { solveSketch } from "./sketch/solver";
import { pinnedPointIds } from "@commandagi/3d-core/sketch/pins";
import { sizedHole } from "@commandagi/3d-core/hole-sizes";
import { sketchFrameOrNull, type SolvedSketchInfo } from "./rebuild";
import { CHAIN_PRIMITIVES, type ChainStep, type Operand, type PlaneFrame, type Region } from "./mesh-boolean";
import { ROUNDS, type Side } from "./mesh-boolean-rounds";
import type { MeshData } from "../kernel/occ/api";
import { inside } from "./provisional-fasteners";

type V3 = number[];
type P2 = [number, number];
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const scale = (a: readonly number[], k: number): V3 => [a[0]! * k, a[1]! * k, a[2]! * k];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const unit = (a: readonly number[]): V3 => scale(a, 1 / (Math.hypot(a[0]!, a[1]!, a[2]!) || 1));

/** What the operands are read against: the document after the edit, the last build, and the page's solver. */
export interface OperandContext {
  doc: ThreeDDocument;
  /** The sketches as the last build solved them. */
  sketches: ReadonlyMap<Id, SolvedSketchInfo>;
  /** Where the last build drilled each hole. */
  holes: readonly HoleObservation[];
  /** The page's PlaneGCS: an edited sketch is solved again with it. Without it a sketch edit waits for its build. */
  gcs?: GcsApi | null;
  /** The sketches this edit changed, solved again on the page (filled by `solvedSketch`). */
  resolved: Map<Id, SolvedSketchInfo | null>;
  /** The sketches before the edit: a sketch whose plane changed is not solved again here. */
  before: ThreeDDocument;
}

/** A feature's boolean operation, when it has one. */
const operationOf = (f: Feature): string | undefined => (f as { operation?: string }).operation;

/**
 * The sketch `id` as the edit leaves it: the last build's when the edit did not change it, else solved again on the
 * page from the edited points and constraints on the same plane. Null when it cannot be: its plane changed, it
 * projects a body's edges or holds pinned points (both read the kernel's shapes), or it does not solve.
 */
export function solvedSketch(ctx: OperandContext, id: Id): SolvedSketchInfo | null {
  const was = ctx.sketches.get(id) ?? null;
  const now = ctx.doc.features[id], then = ctx.before.features[id];
  if (!now || now.type !== "sketch") return null;
  if (now === then) return was;
  if (ctx.resolved.has(id)) return ctx.resolved.get(id)!;
  let out: SolvedSketchInfo | null = null;
  if (was && then?.type === "sketch" && ctx.gcs && JSON.stringify(now.plane) === JSON.stringify(then.plane) && sketchFrameOrNull(was)) {
    const sketch = structuredClone(now.sketch);
    if (!sketch.projectionOrder?.length && pinnedPointIds(sketch).size === 0) {
      try {
        const solve = solveSketch(sketch, ctx.gcs as never);
        const { regions, primary } = sketchRegions(sketch);
        out = { feature: id, mount: was.mount, sketch, regions, primary, solve };
      } catch {
        out = null;
      }
    }
  }
  ctx.resolved.set(id, out);
  return out;
}

/** How far an arc's polygon may fall inside the arc (mm), as the mesh booleans' circles (`./mesh-boolean.ts`). */
const SAGITTA_MM = 0.005;

/** The points along one edge of a loop, from its start to its end: an arc and a circle as fine as `SAGITTA_MM`. */
function edgePoints(e: Edge2D): P2[] | null {
  const arc = (c: P2, r: number, a0: number, sweep: number) => {
    const n = Math.min(512, Math.max(8, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * Math.PI / Math.sqrt((2 * SAGITTA_MM) / Math.max(r, 1e-9)))));
    return Array.from({ length: n + 1 }, (_, i) => [c[0] + r * Math.cos(a0 + (sweep * i) / n), c[1] + r * Math.sin(a0 + (sweep * i) / n)] as P2);
  };
  switch (e.type) {
    case "line":
      return [e.a as P2, e.b as P2];
    case "circle":
      return arc(e.center as P2, e.radius, 0, 2 * Math.PI);
    case "arc": {
      const [cx, cy] = e.center, r = Math.hypot(e.start[0] - cx, e.start[1] - cy);
      const a0 = Math.atan2(e.start[1] - cy, e.start[0] - cx);
      let a1 = Math.atan2(e.end[1] - cy, e.end[0] - cx);
      if (a1 <= a0) a1 += 2 * Math.PI;
      return arc(e.center as P2, r, a0, a1 - a0);
    }
    default:
      return null;
  }
}

/** What the sides along an edge are: a line's, or an arc's about its centre (a circle's too). */
function edgeSide(e: Edge2D): Side {
  if (e.type === "circle") return { c: [e.center[0], e.center[1]], r: e.radius };
  if (e.type === "arc") return { c: [e.center[0], e.center[1]], r: Math.hypot(e.start[0] - e.center[0], e.start[1] - e.center[1]) };
  return null;
}

/**
 * A loop's edges joined end to end as one polygon (each edge turned to follow the walk), with what each side from
 * point i to i + 1 is, or null.
 */
function loopPolygon(loop: readonly Edge2D[]): { pts: P2[]; sides: Side[] } | null {
  const parts = loop.map(edgePoints);
  if (parts.some((p) => !p || p.length < 2)) return null;
  if (parts.length === 1) return { pts: parts[0]!, sides: parts[0]!.map(() => edgeSide(loop[0]!)) };
  const near = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  const first = parts[0]!, second = parts[1]!;
  const out: P2[] = near(first[0]!, second[0]!) || near(first[0]!, second[second.length - 1]!) ? [...first].reverse() : [...first];
  const sides: Side[] = out.slice(1).map(() => edgeSide(loop[0]!));
  for (const [k, p] of (parts.slice(1) as P2[][]).entries()) {
    const end = out[out.length - 1]!;
    const run = near(p[0]!, end) ? p : near(p[p.length - 1]!, end) ? [...p].reverse() : null;
    if (!run) return null;
    out.push(...run.slice(1));
    sides.push(...run.slice(1).map(() => edgeSide(loop[k + 1]!)));
  }
  // The closing point repeats the first: each side i runs from point i to i + 1, the last back to the first.
  return near(out[0]!, out[out.length - 1]!) ? { pts: out.slice(0, -1), sides } : null;
}

/** The regions a profile names, as polygons: its edges sampled finely (their sides known), else the sketch's own outline. */
function regionsOf(info: SolvedSketchInfo, named: readonly (number | string)[] | undefined): Region[] | null {
  let picked;
  try {
    picked = profileRegions(info, named);
  } catch {
    return null;
  }
  if (!picked.length) return null;
  const out: Region[] = [];
  for (const r of picked) {
    const outer = loopPolygon(r.outer);
    const holes = r.holes.map((h) => loopPolygon(h));
    const outerPts = outer?.pts ?? r.outline;
    const holePts = holes.map((h, i) => h?.pts ?? r.holeOutlines?.[i]);
    if (!outerPts || outerPts.length < 3 || holePts.some((h) => !h || h.length < 3)) return null;
    const known = !!outer && holes.every((h) => !!h);
    out.push({ outer: outerPts, holes: holePts as P2[][], ...(known ? { outerSides: outer!.sides, holeSides: holes.map((h) => h!.sides) } : {}) });
  }
  return out;
}

/** The axis an `AxisRef` names, where the page can tell it without the kernel. */
function axisOf(ref: unknown, ctx: OperandContext, profileSketch?: Id): { origin: V3; dir: V3 } | null {
  const r = ref as { type?: string; axis?: string; a?: V3; b?: V3; segment?: Id; ref?: { signature?: { point?: V3; dir?: V3 } } };
  switch (r?.type) {
    case "datumAxis":
      return { origin: [0, 0, 0], dir: r.axis === "X" ? [1, 0, 0] : r.axis === "Y" ? [0, 1, 0] : [0, 0, 1] };
    case "points":
      return r.a && r.b ? { origin: [...r.a], dir: unit(sub(r.b, r.a)) } : null;
    case "edge": {
      const sig = r.ref?.signature;
      return sig?.point ? { origin: [...sig.point], dir: unit(sig.dir ?? [0, 0, 1]) } : null;
    }
    case "sketchLine": {
      // The rebuild reads the line from the profile's own sketch (`sketchSegEndpoints`).
      if (!profileSketch || !r.segment) return null;
      const info = solvedSketch(ctx, profileSketch);
      const frame = info && sketchFrameOrNull(info);
      const seg = info?.sketch.segments[r.segment];
      if (!frame || !seg || seg.type !== "line") return null;
      const a = info!.sketch.points[seg.a], b = info!.sketch.points[seg.b];
      if (!a || !b) return null;
      const at = (p: { x: number; y: number }) => add(frame.origin, add(scale(frame.u, p.x), scale(frame.v, p.y)));
      return { origin: at(a), dir: unit(sub(at(b), at(a))) };
    }
    default:
      return null;
  }
}

/** A column-major 4 × 4 of a turn by `angle` about the line through `origin` along unit `dir`. */
function rotationAbout(origin: readonly number[], dir: readonly number[], angle: number): number[] {
  const [x, y, z] = unit(dir) as [number, number, number];
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  const r = [t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, t * x * z + s * y, t * y * z - s * x, t * z * z + c];
  // Column-major: r holds the columns.
  const moved = [0, 1, 2].map((k) => origin[k]! - (r[k]! * origin[0]! + r[3 + k]! * origin[1]! + r[6 + k]! * origin[2]!));
  return [r[0]!, r[1]!, r[2]!, 0, r[3]!, r[4]!, r[5]!, 0, r[6]!, r[7]!, r[8]!, 0, moved[0]!, moved[1]!, moved[2]!, 1];
}

/** A box: least x, y, z, then greatest x, y, z. */
export type Box = number[];

const boxOfPoints = (ps: readonly (readonly number[])[]): Box => {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const p of ps) for (let c = 0; c < 3; c++) (b[c] = Math.min(b[c]!, p[c]!)), (b[c + 3] = Math.max(b[c + 3]!, p[c]!));
  return b;
};
const corners = (b: Box) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [b[i & 1 ? 3 : 0]!, b[i & 2 ? 4 : 1]!, b[i & 4 ? 5 : 2]!]);
export const unionBox = (a: Box | null, b: Box | null): Box | null => (!a ? b : !b ? a : [0, 1, 2, 3, 4, 5].map((i) => (i < 3 ? Math.min(a[i]!, b[i]!) : Math.max(a[i]!, b[i]!))));
const grow = (b: Box, by: number): Box => b.map((x, i) => (i < 3 ? x - by : x + by));
const overlap = (a: Box, b: Box) => [0, 1, 2].every((c) => a[c]! <= b[c + 3]! && b[c]! <= a[c + 3]!);
const applyMatrix = (m: readonly number[], p: readonly number[]) => [0, 1, 2].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!);

/** A box that holds solid `o` (not the least one for a turned or tilted solid). */
export function operandBox(o: Operand): Box {
  switch (o.kind) {
    case "primitive": {
      const g = o.feature as unknown as { type: string; center: number[]; size?: number[]; radius?: number; radius1?: number; radius2?: number; height?: number; axis?: number[] };
      if (g.type === "box") return [0, 1, 2, 3, 4, 5].map((i) => g.center[i % 3]! + (i < 3 ? -1 : 1) * g.size![i % 3]! / 2);
      if (g.type === "sphere") return grow([...g.center, ...g.center], g.radius!);
      const r = Math.max(g.radius ?? 0, g.radius1 ?? 0, g.radius2 ?? 0);
      return operandBox({ kind: "cylinder", at: g.center, axis: g.axis ?? [0, 0, 1], radius: r, height: g.height! });
    }
    case "cylinder":
    case "cone": {
      const r = o.kind === "cylinder" ? o.radius : Math.max(o.radius1, o.radius2);
      const end = add(o.at, scale(unit(o.axis), o.height));
      return grow(boxOfPoints([o.at, end]), r);
    }
    case "prism": {
      const pts = o.regions.flatMap((r) => r.outer);
      const spread = o.draft ? Math.abs(o.draft) * Math.max(Math.abs(o.lo), Math.abs(o.hi)) : 0;
      const ps: number[][] = [];
      for (const p of pts) for (const z of [o.lo, o.hi]) ps.push(add(o.frame.origin, add(add(scale(o.frame.u, p[0]), scale(o.frame.v, p[1])), scale(o.frame.n, z))));
      return grow(boxOfPoints(ps), spread);
    }
    case "revolve": {
      const pts = o.regions.flatMap((r) => r.outer).map((p) => add(o.frame.origin, add(scale(o.frame.u, p[0]), scale(o.frame.v, p[1]))));
      const d = unit(o.dir);
      const along = pts.map((p) => dot(sub(p, o.origin), d));
      const reach = Math.max(...pts.map((p, i) => Math.hypot(...sub(sub(p, o.origin), scale(d, along[i]!)))));
      return grow(boxOfPoints([add(o.origin, scale(d, Math.min(...along))), add(o.origin, scale(d, Math.max(...along)))]), reach);
    }
    case "union":
      return o.parts.map(operandBox).reduce((a, b) => unionBox(a, b)!);
    case "copies": {
      const one = operandBox(o.of);
      return o.matrices.map((m) => boxOfPoints(corners(one).map((p) => applyMatrix(m, p)))).reduce((a, b) => unionBox(a, b)!, one);
    }
    case "mesh": {
      const ps: number[][] = [];
      for (let i = 0; i < o.mesh.positions.length; i += 3) ps.push([o.mesh.positions[i]!, o.mesh.positions[i + 1]!, o.mesh.positions[i + 2]!]);
      return boxOfPoints(ps);
    }
    // A round stays inside the body it rounds (a fillet's concave fill inside its edges' corners).
    case "round":
      return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  }
}

/** The face-query keys that tell a face by where it is and how it faces, nothing that compares it with every other face. */
const LOCAL_KEYS = new Set(["normal", "parallel", "perpendicular", "axis", "geometry", "at", "inBox"]);

/**
 * Where a face target looks for its face, when only a face there can answer it: a picked face's point, or a query that
 * names a point or a box (with no test that ranks every face, as `farthest` or `area` do). Null otherwise.
 */
function localTarget(t: unknown): Box | null {
  const r = t as { signature?: { point?: number[] }; select?: Record<string, unknown> };
  if (r?.signature?.point) return grow([...r.signature.point, ...r.signature.point], 0.5);
  const q = r?.select;
  if (!q || Object.keys(q).some((k) => !LOCAL_KEYS.has(k))) return null;
  const at = q.at as number[] | undefined, box = q.inBox as { min: number[]; max: number[] } | undefined;
  if (!at && !box) return null;
  return unionBox(at ? grow([...at, ...at], 0.5) : null, box ? [...box.min, ...box.max] : null);
}

/** What a step's solid is made from, compared by identity (`ChainStep.key`). */
interface Made {
  operand: Operand;
  key: unknown[];
  /**
   * It reads a face of the bodies built before it. After an edited step it is read only where the edit cannot reach
   * (`reads`, the box where it looks for its face and where it cuts); without `reads` only before every edited step.
   */
  readsFaces: boolean;
  reads?: Box | null;
}

/** The solid a feature cuts, joins or makes, or null when the page cannot make it. `bounds`: the body's, for a through hole. */
export function operandOf(f: Feature, ctx: OperandContext, bounds: readonly number[] | null, reach: Box | null = null): Made | null {
  if (f.suppressed) return null;
  if (CHAIN_PRIMITIVES.has(f.type)) return { operand: { kind: "primitive", feature: f }, key: [f], readsFaces: false };
  switch (f.type) {
    case "extrude": {
      // A through-all cut reaches past every body on both sides: past the body's box and the edit's reach is enough.
      const through = !!f.through && operationOf(f) === "cut" && !!bounds;
      if (f.surface || (f.through && !through) || f.upToFace || (!through && !(f.distance > 0))) return null;
      const info = solvedSketch(ctx, f.profile.sketch);
      const frame = info && sketchFrameOrNull(info);
      const regions = info && regionsOf(info, f.profile.regions);
      if (!frame || !regions) return null;
      if (through) {
        const box = unionBox([...bounds!], reach)!;
        const along = corners(box).map((c) => dot(sub(c, frame.origin), frame.n));
        const lo = Math.min(...along), hi = Math.max(...along), margin = 1 + 0.05 * (hi - lo);
        const sketchFeature = ctx.doc.features[f.profile.sketch];
        const onFace = sketchFeature?.type === "sketch" && sketchFeature.plane.type !== "datum";
        return { operand: { kind: "prism", frame: frame as PlaneFrame, regions, lo: lo - margin, hi: hi + margin }, key: [f, info, ...box], readsFaces: onFace };
      }
      const back = f.symmetric ? f.distance / 2 : f.distance2 && f.distance2 > 0 ? f.distance2 : 0;
      const ahead = f.symmetric ? f.distance / 2 : f.distance;
      const sign = f.reverse ? -1 : 1;
      // Along the sketch's normal: the rebuild extrudes along -n when reversed.
      const lo = sign > 0 ? -back : -ahead, hi = sign > 0 ? ahead : back;
      const draft = f.draftAngle && Math.abs(f.draftAngle) > 1e-9 ? Math.tan(f.draftAngle) * sign : 0;
      const sketchFeature = ctx.doc.features[f.profile.sketch];
      const onFace = sketchFeature?.type === "sketch" && sketchFeature.plane.type !== "datum";
      return { operand: { kind: "prism", frame: frame as PlaneFrame, regions, lo, hi, ...(draft ? { draft } : {}) }, key: [f, info], readsFaces: onFace };
    }
    case "revolve": {
      if (f.surface || !(Math.abs(f.angle) > 0)) return null;
      const info = solvedSketch(ctx, f.profile.sketch);
      const frame = info && sketchFrameOrNull(info);
      const regions = info && regionsOf(info, f.profile.regions);
      const axis = axisOf(f.axis, ctx, f.profile.sketch);
      if (!frame || !regions || !axis) return null;
      const sketchFeature = ctx.doc.features[f.profile.sketch];
      const onFace = sketchFeature?.type === "sketch" && sketchFeature.plane.type !== "datum";
      const angle = f.reverse ? -f.angle : f.angle;
      return { operand: { kind: "revolve", frame: frame as PlaneFrame, regions, origin: axis.origin, dir: axis.dir, angle }, key: [f, info], readsFaces: onFace };
    }
    case "hole": {
      if (f.style === "tapped") return null;
      const h = sizedHole(f);
      if (!(h.diameter > 0)) return null;
      // The plane the last build drilled: its first record is the hole's own (a pattern's copies come after it).
      const was = ctx.holes.find((x) => x.feature === h.id);
      if (!was || !was.centres.length) return null;
      const axis = unit(was.axis), n = scale(axis, -1);
      const onPlane = (p: readonly number[]) => sub(p, scale(n, dot(sub(p, was.centres[0]!), n)));
      let places: V3[];
      if (h.positions && h.sketch) return null;
      if (h.positions) places = h.positions.map(onPlane);
      else if (h.sketch) {
        const info = solvedSketch(ctx, h.sketch);
        const frame = info && sketchFrameOrNull(info);
        if (!frame) return null;
        const used = new Set<string>();
        for (const seg of Object.values(info!.sketch.segments) as unknown as Record<string, unknown>[])
          for (const k of ["a", "b", "center", "start", "end", "focus"]) if (typeof seg[k] === "string") used.add(seg[k] as string);
        places = info!.sketch.pointOrder.filter((id) => !used.has(id)).map((id) => {
          const p = info!.sketch.points[id]!;
          return onPlane(add(frame.origin, add(scale(frame.u, p.x), scale(frame.v, p.y))));
        });
      } else places = was.centres.map((c) => [...c]);
      if (!places.length) return null;
      const eps = 0.1;
      const through = !!h.through;
      if (through && !bounds) return null;
      // A through hole after an edit that may move its face (`reach`) starts beyond everything the edit reaches, so it
      // still goes through: a through hole's place is its axis, not its face.
      const back = through && reach ? Math.max(0, ...corners(reach).map((c) => Math.max(...places.map((p) => dot(sub(c, p), n))))) : 0;
      const depth = (through ? Math.hypot(bounds![3]! - bounds![0]!, bounds![4]! - bounds![1]!, bounds![5]! - bounds![2]!) + 2 * eps : h.depth + eps) + back;
      const parts: Operand[] = places.map((at) => {
        const base = add(at, scale(n, eps + back));
        const drill: Operand = { kind: "cylinder", at: base, axis, radius: h.diameter / 2, height: depth };
        const head = h.headDiameter && h.headDepth ? (h.style === "counterbore"
          ? ({ kind: "cylinder", at: base, axis, radius: h.headDiameter / 2, height: h.headDepth + eps } as Operand)
          : h.style === "countersink" ? ({ kind: "cone", at: base, axis, radius1: h.headDiameter / 2, radius2: h.diameter / 2, height: h.headDepth } as Operand) : null) : null;
        return head ? { kind: "union", parts: [drill, head] } : drill;
      });
      // Where the last build drilled it, by value: each build reads its holes anew, and an unchanged hole keeps its step.
      const key: unknown[] = [ctx.doc.features[h.id] ?? h, JSON.stringify([was.axis, was.centres]), back];
      if (h.sketch) key.push(solvedSketch(ctx, h.sketch));
      const operand: Operand = parts.length === 1 ? parts[0]! : { kind: "union", parts };
      const looks = localTarget(h.face);
      return { operand, key, readsFaces: !(through && reach && looks), reads: looks && unionBox(looks, operandBox(operand)) };
    }
    case "linearPattern":
    case "circularPattern": {
      const seed = ctx.doc.features[f.seedFeature];
      if (!seed || seed.type === "linearPattern" || seed.type === "circularPattern") return null;
      const of = operandOf(seed, ctx, bounds, reach);
      if (!of) return null;
      const matrices: number[][] = [];
      if (f.type === "linearPattern") {
        const d = unit(f.direction);
        const at = (o: V3) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, o[0]!, o[1]!, o[2]!, 1];
        for (let i = 1; i < f.count; i++) matrices.push(at(scale(d, f.spacing * i)));
        if (f.direction2 && f.count2 && f.spacing2) {
          const d2 = unit(f.direction2);
          for (let j = 1; j < f.count2; j++) for (let i = 0; i < f.count; i++) matrices.push(at(add(scale(d, f.spacing * i), scale(d2, f.spacing2 * j))));
        }
      } else {
        const axis = axisOf(f.axis, ctx);
        if (!axis) return null;
        const total = f.angle ?? Math.PI * 2;
        const denom = Math.abs(total - Math.PI * 2) < 1e-6 ? f.count : Math.max(1, f.count - 1);
        for (let i = 1; i < f.count; i++) matrices.push(rotationAbout(axis.origin, axis.dir, (total * i) / denom));
      }
      if (!matrices.length) return null;
      const operand: Operand = { kind: "copies", of: of.operand, matrices };
      return { operand, key: [f, ...of.key], readsFaces: of.readsFaces, reads: of.reads ? unionBox(of.reads, operandBox(operand)) : null };
    }
    default:
      return null;
  }
}

/** The boolean a pattern's copies join its bodies with: its own, else its seed's (a seed that made a body joins it). */
function patternOp(f: Feature, doc: ThreeDDocument): string | undefined {
  const own = operationOf(f);
  if (own) return own;
  const seed = doc.features[(f as { seedFeature?: Id }).seedFeature ?? ""];
  if (!seed) return undefined;
  const op = seed.type === "hole" ? "cut" : operationOf(seed);
  return op === "new" ? "add" : op;
}

/**
 * The steps of the body made by `featureIds` (its lineage, in order), each a solid and its boolean, or null when one
 * of them is not a solid the page can make. `edited`: the features this edit changed (and the features that read a
 * sketch it changed): a step that reads a face of the bodies before it must stand before all of them, where the
 * last build's faces are still the body's, or look for its face and cut only outside `reach` (the box of every edited
 * step's solid, before and after the edit). `bounds`: the body's last build, for a through hole's length.
 */
export function bodyChain(featureIds: readonly Id[], edited: ReadonlySet<Id>, ctx: OperandContext, bounds: readonly number[] | null, reach: Box | null = null): ChainStep[] | null {
  const steps: ChainStep[] = [];
  const firstEdited = featureIds.findIndex((id) => edited.has(id));
  for (let i = 0; i < featureIds.length; i++) {
    const f = ctx.doc.features[featureIds[i]!];
    if (!f) return null;
    // A fillet, a chamfer or a shell is made again on the body as the steps before it leave it.
    if (ROUNDS.has(f.type) && i > 0) {
      const alone = !!f.consumes?.length && f.consumes.every((id) => featureIds.includes(id));
      if (!f.suppressed) steps.push({ operand: { kind: "round", feature: f, alone }, op: "round", key: [f], feature: f.id });
      continue;
    }
    const made = (firstEdited >= 0 && i > firstEdited ? operandOf(f, ctx, bounds, reach) : null) ?? operandOf(f, ctx, bounds);
    if (!made) return null;
    if (made.readsFaces && firstEdited >= 0 && i > firstEdited && !(reach && made.reads && !overlap(grow(reach, 0.1), made.reads))) return null;
    const op = f.type === "hole" ? "cut" : f.type === "linearPattern" || f.type === "circularPattern" ? patternOp(f, ctx.doc) : operationOf(f);
    if (i === 0 ? op !== "new" : op !== "add" && op !== "cut" && op !== "intersect") return null;
    steps.push({ operand: made.operand, op: op as ChainStep["op"], key: made.key, feature: f.id });
  }
  return steps.length ? steps : null;
}

/** The keys of an edge query that keep it to what lies where its box or point says (none ranks every edge). */
const LOCAL_EDGE_KEYS = new Set(["normal", "parallel", "perpendicular", "axis", "geometry", "length", "radius", "at", "inBox", "ofFace", "createdBy"]);

/**
 * Where a fillet's or a chamfer's edges may be, as boxes, when only edges there can be its: a picked edge's point, a
 * query's box or point, or the planar faces of `mesh` a query's `ofFace: { normal }` names (an edge of such a face
 * lies on it). Null when the query may pick an edge anywhere (no box, no point, or a test that ranks every edge).
 */
/**
 * Whether the edited solid `o` (joined, or cut when `cut`) makes a face of the body with outward normal `n`: what an
 * `ofFace` query of a later round reads. A box's face, or a cylinder's end, of that normal makes one where it is not
 * buried: a join's face whose outside is not the body's material, a cut's whose outside is. Any other solid may.
 */
function makesFace(o: Operand, n: V3, cut: boolean, mesh: MeshData): boolean {
  const same = (a: readonly number[]) => dot(unit(a), n) > 1 - 1e-6;
  // A face is read at its centre and at eight points round it (a boss's end over its own hole is buried round it).
  const helper = Math.abs(n[2]!) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit([n[1]! * helper[2]! - n[2]! * helper[1]!, n[2]! * helper[0]! - n[0]! * helper[2]!, n[0]! * helper[1]! - n[1]! * helper[0]!]);
  const e2 = [n[1]! * e1[2]! - n[2]! * e1[1]!, n[2]! * e1[0]! - n[0]! * e1[2]!, n[0]! * e1[1]! - n[1]! * e1[0]!];
  const exposed = (centre: readonly number[], reach: number) => {
    const points = [centre, ...[0, 1, 2, 3, 4, 5, 6, 7].map((k) => add(centre, add(scale(e1, 0.8 * reach * Math.cos((k * Math.PI) / 4)), scale(e2, 0.8 * reach * Math.sin((k * Math.PI) / 4)))))];
    return points.filter((p) => inside(mesh, add(p, scale(n, 0.01))) === cut).length > 1;
  };
  const ends = (at: readonly number[], axis: readonly number[], height: number, radius: number) => {
    const a = unit(axis);
    if (same(a)) return exposed(add(at, scale(a, height)), radius);
    if (same(scale(a, -1))) return exposed(at, radius);
    return false;
  };
  switch (o.kind) {
    case "primitive": {
      const g = o.feature as unknown as { type: string; center: number[]; size?: number[]; axis?: number[]; height?: number; radius?: number; radius1?: number; radius2?: number };
      if (g.type === "box") {
        for (const [k, sign] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]] as const) {
          const d = [0, 0, 0];
          d[k] = sign;
          if (same(d)) return exposed(add(g.center, scale(d, g.size![k]! / 2)), Math.min(...g.size!.filter((_, j) => j !== k)) / 2);
        }
        return false;
      }
      if (g.type === "cylinder" || g.type === "cone") return ends(g.center, g.axis ?? [0, 0, 1], g.height!, Math.min(g.radius ?? Infinity, g.radius1 ?? Infinity, g.radius2 ?? Infinity));
      return true;
    }
    case "cylinder":
      return ends(o.at, o.axis, o.height, o.radius);
    case "cone":
      return ends(o.at, o.axis, o.height, Math.min(o.radius1, o.radius2));
    case "union":
      return o.parts.some((x) => makesFace(x, n, cut, mesh));
    default:
      return true;
  }
}

function roundRegion(f: Feature, mesh: MeshData, tools: readonly { operand: Operand; cut: boolean }[], ctx: OperandContext): Box[] | null {
  const edges = (f as { edges?: unknown[] }).edges;
  if (!Array.isArray(edges) || !edges.length) return null;
  const out: Box[] = [];
  for (const t of edges) {
    const r = t as { signature?: { point?: number[] }; select?: Record<string, unknown> };
    if (r.signature?.point) {
      out.push(grow([...r.signature.point, ...r.signature.point], 0.5));
      continue;
    }
    const q = r.select;
    if (!q || Object.keys(q).some((k) => !LOCAL_EDGE_KEYS.has(k))) return null;
    const box = q.inBox as { min: number[]; max: number[] } | undefined, at = q.at as number[] | undefined;
    // `createdBy`: edges of the faces a feature made, which lie on that feature's solid.
    const by = typeof q.createdBy === "string" ? ctx.doc.features[q.createdBy] : undefined;
    const made = by ? operandOf(by, ctx, null) : null;
    if (typeof q.createdBy === "string" && !made) return null;
    if (box) out.push([...box.min, ...box.max]);
    else if (made) out.push(operandBox(made.operand));
    else if (at) out.push(grow([...at, ...at], 0.5));
    else {
      const of = q.ofFace as Record<string, unknown> | undefined;
      const normal = of?.normal as number[] | undefined;
      if (!of || !normal || Object.keys(of).some((k) => k !== "normal")) return null;
      const n = unit(normal);
      // An edited solid with a face of that normal makes such a face where the edit reaches: its edges are the round's.
      if (tools.some((t) => makesFace(t.operand, n, t.cut, mesh))) return null;
      for (const g of mesh.faceGroups ?? []) {
        const ps: number[][] = [];
        let flat = true;
        for (let k = g.start; k < g.start + g.count && flat; k++) {
          const v = mesh.indices[k]!;
          flat = dot([mesh.normals[v * 3]!, mesh.normals[v * 3 + 1]!, mesh.normals[v * 3 + 2]!], n) > 1 - 1e-6;
          ps.push([mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!]);
        }
        if (flat && ps.length) out.push(boxOfPoints(ps));
      }
    }
  }
  return out;
}

/**
 * Where an edit of round `f`'s own size can change its body (`mesh`, the last build's): the box of every place its
 * edges may be (`roundRegion`), or null when its query may pick an edge anywhere.
 */
export function roundReach(f: Feature, mesh: MeshData, ctx: OperandContext): Box | null {
  if (f.type !== "fillet" && f.type !== "chamfer") return null;
  const region = roundRegion(f, mesh, [], ctx);
  return region?.length ? region.reduce<Box | null>((a, b) => unionBox(a, b), null) : null;
}

/**
 * The steps of a body whose lineage holds a step the page cannot mesh (a fillet, a chamfer, a shell) only before the
 * first edited step: the last build's body (`mesh`, closed) stands for everything up to it. Each edited cut is taken
 * back first, its old solid's part inside the body's convex hull joined (`fill`: exact where the cut went through
 * material, as a hole does, and too much where the old solid crossed a recess of the body); an edited join must have
 * grown (its old solid inside its new one), since what it covered of the body before it is not known. Then every step from the first edited one
 * on is made again, as it is now: the unedited ones
 * change nothing they did not change before, and cut again what a fill closed. A fillet or a chamfer after the edited
 * step is kept as the last build made it, where its edges are all where the edit does not reach (`roundRegion`, grown
 * by its size): the edit makes no edge it would round, and moves none it rounded. Null when a step from there on
 * cannot be meshed or kept, or the edit is not of a cut or a join. `then`: the operands before the edit.
 */
export function bodySuffixChain(featureIds: readonly Id[], edited: ReadonlySet<Id>, ctx: OperandContext, then: OperandContext, mesh: MeshData, bounds: readonly number[] | null, reach: Box | null = null): ChainStep[] | null {
  const first = featureIds.findIndex((id) => edited.has(id));
  if (first <= 0) return null;
  const steps: ChainStep[] = [{ operand: { kind: "mesh", mesh }, op: "new", key: [mesh] }];
  // The edited steps' solids, before and after the edit: what a later round's query may find new edges on.
  const tools: { operand: Operand; cut: boolean }[] = [];
  for (const id of featureIds.slice(first))
    if (edited.has(id))
      for (const [doc, c] of [[then.doc, then], [ctx.doc, ctx]] as const) {
        const x = doc.features[id] && operandOf(doc.features[id]!, c, bounds);
        const op = doc.features[id]?.type === "hole" ? "cut" : operationOf(doc.features[id]!);
        if (x) tools.push({ operand: x.operand, cut: op === "cut" });
      }
  const again: ChainStep[] = [];
  for (let i = first; i < featureIds.length; i++) {
    const id = featureIds[i]!, f = ctx.doc.features[id];
    if (!f) return null;
    if ((f.type === "fillet" || f.type === "chamfer") && i > first && !edited.has(id)) {
      // The last build's body holds this round already: it is kept as built where the edit cannot reach its edges,
      // and cannot be made again on that body where it can (a body whose every step meshes makes it again from its
      // first step: `bodyChain`).
      const size = f.type === "fillet" ? Math.max(f.radius, f.radius2 ?? 0) : Math.max(f.distance, f.distance2 ?? 0);
      const region = reach && roundRegion(f, mesh, tools, ctx);
      if (!region || region.some((b) => overlap(grow(reach!, size + 0.5), b))) return null;
      continue;
    }
    const made = (i > first ? operandOf(f, ctx, bounds, reach) : null) ?? operandOf(f, ctx, bounds);
    if (!made) return null;
    if (made.readsFaces && i > first && !(reach && made.reads && !overlap(grow(reach, 0.1), made.reads))) return null;
    const op = f.type === "hole" ? "cut" : f.type === "linearPattern" || f.type === "circularPattern" ? patternOp(f, ctx.doc) : operationOf(f);
    if (op !== "add" && op !== "cut" && op !== "intersect") return null;
    if (edited.has(id)) {
      const was = then.doc.features[id];
      const old = was && operandOf(was, then, bounds);
      if (!old || op === "intersect") return null;
      // A cut is filled back; a join must have grown (its old solid inside its new one): what it covered of the body
      // before it is not known here.
      steps.push(op === "cut" ? { operand: old.operand, op: "fill", key: ["was", ...old.key], feature: id } : { operand: old.operand, op: "within", of: made.operand, key: ["was", ...old.key, ...made.key], feature: id });
    }
    again.push({ operand: made.operand, op: op as ChainStep["op"], key: made.key, feature: id });
  }
  return [...steps, ...again];
}

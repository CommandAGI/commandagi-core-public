/**
 * MESH BOOLEANS FOR A PREVIEW. While an operand of a boolean is edited, the exact build of each step waits for the
 * kernel. A body whose every step has a solid the page can mesh (a primitive, an extrude or a revolve of a sketch's
 * regions, a hole's drills, a pattern's copies of one of these, its rounds) is evaluated again here on triangle meshes,
 * off the page's thread (`./mesh-boolean-thread.ts`), and drawn as provisional if it lands before the build
 * (`./provisional.ts`; the operands are read from the document in `./mesh-boolean-operands.ts`). The kernel's answer
 * replaces it. A mesh boolean is never exact: its result serves only
 * the display (`@commandagi/3d-core/result-contract`).
 *
 * The booleans are Manifold's (manifold-3d, Apache-2.0, WebAssembly): robust on closed meshes, about 0.5 MB, loaded
 * only when the `3d.meshBooleanPreview` gate is on. In the page its glue and its wasm are fetched by the booleans'
 * worker from the bundle's runtime files (apps.json `copy`), as PlaneGCS's are.
 */
import type { Feature } from "@commandagi/3d-core/types";
import type { MeshData } from "../kernel/occ/api";
import { analysisOf, axialOf, buildEdges, CLIP, forgetRounds, roundEdgeBoxes, pairKey, planesOf, pointKey, prismOf, revolvedOf, roundOn, shellOn, sphereOf, SurfaceTable, tagSolid, type Classify, type OutsideEdges, type RoundKit, type Side } from "./mesh-boolean-rounds";

/** The features a chain may take as they are. */
export const CHAIN_PRIMITIVES: ReadonlySet<string> = new Set(["box", "cylinder", "sphere", "cone"]);

type V3 = readonly number[];
type P2 = readonly [number, number];

/**
 * One closed region of a profile: its outer loop and its holes, in the profile's plane. `outerSides`, `holeSides`:
 * what each side from point i to i + 1 is (a line, or an arc of the sketch), where it is known: the faces it makes are
 * named for the rounds after it (`./mesh-boolean-rounds.ts`).
 */
export interface Region {
  outer: readonly P2[];
  holes: readonly (readonly P2[])[];
  outerSides?: readonly Side[];
  holeSides?: readonly (readonly Side[])[];
}

/** A plane's frame: its origin, two axes in it and its normal (the sketch's `u`, `v`, `n`). */
export interface PlaneFrame {
  origin: V3;
  u: V3;
  v: V3;
  n: V3;
}

/**
 * A solid the page can mesh:
 *
 *   primitive  a box, a cylinder, a sphere or a cone, as its feature states it;
 *   prism      regions moved along the frame's normal from `lo` to `hi` (signed, from the plane). With `draft`, each
 *              loop is offset at height z by `-draft · z` (a positive `draft` narrows it away from the plane, as the
 *              kernel's draft about the sketch plane does): mitred, so a polygon's sides stay planes;
 *   revolve    regions turned about an axis in their plane by `angle` (radians, right-handed about `dir`);
 *   cylinder   a disc of `radius` at `at` moved `height` along `axis`; `cone` the same with two radii;
 *   union      the parts together (a hole's drills);
 *   copies     `of` under each matrix (column-major 4 × 4): a pattern's instances, meshed once;
 *   mesh       a closed triangle mesh as it is: the last build's body, its points joined where its faces meet;
 *   round      a fillet, a chamfer or a shell made again on the body as the chain has made it so far
 *              (`./mesh-boolean-rounds.ts`): no solid of its own. `alone`: it acts on this body only (what it
 *              consumes is all of this body's).
 */
export type Operand =
  | { kind: "primitive"; feature: Feature }
  | { kind: "prism"; frame: PlaneFrame; regions: readonly Region[]; lo: number; hi: number; draft?: number }
  | { kind: "revolve"; frame: PlaneFrame; regions: readonly Region[]; origin: V3; dir: V3; angle: number }
  | { kind: "cylinder"; at: V3; axis: V3; radius: number; height: number }
  | { kind: "cone"; at: V3; axis: V3; radius1: number; radius2: number; height: number }
  | { kind: "union"; parts: readonly Operand[] }
  | { kind: "copies"; of: Operand; matrices: readonly (readonly number[])[] }
  | { kind: "mesh"; mesh: MeshData }
  | { kind: "round"; feature: Feature; alone: boolean };

/**
 * What an object of a step's key is, as a string: its values (a feature, the solved sketch it reads, which a build
 * makes anew each time with the same values), or its identity where it holds triangles (a mesh: too large to read).
 * Kept per object.
 */
const valueKeys = new WeakMap<object, string>();
let nextMesh = 1;
const holdsTriangles = (v: unknown, depth = 0): boolean =>
  !!v && typeof v === "object" && (ArrayBuffer.isView(v) || (depth < 3 && Object.values(v).some((x) => holdsTriangles(x, depth + 1))));
export function valueKey(o: object): string {
  let k = valueKeys.get(o);
  if (k === undefined) {
    k = holdsTriangles(o) ? `#mesh${nextMesh++}` : JSON.stringify(o, (_, v) => (typeof v === "function" ? undefined : v));
    valueKeys.set(o, k);
  }
  return k;
}

/**
 * One step of a chain: a solid and how it joins what came before. `key`: what the step is made from, compared by
 * value (`valueKey`: the feature, the solved sketch it reads): a chain evaluated again resumes after the longest run of
 * steps whose keys are the same as last time, so a drag, and the chain made after a build, pay only for the steps from
 * the changed one on.
 */
export interface ChainStep {
  operand: Operand;
  /**
   * `fill`: what the solid holds of the first step's convex hull is joined: an edited cut taken back from the last
   * build's body (`./mesh-boolean-operands.ts` `bodySuffixChain`). `within`: changes nothing, and fails the chain unless
   * the solid lies inside `of` (a join whose old solid the new one holds needs nothing taken back). `round`: the
   * operand's fillet, chamfer or shell made again on what came before.
   */
  op: "new" | "add" | "cut" | "intersect" | "fill" | "within" | "round";
  /** `within`: the solid `operand` must lie inside (an edited join's old solid inside its new one), or the chain fails. */
  of?: Operand;
  key?: readonly unknown[];
  /** The feature that makes the step: what a later round's `createdBy` reads its faces by. */
  feature?: string;
}

/**
 * The loaded booleans. `chain` is synchronous: in the page it runs in the booleans' worker
 * (`./mesh-boolean-thread.ts`), in Node and where no worker starts on a turn of its own.
 */
export interface MeshBooleans {
  /**
   * The chain's solid as flat-shaded triangles, or null when nothing is left of it. `body`: the body it is, under which
   * the steps' partial results are kept for the next evaluation of the same body.
   */
  chain(steps: readonly ChainStep[], body?: string, last?: LastBuild): MeshData | null;
  /**
   * The chain made only in `window` (`ChainWindow`): every solid clipped to its outer box, its rounds made on what is
   * there, and what lies in its inner box put into the last build's body (`window.outside`) in place of that box. A
   * chain it cannot make so throws (a round it cannot tell there, a shell): the whole chain is made instead.
   */
  local(steps: readonly ChainStep[], window: ChainWindow): MeshData | null;
  /**
   * Read a body's last build ahead (after a build lands, while nothing else is asked): its solid and its edges, what a
   * window puts its part into; and for each of `rounds` (steps of `body`'s kept chain) what an edit of its size starts
   * from: the boxes round its edges, the body clipped to them and read, and the last build less the boxes.
   */
  prepare(last: LastBuild, body?: string, rounds?: readonly number[]): void;
  /** Drop every kept partial result. */
  clear(): void;
  /** How many steps the chains have made so far (a step resumed from a kept one is not made). */
  made(): number;
}

/** The last build's body of a chain, named by `outsideKey` for the booleans to keep it between frames. */
export interface LastBuild {
  outside: MeshData;
  outsideKey: string;
}

/**
 * Where an edit's preview is made: the box the edit can change (`inner`: what the edited steps reach, grown by twice
 * the largest round), the box its chain is made in (`outer`: grown again, so the clip's own edges do not reach the
 * inner box), and the last build's body, which stands outside the inner box (`outside`, named by `outsideKey` for the
 * booleans to keep it between frames).
 */
export interface ChainWindow {
  inner: readonly number[];
  outer: readonly number[];
  outside: MeshData;
  outsideKey: string;
}

/** The segments around a circle: at least as fine as the kernel's display tessellation of a small part. */
const SEGMENTS = 64;
/** How far a circle's polygon may fall inside the circle (mm): a large radius takes more segments, up to 512. */
const SAGITTA_MM = 0.005;
/** The segments around a circle of radius `r`, a multiple of four. */
const segmentsFor = (r: number) => Math.min(512, 4 * Math.ceil(Math.max(SEGMENTS, Math.PI / Math.sqrt((2 * SAGITTA_MM) / Math.max(r, 1e-9))) / 4));
/** How many bodies keep their partial results. */
const KEPT_BODIES = 8;

export interface ManifoldSolid {
  boundingBox(): { min: number[]; max: number[] };
  add(o: ManifoldSolid): ManifoldSolid;
  subtract(o: ManifoldSolid): ManifoldSolid;
  intersect(o: ManifoldSolid): ManifoldSolid;
  translate(v: readonly number[]): ManifoldSolid;
  transform(m: readonly number[]): ManifoldSolid;
  isEmpty(): boolean;
  hull(): ManifoldSolid;
  volume(): number;
  trimByPlane(normal: readonly number[], offset: number): ManifoldSolid;
  status(): string;
  asOriginal(): ManifoldSolid;
  originalID(): number;
  getMesh(): { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array; runIndex?: Uint32Array; runOriginalID?: Uint32Array; runTransform?: Float32Array; faceID?: Uint32Array };
  delete(): void;
}
interface CrossSectionLike {
  delete(): void;
}
interface ManifoldStatics {
  cube(size: readonly number[], center: boolean): ManifoldSolid;
  cylinder(height: number, radiusLow: number, radiusHigh: number, segments: number, center: boolean): ManifoldSolid;
  sphere(radius: number, segments: number): ManifoldSolid;
  extrude(polygons: CrossSectionLike | P2[][], height: number): ManifoldSolid;
  revolve(polygons: CrossSectionLike | P2[][], segments: number, degrees: number): ManifoldSolid;
  union(solids: ManifoldSolid[]): ManifoldSolid;
  hull(points: readonly (readonly number[])[]): ManifoldSolid;
  reserveIDs(count: number): number;
  ofMesh(mesh: unknown): ManifoldSolid;
}
export type ManifoldModule = {
  setup(): void;
  Manifold: ManifoldStatics;
  CrossSection: { ofPolygons(contours: P2[][], fillRule: string): CrossSectionLike };
  Mesh: new (o: { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array; faceID?: Uint32Array; runIndex?: Uint32Array; runOriginalID?: Uint32Array }) => unknown;
  triangulate(polygons: P2[][], epsilon?: number): [number, number, number][];
};

const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined" && !("WorkerGlobalScope" in globalThis);

/** The folder of the app's runtime files in the page: the bundle replaces this exact expression. */
function browserBase(): string {
  const env = (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_EDITOR_WASM_BASE : undefined) as string | undefined;
  return (env ?? (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE ?? "").replace(/\/$/, "");
}

let loading: Promise<MeshBooleans> | null = null;


/** Load the booleans once. A failed load is not kept: the next call tries again. */
export function loadMeshBooleans(): Promise<MeshBooleans> {
  if (loading) return loading;
  const promise = (async () => {
    let init: (opts?: { locateFile?: (p: string) => string }) => Promise<ManifoldModule>;
    if (isNode) {
      // Not a literal: the page's bundle must not take the Node build in.
      const name = "manifold-3d";
      init = ((await import(/* @vite-ignore */ name)) as { default: typeof init }).default;
    } else {
      const base = `${browserBase()}/3d-design/manifold`;
      init = ((await import(/* @vite-ignore */ /* webpackIgnore: true */ `${base}/manifold.js`)) as { default: typeof init }).default;
      const plain = init;
      init = () => plain({ locateFile: (p) => (p.endsWith(".wasm") ? `${base}/manifold.wasm` : p) });
    }
    const wasm = await init();
    wasm.setup();
    return booleansOf(wasm);
  })();
  promise.catch(() => {
    if (loading === promise) loading = null;
  });
  loading = promise;
  return promise;
}

const unit = (a: V3): number[] => {
  const len = Math.hypot(a[0]!, a[1]!, a[2]!) || 1;
  return [a[0]! / len, a[1]! / len, a[2]! / len];
};
const cross = (a: V3, b: V3) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const dot = (a: V3, b: V3) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/** A column-major 4 × 4 that takes +z to the unit direction of `axis` and the origin to `at`. */
function frameAlong(axis: V3, at: V3): number[] {
  const w = unit(axis);
  const helper = Math.abs(w[2]!) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit(cross(helper, w));
  const v = cross(w, u);
  return [u[0]!, u[1]!, u[2]!, 0, v[0]!, v[1]!, v[2]!, 0, w[0]!, w[1]!, w[2]!, 0, at[0]!, at[1]!, at[2]!, 1];
}

/** Twice a loop's signed area (positive: counter-clockwise). */
const area2 = (loop: readonly P2[]) => loop.reduce((s, p, i) => s + p[0] * loop[(i + 1) % loop.length]![1] - loop[(i + 1) % loop.length]![0] * p[1], 0);

/** A loop without its closing point and without points that repeat the one before. */
function cleanLoop(loop: readonly P2[]): P2[] {
  const out: P2[] = [];
  for (const p of loop) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9) out.push([p[0], p[1]]);
  }
  while (out.length > 1 && Math.hypot(out[0]![0] - out[out.length - 1]![0], out[0]![1] - out[out.length - 1]![1]) <= 1e-9) out.pop();
  return out;
}

/** The region's loops oriented as Manifold reads them: the outer counter-clockwise, each hole clockwise. */
function orientedLoops(r: Region): P2[][] {
  const outer = cleanLoop(r.outer);
  const holes = r.holes.map(cleanLoop).filter((h) => h.length >= 3);
  return [area2(outer) < 0 ? outer.reverse() : outer, ...holes.map((h) => (area2(h) > 0 ? h.reverse() : h))];
}

/**
 * `loop` with each side moved `d` to its right (out of the material for a counter-clockwise outer loop and a
 * clockwise hole), the corners mitred: the sides stay straight lines, as a draft of planar faces keeps them.
 */
function offsetLoop(loop: readonly P2[], d: number): P2[] {
  const n = loop.length;
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const a = loop[(i - 1 + n) % n]!, b = loop[i]!, c = loop[(i + 1) % n]!;
    const e1 = unit([b[0] - a[0], b[1] - a[1], 0]), e2 = unit([c[0] - b[0], c[1] - b[1], 0]);
    // The right normal of a side running along e: (e.y, -e.x).
    const n1 = [e1[1]!, -e1[0]!], n2 = [e2[1]!, -e2[0]!];
    const sum = [n1[0]! + n2[0]!, n1[1]! + n2[1]!];
    const k = 1 + n1[0]! * n2[0]! + n1[1]! * n2[1]!;
    // Two sides along one line: the corner moves along their normal.
    out.push(k < 1e-9 ? [b[0] + d * n2[0]!, b[1] + d * n2[1]!] : [b[0] + (d * sum[0]!) / k, b[1] + (d * sum[1]!) / k]);
  }
  return out;
}

function booleansOf(wasm: ManifoldModule): MeshBooleans {
  const M = wasm.Manifold;
  /** A column-major 4 × 4 of a plane's frame moved `z` along its normal. */
  const planeMatrix = (f: PlaneFrame, z = 0): number[] => [
    f.u[0]!, f.u[1]!, f.u[2]!, 0, f.v[0]!, f.v[1]!, f.v[2]!, 0, f.n[0]!, f.n[1]!, f.n[2]!, 0,
    f.origin[0]! + z * f.n[0]!, f.origin[1]! + z * f.n[1]!, f.origin[2]! + z * f.n[2]!, 1,
  ];
  /** A closed triangle mesh as a solid: the loops at `zb` and `zt`, offset by `db` and `dt`, joined side by side. */
  const loft = (loops: P2[][], zb: number, zt: number, db: number, dt: number): ManifoldSolid => {
    const bottom = loops.map((l) => offsetLoop(l, db)), top = loops.map((l) => offsetLoop(l, dt));
    const count = loops.reduce((s, l) => s + l.length, 0);
    const verts = new Float32Array(count * 2 * 3);
    let at = 0;
    for (const [z, set] of [[zb, bottom], [zt, top]] as const)
      for (const l of set) for (const p of l) (verts[at++] = p[0]), (verts[at++] = p[1]), (verts[at++] = z);
    const tris: number[] = [];
    // The caps: the bottom faces down (its triangles turned), the top up.
    for (const [a, b, c] of wasm.triangulate(bottom)) tris.push(a, c, b);
    for (const [a, b, c] of wasm.triangulate(top)) tris.push(a + count, b + count, c + count);
    let start = 0;
    for (const l of loops) {
      for (let i = 0; i < l.length; i++) {
        const b0 = start + i, b1 = start + ((i + 1) % l.length), t0 = b0 + count, t1 = b1 + count;
        tris.push(b0, b1, t1, b0, t1, t0);
      }
      start += l.length;
    }
    return M.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: verts, triVerts: new Uint32Array(tris) }));
  };
  /** The surfaces the chains' triangles name (`./mesh-boolean-rounds.ts`): each solid is tagged where it is made. */
  const kit: RoundKit = { wasm, table: new SurfaceTable(), originals: new Map(), segmentsFor };
  const tag = (raw: ManifoldSolid, classify: Classify) => tagSolid(kit, raw, classify);
  /**
   * The solid of `o`, made by `feature`, each triangle tagged with its surface. Every Manifold made on the way that is
   * not the answer is deleted.
   */
  const solidOf = (o: Operand, feature = ""): ManifoldSolid => {
    switch (o.kind) {
      case "primitive": {
        const g = o.feature as unknown as { type: string; center: number[]; size?: number[]; radius?: number; radius1?: number; radius2?: number; height?: number; axis?: number[] };
        switch (g.type) {
          case "box":
            return moved(tag(M.cube(g.size!, true), planesOf(feature)), (s) => s.translate(g.center));
          case "sphere":
            return moved(tag(M.sphere(g.radius!, segmentsFor(g.radius!)), sphereOf([0, 0, 0], g.radius!, feature)), (s) => s.translate(g.center));
          case "cylinder":
            return moved(tag(M.cylinder(g.height!, g.radius!, g.radius!, segmentsFor(g.radius!), false), axialOf([0, 0, 0], [0, 0, 1], "cylinder", feature)), (s) => s.transform(frameAlong(g.axis ?? [0, 0, 1], g.center)));
          case "cone":
            return moved(tag(M.cylinder(g.height!, g.radius1!, g.radius2!, segmentsFor(Math.max(g.radius1!, g.radius2!)), false), axialOf([0, 0, 0], [0, 0, 1], g.radius1 === g.radius2 ? "cylinder" : "cone", feature)), (s) => s.transform(frameAlong(g.axis ?? [0, 0, 1], g.center)));
          default:
            throw new Error(`a mesh boolean takes a box, a cylinder, a sphere or a cone, not a ${g.type}`);
        }
      }
      case "cylinder":
        return moved(tag(M.cylinder(o.height, o.radius, o.radius, segmentsFor(o.radius), false), axialOf([0, 0, 0], [0, 0, 1], "cylinder", feature)), (s) => s.transform(frameAlong(o.axis, o.at)));
      case "cone":
        return moved(tag(M.cylinder(o.height, o.radius1, o.radius2, segmentsFor(Math.max(o.radius1, o.radius2)), false), axialOf([0, 0, 0], [0, 0, 1], o.radius1 === o.radius2 ? "cylinder" : "cone", feature)), (s) => s.transform(frameAlong(o.axis, o.at)));
      case "prism": {
        const parts = o.regions.map((r) => {
          const loops = orientedLoops(r);
          if (o.draft) return tag(loft(loops, o.lo, o.hi, -o.draft * o.lo, -o.draft * o.hi), prismOf(null, feature));
          const section = wasm.CrossSection.ofPolygons(loops, "EvenOdd");
          try {
            return tag(moved(M.extrude(section, o.hi - o.lo), (s) => s.translate([0, 0, o.lo])), prismOf(sidesOf(r), feature));
          } finally {
            section.delete();
          }
        });
        return moved(together(parts), (s) => s.transform(planeMatrix(o.frame)));
      }
      case "revolve": {
        // The regions in the axis's own plane: x the distance from the axis, y along it. The profile must lie in a
        // plane through the axis, on one side of it.
        const dir = unit(o.dir);
        if (Math.abs(dot(dir, o.frame.n)) > 1e-6) throw new Error("the revolve's axis is not in its profile's plane");
        const toWorld = (p: P2) => [0, 1, 2].map((k) => o.frame.origin[k]! + o.frame.u[k]! * p[0] + o.frame.v[k]! * p[1]);
        const rel = (q: number[]) => [q[0]! - o.origin[0]!, q[1]! - o.origin[1]!, q[2]! - o.origin[2]!];
        if (Math.abs(dot(rel(toWorld([0, 0])), o.frame.n)) > 1e-6) throw new Error("the revolve's axis is off its profile's plane");
        const out = unit(cross(dir, o.frame.n));
        const side = o.regions.flatMap((r) => r.outer).reduce((s, p) => s + dot(rel(toWorld(p)), out), 0) >= 0 ? out : out.map((x) => -x);
        const loops = o.regions.map((r) =>
          orientedLoops({
            outer: r.outer.map((p) => { const q = rel(toWorld(p)); return [Math.max(0, dot(q, side)), dot(q, dir)] as P2; }),
            holes: r.holes.map((h) => h.map((p) => { const q = rel(toWorld(p)); return [Math.max(0, dot(q, side)), dot(q, dir)] as P2; })),
          }),
        );
        const section = wasm.CrossSection.ofPolygons(loops.flat(), "EvenOdd");
        try {
          const turn = Math.abs(o.angle);
          const reach = Math.max(...loops.flat().flatMap((l) => l.map((p) => p[0])));
          const segments = Math.max(4, Math.ceil((segmentsFor(reach) * turn) / (2 * Math.PI)));
          // Manifold turns x toward y about z: x is the side the profile is on, z the axis, y their cross product,
          // flipped for a negative angle (a mirror, which Manifold's transform turns the triangles for).
          const y = cross(dir, side).map((k) => (o.angle < 0 ? -k : k));
          const m = [side[0]!, side[1]!, side[2]!, 0, y[0]!, y[1]!, y[2]!, 0, dir[0]!, dir[1]!, dir[2]!, 0, o.origin[0]!, o.origin[1]!, o.origin[2]!, 1];
          return moved(tag(M.revolve(section, segments, (turn * 180) / Math.PI), revolvedOf(feature)), (s) => s.transform(m));
        } finally {
          section.delete();
        }
      }
      case "union":
        return together(o.parts.map((p) => solidOf(p, feature)));
      // The last build's body is read only before the steps a chain makes again, and no round is made again on it
      // (it holds every round already): its faces need no names.
      case "mesh":
        return M.ofMesh(new wasm.Mesh(welded(o.mesh)));
      case "copies": {
        const one = solidOf(o.of, feature);
        try {
          return together(o.matrices.map((m) => one.transform(m)));
        } finally {
          one.delete();
        }
      }
      case "round":
        throw new Error("a round is made on the body before it, not as a solid");
    }
  };
  /** `s` changed by `f`; `s` is deleted. */
  const moved = (s: ManifoldSolid, f: (s: ManifoldSolid) => ManifoldSolid): ManifoldSolid => {
    try {
      return f(s);
    } finally {
      s.delete();
    }
  };
  /** The union of `parts`; each part is deleted. */
  const together = (parts: ManifoldSolid[]): ManifoldSolid => {
    if (parts.length === 1) return parts[0]!;
    try {
      return M.union(parts);
    } finally {
      for (const p of parts) p.delete();
    }
  };

  /** By body: the keys of its last chain's steps and the solid after each. */
  const kept = new Map<string, { keys: (readonly unknown[] | undefined)[]; after: ManifoldSolid[] }>();
  const forget = (body: string) => {
    const k = kept.get(body);
    if (k) for (const s of k.after) s.delete();
    kept.delete(body);
  };
  /** The last builds' bodies a window stands its inner box in, by their keys (the newest few). */
  const outsides = new Map<string, ManifoldSolid>();
  const outsideEdgeSets = new Map<string, OutsideEdges["segments"]>();
  /** By window: the last build's body less the inner box, as triangles with the box's faces left out. */
  const arounds = new Map<string, Capless & { onBox: boolean }>();
  /** By window (its last build's body and its box): the keys of its last chain's steps and the solid after each. */
  const windows = new Map<string, { keys: (readonly unknown[] | undefined)[]; after: ManifoldSolid[] }>();
  const sameKey = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
    !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i] || (!!x && typeof x === "object" && !!b[i] && typeof b[i] === "object" && valueKey(x) === valueKey(b[i] as object)));
  /** Steps made (not resumed from a kept one), for the measurements and the tests. */
  let made = 0;

  /** Boxes as one solid, each its own original (a clip's faces), and their originals' ids. */
  const boxesOf = (bs: readonly (readonly number[])[]): { solid: ManifoldSolid; ids: Set<number> } => {
    const ids = new Set<number>();
    const parts = bs.map((b) => {
      const o = tag(M.cube([b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!], false), planesOf(CLIP));
      ids.add(o.originalID());
      return moved(o, (x) => x.translate([b[0]!, b[1]!, b[2]!]));
    });
    if (parts.length === 1) return { solid: parts[0]!, ids };
    try {
      return { solid: M.union(parts), ids };
    } finally {
      for (const x of parts) x.delete();
    }
  };
  /** The last build's body (`last.outside`) as a Manifold, kept by its key. */
  const outsideOf = (last: { outside: MeshData; outsideKey: string }): ManifoldSolid => {
    let rest = outsides.get(last.outsideKey);
    if (!rest) {
      rest = M.ofMesh(new wasm.Mesh(welded(last.outside)));
      outsides.set(last.outsideKey, rest);
      while (outsides.size > 4) {
        const [k, v] = outsides.entries().next().value!;
        v.delete();
        outsides.delete(k);
      }
    }
    return rest;
  };
  /**
   * What `acc` makes inside the boxes `inners` put into the last build's body in their place: the two sets of
   * triangles side by side, each less the boxes' faces. Their caps on those faces are one cross-section of the body,
   * seen from both sides; a body's own face on a box face (the two caps then differ) is joined by a boolean instead. The
   * last build's body less the boxes is kept for the next frame.
   */
  /** The last build's body less the boxes `inners`, as triangles less the boxes' faces: kept by both. */
  const aroundOf = (inners: readonly (readonly number[])[], last: LastBuild) => {
    const aroundKey = `${last.outsideKey}|${inners.map((b) => b.join(",")).join(";")}`;
    let around = arounds.get(aroundKey);
    if (!around) {
      const { solid: inner, ids } = boxesOf(inners);
      const cut = outsideOf(last).subtract(inner);
      try {
        around = { ...capless(cut.getMesh(), ids), onBox: inners.some((b) => facesOnBox(last.outside, b)) };
      } finally {
        cut.delete();
        inner.delete();
      }
      arounds.set(aroundKey, around);
      while (arounds.size > 4) arounds.delete(arounds.keys().next().value!);
    }
    return around;
  };
  const stitched = (acc: ManifoldSolid, inners: readonly (readonly number[])[], last: { outside: MeshData; outsideKey: string }, clippedTo: ReadonlySet<number> | null = null): MeshData | null => {
    const around = aroundOf(inners, last);
    // `acc` made in the inner boxes themselves (`clippedTo`: their originals) is already what lies in them.
    if (clippedTo) {
      const mine = capless(acc.getMesh(), clippedTo);
      if (!around.onBox && Math.abs(mine.cap - around.cap) <= 1e-3 * Math.max(1, around.cap)) return joined(around, mine);
    }
    const { solid: inner, ids } = boxesOf(inners);
    try {
      const inside = acc.intersect(inner);
      try {
        const mine = capless(inside.getMesh(), ids);
        if (!around.onBox && Math.abs(mine.cap - around.cap) <= 1e-3 * Math.max(1, around.cap)) return joined(around, mine);
        const whole = outsideOf(last).subtract(inner);
        const out = whole.add(inside);
        whole.delete();
        try {
          return out.isEmpty() ? null : flatMesh(out.getMesh());
        } finally {
          out.delete();
        }
      } finally {
        inside.delete();
      }
    } finally {
      inner.delete();
    }
  };

  /** By body: the keys and the rounds' features of its last whole chain (what a round's size is edited from). */
  const wholes = new Map<string, { keys: (readonly unknown[] | undefined)[]; features: (Feature | null)[]; alone: boolean[] }>();
  /** A kept body clipped to boxes, by the body's solid: the boxes' key and the clip. */
  const clips = new Map<ManifoldSolid, Map<string, { solid: ManifoldSolid; ids: Set<number> }>>();
  const sizeOf = (f: Feature) => {
    const g = f as unknown as { radius?: number; radius2?: number; distance?: number; distance2?: number };
    return Math.max(g.radius ?? 0, g.radius2 ?? 0, g.distance ?? 0, g.distance2 ?? 0);
  };
  /**
   * Where a round's size edited can change its body `P` (the body before it): each chosen edge's box, grown by twice `S`
   * (the largest round from there on) and a millimetre, rounded up to 2 mm so a drag's sizes make the same boxes, on a
   * 1 mm grid a little off it (`windowGrid`). Undefined where the round cannot be told or the boxes are most of the body.
   */
  const innersOf = (P: ManifoldSolid, f: Feature, alone: boolean, S: number): number[][] | undefined => {
    let boxes: number[][];
    try {
      boxes = roundEdgeBoxes(kit, P, f, alone);
    } catch {
      return undefined;
    }
    if (!boxes.length) return undefined;
    const by = reachOf(S);
    const inners = unique(boxes.map((b) => windowGrid(b, by, 1)));
    const bb = P.boundingBox(), whole3 = [...bb.min, ...bb.max];
    const vol = (b: readonly number[]) => [0, 1, 2].reduce((v, c) => v * Math.max(0, Math.min(b[c + 3]!, whole3[c + 3]!) - Math.max(b[c]!, whole3[c]!)), 1);
    return inners.reduce((v, b) => v + vol(b), 0) > 0.5 * vol(whole3) ? undefined : inners;
  };
  /** How far the inner boxes reach from the edges: twice the largest round and a millimetre, up to 2 mm. */
  const reachOf = (S: number) => Math.ceil((2 * S + 1) / 2) * 2;
  const unique = (bs: number[][]) => [...new Map(bs.map((b) => [b.join(","), b])).values()];
  /** `P` clipped to the boxes round `inners` (grown by `grow` mm), kept by `P` and the boxes. */
  const clipOf = (P: ManifoldSolid, inners: readonly (readonly number[])[], grow: number): { solid: ManifoldSolid; ids: Set<number> } => {
    const outers = grow ? unique(inners.map((b) => windowGrid(b, grow, 1))) : inners.map((b) => [...b]);
    const clipKey = outers.map((b) => b.join(",")).join(";");
    const kept = clips.get(P);
    if (kept?.has(clipKey)) return kept.get(clipKey)!;
    const { solid: outer, ids } = boxesOf(outers);
    let clip: { solid: ManifoldSolid; ids: Set<number> };
    try {
      clip = { solid: P.intersect(outer), ids };
    } finally {
      outer.delete();
    }
    const byKey = kept ?? new Map<string, { solid: ManifoldSolid; ids: Set<number> }>();
    byKey.set(clipKey, clip);
    while (byKey.size > 2) {
      const [k, v] = byKey.entries().next().value!;
      v.solid.delete();
      byKey.delete(k);
    }
    clips.set(P, byKey);
    while (clips.size > 4) {
      const [k, v] = clips.entries().next().value!;
      for (const x of v.values()) x.solid.delete();
      clips.delete(k);
    }
    return clip;
  };
  const edgesBeyond = (last: LastBuild, inners: readonly (readonly number[])[]) => (): OutsideEdges => {
    let segments = outsideEdgeSets.get(last.outsideKey);
    if (!segments) {
      outsideEdgeSets.set(last.outsideKey, (segments = buildEdges(last.outside)));
      while (outsideEdgeSets.size > 4) outsideEdgeSets.delete(outsideEdgeSets.keys().next().value!);
    }
    return { segments, inner: inners };
  };
  /**
   * How far past the inner boxes the body is clipped. The last round of a chain alone in them is made in the boxes
   * themselves: its cutters reach its size from its edges, which lie twice that and a millimetre inside. Else a cutter
   * of an edge outside them reaches its size into them, so an edge farther than that rounds nothing there. Read from
   * the boxes' own reach (at least twice the size and a millimetre), so a drag's sizes make the same clips; twice as
   * far where a round cannot be told in the nearer clip.
   */
  const clipGrows = (S: number, last: boolean) => [...(last ? [0] : []), reachOf(S) / 2 + 0.5, reachOf(S) + 1];
  /**
   * A round's size edited, its chain kept from the last whole one (`r`: the round's step): made only round its edges
   * (`innersOf`). The body before the round is clipped to those boxes grown by the round and a millimetre (by twice as
   * much where a round cannot be told there), the rounds made on what is there, and what lies in the inner boxes put
   * into the last build's body in their place (`stitched`). Undefined where it cannot be.
   */
  const clustered = (steps: readonly ChainStep[], body: string, was: { keys: (readonly unknown[] | undefined)[]; after: ManifoldSolid[] }, r: number, last: LastBuild): MeshData | null | undefined => {
    const whole = wholes.get(body);
    const P = was.after[r - 1];
    if (!whole || !P || r <= 0 || r >= steps.length || whole.keys.length !== steps.length) return undefined;
    const rest = steps.slice(r);
    if (!rest.every((s) => s.op === "round" && s.operand.kind === "round" && s.operand.feature.type !== "shell")) return undefined;
    // Only the round at `r` changed since the last whole chain.
    for (let i = r + 1; i < steps.length; i++) if (!sameKey(steps[i]!.key, whole.keys[i])) return undefined;
    const edited = steps[r]!.operand as { feature: Feature; alone: boolean }, old = whole.features[r];
    if (!old || old.id !== edited.feature.id) return undefined;
    const S = Math.max(sizeOf(old), ...rest.map((s) => sizeOf((s.operand as { feature: Feature }).feature)));
    const inners = innersOf(P, edited.feature, edited.alone, S);
    if (!inners) return undefined;
    const beyond = edgesBeyond(last, inners);
    for (const grow of clipGrows(S, rest.length === 1)) {
      // The clip itself is the first round's body: its reading is kept between a drag's frames.
      const clip = clipOf(P, inners, grow), start = clip.solid;
      let acc = start;
      try {
        for (const s of rest) {
          const o = s.operand as { feature: Feature; alone: boolean };
          const next = roundOn(kit, acc, o.feature, o.alone, true, beyond);
          if (acc !== start) acc.delete();
          acc = next;
        }
        const made = stitched(acc, inners, last, grow ? null : clip.ids);
        // The steps before the round are kept for the next frame; the round's and the later ones' are not made.
        for (const x of was.after.slice(r)) x.delete();
        kept.set(body, { keys: steps.slice(0, r).map((s) => s.key), after: was.after.slice(0, r) });
        return made;
      } catch {
        // A round it cannot tell in the tight clip may be told in the wide one.
      } finally {
        if (acc !== start) acc.delete();
      }
    }
    return undefined;
  };
  /**
   * Ahead of an edit of round `r`'s size (after a build lands): its boxes, the clip, the clip's reading and the last
   * build's body less the boxes, so the edit's first frame makes only the round.
   */
  const aheadOfRound = (body: string, r: number, last: LastBuild) => {
    const was = kept.get(body), whole = wholes.get(body);
    const P = was?.after[r - 1], f = whole?.features[r];
    if (!was || !whole || !P || !f) return;
    const S = Math.max(...whole.features.slice(r).map((x) => (x ? sizeOf(x) : 0)));
    const inners = innersOf(P, f, whole.alone[r]!, S);
    if (!inners) return;
    analysisOf(kit, clipOf(P, inners, clipGrows(S, r === whole.features.length - 1)[0]!).solid);
    aroundOf(inners, last);
  };

  return {
    chain(steps, body, lastBuild) {
      const was = body ? kept.get(body) : undefined;
      let resume = 0;
      if (was) while (resume < steps.length && resume < was.keys.length && sameKey(steps[resume]!.key, was.keys[resume])) resume++;
      if (was && body && lastBuild) {
        const made = clustered(steps, body, was, resume, lastBuild);
        if (made !== undefined) return made;
      }
      const after: ManifoldSolid[] = was ? was.after.slice(0, resume) : [];
      if (was) for (const s of was.after.slice(resume)) s.delete();
      if (body) kept.delete(body);
      try {
        for (let i = resume; i < steps.length; i++) {
          made++;
          const s = steps[i]!;
          const acc = after[i - 1];
          if (!acc && i > 0) throw new Error("a step after nothing");
          if (s.op === "round") {
            if (!acc || s.operand.kind !== "round") throw new Error("a round after nothing");
            const f = s.operand.feature;
            after.push(f.type === "shell" ? shellOn(kit, acc, f, s.operand.alone) : roundOn(kit, acc, f, s.operand.alone));
            continue;
          }
          const solid = solidOf(s.operand, s.feature);
          if (!acc) after.push(solid);
          else if (s.op === "within") {
            const outer = solidOf(s.of!, s.feature);
            try {
              const left = solid.subtract(outer);
              const v = left.volume(), whole = solid.volume();
              left.delete();
              if (v > 1e-6 * Math.max(whole, 1e-9)) throw new Error("the join's old solid is not inside its new one");
            } finally {
              outer.delete();
              solid.delete();
            }
            after.push(acc.translate([0, 0, 0]));
          } else if (s.op === "fill") {
            const hull = after[0]!.hull();
            try {
              after.push(moved(moved(solid, (t) => t.intersect(hull)), (t) => acc.add(t)));
            } finally {
              hull.delete();
            }
          } else
            after.push(
              moved(solid, (t) => (s.op === "cut" ? acc.subtract(t) : s.op === "intersect" ? acc.intersect(t) : acc.add(t))),
            );
        }
      } catch (err) {
        for (const s of after) s.delete();
        throw err;
      }
      const last = after[after.length - 1];
      const mesh = !last || last.isEmpty() ? null : flatMesh(last.getMesh());
      if (body) {
        kept.set(body, { keys: steps.map((s) => s.key), after });
        wholes.set(body, { keys: steps.map((s) => s.key), features: steps.map((s) => (s.operand.kind === "round" ? s.operand.feature : null)), alone: steps.map((s) => s.operand.kind === "round" && s.operand.alone) });
        while (kept.size > KEPT_BODIES) forget(kept.keys().next().value!);
      } else for (const s of after) s.delete();
      return mesh;
    },
    local(steps, window) {
      const outer = boxesOf([window.outer]).solid;
      // The last build's edges outside the inner box, for a round's edge the clip cuts: made once per body.
      const beyond = (): OutsideEdges => {
        let segments = outsideEdgeSets.get(window.outsideKey);
        if (!segments) {
          outsideEdgeSets.set(window.outsideKey, (segments = buildEdges(window.outside)));
          while (outsideEdgeSets.size > 4) outsideEdgeSets.delete(outsideEdgeSets.keys().next().value!);
        }
        return { segments, inner: [window.inner] };
      };
      // A drag's frames make the same window (`windowOf` sets it on a grid): the steps before the edited one are kept
      // from the frame before, as `chain` keeps them for the whole body.
      const keptKey = `${window.outsideKey}|${window.outer.join(",")}`;
      const was = windows.get(keptKey);
      let resume = 0;
      if (was) while (resume < steps.length && resume < was.keys.length && sameKey(steps[resume]!.key, was.keys[resume])) resume++;
      const after: ManifoldSolid[] = was ? was.after.slice(0, resume) : [];
      if (was) for (const x of was.after.slice(resume)) x.delete();
      windows.delete(keptKey);
      let acc: ManifoldSolid | null = after[after.length - 1] ?? null;
      try {
        for (const s of steps.slice(resume)) {
          if (s.op === "round") {
            if (!acc || s.operand.kind !== "round") throw new Error("a round after nothing");
            if (s.operand.feature.type === "shell") throw new Error("a shell is made on the whole body");
            after.push((acc = roundOn(kit, acc, s.operand.feature, s.operand.alone, true, beyond)));
            continue;
          }
          if (s.op === "within" || s.op === "fill") throw new Error("a window takes a whole chain");
          // What a step adds is clipped too: a part of it past the box would stand on nothing there.
          const solid = s.op === "cut" || s.op === "intersect" ? solidOf(s.operand, s.feature) : moved(solidOf(s.operand, s.feature), (t) => t.intersect(outer));
          const prev: ManifoldSolid | null = acc;
          after.push((acc = prev ? moved(solid, (t) => (s.op === "cut" ? prev.subtract(t) : s.op === "intersect" ? prev.intersect(t) : prev.add(t))) : solid));
        }
      } catch (err) {
        for (const x of after) x.delete();
        outer.delete();
        throw err;
      }
      windows.set(keptKey, { keys: steps.map((s) => s.key), after });
      while (windows.size > KEPT_BODIES) {
        const [k, v] = windows.entries().next().value!;
        for (const x of v.after) x.delete();
        windows.delete(k);
      }
      try {
        return acc ? stitched(acc, [window.inner], window) : null;
      } finally {
        outer.delete();
      }
    },
    prepare(last, body, rounds) {
      outsideOf(last);
      edgesBeyond(last, [])();
      if (body)
        for (const r of rounds ?? [])
          try {
            aheadOfRound(body, r, last);
          } catch {
            // The edit's own frame says why.
          }
    },
    made: () => made,
    clear() {
      for (const v of outsides.values()) v.delete();
      outsides.clear();
      outsideEdgeSets.clear();
      arounds.clear();
      for (const v of windows.values()) for (const x of v.after) x.delete();
      windows.clear();
      for (const body of [...kept.keys()]) forget(body);
      wholes.clear();
      for (const v of clips.values()) for (const x of v.values()) x.solid.delete();
      clips.clear();
      forgetRounds(kit);
      kit.table.clear();
      kit.originals.clear();
    },
  };
}

/**
 * A mesh's points joined where they are the same (a kernel's tessellation writes each face's points apart, and a shared
 * edge's points equal to the bit): Manifold's indexed mesh. Triangles that lose a corner in the join are dropped.
 */
function welded(m: MeshData): { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array } {
  const at = new Map<string, number>();
  const remap = new Uint32Array(m.positions.length / 3);
  const verts: number[] = [];
  for (let v = 0; v < remap.length; v++) {
    const k = `${m.positions[v * 3]},${m.positions[v * 3 + 1]},${m.positions[v * 3 + 2]}`;
    let i = at.get(k);
    if (i === undefined) at.set(k, (i = verts.length / 3)), verts.push(m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!);
    remap[v] = i;
  }
  const tris: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = remap[m.indices[t]!]!, b = remap[m.indices[t + 1]!]!, c = remap[m.indices[t + 2]!]!;
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  return { numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris) };
}

/** What each side of a region's loops is, by its two points (`./mesh-boolean-rounds.ts` `prismOf`), where it is known. */
function sidesOf(r: Region): Map<string, Side> | null {
  if (!r.outerSides || r.outerSides.length !== r.outer.length || (r.holes.length && r.holeSides?.length !== r.holes.length)) return null;
  const out = new Map<string, Side>();
  const loops: [readonly P2[], readonly Side[]][] = [[r.outer, r.outerSides], ...r.holes.map((h, i) => [h, r.holeSides![i]!] as [readonly P2[], readonly Side[]])];
  for (const [loop, sides] of loops) {
    if (sides.length !== loop.length) return null;
    loop.forEach((p, i) => {
      const a = pointKey(p), b = pointKey(loop[(i + 1) % loop.length]!);
      if (a !== b) out.set(pairKey(a, b), sides[i]!);
    });
  }
  return out;
}

/**
 * Box `b` grown by `by` and set outward on a grid of `step` mm, a little off it (0.3183 mm): a drag's frames make the
 * same box, and its faces do not fall on a body's faces, which lie on round numbers.
 */
export function windowGrid(b: readonly number[], by: number, step: number): number[] {
  const OFF = 0.3183;
  return b.map((x, i) => (i < 3 ? Math.floor((x - by + OFF) / step) * step - OFF : Math.ceil((x + by - OFF) / step) * step + OFF));
}

/** A solid's triangles less those of one original (a clip box's faces), flat-shaded, and the area of those left out. */
interface Capless {
  positions: Float32Array;
  normals: Float32Array;
  cap: number;
}

function capless(mesh: ReturnType<ManifoldSolid["getMesh"]>, originals: ReadonlySet<number>): Capless {
  const keep: number[] = [];
  let cap = 0;
  const runs = mesh.runIndex ?? new Uint32Array([0, mesh.triVerts.length]);
  const ids = mesh.runOriginalID ?? new Uint32Array([-1 >>> 0]);
  const { numProp, vertProperties: v, triVerts: t } = mesh;
  for (let r = 0; r + 1 < runs.length; r++) {
    const box = originals.has(ids[r]!);
    for (let i = runs[r]!; i < runs[r + 1]!; i += 3) {
      if (!box) {
        keep.push(i);
        continue;
      }
      const p = [0, 1, 2].map((k) => [v[t[i + k]! * numProp]!, v[t[i + k]! * numProp + 1]!, v[t[i + k]! * numProp + 2]!]);
      const a = [p[1]![0]! - p[0]![0]!, p[1]![1]! - p[0]![1]!, p[1]![2]! - p[0]![2]!];
      const b = [p[2]![0]! - p[0]![0]!, p[2]![1]! - p[0]![1]!, p[2]![2]! - p[0]![2]!];
      cap += Math.hypot(a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!) / 2;
    }
  }
  const tris = new Uint32Array(keep.length * 3);
  keep.forEach((i, k) => tris.set(t.subarray(i, i + 3), k * 3));
  const flat = flatMesh({ numProp, vertProperties: v, triVerts: tris });
  return { positions: flat.positions, normals: flat.normals, cap };
}

/** Whether a triangle of `m` lies on a face of box `b` (its three corners on one of the box's planes, inside its rectangle). */
function facesOnBox(m: MeshData, b: readonly number[]): boolean {
  const p = m.positions, near = (x: number, y: number) => Math.abs(x - y) <= 1e-6;
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const v = [m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!];
    for (let c = 0; c < 3; c++)
      for (const plane of [b[c]!, b[c + 3]!])
        if (v.every((k) => near(p[k * 3 + c]!, plane) && [0, 1, 2].every((d) => d === c || (p[k * 3 + d]! >= b[d]! - 1e-6 && p[k * 3 + d]! <= b[d + 3]! + 1e-6)))) return true;
  }
  return false;
}

/** Two capless sets of triangles as one mesh. */
function joined(a: Capless, b: Capless): MeshData | null {
  const positions = new Float32Array(a.positions.length + b.positions.length);
  positions.set(a.positions);
  positions.set(b.positions, a.positions.length);
  const normals = new Float32Array(positions.length);
  normals.set(a.normals);
  normals.set(b.normals, a.normals.length);
  if (!positions.length) return null;
  const indices = new Uint32Array(positions.length / 3);
  for (let i = 0; i < indices.length; i++) indices[i] = i;
  return { positions, normals, indices };
}

/** Manifold's indexed mesh as flat-shaded triangles: three corners of their own per triangle, its normal on each. */
function flatMesh(mesh: { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array }): MeshData {
  const { numProp, vertProperties: v, triVerts: t } = mesh;
  const positions = new Float32Array(t.length * 3);
  const normals = new Float32Array(t.length * 3);
  for (let i = 0; i < t.length; i += 3) {
    const p = [0, 1, 2].map((k) => [v[t[i + k]! * numProp]!, v[t[i + k]! * numProp + 1]!, v[t[i + k]! * numProp + 2]!]);
    const a = [p[1]![0]! - p[0]![0]!, p[1]![1]! - p[0]![1]!, p[1]![2]! - p[0]![2]!];
    const b = [p[2]![0]! - p[0]![0]!, p[2]![1]! - p[0]![1]!, p[2]![2]! - p[0]![2]!];
    const n = [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
    const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    for (let k = 0; k < 3; k++)
      for (let c = 0; c < 3; c++) {
        positions[(i + k) * 3 + c] = p[k]![c]!;
        normals[(i + k) * 3 + c] = n[c]! / len;
      }
  }
  const indices = new Uint32Array(t.length);
  for (let i = 0; i < indices.length; i++) indices[i] = i;
  return { positions, normals, indices };
}

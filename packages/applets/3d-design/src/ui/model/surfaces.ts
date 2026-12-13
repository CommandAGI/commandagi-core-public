/**
 * SURFACE BODIES: faces with no inside (docs/formats.md § surfaces). A surface extrude, revolve, sweep or loft moves a
 * profile's EDGES rather than its faces; trim, untrim, extend, stitch, thicken and offset work on the faces of such a
 * body. These are the OCCT steps the rebuild's surface features take (`./rebuild.ts`); each refuses by name what it
 * cannot do rather than leave a body that looks right and is not.
 */
import type { Loop2D, Region2D } from "./sketch/loops";
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import { V, type Frame, type Vec3 } from "../kernel/geom";
import { buildWire } from "./ops/build";

/**
 * The wires a surface feature moves: each closed region's outer boundary, or, for a sketch with no closed region, its
 * open chain (`chain`).
 */
export function surfaceWires(occ: OccApi, frame: Frame, regions: readonly Region2D[], chain: () => Loop2D): ShapeHandle[] {
  if (regions.length) return regions.map((r) => buildWire(occ, frame, r.outer));
  const loop = chain();
  if (!loop.length) throw new Error("the sketch has neither a closed region nor a chain of curves to make a surface of");
  return [buildWire(occ, frame, loop)];
}

/** One body of several shapes: the one shape, else their compound. */
export const oneShape = (occ: OccApi, shapes: ShapeHandle[]): ShapeHandle => (shapes.length === 1 ? shapes[0]! : occ.makeCompound(shapes));

/**
 * A surface body cut by a plane, the side the plane's normal points to kept (the other when `keepFront` is false).
 * Refused when the plane does not cut it, or leaves nothing on the side kept.
 */
export function trimByPlane(occ: OccApi, shape: ShapeHandle, origin: Vec3, normal: Vec3, keepFront: boolean): ShapeHandle {
  const n = V.normalize(normal);
  const box = occ.getBounds(shape);
  const span = Math.max(1, V.dist(box.min, box.max)) * 4;
  const u = V.normalize(Math.abs(n[2]) < 0.9 ? V.cross(n, [0, 0, 1]) : V.cross(n, [1, 0, 0]));
  const v = V.cross(n, u);
  const corner = (a: number, b: number) => V.add(origin, V.add(V.scale(u, a * span), V.scale(v, b * span)));
  const c = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
  const tool = occ.makeFace(occ.makeWire(c.map((p, i) => occ.makeLineEdge(p, c[(i + 1) % 4]!))));
  const pieces = occ.getFaces(occ.split(shape, tool));
  const side = (f: ShapeHandle) => V.dot(V.sub(occ.faceCenter(f), origin), n);
  const kept = pieces.filter((f) => (keepFront ? side(f) > 1e-9 : side(f) < -1e-9));
  if (kept.length === pieces.length) throw new Error("trim: the plane does not cut the surface (it lies wholly on the side kept)");
  if (kept.length === 0) throw new Error("trim: nothing of the surface is on the side kept; keep the other side");
  return kept.length === 1 ? kept[0]! : (occ.sewShapes(kept, 1e-3) ?? occ.makeCompound(kept));
}

/**
 * A surface body cut by another surface (`tool`) where they cross, the side the tool's normal points to kept (the other
 * when `keepFront` is false). Refused when the tool does not cut it, or leaves nothing on the side kept.
 */
export function trimBySurface(occ: OccApi, shape: ShapeHandle, tool: ShapeHandle, keepFront: boolean): ShapeHandle {
  if (!occ.sideOf) throw new Error("trim: this kernel cannot tell the sides of a surface");
  const pieces = occ.getFaces(occ.split(shape, tool));
  // A piece's side: where a point inside it lies (its centre, moved onto the piece).
  const side = (f: ShapeHandle) => occ.sideOf!(occ.pointOnFace(f), tool);
  const kept = pieces.filter((f) => (keepFront ? side(f) > 1e-9 : side(f) < -1e-9));
  if (kept.length === pieces.length) throw new Error("trim: the tool surface does not cut the surface (it lies wholly on the side kept)");
  if (kept.length === 0) throw new Error("trim: nothing of the surface is on the side kept; keep the other side");
  return kept.length === 1 ? kept[0]! : (occ.sewShapes(kept, 1e-3) ?? occ.makeCompound(kept));
}

/** A surface body with every opening cut into its faces filled (each face's inner boundaries taken away). */
export function untrim(occ: OccApi, shape: ShapeHandle): ShapeHandle {
  if (!occ.untrimFaces) throw new Error("untrim: this kernel cannot take a face's holes away");
  return occ.untrimFaces(shape);
}

/**
 * The OPENINGS a surface body's open edges bound, filled: for each edge given, the loop of open edges (edges of one
 * face only) it is on, closed by a face: a flat one when the loop lies in a plane, else a filling surface through the
 * loop. An opening bounded by several faces (a box with no lid) is filled as one, and the body sewn again: a solid when
 * that closes it.
 */
export function fillOpenings(occ: OccApi, shape: ShapeHandle, picked: ShapeHandle[]): ShapeHandle {
  if (!occ.openEdges) throw new Error("untrim: this kernel cannot list a surface's open edges");
  const faces = occ.getFaces(shape);
  const key = (p: Vec3) => p.map((c) => Math.round(c * 1e4)).join(",");
  const open = occ.openEdges(shape);
  const ends = (e: ShapeHandle) => {
    const vs = occ.getVertices(e).map((v) => occ.vertexPosition(v));
    return [key(vs[0]!), key(vs[vs.length - 1]!)];
  };
  const fills: ShapeHandle[] = [];
  const done = new Set<string>();
  for (const e of picked) {
    const start = open.find((x) => key(occ.edgeMidpoint(x)) === key(occ.edgeMidpoint(e)));
    if (!start) throw new Error("untrim: an edge picked is not an open edge of the surface (it is between two faces)");
    if (done.has(key(occ.edgeMidpoint(start)))) continue;
    // Walk the open edges end to end from the one picked, until the loop closes.
    const loop = [start];
    let [first, at] = ends(start);
    while (at !== first) {
      const next = open.find((x) => !loop.includes(x) && ends(x).includes(at!));
      if (!next) throw new Error("untrim: the open edges from the one picked do not close a loop");
      loop.push(next);
      const [a, b] = ends(next);
      at = a === at ? b : a;
    }
    for (const x of loop) done.add(key(occ.edgeMidpoint(x)));
    const wire = occ.makeWire(loop);
    const pts = loop.flatMap((x) => occ.discretizeEdge(x, 8));
    fills.push(flat(pts) ? occ.makeFace(wire) : fillWire(occ, wire));
  }
  const sewn = occ.sewShapes([...faces, ...fills], 1e-3);
  if (sewn === null) throw new Error("untrim: the filled opening could not be joined to the surface");
  return sewn;
}

function fillWire(occ: OccApi, wire: ShapeHandle): ShapeHandle {
  if (!occ.fillWire) throw new Error("untrim: this kernel cannot fill an opening that is not flat");
  return occ.fillWire(wire);
}

/** Whether points lie in one plane (within a micrometre of the plane through their spread). */
function flat(pts: Vec3[]): boolean {
  const c = pts.reduce((a, p) => V.add(a, V.scale(p, 1 / pts.length)), [0, 0, 0] as Vec3);
  let n: Vec3 = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) n = V.add(n, V.cross(V.sub(pts[i]!, c), V.sub(pts[(i + 1) % pts.length]!, c)));
  if (V.len(n) < 1e-12) return true;
  const u = V.normalize(n);
  return pts.every((p) => Math.abs(V.dot(V.sub(p, c), u)) < 1e-3);
}

/**
 * A surface body grown past open edges by `distance`: each edge's face continued along its own surface (the natural
 * extension, `OccApi.extensionFace`), the strips sewn to the body. An edge between two faces is no open edge.
 */
export function extendEdges(occ: OccApi, shape: ShapeHandle, edges: ShapeHandle[], distance: number): ShapeHandle {
  if (!occ.extensionFace) throw new Error("extend: this kernel cannot continue a surface");
  const faces = occ.getFaces(shape);
  const open = new Set((occ.openEdges?.(shape) ?? []).map((e) => occ.edgeMidpoint(e).map((c) => Math.round(c * 1e4)).join(",")));
  const strips = edges.map((edge) => {
    if (occ.openEdges && !open.has(occ.edgeMidpoint(edge).map((c) => Math.round(c * 1e4)).join(","))) throw new Error("extend: an edge picked is not an open edge of the surface (it is between two faces, or a seam)");
    return occ.extensionFace!(faceOfOpenEdge(occ, faces, edge, "extend"), edge, distance);
  });
  const sewn = occ.sewShapes([...faces, ...strips], 1e-3);
  if (sewn === null) throw new Error("extend: the strips could not be joined to the surface");
  return sewn;
}

/** The one face an open edge bounds; refused when the edge bounds none or two. */
export function faceOfOpenEdge(occ: OccApi, faces: ShapeHandle[], edge: ShapeHandle, what: string): ShapeHandle {
  const mid = occ.edgeMidpoint(edge);
  const tol = 1e-6 * Math.max(1, V.len(mid));
  const near = (f: ShapeHandle) => Math.min(...occ.getEdges(f).map((e) => V.dist(occ.edgeMidpoint(e), mid)));
  const touching = faces.filter((f) => near(f) <= tol);
  if (touching.length === 0) throw new Error(`${what}: an edge picked is not an edge of the surface`);
  if (touching.length > 1) throw new Error(`${what}: an edge picked is between two faces; only an open edge has a side to continue`);
  return touching[0]!;
}

/**
 * REPLACE A FACE of a solid by a surface: the face is taken away, each face next to it is continued along its own
 * surface (`OccApi.extensionFace`) past the surface, and the body is closed by the surface where those continued faces
 * meet it. The body grows to the surface or is cut back to it, whichever side it lies. The surface must reach across
 * every face next to the one replaced (Extend it first when it does not).
 */
export function replaceFace(occ: OccApi, solid: ShapeHandle, face: ShapeHandle, surface: ShapeHandle): ShapeHandle {
  if (!occ.extensionFace || !occ.sideOf || !occ.overFace || !occ.distanceToPoint) throw new Error("replace face: this kernel cannot continue a face");
  const key = (p: Vec3) => p.map((c) => Math.round(c * 1e4)).join(",");
  const faces = occ.getFaces(solid);
  const own = new Set(occ.getEdges(face).map((e) => key(occ.edgeMidpoint(e))));
  const others = faces.filter((f) => key(occ.faceCenter(f)) !== key(occ.faceCenter(face)) || occ.faceArea(f) !== occ.faceArea(face));
  const neighbours = others.filter((f) => occ.getEdges(f).some((e) => own.has(key(occ.edgeMidpoint(e)))));
  const rest = others.filter((f) => !neighbours.includes(f));
  if (rest.length === 0) throw new Error("replace face: the body has no face but the one replaced and those next to it");
  const box = [occ.getBounds(solid), occ.getBounds(surface)];
  const reach = 2 * V.dist([0, 1, 2].map((k) => Math.min(box[0]!.min[k]!, box[1]!.min[k]!)) as Vec3, [0, 1, 2].map((k) => Math.max(box[0]!.max[k]!, box[1]!.max[k]!)) as Vec3);
  // Each neighbour continued past the edge it shared with the face replaced.
  const strips = neighbours.flatMap((g) => occ.getEdges(g).filter((e) => own.has(key(occ.edgeMidpoint(e)))).map((e) => occ.extensionFace!(g, e, reach)));
  const walls = occ.makeCompound([...rest, ...neighbours, ...strips]);
  const pieces = occ.getFaces(occ.split(walls, surface));
  const inner = Math.sign(occ.sideOf(occ.pointOnFace(rest[0]!), surface));
  if (inner === 0) throw new Error("replace face: the body's other faces lie on the surface");
  const kept = pieces.filter((f) => Math.sign(occ.sideOf!(occ.pointOnFace(f), surface)) === inner);
  // The pieces of the surface the kept walls close round: every edge of such a piece lies on the kept walls (points along
  // it, not its middle alone: a wall split at a seam has its edges in other pieces than the cap's one edge).
  const keptWalls = occ.makeCompound(kept);
  const tol = 1e-6 * reach + 1e-6;
  const onWalls = (e: ShapeHandle) => occ.discretizeEdge(e, 6).every((p) => occ.distanceToPoint!(keptWalls, p) <= tol);
  // A piece over the face replaced, not over an opening in it (a hole's bore stays open).
  const over = (f: ShapeHandle) => !occ.overFace || occ.overFace(face, occ.pointOnFace(f));
  const caps = occ.getFaces(occ.split(surface, walls)).filter((f) => occ.getEdges(f).every(onWalls) && over(f));
  if (caps.length === 0) throw new Error("replace face: the surface does not reach across every face next to the one replaced (extend it first)");
  const made = occ.sewShapes([...kept, ...caps], 1e-3);
  if (made === null || occ.getSolids(made).length !== 1) throw new Error("replace face: the faces kept and the surface do not close a body");
  return occ.getSolids(made)[0]!;
}

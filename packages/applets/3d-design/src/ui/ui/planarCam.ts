// First-party PLANAR CAM — 2D profile cutting (laser / plasma / waterjet) from a selected planar face
// or a set of selected edges. Unlike 3D subtractive CAM (drill/mill → the FreeCAD server), a planar cut
// is just "trace this 2D outline at a feed with the beam on", so we generate the G-code entirely in the
// browser from the OCC kernel — no server, no GPL engine, fully verifiable.
//
// Pipeline: resolve the selection → discretize its boundary edges to world polylines → chain them into
// loops → project onto the selection's plane (the face plane, or a best-fit plane for loose edges) →
// emit G-code (holes first, outer last; rapid → beam on → trace → beam off).

import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import type { Vec3 } from "../kernel/geom";

type V = Vec3;
type P2 = [number, number];

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: V): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V): V => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const dist = (a: V, b: V): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export interface PlanarCutParams {
  /** Cutting feedrate, mm/min. */
  feed: number;
  /** Passes per loop (thicker stock / plasma). */
  passes: number;
  /** Beam/torch power % (emitted as the S word + a comment). */
  power: number;
  /** Rapid clearance height. */
  safeZ: number;
  /** Discretization segments per edge (curves). */
  segments?: number;
}

/** A 2D frame on a plane: project a world point onto (u,v). */
function planeFrame(c: V, n: V): (p: V) => P2 {
  const nn = norm(n);
  const up: V = Math.abs(nn[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(up, nn));
  const v = cross(nn, u);
  return (p: V) => {
    const d = sub(p, c);
    return [dot(d, u), dot(d, v)];
  };
}

/** Newell's-method plane normal + centroid for a loose set of coplanar-ish points. */
function bestFitPlane(pts: V[]): { c: V; n: V } {
  let cx = 0,
    cy = 0,
    cz = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const k = pts.length || 1;
  const c: V = [cx / k, cy / k, cz / k];
  let nx = 0,
    ny = 0,
    nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const n = len([nx, ny, nz]) < 1e-9 ? ([0, 0, 1] as V) : norm([nx, ny, nz]);
  return { c, n };
}

/** Chain polylines (each a world-space point list) into connected chains by shared endpoints. */
function chainLoops(polys: V[][], tol: number): V[][] {
  const remaining = polys.filter((p) => p.length >= 2).map((p) => p.slice());
  const chains: V[][] = [];
  const near = (a: V, b: V) => dist(a, b) <= tol;
  let guard = 0;
  while (remaining.length && guard++ < 100000) {
    let chain = remaining.shift()!;
    let extended = true;
    while (extended) {
      extended = false;
      const start = chain[0]!;
      const end = chain[chain.length - 1]!;
      if (chain.length > 2 && near(start, end)) break; // closed
      for (let i = 0; i < remaining.length; i++) {
        const poly = remaining[i]!;
        const ps = poly[0]!;
        const pe = poly[poly.length - 1]!;
        if (near(end, ps)) chain = chain.concat(poly.slice(1));
        else if (near(end, pe)) chain = chain.concat(poly.slice().reverse().slice(1));
        else if (near(start, pe)) chain = poly.slice().concat(chain.slice(1));
        else if (near(start, ps)) chain = poly.slice().reverse().concat(chain.slice(1));
        else continue;
        remaining.splice(i, 1);
        extended = true;
        break;
      }
    }
    chains.push(chain);
  }
  return chains;
}

/** Drop points that are collinear with their neighbours (compact G-code). */
function simplify2d(loop: P2[], tol = 1e-3): P2[] {
  if (loop.length < 3) return loop;
  const out: P2[] = [loop[0]!];
  for (let i = 1; i < loop.length - 1; i++) {
    const a = out[out.length - 1]!;
    const b = loop[i]!;
    const c = loop[i + 1]!;
    // Perp distance of b from line a→c.
    const abx = c[0] - a[0],
      aby = c[1] - a[1];
    const l = Math.hypot(abx, aby) || 1;
    const cross2 = Math.abs((b[0] - a[0]) * aby - (b[1] - a[1]) * abx) / l;
    if (cross2 > tol) out.push(b);
  }
  out.push(loop[loop.length - 1]!);
  return out;
}

function signedArea(loop: P2[]): number {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i]!;
    const q = loop[(i + 1) % loop.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Emit G-code for a set of 2D loops (holes first, outer last). */
function loopsToGcode(loops: P2[][], params: PlanarCutParams, header: string): string {
  const f = (n: number) => n.toFixed(3);
  const S = Math.round(params.power);
  const feed = params.feed;
  const passes = Math.max(1, params.passes | 0);
  // Cut smaller loops (holes) before the outer boundary so the part isn't freed before its holes are cut.
  const ordered = loops
    .map((l) => simplify2d(l))
    .filter((l) => l.length >= 2)
    .sort((a, b) => Math.abs(signedArea(a)) - Math.abs(signedArea(b)));
  const out: string[] = [
    `; ${header}`,
    `; power ${S}% · feed ${feed} mm/min · ${passes} pass(es)`,
    "G21",
    "G90",
    `G0 Z${f(params.safeZ)}`,
  ];
  for (const loop of ordered) {
    const [x0, y0] = loop[0]!;
    // A CLOSED loop already ends at its start (OCC shares boundary vertices, so the chain's last point
    // equals the first) — tracing every point closes it naturally. An OPEN edge selection ends elsewhere
    // and must stay open, so we never force a return-to-start.
    out.push(`G0 X${f(x0)} Y${f(y0)}`, "G0 Z0", `M3 S${S}`);
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 1; i < loop.length; i++)
        out.push(`G1 X${f(loop[i]![0])} Y${f(loop[i]![1])} F${f(feed)}`);
    }
    out.push("M5", `G0 Z${f(params.safeZ)}`);
  }
  out.push("M2");
  return out.join("\n") + "\n";
}

const TOL = 1e-3; // mm — OCC shares exact vertices, so a tight endpoint tolerance is safe.

/** Planar-cut G-code for a selected planar FACE (its outline + holes). */
export function cutFaceGcode(
  occ: OccApi,
  face: ShapeHandle,
  params: PlanarCutParams,
  header: string,
): string | null {
  const segments = params.segments ?? 32;
  const edges = occ.getEdges(face);
  if (!edges.length) return null;
  const polys = edges.map((e) => occ.discretizeEdge(e, segments)).filter((p) => p.length >= 2);
  if (!polys.length) return null;
  const project = planeFrame(occ.faceCenter(face), occ.faceNormal(face));
  const loops = chainLoops(polys, TOL).map((loop) => loop.map(project));
  if (!loops.length) return null;
  return loopsToGcode(loops, params, header);
}

/** Planar-cut G-code for a set of selected EDGES (best-fit plane; open or closed chains). */
export function cutEdgesGcode(
  occ: OccApi,
  edges: ShapeHandle[],
  params: PlanarCutParams,
  header: string,
): string | null {
  const segments = params.segments ?? 32;
  const polys = edges.map((e) => occ.discretizeEdge(e, segments)).filter((p) => p.length >= 2);
  if (!polys.length) return null;
  const chains = chainLoops(polys, TOL);
  const all: V[] = chains.flat();
  const { c, n } = bestFitPlane(all);
  const project = planeFrame(c, n);
  const loops = chains.map((loop) => loop.map(project));
  if (!loops.length) return null;
  return loopsToGcode(loops, params, header);
}

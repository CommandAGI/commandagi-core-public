// THE SURFACES OF A FLOW STUDY — the closed surface of a body cut into patches, as the flow kernel meshes them
// (docs/formats.md § studies: a flow study). Pure: a body's tessellation (`occ.mesh`: triangles with the B-rep face
// each came from), which faces each patch's pick found, and nothing else.
//
// Every triangle of the body is in exactly one patch: each inlet's faces, each outlet's faces (a patch is named by
// its id in the study), and the walls (every other face). The patches are written in metres (the part is in millimetres; the flow kernel is in SI). The block
// that snappyHexMesh cuts covers the body's box with a margin, and the point inside the fluid is one the surface
// encloses (by the parity of a ray), as far from it as the grid of candidates offers.

export type Vec3 = [number, number, number];

export interface Tessellation {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  /** Per-vertex shading normals: they say which side of a triangle is outside. */
  normals?: ArrayLike<number>;
  /** Per B-rep face: its triangles are `indices[start … start + count)`. */
  faceGroups: { start: number; count: number }[];
}

export type PatchRole = "inlet" | "outlet" | "wall";

export interface Patch {
  name: string;
  role: PatchRole;
  faces: number[];
  triangles: number;
  /** Its area. @unit m² */
  area: number;
  /** ASCII STL, in metres. */
  stl: string;
}

export interface FlowSurfaces {
  patches: Patch[];
  /** The background block snappyHexMesh cuts: the body's box and a margin. @unit m */
  bounds: [Vec3, Vec3];
  /** A point inside the fluid (snappyHexMesh's locationInMesh). @unit m */
  inside: Vec3;
  /** Into the fluid through each inlet, by its name: minus its area-weighted outward normal (unit). */
  directions: Record<string, Vec3>;
}

/** The name of the walls' patch; no inlet or outlet may take it. */
export const WALLS = "walls";
/** A patch's name: an OpenFOAM patch and a file's name, so letters, digits, `_` and `-`, starting with a letter. */
const PATCH_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const MM = 0.001;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const num = (x: number) => {
  const r = +x.toPrecision(9);
  return Object.is(r, -0) ? "0" : String(r);
};

/**
 * The triangles of a tessellation as point triples, in millimetres, each wound outward: the side its shading normals
 * face (a tessellator may wind a reversed face the other way), as the study mode reads a face's normal.
 */
function triangles(mesh: Tessellation, start: number, count: number): [Vec3, Vec3, Vec3][] {
  const p = mesh.positions, ix = mesh.indices, vn = mesh.normals, out: [Vec3, Vec3, Vec3][] = [];
  const v = (k: number): Vec3 => [p[ix[k]! * 3]!, p[ix[k]! * 3 + 1]!, p[ix[k]! * 3 + 2]!];
  const shade = (k: number): Vec3 => (vn ? [vn[ix[k]! * 3]!, vn[ix[k]! * 3 + 1]!, vn[ix[k]! * 3 + 2]!] : [0, 0, 0]);
  for (let k = start; k + 2 < start + count; k += 3) {
    const [a, b, c] = [v(k), v(k + 1), v(k + 2)];
    const n = cross(sub(b, a), sub(c, a)), s = [shade(k), shade(k + 1), shade(k + 2)].reduce<Vec3>((t, x) => [t[0] + x[0], t[1] + x[1], t[2] + x[2]], [0, 0, 0]);
    out.push(n[0] * s[0] + n[1] * s[1] + n[2] * s[2] < 0 ? [a, c, b] : [a, b, c]);
  }
  return out;
}

/** ASCII STL of `tris` (millimetres) written in metres, one solid named `name`. */
export function stlText(name: string, tris: [Vec3, Vec3, Vec3][]): string {
  const lines = [`solid ${name}`];
  for (const [a, b, c] of tris) {
    const n = cross(sub(b, a), sub(c, a)), l = len(n) || 1;
    lines.push(`  facet normal ${num(n[0] / l)} ${num(n[1] / l)} ${num(n[2] / l)}`, "    outer loop");
    for (const q of [a, b, c]) lines.push(`      vertex ${num(q[0] * MM)} ${num(q[1] * MM)} ${num(q[2] * MM)}`);
    lines.push("    endloop", "  endfacet");
  }
  lines.push(`endsolid ${name}`, "");
  return lines.join("\n");
}

/** Whether `q` is inside the closed surface `tris` (Möller–Trumbore along one fixed, oblique ray; odd = inside). */
function enclosed(q: Vec3, tris: [Vec3, Vec3, Vec3][]): boolean {
  const d: Vec3 = [0.5773, 0.5774, 0.5775];
  let hits = 0;
  for (const [a, b, c] of tris) {
    const e1 = sub(b, a), e2 = sub(c, a), h = cross(d, e2), det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(q, a), u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det;
    if (u < 0 || u > 1) continue;
    const qv = cross(s, e1), v = (d[0] * qv[0] + d[1] * qv[1] + d[2] * qv[2]) / det;
    if (v < 0 || u + v > 1) continue;
    if ((e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) / det > 1e-9) hits++;
  }
  return hits % 2 === 1;
}

/** The distance from `q` to the nearest vertex of `tris`: a cheap measure of how deep inside a candidate lies. */
const depth = (q: Vec3, tris: [Vec3, Vec3, Vec3][]) => Math.min(...tris.flat().map((v) => len(sub(v, q))));

/**
 * The patches of one body: `picked` names the faces of each inlet and outlet, in order; every other face is a wall.
 * Throws when a patch found no face, when two patches share a face or a name, or when no point is inside.
 */
export function flowSurfaces(mesh: Tessellation, picked: { name: string; role: "inlet" | "outlet"; faces: number[] }[]): FlowSurfaces {
  if (!picked.some((p) => p.role === "inlet") || !picked.some((p) => p.role === "outlet")) throw new Error("a flow needs at least one inlet and one outlet");
  const owner = new Map<number, string>();
  const names = new Set<string>();
  for (const p of picked) {
    if (!PATCH_NAME.test(p.name)) throw new Error(`${JSON.stringify(p.name)} is not a patch's name: letters, digits, _ and -, starting with a letter`);
    if (p.name === WALLS) throw new Error(`"${WALLS}" is the walls' patch: name the ${p.role} otherwise`);
    if (names.has(p.name)) throw new Error(`two patches are named ${p.name}: an inlet's or an outlet's id is its own`);
    names.add(p.name);
    if (!p.faces.length) throw new Error(`the ${p.name} pick found no face of the body`);
    for (const f of p.faces) {
      if (f < 0 || f >= mesh.faceGroups.length) throw new Error(`the ${p.name} pick names face ${f}, which the body's tessellation does not hold`);
      const was = owner.get(f);
      if (was) throw new Error(`face ${f} is in both the ${was} and the ${p.name}: a face is in one patch`);
      owner.set(f, p.name);
    }
  }
  const walls = mesh.faceGroups.map((_, i) => i).filter((i) => !owner.has(i));
  if (!walls.length) throw new Error("no face is left for the walls: the inlets and the outlets are the whole body");
  const all: { name: string; role: PatchRole; faces: number[] }[] = [...picked, { name: WALLS, role: "wall", faces: walls }];
  const every: [Vec3, Vec3, Vec3][] = [];
  const patches = all.map(({ name, role, faces }) => {
    const tris = faces.flatMap((f) => triangles(mesh, mesh.faceGroups[f]!.start, mesh.faceGroups[f]!.count));
    every.push(...tris);
    const area = tris.reduce((s, [a, b, c]) => s + len(cross(sub(b, a), sub(c, a))) / 2, 0) * MM * MM;
    return { name, role, faces, triangles: tris.length, area, stl: stlText(name, tris), tris };
  });
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of every.flat())
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i]!, v[i]!);
      hi[i] = Math.max(hi[i]!, v[i]!);
    }
  const margin = 0.02 * len(sub(hi, lo));
  // Candidates on a 7 × 7 × 7 grid of the box: the deepest one the surface encloses. The grid is moved off the box's
  // simple fractions, so the point never lies on a face of the background block's cells (snappyHexMesh refuses that).
  let inside: Vec3 | null = null, best = -1;
  const at = (axis: number, n: number) => lo[axis]! + (hi[axis]! - lo[axis]!) * (n / 8 + 0.0137 * (axis + 1));
  for (let i = 1; i < 8; i++)
    for (let j = 1; j < 8; j++)
      for (let k = 1; k < 8; k++) {
        const q: Vec3 = [at(0, i), at(1, j), at(2, k)];
        if (!enclosed(q, every)) continue;
        const d = depth(q, every);
        if (d > best) [inside, best] = [q, d];
      }
  if (!inside) throw new Error("no point inside the body was found: the fluid body is not a closed solid");
  const inward = (tris: [Vec3, Vec3, Vec3][]): Vec3 => {
    const n = tris.reduce<Vec3>((s, [a, b, c]) => {
      const x = cross(sub(b, a), sub(c, a));
      return [s[0] + x[0], s[1] + x[1], s[2] + x[2]];
    }, [0, 0, 0]);
    const l = len(n) || 1;
    return [-n[0] / l, -n[1] / l, -n[2] / l].map((x) => (Object.is(+x.toFixed(9), -0) ? 0 : +x.toFixed(9))) as Vec3;
  };
  const m = (v: Vec3): Vec3 => [+(v[0] * MM).toPrecision(9), +(v[1] * MM).toPrecision(9), +(v[2] * MM).toPrecision(9)];
  return {
    patches: patches.map(({ tris: _t, ...p }) => p),
    bounds: [m([lo[0] - margin, lo[1] - margin, lo[2] - margin]), m([hi[0] + margin, hi[1] + margin, hi[2] + margin])],
    inside: m(inside),
    directions: Object.fromEntries(patches.filter((p) => p.role === "inlet").map((p) => [p.name, inward(p.tris)])),
  };
}

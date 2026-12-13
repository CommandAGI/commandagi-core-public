/**
 * Rounded edges at render time. No made thing has a razor-sharp 90° edge: a desk's top, a wall's corner, a crate, a
 * rack's upright each has a small round or chamfer that catches a line of light. A box drawn with mathematically sharp
 * edges is the first thing that reads as "computer graphics" (owner, 2026-11-30: "too many perfect rectangles").
 * Filleting every edge of every B-rep would multiply the kernel's work and the triangles; so the round is drawn in the
 * shading instead, sized by the part.
 *
 * `addRenderBevelAttributes` splits a geometry into its faces (triangles joined across edges gentler than the crease
 * angle) and fits each face a shape the shader can measure exactly per pixel: a planar face a rounded rectangle in its
 * own plane (a rectangle, a disc, a slot), a curved face that is an extrusion (a cylinder's side, a rounded block's band)
 * the band between its two rims. Per vertex it writes the vertex's coordinates in that shape's frame (`aFaceUV`, mm)
 * and the shape (`aFaceBox`: half sizes, bevel radius, corner radius, mm; a geometry without it reads (0, 0, 0, 1): no
 * round). A side of the shape is rounded only where the face meets a neighbour at a convex crease; a side that is not
 * is pushed far out. The bevel radius is the part's: 8 % of the narrowest of the face and its neighbours across those
 * creases (a 30 mm desk top about 2.4 mm, a 150 mm wall 12 mm), so the round reads at the scale of the thing.
 *
 * `applyRenderBevel` chains the shading onto a material: within the radius of a rounded side the normal turns toward
 * the side's outward direction as a quarter-round would (to 45° at the edge, where the neighbour's turn meets it), the
 * side's direction taken from the screen derivatives of `aFaceUV`, so no tangent is stored. Far away the band is held
 * to about two pixels, so a distant edge keeps its line of light instead of flickering away. Along the round the paint is
 * a little worn (lighter and rougher, ragged). Imported organic meshes (people, plants) fit no face shape and are left
 * as they are. Chains over `applyRelief`, `applyAperiodicMetal`, `applySurfaceMottle` and the lit interior's patch.
 */
import * as THREE from "three";
import type { SurfaceProfile } from "./drawnMaterials";

export interface BevelMaterialHint extends SurfaceProfile {
  name?: string;
}

const HARD_NAME_RE = /hardened|440c|ceramic|glass|sapphire|chrome|bearing|leadscrew|quartz|silicon\b/i;
const SOFT_NAME_RE = /silicone|rubber|elastomer|tpu|foam|neoprene|gasket|pad|fabric|cloth|upholster/i;

/**
 * How round a material's edges are, as a factor of the part's bevel radius: hard, polished materials (glass, hardened
 * steel, ceramic) hold a crisp edge (0.5), metals 0.8, paints and polymers 1, soft materials (rubber, foam, fabric) 1.6.
 * An emitter has none (0): a lamp's face is not lit by its own edge.
 */
export function bevelScaleForMaterial(m: BevelMaterialHint): number {
  if ((m.emissiveIntensity ?? 0) > 0) return 0;
  const name = m.name ?? "";
  if ((m.transmission ?? 0) >= 0.3 || HARD_NAME_RE.test(name)) return 0.5;
  if (m.metalness >= 0.85 && m.roughness < 0.28) return 0.5;
  if (SOFT_NAME_RE.test(name)) return 1.6;
  if (m.metalness >= 0.5) return 0.8;
  if (m.roughness >= 0.85) return 1.3;
  return 1;
}

export interface RenderBevelOptions {
  /** Skip meshes larger than this triangle cap to protect frame build time on giant terrain/scanned meshes. */
  maxTriangles?: number;
}

/** A side that is not rounded is pushed this far out (mm): no pixel of the face comes near it. */
const FAR_MM = 1e6;
/** The bevel radius as a fraction of the narrowest face it joins, and its limits (mm). */
const BEVEL_FRACTION = 0.08;
const BEVEL_MIN_MM = 0.3;
const BEVEL_MAX_MM = 14;

interface Region {
  tris: number[];
  /** Area-weighted normal sum. */
  nx: number;
  ny: number;
  nz: number;
}

/**
 * Annotate a geometry with each face's measurable shape (`aFaceUV`, `aFaceBox`; see the header). The index and the
 * vertices are left as they are: a vertex used by two faces (a welded mesh) keeps the first face's shape, and the second
 * face is left square. Returns the geometry; `userData.renderBevelFaces` counts the faces given a round.
 */
export function addRenderBevelAttributes(geometry: THREE.BufferGeometry, creaseAngleDeg = 35, options: RenderBevelOptions = {}): THREE.BufferGeometry {
  const pos = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return geometry;
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  if (triCount <= 0 || triCount > (options.maxTriangles ?? 120_000)) return geometry;
  const P = pos.array as ArrayLike<number>;
  const vi = index ? (k: number) => index.getX(k) : (k: number) => k;
  const cosCrease = Math.cos((creaseAngleDeg * Math.PI) / 180);

  // Weld coincident vertices (a B-rep's faces each have their own), so the faces' shared edges are found.
  const weldOf = new Int32Array(pos.count);
  const weldMap = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(P[i * 3]! * 1e3)},${Math.round(P[i * 3 + 1]! * 1e3)},${Math.round(P[i * 3 + 2]! * 1e3)}`;
    let w = weldMap.get(k);
    if (w === undefined) weldMap.set(k, (w = weldMap.size));
    weldOf[i] = w;
  }
  const W = weldMap.size;

  const tn = new Float32Array(triCount * 3), ta = new Float32Array(triCount), tc = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const a = vi(t * 3) * 3, b = vi(t * 3 + 1) * 3, c = vi(t * 3 + 2) * 3;
    const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!;
    const vx = P[c]! - P[a]!, vy = P[c + 1]! - P[a + 1]!, vz = P[c + 2]! - P[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    ta[t] = l / 2;
    if (l > 1e-12) (tn[t * 3] = nx / l), (tn[t * 3 + 1] = ny / l), (tn[t * 3 + 2] = nz / l);
    tc[t * 3] = (P[a]! + P[b]! + P[c]!) / 3;
    tc[t * 3 + 1] = (P[a + 1]! + P[b + 1]! + P[c + 1]!) / 3;
    tc[t * 3 + 2] = (P[a + 2]! + P[b + 2]! + P[c + 2]!) / 3;
  }

  // Each triangle edge's neighbour across it (-1: open, or more than two triangles meet there).
  const nb = new Int32Array(triCount * 3).fill(-1);
  const firstAt = new Map<number, number>();
  for (let t = 0; t < triCount; t++) {
    if (!(ta[t]! > 0)) continue;
    for (let e = 0; e < 3; e++) {
      const u = weldOf[vi(t * 3 + e)]!, v = weldOf[vi(t * 3 + ((e + 1) % 3))]!;
      if (u === v) continue;
      const key = u < v ? u * W + v : v * W + u;
      const had = firstAt.get(key);
      if (had === undefined) firstAt.set(key, t * 3 + e);
      else if (had >= 0) {
        nb[had] = t;
        nb[t * 3 + e] = Math.floor(had / 3);
        firstAt.set(key, -1);
      }
    }
  }
  const dotN = (s: number, t: number) => tn[s * 3]! * tn[t * 3]! + tn[s * 3 + 1]! * tn[t * 3 + 1]! + tn[s * 3 + 2]! * tn[t * 3 + 2]!;

  // Faces: triangles joined across edges gentler than the crease angle.
  const regionOf = new Int32Array(triCount).fill(-1);
  const regions: Region[] = [];
  const stack: number[] = [];
  for (let s = 0; s < triCount; s++) {
    if (regionOf[s] !== -1 || !(ta[s]! > 0)) continue;
    const r: Region = { tris: [], nx: 0, ny: 0, nz: 0 };
    const id = regions.length;
    regions.push(r);
    regionOf[s] = id;
    stack.push(s);
    while (stack.length) {
      const t = stack.pop()!;
      r.tris.push(t);
      r.nx += tn[t * 3]! * ta[t]!;
      r.ny += tn[t * 3 + 1]! * ta[t]!;
      r.nz += tn[t * 3 + 2]! * ta[t]!;
      for (let e = 0; e < 3; e++) {
        const o = nb[t * 3 + e]!;
        if (o >= 0 && regionOf[o] === -1 && dotN(t, o) >= cosCrease) {
          regionOf[o] = id;
          stack.push(o);
        }
      }
    }
  }

  const faceUV = new Float32Array(pos.count * 2);
  const faceBox = new Float32Array(pos.count * 4);
  const claimed = new Int32Array(pos.count).fill(-1);
  /** Each face's shape before its radius: frame, centre, half sizes, corner radius, and its narrowest width. */
  type Fit = { o: number[]; u: number[]; v: number[]; hu: number; hv: number; rad: number; width: number };
  const fits: (Fit | null)[] = new Array(regions.length).fill(null);
  /** The regions each region meets at a convex crease on one of its rounded sides. */
  const neighbours: Set<number>[] = regions.map(() => new Set());

  const pt = (i: number) => [P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!];
  const sub = (a: number[], b: number[]) => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
  const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const norm = (a: number[]) => { const l = Math.hypot(a[0]!, a[1]!, a[2]!); return l > 1e-12 ? [a[0]! / l, a[1]! / l, a[2]! / l] : null; };

  regions.forEach((r, id) => {
    const N = norm([r.nx, r.ny, r.nz]);
    if (!N) return;
    // Its boundary: the crease (or open) edges, each with whether it is convex (the neighbour turns away from the face).
    const edges: { a: number; b: number; convex: boolean; other: number }[] = [];
    let planar = true;
    for (const t of r.tris) {
      if (planar && tn[t * 3]! * N[0]! + tn[t * 3 + 1]! * N[1]! + tn[t * 3 + 2]! * N[2]! < 0.9994) planar = false;
      for (let e = 0; e < 3; e++) {
        const o = nb[t * 3 + e]!;
        if (o >= 0 && regionOf[o] === id) continue;
        const a = vi(t * 3 + e), b = vi(t * 3 + ((e + 1) % 3));
        let convex = false;
        if (o >= 0) {
          const mid = [(P[a * 3]! + P[b * 3]!) / 2, (P[a * 3 + 1]! + P[b * 3 + 1]!) / 2, (P[a * 3 + 2]! + P[b * 3 + 2]!) / 2];
          const toOther = [tc[o * 3]! - mid[0]!, tc[o * 3 + 1]! - mid[1]!, tc[o * 3 + 2]! - mid[2]!];
          convex = toOther[0]! * tn[t * 3]! + toOther[1]! * tn[t * 3 + 1]! + toOther[2]! * tn[t * 3 + 2]! < 0;
        }
        edges.push({ a, b, convex, other: o >= 0 ? regionOf[o]! : -1 });
      }
    }
    if (!edges.length) return;
    const verts = new Set<number>();
    for (const t of r.tris) for (let e = 0; e < 3; e++) verts.add(vi(t * 3 + e));
    const o0 = pt(verts.values().next().value!);

    let u: number[] | null = null, v: number[] | null = null;
    let extrusion = false;
    if (planar) {
      // The plane's axes along its longest boundary edge: a box's face is measured along its own sides.
      let best = 0;
      for (const e of edges) {
        const d = sub(pt(e.b), pt(e.a));
        const along = sub(d, N.map((x) => x * dot(d, N)));
        const l = Math.hypot(along[0]!, along[1]!, along[2]!);
        if (l > best) (best = l), (u = norm(along));
      }
      if (!u) return;
      v = cross(N, u);
    } else {
      // A curved face that is an extrusion: every normal square to one axis (a cylinder's side, a rounded block's band).
      let axis: number[] | null = null, most = 0;
      const t0 = r.tris[0]!;
      for (const t of r.tris) {
        const c = cross([tn[t0 * 3]!, tn[t0 * 3 + 1]!, tn[t0 * 3 + 2]!], [tn[t * 3]!, tn[t * 3 + 1]!, tn[t * 3 + 2]!]);
        const l = Math.hypot(c[0]!, c[1]!, c[2]!);
        if (l > most) (most = l), (axis = c);
      }
      axis = axis && most > 0.05 ? norm(axis) : null;
      if (!axis) return;
      for (const t of r.tris) if (Math.abs(tn[t * 3]! * axis[0]! + tn[t * 3 + 1]! * axis[1]! + tn[t * 3 + 2]! * axis[2]!) > 0.08) return;
      extrusion = true;
      v = axis;
      u = norm(cross(axis, N)) ?? [1, 0, 0];
    }

    let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
    for (const i of verts) {
      const d = sub(pt(i), o0), cu = dot(d, u!), cv = dot(d, v!);
      if (cu < umin) umin = cu;
      if (cu > umax) umax = cu;
      if (cv < vmin) vmin = cv;
      if (cv > vmax) vmax = cv;
    }
    const spanU = umax - umin, spanV = vmax - vmin;
    if (!(spanV > 1e-6) || (!extrusion && !(spanU > 1e-6))) return;
    const tol = Math.max(1e-3, 0.004 * Math.min(extrusion ? spanV : Math.min(spanU, spanV), 1e5));
    // Which sides are rounded: one along which a convex crease runs (both its ends on that side's line).
    const side = { u0: false, u1: false, v0: false, v1: false };
    const others: number[] = [];
    for (const e of edges) {
      if (!e.convex) continue;
      const a = sub(pt(e.a), o0), b = sub(pt(e.b), o0);
      const au = dot(a, u!), bu = dot(b, u!), av = dot(a, v!), bv = dot(b, v!);
      let on = false;
      if (!extrusion && Math.abs(au - umin) < tol && Math.abs(bu - umin) < tol) (side.u0 = true), (on = true);
      if (!extrusion && Math.abs(au - umax) < tol && Math.abs(bu - umax) < tol) (side.u1 = true), (on = true);
      if (Math.abs(av - vmin) < tol && Math.abs(bv - vmin) < tol) (side.v0 = true), (on = true);
      if (Math.abs(av - vmax) < tol && Math.abs(bv - vmax) < tol) (side.v1 = true), (on = true);
      if (on && e.other >= 0) others.push(e.other);
    }
    // A planar face whose outline is not on its box's sides (a disc, a rounded rectangle): its corner radius, from how far
    // the outline stays from the box's corners, kept when more of the outline lies on that rounded box than on the square one.
    let rad = 0;
    if (!extrusion) {
      const hu = spanU / 2, hv = spanV / 2, cu = (umin + umax) / 2, cv = (vmin + vmax) / 2;
      const bound = new Set<number>();
      for (const e of edges) bound.add(e.a), bound.add(e.b);
      const coords = [...bound].map((i) => { const d = sub(pt(i), o0); return [dot(d, u!) - cu, dot(d, v!) - cv]; });
      let nearest = Infinity;
      for (const [x, y] of coords) nearest = Math.min(nearest, Math.hypot(hu - Math.abs(x!), hv - Math.abs(y!)));
      const est = Math.min(nearest / (Math.SQRT2 - 1), Math.min(hu, hv));
      const sdf = (x: number, y: number, rr: number) => {
        const qx = Math.abs(x) - (hu - rr), qy = Math.abs(y) - (hv - rr);
        return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rr;
      };
      if (est > tol) {
        let onSquare = 0, onRound = 0;
        for (const [x, y] of coords) {
          if (Math.abs(sdf(x!, y!, 0)) < tol) onSquare++;
          if (Math.abs(sdf(x!, y!, est)) < tol) onRound++;
        }
        if (onRound > onSquare) rad = est;
      }
      // A rounded outline is rounded all round, or not at all.
      if (rad > 0) {
        const all = edges.every((e) => e.convex);
        if (!all) rad = 0;
        else side.u0 = side.u1 = side.v0 = side.v1 = true;
      }
    }
    if (!side.u0 && !side.u1 && !side.v0 && !side.v1) return;
    // Sides not rounded are pushed out: the box grows and its centre moves away from them.
    let lo = extrusion ? -FAR_MM : side.u0 ? umin : umin - FAR_MM, hi = extrusion ? FAR_MM : side.u1 ? umax : umax + FAR_MM;
    const cuF = (lo + hi) / 2, huF = (hi - lo) / 2;
    lo = side.v0 ? vmin : vmin - FAR_MM;
    hi = side.v1 ? vmax : vmax + FAR_MM;
    const cvF = (lo + hi) / 2, hvF = (hi - lo) / 2;
    const o = [o0[0]! + u![0]! * cuF + v![0]! * cvF, o0[1]! + u![1]! * cuF + v![1]! * cvF, o0[2]! + u![2]! * cuF + v![2]! * cvF];
    const width = extrusion ? spanV : Math.min(spanU, spanV);
    fits[id] = { o, u: u!, v: v!, hu: huF, hv: hvF, rad, width };
    for (const k of others) neighbours[id]!.add(k);
  });

  let rounded = 0;
  regions.forEach((r, id) => {
    const fit = fits[id];
    if (!fit) return;
    // The round is the part's: a fraction of the narrowest of this face and the faces it meets at its rounded sides.
    let narrow = fit.width;
    for (const k of neighbours[id]!) {
      const w = fits[k]?.width;
      if (w !== undefined && w < narrow) narrow = w;
    }
    const bevel = Math.min(BEVEL_MAX_MM, Math.max(BEVEL_MIN_MM, BEVEL_FRACTION * narrow));
    let mine = true;
    for (const t of r.tris) for (let e = 0; e < 3; e++) { const i = vi(t * 3 + e); if (claimed[i] !== -1 && claimed[i] !== id) mine = false; }
    if (!mine) return;
    rounded++;
    for (const t of r.tris)
      for (let e = 0; e < 3; e++) {
        const i = vi(t * 3 + e);
        if (claimed[i] === id) continue;
        claimed[i] = id;
        const d = [P[i * 3]! - fit.o[0]!, P[i * 3 + 1]! - fit.o[1]!, P[i * 3 + 2]! - fit.o[2]!];
        faceUV[i * 2] = d[0]! * fit.u[0]! + d[1]! * fit.u[1]! + d[2]! * fit.u[2]!;
        faceUV[i * 2 + 1] = d[0]! * fit.v[0]! + d[1]! * fit.v[1]! + d[2]! * fit.v[2]!;
        faceBox[i * 4] = fit.hu;
        faceBox[i * 4 + 1] = fit.hv;
        faceBox[i * 4 + 2] = bevel;
        faceBox[i * 4 + 3] = fit.rad;
      }
  });
  geometry.setAttribute("aFaceUV", new THREE.BufferAttribute(faceUV, 2));
  geometry.setAttribute("aFaceBox", new THREE.BufferAttribute(faceBox, 4));
  geometry.userData.renderBevelFaces = rounded;
  return geometry;
}

const BEVEL_VERT_DECL = /* glsl */ `
attribute vec2 aFaceUV;
attribute vec4 aFaceBox;
varying vec2 vFaceUV;
varying vec4 vFaceBox;
`;

const BEVEL_VERT_BODY = /* glsl */ `
vFaceUV = aFaceUV;
vFaceBox = aFaceBox;
`;

const BEVEL_FRAG_DECL = /* glsl */ `
uniform float uBevelScale;
uniform float uBevelWear;
varying vec2 vFaceUV;
varying vec4 vFaceBox;
float bevelHash( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
float bevelNoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  vec2 s = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( bevelHash( i ), bevelHash( i + vec2( 1.0, 0.0 ) ), s.x ), mix( bevelHash( i + vec2( 0.0, 1.0 ) ), bevelHash( i + vec2( 1.0, 1.0 ) ), s.x ), s.y );
}
`;

// The round of a rounded side: within the band the normal turns toward the side's outward direction as a quarter round
// does (asin(1 - d/r)), held at 45° at the edge, where the neighbouring face's own turn meets it. The band is at least
// about a pixel and a half, so a far edge still draws its line of light.
const BEVEL_FRAG_BODY = /* glsl */ `
if ( vFaceBox.z > 0.0 && uBevelScale > 0.0 ) {
  vec2 bq = abs( vFaceUV ) - ( vFaceBox.xy - vFaceBox.w );
  float bevelSd = length( max( bq, 0.0 ) ) + min( max( bq.x, bq.y ), 0.0 ) - vFaceBox.w;
  float bevelD = -bevelSd;
  float bevelR = vFaceBox.z * uBevelScale;
  float bevelPx = length( fwidth( vViewPosition ) );
  float bevelBand = max( bevelR, 2.2 * bevelPx );
  if ( bevelD < bevelBand * 2.5 ) {
    vec2 bs = vec2( vFaceUV.x < 0.0 ? -1.0 : 1.0, vFaceUV.y < 0.0 ? -1.0 : 1.0 );
    vec2 bg = ( bq.x > 0.0 || bq.y > 0.0 ) ? normalize( max( bq, 0.0 ) + 1e-6 ) : ( bq.x > bq.y ? vec2( 1.0, 0.0 ) : vec2( 0.0, 1.0 ) );
    bg *= bs;
    vec3 bpx = dFdx( -vViewPosition ), bpy = dFdy( -vViewPosition );
    vec2 bux = dFdx( vFaceUV ), buy = dFdy( vFaceUV );
    vec3 bN = normal;
    vec3 br1 = cross( bpy, bN ), br2 = cross( bN, bpx );
    float bdet = dot( bpx, br1 );
    vec3 bOut = ( ( br1 * bux.x + br2 * buy.x ) * bg.x + ( br1 * bux.y + br2 * buy.y ) * bg.y ) * ( bdet < 0.0 ? -1.0 : 1.0 );
    bOut -= bN * dot( bOut, bN );
    if ( bevelD < bevelBand && dot( bOut, bOut ) > 1e-20 ) {
      bOut = normalize( bOut );
      float bphi = min( asin( clamp( 1.0 - max( bevelD, 0.0 ) / bevelBand, 0.0, 1.0 ) ), 0.7854 );
      normal = normalize( bN * cos( bphi ) + bOut * sin( bphi ) );
    }
    // Wear along the round: the paint rubbed lighter and the finish duller, in ragged stretches along the edge.
    float bAlong = dot( vFaceUV, abs( bg.x ) > abs( bg.y ) ? vec2( 0.0, 1.0 ) : vec2( 1.0, 0.0 ) );
    float bRag = smoothstep( 0.35, 0.85, bevelNoise( vec2( bAlong * 0.02, vFaceBox.z * 7.0 ) ) * 0.7 + bevelNoise( vec2( bAlong * 0.11, 3.7 ) ) * 0.3 );
    float bWear = uBevelWear * bRag * ( 1.0 - smoothstep( 0.0, bevelBand * 2.5, max( bevelD, 0.0 ) ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, min( diffuseColor.rgb * 1.18 + 0.035, vec3( 1.0 ) ), bWear );
    roughnessFactor = clamp( roughnessFactor + 0.12 * bWear, 0.04, 1.0 );
  }
}
`;

/**
 * Chain the rounded edges onto a material, keeping any `onBeforeCompile` before it. `scale` multiplies each face's
 * bevel radius (`bevelScaleForMaterial`); `wear` (0 to 1) is how much the paint along a round is rubbed. Returns false
 * when `scale <= 0`.
 */
export function applyRenderBevel(mat: THREE.MeshStandardMaterial, scale: number, wear = 0.35): boolean {
  if (!(scale > 0)) return false;
  const inner = mat.onBeforeCompile;
  const innerKey = mat.customProgramCacheKey;
  const uniforms = { uBevelScale: { value: scale }, uBevelWear: { value: wear } };
  mat.userData.renderBevel = uniforms;
  mat.onBeforeCompile = (shader, renderer) => {
    inner.call(mat, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${BEVEL_VERT_DECL}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${BEVEL_VERT_BODY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${BEVEL_FRAG_DECL}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${BEVEL_FRAG_BODY}`);
  };
  mat.customProgramCacheKey = () => `${innerKey.call(mat)}|bevel`;
  mat.needsUpdate = true;
  return true;
}

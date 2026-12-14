/**
 * Triangles for the bodies of a simulation scene (world/sim.js), for a viewer: a body's shape in its own frame in metres,
 * and that shape placed at a pose in millimetres (the scene renderer's unit, Z up). Pure. Flat triangles, three vertices
 * of three numbers each, with per-vertex normals: the shape the SceneView draws and force dragging picks.
 */
import { convexHull } from './convex.js';
import { heatColor, heatScale } from './tactile.js';
import { rodLawOfSpec } from './sim-rod.js';
import { lookShape, bodyId, floatingDynamics } from './sim-bodies.js';
import {
    diffuseSkinningWeights,
    applyAnatomicalRelief,
    computeDualQuaternionSkinning,
    resolveAnatomySpecFromLook,
    SoftTissueBodySolver,
} from './human-anatomy.js';
const SEG = 20, RINGS = 8;
const tri = (out, n, a, b, c, na, nb, nc) => { out.p.push(...a, ...b, ...c); out.n.push(...(na ?? n), ...(nb ?? n), ...(nc ?? n)); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
function box({ hx, hy, hz }) {
    const out = { p: [], n: [] }, v = (sx, sy, sz) => [sx * hx, sy * hy, sz * hz];
    const face = (n, a, b, c, d) => { tri(out, n, a, b, c); tri(out, n, a, c, d); };
    face([1, 0, 0], v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), v(1, -1, 1));
    face([-1, 0, 0], v(-1, 1, -1), v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1));
    face([0, 1, 0], v(1, 1, -1), v(-1, 1, -1), v(-1, 1, 1), v(1, 1, 1));
    face([0, -1, 0], v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1));
    face([0, 0, 1], v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1));
    face([0, 0, -1], v(-1, 1, -1), v(1, 1, -1), v(1, -1, -1), v(-1, -1, -1));
    return out;
}
/** A surface of revolution about Z: rings of [radius, z, nr, nz] from the bottom to the top. */
function revolve(rings) {
    const out = { p: [], n: [] }, at = (i, k) => { const a = k / SEG * Math.PI * 2, [r, z, nr, nz] = rings[i], c = Math.cos(a), s = Math.sin(a); return { p: [r * c, r * s, z], n: [nr * c, nr * s, nz] }; };
    for (let i = 0; i + 1 < rings.length; i++)
        for (let k = 0; k < SEG; k++) {
            const a = at(i, k), b = at(i, k + 1), c = at(i + 1, k + 1), d = at(i + 1, k);
            if (rings[i][0] > 1e-9 || rings[i + 1][0] > 1e-9) {
                tri(out, null, a.p, b.p, c.p, a.n, b.n, c.n);
                tri(out, null, a.p, c.p, d.p, a.n, c.n, d.n);
            }
        }
    return out;
}
function sphere(r) {
    const rings = [];
    for (let i = 0; i <= RINGS * 2; i++) {
        const t = -Math.PI / 2 + i / (RINGS * 2) * Math.PI;
        rings.push([r * Math.cos(t), r * Math.sin(t), Math.cos(t), Math.sin(t)]);
    }
    return revolve(rings);
}
function capsule({ r, half }) {
    const rings = [];
    for (let i = 0; i <= RINGS; i++) {
        const t = -Math.PI / 2 + i / RINGS * (Math.PI / 2);
        rings.push([r * Math.cos(t), -half + r * Math.sin(t), Math.cos(t), Math.sin(t)]);
    }
    for (let i = 0; i <= RINGS; i++) {
        const t = i / RINGS * (Math.PI / 2);
        rings.push([r * Math.cos(t), half + r * Math.sin(t), Math.cos(t), Math.sin(t)]);
    }
    // The rings above put z in the second slot already offset. A body's axis is Z, so use the result as is.
    return revolve(rings);
}
function cylinder({ r, half }) {
    return revolve([[0, -half, 0, -1], [r, -half, 0, -1], [r, -half, 1, 0], [r, half, 1, 0], [r, half, 0, 1], [0, half, 0, 1]]);
}
/** The convex hull of points ([x, y, z] metres) as flat triangles, turned outward (convex.js). */
export function hullMesh(points) {
    const out = { p: [], n: [] }, h = convexHull(points);
    for (const [a, b, c] of h?.faces ?? []) {
        const A = h.points[a], B = h.points[b], C = h.points[c];
        tri(out, unit(cross([B[0] - A[0], B[1] - A[1], B[2] - A[2]], [C[0] - A[0], C[1] - A[1], C[2] - A[2]])), A, B, C);
    }
    return out;
}
/** Convex pieces (a `hulls` shape) as one set of triangles. */
function hullsMesh(pieces) {
    const out = { p: [], n: [] };
    for (const piece of pieces) {
        const m = hullMesh(piece);
        for (const v of m.p)
            out.p.push(v);
        for (const v of m.n)
            out.n.push(v);
    }
    return out;
}
/** Triangles (flat array of xyz, metres) with each face's normal on its three corners. */
function trianglesMesh(v, idx) {
    const out = { p: [], n: [] };
    for (let t = 0; t + 2 < idx.length; t += 3) {
        const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map(i => [v[3 * i], v[3 * i + 1], v[3 * i + 2]]);
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
        for (const q of [a, b, c]) { out.p.push(...q); out.n.push(n[0] / l, n[1] / l, n[2] / l); }
    }
    return out;
}
/** A heightfield's grid as triangles, each cell split on its south-west to north-east diagonal (as the engine's). */
function heightfieldMesh(sh) {
    const v = [], idx = [];
    for (let iy = 0; iy < sh.ny; iy++)
        for (let ix = 0; ix < sh.nx; ix++)
            v.push((ix / (sh.nx - 1) - 0.5) * sh.sx, (iy / (sh.ny - 1) - 0.5) * sh.sy, sh.heights[iy * sh.nx + ix]);
    for (let iy = 0; iy + 1 < sh.ny; iy++)
        for (let ix = 0; ix + 1 < sh.nx; ix++) {
            const sw = iy * sh.nx + ix, se = sw + 1, nw = sw + sh.nx, ne = nw + 1;
            idx.push(sw, se, ne, sw, ne, nw);
        }
    return trianglesMesh(v, idx);
}
/** The shape `{ type, … }` in its own frame, metres: { positions: Float32Array, normals: Float32Array }. */
export function shapeMesh(shape) {
    const m = shape.type === 'box' ? box(shape) : shape.type === 'sphere' ? sphere(shape.r) : shape.type === 'capsule' ? capsule(shape) : shape.type === 'hull' ? hullMesh(shape.points) : shape.type === 'hulls' ? hullsMesh(shape.pieces)
        : shape.type === 'mesh' ? trianglesMesh(shape.vertices, shape.indices) : shape.type === 'heightfield' ? heightfieldMesh(shape) : cylinder(shape);
    return { positions: Float32Array.from(m.p), normals: Float32Array.from(m.n) };
}
const rot = (q, v) => { const [x, y, z] = v, tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x); return [x + q[3] * tx + q[1] * tz - q[2] * ty, y + q[3] * ty + q[2] * tx - q[0] * tz, z + q[3] * tz + q[0] * ty - q[1] * tx]; };
/** A shape mesh placed: position `p` (metres) and quaternion `q` [x, y, z, w] → millimetres. `out` may be reused (same length). */
export function placeMesh(local, p, q, out = { positions: new Float32Array(local.positions.length), normals: new Float32Array(local.normals.length) }) {
    const a = local.positions, n = local.normals;
    for (let i = 0; i < a.length; i += 3) {
        const v = rot(q, [a[i], a[i + 1], a[i + 2]]), w = rot(q, [n[i], n[i + 1], n[i + 2]]);
        out.positions[i] = (v[0] + p[0]) * 1000;
        out.positions[i + 1] = (v[1] + p[1]) * 1000;
        out.positions[i + 2] = (v[2] + p[2]) * 1000;
        out.normals[i] = w[0];
        out.normals[i + 1] = w[1];
        out.normals[i + 2] = w[2];
    }
    return out;
}
/** A point in world metres → the body's own frame, given its position `p` and quaternion `q`. */
export const toLocal = (point, p, q) => rot([-q[0], -q[1], -q[2], q[3]], [point[0] - p[0], point[1] - p[1], point[2] - p[2]]);
/**
 * How the bodies of a robot of bodies are drawn (docs/formats.md § simulations, a robot of bodies): a body with `unit`
 * and `nodes` draws those nodes of its unit's model, carried from where the world places the unit into the body's own
 * frame at its start (`at`, `rot`), so the body's pose moves them. `placed(uid)`: the unit's model meshes as the world
 * places them (millimetres, each with its node `name`), or null while it has not read. → Map(body id → [{ local
 * (metres, the body's frame), color, material }]) for each body whose every node is in its unit's model; a body
 * missing from it is drawn as its shape.
 */
export function nodeLooks(bodies, placed) {
    const out = new Map();
    for (const b of bodies) {
        const meshes = b.unit && b.nodes ? placed(b.unit) : null;
        if (!meshes)
            continue;
        const want = new Set(b.nodes), pieces = meshes.filter(m => want.has(m.name));
        if (!b.nodes.every(n => pieces.some(m => m.name === n)))
            continue;
        const p = b.at ?? [0, 0, 0], q = b.rot ?? [0, 0, 0, 1];
        out.set(b.id, pieces.map(m => {
            const P = m.positions, N = m.normals, positions = new Float32Array(P.length), normals = new Float32Array(P.length);
            for (let i = 0; i < P.length; i += 3) {
                const v = toLocal([P[i] / 1000, P[i + 1] / 1000, P[i + 2] / 1000], p, q), n = toLocal([N[i], N[i + 1], N[i + 2]], [0, 0, 0], q);
                positions.set(v, i);
                normals.set(n, i);
            }
            return { local: { positions, normals }, color: m.color, material: m.material };
        }));
    }
    return out;
}
/**
 * The look of a robot of bodies that is no person (a humanoid robot, a quadruped): each mesh of its model is one node
 * (a link), carried by the body whose `nodes` hold it, so the skinned path (poseSkinned) poses it with weight 1 on that
 * one body. The model is drawn as its definition's frame places it (joint values 0, the bodies' start). → skinnedLook's
 * { meshes, slots, start, unit }, or null when no mesh of the model is a node of one of its bodies.
 */
function nodesLook(robot, meshes, bodies) {
    // Every body of the robot is a slot, so none of them is drawn as its hull too (a body with no mesh draws nothing).
    const bodyOf = new Map(), slots = [], slotOf = new Map(), out = [];
    for (const b of bodies)
        if (b.unit === robot.id) {
            slotOf.set(b.id, slots.length);
            slots.push(b.id);
            for (const n of b.nodes ?? [])
                bodyOf.set(n, b);
        }
    const cs = Math.cos(robot.yaw ?? 0), sn = Math.sin(robot.yaw ?? 0), at = robot.at ?? [0, 0, 0];
    for (const m of meshes) {
        const b = bodyOf.get(m.name);
        if (!b || !m.positions?.length)
            continue;
        const j = slotOf.get(b.id), n = m.positions.length / 3, P = m.positions, N = m.normals;
        const rest = new Float32Array(3 * n), restNormals = new Float32Array(3 * n), index = new Uint8Array(4 * n), weight = new Float32Array(4 * n), colors = new Float32Array(3 * n);
        const c = m.color ?? [0.6, 0.6, 0.6];
        for (let v = 0; v < n; v++) {
            const x = P[3 * v], y = P[3 * v + 1];
            rest.set([at[0] * 1000 + cs * x - sn * y, at[1] * 1000 + sn * x + cs * y, at[2] * 1000 + P[3 * v + 2]], 3 * v);
            if (N)
                restNormals.set([cs * N[3 * v] - sn * N[3 * v + 1], sn * N[3 * v] + cs * N[3 * v + 1], N[3 * v + 2]], 3 * v);
            index[4 * v] = j;
            weight[4 * v] = 1;
            colors.set(c, 3 * v);
        }
        out.push({ name: m.name, rest, restNormals, index, weight, colors, material: m.material ?? { name: 'default', metallic: 0, roughness: 0.6 }, positions: new Float32Array(3 * n), normals: new Float32Array(3 * n) });
    }
    if (!out.length || slots.length > 255)  // a vertex names its slot in a byte
        return null;
    const start = slots.map(id => { const b = bodies.find(x => x.id === id); return { p: b.at ?? [0, 0, 0], q: b.rot ?? [0, 0, 0, 1] }; });
    return { meshes: out, slots, start, unit: robot.id };
}
/** A body's look as one mesh (its ghost): the pieces' triangles together. */
export function mergedLook(pieces) {
    const n = pieces.reduce((s, x) => s + x.local.positions.length, 0), positions = new Float32Array(n), normals = new Float32Array(n);
    let k = 0;
    for (const x of pieces) {
        positions.set(x.local.positions, k);
        normals.set(x.local.normals, k);
        k += x.local.positions.length;
    }
    return { positions, normals };
}
/** A thin four-sided bar from `a` to `b` (millimetres, half-width `r` mm) and a small block at `b`: the tether of a force drag. */
export function tether(a, b, r = 12) {
    const d = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]), s = Math.abs(d[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1], u = unit(cross(d, s)), v = cross(d, u), out = { p: [], n: [] };
    const corner = (o, i) => { const su = i < 2 ? -1 : 1, sv = i === 1 || i === 2 ? 1 : -1; return [o[0] + r * (su * u[0] + sv * v[0]), o[1] + r * (su * u[1] + sv * v[1]), o[2] + r * (su * u[2] + sv * v[2])]; };
    const A = [0, 1, 2, 3].map(i => corner(a, i)), B = [0, 1, 2, 3].map(i => corner(b, i));
    for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4, n = unit(cross([B[i][0] - A[i][0], B[i][1] - A[i][1], B[i][2] - A[i][2]], [A[j][0] - A[i][0], A[j][1] - A[i][1], A[j][2] - A[i][2]]));
        tri(out, n, A[i], A[j], B[j]);
        tri(out, n, A[i], B[j], B[i]);
    }
    // A block at the target end (the pointer's side), so a tether that has caught up with its body still shows where the pointer is.
    for (const [nrm, c0, c1, c2, c3] of [[u, [1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]], [u.map(x => -x), [-1, 1, -1], [-1, -1, -1], [-1, -1, 1], [-1, 1, 1]], [v, [1, 1, -1], [-1, 1, -1], [-1, 1, 1], [1, 1, 1]], [v.map(x => -x), [-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], [d, [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], [d.map(x => -x), [-1, 1, -1], [1, 1, -1], [1, -1, -1], [-1, -1, -1]]]) {
        const at = ([x, y, z]) => [b[0] + 2.2 * r * (x * u[0] + y * v[0] + z * d[0]), b[1] + 2.2 * r * (x * u[1] + y * v[1] + z * d[1]), b[2] + 2.2 * r * (x * u[2] + y * v[2] + z * d[2])];
        tri(out, nrm, at(c0), at(c1), at(c2));
        tri(out, nrm, at(c0), at(c2), at(c3));
    }
    // Both sides: a marker is seen from wherever the camera is, whatever the winding of its faces.
    const n0 = out.p.length;
    for (let i = 0; i < n0; i += 9) {
        out.p.push(...out.p.slice(i, i + 3), ...out.p.slice(i + 6, i + 9), ...out.p.slice(i + 3, i + 6));
        out.n.push(...out.n.slice(i, i + 3).map(x => -x), ...out.n.slice(i + 6, i + 9).map(x => -x), ...out.n.slice(i + 3, i + 6).map(x => -x));
    }
    return { positions: Float32Array.from(out.p), normals: Float32Array.from(out.n) };
}
const OCTA = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
const OCTA_FACES = [[0, 1, 2], [1, 3, 2], [3, 4, 2], [4, 0, 2], [1, 0, 5], [3, 1, 5], [4, 3, 5], [0, 4, 5]];
/**
 * The live particles of a set, read from a frame (`at`: the set's layout offset; count, then x y z s tag per slot, metres)
 * or from an unrecorded set's packed Float32Array (`stride` 5 from 0), as one mesh of small octahedra in millimetres.
 * `out` is reused when it has room.
 */
export function particlesMesh(data, at, count, radius, out) {
    const size = count * 24 * 3;
    if (!out || out.positions.length < size)
        out = { positions: new Float32Array(size), normals: new Float32Array(size) };
    const r = radius * 1000, P = out.positions, N = out.normals;
    let k = 0;
    for (let i = 0; i < count; i++) {
        const o = at + 5 * i, cx = data[o] * 1000, cy = data[o + 1] * 1000, cz = data[o + 2] * 1000;
        for (const f of OCTA_FACES) {
            const a = OCTA[f[0]], b = OCTA[f[1]], c = OCTA[f[2]], n = unit([a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]]);
            for (const v of [a, b, c]) {
                P[k] = cx + v[0] * r;
                P[k + 1] = cy + v[1] * r;
                P[k + 2] = cz + v[2] * r;
                N[k] = n[0];
                N[k + 1] = n[1];
                N[k + 2] = n[2];
                k += 3;
            }
        }
    }
    return { positions: out.positions.subarray(0, k), normals: out.normals.subarray(0, k), buffer: out };
}
/**
 * A cloth sheet of `n` [nx, ny] particles from the lattice its frame recorded (world/sim.js recordedSlots: `cols` and
 * `rows`, the sheet's indices along u and v; five numbers per recorded particle at `at`). Each particle between
 * recorded ones is the bilinear blend of the four around it (x, y, z and s); its tag is the nearest one's. → five
 * numbers per particle of the whole sheet, row by row, into `out` (reused when it is that size).
 */
export function latticeSheet(data, at, lattice, n, out = new Float64Array(5 * n[0] * n[1])) {
    const { cols, rows } = lattice, [nx, ny] = n, rx = cols.length;
    // For each index along an axis: the recorded line at or below it and the weight of the next one.
    const span = line => {
        const lo = new Int32Array(line.at(-1) + 1), w = new Float64Array(lo.length);
        for (let k = 0; k + 1 < line.length; k++)
            for (let i = line[k]; i < line[k + 1]; i++) {
                lo[i] = k;
                w[i] = (i - line[k]) / (line[k + 1] - line[k]);
            }
        lo[line.at(-1)] = Math.max(0, line.length - 2);
        w[line.at(-1)] = line.length > 1 ? 1 : 0;
        return { lo, w };
    };
    const U = span(cols), V = span(rows);
    const p = (a, b) => at + 5 * (b * rx + a);
    for (let j = 0; j < ny; j++) {
        const b = V.lo[j], wv = V.w[j], b1 = Math.min(b + 1, rows.length - 1);
        for (let i = 0; i < nx; i++) {
            const a = U.lo[i], wu = U.w[i], a1 = Math.min(a + 1, rx - 1), o = 5 * (j * nx + i);
            const p00 = p(a, b), p10 = p(a1, b), p01 = p(a, b1), p11 = p(a1, b1);
            for (let d = 0; d < 4; d++)
                out[o + d] = (1 - wv) * ((1 - wu) * data[p00 + d] + wu * data[p10 + d]) + wv * ((1 - wu) * data[p01 + d] + wu * data[p11 + d]);
            out[o + 4] = data[(wv < 0.5 ? (wu < 0.5 ? p00 : p10) : (wu < 0.5 ? p01 : p11)) + 4];
        }
    }
    return out;
}
/**
 * A cloth's particles as a two-sided surface in millimetres: a grid of nx by ny (read like particlesMesh), or, for a
 * cloth of any triangle mesh (sim.js `cloth.mesh`), the triangles `indices` names over the particles.
 */
export function clothMesh(data, at, nx, ny, indices = null, heat = null) {
    const P = [], N = [], C = heat ? [] : null, p = i => [data[at + 5 * i] * 1000, data[at + 5 * i + 1] * 1000, data[at + 5 * i + 2] * 1000];
    // `heat` ({ max }, Pa): each vertex takes the colour of its particle's contact pressure `s` (the fourth number).
    const col = i => pressureColor(data[at + 5 * i + 3], heat.max);
    const tri = (x, y, z, ix, iy, iz) => {
        const n = unit(cross([y[0] - x[0], y[1] - x[1], y[2] - x[2]], [z[0] - x[0], z[1] - x[1], z[2] - x[2]]));
        P.push(...x, ...y, ...z, ...x, ...z, ...y);
        N.push(...n, ...n, ...n, ...n.map(v => -v), ...n.map(v => -v), ...n.map(v => -v));
        if (C) {
            const a = col(ix), b = col(iy), c = col(iz);
            C.push(...a, ...b, ...c, ...a, ...c, ...b);
        }
    };
    if (indices)
        for (let t = 0; t + 2 < indices.length; t += 3)
            tri(p(indices[t]), p(indices[t + 1]), p(indices[t + 2]), indices[t], indices[t + 1], indices[t + 2]);
    else
        for (let j = 0; j + 1 < ny; j++)
            for (let i = 0; i + 1 < nx; i++) {
                const ia = j * nx + i, ib = ia + 1, ic = ia + nx + 1, id = ia + nx;
                tri(p(ia), p(ib), p(ic), ia, ib, ic);
                tri(p(ia), p(ic), p(id), ia, ic, id);
            }
    return { positions: Float32Array.from(P), normals: Float32Array.from(N), ...(C ? { colors: Float32Array.from(C) } : {}) };
}
/**
 * The colour map of a cloth's contact pressure: viridis (Smith and van der Walt, matplotlib 2015; perceptually uniform,
 * dark purple at no pressure to yellow at the scale), ten of its samples blended linearly. [r, g, b] each 0 to 1 (sRGB).
 */
const VIRIDIS = ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6dcd59', '#b4de2c', '#fde725'].map(x => [1, 3, 5].map(k => parseInt(x.slice(k, k + 2), 16) / 255));
export const PRESSURE_STOPS = VIRIDIS;
export function pressureColor(pa, max) {
    const x = Math.max(0, Math.min(1, max > 0 && pa > 0 ? pa / max : 0)), f = x * (VIRIDIS.length - 1), i = Math.min(VIRIDIS.length - 2, Math.floor(f)), k = f - i, a = VIRIDIS[i], b = VIRIDIS[i + 1];
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
/** The largest contact pressure (Pa) among a cloth's `count` particles (five numbers each from `at`; `s` is the fourth). */
export function clothPeakPressure(data, at, count) {
    let m = 0;
    for (let i = 0; i < count; i++) {
        const s = data[at + 5 * i + 3];
        if (s > m)
            m = s;
    }
    return m;
}
/** The scale a legend ends at: `pa` rounded up to 1, 2 or 5 times a power of ten (Pa), so it reads as a number and holds still. */
export function pressureScale(pa) {
    if (!(pa > 0))
        return 1;
    const e = Math.pow(10, Math.floor(Math.log10(pa))), m = pa / e;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * e;
}
/** The id a cloth sheet's or a rod set's mesh is picked by (`kind`: cloth or rod), and the drag target a press on it names (sim-session.js dragHandler). */
export const deformableMeshId = (kind, setId) => `${kind}:${setId}`;
export const deformableBody = id => {
    const m = typeof id === 'string' ? /^(cloth|rod):(.+)$/.exec(id) : null;
    return m ? { id, particles: m[2], type: m[1] } : null;
};
/**
 * The nodes of a rod spec that its ends hold still: a held end (`attach`) and a pin. A press never grabs one (the engine
 * refuses it too, and its solver would not move it): the nearest node that moves is held instead.
 */
export function heldNodes(rod) {
    return new Set([...(rod?.attach ?? []).map(a => a.node), ...(rod?.pins ?? []).map(p => p.node)]);
}
/**
 * The particle of a cloth or rod set nearest `point` (mm): `src` is { data, at, count } with 5 numbers a particle
 * (x, y, z metres first); `skip` is a set of indices that cannot be held. { index, at (metres) }, or null.
 */
export function nearestParticle(src, point, skip = null) {
    let best = null, bd = Infinity;
    for (let i = 0; i < src.count; i++) {
        if (skip?.has(i))
            continue;
        const k = src.at + 5 * i, d = Math.hypot(src.data[k] * 1000 - point[0], src.data[k + 1] * 1000 - point[1], src.data[k + 2] * 1000 - point[2]);
        if (d < bd) {
            bd = d;
            best = { index: i, at: [src.data[k], src.data[k + 1], src.data[k + 2]] };
        }
    }
    return best;
}
/**
 * The two callbacks a drag handler takes for cloth sheets and rod sets (sim-session.js dragHandler): `body` maps a picked
 * mesh id to the set a press names, `particleAt(setId, pointMm)` to the node of the newest frame that can be held and is
 * nearest the press. `specs` maps set ids to their specs; `sourceOf(setId)` is { data, at, count } of the newest frame, or null.
 * The editor and its test both use this one.
 */
export const deformableDrag = (specs, sourceOf) => ({
    body: deformableBody,
    particleAt: (id, point) => {
        const src = sourceOf(id), spec = specs.get(id);
        return src ? nearestParticle(src, point, spec?.kind === 'rod' ? heldNodes(spec.rod) : null) : null;
    }
});
/** The least radius a rod is drawn with (mm): a hair or a ribbon thinner than this would be too thin to press on. */
export const ROD_DRAW_MIN_MM = 0.5;
/** The radius a rod spec is drawn with (mm): its contact radius, at least ROD_DRAW_MIN_MM. */
export const rodDrawRadius = rod => Math.max(ROD_DRAW_MIN_MM, (rodLawOfSpec(rod).radius ?? 0) * 1000);
/**
 * A rod set's strands as tubes in millimetres: the nodes are read like particlesMesh (5 numbers a node from `at`),
 * strand after strand (`lengths`: the nodes of each), each segment a prism of `sides` sides and radius `r` mm.
 */
export function rodMesh(data, at, lengths, r, sides = 6) {
    const out = { p: [], n: [] }, node = i => [data[at + 5 * i] * 1000, data[at + 5 * i + 1] * 1000, data[at + 5 * i + 2] * 1000];
    let first = 0;
    for (const len of lengths) {
        for (let i = first; i + 1 < first + len; i++) {
            const a = node(i), b = node(i + 1), d = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
            if (!(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 0))
                continue;
            const s = Math.abs(d[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1], u = unit(cross(d, s)), v = cross(d, u);
            const ring = (o, t) => { const c = Math.cos(t), w = Math.sin(t); return [[o[0] + r * (c * u[0] + w * v[0]), o[1] + r * (c * u[1] + w * v[1]), o[2] + r * (c * u[2] + w * v[2])], [c * u[0] + w * v[0], c * u[1] + w * v[1], c * u[2] + w * v[2]]]; };
            for (let k = 0; k < sides; k++) {
                const [a0, n0] = ring(a, 2 * Math.PI * k / sides), [a1, n1] = ring(a, 2 * Math.PI * (k + 1) / sides), [b0] = ring(b, 2 * Math.PI * k / sides), [b1] = ring(b, 2 * Math.PI * (k + 1) / sides);
                tri(out, n0, a0, a1, b1, n0, n1, n1);
                tri(out, n0, a0, b1, b0, n0, n1, n0);
            }
        }
        first += len;
    }
    return { positions: Float32Array.from(out.p), normals: Float32Array.from(out.n) };
}
/**
 * A placed mesh (millimetres, as the world draws a unit) moved rigidly with a body: from the body's pose when the mesh was
 * placed (`from`: { p metres, q [x, y, z, w] }) to its pose now (`to`). How a simulation body that names a unit moves
 * that unit's model in the world view. `out` is reused when it has the same length.
 */
export function poseMesh(mesh, from, to, out = { positions: new Float32Array(mesh.positions.length), normals: new Float32Array(mesh.normals.length) }) {
    const inv = [-from.q[0], -from.q[1], -from.q[2], from.q[3]], a = mesh.positions, n = mesh.normals;
    for (let i = 0; i < a.length; i += 3) {
        const local = rot(inv, [a[i] / 1000 - from.p[0], a[i + 1] / 1000 - from.p[1], a[i + 2] / 1000 - from.p[2]]), w = rot(to.q, local), m = rot(to.q, rot(inv, [n[i], n[i + 1], n[i + 2]]));
        out.positions[i] = (w[0] + to.p[0]) * 1000;
        out.positions[i + 1] = (w[1] + to.p[1]) * 1000;
        out.positions[i + 2] = (w[2] + to.p[2]) * 1000;
        out.normals[i] = m[0];
        out.normals[i + 1] = m[1];
        out.normals[i + 2] = m[2];
    }
    return out;
}
/** A node on no joint is drawn in the robot's own frame, where the model is: its placement stands it. */
const ORIGIN = { p: [0, 0, 0], R: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
/**
 * A robot's look (docs/formats.md § simulation robots, how a robot is drawn): its model's nodes, each on the joint that
 * carries it. `model` is robotModel's, whose `nodes` binds each node of the definition's link tree (docs/devices.md §
 * links) to a joint (-1: the base) and whose `drawn` holds the joint angles the model is drawn at; `meshes` is the
 * model as parseGLB reads it (mm, the model's frame). Each node's triangles go into its joint's frame at the drawn
 * pose, F(drawn)⁻¹, once: a frame then stands them by F(q), the joint's frame at that frame's angles, as one rigid
 * matrix (placePiece's `model`), so a node moves by F(q)·F(drawn)⁻¹ and its triangles are never rebuilt or uploaded
 * again for a pose. → [{ joint: index | -1, li: the dynamics link that joint carries | -1, node, local: { positions,
 * normals } metres, color, material }], or null when the model has no link tree or none of its nodes is in the meshes
 * (the view then draws the collision hulls).
 */
export function robotLook(model, meshes, { forward }) {
    if (!model?.nodes?.size || !meshes?.length)
        return null;
    const fk = forward(model, model.drawn, { p: [0, 0, 0], R: [1, 0, 0, 0, 1, 0, 0, 0, 1] }), out = [];
    for (const m of meshes) {
        if (!model.nodes.has(m.name))
            continue;
        const j = model.nodes.get(m.name), f = j < 0 ? ORIGIN : fk.frames[j], R = f.R, P = m.positions, N = m.normals;
        const positions = new Float32Array(P.length), normals = new Float32Array(P.length);
        for (let i = 0; i < P.length; i += 3) {
            const d = [P[i] / 1000 - f.p[0], P[i + 1] / 1000 - f.p[1], P[i + 2] / 1000 - f.p[2]];
            for (let k = 0; k < 3; k++) {
                positions[i + k] = R[k] * d[0] + R[3 + k] * d[1] + R[6 + k] * d[2];
                normals[i + k] = R[k] * N[i] + R[3 + k] * N[i + 1] + R[6 + k] * N[i + 2];
            }
        }
        out.push({ joint: j, li: j < 0 ? -1 : model.links.findIndex(l => l.joint === j), node: m.name, local: { positions, normals }, color: m.color, material: m.material });
    }
    return out.length ? out : null;
}
/** A link's bar is a square box 16 mm across: its half-width in the model's metres (a marker, not a body's size). */
const BAR_R = 0.008;
function barHull(a, b) {
    const d = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]), s = Math.abs(d[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1], u = unit(cross(d, s)), v = cross(d, u);
    return [a, b].flatMap(o => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([su, sv]) => [o[0] + BAR_R * (su * u[0] + sv * v[0]), o[1] + BAR_R * (su * u[1] + sv * v[1]), o[2] + BAR_R * (su * u[2] + sv * v[2])]));
}
/**
 * The convex pieces a viewer draws for a link: the collision pieces its definition declares (`hulls_mm`), else a bar
 * from its joint's frame to its child joints' (a leaf link's to the chain's tip, or to its centre of mass), so no link
 * is left out of a drawing. The bar marks where the link is, not its body. → hulls, each points [x, y, z] in metres, in
 * the link's frame.
 */
export function linkPieces(model, link) {
    if (link.hulls.length)
        return link.hulls;
    const away = p => Math.abs(p[0]) + Math.abs(p[1]) + Math.abs(p[2]) > 0.001;
    const ends = model.joints.filter(j => j.parent === link.joint).map(j => j.origin);
    if (!ends.length) {
        const end = [link.joint === model.chain - 1 ? model.tip : null, link.com].find(p => p && away(p));
        if (end)
            ends.push(end);
    }
    return ends.filter(away).map(end => barHull([0, 0, 0], end));
}
/** What a robot is drawn from: its look's pieces, else each link's pieces (linkPieces). → [{ key, joint, li, local?, hull?, color?, material? }] */
function robotPieces(r) {
    if (r.look)
        return r.look.map((p, k) => ({ key: `${p.li < 0 ? 'base' : p.li}:${k}`, ...p }));
    return r.model.links.flatMap((l, li) => linkPieces(r.model, l).map((hull, hi) => ({ key: `${li}:${hi}`, joint: l.joint, li, hull })));
}
/**
 * A robot piece at a frame's forward kinematics (fk). Its triangles are never rebuilt for a pose: the piece carries its
 * `local` triangles (metres, the joint's frame; the same object every frame) and `model`, the rigid 4x4 (column-major,
 * millimetres) that stands it at the pose, which a view applies on the GPU (scene.js posed meshes). `positions` and
 * `normals` (millimetres, world) are computed on first read, for a reader that wants the triangles themselves.
 */
function placePiece(p, fk, place, key, cache, quatOf, extra) {
    let c = cache.get(key);
    if (!c) {
        c = { local: p.local ?? shapeMesh({ type: 'hull', points: p.hull }) };
        cache.set(key, c);
    }
    const f = p.joint < 0 ? place : fk.frames[p.joint], q = quatOf(f.R), pos = [f.p[0], f.p[1], f.p[2]];
    const out = { ...extra, local: c.local, model: poseMatrix(pos, q) };
    let placed = null;
    const get = () => placed ??= placeMesh(c.local, pos, q);
    Object.defineProperties(out, { positions: { get: () => get().positions, enumerable: true }, normals: { get: () => get().normals, enumerable: true } });
    return out;
}
/** The rigid 4x4 (column-major) that takes a body's local metres to world millimetres at position `p` (m) and quaternion `q`: the rotation, then `p` in millimetres. */
export function poseMatrix(p, q) {
    const x = rot(q, [1, 0, 0]), y = rot(q, [0, 1, 0]), z = rot(q, [0, 0, 1]);
    return new Float32Array([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, p[0] * 1000, p[1] * 1000, p[2] * 1000, 1]);
}
/**
 * A simulation's robots as a viewer draws them from a frame (world/sim-robots.js): each robot's look (robotLook: its
 * model's nodes) at the frame's joint angles, or, for a robot whose definition has no look, each link's convex
 * collision pieces. `robots`: [{ id, model, place, order, look? }] (order: the layout's joints as the model's indices);
 * `L`: the layout; `cache`: a Map kept between frames (the local triangles and the placed buffers).
 * → [{ id, positions, normals, color?, material? }] in millimetres, ids `robot:<robot>:<link>:<piece>` (`base` for a
 * piece fixed to the base, which no joint moves). A piece without its own colour or material takes `color`/`material`
 * (given here, not spread over the result afterwards: a spread would read the triangles). Each also carries `local`
 * and `model` (placePiece).
 */
export function robotMeshes(robots, L, frame, cache, { forward, quatOf, color, material }) {
    const out = [];
    for (const r of robots) {
        const fk = robotPose(r, L, frame, forward);
        if (!fk)
            continue;
        for (const p of robotPieces(r)) {
            const key = `${r.id}:${p.key}`, c = p.color ?? color, mt = p.material ?? material;
            out.push(placePiece(p, fk, r.place, key, cache, quatOf, { id: `robot:${key}`, ...(c ? { color: c } : {}), ...(mt ? { material: mt } : {}) }));
        }
    }
    return out;
}
/** A robot's forward kinematics at a frame (its joints read from the layout), or null when the layout lacks it. */
function robotPose(r, L, frame, forward) {
    const lr = L.robots?.find(x => x.id === r.id);
    if (!lr)
        return null;
    const q = new Float64Array(r.model.joints.length);
    r.order.forEach((i, k) => { q[i] = frame[lr.at + 3 * k]; });
    return forward(r.model, q, r.place);
}
/**
 * The robot link a picked mesh id (`robot:<robot>:<link>:<piece>`, robotMeshes) is a piece of, for force dragging it:
 * { robot, link: the joint its link turns with, local(point): a world point (m) in that joint's frame at this frame },
 * or null when the id is not a robot's.
 */
export function robotLinkAt(robots, L, frame, id, { forward }) {
    const m = /^robot:([^:]+):(\d+):\d+$/.exec(id ?? '');
    const r = m && robots.find(x => x.id === m[1]), link = r?.model.links[Number(m[2])];
    if (!link)
        return null;
    const fk = robotPose(r, L, frame, forward), f = fk?.frames[link.joint];
    if (!f)
        return null;
    const R = f.R;
    return { robot: r.id, link: r.model.joints[link.joint].name, local: point => { const d = [point[0] - f.p[0], point[1] - f.p[1], point[2] - f.p[2]]; return [0, 1, 2].map(i => R[i] * d[0] + R[3 + i] * d[1] + R[6 + i] * d[2]); } };
}
/**
 * The ghost of a policy's prediction (sim-policies.js: `predict`): each robot at its predicted joints (model order) and
 * each body at its predicted pose, as meshes in millimetres (a view draws them translucent: scene.js setGhost).
 * `robots`: [{ id, model, place, look? }]; `shapes(id)`: a body's local mesh (shapeMesh) or null; `cache`: Map of placed meshes.
 */
export function ghostMeshes(predict, robots, shapes, cache, { forward, quatOf }) {
    const out = [];
    for (const [id, q] of Object.entries(predict?.robots ?? {})) {
        const r = robots.find(x => x.id === id);
        if (!r)
            continue;
        const fk = forward(r.model, q, r.place);
        for (const p of robotPieces(r)) {
            out.push(placePiece(p, fk, r.place, `ghost:${id}:${p.key}`, cache, quatOf, {}));
        }
    }
    for (const [id, pose] of Object.entries(predict?.bodies ?? {})) {
        const local = shapes(id);
        if (!local)
            continue;
        const key = `ghost:body:${id}`, c = cache.get(key) ?? { placed: null };
        c.placed = placeMesh(local, pose.p, pose.q, c.placed ?? undefined);
        cache.set(key, c);
        out.push({ positions: c.placed.positions, normals: c.placed.normals });
    }
    return out;
}
/**
 * The heat map of every tactile skin of the robots at a frame, as overlay meshes in millimetres: one quad per taxel on
 * its skin's face (lifted 0.2 mm off it), coloured by its pressure (tactile.js heatColor). `robots`: [{ id, model,
 * place, order, skins: [{ channel, joint (index), grid (tactile.js taxelGrid) }] }]; `readings`: Map `<robot>.<channel>`
 * -> the pressures (kPa, row by row). A skin with no reading is drawn at rest (every taxel at 0).
 */
export function skinMarks(robots, L, frame, readings, { forward }) {
    const out = [];
    for (const r of robots) {
        if (!r.skins?.length)
            continue;
        const fk = robotPose(r, L, frame, forward);
        if (!fk)
            continue;
        for (const s of r.skins) {
            const f = fk.frames[s.joint], R = f.R, g = s.grid, w = v => [0, 1, 2].map(i => R[3 * i] * v[0] + R[3 * i + 1] * v[1] + R[3 * i + 2] * v[2]);
            const n = w(g.normal), u = w(g.along), v = w(g.across), kpa = readings.get(`${r.id}.${s.channel}`) ?? new Float64Array(g.centres.length), scale = heatScale(g, kpa), h = g.pitch / 2 * 0.92;
            g.centres.forEach((c, k) => {
                const o = w(c).map((x, i) => (f.p[i] + x + n[i] * 0.0002) * 1000), corner = (a, b) => [0, 1, 2].map(i => o[i] + (u[i] * a + v[i] * b) * h * 1000);
                const q = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
                out.push({ id: `taxel:${r.id}.${s.channel}.${k}`, positions: Float32Array.from([q[0], q[1], q[2], q[0], q[2], q[3]].flat()), normals: Float32Array.from(Array(6).fill(n).flat()), color: heatColor(kpa[k] ?? 0, scale), material: { name: 'default' } });
            });
        }
    }
    return out;
}
/**
 * An aircraft's look (world/sim-flight.js): its definition's model meshes, millimetres in the aircraft's own frame (X
 * forward, Y left, Z up, origin at its centre of mass: the frame its airframe's gear points name, turned from FRD), as
 * pieces in metres that `aircraftMeshes` places at a frame's pose. → [{ local, color?, material? }].
 */
export function aircraftLook(meshes) {
    return meshes.filter(m => m.positions?.length && !m.lines).map(m => ({ local: { positions: Float32Array.from(m.positions, v => v / 1000), normals: Float32Array.from(m.normals ?? new Float32Array(m.positions.length)) }, ...(m.color ? { color: m.color } : {}), ...(m.material ? { material: m.material } : {}) }));
}
/** How long an aircraft's trail is, in the scene's seconds, and how far it moves before the trail takes another point (m). */
export const TRAIL_S = 30, TRAIL_STEP_M = 0.5;
/**
 * The aircraft of frame `frame` (layout `L`: simLayout's `aircraft`, `[{ id, at }]` into AIRCRAFT_FIELDS): each one's
 * look placed at the frame's position (x, y, z, metres ENU) and quaternion (qx … qw, its body FLU in ENU), and its trail:
 * where it was over the last TRAIL_S seconds, a line. `looks`: id → its look, or null when its model did not read (then
 * only its trail is drawn: nothing stands in for the aircraft). `cache` keeps the placed meshes and the trails between
 * frames; a frame earlier than the last (a replay sought back) starts each trail again. `recorded` (a run's frames, in
 * time order) gives the trail from the run itself: its frames of the last TRAIL_S seconds up to this one, whatever was
 * drawn before. → meshes for the SceneView.
 */
export function aircraftMeshes(looks, L, frame, cache, { color = [.82, .84, .86], trailColor = [1, .62, .2], recorded = null } = {}) {
    const out = [], t = frame[0];
    for (const a of L.aircraft ?? []) {
        const o = a.at, p = [frame[o], frame[o + 1], frame[o + 2]], q = [frame[o + 6], frame[o + 7], frame[o + 8], frame[o + 9]];
        if (!p.every(Number.isFinite) || !q.every(Number.isFinite))
            continue;
        (looks.get(a.id) ?? []).forEach((piece, i) => {
            const key = `aircraft:${a.id}:${i}`, placed = placeMesh(piece.local, p, q, cache.get(key));
            cache.set(key, placed);
            out.push({ id: `aircraft:${a.id}`, positions: placed.positions, normals: placed.normals, color: piece.color ?? color, material: piece.material ?? { name: 'plastic-light' } });
        });
        const k = `trail:${a.id}`, tr = cache.get(k) ?? { t: [], p: [] };
        if (recorded) {
            tr.t.length = 0;
            tr.p.length = 0;
            for (const r of recorded)
                if (r[0] >= t - TRAIL_S && r[0] < t && (!tr.p.length || Math.hypot(r[o] - tr.p.at(-1)[0], r[o + 1] - tr.p.at(-1)[1], r[o + 2] - tr.p.at(-1)[2]) >= TRAIL_STEP_M)) {
                    tr.t.push(r[0]);
                    tr.p.push([r[o], r[o + 1], r[o + 2]]);
                }
        }
        else if (tr.t.length && t < tr.t.at(-1)) {
            tr.t.length = 0;
            tr.p.length = 0;
        }
        const last = tr.p.at(-1);
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) >= TRAIL_STEP_M) {
            tr.t.push(t);
            tr.p.push(p);
        }
        while (tr.t.length && tr.t[0] < t - TRAIL_S) {
            tr.t.shift();
            tr.p.shift();
        }
        cache.set(k, tr);
        const pts = [...tr.p, p];
        if (pts.length < 2)
            continue;
        const positions = new Float32Array((pts.length - 1) * 6);
        for (let i = 1; i < pts.length; i++)
            positions.set([...pts[i - 1], ...pts[i]].map(v => v * 1000), (i - 1) * 6);
        out.push({ id: k, positions, normals: new Float32Array(positions.length), color: trailColor, material: { name: 'default' }, lines: true });
    }
    return out;
}

// ── a skinned robot of bodies: a person ────────────────────────────────────────────────────────────────────────────
/** The items of a person's model a look wears: its skin, eyes and brows, its hair, its outfit's pieces, its footwear. */
export function wornItems(person, look) {
    const want = new Set(['skin', 'eyes', 'brows', ...(look.hair_style && look.hair_style !== 'none' ? [`hair:${look.hair_style}`] : []), `footwear:${look.footwear}`]);
    return person.items.filter(it => want.has(it.name) || it.name.startsWith(`outfit:${look.outfit}:`));
}
/** The colour of an item's vertices (sRGB) a look gives: the skin's tone, the hair's colour, a garment's tint. */
function itemColour(it, look, mean) {
    if (it.name === 'skin')
        return look.skin ? { scale: look.skin.map((x, j) => x / (mean?.[j] ?? 0.75)) } : null;
    if (it.name === 'brows' || it.name.startsWith('hair:'))
        return Array.isArray(look.hair) && look.hair.length >= 3 ? { scale: look.hair } : { scale: [0.18, 0.13, 0.09] };
    const dye = it.name.startsWith('footwear:') ? look.shoes : it.name.endsWith(':top') ? look.top : it.name.endsWith(':bottom') ? look.bottom : null;
    return dye ? { dye } : null;
}
/**
 * A vertex's colour as its look has it. A dyed garment is the look's colour over the whole of it: its texture (a print,
 * a plaid, a hem of another colour, wrinkles painted in) is not drawn, and its folds are the light on its mesh. Dyed by
 * the ratio of the colour to the texture's mean, a dark garment's light texels were drawn white; with even an eighth
 * of the texture's lightness kept, a plaid shirt's stripes marbled every worker's back under Factory C's high bays
 * (2026-11-21: gone with the colour flat, the same with every shadow off). A colour over 1 is scaled down whole, never
 * clipped channel by channel.
 */
function wornColour(c, tint, out, o) {
    let r = c[0], g = c[1], b = c[2];
    if (tint?.dye)
        [r, g, b] = tint.dye;
    else if (tint)
        [r, g, b] = [r * tint.scale[0], g * tint.scale[1], b * tint.scale[2]];
    const top = Math.max(1, r, g, b);
    out[o] = r / top;
    out[o + 1] = g / top;
    out[o + 2] = b / top;
}
/**
 * How a placed person is drawn (docs/formats.md § a person in the scene): its model's body as its look's shape has it
 * (sim-bodies.js lookShape: the corners of its MakeHuman macros, rebuilt from the model's components, scaled to its
 * height), wearing its look's hair, outfit and footwear, each fitted to that body as MakeHuman fits a proxy (its refs'
 * weighted sum and its offset, the offset as much larger as the proxy's own reference lengths are); the skin a worn
 * item covers is not drawn. Coloured by its look, placed where the robot stands. Each vertex follows the bodies its
 * refs' segments are on; a loose garment's (`person.cloths`) follows its cloth where the cloth hangs.
 * `person`: placeBodyRobots's { id, definition, look, at, yaw, carried, cloths? }; `meshes`: its model read with every
 * scene (parseGLB: each mesh carries `person`); `bodies`: the scene's bodies (their starting `at` and `rot`). → {
 * meshes: [{ name, rest (mm), restNormals, index (body slot per influence), weight, colors, material, follow? }], slots:
 * [body id], start: [{ p, q }] }, or null when the model is no person's.
 */
export function skinnedLook(person, meshes, bodies) {
    const P = meshes.find(m => m.person)?.person, look = person.look ?? {}, dyn = floatingDynamics(person.definition), B = P?.bodies?.[look.body];
    if (!P && !dyn?.look)
        return nodesLook(person, meshes, bodies);
    if (!P || !B || !dyn?.look)
        return null;
    const anatomySpec = resolveAnatomySpecFromLook(look);
    const shapeLook = (look.anatomy && !Number.isFinite(look.height_m))
        ? { ...look, height_m: anatomySpec.skeletal.statureM }
        : look;
    const shape = lookShape(dyn.look, shapeLook);
    // The body: its average, moved along each component by the corners it is made of, scaled to its height (mm).
    const k = B.k, c = new Float64Array(k), races = dyn.look.shape?.races ?? [];
    for (const [i, x] of shape.corners)
        for (let j = 0; j < k; j++)
            c[j] += x * B.corners[i * k + j];
    // Its blend of ethnicities: each one's move at each age knot it is near, by its weight.
    if (B.races)
        for (const [a, x] of shape.races)
            races.forEach((r, ri) => { const m = x * (shape.ethnicity[r] - 1 / races.length), o = (a * races.length + ri) * k; for (let j = 0; j < k; j++)
                c[j] += m * B.races[o + j]; });
    const U = P.used.length, base = new Float32Array(U * 3);
    for (let x = 0; x < 3 * U; x++) {
        let v = B.base[x];
        for (let j = 0; j < k; j++)
            v += c[j] * B.components[j][x];
        base[x] = v * shape.s;
    }
    // Pediatric anatomical deformation for children/toddlers (age_years < 18): authentic head-to-body ratio
    // (~1:4.8 for a 3-year-old vs 1:7.5 for an adult), neutral child torso (no adult bust/hourglass flare),
    // rounder cheeks, and child limb proportions — applied to `base` before clothing/hair/eyes bind.
    if ((shape.pediatric ?? 0) > 0) {
        const ped = shape.pediatric;
        let minZ = Infinity, maxZ = -Infinity;
        for (let i = 0; i < U; i++) {
            const z = base[3 * i + 2];
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
        }
        const H = Math.max(1, maxZ - minZ);
        const neckZ = minZ + H * 0.815;
        const chestZ = minZ + H * 0.715;
        const hipZ = minZ + H * 0.505;
        // Estimate neck center (x, y) from vertices near neckZ
        let nx = 0, ny = 0, nc = 0;
        for (let i = 0; i < U; i++) {
            const z = base[3 * i + 2];
            if (Math.abs(z - neckZ) < H * 0.025) {
                nx += base[3 * i];
                ny += base[3 * i + 1];
                nc++;
            }
        }
        if (nc > 0) { nx /= nc; ny /= nc; }
        const headScale = 1 + 0.30 * ped;
        const smooth = t => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };
        for (let i = 0; i < U; i++) {
            let x = base[3 * i], y = base[3 * i + 1], z = base[3 * i + 2];
            // 1. Larger pediatric head & cranium above neck pivot + slightly fuller toddler cheeks
            const hBlend = smooth((z - (neckZ - H * 0.02)) / (H * 0.06));
            if (hBlend > 0) {
                const s = 1 + (headScale - 1) * hBlend;
                x = nx + (x - nx) * s;
                y = ny + (y - ny) * (s * (1 + 0.04 * ped * hBlend));
                z = neckZ + (z - neckZ) * s;
            }
            // 2. Neutral flat child chest & softer waist/hip silhouette (removes adult bust/hourglass curves)
            const chestBand = Math.exp(-Math.pow((z - chestZ) / (H * 0.075), 2));
            if (chestBand > 0.01 && x > nx + H * 0.03) {
                x -= (x - (nx + H * 0.03)) * 0.42 * ped * chestBand;
            }
            const hipBand = Math.exp(-Math.pow((z - hipZ) / (H * 0.085), 2));
            if (hipBand > 0.01) {
                y = ny + (y - ny) * (1 - 0.14 * ped * hipBand);
            }
            // 3. Soft toddler tummy & shorter legs relative to torso while preserving ground contact at minZ
            const waistZ = minZ + H * 0.59;
            const waistBand = Math.exp(-Math.pow((z - waistZ) / (H * 0.07), 2));
            if (waistBand > 0.01 && x > nx) {
                x += H * 0.014 * ped * waistBand;
                y = ny + (y - ny) * (1 + 0.06 * ped * waistBand);
            }
            base[3 * i] = x;
            base[3 * i + 1] = y;
            base[3 * i + 2] = z;
        }
        // Renormalize total height back to requested stature_m while keeping feet grounded at minZ
        let newMaxZ = -Infinity;
        for (let i = 0; i < U; i++) if (base[3 * i + 2] > newMaxZ) newMaxZ = base[3 * i + 2];
        const renorm = H / Math.max(1, newMaxZ - minZ);
        for (let i = 0; i < U; i++) {
            base[3 * i] = nx + (base[3 * i] - nx) * renorm;
            base[3 * i + 1] = ny + (base[3 * i + 1] - ny) * renorm;
            base[3 * i + 2] = minZ + (base[3 * i + 2] - minZ) * renorm;
        }
    }
    const at3 = (i, o = 0) => base[3 * i + o];
    const slots = [], slotOf = new Map(), byId = new Map(bodies.map(b => [b.id, b]));
    const slot = node => { const id = bodyId(person.id, person.carried.get(node) ?? node); if (!slotOf.has(id)) {
        slotOf.set(id, slots.length);
        slots.push(id);
    } return slotOf.get(id); };
    const segSlot = P.segments.map(slot);
    const cs = Math.cos(person.yaw), sn = Math.sin(person.yaw), at = person.at;
    // A worn item hides the skin under it (its `hides`: ranges of base vertices).
    const items = wornItems(P, look), hidden = new Set();
    for (const it of items)
        for (const [a, b] of it.hides ?? [])
            for (let v = a; v <= b; v++)
                hidden.add(v);
    const cloths = new Map((person.cloths ?? []).map(cl => [cl.garment, cl])), strands = new Map((person.strands ?? []).map(st => [st.garment, st]));
    const faceMoves = P.faces?.length ? P.faces.map((f, fi) => { const mv = new Map(); for (let i = 0; i < f.vertices.length; i++)
        mv.set(f.vertices[i], [f.moves[3 * i], f.moves[3 * i + 1], f.moves[3 * i + 2]]); return [fi, mv]; }) : null;
    const out = [];
    let skinRelief = null;
    for (const it of items) {
        const n = it.refs.length / 3, pos = new Float32Array(n * 3);
        // The proxy's own scale: its reference lengths on this body over theirs on the average masculine body.
        let ratio = shape.s;
        if (it.scale) {
            ratio = 0;
            for (const [u1, u2, d] of it.scale)
                ratio += Math.hypot(at3(u1) - at3(u2), at3(u1, 1) - at3(u2, 1), at3(u1, 2) - at3(u2, 2)) / d / it.scale.length;
        }
        const segs = new Float32Array(n * 8);
        for (let v = 0; v < n; v++) {
            const by = new Map();
            for (let j = 0; j < 3; j++) {
                const u = it.refs[3 * v + j], w = it.refWeights[3 * v + j];
                if (!w)
                    continue;
                for (let q = 0; q < 3; q++)
                    pos[3 * v + q] += w * at3(u, q);
                for (let s = 0; s < 4; s++) {
                    const ww = P.weights[4 * u + s];
                    if (ww)
                        by.set(P.joints[4 * u + s], (by.get(P.joints[4 * u + s]) ?? 0) + ww * w);
                }
            }
            for (let q = 0; q < 3; q++)
                pos[3 * v + q] += it.offsets[3 * v + q] * ratio;
            const kept = [...by].sort((a, b) => b[1] - a[1]).slice(0, 4), total = kept.reduce((t, [, w]) => t + w, 0) || 1;
            kept.forEach(([s, w], q) => { segs[8 * v + q] = segSlot[s]; segs[8 * v + 4 + q] = w / total; });
        }
        // Its triangles, but the skin's that a worn item hides; its normals from them.
        const tris = [];
        for (let t = 0; t < it.indices.length; t += 3) {
            const a = it.indices[t], b = it.indices[t + 1], d = it.indices[t + 2];
            if (it.name === 'skin' && (hidden.has(P.used[it.refs[3 * a]]) || hidden.has(P.used[it.refs[3 * b]]) || hidden.has(P.used[it.refs[3 * d]])))
                continue;
            tris.push(a, b, d);
        }
        const N = new Float32Array(n * 3);
        for (let t = 0; t < tris.length; t += 3) {
            const [a, b, d] = [tris[t], tris[t + 1], tris[t + 2]];
            const e1 = [pos[3 * b] - pos[3 * a], pos[3 * b + 1] - pos[3 * a + 1], pos[3 * b + 2] - pos[3 * a + 2]], e2 = [pos[3 * d] - pos[3 * a], pos[3 * d + 1] - pos[3 * a + 1], pos[3 * d + 2] - pos[3 * a + 2]], nn = cross(e1, e2);
            for (const i of [a, b, d])
                for (let q = 0; q < 3; q++)
                    N[3 * i + q] += nn[q];
        }
        const m = tris.length, rest = new Float32Array(m * 3), restNormals = new Float32Array(m * 3), index = new Uint8Array(m * 4), weight = new Float32Array(m * 4), colors = new Float32Array(m * 3);
        const uvs = it.uvs ? new Float32Array(m * 2) : null;
        const tint = itemColour(it, look, P.bake_mean ?? dyn.look.bake_mean);
        // Deterministic per-person hair micro-variation (seed from person.id): subtle per-clump melanin shift,
        // natural salt-and-pepper flecking for silver/mature hair, and gentle 2 mm spatial organic breakup so
        // no two people in a scene ever share an identical smooth plastic helmet.
        const isHair = it.name.startsWith('hair:');
        let pSeed = 2166136261 >>> 0;
        if (isHair) {
            for (const ch of String(person.id ?? 'p')) pSeed = Math.imul(pSeed ^ ch.charCodeAt(0), 16777619) >>> 0;
        }
        const phaseA = (pSeed & 1023) / 1023 * 6.28318;
        const phaseB = ((pSeed >>> 10) & 1023) / 1023 * 6.28318;
        const isSaltPepper = isHair && look.hair && Math.abs(look.hair[0] - look.hair[2]) < 0.08 && look.hair[0] > 0.35 && look.hair[0] < 0.65;
        tris.forEach((v, kk) => {
            let x = pos[3 * v] / 1000, y = pos[3 * v + 1] / 1000, z = pos[3 * v + 2] / 1000;
            if (isHair) {
                const wave = Math.sin(x * 38 + y * 29 + phaseA) * Math.cos(z * 34 - y * 24 + phaseB);
                const lift = 0.0022 * wave;
                x += lift * 0.6;
                y += lift * Math.cos(phaseA + z * 18);
                z += lift * 0.4;
            }
            rest.set([(at[0] + cs * x - sn * y) * 1000, (at[1] + sn * x + cs * y) * 1000, (at[2] + z) * 1000], 3 * kk);
            const nl = Math.hypot(N[3 * v], N[3 * v + 1], N[3 * v + 2]) || 1, a = N[3 * v] / nl, b = N[3 * v + 1] / nl;
            restNormals.set([cs * a - sn * b, sn * a + cs * b, N[3 * v + 2] / nl], 3 * kk);
            for (let q = 0; q < 4; q++) {
                index[4 * kk + q] = segs[8 * v + q];
                weight[4 * kk + q] = segs[8 * v + 4 + q];
            }
            let c0 = it.colors[3 * v], c1 = it.colors[3 * v + 1], c2 = it.colors[3 * v + 2];
            if (isHair) {
                const strand = Math.sin(pos[3 * v] * 0.11 + pos[3 * v + 1] * 0.17 + phaseA) * 0.08
                    + Math.cos(pos[3 * v + 2] * 0.09 - pos[3 * v + 1] * 0.13 + phaseB) * 0.06;
                const sp = isSaltPepper ? (Math.sin(pos[3 * v] * 0.23 + pos[3 * v + 1] * 0.31 + phaseB) > 0.35 ? 0.32 : -0.22) : 0;
                const mul = Math.max(0.55, 1 + strand + sp);
                c0 *= mul + strand * 0.18;
                c1 *= mul;
                c2 *= mul - strand * 0.15;
            }
            wornColour([c0, c1, c2], tint, colors, 3 * kk);
            if (uvs) {
                uvs[2 * kk] = it.uvs[2 * v];
                uvs[2 * kk + 1] = it.uvs[2 * v + 1];
            }
        });
        // Clean arch-aligned UVs [0..1, 0..1] for MakeHuman eyebrows & drop buried internal backing triangles
        // so feathered eyebrow hair-stroke alpha maps render with soft natural hairs and zero rectangular edges.
        if (it.name === 'brows' && uvs) {
            // Find front-most brow ridge X per side (left y > 0, right y < 0) to detect visible brow strip vs internal backing
            let maxXL = -Infinity, maxXR = -Infinity;
            const localX = new Float32Array(m), localY = new Float32Array(m), localZ = new Float32Array(m);
            for (let kk = 0; kk < m; kk++) {
                const wx = rest[3 * kk] - at[0] * 1000, wy = rest[3 * kk + 1] - at[1] * 1000;
                const lx = cs * wx + sn * wy, ly = -sn * wx + cs * wy, lz = rest[3 * kk + 2] - at[2] * 1000;
                localX[kk] = lx; localY[kk] = ly; localZ[kk] = lz;
                if (ly >= 0 && lx > maxXL) maxXL = lx;
                if (ly < 0 && lx > maxXR) maxXR = lx;
            }
            // Compute per-side (ayMin..ayMax) and (zMin..zMax) over visible front brow vertices (within 18 mm of brow front)
            let ayMin = Infinity, ayMax = -Infinity, zMin = Infinity, zMax = -Infinity;
            for (let kk = 0; kk < m; kk++) {
                const mx = localY[kk] >= 0 ? maxXL : maxXR;
                if (localX[kk] < mx - 18) continue;
                const ay = Math.abs(localY[kk]);
                if (ay < ayMin) ayMin = ay;
                if (ay > ayMax) ayMax = ay;
                if (localZ[kk] < zMin) zMin = localZ[kk];
                if (localZ[kk] > zMax) zMax = localZ[kk];
            }
            const aySpan = Math.max(1, ayMax - ayMin);
            const zSpan = Math.max(1, zMax - zMin);
            for (let t = 0; t + 2 < m; t += 3) {
                const mx = (localY[t] + localY[t + 1] + localY[t + 2]) >= 0 ? maxXL : maxXR;
                const avgX = (localX[t] + localX[t + 1] + localX[t + 2]) / 3;
                const hiddenBack = avgX < mx - 18;
                for (let q = 0; q < 3; q++) {
                    const kk = t + q;
                    if (hiddenBack) {
                        uvs[2 * kk] = 0.0;
                        uvs[2 * kk + 1] = 0.0;
                    } else {
                        const bu = Math.max(0, Math.min(1, (Math.abs(localY[kk]) - ayMin) / aySpan));
                        const bv = Math.max(0, Math.min(1, (localZ[kk] - zMin) / zSpan));
                        uvs[2 * kk] = bu;
                        uvs[2 * kk + 1] = bv;
                    }
                }
            }
        }
        // Fix cylindrical UV wraparound seam per triangle so RepeatWrapping continues smoothly with zero seam stripe.
        if (uvs && it.wrap_u && it.name !== 'brows') {
            for (let t = 0; t < m; t += 3) {
                const u0 = uvs[2 * t], u1 = uvs[2 * (t + 1)], u2 = uvs[2 * (t + 2)];
                if (Math.max(u0, u1, u2) - Math.min(u0, u1, u2) > 0.5) {
                    if (u0 < 0.5) uvs[2 * t] += 1;
                    if (u1 < 0.5) uvs[2 * (t + 1)] += 1;
                    if (u2 < 0.5) uvs[2 * (t + 2)] += 1;
                }
            }
        }
        // Diffused multi-bone skinning weights + 6-layer musculoskeletal/adipose anatomical sculpting on skin mesh
        let meshPbr = null;
        let meshRelief = null;
        if (it.name === 'skin') {
            const diff = diffuseSkinningWeights(rest, index, weight, slots, { iterations: 12, lambda: 0.48 });
            meshRelief = applyAnatomicalRelief(rest, restNormals, colors, { ...look, pediatric: shape.pediatric ?? 0 }, {
                at,
                yaw: person.yaw,
                slots,
                index,
                weight,
                weld: diff.weld,
                anatomySpec,
            });
            skinRelief = meshRelief;
            const skinSet = P.pbr?.sets?.skin;
            if (skinSet && P.pbr?.images) {
                meshPbr = {
                    set: skinSet,
                    normal: P.pbr.images[skinSet.normal] ?? null,
                    roughness: P.pbr.images[skinSet.roughness] ?? null,
                };
            }
        } else if (it.name.startsWith('hair:')) {
            const hairSet = P.pbr?.sets?.hair;
            if (hairSet && P.pbr?.images) {
                meshPbr = {
                    set: hairSet,
                    normal: P.pbr.images[hairSet.normal] ?? null,
                    roughness: P.pbr.images[hairSet.roughness] ?? null,
                };
            }
        } else if (it.name.startsWith('outfit:')) {
            diffuseSkinningWeights(rest, index, weight, slots, { iterations: 10, lambda: 0.45 });
        }
        const anatomyMeta = {
            muscle: look.muscle ?? 0.55,
            weight: look.weight ?? 0.45,
            body: look.body ?? 'masculine',
            pediatric: shape.pediatric ?? 0,
            preset: anatomySpec.preset,
        };
        const part = {
            name: it.name,
            rest,
            restNormals,
            index,
            weight,
            colors,
            ...(uvs ? { uvs } : {}),
            ...(meshPbr ? { pbr: meshPbr } : {}),
            ...(it.name === 'skin' ? {
                anatomy: anatomyMeta,
                anatomySpec,
                ...(meshRelief?.tissueMap ? {
                    tissueMap: meshRelief.tissueMap,
                    weld: meshRelief.weld,
                    opticalChannels: meshRelief.opticalChannels,
                    opticalChannelsWelded: meshRelief.opticalChannelsWelded,
                    tissueState: meshRelief.tissueState,
                    tissueStateWelded: meshRelief.tissueStateWelded,
                    nailMaskWelded: meshRelief.nailMaskWelded,
                } : {}),
            } : {}),
            material: { name: it.material, metallic: 0, roughness: it.roughness },
            positions: new Float32Array(m * 3),
            normals: new Float32Array(m * 3),
        };
        // Its face's moves (the skin, the brows, the eyes): each unit's move of each corner it moves, as its refs' blend,
        // scaled to the body and turned by the yaw (mm).
        if (faceMoves && ['skin', 'brows', 'eyes'].includes(it.name)) {
            const units = [];
            for (const [fi, mv] of faceMoves) {
                const idx = [], d = [];
                tris.forEach((v, kk) => {
                    let x = 0, y = 0, z = 0;
                    for (let j = 0; j < 3; j++) {
                        const w = it.refWeights[3 * v + j], q = mv.get(it.refs[3 * v + j]);
                        if (w && q) {
                            x += w * q[0];
                            y += w * q[1];
                            z += w * q[2];
                        }
                    }
                    if (x || y || z) {
                        idx.push(kk);
                        d.push((cs * x - sn * y) * shape.s, (sn * x + cs * y) * shape.s, z * shape.s);
                    }
                });
                if (idx.length)
                    units.push({ name: P.faces[fi].name, idx: Int32Array.from(idx), d: Float32Array.from(d) });
            }
            if (units.length)
                part.face = units;
        }
        const cl = cloths.get(it.name);
        if (cl) {
            // A jacket's hem cloth hangs around the waist/hips, never the sleeves that hang past waist height at rest.
            const skip = new Set(slots.flatMap((id, si) => (/-(?:upper-arm|forearm|hand)-[lr]$/.test(id) ? [si] : [])));
            part.follow = { ...clothFollow(cl, rest, index, skip), slot: slot(cl.holds ?? 'pelvis') };
        }
        const st = strands.get(it.name);
        if (st)
            part.strands = { ...strandFollow(st, rest), slot: slot(st.holds ?? 'head') };
        out.push(part);
    }
    const start = slots.map(id => { const r = person.rest?.[id]; if (r) return r; const b = byId.get(id); return { p: b?.at ?? [0, 0, 0], q: b?.rot ?? [0, 0, 0, 1] }; });
    const softTissueSolver = (skinRelief?.tissueMap && look.liveSoftTissue)
        ? new SoftTissueBodySolver(skinRelief.tissueMap, anatomySpec)
        : null;
    return {
        meshes: out,
        slots,
        start,
        unit: person.id,
        yaw: person.yaw ?? 0,
        anatomy: { muscle: look.muscle ?? 0.55, weight: look.weight ?? 0.45, body: look.body ?? 'masculine', pediatric: shape.pediatric ?? 0, preset: anatomySpec.preset },
        anatomySpec,
        ...(skinRelief?.tissueMap ? {
            tissueMap: skinRelief.tissueMap,
            opticalChannels: skinRelief.opticalChannels,
            tissueState: skinRelief.tissueState,
            nailMaskWelded: skinRelief.nailMaskWelded,
            createSoftTissueSolver: (opts) => new SoftTissueBodySolver(skinRelief.tissueMap, anatomySpec, opts),
        } : {}),
        ...(softTissueSolver ? { softTissueSolver } : {}),
        ...(P.pbr ? { pbr: P.pbr } : {}),
        bakeMean: P.bake_mean ?? dyn.look.bake_mean,
    };
}
/**
 * How a loose garment follows its cloth (sim-bodies.js looseCloth: rings of particles about the body, the top held):
 * each vertex under the top ring is carried by the four particles round it (two rings, two around), at its offset from
 * their blend as it was at rest. → { id, corners: Int32Array (4 per vertex, -1: skinned), weights, offsets (mm) }.
 */
function clothFollow(cl, rest, index = null, skip = null) {
    const V = cl.vertices, n = cl.around, rows = V.length / 3 / n, m = rest.length / 3;
    const cx = V.slice(0, 3 * n).reduce((a, x, i) => (a[i % 3] += x / n, a), [0, 0, 0]);
    const corners = new Int32Array(m * 4).fill(-1), weights = new Float32Array(m * 4), offsets = new Float32Array(m * 3);
    const ringZ = r => V[3 * r * n + 2];
    for (let v = 0; v < m; v++) {
        const x = rest[3 * v] / 1000, y = rest[3 * v + 1] / 1000, z = rest[3 * v + 2] / 1000;
        if (z >= ringZ(0) || (skip && index && skip.has(index[4 * v])))
            continue;
        let r = 0;
        while (r < rows - 2 && z < ringZ(r + 1))
            r++;
        const fz = Math.min(1, Math.max(0, (ringZ(r) - z) / ((ringZ(r) - ringZ(r + 1)) || 1)));
        // Around: the angle about the top ring's centre, in turns of the ring's n.
        const turn = ((Math.atan2(y - cx[1], x - cx[0]) / (2 * Math.PI)) % 1 + 1) % 1 * n, a0 = Math.floor(turn) % n, a1 = (a0 + 1) % n, fa = turn - Math.floor(turn);
        const ids = [r * n + a0, r * n + a1, (r + 1) * n + a0, (r + 1) * n + a1], ws = [(1 - fz) * (1 - fa), (1 - fz) * fa, fz * (1 - fa), fz * fa];
        let b = [0, 0, 0];
        ids.forEach((i, q) => { for (let d = 0; d < 3; d++)
            b[d] += ws[q] * V[3 * i + d]; });
        corners.set(ids, 4 * v);
        weights.set(ws, 4 * v);
        offsets.set([rest[3 * v] - b[0] * 1000, rest[3 * v + 1] - b[1] * 1000, rest[3 * v + 2] - b[2] * 1000], 3 * v);
    }
    return { id: cl.id, corners, weights, offsets, around: n, count: V.length / 3, slot: 0 };
}
/**
 * How long hair follows its strands (sim-bodies.js hairStrands: rods from the nape down, their first nodes pinned to
 * the head): each vertex under the nape is carried by the nearest point of the nearest strand (two nodes and where
 * between) at its offset from it at rest, fully 4 cm under the nape and less above, where the head carries it.
 * → { id, nodes: Int32Array (2 per vertex, -1: skinned), t (where between), w (how much the strand carries it), offsets (mm) }.
 */
function strandFollow(st, rest) {
    const lines = [];
    let n = 0;
    for (const strand of st.strands) {
        lines.push(strand.map((q, i) => ({ q, i: n + i })));
        n += strand.length;
    }
    const nape = Math.max(...st.strands.map(s => s[0][2])), m = rest.length / 3;
    const nodes = new Int32Array(m * 2).fill(-1), t = new Float32Array(m), w = new Float32Array(m), offsets = new Float32Array(m * 3);
    for (let v = 0; v < m; v++) {
        const p = [rest[3 * v] / 1000, rest[3 * v + 1] / 1000, rest[3 * v + 2] / 1000];
        if (p[2] >= nape)
            continue;
        let best = null;
        for (const line of lines)
            for (let i = 0; i + 1 < line.length; i++) {
                const a = line[i].q, b = line[i + 1].q, ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
                const u = Math.min(1, Math.max(0, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / l2));
                const c = [a[0] + u * ab[0], a[1] + u * ab[1], a[2] + u * ab[2]], d = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
                if (!best || d < best.d)
                    best = { d, i: line[i].i, j: line[i + 1].i, u, c };
            }
        nodes[2 * v] = best.i;
        nodes[2 * v + 1] = best.j;
        t[v] = best.u;
        w[v] = Math.min(1, (nape - p[2]) / 0.04);
        offsets.set([(p[0] - best.c[0]) * 1000, (p[1] - best.c[1]) * 1000, (p[2] - best.c[2]) * 1000], 3 * v);
    }
    return { id: st.id, nodes, t, w, offsets };
}
/** What poses a person from a frame (world/sim.js simLayout): each body's pose, each particle of a set, each person's face. */
export function framePoser(layout, frame) {
    const at = new Map((layout?.bodies ?? []).map(b => [b.id, b.at])), fixed = new Map((layout?.fixed ?? []).map(f => [f.id, f.pose])), sets = new Map((layout?.particles ?? []).map(p => [p.id, p])), faces = new Map((layout?.faces ?? []).map(f => [f.unit, f]));
    return {
        poseOf: id => { const o = at.get(id), f = o === undefined ? fixed.get(id) : null; return !frame ? null : o !== undefined ? { p: [frame[o], frame[o + 1], frame[o + 2]], q: [frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]] } : f ? { p: f.slice(0, 3), q: f.slice(3) } : null; },
        clothAt: (id, i) => { const lp = sets.get(id); if (!lp || !frame || lp.slots || (lp.every ?? 1) !== 1)
            return null; const o = lp.at + 1 + lp.per * i; return [frame[o], frame[o + 1], frame[o + 2]]; },
        faceOf: unit => { const lf = faces.get(unit); return !lf || !frame ? null : Object.fromEntries(lf.names.map((n, i) => [n, frame[lf.at + i]])); },
    };
}
const qmat = ([x, y, z, w]) => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
/**
 * A skinned look posed by its bodies now: `poseOf(body id)` → { p, q } (metres). Each body's turn and shift from where it
 * started moves the vertices it carries, blended by weight (linear blend skinning); a loose garment's vertices go where
 * its cloth's particles are (`clothAt(set id, i)` → [x, y, z] metres, or null: then it is skinned). Writes each mesh's
 * `positions` and `normals` (mm) in place and returns the meshes. framePoser gives both from a frame.
 */
export function poseSkinned(look, poseOf, clothAt = null, faceOf = null) {
    const face = faceOf ? faceOf(look.unit) : null;
    const n = look.slots.length, M = new Float64Array(n * 12);
    const boneQuats = new Array(n), boneTrans = new Array(n);
    look.slots.forEach((id, j) => {
        const now = poseOf(id), s0 = look.start[j];
        if (!now) {
            boneQuats[j] = null;
            boneTrans[j] = null;
            return void M.set([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], j * 12);
        }
        boneQuats[j] = now.q;
        boneTrans[j] = now.p;
        // delta = T(p) R(q) R(q0)^T T(-p0), in millimetres (used for cloth/strand attachment frames).
        const R1 = qmat(now.q), R0 = qmat(s0.q), R = [0, 1, 2].flatMap(r => [0, 1, 2].map(c => R1[3 * r] * R0[3 * c] + R1[3 * r + 1] * R0[3 * c + 1] + R1[3 * r + 2] * R0[3 * c + 2]));
        const p0 = s0.p.map(v => v * 1000), p = now.p.map(v => v * 1000), t = [0, 1, 2].map(r => p[r] - (R[3 * r] * p0[0] + R[3 * r + 1] * p0[1] + R[3 * r + 2] * p0[2]));
        M.set([...R, ...t], j * 12);
    });
    for (const m of look.meshes) {
        const { restNormals, index, weight, positions, normals } = m;
        // Its expression now: the rest moved by each face unit's weight, before the bodies carry it.
        let rest = m.rest;
        if (m.face && face) {
            rest = m.faced ??= new Float32Array(m.rest.length);
            rest.set(m.rest);
            for (const u of m.face) {
                const w = face[u.name];
                if (!w)
                    continue;
                for (let i = 0; i < u.idx.length; i++) {
                    const o = 3 * u.idx[i];
                    rest[o] += w * u.d[3 * i];
                    rest[o + 1] += w * u.d[3 * i + 1];
                    rest[o + 2] += w * u.d[3 * i + 2];
                }
            }
        }
        // Antipodality-corrected Dual-Quaternion Skinning (DQS) + scapulohumeral rhythm & pose-space anatomy
        // + optional live 6-layer SoftTissueBodySolver rest-space displacement
        computeDualQuaternionSkinning(
            rest,
            restNormals,
            index,
            weight,
            boneQuats,
            boneTrans,
            look.start,
            positions,
            normals,
            {
                slots: look.slots,
                muscle: look.anatomy?.muscle ?? m.anatomy?.muscle ?? 0.72,
                enablePoseAnatomy: m.name === 'skin' || String(m.name).startsWith('outfit:'),
                ...(m.name === 'skin' && look.softTissueSolver ? {
                    softTissueSolver: look.softTissueSolver,
                    weld: m.weld ?? look.tissueMap?.weld,
                    yaw: look.yaw ?? 0,
                    _deformedRestBuf: (m._deformedRestBuf ??= new Float32Array(rest.length)),
                    _deformedNrmBuf: (m._deformedNrmBuf ??= new Float32Array(restNormals.length)),
                } : {}),
            }
        );
        // A loose garment hangs where its cloth is: each vertex its four particles' blend and its offset at rest, the
        // offset turned as the body that holds the cloth has turned. The cloth's rings are smoothed round with
        // radius preservation so smoothing removes saw-tooth hems without shrinking the garment inward into the legs.
        const f = m.follow, got = f && clothAt ? clothAt(f.id, 0) : null;
        if (got) {
            const P = new Float64Array(3 * f.count), Q = new Float64Array(3 * f.count), n = f.around, rows = Math.floor(f.count / n);
            for (let i = 0; i < f.count; i++)
                P.set(clothAt(f.id, i), 3 * i);
            for (let r = 0; r < rows; r++) {
                let cx = 0, cy = 0;
                for (let a = 0; a < n; a++) {
                    const idx = 3 * (r * n + a);
                    cx += P[idx];
                    cy += P[idx + 1];
                }
                cx /= n;
                cy /= n;
                for (let a = 0; a < n; a++) {
                    const i = r * n + a, l = r * n + (a + n - 1) % n, rr = r * n + (a + 1) % n;
                    if (r === 0) {
                        Q[3 * i] = P[3 * i];
                        Q[3 * i + 1] = P[3 * i + 1];
                        Q[3 * i + 2] = P[3 * i + 2];
                        continue;
                    }
                    const sx = 0.5 * P[3 * i] + 0.25 * (P[3 * l] + P[3 * rr]);
                    const sy = 0.5 * P[3 * i + 1] + 0.25 * (P[3 * l + 1] + P[3 * rr + 1]);
                    const sz = 0.5 * P[3 * i + 2] + 0.25 * (P[3 * l + 2] + P[3 * rr + 2]);
                    const rRaw = Math.hypot(P[3 * i] - cx, P[3 * i + 1] - cy);
                    const rSm = Math.hypot(sx - cx, sy - cy);
                    const k = rSm > 1e-6 && rRaw > rSm ? rRaw / rSm : 1;
                    Q[3 * i] = cx + (sx - cx) * k;
                    Q[3 * i + 1] = cy + (sy - cy) * k;
                    Q[3 * i + 2] = sz;
                }
            }
            const o = f.slot * 12, R = M.subarray(o, o + 9);
            for (let v = 0, i = 0; v < rest.length; v += 3, i++) {
                if (f.corners[4 * i] < 0)
                    continue;
                let x = 0, y = 0, z = 0;
                for (let q = 0; q < 4; q++) {
                    const c = 3 * f.corners[4 * i + q], w = f.weights[4 * i + q];
                    x += w * Q[c];
                    y += w * Q[c + 1];
                    z += w * Q[c + 2];
                }
                const a = f.offsets[v], b = f.offsets[v + 1], c = f.offsets[v + 2];
                positions[v] = x * 1000 + R[0] * a + R[1] * b + R[2] * c;
                positions[v + 1] = y * 1000 + R[3] * a + R[4] * b + R[5] * c;
                positions[v + 2] = z * 1000 + R[6] * a + R[7] * b + R[8] * c;
            }
        }
        // Long hair hangs where its strands are: each vertex under the nape at its strand's point and its offset at rest
        // (turned as the head has turned), blended with where the head carries it just under the nape.
        const h = m.strands, gotS = h && clothAt ? clothAt(h.id, 0) : null;
        if (gotS) {
            const o = h.slot * 12, R = M.subarray(o, o + 9);
            for (let v = 0, i = 0; v < rest.length; v += 3, i++) {
                if (h.nodes[2 * i] < 0)
                    continue;
                const a = clothAt(h.id, h.nodes[2 * i]), b = clothAt(h.id, h.nodes[2 * i + 1]), u = h.t[i], w = h.w[i];
                const ox = h.offsets[v], oy = h.offsets[v + 1], oz = h.offsets[v + 2];
                for (let d = 0; d < 3; d++) {
                    const at = (a[d] + u * (b[d] - a[d])) * 1000 + R[3 * d] * ox + R[3 * d + 1] * oy + R[3 * d + 2] * oz;
                    positions[v + d] += w * (at - positions[v + d]);
                }
            }
        }
    }
    // Zero-poke garment-over-skin clearance: ensure no posed torso/pelvis/leg skin vertex (e.g. thigh or knee) pokes
    // outside a loose garment's rendered surface due to chord sag between coarse cloth rings. Arm/hand skin vertices
    // are excluded so hanging arms next to the hips never tent a skirt or jacket hem outward.
    const skinMesh = look.meshes.find(m => m.name === 'skin');
    if (skinMesh) {
        const sp = skinMesh.positions;
        const sIdx = skinMesh.index;
        const armSlots = new Set(look.slots.flatMap((id, si) => (/-(?:upper-arm|forearm|hand)-[lr]$/.test(id) ? [si] : [])));
        for (const m of look.meshes) {
            if (!m.follow || !(clothAt && clothAt(m.follow.id, 0)))
                continue;
            const gp = m.positions;
            let zMin = Infinity, zMax = -Infinity, cx = 0, cy = 0, gn = 0;
            for (let i = 0; i < gp.length; i += 3) {
                const z = gp[i + 2];
                if (z < zMin) zMin = z;
                if (z > zMax) zMax = z;
                cx += gp[i];
                cy += gp[i + 1];
                gn++;
            }
            if (!gn || zMax - zMin < 20)
                continue;
            cx /= gn;
            cy /= gn;
            // Bin max torso/leg skin radius over (zBin, angleBin) in mm
            const NZ = 20, NA = 36;
            const skinR = new Float32Array(NZ * NA);
            const zSpan = zMax - zMin + 1e-6;
            for (let i = 0, vi = 0; i < sp.length; i += 3, vi++) {
                if (armSlots.has(sIdx[4 * vi]))
                    continue;
                const z = sp[i + 2];
                if (z < zMin - 20 || z > zMax + 20)
                    continue;
                const dx = sp[i] - cx, dy = sp[i + 1] - cy;
                const r = Math.hypot(dx, dy);
                if (r > 280)
                    continue;
                const zb = Math.max(0, Math.min(NZ - 1, Math.floor(((z - zMin) / zSpan) * NZ)));
                const ang = ((Math.atan2(dy, dx) / (2 * Math.PI)) % 1 + 1) % 1;
                const ab = Math.floor(ang * NA) % NA;
                const idx = zb * NA + ab;
                if (r > skinR[idx])
                    skinR[idx] = r;
            }
            // Dilate 1 bin in z and angle so neighboring garment triangles clear curved thighs smoothly
            const padR = new Float32Array(NZ * NA);
            for (let zb = 0; zb < NZ; zb++)
                for (let ab = 0; ab < NA; ab++) {
                    let mr = 0;
                    for (let dz = -1; dz <= 1; dz++) {
                        const z2 = Math.max(0, Math.min(NZ - 1, zb + dz));
                        for (let da = -1; da <= 1; da++) {
                            const a2 = (ab + da + NA) % NA;
                            const v = skinR[z2 * NA + a2];
                            if (v > mr) mr = v;
                        }
                    }
                    padR[zb * NA + ab] = mr;
                }
            const CLEAR_MM = 8.0;
            for (let i = 0; i < gp.length; i += 3) {
                const z = gp[i + 2];
                const dx = gp[i] - cx, dy = gp[i + 1] - cy;
                const r = Math.hypot(dx, dy);
                if (r < 1e-3)
                    continue;
                const zb = Math.max(0, Math.min(NZ - 1, Math.floor(((z - zMin) / zSpan) * NZ)));
                const ang = ((Math.atan2(dy, dx) / (2 * Math.PI)) % 1 + 1) % 1;
                const ab = Math.floor(ang * NA) % NA;
                const minR = padR[zb * NA + ab];
                if (minR > 0 && r < minR + CLEAR_MM) {
                    const s = (minR + CLEAR_MM) / r;
                    gp[i] = cx + dx * s;
                    gp[i + 1] = cy + dy * s;
                }
            }
        }
    }
    return look.meshes;
}

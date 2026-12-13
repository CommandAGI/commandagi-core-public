/**
 * Particle kernels of the simulation format (world/sim.js `particles`): sets of up to `max` particles on flat typed
 * arrays, stepped in fixed order with deterministic neighbour search (a spatial hash rebuilt each sub-step) and every
 * random choice drawn from the set's seed. Pure: the same code runs in the engine's worker, in Node tests and in a
 * benchmark. The kernel keeps live particles packed at the front of the arrays, so slots [0, count) are the set.
 *
 *   granular    position-based dynamics (Mueller et al. 2007): grains that do not overlap, with friction
 *   fluid       position-based fluids (Macklin and Mueller 2013): a density constraint per particle (Poly6 density,
 *               Spiky gradient), artificial pressure against clumping, XSPH viscosity
 *   cloth       a membrane of triangles in SI units (XPBD: anisotropic stretch, shear, bending, pre-stretch), its
 *               contact, pin and edge forces read at each step's end (./sim-cloth.js)
 *   rod         elastic rods in SI units with plasticity (XPBD Cosserat: stretch, bend, twist, a yield), ends held in
 *               sockets and solder, contact between segments (./sim-rod.js)
 *   soft        meshless shape matching (Mueller et al. 2005): a lattice pulled toward the best rotation of its rest shape
 *   molecular   Lennard-Jones particles (truncated and shifted at `cutoff` sigma) with harmonic bonds, velocity Verlet,
 *               a periodic box by the minimum image, Maxwell-Boltzmann start, Berendsen thermostat; no gravity
 *   cells       overdamped soft spheres that grow, divide at a radius (volume kept), repel on overlap and adhere
 *               within a band; no gravity (they sit in a medium)
 *   pyro        shells launched on a schedule that burst into stars; a star burns at its temperature for its burn time
 *               and then cools; quadratic air drag and gravity; its temperature and its salt give its colour
 *
 * Collisions: the ground plane z = 0 (unless `ground: false`), the walls of `bounds`, and the bodies named in `collide`
 * (boxes, spheres, capsules and cylinders exactly; a hull or mesh by its bounding box, but exactly for a cloth). Collisions
 * push particles out;
 * they do not push the bodies back (no two-way coupling).
 */
import { buildCloth, stepCloth } from './sim-cloth.js';
import { buildRod, stepRod, rodNodeCount } from './sim-rod.js';
import { buildNedoCloth, buildNedoSoft, stepNedo } from './sim-nedo.js';
export const KB = 1.380649e-23;
/** mulberry32: a small deterministic generator, [0, 1). `state()` reads where it is and `seek(state)` puts it there (a save). */
export function rng(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    next.state = () => a;
    next.seek = s => { a = s >>> 0; };
    return next;
}
const gauss = r => { const u = Math.max(r(), 1e-300), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
export const SALT_INDEX = { none: 0, strontium: 1, barium: 2, copper: 3, sodium: 4, calcium: 5, potassium: 6 };
/** Names of what an equation reads of a particle set: `<set>.count`, `<set>.ke` … */
export const PARTICLE_STATS = Object.freeze(['count', 'ke', 'temperature', 'x', 'y', 'z', 'potential']);
/** How many particles a spec's set starts with and at most holds. */
const capacityOf = spec => spec.kind === 'rod' ? rodNodeCount(spec.rod) : spec.kind === 'cloth' ? (spec.cloth.mesh ? spec.cloth.mesh.vertices.length / 3 : spec.cloth.n[0] * spec.cloth.n[1]) : spec.kind === 'soft' ? (spec.soft ? (spec.soft.mesh ? spec.soft.mesh.vertices.length / 3 : spec.soft.n[0] * spec.soft.n[1] * spec.soft.n[2]) : spec.init.points.length) : spec.max;
export function createParticles(spec, { seed = 0 } = {}) {
    const max = capacityOf(spec);
    const set = { spec, kind: spec.kind, max, count: 0, t: 0, x: new Float64Array(3 * max), v: new Float64Array(3 * max), p: new Float64Array(3 * max), f: new Float64Array(3 * max), s: new Float64Array(max), tag: new Float64Array(max), w: new Float64Array(max), age: new Float64Array(max), aux: new Float64Array(max), seed: spec.seed ?? seed, emitAcc: new Float64Array((spec.sources ?? []).length), stats: new Float64Array(PARTICLE_STATS.length) };
    if (spec.kind === 'fluid') {
        set.lambda = new Float64Array(max);
        set.rho = new Float64Array(max);
        set.dp = new Float64Array(3 * max);
    }
    reset(set);
    return set;
}
export function reset(set) {
    const { spec } = set;
    set.random = rng(set.seed + 1);
    set.count = 0;
    set.t = 0;
    set.potential = 0;
    set.emitAcc.fill(0);
    set.launched = 0;
    for (const a of [set.x, set.v, set.p, set.f, set.s, set.tag, set.w, set.age, set.aux])
        a.fill(0);
    const invMass = 1 / (spec.mass ?? defaultMass(spec));
    const add = (x, y, z) => { const i = set.count++; set.x[3 * i] = x; set.x[3 * i + 1] = y; set.x[3 * i + 2] = z; set.w[i] = invMass; return i; };
    if (spec.kind === 'cloth') {
        if (spec.cloth?.solver === 'nedo')
            buildNedoCloth(set, spec, add);
        else
            buildCloth(set, spec, add);
    }
    else if (spec.kind === 'rod')
        buildRod(set, spec, add);
    else if (spec.kind === 'soft' && spec.soft?.solver === 'nedo')
        buildNedoSoft(set, spec, add);
    else if (spec.kind === 'soft' && !spec.soft) {
        for (const q of spec.init.points)
            add(q[0], q[1], q[2]);
        set.rest = new Float64Array(3 * set.count);
        const com = centre(set);
        for (let i = 0; i < set.count; i++)
            for (let d = 0; d < 3; d++)
                set.rest[3 * i + d] = set.x[3 * i + d] - com[d];
        set.rot = [0, 0, 0, 1];
        let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < set.count; i++)
            for (let d = 0; d < 3; d++) {
                lo[d] = Math.min(lo[d], set.x[3 * i + d]);
                hi[d] = Math.max(hi[d], set.x[3 * i + d]);
            }
        set.spacing = Math.max(spec.radius, Math.cbrt(Math.max(1e-12, (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])) / set.count));
    }
    else if (spec.kind === 'soft') {
        const c = spec.soft, [nx, ny, nz] = c.n;
        for (let k = 0; k < nz; k++)
            for (let j = 0; j < ny; j++)
                for (let i = 0; i < nx; i++) {
                    const u = [i / (nx - 1) * 2 - 1, j / (ny - 1) * 2 - 1, k / (nz - 1) * 2 - 1];
                    const q = c.shape === 'sphere' ? sphereMap(u) : u;
                    add(c.at[0] + q[0] * c.half[0], c.at[1] + q[1] * c.half[1], c.at[2] + q[2] * c.half[2]);
                }
        // Rest shape relative to the rest centre of mass.
        set.rest = new Float64Array(3 * set.count);
        const com = centre(set);
        for (let i = 0; i < set.count; i++)
            for (let d = 0; d < 3; d++)
                set.rest[3 * i + d] = set.x[3 * i + d] - com[d];
        set.rot = [0, 0, 0, 1];
        set.spacing = Math.min(...c.half.map((h, d) => 2 * h / (c.n[d] - 1)));
    }
    else if (spec.init && spec.kind !== 'soft') {
        const init = spec.init;
        if (init.box) {
            const [lo, hi] = init.box, n = Math.min(init.count, set.max);
            // A jittered grid filling the box: deterministic from the seed.
            const vol = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]), step = Math.cbrt(vol / n) || 0;
            const cnt = [0, 1, 2].map(d => Math.max(1, Math.round((hi[d] - lo[d]) / (step || 1))));
            outer: for (let k = 0; k < cnt[2]; k++)
                for (let j = 0; j < cnt[1]; j++)
                    for (let i = 0; i < cnt[0]; i++) {
                        if (set.count >= n)
                            break outer;
                        const jit = () => (set.random() - 0.5) * 0.2 * step;
                        add(lo[0] + (i + 0.5) / cnt[0] * (hi[0] - lo[0]) + jit(), lo[1] + (j + 0.5) / cnt[1] * (hi[1] - lo[1]) + jit(), lo[2] + (k + 0.5) / cnt[2] * (hi[2] - lo[2]) + jit());
                    }
            while (set.count < n)
                add(lo[0] + set.random() * (hi[0] - lo[0]), lo[1] + set.random() * (hi[1] - lo[1]), lo[2] + set.random() * (hi[2] - lo[2]));
        }
        else if (init.lattice) {
            const { at, n, spacing } = init.lattice;
            for (let k = 0; k < n[2] && set.count < set.max; k++)
                for (let j = 0; j < n[1] && set.count < set.max; j++)
                    for (let i = 0; i < n[0] && set.count < set.max; i++)
                        add(at[0] + i * spacing, at[1] + j * spacing, at[2] + k * spacing);
        }
        else
            for (const q of init.points.slice(0, set.max))
                add(q[0], q[1], q[2]);
        if (init.velocity)
            for (let i = 0; i < set.count; i++)
                for (let d = 0; d < 3; d++)
                    set.v[3 * i + d] = init.velocity[d];
    }
    if (spec.kind === 'molecular') {
        set.pairs = null;
        set.moved = 0;
        set.bonds = (spec.bonds ?? []).filter(b => b[0] < set.count && b[1] < set.count);
        if (spec.temperature)
            maxwell(set, spec.temperature);
        set.cellSize = (spec.cutoff ?? 2.5) * spec.sigma;
        molecularForces(set);
    }
    if (spec.kind === 'cells')
        for (let i = 0; i < set.count; i++) {
            set.s[i] = spec.radius;
            set.tag[i] = 0;
        }
    if (spec.kind === 'fluid' || spec.kind === 'granular')
        for (let i = 0; i < set.count; i++)
            set.s[i] = 0;
    return set;
}
const defaultMass = spec => spec.kind === 'fluid' ? (spec.rest_density ?? 1000) * (2 * spec.radius) ** 3 : spec.kind === 'granular' ? 2500 * 4 / 3 * Math.PI * spec.radius ** 3 : spec.kind === 'pyro' ? 0.005 : 0.01;
const sphereMap = ([x, y, z]) => [x * Math.sqrt(1 - y * y / 2 - z * z / 2 + y * y * z * z / 3), y * Math.sqrt(1 - z * z / 2 - x * x / 2 + z * z * x * x / 3), z * Math.sqrt(1 - x * x / 2 - y * y / 2 + x * x * y * y / 3)];
function centre(set) {
    const c = [0, 0, 0];
    for (let i = 0; i < set.count; i++)
        for (let d = 0; d < 3; d++)
            c[d] += set.x[3 * i + d];
    return c.map(v => v / Math.max(1, set.count));
}
function maxwell(set, T) {
    const m = set.spec.mass, sd = Math.sqrt(KB * T / m), n = set.count, mean = [0, 0, 0];
    for (let i = 0; i < n; i++)
        for (let d = 0; d < 3; d++) {
            set.v[3 * i + d] = sd * gauss(set.random);
            mean[d] += set.v[3 * i + d] / n;
        }
    for (let i = 0; i < n; i++)
        for (let d = 0; d < 3; d++)
            set.v[3 * i + d] -= mean[d];
    // Rescale to exactly T (the drift removal took some energy out).
    const now = temperatureOf(set);
    if (now > 0) {
        const s = Math.sqrt(T / now);
        for (let i = 0; i < 3 * n; i++)
            set.v[i] *= s;
    }
}
// ---- neighbour search: a spatial hash rebuilt each sub-step (counting sort, no allocation after the first) --------------
function buildHash(set, cell, pos) {
    const n = set.count, size = set.hashSize ??= Math.max(64, 1 << Math.ceil(Math.log2(set.max * 2)));
    set.hStart ??= new Int32Array(size + 1);
    set.hIdx ??= new Int32Array(set.max);
    set.hKey ??= new Int32Array(set.max);
    const start = set.hStart, idx = set.hIdx, key = set.hKey, inv = 1 / cell;
    start.fill(0);
    for (let i = 0; i < n; i++) {
        const k = hashOf(Math.floor(pos[3 * i] * inv), Math.floor(pos[3 * i + 1] * inv), Math.floor(pos[3 * i + 2] * inv), size);
        key[i] = k;
        start[k + 1]++;
    }
    for (let k = 0; k < size; k++)
        start[k + 1] += start[k];
    set.hFill ??= new Int32Array(size);
    const fill = set.hFill;
    fill.set(start.subarray(0, size));
    for (let i = 0; i < n; i++)
        idx[fill[key[i]]++] = i;
    set.hCell = cell;
}
const hashOf = (x, y, z, size) => (((Math.imul(x, 92837111) ^ Math.imul(y, 689287499) ^ Math.imul(z, 283923481)) >>> 0) & (size - 1));
/** Calls fn(j) for each particle j != i in the 27 cells around point i (by the last buildHash). */
function neighbours(set, pos, i, fn) {
    const inv = 1 / set.hCell, cx = Math.floor(pos[3 * i] * inv), cy = Math.floor(pos[3 * i + 1] * inv), cz = Math.floor(pos[3 * i + 2] * inv), size = set.hashSize, start = set.hStart, idx = set.hIdx;
    // Distinct buckets only: two of the 27 cells may hash to the same bucket.
    const seen = set.seen ??= new Int32Array(27);
    let ns = 0;
    for (let dz = -1; dz <= 1; dz++)
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
                const k = hashOf(cx + dx, cy + dy, cz + dz, size);
                let dup = false;
                for (let s = 0; s < ns; s++)
                    if (seen[s] === k) {
                        dup = true;
                        break;
                    }
                if (dup)
                    continue;
                seen[ns++] = k;
                for (let q = start[k]; q < start[k + 1]; q++) {
                    const j = idx[q];
                    if (j !== i)
                        fn(j);
                }
            }
}
/**
 * Every particle's neighbours within `reach` of it now (compressed rows: set.nOff[i] .. set.nOff[i + 1] index set.nIdx).
 * The hash finds them once per sub-step, so that the constraint iterations walk plain arrays.
 */
function neighbourLists(set, pos, reach) {
    const n = set.count, r2 = reach * reach;
    buildHash(set, reach, pos);
    if (!set.nOff || set.nOff.length < n + 1)
        set.nOff = new Int32Array(set.max + 1);
    let idx = set.nIdx ??= new Int32Array(Math.max(64, set.max * 32)), k = 0;
    const inv = 1 / reach, size = set.hashSize, start = set.hStart, hidx = set.hIdx, seen = set.seen ??= new Int32Array(27), off = set.nOff;
    for (let i = 0; i < n; i++) {
        off[i] = k;
        const o = 3 * i, xi = pos[o], yi = pos[o + 1], zi = pos[o + 2], cx = Math.floor(xi * inv), cy = Math.floor(yi * inv), cz = Math.floor(zi * inv);
        let ns = 0;
        for (let dz = -1; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const b = hashOf(cx + dx, cy + dy, cz + dz, size);
                    let dup = false;
                    for (let s = 0; s < ns; s++)
                        if (seen[s] === b) {
                            dup = true;
                            break;
                        }
                    if (dup)
                        continue;
                    seen[ns++] = b;
                    for (let q = start[b], end = start[b + 1]; q < end; q++) {
                        const j = hidx[q];
                        if (j === i)
                            continue;
                        const p = 3 * j, ex = xi - pos[p], ey = yi - pos[p + 1], ez = zi - pos[p + 2];
                        if (ex * ex + ey * ey + ez * ez >= r2)
                            continue;
                        if (k >= idx.length) {
                            const grown = new Int32Array(idx.length * 2);
                            grown.set(idx);
                            idx = set.nIdx = grown;
                        }
                        idx[k++] = j;
                    }
                }
    }
    off[n] = k;
    return set.nIdx;
}
// ---- collisions ---------------------------------------------------------------------------------------------------------
const rotate = (q, x, y, z, out) => { const tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x); out[0] = x + q[3] * tx + q[1] * tz - q[2] * ty; out[1] = y + q[3] * ty + q[2] * tx - q[0] * tz; out[2] = z + q[3] * tz + q[0] * ty - q[1] * tx; return out; };
/** Half extents of a hull's or mesh's points (body frame): the box it collides as. */
export function shapeBox(shape) {
    if (shape.type === 'box')
        return [shape.hx, shape.hy, shape.hz];
    const pts = shape.type === 'hull' ? shape.points.flat() : shape.type === 'hulls' ? shape.pieces.flat(2) : shape.type === 'heightfield' ? shape.heights.flatMap(h => [-shape.sx / 2, -shape.sy / 2, h, shape.sx / 2, shape.sy / 2, h]) : shape.vertices, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pts.length; i += 3)
        for (let d = 0; d < 3; d++) {
            lo[d] = Math.min(lo[d], pts[i + d]);
            hi[d] = Math.max(hi[d], pts[i + d]);
        }
    return { centre: lo.map((v, d) => (v + hi[d]) / 2), half: lo.map((v, d) => (hi[d] - v) / 2) };
}
const tmpA = [0, 0, 0], tmpB = [0, 0, 0];
/** Push particle position (px, py, pz) of radius r out of one posed body; returns true when it moved it (out: new position and normal). */
function pushOutOfBody(body, px, py, pz, r, out) {
    const { shape, p, q } = body, iq = [-q[0], -q[1], -q[2], q[3]];
    const l = rotate(iq, px - p[0], py - p[1], pz - p[2], tmpA);
    let nx = 0, ny = 0, nz = 0, depth = 0;
    const t = shape.type;
    if (t === 'sphere') {
        const d = Math.hypot(l[0], l[1], l[2]), reach = shape.r + r;
        if (d >= reach)
            return false;
        const s = d > 1e-12 ? 1 / d : 0;
        [nx, ny, nz] = d > 1e-12 ? [l[0] * s, l[1] * s, l[2] * s] : [0, 0, 1];
        depth = reach - d;
    }
    else if (t === 'capsule' || t === 'cylinder') {
        const z = Math.max(-shape.half, Math.min(shape.half, l[2]));
        if (t === 'capsule') {
            const dx = l[0], dy = l[1], dz = l[2] - z, d = Math.hypot(dx, dy, dz), reach = shape.r + r;
            if (d >= reach)
                return false;
            [nx, ny, nz] = d > 1e-12 ? [dx / d, dy / d, dz / d] : [1, 0, 0];
            depth = reach - d;
        }
        else {
            const rad = Math.hypot(l[0], l[1]), outR = rad - shape.r, outZ = Math.abs(l[2]) - shape.half;
            if (outR >= r || outZ >= r)
                return false;
            if (outR > 0 && outZ > 0) {
                const d = Math.hypot(outR, outZ);
                if (d >= r)
                    return false;
                [nx, ny, nz] = [l[0] / rad * outR / d, l[1] / rad * outR / d, Math.sign(l[2]) * outZ / d];
                depth = r - d;
            }
            else if (outR > outZ) {
                [nx, ny, nz] = rad > 1e-12 ? [l[0] / rad, l[1] / rad, 0] : [1, 0, 0];
                depth = r - outR;
            }
            else {
                [nx, ny, nz] = [0, 0, Math.sign(l[2]) || 1];
                depth = r - outZ;
            }
        }
    }
    else {
        const box = t === 'box' ? { centre: [0, 0, 0], half: shapeBox(shape) } : (body.box ??= shapeBox(shape));
        const c = box.centre, hh = box.half, lx = l[0] - c[0], ly = l[1] - c[1], lz = l[2] - c[2];
        const qx = Math.abs(lx) - hh[0], qy = Math.abs(ly) - hh[1], qz = Math.abs(lz) - hh[2];
        if (qx >= r || qy >= r || qz >= r)
            return false;
        const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0), outside = Math.hypot(ox, oy, oz);
        if (outside > 0) {
            if (outside >= r)
                return false;
            [nx, ny, nz] = [Math.sign(lx) * ox / outside, Math.sign(ly) * oy / outside, Math.sign(lz) * oz / outside];
            depth = r - outside;
        }
        else {
            // Inside: out through the nearest face.
            if (qx >= qy && qx >= qz)
                [nx, ny, nz, depth] = [Math.sign(lx) || 1, 0, 0, r - qx];
            else if (qy >= qz)
                [nx, ny, nz, depth] = [0, Math.sign(ly) || 1, 0, r - qy];
            else
                [nx, ny, nz, depth] = [0, 0, Math.sign(lz) || 1, r - qz];
        }
    }
    const n = rotate(q, nx, ny, nz, tmpB);
    out[0] = px + n[0] * depth;
    out[1] = py + n[1] * depth;
    out[2] = pz + n[2] * depth;
    out[3] = n[0];
    out[4] = n[1];
    out[5] = n[2];
    return true;
}
const hit = [0, 0, 0, 0, 0, 0];
/** Ground, walls and bodies: move predicted position i out of each; friction reduces the tangential move of this sub-step. */
function collide(set, i, bodies, friction) {
    const spec = set.spec, p = set.p, x = set.x, r = set.kind === 'cells' ? set.s[i] : spec.radius, o = 3 * i;
    if (spec.ground !== false && p[o + 2] < r) {
        p[o + 2] = r;
        if (friction) {
            p[o] -= (p[o] - x[o]) * friction;
            p[o + 1] -= (p[o + 1] - x[o + 1]) * friction;
        }
    }
    if (spec.bounds) {
        const [lo, hi] = spec.bounds;
        for (let d = 0; d < 3; d++) {
            if (p[o + d] < lo[d] + r)
                p[o + d] = lo[d] + r;
            else if (p[o + d] > hi[d] - r)
                p[o + d] = hi[d] - r;
        }
    }
    for (let bi = 0; bi < bodies.length; bi++) {
        const b = bodies[bi];
        if (pushOutOfBody(b, p[o], p[o + 1], p[o + 2], r, hit)) {
            p[o] = hit[0];
            p[o + 1] = hit[1];
            p[o + 2] = hit[2];
            if (friction) {
                const dx = p[o] - x[o], dy = p[o + 1] - x[o + 1], dz = p[o + 2] - x[o + 2], dn = dx * hit[3] + dy * hit[4] + dz * hit[5];
                p[o] -= (dx - dn * hit[3]) * friction;
                p[o + 1] -= (dy - dn * hit[4]) * friction;
                p[o + 2] -= (dz - dn * hit[5]) * friction;
            }
        }
    }
}
// ---- stepping --------------------------------------------------------------------------------------------------------
/**
 * Advance a set by `dt` seconds of simulation time (its own time is dt x time_scale). `env`: { gravity: [x, y, z],
 * bodies: [{ shape, p, q }] (posed collision bodies), rates: [per source, particles per second], t (scene time) }.
 */
export function stepParticles(set, dt, env) {
    const { spec } = set, total = dt * (spec.time_scale ?? 1);
    switch (set.kind) {
        case 'molecular': return stepMolecular(set, total);
        case 'cells': return stepCells(set, total, env);
        case 'pyro': return stepPyro(set, total, env);
        default: return stepPbd(set, total, env);
    }
}
function emit(set, h, env) {
    const { spec } = set;
    (spec.sources ?? []).forEach((src, q) => {
        set.emitAcc[q] += Math.max(0, env.rates?.[q] ?? src.rate) * h;
        const g = env.gravity ?? [0, 0, -9.81], dir = src.dir ?? g.map(v => v / (Math.hypot(...g) || 1)), len = Math.hypot(...dir) || 1, d = dir.map(v => v / len);
        while (set.emitAcc[q] >= 1 && set.count < set.max) {
            set.emitAcc[q] -= 1;
            const i = set.count++, spread = src.spread ?? 0, sp = src.speed ?? 0;
            // A jitter across the nozzle (three radii wide) and within the spread cone.
            const jx = (set.random() - 0.5) * 3 * spec.radius, jy = (set.random() - 0.5) * 3 * spec.radius, jz = (set.random() - 0.5) * 3 * spec.radius;
            set.x[3 * i] = src.at[0] + jx;
            set.x[3 * i + 1] = src.at[1] + jy;
            set.x[3 * i + 2] = src.at[2] + jz;
            const cone = [d[0] + (set.random() - 0.5) * 2 * spread, d[1] + (set.random() - 0.5) * 2 * spread, d[2] + (set.random() - 0.5) * 2 * spread], cl = Math.hypot(...cone) || 1;
            for (let k = 0; k < 3; k++)
                set.v[3 * i + k] = cone[k] / cl * sp;
            set.w[i] = 1 / (spec.mass ?? defaultMass(spec));
            set.age[i] = 0;
            set.s[i] = 0;
            set.tag[i] = 0;
        }
        if (set.count >= set.max)
            set.emitAcc[q] = Math.min(set.emitAcc[q], 1);
    });
}
function stepPbd(set, total, env) {
    if (set.nedo)
        return stepNedo(set, total, env, pushOutOfBody, shapeBox);
    if (set.kind === 'cloth')
        return stepCloth(set, total, env, pushOutOfBody, shapeBox);
    if (set.kind === 'rod')
        return stepRod(set, total, env, pushOutOfBody, shapeBox);
    const { spec, x, v, p } = set, g = env.gravity ?? [0, 0, -9.81];
    // Sub-steps: a fluid particle moves at most its diameter, a grain half its radius, a soft body its spacing per sub-step (from the fastest now), 1 to 32.
    let vmax = 1;
    for (let i = 0; i < 3 * set.count; i += 3) {
        const s2 = v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2];
        if (s2 > vmax * vmax)
            vmax = Math.sqrt(s2);
    }
    const scale = set.kind === 'soft' ? set.spacing : set.kind === 'granular' ? 0.5 * spec.radius : 2 * spec.radius, sub = Math.min(set.kind === 'soft' ? 8 : 32, Math.max(1, Math.ceil(total * vmax / scale))), h = total / sub, iters = spec.iterations ?? (set.kind === 'soft' ? 1 : set.kind === 'granular' ? 6 : 3), damp = Math.max(0, 1 - (spec.damping ?? 0) * h), friction = spec.friction ?? (set.kind === 'granular' ? 0.5 : 0);
    for (let s = 0; s < sub; s++) {
        emit(set, h, env);
        const n = set.count;
        for (let i = 0; i < n; i++) {
            const o = 3 * i;
            if (set.w[i] === 0) {
                p[o] = x[o];
                p[o + 1] = x[o + 1];
                p[o + 2] = x[o + 2];
                continue;
            }
            for (let d = 0; d < 3; d++) {
                v[o + d] = (v[o + d] + g[d] * h) * damp;
                p[o + d] = x[o + d] + v[o + d] * h;
            }
        }
        if (set.kind === 'granular')
            projectGrains(set, iters, friction, env.bodies);
        else if (set.kind === 'fluid')
            projectFluid(set, iters, env.bodies);
        else
            for (let it = 0; it < iters; it++) {
                shapeMatch(set);
                for (let i = 0; i < n; i++)
                    collide(set, i, env.bodies, friction);
            }
        for (let i = 0; i < n; i++) {
            const o = 3 * i;
            for (let d = 0; d < 3; d++) {
                v[o + d] = (p[o + d] - x[o + d]) / h;
                x[o + d] = p[o + d];
            }
            set.age[i] += h;
        }
        if (set.kind === 'fluid' && (spec.viscosity ?? 0.01) > 0)
            xsph(set, spec.viscosity ?? 0.01);
        set.t += h;
    }
    for (let i = 0; i < set.count; i++)
        set.s[i] = Math.sqrt(v[3 * i] * v[3 * i] + v[3 * i + 1] * v[3 * i + 1] + v[3 * i + 2] * v[3 * i + 2]);
    // Remove a particle that left through an open side (no bounds, fell far below the ground).
    if (!spec.bounds && spec.ground === false)
        for (let i = set.count - 1; i >= 0; i--)
            if (x[3 * i + 2] < -1000)
                removeParticle(set, i);
    return sub;
}
function projectGrains(set, iters, friction, bodies) {
    const { p, x, spec } = set, n = set.count, r = spec.radius, dmin = 2 * r, d2min = dmin * dmin, w = set.w;
    // Candidate pairs: anything within 1.5 diameters now can touch during this sub-step's iterations.
    const nb = neighbourLists(set, p, 1.5 * dmin), off = set.nOff;
    for (let it = 0; it < iters; it++) {
        for (let i = 0; i < n; i++) {
            const wi = w[i], o = 3 * i;
            for (let k = off[i]; k < off[i + 1]; k++) {
                const j = nb[k];
                if (j < i && w[j] && wi)
                    continue; // each movable pair once (the lower index resolves it)
                const wj = w[j], ws = wi + wj;
                if (!ws)
                    continue;
                const q = 3 * j, dx = p[o] - p[q], dy = p[o + 1] - p[q + 1], dz = p[o + 2] - p[q + 2], d2 = dx * dx + dy * dy + dz * dz;
                if (d2 >= d2min || d2 < 1e-24)
                    continue;
                const d = Math.sqrt(d2), c = (dmin - d) / d / ws, nx = dx * c, ny = dy * c, nz = dz * c;
                p[o] += nx * wi;
                p[o + 1] += ny * wi;
                p[o + 2] += nz * wi;
                p[q] -= nx * wj;
                p[q + 1] -= ny * wj;
                p[q + 2] -= nz * wj;
                if (friction) {
                    // Friction: cancel part of the pair's relative tangential displacement this sub-step.
                    const rx = (p[o] - x[o]) - (p[q] - x[q]), ry = (p[o + 1] - x[o + 1]) - (p[q + 1] - x[q + 1]), rz = (p[o + 2] - x[o + 2]) - (p[q + 2] - x[q + 2]), ux = dx / d, uy = dy / d, uz = dz / d, rn = rx * ux + ry * uy + rz * uz;
                    const tx = (rx - rn * ux) * friction / ws, ty = (ry - rn * uy) * friction / ws, tz = (rz - rn * uz) * friction / ws;
                    p[o] -= tx * wi;
                    p[o + 1] -= ty * wi;
                    p[o + 2] -= tz * wi;
                    p[q] += tx * wj;
                    p[q + 1] += ty * wj;
                    p[q + 2] += tz * wj;
                }
            }
        }
        for (let i = 0; i < n; i++)
            if (w[i])
                collide(set, i, bodies, friction);
    }
}
function projectFluid(set, iters, bodies) {
    const { p, spec, lambda, rho, dp } = set, n = set.count, H = 4 * spec.radius, H2 = H * H, rho0 = spec.rest_density ?? 1000, m = spec.mass ?? defaultMass(spec), mr = m / rho0;
    const poly6 = 315 / (64 * Math.PI * H ** 9), spiky = -45 / (Math.PI * H ** 6), eps = 100, wq = poly6 * (H2 - (0.2 * H) ** 2) ** 3, k = 1e-3 * H2, lim = 0.5 * spec.radius, self = m * poly6 * H2 * H2 * H2;
    const nb = neighbourLists(set, p, 1.05 * H), off = set.nOff;
    for (let it = 0; it < iters; it++) {
        for (let i = 0; i < n; i++) {
            const o = 3 * i, xi = p[o], yi = p[o + 1], zi = p[o + 2];
            let density = self, gx = 0, gy = 0, gz = 0, sum2 = 0;
            for (let kk = off[i]; kk < off[i + 1]; kk++) {
                const q = 3 * nb[kk], dx = xi - p[q], dy = yi - p[q + 1], dz = zi - p[q + 2], r2 = dx * dx + dy * dy + dz * dz;
                if (r2 >= H2)
                    continue;
                const d = H2 - r2;
                density += m * poly6 * d * d * d;
                const r = Math.sqrt(r2);
                if (r > 1e-9) {
                    const hr = H - r, f = spiky * hr * hr / r * mr, fx = f * dx, fy = f * dy, fz = f * dz;
                    gx += fx;
                    gy += fy;
                    gz += fz;
                    sum2 += fx * fx + fy * fy + fz * fz;
                }
            }
            rho[i] = density;
            const C = density / rho0 - 1;
            lambda[i] = C > 0 ? -C / (sum2 + gx * gx + gy * gy + gz * gz + eps) : 0;
        }
        for (let i = 0; i < n; i++) {
            const o = 3 * i, xi = p[o], yi = p[o + 1], zi = p[o + 2], li = lambda[i];
            let ex = 0, ey = 0, ez = 0;
            for (let kk = off[i]; kk < off[i + 1]; kk++) {
                const j = nb[kk], q = 3 * j, dx = xi - p[q], dy = yi - p[q + 1], dz = zi - p[q + 2], r2 = dx * dx + dy * dy + dz * dz;
                if (r2 >= H2)
                    continue;
                const r = Math.sqrt(r2);
                if (r < 1e-9) {
                    // Two particles on one point: part them along a direction fixed by their indices.
                    const a = (i * 7919 + j * 104729) % 628 / 100;
                    ex += Math.cos(a) * 0.01 * spec.radius;
                    ey += Math.sin(a) * 0.01 * spec.radius;
                    continue;
                }
                const wr = (H2 - r2) / (H2 - 0.04 * H2), scorr = -k * (wr * wr * wr) ** 4, hr = H - r, f = (li + lambda[j] + scorr) * spiky * hr * hr / r * mr;
                ex += f * dx;
                ey += f * dy;
                ez += f * dz;
            }
            // A correction is at most half a radius per iteration: an over-packed start relaxes over steps instead of exploding.
            const len = Math.hypot(ex, ey, ez), s = len > lim ? lim / len : 1;
            dp[o] = ex * s;
            dp[o + 1] = ey * s;
            dp[o + 2] = ez * s;
        }
        for (let i = 0; i < 3 * n; i++)
            p[i] += dp[i];
        for (let i = 0; i < n; i++)
            collide(set, i, bodies, 0);
    }
    void wq;
}
function xsph(set, c) {
    const { x, v, spec } = set, n = set.count, H = 4 * spec.radius, H2 = H * H, poly6 = 315 / (64 * Math.PI * H ** 9), m = spec.mass ?? defaultMass(spec), rho0 = spec.rest_density ?? 1000, mr = m / rho0;
    // The lists from this sub-step's projection still hold: positions moved by less than the 5 % margin used to find them (a particle moves at most its diameter, H / 2, per sub-step, so at worst the kernel misses an entering pair for one sub-step).
    const nb = set.nIdx, off = set.nOff, dv = set.dp;
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        let ax = 0, ay = 0, az = 0;
        for (let kk = off[i]; kk < off[i + 1]; kk++) {
            const q = 3 * nb[kk], dx = x[o] - x[q], dy = x[o + 1] - x[q + 1], dz = x[o + 2] - x[q + 2], r2 = dx * dx + dy * dy + dz * dz;
            if (r2 >= H2)
                continue;
            const d = H2 - r2, w = poly6 * d * d * d * mr;
            ax += (v[q] - v[o]) * w;
            ay += (v[q + 1] - v[o + 1]) * w;
            az += (v[q + 2] - v[o + 2]) * w;
        }
        dv[o] = ax * c;
        dv[o + 1] = ay * c;
        dv[o + 2] = az * c;
    }
    for (let i = 0; i < 3 * n; i++)
        v[i] += dv[i];
}
/** Shape matching: pull each predicted position toward the rest shape at the best rotation (quaternion extraction, Mueller et al. 2016). */
function shapeMatch(set) {
    const { p, rest, spec } = set, n = set.count, k = Math.min(1, spec.stiffness ?? 0.5);
    const c = [0, 0, 0];
    for (let i = 0; i < n; i++)
        for (let d = 0; d < 3; d++)
            c[d] += p[3 * i + d] / n;
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
        const px = p[3 * i] - c[0], py = p[3 * i + 1] - c[1], pz = p[3 * i + 2] - c[2], qx = rest[3 * i], qy = rest[3 * i + 1], qz = rest[3 * i + 2];
        A[0] += px * qx;
        A[1] += px * qy;
        A[2] += px * qz;
        A[3] += py * qx;
        A[4] += py * qy;
        A[5] += py * qz;
        A[6] += pz * qx;
        A[7] += pz * qy;
        A[8] += pz * qz;
    }
    const q = set.rot;
    for (let it = 0; it < 4; it++) {
        const R = quatMat(q), col = (M, j) => [M[j], M[3 + j], M[6 + j]];
        let ox = 0, oy = 0, oz = 0, den = 0;
        for (let j = 0; j < 3; j++) {
            const r = col(R, j), a = col(A, j);
            ox += r[1] * a[2] - r[2] * a[1];
            oy += r[2] * a[0] - r[0] * a[2];
            oz += r[0] * a[1] - r[1] * a[0];
            den += r[0] * a[0] + r[1] * a[1] + r[2] * a[2];
        }
        const s = 1 / (Math.abs(den) + 1e-12);
        ox *= s;
        oy *= s;
        oz *= s;
        const w = Math.hypot(ox, oy, oz);
        if (w < 1e-9)
            break;
        const ha = w / 2, sn = Math.sin(ha) / w, dq = [ox * sn, oy * sn, oz * sn, Math.cos(ha)];
        const nq = quatMul(dq, q), l = Math.hypot(...nq);
        for (let d = 0; d < 4; d++)
            q[d] = nq[d] / l;
    }
    const R = quatMat(q);
    for (let i = 0; i < n; i++) {
        if (!set.w[i])
            continue;
        const qx = rest[3 * i], qy = rest[3 * i + 1], qz = rest[3 * i + 2];
        const gx = c[0] + R[0] * qx + R[1] * qy + R[2] * qz, gy = c[1] + R[3] * qx + R[4] * qy + R[5] * qz, gz = c[2] + R[6] * qx + R[7] * qy + R[8] * qz;
        p[3 * i] += (gx - p[3 * i]) * k;
        p[3 * i + 1] += (gy - p[3 * i + 1]) * k;
        p[3 * i + 2] += (gz - p[3 * i + 2]) * k;
    }
}
const quatMul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const quatMat = ([x, y, z, w]) => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
// ---- molecular dynamics ---------------------------------------------------------------------------------------------
/** The LJ time unit sigma sqrt(m / epsilon) of a molecular spec (seconds). */
export const ljTime = spec => spec.sigma * Math.sqrt(spec.mass / spec.epsilon);
function molecularForces(set) {
    const { spec, x, f } = set, n = set.count, sig = spec.sigma, eps = spec.epsilon, rc = (spec.cutoff ?? 2.5) * sig, rc2 = rc * rc, box = spec.box;
    const sr6c = (sig * sig / rc2) ** 3, shift = 4 * eps * (sr6c * sr6c - sr6c), s2c = sig * sig;
    f.fill(0, 0, 3 * n);
    const periodic = !!box, bx = periodic ? box[0] : 0, by = periodic ? box[1] : 0, bz = periodic ? box[2] : 0;
    if (periodic)
        for (let i = 0; i < n; i++) {
            x[3 * i] -= bx * Math.floor(x[3 * i] / bx);
            x[3 * i + 1] -= by * Math.floor(x[3 * i + 1] / by);
            x[3 * i + 2] -= bz * Math.floor(x[3 * i + 2] / bz);
        }
    // A Verlet list (pairs within cutoff + skin), rebuilt once the fastest atom could have crossed half the skin.
    const skin = 0.3 * sig;
    if (!set.pairs || set.moved * 2 > skin || set.pairsFor !== n)
        buildPairs(set, rc + skin);
    const pairs = set.pairs, np = set.npairs;
    let pot = 0, virial = 0;
    for (let k = 0; k < np; k += 2) {
        const o = 3 * pairs[k], q = 3 * pairs[k + 1];
        let dx = x[o] - x[q], dy = x[o + 1] - x[q + 1], dz = x[o + 2] - x[q + 2];
        if (periodic) {
            dx -= bx * Math.round(dx / bx);
            dy -= by * Math.round(dy / by);
            dz -= bz * Math.round(dz / bz);
        }
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 >= rc2 || r2 === 0)
            continue;
        const s2 = s2c / r2, s6 = s2 * s2 * s2, fr = 24 * eps * (2 * s6 * s6 - s6) / r2;
        pot += 4 * eps * (s6 * s6 - s6) - shift;
        virial += fr * r2;
        f[o] += fr * dx;
        f[o + 1] += fr * dy;
        f[o + 2] += fr * dz;
        f[q] -= fr * dx;
        f[q + 1] -= fr * dy;
        f[q + 2] -= fr * dz;
    }
    for (const [a, b, r0, k] of set.bonds) {
        const o = 3 * a, q = 3 * b;
        let dx = x[q] - x[o], dy = x[q + 1] - x[o + 1], dz = x[q + 2] - x[o + 2];
        if (periodic) {
            dx -= bx * Math.round(dx / bx);
            dy -= by * Math.round(dy / by);
            dz -= bz * Math.round(dz / bz);
        }
        const d = Math.hypot(dx, dy, dz) || 1e-30, e = d - r0, fr = k * e / d;
        pot += 0.5 * k * e * e;
        f[o] += fr * dx;
        f[o + 1] += fr * dy;
        f[o + 2] += fr * dz;
        f[q] -= fr * dx;
        f[q + 1] -= fr * dy;
        f[q + 2] -= fr * dz;
    }
    set.potential = pot;
    set.virial = virial;
}
/** Every pair (i < j) within `reach` by the minimum image: a periodic cell list when the box holds 3 or more cells a side, else all pairs. */
function buildPairs(set, reach) {
    const { spec, x } = set, n = set.count, box = spec.box, r2 = reach * reach;
    set.moved = 0;
    set.pairsFor = n;
    let pairs = set.pairs ??= new Int32Array(Math.max(64, n * 64)), k = 0;
    const push = (i, j) => { if (k + 2 > pairs.length) {
        const g = new Int32Array(pairs.length * 2);
        g.set(pairs);
        pairs = set.pairs = g;
    } pairs[k++] = i; pairs[k++] = j; };
    const near = (i, j) => {
        let dx = x[3 * i] - x[3 * j], dy = x[3 * i + 1] - x[3 * j + 1], dz = x[3 * i + 2] - x[3 * j + 2];
        if (box) {
            dx -= box[0] * Math.round(dx / box[0]);
            dy -= box[1] * Math.round(dy / box[1]);
            dz -= box[2] * Math.round(dz / box[2]);
        }
        return dx * dx + dy * dy + dz * dz < r2;
    };
    const nc = box ? box.map(L => Math.floor(L / reach)) : null;
    if (box && nc.every(c => c >= 3)) {
        const total = nc[0] * nc[1] * nc[2], head = new Int32Array(total).fill(-1), next = new Int32Array(n), cell = new Int32Array(n);
        for (let j = n - 1; j >= 0; j--) {
            const cx = Math.min(nc[0] - 1, Math.floor(x[3 * j] / box[0] * nc[0])), cy = Math.min(nc[1] - 1, Math.floor(x[3 * j + 1] / box[1] * nc[1])), cz = Math.min(nc[2] - 1, Math.floor(x[3 * j + 2] / box[2] * nc[2]));
            const c = (cz * nc[1] + cy) * nc[0] + cx;
            cell[j] = c;
            next[j] = head[c];
            head[c] = j;
        }
        for (let i = 0; i < n; i++) {
            const c = cell[i], cx = c % nc[0], cy = Math.floor(c / nc[0]) % nc[1], cz = Math.floor(c / (nc[0] * nc[1]));
            for (let dz = -1; dz <= 1; dz++)
                for (let dy = -1; dy <= 1; dy++)
                    for (let dx = -1; dx <= 1; dx++) {
                        const o = (((cz + dz + nc[2]) % nc[2]) * nc[1] + (cy + dy + nc[1]) % nc[1]) * nc[0] + (cx + dx + nc[0]) % nc[0];
                        for (let j = head[o]; j >= 0; j = next[j])
                            if (j > i && near(i, j))
                                push(i, j);
                    }
        }
    }
    else if (!box && n > 64) {
        const lists = neighbourLists(set, x, reach), off = set.nOff;
        for (let i = 0; i < n; i++)
            for (let q = off[i]; q < off[i + 1]; q++)
                if (lists[q] > i)
                    push(i, lists[q]);
    }
    else
        for (let i = 0; i < n; i++)
            for (let j = i + 1; j < n; j++)
                if (near(i, j))
                    push(i, j);
    set.npairs = k;
}
export function temperatureOf(set) {
    const n = set.count;
    if (n < 2)
        return 0;
    const m = set.spec.mass ?? defaultMass(set.spec);
    let ke = 0;
    for (let i = 0; i < 3 * n; i++)
        ke += set.v[i] * set.v[i];
    ke *= 0.5 * m;
    return 2 * ke / ((3 * n - 3) * KB);
}
function stepMolecular(set, total) {
    const { spec, x, v, f } = set, n = set.count, m = spec.mass, tau = ljTime(spec), maxH = 0.004 * tau;
    const sub = Math.max(1, Math.ceil(total / maxH));
    if (sub > 100000)
        throw Error(`particles ${spec.id}: one step needs ${sub} molecular sub-steps: lower time_scale`);
    const h = total / sub, a = h / (2 * m);
    for (let s = 0; s < sub; s++) {
        let v2 = 0;
        for (let i = 0; i < 3 * n; i += 3) {
            v[i] += a * f[i];
            v[i + 1] += a * f[i + 1];
            v[i + 2] += a * f[i + 2];
            x[i] += v[i] * h;
            x[i + 1] += v[i + 1] * h;
            x[i + 2] += v[i + 2] * h;
            const s2 = v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2];
            if (s2 > v2)
                v2 = s2;
        }
        set.moved += Math.sqrt(v2) * h;
        if (!spec.box && spec.bounds) {
            const [lo, hi] = spec.bounds;
            for (let i = 0; i < n; i++)
                for (let d = 0; d < 3; d++) {
                    const o = 3 * i + d;
                    if (x[o] < lo[d]) {
                        x[o] = 2 * lo[d] - x[o];
                        v[o] = -v[o];
                    }
                    else if (x[o] > hi[d]) {
                        x[o] = 2 * hi[d] - x[o];
                        v[o] = -v[o];
                    }
                }
        }
        molecularForces(set);
        for (let i = 0; i < 3 * n; i++)
            v[i] += a * f[i];
        const th = spec.thermostat;
        if (th) {
            const T = temperatureOf(set), T0 = set.thermostatT ?? (typeof th.temperature === 'number' ? th.temperature : T);
            if (T > 0) {
                const lam = Math.sqrt(Math.max(0, 1 + h / th.tau * (T0 / T - 1)));
                for (let i = 0; i < 3 * n; i++)
                    v[i] *= lam;
            }
        }
        set.t += h;
    }
    for (let i = 0; i < n; i++)
        set.s[i] = m * (v[3 * i] ** 2 + v[3 * i + 1] ** 2 + v[3 * i + 2] ** 2) / (3 * KB);
    return sub;
}
// ---- cells ----------------------------------------------------------------------------------------------------------
function stepCells(set, total, env) {
    const { spec, x, f, s: rad } = set, drag = spec.drag, k = spec.stiffness, adh = spec.adhesion ?? 0, band = 0.25, plane = spec.plane === true;
    const sub = Math.min(10000, Math.max(1, Math.ceil(total / (0.4 * drag / k)))), h = total / sub;
    for (let st = 0; st < sub; st++) {
        const n = set.count;
        // Growth, then division (volume kept: each daughter has r / 2^(1/3)), in index order.
        for (let i = 0; i < n; i++) {
            rad[i] = Math.min(spec.divide_at, rad[i] + spec.growth * h);
            set.age[i] += h;
        }
        for (let i = 0; i < n && set.count < set.max; i++)
            if (rad[i] >= spec.divide_at) {
                const j = set.count++, r = rad[i] / Math.cbrt(2);
                let dx = gauss(set.random), dy = gauss(set.random), dz = plane ? 0 : gauss(set.random);
                const l = Math.hypot(dx, dy, dz) || 1, off = 0.5 * r;
                dx /= l;
                dy /= l;
                dz /= l;
                for (let d = 0; d < 3; d++)
                    x[3 * j + d] = x[3 * i + d];
                x[3 * j] += dx * off;
                x[3 * j + 1] += dy * off;
                x[3 * j + 2] += dz * off;
                x[3 * i] -= dx * off;
                x[3 * i + 1] -= dy * off;
                x[3 * i + 2] -= dz * off;
                rad[i] = r;
                rad[j] = r;
                set.tag[i] += 1;
                set.tag[j] = set.tag[i];
                set.age[i] = 0;
                set.age[j] = 0;
                set.w[j] = set.w[i];
            }
        const m = set.count;
        f.fill(0, 0, 3 * m);
        buildHash(set, 2 * spec.divide_at * (1 + band), x);
        for (let i = 0; i < m; i++) {
            const o = 3 * i;
            neighbours(set, x, i, j => {
                if (j <= i)
                    return;
                const q = 3 * j, dx = x[q] - x[o], dy = x[q + 1] - x[o + 1], dz = x[q + 2] - x[o + 2], d = Math.hypot(dx, dy, dz), contact = rad[i] + rad[j];
                if (d >= contact * (1 + band) || d < 1e-15)
                    return;
                // Overlap pushes apart; within the band past contact, adhesion pulls together.
                const mag = d < contact ? -k * (contact - d) : adh * (d - contact), fx = mag * dx / d, fy = mag * dy / d, fz = mag * dz / d;
                f[o] += fx;
                f[o + 1] += fy;
                f[o + 2] += fz;
                f[q] -= fx;
                f[q + 1] -= fy;
                f[q + 2] -= fz;
            });
        }
        for (let i = 0; i < m; i++) {
            const o = 3 * i;
            for (let d = 0; d < 3; d++) {
                set.v[o + d] = f[o + d] / drag;
                set.p[o + d] = x[o + d] + set.v[o + d] * h;
            }
            if (plane)
                set.p[o + 2] = x[o + 2];
            collide(set, i, env.bodies ?? [], 0);
            for (let d = 0; d < 3; d++)
                x[o + d] = set.p[o + d];
        }
        set.t += h;
    }
    return sub;
}
// ---- pyrotechnics ---------------------------------------------------------------------------------------------------
function stepPyro(set, total, env) {
    const { spec, x, v } = set, g = env.gravity ?? [0, 0, -9.81], kd = spec.drag ?? 0.01, sub = Math.max(1, Math.ceil(total * 60 - 1e-9)), h = total / sub;
    // Explicit drag and gravity are stable far above 60 Hz here (kd x speed x h << 1), so a step finer than 1/60 s buys nothing.
    for (let st = 0; st < sub; st++) {
        const t = set.t + h;
        // Launches whose time has come (in file order): a shell is a particle with tag -1 and its launch index in aux.
        while (set.launched < spec.launches.length && spec.launches[set.launched].t <= t && set.count < set.max) {
            const l = spec.launches[set.launched], i = set.count++;
            for (let d = 0; d < 3; d++) {
                x[3 * i + d] = l.at[d];
                v[3 * i + d] = l.vel[d];
            }
            set.tag[i] = -1;
            set.aux[i] = set.launched;
            set.age[i] = 0;
            set.s[i] = 1000;
            set.launched++;
        }
        for (let i = 0; i < set.count; i++) {
            const o = 3 * i, sp = Math.hypot(v[o], v[o + 1], v[o + 2]);
            for (let d = 0; d < 3; d++) {
                v[o + d] += (g[d] - kd * sp * v[o + d]) * h;
                x[o + d] += v[o + d] * h;
            }
            set.age[i] += h;
        }
        // Shells whose fuse has burned burst into stars. Stars burn, then cool. Remove cold stars and grounded ones.
        for (let i = set.count - 1; i >= 0; i--) {
            if (set.tag[i] === -1) {
                const l = spec.launches[set.aux[i]];
                if (set.age[i] < l.fuse)
                    continue;
                const at = [x[3 * i], x[3 * i + 1], x[3 * i + 2]], vel = [v[3 * i], v[3 * i + 1], v[3 * i + 2]], salt = SALT_INDEX[l.salt ?? 'none'];
                removeParticle(set, i);
                for (let s = 0; s < l.stars && set.count < set.max; s++) {
                    // A Fibonacci sphere of directions, turned by a random rotation of this burst, each speed jittered by 10 %.
                    const j = set.count++, yy = 1 - (s + 0.5) / l.stars * 2, rr = Math.sqrt(1 - yy * yy), th = s * 2.399963229728653 + set.random() * 0.3;
                    const dir = [rr * Math.cos(th), yy, rr * Math.sin(th)], spd = l.speed * (0.9 + 0.2 * set.random());
                    for (let d = 0; d < 3; d++) {
                        x[3 * j + d] = at[d];
                        v[3 * j + d] = vel[d] + dir[d] * spd;
                    }
                    set.tag[j] = salt;
                    set.aux[j] = l.burn;
                    set.age[j] = 0;
                    set.s[j] = l.temperature;
                    set.w[j] = l.temperature;
                }
                continue;
            }
            // A star: burns at its temperature (dropping 10 % over its burn), then cools with a 0.25 s time constant.
            const T0 = set.w[i], burn = set.aux[i], age = set.age[i];
            set.s[i] = age < burn ? T0 * (1 - 0.1 * age / burn) : 0.9 * T0 * Math.exp(-(age - burn) / 0.25);
            if (set.s[i] < 800 || x[3 * i + 2] < 0)
                removeParticle(set, i);
        }
        set.t = t;
    }
    return sub;
}
/** Remove particle i, keeping the set packed (the last one moves into its slot). */
export function removeParticle(set, i) {
    const last = --set.count;
    if (i !== last) {
        for (let d = 0; d < 3; d++) {
            set.x[3 * i + d] = set.x[3 * last + d];
            set.v[3 * i + d] = set.v[3 * last + d];
            set.p[3 * i + d] = set.p[3 * last + d];
        }
        for (const a of [set.s, set.tag, set.w, set.age, set.aux])
            a[i] = a[last];
    }
}
/** What an equation reads of the set: count, kinetic energy (J), temperature (K: molecular; the hottest star for pyro), mean x y z, potential energy (J). */
export function particleStats(set) {
    const out = set.stats, n = set.count, m = set.spec.mass ?? defaultMass(set.spec);
    let ke = 0, cx = 0, cy = 0, cz = 0, hot = 0;
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        // A cloth's, rod's or NeDO soft body's particles each carry their own lumped mass.
        ke += (set.cloth ? set.cloth.mass[i] / m : set.rod ? set.rod.mass[i] / m : set.nedo ? set.nedo.mass[i] / m : 1) * (set.v[o] ** 2 + set.v[o + 1] ** 2 + set.v[o + 2] ** 2);
        cx += set.x[o];
        cy += set.x[o + 1];
        cz += set.x[o + 2];
        if (set.s[i] > hot)
            hot = set.s[i];
    }
    out[0] = n;
    out[1] = 0.5 * m * ke;
    out[2] = set.kind === 'molecular' ? temperatureOf(set) : set.kind === 'pyro' ? hot : 0;
    out[3] = n ? cx / n : 0;
    out[4] = n ? cy / n : 0;
    out[5] = n ? cz / n : 0;
    out[6] = set.potential ?? 0;
    return out;
}
/** The recorded state into `out` at `at`: the count, then x y z s tag for every slot (empty slots are zeros). */
export function writeParticles(set, out, at, every = 1, slots = null) {
    // Recorded every n-th slot (`record: { every: n }`): slot k of the frame is the set's slot k·n, or `slots[k]` (a
    // cloth sheet's lattice, world/sim.js recordedSlots).
    const max = slots ? slots.length : Math.ceil(set.max / every);
    let alive = 0;
    if (slots)
        for (const i of slots)
            alive += i < set.count ? 1 : 0;
    out[at] = slots ? alive : Math.ceil(set.count / every);
    const base = at + 1;
    for (let k = 0; k < max; k++) {
        const o = base + 5 * k, i = slots ? slots[k] : k * every;
        if (i < set.count) {
            out[o] = set.x[3 * i];
            out[o + 1] = set.x[3 * i + 1];
            out[o + 2] = set.x[3 * i + 2];
            out[o + 3] = set.s[i];
            out[o + 4] = set.tag[i];
        }
        else
            out.fill(0, o, o + 5);
    }
}
// ---- a star's colour -------------------------------------------------------------------------------------------------
/** CIE 1931 colour matching functions, the multi-lobe Gaussian fit of Wyman, Sloan and Shirley (2013); lambda in nm. */
function cie(l) {
    const g = (x, mu, s1, s2) => { const t = (x - mu) / (x < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
    return [1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2), 0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1), 1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8)];
}
const toSrgb = ([X, Y, Z]) => { const lin = [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.2040 * Y + 1.0570 * Z]; return lin.map(c => Math.max(0, c)); };
const normalise = rgb => { const m = Math.max(...rgb) || 1; return rgb.map(c => c / m); };
const planckCache = new Map();
/** The chromaticity of a black body at T kelvin as sRGB in 0..1 (brightest channel 1): Planck's law integrated against the CIE functions, 380 to 780 nm. */
export function blackbodyRgb(T) {
    const key = Math.round(T / 25) * 25;
    let c = planckCache.get(key);
    if (!c) {
        const xyz = [0, 0, 0], h = 6.62607015e-34, cl = 299792458;
        for (let l = 380; l <= 780; l += 5) {
            const m = l * 1e-9, b = 2 * h * cl * cl / m ** 5 / (Math.exp(h * cl / (m * KB * key)) - 1), f = cie(l);
            for (let d = 0; d < 3; d++)
                xyz[d] += b * f[d];
        }
        c = normalise(toSrgb(xyz));
        planckCache.set(key, c);
    }
    return c;
}
/** The emission lines of each salt (nm), the molecular emitters' strongest bands in a flame (SrCl/SrOH, BaCl, CuCl, the Na D line, CaCl/CaOH, K). */
export const SALT_LINES = Object.freeze({ strontium: [606, 636, 661], barium: [513, 524, 532], copper: [428, 436, 443, 452], sodium: [589], calcium: [554, 593, 618], potassium: [405, 766] });
const lineCache = new Map();
/** The colour of a salt's lines, sRGB in 0..1 (brightest channel 1). */
export function saltRgb(salt) {
    let c = lineCache.get(salt);
    if (!c) {
        const xyz = [0, 0, 0];
        for (const l of SALT_LINES[salt] ?? []) {
            const f = cie(l);
            for (let d = 0; d < 3; d++)
                xyz[d] += f[d];
        }
        c = normalise(toSrgb(xyz));
        lineCache.set(salt, c);
    }
    return c;
}
/**
 * A star's colour and brightness: its salt's lines while it burns hot, mixed with the black body at its temperature
 * (which alone is what a cooling ember shows). { rgb: [r, g, b] 0..1, brightness 0..1 }. Computed, not authored: the
 * same salt at another temperature shifts, and a star with no salt is the black body only.
 */
export function starColor(T, tag) {
    const salt = Object.keys(SALT_INDEX).find(k => SALT_INDEX[k] === tag) ?? 'none', bb = blackbodyRgb(Math.max(800, T));
    const lines = salt !== 'none' ? saltRgb(salt) : null, mix = lines ? Math.max(0, Math.min(1, (T - 1200) / 800)) : 0;
    const rgb = normalise(bb.map((c, d) => c * (1 - mix) + (lines ? lines[d] * mix : 0)));
    // Stefan-Boltzmann, relative to a 2000 K star.
    return { rgb, brightness: Math.min(1, (T / 2000) ** 4) };
}

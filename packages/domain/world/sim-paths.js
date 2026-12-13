/**
 * THE WAYS A PERSON WALKS (docs/formats.md § a person in the scene, "its way"): a map of the floor from the scene's
 * geometry, and the route on it from where a person stands to where it is going, around the furniture. The humanoid
 * harness (sim-humanoid.js) plans each point of a `walk` and the approach to a seat on it, so a routine's points are
 * destinations; a design's build checks each routine on it (`routineProblems`), naming a person sent where it cannot go.
 *
 * The map: every body of the scene that is not a person's and not a sensor, where it is now, cut to what stands between
 * the ankles and the head (WALK.band: a floor slab under the feet and a lamp over the head are not in the way), seen from
 * above, on a grid of WALK.cell; each cell holds its distance to the nearest of them (an exact distance transform). The
 * band is over the ground under each point: the highest heightfield there (the scene's, and a session's `ground` sets,
 * the Matrix's terrain round a walker), else z = 0. So a building on ground 16 m up is in the way, and the terrain
 * itself is not. The map holds every obstacle with WALK.margin round it, and the ends of the ways asked for. A
 * person's centre keeps WALK.body from anything (its half width with its arms' swing); the plan keeps WALK.clear where the floor gives room
 * (an aisle's middle), and goes nearer only where it must (a seat's side). A map is a pure function of the scene and of
 * where its bodies stand, rounded to WALK.cell (and their turn to a degree), so two people who ask for a map of the same
 * room get the same one, and a world restored from a save plans as it did.
 *
 * What moves is not furniture. A vehicle (a unit with no balance aid and no body fixed to the world: a forklift, an AMR)
 * is never in the map, and a loose body (a pallet, a tote, a cart) is in it only once it has stood still WALK.settle
 * seconds: until then each is a moving obstacle, its footprint where it is now, which a plan goes round where it can
 * (WALK.moving times the cost) but may cross (it will have moved on; the harness stands for a vehicle in its way). So the
 * map is made again only when something comes to rest somewhere else, not each time a forklift moves.
 *
 * A floor's route network (its `floor` policy's `network`: walkways, vehicle lanes, crossings) is a cost layer of the
 * map: a step on a walkway costs 1, on open floor WALK.offWay, on a vehicle lane WALK.onLane, except at a crossing.
 *
 * Pure: no DOM, no network, no engine.
 *
 *   walkMap(scene, { pose?, skip?, ground?, around? }) → map
 *                                                  pose(id) → { p, q } | null: where a body is now (default: the scene's);
 *                                                  skip: the ids of movers left out (the moving ones); ground: fixed
 *                                                  bodies beside the scene's (a session's ground sets); around: points
 *                                                  the map holds (a way's ends)
 *   mapFor(scene, pose, t?, { held?, ground?, ends? }) → map
 *                                                  the same, kept while nothing has come to rest elsewhere, the ground
 *                                                  sets are the same (`ground`: { key, bodies }) and the ends asked for
 *                                                  are on it (`key`: which map); its `moving()`: what moves now
 *   groundAt(bodies) → (x, y) → z | null           the highest heightfield of `bodies` at a point
 *   planWalk(map, from, to, { aside? }) → { points } | { error: 'inside' | 'no way', clearance? }
 *                                                  aside: discs [x, y, r] also in the way (people who stand)
 *   clearance(map, [x, y]) → metres to the nearest obstacle
 *   routineProblems(scene) → [{ person, policy, goal, do, at, why }]
 */

import { selfMovingUnits } from './sim-bodies.js';

/** The map's numbers (metres): its cell, the floor band an obstacle must reach into, a person's half width, and the room a plan keeps where it can. */
export const WALK = Object.freeze({ cell: 0.05, band: [0.04, 1.8], body: 0.35, clear: 0.6, margin: 1, maxCells: 4e6, settle: 1, moving: 25, ends: 0.7, offWay: 2, onLane: 6, walkway: 0.6, lane: 1.0, crossing: 1.3 });
const finite = Number.isFinite;
const rotq = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };

/** The bodies that are people's (a unit of bodies with a balance aid): they are not furniture. */
function peopleUnits(scene) {
    return new Set((scene.bodies ?? []).filter(b => b.assist && b.unit).map(b => b.unit));
}
/** A shape's convex pieces in its body's frame ([[x, y, z], …] each), or its triangles for a mesh ({ tris }). */
function piecesOf(sh) {
    const box = (x, y, z) => [-1, 1].flatMap(i => [-1, 1].flatMap(j => [-1, 1].map(k => [i * x, j * y, k * z])));
    const ring = (r, z0, z1, n = 16) => Array.from({ length: n }, (_, i) => [r * Math.cos(2 * Math.PI * i / n), r * Math.sin(2 * Math.PI * i / n)]).flatMap(([x, y]) => [[x, y, z0], [x, y, z1]]);
    if (sh.type === 'box')
        return [box(sh.hx, sh.hy, sh.hz)];
    if (sh.type === 'sphere')
        return [ring(sh.r, -sh.r, sh.r)];
    if (sh.type === 'cylinder')
        return [ring(sh.r, -sh.half, sh.half)];
    if (sh.type === 'capsule')
        return [ring(sh.r, -sh.half - sh.r, sh.half + sh.r)];
    if (sh.type === 'hull')
        return [sh.points];
    if (sh.type === 'hulls')
        return sh.pieces;
    if (sh.type === 'mesh') {
        const v = sh.vertices, ix = sh.indices, at = i => [v[3 * i], v[3 * i + 1], v[3 * i + 2]], tris = [];
        for (let k = 0; k + 2 < ix.length; k += 3)
            tris.push([at(ix[k]), at(ix[k + 1]), at(ix[k + 2])]);
        return [{ tris }];
    }
    // A heightfield is ground: the floor a person walks on, not furniture.
    return [];
}
/** The 2D convex hull of points (Andrew's monotone chain), counter-clockwise. */
function hull2(pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3)
        return p;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], hi = [];
    for (const q of p) {
        while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0)
            lo.pop();
        lo.push(q);
    }
    for (let i = p.length - 1; i >= 0; i--) {
        const q = p[i];
        while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0)
            hi.pop();
        hi.push(q);
    }
    return lo.slice(0, -1).concat(hi.slice(0, -1));
}
/**
 * The units that are vehicles: what moves by itself (sim-bodies.js selfMovingUnits) that is not a person, with no body
 * fixed to the world (an arm on its stand is furniture). A loose case or pallet load placed as a unit is a loose body:
 * in the map once it rests (counted a vehicle, its footprint was a moving obstacle, and a person walking past loose
 * cases planned again every 2 s, swung back and forth and never arrived).
 */
function vehicleUnits(scene) {
    const people = peopleUnits(scene), fixed = new Set((scene.bodies ?? []).filter(b => b.unit && b.type === 'fixed').map(b => b.unit)), moving = selfMovingUnits(scene);
    return new Set([...moving].filter(u => !people.has(u) && !fixed.has(u)));
}
/**
 * The ground under a point: the highest of the heightfields among `bodies` there (each sampled on its two triangles of a
 * cell, as the engine's collider is), or null where none is. A heightfield is placed by its body's `at` and turned by
 * its `rot`. Pure.
 */
export function groundAt(bodies) {
    const fields = (bodies ?? []).filter(b => b?.shape?.type === 'heightfield').map(b => {
        const q = b.rot ?? [0, 0, 0, 1];
        return { sh: b.shape, at: b.at ?? [0, 0, 0], inv: [-q[0], -q[1], -q[2], q[3]], q, turned: Math.hypot(q[0], q[1], q[2]) > 1e-9 };
    });
    if (!fields.length)
        return () => null;
    return (x, y) => {
        let best = null;
        for (const { sh, at, inv, q, turned } of fields) {
            // The point in the field's frame (for a field turned about z, the only turn a ground patch has).
            const l = turned ? rotq(inv, [x - at[0], y - at[1], 0]) : [x - at[0], y - at[1], 0];
            const dx = sh.sx / (sh.nx - 1), dy = sh.sy / (sh.ny - 1), u = (l[0] + sh.sx / 2) / dx, v = (l[1] + sh.sy / 2) / dy;
            if (!(u >= 0 && v >= 0 && u <= sh.nx - 1 && v <= sh.ny - 1))
                continue;
            const i = Math.min(sh.nx - 2, Math.floor(u)), j = Math.min(sh.ny - 2, Math.floor(v)), fu = u - i, fv = v - j, H = (a, c) => sh.heights[c * sh.nx + a];
            // The cell's two triangles, split from its south-west to its north-east corner (row-major from the south-west).
            const h = fu >= fv ? H(i, j) + fu * (H(i + 1, j) - H(i, j)) + fv * (H(i + 1, j + 1) - H(i + 1, j)) : H(i, j) + fv * (H(i, j + 1) - H(i, j)) + fu * (H(i + 1, j + 1) - H(i, j + 1));
            const z = (turned ? rotq(q, [l[0], l[1], h])[2] : h) + at[2];
            if (best === null || z > best)
                best = z;
        }
        return best;
    };
}
/**
 * Where each obstacle is: its footprints (convex polygons, world xy; two points for a piece that stands on edge, as a
 * wall's triangle does) between the ankles and the head over the ground under it (`under(x, y)`, null: z = 0);
 * `only`: these bodies; `extra`: fixed bodies beside the scene's (a session's ground sets).
 */
function footprints(scene, pose, { skip = null, only = null, extra = [], under = () => null } = {}) {
    const people = peopleUnits(scene), out = [], [z0, z1] = WALK.band;
    for (const b of [...(scene.bodies ?? []), ...extra]) {
        if (b.sensor || (b.unit && people.has(b.unit)) || !b.shape || skip?.has(b.id) || (only && !only.has(b.id)))
            continue;
        const at = pose?.(b.id) ?? { p: b.at ?? [0, 0, 0], q: b.rot ?? [0, 0, 0, 1] };
        const world = p => { const r = rotq(at.q, p); return [r[0] + at.p[0], r[1] + at.p[1], r[2] + at.p[2]]; };
        for (const piece of piecesOf(b.shape)) {
            for (const tri of piece.tris ?? [piece]) {
                const w = tri.map(world);
                let lo = Infinity, hi = -Infinity;
                for (const q of w) {
                    const z = q[2] - (under(q[0], q[1]) ?? 0);
                    lo = Math.min(lo, z);
                    hi = Math.max(hi, z);
                }
                if (hi < z0 || lo > z1)
                    continue;
                const poly = hull2(w.map(q => [q[0], q[1]]));
                if (poly.length)
                    out.push(poly);
            }
        }
    }
    return out;
}
const yawOf = ([x, y, z, w]) => Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
/** Far: a cell with no obstacle on its line (a finite stand-in for infinity, so the envelope's arithmetic holds). */
const FAR = 1e20;
/** Each cell's squared distance (cells) to the nearest obstacle cell along one line: Felzenszwalb and Huttenlocher's lower envelope of parabolas. */
function edt1(f, n, d, v, z) {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    const meet = (q, r) => (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r);
    for (let q = 1; q < n; q++) {
        let s = meet(q, v[k]);
        while (s <= z[k]) {
            k--;
            s = meet(q, v[k]);
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
        while (z[k + 1] < q)
            k++;
        d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
}
/** A pose rounded as a map reads it: its place to WALK.cell, and its turn about the vertical to a degree (a tilted body keeps its tilt to a thousandth). */
function snapPose(a) {
    if (!a)
        return null;
    const c = WALK.cell, p = a.p.map(x => Math.round(x / c) * c), [x, y, z, w] = a.q;
    if (Math.hypot(x, y) > 0.05)
        return { p, q: a.q.map(v => Math.round(v * 1000) / 1000) };
    const yaw = Math.round(Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) * 180 / Math.PI) * Math.PI / 180;
    return { p, q: [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)] };
}
const MAPS = new WeakMap();
/** FNV-1a of a text, as hex: which map a way was planned on, the same in every place that steps the scene. */
const digest = text => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h.toString(16); };
/**
 * The map of the scene with its bodies where `pose` has them now, shared by the people of one scene. `t` (s): the scene's
 * time, by which a loose body that has stood still WALK.settle seconds joins the map; without it every loose body is
 * where it stands. `held`: the bodies someone holds (they go where their holder goes, never furniture). Vehicles are
 * never in it: they, the loose bodies still moving and the held ones are its `moving(mine?)` footprints (`mine`: the
 * asker's own, left out).
 */
export function mapFor(scene, pose, t, { held: holding = null, ground = null, ends = null } = {}) {
    let held = MAPS.get(scene);
    if (!held) {
        const people = peopleUnits(scene), vehicles = vehicleUnits(scene), mover = b => !b.sensor && b.shape && b.type !== 'fixed' && !(b.unit && people.has(b.unit));
        held = {
            movers: (scene.bodies ?? []).filter(b => mover(b) && !(b.unit && vehicles.has(b.unit))).map(b => b.id),
            vehicles: (scene.bodies ?? []).filter(b => mover(b) && b.unit && vehicles.has(b.unit)).map(b => b.id),
            seen: new Map(), key: null, map: null,
        };
        MAPS.set(scene, held);
    }
    const parts = [], moving = new Set(held.vehicles);
    for (const id of held.movers) {
        // A body that has moved 10 cm or turned 3 degrees from where it was seen to stand is moving (a settling pallet's
        // millimetres are not a move); it is seen standing again where it is.
        const raw = pose(id), was = held.seen.get(id);
        if (!was || !raw || !was.raw || Math.hypot(raw.p[0] - was.raw.p[0], raw.p[1] - was.raw.p[1]) > 0.1 || Math.abs(yawOf(raw.q) - yawOf(was.raw.q)) > 0.05) {
            const a = snapPose(raw);
            held.seen.set(id, { raw, k: a ? `${a.p.join(',')}|${a.q.join(',')}` : '-', since: t ?? -Infinity });
        }
        const k = held.seen.get(id).k;
        const since = held.seen.get(id).since;
        if (!holding?.has(id) && (t === undefined || t - since >= WALK.settle))
            parts.push(`${id}@${k}`);
        else
            moving.add(id);
    }
    // A session's ground sets (the Matrix's terrain and buildings round a walker) make a map of their own, round the
    // ends asked for on them. The ends a map holds: a way's start and end off the map (the open floor beyond its edge
    // was taken as straight, and a walker 300 m off was sent to the map's edge first), each once, to the metre.
    const gkey = ground?.key ?? '';
    if (gkey !== held.groundKey) {
        held.groundKey = gkey;
        held.around = [];
    }
    const build = () => {
        const key = `${parts.join(';')}|${gkey}|${held.around.map(e => e.join(',')).join(';')}`;
        if (key !== held.key) {
            held.key = key;
            held.map = { ...walkMap(scene, { pose, skip: new Set([...held.vehicles, ...held.movers.filter(id => moving.has(id))]), ground: ground?.bodies ?? [], around: held.around }), key: digest(key) };
        }
    };
    build();
    const off = (ends ?? []).filter(e => !holds(held.map, e));
    if (off.length) {
        held.around.push(...off.map(e => [Math.round(e[0]), Math.round(e[1])]));
        build();
    }
    // What moves, once a step of the scene (the people of a scene ask for it in the same frame): each vehicle, and each
    // loose body, one outline.
    if (held.movingAt !== t || t === undefined) {
        held.movingAt = t;
        const unitOf = new Map((scene.bodies ?? []).map(b => [b.id, b.unit ?? b.id])), groups = new Map();
        for (const id of moving)
            (groups.get(unitOf.get(id)) ?? groups.set(unitOf.get(id), []).get(unitOf.get(id))).push(id);
        held.moving = [...groups.values()].map(ids => ({ ids, poly: hull2(footprints(scene, pose, { only: new Set(ids) }).flat()) })).filter(x => x.poly.length);
        // Each person, a disc of 45 cm (its arms as it works) at its balance aid's body (its pelvis): a way does not pass
        // through anyone, except where it starts or ends beside them.
        held.persons = [];
        for (const b of (held.people ??= (scene.bodies ?? []).filter(b => b.assist && b.unit))) {
            const a = pose(b.id);
            if (a)
                held.persons.push({ ids: [b.id], poly: Array.from({ length: 8 }, (_, i) => [a.p[0] + 0.45 * Math.cos(Math.PI * i / 4), a.p[1] + 0.45 * Math.sin(Math.PI * i / 4)]) });
        }
    }
    const all = held.moving, persons = held.persons;
    const other = mine => x => !x.ids.some(id => mine.includes(id));
    return { ...held.map, moving: (mine = []) => [...all, ...persons].filter(other(mine)).map(x => x.poly), people: (mine = []) => persons.filter(other(mine)).map(x => x.poly) };
}
/**
 * A map of the floor (see the top). `pose(id)`: where a body is now; `skip`: the bodies left out of it (what moves);
 * `ground`: fixed bodies beside the scene's (a session's ground sets: their heightfields are ground, the rest in the
 * way); `around`: points the map holds besides its obstacles ([x, y] each: a way's ends).
 */
export function walkMap(scene, { pose = null, skip = null, ground = [], around = [] } = {}) {
    const snap = pose ? id => snapPose(pose(id)) : null;
    const under = groundAt([...(scene.bodies ?? []), ...ground]);
    const polys = footprints(scene, snap, { skip, extra: ground, under });
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    const grow = q => { lo = [Math.min(lo[0], q[0]), Math.min(lo[1], q[1])]; hi = [Math.max(hi[0], q[0]), Math.max(hi[1], q[1])]; };
    for (const poly of polys)
        poly.forEach(grow);
    for (const q of around)
        grow(q);
    if (!finite(lo[0]))
        lo = hi = [0, 0];
    let cell = WALK.cell;
    const span = [hi[0] - lo[0] + 2 * WALK.margin, hi[1] - lo[1] + 2 * WALK.margin];
    while ((span[0] / cell) * (span[1] / cell) > WALK.maxCells)
        cell *= 2;
    const x0 = Math.floor((lo[0] - WALK.margin) / cell) * cell, y0 = Math.floor((lo[1] - WALK.margin) / cell) * cell;
    const nx = Math.ceil(span[0] / cell) + 1, ny = Math.ceil(span[1] / cell) + 1, f = new Float64Array(nx * ny).fill(FAR);
    // Each footprint's cells (a cell's centre inside it, or the polygon too thin to hold one: its points' cells).
    for (const poly of polys) {
        let a = [Infinity, Infinity], b = [-Infinity, -Infinity];
        for (const q of poly) {
            a = [Math.min(a[0], q[0]), Math.min(a[1], q[1])];
            b = [Math.max(b[0], q[0]), Math.max(b[1], q[1])];
        }
        const i0 = Math.max(0, Math.floor((a[0] - x0) / cell)), i1 = Math.min(nx - 1, Math.ceil((b[0] - x0) / cell)), j0 = Math.max(0, Math.floor((a[1] - y0) / cell)), j1 = Math.min(ny - 1, Math.ceil((b[1] - y0) / cell));
        let any = false;
        for (let j = j0; j <= j1; j++)
            for (let i = i0; i <= i1; i++) {
                const cx = x0 + i * cell, cy = y0 + j * cell;
                let inside = poly.length >= 3;
                for (let k = 0; inside && k < poly.length; k++) {
                    const p = poly[k], q = poly[(k + 1) % poly.length];
                    if ((q[0] - p[0]) * (cy - p[1]) - (q[1] - p[1]) * (cx - p[0]) < 0)
                        inside = false;
                }
                if (inside) {
                    f[j * nx + i] = 0;
                    any = true;
                }
            }
        // Too thin to hold a cell's centre (a wall's triangle seen from above is a line): the cells along its edges.
        if (!any)
            for (let k = 0; k < poly.length; k++) {
                const p = poly[k], q = poly[(k + 1) % poly.length], n = Math.max(1, Math.ceil(2 * Math.hypot(q[0] - p[0], q[1] - p[1]) / cell));
                for (let t = 0; t <= n; t++) {
                    const i = Math.round((p[0] + (q[0] - p[0]) * t / n - x0) / cell), j = Math.round((p[1] + (q[1] - p[1]) * t / n - y0) / cell);
                    if (i >= 0 && i < nx && j >= 0 && j < ny)
                        f[j * nx + i] = 0;
                }
            }
    }
    // The exact distance of each cell to the nearest obstacle cell: rows, then columns.
    const n = Math.max(nx, ny), line = new Float64Array(n), out = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++)
            line[i] = f[j * nx + i];
        edt1(line, nx, out, v, z);
        for (let i = 0; i < nx; i++)
            f[j * nx + i] = out[i];
    }
    const dist = new Float32Array(nx * ny);
    for (let i = 0; i < nx; i++) {
        for (let j = 0; j < ny; j++)
            line[j] = f[j * nx + i];
        edt1(line, ny, out, v, z);
        for (let j = 0; j < ny; j++)
            dist[j * nx + i] = out[j] >= FAR / 2 ? 1e3 : Math.sqrt(out[j]) * cell;
    }
    return { x0, y0, cell, nx, ny, dist, cost: wayLayer(scene, { x0, y0, cell, nx, ny }) };
}
/**
 * The floor's route network as a cost on each cell (null when the scene has none): WALK.offWay on open floor, 1 within
 * WALK.walkway of a walkway, WALK.onLane within WALK.lane of a vehicle lane, and 1 again within WALK.crossing of a
 * crossing. A person keeps to the walkways and crosses a lane where it is marked.
 */
function wayLayer(scene, g) {
    const net = (scene.policies ?? []).find(p => p.kind === 'floor' && p.network)?.network;
    if (!net?.nodes?.length)
        return null;
    const at = new Map(net.nodes.map(n => [n.id, n.at])), cost = new Float32Array(g.nx * g.ny).fill(WALK.offWay);
    const stamp = (a, b, r, v) => {
        const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.ceil((Math.max(a[0], b[0]) + r - g.x0) / g.cell));
        const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.ceil((Math.max(a[1], b[1]) + r - g.y0) / g.cell));
        const d = [b[0] - a[0], b[1] - a[1]], l2 = d[0] * d[0] + d[1] * d[1] || 1e-12;
        for (let j = j0; j <= j1; j++)
            for (let i = i0; i <= i1; i++) {
                const x = g.x0 + i * g.cell, y = g.y0 + j * g.cell, u = Math.max(0, Math.min(1, ((x - a[0]) * d[0] + (y - a[1]) * d[1]) / l2));
                if (Math.hypot(x - a[0] - u * d[0], y - a[1] - u * d[1]) <= r)
                    cost[j * g.nx + i] = v;
            }
    };
    const lanes = (net.lanes ?? []).filter(l => at.has(l.a) && at.has(l.b));
    for (const l of lanes.filter(l => (l.for ?? 'vehicles') === 'vehicles'))
        stamp(at.get(l.a), at.get(l.b), WALK.lane, WALK.onLane);
    for (const l of lanes.filter(l => l.for === 'people' || l.for === 'shared'))
        stamp(at.get(l.a), at.get(l.b), WALK.walkway, 1);
    for (const n of net.nodes.filter(n => n.kind === 'crossing'))
        stamp(n.at, n.at, WALK.crossing, 1);
    return cost;
}
/** Whether the map holds a point with half its margin to spare. */
const holds = (m, [x, y]) => x >= m.x0 + WALK.margin / 2 && y >= m.y0 + WALK.margin / 2 && x <= m.x0 + (m.nx - 1) * m.cell - WALK.margin / 2 && y <= m.y0 + (m.ny - 1) * m.cell - WALK.margin / 2;
const cellOf = (m, [x, y]) => [Math.round((x - m.x0) / m.cell), Math.round((y - m.y0) / m.cell)];
/** How far (m) the point is from the nearest obstacle. Off the map is open floor: the map holds every obstacle with WALK.margin round them. */
export function clearance(m, p) {
    const [i, j] = cellOf(m, p);
    return i >= 0 && i < m.nx && j >= 0 && j < m.ny ? m.dist[j * m.nx + i] : 1e3;
}
/** The point of the map nearest `p` (itself when on it): beyond the map's edge the floor is open, so the way there is straight. */
const onMap = (m, [x, y]) => [Math.min(m.x0 + (m.nx - 1) * m.cell, Math.max(m.x0, x)), Math.min(m.y0 + (m.ny - 1) * m.cell, Math.max(m.y0, y))];
/** How far `p` is outside a convex polygon (0 inside it; counter-clockwise, as hull2 makes them). */
function outside(poly, p) {
    if (poly.length < 3)
        return Math.min(...poly.map(q => Math.hypot(q[0] - p[0], q[1] - p[1])));
    let inside = true, best = Infinity;
    for (let k = 0; k < poly.length; k++) {
        const a = poly[k], b = poly[(k + 1) % poly.length], d = [b[0] - a[0], b[1] - a[1]], l2 = d[0] * d[0] + d[1] * d[1] || 1e-12;
        if (d[0] * (p[1] - a[1]) - d[1] * (p[0] - a[0]) < 0)
            inside = false;
        const u = Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2));
        best = Math.min(best, Math.hypot(p[0] - a[0] - u * d[0], p[1] - a[1] - u * d[1]));
    }
    return inside ? 0 : best;
}
/** The cost of stepping onto a cell of clearance `d`: more the nearer it is to something (under WALK.clear). */
const stepCost = d => (d >= WALK.clear ? 1 : 1 + 6 * ((WALK.clear - d) / WALK.clear) ** 2);
/**
 * The way from `from` to `to` ([x, y], metres): → { points } (from its start to `to`, each a corner of the way, the
 * last `to` itself), or { error: 'inside' } when `to` is within WALK.body of something (in furniture: no one stands
 * there), or { error: 'no way' }. A start within WALK.body of something (a person rising beside a desk) walks out of it
 * first, the shortest way.
 */
export function planWalk(m, from, to, { aside = [], mine = [], soft = false } = {}) {
    const { nx, ny, dist, cost } = m, [si, sj] = cellOf(m, onMap(m, from)), [gi, gj] = cellOf(m, onMap(m, to));
    const inMap = (i, j) => i >= 0 && i < nx && j >= 0 && j < ny;
    if (dist[gj * nx + gi] < WALK.body)
        return { error: 'inside', clearance: dist[gj * nx + gi] };
    // What moves now (its footprint grown by a person's half width) costs WALK.moving a step; a person standing aside
    // is in the way. Both are cells of their own, so the map itself is not made again.
    const near = new Map(), mark = (poly, v, except = null) => {
        let a = [Infinity, Infinity], b = [-Infinity, -Infinity];
        for (const q of poly) { a = [Math.min(a[0], q[0]), Math.min(a[1], q[1])]; b = [Math.max(b[0], q[0]), Math.max(b[1], q[1])]; }
        const r = WALK.body, i0 = Math.max(0, Math.floor((a[0] - r - m.x0) / m.cell)), i1 = Math.min(nx - 1, Math.ceil((b[0] + r - m.x0) / m.cell));
        const j0 = Math.max(0, Math.floor((a[1] - r - m.y0) / m.cell)), j1 = Math.min(ny - 1, Math.ceil((b[1] + r - m.y0) / m.cell));
        for (let j = j0; j <= j1; j++)
            for (let i = i0; i <= i1; i++)
                if (outside(poly, [m.x0 + i * m.cell, m.y0 + j * m.cell]) <= r)
                    near.set(j * nx + i, Math.max(near.get(j * nx + i) ?? 0, except?.(m.x0 + i * m.cell, m.y0 + j * m.cell) ? WALK.moving : v));
    };
    // What moves (a vehicle, parked or not, a loose body) and the people are not walked through: hard obstacles, but for
    // the cells within WALK.ends of where the way starts or ends, which cost WALK.moving a step (a driver off its seat
    // beside its forklift leaves it, a place beside someone at work is still reached). Only when that leaves no way are
    // they walked past at that cost (two people meeting in a lane squeeze by): a way is never refused for what moves. Once a person within a metre of either end
    // was dropped whole, and a technician walking to its break brushed the supervisor standing at the hub beside it; a
    // driver off its forklift, the forklift only dear, walked into its chassis.
    const ends = [from, to], nearEnd = (x, y) => ends.some(e => Math.hypot(x - e[0], y - e[1]) < WALK.ends);
    for (const poly of m.moving?.(mine) ?? [])
        mark(poly, soft ? WALK.moving : Infinity, nearEnd);
    for (const poly of m.people?.(mine) ?? [])
        mark(poly, soft ? WALK.moving : Infinity, nearEnd);
    for (const [x, y, r] of aside)
        mark(Array.from({ length: 12 }, (_, i) => [x + r * Math.cos(Math.PI * i / 6), y + r * Math.sin(Math.PI * i / 6)]), Infinity);
    const N = nx * ny, g = new Float64Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
    const start = sj * nx + si, goal = gj * nx + gi, escape = dist[start] < WALK.body ? 0.6 / m.cell : 0;
    // A binary heap of [f, cell].
    const heapF = [], heapC = [];
    const push = (fv, c) => { let k = heapF.length; heapF.push(fv); heapC.push(c); while (k > 0) { const p = (k - 1) >> 1; if (heapF[p] <= fv) break; heapF[k] = heapF[p]; heapC[k] = heapC[p]; k = p; } heapF[k] = fv; heapC[k] = c; };
    const pop = () => { const top = heapC[0], lf = heapF.pop(), lc = heapC.pop(); if (heapF.length) { let k = 0; for (;;) { const a = 2 * k + 1, b = a + 1; let s = k, sf = lf; if (a < heapF.length && heapF[a] < sf) { s = a; sf = heapF[a]; } if (b < heapF.length && heapF[b] < sf) { s = b; sf = heapF[b]; } if (s === k) break; heapF[k] = heapF[s]; heapC[k] = heapC[s]; k = s; } heapF[k] = lf; heapC[k] = lc; } return top; };
    const h = c => { const dx = Math.abs((c % nx) - gi), dy = Math.abs(Math.floor(c / nx) - gj); return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy); };
    const steps = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    g[start] = 0;
    push(h(start), start);
    while (heapF.length) {
        const c = pop();
        if (closed[c])
            continue;
        if (c === goal)
            break;
        closed[c] = 1;
        const ci = c % nx, cj = (c - ci) / nx;
        for (const [di, dj, w] of steps) {
            const i = ci + di, j = cj + dj;
            if (!inMap(i, j))
                continue;
            const k = j * nx + i, d = dist[k], by = near.get(k) ?? 1;
            // Too near something: only on the way out from a start that is (within `escape` cells of it).
            if ((d < WALK.body || by === Infinity) && !(escape && Math.hypot(i - si, j - sj) <= escape && d >= dist[c]))
                continue;
            const ng = g[c] + w * stepCost(d) * (cost ? cost[k] : 1) * (by === Infinity ? 1 : by);
            if (ng < g[k]) {
                g[k] = ng;
                came[k] = c;
                push(ng + h(k), k);
            }
        }
    }
    if (came[goal] === -1 && goal !== start)
        return soft ? { error: 'no way' } : planWalk(m, from, to, { aside, mine, soft: true });
    const cells = [];
    for (let c = goal; c !== -1; c = came[c])
        cells.push(c);
    cells.reverse();
    const xy = c => [m.x0 + (c % nx) * m.cell, m.y0 + Math.floor(c / nx) * m.cell], off = p => clearance(m, p) === 1e3 && (p[0] !== onMap(m, p)[0] || p[1] !== onMap(m, p)[1]);
    // A start or an end beyond the map's edge goes straight to it from the edge.
    const weight = k => (cost ? cost[k] : 1) * Math.min(1e6, near.get(k) ?? 1);
    const inner = corners(m, cells, weight).map(xy), mid = inner.slice(1, -1);
    return { points: [[from[0], from[1]], ...(off(from) ? [inner[0]] : []), ...mid, ...(off(to) ? [inner.at(-1)] : []), [to[0], to[1]]] };
}
/**
 * The corners of a way of cells: each straight run as long as the floor along it keeps the room the cells it skips had
 * (at least the least of them, up to WALK.clear), so a straightened way goes no nearer to anything than its cells did;
 * and over no cell that costs more (`weight`: a vehicle lane, what moves) than the dearest it skips, so it crosses a lane
 * where its cells did.
 */
function corners(m, cells, weight = () => 1) {
    const { nx, dist } = m, at = c => [c % nx, Math.floor(c / nx)];
    const sight = (a, b, need, dear) => {
        const [ai, aj] = at(a), [bi, bj] = at(b), n = Math.max(Math.abs(bi - ai), Math.abs(bj - aj)) * 2;
        for (let s = 1; s < n; s++) {
            const i = Math.round(ai + (bi - ai) * s / n), j = Math.round(aj + (bj - aj) * s / n);
            if (dist[j * nx + i] < need || weight(j * nx + i) > dear)
                return false;
        }
        return true;
    };
    const out = [cells[0]];
    let i = 0;
    while (i < cells.length - 1) {
        let j = i + 1, least = Math.min(WALK.clear, dist[cells[j]]), dear = Math.max(weight(cells[i]), weight(cells[j]));
        while (j + 1 < cells.length) {
            const next = Math.min(least, dist[cells[j + 1]]), dearer = Math.max(dear, weight(cells[j + 1]));
            if (!sight(cells[i], cells[j + 1], Math.max(WALK.body, next - m.cell / 2), dearer))
                break;
            least = next;
            dear = dearer;
            j++;
        }
        out.push(cells[j]);
        i = j;
    }
    return out;
}

/**
 * Each humanoid routine's goals checked on the scene's map from where its person starts (docs/formats.md § a person in
 * the scene, "a check when it is built"): a walk's points and the place in front of a seat, each a place it stands and
 * reaches from the one before (round again to its first goal when it repeats). → [{ person, policy, goal (its index in
 * the routine), do, at: [x, y], why: 'inside' | 'no way' }]; [] when every one is reachable. `seatApproach(goal, unit)`:
 * where a sitter stands before it backs onto the seat ({ pre, stand }, sim-humanoid.js).
 */
export function routineProblems(scene, { seatApproach, startOf }) {
    // Vehicles are not furniture (they move away): a routine is checked round what stands.
    const vehicles = vehicleUnits(scene), map = walkMap(scene, { skip: new Set((scene.bodies ?? []).filter(b => b.unit && vehicles.has(b.unit)).map(b => b.id)) }), out = [];
    for (const p of scene.policies ?? []) {
        if (p.kind !== 'humanoid' || !Array.isArray(p.routine) || !p.routine.length)
            continue;
        let here = startOf(p.unit);
        if (!here)
            continue;
        const goals = p.routine.map((g, i) => ({ g, i }));
        const visit = (from, g, i) => {
            const targets = g.do === 'walk' ? g.route : g.do === 'sit' ? [seatApproach(g, p.unit).pre] : [];
            for (const to of targets) {
                const r = planWalk(map, from, to);
                if (r.error) {
                    out.push({ person: p.unit, policy: p.id, goal: i, do: g.do, at: [to[0], to[1]], why: r.error });
                    return null;
                }
                from = to;
            }
            return g.do === 'sit' ? seatApproach(g, p.unit).stand : from;
        };
        for (const { g, i } of goals) {
            const next = visit(here, g, i);
            if (!next)
                break;
            here = next;
        }
        // A routine that repeats walks from its last place to its first goal again.
        if (p.repeat && out.every(x => x.policy !== p.id))
            visit(here, p.routine[0], 0);
    }
    return out;
}

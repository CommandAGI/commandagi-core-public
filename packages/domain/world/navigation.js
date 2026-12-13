/**
 * NAVIGATION ON A FACTORY FLOOR (docs/g1.md § navigation): a map of where a robot may stand, a path through it, and a
 * local map of what its lidar sees now.
 *
 * - The map (`floorMap`): an occupancy grid of the floor from the scene's fixed bodies (the factory as it was built:
 *   what the robot knows before it moves, as a map it was given), each body's footprint where it rises between
 *   `clear_m` and `head_m` above the floor; the bodies a robot walks on (`walkable`: a ramp, a platform) and nothing
 *   else are left out. Keep-out zones (`keepout`: polygons, a machine's envelope, a safety zone) are blocked whatever
 *   stands there. Every blocked cell grows by the robot's radius, so a path's cells are where its centre may go.
 * - The path (`planPath`): A* over the grid's eight neighbours, its cost the distance plus a penalty near what is
 *   blocked, then cut to the corners a straight line between which crosses no blocked cell.
 * - What it senses (`createLocalMap`): each lidar return between `clear_m` and `head_m` above the floor, off the
 *   walkable bodies, marks its cell for `memory_s`; a cell seen free again is cleared. People, forklifts, AMRs and a
 *   closed door are such returns: the planner goes round them, or waits while there is no way.
 *
 * Pure: no DOM, no network, no engine. Metres, z up; a pose is { x, y, yaw }.
 */
const finite = Number.isFinite;
/** The numbers a map is made with: cell (m), the robot's radius (m), the heights an obstacle is between (m above the
 *  floor), the extra cost of a cell near an obstacle and how near (m), how long a lidar return is remembered (s). */
export const NAV = Object.freeze({ cell: 0.1, radius: 0.32, clear_m: 0.06, head_m: 1.9, near_m: 0.35, near_cost: 4, memory_s: 2 });

const rot = (q, [x, y, z]) => { const [a, b, c, w] = q, tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x); return [x + w * tx + b * tz - c * ty, y + w * ty + c * tx - a * tz, z + w * tz + a * ty - b * tx]; };
/** The corners of a body's shape in the world (m): its hull's points, a box's eight, a cylinder's or a sphere's box. */
function bodyPoints(b) {
    const sh = b.shape, q = b.rot ?? [0, 0, 0, 1], at = b.at;
    let local;
    if (sh.type === 'box')
        local = [-1, 1].flatMap(i => [-1, 1].flatMap(j => [-1, 1].map(k => [i * sh.hx, j * sh.hy, k * sh.hz])));
    else if (sh.type === 'hull')
        local = sh.points;
    else if (sh.type === 'hulls')
        local = sh.pieces.flat();
    else if (sh.type === 'mesh') {
        local = [];
        for (let i = 0; i < sh.vertices.length; i += 3)
            local.push([sh.vertices[i], sh.vertices[i + 1], sh.vertices[i + 2]]);
    }
    else if (sh.type === 'sphere')
        local = [-1, 1].flatMap(i => [-1, 1].flatMap(j => [-1, 1].map(k => [i * sh.r, j * sh.r, k * sh.r])));
    else if (sh.type === 'capsule' || sh.type === 'cylinder') {
        const h = sh.half + (sh.type === 'capsule' ? sh.r : 0);
        local = [-1, 1].flatMap(i => [-1, 1].flatMap(j => [-1, 1].map(k => [i * sh.r, j * sh.r, k * h])));
    }
    else
        return [];
    return local.map(p => rot(q, p).map((v, i) => v + at[i]));
}
/** Whether point (x, y) is inside polygon `poly` ([[x, y], …]). */
export function inside(poly, x, y) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi)
            c = !c;
    }
    return c;
}
/** The convex hull (in xy) of points, as a polygon. */
function hull2(points) {
    const p = [...points].map(v => [v[0], v[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3)
        return p;
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], up = [];
    for (const v of p) {
        while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], v) <= 0)
            lo.pop();
        lo.push(v);
    }
    for (const v of p.reverse()) {
        while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], v) <= 0)
            up.pop();
        up.push(v);
    }
    return [...lo.slice(0, -1), ...up.slice(0, -1)];
}

/**
 * The floor's map. `scene`: its bodies (fixed ones only are the map); `walkable`: ids of bodies the robot walks on;
 * `keepout`: [{ id?, polygon: [[x, y], …] }]; `bounds`: [[x0, y0], [x1, y1]] (else the fixed bodies' extent and a
 * margin). → { cell, x0, y0, nx, ny, blocked: Uint8Array (1 an obstacle, 2 keep-out, 3 within the radius of either),
 * cost: Float32Array, walkable: [{ id, polygon }], keepout, index(x, y), centre(i, j) }.
 */
export function floorMap(scene, { walkable = [], keepout = [], bounds = null, ...opts } = {}) {
    const N = { ...NAV, ...opts }, fixed = (scene.bodies ?? []).filter(b => b.type === 'fixed' && !b.sensor);
    const walk = new Set(walkable), feet = [];
    for (const b of fixed) {
        const pts = bodyPoints(b);
        if (!pts.length)
            continue;
        const z0 = Math.min(...pts.map(p => p[2])), z1 = Math.max(...pts.map(p => p[2]));
        feet.push({ id: b.id, polygon: hull2(pts), z0, z1, walk: walk.has(b.id) });
    }
    let [[x0, y0], [x1, y1]] = bounds ?? [[Infinity, Infinity], [-Infinity, -Infinity]];
    if (!bounds) {
        for (const f of feet.filter(f => f.z1 > N.clear_m && !(f.z1 - f.z0 < 0.2 && f.z1 < N.clear_m)))
            for (const [x, y] of f.polygon) {
                x0 = Math.min(x0, x);
                y0 = Math.min(y0, y);
                x1 = Math.max(x1, x);
                y1 = Math.max(y1, y);
            }
        if (!finite(x0))
            [x0, y0, x1, y1] = [-10, -10, 10, 10];
        x0 -= 1, y0 -= 1, x1 += 1, y1 += 1;
    }
    const cell = N.cell, nx = Math.ceil((x1 - x0) / cell), ny = Math.ceil((y1 - y0) / cell);
    if (nx * ny > 4e6)
        throw Error(`navigation: a map of ${nx} x ${ny} cells is too big; give bounds or a larger cell`);
    const blocked = new Uint8Array(nx * ny), centre = (i, j) => [x0 + (i + 0.5) * cell, y0 + (j + 0.5) * cell];
    const mark = (poly, v) => {
        const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
        const i0 = Math.max(0, Math.floor((Math.min(...xs) - x0) / cell)), i1 = Math.min(nx - 1, Math.floor((Math.max(...xs) - x0) / cell));
        const j0 = Math.max(0, Math.floor((Math.min(...ys) - y0) / cell)), j1 = Math.min(ny - 1, Math.floor((Math.max(...ys) - y0) / cell));
        for (let j = j0; j <= j1; j++)
            for (let i = i0; i <= i1; i++) {
                const [cx, cy] = centre(i, j);
                if (inside(poly, cx, cy))
                    blocked[j * nx + i] = Math.max(blocked[j * nx + i], v);
            }
    };
    // The floor itself (a body whose top is at the floor) and the walkable bodies are no obstacle.
    for (const f of feet)
        if (!f.walk && f.z1 > N.clear_m && f.z0 < N.head_m)
            mark(f.polygon, 1);
    for (const k of keepout)
        mark(k.polygon, 2);
    // Every blocked cell grows by the robot's radius; the cost rises near it.
    const near = Math.ceil((N.radius + N.near_m) / cell), cost = new Float32Array(nx * ny).fill(1), out = Uint8Array.from(blocked);
    for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
            if (!blocked[j * nx + i])
                continue;
            for (let dj = -near; dj <= near; dj++)
                for (let di = -near; di <= near; di++) {
                    const a = i + di, b = j + dj;
                    if (a < 0 || b < 0 || a >= nx || b >= ny)
                        continue;
                    const d = Math.hypot(di, dj) * cell, k = b * nx + a;
                    if (d <= N.radius && !out[k])
                        out[k] = 3;
                    else if (d <= N.radius + N.near_m)
                        cost[k] = Math.max(cost[k], 1 + N.near_cost * (1 - (d - N.radius) / N.near_m));
                }
        }
    return {
        cell, x0, y0, nx, ny, blocked: out, cost, options: N, keepout,
        walkable: feet.filter(f => f.walk).map(f => ({ id: f.id, polygon: f.polygon, z0: f.z0, z1: f.z1 })),
        index(x, y) { const i = Math.floor((x - x0) / cell), j = Math.floor((y - y0) / cell); return i < 0 || j < 0 || i >= nx || j >= ny ? -1 : j * nx + i; },
        centre,
    };
}
/** Whether the robot's centre may stand at (x, y): on the map, and no obstacle, keep-out or sensed return near it. */
export const freeAt = (map, x, y, local = null) => { const k = map.index(x, y); return k >= 0 && !map.blocked[k] && !(local && local.blocked(k)); };
/** The keep-out zone (its id, or its index) a point is in, or null. */
export function keepoutAt(map, x, y) {
    const z = map.keepout.findIndex(k => inside(k.polygon, x, y));
    return z < 0 ? null : (map.keepout[z].id ?? z);
}

/**
 * A path from `from` to `to` ([x, y], m) on the map, round what the local map senses: A* over eight neighbours, then
 * the corners a straight line between which crosses no blocked cell. A start inside an obstacle's radius moves to
 * its nearest free cell first. → [[x, y], …] from the start to the goal, or null when there is no way.
 */
export function planPath(map, from, to, local = null) {
    const { nx, ny, cell } = map, block = k => map.blocked[k] || (local && local.blocked(k));
    const nearestFree = ([x, y]) => {
        let k = map.index(x, y);
        if (k >= 0 && !block(k))
            return k;
        const i0 = Math.floor((x - map.x0) / cell), j0 = Math.floor((y - map.y0) / cell);
        for (let r = 1; r < 12; r++)
            for (let dj = -r; dj <= r; dj++)
                for (let di = -r; di <= r; di++) {
                    if (Math.max(Math.abs(di), Math.abs(dj)) !== r)
                        continue;
                    const i = i0 + di, j = j0 + dj;
                    if (i >= 0 && j >= 0 && i < nx && j < ny && !block(j * nx + i))
                        return j * nx + i;
                }
        return -1;
    };
    const s = nearestFree(from), g = nearestFree(to);
    if (s < 0 || g < 0)
        return null;
    const gi = g % nx, gj = Math.floor(g / nx), h = k => Math.hypot(k % nx - gi, Math.floor(k / nx) - gj);
    const best = new Float64Array(nx * ny).fill(Infinity), prev = new Int32Array(nx * ny).fill(-1), done = new Uint8Array(nx * ny);
    // A binary heap of [f, k].
    const heap = [];
    const push = (f, k) => { heap.push([f, k]); let i = heap.length - 1; while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0])
            break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
    } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
            const l = 2 * i + 1, r = l + 1;
            let m = i;
            if (l < heap.length && heap[l][0] < heap[m][0])
                m = l;
            if (r < heap.length && heap[r][0] < heap[m][0])
                m = r;
            if (m === i)
                break;
            [heap[m], heap[i]] = [heap[i], heap[m]];
            i = m;
        }
    } return top; };
    best[s] = 0;
    push(h(s), s);
    const steps = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    while (heap.length) {
        const [, k] = pop();
        if (done[k])
            continue;
        done[k] = 1;
        if (k === g)
            break;
        const i = k % nx, j = Math.floor(k / nx);
        for (const [di, dj, d] of steps) {
            const a = i + di, b = j + dj;
            if (a < 0 || b < 0 || a >= nx || b >= ny)
                continue;
            const n = b * nx + a;
            if (done[n] || block(n))
                continue;
            // No corner cut between two blocked cells.
            if (di && dj && (block(j * nx + a) || block(b * nx + i)))
                continue;
            const c = best[k] + d * map.cost[n];
            if (c < best[n]) {
                best[n] = c;
                prev[n] = k;
                push(c + h(n), n);
            }
        }
    }
    if (!done[g])
        return null;
    const cells = [];
    for (let k = g; k >= 0; k = prev[k])
        cells.push(k);
    cells.reverse();
    const pts = cells.map(k => map.centre(k % nx, Math.floor(k / nx)));
    pts[0] = [from[0], from[1]];
    pts[pts.length - 1] = [to[0], to[1]];
    // The corners: from each kept point, the farthest later point it sees in a straight line.
    const sees = (a, b) => { const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (cell / 2)); for (let t = 1; t < n; t++) {
        const k = map.index(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n);
        if (k < 0 || block(k))
            return false;
    } return true; };
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1;) {
        let j = pts.length - 1;
        while (j > i + 1 && !sees(pts[i], pts[j]))
            j--;
        out.push(pts[j]);
        i = j;
    }
    return out;
}

/**
 * What the robot's lidar has seen lately, on the map's grid. `add(t, pose, scan)`: a scan ({ angles, elevations,
 * ranges (m, null for none), level_az?, level_el? (each ray levelled by the body's attitude), height_m? }) taken at the robot's pose ({ x, y, yaw }) from `height_m` above its
 * floor: each return's point, if it stands between clear_m and head_m above the floor and off every walkable body,
 * marks its cell (grown by the radius) until `memory_s` after it was last seen; each ray's free cells before its
 * return are cleared. `blocked(k)` is whether cell k is marked now; `points` the returns of the last scan.
 */
export function createLocalMap(map, { height_m = 1.25 } = {}) {
    const { nx, ny, cell, options: N } = map, seen = new Float64Array(nx * ny).fill(-Infinity), r = Math.ceil(N.radius / cell);
    let now = 0, points = [];
    // On a walkable body or at its edge (a stair's riser face is the edge of its block's footprint).
    const onWalkable = (x, y) => map.walkable.some(w => [[0, 0], [0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]].some(([dx, dy]) => inside(w.polygon, x + dx, y + dy)));
    return {
        get points() { return points; },
        blocked: k => now - seen[k] < N.memory_s,
        add(t, pose, scan) {
            now = t;
            points = [];
            const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw), az = scan.angles.length;
            scan.elevations.forEach((el0, e) => scan.angles.forEach((a0, i) => {
                const k = e * az + i, d = scan.ranges[k];
                if (d === null || !finite(d))
                    return;
                // A levelled ray (its azimuth from the heading and its elevation above the horizon) where the scan has them.
                const el = scan.level_el ? scan.level_el[k] : el0, a = scan.level_az ? scan.level_az[k] : a0;
                const horiz = d * Math.cos(el), z = (scan.height_m ?? height_m) + d * Math.sin(el);
                const lx = horiz * Math.cos(a), ly = horiz * Math.sin(a), x = pose.x + c * lx - s * ly, y = pose.y + s * lx + c * ly;
                if (z < N.clear_m || z > N.head_m || onWalkable(x, y) || horiz < N.radius * 0.8)
                    return;
                points.push([x, y, z]);
                const i0 = Math.floor((x - map.x0) / cell), j0 = Math.floor((y - map.y0) / cell);
                for (let dj = -r; dj <= r; dj++)
                    for (let di = -r; di <= r; di++) {
                        const ii = i0 + di, jj = j0 + dj;
                        if (ii >= 0 && jj >= 0 && ii < nx && jj < ny && Math.hypot(di, dj) * cell <= N.radius)
                            seen[jj * nx + ii] = t;
                    }
            }));
        },
        /** What it has seen as plain data, and back (a world's save carries it). */
        save: () => ({ seen: seen.slice(), now, points: structuredClone(points) }),
        load(x) {
            seen.set(x.seen);
            now = x.now;
            points = structuredClone(x.points);
        },
    };
}

/**
 * The velocity that follows a path (pure pursuit): toward the point `lookahead` m along it from the robot's nearest
 * place on it; turning first when that point is more than `turn_first` rad off its heading. → { velocity: [vx, vy,
 * omega], done, remaining (m) }. `speed` is the most it walks (m/s), `omega` the most it turns (rad/s); near the end
 * it slows; within `tolerance` m of the end it is done.
 */
export function pursue(path, pose, { speed = 0.5, omega = 0.8, lookahead = 0.6, turn_first = 0.7, tolerance = 0.15 } = {}) {
    const end = path[path.length - 1], remaining0 = Math.hypot(end[0] - pose.x, end[1] - pose.y);
    if (remaining0 <= tolerance)
        return { velocity: [0, 0, 0], done: true, remaining: remaining0 };
    // The nearest point on the path, then `lookahead` further along it.
    let best = { d: Infinity, seg: 0, u: 0 };
    for (let i = 0; i < path.length - 1; i++) {
        const [ax, ay] = path[i], [bx, by] = path[i + 1], L2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1e-12;
        const u = Math.max(0, Math.min(1, ((pose.x - ax) * (bx - ax) + (pose.y - ay) * (by - ay)) / L2)), d = Math.hypot(ax + u * (bx - ax) - pose.x, ay + u * (by - ay) - pose.y);
        if (d < best.d)
            best = { d, seg: i, u };
    }
    let left = lookahead, i = best.seg, u = best.u, target = end, remaining = 0;
    for (; i < path.length - 1; i++, u = 0) {
        const [ax, ay] = path[i], [bx, by] = path[i + 1], L = Math.hypot(bx - ax, by - ay), rest = L * (1 - u);
        if (left <= rest) {
            const k = u + left / (L || 1);
            target = [ax + k * (bx - ax), ay + k * (by - ay)];
            break;
        }
        left -= rest;
    }
    for (let k = best.seg; k < path.length - 1; k++)
        remaining += Math.hypot(path[k + 1][0] - path[k][0], path[k + 1][1] - path[k][1]) * (k === best.seg ? 1 - best.u : 1);
    const err = Math.atan2(Math.sin(Math.atan2(target[1] - pose.y, target[0] - pose.x) - pose.yaw), Math.cos(Math.atan2(target[1] - pose.y, target[0] - pose.x) - pose.yaw));
    const w = Math.max(-omega, Math.min(omega, 1.5 * err));
    if (Math.abs(err) > turn_first)
        return { velocity: [0, 0, w], done: false, remaining };
    const v = Math.min(speed, Math.max(0.15, 0.8 * remaining)) * Math.cos(err);
    return { velocity: [v, 0, w], done: false, remaining };
}

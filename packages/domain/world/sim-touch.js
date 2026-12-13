/**
 * TOUCH, the one picker and pin-state reader of every simulation surface (docs/formats.md § simulations, **Touch**): the 3D
 * surface's Touch domain (3d-design ui/ui/TouchController.ts) and the workbench's simulation editor and its scene view
 * (appkit/workbench/scene.js, editors/sim.js) resolve a press here, and the engine reads each rod end's connector state
 * here (runtime/adapters/sim-engine.js `connectors`), so what a surface shows aligned is what the engine seats. Pure: no
 * DOM, no engine.
 *
 * A finger is wide and has no hover: a press is resolved to the nearest target within FINGER_PX of it, a pin end first
 * (what a person pushes into a socket), then a part, then a socket. A connector's state is `free` (no socket near),
 * `aligned` (its tip at a free socket's mouth, pointing in), `seated` (in a socket) or `pulled-out` (it was in one and was
 * pulled out past its retention). Per frame its cost is bounded: each rod end once, against the sockets of the 27 grid
 * cells round its tip (a cell is twice a seat's reach), never against all of a breadboard's.
 */
import { SEAT_COS, SEAT_REACH } from './sim-rod.js';
/** How far (CSS px) from a press a target is still under the finger: about 7 mm on a phone, half a fingertip's width. */
export const FINGER_PX = 28;
const RANK = { pin: 0, part: 1, port: 2 };
/**
 * The target of a press at `at` ([x, y], px): of `candidates` ({ kind: 'pin' | 'part' | 'port', id, screen: [x, y],
 * depth }) within `reach` px, one of the first kind present, and of that kind the nearest on the screen, then the nearest
 * the camera. Null when none is within reach.
 */
export function resolvePress(at, candidates, reach = FINGER_PX) {
    let best = null, bestD = Infinity;
    for (const c of candidates) {
        const d = Math.hypot(c.screen[0] - at[0], c.screen[1] - at[1]);
        if (d > reach)
            continue;
        if (!best || RANK[c.kind] < RANK[best.kind] || (RANK[c.kind] === RANK[best.kind] && (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && c.depth < best.depth)))) {
            best = c;
            bestD = d;
        }
    }
    return best;
}
/** The offsets (px) round a press a body is looked for at, in order: the press, then two rings within `reach`. */
export function pressRing(reach = FINGER_PX) {
    const out = [[0, 0]];
    for (const r of [reach / 2, reach])
        for (let k = 0; k < 8; k++)
            out.push([r * Math.cos(k * Math.PI / 4), r * Math.sin(k * Math.PI / 4)]);
    return out;
}
/**
 * The fingers on a view: a pinch zooms by the ratio of two fingers' spans and their midpoint's move orbits. A second
 * finger is what cancels a one-finger drag (the surface lets go without seating).
 */
export class TouchPointers {
    constructor() { this.down = new Map(); this.span = 0; this.mid = [0, 0]; }
    get count() { return this.down.size; }
    press(id, x, y) { this.down.set(id, [x, y]); if (this.down.size === 2)
        this.reset(); }
    lift(id) { this.down.delete(id); if (this.down.size === 2)
        this.reset(); }
    /** A pointer moved; with two down, { zoom (span before / span now), dx, dy (the midpoint's move, px) }, else null. */
    move(id, x, y) {
        if (!this.down.has(id))
            return null;
        this.down.set(id, [x, y]);
        if (this.down.size !== 2)
            return null;
        const [a, b] = [...this.down.values()], span = Math.hypot(a[0] - b[0], a[1] - b[1]), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const out = { zoom: span > 1 && this.span > 1 ? this.span / span : 1, dx: mid[0] - this.mid[0], dy: mid[1] - this.mid[1] };
        this.span = span;
        this.mid = mid;
        return out;
    }
    reset() { const [a, b] = [...this.down.values()]; this.span = Math.hypot(a[0] - b[0], a[1] - b[1]); this.mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
}
// ---- sockets and pin states -------------------------------------------------------------------------------------------
const CELL = 2 * SEAT_REACH;
const cellKey = (p, d = [0, 0, 0]) => `${Math.floor(p[0] / CELL) + d[0]},${Math.floor(p[1] / CELL) + d[1]},${Math.floor(p[2] / CELL) + d[2]}`;
/**
 * A rod set's sockets (`rod.sockets`: [{ id, body?, at, axis, depth, retention }], metres in the body's frame, else the
 * world's) in a grid per body, each in its body's frame: built once, read every frame.
 */
export function socketGrid(sockets = []) {
    const byBody = new Map();
    for (const s of sockets) {
        const key = s.body ?? '', g = byBody.get(key) ?? byBody.set(key, new Map()).get(key), c = cellKey(s.at);
        (g.get(c) ?? g.set(c, []).get(c)).push(s);
    }
    return { byBody, count: sockets.length, byId: new Map(sockets.map(s => [s.id, s])) };
}
const rot = (q, v) => { const [x, y, z] = v, tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x); return [x + q[3] * tx + q[1] * tz - q[2] * ty, y + q[3] * ty + q[2] * tx - q[0] * tz, z + q[3] * tz + q[0] * ty - q[1] * tx]; };
/** `v` in the frame of a body posed { p, q } (world → body), or as it is with none. */
function toBody(pose, v, isDir) {
    if (!pose)
        return v;
    const q = [-pose.q[0], -pose.q[1], -pose.q[2], pose.q[3]];
    return rot(q, isDir ? v : [v[0] - pose.p[0], v[1] - pose.p[1], v[2] - pose.p[2]]);
}
/** The sockets of `grid` within a cell of `tip` (world), each with the tip and its direction in that socket's body's frame. */
export function socketsNear(grid, tip, dir, poseOf) {
    const out = [];
    for (const [body, cells] of grid.byBody) {
        const pose = body ? poseOf(body) : null;
        if (body && !pose)
            continue;
        const t = toBody(pose, tip, false), d = toBody(pose, dir, true);
        for (let x = -1; x <= 1; x++)
            for (let y = -1; y <= 1; y++)
                for (let z = -1; z <= 1; z++)
                    for (const s of cells.get(cellKey(t, [x, y, z])) ?? [])
                        out.push({ s, t, d });
    }
    return out;
}
/**
 * The free socket a tip (world, pointing along `dir` out of its rod) would go into: the nearest within SEAT_REACH of its
 * mouth across its axis and out of it, no deeper than the socket, pointing in within SEAT_COS. Null when none. The
 * engine's `seat` holds a tip to the same rule.
 */
export function alignedSocket(grid, tip, dir, poseOf, taken = new Set()) {
    let best = null, bestD = Infinity;
    for (const { s, t, d } of socketsNear(grid, tip, dir, poseOf)) {
        if (taken.has(s.id))
            continue;
        const l = Math.hypot(...s.axis) || 1, ax = s.axis.map(v => v / l), rel = [t[0] - s.at[0], t[1] - s.at[1], t[2] - s.at[2]], along = rel[0] * ax[0] + rel[1] * ax[1] + rel[2] * ax[2];
        const across = Math.hypot(rel[0] - along * ax[0], rel[1] - along * ax[1], rel[2] - along * ax[2]);
        if (across > SEAT_REACH || along < -SEAT_REACH || along > s.depth || d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2] < SEAT_COS)
            continue;
        const dist = Math.hypot(across, Math.min(0, along));
        if (dist < bestD)
            [best, bestD] = [s, dist];
    }
    return best;
}
/**
 * Each strand end of a rod set that can go into a socket (not soldered, crimped or pinned) and its connector state:
 * [{ node, inner, state, socket }] (`socket`: the id it is aligned with or seated in). `rod` the set's runtime rod
 * (start, attach, held), `x` its node positions (m), `poseOf(body)` a body's { p, q } now.
 */
export function rodConnectors(rod, x, grid, poseOf) {
    const out = [], taken = new Set();
    for (const a of rod.attach)
        if (a.hold === 'insert' && a.state === 'inserted' && a.socket !== undefined)
            taken.add(a.socket);
    for (let s = 0; s + 1 < rod.start.length; s++) {
        const first = rod.start[s], last = rod.start[s + 1] - 1;
        if (last - first < 1)
            continue;
        for (const [node, inner] of [[first, first + 1], [last, last - 1]]) {
            const a = rod.attach.find(h => h.node === node);
            if (a && a.hold !== 'insert')
                continue;
            if (!a && rod.held[node])
                continue;
            if (a?.state === 'inserted') {
                out.push({ node, inner, state: 'seated', socket: a.socket ?? null });
                continue;
            }
            const tip = [x[3 * node], x[3 * node + 1], x[3 * node + 2]], v = [tip[0] - x[3 * inner], tip[1] - x[3 * inner + 1], tip[2] - x[3 * inner + 2]], l = Math.hypot(...v) || 1;
            const s2 = alignedSocket(grid, tip, v.map(c => c / l), poseOf, taken);
            out.push({ node, inner, state: s2 ? 'aligned' : a?.state === 'released' ? 'pulled-out' : 'free', socket: s2?.id ?? null });
        }
    }
    return out;
}

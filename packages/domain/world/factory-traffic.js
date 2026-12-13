/**
 * THE TRAFFIC SYSTEM OF A FACTORY FLOOR (docs/formats.md § a factory floor, "traffic"): the route networks people and
 * vehicles move on, the rules of the road, and the reservations that keep two movers out of one place.
 *
 *   network   nodes (points of the floor, metres) and lanes between them. A lane is for `vehicles`, `people` or both
 *             (`shared`), one way (`oneway`: a to b only) or both, with its speed limit. A node may be a `wait`
 *             (a waiting zone: a place a vehicle may stand aside in), a `crossing` (where a walkway crosses a vehicle
 *             lane; who goes first is its `priority`), a `charger`, a `dock`, a `station` or a `park`.
 *   zones     areas of the floor (polygons): `speed` (a limit for vehicles in it), `walkway` (people only: no vehicle
 *             lane may run through it), `exclusion` (no person while a vehicle class named in it works there),
 *             `no-stop` (a vehicle may not stand in it: the reservation runs through it), `ppe` (what a person in it
 *             wears).
 *
 * The reservation rules (block signalling, as a railway's): every node and every vehicle lane holds one vehicle. A
 * vehicle moves only through what it holds: it asks for the lanes and nodes ahead of it up to the next place it may
 * stand (a node outside a corridor and outside a no-stop zone, or its goal), all of them at once or none. A corridor
 * (a chain of two-way lanes through nodes with no other way out) is asked for whole, so two vehicles never meet head
 * on in an aisle. What it has passed it gives back. People hold nothing on walkways (they pass each other); a person
 * holds a crossing while crossing, and a crossing's priority decides who waits: `people` (the default) refuses a
 * vehicle while a person waits at it or is on it, `vehicles` makes the person wait while a vehicle is asking for it.
 *
 * Deadlock: a vehicle that waits names the movers that hold what it asks for (the wait-for graph). A cycle in it, or a
 * wait longer than `max_wait_s`, is resolved at once: the mover of the cycle with the lowest priority is planned again
 * around what the others hold, and if there is no such way it goes to the nearest free waiting zone and plans again
 * from there. Each resolution is an event of the floor.
 *
 * Pure: no DOM, no network, no engine. Positions are what the caller reads from the run's frames.
 */
const finite = Number.isFinite;
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const NODE_KINDS = Object.freeze(['junction', 'wait', 'crossing', 'charger', 'dock', 'station', 'park']);
export const LANE_FOR = Object.freeze(['vehicles', 'people', 'shared']);
export const ZONE_KINDS = Object.freeze(['speed', 'walkway', 'exclusion', 'no-stop', 'ppe']);
/**
 * The movers the traffic system knows, and how each one moves by default (m/s, m). `pivots`: it turns on the spot (a
 * differential drive); every other vehicle steers, and turns only on an arc. `reach`: how far ahead of the point it
 * steers by its front reaches (forks and a clearance).
 */
export const MOVER_CLASSES = Object.freeze({
    person: { vehicle: false, speed: 1.2, length: 0.5, width: 0.5, priority: 9 },
    forklift: { vehicle: true, speed: 2.5, length: 3.2, width: 1.2, priority: 6, reach: 1.9 },
    'reach-truck': { vehicle: true, speed: 2.2, length: 2.6, width: 1.3, priority: 6, reach: 1.9, lateral: 0.3 },
    tugger: { vehicle: true, speed: 2.5, length: 2.0, width: 1.0, priority: 5 },
    'yard-tractor': { vehicle: true, speed: 4.0, length: 5.0, width: 2.5, priority: 7 },
    'pallet-jack': { vehicle: true, speed: 1.4, length: 1.9, width: 0.8, priority: 4 },
    amr: { vehicle: true, speed: 1.5, length: 2.0, width: 0.8, priority: 3, pivots: true },
    agv: { vehicle: true, speed: 1.2, length: 1.6, width: 1.0, priority: 3, pivots: true },
});
const NODE_FIELDS = ['id', 'at', 'kind', 'priority', 'label'];
const LANE_FIELDS = ['a', 'b', 'for', 'oneway', 'speed', 'width'];
const ZONE_FIELDS = ['id', 'kind', 'area', 'speed', 'classes', 'ppe', 'label'];

const xy = p => Array.isArray(p) && p.length === 2 && p.every(finite);
/** Inside a polygon (ray casting). */
export function inside(p, poly) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi)
            c = !c;
    }
    return c;
}
/** Distance from p to the segment a-b, and the share t along it. */
export function toSegment(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    return { d: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t };
}
const segmentsCross = (p1, p2, q1, q2) => {
    const o = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    return o(p1, p2, q1) * o(p1, p2, q2) < 0 && o(q1, q2, p1) * o(q1, q2, p2) < 0;
};

/** The problems of a network declaration (`floor.network` and `floor.zones`), [] when none. */
export function networkProblems(net, zones = [], where = 'floor') {
    const out = [];
    if (!net || typeof net !== 'object' || !Array.isArray(net.nodes) || !Array.isArray(net.lanes))
        return [`${where}: network is { nodes: [{ id, at: [x, y], kind? }], lanes: [{ a, b, for?, oneway?, speed? }] }`];
    const ids = new Set();
    for (const n of net.nodes) {
        const at = `${where}: node ${n?.id}`;
        if (!n || !ID.test(n.id ?? '') || ids.has(n.id)) {
            out.push(`${at}: missing, malformed or duplicate id`);
            continue;
        }
        ids.add(n.id);
        for (const k of Object.keys(n))
            if (!NODE_FIELDS.includes(k))
                out.push(`${at}: unknown field ${k}`);
        if (!xy(n.at))
            out.push(`${at}: at is [x, y] (metres)`);
        if (n.kind !== undefined && !NODE_KINDS.includes(n.kind))
            out.push(`${at}: kind is one of ${NODE_KINDS.join(', ')}`);
        if (n.priority !== undefined && (n.kind !== 'crossing' || !['people', 'vehicles'].includes(n.priority)))
            out.push(`${at}: priority (people or vehicles) is a crossing's`);
    }
    const pairs = new Set();
    net.lanes.forEach((l, i) => {
        const at = `${where}: lane ${i} (${l?.a} to ${l?.b})`;
        if (!l || typeof l !== 'object')
            return out.push(`${at}: a lane is { a, b, for?, oneway?, speed? }`);
        for (const k of Object.keys(l))
            if (!LANE_FIELDS.includes(k))
                out.push(`${at}: unknown field ${k}`);
        if (!ids.has(l.a) || !ids.has(l.b) || l.a === l.b)
            out.push(`${at}: a and b name two nodes of the network`);
        const key = [l.a, l.b].sort().join('|');
        if (pairs.has(key))
            out.push(`${at}: a second lane between the same nodes`);
        pairs.add(key);
        if (l.for !== undefined && !LANE_FOR.includes(l.for))
            out.push(`${at}: for is one of ${LANE_FOR.join(', ')}`);
        if (l.oneway !== undefined && typeof l.oneway !== 'boolean')
            out.push(`${at}: oneway is true or false`);
        if (l.oneway && l.for === 'people')
            out.push(`${at}: a walkway is not one way`);
        if (l.speed !== undefined && !(finite(l.speed) && l.speed > 0 && l.speed <= 10))
            out.push(`${at}: speed is metres a second, above 0 and at most 10`);
        if (l.width !== undefined && !(finite(l.width) && l.width > 0))
            out.push(`${at}: width is metres`);
    });
    const zids = new Set();
    for (const z of zones ?? []) {
        const at = `${where}: zone ${z?.id}`;
        if (!z || !ID.test(z.id ?? '') || zids.has(z.id)) {
            out.push(`${at}: missing, malformed or duplicate id`);
            continue;
        }
        zids.add(z.id);
        for (const k of Object.keys(z))
            if (!ZONE_FIELDS.includes(k))
                out.push(`${at}: unknown field ${k}`);
        if (!ZONE_KINDS.includes(z.kind))
            out.push(`${at}: kind is one of ${ZONE_KINDS.join(', ')}`);
        if (!Array.isArray(z.area) || z.area.length < 3 || !z.area.every(xy))
            out.push(`${at}: area is a polygon of 3 or more points [x, y]`);
        if (z.kind === 'speed' && !(finite(z.speed) && z.speed > 0))
            out.push(`${at}: a speed zone gives its speed (m/s)`);
        if (z.kind === 'exclusion' && z.classes !== undefined && !(Array.isArray(z.classes) && z.classes.every(c => MOVER_CLASSES[c]?.vehicle)))
            out.push(`${at}: classes are vehicle classes (${Object.keys(MOVER_CLASSES).filter(c => MOVER_CLASSES[c].vehicle).join(', ')})`);
        if (z.kind === 'ppe' && !(Array.isArray(z.ppe) && z.ppe.length))
            out.push(`${at}: a ppe zone lists what a person in it wears`);
    }
    // A vehicle lane through a walkway is refused: the walkway is people's.
    if (!out.length) {
        const at = new Map(net.nodes.map(n => [n.id, n.at]));
        for (const z of zones ?? [])
            if (z.kind === 'walkway')
                for (const l of net.lanes) {
                    if ((l.for ?? 'vehicles') === 'people')
                        continue;
                    const a = at.get(l.a), b = at.get(l.b), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
                    const crossesEdge = z.area.some((p, i) => segmentsCross(a, b, p, z.area[(i + 1) % z.area.length]));
                    const kinds = [net.nodes.find(n => n.id === l.a).kind, net.nodes.find(n => n.id === l.b).kind];
                    if (inside(mid, z.area) && !crossesEdge && !kinds.includes('crossing'))
                        out.push(`${where}: lane ${l.a} to ${l.b} runs inside walkway ${z.id}: a walkway is people's (cross it at a crossing)`);
                }
    }
    return out;
}

/**
 * The network, ready to plan on: adjacency for each kind of mover, lane lengths, corridors.
 * → { nodes: Map(id → node), lanes: Map(key → lane), out(id, vehicle) → [{ to, lane }], corridorOf(laneKey) → Set }.
 */
export function readNetwork(net, zones = []) {
    const problems = networkProblems(net, zones);
    if (problems.length)
        throw Error(problems[0]);
    const nodes = new Map(net.nodes.map(n => [n.id, { kind: 'junction', ...n }]));
    const lanes = new Map(), adj = { vehicle: new Map(), person: new Map() };
    for (const id of nodes.keys()) {
        adj.vehicle.set(id, []);
        adj.person.set(id, []);
    }
    for (const l of net.lanes) {
        const a = nodes.get(l.a).at, b = nodes.get(l.b).at, key = laneKey(l.a, l.b), forWhom = l.for ?? 'vehicles';
        const lane = { key, a: l.a, b: l.b, for: forWhom, oneway: !!l.oneway, speed: l.speed ?? null, width: l.width ?? null, length: Math.hypot(b[0] - a[0], b[1] - a[1]) };
        lanes.set(key, lane);
        for (const who of ['vehicle', 'person']) {
            if ((who === 'vehicle' && forWhom === 'people') || (who === 'person' && forWhom === 'vehicles'))
                continue;
            adj[who].get(l.a).push({ to: l.b, lane });
            if (!lane.oneway || who === 'person')
                adj[who].get(l.b).push({ to: l.a, lane });
        }
    }
    // A node a person crosses a vehicle lane at must be a crossing: walkways meet vehicle lanes only there.
    for (const [id, n] of nodes) {
        const veh = adj.vehicle.get(id).some(e => e.lane.for === 'vehicles'), ped = adj.person.get(id).some(e => e.lane.for === 'people');
        if (veh && ped && n.kind !== 'crossing' && n.kind !== 'station' && n.kind !== 'dock')
            throw Error(`floor: node ${id} joins a walkway to a vehicle lane: make it a crossing (kind: "crossing")`);
    }
    // Corridors: maximal chains of two-way vehicle lanes through nodes of degree 2 (in the vehicle graph) that are no
    // place to stop. A vehicle that enters one holds all of it.
    // A node's vehicle lanes, both ways: an interior node has two, both two-way (a node on a one-way aisle is a place
    // to stand: who follows it goes the same way).
    const incident = new Map([...nodes.keys()].map(id => [id, []]));
    for (const l of lanes.values())
        if (l.for !== 'people') {
            incident.get(l.a).push(l);
            incident.get(l.b).push(l);
        }
    const interior = id => nodes.get(id).kind === 'junction' && incident.get(id).length === 2 && incident.get(id).every(l => !l.oneway);
    const corridor = new Map();
    for (const lane of lanes.values()) {
        if (lane.for === 'people' || lane.oneway || corridor.has(lane.key))
            continue;
        if (!interior(lane.a) && !interior(lane.b))
            continue;
        const set = new Set([lane.key]), stack = [lane.a, lane.b].filter(interior), seen = new Set(stack);
        while (stack.length) {
            const id = stack.pop();
            for (const e of adj.vehicle.get(id)) {
                if (e.lane.oneway)
                    continue;
                set.add(e.lane.key);
                if (interior(e.to) && !seen.has(e.to)) {
                    seen.add(e.to);
                    stack.push(e.to);
                }
            }
        }
        const nodesOf = new Set([...set].flatMap(k => [lanes.get(k).a, lanes.get(k).b]));
        const c = { lanes: set, nodes: nodesOf, interior: new Set([...nodesOf].filter(interior)) };
        for (const k of set)
            corridor.set(k, c);
    }
    const deadEnd = id => incident.get(id)?.length === 1;
    return { nodes, lanes, zones: zones ?? [], out: (id, vehicle) => adj[vehicle ? 'vehicle' : 'person'].get(id) ?? [], corridorOf: key => corridor.get(key) ?? null, interior, deadEnd };
}
export const laneKey = (a, b) => a < b ? `${a}~${b}` : `${b}~${a}`;
/** How far round a dead end's mouth (a share of its length) a steered vehicle turning out of it sweeps. */
const SWEEP = 0.75;
/** A turn of more than this (rad) at a node is a corner: a vehicle that steers does not stop on it. */
const CORNER = 0.8;
/** How far a route turns at its node i (rad, 0 straight on). */
function turnAt(N, route, i) {
    const a = N.nodes.get(route[i - 1]).at, b = N.nodes.get(route[i]).at, c = N.nodes.get(route[i + 1]).at;
    const d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
}

/** The speed limit (m/s) of a vehicle class at a point of a lane: the class's own, the lane's, and every speed zone it is in. */
export function speedLimit(N, cls, lane, p) {
    let v = MOVER_CLASSES[cls]?.speed ?? 1;
    if (lane?.speed)
        v = Math.min(v, lane.speed);
    for (const z of N.zones)
        if (z.kind === 'speed' && inside(p, z.area))
            v = Math.min(v, z.speed);
    return v;
}

/**
 * The quickest way from node `from` to node `to` for a mover of class `cls` (Dijkstra: each lane's length over its
 * speed limit), never through `avoid` (node ids). → [node ids] (from … to), or null when there is none.
 *
 * A vehicle that steers cannot turn back on itself at a node (a turn of more than `U_TURN`): its way is searched over
 * (node, the node it came from), so a way that needs a U-turn goes round instead. It leaves a dead end backing out
 * (facing into it), so the first node after the dead end's mouth may not lie straight on across the aisle: a forklift
 * that backed out of a trailer facing south cannot drive north into the pallet spur across from it. `prev`: the node it
 * came to `from` by, when it is on its way.
 */
export function planRoute(N, cls, from, to, { avoid = new Set(), prev = null } = {}) {
    if (from === to)
        return [from];
    const vehicle = !!MOVER_CLASSES[cls]?.vehicle, steers = vehicle && !MOVER_CLASSES[cls]?.pivots;
    const backingOut = steers && N.deadEnd(from) && !prev;
    const at = id => N.nodes.get(id).at;
    // The spur it backs out of: the dead end and the chain of nodes with two neighbours that leads from it to its junction.
    // It backs through all of them (a staging lane of two nodes too), and turns at the junction: read as one node, a
    // truck at a two-node lane's end had no way out at all, and stood there with its tail over the aisle.
    const chain = new Set();
    if (backingOut) {
        // Its neighbours by any vehicle lane, either way (a one-way lane past a node makes it a junction too).
        const nb = id => [...new Set([...N.lanes.values()].filter(l => l.for !== 'people' && (l.a === id || l.b === id)).map(l => (l.a === id ? l.b : l.a)))];
        for (let id = from, prevId = null; id && !chain.has(id);) {
            chain.add(id);
            const next = nb(id).filter(n => n !== prevId);
            if (next.length !== 1 || nb(next[0]).length !== 2) {
                break;
            }
            prevId = id;
            id = next[0];
        }
    }
    const backing = id => chain.has(id);
    /** May it go on from `id` to `next`, having come by `came`? */
    const turnable = (came, id, next, before) => {
        if (!steers || !came)
            return true;
        const a = at(came), b = at(id), c = at(next), d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
        const turn = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
        // Backing through its spur it goes on the way it backs; at the junction its heading is the reverse of the way it came.
        if (backingOut && backing(came))
            return backing(id) ? turn <= U_TURN : Math.PI - turn <= U_TURN;
        // Nor an S-bend back to the way it faced, within its length of the mouth it turned out at: it is still turning out
        // from standstill there (a forklift out of b-1, facing south, turned west at n-35 and south again at n-20, 1.5 m
        // on, and put its forks into the west wall). Two turns the same way (a U, out of one spur into the one beside it)
        // it makes on its tightest arcs.
        if (backingOut && backing(before) && !backing(came) && Math.hypot(b[0] - a[0], b[1] - a[1]) <= (MOVER_CLASSES[cls]?.length ?? 0)) {
            const f = at(before), e = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(f[1] - a[1], f[0] - a[0]);
            if (Math.abs(Math.atan2(Math.sin(e), Math.cos(e))) < 1.0)
                return false;
        }
        return turn <= U_TURN;
    };
    const key = (id, came) => `${id}|${came ?? ''}`;
    const dist = new Map([[key(from, prev), 0]]), parent = new Map(), done = new Set();
    const open = [[0, from, prev, null]];
    let end = null;
    while (open.length) {
        let bi = 0;
        for (let i = 1; i < open.length; i++)
            if (open[i][0] < open[bi][0] || (open[i][0] === open[bi][0] && open[i][1] < open[bi][1]))
                bi = i;
        const [d, id, came, before] = open.splice(bi, 1)[0], k = key(id, steers ? came : null) + (steers && backingOut && backing(before) && !backing(came) ? '|out' : '');
        if (done.has(k))
            continue;
        done.add(k);
        if (id === to) {
            end = k;
            break;
        }
        for (const e of N.out(id, vehicle)) {
            if (avoid.has(e.to) && e.to !== to)
                continue;
            if (!turnable(came, id, e.to, before))
                continue;
            const nk = key(e.to, steers ? id : null) + (steers && backingOut && backing(came) && !backing(id) ? '|out' : '');
            if (done.has(nk))
                continue;
            const a = at(id), b = at(e.to), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            const nd = d + e.lane.length / speedLimit(N, cls, e.lane, mid);
            if (nd < (dist.get(nk) ?? Infinity)) {
                dist.set(nk, nd);
                parent.set(nk, k);
                open.push([nd, e.to, id, came]);
            }
        }
    }
    if (end === null)
        return null;
    const path = [];
    for (let k = end; k !== undefined; k = parent.get(k))
        path.unshift(k.split('|')[0]);
    return path;
}
/** How long (s) a vehicle asks for what it waits for before the free part of it is its claim (Traffic.claimant). */
const CLAIM_S = 25;
/** A turn of more than this at a node (rad) is a U-turn: a vehicle that steers cannot make it. */
const U_TURN = 2.2;

/** The node nearest a point (among `kinds` when given, for a mover of `vehicle` or not). */
export function nearestNode(N, p, { vehicle = true, kinds = null, free = null } = {}) {
    let best = null, bd = Infinity;
    for (const [id, n] of N.nodes) {
        if (kinds && !kinds.includes(n.kind))
            continue;
        if (!N.out(id, vehicle).length)
            continue;
        if (free && !free(id))
            continue;
        const d = Math.hypot(n.at[0] - p[0], n.at[1] - p[1]);
        if (d < bd) {
            bd = d;
            best = id;
        }
    }
    return best;
}

/**
 * The traffic controller of one floor: the reservations of every mover, its route and how far along it is.
 * movers: [{ id, cls, priority? }].
 *
 *   go(id, to, at)          a route from where the mover is (node `at`) to node `to`
 *   grant(id)               → { waypoints: [[x, y]…], nodes, speed } the stretch it may move through now, or null (it waits)
 *   moved(id, p)            where it is now (m): passes nodes, gives back what is behind it
 *   arrived(id)             true at the end of its route
 *   wantCrossing(id, node)  a person at a crossing: → true when it may cross now (then it holds the crossing)
 *   leaveCrossing(id, node) the person has crossed
 *   resolve(t)              → [events]: deadlocks and long waits, resolved
 */
export class Traffic {
    constructor(N, movers, { max_wait_s = 45, clearance = 0.6 } = {}) {
        this.N = N;
        this.maxWait = max_wait_s;
        this.clearance = clearance;
        this.holder = new Map(); // resource → mover id
        this.m = new Map(movers.map(m => [m.id, { ...MOVER_CLASSES[m.cls], ...m, priority: m.priority ?? MOVER_CLASSES[m.cls]?.priority ?? 5, route: null, i: 0, granted: 0, held: new Set(), want: null, waitSince: null, to: null, p: null }]));
        for (const [id, x] of this.m)
            if (!MOVER_CLASSES[x.cls])
                throw Error(`traffic: mover ${id}: class ${x.cls} is not one of ${Object.keys(MOVER_CLASSES).join(', ')}`);
        this.crossers = new Map(); // crossing node → Set of people waiting or on it
        this.vehicleAsks = new Map(); // crossing node → Set of vehicles asking for it
        this.stats = { grants: 0, waits: 0, deadlocks: 0, long_waits: 0, yields: 0, replans: 0, sidings: 0, backoffs: 0, asides: 0, clears: 0, max_wait_s: 0 };
    }
    mover(id) {
        const x = this.m.get(id);
        if (!x)
            throw Error(`traffic: no mover ${id}`);
        return x;
    }
    /** Hold `res` for `id` at the start (a vehicle stands on its node when the floor starts). */
    occupy(id, node) {
        const x = this.mover(id), k = `n:${node}`;
        if (this.holder.has(k) && this.holder.get(k) !== id)
            throw Error(`traffic: ${id} starts on node ${node}, which ${this.holder.get(k)} holds`);
        this.holder.set(k, id);
        x.held.add(k);
        x.at = node;
    }
    /** Who is bound for node `to`, or stands at it (a vehicle's destination is its own until it leaves it). */
    claimOf(to, but = null) {
        for (const [id, x] of this.m)
            if (id !== but && x.vehicle && ((x.route && (x.then ?? x.to) === to) || (!x.route && x.at === to)))
                return id;
        return null;
    }
    go(id, to, at = null) {
        const x = this.mover(id), from = at ?? x.at;
        if (!this.N.nodes.has(to))
            throw Error(`traffic: no node ${to}`);
        // A vehicle is not sent to a dead end another vehicle stands in or is bound for: it would wait at its mouth.
        // Why it was not sent (`refused`): `held`, the way is another's for now (wait and ask again); `no route`.
        if (x.vehicle && this.N.deadEnd(to) && this.claimOf(to, id)) {
            x.refused = 'held';
            return false;
        }
        const route = planRoute(this.N, x.cls, from, to);
        if (!route) {
            x.refused = 'no route';
            return false;
        }
        x.refused = null;
        x.then = null;
        x.route = route;
        x.i = 0;
        x.granted = 0;
        x.to = to;
        x.reverse = false;
        x.at = from;
        x.want = null;
        x.waitSince = null;
        return true;
    }
    /** The resources from route index i0 to i1 (lanes and nodes past i0). */
    resources(route, i0, i1) {
        const out = [];
        for (let i = i0; i < i1; i++) {
            out.push(`l:${laneKey(route[i], route[i + 1])}`);
            out.push(`n:${route[i + 1]}`);
        }
        return out;
    }
    /**
     * The nodes a truck that steers sweeps as it backs out of a two-way spur round the junction it comes out on (route
     * index i: the step from the spur's last node onto that junction): every vehicle-lane node of the aisle within its
     * swept footprint of the junction (1.1 of its length, half its width and 15 cm), not another spur's. [] when the step
     * is no such step.
     */
    sweptNodes(route, i, cls) {
        const C = MOVER_CLASSES[cls];
        if (!C?.vehicle || C.pivots || i < 0 || i + 1 >= route.length)
            return [];
        const chain = this.spurChain(route[0]);
        if (!chain.has(route[i]) || chain.has(route[i + 1]))
            return [];
        return this.sweptRound(route[i + 1], C);
    }
    /**
     * The nodes a truck that steers sweeps as it turns off the aisle into a spur (route index i: the step from the
     * junction into the spur's first node), as `sweptNodes`: turning in, its counterweight swings out over the aisle round
     * the junction (Factory D: a forklift turning into dock A's spur from the westbound lane swept its tail over the
     * eastbound lane as another came along it). [] when the step is no such step.
     */
    sweptInto(route, i, cls) {
        const C = MOVER_CLASSES[cls];
        if (!C?.vehicle || C.pivots || i < 0 || i + 1 >= route.length)
            return [];
        const spurs = this.spurNodeSet();
        return spurs.has(route[i + 1]) && !spurs.has(route[i]) ? this.sweptRound(route[i], C) : [];
    }
    /** Every node of a spur (`spurChain` of each dead end). */
    spurNodeSet() {
        this.spurNodes ??= new Set([...this.vehicleNodes()].flatMap(id => [...this.spurChain(id)]));
        return this.spurNodes;
    }
    /** The aisle's vehicle nodes within a truck's swept footprint of a junction (1.1 of its length, half its width and 15 cm), the junction and spurs' nodes excepted. */
    sweptRound(junction, C) {
        const j = this.N.nodes.get(junction).at, R = 1.1 * C.length + C.width / 2 + 0.15, spurs = this.spurNodeSet();
        return [...this.vehicleNodes()].filter(id => id !== junction && !spurs.has(id) && Math.hypot(this.N.nodes.get(id).at[0] - j[0], this.N.nodes.get(id).at[1] - j[1]) < R);
    }
    /**
     * Holds `nodes` for a truck while it backs round out of a spur (its swept footprint), only then: from the moment it
     * starts to back to when it stands out (unsweep). Held for its whole grant instead, the logistics hall's forklifts
     * made a third of their trips. Another that holds one of them only ahead of it (not under its body, and a length and
     * a clearance on) gives its grant back from the first of them on, and stops short (`ceded` lists those); else, when
     * another holds one now, → false, and nothing held: it waits. A forklift backing out of a staging lane waited for one
     * granted along the lane past its mouth 7 m off, which waited for the node it held; the two held each other to the
     * end (Factory D, 2026-11-21).
     */
    sweep(id, nodes) {
        this.ceded = [];
        const others = new Set(nodes.map(n => this.holder.get(`n:${n}`)).filter(h => h && h !== id));
        const cut = new Map();
        // Refused, it waits for those that hold its sweep: an edge of the wait-for graph like a grant's, so a deadlock
        // through it is found and broken.
        const refuse = () => {
            const res = nodes.map(n => `n:${n}`);
            this.mover(id).want = { res, busy: res.filter(k => { const h = this.holder.get(k); return h && h !== id; }), yields: [] };
            return false;
        };
        for (const h of others) {
            const o = this.m.get(h), first = o?.route ? o.route.findIndex((n, k) => k > o.i && k <= o.granted && nodes.includes(n)) : -1;
            if (first < 0 || !o.p)
                return refuse();
            const { stand } = this.standing(o), at = this.N.nodes.get(o.route[first]).at;
            if (stand.has(`n:${o.route[first]}`) || Math.hypot(at[0] - o.p[0], at[1] - o.p[1]) < o.length + this.clearance)
                return refuse();
            // Nothing of what it holds past its route but nodes in the sweep: every one it holds is on its granted way.
            if (nodes.some(n => this.holder.get(`n:${n}`) === h && !o.route.slice(first, o.granted + 1).includes(n)))
                return refuse();
            cut.set(h, first);
        }
        for (const [h, first] of cut) {
            const o = this.m.get(h);
            for (let k = first; k <= o.granted; k++) {
                for (const key of [`n:${o.route[k]}`, `l:${laneKey(o.route[k - 1], o.route[k])}`]) {
                    o.held.delete(key);
                    if (this.holder.get(key) === h)
                        this.holder.delete(key);
                }
            }
            o.granted = first - 1;
            o.want = null;
            this.ceded.push(h);
        }
        const x = this.mover(id);
        x.swept ??= new Set();
        for (const n of nodes) {
            if (this.holder.get(`n:${n}`) === id)
                continue;
            this.holder.set(`n:${n}`, id);
            x.swept.add(`n:${n}`);
        }
        return true;
    }
    unsweep(id) {
        const x = this.m.get(id);
        for (const k of x?.swept ?? [])
            if (this.holder.get(k) === id && !x.held.has(k))
                this.holder.delete(k);
        if (x)
            x.swept = null;
    }
    /** The dead end a node is the end of and the chain of two-neighbour nodes from it along two-way lanes (empty: none). */
    spurChain(from) {
        this.chains ??= new Map();
        if (!this.chains.has(from)) {
            const lanes = id => [...this.N.lanes.values()].filter(l => l.for !== 'people' && (l.a === id || l.b === id));
            const nb = id => [...new Set(lanes(id).map(l => (l.a === id ? l.b : l.a)))];
            const chain = new Set();
            if (nb(from).length === 1 && !lanes(from)[0].oneway)
                for (let id = from, prevId = null; id && !chain.has(id);) {
                    chain.add(id);
                    const next = nb(id).filter(n => n !== prevId);
                    if (next.length !== 1 || nb(next[0]).length !== 2)
                        break;
                    prevId = id;
                    id = next[0];
                }
            this.chains.set(from, chain);
        }
        return this.chains.get(from);
    }
    /** Every node a vehicle lane reaches. */
    vehicleNodes() {
        this.vnodes ??= new Set([...this.N.lanes.values()].filter(l => l.for !== 'people').flatMap(l => [l.a, l.b]));
        return this.vnodes;
    }
    /**
     * May a vehicle stand at route index i (not inside a corridor, not on a crossing, not in a no-stop zone, and, for a
     * vehicle that steers, not on a corner of its route)?
     */
    standable(route, i, cls = null, id = null) {
        if (i === route.length - 1)
            return true;
        const n = this.N.nodes.get(route[i]);
        if (n.kind === 'crossing' || this.N.interior(route[i]))
            return false;
        // A steered vehicle stopped on a corner turns from standstill on its tightest arc, and its next node is too near
        // to come back to its lane: it swings wide off the network (the logistics hall's north-west corner, where a
        // forklift that stood on s-20 swung into one backing out of dock 1 at 172 s). It takes a corner moving, through
        // to the node after it: there pure pursuit cuts the corner.
        if (i > 0 && cls && !MOVER_CLASSES[cls]?.pivots && turnAt(this.N, route, i) > CORNER)
            return false;
        // Nor beside the mouth of a dead end another vehicle that steers stands in: coming out, it backs to the mouth and
        // turns there from standstill, and its tail sweeps the aisle a length round the mouth (a forklift turning out of
        // dock 1 swept toward s-35, where another stood; one turning out of its parking bay swept the next bay's seated
        // driver). It stands clear, or holds the way past at once.
        if (id && this.exitSwept(route[i], id))
            return false;
        // The mouth of a dead end it is about to enter: it waits a node before it, so what comes out of the dead end
        // has the mouth to come out by (one standing on the mouth and one in the dead end would each wait for the other).
        if (this.N.deadEnd(route[i + 1]) && i + 1 < route.length)
            return false;
        return !this.N.zones.some(z => z.kind === 'no-stop' && inside(n.at, z.area));
    }
    /**
     * Is node `n` within the turning sweep of another steered vehicle: one on a job in a dead end off a mouth near it, or
     * one that holds a corner near it to turn at?
     */
    exitSwept(n, id) {
        const at = this.N.nodes.get(n).at;
        for (const [k, who] of this.holder) {
            if (who === id || !k.startsWith('n:'))
                continue;
            const o = this.m.get(who), d = k.slice(2);
            // One parked with no route (no job) is not about to come out.
            if (!o?.vehicle || o.pivots || !o.route || !this.N.deadEnd(d))
                continue;
            const mouth = this.N.out(d, true)[0]?.to ?? null, m = mouth && this.N.nodes.get(mouth).at;
            if (m && Math.hypot(m[0] - at[0], m[1] - at[1]) <= o.length * SWEEP)
                return true;
        }
        // And round a corner another steered vehicle holds to turn at: its tail swings out there as it turns (a forklift
        // turning west at the spine's top swept its tail into the forks of one that stood 2 m east of it).
        for (const [who, o] of this.m) {
            if (who === id || !o.vehicle || o.pivots || !o.route)
                continue;
            for (let j = Math.max(1, o.i); j <= o.granted && j < o.route.length - 1; j++) {
                const c = this.N.nodes.get(o.route[j]).at;
                if (turnAt(this.N, o.route, j) > CORNER && Math.hypot(c[0] - at[0], c[1] - at[1]) <= o.length * SWEEP)
                    return true;
            }
        }
        return false;
    }
    grant(id, t = 0) {
        const x = this.mover(id);
        this.lastT = t;
        if (!x.route || x.granted >= x.route.length - 1 || (x.holdOff ?? -Infinity) > t)
            return null;
        if (!x.vehicle) {
            x.granted = x.route.length - 1;
            return { waypoints: x.route.slice(x.i + 1).map(n => this.N.nodes.get(n).at), nodes: x.route.slice(x.i + 1) };
        }
        // Up to the next place it may stand, at least one node further than what it holds.
        let end = x.granted + 1;
        while (end < x.route.length - 1 && !this.standable(x.route, end, x.cls, id))
            end++;
        const want = this.resources(x.route, x.granted, end);
        // The whole corridor of any lane it would enter.
        for (let i = x.granted; i < end; i++) {
            const c = this.N.corridorOf(laneKey(x.route[i], x.route[i + 1]));
            if (c)
                for (const k of c.lanes)
                    if (!want.includes(`l:${k}`))
                        want.push(`l:${k}`);
        }
        // What another vehicle has waited for longer (CLAIM_S and more) is its claim: the free part of what it asks for is
        // not handed to one that came after it. Without it a vehicle backing out of a spur onto the ring asked for its
        // stretch of aisle whole and never had it: each gap was taken, a node at a time, by the traffic coming down the
        // aisle (six forklifts on random trips, one stood 190 s in a row B spur).
        const claim = k => { const c = this.claimant(k, id, t); return c && !x.held.has(k) ? c : null; };
        const busy = want.filter(k => (this.holder.has(k) && this.holder.get(k) !== id) || claim(k));
        // A crossing whose priority is people's, with a person waiting at it or on it, refuses a vehicle.
        const crossings = x.route.slice(x.granted + 1, end + 1).filter(n => this.N.nodes.get(n).kind === 'crossing');
        for (const c of crossings)
            (this.vehicleAsks.get(c) ?? this.vehicleAsks.set(c, new Set()).get(c)).add(id);
        const yields = crossings.filter(c => (this.N.nodes.get(c).priority ?? 'people') === 'people' && this.crossers.get(c)?.size);
        if (busy.length || yields.length) {
            x.want = { res: want, busy, yields };
            x.waitSince ??= t;
            this.stats.waits++;
            return null;
        }
        for (const k of want) {
            this.holder.set(k, id);
            x.held.add(k);
        }
        for (const c of crossings)
            this.vehicleAsks.get(c)?.delete(id);
        const from = x.granted;
        x.granted = end;
        x.want = null;
        if (x.waitSince !== null)
            this.stats.max_wait_s = Math.max(this.stats.max_wait_s, t - x.waitSince);
        x.waitSince = null;
        this.stats.grants++;
        const nodes = x.route.slice(from + 1, end + 1);
        let speed = Infinity;
        for (let i = from; i < end; i++) {
            const a = this.N.nodes.get(x.route[i]).at, b = this.N.nodes.get(x.route[i + 1]).at;
            speed = Math.min(speed, speedLimit(this.N, x.cls, this.N.lanes.get(laneKey(x.route[i], x.route[i + 1])), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]));
        }
        return { waypoints: nodes.map(n => this.N.nodes.get(n).at), nodes, speed };
    }
    /** The mover is at `p`: the nodes of its route it has reached, and what it has left behind given back. */
    moved(id, p) {
        const x = this.mover(id);
        x.p = p;
        if (!x.route)
            return;
        // The furthest node of what it holds that it has come within half a metre of: a node it cut a corner past
        // (a vehicle turning inside a bend) is passed when the next one is reached.
        for (let j = x.granted; j > x.i; j--) {
            const n = this.N.nodes.get(x.route[j]).at;
            if (Math.hypot(n[0] - p[0], n[1] - p[1]) <= 0.5) {
                x.i = j;
                x.at = x.route[j];
                break;
            }
        }
        if (!x.vehicle)
            return;
        // Give back each node and lane behind it once its whole length is clear of them.
        const keep = new Set([`n:${x.at}`]);
        for (let i = x.i; i < x.granted; i++)
            for (const k of this.resources(x.route, i, i + 1))
                keep.add(k);
        // The nodes and lanes behind are kept until the vehicle is a whole length and a clearance past them: what
        // follows it to a node it gave back stands that far behind it (its point may be at its front axle).
        for (let k = x.i - 1; k >= 0; k--) {
            const back = this.N.nodes.get(x.route[k]).at;
            if (Math.hypot(back[0] - p[0], back[1] - p[1]) >= x.length + this.clearance)
                break;
            keep.add(`n:${x.route[k]}`);
            keep.add(`l:${laneKey(x.route[k], x.route[k + 1])}`);
        }
        // A corridor is kept whole while any of its lanes is kept (a vehicle in an aisle holds the aisle).
        for (const k of [...keep])
            if (k.startsWith('l:'))
                for (const l of this.N.corridorOf(k.slice(2))?.lanes ?? [])
                    keep.add(`l:${l}`);
        for (const k of [...x.held])
            if (!keep.has(k)) {
                x.held.delete(k);
                if (this.holder.get(k) === id)
                    this.holder.delete(k);
            }
    }
    arrived(id) {
        const x = this.mover(id);
        return !!x.route && x.i >= x.route.length - 1;
    }
    wantCrossing(id, node) {
        const set = this.crossers.get(node) ?? this.crossers.set(node, new Set()).get(node);
        set.add(id);
        const vehicleIn = this.holder.get(`n:${node}`), prio = this.N.nodes.get(node).priority ?? 'people';
        // A vehicle on it (or holding the lanes through it) always goes first; with vehicles' priority a vehicle asking
        // for it does too.
        if (vehicleIn && this.m.get(vehicleIn)?.vehicle)
            return false;
        if (prio === 'vehicles' && this.vehicleAsks.get(node)?.size)
            return false;
        this.holder.set(`p:${node}:${id}`, id);
        return true;
    }
    leaveCrossing(id, node) {
        this.crossers.get(node)?.delete(id);
        this.holder.delete(`p:${node}:${id}`);
    }
    /**
     * `id` is stopped on the floor by `by` (another mover): a vehicle whose protective field `by` stands in, a person
     * who stands for the vehicle `by` in its way. A wait for-graph edge as a grant's is; `null` ends it.
     */
    blockedBy(id, by, t) {
        const x = this.m.get(id);
        if (!x)
            return;
        if (!by || !this.m.has(by)) {
            x.blocked = null;
            return;
        }
        if (x.blocked?.by !== by)
            x.blocked = { by, since: t };
    }
    /**
     * The vehicle that claims resource `k` against `id`: one that has asked for it for CLAIM_S and more, and longer than
     * `id` has waited (the first to ask has it first). → its id, or null.
     */
    claimant(k, id, t = this.lastT ?? 0) {
        const mine = this.m.get(id)?.waitSince ?? t;
        let best = null, since = Infinity;
        for (const [o, y] of this.m)
            if (o !== id && y.vehicle && y.want && y.waitSince !== null && t - y.waitSince >= CLAIM_S && y.waitSince < mine && y.waitSince < since && y.want.res.includes(k)) {
                best = o;
                since = y.waitSince;
            }
        return best;
    }
    /** How long `id` has waited (s), on a grant or on the floor; null when it does not wait. */
    waitedOf(id, t) {
        const x = this.m.get(id), since = Math.min(x?.waitSince ?? Infinity, x?.blocked?.since ?? Infinity);
        return since === Infinity ? null : t - since;
    }
    /** Who `id` waits for: the holders of what it asks for, the people at the crossings it yields at, and who blocks it on the floor. */
    waitsFor(id) {
        const x = this.m.get(id);
        if (!x)
            return [];
        const out = new Set(x.want ? x.want.busy.map(k => this.holder.get(k) ?? this.claimant(k, id)).filter(Boolean) : []);
        for (const c of x.want?.yields ?? [])
            for (const p of this.crossers.get(c) ?? [])
                out.add(p);
        if (x.blocked)
            out.add(x.blocked.by);
        out.delete(id);
        return [...out];
    }
    /**
     * A deadlock, found and broken (docs/formats.md § a factory floor, "deadlocks"). The wait-for graph has an edge from
     * each mover to each it waits for: on a grant (what it asks for is held), at a crossing (people on it), and on the
     * floor (`blockedBy`: a vehicle stopped by what stands in its field, a person standing for a vehicle). Each cycle of
     * it among movers that have waited 2 s, and each wait longer than `max_wait_s`, is resolved by priority: in a cycle
     * the lowest-priority mover gives way; a person stopped by a vehicle steps aside (a vehicle cannot drive through
     * them); a vehicle waiting on one with nowhere to go asks it to clear. Giving way is, in order: a route around what
     * the others hold, a siding (the nearest free waiting place), or backing off to the node behind it. → [events],
     * each with what resolved it (`resolved_by`, `how`).
     */
    resolve(t) {
        const events = [], graph = new Map([...this.m.keys()].map(id => [id, this.waitsFor(id)]));
        const seen = new Set(), cycles = [];
        // Only movers that have waited 2 s: a wait of one decision is the traffic flowing, not a cycle.
        for (const [id] of this.m)
            if ((this.waitedOf(id, t) ?? 0) < 2)
                graph.set(id, []);
        for (const start of graph.keys()) {
            if (seen.has(start) || !graph.get(start).length)
                continue;
            const stack = [], on = new Map();
            let id = start;
            while (id && !seen.has(id) && !on.has(id)) {
                on.set(id, stack.length);
                stack.push(id);
                id = graph.get(id)?.[0] ?? null;
            }
            if (id && on.has(id))
                cycles.push(stack.slice(on.get(id)));
            for (const s of stack)
                seen.add(s);
        }
        const handled = new Set();
        const seenNow = new Set(cycles.map(c => [...c].sort().join('|')));
        for (const cyc of cycles) {
            const key = [...cyc].sort().join('|');
            if (this.lastCycles?.has(key) && (this.lastTry?.get(key) ?? -Infinity) > t - 5)
                continue;
            (this.lastTry ??= new Map()).set(key, t);
            // A person in it steps aside (none of the vehicles can pass a person); else the lowest priority gives way.
            const person = cyc.find(id => !this.m.get(id).vehicle);
            const order = [...cyc].sort((a, b) => this.m.get(a).priority - this.m.get(b).priority || (a < b ? -1 : 1));
            let victim = person ?? order[0];
            this.stats.deadlocks++;
            let how = person ? this.stepAside(person, cyc) : this.giveWay(victim, cyc, t);
            // The lowest priority can do nothing (no way round, no free siding, nothing behind it): the next one gives way.
            for (const o of order.slice(1)) {
                if (how !== 'none' || person)
                    break;
                victim = o;
                how = this.giveWay(o, cyc, t);
            }
            handled.add(victim);
            events.push({ kind: 'deadlock', at: t, units: cyc, resolved_by: victim, how });
        }
        this.lastCycles = seenNow;
        // A vehicle that waits on one with nowhere to go (it stands, no route: parked, or done) asks it to clear the way:
        // the floor sends it to a free place off the waiter's route (a `clear` event). Waiting for it to move by itself
        // would last for ever.
        for (const [id, x] of this.m)
            if (x.vehicle && (this.waitedOf(id, t) ?? 0) > 3 && !handled.has(id)) {
                const idle = this.waitsFor(id).filter(o => this.m.get(o)?.vehicle && !this.m.get(o).route);
                if (idle.length && (x.askedAt === undefined || t - x.askedAt > 10)) {
                    x.askedAt = t;
                    this.stats.clears = (this.stats.clears ?? 0) + 1;
                    events.push({ kind: 'clear', at: t, units: idle, for: id, route: x.route?.slice(x.granted) ?? [] });
                }
            }
        for (const [id, x] of this.m) {
            const waited = this.waitedOf(id, t);
            if (waited === null || waited <= this.maxWait || handled.has(id))
                continue;
            this.stats.long_waits++;
            const group = [id, ...this.waitsFor(id)];
            let by = id, how = x.vehicle ? this.giveWay(id, group, t) : this.stepAside(id, group);
            // Nothing it can do itself: one it waits for gives way instead (it yields, replans, sides or backs off; a
            // person steps aside; one with nowhere to go is asked to clear).
            for (const o of group.slice(1)) {
                if (how !== 'none')
                    break;
                const y = this.m.get(o);
                by = o;
                how = !y.vehicle ? this.stepAside(o, [o, id]) : y.route ? this.giveWay(o, [o, id], t) : 'clear';
                if (how === 'clear') {
                    this.stats.clears = (this.stats.clears ?? 0) + 1;
                    events.push({ kind: 'clear', at: t, units: [o], for: id, route: x.route?.slice(x.granted) ?? [] });
                }
            }
            events.push({ kind: 'long-wait', at: t, units: group, resolved_by: by, waited_s: Math.round(waited), how });
            if (x.waitSince !== null)
                x.waitSince = t;
            if (x.blocked)
                x.blocked.since = t;
        }
        return events;
    }
    /** A person steps aside off the way of the vehicles of `group` (the floor moves it: `asides`). */
    stepAside(id, group) {
        const x = this.mover(id);
        x.aside = { from: group.filter(o => o !== id && this.m.get(o)?.vehicle) };
        x.blocked = null;
        this.stats.asides = (this.stats.asides ?? 0) + 1;
        return 'step aside';
    }
    /**
     * What a mover stands on and must keep while it gives way: its node, the lane it is on, the next node while its front
     * reaches it, and what is behind it within its length and a clearance.
     */
    standing(x) {
        const onLane = x.p && x.route && x.i < x.route.length - 1 && x.granted > x.i && Math.hypot(x.p[0] - this.N.nodes.get(x.at).at[0], x.p[1] - this.N.nodes.get(x.at).at[1]) > 0.05;
        // Its front reaches the next node only when it faces it: one backing out of a spur faces into it, the next node
        // behind it. Kept as reached, a staging lane's first node, 2.1 m from the lane, was a yielding forklift's to back
        // to, and there its counterweight met one passing on the lane (Factory D, 2026-11-21).
        const chain = x.route && !x.pivots ? this.spurChain(x.route[0]) : null, backing = chain?.size && chain.has(x.route[x.i + 1]);
        const next = onLane ? this.N.nodes.get(x.route[x.i + 1]).at : null, reaches = onLane && !backing && Math.hypot(next[0] - x.p[0], next[1] - x.p[1]) <= (x.reach ?? Infinity);
        const stand = new Set([`n:${x.at}`, ...(onLane ? [`l:${laneKey(x.route[x.i], x.route[x.i + 1])}`] : []), ...(reaches ? [`n:${x.route[x.i + 1]}`] : [])]);
        // And what is behind it within its length and a clearance, as it keeps moving: its body is still over it (an AMR
        // that yielded on a crossing gave back the node 1.3 m behind it, and one out of the kitting spur came onto it).
        for (let k = x.i - 1; x.p && x.route && k >= 0; k--) {
            const back = this.N.nodes.get(x.route[k]).at;
            if (Math.hypot(back[0] - x.p[0], back[1] - x.p[1]) >= x.length + this.clearance)
                break;
            stand.add(`n:${x.route[k]}`);
            stand.add(`l:${laneKey(x.route[k], x.route[k + 1])}`);
        }
        return { stand, reaches };
    }
    /**
     * `id` gives way: what it holds ahead that another of `group` asks for, given back (it waits 3 s before it asks
     * again); else a route around what the others hold; else a siding (the nearest free waiting zone); else backing off.
     */
    giveWay(id, group, t = 0) {
        const x = this.mover(id), others = new Set();
        const wanted = new Set(group.filter(o => o !== id).flatMap(o => this.m.get(o)?.want?.res ?? []));
        // What it stands on is kept: its node, and the lane to the next once it is on it (its node is passed within half
        // a metre of it, so a vehicle a few centimetres past its node is already on the next lane: one that gave that lane
        // back at 0.48 m was met there by an AMR coming out of a pick spur). The next node too while its front reaches it
        // (`reach`: a forklift's forks and a clearance; a mover without one, an AMR, keeps it); further, it is given back (a forklift 0.5 m into a 3.5 m lane that kept the node at its end held
        // the spur mouth another backed out to, and the two yielded to each other 50 times).
        const { stand, reaches } = this.standing(x);
        if (x.route && [...x.held].some(k => !stand.has(k) && wanted.has(k))) {
            for (const k of [...x.held])
                if (!stand.has(k)) {
                    x.held.delete(k);
                    if (this.holder.get(k) === id)
                        this.holder.delete(k);
                }
            x.granted = Math.min(x.granted, x.i + (reaches ? 1 : 0));
            x.want = null;
            x.holdOff = t + 3;
            this.stats.yields = (this.stats.yields ?? 0) + 1;
            return 'yield';
        }
        for (const o of group)
            if (o !== id)
                for (const k of this.m.get(o)?.held ?? [])
                    if (k.startsWith('n:'))
                        others.add(k.slice(2));
        const from = x.route?.[x.granted] ?? x.at, to = x.to;
        if (to && from !== to) {
            const route = planRoute(this.N, x.cls, from, to, { avoid: others });
            if (route && route.join() !== x.route.slice(x.granted).join()) {
                x.route = [...x.route.slice(0, x.granted), ...route];
                x.want = null;
                this.stats.replans++;
                return 'route';
            }
        }
        // A siding: the nearest waiting zone nobody holds, reached without what the others hold.
        const here = this.N.nodes.get(from).at;
        const free = n => !this.holder.has(`n:${n}`) || this.holder.get(`n:${n}`) === id;
        // A siding: a waiting place, or a free parking bay (a forklift's).
        // Not the siding it is already bound for: sending it there again changes nothing, and the wait goes on.
        const sides = [...this.N.nodes.values()].filter(n => (n.kind === 'wait' || n.kind === 'park') && free(n.id) && !this.claimOf(n.id, id) && n.id !== from && n.id !== to)
            .sort((a, b) => Math.hypot(a.at[0] - here[0], a.at[1] - here[1]) - Math.hypot(b.at[0] - here[0], b.at[1] - here[1]));
        for (const s of sides) {
            const route = planRoute(this.N, x.cls, from, s.id, { avoid: others });
            if (!route)
                continue;
            x.route = [...x.route.slice(0, x.granted), ...route];
            x.to = s.id;
            // Where it was going: kept from its first siding (a second siding's `to` is the first siding).
            x.then = x.then ?? to;
            x.want = null;
            this.stats.sidings++;
            return `siding ${s.id}`;
        }
        // Backing off: to the node behind it on its route (what it came by), giving back what it held ahead, then on.
        // Not against a one-way lane: no vehicle backs the wrong way down a one-way aisle.
        if (x.route && x.i > 0 && !this.N.lanes.get(laneKey(x.route[x.i - 1], x.at))?.oneway) {
            const back = x.route[x.i - 1], final = x.then ?? to;
            if (!this.holder.has(`n:${back}`) || this.holder.get(`n:${back}`) === id) {
                this.stop(id);
                x.route = [x.at, back];
                x.i = 0;
                x.granted = 0;
                x.to = back;
                x.then = final;
                x.reverse = true;
                this.stats.backoffs = (this.stats.backoffs ?? 0) + 1;
                return `back off to ${back}`;
            }
        }
        return 'none';
    }
    /** A mover that reached a siding plans on to where it was going: → true while it is still on its way there. */
    resume(id) {
        const x = this.mover(id);
        if (x.then && this.arrived(id)) {
            const to = x.then;
            // Not sent on yet (its way is another's for now): it stays bound there and asks again.
            if (this.go(id, to, x.at))
                return true;
            x.then = x.refused === 'held' ? to : null;
            return !!x.then;
        }
        return false;
    }
    /** Give back everything `id` holds but its node. */
    stop(id) {
        const x = this.mover(id);
        this.unsweep(id);
        for (const k of [...x.held])
            if (k !== `n:${x.at}`) {
                x.held.delete(k);
                if (this.holder.get(k) === id)
                    this.holder.delete(k);
            }
        x.route = null;
        x.then = null;
        x.want = null;
        x.waitSince = null;
    }
}

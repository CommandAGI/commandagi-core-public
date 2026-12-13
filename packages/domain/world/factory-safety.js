/**
 * THE SAFETY MONITOR OF A FACTORY FLOOR (docs/formats.md § a factory floor, "safety"): what it watches on every
 * look at the floor, and the events it records.
 *
 *   stopping distance   d = v · t_react + v² / (2 · a_brake): how far a vehicle at speed v goes before it stands.
 *   speed near people   a vehicle within `near_m` of a person goes no faster than `near_speed`.
 *   exclusion           a vehicle's own exclusion zone (its footprint grown by `exclusion_m`, and under its load
 *                       while its forks are raised) and the floor's exclusion zones hold no person while it works.
 *
 * The events (each `{ kind, at (s), units, … }`, recorded by the floor as an `event` command of its principal):
 *
 *   collision           a vehicle's footprint touches a person (while it works or moves: a person loading an AMR that
 *                       stands at its stop is at work beside it), another vehicle, or a fixed thing it was not docking to
 *   near-miss           a moving vehicle (above `moving` m/s) comes within `near_miss_m` of a person, or two moving
 *                       vehicles within half of it
 *   stopping-distance   a vehicle whose stopping distance is longer than its clear way to a person ahead
 *   speed               a vehicle faster than its limit where it is (its class, its lane, a speed zone), by more than 10 %
 *   speed-near-person   a vehicle faster than `near_speed` within `near_m` of a person
 *   exclusion           a person inside a working vehicle's exclusion, or inside an exclusion zone while a vehicle of
 *                       its classes is in it
 *   ppe                 a person inside a ppe zone without what it lists
 *
 * One event per kind and pair of units until they have been apart (or clear) for `repeat_s`. Pure: no DOM, no engine.
 */
import { inside, MOVER_CLASSES } from './factory-traffic.js';

export const SAFETY_DEFAULTS = Object.freeze({ react_s: 0.5, brake_m_s2: 1.5, near_m: 3, near_speed: 1.0, near_miss_m: 0.5, exclusion_m: 0.5, moving: 0.2, repeat_s: 5 });
export const SAFETY_FIELDS = Object.freeze(Object.keys(SAFETY_DEFAULTS));
export const EVENT_KINDS = Object.freeze(['collision', 'near-miss', 'stopping-distance', 'speed', 'speed-near-person', 'exclusion', 'ppe']);

export function safetyProblems(s, where = 'floor') {
    if (s === undefined)
        return [];
    if (!s || typeof s !== 'object')
        return [`${where}: safety is { ${SAFETY_FIELDS.join(', ')} }`];
    const out = [];
    for (const [k, v] of Object.entries(s))
        if (!SAFETY_FIELDS.includes(k))
            out.push(`${where}: safety has no field ${k}`);
        else if (!(Number.isFinite(v) && v >= 0))
            out.push(`${where}: safety.${k} is a number, 0 or more`);
    return out;
}
/** How far a vehicle at `v` m/s goes before it stands (m). */
export const stoppingDistance = (v, { react_s, brake_m_s2 } = SAFETY_DEFAULTS) => Math.abs(v) * react_s + v * v / (2 * brake_m_s2);

/** The four corners of a footprint: centre p, heading yaw, length L, width W, grown by g. */
export function footprint(p, yaw, L, W, g = 0) {
    const c = Math.cos(yaw), s = Math.sin(yaw), hl = L / 2 + g, hw = W / 2 + g;
    return [[hl, hw], [-hl, hw], [-hl, -hw], [hl, -hw]].map(([x, y]) => [p[0] + c * x - s * y, p[1] + s * x + c * y]);
}
/** Distance from a point to a footprint (0 inside), and where it is in the footprint's frame. */
export function toFootprint(q, p, yaw, L, W) {
    const c = Math.cos(yaw), s = Math.sin(yaw), dx = q[0] - p[0], dy = q[1] - p[1];
    const x = c * dx + s * dy, y = -s * dx + c * dy, ex = Math.max(0, Math.abs(x) - L / 2), ey = Math.max(0, Math.abs(y) - W / 2);
    return { d: Math.hypot(ex, ey), x, y };
}
/** Distance between two footprints (0 when they overlap), by their corners and the separating axes. */
export function betweenFootprints(a, b) {
    const A = footprint(a.p, a.yaw, a.length, a.width), B = footprint(b.p, b.yaw, b.length, b.width);
    let d = Infinity;
    for (const q of A)
        d = Math.min(d, toFootprint(q, b.p, b.yaw, b.length, b.width).d);
    for (const q of B)
        d = Math.min(d, toFootprint(q, a.p, a.yaw, a.length, a.width).d);
    // Corners outside each other can still overlap (a cross): the separating axis test says so.
    if (d > 0) {
        const axes = [a.yaw, a.yaw + Math.PI / 2, b.yaw, b.yaw + Math.PI / 2];
        const sep = axes.some(t => {
            const u = [Math.cos(t), Math.sin(t)], pa = A.map(q => q[0] * u[0] + q[1] * u[1]), pb = B.map(q => q[0] * u[0] + q[1] * u[1]);
            return Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa);
        });
        if (!sep)
            d = 0;
    }
    return d;
}

/**
 * The monitor. `observe(t, { people, vehicles })`, each person { id, p: [x, y], ppe: [..] }, each vehicle { id, cls,
 * p, yaw, v (forward m/s), length, width, limit (m/s where it is), forks? (m, raised height), working? (true while
 * it moves or handles a load), docking? (true while it is meant to touch what it docks to), riders? (the people seated
 * in it: its driver) } → [events].
 * `counts` keeps every kind's count; `closest` the closest approach of a vehicle to a person (m).
 */
export class SafetyMonitor {
    constructor(spec = {}, zones = []) {
        this.k = { ...SAFETY_DEFAULTS, ...spec };
        this.zones = zones;
        this.open = new Map(); // `${kind}|${a}|${b}` → last time it held
        this.counts = Object.fromEntries(EVENT_KINDS.map(k => [k, 0]));
        this.closest = Infinity;
        this.closestMoving = Infinity;
    }
    emit(out, t, kind, units, extra = {}) {
        const key = `${kind}|${[...units].sort().join('|')}`, last = this.open.get(key);
        this.open.set(key, t);
        if (last !== undefined && t - last < this.k.repeat_s)
            return;
        this.counts[kind]++;
        out.push({ kind, at: Math.round(t * 1000) / 1000, units, ...extra });
    }
    observe(t, { people = [], vehicles = [] }) {
        const K = this.k, out = [];
        for (const v of vehicles) {
            const speed = Math.abs(v.v ?? 0), stop = stoppingDistance(speed, K), dir = Math.sign(v.v || 1);
            if (v.limit && speed > v.limit * 1.1 + 0.05)
                this.emit(out, t, 'speed', [v.id], { speed: round(speed), limit: round(v.limit) });
            let nearPerson = false;
            for (const h of people) {
                // Its own driver (seated in it) is not a person in its way.
                if (v.riders?.includes(h.id))
                    continue;
                const f = toFootprint(h.p, v.p, v.yaw, v.length, v.width), d = Math.max(0, f.d - 0.25);
                this.closest = Math.min(this.closest, d);
                if (speed > K.moving)
                    this.closestMoving = Math.min(this.closestMoving, d);
                // A person against a vehicle that stands for them (stopped at its stop to be loaded, or giving way: not
                // working) is a person at work beside it, as a loader at an AMR's deck; against one that works, a collision.
                if (d <= 0.02 && (v.working !== false || speed > K.moving))
                    this.emit(out, t, 'collision', [v.id, h.id], { distance: round(d), speed: round(speed) });
                else if (speed > K.moving && d < K.near_miss_m)
                    this.emit(out, t, 'near-miss', [v.id, h.id], { distance: round(d), speed: round(speed) });
                if (d < K.near_m)
                    nearPerson = true;
                // Ahead in the way it goes, within its width and a margin: the clear way it has to that person.
                const ahead = dir * f.x - v.length / 2;
                if (ahead > 0 && Math.abs(f.y) < v.width / 2 + 0.4 && speed > K.moving && stop > ahead)
                    this.emit(out, t, 'stopping-distance', [v.id, h.id], { stopping: round(stop), clear: round(ahead), speed: round(speed) });
                const grow = K.exclusion_m, inOwn = Math.abs(f.x) < v.length / 2 + grow && Math.abs(f.y) < v.width / 2 + grow;
                const underLoad = (v.forks ?? 0) > 0.3 && f.x > v.length / 2 - 0.2 && f.x < v.length / 2 + 1.4 && Math.abs(f.y) < v.width / 2 + 0.3;
                if ((v.working && inOwn && d > 0.02) || underLoad)
                    this.emit(out, t, 'exclusion', [v.id, h.id], { why: underLoad ? 'under a raised load' : 'inside its exclusion', distance: round(d) });
            }
            if (nearPerson && speed > K.near_speed * 1.1 + 0.05)
                this.emit(out, t, 'speed-near-person', [v.id], { speed: round(speed), limit: K.near_speed });
        }
        for (let i = 0; i < vehicles.length; i++)
            for (let j = i + 1; j < vehicles.length; j++) {
                const a = vehicles[i], b = vehicles[j], d = betweenFootprints(a, b);
                if (d <= 0.01 && !(a.docking && b.docking))
                    this.emit(out, t, 'collision', [a.id, b.id], { distance: round(d) });
                else if (d < K.near_miss_m / 2 && Math.abs(a.v ?? 0) > K.moving && Math.abs(b.v ?? 0) > K.moving)
                    this.emit(out, t, 'near-miss', [a.id, b.id], { distance: round(d) });
            }
        for (const z of this.zones) {
            if (z.kind === 'exclusion') {
                const active = vehicles.filter(v => (!z.classes || z.classes.includes(v.cls)) && inside(v.p, z.area));
                if (active.length)
                    for (const h of people)
                        if (inside(h.p, z.area))
                            this.emit(out, t, 'exclusion', [h.id, ...active.map(v => v.id)], { zone: z.id });
            }
            else if (z.kind === 'ppe')
                for (const h of people)
                    if (inside(h.p, z.area)) {
                        const missing = z.ppe.filter(x => !(h.ppe ?? []).includes(x));
                        if (missing.length)
                            this.emit(out, t, 'ppe', [h.id], { zone: z.id, missing });
                    }
        }
        return out;
    }
}
const round = x => Math.round(x * 1000) / 1000;
export { MOVER_CLASSES };

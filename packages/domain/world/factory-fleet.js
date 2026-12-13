/**
 * THE FLEET MANAGER OF A FACTORY FLOOR'S MOBILE ROBOTS (docs/formats.md § a factory floor, "fleet"): which AMR takes
 * which job, and when each one charges.
 *
 *   battery     each AMR's charge, in watt-hours: it spends `wh_per_m` for each metre it moves (read from the run's
 *               frames, so a robot that waits spends none of that) and `idle_w` all the time, and gains `charge_w`
 *               while it is docked at a charger.
 *   allocation  a job goes to the free robot that reaches its first station soonest (its route's time on the network),
 *               among those whose charge after the job stays above `reserve`; ties go to the robot with more charge,
 *               then by id. Jobs are taken oldest first.
 *   charging    a robot under `low` goes to the nearest free charger (none sent there, none standing on it) once it
 *               is free; it leaves at `full`, or at `ready` when a job waits that no other robot can take.
 *
 * Pure: no DOM, no engine.
 */
import { planRoute, MOVER_CLASSES } from './factory-traffic.js';

export const FLEET_DEFAULTS = Object.freeze({ low: 0.25, ready: 0.5, full: 0.9, reserve: 0.15 });
export const BATTERY_FIELDS = Object.freeze(['wh', 'soc', 'wh_per_m', 'idle_w', 'charge_w']);

export function batteryProblems(b, where) {
    if (b === undefined)
        return [];
    const out = [];
    for (const k of Object.keys(b ?? {}))
        if (!BATTERY_FIELDS.includes(k))
            out.push(`${where}: battery has no field ${k}`);
    for (const k of ['wh', 'wh_per_m', 'idle_w', 'charge_w'])
        if (!(Number.isFinite(b?.[k]) && b[k] >= 0))
            out.push(`${where}: battery.${k} is a number, 0 or more`);
    if (b?.soc !== undefined && !(b.soc >= 0 && b.soc <= 1))
        out.push(`${where}: battery.soc is from 0 to 1`);
    return out;
}

export class Fleet {
    /** robots: [{ id, cls, battery: { wh, soc?, wh_per_m, idle_w, charge_w } }]; chargers: [node ids]. */
    constructor(N, robots, chargers, k = {}) {
        this.N = N;
        this.k = { ...FLEET_DEFAULTS, ...k };
        this.chargers = chargers;
        this.r = new Map(robots.map(r => [r.id, { ...r, soc: r.battery.soc ?? 1, job: null, charging: null, odo: 0, last: null, charged_wh: 0, spent_wh: 0 }]));
        this.charger = new Map(); // charger node → robot id
        this.queue = [];
        this.done = [];
        this.stats = { jobs: 0, charges: 0, assigned: 0 };
    }
    /** A job: { id, stations: [node ids], … } waits for a robot. */
    add(job, t) {
        this.queue.push({ ...job, queued: t });
        this.stats.jobs++;
    }
    /** The robot moved to `p` over `dt` seconds, docked to a charger or not: its charge. */
    tick(id, p, dt) {
        const r = this.r.get(id), b = r.battery;
        if (r.last)
            r.odo += Math.hypot(p[0] - r.last[0], p[1] - r.last[1]);
        const moved = r.last ? Math.hypot(p[0] - r.last[0], p[1] - r.last[1]) : 0;
        r.last = p;
        let wh = moved * b.wh_per_m + b.idle_w * dt / 3600;
        r.spent_wh += wh;
        if (r.charging?.docked) {
            const gain = b.charge_w * dt / 3600;
            r.charged_wh += gain;
            wh -= gain;
        }
        r.soc = Math.max(0, Math.min(1, r.soc - wh / b.wh));
    }
    /** Seconds for robot r to reach node `to` from node `from` on the network. */
    eta(r, from, to) {
        const route = planRoute(this.N, r.cls, from, to);
        if (!route)
            return Infinity;
        let s = 0;
        for (let i = 0; i + 1 < route.length; i++) {
            const a = this.N.nodes.get(route[i]).at, b = this.N.nodes.get(route[i + 1]).at;
            s += Math.hypot(b[0] - a[0], b[1] - a[1]) / (MOVER_CLASSES[r.cls].speed);
        }
        return s;
    }
    /** Metres of the job's way from `from` through its stations. */
    jobMetres(r, from, job) {
        let m = 0, at = from;
        for (const s of job.stations) {
            const route = planRoute(this.N, r.cls, at, s);
            if (!route)
                return Infinity;
            for (let i = 0; i + 1 < route.length; i++) {
                const a = this.N.nodes.get(route[i]).at, b = this.N.nodes.get(route[i + 1]).at;
                m += Math.hypot(b[0] - a[0], b[1] - a[1]);
            }
            at = s;
        }
        return m;
    }
    /**
     * Decide: which free robot takes which waiting job, and which robot goes to charge or leaves its charger.
     * `where(id)` → the node a robot is at (null while it moves). → [{ robot, job } | { robot, charge: node } | { robot, unplug: node }].
     */
    decide(t, where, ready = () => true) {
        const out = [], K = this.k;
        const free = id => { const r = this.r.get(id); return !r.job && !r.charging && where(id) !== null; };
        // Jobs, oldest first (those `ready` says may start), each to the robot that reaches it soonest and can do it on
        // its charge.
        for (const job of [...this.queue]) {
            if (!ready(job))
                continue;
            let best = null;
            for (const [id, r] of this.r) {
                const at = where(id), plugged = r.charging && r.soc >= K.ready && r.charging.docked;
                if (at === null || r.job || (r.charging && !plugged))
                    continue;
                const need = this.jobMetres(r, at, job) * r.battery.wh_per_m / r.battery.wh;
                if (!(r.soc - need > K.reserve))
                    continue;
                const eta = this.eta(r, at, job.stations[0]);
                if (!best || eta < best.eta - 1e-9 || (Math.abs(eta - best.eta) < 1e-9 && (r.soc > best.r.soc || (r.soc === best.r.soc && id < best.id))))
                    best = { id, r, eta };
            }
            if (!best)
                continue;
            if (best.r.charging) {
                out.push({ robot: best.id, unplug: best.r.charging.node });
                this.charger.delete(best.r.charging.node);
                best.r.charging = null;
            }
            best.r.job = { ...job, started: t };
            this.queue.splice(this.queue.indexOf(job), 1);
            this.stats.assigned++;
            out.push({ robot: best.id, job: best.r.job });
        }
        // Low robots to the nearest free charger; full robots off theirs.
        for (const [id, r] of this.r) {
            if (r.charging?.docked && r.soc >= K.full) {
                out.push({ robot: id, unplug: r.charging.node });
                this.charger.delete(r.charging.node);
                r.charging = null;
                continue;
            }
            if (!free(id) || r.soc >= K.low)
                continue;
            // A charger another robot stands on is not free, whether or not the fleet sent it there: sent to the charger
            // an AMR had stood on since the start, a low one waited at its pack station 3 minutes and failed (the
            // logistics hall, 159 s).
            const at = where(id), open = this.chargers.filter(c => !this.charger.has(c) && ![...this.r.keys()].some(o => o !== id && where(o) === c));
            const c = open.map(c => ({ c, eta: this.eta(r, at, c) })).sort((a, b) => a.eta - b.eta || (a.c < b.c ? -1 : 1))[0];
            if (!c || c.eta === Infinity)
                continue;
            this.charger.set(c.c, id);
            r.charging = { node: c.c, docked: false, since: t };
            this.stats.charges++;
            out.push({ robot: id, charge: c.c });
        }
        return out;
    }
    /** The robot is docked at its charger (it charges from now). */
    docked(id) {
        const r = this.r.get(id);
        if (r.charging)
            r.charging.docked = true;
    }
    /** The robot finished its job. */
    finish(id, t) {
        const r = this.r.get(id);
        if (r.job)
            this.done.push({ ...r.job, robot: id, finished: t });
        r.job = null;
    }
}

/**
 * The bridge between an `operations` system and the scene's physics (docs/factories.md § the bridge). It makes the
 * plant and the visible world agree in both directions at each engine step:
 *
 * - operations → physics: an entity that stands in a location with a `zone` is a body of its item's pool, put in the
 *   zone's next free slot when it arrives there; an entity that leaves the plant (consumed, shipped, scrapped) or goes
 *   to a location with no zone is parked (its body disabled). So a depleted pallet is physically empty. A conveyor
 *   with a `drive` runs its belt's joint while its head can go on and stops it while the next location is full, so a
 *   blocked machine stops its upstream belt in the engine.
 * - physics → operations: an entity's body that a unit (a G1, a person, a vehicle, a force drag) put into another
 *   location's zone is moved there in the plant (`ops_move`), and a physical member's task is done when its entities
 *   stand in its destination's zone. A scene interlock that trips holds the stations whose machines it guards
 *   (`ops_estop`), and its clearing releases them.
 *
 * The bridge holds no state the run needs: it is a function of the engine's bodies and the plant's view, so a saved
 * engine replayed from its history makes the same moves (sim-save.js). Its acts are not commands of the history; what
 * they change is recorded as the plant's events (`move` with `by`, `estop` with `by: interlock:<name>`).
 */
import { resolvedOps } from '../../domain/world/sim-ops.js';

/** At most this many bodies of one item: a zone holds what fits, and the frame stays a frame. */
export const OPS_POOL_MAX = 512;
const halfOf = sh => sh.type === 'box' ? [sh.hx, sh.hy, sh.hz] : sh.type === 'sphere' ? [sh.r, sh.r, sh.r] : sh.type === 'cylinder' ? [sh.r, sh.r, sh.half] : [sh.r, sh.r, sh.half + sh.r];
/** A pool body's half sizes: its shape's, or the size its units are drawn at. */
const half = body => body.units ? body.size.map(v => v / 2) : halfOf(body.shape);
/** The id of the k-th body of a pool in a system: an item's (`pool` its id) or an item's at an op's stage (`<item>__<op>`). */
export const poolBodyId = (system, pool, k) => `${poolPrefix(system, pool)}${k}`;
/**
 * What every body of a pool's id starts with: a scene's ids are lower case, digits and '-', at most 48, so the pool is
 * written short and kept apart from any other by a hash of the system and the pool.
 */
export function poolPrefix(system, pool) {
    let h = 0x811c9dc5;
    for (const c of `${system}|${pool}`)
        h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    const slug = String(pool).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'p';
    return `ops-${slug}-${h.toString(36).slice(0, 6)}-`;
}
/** Each pool of a system: { key, item, shape }: an item's body, and each op's `body` (what the item is after that op). */
export function opsPools(y) {
    const out = [];
    for (const it of y.items ?? [])
        if (it.body)
            out.push({ key: it.id, item: it.id, body: it.body });
    for (const r of y.routings ?? [])
        for (const op of r.ops ?? [])
            if (op.body)
                out.push({ key: `${r.item}__${op.id}`, item: r.item, body: op.body });
    return out;
}
/** A system's numbers as the bridge reads them (its `$parameters` resolved from the scene's). */
const resolved = (y, scene) => resolvedOps(y, scene.parameters ?? {});
/** Whether a system has anything the physics shows: a zone, a belt or a station's fixture. */
export const opsPhysical = y => (y.locations ?? []).some(l => l.zone || l.drive) || (y.stations ?? []).some(st => st.zone);
/**
 * The scene with each operations system's pools of bodies added: for each item with a `body`, as many bodies as its
 * zones can hold (at most OPS_POOL_MAX), parked far below the floor until the bridge places them.
 */
export function opsScene(scene) {
    const systems = (scene.systems ?? []).filter(y => y.kind === 'operations' && opsPhysical(y));
    if (!systems.length)
        return scene;
    const bodies = [...(scene.bodies ?? [])];
    for (const y0 of systems) {
        // What the zones hold, and in each machine of a station whose fixture the scene shows its largest load (a batch op's).
        const y = resolved(y0, scene), load = st => Math.max(1, ...(y.routings ?? []).flatMap(r => (r.ops ?? []).filter(o => o.station === st.id).map(o => o.batch ?? 1)));
        const room = (y.locations ?? []).filter(l => l.zone).reduce((a, l) => a + l.capacity, 0) + (y.stations ?? []).filter(st => st.zone).reduce((a, st) => a + (st.units?.length ?? st.machines ?? 0) * load(st), 0);
        for (const pool of opsPools(y).filter(p => !p.body.units)) {
            const n = Math.min(OPS_POOL_MAX, room);
            for (let k = 0; k < n; k++)
                bodies.push({ id: poolBodyId(y.id, pool.key, k), shape: structuredClone(pool.body.shape), at: [k * 0.5, 0, -1000], ...(pool.body.mass !== undefined ? { mass: pool.body.mass } : {}), ...(pool.body.color ? { color: pool.body.color } : {}) });
        }
    }
    return { ...scene, bodies };
}
/**
 * How far below its origin (its centre of mass) a body's shape reaches, upright (m, ≥ 0), or null for a shape this does
 * not read. A unit's body (a pallet load) has its mass high, not at the middle of the size it is drawn at.
 */
export function depthOf(shape) {
    if (!shape)
        return null;
    if (shape.type === 'box')
        return shape.hz;
    if (shape.type === 'sphere')
        return shape.r;
    if (shape.type === 'cylinder')
        return shape.half;
    if (shape.type === 'capsule')
        return shape.half + shape.r;
    if (Array.isArray(shape.pieces) && shape.pieces.length)
        return -Math.min(...shape.pieces.flatMap(pc => pc.map(v => v[2])));
    return null;
}
/**
 * Parking a body out of the world: it is moved far below the floor and disabled once a step of the world has moved its
 * colliders there. One disabled where it stood (and moved after) left its colliders where it stood, a solid nothing
 * showed (Factory D, 2026-11-21: the pallets the plant's travel-time reach trucks took from a staging lane stayed at its
 * mouth so, and a forklift turning into the lane climbed them and fell on its side). → { park(id, at), settle(), has(id),
 * forget(id) }: settle() before each read of the world.
 */
export function createParking(engine) {
    const parked = new Map();
    return {
        park(id, at) {
            const e = engine.bodies.get(id);
            e.rb.raw.setEnabled(true);
            e.rb.setTranslation({ x: at[0], y: at[1], z: at[2] }, true);
            e.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
            parked.set(id, engine.step_ ?? 0);
        },
        settle() {
            for (const [id, step] of parked)
                if ((engine.step_ ?? 0) > step) {
                    engine.bodies.get(id).rb.raw.setEnabled(false);
                    parked.delete(id);
                }
        },
        has: id => parked.has(id),
        forget: id => parked.delete(id),
    };
}
/**
 * The slot positions of a zone (a location's, a station's fixture) for a body: a grid from the zone's floor up, x first.
 * `depth`: how far below its origin the body reaches (depthOf); else half its size. A pallet load placed at half its
 * height stood 4 cm into what held it (its mass is high), and fell through a trailer's floor.
 */
function slotsOf(l, body, depth = null) {
    const h = body ? half(body) : [0.05, 0.05, 0.05];
    if (depth !== null)
        h[2] = depth;
    const pitch = l.slots?.pitch ?? h.map(x => 2 * x + 0.01), c = l.zone.center, s = l.zone.size;
    const n = [0, 1, 2].map(i => Math.max(1, Math.floor((s[i] + 1e-9) / pitch[i])));
    return k => {
        const ix = k % n[0], iy = Math.floor(k / n[0]) % n[1], iz = Math.floor(k / (n[0] * n[1]));
        return [c[0] - s[0] / 2 + pitch[0] * (ix + 0.5), c[1] - s[1] / 2 + pitch[1] * (iy + 0.5), c[2] - s[2] / 2 + h[2] + pitch[2] * iz + 0.001];
    };
}
const inside = (p, z) => [0, 1, 2].every(i => Math.abs(p[i] - z.center[i]) <= z.size[i] / 2 + 1e-6);
/**
 * Joins the system `sys` (an engine system: `{ spec, kernel }`) to `engine`. `read()` runs before the plant's step,
 * `write()` after it (sim-engine.js step).
 */
export function createOpsBridge(engine, sys) {
    const spec = resolved(sys.spec, engine.scene), id = spec.id;
    const items = new Map(spec.items.map(i => [i.id, i])), locs = new Map(spec.locations.map(l => [l.id, l]));
    const stations = new Map(spec.stations.map(st => [st.id, st])), pools = new Map(opsPools(spec).map(p => [p.key, p]));
    const zoned = spec.locations.filter(l => l.zone), slotFns = new Map();
    /** The pool an entity's body comes from now: its stage's, else its item's. */
    const poolKey = e => e.stage && pools.has(`${e.item}__${e.stage}`) ? `${e.item}__${e.stage}` : pools.has(e.item) ? e.item : boundPool.get(e.id) ?? (e.from && pools.has(e.from.slice(0, e.from.lastIndexOf('#'))) ? e.from.slice(0, e.from.lastIndexOf('#')) : null);
    // A zone's slots for a pool's body: `where` is a location, or a station (its fixture).
    const zoneOf = where => locs.get(where)?.zone ?? stations.get(where)?.zone;
    const slotAt = (where, pool, k) => { const key = `${where}/${pool}`; if (!slotFns.has(key))
        slotFns.set(key, slotsOf({ zone: zoneOf(where), slots: locs.get(where)?.slots }, pools.get(pool)?.body, depthOfPool(pool))); return slotFns.get(key)(k); };
    const free = new Map(), bound = new Map(), boundPool = new Map(), lastLoc = new Map(), holder = new Map(), belts = new Map(), ours = new Map();
    // A pool of units: each unit's first body (a pallet load, a tote: one body each) is an entity's body.
    const firstBodyOf = new Map();
    for (const b of engine.scene.bodies ?? [])
        if (b.unit && !firstBodyOf.has(b.unit))
            firstBodyOf.set(b.unit, b.id);
    // A pool of units: how far below its origin its unit's first body reaches (each unit of a pool is of one definition;
    // a turn about the vertical does not change it).
    const specOf = new Map((engine.scene.bodies ?? []).map(b => [b.id, b]));
    const depthOfPool = pool => { const u = pools.get(pool)?.body?.units?.[0], b = u && specOf.get(firstBodyOf.get(u)); return b && Math.hypot(b.rot?.[0] ?? 0, b.rot?.[1] ?? 0) < 1e-6 ? depthOf(b.shape) : null; };
    // Pools that name the same units (three carriers' orders in one kind of tote) share one list of free bodies.
    const shared = new Map(), owner = new Map();
    for (const pool of pools.values()) {
        const sig = pool.body.units ? pool.body.units.join('|') : null;
        if (sig && shared.has(sig)) {
            free.set(pool.key, shared.get(sig));
            continue;
        }
        const list = [];
        if (sig)
            shared.set(sig, list);
        for (const u of pool.body.units ?? []) {
            if (owner.has(u) && owner.get(u) !== sig)
                throw Error(`system ${id}: unit ${u} is in two pools of bodies that are not the same list`);
            owner.set(u, sig);
        }
        if (pool.body.units)
            for (const u of [...pool.body.units].reverse()) {
                const b = firstBodyOf.get(u);
                if (!b || !engine.bodies.has(b))
                    throw Error(`system ${id}: item ${pool.item}'s body names unit ${u}, which is no free body of the scene`);
                list.push(b);
            }
        else
            for (let k = 0; engine.bodies.has(poolBodyId(id, pool.key, k)); k++)
                list.push(poolBodyId(id, pool.key, k));
        free.set(pool.key, list);
    }
    const entry = b => engine.bodies.get(b);
    const parking = createParking(engine), parkedAt = new Map();
    function park(b) {
        // Each at a spot of its own down there, so the step they share apart does not throw them into each other.
        if (!parkedAt.has(b))
            parkedAt.set(b, parkedAt.size);
        const k = parkedAt.get(b);
        parking.park(b, [(k % 200) * 2, Math.floor(k / 200) * 2, -1000]);
    }
    const settleParked = () => parking.settle();
    for (const list of free.values())
        for (const b of list)
            park(b);
    function place(b, at, yaw = 0) {
        const e = entry(b);
        parking.forget(b);
        e.rb.raw.setEnabled(true);
        e.rb.setTranslation({ x: at[0], y: at[1], z: at[2] }, true);
        e.rb.setRotation({ x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) }, true);
        e.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
        e.rb.raw.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    const zoneAt = p => zoned.find(l => inside(p, l.zone))?.id ?? null;
    const pos = b => { const t = entry(b).rb.translation(); return [t.x, t.y, t.z]; };
    /** Entities placed but not bodies: their pool ran out. A plant whose zones hold more than its pool is refused at build. */
    const api = { unplaced: 0, bodyOf: e => bound.get(e) ?? null, entityOf: b => { for (const [e, x] of bound)
            if (x === b)
                return e; return null; } };
    let view = sys.kernel.view();
    /** Physics into the plant: what was carried where, a physical task done, an interlock's hold. */
    api.read = () => {
        settleParked();
        for (const r of engine.robots)
            if (r.held)
                for (const [e, b] of bound)
                    if (entry(b) === r.held.body)
                        holder.set(e, r.id);
        if (engine.grab?.body)
            for (const [e, b] of bound)
                if (entry(b) === engine.grab.body)
                    holder.set(e, 'drag');
        const loc = new Map(view.entities.map(e => [e.id, e.loc])), tasks = new Map(view.tasks.map(t => [t.id, t]));
        for (const [e, b] of bound) {
            const at = loc.get(e);
            if (at === undefined || at.startsWith('@'))
                continue;
            if (engine.robots.some(r => r.held && entry(b) === r.held.body) || engine.grab?.body === entry(b))
                continue;
            const z = zoneAt(pos(b));
            if (!z)
                continue;
            if (at.startsWith('~')) {
                const t = tasks.get(at.slice(1));
                if (!t || z === t.from)
                    continue;
            }
            else if (z === at)
                continue;
            sys.kernel.command({ verb: 'ops_move', system: id, entity: e, to: z, by: holder.get(e) ?? null });
            lastLoc.set(e, z);
        }
        for (const m of view.machines) {
            const r = engine.robots.find(x => x.id === m.id);
            if (!r)
                continue;
            const trip = r.tripped?.size ? [...r.tripped][0] : null, held = ours.get(m.id) ?? null;
            if (trip && !held && m.state !== 'e-stopped') {
                sys.kernel.command({ verb: 'ops_estop', system: id, machine: m.id, on: true, by: `interlock:${trip}` });
                ours.set(m.id, trip);
            }
            else if (!trip && held) {
                sys.kernel.command({ verb: 'ops_estop', system: id, machine: m.id, on: false, by: `interlock:${held}` });
                ours.delete(m.id);
            }
        }
        view = sys.kernel.view();
    };
    /** The plant into physics: bodies where its entities are, at their stage, belts that run or stand. */
    function take(e) {
        const b = free.get(poolKey(e))?.pop();
        if (!b) {
            api.unplaced++;
            return null;
        }
        bound.set(e.id, b);
        boundPool.set(e.id, poolKey(e));
        return b;
    }
    function release(id) {
        const b = bound.get(id);
        park(b);
        free.get(boundPool.get(id)).push(b);
        bound.delete(id);
        boundPool.delete(id);
    }
    /** The first slot of a zone that no other body of the plant stands in now. */
    function freeSlot(where, e, b) {
        const zone = zoneOf(where), pitch = locs.get(where)?.slots?.pitch ?? half(pools.get(poolKey(e)).body).map(x => 2 * x + 0.01);
        const others = [...bound.values()].filter(x => x !== b && entry(x).rb.raw.isEnabled() && !parking.has(x)).map(pos).filter(p => inside(p, zone));
        let k = 0, at = slotAt(where, poolKey(e), 0);
        while (k < 4096 && others.some(p => p.every((v, i) => Math.abs(v - at[i]) < pitch[i] * 0.9)))
            at = slotAt(where, poolKey(e), ++k);
        return at;
    }
    api.write = () => {
        settleParked();
        view = sys.kernel.view();
        const here = new Set(), machineOf = new Map(view.machines.map(m => [m.id, m])), machineOfId = machineOf;
        for (const e of view.entities) {
            here.add(e.id);
            // Made of an entity that had a body: it is that body now (a billet in the vice is the bracket being cut).
            if (!bound.has(e.id) && e.from && bound.has(e.from) && !view.entities.some(x => x.id === e.from)) {
                bound.set(e.id, bound.get(e.from));
                boundPool.set(e.id, boundPool.get(e.from));
                lastLoc.set(e.id, lastLoc.get(e.from));
                bound.delete(e.from);
                boundPool.delete(e.from);
                lastLoc.delete(e.from);
            }
            if (!pools.has(poolKey(e)))
                continue;
            const atMachine = e.loc.startsWith('@') ? machineOfId.get(e.loc.slice(1)) : null;
            if (atMachine && !stations.get(atMachine.station)?.zone) {
                // A machine whose fixture the scene does not show holds it out of the world while it works it.
                if (bound.has(e.id))
                    release(e.id);
                lastLoc.set(e.id, e.loc);
                continue;
            }
            let b = bound.get(e.id);
            // A new stage (an op that changes what it is): its body of that stage takes the place of the one before.
            if (b && boundPool.get(e.id) !== poolKey(e)) {
                const at = pos(b), was = entry(b).rb.raw.isEnabled() && !parking.has(b);
                release(e.id);
                b = take(e);
                if (b && was)
                    place(b, at);
            }
            const l = locs.get(e.loc), task = e.loc.startsWith('~') ? view.tasks.find(t => t.id === e.loc.slice(1)) : null;
            const machine = e.loc.startsWith('@') ? machineOf.get(e.loc.slice(1)) : null, fixture = machine ? stations.get(machine.station)?.zone : null;
            if (task?.physical && !b && locs.get(task.from)?.zone) {
                // A physical member's lot waits where it was until the member takes it: it stands in its from zone.
                if ((b = take(e)))
                    place(b, freeSlot(task.from, e, b), locs.get(task.from)?.slots?.yaw ?? 0);
                lastLoc.set(e.id, e.loc);
                continue;
            }
            if (fixture) {
                // A machine works it in its fixture: the body stands there while the op runs, and its stage shows.
                if (lastLoc.get(e.id) !== e.loc || !b) {
                    b ??= take(e);
                    if (b)
                        place(b, freeSlot(machine.station, e, b));
                }
                lastLoc.set(e.id, e.loc);
                continue;
            }
            if (l?.zone) {
                if (!b) {
                    if (!(b = take(e)))
                        continue;
                }
                else if (lastLoc.get(e.id) === e.loc)
                    continue;
                // Arrived here: leave a body that is already inside the zone (a belt or a unit carried it), else put it
                // in the zone's first slot that no other body stands in now (a belt's first is its infeed end).
                if (!(lastLoc.has(e.id) && entry(b).rb.raw.isEnabled() && inside(pos(b), l.zone)))
                    place(b, freeSlot(e.loc, e, b), locs.get(e.loc)?.slots?.yaw ?? 0);
            }
            else if (b && (l || (task && !task.physical)))
                // A location the scene does not show, or a member the scene does not move (a lot on its way by a travel
                // time): the entity is there in the plant, and not in the world, so it holds no slot where it was.
                release(e.id);
            lastLoc.set(e.id, e.loc);
        }
        for (const e of [...bound.keys()])
            if (!here.has(e)) {
                release(e);
                lastLoc.delete(e);
                holder.delete(e);
            }
        for (const l of spec.locations) {
            if (!l.drive)
                continue;
            const want = view.belts[l.id] ? l.drive.speed : 0;
            if (belts.get(l.id) === want)
                continue;
            const cmd = { verb: 'actuator', robot: l.drive.robot, name: l.drive.joint, value: want };
            try {
                engine.admit(cmd);
                engine.robotCommand(cmd);
                belts.set(l.id, want);
            }
            catch {
                // An interlock holds the belt: it stays as the interlock left it, and is asked again next step.
            }
        }
    };
    api.write();
    return api;
}

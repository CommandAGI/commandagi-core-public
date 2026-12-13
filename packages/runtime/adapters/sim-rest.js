/**
 * What a simulation's rest is, read from and written to a running engine (docs/formats.md § the simulation session):
 * how fast its parts move, the state of its particle sets and free bodies, and what that state does not cover. Pure over
 * a SimEngine; the session's host (sim-host.js) and the 3D app's EngineWorld both use it.
 */
const SETTLING_KINDS = new Set(['cloth', 'rod', 'soft']);
/** What does not come to rest on its own (`motion` is Infinity while any is there), by name. */
export function restGaps(e) {
    const gaps = [];
    if (e.grab || e.grabbed)
        gaps.push('a held part');
    if (e.robots?.length)
        gaps.push('robots');
    if (e.grids?.length)
        gaps.push('grids');
    if (e.systems?.length)
        gaps.push('systems');
    if (e.entityList?.length)
        gaps.push('entities');
    if (e.motions?.length)
        gaps.push('bodies moved by equations');
    if (e.benches?.length)
        gaps.push('optics benches');
    if (e.mates?.some(m => !m.engaged))
        gaps.push('mates not yet engaged');
    if (e.particles.some(p => !SETTLING_KINDS.has(p.spec.kind)))
        gaps.push('particle sets that do not settle');
    return gaps;
}
/**
 * How fast the world moves now (m/s): the root mean square speed of each particle of a cloth, a rod or a soft body and
 * each body free to move (its centre's speed plus its turn at 0.1 m, a part of the editor's size). One particle buzzing
 * at a contact does not hold a drape at rest awake. Infinity while `restGaps` names anything.
 */
export function motion(e) {
    if (restGaps(e).length)
        return Infinity;
    let sum = 0, n = 0;
    for (const p of e.particles) {
        const v = p.set.v;
        for (let i = 0; i < 3 * p.set.count; i += 3)
            sum += v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2];
        n += p.set.count;
    }
    for (const b of e.bodyList) {
        if (b.spec.type === 'fixed')
            continue;
        const l = b.rb.linvel(), w = b.rb.angvel(), v = Math.hypot(l.x, l.y, l.z) + Math.hypot(w.x, w.y, w.z) * 0.1;
        sum += v * v;
        n++;
    }
    return n ? Math.sqrt(sum / n) : 0;
}
/** The fastest a cloth's particle moves (m/s): how far the cloths are from rest. */
export function clothSpeed(e) {
    let top = 0;
    for (const p of e.particles) {
        if (p.spec.kind !== 'cloth')
            continue;
        const v = p.set.v;
        for (let i = 0; i < 3 * p.set.count; i += 3)
            top = Math.max(top, Math.hypot(v[i], v[i + 1], v[i + 2]));
    }
    return top;
}
/** Per particle set (by scene id) every array of numbers it holds, its own and its cloth's or rod's; per free body its place, turn, speed and spin. */
export function restState(e) {
    const sets = {}, bodies = {};
    for (const p of e.particles) {
        const arrays = {}, take = (prefix, o) => { for (const [k, a] of Object.entries(o ?? {}))
            if (a instanceof Float64Array)
                arrays[prefix + k] = Float64Array.from(a); };
        take('', p.set);
        take('cloth.', p.set.cloth);
        take('rod.', p.set.rod);
        sets[p.spec.id] = arrays;
    }
    for (const b of e.bodyList) {
        if (b.spec.type === 'fixed')
            continue;
        const t = b.rb.translation(), q = b.rb.rotation(), v = b.rb.linvel(), w = b.rb.angvel();
        bodies[b.id] = [t.x, t.y, t.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, w.x, w.y, w.z];
    }
    return { sets, bodies };
}
/**
 * Set the engine to a `restState` of the same scene. False, and nothing changed, when a set, an array or a body does not
 * match. An array a step makes when it first needs it (a rod's work arrays) is made here from the kept one.
 */
export function startAtRest(e, state) {
    const writes = [], made = [];
    for (const p of e.particles) {
        const kept = state.sets[p.spec.id];
        if (!kept)
            return false;
        for (const [k, a] of Object.entries(kept)) {
            const [owner, name] = k.startsWith('cloth.') ? [p.set.cloth, k.slice(6)] : k.startsWith('rod.') ? [p.set.rod, k.slice(4)] : [p.set, k], into = owner?.[name];
            if (owner && into === undefined)
                made.push([owner, name, a]);
            else if (!(into instanceof Float64Array) || into.length !== a.length)
                return false;
            else
                writes.push([into, a]);
        }
    }
    const free = e.bodyList.filter(b => b.spec.type !== 'fixed');
    if (free.some(b => state.bodies[b.id]?.length !== 13))
        return false;
    for (const [into, a] of writes)
        into.set(a);
    for (const [owner, name, a] of made)
        owner[name] = Float64Array.from(a);
    // On the engine's history (sim-save.js): a save of a world started from a kept rest replays the same start.
    e.history?.push({ step: e.steps, start: state });
    for (const b of free) {
        const [x, y, z, qx, qy, qz, qw, vx, vy, vz, wx, wy, wz] = state.bodies[b.id];
        b.rb.setTranslation({ x, y, z }, true);
        b.rb.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
        b.rb.setLinvel({ x: vx, y: vy, z: vz }, true);
        b.rb.setAngvel({ x: wx, y: wy, z: wz }, true);
    }
    return true;
}

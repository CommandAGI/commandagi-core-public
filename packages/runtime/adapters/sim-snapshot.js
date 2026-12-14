/**
 * THE ENGINE'S OWN STATE (docs/formats.md § the simulation session, "save and restore"): what a save carries so a
 * restore is one load, not a replay of the history. Rapier's world as its own snapshot (`takeSnapshot`, which holds its
 * contacts, islands and solver state: what makes the next step the same bits), and the engine's state outside it: the
 * clock, the equations' values, the robots' servos, the mates, the screws, the held parts and tracks, every particle
 * set, grid and kernel that can say its state (`save()`/`load()`), each read as plain data.
 *
 * Some state cannot be read: a kernel with no `save` (a society, an economy), an aircraft flown by a pilot handed to the
 * engine, a robot added or removed while it ran. `snapshotOf` then throws with the reasons (`unreadable`), and the save
 * is its history alone (sim-save.js): exact, and as slow as its steps.
 *
 * `loadSnapshot(engine, snapshot)` writes a snapshot into a FRESH engine of the same scene.
 */
import { forward } from '../../domain/world/sim-robots.js';

const TYPED = new Set(['Float64Array', 'Float32Array', 'Int32Array', 'Uint32Array', 'Int16Array', 'Uint16Array', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray']);
const isPlain = v => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null; };
class Unreadable extends Error {
}

/** A copy of `v` as plain data (typed arrays copied, a seeded generator as its state); a throw names what is not data. */
export function capture(v, where) {
    if (v === null || v === undefined || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean')
        return v;
    if (ArrayBuffer.isView(v) && TYPED.has(v.constructor.name))
        return v.slice();
    if (typeof v === 'function') {
        if (typeof v.state === 'function' && typeof v.seek === 'function')
            return { rng: v.state() };
        // Code the scene built (a cloth's tension curve): a fresh engine of the scene has the same, so it is kept.
        return { code: true };
    }
    if (Array.isArray(v))
        return v.map((x, i) => capture(x, `${where}[${i}]`));
    if (typeof v === 'object' && isPlain(v))
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, capture(x, `${where}.${k}`)]));
    throw new Unreadable(`${where} is a ${v?.constructor?.name ?? typeof v}`);
}

/**
 * Put a `capture` back into the live value: arrays and objects in place, a generator seeked, code kept. → the value to
 * keep. `keep`: the live object's other fields stay (a capture of some of its fields).
 */
export function restoreInto(live, cap, keep = false) {
    if (cap === null || typeof cap !== 'object')
        return cap;
    if (ArrayBuffer.isView(cap)) {
        if (ArrayBuffer.isView(live) && live.constructor === cap.constructor && live.length === cap.length) {
            live.set(cap);
            return live;
        }
        return cap.slice();
    }
    if (Array.isArray(cap)) {
        const out = Array.isArray(live) ? live : [];
        out.length = cap.length;
        for (let i = 0; i < cap.length; i++)
            out[i] = restoreInto(out[i], cap[i]);
        return out;
    }
    if (typeof cap.rng === 'number' && Object.keys(cap).length === 1 && typeof live?.seek === 'function') {
        live.seek(cap.rng);
        return live;
    }
    if (cap.code === true && Object.keys(cap).length === 1) {
        if (typeof live !== 'function')
            throw Error('a snapshot names code the fresh engine does not have there');
        return live;
    }
    const out = live && typeof live === 'object' && !ArrayBuffer.isView(live) && !Array.isArray(live) ? live : {};
    if (!keep)
        for (const k of Object.keys(out))
            if (!(k in cap))
                delete out[k];
    for (const [k, x] of Object.entries(cap))
        out[k] = restoreInto(out[k], x);
    return out;
}

/**
 * Every field of an engine the snapshot knows: what a fresh engine of the scene builds the same (`BUILT`), what a step
 * makes anew before it reads it (`STEP`), and what the snapshot reads and writes (`STATE`). A field it does not know is
 * state it cannot vouch for: the save is then its history (a replay, exact), and the test of every shipped scene names it.
 * `reach` (the fixed bodies in the world now, SimEngine.stepReach) is built: which are in is the Rapier world's own state,
 * and its next check puts in the same ones from the bodies' places and speeds.
 */
const BUILT = 'devices nedoWeights source R scene values hz dt layout heldIndex recordEvery k gravity bodies bodyList bodyByHandle linkOf fixedBodies contacts hooks events interlocks air joints jointValues torqueMotors screws mates particles grids benches bodySlots robotSlots gridSlots particleSlots entityList systems contactSlots opticsSlots vars slotNames reach dynamicList entityScratch exprForces sourceFns electrodeFns particleFns motions env refs usedBodies usedGrids usedParticles usesTime colliders anchors deformables hasRodAttach wireJoints socketGrids frameSize tmpFrame digest history cutting world aircraft robots units turns people docks g1Models guards unitGroupOf personUnits physSystems muscleJoint lifecycleTracker _frameLayout _frameBodies _frameRobots _frameAircraft _frameGrids _frameParticles _frameCloths _frameRods _frameSystems _frameOptics _frameJoints _frameFaces _frameContacts _frameBatteries';
const STEP = 'v0 sensed sensedAt pushed';
const STATE = 'step_ grab tracks trips hadForces grabbed grabbedSet tips seats assists goals motorPaths motorGains rolling pdMotors locos armSdks batteries lidarNext faces statuses holds ownGroups ghosts grounds minds muscles actuatorAccounting lifecycle coupler';
export const KNOWN_FIELDS = new Set(`${BUILT} ${STEP} ${STATE}`.split(' '));
const ROBOT_FIELDS = new Set('id entry model place state links order fk held queue substeps contact depths skins senses jointChannel channelJoint tripped base'.split(' '));
const posed = b => capture({ p: b.p, q: b.q, v: b.v, w: b.w, last: b.last }, `the pose of ${b.id}`);

/** The engine's state now, or a throw (`unreadable`: the reasons) when some of it cannot be read. */
export function snapshotOf(e) {
    const no = [];
    if (e.aircraft.some(a => a.pilot))
        no.push('an aircraft flown by a pilot the engine was handed');
    const built = (e.source.scene.robots ?? []).map(r => r.id).join(' ');
    if (e.robots.map(r => r.id).join(' ') !== built)
        no.push('robots added or removed while it ran');
    for (const y of e.systems)
        if (!y.derivs && typeof y.kernel.save !== 'function')
            no.push(`system ${y.spec.id} (a ${y.spec.kind} kernel says no state)`);
    for (const k of Object.keys(e))
        if (!KNOWN_FIELDS.has(k))
            no.push(`the engine's ${k}, which a snapshot does not read`);
    for (const r of e.robots)
        for (const k of Object.keys(r))
            if (!ROBOT_FIELDS.has(k))
                no.push(`robot ${r.id}'s ${k}, which a snapshot does not read`);
    if (e.seats?.size)
        no.push('parts seated in sockets');
    if (e.cutting)
        no.push('stock a cutter takes from');
    if (no.length)
        throw Object.assign(new Unreadable(`its state cannot be read: ${no.join('; ')}`), { unreadable: no });
    try {
        const ref = x => x?.id ?? null;
        return {
            rapier: e.world ? e.world.takeSnapshot() : null,
            step: e.step_, hadForces: !!e.hadForces, vars: e.vars.slice(),
            grab: e.grab ? capture({ ...e.grab, body: ref(e.grab.body), robot: ref(e.grab.robot) }, 'the grab') : null,
            grabbed: e.grabbedSet ? e.particles.find(p => p.set === e.grabbedSet).spec.id : null,
            tracks: [...e.tracks.values()].map(t => capture({ ...t, body: ref(t.body), robot: ref(t.robot) }, `track ${t.id}`)),
            robots: e.robots.map(r => ({
                state: capture(r.state, `robot ${r.id}`), queue: capture(r.queue, `robot ${r.id}'s queue`), contact: capture(r.contact, `robot ${r.id}'s contact`),
                held: r.held ? { body: r.held.body.id, joints: r.held.joints.map(j => j.handle), ...(r.held.impulse ? { impulse: Array.from(r.held.impulse) } : {}) } : null,
                tripped: [...r.tripped ?? []],
                depths: r.depths ? [...r.depths].map(([k, d]) => [k, d.depth, d.link.joint, d.body.id]) : null
            })),
            mates: e.mates.map(m => m.engaged),
            joints: [...e.joints].map(([id, j]) => [id, j.handle]),
            jointValues: [...e.jointValues].map(([id, v]) => [id, capture({ k0: v.k0, s0: v.s0, o0: v.o0, prev: v.prev, turn: v.turn }, `joint ${id}`)]),
            screws: e.screws.map(sc => [sc.prev, sc.turn, sc.s0, sc.spin, sc.vax]),
            motors: e.torqueMotors.map(m => m.effort),
            contacts: e.contacts.map(c => c.state.slice()),
            colliders: e.colliders.map(list => list.map(posed)),
            anchors: e.anchors.map(list => list.map(posed)),
            particles: e.particles.map((p, i) => {
                // A cloth's or a rod's kept triangles near each particle, by the body whose shape they are of.
                const { nearKept, ...set } = p.set, kept = nearKept ? [...e.colliders[i], ...e.anchors[i]].filter(b => nearKept.has(b.shape)).map(b => [b.id, capture(nearKept.get(b.shape), `the triangles near ${p.spec.id}`)]) : null;
                return { set: capture(set, `particle set ${p.spec.id}`), kept };
            }),
            grids: e.grids.map(g => ({ grid: capture(g.grid, `grid ${g.spec.id}`), stats: g.stats.slice() })),
            systems: e.systems.map(y => (y.derivs ? null : y.kernel.save())),
            entities: e.entityList.map(E => E.preds.map(p => ({ model: p.model.save(), pending: p.pending, pred: p.pred, err: p.err }))),
            aircraft: e.aircraft.map(a => capture(a.state, `aircraft ${a.id}`)),
            trips: capture(e.trips ?? [], 'the trips'),
            // A lead's tip on its part: its ball collider (by its handle), the rest shape it was placed for, where.
            tips: e.tips ? [...e.tips].map(([key, t]) => [key, t.collider.handle, t.version, Array.from(t.local)]) : null,
            // A person's balance aid (heading, last torque, walking reference and 240 Hz stepper state), its goal channel, and its joints' paths in time.
            assists: e.assists.map(a => [a.heading, [...a.torque], a.vx ?? 0, a.vy ?? 0, a.gait ?? 0, a.crouch ?? 0, a.freeArms !== false, a.walk ? { active: !!a.walk.active, swing: a.walk.swing ?? 0, u: a.walk.u ?? 0, swStart: a.walk.swStart ? [...a.walk.swStart] : null, crouchNow: a.walk.crouchNow ?? 0, obsT: a.walk.obsT ?? 0 } : null]),
            goals: capture([...e.goals], 'the goals'),
            // What each unit said of itself, and each hold (its joint is the Rapier snapshot's, by its handle).
            statuses: capture([...e.statuses], 'the statuses'),
            holds: capture([...e.holds], 'the holds'),
            ownGroups: e.ownGroups ? capture([...e.ownGroups], 'the held bodies\' own collision groups') : null,
            motorPaths: e.motorPaths ? capture([...e.motorPaths], 'the motors\' paths') : null,
            motorGains: e.motorGains ? capture([...e.motorGains], 'the motors\' gains') : null,
            // The joints driven at a speed, which keep their bodies awake (by their constraints' ids).
            rolling: e.rolling?.size ? [...e.rolling.keys()] : null,
            // A G1's joint actuators (each one's goal and what it read and gave last step), its loco and arm SDK commands,
            // its battery's charge/thermal/energy ledger and its lidar's next scan.
            pdMotors: e.pdMotors.map(m => [capture({ ...m.cmd }, `the goal of ${m.id}`), m.q, m.dq, m.tau, m.requestedTau ?? m.tau, m.admissibleTau ?? m.tau, m.powerW ?? 0]),
            locos: capture([...e.locos], 'the loco commands'),
            armSdks: capture([...e.armSdks], 'the arm SDK commands'),
            batteries: e.batteries.map(b => [b.wh, b.voltage, b.current, b.power, b.charging, b.temp_c ?? 22, b.thermal_loss_w ?? 0, b.energy_in_j ?? 0, b.energy_out_j ?? 0, b.thermal_shutdown ? 1 : 0, b.initial_wh ?? b.wh]),
            lidarNext: [...e.lidarNext],
            // Authoritative actuator effort/energy accounting and device/biological lifecycle state.
            actuatorAccounting: capture(e.actuatorAccounting ?? {}, 'actuator accounting'),
            lifecycle: capture(e.lifecycle ?? { units: {} }, 'device lifecycle'),
            // Who is a ghost now (their colliders' groups are the Rapier snapshot's), and each ground set given while it
            // ran (sim-engine.js groundCommand): its bodies by their handles in the Rapier snapshot.
            ghosts: [...e.ghosts],
            grounds: capture([...e.grounds], 'the grounds'),
            // Each person's face: its weights now and the path it follows.
            faces: [...e.faces].map(([unit, f]) => [unit, Array.from(f.w), f.path ? capture(f.path, `${unit}'s face`) : null]),
            // Each person's internal mind state (personality, emotions, beliefs, thoughts, gaze).
            minds: e.minds?.size ? capture([...e.minds], 'the minds') : null,
            // Each muscle-actuated unit's joint activation/target/torque state.
            muscles: e.muscles?.size ? [...e.muscles].map(([unit, m]) => [unit, [...m.joints].map(([cid, jm]) => [cid, jm.target, jm.smoothTarget, jm.act, jm.torque, jm.cap, jm.power])]) : null,
            // Unified bidirectional multiphysics coupler state (soft tissues, modal vibration, thermal/tribology, EM, audit).
            coupler: e.coupler ? capture(e.coupler.save(), 'the multiphysics coupler') : null,
        };
    }
    catch (err) {
        if (err instanceof Unreadable)
            throw Object.assign(err, { unreadable: [err.message] });
        throw err;
    }
}

/** Each Rapier object the engine holds, given anew from `world` by its handle (a snapshot's world is a new one). */
function rebind(e, world) {
    const body = mb => {
        mb.raw = world.getRigidBody(mb.raw.handle);
        for (const c of mb.pieces.values())
            c.raw = world.getCollider(c.raw.handle);
    };
    for (const b of e.bodyList)
        body(b.rb);
    for (const r of e.robots)
        for (const l of r.links) {
            if (l.rb)
                body(l.rb);
            for (const c of l.colliders)
                c.raw = world.getCollider(c.raw.handle);
        }
    for (const c of e.contacts)
        for (const side of [...c.a, ...c.b])
            for (const col of side.colliders)
                col.raw = world.getCollider(col.raw.handle);
    for (const r of e.robots)
        if (r.base) {
            body(r.base.rb);
            for (const c of r.base.colliders)
                c.raw = world.getCollider(c.raw.handle);
        }
    for (const w of e.wireJoints ?? []) {
        w.rope = w.rope && world.getImpulseJoint(w.rope.handle);
        w.spring = w.spring && world.getImpulseJoint(w.spring.handle);
    }
}

/** Write `snap` (a `snapshotOf` of an engine of the same scene) into the fresh engine `e`. */
export function loadSnapshot(e, snap) {
    if (e.steps !== 0)
        throw Error('a snapshot loads into a fresh engine');
    // The mates that engaged: their joints and readings exist in the engine as they do once engaged (the world's joint
    // itself comes from the snapshot, by its handle).
    snap.mates.forEach((on, i) => {
        if (on && !e.mates[i].engaged) {
            e.join(e.mates[i].c);
            e.mates[i].engaged = true;
        }
    });
    if (snap.rapier) {
        const world = e.R.World.restoreSnapshot(snap.rapier);
        e.world.free();
        e.world = world;
        rebind(e, world);
        e._frameLayout = null;
        for (const [id, handle] of snap.joints)
            e.joints.set(id, world.getImpulseJoint(handle));
    }
    e.step_ = snap.step;
    e.hadForces = snap.hadForces;
    e.vars.set(snap.vars);
    const bodyOf = id => (id === null ? null : e.bodies.get(id)), robotOf = id => (id === null ? null : e.robots.find(r => r.id === id));
    e.grab = snap.grab ? { ...restoreInto({}, snap.grab), body: bodyOf(snap.grab.body), robot: robotOf(snap.grab.robot) } : null;
    e.tracks = new Map(snap.tracks.map(t => [t.id, { ...restoreInto({}, t), body: bodyOf(t.body), robot: robotOf(t.robot) }]));
    snap.robots.forEach((s, i) => {
        const r = e.robots[i];
        r.state = restoreInto(r.state, s.state);
        r.queue = restoreInto([], s.queue);
        r.contact = restoreInto(null, s.contact);
        r.held = s.held ? { body: e.bodies.get(s.held.body), joints: s.held.joints.map(h => e.world.getImpulseJoint(h)), ...(s.held.impulse ? { impulse: s.held.impulse } : {}) } : null;
        r.tripped = new Set(s.tripped ?? []);
        r.depths = s.depths ? new Map(s.depths.map(([k, depth, joint, body]) => [k, { depth, link: r.links.find(l => l.link.joint === joint).link, body: e.bodies.get(body) }])) : null;
        r.fk = forward(r.model, r.state.q, r.place);
    });
    for (const [id, v] of snap.jointValues)
        restoreInto(e.jointValues.get(id), v, true);
    snap.screws.forEach(([prev, turn, s0, spin, vax], i) => Object.assign(e.screws[i], { prev, turn, s0, spin, vax }));
    snap.motors.forEach((effort, i) => { e.torqueMotors[i].effort = effort; });
    snap.contacts.forEach((st, i) => e.contacts[i].state.set(st));
    const pose = (list, caps) => caps.forEach((cap, k) => restoreInto(list[k], cap, true));
    snap.colliders.forEach((caps, i) => pose(e.colliders[i], caps));
    snap.anchors.forEach((caps, i) => pose(e.anchors[i], caps));
    snap.particles.forEach(({ set, kept }, i) => {
        const p = e.particles[i];
        delete p.set.nearKept;
        p.set = restoreInto(p.set, set);
        if (kept)
            p.set.nearKept = new WeakMap(kept.map(([id, lists]) => [e.bodies.get(id).spec.shape, restoreInto(null, lists)]));
    });
    // The grabbed node's spring is its set's own: one object, as the grab made it.
    const held = snap.grabbed === null ? null : e.particles.find(p => p.spec.id === snap.grabbed).set;
    e.grabbedSet = held;
    e.grabbed = held?.grab ?? null;
    snap.grids.forEach((g, i) => { e.grids[i].grid = restoreInto(e.grids[i].grid, g.grid); e.grids[i].stats.set(g.stats); });
    snap.systems.forEach((st, i) => { if (st !== null) e.systems[i].kernel.load(st); });
    snap.entities.forEach((preds, i) => preds.forEach((p, k) => {
        const P = e.entityList[i].preds[k];
        P.model.load(p.model);
        P.pending = p.pending;
        P.pred = p.pred;
        P.err = p.err;
    }));
    snap.aircraft.forEach((st, i) => { e.aircraft[i].state = restoreInto(e.aircraft[i].state, st); });
    e.trips = restoreInto([], snap.trips ?? []);
    snap.assists?.forEach(([heading, torque, vx = 0, vy = 0, gait = 0, crouch = 0, freeArms = true, walk = null], i) => {
        e.assists[i].heading = heading;
        e.assists[i].torque = [...torque];
        e.assists[i].vx = vx;
        e.assists[i].vy = vy;
        e.assists[i].gait = gait;
        e.assists[i].crouch = crouch;
        e.assists[i].freeArms = freeArms;
        e.assists[i].walk = walk ? { active: !!walk.active, swing: walk.swing ?? 0, u: walk.u ?? 0, swStart: walk.swStart ? [...walk.swStart] : null, crouchNow: walk.crouchNow ?? 0, obsT: walk.obsT ?? 0 } : { active: false, swing: 0, u: 0, swStart: null, crouchNow: 0, obsT: 0 };
    });
    e.goals = new Map(restoreInto([], snap.goals ?? []));
    e.statuses = new Map(restoreInto([], snap.statuses ?? []));
    e.holds = new Map(restoreInto([], snap.holds ?? []));
    if (snap.ownGroups)
        e.ownGroups = new Map(restoreInto([], snap.ownGroups));
    if (snap.motorPaths)
        e.motorPaths = new Map(restoreInto([], snap.motorPaths));
    if (snap.motorGains)
        e.motorGains = new Map(restoreInto([], snap.motorGains));
    if (snap.rolling)
        e.rolling = new Map(snap.rolling.map(id => { const m = e.motorOf(id); return [id, [e.bodies.get(m.a).rb, e.bodies.get(m.b).rb]]; }));
    else
        e.rolling?.clear();
    snap.pdMotors?.forEach(([cmd, q, dq, tau, requestedTau = tau, admissibleTau = tau, powerW = 0], i) => Object.assign(e.pdMotors[i], { cmd: { ...cmd }, q, dq, tau, requestedTau, admissibleTau, powerW }));
    e.locos = new Map(restoreInto([], snap.locos ?? []));
    e.armSdks = new Map(restoreInto([], snap.armSdks ?? []));
    snap.batteries?.forEach(([wh, voltage, current, power, charging, temp_c = 22, thermal_loss_w = 0, energy_in_j = 0, energy_out_j = 0, thermal_shutdown = 0, initial_wh], i) => Object.assign(e.batteries[i], {
        wh, voltage, current, power, charging,
        temp_c, thermal_loss_w, energy_in_j, energy_out_j,
        thermal_shutdown: !!thermal_shutdown,
        ...(initial_wh !== undefined ? { initial_wh } : {}),
    }));
    e.lidarNext = new Map(snap.lidarNext ?? []);
    e.actuatorAccounting = restoreInto({}, snap.actuatorAccounting ?? {});
    e.lifecycle = restoreInto({ units: {} }, snap.lifecycle ?? { units: {} });
    e.lifecycleTracker?.bind(e.lifecycle);
    e.ghosts = new Set(snap.ghosts ?? []);
    e.grounds = new Map(restoreInto([], snap.grounds ?? []));
    for (const [unit, w, path] of snap.faces ?? []) {
        const f = e.faces.get(unit);
        f.w.set(w);
        f.path = path ? restoreInto(null, path) : null;
    }
    if (snap.minds)
        e.minds = new Map(restoreInto([], snap.minds));
    for (const [unit, joints] of snap.muscles ?? []) {
        const m = e.muscles?.get(unit);
        if (!m)
            continue;
        for (const [cid, target, smoothTarget, act, torque, cap, power] of joints) {
            const jm = m.joints.get(cid);
            if (jm)
                Object.assign(jm, { target, smoothTarget, act, torque, cap, power });
        }
    }
    if (snap.coupler && e.coupler)
        e.coupler.load(snap.coupler);
    if (snap.tips)
        e.tips = new Map(snap.tips.map(([key, handle, version, local]) => [key, { collider: e.world.getCollider(handle), version, local }]));
    if (e.benches.length)
        e.traceOptics();
}

/**
 * A G1 FACTORY TASK RUN IN THE ONE ENGINE (docs/engineering.md § factory tasks): a trial's station (its scene, its
 * machines, its movers and its zones), its G1s with their loco services (`locomotion`, BalanceStand while they work)
 * and their skills executors (`skills`, each a program compilePlan wrote), stepped by Rapier with everything in
 * lockstep, recorded as a simulated run of the task's file, and summarised as the result a task is judged by
 * (factory-tasks.js evaluateRun, runMeasures). The station's process models and its meter are factory-station.js. An
 * operations system in the scene goes live through the bridge (sim-ops-bridge.js): an `assign` to a G1 is compiled
 * into steps appended to its program (`assigned`), and the bridge's `ops_done` waits for the machine that works a part.
 *
 *   const r = await runFactoryTrial({ rapier, scene, task, devices, models, programs, cycles, sink?, of, principal })
 *   → { result, run (its id, when a sink records it), log: [{ t, by, verb }], records (io), digest }
 *
 * Every command (a policy's, a machine's, a mover's) is recorded with its principal before the engine has it. Pure
 * adapter: Rapier and the run's sink are passed in; no files, no network.
 */
import { SimEngine } from './sim-engine.js';
import { startSimRun } from './sim-run.js';
import { policySteps } from './sim-policy-step.js';
import { createStation, moverBodies, MOVER_PREFIX } from '../../domain/world/factory-station.js';
import { robotsOf } from '../../domain/world/factory-tasks.js';
import { compilePlan, planWork, SKILLS } from '../../domain/world/g1-skills.js';

const round = (v, k = 10000) => Math.round(v * k) / k;
/** The floor the station stands on (its top at z = 0). */
export const FLOOR = Object.freeze({ id: 'floor', type: 'fixed', shape: { type: 'box', hx: 30, hy: 30, hz: 0.05 }, at: [0, 0, -0.05], friction: 0.9 });
/**
 * The engine's numbers for a factory task: 500 Hz (the G1's joint actuators and contacts), 8 solver iterations, frames
 * recorded at 30 Hz; the policies at 50 Hz (Unitree's walking policy's rate).
 */
export const FACTORY_ENGINE = Object.freeze({ hz: 500, iterations: 8, record_hz: 30 });

/**
 * The scene of a trial in the engine (pure): the station's bodies and mechanisms on the floor, each mover's bodies, each
 * G1 placed where the task starts it, and its two controllers. `device`: the ref of the G1's definition; `walk`: the
 * ref of its walking policy; `programs`: { <unit>: program }.
 */
export function factoryScene({ scene, task, device, walk, programs, byFloor = false }) {
    const robots = robotsOf(task);
    return {
        ...scene, ...FACTORY_ENGINE, name: task.title,
        bodies: [FLOOR, ...(scene.bodies ?? []), ...(task.movers ?? []).flatMap(moverBodies)],
        robots: robots.map(r => ({ id: r.unit, device, at: [...r.at_m, 0], yaw: (r.heading_deg ?? 0) * Math.PI / 180 })),
        policies: [
            ...robots.flatMap(r => [
                { id: `${r.unit}-loco`, kind: 'locomotion', unit: r.unit, model: walk, balance_mode: 0, observation: 'ground-truth' },
                // `byFloor`: its executor waits for its program, which a factory floor's `skills` task hands it.
                ...(programs[r.unit] ? [{ id: `${r.unit}-skills`, kind: 'skills', unit: r.unit, ...(byFloor ? {} : { program: programs[r.unit] }) }] : []),
            ]),
            ...(byFloor ? [floorOf(robots.filter(r => programs[r.unit]), programs)] : []),
        ],
    };
}
/** A factory floor that hands each robot its program as a task (sim-floor.js `skills`): the station is one node of it. */
function floorOf(robots, programs) {
    return {
        id: 'floor', kind: 'floor', network: { nodes: robots.map(r => ({ id: `${r.unit}-station`, at: [r.at_m[0], r.at_m[1]] })), lanes: [] },
        places: [], workers: [], vehicles: [], robots: robots.map(r => ({ unit: r.unit })),
        tasks: robots.map(r => ({ id: `${r.unit}-work`, kind: 'skills', unit: r.unit, program: programs[r.unit] })),
    };
}

/** What the compiler and the scripted policy see of a trial's station (pure). */
export function stationOf(trial) {
    const { scene, task } = trial;
    return { bodies: scene.bodies, constraints: scene.constraints ?? [], affordances: task.affordances ?? {}, places: task.places ?? {}, machines: (task.machines ?? []).map(m => m.id), machineSpecs: task.machines ?? [] };
}
/** The scripted policy's plans for a trial (pure): each robot's work (`robots[i].work`, or the task's) planned by planWork. */
export function scriptedPlans(trial) {
    const station = stationOf(trial);
    return Object.fromEntries(robotsOf(trial.task).map(r => [r.unit, planWork(r.work ?? trial.task.work ?? [], { station, robot: { at: r.at_m, yaw: (r.heading_deg ?? 0) * Math.PI / 180 } })]));
}
/**
 * Each robot's program for a trial (pure): its plan compiled (g1-skills.js compilePlan) with the robot's `pause_when`.
 * → { programs: { <unit>: program }, problems, notes }; a plan with problems has no program.
 */
export function programsOf(trial, plans) {
    const station = stationOf(trial), programs = {}, problems = [], notes = [];
    for (const r of robotsOf(trial.task)) {
        const c = compilePlan(plans[r.unit] ?? [], { station, robot: { unit: r.unit, at: r.at_m, yaw: (r.heading_deg ?? 0) * Math.PI / 180 }, allowed: trial.task.allowed ?? SKILLS });
        problems.push(...c.problems.map(p => `${r.unit}: ${p}`));
        notes.push(...(c.notes ?? []).map(n => `${r.unit}: ${n}`));
        if (c.program)
            programs[r.unit] = { ...c.program, ...(r.pause_when ? { pause_when: r.pause_when } : {}) };
    }
    return { programs, problems, notes };
}

/** What a station reads of the engine (factory-station.js `view`). */
function engineView(engine, scene, units) {
    const rest = new Map();
    const pose = id => {
        const e = engine.bodies.get(id);
        if (!e)
            return null;
        const p = e.rb.translation(), q = e.rb.rotation(), v = e.rb.linvel();
        return { p: [p.x, p.y, p.z], q: [q.x, q.y, q.z, q.w], v: [v.x, v.y, v.z] };
    };
    const rotv = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
    const cons = new Map((scene.constraints ?? []).map(c => [c.id, c]));
    // a mechanism's travel along its constraint's axis (or its turn about it) from where the scene placed it
    const relOf = c => {
        const a = pose(c.a), b = pose(c.b), qa = [-a.q[0], -a.q[1], -a.q[2], a.q[3]];
        const d = rotv(qa, [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]]);
        const qr = [qa[3] * b.q[0] + qa[0] * b.q[3] + qa[1] * b.q[2] - qa[2] * b.q[1], qa[3] * b.q[1] - qa[0] * b.q[2] + qa[1] * b.q[3] + qa[2] * b.q[0], qa[3] * b.q[2] + qa[0] * b.q[1] - qa[1] * b.q[0] + qa[2] * b.q[3], qa[3] * b.q[3] - qa[0] * b.q[0] - qa[1] * b.q[1] - qa[2] * b.q[2]];
        const n = Math.hypot(...c.axis), ax = c.axis.map(v => v / n);
        return { d: d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2], turn: 2 * Math.atan2(qr[0] * ax[0] + qr[1] * ax[1] + qr[2] * ax[2], qr[3]) };
    };
    for (const c of cons.values())
        if (engine.bodies.has(c.a) && engine.bodies.has(c.b))
            rest.set(c.id, relOf(c));
    const joint = id => {
        const c = cons.get(id), r0 = rest.get(id);
        if (!c || !r0)
            return NaN;
        const r = relOf(c);
        return c.type === 'prismatic' ? r.d - r0.d : r.turn - r0.turn;
    };
    const fixed = new Set((scene.bodies ?? []).filter(b => b.type === 'fixed').map(b => b.id));
    const ownerOf = h => engine.bodyByHandle.get(h)?.id;
    // each robot link's contact force with the floor, a fixed body or a mover, its feet's with the floor left out
    const contacts = unit => {
        const out = [], prefix = `${unit}-`, dt = engine.dt * (engine.k ?? 1);
        for (const id of engine.units.get(unit)?.bodies ?? []) {
            const rb = engine.bodies.get(id).rb.raw, foot = /ankle-roll-link$/.test(id);
            const by = new Map();
            for (let c = 0; c < rb.numColliders(); c++) {
                const col = rb.collider(c);
                engine.world.contactPairsWith(col, other => {
                    const o = ownerOf(other.parent()?.handle);
                    if (!o || o.startsWith(prefix) || !(fixed.has(o) || o.startsWith(MOVER_PREFIX)) || (foot && o === 'floor'))
                        return;
                    let n = 0;
                    engine.world.contactPair(col, other, m => { for (let i = 0; i < m.numContacts(); i++)
                        n += m.contactImpulse(i); });
                    if (n > 0)
                        by.set(o, (by.get(o) ?? 0) + n / dt);
                });
            }
            for (const [o, n] of by)
                out.push({ link: id, other: o, n });
        }
        return out;
    };
    let act = null, actT = -1;
    const actuators = unit => {
        if (actT !== engine.t) {
            act = {};
            for (const m of engine.pdMotors)
                act[m.id] = { q: m.q, dq: m.dq, tau: m.tau };
            actT = engine.t;
        }
        return Object.fromEntries(Object.entries(act).filter(([k]) => k.startsWith(`${unit}-`)));
    };
    return { get t() { return engine.t; }, pose, joint, contacts, actuators, units };
}

/**
 * Run a trial to its end (every program done, every mover gone its way, a second to settle) or to its time limit and a
 * second past it, or a second after a robot falls. `programs`: { <unit>: program } (g1-skills.js compilePlan);
 * `cycles`: { <machine>: cycle_s }; `sink`: where the run is recorded (none: nothing is written).
 */
/**
 * A station's io record as a line of the run's `io` stream: an event of what changed (a machine's `state`, `signal`,
 * `output` or `refused` start, a mover's `hold` met). The station counts its own seq and seconds; the stream gives each
 * line its ISO t and seq, and keeps the scene's seconds as `at`, as the input stream's applied events do.
 */
export function ioRecord({ kind, seq, t, ...change }) {
    const event = change.mover ? 'hold' : change.refused ? 'refused' : change.output ? 'output' : change.signal ? 'signal' : 'state';
    return { src: 'sim', kind: 'event', event, at: t, ...change };
}
export async function runFactoryTrial({ rapier, scene: station, task, devices, models, device, walk, programs, cycles = {}, sink = null, of = null, ofRef, principal = 'agent:factory-bench', replica = 'rapier', now, id, onStep = null, onAct = null, byFloor = false }) {
    const units = robotsOf(task).map(r => r.unit);
    const scene = factoryScene({ scene: station, task: { ...task, machines: (task.machines ?? []).map(m => ({ ...m, cycle_s: cycles[m.id] ?? m.cycle_s })) }, device, walk, programs, byFloor });
    const engine = new SimEngine(scene, { rapier, devices });
    const definitions = Object.fromEntries(scene.robots.map(r => [r.id, devices[r.device]]));
    // the scene's policies on the one runner (sim-policy-step.js), each reading the station beside the engine's sensors
    const unitOf = Object.fromEntries((scene.policies ?? []).map(p => [p.id, { unit: p.unit, kind: p.kind }]));
    let pol = null;
    const around = () => {
        const phases = pol?.states() ?? {};
        return [...st.sensors(view), ...Object.entries(phases).filter(([id, ph]) => unitOf[id]?.kind === 'skills' && ph && typeof ph === 'object').map(([id, ph]) => ({ robot: unitOf[id].unit, channel: 'program', values: { reached: ph.reached, done: ph.done } }))];
    };
    pol = policySteps(engine, { context: { models, definitions }, sensors: around, onAct, privilegedOracle: true });
    const st = createStation({ task: { ...task, machines: (task.machines ?? []).map(m => ({ ...m, cycle_s: cycles[m.id] ?? m.cycle_s })) }, scene: station, robots: units });
    const view = engineView(engine, station, units);
    const rec = sink ? await startSimRun(sink, { of, ofRef, scene: engine.source.scene, values: engine.values, principal, title: task.title, replica, now, id, agents: (scene.policies ?? []).map(p => `policy-${p.id}`) }) : null;
    const io = rec ? await rec.run.open(null, { id: 'io', dir: 'out', medium: 'records', format: 'machine-io' }) : null;
    const log = [];
    let written = 0;
    const give = async (by, cmd) => {
        log.push({ t: round(engine.t), by, verb: cmd.verb });
        const send = c => Promise.resolve(engine.apply(c) ?? { step: engine.steps, t: engine.t });
        try {
            if (rec)
                await rec.command(cmd, send, { by });
            else
                await send(cmd);
        }
        catch (e) {
            log.at(-1).refused = e.message;
        }
    };
    const limit = task.constraints?.time_limit_s ?? 120;
    let pending = rec ? [engine.frame()] : [], fell = null, fellAt = null, endAt = null, marks = new Map();
    const frames = [];
    for (;;) {
        // the station: its movers glide each step; its machines and its meter at their rate
        for (const { by, cmd } of st.step(view, engine.dt))
            await give(by, cmd);
        if (io)
            while (written < st.records.length) {
                io.append(ioRecord(st.records[written++]));
            }
        // the policies decide (each command applied at this step, refused ones answered), then the run records them
        for (const d of pol.tick()) {
            const cmds = d.commands.map(c => c.cmd), answers = d.commands.map(c => (c.error !== undefined ? { error: c.error } : { step: d.step, t: d.t }));
            d.commands.forEach(c => log.push({ t: round(d.t), by: d.by, verb: c.cmd.verb, ...(c.error !== undefined ? { refused: c.error } : {}) }));
            if (rec)
                await rec.commands(cmds, async () => answers, { by: d.by });
        }
        for (const [id, ph] of Object.entries(pol.states())) {
            const u = unitOf[id];
            if (u?.kind === 'skills' && ph?.step && ph.step !== marks.get(u.unit)) {
                st.stepMark(u.unit, engine.t, ph.step);
                marks.set(u.unit, ph.step);
            }
        }
        onStep?.(engine, pol);
        engine.step();
        if (rec && engine.steps % engine.recordEvery === 0) {
            pending.push(engine.frame());
            if (pending.length >= 256) {
                await rec.frames(pending);
                pending = [];
            }
        }
        if (engine.steps % engine.recordEvery === 0)
            frames.push(engine.t);
        // a robot is down when its pelvis is under 0.45 m or tipped past 1 rad
        for (const u of units) {
            const p = view.pose(`${u}-pelvis`);
            const tilt = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (p.q[0] * p.q[0] + p.q[1] * p.q[1]))));
            if (!fell && (p.p[2] < 0.45 || tilt > 1)) {
                fell = `${u} fell at t=${engine.t.toFixed(2)} s`;
                fellAt = engine.t;
            }
        }
        const phases = pol.states(), programsDone = Object.entries(unitOf).filter(([, u]) => u.kind === 'skills').every(([id]) => phases[id]?.done);
        if (programsDone && st.moversDone(engine.t))
            endAt ??= engine.t + 1;
        else
            endAt = null;
        if ((endAt !== null && engine.t >= endAt) || engine.t >= limit + 1 || (fellAt !== null && engine.t >= fellAt + 1))
            break;
    }
    // where every body that can move ended, and each mechanism's travel
    const final = {};
    const byBody = new Map((station.constraints ?? []).map(c => [c.b, c]));
    for (const b of station.bodies ?? []) {
        if (b.type === 'fixed')
            continue;
        const p = view.pose(b.id);
        if (!p)
            continue;
        final[b.id] = { at_m: p.p.map(v => round(v)), q: p.q.map(v => round(v)) };
        if (byBody.has(b.id))
            final[b.id].joint = round(view.joint(byBody.get(b.id).id), 100000);
    }
    const robots = Object.fromEntries(units.map(u => {
        const ph = pol.states()[`${u}-skills`];
        return [u, { stood: !fell || !fell.startsWith(`${u} `), regrasps: ph?.regrasps ?? 0, events: (ph?.events ?? []).filter(e => e.event !== 'step'), done: !!ph?.done }];
    }));
    const holds = units.flatMap(u => (robots[u].events ?? []).filter(e => e.event === 'lost').map(e => ({ robot: u, part: e.part, hand: e.hand, t: e.t, held: false })));
    const result = { seconds: round(engine.t, 1000), final, machines: st.machinesSummary(), robots, holds, measures: st.measures(), ...(fell ? { fell } : {}) };
    // the end state's digest: what a second run of the same trial must reproduce to the byte
    const end = engine.frame(), digest = fnv(new Uint8Array(end.buffer, end.byteOffset, end.byteLength));
    if (rec) {
        if (pending.length)
            await rec.frames(pending);
        await io?.flush();
        await rec.close({ reason: fell ? fell : 'the task ended' });
    }
    return { result, run: rec?.run?.run?.id ?? null, log, records: st.records, digest, frames: frames.length };
}

/** FNV-1a over bytes, as 8 hex digits: the digest a determinism check compares. */
function fnv(bytes) {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
        h ^= bytes[i];
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

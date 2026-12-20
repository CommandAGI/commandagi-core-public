/**
 * A running simulation of a design with G1s in it, stepped by this process (docs/g1.md § the command path): the engine,
 * its locomotion controllers, and the run that records both (adapters/sim-run.js: every frame, and every command with
 * its principal before the engine has it). A principal drives a G1 through `command` (`loco`, `lowcmd`, `arm_sdk`,
 * `handcmd`, or any scene verb), reads what it senses through `observe` (its controller's sensing model: never the
 * simulation's truth), and sees through its head camera with `camera`. The host's ROS 2 bridge (local-host/g1-bridge.mjs)
 * and MCP tools stand on this. Pure adapter: no files but the sink, no network; Rapier is passed in.
 *
 *   const sim = await openG1Sim(sink, { of, ofRef, scene, devices, models, principal, replica, rapier })
 *   await sim.run(seconds)            step (as fast as it can, or at `realtime` speed while `start()`ed)
 *   await sim.command(cmd, { by })   record, then apply; a refusal is recorded too and thrown
 *   sim.observe('g1')                → its newest observation (g1.js createSensing's fields)
 *   sim.camera('g1', 'head-color')   → { width, height, data (RGBA), depth (mm) } from its head
 *   await sim.close()
 */
import { SimEngine } from './sim-engine.js';
import { startSimRun } from './sim-run.js';
import { policySteps } from './sim-policy-step.js';
import { createSensing, groundTruth, g1Model, lowStateOf, rosMessages, gaussian, SENSING } from '../../domain/world/g1.js';
import { headCamera } from '../../domain/world/g1-camera.js';


export async function openG1Sim(sink, { of, ofRef, scene, devices = {}, models = {}, principal, replica, rapier, title = 'G1 simulation', now }) {
    const engine = new SimEngine(scene, { rapier, devices });
    const rec = await startSimRun(sink, { of, ofRef, scene: engine.source.scene, values: engine.values, principal, title, replica, now, agents: (scene.policies ?? []).map(p => `policy-${p.id}`) });
    // the scene's policies on the one runner (sim-policy-step.js): each decision's commands applied at its step, then
    // recorded together with the policy as their principal
    const definitions = Object.fromEntries((scene.robots ?? []).map(r => [r.id, devices[r.device]]));
    const pol = policySteps(engine, { context: { models, definitions }, privilegedOracle: true });
    // A G1 no controller of the scene senses for still has its senses: one sensing model each, read on request.
    const own = new Map(engine.people.map(person => [person.id, { model: g1Model(person.definition, person.id), sensing: createSensing(), person }]));
    const depthNoise = gaussian(SENSING.seed + 7);
    let pending = [engine.frame()], stopped = true, timer = null, queue = Promise.resolve();
    const apply = c => Promise.resolve(engine.apply(c) ?? { step: engine.steps, t: engine.t });
    const command = (cmd, { by = principal } = {}) => rec.command(cmd, apply, { by });
    async function stepOnce() {
        for (const d of pol.tick())
            await rec.commands(d.commands.map(c => c.cmd), async () => d.commands.map(c => (c.error !== undefined ? { error: c.error } : { step: d.step, t: d.t })), { by: d.by });
        engine.step();
        if (engine.steps % engine.recordEvery === 0)
            pending.push(engine.frame());
        if (pending.length >= 256) {
            const rows = pending;
            pending = [];
            await rec.frames(rows);
        }
    }
    const api = {
        engine, run: rec.run,
        get t() { return engine.t; },
        command(cmd, opts) {
            const p = queue.then(() => command(cmd, opts));
            queue = p.catch(() => { });
            return p;
        },
        /** Step `seconds` of scene time, as fast as this process can. */
        async run(seconds) {
            const n = Math.round(seconds * engine.hz);
            for (let i = 0; i < n; i++)
                await stepOnce();
        },
        /** Step in real time (`speed` × the wall clock) until `stop()`. */
        start(speed = 1) {
            if (!stopped)
                return;
            stopped = false;
            let wall = performance.now(), owed = 0;
            const tick = async () => {
                if (stopped)
                    return;
                const t = performance.now();
                owed = Math.min(0.25, owed + (t - wall) / 1000 * speed);
                wall = t;
                while (owed >= engine.dt) {
                    await stepOnce();
                    owed -= engine.dt;
                }
                timer = setTimeout(tick, 5);
            };
            tick();
        },
        stop() { stopped = true; clearTimeout(timer); },
        /** What the unit's robot senses now: its controller's newest observation, else its own sensing model's. */
        observe(unit) {
            const spec = (scene.policies ?? []).find(s => s.kind === 'locomotion' && s.unit === unit), st = spec ? pol.states()[spec.id] : null;
            if (st?.obs && st.observation === 'sensed')
                return st.obs;
            const o = own.get(unit);
            if (!o)
                throw Error(`${unit} is no G1 of this simulation`);
            return o.sensing.observe(groundTruth(o.model, engine.layout, { t: engine.t, frame: engine.frame(), sensors: engine.sensors() }));
        },
        lowState(unit) { return lowStateOf(api.observe(unit), { tick: engine.steps }); },
        ros(unit) { return rosMessages(api.observe(unit), { unit }); },
        /**
         * A frame of the unit's head camera (its definition's `head-color` or `head-depth` channel: its mount on the
         * torso, its pitch, its view), drawn headless from the scene's bodies at the frame now. Its depth is the
         * camera's distance along its axis, mm.
         */
        camera(unit, channel = 'head-color') {
            const o = own.get(unit);
            if (!o)
                throw Error(`${unit} is no G1 of this simulation`);
            const img = headCamera({ scene: engine.scene, layout: engine.layout, frame: engine.frame(), person: o.person, channel }), view = img.view ?? {};
            // A depth frame as the D435i measures it: nothing nearer than its min_mm or beyond its max_mm, and each
            // pixel's error 1 % at 2 m (SENSING.depth_rel), growing with the square of the distance.
            if (channel === 'head-depth') {
                const lo = view.min_mm ?? 0, hi = view.max_mm ?? Infinity;
                for (let i = 0; i < img.depth.length; i++) {
                    const z = img.depth[i];
                    img.depth[i] = !(z >= lo && z <= hi) ? Infinity : z + depthNoise(SENSING.depth_rel * z * z / 2000);
                }
            }
            return { ...img, channel, t: engine.t };
        },
        async close() {
            api.stop();
            await queue;
            if (pending.length)
                await rec.frames(pending);
            pending = [];
            await rec.close();
        },
    };
    return api;
}

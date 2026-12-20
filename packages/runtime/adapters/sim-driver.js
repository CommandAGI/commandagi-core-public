/**
 * THE UNIFIED SIMULATION DRIVER (docs/worlds-and-runs.md § runs of any file): one driver that connects a design's
 * physics engine (`SimEngine`) and lockstep policies (`policySteps`) to a run's streams (`sim-run.js`).
 *
 * In a physical world, platform-hosted state drivers and desktop-host machine drivers read from and write to the run's
 * streams. In a simulated world, THIS one `simulation-driver` reads from and writes to those same streams:
 *
 *   - On open (`resume: true`), it initializes directly from the run's latest recorded state (`sim-checkpoint` + any
 *     subsequent applied commands in `sim-input`, or replaying `sim-input` from step 0 when no checkpoint exists).
 *   - Every unit channel (`goal`/`sim-command`, `servo-bus`, `ur-rtde`, `franka-fci`, `video`, `state`, …) binds to the
 *     same driver via `bindChannel(unit, channel, opts)`, so humans, robots, vehicles, cameras, and machines share one
 *     coherent physics state and one run record.
 *   - Every command (whether from a unit channel, a scene policy, an AI agent, or a viewport interaction) is checked
 *     against `admit` and recorded with its principal in `sim-input` before the engine applies it.
 *   - Output frames (`sim`), operations events (`operations-*`), tactile skins (`<unit>.<channel>`), and periodic
 *     resumable checkpoints (`sim-checkpoint`) flow back into the run's streams.
 */
import { SimEngine } from './sim-engine.js';
import { policySteps } from './sim-policy-step.js';
import { saveSim, restoreSim } from './sim-save.js';
import { startSimRun } from './sim-run.js';
import { admitCommand, sceneAgents } from '../../domain/world/sim-agents.js';
import { placeBodyRobots } from '../../domain/world/sim-bodies.js';
import { validateSim } from '../../domain/world/sim.js';
import { jointAngle, jointValue } from '../../domain/world/pose.js';
import { sceneMeshes, renderScene, channelCamera } from '../../domain/world/scene-render.js';
import { encodeJpeg } from '../../domain/world/protocols/screen-frames.js';

const ARM_FORMATS = new Set(['ur-rtde', 'franka-fci']);

/**
 * Open a unified simulation driver over a design's scene and a run's streams.
 *
 * @param {object} opts
 * @param {object} opts.scene - The design's declared or compiled scene.
 * @param {Record<string, object>} [opts.devices={}] - Device definitions keyed by ref.
 * @param {Record<string, Uint8Array>} [opts.files={}] - Policy files (e.g., ONNX weights) keyed by ref.
 * @param {object} opts.rapier - Initialized Rapier module.
 * @param {Record<string, number>} [opts.values={}] - Parameter overrides.
 * @param {object|null} [opts.run=null] - A `SimRunRecorder` from `startSimRun` / `attachSimRun` (null for in-memory).
 * @param {string} [opts.principal='person:local'] - Default principal for commands.
 * @param {Function} [opts.admit=admitCommand] - Command admission gate `(scene, by, cmd) => string | null`.
 * @param {boolean|object} [opts.resume=true] - Resume from the run's latest checkpoint + tail commands when available.
 * @param {number|null} [opts.checkpointEveryS=null] - Write a `sim-checkpoint` every N simulated seconds (null: manual/on-close only).
 * @param {boolean} [opts.checkpointOnClose=true] - Write a final checkpoint into `sim-checkpoint` on `close()`.
 * @param {Record<string, object>} [opts.looks={}] - Optional robot visual looks for headless camera rendering.
 * @param {Function} [opts.onFrame] - Called on each recorded frame `(frame, { t, step })`.
 * @param {Function} [opts.onDecision] - Called on each policy decision.
 * @param {Function} [opts.sensors] - Optional external sensors provider `(t) => SensorReading[]`.
 */
export async function openSimDriver({
    scene,
    devices = {},
    files = {},
    rapier,
    values = {},
    run = null,
    principal = 'person:local',
    admit = admitCommand,
    resume = true,
    checkpointEveryS = null,
    checkpointOnClose = true,
    looks = {},
    onFrame = null,
    onDecision = null,
    sensors = null,
} = {}) {
    if (!scene)
        throw Error('openSimDriver: scene is required');
    if (!rapier)
        throw Error('openSimDriver: rapier is required');

    // Lower floating-base robots (people, G1s, vehicles) into bodies & constraints if not already lowered.
    const lowered = validateSim(placeBodyRobots(scene, devices).scene);
    const engine = new SimEngine(lowered, { rapier, devices, values });
    const policies = policySteps(engine, { admit, context: { models: files }, sensors, privilegedOracle: true });

    // `run` may be an already-open `SimRunRecorder`, or run-start options (`{ sink, of, ofRef, replica, … }`)
    // opened right here against the lowered scene so the `sim` stream layout always matches `engine.frame()`.
    if (run && typeof run.frames !== 'function' && 'sink' in run) {
        const sink = typeof run.sink === 'function' ? run.sink() : run.sink;
        run = await startSimRun(sink, {
            ...run,
            scene: lowered,
            values,
            principal: run.principal ?? principal,
            agents: run.agents ?? sceneAgents(lowered).map(a => a.id),
        });
    }

    let resumed = { by: 'fresh', step: 0, replayed: 0 };

    // Resume directly from the run's recorded streams (latest checkpoint + any subsequent applied commands).
    if (resume) {
        const state = typeof resume === 'object' ? resume : (run ? await run.resumeState() : null);
        if (state && (state.checkpoint || state.tail?.length)) {
            if (state.checkpoint) {
                const r = restoreSim(engine, state.checkpoint.state, { devices });
                if (!r.ok)
                    throw Error(`simulation-driver: could not restore checkpoint at step ${state.checkpoint.step}: ${r.reason}`);
                if (state.checkpoint.policies)
                    policies.load(state.checkpoint.policies);
                resumed = { by: r.by, step: engine.steps, replayed: 0 };
            }
            const tail = (state.tail ?? []).slice().sort((a, b) => a.step - b.step);
            for (const entry of tail) {
                while (engine.steps < entry.step)
                    engine.step();
                try {
                    engine.apply(entry.cmd);
                }
                catch { /* a command that failed before still stays in the run's history */ }
                resumed.replayed++;
            }
            const target = Math.max(engine.steps, state.lastStep ?? 0);
            while (engine.steps < target)
                engine.step();
            resumed.step = engine.steps;
            if (!state.checkpoint && resumed.replayed > 0)
                resumed.by = 'replay';
        }
    }

    // Record step 0 frame when starting fresh on an empty run.
    if (run && engine.steps === 0 && run.frameCount === 0) {
        const f0 = engine.frame();
        await run.frames([f0]);
        onFrame?.(f0, { t: engine.t, step: engine.steps });
    }

    const recordEvery = engine.recordEvery;
    let closed = false;
    let running = false;
    let speed = 1;
    let loopTimer = null;
    let nextCheckpointT = checkpointEveryS > 0 ? engine.t + checkpointEveryS : Infinity;
    const bindings = new Set();
    const renderCache = new Map();

    /** Apply one command, recording it with its principal in `sim-input` before the engine sees it. */
    async function command(cmd, { by = principal } = {}) {
        if (closed)
            throw Error('simulation-driver is closed');
        const no = admit(engine.scene, by, cmd);
        if (no) {
            if (run) {
                await run.command(cmd, async () => { throw Error(no); }, { by }).catch(() => { });
            }
            throw Error(no);
        }
        const exec = async c => {
            const out = engine.apply(c);
            return { step: engine.steps, t: engine.t, ...(out?.effective ? { effective: out.effective } : {}) };
        };
        return run ? run.command(cmd, exec, { by }) : exec(cmd);
    }

    /** Apply a batch of commands together at the current step, recorded as one decision. */
    async function commands(cmds, { by = principal } = {}) {
        if (closed)
            throw Error('simulation-driver is closed');
        if (!cmds.length)
            return [];
        const exec = async batch => batch.map(c => {
            const no = admit(engine.scene, by, c);
            if (no)
                return { error: no };
            try {
                const out = engine.apply(c);
                return { step: engine.steps, t: engine.t, ...(out?.effective ? { effective: out.effective } : {}) };
            }
            catch (e) {
                return { error: e instanceof Error ? e.message : String(e) };
            }
        });
        return run ? run.commands(cmds, exec, { by }) : exec(cmds);
    }

    /** Persist a bit-exact resumable checkpoint of `engine` + `policies` into `sim-checkpoint`. */
    async function checkpoint() {
        const saved = saveSim(engine);
        const pol = policies.save();
        const rec = { step: engine.steps, t: engine.t, state: saved, policies: pol };
        if (run)
            await run.checkpoint(rec);
        if (checkpointEveryS > 0)
            nextCheckpointT = engine.t + checkpointEveryS;
        return rec;
    }

    /** Advance `n` fixed physics steps, stepping policies in lockstep and flushing stream outputs. */
    async function step(n = 1) {
        if (closed)
            throw Error('simulation-driver is closed');
        const recordedFrames = [];
        for (let i = 0; i < n; i++) {
            const decisions = policies.tick();
            for (const d of decisions) {
                onDecision?.(d);
                if (run && d.commands.length) {
                    // Policies already applied to `engine` inside `policies.tick()`; record them faithfully in `sim-input`.
                    await run.commands(
                        d.commands.map(c => c.cmd),
                        async () => d.commands.map(c => (c.error ? { error: c.error } : { step: d.step, t: d.t })),
                        { by: d.by },
                    );
                }
            }
            engine.step();
            if (engine.steps % recordEvery === 0) {
                const fr = engine.frame();
                recordedFrames.push(fr);
                onFrame?.(fr, { t: engine.t, step: engine.steps });
                if (run && engine.tactile?.().length)
                    await run.taxels(engine.tactile());
            }
            if (run && engine.drainOpsEvents) {
                const ops = engine.drainOpsEvents();
                if (ops && Object.keys(ops).length)
                    await run.ops(ops);
            }
            if (engine.t >= nextCheckpointT - 1e-9)
                await checkpoint();
        }
        if (run && recordedFrames.length)
            await run.frames(recordedFrames);
        for (const b of bindings)
            b.onStep?.(engine.t, engine.steps);
        return { step: engine.steps, t: engine.t, frames: recordedFrames.length };
    }

    /** Advance `seconds` of simulated time. */
    async function stepSeconds(seconds) {
        return step(Math.max(1, Math.round(seconds * engine.hz)));
    }

    /** Start stepping in wall-clock time at `speed` × real time. */
    function start() {
        if (closed || running)
            return;
        running = true;
        let lastWall = performance.now();
        let carrySteps = 0;
        const tick = async () => {
            if (!running || closed)
                return;
            const now = performance.now();
            const wallS = Math.min(0.1, Math.max(0, (now - lastWall) / 1000));
            lastWall = now;
            carrySteps += wallS * speed * engine.hz;
            const todo = Math.floor(carrySteps);
            if (todo > 0) {
                carrySteps -= todo;
                try {
                    await step(Math.min(todo, Math.ceil(engine.hz * 0.1)));
                }
                catch {
                    running = false;
                    return;
                }
            }
            if (running && !closed)
                loopTimer = setTimeout(tick, Math.max(4, Math.round(1000 / Math.min(60, engine.recordHz ?? 30))));
        };
        loopTimer = setTimeout(tick, 0);
    }

    function pause() {
        running = false;
        if (loopTimer) {
            clearTimeout(loopTimer);
            loopTimer = null;
        }
    }

    function setSpeed(x) {
        if (!(Number.isFinite(x) && x > 0))
            throw Error('speed must be a positive number');
        speed = x;
    }

    /**
     * Bind one unit channel of the design to this simulation driver. Returns a standard driver session handle
     * (`{ status, send, stop, pause, frameRequest?, close }`) compatible with `drivers/simulate.js` and `control.mjs`.
     */
    function bindChannel(unit, channel, { onRecord = () => { }, onFrame: onCamFrame = () => { }, calibration = null, actor = () => principal } = {}) {
        if (closed)
            throw Error('simulation-driver is closed');
        const uid = unit?.uid ?? unit?.id;
        if (!uid)
            throw Error('bindChannel: unit.uid is required');
        if (!channel?.id)
            throw Error('bindChannel: channel.id is required');

        const who = () => actor() || principal;
        let chClosed = false;
        let binding = null;

        // 1. High-level goal channel (`sim-command`, e.g., human avatar, G1, vehicle)
        if (channel.format === 'sim-command') {
            const handle = {
                status: 'simulation-driver ready (sim-command)',
                async send(record) {
                    if (chClosed)
                        return;
                    const verb = record?.verb;
                    const cmd = verb === 'stop'
                        ? { verb: 'goal', unit: uid, do: 'stand' }
                        : { ...record, verb: verb ?? 'goal', unit: uid };
                    const res = await command(cmd, { by: who() });
                    onRecord({ src: 'sim', kind: 'event', event: 'accepted', channel: channel.id, step: res.step, t: res.t, goal: cmd.do });
                    return res;
                },
                async stop() {
                    if (chClosed)
                        return;
                    return command({ verb: 'goal', unit: uid, do: 'stand' }, { by: who() });
                },
                pause() { },
                close() {
                    chClosed = true;
                    if (binding)
                        bindings.delete(binding);
                },
            };
            binding = { unit: uid, channel: channel.id, handle };
            bindings.add(binding);
            return handle;
        }

        // 2. Servo-bus channel backed by a scene robot (`engine.robots`)
        if (channel.format === 'servo-bus') {
            const robot = engine.robots.find(r => r.id === uid);
            if (!robot)
                throw Error(`${uid}.${channel.id}: no scene robot ${uid} in this simulation`);
            const joints = channel.joints ?? [];
            const angleSpec = channel.kinematics?.angle ?? (channel.per_turn ? { per_turn: channel.per_turn } : {});
            const links = channel.kinematics?.links ?? [];
            const linkOf = name => links.find(l => l.joint === name) ?? { sign: 1, zero_deg: 0 };
            const readState = () => {
                const values = {};
                const q = robot.state.q;
                for (let i = 0; i < joints.length; i++) {
                    const j = joints[i], idx = robot.model.joints.findIndex(mj => mj.name === j.name);
                    if (idx >= 0) {
                        const rad = q[idx] ?? 0;
                        values[j.name] = Number(angleSpec.per_turn) > 0
                            ? Math.round(jointValue(linkOf(j.name), rad, { angle: angleSpec, joint: j }))
                            : Math.round(rad * 1e5) / 1e5;
                    }
                }
                return { src: 'sim', kind: 'state', values, ...(robot.contact ? { contact: robot.contact } : {}) };
            };
            onRecord(readState());
            const handle = {
                status: 'simulation-driver ready (servo-bus)',
                async send(record) {
                    if (chClosed)
                        return;
                    if (record?.verb === 'stop') {
                        const res = await command({ verb: 'stop', robotId: uid }, { by: who() });
                        onRecord(readState());
                        return res;
                    }
                    if (record?.verb === 'move' && record.targets) {
                        const targets = {};
                        for (const [name, val] of Object.entries(record.targets)) {
                            const j = joints.find(x => x.name === name);
                            const zero = calibration?.zeros?.[name] ?? 0;
                            const rad = Number(angleSpec.per_turn) > 0
                                ? jointAngle(linkOf(name), Number(val), { angle: angleSpec, joint: j ?? {} })
                                : Number(val);
                            targets[name] = rad - zero;
                        }
                        const res = await command({ verb: 'ctrl', robotId: uid, targets }, { by: who() });
                        onRecord(readState());
                        return res;
                    }
                    if (record?.verb === 'grip') {
                        const res = await command({ verb: 'grip', robotId: uid, close: !!record.close }, { by: who() });
                        onRecord(readState());
                        return res;
                    }
                    throw Error(`${uid}.${channel.id}: unsupported servo-bus verb ${JSON.stringify(record?.verb)}`);
                },
                async stop() { return command({ verb: 'stop', robotId: uid }, { by: who() }); },
                pause() { },
                readState,
                close() {
                    chClosed = true;
                    if (binding)
                        bindings.delete(binding);
                },
            };
            let lastEmit = engine.t;
            const pollS = (channel.poll ?? 250) / 1000;
            binding = {
                unit: uid, channel: channel.id, handle,
                onStep(t) {
                    if (!chClosed && pollS > 0 && t - lastEmit >= pollS - 1e-9) {
                        lastEmit = t;
                        onRecord(readState());
                    }
                },
            };
            bindings.add(binding);
            return handle;
        }

        // 3. Industrial arm channels (`ur-rtde`, `franka-fci`) backed by a scene robot
        if (ARM_FORMATS.has(channel.format)) {
            const robot = engine.robots.find(r => r.id === uid);
            if (!robot)
                throw Error(`${uid}.${channel.id}: no scene robot ${uid} in this simulation`);
            const readState = () => ({
                src: 'sim', kind: 'state',
                values: Object.fromEntries(robot.model.joints.map((j, i) => [j.name, Math.round((robot.state.q[i] ?? 0) * 1e5) / 1e5])),
            });
            onRecord(readState());
            const handle = {
                status: `simulation-driver ready (${channel.format})`,
                async send(record) {
                    if (chClosed)
                        return;
                    if (record?.verb === 'stop') {
                        const res = await command({ verb: 'stop', robotId: uid }, { by: who() });
                        onRecord(readState());
                        return res;
                    }
                    if (record?.verb === 'move_joints' && record.targets) {
                        const res = await command({ verb: 'ctrl', robotId: uid, targets: record.targets }, { by: who() });
                        onRecord(readState());
                        return res;
                    }
                    if (record?.verb === 'move_pose' && Array.isArray(record.to)) {
                        const res = await command({ verb: 'ik', robotId: uid, to: record.to }, { by: who() });
                        onRecord(readState());
                        return res;
                    }
                    if (record?.verb === 'grip') {
                        const res = await command({ verb: 'grip', robotId: uid, close: !!record.close }, { by: who() });
                        onRecord(readState());
                        return res;
                    }
                    throw Error(`${uid}.${channel.id}: unsupported ${channel.format} verb ${JSON.stringify(record?.verb)}`);
                },
                async stop() { return command({ verb: 'stop', robotId: uid }, { by: who() }); },
                pause() { },
                readState,
                close() {
                    chClosed = true;
                    if (binding)
                        bindings.delete(binding);
                },
            };
            binding = { unit: uid, channel: channel.id, handle };
            bindings.add(binding);
            return handle;
        }

        // 4. Camera (`video`) rendered from the shared scene
        if (channel.format === 'video') {
            const view = channel.view ?? {};
            const { camera, width, height, hz } = channelCamera(
                { position: unit.position, rotation: unit.rotation },
                channel,
                calibration,
            );
            const renderOnce = () => {
                const t = new Date().toISOString();
                try {
                    const meshes = sceneMeshes(engine.scene, engine.layout, engine.frame(), { robots: engine.robots, looks, cache: renderCache });
                    const img = renderScene(meshes, camera, { width, height });
                    onCamFrame({ data: Buffer.from(encodeJpeg(img.data, width, height, Number(view.quality) || 70)).toString('base64'), format: 'jpeg', width, height, t });
                    return t;
                }
                catch (e) {
                    onRecord({ src: 'sim', kind: 'note', text: `${uid}.${channel.id}: no frame at ${t}: ${e.message}` });
                    return null;
                }
            };
            let lastCamT = -Infinity;
            const period = 1 / Math.max(1, hz);
            const handle = {
                status: `simulation-driver camera (${width}×${height} at ${hz} Hz)`,
                frameRequest() {
                    const t = renderOnce();
                    return t ? { captured: t } : { refused: 'the scene could not be drawn' };
                },
                close() {
                    chClosed = true;
                    if (binding)
                        bindings.delete(binding);
                },
            };
            binding = {
                unit: uid, channel: channel.id, handle,
                onStep(t) {
                    if (!chClosed && t - lastCamT >= period - 1e-9) {
                        lastCamT = t;
                        renderOnce();
                    }
                },
            };
            bindings.add(binding);
            return handle;
        }

        // 5. Generic simulated state / sensor channel
        if (channel.format === 'state') {
            const readState = () => {
                const sensed = engine.sensors().find(s => s.robot === uid && s.channel === channel.id);
                const values = sensed?.values ?? channel.simulated ?? {};
                return { src: 'sim', kind: 'state', values };
            };
            onRecord(readState());
            const handle = {
                status: 'simulation-driver ready (state)',
                readState,
                close() {
                    chClosed = true;
                    if (binding)
                        bindings.delete(binding);
                },
            };
            binding = { unit: uid, channel: channel.id, handle };
            bindings.add(binding);
            return handle;
        }

        throw Error(`${uid}.${channel.id}: simulation-driver has no binding for format ${channel.format}`);
    }

    async function close(reason = 'closed') {
        if (closed)
            return;
        pause();
        if (run && checkpointOnClose) {
            try {
                await checkpoint();
            }
            catch { /* scene with unreadable kernel state falls back to sim-input replay */ }
        }
        closed = true;
        for (const b of [...bindings])
            b.handle.close?.();
        bindings.clear();
        engine.dispose?.();
        if (run)
            await run.close({ reason });
    }

    return {
        engine,
        policies,
        run,
        resumed,
        get stepCount() { return engine.steps; },
        get t() { return engine.t; },
        get hz() { return engine.hz; },
        get running() { return running; },
        get closed() { return closed; },
        frame: () => engine.frame(),
        sensors: () => engine.sensors(),
        command,
        commands,
        step,
        stepSeconds,
        checkpoint,
        start,
        pause,
        speed: setSpeed,
        bindChannel,
        close,
    };
}

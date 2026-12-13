/**
 * The simulators as one driver session (core/drivers.js SIMULATORS): the G-code chat, the servo bus, the LabRat servo hub and the verb simulator, src 'sim',
 * nothing reaches hardware. `start` is the stream's state before binding (step 0 or the fork point), so a simulator
 * continues from where its stream says the unit is. `settings` are the run's simulator settings (run.json).
 * `services.wait(ms)` is the simulation's clock: absent, the wall clock; a proposal's sketch, simulated headless, passes
 * one that moves the run's own time without waiting (local-host/propose.mjs).
 */
import { SimulatedDevice, SimulatedServoBus } from '../devices.js';
import { assumedRapidNote, assumedStartNote } from '../../../domain/world/twin.js';
import { lineVerbs, channelVerbs, verbRecord, verbParams, SIMULATORS } from '../../../domain/world/drivers.js';
import { openState, openFirmware } from '../sim-firmware.js';
import { openServoHub } from '../sim-servo-hub.js';
import { open as openDeclared } from './declared.js';
import { channelCamera } from '../../../domain/world/scene-render.js';
import { encodeJpeg } from '../../../domain/world/protocols/screen-frames.js';
import { calibrationNote } from '../../../domain/world/calibration.js';
import { channelTreeJoints } from '../../../domain/world/sim-robots.js';
export async function open({ unit, channel, onRecord, onFrame = () => { }, start = null, scene = null, liquid = null, settings = {}, services = {}, actor = () => null }) {
    const wait = services.wait ? { wait: services.wait } : {};
    if (channel?.format === 'state')
        return openState({ unit, channel, onRecord, services });
    if (channel?.format === 'json-records' && channel.dialect === 'labrat-servo-hub')
        return openServoHub({ unit, channel, onRecord, start, ...(liquid?.role === 'plunger' ? { liquid: liquid.bench } : {}), ...(services.wait ? { wait: services.wait } : {}) });
    if (channel?.format === 'json-records' && channel.dialect === 'declared')
        return openDeclared({ channel, onRecord });
    if (SIMULATORS.find(s => s.id === 'arm-sim').formats.includes(channel?.format))
        return openArm({ unit, channel, onRecord, scene });
    if (SIMULATORS.find(s => s.id === 'verb-sim').formats.includes(channel?.format))
        return openVerbs({ unit, channel, onRecord });
    if (channel?.format === 'sim-command')
        return openGoal({ unit, channel, onRecord, scene, actor });
    if (scene?.driver && ['servo-bus', 'ur-rtde', 'franka-fci', 'video', 'state'].includes(channel?.format))
        return scene.driver.bindChannel(unit, channel, { onRecord, onFrame, calibration: unit?.calibration ?? null, actor });
    if (channel?.format === 'firmware')
        return openFirmware({ unit, channel, onRecord, settings, services });
    if (channel?.format === 'video') {
        // A camera in a scene: the scene as it sees it (docs/realtime-agents.md § a camera in the arm cell).
        // Its mount is the unit's placement, its lens the channel's `view`; the host renders the frames it records.
        // `unit.calibration`: the camera's measured lens and pose (its `<camera>`, which the host read), when it has one.
        if (!scene?.shared)
            throw Error(`${unit.uid}.${channel.id}: a simulated camera renders its world's scene, and this world has none`);
        // The frame is the scene renderer's (scene-render.js), the one the page's scene and a headless picture share.
        const view = channel.view ?? {}, { camera, width, height, hz } = channelCamera({ position: scene.place?.position_mm, rotation: scene.place?.rotation }, channel, unit?.calibration ?? null);
        const frame = () => {
            const t = new Date().toISOString();
            // A frame on demand draws one now; it throws when the picture cannot be drawn (the note above says why).
            try {
                const img = scene.shared.picture(camera, { width, height });
                onFrame({ data: Buffer.from(encodeJpeg(img.data, width, height, Number(view.quality) || 70)).toString('base64'), format: 'jpeg', width, height, t });
                return t;
            }
            catch (e) {
                // A picture that cannot be drawn is said, never replaced by a blank one: the stream's span stays honest.
                onRecord?.({ src: 'sim', kind: 'note', text: `${unit.uid}.${channel.id}: no frame at ${t}: ${e.message}` });
                return null;
            }
        };
        frame();
        const timer = setInterval(frame, Math.round(1000 / hz));
        timer.unref?.();
        // A frame on demand (frame-requests.js askFrame): one drawn now. Nothing in a simulation seals it.
        const frameRequest = () => { const t = frame(); return t ? { captured: t } : { refused: 'the scene could not be drawn' }; };
        return { status: `simulated camera (${width}×${height} at ${hz} Hz)`, frameRequest, close() { clearInterval(timer); } };
    }
    if (channel?.format === 'servo-bus') {
        // `scene`: { shared, robot }: the run's one stepped scene (scene-servo.js sharedScene, which the host holds:
        // control.mjs) and the robot in it that this unit is.
        // `unit.calibration`: the unit's own zeros and gains (calibration.js appliedCalibration), which the host read
        // from the file the unit names. The scene's servo takes the gains; a bus with no scene moves at once and has none.
        const calibration = unit?.calibration ?? null;
        const body = scene ? scene.shared.attach({ robot: scene.robot, channel, calibration, ...(channel.poll > 0 ? { pollMs: channel.poll } : {}) }) : null;
        if (calibration)
            onRecord({ src: 'sim', ...calibrationNote(calibration, `${unit.uid}.${channel.id}`, { gains: body ? true : 'a servo bus with no scene moves at once, with no servo to step' }) });
        if (start?.status === 'unknown')
            onRecord(assumedStartNote(`${unit.uid}.${channel.id}`, 'every joint at its home'));
        const bus = new SimulatedServoBus(unit.uid, channel, { onRecord, start, stepMs: settings.servoStepMs ?? 20, unit, buses: services.buses, body, ...wait });
        // As a bus on hardware reads every joint when it opens, the simulator reports where its joints start.
        bus.state();
        // And as a bus on hardware is polled (servo-bus.js, every `poll` ms, 250 by default), the simulator reports its
        // joints while it rests too, so a follower that leads from it (sim control: docs/follow.md) reads a fresh state
        // when nothing moves. A run on its own clock (services.wait: a sketch simulated headless) is not polled.
        const pollMs = channel.poll ?? 250;
        const poller = !services.wait && pollMs > 0 ? setInterval(() => { if (!bus.busy && !bus.body?.busy && !bus.paused)
            bus.state(); }, pollMs) : null;
        poller?.unref?.();
        return {
            status: 'simulation ready',
            get busy() { return bus.busy || !!bus.body?.busy; },
            send: record => bus.send(record),
            recalibrate: applied => bus.recalibrate(applied),
            stop: () => bus.send({ verb: 'stop' }),
            pause: () => bus.pause(),
            resume: () => bus.resume(),
            get paused() { return !!bus.paused; },
            close: () => { clearInterval(poller); return bus.close(); }
        };
    }
    if (start?.status === 'unknown')
        onRecord(assumedStartNote(`${unit.uid}.${channel?.id ?? 'gcode'}`, 'the tool at the origin'));
    const v = start?.values ?? {};
    const at = ['x', 'y', 'z'].every(k => Number.isFinite(v[k])) ? [v.x, v.y, v.z] : [0, 0, 0];
    // A machine that carries a pipette's tip (the world's `pipette`): each state of its tool is where the tip is, and a
    // program whose path would strike a well is refused before it moves (domain/world/liquid.js).
    const bench = liquid?.role === 'carrier' ? liquid.bench : null;
    if (bench) {
        const said = onRecord;
        onRecord = record => {
            said(record);
            const p = record?.kind === 'state' ? record.values : null;
            // The bench is in the machine's frame, and a state's values are the tool's words.
            if (p && ['x', 'y', 'z'].every(k => Number.isFinite(p[k])))
                bench.at({ ...p, x: p.x + device.offset[0], y: p.y + device.offset[1], z: p.z + device.offset[2] });
        };
    }
    // A machine that is a robot of the run's scene: the controller's moves are its axes' goals, which its servos follow
    // against what they carry; a turning spindle cuts the scene's stock (sim-engine.js cut). The states stay the
    // controller's own report of where it sent the tool, as a GRBL reports its planner's position.
    const axes = scene?.shared && scene.robot ? channelTreeJoints(scene.shared.engine.devices[scene.shared.engine.robots.find(r => r.id === scene.robot)?.entry.device], channel?.id) : null;
    if (axes?.length) {
        const body = scene.shared.attach({ robot: scene.robot, channel: { ...channel, joints: axes.map(t => t.joint) }, steps: false }), names = axes.map(t => t.joint.name), said = onRecord;
        onRecord = record => {
            said(record);
            const v = record?.kind === 'state' ? record.values : null;
            if (v && ['x', 'y', 'z'].every(k => Number.isFinite(v[k])))
                body.move(Object.fromEntries(names.map(n => [n, Number.isFinite(v[n]) ? v[n] : 0])));
        };
    }
    const admit = bench ? segments => bench.contact(segments)?.text ?? null : null;
    // A G0 moves at the machine's declared rapid rate (its channel's rapidMmPerMin, docs/devices.md § channels).
    // A run's own clock takes no wall time already; on the wall clock `settings.speed` plays the program faster than the machine.
    const speed = !services.wait && Number.isFinite(settings.speed) && settings.speed > 0 ? settings.speed : 1;
    if (speed !== 1)
        onRecord({ src: 'sim', kind: 'note', text: `${unit.uid}.${channel?.id ?? 'gcode'}: the simulator plays each move ${speed} times faster than the machine's time at its feeds (the run's simulator setting speed): a record's time is when it was written, not the machine's`, values: { speed } });
    const device = new SimulatedDevice(unit.uid, { onRecord, start: at, stepMs: settings.stepMs ?? 80, speed, verbs: lineVerbs(channel), ...(channel?.rapidMmPerMin ? { rapidMmPerMin: channel.rapidMmPerMin } : {}), ...(admit ? { admit } : {}), ...wait });
    await device.connect();
    // As a controller reports where its tool is when a host connects, so a session knows the position before its first
    // line: from the stream's last state (a resumed run), else the origin.
    device.state();
    let assumedSaid = false;
    return {
        status: 'simulation ready',
        get busy() { return device.busy; },
        // A machine that declares no rapid rate is simulated at an assumed one, and its stream says so before the first
        // move (docs/suggestions.md § proposals): a proposal's review and the world view read this note.
        run: (program, { signal, onProgress } = {}) => {
            if (!channel?.rapidMmPerMin)
                onRecord(assumedRapidNote(`${unit.uid}.${channel?.id ?? 'gcode'}`));
            return device.run(program, { signal, onProgress });
        },
        // One command at a time, as a physical G-code driver takes it: { line } or { verb } (hold, resume, stop).
        // The assumed rate is said once, before the first line that moves at it.
        send: record => {
            if (record?.line !== undefined && !channel?.rapidMmPerMin && !device.busy && !assumedSaid) {
                assumedSaid = true;
                onRecord(assumedRapidNote(`${unit.uid}.${channel?.id ?? 'gcode'}`));
            }
            // A simulated controller keeps G54's work offset (zero until a G10 L2 or L20 line sets it). A home, a declared
            // position and a read of the offsets ($#) answer where the tool is in the words' frame, as a controller's
            // report would, so the reach gate learns it.
            const reads = record?.verb === 'home' || record?.verb === 'declare-position' || /^\s*(?:\$H[XYZ]*|\$#|M114|G0*28\b.*|get\s+rel_act_pos)\s*$/i.test(record?.line ?? '');
            const place = answer => ({ ...answer, place: { at: [...device.position], frame: 'G54' } });
            if (/^\s*\$#\s*$/.test(record?.line ?? '')) {
                onRecord({ src: 'operator', kind: 'command', line: '$#' });
                const stored = `[G54:${device.offset.map(v => v.toFixed(3)).join(',')}]`;
                onRecord({ src: 'sim', kind: 'reply', text: `${stored} (simulated)` });
                return Promise.resolve(place({ replies: [stored, 'ok'], simulated: true }));
            }
            return reads ? device.send(record).then(place) : device.send(record);
        },
        stop: async () => device.send({ verb: 'stop' }),
        pause: () => device.pause(),
        resume: () => device.resume(),
        get paused() { return !!device.paused; },
        close: () => device.close()
    };
}
/**
 * The arm simulator (drivers.js SIMULATORS `arm-sim`): an arm controller's joints channel (ur-rtde, franka-fci) whose
 * unit is a robot of the run's scene (`scene`: { shared, robot }, scene-servo.js sharedScene). The scene steps the arm
 * under its servos and gravity, its base on the definition's mount; its track (the design's starting state of motion)
 * moves it from the scene's start. Its state records are where its joints are, in the channel's units, every `poll` ms
 * of scene time and once they rest, never the goal. A joint move names every joint of the channel inside its declared
 * range, and sets the servos' targets: they move at their own rated limits, so a move's speed and acceleration are
 * recorded and not modelled, and the reply says so. Stop and protective stop hold where the arm is (the engine's
 * stop); torque off is the controller's power off, whose brakes hold the joints where they stopped. Nothing reaches
 * hardware, so there is no arming.
 */
function openArm({ unit, channel, onRecord, scene }) {
    const name = `${unit.uid}.${channel.id}`;
    if (!scene?.shared || !scene.robot)
        throw Error(`${name}: an arm is simulated as a robot of its run's scene, and this run's scene holds no robot ${unit.uid} (a design's <unit> that a state's track names, or a robot its scene declares with the unit's id)`);
    const body = scene.shared.attach({ robot: scene.robot, channel, steps: false, ...(channel.poll > 0 ? { pollMs: channel.poll } : {}) });
    let torque = true;
    const state = () => { const contact = body.contact(); onRecord({ src: 'sim', kind: 'state', status: torque ? 'simulated' : 'torque off', values: body.read(), ...(contact ? { contact } : {}), ...(channel.units ? { units: channel.units } : {}) }); };
    body.onRead = state;
    state();
    const joints = channel.joints ?? [];
    async function send(record) {
        const verb = record?.verb;
        if (verb === 'stop' || verb === 'protective-stop') {
            onRecord({ src: 'operator', kind: 'command', verb });
            body.stop();
            return { status: 'simulated', note: 'the arm holds where it is' };
        }
        if (verb === 'torque') {
            onRecord({ src: 'operator', kind: 'command', verb, on: !!record.on });
            // These controllers' torque off holds the arm (docs/devices.md: UR's is a power off whose brakes hold, FCI's
            // is StopMove): the arm stays where it stopped, it does not fall.
            body.stop();
            torque = !!record.on;
            state();
            return { status: 'simulated', note: torque ? 'the servos hold where the arm is' : 'power off: the brakes hold the joints where they stopped' };
        }
        if (verb !== 'joints')
            throw Error(`${name} takes stop, protective-stop, torque and joints, not ${verb ?? 'a record with no verb'}`);
        const asked = record.joints ?? {};
        for (const j of joints) {
            const v = asked[j.name];
            if (!Number.isFinite(v))
                throw Error(`${name}: a joint move names every joint: ${j.name} (${channel.units ?? 'the channel\'s units'}) is missing`);
            if (v < (j.min ?? -Infinity) || v > (j.max ?? Infinity))
                throw Error(`${name}: ${j.name} ${v} is outside its declared range ${j.min}..${j.max}`);
        }
        for (const k of Object.keys(asked))
            if (!joints.some(j => j.name === k))
                throw Error(`${name} has no joint ${k}`);
        onRecord({ src: 'operator', kind: 'command', verb, joints: { ...asked }, ...(Number.isFinite(record.speed) ? { speed: record.speed } : {}), ...(Number.isFinite(record.acceleration) ? { acceleration: record.acceleration } : {}) });
        torque = true;
        body.move(asked);
        return { status: 'simulated', note: 'the servos\' targets are set; they move at their rated limits (the move\'s speed and acceleration are not modelled), and the states say where the joints went' };
    }
    return {
        status: 'simulation ready',
        get busy() { return !!body.busy; },
        send,
        stop: () => send({ verb: 'stop' }),
        close: () => body.close()
    };
}
/**
 * A simulated person's goal channel (drivers.js SIMULATORS `scene-sim`; docs/fpv-walker.md § how an agent walks): the
 * goal command of its run's simulation session (`scene`: { session, robot }, local-host/control.mjs sessionRun), given
 * as the page gives it (`session.command('goal', { unit, … })`), by the principal that sends it (`actor()`), which the
 * session records in the run's sim-input stream before the engine has it. A record is `{ verb: 'goal', do, … }` (the
 * goal, world/sim-humanoid.js: walk, step, steer, turn, sit, stand …) or the safing `{ verb: 'stop' }`, which is the
 * goal `stand`: the person stops where it is. The engine refuses a goal it cannot take, and the refusal is the answer.
 */
function openGoal({ unit, channel, onRecord, scene, actor }) {
    const name = `${unit.uid}.${channel.id}`;
    if (!scene?.driver && !scene?.session)
        throw Error(`${name}: a person's goal is a command of its run's simulation driver, and this run steps none`);
    async function send(record) {
        const { verb, ...asked } = record ?? {};
        if (verb !== 'goal' && verb !== 'stop')
            throw Error(`${name} takes goal and stop, not ${verb ?? 'a record with no verb'}`);
        if (asked.unit !== undefined && asked.unit !== unit.uid)
            throw Error(`${name} is the goal of ${unit.uid}: a goal of it names no other unit (${asked.unit})`);
        const goal = verb === 'stop' ? { do: 'stand' } : asked;
        onRecord({ src: 'operator', kind: 'command', verb, ...goal });
        let r;
        if (scene.driver) {
            try {
                r = await scene.driver.command({ verb: 'goal', ...goal, unit: unit.uid }, { by: actor() ?? undefined });
            }
            catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                onRecord({ src: 'sim', kind: 'reply', verb, text: `refused: ${msg}` });
                throw Error(`${name}: ${msg}`);
            }
        }
        else {
            r = await scene.session.command('goal', { ...goal, unit: unit.uid }, { by: actor() ?? undefined });
            if (r.error !== undefined) {
                onRecord({ src: 'sim', kind: 'reply', verb, text: `refused: ${r.error}` });
                throw Error(`${name}: ${r.error}`);
            }
        }
        onRecord({ src: 'sim', kind: 'reply', verb, text: `taken at step ${r.step} (${r.t} s)` });
        return { status: 'simulated', step: r.step, t: r.t, note: verb === 'stop' ? 'the person stops where it is and stands' : 'the goal is the person\'s now; where it went is in the run\'s sim frames' };
    }
    return { status: 'simulation ready', busy: false, send, stop: () => send({ verb: 'stop' }), close() { } };
}
/**
 * The verb simulator (drivers.js SIMULATORS `verb-sim`): a channel whose driver declares verbs (an aircraft's MAVLink
 * commands, a leg bridge, a speaker) and that no machine model simulates. A verb the channel does not declare, or a
 * parameter outside its declared range, is refused before anything is recorded; a declared one is recorded as the
 * operator's command, then the simulator's reply says that it took it. The reply says nothing of what the machine did:
 * there is no machine. Stop (the safing action) is always taken.
 */
function openVerbs({ unit, channel, onRecord }) {
    const verbs = channelVerbs(channel), name = `${unit.uid}.${channel.id}`;
    const take = record => {
        const spec = verbs.find(v => v.verb === record?.verb) ?? (record?.verb === 'stop' ? { verb: 'stop' } : null);
        if (!spec)
            throw Error(`${name} does not declare ${record?.verb ?? 'a record with no verb'} (it takes ${verbs.map(v => v.verb).join(', ')})`);
        onRecord({ src: 'operator', kind: 'command', ...withoutClips(spec, verbRecord(spec, record)) });
        onRecord({ src: 'sim', kind: 'reply', verb: spec.verb, text: `simulated: ${spec.verb} taken; the simulator keeps no model of the machine, so nothing is known of what it did` });
        return { status: 'simulated', note: 'the simulator took the verb; it keeps no model of the machine, and nothing reached hardware' };
    };
    return {
        status: 'simulation ready',
        busy: false,
        send: async (record) => take(record),
        stop: async () => take({ verb: 'stop' }),
        close() { }
    };
}
/** A command as recorded: a clip sent inline (a data: URL) is its type and size, never its bytes, as the speaker's driver records it. */
function withoutClips(spec, command) {
    const out = { ...command };
    for (const p of verbParams(spec)) {
        const v = out[p.key];
        if (p.type !== 'clip' || typeof v !== 'string' || !/^data:/i.test(v))
            continue;
        const comma = v.indexOf(','), b64 = v.slice(comma + 1);
        delete out[p.key];
        out.format = v.slice(5, comma).split(';')[0] || 'application/octet-stream';
        out.bytes = Math.max(0, Math.floor(b64.length * 3 / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0));
    }
    return out;
}

/**
 * A servo bus whose joints are a scene robot's (docs/realtime-agents.md § robots, a physics-backed servo bus). A
 * design (or a world's twin) that places a unit and, in its `scene`, a robot with the unit's uid and the unit's definition binds
 * the unit's servo-bus channel to that robot: the simulator (drivers/simulate.js, devices.js SimulatedServoBus) keeps
 * its records and refusals, and this body moves the robot in the stepped scene and reads back where its joints stopped.
 * An arm controller's joints channel (ur-rtde, franka-fci: simulate.js openArm) is such a body too, read in its own
 * units. A design's tracked `<unit>` is a robot of the scene (domain/world/designs.js designRun), and its starting
 * state's tracks play when the scene is made (`play`).
 *
 * Steps ↔ radians: a chain joint by its kinematics (pose.js jointAngle and jointValue: per_turn, home, zero_deg, sign);
 * the gripper by a straight line from the servo's closed end to its open end (the joint's `semantics`) onto the
 * dynamics' closed_rad..open_rad. Neither is measured on an arm (the definition's `verified: none`). A unit with a
 * calibration (docs/formats.md § a unit's calibration) is its twin: a chain joint's angle is its reading's less the
 * joint's zero (calibration.js jointAngles), and its servo runs at the gains the calibration names.
 *
 * The scene steps after each command, in steps of its own `hz`, paced by `wait` (the wall clock unless a caller passes
 * its own), until every joint and every body is at rest or `settleS` has passed; between commands it does not step. A goal past a
 * joint's simulated range stops at that range; a gripper closing on a body stops on it and holds it; a link that meets a
 * fixed body stops on it, its servo stalled short of the goal (the state says `contact`); a joint whose torque is off
 * falls under gravity. The read-back is where the joints are, never the goal.
 *
 * Aircraft fly (`fly`): while a channel of a scene aircraft is open, the scene steps on without rest, a chunk of
 * `record_hz` at a time, paced by `wait` and sped by the fastest open channel's time scale (`speed`, simulated seconds
 * per wall second). Then the servo buses' settle loop does not step it: one loop steps the scene. An aircraft whose
 * channels name an autopilot is flown by its simulated autopilot (domain/world/flight-autopilot.js: a copter or a plane), reached by
 * MAVLink frames through `autopilot()`, the transport the host's MAVLink drivers take in place of UDP.
 */
import { SimEngine } from './sim-engine.js';
import { sceneMeshes, renderScene } from '../../domain/world/scene-render.js';
import { robotLook } from '../../domain/world/sim-mesh.js';
import { robotModel, forward, substepsFor, channelTreeJoints, servoMap } from '../../domain/world/sim-robots.js';
import { robotLooks } from './sim-devices.js';
import { calibratedModel } from '../../domain/world/calibration.js';
import { createAutopilot } from '../../domain/world/flight-autopilot.js';
let transports = 0;
const timer = ms => new Promise(r => setTimeout(r, ms));
/**
 * How a camera draws each robot of `devices` ({ <ref>: definition }): its definition's per-link model, read by
 * `readModel(definition)` (→ the meshes parseGLB reads, or null). → { <ref>: robotLook | null }, sharedScene's `looks`.
 */
export const sceneLooks = (devices, readModel) => robotLooks(devices, Object.fromEntries(Object.entries(devices).map(([ref, d]) => [ref, robotModel(d, ref)])), { readModel, forward, robotLook });
/**
 * One stepped scene that every unit bound to one of its robots shares (the host holds one per run: control.mjs).
 * `scene`: the world's scene; `devices`: { <ref as the scene writes it>: definition } for each of its robots;
 * `rapier`: an initialised Rapier module. `onFrames(frames)` (it may return a promise: the scene waits for it before its next steps) gets the frames the scene records (`record_hz`), step 0
 * first, for the run's `sim` stream: so a cube an arm carries moves in the run, not only in the scene. `from`: the last
 * frame the stream holds (a thread held again after its host stopped): each body starts where that frame left it, and
 * the scene's time goes on after it, so a stream's frames keep their order. Its robots are posed by their buses.
 * `looks`: { <ref>: robotLook | null } (sim-devices.js robotLooks), how a camera's picture draws each robot: its
 * definition's per-link model, as the page draws it; a robot with none is drawn as its collision hulls.
 */
export function sharedScene({ scene, devices, looks = {}, rapier, wait = timer, settleS = 2, from = null, onFrames = () => { } }) {
    const engine = new SimEngine(scene, { rapier, devices });
    const chunk = engine.recordEvery, chunkMs = chunk * engine.dt * 1000, bodies = new Map();
    if (from) {
        engine.step_ = (Math.floor(from[0] * engine.hz / chunk) + 1) * chunk;
        for (const b of engine.layout.bodies) {
            const rb = engine.bodies.get(b.id)?.rb, [x, y, z, qx, qy, qz, qw, vx, vy, vz, wx, wy, wz] = from.slice(b.at, b.at + 13);
            if (!rb || !rb.isDynamic())
                continue;
            rb.setTranslation({ x, y, z }, true);
            rb.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
            rb.setLinvel({ x: vx, y: vy, z: vz }, true);
            rb.setAngvel({ x: wx, y: wy, z: wz }, true);
        }
    }
    let loop = null, kicked = false, closed = false, stepped = false, flight = null;
    const flyers = new Map(), stepHooks = new Set();
    const v = b => { const l = b.rb.linvel(); return Math.hypot(l.x, l.y, l.z); };
    // Shapes and hulls kept between frames: a camera draws the scene many times a second.
    const cache = new Map();
    // The robot tracks `play` gave, by id: the engine time each ends at (a loop never ends). A track the engine ended (a
    // later motion command to its robot) is not waited for.
    const trackEnds = new Map();
    const tracking = () => [...trackEnds].some(([id, end]) => engine.tracks.has(id) && engine.t < end);
    const atRest = () => !tracking() && [...bodies.values()].every(b => b.atRest()) && engine.bodyList.every(b => !b.rb.isDynamic() || v(b) < 0.01);
    onFrames([engine.frame()]);
    // One loop steps the scene: a command during a move starts its count again, so the scene never steps twice as fast.
    function settle() {
        kicked = true;
        if (flight)
            return;
        loop ??= (async () => {
            try {
                let still = 0, steps = 0;
                while (!closed && steps * engine.dt < settleS) {
                    if (kicked) {
                        kicked = false;
                        still = 0;
                        steps = 0;
                    }
                    await wait(chunkMs);
                    if (closed)
                        return;
                    stepped = true;
                    const frames = engine.run(chunk, { record: true });
                    // Awaited: a recorder slower than the scene slows the scene's steps, never its results or its frames.
                    if (frames.length)
                        await onFrames(frames);
                    // close() disposes the engine while the recorder is awaited: its bodies are freed, never read.
                    if (closed)
                        return;
                    // While a track runs the scene steps on; after its end it settles as after a command.
                    steps = tracking() ? 0 : steps + chunk;
                    still = atRest() ? still + 1 : 0;
                    if (still >= 2)
                        break;
                    for (const b of bodies.values())
                        b.tick(chunkMs);
                }
                for (const b of bodies.values())
                    b.onRead(b.read());
            }
            finally {
                loop = null;
            }
        })();
    }
    /** The flight loop: the scene steps while an aircraft's channel is open. */
    function flyOn() {
        flight ??= (async () => {
            try {
                while (!closed && flyers.size) {
                    const speed = Math.max(...[...flyers.values()].map(f => f.speed));
                    await wait(chunkMs / speed);
                    if (closed || !flyers.size)
                        return;
                    stepped = true;
                    const frames = engine.run(chunk, { record: true });
                    // Awaited: a recorder slower than the scene slows the scene's steps, never its results or its frames.
                    if (frames.length)
                        await onFrames(frames);
                    if (closed)
                        return;
                    for (const fn of stepHooks)
                        fn(engine.t);
                    for (const b of bodies.values())
                        b.tick(chunkMs);
                }
            }
            finally {
                flight = null;
            }
        })();
    }
    const pilots = new Map();
    return {
        engine,
        get busy() { return !!loop; },
        get flying() { return !!flight; },
        /**
         * The robot tracks of a design's starting state of motion (designs.js designRun: the engine's `track` commands),
         * given when the run's scene is made, as the 3D app's simulation gives them when it starts. The scene steps
         * while a track runs and settles after its last waypoint; a looping track steps it until the run ends. A
         * robot's later motion command (a joint move, a stop) ends its track, as on the engine.
         */
        play(commands) {
            for (const c of commands ?? []) {
                engine.apply(c);
                trackEnds.set(c.id, c.loop ? Infinity : engine.t + Math.max(0, ...c.path.map(w => w.at)));
            }
            if (trackEnds.size)
                settle();
        },
        /**
         * A channel of the scene's aircraft `aircraft` opens: the scene flies while it is open. `speed`: simulated
         * seconds per wall second. → { craft, onStep(fn(t)) → off, autopilot() → a MAVLink transport, leave() }.
         */
        fly({ aircraft, speed = 1 }) {
            const craft = engine.aircraftOf(aircraft), key = Symbol(aircraft), hooks = new Set();
            if (!(Number.isFinite(speed) && speed > 0 && speed <= 100))
                throw Error('speed (simulated seconds per wall second) is above 0 and at most 100');
            flyers.set(key, { speed });
            flyOn();
            return {
                craft,
                onStep(fn) { stepHooks.add(fn); hooks.add(fn); return () => { stepHooks.delete(fn); hooks.delete(fn); }; },
                /** The simulated autopilot of this aircraft, made once, as a transport of MAVLink frames. */
                autopilot() {
                    let p = pilots.get(aircraft);
                    if (!p) {
                        if (!craft.entry.home)
                            throw Error(`aircraft ${aircraft} has no home ({ lat, lon, alt_m } of the scene's origin): its autopilot reports positions from it`);
                        const listeners = new Set();
                        const send = bytes => { for (const fn of listeners)
                            queueMicrotask(() => fn(bytes)); };
                        craft.pilot = createAutopilot({ model: craft.model, s: craft.state, home: craft.entry.home, g: Math.hypot(...engine.gravity), rho: engine.air.at(engine.t).rho, send });
                        p = { id: `${aircraft}#${++transports}`, send: bytes => craft.pilot.receive(bytes), onFrame(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
                        pilots.set(aircraft, p);
                    }
                    return p;
                },
                leave() {
                    flyers.delete(key);
                    for (const fn of hooks)
                        stepHooks.delete(fn);
                }
            };
        },
        /**
         * The scene as one camera sees it now (a camera unit's frame, docs/realtime-agents.md § a camera in the arm
         * cell): the same meshes the page draws (each robot's per-link model), at the state the scene is in, drawn by
         * domain/world/scene-render.js. → { width, height, data }: RGBA, row by row, as any frame here is.
         */
        picture(camera, { width = 320, height = 240 } = {}) {
            return renderScene(sceneMeshes({ scene: engine.scene, layout: engine.layout, frame: engine.frame(), devices: engine.devices, looks, cache }), camera, { width, height });
        },
        /**
         * The scene's robot `robot` as the body of a servo bus. As a bus on hardware, a command only sets goals: the
         * scene then steps, and `onRead(values)` gets the joints' positions every `pollMs` of its time and once they rest.
         * A bus reads whole steps; an arm controller's joints channel (`steps: false`) reads its own units unrounded.
         */
        attach({ robot, channel, pollMs = 250, calibration = null, steps = true }) {
            const r = engine.robots.find(x => x.id === robot);
            if (!r)
                throw Error(`the scene has no robot ${robot}`);
            // A robot may have several buses (DeskAssistant-002: two arms and a neck); each is its own body, holding the joints it carries.
            const key = `${robot}/${channel.id}`;
            if (bodies.has(key))
                throw Error(`the scene's robot ${robot} already has ${channel.id} as a servo bus's body`);
            // The unit's own gains, as its calibration names them: its servo runs at them in the scene.
            if (calibration) {
                r.model = calibratedModel(r.model, calibration);
                r.substeps = substepsFor(r.model, engine.dt);
            }
            const tree = channelTreeJoints(engine.devices[r.entry.device], channel.id), map = servoMap(channel, r.model, calibration, tree);
            // `scene`: the model's name for the bus's joint (the same on a chain; a tree's names its arm or neck).
            const joints = (channel.joints ?? []).map(j => { const scene = tree?.find(t => t.joint.name === j.name)?.name ?? j.name; return { name: j.name, scene, i: r.model.joints.findIndex(m => m.name === scene) }; });
            let sincePoll = 0;
            const unitsOf = steps ? Math.round : x => x;
            const read = () => Object.fromEntries(joints.map(({ name, i }) => [name, unitsOf(map[name].toSteps(r.state.q[i]))]));
            const body = {
                engine,
                read,
                /** Where the robot stalled on a fixed body (sim-engine.js stopOnFixed) and which of this bus's joints stalled, or null. */
                contact() {
                    const c = r.contact, mine = c && joints.filter(j => c.joints.includes(j.scene)).map(j => j.name);
                    return mine?.length ? { body: c.body, link: c.link, joints: mine } : null;
                },
                onRead: () => { },
                atRest: () => joints.every(({ i }) => Math.abs(r.state.qd[i]) < 0.01),
                tick(ms) {
                    sincePoll += ms;
                    if (sincePoll >= pollMs) {
                        sincePoll = 0;
                        body.onRead(read());
                    }
                },
                get busy() { return !!loop; },
                /**
                 * The joints put where `values` (steps) say, at rest: where a run's stream left them. Only before the
                 * scene steps: once it has, the robot is where the scene put it, and a bus that opens again reads that.
                 */
                pose(values) {
                    if (stepped)
                        return;
                    const set = {};
                    for (const { name, scene, i } of joints)
                        if (Number.isFinite(values?.[name]))
                            set[scene] = clampTo(r.model.joints[i], map[name].toRad(values[name]));
                    if (Object.keys(set).length)
                        engine.robotCommand({ verb: 'pose', robotId: robot, joints: set });
                },
                /** Torque on holds this bus's joints where they are; off lets them go. The robot's other buses keep theirs. */
                torque(on) {
                    r.state.limpAt ??= new Uint8Array(r.model.joints.length);
                    for (const { i } of joints.filter(j => j.i >= 0)) {
                        r.state.limpAt[i] = on ? 0 : 1;
                        if (on)
                            r.state.target[i] = r.state.q[i];
                    }
                    settle();
                },
                /** Hold where it is (the engine's `stop`: safing): its targets become its joints' angles, and its tracks end. */
                stop() {
                    engine.robotCommand({ verb: 'stop', robotId: robot });
                    settle();
                },
                /** Each goal (steps) as its joint's target, inside its simulated range. */
                move(goals) {
                    const targets = {};
                    for (const [name, v] of Object.entries(goals)) {
                        const m = map[name], j = joints.find(x => x.name === name);
                        if (!m || j.i < 0)
                            throw Error(`servo-bus: no joint ${name} in the scene`);
                        targets[j.scene] = clampTo(r.model.joints[j.i], m.toRad(v));
                    }
                    // A gripper that opens lets go of what it holds.
                    const g = r.model.gripper, gname = g ? r.model.joints[g.index].name : null;
                    if (g && gname in targets && Math.sign(targets[gname] - r.state.q[g.index]) === Math.sign(g.open - g.closed))
                        engine.letGo(r);
                    // A goal puts this bus's torque on, as the bus does.
                    if (r.state.limpAt)
                        for (const { i } of joints)
                            r.state.limpAt[i] = 0;
                    engine.robotCommand({ verb: 'ctrl', robotId: robot, targets });
                    settle();
                },
                /** The bus closed: the robot stays in the scene, where it is, and the scene goes on without its reads. */
                close() { bodies.delete(key); }
            };
            bodies.set(key, body);
            return body;
        },
        /** The run ended: the scene stops stepping. */
        close() {
            closed = true;
            flyers.clear();
            stepHooks.clear();
            bodies.clear();
            engine.dispose();
        }
    };
}
const clampTo = (j, rad) => Math.max(j.lo, Math.min(j.hi, rad));

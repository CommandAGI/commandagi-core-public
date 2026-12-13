/**
 * A SIMULATION ON A THREAD (docs/formats.md § a simulation on a thread): one simulation session (sim-session.js) spoken
 * to a thread's control socket, the protocol every runtime of a thread speaks. The session's host is wherever the caller
 * puts it (`port`): the simulation worker's `SimRuntime` gives it a `SimSession` Durable Object or a container, as the
 * planner says (sim-needs.js); a test, this thread's host (sim-host.js hostPort). The session records each command
 * with its principal before the engine has it, as every session does; this file only translates.
 *
 * Out (`send`): { type: 'controls', controls } (host-core/sim-controls.mjs: the thread admits only what is declared), and
 *   { type: 'controls', embodimentId: <robot id>, controls } for each robot that joins (its own embodiment; a command to
 *   it drives that robot, and it declares no controls once it leaves);
 *   { type: 'simscene', channelId: 'sim', kind: 'simstate', scene: describe() } on hello and whenever it changes;
 *   { type: 'simframe', channelId: 'sim', kind: 'simstate', encoding: 'simframe-v1', data } at most `fps` a second: base64
 *   of the f64 little-endian frame, laid out by `layout` (world/sim.js simLayout);
 *   { type: 'frame', channelId, kind: 'camera', label, url: data:image/jpeg } a picture of each camera of the scene
 *   (sim-cameras.js cameraStreams: the first is `cam-head`) at its `hz`, drawn headless (scene-render.js) from the newest
 *   frame, and { type: 'data', channelId: 'depth', kind: 'depth', format: 'image/png', url } the first camera's depth
 *   (16-bit millimetres) with it; while nothing moves, the newest picture is sent again once a second, so a viewer that
 *   asks for a picture after its own act gets one;
 *   { type: 'action_result', requestId, action, result: { ok: true, step, t } | { ok: true, world } (describe) |
 *   { ok: false, error } }, and { type: 'status', running, t, steps, sps, speed } once a second.
 * In (`handle`): { type: 'control', embodimentId?, action, payload?, requestId?, principal? }. `load { of, scene }` runs
 *   another simulation from step 0; `add_robot { id, device, at, yaw?, joints?, definition? }` adds a robot while it
 *   runs (its definition given, never recorded, or read by `readDevice`), and the run it joined in ends there: the next
 *   goes on `from` it, since its frames have another layout.
 *
 * `recordsAs`: who a run copied through the platform's run door is written by (`program:embodiment:<id>`: the door's
 * token proves only that); the principal a command names is then recorded as `asked`. `capture`: a captured room, one
 * fixed body in every scene this runs (world/sim-capture.js). `readModel(ref, definition)` → the meshes of a robot's
 * model (geometry.js parseGLB), or null: a camera draws a robot with one as its per-link model, as the page draws it,
 * and one without as its collision hulls (scene-render.js).
 */
import { openSimSession } from './sim-session.js';
import { sceneDevices } from './sim-devices.js';
import { validateSim, readSimulation } from '../../domain/world/sim.js';
import { resolveRef } from '../../domain/world/addresses.js';
import { homeJoints, robotModel, forward } from '../../domain/world/sim-robots.js';
import { withCapture } from '../../domain/world/sim-capture.js';
import { placeBodyRobots } from '../../domain/world/sim-bodies.js';
import { SIM_CONTROL_SPECS, SIM_CHILD_CONTROL_SPECS, SIM_CHILD_ACTIONS } from '../host-core/src/sim-controls.mjs';
import { sceneMeshes, renderScene } from '../../domain/world/scene-render.js';
import { cameraStreams, DEPTH_CHANNEL } from '../../domain/world/sim-cameras.js';
import { encodeJpeg, encodeDepthPng } from '../../domain/world/protocols/screen-frames.js';
import { robotLook } from '../../domain/world/sim-mesh.js';
const PRINCIPAL = /^(person|agent):[^\s]+$/;
const ACTIONS = SIM_CONTROL_SPECS.flatMap(c => c.actions);
/** The actions that change what a viewer is told of the scene (running, speed, its bodies and robots). */
const SCENE_CHANGES = ['run', 'pause', 'speed', 'reset', 'params', 'load', 'add_robot', 'remove_robot'];
/** Bytes as base64, with no Buffer (a Worker has none). */
export function base64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000)
        s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
}
/** zlib's deflate where there is no zlib module (a Worker, a page): the platform's CompressionStream. */
async function deflate(bytes) {
    const z = new CompressionStream('deflate'), w = z.writable.getWriter();
    void w.write(bytes);
    void w.close();
    return new Uint8Array(await new Response(z.readable).arrayBuffer());
}
/** How often the newest picture is sent again while nothing moves (ms). */
const CAMERA_REPEAT_MS = 1000;
/**
 * `simulation`: { of, scene } (sim.js readSimulation). `devices`: the definitions its robots name, by ref.
 * `readDevice(address)` → a definition (a robot that joins and names one the launch did not give). `port()`: the session's
 * host. `sink`: where its runs are written (null: in memory). `principal`: who launched it (the principal of a command
 * that names none). `ofRef`: what run.json writes as `of`. → { hello(), handle(msg), describe(), close(reason), session }.
 */
export function threadSim({ simulation, values = {}, devices = {}, readDevice = async () => null, readModel = async () => null, port, rapierUrl = 'rapier', sink = null, principal, ofRef, recordsAs = null, thread = null, replica = 'sim-runtime', fps = 30, capture = null, send, onFail = e => console.error('[sim]', e.message) }) {
    const first = readSimulation(simulation);
    // Its people (robots whose base floats) are their bodies from here on, as the page's compile places them: the engine,
    // the run's frames and the cameras all read the scene as placed.
    const placed = (s, d) => validateSim(placeBodyRobots(s, d).scene);
    let scene = placed(withCapture(first.scene, capture), devices), file = { address: first.of, name: scene.name }, ref = ofRef ?? first.of, defs = { ...devices };
    let running = false, speed = 1, latest = null, lastSent = 0, owed = null, lastStatus = 0, chain = Promise.resolve(), closed = false;
    const session = openSimSession({
        scene, values, devices: async () => defs, principal: () => principal, rapierUrl, port, layout: true,
        run: { sink: () => sink, of: () => file, ofRef: () => ref, get title() { return `${scene.name} (cloud simulation)`; }, replica, ...(thread ? { thread } : {}) },
        onFrame: m => { latest = m; frameOut(); camerasOut(); },
        onFail
    });
    const sendFrame = () => {
        if (!latest?.frame)
            return;
        lastSent = Date.now();
        const f = latest.frame;
        send({ type: 'simframe', channelId: 'sim', kind: 'simstate', encoding: 'simframe-v1', data: base64(new Uint8Array(f.buffer, f.byteOffset, f.byteLength)) });
    };
    /** At most `fps` frames a second; the newest is sent at the end of a period it was held back in. */
    function frameOut() {
        const now = Date.now(), wait = 1000 / fps - (now - lastSent);
        if (wait <= 0) {
            clearTimeout(owed);
            owed = null;
            sendFrame();
        }
        else
            owed ??= setTimeout(() => { owed = null; if (!closed)
                sendFrame(); }, wait);
        if (now - lastStatus > 1000) {
            lastStatus = now;
            send({ type: 'status', running, t: latest.t, steps: latest.step, sps: Math.round(latest.sps ?? 0), speed });
        }
    }
    // The scene's cameras (sim-cameras.js): each drawn from the newest frame at its rate. `looks` is how each robot is
    // drawn (its model's per-link meshes, read once a definition), `drawn` the frame each camera last drew.
    let cameras = [], cameraScene = null, cameraTimer = null;
    const looks = new Map(), meshCache = new Map();
    const lookOf = ref => {
        if (!looks.has(ref)) {
            looks.set(ref, null);
            const def = defs[ref];
            let model = null;
            try { model = def ? robotModel(def, ref) : null; } catch { model = null; }
            if (model?.nodes)
                looks.set(ref, Promise.resolve(readModel(ref, def)).then(meshes => { const look = meshes ? robotLook(model, meshes, { forward }) : null; looks.set(ref, look); cameras.forEach(c => { c.drawn = null; }); return look; }, e => { onFail(Error(`the model of ${ref} does not read, so cameras draw its hulls: ${e.message}`)); looks.set(ref, null); return null; }));
        }
        const look = looks.get(ref);
        return look && typeof look.then !== 'function' ? look : null;
    };
    const camerasFor = s => {
        if (s === cameraScene)
            return cameras;
        cameraScene = s;
        meshCache.clear();
        return cameras = cameraStreams(s).map(c => ({ ...c, sent: 0, drawn: null, messages: null }));
    };
    async function draw(cam, m) {
        const s = session.scene, layout = session.layout, lookBy = Object.fromEntries((s.robots ?? []).map(r => [r.device, lookOf(r.device)]));
        const img = renderScene(sceneMeshes({ scene: s, layout, frame: m.frame, devices: defs, looks: lookBy, cache: meshCache }), cam.camera, { width: cam.width, height: cam.height, clip: true });
        const out = [{ type: 'frame', channelId: cam.channel, kind: 'camera', label: cam.label, url: `data:image/jpeg;base64,${base64(encodeJpeg(img.data, cam.width, cam.height, 80))}` }];
        if (cam.depth)
            out.push({ type: 'data', channelId: DEPTH_CHANNEL, kind: 'depth', label: `${cam.label} depth`, format: 'image/png', url: `data:image/png;base64,${base64(await encodeDepthPng(img.depth, cam.width, cam.height, deflate))}` });
        return out;
    }
    /** Each camera due a picture: drawn from the newest frame, or, when that frame is the one it drew, sent again. */
    function camerasOut(repeat = false) {
        if (closed || !latest?.frame || !session.layout)
            return;
        const now = Date.now();
        for (const cam of camerasFor(session.scene)) {
            const fresh = cam.drawn !== latest;
            if (fresh ? now - cam.sent < 1000 / cam.hz : !(repeat && now - cam.sent >= CAMERA_REPEAT_MS && cam.messages))
                continue;
            cam.sent = now;
            if (!fresh) {
                cam.messages.forEach(send);
                continue;
            }
            const m = latest;
            cam.drawn = m;
            draw(cam, m).then(messages => { cam.messages = messages; if (!closed) messages.forEach(send); }, e => onFail(Error(`camera ${cam.channel}: no picture: ${e.message}`)));
        }
    }
    // The bodies' shapes, so a viewer of the frames can draw them (the frames carry only their poses). A mesh or a hull
    // is named by its type only: its points stay in the file.
    const shapes = () => (session.scene.bodies ?? []).map(b => ({ id: b.id, type: b.type ?? 'dynamic', color: b.color ?? null, shape: ['mesh', 'hull', 'hulls', 'heightfield'].includes(b.shape.type) ? { type: b.shape.type } : b.shape }));
    /** The world as it stands, for a viewer and for whoever grades it (core sim-success.ts): positions in millimetres. */
    async function describe() {
        const s = session.scene, r = await session.inspect('describe'), { frame: _frame, ...ground } = r.state;
        return { name: s.name, hz: session.hz, record_hz: s.record_hz ?? null, parameters: s.parameters ?? {}, values: session.values, layout: session.layout, t: r.t, steps: r.step, running, speed, run: session.run?.run.id ?? null, recorded: !!session.run?.run.recorded, bodies: shapes(), ...ground };
    }
    const sendScene = async () => send({ type: 'simscene', channelId: 'sim', kind: 'simstate', scene: await describe() });
    // A robot that joined while it runs is its own embodiment of the thread: it declares its commands under its id.
    const children = new Set();
    const leave = id => { if (children.delete(id))
        send({ type: 'controls', embodimentId: id, controls: [] }); };
    /** Another simulation, `{ of, scene }`, from step 0: the run so far ends, and the next is of the file it names. */
    async function load(given) {
        const sim = readSimulation(given), loaded = validateSim(withCapture(sim.scene, capture));
        const more = await sceneDevices(loaded, { from: sim.of, read: readDevice }).catch(e => { throw Error(`load: ${e.message}`); });
        defs = { ...defs, ...more };
        const next = placed(loaded, defs);
        if (sim.of !== file.address)
            ref = sim.of;
        file = { address: sim.of, name: next.name };
        scene = next;
        if (!await session.load({ compiled: { scene: next }, values: {}, devices: defs }))
            throw Error('load: a newer load replaced it');
        return { step: 0, t: 0 };
    }
    /** One control message: recorded (with its principal) in the run, then done; the answer goes back with its requestId. */
    async function act(msg) {
        const { action, requestId } = msg, asked = msg.principal ?? principal;
        // The thread mirrors the channel into the payload; a command to a joined robot's embodiment names that robot.
        const { channelId: _channel, ...given0 } = msg.payload ?? {};
        const child = children.has(msg.embodimentId) ? msg.embodimentId : null;
        let body = child ? { ...given0, robotId: child } : given0;
        const answer = result => send({ type: 'action_result', requestId, action, result });
        if (action === 'describe')
            return answer({ ok: true, world: await describe() });
        if (!ACTIONS.includes(action) || (child && !SIM_CHILD_ACTIONS.includes(action)))
            return answer({ ok: false, error: `unknown action ${action}${child ? ` for robot ${child}` : ''}` });
        if (!PRINCIPAL.test(asked ?? ''))
            return answer({ ok: false, error: 'a command needs the principal that sends it (person:<id> or agent:<id>)' });
        // A copied run's lines hold only what its token proves (`addedLinesRefusal`): who asked is this runtime's word.
        const opts = { by: recordsAs ?? asked, said: recordsAs ? { asked } : {} };
        if (action === 'load')
            opts.act = () => load(body);
        else if (action === 'params')
            opts.act = async () => {
                if (!await session.load({ compiled: { scene }, values: { ...session.values, ...(body.values ?? {}) }, devices: defs }))
                    throw Error('params: a newer load replaced it');
                return { step: 0, t: 0 };
            };
        else if (action === 'add_robot') {
            // A robot that joins names its definition by address; the command may carry it (never recorded: the run
            // names the device by its ref, and its joints, so the record is complete).
            const { definition, ...rest } = body;
            try {
                if (typeof rest.device !== 'string')
                    throw Error('add_robot names its device by the address of its definition');
                const def = definition ?? await readDevice(resolveRef(file.address, rest.device));
                if (!def)
                    throw Error(`no device definition at ${rest.device}`);
                body = { ...rest, joints: rest.joints ?? homeJoints(def, robotModel(def, rest.device)) };
                defs = { ...defs, [rest.device]: def };
                session.provide({ [rest.device]: def });
            }
            catch (e) {
                body = rest;
                opts.act = () => { throw e; };
            }
        }
        const r = await session.command(action, body, opts);
        if (r.error)
            return answer({ ok: false, error: r.error });
        if (action === 'run')
            running = true;
        else if (action === 'pause' || action === 'step')
            running = false;
        else if (action === 'speed')
            speed = body.x;
        answer({ ok: true, step: r.step, t: r.t });
        if (action === 'add_robot') {
            children.add(body.id);
            send({ type: 'controls', embodimentId: body.id, controls: SIM_CHILD_CONTROL_SPECS });
        }
        else if (action === 'remove_robot')
            leave(body.robotId);
        else if (action === 'load')
            for (const id of [...children])
                if (!session.scene.robots?.some(x => x.id === id))
                    leave(id);
        if (SCENE_CHANGES.includes(action))
            await sendScene();
    }
    const self = {
        session,
        /** Start the engine; resolves once its first frame is here. */
        async start() {
            const ready = new Promise(resolve => { const off = session.subscribe(() => { off(); resolve(); }); });
            if (!await session.start())
                throw Error('the simulation did not start');
            await ready;
            // A robot's model is read before the first picture, so no picture draws a robot that has one as its hulls.
            for (const r of session.scene.robots ?? []) {
                lookOf(r.device);
                await looks.get(r.device);
            }
            cameraTimer = setInterval(() => camerasOut(true), CAMERA_REPEAT_MS / 4);
            return self;
        },
        /** What a thread is told when its socket opens: the controls, the scene and the newest frame. */
        async hello() {
            send({ type: 'controls', controls: SIM_CONTROL_SPECS });
            for (const id of children)
                send({ type: 'controls', embodimentId: id, controls: SIM_CHILD_CONTROL_SPECS });
            await sendScene();
            sendFrame();
            for (const cam of cameras)
                if (cam.messages)
                    cam.messages.forEach(send);
            camerasOut();
        },
        /** One message of the thread, in order. */
        handle(msg) {
            if (msg?.type !== 'control')
                return chain;
            return chain = chain.then(() => act(msg)).catch(e => send({ type: 'action_result', requestId: msg.requestId, action: msg.action, result: { ok: false, error: e.message } }));
        },
        describe,
        get running() { return running; },
        /** Stops the engine and closes the run; resolves when what was recorded is written. */
        async close(reason = 'session ended') {
            if (closed)
                return;
            closed = true;
            clearTimeout(owed);
            clearInterval(cameraTimer);
            await chain;
            await session.close(reason);
        }
    };
    return self;
}

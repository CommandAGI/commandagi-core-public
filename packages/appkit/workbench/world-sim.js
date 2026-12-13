/**
 * A scene's physics in a world view (docs/worlds-and-runs.md § the scene): a design's, or a world's twin's (its model's
 * scene, designs.js twinScene). Units stay where the file places them; while its scene runs, its bodies draw among them. A body that names a `unit` moves that unit's model;
 * a person (a robot of bodies) draws as its skinned model (sim-people.js); other bodies draw as their shape. The view gets the scene's `force drag` mode: a press on a movable body (or its
 * unit) grabs it; a press on a robot's link pulls that link through the robot's joints. Each grab, drag and release
 * is a command in the simulation's run, recorded with its principal before the engine gets it. It is the simulation
 * editor's session (sim-page.js), so the records are the same.
 *
 * The shell rebuilds the world view on each render; a running simulation outlives that (kept by pane and world, it
 * re-attaches to the new view). If no view takes it back within a moment, it stops and its run closes.
 */
import { h, button, tool, notice } from './dom.js';
import { sceneOf, resolveSim, bodyPose, layoutBodies, placeOf } from '../../domain/world/sim.js';
import { simulatedOnly } from '../../domain/world/catalogs.js';
import { shapeMesh, placeMesh, poseMesh, tether, robotMeshes, robotLinkAt, ghostMeshes, robotLook, nodeLooks, mergedLook, aircraftLook, aircraftMeshes, framePoser } from '../../domain/world/sim-mesh.js';
import { robotModel, placement, forward, quatOf } from '../../domain/world/sim-robots.js';
import { sceneDevices, robotLooks } from '../../runtime/adapters/sim-devices.js';
import { placeBodyRobots } from '../../domain/world/sim-bodies.js';
import { readPeople, peopleMeshes } from './sim-people.js';
import { pageSimSession, simDragHandler, fixedBody, placeNote } from './sim-page.js';
import { policyRunner, policyFiles } from './sim-policy-run.js';
import { resolveRef } from '../../domain/world/addresses.js';
import { headCamera } from '../../domain/world/g1-camera.js';
import { latestStateFeed } from '../../runtime/adapters/follow-run.js';
import { l10n } from './i18n.js';
import { simAgentsPanel } from './editors/sim-agents.js';
const live = new Map();
/**
 * The scene a world view steps: a design's own (sim.js sceneOf), or a world's twin's, which is its model's scene as
 * designs.js twinScene read it (app.js twinWorld puts it on the world). A world declares no physics: with no model
 * scene it is refused, naming why.
 */
export function steppedScene(file) {
    if (simulatedOnly(file))
        return sceneOf(file);
    if (!file?.scene)
        throw Error(file?.model ? l10n('workbench.ui.world-model-declares-no-scene', '{name} has no scene to step: its model {model} declares none', { name: file.name ?? '', model: file.model }) : l10n('workbench.ui.world-names-no-model', '{name} has no scene to step: it names no model (a .3d.tsx beside it that holds the scene)', { name: file?.name ?? '' }));
    return file.scene;
}
const colour = b => b.color ?? (fixedBody(b) ? [.42, .45, .43] : [.85, .62, .3]);
/** How a body of the scene is drawn: a warm fixed body is wood (a bench), any other fixed one powder-coated, a loose one plastic. */
const bodyMaterial = b => { if (!fixedBody(b))
    return 'plastic-light'; const [r, g, bl] = colour(b); return r > g && g > bl && r - bl > .12 ? 'wood' : 'powder-coat'; };
/** A fixed box whose top is the ground (z ≈ 0) and wider than 2 m: the view's own floor stands for it, so it is not drawn. */
const isFloor = b => fixedBody(b) && b.shape?.type === 'box' && Math.abs((b.at?.[2] ?? 0) + b.shape.hz) < 1e-3 && b.shape.hx > 1 && b.shape.hy > 1;
/**
 * The scene's bodies where the world starts them, for a view whose simulation is not running: the bench, the tray and
 * the cubes stand among the units before the first step, so the world looks like what will run. Ids are `sim:<id>`.
 */
export function stillBodies(world) {
    let resolved;
    try {
        resolved = resolveSim(steppedScene(world)).scene;
    }
    catch {
        return [];
    }
    return (resolved.bodies ?? []).filter(b => !b.unit && !isFloor(b)).map(b => { const m = placeMesh(shapeMesh(b.shape), b.at ?? [0, 0, 0], b.rot ?? [0, 0, 0, 1]); return { id: `sim:${b.id}`, positions: m.positions, normals: m.normals, color: colour(b), material: { name: bodyMaterial(b) } }; });
}
/** A robot of the scene is a unit of the world: the unit its id names, else the one unit of its device; null when none. */
function robotUnitOf(world, r) {
    const units = world.units ?? [], byDevice = units.filter(u => u.device === r.device);
    return (units.find(u => u.uid === r.id) ?? (byDevice.length === 1 ? byDevice[0] : null))?.uid ?? null;
}
/**
 * What the world view draws of a scene while it runs, read before its engine starts. `world`, `layout()`,
 * `readDevice`, `readModel`: as worldSimControls takes them. → { scene0 (the scene as placed: its people are bodies),
 * resolved, devices, bodies, byUnit, nodeUnits, robotUnits, pose0, robots, robotCache, aircraftLooks, aircraftCache,
 * people (sim-people.js readPeople's), peopleUndrawn (why a person keeps its hulls) }.
 */
export async function sceneLooks({ world, layout, readDevice = async () => null, readModel = null }) {
    // Its robots' definitions, read by their refs from the world's address before the engine starts; a robot of
    // bodies (a person) is its bodies and constraints from then on (sim-bodies.js), drawn as its skinned model.
    const declared = steppedScene(world), all = await sceneDevices(declared, { from: world.address, read: readDevice });
    const { scene: scene0, people } = placeBodyRobots(declared, all), resolved = resolveSim(scene0).scene;
    const devices = Object.fromEntries(Object.entries(all).filter(([ref]) => [...(scene0.robots ?? []), ...(scene0.aircraft ?? []), ...people].some(r => r.device === ref)));
    const entry = { scene0, resolved, devices, placed: people, bodies: new Map(), byUnit: new Map(), nodeUnits: new Set(), robotUnits: new Set(), pose0: new Map(), robots: [], robotCache: new Map() };
    const robotRefs = new Set((scene0.robots ?? []).map(r => r.device)), robotDefs = Object.fromEntries(Object.entries(devices).filter(([ref]) => robotRefs.has(ref)));
    const models = Object.fromEntries(Object.entries(robotDefs).map(([ref, def]) => [ref, robotModel(def, ref)]));
    // Each robot is drawn as its model (the same nodes the still unit shows), posed by the frame's joint angles.
    const looks = await robotLooks(robotDefs, models, { readModel, forward, robotLook });
    // Each aircraft as its definition's model at the frame's pose, with its trail; the unit of its id is not drawn
    // still while it flies. A model that does not read leaves the trail alone (sim-mesh.js aircraftMeshes).
    entry.aircraftLooks = new Map();
    entry.aircraftCache = new Map();
    for (const a of scene0.aircraft ?? []) {
        const meshes = readModel ? await Promise.resolve(readModel(devices[a.device])).catch(() => null) : null;
        entry.aircraftLooks.set(a.id, meshes ? aircraftLook(meshes) : null);
    }
    entry.robots = (resolved.robots ?? []).map(r => { const model = models[r.device]; return { id: r.id, model, look: looks[r.device], place: placement(r), order: Object.keys(r.joints).map(n => model.joints.findIndex(j => j.name === n)) }; });
    // A robot of the scene is a unit of the world: while it runs, its posed links are that unit, so the unit's still
    // model is not drawn, and a press lands on a link.
    entry.robotUnits = new Set([...(resolved.robots ?? []).map(r => robotUnitOf(world, r)).filter(Boolean), ...(resolved.aircraft ?? []).map(a => a.id)]);
    for (const b of resolved.bodies ?? []) {
        entry.bodies.set(b.id, { spec: b, local: shapeMesh(b.shape), placed: null });
        if (b.unit && !b.nodes)
            entry.byUnit.set(b.unit, b);
        entry.pose0.set(b.id, { p: b.at, q: b.rot ?? [0, 0, 0, 1] });
    }
    // A robot of bodies: each body draws its nodes of its unit's model (as the world view places that unit), so the
    // unit is drawn by its bodies while the simulation runs; a press on a node grabs its body.
    const placedUnits = layout();
    for (const [id, pieces] of nodeLooks(resolved.bodies ?? [], uid => { const m = placedUnits.filter(x => x.id === uid && x.name); return m.length ? m : null; })) {
        const x = entry.bodies.get(id);
        x.look = pieces.map(p => ({ ...p, placed: null }));
        x.local = mergedLook(pieces);
        entry.nodeUnits.add(x.spec.unit);
    }
    // A person is drawn as its skinned model, its skin following its bodies (sim-people.js); its bodies' hulls are not
    // drawn, and a unit of it is drawn by its skin. A person whose model does not read keeps its hulls.
    const got = await readPeople(people, scene0.bodies ?? [], readModel);
    entry.people = got.people;
    entry.peopleUndrawn = got.problems;
    for (const id of got.skinned) {
        const x = entry.bodies.get(id);
        if (!x)
            continue;
        x.skinned = true;
        if (x.spec.unit)
            entry.nodeUnits.add(x.spec.unit);
    }
    return entry;
}
/**
 * The people of a scene, read for a replay of its run (a past run's `sim` frames pose their skins: sim-people.js
 * peopleMeshes). → readPeople's { people, skinned, problems }; none when the scene places no person.
 */
export async function scenePeople({ world, readDevice = async () => null, readModel = null }) {
    const declared = steppedScene(world);
    if (!(declared.robots ?? []).length)
        return { people: [], skinned: new Set(), problems: [] };
    const { scene, people } = placeBodyRobots(declared, await sceneDevices(declared, { from: world.address, read: readDevice }));
    return readPeople(people, scene.bodies ?? [], readModel);
}
/**
 * Scene tools for a world view. `key`: the view (pane and world); `world`: a design, or a world with its twin's
 * `scene`, read with its address; `scene`: the SceneView; `layout()`: the units' placed meshes (ids are unit uids); `readDevice(address)`:
 * the definition a robot of its scene names (null when none reads); `readModel(definition)`: its model's meshes (null when
 * it does not read), which draw the robot (sim-mesh.js robotLook); `source`: the run root
 * (a folder holding runs/: the world's folder, or the pane's when that cannot be written); `model(frame, layout)`: the
 * world's model as drawn at a frame (its parts posed by the frame: a part that rides on a robot's frame); `ofRef`: the ref its
 * run.json writes for the world (its `of`); `writable`: whether runs are recorded there; `principal()`: who acts.
 * Returns { tools, dispose }.
 */
export function worldSimControls({ key, world, scene, layout, model = () => [], readDevice = async () => null, readModel = null, readBytes = async () => null, source, ofRef, writable, principal, toast, hint, token = null }) {
    const status = h('span', { class: 'ed-ro', 'data-world-sim': 'off' }, '');
    // The agents of the running scene and its run's conversation (editors/sim-agents.js, the simulation editor's
    // Agents tab), shown in the world's Agents tab while the simulation runs in this view.
    const agentsEl = h('div', { 'data-world-scene-agents': '' });
    // A robot's head camera, first person (g1-camera.js): its colour picture drawn from the running scene's newest frame,
    // a few times a second while the panel is shown.
    const camCanvas = h('canvas', { 'data-head-camera-canvas': '', width: 320, height: 180, style: 'width:100%;image-rendering:auto;background:#111' });
    const camNote = h('div', { 'data-head-camera-note': '', class: 'muted' }, l10n('workbench.ui.head-camera-idle', 'A robot\'s head camera shows here while its simulation runs'));
    const cameraEl = h('div', { 'data-head-camera': '' }, camCanvas, camNote);
    let camTimer = 0;
    function drawHeadCamera() {
        const entry = e, person = entry?.placed?.find(p => (p.definition.channels ?? []).some(c => c.id === 'head-color'));
        if (!entry?.latest || !person || !cameraEl.isConnected || !entry.session.layout)
            return;
        try {
            const img = headCamera({ scene: entry.resolved, layout: entry.session.layout, frame: entry.latest.frame, person, channel: 'head-color' });
            camCanvas.width = img.width;
            camCanvas.height = img.height;
            camCanvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength), img.width, img.height), 0, 0);
            camNote.textContent = l10n('workbench.ui.head-camera-of', '{unit} · head camera · t = {t} s', { unit: person.id, t: (entry.latest.t ?? 0).toFixed(1) });
            cameraEl.dataset.headCamera = person.id;
        }
        catch (err) {
            camNote.textContent = String(err.message ?? err);
        }
    }
    let e = live.get(key);
    const view = { scene, layout, model, status, hint, fitted: false, posed: new Map() };
    const dragBtn = tool('hand', l10n('workbench.ui.force-drag', 'Force drag'), () => {
        if (!e)
            return;
        e.dragging = !e.dragging;
        applyDrag();
        if (e.dragging)
            hint(notice(l10n('workbench.ui.world-force-drag-hint', 'Force drag: press a body of the simulation (or the unit it moves) or a link of a robot, and move; a spring pulls it toward the pointer (a robot\'s joints resist it). Every grab, move and release is recorded in this world\'s simulation run with your name')));
    }, { 'aria-pressed': 'false', disabled: true, 'data-world-sim-drag': '', title: l10n('workbench.ui.grab-a-body-and-pull-it', 'Grab a body and pull it with a spring toward the pointer') });
    // A live session's run stays in memory (its own place) until the person saves runs: a drag in a checkout adds no folder to the world's runs/.
    let saveRuns = false;
    const saveBtn = writable ? tool('save', l10n('workbench.ui.save-runs-in-this-world', 'Save runs in this world'), () => { saveRuns = !saveRuns; saveBtn.setAttribute('aria-pressed', String(saveRuns)); }, { 'aria-pressed': 'false', 'data-world-sim-save': '', title: l10n('workbench.ui.save-runs-in-this-world-next', 'Write the next simulation run to {folder}; off: it stays in memory', { folder: source?.name ?? source?.id ?? '' }) }) : null;
    // One start at a time: the run button and a unit's prompt may both ask for it.
    let starting = null;
    async function ensure() {
        if (e)
            return e;
        runBtn.setAttribute('aria-pressed', 'true');
        starting ??= (async () => {
            try {
                e = await begin();
                live.set(key, e);
                attach();
                return e;
            }
            catch (err) {
                runBtn.setAttribute('aria-pressed', 'false');
                throw err;
            }
            finally {
                starting = null;
            }
        })();
        return starting;
    }
    const runBtn = tool('play', l10n('workbench.ui.simulate', 'Simulate'), async () => {
        if (e) {
            stop(e);
            return;
        }
        await ensure().catch(err => toast(err, true));
    }, { 'aria-pressed': 'false', 'data-world-sim-toggle': '', title: l10n('workbench.ui.simulate-world-in-memory', 'Run this world\'s simulation here, among its units; its run stays in memory unless you save runs') });
    function applyDrag() {
        scene.setDrag(e?.dragging ? e.handler : null);
        dragBtn.setAttribute('aria-pressed', String(!!e?.dragging));
    }
    async function begin() {
        const entry = { ...await sceneLooks({ world, layout, readDevice, readModel }), onFrame: new Set(), latest: null, frameReq: 0, dragging: false, view: null, timer: null };
        const { scene0, devices } = entry;
        // A person whose model does not read is drawn as its bodies' hulls, and the view says why.
        if (entry.peopleUndrawn.length)
            hint(notice(l10n('workbench.ui.people-drawn-as-hulls', 'Drawn as their bodies\' hulls: {why}', { why: entry.peopleUndrawn.join('; ') }), 'warn'));
        status.dataset.people = String(entry.people.length);
        entry.session = pageSimSession({
            scene: scene0, devices: async () => devices, principal,
            // A policy's own files (a G1's walking policy, sim-locomotion.js): read by the scene's refs, for its host.
            files: () => policyFiles(entry.resolved, world.address, readBytes),
            run: { of: () => world, ofRef: () => ofRef, title: `${world.name} (simulation)`, sink: () => writable && saveRuns ? source : null },
            onFrame: m => { entry.latest = m; if (entry.policy && entry.session.running)
                entry.predict = entry.policy.frame(m).predict; if (!entry.frameReq)
                entry.frameReq = requestAnimationFrame(() => paint(entry)); },
            onCommand: c => { const st = entry.view?.status; if (st)
                st.dataset.commands = String(Number(st.dataset.commands ?? 0) + 1); if (c.error)
                toast(l10n('workbench.ui.refused-error', 'Refused: {error}', { error: c.error }), true); },
            // Where the world runs: said in the status while it runs on a server place (it moves there when this page falls behind).
            onPlace: m => { const st = entry.view?.status; if (st) {
                st.dataset.place = m.moving ? 'moving' : m.place;
                st.title = placeNote(m) ?? '';
            } },
            onRun: rec => { entry.run = rec?.run ?? null; const st = entry.view?.status; if (st) {
                st.dataset.run = rec?.run.id ?? '';
                st.dataset.recorded = String(!!rec?.run.recorded);
            } },
            onError: err => toast(err, true),
            onFail: err => { const st = entry.view?.status; if (st) {
                st.textContent = l10n('workbench.ui.the-simulation-engine-did-not-start', 'The simulation engine did not start: {message}', { message: err.message });
                st.dataset.worldSim = 'failed';
            } }
        });
        entry.handler = simDragHandler(entry.session, {
            bodyOf: id => { if (!id)
                return null; if (id.startsWith('sim:'))
                return entry.bodies.get(id.slice(4))?.spec ?? null; if (id.startsWith('robot:'))
                return entry.latest && entry.session.layout ? robotLinkAt(entry.robots, entry.session.layout, entry.latest.frame, id, { forward }) : null; return entry.byUnit.get(id) ?? null; },
            refuse: ({ id, type }) => entry.view?.hint(notice(l10n('workbench.ui.id-is-value-it-cannot-be', '{id} is {value}: it cannot be dragged', { id, value: type ?? 'not a body' }), 'warn'))
        });
        entry.view = view;
        const sim = await entry.session.start({ reason: l10n('workbench.ui.simulation-closed', 'Simulation closed') });
        if (!sim)
            throw Error(l10n('workbench.ui.the-simulation-engine-did-not-start', 'The simulation engine did not start: {message}', { message: world.name }));
        // The scene's policies drive it as they do in the simulation editor; their next move is drawn as a ghost.
        // The world's follow policies with a simulated follower drive the scene's robot that is their unit; each one's
        // leader is polled from the local host at its rate (docs/follow.md § scene).
        const resolved = entry.resolved, follows = followsOf(world, resolved, entry);
        entry.policy = (resolved.policies ?? []).length || follows.length ? policyRunner({ session: entry.session, scene: resolved, layout: () => entry.session.layout, robots: Object.fromEntries(entry.robots.map(r => [r.id, { model: r.model, place: r.place }])), follows, onError: (pol, err) => toast(l10n('workbench.ui.policy-id-stopped-message', 'Policy {id} stopped: {message}', { id: pol.id, message: err.message }), true) }) : null;
        entry.ghostCache = new Map();
        entry.agentsPanel = (entry.session.scene?.agents ?? []).length ? simAgentsPanel({ session: entry.session, me: principal, toast, robots: () => Object.fromEntries(entry.robots.map(r => [r.id, { joints: r.model.joints.map(j => ({ name: j.name, lo: j.lo, hi: j.hi })) }])) }) : null;
        entry.agentsPanel?.attach();
        entry.session.play();
        return entry;
    }
    function attach() {
        clearTimeout(e.timer);
        e.view = view;
        runBtn.setAttribute('aria-pressed', 'true');
        dragBtn.disabled = false;
        status.dataset.worldSim = 'running';
        status.dataset.run = e.run?.id ?? '';
        status.dataset.recorded = String(!!e.run?.recorded);
        // For browser checks (like the simulation editor's `__sim`): the view's scene and the running entry.
        status.__worldSim = { scene, entry: e };
        agentsEl.replaceChildren(...(e.agentsPanel ? [e.agentsPanel.el] : []));
        clearInterval(camTimer);
        camTimer = setInterval(drawHeadCamera, 250);
        applyDrag();
        paint(e);
    }
    function stop(entry) {
        live.delete(key);
        clearInterval(camTimer);
        clearTimeout(entry.timer);
        for (const t of entry.feeds ?? [])
            clearInterval(t);
        cancelAnimationFrame(entry.frameReq);
        entry.agentsPanel?.detach();
        if (entry.view === view)
            agentsEl.replaceChildren();
        void entry.session.close(l10n('workbench.ui.simulation-closed', 'Simulation closed'));
        if (entry.view === view) {
            e = null;
            scene.setDrag(null);
            dragBtn.disabled = true;
            dragBtn.setAttribute('aria-pressed', 'false');
            runBtn.setAttribute('aria-pressed', 'false');
            scene.setOverlay([]);
            scene.setGhost([]);
            scene.setMeshes([...layout(), ...stillBodies(world)]);
            status.textContent = '';
            status.dataset.worldSim = 'off';
        }
    }
    if (e) {
        view.fitted = true;
        attach();
    }
    const onHide = () => live.get(key)?.session.closeNow(l10n('workbench.ui.page-closed', 'Page closed'));
    window.addEventListener('pagehide', onHide);
    /**
     * What a unit's in-scene controls act through (unit-affordance.js): the robot a unit is, its state,
     * the scene's bodies, and commands recorded in the simulation's run with who gave them. Nothing here bypasses the
     * session: every command is the run's record before the engine gets it.
     */
    const resolved = (() => { try {
        return resolveSim(steppedScene(world)).scene;
    }
    catch {
        return null;
    } })();
    // A robot of the scene is a unit of the world (the unit its id names, else the one unit of its device).
    const robotUnit = r => robotUnitOf(world, r);
    /** The world's simulated follow policies as the scene runs them: { spec (robot: the scene's robot), leader }. */
    function followsOf(w, res, entry) {
        entry.feeds = [];
        return (w.policies ?? []).filter(p => p.kind === 'follow' && p.reality === 'simulation').flatMap(spec => {
            const robot = (res.robots ?? []).find(r => robotUnit(r) === spec.robot);
            if (!robot) {
                toast(l10n('workbench.ui.follow-no-scene-robot', 'Policy {id}: the scene has no robot that is unit {unit}', { id: spec.id, unit: spec.robot }), true);
                return [];
            }
            const at = w.address ?? w.id, [world, unit] = String(spec.leader.unit).includes('#') ? spec.leader.unit.split('#') : [at, spec.leader.unit];
            const read = latestStateFeed({ headers: token ? { 'x-commandagi-window': token } : {}, world, run: spec.leader.run, unit, ...(spec.leader.channel ? { channel: spec.leader.channel } : {}), ...(spec.leaderTimeoutMs ? { timeoutMs: spec.leaderTimeoutMs } : {}) });
            let latest = null, asking = false;
            entry.feeds.push(setInterval(() => { if (asking)
                return; asking = true; void read().then(s => { latest = s; }).finally(() => { asking = false; }); }, Math.round(1000 / (spec.hz ?? 30))));
            return [{ spec: { ...spec, robot: robot.id }, leader: () => latest, now: () => Date.now() }];
        });
    }
    const control = {
        get running() { return !!e; },
        ensure,
        /** The scene's robot that a unit is ({ id, joints: [names], start: the joints the scene starts it at }), or null. */
        robotOf: uid => { const r = (resolved?.robots ?? []).find(x => robotUnit(x) === uid); return r ? { id: r.id, joints: Object.keys(r.joints), start: { ...r.joints } } : null; },
        /** The scene's bodies a person can name: { id, color, movable, half (m, a box's largest half size) }. */
        bodies: () => (resolved?.bodies ?? []).filter(b => b.id !== 'ground').map(b => ({ id: b.id, color: b.color ?? null, movable: !fixedBody(b), half: b.shape?.type === 'box' ? Math.max(b.shape.hx, b.shape.hy, b.shape.hz) : (b.shape?.r ?? 0.02), top: b.shape?.type === 'box' ? b.shape.hz : 0 })),
        layout: () => e?.session.layout ?? null,
        frame: () => e?.latest?.frame ?? null,
        give: ({ verb, ...body }, by) => e ? e.session.command(verb, body, { by }) : Promise.resolve({ error: l10n('workbench.ui.simulation-not-running', 'The simulation is not running') }),
        run: () => e?.session.run?.run ?? null,
        onFrame: fn => { const entry = e; entry?.onFrame.add(fn); return () => entry?.onFrame.delete(fn); }
    };
    return {
        control,
        tools: [runBtn, dragBtn, ...(saveBtn ? [saveBtn] : []), status],
        /** Where the running scene's agents and conversation are shown (empty while it does not run, or has none). */
        agentsEl,
        /** A robot's head camera while the scene runs (a G1's `head-color` channel). */
        cameraEl,
        dispose() {
            clearInterval(camTimer);
            window.removeEventListener('pagehide', onHide);
            const entry = live.get(key);
            if (!entry || entry.view !== view)
                return;
            // Detached: a re-render takes it back at once; a closed pane or another world never does.
            entry.view = null;
            entry.timer = setTimeout(() => { if (!entry.view && live.get(key) === entry)
                stop(entry); }, 1500);
        }
    };
}
function paint(e) {
    e.frameReq = 0;
    const m = e.latest, v = e.view;
    if (!m || !v || !e.session.layout)
        return;
    const L = e.session.layout;
    for (const fn of e.onFrame)
        try {
            fn(m);
        }
        catch { /* a follower's own failure */ }
    v.scene.setMeshes(frameMeshes(e, v, m, L), { fit: !v.fitted, selected: e.bodies.has(e.session.grabbed) ? `sim:${e.session.grabbed}` : undefined });
    v.fitted = true;
    const ghost = e.predict ? ghostMeshes(e.predict, e.robots, id => e.bodies.get(id)?.local ?? null, e.ghostCache, { forward, quatOf }) : [];
    if (ghost.length || v.scene.ghost?.length)
        v.scene.setGhost(ghost);
    const g = m.grab;
    v.scene.setOverlay(g ? [{ id: undefined, ...tether(g.point.map(x => x * 1000), g.target.map(x => x * 1000), Math.max(4, v.scene.state.distance * 0.004)), color: [1, .45, .18], material: { name: 'default' } }] : []);
    v.status.textContent = l10n('workbench.ui.world-sim-status', 'Simulating {name} · t {t} s', { name: e.scene0.name, t: m.t.toFixed(2) });
    v.status.dataset.t = m.t.toFixed(3);
    v.status.dataset.grabbed = e.session.grabbed ?? '';
}
/**
 * What the world view draws at frame `m` ({ frame }) of a running scene laid out as `L` (simLayout): the units (a unit
 * a body moves, posed with it), the scene's bodies, its robots, its aircraft, its people's skins and the world's model.
 * `e`: sceneLooks' entry; `v`: { layout(), model(m, L), posed: Map }.
 */
export function frameMeshes(e, v, m, L) {
    const f = m.frame, meshes = [], unitMeshes = v.layout();
    unitMeshes.forEach((um, i) => {
        if (e.robotUnits.has(um.id) || e.nodeUnits.has(um.id))
            return;
        const body = e.byUnit.get(um.id);
        if (!body)
            return meshes.push(um);
        const to = bodyPose(L, f, body.id), out = poseMesh(um, e.pose0.get(body.id), to, v.posed.get(i));
        v.posed.set(i, out);
        meshes.push({ ...um, positions: out.positions, normals: out.normals });
    });
    for (const b of layoutBodies(L)) {
        const x = e.bodies.get(b.id);
        if (x.skinned)
            continue;
        // A fixed body never moves: placed once.
        const { p, q, fixed } = placeOf(b, f);
        if (x.look) {
            for (const piece of x.look) {
                if (!fixed || !piece.placed)
                    piece.placed = placeMesh(piece.local, p, q, piece.placed ?? undefined);
                meshes.push({ id: `sim:${b.id}`, positions: piece.placed.positions, normals: piece.placed.normals, color: piece.color ?? colour(x.spec), material: piece.material ?? { name: 'plastic-light' } });
            }
            continue;
        }
        if ((x.spec.unit && unitMeshes.some(u => u.id === x.spec.unit)) || isFloor(x.spec))
            continue;
        if (!fixed || !x.placed)
            x.placed = placeMesh(x.local, p, q, x.placed ?? undefined);
        meshes.push({ id: `sim:${b.id}`, positions: x.placed.positions, normals: x.placed.normals, color: colour(x.spec), material: { name: bodyMaterial(x.spec) } });
    }
    for (const rm of robotMeshes(e.robots, L, f, e.robotCache, { forward, quatOf, color: [.78, .8, .84], material: { name: 'plastic-light' } }))
        meshes.push(rm);
    meshes.push(...aircraftMeshes(e.aircraftLooks ?? new Map(), L, f, e.aircraftCache ?? new Map()));
    // Each person, its skin posed by its bodies in this frame.
    if (e.people?.length) {
        const at = new Map(L.bodies.map(b => [b.id, b.at]));
        const fp = framePoser(L, f);
        meshes.push(...peopleMeshes(e.people, id => at.get(id), f, { id: id => `sim:${id}`, clothAt: fp.clothAt, faceOf: fp.faceOf }));
    }
    // The world's model at this frame: a part that rides on a robot's frame (a world's link) moves with it.
    meshes.push(...v.model(m, L));
    return meshes;
}

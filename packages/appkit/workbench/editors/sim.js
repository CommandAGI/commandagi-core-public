/**
 * Simulation editor: a design (a `.3d.tsx` that places units or holds a scene, docs/formats.md § a 3D document's units).
 * A design is read as the graph its code declares
 * (design-file.js); its scene edits and camera drags are written into its code (its `<slot name="scene">` and its
 * `<unit>`s) as the smallest change; a design that places units and holds no scene opens as a blank scene, and its
 * first body writes the slot. What follows says "world" of the design. Its `scene` runs in its worker
 * (runtime/adapters/sim-worker.js). The file is code: it runs in the page's sandbox. A file that is no design with units
 * or a scene, or that does not run, opens as text. Its runs are simulated runs of it (run.json
 * `of: ../../<name>.3d.tsx`, `reality: simulation`), kept in memory (the session's own place); with "save runs" on and a
 * writable folder they are written beside the design (its runs/).
 * The scene view draws its bodies (and the particle sets among them). Grids are heat maps, particle sets are dots seen
 * from the side or above, spiking populations are rasters, optics benches show their rays, and systems are charts. Its
 * parameters are sliders that restart it. The scene has two modes: `orbit` (the ordinary camera) and `force drag`, which
 * grabs a body and pulls it toward the pointer with a spring, with a tether from the grabbed point to the target. The
 * simulation's run records every command with the principal that gave it, before the engine receives it (runtime/adapters/sim-session.js,
 * runtime/adapters/sim-run.js). With no bodies, the first field, particle set or bench is drawn large in the scene's
 * place. When the scene has entities with a place (states, markets, chokepoints …), the globe (editors/globe-view.js)
 * takes that place: each entity is coloured by a quantity picked in its bar (its own state, or what an economic system
 * computes for it), and its relations are arcs as wide as what flows along them. A click shows the entity's own view
 * (what it sees, its state, its forecasts). The Run tab lists every entity's forecast for this step, what happened and the
 * error, as the run records them. A robot of the scene (`robots`) is drawn from each frame: its links posed by forward
 * kinematics from the recorded joint angles, its tool point marked, what it holds drawn as the body it is. Its panel
 * gives the commands the engine declares — a joint's target, the tool to a point (ik), grip and release, and stop
 * (safing: always there) — each recorded with its principal before the engine gets it. A past run of the world is
 * replayed from its data.bin (its frames, scrubbed or played; docs/formats.md § replay); run or reset goes back to live.
 * With no run open, the scene is edited (docs/formats.md § simulations, editing the scene): `move` drags a body, its panel types its
 * place, turn about z and mass, and bodies are added and removed. Each edit is written into the design's code through its
 * code session (domain/world/scene-edits.js), then the editor opens the file again and the engine starts from it. A run
 * open, a drag in `move` is the run's force drag: a command to the run, not an edit of the file.
 * The pane is the scene and its toolbar only (owner 2026-10-30: "we have a RHS for a reason"). What is read or worked
 * beside it is two tabs of the shell's right region (docs/regions.md): World (the description, the policies, the
 * parameters, the scene's edits) and Run (the robots, the charts and forecasts, the commands, the run, the replay). A
 * world with nothing for the scene view (only charts) shows its charts in the pane.
 */
import { h, button, tool as toolButton, toolSep, retool, notice } from '../dom.js';
import { icon } from '../icons.js';
import { SceneView } from '../scene.js';
import { fileBar, headerActions, kb } from './chrome.js';
import { openMenu } from '../menu.js';
import { sceneOf, resolveSim, recordEvery, particleCapacity, systemState, simLayout, bodyPose, layoutBodies, placeOf } from '../../../domain/world/sim.js';
import { address, isAddress, resolveRef } from '../../../domain/world/addresses.js';
import { ScopedSource } from '../../../runtime/adapters/files.js';
import text from './text.js';
import { runsOfFile, loadRun } from '../runs.js';
import { readPlcPrograms, opsEventsOf } from '../../../domain/world/sim-ops.js';
import { ECONOMIC_SYSTEMS, ECONOMIC_QUANTITIES, HEADLINE, simGraph, forecastScores, readTables } from '../../../domain/world/sim-entities.js';
import { mountGlobe } from './globe-view.js';
import { materialById, withGrade } from '../../../domain/world/materials.js';
import { clothPeakPressure, pressureScale, PRESSURE_STOPS, deformableMeshId, deformableDrag, rodMesh, rodDrawRadius, shapeMesh, placeMesh, poseMatrix, tether, particlesMesh, clothMesh, latticeSheet, robotMeshes, robotLinkAt, skinMarks, ghostMeshes, robotLook, nodeLooks, mergedLook, aircraftLook, aircraftMeshes } from '../../../domain/world/sim-mesh.js';
import { transform } from '../../../domain/world/geometry.js';
import { robotModel, placement, forward, quatOf } from '../../../domain/world/sim-robots.js';
import { placeBodyRobots } from '../../../domain/world/sim-bodies.js';
import { headCamera } from '../../../domain/world/g1-camera.js';
import { readPeople, peopleMeshes } from '../sim-people.js';
import { framePoser } from '../../../domain/world/sim-mesh.js';
import { unitCameraMarks, unitCameras } from '../../../domain/world/scene-cameras.js';
import { cameraHandles, patchedUnits } from '../camera-handles.js';
import { toolMarker } from '../../../domain/world/pose.js';
import { taxelGrid, readingAt, TACTILE } from '../../../domain/world/tactile.js';
import { pageSimSession, simDragHandler, simTouchHandler, fixedBody, placeNote } from '../sim-page.js';
import { policyRunner, policyFiles } from '../sim-policy-run.js';
import { simAgentsPanel } from './sim-agents.js';
import { sceneDevices, robotLooks } from '../../../runtime/adapters/sim-devices.js';
import { drawHeat, drawSeries, drawParticles, drawRaster, drawOptics, SERIES } from './sim-views.js';
import { l10n } from '../i18n.js';
import { DESIGN_FILE, isDesign } from '../../../domain/world/catalogs.js';
import { editScene, boundField, yawOf, BLANK_HZ } from '../../../domain/world/scene-edits.js';
import { openDesign, designText } from '../design-file.js';
import { opsSurface } from './sim-ops.js';

const IN_SCENE = new Set(['granular', 'fluid', 'cloth', 'soft']);
/** A rod set is drawn in the scene (and can be pressed) when every node is recorded; a thinned record keeps its own view. */
const inScene = p => IN_SCENE.has(p.kind) || (p.kind === 'rod' && recordEvery(p.record) === 1);
const MODES = ['orbit', 'drag', 'move', 'touch'];
/** Touch's marks, by connector state (world/sim-touch.js): the pressed pin, and a socket it is aligned with. */
const TOUCH_COLORS = { free: [.96, .62, .04], aligned: [.09, .64, .29], seated: [.15, .39, .92], 'pulled-out': [.86, .15, .15] };
export default {
    // A design (a `.3d.tsx`) opens in the 3D app, with this editor as an "open with" (the shell opens a design with no
    // features here: app.js openDesignFile).
    id: 'sim', name: 'Simulation', extensions: [], match: path => DESIGN_FILE.test(String(path ?? '')), capabilities: { edit: true }, keepAlive: true, icon: 'orbit',
    /** One editor in the pane: a scene edit opens the written file again in its place (`reopen`), carrying the view. */
    async mount(container, file, ctx) {
        let dispose = null, gone = false, seq = 0;
        async function open(f, carry) {
            const my = ++seq, was = dispose;
            dispose = null;
            await was?.();
            if (gone || my !== seq)
                return;
            container.replaceChildren();
            const d = await mountSim(container, f, ctx, carry, reopen);
            if (gone || my !== seq)
                return void d?.();
            dispose = d;
        }
        async function reopen(carry) {
            const r = await ctx.source.read(ctx.path);
            await open({ ...file, bytes: r.bytes, version: r.version ?? null }, carry);
        }
        await open(file, null);
        return () => { gone = true; seq++; void dispose?.(); };
    }
};
/** The editor of one version of the file. `carry`: what an edit's reopen keeps ({ mode, selected, view, written }). */
async function mountSim(container, file, ctx, carry, reopen) {
        let doc, scene0;
        const fileName = String(ctx.path ?? file.name ?? 'design.3d.tsx').split('/').pop();
        let worldAddress = null;
        try {
            worldAddress = address(ctx.source.id, ctx.path);
        }
        catch { /* a source without an address (a picked file): the run stays in memory */ }
        const at = worldAddress ?? `picked://0/${fileName}`;
        // A design (a `.3d.tsx` that places units or holds a scene) is read as the graph its code declares; its scene
        // and units are written back into that code (design-file.js). `design.run` is what the last run declared.
        if (!isDesign({ address: at }))
            return text.mount(container, file, ctx);
        const design = { run: null, version: file.version ?? null };
        let simWorld, looks = [], featured = false;
        try {
            // What it imports is read from its own source, beside it (a facility imports its tables: global/factories).
            const o = await openDesign(ctx.path && ctx.source?.read ? ctx.path : fileName, file.bytes, at, ctx.path && ctx.source?.read ? async (p) => (await ctx.source.read(p))?.bytes ?? null : null);
            // A design that places no unit and holds no scene has nothing to simulate: it opens as the text it is.
            if (!o || (!o.design.scene && !o.design.units.length))
                return text.mount(container, file, ctx);
            design.run = o.run;
            doc = o.design;
            // A design that makes bodies of its features (a room of boxes, placed models) runs as the 3D app compiles it:
            // its bodies, their grades and the declared scene merged by the one compiler, each body drawn with the look the
            // 3D app's viewport gives it (previews.js simulatedAt). What it declares stays the code's: an edit writes that.
            featured = o.features > 0 && !!worldAddress && typeof ctx.services?.simulateDesign === 'function';
            let rows = null;
            if (featured) {
                const building = notice(l10n('workbench.ui.sim-building-design-bodies', 'Building the bodies of {file}', { file: fileName }), 'info');
                container.append(building);
                const built = await ctx.services.simulateDesign(worldAddress).finally(() => building.remove());
                if (!built)
                    throw Error(l10n('workbench.ui.sim-design-not-built-here', 'Its features are not built here: the 3D app is not bundled with this page'));
                simWorld = { ...doc, scene: built.scene };
                looks = built.looks ?? [];
            }
            else {
                simWorld = doc.scene ? doc : { ...doc, scene: { hz: BLANK_HZ } };
                // A declared body's grade (`grade`) gives it the density, friction and restitution of its row of the
                // materials tables along the design's search path, as the 3D compiler gives it (world/materials.js withGrade).
                if ((simWorld.scene.bodies ?? []).some(b => typeof b.grade === 'string')) {
                    rows = worldAddress ? await Promise.resolve(ctx.services?.designMaterials?.(worldAddress)).catch(() => null) : null;
                    simWorld = { ...simWorld, scene: { ...simWorld.scene, bodies: simWorld.scene.bodies.map(b => withGrade(b, id => materialById(id, rows ?? []))) } };
                }
            }
            scene0 = sceneOf(simWorld);
        }
        catch (e) {
            container.append(fileBar(file, ctx), h('div', { class: 'ev-flow' }, notice(l10n('workbench.ui.this-is-not-a-valid-simulation', 'This is not a valid simulation: {message}', { message: e.message }), 'error'), h('pre', { class: 'source-code' }, new TextDecoder().decode(file.bytes).slice(0, 4000))));
            return () => { };
        }
        // A system's tables are files its world names by ref (BEA's use and make files, a series of stocks, a flow file):
        // read here, the engine reads no files. A table this pane cannot read leaves its own system out, and the World tab
        // says which; the other systems keep theirs.
        let unreadTables = null;
        try {
            const got = await readTables(scene0, async ref => ctx.services?.readAddress?.(resolveRef(simWorld.address, ref)) ?? null, { partial: true });
            scene0 = got.scene;
            unreadTables = got.unread.length ? got.unread.map(u => u.error).join('; ') : null;
        }
        catch (e) {
            unreadTables = e.message;
            scene0 = { ...scene0, systems: (scene0.systems ?? []).filter(y => !(y.table && !y.table.read)) };
        }
        // A plant station's PLC program named by its .st file is read beside the scene as its tables are (sim-ops.js).
        try {
            scene0 = await readPlcPrograms(scene0, async ref => ctx.services?.readAddress?.(resolveRef(simWorld.address, ref)) ?? null);
        }
        catch (e) {
            unreadTables = [unreadTables, e.message].filter(Boolean).join('; ');
        }
        // Its robots of bodies (a person: a definition whose base floats) are their bodies and constraints before anything
        // reads the scene (sim-bodies.js placeBodyRobots); the engine is given the scene as placed here.
        let people = [];
        if ((scene0.robots ?? []).length)
            try {
                ({ scene: scene0, people } = placeBodyRobots(scene0, await sceneDevices(scene0, { from: at, read: (addr, inputs) => ctx.services?.readDevice?.(addr, inputs) ?? null })));
            }
            catch { /* a definition that does not read: the engine says why when it starts */ }
        const principal = () => ctx.services?.me?.() ?? 'person:local';
        const params = scene0.parameters ?? {}, values = Object.fromEntries(Object.entries(params).map(([k, p]) => [k, p.value]));
        // A dashboard pane can program the run (`params`: { <parameter>: value } in the pane's state, docs/formats.md). The
        // editor checks each value against the parameter's declared bounds; a refused value keeps the file's value, and the editor says so.
        const asked = ctx.state?.params && typeof ctx.state.params === 'object' ? ctx.state.params : {}, refusedParams = [];
        for (const [k, v] of Object.entries(asked)) {
            try {
                resolveSim(scene0, { ...values, [k]: v });
                values[k] = v;
            }
            catch (e) {
                refusedParams.push(e.message);
            }
        }
        // The shading the world's view suggests (`view.quality`), else fast: a simulation redraws every frame.
        const S = { mode: MODES.includes(carry?.mode ?? ctx.state?.mode) ? carry?.mode ?? ctx.state.mode : 'orbit', latest: null, log: [], drawn: 0, hist: [], disposed: false, quality: simWorld.view?.quality === 'realistic' ? 'realistic' : 'fast', spikes: new Map(), views: new Map(), live: new Map(), scores: [], pressure: false, pressureMax: 0 };
        const canvas = h('canvas', { class: 'scene', 'aria-label': l10n('workbench.ui.name-3d-view', '{name} 3d view', { name: scene0.name }) }), wrap = h('div', { class: 'ev-scene ev-sim-scene' }, canvas);
        /** A readout chip: a glyph and a value, in the strip over the Run tab. */
        const chip = (glyph, attrs = {}) => h('span', { class: 'ev-sim-chip', ...attrs }, icon(glyph, 12), h('span', { class: 'ev-sim-chip-v' }));
        const chipText = (c, text) => { c.lastChild.textContent = text; };
        // The readout: time, step, rate and speed as chips (a replay: its run and frame). `textContent` reads as one line.
        const chips = { t: chip('history', { 'data-readout': 't' }), step: chip('step', { 'data-readout': 'step' }), hz: chip('zap', { 'data-readout': 'hz' }), speed: chip('fast-forward', { 'data-readout': 'speed' }), replay: chip('film', { 'data-readout': 'replay' }), place: chip('cloud', { 'data-readout': 'place' }) };
        const status = h('div', { class: 'ev-sim-readout', 'aria-live': 'off', 'data-sim-readout': '', title: l10n('workbench.ui.starting-the-engine', 'Starting the engine') }, chips.t, chips.step, chips.hz, chips.speed, chips.replay, chips.place), runInfo = h('div', { class: 'ev-sim-runinfo ed-ro' });
        chipText(chips.t, l10n('workbench.ui.starting-the-engine', 'Starting the engine'));
        for (const c of [chips.step, chips.hz, chips.speed, chips.replay, chips.place])
            c.hidden = true;
        const worldTab = h('div', { class: 'ev-sim-panel', 'data-sim-panel': 'world' }), runTab = h('div', { class: 'ev-sim-panel', 'data-sim-panel': 'run' }), logEl = h('ol', { class: 'ev-sim-log', 'aria-label': l10n('workbench.ui.commands-given-to-this-simulation', 'Commands given to this simulation') }), logCount = h('span', { class: 'ev-sim-count' }, '0');
        /** A section of the Run tab: a glyph, its name, a count or note at the end, then its rows. */
        const section = (glyph, label, tail, ...rows) => h('section', { class: 'ev-sim-sec' }, h('div', { class: 'ev-sim-sec-h' }, icon(glyph, 12), h('span', {}, label), tail), ...rows);
        // `data-running` is the pane's own report of the engine, never left unset: a check reads it beside `data-sim`.
        const root = h('div', { class: 'ev-sim', 'data-sim': 'starting', 'data-running': 'false', 'data-mode': S.mode }), main = h('div', { class: 'ev-sim-main' });
        const hasBodies = (scene0.bodies ?? []).length > 0 || (scene0.robots ?? []).length > 0 || (scene0.aircraft ?? []).length > 0;
        // A scene of nothing yet (a blank design) is the empty 3D view, where its first body is added.
        // A plant (an `operations` system) is inspected over the scene: its stations' states, stock, orders and events.
        const hasOps = (scene0.systems ?? []).some(y => y.kind === 'operations');
        const showScene = hasBodies || hasOps || !['grids', 'particles', 'optics', 'systems', 'entities'].some(k => (scene0[k] ?? []).length);
        // The legend of the cloth's pressure colours: the map from no pressure to the scale, in Pa.
        const legendTop = h('span', { 'data-pressure-max': '' }, ''), legend = h('div', { class: 'ev-sim-legend', 'data-pressure-legend': '', hidden: true, role: 'img', 'aria-label': l10n('workbench.ui.cloth-contact-pressure-colours', 'Cloth contact pressure, from none (dark purple) to the scale (yellow)') }, h('span', {}, l10n('workbench.ui.cloth-contact-pressure-pa', 'Contact pressure (Pa)')), h('div', { class: 'ev-sim-legend-bar', style: `background: linear-gradient(to right, ${PRESSURE_STOPS.map(c => `rgb(${c.map(x => Math.round(x * 255)).join(' ')})`).join(', ')})` }), h('div', { class: 'ev-sim-legend-ends' }, h('span', {}, '0'), legendTop));
        wrap.append(legend);
        function paintPressureLegend() {
            legendTop.textContent = String(S.pressureMax);
            root.dataset.pressureMax = String(S.pressureMax);
        }
        let sceneView = null;
        if (showScene) {
            sceneView = new SceneView(canvas, { state: undefined, quality: S.quality, walls: false, backdrop: simWorld.view?.backdrop === 'grid' ? 'grid' : 'room', onState: () => { } });
            // A body's photographed maps are read by their refs from the design's folder (or their addresses), as the 3D
            // app's viewport reads them; an interior seen from above is cut where its view says (`view.cut_mm`).
            sceneView.setImageReader(async ref => {
                const bytes = await ctx.services?.readAddress?.(resolveRef(at, ref)).catch(() => null);
                return bytes ? createImageBitmap(new Blob([bytes])).catch(() => null) : null;
            });
            sceneView.setCut(simWorld.view?.cut_mm ?? null);
        }
        const bodies = new Map((scene0.bodies ?? []).map(b => [b.id, { spec: b, local: shapeMesh(b.shape), placed: null }]));
        // A compiled design's bodies are drawn as the 3D app draws them: each its own triangles, a piece a material, posed on
        // the GPU (scene.js posed meshes) with its colour and its images. A body the compiler adds of its own (the ground
        // under everything) is not drawn: the design's own floor is.
        if (featured) {
            const declared = new Set((doc.scene?.bodies ?? []).map(b => b.id));
            for (const piece of looks) {
                const e = bodies.get(piece.body);
                if (e)
                    (e.posedLook ??= []).push({ local: piece.local, color: piece.color, material: { name: 'default', roughness: piece.material.roughness, metallic: piece.material.metallic, opacity: piece.material.opacity, surface: piece.material.surface } });
            }
            for (const [id, e] of bodies)
                if (!e.posedLook && !declared.has(id))
                    e.unseen = true;
        }
        /** A posed piece's triangles as a reader of them wants them (a pick, the CPU painter): its indexed corners laid out. */
        const laidOut = new WeakMap(), corners = local => {
            let flat = laidOut.get(local);
            if (!flat) {
                const idx = local.indices, positions = new Float32Array(idx.length * 3), normals = new Float32Array(idx.length * 3);
                for (let k = 0; k < idx.length; k++)
                    for (let a = 0; a < 3; a++) {
                        positions[3 * k + a] = local.positions[3 * idx[k] + a];
                        normals[3 * k + a] = local.normals[3 * idx[k] + a];
                    }
                laidOut.set(local, flat = { positions, normals });
            }
            return flat;
        };
        const posedPiece = (id, piece, p, q) => {
            const out = { id, local: piece.local, model: poseMatrix(p, q), color: piece.color, material: piece.material };
            let placed = null;
            const get = () => placed ??= placeMesh(corners(piece.local), p, q);
            Object.defineProperties(out, { positions: { get: () => get().positions, enumerable: true }, normals: { get: () => get().normals, enumerable: true } });
            return out;
        };
        const colour = b => b.color ?? (fixedBody(b) ? [.42, .45, .43] : [.85, .62, .3]);
        // A fixed box whose top is the ground (z = 0) and wider than 2 m: on the grid backdrop the view's own floor stands
        // for it (drawn too, the two would fight over the same plane).
        const isFloor = b => fixedBody(b) && b.shape?.type === 'box' && Math.abs((b.at?.[2] ?? 0) + b.shape.hz) < 1e-3 && b.shape.hx > 1 && b.shape.hy > 1;
        const world = () => simWorld;
        // The run root: the world's folder when it can be written (runs/ beside the world); else the run stays in memory.
        const runRoot = worldAddress && ctx.writable && ctx.source?.write ? { sink: new ScopedSource(ctx.source, ctx.path.split('/').slice(0, -1).join('/')), ofRef: `../../${fileName}` } : null;
        // A principal's id is long (`person:<uuid>`): the row shows its kind and the id's ends; the whole is its tooltip.
        const shortBy = by => { const [kind, id = ''] = String(by ?? '').split(':'); return id.length > 12 ? `${kind}:${id.slice(0, 4)}…${id.slice(-4)}` : String(by ?? ''); };
        function say(entry) {
            S.log.push(entry);
            S.log = S.log.slice(-6);
            logEl.replaceChildren(...S.log.map(l => h('li', { class: l.error ? 'refused' : '', title: [l.by, l.error ? l10n('workbench.ui.refused-error', 'Refused: {error}', { error: l.error }) : null].filter(Boolean).join('\n') },
                h('span', { class: 'ev-sim-log-step' }, l.step !== undefined ? l.step.toLocaleString() : l.error ? '✕' : '·'),
                h('span', { class: 'ev-sim-log-verb' }, l.verb, l.body ? h('span', { class: 'ev-sim-log-body' }, ' ' + l.body) : null),
                h('span', { class: 'ev-sim-log-by' }, shortBy(l.by)))));
            logCount.textContent = String(S.log.length);
            root.dataset.commands = String(S.log.length);
        }
        // Its robots' definitions, read once by their refs from the world's address (sim-devices.js), for the engine and
        // for drawing them (the same machines: sim-robots.js robotModel).
        let devicesP = null;
        const devicesOf = () => devicesP ??= sceneDevices(scene0, { from: worldAddress ?? `picked://0/${fileName}`, read: (addr, inputs) => ctx.services?.readDevice?.(addr, inputs) ?? null });
        // How each robot is drawn: its definition's model, posed by the frame's joint angles (sim-mesh.js robotLook).
        let looksP = null;
        const robotRefs = new Set((scene0.robots ?? []).map(r => r.device)), robotsOf = devices => Object.fromEntries(Object.entries(devices).filter(([ref]) => robotRefs.has(ref)));
        const looksOf = devices => looksP ??= robotLooks(robotsOf(devices), Object.fromEntries(Object.entries(robotsOf(devices)).map(([ref, d]) => [ref, robotModel(d, ref)])), { readModel: ctx.services?.readModel, forward, robotLook });
        S.robots = [];
        S.robotCache = new Map();
        // Each aircraft is drawn as its definition's model, placed by the frame's pose, with its trail (sim-mesh.js
        // aircraftMeshes). A model that does not read leaves the trail alone: nothing stands in for the aircraft.
        S.aircraftLooks = new Map();
        S.aircraftCache = new Map();
        if ((scene0.aircraft ?? []).length)
            void (async () => {
                const devices = await devicesOf().catch(() => ({})), why = [];
                for (const a of scene0.aircraft) {
                    const meshes = devices[a.device] && await Promise.resolve(ctx.services?.readModel?.(devices[a.device])).catch(e => { why.push(`${a.id}: ${e.message}`); return null; });
                    S.aircraftLooks.set(a.id, meshes ? aircraftLook(meshes) : null);
                    if (!meshes && !why.some(w => w.startsWith(`${a.id}:`)))
                        why.push(devices[a.device]?.model ? l10n('workbench.ui.id-its-model-did-not-read-here', '{id}: its model did not read here (a 3D document in code needs the 3D service)', { id: a.id }) : l10n('workbench.ui.id-its-definition-declares-no-model', '{id}: its definition declares no model', { id: a.id }));
                }
                if (S.disposed)
                    return;
                root.dataset.aircraft = String([...S.aircraftLooks.values()].filter(Boolean).length);
                if (why.length)
                    root.dataset.aircraftUndrawn = why.join('; ');
                if (S.latest)
                    schedule();
            })();
        // A robot of bodies (bodies with `unit` and `nodes`) is drawn as its unit's model: each body carries its nodes,
        // read once from the unit's definition; until they read (or when they do not), each body is drawn as its shape.
        void (async () => {
            const uids = new Set((scene0.bodies ?? []).filter(b => b.unit && b.nodes).map(b => b.unit)), placed = new Map();
            for (const u of (simWorld.units ?? []).filter(x => uids.has(x.uid)))
                try {
                    const def = await ctx.services?.readDevice?.(u.deviceAddress), meshes = def && await ctx.services?.readModel?.(def);
                    if (meshes)
                        placed.set(u.uid, meshes.map(m => transform(m, u.position, u.rotation, u.tilt_deg)));
                }
                catch { /* no model: the shapes are drawn */ }
            if (S.disposed || !placed.size)
                return;
            for (const [id, pieces] of nodeLooks(scene0.bodies ?? [], uid => placed.get(uid) ?? null)) {
                const e = bodies.get(id);
                e.look = pieces.map(p => ({ ...p, placed: null }));
                e.local = mergedLook(pieces);
            }
            root.dataset.looks = String(placed.size);
            if (S.latest)
                schedule();
        })();
        // A person is drawn as its model, its skin following its bodies (sim-people.js); until the model reads (or when
        // it does not), its bodies are drawn as their hulls.
        S.people = [];
        if (people.length)
            void (async () => {
                const got = await readPeople(people, scene0.bodies ?? [], (def, o) => ctx.services?.readModel?.(def, o) ?? null);
                if (S.disposed)
                    return;
                for (const id of got.skinned)
                    if (bodies.has(id))
                        bodies.get(id).skinned = true;
                S.people = got.people;
                root.dataset.people = String(S.people.length);
                if (got.problems.length)
                    root.dataset.peopleUndrawn = got.problems.join('; ');
                if (S.latest)
                    schedule();
            })();
        // Each camera of this world drawn where it stands, aimed where it looks, with the field of view its frames
        // cover (domain/world/scene-cameras.js): a person writing the numbers in the world file sees the camera and what
        // it covers. A definition that does not read draws no mark, rather than a camera in the wrong place.
        S.cameraMarks = [];
        S.cameraUnits = simWorld.units ?? [];
        S.cameraDefs = new Map();
        S.cameraKey = 0;
        const cameraDef = addr => S.cameraDefs.get(addr) ?? null;
        const cameraWritable = !!(worldAddress && ctx.writable && ctx.source?.write);
        const cameraHint = h('div', { class: 'ev-sim-cap', 'data-camera-hint': '', hidden: true }, l10n('workbench.ui.camera-drag-hint-file', 'A camera: drag its frustum to move it, its cross to aim it · ctrl: up and down · alt: fine steps · shift: pan · each drag is written into {file}', { file: fileName }));
        /** The marks drawn for `units` (the world's, or a drag's preview of them). */
        const drawCameras = units => {
            S.cameraMarks = unitCameraMarks(units, cameraDef);
            S.cameraKey++;
            const n = unitCameras(units, cameraDef).length;
            root.dataset.cameras = String(n);
            cameraHint.hidden = !(cameraWritable && n);
            if (S.latest)
                schedule();
        };
        void (async () => {
            for (const u of S.cameraUnits)
                try {
                    const def = await ctx.services?.readDevice?.(u.deviceAddress);
                    if (def)
                        S.cameraDefs.set(u.deviceAddress, def);
                }
                catch { /* no definition, no mark */ }
            if (S.disposed)
                return;
            drawCameras(S.cameraUnits);
        })();
        // A camera's mark is a handle (camera-handles.js) when this world's file can be written here: a drag moves or
        // aims the camera and its release writes the unit's fields into the design's code.
        /** Writes `change(doc)` (the design as its code declares it) into its code; throws the refusal. */
        async function writeDoc(change) {
            // The change written into its code over what its last run declared, then run again so the next write has the
            // new text's map.
            const next = change(S.doc ?? doc), written = await designText(design.run, next);
            design.version = (await ctx.source.write(ctx.path, new TextEncoder().encode(written), { expect: design.version }))?.version ?? null;
            design.run = (await openDesign(fileName, written, at))?.run ?? design.run;
            S.doc = next;
            return next;
        }
        async function writeCamera(uid, patch) {
            try {
                await writeDoc(d => ({ ...d, units: (d.units ?? []).map(u => u.uid === uid ? { ...u, ...patch } : u) }));
                S.cameraUnits = patchedUnits(S.cameraUnits, uid, patch);
                root.dataset.cameraWritten = JSON.stringify({ uid, ...patch });
                drawCameras(S.cameraUnits);
            }
            catch (e) {
                ctx.toast(l10n('workbench.ui.camera-move-not-written', 'The camera {uid} was not moved in {file}: {reason}', { uid, file: fileName, reason: e.message }), true);
                drawCameras(S.cameraUnits);
            }
        }
        const session = pageSimSession({
            scene: scene0, values, devices: devicesOf, principal,
            files: () => policyFiles(scene0, at, addr => ctx.services?.readAddress?.(addr) ?? null),
            run: { of: world, ofRef: () => runRoot?.ofRef, title: `${scene0.name} (simulation)`, sink: () => (S.saveRuns ? runRoot?.sink : null) ?? null },
            onFrame: m => { if (!S.replay) {
                S.latest = m;
                act(m);
                schedule();
            } },
            onCommand: say,
            // Where the world runs: a chip while it runs on a server place (it moves there when this page falls behind).
            onPlace: m => {
                const note = placeNote(m);
                chips.place.hidden = !note;
                chips.place.title = note ?? '';
                chipText(chips.place, note ?? '');
                root.dataset.place = m.moving ? 'moving' : m.place;
            },
            onRun: rec => {
                root.dataset.run = rec?.run.id ?? '';
                S.agentsPanel?.refresh();
                S.refreshEdit?.();
                if (rec) {
                    runInfo.replaceChildren(icon(rec.run.recorded ? 'save' : 'info', 12), h('span', { class: 'ev-sim-runinfo-id' }, rec.run.id), h('span', { class: 'ev-sim-runinfo-note' }, rec.run.recorded ? l10n('workbench.ui.recorded-in-folder', 'Recorded in {folder}', { folder: runRoot.sink.name ?? runRoot.sink.id }) : runRoot ? l10n('workbench.ui.in-memory-until-saved-file', 'In memory: this session\'s run is written to runs/ beside {file} only when you save runs (the ⋯ menu)', { file: fileName }) : l10n('workbench.ui.in-memory-nothing-written-beside-file', 'In memory: nothing can be written beside {file} or in this folder', { file: fileName })));
                    runInfo.title = `run ${rec.run.id}`;
                    root.dataset.recorded = String(rec.run.recorded);
                }
            },
            onError: e => ctx.toast(l10n('workbench.ui.simulation-run-message', 'Simulation run: {message}', { message: e.message }), true),
            onFail: e => {
                root.dataset.sim = 'failed';
                status.textContent = l10n('workbench.ui.the-simulation-engine-did-not-start', 'The simulation engine did not start: {message}', { message: e.message });
                main.prepend(notice(l10n('workbench.ui.the-engine-did-not-start-message', 'The engine did not start ({message}). The simulation engine is bundled with the apps: run pnpm workbench:bundle.', { message: e.message }), 'error'));
            }
        });
        /** The layout of what is drawn: a replayed run's (its frames as recorded), else the running engine's. */
        const layoutNow = () => S.replay?.layout ?? session.layout ?? null;
        // ---- drawing
        const particleSpecs = new Map((scene0.particles ?? []).map(p => [p.id, p])), personCloths = new Set(people.flatMap(p => (p.cloths ?? []).map(c => c.id)));
        function meshesOf(m) {
            const frame = m.frame, L = layoutNow(), out = [];
            for (const b of layoutBodies(L)) {
                const e = bodies.get(b.id), placed = placeOf(b, frame);
                if (sceneView?.grid && isFloor(e.spec))
                    continue;
                // A body being moved (`move`, no run open) is drawn where the drag has it, before the file is written.
                const p = S.moving?.id === b.id ? [...S.moving.at] : placed.p, q = placed.q;
                if (e.skinned || e.unseen)
                    continue;
                if (e.posedLook) {
                    for (const piece of e.posedLook)
                        out.push(posedPiece(b.id, piece, p, q));
                    continue;
                }
                if (e.look) {
                    for (const piece of e.look) {
                        piece.placed = placeMesh(piece.local, p, q, piece.placed ?? undefined);
                        out.push({ id: b.id, positions: piece.placed.positions, normals: piece.placed.normals, color: piece.color ?? colour(e.spec), material: piece.material ?? { name: 'plastic-light' } });
                    }
                    continue;
                }
                e.placed = placeMesh(e.local, p, q, e.placed ?? undefined);
                out.push({ id: b.id, positions: e.placed.positions, normals: e.placed.normals, color: colour(e.spec), material: { name: fixedBody(e.spec) ? 'default' : 'plastic-light' } });
            }
            // Each person, its skin posed by its bodies in this frame.
            if (S.people.length) {
                // Each person's skin by its bodies, a loose garment by its cloth's particles.
                const at = new Map(L.bodies.map(b => [b.id, b.at]));
                const fp = framePoser(L, frame);
                out.push(...peopleMeshes(S.people, id => at.get(id), frame, { clothAt: fp.clothAt, faceOf: fp.faceOf }));
            }
            // The scene also draws the particle sets that are among the bodies (grains, water, cloth, a soft body).
            for (const [id, spec] of particleSpecs) {
                // A person's loose garment is drawn as the garment (above), not as its cloth.
                if (!inScene(spec) || personCloths.has(id))
                    continue;
                const src = particleSource(m, id);
                if (!src)
                    continue;
                const colourOf = spec.color ?? { fluid: [0.3, 0.55, 0.95], granular: [0.86, 0.72, 0.45], cloth: [0.35, 0.6, 0.85], rod: [0.9, 0.6, 0.25], soft: [0.5, 0.85, 0.45] }[spec.kind];
                // The pressure colours (Pa on the viewer's one scale, which only grows in a run): an attribute of the same mesh.
                let heat = null;
                if (spec.kind === 'cloth' && S.pressure) {
                    S.pressureMax = Math.max(S.pressureMax, pressureScale(clothPeakPressure(src.data, src.at, src.count)));
                    heat = { max: S.pressureMax };
                }
                const mesh = spec.kind === 'rod' ? rodMesh(src.data, src.at, spec.rod.strands.map(x => x.length), rodDrawRadius(spec.rod), src.count > 4000 ? 3 : 6) : spec.kind === 'cloth' ? (spec.cloth.mesh ? clothMesh(src.data, src.at, 0, 0, spec.cloth.mesh.indices, heat) : clothMesh(src.data, src.at, spec.cloth.n[0], spec.cloth.n[1], null, heat)) : particlesMesh(src.data, src.at, src.count, spec.radius, S.views.get(`mesh:${id}`));
                if (mesh.buffer)
                    S.views.set(`mesh:${id}`, mesh.buffer);
                out.push({ id: spec.kind === 'cloth' || spec.kind === 'rod' ? deformableMeshId(spec.kind, id) : undefined, positions: mesh.positions, normals: mesh.normals, ...(mesh.colors ? { colors: mesh.colors } : {}), color: colourOf, material: { name: 'default' } });
                if (heat)
                    paintPressureLegend();
            }
            if (S.ops)
                out.push(...S.ops.meshes(m));
            for (const rm of robotMeshes(S.robots, L, frame, S.robotCache, { forward, quatOf, color: [.78, .8, .84], material: { name: 'plastic-light' } }))
                out.push(rm);
            // A run's trail is its own recorded frames; the live session's, the frames drawn.
            const flying = aircraftMeshes(S.aircraftLooks, L, frame, S.aircraftCache, { recorded: S.replay?.frames ?? null });
            // What a check reads of the aircraft drawn: their pieces and their trails' segments at this frame.
            root.dataset.aircraftDrawn = String(flying.filter(x => x.id.startsWith('aircraft:')).length);
            root.dataset.drawnT = String(frame[0]);
            root.dataset.trail = String(flying.filter(x => x.lines).reduce((s, x) => s + x.positions.length / 6, 0));
            out.push(...flying);
            return out;
        }
        /** What the skins read at the drawn frame: the engine's now, or the replayed run's at that frame's time. Map `<robot>.<channel>` -> kPa. */
        function skinReadings(m) {
            const out = new Map();
            if (S.replay)
                for (const [k, frames] of S.replay.skins ?? [])
                    out.set(k, readingAt(frames, m.t));
            else
                for (const x of m.taxels ?? [])
                    out.set(`${x.robot}.${x.channel}`, x.kpa);
            return out;
        }
        /** A robot's numbers in a frame: its joints (angle, speed, target, in the scene's order), its tool point (metres) and what it holds. */
        function robotNow(r, frame) {
            const lr = layoutNow()?.robots?.find(x => x.id === r.id);
            if (!lr)
                return null;
            const n = r.names.length, base = lr.at;
            return { joints: r.names.map((name, k) => ({ name, q: frame[base + 3 * k], qd: frame[base + 3 * k + 1], target: frame[base + 3 * k + 2] })), tool: [frame[base + 3 * n], frame[base + 3 * n + 1], frame[base + 3 * n + 2]], held: frame[base + 3 * n + 7] };
        }
        /** The location of a particle set's numbers in this frame message: the worker's whole set when the frame holds less of it, else the frame. */
        function particleSource(m, id) {
            const x = m.particles?.find(p => p.id === id);
            if (x)
                return { data: x.data, at: 0, count: x.count };
            const L = layoutNow()?.particles.find(p => p.id === id);
            if (!L)
                return null;
            // A cloth sheet recorded as a lattice is drawn whole: the particles between recorded ones are blended from them.
            const n = L.lattice && particleSpecs.get(id)?.cloth?.n;
            if (n) {
                const sheet = latticeSheet(m.frame, L.at + 1, L.lattice, n, S.views.get(`sheet:${id}`));
                S.views.set(`sheet:${id}`, sheet);
                return { data: sheet, at: 0, count: n[0] * n[1] };
            }
            return { data: m.frame, at: L.at + 1, count: m.frame[L.at] };
        }
        let fitted = false, tetherKey = '';
        /** A robot's panel follows its frame: each joint's angle, the tool point, what it holds. */
        function paintRobot(r, now) {
            const p = r.panel;
            if (!p)
                return;
            now.joints.forEach((j, k) => { const row = p.joints[k]; row.out.textContent = j.q.toFixed(3); if (!row.editing)
                row.input.value = String(j.target); });
            p.toolKey = now.tool.map(v => v.toFixed(4)).join(',');
            const held = Number.isFinite(now.held) && now.held >= 0;
            chipText(p.tool, now.tool.map(v => v.toFixed(3)).join(', ') + ' m');
            p.tool.title = l10n('workbench.ui.tool-at-x-y-z-m', 'Tool at {x}, {y}, {z} m', { x: now.tool[0].toFixed(3), y: now.tool[1].toFixed(3), z: now.tool[2].toFixed(3) });
            chipText(p.held, held ? l10n('workbench.ui.holds-body', 'Holds {body}', { body: layoutNow().bodies[now.held]?.id ?? String(now.held) }) : l10n('workbench.ui.holds-nothing', 'Holds nothing'));
            p.held.classList.toggle('on', held);
            p.el.dataset.tool = p.toolKey;
        }
        function paint() {
            S.drawn = 0;
            const m = S.latest;
            if (!m || S.disposed || !layoutNow())
                return;
            if (sceneView) {
                const meshes = meshesOf(m);
                // An empty scene has nothing to fit: the view stays where it was set until a body is drawn.
                if (!fitted && meshes.length) {
                    // Fit on what moves (the movable bodies and the robots), not the ground they stand on; a world whose view
                    // asks for a fit (`camera.fit`) is fitted whole but its floor, as its world view fits it.
                    const whole = simWorld.view?.camera?.fit === true;
                    const dyn = meshes.filter(x => x.id && (whole ? !(bodies.has(x.id) && isFloor(bodies.get(x.id).spec)) : String(x.id).startsWith('robot:') || String(x.id).startsWith('aircraft:') || (bodies.has(x.id) && !fixedBody(bodies.get(x.id).spec))));
                    // The world's own view direction (its `view.camera`), when it gives one; the fit is still on what moves.
                    const cam = simWorld.view?.camera;
                    if (Number.isFinite(cam?.yaw) && Number.isFinite(cam?.pitch))
                        Object.assign(sceneView.state, { yaw: cam.yaw, pitch: cam.pitch });
                    sceneView.setMeshes(dyn.length ? dyn : meshes, { fit: true });
                    fitted = true;
                    sceneView.state.distance *= whole ? 1.05 : 1.6;
                    // A view that says where the camera stands (`distance`, `target`, millimetres) is taken as it says.
                    if (Number.isFinite(cam?.distance) && Array.isArray(cam?.target)) {
                        Object.assign(sceneView.state, { distance: cam.distance, target: [...cam.target] });
                        sceneView.draw();
                    }
                    // After a scene edit the view stays where the person had it (the file opened again, carry.view).
                    if (carry?.view && !S.viewKept) {
                        S.viewKept = true;
                        Object.assign(sceneView.state, { ...carry.view, target: [...carry.view.target] });
                        sceneView.draw();
                    }
                }
                sceneView.setMeshes(meshes, { selected: session.grabbed ?? S.selected ?? S.ops?.selectedMesh() ?? undefined });
                // The ghost: where each policy plans its robot or body to be a moment from now (sim-policies.js predict).
                const ghost = !S.replay && S.policyOn && S.predict ? ghostMeshes(S.predict, S.robots, id => bodies.get(id)?.local ?? null, S.ghostCache, { forward, quatOf }) : [];
                if (ghost.length || sceneView.ghost.length)
                    sceneView.setGhost(ghost);
                root.dataset.ghost = String(ghost.length);
                // The overlay: the grab's tether, each robot's tool point, and where an ik command last sent it.
                const g = m.grab, marks = [];
                if (g)
                    marks.push({ id: undefined, ...tether(g.point.map(v => v * 1000), g.target.map(v => v * 1000), Math.max(4, sceneView.state.distance * 0.004)), color: [1, .45, .18], material: { name: 'default' } });
                for (const r of S.robots) {
                    const now = robotNow(r, m.frame);
                    if (!now)
                        continue;
                    marks.push(...toolMarker(now.tool.map(v => v * 1000), `tool:${r.id}`, { size: 18 }));
                    if (r.aim)
                        marks.push(...toolMarker(r.aim.map(v => v * 1000), `aim:${r.id}`, { size: 12, color: [.3, .75, 1] }));
                    paintRobot(r, now);
                }
                // The tactile skins, as a heat map on their faces: the pressures now, or at the replay's frame.
                if (S.robots.some(r => r.skins.length))
                    marks.push(...skinMarks(S.robots, layoutNow(), m.frame, skinReadings(m), { forward }));
                // Each camera of the world: where it stands, what its field of view covers, the point it is aimed at.
                marks.push(...S.cameraMarks);
                // Touch: the pressed pin in the colour of its connector state, and the socket it is aligned with.
                for (const t of S.touchMarks ?? [])
                    marks.push(...toolMarker(t.at, `touch:${t.id}`, { size: 10, color: TOUCH_COLORS[t.state] ?? TOUCH_COLORS.free }));
                const key = JSON.stringify(marks.map(x => x.id ?? 'tether').concat(marks.filter(x => String(x.id).startsWith('taxel:')).map(x => x.color.map(c => Math.round(c * 50)))).concat(g ? [g.target] : []).concat(S.robots.map(r => r.panel?.toolKey ?? '')).concat([S.cameraKey]).concat((S.touchMarks ?? []).map(t => `${t.id}:${t.state}:${t.at.map(v => Math.round(v * 2)).join(',')}`)));
                if (key !== tetherKey) {
                    sceneView.setOverlay(marks);
                    tetherKey = key;
                }
            }
            const L = layoutNow();
            for (const gr of S.grids) {
                // The engine's whole field when the frame holds less of it (`record: { every: n }` or false); else the frame's.
                const full = m.extras?.find(x => x.id === gr.id), G = L.grids.find(x => x.id === gr.id);
                const u = full?.u ?? (G ? m.frame.subarray(G.at, G.at + G.cells) : null), [nx, ny] = full ? [gr.nx, gr.ny] : G?.size ?? [gr.nx, gr.ny];
                if (!u)
                    continue;
                const [lo, hi] = drawHeat(gr.canvas, u, nx, ny, { signed: gr.kind === 'em', mask: full || G?.every === 1 ? gr.mask : null });
                gr.label.textContent = `${gr.id} · ${gr.field} · min ${lo.toPrecision(3)} · max ${hi.toPrecision(3)}`;
            }
            for (const p of S.parts) {
                const src = particleSource(m, p.id);
                if (src)
                    drawParticles(p.canvas, src.data, src.at, src.count, p.spec, p.view);
            }
            for (const o of S.benches) {
                const v = m.optics?.find(x => x.id === o.id), O = L.optics.find(x => x.id === o.id);
                if (v)
                    drawOptics(o.canvas, v, O ? Object.fromEntries(O.detectors.map(d => [d.id, Array.from(m.frame.subarray(d.at, d.at + d.bins))])) : null);
            }
            for (const r of S.rasters) {
                const Y = L.systems.find(x => x.id === r.id);
                if (!Y?.neurons)
                    continue;
                const last = r.last ??= new Float64Array(Y.neurons.count).fill(-1), base = Y.neurons.at + Y.neurons.count;
                if (m.t < (r.t ?? 0)) {
                    r.hist = [];
                    last.fill(-1);
                }
                r.t = m.t;
                for (let n = 0; n < Y.neurons.count; n++) {
                    const ts = m.frame[base + n];
                    if (ts >= 0 && ts !== last[n]) {
                        r.hist.push({ t: ts, n });
                        last[n] = ts;
                    }
                }
                while (r.hist.length && r.hist[0].t < m.t - 1)
                    r.hist.shift();
                drawRaster(r.canvas, r.hist, Y.neurons.count, m.t, 1);
            }
            if (S.sys.length) {
                const cols = S.sys.reduce((n, y) => n + y.state.length, 0), stride = 1 + cols, tr = m.trail;
                if (S.hist.length && m.t < S.hist.at(-1).t)
                    S.hist = [];
                for (let i = 0; i + stride <= tr.length; i += stride) {
                    let at = i + 1;
                    S.hist.push({ t: tr[i], y: S.sys.map(s => { const row = Array.from(tr.subarray(at, at + s.state.length)); at += s.state.length; return row; }) });
                }
                while (S.hist.length && m.t - S.hist[0].t > S.window)
                    S.hist.shift();
                S.sys.forEach((s, si) => drawSeries(s.canvas, s.show.map(i => ({ t: S.hist.map(x => x.t), v: S.hist.map(x => x.y[si][i]) })), S.hist[0]?.t ?? 0, Math.max(m.t, (S.hist[0]?.t ?? 0) + 1e-6)));
            }
            if (S.globe || S.preds.length)
                paintEntities(m);
            S.ops?.paint(m);
            chipText(chips.t, `${m.t.toFixed(3)} s`);
            chips.step.hidden = chips.hz.hidden = chips.speed.hidden = !!S.replay;
            chips.replay.hidden = !S.replay;
            if (S.replay) {
                chipText(chips.replay, l10n('workbench.ui.run-frame-of', '{run} · {frame} / {frames}', { run: S.replay.id, frame: S.replay.i + 1, frames: S.replay.frames.length }));
                status.title = l10n('workbench.ui.replay-of-run-frame-of-t', 'Replay of run {run} · frame {frame} of {frames} · t {t} s', { run: S.replay.id, frame: S.replay.i + 1, frames: S.replay.frames.length, t: m.t.toFixed(3) });
            }
            else {
                const sps = session.sps, speedNow = sps ? l10n('workbench.ui.tolocalestring-steps-s-tofixed-x-real', '{toLocaleString} steps/s ({toFixed}x real time)', { toLocaleString: Math.round(sps).toLocaleString(), toFixed: (sps / session.hz).toFixed(1) }) : '';
                chipText(chips.step, m.step.toLocaleString());
                chipText(chips.hz, `${session.hz} Hz`);
                chips.speed.hidden = !sps;
                if (sps)
                    chipText(chips.speed, `${(sps / session.hz).toFixed(1)}×`);
                chips.speed.title = speedNow;
                status.title = `t ${m.t.toFixed(3)} s · step ${m.step.toLocaleString()} · ${session.hz} Hz${speedNow ? ' · ' + speedNow : ''}`;
            }
            root.dataset.t = m.t.toFixed(4);
            root.dataset.step = String(m.step);
            root.dataset.sps = String(Math.round((S.replay ? 0 : session.sps) || 0));
            root.dataset.grabbed = session.grabbed ?? '';
            const phases = Object.entries(S.phases ?? {});
            root.dataset.policy = phases.map(([id, ph]) => `${id}: ${ph}`).join('; ');
            policyEl.textContent = phases.length && S.policyOn && !S.replay ? phases.map(([id, ph]) => l10n('workbench.ui.policy-id-phase', 'Policy {id}: {phase}', { id, phase: ph })).join(' · ') : '';
        }
        /** The globe and the forecasts table, from the newest frame (its `ent.`, `sys.`, `pred.` and `err.` columns). */
        function paintEntities(m) {
            const idx = S.fieldIndex ??= new Map(layoutNow().fields.map((f, i) => [f, i])), val = name => { const i = idx.get(name); return i === undefined ? NaN : m.frame[i]; };
            if (S.globe) {
                const q = S.globe.select.value ?? '', [src, a, b] = q.split(':');
                const valueOf = id => (src === 'ent' ? val(`ent.${id}.${a}`) : val(`sys.${a}.${id}.${b}`));
                const lg = econ.find(y => y.kind === 'ledger' && y.relations === S.globe.arcs.value);
                const seesEdges = S.globe.arcs.value === '@sees' ? (S.globe.sees ??= simGraph(scene0).edges.filter(x => x.kind === 'sees')) : [];
                const edges = [...seesEdges, ...(scene0.relations ?? []).filter(r => r.kind === S.globe.arcs.value)].map(r => {
                    const f = ents.find(e => e.id === r.from), t = ents.find(e => e.id === r.to);
                    if (!f?.at || !t?.at)
                        return null;
                    // What an entity sees has no amount, so it is drawn dashed.
                    const withheld = lg ? val(`sys.${lg.id}.${r.from}.withheld`) : NaN, rate = r.kind === 'sees' ? NaN : typeof r.rate === 'number' ? r.rate : NaN;
                    return { from: f.at, to: t.at, value: Number.isFinite(withheld) ? rate * (1 - withheld) : rate };
                }).filter(Boolean);
                const nodes = placed.map(e => ({ id: e.id, label: e.label ?? e.id, lat: e.at[0], lon: e.at[1], value: valueOf(e.id), boundary: !!e.boundary }));
                const { lo, hi } = S.globe.api.draw({ nodes, edges, selected: S.globe.picked });
                const label = S.globe.select.selectedOptions[0]?.textContent ?? q, y = src === 'sys' ? econ.find(x => x.id === a) : null;
                S.globe.cap.textContent = [label, Number.isFinite(lo) ? l10n('workbench.ui.min-lo-max-hi', 'Min {lo} · max {hi}', { lo: +lo.toPrecision(3), hi: +hi.toPrecision(3) }) : null, y?.unit, y ? { ledger: l10n('workbench.ui.a-conserved-ledger-not-a-forecast', 'A conserved ledger, not a forecast'), leontief: l10n('workbench.ui.a-requirements-calculation-not-a-forecast', 'A requirements calculation, not a forecast'), game: l10n('workbench.ui.an-equilibrium-of-declared-payoffs-not', 'An equilibrium of declared payoffs, not a prediction of behaviour') }[y.kind] : null].filter(Boolean).join(' · ');
                const e = ents.find(x => x.id === S.globe.picked);
                S.globe.details.replaceChildren(...(e ? [
                    h('strong', {}, `${e.label ?? e.id} (${e.type})`),
                    h('div', { class: 'muted' }, l10n('workbench.ui.sees-names', 'Sees: {names}', { names: (e.sees ?? []).join(', ') || l10n('workbench.ui.only-itself', 'Only itself') })),
                    h('ul', {}, [...Object.keys(e.state ?? {}).map(k => h('li', {}, `${k} ${+val(`ent.${e.id}.${k}`).toPrecision(4)}`)), ...econ.flatMap(y => ECONOMIC_QUANTITIES[y.kind].filter(q2 => idx.has(`sys.${y.id}.${e.id}.${q2}`)).map(q2 => h('li', {}, `${y.id} · ${q2} ${+val(`sys.${y.id}.${e.id}.${q2}`).toPrecision(4)}`)))])
                ] : [h('span', { class: 'muted' }, l10n('workbench.ui.click-an-entity-for-its-own-view', 'Click an entity for its own view: what it sees, its state and its forecasts'))]));
            }
            if (S.preds.length && m.step !== S.predStep) {
                S.predStep = m.step;
                const n = x => (Number.isFinite(x) ? String(+x.toPrecision(4)) : '–');
                predBody.replaceChildren(...S.preds.map(p => {
                    const pred = val(`pred.${p.entity}.${p.target}`), err = val(`err.${p.entity}.${p.target}`);
                    return h('tr', { 'data-entity': p.entity }, h('td', {}, entityLabel(p.entity)), h('td', {}, p.target), h('td', {}, n(pred)), h('td', {}, n(pred + err)), h('td', {}, n(err)));
                }));
                // A live session adds each step once; a replayed run's scores are computed from all its frames at once.
                if (!S.replay) {
                    for (const p of S.preds) {
                        const err = val(`err.${p.entity}.${p.target}`);
                        if (!Number.isFinite(err))
                            continue;
                        const k = `err.${p.entity}.${p.target}`, s = S.live.get(k) ?? { entity: p.entity, target: p.target, n: 0, abs: 0, sq: 0, sum: 0 };
                        s.n++;
                        s.abs += Math.abs(err);
                        s.sq += err * err;
                        s.sum += err;
                        S.live.set(k, s);
                    }
                    S.scores = [...S.live.values()].map(s => ({ entity: s.entity, target: s.target, n: s.n, mae: s.abs / s.n, rmse: Math.sqrt(s.sq / s.n), bias: s.sum / s.n }));
                    paintScores();
                }
            }
        }
        const schedule = () => { if (!S.drawn)
            S.drawn = requestAnimationFrame(paint); };
        // ---- policies: each acts in the session's host beside the engine, at its own rate of scene time, and its commands
        // are recorded in the run with the policy as principal; each frame says their phases and their ghost. Turned off
        // (a command, recorded), the person has the scene to themselves.
        S.policyOn = true;
        S.ghostCache = new Map();
        function act(m) {
            if (!S.policy || !session.running)
                return;
            const out = S.policy.frame(m);
            S.predict = out.predict;
            S.phases = out.phases;
            // Running on its own (an embed, a dashboard): a scene whose policies are all down, lost or done starts again.
            if (ctx.state?.autorun === true) {
                const all = Object.values(out.phases), over = all.length && all.every(ph => ph === 'fallen' || ph === 'lost' || ph === 'done');
                S.downSince = over ? S.downSince ?? m.t : null;
                if (over && m.t - S.downSince > (all.includes('done') ? 6 : 1.5) && !S.restarting) {
                    S.restarting = true;
                    void start().then(() => play()).finally(() => { S.restarting = false; });
                }
            }
        }
        // ---- force dragging
        const deformable = deformableDrag(particleSpecs, id => S.latest ? particleSource(S.latest, id) : null);
        const dragHandler = simDragHandler(session, {
            bodyOf: id => S.mode === 'orbit' ? null : deformable.body(id) ?? (id?.startsWith('robot:') ? (S.latest && layoutNow() ? robotLinkAt(S.robots, layoutNow(), S.latest.frame, id, { forward }) : null) : bodies.get(id)?.spec ?? null),
            particleAt: deformable.particleAt,
            // A paused simulation does not move what is held, so the first grab runs it, and says so.
            start: () => { play(); ctx.toast(l10n('workbench.ui.simulation-started-by-the-grab', 'Simulation started: it was paused, and a grab needs it running')); },
            notReady: () => ctx.toast(l10n('workbench.ui.the-simulation-is-still-starting', 'The simulation is still starting: press again in a moment')),
            nothing: () => ctx.toast(l10n('workbench.ui.nothing-to-grab-here-press-a', 'Nothing to grab here: press a body or a link of the arm')),
            refuse: ({ id, type }) => ctx.toast(l10n('workbench.ui.id-is-value-it-cannot-be', '{id} is {value}: it cannot be dragged', { id, value: type ?? 'not a body' }))
        });
        // ---- Touch: the same force drag, through the one picker of every surface (world/sim-touch.js), with the rod ends the
        // engine names (`connectors`) as pins, a kinematic body moved by `move`, and aligned ends seated on release.
        const nodeAt = (id, node) => { const src = S.latest && particleSource(S.latest, id); return src && node < src.count ? [src.data[src.at + 5 * node], src.data[src.at + 5 * node + 1], src.data[src.at + 5 * node + 2]] : null; };
        const touchHandler = simTouchHandler(session, {
            bodyOf: id => deformable.body(id) ?? bodies.get(id)?.spec ?? null,
            particleAt: deformable.particleAt,
            positionOf: nodeAt,
            scene: { particles: [...particleSpecs.values()], bodies: [...bodies.values()].map(b => b.spec) },
            socketAt: (set, id) => {
                const k = particleSpecs.get(set)?.rod?.sockets?.find(x => x.id === id), f = S.latest?.frame, B = k?.body !== undefined && f && layoutNow() ? bodyPose(layoutNow(), f, k.body) : null;
                if (!k)
                    return null;
                if (!B)
                    return k.at.map(v => v * 1000);
                const { p: c, q } = B, [x, y, z] = k.at, tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x);
                return [x + q[3] * tx + q[1] * tz - q[2] * ty + c[0], y + q[3] * ty + q[2] * tx - q[0] * tz + c[1], z + q[3] * tz + q[0] * ty - q[1] * tx + c[2]].map(v => v * 1000);
            },
            marks: list => { S.touchMarks = list; schedule(); },
            start: () => { play(); ctx.toast(l10n('workbench.ui.simulation-started-by-the-grab', 'Simulation started: it was paused, and a grab needs it running')); },
            notReady: () => ctx.toast(l10n('workbench.ui.the-simulation-is-still-starting', 'The simulation is still starting: press again in a moment')),
            nothing: () => {},
            refuse: ({ id, type }) => ctx.toast(l10n('workbench.ui.id-is-value-it-cannot-be', '{id} is {value}: it cannot be dragged', { id, value: type ?? 'not a body' }))
        });
        // ---- editing the scene (docs/formats.md § simulations, editing the scene). With no run open, each edit is written into
        // the design's code, and the file opens again in this pane: the engine starts from what the file
        // says. With a run open, a drag in `move` is the run's force drag (a command recorded in it), never an edit.
        const sceneWritable = !!(showScene && worldAddress && ctx.writable && ctx.source?.write);
        S.selected = carry?.selected && bodies.has(carry.selected) ? carry.selected : null;
        S.moving = null;
        S.forced = false;
        root.dataset.selected = S.selected ?? '';
        if (carry?.written)
            root.dataset.sceneWritten = carry.written;
        const editNote = h('div', { class: 'ev-sim-cap', 'data-scene-note': '', 'aria-live': 'polite' }), runNote = h('div', { class: 'ev-sim-cap' });
        const pick = h('select', { 'aria-label': l10n('workbench.ui.a-body-of-the-scene', 'A body of the scene'), 'data-scene-pick': '', onChange: () => select(pick.value || null) });
        const field = (key, label, step) => h('input', { type: 'number', step, 'aria-label': label, 'data-body-field': key, style: { width: '6em' }, onChange: () => void typed(key) });
        const fields = { x: field('x', l10n('workbench.ui.body-x-m', 'x (m)'), '0.01'), y: field('y', l10n('workbench.ui.body-y-m', 'y (m)'), '0.01'), z: field('z', l10n('workbench.ui.body-z-m', 'z (m)'), '0.01'), yaw: field('yaw', l10n('workbench.ui.body-turn-about-z-degrees', 'Turn about z (degrees)'), '1'), mass: field('mass', l10n('workbench.ui.body-mass-kg', 'Mass (kg)'), '0.1') };
        const removeBtn = toolButton('x', l10n('workbench.ui.remove-this-body', 'Remove this body'), () => { if (S.selected)
            void writeScene({ remove: S.selected }); }, { 'data-body-remove': '' });
        /** Where a new body goes: the point the view looks at (metres), never below 10 cm. */
        const aimPoint = () => { const t = sceneView?.state.target ?? [0, 0, 300]; return [t[0] / 1000, t[1] / 1000, Math.max(0.1, t[2] / 1000)]; };
        const addBtns = [toolButton('box', l10n('workbench.ui.add-a-box', 'Add a box'), () => void writeScene({ add: 'box', at: aimPoint() }), { 'data-body-add': 'box', title: l10n('workbench.ui.a-20-cm-box-of-1', 'A 20 cm box of 1 kg, where the view looks') }),
            toolButton('dot', l10n('workbench.ui.add-a-ball', 'Add a ball'), () => void writeScene({ add: 'sphere', at: aimPoint() }), { 'data-body-add': 'sphere', title: l10n('workbench.ui.a-20-cm-ball-of-1', 'A 20 cm ball of 1 kg, where the view looks') })];
        const fieldRow = (text, ...inputs) => h('label', { class: 'ev-sim-param' }, h('span', {}, text), ...inputs);
        const inspector = h('div', { class: 'ev-sim-body', 'data-body-panel': '', hidden: true }, fieldRow(l10n('workbench.ui.place-m', 'Place (m)'), fields.x, fields.y, fields.z), fieldRow(l10n('workbench.ui.turn', 'Turn'), fields.yaw), fieldRow(l10n('workbench.ui.mass', 'Mass'), fields.mass), h('div', { class: 'toolbar' }, removeBtn));
        const editEl = h('div', { class: 'ev-sim-edit', 'data-scene-edit': '' }, h('div', { class: 'ev-sim-cap' }, l10n('workbench.ui.the-scene-each-edit-is-written', 'The scene: each edit is written into {file}', { file: fileName })), h('div', { class: 'toolbar' }, pick, ...addBtns), inspector, runNote, editNote);
        /** The panel follows the selection and whether a run is open (then nothing in it edits). */
        function refreshEdit() {
            const open = !!session.run, spec = S.selected ? bodies.get(S.selected)?.spec : null;
            root.dataset.sceneEditable = String(sceneWritable && !open);
            if (!sceneWritable)
                return;
            pick.replaceChildren(h('option', { value: '' }, l10n('workbench.ui.no-body-picked', 'No body picked')), ...[...bodies.keys()].map(id => h('option', { value: id, selected: id === S.selected }, id)));
            for (const b of [...addBtns, removeBtn])
                b.disabled = open;
            inspector.hidden = !spec;
            if (spec) {
                const atBound = boundField(spec, 'at'), yaw = yawOf(spec.rot);
                ['x', 'y', 'z'].forEach((k, i) => { fields[k].value = String(spec.at[i]); fields[k].disabled = open || !!atBound; fields[k].title = atBound ?? ''; });
                fields.yaw.value = yaw === null ? '' : String(yaw);
                fields.yaw.disabled = open || yaw === null;
                fields.mass.value = spec.mass !== undefined ? String(spec.mass) : '';
                fields.mass.placeholder = spec.density !== undefined ? l10n('workbench.ui.density-value', 'Density {value}', { value: spec.density }) : '';
                fields.mass.disabled = open || !!boundField(spec, 'mass');
            }
            runNote.replaceChildren(...(open ? [notice(l10n('workbench.ui.a-run-is-open-a-drag', 'A run is open: a drag is a command to it, and the scene is not edited. Reset to edit the scene'), 'muted')] : []));
        }
        S.refreshEdit = refreshEdit;
        function select(id) {
            S.selected = id && bodies.has(id) ? id : null;
            root.dataset.selected = S.selected ?? '';
            refreshEdit();
            schedule();
        }
        async function typed(key) {
            const spec = S.selected ? bodies.get(S.selected)?.spec : null;
            if (!spec)
                return;
            const xyz = ['x', 'y', 'z'].includes(key), v = xyz ? ['x', 'y', 'z'].map(k => Number(fields[k].value)) : Number(fields[key].value);
            if (!(xyz ? v.every(Number.isFinite) : Number.isFinite(v)))
                return refreshEdit();
            await writeScene(xyz ? { body: spec.id, at: v } : { body: spec.id, [key]: v });
        }
        /** One edit (scene-edits.js editScene) written into the design's code; then the file opens again here. A refusal is said. */
        async function writeScene(op) {
            if (session.run)
                return void editNote.replaceChildren(notice(l10n('workbench.ui.a-run-is-open-a-drag', 'A run is open: a drag is a command to it, and the scene is not edited. Reset to edit the scene'), 'warn'));
            try {
                let id = null;
                await writeDoc(d => { const r = editScene(d, op); id = r.id; return r.doc; });
                const written = JSON.stringify({ ...op, id });
                root.dataset.sceneWritten = written;
                const st = sceneView?.state;
                await reopen({ mode: S.mode, selected: op.remove !== undefined ? null : id, view: st && fitted ? { yaw: st.yaw, pitch: st.pitch, distance: st.distance, target: [...st.target] } : null, written });
            }
            catch (e) {
                S.moving = null;
                root.dataset.sceneRefused = e.message;
                editNote.replaceChildren(notice(l10n('workbench.ui.not-written-into-file-reason', 'Not written into {file}: {reason}', { file: fileName, reason: e.message }), 'error'));
                refreshEdit();
                schedule();
            }
        }
        // `move`: a press on a body picks it and drags it in the plane that faces the viewer; the release writes its place.
        const moveHandler = {
            hover: hit => session.run ? dragHandler.hover(hit) : hit && bodies.has(hit.id) ? hit.id : null,
            miss: () => { if (session.run)
                dragHandler.miss(); },
            grab(hit) {
                if (session.run)
                    return (S.forced = dragHandler.grab(hit));
                const e = bodies.get(hit.id);
                if (!e) {
                    ctx.toast(l10n('workbench.ui.nothing-to-move-here-press-a', 'Nothing to move here: press a body'));
                    return false;
                }
                select(e.spec.id);
                const why = boundField(e.spec, 'at');
                if (why) {
                    editNote.replaceChildren(notice(why, 'warn'));
                    return false;
                }
                S.moving = { id: e.spec.id, from: hit.point, at0: e.spec.at, at: [...e.spec.at] };
                return true;
            },
            move(target) {
                if (S.forced)
                    return dragHandler.move(target);
                const m = S.moving;
                if (!m)
                    return;
                m.at = m.at0.map((v, k) => Math.round((v + (target[k] - m.from[k]) / 1000) * 1000) / 1000);
                root.dataset.moving = JSON.stringify(m.at);
                schedule();
            },
            release() {
                if (S.forced) {
                    S.forced = false;
                    return dragHandler.release();
                }
                const m = S.moving;
                if (!m)
                    return;
                if (m.at.some((v, k) => v !== m.at0[k]))
                    void writeScene({ body: m.id, at: m.at });
                else {
                    S.moving = null;
                    schedule();
                }
            }
        };
        function setMode(mode) {
            S.mode = mode;
            root.dataset.mode = mode;
            sceneView?.setDrag(mode === 'drag' ? dragHandler : mode === 'move' ? moveHandler : mode === 'touch' ? touchHandler : S.ops?.picker ?? null);
            sceneView?.setTouch(mode === 'touch');
            for (const [m, b] of modeButtons)
                b.setAttribute('aria-pressed', String(m === mode));
            ctx.onState?.({ mode });
        }
        // ---- the views of what is not a body
        const solidMask = g => {
            if (!(g.materials ?? []).some(m => m.solid))
                return null;
            const [nx, ny] = g.size, mask = new Uint8Array(nx * ny);
            for (const m of g.materials.filter(x => x.solid)) {
                if (m.rect) {
                    const [a, b, c, d] = m.rect;
                    for (let j = Math.max(0, Math.min(b, d)); j <= Math.min(ny - 1, Math.max(b, d)); j++)
                        for (let i = Math.max(0, Math.min(a, c)); i <= Math.min(nx - 1, Math.max(a, c)); i++)
                            mask[j * nx + i] = 1;
                }
                else
                    for (let j = 0; j < ny; j++)
                        for (let i = 0; i < nx; i++)
                            if ((i - m.at[0]) ** 2 + (j - m.at[1]) ** 2 <= (m.r ?? 0.5) ** 2)
                                mask[j * nx + i] = 1;
            }
            return mask;
        };
        const FIELD = { 'reaction-diffusion': 'u', fluid: 'dye', em: 'Ez', potential: 'phi', diffusion: 'u', wave: 'u' };
        S.grids = (scene0.grids ?? []).map(g => ({ id: g.id, kind: g.kind, field: FIELD[g.kind], nx: g.size[0], ny: g.size[1], mask: solidMask(g), canvas: h('canvas', { class: 'ev-sim-heat', 'aria-label': l10n('workbench.ui.id-field', '{id} field', { id: g.id }), 'data-grid': g.id }), label: h('div', { class: 'ev-sim-cap' }, g.id) }));
        S.parts = (scene0.particles ?? []).filter(p => !hasBodies || !inScene(p)).map(p => ({ id: p.id, spec: p, view: {}, canvas: h('canvas', { class: 'ev-sim-view', 'aria-label': l10n('workbench.ui.id-particles', '{id} particles', { id: p.id }), 'data-particles': p.id }), label: h('div', { class: 'ev-sim-cap' }, `${p.id} · ${p.kind} · ${particleCapacity(p)}`) }));
        S.benches = (scene0.optics ?? []).map(o => ({ id: o.id, canvas: h('canvas', { class: 'ev-sim-view', 'aria-label': l10n('workbench.ui.id-optics-bench', '{id} optics bench', { id: o.id }), 'data-optics': o.id }), label: h('div', { class: 'ev-sim-cap' }, o.id) }));
        S.rasters = (scene0.systems ?? []).filter(y => y.kind === 'neurons' && y.record !== false).map(y => ({ id: y.id, hist: [], canvas: h('canvas', { class: 'ev-sim-chart ev-sim-raster', 'aria-label': l10n('workbench.ui.id-spikes', '{id} spikes', { id: y.id }), 'data-raster': y.id }), label: h('div', { class: 'ev-sim-cap' }, y.id) }));
        // The trail carries every recorded name of every system. An economic system charts its headline per member (inflow,
        // output, effort); the rest of its numbers are in the frames and in the globe's picker.
        S.sys = (scene0.systems ?? []).filter(y => y.record !== false).map(y => {
            const state = systemState(y, scene0), show = y.kind === 'operations' ? ['throughput_per_h', 'wip', 'oee'].map(n => state.indexOf(n)) : ECONOMIC_SYSTEMS.includes(y.kind) ? state.map((n, i) => (n.endsWith(`.${HEADLINE[y.kind]}`) ? i : -1)).filter(i => i >= 0) : state.map((_, i) => i);
            return { id: y.id, kind: y.kind, state, show, canvas: h('canvas', { class: 'ev-sim-chart', 'aria-label': l10n('workbench.ui.id-state-over-time', '{id} state over time', { id: y.id }), 'data-system': y.id }), legend: h('div', { class: 'ev-sim-cap' }) };
        });
        // ---- entities: the globe, their forecasts
        const ents = scene0.entities ?? [], placed = ents.filter(e => e.at), econ = (scene0.systems ?? []).filter(y => ECONOMIC_SYSTEMS.includes(y.kind));
        const entityLabel = id => ents.find(e => e.id === id)?.label ?? id;
        if (placed.length) {
            const choices = [...new Set(ents.flatMap(e => Object.keys(e.state ?? {})))].map(k => [`ent:${k}`, k]).concat(econ.flatMap(y => ECONOMIC_QUANTITIES[y.kind].map(q => [`sys:${y.id}:${q}`, `${y.id} · ${q}`])));
            const kinds = [...new Set((scene0.relations ?? []).map(r => r.kind))], ledger = econ.find(y => y.kind === 'ledger');
            const first = ctx.state?.colour && choices.some(c => c[0] === ctx.state.colour) ? ctx.state.colour : econ.length ? `sys:${econ[0].id}:${HEADLINE[econ[0].kind]}` : choices[0]?.[0];
            const select = h('select', { 'aria-label': l10n('workbench.ui.colour-the-entities-by', 'Colour the entities by'), 'data-globe-colour': '', onChange: () => { ctx.onState?.({ colour: select.value, arcs: arcs.value }); schedule(); } }, choices.map(([v, label]) => h('option', { value: v, selected: v === first }, label)));
            const arcs = h('select', { 'aria-label': l10n('workbench.ui.relations-drawn-as-arcs', 'Relations drawn as arcs'), 'data-globe-arcs': '', onChange: () => { ctx.onState?.({ colour: select.value, arcs: arcs.value }); schedule(); } }, [h('option', { value: '' }, l10n('workbench.ui.no-arcs', 'No arcs')), ...kinds.map(k => h('option', { value: k, selected: k === (ctx.state?.arcs ?? ledger?.relations ?? kinds[0]) }, k)), h('option', { value: '@sees', selected: ctx.state?.arcs === '@sees' }, l10n('workbench.ui.what-each-entity-sees', 'What each entity sees'))]);
            const canvas = h('canvas', { class: 'ev-sim-view ev-sim-globe', 'aria-label': l10n('workbench.ui.name-globe', '{name} globe', { name: scene0.name }), 'data-globe': '' }), cap = h('div', { class: 'ev-sim-cap' }), details = h('div', { class: 'ev-sim-entity', 'aria-live': 'polite' });
            S.globe = { canvas, select, arcs, cap, details, picked: null, api: null };
            S.globe.api = mountGlobe(canvas, { view: ctx.state?.globe, readAddress: ctx.services?.readAddress ?? null, onView: v => ctx.onState?.({ globe: v }), onPick: n => { S.globe.picked = n?.id ?? null; root.dataset.picked = S.globe.picked ?? ''; schedule(); } });
        }
        S.preds = ents.flatMap(e => Object.keys(e.predicts ?? {}).map(target => ({ entity: e.id, target })));
        const predBody = h('tbody'), predTable = S.preds.length ? h('table', { class: 'ev-sim-preds', 'data-predictions': '' }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.entity', 'Entity'), l10n('workbench.ui.forecasts', 'Forecasts'), l10n('workbench.ui.predicted', 'Predicted'), l10n('workbench.ui.happened', 'Happened'), l10n('workbench.ui.error', 'Error')].map(x => h('th', {}, x)))), predBody) : null;
        // The same forecasts over the whole run (or over this session so far): one step's error says nothing about a model.
        const scoreCaption = h('div', { class: 'ev-sim-cap' }), scoreBody = h('tbody');
        const scoreTable = h('table', { class: 'ev-sim-preds', 'data-forecast-scores': '', hidden: true }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.entity', 'Entity'), l10n('workbench.ui.forecasts', 'Forecasts'), l10n('workbench.ui.mean-absolute-error', 'Mean |error|'), l10n('workbench.ui.root-mean-square', 'RMS'), l10n('workbench.ui.bias', 'Bias')].map(x => h('th', {}, x)))), scoreBody);
        /** Draws the run's scores; `n` is the steps they were scored on (the same for every row of one run). */
        function paintScores() {
            const rows = S.scores, n = rows.length ? Math.max(...rows.map(r => r.n)) : 0, x = v => (Number.isFinite(v) ? String(+v.toPrecision(4)) : '–');
            scoreTable.hidden = !rows.length;
            scoreCaption.textContent = rows.length ? l10n('workbench.ui.forecast-error-over-n-steps', 'Forecast error over {n} steps: how wrong each forecast was on average', { n }) : '';
            scoreBody.replaceChildren(...rows.map(r => h('tr', { 'data-entity': r.entity }, h('td', {}, entityLabel(r.entity)), h('td', {}, r.target), h('td', {}, x(r.mae)), h('td', {}, x(r.rmse)), h('td', {}, x(r.bias)))));
        }
        S.window = scene0.hz >= 5000 ? 0.2 : scene0.hz >= 500 ? 5 : 15;
        const robotsEl = h('div', { class: 'ev-sim-robots' });
        /** One panel per robot: a target per joint (its declared range), the tool to a point, grip, and stop. */
        function robotPanels() {
            robotsEl.replaceChildren(...S.robots.map(r => {
                const give = ({ verb, ...body }) => session.command(verb, { ...body, robotId: r.id });
                const joints = r.names.map(name => {
                    const j = r.model.joints.find(x => x.name === name), out = h('output', {});
                    const input = h('input', { type: 'range', min: j.lo, max: j.hi, step: 'any', 'aria-label': l10n('workbench.ui.target-of-joint', 'Target of {joint}', { joint: name }), 'data-joint': name,
                        onPointerdown: () => { row.editing = true; }, onChange: () => { row.editing = false; give({ verb: 'actuator', name, value: Number(input.value) }); } });
                    const row = { input, out, editing: false };
                    return row;
                });
                const point = ['x', 'y', 'z'].map(a => h('input', { type: 'number', step: '0.01', placeholder: a, 'aria-label': l10n('workbench.ui.tool-axis-m', 'Tool {axis} (m)', { axis: a }), 'data-ik': a }));
                const tool = chip('crosshair', { 'data-tool': '' }), held = chip('box', { class: 'ev-sim-chip ev-sim-held' });
                const moveTo = () => { const target = point.map(x => Number(x.value)); if (!target.every(Number.isFinite))
                    return; r.aim = target; give({ verb: 'ik', target }); };
                const ikHint = l10n('workbench.ui.move-the-tool-to-a-point', 'Move the tool to a point (metres, world): the chain\'s targets come from ik; out of reach is refused');
                const el = h('div', { class: 'ev-sim-robot', 'data-robot': r.id },
                    // The card's head: the robot, its machine, and its actions. Safing: stop is always there, whatever else the panel offers.
                    h('div', { class: 'ev-sim-robot-h' }, icon('bot', 14), h('span', { class: 'ev-sim-robot-name' }, r.id), h('span', { class: 'ev-sim-robot-machine', title: r.model.name }, r.model.name),
                        h('div', { class: 'toolbar' }, toolButton('stop-square', l10n('workbench.ui.stop', 'Stop'), () => { r.aim = null; give({ verb: 'stop' }); }, { class: 'danger safing', 'data-robot-stop': '', title: l10n('workbench.ui.hold-where-it-is-safing-always', 'Hold where it is (safing: always allowed)') }),
                            ...(r.model.gripper ? [toolButton('minimize', l10n('workbench.ui.grip', 'Grip'), () => give({ verb: 'grip', close: true }), { 'data-grip': 'close' }), toolButton('maximize', l10n('workbench.ui.release', 'Release'), () => give({ verb: 'grip', close: false }), { 'data-grip': 'open' })] : []))),
                    // One row per joint: its name, its target (the slider, over its declared range), its angle now.
                    // i18n-ignore: 'rad' and 'm' are SI unit symbols
                    h('div', { class: 'ev-sim-joints', role: 'group', 'aria-label': l10n('workbench.ui.joints', 'Joints') },
                        ...r.names.map((name, k) => h('label', { class: 'ev-sim-joint' }, h('span', { class: 'ev-sim-joint-name', title: name }, name), joints[k].input, joints[k].out, h('span', { class: 'ev-sim-unit' }, 'rad')))),
                    // The tool: where it is, what it holds, and a point to send it to (ik).
                    h('div', { class: 'ev-sim-tool' }, tool, held),
                    h('div', { class: 'ev-sim-ik', title: ikHint }, h('span', { class: 'ev-sim-ik-label' }, l10n('workbench.ui.move-tool-to', 'Move to')), ...point, h('span', { class: 'ev-sim-unit' }, 'm'), toolButton('crosshair', l10n('workbench.ui.move-tool', 'Move tool'), moveTo, { 'data-ik-go': '', title: ikHint })));
                r.panel = { el, joints, tool, held, toolKey: '' };
                return el;
            }));
        }
        async function start({ run = false } = {}) {
            leaveReplay();
            fitted = false;
            S.pressureMax = 0;
            S.hist = [];
            S.latest = null;
            S.fieldIndex = null;
            S.predStep = -1;
            S.live = new Map();
            S.scores = [];
            paintScores();
            for (const p of S.parts)
                p.view = {};
            for (const r of S.rasters) {
                r.hist = [];
                r.last = null;
            }
            root.dataset.sim = 'starting';
            const sim = await session.start({ run, reason: l10n('workbench.ui.simulation-closed', 'Simulation closed') });
            if (!sim)
                return;
            // The robots as the engine runs them: their machines (the same definitions), placed as the scene says.
            const devices = await devicesOf(), resolved = resolveSim(scene0, values).scene, looks = await looksOf(devices);
            S.robots = (resolved.robots ?? []).map(r => { const model = robotModel(devices[r.device], r.device), names = Object.keys(r.joints), skins = (devices[r.device].channels ?? []).filter(c => c?.format === TACTILE).map(c => ({ channel: c.id, joint: model.joints.findIndex(j => j.name === c.skin.link), grid: taxelGrid(c.skin) })).filter(s => s.joint >= 0); return { id: r.id, model, look: looks[r.device], names, skins, place: placement(r), order: names.map(n => model.joints.findIndex(j => j.name === n)), aim: null }; });
            S.robotCache.clear();
            // The scene's policies, new with each start: they act from step 0 in the host, which says them in each frame (sim-policy-run.js).
            S.policy = (resolved.policies ?? []).length ? policyRunner({ session, scene: resolved, layout: layoutNow, robots: Object.fromEntries(S.robots.map(r => [r.id, { model: r.model, place: r.place }])), onError: (pol, e) => ctx.toast(l10n('workbench.ui.policy-id-stopped-message', 'Policy {id} stopped: {message}', { id: pol.id, message: e.message }), true) }) : null;
            // Turned off before this start: a new world's policies start on, so they are turned off again (recorded).
            if (S.policy && S.policyOn === false)
                void session.command('policies', { on: false });
            S.predict = null;
            S.phases = {};
            S.downSince = null;
            robotPanels();
            // The scene's agents hear its run's conversation once the engine says what they may command.
            S.agentsPanel?.attach();
            // A frame that came before the robots were known is drawn again, with them.
            fitted = false;
            schedule();
            sim.speed(S.speed);
            root.dataset.sim = 'ready';
            // A restart resumes a run that was playing (the session's start): the pane says so, as it does for Run.
            root.dataset.running = String(session.running);
            for (const s of S.sys)
                s.legend.textContent = `${s.id}: ` + s.show.map((k, i) => `${['blue', 'orange', 'green', 'violet', 'yellow', 'red'][i % 6]} ${s.state[k]}`).join(', ');
        }
        // ---- replay: a past run of this world, drawn from its data.bin (the frames as the engine recorded them)
        const folder = String(ctx.path ?? '').split('/').slice(0, -1).join('/');
        const readRoot = worldAddress && ctx.source?.read ? new ScopedSource(ctx.source, folder) : null;
        const replayRun = h('select', { 'aria-label': l10n('workbench.ui.replay-a-run-of-file', 'Replay a run of {file}', { file: fileName }), 'data-replay-run': '', onFocus: () => void listReplays(), onChange: () => void replay(replayRun.value) });
        const scrub = h('input', { type: 'range', min: 0, max: 0, step: 1, value: 0, disabled: true, 'aria-label': l10n('workbench.ui.replayed-frame', 'Replayed frame'), 'data-replay-frame': '', onInput: () => { stopReplayClock(); showFrame(Number(scrub.value)); } });
        const replayPlay = toolButton('play', l10n('workbench.ui.play', 'Play'), () => (S.replayClock ? stopReplayClock() : startReplayClock()), { disabled: true, 'data-replay-play': '' });
        const replayNote = h('div', { class: 'ev-sim-cap', 'aria-live': 'polite' });
        /** A branch (sim-branch.js): its place, cap and, once it ended, its cost and why it stopped; null for a run that is none. */
        const branchOf = r => { const s = r.simulator?.settings; return s?.place && s.cap_usd !== undefined ? s : null; };
        function branchNote(r) {
            const b = branchOf(r);
            if (!b)
                return null;
            const v = { cap: b.cap_usd, usd: b.usd, why: b.stopped };
            if (b.place === 'gpu')
                return b.usd === undefined ? l10n('workbench.ui.branch-gpu-running', 'Branch on a GPU job, running, cap {cap} USD', v) : b.stopped ? l10n('workbench.ui.branch-gpu-stopped', 'Branch on a GPU job, stopped ({why}), {usd} of {cap} USD', v) : l10n('workbench.ui.branch-gpu-done', 'Branch on a GPU job, {usd} of {cap} USD', v);
            if (b.place === 'container')
                return b.usd === undefined ? l10n('workbench.ui.branch-container-running', 'Branch in a server container, running, cap {cap} USD', v) : b.stopped ? l10n('workbench.ui.branch-container-stopped', 'Branch in a server container, stopped ({why}), {usd} of {cap} USD', v) : l10n('workbench.ui.branch-container-done', 'Branch in a server container, {usd} of {cap} USD', v);
            return b.usd === undefined ? l10n('workbench.ui.branch-server-running', 'Branch on a server, running, cap {cap} USD', v) : b.stopped ? l10n('workbench.ui.branch-server-stopped', 'Branch on a server, stopped ({why}), {usd} of {cap} USD', v) : l10n('workbench.ui.branch-server-done', 'Branch on a server, {usd} of {cap} USD', v);
        }
        // A run is listed by its title and start (the id when it has no title): ids are timestamps and say nothing.
        const runLabel = r => r.title ? `${r.title} · ${new Date(r.started).toLocaleString()}` : r.id;
        async function listReplays() {
            if (!readRoot)
                return;
            const runs = await runsOfFile([readRoot], worldAddress, { fresh: true }).catch(() => []), at = replayRun.value;
            replayRun.replaceChildren(h('option', { value: '' }, l10n('workbench.ui.live-this-session', 'Live: this session')), ...runs.filter(r => r.reality === 'simulation').map(r => h('option', { value: r.id, selected: r.id === at, ...(branchOf(r) ? { 'data-branch': branchOf(r).place } : {}) }, [r.ended ? runLabel(r) : l10n('workbench.ui.id-open', '{id} · open', { id: runLabel(r) }), r.simulator?.driver === 'surrogate' ? l10n('workbench.ui.surrogate', 'Surrogate') : null, branchNote(r)].filter(Boolean).join(' · '))));
            if (replayRun.value !== at)
                replayRun.value = at;
        }
        function stopReplayClock() { clearTimeout(S.replayClock); S.replayClock = null; retool(replayPlay, 'play', l10n('workbench.ui.play', 'Play')); }
        function startReplayClock() {
            const R = S.replay;
            if (!R)
                return;
            if (R.i >= R.frames.length - 1)
                showFrame(0);
            retool(replayPlay, 'pause', l10n('workbench.ui.pause', 'Pause'));
            const tick = () => {
                if (S.replay !== R || R.i >= R.frames.length - 1)
                    return stopReplayClock();
                const dt = (R.frames[R.i + 1][0] - R.frames[R.i][0]) * 1000 / S.speed;
                S.replayClock = setTimeout(() => { showFrame(R.i + 1); tick(); }, Math.max(0, dt));
            };
            tick();
        }
        // A run with no end yet is read again while this pane shows it: a thread's agent appends frames to its data.bin
        // and the scene is seen as it runs (docs/realtime-agents.md § robots). Whole frames only; a layout that differs
        // is not drawn. The person's place is kept: having scrubbed back, the view stays on that frame.
        function stopReplayFollow() { clearTimeout(S.replayFollow); S.replayFollow = null; }
        function startReplayFollow(R) {
            const tick = async () => {
                S.replayFollow = null;
                if (S.replay !== R || S.disposed)
                    return;
                let r;
                try {
                    r = await loadRun([readRoot], R.id, { fresh: true });
                }
                catch {
                    return; // a read that fails for a moment (a file being written) is read again
                }
                if (S.replay !== R || S.disposed)
                    return;
                const st = r.streams.find(x => x.id === 'sim' && x.frames);
                if (!st) {
                    // The stream may still be on its way (a new strand, a file being written): read again.
                    if (r.run.ended)
                        root.dataset.replayFollow = '';
                    else
                        S.replayFollow = setTimeout(tick, 400);
                    return;
                }
                if ((st.meta.encoding.fields ?? []).join('\n') !== R.layout.fields.join('\n')) {
                    root.dataset.replayFollow = '';
                    return replayNote.replaceChildren(notice(l10n('workbench.ui.this-run-s-frames-another-layout-file', 'This run\'s frames have another layout than {file} has now (it changed since the run): it cannot be drawn here', { file: fileName }), 'error'));
                }
                const wasLast = R.i >= R.frames.length - 1;
                for (const x of st.frames.frames.slice(R.frames.length))
                    R.frames.push(Float64Array.from(x));
                S.scores = forecastScores(R.layout.fields, R.frames);
                paintScores();
                if (R.frames.length > Number(scrub.max) + 1) {
                    scrub.max = String(R.frames.length - 1);
                    root.dataset.replayFrames = String(R.frames.length);
                    replayNote.replaceChildren(notice(l10n('workbench.ui.following-run-run-it-has-no', 'Following run {run}: it has no end yet, so the scene follows its newest frame as it is written ({frames} so far)', { run: R.id, frames: R.frames.length }), 'muted'));
                }
                if (wasLast && R.frames.length > R.i + 1)
                    showFrame(R.frames.length - 1);
                if (r.run.ended) {
                    root.dataset.replayFollow = '';
                    replayNote.replaceChildren(notice(l10n('workbench.ui.run-id-has-ended-it-holds', 'Run {id} has ended: it holds {frames} frames', { id: R.id, frames: R.frames.length }), 'muted'));
                    void listReplays();
                    return;
                }
                S.replayFollow = setTimeout(tick, 400);
            };
            stopReplayFollow();
            root.dataset.replayFollow = 'true';
            S.replayFollow = setTimeout(tick, 400);
        }
        function leaveReplay() {
            if (!S.replay)
                return;
            stopReplayClock();
            stopReplayFollow();
            root.dataset.replayFollow = '';
            S.replay = null;
            S.ops?.recorded(null);
            S.fieldIndex = null;
            S.hist = [];
            S.scores = [...S.live.values()].map(s => ({ entity: s.entity, target: s.target, n: s.n, mae: s.abs / s.n, rmse: Math.sqrt(s.sq / s.n), bias: s.sum / s.n }));
            paintScores();
            replayRun.value = '';
            scrub.disabled = replayPlay.disabled = true;
            replayNote.replaceChildren();
            root.dataset.replay = '';
            root.dataset.replayFrames = '';
            root.dataset.replayT = '';
            S.latest = session.latest;
            schedule();
        }
        /** Draws frame `i` of the replayed run; systems chart the frames since the one drawn before (or their window). */
        function showFrame(i) {
            const R = S.replay, f = R.frames[i], onward = i > R.i && S.hist.length > 0;
            const from = onward ? R.i + 1 : Math.max(0, R.frames.findIndex(x => x[0] >= f[0] - S.window));
            if (!onward)
                S.hist = [];
            const rows = [];
            for (let k = from; k <= i; k++) {
                rows.push(R.frames[k][0]);
                for (const y of R.layout.systems)
                    for (let c = 0; c < y.state.length; c++)
                        rows.push(R.frames[k][y.at + c]);
            }
            R.i = i;
            scrub.value = String(i);
            root.dataset.replayFrame = String(i);
            root.dataset.replayFrames = String(R.frames.length);
            root.dataset.replayT = String(f[0]);
            S.latest = { t: f[0], step: Math.round(f[0] * scene0.hz), frame: f, extras: [], particles: [], optics: [], grab: null, trail: Float64Array.from(rows) };
            schedule();
        }
        async function replay(id) {
            if (!id)
                return leaveReplay();
            const say = (text, kind) => replayNote.replaceChildren(notice(text, kind));
            try {
                const r = await loadRun([readRoot], id, { fresh: true }), st = r.streams.find(x => x.id === 'sim' && x.frames);
                if (!st)
                    return say(l10n('workbench.ui.this-run-recorded-no-state-run-again', 'This run recorded no state, only its commands: run it again to see it'), 'warn');
                const settings = r.run.simulator?.settings ?? {}, runValues = { ...values, ...Object.fromEntries(Object.entries(settings).filter(([k]) => k.startsWith('param.')).map(([k, v]) => [k.slice(6), v])) };
                const layout = simLayout(resolveSim(scene0, runValues).scene);
                if (layout.fields.join('\n') !== (st.meta.encoding.fields ?? []).join('\n'))
                    return say(l10n('workbench.ui.this-run-s-frames-another-layout-file', 'This run\'s frames have another layout than {file} has now (it changed since the run): it cannot be drawn here', { file: fileName }), 'error');
                if (!st.frames.frames.length)
                    return say(l10n('workbench.ui.this-run-has-no-whole-frame', 'This run has no whole frame yet'), 'warn');
                if (session.running)
                    pause();
                stopReplayClock();
                // A skin's stream is `<robot>.<channel>`: its frames are [t, ...kPa].
                // A plant's events are its `operations-<system>` stream (sim-run.js): the run tab's events and stock follow the replay.
                const plantStream = r.streams.find(x => x.meta?.format === 'operations-events');
                S.ops?.recorded(plantStream ? opsEventsOf(plantStream.records) : null);
                S.replay = { id, layout, frames: st.frames.frames.map(x => Float64Array.from(x)), i: -1, skins: new Map(r.streams.filter(x => x.meta?.format === 'tactile' && x.frames).map(x => [`${x.meta.unit}.${x.meta.channel}`, x.frames.frames])) };
                S.fieldIndex = null;
                S.hist = [];
                S.scores = forecastScores(layout.fields, S.replay.frames);
                paintScores();
                scrub.max = String(S.replay.frames.length - 1);
                scrub.disabled = replayPlay.disabled = false;
                root.dataset.replay = id;
                say(r.run.ended
                    ? l10n('workbench.ui.replaying-frames-of-run-from-its', 'Replaying {frames} frames of run {run} from its data.bin: run or reset goes back to live. It draws only what was recorded (an optics bench\'s rays are not)', { frames: S.replay.frames.length, run: id })
                    : l10n('workbench.ui.following-run-run-it-has-no', 'Following run {run}: it has no end yet, so the scene follows its newest frame as it is written ({frames} so far)', { run: id, frames: S.replay.frames.length }), 'muted');
                // A branch says what it went on from, and its origin is one press away: the two compared frame by frame at
                // the time the branch left (`from_step`), and the branch's own frames from there.
                const b = branchOf(r.run), origin = r.run.from?.run ? String(r.run.from.run).split('/').at(-2) : null;
                if (b) {
                    const back = origin ? toolButton('branch', l10n('workbench.ui.replay-branch-origin', 'Replay the run it branched from, at the moment it left'), () => void replay(origin).then(() => { const t = (b.from_step ?? 0) / scene0.hz, k = S.replay?.frames.findIndex(x => x[0] >= t) ?? -1; if (k >= 0) showFrame(k); }), { 'data-branch-origin': origin }) : null;
                    replayNote.append(h('div', { class: 'ev-sim-cap', 'data-branch-note': b.place }, icon('branch', 12), h('span', {}, branchNote(r.run))), ...(back ? [back] : []));
                }
                // An unended run has no end to play to: it opens at its newest frame and stays there as frames arrive.
                showFrame(r.run.ended ? 0 : S.replay.frames.length - 1);
                if (!r.run.ended)
                    startReplayFollow(S.replay);
            }
            catch (e) {
                say(l10n('workbench.ui.run-pid-message', 'Run {pid}: {message}', { pid: id, message: e.message }), 'error');
            }
        }
        const policyEl = h('div', { class: 'ev-sim-cap', 'data-policy-phase': '', 'aria-live': 'off' });
        // ---- run by surrogate: shown when a graph beside this world declares a prediction over it (docs/formats.md § graphs,
        // "Running by the surrogate"). The host writes the engine's run and the recorded surrogate's run from one start;
        // both are drawn on one chart, the surrogate's marked, with its run card one click away.
        const SURROGATE_STEPS = 120;
        const surroNote = h('div', { class: 'ev-sim-cap', 'aria-live': 'polite' });
        const surroSeries = h('select', { 'aria-label': l10n('workbench.ui.series', 'Series'), 'data-surrogate-series': '', onChange: () => paintSurrogate() });
        const surroChart = h('canvas', { class: 'ev-sim-chart', role: 'img', 'data-surrogate-chart': '', 'aria-label': l10n('workbench.ui.the-engine-s-run-and-the-surrogate', 'The engine\'s run and the surrogate\'s run from the same start') });
        const surroLegend = h('div', { class: 'ev-sim-surrogate-legend' });
        const surroSection = h('div', { class: 'ev-sim-surrogate', 'data-surrogate-section': '', hidden: true }, h('div', { class: 'ev-sim-replay toolbar' }, surroSeries), surroChart, surroLegend, surroNote);
        const surroBtn = toolButton('brain', l10n('workbench.ui.run-by-surrogate', 'Run by surrogate'), () => void runBySurrogate(), { hidden: true, 'data-surrogate-run': '', title: l10n('workbench.ui.run-by-surrogate-tooltip', 'Run the engine and the graph\'s recorded surrogate from one start, and draw both: the surrogate\'s run is marked, and is never the engine\'s or physical evidence') });
        async function findSurrogates() {
            const src = ctx.source;
            if (!worldAddress || !src?.surrogateRun || !src.list || !src.read)
                return;
            const found = [];
            for (const e of await src.list(folder).catch(() => [])) {
                if (e.kind === 'directory' || !/\.graph\.json$/i.test(e.name))
                    continue;
                let def;
                try { def = JSON.parse(new TextDecoder().decode((await src.read(e.path ?? `${folder}/${e.name}`)).bytes)); }
                catch { continue; }
                const graphAt = address(src.id, e.path ?? [folder, e.name].filter(Boolean).join('/'));
                const mine = new Set((def.nodes ?? []).filter(n => { try { return n.path && resolveRef(graphAt, n.path) === worldAddress; } catch { return false; } }).map(n => n.id));
                for (const p of def.predictions ?? [])
                    if (p.model?.kind !== 'set' && !p.plan && [...(p.inputs ?? []), ...(p.targets ?? []).map(t => t.node)].some(id => mine.has(id)))
                        found.push({ graph: e.path ?? [folder, e.name].filter(Boolean).join('/'), problem: p });
            }
            S.surrogates = found;
            surroBtn.hidden = !found.length;
            root.dataset.surrogate = found.length ? 'available' : '';
        }
        async function runBySurrogate() {
            const pick = S.surrogates?.[0];
            if (!pick || surroBtn.disabled)
                return;
            surroBtn.disabled = true;
            surroSection.hidden = false;
            surroNote.replaceChildren(notice(l10n('workbench.ui.running-the-engine-and-the-surrogate', 'Running the engine and the surrogate from step 0…'), 'muted'));
            try {
                const r = await ctx.source.surrogateRun(ctx.path, pick.graph, { problem: pick.problem.id, steps: SURROGATE_STEPS, overrides: { ...values } });
                const idOf = p => p.split('/').pop();
                const [eng, sur] = await Promise.all([loadRun([readRoot], idOf(r.engineRun), { fresh: true }), loadRun([readRoot], idOf(r.surrogateRun), { fresh: true })]);
                const seriesOf = run => { const st = run.streams.find(x => x.id === 'sim' && x.frames); return { fields: st?.meta.encoding.fields ?? [], frames: st?.frames.frames ?? [] }; };
                S.surrogateRuns = { r, engine: seriesOf(eng), surrogate: seriesOf(sur) };
                const common = S.surrogateRuns.surrogate.fields.filter(f => f !== 't' && S.surrogateRuns.engine.fields.includes(f));
                const was = surroSeries.value;
                surroSeries.replaceChildren(...common.map(f => h('option', { value: f }, f)));
                surroSeries.value = common.includes(was) ? was : common.find(f => /gdp/.test(f)) ?? common[0] ?? '';
                root.dataset.surrogateRun = idOf(r.surrogateRun);
                root.dataset.engineRun = idOf(r.engineRun);
                paintSurrogate();
            }
            catch (e) {
                surroNote.replaceChildren(notice(l10n('workbench.ui.run-by-surrogate-refused', 'Run by surrogate: {message}', { message: e.message }), 'error'));
            }
            finally {
                surroBtn.disabled = false;
            }
        }
        function paintSurrogate() {
            const R = S.surrogateRuns, f = surroSeries.value;
            if (!R || !f)
                return;
            const line = side => { const i = side.fields.indexOf(f), t = side.fields.indexOf('t'); return { t: side.frames.map(x => x[t]), v: side.frames.map(x => x[i]) }; };
            const a = line(R.engine), b = line(R.surrogate);
            drawSeries(surroChart, [a, b], 0, Math.max(a.t.at(-1) ?? 0, b.t.at(-1) ?? 0));
            const open = (runPath, label) => button(icon('info', 12), () => ctx.openFile?.(address(ctx.source.id, `${runPath}/run.json`)), { class: 'icon-act', title: label, 'aria-label': label });
            const eid = R.r.engineRun.split('/').pop(), sid = R.r.surrogateRun.split('/').pop();
            const err = Number.isFinite(R.r.held_out_error) ? l10n('workbench.ui.held-out-error-vs-persistence', 'Held-out error {error} against persistence {persistence}', { error: +R.r.held_out_error.toPrecision(3), persistence: +R.r.persistence_error.toPrecision(3) }) : '';
            surroLegend.replaceChildren(
                h('span', { class: 'ev-sim-surrogate-key', 'data-series': 'engine' }, h('i', { style: `background:${SERIES[0]}` }), l10n('workbench.ui.engine-run-id', 'Engine {id}', { id: eid }), open(R.r.engineRun, l10n('workbench.ui.open-the-engine-s-run-card', 'Open the engine\'s run card'))),
                h('span', { class: 'ev-sim-surrogate-key', 'data-series': 'surrogate' }, h('i', { style: `background:${SERIES[1]}` }), l10n('workbench.ui.surrogate-run-id', 'Surrogate {id}', { id: sid }),
                    h('b', { class: 'ev-sim-badge', 'data-surrogate': R.r.model, title: l10n('workbench.ui.a-surrogate-s-prediction-never-an', 'A surrogate\'s prediction: never the engine\'s evidence, never physical evidence') }, l10n('workbench.ui.surrogate', 'Surrogate')),
                    open(R.r.surrogateRun, l10n('workbench.ui.open-the-surrogate-s-run-card', 'Open the surrogate\'s run card'))));
            surroNote.replaceChildren(notice([R.r.model, err].filter(Boolean).join(' · '), 'muted'));
            root.dataset.surrogateDrawn = String(a.t.length + b.t.length);
        }
        void findSurrogates();
        // The agents the design attaches to its robots, and the run's conversation beside the scene (editors/sim-agents.js).
        S.agentsPanel = (scene0.agents ?? []).length ? simAgentsPanel({ session, me: principal, toast: ctx.toast, robots: () => Object.fromEntries(S.robots.map(r => [r.id, { joints: r.model.joints.map(j => ({ name: j.name, lo: j.lo, hi: j.hi })) }])) }) : null;
        const policyBtn = (scene0.policies ?? []).length ? toolButton('bot', l10n('workbench.ui.policy', 'Policy'), function () { S.policyOn = !S.policyOn; this.setAttribute('aria-pressed', String(S.policyOn)); void session.command('policies', { on: S.policyOn }); if (!S.policyOn)
            sceneView?.setGhost([]); schedule(); }, { 'aria-pressed': 'true', 'data-policy-toggle': '', title: l10n('workbench.ui.the-scene-s-policies-drive-it', 'The scene\'s policies drive it, and their next move shows as a ghost; off, they give no commands') }) : null;
        const runBtn = toolButton('play', l10n('workbench.ui.run', 'Run'), () => (session.running ? pause() : play()), { 'aria-pressed': 'false', title: l10n('workbench.ui.run-or-pause-the-simulation-its', 'Run or pause the simulation (its run is created the first time)') });
        function play() { leaveReplay(); retool(runBtn, 'pause', l10n('workbench.ui.pause', 'Pause')); runBtn.setAttribute('aria-pressed', 'true'); session.play(); root.dataset.running = String(session.running); }
        function pause() { retool(runBtn, 'play', l10n('workbench.ui.run', 'Run')); runBtn.setAttribute('aria-pressed', 'false'); session.pause(); root.dataset.running = String(session.running); }
        // The toolbar is icons with tooltips only (owner 2026-10-30): the speed is one button whose menu picks it.
        S.speed = 1;
        const speedLabel = () => l10n('workbench.ui.speed-value', 'Speed: {x}x', { x: S.speed });
        const speed = toolButton('fast-forward', speedLabel(), () => openMenu(speed, [0.25, 0.5, 1, 2, 4, 8].map(x => ({ label: l10n('workbench.ui.x-x', '{x}x', { x }), current: x === S.speed, run: () => { S.speed = x; session.speed(x); speed.title = speedLabel(); speed.setAttribute("aria-label", speedLabel()); speed.dataset.speed = String(x); } }))), { 'aria-haspopup': 'menu', 'data-speed': '1' });
        const modeButtons = new Map([['orbit', toolButton('orbit', l10n('workbench.ui.orbit', 'Orbit'), () => setMode('orbit'), { 'aria-pressed': 'true', title: l10n('workbench.ui.orbit-tooltip', 'Orbit: drag to turn · shift-drag to pan · scroll to zoom') })], ['drag', toolButton('hand', l10n('workbench.ui.force-drag', 'Force drag'), () => setMode('drag'), { 'aria-pressed': 'false', title: l10n('workbench.ui.force-drag-tooltip', 'Force drag: press a body and pull it with a spring; each grab, move and release is recorded in the run') })],
            ['touch', toolButton('pin', l10n('workbench.ui.touch', 'Touch'), () => setMode('touch'), { 'aria-pressed': 'false', 'data-mode-touch': '', title: l10n('workbench.ui.touch-tooltip', 'Touch: press a pin, a part or a socket with a finger, drag it, and push pins into sockets; two fingers turn and zoom; each command is recorded in the run') })],
            ...(sceneWritable ? [['move', toolButton('move', l10n('workbench.ui.move-bodies', 'Move bodies'), () => setMode('move'), { 'aria-pressed': 'false', 'data-mode-move': '', title: l10n('workbench.ui.drag-a-body-written-into-file', 'Drag a body to a new place in the scene, written into {file} (no run open)', { file: fileName }) })]] : [])]);
        // The readout lives in the Run tab; the run button's tooltip says it too, read when the pointer comes.
        runBtn.addEventListener('pointerenter', () => { runBtn.title = `${runBtn.getAttribute('aria-label')}\n${status.title}`; });
        const saveBtn = runRoot ? toolButton('save', l10n('workbench.ui.save-runs-beside-file', 'Save runs beside {file}', { file: fileName }), function () { S.saveRuns = !S.saveRuns; this.setAttribute('aria-pressed', String(S.saveRuns)); root.dataset.saveRuns = String(S.saveRuns); pause(); void start(); }, { 'aria-pressed': 'false', 'data-save-runs': '', title: l10n('workbench.ui.save-runs-beside-file-detail', 'Write this session\'s runs to runs/ beside {file} and restart; off: they stay in memory', { file: fileName }) }) : null;
        const pressureBtn = [...particleSpecs.values()].some(p => p.kind === 'cloth') ? toolButton('heat', l10n('workbench.ui.cloth-pressure-colours', 'Colour cloth by pressure'), function () {
            S.pressure = !S.pressure;
            this.setAttribute('aria-pressed', String(S.pressure));
            legend.hidden = !S.pressure;
            root.dataset.pressure = String(S.pressure);
            if (S.latest)
                paint();
        }, { 'aria-pressed': 'false', 'data-cloth-pressure': '', title: l10n('workbench.ui.cloth-pressure-colours-detail', 'Colour each cloth by its contact pressure in Pa, to see where it presses the body') }) : null;
        const controls = [runBtn,...(saveBtn ? [saveBtn] : []), toolButton('step', l10n('workbench.ui.step', 'Step'), () => { pause(); session.step(1); }, { title: l10n('workbench.ui.one-fixed-step', 'One fixed step') }), toolButton('undo', l10n('workbench.ui.reset', 'Reset'), () => { pause(); void start(); }, { title: l10n('workbench.ui.back-to-step-0-the-run', 'Back to step 0; the run so far is closed') }), speed, ...(policyBtn ? [policyBtn] : []), surroBtn, ...(showScene ? [toolSep(), ...modeButtons.values(), ...(pressureBtn ? [pressureBtn] : [])] : [])];
        container.append(fileBar(file, ctx, ...controls), root);
        // Rare actions are rows of the pane's ⋯ menu: the shading, then the file's download.
        const size = file.bytes.byteLength;
        headerActions(ctx.surface, { items: () => [showScene ? { label: l10n('workbench.ui.fast-shading', 'Fast shading'), icon: 'zap', detail: l10n('workbench.ui.toggle-realistic-fast-shading', 'Toggle realistic / fast shading'), current: S.quality === 'fast', run: () => { S.quality = S.quality === 'fast' ? 'realistic' : 'fast'; sceneView.setQuality(S.quality); root.dataset.quality = S.quality; } } : null, size ? { label: l10n('workbench.ui.download', 'Download'), icon: 'download', detail: kb(size), run: () => ctx.download() } : null] });
        root.dataset.quality = S.quality;
        const paramRows = Object.entries(params).map(([k, p]) => { const out = h('output', {}, String(values[k])), input = h('input', { type: 'range', min: p.min ?? p.value / 10, max: p.max ?? (p.value * 10 || 1), step: p.step ?? 'any', value: values[k], 'aria-label': p.label ?? k, 'data-param': k, onInput: () => { out.textContent = input.value; }, onChange: () => { values[k] = Number(input.value); resolveSim(scene0, values); void start(); } }); return h('label', { class: 'ev-sim-param' }, h('span', {}, l10n('workbench.ui.value-value2', '{value}{value2}', { value: p.label ?? k, value2: p.unit ? l10n('workbench.ui.unit-3', ' ({unit})', { unit: p.unit }) : '' })), input, out); });
        // With no bodies, the first field, particle set or bench takes the scene's place, drawn large.
        const visuals = [...(S.globe ? [[h('div', { class: 'ev-sim-cap ev-sim-globe-bar' }, S.globe.select, S.globe.arcs, S.globe.cap), S.globe.canvas]] : []), ...S.benches.map(o => [o.label, o.canvas]), ...S.parts.map(p => [p.label, p.canvas]), ...S.grids.map(g => [g.label, g.canvas])];
        const stage = !showScene && visuals.length ? visuals.shift() : null;
        if (stage)
            stage[1].classList.add('ev-sim-stage');
        // The charts, the forecasts and what an entity sees: in the Run tab beside a scene or a stage; with neither, they
        // are the view, in the pane.
        const views = [...visuals.map(([label, c]) => h('div', {}, label, c)), ...(S.globe ? [S.globe.details] : []), ...(predTable ? [h('div', { class: 'ev-sim-cap' }, l10n('workbench.ui.forecasts-for-this-step-each-entity', 'Forecasts for this step: each entity\'s own, from what it sees, and how wrong it was')), predTable, scoreCaption, scoreTable] : []), ...S.rasters.map(r => h('div', {}, r.label, r.canvas)), ...S.sys.map(s => h('div', {}, s.legend, s.canvas))];
        const viewsInPane = !showScene && !stage;
        /** An op's cell (sim-ops.js): the design its ref names from this file, read as this pane reads its own. */
        async function readCell(ref) {
            const addr = resolveRef(simWorld.address, ref), bytes = await ctx.services.readAddress(addr);
            if (bytes === null || bytes === undefined)
                throw Error(l10n('workbench.ui.ops-cell-not-read', 'The cell {ref} was not read here', { ref }));
            const cellScene = sceneOf((await openDesign(ref.split('/').pop(), bytes, addr)).design);
            return { scene: cellScene, devices: await sceneDevices(cellScene, { from: addr, read: (a, inputs) => ctx.services?.readDevice?.(a, inputs) ?? null }), of: addr, runs: cellRuns(ref) };
        }
        /**
         * Where a cell's runs are written: runs/ beside its design, when the ref names a file of this pane's folder tree
         * and it can be written here; else null (the cell is measured, and its run is not kept).
         */
        function cellRuns(ref) {
            if (!(ctx.writable && ctx.source?.write) || isAddress(ref))
                return null;
            const parts = [];
            for (const p of [...ctx.path.split('/').slice(0, -1), ...ref.split('/')]) {
                if (p === '..') {
                    if (!parts.length)
                        return null;
                    parts.pop();
                }
                else if (p && p !== '.')
                    parts.push(p);
            }
            const name = parts.pop(), refDir = ref.split('/').slice(0, -1).join('/');
            return { sink: new ScopedSource(ctx.source, parts.join('/')), ofRef: `../../${name}`, runRef: id => `${refDir ? `${refDir}/` : ''}runs/${id}/run.json` };
        }
        // A plant's inspection and its edits (sim-ops.js): its readout over the scene, its sections in the two tabs.
        S.ops = hasOps ? opsSurface({ scene: scene0, values, sceneView, wrap, root, session, layout: layoutNow, schedule, writeDoc: worldAddress && ctx.writable && ctx.source?.write ? writeDoc : null, fileName, section, readCell: ctx.services?.readAddress ? readCell : null, principal }) : null;
        worldTab.append(...[h('div', { class: 'ev-sim-head' }, h('strong', {}, scene0.name), scene0.description ? h('p', { class: 'muted' }, scene0.description) : null, policyEl), ...(refusedParams.length ? [notice(l10n('workbench.ui.this-pane-s-parameters-were-not', 'This pane\'s parameters were not all used: {join}', { join: refusedParams.join('; ') }), 'warn')] : []), ...(unreadTables ? [notice(l10n('workbench.ui.a-system-did-not-run-here-its-table', 'A system did not run here, its table was not read: {message}', { message: unreadTables }), 'warn')] : []), ...(S.ops?.designSections ?? []), sceneWritable && (hasBodies || !hasOps) ? editEl : null, paramRows.length ? h('div', { class: 'ev-sim-params' }, h('div', { class: 'ev-sim-cap' }, l10n('workbench.ui.parameters-moving-one-restarts-from-step', 'Parameters (moving one restarts from step 0)')), ...paramRows) : null, cameraHint].filter(Boolean));
        // A robot's head camera, first person (g1-camera.js): its colour picture from the newest frame, four times a second.
        const eyes = people.find(p => (p.definition.channels ?? []).some(c => c.id === 'head-color'));
        const camCanvas = eyes ? h('canvas', { 'data-head-camera-canvas': '', width: 320, height: 180, style: 'width:100%;background:#111' }) : null;
        const camNote = eyes ? h('div', { class: 'muted', 'data-head-camera-note': '' }, l10n('workbench.ui.head-camera-idle', 'A robot\'s head camera shows here while its simulation runs')) : null;
        if (eyes) {
            S.camTimer = setInterval(() => {
                const L = layoutNow();
                if (!S.latest || !L || !camCanvas.isConnected)
                    return;
                try {
                    const img = headCamera({ scene: scene0, layout: L, frame: S.latest.frame, person: eyes, channel: 'head-color' });
                    camCanvas.width = img.width;
                    camCanvas.height = img.height;
                    camCanvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength), img.width, img.height), 0, 0);
                    camNote.textContent = l10n('workbench.ui.head-camera-of', '{unit} · head camera · t = {t} s', { unit: eyes.id, t: (S.latest.t ?? 0).toFixed(1) });
                }
                catch (err) {
                    camNote.textContent = String(err.message ?? err);
                }
            }, 250);
        }
        // i18n-ignore: 'camera', 'terminal' and 'film' are the sections' glyph names (icons.js), not words
        runTab.append(...[status, ...(S.ops?.runSections ?? []), robotsEl, ...(eyes ? [section('camera', l10n('workbench.ui.head-camera-tab', 'Head camera'), null, h('div', { 'data-head-camera': eyes.id }, camCanvas, camNote))] : []), ...(viewsInPane ? [] : views), surroSection,
            section('terminal', l10n('workbench.ui.commands', 'Commands'), logCount, logEl, runInfo),
            readRoot ? section('film', l10n('workbench.ui.replay', 'Replay'), null, h('div', { class: 'ev-sim-replay toolbar' }, replayRun, replayPlay), scrub, replayNote) : null].filter(Boolean));
        main.append(...[showScene ? wrap : stage ? h('div', { class: 'ev-sim-stage-wrap' }, stage[0], stage[1]) : null, viewsInPane ? h('div', { class: 'ev-sim-views' }, ...views) : null].filter(Boolean));
        root.append(main);
        if (sceneWritable)
            refreshEdit();
        // An embed asks for the pane alone (`panels: false`, docs/embeds.md): its frame has no room for the tabs.
        const docked = ctx.surface?.setPanels && ctx.state?.panels !== false;
        if (docked)
            ctx.surface.setPanels([
                { id: 'world-tab', region: 'right', label: () => l10n('workbench.ui.design', 'Design'), icon: 'globe', order: 10, element: worldTab },
                { id: 'run-tab', region: 'right', label: () => l10n('workbench.ui.run', 'Run'), icon: 'history', order: 11, element: runTab },
                ...(S.agentsPanel ? [{ id: 'agents-tab', region: 'right', label: () => l10n('workbench.ui.agents-tab', 'Agents'), icon: 'bot', order: 12, element: S.agentsPanel.el }] : [])
            ]);
        // A blank scene is looked at from beside the point its first body goes to (aimPoint: 30 cm up).
        if (sceneView && !hasBodies)
            Object.assign(sceneView.state, { target: [0, 0, 300], distance: 2500 });
        setMode(S.mode);
        if (sceneView && cameraWritable)
            sceneView.setHandles(cameraHandles({ scene: sceneView, cameras: () => unitCameras(S.cameraUnits, cameraDef), preview: (uid, patch) => drawCameras(patchedUnits(S.cameraUnits, uid, patch)), commit: (uid, patch) => void writeCamera(uid, patch) }));
        // What a browser check reads (tests/workbench/browser_sim.mjs): the live scene, frame and layout. Not an API.
        Object.defineProperty(root, '__sim', { value: { scene: sceneView, latest: () => S.latest, layout: layoutNow, replaying: () => S.replay?.id ?? null, params: () => ({ ...values }), commands: () => S.log, robots: () => S.robots.map(r => ({ id: r.id, now: S.latest ? robotNow(r, S.latest.frame) : null })), policies: () => ({ on: S.policyOn, phases: S.phases ?? {}, predict: S.predict }),
                // An embed's scenario buttons (embed-page.js): replay a run of this world, play or pause it, back to live.
                replay: id => replay(id), playReplay: () => startReplayClock(), pauseReplay: () => stopReplayClock(), replayPlaying: () => !!S.replayClock } });
        await start();
        void listReplays();
        if (ctx.state?.autorun === true) {
            play();
            // Running on its own, it runs only while it can be seen: out of the viewport (a frame scrolled away on a
            // page) it pauses, and it goes on when it comes back. An observer's implicit root is the top page's viewport.
            S.seen = new IntersectionObserver(([e]) => {
                if (S.replay)
                    return;
                if (!e.isIntersecting && session.running) {
                    S.hiddenRun = true;
                    pause();
                }
                else if (e.isIntersecting && S.hiddenRun) {
                    S.hiddenRun = false;
                    play();
                }
                root.dataset.seen = String(e.isIntersecting);
            });
            S.seen.observe(canvas);
        }
        // For the checks that press on the view as a person does (tests/workbench/browser_sim_drag.mjs).
        root.__simView = { scene: sceneView, session };
        const onHide = () => session.closeNow(l10n('workbench.ui.page-closed', 'Page closed'));
        window.addEventListener('pagehide', onHide);
        return () => {
            S.disposed = true;
            touchHandler.dispose();
            S.seen?.disconnect();
            stopReplayClock();
            stopReplayFollow();
            window.removeEventListener('pagehide', onHide);
            cancelAnimationFrame(S.drawn);
            clearInterval(S.camTimer);
            S.agentsPanel?.detach();
            const closed = session.close(l10n('workbench.ui.simulation-closed', 'Simulation closed'));
            sceneView?.dispose();
            if (docked)
                ctx.surface.setPanels([]);
            return closed;
        };
}

/**
 * A guided calibration of a servo-bus unit (docs/devices.md § calibration: a guided calibration), for the SO-101 first:
 * a modal over the shell, opened from the calibrate button of a connected physical unit (its card in the world view,
 * its details in the devices app).
 *
 *   1. it says what it does, and on the person's confirm turns torque off on the unit (a safing verb: always allowed,
 *      recorded with the person's name before it is sent), so the arm goes limp and moves by hand;
 *   2. it shows the unit's model (the definition's meshes, posed by its links as the world view poses them) from the
 *      bus's fresh reads, about ten a second, the current joint lit, its raw value and a bar of its travel so far;
 *   3. joint by joint in the channel's order, two ends each, in the words of the joint's `semantics` (`left` / `right`,
 *      `closed` / `open`), else the way the definition's chain says the tip moves (pose.js tipWays), else "one end" and
 *      "the other end" (then its direction is not judged). Record takes the median of five fresh reads; back and redo
 *      go over a joint again;
 *   3a. identify by motion: in every step the modal watches every servo on the bus (a read reads each joint; the bus
 *      says which servo each is read from, `bus.ids()`). When the hand moves one servo clearly (calibration.js
 *      movedServo) and it is not the one the prompted joint is read from, it says so and offers that servo for the
 *      joint, the pair swapped so no servo is two joints (calibration.js assignServo). Accepted, the model, the bars and
 *      the ends read the joint from that servo at once. An optional identify step before the ends asks the hand to move
 *      each joint a little in turn and builds the whole map;
 *   4. a summary (each joint's servo, its ends, its zero, its travel, whether it counts the way its definition does), and Save,
 *      which writes the unit's `.calibration.tsx` through the code write-back (`save`, from the shell) and gives the
 *      bus the new calibration (devices.js calibrationBus adopt). Nothing is written to a servo's registers, but for
 *   4a. a joint whose travel crosses the seam (4095 → 0, `wraps`) on a bus that can write a servo's position offset:
 *      the summary offers to move the seam on that servo (the default), says it writes the servo's memory, and on the
 *      person's confirm writes the offset that puts the middle of the travel at the half turn (moveSeam), reads the
 *      joint again to check it moved by that much, and records the travel without `wraps` and with `offset`. Kept,
 *      the joint stays `wraps` (the software unwrap).
 *
 * The arithmetic is calibration.js measuredJoint; this module is the window around it.
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { SceneView } from './scene.js';
import { placedModels } from '../../domain/world/models.js';
import { linkTransforms, chainPoints, skeletonMarkers, tipWays } from '../../domain/world/pose.js';
import { measuredJoint, crossedSeam, seamOffset, median, movedServo, assignServo, stepsCorrection, invertMask, invertedAxes } from '../../domain/world/calibration.js';
import { settingsProposal } from '../../domain/world/protocols/grbl.js';

/** Fresh reads a second while the modal is open; Record takes the median of `SAMPLES` more. */
const HZ = 10, SAMPLES = 5;
const LIT = [1, .55, .12];

/**
 * The two ends of a joint, as a person is told to move it: { first, second, judged } (words), where `first` is the end
 * at the low end of the definition's range. `judged`: whether the words say which end is which, so a joint that counts
 * the other way is found (a joint with no words and no chain gets "one end" and "the other end").
 */
export function jointEnds(channel, joint, values = null) {
    const declared = joint.semantics ?? joint.ends;
    if (declared)
        return { first: declared.min, second: declared.max, judged: true, declared: true };
    const ways = channel.kinematics && values ? tipWays(channel.kinematics, values, channel.joints ?? []) : null;
    const w = ways?.joints.find(x => x.joint === joint.name);
    const words = way => way?.words?.length ? way.words.join(' and ') : null;
    if (w && words(w.toward.min) && words(w.toward.max))
        return { first: l10n('workbench.ui.calibrate-tip-goes', 'so the tip goes {words}', { words: words(w.toward.min) }), second: l10n('workbench.ui.calibrate-tip-goes', 'so the tip goes {words}', { words: words(w.toward.max) }), judged: true, declared: false };
    return { first: l10n('workbench.ui.calibrate-one-end', 'To one end'), second: l10n('workbench.ui.calibrate-other-end', 'To the other end'), judged: false, declared: false };
}

/**
 * Move the seam out of a wrapping joint's travel on its servo (step 4a): `m` the joint's measure ({ first, second,
 * result }), `id` its servo, `from` the joint name the bus reads that servo for. Reads the joint, writes the offset
 * (bus.setOffset, the person confirmed), reads it again and checks it moved by what was written (within `slack`
 * steps: the hand may rest on it). → { first, second, result }: the ends as the servo reads them now, and the result
 * with no `wraps` and with `offset`.
 */
export async function moveSeam({ bus, channel, joint, m, id, from, perTurn = 4096, slack = 40 }) {
    const plan = seamOffset(m.result, { first: m.first, second: m.second, perTurn });
    const before = (await bus.read())?.values?.[from];
    if (!Number.isFinite(before))
        throw Error(l10n('workbench.ui.calibrate-seam-no-read', 'Servo {id} did not answer a read; nothing was written', { id }));
    const w = await bus.setOffset(id, { by: plan.by });
    const delta = w.to - w.from, ends = plan.ends(delta);
    const after = (await bus.read())?.values?.[from], want = ((before - delta) % perTurn + perTurn) % perTurn;
    const off = Number.isFinite(after) ? Math.min(Math.abs(after - want), perTurn - Math.abs(after - want)) : Infinity;
    if (off > slack)
        throw Error(l10n('workbench.ui.calibrate-seam-check', 'Servo {id} reads {after} after the offset {to}, not about {want}: measure this joint again', { id, after: after ?? '—', to: w.to, want }));
    const next = measuredJoint(channel, joint.name, { first: ends.first, second: ends.second, crossed: false }, { perTurn });
    return { first: ends.first, second: ends.second, result: { ...next, ...(m.result.judged === false ? { reversed: false, judged: false } : {}), ...(Number.isInteger(m.result.id) ? { id: m.result.id } : {}), offset: w.to } };
}

/**
 * Open the modal. `unit`: the unit (deviceUnits'), `def`: its definition, `bus`: devices.js calibrationBus,
 * `meshes()`: the definition's model meshes as the world view loaded them (null while they load), `save(measured)`:
 * writes the calibration and gives it to the bus → { file } (the shell's code write-back).
 * → a promise that settles when the modal closes, with what `save` answered (null when nothing was saved).
 */
export function openCalibration({ unit, def, bus, meshes = () => null, save, disabled = {} }) {
    if (bus.format === 'gcode-chat')
        return openGcodeCalibration({ unit, def, bus, save });
    const channel = bus.channel, joints = channel.joints ?? [], perTurn = Number(channel.kinematics?.angle?.per_turn) || null;
    const st = { step: 'intro', i: 0, end: 'first', ends: {}, measured: {}, values: {}, seen: {}, error: null, busy: false, saved: null, readError: null, toggled: {} };
    /** Whether `name` is disabled as Save writes it (docs/devices.md § a disabled joint): the person's toggle, else the file's. */
    const isOff = name => st.toggled[name] ? st.toggled[name].disabled : name in disabled;
    // Servos: the definition's id of each joint, the one the bus reads it from now, and the map this calibration makes.
    const defIds = Object.fromEntries(joints.map(j => [j.name, j.id])), busIds = { ...defIds, ...(bus.ids?.() ?? {}) };
    Object.assign(st, { map: { ...busIds }, byId: {}, motion: {}, kept: {}, idI: 0 });
    /** Each servo's travel since the motion window opened (a new joint, an accepted servo, the next identify prompt). */
    const travel = (skip = []) => Object.fromEntries(Object.entries(st.motion).filter(([id]) => !skip.includes(Number(id))).map(([id, [lo, hi]]) => [id, hi - lo]));
    const resetMotion = () => { st.motion = {}; };
    /** The joints' values as this calibration maps them: each joint from its servo's read. */
    const remap = () => Object.fromEntries(joints.filter(j => Number.isFinite(st.byId[st.map[j.name]])).map(j => [j.name, st.byId[st.map[j.name]]]));
    /** A read as the bus answered it (by the joint it reads each servo for) → each servo's value. */
    const take = r => {
        for (const [n, v] of Object.entries(r?.values ?? {}))
            if (Number.isInteger(busIds[n]) && Number.isFinite(v)) {
                st.byId[busIds[n]] = v;
                const m = st.motion[busIds[n]];
                st.motion[busIds[n]] = m ? [Math.min(m[0], v), Math.max(m[1], v)] : [v, v];
            }
        st.values = { ...st.values, ...remap() };
    };
    /** The servo the hand moves now, when it is not the one the prompted joint is read from (and not one the person kept). */
    const suggested = () => {
        if (st.step !== 'measure')
            return null;
        const j = current(), id = movedServo(travel());
        return id !== null && id !== st.map[j.name] && st.kept[j.name] !== id ? id : null;
    };
    const jointOfServo = id => joints.find(x => st.map[x.name] === id)?.name ?? null;
    const defJointOfServo = id => joints.find(x => defIds[x.name] === id)?.name ?? null;
    const nextUnmeasured = () => joints.findIndex(x => !st.measured[x.name]?.result);
    /** Read `joint` from servo `id`: the pair swapped, what either had measured gone (its ends came from the other servo). */
    const useServo = (joint, id) => {
        const { map, swapped } = assignServo(st.map, joint, id);
        st.map = map;
        for (const n of [joint, swapped].filter(Boolean)) {
            delete st.measured[n];
            delete st.seen[n];
            delete st.ends[n];
        }
        st.values = { ...st.values, ...remap() };
        resetMotion();
    };
    const dlg = h('dialog', { class: 'calibrate', 'data-calibrate': unit.uid, 'aria-label': l10n('workbench.ui.calibrate-title', 'Calibrate {name}', { name: unit.name ?? unit.uid }) });
    const body = h('div', { class: 'calibrate-body' });
    const canvas = h('canvas', { class: 'calibrate-canvas', 'data-calibrate-view': '' });
    let scene = null, timer = null, reading = false, closed = false, fitted = false;
    let settle;
    const done = new Promise(r => { settle = r; });

    const close = () => {
        if (closed)
            return;
        closed = true;
        clearInterval(timer);
        scene?.dispose();
        dlg.close();
        dlg.remove();
        settle(st.saved);
    };
    dlg.addEventListener('cancel', e => { e.preventDefault(); close(); });

    const jointAt = i => joints[i];
    const current = () => jointAt(st.i);
    const endsOf = j => st.ends[j.name] ??= jointEnds(channel, j, Object.keys(st.values).length ? st.values : Object.fromEntries(joints.map(x => [x.name, x.home])));

    /** One fresh read of every joint: the model, the raw value, the travel so far. */
    const tick = async () => {
        if (reading || closed || st.busy)
            return;
        reading = true;
        try {
            const r = await bus.read(), was = suggested();
            take(r);
            st.readError = r?.missing?.length ? l10n('workbench.ui.calibrate-no-answer', 'No answer from {joints}', { joints: r.missing.join(', ') }) : null;
            for (const [n, v] of Object.entries(remap()))
                st.seen[n] = st.seen[n] ? [Math.min(st.seen[n][0], v), Math.max(st.seen[n][1], v)] : [v, v];
            trail(remap());
            if (st.step === 'identify')
                identifyTick();
            else if (!st.busy && suggested() !== was)
                draw();
        }
        catch (e) {
            st.readError = e.message;
        }
        finally {
            reading = false;
        }
        if (!closed)
            paintLive();
    };
    /**
     * Identify: the servo the hand moves (none an earlier joint took) is the prompted joint's. It is held as found until
     * the person says the joint is done, so a hand still moving the last joint never assigns the next one.
     */
    const identifyTick = () => {
        const j = joints[st.idI];
        if (!j || st.found != null)
            return;
        const taken = joints.slice(0, st.idI).map(x => st.map[x.name]), id = movedServo(travel(taken));
        if (id === null)
            return;
        st.found = id;
        draw();
    };
    /** The person's go: the found servo becomes the joint's (or the joint keeps its servo), then the next joint. */
    const nextIdentify = (keep = false) => {
        if (!keep && st.found != null)
            st.map = assignServo(st.map, joints[st.idI].name, st.found).map;
        st.found = null;
        st.idI += 1;
        resetMotion();
        if (st.idI >= joints.length)
            toMeasure();
        else
            draw();
    };
    /** A joint that cannot be found (a broken servo): it keeps its servo, and the ends pass skips it too. */
    const skipIdentify = () => {
        const j = joints[st.idI], id = st.map[j.name];
        st.measured[j.name] = { result: { name: j.name, skipped: true, ...(id !== defIds[j.name] ? { id } : {}) } };
        nextIdentify(true);
    };
    const toMeasure = () => {
        if (st.step === 'identify' && st.found != null)
            st.map = assignServo(st.map, joints[st.idI].name, st.found).map;
        st.found = null;
        const next = nextUnmeasured();
        st.step = next >= 0 ? 'measure' : 'summary';
        st.i = Math.max(0, next);
        st.end = 'first';
        st.values = { ...st.values, ...remap() };
        st.seen = {};
        resetMotion();
        draw();
    };

    /**
     * Framed once, on the unit's whole reach and not on its first pose: a fit to one pose loses the arm out of the view
     * as soon as the hand swings it (the pan from one end to the other). Looks at the base from far enough to see a
     * sphere of the furthest point the model reaches now.
     */
    const frameReach = () => {
        if (fitted)
            return;
        let r = 0;
        for (const { bounds: b } of scene.items ?? [])
            for (const x of [b.min[0], b.max[0]])
                for (const y of [b.min[1], b.max[1]])
                    for (const z of [b.min[2], b.max[2]])
                        r = Math.max(r, Math.hypot(x, y, z));
        if (!(r > 0))
            return;
        fitted = true;
        scene.state.target = [0, 0, r * .4];
        scene.state.distance = Math.max(30, r * 2.8);
        scene.draw();
    };
    /** The unit's model at the values read now, the current joint lit; the chain drawn when the model has not loaded. */
    const paintView = () => {
        if (!scene)
            return;
        const j = st.step === 'measure' ? current() : null;
        const lit = j ? (def.links ?? []).filter(l => l.joint?.channel === channel.id && l.joint?.name === j.name).map(l => l.node) : [];
        const m = meshes();
        if (m && Array.isArray(def.links)) {
            let nodes = null;
            try {
                nodes = linkTransforms(def.links, { [channel.id]: st.values }, [channel]).nodes;
            }
            catch { /* a definition whose links do not check is drawn as its model is */ }
            const entry = { uid: unit.uid, device: def.id, deviceAddress: def.id, position: [0, 0, 0], rotation: 0 };
            const placed = placedModels([entry], { devices: { [def.id]: def }, assets: new Map([[def.id, m]]), poses: new Map([[unit.uid, { nodes, glow: new Map(lit.map(n => [n, LIT])) }]]) });
            scene.setMeshes(placed);
            frameReach();
            scene.setOverlay([]);
        }
        else if (channel.kinematics) {
            const points = chainPoints(channel.kinematics, st.values, joints);
            if (points) {
                scene.setMeshes(skeletonMarkers(points, unit.uid));
                frameReach();
            }
        }
    };

    /** The bar of a joint's travel: its declared range, what it has moved through, where it is, the ends recorded. */
    const travelBar = j => {
        const v = st.values[j.name], seen = st.seen[j.name], m = st.measured[j.name] ?? {};
        const lo = perTurn ? 0 : Math.min(j.min, seen?.[0] ?? j.min), hi = perTurn ? perTurn - 1 : Math.max(j.max, seen?.[1] ?? j.max);
        const at = x => `${Math.max(0, Math.min(100, (x - lo) / (hi - lo || 1) * 100))}%`;
        const band = (a, b, cls) => h('span', { class: cls, style: { left: at(a), width: `calc(${at(b)} - ${at(a)})` } });
        return h('div', { class: 'calibrate-bar', 'data-calibrate-bar': j.name, title: l10n('workbench.ui.calibrate-bar-title', 'Declared range {min}..{max}; moved through {seen}', { min: j.min, max: j.max, seen: seen ? `${seen[0]}..${seen[1]}` : '—' }) },
            band(j.min, j.max, 'calibrate-bar-declared'),
            seen ? band(seen[0], seen[1], 'calibrate-bar-seen') : null,
            ...['first', 'second'].filter(k => Number.isFinite(m[k])).map(k => h('span', { class: 'calibrate-bar-end', 'data-end': k, style: { left: at(m[k]) } })),
            Number.isFinite(v) ? h('span', { class: 'calibrate-bar-now', style: { left: at(v) } }) : null);
    };

    // The live parts are painted in place ten times a second; the rest is drawn once per step.
    const raw = h('output', { class: 'calibrate-raw', 'data-calibrate-raw': '' });
    const barSlot = h('div', {});
    const servoList = h('ol', { class: 'calibrate-servo-list', 'data-calibrate-servos': '' });
    const readLine = h('p', { class: 'calibrate-read muted', role: 'status' });
    const paintLive = () => {
        if (st.step === 'identify') {
            // No model here: until each joint's servo is known, a pose drawn from the reads would move the wrong links.
            servoList.replaceChildren(...Object.keys(st.byId).map(Number).sort((a, b) => a - b).map(id => {
                const t = st.motion[id] ? st.motion[id][1] - st.motion[id][0] : 0, owner = joints.find(x => st.map[x.name] === id && joints.indexOf(x) < st.idI);
                return h('li', { 'data-servo': String(id), class: (st.found === id ? 'found' : '') + (owner ? ' taken' : '') },
                    h('span', {}, l10n('workbench.ui.calibrate-servo-n', 'Servo {id}', { id })),
                    h('span', { class: 'calibrate-servo-motion', style: { width: `${Math.min(100, t / 4)}%` } }),
                    h('span', { class: 'muted' }, owner ? owner.name.replace(/_/g, ' ') : String(t)));
            }));
            readLine.textContent = st.readError ?? '';
            return;
        }
        const j = st.step === 'measure' ? current() : null;
        if (j) {
            const v = st.values[j.name];
            raw.textContent = Number.isFinite(v) ? String(v) : '—';
            barSlot.replaceChildren(travelBar(j));
        }
        readLine.textContent = st.readError ?? '';
        paintView();
    };

    /**
     * The current joint's reads from its first end on (oldest first): crossedSeam says from them whether the hand took
     * it through the seam (4095 → 0) on its way to the second end.
     */
    const trail = values => {
        const j = st.step === 'measure' ? current() : null, m = j && st.measured[j.name];
        if (m && Number.isFinite(m.first) && !Number.isFinite(m.second) && Number.isFinite(values?.[j.name]))
            (m.trail ??= [m.first]).push(values[j.name]);
    };
    /** Record one end: the median of SAMPLES fresh reads of the current joint. A pair too close is refused. */
    const record = async () => {
        const j = current();
        st.busy = true;
        st.error = null;
        draw();
        try {
            const reads = [];
            const id = st.map[j.name], from = Object.keys(busIds).find(n => busIds[n] === id);
            for (let k = 0; k < SAMPLES; k++) {
                const r = await bus.read();
                if (Number.isFinite(r?.values?.[from]))
                    reads.push(r.values[from]);
                take(r);
            }
            if (reads.length < SAMPLES)
                throw Error(l10n('workbench.ui.calibrate-not-read', '{joint} did not answer every read ({count} of {total}): check its cable, then record again', { joint: `${j.name} (servo ${id})`, count: reads.length, total: SAMPLES }));
            const m = st.measured[j.name] = { ...(st.measured[j.name] ?? {}), [st.end]: Math.round(median(reads)) };
            if (st.end === 'first') {
                st.end = 'second';
                m.trail = [m.first];
            }
            else {
                try {
                    m.result = measuredJoint(channel, j.name, { first: m.first, second: m.second, crossed: crossedSeam([...(m.trail ?? []), m.second], perTurn ?? undefined) });
                    if (!endsOf(j).judged)
                        m.result = { ...m.result, reversed: false, judged: false };
                    // On this unit the joint is on another servo than its definition says: the calibration names it.
                    if (id !== defIds[j.name])
                        m.result = { ...m.result, id };
                }
                catch (e) {
                    delete m.second;
                    m.trail = [m.first];
                    throw e;
                }
                const next = nextUnmeasured();
                if (next >= 0) {
                    st.i = next;
                    st.end = 'first';
                    resetMotion();
                }
                else
                    st.step = 'summary';
            }
        }
        catch (e) {
            st.error = e.message;
        }
        finally {
            st.busy = false;
            draw();
        }
    };
    /**
     * Skip the current joint: a servo that does not answer or does not move (a broken one) leaves the calibration
     * unmeasured for that joint, which keeps its definition's range and zero; every other joint is still measured.
     */
    const skip = () => {
        const j = current();
        st.error = null;
        // Its servo stays mapped: a pair swapped on this unit must not leave two joints on one servo.
        const id = st.map[j.name];
        st.measured[j.name] = { result: { name: j.name, skipped: true, ...(id !== defIds[j.name] ? { id } : {}) } };
        const next = nextUnmeasured();
        if (next >= 0) {
            st.i = next;
            st.end = 'first';
            resetMotion();
        }
        else
            st.step = 'summary';
        draw();
    };
    const back = () => {
        st.error = null;
        if (st.end === 'second')
            st.end = 'first';
        else if (st.i > 0) {
            st.i -= 1;
            st.end = 'second';
            delete st.measured[current().name].result;
        }
        draw();
    };
    const redo = () => {
        st.error = null;
        resetMotion();
        delete st.measured[current().name];
        delete st.seen[current().name];
        st.end = 'first';
        draw();
    };
    /** Accept the servo the hand moved for the prompted joint (the pair swapped); the joint's ends are read again. */
    const acceptServo = id => {
        st.error = null;
        useServo(current().name, id);
        st.i = nextUnmeasured();
        st.end = 'first';
        draw();
    };
    const keepServo = id => {
        st.kept[current().name] = id;
        resetMotion();
        draw();
    };
    const start = async (identify = false) => {
        st.busy = true;
        draw();
        const r = await bus.torqueOff().catch(e => ({ error: e.message }));
        st.busy = false;
        if (r?.error) {
            st.error = r.error;
            draw();
            return;
        }
        st.step = identify ? 'identify' : 'measure';
        resetMotion();
        draw();
        scene ??= new SceneView(canvas, { backdrop: 'studio', walls: false, caption: false });
        timer = setInterval(() => void tick(), 1000 / HZ);
        void tick();
    };
    const doSave = async () => {
        st.busy = true;
        st.error = null;
        draw();
        try {
            st.saved = await save(joints.map(j => st.measured[j.name].result).filter(r => r && (!r.skipped || Number.isInteger(r.id))).map(r => r.skipped ? { name: r.name, id: r.id } : r), st.toggled);
            st.step = 'saved';
            clearInterval(timer);
        }
        catch (e) {
            st.error = e.message;
        }
        finally {
            st.busy = false;
            draw();
        }
    };

    /** Step 4a: the joints whose travel crosses the seam, on a bus that can move it, and that the person has not kept. */
    st.seam = {};
    const seamJoints = () => typeof bus.setOffset === 'function' ? joints.filter(j => st.measured[j.name]?.result?.wraps && st.seam[j.name] !== 'kept') : [];
    const writeSeam = async (j) => {
        st.busy = true;
        st.error = null;
        draw();
        try {
            const id = st.map[j.name], from = Object.keys(busIds).find(n => busIds[n] === id);
            const m = st.measured[j.name];
            Object.assign(m, await moveSeam({ bus, channel, joint: j, m, id, from, perTurn: perTurn ?? 4096 }));
            delete m.trail;
            delete st.seam[j.name];
        }
        catch (e) {
            st.error = e.message;
        }
        finally {
            st.busy = false;
            draw();
        }
    };
    const seamOffer = () => seamJoints().map(j => {
        const id = st.map[j.name], asking = st.seam[j.name] === 'confirm';
        return h('div', { class: 'calibrate-suggest', 'data-calibrate-seam': j.name },
            h('p', {}, asking
                ? l10n('workbench.ui.calibrate-seam-confirm', 'This writes servo {id}\'s memory (its position offset), so its 4095 → 0 seam leaves the travel of {joint}. Torque stays off. Write it?', { id, joint: j.name.replace(/_/g, ' ') })
                : l10n('workbench.ui.calibrate-seam-offer', '{joint} crosses the 4095 → 0 seam. Move the seam on servo {id}: it writes the servo\'s memory once, and the joint then turns without crossing it.', { id, joint: j.name.replace(/_/g, ' ') })),
            h('div', { class: 'calibrate-actions' },
                asking
                    ? button([icon('check-mark', 14), l10n('workbench.ui.calibrate-seam-write', 'Write servo {id}', { id })], () => void writeSeam(j), { class: 'primary', disabled: st.busy, 'data-calibrate-seam-write': j.name })
                    : button(l10n('workbench.ui.calibrate-seam-move', 'Move the seam on servo {id}', { id }), () => { st.seam[j.name] = 'confirm'; draw(); }, { class: 'primary', disabled: st.busy, 'data-calibrate-seam-move': j.name }),
                button(l10n('workbench.ui.calibrate-seam-keep', 'Keep it (unwrap in software)'), () => { st.seam[j.name] = 'kept'; draw(); }, { disabled: st.busy, 'data-calibrate-seam-keep': j.name })));
    });
    const deg = rad => `${(rad * 180 / Math.PI).toFixed(1)}°`;
    const steps = () => h('ol', { class: 'calibrate-joints', 'aria-label': l10n('workbench.ui.calibrate-joints', 'Joints') }, joints.map((j, i) => h('li', { 'data-joint': j.name, 'data-state': st.measured[j.name]?.result ? 'done' : i === st.i && st.step === 'measure' ? 'current' : 'pending', 'aria-current': i === st.i && st.step === 'measure' ? 'step' : null },
        icon(st.measured[j.name]?.result ? 'check-mark' : 'dot', 12), h('span', {}, j.name.replace(/_/g, ' ')))));
    const errorLine = () => st.error ? h('p', { class: 'calibrate-error', role: 'alert', 'data-calibrate-error': '' }, st.error) : null;

    const draw = () => {
        if (closed)
            return;
        dlg.dataset.calibrateStep = st.step;
        let content;
        if (st.step === 'intro') {
            content = h('div', { class: 'calibrate-intro' },
                h('p', {}, l10n('workbench.ui.calibrate-intro', 'This measures each joint of {name} from one end of its travel to the other, then writes the unit\'s calibration file. Sim control and the digital twin line up with the real arm through it.', { name: unit.name ?? unit.uid })),
                // i18n-ignore: a physical-safety message, word for word in ASD-STE100 English (docs/regions.md § labels)
                h('p', { class: 'calibrate-warn', 'data-calibrate-warn': '' }, icon('zap', 14), 'WARNING: Torque goes off on all joints. The arm becomes limp and can fall. Hold the arm before you continue.'),
                errorLine(),
                h('div', { class: 'calibrate-actions' },
                    button(l10n('workbench.ui.calibrate-start', 'Torque off and start'), () => void start(), { class: 'danger', disabled: st.busy, 'data-calibrate-start': '' }),
                    button(l10n('workbench.ui.calibrate-start-identify', 'Torque off, find each joint\'s servo first'), () => void start(true), { class: 'danger', disabled: st.busy, 'data-calibrate-identify': '', title: l10n('workbench.ui.calibrate-identify-title', 'Move each joint a little in turn: the bus says which servo it is') }),
                    button(l10n('workbench.ui.cancel', 'Cancel'), close, { 'data-calibrate-cancel': '' })));
        }
        else if (st.step === 'identify') {
            const j = joints[st.idI];
            dlg.dataset.calibrateJoint = j.name;
            const last = st.idI === joints.length - 1, found = st.found;
            content = h('div', { class: 'calibrate-measure' },
                h('div', { class: 'calibrate-stage calibrate-servos' }, h('p', { class: 'muted' }, l10n('workbench.ui.calibrate-servos-moving', 'How far each servo moved since this joint\'s prompt')), servoList, readLine),
                h('div', { class: 'calibrate-side' },
                    h('ol', { class: 'calibrate-joints', 'aria-label': l10n('workbench.ui.calibrate-joints', 'Joints') }, joints.map((x, i) => h('li', { 'data-joint': x.name, 'data-servo': String(st.map[x.name]), 'data-state': i < st.idI ? 'done' : i === st.idI ? 'current' : 'pending' },
                        icon(i < st.idI ? 'check-mark' : 'dot', 12), h('span', {}, l10n('workbench.ui.calibrate-joint-servo', '{joint}: servo {id}', { joint: x.name.replace(/_/g, ' '), id: st.map[x.name] }))))),
                    h('div', { class: 'calibrate-prompt', 'data-calibrate-prompt': '' },
                        h('div', { class: 'calibrate-count muted' }, l10n('workbench.ui.calibrate-identify-of', 'Find the servos · joint {n} of {total}', { n: st.idI + 1, total: joints.length })),
                        h('strong', {}, l10n('workbench.ui.calibrate-identify-move', 'Move {joint} a little. Keep the other joints still.', { joint: j.name.replace(/_/g, ' ') })),
                        found != null ? h('p', { 'data-calibrate-identify-found': String(found) }, l10n('workbench.ui.calibrate-identify-found', 'Found: {joint} is servo {id}. Stop moving it, then go on.', { joint: j.name.replace(/_/g, ' '), id: found }))
                            : h('p', { class: 'muted' }, l10n('workbench.ui.calibrate-identify-waiting', 'Waiting for one servo to move…'))),
                    errorLine(),
                    h('div', { class: 'calibrate-actions' },
                        found != null ? button(l10n('workbench.ui.calibrate-identify-again', 'Detect again'), () => { st.found = null; resetMotion(); draw(); }, { 'data-calibrate-identify-again': '' }) : null,
                        button([icon('fast-forward', 14), l10n('workbench.ui.calibrate-skip', 'Skip joint')], () => { skipIdentify(); }, { 'data-calibrate-identify-skip': '', title: l10n('workbench.ui.calibrate-identify-skip-title', 'Move on: {joint} keeps servo {id}, and its ends are not measured (a broken servo)', { joint: j.name.replace(/_/g, ' '), id: st.map[j.name] }) }),
                        found != null ? button(last ? l10n('workbench.ui.calibrate-identify-done', 'Measure the ends') : l10n('workbench.ui.calibrate-identify-next', 'Next joint'), () => last ? toMeasure() : nextIdentify(), { class: 'primary', 'data-calibrate-identify-next': '' })
                            : button(l10n('workbench.ui.calibrate-identify-done', 'Measure the ends'), toMeasure, { 'data-calibrate-identify-done': '' }))));
            paintLive();
        }
        else if (st.step === 'measure') {
            const j = current(), ends = endsOf(j), word = ends[st.end], other = suggested();
            const said = other !== null && defJointOfServo(other) && defJointOfServo(other) !== j.name ? l10n('workbench.ui.calibrate-servo-def', 'The definition calls servo {id} {other}.', { id: other, other: defJointOfServo(other).replace(/_/g, ' ') }) : '';
            const suggestion = other === null ? null : h('div', { class: 'calibrate-suggest', role: 'alert', 'data-calibrate-servo-suggest': String(other) },
                h('p', {}, l10n('workbench.ui.calibrate-servo-moved', 'You moved servo {id}. {said} Use servo {id} as {joint}?', { id: other, joint: j.name.replace(/_/g, ' '), said })),
                jointOfServo(other) ? h('p', { class: 'muted' }, l10n('workbench.ui.calibrate-servo-swap', 'One servo is one joint: {other} then reads servo {id}.', { other: jointOfServo(other).replace(/_/g, ' '), id: st.map[j.name] })) : null,
                h('div', { class: 'calibrate-actions' },
                    button(l10n('workbench.ui.calibrate-servo-accept', 'Use servo {id}', { id: other }), () => acceptServo(other), { class: 'primary', 'data-calibrate-servo-accept': '' }),
                    button(l10n('workbench.ui.calibrate-servo-keep', 'Keep servo {id}', { id: st.map[j.name] }), () => keepServo(other), { 'data-calibrate-servo-keep': '' })));
            dlg.dataset.calibrateServo = String(st.map[j.name]);
            dlg.dataset.calibrateJoint = j.name;
            dlg.dataset.calibrateEnd = st.end;
            content = h('div', { class: 'calibrate-measure' },
                h('div', { class: 'calibrate-stage' }, canvas, readLine),
                h('div', { class: 'calibrate-side' }, steps(),
                    h('div', { class: 'calibrate-prompt', 'data-calibrate-prompt': '' },
                        h('div', { class: 'calibrate-count muted' }, l10n('workbench.ui.calibrate-joint-of', 'Joint {n} of {total} · end {end} of 2', { n: st.i + 1, total: joints.length, end: st.end === 'first' ? 1 : 2 })),
                        h('strong', {}, l10n('workbench.ui.calibrate-move', 'Move {joint} all the way {end}.', { joint: j.name.replace(/_/g, ' '), end: word })),
                        h('div', { class: 'calibrate-count muted', 'data-calibrate-servo': String(st.map[j.name]) }, st.map[j.name] === defIds[j.name] ? l10n('workbench.ui.calibrate-servo-is', 'Servo {id}', { id: st.map[j.name] }) : l10n('workbench.ui.calibrate-servo-not-def', 'Servo {id} (the definition says {def})', { id: st.map[j.name], def: defIds[j.name] })),
                        h('div', { class: 'calibrate-now' }, h('span', { class: 'muted' }, l10n('workbench.ui.calibrate-raw', 'Raw')), raw),
                        barSlot,
                        ends.judged ? null : h('p', { class: 'muted' }, l10n('workbench.ui.calibrate-not-judged', 'Its definition says no words for its ends, so its direction is not checked'))),
                    suggestion,
                    errorLine(),
                    h('div', { class: 'calibrate-actions' },
                        button([icon('check-mark', 14), l10n('workbench.ui.calibrate-record', 'Record')], () => void record(), { class: 'primary', disabled: st.busy, 'data-calibrate-record': '', title: l10n('workbench.ui.calibrate-record-title', 'The median of {count} fresh reads', { count: SAMPLES }) }),
                        button(icon('arrow-left', 14), back, { class: 'icon-act', disabled: st.busy || (st.i === 0 && st.end === 'first'), title: l10n('workbench.ui.calibrate-back', 'Back one end'), 'aria-label': l10n('workbench.ui.calibrate-back', 'Back one end'), 'data-calibrate-back': '' }),
                        button([icon('fast-forward', 14), l10n('workbench.ui.calibrate-skip', 'Skip joint')], skip, { disabled: st.busy, 'data-calibrate-skip': '', title: l10n('workbench.ui.calibrate-skip-title', 'Move on without measuring this joint: it keeps its definition\'s range and zero') }),
                        button(icon('undo', 14), redo, { class: 'icon-act', disabled: st.busy, title: l10n('workbench.ui.calibrate-redo', 'Measure this joint again'), 'aria-label': l10n('workbench.ui.calibrate-redo', 'Measure this joint again'), 'data-calibrate-redo': '' }))));
            paintLive();
        }
        else {
            // Disable or enable a joint (pinned at its newest read, else where the file pins it): Save writes it.
            const flip = j => {
                const off = isOff(j.name), at = Number.isInteger(st.values[j.name]) ? st.values[j.name] : disabled[j.name] ?? null;
                st.toggled[j.name] = off ? { disabled: false } : { disabled: true, at };
                draw();
            };
            const offButton = j => st.step === 'saved' ? null : button(icon(isOff(j.name) ? 'play' : 'pause', 14), () => flip(j), {
                class: 'icon-act quiet', disabled: st.busy, 'data-calibrate-toggle': j.name,
                title: isOff(j.name) ? l10n('workbench.ui.calibrate-joint-enable', 'Enable {joint}: Save writes it into the calibration, and its servo is read, armed and commanded again', { joint: j.name.replace(/_/g, ' ') })
                    : l10n('workbench.ui.calibrate-joint-disable', 'Disable {joint}: Save writes it pinned at its last reading, and its servo is never read, armed or commanded', { joint: j.name.replace(/_/g, ' ') }),
                'aria-label': isOff(j.name) ? l10n('workbench.ui.joint-enable', 'Enable {joint}', { joint: j.name }) : l10n('workbench.ui.joint-disable', 'Disable {joint}', { joint: j.name }),
            });
            const rows = joints.map(j => {
                const r = st.measured[j.name]?.result, m = st.measured[j.name];
                if (isOff(j.name)) {
                    const at = st.toggled[j.name]?.at ?? disabled[j.name] ?? null;
                    return h('tr', { 'data-joint': j.name, 'data-disabled': '', class: 'muted' }, h('td', {}, j.name.replace(/_/g, ' ')),
                        h('td', { colspan: 6 }, l10n('workbench.ui.joint-disabled-pinned', 'Disabled · pinned at {at}', { at: at ?? l10n('workbench.ui.joint-its-home', 'Its home') })), h('td', {}, offButton(j)));
                }
                if (r?.skipped)
                    return h('tr', { 'data-joint': j.name, 'data-skipped': 'true' }, h('td', {}, j.name.replace(/_/g, ' ')),
                        h('td', { colspan: 6, class: 'muted' }, l10n('workbench.ui.calibrate-skipped', 'Skipped: not measured; it keeps its definition\'s range and zero')), h('td', {}, offButton(j)));
                const dir = r.judged === false ? l10n('workbench.ui.calibrate-dir-unknown', 'Not checked') : r.reversed ? l10n('workbench.ui.calibrate-dir-reversed', 'Reversed') : l10n('workbench.ui.calibrate-dir-matches', 'Matches');
                const id = st.map[j.name];
                return h('tr', { 'data-joint': j.name, 'data-reversed': String(!!r.reversed), 'data-servo': String(id) },
                    h('td', {}, j.name.replace(/_/g, ' ')), h('td', { class: id === defIds[j.name] ? 'num' : 'num calibrate-reversed' }, id === defIds[j.name] ? String(id) : l10n('workbench.ui.calibrate-servo-was', '{id} (definition {def})', { id, def: defIds[j.name] })), h('td', { class: 'num' }, String(m.first)), h('td', { class: 'num' }, String(m.second)),
                    h('td', { class: 'num' }, Number.isFinite(r.zero) ? l10n('workbench.ui.zero-rad-deg', '{zero} rad ({deg})', { zero: r.zero, deg: deg(r.zero) }) : '—'), h('td', { class: 'num', ...(r.wraps ? { 'data-wraps': '' } : {}) }, r.wraps ? l10n('workbench.ui.calibrate-travel-through-zero', '{min}..{max} through 0', { min: r.min, max: r.max }) : `${r.min}..${r.max}`),
                    h('td', { class: r.reversed ? 'calibrate-reversed' : '' }, dir), h('td', {}, offButton(j)));
            });
            content = h('div', { class: 'calibrate-summary' },
                h('table', { class: 'calibrate-table', 'data-calibrate-summary': '' },
                    h('thead', {}, h('tr', {}, [l10n('workbench.ui.calibrate-col-joint', 'Joint'), l10n('workbench.ui.calibrate-col-servo', 'Servo'), l10n('workbench.ui.calibrate-col-first', 'End 1'), l10n('workbench.ui.calibrate-col-second', 'End 2'), l10n('workbench.ui.calibrate-col-zero', 'Zero'), l10n('workbench.ui.calibrate-col-range', 'Range'), l10n('workbench.ui.calibrate-col-direction', 'Direction'), ''].map(s => h('th', {}, s)))),
                    h('tbody', {}, rows)),
                st.step === 'saved' ? null : seamOffer(),
                st.step === 'saved'
                    ? h('p', { class: 'calibrate-saved', 'data-calibrate-saved': st.saved?.file ?? '' }, l10n('workbench.ui.calibrate-saved', 'Saved to {file}. The bus takes it now; nothing moved. Torque stays off: arm the unit to move it again.', { file: st.saved?.file ?? '' }))
                    : h('p', { class: 'muted' }, l10n('workbench.ui.calibrate-summary-note', 'Save writes these into the unit\'s calibration file. A joint\'s range is then its measured travel, and goals stay inside it.')),
                errorLine(),
                h('div', { class: 'calibrate-actions' }, st.step === 'saved'
                    ? button(l10n('workbench.ui.close', 'Close'), close, { class: 'primary', 'data-calibrate-close': '' })
                    : [button([icon('save', 14), l10n('workbench.ui.save', 'Save')], () => void doSave(), { class: seamJoints().length ? '' : 'primary', disabled: st.busy, 'data-calibrate-save': '' }),
                        button(icon('arrow-left', 14), () => { st.step = 'measure'; st.i = joints.length - 1; st.end = 'second'; delete st.measured[current().name].result; draw(); }, { class: 'icon-act', title: l10n('workbench.ui.calibrate-back', 'Back one end'), 'aria-label': l10n('workbench.ui.calibrate-back', 'Back one end') })]));
        }
        body.replaceChildren(content);
    };

    dlg.append(h('header', { class: 'calibrate-head' }, icon('crosshair', 16), h('strong', {}, l10n('workbench.ui.calibrate-title', 'Calibrate {name}', { name: unit.name ?? unit.uid })),
        h('span', { class: 'badge warn' }, l10n('workbench.ui.physical-real-hardware-2', 'Physical · real hardware')), h('span', { class: 'calibrate-gap' }),
        button(icon('x', 14), close, { class: 'icon-act quiet', title: l10n('workbench.ui.close', 'Close'), 'aria-label': l10n('workbench.ui.close', 'Close'), 'data-calibrate-x': '' })), body);
    document.body.append(dlg);
    draw();
    dlg.showModal();
    return done;
}

const AXES = ['x', 'y', 'z'], STEPS = [0.1, 1, 10];
/**
 * A guided calibration of a G-code machine (GRBL first; docs/devices.md § a guided calibration of a G-code machine), in
 * the same modal: openCalibration takes this path for a `gcode-chat` channel. Each step waits for the person's Next;
 * every line it sends is the person's, recorded before its bytes go (devices.js gcodeCalibrationBus), and nothing is
 * sent on its own. The live position (the driver's `?` reports) and feed hold stay on top through every step.
 *
 *   settings: `$$` read, the settings check (grbl.js settingsProposal: soft limits, travel from the definition), each
 *     proposed `$` write sent only on its own confirm;
 *   home: `$H` when $22=1; else GRBL has no machine zero but power-on, so the work zero is the only zero (said so);
 *   axes: per axis a jog of a person-chosen distance, the travel the person measured with a ruler, the corrected steps
 *     per mm (calibration.js stepsCorrection) offered as a confirmed `$10n` write, and whether it moved the way the
 *     arrow said (no flips its bit of $3, offered as a confirmed write);
 *   work zero: jog to the stock's corner, touch off Z with a sheet of paper, `G10 L20 P1 X0 Y0 Z0` confirmed;
 *   summary and Save: the unit's `.calibration.tsx` (calibration.js gcodeCalibration) through the code write-back.
 */
export function openGcodeCalibration({ unit, def, bus, save }) {
    const travel = def?.process?.mill?.travel_mm ?? null;
    const st = { step: 'settings', settings: null, proposals: [], written: [], error: null, busy: false, size: 1, axis: 'x', jog: 10, axes: {}, zeroed: null, saved: null, homed: false };
    const dlg = h('dialog', { class: 'calibrate', 'data-calibrate': unit.uid, 'data-calibrate-format': 'gcode-chat', 'aria-label': l10n('workbench.ui.calibrate-title', 'Calibrate {name}', { name: unit.name ?? unit.uid }) });
    const body = h('div', { class: 'calibrate-body' });
    const pos = h('div', { class: 'calibrate-position', 'data-calibrate-position': '' });
    let closed = false, settle;
    const done = new Promise(r => { settle = r; });
    const close = () => {
        if (closed)
            return;
        closed = true;
        clearInterval(timer);
        dlg.close();
        dlg.remove();
        settle(st.saved);
    };
    dlg.addEventListener('cancel', e => { e.preventDefault(); close(); });
    const fmt = v => Number.isFinite(v) ? v.toFixed(3) : '—';
    /** The driver's newest `?` report, large: it polls the controller; this repaints five times a second. */
    const paintPos = () => {
        const s = bus.status();
        pos.replaceChildren(
            h('span', { class: 'calibrate-state', 'data-calibrate-state': s?.status ?? 'unknown' }, s?.status ?? l10n('workbench.ui.calibrate-no-report', 'No report yet')),
            ...[['MPos', s?.mpos], ['WPos', s?.wpos]].map(([k, v]) => h('div', { class: 'calibrate-pos-row', [`data-calibrate-${k.toLowerCase()}`]: v ? v.map(fmt).join(',') : '' }, h('span', { class: 'muted' }, k),
                ...AXES.map((a, i) => h('strong', { class: 'num calibrate-pos-big' }, `${a.toUpperCase()} ${fmt(v?.[i])}`)))));
    };
    const timer = setInterval(paintPos, 200);
    /** One act of the person's: busy while it runs, its error shown. */
    const act = async (fn) => {
        st.busy = true;
        st.error = null;
        draw();
        try {
            return await fn();
        }
        catch (e) {
            st.error = e.message;
            return null;
        }
        finally {
            st.busy = false;
            draw();
        }
    };
    const why = l10n('workbench.ui.calibrate-why-gcode', 'A guided calibration');
    /** One `$` write the person confirmed: recorded, sent, and refused when the controller answers an error. */
    const writeSetting = command => act(async () => {
        const replies = await bus.send(command, why);
        if (replies.some(r => /^error/i.test(r)))
            throw Error(l10n('workbench.ui.calibrate-setting-refused', 'The controller refused {command}: {reply}', { command, reply: replies.join(' ') }));
        st.written.push(command);
        // The admission gate forgets the place on any settings write: the head must be homed or declared again.
        st.homed = false;
        const m = /^\$(\d+)=(.*)$/.exec(command);
        if (m && st.settings)
            st.settings[Number(m[1])] = Number(m[2]);
        st.proposals = st.proposals.filter(p => p.command !== command);
        return true;
    });
    const readSettings = () => act(async () => {
        st.settings = await bus.settings();
        st.proposals = settingsProposal(st.settings, { travelMm: travel });
    });
    // i18n-ignore: a line to the controller, never a label: a locale must not reach it
    const jogLine = (axis, mm) => `$J=G91 G21 ${axis.toUpperCase()}${mm.toFixed(3)} F${axis === 'z' ? 200 : 600}`;
    const jog = (axis, mm) => act(() => bus.send(jogLine(axis, mm), l10n('workbench.ui.calibrate-why-jog', 'A jog in a guided calibration')));
    const jogPad = () => h('div', { class: 'calibrate-jog', 'data-calibrate-jog': '' },
        h('div', { class: 'calibrate-actions' }, ...STEPS.map(n => button(l10n('workbench.ui.n-mm', '{n} mm', { n }), () => { st.size = n; draw(); }, { class: st.size === n ? 'primary' : '', 'data-jog-size': String(n), 'aria-pressed': String(st.size === n) }))),
        h('div', { class: 'calibrate-actions' }, ...AXES.flatMap(a => [-1, 1].map(d => button(l10n('workbench.ui.touppercase-value', '{toUpperCase}{value}', { toUpperCase: a.toUpperCase(), value: d > 0 ? l10n('workbench.ui.text-4', '+') : l10n('workbench.ui.text-5', '−') }), () => void jog(a, d * st.size), { disabled: st.busy, 'data-jog': `${a}${d > 0 ? '+' : '-'}`, title: l10n('workbench.ui.calibrate-jog-title', 'Jog {axis} {mm} mm (recorded, held to the travel)', { axis: `${a.toUpperCase()}${d > 0 ? '+' : '−'}`, mm: st.size }) })))));
    const next = to => button(l10n('workbench.ui.next', 'Next'), () => { st.step = to; st.error = null; draw(); }, { class: 'primary', disabled: st.busy, 'data-calibrate-next': to });
    // A send refused for want of a standing grant: the grant card is behind this modal, so the modal offers the same
    // explicit act here (this person, this channel, 8 hours), and the person clicks the step again.
    const grantOffer = () => bus.needsGrant?.() ? h('div', { class: 'calibrate-suggest', role: 'alert', 'data-calibrate-grant': '' },
        h('p', {}, l10n('workbench.ui.calibrate-grant-text', 'A physical machine takes a standing grant to send. Make one for you on this channel for 8 hours, then click the step again. It is recorded in grants.json; revoke it with commandagi grant revoke.')),
        button([icon('key', 14), l10n('workbench.ui.make-grant', 'Make grant')], () => void act(async () => { await bus.grant(8); }), { class: 'primary', disabled: st.busy, 'data-calibrate-make-grant': '' })) : null;
    const errorLine = () => st.error ? [h('p', { class: 'calibrate-error', role: 'alert', 'data-calibrate-error': '' }, st.error), grantOffer()] : null;
    const homing = () => st.settings?.[22] === 1;
    /** Home ($H, with switches) or declare the position (without): the act that makes the place known to the gate. */
    const placeButton = () => homing() ? button(l10n('workbench.ui.calibrate-home', 'Home ($H)'), () => void act(async () => { await bus.send('$H', why); st.homed = true; }), { class: st.homed ? '' : 'primary', disabled: st.busy, 'data-calibrate-home': '' })
        : button(l10n('workbench.ui.calibrate-declare-position', 'The head is where GRBL says'), () => void act(async () => { await bus.declare(l10n('workbench.ui.calibrate-why-declare', 'A guided calibration: the person says the head is where the controller reports it')); st.homed = true; }), { class: st.homed ? '' : 'primary', disabled: st.busy, 'data-calibrate-declare': '' });
    /** After a settings write the place is unknown: jogs are refused until the person homes or declares again. */
    const placeAgain = () => st.homed ? null : h('div', { class: 'calibrate-suggest', role: 'alert', 'data-calibrate-place-again': '' },
        h('p', {}, l10n('workbench.ui.calibrate-place-again', 'A setting was written, so the position is unknown again and every jog is refused. Home the machine or say where the head is again.')), placeButton());
    const setting = n => Number.isFinite(st.settings?.[n]) ? st.settings[n] : undefined;
    /** What Save writes: each axis as the controller has it now (after the person's writes), the work zero, the switches. */
    const measured = () => ({
        axes: AXES.filter((a, i) => setting(100 + i) !== undefined).map((a, i) => ({ name: a, steps_per_mm: setting(100 + i), inverted: invertedAxes(setting(3)).includes(a), ...(setting(130 + i) !== undefined ? { travel_mm: setting(130 + i) } : {}) })),
        ...(st.zeroed ? { work_offset: st.zeroed } : {}),
        ...(setting(20) !== undefined ? { soft_limits: setting(20) === 1 } : {}),
        ...(setting(22) !== undefined ? { homing: setting(22) === 1 } : {}),
    });
    const draw = () => {
        if (closed)
            return;
        dlg.dataset.calibrateStep = st.step;
        let content;
        if (st.step === 'settings') {
            content = h('div', { class: 'calibrate-intro' },
                h('p', {}, l10n('workbench.ui.calibrate-gcode-intro', 'This reads the controller\'s settings, checks each axis with a ruler, sets the work zero and writes the unit\'s calibration file. Every line it sends waits for your click and is recorded first.')),
                // i18n-ignore: a physical-safety message, word for word in ASD-STE100 English (docs/regions.md § labels)
                h('p', { class: 'calibrate-warn', 'data-calibrate-warn': '' }, icon('zap', 14), 'WARNING: The machine moves when you jog it. Keep your hands away from the tool. Use feed hold to stop it.'),
                st.settings ? (st.proposals.length ? h('table', { class: 'calibrate-table', 'data-calibrate-proposals': '' },
                    h('tbody', {}, st.proposals.map(p => h('tr', { 'data-setting': String(p.key) }, h('td', {}, p.setting), h('td', { class: 'num' }, p.read === null ? '—' : `$${p.key}=${p.read}`),
                        h('td', {}, button(l10n('workbench.ui.calibrate-apply-setting', 'Write {command}', { command: p.command }), () => void writeSetting(p.command), { disabled: st.busy, 'data-calibrate-write': p.command }))))))
                    : h('p', { 'data-calibrate-settings-ok': '' }, l10n('workbench.ui.calibrate-settings-ok', 'Soft limits and travel match the definition.'))) : null,
                st.settings ? h('p', { class: 'muted' }, homing() ? l10n('workbench.ui.calibrate-has-homing', 'Homing is on ($22=1).') : l10n('workbench.ui.calibrate-no-homing', 'Homing is off ($22=0): no limit switches are known.')) : null,
                errorLine(),
                h('div', { class: 'calibrate-actions' },
                    button(l10n('workbench.ui.calibrate-read-settings', 'Read settings ($$)'), () => void readSettings(), { class: st.settings ? '' : 'primary', disabled: st.busy, 'data-calibrate-read': '' }),
                    st.settings ? next('home') : null,
                    button(l10n('workbench.ui.cancel', 'Cancel'), close, { 'data-calibrate-cancel': '' })));
        }
        else if (st.step === 'home') {
            content = h('div', { class: 'calibrate-intro' },
                homing() ? h('p', {}, l10n('workbench.ui.calibrate-home-text', 'The machine homes to its switches: that is its machine zero.'))
                    : h('p', { 'data-calibrate-no-switches': '' }, l10n('workbench.ui.calibrate-no-switches', 'This machine has no homing switches. GRBL then takes the place where it was switched on as machine zero, so machine coordinates do not repeat between sessions. The work zero (step 4) is the zero your programs use.')),
                homing() ? null : h('p', { class: 'muted', 'data-calibrate-declare-text': '' }, l10n('workbench.ui.calibrate-declare-text', 'Until you say where the head is, every jog is refused. Look at the machine: if the head is where the position above says, click below. This is your statement, recorded with your name, not a measurement. A reset, an alarm or a lost link makes the position unknown again.')),
                errorLine(),
                h('div', { class: 'calibrate-actions' }, placeButton(), next('axes')));
        }
        else if (st.step === 'axes') {
            const a = st.axis, i = AXES.indexOf(a), m = st.axes[a] ?? {}, read = setting(100 + i), mask = `$3=${invertMask(setting(3), [a])}`;
            dlg.dataset.calibrateAxis = a;
            const input = h('input', { type: 'number', step: '0.01', min: '0', value: m.measured ?? '', 'aria-label': l10n('workbench.ui.calibrate-measured', 'Measured travel (mm)'), 'data-calibrate-measured': a });
            const dist = h('input', { type: 'number', step: '1', min: '1', value: String(st.jog), 'aria-label': l10n('workbench.ui.calibrate-jog-distance', 'Jog distance (mm)'), 'data-calibrate-distance': '' });
            dist.addEventListener('change', () => { st.jog = Math.abs(Number(dist.value)) || 10; draw(); });
            const compute = () => {
                try {
                    st.axes[a] = { ...st.axes[a], measured: Number(input.value), correction: stepsCorrection(a, { stepsPerMm: read, commanded: m.commanded, measured: Number(input.value) }) };
                    st.error = null;
                }
                catch (e) {
                    st.error = e.message;
                }
                draw();
            };
            const nextAxis = () => {
                st.axes[a] = { ...st.axes[a], done: true };
                st.error = null;
                if (i < 2)
                    st.axis = AXES[i + 1];
                else
                    st.step = 'zero';
                draw();
            };
            content = h('div', { class: 'calibrate-intro' },
                h('ol', { class: 'calibrate-joints' }, AXES.map(x => h('li', { 'data-axis': x, 'data-state': st.axes[x]?.done ? 'done' : x === a ? 'current' : 'pending' }, icon(st.axes[x]?.done ? 'check-mark' : 'dot', 12), h('span', {}, x.toUpperCase())))),
                h('p', {}, l10n('workbench.ui.calibrate-axis-text', 'Mark where the head is on {axis}. Jog it {axis}+ by the distance, then measure how far it moved with a ruler.', { axis: a.toUpperCase() })),
                placeAgain(),
                h('div', { class: 'calibrate-actions' }, dist,
                    button(l10n('workbench.ui.calibrate-jog-axis', 'Jog {axis}+ {mm} mm', { axis: a.toUpperCase(), mm: st.jog }), () => void act(async () => { await bus.send(jogLine(a, st.jog), l10n('workbench.ui.calibrate-why-axis', 'A guided calibration checks {axis}', { axis: a.toUpperCase() })); st.axes[a] = { ...st.axes[a], commanded: st.jog }; }), { class: 'primary', disabled: st.busy, 'data-calibrate-jog-axis': a })),
                m.commanded ? h('div', { class: 'calibrate-actions' },
                    h('span', {}, l10n('workbench.ui.calibrate-did-it-move', 'Did the head move {axis}+ (the way the arrow says)?', { axis: a.toUpperCase() })),
                    button(l10n('workbench.ui.yes', 'Yes'), () => { st.axes[a] = { ...st.axes[a], direction: 'right' }; draw(); }, { class: m.direction === 'right' ? 'primary' : '', 'data-calibrate-direction': 'yes' }),
                    button(l10n('workbench.ui.no', 'No'), () => { st.axes[a] = { ...st.axes[a], direction: 'wrong' }; draw(); }, { class: m.direction === 'wrong' ? 'primary' : '', 'data-calibrate-direction': 'no' })) : null,
                m.direction === 'wrong' ? h('div', { class: 'calibrate-suggest', role: 'alert' }, h('p', {}, l10n('workbench.ui.calibrate-invert', '{axis} moves the other way: invert its direction ($3).', { axis: a.toUpperCase() })),
                    button(l10n('workbench.ui.calibrate-apply-setting', 'Write {command}', { command: mask }), () => void writeSetting(mask).then(ok => { if (ok) {
                        st.axes[a] = { ...st.axes[a], direction: 'inverted' };
                        draw();
                    } }), { disabled: st.busy, 'data-calibrate-write': mask })) : null,
                m.commanded ? h('div', { class: 'calibrate-actions' }, h('label', {}, l10n('workbench.ui.calibrate-measured', 'Measured travel (mm)'), input),
                    button(l10n('workbench.ui.calibrate-compute', 'Compute steps/mm'), compute, { 'data-calibrate-compute': a })) : null,
                m.correction ? h('p', { 'data-calibrate-correction': String(m.correction.corrected) }, l10n('workbench.ui.calibrate-correction', '$10{i} is {read}; {measured} mm for {commanded} mm makes it {corrected} steps/mm.', { i, read, measured: m.correction.measured, commanded: m.correction.commanded, corrected: m.correction.corrected })) : null,
                m.correction && read !== m.correction.corrected ? button(l10n('workbench.ui.calibrate-apply-setting', 'Write {command}', { command: `$10${i}=${m.correction.corrected}` }), () => void writeSetting(`$10${i}=${m.correction.corrected}`), { disabled: st.busy, 'data-calibrate-write': `$10${i}=${m.correction.corrected}` }) : null,
                errorLine(),
                h('div', { class: 'calibrate-actions' },
                    button(i < 2 ? l10n('workbench.ui.calibrate-next-axis', 'Next axis') : l10n('workbench.ui.calibrate-to-zero', 'Set the work zero'), nextAxis, { class: 'primary', disabled: st.busy, 'data-calibrate-next': i < 2 ? 'axis' : 'zero' })));
        }
        else if (st.step === 'zero') {
            content = h('div', { class: 'calibrate-intro' },
                h('p', {}, l10n('workbench.ui.calibrate-zero-text', 'Jog the tool over the corner of the stock. Put a sheet of paper on the stock and lower Z in 0.1 mm steps until the paper just drags. Then set the work zero (G54) here.')),
                placeAgain(),
                jogPad(),
                st.zeroed ? h('p', { 'data-calibrate-zeroed': st.zeroed.join(',') }, l10n('workbench.ui.calibrate-zeroed', 'Work zero G54 is at machine {at} mm.', { at: st.zeroed.map(fmt).join(', ') })) : null,
                errorLine(),
                h('div', { class: 'calibrate-actions' },
                    button(l10n('workbench.ui.calibrate-set-zero', 'Set work zero here (G10 L20 P1 X0 Y0 Z0)'), () => void act(async () => {
                        const at = bus.status()?.mpos;
                        await bus.send('G10 L20 P1 X0 Y0 Z0', l10n('workbench.ui.calibrate-why-zero', 'The work zero of a guided calibration'));
                        st.zeroed = at ?? null;
                    }), { class: st.zeroed ? '' : 'primary', disabled: st.busy, 'data-calibrate-zero': '' }),
                    next('summary')));
        }
        else {
            const m = measured();
            content = h('div', { class: 'calibrate-summary' },
                h('table', { class: 'calibrate-table', 'data-calibrate-summary': '' },
                    h('thead', {}, h('tr', {}, [l10n('workbench.ui.calibrate-col-axis', 'Axis'), l10n('workbench.ui.calibrate-col-steps', 'steps/mm'), l10n('workbench.ui.calibrate-col-direction', 'Direction'), l10n('workbench.ui.calibrate-col-travel', 'Travel (mm)')].map(s => h('th', {}, s)))),
                    h('tbody', {}, m.axes.map(a => h('tr', { 'data-axis': a.name, 'data-steps': String(a.steps_per_mm) }, h('td', {}, a.name.toUpperCase()), h('td', { class: 'num' }, String(a.steps_per_mm ?? '—')), h('td', {}, a.inverted ? l10n('workbench.ui.calibrate-dir-inverted', 'Inverted') : l10n('workbench.ui.calibrate-dir-normal', 'Normal')), h('td', { class: 'num' }, String(a.travel_mm ?? '—')))))),
                h('p', {}, l10n('workbench.ui.calibrate-gcode-summary', 'Work offset G54: {offset}. Soft limits: {soft}. Settings written: {written}.', { offset: m.work_offset ? m.work_offset.map(fmt).join(', ') : '—', soft: m.soft_limits ? l10n('workbench.ui.on', 'On') : l10n('workbench.ui.off', 'Off'), written: st.written.join(' ') || '—' })),
                st.step === 'saved' ? h('p', { class: 'calibrate-saved', 'data-calibrate-saved': st.saved?.file ?? '' }, l10n('workbench.ui.calibrate-gcode-saved', 'Saved to {file}.', { file: st.saved?.file ?? '' })) : null,
                errorLine(),
                h('div', { class: 'calibrate-actions' }, st.step === 'saved'
                    ? button(l10n('workbench.ui.close', 'Close'), close, { class: 'primary', 'data-calibrate-close': '' })
                    : button([icon('save', 14), l10n('workbench.ui.save', 'Save')], () => void act(async () => { st.saved = await save(m); st.step = 'saved'; }), { class: 'primary', disabled: st.busy, 'data-calibrate-save': '' })));
        }
        body.replaceChildren(content);
    };
    dlg.append(h('header', { class: 'calibrate-head' }, icon('crosshair', 16), h('strong', {}, l10n('workbench.ui.calibrate-title', 'Calibrate {name}', { name: unit.name ?? unit.uid })),
        h('span', { class: 'badge warn' }, l10n('workbench.ui.physical-real-hardware-2', 'Physical · real hardware')), h('span', { class: 'calibrate-gap' }),
        button([icon('pause', 14), l10n('workbench.ui.calibrate-feed-hold', 'Feed hold')], () => void bus.hold(), { class: 'danger', 'data-calibrate-hold': '', title: l10n('workbench.ui.calibrate-feed-hold-title', 'Stop motion now (safing: always allowed)') }),
        button(icon('x', 14), close, { class: 'icon-act quiet', title: l10n('workbench.ui.close', 'Close'), 'aria-label': l10n('workbench.ui.close', 'Close'), 'data-calibrate-x': '' })), pos, body);
    document.body.append(dlg);
    paintPos();
    draw();
    dlg.showModal();
    return done;
}

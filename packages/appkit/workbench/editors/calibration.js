/**
 * The calibration editor (docs/formats.md § a unit's calibration): a unit's `<name>.calibration.tsx` (or `.py`, `.rs`),
 * what one physical unit measures off its definition.
 *
 *   the unit      the definition it calibrates (`device`, a ref or an address) and the unit's serial: live fields
 *   joints        a table: each joint's zero (rad), kp and kv as written, and its zero as it stands now
 *                 (calibration.js effectiveCalibration: the newest re-zero's, else the joint's, else 0) with where
 *                 that zero came from. Add a joint (the definition's joints are offered when it can be read), remove one
 *   re-zero       per joint: a new zero and a reason, appended as a `<rezero>` event with when and who (calibration.js
 *                 `rezero`). Re-zeros are events of the unit, shown oldest first and never edited here: the write-back
 *                 refuses a change of one, and the refusal is shown
 *   cameras       a camera unit's `<camera>` per video channel (calibration.js cameraSummary): the lens, where the
 *                 camera is and the arm it was measured against, the residual with the bounds it states, and the run
 *                 that measured it and that run's reality (a simulated one is said not to be physical evidence). A
 *                 camera is measured by a run (`commandagi calibrate camera`), not typed here: it is shown, or removed
 *   problems      calibrationProblems against the machine the definition declares (sim-robots.js robotModel)
 *
 * Every edit is written into the code at once (plan-shared.js openCode); an edit of the file elsewhere shows here.
 */
import { h, tool, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { isAddress } from '../../../domain/world/addresses.js';
import { calibrationProblems, effectiveCalibration, rezero, cameraSummary } from '../../../domain/world/calibration.js';
import { robotModel } from '../../../domain/world/sim-robots.js';
import { openCode, put, numberOf, dirOf } from './plan-shared.js';

const CALIBRATION = codeFile('\\.calibration', 'i');
const dec = new TextDecoder();
/** A path of the drive from a folder and a relative path (`..` climbs). */
function join(dir, rel) {
    const out = dir ? dir.split('/') : [];
    for (const s of rel.split('/')) {
        if (s === '..')
            out.pop();
        else if (s && s !== '.')
            out.push(s);
    }
    return out.join('/');
}
const fromWord = f => ({
    rezero: l10n('workbench.ui.calibration-zero-from-rezero', 'its newest re-zero'),
    joint: l10n('workbench.ui.calibration-zero-from-joint', 'its joint'),
    none: l10n('workbench.ui.calibration-zero-from-none', 'nothing: 0'),
})[f] ?? f;

function field(name, attrs = {}) {
    const input = h('input', { 'aria-label': name, ...attrs });
    return { input, label: h('label', { class: 'tp-field' }, name, input) };
}

function mountCalibration(container, file, ctx) {
    const path = ctx.path ?? file.path;
    let doc = {}, code = null, stopped = false, model = null, modelOf = null, modelError = null, rezeroing = null;
    // The page's person: the shell's signed-in principal; a page with none (a local folder, no account) is person:local.
    const me = () => ctx.services?.me?.() ?? 'person:local';
    const notes = h('div', { class: 'ed-notes', 'data-calibration-notes': '' });
    const say = (text, tone = 'muted') => put(notes, text ? notice(text, tone) : null);
    const head = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.calibration-the-unit', 'The unit') });
    const jointsBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.calibration-joints', 'Joints') });
    const rezerosBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.calibration-rezeros', 'Re-zeros') });
    const camerasBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.calibration-cameras', 'Cameras') });
    const problemsBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.calibration-problems', 'Problems') });
    const root = h('div', { class: 'ev-flow tp-plan calibration-view', 'data-calibration': 'loading' }, head, jointsBox, rezerosBox, camerasBox, problemsBox);
    const bar = ctx?.surface?.header ? null : h('div', { class: 'ed-bar' }, h('strong', {}, l10n('workbench.ui.calibration-a-units-calibration', 'A unit\'s calibration')), h('span', { class: 'ed-ro' }, path?.split('/').pop() ?? file.name));
    container.append(...[bar, notes, root].filter(Boolean));

    const joints = () => doc.joints ?? [];
    const cameras = () => doc.cameras ?? [];
    const rezeros = () => doc.rezeros ?? [];
    /** Write the edited document into the code (or say why it cannot be), and draw it. */
    function write(next) {
        const refused = code?.session.refusal(next);
        if (refused) {
            say(refused, 'error');
            return false;
        }
        doc = next;
        code?.session.write(next);
        say('');
        draw();
        return true;
    }

    /** The machine the `device` ref names, read from this drive (a ref) or through the shell (an address). */
    async function readModel() {
        const ref = doc.device ?? '';
        if (ref === modelOf)
            return;
        modelOf = ref;
        model = null;
        modelError = null;
        if (!ref) {
            draw();
            return;
        }
        try {
            let bytes = null;
            if (isAddress(ref))
                bytes = await ctx.services?.readAddress?.(ref).catch(() => null) ?? null;
            else
                bytes = (await ctx.source.read(join(dirOf(path), ref)).catch(() => null))?.bytes ?? null;
            if (!bytes)
                throw Error(l10n('workbench.ui.calibration-definition-not-read', '{ref} could not be read here', { ref }));
            const definition = (await code.run(ref.split('/').pop(), dec.decode(bytes))).doc;
            if (modelOf !== ref || stopped)
                return;
            model = robotModel(definition, ref);
        }
        catch (e) {
            if (modelOf !== ref)
                return;
            modelError = e.message;
        }
        draw();
    }

    function drawHead() {
        const device = field(l10n('workbench.ui.calibration-device', 'Device definition'), { value: doc.device ?? '', placeholder: l10n('workbench.ui.calibration-device-ref', 'devices/<name>/definition.tsx, or an address') });
        const serial = field(l10n('workbench.ui.calibration-serial', 'Serial'), { value: doc.serial ?? '', placeholder: l10n('workbench.ui.calibration-the-units-serial', 'The unit\'s serial') });
        const commit = (k, input) => input.addEventListener('change', () => {
            const v = input.value.trim();
            if ((doc[k] ?? '') !== v && write({ ...doc, [k]: v || undefined }) && k === 'device')
                void readModel();
        });
        commit('device', device.input);
        commit('serial', serial.input);
        const machine = !doc.device ? null
            : model ? h('p', { class: 'muted', 'data-machine': 'ready' }, l10n('workbench.ui.calibration-machine-joints', '{name}: {joints}', { name: model.name, joints: model.joints.map(j => j.name).join(', ') }))
                : modelError && !joints().length && !rezeros().length ? null
                : modelError ? h('p', { class: 'muted', 'data-machine': 'error' }, l10n('workbench.ui.calibration-machine-not-read', 'The joints are not checked against the definition: {error}', { error: modelError }))
                    : h('p', { class: 'muted', 'data-machine': 'reading' }, l10n('workbench.ui.calibration-reading-definition', 'Reading the definition…'));
        put(head, h('div', { class: 'tp-row' }, device.label, serial.label), machine);
    }

    function drawJoints() {
        const now = effectiveCalibration(doc);
        const named = new Set(joints().map(j => j.name));
        const offered = model ? model.joints.map(j => j.name).filter(n => !named.has(n)) : [];
        const pick = model
            ? h('select', { 'aria-label': l10n('workbench.ui.calibration-joint-to-add', 'Joint to add') }, offered.map(n => h('option', { value: n }, n)))
            : h('input', { 'aria-label': l10n('workbench.ui.calibration-joint-to-add', 'Joint to add'), placeholder: l10n('workbench.ui.calibration-joint-name', 'Joint name') });
        const add = () => {
            const name = String(pick.value ?? '').trim();
            if (!name)
                return say(l10n('workbench.ui.calibration-name-the-joint', 'Name the joint to add.'), 'error');
            if (named.has(name))
                return say(l10n('workbench.ui.calibration-joint-calibrated-once', '{joint} is calibrated once', { joint: name }), 'error');
            write({ ...doc, joints: [...joints(), { name, zero: 0 }] });
        };
        const numberCell = (j, k, label) => {
            const input = h('input', { 'aria-label': label, inputMode: 'decimal', value: j[k] === undefined ? '' : String(j[k]), 'data-field': k });
            input.addEventListener('change', () => {
                const v = numberOf(input.value);
                if (input.value.trim() && v === undefined)
                    return say(l10n('workbench.ui.calibration-not-a-number', '{value} is not a number', { value: input.value }), 'error');
                if (v === j[k])
                    return;
                write({ ...doc, joints: joints().map(x => x.name === j.name ? { ...x, [k]: v } : x) });
            });
            return h('td', {}, input);
        };
        const rows = joints().map(j => {
            const e = now[j.name] ?? { zero: 0, zeroFrom: 'none' };
            return [
                h('tr', { 'data-joint': j.name, 'data-zero-now': String(e.zero), 'data-zero-from': e.zeroFrom },
                    h('td', {}, j.name),
                    numberCell(j, 'zero', l10n('workbench.ui.calibration-zero-of', 'Zero of {joint}', { joint: j.name })),
                    numberCell(j, 'kp', l10n('workbench.ui.calibration-kp-of', 'kp of {joint}', { joint: j.name })),
                    numberCell(j, 'kv', l10n('workbench.ui.calibration-kv-of', 'kv of {joint}', { joint: j.name })),
                    h('td', { class: 'tp-mono' }, `${e.zero}`, h('div', { class: 'ed-ro' }, l10n('workbench.ui.calibration-from', 'From {what}', { what: fromWord(e.zeroFrom) }))),
                    h('td', {}, h('div', { class: 'toolbar' },
                        tool('crosshair', l10n('workbench.ui.calibration-rezero-joint', 'Re-zero {joint}', { joint: j.name }), () => { rezeroing = j.name; draw(); }, { title: l10n('workbench.ui.calibration-rezero-hint', 'Record a new zero as an event of the unit, with who and why') }),
                        tool('row-minus', l10n('workbench.ui.calibration-remove-joint', 'Remove {joint}', { joint: j.name }), () => write({ ...doc, joints: joints().filter(x => x.name !== j.name) }), { title: l10n('workbench.ui.calibration-remove-hint', 'Its re-zeros stay: they are events of the unit') })))),
                rezeroing === j.name ? h('tr', { 'data-rezero-form': j.name }, h('td', { colspan: 6 }, rezeroForm(j.name, e.zero))) : null,
            ];
        });
        put(jointsBox,
            h('h3', {}, l10n('workbench.ui.calibration-joints', 'Joints')),
            h('table', { class: 'ev-trials-table tp-table' },
                // i18n-ignore: kp and kv are the gains' symbols, as the code writes them
                h('thead', {}, h('tr', {}, [l10n('workbench.ui.calibration-joint', 'Joint'), l10n('workbench.ui.calibration-zero-rad', 'Zero (rad)'), 'kp', 'kv', l10n('workbench.ui.calibration-zero-now', 'Zero now'), ''].map(c => h('th', {}, c)))),
                h('tbody', {}, rows.flat())),
            h('div', { class: 'tp-row' }, pick, h('div', { class: 'toolbar' }, tool('row-plus', l10n('workbench.ui.calibration-add-joint', 'Add joint'), add, { disabled: model ? !offered.length : false }))));
    }

    /** A new zero and its reason: appended as a re-zero by the page's person, now. */
    function rezeroForm(joint, current) {
        const zero = field(l10n('workbench.ui.calibration-new-zero', 'New zero (rad)'), { value: String(current), inputMode: 'decimal' });
        const reason = field(l10n('workbench.ui.calibration-reason', 'Reason'), { placeholder: l10n('workbench.ui.calibration-reason-hint', 'Motor replaced, index lost …') });
        const form = h('form', { class: 'tp-row', 'aria-label': l10n('workbench.ui.calibration-rezero-form', 'Re-zero {joint}', { joint }) }, zero.label, reason.label,
            h('div', { class: 'toolbar' },
                tool('check-mark', l10n('workbench.ui.calibration-record-rezero', 'Record re-zero'), null, { type: 'submit' }),
                tool('x', l10n('workbench.ui.calibration-cancel', 'Cancel'), () => { rezeroing = null; draw(); })));
        form.addEventListener('submit', ev => {
            ev.preventDefault();
            const z = numberOf(zero.input.value);
            if (z === undefined)
                return say(l10n('workbench.ui.calibration-zero-is-radians', 'A zero is radians, a number.'), 'error');
            try {
                const next = rezero(doc, { joint, zero: z, at: Date.now(), by: me(), ...(reason.input.value.trim() ? { reason: reason.input.value.trim() } : {}) }, model);
                if (write(next)) {
                    rezeroing = null;
                    draw();
                }
            }
            catch (e) {
                say(e.message, 'error');
            }
        });
        return form;
    }

    function drawRezeros() {
        const list = rezeros();
        put(rezerosBox,
            h('h3', {}, l10n('workbench.ui.calibration-rezeros', 'Re-zeros')),
            list.length
                ? h('ol', { class: 'tp-list', 'data-rezeros': String(list.length) }, list.map((r, i) => h('li', { 'data-rezero': String(i + 1), 'data-joint': r.joint },
                    l10n('workbench.ui.calibration-rezero-line', '{joint} to {zero} rad at {at} by {by}', { joint: r.joint, zero: r.zero, at: new Date(r.at).toLocaleString(), by: r.by }),
                    r.reason ? h('span', { class: 'ed-ro' }, ` · ${r.reason}`) : null)))
                : h('p', { class: 'muted', 'data-rezeros': '0' }, l10n('workbench.ui.calibration-no-rezeros', 'No re-zeros yet. A re-zero is appended, never changed.')));
    }

    function drawCameras() {
        const list = cameras();
        const row = (label, value, key) => h('div', { class: 'tp-row', 'data-camera-field': key }, h('span', { class: 'ed-ro' }, label), h('span', { class: 'tp-mono' }, value));
        put(camerasBox,
            h('h3', {}, l10n('workbench.ui.calibration-cameras', 'Cameras')),
            list.length
                ? h('ul', { class: 'tp-list', 'data-cameras': String(list.length) }, list.map(c => {
                    const s = cameraSummary(c);
                    return h('li', { 'data-camera': c.channel, 'data-reality': c.reality ?? '' },
                        h('div', { class: 'tp-row' }, h('strong', {}, l10n('workbench.ui.calibration-camera-channel', 'Channel {channel}', { channel: c.channel })),
                            h('div', { class: 'toolbar' }, tool('row-minus', l10n('workbench.ui.calibration-remove-camera', 'Remove the camera {channel}', { channel: c.channel }), () => write({ ...doc, cameras: cameras().filter(x => x.channel !== c.channel) }), { title: l10n('workbench.ui.calibration-remove-camera-hint', 'Its run stays in runs/: a new run measures it again') }))),
                        row(l10n('workbench.ui.calibration-camera-lens', 'Lens'), s.lens, 'lens'),
                        row(l10n('workbench.ui.calibration-camera-at', 'Where it is'), s.at, 'at'),
                        row(l10n('workbench.ui.calibration-camera-residual', 'Residual'), s.residual, 'residual'),
                        row(l10n('workbench.ui.calibration-camera-measured', 'Measured by'), s.measured, 'measured'),
                        c.reality === 'simulation' ? notice(l10n('workbench.ui.calibration-camera-simulated', 'A simulated run measured this camera. It is not physical evidence.'), 'muted') : null);
                }))
                : h('p', { class: 'muted', 'data-cameras': '0' }, l10n('workbench.ui.calibration-no-cameras', 'No camera is calibrated here. A run measures one: commandagi calibrate camera <world.tsx> --camera <uid>.')));
    }

    function drawProblems() {
        const problems = calibrationProblems(doc, model);
        root.dataset.problems = String(problems.length);
        put(problemsBox,
            h('h3', {}, l10n('workbench.ui.calibration-problems', 'Problems')),
            problems.length ? h('ul', { class: 'tp-list', 'data-problems': String(problems.length) }, problems.map(p => h('li', {}, notice(p, 'error'))))
                : h('p', { class: 'muted', 'data-problems': '0' }, model ? l10n('workbench.ui.calibration-no-problems-machine', 'No problems against {name}.', { name: model.name }) : l10n('workbench.ui.calibration-no-problems', 'No problems.')));
    }

    function draw() {
        if (stopped)
            return;
        root.dataset.calibration = 'ready';
        drawHead();
        drawJoints();
        drawRezeros();
        drawCameras();
        drawProblems();
    }

    (async () => {
        try {
            code = await openCode(ctx, file, {
                shown: () => doc,
                outside: next => { if (stopped) return; doc = next ?? {}; say(''); draw(); void readModel(); },
                refused: (reason, declared) => { if (declared) doc = declared; say(reason, 'error'); draw(); },
                problem: message => { if (message) say(message, 'error'); },
            });
            if (stopped)
                return code.stop();
            doc = code.doc ?? {};
            draw();
            await readModel();
        }
        catch (e) {
            root.dataset.calibration = 'failed';
            say(e.message, 'error');
        }
    })();
    return () => { stopped = true; code?.stop(); };
}

export default {
    id: 'calibration', name: 'Calibration editor', icon: 'crosshair', extensions: [], match: path => CALIBRATION.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountCalibration(container, file, ctx),
};

/**
 * The test plan view (docs/testplans.md): a `<name>.testplan.tsx` (or `.py`, `.rs`) — the steps that test one
 * serial-numbered unit — as a table, with the tools that author it and a run of it on a unit.
 *
 *   bar        the plan's title and device (live fields)
 *   steps      a table (id, channel or fixture, command, reading, limits, verifies); Add step, and each row's Edit and
 *              Remove, through one small form. Each ref a step verifies shows whether the requirement names the step
 *              back (POST /testplans/claims): only then does the trace read the step's runs as its evidence
 *   conditions and fixtures, each a list with its own Add form
 *   run        a world along the folder, one of its units, and the reality (its hardware, or its twin: simulation):
 *              Run POSTs /testplans/run and shows each step's status, value and detail, and the unit's verdict
 *   history    the unit's serial: every run of a test plan on it (POST /testplans/history), physical and simulated apart
 *
 * Every edit is written into the code at once (plan-shared.js openCode); an edit of the file elsewhere shows here.
 * A run is the page's person's: the host checks their grants and records each command before it sends it.
 */
import { h, button, notice, tool } from '../dom.js';
import { l10n } from '../i18n.js';
import { codeFile, realWorld } from '../../../domain/world/catalogs.js';
import { openCode, hostPost, worldsAlong, addressIn, folderFor, put, numberOf } from './plan-shared.js';

const PLAN = codeFile('\\.testplan', 'i');
const statusWord = s => ({
    pass: l10n('workbench.ui.testplan-status-pass', 'Pass'),
    fail: l10n('workbench.ui.testplan-status-fail', 'Fail'),
    unknown: l10n('workbench.ui.testplan-status-unknown', 'Unknown'),
    running: l10n('workbench.ui.testplan-status-running', 'Running'),
})[s] ?? s;
const chip = s => h('span', { class: `tp-chip tp-${s}`, 'data-status': s }, statusWord(s));
const realityWord = r => r === 'physical' ? l10n('workbench.ui.testplan-reality-physical', 'Physical') : l10n('workbench.ui.testplan-reality-simulation', 'Simulation');
/** A step's limits in one line: `3.2 ≤ v ≤ 3.4 V`, `≤ 0.5 A`, `= ok`. */
export function limitsOf(s) {
    const u = s.unit ? ` ${s.unit}` : '';
    if (s.equals !== undefined) return `= ${JSON.stringify(s.equals)}${u}`;
    if (s.min !== undefined && s.max !== undefined) return `${s.min} … ${s.max}${u}`;
    if (s.min !== undefined) return `≥ ${s.min}${u}`;
    if (s.max !== undefined) return `≤ ${s.max}${u}`;
    return '';
}
/** A command typed in the form: a JSON record, or a verb alone (`read` → { verb: "read" }). */
export function commandOf(text) {
    const t = String(text ?? '').trim();
    if (!t) return undefined;
    if (t.startsWith('{')) return JSON.parse(t);
    return { verb: t };
}
export const commandText = c => c === undefined ? '' : Object.keys(c).length === 1 && typeof c.verb === 'string' ? c.verb : JSON.stringify(c);
const valueOf = v => v === undefined ? '' : typeof v === 'number' ? String(v) : JSON.stringify(v);

/** A labelled field: its label's text is its name (and its aria-label). */
function field(name, attrs = {}) {
    const input = h(attrs.tag ?? 'input', { 'aria-label': name, ...attrs, tag: undefined });
    return { input, label: h('label', { class: 'tp-field' }, name, input) };
}
function select(name, options, value) {
    const el = h('select', { 'aria-label': name }, options.map(([v, text]) => h('option', { value: v }, text)));
    if (value !== undefined) el.value = value;
    return { input: el, label: h('label', { class: 'tp-field' }, name, el) };
}

function mountPlan(container, file, ctx) {
    const path = ctx.path ?? file.path;
    let doc = {}, code = null, stopped = false, worlds = [], claims = null, claimsAsked = 0;
    let view = { world: null, unit: null, reality: null, ...(ctx.state ?? {}) };
    const remember = patch => { view = { ...view, ...patch }; ctx.onState?.(view); };
    const status = h('span', { class: 'ed-ro', 'aria-live': 'polite' });
    const say = (text, tone = 'muted') => put(notes, text ? notice(text, tone) : null);
    const notes = h('div', { class: 'ed-notes', 'data-testplan-notes': '' });
    const head = h('div', { class: 'tp-head' }), steps = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.testplan-steps', 'Steps') });
    const conditions = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.testplan-conditions', 'Conditions') });
    const fixtures = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.testplan-fixtures', 'Fixtures') });
    const runBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.testplan-run-on-a-unit', 'Run on a unit') });
    const results = h('div', { class: 'tp-results', 'data-testplan-results': '' });
    const historyBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.testplan-history', 'History') });
    const root = h('div', { class: 'ev-flow tp-plan', 'data-testplan': 'loading' }, head, steps, conditions, fixtures, runBox, historyBox);
    const inHeader = !!ctx?.surface?.header;
    if (inHeader)
        ctx.surface.header.append(status);
    const bar = inHeader ? null : h('div', { class: 'ed-bar' }, h('strong', {}, l10n('workbench.ui.testplan-test-plan', 'Test plan')), h('span', { class: 'ed-ro' }, path?.split('/').pop() ?? file.name), h('span', { class: 'ed-grow' }), status);
    container.append(...[bar, notes, root].filter(Boolean));

    /** Write the edited document into the code (or say why it cannot be), and draw it. */
    function write(next) {
        const refused = code?.session.refusal(next);
        if (refused) { say(refused, 'error'); return false; }
        doc = next;
        code?.session.write(next);
        say('');
        draw();
        readClaims();
        return true;
    }
    /** Each step's claims read back by the host (testplans.js verifiesLinks), keyed `verifies:<step>:<ref>`; none with no host. */
    async function readClaims() {
        const mine = ++claimsAsked, plan = addressIn(ctx, path);
        if (!plan) return;
        await code?.session.settled?.();
        const r = await hostPost('/testplans/claims', { plan }, folderFor(ctx, path));
        if (stopped || mine !== claimsAsked) return;
        claims = r.ok ? new Map((r.json.checks ?? []).map(c => [c.id, c])) : null;
        root.dataset.claims = claims ? String(claims.size) : 'none';
        drawSteps();
    }
    /** A step's verifies cell: each ref, with whether its requirement names the step back. */
    function claimsCell(s) {
        return (s.verifies ?? []).map(ref => {
            const c = claims?.get(`verifies:${s.id}:${ref}`);
            return h('div', { class: 'tp-claim', 'data-claim': ref, ...(c ? { 'data-status': c.status } : {}) }, c ? chip(c.status) : null, ' ', ref,
                c && c.status !== 'pass' ? h('div', { class: 'ed-ro' }, c.detail) : null);
        });
    }
    const list = k => doc[k] ?? [];
    const without = (k, id) => list(k).filter(x => x.id !== id);
    const withItem = (k, item, replacing = null) => {
        const items = list(k), at = items.findIndex(x => x.id === (replacing ?? item.id));
        return at >= 0 ? items.map((x, i) => i === at ? item : x) : [...items, item];
    };

    // ── the plan's own fields ─────────────────────────────────────────────────────────────────────────────────
    function drawHead() {
        const title = field(l10n('workbench.ui.testplan-title', 'Title'), { value: doc.title ?? '', placeholder: l10n('workbench.ui.testplan-what-the-plan-tests', 'What the plan tests') });
        const device = field(l10n('workbench.ui.testplan-device', 'Device'), { value: doc.device ?? '', placeholder: l10n('workbench.ui.testplan-device-ref', 'devices/<name>/definition.tsx') });
        const commit = (k, input) => input.addEventListener('change', () => { const v = input.value.trim(); if ((doc[k] ?? '') !== v) write({ ...doc, [k]: v || undefined }); });
        commit('title', title.input);
        commit('device', device.input);
        put(head, h('div', { class: 'tp-row' }, title.label, device.label));
    }

    // ── steps ─────────────────────────────────────────────────────────────────────────────────────────────────
    let stepForm = null;
    function stepEditor(step = null) {
        const s = step ?? {};
        const f = {
            id: field(l10n('workbench.ui.testplan-step-id', 'Step id'), { value: s.id ?? '' }),
            channel: field(l10n('workbench.ui.testplan-channel', 'Channel'), { value: s.channel ?? '', placeholder: l10n('workbench.ui.testplan-the-units-channel', 'The unit\'s channel') }),
            fixture: select(l10n('workbench.ui.testplan-fixture', 'Fixture'), [['', l10n('workbench.ui.testplan-none-the-unit-itself', 'None: the unit itself')], ...list('fixtures').map(x => [x.id, x.id])], s.fixture ?? ''),
            command: field(l10n('workbench.ui.testplan-command', 'Command'), { value: commandText(s.command), placeholder: l10n('workbench.ui.testplan-command-hint', 'A verb (read), or a JSON record') }),
            read: field(l10n('workbench.ui.testplan-reading', 'Reading'), { value: s.read ?? '', placeholder: l10n('workbench.ui.testplan-the-value-it-reads', 'The value it reads (v3v3)') }),
            min: field(l10n('workbench.ui.testplan-minimum', 'Minimum'), { value: valueOf(s.min), inputMode: 'decimal' }),
            max: field(l10n('workbench.ui.testplan-maximum', 'Maximum'), { value: valueOf(s.max), inputMode: 'decimal' }),
            unit: field(l10n('workbench.ui.testplan-unit-of-measure', 'Unit of measure'), { value: s.unit ?? '', placeholder: 'V' }),
            settleMs: field(l10n('workbench.ui.testplan-settle-ms', 'Settle (ms)'), { value: valueOf(s.settleMs), inputMode: 'numeric' }),
            condition: select(l10n('workbench.ui.testplan-condition', 'Condition'), [['', l10n('workbench.ui.testplan-none', 'None')], ...list('conditions').map(x => [x.id, x.id])], s.condition ?? ''),
            verifies: field(l10n('workbench.ui.testplan-verifies', 'Verifies'), { value: (s.verifies ?? []).join(', '), placeholder: l10n('workbench.ui.testplan-verifies-hint', 'requirements/power.req.tsx#rail-3v3, …') }),
            note: field(l10n('workbench.ui.testplan-note', 'Note'), { value: s.note ?? '' }),
        };
        const problem = h('div', { class: 'tp-problem', 'aria-live': 'polite' });
        const save = () => {
            let command;
            try { command = commandOf(f.command.input.value); }
            catch (e) { put(problem, notice(l10n('workbench.ui.testplan-the-command-is-not-json', 'The command is not a record: {message}', { message: e.message }), 'error')); return; }
            const id = f.id.input.value.trim();
            if (!id) { put(problem, notice(l10n('workbench.ui.testplan-a-step-needs-an-id', 'A step needs an id'), 'error')); return; }
            if (!step && list('steps').some(x => x.id === id)) { put(problem, notice(l10n('workbench.ui.testplan-a-step-is-already-named-id', 'A step is already named {id}', { id }), 'error')); return; }
            const next = {
                id, channel: f.fixture.input.value ? undefined : f.channel.input.value.trim() || undefined, fixture: f.fixture.input.value || undefined, command,
                read: f.read.input.value.trim() || undefined, min: numberOf(f.min.input.value), max: numberOf(f.max.input.value), equals: s.equals,
                unit: f.unit.input.value.trim() || undefined, settleMs: numberOf(f.settleMs.input.value), timeoutMs: s.timeoutMs, condition: f.condition.input.value || undefined,
                verifies: f.verifies.input.value.split(',').map(x => x.trim()).filter(Boolean), note: f.note.input.value.trim() || undefined,
            };
            for (const k of Object.keys(next)) if (next[k] === undefined || (Array.isArray(next[k]) && !next[k].length)) delete next[k];
            stepForm = null;
            if (!write({ ...doc, steps: withItem('steps', next, step?.id ?? null) })) stepForm = step ?? {};
        };
        const form = h('form', { class: 'tp-form', 'aria-label': step ? l10n('workbench.ui.testplan-edit-step-id', 'Edit step {id}', { id: step.id }) : l10n('workbench.ui.testplan-new-step', 'New step'), onSubmit: e => { e.preventDefault(); save(); } },
            h('div', { class: 'tp-row' }, f.id.label, f.channel.label, f.fixture.label, f.command.label),
            h('div', { class: 'tp-row' }, f.read.label, f.min.label, f.max.label, f.unit.label, f.settleMs.label),
            h('div', { class: 'tp-row' }, f.condition.label, f.verifies.label, f.note.label),
            problem,
            h('div', { class: 'toolbar' }, h('button', { type: 'submit', class: 'primary' }, step ? l10n('workbench.ui.testplan-save-step', 'Save step') : l10n('workbench.ui.testplan-add-this-step', 'Add this step')), button(l10n('workbench.ui.cancel', 'Cancel'), () => { stepForm = null; draw(); })));
        queueMicrotask(() => f.id.input.isConnected && !step && f.id.input.focus());
        return form;
    }
    function drawSteps() {
        const rows = list('steps').map(s => h('tr', { 'data-step': s.id },
            h('td', {}, s.id),
            h('td', {}, s.fixture ? l10n('workbench.ui.testplan-fixture-id', 'Fixture {id}', { id: s.fixture }) : s.channel ?? ''),
            h('td', { class: 'tp-mono' }, commandText(s.command)),
            h('td', {}, s.read ?? ''),
            h('td', {}, limitsOf(s)),
            h('td', { class: 'tp-mono' }, claimsCell(s)),
            h('td', { class: 'tp-actions' },
                button(l10n('workbench.ui.testplan-edit', 'Edit'), () => { stepForm = s; draw(); }, { 'aria-label': l10n('workbench.ui.testplan-edit-step-id', 'Edit step {id}', { id: s.id }) }),
                tool('trash', l10n('workbench.ui.testplan-remove-step-id', 'Remove step {id}', { id: s.id }), () => write({ ...doc, steps: without('steps', s.id) })))));
        const cols = [l10n('workbench.ui.testplan-id', 'ID'), l10n('workbench.ui.testplan-channel-or-fixture', 'Channel or fixture'), l10n('workbench.ui.testplan-command-col', 'Command'), l10n('workbench.ui.testplan-reading-col', 'Reading'), l10n('workbench.ui.testplan-limits', 'Limits'), l10n('workbench.ui.testplan-verifies-col', 'Verifies'), ''];
        put(steps, h('h3', {}, l10n('workbench.ui.testplan-steps', 'Steps')),
            rows.length ? h('table', { class: 'ev-trials-table tp-table' }, h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c)))), h('tbody', {}, rows)) : h('p', { class: 'muted' }, l10n('workbench.ui.testplan-no-steps-yet', 'No steps yet. A step commands a channel of the unit, reads one value and checks it against its limits.')),
            stepForm ? stepEditor(stepForm.id ? stepForm : null) : h('div', { class: 'toolbar' }, button(l10n('workbench.ui.testplan-add-step', 'Add step'), () => { stepForm = {}; draw(); })));
    }

    // ── conditions and fixtures ───────────────────────────────────────────────────────────────────────────────
    let conditionForm = false, fixtureForm = false;
    function drawConditions() {
        // i18n-ignore: the file's own data (ids, quantities, values, units), shown as written
        const items = list('conditions').map(c => h('li', { 'data-condition': c.id }, h('strong', {}, c.id), ` ${c.quantity} ${limitsOf(c)}${c.value !== undefined ? ` = ${c.value}` : ''} `,
            tool('trash', l10n('workbench.ui.testplan-remove-condition-id', 'Remove condition {id}', { id: c.id }), () => write({ ...doc, conditions: without('conditions', c.id) }))));
        let form = null;
        if (conditionForm) {
            const f = { id: field(l10n('workbench.ui.testplan-condition-id', 'Condition id')), quantity: field(l10n('workbench.ui.testplan-quantity', 'Quantity'), { placeholder: l10n('workbench.ui.testplan-temperature', 'Temperature') }), min: field(l10n('workbench.ui.testplan-minimum', 'Minimum'), { inputMode: 'decimal' }), max: field(l10n('workbench.ui.testplan-maximum', 'Maximum'), { inputMode: 'decimal' }), unit: field(l10n('workbench.ui.testplan-unit-of-measure', 'Unit of measure')) };
            form = h('form', { class: 'tp-form', 'aria-label': l10n('workbench.ui.testplan-new-condition', 'New condition'), onSubmit: e => {
                e.preventDefault();
                const c = { id: f.id.input.value.trim(), quantity: f.quantity.input.value.trim(), min: numberOf(f.min.input.value), max: numberOf(f.max.input.value), unit: f.unit.input.value.trim() || undefined };
                for (const k of Object.keys(c)) if (c[k] === undefined) delete c[k];
                conditionForm = false;
                if (!write({ ...doc, conditions: withItem('conditions', c) })) conditionForm = true;
            } }, h('div', { class: 'tp-row' }, f.id.label, f.quantity.label, f.min.label, f.max.label, f.unit.label),
                h('div', { class: 'toolbar' }, h('button', { type: 'submit', class: 'primary' }, l10n('workbench.ui.testplan-add-this-condition', 'Add this condition')), button(l10n('workbench.ui.cancel', 'Cancel'), () => { conditionForm = false; draw(); })));
        }
        put(conditions, h('h3', {}, l10n('workbench.ui.testplan-conditions', 'Conditions')), items.length ? h('ul', { class: 'tp-list' }, items) : null,
            form ?? h('div', { class: 'toolbar' }, button(l10n('workbench.ui.testplan-add-condition', 'Add condition'), () => { conditionForm = true; draw(); })));
    }
    function drawFixtures() {
        // i18n-ignore: the file's own data (ids, quantities, values, units), shown as written
        const items = list('fixtures').map(x => h('li', { 'data-fixture': x.id }, h('strong', {}, x.id), ` ${x.kind}${x.unit ? ` · ${x.unit}${x.channel ? `.${x.channel}` : ''}` : ''}${x.note ? ` · ${x.note}` : ''} `,
            tool('trash', l10n('workbench.ui.testplan-remove-fixture-id', 'Remove fixture {id}', { id: x.id }), () => write({ ...doc, fixtures: without('fixtures', x.id) }))));
        let form = null;
        if (fixtureForm) {
            const f = { id: field(l10n('workbench.ui.testplan-fixture-id-field', 'Fixture id')), kind: select(l10n('workbench.ui.testplan-kind', 'Kind'), [['jig', l10n('workbench.ui.testplan-kind-jig', 'Jig')], ['instrument', l10n('workbench.ui.testplan-kind-instrument', 'Instrument')]], 'jig'), unit: field(l10n('workbench.ui.testplan-instrument-unit', 'Instrument unit'), { placeholder: 'psu-1' }), channel: field(l10n('workbench.ui.testplan-instrument-channel', 'Instrument channel')), note: field(l10n('workbench.ui.testplan-note', 'Note')) };
            form = h('form', { class: 'tp-form', 'aria-label': l10n('workbench.ui.testplan-new-fixture', 'New fixture'), onSubmit: e => {
                e.preventDefault();
                const x = { id: f.id.input.value.trim(), kind: f.kind.input.value, unit: f.unit.input.value.trim() || undefined, channel: f.channel.input.value.trim() || undefined, note: f.note.input.value.trim() || undefined };
                for (const k of Object.keys(x)) if (x[k] === undefined) delete x[k];
                fixtureForm = false;
                if (!write({ ...doc, fixtures: withItem('fixtures', x) })) fixtureForm = true;
            } }, h('div', { class: 'tp-row' }, f.id.label, f.kind.label, f.unit.label, f.channel.label, f.note.label),
                h('div', { class: 'toolbar' }, h('button', { type: 'submit', class: 'primary' }, l10n('workbench.ui.testplan-add-this-fixture', 'Add this fixture')), button(l10n('workbench.ui.cancel', 'Cancel'), () => { fixtureForm = false; draw(); })));
        }
        put(fixtures, h('h3', {}, l10n('workbench.ui.testplan-fixtures', 'Fixtures')), items.length ? h('ul', { class: 'tp-list' }, items) : null,
            form ?? h('div', { class: 'toolbar' }, button(l10n('workbench.ui.testplan-add-fixture', 'Add fixture'), () => { fixtureForm = true; draw(); })));
    }

    // ── run on a unit ─────────────────────────────────────────────────────────────────────────────────────────
    const chosenWorld = () => worlds.find(w => w.path === view.world) ?? worlds[0] ?? null;
    const chosenUnit = () => { const w = chosenWorld(); return w?.units.find(u => u.uid === view.unit) ?? w?.units[0] ?? null; };
    const realities = w => realWorld(w) ? ['physical', 'simulation'] : ['simulation'];
    let running = false, lastRun = null;
    function drawRun() {
        const w = chosenWorld(), u = chosenUnit();
        if (!worlds.length) {
            put(runBox, h('h3', {}, l10n('workbench.ui.testplan-run-on-a-unit', 'Run on a unit')), h('p', { class: 'muted' }, l10n('workbench.ui.testplan-no-world-along-this-folder', 'No world along this folder: a unit under test is a unit of a world (worlds/<name>/world.tsx here or in a folder above).')));
            return;
        }
        const worldSel = select(l10n('workbench.ui.testplan-world', 'World'), worlds.map(x => [x.path, `${x.name} · ${realityWord(realWorld(x) ? 'physical' : 'simulation')}`]), w?.path);
        const unitSel = select(l10n('workbench.ui.testplan-unit', 'Unit'), (w?.units ?? []).map(x => [x.uid, x.serial ? `${x.uid} · ${x.serial}` : x.uid]), u?.uid);
        const reality = realities(w).includes(view.reality) ? view.reality : realities(w)[0];
        const realitySel = select(l10n('workbench.ui.testplan-reality', 'Reality'), realities(w).map(r => [r, realityWord(r)]), reality);
        worldSel.input.addEventListener('change', () => { remember({ world: worldSel.input.value, unit: null }); drawRun(); });
        unitSel.input.addEventListener('change', () => { remember({ unit: unitSel.input.value }); drawRun(); });
        realitySel.input.addEventListener('change', () => remember({ reality: realitySel.input.value }));
        const runButton = button(running ? l10n('workbench.ui.testplan-running', 'Running…') : l10n('workbench.ui.testplan-run', 'Run'), () => run(w, u, realitySel.input.value), { class: 'primary', disabled: running || !u || !list('steps').length });
        const historyButton = button(l10n('workbench.ui.testplan-show-history', 'Show history'), () => history(u), { disabled: !u?.serial, title: u?.serial ? l10n('workbench.ui.testplan-every-run-on-serial', 'Every run of a test plan on {serial}', { serial: u.serial }) : l10n('workbench.ui.testplan-this-unit-has-no-serial', 'This unit has no serial') });
        put(runBox, h('h3', {}, l10n('workbench.ui.testplan-run-on-a-unit', 'Run on a unit')),
            h('div', { class: 'tp-row' }, worldSel.label, unitSel.label, realitySel.label, h('div', { class: 'toolbar' }, runButton, historyButton)),
            reality === 'physical' ? notice(l10n('workbench.ui.testplan-physical-run-warning', 'Physical: each step sends its command to the real unit, under your grants.'), 'warn') : notice(l10n('workbench.ui.testplan-simulation-run-note', 'Simulation: the unit\'s simulators answer. A simulated result is never physical evidence.'), 'muted'),
            results);
        drawResults();
    }
    function drawResults() {
        const r = lastRun;
        if (!r) return put(results);
        if (r.error) return put(results, notice(r.error, 'error'), r.checks ? h('ul', { class: 'tp-list' }, r.checks.filter(c => c.status === 'fail').map(c => h('li', {}, c.detail))) : null);
        const v = r.verdict;
        put(results,
            h('div', { class: `tp-verdict tp-${v.status}`, 'data-verdict': v.status, role: 'status' },
                h('strong', {}, l10n('workbench.ui.testplan-verdict-line', '{unit} ({serial}): {status}', { unit: r.unit, serial: r.serial ?? '—', status: statusWord(v.status) })),
                ` ${l10n('workbench.ui.testplan-verdict-counts', '{passed} passed, {failed} failed, {unknown} unknown · {reality}', { passed: v.passed, failed: v.failed, unknown: v.unknown, reality: realityWord(r.reality) })}`),
            h('table', { class: 'ev-trials-table tp-table' },
                h('thead', {}, h('tr', {}, [l10n('workbench.ui.testplan-step', 'Step'), l10n('workbench.ui.testplan-status', 'Status'), l10n('workbench.ui.testplan-value', 'Value'), l10n('workbench.ui.testplan-detail', 'Detail')].map(c => h('th', {}, c)))),
                // i18n-ignore: the file's own data (ids, quantities, values, units), shown as written
                h('tbody', {}, [...r.steps.map(s => h('tr', { 'data-result': s.step }, h('td', {}, s.step), h('td', {}, chip(s.status)), h('td', { class: 'tp-mono' }, s.value === undefined ? '—' : `${valueOf(s.value)}${s.unit ? ` ${s.unit}` : ''}`), h('td', {}, s.detail ?? ''))),
                    ...(r.conditions ?? []).map(c => h('tr', { 'data-result': `condition:${c.id}` }, h('td', {}, l10n('workbench.ui.testplan-condition-id-row', 'Condition {id}', { id: c.id })), h('td', {}, chip(c.status)), h('td', {}, '—'), h('td', {}, c.detail ?? '')))])),
            h('p', { class: 'ed-ro' }, l10n('workbench.ui.testplan-recorded-in', 'Recorded in {run}', { run: r.run })));
    }
    async function run(w, u, reality) {
        if (!w || !u) return;
        running = true;
        lastRun = null;
        drawRun();
        const r = await hostPost('/testplans/run', { plan: addressIn(ctx, path), world: w.address, unit: u.uid, reality }, folderFor(ctx, path));
        running = false;
        lastRun = r.ok ? r.json : { error: r.json.error ?? `HTTP ${r.status}`, checks: r.json.checks };
        root.dataset.verdict = r.ok ? r.json.verdict.status : 'refused';
        drawRun();
    }

    // ── history ───────────────────────────────────────────────────────────────────────────────────────────────
    let historyOf = null;
    async function history(u) {
        if (!u?.serial) return;
        put(historyBox, h('h3', {}, l10n('workbench.ui.testplan-history', 'History')), h('p', { class: 'muted' }, l10n('workbench.ui.testplan-reading-history', 'Reading the runs on {serial}…', { serial: u.serial })));
        // The runs are beside the world: the folder above both the plan and the world's runs.
        const w = chosenWorld(), common = commonFolder(path, w.path);
        const r = await hostPost('/testplans/history', { serial: u.serial, ...(common !== null ? { folder: addressIn(ctx, common) } : {}) }, folderFor(ctx, path));
        historyOf = { serial: u.serial, ...(r.ok ? r.json : { error: r.json.error ?? `HTTP ${r.status}` }) };
        drawHistory();
    }
    function drawHistory() {
        if (!historyOf) return put(historyBox);
        const x = historyOf;
        if (x.error) return put(historyBox, h('h3', {}, l10n('workbench.ui.testplan-history', 'History')), notice(x.error, 'error'));
        const part = reality => {
            const entries = (x.history[`${reality}:${x.serial}`] ?? []).slice().reverse();
            return h('div', { class: 'tp-history-part', 'data-reality': reality },
                h('h4', {}, reality === 'physical' ? l10n('workbench.ui.testplan-physical-runs', 'Physical runs') : l10n('workbench.ui.testplan-simulated-runs', 'Simulated runs')),
                entries.length ? h('table', { class: 'ev-trials-table tp-table' },
                    h('thead', {}, h('tr', {}, [l10n('workbench.ui.testplan-started', 'Started'), l10n('workbench.ui.testplan-plan', 'Plan'), l10n('workbench.ui.testplan-unit-col', 'Unit'), l10n('workbench.ui.testplan-verdict', 'Verdict'), l10n('workbench.ui.testplan-steps-col', 'Steps')].map(c => h('th', {}, c)))),
                    h('tbody', {}, entries.map(e => h('tr', { 'data-history-run': e.run }, h('td', {}, e.started ? new Date(e.started).toLocaleString() : '—'), h('td', { class: 'tp-mono' }, String(e.plan ?? '').split('/').pop()), h('td', {}, `${e.unit.uid} · ${e.unit.world?.split('/').slice(-2, -1)[0] ?? ''}`), h('td', {}, chip(e.verdict)), h('td', { class: 'tp-mono' }, e.steps.map(s => `${s.step}: ${statusWord(s.status)}`).join(' · '))))))
                    : h('p', { class: 'muted' }, reality === 'physical' ? l10n('workbench.ui.testplan-no-physical-runs', 'No physical run on this serial.') : l10n('workbench.ui.testplan-no-simulated-runs', 'No simulated run on this serial.')));
        };
        put(historyBox, h('h3', {}, l10n('workbench.ui.testplan-history-of-serial', 'History of {serial}', { serial: x.serial })),
            h('p', { class: 'muted' }, l10n('workbench.ui.testplan-history-apart', 'Physical and simulated results are kept apart: a simulated pass never verifies a physical unit.')),
            part('physical'), part('simulation'));
    }

    function draw() {
        root.dataset.testplan = 'ready';
        root.dataset.steps = String(list('steps').length);
        drawHead(); drawSteps(); drawConditions(); drawFixtures(); drawRun(); drawHistory();
    }

    (async () => {
        try {
            code = await openCode(ctx, file, {
                shown: () => doc,
                outside: next => { if (stopped) return; doc = next ?? {}; say(''); draw(); readClaims(); },
                refused: (reason, declared) => { if (declared) doc = declared; say(reason, 'error'); draw(); },
                problem: message => { if (message) say(message, 'error'); },
            });
            if (stopped) return code.stop();
            doc = code.doc ?? {};
            draw();
            readClaims();
            worlds = await worldsAlong(ctx, code.run);
            if (!stopped) drawRun();
        }
        catch (e) {
            root.dataset.testplan = 'failed';
            say(e.message, 'error');
        }
    })();
    return () => { stopped = true; code?.stop(); if (inHeader) status.remove(); };
}

/** The deepest folder that holds both paths ('' is the drive's root). */
function commonFolder(a, b) {
    const x = a.split('/').slice(0, -1), y = b.split('/').slice(0, -1);
    let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i++;
    return x.slice(0, i).join('/');
}

export default {
    id: 'testplan', name: 'Test plan view', icon: 'list', extensions: [], match: path => PLAN.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountPlan(container, file, ctx),
};

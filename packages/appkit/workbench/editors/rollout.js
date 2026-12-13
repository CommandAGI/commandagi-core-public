/**
 * The rollout view (docs/firmware-updates.md): a `<name>.rollout.tsx` (or `.py`, `.rs`) — one firmware release pushed
 * to the units of one world in stages — with the tools that author it and the controls that run it.
 *
 *   setup      the release (a `.firmware.tsx` below the folder), the world (along the folder), the channel, the canary
 *              share, the waves and the settle time: one form, applied together (a rollout needs them all)
 *   health     the checks each updated unit must pass; Add and Remove
 *   release    what the release says: version, digest, size, the revisions it supports
 *   stages     POST /rollouts/check: what the release and the rollout lack, each unit and why it is not updated
 *   controls   Start (a reality), Advance wave, Retry (one unit), Roll back (the units ticked), Close; each POSTs
 *              /rollouts/<verb> as the page's person and shows the answer: the phase, each unit's status, what it runs
 *              and its health, and a halt with its reason. A refused call shows its error.
 *
 * Every edit is written into the code at once (plan-shared.js openCode); an edit of the file elsewhere shows here.
 */
import { h, button, notice, tool, checkbox } from '../dom.js';
import { l10n } from '../i18n.js';
import { codeFile, realWorld } from '../../../domain/world/catalogs.js';
import { resolvePath } from '../../../domain/world/graphs.js';
import { openCode, hostPost, worldsAlong, addressIn, folderFor, put, numberOf, refBetween, dirOf } from './plan-shared.js';
import { commandOf, commandText, limitsOf } from './testplan.js';

const ROLLOUT = codeFile('\\.rollout', 'i'), RELEASE = codeFile('\\.firmware', 'i');
const dec = new TextDecoder();
const short = sha => typeof sha === 'string' ? `${sha.slice(0, 10)}…` : '—';
const phaseWord = p => ({
    none: l10n('workbench.ui.rollout-phase-not-started', 'Not started'),
    planned: l10n('workbench.ui.rollout-phase-planned', 'Planned: no wave has run'),
    running: l10n('workbench.ui.rollout-phase-running', 'Running'),
    halted: l10n('workbench.ui.rollout-phase-halted', 'Halted'),
    done: l10n('workbench.ui.rollout-phase-done', 'Done'),
})[p] ?? p;
const unitWord = s => ({
    before: l10n('workbench.ui.rollout-unit-before', 'Not updated yet'),
    skipped: l10n('workbench.ui.rollout-unit-skipped', 'Skipped'),
    updated: l10n('workbench.ui.rollout-unit-updated', 'Updated'),
    already: l10n('workbench.ui.rollout-unit-already', 'Ran it already'),
    unhealthy: l10n('workbench.ui.rollout-unit-unhealthy', 'Unhealthy'),
    failed: l10n('workbench.ui.rollout-unit-failed', 'Failed: went back'),
    unknown: l10n('workbench.ui.rollout-unit-unknown', 'Unknown'),
    'rolled-back': l10n('workbench.ui.rollout-unit-rolled-back', 'Rolled back'),
    'not-rolled-back': l10n('workbench.ui.rollout-unit-not-rolled-back', 'Not rolled back'),
})[s] ?? s;
const tone = s => ['updated', 'already', 'rolled-back', 'pass'].includes(s) ? 'pass' : ['unhealthy', 'failed', 'not-rolled-back', 'fail'].includes(s) ? 'fail' : 'unknown';
const chip = (s, words = unitWord) => h('span', { class: `tp-chip tp-${tone(s)}`, 'data-status': s }, words(s));
const stageName = i => i === 0 ? l10n('workbench.ui.rollout-canary', 'Canary') : l10n('workbench.ui.rollout-wave-n', 'Wave {n}', { n: i });

function field(name, attrs = {}) {
    const input = h('input', { 'aria-label': name, ...attrs });
    return { input, label: h('label', { class: 'tp-field' }, name, input) };
}
function select(name, options, value) {
    const el = h('select', { 'aria-label': name }, options.map(([v, text]) => h('option', { value: v }, text)));
    if (value !== undefined) el.value = value;
    return { input: el, label: h('label', { class: 'tp-field' }, name, el) };
}

/** The `.firmware.tsx` files in the folder and below it (three levels), as paths. */
async function releasesBelow(ctx, dir, depth = 0) {
    const out = [];
    for (const e of await ctx.source.list(dir).catch(() => [])) {
        if (e.name.startsWith('.') || e.name === 'runs' || e.name === 'node_modules') continue;
        const p = dir ? `${dir}/${e.name}` : e.name;
        if (e.kind === 'directory') { if (depth < 3) out.push(...await releasesBelow(ctx, p, depth + 1)); }
        else if (RELEASE.test(e.name)) out.push(p);
    }
    return out.sort();
}

function mountRollout(container, file, ctx) {
    const path = ctx.path ?? file.path;
    let doc = {}, code = null, stopped = false, worlds = [], releases = [], release = null, checked = null, state = null, busy = false, picked = new Set();
    let view = { run: null, reality: null, ...(ctx.state ?? {}) };
    const remember = patch => { view = { ...view, ...patch }; ctx.onState?.(view); };
    const notes = h('div', { class: 'ed-notes', 'data-rollout-notes': '' });
    const say = (text, t = 'muted') => put(notes, text ? notice(text, t) : null);
    const setup = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.rollout-setup', 'Rollout') });
    const health = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.rollout-health-checks', 'Health checks') });
    const releaseBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.rollout-release', 'Release') });
    const stagesBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.rollout-stages', 'Stages') });
    const runBox = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.rollout-run', 'Run the rollout') });
    const root = h('div', { class: 'ev-flow tp-rollout', 'data-rollout': 'loading' }, setup, health, releaseBox, stagesBox, runBox);
    const bar = ctx?.surface?.header ? null : h('div', { class: 'ed-bar' }, h('strong', {}, l10n('workbench.ui.rollout-firmware-rollout', 'Firmware rollout')), h('span', { class: 'ed-ro' }, path?.split('/').pop() ?? file.name));
    container.append(...[bar, notes, root].filter(Boolean));
    const folder = () => folderFor(ctx, path);
    const me = () => addressIn(ctx, path);

    function write(next) {
        const refused = code?.session.refusal(next);
        if (refused) { say(refused, 'error'); return false; }
        doc = next;
        code?.session.write(next);
        say('');
        drawEdit();
        void refresh();
        return true;
    }

    // ── setup: every field a rollout needs, applied together ─────────────────────────────────────────────────
    function drawSetup() {
        const worldRef = w => refBetween(path, w.path);
        const releaseOptions = releases.map(p => [refBetween(path, p), p.split('/').pop()]);
        if (doc.firmware && !releaseOptions.some(([v]) => v === doc.firmware)) releaseOptions.unshift([doc.firmware, doc.firmware]);
        const worldOptions = worlds.map(w => [worldRef(w), `${w.name} · ${realWorld(w) ? l10n('workbench.ui.testplan-reality-physical', 'Physical') : l10n('workbench.ui.testplan-reality-simulation', 'Simulation')}`]);
        if (doc.world && !worldOptions.some(([v]) => v === doc.world)) worldOptions.unshift([doc.world, doc.world]);
        const f = {
            firmware: select(l10n('workbench.ui.rollout-release-field', 'Release'), [['', l10n('workbench.ui.rollout-choose-a-release', 'Choose a release…')], ...releaseOptions], doc.firmware ?? ''),
            world: select(l10n('workbench.ui.testplan-world', 'World'), [['', l10n('workbench.ui.rollout-choose-a-world', 'Choose a world…')], ...worldOptions], doc.world ?? ''),
            channel: field(l10n('workbench.ui.testplan-channel', 'Channel'), { value: doc.channel ?? '', placeholder: l10n('workbench.ui.rollout-the-firmware-channel', 'The units\' firmware channel') }),
            canary: field(l10n('workbench.ui.rollout-canary-percent', 'Canary (%)'), { value: doc.canary ?? '', inputMode: 'numeric' }),
            waves: field(l10n('workbench.ui.rollout-waves-percent', 'Waves (%)'), { value: (doc.waves ?? []).join(', '), placeholder: '50, 100' }),
            settleMs: field(l10n('workbench.ui.testplan-settle-ms', 'Settle (ms)'), { value: doc.settleMs ?? '', inputMode: 'numeric' }),
        };
        const problem = h('div', { 'aria-live': 'polite' });
        const form = h('form', { class: 'tp-form', 'aria-label': l10n('workbench.ui.rollout-setup', 'Rollout'), onSubmit: e => {
            e.preventDefault();
            const waves = f.waves.input.value.split(',').map(x => numberOf(x)).filter(x => x !== undefined);
            const next = { ...doc, firmware: f.firmware.input.value || undefined, world: f.world.input.value || undefined, channel: f.channel.input.value.trim() || undefined, canary: numberOf(f.canary.input.value), waves, settleMs: numberOf(f.settleMs.input.value) };
            const missing = [['firmware', f.firmware], ['world', f.world], ['channel', f.channel], ['canary', f.canary]].filter(([k]) => next[k] === undefined).map(([, x]) => x.input.getAttribute('aria-label'));
            if (!waves.length) missing.push(f.waves.input.getAttribute('aria-label'));
            if (missing.length) return put(problem, notice(l10n('workbench.ui.rollout-a-rollout-needs', 'A rollout needs each of these: {fields}', { fields: missing.join(', ') }), 'error'));
            for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
            put(problem);
            write(next);
        } },
            h('div', { class: 'tp-row' }, f.firmware.label, f.world.label, f.channel.label),
            h('div', { class: 'tp-row' }, f.canary.label, f.waves.label, f.settleMs.label),
            problem,
            h('div', { class: 'toolbar' }, h('button', { type: 'submit', class: 'primary' }, l10n('workbench.ui.rollout-apply', 'Apply'))));
        put(setup, h('h3', {}, l10n('workbench.ui.rollout-setup', 'Rollout')), form);
    }

    // ── health checks ─────────────────────────────────────────────────────────────────────────────────────────
    let healthForm = false;
    function drawHealth() {
        const rows = (doc.health ?? []).map(x => h('tr', { 'data-health': x.id }, h('td', {}, x.id), h('td', {}, x.channel), h('td', { class: 'tp-mono' }, commandText(x.command)), h('td', {}, x.read), h('td', {}, limitsOf(x)),
            h('td', { class: 'tp-actions' }, tool('trash', l10n('workbench.ui.rollout-remove-check-id', 'Remove check {id}', { id: x.id }), () => write({ ...doc, health: doc.health.filter(y => y.id !== x.id) })))));
        let form = null;
        if (healthForm) {
            const f = { id: field(l10n('workbench.ui.rollout-check-id', 'Check id')), channel: field(l10n('workbench.ui.testplan-channel', 'Channel')), command: field(l10n('workbench.ui.testplan-command', 'Command'), { placeholder: l10n('workbench.ui.testplan-command-hint', 'A verb (read), or a JSON record') }), read: field(l10n('workbench.ui.testplan-reading', 'Reading')), min: field(l10n('workbench.ui.testplan-minimum', 'Minimum'), { inputMode: 'decimal' }), max: field(l10n('workbench.ui.testplan-maximum', 'Maximum'), { inputMode: 'decimal' }) };
            const problem = h('div', { 'aria-live': 'polite' });
            form = h('form', { class: 'tp-form', 'aria-label': l10n('workbench.ui.rollout-new-health-check', 'New health check'), onSubmit: e => {
                e.preventDefault();
                let command;
                try { command = commandOf(f.command.input.value); }
                catch (err) { return put(problem, notice(l10n('workbench.ui.testplan-the-command-is-not-json', 'The command is not a record: {message}', { message: err.message }), 'error')); }
                const x = { id: f.id.input.value.trim(), channel: f.channel.input.value.trim(), command, read: f.read.input.value.trim(), min: numberOf(f.min.input.value), max: numberOf(f.max.input.value) };
                for (const k of Object.keys(x)) if (x[k] === undefined || x[k] === '') delete x[k];
                healthForm = false;
                if (!write({ ...doc, health: [...(doc.health ?? []).filter(y => y.id !== x.id), x] })) healthForm = true;
            } }, h('div', { class: 'tp-row' }, f.id.label, f.channel.label, f.command.label, f.read.label, f.min.label, f.max.label), problem,
                h('div', { class: 'toolbar' }, h('button', { type: 'submit', class: 'primary' }, l10n('workbench.ui.rollout-add-this-check', 'Add this check')), button(l10n('workbench.ui.cancel', 'Cancel'), () => { healthForm = false; drawHealth(); })));
        }
        const cols = [l10n('workbench.ui.testplan-id', 'ID'), l10n('workbench.ui.testplan-channel-col', 'Channel'), l10n('workbench.ui.testplan-command-col', 'Command'), l10n('workbench.ui.testplan-reading-col', 'Reading'), l10n('workbench.ui.testplan-limits', 'Limits'), ''];
        put(health, h('h3', {}, l10n('workbench.ui.rollout-health-checks', 'Health checks')),
            rows.length ? h('table', { class: 'ev-trials-table tp-table' }, h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c)))), h('tbody', {}, rows)) : h('p', { class: 'muted' }, l10n('workbench.ui.rollout-no-health-checks', 'No health check: a unit counts as healthy once it runs the release.')),
            form ?? h('div', { class: 'toolbar' }, button(l10n('workbench.ui.rollout-add-health-check', 'Add health check'), () => { healthForm = true; drawHealth(); })));
    }

    // ── the release and the stages, read now ──────────────────────────────────────────────────────────────────
    async function refresh() {
        // The host reads the rollout from its file: what the view wrote must be there first.
        await code?.session.settled();
        release = null;
        if (doc.firmware) {
            const p = resolvePath(dirOf(path), doc.firmware);
            const f = p === null ? null : await ctx.source.read(p).catch(() => null);
            release = f ? await code.run(p, dec.decode(f.bytes)).then(r => r.doc, e => ({ error: e.message })) : { error: l10n('workbench.ui.rollout-no-file-ref', 'No file {ref}', { ref: doc.firmware }) };
        }
        checked = doc.firmware && doc.world ? await hostPost('/rollouts/check', { rollout: me() }, folder()).then(r => r.ok ? r.json : { error: r.json.error ?? `HTTP ${r.status}` }) : null;
        if (!stopped) { drawRelease(); drawStages(); drawRun(); }
    }
    function drawRelease() {
        if (!release) return put(releaseBox, h('h3', {}, l10n('workbench.ui.rollout-release', 'Release')), h('p', { class: 'muted' }, l10n('workbench.ui.rollout-no-release-chosen', 'No release chosen.')));
        if (release.error) return put(releaseBox, h('h3', {}, l10n('workbench.ui.rollout-release', 'Release')), notice(release.error, 'error'));
        put(releaseBox, h('h3', {}, l10n('workbench.ui.rollout-release-version', 'Release {version}', { version: release.version })),
            h('dl', { class: 'tp-dl' },
                h('dt', {}, l10n('workbench.ui.rollout-digest', 'Digest (SHA-256)')), h('dd', { class: 'tp-mono', 'data-release-sha': release.sha256 }, release.sha256),
                // i18n-ignore: the file's own data (ids, quantities, values, units), shown as written
                h('dt', {}, l10n('workbench.ui.rollout-image', 'Image')), h('dd', { class: 'tp-mono' }, `${release.image}${release.size ? ` · ${release.size} B` : ''}`),
                h('dt', {}, l10n('workbench.ui.rollout-revisions', 'Revisions')), h('dd', {}, (release.supports ?? []).map(s => s.revision).join(', ') || l10n('workbench.ui.rollout-any-revision-unsaid', 'Not said')),
                h('dt', {}, l10n('workbench.ui.rollout-sbom', 'SBOM')), h('dd', { class: 'tp-mono' }, release.sbom)));
    }
    function drawStages() {
        const head = h('h3', {}, l10n('workbench.ui.rollout-stages', 'Stages'));
        if (!checked) return put(stagesBox, head, h('p', { class: 'muted' }, l10n('workbench.ui.rollout-stages-after-setup', 'The stages show once the rollout names its release and its world.')));
        if (checked.error) return put(stagesBox, head, notice(checked.error, 'error'));
        const failed = checked.checks.filter(c => c.status === 'fail');
        put(stagesBox, head,
            failed.length ? h('ul', { class: 'tp-list', 'data-check-failed': '' }, failed.map(c => h('li', {}, notice(c.detail, 'error')))) : h('p', { class: 'muted', 'data-check-passed': '' }, l10n('workbench.ui.rollout-checks-pass', 'The release and the rollout pass their checks: the image is the release, its SBOM is there, the stages are planned.')),
            h('ol', { class: 'tp-list tp-stages' }, checked.stages.map((units, i) => h('li', { 'data-stage': String(i) }, h('strong', {}, stageName(i)), ` ${units.join(', ')}`))),
            checked.units.some(u => u.ineligible) ? h('ul', { class: 'tp-list' }, checked.units.filter(u => u.ineligible).map(u => h('li', {}, l10n('workbench.ui.rollout-not-updated-why', '{unit} is not updated: {why}', { unit: u.uid, why: u.ineligible })))) : null);
    }

    // ── run it ────────────────────────────────────────────────────────────────────────────────────────────────
    async function act(verb, body) {
        busy = true;
        drawRun();
        const r = await hostPost(`/rollouts/${verb}`, body, folder());
        busy = false;
        if (r.ok) {
            state = r.json;
            say('');
            if (verb === 'start') remember({ run: r.json.run });
            if (verb === 'close' || r.json.phase === 'done') remember({ run: null });
        }
        else {
            say(l10n('workbench.ui.rollout-refused', '{verb} was refused: {error}', { verb, error: r.json.error ?? `HTTP ${r.status}` }), 'error');
            if (r.status === 404 && /not a rollout under way/.test(r.json.error ?? '')) { remember({ run: null }); state = null; }
        }
        root.dataset.phase = state?.phase ?? 'none';
        drawRun();
    }
    function drawRun() {
        const head = h('h3', {}, l10n('workbench.ui.rollout-run', 'Run the rollout'));
        const w = worlds.find(x => doc.world && refBetween(path, x.path) === doc.world);
        const realities = realWorld(w) ? ['physical', 'simulation'] : ['simulation'];
        const reality = realities.includes(view.reality) ? view.reality : realities[0];
        const live = view.run && state && state.phase !== 'done' && !state.closed;
        if (!live) {
            const realitySel = select(l10n('workbench.ui.testplan-reality', 'Reality'), realities.map(r => [r, r === 'physical' ? l10n('workbench.ui.testplan-reality-physical', 'Physical') : l10n('workbench.ui.testplan-reality-simulation', 'Simulation')]), reality);
            realitySel.input.addEventListener('change', () => remember({ reality: realitySel.input.value }));
            const ready = checked && !checked.error && !checked.checks.some(c => c.status === 'fail');
            return put(runBox, head,
                state ? summary() : null,
                h('div', { class: 'tp-row' }, realitySel.label, h('div', { class: 'toolbar' }, button(busy ? l10n('workbench.ui.rollout-starting', 'Starting…') : l10n('workbench.ui.rollout-start', 'Start'), () => act('start', { rollout: me(), reality: realitySel.input.value }), { class: 'primary', disabled: busy || !ready }))),
                reality === 'physical' ? notice(l10n('workbench.ui.rollout-physical-warning', 'Physical: each update is sent to the real units, under your grants. A unit that does not boot the release goes back to the image before it.'), 'warn') : null);
        }
        const units = Object.entries(state.units);
        const healthOf = uid => (state.health?.[uid] ?? []).map(x => `${x.id}: ${x.status}${x.value !== undefined ? ` (${x.value})` : ''}`).join(' · ');
        const runs = sha => sha === state.release.sha256 ? l10n('workbench.ui.rollout-runs-the-release', 'The release {version}', { version: state.release.version }) : sha ? l10n('workbench.ui.rollout-runs-another-image', 'Another image {sha}', { sha: short(sha) }) : l10n('workbench.ui.rollout-runs-unknown', 'Unknown');
        const retryUnit = select(l10n('workbench.ui.rollout-retry-unit', 'Unit to retry'), units.filter(([, u]) => u.status !== 'skipped' && u.status !== 'before').map(([uid]) => [uid, uid]));
        const rows = units.map(([uid, u]) => {
            const tick = checkbox({ 'aria-label': l10n('workbench.ui.rollout-select-unit', 'Select {unit}', { unit: uid }), checked: picked.has(uid), disabled: u.status === 'skipped', onChange: e => { if (e.target.checked) picked.add(uid); else picked.delete(uid); drawRun(); } });
            return h('tr', { 'data-unit': uid, 'data-status': u.status }, h('td', {}, tick), h('td', {}, uid), h('td', {}, chip(u.status)), h('td', { class: 'tp-mono', title: u.running ?? '' }, runs(u.running)), h('td', { class: 'tp-mono' }, healthOf(uid)), h('td', {}, u.detail ?? ''));
        });
        const halted = state.phase === 'halted';
        put(runBox, head,
            halted ? h('div', { class: 'tp-verdict tp-fail', role: 'alert', 'data-halt': '' }, h('strong', {}, l10n('workbench.ui.rollout-halted', 'Halted.')), ' ', state.halt.reason, '. ', l10n('workbench.ui.rollout-halted-note', 'No later wave starts in this run. Nothing was retried.')) : null,
            summary(),
            h('table', { class: 'ev-trials-table tp-table' },
                h('thead', {}, h('tr', {}, ['', l10n('workbench.ui.testplan-unit-col', 'Unit'), l10n('workbench.ui.testplan-status', 'Status'), l10n('workbench.ui.rollout-runs', 'Runs'), l10n('workbench.ui.rollout-health', 'Health'), l10n('workbench.ui.testplan-detail', 'Detail')].map(c => h('th', {}, c)))),
                h('tbody', {}, rows)),
            h('div', { class: 'toolbar tp-controls' },
                button(l10n('workbench.ui.rollout-advance-wave', 'Advance wave'), () => act('advance', { run: view.run }), { class: 'primary', disabled: busy || halted }),
                retryUnit.label,
                button(l10n('workbench.ui.rollout-retry', 'Retry'), () => act('retry', { run: view.run, unit: retryUnit.input.value }), { disabled: busy || !retryUnit.input.value }),
                button(l10n('workbench.ui.rollout-roll-back-selected', 'Roll back selected'), () => { const units = [...picked]; picked = new Set(); act('rollback', { run: view.run, units }); }, { disabled: busy || !picked.size }),
                button(l10n('workbench.ui.rollout-close', 'Close'), () => act('close', { run: view.run }), { disabled: busy })));
    }
    function summary() {
        const next = state.passed + 1, stages = state.stages ?? [];
        return h('p', { class: 'tp-phase', 'data-phase': state.phase }, l10n('workbench.ui.rollout-summary', '{phase} · {reality} · release {version} ({sha})', { phase: phaseWord(state.phase), reality: state.reality, version: state.release.version, sha: short(state.release.sha256) }),
            state.phase !== 'halted' && state.phase !== 'done' && next < stages.length ? ` · ${l10n('workbench.ui.rollout-next-stage', 'Next: {stage} ({units})', { stage: stageName(next), units: stages[next].join(', ') })}` : '');
    }

    function drawEdit() { root.dataset.rollout = 'ready'; drawSetup(); drawHealth(); }

    (async () => {
        try {
            code = await openCode(ctx, file, {
                shown: () => doc,
                outside: next => { if (stopped) return; doc = next ?? {}; say(''); drawEdit(); void refresh(); },
                refused: (reason, declared) => { if (declared) doc = declared; say(reason, 'error'); drawEdit(); },
                problem: message => { if (message) say(message, 'error'); },
            });
            if (stopped) return code.stop();
            doc = code.doc ?? {};
            [worlds, releases] = await Promise.all([worldsAlong(ctx, code.run), releasesBelow(ctx, dirOf(path))]);
            if (stopped) return;
            drawEdit();
            if (view.run) {
                const r = await hostPost('/rollouts/status', { run: view.run }, folder());
                if (r.ok) state = r.json;
                else remember({ run: null });
            }
            await refresh();
        }
        catch (e) {
            root.dataset.rollout = 'failed';
            say(e.message, 'error');
        }
    })();
    return () => { stopped = true; code?.stop(); };
}

export default {
    id: 'rollout', name: 'Rollout view', icon: 'cpu', extensions: [], match: path => ROLLOUT.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountRollout(container, file, ctx),
};

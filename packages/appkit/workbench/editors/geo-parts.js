/**
 * The parts of a geo project, each opened on its own (docs/formats.md § a geo project's parts): a shock, a scenario, a
 * model, a parameter set, a layer, a formula, a saved view, a report and a graph (`<name>.shock.tsx` … `.geograph.tsx`,
 * and their `.py` and `.rs`). The geo studio (the geoeconomics app) opens the project's `<name>.geo.tsx`; a part opens
 * here, as a surface made for what a person asks of that part, with the studio one click away:
 *
 *   shock      what it hits, how hard and how likely, when (its lag and its duration on a line), the series it moves,
 *              and the scenarios that hold it
 *   scenario   its shocks on its horizon's timeline, its models and parameter sets, its parent and tags
 *   geomodel   its runtime, each parameter's default and bounds, the shocks it answers, its assumptions and limits
 *   geoparams  each value beside its model's default and bounds (a value out of them is said)
 *   geolayer   its map (the studio's own drawing, geoeconomics preview.ts mapPicture), its dataset, scale and look
 *   geoformula its terms (each input's dataset and units), its expression and its output's unit
 *   geoview    its map, its camera, its layers in draw order with their overrides, its date
 *   georeport  its sections: each text, and each live or frozen reference
 *   geograph   its nodes and edges, drawn, and as tables
 *
 * A part's document is the studio's envelope ({ type, id, name, data }; geoeconomics schemas.ts). Every edit is written
 * into the part's code at once as one attribute (surface-kit.js codeSurface); its code is "View code" in the pane's ⋯.
 * A ref that starts with `./` or `../` is from the part's folder; any other is from the project's folder (the folder of
 * the `.geo.tsx` above it), as the studio reads them.
 */
import { h, tool } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { importPreview } from '../apps.js';
import { kindOf } from '../../../domain/world/document-kinds.js';
import { codeSurface, surfaceHead, chip, card, field, flag, table, removeTool, addRow, fileLink, none, unknown, foldersUp, refFrom, without } from './surface-kit.js';
import { dirOf } from './plan-shared.js';

const PART = /\.(shock|scenario|geomodel|geoparams|geolayer|geoformula|geoview|georeport|geograph)\.(?:[jt]sx|py|rs)$/i;
const PROJECT = /\.geo\.(?:[jt]sx|py|rs)$/i;
const dec = new TextDecoder();
const join = (...parts) => parts.filter(Boolean).join('/');
const partOf = p => PART.exec(String(p ?? ''))?.[1].toLowerCase() ?? null;
const stemOf = p => String(p ?? '').split('/').pop().replace(PART, '');
const pct = v => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : '?');
/** A month ('2028-03') as a count of months, and back. */
const monthsOf = d => { const m = /^(\d{4})-(\d{2})/.exec(String(d ?? '')); return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null; };
const monthName = n => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
const list = v => (Array.isArray(v) ? v : []);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** The project above a part: the nearest folder with a `<name>.geo.tsx`. → { root, path } or null. */
async function projectOf(s) {
    for (const d of foldersUp(s.path, 8)) {
        const entries = await s.ctx.source?.list?.(d).catch(() => null) ?? [];
        const f = entries.find(e => e.kind !== 'directory' && PROJECT.test(e.name));
        if (f)
            return { root: d, path: join(d, f.name) };
    }
    return null;
}
/** What another code file of the drive declares (a geo part's envelope), or null. */
const declaredAt = async (s, at) => (at ? (await s.declared(at))?.document ?? null : null);
/** A JSON file of the drive (a dataset, a run), or null. */
async function readJson(s, at) {
    const f = at ? await s.ctx.source?.read?.(at).catch(() => null) : null;
    try {
        return f ? JSON.parse(dec.decode(f.bytes)) : null;
    }
    catch {
        return null;
    }
}

/** Chips that edit a list attribute: each with its trash tool, and a row that adds one. */
function chipList(s, key, values, label, placeholder) {
    return h('div', { class: 'ds-chips', 'data-list': key },
        values.map((v, i) => h('span', { class: 'ds-chip-row', 'data-item': v }, chip(String(v)), removeTool(String(v), () => setData(s, key, values.filter((_, j) => j !== i))))),
        addRow(label, [[label, placeholder]], ([v]) => !values.includes(v) && setData(s, key, [...values, v])));
}
const setData = (s, k, v) => s.write({ ...s.doc, data: without(obj(s.doc.data), k, v) });
const setIn = (s, k, field, v) => setData(s, k, without(obj(obj(s.doc.data)[k]), field, v));

/** A span on a line from the month `from` to the month before `to`: `bars` [{ at, len, tone, label, data }], each placed as a share. */
function timeline(from, to, bars, ticks = true) {
    const span = Math.max(1, to - from);
    const left = m => `${Math.max(0, Math.min(100, ((m - from) / span) * 100))}%`;
    const width = (m, len) => `${Math.max(1.5, Math.min(100, ((Math.min(to, m + len) - Math.max(from, m)) / span) * 100))}%`;
    return h('div', { class: 'geo-timeline', 'data-timeline': `${monthName(from)}..${monthName(to - 1)}` },
        bars.map(b => h('div', { class: 'geo-lane', ...(b.data ?? {}) },
            h('span', { class: 'geo-lane-label' }, b.label),
            h('span', { class: 'geo-track' }, h('span', { class: `geo-bar ${b.tone ?? ''}`.trim(), style: `left:${left(b.at)};width:${width(b.at, b.len)}`, title: b.title ?? '' })))),
        ticks ? h('div', { class: 'geo-lane geo-ticks muted' }, h('span'), h('span', {}, h('span', {}, monthName(from)), h('span', {}, monthName(to - 1)))) : null);
}

/** The map card: the studio's own drawing of `layers`, or why it is not drawn. `spec()` → mapPicture's spec, or null. */
function mapCard(s, st, key, spec) {
    const holder = h('div', { class: 'geo-map', 'data-map': st.maps[key]?.state ?? 'loading' });
    const shown = st.maps[key];
    if (shown?.url)
        holder.append(h('img', { src: shown.url, alt: l10n('workbench.ui.geo-part-map-alt', 'The map of {name}', { name: s.doc.name ?? '' }) }));
    else if (shown?.state === 'none')
        holder.append(none(shown.why));
    else
        holder.append(none(l10n('workbench.ui.geo-part-map-drawing', 'Drawing the map…')));
    const want = JSON.stringify(spec());
    if (st.project && shown?.want !== want) {
        st.maps[key] = { ...(shown ?? {}), want, state: shown?.url ? 'ready' : 'loading' };
        drawMap(s, st, JSON.parse(want)).then(r => { if (st.maps[key]?.want === want) { st.maps[key] = { want, ...r }; s.draw(); } });
    }
    return card('map', 'globe', l10n('workbench.ui.geo-part-section-map', 'The map'), holder);
}
async function drawMap(s, st, spec) {
    try {
        const m = await importPreview('geoeconomics');
        if (typeof m.mapPicture !== 'function')
            throw Error(l10n('workbench.ui.geo-part-map-no-code', 'This build has no map drawing (run pnpm workbench:bundle)'));
        const read = async p => {
            const at = join(st.project.root, p), f = await s.ctx.source.read(at).catch(() => null);
            return f ? { address: at, path: at, name: at.split('/').pop(), bytes: f.bytes, version: f.version ?? null } : null;
        };
        const theme = globalThis.document?.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
        const pic = await m.mapPicture(spec, { width: 480, height: 270, theme, read });
        const blob = pic && typeof pic.convertToBlob === 'function' ? await pic.convertToBlob({ type: 'image/png' })
            : pic && typeof pic.toBlob === 'function' ? await new Promise(r => pic.toBlob(r, 'image/png')) : null;
        if (!blob)
            throw Error(l10n('workbench.ui.geo-part-map-no-canvas', 'This page cannot draw a canvas'));
        return { state: 'ready', url: URL.createObjectURL(blob) };
    }
    catch (e) {
        return { state: 'none', why: l10n('workbench.ui.geo-part-map-not-drawn', 'The map is not drawn here: {why}', { why: e?.message ?? String(e) }) };
    }
}
/** The project's camera and its last date, for a layer drawn alone. */
const projectCamera = st => obj(st.projectDoc?.data).defaultCamera ?? { centerLng: 20, centerLat: 20, scale: 300 };
const projectDate = st => obj(obj(st.projectDoc?.data).defaultDateRange).end ?? '2030-01';

// ── the views, one a kind ─────────────────────────────────────────────────────────────────────────────────────────

function shockView(s, st) {
    const d = obj(s.doc.data), start = monthsOf(d.start), lag = Number(d.implementationLagMonths ?? 0), dur = Number(d.durationMonths ?? 0);
    const permanent = !dur;
    const hit = card('target', 'crosshair', l10n('workbench.ui.geo-part-shock-what', 'What it hits'),
        h('div', { class: 'tp-row' }, field(l10n('workbench.ui.geo-part-shock-type', 'Kind of shock'), d.eventType, v => v && setData(s, 'eventType', v), { data: 'eventType' })),
        h('p', { class: 'ds-label' }, l10n('workbench.ui.geo-part-shock-targets', 'Targets: countries, ports, chokepoints or commodities')),
        chipList(s, 'targets', list(d.targets), l10n('workbench.ui.geo-part-add-target', 'Add a target'), 'cp-hormuz'));
    const hard = card('magnitude', 'adjust', l10n('workbench.ui.geo-part-shock-how', 'How hard, and how likely'),
        h('div', { class: 'geo-gauge', 'data-magnitude': String(d.magnitude ?? '') },
            h('span', { class: `geo-gauge-fill${Number(d.magnitude) < 0 ? ' neg' : ''}`, style: `width:${Math.min(100, Math.abs(Number(d.magnitude) || 0) * 100)}%` }),
            h('strong', {}, pct(d.magnitude))),
        h('div', { class: 'tp-row' },
            field(l10n('workbench.ui.geo-part-shock-magnitude', 'Magnitude (a signed share: -0.3 is 30% less)'), d.magnitude, v => typeof v === 'number' && setData(s, 'magnitude', v), { kind: 'number', data: 'magnitude' }),
            field(l10n('workbench.ui.geo-part-shock-probability', 'Probability (0 to 1)'), d.probability, v => setData(s, 'probability', v), { kind: 'number', data: 'probability' })),
        flag(l10n('workbench.ui.geo-part-shock-enabled', 'In the runs of its scenarios'), d.enabled !== false, v => setData(s, 'enabled', v ? true : false), { data: 'enabled' }));
    const when = card('timing', 'history', l10n('workbench.ui.geo-part-shock-when', 'When'),
        start === null ? none(l10n('workbench.ui.geo-part-shock-no-start', 'It names no start month.')) : timeline(start, start + lag + (permanent ? Math.max(12, lag + 12) : dur) + 1, [
            ...(lag ? [{ at: start, len: lag, tone: 'lag', label: l10n('workbench.ui.geo-part-shock-lag', 'Takes effect'), data: { 'data-lag': String(lag) } }] : []),
            { at: start + lag, len: permanent ? 1e6 : dur, tone: permanent ? 'open' : '', label: permanent ? l10n('workbench.ui.geo-part-shock-permanent', 'From then on') : l10n('workbench.ui.geo-part-shock-lasts', '{n, plural, one {# month} other {# months}}', { n: dur }), data: { 'data-duration': String(dur) } },
        ]),
        h('div', { class: 'tp-row' },
            field(l10n('workbench.ui.geo-part-shock-start', 'Start month'), d.start, v => v && setData(s, 'start', v), { data: 'start', placeholder: '2028-03' }),
            field(l10n('workbench.ui.geo-part-shock-lag-months', 'Months before it takes effect'), d.implementationLagMonths, v => setData(s, 'implementationLagMonths', v), { kind: 'number', data: 'implementationLagMonths' }),
            field(l10n('workbench.ui.geo-part-shock-duration', 'Months it lasts (0: from then on)'), d.durationMonths, v => setData(s, 'durationMonths', v), { kind: 'number', data: 'durationMonths' })));
    const moves = card('moves', 'chart', l10n('workbench.ui.geo-part-shock-moves', 'The series it moves'),
        chipList(s, 'affectedVariables', list(d.affectedVariables), l10n('workbench.ui.geo-part-add-variable', 'Add a series'), 'oil-price'),
        h('p', { class: 'ds-label' }, l10n('workbench.ui.geo-part-shock-through', 'Through')),
        chipList(s, 'transmissionChannels', list(d.transmissionChannels), l10n('workbench.ui.geo-part-add-channel', 'Add a channel'), 'shipping'),
        h('p', { class: 'ds-label' }, l10n('workbench.ui.geo-part-shock-in', 'In the scenarios')),
        st.scenarios === null ? none(l10n('workbench.ui.geo-part-finding', 'Finding them…'))
            : st.scenarios.length ? h('ul', { class: 'ds-list', 'data-scenarios': '' }, st.scenarios.map(p => h('li', { 'data-scenario': p }, fileLink(s, p))))
                : none(l10n('workbench.ui.geo-part-shock-no-scenario', 'No scenario beside it holds it.')));
    const notes = card('notes', 'comment', l10n('workbench.ui.geo-part-notes', 'Notes'),
        field(l10n('workbench.ui.geo-part-notes', 'Notes'), d.notes, v => setData(s, 'notes', v), { kind: 'long', data: 'notes' }));
    return [hit, hard, when, moves, notes];
}

function scenarioView(s, st) {
    const d = obj(s.doc.data), th = obj(d.timeHorizon), from = monthsOf(th.start), to = monthsOf(th.end);
    const events = list(d.events);
    const shocks = events.map(ref => ({ ref, at: st.at(ref), doc: st.parts?.[st.at(ref)] }));
    const lanes = shocks.map(x => {
        const e = obj(x.doc?.data), start = monthsOf(e.start), lag = Number(e.implementationLagMonths ?? 0), dur = Number(e.durationMonths ?? 0);
        return start === null ? null : { at: start + lag, len: dur || 1e6, tone: e.enabled === false ? 'off' : (dur ? '' : 'open'), label: x.doc?.name ?? stemOf(x.ref), title: `${e.eventType ?? ''} ${pct(e.magnitude)}`, data: { 'data-lane': x.ref } };
    }).filter(Boolean);
    const line = card('timeline', 'history', l10n('workbench.ui.geo-part-scenario-timeline', 'Its shocks on its horizon'),
        from === null || to === null ? none(l10n('workbench.ui.geo-part-scenario-no-horizon', 'It names no horizon.'))
            : lanes.length ? timeline(from, to + 1, lanes) : none(st.parts === null ? l10n('workbench.ui.geo-part-finding', 'Finding them…') : l10n('workbench.ui.geo-part-scenario-no-shocks', 'It holds no shock yet.')),
        h('div', { class: 'tp-row' },
            field(l10n('workbench.ui.geo-part-scenario-baseline', 'Baseline month'), d.baselineDate, v => v && setData(s, 'baselineDate', v), { data: 'baselineDate', placeholder: '2028-03' }),
            field(l10n('workbench.ui.geo-part-scenario-from', 'Horizon from'), th.start, v => v && setIn(s, 'timeHorizon', 'start', v), { data: 'timeHorizon.start' }),
            field(l10n('workbench.ui.geo-part-scenario-to', 'To'), th.end, v => v && setIn(s, 'timeHorizon', 'end', v), { data: 'timeHorizon.end' })));
    const rows = shocks.map((x, i) => {
        const e = obj(x.doc?.data);
        return { data: { 'data-shock': x.ref }, cells: [fileLink(s, x.at, x.doc?.name ?? stemOf(x.ref)), e.eventType ?? (x.doc === undefined ? unknown(l10n('workbench.ui.geo-part-unread', 'The file was not read')) : ''), e.start ?? '', pct(e.magnitude), e.enabled === false ? chip(l10n('workbench.ui.geo-part-off', 'Off'), { tone: 'warn' }) : chip(l10n('workbench.ui.geo-part-on', 'On'), { tone: 'good' }), removeTool(x.doc?.name ?? x.ref, () => setData(s, 'events', events.filter((_, j) => j !== i)))] };
    });
    const list_ = card('shocks', 'zap', l10n('workbench.ui.geo-part-scenario-shocks', 'Shocks'),
        rows.length ? table([l10n('workbench.ui.geo-part-shock', 'Shock'), l10n('workbench.ui.geo-part-kind', 'Kind'), l10n('workbench.ui.geo-part-start', 'Start'), l10n('workbench.ui.geo-part-magnitude', 'Magnitude'), '', ''], rows, { 'data-shocks': '' }) : null,
        addRow(l10n('workbench.ui.geo-part-add-shock', 'Add a shock'), [[l10n('workbench.ui.geo-part-shock-file', 'Its file'), './shocks/closure.shock.tsx']], ([v]) => !events.includes(v) && setData(s, 'events', [...events, v])));
    const refs = (key, glyph, title, empty) => card(key, glyph, title,
        list(d[key]).length ? h('ul', { class: 'ds-list', [`data-${key}`]: '' }, list(d[key]).map((ref, i) => h('li', { 'data-ref': ref }, fileLink(s, st.at(ref)), removeTool(stemOf(ref), () => setData(s, key, list(d[key]).filter((_, j) => j !== i))))))
            : none(empty));
    const parent = d.parentScenario ? h('p', { class: 'ds-line', 'data-parent': d.parentScenario }, icon('branch', 12), l10n('workbench.ui.geo-part-scenario-parent', 'Branched from'), ' ', fileLink(s, st.at(d.parentScenario))) : null;
    const tags = card('tags', 'tag', l10n('workbench.ui.geo-part-tags', 'Tags'), parent, chipList(s, 'tags', list(d.tags), l10n('workbench.ui.geo-part-add-tag', 'Add a tag'), 'energy'));
    return [line, list_, refs('models', 'cpu', l10n('workbench.ui.geo-part-scenario-models', 'Models it runs'), l10n('workbench.ui.geo-part-scenario-no-models', 'It runs no model yet.')),
        refs('parameterSets', 'sliders', l10n('workbench.ui.geo-part-scenario-params', 'Parameter sets'), l10n('workbench.ui.geo-part-scenario-no-params', 'Each model runs at its defaults.')), tags];
}

function modelView(s) {
    const d = obj(s.doc.data), ps = obj(d.parameterSchema), names = Object.keys(ps);
    const setParam = (name, k, v) => typeof v === 'number' && setData(s, 'parameterSchema', { ...ps, [name]: { ...obj(ps[name]), [k]: v } });
    const about = card('runtime', 'cpu', l10n('workbench.ui.geo-part-model-runtime', 'What runs it'),
        h('div', { class: 'tp-row' },
            field(l10n('workbench.ui.geo-part-model-runtime-field', 'Runtime'), d.runtime, v => v && setData(s, 'runtime', v), { data: 'runtime' }),
            field(l10n('workbench.ui.geo-part-model-version', 'Version'), d.version, v => v && setData(s, 'version', v), { data: 'version' })),
        h('p', { class: 'ds-label' }, l10n('workbench.ui.geo-part-model-answers', 'The shocks it answers')),
        chipList(s, 'compatibleEvents', list(d.compatibleEvents), l10n('workbench.ui.geo-part-add-event-kind', 'Add a kind of shock'), 'tariff'));
    const params = card('parameters', 'sliders', l10n('workbench.ui.geo-part-model-parameters', 'Its parameters'),
        names.length ? table([l10n('workbench.ui.geo-part-parameter', 'Parameter'), l10n('workbench.ui.geo-part-default', 'Default'), l10n('workbench.ui.geo-part-min', 'Min'), l10n('workbench.ui.geo-part-max', 'Max'), l10n('workbench.ui.geo-part-calibrated', 'Calibrated')],
            names.map(n => ({ data: { 'data-parameter': n }, cells: [h('code', {}, n),
                ...['default', 'min', 'max'].map(k => field(l10n('workbench.ui.geo-part-param-field', '{field} of {name}', { field: k, name: n }), obj(ps[n])[k], v => setParam(n, k, v), { kind: 'number', data: `parameterSchema.${n}.${k}` })),
                d.validation?.params?.[n] !== undefined ? String(d.validation.params[n]) : ''] })), { 'data-parameters': '' })
            : none(l10n('workbench.ui.geo-part-model-no-parameters', 'It takes no parameter.')));
    const fit = d.validation ? card('validation', 'checks', l10n('workbench.ui.geo-part-model-validation', 'Its backtest'),
        h('dl', { class: 'ds-facts', 'data-validation': '' },
            h('dt', {}, l10n('workbench.ui.geo-part-model-calibrated-at', 'Calibrated')), h('dd', {}, d.validation.calibratedAt),
            h('dt', {}, l10n('workbench.ui.geo-part-model-mae', 'Mean absolute error')), h('dd', {}, String(d.validation.mae)),
            h('dt', {}, l10n('workbench.ui.geo-part-model-direction', 'Direction right')), h('dd', {}, pct(d.validation.directionAccuracy)),
            h('dt', {}, l10n('workbench.ui.geo-part-model-episodes', 'Episodes')), h('dd', {}, list(d.validation.episodes).join(', '))))
        : card('validation', 'checks', l10n('workbench.ui.geo-part-model-validation', 'Its backtest'), none(l10n('workbench.ui.geo-part-model-not-calibrated', 'Not calibrated: the studio\'s calibration writes its fit here.')));
    const texts = (key, glyph, title, add) => card(key, glyph, title,
        h('ul', { class: 'ds-list', [`data-${key}`]: '' }, list(d[key]).map((t, i) => h('li', { class: 'ds-row' }, h('span', { class: 'ds-grow' }, t), removeTool(t.slice(0, 40), () => setData(s, key, list(d[key]).filter((_, j) => j !== i)))))),
        addRow(add, [[add, '']], ([v]) => setData(s, key, [...list(d[key]), v])));
    return [about, params, fit,
        texts('assumptions', 'info', l10n('workbench.ui.geo-part-model-assumptions', 'It assumes'), l10n('workbench.ui.geo-part-add-assumption', 'Add an assumption')),
        texts('limitations', 'question', l10n('workbench.ui.geo-part-model-limitations', 'It does not'), l10n('workbench.ui.geo-part-add-limitation', 'Add a limitation')),
        texts('citations', 'scroll', l10n('workbench.ui.geo-part-model-citations', 'Sources'), l10n('workbench.ui.geo-part-add-citation', 'Add a source'))];
}

function paramsView(s, st) {
    const d = obj(s.doc.data), values = obj(d.values), model = st.model, schema = obj(obj(model?.doc?.data).parameterSchema);
    const names = [...new Set([...Object.keys(values), ...Object.keys(schema)])];
    const of = card('model', 'cpu', l10n('workbench.ui.geo-part-params-for', 'For the model'),
        h('div', { class: 'tp-row' }, field(l10n('workbench.ui.geo-part-params-model', 'Model'), d.forModel, v => v && setData(s, 'forModel', v), { data: 'forModel' })),
        model?.path ? h('p', { class: 'ds-line', 'data-model': model.path }, icon('cpu', 12), fileLink(s, model.path)) : st.model === null ? none(l10n('workbench.ui.geo-part-finding', 'Finding them…'))
            : h('p', { class: 'ds-line' }, unknown(l10n('workbench.ui.geo-part-params-no-model', 'No model of that name in the project\'s models folder'))));
    const rows = names.map(n => {
        const p = obj(schema[n]), v = values[n], set = v !== undefined, out = set && p.min !== undefined && (v < p.min || v > p.max);
        return { data: { 'data-value': n, ...(out ? { 'data-out': '' } : {}) }, cells: [h('code', {}, n),
            field(l10n('workbench.ui.geo-part-value-of', 'The value of {name}', { name: n }), v, x => setData(s, 'values', without(values, n, x)), { kind: 'number', data: `values.${n}`, placeholder: p.default !== undefined ? String(p.default) : '' }),
            p.default !== undefined ? String(p.default) : '', p.min !== undefined ? `${p.min} – ${p.max}` : '',
            out ? chip(l10n('workbench.ui.geo-part-out-of-bounds', 'Out of its bounds'), { tone: 'warn' }) : set ? '' : h('span', { class: 'muted' }, l10n('workbench.ui.geo-part-at-default', 'At its default'))] };
    });
    const set = card('values', 'sliders', l10n('workbench.ui.geo-part-params-values', 'Its values'),
        rows.length ? table([l10n('workbench.ui.geo-part-parameter', 'Parameter'), l10n('workbench.ui.geo-part-value', 'Value'), l10n('workbench.ui.geo-part-default', 'Default'), l10n('workbench.ui.geo-part-bounds', 'Bounds'), ''], rows, { 'data-values': '' }) : none(l10n('workbench.ui.geo-part-params-none', 'It sets no value.')),
        addRow(l10n('workbench.ui.geo-part-add-value', 'Set a value'), [[l10n('workbench.ui.geo-part-parameter', 'Parameter'), 'priceElasticity'], [l10n('workbench.ui.geo-part-value', 'Value'), '0.3']],
            ([n, v]) => Number.isFinite(Number(v)) && setData(s, 'values', { ...values, [n]: Number(v) })));
    return [of, set];
}

function layerView(s, st) {
    const d = obj(s.doc.data), ds = st.dataset, ramp = list(obj(d.scale).ramp);
    const rel = st.project ? s.path.slice(st.project.root ? st.project.root.length + 1 : 0) : s.path;
    const map = mapCard(s, st, 'layer', () => ({ camera: projectCamera(st), layers: [rel], current: projectDate(st), files: { [rel]: { ok: true, file: s.doc } } }));
    const look = card('look', 'palette', l10n('workbench.ui.geo-part-layer-look', 'How it is drawn'),
        h('div', { class: 'tp-row' },
            field(l10n('workbench.ui.geo-part-layer-renderer', 'Drawn as'), d.renderer, v => v && setData(s, 'renderer', v), { data: 'renderer', placeholder: l10n('workbench.ui.choropleth', 'Choropleth') }),
            field(l10n('workbench.ui.geo-part-layer-category', 'Category'), d.category, v => setData(s, 'category', v), { data: 'category' }),
            field(l10n('workbench.ui.geo-part-layer-units', 'Units'), d.units, v => setData(s, 'units', v), { data: 'units' }),
            field(l10n('workbench.ui.geo-part-layer-opacity', 'Opacity (0 to 1)'), d.opacity, v => setData(s, 'opacity', v), { kind: 'number', data: 'opacity' })),
        flag(l10n('workbench.ui.geo-part-layer-visible', 'Shown'), d.visible !== false, v => setData(s, 'visible', v ? true : false), { data: 'visible' }),
        h('div', { class: 'ds-line', 'data-scale': obj(d.scale).kind ?? '' }, icon('heat', 12), l10n('workbench.ui.geo-part-layer-scale', 'A {kind} scale', { kind: obj(d.scale).kind ?? 'linear' }),
            h('span', { class: 'geo-ramp', style: `background:linear-gradient(90deg,${ramp.map(r => `${r.color} ${(r.t ?? 0) * 100}%`).join(',') || 'transparent, transparent'})` })));
    const source = d.sourceDataset ?? d.sourceFormula ?? null;
    const from = card('source', 'database', l10n('workbench.ui.geo-part-layer-source', 'What it shows'),
        source ? h('p', { class: 'ds-line', 'data-source': source }, icon(d.sourceFormula ? 'braces' : 'database', 12), fileLink(s, st.at(source))) : none(l10n('workbench.ui.geo-part-layer-no-source', 'It names no dataset or formula.')),
        ds ? h('dl', { class: 'ds-facts', 'data-dataset': '' },
            h('dt', {}, l10n('workbench.ui.geo-part-units', 'Units')), h('dd', {}, obj(ds.data).units ?? ''),
            h('dt', {}, l10n('workbench.ui.geo-part-entities', 'Of each')), h('dd', {}, obj(ds.data).entityKind ?? ''),
            h('dt', {}, l10n('workbench.ui.geo-part-observations', 'Observations')), h('dd', { 'data-observations': String(list(obj(ds.data).observations).length) }, String(list(obj(ds.data).observations).length)),
            h('dt', {}, l10n('workbench.ui.geo-part-source', 'Source')), h('dd', {}, obj(obj(ds.data).provenance).source ?? unknown(l10n('workbench.ui.geo-part-no-provenance', 'The dataset names no source'))),
            h('dt', {}, l10n('workbench.ui.geo-part-licence', 'Licence')), h('dd', {}, obj(obj(ds.data).provenance).license ?? unknown(l10n('workbench.ui.geo-part-no-licence', 'The dataset names no licence'))))
            : null);
    return [map, from, look];
}

function formulaView(s, st) {
    const d = obj(s.doc.data), inputs = obj(d.inputs), names = Object.keys(inputs);
    // The names the expression uses that are not a function's name (a name before "(").
    const used = [...String(d.expression ?? '').matchAll(/([A-Za-z_]\w*)\s*(\()?/g)].filter(m => !m[2]).map(m => m[1]);
    const missing = [...new Set(used.filter(n => !names.includes(n)))];
    const terms = card('terms', 'braces', l10n('workbench.ui.geo-part-formula-terms', 'Its terms'),
        names.length ? table([l10n('workbench.ui.geo-part-term', 'Term'), l10n('workbench.ui.geo-part-from', 'From'), l10n('workbench.ui.geo-part-units', 'Units'), ''],
            names.map(n => ({ data: { 'data-term': n }, cells: [h('code', {}, n), fileLink(s, st.at(inputs[n])),
                st.units[n] === undefined ? none('…') : st.units[n] ?? unknown(l10n('workbench.ui.geo-part-no-units', 'The file names no units')),
                removeTool(n, () => setData(s, 'inputs', without(inputs, n)))] })), { 'data-terms': '' })
            : none(l10n('workbench.ui.geo-part-formula-no-terms', 'It reads no dataset yet.')),
        missing.length ? h('p', { class: 'ds-line', 'data-missing': missing.join(',') }, chip(l10n('workbench.ui.geo-part-formula-missing', 'Not a term: {names}', { names: missing.join(', ') }), { tone: 'warn' })) : null,
        addRow(l10n('workbench.ui.geo-part-add-term', 'Add a term'), [[l10n('workbench.ui.geo-part-term', 'Term'), 'gdp'], [l10n('workbench.ui.geo-part-from', 'From'), 'datasets/macro/gdp.dataset']],
            ([n, at]) => at && !names.includes(n) && setData(s, 'inputs', { ...inputs, [n]: at })));
    const expr = card('expression', 'code', l10n('workbench.ui.geo-part-formula-expression', 'What it computes'),
        h('p', { class: 'geo-expression', 'data-expression': d.expression ?? '' }, h('code', {}, d.expression ?? ''), ' ', icon('arrow-right', 12), ' ', h('strong', { 'data-output-unit': d.outputUnit ?? '' }, d.outputUnit ?? unknown(l10n('workbench.ui.geo-part-no-output-unit', 'It names no unit')))),
        h('div', { class: 'tp-row' },
            field(l10n('workbench.ui.geo-part-formula-expression-field', 'Expression'), d.expression, v => v && setData(s, 'expression', v), { data: 'expression' }),
            field(l10n('workbench.ui.geo-part-formula-output-unit', 'Unit of the result'), d.outputUnit, v => setData(s, 'outputUnit', v), { data: 'outputUnit' }),
            field(l10n('workbench.ui.geo-part-formula-missing-value', 'A missing value (propagate, zero or skip)'), d.missingValue, v => setData(s, 'missingValue', v), { data: 'missingValue' })));
    return [expr, terms];
}

function viewView(s, st) {
    const d = obj(s.doc.data), cam = obj(d.camera), layers = list(d.enabledLayers), over = obj(d.layerOverrides), tl = obj(d.timeline);
    const map = mapCard(s, st, 'view', () => ({ camera: { centerLng: cam.centerLng ?? 0, centerLat: cam.centerLat ?? 0, scale: cam.scale ?? 300 }, layers, current: tl.current ?? projectDate(st), overrides: over }));
    const camera = card('camera', 'crosshair', l10n('workbench.ui.geo-part-view-camera', 'Where it looks'),
        h('div', { class: 'tp-row' },
            field(l10n('workbench.ui.geo-part-view-lng', 'Longitude'), cam.centerLng, v => typeof v === 'number' && setIn(s, 'camera', 'centerLng', v), { kind: 'number', data: 'camera.centerLng' }),
            field(l10n('workbench.ui.geo-part-view-lat', 'Latitude'), cam.centerLat, v => typeof v === 'number' && setIn(s, 'camera', 'centerLat', v), { kind: 'number', data: 'camera.centerLat' }),
            field(l10n('workbench.ui.geo-part-view-scale', 'Zoom'), cam.scale, v => typeof v === 'number' && setIn(s, 'camera', 'scale', v), { kind: 'number', data: 'camera.scale' }),
            field(l10n('workbench.ui.geo-part-view-date', 'Date shown'), tl.current, v => v && setIn(s, 'timeline', 'current', v), { data: 'timeline.current' })),
        d.selection ? h('p', { class: 'ds-line', 'data-selection': `${d.selection.kind}:${d.selection.id}` }, icon('pin', 12), l10n('workbench.ui.geo-part-view-selected', '{kind} {id} is selected', { kind: d.selection.kind, id: d.selection.id })) : null,
        obj(d.comparison).enabled ? h('p', { class: 'ds-line', 'data-comparison': '' }, icon('diff', 12), l10n('workbench.ui.geo-part-view-compares', 'Compares with'), ' ', fileLink(s, st.at(d.comparison.scenarioPath))) : null);
    const setOver = (p, k, v) => setData(s, 'layerOverrides', { ...over, [p]: without(obj(over[p]), k, v) });
    const order = card('layers', 'layers', l10n('workbench.ui.geo-part-view-layers', 'Its layers, bottom first'),
        layers.length ? table([l10n('workbench.ui.geo-part-layer', 'Layer'), l10n('workbench.ui.geo-part-shown', 'Shown'), l10n('workbench.ui.geo-part-opacity', 'Opacity'), ''],
            layers.map((p, i) => ({ data: { 'data-layer': p }, cells: [fileLink(s, st.at(p)),
                flag(l10n('workbench.ui.geo-part-shown', 'Shown'), obj(over[p]).visible !== false, v => setOver(p, 'visible', v ? undefined : false), { data: `layerOverrides.${i}.visible` }),
                field(l10n('workbench.ui.geo-part-opacity-of', 'The opacity of {name}', { name: stemOf(p) }), obj(over[p]).opacity, v => setOver(p, 'opacity', v), { kind: 'number', data: `layerOverrides.${i}.opacity`, placeholder: l10n('workbench.ui.geo-part-its-own', 'Its own') }),
                removeTool(stemOf(p), () => setData(s, 'enabledLayers', layers.filter((_, j) => j !== i)))] })), { 'data-layers': '' })
            : none(l10n('workbench.ui.geo-part-view-no-layers', 'It shows no layer.')),
        addRow(l10n('workbench.ui.geo-part-add-layer', 'Add a layer'), [[l10n('workbench.ui.geo-part-layer', 'Layer'), 'layers/macro/gdp.geolayer.tsx']], ([p]) => !layers.includes(p) && setData(s, 'enabledLayers', [...layers, p])));
    return [map, camera, order];
}

function reportView(s, st) {
    const d = obj(s.doc.data), blocks = list(d.blocks);
    const setBlock = (i, k, v) => setData(s, 'blocks', blocks.map((b, j) => (j === i ? without(b, k, v) : b)));
    const sections = blocks.map((b, i) => {
        const tools = h('div', { class: 'toolbar' }, removeTool(l10n('workbench.ui.geo-part-section-n', 'Section {n}', { n: i + 1 }), () => setData(s, 'blocks', blocks.filter((_, j) => j !== i))));
        if (b.kind === 'markdown') {
            const heading = /^#+\s+(.+)$/m.exec(b.text ?? '')?.[1] ?? l10n('workbench.ui.geo-part-report-text', 'Text');
            return h('li', { class: 'ds-sub', 'data-block': String(i), 'data-kind': 'markdown' }, h('div', { class: 'ds-line' }, icon('type', 14), h('strong', { class: 'ds-grow' }, heading), tools),
                field(l10n('workbench.ui.geo-part-report-text-of', 'The text of section {n}', { n: i + 1 }), b.text, v => setBlock(i, 'text', v), { kind: 'long', data: `blocks.${i}.text` }));
        }
        return h('li', { class: 'ds-sub', 'data-block': String(i), 'data-kind': 'ref', 'data-ref': b.path },
            h('div', { class: 'ds-line' }, icon(kindOf(b.path)?.icon ?? 'link', 14), h('strong', { class: 'ds-grow' }, b.title || stemOf(b.path) || b.path), chip(b.refType ?? ''),
                b.frozen ? chip(l10n('workbench.ui.geo-part-report-frozen', 'Frozen'), { glyph: 'pin', title: b.hash ?? '' }) : chip(l10n('workbench.ui.geo-part-report-live', 'Live'), { tone: 'good', title: l10n('workbench.ui.geo-part-report-live-why', 'Drawn from the file as it is now') }), tools),
            h('div', { class: 'tp-row' }, fileLink(s, st.at(b.path)),
                field(l10n('workbench.ui.geo-part-report-title-of', 'The title of section {n}', { n: i + 1 }), b.title, v => setBlock(i, 'title', v), { data: `blocks.${i}.title` })),
            b.frozen && b.snapshot ? h('p', { class: 'muted' }, b.snapshot) : null);
    });
    return [card('sections', 'doc', l10n('workbench.ui.geo-part-report-sections', 'Its sections'),
        sections.length ? h('ol', { class: 'ds-list', 'data-sections': '' }, sections) : none(l10n('workbench.ui.geo-part-report-empty', 'It has no section yet.')),
        addRow(l10n('workbench.ui.geo-part-add-section', 'Add a section'), [[l10n('workbench.ui.geo-part-report-text', 'Text'), '## Findings']], ([t]) => setData(s, 'blocks', [...blocks, { kind: 'markdown', text: t }])))];
}

function graphView(s) {
    const d = obj(s.doc.data), nodes = list(d.nodes), edges = list(d.edges);
    const W = 420, H = 240, R = Math.min(W, H) / 2 - 28, at = new Map(nodes.map((n, i) => [n.id, [W / 2 + R * Math.cos((2 * Math.PI * i) / Math.max(1, nodes.length) - Math.PI / 2), H / 2 + R * Math.sin((2 * Math.PI * i) / Math.max(1, nodes.length) - Math.PI / 2)]]));
    const NS = 'http://www.w3.org/2000/svg', el = (tag, attrs, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); e.append(...kids); return e; };
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'geo-graph', 'data-graph': `${nodes.length}:${edges.length}`, role: 'img', 'aria-label': l10n('workbench.ui.geo-part-graph-alt', '{nodes} nodes and {edges} edges', { nodes: nodes.length, edges: edges.length }) },
        ...edges.filter(e => at.has(e.from) && at.has(e.to)).map(e => el('line', { x1: at.get(e.from)[0], y1: at.get(e.from)[1], x2: at.get(e.to)[0], y2: at.get(e.to)[1], 'stroke-width': 1 + Math.min(4, Math.abs(Number(e.weight) || 0) * 3), class: 'geo-edge' })),
        ...nodes.map(n => el('g', { class: 'geo-node', transform: `translate(${at.get(n.id)[0]},${at.get(n.id)[1]})` }, el('circle', { r: 7 }), el('text', { y: -11, 'text-anchor': 'middle' }, n.label ?? n.id))));
    const setNode = (i, k, v) => s.write({ ...s.doc, data: { ...d, nodes: nodes.map((n, j) => (j === i ? without(n, k, v) : n)) } });
    const setEdge = (i, k, v) => s.write({ ...s.doc, data: { ...d, edges: edges.map((e, j) => (j === i ? without(e, k, v) : e)) } });
    return [card('drawing', 'graph', l10n('workbench.ui.geo-part-graph-drawing', 'The graph'), nodes.length ? svg : none(l10n('workbench.ui.geo-part-graph-empty', 'It has no node yet.'))),
        card('nodes', 'nodes', l10n('workbench.ui.geo-part-graph-nodes', 'Nodes'),
            nodes.length ? table([l10n('workbench.ui.geo-part-id', 'ID'), l10n('workbench.ui.geo-part-label', 'Label'), l10n('workbench.ui.geo-part-kind', 'Kind'), ''], nodes.map((n, i) => ({ data: { 'data-node': n.id }, cells: [h('code', {}, n.id),
                field(l10n('workbench.ui.geo-part-label-of', 'The label of {id}', { id: n.id }), n.label, v => v && setNode(i, 'label', v), { data: `nodes.${i}.label` }),
                field(l10n('workbench.ui.geo-part-kind-of', 'The kind of {id}', { id: n.id }), n.kind, v => setNode(i, 'kind', v), { data: `nodes.${i}.kind` }),
                removeTool(n.label ?? n.id, () => s.write({ ...s.doc, data: { ...d, nodes: nodes.filter((_, j) => j !== i), edges: edges.filter(e => e.from !== n.id && e.to !== n.id) } }))] }))) : null,
            addRow(l10n('workbench.ui.geo-part-add-node', 'Add a node'), [[l10n('workbench.ui.geo-part-id', 'ID'), 'SA'], [l10n('workbench.ui.geo-part-label', 'Label'), l10n('workbench.ui.saudi-arabia', 'Saudi Arabia')]],
                ([id, label]) => !nodes.some(n => n.id === id) && s.write({ ...s.doc, data: { ...d, nodes: [...nodes, { id, label: label || id }], edges } }))),
        card('edges', 'path', l10n('workbench.ui.geo-part-graph-edges', 'Edges'),
            edges.length ? table([l10n('workbench.ui.geo-part-from', 'From'), l10n('workbench.ui.geo-part-to', 'To'), l10n('workbench.ui.geo-part-weight', 'Weight'), l10n('workbench.ui.geo-part-label', 'Label'), ''], edges.map((e, i) => ({ data: { 'data-edge': `${e.from}>${e.to}` }, cells: [e.from, e.to,
                field(l10n('workbench.ui.geo-part-weight-of', 'The weight of {from} to {to}', { from: e.from, to: e.to }), e.weight, v => setEdge(i, 'weight', v), { kind: 'number', data: `edges.${i}.weight` }),
                field(l10n('workbench.ui.geo-part-edge-label-of', 'The label of {from} to {to}', { from: e.from, to: e.to }), e.label, v => setEdge(i, 'label', v), { data: `edges.${i}.label` }),
                removeTool(`${e.from} → ${e.to}`, () => s.write({ ...s.doc, data: { ...d, nodes, edges: edges.filter((_, j) => j !== i) } }))] }))) : none(l10n('workbench.ui.geo-part-graph-no-edges', 'It has no edge yet.')),
            addRow(l10n('workbench.ui.geo-part-add-edge', 'Add an edge'), [[l10n('workbench.ui.geo-part-from', 'From'), 'SA'], [l10n('workbench.ui.geo-part-to', 'To'), 'CN']],
                ([from, to]) => to && s.write({ ...s.doc, data: { ...d, nodes, edges: [...edges, { from, to }] } })))];
}

const VIEWS = { shock: shockView, scenario: scenarioView, geomodel: modelView, geoparams: paramsView, geolayer: layerView, geoformula: formulaView, geoview: viewView, georeport: reportView, geograph: graphView };

/** What each view reads beside its file, once the part is read: the shocks of a scenario, a layer's dataset … */
async function gather(kind, s, st) {
    const d = obj(s.doc.data);
    if (kind === 'scenario') {
        const parts = {};
        await Promise.all(list(d.events).map(async ref => { const at = st.at(ref); parts[at] = await declaredAt(s, at); }));
        st.parts = parts;
    }
    else if (kind === 'shock') {
        // The scenarios beside it: in its folder and the one above (a scenario's shocks/ folder).
        const found = [];
        for (const dir of [dirOf(s.path), dirOf(dirOf(s.path))]) {
            const entries = await s.ctx.source?.list?.(dir).catch(() => []) ?? [];
            for (const e of entries.filter(x => /\.scenario\.(?:[jt]sx|py|rs)$/i.test(x.name))) {
                const at = join(dir, e.name), sc = await declaredAt(s, at);
                const refs = list(obj(sc?.data).events);
                if (refs.some(r => (/^\.\.?\//.test(r) ? refFrom(at, r) : join(st.project?.root, r)) === s.path))
                    found.push(at);
            }
        }
        st.scenarios = found;
    }
    else if (kind === 'geoparams') {
        const dir = join(st.project?.root, 'models'), entries = await s.ctx.source?.list?.(dir).catch(() => []) ?? [];
        const f = entries.find(e => e.name.replace(PART, '') === d.forModel && partOf(e.name) === 'geomodel');
        st.model = f ? { path: join(dir, f.name), doc: await declaredAt(s, join(dir, f.name)) } : false;
    }
    else if (kind === 'geolayer') {
        st.dataset = d.sourceDataset ? await readJson(s, st.at(d.sourceDataset)) : null;
    }
    else if (kind === 'geoformula') {
        const units = {};
        await Promise.all(Object.entries(obj(d.inputs)).map(async ([n, ref]) => {
            const at = st.at(ref);
            const j = /\.dataset$/.test(at ?? '') ? await readJson(s, at) : await declaredAt(s, at);
            units[n] = obj(j?.data).units ?? obj(j?.data).outputUnit ?? null;
        }));
        st.units = units;
    }
}

function mountPart(container, file, ctx) {
    const st = { project: undefined, projectDoc: null, parts: null, scenarios: null, model: null, dataset: null, units: {}, maps: {} };
    let kind = null, gathered = '';
    function render(s) {
        kind = partOf(s.path);
        st.at = ref => (!ref ? null : /^\.\.?\//.test(ref) || !st.project ? refFrom(s.path, ref) : join(st.project.root, ref));
        const d = s.doc, k = kindOf(s.path);
        const head = surfaceHead({
            glyph: k?.icon ?? 'globe', title: d.name || stemOf(s.path), data: { 'data-part-name': '', 'data-geo-kind': kind },
            sub: st.project ? l10n('workbench.ui.geo-part-sub', '{kind} of {project}', { kind: k?.label ?? kind, project: st.project.path.split('/').pop().replace(PROJECT, '') })
                : st.project === null ? l10n('workbench.ui.geo-part-no-project', '{kind}: no geo project above this file', { kind: k?.label ?? kind }) : k?.label ?? kind,
            chips: [
                kind === 'shock' && obj(d.data).eventType ? chip(obj(d.data).eventType, { glyph: 'zap' }) : null,
                kind === 'shock' && obj(d.data).enabled === false ? chip(l10n('workbench.ui.geo-part-off', 'Off'), { tone: 'warn' }) : null,
                kind === 'scenario' ? chip(l10n('workbench.ui.geo-part-n-shocks', '{n, plural, one {# shock} other {# shocks}}', { n: list(obj(d.data).events).length }), { glyph: 'zap' }) : null,
                kind === 'geolayer' && obj(d.data).category ? chip(obj(d.data).category, { glyph: 'layers' }) : null,
                kind === 'geomodel' && obj(d.data).runtime ? chip(obj(d.data).runtime, { glyph: 'cpu' }) : null,
            ],
            tools: [st.project ? tool('globe', l10n('workbench.ui.geo-part-open-studio', 'Open the project in the geo studio'), () => s.open(st.project.path), { 'data-open-project': st.project.path }) : null],
        });
        const name = card('name', 'tag', l10n('workbench.ui.geo-part-name', 'Name'),
            field(l10n('workbench.ui.geo-part-name', 'Name'), d.name, v => v && s.write({ ...d, name: v }), { data: 'name' }));
        // A change that a gathered read depends on reads again (a scenario's shocks, a layer's dataset).
        const deps = JSON.stringify([obj(d.data).events, obj(d.data).forModel, obj(d.data).sourceDataset, obj(d.data).inputs]);
        if (st.project !== undefined && deps !== gathered) {
            gathered = deps;
            gather(kind, s, st).then(() => s.draw(), () => s.draw());
        }
        return [head, ...(VIEWS[kind]?.(s, st) ?? []), name];
    }
    return codeSurface(container, file, ctx, {
        id: 'geo-part', render,
        ready: async s => {
            st.project = await projectOf(s);
            st.projectDoc = st.project ? await declaredAt(s, st.project.path) : null;
            s.draw();
        },
    });
}

export default {
    id: 'geo-part', name: 'Geo-part', icon: 'globe', extensions: [], match: path => PART.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountPart(container, file, ctx),
};

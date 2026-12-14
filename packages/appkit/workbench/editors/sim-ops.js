/**
 * A plant in the simulation editor (an `operations` system, docs/factories.md § 2, docs/formats.md § factories): the same
 * scene view, run and tabs as any simulation. This adds what a plant needs to them, an inspection mode and its edits:
 *
 * - over the view: each plant's readout (its clock, takt, throughput, work in process, OEE and bottleneck, each said to be
 *   simulated), and a tag at each station and each location the scene places (a station's fixture zone or its first
 *   machine, a location's zone): the station's state as its colour and its tooltip, a location's count;
 * - the Run tab: the stations (state, shares of the window, queue, OEE), the stock and work in process of each
 *   location, the orders, the events with playback (any past moment of the run, read from the events alone,
 *   `opsReplay`), and a forecast from the same engine in a worker of its own;
 * - the Design tab: a station (its machines, its in and out: the connections between machines, its failures) and an
 *   item's routing (each op's station, cycle, setup and inspection), and an op's cell measured a level below.
 *
 * Nothing is drawn from primitives here: the scene draws what the design places (its machines as units, its parts as
 * bodies, sim-ops-bridge.js); this adds words and colours on top of it.
 *
 * An edit goes three ways at once: into the design's code (the file stays the source of truth), to the running engine as
 * an `ops_set` command (the plant changes as it runs, and an open run records it with its principal), and into a fresh
 * forecast beside the one before it.
 */
import { h, tool as toolButton, notice } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { drawSeries } from './sim-views.js';
import { SIM_WORKER, SIM_RAPIER } from '../sim-page.js';
import { replicaId } from '../replica.js';
import { forecastSim, measureCellSim } from '../../../runtime/adapters/sim-session.js';
import { startSimRun } from '../../../runtime/adapters/sim-run.js';
import { resolveSim } from '../../../domain/world/sim.js';
import { resolvedOps, opsSizing, opsReplay, cellEdits, machinesOf, availabilityOf, OPS_RULES, OPS_STATES, CELL_OWNS } from '../../../domain/world/sim-ops.js';
import { metricLabel } from '../../../domain/world/factory.js';
import { editOps, editOpsSystem } from '../../../domain/world/scene-edits.js';
import { mountFactoryDesignPanel } from './factory-design.js';

const HORIZONS = [['8h', 28800], ['1d', 86400], ['3d', 259200]];
/** A machine state's colour (the stack light's), by OPS_STATES. */
export const OPS_COLORS = Object.freeze({ idle: '#8f9499', starved: '#d9a13b', ready: '#5b8fdb', active: '#4cae76', blocked: '#e6893a', faulted: '#d94b45', maintenance: '#9b6fd0', 'e-stopped': '#b3261e' });
const num = (v, digits = 3) => (Number.isFinite(v) ? String(+v.toPrecision(digits)) : '–');
const whole = v => (Number.isFinite(v) ? Math.round(v).toLocaleString() : '–');
const pct = v => `${Math.round((Number.isFinite(v) ? v : 0) * 100)}%`;
function clock(seconds) {
    const d = Math.floor(seconds / 86400), m = Math.floor(seconds % 86400 / 60);
    return l10n('workbench.ui.ops-clock', 'Day {day} {hour}:{minute}', { day: d + 1, hour: String(Math.floor(m / 60)).padStart(2, '0'), minute: String(m % 60).padStart(2, '0') });
}
/** A state's words, for a person. */
const STATE_WORDS = () => ({ idle: l10n('workbench.ui.ops-state-idle', 'Idle'), starved: l10n('workbench.ui.ops-state-starved', 'Starved'), ready: l10n('workbench.ui.ops-state-ready', 'Ready'), active: l10n('workbench.ui.ops-state-active', 'Active'), blocked: l10n('workbench.ui.ops-state-blocked', 'Blocked'), faulted: l10n('workbench.ui.ops-state-faulted', 'Faulted'), maintenance: l10n('workbench.ui.ops-state-maintenance', 'Maintenance'), 'e-stopped': l10n('workbench.ui.ops-state-e-stopped', 'E-stopped') });
/** An event as one line a person reads. */
function eventText(e) {
    const t = clock(e.t), what = { start: l10n('workbench.ui.ops-ev-start', '{machine} starts {op} on {entity}', { machine: e.machine, op: e.op, entity: e.entity }), finish: l10n('workbench.ui.ops-ev-finish', '{machine} finishes {op} on {entity}', { machine: e.machine, op: e.op, entity: e.entity }), complete: l10n('workbench.ui.ops-ev-complete', '{entity} finished, in {to}', { entity: e.entity, to: e.to }), fail: l10n('workbench.ui.ops-ev-fail', '{machine} failed', { machine: e.machine }), repair: l10n('workbench.ui.ops-ev-repair', '{machine} repaired', { machine: e.machine }), scrap: l10n('workbench.ui.ops-ev-scrap', '{entity} scrapped at {station}', { entity: e.entity, station: e.station }), rework: l10n('workbench.ui.ops-ev-rework', '{entity} sent to rework at {station}', { entity: e.entity, station: e.station }), move: l10n('workbench.ui.ops-ev-move', '{entity} moved from {from} to {to}', { entity: e.entity, from: e.from, to: e.to }), arrive: l10n('workbench.ui.ops-ev-arrive', '{entity} arrived in {to}', { entity: e.entity, to: e.to }), ship: l10n('workbench.ui.ops-ev-ship', '{entity} shipped', { entity: e.entity }), close: l10n('workbench.ui.ops-ev-close', 'Order {order} done, {late} s late', { order: e.order, late: whole(e.late_s) }), estop: e.on ? l10n('workbench.ui.ops-ev-estop-on', '{machine} e-stopped', { machine: e.machine }) : l10n('workbench.ui.ops-ev-estop-off', '{machine} reset', { machine: e.machine }), set: l10n('workbench.ui.ops-ev-set', 'The plant was changed: {edit}', { edit: JSON.stringify(e.edit) }), maintain: l10n('workbench.ui.ops-ev-maintain', '{machine} maintained', { machine: e.machine }), state: l10n('workbench.ui.ops-ev-state', '{machine} is {state}', { machine: e.machine, state: STATE_WORDS()[e.state] ?? e.state }), produce: l10n('workbench.ui.ops-ev-produce', '{entity} made at {station}', { entity: e.entity, station: e.station }), consume: l10n('workbench.ui.ops-ev-consume', '{entity} goes into {into}', { entity: e.entity, into: e.into }), inspect: e.pass ? l10n('workbench.ui.ops-ev-inspect-pass', '{entity} passed at {station}', { entity: e.entity, station: e.station }) : l10n('workbench.ui.ops-ev-inspect-fail', '{entity} failed at {station}', { entity: e.entity, station: e.station }), assign: l10n('workbench.ui.ops-ev-assign', '{member} takes task {task}', { member: e.member, task: e.task }), done: l10n('workbench.ui.ops-ev-done', '{member} done with task {task}', { member: e.member, task: e.task }), release: l10n('workbench.ui.ops-ev-release', 'Order {order} released: {qty} {item}', { order: e.order, qty: e.qty, item: e.item }), tool: l10n('workbench.ui.ops-ev-tool', '{machine} changed its tool', { machine: e.machine }) }[e.ev] ?? l10n('workbench.ui.ops-ev-other', '{ev}', { ev: e.ev });
    return `${t} · ${what}`;
}

/**
 * `readCell(ref)` → { scene, devices, of, runs } of the design an op's cell names (a ref from this file), or throws why
 * not; `runs`: { sink, ofRef, runRef(id) } where the cell's runs are written beside its design, or null. Without
 * `readCell` a cell is shown and not measured. `principal()`: who measures it.
 */
export function opsSurface({ scene, values, sceneView, wrap, root, session, layout, schedule, writeDoc, fileName, section, readCell = null, principal = () => 'person:local' }) {
    const plants = scene.systems.map((y, index) => ({ y, index })).filter(x => x.y.kind === 'operations').map(({ y, index }) => ({ id: y.id, index, spec: resolvedOps(y, scene.parameters, values) }));
    const several = plants.length > 1, plantOf = id => plants.find(p => p.id === id), words = STATE_WORDS();
    const basis = metricLabel({ reality: 'simulation', level: 'synthetic' });
    let picked = null, pickedRoute = null, frameOf = null, shownAt = -1, events = [], total = 0, playback = null, lastFetch = -Infinity, recorded = null;
    /** A number of a plant in this frame, by its name. */
    function reader(frame, id) {
        const y = layout()?.systems.find(s => s.id === id);
        if (!y)
            return null;
        const at = new Map(y.state.map((n, i) => [n, y.at + i]));
        return n => frame[at.get(n)];
    }
    const set = (c, text) => { c.lastChild.textContent = text; };
    const chip = (glyph, key, title) => h('span', { class: 'ev-sim-chip', title, 'data-ops': key }, icon(glyph, 12), h('span', { class: 'ev-sim-chip-v' }, '–'));
    // ---- over the view: a readout row a plant, the tags at its stations and locations, the colours' legend
    const robots = new Map((scene.robots ?? []).map(r => [r.id, r]));
    for (const p of plants) {
        p.hud = { clock: chip('history', 'clock', l10n('workbench.ui.ops-clock-title', 'The time on the plant floor (working time)')), takt: chip('step', 'takt', l10n('workbench.ui.ops-takt-title', 'Takt: the working seconds a finished unit is due every, from the orders')),
            rate: chip('fast-forward', 'throughput', l10n('workbench.ui.ops-rate-title', 'Finished units per working hour, over the last window')), wip: chip('box', 'wip', l10n('workbench.ui.ops-wip-title', 'Units in process: started and not finished, scrapped or shipped')),
            oee: chip('histogram', 'oee', l10n('workbench.ui.ops-oee-title', 'OEE so far: ideal cycle seconds of the good units over the planned time')), limit: chip('crosshair', 'bottleneck', ''),
            basis: h('span', { class: 'ev-sim-chip ev-ops-basis', 'data-ops-basis': basis.basis, title: l10n('workbench.ui.ops-basis-title', 'Every number here comes from a simulated run: never a measurement of a real plant') }, l10n('workbench.ui.ops-simulated', 'Simulated')) };
        p.hudRow = h('div', { class: 'ev-sim-readout', 'data-ops-system': p.id }, ...(several ? [h('strong', { class: 'ev-ops-sys' }, p.id)] : []), ...Object.values(p.hud));
        // Where each station and location stands in the scene: its zone, else its first machine's unit (m).
        p.places = new Map();
        for (const st of p.spec.stations) {
            const r = st.zone ? st.zone.center : robots.get(machinesOf(st)[0])?.at;
            if (r)
                p.places.set(`station:${st.id}`, r);
        }
        for (const l of p.spec.locations)
            if (l.zone)
                p.places.set(`location:${l.id}`, l.zone.center);
        p.tags = new Map([...p.places.keys()].map(k => {
            const [kind, id] = k.split(':'), x = kind === 'station' ? p.spec.stations.find(s => s.id === id) : p.spec.locations.find(l => l.id === id);
            const dot = h('i', { class: 'ev-ops-dot' }), text = h('span', {}, x.label ?? id);
            const el = h(kind === 'station' ? 'button' : 'span', { class: `ev-ops-tag ev-ops-tag ev-ops-${kind}`, type: kind === 'station' ? 'button' : undefined, 'data-ops-tag': id, onClick: kind === 'station' ? () => pick(p.id, id) : undefined }, dot, text, h('b', { class: 'ev-ops-count' }));
            return [k, { el, dot }];
        }));
    }
    const legend = h('div', { class: 'ev-ops-legend' }, ...OPS_STATES.map(k => h('span', {}, h('i', { style: { background: OPS_COLORS[k] } }), words[k])));
    const tags = h('div', { class: 'ev-ops-tags' }, ...plants.flatMap(p => [...p.tags.values()].map(t => t.el)));
    wrap.append(tags, h('div', { class: 'ev-ops-hud', 'data-ops-hud': '' }, ...plants.map(p => p.hudRow), legend));
    // ---- the Run tab: stations, stock, orders, events with playback, the forecast
    for (const p of plants) {
        p.rows = new Map(p.spec.stations.map(s => {
            const seg = k => h('i', { style: { background: OPS_COLORS[k], width: '0' } }), bars = { active: seg('active'), blocked: seg('blocked'), starved: seg('starved'), faulted: seg('faulted') }, note = h('span', { class: 'ev-ops-n' }), dot = h('i', { class: 'ev-ops-dot' });
            const el = h('button', { class: 'ev-ops-row', type: 'button', 'data-ops-station': s.id, 'data-ops-system': p.id, onClick: () => pick(p.id, s.id) }, dot, h('span', { class: 'ev-ops-name' }, s.label ?? s.id), note, h('span', { class: 'ev-ops-bar', 'aria-hidden': 'true' }, ...Object.values(bars)));
            return [s.id, { el, bars, note, dot }];
        }));
        p.stock = new Map(p.spec.locations.map(l => {
            const fill = h('i', { style: { background: OPS_COLORS.active, width: '0' } }), note = h('span', { class: 'ev-ops-n' });
            return [l.id, { el: h('div', { class: 'ev-ops-row ev-ops-location', 'data-ops-location': l.id }, h('span', { class: 'ev-ops-name' }, l.label ?? l.id), note, h('span', { class: 'ev-ops-bar', 'aria-hidden': 'true' }, fill)), fill, note }];
        }));
        p.orders = new Map((p.spec.orders ?? []).map(o => {
            const note = h('span', { class: 'ev-ops-n' });
            return [o.id, { el: h('div', { class: 'ev-ops-row ev-ops-order', 'data-ops-order': o.id }, h('span', { class: 'ev-ops-name' }, o.label ?? o.id), note), note }];
        }));
    }
    const runSections = plants.flatMap(p => [
        // i18n-ignore: 'chart', 'box' and 'list' are the sections' glyph names (icons.js), not words
        section('chart', several ? l10n('workbench.ui.ops-stations-of', 'Stations of {system}', { system: p.id }) : l10n('workbench.ui.ops-stations', 'Stations'), null, ...[...p.rows.values()].map(r => r.el)),
        section(l10n('workbench.ui.box', 'Box'), l10n('workbench.ui.ops-stock', 'Stock and work in process'), null, ...[...p.stock.values()].map(r => r.el)),
        ...(p.orders.size ? [section(l10n('workbench.ui.checks-2', 'Checks'), l10n('workbench.ui.ops-orders', 'Work orders'), null, ...[...p.orders.values()].map(r => r.el))] : [])
    ]);
    // The events of the run, newest last, and playback: a past moment of the plant, read from its events alone.
    const eventList = h('ol', { class: 'ev-ops-events', 'data-ops-events': '' }), scrub = h('input', { type: 'range', min: 0, max: 0, step: 1, value: 0, 'aria-label': l10n('workbench.ui.ops-playback', 'A moment of the run to show'), 'data-ops-scrub': '', onInput: () => replayAt(Number(scrub.value)) });
    const live = toolButton('play', l10n('workbench.ui.ops-live', 'Back to the plant as it runs now'), () => { playback = null; root.dataset.opsPlayback = ''; scrub.value = scrub.max; repaint(); }, { 'data-ops-live': '' });
    const playSaid = h('div', { class: 'ev-sim-cap', 'data-ops-played': '', 'aria-live': 'polite' });
    // i18n-ignore: a glyph name
    const eventsSection = section('history', l10n('workbench.ui.ops-events', 'Events and playback'), h('span', { class: 'ev-ops-tools' }, scrub, live), playSaid, eventList);
    const horizon = h('select', { 'aria-label': l10n('workbench.ui.ops-horizon', 'How far ahead to forecast'), 'data-ops-horizon': '', onChange: () => forecast() }, ...HORIZONS.map(([k, s]) => h('option', { value: s, selected: k === '1d' }, { '8h': l10n('workbench.ui.ops-8-hours', '8 hours'), '1d': l10n('workbench.ui.ops-1-day', '1 day'), '3d': l10n('workbench.ui.ops-3-days', '3 days') }[k])));
    const chart = h('canvas', { class: 'ev-sim-chart', 'aria-label': l10n('workbench.ui.ops-forecast-chart', 'Forecast of finished units per hour'), 'data-ops-chart': '' }), said = h('div', { class: 'ev-sim-cap', 'data-ops-forecast': '', 'aria-live': 'polite' });
    const again = toolButton('refresh', l10n('workbench.ui.ops-forecast-again', 'Forecast again from now'), () => forecast(), { 'data-ops-run': '' });
    // i18n-ignore: a glyph name
    const forecastSection = section('history', l10n('workbench.ui.ops-forecast', 'Forecast'), h('span', { class: 'ev-ops-tools' }, horizon, again), chart, said);
    // ---- the Design tab: a station and its connections; an item's routing
    const pickEl = h('select', { 'aria-label': l10n('workbench.ui.ops-pick-station', 'A station of the plant'), 'data-ops-pick': '', onChange: () => { const [sys, st] = pickEl.value ? pickEl.value.split('/') : []; pick(sys ?? null, st ?? null); } });
    const note = h('div', { class: 'ev-sim-cap', 'data-ops-note': '', 'aria-live': 'polite' }), sizing = h('div', { class: 'ev-sim-cap', 'data-ops-sizing': '' });
    const numberField = (key, label, step, onSet) => { const input = h('input', { type: 'number', step, min: 0, 'aria-label': label, 'data-ops-field': key, onChange: () => { const t = input.value.trim(), v = t === '' ? null : Number(t); if (v === null || Number.isFinite(v))
        onSet(key, v); } }); return { input, el: h('label', { class: 'ev-ops-field' }, h('span', {}, label), input) }; };
    const locationField = (key, label) => { const sel = h('select', { 'aria-label': label, 'data-ops-field': key, onChange: () => void editStation({ [key]: sel.value }) }); return { input: sel, el: h('label', { class: 'ev-ops-field' }, h('span', {}, label), sel) }; };
    const stationFields = {
        machines: numberField('machines', l10n('workbench.ui.ops-machines', 'Machines'), 1, (k, v) => void editStation({ [k]: v })),
        in: locationField('in', l10n('workbench.ui.ops-takes-from', 'Takes from')), out: locationField('out', l10n('workbench.ui.ops-puts-to', 'Puts to')),
        mtbf_s: numberField('mtbf_s', l10n('workbench.ui.ops-mtbf-s', 'MTBF (s)'), 'any', (k, v) => void editStation({ [k]: v })), mttr_s: numberField('mttr_s', l10n('workbench.ui.ops-mttr-s', 'MTTR (s)'), 'any', (k, v) => void editStation({ [k]: v }))
    };
    const addBtn = toolButton('plus', l10n('workbench.ui.ops-add-machine', 'Add a machine to this station'), () => { const s = current(); if (s)
        void editStation(s.units ? { units: [...s.units, `${s.id}-${s.units.length + 1}`] } : { machines: s.machines + 1 }); }, { 'data-ops-add': '' });
    const inspector = h('div', { class: 'ev-ops-inspector', hidden: true }, h('div', { class: 'ev-ops-fields' }, ...Object.values(stationFields).map(f => f.el)), sizing);
    // i18n-ignore: a glyph name
    const stationSection = section('sliders', l10n('workbench.ui.ops-station', 'Station'), addBtn, pickEl, inspector);
    const routeEl = h('select', { 'aria-label': l10n('workbench.ui.ops-pick-routing', 'An item\'s routing'), 'data-ops-routing': '', onChange: () => { pickedRoute = routeEl.value || null; fillRoute(); } });
    const opsEl = h('div', { class: 'ev-ops-ops', 'data-ops-ops': '' });
    // i18n-ignore: a glyph name
    const routeSection = section('path', l10n('workbench.ui.ops-routing', 'Routing'), routeEl, opsEl, note);
    const current = () => picked ? plantOf(picked.system)?.spec.stations.find(s => s.id === picked.station) ?? null : null;
    function fill() {
        pickEl.replaceChildren(h('option', { value: '' }, l10n('workbench.ui.ops-no-station', 'No station picked')), ...plants.flatMap(p => p.spec.stations.map(s => h('option', { value: `${p.id}/${s.id}`, selected: picked?.system === p.id && picked.station === s.id }, several ? `${p.id} · ${s.label ?? s.id}` : s.label ?? s.id))));
        const s = current();
        inspector.hidden = !s;
        addBtn.disabled = !s;
        for (const p of plants)
            for (const [id, r] of p.rows)
                r.el.classList.toggle('on', picked?.system === p.id && id === picked.station);
        if (s) {
            const p = plantOf(picked.system), locs = p.spec.locations;
            for (const k of ['in', 'out'])
                stationFields[k].input.replaceChildren(...locs.map(l => h('option', { value: l.id, selected: s[k] === l.id }, l.label ?? l.id)));
            stationFields.machines.input.value = machinesOf(s).length;
            stationFields.machines.input.disabled = !!s.units;
            stationFields.machines.input.title = s.units ? l10n('workbench.ui.ops-machines-are-units', 'Its machines are units of the design: add one with the button, or place it in the code') : '';
            for (const k of ['mtbf_s', 'mttr_s'])
                stationFields[k].input.value = s[k] ?? '';
            const row = opsSizing(p.spec).find(x => x.id === s.id);
            sizing.textContent = row.rate_per_h > 0 ? l10n('workbench.ui.ops-sizing', 'For the orders: {needed} machines at 85% planned load; now loaded {load}. Availability {availability}.', { needed: row.machines_needed, load: pct(row.load), availability: pct(availabilityOf(s)) }) : l10n('workbench.ui.ops-sizing-no-demand', 'No order states a due time, so nothing sizes it. Availability {availability}.', { availability: pct(availabilityOf(s)) });
        }
        const p0 = plantOf(picked?.system) ?? plants[0];
        routeEl.replaceChildren(...p0.spec.routings.map(r => h('option', { value: r.item, selected: (pickedRoute ?? p0.spec.routings[0].item) === r.item }, l10n('workbench.ui.ops-routing-of', 'Routing of {item}', { item: p0.spec.items.find(i => i.id === r.item)?.label ?? r.item }))));
        fillRoute();
    }
    function fillRoute() {
        const p = plantOf(picked?.system) ?? plants[0], r = p.spec.routings.find(x => x.item === (pickedRoute ?? p.spec.routings[0].item));
        opsEl.replaceChildren(...(r?.ops ?? []).map(op => {
            const owned = new Set(CELL_OWNS.filter(k => op.cell?.measured?.[k] !== undefined));
            const sel = h('select', { 'aria-label': l10n('workbench.ui.ops-op-station', 'The station of op {op}', { op: op.id }), 'data-ops-op-station': op.id, onChange: () => void editOp(r.item, op.id, { station: sel.value }) }, ...p.spec.stations.map(s => h('option', { value: s.id, selected: s.id === op.station }, s.label ?? s.id)));
            const n = (key, label, value, onSet) => { const input = h('input', { type: 'number', step: 'any', min: 0, value: value ?? '', 'aria-label': label, 'data-ops-op-field': `${op.id}.${key}`, disabled: owned.has(key), title: owned.has(key) ? l10n('workbench.ui.ops-owned-by-cell', 'Measured by its cell: open the cell again, or remove it to set this here') : '', onChange: () => { const t = input.value.trim(), v = t === '' ? null : Number(t); if (v === null || Number.isFinite(v))
                onSet(v); } }); return h('label', { class: 'ev-ops-field' }, h('span', {}, label), input); };
            const cell = op.cell ? toolButton('layers', l10n('workbench.ui.ops-open-cell', 'Open the cell: run it a level below and take its cycle time, failures and energy'), () => void openCell(r.item, op), { 'data-ops-open-cell': op.id, disabled: !readCell }) : null;
            return h('div', { class: 'ev-ops-op', 'data-ops-op': op.id }, h('strong', {}, op.id, op.rework ? ` ${l10n('workbench.ui.ops-rework-op', '(rework)')}` : ''), h('label', { class: 'ev-ops-field' }, h('span', {}, l10n('workbench.ui.ops-at', 'At')), sel),
                n('cycle_s', l10n('workbench.ui.ops-cycle-s', 'Cycle (s)'), op.cycle_s, v => void editOp(r.item, op.id, { cycle_s: v })), n('setup_s', l10n('workbench.ui.ops-setup-s', 'Setup (s)'), op.setup_s, v => void editOp(r.item, op.id, { setup_s: v })),
                n('yield', l10n('workbench.ui.ops-yield', 'Yield'), op.inspect?.yield, v => void editOp(r.item, op.id, { inspect: v === null ? null : { ...(op.inspect ?? {}), yield: v } })), cell);
        }));
    }
    function pick(system, station) {
        picked = system && plantOf(system)?.spec.stations.some(s => s.id === station) ? { system, station } : null;
        root.dataset.opsPicked = picked ? `${picked.system}/${picked.station}` : '';
        note.replaceChildren();
        fill();
        schedule();
    }
    /** One change of the plant: into the code, into the running plant, then a forecast of what it does. */
    async function edit(system, change, { record = false } = {}) {
        const p = plantOf(system), cmd = { verb: 'ops_set', system, ...change };
        try {
            // Refused here or by the code, it never reaches the engine.
            const next = editOpsSystem(scene.systems[p.index], change), written = !!writeDoc;
            if (writeDoc)
                await writeDoc(d => editOps(d, { system, ...change }));
            scene.systems[p.index] = next;
            p.spec = resolvedOps(next, scene.parameters, values);
            if (session.layout) {
                const { verb, ...body } = cmd, r = await session.command(verb, body, { opens: record });
                if (r.error && !session.run)
                    throw Error(r.error);
            }
            note.replaceChildren(notice(written ? l10n('workbench.ui.ops-written', 'Written into {file}, and the plant runs with it', { file: fileName }) : l10n('workbench.ui.ops-not-written', 'The plant runs with it; this file cannot be written here, so it stays as it was'), 'muted'));
            root.dataset.opsWritten = JSON.stringify(change);
            fill();
            schedule();
            forecast({ keep: true });
        }
        catch (e) {
            root.dataset.opsRefused = e.message;
            note.replaceChildren(notice(l10n('workbench.ui.ops-refused', 'Not changed: {reason}', { reason: e.message }), 'error'));
            fill();
        }
    }
    const editStation = set => picked ? edit(picked.system, { station: picked.station, set }) : null;
    const editOp = (item, op, set) => edit((plantOf(picked?.system) ?? plants[0]).id, { routing: item, op, set });
    /** An op's cell, run a level below in a host of its own; what it measured becomes the op's (and its station's) values. */
    async function openCell(item, op) {
        if (!op.cell || !readCell)
            return;
        const system = (plantOf(picked?.system) ?? plants[0]).id;
        note.replaceChildren(notice(l10n('workbench.ui.ops-cell-running', 'Running the cell {design} for {seconds} s…', { design: op.cell.design, seconds: num(op.cell.seconds) }), 'muted'));
        root.dataset.opsCell = 'running';
        try {
            const { scene: cellScene, devices, of, runs } = await readCell(op.cell.design), { measured: _m, ...cell } = op.cell;
            const needsPhysics = (cellScene.bodies ?? []).length > 0 || (cellScene.robots ?? []).length > 0;
            const answer = await measureCellSim({ workerUrl: SIM_WORKER, ask: { scene: cellScene, cell, of, devices, record: !!runs, ...(needsPhysics ? { rapierUrl: SIM_RAPIER } : {}) } });
            const measured = { ...(runs ? answer.measured : answer), of: op.cell.design };
            if (runs) {
                // i18n-ignore: the run's title and end reason are fields of its records, written as the CLI writes them
                const rec = await startSimRun(runs.sink, { of: { address: of }, ofRef: runs.ofRef, scene: cellScene, values: resolveSim(cellScene).values, principal: principal(), replica: replicaId(), title: `cell of ${item}/${op.id}, measured`, settings: { cell: `${item}/${op.id}` } });
                try {
                    await rec.frames(new Uint8Array(answer.frames.buffer, answer.frames.byteOffset, answer.frames.byteLength));
                }
                finally {
                    // i18n-ignore: a record's field, not a word of the shell
                    await rec.close({ reason: 'the cell ran its seconds' });
                }
                measured.run = runs.runRef(rec.run.id);
            }
            // The station's failures first, then the op with its cell: each edit is a whole plant that holds.
            for (const e of cellEdits(plantOf(system).spec, item, op.id, measured))
                await edit(system, e, { record: true });
            root.dataset.opsCell = 'measured';
        }
        catch (e) {
            root.dataset.opsCell = 'failed';
            note.replaceChildren(notice(l10n('workbench.ui.ops-cell-failed', 'The cell was not measured: {reason}', { reason: e.message }), 'error'));
        }
    }
    // ---- the forecast: of the picked station's plant, else the first
    let asked = null, before = null, last = null;
    const forecastOf = () => plantOf(picked?.system) ?? plants[0];
    async function forecast({ keep = false } = {}) {
        if (!session.layout)
            return;
        asked?.abort();
        const control = asked = new AbortController(), p = forecastOf();
        before = keep && last?.system === p.id ? last : null;
        said.textContent = l10n('workbench.ui.ops-forecasting', 'Forecasting…');
        root.dataset.opsForecast = 'running';
        try {
            const { state } = await session.inspect('ops_state', { system: p.id });
            const result = await forecastSim({ workerUrl: SIM_WORKER, signal: control.signal, ask: { scene, overrides: values, system: p.id, from: state, horizon_s: Number(horizon.value), samples: 96 } });
            if (control !== asked)
                return;
            last = result;
            const made = x => x.final.completed - x.series.completed[0], rel = x => x.t.map(t => t - x.from_s), name = x => p.spec.stations[x.final.bottleneck]?.label ?? p.spec.stations[x.final.bottleneck]?.id;
            drawSeries(chart, [...(before ? [{ t: rel(before), v: before.series.throughput_per_h }] : []), { t: rel(last), v: last.series.throughput_per_h }], 0, last.horizon_s);
            const limit = name(last) ?? l10n('workbench.ui.ops-no-limit', 'No station');
            said.textContent = (several ? `${p.id}: ` : '') + (before ? l10n('workbench.ui.ops-forecast-compare', '{units} finished units ahead, against {before} before this change. Bottleneck at the end: {limit}. Simulated.', { units: whole(made(last)), before: whole(made(before)), limit }) : l10n('workbench.ui.ops-forecast-result', '{units} finished units ahead. Bottleneck at the end: {limit}. Simulated.', { units: whole(made(last)), limit }));
            root.dataset.opsForecast = 'done';
        }
        catch (e) {
            if (e.name === 'AbortError')
                return;
            said.textContent = l10n('workbench.ui.ops-forecast-failed', 'No forecast: {reason}', { reason: e.message });
            root.dataset.opsForecast = 'failed';
        }
    }
    // ---- the events and playback
    /** The event list as far as the plant has come: a replayed run's up to its drawn moment, the session's all it has sent. */
    function showEvents(upTo = Infinity) {
        const end = events.length ? events.at(-1).t : 0;
        scrub.max = String(Math.ceil(end));
        if (!playback)
            scrub.value = String(Math.ceil(Math.min(end, upTo)));
        const seen = upTo === Infinity ? events : events.filter(e => e.t <= upTo);
        eventList.replaceChildren(...seen.slice(-24).map(e => h('li', { 'data-ops-ev': e.ev }, eventText(e))));
        root.dataset.opsEvents = String(seen.length);
    }
    async function fetchEvents() {
        const p = plants[0];
        if (recorded)
            return;
        try {
            const r = await session.inspect('ops_events', { system: p.id, from: events.length });
            const got = r.read ?? r;
            events.push(...(got.events ?? []));
            total = got.total ?? events.length;
        }
        catch {
            return;
        }
        if (!recorded)
            showEvents();
    }
    function replayAt(t) {
        playback = opsReplay(events, t);
        root.dataset.opsPlayback = String(t);
        playSaid.textContent = l10n('workbench.ui.ops-played-at', 'The plant at {time}, read from its events', { time: clock(t) });
        repaint();
    }
    // ---- each frame
    function ruleText(rule, limit) {
        return { 'active-share': l10n('workbench.ui.ops-rule-active', '{station} is the bottleneck: of all stations it spends the largest share of its time working or down, and the least waiting on its neighbours', { station: limit }), 'demand-limited': l10n('workbench.ui.ops-rule-demand', 'No station limits the plant: every station is active under 85% of its time, so it waits for work'), none: l10n('workbench.ui.ops-rule-none', 'Too early to say: the first window has not closed') }[rule];
    }
    function paintTags() {
        if (!sceneView)
            return;
        for (const p of plants)
            for (const [k, t] of p.tags) {
                const at = p.places.get(k), pt = sceneView.project([at[0] * 1000, at[1] * 1000, at[2] * 1000 + 600]);
                t.el.hidden = !pt;
                if (pt)
                    t.el.style.transform = `translate(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px) translate(-50%, -100%)`;
            }
    }
    sceneView?.onDraw(paintTags);
    fill();
    root.dataset.ops = plants.map(p => p.id).join(' ');
    let lastM = null;
    function repaint() {
        if (lastM)
            plants.forEach(p => { const read = reader(lastM.frame, p.id); if (read)
                paintPlant(p, read, lastM); });
    }
    // ---- Factory Design Mode drawer (Section 3 & 5 interactive line experiments, CAD & operator workflow)
    const initialPlantId = plants[0]?.id === 'fulfilment' ? 'factory-d' : 'two-station-line';
    const factoryDesign = mountFactoryDesignPanel({
        plantId: initialPlantId,
        onApplyEdit(change) {
            const p0 = plants[0];
            if (!p0) return;
            const hasTarget =
                (change.location && p0.spec.locations.some(l => l.id === change.location)) ||
                (change.station && p0.spec.stations.some(s => s.id === change.station)) ||
                (change.routing && p0.spec.routings.some(r => r.item === change.routing && r.ops.some(o => o.id === change.op))) ||
                (change.order && (p0.spec.orders ?? []).some(o => o.id === change.order));
            if (hasTarget) void edit(p0.id, change);
        },
        onReplayAt(t) {
            if (events.length) replayAt(t);
        },
    });
    // i18n-ignore: 'layers' is a glyph name
    const factoryDesignSection = section('layers', l10n('workbench.ui.ops-factory-design', 'Factory design mode'), null, factoryDesign.el);
    return {
        runSections: [...runSections, eventsSection, forecastSection], designSections: [stationSection, routeSection, factoryDesignSection],
        factoryDesign,
        selectedMesh: () => null,
        picker: null,
        meshes() { return []; },
        paint(m) {
            const reads = plants.map(p => reader(m.frame, p.id));
            if (!reads[0])
                return;
            frameOf = reads[0];
            lastM = m;
            if (!last && !asked && session.layout)
                void forecast();
            // The numbers people read change a few times a second; the picture follows every frame.
            if (Math.abs(m.t - shownAt) < 0.25 && m.t >= shownAt)
                return;
            if (m.t - lastFetch > 1 || m.t < lastFetch) {
                lastFetch = m.t;
                void fetchEvents();
            }
            shownAt = m.t;
            if (recorded)
                showEvents(reads[0]('work_s'));
            plants.forEach((p, k) => paintPlant(p, reads[k], m));
            paintTags();
        },
        /**
         * A recorded run's plant (its `operations-<system>` stream's events, sim-ops.js opsEventsOf), shown as the run is
         * replayed: the list, stock and states follow the replayed frame's working clock. null: the session's again.
         */
        recorded(given) {
            recorded = given;
            events = given ? [...given] : [];
            total = events.length;
            playback = null;
            lastFetch = -Infinity;
            shownAt = -1;
            root.dataset.opsRecorded = given ? String(given.length) : '';
            root.dataset.opsPlayback = '';
            playSaid.textContent = given ? l10n('workbench.ui.ops-recorded', 'The recorded run\'s plant: {events} events, read from its operations stream', { events: whole(given.length) }) : '';
            showEvents();
        },
        /** The last frame's reader (of the first plant), for a check of what is drawn. */
        read: () => frameOf
    };
    function paintPlant(p, read, m) {
        const spec = p.spec, hud = p.hud, b = spec.stations[read('bottleneck')], rule = OPS_RULES[read('bottleneck_rule')], limit = b ? b.label ?? b.id : null, takt = read('takt_s'), rate = read('throughput_per_h');
        set(hud.clock, clock(read('work_s')));
        set(hud.takt, takt > 0 ? l10n('workbench.ui.ops-takt-value', 'Takt {seconds} s', { seconds: num(takt) }) : l10n('workbench.ui.ops-takt-none', 'No takt: no order is due'));
        set(hud.rate, l10n('workbench.ui.ops-rate-value', '{rate}/h', { rate: num(rate) }));
        set(hud.wip, l10n('workbench.ui.ops-wip-value', '{units} in process', { units: whole(read('wip')) }));
        set(hud.oee, l10n('workbench.ui.ops-oee-value', 'OEE {oee}', { oee: pct(read('oee')) }));
        set(hud.limit, limit ?? (rule === 'demand-limited' ? l10n('workbench.ui.ops-limit-demand', 'Waiting for work') : '–'));
        hud.limit.title = ruleText(rule, limit);
        hud.limit.classList.toggle('on', !!limit);
        if (p === plants[0]) {
            root.dataset.opsBottleneck = b?.id ?? '';
            root.dataset.opsRule = rule;
            root.dataset.opsCompleted = String(read('completed'));
        }
        // A station's state: the plant's now, or the moment the playback shows (each machine's, from the events).
        const stateOf = s => {
            if (playback) {
                const ms = machinesOf(s).map(id => playback.machines[id]?.state ?? 'idle');
                return { state: ms.sort((a, c) => ms.filter(x => x === c).length - ms.filter(x => x === a).length)[0], detail: machinesOf(s).map(id => `${id}: ${words[playback.machines[id]?.state ?? 'idle']}${playback.machines[id]?.reason ? ` (${playback.machines[id].reason})` : ''}`).join('\n') };
            }
            const state = OPS_STATES[read(`${s.id}.state`)] ?? 'idle';
            return { state, detail: '' };
        };
        for (const s of spec.stations) {
            const r = p.rows.get(s.id), u = read(`${s.id}.utilization`), bl = read(`${s.id}.blocked_share`), st = read(`${s.id}.starved_share`), dn = read(`${s.id}.down_share`), now = stateOf(s);
            r.bars.active.style.width = pct(u);
            r.bars.blocked.style.width = pct(bl);
            r.bars.starved.style.width = pct(st);
            r.bars.faulted.style.width = pct(dn);
            r.dot.style.background = OPS_COLORS[now.state];
            r.el.dataset.opsState = now.state;
            r.note.textContent = l10n('workbench.ui.ops-station-note', '{machines} × · {queue} waiting · OEE {oee}', { machines: read(`${s.id}.machines`), queue: whole(read(`${s.id}.queue`)), oee: pct(read(`${s.id}.oee`)) });
            r.el.title = l10n('workbench.ui.ops-station-title', '{state}. Over the window: active {active}, blocked {blocked}, starved or waiting {starved}, down {down}; {done} done, {scrap} scrapped. Simulated.', { state: words[now.state], active: pct(u), blocked: pct(bl), starved: pct(st), down: pct(dn), done: whole(read(`${s.id}.done`)), scrap: whole(read(`${s.id}.scrap`)) }) + (now.detail ? `\n${now.detail}` : '');
            r.el.classList.toggle('limit', s.id === b?.id);
            const tag = p.tags.get(`station:${s.id}`);
            if (tag) {
                tag.dot.style.background = OPS_COLORS[now.state];
                tag.el.title = r.el.title;
                tag.el.dataset.opsState = now.state;
            }
        }
        for (const l of spec.locations) {
            const r = p.stock.get(l.id), n = playback ? playback.counts[l.id] ?? 0 : read(`${l.id}.count`);
            r.fill.style.width = pct(n / l.capacity);
            r.note.textContent = l10n('workbench.ui.ops-location-note', '{count} of {capacity}', { count: whole(n), capacity: whole(l.capacity) });
            r.el.title = l10n('workbench.ui.ops-location-title', '{count} entities in {location}, room for {capacity}. Simulated.', { count: whole(n), location: l.label ?? l.id, capacity: whole(l.capacity) });
            const tag = p.tags.get(`location:${l.id}`);
            if (tag)
                tag.el.querySelector('.ev-ops-count').textContent = ` ${whole(n)}`;
        }
        for (const o of spec.orders ?? []) {
            const r = p.orders.get(o.id), done = read(`${o.id}.done`) ?? 0;
            r.note.textContent = l10n('workbench.ui.ops-order-note', '{done} of {qty}{due}', { done: whole(done), qty: whole(o.qty), due: o.due_s !== undefined ? ` · ${l10n('workbench.ui.ops-due', 'Due {time}', { time: clock(o.due_s) })}` : '' });
            r.el.classList.toggle('late', o.due_s !== undefined && read('work_s') > o.due_s && done < o.qty);
        }
    }
}

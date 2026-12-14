/**
 * Factory Design Mode UI surface for the CommandAGI Workbench (`core/packages/appkit/workbench/editors/factory-design.js`).
 *
 * Mounts an interactive engineering drawer/panel inside `opsSurface` (or standalone) exposing:
 *   - Searchable Product -> Operation -> Resource tree
 *   - Live parametric controls (buffer rack pockets, cut/finish cycles, demand, nest clearance, parallel finisher)
 *     with immediate dynamic recalculation, cache invalidation, and undo / redo / reset
 *   - Interactive completion-mark timeline + clickable blocked intervals (e.g. 80-85 s) + scrubbable `opsReplay`
 *     moment readout showing queued buffer parts, blocked machine hold, and downstream release operation
 *   - Baseline vs Candidate comparison table (wall_time or event alignment), downloadable JSON/CSV, shareable URL hash
 *   - CAD & layout clearance/reach validator with clickable fix previews + dimensioned orthographic SVG drawing
 *   - Typed local command bar ("try two more buffer slots without moving the mill") with deterministic parser disclosure
 *   - Operator hold -> engineering branch -> before/after work instruction -> disposition -> reopen workflow
 *   - Plant Switcher (`two-station-line` <-> `factory-d` with different IDs, cameras, and missing-sensor handling)
 *   - Compact presentation mode preset for 1280 x 720 and keyboard shortcuts
 */

import { h, tool as toolButton, notice, download as browserDownload } from '../dom.js';
import {
    TWO_STATION_PLANT_MAP,
    FACTORY_D_PLANT_MAP,
    SECTION3_SCENARIOS,
    createFactoryDesignSession,
    parseAndExecuteFactoryCommand,
} from '../../../domain/world/factory-design.js';

const PLANT_MAPS = {
    'two-station-line': TWO_STATION_PLANT_MAP,
    'factory-d': FACTORY_D_PLANT_MAP,
};

const STYLE_ID = 'cagi-factory-design-css';

function ensureStyles(doc) {
    if (!doc?.head || doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.fd-panel { display: flex; flex-direction: column; gap: 10px; font: 11px/1.4 var(--font-sans, system-ui, sans-serif); color: hsl(var(--text-1, 220 15% 18%)); }
.fd-panel[data-fd-compact="true"] { gap: 6px; font-size: 10px; }
.fd-panel[data-fd-compact="true"] .fd-hide-compact { display: none; }
.fd-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.fd-group { display: flex; flex-direction: column; gap: 6px; padding: 8px; border: 1px solid hsl(var(--border, 220 13% 86%)); border-radius: 6px; background: hsl(var(--bg-1, 0 0% 100%)); }
.fd-title { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-weight: 600; font-size: 11px; letter-spacing: .01em; }
.fd-mono { font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace); }
.fd-badge { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 999px; font: 600 9.5px var(--font-mono, monospace); background: hsl(var(--bg-2, 220 14% 94%)); color: hsl(var(--text-2, 220 10% 38%)); }
.fd-badge.warn { background: #fef3c7; color: #92400e; }
.fd-badge.ok { background: #dcfce7; color: #166534; }
.fd-badge.err { background: #fee2e2; color: #991b1b; }
.fd-btn { padding: 3px 8px; border: 1px solid hsl(var(--border, 220 13% 84%)); border-radius: 4px; background: hsl(var(--bg-2, 220 14% 96%)); color: inherit; font: 500 10.5px var(--font-sans, sans-serif); cursor: pointer; }
.fd-btn:hover { filter: brightness(0.96); }
.fd-btn:disabled { opacity: 0.45; cursor: default; }
.fd-btn.active { border-color: hsl(var(--accent, 217 91% 52%)); background: hsl(var(--accent, 217 91% 52%) / 0.14); font-weight: 600; }
.fd-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(112px, 1fr)); gap: 6px; }
.fd-field { display: flex; flex-direction: column; gap: 2px; font-size: 10px; color: hsl(var(--text-2, 220 10% 42%)); }
.fd-field input, .fd-field select { padding: 3px 6px; border: 1px solid hsl(var(--border, 220 13% 82%)); border-radius: 4px; background: hsl(var(--bg-1, 0 0% 100%)); color: inherit; font: 11px var(--font-mono, monospace); }
.fd-timeline { position: relative; height: 42px; border: 1px solid hsl(var(--border, 220 13% 84%)); border-radius: 5px; background: hsl(var(--bg-2, 220 14% 96%)); overflow: hidden; }
.fd-block-band { position: absolute; top: 4px; bottom: 16px; background: rgba(230, 137, 58, 0.72); border: 1px solid #c2410c; border-radius: 2px; cursor: pointer; padding: 0; }
.fd-block-band:hover { background: rgba(234, 88, 12, 0.92); }
.fd-mark { position: absolute; bottom: 2px; width: 2px; height: 12px; background: #16a34a; transform: translateX(-50%); cursor: pointer; border: 0; padding: 0; }
.fd-cursor { position: absolute; top: 0; bottom: 0; width: 2px; background: #2563eb; pointer-events: none; }
.fd-table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
.fd-table th, .fd-table td { text-align: left; padding: 3px 5px; border-bottom: 1px solid hsl(var(--border, 220 13% 90%)); }
.fd-table th { font-weight: 600; color: hsl(var(--text-2, 220 10% 42%)); }
.fd-tree { max-height: 120px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.fd-tree-item { display: flex; justify-content: space-between; gap: 6px; padding: 2px 5px; border: 0; border-radius: 3px; background: transparent; color: inherit; text-align: left; font-size: 10.5px; cursor: pointer; }
.fd-tree-item:hover, .fd-tree-item.on { background: hsl(var(--bg-2, 220 14% 93%)); }
.fd-cmd-row { display: flex; gap: 6px; }
.fd-cmd-row input { flex: 1; padding: 4px 7px; border: 1px solid hsl(var(--border, 220 13% 82%)); border-radius: 4px; font: 11px var(--font-sans, sans-serif); background: hsl(var(--bg-1, 0 0% 100%)); color: inherit; }
.fd-svg-wrap { border: 1px solid hsl(var(--border, 220 13% 86%)); border-radius: 4px; overflow: auto; background: #fafbfc; }
.fd-svg-wrap svg { width: 100%; height: auto; display: block; }
`;
    doc.head.append(style);
}

const fmt = v => (v === null || v === undefined ? '–' : typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v));
const fmtDelta = (v, unit = '') => {
    if (v === null || v === undefined || !Number.isFinite(v)) return '–';
    const r = Math.round(v * 100) / 100;
    return `${r > 0 ? '+' : ''}${r}${unit ? ` ${unit}` : ''}`;
};

/**
 * Mount the interactive Factory Design Mode panel.
 * Returns `{ el, session, refresh, dispose }`.
 */
export function mountFactoryDesignPanel({
    plantId = 'two-station-line',
    session: existingSession = null,
    onApplyEdit = null,
    onReplayAt = null,
    onDownload = browserDownload,
    compact = false,
} = {}) {
    const doc = typeof document !== 'undefined' ? document : null;
    ensureStyles(doc);

    const session = existingSession ?? createFactoryDesignSession({ plantMap: PLANT_MAPS[plantId] ?? TWO_STATION_PLANT_MAP });
    let isCompact = !!compact;
    let showDrawing = false;
    let treeQuery = '';
    let selectedNode = null;
    let lastNotice = null;
    let lastCommandResult = null;
    let lastShareHash = null;

    const container = h('div', {
        class: 'fd-panel',
        'data-fd-panel': '',
        'data-fd-plant': session.plantId,
        'data-fd-compact': String(isCompact),
        tabIndex: 0,
    });

    function syncExternalEdit(patch) {
        if (!onApplyEdit || session.plantId !== 'two-station-line') return;
        const map = session.adapter.plantMap.mapping;
        if (patch.bufferCapacity !== undefined) onApplyEdit({ location: map.bufferLoc, set: { capacity: patch.bufferCapacity } });
        if (patch.cutCycleS !== undefined) onApplyEdit({ routing: map.itemId, op: map.cutOpId, set: { cycle_s: patch.cutCycleS } });
        if (patch.finishCycleS !== undefined) onApplyEdit({ routing: map.itemId, op: map.finishOpId, set: { cycle_s: patch.finishCycleS } });
        if (patch.stationBMachines !== undefined) onApplyEdit({ station: map.downstreamStation, set: { machines: patch.stationBMachines } });
        if (patch.demandQty !== undefined) onApplyEdit({ order: map.orderId, set: { qty: patch.demandQty } });
    }

    function applyAndRender(patch, label = 'ui-edit') {
        const res = session.applyPatch(patch, { label });
        if (res.ok) {
            lastNotice = { tone: 'muted', text: `Applied ${label} (${res.revision}). Simulated run recomputed.` };
            syncExternalEdit(patch);
        } else {
            lastNotice = { tone: 'error', text: `Rejected (${res.preserved_revision} preserved): ${res.error}` };
        }
        render();
        return res;
    }

    function seekCursor(t) {
        const maxT = Math.max(1, session.getCurrentRun().last_s ?? 160);
        const clamped = Math.max(0, Math.min(maxT, Number(t)));
        session.setCursor(clamped);
        onReplayAt?.(clamped);
        render();
    }

    function onKeyDown(ev) {
        if (ev.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ev.target.tagName)) return;
        const mod = ev.metaKey || ev.ctrlKey;
        if (mod && ev.key.toLowerCase() === 'z' && !ev.shiftKey) {
            ev.preventDefault();
            if (session.canUndo) {
                session.undo();
                render();
            }
        } else if (mod && ev.key.toLowerCase() === 'z' && ev.shiftKey) {
            ev.preventDefault();
            if (session.canRedo) {
                session.redo();
                render();
            }
        } else if (ev.key === '[') {
            ev.preventDefault();
            seekCursor(session.state.cursor_s - (ev.shiftKey ? 5 : 1));
        } else if (ev.key === ']') {
            ev.preventDefault();
            seekCursor(session.state.cursor_s + (ev.shiftKey ? 5 : 1));
        } else if (ev.altKey && ev.key.toLowerCase() === 'p') {
            ev.preventDefault();
            isCompact = !isCompact;
            render();
        }
    }
    container.addEventListener('keydown', onKeyDown);

    function render() {
        const st = session.state;
        const run = session.getCurrentRun();
        const comp = session.getComparison(st.alignBy);
        const moment = session.inspectAt(st.cursor_s);
        const rack = session.getCurrentRack();
        const layoutVal = run.layout_validation;
        const sensors = session.adapter.sensorReport();
        const tree = session.adapter.buildTree(st.spec);
        const map = session.adapter.plantMap.mapping;
        const bufLoc = st.spec.locations.find(l => l.id === map.bufferLoc);
        const cutOp = st.spec.routings[0]?.ops.find(o => o.id === map.cutOpId);
        const finOp = st.spec.routings[0]?.ops.find(o => o.id === map.finishOpId);
        const downSt = st.spec.stations.find(s => s.id === map.downstreamStation);
        const order = st.spec.orders?.[0];

        container.dataset.fdPlant = session.plantId;
        container.dataset.fdRevision = session.revision;
        container.dataset.fdCompact = String(isCompact);
        container.dataset.fdCursor = String(st.cursor_s);
        container.dataset.fdLastS = String(run.last_s ?? '');
        container.dataset.fdBlockedS = String(run.blocked_s ?? '');

        // 1. Header bar: Plant Switcher, Undo/Redo/Reset, Compact 1280x720, Share Hash, Export
        const plantSelect = h(
            'select',
            {
                'aria-label': 'Active plant fixture',
                'data-fd-plant-select': '',
                onChange: e => {
                    const nextMap = PLANT_MAPS[e.target.value];
                    if (nextMap) {
                        session.switchPlant(nextMap);
                        lastNotice = { tone: 'muted', text: `Switched plant to ${nextMap.name}.` };
                        render();
                    }
                },
            },
            ...Object.values(PLANT_MAPS).map(pm => h('option', { value: pm.id, selected: pm.id === session.plantId }, pm.name)),
        );

        const header = h(
            'div',
            { class: 'fd-group' },
            h(
                'div',
                { class: 'fd-title' },
                h('span', {}, `Factory Design Mode · ${session.revision}`),
                h(
                    'span',
                    { class: `fd-badge ${sensors.missing_count > 0 ? 'warn' : 'ok'}`, 'data-fd-sensor-status': sensors.overall_status },
                    sensors.missing_count > 0 ? `Sensors: missing_signal (${sensors.verification})` : 'Simulated · Sensors OK',
                ),
            ),
            h(
                'div',
                { class: 'fd-bar' },
                plantSelect,
                h('button', { class: 'fd-btn', type: 'button', 'data-fd-undo': '', disabled: !session.canUndo, onClick: () => { session.undo(); render(); } }, 'Undo'),
                h('button', { class: 'fd-btn', type: 'button', 'data-fd-redo': '', disabled: !session.canRedo, onClick: () => { session.redo(); render(); } }, 'Redo'),
                h('button', { class: 'fd-btn', type: 'button', 'data-fd-reset': '', onClick: () => { session.reset(); lastNotice = { tone: 'muted', text: 'Reset to baseline.' }; render(); } }, 'Reset'),
                h(
                    'button',
                    {
                        class: `fd-btn${isCompact ? ' active' : ''}`,
                        type: 'button',
                        'data-fd-compact-toggle': '',
                        title: 'Compact presentation preset (1280 × 720, Alt+P)',
                        onClick: () => { isCompact = !isCompact; render(); },
                    },
                    isCompact ? '1280×720 On' : '1280×720',
                ),
                h(
                    'button',
                    {
                        class: 'fd-btn',
                        type: 'button',
                        'data-fd-share': '',
                        onClick: () => {
                            lastShareHash = session.encodeStateHash();
                            if (typeof location !== 'undefined') {
                                try { location.hash = lastShareHash; } catch { /* ignore in non-navigable DOM */ }
                            }
                            lastNotice = { tone: 'muted', text: `Shareable run link hash: ${lastShareHash}` };
                            render();
                        },
                    },
                    'Share Link',
                ),
                h(
                    'button',
                    {
                        class: 'fd-btn',
                        type: 'button',
                        'data-fd-export-json': '',
                        onClick: () => onDownload(`${session.plantId}-${session.revision}-comparison.json`, session.exportComparison({ format: 'json' }), 'application/json'),
                    },
                    'Export JSON',
                ),
                h(
                    'button',
                    {
                        class: 'fd-btn',
                        type: 'button',
                        'data-fd-export-csv': '',
                        onClick: () => onDownload(`${session.plantId}-${session.revision}-comparison.csv`, session.exportComparison({ format: 'csv' }), 'text/csv'),
                    },
                    'Export CSV',
                ),
            ),
            lastShareHash ? h('div', { class: 'fd-mono', style: { fontSize: '9.5px', wordBreak: 'break-all' }, 'data-fd-share-hash': lastShareHash }, lastShareHash) : null,
            lastNotice ? notice(lastNotice.text, lastNotice.tone) : null,
        );

        // 2. Typed Command Bar
        const cmdInput = h('input', {
            type: 'text',
            placeholder: 'try two more buffer slots without moving the mill',
            'aria-label': 'Factory design command',
            'data-fd-cmd-input': '',
            onKeydown: e => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    runTypedCommand(cmdInput.value);
                }
            },
        });
        function runTypedCommand(text) {
            const res = parseAndExecuteFactoryCommand(session, text);
            lastCommandResult = res;
            if (res.ok) {
                lastNotice = {
                    tone: 'muted',
                    text: `Executed (${res.parser}, reversible): ${res.intent} -> ${res.comparison?.insight ?? res.revision}`,
                };
                if (res.patch) syncExternalEdit(res.patch);
            } else {
                lastNotice = { tone: 'error', text: res.error };
            }
            render();
        }
        const commandBox = h(
            'div',
            { class: 'fd-group' },
            h(
                'div',
                { class: 'fd-title' },
                h('span', {}, 'Typed Command Interface'),
                h('span', { class: 'fd-badge', 'data-fd-parser-badge': 'deterministic-rule' }, 'Rule parser · reversible'),
            ),
            h(
                'div',
                { class: 'fd-cmd-row' },
                cmdInput,
                h('button', { class: 'fd-btn', type: 'button', 'data-fd-cmd-run': '', onClick: () => runTypedCommand(cmdInput.value) }, 'Run'),
            ),
            lastCommandResult
                ? h(
                      'div',
                      { class: 'fd-mono', style: { fontSize: '10px' }, 'data-fd-cmd-output': lastCommandResult.ok ? 'ok' : 'error' },
                      lastCommandResult.ok
                          ? `[${lastCommandResult.parser}] ${lastCommandResult.intent} · mill_moved=${lastCommandResult.mill_moved} · files=${(lastCommandResult.affected_files ?? []).length}`
                          : lastCommandResult.error,
                  )
                : null,
        );

        // 3. Live Parameter Controls + Section 3 Quick Presets
        const numInput = (key, label, value, attrs, onVal) =>
            h(
                'label',
                { class: 'fd-field' },
                h('span', {}, label),
                h('input', {
                    type: 'number',
                    value: String(value ?? ''),
                    'data-fd-param': key,
                    ...attrs,
                    onChange: e => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) onVal(v);
                    },
                }),
            );

        const presetButtons =
            session.plantId === 'two-station-line'
                ? h(
                      'div',
                      { class: 'fd-bar' },
                      ...Object.values(SECTION3_SCENARIOS).map(sc =>
                          h(
                              'button',
                              {
                                  class: 'fd-btn',
                                  type: 'button',
                                  'data-fd-preset': sc.id,
                                  title: sc.description,
                                  onClick: () => {
                                      if (sc.id === 'baseline') {
                                          session.reset();
                                          render();
                                      } else if (sc.id === 'larger_rack') applyAndRender({ bufferCapacity: 4, keepMillFixed: true }, sc.label);
                                      else if (sc.id === 'faster_cut') applyAndRender({ cutCycleS: 8 }, sc.label);
                                      else if (sc.id === 'faster_finish') applyAndRender({ finishCycleS: 12 }, sc.label);
                                      else if (sc.id === 'two_finishers') applyAndRender({ stationBMachines: 2 }, sc.label);
                                  },
                              },
                              sc.label,
                          ),
                      ),
                  )
                : null;

        const controlsBox = h(
            'div',
            { class: 'fd-group' },
            h(
                'div',
                { class: 'fd-title' },
                h('span', {}, 'Design & Process Parameters'),
                h(
                    'span',
                    { class: `fd-badge ${run.scenario_kind === 'planning' ? 'warn' : 'ok'}`, 'data-fd-scenario-kind': run.scenario_kind },
                    run.scenario_kind === 'planning' ? 'Planning (count-only)' : 'Laid-out / Scheduled',
                ),
            ),
            presetButtons,
            h(
                'div',
                { class: 'fd-grid' },
                numInput('pocket_count', 'Rack Pockets (Cap)', st.rackParams.pocket_count, { min: 1, max: 12, step: 1 }, v => applyAndRender({ pocket_count: v, bufferCapacity: v, keepMillFixed: true }, `rack ${v} pockets`)),
                numInput('cut_cycle_s', `${map.cutOpId} cycle (s)`, cutOp?.cycle_s ?? 10, { min: 1, max: 600, step: 1 }, v => applyAndRender({ cutCycleS: v }, `${map.cutOpId}=${v}s`)),
                numInput('finish_cycle_s', `${map.finishOpId} cycle (s)`, finOp?.cycle_s ?? 15, { min: 1, max: 600, step: 1 }, v => applyAndRender({ finishCycleS: v }, `${map.finishOpId}=${v}s`)),
                numInput('demand_qty', `Order ${map.orderId} qty`, order?.qty ?? 10, { min: 1, max: 200, step: 1 }, v => applyAndRender({ demandQty: v }, `demand=${v}`)),
                numInput('wall_clearance_mm', 'Nest clearance (mm)', st.rackParams.wall_clearance_mm, { min: -2, max: 10, step: 0.5 }, v => applyAndRender({ wall_clearance_mm: v }, `clearance=${v}mm`)),
                numInput('station_b_machines', `${map.downstreamStation} machines`, downSt?.machines ?? 1, { min: 1, max: 6, step: 1 }, v => applyAndRender({ stationBMachines: v }, `${map.downstreamStation}×${v}`)),
            ),
            run.planning_note ? notice(run.planning_note, 'muted') : null,
        );

        // 4. Visual Timeline (10 completion marks + clickable blocked intervals + scrubbable opsReplay)
        const maxT = Math.max(1, run.last_s ?? 160);
        const timelineTrack = h(
            'div',
            { class: 'fd-timeline', 'data-fd-timeline': '' },
            ...(run.blocked_intervals ?? []).map(iv =>
                h('button', {
                    class: 'fd-block-band',
                    type: 'button',
                    'data-fd-blocked-band': `${iv.start_s}-${iv.end_s}`,
                    title: `${iv.machine} blocked ${iv.start_s}–${iv.end_s} s (${iv.duration_s} s). Click to inspect midpoint.`,
                    style: {
                        left: `${(iv.start_s / maxT) * 100}%`,
                        width: `${Math.max(1.5, ((iv.end_s - iv.start_s) / maxT) * 100)}%`,
                    },
                    onClick: () => seekCursor(Math.round((iv.start_s + iv.end_s) / 2)),
                }),
            ),
            ...(run.completions ?? []).map((ct, idx) =>
                h('button', {
                    class: 'fd-mark',
                    type: 'button',
                    'data-fd-completion-mark': String(ct),
                    title: `Part #${idx + 1} completed at ${ct} s`,
                    style: { left: `${(ct / maxT) * 100}%` },
                    onClick: () => seekCursor(ct),
                }),
            ),
            h('div', { class: 'fd-cursor', style: { left: `${Math.min(100, (st.cursor_s / maxT) * 100)}%` } }),
        );

        const scrubber = h('input', {
            type: 'range',
            min: 0,
            max: maxT,
            step: 1,
            value: st.cursor_s,
            'aria-label': 'Inspect run moment (seconds)',
            'data-fd-scrub': '',
            style: { width: '100%' },
            onInput: e => seekCursor(Number(e.target.value)),
        });

        const rel = moment.releasing_operation;
        const timelineBox = h(
            'div',
            { class: 'fd-group' },
            h(
                'div',
                { class: 'fd-title' },
                h('span', {}, `Schedule Timeline & Replay (t = ${st.cursor_s} s)`),
                h('span', { class: 'fd-badge' }, `${run.completions?.length ?? 0} completions · ${(run.blocked_intervals ?? []).length} blocked`),
            ),
            timelineTrack,
            scrubber,
            h(
                'div',
                { class: 'fd-mono', style: { fontSize: '10px' }, 'data-fd-replay-readout': '' },
                `Finished (${map.outfeedLoc}): [${moment.finished.join(', ') || 'none'}] · ` +
                    `Buffer (${map.bufferLoc} ${moment.in_buffer.length}/${bufLoc?.capacity ?? '?'}): [${moment.in_buffer.join(', ') || 'empty'}] · ` +
                    `${map.upstreamMachine} (${moment.summary.upstream_machine_state}): [${moment.held_at_upstream.join(', ') || 'idle'}] · ` +
                    `Stores (${map.infeedLoc}): [${moment.in_stores.join(', ') || 'empty'}]`,
                rel
                    ? h(
                          'div',
                          { 'data-fd-releasing-op': `${rel.machine}:${rel.entity}@${rel.releases_slot_at_s}` },
                          `Releasing op: ${rel.machine} running ${rel.op} on ${rel.entity} -> releases next slot at ${rel.releases_slot_at_s} s (${rel.remaining_s} s remaining).`,
                      )
                    : null,
            ),
        );

        // 5. Baseline vs Candidate Comparison Table
        const alignBtn = mode =>
            h(
                'button',
                {
                    class: `fd-btn${st.alignBy === mode ? ' active' : ''}`,
                    type: 'button',
                    'data-fd-align': mode,
                    onClick: () => {
                        session.setAlignBy(mode);
                        render();
                    },
                },
                mode === 'wall_time' ? 'Wall Time' : 'By Event',
            );

        const cmpRows = [
            ['Last Part (Makespan)', `${fmt(comp.baseline.last_s)} s`, `${fmt(comp.candidate.last_s)} s`, fmtDelta(comp.deltas.last_s, 's')],
            ['Upstream Blocked', `${fmt(comp.baseline.blocked_s)} s`, `${fmt(comp.candidate.blocked_s)} s (${run.blocked_status})`, fmtDelta(comp.deltas.blocked_s, 's')],
            ['Total Buffer Wait', `${fmt(comp.baseline.queue_s)} s`, `${fmt(comp.candidate.queue_s)} s`, fmtDelta(comp.deltas.queue_s, 's')],
            ['Mean Lead Time', `${fmt(comp.baseline.mean_lead_s)} s`, `${fmt(comp.candidate.mean_lead_s)} s`, fmtDelta(comp.deltas.mean_lead_s, 's')],
            ['Floor Area', `${fmt(comp.baseline.floor_area_m2)} m²`, `${fmt(comp.candidate.floor_area_m2)} m²`, fmtDelta(comp.deltas.floor_area_m2, 'm²')],
            ['Limiting Resource', comp.baseline.limiting_resource?.station_id ?? '–', `${comp.candidate.limiting_resource?.station_id ?? '–'} (${fmt(comp.candidate.limiting_resource?.steady_state_per_h)}/h steady)`, '–'],
        ];

        const compareBox = h(
            'div',
            { class: 'fd-group' },
            h(
                'div',
                { class: 'fd-title' },
                h('span', {}, 'Baseline vs Candidate (Simulated)'),
                h('span', { class: 'fd-bar' }, alignBtn('wall_time'), alignBtn('event')),
            ),
            h(
                'table',
                { class: 'fd-table', 'data-fd-compare-table': '' },
                h('thead', {}, h('tr', {}, h('th', {}, 'Metric'), h('th', {}, 'Baseline'), h('th', {}, 'Candidate'), h('th', {}, 'Delta'))),
                h(
                    'tbody',
                    {},
                    ...cmpRows.map(([k, b, c, d]) =>
                        h('tr', {}, h('td', {}, k), h('td', { class: 'fd-mono' }, b), h('td', { class: 'fd-mono' }, c), h('td', { class: 'fd-mono' }, d)),
                    ),
                ),
            ),
            h('div', { style: { fontSize: '10.5px', color: 'hsl(var(--text-2, 220 10% 38%))' }, 'data-fd-insight': '' }, comp.insight),
        );

        // 6. Searchable Product -> Operation -> Resource Tree & CAD Drawing / Validation
        const flatTreeNodes = [
            ...tree.orders.map(o => ({ id: o.id, kind: 'order', label: `Order ${o.label} (qty ${o.qty})` })),
            ...tree.routings.flatMap(r => r.ops.map(op => ({ id: `${r.item}/${op.id}`, kind: 'op', label: `Op ${op.id} @ ${op.station} (${op.cycle_s} s)` }))),
            ...tree.stations.map(s => ({ id: s.id, kind: 'station', label: `Station ${s.label} (${s.machines.length}×)` })),
            ...tree.locations.map(l => ({ id: l.id, kind: 'location', label: `Location ${l.label} (cap ${l.capacity})` })),
            ...tree.cameras.map(c => ({ id: c.id, kind: 'camera', label: `Camera ${c.label}` })),
            ...tree.sensors.map(s => ({ id: s.id, kind: 'sensor', label: `Sensor ${s.channel} [${s.status}]` })),
        ];
        const filteredNodes = treeQuery
            ? flatTreeNodes.filter(n => n.label.toLowerCase().includes(treeQuery.toLowerCase()) || n.id.toLowerCase().includes(treeQuery.toLowerCase()))
            : flatTreeNodes;

        const cadAndTreeBox = h(
            'div',
            { class: 'fd-group fd-hide-compact' },
            h(
                'div',
                { class: 'fd-title' },
                h('span', {}, `Product / Op / Resource Tree & CAD (${rack.dimensions_mm.join('×')} mm)`),
                h(
                    'button',
                    {
                        class: `fd-btn${showDrawing ? ' active' : ''}`,
                        type: 'button',
                        'data-fd-toggle-drawing': '',
                        onClick: () => { showDrawing = !showDrawing; render(); },
                    },
                    showDrawing ? 'Hide Drawing' : '2D Drawing SVG',
                ),
            ),
            h('input', {
                type: 'search',
                value: treeQuery,
                placeholder: 'Search orders, ops, stations, cameras, sensors…',
                'aria-label': 'Search product operation resource tree',
                'data-fd-tree-search': '',
                onInput: e => { treeQuery = e.target.value; render(); },
            }),
            h(
                'div',
                { class: 'fd-tree', 'data-fd-tree': '' },
                ...filteredNodes.map(n =>
                    h(
                        'button',
                        {
                            class: `fd-tree-item${selectedNode === n.id ? ' on' : ''}`,
                            type: 'button',
                            'data-fd-tree-node': n.id,
                            onClick: () => { selectedNode = n.id; render(); },
                        },
                        h('span', {}, n.label),
                        h('span', { class: 'fd-badge' }, n.kind),
                    ),
                ),
            ),
            h(
                'div',
                { class: 'fd-mono', style: { fontSize: '10px' } },
                `Nest mass: ${fmt(rack.nest.mass_properties.mass)} kg · Rack cap: ${rack.usable_capacity} (derived:pocket_count) · Layout: ${layoutVal?.valid ? 'OK' : 'VIOLATION'} (${fmt(layoutVal?.floor_area_m2)} m²)`,
            ),
            showDrawing
                ? (() => {
                      const wrap = h('div', { class: 'fd-svg-wrap', 'data-fd-drawing-svg': '' });
                      wrap.innerHTML = session.getDrawingSvg({ sectionCut: true });
                      return wrap;
                  })()
                : null,
        );

        // 7. Operator Feedback / Hold & Work Instruction Workflow
        const holdReasonInput = h('input', {
            type: 'text',
            placeholder: 'Hold reason (e.g. Blank seated slightly proud in pocket 2)',
            'data-fd-hold-reason': '',
            style: { flex: 1 },
        });
        const holdBox = h(
            'div',
            { class: 'fd-group fd-hide-compact' },
            h(
                'div',
                { class: 'fd-title' },
                h('span', {}, `Operator Holds & Work Instructions (${st.holds.length})`),
                h('span', { class: 'fd-badge' }, `WI: ${st.workInstructions.length}`),
            ),
            h(
                'div',
                { class: 'fd-cmd-row' },
                holdReasonInput,
                h(
                    'button',
                    {
                        class: 'fd-btn',
                        type: 'button',
                        'data-fd-add-hold': '',
                        onClick: () => {
                            const reason = holdReasonInput.value.trim() || 'Mill blocked on full rack during cycle';
                            session.addOperatorHold({
                                reason,
                                timeSpan: [Math.max(0, st.cursor_s - 2), st.cursor_s + 3],
                                stationId: map.upstreamStation,
                                illustrative: true,
                            });
                            render();
                        },
                    },
                    'Mark Hold',
                ),
            ),
            ...st.holds.map(hold =>
                h(
                    'div',
                    { class: 'fd-bar', style: { justifyContent: 'space-between', paddingTop: '4px', borderTop: '1px solid hsl(var(--border, 220 13% 90%))' }, 'data-fd-hold': hold.id },
                    h('span', {}, `${hold.id} [${hold.status}] ${hold.reason}${hold.illustrative ? ' (illustrative)' : ''}`),
                    h(
                        'span',
                        { class: 'fd-bar' },
                        h('button', { class: 'fd-btn', type: 'button', 'data-fd-wi-btn': hold.id, onClick: () => { session.generateWorkInstruction(hold.id); render(); } }, 'Work Instr.'),
                        hold.status !== 'resolved'
                            ? h('button', { class: 'fd-btn', type: 'button', 'data-fd-resolve-hold': hold.id, onClick: () => { session.resolveHold(hold.id, { disposition: 'accepted' }); render(); } }, 'Resolve')
                            : h('button', { class: 'fd-btn', type: 'button', 'data-fd-reopen-hold': hold.id, onClick: () => { session.reopenHold(hold.id, { reason: 'Operator requested recheck' }); render(); } }, 'Reopen'),
                    ),
                ),
            ),
        );

        container.replaceChildren(header, commandBox, controlsBox, timelineBox, compareBox, cadAndTreeBox, holdBox);
    }

    render();

    return {
        el: container,
        session,
        refresh: render,
        dispose() {
            container.removeEventListener('keydown', onKeyDown);
        },
    };
}

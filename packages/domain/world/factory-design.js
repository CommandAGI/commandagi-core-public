/**
 * Factory Design Mode domain engine (pure ESM, zero DOM / npm dependencies).
 *
 * Connects:
 *   1. Live discrete-event operations experiments (`sim-ops.js`: `createOps`, `editOpsSpec`,
 *      `validateOps`, `opsMetrics`, `opsReplay`, `opsSizing`, `opsLimit`) — never hardcoded to
 *      preset scenarios; arbitrary unseen demand, cycle times, buffer sizes and machine counts
 *      dynamically recompute and invalidate cached runs.
 *   2. Parametric mechanical CAD solids (`parametric-cad.js`: `sketchRect`, `sketchCircle`,
 *      `extrudeSketch`, `mergeMeshes`, `computeMeshMassProperties`, `convexHullPoints`) for the
 *      aluminum blank, mating fixture nest, and designed buffer rack whose finite capacity is
 *      strictly derived from `pocket_count` (forbidding conflicting capacity sources), plus an
 *      orthographic dimensioned SVG technical drawing generator.
 *   3. Layout, interference, service/aisle clearance, robot reach vs solved approach pose, and
 *      mate overconstraint validation (`validateFactoryLayout`), with previewable fix patches and
 *      clean rejection preserving original state.
 *   4. Stateful design session (`createFactoryDesignSession`) with undo/redo/reset, JSON & URL
 *      hash persistence, cache invalidation, operator hold -> engineering branch -> before/after
 *      work instruction -> disposition -> reopen workflow, and deterministic local typed command
 *      execution (`parseAndExecuteFactoryCommand`) with explicit parser disclosure.
 *   5. Plant-agnostic adapter (`createPlantAdapter`) proven on both the two-station reference line
 *      and Factory D (real fulfilment-center station/location IDs, alternate camera, explicit
 *      missing sensor -> `missing_signal` / `unverified`).
 */

import {
    createOps,
    editOpsSpec,
    validateOps,
    opsMetrics,
    opsReplay,
    opsSizing,
    opsLimit,
    machinesOf,
} from './sim-ops.js';
import { metricLabel, checkFactory } from './factory.js';
import {
    sketchRect,
    sketchCircle,
    extrudeSketch,
    mergeMeshes,
    computeMeshMassProperties,
    convexHullPoints,
    FRAME_XY,
} from './parametric-cad.js';

export const EXPLICIT_STATUSES = Object.freeze([
    'ok',
    'empty_input',
    'no_work',
    'infeasible_layout',
    'simulation_failure',
    'missing_signal',
    'actual_zero',
]);

/**
 * Reusable non-test product export of the Section 3 two-station reference line:
 *   - `stores`: 10 blanks (capacity 100)
 *   - `buf`: buffer rack (capacity 2)
 *   - `fg`: finished goods (capacity 100)
 *   - station `a`: 1 machine, cut cycle 10 s
 *   - station `b`: 1 machine, finish cycle 15 s
 *   - work order `wo`: 10 parts
 */
export const TWO_STATION_BASELINE_SPEC = Object.freeze({
    id: 'line',
    kind: 'operations',
    items: [
        { id: 'blank', label: 'Aluminum blank (80×50×25 mm)' },
        { id: 'part', label: 'Finished aluminum housing', bom: [{ item: 'blank', qty: 1 }] },
    ],
    locations: [
        {
            id: 'stores',
            label: 'Blank stores',
            kind: 'store',
            capacity: 100,
            stock: [{ item: 'blank', qty: 10, lot: 'L1' }],
        },
        { id: 'buf', label: 'Inter-station buffer rack', kind: 'buffer', capacity: 2 },
        { id: 'fg', label: 'Finished goods', kind: 'store', capacity: 100 },
    ],
    stations: [
        { id: 'a', label: 'Mill (Station A)', machines: 1, in: 'stores', out: 'buf' },
        { id: 'b', label: 'Finisher (Station B)', machines: 1, in: 'buf', out: 'fg' },
    ],
    routings: [
        {
            item: 'part',
            to: 'fg',
            ops: [
                { id: 'cut', station: 'a', cycle_s: 10, consumes: [{ item: 'blank', qty: 1 }] },
                { id: 'finish', station: 'b', cycle_s: 15 },
            ],
        },
    ],
    orders: [{ id: 'wo', label: 'Work Order WO-1', item: 'part', qty: 10 }],
});

/** Named Section 3 scenario edits (inputs only; outputs are always computed live). */
export const SECTION3_SCENARIOS = Object.freeze({
    baseline: { id: 'baseline', label: 'Baseline', description: 'Rack 2, cut 10 s, finish 15 s, 1 finisher', edit: null },
    larger_rack: { id: 'larger_rack', label: 'Larger rack (2 → 4)', description: 'Expand inter-station buffer rack from 2 to 4 pockets', edit: { location: 'buf', set: { capacity: 4 } } },
    faster_cut: { id: 'faster_cut', label: 'Faster cut (10 → 8 s)', description: 'Reduce mill cut cycle from 10 s to 8 s', edit: { routing: 'part', op: 'cut', set: { cycle_s: 8 } } },
    faster_finish: { id: 'faster_finish', label: 'Faster finish (15 → 12 s)', description: 'Reduce finisher cycle from 15 s to 12 s (configured assumption)', edit: { routing: 'part', op: 'finish', set: { cycle_s: 12 } } },
    two_finishers: { id: 'two_finishers', label: 'Two finishers (planning)', description: 'Count-only planning branch: add a parallel machine at station B', edit: { station: 'b', set: { machines: 2 } } },
});

const clone = v => structuredClone(v);
const round3 = v => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v);

/** Deterministic FNV-1a hex digest for cache invalidation and revision tracking. */
export function hashValue(value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

function defaultMappingForSpec(spec) {
    const stations = spec.stations ?? [];
    const locations = spec.locations ?? [];
    const routing = spec.routings?.[0];
    const order = spec.orders?.[0];
    const upstreamStation = stations[0]?.id ?? 'a';
    const downstreamStation = stations[1]?.id ?? stations[0]?.id ?? 'b';
    const infeedLoc = stations[0]?.in ?? locations[0]?.id ?? 'stores';
    const bufferLoc = stations[0]?.out ?? locations.find(l => l.kind === 'buffer')?.id ?? 'buf';
    const outfeedLoc = routing?.to ?? stations.at(-1)?.out ?? locations.at(-1)?.id ?? 'fg';
    const cutOp = routing?.ops?.[0]?.id ?? 'cut';
    const finishOp = routing?.ops?.[1]?.id ?? routing?.ops?.[0]?.id ?? 'finish';
    return {
        upstreamStation,
        downstreamStation,
        infeedLoc,
        bufferLoc,
        outfeedLoc,
        itemId: routing?.item ?? 'part',
        blankItemId: routing?.ops?.[0]?.consumes?.[0]?.item ?? spec.items?.[0]?.id ?? 'blank',
        cutOpId: cutOp,
        finishOpId: finishOp,
        orderId: order?.id ?? 'wo',
    };
}

/**
 * Extract contiguous blocked intervals for a machine from a run's event stream.
 * E.g. in the Section 3 baseline, `a.1` blocks on `[80..85]`, `[95..100]`, `[110..115]`.
 */
export function extractBlockedIntervals(events, machineId = 'a.1', endT = null) {
    const intervals = [];
    let open = null;
    const lastT = endT ?? (events.length ? events[events.length - 1].t : 0);
    for (const e of events) {
        if (e.ev !== 'state' || e.machine !== machineId) continue;
        if (e.state === 'blocked') {
            if (!open) open = { machine: machineId, start_s: e.t, reason: e.reason ?? 'buffer-full' };
        } else if (open) {
            intervals.push({
                machine: machineId,
                start_s: open.start_s,
                end_s: e.t,
                duration_s: round3(e.t - open.start_s),
                reason: open.reason,
            });
            open = null;
        }
    }
    if (open && lastT > open.start_s) {
        intervals.push({
            machine: machineId,
            start_s: open.start_s,
            end_s: lastT,
            duration_s: round3(lastT - open.start_s),
            reason: open.reason,
        });
    }
    return intervals;
}

/**
 * Inspect the plant state at any working-clock moment `t` purely from the event log (`opsReplay`).
 * Identifies finished parts, queued buffer parts, held parts on blocked machines, raw blanks in
 * stores, and the exact downstream operation that will release the next buffer slot.
 */
export function inspectMoment(events, t, options = {}) {
    const replay = opsReplay(events, t);
    const infeedLoc = options.infeedLoc ?? 'stores';
    const bufferLoc = options.bufferLoc ?? 'buf';
    const outfeedLoc = options.outfeedLoc ?? 'fg';
    const upstreamMachine = options.upstreamMachine ?? 'a.1';
    const downstreamMachine = options.downstreamMachine ?? 'b.1';

    const byLocation = {};
    const inMachines = {};
    for (const [entityId, loc] of Object.entries(replay.entities)) {
        if (typeof loc === 'string' && loc.startsWith('@')) {
            const m = loc.slice(1);
            (inMachines[m] ??= []).push(entityId);
        } else if (typeof loc === 'string' && !loc.startsWith('~')) {
            (byLocation[loc] ??= []).push(entityId);
        }
    }

    const blockedMachines = Object.entries(replay.machines)
        .filter(([, m]) => m.state === 'blocked')
        .map(([id, m]) => ({
            machine: id,
            since_s: m.since,
            reason: m.reason,
            held_entities: inMachines[id] ?? [],
        }));

    // Locate the active downstream operation running at time `t` and when it finishes to release a slot.
    let releasingOperation = null;
    const activeDownstream = inMachines[downstreamMachine]?.[0] ?? null;
    if (activeDownstream) {
        const startEv = [...events]
            .reverse()
            .find(e => e.t <= t && e.ev === 'start' && e.machine === downstreamMachine && e.entity === activeDownstream);
        const finishEv = events.find(
            e => e.t > t && e.ev === 'finish' && e.machine === downstreamMachine && e.entity === activeDownstream,
        );
        const nextPull = events.find(
            e =>
                e.t >= (finishEv?.t ?? t) &&
                ((e.ev === 'start' && e.machine === downstreamMachine && e.entity !== activeDownstream) ||
                    (e.ev === 'move' && e.from === bufferLoc)),
        );
        releasingOperation = {
            machine: downstreamMachine,
            station: startEv?.station ?? downstreamMachine.split('.')[0],
            op: startEv?.op ?? 'finish',
            entity: activeDownstream,
            started_s: startEv?.t ?? null,
            releases_slot_at_s: finishEv?.t ?? null,
            remaining_s: finishEv ? round3(finishEv.t - t) : null,
            next_buffer_pull_entity: nextPull?.entity ?? null,
        };
    }

    const finished = byLocation[outfeedLoc] ?? [];
    const inBuffer = byLocation[bufferLoc] ?? [];
    const inStores = byLocation[infeedLoc] ?? [];
    const heldAtUpstream = inMachines[upstreamMachine] ?? [];

    return {
        t,
        replay,
        locations: byLocation,
        machines: replay.machines,
        counts: replay.counts,
        in_machines: inMachines,
        finished,
        in_buffer: inBuffer,
        in_stores: inStores,
        held_at_upstream: heldAtUpstream,
        blocked_machines: blockedMachines,
        releasing_operation: releasingOperation,
        summary: {
            finished_count: finished.length,
            buffer_count: inBuffer.length,
            stores_count: inStores.length,
            upstream_machine_state: replay.machines[upstreamMachine]?.state ?? 'idle',
            downstream_machine_state: replay.machines[downstreamMachine]?.state ?? 'idle',
            upstream_entity: heldAtUpstream[0] ?? null,
            downstream_entity: activeDownstream,
        },
    };
}

/**
 * Dynamically run a line operations experiment on any valid operations spec and parameter overrides.
 * Never returns cached or hardcoded numbers for changed configurations.
 */
export function runLineExperiment(baseSpec = TWO_STATION_BASELINE_SPEC, options = {}) {
    const spec0 = clone(baseSpec ?? TWO_STATION_BASELINE_SPEC);
    const map = { ...defaultMappingForSpec(spec0), ...(options.mapping ?? {}) };
    const horizonS = options.horizonS ?? 100000;

    // Handle explicit empty-input or zero-demand states cleanly before validation rejects qty=0.
    if (options.demandQty !== undefined && options.demandQty <= 0) {
        return {
            status: 'no_work',
            valid: true,
            spec: spec0,
            spec_hash: hashValue({ spec0, demandQty: options.demandQty }),
            last_s: 0,
            completed: 0,
            completions: [],
            blocked_s: 0,
            blocked_status: 'no_work',
            starved_s: 0,
            queue_s: 0,
            mean_lead_s: 0,
            events: [],
            blocked_intervals: [],
            message: 'Demand is 0: no work orders released (distinct from actual zero blocking under load).',
            provenance: { reality: 'simulation', label: metricLabel({ reality: 'simulation', level: 'synthetic' }) },
        };
    }
    if (options.stockQty !== undefined && options.stockQty <= 0) {
        return {
            status: 'empty_input',
            valid: true,
            spec: spec0,
            spec_hash: hashValue({ spec0, stockQty: options.stockQty }),
            last_s: null,
            completed: 0,
            completions: [],
            blocked_s: 0,
            blocked_status: 'empty_input',
            starved_s: 0,
            queue_s: 0,
            mean_lead_s: 0,
            events: [],
            blocked_intervals: [],
            message: 'Infeed store stock is empty: 0 blanks available (distinct from an actual zero).',
            provenance: { reality: 'simulation', label: metricLabel({ reality: 'simulation', level: 'synthetic' }) },
        };
    }

    let spec = spec0;
    const appliedEdits = [];
    const apply = e => {
        if (!e) return;
        spec = editOpsSpec(spec, e);
        appliedEdits.push(e);
    };

    try {
        if (options.edit) apply(options.edit);
        if (Array.isArray(options.edits)) {
            for (const e of options.edits) apply(e);
        }
        if (options.bufferCapacity !== undefined) {
            apply({ location: map.bufferLoc, set: { capacity: Number(options.bufferCapacity) } });
        }
        if (options.cutCycleS !== undefined) {
            apply({ routing: map.itemId, op: map.cutOpId, set: { cycle_s: Number(options.cutCycleS) } });
        }
        if (options.finishCycleS !== undefined) {
            apply({ routing: map.itemId, op: map.finishOpId, set: { cycle_s: Number(options.finishCycleS) } });
        }
        if (options.stationAMachines !== undefined) {
            apply({ station: map.upstreamStation, set: { machines: Number(options.stationAMachines) } });
        }
        if (options.stationBMachines !== undefined) {
            apply({ station: map.downstreamStation, set: { machines: Number(options.stationBMachines) } });
        }
        if (options.demandQty !== undefined) {
            const qty = Math.round(Number(options.demandQty));
            // Ensure infeed stock holds at least `qty` blanks unless `stockQty` was explicitly capped.
            const infeed = spec.locations.find(l => l.id === map.infeedLoc);
            if (infeed) {
                const targetStock = options.stockQty !== undefined ? Math.round(Number(options.stockQty)) : Math.max(qty, infeed.stock?.[0]?.qty ?? 0);
                if (infeed.capacity < targetStock) infeed.capacity = targetStock;
                if (infeed.stock?.length) {
                    infeed.stock[0] = { ...infeed.stock[0], qty: targetStock };
                } else {
                    infeed.stock = [{ item: map.blankItemId, qty: targetStock, lot: 'L1' }];
                }
            }
            apply({ order: map.orderId, set: { qty } });
        } else if (options.stockQty !== undefined) {
            const targetStock = Math.round(Number(options.stockQty));
            const infeed = spec.locations.find(l => l.id === map.infeedLoc);
            if (infeed) {
                if (infeed.capacity < targetStock) infeed.capacity = targetStock;
                if (infeed.stock?.length) infeed.stock[0] = { ...infeed.stock[0], qty: targetStock };
            }
        }
        validateOps(spec, { resolved: true });
    } catch (err) {
        return {
            status: 'simulation_failure',
            valid: false,
            error: err.message,
            spec,
            spec_hash: hashValue(spec),
            provenance: { reality: 'simulation', label: metricLabel({ reality: 'simulation', level: 'synthetic' }) },
        };
    }

    const layoutCheck = options.layout ? validateFactoryLayout({ ...options.layout, spec }) : null;
    const model = createOps(spec);
    model.until(horizonS);
    const events = model.events();
    const closeEv = events.find(e => e.ev === 'close' && e.order === map.orderId) ?? events.find(e => e.ev === 'close') ?? null;
    const completions = events.filter(e => e.ev === 'complete').map(e => e.t);
    const windowTo = closeEv ? closeEv.t : (completions.length ? completions[completions.length - 1] : (events.length ? events[events.length - 1].t : 0));

    const metrics = opsMetrics(events, spec, { from: 0, to: windowTo });
    const sizing = opsSizing(spec);
    const limit = opsLimit(spec);

    const upStation = spec.stations.find(s => s.id === map.upstreamStation);
    const downStation = spec.stations.find(s => s.id === map.downstreamStation);
    const upMachines = upStation ? machinesOf(upStation) : [];
    const downMachines = downStation ? machinesOf(downStation) : [];
    const primaryUpMachine = upMachines[0] ?? 'a.1';
    const primaryDownMachine = downMachines[0] ?? 'b.1';

    const blockedS = round3(upMachines.reduce((acc, id) => acc + (metrics.machines[id]?.seconds?.blocked ?? 0), 0));
    const starvedS = round3(downMachines.reduce((acc, id) => acc + (metrics.machines[id]?.seconds?.starved ?? 0), 0));
    const queueS = round3(metrics.queue_time_s.by_location[map.bufferLoc] ?? 0);
    const meanLeadS = round3(metrics.lead_time_s.mean);
    const blockedIntervals = extractBlockedIntervals(events, primaryUpMachine, windowTo);

    // Determine whether this configuration is a count-only planning scenario vs a physically laid-out line.
    const countOnlyStations = spec.stations.filter(s => !s.units && (s.machines ?? 1) > 1);
    const laidOutExtra = options.layout?.units
        ? countOnlyStations.every(st => options.layout.units.filter(u => u.station === st.id).length >= st.machines)
        : false;
    const isPlanningOnly = countOnlyStations.length > 0 && !laidOutExtra;

    const finiteOrderQty = spec.orders?.find(o => o.id === map.orderId)?.qty ?? completions.length;
    const finiteThroughputPerH = windowTo > 0 ? round3((completions.length / windowTo) * 3600) : 0;
    const steadyStatePerH = Number.isFinite(limit.finished_per_h) ? round3(limit.finished_per_h) : 0;

    // Explicit status distinction
    let status = 'ok';
    if (layoutCheck && !layoutCheck.valid) status = 'infeasible_layout';
    else if (!closeEv && completions.length === 0) status = 'empty_input';

    const assumptions = [];
    for (const r of spec.routings) {
        for (const op of r.ops) {
            assumptions.push({
                target: `${r.item}/${op.id}`,
                field: 'cycle_s',
                value: op.cycle_s,
                basis: op.cell?.measured?.cycle_s !== undefined ? op.cell.measured.reality : 'configured',
            });
        }
    }

    return {
        status,
        valid: status === 'ok',
        spec,
        spec_hash: hashValue(spec),
        applied_edits: appliedEdits,
        mapping: map,
        horizon_s: horizonS,
        window: { from_s: 0, to_s: windowTo },
        closed: !!closeEv,
        last_s: closeEv ? closeEv.t : (completions.at(-1) ?? null),
        completed: completions.length,
        order_qty: finiteOrderQty,
        completions,
        blocked_s: blockedS,
        blocked_status: blockedS === 0 ? 'actual_zero' : 'nonzero',
        starved_s: starvedS,
        starved_status: starvedS === 0 ? 'actual_zero' : 'nonzero',
        queue_s: queueS,
        queue_status: queueS === 0 ? 'actual_zero' : 'nonzero',
        queue_mean_s: round3(metrics.queue_time_s.mean),
        mean_lead_s: meanLeadS,
        lead_p50_s: round3(metrics.lead_time_s.p50),
        lead_p95_s: round3(metrics.lead_time_s.p95),
        wip: {
            mean: round3(metrics.wip.mean),
            start: metrics.wip.start,
            end: metrics.wip.end,
        },
        limiting_resource: {
            station_id: limit.id,
            station_label: spec.stations.find(s => s.id === limit.id)?.label ?? limit.id,
            machines: limit.machines,
            steady_state_per_h: steadyStatePerH,
            finite_throughput_per_h: finiteThroughputPerH,
        },
        distinction: {
            total_queue_s: queueS,
            per_part_mean_lead_s: meanLeadS,
            finite_order_makespan_s: closeEv ? closeEv.t : null,
            finite_order_qty: finiteOrderQty,
            steady_state_capacity_per_h: steadyStatePerH,
            finite_order_rate_per_h: finiteThroughputPerH,
        },
        scenario_kind: isPlanningOnly ? 'planning' : (options.layout ? 'laid_out' : 'scheduled'),
        planning_note: isPlanningOnly
            ? `Count-only planning scenario (${countOnlyStations.map(s => `${s.id}×${s.machines}`).join(', ')}): adding a parallel machine requires a physical machine instance, floor area, and routing update before becoming a feasible layout.`
            : null,
        layout_validation: layoutCheck,
        blocked_intervals: blockedIntervals,
        metrics,
        sizing,
        events,
        provenance: {
            reality: 'simulation',
            basis: 'simulated',
            label: metricLabel({ reality: 'simulation', level: 'synthetic' }),
            assumptions,
        },
    };
}

/**
 * Compare a baseline run against a candidate branch.
 * Supports alignment by `'wall_time'` (synchronized clock checkpoints) or `'event'` (per-part completion order).
 */
export function compareBranches(baselineRun, candidateRun, options = {}) {
    const alignBy = options.alignBy === 'event' ? 'event' : 'wall_time';
    const baseFloor = options.floorAreaBaselineM2 ?? baselineRun.layout_validation?.floor_area_m2 ?? null;
    const candFloor = options.floorAreaCandidateM2 ?? candidateRun.layout_validation?.floor_area_m2 ?? null;

    const delta = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? round3(b - a) : null);

    const deltas = {
        last_s: delta(baselineRun.last_s, candidateRun.last_s),
        completed: delta(baselineRun.completed, candidateRun.completed),
        blocked_s: delta(baselineRun.blocked_s, candidateRun.blocked_s),
        starved_s: delta(baselineRun.starved_s, candidateRun.starved_s),
        queue_s: delta(baselineRun.queue_s, candidateRun.queue_s),
        mean_lead_s: delta(baselineRun.mean_lead_s, candidateRun.mean_lead_s),
        wip_mean: delta(baselineRun.wip?.mean, candidateRun.wip?.mean),
        steady_state_per_h: delta(
            baselineRun.limiting_resource?.steady_state_per_h,
            candidateRun.limiting_resource?.steady_state_per_h,
        ),
        floor_area_m2: delta(baseFloor, candFloor),
    };

    let aligned = [];
    if (alignBy === 'event') {
        const n = Math.max(baselineRun.completions?.length ?? 0, candidateRun.completions?.length ?? 0);
        for (let i = 0; i < n; i++) {
            const bt = baselineRun.completions?.[i] ?? null;
            const ct = candidateRun.completions?.[i] ?? null;
            aligned.push({
                index: i + 1,
                part: `${baselineRun.mapping?.itemId ?? 'part'}#${i + 1}`,
                baseline_t: bt,
                candidate_t: ct,
                delta_s: delta(bt, ct),
            });
        }
    } else {
        const maxT = Math.max(baselineRun.last_s ?? 0, candidateRun.last_s ?? 0);
        const checkpoints = new Set([0, 25, 55, 82, 100, 130, maxT]);
        for (const iv of baselineRun.blocked_intervals ?? []) {
            checkpoints.add(round3((iv.start_s + iv.end_s) / 2));
        }
        const times = [...checkpoints].filter(t => t >= 0 && t <= maxT).sort((a, b) => a - b);
        for (const t of times) {
            const bm = inspectMoment(baselineRun.events ?? [], t, baselineRun.mapping);
            const cm = inspectMoment(candidateRun.events ?? [], t, candidateRun.mapping);
            aligned.push({
                t,
                baseline_finished: bm.summary.finished_count,
                candidate_finished: cm.summary.finished_count,
                baseline_buffer: bm.summary.buffer_count,
                candidate_buffer: cm.summary.buffer_count,
                baseline_upstream_state: bm.summary.upstream_machine_state,
                candidate_upstream_state: cm.summary.upstream_machine_state,
            });
        }
    }

    // Human-readable engineering interpretation distinguishing local vs system improvement
    let insight;
    if (deltas.last_s === 0 && deltas.blocked_s < 0 && deltas.queue_s > 0) {
        insight = `Local improvement only: upstream blocking dropped by ${Math.abs(deltas.blocked_s)} s, but work-order close time stayed at ${candidateRun.last_s} s and total buffer wait increased by +${deltas.queue_s} s because ${candidateRun.limiting_resource.station_label} sets the pace.`;
    } else if (deltas.last_s < 0 && candidateRun.scenario_kind === 'planning') {
        insight = `Faster makespan (${deltas.last_s} s) in a count-only planning scenario: adding a parallel machine still requires physical floor area, machine instance, and routing changes before declaring it feasible or cost-optimal.`;
    } else if (deltas.last_s < 0) {
        insight = `System improvement: work-order close time improved by ${deltas.last_s} s (${baselineRun.last_s} s → ${candidateRun.last_s} s) with buffer wait ${deltas.queue_s <= 0 ? deltas.queue_s : `+${deltas.queue_s}`} s. Cycle changes remain configured assumptions until supported by measured trials.`;
    } else if (deltas.last_s === 0 && deltas.blocked_s === 0 && deltas.queue_s === 0) {
        insight = 'Candidate matches baseline across makespan, blocking, and buffer wait.';
    } else {
        insight = `Makespan delta ${deltas.last_s ?? 'n/a'} s, blocking delta ${deltas.blocked_s ?? 'n/a'} s, buffer queue delta ${deltas.queue_s ?? 'n/a'} s.`;
    }

    return {
        align_by: alignBy,
        baseline: {
            spec_hash: baselineRun.spec_hash,
            status: baselineRun.status,
            scenario_kind: baselineRun.scenario_kind,
            last_s: baselineRun.last_s,
            completed: baselineRun.completed,
            blocked_s: baselineRun.blocked_s,
            starved_s: baselineRun.starved_s,
            queue_s: baselineRun.queue_s,
            mean_lead_s: baselineRun.mean_lead_s,
            wip_mean: baselineRun.wip?.mean ?? 0,
            limiting_resource: baselineRun.limiting_resource,
            floor_area_m2: baseFloor,
        },
        candidate: {
            spec_hash: candidateRun.spec_hash,
            status: candidateRun.status,
            scenario_kind: candidateRun.scenario_kind,
            planning_note: candidateRun.planning_note,
            last_s: candidateRun.last_s,
            completed: candidateRun.completed,
            blocked_s: candidateRun.blocked_s,
            starved_s: candidateRun.starved_s,
            queue_s: candidateRun.queue_s,
            mean_lead_s: candidateRun.mean_lead_s,
            wip_mean: candidateRun.wip?.mean ?? 0,
            limiting_resource: candidateRun.limiting_resource,
            floor_area_m2: candFloor,
        },
        deltas,
        aligned,
        feasible: candidateRun.status === 'ok' && candidateRun.scenario_kind !== 'planning',
        planning_only: candidateRun.scenario_kind === 'planning',
        insight,
        provenance: {
            reality: 'simulation',
            basis: 'simulated',
            label: metricLabel({ reality: 'simulation', level: 'synthetic' }),
        },
    };
}

// ── Parametric Mechanical Part, Fixture Nest, Designed Buffer Rack & Technical Drawing ──

/**
 * Dimensioned aluminum blank (`80 × 50 × 25 mm`, Al 6061-T6) with watertight B-rep mesh,
 * exact divergence-theorem mass properties, datum references, and convex collision hull.
 */
export function buildBlankSpec({
    id = 'aluminum-blank',
    length_mm = 80,
    width_mm = 50,
    height_mm = 25,
    fillet_mm = 1.5,
    material = 'Al 6061-T6',
    density_kg_m3 = 2700,
} = {}) {
    if (!(length_mm > 0 && width_mm > 0 && height_mm > 0)) {
        throw Error(`blank dimensions must be positive (got ${length_mm}×${width_mm}×${height_mm} mm)`);
    }
    if (fillet_mm < 0 || fillet_mm >= Math.min(length_mm, width_mm) * 0.45) {
        throw Error(`blank fillet_mm ${fillet_mm} is out of range for ${length_mm}×${width_mm} mm`);
    }
    const L = length_mm / 1000;
    const W = width_mm / 1000;
    const H = height_mm / 1000;
    const r = fillet_mm / 1000;

    const outer = sketchRect(0, 0, L, W, r, 4);
    const mesh = extrudeSketch({
        outer,
        depth: H,
        z0: 0,
        bevel: Math.min(0.0008, H * 0.08),
        frame: FRAME_XY([0, 0, 0]),
    });
    const mass_properties = computeMeshMassProperties(mesh, density_kg_m3);
    const collision_hull_m = convexHullPoints(mesh, 24);

    return {
        id,
        name: `Aluminum Blank (${length_mm}×${width_mm}×${height_mm} mm)`,
        material,
        density_kg_m3,
        dimensions_mm: [length_mm, width_mm, height_mm],
        fillet_mm,
        datum: {
            A: { plane: 'XY', z_mm: 0, note: 'Bottom seating face' },
            B: { plane: 'XZ', y_mm: -width_mm / 2, note: 'Fixed back jaw datum' },
            C: { plane: 'YZ', x_mm: -length_mm / 2, note: 'Left stop datum' },
        },
        feature_history: [
            { id: 'datum_frame', kind: 'datum', units: 'mm' },
            { id: 'blank_sketch', kind: 'sketch_rect', width_mm: length_mm, depth_mm: width_mm, fillet_mm },
            { id: 'blank_extrude', kind: 'extrude', height_mm, bevel_mm: 0.8 },
        ],
        mesh,
        triangle_count: mesh.positions.length / 9,
        collision_hull_m,
        mass_properties,
        bom_item: {
            part_number: 'CAGI-BLK-6061-80x50x25',
            name: 'Aluminum 6061-T6 Blank',
            material,
            mass_kg: round3(mass_properties.mass),
            qty: 1,
        },
    };
}

/**
 * Parametric mating fixture nest for `pocket_count` aluminum blanks.
 * Regenerates watertight B-rep solid geometry, matching collision hulls, indexed pocket poses,
 * BOM quantities, and derives `capacity` strictly from `pocket_count`.
 */
export function buildFixtureNest({
    id = 'fixture-nest',
    blank = null,
    pocket_count = 2,
    pitch_mm = 110,
    width_mm = 80,
    depth_mm = 50,
    wall_clearance_mm = 1.5,
    wall_thickness_mm = 12,
    base_thickness_mm = 10,
    pocket_depth_mm = 18,
    approach_z_mm = 90,
    mount_hole_d_mm = 6.5,
    material = 'Al 6061-T6 (Anodized)',
    density_kg_m3 = 2700,
} = {}) {
    const refBlank = blank ?? buildBlankSpec({ length_mm: width_mm, width_mm: depth_mm });
    const count = Math.round(Number(pocket_count));
    if (!Number.isInteger(count) || count < 1 || count > 24) {
        throw Error(`fixture nest pocket_count must be an integer 1..24 (got ${pocket_count})`);
    }
    if (!(width_mm > 0 && depth_mm > 0 && base_thickness_mm > 0 && pocket_depth_mm > 0 && wall_thickness_mm >= 4)) {
        throw Error('fixture nest dimensions must be positive with wall_thickness_mm >= 4 mm');
    }
    if (!(wall_clearance_mm > 0)) {
        throw Error(`wall_clearance_mm must be > 0 mm for slip-fit seating (got ${wall_clearance_mm})`);
    }
    const pocketWidthMm = width_mm + 2 * wall_clearance_mm;
    const pocketDepthMmY = depth_mm + 2 * wall_clearance_mm;
    const minWebMm = 4;
    if (count > 1 && pitch_mm < pocketWidthMm + minWebMm) {
        throw Error(
            `pitch_mm (${pitch_mm} mm) is smaller than pocket opening (${pocketWidthMm} mm) + ${minWebMm} mm web; pockets overlap`,
        );
    }

    const totalLengthMm = (count - 1) * pitch_mm + pocketWidthMm + 2 * wall_thickness_mm;
    const totalDepthMm = pocketDepthMmY + 2 * wall_thickness_mm;
    const totalHeightMm = base_thickness_mm + pocket_depth_mm;

    const L = totalLengthMm / 1000;
    const D = totalDepthMm / 1000;
    const baseH = base_thickness_mm / 1000;
    const wallH = pocket_depth_mm / 1000;

    // 4 M6 clearance mounting holes inset from corners
    const hx = Math.max(0.012, L / 2 - (wall_thickness_mm * 0.55) / 1000);
    const hy = Math.max(0.012, D / 2 - (wall_thickness_mm * 0.55) / 1000);
    const mountHoles2d = [
        [-hx, -hy],
        [hx, -hy],
        [hx, hy],
        [-hx, hy],
    ].map(([cx, cy]) => sketchCircle(cx, cy, (mount_hole_d_mm / 2) / 1000, 12));

    const outer2d = sketchRect(0, 0, L, D, 0.003, 4);
    const baseMesh = extrudeSketch({
        outer: outer2d,
        holes: mountHoles2d,
        depth: baseH,
        z0: 0,
        bevel: 0.0005,
        frame: FRAME_XY([0, 0, 0]),
    });

    const pocketHoles2d = [];
    const pockets = [];
    const startXmm = -((count - 1) * pitch_mm) / 2;
    for (let i = 0; i < count; i++) {
        const cxMm = startXmm + i * pitch_mm;
        const cxM = cxMm / 1000;
        pocketHoles2d.push(sketchRect(cxM, 0, pocketWidthMm / 1000, pocketDepthMmY / 1000, 0.0015, 3));
        pockets.push({
            index: i + 1,
            id: `pocket-${i + 1}`,
            center_mm: [round3(cxMm), 0, base_thickness_mm],
            opening_mm: [round3(pocketWidthMm), round3(pocketDepthMmY), pocket_depth_mm],
            seat_pose_m: [round3(cxM), 0, round3(base_thickness_mm / 1000)],
            pickup_pose_m: [round3(cxM), 0, round3((base_thickness_mm + refBlank.dimensions_mm[2] * 0.5) / 1000)],
            approach_pose_m: [round3(cxM), 0, round3((base_thickness_mm + approach_z_mm) / 1000)],
            clearance_mm: wall_clearance_mm,
        });
    }

    const wallMesh = extrudeSketch({
        outer: outer2d,
        holes: pocketHoles2d,
        depth: wallH,
        z0: baseH,
        bevel: 0.0006,
        frame: FRAME_XY([0, 0, 0]),
    });

    const mesh = mergeMeshes([baseMesh, wallMesh]);
    const mass_properties = computeMeshMassProperties(mesh, density_kg_m3);

    // Matching collision hulls: base slab + perimeter & divider wall boxes derived from actual geometry
    const collision_hulls_mm = [
        {
            id: 'base-plate',
            center_mm: [0, 0, base_thickness_mm / 2],
            size_mm: [round3(totalLengthMm), round3(totalDepthMm), base_thickness_mm],
        },
        {
            id: 'front-wall',
            center_mm: [0, -(pocketDepthMmY + wall_thickness_mm) / 2, base_thickness_mm + pocket_depth_mm / 2],
            size_mm: [round3(totalLengthMm), wall_thickness_mm, pocket_depth_mm],
        },
        {
            id: 'back-wall',
            center_mm: [0, (pocketDepthMmY + wall_thickness_mm) / 2, base_thickness_mm + pocket_depth_mm / 2],
            size_mm: [round3(totalLengthMm), wall_thickness_mm, pocket_depth_mm],
        },
        {
            id: 'left-wall',
            center_mm: [-(totalLengthMm - wall_thickness_mm) / 2, 0, base_thickness_mm + pocket_depth_mm / 2],
            size_mm: [wall_thickness_mm, round3(pocketDepthMmY), pocket_depth_mm],
        },
        {
            id: 'right-wall',
            center_mm: [(totalLengthMm - wall_thickness_mm) / 2, 0, base_thickness_mm + pocket_depth_mm / 2],
            size_mm: [wall_thickness_mm, round3(pocketDepthMmY), pocket_depth_mm],
        },
    ];
    for (let i = 0; i < count - 1; i++) {
        const divX = startXmm + (i + 0.5) * pitch_mm;
        const divW = pitch_mm - pocketWidthMm;
        collision_hulls_mm.push({
            id: `divider-${i + 1}`,
            center_mm: [round3(divX), 0, base_thickness_mm + pocket_depth_mm / 2],
            size_mm: [round3(divW), round3(pocketDepthMmY), pocket_depth_mm],
        });
    }

    const bom = [
        {
            part_number: `CAGI-NEST-${count}P`,
            name: `Machined ${count}-Pocket Fixture Nest`,
            material,
            qty: 1,
            mass_kg: round3(mass_properties.mass),
        },
        {
            part_number: 'ISO-4762-M6x20',
            name: 'M6×20 Socket Head Cap Screw',
            material: 'Stainless 304',
            qty: 4,
            mass_kg: 0.008,
        },
        {
            part_number: 'ISO-2338-6x16',
            name: 'Ø6×16 Precision Dowel Pin',
            material: 'Hardened Steel',
            qty: 2,
            mass_kg: 0.004,
        },
        {
            part_number: 'CAGI-PAD-DELRIN-10',
            name: 'Delrin Pocket Datum Pad',
            material: 'Acetal (POM)',
            qty: count * 2,
            mass_kg: 0.003,
        },
    ];

    return {
        id,
        name: `${count}-Pocket Mating Fixture Nest`,
        material,
        params: {
            pocket_count: count,
            pitch_mm,
            width_mm,
            depth_mm,
            wall_clearance_mm,
            wall_thickness_mm,
            base_thickness_mm,
            pocket_depth_mm,
            approach_z_mm,
            mount_hole_d_mm,
        },
        capacity: count,
        capacity_source: 'derived:pocket_count',
        dimensions_mm: [round3(totalLengthMm), round3(totalDepthMm), round3(totalHeightMm)],
        pocket_opening_mm: [round3(pocketWidthMm), round3(pocketDepthMmY), pocket_depth_mm],
        pockets,
        datum: {
            A: { plane: 'XY', z_mm: 0, note: 'Mounting table interface' },
            B: { plane: 'XZ', y_mm: 0, note: 'Pocket centerline' },
            C: { plane: 'YZ', x_mm: 0, note: 'Assembly midpoint' },
        },
        feature_history: [
            { id: 'datum_frame', kind: 'datum', units: 'mm' },
            { id: 'base_plate', kind: 'extrude', height_mm: base_thickness_mm, holes: 4 },
            { id: 'pocket_walls', kind: 'extrude_cut_pockets', pocket_count: count, pitch_mm, wall_clearance_mm },
        ],
        mesh,
        triangle_count: mesh.positions.length / 9,
        collision_hull_m: convexHullPoints(mesh, 40),
        collision_hulls_mm,
        mass_properties,
        bom,
        mated_blank: refBlank.bom_item,
    };
}

/**
 * Designed inter-station buffer rack: wraps a parametric mating fixture nest on a steel stand,
 * with placement snapping/mates, linked duplication, floor area, and single-source capacity.
 */
export function buildBufferRack({
    id = 'buf-rack',
    definition_id = 'buffer-rack-def',
    pocket_count = 2,
    pitch_mm = 110,
    width_mm = 80,
    depth_mm = 50,
    wall_clearance_mm = 1.5,
    table_height_mm = 800,
    position_mm = [0, 0, 0],
    rotation_deg = 0,
    grid_mm = 10,
    snap_ref = 'line-centerline',
    explicit_capacity = undefined,
    mates = [],
} = {}) {
    if (explicit_capacity !== undefined && Number(explicit_capacity) !== Math.round(Number(pocket_count))) {
        throw Error(
            `Conflicting buffer capacity: explicit capacity (${explicit_capacity}) conflicts with usable pocket_count (${pocket_count}). Capacity must derive strictly from usable pockets.`,
        );
    }
    const nest = buildFixtureNest({
        id: `${id}-nest`,
        pocket_count,
        pitch_mm,
        width_mm,
        depth_mm,
        wall_clearance_mm,
    });
    const framePadMm = 60;
    const envelope_mm = [
        round3(nest.dimensions_mm[0] + framePadMm),
        round3(Math.max(360, nest.dimensions_mm[1] + framePadMm * 2)),
        round3(table_height_mm + nest.dimensions_mm[2]),
    ];
    const floor_area_m2 = round3((envelope_mm[0] / 1000) * (envelope_mm[1] / 1000));
    const snapped = position_mm.map(v => Math.round(v / grid_mm) * grid_mm);
    const rad = (rotation_deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);

    const toWorldM = localM => [
        round3(snapped[0] / 1000 + c * localM[0] - s * localM[1]),
        round3(snapped[1] / 1000 + s * localM[0] + c * localM[1]),
        round3(snapped[2] / 1000 + table_height_mm / 1000 + localM[2]),
    ];

    const worldPockets = nest.pockets.map(p => ({
        ...p,
        world_seat_pose_m: toWorldM(p.seat_pose_m),
        world_pickup_pose_m: toWorldM(p.pickup_pose_m),
        world_approach_pose_m: toWorldM(p.approach_pose_m),
    }));

    const bom = [
        ...nest.bom,
        {
            part_number: `CAGI-FRAME-4040-${pocket_count}P`,
            name: `40×40 Extrusion Buffer Stand (${envelope_mm[0]}×${envelope_mm[1]}×${table_height_mm} mm)`,
            material: 'Al 6063-T5 Extrusion',
            qty: 1,
            mass_kg: round3(6.5 + pocket_count * 1.1),
        },
        {
            part_number: 'CAGI-FOOT-M10',
            name: 'Leveling Machine Foot M10',
            material: 'Zinc-Plated Steel / NBR',
            qty: 4,
            mass_kg: 0.18,
        },
    ];

    return {
        id,
        definition_id,
        name: `Buffer Rack (${nest.capacity}-Slot)`,
        usable_capacity: nest.capacity,
        capacity: nest.capacity,
        capacity_source: 'derived:pocket_count',
        position_mm: snapped,
        rotation_deg,
        grid_mm,
        snap_ref,
        table_height_mm,
        dimensions_mm: envelope_mm,
        floor_area_m2,
        nest,
        pockets: worldPockets,
        mates: mates.length
            ? mates
            : [
                  { id: `${id}-mate-floor`, kind: 'planar', target: 'floor', offset_mm: 0 },
                  { id: `${id}-mate-ref`, kind: 'align', target: snap_ref, offset_mm: snapped[1] },
              ],
        bom,
        service_zones: [
            {
                id: `${id}-load-zone`,
                kind: 'load',
                center_mm: [0, -(envelope_mm[1] / 2 + 250), table_height_mm / 2],
                size_mm: [envelope_mm[0], 500, table_height_mm],
            },
        ],
    };
}

/** Create a linked duplicate of a designed buffer rack sharing `definition_id` with an independent placement. */
export function duplicateLinkedRack(rack, { id, position_mm, rotation_deg = rack.rotation_deg } = {}) {
    if (!id || id === rack.id) throw Error('duplicateLinkedRack requires a fresh unique id');
    return buildBufferRack({
        ...rack.nest.params,
        id,
        definition_id: rack.definition_id,
        table_height_mm: rack.table_height_mm,
        position_mm: position_mm ?? [rack.position_mm[0], rack.position_mm[1] + rack.dimensions_mm[1] + 200, rack.position_mm[2]],
        rotation_deg,
        grid_mm: rack.grid_mm,
        snap_ref: rack.snap_ref,
    });
}

/**
 * Render a clean, dimensioned orthographic technical drawing SVG for a blank, fixture nest, or buffer rack.
 * Includes top view, front/section elevation, callouts, datum symbols, BOM summary, and title block.
 */
export function renderDimensionedDrawingSvg(item, { title = null, revision = 'Rev A', units = 'mm', sectionCut = true } = {}) {
    const nest = item?.nest ?? item;
    const isNest = !!nest?.pockets;
    const dims = nest.dimensions_mm ?? [80, 50, 25];
    const [L, W, H] = dims;
    const count = isNest ? nest.params.pocket_count : 1;
    const pitch = isNest ? nest.params.pitch_mm : L;
    const opening = isNest ? nest.pocket_opening_mm : [L, W, H];
    const clearance = isNest ? nest.params.wall_clearance_mm : 0;
    const drawingTitle = title ?? item.name ?? 'Parametric Engineering Drawing';
    const massKg = round3(nest.mass_properties?.mass ?? 0);

    const svgW = 760;
    const svgH = 440;
    const scale = Math.min(420 / Math.max(L, 1), 130 / Math.max(W, 1));
    const topCx = 270;
    const topCy = 135;
    const frontCy = 305;
    const drawL = L * scale;
    const drawW = W * scale;
    const drawH = Math.max(24, H * scale);

    const pocketsSvg = isNest
        ? nest.pockets
              .map(p => {
                  const px = topCx + p.center_mm[0] * scale;
                  const pw = opening[0] * scale;
                  const pd = opening[1] * scale;
                  return `<rect x="${(px - pw / 2).toFixed(1)}" y="${(topCy - pd / 2).toFixed(1)}" width="${pw.toFixed(1)}" height="${pd.toFixed(1)}" fill="#e8eef5" stroke="#1f3b5c" stroke-width="1.2"/>
<line x1="${(px - pw / 2 - 4).toFixed(1)}" y1="${topCy.toFixed(1)}" x2="${(px + pw / 2 + 4).toFixed(1)}" y2="${topCy.toFixed(1)}" stroke="#6b7a8c" stroke-dasharray="4 2" stroke-width="0.7"/>
<line x1="${px.toFixed(1)}" y1="${(topCy - pd / 2 - 4).toFixed(1)}" x2="${px.toFixed(1)}" y2="${(topCy + pd / 2 + 4).toFixed(1)}" stroke="#6b7a8c" stroke-dasharray="4 2" stroke-width="0.7"/>
<text x="${px.toFixed(1)}" y="${(topCy + 4).toFixed(1)}" text-anchor="middle" font-size="10" fill="#1f3b5c">P${p.index}</text>`;
              })
              .join('\n')
        : '';

    const sectionPocketsSvg = isNest
        ? nest.pockets
              .map(p => {
                  const px = topCx + p.center_mm[0] * scale;
                  const pw = opening[0] * scale;
                  const pdZ = Math.min(drawH * 0.72, nest.params.pocket_depth_mm * scale);
                  return `<rect x="${(px - pw / 2).toFixed(1)}" y="${(frontCy - drawH / 2).toFixed(1)}" width="${pw.toFixed(1)}" height="${pdZ.toFixed(1)}" fill="#ffffff" stroke="#1f3b5c" stroke-width="1.1"/>`;
              })
              .join('\n')
        : '';

    const pitchDimSvg =
        isNest && count > 1
            ? (() => {
                  const x1 = topCx + nest.pockets[0].center_mm[0] * scale;
                  const x2 = topCx + nest.pockets[1].center_mm[0] * scale;
                  const yDim = topCy + drawW / 2 + 24;
                  return `<line x1="${x1.toFixed(1)}" y1="${(topCy + drawW / 2).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${(yDim + 4).toFixed(1)}" stroke="#334155" stroke-width="0.8"/>
<line x1="${x2.toFixed(1)}" y1="${(topCy + drawW / 2).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(yDim + 4).toFixed(1)}" stroke="#334155" stroke-width="0.8"/>
<line x1="${x1.toFixed(1)}" y1="${yDim.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${yDim.toFixed(1)}" stroke="#0f172a" stroke-width="1"/>
<text x="${((x1 + x2) / 2).toFixed(1)}" y="${(yDim - 4).toFixed(1)}" text-anchor="middle" font-size="10" font-family="monospace" fill="#0f172a">PITCH ${pitch} ${units}</text>`;
              })()
            : '';

    const bomRows = (item.bom ?? nest.bom ?? [item.bom_item].filter(Boolean))
        .slice(0, 5)
        .map(
            (b, i) =>
                `<text x="530" y="${78 + i * 18}" font-size="9.5" font-family="monospace" fill="#1e293b">${b.qty}× ${b.part_number}</text>`,
        )
        .join('\n');

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" data-drawing-units="${units}">
<defs>
  <pattern id="hatch" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
    <line x1="0" y1="0" x2="0" y2="6" stroke="#94a3b8" stroke-width="0.9"/>
  </pattern>
</defs>
<rect x="8" y="8" width="${svgW - 16}" height="${svgH - 16}" fill="#fafbfc" stroke="#0f172a" stroke-width="1.5"/>
<text x="24" y="30" font-size="12" font-weight="700" font-family="sans-serif" fill="#0f172a">${drawingTitle.replace(/[<>&]/g, '')} — TOP PLAN &amp; ${sectionCut ? 'SECTION A-A' : 'FRONT ELEVATION'}</text>
<!-- Top plan view -->
<rect x="${(topCx - drawL / 2).toFixed(1)}" y="${(topCy - drawW / 2).toFixed(1)}" width="${drawL.toFixed(1)}" height="${drawW.toFixed(1)}" fill="#f1f5f9" stroke="#0f172a" stroke-width="1.5"/>
${pocketsSvg}
<!-- Overall length dimension -->
<line x1="${(topCx - drawL / 2).toFixed(1)}" y1="${(topCy - drawW / 2 - 22).toFixed(1)}" x2="${(topCx + drawL / 2).toFixed(1)}" y2="${(topCy - drawW / 2 - 22).toFixed(1)}" stroke="#0f172a" stroke-width="1"/>
<text x="${topCx}" y="${(topCy - drawW / 2 - 26).toFixed(1)}" text-anchor="middle" font-size="10.5" font-family="monospace" fill="#0f172a">${L} ${units}</text>
<!-- Overall depth dimension -->
<line x1="${(topCx - drawL / 2 - 22).toFixed(1)}" y1="${(topCy - drawW / 2).toFixed(1)}" x2="${(topCx - drawL / 2 - 22).toFixed(1)}" y2="${(topCy + drawW / 2).toFixed(1)}" stroke="#0f172a" stroke-width="1"/>
<text x="${(topCx - drawL / 2 - 28).toFixed(1)}" y="${topCy + 3}" text-anchor="end" font-size="10.5" font-family="monospace" fill="#0f172a">${W} ${units}</text>
${pitchDimSvg}
<!-- Section / Front Elevation -->
<text x="24" y="${(frontCy - drawH / 2 - 14).toFixed(1)}" font-size="10" font-family="monospace" fill="#475569">${sectionCut ? 'SECTION A-A' : 'FRONT VIEW'} · DATUM A (Z=0)</text>
<rect x="${(topCx - drawL / 2).toFixed(1)}" y="${(frontCy - drawH / 2).toFixed(1)}" width="${drawL.toFixed(1)}" height="${drawH.toFixed(1)}" fill="${sectionCut ? 'url(#hatch)' : '#e2e8f0'}" stroke="#0f172a" stroke-width="1.5"/>
${sectionPocketsSvg}
<text x="${(topCx + drawL / 2 + 12).toFixed(1)}" y="${frontCy + 4}" font-size="10" font-family="monospace" fill="#0f172a">H = ${H} ${units}</text>
<!-- BOM & Title Block -->
<rect x="520" y="42" width="220" height="145" fill="#ffffff" stroke="#334155" stroke-width="1"/>
<text x="530" y="58" font-size="10" font-weight="700" font-family="sans-serif" fill="#0f172a">PARTS LIST (BOM)</text>
${bomRows}
<rect x="520" y="295" width="220" height="125" fill="#ffffff" stroke="#0f172a" stroke-width="1.2"/>
<text x="530" y="315" font-size="10.5" font-weight="700" font-family="sans-serif" fill="#0f172a">COMMANDAGI ENGINEERING</text>
<text x="530" y="335" font-size="9.5" font-family="monospace" fill="#334155">REV: ${revision} · UNITS: ${units}</text>
<text x="530" y="352" font-size="9.5" font-family="monospace" fill="#334155">POCKETS/CAP: ${count} (derived)</text>
<text x="530" y="369" font-size="9.5" font-family="monospace" fill="#334155">CLEARANCE: ${clearance} ${units}</text>
<text x="530" y="386" font-size="9.5" font-family="monospace" fill="#334155">MASS: ${massKg} kg</text>
<text x="530" y="405" font-size="8.5" font-family="monospace" fill="#64748b">DATUM A: Z=0 · B: Y=0 · C: X=0</text>
</svg>`;
}

// ── Layout, Interference, Service Clearance, Robot Reach & Overconstraint Validator ──

/** Default physical cell layout for the two-station line (mill, buffer rack, finisher, stores, fg, tending robot). */
export function buildTwoStationLayout({
    pocket_count = 2,
    pitch_mm = 110,
    width_mm = 80,
    depth_mm = 50,
    wall_clearance_mm = 1.5,
    mill_position_mm = [-1200, 0, 0],
    rack_position_mm = [0, 0, 0],
    finisher_position_mm = [1250, 0, 0],
    stores_position_mm = [-2400, 0, 0],
    fg_position_mm = [2450, 0, 0],
    robot_position_mm = [0, -780, 0],
    robot_reach_mm = [220, 1450],
    stationBMachines = 1,
    physicalSecondFinisher = false,
    aisle_min_width_mm = 900,
    aisle_front_y_mm = -2200,
    mates = [],
} = {}) {
    const rack = buildBufferRack({
        id: 'buf-rack',
        pocket_count,
        pitch_mm,
        width_mm,
        depth_mm,
        wall_clearance_mm,
        position_mm: rack_position_mm,
    });

    const units = [
        {
            id: 'stores-rack',
            station: null,
            location: 'stores',
            kind: 'store',
            position_mm: stores_position_mm,
            rotation_deg: 0,
            dimensions_mm: [700, 600, 1100],
            service_zones: [{ id: 'stores-load', kind: 'load', center_mm: [0, -550, 550], size_mm: [700, 500, 1100] }],
        },
        {
            id: 'mill-a1',
            station: 'a',
            kind: 'machine',
            fixed: true,
            position_mm: mill_position_mm,
            rotation_deg: 0,
            dimensions_mm: [1100, 950, 1850],
            service_zones: [
                { id: 'mill-operator', kind: 'operator', center_mm: [0, -725, 900], size_mm: [900, 500, 1800] },
                { id: 'mill-maint', kind: 'maintenance', center_mm: [0, 775, 900], size_mm: [900, 600, 1800] },
            ],
        },
        {
            id: rack.id,
            station: null,
            location: 'buf',
            kind: 'buffer',
            position_mm: rack.position_mm,
            rotation_deg: rack.rotation_deg,
            dimensions_mm: rack.dimensions_mm,
            service_zones: rack.service_zones,
            rack,
        },
        {
            id: 'finisher-b1',
            station: 'b',
            kind: 'machine',
            position_mm: finisher_position_mm,
            rotation_deg: 0,
            dimensions_mm: [1050, 900, 1750],
            service_zones: [
                { id: 'fin-operator', kind: 'operator', center_mm: [0, -700, 900], size_mm: [850, 500, 1750] },
                { id: 'fin-maint', kind: 'maintenance', center_mm: [0, 750, 900], size_mm: [850, 600, 1750] },
            ],
        },
        {
            id: 'fg-rack',
            station: null,
            location: 'fg',
            kind: 'store',
            position_mm: fg_position_mm,
            rotation_deg: 0,
            dimensions_mm: [700, 600, 1100],
            service_zones: [{ id: 'fg-unload', kind: 'load', center_mm: [0, -550, 550], size_mm: [700, 500, 1100] }],
        },
    ];

    if (stationBMachines > 1 && physicalSecondFinisher) {
        units.push({
            id: 'finisher-b2',
            station: 'b',
            kind: 'machine',
            position_mm: [finisher_position_mm[0], finisher_position_mm[1] + 1500, 0],
            rotation_deg: 0,
            dimensions_mm: [1050, 900, 1750],
            service_zones: [
                { id: 'fin2-operator', kind: 'operator', center_mm: [0, -700, 900], size_mm: [850, 500, 1750] },
            ],
        });
    }

    const robots = [
        {
            id: 'tend-arm-1',
            base_mm: robot_position_mm,
            shoulder_z_mm: 520,
            reach_min_mm: robot_reach_mm[0],
            reach_max_mm: robot_reach_mm[1],
            link1_mm: 720,
            link2_mm: 730,
            targets: rack.pockets.map(p => ({
                id: p.id,
                pickup_mm: p.world_pickup_pose_m.map(v => v * 1000),
                approach_mm: p.world_approach_pose_m.map(v => v * 1000),
            })),
        },
    ];

    return {
        id: 'two-station-layout',
        units,
        rack,
        robots,
        aisles: [{ id: 'front-aisle', min_width_mm: aisle_min_width_mm, wall_y_mm: aisle_front_y_mm }],
        mates: [
            { id: 'mill-anchor', kind: 'fixed', target: 'mill-a1', position_mm: mill_position_mm },
            ...rack.mates,
            ...mates,
        ],
    };
}

function aabbOfUnit(u, boxCenterLocal = null, boxSize = null) {
    const dims = boxSize ?? u.dimensions_mm ?? [100, 100, 100];
    const centerLocal = boxCenterLocal ?? [0, 0, dims[2] / 2];
    const rad = ((u.rotation_deg ?? 0) * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const p = u.position_mm ?? [0, 0, 0];
    const cx = p[0] + c * centerLocal[0] - s * centerLocal[1];
    const cy = p[1] + s * centerLocal[0] + c * centerLocal[1];
    const cz = p[2] + centerLocal[2];
    const hx = (Math.abs(c) * dims[0] + Math.abs(s) * dims[1]) / 2;
    const hy = (Math.abs(s) * dims[0] + Math.abs(c) * dims[1]) / 2;
    const hz = dims[2] / 2;
    return { lo: [cx - hx, cy - hy, cz - hz], hi: [cx + hx, cy + hy, cz + hz] };
}

/** Signed separation distance between two AABBs in mm (negative = penetration depth). */
function aabbSignedDistanceMm(a, b) {
    const gaps = [0, 1, 2].map(i => Math.max(a.lo[i] - b.hi[i], b.lo[i] - a.hi[i]));
    const maxGap = Math.max(...gaps);
    if (maxGap < 0) return round3(maxGap); // penetration (negative)
    return round3(Math.hypot(...gaps.map(g => Math.max(0, g))));
}

/**
 * Validate factory layout consequences:
 *   - AABB body interference between units
 *   - Service / operator / maintenance / load-unload keep-out envelopes (plus `checkFactory` parity)
 *   - Aisle clearance limits
 *   - Robot reach: explicitly distinguishes `approximate_reach_volume` vs `solved_pose` vs `collision_checked_path`
 *   - Mate overconstraint detection
 *   - Buffer capacity single-source consistency
 */
export function validateFactoryLayout(layout) {
    const violations = [];
    const units = layout?.units ?? [];
    const boxes = units.map(u => ({ u, box: aabbOfUnit(u) }));

    // 1. Capacity single-source check against operations spec
    if (layout?.rack && layout?.spec) {
        const bufLoc = layout.spec.locations?.find(l => l.id === (layout.bufferLocId ?? 'buf'));
        if (bufLoc && bufLoc.capacity !== layout.rack.usable_capacity) {
            violations.push({
                id: 'capacity-conflict',
                severity: 'error',
                kind: 'capacity_conflict',
                pair: [layout.rack.id, bufLoc.id],
                constraint: 'single-source-capacity',
                min_distance_mm: null,
                message: `Buffer location "${bufLoc.id}" capacity (${bufLoc.capacity}) conflicts with designed rack usable pockets (${layout.rack.usable_capacity}).`,
                fix_preview: {
                    description: `Sync rack pocket_count and ${bufLoc.id}.capacity to ${layout.rack.usable_capacity}`,
                    patch: { bufferCapacity: layout.rack.usable_capacity },
                },
            });
        }
    }

    // 2. Pairwise AABB body interference
    for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i];
            const b = boxes[j];
            const dist = aabbSignedDistanceMm(a.box, b.box);
            if (dist < -1e-3) {
                const moveTarget = b.u.fixed ? a.u : b.u;
                const other = moveTarget === a.u ? b.u : a.u;
                const shiftX = Math.ceil((other.dimensions_mm[0] + moveTarget.dimensions_mm[0]) / 2 + 120);
                const dir = moveTarget.position_mm[0] >= other.position_mm[0] ? 1 : -1;
                violations.push({
                    id: `interference:${a.u.id}:${b.u.id}`,
                    severity: 'error',
                    kind: 'interference',
                    pair: [a.u.id, b.u.id],
                    constraint: 'body-non-interference',
                    min_distance_mm: dist,
                    message: `Body interference between ${a.u.id} and ${b.u.id} (overlap ${Math.abs(dist)} mm).`,
                    fix_preview: {
                        description: `Shift ${moveTarget.id} to X=${other.position_mm[0] + dir * shiftX} mm (120 mm clear)`,
                        patch: {
                            unit_move: {
                                id: moveTarget.id,
                                position_mm: [other.position_mm[0] + dir * shiftX, moveTarget.position_mm[1], moveTarget.position_mm[2]],
                            },
                        },
                    },
                });
            }
        }
    }

    // 3. Service / operator / maintenance / load-unload zones (compatible with factory.js checkFactory)
    const factoryDesign = {
        units: units.map(u => ({
            id: u.id,
            position: u.position_mm ?? [0, 0, 0],
            rotation: ((u.rotation_deg ?? 0) * Math.PI) / 180,
            size_mm: u.dimensions_mm,
        })),
        scene: layout?.spec ? { systems: [layout.spec] } : undefined,
    };
    const defMap = new Map(
        units.map(u => [
            u.id,
            {
                dimensions_mm: u.dimensions_mm,
                machine: { service: u.service_zones ?? [] },
            },
        ]),
    );
    const coreIssues = checkFactory(factoryDesign, u => defMap.get(u.id));
    for (const issue of coreIssues) {
        if (issue.rule === 'service-zone') {
            const [uA, uB] = issue.units ?? ['unknown', 'unknown'];
            const recA = units.find(u => u.id === uA);
            const recB = units.find(u => u.id === uB);
            let minD = -1;
            if (recA && recB) {
                const bBox = aabbOfUnit(recB);
                for (const z of recA.service_zones ?? []) {
                    const d = aabbSignedDistanceMm(aabbOfUnit(recA, z.center_mm, z.size_mm), bBox);
                    if (d < 0) {
                        minD = d;
                        break;
                    }
                }
            }
            violations.push({
                id: `service:${uA}:${uB}`,
                severity: 'error',
                kind: 'service_clearance',
                pair: [uA, uB],
                constraint: 'service-zone-keepout',
                min_distance_mm: minD,
                message: issue.message,
                fix_preview: {
                    description: `Offset ${uB} outside ${uA} service envelope (+250 mm clearance)`,
                    patch: { unit_offset: { id: uB, dy_mm: 250 } },
                },
            });
        }
    }

    // 4. Aisle width clearance
    for (const aisle of layout?.aisles ?? []) {
        for (const { u, box } of boxes) {
            const aisleWidth = round3(box.lo[1] - aisle.wall_y_mm);
            if (aisleWidth < aisle.min_width_mm) {
                violations.push({
                    id: `aisle:${aisle.id}:${u.id}`,
                    severity: 'error',
                    kind: 'aisle_clearance',
                    pair: [aisle.id, u.id],
                    constraint: `aisle-min-${aisle.min_width_mm}mm`,
                    min_distance_mm: aisleWidth,
                    message: `${u.id} narrows ${aisle.id} to ${aisleWidth} mm (limit ${aisle.min_width_mm} mm).`,
                    fix_preview: {
                        description: `Shift ${u.id} +${Math.ceil(aisle.min_width_mm - aisleWidth)} mm in +Y to restore aisle width`,
                        patch: { unit_offset: { id: u.id, dy_mm: Math.ceil(aisle.min_width_mm - aisleWidth) } },
                    },
                });
            }
        }
    }

    // 5. Robot reach check: approximate_reach_volume vs solved_pose vs collision_checked_path
    const reachReport = [];
    for (const robot of layout?.robots ?? []) {
        const base = robot.base_mm ?? [0, 0, 0];
        const shoulder = [base[0], base[1], (base[2] ?? 0) + (robot.shoulder_z_mm ?? 500)];
        const l1 = robot.link1_mm ?? 700;
        const l2 = robot.link2_mm ?? 700;
        for (const target of robot.targets ?? []) {
            const distPickup = round3(
                Math.hypot(
                    target.pickup_mm[0] - shoulder[0],
                    target.pickup_mm[1] - shoulder[1],
                    target.pickup_mm[2] - shoulder[2],
                ),
            );
            const distApproach = round3(
                Math.hypot(
                    target.approach_mm[0] - shoulder[0],
                    target.approach_mm[1] - shoulder[1],
                    target.approach_mm[2] - shoulder[2],
                ),
            );
            const approxOk = distPickup >= robot.reach_min_mm && distPickup <= robot.reach_max_mm;
            // Analytical 2-link IK solvability for both pickup and vertical approach pose
            const maxSpan = l1 + l2;
            const minSpan = Math.abs(l1 - l2);
            const solvedPickup = distPickup >= minSpan && distPickup <= maxSpan;
            const solvedApproach = distApproach >= minSpan && distApproach <= maxSpan;
            const solvedOk = solvedPickup && solvedApproach;

            reachReport.push({
                robot: robot.id,
                target: target.id,
                distance_pickup_mm: distPickup,
                distance_approach_mm: distApproach,
                approximate_reach_volume: approxOk ? 'reachable' : 'out_of_volume',
                solved_pose: solvedOk ? 'solved' : 'unsolvable',
                collision_checked_path: 'unverified',
            });

            if (!approxOk || !solvedOk) {
                const margin = round3(robot.reach_max_mm - Math.max(distPickup, distApproach));
                violations.push({
                    id: `reach:${robot.id}:${target.id}`,
                    severity: 'error',
                    kind: 'reach_limit',
                    pair: [robot.id, target.id],
                    constraint: solvedOk ? 'approximate-reach-volume' : 'solved-approach-pose',
                    min_distance_mm: margin,
                    message: `Robot ${robot.id} cannot solve pickup/approach pose for ${target.id} (pickup ${distPickup} mm, approach ${distApproach} mm, max ${Math.min(robot.reach_max_mm, maxSpan)} mm).`,
                    fix_preview: {
                        description: `Reduce pocket_count or bring ${target.id} within ${Math.min(robot.reach_max_mm, maxSpan)} mm of ${robot.id}`,
                        patch: { move_robot_toward: target.id },
                    },
                });
            }
        }
    }

    // 6. Overconstraint check on mates (multiple conflicting fixed/position mates on one unit)
    const matesByTarget = new Map();
    for (const m of layout?.mates ?? []) {
        const list = matesByTarget.get(m.target) ?? [];
        list.push(m);
        matesByTarget.set(m.target, list);
    }
    for (const [target, list] of matesByTarget.entries()) {
        const fixedMates = list.filter(m => m.kind === 'fixed' || m.kind === 'coincident');
        if (fixedMates.length > 1) {
            const p0 = JSON.stringify(fixedMates[0].position_mm ?? fixedMates[0].offset_mm);
            const conflicting = fixedMates.slice(1).find(m => JSON.stringify(m.position_mm ?? m.offset_mm) !== p0);
            if (conflicting) {
                violations.push({
                    id: `overconstraint:${target}`,
                    severity: 'error',
                    kind: 'overconstraint',
                    pair: [fixedMates[0].id, conflicting.id],
                    constraint: 'mate-consistency',
                    min_distance_mm: null,
                    message: `Overconstrained unit "${target}": conflicting mates ${fixedMates[0].id} and ${conflicting.id}.`,
                    fix_preview: {
                        description: `Remove redundant mate ${conflicting.id}`,
                        patch: { remove_mate: conflicting.id },
                    },
                });
            }
        }
    }

    // Total bounding floor area across placed units (m²)
    let floorAreaM2 = 0;
    for (const u of units) {
        const d = u.dimensions_mm ?? [0, 0, 0];
        floorAreaM2 += (d[0] / 1000) * (d[1] / 1000);
    }

    const errors = violations.filter(v => v.severity === 'error');
    const warnings = violations.filter(v => v.severity === 'warning');

    return {
        valid: errors.length === 0,
        status: errors.length === 0 ? 'ok' : 'infeasible_layout',
        errors,
        warnings,
        violations,
        floor_area_m2: round3(floorAreaM2),
        reach_report: reachReport,
        safety_disclaimer:
            'Configured engineering clearance and kinematic reach checks only; not a physical safety or regulatory compliance certification.',
    };
}

/**
 * Constrained search over feasible `(bufferCapacity, cutCycleS, finishCycleS, stationBMachines)`
 * alternatives reporting Pareto tradeoffs in finished output / makespan, floor area (m²), and queue time.
 * Never invents capital or labor costs unless `bounds.costBasis` is explicitly provided by the user.
 */
export function searchFeasibleAlternatives(baselineSpec = TWO_STATION_BASELINE_SPEC, bounds = {}) {
    const bufferCapacities = bounds.bufferCapacities ?? [2, 3, 4];
    const cutCycles = bounds.cutCycles ?? [10, 8];
    const finishCycles = bounds.finishCycles ?? [15, 12];
    const stationBMachinesList = bounds.stationBMachines ?? [1, 2];
    const maxFloorAreaM2 = bounds.maxFloorAreaM2 ?? Infinity;
    const allowPlanning = bounds.allowPlanning ?? true;
    const costBasis = bounds.costBasis ?? null;

    const evaluated = [];
    const feasible = [];
    const infeasible = [];

    for (const bufferCapacity of bufferCapacities) {
        for (const cutCycleS of cutCycles) {
            for (const finishCycleS of finishCycles) {
                for (const stationBMachines of stationBMachinesList) {
                    const physicalSecond = stationBMachines > 1 && !!bounds.layoutSecondFinisher;
                    const layout = buildTwoStationLayout({
                        pocket_count: bufferCapacity,
                        stationBMachines,
                        physicalSecondFinisher: physicalSecond,
                    });
                    const layoutValidation = validateFactoryLayout(layout);
                    const run = runLineExperiment(baselineSpec, {
                        bufferCapacity,
                        cutCycleS,
                        finishCycleS,
                        stationBMachines,
                        layout,
                    });

                    // Account for required floor space of parallel machines even in count-only planning scenarios
                    // so an extra finisher never appears "free" in floor-area Pareto tradeoffs.
                    const extraFinisherAreaM2 =
                        stationBMachines > 1 && !physicalSecond ? round3((stationBMachines - 1) * 1.05 * 0.9) : 0;
                    const effectiveFloorAreaM2 = round3(layoutValidation.floor_area_m2 + extraFinisherAreaM2);

                    const isFeasible =
                        run.status === 'ok' &&
                        layoutValidation.valid &&
                        effectiveFloorAreaM2 <= maxFloorAreaM2 &&
                        (allowPlanning || run.scenario_kind !== 'planning');

                    const cost = costBasis
                        ? {
                              basis: 'user_supplied',
                              capital_usd: round3(
                                  (costBasis.rack_slot_usd ?? 0) * bufferCapacity +
                                      (costBasis.finisher_machine_usd ?? 0) * Math.max(0, stationBMachines - 1),
                              ),
                              labor_usd_per_order: round3(
                                  ((run.last_s ?? 0) / 3600) * (costBasis.operator_usd_per_h ?? 0),
                              ),
                          }
                        : null;

                    const entry = {
                        params: { bufferCapacity, cutCycleS, finishCycleS, stationBMachines },
                        feasible: isFeasible,
                        scenario_kind: run.scenario_kind,
                        last_s: run.last_s,
                        completed: run.completed,
                        blocked_s: run.blocked_s,
                        queue_s: run.queue_s,
                        mean_lead_s: run.mean_lead_s,
                        floor_area_m2: effectiveFloorAreaM2,
                        limiting_station: run.limiting_resource?.station_id ?? null,
                        violations: layoutValidation.violations,
                        cost,
                    };
                    evaluated.push(entry);
                    if (isFeasible) feasible.push(entry);
                    else infeasible.push(entry);
                }
            }
        }
    }

    // Pareto-optimal set minimizing (last_s, floor_area_m2, queue_s)
    const pareto = feasible.filter(a => {
        return !feasible.some(
            b =>
                b !== a &&
                b.last_s <= a.last_s &&
                b.floor_area_m2 <= a.floor_area_m2 &&
                b.queue_s <= a.queue_s &&
                (b.last_s < a.last_s || b.floor_area_m2 < a.floor_area_m2 || b.queue_s < a.queue_s),
        );
    });

    return {
        evaluated_count: evaluated.length,
        feasible,
        infeasible,
        pareto,
        cost_disclosure: costBasis
            ? 'Capital and labor estimates computed strictly from user-supplied costBasis.'
            : 'No capital or labor cost estimates shown because no user costBasis was supplied.',
    };
}

// ── Plant-Agnostic Reuse Adapter (Two-Station Line ↔ Factory D) ──

/** Declarative plant adapter map for the Two-Station reference line. */
export const TWO_STATION_PLANT_MAP = Object.freeze({
    id: 'two-station-line',
    name: 'Two-Station CNC & Finish Line',
    vocabulary: {
        part: 'Aluminum Housing',
        blank: 'Aluminum Blank',
        upstream: 'Mill (Station A)',
        downstream: 'Finisher (Station B)',
        buffer: 'Inter-station Buffer Rack',
    },
    mapping: {
        upstreamStation: 'a',
        downstreamStation: 'b',
        infeedLoc: 'stores',
        bufferLoc: 'buf',
        outfeedLoc: 'fg',
        itemId: 'part',
        blankItemId: 'blank',
        cutOpId: 'cut',
        finishOpId: 'finish',
        orderId: 'wo',
        upstreamMachine: 'a.1',
        downstreamMachine: 'b.1',
    },
    zones: ['stores', 'station-a', 'buffer-rack', 'station-b', 'finished-goods'],
    cameras: {
        overview: { id: 'cam-line-overhead', label: 'Line Overhead Camera', available: true },
        fixture: { id: 'cam-rack-nest', label: 'Buffer Nest Inspection Camera', available: true },
    },
    sensors: {
        nest_seat_switch: { channel: 'io.buf_rack.seat', status: 'available', verification: 'verified_in_sim' },
        mill_door_interlock: { channel: 'io.mill_a.door', status: 'available', verification: 'verified_in_sim' },
    },
    baseline_spec: TWO_STATION_BASELINE_SPEC,
});

/**
 * Compact runnable stage spec for Factory D using the REAL station & location IDs from
 * `working/home+user-commandagi+global/factories/fulfilment-center/fulfilment-center.3d.tsx`
 * (`gtp`, `pack`, `gtp-in`, `pack-in`, `lane-ups`, `ord-ups`, `each-a`).
 */
export const FACTORY_D_STAGE_SPEC = Object.freeze({
    id: 'fulfilment',
    kind: 'operations',
    items: [
        { id: 'each-a', label: 'SKU A (light case), one unit' },
        { id: 'ord-ups', label: 'An order for UPS Ground', bom: [{ item: 'each-a', qty: 1 }] },
    ],
    locations: [
        {
            id: 'gtp-in',
            label: "Pick stations' source shelves",
            kind: 'store',
            capacity: 600,
            stock: [{ item: 'each-a', qty: 12, lot: 'L-A-0' }],
        },
        { id: 'pack-in', label: 'Pack-in belt', kind: 'buffer', capacity: 3 },
        { id: 'lane-ups', label: 'Sorter lane, UPS Ground', kind: 'store', capacity: 120 },
    ],
    stations: [
        { id: 'gtp', label: 'Goods-to-person pick stations', machines: 1, in: 'gtp-in', out: 'pack-in' },
        { id: 'pack', label: 'Pack benches', machines: 1, in: 'pack-in', out: 'lane-ups' },
    ],
    routings: [
        {
            item: 'ord-ups',
            to: 'lane-ups',
            ops: [
                { id: 'pick', station: 'gtp', cycle_s: 9, consumes: [{ item: 'each-a', qty: 1 }] },
                { id: 'pack', station: 'pack', cycle_s: 41 },
            ],
        },
    ],
    orders: [{ id: 'SO-100001', label: 'UPS Ground Wave 1', item: 'ord-ups', qty: 12 }],
});

/**
 * Declarative plant adapter map for Factory D (`fulfilment-center.3d.tsx`), proving the exact
 * same design/review/comparison/work-instruction engine runs with different station/location IDs,
 * different cameras, and an explicitly missing sensor (`missing_signal` / `unverified`).
 */
export const FACTORY_D_PLANT_MAP = Object.freeze({
    id: 'factory-d',
    name: 'Factory D — Fulfilment Center',
    source_design: 'working/home+user-commandagi+global/factories/fulfilment-center/fulfilment-center.3d.tsx',
    vocabulary: {
        part: 'UPS Ground Parcel',
        blank: 'SKU A Pick Unit',
        upstream: 'Goods-to-person pick stations (gtp)',
        downstream: 'Pack benches (pack)',
        buffer: 'Pack-in belt (pack-in)',
    },
    zones: ['receiving-docks', 'reserve-storage', 'forward-pick', 'gtp-pick', 'pack-mezzanine', 'shipping-docks'],
    mapping: {
        upstreamStation: 'gtp',
        downstreamStation: 'pack',
        infeedLoc: 'gtp-in',
        bufferLoc: 'pack-in',
        outfeedLoc: 'lane-ups',
        itemId: 'ord-ups',
        blankItemId: 'each-a',
        cutOpId: 'pick',
        finishOpId: 'pack',
        orderId: 'SO-100001',
        upstreamMachine: 'gtp.1',
        downstreamMachine: 'pack.1',
    },
    cameras: {
        overview: { id: 'cam-pack-mezz-north', label: 'Pack Mezzanine Overview Camera', available: true },
        fixture: { id: 'cam-pack-bench-1', label: 'Pack Bench 1 Overhead Camera', available: true },
    },
    sensors: {
        tote_photoeye: { channel: 'io.pack_in.photoeye', status: 'available', verification: 'verified_in_sim' },
        checkweigher_scale: {
            channel: 'io.pack.checkweigher',
            status: 'missing_signal',
            verification: 'unverified',
            reason: 'Checkweigher telemetry channel is absent in this Factory D fixture; parcel weight seating remains unverified.',
        },
    },
    baseline_spec: FACTORY_D_STAGE_SPEC,
});

/**
 * Create a plant-agnostic adapter that binds the shared experiment, replay, sensor-verification,
 * and work-instruction engine to any declarative plant map.
 */
export function createPlantAdapter(plantMap = TWO_STATION_PLANT_MAP) {
    if (!plantMap?.id || !plantMap?.mapping || !plantMap?.baseline_spec) {
        throw Error('createPlantAdapter requires { id, mapping, baseline_spec }');
    }

    function sensorReport() {
        const entries = Object.entries(plantMap.sensors ?? {}).map(([key, s]) => ({
            id: key,
            channel: s.channel,
            status: s.status === 'available' ? 'ok' : 'missing_signal',
            verification: s.status === 'available' ? s.verification ?? 'verified_in_sim' : 'unverified',
            reason: s.reason ?? null,
        }));
        const missing = entries.filter(s => s.status === 'missing_signal');
        return {
            plant_id: plantMap.id,
            sensors: entries,
            missing_count: missing.length,
            overall_status: missing.length > 0 ? 'missing_signal' : 'ok',
            verification: missing.length > 0 ? 'unverified' : 'verified_in_sim',
        };
    }

    function runExperiment(overrides = {}) {
        return runLineExperiment(plantMap.baseline_spec, {
            ...overrides,
            mapping: plantMap.mapping,
        });
    }

    function inspectAt(events, t) {
        return inspectMoment(events, t, plantMap.mapping);
    }

    function buildTree(spec = plantMap.baseline_spec) {
        return {
            plant_id: plantMap.id,
            plant_name: plantMap.name,
            zones: [...(plantMap.zones ?? [])],
            orders: (spec.orders ?? []).map(o => ({
                id: o.id,
                label: o.label ?? o.id,
                item: o.item,
                qty: o.qty,
                kind: 'order',
            })),
            routings: (spec.routings ?? []).map(r => ({
                id: `routing:${r.item}`,
                item: r.item,
                to: r.to,
                kind: 'routing',
                ops: r.ops.map(op => ({
                    id: op.id,
                    station: op.station,
                    cycle_s: op.cycle_s,
                    kind: 'operation',
                })),
            })),
            stations: (spec.stations ?? []).map(s => ({
                id: s.id,
                label: s.label ?? s.id,
                machines: machinesOf(s),
                in: s.in,
                out: s.out,
                kind: 'station',
            })),
            locations: (spec.locations ?? []).map(l => ({
                id: l.id,
                label: l.label ?? l.id,
                location_kind: l.kind,
                capacity: l.capacity,
                kind: 'location',
            })),
            cameras: Object.values(plantMap.cameras ?? {}),
            sensors: sensorReport().sensors,
        };
    }

    return {
        id: plantMap.id,
        name: plantMap.name,
        plantMap,
        sensorReport,
        runExperiment,
        inspectAt,
        buildTree,
    };
}

// ── Stateful Factory Design Session (Undo/Redo/Reset, Persistence, Holds & Commands) ──

function defaultRackParamsForPlant(plantMap) {
    const bufLoc = plantMap.baseline_spec.locations.find(l => l.id === plantMap.mapping.bufferLoc);
    return {
        pocket_count: bufLoc?.capacity ?? 2,
        pitch_mm: 110,
        width_mm: 80,
        depth_mm: 50,
        wall_clearance_mm: 1.5,
        position_mm: [0, 0, 0],
        rotation_deg: 0,
        mill_position_mm: [-1200, 0, 0],
        finisher_position_mm: [1250, 0, 0],
        physicalSecondFinisher: false,
    };
}

/**
 * Create a stateful Factory Design Mode session with:
 *   - Undo / Redo / Reset history
 *   - Automatic cache invalidation when any parameter changes
 *   - Validation guard rejecting invalid CAD/layout/ops edits while preserving original state
 *   - Native JSON save/reopen round-trip and shareable URL hash encoding
 *   - Operator hold -> engineering branch -> before/after work instruction -> disposition -> reopen
 *   - Plant switcher (`two-station-line` <-> `factory-d`)
 */
export function createFactoryDesignSession({
    plantMap = TWO_STATION_PLANT_MAP,
    initialState = null,
} = {}) {
    let adapter = createPlantAdapter(plantMap);
    let baselineSpec = clone(adapter.plantMap.baseline_spec);
    let baselineRackParams = defaultRackParamsForPlant(adapter.plantMap);

    let state = {
        plantId: adapter.id,
        revision: 1,
        spec: clone(baselineSpec),
        rackParams: clone(baselineRackParams),
        alignBy: 'wall_time',
        cursor_s: adapter.id === 'two-station-line' ? 82 : 60,
        holds: [],
        workInstructions: [],
        commandLog: [],
    };

    const undoStack = [];
    const redoStack = [];

    // Explicit run cache keyed by spec hash + rack hash; invalidated immediately on mutation.
    let baselineCache = null;
    let currentCache = null;
    let recomputeCount = 0;

    function invalidateCache() {
        currentCache = null;
    }

    function snapshot() {
        return clone({
            plantId: state.plantId,
            revision: state.revision,
            spec: state.spec,
            rackParams: state.rackParams,
            alignBy: state.alignBy,
            cursor_s: state.cursor_s,
            holds: state.holds,
            workInstructions: state.workInstructions,
        });
    }

    function restoreSnapshot(snap) {
        state = {
            ...clone(snap),
            commandLog: state.commandLog,
        };
        invalidateCache();
    }

    function buildCurrentLayout(rackParams = state.rackParams, spec = state.spec) {
        const downStation = spec.stations.find(s => s.id === adapter.plantMap.mapping.downstreamStation);
        return buildTwoStationLayout({
            pocket_count: rackParams.pocket_count,
            pitch_mm: rackParams.pitch_mm,
            width_mm: rackParams.width_mm,
            depth_mm: rackParams.depth_mm,
            wall_clearance_mm: rackParams.wall_clearance_mm,
            mill_position_mm: rackParams.mill_position_mm,
            rack_position_mm: rackParams.position_mm,
            finisher_position_mm: rackParams.finisher_position_mm,
            stationBMachines: downStation?.machines ?? 1,
            physicalSecondFinisher: !!rackParams.physicalSecondFinisher,
        });
    }

    function getBaselineRun() {
        const key = hashValue({ spec: baselineSpec, rack: baselineRackParams });
        if (baselineCache?.key === key) return baselineCache.run;
        const layout = buildCurrentLayout(baselineRackParams, baselineSpec);
        const run = runLineExperiment(baselineSpec, { mapping: adapter.plantMap.mapping, layout });
        baselineCache = { key, run };
        return run;
    }

    function getCurrentRun() {
        const key = hashValue({ spec: state.spec, rack: state.rackParams });
        if (currentCache?.key === key) return currentCache.run;
        const layout = buildCurrentLayout(state.rackParams, state.spec);
        const run = runLineExperiment(state.spec, { mapping: adapter.plantMap.mapping, layout });
        recomputeCount++;
        currentCache = { key, run };
        return run;
    }

    function getComparison(alignBy = state.alignBy) {
        return compareBranches(getBaselineRun(), getCurrentRun(), { alignBy });
    }

    /**
     * Validate and apply a design/process patch atomically.
     * Rejects invalid CAD dimensions, layout interference/reach failures, or invalid ops specs
     * while leaving the current session state completely untouched.
     */
    function applyPatch(patch, { recordHistory = true, label = 'edit' } = {}) {
        const nextRack = clone(state.rackParams);
        let nextSpec = clone(state.spec);
        const map = adapter.plantMap.mapping;

        try {
            // 1. Apply CAD / rack / layout parameter changes
            if (patch.pocket_count !== undefined) nextRack.pocket_count = Math.round(Number(patch.pocket_count));
            if (patch.bufferCapacity !== undefined) nextRack.pocket_count = Math.round(Number(patch.bufferCapacity));
            if (patch.pitch_mm !== undefined) nextRack.pitch_mm = Number(patch.pitch_mm);
            if (patch.width_mm !== undefined) nextRack.width_mm = Number(patch.width_mm);
            if (patch.depth_mm !== undefined) nextRack.depth_mm = Number(patch.depth_mm);
            if (patch.wall_clearance_mm !== undefined) nextRack.wall_clearance_mm = Number(patch.wall_clearance_mm);
            if (patch.rack_position_mm !== undefined) nextRack.position_mm = [...patch.rack_position_mm];
            if (patch.mill_position_mm !== undefined) nextRack.mill_position_mm = [...patch.mill_position_mm];
            if (patch.finisher_position_mm !== undefined) nextRack.finisher_position_mm = [...patch.finisher_position_mm];
            if (patch.physicalSecondFinisher !== undefined) nextRack.physicalSecondFinisher = !!patch.physicalSecondFinisher;

            // Enforce immutable mill constraint if requested
            if (patch.keepMillFixed && JSON.stringify(nextRack.mill_position_mm) !== JSON.stringify(state.rackParams.mill_position_mm)) {
                throw Error('Constraint violation: mill position must remain fixed.');
            }

            // 2. Validate parametric rack & layout geometry first (single source of capacity!)
            const rack = buildBufferRack({
                pocket_count: nextRack.pocket_count,
                pitch_mm: nextRack.pitch_mm,
                width_mm: nextRack.width_mm,
                depth_mm: nextRack.depth_mm,
                wall_clearance_mm: nextRack.wall_clearance_mm,
                position_mm: nextRack.position_mm,
                rotation_deg: nextRack.rotation_deg,
                explicit_capacity: patch.explicit_capacity,
            });

            // Sync operations buffer capacity strictly from designed rack `usable_capacity`
            if (patch.pocket_count !== undefined || patch.bufferCapacity !== undefined) {
                nextSpec = editOpsSpec(nextSpec, { location: map.bufferLoc, set: { capacity: rack.usable_capacity } });
            }
            if (patch.cutCycleS !== undefined) {
                nextSpec = editOpsSpec(nextSpec, { routing: map.itemId, op: map.cutOpId, set: { cycle_s: Number(patch.cutCycleS) } });
            }
            if (patch.finishCycleS !== undefined) {
                nextSpec = editOpsSpec(nextSpec, { routing: map.itemId, op: map.finishOpId, set: { cycle_s: Number(patch.finishCycleS) } });
            }
            if (patch.stationBMachines !== undefined) {
                nextSpec = editOpsSpec(nextSpec, { station: map.downstreamStation, set: { machines: Math.round(Number(patch.stationBMachines)) } });
            }
            if (patch.stationAMachines !== undefined) {
                nextSpec = editOpsSpec(nextSpec, { station: map.upstreamStation, set: { machines: Math.round(Number(patch.stationAMachines)) } });
            }
            if (patch.demandQty !== undefined) {
                const qty = Math.round(Number(patch.demandQty));
                if (!(qty >= 1)) throw Error(`demandQty must be >= 1 (got ${patch.demandQty})`);
                const infeed = nextSpec.locations.find(l => l.id === map.infeedLoc);
                if (infeed) {
                    const need = Math.max(qty, infeed.stock?.[0]?.qty ?? 0);
                    if (infeed.capacity < need) infeed.capacity = need;
                    if (infeed.stock?.length) infeed.stock[0] = { ...infeed.stock[0], qty: need };
                }
                nextSpec = editOpsSpec(nextSpec, { order: map.orderId, set: { qty } });
            }
            if (patch.opsEdit) {
                nextSpec = editOpsSpec(nextSpec, patch.opsEdit);
            }
            validateOps(nextSpec, { resolved: true });

            const layout = buildCurrentLayout(nextRack, nextSpec);
            const validation = validateFactoryLayout({ ...layout, spec: nextSpec, bufferLocId: map.bufferLoc });
            if (!validation.valid) {
                return {
                    ok: false,
                    rejected: true,
                    preserved_revision: `rev-${state.revision}`,
                    error: validation.errors.map(e => e.message).join('; '),
                    validation,
                };
            }

            if (recordHistory) {
                undoStack.push(snapshot());
                redoStack.length = 0;
            }
            state.revision += 1;
            state.rackParams = nextRack;
            state.spec = nextSpec;
            invalidateCache();

            const run = getCurrentRun();
            return {
                ok: true,
                rejected: false,
                label,
                revision: `rev-${state.revision}`,
                rack,
                validation,
                run,
                comparison: getComparison(),
            };
        } catch (err) {
            return {
                ok: false,
                rejected: true,
                preserved_revision: `rev-${state.revision}`,
                error: err.message,
                validation: null,
            };
        }
    }

    function undo() {
        if (!undoStack.length) return { ok: false, reason: 'nothing_to_undo', revision: `rev-${state.revision}` };
        redoStack.push(snapshot());
        restoreSnapshot(undoStack.pop());
        return { ok: true, revision: `rev-${state.revision}`, run: getCurrentRun(), comparison: getComparison() };
    }

    function redo() {
        if (!redoStack.length) return { ok: false, reason: 'nothing_to_redo', revision: `rev-${state.revision}` };
        undoStack.push(snapshot());
        restoreSnapshot(redoStack.pop());
        return { ok: true, revision: `rev-${state.revision}`, run: getCurrentRun(), comparison: getComparison() };
    }

    function reset() {
        undoStack.push(snapshot());
        redoStack.length = 0;
        state.revision += 1;
        state.spec = clone(baselineSpec);
        state.rackParams = clone(baselineRackParams);
        state.cursor_s = adapter.id === 'two-station-line' ? 82 : 60;
        invalidateCache();
        return { ok: true, revision: `rev-${state.revision}`, run: getCurrentRun(), comparison: getComparison() };
    }

    function switchPlant(nextPlantMap) {
        undoStack.push(snapshot());
        redoStack.length = 0;
        adapter = createPlantAdapter(nextPlantMap);
        baselineSpec = clone(adapter.plantMap.baseline_spec);
        baselineRackParams = defaultRackParamsForPlant(adapter.plantMap);
        baselineCache = null;
        state.plantId = adapter.id;
        state.revision += 1;
        state.spec = clone(baselineSpec);
        state.rackParams = clone(baselineRackParams);
        state.cursor_s = adapter.id === 'two-station-line' ? 82 : 60;
        invalidateCache();
        return { ok: true, plantId: adapter.id, run: getCurrentRun(), sensors: adapter.sensorReport() };
    }

    // ── Operator Feedback Workflow ──

    function addOperatorHold({
        operator = 'operator:shift-1',
        reason,
        note = '',
        timeSpan = null,
        frameRegion = null,
        stationId = adapter.plantMap.mapping.upstreamStation,
        partId = null,
        cameraId = adapter.plantMap.cameras?.fixture?.id ?? null,
        illustrative = false,
    }) {
        if (!reason || typeof reason !== 'string') throw Error('addOperatorHold requires a reason');
        const id = `hold-${state.holds.length + 1}`;
        const hold = {
            id,
            plant_id: adapter.id,
            revision: `rev-${state.revision}`,
            operator,
            reason,
            note,
            time_span: timeSpan,
            frame_region: frameRegion,
            station_id: stationId,
            part_id: partId,
            camera_id: cameraId,
            sensor_status: adapter.sensorReport().overall_status,
            illustrative: !!illustrative,
            status: 'open',
            disposition: null,
            proposed_branch: null,
            work_instruction_id: null,
            history: [{ action: 'created', at_revision: `rev-${state.revision}`, by: operator, reason }],
        };
        state.holds.push(hold);
        return clone(hold);
    }

    function proposeEngineeringBranch(holdId, patch, { author = 'engineer:local', summary = '' } = {}) {
        const hold = state.holds.find(h => h.id === holdId);
        if (!hold) throw Error(`Unknown hold ${holdId}`);
        const res = applyPatch(patch, { recordHistory: true, label: `branch:${holdId}` });
        if (!res.ok) return res;
        hold.proposed_branch = {
            author,
            summary: summary || `Proposed engineering patch from ${holdId}`,
            patch: clone(patch),
            revision: res.revision,
            comparison: res.comparison,
        };
        hold.history.push({ action: 'branch_proposed', at_revision: res.revision, by: author, patch: clone(patch) });
        return { ok: true, hold: clone(hold), comparison: res.comparison, revision: res.revision };
    }

    function generateWorkInstruction(holdId, branchComparison = null, { author = 'engineer:local', title = null } = {}) {
        const hold = state.holds.find(h => h.id === holdId);
        if (!hold) throw Error(`Unknown hold ${holdId}`);
        const comp = branchComparison ?? hold.proposed_branch?.comparison ?? getComparison();
        const id = `wi-${state.workInstructions.length + 1}`;
        const wi = {
            id,
            hold_id: hold.id,
            plant_id: adapter.id,
            plant_name: adapter.name,
            title: title ?? `Work Instruction: ${hold.reason} (${adapter.name})`,
            revision: `rev-${state.revision}`,
            author,
            illustrative: hold.illustrative,
            station_id: hold.station_id,
            camera_id: hold.camera_id,
            sensor_verification: adapter.sensorReport(),
            assumptions: getCurrentRun().provenance.assumptions,
            before: {
                last_s: comp.baseline.last_s,
                blocked_s: comp.baseline.blocked_s,
                queue_s: comp.baseline.queue_s,
                mean_lead_s: comp.baseline.mean_lead_s,
                limiting_station: comp.baseline.limiting_resource?.station_id ?? null,
            },
            after: {
                last_s: comp.candidate.last_s,
                blocked_s: comp.candidate.blocked_s,
                queue_s: comp.candidate.queue_s,
                mean_lead_s: comp.candidate.mean_lead_s,
                limiting_station: comp.candidate.limiting_resource?.station_id ?? null,
                scenario_kind: comp.candidate.scenario_kind,
            },
            deltas: comp.deltas,
            summary: comp.insight,
            steps: [
                `Verify station ${hold.station_id} revision ${`rev-${state.revision}`} before releasing work order.`,
                hold.proposed_branch ? `Apply validated parameter change: ${JSON.stringify(hold.proposed_branch.patch)}.` : 'Inspect baseline process parameters.',
                `Confirm ${adapter.plantMap.vocabulary.buffer} capacity matches physical pockets and verify camera ${hold.camera_id ?? 'n/a'}.`,
                ...(adapter.sensorReport().missing_count > 0
                    ? ['NOTE: One or more sensor channels are unverified (missing_signal); require visual operator confirmation.']
                    : []),
            ],
        };
        state.workInstructions.push(wi);
        hold.work_instruction_id = id;
        hold.history.push({ action: 'work_instruction_generated', at_revision: wi.revision, by: author, work_instruction_id: id });
        return clone(wi);
    }

    function resolveHold(holdId, { disposition = 'accepted', by = 'engineer:local', note = '' } = {}) {
        const hold = state.holds.find(h => h.id === holdId);
        if (!hold) throw Error(`Unknown hold ${holdId}`);
        hold.status = 'resolved';
        hold.disposition = { disposition, by, note, at_revision: `rev-${state.revision}` };
        hold.history.push({ action: 'resolved', disposition, by, note, at_revision: `rev-${state.revision}` });
        return clone(hold);
    }

    function reopenHold(holdId, { by = 'operator:shift-1', reason = 'Reopened for further inspection' } = {}) {
        const hold = state.holds.find(h => h.id === holdId);
        if (!hold) throw Error(`Unknown hold ${holdId}`);
        hold.status = 'reopened';
        hold.history.push({ action: 'reopened', by, reason, at_revision: `rev-${state.revision}` });
        return clone(hold);
    }

    function exportComparison({ format = 'json' } = {}) {
        const comp = getComparison();
        if (format === 'csv') {
            const rows = [
                ['metric', 'baseline', 'candidate', 'delta', 'unit', 'basis'],
                ['last_part_makespan', comp.baseline.last_s, comp.candidate.last_s, comp.deltas.last_s, 's', 'simulated'],
                ['completed_parts', comp.baseline.completed, comp.candidate.completed, comp.deltas.completed, 'parts', 'simulated'],
                ['upstream_blocked', comp.baseline.blocked_s, comp.candidate.blocked_s, comp.deltas.blocked_s, 's', 'simulated'],
                ['total_buffer_queue', comp.baseline.queue_s, comp.candidate.queue_s, comp.deltas.queue_s, 's', 'simulated'],
                ['mean_lead_time', comp.baseline.mean_lead_s, comp.candidate.mean_lead_s, comp.deltas.mean_lead_s, 's', 'simulated'],
                ['floor_area', comp.baseline.floor_area_m2, comp.candidate.floor_area_m2, comp.deltas.floor_area_m2, 'm2', 'configured'],
            ];
            return rows.map(r => r.join(',')).join('\n');
        }
        return JSON.stringify(
            {
                schema: 'commandagi.factory-design-comparison/v1',
                plant_id: adapter.id,
                revision: `rev-${state.revision}`,
                comparison: comp,
                rack_params: state.rackParams,
                sensors: adapter.sensorReport(),
            },
            null,
            2,
        );
    }

    function toJSON() {
        return {
            schema: 'commandagi.factory-design-session/v1',
            plantId: state.plantId,
            revision: state.revision,
            spec: clone(state.spec),
            rackParams: clone(state.rackParams),
            alignBy: state.alignBy,
            cursor_s: state.cursor_s,
            holds: clone(state.holds),
            workInstructions: clone(state.workInstructions),
            commandLog: clone(state.commandLog),
        };
    }

    function encodeStateHash() {
        const compact = {
            p: state.plantId,
            r: state.revision,
            c: state.cursor_s,
            a: state.alignBy,
            rk: {
                pc: state.rackParams.pocket_count,
                pi: state.rackParams.pitch_mm,
                wc: state.rackParams.wall_clearance_mm,
            },
            ops: {
                cut: state.spec.routings[0]?.ops[0]?.cycle_s,
                fin: state.spec.routings[0]?.ops[1]?.cycle_s,
                b: state.spec.stations[1]?.machines,
                qty: state.spec.orders?.[0]?.qty,
            },
        };
        const bytes = new TextEncoder().encode(JSON.stringify(compact));
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        return `#fd=${encodeURIComponent(btoa(bin))}`;
    }

    if (initialState) {
        state = {
            ...state,
            ...clone(initialState),
        };
        invalidateCache();
    }

    return {
        get state() { return clone(state); },
        get revision() { return `rev-${state.revision}`; },
        get plantId() { return adapter.id; },
        get adapter() { return adapter; },
        get canUndo() { return undoStack.length > 0; },
        get canRedo() { return redoStack.length > 0; },
        get recomputeCount() { return recomputeCount; },
        getBaselineRun,
        getCurrentRun,
        getComparison,
        getCurrentRack: () => buildBufferRack(state.rackParams),
        getCurrentLayout: () => buildCurrentLayout(),
        getDrawingSvg: opts => renderDimensionedDrawingSvg(buildBufferRack(state.rackParams), { revision: `rev-${state.revision}`, ...opts }),
        inspectAt: t => adapter.inspectAt(getCurrentRun().events, t),
        setCursor: t => { state.cursor_s = Number(t); return adapter.inspectAt(getCurrentRun().events, state.cursor_s); },
        setAlignBy: mode => { state.alignBy = mode === 'event' ? 'event' : 'wall_time'; return getComparison(); },
        applyPatch,
        undo,
        redo,
        reset,
        switchPlant,
        addOperatorHold,
        proposeEngineeringBranch,
        generateWorkInstruction,
        resolveHold,
        reopenHold,
        exportComparison,
        encodeStateHash,
        toJSON,
        recordCommand: entry => { state.commandLog.push(clone(entry)); },
    };
}

/** Restore a session from serialized JSON (`session.toJSON()`). */
export function factoryDesignSessionFromJSON(json, plantMaps = { 'two-station-line': TWO_STATION_PLANT_MAP, 'factory-d': FACTORY_D_PLANT_MAP }) {
    const data = typeof json === 'string' ? JSON.parse(json) : json;
    const plantMap = plantMaps[data.plantId] ?? TWO_STATION_PLANT_MAP;
    return createFactoryDesignSession({ plantMap, initialState: data });
}

/** Decode a shareable URL hash fragment produced by `session.encodeStateHash()`. */
export function decodeFactoryStateHash(hash) {
    const raw = String(hash ?? '').replace(/^#?fd=/, '');
    if (!raw) return null;
    const bin = atob(decodeURIComponent(raw));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
}

// ── Typed Local Automation Command Interface ──

const WORD_NUMBERS = Object.freeze({
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
});

function parseNumberWord(token) {
    if (token === undefined || token === null) return null;
    const low = String(token).toLowerCase().trim();
    if (low in WORD_NUMBERS) return WORD_NUMBERS[low];
    const n = Number(low);
    return Number.isFinite(n) ? n : null;
}

/**
 * Deterministic local natural-language command parser and executor for Factory Design Mode.
 * Always discloses `{ parser: 'deterministic-rule', model: null, reversible: true }`, validates
 * before applying, lists affected files, and returns a live before/after comparison diff.
 */
export function parseAndExecuteFactoryCommand(session, text, { dryRun = false } = {}) {
    const input = String(text ?? '').trim();
    const low = input.toLowerCase();
    const disclosure = { parser: 'deterministic-rule', model: null, reversible: true };

    if (!input) {
        return { ok: false, ...disclosure, error: 'Empty command.' };
    }
    if (/^undo\b/.test(low)) {
        const res = dryRun ? { ok: session.canUndo } : session.undo();
        return { ...res, ...disclosure, intent: 'undo', input };
    }
    if (/^reset\b/.test(low)) {
        const res = dryRun ? { ok: true } : session.reset();
        return { ...res, ...disclosure, intent: 'reset', input };
    }

    const keepMillFixed = /without moving the mill|keep(?:ing)? (?:the )?mill fixed|don'?t move (?:the )?mill/.test(low);
    const curState = session.state;
    const curSlots = curState.rackParams.pocket_count;
    const patch = {};
    let intent = null;
    const affectedFiles = [];

    // 1. "try two more buffer slots without moving the mill" / "add 2 buffer slots"
    const addSlots = low.match(/(?:try|add)\s+(\w+)\s+more\s+(?:buffer\s+|rack\s+)?(?:slots?|pockets?)/) ??
        low.match(/add\s+(\w+)\s+(?:buffer\s+|rack\s+)?(?:slots?|pockets?)/);
    const setSlots = low.match(/(?:set|resize|make)\s+(?:the\s+)?(?:buffer|rack)(?:\s+rack)?\s+(?:to\s+)?(\w+)\s*(?:slots?|pockets?)?/);
    if (addSlots) {
        const delta = parseNumberWord(addSlots[1]);
        if (delta && delta > 0) {
            intent = 'expand_buffer_rack';
            patch.pocket_count = curSlots + delta;
            patch.bufferCapacity = curSlots + delta;
            if (keepMillFixed) patch.keepMillFixed = true;
            affectedFiles.push(
                'working/home+user-commandagi+examples/factory-demo/fixture-nest.3d.tsx',
                'working/home+user-commandagi+examples/factory-demo/buffer-rack.3d.tsx',
                'working/home+user-commandagi+examples/factory-demo/two-station-line.3d.tsx',
            );
        }
    } else if (setSlots) {
        const target = parseNumberWord(setSlots[1]);
        if (target && target > 0) {
            intent = 'resize_buffer_rack';
            patch.pocket_count = target;
            patch.bufferCapacity = target;
            if (keepMillFixed) patch.keepMillFixed = true;
            affectedFiles.push(
                'working/home+user-commandagi+examples/factory-demo/fixture-nest.3d.tsx',
                'working/home+user-commandagi+examples/factory-demo/buffer-rack.3d.tsx',
                'working/home+user-commandagi+examples/factory-demo/two-station-line.3d.tsx',
            );
        }
    }

    // 2. Finish / pack cycle edit
    const finMatch = low.match(/(?:finish|finisher|pack)(?:\s+cycle)?\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*s?/);
    if (!intent && finMatch) {
        intent = 'set_finish_cycle';
        patch.finishCycleS = Number(finMatch[1]);
        affectedFiles.push('working/home+user-commandagi+examples/factory-demo/two-station-line.3d.tsx');
    }

    // 3. Cut / pick cycle edit
    const cutMatch = low.match(/(?:cut|mill|pick)(?:\s+cycle)?\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*s?/);
    if (!intent && cutMatch) {
        intent = 'set_cut_cycle';
        patch.cutCycleS = Number(cutMatch[1]);
        affectedFiles.push('working/home+user-commandagi+examples/factory-demo/two-station-line.3d.tsx');
    }

    // 4. Parallel finisher / machines
    const parMatch = low.match(/(?:two|2)\s+finishers|add\s+(?:a\s+)?parallel\s+(?:finisher|station\s*b|packer)|(?:set\s+)?(?:station\s*b|finisher|pack)\s+machines?\s+(?:to\s+)?(\w+)/);
    if (!intent && parMatch) {
        intent = 'set_parallel_downstream';
        patch.stationBMachines = parMatch[1] ? parseNumberWord(parMatch[1]) : 2;
        affectedFiles.push('working/home+user-commandagi+examples/factory-demo/two-station-line.3d.tsx');
    }

    // 5. Demand quantity
    const demMatch = low.match(/(?:demand|order|qty|quantity)\s+(?:to\s+)?(\d+)/);
    if (!intent && demMatch) {
        intent = 'set_demand_qty';
        patch.demandQty = Number(demMatch[1]);
        affectedFiles.push('working/home+user-commandagi+examples/factory-demo/two-station-line.3d.tsx');
    }

    // 6. Wall / nest clearance
    const clrMatch = low.match(/(?:wall|nest|pocket)\s+clearance\s+(?:to\s+)?(-?\d+(?:\.\d+)?)\s*(?:mm)?/);
    if (!intent && clrMatch) {
        intent = 'set_nest_clearance';
        patch.wall_clearance_mm = Number(clrMatch[1]);
        affectedFiles.push(
            'working/home+user-commandagi+examples/factory-demo/fixture-nest.3d.tsx',
            'working/home+user-commandagi+examples/factory-demo/buffer-rack.3d.tsx',
        );
    }

    if (!intent) {
        return {
            ok: false,
            ...disclosure,
            input,
            error: `Unrecognized factory command: "${input}".`,
            suggestions: [
                'try two more buffer slots without moving the mill',
                'set finish cycle to 12 s',
                'set cut cycle to 8 s',
                'add parallel finisher',
                'set demand to 14',
                'set nest clearance to 2 mm',
            ],
        };
    }

    const beforeMill = [...curState.rackParams.mill_position_mm];
    if (dryRun) {
        const previewSession = createFactoryDesignSession({ plantMap: session.adapter.plantMap, initialState: curState });
        const preview = previewSession.applyPatch(patch, { recordHistory: false, label: intent });
        return {
            ...preview,
            ...disclosure,
            dry_run: true,
            input,
            intent,
            patch,
            keep_mill_fixed: keepMillFixed,
            mill_position_mm: beforeMill,
            affected_files: affectedFiles,
        };
    }

    const result = session.applyPatch(patch, { recordHistory: true, label: `cmd:${intent}` });
    const afterMill = session.state.rackParams.mill_position_mm;
    const entry = {
        ...result,
        ...disclosure,
        dry_run: false,
        input,
        intent,
        patch,
        keep_mill_fixed: keepMillFixed,
        mill_moved: JSON.stringify(beforeMill) !== JSON.stringify(afterMill),
        mill_position_mm: afterMill,
        affected_files: affectedFiles,
    };
    session.recordCommand({
        input,
        intent,
        patch,
        ok: result.ok,
        revision: result.revision ?? session.revision,
        parser: disclosure.parser,
    });
    return entry;
}

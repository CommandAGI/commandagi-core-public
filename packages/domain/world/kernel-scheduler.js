/**
 * The kernel scheduler: where each ready group of a build runs (docs/local-platform.md § kernels, the scheduler).
 *
 * A group is a set of a document's steps that may run apart from the others (an independent branch of its dependency
 * graph, or the whole document). An executor is a place that runs groups: a page worker, this computer's 3D service, the
 * cloud's. The scheduler places each group on the executor where it is measured to finish first, among the executors it
 * may use:
 *
 *   privacy   a private document (the setting `kernels.private`, a floor: a folder marks its documents) never goes to
 *             an executor in the cloud. Without an executor on this machine it is refused, never sent;
 *   memory    an executor's budget (a page worker's WebAssembly memory, page-kernel.js KEPT_MEMORY_BYTES) holds what it
 *             holds now and the group's estimate, or the group goes elsewhere;
 *   spend     an executor that costs money per second takes a group only while the build's spend stays under its cap
 *             (the setting `kernels.spendCapMicros`, micro-USD a build). One whose price is not stated
 *             (`costPerSecond: null`) takes nothing under a cap;
 *   continuation  a group that reads a body another group makes runs on that group's executor unless every body it
 *             reads there rereads as itself as BRep text (`settled`: docs/research/3d-performance.md § exact
 *             continuation across a BRep boundary). A body that does not (a mirror's image, a fused cylinder) keeps
 *             the groups on both sides together, on one executor.
 *
 * Finish time is measured: each executor keeps an exponentially weighted mean of the time per unit of work, by op class
 * (`record`). An executor not yet measured is estimated from a measured one, scaled by their stated priors (the
 * setting's order: the place listed first has the smaller prior). Hysteresis: a group class stays on the executor it ran
 * on last unless another finishes sooner by more than the margin, so placement does not flap between two executors that
 * measure about the same.
 *
 * Exploration is bounded (`explore`, `probed`): when the kernel is idle, the caller may send a copy of work that already
 * ran to one executor this scheduler has not measured for its class, and record its time. Only a free executor (no
 * price), never the cloud for a private document, one probe at a time per executor and class, and none again after
 * `PROBE_FAILURES` failures. The caller cancels a probe when an edit comes, so a probe never delays an edit: an
 * aborted probe is no failure, and may be sent again at the next idle time.
 *
 * Pure: no DOM, no network. The page (backend.js) and the service's split builds call it with what they measured.
 */

/** The weight of the newest measurement in the mean. */
export const EWMA_ALPHA = 0.3;
/** How much sooner another executor must finish to move a group class off the one it ran on last (a fraction). */
export const HYSTERESIS = 0.25;

/**
 * What a second of a kernel's work in the cloud costs, in micro-USD: the container it runs in, at Cloudflare's list
 * rates (docs/spend.md § what a cloud kernel costs). The 3D kernel runs in a standard-2 (1 vCPU, 6 GiB, 12 GB):
 * $0.000020 a vCPU-second, $0.0000025 a GiB-second and $0.00000007 a GB-second, 35.84 micro-USD, stated as 36. A kernel
 * with no price here states none, and takes no work under a spend cap (`kernels.spendCapMicros`).
 */
export const CLOUD_MICROS_PER_SECOND = Object.freeze({ '3d': 36 });
/** The price per second of `name`'s cloud place, or null when none is stated. */
export const cloudPrice = name => CLOUD_MICROS_PER_SECOND[name] ?? null;

/** How many failed probes of one executor and class end its exploration. */
export const PROBE_FAILURES = 2;

/** Why a group was not placed. */
export const REFUSED = Object.freeze({ private: 'private', memory: 'memory', spend: 'spend', none: 'none' });

/**
 * A scheduler with its measurements. `alpha` and `hysteresis` as above.
 * → { record, estimate, place, last, measured }
 */
export function createKernelScheduler({ alpha = EWMA_ALPHA, hysteresis = HYSTERESIS } = {}) {
    /** `${executor}|${opClass}` → { msPerUnit, samples } */
    const means = new Map();
    /** A group class → the executor it was placed on last. */
    const last = new Map();
    /** `${executor}|${opClass}` → { pending, failures }: the probes asked of executors not measured yet. */
    const probes = new Map();
    const key = (executor, opClass) => `${executor}|${opClass}`;

    /** Record that `executor` ran `work` units of `opClass` in `ms`; `weight`: this sample's in the mean (default `alpha`). */
    function record(executor, opClass, work, ms, weight = alpha) {
        if (!(work > 0) || !(ms >= 0))
            return;
        const k = key(executor, opClass), rate = ms / work, m = means.get(k);
        means.set(k, m ? { msPerUnit: m.msPerUnit + weight * (rate - m.msPerUnit), samples: m.samples + 1 } : { msPerUnit: rate, samples: 1 });
    }

    /**
     * The time `executor` is expected to take for `work` units of `opClass` (ms): its mean; before it is measured, the
     * mean of a measured executor scaled by the two priors (`others`: the executors placed among); with none measured,
     * its prior alone.
     */
    function estimate(executor, opClass, work, others = []) {
        const m = means.get(key(executor.id, opClass));
        let rate = m?.msPerUnit;
        if (rate === undefined) {
            const known = others.find(o => o.id !== executor.id && means.has(key(o.id, opClass)));
            rate = known ? means.get(key(known.id, opClass)).msPerUnit * (executor.priorMsPerUnit ?? 1) / (known.priorMsPerUnit ?? 1) : executor.priorMsPerUnit ?? 1;
        }
        return rate * work + (executor.latencyMs ?? 0);
    }

    /**
     * Place `groups` on `executors`. A group: { id, opClass, work, memoryBytes?, reads?: [{ group, settled }], class? }
     * (`reads`: the groups whose bodies it reads, and whether each such body rereads as itself; `class`: what hysteresis
     * remembers it by, default its id). An executor: { id, place: 'page' | 'local' | 'cloud', memoryBytes?, usedBytes?,
     * busyMs?, costPerSecond?, priorMsPerUnit?, latencyMs? } (`costPerSecond: null`: a price not stated). Options:
     * { private, spendCap } (spendCap in the same unit as costPerSecond × seconds).
     *
     * → { placements: [{ group, executor, startMs, finishMs, estimateMs, units: [group ids] }], refused: [{ group, why }],
     *     finishMs }
     * A unit is the groups a body that does not settle ties together: they are placed as one, on one executor.
     */
    function place(groups, executors, { private: isPrivate = false, spendCap = Infinity } = {}) {
        const byId = new Map(groups.map(g => [g.id, g]));
        // The units: groups joined by a body that does not reread as itself go together.
        const parent = new Map(groups.map(g => [g.id, g.id]));
        const find = id => { while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); } return id; };
        for (const g of groups)
            for (const r of g.reads ?? [])
                if (!r.settled && byId.has(r.group))
                    parent.set(find(g.id), find(r.group));
        const units = new Map();
        for (const g of groups) {
            const root = find(g.id);
            if (!units.has(root))
                units.set(root, []);
            units.get(root).push(g);
        }
        // Each unit's reads of other units, and its order: a unit runs after the units it reads.
        const unitOf = id => find(id);
        const order = [], seen = new Set(), visiting = new Set();
        const visit = root => {
            if (seen.has(root))
                return;
            if (visiting.has(root))
                throw Error(`the groups read each other in a cycle at ${root}`);
            visiting.add(root);
            for (const g of units.get(root))
                for (const r of g.reads ?? [])
                    if (byId.has(r.group) && unitOf(r.group) !== root)
                        visit(unitOf(r.group));
            visiting.delete(root);
            seen.add(root);
            order.push(root);
        };
        for (const root of units.keys())
            visit(root);

        const free = new Map(executors.map(e => [e.id, e.busyMs ?? 0]));
        const used = new Map(executors.map(e => [e.id, e.usedBytes ?? 0]));
        const done = new Map();
        let spent = 0;
        const placements = [], refused = [];
        for (const root of order) {
            const members = units.get(root);
            const lead = members[0];
            const opClass = lead.opClass;
            const work = members.reduce((s, g) => s + (g.work ?? 1), 0);
            const memory = members.reduce((s, g) => s + (g.memoryBytes ?? 0), 0);
            const ready = Math.max(0, ...members.flatMap(g => (g.reads ?? []).map(r => done.get(unitOf(r.group))?.finishMs ?? 0)));
            const cls = lead.class ?? lead.id;
            let why = REFUSED.none;
            const options = [];
            for (const e of executors) {
                if (isPrivate && e.place === 'cloud') {
                    why = REFUSED.private;
                    continue;
                }
                if (e.memoryBytes !== undefined && used.get(e.id) + memory > e.memoryBytes) {
                    if (why === REFUSED.none)
                        why = REFUSED.memory;
                    continue;
                }
                const estimateMs = estimate(e, opClass, work, executors);
                // A price not stated is no price under a cap: the executor takes nothing.
                const cost = e.costPerSecond === null ? (spendCap === Infinity ? 0 : Infinity) : (e.costPerSecond ?? 0) * estimateMs / 1000;
                if (spent + cost > spendCap) {
                    if (why === REFUSED.none)
                        why = REFUSED.spend;
                    continue;
                }
                const startMs = Math.max(free.get(e.id), ready);
                options.push({ e, estimateMs, cost, startMs, finishMs: startMs + estimateMs });
            }
            if (!options.length) {
                for (const g of members)
                    refused.push({ group: g.id, why });
                done.set(root, { finishMs: Infinity });
                continue;
            }
            let best = options.reduce((a, b) => (b.finishMs < a.finishMs ? b : a));
            // Hysteresis: the executor this class ran on last keeps it unless the best finishes sooner by the margin.
            const stay = options.find(o => o.e.id === last.get(cls));
            if (stay && stay !== best && best.finishMs > stay.finishMs * (1 - hysteresis))
                best = stay;
            last.set(cls, best.e.id);
            free.set(best.e.id, best.finishMs);
            used.set(best.e.id, used.get(best.e.id) + memory);
            spent += best.cost;
            done.set(root, { finishMs: best.finishMs, executor: best.e.id });
            placements.push({ group: lead.id, executor: best.e.id, startMs: best.startMs, finishMs: best.finishMs, estimateMs: best.estimateMs, units: members.map(g => g.id) });
        }
        const finishMs = Math.max(0, ...placements.map(p => p.finishMs));
        return { placements, refused, finishMs };
    }

    /**
     * An executor a probe of `opClass` may go to now, or null: one not measured for it, free, not the cloud for a private
     * document, with memory left, not probed already and not given up on. It is held as asked until `probed`.
     */
    function explore(executors, opClass, { private: isPrivate = false } = {}) {
        for (const e of executors) {
            const k = key(e.id, opClass);
            if (means.has(k) || (e.costPerSecond !== undefined && e.costPerSecond !== 0) || (isPrivate && e.place === 'cloud'))
                continue;
            if (e.memoryBytes !== undefined && (e.usedBytes ?? 0) >= e.memoryBytes)
                continue;
            const p = probes.get(k) ?? { pending: false, failures: 0 };
            if (p.pending || p.failures >= PROBE_FAILURES)
                continue;
            probes.set(k, { ...p, pending: true });
            return e.id;
        }
        return null;
    }
    /**
     * What a probe `explore` gave came to: its time in ms (recorded as one unit of work), `'failed'` (counted: after
     * `PROBE_FAILURES` the executor is not probed again for the class), or `'aborted'` (an edit came: no count).
     */
    function probed(executor, opClass, outcome) {
        const k = key(executor, opClass), p = probes.get(k) ?? { pending: false, failures: 0 };
        if (typeof outcome === 'number') {
            probes.delete(k);
            record(executor, opClass, 1, outcome);
            return;
        }
        probes.set(k, { pending: false, failures: p.failures + (outcome === 'failed' ? 1 : 0) });
    }

    return {
        record,
        estimate,
        place,
        explore,
        probed,
        /** The executor a group class ran on last. */
        last: cls => last.get(cls) ?? null,
        /** The mean of `executor` for `opClass`: { msPerUnit, samples } or null. */
        measured: (executor, opClass) => means.get(key(executor, opClass)) ?? null,
    };
}

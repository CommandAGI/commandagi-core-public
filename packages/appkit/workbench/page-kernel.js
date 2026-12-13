/**
 * The page's own 3D kernel: the place `page` of `kernels.3d.place` (packages/domain/world/kernels.js). A few Web Workers
 * of the page (`pageKernelWorkers`, started as requests need them) run the engine (dist-apps/kernel/3d/worker.js, built
 * by scripts/workbench/page-kernel.mjs) with the same OCCT binary as the 3D service, and answer the kernel contract's `observe` and `check` (`PAGE_KERNEL_OPS`); other ops
 * are 404 there, so they fall to the host or the platform. So the 3D editor draws solids and runs the checks a document
 * declares with no host and no cloud (docs/local-platform.md § kernels; docs/engineering.md § design checks).
 *
 * A transport for `callKernel`: `(path, request) → { status, body }`, or it throws `absent` when this page cannot run
 * the kernel: no Worker or WebAssembly, no WebAssembly SIMD or tail calls, a binary that failed to download or compile.
 * A page that could not load it does not try again until it is reloaded. A trap in the kernel (out of memory) ends the
 * worker; its answer (503 `kernel_unavailable`) falls to the next place, and the next call starts another worker.
 *
 * A page result is never evidence (docs/integrity.md § kernel results): it was computed on the person's own device.
 */
import { l10n } from './i18n.js';
import { revisionOf, spans } from '../../domain/world/spans.js';
import { assembleObserveChunks } from '../../domain/world/observe-chunks.js';
import { createKernelScheduler } from '../../domain/world/kernel-scheduler.js';

/** Small modules that use WebAssembly SIMD and tail calls (the kernel needs both, and its exceptions; its compile checks those). */
const SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const TAIL_CALL = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 6, 1, 4, 0, 18, 0, 11]);

/** Why this runtime cannot run the page's kernel, or null when it may. */
export function pageKernelRefusal(scope = globalThis) {
    if (typeof scope.Worker !== 'function')
        return l10n('workbench.ui.page-kernel-no-worker', 'This page has no Web Workers');
    const wasm = scope.WebAssembly;
    if (!wasm || typeof wasm.validate !== 'function')
        return l10n('workbench.ui.page-kernel-no-wasm', 'This browser has no WebAssembly');
    if (!wasm.validate(SIMD) || !wasm.validate(TAIL_CALL))
        return l10n('workbench.ui.page-kernel-no-wasm-features', 'This browser\'s WebAssembly has no SIMD or tail calls');
    return null;
}

/**
 * The IndexedDB database where the page's kernel keeps the placed files it built (the 3D service's
 * src/source-cache.ts `SOURCE_DATABASE`), per site: a re-open of an assembly builds none of its unchanged files.
 */
export const KEPT_BUILDS_DATABASE = 'commandagi-3d-sources';

/**
 * Forget every build the page's kernel kept (settings → apps → 3d, "clear the kept 3D builds"). The kernel's open
 * connection closes when asked, so this settles once the database is gone; the next open builds its files again.
 */
export function clearKeptBuilds(scope = globalThis) {
    return new Promise((resolve, reject) => {
        if (!scope.indexedDB)
            return resolve(false);
        const r = scope.indexedDB.deleteDatabase(KEPT_BUILDS_DATABASE);
        r.onsuccess = () => resolve(true);
        r.onerror = () => reject(r.error);
    });
}

/** The IndexedDB database of the traces of files' numbers (packages/domain/document/code/trace-store.ts). */
export const NUMBER_TRACES_DATABASE = 'commandagi-number-traces';

/** Forget every kept trace: a sign-out. Open connections close when asked, so this settles once the database is gone. */
export function clearNumberTraces(scope = globalThis) {
    return new Promise(resolve => {
        if (!scope.indexedDB)
            return resolve(false);
        const r = scope.indexedDB.deleteDatabase(NUMBER_TRACES_DATABASE);
        r.onsuccess = () => resolve(true);
        r.onerror = () => resolve(false);
        r.onblocked = () => resolve(false);
    });
}

/**
 * The ops the page's kernel answers (the engine's `ENGINE_OPS`, packages/applets/3d-design/eval/src/engine.ts).
 * `preview` (an operation's live preview before Apply) is the page's alone: no other place answers it.
 */
export const PAGE_KERNEL_OPS = Object.freeze(['observe', 'check', 'preview']);

/**
 * The ops the page's kernel also answers, on the finished build (`built-ops.ts`: STEP and IGES export, measure,
 * interference, a mesh at an export's quality), but only when no door has a place for the 3D kernel: a signed-out page
 * of a hosted site (VibeCAD's studio). Where a door answers, it answers them, as before.
 */
export const PAGE_FALLBACK_OPS = Object.freeze(['export', 'measure', 'interference', 'tessellate']);

const absent = why => Object.assign(Error(why), { absent: true });

/**
 * The most engine workers a page runs at once: one per processor but this one, at most 4 (each holds a kernel's memory,
 * and starts source workers of its own for placed STEP files). A machine with two processors runs one.
 */
export const pageKernelWorkers = (scope = globalThis) => Math.max(1, Math.min(4, (scope.navigator?.hardwareConcurrency ?? 2) - 1));

/** How many documents a worker is remembered to have built (its observe cache answers them again at once). */
const REMEMBERED = 32;

/**
 * How long a worker whose every request was cancelled goes on before it is stopped (ms): an edit of an assembly asks
 * for its unchanged placed documents again a moment after it cancelled them, and such a request joins the build in
 * flight instead of starting it again in another worker.
 */
export const CANCEL_GRACE_MS = 1000;

/**
 * How long a worker other than the first may hold nothing before it is stopped (ms). Each worker's kernel keeps its
 * WebAssembly memory, which never shrinks: bunker's care unit left four workers holding most of the page's 5 to 9 GB
 * after its build. The one that answered the last build stays for the edits of the document on screen; a re-open reads the page's kept builds.
 */
export const IDLE_STOP_MS = 20000;

/**
 * The WebAssembly memory above which even the worker kept for edits is stopped once it idles (bytes). A kernel's memory
 * never shrinks: after building a factory hall the kept worker held it for as long as the tab was open (2026-11-21).
 * Stopped, the next edit builds in a fresh worker (the placed documents' kept builds read from the page's database), and
 * the page draws a delete or a move before it (`ui/model/provisional.ts`).
 */
export const KEPT_MEMORY_BYTES = 1024 * 1024 * 1024;

/** A ready group of fewer features than this is built with others of its wave, in one call on one worker. */
export const SPLIT_MIN_FEATURES = 4;

/**
 * The split's priors (ms; docs/research/3d-performance.md § the page's workers split one document, measured): a feature
 * built and its bodies observed, a step read from BRep by the join (0.40 to 0.58 ms in Chrome, 2026-11-23; 3 in Node
 * before the bodies were observed where they were made), a call's handover (the request to a worker and its
 * answer back, the document read there), a worker started (its kernel loaded), and a kernel's first build (what its
 * first use costs over a later one's), and a feature the worker's cache holds (the branches cached on a warm worker in
 * Chrome: 0.6 ms), and what a build costs whatever its size (`buildFixedMs`: its observe and answer; one worker in
 * Chrome built 18, 40 and 144 features in 112, 187 and 621 ms, a line of 4.2 ms a feature from 20 to 37 ms). Each is
 * replaced by what this page measures (`splitEstimate`); the build's rate is never taken from
 * its prior.
 */
export const SPLIT_PRIOR = Object.freeze({ buildMsPerFeature: 10, readMsPerStep: 0.5, callMs: 15, startMs: 900, warmMs: 250, hitMsPerFeature: 0.6, buildFixedMs: 30 });

/** A split's measured time over its estimate, as kept: one far off says more of a busy page than of the estimate. */
const clampRatio = r => Math.min(4, Math.max(0.25, r));

/** The share of the whole build a split must save to run: below it, the handover is not worth its risk. */
export const SPLIT_MARGIN = 0.15;

/**
 * The scheduler's names of what a page measures for its split (`createKernelScheduler`, an EWMA each): a feature built
 * and observed on a warm worker, the whole document on one worker (`build`, per feature, any worker: they run one binary
 * on one machine), a feature of a split's group built beside the others (`group`: the workers share the machine's cores,
 * so it is its own rate), a build's cost whatever its size (`fixed`, per build, from two mature builds of different
 * sizes: taken as a rate it put 18 features at 6.1 ms each where 144 cost 4.3) and the rate of the same line (`line`, per
 * feature: before the page has two sizes, `build` is the rate), a young worker's warm-up (`young`, per worker, from a young build and a later one of the same
 * worker), a young build's rate where no warm-up is measured yet (`youngBuild`, used only before a mature build), one
 * its cache held
 * (`hit`, per feature, from a build of groups the worker had built: `/v1/groups` marks them `built`), a call's
 * handover (`handover`, per call: a `/v1/groups` asked of a started worker, which builds nothing), a step the join reads
 * (`read`, per step), a split's measured time over its estimate (`ratio`, per split), a split edit's measured cost
 * against one worker's in the same moment (`splitFactor`, the idle probe's), and an edit's measured time over its
 * estimate (`real`, per edit: every real edit measures it, the way it ran, so the estimate follows the load the page
 * runs under edit by edit; the factor between the two ways is the probe's).
 * The warm-up builds of idle workers (`warmUp`) give a kernel's first use over a mature build (`first`, per worker), a
 * young worker's warm-up (`young`), the line of their own two sizes (`warmLine` per feature, `warmFixed` per build),
 * and each kind of feature's own time (`kind`, `<type>:<operation>`, and `warmKinds`, their mean over a warm-up
 * document): a document's rate on a page that has not built one yet (`kindRate`).
 */
export const SPLIT_MEASURES = Object.freeze({ build: ['page', 'build'], hit: ['page', 'hit'], handover: ['call', 'handover'], read: ['join', 'read'], ratio: ['split', 'ratio'], young: ['worker', 'young'], fixed: ['page', 'fixed'], line: ['page', 'line'], youngBuild: ['page', 'young-build'], group: ['page', 'group'], warmLine: ['warm-up', 'line'], warmFixed: ['warm-up', 'fixed'], warmKinds: ['warm-up', 'kinds'], first: ['worker', 'first'], splitFactor: ['split', 'factor'], real: ['edit', 'real'] });

/** The weight of an edit's own measure (`real`): a load that comes and goes shows within two edits. */
export const REAL_WEIGHT = 0.5;

/**
 * How many builds a worker has answered before its builds are its rate. The first is a kernel's first use (`warmMs`).
 * The second still pays a warm-up: code its kernel runs for the first time, 14 to 190 ms in Chrome from run to run on the
 * same 40 features (its rebuild 307 ms against 144 on a worker with four builds behind it, 2026-11-23). A young build is
 * the rate with the page's measured warm-up taken off, and the warm-up is measured once a later build of the same worker
 * gives the rate.
 */
export const YOUNG_BUILDS = 2;

/**
 * A warm worker's WebAssembly memory under which it is kept when it idles, beside the one kept for edits (bytes): a
 * warm kernel that built only the warm-up documents and small builds holds tens of MB. One that built more is stopped at
 * `IDLE_STOP_MS`, as before, and the next idle time warms a fresh one.
 */
export const WARM_KEEP_BYTES = 256 * 1024 * 1024;

/** The battery level at or under which a discharging device runs no warm-up build (a fraction of a full charge). */
export const LOW_BATTERY = 0.2;

/** How long the page has had no request in flight before a warm-up build or a warm worker's start goes (ms). */
export const WARM_QUIET_MS = 500;

/** The least time between two probes of both ways (`probe`) while the page edits (ms). */
export const PROBE_EVERY_MS = 60000;

/**
 * How many workers a page warms and keeps warm: its most workers, or one for every 2 GB the device says it has
 * (`navigator.deviceMemory`, at most 8 in Chrome), at least one.
 */
export const warmWorkers = (scope = globalThis, size = pageKernelWorkers(scope)) => {
    const gb = scope.navigator?.deviceMemory;
    return typeof gb === 'number' && gb > 0 ? Math.max(1, Math.min(size, Math.floor(gb / 2))) : size;
};

/**
 * The warm-up builds of one worker: the branches of each, in order. The first pays the kernel's first use, the second
 * a young worker's warm-up, the third is mature, and the fourth (three times the work) gives with it the line of a
 * mature build (`warmLine`, `warmFixed`). Each is the same 8 features a branch: a sketch extruded, a fillet, a cut
 * cylinder, a chamfer, a box added and one cut (booleans), and a box of its own, every body observed and meshed.
 */
export const WARM_UP_BRANCHES = Object.freeze([1, 1, 1, 3]);

/**
 * A warm-up build's document (the graph the page sends, as 3d-core's graphText writes it), `branches` independent
 * branches of 8 features. `salt` moves the extrude's depth by thousandths of a millimetre, so no step is in any cache:
 * each warm-up build runs every step.
 */
export function warmUpDocument(salt, branches = 1) {
    const plane = (id, label, normal, xAxis, builtin) => ({ id, type: 'plane', label, inputs: { origin: [0, 0, 0], normal, xAxis, builtin } });
    const nodes = { plane_xy: plane('plane_xy', 'Top (XY)', [0, 0, 1], [1, 0, 0], 'XY'), plane_xz: plane('plane_xz', 'Front (XZ)', [0, 1, 0], [1, 0, 0], 'XZ'), plane_yz: plane('plane_yz', 'Right (YZ)', [1, 0, 0], [0, 1, 0], 'YZ') };
    const order = [];
    const put = (id, type, inputs) => { nodes[id] = { id, type, label: id, inputs }; order.push(id); };
    const depth = 20 + (Math.abs(Math.round(salt)) % 997 + 1) / 1000;
    for (let i = 0; i < branches; i++) {
        const x = 60 * i;
        // An L profile on the front plane: its y is the world's -z.
        const at = [[0, 0], [40, 0], [40, -4], [4, -4], [4, -30], [0, -30]];
        const names = 'abcdef';
        const points = Object.fromEntries(at.map(([px, py], j) => [names[j], { id: names[j], x: x + px, y: py }]));
        const segments = Object.fromEntries(at.map((_, j) => { const id = names[j] + names[(j + 1) % 6]; return [id, { id, type: 'line', a: names[j], b: names[(j + 1) % 6] }]; }));
        put(`k${i}`, 'sketch', { plane: { type: 'datum', plane: 'plane_xz' }, sketch: { points, segments, constraints: {}, pointOrder: [...names], segmentOrder: Object.keys(segments), constraintOrder: [] } });
        put(`e${i}`, 'extrude', { profile: { sketch: `k${i}` }, distance: depth, operation: 'new' });
        put(`r${i}`, 'fillet', { radius: 2, consumes: [`e${i}`], edges: [{ kind: 'edge', select: { createdBy: `e${i}`, parallel: [0, 1, 0], inBox: { min: [x + 3, -1, 3], max: [x + 5, depth + 1, 5] } } }] });
        put(`h${i}`, 'cylinder', { center: [x + 20, 10, -1], axis: [0, 0, 1], radius: 3, height: 8, operation: 'cut', consumes: [`e${i}`] });
        put(`c${i}`, 'chamfer', { distance: 0.5, consumes: [`e${i}`], edges: [{ kind: 'edge', select: { parallel: [0, 0, 1], inBox: { min: [x + 39, -1, -1], max: [x + 41, depth + 1, 5] } } }] });
        put(`t${i}`, 'box', { center: [x + 30, 10, 5], size: [6, 6, 2], operation: 'add', consumes: [`e${i}`] });
        put(`s${i}`, 'box', { center: [x + 12, 10, 2], size: [4, 8, 6], operation: 'cut', consumes: [`e${i}`] });
        // A body of its own: a branch of its own too.
        put(`b${i}`, 'box', { center: [x + 20, depth + 15, 5], size: [20, 10, 10], operation: 'new' });
    }
    return JSON.stringify({ id: '3d-warm-up', nodes, meta: { name: 'warm-up', units: 'mm', presentation: { order } } });
}

/** A feature's kind, as the engine's `/v1/groups` names it: its type and operation (`box:new`). */
export const featureKind = f => `${f?.type ?? '?'}${typeof f?.operation === 'string' ? `:${f.operation}` : ''}`;

/** The operations a kind's type is built with: a kind not measured is rated as the same type's measured ones. */
const OPERATIONS = ['new', 'add', 'cut', 'intersect', 'common'];

/**
 * A kind of feature's own time (ms), or undefined: as measured (`kind`: the warm-up's mature builds, and every real
 * build's `featureMs` on a mature worker, `learnKinds`), else the mean of the same type's measured operations
 * (`cylinder:new` as `cylinder:cut`).
 */
function kindTime(kind, scheduler) {
    const own = scheduler.measured('kind', kind)?.msPerUnit;
    if (own !== undefined)
        return own;
    const type = kind.split(':')[0];
    const same = [type, ...OPERATIONS.map(o => `${type}:${o}`)].filter(k => k !== kind).map(k => scheduler.measured('kind', k)?.msPerUnit).filter(ms => ms !== undefined);
    return same.length ? same.reduce((a, b) => a + b, 0) / same.length : undefined;
}

/**
 * The rate of a document's features on a page that has built only its warm-up documents (ms a feature), or undefined:
 * the warm-up's line scaled by how long the document's kinds of feature took against the warm-up's own (`kindTime`;
 * `warmKinds`, their mean over a warm-up document). By the warm-up's line alone, 6 to 32 ms a feature in Chrome, the
 * office's 69 boxes were 2.4 s where one worker built them in 0.55 s. A kind of a type no build measured (the router's
 * holes, before a build of one) is taken at the warm-up's mean, and only for at most half the document's features
 * (`UNRATED_SHARE`): a document mostly of kinds never built is not rated, and is built whole.
 */
export function kindRate(kinds, scheduler) {
    const line = scheduler.measured(...SPLIT_MEASURES.warmLine)?.msPerUnit;
    const own = scheduler.measured(...SPLIT_MEASURES.warmKinds)?.msPerUnit;
    if (line === undefined || !own || !kinds.length)
        return undefined;
    let sum = 0, unrated = 0;
    const seen = new Map();
    for (const k of kinds) {
        if (!seen.has(k))
            seen.set(k, kindTime(k, scheduler));
        const ms = seen.get(k);
        if (ms === undefined)
            unrated++;
        sum += ms ?? own;
    }
    if (unrated > kinds.length * UNRATED_SHARE)
        return undefined;
    return line * (sum / kinds.length) / own;
}

/** The share of a document's features whose kind may be rated at the warm-up's mean (`kindRate`). */
export const UNRATED_SHARE = 0.5;

/** `text` as the kernel contract's file: its sha256 (hex) and its bytes in base64. */
async function contractFile(text, scope = globalThis) {
    const bytes = new TextEncoder().encode(text);
    const id = [...new Uint8Array(await (scope.crypto ?? globalThis.crypto).subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    let bin = '';
    for (const b of bytes)
        bin += String.fromCharCode(b);
    return { id, bytes: btoa(bin) };
}

/** The largest document text (base64) the page compares with the one before an edit (`changedFeatures`). */
export const COMPARED_BYTES = 8 * 1024 * 1024;

/** A document file as an edit's comparison reads it: each node's text by id, its parameters, and the rest. Null where it is not one. */
const partsKept = new Map();
function docParts(file) {
    if (!file || typeof file.bytes !== 'string' || file.bytes.length > COMPARED_BYTES)
        return null;
    const hit = partsKept.get(file.id);
    if (hit !== undefined)
        return hit;
    let parts = null;
    try {
        const doc = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.bytes), c => c.charCodeAt(0))));
        if (doc && typeof doc === 'object' && doc.nodes && typeof doc.nodes === 'object') {
            const { nodes, parameters, id: _id, ...rest } = doc;
            parts = { nodes: new Map(Object.entries(nodes).map(([id, n]) => [id, JSON.stringify(n)])), parameters: parameters ?? {}, rest: JSON.stringify(rest) };
        }
    }
    catch {
        parts = null;
    }
    partsKept.set(file.id, parts);
    while (partsKept.size > 4)
        partsKept.delete(partsKept.keys().next().value);
    return parts;
}

/**
 * The features an edit from document file `was` to `now` changed, as the page reads them with no question: each node
 * whose text differs (added or removed too), and each feature a changed parameter binds (every parameter's that has an
 * expression, where any changed: an expression may read the one that did). Null where the edit changed anything else of
 * the document (its readers are not stated) or a file is not one the page compares: the edit's reach then says it.
 */
export function changedFeatures(was, now) {
    const a = docParts(was), b = docParts(now);
    if (!a || !b || a.rest !== b.rest)
        return null;
    const changed = new Set();
    for (const id of new Set([...a.nodes.keys(), ...b.nodes.keys()]))
        if (a.nodes.get(id) !== b.nodes.get(id))
            changed.add(id);
    const pa = a.parameters, pb = b.parameters;
    if (JSON.stringify(pa) !== JSON.stringify(pb)) {
        const names = new Set([...Object.keys(pa), ...Object.keys(pb)]);
        const expressions = [...names].some(n => pa[n]?.expression || pb[n]?.expression);
        for (const n of names) {
            if (!expressions && JSON.stringify(pa[n]) === JSON.stringify(pb[n]))
                continue;
            for (const p of [pa[n], pb[n]])
                for (const binding of Array.isArray(p?.bindings) ? p.bindings : [])
                    if (typeof binding?.target === 'string')
                        changed.add(binding.target);
        }
    }
    return changed;
}

/**
 * `groups` (a document's ready groups, each feature in build order) as an edit that changed `changed` leaves them: each
 * group's leading features before its first changed one are held (`cached`), and a group that reads a changed group is
 * built again whole. Null where a changed feature is in no group (a plane, a feature the edit added): the reach says it.
 */
export function editDirt(groups, changed) {
    const inGroups = new Set(groups.flatMap(g => g.features));
    if ([...changed].some(id => !inGroups.has(id)))
        return null;
    const cached = new Map(groups.map(g => { const i = g.features.findIndex(f => changed.has(f)); return [g.id, i < 0 ? g.features.length : i]; }));
    for (let grew = true; grew;) {
        grew = false;
        for (const g of groups)
            if (cached.get(g.id) > 0 && g.reads.some(r => cached.get(r) < (groups.find(x => x.id === r)?.features.length ?? 0))) {
                cached.set(g.id, 0);
                grew = true;
            }
    }
    return groups.map(g => ({ ...g, cached: cached.get(g.id) }));
}

/**
 * The waves of a split build: each wave the groups whose reads an earlier wave built, as units (a group, or small
 * groups of one wave together until they reach `SPLIT_MIN_FEATURES`). Pure.
 */
export function splitWaves(groups, min = SPLIT_MIN_FEATURES) {
    const done = new Set(), waves = [];
    while (done.size < groups.length) {
        const ready = groups.filter(g => !done.has(g.id) && g.reads.every(r => done.has(r)));
        if (!ready.length)
            break;
        const units = [];
        let small = [], smallWork = 0;
        for (const g of ready) {
            if (g.features.length >= min) {
                units.push([g.id]);
                continue;
            }
            small.push(g.id);
            smallWork += g.features.length;
            if (smallWork >= min) {
                units.push(small);
                small = [];
                smallWork = 0;
            }
        }
        if (small.length)
            units.push(small);
        waves.push(units);
        for (const g of ready)
            done.add(g.id);
    }
    return waves;
}

/**
 * Whether a split of `waves` on the worker `slots` ({ id, readyMs }: when each could start, 0 for a warm idle worker,
 * a kernel's first build or a worker's start for the others) is estimated to finish sooner than the first slot alone,
 * by what this page measured (`SPLIT_MEASURES`; the priors before, but for the build's rate): each wave's units placed at
 * once, each call with its handover, the join reading every step another worker built, all of it times the measured
 * ratio of the page's earlier splits to their estimates. A page that has not measured a warm build does not split: in a
 * browser the priors chose to split where one warm worker was 2.6 times as fast (2026-11-22). `featuresOf(group id)`.
 * → { split, oneMs, splitMs, why }
 */
export function splitEstimate(waves, featuresOf, slots, scheduler, prior = SPLIT_PRIOR, builtOf = () => false, coldRate = undefined) {
    const units = waves.flat();
    const unitWork = u => u.reduce((n, id) => n + featuresOf(id), 0);
    const work = units.reduce((n, u) => n + unitWork(u), 0);
    const measured = ([executor, opClass]) => scheduler.measured(executor, opClass)?.msPerUnit;
    // A mature build's rate; before one, a young worker's build as it was (its warm-up in it: up to twice the rate).
    // On a page that has built no document, the document's kinds of feature as the warm-up measured them (`kindRate`).
    const real = measured(SPLIT_MEASURES.line) ?? measured(SPLIT_MEASURES.build);
    const rate = real ?? coldRate ?? measured(SPLIT_MEASURES.youngBuild);
    // Where the rate came from: a split is measured against its estimate (`ratio`) only where a document's build set it.
    const rated = real !== undefined ? 'built' : coldRate !== undefined ? 'kinds' : 'young';
    const hit = measured(SPLIT_MEASURES.hit) ?? prior.hitMsPerFeature;
    const handover = measured(SPLIT_MEASURES.handover) ?? prior.callMs;
    const fixed = measured(SPLIT_MEASURES.fixed) ?? measured(SPLIT_MEASURES.warmFixed) ?? prior.buildFixedMs;
    const ms = n => rate * n + handover + fixed;
    // A split's groups run at once, each worker beside the others: their measured rate, else the whole build's.
    const groupRate = measured(SPLIT_MEASURES.group) ?? rate;
    const groupMs = n => groupRate * n + handover + fixed;
    // One worker: the one that read the groups, whose cache holds the groups it built. A split sends groups to workers
    // whose caches do not: each is built there.
    const cached = units.flat().filter(builtOf).reduce((n, id) => n + featuresOf(id), 0);
    const one = slots.length && rate !== undefined ? slots[0].readyMs + ms(work - cached) + hit * cached : Infinity;
    if (rate === undefined)
        return { split: false, oneMs: null, splitMs: null, why: 'unmeasured' };
    if (slots.length < 2 || units.length < 2 || waves[0]?.length < 2)
        return { split: false, oneMs: Math.round(one), splitMs: null, why: 'one' };
    // Each wave: its units, the largest first, each on the slot that finishes it first (a slot starts when it is ready
    // and the wave before has ended).
    let waveStart = 0;
    for (const wave of waves) {
        const free = slots.map(s => Math.max(s.readyMs, waveStart));
        for (const n of wave.map(unitWork).sort((a, b) => b - a)) {
            const ends = slots.map((s, i) => free[i] + groupMs(n));
            const i = ends.indexOf(Math.min(...ends));
            free[i] = ends[i];
        }
        waveStart = Math.max(waveStart, ...free.filter((f, i) => f > Math.max(slots[i].readyMs, waveStart)));
    }
    const carried = work * (slots.length - 1) / slots.length;
    const read = measured(SPLIT_MEASURES.read) ?? prior.readMsPerStep;
    const ratio = measured(SPLIT_MEASURES.ratio) ?? 1;
    // The plan of groups is asked of a worker before either way is chosen: it is no cost of the split's.
    const baseMs = waveStart + read * carried + handover + fixed, splitMs = baseMs * ratio;
    const split = splitMs < one * (1 - SPLIT_MARGIN);
    return { split, oneMs: Math.round(one), splitMs: Math.round(splitMs), baseMs: Math.round(baseMs), ratio, cached, rated, why: split ? 'sooner' : 'later' };
}

/**
 * Whether an edit of a document that worker `slots[0]` built is estimated to finish sooner split, and how
 * (`createPageKernel` `splitEdit`). `groups`: the edited document's ready groups as that worker's `/v1/groups` answers
 * them, each with the leading features its cache holds (`cached`). A group with every feature cached is clean: its steps
 * are only in that worker's cache, so a group that reads one runs there. Each dirty group runs on the slot that ends it
 * first: on slot 0 its features past those cached at the build rate and the cached ones at a hit's, elsewhere every
 * feature at the split's group rate (no cache there), each call with its handover and a build's fixed cost. The join on
 * slot 0 holds every step in its cache but those built elsewhere, which it reads (`read`). Both ways are estimated at
 * the one rate, and the split's times the page's measured factor (`splitFactor`): a probe's split over its estimate
 * against its one-worker build over its own, both measured in the same moment (`probe`), so the load the page runs
 * under weighs on both alike. In Chrome a split's groups measured apart under load (`group`) kept edits whole where a
 * split was twice as fast (2026-11-23). Pure.
 * → { split, oneMs, splitMs, baseMs, ratio, waves: [[{ ids, slot }]], why }
 */
export function editSplitPlan(groups, slots, scheduler, prior = SPLIT_PRIOR, { always = false } = {}) {
    const m = name => scheduler.measured(...SPLIT_MEASURES[name])?.msPerUnit;
    const measuredRate = m('line') ?? m('build') ?? kindRate(groups.flatMap(g => g.kinds ?? []), scheduler) ?? m('youngBuild');
    if (measuredRate === undefined && !always)
        return { split: false, oneMs: null, splitMs: null, why: 'unmeasured' };
    const rate = measuredRate ?? prior.buildMsPerFeature;
    const hit = m('hit') ?? prior.hitMsPerFeature, handover = m('handover') ?? prior.callMs, fixed = m('fixed') ?? m('warmFixed') ?? prior.buildFixedMs;
    // Both ways at the one rate: what a split costs beyond it under the page's present load is the measured factor.
    // The page's edits measured against their estimates (`real`: the load it runs under now, and this rate's error), and
    // what a split costs beyond one worker under the load at the last probe (`splitFactor`).
    const groupRate = rate, read = m('read') ?? prior.readMsPerStep, real = m('real') ?? 1, ratio = m('splitFactor') ?? 1;
    const byId = new Map(groups.map(g => [g.id, g]));
    const n = id => byId.get(id).features.length;
    const cachedOf = id => { const g = byId.get(id); return Math.min(g.features.length, g.cached ?? (g.built ? g.features.length : 0)); };
    // What slot `i` holds of group `id`'s leading features: slot 0 the edit's own (`cached`), another what it built in an
    // earlier split of this document that the edit did not reach (`held`).
    const cachedOn = (id, i) => (i === 0 ? cachedOf(id) : Math.min(n(id), slots[i].held?.(id) ?? 0));
    const dirty = groups.filter(g => cachedOf(g.id) < g.features.length);
    const dirtyIds = new Set(dirty.map(g => g.id));
    const all = groups.reduce((t, g) => t + g.features.length, 0);
    const cachedAll = groups.reduce((t, g) => t + cachedOf(g.id), 0);
    const oneBase = slots[0].readyMs + handover + fixed + rate * (all - cachedAll) + hit * cachedAll, oneMs = oneBase * real;
    const waves = splitWaves(dirty.map(g => ({ ...g, reads: g.reads.filter(r => dirtyIds.has(r)) })));
    const units = waves.flat();
    if (slots.length < 2 || units.length < 2)
        return { split: false, oneMs: Math.round(oneMs), oneBase: Math.round(oneBase), splitMs: null, why: 'one' };
    const sum = (u, f) => u.reduce((t, id) => t + f(id), 0);
    const costOn = (u, i) => handover + fixed + (i === 0 ? rate * sum(u, id => n(id) - cachedOf(id)) + hit * sum(u, cachedOf) : groupRate * sum(u, id => n(id) - cachedOn(id, i)) + hit * sum(u, id => cachedOn(id, i)));
    // A unit that reads a clean group runs where that group's steps are: on slot 0, or on a slot that holds them all.
    const reach = u => u.flatMap(id => byId.get(id).reads.filter(r => !dirtyIds.has(r)));
    const allowed = u => slots.map((_, i) => i).filter(i => reach(u).every(r => cachedOn(r, i) >= n(r)));
    let waveStart = 0, elsewhere = 0;
    const placed = [];
    for (const wave of waves) {
        const free = slots.map(s => Math.max(s.readyMs, waveStart));
        const calls = [];
        const count = slots.map(() => 0);
        for (const u of [...wave].sort((a, b) => costOn(b, 1) - costOn(a, 1))) {
            const options = allowed(u);
            // Always (a measurement's): the slot with the fewest units of the wave, so every slot builds one.
            const ends = options.map(i => (always ? count[i] : free[i] + costOn(u, i)));
            const best = options[ends.indexOf(Math.min(...ends))];
            count[best]++;
            free[best] += costOn(u, best);
            calls.push({ ids: u, slot: best });
            if (best !== 0)
                elsewhere += sum(u, id => n(id) - cachedOn(id, best));
        }
        placed.push(calls);
        waveStart = Math.max(...free);
    }
    const baseMs = waveStart + handover + fixed + hit * (all - elsewhere) + read * elsewhere, splitMs = baseMs * ratio * real;
    // Only a wave whose units run on two workers at once saves time: a chain handed from one worker to another does not.
    const parallel = placed.some(w => new Set(w.map(c => c.slot)).size > 1);
    const split = elsewhere > 0 && parallel && (always || splitMs < oneMs * (1 - SPLIT_MARGIN));
    return { split, oneMs: Math.round(oneMs), oneBase: Math.round(oneBase), splitMs: Math.round(splitMs), baseMs: Math.round(baseMs), ratio, waves: placed, dirty: dirty.length, why: split ? 'sooner' : elsewhere ? 'later' : 'one' };
}

/**
 * The page's kernel as a transport. `workerUrl()`: where worker.js is (null when the page has no app bundle);
 * `scope`: what the page has (Worker, WebAssembly), injectable for tests; `size`: the most workers ({@link pageKernelWorkers}).
 * `split`: a document's first build splits over the workers where it is estimated to pay (`splitEstimate`), and so
 * does an edit whose reach covers independent groups (`editSplitPlan`); `false` never, `'always'` wherever it has two
 * independent groups (a measurement's). `warmUp`: the page's first request (the editor's `prepare` at a 3D document's
 * open) warms its worker with small builds of its own (`WARM_UP_BRANCHES`), measured, while no request runs; once the
 * page's first document is built its other workers start and warm too, and they are kept warm for a split (the page's
 * own kernel; `warm()` starts and warms them all at once).
 * `idle(work)`: runs `work` when the page is idle.
 *
 * A request goes to the worker that is building the same document text now (it joins that build) or built it before
 * (its observe cache answers it), else to an idle
 * worker, the one that answered the last build first (an edit of the document on screen goes where its features were built, and reuses them),
 * else to a new worker, else to the one that holds the fewest requests (the last of those: the first stays for edits). So the placed documents of an assembly build at
 * once, beside the build of the whole (bunker's care unit: eight placed documents and the assembly). `prepare` (the
 * placed STEP and IGES files warmed while the document's code runs) goes to the worker that answered the last build (the first, before any) and holds none of them.
 */
export function createPageKernel({ workerUrl = () => globalThis.__COMMANDAGI_WASM_BASE ? `${globalThis.__COMMANDAGI_WASM_BASE}/kernel/3d/worker.js` : null, scope = globalThis, size = pageKernelWorkers(scope), graceMs = CANCEL_GRACE_MS, idleMs = IDLE_STOP_MS, split = true, scheduler = createKernelScheduler(), splitPrior = SPLIT_PRIOR, warmUp = false, idle = work => (scope.requestIdleCallback ? scope.requestIdleCallback(work, { timeout: 2000 }) : setTimeout(work, 0)) } = {}) {
    /** Each worker: its Worker, the requests it holds (by id), and the documents it built (by their text's content id). */
    // `latest`: the worker that answered the last build. Its feature cache holds the document on screen, so the next edit
    // goes there and it is the one kept when the workers idle. Keeping the first instead stopped the worker that had
    // built the 1970s office after the open's last build landed on another, and deleting its ceiling built all 155
    // features again from nothing: 5.2 s (owner, 2026-11-21).
    let workers = [], failed = null, next = 0, latest = null, named = 0;
    /** The last first build's estimate and what ran (`split` or `whole`) in how long: a measurement's, and the console's. */
    let lastSplit = null;
    /** The page's last mature whole build (features, its time past the handover): with the next, the cost of any build. */
    let lastMature = null;
    /** The features of the last document whose groups a worker answered: an edit with no focus is estimated to reach them. */
    /** The warm-up in progress (`warm`), and how many workers the page keeps warm. */
    let lastRealAt = -Infinity;
    let warming = null, warmingRest = false, warmAsked = false, restStarted = false;
    const warmCount = warmWorkers(scope, size);
    const pending = new Map();
    /** Stop worker `k`: its warm-up builds in flight are answered as unavailable, so nothing waits on them. */
    const terminate = k => {
        k.w.terminate();
        for (const id of k.warmups) {
            pending.get(id)?.resolve({ status: 503, body: { error: 'kernel_unavailable' } });
            pending.delete(id);
        }
        k.warmups.clear();
    };
    const fail = why => {
        failed = why;
        for (const k of workers)
            k.w.terminate();
        workers = [];
        for (const [, p] of pending)
            p.reject(absent(why));
        pending.clear();
    };
    function start() {
        const url = workerUrl();
        if (!url)
            throw absent(l10n('workbench.ui.page-kernel-not-bundled', 'This page has no kernel bundle (pnpm workbench:bundle)'));
        // `meshes`: the sha256 of each placed mesh whose bytes this worker was sent (`sendable`).
        const k = { name: `w${++named}`, startedAt: performance.now(), warm: false, warmed: false, warmingUp: false, real: false, builds: 0, young: null, w: new scope.Worker(url, { type: 'module' }), held: new Set(), built: [], idle: null, meshes: new Set(), memoryBytes: 0, drains: new Map(), warmups: new Set(), groupMap: null, probing: false, times: null, file: null, holds: null };
        k.w.onmessage = ({ data }) => {
            // The ready groups of the document it built last, after that answer (`editGroups`).
            if (data?.groupsOf !== undefined) {
                k.groupMap = { doc: data.groupsOf, groups: Array.isArray(data.groups) ? data.groups : [] };
                learnKinds(k, data);
                // A document that can split is edited: both ways are probed again now and then.
                if (warmUp && k.groupMap.groups.length > 1 && performance.now() - lastProbeAt > PROBE_EVERY_MS)
                    idle(() => void probe());
                return;
            }
            // Its span ring (`pageKernel.spans`).
            if (data?.spansOf !== undefined) {
                k.drains.get(data.spansOf)?.(data.drain);
                k.drains.delete(data.spansOf);
                return;
            }
            const p = pending.get(data?.id);
            if (!p)
                return;
            // A body of a streamed observe, before its answer: drawn now, and kept for the answer (`assembleObserveChunks`).
            if (data.chunk) {
                if (!p.cancelled && p.chunks) {
                    p.chunks.push(data.chunk);
                    try {
                        p.onBody?.(data.chunk);
                    }
                    catch (e) {
                        console.error('[page-kernel] a streamed body', e);
                    }
                }
                return;
            }
            pending.delete(data.id);
            if (!p.warmup)
                lastRealAt = performance.now();
            k.held.delete(data.id);
            k.warmups.delete(data.id);
            // A worker's start, to its first answer of a request that builds nothing; and whether its kernel has built.
            if (k.startedAt !== null && (p.path === '/v1/groups' || p.path === '/v1/health')) {
                scheduler.record('worker', 'start', 1, performance.now() - k.startedAt);
                k.startedAt = null;
            }
            if (data.status === 200 && p.path !== '/v1/groups' && p.path !== '/v1/health' && p.path !== '/v1/prepare') {
                k.warm = true;
                k.builds++;
                // The page's first document built: the other workers start and warm now, at the next idle time. Started
                // beside its first build, their kernels' loads made it 0.5 to 0.9 s slower on this computer.
                if (warmUp && warmAsked && !p.warmup && !restStarted) {
                    restStarted = true;
                    idle(() => void warm());
                }
            }
            if (typeof data.memoryBytes === 'number')
                k.memoryBytes = data.memoryBytes;
            // A document's build on a mature worker: its features' times, rated by kind once the worker says the kinds.
            if (data.status === 200 && p.path === '/v1/observe' && !p.warmup && !p.preview && p.doc && k.builds > YOUNG_BUILDS && data.body?.result?.observation?.featureMs)
                k.times = { doc: p.doc, featureMs: data.body.result.observation.featureMs };
            // A cancelled request was answered already (its caller's AbortError); the worker's observe cache keeps a build
            // that it finished all the same.
            if (p.cancelled) {
                if (p.doc && data.status === 200 && !p.preview && !p.warmup)
                    k.built = [p.doc, ...k.built.filter(d => d !== p.doc)].slice(0, REMEMBERED);
                stopWhenIdle(k);
                return;
            }
            if (data.absent) {
                p.reject(absent(data.absent));
                fail(data.absent);
                return;
            }
            // A warm-up's document is no document of the page's: it is not remembered, and its worker is not the one kept.
            if (p.doc && data.status === 200 && !p.preview && !p.warmup) {
                k.built = [p.doc, ...k.built.filter(d => d !== p.doc)].slice(0, REMEMBERED);
                // The document it holds now, which the next edit's comparison reads (`changedFeatures`).
                if (p.request?.inputs?.doc?.id === p.doc)
                    k.file = p.request.inputs.doc;
                latest = k;
            }
            // The worker no longer has a mesh it was sent (restarted, or it let it go): the request again, with its bytes.
            if (data.status === 409 && data.body?.error === 'need_parts' && Array.isArray(data.body.need) && !p.resent) {
                for (const sha of data.body.need)
                    k.meshes.delete(sha);
                p.resent = true;
                pending.set(data.id, p);
                k.held.add(data.id);
                k.w.postMessage({ id: data.id, path: p.path, request: sendable(k, p.request) });
                return;
            }
            // The kernel trapped (its WebAssembly memory full: a document of a few GB built after others, 2026-11-21) and
            // its worker ends. The request, and every other the worker held, is built once more in a fresh worker; one
            // that traps there too is answered as it is, and falls to the next place.
            if (data.body?.restart && workers.includes(k)) {
                terminate(k);
                workers = workers.filter(o => o !== k);
                if (latest === k)
                    latest = null;
                const again = [[data.id, p], ...[...k.held].map(id => [id, pending.get(id)])].filter(([, q]) => q && !q.cancelled);
                k.held.clear();
                for (const [id, q] of again) {
                    if (q.retried) {
                        pending.delete(id);
                        q.resolve({ status: data.status, body: data.body });
                        continue;
                    }
                    q.retried = true;
                    pending.set(id, q);
                    const fresh = q.k = workers.length < size ? start() : workers.reduce((a, b) => (b.held.size <= a.held.size ? b : a));
                    fresh.held.add(id);
                    clearTimeout(fresh.idle);
                    fresh.w.postMessage({ id, path: q.path, request: sendable(fresh, q.request) });
                }
                return;
            }
            // The round trip as a span (off unless asked; docs/research/3d-performance.md § the whole edit path measured).
            const rev = revisionOf(p.request);
            spans.span(`page-kernel:${p.path.slice(4)}`, p.t0, { executor: 'page', status: data.status, ...(rev ? { rev } : {}), wasmBytes: k.memoryBytes, workers: workers.length });
            // A streamed observe's answer is its end: the whole answer is its bodies and the end, as one build writes it.
            if (p.chunks && data.status === 200 && data.body?.result?.kind === 'end') {
                try {
                    p.resolve({ status: 200, body: { ...data.body, result: assembleObserveChunks([...p.chunks, data.body.result]) } });
                }
                catch (e) {
                    p.resolve({ status: 503, body: { error: 'kernel_unavailable', reason: String(e?.message ?? e) } });
                }
                stopWhenIdle(k);
                return;
            }
            p.resolve({ status: data.status, body: data.body });
            stopWhenIdle(k);
        };
        k.w.onerror = e => { e.preventDefault?.(); fail(l10n('workbench.ui.page-kernel-worker-failed', 'The page\'s 3D kernel failed to start: {message}', { message: String(e.message ?? '') })); };
        workers.push(k);
        // A page that records spans has its workers record them too.
        if (spans.on)
            k.w.postMessage({ spans: 0, on: true });
        return k;
    }
    /** The worker kept when the others idle: the one that answered the last build, else the first. */
    const kept = () => (latest && workers.includes(latest) ? latest : workers[0]);
    /** Whether worker `k` is one the page keeps warm for a split: warmed, small, and among the first `warmCount`. */
    const keptWarm = k => warmUp && k.warmed && k.memoryBytes <= WARM_KEEP_BYTES && workers.indexOf(k) < warmCount;
    /** Stop worker `k` once it has held nothing for `idleMs`, unless it is the one {@link kept} or one kept warm. */
    const stopWhenIdle = k => {
        clearTimeout(k.idle);
        k.idle = null;
        if (k.held.size || !workers.includes(k))
            return;
        k.idle = setTimeout(() => {
            k.idle = null;
            if (k.held.size || k.warmingUp || (kept() === k && k.memoryBytes <= KEPT_MEMORY_BYTES) || keptWarm(k) || !workers.includes(k))
                return;
            terminate(k);
            workers = workers.filter(o => o !== k);
            // One that grew past its warm budget: a fresh one warms in its place, for the next split.
            if (warmUp && warmAsked)
                idle(() => void warm());
        }, idleMs);
        k.idle.unref?.();
    };
    /** Whether worker `k` is building `doc` now, for a caller that still wants it or for one that cancelled it. */
    const building = (k, doc) => [...k.held].some(id => pending.get(id)?.doc === doc);
    /** Whether worker `k` built `doc` or is building it: it holds `doc`'s features in its feature cache. */
    const holds = (k, doc) => building(k, doc) || k.built.includes(doc);
    // A preview goes to the worker that holds the document it previews over (`params.of`), busy or not: its feature
    // cache holds the state before the edited feature. Another worker would build the whole document from nothing.
    const pick = (path, doc, of) => path === '/v1/prepare'
        ? kept() ?? start()
        : (of && workers.find(k => holds(k, of)))
            ?? (doc && (workers.find(k => building(k, doc)) ?? workers.find(k => k.built.includes(doc))))
            ?? [kept(), ...workers].find(k => k && k.held.size === 0)
            ?? (workers.length < size ? start() : workers.reduce((a, b) => (b.held.size <= a.held.size ? b : a)));
    /**
     * A worker whose every request was cancelled is stopped, so the build it runs does not hold a processor for an answer
     * nobody reads: the kernel's rebuild is synchronous, and only ending its worker ends it. What the worker kept (its
     * feature cache) goes with it; the kept builds in the page's database stay.
     */
    const stopIfAbandoned = k => {
        // A cancelled preview does not stop its worker: the next preview, a frame later, builds from the same cache.
        if (!workers.includes(k) || k.held.size === 0 || ![...k.held].every(id => pending.get(id)?.cancelled && !pending.get(id)?.preview))
            return;
        terminate(k);
        workers = workers.filter(o => o !== k);
        for (const id of k.held)
            pending.delete(id);
        k.held.clear();
    };
    /**
     * `request` as worker `k` is sent it: each placed mesh whose bytes `k` was sent before is named by its sha256 alone
     * (`{ format: "mesh", sha256, physics? }`; the engine keeps what it was sent, eval/src/linked-request.ts), and the
     * others are marked sent. An assembly that sends its meshes sent all their base64 with every observe, copied into
     * the worker each time. The caller's request is not changed.
     */
    function sendable(k, request) {
        const parts = request?.params?.parts;
        if (!parts || typeof parts !== 'object')
            return request;
        let out = null;
        for (const [key, part] of Object.entries(parts)) {
            if (part?.format !== 'mesh' || typeof part.sha256 !== 'string' || !part.mesh)
                continue;
            if (!k.meshes.has(part.sha256)) {
                k.meshes.add(part.sha256);
                continue;
            }
            const { mesh: _sent, ...named } = part;
            (out ??= { ...parts })[key] = named;
        }
        return out ? { ...request, params: { ...request.params, parts: out } } : request;
    }
    /**
     * The page's kernel as a transport: `(path, request, { signal }) → { status, body }`. A request whose `signal`
     * aborts is rejected with its reason at once, and its worker is told: one it has not started is not built, and a
     * worker that holds nothing else is stopped after `graceMs`.
     */
    /**
     * Each worker's span ring, taken: `[{ source: 'page-kernel#<n>', origin, on, dropped, records }]`
     * (`spans.js` drain). `on` turns their recorders on or off after the take. A worker busy past `waitMs` (a build runs
     * on its thread) is left out, and read the next time.
     */
    let drained = 0;
    const spanRings = ({ on, waitMs = 5000 } = {}) => Promise.all(workers.map((k, i) => new Promise(resolve => {
        const n = ++drained;
        const late = setTimeout(() => { k.drains.delete(n); resolve(null); }, waitMs);
        late.unref?.();
        k.drains.set(n, d => { clearTimeout(late); resolve(d ? { ...d, source: `page-kernel#${i + 1}` } : null); });
        k.w.postMessage({ spans: n, ...(typeof on === 'boolean' ? { on } : {}) });
    }))).then(ds => ds.filter(Boolean));
    /** `request` on worker `k` → its answer. `onBody`: an observe streamed body by body (`params.stream`). */
    function send(k, path, request, { signal, onBody, doc = request?.inputs?.doc?.id ?? null, warmup = false } = {}) {
        const preview = path === '/v1/preview';
        const stream = !!onBody && path === '/v1/observe';
        const asked = stream ? { ...request, params: { ...request?.params, stream: true } } : request;
        const id = ++next;
        return new Promise((resolve, reject) => {
            const p = { resolve, reject, doc, cancelled: false, preview, warmup, path, request: asked, resent: false, t0: spans.on ? spans.now() : 0, ...(stream ? { chunks: [], onBody } : {}) };
            pending.set(id, p);
            // A prepare is answered at once and builds nothing the caller waits for: it holds no worker. Held, the observe
            // that follows it found the worker busy and went to a new one with an empty cache (the 1970s office's first
            // delete: 3.9 s, every feature built again). A warm-up holds none either: a request sent to its worker waits
            // for one small build at most.
            if (path !== '/v1/prepare' && !warmup)
                k.held.add(id);
            if (!warmup)
                lastRealAt = performance.now();
            if (warmup)
                k.warmups.add(id);
            // A worker given a document's request is warming with real work: its own warm-up stops (`warmWorker`).
            if (!warmup && path !== '/v1/prepare' && path !== '/v1/health')
                k.real = true;
            clearTimeout(k.idle);
            k.idle = null;
            k.w.postMessage({ id, path, request: sendable(k, asked) });
            signal?.addEventListener('abort', () => {
                if (pending.get(id) !== p)
                    return;
                p.cancelled = true;
                reject(signal.reason);
                // The worker that holds it now (a trapped kernel's request moved to a fresh one).
                const holder = p.k ?? k;
                holder.w.postMessage({ cancel: id });
                setTimeout(() => stopIfAbandoned(holder), graceMs);
            }, { once: true });
        });
    }
    /**
     * A SPLIT BUILD of one document on several workers (docs/local-platform.md § the scheduler, split builds), when the
     * page holds no build yet (its first build, or every worker stopped) and the split is estimated to finish sooner.
     * The document's ready groups run on the workers at once, wave by wave, each wave placed by the kernel scheduler on
     * the workers measured to finish first, within each worker's memory budget (`KEPT_MEMORY_BYTES`). Groups of fewer
     * than `SPLIT_MIN_FEATURES` features go together, in one call. Each worker hands the steps it built to the others
     * as binary BRep (the frontier, `ui/model/frontier.ts`), and observes and meshes the bodies of its groups that no
     * other group reads (each is final there). The observe of the whole document runs on the worker that built the most
     * features: it reads the other workers' steps from their bytes and takes their bodies' observations by version
     * (`params.observed`), so its answer is one worker's, to the byte. A group that reads a group whose steps did not
     * settle runs on that group's worker. Null when the document does not split; the caller builds it whole.
     */
    async function splitObserve(request, opts) {
        const inputs = request.inputs;
        const ask = async (k, path, params) => {
            const out = await send(k, path, { inputs, params }, { signal: opts.signal, doc: null });
            return out.status === 200 ? out.body : null;
        };
        // The worker that answered the last build first: its cache holds what the page built last (a join holds every step).
        const idle = () => [latest, ...workers].find(k => k && workers.includes(k) && k.held.size === 0 && k.warm) ?? workers.find(k => k.held.size === 0) ?? (workers.length < size ? start() : null);
        const first = idle();
        // The plan's round trip on a started worker is the handover's measure: it reads the document and builds nothing.
        const started = first && first.startedAt === null, asked = performance.now();
        const plan = first && await ask(first, '/v1/groups', {});
        // Past the time the worker spent marking what it built before (`markMs`), which no other call pays.
        if (plan && started)
            scheduler.record(...SPLIT_MEASURES.handover, 1, Math.max(0, performance.now() - asked - (plan.markMs ?? 0)));
        const handover = scheduler.measured(...SPLIT_MEASURES.handover)?.msPerUnit ?? splitPrior.callMs;
        /**
         * A build of `features` on warm worker `k`, timed from its call (`ms`; `builds`: the worker's builds before it): the
         * page's build rate, past the handover and, on a young worker, past its warm-up. A young build is kept, and once
         * the same worker's later build gives the rate, the young one's excess over it is the measured warm-up. `kind`:
         * `build` (one worker, the whole document) or `group` (a split's group, built beside the others: its own rate).
         */
        const measureBuild = (k, builds, features, ms, kind = 'build') => {
            // A handover measured on a busy worker (37 ms once, 2 to 6 ms most runs) takes at most a quarter of a build.
            const gross = Math.max(0, ms - Math.min(handover, ms / 4)), fixed = scheduler.measured(...SPLIT_MEASURES.fixed)?.msPerUnit ?? scheduler.measured(...SPLIT_MEASURES.warmFixed)?.msPerUnit ?? splitPrior.buildFixedMs;
            const net = Math.max(gross / 4, gross - fixed);
            const young = builds < YOUNG_BUILDS, warmUp = scheduler.measured(...SPLIT_MEASURES.young)?.msPerUnit;
            if (kind === 'group')
                return scheduler.record(...SPLIT_MEASURES.group, features, young && warmUp !== undefined ? Math.max(net - warmUp, net / 2) : net);
            if (young) {
                // Its warm-up taken off where this page measured one (never more than half: it was 14 to 190 ms in Chrome
                // from run to run, 2026-11-23); else the build as it was, kept apart, until a mature build gives the rate.
                k.young = { features, ms: net };
                return warmUp !== undefined
                    ? scheduler.record(...SPLIT_MEASURES.build, features, Math.max(net - warmUp, net / 2))
                    : scheduler.record(...SPLIT_MEASURES.youngBuild, features, net);
            }
            // Two mature builds of different sizes: the line through them is the rate and the cost of a build whatever its size.
            if (lastMature && Math.abs(features - lastMature.features) >= Math.max(8, 0.3 * Math.max(features, lastMature.features))) {
                const slope = (gross - lastMature.gross) / (features - lastMature.features), at0 = gross - slope * features;
                if (slope > 0 && at0 >= 0) {
                    scheduler.record(...SPLIT_MEASURES.fixed, 1, Math.min(at0, gross / 2));
                    scheduler.record(...SPLIT_MEASURES.line, 1, slope);
                }
            }
            lastMature = { features, gross };
            scheduler.record(...SPLIT_MEASURES.build, features, net);
            if (k.young) {
                scheduler.record(...SPLIT_MEASURES.young, 1, Math.max(0, k.young.ms - (net / features) * k.young.features));
                k.young = null;
            }
        };
        const groups = Array.isArray(plan?.groups) ? plan.groups : [];
        const byId = new Map(groups.map(g => [g.id, g]));
        let waves = splitWaves(groups);
        // The workers it may use: the one that read the groups, the other idle ones within their memory budget, and new
        // ones up to the size, each with when it could start: a warm one at once, a kernel never used after its first
        // build's cost, a new worker after its start.
        const startMs = scheduler.measured('worker', 'start')?.msPerUnit ?? splitPrior.startMs;
        const others = workers.filter(k => k !== first && k.held.size === 0 && k.memoryBytes <= KEPT_MEMORY_BYTES);
        const pool = [first, ...others];
        const firstUse = scheduler.measured(...SPLIT_MEASURES.first)?.msPerUnit ?? splitPrior.warmMs;
        const readyOf = k => (k.warm ? 0 : firstUse);
        const slots = [...pool.map(k => ({ id: k.name, readyMs: readyOf(k), k })), ...Array.from({ length: Math.max(0, size - workers.length) }, (_, i) => ({ id: `new${i}`, readyMs: startMs + firstUse, k: null }))];
        let estimate = splitEstimate(waves, id => byId.get(id).features.length, slots, scheduler, splitPrior, id => !!byId.get(id).built, kindRate(groups.flatMap(g => g.kinds ?? []), scheduler));
        const decided = performance.now();
        const readers = new Set(groups.flatMap(g => g.reads));
        /** Each built group: its worker, the steps it built as binary BRep (once a call), whether they settled, its features. */
        const done = new Map();
        const frontierOf = new Map();
        const observed = [];
        // A DOCUMENT OPENED BEFORE THE PAGE MEASURED A BUILD (its warm-up not done, or none): its largest independent
        // group is built first, alone, on the worker that read the groups, and timed; the rest is planned at that rate,
        // split where it is estimated sooner, else built whole there (its cache holds that group). Without it such a
        // document was always built whole.
        let seeded = null;
        const roots = groups.filter(g => !g.reads.length && !g.built).sort((a, b) => b.features.length - a.features.length);
        const total = groups.reduce((n, g) => n + g.features.length, 0);
        if (!estimate.split && estimate.why === 'unmeasured' && split !== 'always' && roots.length >= 2 && roots[0].features.length >= SPLIT_MIN_FEATURES && total >= 2 * roots[0].features.length) {
            const g0 = roots[0], began = performance.now(), builds = first.builds;
            const out = await ask(first, '/v1/group', { groups: [g0.id], frontier: [], observe: readers.has(g0.id) ? [] : [g0.id] });
            if (!out)
                return null;
            first.warm = true;
            // A kernel's first build pays for its first use (measured by a warm-up, else the prior): not the rate.
            const took = performance.now() - began;
            measureBuild(first, builds, g0.features.length, builds === 0 ? Math.max(took / 2, took - firstUse) : took);
            frontierOf.set(first, out.frontier ?? []);
            observed.push(...(out.bodies ?? []));
            done.set(g0.id, { k: first, settled: out.settled !== false, work: g0.features.length });
            seeded = g0.id;
            const rest = groups.filter(g => g.id !== g0.id).map(g => ({ ...g, reads: g.reads.filter(r => r !== g0.id) }));
            waves = splitWaves(rest);
            slots[0].readyMs = 0;
            estimate = { ...splitEstimate(waves, id => byId.get(id).features.length, slots, scheduler, splitPrior, id => !!byId.get(id).built), seeded };
        }
        const executors = () => slots.map(s => ({ id: s.id, place: 'page', memoryBytes: KEPT_MEMORY_BYTES, usedBytes: s.k?.memoryBytes ?? 0, busyMs: s.k?.warm || split === 'always' ? 0 : s.readyMs, priorMsPerUnit: splitPrior.buildMsPerFeature }));
        if (!estimate.split && split !== 'always' || (split === 'always' && groups.filter(g => !g.reads.length).length < 2)) {
            // Built whole, on the worker that read its groups, and timed: what the next estimate of one worker reads.
            if (!groups.length)
                return null;
            const began = performance.now(), warm = first.warm && !seeded, builds = first.builds;
            const out = await send(first, '/v1/observe', request, opts);
            // Its time is the build rate where no group was in the worker's cache, a hit's where every one was.
            const fresh = groups.filter(g => !g.built).reduce((n, g) => n + g.features.length, 0), held = groups.filter(g => g.built).reduce((n, g) => n + g.features.length, 0);
            if (out.status === 200 && warm && !held)
                measureBuild(first, builds, fresh, performance.now() - began);
            if (out.status === 200 && warm && !fresh)
                scheduler.record(...SPLIT_MEASURES.hit, held, Math.max(0, performance.now() - began - handover));
            lastSplit = { ...estimate, ran: 'whole', ms: Math.round(performance.now() - decided) };
            return out;
        }
        const workerOf = id => { const s = slots.find(x => x.id === id); return (s.k ??= start()); };
        const carriedFor = k => [...frontierOf].filter(([w]) => w !== k).flatMap(([, entries]) => entries);
        for (const wave of waves) {
            // A group that reads a group whose steps did not all settle runs on that group's worker: its cache holds them.
            const pinned = u => u.flatMap(id => byId.get(id).reads).map(r => done.get(r)).find(d => d && !d.settled)?.k;
            const free = wave.filter(u => !pinned(u));
            const { placements, refused } = free.length ? scheduler.place(free.map(u => ({ id: u[0], opClass: 'group', work: u.reduce((n, id) => n + byId.get(id).features.length, 0) })), executors()) : { placements: [], refused: [] };
            if (refused.length)
                return null;
            const unitOf = new Map(free.map(u => [u[0], u]));
            const calls = new Map();
            for (const p of placements)
                calls.set(p.executor, [...(calls.get(p.executor) ?? []), ...p.units.flatMap(id => unitOf.get(id))]);
            for (const u of wave)
                if (pinned(u)) {
                    const at = slots.find(x => x.k === pinned(u)).id;
                    calls.set(at, [...(calls.get(at) ?? []), ...u]);
                }
            const ran = await Promise.all([...calls].map(async ([executor, ids]) => {
                const k = workerOf(executor), began = performance.now(), warm = k.warm, builds = k.builds;
                const out = await ask(k, '/v1/group', { groups: ids, frontier: carriedFor(k), observe: ids.filter(id => !readers.has(id)) });
                if (!out)
                    return false;
                const features = ids.reduce((n, id) => n + byId.get(id).features.length, 0);
                // A kernel's first build is not its rate: it pays for the kernel's first use.
                if (warm) {
                    scheduler.record(executor, 'group', features, performance.now() - began);
                    measureBuild(k, builds, features, performance.now() - began, 'group');
                }
                frontierOf.set(k, [...(frontierOf.get(k) ?? []), ...(out.frontier ?? [])]);
                observed.push(...(out.bodies ?? []));
                for (const id of ids)
                    done.set(id, { k, settled: out.settled !== false, work: byId.get(id).features.length });
                return true;
            }));
            if (ran.includes(false))
                return null;
        }
        // The join: the worker that built the most features, with every other worker's steps and every body observed.
        const built = new Map();
        for (const d of done.values())
            built.set(d.k, (built.get(d.k) ?? 0) + d.work);
        const join = [...built].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
        const carried = carriedFor(join);
        const began = performance.now();
        const out = await send(join, '/v1/observe', { ...request, params: { ...request.params, frontier: carried, observed } }, opts);
        // Each other worker holds the groups it built: a later edit of them is a hit there (`splitEdit`).
        if (out.status === 200)
            for (const [id, d] of done)
                if (d.k !== join)
                    d.k.holds = { doc: request.inputs.doc.id, features: new Set([...(d.k.holds?.doc === request.inputs.doc.id ? d.k.holds.features : []), ...byId.get(id).features]) };
        if (out.status === 200 && carried.length)
            scheduler.record(...SPLIT_MEASURES.read, carried.length, Math.max(0, performance.now() - began - handover));
        // What the split took against what it was estimated to take: the next estimate is scaled by it, so a split that
        // lost is not chosen again on the same estimate.
        const took = performance.now() - decided;
        // A split estimated by the warm-up's kinds teaches nothing of the page's rate: its ratio is not kept (one of 0.07
        // made every later split look 14 times cheaper, 2026-11-23).
        if (out.status === 200 && estimate.baseMs > 0 && split !== 'always' && estimate.rated === 'built')
            scheduler.record(...SPLIT_MEASURES.ratio, 1, clampRatio(took / estimate.baseMs));
        lastSplit = { ...estimate, ran: 'split', ms: Math.round(took) };
        return out;
    }
    /**
     * Each feature's time in the last build of worker `k` (`featureMs`, a mature worker's), recorded by its kind once the
     * worker posts the document's kinds (`groupMap`): a kind the warm-up does not build (the router's holes) is rated
     * from the first document that has it, placed files and code too.
     */
    function learnKinds(k, data) {
        const times = k.times;
        k.times = null;
        if (!times || times.doc !== data.groupsOf || !data.kinds || typeof data.kinds !== 'object')
            return;
        for (const [id, ms] of Object.entries(times.featureMs)) {
            const kind = data.kinds[id];
            if (typeof kind === 'string' && typeof ms === 'number' && ms >= 0)
                scheduler.record('kind', kind, 1, ms);
        }
    }
    /** The other workers an edit may split onto now: started, warm, idle, and within their memory budget. */
    const helpers = first => workers.filter(k => k !== first && k.held.size === 0 && k.warm && !k.warmingUp && !k.probing && k.memoryBytes <= KEPT_MEMORY_BYTES);
    /**
     * The edit's groups as the page knows them, with no request: the ready groups of the document worker `first` built
     * last, as it pushed them after that answer (`groupMap`, the engine's `groupMap`), each marked clean (`cached` all)
     * where the edit's reach (`params.focus`) holds none of its features, dirty where it does or where no reach was sent.
     * Null where the page does not know them: no map, a map of another document, or a reach that names a feature the map
     * does not have (the edit made one).
     */
    function editGroups(request, first) {
        const map = first.groupMap;
        if (!map || map.doc !== first.built[0] || map.groups.length < 2)
            return null;
        // The edit's own change, read from the document before it and this one: each group held up to its first changed
        // feature. An edit with no reach (a parameter's, or one the editor sends unfocused) is planned as what it changed.
        const changed = first.file?.id === map.doc ? changedFeatures(first.file, request?.inputs?.doc) : null;
        const dirt = changed && editDirt(map.groups, changed);
        if (dirt)
            return dirt;
        const focus = request?.params?.focus;
        if (!Array.isArray(focus))
            return map.groups.map(g => ({ ...g, cached: 0 }));
        const features = new Set(map.groups.flatMap(g => g.features));
        const reached = new Set(focus);
        // A body's id names its feature and a number (`<feature>:<n>`); any other name the map lacks is a feature the edit made.
        if (focus.some(f => !features.has(f) && !/[:#]/.test(f)))
            return null;
        return map.groups.map(g => ({ ...g, cached: g.features.some(f => reached.has(f)) ? 0 : g.features.length }));
    }
    /**
     * A SPLIT EDIT (`editSplitPlan`): an edit of the document on screen whose reach covers independent groups. The page
     * plans it from the groups the worker that built the document pushed (`editGroups`), so no edit waits on a question:
     * each dirty group runs where the plan ends it first, on that worker (its cache holds every step the edit does not
     * reach) or from nothing on another warm idle worker, which holds that group's steps after. The steps settled
     * elsewhere are handed to the join as binary BRep (the frontier), the bodies observed where they were made by their
     * version, and the join is the observe of the whole edit on the worker that built the document, its answer one
     * worker's to the byte. Null when the plan does not split (the caller sends the edit to that worker at once).
     */
    async function splitEdit(request, opts) {
        const first = latest;
        const groups = editGroups(request, first);
        if (!groups)
            return null;
        // What the other workers hold of this document, as this edit leaves it: what the edit changes is no longer theirs.
        const was = first.groupMap.doc, now = request.inputs.doc.id;
        const stale = new Set(groups.flatMap(g => g.features.slice(g.cached ?? 0)));
        for (const k of workers)
            if (k !== first)
                k.holds = k.holds?.doc === was || k.holds?.doc === now ? { doc: now, features: new Set([...k.holds.features].filter(f => !stale.has(f))) } : null;
        const pool = [first, ...helpers(first)];
        if (pool.length < 2)
            return null;
        const byId = new Map(groups.map(g => [g.id, g]));
        // How many of a group's leading features worker `k` holds: a group it built in an earlier split is a hit there.
        const heldBy = k => id => {
            const features = byId.get(id)?.features ?? [];
            let i = 0;
            while (k.holds?.doc === now && i < features.length && k.holds.features.has(features[i]))
                i++;
            return i;
        };
        const slots = pool.map(k => ({ id: k.name, readyMs: 0, k, held: heldBy(k) }));
        const decided = performance.now();
        const est = editSplitPlan(groups, slots, scheduler, splitPrior, { always: split === 'always' });
        if (!est.split) {
            lastSplit = { ...est, waves: undefined, kind: 'edit', ran: 'whole' };
            return { whole: est };
        }
        const builtBy = new Map();
        const out = await runPlan(first, slots, est, groups, request, opts, false, builtBy);
        if (!out)
            return null;
        const took = performance.now() - decided;
        for (const [k, ids] of builtBy)
            if (k !== first)
                k.holds = { doc: now, features: new Set([...(k.holds?.doc === now ? k.holds.features : []), ...ids.flatMap(id => byId.get(id).features)]) };
        // The split's time over its estimate at the probe's factor: how the load the page runs under now weighs.
        if (out.status === 200 && est.baseMs > 0 && split !== 'always')
            measuredEdit(took / (est.baseMs * est.ratio));
        lastSplit = { ...est, waves: est.waves.map(w => w.map(c => ({ ids: c.ids, slot: c.slot }))), kind: 'edit', ran: 'split', ms: Math.round(took) };
        return { out };
    }
    /**
     * The plan `est` of `groups` run: each wave's groups on their slots' workers (`/v1/group`), then the join, the observe
     * of `request` on `first` with the other workers' steps and observed bodies. `warmup`: a probe's, which holds no
     * worker and makes no worker the one kept. `builtBy`: filled with the groups each worker built. → the join's answer,
     * or null when a group's call failed.
     */
    async function runPlan(first, slots, est, groups, request, opts, warmup = false, builtBy = new Map()) {
        const inputs = request.inputs;
        const ask = async (k, path, params) => {
            const out = await send(k, path, { inputs, params }, { signal: opts.signal, doc: null, warmup });
            return out.status === 200 ? out.body : null;
        };
        const byId = new Map(groups.map(g => [g.id, g]));
        const readers = new Set(groups.flatMap(g => g.reads));
        const done = new Map();
        const frontierOf = new Map();
        const observed = [];
        const carriedFor = k => [...frontierOf].filter(([w]) => w !== k).flatMap(([, entries]) => entries);
        for (const wave of est.waves) {
            const calls = new Map();
            for (const { ids, slot } of wave) {
                // A group that reads a group whose steps did not settle runs on that group's worker.
                const unsettled = ids.flatMap(id => byId.get(id).reads).map(r => done.get(r)).find(d => d && !d.settled)?.k;
                const k = unsettled ?? slots[slot].k;
                calls.set(k, [...(calls.get(k) ?? []), ...ids]);
                builtBy.set(k, [...(builtBy.get(k) ?? []), ...ids]);
            }
            const ran = await Promise.all([...calls].map(async ([k, ids]) => {
                const out = await ask(k, '/v1/group', { groups: ids, frontier: carriedFor(k), observe: ids.filter(id => !readers.has(id)), ...(warmup ? { probe: true } : {}) });
                if (!out)
                    return false;
                frontierOf.set(k, [...(frontierOf.get(k) ?? []), ...(out.frontier ?? [])]);
                observed.push(...(out.bodies ?? []));
                for (const id of ids)
                    done.set(id, { k, settled: out.settled !== false });
                return true;
            }));
            if (ran.includes(false))
                return null;
        }
        return send(first, '/v1/observe', { ...request, params: { ...request.params, frontier: carriedFor(first), observed, ...(warmup ? { probe: true } : {}) } }, { ...opts, warmup });
    }
    /** When the page last probed both ways (`probe`), the probe in flight, and what it measured. */
    let lastProbeAt = -Infinity, probing = null, lastProbe = null;
    /**
     * A real edit's time over its estimate (`real`): the next edit's estimate of both ways follows it, so the estimate
     * follows a load that comes and goes between the probes (at most once a minute). Probing more often was tried: a probe
     * every 5 s that a moved load asked for met the next edit on its workers and made 3 of 15 edits over 1 s, against
     * 0.2 to 0.6 s (2026-11-24).
     */
    function measuredEdit(ratio) {
        scheduler.record(...SPLIT_MEASURES.real, 1, clampRatio(ratio), REAL_WEIGHT);
    }
    /**
     * PROBE BOTH WAYS, at idle: the warm-up's document of as many branches as warm idle workers, built whole on one
     * worker, then another copy of it (another salt, so nothing is cached) split over them, back to back, so both are
     * measured under the same load. Each against its estimate at the page's rate (`editSplitPlan`), the split's over
     * the whole's is the page's `splitFactor`. A real request during it voids it. Every `PROBE_EVERY_MS` at most while
     * the page edits a document that can split, and once after the warm-up. → what it measured, or null.
     */
    function probe() {
        if (!warmUp || failed)
            return Promise.resolve(null);
        return probing ??= (async () => {
            const pool = [];
            try {
                await quiet();
                if (!(await mayWarm()))
                    return null;
                const first = [latest, ...workers].find(k => k && workers.includes(k) && k.warm && k.held.size === 0 && !k.warmingUp);
                if (!first)
                    return null;
                pool.push(first, ...helpers(first));
                if (pool.length < 2)
                    return null;
                for (const k of pool)
                    k.probing = true;
                const began = performance.now();
                lastProbeAt = began;
                const branches = pool.length;
                const parted = await contractFile(warmUpDocument(++warmSalt, branches), scope);
                const listed = await send(first, '/v1/groups', { inputs: { doc: parted }, params: {} }, { warmup: true, doc: null });
                const groups = listed.status === 200 && Array.isArray(listed.body?.groups) ? listed.body.groups.map(g => ({ ...g, cached: 0 })) : [];
                if (groups.length < 2)
                    return null;
                const whole = await contractFile(warmUpDocument(++warmSalt, branches), scope);
                const t0 = performance.now();
                const one = await send(first, '/v1/observe', { inputs: { doc: whole }, params: { digest: whole.id, warm: true, probe: true } }, { warmup: true });
                const oneMs = performance.now() - t0;
                if (one.status !== 200 || lastRealAt > began)
                    return null;
                const slots = pool.map(k => ({ id: k.name, readyMs: 0, k }));
                const est = editSplitPlan(groups, slots, scheduler, splitPrior, { always: true });
                const t1 = performance.now();
                const out = await runPlan(first, slots, est, groups, { inputs: { doc: parted }, params: { digest: parted.id, warm: true } }, {}, true);
                const splitMs = performance.now() - t1;
                if (out?.status !== 200 || lastRealAt > began || !(est.baseMs > 0) || !(est.oneBase > 0))
                    return null;
                const factor = (splitMs / est.baseMs) / (oneMs / est.oneBase);
                scheduler.record(...SPLIT_MEASURES.splitFactor, 1, clampRatio(factor));
                lastProbe = { branches, oneMs: Math.round(oneMs), splitMs: Math.round(splitMs), oneModel: est.oneBase, splitModel: est.baseMs, factor: Math.round(factor * 100) / 100 };
                return lastProbe;
            }
            catch {
                return null;
            }
            finally {
                for (const k of pool)
                    k.probing = false;
                probing = null;
            }
        })();
    }
    /** A real request in flight: a warm-up waits for the page to be idle again. */
    const busy = () => [...pending.values()].some(p => !p.warmup);
    /** The battery, once asked (null where the page cannot read it). */
    let battery;
    /** Whether the page may run warm-up builds now: shown, not saving data, and not on a low battery that discharges. */
    async function mayWarm() {
        if (scope.document?.visibilityState === 'hidden' || scope.navigator?.connection?.saveData === true)
            return false;
        battery ??= typeof scope.navigator?.getBattery === 'function' ? scope.navigator.getBattery().catch(() => null) : Promise.resolve(null);
        const b = await battery;
        return !(b && b.charging === false && typeof b.level === 'number' && b.level <= LOW_BATTERY);
    }
    /**
     * Resolves when the page is idle and no real request has been in flight for `WARM_QUIET_MS`: a warm-up build sent
     * the moment an edit's answer landed ran beside the next edit (the router's first edits after its open took up to
     * 700 ms more, 2026-11-23).
     */
    const quiet = () => new Promise(resolve => {
        const check = () => {
            const wait = busy() ? WARM_QUIET_MS : lastRealAt + WARM_QUIET_MS - performance.now();
            if (wait > 0)
                setTimeout(() => idle(check), wait);
            else
                resolve();
        };
        idle(check);
    });
    /**
     * Warm worker `k`: its start answered (`/v1/health`), then each warm-up build of `WARM_UP_BRANCHES` once the page is
     * quiet, each timed from its call. A kernel's first use and a young worker's warm-up are measured against its third
     * build, and the line of the third and the fourth is the page's warm-up rate and fixed cost. → whether it warmed.
     */
    async function warmWorker(k) {
        k.warmingUp = true;
        try {
            await send(k, '/v1/health', null, { warmup: true });
            const ms = [];
            for (const [i, branches] of WARM_UP_BRANCHES.entries()) {
                await quiet();
                // A worker that took a document's request warms with it: a warm-up build there would hold the next edit.
                if (k.real)
                    return (k.warmed = true);
                if (!workers.includes(k) || !(await mayWarm()))
                    return false;
                const text = warmUpDocument(++warmSalt, branches);
                const file = await contractFile(text, scope);
                const began = performance.now();
                const out = await send(k, '/v1/observe', { inputs: { doc: file }, params: { digest: file.id, warm: true } }, { warmup: true });
                const observation = out.body?.result?.observation;
                if (out.status !== 200 || observation?.errors && Object.keys(observation.errors).length)
                    return false;
                const nodes = Object.values(JSON.parse(text).nodes).filter(n => n.type !== 'plane');
                ms.push({ features: nodes.length, ms: performance.now() - began, i });
                // Each kind of feature's own time in a mature build, and their mean over the document.
                if (i >= YOUNG_BUILDS && observation?.featureMs) {
                    const times = nodes.map(n => [featureKind({ type: n.type, ...n.inputs }), observation.featureMs[n.id]]).filter(([, t]) => typeof t === 'number');
                    for (const [kind, t] of times)
                        scheduler.record('kind', kind, 1, t);
                    if (times.length)
                        scheduler.record(...SPLIT_MEASURES.warmKinds, times.length, times.reduce((n, [, t]) => n + t, 0));
                }
            }
            const handover = scheduler.measured(...SPLIT_MEASURES.handover)?.msPerUnit ?? 0;
            const [first, young, mature, large] = ms;
            scheduler.record(...SPLIT_MEASURES.first, 1, Math.max(0, first.ms - mature.ms));
            scheduler.record(...SPLIT_MEASURES.young, 1, Math.max(0, young.ms - mature.ms));
            const slope = (large.ms - mature.ms) / (large.features - mature.features);
            if (slope > 0) {
                scheduler.record(...SPLIT_MEASURES.warmLine, 1, slope);
                scheduler.record(...SPLIT_MEASURES.warmFixed, 1, Math.max(0, mature.ms - slope * mature.features - handover));
            }
            k.warmed = true;
            return true;
        }
        catch {
            return false;
        }
        finally {
            k.warmingUp = false;
            stopWhenIdle(k);
        }
    }
    let warmSalt = Math.floor(Math.random() * 997);
    /**
     * Start the page's workers, up to `warmWorkers`, and warm each that is not warm yet (`warmWorker`), while the page
     * waits: never with a real request in flight, on a hidden page, or on a low battery that discharges. → how many
     * workers are warm. A page made without `warmUp` warms nothing. `rest: false` (the page's first request) warms the
     * workers it has and starts none: the others start once the page's first document is built.
     */
    function warm({ rest = true } = {}) {
        if (!warmUp || failed || pageKernelRefusal(scope))
            return Promise.resolve(0);
        // A warm-up in progress answers a call it covers; one that starts the rest follows one that does not.
        if (warming && (!rest || warmingRest))
            return warming;
        const run = async () => {
            if (!(await mayWarm())) {
                // A hidden page warms when it is shown.
                if (scope.document?.visibilityState === 'hidden')
                    scope.document.addEventListener?.('visibilitychange', () => void warm({ rest }), { once: true });
                return workers.filter(k => k.warmed).length;
            }
            try {
                if (!workers.length)
                    start();
                // The others' kernels load only while the page is quiet: loaded beside a build, they slow it.
                if (rest && workers.length < warmCount)
                    await quiet();
                while (rest && workers.length < warmCount)
                    start();
            }
            catch {
                return 0;
            }
            await Promise.all(workers.filter(k => !k.warmed && !k.warmingUp && k.builds === 0).map(warmWorker));
            // The warm workers' first probe of both ways, while the page still waits.
            if (rest && lastProbeAt === -Infinity && workers.filter(k => k.warmed).length >= 2)
                await probe();
            return workers.filter(k => k.warmed).length;
        };
        warmingRest = rest;
        const p = warming = (warming ?? Promise.resolve()).then(run).finally(() => {
            if (warming === p) {
                warming = null;
                warmingRest = false;
            }
        });
        return p;
    }
    /**
     * The page's kernel as a transport: `(path, request, { signal, onBody }) → { status, body }`. A request whose
     * `signal` aborts is rejected with its reason at once, and its worker is told: one it has not started is not built,
     * and a worker that holds nothing else is stopped after `graceMs`. `onBody`: an observe's bodies, each as soon as
     * the rebuild made it final (`ObserveStreamChunk`, packages/domain/world/observe-chunks.js); the answer is the whole one.
     */
    return Object.assign(async function pageKernel(path, request, { signal, onBody } = {}) {
        if (failed)
            throw absent(failed);
        const refusal = pageKernelRefusal(scope);
        if (refusal)
            throw absent(refusal);
        signal?.throwIfAborted();
        const doc = request?.inputs?.doc?.id ?? null;
        const preview = path === '/v1/preview';
        // A document's first build in a page that holds none: its independent groups on several workers at once.
        // A document's first build (the editor's open, or a page that holds no build), that no worker builds or built:
        // its independent groups on several workers at once, where that is estimated to finish sooner.
        // The page's first request (the editor's prepare at a 3D document's open) starts its workers and warms them.
        if (warmUp && !warmAsked) {
            warmAsked = true;
            idle(() => void warm({ rest: false }));
        }
        if (split && size > 1 && path === '/v1/observe' && doc && request?.params?.parts === undefined && (request?.params?.open === true || !workers.some(k => k.built.length)) && !workers.some(k => holds(k, doc))) {
            const out = await splitObserve(request, { signal, onBody });
            if (out)
                return out;
        }
        // An edit of the document a worker built, whose reach covers independent groups: split where the plan says it pays.
        else if (split && size > 1 && path === '/v1/observe' && doc && request?.params?.parts === undefined && latest && workers.includes(latest) && latest.held.size === 0 && latest.built.length && !workers.some(k => holds(k, doc))) {
            const planned = await splitEdit(request, { signal, onBody });
            if (planned?.out)
                return planned.out;
            // Kept whole on the worker that built the document: its time over its estimate is how the load weighs on one worker.
            if (planned?.whole?.oneBase > 0 && split !== 'always' && latest.held.size === 0) {
                const began = performance.now();
                const out = await send(latest, path, request, { signal, onBody });
                if (out.status === 200)
                    measuredEdit((performance.now() - began) / planned.whole.oneBase);
                return out;
            }
        }
        return send(pick(path, doc, preview ? request?.params?.of ?? null : null), path, request, { signal, onBody });
    }, { spans: spanRings, stop, split: () => lastSplit, scheduler, warm, probe, probed: () => lastProbe });
    /**
     * Stop every worker that holds no request now, the one kept for edits too: what `IDLE_STOP_MS` and
     * `KEPT_MEMORY_BYTES` do to a page that idles. The next request starts a fresh worker, which continues each document
     * from its frontier in the page's database (`engine-worker.ts`). → how many were stopped. A measurement's
     * (tests/workbench/browser_cad_realtime_measure.mjs) and the console's.
     */
    function stop() {
        const idle = workers.filter(k => k.held.size === 0);
        for (const k of idle) {
            clearTimeout(k.idle);
            terminate(k);
        }
        workers = workers.filter(k => !idle.includes(k));
        if (latest && !workers.includes(latest))
            latest = null;
        return idle.length;
    }
}

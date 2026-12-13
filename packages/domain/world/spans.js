/**
 * SPANS OF THE EDIT PATH: one recorder for the 3D editor's store, the page's kernel and the 3D service
 * (docs/research/3d-performance.md § the whole edit path measured). A span is a named interval with the tags that tell
 * one edit from another: the source revision, the feature, the action, the executor (`page`, `host`, `service`) and
 * the cache state (`{ hit, miss }`, features the feature cache answered and features that ran). A memory sample is a
 * span of no length with `rssBytes` and `wasmBytes`.
 *
 * Off by default. Off, `begin` returns one shared object and `span` returns at once: the cost is one property read.
 * On (`enable()`, or `COMMANDAGI_SPANS=1` in a Node process, or `globalThis.__COMMANDAGI_SPANS = true` before the
 * first read), the records go into a ring of `capacity` entries; the oldest is overwritten. Nothing here reads a
 * file, the network or the DOM: a reader takes the records (`records`, `take`, `jsonl`) and writes them where it wants
 * (an eval script's `--out`, the service's `GET /v1/spans`).
 *
 * Each realm has one recorder (`spans`): a page, each of its workers and a Node process. A span recorded in a worker
 * stays in that worker's ring. A reader takes each ring as a `drain` (its records and the realm's clock origin) and
 * `timeline` puts the drains of every realm in one time, edit by edit (the page's workers by page-kernel.js `spans`, the
 * host's and the 3D service's by `GET /backend/kernels/3d/spans` and `GET /v1/spans`).
 */

/** @typedef {'page' | 'host' | 'service'} Executor */
/**
 * @typedef {{ span: string, at: number, ms: number, rev?: string, feature?: string, action?: string,
 *   executor?: Executor | string, cache?: { hit: number, miss: number }, rssBytes?: number, wasmBytes?: number,
 *   [tag: string]: unknown }} SpanRecord
 */

const DEFAULT_CAPACITY = 4096;
const clock = () => globalThis.performance?.now() ?? Date.now();
const NOOP = Object.freeze({ end: () => null });

/** A recorder of its own (a test's); the realm's is `spans`. */
export function createSpans({ capacity = DEFAULT_CAPACITY, on = false, now = clock } = {}) {
    /** @type {(SpanRecord | undefined)[]} */
    let ring = new Array(capacity);
    let next = 0, count = 0, dropped = 0;
    const push = (/** @type {SpanRecord} */ r) => {
        if (count === ring.length) dropped++;
        else count++;
        ring[next] = r;
        next = (next + 1) % ring.length;
        return r;
    };
    const ordered = () => {
        const out = [];
        for (let i = 0; i < count; i++) out.push(/** @type {SpanRecord} */ (ring[(next - count + i + ring.length) % ring.length]));
        return out;
    };
    const recorder = {
        on,
        now,
        /** What a memory sample reads when its caller has none (a Node script sets one: process-tree RSS, WASM heap). */
        probe: /** @type {null | (() => Record<string, unknown>)} */ (null),
        /** Turn recording on; `size` sets a new ring (its records are cleared). */
        enable(size = ring.length) {
            if (size !== ring.length) {
                ring = new Array(Math.max(1, size | 0));
                next = count = 0;
            }
            recorder.on = true;
            return recorder;
        },
        disable() {
            recorder.on = false;
            return recorder;
        },
        /** Record a span from `start` (this recorder's clock) to now, or to `end`. Null when off. */
        span(name, start, tags, end) {
            if (!recorder.on) return null;
            const stop = end ?? now();
            return push({ ...tags, span: name, at: Math.round(start * 10) / 10, ms: Math.round((stop - start) * 10) / 10 });
        },
        /** A span that ends later: `begin(name, tags).end(more)`. When off, a shared object whose `end` does nothing. */
        begin(name, tags) {
            if (!recorder.on) return NOOP;
            const start = now();
            return { end: (more) => recorder.span(name, start, more ? { ...tags, ...more } : tags) };
        },
        /** A memory sample: a span of no length. */
        memory(name, sample, tags) {
            if (!recorder.on) return null;
            const at = now();
            return push({ ...tags, ...sample, span: name, at: Math.round(at * 10) / 10, ms: 0 });
        },
        /** The records, oldest first. */
        records: () => ordered(),
        /** The records, oldest first, and the ring emptied. */
        take() {
            const out = ordered();
            next = count = 0;
            ring = new Array(ring.length);
            return out;
        },
        clear() {
            recorder.take();
            dropped = 0;
        },
        /** Records overwritten since the last `clear`: a reader that sees a number here read too late. */
        get dropped() {
            return dropped;
        },
        get capacity() {
            return ring.length;
        },
        /** The records as JSON lines (a stream file's form). */
        jsonl: () => ordered().map(r => JSON.stringify(r)).join('\n') + (count ? '\n' : ''),
    };
    return recorder;
}

const KEY = Symbol.for('commandagi.spans');
const asked = () => globalThis.__COMMANDAGI_SPANS === true || globalThis.process?.env?.COMMANDAGI_SPANS === '1';

/** This realm's recorder. */
export const spans = globalThis[KEY] ??= createSpans({ on: asked() });

/**
 * One realm's records, taken from its ring: `source` names the realm (`page`, `page-kernel#1`, `host`, `service`),
 * `origin` is its clock's origin (`performance.timeOrigin`, ms since the epoch), so records of realms with other clocks
 * meet in one time. `on` turns the recorder on or off after the take (undefined: as it is).
 */
export function drain(source, recorder = spans, on = undefined) {
    const out = { source, origin: globalThis.performance?.timeOrigin ?? 0, on: recorder.on, dropped: recorder.dropped, records: recorder.take() };
    if (on === true)
        recorder.enable();
    else if (on === false)
        recorder.disable();
    return out;
}

/** The revision tag of a kernel request: the first 16 hex of its document's content id (the store's text digest). */
export const revisionOf = request => {
    const id = request?.inputs?.doc?.id;
    return typeof id === 'string' ? id.slice(0, 16) : undefined;
};

/**
 * The drains of every realm as one timeline per edit. Each record gets `source` and `t` (ms since the epoch, from its
 * realm's origin). A record with a revision (`rev`) joins that revision's edit. One without a revision but with a code
 * file's text revision (`text`, the code lanes' and the code session's) joins the edit a record with both tags names.
 * Any other joins the edit whose time it falls in when exactly one does, else `unplaced`. An edit's `start` and `end` are its first record's start and its
 * last record's end; each record's `from` is ms after its edit's start. Edits are in the order they started.
 * → { edits: [{ rev, start, end, ms, records }], unplaced, dropped: { [source]: n } }
 */
export function timeline(drains) {
    const all = [];
    const dropped = {};
    for (const d of drains ?? []) {
        if (!d || !Array.isArray(d.records))
            continue;
        if (d.dropped)
            dropped[d.source] = d.dropped;
        for (const r of d.records)
            all.push({ ...r, source: d.source, t: Math.round(((d.origin ?? 0) + r.at) * 10) / 10 });
    }
    all.sort((a, b) => a.t - b.t);
    const revOfText = new Map();
    for (const r of all)
        if (typeof r.rev === 'string' && typeof r.text === 'string')
            revOfText.set(r.text, r.rev);
    for (const r of all)
        if (typeof r.rev !== 'string' && typeof r.text === 'string' && revOfText.has(r.text))
            r.rev = revOfText.get(r.text);
    const edits = new Map();
    for (const r of all) {
        if (typeof r.rev !== 'string')
            continue;
        const e = edits.get(r.rev) ?? { rev: r.rev, start: r.t, end: r.t, records: [] };
        e.start = Math.min(e.start, r.t);
        e.end = Math.max(e.end, r.t + (r.ms ?? 0));
        e.records.push(r);
        edits.set(r.rev, e);
    }
    const unplaced = [];
    for (const r of all) {
        if (typeof r.rev === 'string')
            continue;
        const within = [...edits.values()].filter(e => r.t >= e.start && r.t + (r.ms ?? 0) <= e.end);
        if (within.length === 1)
            within[0].records.push(r);
        else
            unplaced.push(r);
    }
    const out = [...edits.values()].sort((a, b) => a.start - b.start).map(e => ({
        rev: e.rev,
        start: e.start,
        end: e.end,
        ms: Math.round((e.end - e.start) * 10) / 10,
        records: e.records.sort((a, b) => a.t - b.t).map(r => ({ ...r, from: Math.round((r.t - e.start) * 10) / 10 })),
    }));
    return { edits: out, unplaced, dropped };
}

/** p50 and p95 (nearest rank) and the count of `values`; the eval scripts' summary. */
export function percentiles(values) {
    const xs = [...values].filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
    if (!xs.length) return { n: 0, p50: null, p95: null, max: null };
    const at = q => xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(q * xs.length) - 1))];
    return { n: xs.length, p50: at(0.5), p95: at(0.95), max: xs[xs.length - 1] };
}

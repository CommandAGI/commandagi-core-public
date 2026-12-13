/**
 * What every operator shares (docs/records.md § 6): reading a field and its uncertainty from a record, the output
 * record with the quality rules of § 3.3 applied (status, coverage, clock, terms, correlation), event-time windows with
 * lateness, and pairing two series by time. Pure: no clock, no network, state only in what a step returns.
 *
 * An input to a step is `{ port, record, ref }`: `ref` is `{ thread, seq }` of the record in its thread's log. An
 * output record is `{ key, class, at, about, title, data, quality, terms, inputs }`; the runtime adds `provenance`
 * from `inputs` and moves `inputs` there.
 */
import { schemaOf } from '../schemas.js';
import { TERMS } from '../terms.js';
import {
    clockOf, combine, coverageOf, defaultU, fromSd, seedOf, sharesAncestor, statusOf, toSd,
} from '../quality.js';

/** A short, stable hash of input keys, for an output key: the same inputs always give the same key. */
export const hashKeys = keys => seedOf(keys).toString(36).padStart(7, '0');

const UNIT_MS = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
/** `500ms`, `30s`, `1m`, `6h`, `1d` in ms, or null. */
export function durationMs(text) {
    const m = typeof text === 'string' ? /^(\d{1,9})(ms|s|m|h|d)$/.exec(text) : null;
    if (!m) return null;
    return m[2] === 'ms' ? Number(m[1]) : Number(m[1]) * UNIT_MS[m[2]];
}

export const atMs = at => Date.parse(at);
export const isoOf = ms => new Date(ms).toISOString();

/** The value at a dotted path (`positions.managedMoney.long`) of a record's data. */
function at(data, path) {
    let v = data;
    for (const seg of path.split('.')) {
        if (v === null || typeof v !== 'object') return undefined;
        v = v[seg];
    }
    return v;
}

/** A field expression: one dotted path, or paths joined by `+` and `-` (`positions.x.long - positions.x.short`). */
function terms(expr) {
    const out = [];
    for (const m of String(expr).matchAll(/([+-]?)\s*([A-Za-z_][\w.]*)/g)) out.push({ sign: m[1] === '-' ? -1 : 1, path: m[2] });
    return out;
}

/** The number a field expression reads from a record, or null when a part is missing or not a number. */
export function valueOf(record, expr) {
    let sum = 0;
    for (const { sign, path } of terms(expr)) {
        const v = at(record?.data, path);
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        sum += sign * v;
    }
    return sum;
}

/**
 * The uncertainty form of one path of a record: its `quality.u` (by the path, else by the top field), else its
 * schema's default for the top field (`exact`, `tick`, `published`, `none-given`).
 */
export function uFormOf(record, path, { tick } = {}) {
    const u = record?.quality?.u;
    if (u && Object.hasOwn(u, path)) return u[path];
    const top = path.split('.')[0];
    if (u && Object.hasOwn(u, top)) return u[top];
    const kind = schemaOf(record?.class)?.fields?.[top]?.u;
    return defaultU(kind ?? 'none-given', at(record?.data, path), { tick });
}

/** The standard uncertainty of a field expression of a record (its parts independent), or null when unknown. */
export function sdOf(record, expr, opts = {}) {
    const parts = terms(expr);
    return combine(parts.map(p => p.sign), parts.map(p => toSd(uFormOf(record, p.path, opts), at(record?.data, p.path))));
}

/** An input as an operator keeps it: what the output's quality and lineage need, and nothing of its data. */
export function entryOf({ port, record, ref }) {
    return {
        port,
        thread: ref?.thread ?? '',
        seq: ref?.seq ?? 0,
        key: record.key,
        at: record.at,
        about: record.about ?? null,
        status: record.quality?.status ?? null,
        assertion: record.quality?.assertion ?? null,
        coverage: record.quality?.coverage ?? null,
        clock: record.quality?.clock ?? null,
        flags: record.quality?.flags ?? [],
        terms: record.terms ?? [],
        parents: (record.provenance?.inputs ?? []).map(i => ({ thread: i.thread ?? '', key: i.key })),
    };
}

/** Whether two or more kept inputs share an ancestor in what their records show (docs/records.md § 3.3). */
export const correlated = entries => sharesAncestor(entries.map(e => ({ thread: e.thread, record: { key: e.key, provenance: { inputs: e.parents } } })));

/** The holder of an entry's data: the first of its terms the catalog knows (two adapters of one holder are one source). */
export const holderOf = entry => entry.terms.map(t => TERMS[t]?.holder).find(Boolean) ?? null;

/** At most this many inputs are named in one output's lineage; the rest are counted (`inputsOmitted`). */
export const MAX_INPUTS = 256;

/**
 * An output record. `u` is per field (sds or forms; an sd of null is unknown). `entries` are the inputs it was made
 * from. Status, coverage, clock and terms follow the rules of docs/records.md § 3.3; `status`, `flags`, `coverage`
 * (`how: "product"`) and `assertion` add to them.
 */
export function output({ key, cls, at: when, about, title, data, u = {}, entries, status, flags = [], coverageHow, coverage, assertion }) {
    const quality = {};
    const uOut = {};
    for (const [field, v] of Object.entries(u)) uOut[field] = typeof v === 'number' || v === null ? fromSd(v) : v;
    if (Object.keys(uOut).length) quality.u = uOut;
    const s = statusOf([...entries.map(e => e.status), status]);
    if (s) quality.status = s;
    if (assertion) quality.assertion = assertion;
    const cov = coverage !== undefined ? coverage : coverageOf(entries.map(e => e.coverage), { how: coverageHow });
    if (cov) quality.coverage = cov;
    const clock = clockOf(entries.map(e => e.clock));
    if (clock) quality.clock = clock;
    // A gap, a halt or a stale input stays visible in what is made from it.
    const carried = entries.flatMap(e => e.flags).filter(f => ['gap', 'halted', 'stale', 'crossed', 'outlier'].includes(f));
    const all = [...new Set([...carried, ...flags])].sort();
    if (all.length) quality.flags = all;
    const named = entries.slice(0, MAX_INPUTS).map(e => ({ thread: e.thread, seq: e.seq, key: e.key }));
    return {
        key,
        class: cls,
        at: when,
        ...(about ? { about } : {}),
        title,
        data,
        ...(Object.keys(quality).length ? { quality } : {}),
        terms: [...new Set(entries.flatMap(e => e.terms))].sort(),
        inputs: named,
        ...(entries.length > MAX_INPUTS ? { inputsOmitted: entries.length - MAX_INPUTS } : {}),
    };
}

/** A number shown to a person: at most 6 significant digits. */
export const show = x => (Number.isFinite(x) ? String(Number(x.toPrecision(6))) : String(x));

// ── event-time windows ────────────────────────────────────────────────────────────────────────────

/**
 * Windows by the records' `at` (docs/records.md § 6). A window `[start, start + w)` closes when the watermark (the
 * newest `at` seen, less `lateness`) passes its end; then `close(window)` makes its record. A record for a window that
 * already closed reopens it: the window is made again with `revision` one more, and its record is `revised` and `late`;
 * the earlier record stays. Closed windows are kept `keep` deep for that; a record older than them is dropped.
 *
 * State: `{ watermark, open: [{ group, start, items }], closed: [{ group, start, items, revision }], dropped }`, kept
 * in order (group, start), so a replay walks it the same way.
 */
export function windowStep(state, { group, atMsValue, item, windowMs, latenessMs, keep = 4 }) {
    const s = state ?? { watermark: null, open: [], closed: [], dropped: 0 };
    const start = Math.floor(atMsValue / windowMs) * windowMs;
    const outs = [];
    const closedHit = s.closed.find(w => w.group === group && w.start === start);
    if (closedHit) {
        closedHit.items.push(item);
        closedHit.revision += 1;
        outs.push({ window: closedHit, late: true });
    } else if (s.watermark !== null && start + windowMs <= s.watermark) {
        // Older than every window kept: a closed window that is no longer held is not made again.
        const kept = s.closed.filter(w => w.group === group);
        const oldest = kept.length ? Math.min(...kept.map(w => w.start)) : Infinity;
        if (kept.length >= keep && start < oldest) s.dropped += 1;
        else {
            const w = { group, start, items: [item], revision: 1 };
            s.closed.push(w);
            outs.push({ window: w, late: true });
        }
    } else {
        let w = s.open.find(x => x.group === group && x.start === start);
        if (!w) {
            w = { group, start, items: [] };
            s.open.push(w);
        }
        w.items.push(item);
    }
    const mark = atMsValue - latenessMs;
    if (s.watermark === null || mark > s.watermark) s.watermark = mark;
    const closing = s.open.filter(w => w.start + windowMs <= s.watermark);
    s.open = s.open.filter(w => w.start + windowMs > s.watermark);
    for (const w of closing.sort((a, b) => a.start - b.start || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0))) {
        const done = { ...w, revision: 0 };
        s.closed.push(done);
        outs.push({ window: done, late: false });
    }
    // Keep the newest `keep` closed windows of each group.
    const byGroup = new Map();
    for (const w of s.closed) byGroup.set(w.group, [...(byGroup.get(w.group) ?? []), w]);
    s.closed = [...byGroup.values()].flatMap(ws => ws.sort((a, b) => a.start - b.start).slice(-keep));
    s.closed.sort((a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : a.start - b.start));
    return { state: s, windows: outs };
}

// ── pairing two series by time ────────────────────────────────────────────────────────────────────

/** How many times of each port a pairing keeps. */
const PAIR_KEEP = 64;

/**
 * Pair a record on port `a` or `b` with the other port's record of the same time (`at`, to the ms). A pair made
 * again with a changed input (a revision: a new key) is made again, `revised`. State: `{ a: [[ms, item]], b: […],
 * made: [[ms, keyOfPair]] }`.
 */
export function pairStep(state, { port, atMsValue, item }) {
    const s = state ?? { a: [], b: [], made: [] };
    const mine = s[port], other = s[port === 'a' ? 'b' : 'a'];
    const i = mine.findIndex(([t]) => t === atMsValue);
    if (i >= 0) mine[i] = [atMsValue, item];
    else mine.push([atMsValue, item]);
    mine.sort((x, y) => x[0] - y[0]);
    if (mine.length > PAIR_KEEP) mine.splice(0, mine.length - PAIR_KEEP);
    const hit = other.find(([t]) => t === atMsValue);
    if (!hit) return { state: s, pair: null };
    const pair = port === 'a' ? { a: item, b: hit[1] } : { a: hit[1], b: item };
    const was = s.made.find(([t]) => t === atMsValue);
    const revised = !!was;
    if (was) was[1] = `${pair.a.entry.key}|${pair.b.entry.key}`;
    else s.made.push([atMsValue, `${pair.a.entry.key}|${pair.b.entry.key}`]);
    s.made.sort((x, y) => x[0] - y[0]);
    if (s.made.length > PAIR_KEEP) s.made.splice(0, s.made.length - PAIR_KEEP);
    return { state: s, pair, revised };
}

/** A series point as a pairing or a history keeps it: its value, its sd and its entry. */
export const pointOf = (input, field, opts) => {
    const value = valueOf(input.record, field);
    return value === null ? null : { value, sd: sdOf(input.record, field, opts), entry: entryOf(input) };
};

/**
 * One series' history per subject, newest last, at most `keep` points; a point of a time already held replaces it (a
 * revision). Answers the point before the new one, and whether the new one replaced another.
 */
export function historyStep(history, { atMsValue, point, keep }) {
    const h = history ?? [];
    const i = h.findIndex(([t]) => t === atMsValue);
    const replaced = i >= 0 ? h[i][1] : null;
    if (i >= 0) h[i] = [atMsValue, point];
    else h.push([atMsValue, point]);
    h.sort((x, y) => x[0] - y[0]);
    if (h.length > keep) h.splice(0, h.length - keep);
    const j = h.findIndex(([t]) => t === atMsValue);
    return { history: h, before: j > 0 ? h[j - 1][1] : null, replaced };
}

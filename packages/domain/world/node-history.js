/* A node's state over time: the one shape every substrate of a graph gives (docs/formats.md § graphs, "a node's
   history"). Pure: no DOM, no network, no fs.

   A resolved graph's node (and edge) may carry `history`, a list of observations sorted by `at`:

     { at, values, reality?, source?, ref?, set? }

     at       when the values held: an ISO-8601 date or date-time (a period's end for a reported figure)
     values   { <name>: number | string | boolean | null }, flat; a name is the substrate's own (`Revenue`,
              `sec.fact.NetIncomeLoss`, `joint.0.position`, `el.box`)
     reality  physical | simulation, when the substrate knows it (a run stream does). Simulated and physical
              observations never mix in one series: `seriesOf` and `stateAt` take one reality.
     source   provenance, as the substrate states it ({ source, via, read_by, observed_at } on a record row; a
              monitor record's `provenance`; a run stream's path)
     ref      the line it came from: { stream: "<stream>@<replica>", seq } or a file path
     set      a set-valued observation, beside its values: { layout: "splat32", count, bytes } (a scene's splats at
              that frame, count × 32 bytes in the .splat layout; historyOfSplatFrames). A set network reads it
              (surrogates.js, kind `set`); `values` keeps what a chart can draw of it (its count)

   `data` stays the node's state now; `history` is how it got there. A prediction problem over connected nodes reads
   the graph's edges and each node's history in this one shape, whatever file the node came from. */

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const REALITIES = ['physical', 'simulation'];

/** A value a history keeps: a number, a short string, a boolean or null. Anything else is left out. */
function scalar(v) {
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
    if (typeof v === 'string') return v.length <= 200 ? v : undefined;
    return undefined;
}
/** A time as ISO text: epoch milliseconds, a Date, or text that parses. Undefined otherwise. */
export function isoAt(t) {
    if (typeof t === 'number' && Number.isFinite(t)) return new Date(t).toISOString();
    if (t instanceof Date && !Number.isNaN(+t)) return t.toISOString();
    if (typeof t === 'string' && t && !Number.isNaN(Date.parse(t))) return t;
    return undefined;
}
const ms = (at) => Date.parse(at);

/** One observation, checked: `{ at, values, reality?, source?, ref? }`, or null when it holds no time or no value. */
export function observation({ at, values, reality, source, ref, set }) {
    const when = isoAt(at);
    if (!when || !isObj(values)) return null;
    const kept = {};
    for (const [k, v] of Object.entries(values)) { const s = scalar(v); if (s !== undefined) kept[k] = s; }
    if (!Object.keys(kept).length) return null;
    const isSet = isObj(set) && set.layout === SPLAT_LAYOUT && Number.isInteger(set.count) && set.bytes instanceof Uint8Array && set.bytes.byteLength === set.count * 32;
    return { at: when, values: kept, ...(REALITIES.includes(reality) ? { reality } : {}), ...(source !== undefined ? { source } : {}), ...(ref !== undefined ? { ref } : {}), ...(isSet ? { set } : {}) };
}
/** The one set layout a history holds: splats as 32-byte .splat records (geo-core splats.ts). */
export const SPLAT_LAYOUT = 'splat32';

/** Two histories as one, sorted by time (a stable sort: two observations at one time keep their order). */
export function mergeHistory(a = [], b = []) {
    const all = a.concat(b), keys = new Array(all.length);
    let sorted = true;
    for (let i = 0; i < all.length; i++) { keys[i] = ms(all[i].at); if (i && !(keys[i - 1] <= keys[i])) sorted = false; }
    if (sorted) return all;
    // Each time is parsed once, not at every comparison.
    return all.map((o, i) => i).sort((i, j) => keys[i] - keys[j] || i - j).map((i) => all[i]);
}

/** A number series of one value name: [[at, value]], of one reality (observations that state none count as physical). */
export function seriesOf(node, name, { reality = 'physical' } = {}) {
    return (node.history ?? []).filter((o) => (o.reality ?? 'physical') === reality && o.values[name] !== undefined).map((o) => [o.at, o.values[name]]);
}

/** The values that held at `at`: each name's latest value at or before it, of one reality. Empty before the first. */
export function stateAt(node, at, { reality = 'physical' } = {}) {
    const t = ms(isoAt(at) ?? '');
    const out = {};
    for (const o of node.history ?? []) {
        if ((o.reality ?? 'physical') !== reality || ms(o.at) > t) continue;
        Object.assign(out, o.values);
    }
    return out;
}

/** The times a set of nodes was observed at, sorted and distinct: the steps a problem over them can be sampled on. */
export function timesOf(nodes, { reality = 'physical' } = {}) {
    const all = new Set();
    for (const n of nodes) for (const o of n.history ?? []) if ((o.reality ?? 'physical') === reality) all.add(o.at);
    return [...all].sort((a, b) => ms(a) - ms(b));
}

/**
 * A run stream's or a script run's records (`records.jsonl` lines, parsed) as observations. A device or simulator
 * `state` record gives its `values` at `t`; a script's record gives `{ <class>: data.value }` at its `at` (else `t`),
 * with its `provenance`. Other records (commands, acks, notes, seals, erased markers) say nothing about state and are left out.
 *   stream   "<stream>@<replica>", for each observation's ref
 *   reality  the run's reality (run.json), which every observation of the run carries
 */
export function historyOfRecords(records, { stream, reality } = {}) {
    const out = [];
    for (const r of records) {
        if (!isObj(r) || r.erased) continue;
        const ref = stream && r.seq !== undefined ? { stream, seq: r.seq } : undefined;
        let o = null;
        if (r.kind === 'state' && isObj(r.values)) o = observation({ at: r.t, values: r.values, reality, ref });
        else if (typeof r.class === 'string' && isObj(r.data) && 'value' in r.data)
            o = observation({ at: r.at ?? r.t, values: { [r.class]: r.data.value }, reality, source: r.provenance, ref });
        if (o) out.push(o);
    }
    return mergeHistory(out);
}

/**
 * A table of periods (a filed statement: one row a line item, one column a period) as observations, one per period
 * column. `rows` are the table's rows as objects; `periods` the column names that are dates; `label` the column that
 * names the line; `meta` the labels of the provenance rows (their cells under a period are that period's source).
 */
export function historyOfPeriodTable(rows, { label = 'Line item', periods, meta = ['source', 'via', 'read_by', 'observed_at', 'form', 'filed', 'accession'] } = {}) {
    const isMeta = (r) => meta.includes(String(r[label] ?? '').toLowerCase());
    const metaRows = new Map(rows.filter(isMeta).map((r) => [String(r[label]).toLowerCase(), r]));
    const out = [];
    for (const p of periods) {
        const values = {};
        for (const r of rows) {
            if (isMeta(r) || r[p] === undefined || r[p] === '') continue;
            const n = Number(r[p]);
            values[r[label]] = Number.isFinite(n) ? n : r[p];
        }
        const source = Object.fromEntries([...metaRows].filter(([, r]) => r[p]).map(([k, r]) => [k, r[p]]));
        const o = observation({ at: p, values, source: Object.keys(source).length ? source : undefined });
        if (o) out.push(o);
    }
    return mergeHistory(out);
}

/**
 * A document's op-tree at each of its versions as observations: `versions` is [{ at, tree, ref? }] where `tree` is the
 * element tree the document declares ({ type, children? }, the SDK's element shape). The values are the count of each
 * element type (`el.<type>`), the node count and the depth: a document's shape over time, in the one history shape.
 */
export function historyOfOpTrees(versions) {
    const out = [];
    for (const { at, tree, ref } of versions) {
        const values = { nodes: 0, depth: 0 };
        const walk = (t, d) => {
            if (!isObj(t)) return;
            values.nodes++;
            values.depth = Math.max(values.depth, d);
            const k = `el.${t.type ?? 'unknown'}`;
            values[k] = (values[k] ?? 0) + 1;
            for (const c of t.children ?? []) walk(c, d + 1);
        };
        walk(tree, 1);
        const o = observation({ at, values, ref });
        if (o) out.push(o);
    }
    return mergeHistory(out);
}

/**
 * A run's frames stream (`data.bin`, f64 frames over `fields`, docs/formats.md § simulations, recording) as
 * observations, one per frame: `at` is the run's start plus the frame's `t` (seconds), the values are `names` (all the
 * fields when absent), and `ref` is { stream, seq: the frame's index }. `extra` values (a run's settings, such as the
 * parameters it was started with) go into every observation of the run.
 *   rows     the frames, each an array over `fields`
 *   started  the run's start (run.json `started`)
 *   reality  the run's reality, which every observation carries
 */
export function historyOfFrames(rows, fields, { started, stream, reality, names, extra = {} } = {}) {
    const t0 = Date.parse(started), ti = fields.indexOf('t'), keep = (names ?? fields).map((n) => [n, fields.indexOf(n)]).filter(([, i]) => i >= 0);
    const out = [];
    rows.forEach((row, seq) => {
        const values = { ...extra };
        for (const [n, i] of keep) values[n] = row[i];
        const o = observation({ at: t0 + (ti >= 0 ? row[ti] : seq) * 1000, values, reality, ref: stream ? { stream, seq } : undefined });
        if (o) out.push(o);
    });
    return out;
}

/**
 * A run's splats stream (`data.bin`, bytes.js encoding `splats`: t, then `count` .splat records a frame) as
 * observations, one per frame: `at` the run's start plus the frame's t, `values` { count }, `set` the frame's splats
 * (a view of the file's bytes, not a copy), `ref` { stream, seq: the frame's index }.
 *   decoded  bytes.js decodeFrames of the stream ({ frames: [[t]], splats })
 */
export function historyOfSplatFrames(decoded, count, { started, stream, reality } = {}) {
    const t0 = Date.parse(started), out = [];
    decoded.frames.forEach(([t], seq) => {
        const o = observation({ at: t0 + t * 1000, values: { count }, reality, ref: stream ? { stream, seq } : undefined, set: { layout: SPLAT_LAYOUT, count, bytes: decoded.splats[seq] } });
        if (o) out.push(o);
    });
    return out;
}

/** The quarter ends from the one a day is in to the one `through` is in: ['2024-03-31', '2024-06-30', …]. */
export function quarterEnds(from, through) {
    const q = (d) => { const t = isoAt(d); return t ? Number(t.slice(0, 4)) * 4 + Math.ceil(Number(t.slice(5, 7)) / 3) - 1 : NaN; };
    const a = q(from), b = q(through), out = [];
    for (let k = a; k <= b; k++) out.push(`${Math.floor(k / 4)}-${['03-31', '06-30', '09-30', '12-31'][k % 4]}`);
    return out;
}

/**
 * A role's filings by quarter (a record's Insiders.csv row: the quarters a person filed a Form 3, 4 or 5 for the
 * company) as the role's state at each quarter end, from the first quarter it filed in to `through` (the newest
 * quarter the file covers). A holder files at least once a year (an annual award, a Form 5), so the state reads the
 * trailing year: `active` 1 when it filed in the four quarters to that quarter's end, `filings` how many of those
 * four quarters it filed in, `since` the years since its last filing, `t` the years since its first; and the
 * relationship the row states (`director`, `officer`, `owner`: a 10% owner; 0 or 1). Every value but the relationship
 * is read from the filings up to that quarter only. `ref` { stream: the role's key, seq: the quarter's index }.
 */
export function historyOfFilingQuarters(quarters, { through, relationship = '', key, source } = {}) {
    const filed = new Set(quarters.filter((d) => isoAt(d)).flatMap((d) => quarterEnds(d, d)));
    if (!filed.size) return [];
    const first = [...filed].sort()[0], ends = quarterEnds(first, through && through > first ? through : [...filed].sort().at(-1));
    const flags = { director: /Director/.test(relationship) ? 1 : 0, officer: /Officer/.test(relationship) ? 1 : 0, owner: /TenPercentOwner/.test(relationship) ? 1 : 0 };
    const out = [];
    let last = -1;
    ends.forEach((end, i) => {
        if (filed.has(end)) last = i;
        let n = 0;
        for (let k = Math.max(0, i - 3); k <= i; k++) if (filed.has(ends[k])) n++;
        const o = observation({ at: end, values: { active: n > 0 ? 1 : 0, filings: n, since: (i - last) / 4, t: i / 4, ...flags }, source, ref: key ? { stream: key, seq: i } : undefined });
        if (o) out.push(o);
    });
    return out;
}

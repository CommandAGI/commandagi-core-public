/**
 * An index of tables by key (docs/statistics.md § importing the world-model, "the index"): which byte ranges of which
 * CSV files hold the rows about one subject, so a reader of one subject reads those rows and not the tables. Pure: no
 * network, no fs. An index is files a program writes from the data, never edited by hand:
 *
 *   <manifest>.csv                 one row a dataset: its version, its shards' byte lengths and its parts
 *   <dataset>/files.csv            the tables the dataset's index names: number, path, bytes, sha256, kind, header
 *   <dataset>/keys.csv (+ parts)   `key,file,ranges`, one line a key and table, grouped in shards by the key's hash
 *   <dataset>/labels.csv (+ parts) `token,id,label,type,degree`, one line a token of an entity's label, grouped in
 *                                  shards by the token's hash: a search finds an entity by its name, not its id
 *
 * A dataset's index is written once a version and only adds: a dataset that arrives is a row more of the manifest and
 * its own folder, and no other dataset's index changes. A reader checks each table it reads against the size and the
 * SHA-256 the index names, so a table replaced after its index was built is a problem, never wrong rows.
 */
import { csvObjects } from './statistics.js';
import { partPath } from './world-model-import.js';

/** The columns of a table that name the keys of a row, by the table's kind. */
export const INDEX_KEYS = Object.freeze({ observation: ['subject'], entity: ['id'], assertion: ['subject', 'object'], 'flow-history': ['from', 'to'] });
/** A shard's target size: a reader reads one shard of a dataset's index for each key it asks. */
export const SHARD_BYTES = 64 * 1024;
/** The header of a keys file. */
export const KEYS_HEADER = 'key,file,ranges\n';
/** The header of a labels file. `degree` is the rows of the dataset's relations that name the id. */
export const LABELS_HEADER = 'token,id,label,type,degree\n';
/**
 * The header of a nodes file: one line a key of the dataset, with the rows that name it by kind (`observation:120
 * assertion:3`) and the newest observations of at most {@link LATEST_SERIES} series, `[series, at, value, unit]` each. A
 * reader that asks which datasets name a node reads this line and none of the dataset's tables.
 */
export const NODES_HEADER = 'key,rows,kinds,latest\n';
/** The series a nodes line keeps the newest observation of, at most (the ones observed last). */
export const LATEST_SERIES = 3;
/**
 * The lines of one token in one dataset's labels, at most: the entities of highest degree. A token as common as
 * `county` stays one bounded read, and an entity it leaves out is found by a rarer token of its name.
 */
export const LABELS_PER_TOKEN = 1000;
export const MANIFEST_COLUMNS = Object.freeze(['dataset', 'version', 'visibility', 'tables', 'keys', 'rows', 'shards', 'shard_bytes', 'part_shards', 'part_bytes', 'labels', 'label_shards', 'label_shard_bytes', 'label_part_shards', 'label_part_bytes', 'node_shards', 'node_shard_bytes', 'node_part_shards', 'node_part_bytes', 'built_at', 'reader']);
export const FILES_COLUMNS = Object.freeze(['file', 'path', 'bytes', 'sha256', 'kind', 'header']);

const enc = new TextEncoder(), dec = new TextDecoder();

/** FNV-1a (32 bits) of a key's UTF-8 bytes: the writer and every reader place a key in the same shard. */
export function keyHash(key) {
    let h = 0x811c9dc5;
    for (const b of enc.encode(String(key))) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
}
export const shardOf = (key, shards) => keyHash(key) % shards;

/**
 * The tokens of a name: Unicode NFKC, lower case, split on every character that is not a letter, a mark or a digit.
 * The labels' writer and a search split with this one function, so a search is a lookup of tokens, not a reading of
 * what a person meant. `Côte d'Ivoire` → côte, d, ivoire; `TOYOTA MOTOR CORP.` → toyota, motor, corp.
 */
export function labelTokens(text) {
    return [...new Set(String(text ?? '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean))];
}

/** A prefix search reads at least this many characters of a word: one letter would scan a letter's worth of the labels. */
export const PREFIX_MIN = 2;

/**
 * The key a label token is sharded by: its first PREFIX_MIN characters. Every word that starts with a prefix of
 * PREFIX_MIN characters or more is then in the one shard of those characters, so a prefix is one ranged read, like a word.
 */
export const labelShardKey = (token) => [...token].slice(0, PREFIX_MIN).join('');

/**
 * How a label's words meet a search's tokens: `matched` (search tokens that a word equals, or, for a token of PREFIX_MIN
 * characters or more, that a word starts with), `exact` (those that a word equals) and `whole` (every word of the label
 * answers a token). The one rule of the writer's reader and of the worker's graph_search. Tokens are what labelTokens
 * made, so no operator of a query language is in them.
 */
export function matchLabel(tokens, own) {
    let matched = 0, exact = 0;
    for (const t of tokens) {
        if (own.includes(t)) { matched++; exact++; } else if ([...t].length >= PREFIX_MIN && own.some((w) => w.startsWith(t))) matched++;
    }
    const whole = own.every((w) => tokens.some((t) => w === t || ([...t].length >= PREFIX_MIN && w.startsWith(t))));
    return { matched, exact, whole };
}

const cell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csvLine = (cells) => cells.map(cell).join(',') + '\n';

/**
 * The fields of one CSV record, `bytes[start, end)`, up to field `upTo`: the reader of a row's keys decodes only the
 * first fields, not the row.
 */
function fieldsOf(bytes, start, end, upTo) {
    const out = [];
    let i = start;
    while (i <= end && out.length <= upTo) {
        if (bytes[i] === 0x22) {
            let j = i + 1, parts = [], from = j;
            for (;;) {
                if (j >= end) { parts.push(dec.decode(bytes.subarray(from, end))); i = end + 1; break; }
                if (bytes[j] === 0x22) {
                    if (bytes[j + 1] === 0x22) { parts.push(dec.decode(bytes.subarray(from, j + 1))); j += 2; from = j; continue; }
                    parts.push(dec.decode(bytes.subarray(from, j)));
                    i = j + 2; // past the quote and the comma
                    break;
                }
                j++;
            }
            out.push(parts.join(''));
        } else {
            let j = i;
            while (j < end && bytes[j] !== 0x2c) j++;
            out.push(dec.decode(bytes.subarray(i, j)));
            i = j + 1;
        }
    }
    return out;
}

/** Each record of a CSV's bytes as [start, end) (its newline excluded), quotes honoured: a quoted field may hold a newline. */
export function* csvRecords(bytes) {
    let start = 0, quoted = false;
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b === 0x22) quoted = !quoted;
        else if (b === 0x0a && !quoted) {
            const end = i > start && bytes[i - 1] === 0x0d ? i - 1 : i;
            if (end > start) yield [start, end, i + 1];
            start = i + 1;
        }
    }
    if (start < bytes.length) yield [start, bytes.length, bytes.length];
}

/**
 * A table's keys: its header and, for each key, the byte ranges of its rows as a flat list [start, length, …] with
 * adjacent rows joined. `kind` names the key columns (INDEX_KEYS).
 */
export function indexTable(bytes, kind) {
    const names = INDEX_KEYS[kind];
    if (!names) throw new Error(`a table of kind ${kind} has no index keys`);
    const records = csvRecords(bytes), first = records.next();
    if (first.done) return { header: '', keys: new Map(), rows: 0, counts: new Map(), latest: new Map() };
    const [hs, he, hnext] = first.value;
    const header = dec.decode(bytes.subarray(0, hnext));
    const columns = fieldsOf(bytes, hs, he, Infinity);
    const at = names.map((n) => columns.indexOf(n));
    if (at.some((i) => i < 0)) throw new Error(`the table has no ${names.filter((_, k) => at[k] < 0).join(', ')} column`);
    // An observation table also gives each subject its newest observations (LATEST_SERIES series): series, period, value, unit.
    const obs = kind === 'observation' ? ['series', 'period', 'valid_from', 'observed_at', 'value', 'unit'].map((n) => columns.indexOf(n)) : null;
    const hasObs = obs && obs[0] >= 0 && obs[4] >= 0;
    const upTo = Math.max(...at, ...(hasObs ? obs : [])), keys = new Map(), counts = new Map(), latest = new Map();
    let rows = 0;
    for (const [s, e, next] of records) {
        rows++;
        const f = fieldsOf(bytes, s, e, upTo), seen = new Set();
        for (const i of at) {
            const k = f[i];
            if (!k || seen.has(k)) continue;
            seen.add(k);
            counts.set(k, (counts.get(k) ?? 0) + 1);
            const r = keys.get(k) ?? keys.set(k, []).get(k);
            // A row right after the key's last range extends it.
            if (r.length && r[r.length - 2] + r[r.length - 1] === s) r[r.length - 1] = next - r[r.length - 2];
            else r.push(s, next - s);
            if (hasObs && f[obs[0]]) noteLatest(latest, k, { series: f[obs[0]], at: f[obs[1]] || f[obs[2]] || f[obs[3]] || '', value: f[obs[4]] ?? '', unit: f[obs[5]] ?? '' });
        }
    }
    return { header, keys, rows, counts, latest };
}

/** One observation into a key's newest (at most LATEST_SERIES series, each at its newest `at`; an `at` is compared as text, as the periods are written). */
function noteLatest(latest, key, o) {
    const list = latest.get(key) ?? latest.set(key, []).get(key);
    const held = list.findIndex((x) => x.series === o.series);
    if (held >= 0) { if (o.at >= list[held].at) list[held] = o; return; }
    if (list.length < LATEST_SERIES) { list.push(o); return; }
    let oldest = 0;
    for (let i = 1; i < list.length; i++) if (list[i].at < list[oldest].at) oldest = i;
    if (o.at > list[oldest].at) list[oldest] = o;
}

/** Two lists of newest observations as one: each series at its newest, the LATEST_SERIES observed last. */
export function mergeLatest(a, b) {
    const by = new Map();
    for (const o of [...a, ...b]) { const h = by.get(o.series); if (!h || o.at >= h.at) by.set(o.series, o); }
    return [...by.values()].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : x.series < y.series ? -1 : 1)).slice(0, LATEST_SERIES);
}

/** An entity table's names into `into`: id → Map(label → type). A row without a label names nothing. */
function labelsOfTable(bytes, into) {
    const records = csvRecords(bytes), first = records.next();
    if (first.done) return;
    const columns = fieldsOf(bytes, first.value[0], first.value[1], Infinity);
    const [id, label, type] = ['id', 'label', 'type'].map((n) => columns.indexOf(n));
    if (id < 0 || label < 0) return;
    const upTo = Math.max(id, label, type);
    for (const [s, e] of records) {
        const f = fieldsOf(bytes, s, e, upTo);
        if (!f[id] || !f[label]) continue;
        const names = into.get(f[id]) ?? into.set(f[id], new Map()).get(f[id]);
        if (!names.has(f[label])) names.set(f[label], type < 0 ? '' : (f[type] ?? ''));
    }
}

/**
 * Lines grouped by key into shards of about `shardBytes` (a key's lines are in one shard, in the order given), and
 * shards into parts of at most `partMax` bytes (a shard never spans two parts, and a part is larger only when one
 * shard is). → { parts, shards, shardLengths, partShards }.
 */
export function shardLines(entries, header, { shardBytes = SHARD_BYTES, partMax = 30_000_000, shardKey = (k) => k } = {}) {
    let total = 0;
    for (const lines of entries.values()) for (const l of lines) total += l.length;
    const shards = Math.max(1, Math.ceil(total / shardBytes));
    const byShard = Array.from({ length: shards }, () => []);
    for (const k of entries.keys()) byShard[shardOf(shardKey(k), shards)].push(k);
    const parts = [], partShards = [], shardLengths = [];
    let part = [], partLength = header.length, inPart = 0;
    for (const keys of byShard) {
        keys.sort();
        const text = keys.map((k) => entries.get(k).join('')).join('');
        const length = enc.encode(text).length;
        if (inPart && partLength + length > partMax) { parts.push(header + part.join('')); partShards.push(inPart); part = []; partLength = header.length; inPart = 0; }
        part.push(text); partLength += length; inPart++;
        shardLengths.push(length);
    }
    parts.push(header + part.join('')); partShards.push(inPart);
    return { parts, shards, shardLengths, partShards };
}

/**
 * The labels of a dataset: each token of each entity's label (labelTokens) → the entity's id, that label, its type
 * and its degree (the rows of the dataset's relations that name it), at most `perToken` a token, highest degree first.
 * → { parts, row: the manifest's label columns }; a dataset with no labelled entity has no parts.
 */
function buildLabels(names, degree, { shardBytes, partMax, perToken = LABELS_PER_TOKEN }) {
    const byToken = new Map();
    for (const [id, labels] of names)
        for (const [label, type] of labels)
            for (const t of labelTokens(label)) (byToken.get(t) ?? byToken.set(t, []).get(t)).push({ id, label, type, degree: degree.get(id) ?? 0 });
    if (!byToken.size) return { parts: [], row: { labels: 0, label_shards: 0, label_shard_bytes: '', label_part_shards: '', label_part_bytes: '' } };
    const entries = new Map();
    const order = (a, b) => b.degree - a.degree || (a.id < b.id ? -1 : a.id > b.id ? 1 : a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
    for (const [t, list] of byToken) entries.set(t, list.sort(order).slice(0, perToken).map((x) => csvLine([t, x.id, x.label, x.type, x.degree])));
    const got = shardLines(entries, LABELS_HEADER, { shardBytes, partMax, shardKey: labelShardKey });
    return {
        parts: got.parts,
        row: { labels: names.size, label_shards: got.shards, label_shard_bytes: got.shardLengths.join(';'), label_part_shards: got.partShards.join(';'), label_part_bytes: got.parts.map((p) => enc.encode(p).length).join(';') },
    };
}

/**
 * The index of one dataset's tables. `tables` are { path, sha256, kind, bytes (a Uint8Array) or load() (that returns
 * one: a large dataset's tables are read one at a time) }. → { files (files.csv's text), parts (keys files' texts),
 * labelParts (labels files' texts, from its entity tables), row (the manifest's row, less dataset, version,
 * visibility, built_at and reader) }.
 */
export function buildIndex(tables, { shardBytes = SHARD_BYTES, partMax = 30_000_000, perToken = LABELS_PER_TOKEN } = {}) {
    const entries = new Map(); // key → lines
    const names = new Map(), degree = new Map(), nodes = new Map(); // nodes: key → { kinds: Map(kind → rows), latest }
    let filesText = csvLine(FILES_COLUMNS), rows = 0;
    for (const [n, t] of tables.entries()) {
        const bytes = t.bytes ?? t.load();
        const got = indexTable(bytes, t.kind);
        rows += got.rows;
        filesText += csvLine([n, t.path, bytes.length, t.sha256, t.kind, got.header.replace(/\r?\n$/, '')]);
        if (t.kind === 'entity') labelsOfTable(bytes, names);
        if (t.kind === 'assertion') for (const [k, c] of got.counts) degree.set(k, (degree.get(k) ?? 0) + c);
        for (const [k, c] of got.counts) {
            const node = nodes.get(k) ?? nodes.set(k, { kinds: new Map(), latest: [] }).get(k);
            node.kinds.set(t.kind, (node.kinds.get(t.kind) ?? 0) + c);
            const l = got.latest.get(k);
            if (l) node.latest = node.latest.length ? mergeLatest(node.latest, l) : l;
        }
        for (const [k, r] of got.keys) {
            const ranges = [];
            for (let i = 0; i < r.length; i += 2) ranges.push(`${r[i]}+${r[i + 1]}`);
            (entries.get(k) ?? entries.set(k, []).get(k)).push(csvLine([k, n, ranges.join(' ')]));
        }
    }
    const keys = shardLines(entries, KEYS_HEADER, { shardBytes, partMax });
    const labels = buildLabels(names, degree, { shardBytes, partMax, perToken });
    const nodeLines = new Map();
    for (const [k, node] of nodes) {
        const total = [...node.kinds.values()].reduce((x, c) => x + c, 0);
        nodeLines.set(k, [csvLine([k, total, [...node.kinds].map(([kind, c]) => `${kind}:${c}`).join(' '), node.latest.length ? JSON.stringify(node.latest.map((o) => [o.series, o.at, o.value, o.unit])) : ''])]);
    }
    const nodeShards = shardLines(nodeLines, NODES_HEADER, { shardBytes, partMax });
    return {
        files: filesText, parts: keys.parts, labelParts: labels.parts, nodeParts: nodeShards.parts,
        row: {
            tables: tables.length, keys: entries.size, rows, shards: keys.shards, shard_bytes: keys.shardLengths.join(';'), part_shards: keys.partShards.join(';'), part_bytes: keys.parts.map((p) => enc.encode(p).length).join(';'), ...labels.row,
            node_shards: nodeShards.shards, node_shard_bytes: nodeShards.shardLengths.join(';'), node_part_shards: nodeShards.partShards.join(';'), node_part_bytes: nodeShards.parts.map((p) => enc.encode(p).length).join(';'),
        },
    };
}

/** The manifest's text from its rows (MANIFEST_COLUMNS), sorted by dataset. */
export const manifestText = (rows) => csvLine(MANIFEST_COLUMNS) + [...rows].sort((a, b) => a.dataset.localeCompare(b.dataset)).map((r) => csvLine(MANIFEST_COLUMNS.map((c) => r[c] ?? ''))).join('');

/** The folder of a dataset's index, relative to its manifest's folder. */
export const indexFolder = (dataset) => `${dataset}/`;
export const keysPath = (dataset, part) => partPath(`${dataset}/keys.csv`, part + 1);
export const labelsPath = (dataset, part) => partPath(`${dataset}/labels.csv`, part + 1);
export const nodesPath = (dataset, part) => partPath(`${dataset}/nodes.csv`, part + 1);

const nums = (s) => String(s ?? '').split(';').filter((x) => x !== '').map(Number);

/** Where shard `i` of a manifest row is: { part (0-based), offset, length } in that part's file; `of` 'labels' reads the label columns. */
export function shardSpan(row, i, of = 'keys') {
    const p = of === 'labels' ? 'label_' : of === 'nodes' ? 'node_' : '';
    const lengths = nums(row[`${p}shard_bytes`]), counts = nums(row[`${p}part_shards`]);
    let part = 0, first = 0;
    while (part < counts.length - 1 && i >= first + counts[part]) { first += counts[part]; part++; }
    let offset = (of === 'labels' ? LABELS_HEADER : of === 'nodes' ? NODES_HEADER : KEYS_HEADER).length;
    for (let s = first; s < i; s++) offset += lengths[s];
    return { part, offset, length: lengths[i] };
}

/** `a+b c+d` → [[a, b], [c, d]]. */
const rangesOf = (s) => String(s).split(' ').filter(Boolean).map((p) => p.split('+').map(Number));

/** Spans of one file merged where the gap between them is under `gap` bytes: fewer reads, a little more read. */
function windows(spans, gap) {
    const sorted = [...spans].sort((a, b) => a.offset - b.offset), out = [];
    for (const s of sorted) {
        const w = out[out.length - 1];
        if (w && s.offset <= w.offset + w.length + gap) { w.length = Math.max(w.length, s.offset + s.length - w.offset); w.spans.push(s); }
        else out.push({ offset: s.offset, length: s.length, spans: [s] });
    }
    return out;
}

/**
 * The rows of tables that name any of `keys`, read through the index at `manifest` (a path the host reads).
 *   read(path)            → text or null (the manifest, a dataset's files.csv)
 *   readRanges(requests)  requests [{ path, ranges: [{ offset, length }] }] → [{ size, sha256?, bytes: Uint8Array[] } | null]
 *   maxBytes              the rows read in all (default 8 MB), shared out between the tables that hold keys
 *   maxReads              the ranges read in all (default 1500; a Workers Paid request makes at most 10 000 subrequests,
 *                         each R2 and D1 call one)
 *   table(path)           the path a host reads a table at (files.csv names it relative to the indexed folder)
 * → { tables: [{ path, kind, text }], problems: [{ source, error }], summary }. A table's text is its header and the
 * rows read, in the table's order.
 */
export async function readIndexed(manifest, keys, { read, readRanges, table = (p) => p, maxBytes = 8e6, maxReads = 1500, gap = 64 * 1024, rowGap = 8 * 1024 } = {}) {
    const problems = [], summary = { datasets: 0, hits: 0, tables: 0, bytes: 0, held: 0, cut: 0, reads: 0 };
    const text = await read(manifest);
    if (text === null || text === undefined) return { tables: [], problems: [{ source: manifest, error: 'no such file' }], summary, datasets: [] };
    const dir = manifest.split('/').slice(0, -1).join('/'), at = (p) => (dir ? `${dir}/${p}` : p);
    const rows = csvObjects(text), want = [...new Set(keys.filter(Boolean))];
    summary.datasets = rows.length;
    let reads = 0;
    const budget = (n) => { if (reads + n > maxReads) return false; reads += n; return true; };

    // 1. The shards that may hold a key, one read a part of a dataset's index (spans close together are one read).
    const asks = [];
    for (const row of rows) {
        const shards = Number(row.shards);
        if (!(shards > 0)) { problems.push({ source: `${manifest}: ${row.dataset}`, error: 'no shards' }); continue; }
        const spans = new Map();
        for (const k of new Set(want.map((k) => shardOf(k, shards)))) {
            const s = shardSpan(row, k);
            if (s.length) (spans.get(s.part) ?? spans.set(s.part, []).get(s.part)).push(s);
        }
        const partBytes = nums(row.part_bytes);
        for (const [part, list] of spans) asks.push({ row, part, path: at(keysPath(row.dataset, part)), size: partBytes[part], windows: windows(list, gap) });
    }
    const asked = asks.filter((a) => {
        if (budget(a.windows.length)) return true;
        problems.push({ source: a.path, error: `not read: a query reads at most ${maxReads} ranges` });
        return false;
    });
    // The nodes lines of the same keys (what each dataset says of the node, whatever the bounds on its rows): read in the
    // same call. A dataset whose index has no nodes file (built before them) answers from its keys alone.
    const nodeAsks = [];
    for (const row of rows) {
        const shards = Number(row.node_shards);
        if (!(shards > 0)) continue;
        const spans = new Map();
        for (const k of new Set(want.map((k) => shardOf(k, shards)))) {
            const s = shardSpan(row, k, 'nodes');
            if (s.length) (spans.get(s.part) ?? spans.set(s.part, []).get(s.part)).push(s);
        }
        const partBytes = nums(row.node_part_bytes);
        for (const [part, list] of spans) nodeAsks.push({ row, part, path: at(nodesPath(row.dataset, part)), size: partBytes[part], windows: windows(list, gap) });
    }
    const nodeAsked = nodeAsks.filter((a) => {
        if (budget(a.windows.length)) return true;
        problems.push({ source: a.path, error: `not read: a query reads at most ${maxReads} ranges` });
        return false;
    });
    const requests = [...asked, ...nodeAsked].map((a) => ({ path: a.path, ranges: a.windows.map(({ offset, length }) => ({ offset, length })) }));
    const answers = requests.length ? await readRanges(requests) : [];
    const got = answers.slice(0, asked.length), nodeGot = answers.slice(asked.length);
    const said = new Map(); // dataset → [{ rows, kinds, latest }] of the keys asked
    for (const [i, a] of nodeAsked.entries()) {
        const g = nodeGot[i];
        if (!g) { problems.push({ source: a.path, error: 'no such file' }); continue; }
        if (g.size !== a.size) { problems.push({ source: a.path, error: `the index is ${g.size} bytes, not the ${a.size} its manifest names: it is being rebuilt` }); continue; }
        for (const [w, win] of a.windows.entries())
            for (const s of win.spans) {
                const body = dec.decode(g.bytes[w].subarray(s.offset - win.offset, s.offset - win.offset + s.length));
                for (const e of csvObjects(NODES_HEADER + body))
                    if (want.includes(e.key)) (said.get(a.row.dataset) ?? said.set(a.row.dataset, []).get(a.row.dataset)).push(nodeOf(e));
            }
    }
    const hits = new Map(); // dataset → [{ file, ranges }]
    for (const [i, a] of asked.entries()) {
        const g = got[i];
        if (!g) { problems.push({ source: a.path, error: 'no such file' }); continue; }
        if (g.size !== a.size) { problems.push({ source: a.path, error: `the index is ${g.size} bytes, not the ${a.size} its manifest names: it is being rebuilt` }); continue; }
        for (const [w, win] of a.windows.entries())
            for (const s of win.spans) {
                const body = dec.decode(g.bytes[w].subarray(s.offset - win.offset, s.offset - win.offset + s.length));
                for (const e of csvObjects(KEYS_HEADER + body))
                    if (want.includes(e.key)) (hits.get(a.row.dataset) ?? hits.set(a.row.dataset, []).get(a.row.dataset)).push({ file: e.file, ranges: rangesOf(e.ranges) });
            }
    }
    summary.hits = hits.size;

    // 2. The tables that hold a key: each dataset's files.csv, then the rows, the budget shared out between tables.
    const tables = [];
    for (const [dataset, list] of hits) {
        const files = await read(at(`${indexFolder(dataset)}files.csv`));
        if (files === null || files === undefined) { problems.push({ source: at(`${indexFolder(dataset)}files.csv`), error: 'no such file' }); continue; }
        const byNumber = new Map(csvObjects(files).map((f) => [f.file, f]));
        const byFile = new Map();
        for (const h of list) (byFile.get(h.file) ?? byFile.set(h.file, []).get(h.file)).push(...h.ranges);
        for (const [n, ranges] of byFile) {
            const f = byNumber.get(n);
            if (!f) { problems.push({ source: `${dataset}: files.csv`, error: `no table ${n}` }); continue; }
            tables.push({ dataset, file: f, ranges: ranges.sort((a, b) => a[0] - b[0]), held: ranges.reduce((x, r) => x + r[1], 0) });
        }
    }
    summary.tables = tables.length;
    // A table's rows are read in windows (rows closer than `rowGap` are one read, the bytes between them read too).
    // Water-filling of the bytes and of the reads: a table that needs less than its share leaves the rest to the
    // others, so every table that holds a key is read, and what is read is within both bounds.
    for (const t of tables) { t.windows = windows(t.ranges.map(([offset, length]) => ({ offset, length })), rowGap); t.need = t.windows.reduce((x, w) => x + w.length, 0); }
    tables.sort((a, b) => a.need - b.need || a.windows.length - b.windows.length);
    let leftBytes = maxBytes, leftReads = maxReads - reads;
    const reading = [];
    for (const [i, t] of tables.entries()) {
        const shareBytes = Math.floor(leftBytes / (tables.length - i)), shareReads = Math.floor(leftReads / (tables.length - i));
        const take = [];
        let bytes = 0;
        for (const w of t.windows) { if (take.length >= shareReads || bytes + w.length > shareBytes) break; take.push(w); bytes += w.length; }
        leftBytes -= bytes; leftReads -= take.length; reads += take.length;
        summary.held += t.held;
        if (take.length < t.windows.length) summary.cut++;
        if (take.length) reading.push({ t, windows: take });
        else problems.push({ source: t.file.path, error: `not read: its rows about the subject are past this query's bounds (${maxBytes} bytes, ${maxReads} reads)` });
    }
    const bodies = reading.length ? await readRanges(reading.map((r) => ({ path: table(r.t.file.path), ranges: r.windows.map(({ offset, length }) => ({ offset, length })) }))) : [];
    const out = [];
    for (const [i, { t, windows: ws }] of reading.entries()) {
        const g = bodies[i];
        if (!g) { problems.push({ source: t.file.path, error: 'no such file' }); continue; }
        if (g.size !== Number(t.file.bytes) || (g.sha256 && g.sha256 !== t.file.sha256)) {
            problems.push({ source: t.file.path, error: `the table changed after ${t.dataset}'s index was built: its rows wait for the index` });
            continue;
        }
        const chunks = [];
        for (const [w, win] of ws.entries()) for (const s of win.spans) chunks.push(dec.decode(g.bytes[w].subarray(s.offset - win.offset, s.offset - win.offset + s.length)));
        const body = chunks.join('');
        summary.bytes += body.length;
        out.push({ path: t.file.path, kind: t.file.kind, text: `${t.file.header}\n${body}` });
    }
    summary.reads = reads;
    return { tables: out, problems, summary, datasets: datasetsNaming(rows, said, hits, tables) };
}

/** A nodes line as the reader holds it: { rows, kinds, latest: [{ series, at, value, unit }] }. */
function nodeOf(e) {
    const kinds = {};
    for (const p of String(e.kinds ?? '').split(' ').filter(Boolean)) { const i = p.lastIndexOf(':'); kinds[p.slice(0, i)] = Number(p.slice(i + 1)); }
    let latest = [];
    try { latest = JSON.parse(e.latest || '[]').map(([series, at, value, unit]) => ({ series, at, value: value !== '' && Number.isFinite(Number(value)) ? Number(value) : value, unit })); } catch { /* a line the writer did not write */ }
    return { rows: Number(e.rows) || 0, kinds, latest };
}

/**
 * Every dataset of the manifest that names one of the keys asked, whatever the bounds on the rows read: its tables and the
 * bytes of the rows it holds (from the keys), and, when its index has a nodes file, the rows by kind and the newest
 * observations of the node. Most rows first.
 */
function datasetsNaming(rows, said, hits, tables) {
    const out = [];
    for (const row of rows) {
        const hit = hits.get(row.dataset), lines = said.get(row.dataset);
        if (!hit && !lines) continue;
        const d = { dataset: row.dataset, visibility: row.visibility, tables: hit ? new Set(hit.map((h) => h.file)).size : 0, held: tables.filter((t) => t.dataset === row.dataset).reduce((x, t) => x + t.held, 0) };
        if (lines) {
            d.rows = 0; d.kinds = {}; d.latest = [];
            for (const l of lines) {
                d.rows += l.rows;
                for (const [k, c] of Object.entries(l.kinds)) d.kinds[k] = (d.kinds[k] ?? 0) + c;
                d.latest = mergeLatest(d.latest, l.latest);
            }
        }
        out.push(d);
    }
    return out.sort((a, b) => (b.rows ?? 0) - (a.rows ?? 0) || b.held - a.held || a.dataset.localeCompare(b.dataset));
}

/** The tokens of a search, at most: a longer text is a name with its words past these left out. */
export const SEARCH_TOKENS = 8;

/**
 * The entities whose labels hold the tokens of `text` (labelTokens), read through the labels of the index at
 * `manifest`: in each dataset that has labels, one ranged read of each token's shard (shards close together are one
 * read). Each line found is scored by its own label: `matched` (the search's tokens it holds) and `whole` (every token
 * of the label is in the search). An id found in several datasets is one hit, its degree their sum.
 *   read, readRanges    as readIndexed
 *   maxBytes, maxReads  the bounds of the reads in all (default 4 MB, 500)
 * → { hits: [{ id, label, type, matched, whole, degree, datasets }] in rank order (rankHits), problems,
 *     summary: { tokens, datasets, labelled, reads, bytes, lines, hits } }.
 */
export async function searchIndexed(manifest, text, { read, readRanges, maxBytes = 4e6, maxReads = 500, gap = 64 * 1024 } = {}) {
    const tokens = labelTokens(text).slice(0, SEARCH_TOKENS);
    const problems = [], summary = { tokens, datasets: 0, labelled: 0, reads: 0, bytes: 0, lines: 0, hits: 0 };
    if (!tokens.length) return { hits: [], problems, summary };
    const got = await read(manifest);
    if (got === null || got === undefined) return { hits: [], problems: [{ source: manifest, error: 'no such file' }], summary };
    const dir = manifest.split('/').slice(0, -1).join('/'), at = (p) => (dir ? `${dir}/${p}` : p);
    const rows = csvObjects(got);
    summary.datasets = rows.length;
    const asks = [];
    let reads = 0, bytes = 0;
    for (const row of rows) {
        const shards = Number(row.label_shards);
        if (!(shards > 0)) continue;
        summary.labelled++;
        const spans = new Map();
        for (const k of new Set(tokens.map((t) => shardOf(labelShardKey(t), shards)))) {
            const s = shardSpan(row, k, 'labels');
            if (s.length) (spans.get(s.part) ?? spans.set(s.part, []).get(s.part)).push(s);
        }
        const partBytes = nums(row.label_part_bytes);
        for (const [part, list] of spans) {
            const path = at(labelsPath(row.dataset, part)), ws = windows(list, gap), size = ws.reduce((x, w) => x + w.length, 0);
            if (reads + ws.length > maxReads || bytes + size > maxBytes) { problems.push({ source: path, error: `not read: a search reads at most ${maxBytes} bytes in ${maxReads} ranges` }); continue; }
            reads += ws.length; bytes += size;
            asks.push({ row, path, size: partBytes[part], windows: ws });
        }
    }
    const bodies = asks.length ? await readRanges(asks.map((a) => ({ path: a.path, ranges: a.windows.map(({ offset, length }) => ({ offset, length })) }))) : [];
    const byId = new Map();
    for (const [i, a] of asks.entries()) {
        const g = bodies[i];
        if (!g) { problems.push({ source: a.path, error: 'no such file' }); continue; }
        if (g.size !== a.size) { problems.push({ source: a.path, error: `the labels are ${g.size} bytes, not the ${a.size} the manifest names: they are being rebuilt` }); continue; }
        for (const [w, win] of a.windows.entries())
            for (const s of win.spans)
                for (const e of csvObjects(LABELS_HEADER + dec.decode(g.bytes[w].subarray(s.offset - win.offset, s.offset - win.offset + s.length)))) {
                    if (!tokens.some((t) => e.token === t || ([...t].length >= PREFIX_MIN && e.token.startsWith(t)))) continue;
                    summary.lines++;
                    const { matched, exact, whole } = matchLabel(tokens, labelTokens(e.label));
                    const h = byId.get(e.id) ?? byId.set(e.id, { id: e.id, label: e.label, type: e.type, matched, exact, whole, degree: 0, datasets: [] }).get(e.id);
                    if (matched > h.matched || (matched === h.matched && (exact > h.exact || (exact === h.exact && whole && !h.whole)))) Object.assign(h, { label: e.label, type: e.type, matched, exact, whole });
                    // A dataset's degree of an id counts once, whichever of the search's tokens found it there.
                    if (!h.datasets.includes(a.row.dataset)) { h.datasets.push(a.row.dataset); h.degree += Number(e.degree) || 0; }
                }
    }
    summary.reads = reads; summary.bytes = bytes;
    const hits = rankHits([...byId.values()]);
    summary.hits = hits.length;
    return { hits, problems, summary };
}

/** Hits in rank order: the search's tokens a label holds (a word or its prefix), then those it holds as whole words, then a label wholly matched, then degree, then the label. */
export const rankHits = (hits) => hits.sort((a, b) => b.matched - a.matched || (b.exact ?? 0) - (a.exact ?? 0) || Number(b.whole) - Number(a.whole) || b.degree - a.degree || a.label.localeCompare(b.label) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

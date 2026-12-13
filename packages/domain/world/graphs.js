/* A knowledge graph is a view defined over ordinary files (docs/formats.md § graphs). Pure: no DOM, no network, no fs.

   A graph definition is one plain JSON file, `<name>.graph.json`:

     {
       "name": "parts and suppliers",
       "nodes": [ { "id": "acme", "label": "ACME", "kind": "supplier", "path": "suppliers/acme.md" } ],
       "edges": [ { "from": "acme", "to": "part:m3", "kind": "supplies" } ],
       "sources": [
         { "path": "parts.csv", "nodes": { "id": "part_no", "label": "name", "kind": "=part", "prefix": "part:" } },
         { "path": "bom.jsonl", "edges": { "from": "parent", "to": "child", "kind": "=contains", "prefix": "part:" } },
         { "path": "catalog.json", "at": "items", "nodes": { "id": "sku", "label": "title" } },
         { "path": "stock.sqlite", "query": "select sku, name from items", "nodes": { "id": "sku", "label": "name" } }
       ],
       "view": { "node": "acme", "depth": 2 }
     }

   The file itself holds `nodes`/`edges`. Each `sources` entry reads another file (a path relative to the graph file)
   at read time and maps its rows to nodes and/or edges. Nothing is copied or synced: the graph is whatever the files
   say now. A mapping value is a field name (dotted for nested JSON), or `=text` for a constant. The resolver keeps
   every row's fields as the node's (or edge's) `data` (a node mapping's `data` may be `false`, or a list of the fields
   to keep). `view` is the saved query that the viewer opens with.

   This is the one intermediate representation for graph-structured data: a resolved graph is `{ nodes, edges }` (a node
   `{ id, label, kind, path?, status?, data? }`, an edge `{ from, to, kind, label?, status?, data? }`) whatever the files
   were — tables, contacts (`.vcf`), mail (`.eml`, `.mbox`), hyperlinked pages (`.md`, `.html`; ./graph-formats.js), the
   folder (./folder-graph.js) or a campaign's outcomes (./outreach.js). `nodes` may be a list of mappings (a mail row
   names two people); a `path` ending in `/` reads every file of that folder the host lists. `status` is one of
   success | failure | pending | unknown when a source knows one; views colour by it. A node or edge may carry
   `history`, its state over time, in the one shape of ./node-history.js; a source's `history` mapping reads a table's
   rows as observations of the nodes they name, or, when the source names its `node`, of that one node (a values file of
   one series: a prediction problem over that node reads that source alone, ./surrogates.js problemGraph). `sameAs`
   lists folders (relative to the graph file) of identity relations, CSV files of `alias,canonical` rows (./identity.js;
   `relations/same-as/`): ids that name one thing are one node, its history every alias's rows, and each row keeps the
   id its source used (`source.subject`; the node's `aliases`). An alias keeps the label and kind of the node its
   canonical id holds, and an edge between two ids of one node is that node's aliases, not a loop (the joined companies
   graph: a record and its `cik:`; ./identity.js companiesGraph). An edges mapping with a `history` (`{ at, values,
   source? }`, and `key`: fields that tell two edges between one pair apart) reads each row as the edge's state at one
   time: the rows of one edge are one edge, its data the newest row (`relations/<predicate>/`, ./relations.js). An
   edges mapping that names a `quantity` and its `unit` (and `at`, `until`) reads a flow: the edge carries the newest
   row's quantity, unit and period, and its history every row's quantity (`flows/<kind>/`, ./statistics.js FLOW_EDGES;
   an index source reads a flow history table (kind `flow-history`) so). queryGraph sums the focus node's flows by period
   (`flows`), never across units. `sameAsIndex` lists cluster manifests (relative to the graph file) whose clusters are
   too many to read whole (the world-model's, `indexes/world-model/same-as/public.csv`; ./same-as-clusters.js): only
   the clusters of the focus node and of a search's hits are read, and a cluster whose ids `sameAs` already names joins
   that node. Nothing in a source is rewritten. */

import { predictionsProblem } from './surrogates.js';
import { spacesProblem } from './embedding-spaces.js';
import { parseDelimited } from './table.js';
import { TEXT_FORMATS, NAMED_FORMATS } from './graph-formats.js';
import { observation, mergeHistory } from './node-history.js';
import { sameAsClusters } from './identity.js';
import { relationClass } from './relations.js';
import { csvObjects, FLOW_EDGES, flowTotals, flowRowsOfHistory } from './statistics.js';
import { readIndexed, searchIndexed, rankHits } from './table-index.js';
import { readClusters, clusterRowsOver } from './same-as-clusters.js';
import { isValidDataScope, normalizeAllowedScopes } from './relationship-graph.js';

export const GRAPH_EXT = '.graph.json';
/** Source formats that this module reads from their bytes. A database file needs a `query` and a host that can run it. */
export const ROW_FORMATS = ['.json', '.jsonl', '.ndjson', '.csv', '.tsv', ...Object.keys(TEXT_FORMATS)];
export const DATABASE_FORMATS = ['.sqlite', '.sqlite3', '.db', '.duckdb', '.parquet'];

export const isGraphFile = (path) => typeof path === 'string' && path.toLowerCase().endsWith(GRAPH_EXT);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (v === undefined || v === null ? undefined : typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);
const extOf = (p) => { const m = /\.[^./]+$/.exec(p.toLowerCase()); return m ? m[0] : ''; };

/** Validate a definition. Returns { ok: true, graph } or { ok: false, error }. An empty text is an empty graph. */
export function parseGraphDefinition(text) {
    if (!text || !String(text).trim()) return { ok: true, graph: { nodes: [], edges: [], sources: [] } };
    let raw;
    try { raw = JSON.parse(text); } catch (e) { return { ok: false, error: `not JSON: ${e.message}` }; }
    return validateGraphDefinition(raw);
}

export function validateGraphDefinition(raw) {
    if (!isObj(raw)) return { ok: false, error: 'a graph definition is a JSON object' };
    for (const k of ['nodes', 'edges', 'sources'])
        if (raw[k] !== undefined && !Array.isArray(raw[k])) return { ok: false, error: `${k} must be an array` };
    const nodes = raw.nodes ?? [], edges = raw.edges ?? [], sources = raw.sources ?? [];
    for (const [i, n] of nodes.entries())
        if (!isObj(n) || !str(n.id)) return { ok: false, error: `nodes[${i}] needs an id` };
    for (const [i, e] of edges.entries())
        if (!isObj(e) || !str(e.from) || !str(e.to)) return { ok: false, error: `edges[${i}] needs from and to` };
    for (const [i, s] of sources.entries()) {
        if (isObj(s) && s.from === 'index') {
            // An index of tables by subject (./table-index.js): its manifest, and the mapping of each folder of tables.
            if (typeof s.path !== 'string' || !s.path.endsWith('.csv') || s.path.startsWith('/')) return { ok: false, error: `sources[${i}].path names the index's manifest (a .csv relative to the graph file)` };
            if (!Array.isArray(s.tables) || s.tables.some((t) => !isObj(t) || typeof t.path !== 'string' || (!mappings(t.nodes).length && !isObj(t.edges) && !isObj(t.history))))
                return { ok: false, error: `sources[${i}].tables lists { path, nodes | edges | history }: how the rows of the tables under each path are read` };
            continue;
        }
        if (isObj(s) && typeof s.from === 'string' && s.from) continue; // a host-provided source (e.g. `folder`)
        if (!isObj(s) || typeof s.path !== 'string' || !s.path) return { ok: false, error: `sources[${i}] needs a path` };
        if (s.path.startsWith('/')) return { ok: false, error: `sources[${i}].path must be relative to the graph file` };
        const maps = mappings(s.nodes);
        if (!maps.length && !isObj(s.edges) && !isObj(s.history)) return { ok: false, error: `sources[${i}] maps no nodes, no edges and no history` };
        if (isObj(s.history) && ((!s.history.id && !str(s.node)) || !s.history.at)) return { ok: false, error: `sources[${i}].history needs id and at fields (or the source's node in place of id)` };
        if (s.node !== undefined && (!str(s.node) || !isObj(s.history) || s.history.id)) return { ok: false, error: `sources[${i}].node names the one node its rows' history is of: a history with no id` };
        if (maps.some((m) => !isObj(m) || !m.id)) return { ok: false, error: `sources[${i}].nodes needs an id field` };
        if (isObj(s.edges) && (!s.edges.from || !s.edges.to)) return { ok: false, error: `sources[${i}].edges needs from and to fields` };
        if (isObj(s.edges) && s.edges.history !== undefined && (!isObj(s.edges.history) || !s.edges.history.at)) return { ok: false, error: `sources[${i}].edges.history needs an at field: each row is the edge's state at that time` };
        if (isObj(s.edges) && ['quantity', 'unit', 'at', 'until'].some((k) => s.edges[k] !== undefined && typeof s.edges[k] !== 'string')) return { ok: false, error: `sources[${i}].edges' quantity, unit, at and until name fields of a row` };
        if (isObj(s.edges) && (s.edges.quantity === undefined) !== (s.edges.unit === undefined)) return { ok: false, error: `sources[${i}].edges names a quantity with its unit: a number with no unit is not a flow` };
        if (DATABASE_FORMATS.includes(extOf(s.path)) && typeof s.query !== 'string') return { ok: false, error: `sources[${i}] is a database: it needs a query` };
        if (s.format !== undefined && !NAMED_FORMATS[s.format]) return { ok: false, error: `sources[${i}].format is ${Object.keys(NAMED_FORMATS).join(' or ')}, not "${s.format}"` };
        if (s.format !== undefined && s.path.endsWith('/')) return { ok: false, error: `sources[${i}].format is for one file, not a folder` };
    }
    if (raw.sameAs !== undefined && (!Array.isArray(raw.sameAs) || raw.sameAs.some((p) => typeof p !== 'string' || !p || p.startsWith('/') || !p.endsWith('/'))))
        return { ok: false, error: 'sameAs is a list of folders (relative to the graph file, ending in /) of identity relations' };
    if (raw.sameAsIndex !== undefined && (!Array.isArray(raw.sameAsIndex) || raw.sameAsIndex.some((p) => typeof p !== 'string' || p.startsWith('/') || !p.endsWith('.csv'))))
        return { ok: false, error: 'sameAsIndex is a list of cluster manifests (.csv files relative to the graph file)' };
    if (raw.view !== undefined && !isObj(raw.view)) return { ok: false, error: 'view must be an object' };
    const predictions = predictionsProblem(raw);
    if (predictions) return { ok: false, error: predictions };
    const spaces = spacesProblem(raw);
    if (spaces) return { ok: false, error: spaces };
    return { ok: true, graph: { ...raw, nodes, edges, sources } };
}

/** `dir` joined with a relative path, or null when it climbs above the root. */
export function resolvePath(dir, rel) {
    const segs = String(dir || '').split('/').filter(Boolean);
    for (const s of String(rel).split('/')) {
        if (s === '..') { if (!segs.length) return null; segs.pop(); }
        else if (s && s !== '.') segs.push(s);
    }
    return segs.join('/');
}
export const dirOf = (path) => String(path).split('/').slice(0, -1).join('/');

/** A field of a row: dotted names reach into nested objects; `=text` is the constant text. */
export function field(row, spec) {
    if (spec === undefined || spec === null) return undefined;
    if (typeof spec !== 'string') return undefined;
    if (spec.startsWith('=')) return spec.slice(1);
    if (Object.prototype.hasOwnProperty.call(row, spec)) return row[spec];
    let v = row;
    for (const k of spec.split('.')) { if (!isObj(v) && !Array.isArray(v)) return undefined; v = v[k]; }
    return v;
}

/** The rows of a source's bytes (text), by format. Throws with a reason when they cannot be read. */
export function rowsOf(path, text, at) {
    const ext = extOf(path);
    if (ext === '.jsonl' || ext === '.ndjson') {
        const rows = [];
        for (const [i, line] of text.split(/\r?\n/).entries()) {
            if (!line.trim()) continue;
            let v;
            try { v = JSON.parse(line); } catch { throw new Error(`line ${i + 1} is not JSON`); }
            if (isObj(v)) rows.push(v);
        }
        return rows;
    }
    if (ext === '.csv' || ext === '.tsv') {
        const { rows } = parseDelimited(text, ext === '.tsv' ? '\t' : ',');
        const [head, ...body] = rows.filter((r) => r.some((c) => c !== ''));
        if (!head) return [];
        return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
    }
    if (ext === '.json') {
        let v = JSON.parse(text);
        if (at) v = field(v, at);
        if (Array.isArray(v)) return v.filter(isObj);
        if (isObj(v)) return at ? Object.entries(v).map(([k, o]) => (isObj(o) ? { key: k, ...o } : { key: k, value: o })) : [v];
        throw new Error(at ? `${at} is not a list` : 'not a list of objects');
    }
    if (TEXT_FORMATS[ext]) return TEXT_FORMATS[ext](path, text);
    throw new Error(`${ext || 'this file'} is not a row format (${ROW_FORMATS.join(' ')}), and not a database with a query`);
}

/** A source's `nodes`: one mapping, or a list of them. */
function mappings(v) { return Array.isArray(v) ? v : isObj(v) ? [v] : []; }
const STATUS = ['success', 'failure', 'pending', 'unknown'];
export const NODE_STATUSES = STATUS;
const status = (v) => (STATUS.includes(str(v)) ? str(v) : undefined);

const FOLDER_MAX = 5000;
/** Files read at once from a host that answers each in a fraction of a second (a Drive door): reads overlap, parsing stays in order. */
export const READ_AHEAD = 16;
/** The nodes a search through an index source adds, at most (graph_search answers at most 50). */
export const SEARCH_NODES = 50;
const KEPT_MAX = 64 * 1024 * 1024;
/** `fn(file)` over `files`, `READ_AHEAD` at a time, the answers in the order of `files`. */
async function readAll(files, fn, width) {
    const out = new Array(files.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(width, files.length) }, async () => {
        while (next < files.length) { const i = next++; out[i] = await fn(files[i]).then((value) => ({ value }), (error) => ({ error })); }
    }));
    return out;
}
/** What a mapping keeps of a row as the node's `data`: all of it, none (`false`: a mail row says who wrote to whom, not who they are) or the named fields. */
function dataOf(row, keep) {
    if (keep === false) return undefined;
    if (Array.isArray(keep)) return Object.fromEntries(keep.filter((k) => typeof k === 'string' && row[k] !== undefined).map((k) => [k, row[k]]));
    return row;
}
const withPrefix = (prefix, v) => (v === undefined ? undefined : `${prefix ?? ''}${v}`);

/** The clusters of a graph's `sameAs` folders: every CSV in them is read (a file that cannot be read is a problem, not a stop). */
async function sameAsOf(folders, { base, read, list, problems, width }) {
    const rows = [];
    for (const rel of folders ?? []) {
        try {
            const dir = resolvePath(base, rel);
            if (dir === null) throw new Error('climbs out of the folder');
            if (!list) throw new Error('a sameAs folder is read where the host lists files');
            const files = (await list(dir)).filter((x) => x.toLowerCase().endsWith('.csv')).sort();
            for (const got of await readAll(files, read, width)) {
                if (got.error) throw got.error;
                if (got.value !== null && got.value !== undefined) for (const r of csvObjects(got.value)) rows.push(r);
            }
        } catch (e) { problems.push({ source: `sameAs: ${rel}`, error: e?.message ?? String(e) }); }
    }
    const { canonical, aliases, problems: bad } = sameAsClusters(rows);
    for (const error of bad) problems.push({ source: 'sameAs', error });
    return { canonical, aliases, rows };
}

/**
 * Resolve a definition into a graph: its own nodes/edges plus every source's rows, read now.
 *   graphPath   the definition's own path (sources resolve against its folder)
 *   read(path)  → Promise<string|null>   the text of a file (null when absent)
 *   query(path, sql) → Promise<object[]>  optional: rows of a database file; without it a database source is a problem
 *   extra       optional { [from]: () => Promise<{nodes, edges}> }  host-provided sources named by `from` (e.g. the
 *               workbench's `folder`: its devices, worlds and runs)
 *   focus       optional: the node the query is about; an `index` source reads only the rows about it and its aliases
 *   readRanges  optional: byte ranges of files (./table-index.js readIndexed); an `index` source needs it
 *   search      optional: the text of a search; an `index` source without a focus reads the entities whose labels
 *               hold its tokens (./table-index.js searchIndexed), at most SEARCH_NODES, and `searched` lists their
 *               ids in rank order
 * Returns { nodes, edges, problems: [{ source, error }], searched? }. An edge to an id that no source declares stays,
 * with a node marked `implicit: true` (labelled by its id); the resolver does not drop it.
 */
export async function resolveGraph(def, { graphPath = '', read: readFile, query, list: listFolder, extra, readAhead = READ_AHEAD, focus, readRanges, search } = {}) {
    // A file two sources name (a daily series is a node of its own and a file of its folder) is read once, while the
    // texts kept are under a bound; a folder is listed once, and every folder source's listing starts now.
    const kept = new Map();
    let keptBytes = 0;
    const read = !readFile ? readFile : async (path) => {
        if (kept.has(path)) return kept.get(path);
        const text = await readFile(path);
        if (typeof text === 'string' && keptBytes + text.length <= KEPT_MAX) { kept.set(path, text); keptBytes += text.length; }
        return text;
    };
    const listed = new Map();
    const list = !listFolder ? listFolder : (dir) => {
        if (!listed.has(dir)) listed.set(dir, Promise.resolve().then(() => listFolder(dir)));
        return listed.get(dir);
    };
    if (list) for (const s of def.sources ?? []) {
        const dir = !s.from && typeof s.path === 'string' && s.path.endsWith('/') ? resolvePath(dirOf(graphPath), s.path) : null;
        if (dir !== null) list(dir).catch(() => {});
    }
    // A node's observations are kept apart from the node, in one list each that grows by push: copying the list at each
    // row made a node of many rows quadratic.
    const histories = new Map();
    const nodes = new Map(), edges = [], problems = [], summaries = {}, keyed = new Map(), searched = [];
    const base = dirOf(graphPath);
    const identity = await sameAsOf(def.sameAs, { base, read, list, problems, width: readAhead });
    const canon = (id) => identity.canonical.get(id) ?? id;
    // The indexed clusters of `ids` join the identity read whole (each id is asked once): before any node is added.
    const asked = new Set(), joined = [];
    const widen = async (ids) => {
        const want = [...new Set(ids)].filter((id) => id && !asked.has(id));
        if (!def.sameAsIndex?.length || !want.length || !readRanges) return;
        for (const id of want) asked.add(id);
        for (const p of def.sameAsIndex) {
            const manifest = resolvePath(base, p);
            if (manifest === null) { problems.push({ source: `sameAsIndex: ${p}`, error: 'climbs out of the folder' }); continue; }
            const got = await readClusters(manifest, want, { read, readRanges });
            problems.push(...got.problems);
            const over = clusterRowsOver(identity, got.rows);
            for (const error of over.problems) problems.push({ source: `sameAsIndex: ${p}`, error });
            joined.push(...over.rows);
            if (got.summary.absent) continue;
            const s = (summaries[`sameAsIndex: ${p}`] ??= { ids: 0, rows: 0, reads: 0, bytes: 0 });
            for (const k of Object.keys(s)) s[k] += got.summary[k] ?? 0;
        }
        const merged = sameAsClusters([...identity.rows, ...joined]);
        identity.canonical = merged.canonical;
        identity.aliases = merged.aliases;
    };
    if (focus) await widen([focus]);
    const addNode = (n, source) => {
        const raw = str(n.id);
        if (!raw) return;
        const id = canon(raw);
        const cur = nodes.get(id);
        const aliases = identity.aliases.get(id);
        // An alias names a node the canonical id already holds (a record's `cik:` identifier): it adds its data and
        // history, and the node keeps its own label and kind.
        const held = raw !== id && cur && !cur.implicit;
        const next = {
            id,
            label: held ? cur.label : str(n.label) || cur?.label || id,
            kind: held ? cur.kind : str(n.kind) ?? cur?.kind ?? 'node',
            ...(str(n.path) ?? cur?.path ? { path: str(n.path) ?? cur.path } : {}),
            ...(status(n.status) ?? cur?.status ? { status: status(n.status) ?? cur.status } : {}),
            ...(cur?.data || n.data ? { data: { ...(cur?.data ?? {}), ...(isObj(n.data) ? n.data : {}) } } : {}),
            ...(source ?? cur?.source ? { source: cur?.source ?? source } : {}),
            ...(aliases ? { aliases } : {}),
        };
        nodes.set(id, next);
        if (Array.isArray(n.history) && n.history.length) {
            const held = histories.get(id);
            if (held) for (const o of n.history) held.push(o); else histories.set(id, n.history.slice());
        }
    };
    const addEdge = (e, source) => {
        const from = str(e.from) && canon(str(e.from)), to = str(e.to) && canon(str(e.to));
        if (!from || !to) return;
        // Two ids of one node (a record `identified-by` its CIK) are that node's aliases, not an edge from it to itself.
        if (from === to && str(e.from) !== str(e.to)) return;
        // A flow's edge carries its quantity with its unit and period (./statistics.js FLOW_EDGES).
        const flow = typeof e.quantity === 'number' && Number.isFinite(e.quantity) && str(e.unit) ? { quantity: e.quantity, unit: str(e.unit), ...(str(e.at) ? { at: str(e.at) } : {}), ...(str(e.until) ? { until: str(e.until) } : {}) } : {};
        const kind = str(e.kind) ?? 'relates-to', cls = relationClass(kind);
        edges.push({ from, to, kind, ...(cls ? { class: cls.class } : {}), ...(str(e.label) ? { label: str(e.label) } : {}), ...flow, ...(status(e.status) ? { status: status(e.status) } : {}), ...(isObj(e.data) ? { data: e.data } : {}), ...(Array.isArray(e.history) && e.history.length ? { history: mergeHistory(e.history) } : {}), ...(source ? { source } : {}) });
    };
    /** A source's rows as its nodes, histories and edges. */
    const mapRows = (rows, s, label) => {
        for (const row of rows) {
            for (const m of mappings(s.nodes)) {
                const id = str(field(row, m.id));
                if (id === undefined || id === '') continue;
                addNode({ id: withPrefix(m.prefix, id), label: str(field(row, m.label)), kind: str(field(row, m.kind)), path: m.path ? str(field(row, m.path)) : undefined, status: m.status ? field(row, m.status) : undefined, data: dataOf(row, m.data) }, label);
            }
            if (isObj(s.history)) {
                // A row is one observation of one node: `values` names the fields kept (all the others when absent).
                // A long table (a statistics values file, docs/statistics.md) names the value by a field: `name`
                // gives the value's name (the series), `value` its field, so one node holds every series about it.
                const m = s.history, id = m.id ? str(field(row, m.id)) : str(s.node);
                const numberOf = (v) => (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : v);
                const values = m.name
                    ? (str(field(row, m.name)) ? { [str(field(row, m.name))]: numberOf(field(row, m.value ?? 'value')) } : {})
                    : Object.fromEntries((Array.isArray(m.values) ? m.values : Object.keys(row).filter((k) => k !== m.id && k !== m.at)).map((k) => [k, numberOf(row[k])]));
                const o = id && observation({ at: field(row, m.at), values, reality: m.reality ? str(field(row, m.reality)) : undefined, ref: label, source: canon(withPrefix(m.prefix, id)) !== withPrefix(m.prefix, id) ? { subject: withPrefix(m.prefix, id) } : undefined });
                if (o) addNode({ id: withPrefix(m.prefix, id), history: [o] }, label);
            }
            if (isObj(s.edges)) {
                const m = s.edges;
                const e = { from: withPrefix(m.fromPrefix ?? m.prefix, str(field(row, m.from))), to: withPrefix(m.toPrefix ?? m.prefix, str(field(row, m.to))), kind: str(field(row, m.kind)), label: str(field(row, m.label)), status: m.status ? field(row, m.status) : undefined, data: row };
                if (m.quantity) {
                    const q = field(row, m.quantity);
                    Object.assign(e, { quantity: typeof q === 'string' && q !== '' ? Number(q) : q, unit: str(field(row, m.unit)), at: m.at ? str(field(row, m.at)) : undefined, until: m.until ? str(field(row, m.until)) : undefined });
                }
                if (!isObj(m.history)) addEdge(e, label);
                else {
                    // A row is one observation of an edge (a relation's state at one time): the rows of one edge,
                    // by its ends, its kind and its `key` fields, are one edge whose data is its newest row.
                    const h = m.history, numberOf = (v) => (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : v);
                    const evidence = h.source ? str(field(row, h.source)) : undefined;
                    const o = observation({ at: field(row, h.at), values: Object.fromEntries((h.values ?? []).map((k) => [k, numberOf(row[k])])), ref: label, source: evidence ? { evidence } : undefined });
                    const id = [e.from, e.to, e.kind, ...[].concat(m.key ?? []).map((k) => str(field(row, k)) ?? '')].join('\u0001');
                    const held = keyed.get(id) ?? keyed.set(id, { e, source: label, history: [], newest: '' }).get(id);
                    if (o) held.history.push(o);
                    if (o && o.at >= held.newest) { held.e = e; held.newest = o.at; }
                }
            }
        }
    };
    for (const n of def.nodes ?? []) addNode(n);
    for (const e of def.edges ?? []) addEdge(e);
    for (const s of def.sources ?? []) {
        const label = s.from ?? s.path;
        try {
            let rows;
            if (s.from === 'index') {
                // An index of tables by subject (./table-index.js): only the rows about the focus node and its aliases
                // are read, each mapped by the `tables` entry whose path its table is under.
                if (!focus && !search) { summaries[`index: ${s.path}`] = { focus: null, note: 'an index source answers a query about one node, or a search' }; continue; }
                if (!readRanges) throw new Error('an index source is read where the host reads byte ranges of files');
                const manifest = resolvePath(base, s.path);
                if (manifest === null) throw new Error('climbs out of the folder');
                if (!focus) {
                    // A search: the entities its tokens name, one node each id of one thing (the same-as clusters),
                    // ranked again once the aliases are one.
                    const got = await searchIndexed(manifest, search, { read, readRanges });
                    problems.push(...got.problems);
                    await widen(got.hits.map((h) => h.id));
                    const merged = new Map();
                    for (const h of got.hits) {
                        const id = canon(h.id), m = merged.get(id);
                        if (!m) { merged.set(id, { ...h, id, datasets: [...h.datasets] }); continue; }
                        if (h.matched > m.matched || (h.matched === m.matched && (h.exact > m.exact || (h.exact === m.exact && h.whole && !m.whole)))) Object.assign(m, { label: h.label, type: h.type, matched: h.matched, exact: h.exact, whole: h.whole });
                        m.degree += h.degree;
                        for (const d of h.datasets) if (!m.datasets.includes(d)) m.datasets.push(d);
                    }
                    const ranked = rankHits([...merged.values()]).slice(0, SEARCH_NODES);
                    for (const h of ranked) addNode({ id: h.id, label: h.label, kind: h.type || undefined, data: { matched: h.matched, degree: h.degree, datasets: h.datasets } }, label);
                    searched.push(...ranked.map((h) => h.id));
                    summaries[`index: ${s.path}`] = { search, ...got.summary, nodes: ranked.length };
                    continue;
                }
                const id = canon(focus), keys = [id, ...(identity.aliases.get(id) ?? [])];
                const got = await readIndexed(manifest, keys, { read, readRanges, table: (p) => resolvePath(base, `${s.root ?? ''}${p}`), ...(s.maxBytes ? { maxBytes: s.maxBytes } : {}) });
                problems.push(...got.problems);
                summaries[`index: ${s.path}`] = { focus: id, keys, ...got.summary };
                for (const t of got.tables) {
                    // A flow history table (one row an edge, its periods in `series`) is read as flow rows, one a period.
                    const sub = (s.tables ?? []).find((x) => t.path.startsWith(x.path)) ?? (t.kind === 'flow-history' ? { edges: FLOW_EDGES } : null);
                    if (sub) mapRows(t.kind === 'flow-history' ? rowsOf(t.path, t.text).flatMap(flowRowsOfHistory) : rowsOf(t.path, t.text), sub, t.path);
                }
                // Every dataset of the index that names the node, with its rows and the newest values, whatever the bounds on the rows
                // read. After the rows: a record under an alias names the node, and a node made first would keep the id for its label.
                if (got.datasets.length) addNode({ id, data: { datasets: got.datasets } }, label);
                continue;
            }
            if (s.from) {
                const fn = extra?.[s.from];
                if (!fn) throw new Error(`no source named ${s.from} here`);
                const g = await fn(s, { graphPath, read, list });
                for (const p of g.problems ?? []) problems.push({ source: p.path ? `${label}: ${p.path}` : label, error: p.error });
                // A source that summarises a whole file (a simulation run's forecast errors) keeps its own
                // statement beside the nodes: it is about the file, not about one node.
                if (g.summary) summaries[s.path ? `${s.from}: ${s.path}` : label] = g.summary;
                for (const n of g.nodes ?? []) addNode(n, label);
                for (const e of g.edges ?? []) addEdge(e, label);
                continue;
            }
            const path = resolvePath(base, s.path);
            if (path === null) throw new Error('climbs out of the folder');
            if (s.path.endsWith('/')) {
                // A folder: every file of a readable format in it (a mailbox's .eml files, an address book, a wiki).
                if (!list) throw new Error('a folder source is read where the host lists files');
                const files = (await list(path)).filter((f) => ROW_FORMATS.includes(extOf(f)) && (!s.ext || [].concat(s.ext).includes(extOf(f)))).sort().slice(0, FOLDER_MAX);
                rows = [];
                // A slice of files is read at once, then parsed in order; the texts of a slice are dropped before the next.
                for (let at = 0; at < files.length; at += readAhead * 4) {
                    const slice = files.slice(at, at + readAhead * 4), got = await readAll(slice, read, readAhead);
                    for (const [i, f] of slice.entries()) {
                        try {
                            if (got[i].error) throw got[i].error;
                            const text = got[i].value;
                            // push one by one: a spread of a 16 000-row file is an argument list of that size.
                            if (text !== null && text !== undefined) for (const r of rowsOf(f, text, s.at)) rows.push(r);
                        } catch (e) { problems.push({ source: `${label}${f.slice(path.length + 1)}`, error: e?.message ?? String(e) }); }
                    }
                }
            } else if (DATABASE_FORMATS.includes(extOf(path))) {
                if (!query) throw new Error('a database source is read where a database reader runs (the workbench data engine, the local host)');
                rows = await query(path, s.query);
            } else {
                const text = await read(path);
                if (text === null || text === undefined) throw new Error('no such file');
                rows = s.format ? NAMED_FORMATS[s.format](path, text) : rowsOf(path, text, s.at);
            }
            mapRows(rows, s, label);
        } catch (e) {
            problems.push({ source: label, error: e?.message ?? String(e) });
        }
    }
    for (const { e, source, history } of keyed.values()) addEdge({ ...e, history }, source);
    // A node's state over time (./node-history.js): every substrate's observations of it, as one list, sorted once
    // every source is read (sorting it on each row made a 16 000-row series take 20 s).
    for (const [id, h] of histories) nodes.get(id).history = mergeHistory(h);
    for (const e of edges)
        for (const id of [e.from, e.to])
            if (!nodes.has(id)) nodes.set(id, { id, label: id, kind: 'node', implicit: true, ...(identity.aliases.get(id) ? { aliases: identity.aliases.get(id) } : {}) });
    return { nodes: [...nodes.values()], edges, problems, ...(Object.keys(summaries).length ? { summaries } : {}), ...(search !== undefined ? { searched } : {}) };
}

/** The longest control chain a directed walk follows. */
const MAX_CHAIN = 25;

/**
 * Query a resolved graph: a focus node's neighbourhood within `depth` hops (1–3), kind and edge-kind filters, a text
 * filter on label/id, and a node cap that keeps the focus and the best-connected nodes. Returns { nodes, edges, total,
 * truncated, flows? } (`flows`: the focus node's flow edges summed by period, ./statistics.js flowTotals).
 */
export function queryGraph(graph, { node, depth, kinds, edgeKinds, edgeClass, direction, q, maxNodes, allowedScopes } = {}) {
    let nodes = graph.nodes, edges = graph.edges;
    if (allowedScopes !== undefined && allowedScopes !== null) {
        const allow = new Set(normalizeAllowedScopes(allowedScopes));
        const nodeAllowed = (n) => {
            const s = n?.data?.scope ?? n?.scope;
            return s === undefined ? allow.has('public_and_platform') : isValidDataScope(s) && allow.has(s);
        };
        nodes = nodes.filter(nodeAllowed);
        const keptForScope = new Set(nodes.map((n) => n.id));
        edges = edges.filter((e) => {
            if (!keptForScope.has(e.from) || !keptForScope.has(e.to)) return false;
            const s = e?.data?.scope ?? e?.scope;
            return s === undefined ? true : isValidDataScope(s) && allow.has(s);
        });
    }
    // A focus named by an alias is the node its cluster is: `sec:cik:0000320193` asks for Apple's node.
    if (node && !nodes.some((n) => n.id === node)) node = nodes.find((n) => n.aliases?.includes(node))?.id ?? node;
    // A class keeps only the edges of that class (./relations.js RELATION_CLASSES). With a focus node, a directed class
    // (control, holding) is walked toward its head by default (`up`: the controllers of the node, all the way up the
    // chain), `down` away from it (what the node controls), `both` as an undirected neighbourhood.
    const classes = [].concat(edgeClass ?? []).filter(Boolean);
    const walk = classes.length && node && !direction && classes.every((c) => c === 'control' || c === 'holding') ? 'up' : direction ?? 'both';
    if (classes.length) {
        const keep = new Set(classes);
        edges = edges.filter((e) => keep.has(e.class));
        const touched = new Set(edges.flatMap((e) => [e.from, e.to]));
        nodes = nodes.filter((n) => touched.has(n.id) || n.id === node);
    }
    if (edgeKinds?.length) {
        const keep = new Set(edgeKinds);
        edges = edges.filter((e) => keep.has(e.kind));
        const touched = new Set(edges.flatMap((e) => [e.from, e.to]));
        nodes = nodes.filter((n) => touched.has(n.id) || n.id === node);
    }
    if (kinds?.length) { const keep = new Set(kinds); nodes = nodes.filter((n) => keep.has(n.kind) || n.id === node); }
    if (q?.trim()) {
        const t = q.trim().toLowerCase();
        nodes = nodes.filter((n) => n.id === node || n.label.toLowerCase().includes(t) || n.id.toLowerCase().includes(t));
    }
    let ids = new Set(nodes.map((n) => n.id));
    if (node) {
        if (!graph.nodes.some((n) => n.id === node)) ids = new Set();
        else {
            const directed = walk === 'up' || walk === 'down';
            const d = directed ? Math.max(1, Math.min(MAX_CHAIN, Math.floor(depth ?? MAX_CHAIN))) : Math.max(1, Math.min(3, Math.floor(depth ?? 1)));
            const reach = new Set([node]);
            let frontier = new Set([node]);
            for (let i = 0; i < d && frontier.size; i++) {
                const next = new Set();
                for (const e of edges) {
                    if (!ids.has(e.from) || !ids.has(e.to)) continue;
                    // [controlled end, head end] of the edge; a class with no head (or both ends) is read both ways.
                    const head = relationClass(e.kind)?.head;
                    const [low, high] = head === 'object' ? [e.from, e.to] : head === 'subject' ? [e.to, e.from] : [null, null];
                    const toward = (from, to) => frontier.has(from) && !reach.has(to) && (next.add(to), reach.add(to));
                    if (directed && low !== null) { if (walk === 'up') toward(low, high); else toward(high, low); }
                    else if (!directed) { toward(e.from, e.to); toward(e.to, e.from); }
                }
                frontier = next;
            }
            ids = new Set([...ids].filter((id) => reach.has(id)));
        }
    }
    const total = ids.size;
    let kept = graph.nodes.filter((n) => ids.has(n.id));
    const cap = maxNodes && maxNodes > 0 ? Math.floor(maxNodes) : Infinity;
    if (kept.length > cap) {
        const degree = new Map();
        for (const e of edges) if (ids.has(e.from) && ids.has(e.to)) {
            degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
            degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
        }
        kept = [...kept]
            .sort((a, b) => Number(b.id === node) - Number(a.id === node) || (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || a.id.localeCompare(b.id))
            .slice(0, cap);
    }
    const keptIds = new Set(kept.map((n) => n.id));
    // The focus node's flows summed by period, over every flow edge of it (not only the kept ones).
    const flows = node && ids.size ? flowTotals(edges, node) : [];
    return { nodes: kept, edges: edges.filter((e) => keptIds.has(e.from) && keptIds.has(e.to)), total, truncated: kept.length < total, ...(flows.length ? { flows } : {}) };
}

/**
 * Search-to-focus: an index source's hits first, in their rank (`graph.searched`), then the nodes whose label or id
 * contains the text, prefix matches first.
 */
export function searchGraph(graph, text, limit = 12) {
    const t = String(text ?? '').trim().toLowerCase();
    if (!t) return [];
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const ranked = (graph.searched ?? []).map((id) => byId.get(id)).filter(Boolean), seen = new Set(ranked.map((n) => n.id));
    const found = graph.nodes
        .filter((n) => !seen.has(n.id) && (n.label.toLowerCase().includes(t) || n.id.toLowerCase().includes(t)))
        .sort((a, b) => Number(b.label.toLowerCase().startsWith(t)) - Number(a.label.toLowerCase().startsWith(t)) || a.label.localeCompare(b.label));
    return [...ranked, ...found].slice(0, limit);
}

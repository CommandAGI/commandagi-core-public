/**
 * Sanctions exposure (docs/statistics.md § sanctions exposure): from one node, the sanctioned entities it reaches
 * through control and holding edges, and the flows that touch them. Every step of an answer carries its reason (the
 * relation's predicate, class, table and evidence, its dates), and the last step is the list entry (its list, issuer,
 * programmes, listing and delisting dates). What could not be read, and what the lists could not join, is stated in
 * the answer, never guessed. Pure: the caller reads the files.
 *
 * The walk is monotone: `up` goes from a node to what controls or holds it (a sanctioned parent or owner), `down` from
 * a node to what it controls or holds (a sanctioned subsidiary or position). A path never turns, so a sibling (up to a
 * parent, then down to its other child) is not reached. Association, role, containment and identity edges are never
 * walked; one company across its ids is one node by the same-as clusters (./graphs.js), not by an edge.
 */
import { relationClass } from './relations.js';
import { SANCTION_LISTS, sanctionFiles } from './sanctions.js';
import { csvObjects } from './statistics.js';

/** The classes an exposure walks. */
export const EXPOSURE_CLASSES = Object.freeze(['control', 'holding']);
/** `depth` counts the steps of a path with its last one, the entry: 2 is a parent's listing. */
export const EXPOSURE_DEPTH = 3;
export const EXPOSURE_MAX_DEPTH = 8;
/** At most this many nodes are walked; the rest are named in `cut`. */
export const EXPOSURE_MAX_NODES = 200;
/** Neighbourhoods read at once. */
const IN_FLIGHT = 8;

/**
 * The lists' rule nodes and `sanctioned-by` edges, read through `read(path)` (a path relative to the graph's folder:
 * the Drive's root for world-model.graph.json). A list whose files cannot be read is a problem: its entries are unknown.
 * → { bySubject: Map<id, edge rows>, lists: [{ list, issuer, entries, joined, unjoined, noIds }], problems }.
 */
export async function sanctionsOf(read, lists = Object.keys(SANCTION_LISTS)) {
    const bySubject = new Map(), out = [], problems = [];
    await Promise.all(lists.map(async (list) => {
        const f = sanctionFiles(list);
        const [rule, edges] = await Promise.all([f.list, f.edges].map((p) => Promise.resolve(read(p)).catch((e) => ({ error: e?.message ?? String(e) }))));
        if (typeof edges !== 'string') { problems.push({ source: f.edges, error: edges?.error ?? 'no such file' }); return; }
        const r = typeof rule === 'string' ? csvObjects(rule)[0] ?? {} : {};
        const n = (v) => (v === undefined || v === '' ? null : Number(v));
        out.push({ list, issuer: r.issuer ?? SANCTION_LISTS[list]?.issuer ?? '', entries: n(r.entries), joined: n(r.joined), unjoined: n(r.unjoined), noIds: n(r.no_ids) });
        // An entry joins its entity by `via` (an LEI, an IMO number); the subject is that id's node, or the record that
        // lists it. Both name it, so a node named by either finds the entry.
        for (const row of csvObjects(edges))
            for (const id of new Set([row.subject, row.via].filter(Boolean))) (bySubject.get(id) ?? bySubject.set(id, []).get(id)).push(row);
    }));
    out.sort((a, b) => a.list.localeCompare(b.list));
    return { bySubject, lists: out, problems };
}

const isDay = (v) => /^\d{4}-\d{2}-\d{2}/.test(String(v ?? ''));
const day = (v) => (isDay(v) ? String(v).slice(0, 10) : '');

/** A relation edge as one step of a path, walked from `at` to `next`. */
function stepOf(e, at, next, walk) {
    const d = e.data ?? {};
    // An edge read with its history (a 13F holding, an insider's quarters) is observed through its newest row; that
    // row's `valid_to` is when it was last seen, not an end. An edge without history ends at its own `valid_to`.
    const observed = e.history?.length ? day(e.history.at(-1)?.at) : '';
    return {
        from: at, to: next, walk, edge: { from: e.from, to: e.to, kind: e.kind, class: relationClass(e.kind)?.class ?? null },
        valid_from: day(d.valid_from), valid_to: observed ? '' : day(d.valid_to), ...(observed ? { observed_through: observed } : {}),
        evidence: String(d.evidence ?? ''), source: e.source ?? '',
    };
}

/** The window in which every step of a path and its entry held at once, and what closes it. */
function windowOf(steps, entry) {
    let from = '', until = '', endedBy = null;
    for (const s of [...steps.map((s) => ({ from: s.valid_from, to: s.valid_to, by: `${s.edge.from} ${s.edge.kind} ${s.edge.to}` })), { from: entry.listed, to: entry.delisted, by: `delisted from ${entry.list} (${entry.entry})` }]) {
        if (s.from && s.from > from) from = s.from;
        if (s.to && (!until || s.to < until)) { until = s.to; endedBy = s.by; }
    }
    return { from, until, ...(endedBy ? { endedBy } : {}), ...(from && until && from > until ? { never: 'its steps never held at one time' } : {}) };
}

/**
 * The exposure of `node`.
 *   around(id)  → the resolved graph about one node ({ nodes, edges, problems }): resolveGraph with that focus over an
 *               index, or the one graph resolved whole
 *   sanctions   sanctionsOf's answer
 *   depth       the steps of a path with its entry (1: the node's own listing; 2: a parent's), at most EXPOSURE_MAX_DEPTH
 *   direction   up, down or both (the default)
 *   at          a day: each exposure says whether it held then (`holds`)
 * → { node, label, exposed, exposures: [{ entity, label, depth, walk, path, entry, window, holds?, flows }],
 *     unknown: [{ node, reason }], cut: [{ node, reason }], walked: { nodes, reads }, lists, notWalked }
 */
export async function exposure(node, { around, sanctions, depth = EXPOSURE_DEPTH, direction = 'both', at, maxNodes = EXPOSURE_MAX_NODES } = {}) {
    const d = Math.max(1, Math.min(EXPOSURE_MAX_DEPTH, Math.floor(Number(depth) || EXPOSURE_DEPTH)));
    const walks = direction === 'up' || direction === 'down' ? [direction] : ['up', 'down'];
    const unknown = [], cut = [], notWalked = {};
    const read = new Map(), said = new Set();
    let reads = 0;
    const graphOf = (id) => {
        if (!read.has(id)) {
            reads++;
            read.set(id, Promise.resolve().then(() => around(id)).then(
                // A problem of the whole graph (a same-as conflict) comes back with every node: it is said once.
                (g) => { for (const p of g.problems ?? []) { const reason = `${p.source}: ${p.error}`; if (!said.has(reason)) { said.add(reason); unknown.push({ node: id, reason }); } } return g; },
                (e) => { unknown.push({ node: id, reason: `its relations could not be read: ${e?.message ?? String(e)}` }); return null; },
            ));
        }
        return read.get(id);
    };
    const nodeIn = (g, id) => g?.nodes.find((n) => n.id === id || n.aliases?.includes(id)) ?? null;
    const pool = async (ids) => {
        const out = new Map();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, ids.length) }, async () => {
            while (next < ids.length) { const id = ids[next++]; out.set(id, await graphOf(id)); }
        }));
        return out;
    };

    const first = await graphOf(node);
    const self = nodeIn(first, node);
    const start = self?.id ?? node;
    if (!self) unknown.push({ node, reason: 'no source names this node' });

    // Each reached node: the path that reached it first (the shortest), its ids (the node's and its aliases).
    const reached = new Map([[start, { path: [], walk: null, ids: new Set([start, node, ...(self?.aliases ?? [])]) }]]);
    const unclassed = new Set(), skipped = new Set();
    for (const walk of walks) {
        const seen = new Set([start]);
        let frontier = [start];
        for (let step = 1; step < d && frontier.length; step++) {
            const graphs = await pool(frontier);
            const next = [];
            for (const at of frontier) {
                const g = graphs.get(at);
                if (!g) continue;
                const here = nodeIn(g, at), mine = new Set([at, here?.id, ...(here?.aliases ?? [])].filter(Boolean));
                for (const r of mine) reached.get(at).ids.add(r);
                for (const e of g.edges) {
                    if (!mine.has(e.from) && !mine.has(e.to)) continue;
                    const cls = relationClass(e.kind);
                    if (!cls) { if (!unclassed.has(e.kind)) { unclassed.add(e.kind); unknown.push({ node: at, reason: `the predicate ${e.kind} is in no relation class: its edges are not walked` }); } continue; }
                    if (!EXPOSURE_CLASSES.includes(cls.class)) { skipped.add(`${cls.class}\u0000${e.from}\u0000${e.kind}\u0000${e.to}`); continue; }
                    // [the controlled or held end, the end that controls or holds]
                    const [low, high] = cls.head === 'object' ? [e.from, e.to] : [e.to, e.from];
                    const to = walk === 'up' ? (mine.has(low) ? high : null) : (mine.has(high) ? low : null);
                    // A node the other walk reached (a cycle of control) keeps that walk's path.
                    if (!to || mine.has(to) || seen.has(to) || reached.has(to)) continue;
                    seen.add(to);
                    if (reached.size >= maxNodes) { cut.push({ node: to, reason: `the walk holds ${maxNodes} nodes (maxNodes)` }); continue; }
                    reached.set(to, { path: [...reached.get(at).path, stepOf(e, at, to, walk)], walk, ids: new Set([to]) });
                    next.push(to);
                }
            }
            frontier = next;
        }
        for (const id of frontier) if (d > 1) cut.push({ node: id, reason: `depth ${d} reached: its ${walk === 'up' ? 'controllers and holders' : 'subsidiaries and holdings'} are not read` });
    }

    // Each reached node's entries: by its id, its aliases and the ids that name it in an entry (`via`).
    const exposures = [];
    for (const [id, r] of reached) {
        const rows = new Map();
        for (const x of r.ids) for (const row of sanctions.bySubject.get(x) ?? []) rows.set(`${row.list}\u0000${row.entry}`, row);
        for (const row of rows.values()) {
            const issuer = sanctions.lists.find((l) => l.list === row.list)?.issuer ?? '';
            const entry = {
                entity: id, kind: 'sanctioned-by', class: relationClass('sanctioned-by')?.class ?? 'association', list: row.list, issuer, entry: row.entry, name: row.name ?? '',
                programmes: row.kind ?? '', listed: day(row.valid_from), delisted: day(row.valid_to), via: row.via ?? '', evidence: row.evidence ?? '', source: row.source ?? '',
                file: sanctionFiles(row.list).edges,
            };
            const window = windowOf(r.path, entry);
            const holds = at ? !window.never && (!window.from || window.from <= at) && (!window.until || at < window.until) : undefined;
            exposures.push({ entity: id, depth: r.path.length + 1, walk: r.walk, path: r.path, entry, window, ...(holds !== undefined ? { holds } : {}) });
        }
    }
    // The flows that touch each listed entity: the flow edges of its neighbourhood (a quantity with a unit and a period).
    const flowGraphs = await pool([...new Set(exposures.map((x) => x.entity))]);
    for (const x of exposures) {
        const g = flowGraphs.get(x.entity), ids = reached.get(x.entity).ids;
        x.flows = (g?.edges ?? []).filter((e) => typeof e.quantity === 'number' && (ids.has(e.from) || ids.has(e.to)))
            .map((e) => ({ from: e.from, to: e.to, kind: e.kind, quantity: e.quantity, unit: e.unit, ...(e.at ? { at: e.at } : {}), ...(e.until ? { until: e.until } : {}), evidence: String(e.data?.evidence ?? ''), source: e.source ?? '' }));
        const n = nodeIn(g, x.entity);
        if (n && n.label !== n.id) x.label = n.label;
    }
    for (const k of skipped) { const c = k.split('\u0000')[0]; notWalked[c] = (notWalked[c] ?? 0) + 1; }
    exposures.sort((a, b) => a.depth - b.depth || a.entity.localeCompare(b.entity) || a.entry.entry.localeCompare(b.entry.entry));
    for (const p of sanctions.problems) unknown.push({ node: null, reason: `${p.source}: ${p.error}: that list's entries are unknown` });
    const lists = sanctions.lists.map((l) => ({
        ...l,
        note: l.unjoined === null ? 'how many of its entries no id joined is not recorded'
            : `${l.unjoined} of its ${l.entries} entries name no id here (${l.noIds} give none): an entity named only by one of them is not found`,
    }));
    return {
        node: start, ...(self && self.label !== self.id ? { label: self.label } : {}), exposed: exposures.length > 0, exposures,
        unknown, cut, walked: { nodes: reached.size, reads, depth: d, walks }, notWalked, lists,
    };
}

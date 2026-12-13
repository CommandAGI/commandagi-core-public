/**
 * THE UNIVERSAL GRAPH's edges (docs/graph.md): how every file relates to every other, from what the files already say.
 * A node is a file (its path in its drive, or an address in another); an edge is `{ from, to, kind }`, read from the
 * one file that says it. State is files: the graph is a cache rebuilt from them (the account's search index object
 * keeps each file's edges beside its words and its vector, and writes them again each time it indexes the file).
 *
 * Each format is read by its own grammar, never by keyword guessing (AGENTS.md § code): a `.tsx` document by the
 * JSX reader its write-back uses (sucrase's tokenizer, handed in as `code` so this module stays pure and free of
 * dependencies), markdown by `markdown.js`, a `.graph.json` by `graphs.js`, a relationships table by
 * `relationships.js`, a run by JSON. An attribute computed at run time names nothing here: a `.tsx` is not run.
 *
 *   kind               from → to                                   read from
 *   placed-in          a device definition, a placed file or an    a `<unit device>` of a world.tsx or a .3d.tsx; a
 *                      item's design → the world or 3D document    .3d.tsx's `<externalPart path|fileName>`, `<item ref>`
 *                      that places it
 *   defined-by         a world → what defines it or its units       `<world from model>`, `<unit release calibration>`
 *   run-of             a run → the file it is of                    a run's run.json `of`
 *   imports            a code file → a file it imports              `import … from "./x.tsx"`, `export … from`, `import()`,
 *                                                                    a .3d.tsx's code part `<code source>`
 *   links-to           a markdown file → a file it links or shows   `[…](../x.md)`, `![…](a.png)`, an address
 *   refers-to          a .graph.json → a file its nodes, sources    `nodes[].path`, `sources[].path|run`, `sameAs[]`
 *                      or identity lists name
 *   related-as:<role>  a company → its brand, books, people …;      `<Brand file>`, `<Books journal>`, `<People folder>` …;
 *                      a relationships table → a row's card;        a row's `card` with each of its `roles`;
 *                      a graph node's file → another's;              a `.graph.json` edge between two nodes with paths;
 *                      a logistics plan → its BOMs' designs, its     `<bom ref>`, `<route supplier>`, `<stock from>`;
 *                      suppliers and an earlier plan; a part → the   an `engineering` attribute's offers' `supplier`, `via`
 *                      suppliers its offers name
 *   flow:<kind>        an entity → an entity, weighted: how much       a flow table's rows, `flows/<kind>/<dataset>.csv`
 *                      moved or is owed in a period (trade, energy,  (statistics.js FLOW_COLUMNS); its ends are the
 *                      banking …), with its quantity, unit, period    same-as ids (iso3:USA, bea_io:…), not files
 */
import { parseMarkdown, linkKind } from './markdown.js';
import { parseGraphDefinition } from './graphs.js';
import { readRelationships } from './relationships.js';
import { csvObjects, FLOW_KINDS, FLOW_PARTS, isFlowUnit } from './statistics.js';
import { num } from './sources/text.js';
import { researchProfileProblems, PROFILE_SECTIONS } from './research-profiles.js';
import { dataSourceOf, dataSourceRefs } from './data-sources.js';
import { isAddress, parseAddress } from './addresses.js';

/** The kinds of edge; `related-as:<role>` is a family, one kind a role. */
export const EDGE_KINDS = Object.freeze(['placed-in', 'defined-by', 'run-of', 'imports', 'links-to', 'refers-to', 'related-as', 'flow']);
export const RELATED_AS = 'related-as:';
export const FLOW = 'flow:';
/** The family of a kind: `related-as:brand` → `related-as`, `flow:trade` → `flow`; the others are their own. */
export const edgeFamily = kind => {
    const k = String(kind ?? '');
    return k.startsWith(RELATED_AS) ? 'related-as' : k.startsWith(FLOW) ? 'flow' : k;
};
export const isEdgeKind = kind => {
    const family = edgeFamily(kind);
    if (family === 'flow')
        return FLOW_KINDS.includes(String(kind).slice(FLOW.length));
    return EDGE_KINDS.includes(family) && (family !== 'related-as' || String(kind).length > RELATED_AS.length);
};
/**
 * An entity a flow names (`iso3:USA`, `bea_io:summary:industry:311FT`, `lei:…`): a namespaced id, no file. A path of a
 * drive has a slash, or no scheme before its colon; an address has `://`.
 */
export const isEntityId = id => /^[a-z][a-z0-9_-]*:[^\s/]+$/i.test(String(id ?? ''));
/** The edges one file says at most: a file of more names (a table of 50 000 cards) gives its first. */
export const MAX_FILE_EDGES = 2000;

const isFileAddress = value => {
    if (!isAddress(value)) return false;
    try { parseAddress(value); return true; } catch { return false; }
};
const dirOf = path => String(path ?? '').split('/').slice(0, -1).join('/');
const nameOf = path => String(path ?? '').split('/').pop() ?? '';

/**
 * Where a ref of the file at `from` (its path in its drive) leads: a path in the drive (a folder's ends in "/"), an
 * address in another drive, or null (it climbs above the drive's root, or names nothing). `home`: the drive's own
 * address (`cloud://home/<account>`), so an address into it is its path. A ref is relative to the file's folder; one
 * that starts with "/" is from the drive's root.
 */
export function refTarget(from, ref, { home = null } = {}) {
    if (typeof ref !== 'string' || !ref.trim())
        return null;
    let r = ref.trim();
    if (isFileAddress(r)) {
        const root = home ? (String(home).endsWith('://') ? String(home) : `${String(home).replace(/\/+$/, '')}/`) : null;
        if (!root || !r.startsWith(root))
            return { address: r };
        r = `/${r.slice(root.length)}`;
    } else if (isAddress(r)) return null;
    const folder = r.endsWith('/');
    const out = r.startsWith('/') ? [] : dirOf(from).split('/').filter(Boolean);
    for (const seg of r.split('/')) {
        if (!seg || seg === '.')
            continue;
        if (seg === '..') {
            if (!out.length)
                return null;
            out.pop();
        }
        else
            out.push(seg);
    }
    if (!out.length)
        return null;
    return { path: out.join('/') + (folder ? '/' : '') };
}
/** A target as a node's key: its path, or its address. */
const keyOf = t => t?.path ?? t?.address ?? null;

/** Which format a file is, by its name: what decides how its edges are read. */
export function edgeFormat(path) {
    const name = nameOf(path).toLowerCase();
    if (name === 'world.tsx')
        return 'world';
    if (name.endsWith('.3d.tsx'))
        return 'design';
    if (name.endsWith('.company.tsx'))
        return 'company';
    if (/\.logistics\.(tsx|ts|jsx|js)$/.test(name))
        return 'logistics';
    if (name === 'run.json')
        return 'run';
    if (name === 'profile.json')
        return 'profile';
    if (name.endsWith('.source.json'))
        return 'data-source';
    if (name === 'relationships.csv')
        return 'relationships';
    if (name.endsWith('.graph.json'))
        return 'graph';
    if (name.endsWith('.md') || name.endsWith('.markdown'))
        return 'markdown';
    if (flowFileKind(path))
        return 'flow';
    if (/\.(tsx|ts|jsx|js|mjs|cjs)$/.test(name))
        return 'code';
    return null;
}
/** A research profile is identified by both its filename and its evidence-bearing schema, never by a JSON name alone. */
export function researchProfileOf(path, text) {
    if (nameOf(path).toLowerCase() !== 'profile.json' || typeof text !== 'string') return null;
    try {
        const profile = JSON.parse(text);
        return researchProfileProblems(profile).length ? null : profile;
    } catch { return null; }
}

/** Explicit refs name files, not websites, email addresses, anchors or JSON-schema fragment ids. */
const profileFileRef = value => typeof value === 'string' && value.trim() && !value.trim().startsWith('#')
    && !/^[^/\s@]+@[^/\s@]+$/.test(value.trim()) && (!/^[a-z][a-z0-9+.-]*:/i.test(value.trim()) || isFileAddress(value.trim()));
const PROFILE_REF_KEYS = new Set(['ref', 'file_ref', 'profile_ref', 'organization_ref', 'person_ref', 'company_ref', 'community_ref']);

/**
 * The flow kind of a flow table, `flows/<kind>/<dataset>.csv` or one of its parts (`<dataset>.part-0002.csv`), at any
 * depth of the drive; else null. A run beside the flows (`flows/<kind>/runs/…`) is no flow table.
 */
export function flowFileKind(path) {
    const m = /(?:^|\/)flows\/([a-z-]+)\/[^/]+\.csv$/i.exec(String(path ?? ''));
    return m && FLOW_KINDS.includes(m[1]) ? m[1] : null;
}
/** Whether a file may say edges: what the index asks before it reads one for its edges. */
export const saysEdges = path => edgeFormat(path) !== null;
const isCode = path => /\.(tsx|ts|jsx|js|mjs|cjs)$/i.test(nameOf(path));

/**
 * A company's elements and the attributes that name its files, with the role each names (the company format's refs:
 * company.js validateCompany reads the same fields from the declared document).
 */
const COMPANY_REFS = Object.freeze({
    Company: { files: 'files', relationships: 'relationships', dashboard: 'dashboard' },
    Books: { journal: 'books' },
    CapTable: { ocf: 'cap-table' },
    People: { folder: 'people' },
    Calendar: { folder: 'calendar' },
    Matters: { folder: 'matters' },
    Policy: { file: 'policy' },
    Registration: { file: 'registration' },
    Brand: { file: 'brand' },
    Deal: { owner: 'deal-owner' },
    Product: { file: 'product' },
});
/** A role as a kind's suffix: one word of the role's own id, lower case, spaces as hyphens. */
const roleKind = role => `${RELATED_AS}${String(role).trim().toLowerCase().replace(/\s+/g, '-')}`;

/**
 * A logistics plan's elements and the attributes that name its files (docs/formats.md § logistics, a logistics plan):
 * each `<bom>`'s design, each route's supplier file, and the earlier plan a `<stock from>` holds stock from
 * (logistics.js `planReads` reads the same refs from the declared plan).
 */
const PLAN_REFS = Object.freeze({ bom: { ref: 'bom' }, route: { supplier: 'supplier' }, stock: { from: 'stock' } });

/**
 * The supplier files a part's engineering data names (docs/formats.md § logistics, suppliers): each offer's
 * `supplier` and the supplier it is bought through (`via`), its alternates' offers too. Pure; anything that is not
 * engineering data names nothing. The graph reads it from an attribute written as literals; a share's reach reads it
 * from a design's run as well, where an offer made by a helper (`jlc("KIT-100-A", 24)`) is a value.
 */
export function offerRefs(engineering) {
    const out = [];
    const offers = list => (Array.isArray(list) ? list : []).filter(o => o && typeof o === 'object');
    const from = o => { for (const k of ['supplier', 'via']) if (typeof o[k] === 'string' && o[k]) out.push(o[k]); };
    if (!engineering || typeof engineering !== 'object')
        return out;
    offers(engineering.suppliers).forEach(from);
    for (const alt of offers(engineering.alternates))
        offers(alt.suppliers).forEach(from);
    return [...new Set(out)];
}

/**
 * The edges one file says (docs/graph.md § the edges), each once, at most {@link MAX_FILE_EDGES}. `file.path`: its path
 * in its drive. `text`: its bytes as text. `code`: the grammar readers of code, `{ elements(text) → [{ tag, props }]
 * (jsx-source.js staticElements), imports(text) → [specifier] (moduleSpecifiers) }`; without them a code file says
 * nothing. `home`: the drive's own address. `history: false` leaves out a world's `from` (where it was copied from:
 * history, which a share does not follow). A file that does not parse says none: its edges are what it says, and a
 * broken file says nothing yet. → [{ from, to, kind }], with `from` or `to` the file's own path.
 */
export function edgesOf(file, text, { code = null, home = null, history = true } = {}) {
    const self = String(file?.path ?? '').replace(/^\/+/, '');
    const format = edgeFormat(self);
    if (!format || typeof text !== 'string')
        return [];
    const out = [], seen = new Map();
    const add = (from, to, kind, provenance) => {
        if (!from || !to || from === to || out.length >= MAX_FILE_EDGES)
            return;
        const k = `${kind}\n${from}\n${to}`;
        if (seen.has(k)) {
            const old = seen.get(k);
            if (provenance?.claims?.length) {
                const claims = old.provenance?.claims ?? [];
                for (const claim of provenance.claims) if (!claims.some(c => JSON.stringify(c) === JSON.stringify(claim))) claims.push(claim);
                old.provenance = { ...(old.provenance ?? provenance), claims };
            }
            return;
        }
        const edge = { from, to, kind, ...(provenance ? { provenance } : {}) };
        seen.set(k, edge);
        out.push(edge);
    };
    const target = ref => keyOf(refTarget(self, ref, { home }));
    /** An edge from this file to what `ref` names. */
    const to = (ref, kind) => add(self, target(ref), kind);
    const refs = v => (Array.isArray(v) ? v : [v]).filter(x => typeof x === 'string');

    if (isCode(self) && code) {
        const elements = () => { try { return code.elements(text) ?? []; } catch { return []; } };
        // Only a relative or rooted specifier names a file; a package (`commandagi/design`, `react`) is no file here.
        for (const spec of (() => { try { return code.imports(text) ?? []; } catch { return []; } })())
            if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/') || isFileAddress(spec))
                to(spec, 'imports');
        if (format === 'world')
            for (const e of elements()) {
                if (e.tag === 'world')
                    for (const r of [...(history ? refs(e.props.from) : []), ...refs(e.props.model)])
                        to(r, 'defined-by');
                if (e.tag === 'unit') {
                    for (const r of refs(e.props.device))
                        add(target(r), self, 'placed-in');
                    for (const r of [...refs(e.props.release), ...refs(e.props.calibration)])
                        to(r, 'defined-by');
                }
            }
        if (format === 'design')
            for (const e of elements()) {
                if (e.tag === 'unit')
                    for (const r of refs(e.props.device))
                        add(target(r), self, 'placed-in');
                // A placed file (`path`, else `fileName`) and the design an `<item ref>` names are in this design.
                if (e.tag === 'externalPart')
                    for (const r of refs(e.props.path || e.props.fileName))
                        add(target(r), self, 'placed-in');
                if (e.tag === 'item')
                    for (const r of refs(e.props.ref))
                        add(target(r), self, 'placed-in');
                if (e.tag === 'code')
                    for (const r of refs(e.props.source))
                        to(r, 'imports');
            }
        // A part's offers name the suppliers it is bought from, in a design and in any code that states them.
        if (format === 'design' || format === 'code')
            for (const e of elements())
                for (const r of offerRefs(e.props.engineering))
                    to(r, roleKind('supplier'));
        if (format === 'logistics')
            for (const e of elements())
                for (const [attr, role] of Object.entries(PLAN_REFS[e.tag] ?? {}))
                    for (const r of refs(e.props[attr]))
                        to(r, roleKind(role));
        if (format === 'company')
            for (const e of elements())
                for (const [attr, role] of Object.entries(COMPANY_REFS[e.tag] ?? {}))
                    for (const r of refs(e.props[attr]))
                        to(r, roleKind(role));
    }
    if (format === 'profile') {
        const profile = researchProfileOf(self, text);
        if (!profile) return [];
        if (profileFileRef(profile.record)) add(self, target(profile.record), 'refers-to', { origin: profile.origin });
        for (const section of PROFILE_SECTIONS) for (const claim of profile[section]) {
            const provenance = { origin: profile.origin, claims: [{ section, key: claim.key, status: claim.status, source: claim.source, observed_at: claim.observed_at,
                valid_from: claim.valid_from, valid_to: claim.valid_to, confidence: claim.confidence, visibility: claim.visibility, publishable: claim.publishable, ...(claim.reference_resolution ? { reference_resolution: claim.reference_resolution } : {}) }] };
            const kind = section === 'relationships' || section === 'affiliations' || section === 'investments' ? roleKind(claim.key) : 'refers-to';
            const walk = value => {
                const pending = [value];
                while (pending.length && out.length < MAX_FILE_EDGES) {
                    const item = pending.pop();
                    if (!item || typeof item !== 'object') continue;
                    if (Array.isArray(item)) { for (const child of item) pending.push(child); continue; }
                    for (const [key, val] of Object.entries(item)) {
                        if (PROFILE_REF_KEYS.has(key)) {
                            for (const ref of refs(val)) if (profileFileRef(ref)) add(self, target(ref), kind, provenance);
                        } else if (val && typeof val === 'object') pending.push(val);
                    }
                }
            };
            walk(claim.value);
        }
    }
    if (format === 'data-source') {
        const source = dataSourceOf(self, text);
        if (!source) return [];
        const provenance = { origin: source.origin, sources: source.provenance };
        for (const { ref, role } of dataSourceRefs(source))
            add(self, target(ref), roleKind(`source-${role}`), provenance);
    }
    if (format === 'run') {
        let run;
        try { run = JSON.parse(text); } catch { return []; }
        for (const r of refs(run?.of))
            to(r, 'run-of');
    }
    if (format === 'markdown') {
        const walk = nodes => {
            for (const n of nodes ?? []) {
                const href = n?.type === 'link' ? n.href : n?.type === 'image' ? n.src : null;
                if (typeof href === 'string') {
                    const bare = href.split('#')[0].split('?')[0];
                    let ref = bare;
                    try { ref = decodeURIComponent(bare); } catch { /* the text as written */ }
                    if (isFileAddress(href) || (linkKind(href) === 'relative' && ref))
                        to(isFileAddress(href) ? href : ref, 'links-to');
                }
                walk(n?.children);
                walk(n?.items);
                if (Array.isArray(n?.rows))
                    for (const row of n.rows)
                        for (const cell of row ?? [])
                            walk(Array.isArray(cell) ? cell : cell?.children);
                if (Array.isArray(n?.head))
                    for (const cell of n.head)
                        walk(Array.isArray(cell) ? cell : cell?.children);
            }
        };
        let tree;
        try { tree = parseMarkdown(text); } catch { return []; }
        walk(tree?.children ?? (Array.isArray(tree) ? tree : []));
    }
    if (format === 'graph') {
        const parsed = parseGraphDefinition(text);
        if (!parsed.ok)
            return [];
        const g = parsed.graph, byId = new Map();
        for (const n of g.nodes) {
            const t = typeof n.path === 'string' ? target(n.path) : null;
            if (t) {
                byId.set(n.id, t);
                add(self, t, 'refers-to');
            }
        }
        for (const s of g.sources)
            for (const r of [...refs(s?.path), ...refs(s?.run)])
                to(r, 'refers-to');
        for (const r of [...refs(g.sameAs ?? []), ...refs(g.sameAsIndex ?? [])])
            to(r, 'refers-to');
        // An edge of the graph between two nodes that are files is an edge between those files, of the graph's kind.
        for (const e of g.edges)
            if (byId.has(e.from) && byId.has(e.to))
                add(byId.get(e.from), byId.get(e.to), roleKind(e.kind || 'edge'));
    }
    if (format === 'flow')
        return flowEdges(text);
    if (format === 'relationships') {
        const { relationships } = readRelationships(text);
        for (const r of relationships)
            if (typeof r.card === 'string' && r.card)
                for (const role of r.roles?.length ? r.roles : ['relationship'])
                    to(r.card, roleKind(role));
    }
    return out;
}

/**
 * The weighted edges of a flow table (docs/graph.md § flows): one edge a pair, kind, metric, unit, measure, reporter,
 * period and the dimensions that are not parts (statistics.js FLOW_PARTS), its quantity the sum of its rows. So the 97
 * HS chapters of one pair's year are one edge, and a basis or a valuation stays an edge of its own. A row whose ends
 * are not entities, whose quantity is no number or whose unit is no flow unit says nothing. At most
 * {@link MAX_FILE_EDGES}: the largest, each measured against the largest of its own metric and unit.
 * → [{ from, to, kind: 'flow:<kind>', quantity, unit, period, metric, measure, reporter, dimensions, parts, key }].
 */
export function flowEdges(text) {
    const groups = new Map();
    for (const r of csvObjects(text)) {
        const quantity = num(r.quantity);
        if (!isEntityId(r.from) || !isEntityId(r.to) || r.from === r.to || quantity === null || !isFlowUnit(r.unit) || !FLOW_KINDS.includes(r.kind) || !r.period)
            continue;
        let dims;
        try { dims = r.dimensions ? JSON.parse(r.dimensions) : {}; } catch { continue; }
        const whole = Object.fromEntries(Object.entries(dims ?? {}).filter(([k]) => !FLOW_PARTS.includes(k)).sort(([a], [b]) => a.localeCompare(b)));
        const dimensions = Object.keys(whole).length ? JSON.stringify(whole) : '';
        const key = [r.metric ?? '', r.unit, r.measure ?? '', r.reporter ?? '', r.period, dimensions].join('|');
        const id = `${r.kind}\n${r.from}\n${r.to}\n${key}`;
        const g = groups.get(id);
        if (g) {
            g.quantity += quantity;
            g.parts++;
            continue;
        }
        groups.set(id, { from: r.from, to: r.to, kind: `${FLOW}${r.kind}`, quantity, unit: r.unit, period: String(r.period), metric: r.metric ?? '', measure: r.measure ?? '', reporter: r.reporter ?? '', dimensions, parts: 1, key });
    }
    const edges = [...groups.values()];
    if (edges.length <= MAX_FILE_EDGES)
        return edges;
    const scale = new Map();
    for (const e of edges) {
        const s = `${e.metric}|${e.unit}`;
        scale.set(s, Math.max(scale.get(s) ?? 0, Math.abs(e.quantity)));
    }
    const share = e => Math.abs(e.quantity) / (scale.get(`${e.metric}|${e.unit}`) || 1);
    return edges.sort((a, b) => share(b) - share(a) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.key.localeCompare(b.key)).slice(0, MAX_FILE_EDGES);
}

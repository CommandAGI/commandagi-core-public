/* The complete graph of a company, from every substrate that names it (docs/formats.md § graphs, "a company's graph";
   docs/research/graph-embeddings.md). Pure: no DOM, no network, no fs. The caller reads the files and parses code.

   Two kinds of company have files:
   - a record of the public record (`records/companies/<slug>/`, docs/namespace.md § records): its org.json, people
     (People.csv, and each person's Roles.csv: the other companies they serve), every insider since 2023 with the
     quarters each filed in (Insiders.csv: `insider-of` edges with a role's state over time), subsidiaries, brands, products,
     filed statements (Finance/), the script that names it (a deep company's `entities/corporations/<x>/<x>.script.tsx`) with the
     narratives that tail that script, and the script's records when its runs are present;
   - an organisation's own Drive (`working/home+org-<slug>/`): its org.json, people and roles tables, README and pages and
     their links, documents in code with their op-trees and the files they import, and its repositories and sites.

   The result is the one resolved graph shape (./graphs.js): { nodes, edges, problems }. Every edge carries its
   provenance in `data` ({ source, via, read_by, observed_at, file }): the row's own columns where the file states
   them, else the file it was read from (`via: file`). A node's state over time is its `history`
   (./node-history.js): a record's filed statements, a holding's shares as of a day, a script's facts, a document's
   op-tree at each version. Ids are paths in the Drive the files are in (`records/companies/apple-inc-ca`), or a
   scheme for a thing many companies share (`sic:3571`, `jurisdiction:US-CA`, `venue:XNAS`, `wikidata:Q421253`). */
import { parseDelimited } from './table.js';
import { markdownRows } from './graph-formats.js';
import { historyOfPeriodTable, historyOfRecords, historyOfOpTrees, historyOfFilingQuarters, mergeHistory, observation } from './node-history.js';
import { COMPANY_IDS, companyId } from './identity.js';
import { recordsOfLog } from './thread-log.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const PROV = ['source', 'via', 'read_by', 'observed_at'];

/** A CSV's rows as objects (the header names the fields). */
export function csvRows(text) {
    if (!text) return [];
    const { rows } = parseDelimited(text, ',');
    const [head, ...body] = rows.filter((r) => r.some((c) => c !== ''));
    return head ? body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))) : [];
}
/** `rel` resolved against the folder `dir`, or null when it climbs above the root. */
export function join(dir, rel) {
    const segs = String(dir).split('/').filter(Boolean);
    for (const s of String(rel).split('/')) {
        if (s === '..') { if (!segs.length) return null; segs.pop(); }
        else if (s && s !== '.') segs.push(s);
    }
    return segs.join('/');
}
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const slugOf = (p) => p.split('/').pop();

/** One graph being built: nodes merge by id, edges keep each statement (two sources saying one thing are two edges). */
function builder(readBy) {
    const nodes = new Map(), edges = [], problems = [];
    const node = (id, kind, label, extra = {}) => {
        const cur = nodes.get(id);
        if (!cur) nodes.set(id, { id, kind, label: label || id, ...extra });
        else {
            if (cur.implicit && !extra.implicit) { delete cur.implicit; cur.kind = kind; cur.label = label || cur.label; }
            if (extra.data) cur.data = { ...(cur.data ?? {}), ...extra.data };
            if (extra.history) cur.history = [...(cur.history ?? []), ...extra.history].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
            if (extra.path && !cur.path) cur.path = extra.path;
        }
        return id;
    };
    /** Provenance: the row's own columns when it states them, else the file it came from. */
    const prov = (file, row) => {
        const own = row ? Object.fromEntries(PROV.filter((k) => row[k]).map((k) => [k, row[k]])) : {};
        return own.source ? { ...own, file } : { source: file, via: 'file', read_by: readBy, file };
    };
    const edge = (from, to, kind, provenance, extra = {}) => edges.push({ from, to, kind, ...(extra.label ? { label: extra.label } : {}), data: { ...provenance, ...(extra.data ?? {}) }, ...(extra.history?.length ? { history: extra.history } : {}) });
    const done = () => ({ nodes: [...nodes.values()], edges, problems });
    return { node, edge, prov, problems, done, nodes };
}


/** org.json's identity as node data and edges to the things many companies share. */
function identityOf(b, id, orgFile, org) {
    const i = org?.identity ?? {};
    const p = b.prov(orgFile);
    const provFor = (field) => (i.provenance?.[field] ? { ...i.provenance[field], file: orgFile } : p);
    b.node(id, 'company', i.name ?? slugOf(id), { path: orgFile, data: Object.fromEntries(Object.entries({ name: i.name, category: i.category, kind: i.kind, employees: i.employees, founded: i.founded, website: i.website, fiscalYearEnd: i.fiscalYearEnd, charter: i.charter }).filter(([, v]) => v !== undefined)) });
    if (i.industry?.sic) b.edge(id, b.node(`sic:${i.industry.sic}`, 'industry', i.industry.label ?? `SIC ${i.industry.sic}`), 'in-industry', provFor('industry'));
    if (i.jurisdiction) b.edge(id, b.node(`jurisdiction:${i.jurisdiction}`, 'jurisdiction', i.jurisdiction), 'incorporated-in', provFor('jurisdiction'));
    if (i.headquarters?.city) b.edge(id, b.node(`place:${i.headquarters.city}, ${i.headquarters.region ?? i.headquarters.country ?? ''}`.replace(/, $/, ''), 'place', [i.headquarters.city, i.headquarters.region].filter(Boolean).join(', ')), 'headquartered-in', provFor('headquarters'));
    if (i.category) b.edge(id, b.node(`category:${i.category}`, 'category', i.category), 'in-category', provFor('category'));
    // A subsidiary whose revenue its parent consolidates names the parent (scripts/drive/real-world/categories.mjs).
    const parent = i.consolidatedIn && join(id, i.consolidatedIn);
    if (parent) b.edge(id, b.node(parent, 'company', slugOf(parent), { path: parent, implicit: true }), 'consolidated-in', provFor('category'));
    for (const l of i.listings ?? []) {
        if (l.venue) b.edge(id, b.node(`venue:${l.venue}`, 'venue', l.venue), 'listed-on', provFor('listings'), { label: l.symbol });
        if (l.symbol) b.edge(id, b.node(`ticker:${l.symbol}`, 'ticker', l.symbol), 'trades-as', provFor('listings'));
    }
    // An identifier's node is spelled as every other source spells it (identity.js companyId), so relations/same-as joins it.
    for (const [k, scheme] of Object.entries(COMPANY_IDS)) if (i.ids?.[k]) b.edge(id, b.node(companyId(scheme, i.ids[k]) ?? `${scheme}:${i.ids[k]}`, 'identifier', `${scheme} ${i.ids[k]}`), 'identified-by', provFor(k));
    if (i.capital?.sharesOutstanding) {
        const o = observation({ at: i.capital.sharesAsOf, values: { sharesOutstanding: i.capital.sharesOutstanding }, source: provFor('capital') });
        if (o) b.node(id, 'company', undefined, { history: [o] });
    }
}

/**
 * The graph of one record of the public record. `record` is its folder in the Drive (`records/companies/<slug>`).
 *   read(path)  → Promise<string|null>: a file of the Drive
 *   list(dir)   → Promise<string[]>: the files under a folder, at any depth (paths in the Drive)
 *   scripts     [{ path, about?, record?, ticker?, name?, class?, adapters?: [] }]: the scripts of the Drive, by their
 *               files' paths (the caller parses each <word>.script.tsx); one that names this record, or its CIK, is its script
 *   narratives  [{ path, title?, tails: [script path] }]: the scripts that tail other scripts
 *   readBy      who reads, for the provenance of what the files themselves do not source
 *   facts       optional (scriptPath) → Promise<{ records, stream } | null>: a script's records where its runs' files
 *               hold none (the platform keeps a run's records in its log; scripts/graphs/company-graph.mjs)
 */
export async function buildRecordGraph(record, { read, list, scripts = [], narratives = [], readBy = 'script:graphs/company-graph', peopleRoles = true, insiders = true, facts } = {}) {
    const b = builder(readBy);
    const id = record.replace(/\/$/, '');
    const text = async (p) => { try { return await read(p); } catch (e) { b.problems.push({ path: p, error: e?.message ?? String(e) }); return null; } };
    const orgFile = `${id}/org.json`;
    let org = null;
    const orgText = await text(orgFile);
    if (orgText === null) b.problems.push({ path: orgFile, error: 'no such file' });
    else try { org = JSON.parse(orgText); } catch (e) { b.problems.push({ path: orgFile, error: `not JSON: ${e.message}` }); }
    identityOf(b, id, orgFile, org);

    // People, and through each person's Roles.csv the other companies they serve (board interlocks).
    const peopleFile = `${id}/People.csv`;
    for (const row of csvRows(await text(peopleFile))) {
        const person = row.person ? join(id, row.person) : null;
        if (!person) continue;
        const shares = observation({ at: row['shares as of'], values: { shares: Number(row.shares) || null }, source: b.prov(peopleFile, row) });
        b.edge(b.node(person, 'person', row.name, { path: person }), id, 'serves', b.prov(peopleFile, row), { label: row.title, data: { title: row.title, relationship: row.relationship }, history: shares && row.shares ? [shares] : [] });
        if (!peopleRoles) continue;
        const rolesFile = `${person}/Roles.csv`;
        for (const r of csvRows(await read(rolesFile).catch(() => null))) {
            const other = r.org ? join(person, r.org) : null;
            if (!other || other === id) continue;
            b.node(other, 'company', r.ticker || slugOf(other), { path: other, implicit: true });
            b.edge(person, other, 'serves', b.prov(rolesFile, r), { label: r.title, data: { title: r.title, relationship: r.relationship } });
        }
    }
    // Every insider the company's Forms 3, 4 and 5 name, past ones too: an `insider-of` edge whose history is the role's
    // state each quarter (node-history.js historyOfFilingQuarters), up to the newest quarter the file covers. A person
    // with no record is named by CIK.
    if (insiders) {
        const insidersFile = `${id}/Insiders.csv`, rows = csvRows(await read(insidersFile).catch(() => null));
        const quarters = (r) => String(r.quarters ?? '').split(' ').filter(Boolean);
        const through = rows.flatMap(quarters).sort().at(-1);
        for (const row of rows) {
            const person = row.person ? join(id, row.person) : row.cik ? `person:cik${row.cik}` : null;
            if (!person) continue;
            b.node(person, 'person', row.name, row.person ? { path: person } : {});
            const p = b.prov(insidersFile, row);
            b.edge(person, id, 'insider-of', p, {
                label: row.relationship, data: { relationship: row.relationship, first_filed: row['first filed'], last_filed: row['last filed'] },
                history: historyOfFilingQuarters(quarters(row), { through, relationship: row.relationship, key: `${person}→${id}`, source: p }),
            });
        }
    }
    for (const [file, kind, nodeKind] of [['Subsidiaries.csv', 'owns', 'company'], ['Brands.csv', 'has-brand', 'brand']]) {
        const path = `${id}/${file}`;
        for (const row of csvRows(await text(path))) {
            const name = row.subsidiary ?? row.brand;
            if (!name) continue;
            const other = row.wikidata ? `wikidata:${row.wikidata}` : row.lei ? `lei:${row.lei}` : `${nodeKind}:${name}`;
            b.edge(id, b.node(other, nodeKind, name), kind, b.prov(path, row), { data: { name } });
        }
    }

    // Products: one folder each, its README the product's page; its links are edges too (the maker, sources).
    const files = await list(id).catch(() => []);
    for (const readme of files.filter((f) => /\/Products\/[^/]+\/README\.md$/.test(f))) {
        const product = dirOf(readme), page = await text(readme);
        const rows = page ? markdownRows(readme, page) : [];
        b.edge(id, b.node(product, 'product', rows[0]?.title ?? slugOf(product), { path: readme }), 'makes', b.prov(readme));
        for (const l of rows.filter((r) => r.to && r.external)) b.edge(product, b.node(l.to, 'page', l.text || l.to), 'links-to', b.prov(readme));
    }

    // Filed statements: the company's state over time, one observation a period, with the filing as its source.
    const history = [];
    for (const f of files.filter((p) => /\/Finance\/(quarterly\/)?[^/]+\.csv$/.test(p))) {
        const rows = csvRows(await text(f));
        const periods = rows.length ? Object.keys(rows[0]).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)) : [];
        const quarterly = f.includes('/quarterly/');
        for (const o of historyOfPeriodTable(rows, { periods })) history.push({ ...o, values: Object.fromEntries(Object.entries(o.values).map(([k, v]) => [quarterly ? `q.${k}` : k, v])), ref: f });
    }
    if (history.length) b.node(id, 'company', undefined, { history });

    // The script that names the record (a listed company names it; a deep one names its CIK), its sources, the
    // narratives that tail it, and its records (facts) when its runs (beside its file) are present.
    const cik = org?.identity?.ids?.secCik;
    const rel = id.replace(/^records\//, '');
    for (const m of scripts.filter((m) => m.record === rel || (cik && m.about === `cik:${cik}`))) {
        const mp = b.prov(m.path);
        b.edge(b.node(m.path, 'script', m.name ?? slugOf(dirOf(m.path)), { path: m.path, data: { class: m.class, about: m.about } }), id, 'about', mp);
        for (const a of m.adapters ?? []) b.edge(m.path, b.node(`adapter:${a}`, 'adapter', a), 'reads-from', mp);
        for (const n of narratives.filter((n) => n.tails.includes(m.path)))
            b.edge(b.node(n.path, 'narrative', n.title ?? n.path, { path: n.path }), m.path, 'tails', b.prov(n.path));
        let found = 0;
        for (const f of (await list(`${dirOf(m.path)}/runs`).catch(() => [])).filter((p) => /\/streams\/[^/]+\/records\.jsonl$/.test(p))) {
            const lines = String(await text(f) ?? '').split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
            // A run's records stream holds each record in an event line of the thread's log (thread-log.js).
            const logged = recordsOfLog(lines);
            const seen = historyOfRecords(logged.length ? logged : lines, { stream: f.split('/').slice(-2, -1)[0], reality: 'physical' });
            found += seen.length;
            if (seen.length) b.node(m.path, 'script', undefined, { history: seen });
        }
        // Where the files hold no facts (a checkout), the caller may read them where the script's run keeps them.
        if (!found && facts) {
            const read1 = await facts(m.path).catch((e) => { b.problems.push({ path: `${dirOf(m.path)}/runs`, error: `facts: ${e?.message ?? e}` }); return null; });
            const history = read1 ? historyOfRecords(read1.records, { stream: read1.stream, reality: 'physical' }) : [];
            if (history.length) b.node(m.path, 'script', undefined, { history });
        }
    }
    return b.done();
}

/**
 * The graph of an organisation's own folder (`working/home+org-<slug>` is `cloud://home/org-<slug>`). `files` are its files
 * as { path, text } (paths in the folder); `repositories` its repositories and sites as [{ path, url }] (each is
 * a repository of its own: its files are not read). `parse(path, text)` is the caller's code reader: for a file in
 * code it gives { imports: [relative specifiers], tree?: the element tree it declares ({ type, children })}.
 * `versions(path)` optionally gives a document's earlier texts as [{ at, text }] for its op-tree history.
 */
export async function buildOrgGraph(org, { files, repositories = [], parse, versions, readBy = 'script:graphs/company-graph' } = {}) {
    const b = builder(readBy);
    const byPath = new Map(files.map((f) => [f.path, f.text]));
    const orgJson = ['org.json', '.commandagi/org/org.json'].find((p) => byPath.has(p));
    let doc = null;
    if (orgJson) try { doc = JSON.parse(byPath.get(orgJson)); } catch (e) { b.problems.push({ path: orgJson, error: `not JSON: ${e.message}` }); }
    const id = org;
    identityOf(b, id, orgJson ? `${org}/${orgJson}` : org, doc);
    for (const [k, v] of Object.entries(doc ?? {})) if (k !== 'identity' && k !== 'org' && k !== 'modules' && isObj(v)) b.node(id, 'company', undefined, { data: { [k]: Object.keys(v).join(' ') } });

    for (const g of repositories) {
        const kind = g.path.startsWith('sites/') ? 'site' : 'repository';
        b.edge(id, b.node(`${org}/${g.path}`, kind, slugOf(g.path), { data: { url: g.url } }), kind === 'site' ? 'has-site' : 'has-repository', { source: 'repositories.csv', via: 'git', read_by: readBy, file: 'repositories.csv' });
    }
    for (const { path, text } of files) {
        const full = `${org}/${path}`;
        const kind = /\.[a-z0-9-]+\.(tsx|py|rs)$/.test(path) || /(definition|world|agent)\.tsx$/.test(path) ? 'document' : path.endsWith('.md') ? 'page' : 'file';
        b.edge(id, b.node(full, kind, path, { path: full }), 'holds', b.prov(full));
        if (/\.csv$/.test(path)) {
            for (const row of csvRows(text)) {
                const who = row.person || row.principal_ref;
                if (!who) continue;
                const person = /^[a-z]+:/.test(who) ? who : join(dirOf(full), who);
                b.edge(b.node(person, 'person', row.name || who), id, 'serves', b.prov(full, row), { label: row.title || row.role, data: { title: row.title || row.role, kind: row.kind } });
            }
        }
        if (path.endsWith('.md')) for (const l of markdownRows(path, text).filter((r) => r.to)) {
            const to = l.external ? l.to : `${org}/${l.to}`;
            b.edge(full, b.node(to, l.external ? 'page' : 'file', l.text || l.to, { implicit: !l.external && !byPath.has(l.to) }), 'links-to', b.prov(full));
        }
        const code = parse?.(path, text);
        if (code) {
            for (const spec of code.imports ?? []) {
                if (!spec.startsWith('.')) { b.edge(full, b.node(`package:${spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]}`, 'package', spec), 'imports', b.prov(full)); continue; }
                const to = join(dirOf(full), spec);
                if (to) b.edge(full, b.node(to, 'file', to, { implicit: true }), 'imports', b.prov(full));
            }
            if (code.tree) {
                const past = (await versions?.(path).catch(() => [])) ?? [];
                // Its op-tree now is its data; at each version the files hold, its history.
                const [now] = historyOfOpTrees([{ at: '2000-01-01', tree: code.tree }]);
                const trees = past.map((v) => ({ at: v.at, tree: parse(path, v.text)?.tree, ref: v.ref })).filter((v) => v.tree);
                b.node(full, 'document', undefined, { data: { opTree: now?.values }, ...(trees.length ? { history: historyOfOpTrees(trees) } : {}) });
            }
        }
    }
    return b.done();
}

/**
 * The `company` source of a `.graph.json` (docs/formats.md § graphs, "a company's graph"):
 * `{ "from": "company", "path": "records/companies/<slug>", "roles"?: false }`, the path relative to the graph file's
 * folder and inside its drive. It is the record's graph, in the one resolved shape (`buildRecordGraph`). Its ids are
 * paths from the folder that holds `records/` (`records/companies/<slug>`, `records/people/<slug>`), so the graphs of
 * two companies join where they share a person; a node's `path` is relative to the graph file's folder, as every
 * source's is. `roles: false` leaves out the other companies its people serve.
 *   ctx  { graphPath, read(path), list(folder) → every file under it, at any depth; scripts?, narratives? }
 * A record's script (one that names the company by CIK), its adapters and the narratives that tail it need the index
 * (`scripts/graphs/company-graph.mjs` scriptIndex); without `scripts` (a host that runs no code parser over the Drive)
 * the graph has no script. A relisted company's script is in org-commandagi's Drive (`relisting/<slug>/`), not the
 * records' Drive.
 */
export async function companySource(spec = {}, { graphPath = '', read, list, scripts, narratives, readBy = 'graph:company' } = {}) {
    const base = dirOf(graphPath);
    const at = typeof spec.path === 'string' ? join(base, spec.path.replace(/\/+$/, '')) : null;
    const m = at === null ? null : /^(?:(.*)\/)?(records\/companies(?:\/[^/]+)?)$/.exec(at);
    if (!m) throw new Error('a company source names a record folder inside the graph\'s drive: { "from": "company", "path": "…/records/companies/<slug>" }, or the folder of every record: "…/records/companies"');
    if (spec.category !== undefined && typeof spec.category !== 'string') throw new Error('a company source\'s category is text (org.json identity.category: f500, public-company …)');
    const root = m[1] ?? '', inRoot = (p) => (root ? `${root}/${p}` : p);
    const fromRoot = (p) => (root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p);
    const records = m[2] === 'records/companies' ? await recordsUnder(spec, { read: (p) => read(inRoot(p)), list: async (d) => (await list(inRoot(d))).map(fromRoot) }) : [m[2]];
    const g = { nodes: [], edges: [], problems: [] };
    for (const record of records) {
        const one = await buildRecordGraph(record, {
            read: (p) => read(inRoot(p)),
            list: async (d) => (await list(inRoot(d))).map(fromRoot),
            scripts: scripts ?? [], narratives: narratives ?? [], readBy, peopleRoles: spec.roles !== false, insiders: spec.insiders !== false,
        });
        for (const k of ['nodes', 'edges', 'problems']) for (const x of one[k]) g[k].push(x);
    }
    g.nodes.push(...insiderCounts(g.edges));
    // A node's path is the graph file's folder's (docs/formats.md § graphs); the ids stay the Drive's.
    const rel = relativeFrom(base);
    for (const n of g.nodes) if (n.path) n.path = rel(inRoot(n.path));
    return g;
}

/** Every record of `records/companies/` (of one `category`, when the spec names one), as `records/companies/<slug>`. */
async function recordsUnder(spec, { read, list }) {
    const all = [...new Set((await list('records/companies')).map((p) => /^records\/companies\/([^/]+)\/org\.json$/.exec(p)?.[1]).filter(Boolean))].sort();
    if (spec.category === undefined) return all.map((s) => `records/companies/${s}`);
    const out = [];
    for (const s of all) {
        let cat = null;
        try { cat = JSON.parse(await read(`records/companies/${s}/org.json`))?.identity?.category; } catch { /* a record whose org.json does not parse has no category */ }
        if (cat === spec.category) out.push(`records/companies/${s}`);
    }
    return out;
}

/**
 * Each person's roles at each quarter end, from the `insider-of` edges a graph holds: `roles` the roles active then,
 * `boards` those of a director. → person nodes carrying only that history (the resolver merges them by id). The
 * counts are over the records the graph read: a role at a company it did not read is not counted.
 */
export function insiderCounts(edges) {
    const by = new Map();
    for (const e of edges) {
        if (e.kind !== 'insider-of') continue;
        const m = by.get(e.from) ?? by.set(e.from, new Map()).get(e.from);
        for (const o of e.history ?? []) {
            const c = m.get(o.at) ?? m.set(o.at, { roles: 0, boards: 0 }).get(o.at);
            c.roles += o.values.active;
            c.boards += o.values.active * o.values.director;
        }
    }
    return [...by].map(([id, m]) => ({ id, kind: 'person', history: mergeHistory([...m].map(([at, values]) => observation({ at, values }))) }));
}
/** A path of the drive, written from the folder `base` (`../` where it climbs). */
function relativeFrom(base) {
    const from = String(base).split('/').filter(Boolean);
    return (p) => {
        const to = String(p).split('/').filter(Boolean);
        let i = 0;
        while (i < from.length && i < to.length && from[i] === to[i]) i++;
        return [...from.slice(i).map(() => '..'), ...to.slice(i)].join('/');
    };
}

/** A graph's numbers for comparing graphs: node and edge counts by kind, degree of the root, and the history it holds. */
export function graphFeatures(graph, root) {
    const count = (xs, key) => xs.reduce((m, x) => ((m[x[key]] = (m[x[key]] ?? 0) + 1), m), {});
    const rootNode = graph.nodes.find((n) => n.id === root);
    return {
        nodes: graph.nodes.length,
        edges: graph.edges.length,
        nodeKinds: count(graph.nodes, 'kind'),
        edgeKinds: count(graph.edges, 'kind'),
        rootDegree: graph.edges.filter((e) => e.from === root || e.to === root).length,
        observations: graph.nodes.reduce((s, n) => s + (n.history?.length ?? 0), 0) + graph.edges.reduce((s, e) => s + (e.history?.length ?? 0), 0),
        rootObservations: rootNode?.history?.length ?? 0,
        withoutProvenance: graph.edges.filter((e) => !e.data?.source).length,
    };
}

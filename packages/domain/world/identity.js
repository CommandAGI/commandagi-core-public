/**
 * Identity resolution of statistics subjects and company records (docs/statistics.md § identity resolution). Which ids name one thing is
 * its own table, `relations/same-as/*.csv` in the Drive: the world-model's `resolved` (`entity_id → canonical_id`).
 * A values row is never rewritten; the graph reads the clusters (./graphs.js `sameAs`). Pure: no network, no Drive.
 */
import { CONTROL, relationFile, relationSource } from './relations.js';

/** The columns of a same-as file: one row an alias of a canonical id, with the pin of the table it came from. */
export const SAME_AS_COLUMNS = Object.freeze(['alias', 'canonical', 'evidence', 'observed_at', 'reader']);

/** The folders of identity relations the statistics graph reads, relative to `statistics/statistics.graph.json`. */
export const SAME_AS_FOLDERS = Object.freeze(['../relations/same-as/']);

/** The ISO 3166-1 table this repository resolves countries by: Debian's iso-codes, whose `iso_3166-1.json` is the list. */
export const ISO_3166_1 = Object.freeze({ dataset: 'iso-3166-1', stage: 'iso-codes', file: 'iso_3166-1.json' });

const isoCode = /^[A-Z]{2}$/, iso3Code = /^[A-Z]{3}$/, numeric = /^\d{3}$/;

/**
 * The same-as rows of an ISO 3166-1 table (iso-codes' `{ "3166-1": [{ alpha_2, alpha_3, numeric }] }`): for each
 * country, `iso2:XX`, `geo:XX` (FRED's style) and `isonum:NNN` are `iso3:XXX`. Every row's evidence pins the source
 * and its version: `iso-3166-1@iso-codes@<version>#alpha_3:<code>`.
 */
export function iso3166SameAs(table, { version, observedAt, reader }) {
    if (!version) throw new Error('the ISO 3166-1 version is pinned in each relation: give the version of the table');
    const countries = table?.['3166-1'];
    if (!Array.isArray(countries) || !countries.length) throw new Error('not an ISO 3166-1 table: no "3166-1" list');
    const rows = [];
    for (const c of countries) {
        if (!iso3Code.test(c.alpha_3 ?? '') || !isoCode.test(c.alpha_2 ?? '') || !numeric.test(c.numeric ?? ''))
            throw new Error(`ISO 3166-1 entry ${JSON.stringify(c.name ?? c)} lacks a valid alpha_2, alpha_3 or numeric`);
        const canonical = `iso3:${c.alpha_3}`;
        const evidence = `${ISO_3166_1.dataset}@${ISO_3166_1.stage}@${version}#alpha_3:${c.alpha_3}`;
        for (const alias of [`iso2:${c.alpha_2}`, `geo:${c.alpha_2}`, `isonum:${c.numeric}`])
            rows.push({ alias, canonical, evidence, observed_at: observedAt, reader });
    }
    return rows;
}

/**
 * Clusters from same-as rows. Each row joins its alias and its canonical; a cluster's name is the canonical id of the
 * rows, followed through chains (a → b → c is c). Two canonical ids joined by a cycle, or one alias given two
 * canonicals, are a problem: the cluster is left unresolved and named, not guessed.
 * → { canonical: Map<id, canonical id>, aliases: Map<canonical id, sorted ids>, problems: string[] }.
 */
export function sameAsClusters(rows) {
    const next = new Map(), problems = [];
    for (const r of rows) {
        const a = String(r.alias ?? '').trim(), c = String(r.canonical ?? '').trim();
        if (!a || !c || a === c) continue;
        if (next.has(a) && next.get(a) !== c) { problems.push(`${a} is the alias of both ${next.get(a)} and ${c}`); continue; }
        next.set(a, c);
    }
    const canonical = new Map(), bad = new Set();
    for (const a of next.keys()) {
        const seen = new Set([a]);
        let id = a;
        while (next.has(id)) {
            id = next.get(id);
            if (seen.has(id)) { bad.add(a); problems.push(`${a} is in a same-as cycle`); break; }
            seen.add(id);
        }
        if (!bad.has(a)) canonical.set(a, id);
    }
    const aliases = new Map();
    for (const [a, c] of canonical) aliases.set(c, [...(aliases.get(c) ?? []), a]);
    for (const list of aliases.values()) list.sort();
    return { canonical, aliases, problems };
}

/**
 * The ids a company record names in its `org.json` (`identity.ids`) and the scheme each is written in elsewhere: an
 * EDGAR record's `about` and a statistics subject are `cik:<10 digits>`, GLEIF's code is `lei:`, a Wikidata item
 * `wikidata:` (./company-graph.js names its identifier nodes by the same schemes).
 */
export const COMPANY_IDS = Object.freeze({ secCik: 'cik', lei: 'lei', wikidata: 'wikidata' });
const ID_FORMS = { cik: /^\d{10}$/, lei: /^[A-Z0-9]{18}\d{2}$/, wikidata: /^Q\d+$/ };
/** An id of a record in its scheme's one spelling (a CIK in 10 digits), or null when it is not one. */
export function companyId(scheme, value) {
    const s = String(value ?? '').trim();
    const id = scheme === 'cik' && /^\d{1,10}$/.test(s) ? s.padStart(10, '0') : scheme === 'lei' ? s.toUpperCase() : s;
    return ID_FORMS[scheme]?.test(id) ? `${scheme}:${id}` : null;
}

/**
 * The same-as rows of company records: each id a record names is an alias of the record (`records/companies/<slug>`),
 * the id a company has in CommandAGI's Drive (docs/statistics.md § identity resolution, "companies"). `records` are
 * `{ record, org, version }`: the record's folder, its parsed `org.json`, and the Drive's version of that file (its
 * SHA-256). Every row's evidence pins that file, its version and the field read
 * (`records@<record>/org.json@<version>#identity.ids.secCik`), then the source the record names for that field, when
 * it names one (Wikidata's statement of an LEI). Two records that name one id give two rows: the graph reports the
 * conflict (sameAsClusters) and joins neither; no row is dropped here. → { rows, problems }: a malformed id is a problem.
 */
export function recordSameAs(records, { observedAt, reader }) {
    const rows = [], problems = [];
    for (const { record, org, version } of records) {
        if (!version) throw new Error(`${record}: the version of its org.json is pinned in each relation`);
        const identity = org?.identity ?? {};
        for (const [field, scheme] of Object.entries(COMPANY_IDS)) {
            const raw = identity.ids?.[field];
            if (raw === undefined || raw === null || raw === '') continue;
            const alias = companyId(scheme, raw);
            if (!alias) { problems.push(`${record}: identity.ids.${field} ${JSON.stringify(raw)} is no ${scheme} id`); continue; }
            const named = identity.provenance?.[field]?.source;
            const evidence = `records@${record}/org.json@${version}#identity.ids.${field}${named ? ` ${named}` : ''}`;
            rows.push({ alias, canonical: record, evidence, observed_at: observedAt, reader });
        }
    }
    return { rows, problems };
}

/** The folder of identity relations at the Drive's root, as a graph file at the root names it. */
export const ROOT_SAME_AS = 'relations/same-as/';

/**
 * The joined graph of companies (`companies.graph.json` at the root of CommandAGI's Drive; docs/formats.md § graphs,
 * "the joined graph"): one node a company, holding the world-model's four kinds by the ids their files share.
 *   records   the company records it reads (`records/companies/<slug>`): the entity, its people, and its insiders
 *             (Insiders.csv, the assertions: `insider-of` edges)
 *   values    folders of statistics values (`statistics/<topic>/<scheme>/`): observations, each row of a subject
 *             (`cik:…`) one observation in that company's history
 *   filings   folders of EDGAR stream files (`capital/sec-form-d/`): each line an event node named by its accession
 *             (`edgar:<accession>`), `filed` by its `about` (`cik:…`)
 *   relations predicates of `relations/<predicate>/<slug>.csv` (./relations.js) read for each record: `insider-of`
 *             (control: its insiders' roles by quarter, in place of the record's Insiders.csv) and `holds` (13F
 *             positions in its securities by quarter); each row an observation of one edge
 * The ids join through `relations/same-as/` (recordSameAs): `cik:0000351998` is `records/companies/data-i-o-corp-wa`.
 */
export function companiesGraph({ records, values = [], filings = [], relations = [] }) {
    const folder = (p) => (p.endsWith('/') ? p : `${p}/`);
    const sorted = [...records].sort();
    return {
        name: 'companies',
        sameAs: [ROOT_SAME_AS],
        sources: [
            // With the insider-of relation read, the records' Insiders.csv is not read a second time.
            ...sorted.map((path) => ({ from: 'company', path, ...(relations.includes(CONTROL) ? { insiders: false } : {}) })),
            ...relations.flatMap((predicate) => sorted.map((record) => relationSource(relationFile(predicate, record), predicate))),
            ...[...values].sort().map((path) => ({ path: folder(path), ext: '.csv', history: { id: 'subject', at: 'valid_from', name: 'series', value: 'value' } })),
            ...[...filings].sort().map((path) => ({
                path: folder(path), ext: '.jsonl',
                nodes: { id: 'key', prefix: 'edgar:', label: 'title', kind: '=filing' },
                edges: { from: 'about', to: 'key', toPrefix: 'edgar:', kind: '=filed', label: 'data.form' },
            })),
        ],
    };
}

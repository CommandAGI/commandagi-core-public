/**
 * The world-model's identity clusters as same-as rows (docs/statistics.md § identity resolution, "the world-model's
 * clusters"). The world-model's `resolved` table names, for each id in a cluster, the cluster's canonical id; it does
 * not say why. Here each cluster is checked against the evidence its sources publish, and only a cluster that the
 * evidence joins whole becomes rows the graph reads. Pure: no network, no fs, no database.
 *
 * A link between two ids of a cluster is one of:
 *   asserted        a source's own same_as or same_designation_as assertion between the two (Congress's crosswalk of
 *                   a Bioguide id and an ICPSR id; the Consolidated Screening List's copy of an OFAC entry)
 *   shared-id       both ids carry one value of a namespace that names one thing (an LEI, a CIK, an IMO number, an
 *                   ISO 3166 code): from an identifier assertion, a Wikidata external-identifier statement, the id
 *                   itself (`lei:…` is a claim of that LEI), or a declared crosswalk field (GLEIF's registration
 *                   authority RA000665 is the SEC and its entity id the CIK; the CUSIP inside a US or CA ISIN)
 * Names are never read. A cluster whose links do not reach every member is a candidate: its rows keep the evidence
 * found and say which members it did not reach, and the graph does not merge on them.
 */
import { csvObjects } from './statistics.js';
import { keyHash, shardLines } from './table-index.js';
import { partPath, SAME_AS_MANIFEST } from './world-model-import.js';

/** The columns of a cluster row: an alias of a canonical id, why (the rule and the shared id), and its provenance. */
export const CLUSTER_COLUMNS = Object.freeze(['alias', 'canonical', 'rule', 'reason', 'evidence', 'source', 'observed_at', 'reader']);
/** A line of a cluster file: the id it is filed under (its alias, and again its canonical), then the row. */
export const CLUSTER_HEADER = `key,${CLUSTER_COLUMNS.join(',')}\n`;
/** The columns of a cluster manifest: one row a set (`same-as`, the graph's; `candidate-same-as`, never merged). */
export const CLUSTER_MANIFEST_COLUMNS = Object.freeze(['set', 'visibility', 'clusters', 'rows', 'shards', 'shard_bytes', 'part_shards', 'part_bytes', 'resolution', 'built_at', 'reader']);
/** The folder of the cluster files, beside the world-model's index; its manifests are `public.csv` and `private.csv`. */
export const CLUSTER_FOLDER = SAME_AS_MANIFEST.split('/').slice(0, -1).join('/');
export const CLUSTER_SETS = Object.freeze({ accepted: 'same-as', candidate: 'candidate-same-as' });
export const clusterFile = (set, part) => partPath(`${set}.csv`, part + 1);

/**
 * Namespaces whose one value names one thing, the world-model's resolution policy (`metadata.resolution.namespaces`
 * of its index): a value two ids share in one of these joins them. EIN and RSSD are not here: a parent and its
 * subsidiaries share one.
 */
export const UNIQUE_NAMESPACES = Object.freeze(new Set([
    'bioguide', 'cusip', 'duns', 'eia_plant', 'eia_utility', 'fdic_cert', 'fec_candidate', 'fec_committee', 'figi', 'fips_county', 'fips_state',
    'gb_company_number', 'govtrack', 'iata', 'icao', 'icpsr', 'imo', 'imo_company', 'isin', 'iso3166_1_alpha2', 'iso3166_1_alpha3',
    'iso3166_1_numeric', 'iso3166_2', 'lei', 'mic', 'mmsi', 'ofac_sdn', 'opensanctions', 'opensecrets', 'orcid', 'permid', 'ror',
    'ru_inn', 'ru_ogrn', 'sec_cik', 'swift', 'uei', 'unlocode', 'votesmart', 'wikidata',
]));

/** An id that is itself a published identifier: a source that names a thing `lei:…` has published that LEI. */
const ID_PREFIXES = Object.freeze([
    ['lei:', 'lei'], ['sec:cik:', 'sec_cik'], ['bioguide:', 'bioguide'], ['icpsr:', 'icpsr'], ['fec:candidate:', 'fec_candidate'],
    ['fec:committee:', 'fec_committee'], ['uei:', 'uei'], ['duns:', 'duns'], ['fdic:cert:', 'fdic_cert'], ['isin:', 'isin'], ['figi:', 'figi'],
    ['cusip:', 'cusip'], ['mmsi:', 'mmsi'], ['imo:', 'imo'], ['mic:', 'mic'], ['wikidata:', 'wikidata'], ['opensanctions:', 'opensanctions'],
    ['gb:companies_house:', 'gb_company_number'], ['iata:', 'iata'], ['orcid:', 'orcid'], ['ror:', 'ror'],
]);
/** Geographic ids of these exact shapes publish their code (the world-model's `geo_entity_id` crosswalk). */
const GEO_IDS = Object.freeze([
    ['fips_county', /^geo:US:county:([0-9]{5})$/], ['fips_state', /^geo:US:state:([0-9]{2})$/], ['iso3166_1_alpha3', /^iso3:([A-Z]{3})$/],
    ['iso3166_1_alpha2', /^geo:([A-Z]{2})$/], ['iso3166_2', /^iso3166-2:([A-Z]{2}-[A-Z0-9]{1,3})$/],
]);
/** Wikidata's external-identifier properties that name one thing, and the namespace each is in (the world-model's table). */
export const WIKIDATA_PROPERTIES = Object.freeze({
    P1278: 'lei', P5531: 'sec_cik', P1157: 'bioguide', P12644: 'govtrack', P3344: 'votesmart', P2686: 'opensecrets', P7057: 'fec_committee',
    P946: 'isin', P458: 'imo', P6782: 'ror', P238: 'iata', P239: 'icao', P7534: 'mic', P2627: 'swift', P3347: 'permid',
    P2622: 'gb_company_number', P1320: 'gb_company_number', P11175: 'fdic_cert', P10682: 'eia_plant', P10712: 'eia_utility', P2771: 'duns', P297: 'iso3166_1_alpha2',
    P298: 'iso3166_1_alpha3', P299: 'iso3166_1_numeric', P300: 'iso3166_2', P882: 'fips_county', P5087: 'fips_state',
});
/** A GLEIF registration authority whose entity id is an identifier of another register (LEI-CDF 3.1). */
const REGISTRATION_AUTHORITIES = Object.freeze({ RA000665: ['sec_cik', 'gleif_sec_cik'], RA000585: ['gb_company_number', 'gleif_companies_house'] });
/** A sanctions list's identity document whose scheme and issuing country name one register. */
const REGISTER_SCHEMES = Object.freeze({ 'tax id no.|RUS': 'ru_inn', 'registration number|RUS': 'ru_ogrn', 'business registration number|RUS': 'ru_ogrn', 'company number|GBR': 'gb_company_number' });

const digitsOnly = (v) => (/^[0-9]+$/.test(v) && !/^0+$/.test(v) ? v : null);
function gbCompany(v) {
    const m = /^([A-Z]{2})?0*([0-9]{1,8})$/.exec(String(v).toUpperCase().replace(/ /g, ''));
    if (!m) return null;
    return m[1] ? (m[2].length <= 6 ? m[1] + m[2].padStart(6, '0') : null) : m[2].padStart(8, '0');
}
const PADDED = { fips_county: 5, fips_state: 2, iso3166_1_numeric: 3 };
const DECIMAL = new Set(['sec_cik', 'govtrack', 'votesmart', 'permid', 'fdic_cert', 'eia_plant', 'eia_utility']);

/** A value in its namespace's one spelling (a CIK without its leading zeros, an IMO number without `IMO`), or null. */
export function normalizeValue(namespace, raw) {
    const v = String(raw ?? '').trim();
    if (!v) return null;
    if (DECIMAL.has(namespace)) { const d = digitsOnly(v); return d === null ? null : String(BigInt(d)); }
    if (PADDED[namespace]) { const d = digitsOnly(v); return d === null || d.length > PADDED[namespace] ? null : d.padStart(PADDED[namespace], '0'); }
    if (namespace === 'gb_company_number') return gbCompany(v);
    if (namespace === 'ror') return v.toLowerCase().split('/').pop();
    if (namespace === 'imo') { const d = v.toUpperCase().replace(/^IMO/, ''); return /^[0-9]{7}$/.test(d) ? d : null; }
    if (namespace === 'swift') { const s = v.toUpperCase().replace(/ /g, ''); return s.length === 11 && s.endsWith('XXX') ? s.slice(0, 8) : s; }
    if (['orcid', 'opensanctions'].includes(namespace)) return v;
    return v.toUpperCase();
}

/** ISO 6166's check digit of an ISIN body (country and NSIN). */
function isinCheck(body) {
    const digits = [...body].map((c) => (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c)).join('').split('').map(Number).reverse();
    let total = 0;
    for (const [i, d0] of digits.entries()) { let d = d0; if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } total += d; }
    return String((10 - (total % 10)) % 10);
}
/** The CUSIP inside a US or CA ISIN whose check digit holds (ISO 6166), or null. */
export function cusipOfIsin(isin) {
    const m = /^(US|CA)([A-Z0-9]{9})([0-9])$/.exec(String(isin ?? '').trim().toUpperCase());
    return m && isinCheck(m[1] + m[2]) === m[3] ? m[2] : null;
}

/**
 * The claims an id makes by its own form: `lei:X` claims LEI X; `geo:US:county:01001` its FIPS code; `opensanctions:Q7`
 * the Wikidata item OpenSanctions linked it to; `isin:US…` the CUSIP inside it. → [{ namespace, value, rule }].
 */
export function idClaims(id) {
    const out = [], s = String(id ?? '');
    for (const [prefix, namespace] of ID_PREFIXES) {
        if (s.startsWith(prefix) && s.length > prefix.length) {
            const value = normalizeValue(namespace, s.slice(prefix.length));
            if (value !== null) out.push({ namespace, value, rule: 'id' });
            break;
        }
    }
    for (const [namespace, re] of GEO_IDS) { const m = re.exec(s); if (m) { out.push({ namespace, value: m[1], rule: 'geo-id' }); break; } }
    const q = /^opensanctions:(Q[1-9][0-9]*)$/.exec(s);
    if (q) out.push({ namespace: 'wikidata', value: q[1], rule: 'opensanctions-wikidata' });
    if (s.startsWith('isin:')) { const c = cusipOfIsin(s.slice(5)); if (c) out.push({ namespace: 'cusip', value: c, rule: 'isin-cusip' }); }
    return out;
}

/**
 * The identifier claims a world-model record publishes about its subject: an `identifier_assignment`
 * (`{ namespace, value, scope }`), an `identifier` (`{ id: 'imo:…' }`, or a register named by scheme and issuing
 * country), an `identified_by` (`'iata:UTK'`), a Wikidata `external_identifier` (`{ property, value }`), and a GLEIF
 * entity's registration authority. A value its publisher marks fraudulent claims nothing; free text claims nothing.
 * → [{ namespace, value, scope, rule }].
 */
export function recordClaims(record) {
    const out = [], push = (namespace, raw, rule, scope = '') => {
        const ns = namespace === 'bic' ? 'swift' : namespace;
        const value = normalizeValue(ns, raw);
        if (ns && value !== null) out.push({ namespace: ns, value, scope: String(scope ?? '').trim().toUpperCase(), rule });
    };
    const v = record?.value;
    if (v && typeof v === 'object' && String(v.validity ?? '').trim().toLowerCase() === 'fraudulent') return out;
    if (record?.kind === 'entity') {
        const ra = REGISTRATION_AUTHORITIES[record.attributes?.registration_authority];
        const raw = String(record.attributes?.registration_authority_entity_id ?? '').trim();
        // RA000665's ids are also fund series (S…) and adviser file numbers (805-…): only a decimal id is a CIK.
        if (ra && raw && (ra[0] !== 'sec_cik' || /^[0-9]+$/.test(raw))) push(ra[0], raw, ra[1]);
        return out;
    }
    if (record?.kind !== 'assertion') return out;
    const p = record.predicate;
    if (p === 'identifier_assignment' && v && typeof v === 'object') push(String(v.namespace ?? '').trim().toLowerCase(), v.value, 'identifier', v.scope);
    else if (p === 'identifier' && v && typeof v === 'object') {
        if (v.id) { const [ns, ...rest] = String(v.id).split(':'); push(ns.toLowerCase(), rest.join(':') || v.value, 'identifier'); }
        else if (v.scheme === 'uniqueEntityId') { const u = String(v.value ?? '').trim().toUpperCase(); if (/^[A-HJ-NP-Z1-9][A-HJ-NP-Z0-9]{11}$/.test(u)) push('uei', u, 'opensanctions-uei'); }
        else {
            const ns = REGISTER_SCHEMES[`${String(v.scheme ?? '').trim().toLowerCase()}|${String(v.issuing_country ?? '').trim().toUpperCase()}`];
            if (ns) push(ns, v.number ?? v.value, 'sanctions-register-number');
        }
    } else if (p === 'identified_by' && typeof v === 'string') { const [ns, ...rest] = v.split(':'); push(ns.toLowerCase(), rest.join(':'), 'identifier'); }
    else if (p === 'external_identifier' && v && typeof v === 'object') {
        const ns = WIKIDATA_PROPERTIES[v.property];
        // An OpenCorporates id is `<jurisdiction>/<the register's own number>`: `gb/…` is a Companies House number.
        if (v.property === 'P1320') { const [j, n] = String(v.value ?? '').split('/'); if (j?.toLowerCase() === 'gb' && n) push(ns, n, 'wikidata-identifier'); }
        else if (ns) push(ns, v.value, 'wikidata-identifier');
    }
    return out;
}

/** The link predicates a source publishes between two ids of one thing. */
export const LINK_PREDICATES = Object.freeze(['same_as', 'same_designation_as']);

/**
 * The canonical id a cluster is named by: an ISO 3166-1 alpha-3 id when it holds one (the id the statistics name a
 * country by, docs/statistics.md § identity resolution), else the world-model's.
 */
export function canonicalOf(members, resolved) {
    return [...members].sort().find((m) => /^iso3:[A-Z]{3}$/.test(m)) ?? resolved;
}

/**
 * One cluster against its evidence.
 *   canonical  the world-model's canonical id; members: every id of the cluster (the canonical too)
 *   links      [{ from, to, predicate, evidence, dataset }]: the sources' same_as / same_designation_as assertions
 *   claims     [{ id, namespace, value, scope, rule, evidence, dataset }]: identifier claims of the members (recordClaims,
 *              each with its record's pin); the members' own claims (idClaims) are added here
 * → { accepted, canonical, rows: [{ alias, canonical, rule, reason, evidence, datasets }], unreached: [ids] }. Each
 * accepted row is the link that reached its alias from the canonical (breadth first, asserted links before shared
 * ids, then by id): its rule (`asserted:same_as`, `shared-id:lei`), the reason (the shared `lei:HWUP…`, or the
 * predicate) and both ends' evidence. A candidate's rows are the links found, and one row each unreached member.
 */
export function classifyCluster({ canonical: resolved, members, links = [], claims = [] }) {
    const ids = [...new Set(members)].sort(), inCluster = new Set(ids);
    const canonical = canonicalOf(ids, resolved);
    const edges = new Map(ids.map((id) => [id, []]));
    const add = (a, b, e) => { if (a !== b && inCluster.has(a) && inCluster.has(b)) { edges.get(a).push({ to: b, ...e }); edges.get(b).push({ to: a, ...e }); } };
    for (const l of links) {
        if (!LINK_PREDICATES.includes(l.predicate)) continue;
        add(l.from, l.to, { rule: `asserted:${l.predicate}`, reason: `${l.from} ${l.predicate} ${l.to}`, evidence: [l.evidence], datasets: [l.dataset], rank: 0 });
    }
    const all = [...claims, ...ids.flatMap((id) => idClaims(id).map((c) => ({ ...c, id, evidence: `id:${id}`, dataset: '' })))];
    const byValue = new Map();
    for (const c of all) {
        if (!inCluster.has(c.id) || !UNIQUE_NAMESPACES.has(c.namespace)) continue;
        const k = `${c.namespace}\u0000${c.scope ?? ''}\u0000${c.value}`;
        (byValue.get(k) ?? byValue.set(k, []).get(k)).push(c);
    }
    for (const list of byValue.values()) {
        const holders = [...new Set(list.map((c) => c.id))].sort();
        if (holders.length < 2) continue;
        const first = (id) => list.filter((c) => c.id === id).sort((a, b) => (a.evidence < b.evidence ? -1 : 1))[0];
        for (let i = 0; i < holders.length; i++)
            for (let j = i + 1; j < holders.length; j++) {
                const a = first(holders[i]), b = first(holders[j]);
                const rules = [...new Set([a.rule, b.rule])].sort().join('+');
                add(a.id, b.id, { rule: `shared-id:${a.namespace}`, reason: `${a.namespace}:${a.value}${a.scope ? `@${a.scope}` : ''} (${rules})`, evidence: [a.evidence, b.evidence], datasets: [a.dataset, b.dataset], rank: 1 });
            }
    }
    // Breadth first from the canonical: each member's row is the first link that reached it.
    const reached = new Map([[canonical, null]]), queue = [canonical];
    while (queue.length) {
        const at = queue.shift();
        const next = [...edges.get(at)].sort((x, y) => x.rank - y.rank || (x.to < y.to ? -1 : x.to > y.to ? 1 : 0) || (x.reason < y.reason ? -1 : 1));
        for (const e of next) if (!reached.has(e.to)) { reached.set(e.to, e); queue.push(e.to); }
    }
    const unreached = ids.filter((id) => !reached.has(id));
    const row = (alias, e) => ({ alias, canonical, rule: e.rule, reason: e.reason, evidence: [...new Set(e.evidence)].join(' '), datasets: [...new Set(e.datasets.filter(Boolean))].sort() });
    if (!unreached.length) return { accepted: true, canonical, rows: ids.filter((id) => id !== canonical).map((id) => row(id, reached.get(id))), unreached };
    const rows = ids.filter((id) => id !== canonical && reached.get(id)).map((id) => row(id, reached.get(id)));
    // An unreached member keeps the links it has to other unreached members, so a reviewer sees what joins what.
    for (const id of unreached) {
        const e = edges.get(id)[0];
        rows.push(e ? { ...row(id, e), rule: `unreached:${e.rule}`, reason: `not joined to ${canonical}; ${e.reason} with ${e.to}` }
            : { alias: id, canonical, rule: 'unreached', reason: `no published link joins ${id} to another id of the cluster`, evidence: `resolved:${id}`, datasets: [] });
    }
    return { accepted: false, canonical, rows, unreached };
}

const cell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const line = (cells) => cells.map(cell).join(',') + '\n';
const enc = new TextEncoder(), dec = new TextDecoder();

/**
 * The files of one set of cluster rows, sharded by the hash of the id each line is filed under: a row is filed under
 * its alias, and its alias and canonical alone again under its canonical, so a reader finds an id's canonical in the
 * id's shard and the cluster's ids in the canonical's. → { parts: texts, row: the manifest's shard columns }.
 */
export function clusterShards(rows, { shardBytes, partMax } = {}) {
    const entries = new Map();
    const put = (key, r) => (entries.get(key) ?? entries.set(key, []).get(key)).push(line([key, ...CLUSTER_COLUMNS.map((c) => r[c])]));
    for (const r of rows) { put(r.alias, r); if (r.canonical !== r.alias) put(r.canonical, { alias: r.alias, canonical: r.canonical }); }
    const got = shardLines(entries, CLUSTER_HEADER, { ...(shardBytes ? { shardBytes } : {}), ...(partMax ? { partMax } : {}) });
    return {
        parts: got.parts,
        row: { clusters: new Set(rows.map((r) => r.canonical)).size, rows: rows.length, shards: got.shards, shard_bytes: got.shardLengths.join(';'), part_shards: got.partShards.join(';'), part_bytes: got.parts.map((p) => enc.encode(p).length).join(';') },
    };
}

/** A cluster manifest's text from its rows (CLUSTER_MANIFEST_COLUMNS). */
export const clusterManifestText = (rows) => line(CLUSTER_MANIFEST_COLUMNS) + rows.map((r) => line(CLUSTER_MANIFEST_COLUMNS.map((c) => r[c]))).join('');

const nums = (s) => String(s ?? '').split(';').filter((x) => x !== '').map(Number);
function span(row, i) {
    const lengths = nums(row.shard_bytes), counts = nums(row.part_shards);
    let part = 0, first = 0;
    while (part < counts.length - 1 && i >= first + counts[part]) { first += counts[part]; part++; }
    let offset = CLUSTER_HEADER.length;
    for (let s = first; s < i; s++) offset += lengths[s];
    return { part, offset, length: lengths[i] };
}

/**
 * The cluster rows of `ids` from the set `set` of the manifest at `manifest` (a path the host reads): the shard of
 * each id gives its canonical, the canonical's shard every row of its cluster. Two rounds of ranged reads at most.
 *   read(path) → text | null; readRanges as ./table-index.js readIndexed
 * → { rows: [{ alias, canonical, rule, reason, evidence, source, observed_at, reader }], problems, summary }; no
 * manifest is no rows and `summary.absent`.
 */
export async function readClusters(manifest, ids, { read, readRanges, set = CLUSTER_SETS.accepted }) {
    const problems = [], summary = { ids: 0, reads: 0, bytes: 0, rows: 0 };
    const text = await read(manifest);
    // No manifest is no clusters yet (a Drive the clusters were not written to): the graph reads its other sources.
    if (text === null || text === undefined) return { rows: [], problems: [], summary: { ...summary, absent: true } };
    const row = csvObjects(text).find((r) => r.set === set);
    if (!row) return { rows: [], problems: [{ source: manifest, error: `no ${set} set` }], summary };
    const dir = manifest.split('/').slice(0, -1).join('/'), at = (p) => (dir ? `${dir}/${p}` : p);
    const shards = Number(row.shards), partBytes = nums(row.part_bytes);
    const found = new Map(), done = new Set();
    const round = async (keys) => {
        const want = [...new Set(keys)].filter((k) => k && !done.has(k));
        if (!want.length || !(shards > 0)) return;
        for (const k of want) done.add(k);
        const byPart = new Map();
        for (const i of new Set(want.map((k) => keyHash(k) % shards))) { const s = span(row, i); if (s.length) (byPart.get(s.part) ?? byPart.set(s.part, []).get(s.part)).push(s); }
        const asks = [...byPart].map(([part, spans]) => ({ part, spans, path: at(clusterFile(set, part)) }));
        const got = asks.length ? await readRanges(asks.map((a) => ({ path: a.path, ranges: a.spans.map(({ offset, length }) => ({ offset, length })) }))) : [];
        for (const [i, a] of asks.entries()) {
            const g = got[i];
            summary.reads += a.spans.length;
            if (!g) { problems.push({ source: a.path, error: 'no such file' }); continue; }
            if (g.size !== partBytes[a.part]) { problems.push({ source: a.path, error: `the clusters are ${g.size} bytes, not the ${partBytes[a.part]} the manifest names: they are being rebuilt` }); continue; }
            for (const [j] of a.spans.entries()) {
                const body = dec.decode(g.bytes[j]);
                summary.bytes += body.length;
                for (const r of csvObjects(CLUSTER_HEADER + body)) {
                    if (!want.includes(r.key)) continue;
                    // The line filed under the alias is the whole row; the one under the canonical names the two ids.
                    const { key, ...rest } = r, k = `${rest.alias}\u0000${rest.canonical}`;
                    if (!found.has(k) || key === rest.alias) found.set(k, rest);
                }
            }
        }
    };
    summary.ids = new Set(ids).size;
    await round(ids);
    await round([...found.values()].map((r) => r.canonical));
    const rows = [...found.values()];
    summary.rows = rows.length;
    return { rows, problems, summary };
}

/**
 * Cluster rows over the identity a graph reads whole (`{ canonical, aliases }` of ./identity.js sameAsClusters): a
 * cluster that holds an id the identity already names joins that node (the world-model's `wikidata:Q312` and
 * `lei:HWUP…` join the company record that names them); a cluster that holds ids of two such nodes joins neither and
 * is a problem. → { rows: [{ alias, canonical }] to add to the identity's rows, problems: string[] }.
 */
export function clusterRowsOver(identity, rows) {
    const byCanonical = new Map();
    for (const r of rows) (byCanonical.get(r.canonical) ?? byCanonical.set(r.canonical, new Set([r.canonical])).get(r.canonical)).add(r.alias);
    const out = [], problems = [];
    for (const [canonical, members] of byCanonical) {
        const known = new Set([...members].map((m) => identity.canonical.get(m) ?? (identity.aliases.has(m) ? m : null)).filter(Boolean));
        if (known.size > 1) { problems.push(`the cluster of ${canonical} holds ids of ${[...known].sort().join(' and ')}: it joins neither`); continue; }
        const target = known.size ? [...known][0] : canonical;
        for (const m of [...members].sort()) if (m !== target && !identity.canonical.has(m)) out.push({ alias: m, canonical: target });
    }
    return { rows: out, problems };
}

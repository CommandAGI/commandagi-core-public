/**
 * Sanctions lists as rules (docs/statistics.md § sanctions as nodes; owner 2026-11-03: laws, sanctions, lobbying and
 * courts are nodes). A list is a rule node (`records/rules/sanctions/<list>.csv`), a listing is an entry
 * (`<list>-entries.csv`), and `relations/sanctioned-by/<list>.csv` joins an entity to the entry that names it. The join
 * is by the structured identifiers a list gives (an IMO number, an LEI, a registration or tax number, an aircraft
 * serial) and by nothing else: no name is ever matched. An entry with no such id, or with one nothing here holds, stays
 * unjoined and is counted. The input is the records of the `ofac-sdn`, `un-sanctions` and `eu-sanctions` adapters.
 * Pure: no network, no Drive.
 */
import { companyId } from './identity.js';
import { normalizeValue } from './same-as-clusters.js';

export const SANCTIONED_BY = 'sanctioned-by';

/** The lists, each a rule node: who issues it, on what basis, where it is published. */
export const SANCTION_LISTS = Object.freeze({
    'ofac-sdn': {
        issuer: 'US Department of the Treasury, Office of Foreign Assets Control', basis: 'Executive orders and statutes OFAC administers (31 CFR chapter V)',
        url: 'https://ofac.treasury.gov/specially-designated-nationals-and-blocked-persons-list-sdn-human-readable-lists', classes: ['sanctions.ofac.sdn', 'sanctions.ofac.sdn.removed'],
    },
    'un-sanctions': {
        issuer: 'United Nations Security Council', basis: 'Security Council resolutions under Chapter VII of the UN Charter',
        url: 'https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list', classes: ['sanctions.un.individual', 'sanctions.un.entity'],
    },
    'eu-sanctions': {
        issuer: 'Council of the European Union, with the European Commission', basis: 'Council decisions (CFSP) and regulations under Article 215 of the Treaty on the Functioning of the EU',
        url: 'https://data.europa.eu/data/datasets/consolidated-list-of-persons-groups-and-entities-subject-to-eu-financial-sanctions', classes: ['sanctions.eu.person', 'sanctions.eu.entity'],
    },
});

export const LIST_COLUMNS = Object.freeze(['list', 'issuer', 'basis', 'url', 'classes', 'entries', 'joined', 'unjoined', 'no_ids', 'source', 'observed_at', 'reader']);
export const ENTRY_COLUMNS = Object.freeze(['entry', 'kind', 'name', 'programmes', 'listed', 'delisted', 'ids', 'joined', 'evidence', 'source', 'observed_at', 'reader']);
export const SANCTIONED_BY_COLUMNS = Object.freeze(['subject', 'object', 'kind', 'valid_from', 'valid_to', 'via', 'list', 'entry', 'name', 'units', 'evidence', 'source', 'observed_at', 'reader']);

/** The file of a list's rule node, its entries, and the edges that join entities to them. */
export const sanctionFiles = (list) => ({ list: `records/rules/sanctions/${list}.csv`, entries: `records/rules/sanctions/${list}-entries.csv`, edges: `relations/${SANCTIONED_BY}/${list}.csv` });
export const entryAddress = (list, entry) => `${sanctionFiles(list).entries}#${entry}`;

/**
 * The one row of a list's rule node. `counts` is sanctionedByRows' count of its entries: an answer that walks to no
 * listed entity says how many entries no id joined, because those entries could name it (./exposure.js).
 */
export function listRow(list, { observedAt, reader, counts }) {
    const l = SANCTION_LISTS[list];
    if (!l) throw new Error(`no sanctions list ${list}`);
    const c = counts ? { entries: counts.entries, joined: counts.joined, unjoined: counts.unjoined, no_ids: counts.noIds } : { entries: '', joined: '', unjoined: '', no_ids: '' };
    return { list, issuer: l.issuer, basis: l.basis, url: l.url, classes: l.classes.join(' '), ...c, source: l.url, observed_at: observedAt, reader };
}

const day = (t) => (/^\d{4}-\d{2}-\d{2}/.exec(String(t ?? ''))?.[0] ?? '');
const normImo = (v) => (/^\d{7}$/.test(String(v).trim()) ? String(v).trim() : null);
const slug = (s) => String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** OFAC prints a country by name; these are the registers' countries (ISO 3166-1 alpha-2). */
const COUNTRY_NAMES = Object.freeze({ russia: 'RU', 'russian-federation': 'RU', 'united-kingdom': 'GB', 'great-britain': 'GB', uk: 'GB' });
const iso2 = (country) => {
    const c = String(country ?? '').trim();
    return /^[A-Za-z]{2}$/.test(c) && c !== '00' ? c.toUpperCase() : COUNTRY_NAMES[slug(c)] ?? null;
};

/** The check digit of an OGRN (13 digits) or OGRNIP (15), by its published rule: the leading digits mod 11 (13) or 13 (15), then mod 10. */
const ogrnOk = (v) => (/^\d{13}$/.test(v) && Number(BigInt(v.slice(0, 12)) % 11n) % 10 === Number(v[12])) || (/^\d{15}$/.test(v) && Number(BigInt(v.slice(0, 14)) % 13n) % 10 === Number(v[14]));
/** The check digits of an INN (10 digits for an organisation, 12 for a person), by the published weights. */
function innOk(v) {
    const sum = (w) => w.reduce((t, k, i) => t + k * Number(v[i]), 0) % 11 % 10;
    if (/^\d{10}$/.test(v)) return sum([2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(v[9]);
    if (/^\d{12}$/.test(v)) return sum([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(v[10]) && sum([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(v[11]);
    return false;
}

/**
 * A registration or tax number as the id of the register that issued it, in the namespace the world-model's clusters
 * name it by (./same-as-clusters.js UNIQUE_NAMESPACES): an OGRN or an INN of Russia, a Companies House number of the
 * UK. The number must pass its register's own grammar, or it is not read as that register's. Any other number keeps its
 * country (the same number in two countries names two things): `regnum:<iso2>:<number>`, which nothing here holds.
 */
export function registerId(scheme, country, number) {
    const n = String(number ?? '').replace(/\s+/g, ''), cc = iso2(country);
    if (!/[0-9A-Za-z]{3}/.test(n)) return null;
    if (cc === 'RU' && scheme === 'regnum' && ogrnOk(n)) return `ru_ogrn:${n}`;
    if (cc === 'RU' && scheme === 'taxid' && innOk(n)) return `ru_inn:${n}`;
    if (cc === 'GB' && scheme === 'regnum') { const v = normalizeValue('gb_company_number', n); if (v) return `gb_company_number:${v}`; }
    return `${scheme}:${(cc ?? 'unstated').toLowerCase()}:${n}`;
}

/** A SWIFT/BIC code (ISO 9362): 8 or 11 characters, spaces removed, in the cluster namespace's spelling. */
function swiftId(v) {
    const s = String(v ?? '').toUpperCase().replace(/\s+/g, '');
    return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(s) ? `swift:${normalizeValue('swift', s)}` : null;
}

/**
 * OFAC writes identifiers in its remarks as `;`-separated `Label value` fields. Only the labels that are identifiers
 * are read, anchored at the field's start: free text is never searched. A registration or tax number keeps the
 * country OFAC prints in brackets, because the same number in two countries names two things.
 */
function ofacIds(remarks) {
    const out = [];
    for (const field of String(remarks ?? '').split(';').map((f) => f.trim()).filter(Boolean)) {
        let m;
        if ((m = /^Vessel Registration Identification IMO (\S+)$/.exec(field))) { const v = normImo(m[1]); if (v) out.push(`imo:${v}`); }
        // OFAC prints an LEI as `Legal Entity Number` (184 entries of the list on 2026-11-05); `LEI` and
        // `Legal Entity Identifier` are ISO 17442's names for it.
        else if ((m = /^(?:LEI|Legal Entity Identifier(?: \(LEI\))?|Legal Entity Number)(?: No\.)? (\S+)$/.exec(field))) { const v = companyId('lei', m[1]); if (v) out.push(v); }
        else if ((m = /^(Registration Number|Tax ID No\.) (\S+?)(?: \(([^)]+)\))?$/.exec(field)))
            out.push(registerId(m[1] === 'Registration Number' ? 'regnum' : 'taxid', m[3], m[2]));
        else if ((m = /^Aircraft Manufacturer's Serial Number \(MSN\) (\S+)$/.exec(field))) out.push(`msn:${m[1]}`);
    }
    return out;
}

/**
 * EU identification rows (`type`, `number`, `country`, `knownFalse`): the types that name an organisation or a vessel
 * (`imo`, `lei`, `regnumber`, `taxid`, `fiscalcode`, `swiftbic`). A number the list marks known false is no id. The other
 * types (passport, national card, driving licence, VAT, the Chinese social credit code) name a person's document or a
 * register the world-model does not hold, and join nothing.
 */
function euIds(identifications) {
    const out = [];
    for (const { type, number, country, knownFalse } of identifications ?? []) {
        const t = String(type ?? '').toLowerCase(), n = String(number ?? '').trim();
        if (!n || knownFalse) continue;
        if (t === 'imo') out.push(normImo(n) && `imo:${normImo(n)}`);
        else if (t === 'lei') out.push(companyId('lei', n));
        else if (t === 'regnumber') out.push(registerId('regnum', country, n));
        else if (t === 'taxid' || t === 'fiscalcode') out.push(registerId('taxid', country, n));
        else if (t === 'swiftbic') out.push(swiftId(n));
    }
    return out;
}

/**
 * The structured ids one adapter record gives, deduplicated. The UN list's schema has an identity document for an
 * individual (a passport, a national identification number: a person's, never an organisation's) and none for an
 * entity, so a UN record gives no id.
 */
export function structuredIds(record) {
    const d = record.data ?? {};
    const ids = record.class?.startsWith('sanctions.ofac.') ? ofacIds(d.remarks) : record.class?.startsWith('sanctions.eu.') ? euIds(d.identifications) : [];
    return [...new Set(ids.filter(Boolean))];
}

/** The EU entries that name a UN entry by its reference (`Entity_UnitedNationId`), the same reference the UN list prints. → { eu, un, linked } */
export function crossListLinks(records) {
    const un = new Set(records.filter((r) => r.class?.startsWith('sanctions.un.') && r.data?.reference).map((r) => r.data.reference));
    const eu = records.filter((r) => r.class?.startsWith('sanctions.eu.') && r.data?.un);
    return { eu: eu.length, un: un.size, linked: eu.filter((r) => un.has(r.data.un)).length };
}

/** The namespaces whose value a cluster's link can name for a register id (`shared-id:<namespace>`). */
const REGISTER_NAMESPACES = new Set(['ru_ogrn', 'ru_inn', 'gb_company_number', 'swift']);
const SHARED_REASON = /^([a-z0-9_]+):(\S+?)(?:@\S*)? \([^)]*\)$/;

/**
 * An index from register ids to the cluster that holds them, from the world-model's same-as cluster rows
 * (`{ rule, reason, canonical }`, ./same-as-clusters.js): a `shared-id:ru_inn` row's reason is `ru_inn:7707083893 (rules)`,
 * the value the two ids it joined both carry. A register id is then the cluster's canonical id. A value two clusters
 * carry (a break) maps to neither. The cluster rows carry no value for a link made another way, so such a number is not found.
 */
export function clusterRegisterIndex(rows) {
    const index = new Map(), clash = new Set();
    for (const r of rows) {
        if (!String(r.rule ?? '').startsWith('shared-id:') || !REGISTER_NAMESPACES.has(r.rule.slice(10))) continue;
        const m = SHARED_REASON.exec(r.reason ?? '');
        if (!m || m[1] !== r.rule.slice(10)) continue;
        const value = normalizeValue(m[1], m[2]);
        if (value === null) continue;
        const id = `${m[1]}:${value}`;
        if (index.has(id) && index.get(id) !== r.canonical) clash.add(id);
        else index.set(id, r.canonical);
    }
    for (const id of clash) index.delete(id);
    return index;
}

const listOf = (cls) => Object.keys(SANCTION_LISTS).find((l) => SANCTION_LISTS[l].classes.includes(cls)) ?? null;

/**
 * The entries of each list as it stands: the newest record of each entry (`about`). An OFAC removal closes the entry
 * at the day OFAC published it; a listing read after the removal opens it again. `source` is the URL each list was
 * read from. → Map<list, entry rows>; a row carries `ids` as an array and the `at` it was read at.
 */
export function listEntries(records, { source = {}, observedAt, reader }) {
    const by = new Map();
    for (const r of records) {
        const list = listOf(r.class);
        if (!list || !r.about) continue;
        const key = `${list}\u0000${r.about}`, cur = by.get(key) ?? { list, listing: null, removal: null };
        if (r.class.endsWith('.removed')) { if (!cur.removal || r.at > cur.removal.at) cur.removal = r; }
        else if (!cur.listing || r.at > cur.listing.at) cur.listing = r;
        by.set(key, cur);
    }
    const out = new Map(Object.keys(SANCTION_LISTS).map((l) => [l, []]));
    for (const { list, listing, removal } of by.values()) {
        const r = listing ?? removal, d = r.data;
        const closed = removal && (!listing || removal.at >= listing.at) ? day(removal.at) : '';
        const programmes = d.programs ?? d.programmes ?? (d.regime ? [d.regime] : []);
        out.get(list).push({
            entry: r.about, kind: d.type ?? (/\.(individual|person)$/.test(r.class) ? 'individual' : 'entity'),
            name: d.name ?? d.names?.[0] ?? '', programmes: programmes.join(' '), listed: day(d.listed ?? d.designated ?? ''), delisted: closed,
            ids: listing ? structuredIds(listing) : [], joined: 0,
            evidence: `${list}@${r.key}`, source: source[list] ?? SANCTION_LISTS[list].url, observed_at: observedAt, reader, at: r.at,
        });
    }
    for (const rows of out.values()) rows.sort((a, b) => a.entry.localeCompare(b.entry, 'en', { numeric: true }));
    return out;
}

/** Schemes whose node is the identifier itself: the graph already names `imo:` and `lei:` nodes (company-graph.js). */
const SELF_NODES = new Set(['imo', 'lei']);

/**
 * Join entries to entities by id only. `index` maps an id (`lei:…`) to the entity that holds it (a company record
 * `records/companies/<slug>`): the record is the node when one lists the LEI, else the `lei:` or `imo:` node is. The
 * other schemes (`regnum`, `taxid`, `msn`) join only through `index`. An entry whose ids reach two entities is not
 * joined and is a problem: a break is not guessed. Sets each entry's `joined` to 1 when it has an edge.
 * → { rows, counts: { entries, joined, unjoined, noIds }, problems }.
 */
export function sanctionedByRows(list, entries, { index = new Map(), observedAt, reader }) {
    const rows = [], problems = [];
    let joined = 0, noIds = 0;
    for (const e of entries) {
        e.joined = 0;
        if (!e.ids.length) { noIds++; continue; }
        const hits = new Map();
        for (const id of e.ids) {
            const node = index.get(id) ?? (SELF_NODES.has(id.split(':')[0]) ? id : null);
            if (node && !hits.has(node)) hits.set(node, id);
        }
        if (hits.size > 1) { problems.push(`${list} ${e.entry}: its ids name ${[...hits.keys()].join(' and ')}`); continue; }
        if (!hits.size) continue;
        const [[subject, via]] = hits;
        e.joined = 1; joined++;
        rows.push({
            subject, object: entryAddress(list, e.entry), kind: e.programmes, valid_from: e.listed, valid_to: e.delisted, via, list, entry: e.entry, name: e.name,
            units: '', evidence: `${sanctionFiles(list).entries}#${e.entry} ${e.evidence}`, source: e.source, observed_at: observedAt, reader,
        });
    }
    return { rows, counts: { entries: entries.length, joined, unjoined: entries.length - joined, noIds }, problems };
}

/** The entity index of company records (`{ record, org }`): each LEI a record names is that record. */
export function recordIndex(records) {
    const index = new Map();
    for (const { record, org } of records) {
        const lei = companyId('lei', org?.identity?.ids?.lei);
        if (lei) index.set(lei, record);
    }
    return index;
}

/** An entry as the entries file holds it (`ids` joined by a space; `at` is not a column). */
export const entryFileRow = ({ ids, at, ...e }) => ({ ...e, ids: ids.join(' ') });

/** A graph source over a list's `sanctioned-by` file: each row an edge from the entity to the entry that names it. */
export const sanctionedBySource = (list) => ({
    path: sanctionFiles(list).edges, ext: '.csv',
    edges: { from: 'subject', to: 'object', kind: `=${SANCTIONED_BY}`, label: 'kind' },
});

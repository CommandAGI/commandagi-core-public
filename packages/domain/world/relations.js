/**
 * Control and holding edges (docs/statistics.md § relations; docs/namespace.md § CommandAGI's Drive by kind): the
 * world-model's assertions about who controls a company and who holds its securities, as rows of
 * `relations/<predicate>/<company slug>.csv` in the Drive. Association (`same-as`, ./identity.js) is a predicate of
 * its own; control (`insider-of`) and holding (`holds`) are kept apart from it and from each other. Each row is one
 * edge's state at one time, with its units, its evidence pinned and the program that read it. A row is never merged
 * into another: two filings that disagree are two rows, and the graph keeps both as observations of one edge.
 * Pure: no network, no Drive.
 */
import { historyOfFilingQuarters } from './node-history.js';

/** The predicates this module writes, each a folder of `relations/`. */
export const CONTROL = 'insider-of';
export const HOLDS = 'holds';
export const ISSUED_BY = 'issued-by';

/**
 * The class of every relation predicate (owner, 2026-11-03: control edges apart from association). One declared table
 * over the structured predicate, never over free text:
 *   control      who decides for whom (a parent consolidates a child, an insider acts in a company)
 *   holding      who holds what (a position, a stake, a property interest)
 *   role         a person's part in an organisation (holds-role, member-of, committee-member)
 *   containment  a thing within another (within, part-of, located-in)
 *   identity     ids that name one thing (same-as, has-lei, maps-to)
 *   association  anything else that relates two things (near, filed-by, produces, supports, sanctioned-by: ./sanctions.js, applies-to: ./tariffs.js, amends: ./federal-rules.js)
 * `head` is the end of a directed class that holds the control or the holding: `subject` (`A controls B`) or `object`
 * (`A ultimately-consolidated-by B`). A predicate is written with `-` or `_` (the world-model's spelling): both are one.
 */
export const RELATION_CLASSES = Object.freeze(['control', 'holding', 'role', 'containment', 'identity', 'association']);
const CLASS_TABLE = {
    control: {
        subject: ['controls', 'insider-of', 'operates'],
        // ISO 10383's `venue-operator` row is `mic:<venue> venue-operator lei:<operator>`: the object operates the venue.
        object: ['ultimately-consolidated-by', 'directly-consolidated-by', 'acts-for-or-on-behalf-of', 'subfund-of', 'fund-managed-by', 'venue-operator', 'parent-org'],
    },
    holding: {
        subject: ['owns', 'holds', 'reported-holding', 'regulatory-high-holder', 'feeder-fund-of'],
        object: ['property-in-interest-of', 'owned-by'],
    },
    role: [
        'holds-role', 'holds-position', 'position-holder', 'director-of', 'employed-by', 'principal-executive-officer-of', 'leader-or-official-of',
        'role-in-organization', 'role-affiliation', 'significant-role-in', 'member-of', 'member-of-organization', 'committee-member', 'committee-assignment', 'cabinet-member-party',
    ],
    containment: ['within', 'part-of', 'located-in', 'in-region', 'within-cbsa', 'within-balancing-authority', 'contains-resource', 'registered-in', 'branch-of', 'international-branch-of', 'contains', 'uses-part', 'subclass-of', 'channel-of'],
    identity: ['same-as', 'asserted-same-as', 'identified-by', 'identifier-assignment', 'same-designation-as', 'corresponds-to', 'maps-to', 'alias', 'has-lei'],
    association: [
        'issued-by', 'active-in-congresses', 'cbsa-county-status', 'cbsa-type', 'published-mic-status', 'parent-reporting-exception', 'affiliated-with', 'air-route-to', 'associate-of', 'associated-country', 'authored', 'authorized-committee-of', 'citizenship', 'classified-as', 'conflict-in',
        'consumes', 'contacted-government-entity', 'contiguous-with', 'cosponsored-measure', 'describes-location', 'dyad-of-conflict', 'dyad-side-a', 'dyad-side-b',
        'family-member-of', 'fec-candidate', 'filed-by', 'filed-by-lobbyist', 'filed-on-behalf-of', 'flag-state', 'flow-destination', 'flow-source', 'funded-by', 'index-constituent',
        'institution-lineage-ancestor', 'issued-document-by', 'issuer-listing', 'issuer-security', 'last-known-affiliation', 'linked-to', 'listed-on', 'listing-security',
        'listing-venue', 'lobbied-for-client', 'lobbied-linked-bill', 'lobbies-for', 'mentioned-in-listing-narrative', 'methodology-document', 'mic-operating-venue',
        'migration-flow', 'nationality', 'opposes-candidate', 'participates-in-conflict', 'party', 'party-affiliation', 'position-instrument', 'primary-listing',
        'principal-campaign-committee', 'principal-committee', 'produces', 'provides-support-to', 'published-by', 'rail-connects-to', 'referred-to-committee',
        'related-measure', 'represents', 'research-affiliation', 'serves-airport', 'sponsored-measure', 'subject-to-sanctions-program', 'sanctioned-by', 'applies-to', 'amends', 'succeeded-by', 'successor-entity',
        'supports-candidate', 'transports-resource', 'waterway-connects-to', 'involves', 'reported-by', 'advances', 'moves',
        'depends-on', 'imports', 'links-to', 'refers-to', 'references', 'placed-in', 'defined-by', 'modelled-by', 'run-of', 'forked-from',
        'cites', 'authored-by', 'has-topic', 'derived-from', 'is-supplement-to', 'supplied-by', 'instance-of', 'in-industry',
    ],
};
/** predicate → { class, head }; `head` is null for a class with no direction. */
export const PREDICATE_CLASSES = (() => {
    const out = new Map();
    for (const [cls, v] of Object.entries(CLASS_TABLE))
        for (const [head, list] of Array.isArray(v) ? [[null, v]] : Object.entries(v))
            for (const p of list) {
                if (out.has(p)) throw new Error(`relation predicate ${p} is classed twice`);
                out.set(p, Object.freeze({ class: cls, head }));
            }
    return out;
})();

const predicateKey = (p) => String(p ?? '').trim().toLowerCase().replace(/_/g, '-');

/** The class and head of a predicate (`holds_role` or `holds-role`); null when the table does not name it. */
export function relationClass(predicate) {
    return PREDICATE_CLASSES.get(predicateKey(predicate)) ?? null;
}

/** The predicates of a list (a folder listing of `relations/`, a graph's edge kinds) that the table does not class. */
export function unclassedPredicates(predicates) {
    return [...new Set(predicates.map(predicateKey).filter(Boolean))].filter((p) => !PREDICATE_CLASSES.has(p)).sort();
}

/** The columns every relation row of an edge begins and ends with. */
const HEAD = ['subject', 'object', 'kind', 'valid_from', 'valid_to'];
const TAIL = ['units', 'evidence', 'source', 'observed_at', 'reader'];

/**
 * `insider-of`: a person (or an entity) that filed a Form 3, 4 or 5 for a company, at each quarter end from its first
 * filing to the newest quarter the company's Insiders.csv covers. `kind` is the role of its newest filing
 * (`director`, `officer`, `ten-percent-owner`, `other`, joined by `+`); `director`, `officer` and `owner` are those
 * roles as 0 or 1. `active`, `filings`, `since` and `t` are read from the filings up to that quarter only
 * (node-history.js historyOfFilingQuarters).
 */
export const INSIDER_OF_COLUMNS = Object.freeze([...HEAD, 'active', 'filings', 'since', 't', 'director', 'officer', 'owner', 'role_as_of', 'subject_cik', ...TAIL]);
const INSIDER_UNITS = 'active=1 filings={quarter} since=a t=a director=1 officer=1 owner=1';

/**
 * `holds`: a position an institutional investment manager reported on Form 13F at a quarter's end. `kind` is the
 * position: `shares`, `principal` (a debt security, its quantity in dollars of principal), `call` or `put` (an option
 * on the security: the quantity is the underlying shares). `quantity` and `value` are as filed; `value` is in US
 * dollars (a filing made before 2023-01-03 reported thousands, already multiplied: the sec-13f adapter's rule).
 */
export const HOLDS_COLUMNS = Object.freeze([...HEAD, 'security', 'quantity', 'value', 'accession', 'form', 'filed', ...TAIL]);

/**
 * `issued-by`: a security (`cusip:<9>`) and the company record that issued it, by OpenFIGI's statement of the CUSIP's
 * ticker and the record's listing of that ticker (cusipIssuers). OpenFIGI dates no mapping: `valid_from` and
 * `valid_to` are empty, and `observed_at` is when OpenFIGI was asked. A `holds` row names the row it rests on.
 */
export const ISSUED_BY_COLUMNS = Object.freeze([...HEAD, 'ticker', 'figi', ...TAIL]);

export const COLUMNS = Object.freeze({ [CONTROL]: INSIDER_OF_COLUMNS, [HOLDS]: HOLDS_COLUMNS, [ISSUED_BY]: ISSUED_BY_COLUMNS });

/** The roles a Form 3, 4 or 5 names (`RPTOWNER_RELATIONSHIP`), as a relation's kinds. */
const ROLES = { Director: 'director', Officer: 'officer', TenPercentOwner: 'ten-percent-owner', Other: 'other' };

/** The file of a predicate's rows about one company record: `relations/<predicate>/<slug>.csv`. */
export function relationFile(predicate, record) {
    const slug = /^records\/companies\/([^/]+)$/.exec(String(record ?? '').replace(/\/$/, ''))?.[1];
    if (!COLUMNS[predicate] || !slug) throw new Error(`a relation file is of a predicate (${Object.keys(COLUMNS).join(', ')}) and a company record (records/companies/<slug>), not ${predicate} ${record}`);
    return `relations/${predicate}/${slug}.csv`;
}

/**
 * The `insider-of` rows of one record's Insiders.csv (its rows as objects, verbatim). `version` is the Drive's
 * version of that file (its SHA-256), pinned in every row with the filer's CIK:
 * `records@<record>/Insiders.csv@sha256:…#cik:<10 digits>`. A row that names a person record is that record
 * (`records/people/<slug>`); else the subject is the filer's CIK. → { rows, problems }.
 */
export function insiderOfRows({ record, version, rows }, { observedAt, reader }) {
    if (!version) throw new Error(`${record}: the version of its Insiders.csv is pinned in each relation`);
    const out = [], problems = [];
    const quarters = (r) => String(r.quarters ?? '').split(' ').filter(Boolean);
    const through = rows.flatMap(quarters).sort().at(-1);
    for (const row of rows) {
        const cik = /^\d{1,10}$/.test(String(row.cik ?? '').trim()) ? `cik:${String(row.cik).trim().padStart(10, '0')}` : null;
        const person = /^\.\.\/\.\.\/people\/[^/]+$/.test(row.person ?? '') ? `records/people/${row.person.slice('../../people/'.length)}` : null;
        if (!cik) { problems.push(`${record}/Insiders.csv: a row with no CIK (${JSON.stringify(row.name ?? '')})`); continue; }
        const named = String(row.relationship ?? '').split(',').map((r) => r.trim()).filter(Boolean);
        const unknown = named.filter((r) => !ROLES[r]);
        if (unknown.length || !named.length) { problems.push(`${record}/Insiders.csv ${cik}: relationship ${JSON.stringify(row.relationship ?? '')} is no Form 3, 4 or 5 role`); continue; }
        const kind = named.map((r) => ROLES[r]).join('+');
        const evidence = `records@${record}/Insiders.csv@${version}#${cik}`;
        for (const o of historyOfFilingQuarters(quarters(row), { through, relationship: row.relationship })) {
            out.push({
                subject: person ?? cik, object: record, kind, valid_from: o.at.slice(0, 10), valid_to: o.at.slice(0, 10),
                ...o.values, role_as_of: row['last filed'] ?? '', subject_cik: cik,
                units: INSIDER_UNITS, evidence, source: row.source ?? '', observed_at: observedAt, reader,
            });
        }
    }
    return { rows: out, problems };
}

/** A ticker in one spelling: a class letter after `.`, `/`, `-` or a space is after `.` (`BRK/B`, `BRK-B` → `BRK.B`). */
export const tickerKey = (t) => String(t ?? '').trim().toUpperCase().replace(/[/\- ]+/g, '.');

/**
 * Which record issued each CUSIP, from OpenFIGI's answers and the records' listings. An answer is OpenFIGI's
 * statement that a CUSIP is a security with a ticker: only its US composite line (`exchCode` `US`) is read, the one
 * line of a US security across its venues. A record's listings (`org.json` `identity.listings[].symbol`) name its
 * tickers. A CUSIP whose answers name two tickers, or a ticker two records list, is a problem and resolves to
 * nothing: nothing is matched by name, and a break is not guessed.
 *   answers   [{ cusip, ticker, exchCode, figi, securityType, observedAt, evidence }]   evidence: the pin of OpenFIGI's
 *             statement; observedAt: when OpenFIGI was asked
 *   records   [{ record, org, version }]                      version: the Drive's version of its org.json
 * → { issuers: Map<cusip, { record, ticker, figi, securityType, observedAt, evidence }>, problems }.
 */
export function cusipIssuers(answers, records) {
    const problems = [], byTicker = new Map();
    for (const { record, org, version } of records)
        for (const l of org?.identity?.listings ?? []) {
            const t = tickerKey(l.symbol);
            if (!t) continue;
            const held = byTicker.get(t) ?? byTicker.set(t, new Map()).get(t);
            held.set(record, `records@${record}/org.json@${version}#identity.listings:${l.symbol}`);
        }
    for (const [t, held] of byTicker) if (held.size > 1) problems.push(`ticker ${t} is listed by ${[...held.keys()].join(' and ')}`);
    const tickers = new Map();
    for (const a of answers) {
        if (a.exchCode !== 'US' || !a.cusip || !a.ticker) continue;
        const m = tickers.get(a.cusip) ?? tickers.set(a.cusip, new Map()).get(a.cusip);
        if (!m.has(tickerKey(a.ticker))) m.set(tickerKey(a.ticker), a);
    }
    const issuers = new Map();
    for (const [cusip, m] of tickers) {
        if (m.size > 1) { problems.push(`CUSIP ${cusip} is answered with ${[...m.keys()].join(' and ')}`); continue; }
        const [[ticker, a]] = m;
        const held = byTicker.get(ticker);
        if (!held || held.size !== 1) continue;
        const [[record, listing]] = held;
        issuers.set(cusip, { record, ticker, figi: a.figi ?? '', securityType: a.securityType ?? '', observedAt: a.observedAt ?? '', evidence: `${a.evidence} ${listing}` });
    }
    return { issuers, problems };
}

/** A 13F position's kind: its put or call, else what its quantity counts (`SH` shares, `PRN` principal). */
function positionKind(h) {
    const pc = String(h.putCall ?? '').toLowerCase();
    if (pc === 'put' || pc === 'call') return pc;
    return h.sharesType === 'PRN' ? 'principal' : 'shares';
}

/**
 * The holdings of sec-13f records (`sec.holding.13f`, one a row of a filing's information table) as positions: the
 * rows of one filing, CUSIP, put or call and SH or PRN are one position, their shares and values summed (a manager
 * splits a position across its other managers). This is the world-model's own aggregation of the same tables
 * (`sec_ownership_datasets`' `reported_holding`), so the two readers give one position the same numbers. `evidence`
 * pins the rows: `sec-13f@<accession>#row:1,2`.
 */
export function holdingsOfRecords(records) {
    const by = new Map();
    for (const r of records) {
        if (r?.class !== 'sec.holding.13f') continue;
        const d = r.data, id = [d.accession, d.cusip, d.putCall ?? '-', d.sharesType ?? 'SH'].join(':');
        const h = by.get(id);
        if (!h) by.set(id, { manager: d.manager, accession: d.accession, form: d.form, period: d.period, filed: d.filed, cusip: d.cusip, shares: d.shares, sharesType: d.sharesType ?? 'SH', putCall: d.putCall ?? null, value: d.value, rows: [d.row] });
        else { h.shares += d.shares; h.value += d.value; h.rows.push(d.row); }
    }
    return [...by.values()].map(({ rows, ...h }) => ({ ...h, evidence: `sec-13f@${h.accession}#row:${rows.sort((a, b) => a - b).join(',')}` }));
}

/**
 * A world-model `reported_holding` assertion (`sec_13f_history`, `sec_ownership_datasets`: one position of one filing,
 * id `sec13f:<accession>:<cusip>:<Put|Call|->:<SH|PRN>`) as a holding of the same shape; `pin` is its
 * `dataset@stage@version#<id>`. Null when it is no such assertion.
 */
export function holdingOfAssertion(a, pin) {
    if (a?.predicate !== 'reported_holding' || !String(a.object ?? '').startsWith('cusip:')) return null;
    const [, , , putCall, sharesType] = String(a.id).split(':'), at = a.attributes ?? {};
    return {
        manager: String(a.subject).replace(/^sec:cik:/, ''), accession: at.accession, form: at.form, period: a.valid_from, filed: a.observed_at,
        cusip: a.object.slice('cusip:'.length).toUpperCase(), shares: at.shares ?? at.principal_amount, sharesType: sharesType ?? 'SH',
        putCall: putCall && putCall !== '-' ? putCall : null, value: at.value_usd, evidence: pin,
    };
}

/** The `issued-by` rows of cusipIssuers' answer, by CUSIP. */
export function issuedByRows(issuers, { reader, source }) {
    return [...issuers].sort(([a], [b]) => a.localeCompare(b)).map(([cusip, i]) => ({
        subject: `cusip:${cusip}`, object: i.record, kind: i.securityType, valid_from: '', valid_to: '', ticker: i.ticker, figi: i.figi,
        units: '', evidence: i.evidence, source, observed_at: i.observedAt, reader,
    }));
}

/**
 * The `holds` rows of 13F holdings whose CUSIP a record issued. A holding is the sec-13f adapter's record data
 * (`sec.holding.13f`: manager, accession, form, period, filed, cusip, shares, sharesType, putCall, value) with the
 * pin of where it was read (`evidence`). Every row's evidence is that pin, then the `issued-by` row it rests on
 * (`relations/issued-by/<slug>.csv#cusip:<9>`). A holding of a CUSIP no record issued is not a row here: it is
 * counted. → { rows, unresolved }.
 */
export function holdsRows(holdings, issuers, { observedAt, reader, source }) {
    const rows = [];
    let unresolved = 0;
    for (const h of holdings) {
        const issuer = issuers.get(String(h.cusip ?? '').toUpperCase());
        if (!issuer) { unresolved++; continue; }
        const kind = positionKind(h);
        rows.push({
            subject: `cik:${String(h.manager).padStart(10, '0')}`, object: issuer.record, kind,
            valid_from: h.period, valid_to: h.period, security: `cusip:${String(h.cusip).toUpperCase()}`,
            quantity: h.shares, value: h.value, accession: h.accession, form: h.form, filed: h.filed ?? '',
            units: `quantity=${kind === 'principal' ? 'USD' : '{shares}'} value=USD`,
            evidence: `${h.evidence} ${relationFile(ISSUED_BY, issuer.record)}#cusip:${String(h.cusip).toUpperCase()}`, source, observed_at: observedAt, reader,
        });
    }
    return { rows, unresolved };
}

/**
 * A graph source over one relation file: each row an observation, at `valid_to`, of the edge from its subject to its
 * object, of the predicate's kind; the rows of one edge (and, for `holds`, one security and position) are one edge
 * whose history is every row (docs/formats.md § graphs, "an edge's history").
 */
export function relationSource(path, predicate) {
    const values = predicate === HOLDS ? ['quantity', 'value'] : ['active', 'filings', 'since', 't', 'director', 'officer', 'owner'];
    return {
        path, ext: '.csv',
        edges: { from: 'subject', to: 'object', kind: `=${predicate}`, label: 'kind', ...(predicate === HOLDS ? { key: ['kind', 'security'] } : {}), history: { at: 'valid_to', values, source: 'evidence' } },
    };
}

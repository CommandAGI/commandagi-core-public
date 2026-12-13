/**
 * Federal Register rules as nodes (docs/statistics.md § Federal Register rules as nodes; owner 2026-11-03: laws,
 * sanctions, lobbying and courts are nodes). A final rule is one row of `records/rules/federal-register/<year>.csv`.
 * `relations/issued-by/federal-register.csv` joins it to the agencies the API names for it (`agency:<slug>`), and
 * `relations/amends/federal-register.csv` joins it to the CFR parts it lists (`cfr:<title>:<part>`), so a change of
 * rule sits in the graph beside the series it moves. Only the API's structured fields are read: `document_number`,
 * `type`, `agencies`, `cfr_references`, `effective_on` and `publication_date`. A title, an abstract and every other
 * free text are never read. Pure: no network, no Drive.
 */
export const ISSUED_BY = 'issued-by';
export const AMENDS = 'amends';

export const RULE_COLUMNS = Object.freeze(['document', 'type', 'published', 'effective', 'agencies', 'cfr', 'valid_from', 'valid_to', 'source', 'observed_at', 'reader']);
export const EDGE_COLUMNS = Object.freeze(['subject', 'object', 'kind', 'valid_from', 'valid_to', 'document', 'evidence', 'source', 'observed_at', 'reader']);
export const EVENT_COLUMNS = Object.freeze(['at', 'event', 'document', 'evidence', 'source', 'observed_at', 'reader']);

export const FR_SOURCE = 'https://www.federalregister.gov/api/v1/documents.json';

/** The files of one year's rules and the two edge files (each row carries its own window). */
export const ruleFiles = (year) => ({
    rules: `records/rules/federal-register/${year}.csv`,
    events: `events/rules/federal-register/${year}.jsonl`,
    issuedBy: `relations/${ISSUED_BY}/federal-register.csv`,
    amends: `relations/${AMENDS}/federal-register.csv`,
});
export const ruleAddress = (year, document) => `${ruleFiles(year).rules}#${document}`;
export const agencyNode = (slug) => `agency:${slug}`;
export const cfrNode = (ref) => `cfr:${ref}`;

/**
 * The rule rows of `federal-register.rule` records, by publication year → Map(year → rows). The window opens the day
 * the rule takes effect (its publication day when the API gives no effective date) and has no end: a later rule that
 * amends the same part is its own row, not a closing.
 */
export function ruleRows(records, { observedAt, reader }) {
    const byYear = new Map();
    for (const r of records) {
        const d = r.data;
        if (r.class !== 'federal-register.rule' || !d.document || !d.published) continue;
        const year = d.published.slice(0, 4);
        const rows = byYear.get(year) ?? [];
        rows.push({
            document: d.document, type: 'rule', published: d.published, effective: d.effective ?? '', agencies: (d.agencyNodes ?? []).join(' '), cfr: (d.cfr ?? []).join(' '),
            valid_from: d.effective || d.published, valid_to: '', source: `${FR_SOURCE}?conditions[type][]=RULE`, observed_at: observedAt, reader,
        });
        byYear.set(year, rows);
    }
    for (const [y, rows] of byYear) byYear.set(y, rows.sort((a, b) => a.published.localeCompare(b.published) || a.document.localeCompare(b.document)));
    return byYear;
}

/** `issued-by` and `amends` rows of rules (one year's rows). → { issuedBy, amends, counts }. */
export function edgeRows(rules, year, { observedAt, reader }) {
    const issuedBy = [], amends = [];
    let noAgency = 0, noCfr = 0;
    for (const r of rules) {
        const subject = ruleAddress(year, r.document), base = { subject, document: r.document, valid_to: '', source: r.source, observed_at: observedAt, reader };
        const agencies = r.agencies ? r.agencies.split(' ') : [], parts = r.cfr ? r.cfr.split(' ') : [];
        if (!agencies.length) noAgency++;
        if (!parts.length) noCfr++;
        for (const a of agencies) issuedBy.push({ ...base, object: agencyNode(a), kind: 'final-rule', valid_from: r.published, evidence: `federal-register:${r.document} agencies` });
        for (const p of parts) amends.push({ ...base, object: cfrNode(p), kind: 'final-rule', valid_from: r.valid_from, evidence: `federal-register:${r.document} cfr_references` });
    }
    return { issuedBy, amends, counts: { rules: rules.length, issuedBy: issuedBy.length, amends: amends.length, noAgency, noCfr } };
}

/** `published` the publication day; `effective` the effective day when the API gives one. */
export function ruleEvents(rules, { observedAt, reader }) {
    const out = [];
    for (const r of rules) {
        const base = { document: r.document, source: r.source, observed_at: observedAt, reader };
        out.push({ at: r.published, event: 'published', ...base, evidence: `federal-register:${r.document} publication_date` });
        if (r.effective) out.push({ at: r.effective, event: 'effective', ...base, evidence: `federal-register:${r.document} effective_on` });
    }
    return out.sort((a, b) => a.at.localeCompare(b.at) || a.document.localeCompare(b.document) || a.event.localeCompare(b.event));
}

/** The previous rows with the current ones laid over them by key: a re-read of a window changes its rows and keeps the others. */
export function mergeRows(previous, current, keyOf) {
    const map = new Map(previous.map((r) => [keyOf(r), r]));
    for (const r of current) map.set(keyOf(r), r);
    return [...map.values()];
}

/** The events as JSON Lines text. */
export const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');

/** A graph source over each edge file: each row an edge from the rule to its agency or CFR part. */
export const issuedBySource = () => ({ path: ruleFiles('').issuedBy, ext: '.csv', edges: { from: 'subject', to: 'object', kind: `=${ISSUED_BY}`, label: 'kind' } });
export const amendsSource = () => ({ path: ruleFiles('').amends, ext: '.csv', edges: { from: 'subject', to: 'object', kind: `=${AMENDS}`, label: 'kind' } });

/**
 * Tariff actions as rules (docs/statistics.md § tariff actions as nodes; owner 2026-11-03: laws, sanctions, lobbying and
 * courts are nodes). A chapter 99 heading of the HTS (9903.xx.xx: the additional duties of Section 301, Section 232 and
 * the like) is a rule node, one row of `records/rules/tariffs/<year>.csv`. `relations/applies-to/tariffs.csv` joins a
 * rule to the HS6 subheading (`hs:760110`) of a product line that names it. The join is the schedule's own
 * cross-reference and nothing else: a product line's footnote of type `endnote` whose whole value is `See 9903.xx.xx`
 * (and further headings), read by that grammar. A heading's description, a note's list of subheadings and every other
 * free text are never read, so a rule that only a note lists has no edge and is counted. Pure: no network, no Drive.
 */
export const APPLIES_TO = 'applies-to';

/**
 * The legal basis of a heading group, by the first two parts of the number. Only the groups whose descriptions the
 * 2026HTSRev22 export states plainly (China, U.S. note 20: Section 301; steel and aluminium: Section 232); the others
 * have an empty program.
 */
export const TARIFF_PROGRAMS = Object.freeze({
    '9903.88': { program: 'section-301', basis: 'Section 301 of the Trade Act of 1974, USTR action on China (U.S. note 20 to subchapter III of chapter 99)' },
    '9903.81': { program: 'section-232', basis: 'Section 232 of the Trade Expansion Act of 1962, steel articles' },
    '9903.82': { program: 'section-232', basis: 'Section 232 of the Trade Expansion Act of 1962, steel and aluminium derivative articles' },
    '9903.85': { program: 'section-232', basis: 'Section 232 of the Trade Expansion Act of 1962, aluminium articles' },
});

export const RULE_COLUMNS = Object.freeze(['heading', 'description', 'general', 'special', 'other', 'add_pct', 'group', 'program', 'basis', 'release', 'valid_from', 'valid_to', 'source', 'observed_at', 'reader']);
export const APPLIES_TO_COLUMNS = Object.freeze(['subject', 'object', 'kind', 'valid_from', 'valid_to', 'via', 'heading', 'hs6', 'hts', 'column', 'units', 'evidence', 'source', 'observed_at', 'reader']);
export const EVENT_COLUMNS = Object.freeze(['at', 'event', 'heading', 'program', 'release', 'evidence', 'source', 'observed_at', 'reader']);

export const HTS_SOURCE = 'https://hts.usitc.gov/reststop/exportList';

/** The files of one year's rules, the events beside them, and the edges (one file; each row carries its window). */
export const tariffFiles = (year) => ({ rules: `records/rules/tariffs/${year}.csv`, events: `events/rules/tariffs/${year}.csv`, edges: `relations/${APPLIES_TO}/tariffs.csv` });
export const ruleAddress = (year, heading) => `${tariffFiles(year).rules}#${heading}`;

const HEADING = /^9903\.\d{2}\.\d{2}$/;
const PRODUCT = /^\d{4}\.\d{2}/;
const hs6Of = (htsno) => String(htsno).replace(/\./g, '').slice(0, 6);

/**
 * The add-on of a rate column: `The duty provided in the applicable subheading + 25%` (also `plus`, and the schedule's
 * own spacing slips). Read by that column grammar; a column of another shape gives '' and is counted.
 */
export function addOnPct(general) {
    const m = /^The duty provided in\s?the applicable subheading\s*(?:\+|plus)\s*(\d+(?:\.\d+)?)%$/.exec(String(general ?? '').trim());
    return m ? m[1] : '';
}

/** The headings one endnote names, or null when its value is not a bare cross-reference. */
export function endnoteHeadings(footnote) {
    if (footnote?.type !== 'endnote') return null;
    const m = /^See ((?:9903\.\d{2}\.\d{2})(?:(?:,| and| or|, and|, or) 9903\.\d{2}\.\d{2})*)\.?$/.exec(String(footnote.value ?? '').trim());
    return m ? m[1].match(/9903\.\d{2}\.\d{2}/g) : null;
}

/**
 * The rule rows of a revision: every chapter 99 heading among the records of `tariff.hts.line`. `valid_from` is the
 * day the first revision this file saw it in starts (the export does not state an effective date in a field);
 * `valid_to` stays empty while a read still has the heading.
 */
export function ruleRows(records, { observedAt, reader }) {
    const rows = [];
    for (const r of records) {
        const d = r.data;
        if (!HEADING.test(d.htsno)) continue;
        const group = d.htsno.split('.').slice(0, 2).join('.'), p = TARIFF_PROGRAMS[group];
        rows.push({
            heading: d.htsno, description: d.description ?? '', general: d.general ?? '', special: d.special ?? '', other: d.other ?? '', add_pct: addOnPct(d.general), group,
            program: p?.program ?? '', basis: p?.basis ?? '', release: d.release, valid_from: d.releaseStart, valid_to: '',
            source: `${HTS_SOURCE}?from=${group.slice(0, 4)}`, observed_at: observedAt, reader,
        });
    }
    return rows.sort((a, b) => a.heading.localeCompare(b.heading, 'en', { numeric: true }));
}

/**
 * The `applies-to` edges: for each product line (a number of six digits or more outside chapter 99) and each heading
 * its endnotes name, one edge from the rule to the line's HS6 subheading; the national lines of one subheading share
 * the edge (`hts`). A heading no rule row holds is `dangling` and gives no edge. → { rows, counts, problems }.
 */
export function appliesToRows(records, rules, { year, observedAt, reader }) {
    const byHeading = new Map(rules.map((r) => [r.heading, r]));
    const edges = new Map();
    let lines = 0, referencing = 0, dangling = 0;
    for (const r of records) {
        const d = r.data;
        if (!PRODUCT.test(d.htsno) || d.htsno.startsWith('99')) continue;
        lines++;
        let named = false;
        for (const f of d.footnotes ?? []) {
            const headings = endnoteHeadings(f);
            if (!headings) continue;
            for (const heading of headings) {
                const rule = byHeading.get(heading);
                if (!rule) { dangling++; continue; }
                named = true;
                const hs6 = hs6Of(d.htsno), column = (f.columns ?? []).join(' '), key = `${heading}\u0000${hs6}\u0000${column}`;
                const e = edges.get(key) ?? {
                    subject: ruleAddress(year, heading), object: `hs:${hs6}`, kind: rule.program || 'tariff', valid_from: rule.valid_from, valid_to: rule.valid_to, via: 'endnote',
                    heading, hs6, hts: [], column, units: '', evidence: `hts:${d.htsno} ${d.release}`, source: HTS_SOURCE, observed_at: observedAt, reader,
                };
                if (!e.hts.includes(d.htsno)) e.hts.push(d.htsno);
                edges.set(key, e);
            }
        }
        if (named) referencing++;
    }
    const rows = [...edges.values()].map((e) => ({ ...e, hts: e.hts.join(' ') })).sort((a, b) => a.heading.localeCompare(b.heading, 'en', { numeric: true }) || a.hs6.localeCompare(b.hs6));
    const named = new Set(rows.map((r) => r.heading));
    return { rows, counts: { productLines: lines, referencing, edges: rows.length, dangling, headings: rules.length, headingsWithEdges: named.size, headingsWithout: rules.length - named.size }, problems: [] };
}

/**
 * Close what a later read no longer has. `previous` and `current` are rows of one file (rules or edges) and `keyOf`
 * their identity. A row both reads have keeps the earlier `valid_from`; a row only the earlier read has and that is
 * still open gets `valid_to` = `closeOn` (the day the newer revision starts) and stays in the file.
 */
export function carryWindows(previous, current, keyOf, closeOn) {
    const before = new Map(previous.map((r) => [keyOf(r), r])), now = new Set(current.map(keyOf));
    const kept = current.map((r) => { const p = before.get(keyOf(r)); return p ? { ...r, valid_from: p.valid_from || r.valid_from, valid_to: '' } : r; });
    const closed = previous.filter((r) => !now.has(keyOf(r))).map((r) => (r.valid_to ? r : { ...r, valid_to: closeOn }));
    return [...kept, ...closed];
}

/** The events beside the rules: one when a heading is first seen in force, one when a later read no longer has it. */
export function ruleEvents(rules, { observedAt, reader }) {
    const out = [];
    for (const r of rules) {
        const base = { heading: r.heading, program: r.program, release: r.release, source: r.source, observed_at: observedAt, reader };
        out.push({ at: r.valid_from, event: 'in-force', ...base, evidence: `${r.heading} ${r.release}` });
        if (r.valid_to) out.push({ at: r.valid_to, event: 'removed', ...base, evidence: `${r.heading} absent from the revision starting ${r.valid_to}` });
    }
    return out.sort((a, b) => a.at.localeCompare(b.at) || a.heading.localeCompare(b.heading, 'en', { numeric: true }));
}

/** The edges of the rules in force on a day (`YYYY-MM-DD`, or a year `YYYY`/month `YYYY-MM` read as its first day) at one HS6 node. */
export function rulesInForce(edges, hs, on) {
    const day = String(on).length === 4 ? `${on}-01-01` : String(on).length === 7 ? `${on}-01` : String(on);
    return edges.filter((e) => e.object === hs && e.valid_from <= day && (!e.valid_to || day < e.valid_to));
}

/** A graph source over the `applies-to` file: each row an edge from the rule to the HS6 node. */
export const appliesToSource = () => ({
    path: tariffFiles('').edges, ext: '.csv',
    edges: { from: 'subject', to: 'object', kind: `=${APPLIES_TO}`, label: 'kind' },
});

/**
 * Statistics: series declared once, their values as a CSV that only grows (docs/statistics.md). The shape is the
 * world-model's observation (its `worldmodel/model.py`): a value of a `metric` about a `subject` for a half-open
 * period [valid_from, valid_to), with the evidence it came from. A series is a metric of one publisher; a row names
 * the subject, so one file holds an indicator for every country it covers. Pure: no network, no Drive.
 */
import { DAY_CLOCK, blocks, csvRows, num, plain, printedHalf, ymd } from './sources/text.js';
import { SAME_AS_FOLDERS } from './identity.js';

/** The columns of a values file, in order. `observed_at` is when the reader read it; `published_at` when the publisher released it (null: unknown). */
export const VALUE_COLUMNS = Object.freeze(['series', 'subject', 'period', 'valid_from', 'valid_to', 'value', 'unit', 'missing_reason', 'vintage', 'published_at', 'dimensions', 'source', 'evidence', 'observed_at', 'reader']);

/** The columns of the demand list (`statistics/demand.csv`): one row a series someone or something asked for. */
export const DEMAND_COLUMNS = Object.freeze(['series', 'topic', 'adapter', 'params', 'subject', 'title', 'unit', 'frequency', 'asked_by', 'note']);

/** The columns of the long tail (`statistics/reports.csv`): one row a report an organization publishes. `series` is a JSON object of the series it fills, by name, with their units. */
export const REPORT_COLUMNS = Object.freeze(['id', 'organization', 'report', 'url', 'cadence', 'topic', 'scheme', 'series', 'terms', 'automated', 'status', 'note']);

/** The columns of an imported catalog (`statistics/catalogs/<scheme>.csv` in the Drive). */
export const CATALOG_COLUMNS = Object.freeze(['series', 'title', 'unit', 'frequency', 'geography', 'publisher', 'dataset', 'updated', 'terms']);

/**
 * The topics a series is filed under: `statistics/<topic>/<scheme>/<file>.csv`. One word each; a new topic is a line
 * here. `expected` is not a subject matter: it holds the prediction markets' expectations (EXPECTED_TOPIC), and only them.
 */
export const TOPICS = Object.freeze(['economy', 'prices', 'labour', 'money', 'finance', 'trade', 'energy', 'population', 'health', 'education', 'environment', 'agriculture', 'transport', 'religion', 'sports', 'software', 'science', 'government', 'security', 'geography', 'capital', 'forecasts', 'expected']);

/**
 * The folder of expectations (docs/statistics.md § expectations): `statistics/expected/<venue>/<market>.csv`. A row
 * there is a probability with an as-of time under a market's resolution rule, never an observation; a row anywhere
 * else is never an expectation.
 */
export const EXPECTED_TOPIC = 'expected';
/** The `missing_reason` of the row that ends an expectation: the venue settled the market, and `dimensions.result` says how. */
export const SETTLED = 'settled';
/** The unit of a series that counts its source's records, one an event (the FOMC's meetings): docs/statistics.md § events. */
export const EVENTS_UNIT = 'events';

/** `automated` of a report: may a program read the publisher's site. `no`: a principal supplies the document, the reader reads that copy. */
export const AUTOMATED = Object.freeze(['yes', 'no', 'unclear']);

/** One letter of a frequency (`A`, `S`, `Q`, `M`, `W`, `D`) as the months or days of one period. */
const STEP = { A: { months: 12 }, S: { months: 6 }, Q: { months: 3 }, M: { months: 1 }, W: { days: 7 }, D: { days: 1 } };
const FREQ_WORDS = { annual: 'A', yearly: 'A', semiannual: 'S', quarterly: 'Q', monthly: 'M', weekly: 'W', daily: 'D' };

/** A frequency word or letter as its letter, or null. */
export function freqLetter(f) {
    const s = String(f ?? '').trim();
    return STEP[s.toUpperCase()] ? s.toUpperCase() : FREQ_WORDS[s.toLowerCase()] ?? null;
}

/** The day one period after `from` (YYYY-MM-DD) for frequency `f`: the end of a half-open period. Null when either is unknown. */
export function periodEnd(from, f) {
    const step = STEP[freqLetter(f)];
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(from ?? ''));
    if (!step || !m) return null;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + (step.months ?? 0), Number(m[3]) + (step.days ?? 0)));
    return d.toISOString().slice(0, 10);
}

/** `<scheme>:<id>` → { scheme, id }; refuses an id with no scheme. */
export function parseSeries(series) {
    const s = String(series ?? '');
    const i = s.indexOf(':');
    if (i < 1 || i === s.length - 1 || !/^[a-z][a-z0-9-]*$/.test(s.slice(0, i))) throw new Error(`a series is <scheme>:<the publisher's id>, not ${JSON.stringify(s)}`);
    return { scheme: s.slice(0, i), id: s.slice(i + 1) };
}

/** The file of a series' values, relative to the Drive's `statistics/`: `<topic>/<scheme>/<the id in lower case>.csv`. */
export function valuesFile(topic, series) {
    if (!TOPICS.includes(topic)) throw new Error(`${series}: topic ${JSON.stringify(topic)} is not one of ${TOPICS.join(', ')}`);
    const { scheme, id } = parseSeries(series);
    return `${topic}/${scheme}/${id.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')}.csv`;
}

const cell = v => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Rows as CSV text under `columns` (a header line first). */
export function csvText(rows, columns) {
    return [columns.join(','), ...rows.map(r => columns.map(c => cell(r[c])).join(','))].join('\n') + '\n';
}

/** CSV text as row objects by its header. */
export function csvObjects(text) {
    const [head, ...rows] = csvRows(String(text ?? ''));
    if (!head) return [];
    return rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

/**
 * What makes two rows one observation: the same value of the same series, subject, period and vintage. A different
 * value is a second row (a revision, or two sources that disagree). Two expectations are one only at the same as-of
 * time too (`published_at`): a market priced the same twice in a day is two expectations.
 */
export const keyOf = r => [r.series, r.subject, r.period, r.valid_from, r.vintage ?? '', r.value ?? '', r.missing_reason ?? '', isExpected(r) ? r.published_at : ''].map(String).join('\u0001');

/**
 * `rows` added to a values file's text. The file only grows: every line it holds stays, in its order, and a row it
 * already holds is not added again. → { text, added }.
 */
/** The text that appends `rows` to a values file under VALUE_COLUMNS; a newline first when the file does not end in one. */
export function appendText(rows, endsWithNewline = true) {
    if (!rows.length) return '';
    return (endsWithNewline ? '' : '\n') + rows.map(r => VALUE_COLUMNS.map(c => cell(r[c])).join(',')).join('\n') + '\n';
}

export function appendValues(text, rows) {
    const held = csvObjects(text);
    const seen = new Set(held.map(keyOf));
    const fresh = [];
    for (const r of rows) {
        const k = keyOf(r);
        if (seen.has(k)) continue;
        seen.add(k);
        fresh.push(r);
    }
    if (!fresh.length) return { text: text || csvText([], VALUE_COLUMNS), added: 0 };
    const body = fresh.map(r => VALUE_COLUMNS.map(c => cell(r[c])).join(',')).join('\n') + '\n';
    if (!held.length && !String(text ?? '').trim()) return { text: csvText(fresh, VALUE_COLUMNS), added: fresh.length };
    const base = String(text);
    return { text: (base.endsWith('\n') ? base : `${base}\n`) + body, added: fresh.length };
}

/** The class of a record made from a values file's row (schemas/statistics.js). */
export const SERIES_RECORD_CLASS = 'statistics.observation';

/**
 * The records a follow or a derive takes from bytes appended to a values file (docs/statistics.md § a followed series):
 * one a row, in the order of the file. `appended` is the text the append added, `offset` the file's byte length
 * before it. A record's `thread` is the series' topic (`statistics:<series>`) and its `seq` the byte offset of its row
 * in the file, which only grows, so a later row has a larger seq and a derive folds each row once. Rows with no value
 * (a `missing_reason`) and a header line are left out. `terms` are the series' terms ids (its adapter's, terms.js).
 */
export function seriesRecords(appended, offset, { terms = [] } = {}) {
    const out = [];
    const bytes = s => new TextEncoder().encode(s).byteLength;
    let at = offset;
    for (const line of String(appended ?? '').split('\n')) {
        const start = at;
        at += bytes(line) + 1;
        if (!line.trim()) continue;
        const [cells] = csvRows(line);
        if (!cells || cells[0] === VALUE_COLUMNS[0]) continue;
        const r = Object.fromEntries(VALUE_COLUMNS.map((c, i) => [c, cells[i] ?? '']));
        const value = num(r.value);
        if (value === null || !r.series || !r.valid_from || !r.unit) continue;
        let dimensions = null;
        try { dimensions = r.dimensions ? JSON.parse(r.dimensions) : null; } catch { dimensions = null; }
        const half = printedHalf(r.value);
        out.push({
            thread: `statistics:${r.series}`,
            seq: start,
            key: [r.subject, r.valid_from, r.vintage, r.value].join(':'),
            class: SERIES_RECORD_CLASS,
            at: `${r.valid_from}T00:00:00Z`,
            title: `${r.series} ${r.period}: ${r.value}${r.unit ? ` ${r.unit}` : ''}`,
            body: {
                // The series is what the record is about, as a series script's records were; the row's subject is data.
                about: r.series,
                data: {
                    series: r.series, subject: r.subject, period: r.period, valid_from: r.valid_from, valid_to: r.valid_to || null, value,
                    unit: r.unit, vintage: r.vintage || null, published_at: r.published_at || null, dimensions, source: r.source || null, evidence: r.evidence,
                },
                quality: { ...(half ? { u: { value: half } } : {}), clock: DAY_CLOCK },
                terms,
            },
        });
    }
    return out;
}

/** The problems of one value row: the world-model's checks of an observation (model.py `validate_record`). */
export function checkValue(r) {
    const p = [];
    try { parseSeries(r.series); } catch (e) { p.push(e.message); }
    if (!/^[a-z0-9_-]+:.+/i.test(String(r.subject ?? ''))) p.push(`subject is a namespaced id (iso3:USA, geo:world), not ${JSON.stringify(r.subject)}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.valid_from ?? ''))) p.push('valid_from is a day');
    if (r.valid_to && !(String(r.valid_to) > String(r.valid_from))) p.push('valid_to is after valid_from');
    if ((r.value === null || r.value === undefined || r.value === '') && !r.missing_reason) p.push('a missing value states missing_reason');
    if (!r.unit) p.push('unit is stated');
    if (!r.evidence) p.push('evidence names where the value came from');
    if (!r.observed_at || !r.reader) p.push('observed_at and reader are stated');
    if (isExpected(r)) p.push(...expectedProblems(r));
    return p;
}

/** The subject a source's area code names: ISO alpha-3 as `iso3:`, a two-letter code as `iso2:`, an ISO 3166-2 subdivision (US-CA) as `iso3166-2:`, any other as `<scheme>-area:`. */
export function subjectOfArea(area, scheme) {
    const a = String(area ?? '').trim();
    if (/^[A-Z]{3}$/.test(a)) return `iso3:${a}`;
    if (/^[A-Z]{2}$/.test(a)) return `iso2:${a}`;
    // A country's subdivision (US-CA, a state): its ISO 3166-2 code.
    if (/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(a)) return `iso3166-2:${a}`;
    return a ? `${scheme}-area:${a}` : null;
}

/**
 * The value rows of a source adapter's records (packages/domain/world/sources/*: `{ at, about, data: { value, period?,
 * unit?, area?, frequency?, published? } }`) for one demanded series. `demand` is its row (series, unit, frequency,
 * the subject when the records name none); `read` is { source, evidence, observedAt, reader }.
 */
export function valuesOfRecords(records, demand, read) {
    const { scheme } = parseSeries(demand.series);
    const out = [];
    for (const rec of records) {
        const d = rec.data ?? {};
        // Expectations and observations never share a file: an expectation only under expected/, and nothing else there.
        if ((d.expected === true) !== (demand.topic === EXPECTED_TOPIC)) throw new Error(`${demand.series}: ${d.expected === true ? `an expectation is filed under ${EXPECTED_TOPIC}/, not ${demand.topic}/` : `${EXPECTED_TOPIC}/ holds expectations only, and ${rec.key} is an observation`}`);
        if (d.expected === true) { out.push(expectedRow(d, demand, read)); continue; }
        // A series in the unit `events` counts its records (a calendar's meetings): each is one event over its span.
        const value = demand.unit === EVENTS_UNIT && d.value === undefined ? 1 : d.value;
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        // A fact that states its own span (an XBRL fact: a duration's `start` to `end`, or an instant's `end`, both
        // days it includes) is valid over that span; any other value over one period of its frequency.
        const from = d.date ?? d.start ?? rec.at?.slice(0, 10);
        const f = freqLetter(d.frequency) ?? freqLetter(demand.frequency);
        const subject = d.subject ?? (d.iso3 ? `iso3:${d.iso3}` : subjectOfArea(d.area, scheme)) ?? demand.subject;
        const unit = demand.unit || (d.unit && d.unit !== 'not stated' ? d.unit : '');
        out.push({
            series: demand.series,
            subject,
            period: d.period ?? (d.end ? (d.start ? `${d.start}/${d.end}` : d.end) : from),
            valid_from: from,
            valid_to: d.end ? periodEnd(d.end, 'D') : periodEnd(from, f),
            value,
            unit,
            missing_reason: '',
            vintage: d.published ?? '',
            // A filing's day is when the value was published; the filing itself is a dimension, so a restatement (another
            // value for the period) is a second row that names its own filing.
            published_at: d.published ?? d.filed ?? '',
            // An FOMC meeting's decision (fomc-decisions): the move in basis points and the target range after it.
            dimensions: d.unitMult ? { unit_mult: d.unitMult } : d.accession ? { accession: d.accession, form: d.form, fy: d.fy, fp: d.fp }
                : typeof d.change === 'number' ? { change_bp: d.change, target_low: d.targetLow, target_high: d.targetHigh } : '',
            source: read.source,
            evidence: read.evidence,
            observed_at: read.observedAt,
            reader: read.reader,
        });
    }
    return out;
}

/**
 * The row of one expectation record (schemas/expectations.js `market.expectation`): the probability of the contract's
 * outcome for the day of its as-of time, which is `published_at`; or, for a settled market, the row with no value
 * that ends the expectation (`missing_reason: settled`) and gives the venue's result. `dimensions` name the market,
 * the contract and the resolution rule, and the series the market rests on as its demand row says.
 */
function expectedRow(d, demand, read) {
    return {
        series: demand.series,
        subject: d.subject,
        period: d.date,
        valid_from: d.date,
        valid_to: periodEnd(d.date, 'D'),
        value: d.settled ? '' : d.value,
        unit: 'probability',
        missing_reason: d.settled ? SETTLED : '',
        vintage: '',
        published_at: d.as_of,
        dimensions: {
            kind: 'expected', venue: d.venue, market: d.market, contract: d.contract, outcome: d.outcome, question: d.question, as_of: d.as_of,
            ...(d.settled ? { result: d.result, settled_at: d.settled_at } : { price: d.price, bid: d.bid, ask: d.ask }),
            resolution: { closes: d.closes, rule: d.rule, source: d.settlement_source, rests_on: d.rests_on },
        },
        source: read.source,
        evidence: read.evidence,
        observed_at: read.observedAt,
        reader: read.reader,
    };
}

/** A row's dimensions as an object: the file writes them as JSON. */
const dimensionsOf = r => {
    if (r.dimensions && typeof r.dimensions === 'object') return r.dimensions;
    try { return r.dimensions ? JSON.parse(r.dimensions) : null; } catch { return null; }
};
/** Whether a row is an expectation (its dimensions say `kind: expected`). */
export const isExpected = r => dimensionsOf(r)?.kind === 'expected';

/** The problems of an expectation row: a probability with its as-of time, its market, contract and resolution rule; or a settlement with its result. */
export function expectedProblems(r) {
    const d = dimensionsOf(r) ?? {}, p = [];
    if (d.kind !== 'expected') return ['dimensions.kind is expected'];
    if (r.unit !== 'probability') p.push('an expectation\'s unit is probability');
    for (const k of ['venue', 'market', 'contract', 'as_of']) if (!d[k]) p.push(`dimensions.${k} is stated`);
    if (!d.resolution?.rule) p.push('dimensions.resolution.rule is the market\'s resolution rule');
    if (r.missing_reason === SETTLED) {
        if (!(d.result === 'yes' || d.result === 'no' || d.result === null)) p.push('a settlement\'s dimensions.result is yes, no or null (neither)');
    } else {
        const v = Number(r.value);
        if (r.value === '' || r.value === null || r.value === undefined || !(v >= 0 && v <= 1)) p.push('an expectation\'s value is a probability from 0 to 1');
    }
    if (String(r.published_at ?? '') !== String(d.as_of ?? '')) p.push('published_at is the as-of time');
    return p;
}

/** The HTML tables of a page as grids of cell text (`<th>` and `<td>` alike, in order). Markup is parsed, not prose. */
export function htmlTables(html) {
    return blocks(String(html ?? ''), 'table').map(t => blocks(t, 'tr').map(tr => [...tr.matchAll(/<(t[dh])(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)].map(m => plain(m[2]))));
}

/**
 * A grid from the text runs of one PDF page (the PDF engine's `text(page)`: each run with its place in page space,
 * `y` up). Runs whose baselines lie within `rowTol` points of the one before them are one row, top to bottom; runs
 * whose centres lie within `colGap` points of the one before them (sorted left to right, over the whole page) are one
 * column; the runs of one cell join with a space, left to right. A table drawn with a label line and a figure line a
 * few points apart comes out as two grid rows: the mapping names each column's `row_offset` from its land's row.
 */
export function gridFromRuns(items, { rowTol = 3, colGap = 18 } = {}) {
    const runs = items.filter(i => String(i.str).trim() !== '').map(i => ({ text: String(i.str).trim(), x: i.x, y: i.y, centre: i.x + i.width / 2 }));
    runs.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const r of runs) {
        const last = lines.at(-1);
        if (last && last.y - r.y <= rowTol) { last.runs.push(r); last.y = r.y; } else lines.push({ y: r.y, runs: [r] });
    }
    const centres = runs.map(r => r.centre).sort((a, b) => a - b);
    const edges = [];
    centres.forEach((c, i) => { if (i > 0 && c - centres[i - 1] > colGap) edges.push((c + centres[i - 1]) / 2); });
    const column = r => edges.filter(e => e < r.centre).length;
    return lines.map(l => {
        const cells = [];
        for (const r of l.runs.sort((a, b) => a.x - b.x)) { const c = column(r); cells[c] = cells[c] ? `${cells[c]} ${r.text}` : r.text; }
        return Array.from(cells, v => v ?? '');
    });
}

/**
 * A printed number under a table's number format: `comma` (1,234.5, the default) or `dot` (1.234,5: points group
 * thousands, a comma marks decimals). The number, or null for an empty or missing cell. A cell of the `dot` format
 * that is not a well-formed number is NaN, so the caller reports it: a stray point never makes a number a thousand
 * times smaller.
 */
export function formatNumber(text, format = 'comma') {
    if (format !== 'dot') return num(text);
    const t = String(text ?? '').trim();
    if (t === '' || t === '.' || t === '-' || t === '–') return null;
    return /^-?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/.test(t) ? Number(t.replace(/\./g, '').replace(',', '.')) : NaN;
}

/**
 * A grid as tab-separated lines for a reader to name its rows and columns by index: a first line of the column
 * indices, then each row as `row <i>` and its cells. The row label is not a column: column 0 is the first cell.
 */
export function gridText(grid) {
    const width = Math.max(0, ...grid.map(r => r.length));
    return [['', ...Array.from({ length: width }, (_, c) => `column ${c}`)].join('\t'), ...grid.map((r, i) => [`row ${i}`, ...r].join('\t'))].join('\n');
}

/**
 * The value rows of a table as a reader mapped it. `map` (what the model agent returned, docs/statistics.md § the
 * report reader): `{ columns: [{ column, series, unit, additive }], rows: [{ row, subject }] }`, plus the period. The
 * numbers are the grid's cells, never the reader's: a reader names what a cell is, the grammar reads its digits. An
 * empty cell is no row; a cell that is not a number is a problem.
 */
export function tableValues(grid, map, { period, valid_from, valid_to }, read) {
    const rows = [], problems = [];
    for (const { row, subject } of map.rows ?? []) {
        if (!grid[row]) { problems.push(`row ${row} is not in the table`); continue; }
        for (const c of map.columns ?? []) {
            // A column's figure may sit on a grid row near its land's (a PDF table drawn in two lines): `row_offset`.
            const at = row + (c.row_offset ?? 0);
            const printed = grid[at]?.[c.column] ?? '';
            if (printed.trim() === '') continue;
            const value = formatNumber(printed, map.number_format);
            if (value === null || Number.isNaN(value)) { problems.push(`row ${at} column ${c.column}: ${JSON.stringify(printed)} is not a number`); continue; }
            rows.push({ series: c.series, subject, period, valid_from, valid_to, value, unit: c.unit, missing_reason: '', vintage: '', published_at: '', dimensions: '', source: read.source, evidence: `${read.evidence}#table:${map.table ?? 0}/row:${at}/column:${c.column}`, observed_at: read.observedAt, reader: read.reader });
        }
    }
    return { rows, problems };
}

/**
 * The checks of a table against its totals: each additive column's parts sum to the total row (a column with no total
 * is not checked), and each total the page states in prose equals the table's. → problems (empty: the table holds).
 */
export function totalsProblems(rows, { totalSubject, additive, stated = [] }) {
    const problems = [];
    const sums = new Map(), totals = new Map();
    for (const r of rows) {
        if (r.subject === totalSubject) totals.set(r.series, r.value);
        else if (additive.includes(r.series)) sums.set(r.series, (sums.get(r.series) ?? 0) + r.value);
    }
    for (const s of additive) {
        // A column the table does not total (a land's population) is not checked: there is nothing to check it against.
        if (!totals.has(s)) continue;
        if (Math.round(sums.get(s) ?? 0) !== totals.get(s)) problems.push(`${s}: the parts sum to ${sums.get(s) ?? 0}, the total is ${totals.get(s)}`);
    }
    for (const { series, value } of stated) {
        if (totals.has(series) && totals.get(series) !== value) problems.push(`${series}: the page states ${value}, the table's total is ${totals.get(series)}`);
    }
    return problems;
}

/** The problems of the demand list's rows (adapters and params are checked by the caller, which knows the sources catalog). */
export function demandProblems(rows) {
    const problems = [], seen = new Set();
    rows.forEach((r, i) => {
        const at = `demand.csv line ${i + 2}`;
        try { valuesFile(r.topic, r.series); } catch (e) { problems.push(`${at}: ${e.message}`); }
        // A series is asked once for each subject the records do not name themselves (a company's facts: one row a CIK).
        const key = `${r.series}\u0001${r.subject ?? ''}`;
        if (seen.has(key)) problems.push(`${at}: ${r.series}${r.subject ? ` of ${r.subject}` : ''} is asked twice`);
        seen.add(key);
        if (!freqLetter(r.frequency)) problems.push(`${at}: frequency ${JSON.stringify(r.frequency)} is A, S, Q, M, W or D`);
        try { if (typeof JSON.parse(r.params || '{}') !== 'object') throw new Error(); } catch { problems.push(`${at}: params is a JSON object`); }
        if (!r.asked_by) problems.push(`${at}: asked_by names who asked`);
    });
    return problems;
}

/**
 * Flows (docs/statistics.md § flows): how much moved, or is owed, from one thing to another in a period. A series is
 * about one subject and an assertion has no quantity; a flow is an edge with a quantity, a unit and a period. One file
 * a kind and a dataset, `flows/<kind>/<dataset>.csv` in the Drive; one row one edge's quantity in one period.
 *   from, to      the two ends, namespaced ids (iso3:USA). An aggregate (the world, a group of countries) is no end:
 *                 its total is a series of the reporter (statistics/), not an edge.
 *   kind, metric  the file's kind (FLOW_KINDS) and what was counted (`trade_value`, `bank_consolidated_claims`)
 *   measure       `flow`: moved during [valid_from, valid_to); `stock`: held at the end of it (amounts outstanding)
 *   quantity      the number, in `unit`: an ISO 4217 code (USD) or a UCUM unit (kg, kW.h, m3)
 *   direction     the rule that set from and to (DIRECTIONS)
 *   reporter      who stated it: an importer's and an exporter's report of one shipment are two rows of one pair
 *   dimensions    JSON of the publisher's other dimensions (a commodity, a basis); the provenance of a values row.
 */
export const FLOW_COLUMNS = Object.freeze(['from', 'to', 'kind', 'metric', 'measure', 'quantity', 'unit', 'period', 'valid_from', 'valid_to', 'direction', 'reporter', 'dimensions', 'source', 'evidence', 'observed_at', 'reader']);
/** The kinds of flow, each a folder of `flows/`. A new kind is a line here. */
export const FLOW_KINDS = Object.freeze(['trade', 'banking', 'payments', 'energy', 'input-output', 'migration']);
export const MEASURES = Object.freeze(['flow', 'stock']);
/**
 * The dimensions that cut one pair's flow into parts that add up to its whole: rows of one pair, metric, unit, measure,
 * reporter and period that differ only in these are summed into one edge of the universal graph (artifact-graph.js).
 * Any other dimension (a basis, a valuation, a commodity beside its total) keeps its rows apart. A new one is a line here.
 */
export const FLOW_PARTS = Object.freeze(['hs2']);
/** The rules that set `from` and `to`, each with what its two ends are. */
export const DIRECTIONS = Object.freeze({
    'exporter-to-importer': 'goods leave from and arrive at to',
    'creditor-to-debtor': 'from holds a claim on to',
    'payer-to-payee': 'money goes from to to',
    'producer-to-consumer': 'energy goes from to to',
    'input-to-user': 'to uses from (a commodity, a factor of value added) in its production or its final use',
    'industry-to-product': 'from (an industry) makes to (a commodity)',
    'origin-to-destination': 'people move from (where they lived) to to (where they live next)',
});
/** The UCUM units a flow states besides currencies (ISO 4217: three capitals). */
const FLOW_UCUM = new Set(['kg', 'g', 't', 'J', 'kJ', 'MJ', 'GJ', 'TJ', 'PJ', 'W.h', 'kW.h', 'MW.h', 'GW.h', 'TW.h', 'm3', 'L', '[bbl_us]', '{count}', '{person}']);
export const isFlowUnit = (u) => /^[A-Z]{3}$/.test(String(u ?? '')) || FLOW_UCUM.has(String(u ?? ''));

/** The file of a dataset's flows of one kind, relative to the Drive's root: `flows/<kind>/<dataset>.csv`. */
export function flowFile(kind, dataset) {
    if (!FLOW_KINDS.includes(kind)) throw new Error(`a flow's kind is one of ${FLOW_KINDS.join(', ')}, not ${JSON.stringify(kind)}`);
    const name = String(dataset ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!name) throw new Error('a flow file names its dataset');
    return `flows/${kind}/${name}.csv`;
}

/** The problems of one flow row. */
export function checkFlow(r) {
    const p = [];
    for (const end of ['from', 'to', 'reporter']) if (!/^[a-z0-9_-]+:.+/i.test(String(r[end] ?? ''))) p.push(`${end} is a namespaced id (iso3:USA), not ${JSON.stringify(r[end] ?? '')}`);
    if (r.from && r.from === r.to) p.push('from and to are two things');
    if (!FLOW_KINDS.includes(r.kind)) p.push(`kind is one of ${FLOW_KINDS.join(', ')}`);
    if (!r.metric) p.push('metric names what was counted');
    if (!MEASURES.includes(r.measure)) p.push('measure is flow or stock');
    if (typeof r.quantity !== 'number' || !Number.isFinite(r.quantity)) p.push('quantity is a number');
    if (!isFlowUnit(r.unit)) p.push(`unit is an ISO 4217 code or a UCUM unit, not ${JSON.stringify(r.unit ?? '')}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.valid_from ?? '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.valid_to ?? '')) || !(r.valid_to > r.valid_from)) p.push('the period is two days, valid_to after valid_from');
    if (!DIRECTIONS[r.direction]) p.push(`direction is one of ${Object.keys(DIRECTIONS).join(', ')}`);
    if (!r.evidence) p.push('evidence names where the quantity came from');
    if (!r.observed_at || !r.reader) p.push('observed_at and reader are stated');
    return p;
}

/**
 * The flow row of a values row whose dimensions name a counterparty (a world-model observation of a pair: Comtrade's
 * reporter and partner, the BIS's reporting country and counterparty). `rule` is { kind, metric, measure, direction,
 * counterparty (the dimension that names the other end), outward(dimensions) (true: the subject is `from`; false: it
 * is `to`; null: no rule for this row), aggregate(id) (an id that is no end) }. The reporter is the subject. → { row },
 * { skip } (an aggregate end) or { problem }.
 */
export function flowOfValue(v, rule) {
    let dims;
    try { dims = v.dimensions ? JSON.parse(v.dimensions) : {}; } catch { return { problem: 'dimensions is not JSON' }; }
    const other = dims[rule.counterparty];
    if (!other) return { problem: `no ${rule.counterparty} dimension` };
    if (rule.aggregate(other) || rule.aggregate(v.subject)) return { skip: 'an aggregate end' };
    const out = rule.outward(dims);
    if (out === null) return { problem: `no direction for ${JSON.stringify(dims)}` };
    const quantity = num(v.value);
    if (quantity === null) return { problem: `no quantity${v.missing_reason ? ` (${v.missing_reason})` : ''}` };
    const rest = { ...dims };
    delete rest[rule.counterparty];
    for (const k of rule.drop ?? []) delete rest[k];
    const row = {
        from: out ? v.subject : other, to: out ? other : v.subject, kind: rule.kind, metric: rule.metric, measure: rule.measure, quantity, unit: v.unit,
        period: v.period, valid_from: v.valid_from, valid_to: v.valid_to, direction: rule.direction, reporter: v.subject,
        dimensions: Object.keys(rest).length ? JSON.stringify(rest) : '', source: v.source, evidence: v.evidence, observed_at: v.observed_at, reader: v.reader,
    };
    const problems = checkFlow(row);
    return problems.length ? { problem: problems[0] } : { row };
}

/**
 * The flow rows of the comtrade adapter's records (`comtrade.flow`, sources/comtrade.js): an export from the reporter
 * to the partner, an import from the partner to the reporter; the value in US dollars and, when Comtrade states one,
 * the net weight in kg. A row with the world as partner (code 0) is the reporter's total, not an edge; a re-export or
 * re-import is not read. `read` is { source, evidence, observedAt, reader }; a row's evidence is the read's, then the
 * record's key. → { rows, skipped, problems }.
 */
export function flowsOfComtrade(records, read) {
    const rows = [], problems = [];
    let skipped = 0;
    for (const rec of records) {
        const d = rec.data ?? {};
        if (rec.class !== 'comtrade.flow') continue;
        if (String(d.partner) === '0' || String(d.reporter) === '0') { skipped++; continue; }
        if (d.flow !== 'X' && d.flow !== 'M') { skipped++; continue; }
        const reporter = /^[A-Z]{3}$/.test(d.reporterIso ?? '') ? `iso3:${d.reporterIso}` : `comtrade:area:${d.reporter}`;
        const partner = /^[A-Z]{3}$/.test(d.partnerIso ?? '') ? `iso3:${d.partnerIso}` : `comtrade:area:${d.partner}`;
        const out = d.flow === 'X', period = String(d.period);
        const from = rec.at.slice(0, 10), to = periodEnd(from, period.length === 6 ? 'M' : 'A');
        const dims = JSON.stringify({ commodity: d.commodity, classification: d.classification, valuation: d.fob !== null && d.fob !== undefined && (d.cif === null || d.cif === undefined) ? 'FOB' : 'CIF', ...(d.reported === false ? { estimated: true } : {}) });
        const base = {
            from: out ? reporter : partner, to: out ? partner : reporter, kind: 'trade', measure: 'flow', period, valid_from: from, valid_to: to,
            direction: 'exporter-to-importer', reporter, dimensions: dims, source: read.source, evidence: `${read.evidence}#${rec.key}`, observed_at: read.observedAt, reader: read.reader,
        };
        for (const row of [{ ...base, metric: 'trade_value', quantity: d.value, unit: 'USD' }, ...(d.netWeightKg > 0 ? [{ ...base, metric: 'trade_net_weight', quantity: d.netWeightKg, unit: 'kg' }] : [])]) {
            const p = checkFlow(row);
            if (p.length) problems.push(`${rec.key}: ${p[0]}`); else rows.push(row);
        }
    }
    return { rows, skipped, problems };
}

/** The columns of BACI's yearly files (CEPII): year, exporter, importer, HS6 product, value (thousand USD), quantity (t). */
export const BACI_COLUMNS = Object.freeze(['t', 'i', 'j', 'k', 'v', 'q']);
const bare = (s) => String(s ?? '').trim().replace(/^"|"$/g, '').trim();

/**
 * One line of a BACI yearly file added to `sums` (a Map `<year>,<exporter>,<importer>,<hs2>` → whole US dollars), the
 * HS6 product cut to its chapter (its first two digits; BACI writes a code that starts with 0 without it, so a code of
 * five digits is padded first). One line at a time: a year is about 11 million lines, never held. The value is BACI's
 * thousands of dollars to three decimals, so the sum is kept in whole dollars and is exact. → null, or the line's problem.
 */
export function addBaciLine(sums, line) {
    const f = String(line ?? '').split(',').map(bare);
    if (f.length < 5 || f[0] === 't') return f[0] === 't' ? null : `not a BACI line: ${JSON.stringify(String(line).slice(0, 80))}`;
    const [t, i, j, k, v] = f;
    if (!/^\d{4}$/.test(t) || !/^\d+$/.test(i) || !/^\d+$/.test(j) || !/^\d{5,6}$/.test(k)) return `not a BACI line: ${JSON.stringify(String(line).slice(0, 80))}`;
    const value = Number(v);
    if (!Number.isFinite(value)) return `value ${JSON.stringify(v)} of ${t},${i},${j},${k} is no number`;
    const key = `${t},${i},${j},${k.padStart(6, '0').slice(0, 2)}`;
    sums.set(key, (sums.get(key) ?? 0) + Math.round(value * 1000));
    return null;
}

/**
 * The flow rows of BACI's chapter sums (addBaciLine): one row an exporter, importer, HS2 chapter and year, in US
 * dollars, `cepii:baci` the reporter (BACI reconciles both sides' reports into one value a direction). `countries` is
 * BACI's own country_codes file (country_code, country_iso3, …): a code it gives no ISO 3166 alpha-3 is no end, and
 * is counted in `skipped`. `hs2` is the part dimension (FLOW_PARTS): a pair's chapters add up to its whole trade.
 * `read` is { source, evidence, observedAt, reader, nomenclature }. → { rows (sorted by period, from, to, chapter),
 * skipped: { [code]: rows }, problems }.
 */
export function flowsOfBaci(sums, { countries, read }) {
    const iso3 = new Map(countries.map((c) => [String(c.country_code).trim(), String(c.country_iso3 ?? '').trim()]).filter(([, x]) => /^[A-Z]{3}$/.test(x)));
    const rows = [], problems = [], skipped = {};
    for (const [key, dollars] of sums) {
        const [t, i, j, hs2] = key.split(',');
        const from = iso3.get(i), to = iso3.get(j);
        if (!from || !to) { for (const c of [i, j].filter((c) => !iso3.has(c))) skipped[c] = (skipped[c] ?? 0) + 1; continue; }
        if (from === to || dollars <= 0) continue;
        const row = {
            from: `iso3:${from}`, to: `iso3:${to}`, kind: 'trade', metric: 'trade_value', measure: 'flow', quantity: dollars, unit: 'USD',
            period: t, valid_from: `${t}-01-01`, valid_to: `${Number(t) + 1}-01-01`, direction: 'exporter-to-importer', reporter: 'cepii:baci',
            dimensions: JSON.stringify({ hs2, nomenclature: read.nomenclature }), source: read.source, evidence: read.evidence, observed_at: read.observedAt, reader: read.reader,
        };
        const p = checkFlow(row);
        if (p.length) problems.push(`${key}: ${p[0]}`); else rows.push(row);
    }
    const hs2Of = (r) => JSON.parse(r.dimensions).hs2;
    rows.sort((a, b) => a.period.localeCompare(b.period) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || hs2Of(a).localeCompare(hs2Of(b)));
    return { rows, skipped, problems };
}

/**
 * The countries of origin of EIA's crude oil imports (`crude-oil-imports`, originType CTY): EIA's codes are FIPS 10-4
 * (IZ is Iraq, KU Kuwait, MU Oman, UK the United Kingdom), each here with its ISO 3166 alpha-3 by the name EIA's own
 * facet list gives it (`/v2/crude-oil-imports/facet/originId`, read 2026-11-06). CTY_UNKNW (country not known) is no end.
 */
export const EIA_ORIGIN_ISO3 = Object.freeze({
    CTY_AE: 'ARE', CTY_AG: 'DZA', CTY_AJ: 'AZE', CTY_AL: 'ALB', CTY_AO: 'AGO', CTY_AR: 'ARG', CTY_AS: 'AUS', CTY_BB: 'BRB', CTY_BF: 'BHS', CTY_BH: 'BLZ',
    CTY_BL: 'BOL', CTY_BR: 'BRA', CTY_BX: 'BRN', CTY_CA: 'CAN', CTY_CD: 'TCD', CTY_CF: 'COG', CTY_CG: 'COD', CTY_CH: 'CHN', CTY_CM: 'CMR', CTY_CO: 'COL',
    CTY_DA: 'DNK', CTY_EC: 'ECU', CTY_EG: 'EGY', CTY_EK: 'GNQ', CTY_GB: 'GAB', CTY_GH: 'GHA', CTY_GT: 'GTM', CTY_GY: 'GUY', CTY_ID: 'IDN', CTY_IR: 'IRN',
    CTY_IT: 'ITA', CTY_IV: 'CIV', CTY_IZ: 'IRQ', CTY_KU: 'KWT', CTY_KZ: 'KAZ', CTY_LY: 'LBY', CTY_MR: 'MRT', CTY_MU: 'OMN', CTY_MX: 'MEX', CTY_MY: 'MYS',
    CTY_NI: 'NGA', CTY_NL: 'NLD', CTY_NO: 'NOR', CTY_OD: 'SSD', CTY_PE: 'PER', CTY_PM: 'PAN', CTY_PP: 'PNG', CTY_QA: 'QAT', CTY_RS: 'RUS', CTY_SA: 'SAU',
    CTY_SF: 'ZAF', CTY_SG: 'SEN', CTY_SP: 'ESP', CTY_SY: 'SYR', CTY_TD: 'TTO', CTY_TH: 'THA', CTY_TS: 'TUN', CTY_UK: 'GBR', CTY_VE: 'VEN', CTY_VM: 'VNM',
    CTY_YM: 'YEM',
});

/**
 * The flow rows of EIA's crude oil imports into the United States by country of origin (the eia adapter's
 * `crude-oil-imports` records with originType CTY and destinationType US): the grades of one origin and month summed,
 * EIA's thousands of barrels in barrels (`[bbl_us]`), from the origin to `iso3:USA`, reporter `agency:eia`. An origin
 * EIA_ORIGIN_ISO3 does not hold is counted in `skipped`. `read` is { source, evidence, observedAt, reader }. → { rows, skipped, problems }.
 */
export function flowsOfEiaCrudeImports(records, read) {
    const sums = new Map(), problems = [], skipped = {};
    for (const rec of records) {
        const d = rec.data ?? {};
        if (rec.class !== 'eia.observation' || d.route !== 'crude-oil-imports' || d.originType !== 'CTY' || d.destinationType !== 'US') continue;
        if (d.unit !== 'thousand barrels') { problems.push(`${rec.key}: unit ${JSON.stringify(d.unit)}, not thousand barrels`); continue; }
        const origin = EIA_ORIGIN_ISO3[d.originId];
        if (!origin) { skipped[d.originId] = (skipped[d.originId] ?? 0) + 1; continue; }
        const key = `${origin},${rec.at.slice(0, 10)},${d.period}`;
        const held = sums.get(key) ?? sums.set(key, { barrels: 0, grades: [] }).get(key);
        held.barrels += Math.round(d.value * 1000);
        held.grades.push(d.gradeId);
    }
    const rows = [];
    for (const [key, { barrels, grades }] of sums) {
        const [origin, from, period] = key.split(',');
        if (origin === 'USA' || barrels <= 0) continue;
        const row = {
            from: `iso3:${origin}`, to: 'iso3:USA', kind: 'energy', metric: 'crude_oil_imports', measure: 'flow', quantity: barrels, unit: '[bbl_us]',
            period, valid_from: from, valid_to: periodEnd(from, 'M'), direction: 'exporter-to-importer', reporter: 'agency:eia',
            dimensions: JSON.stringify({ grades: [...new Set(grades)].sort().join('+') }), source: read.source, evidence: read.evidence, observed_at: read.observedAt, reader: read.reader,
        };
        const p = checkFlow(row);
        if (p.length) problems.push(`${key}: ${p[0]}`); else rows.push(row);
    }
    rows.sort((a, b) => a.period.localeCompare(b.period) || a.from.localeCompare(b.from));
    return { rows, skipped, problems };
}

/** The key of the BIS locational banking statistics by residence (WS_LBS_D_PUB) the flows read: every reporting country's banks' cross-border claims on every counterparty country, all instruments, currencies and sectors. */
export const BIS_LBS_KEY = 'Q.S.C.A.TO1.A.5J.A..A..N';
const LBS_DIMS = Object.freeze(['freq', 'measure', 'position', 'instrument', 'denomination', 'currency_type', 'parent', 'bank_type', 'reporter', 'counterparty_sector', 'counterparty', 'position_type']);

/**
 * The flow rows of the BIS locational banking statistics (the bis-stats adapter's WS_LBS_D_PUB records of
 * BIS_LBS_KEY): the banks located in a reporting country, their cross-border claims on a counterparty country at a
 * quarter's end, a stock in US dollars (BIS's millions, UNIT_MULT 6), creditor-to-debtor. `iso3Of(iso2)` names a
 * country's alpha-3 (ISO 3166, Debian's iso-codes): a BIS code it does not know (5J all countries, 1C international
 * organisations, C9 …) is a group, no end, and is counted in `skipped`. `read` is { source, evidence, observedAt,
 * reader }; a row's evidence is the read's, then the record's key. → { rows, skipped, problems }.
 */
export function flowsOfBisLocational(records, { iso3Of, read }) {
    const rows = [], problems = [], skipped = {};
    for (const rec of records) {
        const d = rec.data ?? {};
        if (rec.class !== 'bis.observation' || !String(d.series).startsWith('WS_LBS_D_PUB.')) continue;
        const k = Object.fromEntries(String(d.series).split('.').slice(1).map((v, i) => [LBS_DIMS[i], v]));
        if (k.measure !== 'S' || k.position !== 'C' || k.position_type !== 'N' || k.counterparty_sector !== 'A') continue;
        const rep = iso3Of(k.reporter), cp = iso3Of(k.counterparty);
        if (!rep || !cp) { for (const c of [k.reporter, k.counterparty].filter((c) => !iso3Of(c))) skipped[c] = (skipped[c] ?? 0) + 1; continue; }
        if (rep === cp) continue;
        if (d.unit !== 'USD' || d.unitMult !== 6) { problems.push(`${rec.key}: unit ${d.unit} × 10^${d.unitMult}, not USD millions`); continue; }
        const row = {
            from: `iso3:${rep}`, to: `iso3:${cp}`, kind: 'banking', metric: 'bank_locational_claims', measure: 'stock', quantity: Math.round(d.value * 1e6), unit: 'USD',
            period: d.period, valid_from: rec.at.slice(0, 10), valid_to: periodEnd(rec.at.slice(0, 10), 'Q'), direction: 'creditor-to-debtor', reporter: `iso3:${rep}`,
            dimensions: JSON.stringify({ basis: 'residence', position: 'cross-border' }), source: read.source, evidence: `${read.evidence}#${rec.key}`, observed_at: read.observedAt, reader: read.reader,
        };
        const p = checkFlow(row);
        if (p.length) problems.push(`${rec.key}: ${p[0]}`); else rows.push(row);
    }
    rows.sort((a, b) => a.period.localeCompare(b.period) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    return { rows, skipped, problems };
}

/**
 * BEA's input-output codes that are no industry or commodity (the summary make-use tables, 2026-11-04): a total is
 * no end; the supply table's columns of imports, margins and product taxes are not the make table.
 */
const IO_TOTAL = (code) => /^T0\d\d$/.test(code) || code === 'VABAS' || code === 'VAPRO';
const IO_SUPPLY_COLUMNS = new Set(['MCIF', 'MADJ', 'MDTY', 'TOP', 'SUB', 'Trade', 'Trans']);
/** The commodities BEA's industry-by-industry method sets apart: scrap and used goods, and noncomparable imports. */
export const IO_SCRAP = 'Used';
export const IO_NONCOMPARABLE = 'Other';
/** The flow files of the input-output tables, by the table's kind. */
export const IO_FLOWS = Object.freeze({ use: 'bea-use', supply: 'bea-make' });
/** What each class of end is filed as among `records/` (the world-model's types for the same ids). */
const IO_RECORD_TYPES = { industry: 'industry', commodity: 'product', value_added: 'aggregate_cohort', product_tax: 'aggregate_cohort', final_use: 'aggregate_cohort' };

/** The class of a code on one axis of a make-use table: industry, commodity, value_added, product_tax, final_use, or null (no end). */
function ioClass(code, axis, kind) {
    if (!code || IO_TOTAL(code)) return null;
    if (kind === 'use' && axis === 'row') return /^V0/.test(code) || code === 'T00OTOP' || code === 'T00OSUB' ? 'value_added' : code === 'T00TOP' || code === 'T00SUB' ? 'product_tax' : 'commodity';
    if (kind === 'use') return /^F\d/.test(code) ? 'final_use' : 'industry';
    if (axis === 'row') return 'commodity';
    return IO_SUPPLY_COLUMNS.has(code) ? null : 'industry';
}

/**
 * The flow rows of the bea adapter's input-output records (`bea.io`, sources/bea.js): the use table's cells as
 * `io_use` (a commodity, a factor of value added or a product tax goes to the industry or the final use that uses it),
 * the supply table's industry columns as `io_make` (an industry makes a commodity). The ends are the world-model's ids,
 * `bea_io:<level>:<class>:<code>`, so the flows meet its industry and product records. A total is no end, and the
 * supply table's imports, margins and taxes are not read. Quantities in US dollars (BEA's millions × 10^6), one row a
 * year. `read` is { source, evidence, observedAt, reader }. → { rows, ends (Map id → { id, label, type, code, class,
 * level, source, evidence }), skipped, problems }.
 */
export function flowsOfBeaInputOutput(records, read) {
    const rows = [], problems = [], ends = new Map();
    let skipped = 0;
    const end = (code, label, axis, d, rec) => {
        const cls = ioClass(code, axis, d.kind);
        if (!cls) return null;
        const id = `bea_io:${d.level}:${cls}:${code}`;
        if (!ends.has(id)) ends.set(id, { id, label, type: IO_RECORD_TYPES[cls], code, class: cls, level: d.level, source: read.source, evidence: `${read.evidence}#${rec.key}` });
        return id;
    };
    for (const rec of records) {
        const d = rec.data ?? {};
        if (rec.class !== 'bea.io' || (d.kind !== 'use' && d.kind !== 'supply') || d.unit !== 'USD') { skipped++; continue; }
        const row = end(d.row, d.rowDescription, 'row', d, rec), col = end(d.column, d.columnDescription, 'column', d, rec);
        if (!row || !col) { skipped++; continue; }
        const use = d.kind === 'use', year = Number(d.year);
        const r = {
            from: use ? row : col, to: use ? col : row, kind: 'input-output', metric: use ? 'io_use' : 'io_make', measure: 'flow',
            quantity: d.value * 10 ** d.unitMultiplier, unit: 'USD', period: String(year), valid_from: ymd(year, 1, 1), valid_to: ymd(year + 1, 1, 1),
            direction: use ? 'input-to-user' : 'industry-to-product', reporter: 'iso3:USA', dimensions: JSON.stringify({ table: d.table, level: d.level }),
            source: read.source, evidence: `${read.evidence}#${rec.key}`, observed_at: read.observedAt, reader: read.reader,
        };
        const p = checkFlow(r);
        if (p.length) problems.push(`${rec.key}: ${p[0]}`); else rows.push(r);
    }
    return { rows, ends, skipped, problems };
}

/**
 * The ends of input-output flows as rows of `records/<type>/bea.csv` (world-model-import.js RECORD_COLUMNS): one row a
 * code, its BEA description as the label, its evidence the first cell that named it. `read` is { observedAt, reader }.
 */
export function ioEndRecords(ends, read) {
    return [...ends.values()].map((e) => ({
        id: e.id, label: e.label ?? e.code, type: e.type, attributes: JSON.stringify({ bea_code: e.code, code_class: e.class, level: e.level, source_dataset: 'bea' }),
        record: e.id, evidence: e.evidence, source: e.source, observed_at: read.observedAt, reader: read.reader,
    }));
}

/** What makes two flow rows one: the same quantity of one pair, metric, period, reporter and dimensions. */
const flowKey = (r) => [r.from, r.to, r.metric, r.valid_from, r.reporter, r.dimensions ?? '', r.quantity].map(String).join('\u0001');

/**
 * `rows` added to a flow file's text, as appendValues does: the file only grows, and a row it holds is not added
 * again. → { tail (the bytes to append: with the header when the file is new), added }.
 */
export function appendFlows(text, rows) {
    const seen = new Set(csvObjects(text).map((r) => flowKey({ ...r, quantity: num(r.quantity) })));
    const fresh = rows.filter((r) => { const k = flowKey(r); if (seen.has(k)) return false; seen.add(k); return true; });
    if (!fresh.length) return { tail: '', added: 0 };
    const body = fresh.map((r) => FLOW_COLUMNS.map((c) => cell(r[c])).join(',')).join('\n') + '\n';
    const base = String(text ?? '');
    return { tail: !base.trim() ? `${FLOW_COLUMNS.join(',')}\n${body}` : (base.endsWith('\n') ? '' : '\n') + body, added: fresh.length };
}

/**
 * A flow table compacted for the index: one row an edge (its ends, kind, metric, measure, unit, reporter and
 * dimensions), its periods in `series` as `valid_from/valid_to=quantity` joined by spaces, oldest first. The row keeps
 * the newest period's direction, source, reader, observed_at and evidence; the flow table keeps every period's own
 * evidence. A node's query reads these rows, so the history of every pair is one bounded read (docs/statistics.md § flows).
 */
export const FLOW_HISTORY_COLUMNS = Object.freeze(['from', 'to', 'kind', 'metric', 'measure', 'unit', 'direction', 'reporter', 'dimensions', 'source', 'reader', 'observed_at', 'evidence', 'series']);
const historyKey = (r) => [r.from, r.to, r.kind, r.metric, r.measure, r.unit, r.reporter, r.dimensions ?? ''].join('\u0001');

/** Adds one flow row to `held` (a Map), the edges of a flow table so far. */
export function addFlowHistory(held, r) {
    const k = historyKey(r), h = held.get(k) ?? held.set(k, { head: r, newest: r.valid_from, series: [] }).get(k);
    h.series.push([r.valid_from, r.valid_to, r.quantity]);
    if (r.valid_from >= h.newest) { h.head = r; h.newest = r.valid_from; }
}

/** The compact table's text from `held`: rows sorted by ends, so a node's rows lie together. */
export function flowHistoryText(held) {
    const rows = [...held.values()].map(({ head, series }) => ({
        ...head, series: series.sort((a, b) => String(a[0]).localeCompare(String(b[0]))).map(([from, to, q]) => `${from}/${to}=${q}`).join(' '),
    })).sort((a, b) => historyKey(a).localeCompare(historyKey(b)));
    return FLOW_HISTORY_COLUMNS.join(',') + '\n' + rows.map((r) => FLOW_HISTORY_COLUMNS.map((c) => cell(r[c])).join(',')).join('\n') + (rows.length ? '\n' : '');
}

/** The flow rows of one compact row (FLOW_COLUMNS' subset a graph reads); only the newest period carries the evidence. */
export function flowRowsOfHistory(h) {
    const periods = String(h.series ?? '').split(' ').filter(Boolean).map((x) => { const [span, q] = x.split('='); const [from, to] = span.split('/'); return { from, to, quantity: Number(q) }; });
    const newest = periods.reduce((m, p) => (p.from > m ? p.from : m), '');
    const { series, ...edge } = h;
    return periods.map((p) => ({ ...edge, period: p.from, valid_from: p.from, valid_to: p.to, quantity: p.quantity, evidence: p.from === newest ? h.evidence : '' }));
}

/**
 * How a graph reads a flow table (docs/formats.md § graphs, "a flow"): each row an observation, at its `valid_from`,
 * of the edge from `from` to `to`; the rows of one pair, metric, unit, measure, reporter and dimensions are one edge,
 * its `quantity`, `unit`, `at` and `until` the newest row's and its history every row's quantity.
 */
export const FLOW_EDGES = Object.freeze({
    from: 'from', to: 'to', kind: 'kind', label: 'metric', quantity: 'quantity', unit: 'unit', at: 'valid_from', until: 'valid_to',
    key: Object.freeze(['metric', 'unit', 'measure', 'reporter', 'dimensions']),
    history: Object.freeze({ at: 'valid_from', values: Object.freeze(['quantity']), source: 'evidence' }),
});

/**
 * The sum of flow quantities: one unit, or it throws (dollars and kilograms are never one number). Stocks are summed
 * at one time only (two quarters' amounts outstanding are not a total). → { quantity, unit, n }.
 */
export function sumFlows(rows) {
    const units = new Set(rows.map((r) => r.unit));
    if (units.size > 1) throw new Error(`a sum of flows is in one unit, not ${[...units].join(' and ')}`);
    if (rows.some((r) => r.measure === 'stock') && new Set(rows.map((r) => r.at ?? r.valid_from)).size > 1) throw new Error('stocks are summed at one time, not over periods');
    return { quantity: rows.reduce((x, r) => x + r.quantity, 0), unit: [...units][0] ?? null, n: rows.length };
}

/**
 * A node's flows summed by period (docs/statistics.md § flows): the edges of a resolved graph that start or end at
 * `node`, grouped by side (`out`: from the node; `in`: to it), kind, metric, unit, measure, reporter and dimensions,
 * so no sum mixes units, reporters or a commodity with its total; each group's quantities summed at each time of
 * their histories. → [{ side, kind, metric, unit, measure, reporter, dimensions, edges, periods: [{ at, quantity, n }] }].
 */
export function flowTotals(edges, node) {
    const groups = new Map();
    for (const e of edges) {
        if (typeof e.quantity !== 'number' || !e.unit || (e.from !== node && e.to !== node)) continue;
        const d = e.data ?? {}, side = e.from === node ? 'out' : 'in';
        const g = { side, kind: e.kind, metric: e.label ?? '', unit: e.unit, measure: d.measure ?? '', reporter: d.reporter ?? '', dimensions: d.dimensions ?? '' };
        const id = Object.values(g).join('\u0001');
        const held = groups.get(id) ?? groups.set(id, { ...g, edges: 0, at: new Map() }).get(id);
        held.edges++;
        for (const o of e.history?.length ? e.history : [{ at: e.at, values: { quantity: e.quantity } }]) {
            if (typeof o.values?.quantity !== 'number') continue;
            const list = held.at.get(o.at) ?? held.at.set(o.at, []).get(o.at);
            list.push({ quantity: o.values.quantity, unit: e.unit, measure: g.measure, at: o.at });
        }
    }
    return [...groups.values()].map(({ at, ...g }) => ({ ...g, periods: [...at].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([t, rows]) => { const s = sumFlows(rows); return { at: t, quantity: s.quantity, n: s.n }; }) }))
        .sort((a, b) => a.side.localeCompare(b.side) || a.kind.localeCompare(b.kind) || a.metric.localeCompare(b.metric) || a.reporter.localeCompare(b.reporter) || a.dimensions.localeCompare(b.dimensions));
}

/** The day a year's service year starts and ends, for a report whose year runs from a month of the year before (the JW service year: September). */
export function yearFrom(year, startMonth = 1) {
    const y = Number(year);
    return startMonth === 1 ? { valid_from: ymd(y, 1, 1), valid_to: ymd(y + 1, 1, 1) } : { valid_from: ymd(y - 1, startMonth, 1), valid_to: ymd(y, startMonth, 1) };
}

/** The prediction problem of one daily series in `statistics.graph.json`: `<scheme>-<the id in lower case>`. */
export const seriesProblemId = series => { const { scheme, id } = parseSeries(series); return `${scheme}-${id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, 64); };
/**
 * What every series surrogate is, declared before any was trained (docs/statistics.md § the graph): the last 20
 * observations of the series, its next 1 to 5 observations at once, the newest 15% of its windows held out (a
 * back-test). Nothing here was chosen by a held-out error.
 */
export const SERIES_SURROGATE = Object.freeze({ context: 20, horizons: Object.freeze([1, 2, 3, 4, 5]), model: Object.freeze({ hidden: Object.freeze([64, 64]), epochs: 100 }) });

/**
 * The problems over connected series (docs/statistics.md § the graph, "connected series"), each declared before it was
 * trained and not changed after: a target series beside the series it moves with and a calendar of events, read as of
 * the target's days. `fred-dff-connected`: the federal funds rate steps when the FOMC decides, and the bills and the
 * 2-year price a step before it happens; the FOMC's calendar is published a year ahead. Its held-out share is a quarter,
 * not 15%: when it was declared the calendar started in 2021, and a quarter of its windows reached back before the
 * three cuts of 2025 (since 2026-11-08 the calendar starts in 2018, fomc-decisions).
 */
export const CONNECTED_SURROGATES = Object.freeze([Object.freeze({
    id: 'fred-dff-connected', target: 'fred:DFF', with: Object.freeze(['fred:DTB3', 'fred:DGS2', 'fred:SOFR']), calendar: 'fomc:decisions', until: 60, holdout: 0.25,
    label: 'Federal funds effective rate beside the bills, the 2-year, SOFR and the FOMC calendar',
})]);

/**
 * The graph over the statistics (`statistics/statistics.graph.json`; docs/statistics.md § the graph): one node a series
 * of the demand list; each values folder a source whose node is the subject (one node for the ids the identity
 * relations say name one thing: ./identity.js SAME_AS_FOLDERS) and each series a value name; and each
 * daily series one more source, the node of that series and its own values, with a prediction problem over it: the
 * series `SERIES_SURROGATE.horizons` observations ahead; and each problem of CONNECTED_SURROGATES whose series the demand
 * list all asks for. A series of `events` is a source and no problem. An expected/ folder is a source like the others, whose nodes
 * are the markets; a market whose demand row names the series it rests on is an `expects` edge to that series.
 */
export function statisticsGraph(demand, folders) {
    // An expectation is no target and no input of a series surrogate: a market's price is what a surrogate is compared with.
    const daily = demand.filter(r => freqLetter(r.frequency) === 'D' && r.topic !== EXPECTED_TOPIC).sort((a, b) => a.series.localeCompare(b.series));
    // A calendar of events is a feature of a connected problem, never a target: its value is always one.
    const predicted = daily.filter(r => r.unit !== EVENTS_UNIT), held = new Set(daily.map(r => r.series));
    const connected = CONNECTED_SURROGATES.filter(c => [c.target, ...c.with, c.calendar].every(x => held.has(x)));
    const { context, horizons, model } = SERIES_SURROGATE;
    // A market's series expects the series its demand row says it rests on (docs/statistics.md § expectations).
    const expects = demand.filter(r => r.topic === EXPECTED_TOPIC).flatMap(r => {
        let rests;
        try { rests = JSON.parse(r.params || '{}').rests_on; } catch { rests = null; }
        return rests ? [{ from: r.series, to: rests, kind: 'expects' }] : [];
    }).sort((a, b) => a.from.localeCompare(b.from));
    return {
        name: 'statistics',
        sameAs: [...SAME_AS_FOLDERS],
        ...(expects.length ? { edges: expects } : {}),
        sources: [
            { path: 'demand.csv', nodes: { id: 'series', label: 'title', kind: '=series' } },
            ...[...folders].sort().map(f => ({ path: `${f}/`, ext: '.csv', history: { id: 'subject', at: 'valid_from', name: 'series', value: 'value' } })),
            // An event is observed when it is over: a meeting's row is valid to the day after its decision, the day a new
            // rate is in effect.
            ...daily.map(r => ({ path: valuesFile(r.topic, r.series), node: r.series, history: { at: r.unit === EVENTS_UNIT ? 'valid_to' : 'valid_from', values: ['value'] } })),
        ],
        predictions: [
            ...predicted.map(r => ({
                id: seriesProblemId(r.series), label: `${r.title}, ${horizons[0]} to ${horizons.at(-1)} observations ahead`, reality: 'physical',
                inputs: [r.series], targets: [r.series], context, horizon: horizons.at(-1), horizons: [...horizons], split: 'time',
                model: { hidden: [...model.hidden], epochs: model.epochs },
            })),
            ...connected.map(c => ({
                id: c.id, label: `${c.label}, ${horizons[0]} to ${horizons.at(-1)} observations ahead`, reality: 'physical',
                inputs: [c.target, ...c.with, { node: c.calendar, until: c.until }], targets: [c.target], asOf: c.target,
                context, horizon: horizons.at(-1), horizons: [...horizons], split: 'time', holdout: c.holdout,
                model: { hidden: [...model.hidden], epochs: model.epochs },
            })),
        ],
    };
}

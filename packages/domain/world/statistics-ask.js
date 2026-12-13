/**
 * Asking for a series (docs/statistics.md § demand): the pure part. One door on the platform and one on a host turn an
 * ask into a row of `statistics/asked.csv`, and read what the ask names once. Pure: no network, no Drive.
 *
 * An ask names a series in one of two ways. A catalog id (`fred:GDP`, `wdi:NY.GDP.MKTP.CD`) gives the adapter and its
 * params from the scheme. Else the ask names the adapter and its params itself. The row is checked against the
 * catalog and the adapter before anything is written, and a refusal is one sentence that says what to change.
 */
import { DEMAND_COLUMNS, VALUE_COLUMNS, appendValues, checkValue, csvObjects, csvText, demandProblems, freqLetter, keyOf, parseSeries, valuesOfRecords, TOPICS } from './statistics.js';
import { csvRows } from './sources/text.js';
import { checkParams, sourceById } from './sources.js';

/** The economies a WDI ask covers when it names none: the 46 of `demand.csv`'s WDI rows (G20, the larger economies, the world and the EU). */
export const WDI_COUNTRIES = Object.freeze(['USA', 'CHN', 'JPN', 'DEU', 'IND', 'GBR', 'FRA', 'ITA', 'BRA', 'CAN', 'RUS', 'KOR', 'AUS', 'MEX', 'IDN', 'TUR', 'SAU', 'ARG', 'ZAF', 'ESP', 'NLD', 'CHE', 'POL', 'SWE', 'BEL', 'NOR', 'IRN', 'THA', 'EGY', 'NGA', 'PAK', 'BGD', 'VNM', 'PHL', 'MYS', 'SGP', 'ISR', 'ARE', 'COL', 'CHL', 'PER', 'KEN', 'ETH', 'UKR', 'WLD', 'EUU']);

/**
 * What a catalog id of each scheme says of the read. `subject: true`: the records name no subject, so the ask does
 * (a series of FRED or BLS is about an entity the catalog does not state).
 */
const FROM_CATALOG = {
    fred: { adapter: 'fred', params: id => ({ series: id }), subject: true },
    bls: { adapter: 'bls', params: id => ({ series: id }), subject: true },
    wdi: { adapter: 'worldbank', params: (id, ask) => ({ indicator: id, countries: ask.countries ?? [...WDI_COUNTRIES] }), subject: false, frequency: 'A' },
    // OWID has no catalog: a chart's address is its id. Its licence is read only with the indicator id (an ask that names the adapter and its params gives it), else the values are held private.
    owid: { adapter: 'owid', params: (id, ask) => ({ slug: id, ...(ask.countries ? { entities: ask.countries } : {}) }), subject: false, frequency: 'A', catalog: false, fits: id => /^[a-z0-9][a-z0-9-]*$/.test(id) || 'the id is the chart\'s address, lower case with - (life-expectancy)' },
    // A package's daily downloads: the registry's name is the id (npm:commandagi, pypi:requests); no catalog.
    npm: { adapter: 'npm-downloads', params: id => ({ package: id }), subject: false, frequency: 'D', catalog: false, fits: id => /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(id) || 'the id is the npm package name (commandagi, @solana/web3.js)' },
    // UNHCR's totals by country: the id is <measure>-by-<origin|asylum> (unhcr:refugees-by-asylum); BTS's airline passengers: passengers-<domestic|international|total>. No catalogs.
    unhcr: { adapter: 'unhcr', params: id => { const [, measure, by] = /^(.+)-by-(origin|asylum)$/.exec(id) ?? []; return { measure, by }; }, subject: false, frequency: 'A', catalog: false, fits: id => /^(refugees|asylum-seekers|internally-displaced|stateless|returned-refugees|returned-idps)-by-(origin|asylum)$/.test(id) || 'the id is <refugees|asylum-seekers|internally-displaced|stateless|returned-refugees|returned-idps>-by-<origin|asylum> (refugees-by-asylum)' },
    bts: { adapter: 'bts-t100', params: id => ({ measure: id.replace(/^passengers-/, '') }), subject: false, frequency: 'M', catalog: false, fits: id => /^passengers-(domestic|international|total)$/.test(id) || 'the id is passengers-<domestic|international|total>' },
    pypi: { adapter: 'pypi-downloads', params: id => ({ package: id }), subject: false, frequency: 'D', catalog: false, fits: id => /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id) || 'the id is the PyPI project name (commandagi, requests)' },
};

/** The catalog row of `series` in the text of a catalog file: its line is found by its id, and only that line is parsed. → row | null. */
export function catalogRowIn(text, series) {
    const body = String(text ?? '');
    const found = body.indexOf(`\n${series},`);
    if (found < 0) return null;
    const at = found + 1;
    const end = body.indexOf('\n', at);
    const header = body.slice(0, body.indexOf('\n'));
    return csvObjects(`${header}\n${body.slice(at, end < 0 ? undefined : end)}\n`)[0] ?? null;
}

/** The file names of the parts a catalog of `scheme` may be written in (`catalogs/<scheme>.csv`, else `catalogs/<scheme>/0001.csv` …). */
export const catalogFiles = (scheme, parts = 40) => [`catalogs/${scheme}.csv`, ...Array.from({ length: parts }, (_, i) => `catalogs/${scheme}/${String(i + 1).padStart(4, '0')}.csv`)];

const sentence = problem => ({ ok: false, problem });

/**
 * Plan an ask → { ok: true, row, line? } (a new row, `line` its text for the file's end) | { ok: true, existing } (already
 * asked: nothing to write) | { ok: false, problem } (one sentence).
 *
 *   ask      { series, topic?, adapter?, params?, subject?, title?, unit?, frequency?, countries?, note? }
 *   catalog  the catalog row of ask.series, or null when the catalog has none
 *   held     the rows of demand.csv and asked.csv now
 *   by       the principal that asked: `agent:…`, `person:…`, `org:…`
 */
export function planAsk(ask, { catalog = null, held = [], by, via = '' } = {}) {
    if (!by) return sentence('an ask names the principal that made it');
    let scheme;
    try { ({ scheme } = parseSeries(ask?.series)); } catch (e) { return sentence(e.message); }
    const own = ask.adapter !== undefined || ask.params !== undefined;
    const from = FROM_CATALOG[scheme];
    let adapterId, params, subject = ask.subject ?? '', frequency = ask.frequency ?? '';
    if (own) {
        // An ask that names the adapter reads what it names, whatever the catalog holds.
        if (!ask.adapter) return sentence(`${ask.series}: name the adapter that reads it (params go with an adapter)`);
        adapterId = ask.adapter;
        params = ask.params ?? {};
        if (typeof params !== 'object' || Array.isArray(params)) return sentence(`${ask.series}: params is an object`);
    } else {
        if (!from) return sentence(`${ask.series}: the ${scheme} catalog gives no adapter; name the adapter and its params (docs/sources.md)`);
        if (!catalog && from.catalog !== false) return sentence(`${ask.series} is not in the ${scheme} catalog (statistics/catalogs): check the id, or name the adapter and its params`);
        const fits = from.fits?.(parseSeries(ask.series).id);
        if (typeof fits === 'string') return sentence(`${ask.series}: ${fits}`);
        adapterId = from.adapter;
        params = from.params(parseSeries(ask.series).id, ask);
        frequency = frequency || freqLetter(catalog?.frequency) || from.frequency || '';
    }
    const adapter = sourceById(adapterId);
    if (!adapter) return sentence(`${ask.series}: no source adapter ${adapterId} (docs/sources.md § the catalog)`);
    const bad = checkParams(adapter, params);
    if (bad.length) return sentence(`${ask.series}: ${adapterId} params: ${bad.join('; ')}`);
    if (!TOPICS.includes(ask.topic)) return sentence(`${ask.series}: topic is one of ${TOPICS.join(', ')}`);
    if (!own && from.subject && !subject) return sentence(`${ask.series}: name its subject (the entity it is about, as iso3:USA or geo:euro-area): the ${scheme} catalog does not say`);
    if (!freqLetter(frequency)) return sentence(`${ask.series}: frequency is A, S, Q, M, W or D (the catalog does not state it)`);
    const title = ask.title ?? catalog?.title ?? '';
    const row = {
        series: ask.series, topic: ask.topic, adapter: adapterId, params: JSON.stringify(params), subject,
        title, unit: ask.unit ?? catalog?.unit ?? '', frequency: freqLetter(frequency), asked_by: by,
        note: [ask.note, via].filter(Boolean).join('; '),
    };
    const again = held.find(r => r.series === row.series && (r.subject ?? '') === row.subject);
    if (again) return { ok: true, existing: again };
    const problems = demandProblems([row]);
    if (problems.length) return sentence(problems.join('; '));
    return { ok: true, row };
}

/**
 * The text to add at the end of asked.csv for `row`, given the file's text now: the header with the first row, a line
 * break first when the last line has none. The file is never rewritten.
 */
export function askedTail(held, row) {
    const text = String(held ?? '');
    if (!text.trim()) return csvText([row], DEMAND_COLUMNS);
    const line = csvText([row], DEMAND_COLUMNS).split('\n').slice(1).join('\n');
    return (text.endsWith('\n') ? '' : '\n') + line;
}

/** The first read of a values file's end: about 160 rows. A read that this tail does not cover reads one 8 times longer (`keptTail`). */
export const TAIL_BYTES = 64 * 1024;
export const TAIL_GROWTH = 8;

/**
 * The rows of a values file's tail: `text` is the file from byte `offset`. A tail that starts inside the file drops its
 * first line (it may be cut) and reads the rest under the header every append writes (`VALUE_COLUMNS`).
 * → { held: rows, base: the text the rows were read from, a header first }.
 */
export function tailRows({ text, offset }) {
    const body = String(text ?? '');
    if (!offset) return { held: csvObjects(body), base: body };
    const cut = body.indexOf('\n');
    const base = `${VALUE_COLUMNS.join(',')}\n${cut < 0 ? '' : body.slice(cut + 1)}`;
    return { held: csvObjects(base), base };
}

/**
 * Whether a tail decides which of `rows` the file holds. A row is the same observation only with the same `valid_from`,
 * and a later read rereads a window of the newest periods (FRED 1 100 days, the World Bank 8 years, npm 30 days). So the
 * tail covers the read when, for every subject the read returns, it holds a row of that subject older than the oldest
 * the read returned, or when it is the whole file. Else the keeper reads a longer tail.
 */
export function tailCovers(held, rows, offset) {
    if (!offset) return true;
    const oldest = new Map();
    for (const r of rows) if (!oldest.has(r.subject) || r.valid_from < oldest.get(r.subject)) oldest.set(r.subject, r.valid_from);
    const reached = new Set(held.filter(h => oldest.has(h.subject) && h.valid_from < oldest.get(h.subject)).map(h => h.subject));
    return [...oldest.keys()].every(s => reached.has(s));
}

/**
 * The rows of a read a values file does not hold, decided without holding the file: its text is fed in chunks (`push`,
 * in order), and only the read's own keys, the header and the line being read are kept. For a file no tail covers (a
 * subject first seen inside the read's window has no older row): production's cron ran out of memory on 2026-11-11
 * reading such files of 7 to 15 MB whole. → { push(text), end() → { fresh, endsWithNewline } }, `fresh` in the read's
 * order and once each, as `appendValues` adds them.
 */
export function freshAgainstStream(rows) {
    const want = new Map();
    for (const r of rows) {
        const k = keyOf(r);
        if (!want.has(k)) want.set(k, r);
    }
    const found = new Set();
    let head = null, pending = '', scanned = 0, inQuote = false, last = '';
    const record = text => {
        const [cells] = csvRows(text);
        if (!cells) return;
        if (!head) { head = cells; return; }
        const row = {};
        head.forEach((h, i) => { row[h] = cells[i] ?? ''; });
        const k = keyOf(row);
        if (want.has(k)) found.add(k);
    };
    return {
        push(chunk) {
            if (!chunk) return;
            last = chunk[chunk.length - 1];
            pending += chunk;
            let start = 0;
            // A newline inside quotes is a cell's (a doubled quote toggles twice).
            for (let i = scanned; i < pending.length; i++) {
                const c = pending.charCodeAt(i);
                if (c === 34) inQuote = !inQuote;
                else if (c === 10 && !inQuote) { record(pending.slice(start, i)); start = i + 1; }
            }
            pending = pending.slice(start);
            scanned = pending.length;
        },
        end() {
            if (pending.trim()) record(pending);
            return { fresh: [...want].filter(([k]) => !found.has(k)).map(([, r]) => r), endsWithNewline: last === '' || last === '\n' };
        },
    };
}

/**
 * The value rows one read of a demanded series adds to its values file, deduped against the file's tail
 * (docs/statistics.md § the keeper). `tail` is { text, offset, size } (`offset` 0: the whole file; `size` 0: no file).
 * `receipts` are the requests' urls without a key and their sha256. → { covered: false, rows } (read a longer tail) |
 * { covered: true, rows, added, append } (the text for the file's end; a header first for a new file) | { …, whole } (a
 * file of blank lines: written whole). Throws when a row fails the checks or the read gave no value.
 */
export function keptTail({ demand, tail, records, receipts, observedAt, reader }) {
    const rows = valuesOfRecords(records, demand, { source: receipts.map(x => x.url).join(' '), evidence: receipts.map(x => `sha256:${x.sha256}`).join(' '), observedAt, reader });
    const wrong = rows.flatMap(v => checkValue(v).map(p => `${v.subject} ${v.period}: ${p}`));
    if (wrong.length) throw new Error(`${wrong.length} row(s) fail the checks: ${wrong.slice(0, 3).join('; ')}`);
    if (!rows.length) throw new Error(`${records.length} record(s), no values`);
    const { held, base } = tailRows(tail);
    if (!tailCovers(held, rows, tail.offset)) return { covered: false, rows };
    const out = appendValues(base, rows);
    if (!out.added) return { covered: true, rows, added: 0, append: '' };
    if (out.text.startsWith(base)) return { covered: true, rows, added: out.added, append: out.text.slice(base.length) };
    return { covered: true, rows, added: out.added, whole: out.text };
}

/** Query parameters that carry a key: a receipt's url never holds them. */
const KEY_PARAMS = ['api_key', 'apikey', 'key', 'token', 'registrationkey'];
/** The url a receipt keeps for a request: without a key parameter. The url fetched and the adapter's `shownUrl` give the same string. */
export function receiptUrl(url) {
    const u = new URL(url);
    for (const name of [...u.searchParams.keys()]) if (KEY_PARAMS.includes(name.toLowerCase())) u.searchParams.delete(name);
    return u.toString();
}

/** The asked-for series: every row of demand.csv, then each row of asked.csv that names another series or subject. */
export const demandOf = (declared, asked) => [...declared, ...asked.filter(r => !declared.some(d => d.series === r.series && (d.subject ?? '') === (r.subject ?? '')))];

/**
 * The params of a series' read: a World Bank indicator's first read asks for its whole history (70 years), a later one
 * for the newest values; an Our World in Data chart's later read keeps its 8 newest periods (a whole chart is up to 55 000
 * records, in the cron's memory). `held`: the file has bytes.
 */
export const readParamsOf = (demand, held) => {
    const params = JSON.parse(demand.params || '{}');
    if (demand.adapter === 'worldbank') params.mrv = held ? 8 : 70;
    if (demand.adapter === 'owid' && held) params.recent ??= 8;
    return params;
};

/** The tool's description and arguments, one for the platform's MCP and a host's (`statistics_ask`). */
export const ASK_TOOL = Object.freeze({
    name: 'statistics_ask',
    description: 'Ask for a statistics series (docs/statistics.md § demand): the row is checked against the catalog and the source adapter, appended to the commandagi account\'s statistics/asked.csv with your principal, and the series is read once at once (paced under the publisher\'s limit); the keeper then keeps it up to date. The values go to the Drive only. Name a catalog id (series `fred:GDP`, `wdi:NY.GDP.MKTP.CD`, `owid:life-expectancy`: the address of an Our World in Data chart; `npm:commandagi`, `pypi:requests`: a package\'s daily downloads) with a topic (and a subject for FRED and BLS, which do not say what their series are about), or name the adapter and its params yourself (docs/sources.md). A series already asked for is a no-op: nothing is written or read. An unknown series or a fit that fails is refused with a sentence that says what to change.',
    inputSchema: Object.freeze({
        type: 'object',
        properties: {
            series: { type: 'string', description: '<scheme>:<the publisher\'s id>, as the catalog lists it (fred:GDP, wdi:NY.GDP.MKTP.CD, owid:life-expectancy, npm:commandagi)' },
            topic: { type: 'string', enum: [...TOPICS], description: 'the folder of its values' },
            subject: { type: 'string', description: 'what the values are about, when the records name none: iso3:USA, geo:euro-area (required for fred and bls)' },
            adapter: { type: 'string', description: 'the source adapter that reads it, when the catalog gives none (docs/sources.md)' },
            params: { type: 'object', description: 'the adapter\'s params (with adapter)', additionalProperties: true },
            countries: { type: 'array', items: { type: 'string' }, description: 'wdi: ISO codes to read (default: the 46 economies of demand.csv); owid: entity codes to keep (USA, OWID_WRL; default: every entity)' },
            title: { type: 'string' },
            unit: { type: 'string' },
            frequency: { type: 'string', description: 'A, S, Q, M, W or D, when the catalog does not state it' },
            note: { type: 'string', description: 'why you ask' },
        },
        required: ['series', 'topic'],
        additionalProperties: false,
    }),
});

/** The first problem an ask has before any catalog is read (its series, its topic, and the adapter and params it names), as one sentence; null when it fits. */
export function askShapeProblem(ask) {
    try { parseSeries(ask?.series); } catch (e) { return e.message; }
    if (!TOPICS.includes(ask.topic)) return `${ask.series}: topic is one of ${TOPICS.join(', ')}`;
    if (ask.adapter === undefined && ask.params === undefined) return null;
    const adapter = sourceById(ask.adapter);
    if (!adapter) return `${ask.series}: no source adapter ${JSON.stringify(ask.adapter)} (docs/sources.md § the catalog)`;
    const bad = checkParams(adapter, ask.params ?? {});
    return bad.length ? `${ask.series}: ${adapter.id} params: ${bad.join('; ')}` : null;
}

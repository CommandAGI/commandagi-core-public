import { bodyOf, csvRows, clip, DAY_CLOCK, decodeEntities, num, pathOf, printedHalf, withQuality, ymd } from './text.js';

/**
 * The SDMX helpers of the macro adapters (docs/sources.md § the macro adapters): SDMX-CSV rows as the ECB, the OECD,
 * Eurostat, the BIS and the IMF write them, their periods, and their observation status. Pure.
 */

/** The columns an SDMX-CSV writes before the series' dimensions. */
const STRUCTURE = new Set(['STRUCTURE', 'STRUCTURE_ID', 'STRUCTURE_NAME', 'ACTION', 'DATAFLOW', 'LAST UPDATE', 'KEY']);

/** SDMX's CL_OBS_STATUS (and Eurostat's flags) as the record's `quality.status`; any other code says nothing more. */
export const OBS_STATUS = Object.freeze({ P: 'preliminary', p: 'preliminary', E: 'estimate', e: 'estimate', I: 'estimate', s: 'estimate', F: 'forecast', f: 'forecast' });

const FREQ = { D: 'D', B: 'D', W: 'W', M: 'M', Q: 'Q', S: 'S', H: 'S', A: 'A', DAILY: 'D', WEEKLY: 'W', MONTHLY: 'M', QUARTERLY: 'Q', SEMIANNUAL: 'S', ANNUAL: 'A' };
/** A frequency code or word as one letter (`D`, `W`, `M`, `Q`, `S`, `A`), or null. */
export const freqOf = text => FREQ[String(text ?? '').toUpperCase().replace(/[^A-Z]/g, '')] ?? null;

/** The Monday of ISO week `w` of `year`, as YYYY-MM-DD. */
function isoWeekMonday(year, w) {
    const jan4 = Date.UTC(year, 0, 4);
    const monday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 86400000;
    return new Date(monday + (w - 1) * 7 * 86400000).toISOString().slice(0, 10);
}

/**
 * An SDMX period as the day it starts: `2026-10-09`, `2026-09` and `2026-M09`, `2026-Q2`, `2026-W40` (ISO week),
 * `2026-S1`, `2026`. Null for a form not listed.
 */
export function sdmxDate(period) {
    const p = String(period ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return p;
    let m = /^(\d{4})-M?(\d{2})$/.exec(p);
    if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return ymd(m[1], Number(m[2]), 1);
    if ((m = /^(\d{4})-Q([1-4])$/.exec(p))) return ymd(m[1], 3 * Number(m[2]) - 2, 1);
    if ((m = /^(\d{4})-W(\d{2})$/.exec(p)) && Number(m[2]) >= 1 && Number(m[2]) <= 53) return isoWeekMonday(Number(m[1]), Number(m[2]));
    if ((m = /^(\d{4})-[SH]([12])$/.exec(p))) return ymd(m[1], m[2] === '1' ? 1 : 7, 1);
    if (/^\d{4}$/.test(p)) return ymd(p, 1, 1);
    return null;
}

/**
 * `{ half }` of a printed value: half the last of the decimals the publisher declares (`DECIMALS`), else of the
 * digits printed. The declared decimals are the publisher's rounding: the ECB prints a rate of 2.00 as `2` and declares
 * 7 (the rate is set to the basis point), the OECD prints 97.41035 and declares 2.
 */
export function publishedHalf(printed, decimals) {
    if (Number.isInteger(decimals) && decimals >= 0 && decimals <= 12) return { half: Number((0.5 * 10 ** -decimals).toPrecision(12)) };
    return printedHalf(printed);
}

/** The rows of an SDMX-CSV answer as objects by header name; throws on a refusal or an answer that is not SDMX-CSV. */
export function sdmxRows(response, id) {
    const text = bodyOf(response);
    if (/^\s*</.test(text)) throw new Error(`${id}: ${pathOf(response.url)} answered XML, not SDMX-CSV`);
    const [head, ...rows] = csvRows(text);
    if (!head?.includes('TIME_PERIOD') || !head.includes('OBS_VALUE')) throw new Error(`${id}: ${pathOf(response.url)} is not SDMX-CSV`);
    return { head, rows: rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))) };
}

const firstOf = (row, ...names) => {
    for (const n of names) if (row[n] !== undefined && row[n] !== '') return row[n];
    return null;
};
const int = text => (text === null || text === '' || !Number.isInteger(Number(text)) ? null : Number(text));

/**
 * Records of one SDMX-CSV answer. `dims` is the number of the key's dimensions (the parts of the asked key): they are
 * the first columns after the structure columns. `flow` is the dataflow's short id; a series is `<flow>.<key>` and
 * its record is about `<scheme>:<flow>.<key>`. `statusOf(row)` may give a status the row's code does not (the IMF's
 * projections).
 */
export function sdmxRecords({ id, cls, scheme, flow, dims, response, statusOf = () => null }) {
    const { head, rows } = sdmxRows(response, id);
    const start = head.findIndex(h => !STRUCTURE.has(h));
    const dimNames = head.slice(start, start + dims);
    if (dimNames.length !== dims || dimNames.includes('TIME_PERIOD')) throw new Error(`${id}: the answer has fewer dimensions than the key asks`);
    const records = [];
    for (const row of rows) {
        const printed = row.OBS_VALUE?.trim() ?? '';
        const value = num(printed);
        const period = row.TIME_PERIOD;
        const date = sdmxDate(period);
        if (value === null || !date) continue;
        const key = dimNames.map(d => row[d]).join('.');
        const series = `${flow}.${key}`;
        const name = firstOf(row, 'TITLE', 'SERIES_NAME', 'TITLE_COMPL');
        const code = firstOf(row, 'OBS_STATUS', 'OBS_FLAG');
        const decimals = int(firstOf(row, 'DECIMALS', 'DECIMALS_DISPLAYED'));
        const frequency = freqOf(firstOf(row, 'FREQ', 'freq', 'FREQUENCY'));
        const status = statusOf(row) ?? OBS_STATUS[code] ?? null;
        records.push({
            key: `${series}:${period}:${printed}`,
            class: cls,
            at: date,
            title: clip(`${name ?? series} ${period}: ${printed}${status ? ` (${status})` : ''}`, 300),
            about: `${scheme}:${series}`,
            data: {
                series,
                name: name ? clip(name, 300) : null,
                area: firstOf(row, 'REF_AREA', 'COUNTRY', 'BORROWERS_CTY', 'geo'),
                frequency,
                period,
                date,
                value,
                unit: firstOf(row, 'UNIT', 'UNIT_MEASURE', 'unit') ?? 'not stated',
                unitMult: int(firstOf(row, 'UNIT_MULT', 'SCALE')),
                decimals,
                obsStatus: code,
            },
            ...withQuality({ u: (u => (u ? { value: u } : null))(publishedHalf(printed, decimals)), status, clock: frequency === 'D' ? DAY_CLOCK : null }),
        });
    }
    return records;
}

/** A key of SDMX's REST grammar: dimension values (letters, digits, `_`, `@`, `-`), `+` between alternatives, `.` between dimensions. */
export function checkKey(id, key) {
    if (!/^[A-Za-z0-9_@+-]*(\.[A-Za-z0-9_@+-]*)*$/.test(key ?? '') || !key) throw new Error(`${id}: key is an SDMX key (D.U2.EUR.4F.KR.DFR.LEV), not ${JSON.stringify(key)}`);
    return key.split('.').length;
}

const attr = (attrs, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
/**
 * The dataflows of an SDMX-ML structure message (`/dataflow/…`): `{ agency, id, version, name }` each, the name in
 * English when the message gives one. Every SDMX publisher writes the same elements under its own prefix
 * (`structure:`, `str:`, `s:`), so the prefix is any.
 */
export function sdmxDataflows(xml) {
    const out = [];
    for (const m of String(xml ?? '').matchAll(/<((?:[A-Za-z]+:)?)Dataflow\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1Dataflow>)/g)) {
        const [, , attrs, body = ''] = m;
        const names = [...body.matchAll(/<(?:[A-Za-z]+:)?Name\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z]+:)?Name>/g)].map(n => ({ lang: attr(n[1], 'xml:lang'), text: decodeEntities(n[2]).trim() }));
        const id = attr(attrs, 'id');
        if (!id) continue;
        out.push({ agency: attr(attrs, 'agencyID'), id, version: attr(attrs, 'version'), name: (names.find(n => n.lang === 'en') ?? names[0])?.text ?? null });
    }
    return out;
}

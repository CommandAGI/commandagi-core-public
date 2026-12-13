import { bodyOf, csvRows, num, pathOf, ymd } from './text.js';

const GRAPHER = 'https://ourworldindata.org/grapher';
const INDICATORS = 'https://api.ourworldindata.org/v1/indicators';

/**
 * Whether a licence name (an origin's `license.name` in OWID's indicator metadata) lets the data be passed on. A
 * non-commercial or no-derivatives licence, a publisher's "Copyright ©", "JSTOR terms" and a name nobody listed here
 * do not: what was not read as open is not passed on (docs/statistics.md § licences and privacy).
 */
export function openLicence(name) {
    const n = String(name ?? '').split('#')[0].trim();
    if (!n) return false;
    if (n.startsWith('CC BY')) return !n.includes('NC') && !n.includes('ND');
    return n.startsWith('CC0') || n.startsWith('Public domain') || n.startsWith('Open Government Licence');
}

/** The subject OWID's entity code names: an ISO alpha-3 code as `iso3:` (the keeper's rule), an `OWID_` aggregate as `geo:` (OWID_WRL is `geo:world`). */
export function subjectOfCode(code) {
    if (code === 'OWID_WRL') return 'geo:world';
    if (code.startsWith('OWID_')) return `geo:${code.slice(5).toLowerCase()}`;
    return /^[A-Z]{3}$/.test(code) ? `iso3:${code}` : null;
}

/**
 * Our World in Data's grapher, keyless: one chart (`slug`) as the CSV the chart's Download offers (`csvType=full`, the
 * columns by their short names) and its metadata JSON, which names each column's unit and OWID indicator. A chart is
 * one value column, or the `column` named when it has several. Rows are annual (`year`) or daily (`day`); a row with no
 * entity code (a region OWID draws but does not code) and a year before 1 are skipped. `entities` keeps only those
 * codes (`USA`, `OWID_WRL`): a chart of every country and year is about 1 MB, a statistics series wants its economies.
 * `recent` keeps only the newest periods (the 8 newest years or days): a re-read of a series the Drive holds. A whole
 * chart is up to about 55 000 records, and the cron that reads it shares one isolate's memory with every other duty
 * (production's ticks ran out of memory on population-density, 2026-11-11).
 *
 * The licence is per chart. OWID's own data is CC BY 4.0; the data it republishes keeps its provider's licence, which
 * is in the indicator's metadata (`api.ourworldindata.org/v1/indicators/<id>.metadata.json`: `nonRedistributable` and
 * each origin's `license`). `indicator` is that id: the adapter reads it with the chart and refuses when the chart's
 * column is another indicator now. Without it the licence is not read, and the values are held private.
 */
export default {
    id: 'owid',
    describe: 'Our World in Data grapher (keyless): any chart\'s CSV and metadata, a country and year a record; the chart\'s licence from its indicator',
    terms: 'owid',
    classes: ['owid.observation'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { slug: 'string', indicator: 'number?', column: 'string?', entities: 'string[]?', recent: 'number?' },
    requests({ slug, indicator }) {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(slug ?? '')) throw new Error(`owid: slug is a chart's address (life-expectancy), not ${JSON.stringify(slug)}`);
        if (indicator !== undefined && !(Number.isInteger(indicator) && indicator > 0)) throw new Error('owid: indicator is OWID\'s whole-number indicator id');
        const query = '?v=1&csvType=full&useColumnShortNames=true';
        return [
            { url: `${GRAPHER}/${slug}.csv${query}`, headers: { accept: 'text/csv' } },
            { url: `${GRAPHER}/${slug}.metadata.json${query}`, headers: { accept: 'application/json' } },
            ...(indicator ? [{ url: `${INDICATORS}/${indicator}.metadata.json`, headers: { accept: 'application/json' } }] : []),
        ];
    },
    parse({ slug, indicator, column, entities, recent }, responses) {
        const [csv, meta, full] = responses;
        for (const r of responses) if (r.status >= 400) throw new Error(`owid: HTTP ${r.status} from ${pathOf(r.url)}`);
        if (!csv || !meta) throw new Error('owid: the chart\'s CSV and metadata are both needed');
        const metadata = JSON.parse(bodyOf(meta));
        if (!metadata?.columns || typeof metadata.columns !== 'object') throw new Error(`owid: ${pathOf(meta.url)} is not a chart's metadata`);
        const [head, ...rows] = csvRows(bodyOf(csv));
        if (!head) throw new Error(`owid: ${pathOf(csv.url)} is empty`);
        const at = name => head.indexOf(name);
        const time = at('year') >= 0 ? 'year' : at('day') >= 0 ? 'day' : null;
        if (at('entity') < 0 || at('code') < 0 || !time) throw new Error(`owid: ${slug}.csv has no entity, code and year or day columns (${head.join(', ')})`);
        const valued = head.filter(h => !['entity', 'code', 'year', 'day'].includes(h) && metadata.columns[h]?.type !== 'SeriesAnnotation' && !h.endsWith('__annotations') && ['Numeric', 'Integer', 'Float'].includes(metadata.columns[h]?.type));
        const col = column ?? (valued.length === 1 ? valued[0] : null);
        if (!col) throw new Error(`owid: ${slug} has ${valued.length} value columns (${valued.join(', ')}): name one as column`);
        if (!valued.includes(col)) throw new Error(`owid: ${slug} has no numeric column ${JSON.stringify(col)} (${valued.join(', ')})`);
        const info = metadata.columns[col];
        if (full) {
            if (info.owidVariableId !== indicator) throw new Error(`owid: ${slug} column ${col} is indicator ${info.owidVariableId} now, not ${indicator}: check the licence of the new one`);
        }
        const licences = full ? JSON.parse(bodyOf(full)) : null;
        const names = licences ? (licences.origins ?? []).map(o => (typeof o.license === 'string' ? o.license : o.license?.name) ?? null) : [];
        const redistributable = !!licences && licences.nonRedistributable === false && names.length > 0 && names.every(openLicence);
        const producers = licences ? [...new Set((licences.origins ?? []).map(o => o.producer).filter(Boolean))] : [];
        const keep = entities ? new Set(entities) : null;
        const [iEntity, iCode, iTime, iValue] = [at('entity'), at('code'), at(time), at(col)];
        if (recent !== undefined && !(Number.isInteger(recent) && recent > 0)) throw new Error('owid: recent is a whole number of periods');
        // The newest `recent` periods of the chart, read before any record is made (a year sorts by its number, a day by its text).
        let newest = null;
        if (recent) {
            const periods = [...new Set(rows.map(r => r[iTime] ?? '').filter(t => (time === 'year' ? /^-?\d{1,5}$/.test(t) : /^\d{4}-\d{2}-\d{2}$/.test(t))))];
            periods.sort((a, b) => (time === 'year' ? Number(b) - Number(a) : b < a ? -1 : b > a ? 1 : 0));
            newest = new Set(periods.slice(0, recent));
        }
        const records = [];
        for (const row of rows) {
            if (newest && !newest.has(row[iTime] ?? '')) continue;
            const code = row[iCode] ?? '';
            if (!code || (keep && !keep.has(code))) continue;
            const value = num(row[iValue]);
            if (value === null) continue;
            const t = row[iTime] ?? '';
            let date, period;
            if (time === 'year') {
                if (!/^-?\d{1,5}$/.test(t) || Number(t) < 1 || Number(t) > 9999) continue;
                period = String(Number(t));
                date = ymd(period.padStart(4, '0'), 1, 1);
            } else {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new Error(`owid: ${slug}.csv day ${JSON.stringify(t)} is not a date`);
                period = date = t;
            }
            const subject = subjectOfCode(code);
            records.push({
                key: `${slug}:${col}:${code}:${period}:${row[iValue]}`,
                class: 'owid.observation',
                at: date,
                title: `${metadata.chart?.title ?? slug}, ${row[iEntity]} ${period}: ${row[iValue]}`,
                about: `owid:${slug}/${code}`,
                data: {
                    series: slug, column: col, name: metadata.chart?.title ?? null, area: code, subject, iso3: /^[A-Z]{3}$/.test(code) ? code : null,
                    entity: row[iEntity], frequency: time === 'year' ? 'A' : 'D', period, date, value, unit: info.unit || info.shortUnit || 'not stated',
                    indicator: info.owidVariableId ?? null, licences: names, producers, redistributable,
                },
            });
        }
        return records;
    },
    /** The terms ids the answer adds: a chart whose data is not read as open (or whose licence was not read) is `owid-restricted`. */
    readTerms(records) {
        return records.some(r => r.data?.redistributable !== true) ? ['owid', 'owid-restricted'] : ['owid'];
    },
};

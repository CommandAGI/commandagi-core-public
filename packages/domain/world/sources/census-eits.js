import { bodyOf, keyedRequest, num, pathOf, periodDate, printedU, secret } from './text.js';

/** The programs the adapter knows by name; another EITS program id is read the same way. */
export const PROGRAMS = {
    marts: 'Advance monthly retail trade',
    advm3: 'Advance durable goods (M3)',
    m3: 'Manufacturers’ shipments, inventories and orders (M3)',
    resconst: 'New residential construction',
    vip: 'Construction spending',
    ftd: 'International trade in goods and services',
};

/**
 * The advance reports: the newest month of each of their series is the advance estimate, which the next report
 * revises (Census, "Advance Monthly Sales for Retail and Food Services" and "Advance Report on Durable Goods").
 */
const ADVANCE = new Set(['marts', 'advm3']);

const FIELDS = ['cell_value', 'data_type_code', 'time_slot_id', 'error_data', 'category_code', 'seasonally_adj'];

/** `since` less one year as YYYY-MM (Census revises the months before), or 2000-01 for a first read. */
function from(since) {
    if (!since) return '2000-01';
    const y = Number(since.slice(0, 4)), m = since.slice(5, 7);
    if (!Number.isFinite(y) || !/^\d{2}$/.test(m)) throw new Error(`census-eits: since is not an ISO time: ${since}`);
    return `${y - 1}-${m}`;
}

/**
 * Census economic indicators time series (`timeseries/eits/<program>`), national: advance retail sales (`marts`),
 * durable goods (`advm3`), housing starts (`resconst`), construction spending (`vip`), the trade balance (`ftd`).
 * One record per value of a category, data type and adjustment; the key holds the value: the advance estimate and each
 * revision are their own records.
 */
export default {
    id: 'census-eits',
    describe: 'Census economic indicators (advance retail, durable goods, construction, trade), national; needs a Census key',
    classes: ['census.indicator'],
    terms: 'census',
    needs: ['census.API_KEY'],
    optional: [],
    minEvery: '6h',
    params: { program: 'string', category: 'string?', dataType: 'string?' },
    requests({ program, category, dataType }, { secrets, since } = {}) {
        const key = secret(secrets, 'census.API_KEY', 'census-eits');
        if (!/^[a-z0-9]+$/.test(program)) throw new Error(`census-eits: a program is an EITS id like "marts", not ${JSON.stringify(program)}`);
        const query = [['get', FIELDS.join(',')], ['for', 'us:*'], ['time', `from ${from(since)}`], ['category_code', category], ['data_type_code', dataType], ['key', key]];
        return [keyedRequest(`https://api.census.gov/data/timeseries/eits/${program}`, query, ['key'], { accept: 'application/json' })];
    },
    parse({ program }, responses) {
        const records = [];
        for (const response of responses) {
            // No row matches: Census answers 204 with no body.
            if (response.status === 204) continue;
            const text = bodyOf(response);
            if (!text.trim().startsWith('[')) throw new Error(`census-eits: ${pathOf(response.url)} answered no table (an invalid key answers an HTML page)`);
            const [head, ...rows] = JSON.parse(text);
            const col = Object.fromEntries(['cell_value', 'data_type_code', 'error_data', 'category_code', 'seasonally_adj', 'time', 'time_slot_id'].map(n => [n, head.indexOf(n)]));
            if (col.cell_value < 0 || col.time < 0) throw new Error('census-eits: no cell_value or time column');
            for (const row of rows) {
                const text = row[col.cell_value], value = num(text), time = row[col.time], at = periodDate(time);
                if (value === null || !at) continue;
                const category = row[col.category_code], dataType = row[col.data_type_code], adjusted = row[col.seasonally_adj] === 'yes';
                const slot = row[col.time_slot_id] && row[col.time_slot_id] !== '0' ? `:${row[col.time_slot_id]}` : '';
                records.push({
                    key: `${program}:${category}:${dataType}:${adjusted ? 'sa' : 'nsa'}${slot}:${time}:${text}`,
                    class: 'census.indicator',
                    at,
                    title: `${PROGRAMS[program] ?? program} ${category} ${dataType}${adjusted ? ' (SA)' : ''} ${time}: ${text}`,
                    about: `census:${program}:${category}`,
                    data: { program, category, dataType, seasonallyAdjusted: adjusted, errorMeasure: row[col.error_data] === 'yes', period: time, value },
                    quality: { u: printedU({ value: text }) },
                });
            }
        }
        if (ADVANCE.has(program)) {
            const series = r => r.key.slice(0, r.key.lastIndexOf(`:${r.data.period}:`));
            const newest = new Map();
            for (const r of records) if (!(newest.get(series(r)) >= r.at)) newest.set(series(r), r.at);
            for (const r of records) if (newest.get(series(r)) === r.at) r.quality.status = 'preliminary';
        }
        for (const r of records) if (!Object.keys(r.quality.u).length) delete r.quality.u;
        for (const r of records) if (!Object.keys(r.quality).length) delete r.quality;
        return records;
    },
};

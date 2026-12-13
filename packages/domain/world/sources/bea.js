import { json, num, printedU, withQuality, ymd } from './text.js';

/** "2026" → 2026-01-01, "2026Q2" → 2026-04-01, "2026M3" → 2026-03-01 (BEA's TimePeriod forms). */
function periodStart(period) {
    const m = /^(\d{4})(?:Q([1-4])|M(\d{1,2}))?$/.exec(period ?? '');
    if (!m) return null;
    return ymd(m[1], m[2] ? 3 * Number(m[2]) - 2 : m[3] ? Number(m[3]) : 1, 1);
}

const defined = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

/**
 * The InputOutput tables the adapter names (BEA's GetParameterValues TableID, 2026-11-04). The answer states no unit:
 * the make-use tables are in millions of dollars, the requirements tables are dollars of output a dollar of final
 * demand (a ratio). `kind` is what a row and a column are: `use` (a commodity used by an industry or a final use),
 * `supply` (a commodity made by an industry, or supplied by imports, margins and taxes), `requirements`.
 */
export const IO_TABLES = Object.freeze({
    258: { kind: 'use', level: 'sector', unit: 'USD', unitMultiplier: 6 },
    259: { kind: 'use', level: 'summary', unit: 'USD', unitMultiplier: 6 },
    261: { kind: 'supply', level: 'sector', unit: 'USD', unitMultiplier: 6 },
    262: { kind: 'supply', level: 'summary', unit: 'USD', unitMultiplier: 6 },
    56: { kind: 'requirements', level: 'sector', basis: 'industry-by-commodity', unit: '1', unitMultiplier: 0 },
    57: { kind: 'requirements', level: 'summary', basis: 'industry-by-commodity', unit: '1', unitMultiplier: 0 },
    58: { kind: 'requirements', level: 'sector', basis: 'commodity-by-commodity', unit: '1', unitMultiplier: 0 },
    59: { kind: 'requirements', level: 'summary', basis: 'commodity-by-commodity', unit: '1', unitMultiplier: 0 },
    60: { kind: 'requirements', level: 'sector', basis: 'industry-by-industry', unit: '1', unitMultiplier: 0 },
    61: { kind: 'requirements', level: 'summary', basis: 'industry-by-industry', unit: '1', unitMultiplier: 0 },
});

/** One InputOutput cell as a record: the key holds the value, so a revised table's cell is a new record. */
function ioRecord(row) {
    const value = num(row.DataValue), at = periodStart(row.Year);
    if (value === null || !at) return null;
    const t = IO_TABLES[row.TableID] ?? {};
    return {
        key: `io:${row.TableID}:${row.Year}:${row.RowCode || '-'}:${row.ColCode || '-'}:${row.DataValue}`,
        class: 'bea.io',
        at,
        title: `${row.RowDescr} → ${row.ColDescr} ${row.Year}: ${row.DataValue}`,
        about: `bea:io:${row.TableID}`,
        data: defined({ table: row.TableID, kind: t.kind, level: t.level, basis: t.basis, year: row.Year, row: row.RowCode, rowDescription: row.RowDescr, rowType: row.RowType, column: row.ColCode, columnDescription: row.ColDescr, columnType: row.ColType, value, unit: t.unit, unitMultiplier: t.unitMultiplier }),
        ...withQuality({ u: printedU({ value: row.DataValue }) }),
    };
}

/**
 * BEA API GetData for one NIPA table (`table`) or one InputOutput table (`tableId`: IO_TABLES; `year`, else every year,
 * or the year of `since` and the one before). Needs bea.API_KEY. The key holds the value: GDP's advance, second and
 * third estimates and the annual revisions are each their own record. The secret is a query parameter (BEA takes it no
 * other way), so each request also names `shownUrl`, the same URL without it, for provenance.
 */
export default {
    id: 'bea',
    describe: 'BEA NIPA tables (GDP, income, PCE …) by table name, and the input-output make, use and requirements tables by TableID; needs a BEA API key',
    classes: ['bea.observation', 'bea.io'],
    terms: 'bea',
    needs: ['bea.API_KEY'],
    optional: [],
    minEvery: '6h',
    // A first read is a later read's window (three years), not every year since 1929.
    start: '1d',
    rate: { by: 'bea', limits: [{ per: '1m', max: 100 }] },
    params: { table: 'string?', tableId: 'string?', year: 'string?', frequency: 'string?' },
    requests({ table, tableId, year, frequency = 'Q' }, { secrets = {}, since } = {}) {
        const key = secrets['bea.API_KEY'];
        if (!key) throw new Error('bea: needs bea.API_KEY');
        if (!table === !tableId) throw new Error('bea: names a NIPA table or an InputOutput tableId, one of them');
        if (year !== undefined && year !== null && !/^(\d{4}(,\d{4})*|ALL|X)$/.test(year)) throw new Error('bea: year is a year, years joined by commas, ALL or X');
        const y = since ? Number(since.slice(0, 4)) : null;
        const query = tableId
            ? `method=GetData&datasetname=InputOutput&TableID=${encodeURIComponent(tableId)}&Year=${year ?? (y ? `${y - 1},${y}` : 'ALL')}&ResultFormat=JSON`
            : `method=GetData&datasetname=NIPA&TableName=${encodeURIComponent(table)}&Frequency=${encodeURIComponent(frequency)}&Year=${year ?? (y ? `${y - 1},${y},${y + 1}` : 'X')}&ResultFormat=JSON`;
        return [{ url: `https://apps.bea.gov/api/data?UserID=${encodeURIComponent(key)}&${query}`, shownUrl: `https://apps.bea.gov/api/data?${query}`, headers: { accept: 'application/json' } }];
    },
    parse({ table }, responses) {
        const records = [];
        for (const response of responses) {
            const api = json(response).BEAAPI ?? {};
            // NIPA answers one Results object; InputOutput answers a list of them.
            const results = [api.Results ?? {}].flat();
            const error = api.Error ?? results.find(r => r.Error)?.Error;
            if (error) throw new Error(`bea: ${error.APIErrorDescription ?? JSON.stringify(error)}`);
            for (const row of results.flatMap(r => r.Data ?? [])) {
                if (row.TableID !== undefined && row.RowCode !== undefined) {
                    const r = ioRecord(row);
                    if (r) records.push(r);
                    continue;
                }
                const value = num(row.DataValue), at = periodStart(row.TimePeriod);
                if (value === null || !at) continue;
                const name = row.TableName ?? table;
                const series = row.SeriesCode ?? [row.Code, row.GeoFips].filter(Boolean).join(':');
                records.push({
                    key: `${name}:${series}:${row.TimePeriod}:${row.DataValue}`,
                    class: 'bea.observation',
                    at,
                    title: `${row.LineDescription ?? row.GeoName ?? series} ${row.TimePeriod}: ${row.DataValue}${row.CL_UNIT ? ` (${row.CL_UNIT})` : ''}`,
                    about: `bea:${name}`,
                    data: defined({ table: name, series, line: row.LineNumber, description: row.LineDescription, geoFips: row.GeoFips, geoName: row.GeoName, period: row.TimePeriod, value, unit: row.CL_UNIT, unitMultiplier: num(row.UNIT_MULT), metric: row.METRIC_NAME }),
                    ...withQuality({ u: printedU({ value: row.DataValue }) }),
                });
            }
        }
        return records;
    },
};

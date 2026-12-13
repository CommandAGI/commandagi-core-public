import { bodyOf, clocked, csvRows, daysBefore, json, num, printedU, withQuality } from './text.js';

const FSI_CSV = 'https://www.financialresearch.gov/financial-stress-index/data/fsi.csv';
const API = 'https://data.financialresearch.gov/v1';
/** The FSI file holds every day since 2000; a read keeps its newest rows (history is the bulk loader's job). */
const FSI_ROWS = 30;
const STFM_ROWS = 250;
/** The FSI file's columns, by its header words, to the record's fields. */
const FSI_COLUMNS = {
    'OFR FSI': 'fsi', Credit: 'credit', 'Equity valuation': 'equityValuation', 'Safe assets': 'safeAssets', Funding: 'funding',
    Volatility: 'volatility', 'United States': 'unitedStates', 'Other advanced economies': 'otherAdvanced', 'Emerging markets': 'emergingMarkets',
};
const VINTAGE = { Preliminary: 'preliminary', Final: 'final' };

/**
 * The Office of Financial Research (keyless), one `kind` a script:
 * - `fsi`: the OFR Financial Stress Index (a daily index; zero is average stress, positive is above average) and its
 *   five category and three region contributions, from the index's CSV (the API does not serve it). The newest 30 days
 *   a read. OFR re-estimates the index, so a changed value is a new record (key `<date>:<fsi>`).
 * - `stfm`: one Short-term Funding Script series of the OFR API (`series`: its mnemonic, e.g. `REPO-TRI_AR_OO-P`,
 *   the tri-party overnight repo rate). Two requests: the series' unit and vintage, and its observations (from 30 days
 *   before `since`; the whole series on a first read, newest 250 kept). A mnemonic ending `-P` is the preliminary
 *   vintage and `-F` the final one: `quality.status` says which. A null observation (no trades, or withheld) is no
 *   record.
 */
export default {
    id: 'ofr',
    describe: 'Office of Financial Research: the Financial Stress Index and Short-term Funding Monitor series; keyless',
    terms: 'ofr',
    classes: ['ofr.fsi', 'ofr.observation'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { kind: ['fsi', 'stfm'], series: 'string?' },
    requests({ kind, series }, { since } = {}) {
        if (kind === 'fsi') return [{ url: FSI_CSV, headers: { accept: 'text/csv' } }];
        if (kind !== 'stfm') throw new Error(`ofr: kind is "fsi" or "stfm", not ${JSON.stringify(kind)}`);
        if (!/^[A-Z0-9_-]+$/.test(series ?? '')) throw new Error('ofr: stfm needs a series mnemonic (e.g. REPO-TRI_AR_OO-P)');
        const headers = { accept: 'application/json' };
        const start = since ? `&start_date=${daysBefore(since, 30)}` : '';
        return [
            { url: `${API}/metadata/query?mnemonic=${series}&fields=unit,description`, headers },
            { url: `${API}/series/timeseries?mnemonic=${series}${start}`, headers },
        ];
    },
    parse({ kind, series }, responses) {
        const records = [];
        if (kind === 'fsi') {
            for (const response of responses) {
                const [head, ...rows] = csvRows(bodyOf(response));
                if (head?.[0] !== 'Date' || head[1] !== 'OFR FSI') throw new Error('ofr: not the FSI file');
                for (const row of rows.slice(-FSI_ROWS)) {
                    const fsi = num(row[1]);
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(row[0]) || fsi === null) continue;
                    const data = { date: row[0] };
                    head.forEach((name, i) => { if (FSI_COLUMNS[name]) data[FSI_COLUMNS[name]] = num(row[i]); });
                    records.push({ key: `${row[0]}:${row[1]}`, class: 'ofr.fsi', at: row[0], title: `OFR Financial Stress Index ${row[0]}: ${row[1]}`, about: 'ofr:FSI', data, ...withQuality({ u: printedU({ fsi: row[1] }) }) });
                }
            }
            return clocked(records);
        }
        for (const response of responses) bodyOf(response);
        const meta = responses.find(r => r.url.includes('/metadata/'));
        const values = responses.find(r => r.url.includes('/timeseries'));
        if (!meta || !values) throw new Error('ofr: stfm needs the metadata and the observations');
        const m = json(meta);
        const rows = json(values);
        if (!Array.isArray(rows)) throw new Error(`ofr: ${typeof rows === 'string' ? rows : 'no observations'}`);
        const name = m.description?.name ?? null, status = VINTAGE[m.description?.vintage] ?? (series.endsWith('-P') ? 'preliminary' : series.endsWith('-F') ? 'final' : null);
        const unit = m.unit?.name ?? null, magnitude = num(m.unit?.magnitude) ?? 0, precision = num(m.unit?.precision);
        for (const [date, value] of rows.slice(-STFM_ROWS)) {
            if (value === null || value === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
            records.push({
                key: `${series}:${date}:${value}`,
                class: 'ofr.observation',
                at: date,
                title: `${name ?? series} ${date}: ${value}${unit === 'Percent' ? '%' : ''}`,
                about: `ofr:${series}`,
                data: { series, name, date, value, unit, magnitude, precision },
                // The series' metadata gives its published decimals: its rounding.
                ...withQuality({ u: precision !== null ? { value: { half: Number((0.5 * 10 ** -precision).toPrecision(12)) } } : null, status }),
            });
        }
        return clocked(records);
    },
};

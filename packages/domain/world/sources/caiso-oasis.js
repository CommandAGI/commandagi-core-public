import { bodyOf, clocked, csvRows, num, printedU, withQuality } from './text.js';

const BASE = 'https://oasis.caiso.com/oasisapi/SingleZip';
const DAY = 86400000;
/** The two runs a read asks for: the metered hourly load, and the day-ahead forecast. */
const RUNS = [
    { run: 'ACTUAL', kind: 'demand', item: 'SYS_FCST_ACT_MW', from: -1, to: 2 },
    { run: 'DAM', kind: 'forecast', item: 'SYS_FCST_DA_MW', from: 0, to: 2 },
];
const HEADER = 'INTERVALSTARTTIME_GMT,INTERVALENDTIME_GMT,LOAD_TYPE,OPR_DT,OPR_HR,OPR_INTERVAL,MARKET_RUN_ID,TAC_AREA_NAME,LABEL,XML_DATA_ITEM,POS,MW,EXECUTION_TYPE,GROUP';
/** CAISO's TAC areas the monitors read, as EIA's balancing authority codes. */
export const AREA_GRID = { 'CA ISO-TAC': 'CISO' };

const day = (ms, add) => new Date(Math.floor(ms / DAY) * DAY + add * DAY).toISOString().slice(0, 10).replace(/-/g, '');
/** `2026-10-12T01:00:00-00:00` → `2026-10-12T01:00:00Z`. */
const utc = t => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]00:00$/.test(t) ? `${t.slice(0, 19)}Z` : null);

/**
 * CAISO OASIS system load (docs/sources.md § caiso-oasis), keyless: `SLD_FCST` for one TAC area, the metered hourly
 * load (`ACTUAL`) of the day before `since`'s day to two days after it, and the day-ahead forecast (`DAM`) of `since`'s
 * day and the next. An answer is a zip of one CSV; each request says `unzip: true` and `parse` gets the text. The
 * window reads again what it read: `since` is the newest `at`, which a forecast puts a day ahead, so the actuals start a
 * day before it. Key `<area>:<run>:<interval start>:<MW>`: a corrected value is a new record. `start: 1d`: a first read
 * is yesterday and today (UTC days; an adapter reads no clock). The `start` param (a day) stands in for `since` when
 * there is none (a test, a source whose `since` the runtime does not give).
 */
export default {
    id: 'caiso-oasis',
    describe: "CAISO OASIS hourly system load of a TAC area: the metered actual and the day-ahead forecast (keyless; a zip of a CSV)",
    classes: ['flows.power'],
    terms: 'caiso',
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '1d',
    params: { area: 'string', start: 'string?' },
    requests({ area, start }, { since } = {}) {
        if (!Object.hasOwn(AREA_GRID, area)) throw new Error(`caiso-oasis: area is one of ${Object.keys(AREA_GRID).join(', ')}`);
        if (!since && !/^\d{4}-\d{2}-\d{2}$/.test(start ?? '')) throw new Error('caiso-oasis: start is a day (YYYY-MM-DD) when there is no since');
        const t = Date.parse(since ?? `${start}T00:00:00Z`);
        if (!Number.isFinite(t)) throw new Error(`caiso-oasis: since is not an ISO time: ${since}`);
        return RUNS.map(({ run, from, to }) => {
            const query = new URLSearchParams({ resultformat: '6', queryname: 'SLD_FCST', version: '1', market_run_id: run, startdatetime: `${day(t, from)}T00:00-0000`, enddatetime: `${day(t, to)}T00:00-0000` });
            return { url: `${BASE}?${query}`, headers: { accept: 'application/zip' }, unzip: true };
        });
    },
    parse({ area }, responses) {
        const grid = AREA_GRID[area] ?? area;
        const records = [];
        for (const response of responses) {
            const text = bodyOf(response);
            if (text.startsWith('PK')) throw new Error('caiso-oasis: the answer is a zip archive; the runtime unzips a request marked unzip');
            // OASIS answers a refused query with a zip of an XML error file, not a CSV.
            if (!text.startsWith(HEADER)) throw new Error(`caiso-oasis: not an SLD_FCST CSV (${text.slice(0, 80).replace(/\s+/g, ' ')})`);
            const [, ...rows] = csvRows(text);
            for (const r of rows) {
                const [startText, endText, , , , , run, tac, , item, , mwText] = r;
                const spec = RUNS.find(s => s.run === run && s.item === item);
                const start = utc(startText ?? ''), end = utc(endText ?? ''), mw = num(mwText);
                if (!spec || tac !== area || !start || !end || mw === null) continue;
                records.push({
                    key: `${area}:${run}:${start}:${mw}`, class: 'flows.power', at: start, about: `grid:${grid}`,
                    title: `${area} ${spec.kind} ${start.slice(0, 13).replace('T', ' ')}Z: ${mwText} MW`,
                    data: { grid, area, kind: spec.kind, run, start, end, mw },
                    ...withQuality({ u: printedU({ mw: mwText }), status: spec.kind === 'forecast' ? 'forecast' : null }),
                });
            }
        }
        return clocked(records);
    },
};

import { bodyOf, csvRows, daysBefore, num, pathOf, withQuality, DAY_CLOCK, ymd } from './text.js';
import { publishedHalf } from './sdmx.js';

const IADB = 'https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-09-01` as the database's `01/Sep/2026`. */
const iadbDay = day => `${day.slice(8, 10)}/${MON[Number(day.slice(5, 7)) - 1]}/${day.slice(0, 4)}`;

/** The CSV's `01 Sep 2026` as `2026-09-01`, or null. */
function isoDay(text) {
    const m = /^(\d{2}) ([A-Z][a-z]{2}) (\d{4})$/.exec(String(text ?? '').trim());
    const month = m ? MON.indexOf(m[2]) : -1;
    return month < 0 ? null : ymd(m[3], month + 1, Number(m[1]));
}

/**
 * The Bank of England's Interactive Database (IADB) as CSV (keyless): one or more series codes a source, read from 400
 * days before `since` to now (`IUDBEDR` Bank Rate, `IUDSOIA` SONIA, `IUDMNPY` the 10-year nominal par gilt yield).
 * The CSV says no unit, so the script names it (`unit`: `percent` for these): the series of one source share it. A
 * day a series has no value is no record; a changed value of a day is a new record (key `<code>:<day>:<value>`).
 */
export default {
    id: 'boe-iadb',
    describe: "Bank of England database (IADB) CSV, keyless: Bank Rate, SONIA, gilt yields, any series by code",
    terms: 'boe-iadb',
    classes: ['boe.observation'],
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '400d',
    params: { series: 'string[]', unit: 'string' },
    requests({ series }, { since } = {}) {
        if (!Array.isArray(series) || !series.length || series.length > 300 || !series.every(s => /^[A-Z0-9]+$/.test(s))) throw new Error('boe-iadb: series is 1 to 300 IADB codes (IUDBEDR)');
        const from = daysBefore(since, 400) ?? '2025-01-01';
        return [{ url: `${IADB}?csv.x=yes&Datefrom=${iadbDay(from)}&Dateto=now&SeriesCodes=${series.join(',')}&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N`, headers: { accept: 'text/csv' } }];
    },
    parse({ unit }, responses) {
        const records = [];
        for (const response of responses) {
            const text = bodyOf(response);
            const [head, ...rows] = csvRows(text);
            if (head?.[0] !== 'DATE') throw new Error(`boe-iadb: ${pathOf(response.url)} is not the database's CSV`);
            for (const row of rows) {
                const day = isoDay(row[0]);
                if (!day) continue;
                head.slice(1).forEach((code, i) => {
                    const printed = (row[i + 1] ?? '').trim(), value = num(printed);
                    if (value === null) return;
                    records.push({
                        key: `${code}:${day}:${printed}`,
                        class: 'boe.observation',
                        at: day,
                        title: `${code} ${day}: ${printed}`,
                        about: `boe:${code}`,
                        data: { series: code, name: null, area: 'GB', frequency: null, period: day, date: day, value, unit, unitMult: null, decimals: null, obsStatus: null },
                        ...withQuality({ u: { value: publishedHalf(printed, null) }, clock: DAY_CLOCK }),
                    });
                });
            }
        }
        return records;
    },
};

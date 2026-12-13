import { bodyOf, daysBefore, DAY_CLOCK, withQuality, ymd } from './text.js';
import { freqOf, publishedHalf } from './sdmx.js';

const API = 'https://www.stat-search.boj.or.jp/api/v1/getDataCode';

/** A start date in the form the API takes for a frequency: a year, a year and its quarter (`202602`), else a month. */
function startOf(day, frequency) {
    const y = day.slice(0, 4), m = Number(day.slice(5, 7));
    if (frequency === 'A') return y;
    if (frequency === 'Q') return `${y}0${Math.ceil(m / 3)}`;
    if (frequency === 'S') return `${y}0${m <= 6 ? 1 : 2}`;
    return `${y}${day.slice(5, 7)}`;
}

/** A survey date of the answer (`20261008`, `202609`, `202602` for Q2, `2026`) as its period and the day it starts. */
function periodOf(n, frequency) {
    const s = String(n);
    if (/^\d{8}$/.test(s)) { const day = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`; return { period: day, date: day }; }
    if (/^\d{4}$/.test(s)) return { period: s, date: ymd(s, 1, 1) };
    const m = /^(\d{4})(\d{2})$/.exec(s);
    if (!m) return null;
    const k = Number(m[2]);
    if (frequency === 'Q' && k >= 1 && k <= 4) return { period: `${m[1]}-Q${k}`, date: ymd(m[1], 3 * k - 2, 1) };
    if (frequency === 'S' && k >= 1 && k <= 2) return { period: `${m[1]}-S${k}`, date: ymd(m[1], k === 1 ? 1 : 7, 1) };
    if (k >= 1 && k <= 12) return { period: `${m[1]}-${m[2]}`, date: ymd(m[1], k, 1) };
    return null;
}

/**
 * The Bank of Japan's Time-Series Data Search API (keyless, JSON; launched 2026): `getDataCode` for up to 250 series
 * codes of one database and one frequency (`db: "FM01", codes: ["STRDCLUCON"]`: the uncollateralized overnight call
 * rate; `MD01` the monetary base). The months from 400 days before `since`. The API answers at most 60 000 points a
 * request; past that it names a `NEXTPOSITION`, and the read says what it did not see (`gap: not_observed`). A null
 * (a holiday) is no record. The Bank asks a service that uses the API to credit it and to tell it of the release
 * (docs/providers/central-banks.md).
 */
export default {
    id: 'boj',
    describe: 'Bank of Japan Time-Series Data Search API (keyless JSON): the call rate, the monetary base, any series by database and code',
    terms: 'boj',
    classes: ['boj.observation'],
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '400d',
    params: { db: 'string', codes: 'string[]', frequency: ['D', 'W', 'M', 'Q', 'S', 'A'] },
    requests({ db, codes, frequency }, { since } = {}) {
        if (!/^[A-Z0-9]+$/.test(db ?? '')) throw new Error(`boj: db is a database name (FM01), not ${JSON.stringify(db)}`);
        if (!Array.isArray(codes) || !codes.length || codes.length > 250 || !codes.every(c => /^[A-Za-z0-9@._-]+$/.test(c))) throw new Error('boj: codes is 1 to 250 series codes of one frequency');
        const start = since ? `&startDate=${startOf(daysBefore(since, 400), frequency)}` : '';
        return [{ url: `${API}?format=json&lang=en&db=${db}&code=${codes.map(encodeURIComponent).join(',')}${start}`, headers: { accept: 'application/json' } }];
    },
    parse({ db, frequency }, responses) {
        const records = [];
        let gap = null;
        for (const response of responses) {
            const body = JSON.parse(bodyOf(response));
            if (body.STATUS !== 200) throw new Error(`boj: ${body.MESSAGEID ?? 'error'} ${body.MESSAGE ?? ''}`.trim());
            if (body.NEXTPOSITION) gap = { state: 'not_observed', reason: `the answer stopped at the API's limit; the rest starts at position ${body.NEXTPOSITION}` };
            for (const s of body.RESULTSET ?? []) {
                const code = s.SERIES_CODE, dates = s.VALUES?.SURVEY_DATES ?? [], values = s.VALUES?.VALUES ?? [];
                const freq = freqOf(s.FREQUENCY) ?? frequency;
                dates.forEach((d, i) => {
                    const v = values[i];
                    const p = periodOf(d, freq);
                    if (typeof v !== 'number' || !Number.isFinite(v) || !p) return;
                    const printed = String(v);
                    records.push({
                        key: `${db}'${code}:${p.period}:${printed}`,
                        class: 'boj.observation',
                        at: p.date,
                        title: `${s.NAME_OF_TIME_SERIES ?? code} ${p.period}: ${printed}`,
                        about: `boj:${db}'${code}`,
                        data: { series: `${db}'${code}`, name: s.NAME_OF_TIME_SERIES ?? null, area: 'JP', frequency: freq, period: p.period, date: p.date, value: v, unit: s.UNIT || 'not stated', unitMult: null, decimals: null, obsStatus: null },
                        ...withQuality({ u: { value: publishedHalf(printed, null) }, clock: freq === 'D' ? DAY_CLOCK : null }),
                    });
                });
            }
        }
        return gap ? { records, gap } : records;
    },
};

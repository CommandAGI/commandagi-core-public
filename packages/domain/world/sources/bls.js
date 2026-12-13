import { json, keyedRequest, num, printedU, secret, withQuality, ymd } from './text.js';

/** A BLS period code to the date its period starts: M01–M12 months, Q01–Q04 quarters, S01–S02 halves; annual codes the year. */
function periodStart(year, period) {
    const n = Number(period.slice(1));
    if (period[0] === 'M' && n >= 1 && n <= 12) return ymd(year, n, 1);
    if (period[0] === 'Q' && n >= 1 && n <= 4) return ymd(year, 3 * n - 2, 1);
    if (period[0] === 'S' && n >= 1 && n <= 2) return ymd(year, 6 * n - 5, 1);
    if (period === 'M13' || period === 'Q05' || period === 'S03' || period[0] === 'A') return ymd(year, 1, 1);
    return null;
}

/** BLS writes a refused key back into its message ("The key:… provided by the User is invalid"); a thrown message never holds it. */
const unkeyed = text => String(text).replace(/key\s*:\s*\S+/gi, 'key:…');

/**
 * BLS public API v2 with a registration key: one series, the years around `since` (the last three without it), with
 * its catalog (title, survey). The key holds the value, as fred's does: payrolls and JOLTS revise their preliminary
 * ("P") values, and each revision is its own record.
 */
export default {
    id: 'bls',
    describe: 'BLS series observations (CPI, unemployment, payrolls, JOLTS …), public API v2; needs a BLS key',
    classes: ['bls.observation'],
    terms: 'bls',
    needs: ['bls.API_KEY'],
    optional: ['bls.USER_AGENT'],
    minEvery: '6h',
    rate: { by: 'bls', limits: [{ per: '1d', max: 500 }] },
    params: { series: 'string' },
    requests({ series }, { secrets, since } = {}) {
        const key = secret(secrets, 'bls.API_KEY', 'bls');
        const year = since ? Number(since.slice(0, 4)) : null;
        const query = [['registrationkey', key], ['catalog', 'true']];
        if (year) query.push(['startyear', year - 2], ['endyear', year + 1]);
        const headers = { accept: 'application/json', ...(secrets['bls.USER_AGENT'] ? { 'user-agent': secrets['bls.USER_AGENT'] } : {}) };
        return [keyedRequest(`https://api.bls.gov/publicAPI/v2/timeseries/data/${encodeURIComponent(series)}`, query, ['registrationkey'], headers)];
    },
    parse({ series }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.status !== 'REQUEST_SUCCEEDED') throw new Error(unkeyed(`bls: ${body.status}: ${(body.message ?? []).join('; ')}`));
            const found = (body.Results?.series ?? []).find(s => s.seriesID === series);
            if (!found) throw new Error(`bls: no series ${series} in the answer`);
            if (!found.data.length && body.message?.length) throw new Error(unkeyed(`bls: ${body.message.join('; ')}`));
            const title = found.catalog?.series_title ?? null;
            for (const row of found.data) {
                const value = num(row.value), at = periodStart(row.year, row.period);
                if (value === null || !at) continue;
                const notes = (row.footnotes ?? []).filter(f => f.code || f.text);
                const preliminary = notes.some(f => f.code === 'P');
                records.push({
                    key: `${series}:${row.year}-${row.period}:${row.value}`,
                    class: 'bls.observation',
                    at,
                    title: `${series} ${row.periodName} ${row.year}: ${row.value}${preliminary ? ' (preliminary)' : ''}`,
                    about: `bls:${series}`,
                    data: { series, title, year: Number(row.year), period: row.period, periodName: row.periodName, value, preliminary, footnotes: notes.map(f => f.text ?? f.code) },
                    ...withQuality({ u: printedU({ value: row.value }), status: preliminary ? 'preliminary' : null }),
                });
            }
        }
        return records;
    },
};

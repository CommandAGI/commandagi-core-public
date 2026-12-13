import { daysBefore, json, keyedRequest, num, pathOf, printedU, secret, withQuality } from './text.js';

/** How far before `since` the observations are read again, so a revised value of the last three years arrives. */
const OBSERVATION_LOOKBACK_DAYS = 1100;
/** How far before `since` the real-time window opens: a value first published in it carries its publication date. */
const REALTIME_LOOKBACK_DAYS = 30;

/**
 * Series that FRED republishes from an owner who holds their copyright (the series' notes on fred.stlouisfed.org name
 * the owner: ICE Data Indices for the BofA indexes, Cboe for VIX, the University of Michigan for sentiment, Freddie Mac
 * for the mortgage survey, S&P Dow Jones Indices and Nasdaq for their indexes). Their owners' terms apply, so until those
 * terms are recorded the series takes the term `fred-third-party`, which forbids passing it on (docs/records.md § 5).
 * Written from the series' notes as the author knew them; not read again on 2026-10-12.
 */
const THIRD_PARTY = /^(BAML[A-Z0-9]+|VIXCLS|VXVCLS|VXNCLS|RVXCLS|OVXCLS|GVZCLS|UMCSENT|MORTGAGE(15|30)US|SP500|DJIA|DJCA|DJTA|DJUA|NASDAQ[A-Z0-9]*)$/;

/** The owner FRED's series notes name for a third-party series (docs/providers/fred.md § the third-party series we follow); null for a FRED series. */
export function thirdPartyOwnerOf(series) {
    const id = String(series ?? '');
    if (!THIRD_PARTY.test(id)) return null;
    if (/^BAML/.test(id)) return 'ICE Data Indices, LLC';
    if (/^MORTGAGE/.test(id)) return 'Freddie Mac';
    if (id === 'UMCSENT') return 'University of Michigan, Surveys of Consumers';
    if (/^(VIX|VXV|VXN|RVX|OVX|GVZ)/.test(id)) return 'Chicago Board Options Exchange, Inc.';
    if (/^NASDAQ/.test(id)) return 'Nasdaq, Inc.';
    return 'S&P Dow Jones Indices LLC';
}

/**
 * FRED series observations through the FRED API with ALFRED's real-time periods (docs/sources.md § fred). The key holds
 * the value: a revision is a new key, so a new record, and the record it revises stays in the log. A row whose real
 * time starts after the request's window opened was published on that day (`data.published`); a row whose real time
 * FRED clipped to the window has no known publication date.
 */
export default {
    id: 'fred',
    describe: 'FRED series observations (St. Louis Fed API) with ALFRED publication dates; needs a FRED API key',
    classes: ['fred.observation'],
    needs: ['fred.API_KEY'],
    optional: [],
    // FRED's own series may be passed on with its attribution; a third party's series may not (THIRD_PARTY).
    terms: ({ series } = {}) => [THIRD_PARTY.test(String(series ?? '')) ? 'fred-third-party' : 'fred'],
    minEvery: '1h',
    // A first read is a later read's window (1 100 days), not the whole series (DGS10: 16 000 days held a thread ~3 min).
    start: '1d',
    params: { series: 'string' },
    requests({ series }, { secrets, since } = {}) {
        const key = secret(secrets, 'fred.API_KEY', 'fred');
        const query = [['series_id', series], ['api_key', key], ['file_type', 'json']];
        if (since) query.push(['observation_start', daysBefore(since, OBSERVATION_LOOKBACK_DAYS)], ['realtime_start', daysBefore(since, REALTIME_LOOKBACK_DAYS)], ['realtime_end', '9999-12-31']);
        return [keyedRequest('https://api.stlouisfed.org/fred/series/observations', query, ['api_key'], { accept: 'application/json' })];
    },
    parse({ series }, responses) {
        const records = [], seen = new Set();
        for (const response of responses) {
            if (response.status === 400) {
                let message = null;
                try { message = JSON.parse(response.text).error_message; } catch { /* not FRED's JSON error */ }
                throw new Error(`fred: ${message ?? `${pathOf(response.url)} answered HTTP 400`}`);
            }
            const body = json(response);
            if (!Array.isArray(body.observations)) throw new Error('fred: no observations in the answer');
            if (body.count > body.offset + body.observations.length) throw new Error(`fred: ${body.count} rows, more than one answer holds`);
            // ALFRED lists each vintage of a date: one that starts after another of the same date in the answer revises it.
            const firstVintage = new Map();
            for (const row of body.observations) if (!firstVintage.has(row.date) || row.realtime_start < firstVintage.get(row.date)) firstVintage.set(row.date, row.realtime_start);
            for (const row of body.observations) {
                const value = num(row.value), key = `${series}:${row.date}:${row.value}`;
                if (value === null || seen.has(key)) continue;
                seen.add(key);
                const published = row.realtime_start > body.realtime_start ? row.realtime_start : null;
                records.push({
                    key,
                    class: 'fred.observation',
                    at: row.date,
                    title: `${series} ${row.date}: ${row.value}${published ? ` (published ${published})` : ''}`,
                    about: `fred:${series}`,
                    data: { series, date: row.date, value, published },
                    ...withQuality({ u: printedU({ value: row.value }), status: row.realtime_start > firstVintage.get(row.date) ? 'revised' : null }),
                });
            }
        }
        return records;
    },
};

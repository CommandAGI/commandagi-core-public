import { json, keyedRequest, num, pathOf, printedU, secret, withQuality, ymd } from './text.js';

const MONTH = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

/** The day a Quick Stats row is about: its week's end, else its month, else its year. */
function rowDate(row) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(row.week_ending ?? '')) return row.week_ending;
    const month = MONTH[String(row.reference_period_desc ?? '').slice(0, 3)];
    if (month && row.freq_desc === 'MONTHLY') return ymd(row.year, month, 1);
    return Number.isInteger(Number(row.year)) ? ymd(row.year, 1, 1) : null;
}

/** "2026-10-09 12:00:00.000" (Quick Stats' load time, Eastern) as written; it is metadata, not the record's `at`. */
const loaded = text => (text ? String(text).slice(0, 19) : null);

/**
 * USDA NASS Quick Stats (docs/sources.md § usda-nass): crop progress and condition (weekly), production forecasts and
 * estimates, by commodity and statistic, national unless `state` names one. A row is what its `short_desc`, domain,
 * place and reference period say; the key holds the value, so the August, September and October forecasts of a year and
 * each revision are their own records. Withheld values ("(D)", "(Z)", "(NA)") are no record.
 */
export default {
    id: 'usda-nass',
    describe: 'USDA NASS Quick Stats: crop progress, condition and production by commodity; needs a NASS key',
    classes: ['usda.nass.*'],
    terms: 'usda-nass',
    needs: ['usda-nass.API_KEY'],
    optional: [],
    minEvery: '6h',
    params: { commodity: 'string', statistic: 'string', state: 'string?', source: 'string?' },
    requests({ commodity, statistic, state, source = 'SURVEY' }, { secrets, since } = {}) {
        const key = secret(secrets, 'usda-nass.API_KEY', 'usda-nass');
        const year = since ? Number(since.slice(0, 4)) - 1 : 2000;
        const query = [['key', key], ['source_desc', source], ['commodity_desc', commodity.toUpperCase()], ['statisticcat_desc', statistic.toUpperCase()]];
        query.push(state ? ['state_alpha', state.toUpperCase()] : ['agg_level_desc', 'NATIONAL'], ['year__GE', year], ['format', 'JSON']);
        return [keyedRequest('https://quickstats.nass.usda.gov/api/api_GET/', query, ['key'], { accept: 'application/json' })];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            if (response.status === 400 || response.status === 413) {
                let message = null;
                try { message = JSON.parse(response.text).error?.join('; '); } catch { /* not Quick Stats' JSON error */ }
                throw new Error(`usda-nass: ${message ?? `${pathOf(response.url)} answered HTTP ${response.status}`}`);
            }
            const body = json(response);
            if (!Array.isArray(body.data)) throw new Error(`usda-nass: ${body.error?.join('; ') ?? 'no data in the answer'}`);
            for (const row of body.data) {
                const value = num(row.Value), at = rowDate(row), cv = num(row['CV (%)']);
                if (value === null || !at) continue;
                const statistic = String(row.statisticcat_desc).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
                const place = row.location_desc;
                const domain = row.domaincat_desc && row.domaincat_desc !== 'NOT SPECIFIED' ? ` [${row.domaincat_desc}]` : '';
                records.push({
                    key: `${row.short_desc}|${row.domaincat_desc}|${place}|${row.year}|${row.reference_period_desc}|${row.Value}`,
                    class: `usda.nass.${statistic}`,
                    at,
                    title: `${row.short_desc}${domain}, ${place}, ${row.year} ${row.reference_period_desc}: ${row.Value}`,
                    about: `usda-nass:${row.commodity_desc}`,
                    data: { commodity: row.commodity_desc, statistic: row.statisticcat_desc, description: row.short_desc, unit: row.unit_desc, domain: row.domaincat_desc, place, state: row.state_alpha, year: Number(row.year), period: row.reference_period_desc, weekEnding: row.week_ending || null, value, cv, loaded: loaded(row.load_time) },
                    // NASS's CV is the value's relative standard error: it says more than the printed digits do.
                    ...withQuality({ u: cv !== null ? { value: { rel: Number((cv / 100).toPrecision(12)) } } : printedU({ value: row.Value }), status: /FORECAST/.test(row.reference_period_desc ?? '') ? 'forecast' : null }),
                });
            }
        }
        return records;
    },
};

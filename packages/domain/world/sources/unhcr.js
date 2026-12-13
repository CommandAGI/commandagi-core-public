import { json, num, pathOf, ymd } from './text.js';

/** UNHCR's population fields (the Refugee Data Finder API) by the measure a series names. */
const MEASURES = Object.freeze({
    refugees: 'refugees',
    'asylum-seekers': 'asylum_seekers',
    'internally-displaced': 'idps',
    stateless: 'stateless',
    'returned-refugees': 'returned_refugees',
    'returned-idps': 'returned_idps',
});
/** `origin` totals by country of origin (`coo_all`), `asylum` by country of asylum (`coa_all`). */
const BY = Object.freeze({ origin: { all: 'coo_all', code: 'coo_iso', name: 'coo_name' }, asylum: { all: 'coa_all', code: 'coa_iso', name: 'coa_name' } });
/** The three ISO-shaped codes UNHCR uses for what is no country: unknown origin, Tibetans, stateless persons. */
const NOT_COUNTRIES = Object.freeze({ UNK: 'unknown', TIB: 'tibetan', XXA: 'stateless' });
const FIRST_YEAR = 1951;
const PAGES = 10;

/** The subject a UNHCR ISO code names: `iso3:` for a country (the graph reads the same-as table), `unhcr-land:` for a code that is no country. */
export function subjectOfIso(code) {
    if (NOT_COUNTRIES[code]) return `unhcr-land:${NOT_COUNTRIES[code]}`;
    return /^[A-Z]{3}$/.test(code) ? `iso3:${code}` : null;
}

/**
 * UNHCR's Refugee Data Finder (api.unhcr.org/population/v1/population), keyless: the year-end stock of one measure of
 * forcibly displaced people, totalled by country of origin or by country of asylum, one record per country and year.
 * The API pages by 1 000 rows ordered by year, and ignores `yearFrom` without `yearTo`. A first read asks for 10 pages
 * of 1951 to this year (8 hold rows in 2026; an empty page costs one request); a read after a known time asks for the
 * newest three years, because UNHCR revises the last one. `cf_type=ISO` makes `coo_iso` and `coa_iso` the ISO 3166-1
 * codes (`coa` alone is UNHCR's own: Egypt is ARE). The API prints a zero as the string "0" and a missing figure as "-",
 * and does not tell a reported zero from a country with none, so a figure of 0 is no record.
 */
export default {
    id: 'unhcr',
    describe: 'UNHCR Refugee Data Finder: refugees, asylum-seekers, IDPs or stateless persons by country of origin or of asylum and year (api.unhcr.org/population/v1); keyless',
    classes: ['unhcr.population'],
    terms: 'unhcr',
    needs: [],
    optional: [],
    minEvery: '1d',
    // UNHCR states no limit; the keeper reads at most one request in 2 s.
    rate: { by: 'unhcr', limits: [{ per: '1m', max: 30 }], every: '2s' },
    params: { measure: 'string', by: 'string' },
    requests({ measure, by }, { since, now } = {}) {
        if (!MEASURES[measure]) throw new Error(`unhcr: measure is one of ${Object.keys(MEASURES).join(', ')}, not ${JSON.stringify(measure)}`);
        if (!BY[by]) throw new Error(`unhcr: by is origin or asylum, not ${JSON.stringify(by)}`);
        if (!now) throw new Error('unhcr: the read is given the time (now): the newest year is the clock\'s');
        const yearTo = now.getUTCFullYear();
        const base = `https://api.unhcr.org/population/v1/population/?limit=1000&yearFrom=${since ? yearTo - 2 : FIRST_YEAR}&yearTo=${yearTo}&${BY[by].all}=true&cf_type=ISO`;
        return Array.from({ length: since ? 1 : PAGES }, (_, i) => ({ url: `${base}&page=${i + 1}`, headers: { accept: 'application/json' } }));
    },
    parse({ measure, by }, responses) {
        const field = MEASURES[measure], { code, name } = BY[by] ?? {};
        if (!field || !code) throw new Error('unhcr: measure and by name what to read');
        const records = [];
        for (const response of responses) {
            if (response.status >= 400) throw new Error(`unhcr: HTTP ${response.status} from ${pathOf(response.url)}`);
            const body = json(response);
            if (!Array.isArray(body.items)) throw new Error(`unhcr: ${pathOf(response.url)} is not a page of the population API`);
            for (const row of body.items) {
                const subject = subjectOfIso(row[code] ?? '');
                const value = num(String(row[field] ?? ''));
                if (!subject || value === null || value <= 0 || !Number.isInteger(row.year)) continue;
                const date = ymd(String(row.year).padStart(4, '0'), 1, 1);
                const country = String(row[name]).trim();
                records.push({
                    key: `unhcr:${measure}:${by}:${row[code]}:${row.year}:${row[field]}`,
                    class: 'unhcr.population',
                    at: date,
                    title: `${measure} by country of ${by}, ${country} ${row.year}: ${value}`,
                    about: `unhcr:${by}/${row[code]}`,
                    data: { measure, by, subject, area: row[code], country, frequency: 'A', period: String(row.year), date, value, unit: 'people' },
                });
            }
        }
        return records;
    },
};

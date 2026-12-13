import { bodyOf, keyedRequest, num, pathOf, secret, ymd, withQuality } from './text.js';

/** The states' FIPS codes as their USPS codes (FIPS 5-2): a state is the subject `iso3166-2:US-<code>`. */
export const STATE_CODES = Object.freeze({
    '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC', '12': 'FL',
    '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA', '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME',
    '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN', '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH',
    '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI',
    '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA', '54': 'WV', '55': 'WI',
    '56': 'WY', '72': 'PR'
});

/** Census publishes every ACS margin of error at 90 % confidence: its standard error is the margin over 1.645. */
const Z90 = 1.645;

/**
 * The American Community Survey through the Census Data API (`<year>/acs/acs1` or `acs/acs5`): one estimate variable
 * (`B11001_001E`, households) for every state, one request a year. The variable's margin of error (`…M`) is read
 * beside it and is the value's `u` (its sd). A year the survey did not publish (the 2020 one-year release) answers 404:
 * the adapter throws, so a demand names only published years.
 */
export default {
    id: 'census-acs',
    describe: 'Census American Community Survey (Data API): one estimate variable for every state, a year a request; needs a Census key',
    classes: ['census.acs'],
    terms: 'census',
    needs: ['census.API_KEY'],
    optional: [],
    minEvery: '24h',
    params: { dataset: ['acs/acs1', 'acs/acs5'], variable: 'string', years: 'string[]' },
    requests({ dataset, variable, years }, { secrets } = {}) {
        const key = secret(secrets, 'census.API_KEY', 'census-acs');
        if (!/^[A-Z][A-Z0-9]*_\d{3}E$/.test(variable ?? '')) throw new Error(`census-acs: variable is an estimate like B11001_001E, not ${JSON.stringify(variable)}`);
        if (!Array.isArray(years) || !years.length || years.length > 30 || !years.every(y => /^\d{4}$/.test(y) && y >= '2005')) throw new Error('census-acs: years is 1 to 30 survey years from 2005');
        const moe = variable.replace(/E$/, 'M');
        return years.map(y => keyedRequest(`https://api.census.gov/data/${y}/${dataset}`, [['get', `NAME,${variable},${moe}`], ['for', 'state:*'], ['key', key]], ['key'], { accept: 'application/json' }));
    },
    parse({ dataset, variable, years }, responses) {
        const records = [];
        const moe = variable.replace(/E$/, 'M');
        for (const [i, response] of responses.entries()) {
            const text = bodyOf(response);
            if (!text.trim().startsWith('[')) throw new Error(`census-acs: ${pathOf(response.url)} answered no table (an invalid key answers an HTML page)`);
            // The answers come in the order of the requests, one a year of `years`.
            const year = years?.[i] ?? '';
            if (!/^\d{4}$/.test(year)) throw new Error(`census-acs: answer ${i + 1} has no year in years`);
            const [head, ...rows] = JSON.parse(text);
            const col = { name: head.indexOf('NAME'), value: head.indexOf(variable), moe: head.indexOf(moe), state: head.indexOf('state') };
            if (col.value < 0 || col.state < 0) throw new Error(`census-acs: no ${variable} or state column`);
            for (const row of rows) {
                const value = num(row[col.value]), code = STATE_CODES[row[col.state]];
                // Census writes a negative "annotation" (-666666666 …) where an estimate cannot be given.
                if (value === null || value < 0 || !code) continue;
                const margin = col.moe >= 0 ? num(row[col.moe]) : null;
                records.push({
                    key: `${dataset}:${variable}:${row[col.state]}:${year}:${row[col.value]}`,
                    class: 'census.acs',
                    at: ymd(year, 1, 1),
                    title: `${variable}, ${row[col.name] ?? code} ${year}: ${row[col.value]}`,
                    about: `census:${dataset}/${variable}/US-${code}`,
                    data: { series: variable, dataset, area: `US-${code}`, name: row[col.name] ?? null, frequency: 'A', period: year, date: ymd(year, 1, 1), value, margin: margin !== null && margin >= 0 ? margin : null },
                    ...withQuality({ u: margin !== null && margin >= 0 ? { value: { sd: Number((margin / Z90).toPrecision(12)) } } : null }),
                });
            }
        }
        return records;
    },
};

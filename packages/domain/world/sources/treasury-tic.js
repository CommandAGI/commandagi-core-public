import { bodyOf, num, printedU, withQuality } from './text.js';

const URL = 'https://ticdata.treasury.gov/resource-center/data-chart-center/tic/Documents/slt_table5.txt';

/** The table's country names (as Treasury writes them, 2026-10-12) to ISO 3166-1 alpha-2. */
const ISO = {
    Japan: 'JP', 'United Kingdom': 'GB', 'China, Mainland': 'CN', Belgium: 'BE', 'Cayman Islands': 'KY', Luxembourg: 'LU',
    Canada: 'CA', Ireland: 'IE', France: 'FR', Taiwan: 'TW', Switzerland: 'CH', Singapore: 'SG', 'Hong Kong': 'HK',
    Norway: 'NO', India: 'IN', Brazil: 'BR', 'Saudi Arabia': 'SA', 'Korea, South': 'KR', 'United Arab Emirates': 'AE',
    Bermuda: 'BM', Germany: 'DE', Netherlands: 'NL', Australia: 'AU', Mexico: 'MX', Thailand: 'TH', Philippines: 'PH',
    Israel: 'IL', Kuwait: 'KW', Sweden: 'SE', Colombia: 'CO', Poland: 'PL', Spain: 'ES', Italy: 'IT', Bahamas: 'BS',
};
const slug = label => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Treasury International Capital, Table 5 of the SLT data: major foreign holders of Treasury securities (keyless; a
 * tab-separated text table). Holdings at the end of each of the last 13 months, in billions of dollars, by country,
 * with the rows "All Other", "Grand Total" and the "Of Which: Foreign Official" lines. Treasury publishes it monthly
 * (about the 18th, for the month two months before) and revises earlier months; a changed value is a new record (key
 * `<row>:<month>:<value>`). `countries` keeps only those rows (the table's own names, e.g. "China, Mainland").
 */
export default {
    id: 'treasury-tic',
    describe: 'Treasury TIC: major foreign holders of Treasury securities by country, monthly (SLT Table 5), keyless',
    terms: 'treasury-tic',
    classes: ['tic.holding'],
    needs: [],
    optional: [],
    minEvery: '1d',
    params: { countries: 'string[]?' },
    requests() {
        return [{ url: URL, headers: { accept: 'text/plain' } }];
    },
    parse({ countries } = {}, responses) {
        const keep = countries ? new Set(countries) : null;
        const records = [];
        for (const response of responses) {
            const lines = bodyOf(response).split(/\r?\n/).map(l => l.split('\t').map(c => c.trim()));
            const head = lines.findIndex(c => c[0] === 'Country');
            if (head < 0) throw new Error('treasury-tic: no Country header in the table');
            const months = lines[head].slice(1).filter(m => /^\d{4}-\d{2}$/.test(m));
            if (!months.length) throw new Error('treasury-tic: no months in the header');
            for (const cells of lines.slice(head + 1)) {
                const label = cells[0];
                if (!label) break;
                if (keep && !keep.has(label)) continue;
                const official = label.startsWith('Of Which:');
                const iso = ISO[label];
                months.forEach((month, i) => {
                    const value = num(cells[i + 1]);
                    if (value === null) return;
                    records.push({
                        key: `${label}:${month}:${cells[i + 1]}`,
                        class: 'tic.holding',
                        at: `${month}-01`,
                        title: `${label}: $${cells[i + 1]} billion of Treasury securities, end of ${month}`,
                        about: iso ? `country:${iso}` : `tic:${slug(label)}`,
                        data: { holder: label, country: iso ?? null, month, value, official },
                        ...withQuality({ u: printedU({ value: cells[i + 1] }) }),
                    });
                });
            }
        }
        return records;
    },
};

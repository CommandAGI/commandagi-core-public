import { bodyOf, pathOf, withQuality, ymd } from './text.js';

const API = 'https://api.worldbank.org/v2';

/**
 * The World Bank Indicators API v2 (keyless, JSON): one indicator for a list of countries (or `["all"]`) a source
 * (`indicator: "NY.GDP.MKTP.KD.ZG", countries: ["CN", "IN", "BR"]`: real GDP growth), the newest 8 values of each
 * (`mrv`). The values are annual (the WDI's) unless the indicator says another period (`2026M09`, `2026Q2`). The API
 * gives a value in full float digits and the decimals it shows (`decimal`): that is the rounding it publishes, and
 * `quality.u` takes it. A null (not yet published) is no record.
 */
export default {
    id: 'worldbank',
    describe: 'World Bank Indicators API v2 (keyless): any WDI indicator for a list of countries',
    terms: 'worldbank',
    classes: ['worldbank.observation'],
    needs: [],
    optional: [],
    minEvery: '6h',
    // `mrv`: how many of the newest values (8 when absent); a statistics series' first read asks for its whole history.
    params: { indicator: 'string', countries: 'string[]', mrv: 'number?' },
    requests({ indicator, countries, mrv }) {
        if (!/^[A-Za-z0-9._]+$/.test(indicator ?? '')) throw new Error(`worldbank: indicator is an indicator code (NY.GDP.MKTP.KD.ZG), not ${JSON.stringify(indicator)}`);
        // `["all"]`: every economy and aggregate the API knows (about 266), in one request: what a map of the world reads.
        const all = Array.isArray(countries) && countries.length === 1 && countries[0] === 'all';
        if (!all && (!Array.isArray(countries) || !countries.length || countries.length > 60 || !countries.every(c => /^[A-Z0-9]{2,3}$/.test(c)))) throw new Error('worldbank: countries is 1 to 60 ISO codes (CN, IND) or aggregates (EUU), or ["all"]');
        if (mrv !== undefined && !(Number.isInteger(mrv) && mrv >= 1 && mrv <= 80)) throw new Error('worldbank: mrv is a whole number from 1 to 80');
        return [{ url: `${API}/country/${countries.join(';')}/indicator/${indicator}?format=json&mrv=${mrv ?? 8}&per_page=${Math.max(1000, (all ? 300 : countries.length) * (mrv ?? 8))}`, headers: { accept: 'application/json' } }];
    },
    parse({ indicator }, responses) {
        const records = [];
        for (const response of responses) {
            const body = JSON.parse(bodyOf(response));
            if (!Array.isArray(body)) throw new Error(`worldbank: ${pathOf(response.url)} is not the indicators answer`);
            if (body[0]?.message) throw new Error(`worldbank: ${body[0].message.map(m => m.value).join('; ')}`);
            for (const row of body[1] ?? []) {
                if (typeof row.value !== 'number' || !Number.isFinite(row.value)) continue;
                const m = /^(\d{4})(?:([MQ])(\d{1,2}))?$/.exec(row.date ?? '');
                if (!m) continue;
                const date = !m[2] ? ymd(m[1], 1, 1) : m[2] === 'Q' ? ymd(m[1], 3 * Number(m[3]) - 2, 1) : ymd(m[1], Number(m[3]), 1);
                const period = !m[2] ? m[1] : m[2] === 'Q' ? `${m[1]}-Q${Number(m[3])}` : `${m[1]}-${m[3].padStart(2, '0')}`;
                const country = row.country?.id ?? row.countryiso3code;
                const name = row.indicator?.value ?? null;
                const decimals = Number.isInteger(row.decimal) ? row.decimal : null;
                const unit = row.unit || /\(([^)]+)\)\s*$/.exec(name ?? '')?.[1] || 'not stated';
                records.push({
                    key: `${indicator}:${country}:${period}:${row.value}`,
                    class: 'worldbank.observation',
                    at: date,
                    title: `${name ?? indicator}, ${row.country?.value ?? country} ${period}: ${decimals !== null ? row.value.toFixed(decimals) : row.value}`,
                    about: `worldbank:${indicator}/${country}`,
                    data: { series: indicator, name, area: country, iso3: /^[A-Z]{3}$/.test(row.countryiso3code ?? '') ? row.countryiso3code : null, frequency: !m[2] ? 'A' : m[2], period, date, value: row.value, unit, unitMult: null, decimals, obsStatus: row.obs_status || null },
                    ...withQuality({ u: decimals !== null ? { value: { half: Number((0.5 * 10 ** -decimals).toPrecision(12)) } } : null }),
                });
            }
        }
        return records;
    },
};

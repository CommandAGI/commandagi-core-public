import { json, keyedRequest, num, periodDate, printedU, secret, withQuality } from './text.js';

/** Columns that name or describe a facet, or give a unit: they are not part of what a row is. */
const LABEL = /(-name|-description|Description|Name|units)$/;

/** "series=WCESTUS1" → ["series", "WCESTUS1"]. */
function facet(text) {
    const i = text.indexOf('=');
    if (i < 1 || i === text.length - 1) throw new Error(`eia: a facet is "name=value", not ${JSON.stringify(text)}`);
    return [text.slice(0, i).trim(), text.slice(i + 1).trim()];
}

/**
 * EIA API v2 `data` of one route (docs/sources.md § eia): weekly petroleum stocks (`petroleum/stoc/wstk`), natural gas
 * storage (`natural-gas/stor/wkly`), electricity (`electricity/rto/daily-region-data`) … narrowed by facets. The newest
 * rows come first. A row is what its facet columns say (every column but the period, the value and the labels); the
 * key holds the value, so a revised week is a new record.
 */
export default {
    id: 'eia',
    describe: 'EIA API v2 data by route and facets (petroleum stocks, natural gas storage, electricity …); needs an EIA key',
    classes: ['eia.observation'],
    terms: 'eia',
    needs: ['eia.API_KEY'],
    optional: [],
    minEvery: '1h',
    params: { route: 'string', frequency: 'string', facets: 'string[]?', data: 'string?', start: 'string?' },
    requests({ route, frequency, facets = [], data = 'value', start = null }, { secrets, since } = {}) {
        const key = secret(secrets, 'eia.API_KEY', 'eia');
        const path = route.replace(/^\/+|\/+$/g, '').replace(/\/data$/, '');
        if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/i.test(path)) throw new Error(`eia: a route is a path like "petroleum/stoc/wstk", not ${JSON.stringify(route)}`);
        const query = [['api_key', key], ['frequency', frequency], ['data[0]', data]];
        for (const [name, value] of facets.map(facet)) query.push([`facets[${name}][]`, value]);
        // `start`: the first period asked (2024-01), so a read of many rows a period stays within one answer's 5 000.
        if (start !== null) {
            if (!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(start)) throw new Error(`eia: start is a period (2024-01), not ${JSON.stringify(start)}`);
            query.push(['start', start]);
        }
        query.push(['sort[0][column]', 'period'], ['sort[0][direction]', 'desc'], ['length', since ? 200 : 5000]);
        return [keyedRequest(`https://api.eia.gov/v2/${path}/data/`, query, ['api_key'], { accept: 'application/json' })];
    },
    parse({ route, data = 'value' }, responses) {
        const path = route.replace(/^\/+|\/+$/g, '').replace(/\/data$/, '');
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.error) throw new Error(`eia: ${body.error}`);
            const rows = body.response?.data;
            if (!Array.isArray(rows)) throw new Error('eia: no response.data in the answer');
            for (const row of rows) {
                const value = num(row[data]), at = periodDate(row.period);
                if (value === null || !at) continue;
                const facets = Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'period' && name !== data && !LABEL.test(name)));
                const id = facets.series ?? Object.values(facets).join(':');
                const label = row['series-description'] ?? Object.entries(row).filter(([name]) => /-name$/.test(name)).map(([, v]) => v).join(', ');
                const unit = row.units ?? row[`${data}-units`] ?? null;
                records.push({
                    key: `${path}:${Object.values(facets).join(':')}:${row.period}:${row[data]}`,
                    class: 'eia.observation',
                    at,
                    title: `${label || id} ${row.period}: ${row[data]}${unit ? ` ${unit}` : ''}`,
                    about: `eia:${path}:${id}`,
                    data: { route: path, ...facets, period: row.period, value, unit, description: label || null },
                    ...withQuality({ u: printedU({ value: row[data] }) }),
                });
            }
        }
        return records;
    },
};

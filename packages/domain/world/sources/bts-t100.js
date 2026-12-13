import { COLUMN, sodaUrl } from './socrata.js';
import { clocked, daysBefore, json, pathOf } from './text.js';

/** The columns of BTS's Monthly Transportation Statistics (data.bts.gov crem-w557) that count airline passengers, by the series' measure. */
const MEASURES = Object.freeze({
    domestic: 'u_s_airline_traffic_domestic_non_seasonally_adjusted',
    international: 'u_s_airline_traffic_international_non_seasonally_adjusted',
    total: 'u_s_airline_traffic_total_non_seasonally_adjusted',
});

/**
 * U.S. airline passengers by month, from the Bureau of Transportation Statistics' monthly air traffic release (the T-100
 * and Form 41 reports of the carriers), through its Socrata API (docs/sources.md § bts-t100), keyless. One request
 * answers every month since 2000-01 (320 rows); with `since`, the rows from 120 days before it, because BTS replaces
 * its preliminary estimate of the newest months with the carriers' reports. The value is passengers, not seasonally
 * adjusted.
 */
export default {
    id: 'bts-t100',
    describe: 'U.S. airline passengers by month, domestic, international or total (data.bts.gov Monthly Transportation Statistics); keyless',
    classes: ['bts.passengers.monthly'],
    terms: 'bts',
    needs: [],
    optional: [],
    minEvery: '1d',
    params: { measure: 'string' },
    requests({ measure }, { since } = {}) {
        const column = MEASURES[measure];
        if (!column || !COLUMN.test(column)) throw new Error(`bts-t100: measure is one of ${Object.keys(MEASURES).join(', ')}, not ${JSON.stringify(measure)}`);
        const where = [`${column} IS NOT NULL`];
        if (since) where.push(`date>='${daysBefore(since, 120)}T00:00:00'`);
        return [{ url: sodaUrl('data.bts.gov', 'crem-w557', { select: ['date', column], where, order: 'date DESC' }), headers: { accept: 'application/json' } }];
    },
    parse({ measure }, responses) {
        const column = MEASURES[measure];
        if (!column) throw new Error(`bts-t100: measure is one of ${Object.keys(MEASURES).join(', ')}, not ${JSON.stringify(measure)}`);
        const records = [], seen = new Set();
        for (const response of responses) {
            if (response.status >= 400) throw new Error(`bts-t100: HTTP ${response.status} from ${pathOf(response.url)}`);
            const rows = json(response);
            if (!Array.isArray(rows)) throw new Error(`bts-t100: ${rows?.message ?? 'not a list of rows'}`);
            for (const row of rows) {
                const day = String(row.date ?? '').slice(0, 10);
                const value = row[column] == null || row[column] === '' ? NaN : Number(row[column]);
                if (!/^\d{4}-\d{2}-01$/.test(day) || !Number.isFinite(value)) continue;
                const period = `${day.slice(0, 4)}-M${day.slice(5, 7)}`;
                // The dataset lists April 2023 twice, the same figure: one record.
                const key = `bts-t100:${measure}:${day}:${row[column]}`;
                if (seen.has(key)) continue;
                seen.add(key);
                records.push({
                    key,
                    class: 'bts.passengers.monthly',
                    at: day,
                    title: `U.S. airline passengers, ${measure}, ${period}: ${value}`,
                    about: `bts:t100/${measure}`,
                    data: { measure, subject: 'iso3:USA', frequency: 'M', period, date: day, value, unit: 'passengers' },
                });
            }
        }
        return clocked(records);
    },
};

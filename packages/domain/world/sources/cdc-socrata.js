import { COLUMN, DATASET, sodaUrl } from './socrata.js';
import { clocked, daysBefore, json, printedU } from './text.js';

/**
 * A data.cdc.gov dataset through Socrata's SODA API (docs/sources.md § cdc-socrata), keyless: the rows of one `dataset`,
 * newest `date` first, 1 000 a read, those where each `filters` column has its value; one record per row and per
 * `measures` column. `by` names the dimension columns a record keeps (a pathogen, a place). With `since`, the rows from
 * 21 days before it (CDC revises its recent weeks). With a Socrata app token the reads are not throttled per address.
 */
export default {
    id: 'cdc-socrata',
    describe: 'data.cdc.gov (Socrata SODA): one measure or more of a surveillance dataset by date and dimension; keyless, app token optional',
    classes: ['cdc.observation'],
    terms: 'cdc',
    needs: [],
    optional: ['socrata.APP_TOKEN'],
    minEvery: '6h',
    params: { dataset: 'string', date: 'string', measures: 'string[]', unit: 'string', by: 'string[]?', filters: 'string[]?' },
    requests({ dataset, date, measures, by = [], filters = [] }, { secrets, since } = {}) {
        if (!DATASET.test(dataset)) throw new Error(`cdc-socrata: a dataset id is like seuz-s2cv, not ${JSON.stringify(dataset)}`);
        for (const c of [date, ...measures, ...by]) if (!COLUMN.test(c)) throw new Error(`cdc-socrata: ${JSON.stringify(c)} is not a column name`);
        const where = [];
        for (const f of filters) {
            const cut = f.indexOf('=');
            const column = f.slice(0, cut), value = f.slice(cut + 1);
            if (cut < 1 || !COLUMN.test(column)) throw new Error(`cdc-socrata: a filter is column=value, not ${JSON.stringify(f)}`);
            where.push(`${column}='${value.replaceAll("'", "''")}'`);
        }
        if (since) where.push(`${date}>='${daysBefore(since, 21)}T00:00:00'`);
        const headers = { accept: 'application/json' };
        if (secrets?.['socrata.APP_TOKEN']) headers['x-app-token'] = secrets['socrata.APP_TOKEN'];
        return [{ url: sodaUrl('data.cdc.gov', dataset, { select: [date, ...by, ...measures], where, order: `${date} DESC` }), headers }];
    },
    parse({ dataset, date, measures, unit, by = [] }, responses) {
        const records = [];
        for (const response of responses) {
            const rows = json(response);
            if (!Array.isArray(rows)) throw new Error(`cdc-socrata: ${rows?.message ?? 'not a list of rows'}`);
            for (const row of rows) {
                const day = String(row[date] ?? '').slice(0, 10);
                if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
                const dims = Object.fromEntries(by.map(c => [c, row[c] ?? null]));
                const where = by.map(c => row[c] ?? '-').join(':');
                for (const measure of measures) {
                    const printed = row[measure];
                    const value = printed == null || printed === '' ? NaN : Number(printed);
                    if (!Number.isFinite(value)) continue;
                    const u = printedU({ value: printed });
                    records.push({
                        key: `${dataset}:${where}:${measure}:${day}:${printed}`,
                        class: 'cdc.observation',
                        at: day,
                        title: `CDC ${dataset} ${[...by.map(c => row[c]), measure].filter(Boolean).join(' ')} ${day}: ${printed}${unit === '%' ? '%' : ` ${unit}`}`,
                        about: `cdc:${dataset}`,
                        data: { dataset, date: day, dims, measure, value, unit },
                        ...(Object.keys(u).length ? { quality: { u } } : {}),
                    });
                }
            }
        }
        return clocked(records);
    },
};

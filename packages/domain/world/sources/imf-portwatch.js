import { clocked, daysBefore, json } from './text.js';
import { PORTWATCH_TYPES } from '../schemas/flows.js';

const SERVICE = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services';
const LAYER = { chokepoint: 'Daily_Chokepoints_Data', port: 'Daily_Ports_Data' };
const ID = { chokepoint: /^chokepoint\d{1,3}$/, port: /^port\d{1,5}$/ };
// PortWatch revises recent days as late AIS positions arrive: a read asks again for the week before `since`.
const LOOKBACK_DAYS = 7;
const FIRST_READ_DAYS = 30;
const cap = t => `${t[0].toUpperCase()}${t.slice(1)}`;
const typed = (row, prefix, from) => Object.fromEntries(Object.entries(PORTWATCH_TYPES).map(([t, s]) => [`${prefix}${cap(t)}`, row[`${from}_${s}`] ?? null]));

/**
 * IMF PortWatch daily data through its public ArcGIS query service (docs/sources.md § imf-portwatch), keyless: one
 * chokepoint's transits (`kind: "chokepoint"`, id `chokepoint1` … `chokepoint28`) or one port's calls and estimated
 * trade (`kind: "port"`, id `port1114` …), a row a day. With `since` the days from a week before it (PortWatch revises
 * recent days); without it the newest 30 days. A revised day is a new record (the totals are in the key). PortWatch
 * publishes once a week (on 2026-10-13 the newest day was 2026-10-04).
 */
export default {
    id: 'imf-portwatch',
    describe: 'IMF PortWatch daily vessel transits of a maritime chokepoint, or port calls and trade of a port (ArcGIS, keyless)',
    classes: ['flows.chokepoint-transits', 'flows.port-calls'],
    terms: 'imf-portwatch',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { kind: ['chokepoint', 'port'], id: 'string' },
    requests({ kind, id }, { since } = {}) {
        if (!ID[kind]?.test(id)) throw new Error(`imf-portwatch: a ${kind} id is like ${kind === 'port' ? 'port1114' : 'chokepoint6'}, not ${JSON.stringify(id)}`);
        const from = daysBefore(since, LOOKBACK_DAYS);
        const query = new URLSearchParams({
            where: from ? `portid='${id}' AND date >= DATE '${from}'` : `portid='${id}'`,
            outFields: '*', orderByFields: 'date DESC', resultRecordCount: String(from ? 1000 : FIRST_READ_DAYS), returnGeometry: 'false', f: 'json',
        });
        return [{ url: `${SERVICE}/${LAYER[kind]}/FeatureServer/0/query?${query}`, headers: { accept: 'application/json' } }];
    },
    parse({ kind, id }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            // ArcGIS answers a refused query with HTTP 200 and an `error` object.
            if (body.error) throw new Error(`imf-portwatch: ${body.error.message ?? 'error'} (${body.error.code ?? '?'})`);
            if (!Array.isArray(body.features)) throw new Error('imf-portwatch: an answer without features');
            for (const { attributes: r } of body.features) {
                if (r?.portid !== id || !/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '')) continue;
                if (kind === 'chokepoint') {
                    if (!Number.isInteger(r.n_total)) continue;
                    records.push({
                        key: `${id}:${r.date}:${r.n_total}`, class: 'flows.chokepoint-transits', at: r.date, about: `chokepoint:portwatch:${id}`,
                        title: `${r.portname} ${r.date}: ${r.n_total} transits (${r.n_tanker ?? 0} tankers)`,
                        data: { chokepoint: id, name: r.portname, date: r.date, transits: r.n_total, ...typed(r, 'transits', 'n'), capacity: r.capacity ?? null, ...typed(r, 'capacity', 'capacity') },
                    });
                }
                else {
                    if (!Number.isInteger(r.portcalls)) continue;
                    records.push({
                        key: `${id}:${r.date}:${r.portcalls}:${r.import ?? ''}:${r.export ?? ''}`, class: 'flows.port-calls', at: r.date, about: `port:portwatch:${id}`,
                        title: `${r.portname} ${r.date}: ${r.portcalls} port calls`,
                        data: {
                            port: id, name: r.portname, country: r.ISO3 ?? null, date: r.date,
                            portCalls: r.portcalls, ...typed(r, 'portCalls', 'portcalls'),
                            imports: r.import ?? null, ...typed(r, 'imports', 'import'),
                            exports: r.export ?? null, ...typed(r, 'exports', 'export'),
                        },
                    });
                }
            }
        }
        return clocked(records);
    },
};

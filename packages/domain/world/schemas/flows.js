/**
 * Classes of physical flows (docs/records.md § 2): aircraft over a bounding box (OpenSky), vessels through a maritime
 * chokepoint and calls at a port (IMF PortWatch), and a power grid's load (CAISO OASIS). Each is a measurement made
 * from receivers or meters, not a statement: no assertion.
 */
const count = (describe, u = 'exact') => ({ type: 'integer', semantic: 'count', u, describe });
const optCount = (describe, u = 'none-given') => ({ type: 'integer?', semantic: 'count', u, describe });
const tonnes = describe => ({ type: 'number?', unit: 't', semantic: 'quantity', u: 'none-given', describe });

/** PortWatch's six vessel types, its own field suffixes. */
export const PORTWATCH_TYPES = { container: 'container', dryBulk: 'dry_bulk', generalCargo: 'general_cargo', roro: 'roro', tanker: 'tanker', cargo: 'cargo' };
const byType = (prefix, make) => Object.fromEntries(Object.keys(PORTWATCH_TYPES).map(t => [`${prefix}${t[0].toUpperCase()}${t.slice(1)}`, make(t)]));

// PortWatch counts and tonnages are estimates from AIS positions (a vessel whose transponder is off is not seen; its
// tonnage is from a vessel register): no published uncertainty.
const ESTIMATE = 'an estimate from AIS positions; PortWatch publishes no uncertainty';

export default {
    'flows.air-states': {
        describe: 'A snapshot of the aircraft OpenSky Network receivers heard in one bounding box: counts, not tracks',
        subject: '`airspace:<region>`',
        at: "OpenSky's `time`: the snapshot's time (10 s resolution for an anonymous reader)",
        key: '<region>:<snapshot time as unix seconds>',
        fields: {
            region: { type: 'string', u: 'exact', semantic: 'id', describe: 'the airspace slug the monitor names' },
            box: { type: 'number[]', unit: 'deg', semantic: 'position', u: 'exact', describe: '[lamin, lomin, lamax, lomax]: the box asked for' },
            aircraft: count('state vectors in the box'),
            airborne: count('of them, not on the ground'),
            onGround: count('of them, on the ground'),
            meanAltitude: { type: 'number?', unit: 'm', semantic: 'position', u: 'none-given', describe: 'the mean barometric altitude of the airborne ones that report one' },
            countries: { type: 'object[]', u: 'exact', describe: '[{ country, count }]: the origin countries (by transponder address), most first, at most 10' },
            callsigns: { type: 'string[]', u: 'exact', semantic: 'id', describe: 'the callsigns heard, sorted, at most 60' },
        },
        quality: { clock: "OpenSky's time resolution", coverage: 'aircraft heard by OpenSky receivers only (ADS-B, Mode S, MLAT): an unknown share' },
    },
    'flows.chokepoint-transits': {
        describe: 'Daily transits of commercial vessels through a maritime chokepoint (IMF PortWatch, from AIS)',
        subject: '`chokepoint:portwatch:<id>`',
        at: 'the day (UTC)',
        key: '<chokepoint id>:<date>:<transits>',
        fields: {
            chokepoint: { type: 'string', u: 'exact', semantic: 'id', describe: "PortWatch's id (chokepoint6)" },
            name: { type: 'string', u: 'exact', semantic: 'text' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            transits: count(`all vessel types; ${ESTIMATE}`, 'none-given'),
            ...byType('transits', t => optCount(`${t} vessels`)),
            capacity: tonnes('deadweight tonnage of the vessels that transited, all types'),
            ...byType('capacity', t => tonnes(`deadweight tonnage of the ${t} vessels`)),
        },
    },
    'flows.port-calls': {
        describe: 'Daily port calls and estimated trade volume of one port (IMF PortWatch, from AIS)',
        subject: '`port:portwatch:<id>`',
        at: 'the day (UTC)',
        key: '<port id>:<date>:<port calls>:<imports>:<exports>',
        fields: {
            port: { type: 'string', u: 'exact', semantic: 'id', describe: "PortWatch's id (port1114)" },
            name: { type: 'string', u: 'exact', semantic: 'text' },
            country: { type: 'string?', u: 'exact', semantic: 'code', describe: 'ISO 3166-1 alpha-3, as PortWatch writes it' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            portCalls: count(`all vessel types; ${ESTIMATE}`, 'none-given'),
            ...byType('portCalls', t => optCount(`${t} vessels`)),
            imports: tonnes('estimated imports, all types'),
            ...byType('imports', t => tonnes(`estimated imports by ${t} vessels`)),
            exports: tonnes('estimated exports, all types'),
            ...byType('exports', t => tonnes(`estimated exports by ${t} vessels`)),
        },
    },
    'flows.power': {
        describe: "A grid area's load in one interval: the metered actual, or the operator's forecast",
        subject: '`grid:<EIA balancing authority code>`',
        at: 'the interval start (UTC)',
        key: '<area>:<run>:<interval start>:<MW>',
        fields: {
            grid: { type: 'string', u: 'exact', semantic: 'id', describe: 'the balancing authority (CISO)' },
            area: { type: 'string', u: 'exact', semantic: 'id', describe: "the operator's own area name (CAISO's TAC area: CA ISO-TAC)" },
            kind: { type: ['demand', 'forecast'], u: 'exact', describe: 'demand: the integrated actual load; forecast: the day-ahead forecast' },
            run: { type: 'string', u: 'exact', semantic: 'code', describe: "the operator's market run (ACTUAL, DAM)" },
            start: { type: 'time', u: 'exact', semantic: 'time' },
            end: { type: 'time', u: 'exact', semantic: 'time' },
            mw: { type: 'number', unit: 'MW', semantic: 'quantity', u: 'published', describe: 'the mean load over the interval' },
        },
        quality: { status: ['forecast'], statusRule: 'forecast when data.kind is forecast' },
    },
};

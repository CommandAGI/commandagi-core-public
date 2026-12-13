import { json } from './text.js';

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
// OpenSky charges 1 credit for a box of at most 25 square degrees; an anonymous address has 400 a day.
const MAX_AREA = 25;
// An anonymous reader gets the newest states at 10 s resolution: the snapshot's time is good to half of that.
const CLOCK = Object.freeze({ sd: 5000 });
const COVERAGE = Object.freeze({ share: null, of: 'aircraft in the box (those OpenSky receivers heard)' });

/** The box `[lamin, lomin, lamax, lomax]` (the params) in degrees, checked: ordered, on the globe, at most 25 square degrees. */
export function boxOf(box) {
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) throw new Error('opensky: lamin, lomin, lamax, lomax are degrees');
    const [lamin, lomin, lamax, lomax] = box;
    if (!(lamin >= -90 && lamax <= 90 && lamin < lamax && lomin >= -180 && lomax <= 180 && lomin < lomax)) throw new Error('opensky: box is [lamin, lomin, lamax, lomax], each min below its max');
    if ((lamax - lamin) * (lomax - lomin) > MAX_AREA) throw new Error(`opensky: a box of at most ${MAX_AREA} square degrees (1 credit)`);
    return box;
}

/**
 * OpenSky Network's state vectors in one bounding box (docs/sources.md § opensky), anonymous: one snapshot a read,
 * made into ONE record of counts (aircraft, airborne, on the ground, origin countries, mean altitude, callsigns), not a
 * record per aircraft. Key `<region>:<snapshot time>`. OpenSky's terms license non-profit research only and ask for
 * a written licence for any automated, operational use of the REST API: every script keeps it commented out.
 *
 * A state vector is an array (https://openskynetwork.github.io/opensky-api/rest.html): [0] icao24, [1] callsign,
 * [2] origin country, [3] time position, [4] last contact, [5] longitude, [6] latitude, [7] barometric altitude (m),
 * [8] on ground, … `states` is null when the box is empty.
 */
export default {
    id: 'opensky',
    describe: 'OpenSky Network state vectors in one bounding box, as a snapshot of counts; anonymous; its terms forbid automated use without a licence',
    classes: ['flows.air-states'],
    terms: 'opensky',
    needs: [],
    optional: [],
    minEvery: '15m',
    rate: { by: 'opensky-anonymous', limits: [{ per: '1d', max: 400 }] },
    params: { region: 'string', lamin: 'number', lomin: 'number', lamax: 'number', lomax: 'number' },
    requests({ region, lamin: a, lomin: b, lamax: c, lomax: d }) {
        if (!SLUG.test(region)) throw new Error('opensky: region is a slug (strait-of-hormuz)');
        const [lamin, lomin, lamax, lomax] = boxOf([a, b, c, d]);
        const query = new URLSearchParams({ lamin: String(lamin), lomin: String(lomin), lamax: String(lamax), lomax: String(lomax) });
        return [{ url: `https://opensky-network.org/api/states/all?${query}`, headers: { accept: 'application/json' } }];
    },
    parse({ region, lamin, lomin, lamax, lomax }, responses) {
        const box = [lamin, lomin, lamax, lomax];
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Number.isInteger(body?.time)) throw new Error('opensky: an answer without its time');
            const states = Array.isArray(body.states) ? body.states : [];
            const airborne = states.filter(s => s[8] === false), alts = airborne.map(s => s[7]).filter(Number.isFinite);
            const byCountry = new Map();
            for (const s of states) if (s[2]) byCountry.set(s[2], (byCountry.get(s[2]) ?? 0) + 1);
            const countries = [...byCountry].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10).map(([country, count]) => ({ country, count }));
            const callsigns = [...new Set(states.map(s => String(s[1] ?? '').trim()).filter(Boolean))].sort().slice(0, 60);
            const at = new Date(body.time * 1000).toISOString().replace('.000Z', 'Z');
            const meanAltitude = alts.length ? Math.round(alts.reduce((a, b) => a + b, 0) / alts.length) : null;
            records.push({
                key: `${region}:${body.time}`,
                class: 'flows.air-states',
                at,
                title: `${region} ${at.slice(0, 16).replace('T', ' ')}Z: ${states.length} aircraft (${airborne.length} airborne)`,
                about: `airspace:${region}`,
                data: { region, box, aircraft: states.length, airborne: airborne.length, onGround: states.length - airborne.length, meanAltitude, countries, callsigns },
                quality: { clock: CLOCK, coverage: COVERAGE },
            });
        }
        return records;
    },
};

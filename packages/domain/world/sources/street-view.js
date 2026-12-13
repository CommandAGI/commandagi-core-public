import { bodyOf, json, keyedRequest, secret, sha256Hex } from './text.js';
import { creativeIdOf, creativeOf, marketOf } from './attention.js';

/**
 * Billboards in Street View imagery (docs/sources.md § street-view): for each named place and heading, the Street View
 * Static API's metadata (the panorama and its capture month) and its image. Each panorama is an `attention.exposure`
 * (kind `billboard`, placement `street`) with the image's SHA-256 as its creative; the billboard's copy needs a vision
 * step that is not built (docs/next.md § mirrors). `at` is the capture month's first day: Street View dates a
 * panorama by its month only.
 *
 * **Forbidden by its terms:** the Google Maps Platform Terms § 3.2.3(a) ("No Scraping") forbid storing or bulk
 * downloading Street View images outside Google's services. The adapter is written and its monitors keep the source
 * commented out with that clause. It needs `google.MAPS_API_KEY` (in the query, so the request has a `shownUrl`).
 * Tested on Google's documented metadata answer and a synthetic image, not a live one.
 */
const PLACE = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)@(\d{1,3})$/;
const API = 'https://maps.googleapis.com/maps/api/streetview';
const MONTH_CLOCK = Object.freeze({ sd: 15 * 86400000 });

function placeOf(text) {
    const m = PLACE.exec(text ?? '');
    if (!m || Math.abs(Number(m[1])) > 90 || Math.abs(Number(m[2])) > 180 || Number(m[3]) > 359) throw new Error(`street-view: a place is "<lat>,<lng>@<heading>", not ${JSON.stringify(text)}`);
    return { location: `${m[1]},${m[2]}`, heading: Number(m[3]) };
}

export default {
    id: 'street-view',
    describe: 'Billboards in Street View panoramas at named places (Street View Static API; forbidden by its terms: written, not read)',
    terms: 'google-maps',
    classes: ['attention.exposure'],
    needs: ['google.MAPS_API_KEY'],
    optional: [],
    minEvery: '1d',
    params: { places: 'string[]', market: 'string?' },
    requests({ places }, { secrets } = {}) {
        if (!places?.length || places.length > 10) throw new Error('street-view: places is a list of 1 to 10 "<lat>,<lng>@<heading>"');
        const key = secret(secrets, 'google.MAPS_API_KEY', 'street-view');
        return places.flatMap(p => {
            const { location, heading } = placeOf(p);
            return [
                keyedRequest(`${API}/metadata`, [['location', location], ['key', key]], ['key']),
                { ...keyedRequest(API, [['size', '640x640'], ['location', location], ['heading', heading], ['fov', 90], ['key', key]], ['key']), as: 'bytes' },
            ];
        });
    },
    async parse(params, responses, ctx = {}) {
        const records = [];
        for (let i = 0; i < params.places.length; i++) {
            const meta = json(responses[2 * i]);
            const image = responses[2 * i + 1];
            if (meta?.status === 'ZERO_RESULTS' || meta?.status === 'NOT_FOUND') continue;
            if (meta?.status !== 'OK') throw new Error(`street-view: metadata status ${meta?.status ?? 'missing'}${meta?.error_message ? `: ${meta.error_message}` : ''}`);
            bodyOf(image);
            if (!image?.bytes?.length) throw new Error('street-view: the image was not read as bytes');
            const m = /^(\d{4})-(\d{2})$/.exec(meta.date ?? '');
            if (!m) throw new Error(`street-view: panorama ${meta.pano_id} has no capture month`);
            const { location, heading } = placeOf(params.places[i]);
            const creative = creativeOf({ imageHash: `sha-256:${await sha256Hex(image.bytes)}` });
            const surface = `street-view:${location}@${heading}`;
            records.push({
                key: `street-view:${meta.pano_id}:${heading}`,
                class: 'attention.exposure',
                at: `${m[1]}-${m[2]}-01`,
                title: `Street View ${location} heading ${heading}, captured ${meta.date}`,
                about: `surface:${surface}`,
                data: { surface, kind: 'billboard', placement: 'street', rank: null, query: null, creative, creativeId: creativeIdOf(location, creative), advertiser: null, publisher: 'google.com', market: marketOf(params, ctx), vantage: null },
                quality: { clock: MONTH_CLOCK },
            });
        }
        return records;
    },
};

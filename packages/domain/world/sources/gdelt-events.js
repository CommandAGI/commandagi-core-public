import { bodyOf, pathOf, withQuality } from './text.js';
import { GDELT_GEO_U } from '../schemas/news.js';
import { readZip } from '../zip.js';
import { fipsOf, isoOfFips } from './news-codes.js';

/**
 * The bucket's own address, not data.gdeltproject.org: that host's CDN keeps a 404 for an hour (public, max-age=3600,
 * its cache key without the query) when a file is asked before GDELT publishes it, and many clients ask for the next
 * file early. lastupdate.txt then names a file the CDN answers 404 for: from 2026-11-16 the countries' reads failed so.
 * The bucket answers a missing file `private, max-age=0`, so what lastupdate.txt names is there.
 */
const BASE = 'https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/';
/** At most this many records a read: the append limit of one call (docs/scripts.md § routes). */
export const MAX_EVENTS = 500;

/** The export file named in `lastupdate.txt` (`<size> <md5> <url>` lines), as `{ size, url }` at the bucket's address. */
export function exportFile(text) {
    for (const line of String(text).split('\n')) {
        const [size, , url] = line.trim().split(/\s+/);
        const name = /\/gdeltv2\/(\d{14}\.(translation\.)?export\.CSV\.zip)$/.exec(url ?? '')?.[1];
        if (name) return { size: Number(size), url: `${BASE}${name}` };
    }
    throw new Error('gdelt-events: lastupdate.txt names no export file');
}

const actor = (f, i) => {
    const parts = { code: f[i], name: f[i + 1], country: f[i + 2], knownGroup: f[i + 3], ethnic: f[i + 4], religion1: f[i + 5], religion2: f[i + 6], type1: f[i + 7], type2: f[i + 8], type3: f[i + 9] };
    const kept = Object.fromEntries(Object.entries(parts).filter(([, v]) => v));
    return Object.keys(kept).length ? kept : null;
};
const place = (f, i) => {
    const geoType = Number(f[i]);
    if (!geoType) return null;
    const lat = f[i + 5] === '' ? null : Number(f[i + 5]), lon = f[i + 6] === '' ? null : Number(f[i + 6]);
    return {
        geoType, name: f[i + 1] || null, fips: f[i + 2] || null, country: isoOfFips(f[i + 2]), adm1: f[i + 3] || null, adm2: f[i + 4] || null,
        lat: Number.isFinite(lat) ? lat : null, lon: Number.isFinite(lon) ? lon : null, featureId: f[i + 7] || null,
    };
};
const dateOf = sql => `${sql.slice(0, 4)}-${sql.slice(4, 6)}-${sql.slice(6, 8)}`;
const timeOf = s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`;
const QUAD = { 1: 'verbal cooperation', 2: 'material cooperation', 3: 'verbal conflict', 4: 'material conflict' };

/** One row of the 61 tab-separated columns of a GDELT 2.0 export, as a `news.event` record. */
export function eventRecord(f) {
    const location = place(f, 51), a1Location = place(f, 35), a2Location = place(f, 43);
    const a1 = actor(f, 5), a2 = actor(f, 15);
    const who = [a1?.name ?? a1?.code ?? '?', a2?.name ?? a2?.code].filter(Boolean).join(' → ');
    return {
        key: `gdelt:${f[0]}`,
        class: 'news.event',
        at: dateOf(f[1]),
        title: `${who}: CAMEO ${f[26]} (${QUAD[f[29]] ?? f[29]}), Goldstein ${f[30]}${location?.name ? `, ${location.name}` : ''}`,
        about: location?.country ? `country:${location.country}` : location?.fips ? `fips:${location.fips}` : 'gdelt:events',
        data: {
            eventId: f[0],
            date: dateOf(f[1]),
            added: timeOf(f[59]),
            actor1: a1,
            actor2: a2,
            rootEvent: f[25] === '1',
            cameo: f[26],
            cameoBase: f[27],
            cameoRoot: f[28],
            quadClass: Number(f[29]),
            goldstein: Number(f[30]),
            mentions: Number(f[31]),
            sources: Number(f[32]),
            articles: Number(f[33]),
            tone: Number(f[34]),
            location,
            actor1Location: a1Location,
            actor2Location: a2Location,
            sourceUrl: f[60],
        },
        // The geocoder's resolution says how far the event can be from its point (GDELT_GEO_U); SQLDATE is a day.
        ...withQuality({
            clock: { sd: 43200000 },
            u: Object.fromEntries([['location', location], ['actor1Location', a1Location], ['actor2Location', a2Location]].filter(([, p]) => GDELT_GEO_U[p?.geoType]).map(([name, p]) => [name, GDELT_GEO_U[p.geoType]])),
        }),
    };
}

const list = v => (v ?? []).map(s => String(s).toUpperCase());

/**
 * GDELT 2.0 events (keyless; docs/sources.md § gdelt-events): the newest 15-minute export file, filtered before any
 * record is made. A read is two requests: `lastupdate.txt`, then (`more`) the zip it names, as bytes. `parse` is async
 * because the zip is inflated by the platform's decompression stream.
 */
export default {
    id: 'gdelt-events',
    describe: 'GDELT 2.0 coded events from the newest 15-minute export, filtered by actor country, CAMEO root code and action country',
    classes: ['news.event'],
    needs: [],
    optional: [],
    minEvery: '15m',
    terms: 'gdelt',
    params: { actors: 'string[]?', between: 'boolean?', roots: 'string[]?', countries: 'string[]?', rootOnly: 'boolean?', minMentions: 'number?', translingual: 'boolean?' },
    requests(params) {
        const { actors, roots, countries } = params;
        if (params.between && !(actors?.length >= 2)) throw new Error('gdelt-events: between needs two actors or more');
        if (!actors?.length && !roots?.length && !countries?.length) throw new Error('gdelt-events: needs actors, roots or countries (a whole file is about 1 000 events every 15 minutes)');
        for (const a of actors ?? []) if (!/^[A-Z]{3}$/.test(a)) throw new Error(`gdelt-events: an actor is a CAMEO country code (CHN), not ${JSON.stringify(a)}`);
        for (const r of roots ?? []) if (!/^(0[1-9]|1\d|20)$/.test(r)) throw new Error(`gdelt-events: a root is a CAMEO root code 01–20, not ${JSON.stringify(r)}`);
        for (const c of countries ?? []) if (!/^[A-Z]{2}$/.test(c)) throw new Error(`gdelt-events: a country is ISO 3166-1 alpha-2, not ${JSON.stringify(c)}`);
        return [{ url: `${BASE}${params.translingual ? 'lastupdate-translation.txt' : 'lastupdate.txt'}`, headers: {} }];
    },
    more(_params, [last]) {
        return [{ url: exportFile(bodyOf(last)).url, as: 'bytes', headers: {} }];
    },
    async parse(params, responses) {
        const [last, file] = responses;
        const expected = exportFile(bodyOf(last));
        if (!file) throw new Error('gdelt-events: the export file was not fetched (the runtime runs `more`)');
        if (file.status != null && (file.status < 200 || file.status > 299)) throw new Error(`source: ${pathOf(file.url)} answered HTTP ${file.status}`);
        if (!(file.bytes instanceof Uint8Array)) throw new Error('gdelt-events: the export file needs its bytes (the request asks as: "bytes")');
        if (file.bytes.length !== expected.size) throw new Error(`gdelt-events: ${pathOf(file.url)} is ${file.bytes.length} bytes, lastupdate.txt says ${expected.size}`);
        const entries = readZip(file.bytes);
        const entry = [...entries.values()].find(e => /\.export\.CSV$/i.test(e.name));
        if (!entry) throw new Error(`gdelt-events: ${pathOf(file.url)} holds no export CSV`);
        const actors = new Set(list(params.actors)), roots = new Set(list(params.roots));
        const fips = new Set(list(params.countries).map(fipsOf));
        const kept = [];
        for (const line of (await entry.text()).split('\n')) {
            const f = line.replace(/\r$/, '').split('\t');
            if (f.length !== 61) continue;
            // `between`: both actors are named states, and they differ (China and Taiwan, not China and a Chinese company).
            if (actors.size && (params.between ? !(actors.has(f[7]) && actors.has(f[17]) && f[7] !== f[17]) : !actors.has(f[7]) && !actors.has(f[17]))) continue;
            if (roots.size && !roots.has(f[28])) continue;
            if (fips.size && !fips.has(f[53])) continue;
            if (params.rootOnly && f[25] !== '1') continue;
            if (params.minMentions != null && Number(f[31]) < params.minMentions) continue;
            kept.push(f);
        }
        // The most mentioned first, then the event id: the cap keeps what the news carried most, the same way each time.
        kept.sort((a, b) => Number(b[31]) - Number(a[31]) || a[0].localeCompare(b[0]));
        return kept.slice(0, MAX_EVENTS).map(eventRecord);
    },
};

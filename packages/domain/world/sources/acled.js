import { bodyOf, clip, daysBefore, MONTHS, num, secret, ymd } from './text.js';
import { isoOfCountryName } from './news-codes.js';
import { ACLED_CLOCK, ACLED_GEO_U } from '../schemas/conflict.js';

const TOKEN = 'https://acleddata.com/oauth/token';
const API = 'https://acleddata.com/api';
/** ACLED answers at most this many rows a call (its default page). */
const LIMIT = 5000;

const list = text => String(text ?? '').split(';').map(s => s.trim()).filter(Boolean);
const orNull = text => (text === undefined || text === null || String(text).trim() === '' ? null : String(text).trim());
const intOrNull = text => { const n = num(text); return n === null ? null : Math.trunc(n); };
const uploadedAt = ts => { const n = num(ts); return n === null ? null : new Date(n * 1000).toISOString(); };
/** ACLED's country names that the English region names do not hold. */
const ACLED_NAMES = { myanmar: 'MM', 'democratic republic of congo': 'CD', 'republic of congo': 'CG', palestine: 'PS', eswatini: 'SZ', 'bosnia and herzegovina': 'BA', 'north macedonia': 'MK' };
const isoOf = country => isoOfCountryName(country) ?? ACLED_NAMES[String(country).trim().toLowerCase()] ?? null;
const aboutOf = country => { const iso = isoOf(country); return iso ? `country:${iso}` : `acled:${country}`; };

/** The access token in ACLED's OAuth answer, or null for an answer that is not one. */
function tokenOf(response) {
    if (!response || response.status < 200 || response.status > 299) return null;
    try { return JSON.parse(response.text)?.access_token ?? null; } catch { return null; }
}

/** ACLED's JSON answer: `{ status, success, data, messages }`; a refusal throws ACLED's own words. */
function rowsOf(response) {
    const body = JSON.parse(bodyOf(response));
    if (body?.success === false || (body?.status !== undefined && Number(body.status) !== 200) || !Array.isArray(body?.data))
        throw new Error(`acled: ${[body?.error?.message ?? body?.message, ...(body?.messages ?? [])].filter(Boolean).join('; ') || 'not an ACLED answer'}`);
    return body.data;
}

function eventRecord(r) {
    const precision = intOrNull(r.geo_precision), time = intOrNull(r.time_precision);
    const fatalities = intOrNull(r.fatalities) ?? 0;
    const quality = {
        ...(ACLED_GEO_U[precision] ? { u: { location: ACLED_GEO_U[precision] } } : {}),
        ...(ACLED_CLOCK[time] ? { clock: ACLED_CLOCK[time] } : {}),
    };
    return {
        key: `acled:${r.event_id_cnty}:${r.timestamp ?? ''}`,
        class: 'acled.event',
        at: r.event_date,
        title: clip(`${r.country}: ${r.sub_event_type} — ${[r.actor1, r.actor2].filter(Boolean).join(' vs ')}${r.location ? `, ${r.location}` : ''}${fatalities ? `, ${fatalities} killed` : ''} (${r.event_date})`, 300),
        about: aboutOf(r.country),
        data: {
            eventId: String(r.event_id_cnty),
            date: r.event_date,
            timePrecision: time,
            disorderType: orNull(r.disorder_type),
            eventType: orNull(r.event_type),
            subEventType: orNull(r.sub_event_type),
            actor1: orNull(r.actor1),
            assocActor1: orNull(r.assoc_actor_1),
            inter1: orNull(r.inter1),
            actor2: orNull(r.actor2),
            assocActor2: orNull(r.assoc_actor_2),
            inter2: orNull(r.inter2),
            interaction: orNull(r.interaction),
            civilianTargeting: orNull(r.civilian_targeting),
            country: String(r.country),
            region: orNull(r.region),
            location: { name: orNull(r.location), admin1: orNull(r.admin1), admin2: orNull(r.admin2), admin3: orNull(r.admin3), lat: num(r.latitude), lon: num(r.longitude), precision },
            sources: list(r.source),
            sourceScale: orNull(r.source_scale),
            notes: clip(r.notes, 1000),
            fatalities,
            tags: list(r.tags),
            uploaded: uploadedAt(r.timestamp),
        },
        ...(Object.keys(quality).length ? { quality } : {}),
    };
}

function forecastRecord(r) {
    const month = MONTHS.indexOf(String(r.month).trim()) + 1;
    if (!month || !/^\d{4}$/.test(String(r.year))) return null;
    const at = ymd(r.year, month, 1);
    return {
        key: `acled-cast:${r.country}:${r.admin1}:${at.slice(0, 7)}:${r.timestamp ?? ''}`,
        class: 'acled.forecast',
        at,
        title: clip(`${r.country}, ${r.admin1}: ${intOrNull(r.total_forecast)} political violence events forecast for ${at.slice(0, 7)} (ACLED CAST)`, 300),
        about: aboutOf(r.country),
        data: {
            country: String(r.country), admin1: orNull(r.admin1), month: at.slice(0, 7),
            total: intOrNull(r.total_forecast) ?? 0, battles: intOrNull(r.battles_forecast), explosions: intOrNull(r.erv_forecast), civilians: intOrNull(r.vac_forecast),
            updated: uploadedAt(r.timestamp),
        },
        quality: { status: 'forecast' },
    };
}

/**
 * ACLED (Armed Conflict Location & Event Data; docs/sources.md § acled) through its API with a myACLED account: OAuth
 * (a password grant, a token valid 24 hours), then `api/acled/read` (events) or `api/cast/read` (CAST forecasts) for
 * named `countries` (ACLED's own names). With `since` the events from 30 days before it (ACLED adds and corrects
 * events weekly), else ACLED's newest; CAST reads the forecasts of `since`'s year and the next.
 *
 * Key `acled:<event_id_cnty>:<timestamp>`: ACLED keeps an event's id when it updates the event, so an update is a new
 * record beside the one it updates. Events are `reported`; CAST rows are `acled.forecast` records with `status:
 * forecast`, never events (docs/records.md § 3). Needs `acled.USERNAME` and `acled.PASSWORD`, which the platform does
 * not hold yet: written on ACLED's documented examples (its API guide), not on a live answer.
 */
export default {
    id: 'acled',
    describe: 'ACLED API (OAuth with a myACLED account): conflict and protest events, or CAST forecasts, for named countries',
    classes: ['acled.event', 'acled.forecast'],
    terms: 'acled',
    needs: ['acled.USERNAME', 'acled.PASSWORD'],
    optional: [],
    minEvery: '6h',
    start: '30d',
    params: { kind: ['events', 'cast'], countries: 'string[]' },
    requests(params, { secrets } = {}) {
        const user = secret(secrets, 'acled.USERNAME', 'acled'), password = secret(secrets, 'acled.PASSWORD', 'acled');
        const form = (u, p) => new URLSearchParams({ username: u, password: p, grant_type: 'password', client_id: 'acled', scope: 'authenticated' }).toString();
        return [{
            url: TOKEN,
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: form(user, password),
            shownBody: form('<acled.USERNAME>', '<acled.PASSWORD>'),
        }];
    },
    more({ kind, countries }, responses, { since } = {}) {
        const token = responses.map(tokenOf).find(Boolean);
        if (!token) return [];
        const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
        const query = new URLSearchParams({ _format: 'json' });
        if (kind === 'cast') {
            query.set('country', countries.join('|'));
            if (since) { query.set('year', String(Number(since.slice(0, 4)) - 1)); query.set('year_where', '>'); }
            return [{ url: `${API}/cast/read?${query}`, headers }];
        }
        query.set('country', countries.join(':OR:country='));
        if (since) { query.set('event_date', daysBefore(since, 30)); query.set('event_date_where', '>='); }
        query.set('limit', String(LIMIT));
        return [{ url: `${API}/acled/read?${query}`, headers }];
    },
    parse({ kind }, responses) {
        if (!responses.length) throw new Error('acled: nothing was fetched');
        // The first answer is the token's: a refusal of the login is a failed read (and says nothing of the password).
        const [login, ...rest] = responses;
        bodyOf(login);
        if (!tokenOf(login)) throw new Error('acled: the login answered no access token');
        if (!rest.length) throw new Error('acled: the data request was not fetched');
        const records = [];
        for (const response of rest) {
            const rows = rowsOf(response);
            if (kind !== 'cast' && rows.length >= LIMIT) throw new Error(`acled: ${rows.length} rows came back, the most a call answers; read fewer countries`);
            for (const r of rows) {
                const record = kind === 'cast' ? forecastRecord(r) : r?.event_id_cnty && /^\d{4}-\d{2}-\d{2}$/.test(r.event_date ?? '') ? eventRecord(r) : null;
                if (record) records.push(record);
            }
        }
        return records;
    },
};

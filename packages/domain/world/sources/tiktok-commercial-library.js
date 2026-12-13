import { bodyOf, fnv32, secret } from './text.js';
import { creativeOf, printedRange, rangeOf } from './attention.js';

/**
 * TikTok's Commercial Content Library through the Commercial Content API (docs/sources.md § tiktok-commercial-library):
 * `POST open.tiktokapis.com/v2/research/adlib/ad/query/`, the ads published in one country (the EU, the EEA, the UK
 * and Switzerland) in the week from the day before `since`, by a search term or by advertisers' business ids, at most
 * `limit`. The client token goes in the `authorization` header only. Each ad is an `attention.ad`: its first and last
 * shown days, its reach as TikTok's range of unique users ("10K-100K": the middle with `{ lo, hi }`), its advertiser
 * and who paid for it.
 *
 * Needs `tiktok.COMMERCIAL_CONTENT_TOKEN`: a client access token of an app that TikTok approved for the Commercial
 * Content API (an application for research access). The platform holds none: its monitors record `source_blocked`.
 * Tested on the shape of TikTok's documented answer, not a live one.
 */
const FIELDS = 'ad.id,ad.first_shown_date,ad.last_shown_date,ad.status,ad.status_statement,ad.videos,ad.image_urls,ad.reach,advertiser.business_id,advertiser.business_name,advertiser.paid_for_by';
const COUNTRY = /^[A-Z]{2}$/;
const DAY_MS = 86400000;
/** The library starts in October 2022: a read without `since` asks for its first week. */
const FIRST = Date.UTC(2022, 9, 1);

const compact = ms => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
/** TikTok's YYYYMMDD (a number or a string) as an ISO day, or null. */
const dayOf = v => {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(v ?? ''));
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

const answer = response => {
    // Business ids exceed JSON's exact integer range.
    const body = JSON.parse(bodyOf(response).replace(/"(business_id|id)"\s*:\s*(\d{16,})/g, '"$1":"$2"'));
    if (body?.error && body.error.code !== 'ok') throw new Error(`tiktok-commercial-library: ${body.error.message || body.error.code}`);
    if (!Array.isArray(body?.data?.ads)) throw new Error('tiktok-commercial-library: the answer holds no ads');
    return body.data;
};
const continuation = watermark => {
    if (!watermark) return null;
    const state = JSON.parse(watermark);
    if (state.searchId !== null && typeof state.searchId !== 'string') throw new Error('tiktok-commercial-library: invalid search watermark');
    return state.searchId;
};

export default {
    id: 'tiktok-commercial-library',
    describe: "TikTok's Commercial Content Library (the Commercial Content API): ads published in one European country; needs an approved research client's token",
    terms: 'tiktok-commercial-library',
    classes: ['attention.ad'],
    needs: ['tiktok.COMMERCIAL_CONTENT_TOKEN'],
    optional: [],
    minEvery: '6h',
    start: '7d',
    params: { country: 'string', searchTerm: 'string?', advertisers: 'string[]?', limit: 'number?' },
    requests({ country, searchTerm, advertisers, limit }, { secrets, since, watermark } = {}) {
        if (!COUNTRY.test(country ?? '')) throw new Error('tiktok-commercial-library: country is an ISO 3166-1 alpha-2 code in capitals');
        if (advertisers && !advertisers.every(a => /^\d{1,25}$/.test(a))) throw new Error('tiktok-commercial-library: advertisers are business ids (digits)');
        const n = limit ?? 50;
        if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error('tiktok-commercial-library: limit is a whole number from 1 to 50 (the API\'s max_count)');
        const t = since ? Date.parse(since) : FIRST;
        if (!Number.isFinite(t)) throw new Error(`tiktok-commercial-library: since is not an ISO time: ${since}`);
        const from = Math.floor(t / DAY_MS) * DAY_MS - (since ? DAY_MS : 0);
        const body = {
            filters: { ad_published_date_range: { min: compact(from), max: compact(from + 6 * DAY_MS) }, country_code: country, ...(advertisers?.length ? { advertiser_business_ids: advertisers.map(Number) } : {}) },
            ...(searchTerm ? { search_term: searchTerm } : {}),
            max_count: n,
            ...(continuation(watermark) ? { search_id: continuation(watermark) } : {}),
        };
        return [{
            url: `https://open.tiktokapis.com/v2/research/adlib/ad/query/?fields=${FIELDS}`,
            method: 'POST',
            headers: { authorization: `Bearer ${secret(secrets, 'tiktok.COMMERCIAL_CONTENT_TOKEN', 'tiktok-commercial-library')}`, 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }];
    },
    more(params, responses, ctx) {
        const last = answer(responses.at(-1));
        if (!last.has_more || typeof last.search_id !== 'string' || !last.search_id) return [];
        return this.requests(params, { ...ctx, watermark: JSON.stringify({ searchId: last.search_id }) });
    },
    parse({ country }, responses) {
        const pages = responses.map(answer);
        const records = [];
        for (const { ad, advertiser } of pages.flatMap(p => p.ads)) {
            const first = dayOf(ad?.first_shown_date);
            if (!ad?.id || !first) continue;
            const last = dayOf(ad.last_shown_date);
            const printed = ad.reach?.unique_users_seen ?? null;
            const bounds = printedRange(printed);
            const reach = bounds ? rangeOf(bounds.lo, bounds.hi) : { value: null, u: null };
            records.push({
                key: `tiktok:${ad.id}:${fnv32([printed, last, ad.status].join('|'))}`,
                class: 'attention.ad',
                at: first,
                title: `TikTok ad ${ad.id} by ${advertiser?.business_name ?? advertiser?.business_id ?? 'an advertiser'} in ${country}, ${first} to ${last ?? '?'}${printed ? `, ${printed} users` : ''}`,
                about: `advertiser:tiktok:${advertiser?.business_id ?? 'unknown'}`,
                data: {
                    library: 'tiktok',
                    id: String(ad.id),
                    advertiser: { name: advertiser?.business_name ?? null, id: advertiser?.business_id != null ? String(advertiser.business_id) : null, paidBy: advertiser?.paid_for_by ?? null },
                    spend: null,
                    currency: null,
                    impressions: null,
                    reach: reach.value,
                    regions: [country],
                    regionShares: null,
                    demographics: null,
                    activeFrom: `${first}T00:00:00.000Z`,
                    activeTo: last ? `${last}T00:00:00.000Z` : null,
                    platforms: ['tiktok'],
                    format: ad.videos?.length ? 'VIDEO' : ad.image_urls?.length ? 'IMAGE' : null,
                    topic: null,
                    creative: creativeOf({ snapshotUrl: `https://library.tiktok.com/ads/detail/?ad_id=${ad.id}` }),
                },
                quality: { ...(reach.u ? { u: { reach: reach.u } } : {}), clock: { sd: 43200000 } },
            });
        }
        const last = pages.at(-1);
        const pending = last?.has_more === true;
        return {
            records,
            watermark: JSON.stringify({ searchId: pending && last.search_id ? last.search_id : null }),
            ...(pending ? { gap: { state: 'not_observed', reason: 'TikTok has more ads than this bounded read took' } } : {}),
            ...(!pending && !records.length ? { empty: true } : {}),
        };
    },
};

import { bodyOf, clip, daysBefore, fnv32, keyedRequest, secret } from './text.js';
import { creativeOf, rangeOf } from './attention.js';

/**
 * Meta's Ad Library API (docs/sources.md § meta-ad-library): `GET graph.facebook.com/<version>/ads_archive`, the ads
 * that reached the named countries, by search terms or by pages, delivered on or after the day before `since`. The
 * access token goes in the query only, so the request has a `shownUrl` without it; the next pages (`paging.next`, at
 * most two) are follow-up requests. Each ad is an `attention.ad`: spend and impressions are Meta's ranges (the middle,
 * with `{ lo, hi }`), the demographic and regional distributions as published, the creative's copy.
 *
 * Meta publishes every ad that ran in the EU (with reach and its distributions) and, elsewhere, only ads about social
 * issues, elections or politics (with spend). Needs `meta.AD_LIBRARY_TOKEN`: a user access token of a Meta developer
 * account whose identity Meta has confirmed (docs/providers/ad-libraries.md). The platform holds none: its monitors
 * record `source_blocked`. Tested on the shape of Meta's documented answer, not a live one.
 */
const VERSION = 'v23.0';
const API = `https://graph.facebook.com/${VERSION}/ads_archive`;
const FIELDS = ['id', 'ad_creation_time', 'ad_creative_bodies', 'ad_creative_link_titles', 'ad_creative_link_captions', 'ad_delivery_start_time',
    'ad_delivery_stop_time', 'page_id', 'page_name', 'bylines', 'publisher_platforms', 'languages', 'currency', 'spend', 'impressions',
    'demographic_distribution', 'delivery_by_region', 'eu_total_reach'];
const COUNTRY = /^[A-Z]{2}$/;
const AD_TYPES = ['ALL', 'POLITICAL_AND_ISSUE_ADS'];
const MORE_PAGES = 2;

/** An answer's JSON, or a thrown error with Meta's own words (never the token). */
function answer(response) {
    const body = JSON.parse(bodyOf(response));
    if (body?.error) throw new Error(`meta-ad-library: ${body.error.message ?? body.error.type ?? 'an error answer'}`);
    if (!Array.isArray(body?.data)) throw new Error('meta-ad-library: the answer holds no ads');
    return body;
}

/** An address without its access token. */
const withoutToken = url => {
    const u = new URL(url);
    u.searchParams.delete('access_token');
    return u.toString();
};

const time = t => {
    const ms = typeof t === 'string' && t ? Date.parse(t.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const share = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export default {
    id: 'meta-ad-library',
    describe: "Meta's Ad Library API: ads that reached named countries, by search terms or pages; needs an identity-confirmed developer's token",
    terms: 'meta-ad-library',
    classes: ['attention.ad'],
    needs: ['meta.AD_LIBRARY_TOKEN'],
    optional: [],
    minEvery: '6h',
    start: '7d',
    params: { countries: 'string[]', searchTerms: 'string?', pageIds: 'string[]?', adType: 'string?', limit: 'number?' },
    requests({ countries, searchTerms, pageIds, adType, limit }, { secrets, since } = {}) {
        if (!countries?.length || !countries.every(c => COUNTRY.test(c))) throw new Error('meta-ad-library: countries are ISO 3166-1 alpha-2 codes in capitals');
        if (!searchTerms && !pageIds?.length) throw new Error('meta-ad-library: name searchTerms or pageIds');
        if (pageIds && !pageIds.every(p => /^\d{1,25}$/.test(p))) throw new Error('meta-ad-library: pageIds are page ids (digits)');
        const type = adType ?? 'ALL';
        if (!AD_TYPES.includes(type)) throw new Error(`meta-ad-library: adType is one of ${AD_TYPES.join(', ')}`);
        const n = limit ?? 100;
        if (!Number.isInteger(n) || n < 1 || n > 500) throw new Error('meta-ad-library: limit is a whole number from 1 to 500');
        return [keyedRequest(API, [
            ['access_token', secret(secrets, 'meta.AD_LIBRARY_TOKEN', 'meta-ad-library')],
            ['ad_reached_countries', JSON.stringify(countries)],
            ['ad_type', type],
            ['ad_active_status', 'ALL'],
            ['search_terms', searchTerms ?? null],
            ['search_page_ids', pageIds?.length ? JSON.stringify(pageIds) : null],
            ['ad_delivery_date_min', daysBefore(since, 1)],
            ['fields', FIELDS.join(',')],
            ['limit', n],
        ], ['access_token'])];
    },
    more(_params, responses) {
        if (responses.length > MORE_PAGES) return [];
        const next = answer(responses.at(-1)).paging?.next;
        if (typeof next !== 'string' || !next.startsWith('https://graph.facebook.com/')) return [];
        return [{ url: next, shownUrl: withoutToken(next) }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            for (const ad of answer(response).data) {
                if (!/^\d{1,30}$/.test(String(ad.id ?? ''))) continue;
                const from = time(ad.ad_delivery_start_time) ?? time(ad.ad_creation_time);
                if (!from) throw new Error(`meta-ad-library: ad ${ad.id} has no start time`);
                const to = time(ad.ad_delivery_stop_time);
                const spend = rangeOf(ad.spend?.lower_bound, ad.spend?.upper_bound);
                const impressions = rangeOf(ad.impressions?.lower_bound, ad.impressions?.upper_bound);
                const reach = Number.isFinite(Number(ad.eu_total_reach)) && ad.eu_total_reach != null ? Number(ad.eu_total_reach) : null;
                const u = {};
                if (spend.u) u.spend = spend.u;
                if (impressions.u) u.impressions = impressions.u;
                const creative = creativeOf({
                    headline: ad.ad_creative_link_titles?.[0],
                    body: clip(ad.ad_creative_bodies?.[0], 1000),
                    snapshotUrl: `https://www.facebook.com/ads/library/?id=${ad.id}`,
                });
                const pageId = String(ad.page_id ?? '');
                records.push({
                    key: `meta:${ad.id}:${fnv32([ad.spend?.lower_bound, ad.spend?.upper_bound, ad.impressions?.lower_bound, ad.impressions?.upper_bound, reach, to].join('|'))}`,
                    class: 'attention.ad',
                    at: from,
                    title: `Meta ad ${ad.id} by ${ad.page_name ?? pageId}${to ? '' : ' (running)'}: ${(creative.headline ?? creative.body ?? '').slice(0, 120)}`,
                    about: `advertiser:meta:${pageId || 'unknown'}`,
                    data: {
                        library: 'meta',
                        id: String(ad.id),
                        advertiser: { name: ad.page_name ?? null, id: pageId || null, paidBy: ad.bylines ?? null },
                        spend: spend.value,
                        currency: ad.currency ?? null,
                        impressions: impressions.value,
                        reach,
                        // The countries the read asked about: Meta answers the ads that reached them.
                        regions: params.countries,
                        regionShares: Array.isArray(ad.delivery_by_region) ? ad.delivery_by_region.map(r => ({ region: r.region, share: share(r.percentage) })) : null,
                        demographics: Array.isArray(ad.demographic_distribution) ? ad.demographic_distribution.map(d => ({ age: d.age, gender: d.gender, share: share(d.percentage) })) : null,
                        activeFrom: from,
                        activeTo: to,
                        platforms: ad.publisher_platforms ?? null,
                        format: null,
                        topic: params.adType === 'POLITICAL_AND_ISSUE_ADS' ? 'political or issue ad' : null,
                        creative,
                    },
                    ...(Object.keys(u).length ? { quality: { u } } : {}),
                });
            }
        }
        return records;
    },
};

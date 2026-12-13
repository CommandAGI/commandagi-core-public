/* Brave Search API (https://api-dashboard.search.brave.com/app/documentation): its own independent index. Web, news,
   images and videos at $5 per 1,000 requests ($5 of free credit a month); only successful requests are billed. */
import { result, qs, price, withSites } from './grammar.js';

/** Brave's custom freshness is a closed range of days; an open end is written as a far date, not today (no clock here). */
const FRESH = req => (req.since || req.until ? `${(req.since ?? '1990-01-01').slice(0, 10)}to${(req.until ?? '2099-12-31').slice(0, 10)}` : undefined);
const call = (kind, read) => ({
    units: () => ({ request: 1 }),
    request: (req, { base, creds }) => ({
        method: 'GET', headers: { 'x-subscription-token': creds.BRAVE_API_KEY, accept: 'application/json' },
        url: `${base}/res/v1/${kind}/search${qs({ q: withSites(req), count: Math.min(req.limit, kind === 'images' ? 100 : 20), country: req.country, search_lang: req.language, freshness: FRESH(req), ...(kind === 'web' ? { result_filter: 'web', extra_snippets: true } : {}) })}`,
    }),
    parse: ({ json }) => ({ results: read(json).map(r => result(r, 'brave')) }),
});
const page = r => ({ url: r.url, title: r.title, snippet: [r.description, ...(r.extra_snippets ?? [])].filter(Boolean).join(' … '), published: r.page_age, extra: { age: r.age, thumbnail: r.thumbnail?.src, source: r.profile?.name ?? r.meta_url?.hostname } });

export default {
    id: 'brave', name: 'Brave Search', homepage: 'https://brave.com/search/api/', docs: 'https://api-dashboard.search.brave.com/app/documentation/web-search/get-started',
    base: 'https://api.search.brave.com', hosts: ['api.search.brave.com'],
    credentials: [{ env: 'BRAVE_API_KEY', platform: 'brave.API_KEY' }],
    price: price('brave', { request: 5000 }, { sourceUrl: 'https://brave.com/search/api/', note: 'Search plan: $5 per 1,000 requests' }),
    limits: '50 requests a second (Search plan)', rate: { calls: 50, ms: 1000 },
    capabilities: {
        search: call('web', json => (json.web?.results ?? []).map(page)),
        news: call('news', json => (json.results ?? []).map(page)),
        images: call('images', json => (json.results ?? []).map(r => ({ url: r.url, title: r.title, extra: { image: r.properties?.url ?? r.thumbnail?.src, source: r.source } }))),
        video: call('videos', json => (json.results ?? []).map(page)),
    },
};

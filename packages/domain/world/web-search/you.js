/* You.com (https://you.com/docs/api-reference/search): its own web index, one POST /v1/search that answers a web
   section and a news section together. $5 per 1,000 calls; page extraction (full content) is billed apart, so this
   grammar asks for none and returns snippets only. */
import { result, price, day } from './grammar.js';

/** A closed freshness range; an open end is written as a far date, not today (no clock here). */
const FRESHNESS = req => (req.since || req.until ? `${day(req.since) ?? '1990-01-01'}to${day(req.until) ?? '2099-12-31'}` : undefined);
const web = r => result({
    url: r.url, title: r.title ?? '',
    snippet: [r.description, ...(r.snippets ?? [])].filter(Boolean).join(' … '),
    published: r.page_age,
    extra: { thumbnail: r.thumbnail_url, favicon: r.favicon_url },
}, 'you');
const news = r => result({ url: r.url, title: r.title ?? '', snippet: r.description ?? '', published: r.page_age, extra: { thumbnail: r.thumbnail_url } }, 'you');

/** The two sections share one request: the count caps each of them, and domains are a strict allowlist. */
const call = read => ({
    units: () => ({ request: 1 }),
    request: (req, { base, creds }) => ({
        method: 'POST', url: `${base}/v1/search`,
        headers: { 'x-api-key': creds.YDC_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({
            query: req.domains.length && req.excludeDomains.length
                ? [req.query, ...req.domains.map(d => `site:${d}`), ...req.excludeDomains.map(d => `-site:${d}`)].join(' ')
                : req.query,
            count: Math.min(req.limit, 50),
            ...(req.domains.length && !req.excludeDomains.length ? { include_domains: req.domains } : {}),
            ...(req.excludeDomains.length && !req.domains.length ? { exclude_domains: req.excludeDomains } : {}),
            ...(req.country ? { country: req.country.toUpperCase() } : {}),
            ...(req.language ? { language: req.language.toUpperCase() } : {}),
            ...(FRESHNESS(req) ? { freshness: FRESHNESS(req) } : {}),
        }),
    }),
    parse: ({ json }) => ({ results: read(json) }),
});

export default {
    id: 'you', name: 'You.com', homepage: 'https://you.com', docs: 'https://you.com/docs/api-reference/search',
    base: 'https://ydc-index.io', hosts: ['ydc-index.io'],
    credentials: [{ env: 'YDC_API_KEY', platform: 'you.API_KEY' }],
    price: price('you', { request: 5000 }, { sourceUrl: 'https://you.com/docs/administration/billing', checkedAt: '2026-10-24', note: 'Web Search API $5 per 1,000 calls; page extraction billed apart and not asked for' }),
    limits: 'by plan',
    capabilities: {
        search: call(json => (json.results?.web ?? []).map(web)),
        news: call(json => (json.results?.news ?? []).map(news)),
    },
};

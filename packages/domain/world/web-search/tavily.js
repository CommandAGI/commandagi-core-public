/* Tavily (https://docs.tavily.com): search built for agents (an answer on request), extract (pages as markdown) and
   crawl. Billed in credits at $0.008 each (pay as you go): a basic search 1, an extracted page 0.2, a crawled page 0.3
   (map 0.1 + extract 0.2). The answer's usage.credits is settled when it is there. */
import { result, bearerJson, price } from './grammar.js';

const CREDIT = 8000;
const used = json => (Number.isFinite(json?.usage?.credits) ? { units: { credit: json.usage.credits } } : {});
const searchBody = (req, extra = {}) => ({
    query: req.query, search_depth: 'basic', max_results: Math.min(req.limit, 20), include_usage: true,
    ...(req.domains.length ? { include_domains: req.domains } : {}), ...(req.excludeDomains.length ? { exclude_domains: req.excludeDomains } : {}),
    ...(req.since ? { start_date: req.since.slice(0, 10) } : {}), ...(req.until ? { end_date: req.until.slice(0, 10) } : {}),
    ...(req.country ? { country: req.country } : {}), ...extra,
});
const readResults = json => (json.results ?? []).map(r => result({ url: r.url, title: r.title ?? '', snippet: r.content ?? '', content: r.raw_content ?? null, published: r.published_date, score: r.score, extra: { favicon: r.favicon } }, 'tavily'));
const searchOf = extra => ({
    units: () => ({ credit: 1 }),
    request: (req, { base, creds }) => bearerJson(`${base}/search`, creds.TAVILY_API_KEY, searchBody(req, extra)),
    parse: ({ json }) => ({ results: readResults(json), ...used(json) }),
});

export default {
    id: 'tavily', name: 'Tavily', homepage: 'https://www.tavily.com', docs: 'https://docs.tavily.com',
    base: 'https://api.tavily.com', hosts: ['api.tavily.com'],
    credentials: [{ env: 'TAVILY_API_KEY', platform: 'tavily.API_KEY' }],
    price: price('tavily', { credit: CREDIT }, { sourceUrl: 'https://docs.tavily.com/documentation/api-credits', note: 'pay as you go $0.008 a credit' }),
    limits: 'development key 100 a minute, production key 1,000 a minute; crawl 100 a minute',
    capabilities: {
        search: searchOf({}),
        news: searchOf({ topic: 'news' }),
        answer: {
            units: () => ({ credit: 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/search`, creds.TAVILY_API_KEY, searchBody(req, { include_answer: 'basic' })),
            parse: ({ json }) => ({ results: readResults(json), answer: { text: json.answer ?? '', citations: (json.results ?? []).map(r => ({ url: r.url, title: r.title })) }, ...used(json) }),
        },
        fetch: {
            units: () => ({ credit: 0.2 }),
            request: (req, { base, creds }) => bearerJson(`${base}/extract`, creds.TAVILY_API_KEY, { urls: [req.url], extract_depth: 'basic', format: 'markdown', include_usage: true }),
            parse: ({ json }) => {
                const failed = (json.failed_results ?? [])[0];
                if (!(json.results ?? []).length && failed) throw Error(failed.error ?? 'the page could not be read');
                return { results: (json.results ?? []).map(r => result({ url: r.url, content: r.raw_content ?? null }, 'tavily')), ...used(json) };
            },
        },
        // A report from many searches (mini model: 4 to 110 credits). The hold is the least it can cost; the settle
        // charges the credits the finished report names.
        research: {
            units: () => ({ credit: 4 }),
            request: (req, { base, creds }) => bearerJson(`${base}/research`, creds.TAVILY_API_KEY, { input: req.query, model: 'mini' }),
            parse: ({ json }) => ({ job: json.request_id }),
            poll: {
                everyMs: 5000, maxMs: 600000,
                request: (job, req, { base, creds }) => ({ method: 'GET', url: `${base}/research/${encodeURIComponent(job)}`, headers: { authorization: `Bearer ${creds.TAVILY_API_KEY}` } }),
                parse: ({ json }) => {
                    if (json.status === 'pending' || json.status === 'in_progress') return { done: false };
                    if (json.status !== 'completed') throw Error(`research ${json.status}`);
                    return { done: true, results: (json.sources ?? []).map(s => result({ url: s.url, title: s.title ?? '', extra: { favicon: s.favicon } }, 'tavily')), answer: { text: json.content ?? '', citations: (json.sources ?? []).map(s => ({ url: s.url, title: s.title })) }, ...used(json) };
                },
            },
        },
        crawl: {
            units: req => ({ credit: 0.3 * req.pages }),
            request: (req, { base, creds }) => bearerJson(`${base}/crawl`, creds.TAVILY_API_KEY, { url: req.url, limit: req.pages, max_depth: 2, format: 'markdown', include_usage: true }),
            parse: ({ json }) => ({ results: (json.results ?? []).map(r => result({ url: r.url, content: r.raw_content ?? null, extra: { favicon: r.favicon } }, 'tavily')), ...used(json) }),
        },
    },
};

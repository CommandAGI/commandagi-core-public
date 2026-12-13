/* Context.dev (https://docs.context.dev): one API for web search, scrape (a page as markdown), crawl, news and answers.
   Billed in credits: search 1 per 10 results, news 1 per 10 results, scrape 1, crawl 1 per page, answers (fast) 10. A
   credit is priced at the Developer plan's overage, the highest per-credit rate a paying plan has (round toward
   charging more). */
import { result, bearerJson, price, citations } from './grammar.js';

const credits = n => ({ credit: n });

export default {
    id: 'context-dev', name: 'Context.dev', homepage: 'https://www.context.dev', docs: 'https://docs.context.dev',
    base: 'https://api.context.dev', hosts: ['api.context.dev'],
    credentials: [{ env: 'CONTEXT_DEV_API_KEY', platform: 'context-dev.API_KEY' }],
    price: price('context-dev', { credit: 2200 }, { sourceUrl: 'https://www.context.dev/pricing', note: 'Developer overage $2.20 per 1,000 credits; credit costs: docs.context.dev/account/credits' }),
    limits: 'concurrency by plan (free 1, Developer 10, Pro 100); 429 with Retry-After',
    capabilities: {
        search: {
            units: req => credits(Math.ceil(req.limit / 10)),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/web/search`, creds.CONTEXT_DEV_API_KEY, { query: req.query, numResults: req.limit, ...(req.domains.length ? { includeDomains: req.domains } : {}), ...(req.excludeDomains.length ? { excludeDomains: req.excludeDomains } : {}) }),
            parse: ({ json }) => ({
                results: (json.results ?? []).map(r => result({ url: r.url, title: r.title, snippet: r.description, content: r.markdown?.markdown ?? null, extra: { relevance: r.relevance } }, 'context-dev')),
                ...(json.key_metadata?.credits_consumed != null ? { units: credits(json.key_metadata.credits_consumed) } : {}),
            }),
        },
        // News articles from the providers' own sources (docs.context.dev/api-reference/news/search). The call is a
        // natural-language search; its date filters are the `filterBy` shape the docs do not spell out, so the query
        // stands alone rather than naming a filter it cannot build.
        news: {
            units: req => credits(Math.ceil(req.limit / 10)),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/news/search`, creds.CONTEXT_DEV_API_KEY, { searchBy: { type: 'natural_language', query: req.query }, limit: Math.min(req.limit, 100) }),
            parse: ({ json }) => ({
                results: (json.data ?? []).map(a => result({ url: a.url, title: a.title, snippet: a.description, published: a.published_at, extra: { authors: a.authors, image: a.image_url, type: a.type, source: a.source?.name, language: a.language } }, 'context-dev')),
                ...(json.key_metadata?.credits_consumed != null ? { units: credits(json.key_metadata.credits_consumed) } : {}),
            }),
        },
        fetch: {
            units: () => credits(1),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/web/scrape`, creds.CONTEXT_DEV_API_KEY, { url: req.url, formats: { markdown: true }, sharedParams: { mainContentOnly: true } }),
            parse: ({ json }) => {
                if (json.markdown && json.markdown.success === false) throw Error('the page could not be read');
                return { results: [result({ url: json.url, title: json.metadata?.title ?? '', content: json.markdown?.data ?? null, extra: { cache: json.cache_metadata?.status } }, 'context-dev')] };
            },
        },
        crawl: {
            units: req => credits(req.pages),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/web/crawl`, creds.CONTEXT_DEV_API_KEY, { url: req.url, maxPages: req.pages }),
            parse: ({ json }) => {
                const results = (json.results ?? []).map(p => result({ url: p.metadata?.finalUrl ?? p.metadata?.url ?? p.metadata?.sourceUrl, title: p.metadata?.title ?? '', snippet: p.metadata?.description ?? '', content: p.markdown ?? null, published: p.metadata?.publishedTime, extra: { depth: p.metadata?.crawlDepth, status: p.metadata?.statusCode } }, 'context-dev'));
                return { results, units: credits(results.length) };
            },
        },
        answer: {
            units: () => credits(10),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/web/answers`, creds.CONTEXT_DEV_API_KEY, { mode: 'fast', task: req.query, json_format: { answer: '' } }),
            parse: ({ json }) => ({
                results: [],
                answer: { text: String(json.json_content?.answer ?? JSON.stringify(json.json_content ?? '')), citations: citations(json.sources ?? []) },
                ...(json.key_metadata?.credits_consumed != null ? { units: credits(json.key_metadata.credits_consumed) } : {}),
            }),
        },
    },
};

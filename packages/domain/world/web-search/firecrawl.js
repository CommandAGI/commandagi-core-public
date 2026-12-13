/* Firecrawl v2 (https://docs.firecrawl.dev): scrape (a page as markdown), search and crawl. Billed in credits: a page
   1, a search 2 per 10 results. A credit is priced at the Hobby plan's pay-as-you-go top-up, $5 per 1,000, the
   highest rate a paying plan has. A crawl is a job; its status answers the pages and the credits used. */
import { result, bearerJson, price } from './grammar.js';

const page = d => result({ url: d.metadata?.url ?? d.metadata?.sourceURL, title: d.metadata?.title ?? '', snippet: d.metadata?.description ?? '', content: d.markdown ?? null, extra: { status: d.metadata?.statusCode, language: d.metadata?.language } }, 'firecrawl');

export default {
    id: 'firecrawl', name: 'Firecrawl', homepage: 'https://www.firecrawl.dev', docs: 'https://docs.firecrawl.dev/api-reference/introduction',
    base: 'https://api.firecrawl.dev', hosts: ['api.firecrawl.dev'],
    credentials: [{ env: 'FIRECRAWL_API_KEY', platform: 'firecrawl.API_KEY' }],
    price: price('firecrawl', { credit: 5000 }, { sourceUrl: 'https://www.firecrawl.dev/pricing', note: 'Hobby pay-as-you-go: 1,000 credits per $5' }),
    limits: 'by plan: Hobby 100 scrapes and 20 crawls a minute',
    capabilities: {
        fetch: {
            units: () => ({ credit: 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/v2/scrape`, creds.FIRECRAWL_API_KEY, { url: req.url, formats: ['markdown'], onlyMainContent: true }),
            parse: ({ json }) => {
                if (!json.success) throw Error(json.error ?? 'refused');
                return { results: [page({ ...json.data, metadata: { ...json.data.metadata, url: json.data.metadata?.url ?? json.data.metadata?.sourceURL } })] };
            },
        },
        search: {
            units: req => ({ credit: 2 * Math.ceil(req.limit / 10) }),
            request: (req, { base, creds }) => bearerJson(`${base}/v2/search`, creds.FIRECRAWL_API_KEY, { query: req.query, limit: req.limit, ...(req.country ? { country: req.country } : {}) }),
            parse: ({ json }) => {
                if (!json.success) throw Error(json.error ?? 'refused');
                return { results: (json.data?.web ?? []).map(r => result({ url: r.url, title: r.title, snippet: r.description, content: r.markdown ?? null }, 'firecrawl')) };
            },
        },
        crawl: {
            units: req => ({ credit: req.pages }),
            request: (req, { base, creds }) => bearerJson(`${base}/v2/crawl`, creds.FIRECRAWL_API_KEY, { url: req.url, limit: req.pages, scrapeOptions: { formats: ['markdown'], onlyMainContent: true } }),
            parse: ({ json }) => {
                if (!json.success) throw Error(json.error ?? 'refused');
                return { job: json.id };
            },
            poll: {
                everyMs: 3000, maxMs: 300000,
                request: (job, req, { base, creds }) => ({ method: 'GET', url: `${base}/v2/crawl/${encodeURIComponent(job)}`, headers: { authorization: `Bearer ${creds.FIRECRAWL_API_KEY}` } }),
                parse: ({ json }) => {
                    if (json.status === 'scraping') return { done: false };
                    if (json.status !== 'completed') throw Error(`crawl ${json.status}`);
                    return { done: true, results: (json.data ?? []).map(page), units: { credit: json.creditsUsed ?? (json.data ?? []).length } };
                },
            },
        },
    },
};

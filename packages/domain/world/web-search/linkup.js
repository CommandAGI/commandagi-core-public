/* Linkup (https://docs.linkup.so): search (results, or a sourced answer) and fetch (a page as markdown). Standard
   depth: $0.005 a search, $0.006 an answer, $0.001 a fetched page. */
import { result, bearerJson, price, citations, day } from './grammar.js';

const searchBody = (req, outputType) => ({
    q: req.query, depth: 'standard', outputType, maxResults: req.limit,
    ...(req.domains.length ? { includeDomains: req.domains } : {}), ...(req.excludeDomains.length ? { excludeDomains: req.excludeDomains } : {}),
    ...(req.since ? { fromDate: day(req.since) } : {}), ...(req.until ? { toDate: day(req.until) } : {}),
});

export default {
    id: 'linkup', name: 'Linkup', homepage: 'https://www.linkup.so', docs: 'https://docs.linkup.so',
    base: 'https://api.linkup.so', hosts: ['api.linkup.so'],
    credentials: [{ env: 'LINKUP_API_KEY', platform: 'linkup.API_KEY' }],
    price: price('linkup', { search: 5000, answer: 6000, fetch: 1000 }, { sourceUrl: 'https://www.linkup.so/pricing', note: 'standard depth' }),
    limits: 'by plan',
    capabilities: {
        search: {
            units: () => ({ search: 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/search`, creds.LINKUP_API_KEY, searchBody(req, 'searchResults')),
            parse: ({ json }) => ({ results: (json.results ?? []).filter(r => r.type !== 'image').map(r => result({ url: r.url, title: r.name, snippet: r.content, extra: { favicon: r.favicon } }, 'linkup')) }),
        },
        answer: {
            units: () => ({ answer: 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/search`, creds.LINKUP_API_KEY, searchBody(req, 'sourcedAnswer')),
            parse: ({ json }) => ({
                results: (json.sources ?? []).map(s => result({ url: s.url, title: s.name, snippet: s.snippet }, 'linkup')),
                answer: { text: json.answer ?? '', citations: citations((json.sources ?? []).map(s => ({ url: s.url, title: s.name }))) },
            }),
        },
        fetch: {
            units: () => ({ fetch: 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/fetch`, creds.LINKUP_API_KEY, { url: req.url, renderJs: false }),
            parse: ({ json }, req) => ({ results: [result({ url: req.url, content: json.markdown ?? null, extra: { contentType: json.contentType } }, 'linkup')] }),
        },
    },
};

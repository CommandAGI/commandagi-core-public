/* Perplexity (https://docs.perplexity.ai): the Search API (ranked web results with long snippets, $5 per 1,000
   requests) and the Agent API (/v1/agent) for an answer with citations: it takes an input and returns an output array
   whose search_results item names the sources and whose message item holds the text. The answer reports what it cost
   (usage.cost.total_cost); that figure is what is settled. */
import { result, bearerJson, price, citations, REPORTED } from './grammar.js';

/** The cheapest effort: one web search and a short answer is the least an answer costs. */
const EFFORT = 'low';
const ESTIMATE = 5000;

export default {
    id: 'perplexity', name: 'Perplexity', homepage: 'https://www.perplexity.ai', docs: 'https://docs.perplexity.ai/api-reference/search-post',
    base: 'https://api.perplexity.ai', hosts: ['api.perplexity.ai'],
    credentials: [{ env: 'PERPLEXITY_API_KEY', platform: 'perplexity.API_KEY' }],
    price: price('perplexity', { request: 5000, [REPORTED]: 1 }, { sourceUrl: 'https://docs.perplexity.ai/getting-started/pricing', note: 'Search API $5 per 1,000 requests; an Agent answer is per token at the model\'s rate plus $0.0025 a web search, settled at the cost it reports' }),
    limits: 'by usage tier',
    capabilities: {
        search: {
            units: () => ({ request: 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/search`, creds.PERPLEXITY_API_KEY, {
                query: req.query, max_results: Math.min(req.limit, 20), max_tokens_per_page: 1024,
                ...(req.domains.length || req.excludeDomains.length ? { search_domain_filter: [...req.domains, ...req.excludeDomains.map(d => `-${d}`)] } : {}),
                ...(req.country ? { country: req.country.toUpperCase() } : {}),
            }),
            parse: ({ json }) => ({ results: (json.results ?? []).map(r => result({ url: r.url, title: r.title, snippet: r.snippet, published: r.date, extra: { updated: r.last_updated } }, 'perplexity')) }),
        },
        answer: {
            units: () => ({ [REPORTED]: ESTIMATE }),
            request: (req, { base, creds }) => bearerJson(`${base}/v1/agent`, creds.PERPLEXITY_API_KEY, { input: req.query, effort: EFFORT }),
            parse: ({ json }) => {
                const message = (json.output ?? []).find(o => o.type === 'message');
                const text = (message?.content ?? []).filter(c => c.type === 'output_text').map(c => c.text).join('\n');
                const sources = (json.output ?? []).find(o => o.type === 'search_results')?.results ?? [];
                const cited = citations(sources);
                const cost = json.usage?.cost?.total_cost;
                return {
                    results: sources.map(s => result({ url: s.url, title: s.title ?? '', snippet: s.snippet ?? '', published: s.date, extra: { source: s.source } }, 'perplexity')),
                    answer: { text, citations: cited },
                    ...(Number.isFinite(cost) ? { units: { [REPORTED]: Math.ceil(cost * 1e6) } } : {}),
                };
            },
        },
    },
};

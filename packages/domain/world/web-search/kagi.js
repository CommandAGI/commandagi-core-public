/* Kagi (https://help.kagi.com/kagi/api/): its own ad-free results (v1 search, $12 per 1,000), page extraction ($4 per
   1,000 pages) and FastGPT answers with references ($15 per 1,000). */
import { result, bearerJson, price, citations } from './grammar.js';

export default {
    id: 'kagi', name: 'Kagi', homepage: 'https://kagi.com', docs: 'https://help.kagi.com/kagi/api/overview.html',
    base: 'https://kagi.com', hosts: ['kagi.com'],
    credentials: [{ env: 'KAGI_API_KEY', platform: 'kagi.API_KEY' }],
    price: price('kagi', { search: 12000, 'extract-page': 4000, answer: 15000 }, { sourceUrl: 'https://help.kagi.com/kagi/api/overview.html', note: 'invoiced every 30 days; cached answers are free' }),
    limits: 'not published',
    capabilities: {
        search: {
            units: () => ({ search: 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/api/v1/search`, creds.KAGI_API_KEY, { query: req.query, workflow: 'search', limit: req.limit }),
            parse: ({ json }) => ({ results: (json.data?.search ?? []).map(r => result({ url: r.url, title: r.title, snippet: r.snippet, published: r.time, extra: { language: r.props?.language, image: r.image?.url } }, 'kagi')) }),
        },
        fetch: {
            units: () => ({ 'extract-page': 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/api/v1/extract`, creds.KAGI_API_KEY, { pages: [{ url: req.url }], format: 'json' }),
            parse: ({ json }) => ({ results: (json.data ?? []).map(p => result({ url: p.url, content: p.markdown ?? null }, 'kagi')) }),
        },
        answer: {
            units: () => ({ answer: 1 }),
            request: (req, { base, creds }) => ({ method: 'POST', url: `${base}/api/v0/fastgpt`, headers: { authorization: `Bot ${creds.KAGI_API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ query: req.query }) }),
            parse: ({ json }) => ({
                results: (json.data?.references ?? []).map(r => result({ url: r.url, title: r.title, snippet: r.snippet }, 'kagi')),
                answer: { text: json.data?.output ?? '', citations: citations(json.data?.references) },
            }),
        },
    },
};

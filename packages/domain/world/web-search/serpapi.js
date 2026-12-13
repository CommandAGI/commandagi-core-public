/* SerpApi (https://serpapi.com/search-api): Google (web, news, Scholar) results as JSON. A plan's searches a month
   divided into its price: $25 for 1,000 on Starter, the highest rate. The key is a query parameter (SerpApi's way);
   the executor cuts it out of any error it repeats. */
import { result, qs, price, withSites } from './grammar.js';

const call = (params, read) => ({
    units: () => ({ search: 1 }),
    request: (req, { base, creds }) => ({ method: 'GET', url: `${base}/search.json${qs({ ...params, q: withSites(req), num: req.limit, gl: req.country?.toLowerCase(), hl: req.language, api_key: creds.SERPAPI_API_KEY })}` }),
    parse: ({ json }) => {
        if (json.error) throw Error(json.error);
        return { results: read(json).map(r => result(r, 'serpapi')) };
    },
});

export default {
    id: 'serpapi', name: 'SerpApi (Google)', homepage: 'https://serpapi.com', docs: 'https://serpapi.com/search-api',
    base: 'https://serpapi.com', hosts: ['serpapi.com'],
    credentials: [{ env: 'SERPAPI_API_KEY', platform: 'serpapi.API_KEY' }],
    price: price('serpapi', { search: 25000 }, { sourceUrl: 'https://serpapi.com/pricing', note: 'Starter: 1,000 searches for $25 a month' }),
    limits: 'by plan (Starter 200 an hour)',
    capabilities: {
        search: call({ engine: 'google' }, json => (json.organic_results ?? []).map(r => ({ url: r.link, title: r.title, snippet: r.snippet, extra: { position: r.position, age: r.date } }))),
        news: call({ engine: 'google', tbm: 'nws' }, json => (json.news_results ?? []).map(r => ({ url: r.link, title: r.title, snippet: r.snippet, extra: { age: r.date, source: r.source } }))),
        academic: call({ engine: 'google_scholar' }, json => (json.organic_results ?? []).map(r => ({ url: r.link, title: r.title, snippet: r.snippet, extra: { publication: r.publication_info?.summary, citations: r.inline_links?.cited_by?.total } }))),
    },
};

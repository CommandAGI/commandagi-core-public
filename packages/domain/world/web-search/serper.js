/* Serper (https://serper.dev): Google's results as JSON. Web, news, images, videos and Scholar, one credit each;
   $1 per 1,000 at the smallest pack (Starter), the highest rate. */
import { result, price, withSites } from './grammar.js';

const call = (path, read) => ({
    units: () => ({ request: 1 }),
    request: (req, { base, creds }) => ({ method: 'POST', url: `${base}/${path}`, headers: { 'x-api-key': creds.SERPER_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ q: withSites(req), num: req.limit, ...(req.country ? { gl: req.country.toLowerCase() } : {}), ...(req.language ? { hl: req.language } : {}) }) }),
    parse: ({ json }) => ({ results: read(json).map(r => result(r, 'serper')) }),
});

export default {
    id: 'serper', name: 'Serper (Google)', homepage: 'https://serper.dev', docs: 'https://serper.dev/playground',
    base: 'https://google.serper.dev', hosts: ['google.serper.dev'],
    credentials: [{ env: 'SERPER_API_KEY', platform: 'serper.API_KEY' }],
    price: price('serper', { request: 1000 }, { sourceUrl: 'https://serper.dev/#pricing', note: 'Starter pack: 50,000 credits for $50; one credit a search' }),
    limits: '50 queries a second (Starter)', rate: { calls: 50, ms: 1000 },
    capabilities: {
        search: call('search', json => (json.organic ?? []).map(r => ({ url: r.link, title: r.title, snippet: r.snippet, published: r.date, extra: { position: r.position, sitelinks: r.sitelinks } }))),
        news: call('news', json => (json.news ?? []).map(r => ({ url: r.link, title: r.title, snippet: r.snippet, extra: { age: r.date, source: r.source, image: r.imageUrl } }))),
        academic: call('scholar', json => (json.organic ?? []).map(r => ({ url: r.link, title: r.title, snippet: r.snippet, published: r.year ? `${r.year}-01-01` : null, extra: { publication: r.publicationInfo, citations: r.citedBy, pdf: r.pdfUrl } }))),
        images: call('images', json => (json.images ?? []).map(r => ({ url: r.link, title: r.title, extra: { image: r.imageUrl, source: r.source } }))),
        video: call('videos', json => (json.videos ?? []).map(r => ({ url: r.link, title: r.title, snippet: r.snippet, extra: { age: r.date, source: r.source, duration: r.duration } }))),
    },
};

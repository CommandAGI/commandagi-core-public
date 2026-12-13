/* SearXNG (https://docs.searxng.org/dev/search_api.html): a metasearch engine a person runs themselves. Its address is
   the setting web.searxng; the instance must have the JSON format on (`search.formats: [html, json]`). Keyless, and
   free: the instance asks the engines. SearXNG's time ranges are relative to now, so `since` is not sent. Each result names the engines that returned it, kept under extra.engines. */
import { result, qs, withSites } from './grammar.js';

const CATEGORY = { search: 'general', news: 'news', academic: 'science', code: 'it', social: 'social media', images: 'images', video: 'videos' };

const searchOf = category => ({
    units: () => ({}),
    request(req, { base }) {
        return { method: 'GET', headers: { accept: 'application/json' }, url: `${base}/search${qs({ q: withSites(req), format: 'json', categories: category, language: req.language })}` };
    },
    parse({ json }) {
        return {
            results: (json.results ?? []).map(r => result({
                url: r.url, title: r.title, snippet: r.content ?? '', published: r.publishedDate, score: r.score,
                extra: { engines: r.engines ?? (r.engine ? [r.engine] : []), category: r.category, thumbnail: r.thumbnail ?? r.img_src },
            }, 'searxng')),
        };
    },
});

export default {
    id: 'searxng', name: 'SearXNG (yours)', homepage: 'https://docs.searxng.org', docs: 'https://docs.searxng.org/dev/search_api.html',
    base: null, setting: 'searxng', hosts: [],
    credentials: [], price: null, limits: 'what your instance and its engines allow',
    capabilities: Object.fromEntries(Object.entries(CATEGORY).map(([cap, category]) => [cap, searchOf(category)])),
};

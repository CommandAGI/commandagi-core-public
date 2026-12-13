/* Wikipedia's search (MediaWiki action API, https://www.mediawiki.org/wiki/API:Search). Keyless and free; Wikimedia
   asks every client to name itself in its User-Agent. `language` picks the edition (en by default). Pages like a page
   are its `morelike:` search, which takes an article's title: the edition and the title come from the page's URL. */
import { result, qs } from './grammar.js';

const UA = 'CommandAGI web search (https://commandagi.com; hello@commandagi.com)';
const HEADERS = { 'user-agent': UA, 'api-user-agent': UA };
const edition = req => (req.language ?? 'en').slice(0, 2).toLowerCase();

/**
 * The article a URL on Wikipedia names, as `{ lang, title }`: `https://de.wikipedia.org/wiki/Graphen#Eigenschaften` is
 * the title `Graphen` of the German edition. Null for another site's page or a path that is not an article's.
 */
function articleOf(href) {
    let u;
    try { u = new URL(String(href)); } catch { return null; }
    const named = /^(?:([a-z][a-z0-9-]*)\.)?(?:m\.)?wikipedia\.org$/.exec(u.hostname.toLowerCase());
    if (!named || !u.pathname.startsWith('/wiki/')) return null;
    let title;
    try { title = decodeURIComponent(u.pathname.slice('/wiki/'.length)).replace(/_/g, ' '); } catch { return null; }
    // The phone's (`en.m.`) and the portal's hosts: a language edition, else English.
    const lang = named[1] && named[1] !== 'www' ? named[1] : 'en';
    return title ? { lang, title } : null;
}

/** A search answer's pages as results, on one edition. The timestamp is the last edit, not a publication date. */
const read = (json, lang) => ({
    results: (json.query?.search ?? []).map(p => result({
        url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`,
        title: p.title, snippet: p.snippet,
        extra: { pageid: p.pageid, words: p.wordcount, edited: p.timestamp },
    }, 'wikipedia')),
});

export default {
    id: 'wikipedia', name: 'Wikipedia', homepage: 'https://www.wikipedia.org', docs: 'https://www.mediawiki.org/wiki/API:Search',
    base: 'https://{lang}.wikipedia.org', hosts: ['wikipedia.org'],
    narrow: true, credentials: [], price: null, limits: 'about 200 calls a second; a named User-Agent is required', rate: { calls: 200, ms: 1000 },
    capabilities: {
        search: {
            units: () => ({}),
            request(req, { base }) {
                return { method: 'GET', headers: HEADERS, url: `${base.replace('{lang}', edition(req))}/w/api.php${qs({ action: 'query', list: 'search', srsearch: req.query, srlimit: req.limit, srprop: 'snippet|timestamp|wordcount', format: 'json', formatversion: 2 })}` };
            },
            parse({ json }, req) {
                return read(json, edition(req));
            },
        },
        similar: {
            units: () => ({}),
            accepts: req => (articleOf(req.url) ? null : 'it finds pages like a page only on Wikipedia'),
            request(req, { base }) {
                const { lang, title } = articleOf(req.url);
                return { method: 'GET', headers: HEADERS, url: `${base.replace('{lang}', lang)}/w/api.php${qs({ action: 'query', list: 'search', srsearch: `morelike:${title}`, srlimit: req.limit, srprop: 'snippet|timestamp|wordcount', format: 'json', formatversion: 2 })}` };
            },
            parse({ json }, req) {
                return read(json, articleOf(req.url)?.lang ?? edition(req));
            },
        },
    },
};

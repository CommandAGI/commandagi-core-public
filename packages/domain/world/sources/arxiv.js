import { blocks, bodyOf, clip, clocked, tagText } from './text.js';
// The arXiv host is named once, in its web-search grammar (scripts/checks/check-web-search-hosts.mjs).
import arxivSearch from '../web-search/arxiv.js';

const attr = (xml, tag, name) => new RegExp(`<${tag}\\s[^>]*${name}="([^"]*)"`).exec(xml)?.[1] ?? null;
const attrs = (xml, tag, name) => [...xml.matchAll(new RegExp(`<${tag}\\s[^>]*${name}="([^"]*)"`, 'g'))].map(m => m[1]);

/**
 * The arXiv API (docs/sources.md § arxiv), keyless: the newest submissions of one `category` (`cs.RO`) or of an arXiv
 * search `query` (`abs:"vision-language-action"`, `ti:diffusion AND cat:cs.CV`), newest submitted first, `max` a read
 * (default 100). Key the arXiv id with its version (`2610.13945v1`): a new version is a new record. `at` is the
 * version's time (`updated`; for v1 it equals `published`). arXiv asks for one request every three seconds from all of
 * a client's readers: the cadences of the monitors keep to it (docs/sources.md § arxiv).
 */
export default {
    id: 'arxiv',
    describe: 'arXiv submissions by category or search query (Atom API), each version a record; keyless',
    classes: ['arxiv.paper'],
    terms: 'arxiv',
    needs: [],
    optional: [],
    minEvery: '1h',
    // One bucket for every arXiv script (docs/sources.md § arxiv): arXiv asks for one request every three seconds from
    // all of a client's readers. The gap spaces the reads that tick in the same minute; the 20 a minute is the same
    // rule counted, for a script whose read has more requests than one.
    rate: { by: 'arxiv', limits: [{ per: '1m', max: 20 }], every: '3s' },
    params: { category: 'string?', query: 'string?', max: 'number?' },
    requests({ category, query, max = 100 }) {
        const parts = [];
        if (category) parts.push(`cat:${category}`);
        if (query) parts.push(category ? `(${query})` : query);
        if (!parts.length) throw new Error('arxiv: a category or a query');
        const q = new URLSearchParams({ search_query: parts.join(' AND '), sortBy: 'submittedDate', sortOrder: 'descending', start: '0', max_results: String(Math.min(Math.max(1, max), 500)) });
        return [{ url: `${arxivSearch.base}/api/query?${q}`, headers: { accept: 'application/atom+xml' } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const xml = bodyOf(response);
            if (!xml.includes('<feed')) throw new Error('arxiv: the answer is not an Atom feed');
            for (const entry of blocks(xml, 'entry')) {
                const link = tagText(entry, 'id') ?? '';
                const m = /arxiv\.org\/abs\/(.+?)(v\d+)?$/.exec(link);
                // An error answer is one entry whose id is the API's error page.
                if (!m) { if (/api\/errors/.test(link)) throw new Error(`arxiv: ${tagText(entry, 'summary')}`); continue; }
                const id = m[1], version = m[2] ?? 'v1';
                const updated = tagText(entry, 'updated'), published = tagText(entry, 'published');
                const title = (tagText(entry, 'title') ?? '').replace(/\s+/g, ' ');
                const authors = blocks(entry, 'author').map(a => tagText(a, 'name')).filter(Boolean);
                const primary = attr(entry, 'arxiv:primary_category', 'term');
                records.push({
                    key: `${id}${version}`,
                    class: 'arxiv.paper',
                    at: updated ?? published,
                    title: clip(`${id}${version} [${primary ?? '?'}] ${title}`, 300),
                    about: `arxiv:${id}`,
                    data: {
                        id, version: Number(version.slice(1)), title, authors: authors.slice(0, 30), authorCount: authors.length, abstract: clip(tagText(entry, 'summary'), 2000),
                        primary, categories: attrs(entry, 'category', 'term'), published, updated, comment: clip(tagText(entry, 'arxiv:comment'), 300),
                        doi: tagText(entry, 'arxiv:doi'), journal: tagText(entry, 'arxiv:journal_ref'), url: `https://arxiv.org/abs/${id}${version}`,
                    },
                });
            }
        }
        return clocked(records);
    },
};

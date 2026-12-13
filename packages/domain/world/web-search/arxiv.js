/* arXiv's query API (https://info.arxiv.org/help/api/user-manual.html): papers as an Atom feed. Keyless and free;
   arXiv asks for one call every three seconds. */
import { result, qs } from './grammar.js';
import { parseXml, descendants, kids, kid, textOf, attr } from '../xml.js';

const DATE = d => d.replace(/-/g, '').padEnd(8, '0');

export default {
    id: 'arxiv', name: 'arXiv', homepage: 'https://arxiv.org', docs: 'https://info.arxiv.org/help/api/user-manual.html',
    base: 'https://export.arxiv.org', hosts: ['export.arxiv.org'],
    credentials: [], price: null, limits: 'one call every 3 seconds (arXiv terms of use)', rate: { calls: 1, ms: 3000 },
    capabilities: {
        academic: {
            units: () => ({}),
            request(req, { base }) {
                let q = `all:${req.query}`;
                if (req.since || req.until) q += ` AND submittedDate:[${req.since ? DATE(req.since.slice(0, 10)) + '0000' : '199101010000'} TO ${req.until ? DATE(req.until.slice(0, 10)) + '0000' : '209912312359'}]`;
                return { method: 'GET', url: `${base}/api/query${qs({ search_query: q, start: 0, max_results: req.limit, sortBy: 'relevance' })}` };
            },
            parse({ text }) {
                const feed = parseXml(text);
                return {
                    results: descendants(feed, 'entry').map(e => {
                        const links = kids(e, 'link');
                        const page = links.find(l => attr(l, 'rel') === 'alternate');
                        const pdf = links.find(l => attr(l, 'title') === 'pdf');
                        return result({
                            url: page ? attr(page, 'href') : textOf(kid(e, 'id')).trim(),
                            title: textOf(kid(e, 'title')),
                            snippet: textOf(kid(e, 'summary')),
                            published: textOf(kid(e, 'published')).trim(),
                            extra: { authors: kids(e, 'author').map(a => textOf(kid(a, 'name')).trim()), pdf: pdf ? attr(pdf, 'href') : null, doi: textOf(kid(e, 'doi')).trim() || null, category: attr(kid(e, 'primary_category'), 'term') },
                        }, 'arxiv');
                    }),
                };
            },
        },
    },
};

/* Hacker News search by Algolia (https://hn.algolia.com/api): stories and comments. Keyless and free. */
import { result, qs } from './grammar.js';

export default {
    id: 'hacker-news', name: 'Hacker News (Algolia)', homepage: 'https://hn.algolia.com', docs: 'https://hn.algolia.com/api',
    base: 'https://hn.algolia.com', hosts: ['hn.algolia.com'],
    credentials: [], price: null, limits: '10,000 calls an hour per IP', rate: { calls: 10000, ms: 3600000 },
    capabilities: {
        social: {
            units: () => ({}),
            request(req, { base }) {
                const after = req.since ? Math.floor(Date.parse(req.since) / 1000) : null, before = req.until ? Math.floor(Date.parse(req.until) / 1000) : null;
                const numericFilters = [after && `created_at_i>=${after}`, before && `created_at_i<${before}`].filter(Boolean).join(',');
                return { method: 'GET', url: `${base}/api/v1/search${qs({ query: req.query, tags: 'story', hitsPerPage: req.limit, numericFilters })}` };
            },
            parse({ json }) {
                return {
                    results: (json.hits ?? []).map(h => {
                        const discussion = `https://news.ycombinator.com/item?id=${h.objectID}`;
                        return result({
                            url: h.url || discussion, title: h.title ?? h.story_title ?? '', snippet: h.story_text ?? h.comment_text ?? '', published: h.created_at,
                            extra: { discussion, points: h.points, comments: h.num_comments, author: h.author },
                        }, 'hacker-news');
                    }),
                };
            },
        },
    },
};

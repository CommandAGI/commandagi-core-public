/* GitHub code search (https://docs.github.com/en/rest/search/search#search-code): files with the matching fragment.
   It needs a token; GitHub limits it to 10 searches a minute. Free. GitHub's qualifiers (`repo:`, `language:`, `path:`)
   in the query pass through. */
import { result, qs } from './grammar.js';

const HEADERS = creds => ({ authorization: `Bearer ${creds.GITHUB_TOKEN}`, accept: 'application/vnd.github.text-match+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'CommandAGI web search' });

export default {
    id: 'github', name: 'GitHub search', homepage: 'https://github.com/search', docs: 'https://docs.github.com/en/rest/search/search',
    base: 'https://api.github.com', hosts: ['api.github.com'],
    credentials: [{ env: 'GITHUB_TOKEN', platform: 'github.TOKEN' }], price: null, limits: '10 code searches a minute per token', rate: { calls: 10, ms: 60000 },
    capabilities: {
        code: {
            units: () => ({}),
            request(req, { base, creds }) {
                return { method: 'GET', headers: HEADERS(creds), url: `${base}/search/code${qs({ q: req.query, per_page: req.limit })}` };
            },
            parse({ json }) {
                return {
                    results: (json.items ?? []).map(i => result({
                        url: i.html_url, title: `${i.repository?.full_name}/${i.path}`, snippet: (i.text_matches ?? []).map(m => m.fragment).join(' … '), content: (i.text_matches ?? []).map(m => m.fragment).join('\n…\n') || null, score: i.score,
                        extra: { repository: i.repository?.full_name, path: i.path, sha: i.sha },
                    }, 'github')),
                };
            },
        },
    },
};

/* Semantic Scholar's Graph API paper search (https://api.semanticscholar.org/api-docs/graph). Keyless calls share
   one pool for everyone and are often refused (HTTP 429); a free key gives the account its own limit. */
import { result, qs } from './grammar.js';

const FIELDS = 'title,url,abstract,year,publicationDate,authors,citationCount,externalIds,openAccessPdf,venue,tldr';

export default {
    id: 'semantic-scholar', name: 'Semantic Scholar', homepage: 'https://www.semanticscholar.org', docs: 'https://api.semanticscholar.org/api-docs/graph#tag/Paper-Data/operation/get_graph_paper_relevance_search',
    base: 'https://api.semanticscholar.org', hosts: ['api.semanticscholar.org'],
    credentials: [{ env: 'SEMANTIC_SCHOLAR_API_KEY', platform: 'semantic-scholar.API_KEY', optional: true }], price: null, limits: 'keyless: a shared pool (often 429); with a key: 1 call a second', rate: access => (access === 'byo' ? { calls: 1, ms: 1000 } : null),
    capabilities: {
        academic: {
            units: () => ({}),
            request(req, { base, creds }) {
                const year = req.since || req.until ? `${req.since ? req.since.slice(0, 4) : ''}-${req.until ? req.until.slice(0, 4) : ''}` : undefined;
                return { method: 'GET', headers: creds.SEMANTIC_SCHOLAR_API_KEY ? { 'x-api-key': creds.SEMANTIC_SCHOLAR_API_KEY } : {}, url: `${base}/graph/v1/paper/search${qs({ query: req.query, limit: req.limit, fields: FIELDS, year })}` };
            },
            parse({ json }) {
                return {
                    results: (json.data ?? []).map(p => result({
                        url: p.url ?? `https://www.semanticscholar.org/paper/${p.paperId}`,
                        title: p.title, snippet: p.tldr?.text ?? p.abstract ?? '', content: p.abstract ?? null,
                        published: p.publicationDate ?? (p.year ? `${p.year}-01-01` : null),
                        extra: { paperId: p.paperId, citations: p.citationCount, venue: p.venue, doi: p.externalIds?.DOI, arxiv: p.externalIds?.ArXiv, pdf: p.openAccessPdf?.url, authors: (p.authors ?? []).map(a => a.name) },
                    }, 'semantic-scholar')),
                };
            },
        },
    },
};

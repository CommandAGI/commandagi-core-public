/* OpenAlex works search (https://docs.openalex.org): 250M+ scholarly works. Usage is priced ($0.001 a search) inside a
   free daily budget: $0.10 without a key, $1 with one. So keyless calls cost nothing until that budget is spent. The
   abstract arrives as an inverted index (word → positions) and is put back in order here. */
import { result, qs, day, price } from './grammar.js';

export const OPENALEX_API_BASE = 'https://api.openalex.org';

const abstractOf = index => {
    if (!index) return '';
    const words = [];
    for (const [w, at] of Object.entries(index)) for (const i of at) words[i] = w;
    return words.filter(Boolean).join(' ');
};

export default {
    id: 'openalex', name: 'OpenAlex', homepage: 'https://openalex.org', docs: 'https://docs.openalex.org/api-entities/works/search-works',
    base: OPENALEX_API_BASE, hosts: ['api.openalex.org'],
    credentials: [{ env: 'OPENALEX_API_KEY', platform: 'openalex.API_KEY', optional: true }],
    price: price('openalex', { request: 1000 }, { sourceUrl: 'https://openalex.org/pricing', note: 'inside a free daily budget: $0.10 without a key, $1 with one' }),
    limits: 'the daily budget; 10 calls a second', rate: { calls: 10, ms: 1000 },
    capabilities: {
        academic: {
            units: () => ({ request: 1 }),
            request(req, { base, creds }) {
                const filter = [req.since && `from_publication_date:${day(req.since)}`, req.until && `to_publication_date:${day(req.until)}`].filter(Boolean).join(',');
                return { method: 'GET', url: `${base}/works${qs({ search: req.query, 'per-page': req.limit, filter, api_key: creds.OPENALEX_API_KEY })}` };
            },
            parse({ json }) {
                return {
                    results: (json.results ?? []).map(w => result({
                        url: w.primary_location?.landing_page_url ?? w.doi ?? w.id,
                        title: w.title ?? w.display_name,
                        snippet: abstractOf(w.abstract_inverted_index),
                        published: w.publication_date,
                        score: w.relevance_score,
                        extra: { openalex: w.id, doi: w.doi, citations: w.cited_by_count, venue: w.primary_location?.source?.display_name, pdf: w.primary_location?.pdf_url ?? w.best_oa_location?.pdf_url, authors: (w.authorships ?? []).map(a => a.author?.display_name).filter(Boolean) },
                    }, 'openalex')),
                };
            },
        },
    },
};

/* Exa (https://exa.ai/docs): a neural web index. /search with highlights (news and papers by category), /contents for
   a page's text, /answer for an answer with citations, and the Agent API (/agent/runs) for a report: a run is queued,
   polled, and answered with its text, its grounding citations and the cost it reports (costDollars.total). That figure
   is what is settled. */
import { result, price, citations, day, REPORTED } from './grammar.js';

const post = (url, key, body) => ({ method: 'POST', url, headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const reported = json => (Number.isFinite(json?.costDollars?.total) ? { units: { [REPORTED]: Math.ceil(json.costDollars.total * 1e6) } } : {});
const searchUnits = req => ({ search: 1, 'result-over-10': Math.max(0, req.limit - 10) });
/** The cheapest fixed effort ($0.025 a run), so a report's hold is the least it can cost. */
const AGENT_EFFORT = 'low';
const TERMINAL = ['completed', 'failed', 'cancelled'];

const searchOf = category => ({
    units: searchUnits,
    request: (req, { base, creds }) => post(`${base}/search`, creds.EXA_API_KEY, {
        query: req.query, type: 'auto', numResults: req.limit, contents: { highlights: true },
        ...(category ? { category } : {}),
        ...(req.domains.length ? { includeDomains: req.domains } : {}), ...(req.excludeDomains.length ? { excludeDomains: req.excludeDomains } : {}),
        ...(req.since ? { startPublishedDate: req.since } : {}), ...(req.until ? { endPublishedDate: req.until } : {}),
    }),
    parse: ({ json }) => ({
        results: (json.results ?? []).map(r => result({ url: r.url, title: r.title ?? '', snippet: (r.highlights ?? []).join(' … ') || r.summary || '', content: r.text ?? null, published: r.publishedDate, score: r.score, extra: { author: r.author, image: r.image, favicon: r.favicon } }, 'exa')),
        ...reported(json),
    }),
});

export default {
    id: 'exa', name: 'Exa', homepage: 'https://exa.ai', docs: 'https://exa.ai/docs',
    base: 'https://api.exa.ai', hosts: ['api.exa.ai'],
    credentials: [{ env: 'EXA_API_KEY', platform: 'exa.API_KEY' }],
    price: price('exa', { search: 7000, 'result-over-10': 1000, 'content-page': 1000, answer: 5000, 'agent-request': 25000, [REPORTED]: 1 }, { sourceUrl: 'https://exa.ai/docs/admin/pricing', note: 'search (auto, ≤10 results) $7/1k; each result over 10 $1/1k; contents $1/1k pages; answer $5/1k; an Agent run at effort low $0.025; a call settles at the costDollars it reports' }),
    limits: '10 queries a second', rate: { calls: 10, ms: 1000 },
    capabilities: {
        search: searchOf(null),
        news: searchOf('news'),
        academic: searchOf('research paper'),
        fetch: {
            units: () => ({ 'content-page': 1 }),
            request: (req, { base, creds }) => post(`${base}/contents`, creds.EXA_API_KEY, { urls: [req.url], text: true }),
            parse: ({ json }) => {
                const status = (json.statuses ?? [])[0];
                if (status && status.status !== 'success') throw Error(`the page could not be read (${status.error?.tag ?? status.status})`);
                return { results: (json.results ?? []).map(r => result({ url: r.url, title: r.title ?? '', content: r.text ?? null, snippet: (r.highlights ?? []).join(' … '), published: r.publishedDate }, 'exa')), ...reported(json) };
            },
        },
        answer: {
            units: () => ({ answer: 1 }),
            request: (req, { base, creds }) => post(`${base}/answer`, creds.EXA_API_KEY, { query: req.query, text: false }),
            parse: ({ json }) => ({
                results: (json.citations ?? []).map(c => result({ url: c.url, title: c.title ?? '', published: c.publishedDate, extra: { author: c.author } }, 'exa')),
                answer: { text: typeof json.answer === 'string' ? json.answer : JSON.stringify(json.answer), citations: citations(json.citations) },
                ...reported(json),
            }),
        },
        // A report from many searches (Agent API): create queues a run, the poll reads it, and the answer is the run's
        // text with its grounding citations. The hold is effort low; the settle charges what the run reports.
        research: {
            units: () => ({ 'agent-request': 1 }),
            request: (req, { base, creds }) => post(`${base}/agent/runs`, creds.EXA_API_KEY, { query: req.query, effort: AGENT_EFFORT }),
            parse: ({ json }) => ({ job: json.id }),
            poll: {
                everyMs: 4000, maxMs: 600000,
                request: (job, req, { base, creds }) => ({ method: 'GET', url: `${base}/agent/runs/${encodeURIComponent(job)}`, headers: { 'x-api-key': creds.EXA_API_KEY } }),
                parse: ({ json }) => {
                    if (!TERMINAL.includes(json.status)) return { done: false };
                    if (json.status !== 'completed') throw Error(`the run ${json.status}${json.error?.message ? `: ${json.error.message}` : ''}`);
                    const cited = citations((json.output?.grounding ?? []).flatMap(g => g.citations ?? []));
                    return {
                        done: true,
                        results: cited.map(c => result({ url: c.url, title: c.title ?? '' }, 'exa')),
                        answer: { text: json.output?.text ?? '', citations: cited },
                        ...reported(json),
                    };
                },
            },
        },
    },
};

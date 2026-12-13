/* Parallel (https://docs.parallel.ai): search for agents (ranked excerpts per page), extract (a page's full text) and
   the Task API for a report. Search in fast mode $1 per 1,000 for 10 results, each further result $1 per 1,000; extract
   $1 per 1,000 pages; a task run is one charge per run, by processor (pro $0.10). */
import { result, price, citations } from './grammar.js';

const post = (url, key, body) => ({ method: 'POST', url, headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
/** The processor for a report: exploratory web research over minutes. One charge a run, whatever it returns. */
const PROCESSOR = 'pro';
/** The result endpoint holds the call open until the run finishes; it answers 408 while the run is still active. */
const STILL_RUNNING = 408;

export default {
    id: 'parallel', name: 'Parallel', homepage: 'https://parallel.ai', docs: 'https://docs.parallel.ai',
    base: 'https://api.parallel.ai', hosts: ['api.parallel.ai'],
    credentials: [{ env: 'PARALLEL_API_KEY', platform: 'parallel.API_KEY' }],
    price: price('parallel', { search: 1000, 'result-over-10': 1000, 'extract-page': 1000, 'task-run-pro': 100000 }, { sourceUrl: 'https://parallel.ai/pricing', note: 'search mode fast; a task run on the pro processor $100 per 1,000 runs' }),
    limits: 'by plan',
    capabilities: {
        search: {
            units: req => ({ search: 1, 'result-over-10': Math.max(0, req.limit - 10) }),
            request: (req, { base, creds }) => post(`${base}/v1/search`, creds.PARALLEL_API_KEY, {
                objective: req.query, search_queries: [req.query], mode: 'fast', max_results: req.limit,
                ...(req.domains.length || req.excludeDomains.length ? { source_policy: { ...(req.domains.length ? { include_domains: req.domains } : {}), ...(req.excludeDomains.length ? { exclude_domains: req.excludeDomains } : {}) } } : {}),
            }),
            parse: ({ json }) => ({ results: (json.results ?? []).map(r => result({ url: r.url, title: r.title ?? '', snippet: (r.excerpts ?? []).join(' … '), published: r.publish_date }, 'parallel')) }),
        },
        fetch: {
            units: () => ({ 'extract-page': 1 }),
            request: (req, { base, creds }) => post(`${base}/v1/extract`, creds.PARALLEL_API_KEY, { urls: [req.url], advanced_settings: { full_content: { max_chars_per_result: 100000 } } }),
            parse: ({ json }) => {
                const err = (json.errors ?? [])[0];
                if (!(json.results ?? []).length && err) throw Error(err.content ?? err.error_type);
                return { results: (json.results ?? []).map(r => result({ url: r.url, title: r.title ?? '', snippet: (r.excerpts ?? []).join(' … '), content: r.full_content ?? null }, 'parallel')) };
            },
        },
        // A report: create a task run, then hold its result endpoint open until it completes. Its text schema returns
        // the report in content, and basis names every field's citations.
        research: {
            units: () => ({ 'task-run-pro': 1 }),
            request: (req, { base, creds }) => post(`${base}/v1/tasks/runs`, creds.PARALLEL_API_KEY, { input: req.query, processor: PROCESSOR, task_spec: { output_schema: { type: 'text' } } }),
            parse: ({ json }) => ({ job: json.run_id }),
            poll: {
                everyMs: 20000, maxMs: 600000, pendingStatus: STILL_RUNNING,
                // The wait is under the executor's request timeout, and matches the pause between polls, so the
                // call's own wait is the wall clock and not a count of instant refusals.
                request: (job, req, { base, creds }) => ({ method: 'GET', url: `${base}/v1/tasks/runs/${encodeURIComponent(job)}/result?timeout=20`, headers: { 'x-api-key': creds.PARALLEL_API_KEY } }),
                parse: ({ json }) => {
                    const out = json.output ?? {};
                    const cited = citations((out.basis ?? []).flatMap(b => b.citations ?? []));
                    const text = typeof out.content === 'string' ? out.content : JSON.stringify(out.content ?? '');
                    return {
                        done: true,
                        results: cited.map(c => result({ url: c.url, title: c.title ?? '' }, 'parallel')),
                        answer: { text, citations: cited },
                    };
                },
            },
        },
    },
};

/* xAI Grok with its search tools (https://docs.x.ai/developers/tools/): x_search reads posts on X, web_search the web;
   the model writes an answer with url citations. The answer reports what it cost (usage.cost_in_usd_ticks, 10^10
   ticks a dollar), which is what is settled. The hold is the least a short answer costs (one tool call and the
   tokens of its results); the settle charges what the answer reports. */
import { result, bearerJson, price, citations, REPORTED } from './grammar.js';

const MODEL = 'grok-4.7';
const ESTIMATE = 10000;
const call = tool => ({
    units: () => ({ [REPORTED]: ESTIMATE }),
    request: (req, { base, creds }) => bearerJson(`${base}/v1/responses`, creds.XAI_API_KEY, {
        model: MODEL,
        input: [{ role: 'user', content: tool === 'x_search' ? `Find posts on X about: ${req.query}. List the most relevant posts with their links.` : req.query }],
        tools: [{ type: tool, ...(tool === 'web_search' && (req.domains.length || req.excludeDomains.length) ? { filters: { ...(req.domains.length ? { allowed_domains: req.domains } : {}), ...(req.excludeDomains.length ? { excluded_domains: req.excludeDomains } : {}) } } : {}), ...(tool === 'x_search' && req.since ? { from_date: req.since.slice(0, 10) } : {}) }],
    }),
    parse: ({ json }) => {
        const message = (json.output ?? []).find(o => o.type === 'message');
        const parts = (message?.content ?? []).filter(c => c.type === 'output_text');
        const text = parts.map(p => p.text).join('\n');
        const cited = citations([...parts.flatMap(p => (p.annotations ?? []).filter(a => a.type === 'url_citation').map(a => ({ url: a.url }))), ...(json.citations ?? [])]);
        const ticks = json.usage?.cost_in_usd_ticks;
        return {
            results: cited.map(c => result({ url: c.url, title: c.url.includes('x.com/') ? 'post on X' : '', extra: { model: json.model } }, 'xai')),
            answer: { text, citations: cited },
            ...(Number.isFinite(ticks) ? { units: { [REPORTED]: Math.ceil(ticks / 1e4) } } : {}),
        };
    },
});

export default {
    id: 'xai', name: 'xAI Grok (X and web search)', homepage: 'https://x.ai/api', docs: 'https://docs.x.ai/developers/tools/x-search',
    base: 'https://api.x.ai', hosts: ['api.x.ai'],
    credentials: [{ env: 'XAI_API_KEY', platform: 'xai.API_KEY' }],
    price: price('xai', { [REPORTED]: 1 }, { sourceUrl: 'https://docs.x.ai/developers/pricing', note: `${MODEL} tokens ($2 in, $6 out per million) plus $5 per 1,000 tool calls; settled at the cost the answer reports` }),
    limits: 'by spend tier (Tier 0: 150 requests a second)', rate: { calls: 150, ms: 1000 },
    capabilities: { social: call('x_search'), answer: call('web_search') },
};

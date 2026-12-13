/* Cloudflare Web Search (https://developers.cloudflare.com/web-search/, open beta): one endpoint that asks Ceramic, Exa
   or Linkup through AI Gateway and answers in one shape. We ask Ceramic, its cheapest provider ($0.25 per 1,000).
   It needs the account id, an API token with Workers AI Read and AI Gateway Read, and an AI Gateway (default:
   the gateway named `default`). */
import { result, bearerJson, price, withSites } from './grammar.js';

export default {
    id: 'cloudflare-web-search', name: 'Cloudflare Web Search', homepage: 'https://developers.cloudflare.com/web-search/', docs: 'https://developers.cloudflare.com/web-search/how-to-use/',
    base: 'https://api.cloudflare.com', hosts: ['api.cloudflare.com'],
    credentials: [{ env: 'CLOUDFLARE_ACCOUNT_ID', platform: 'cloudflare.ACCOUNT_ID' }, { env: 'CLOUDFLARE_API_TOKEN', platform: 'cloudflare.API_TOKEN' }, { env: 'CLOUDFLARE_AI_GATEWAY', platform: 'cloudflare.AI_GATEWAY', optional: true }],
    price: price('cloudflare-web-search', { request: 250 }, { sourceUrl: 'https://developers.cloudflare.com/web-search/providers/', note: 'provider ceramic at its list price through AI Gateway credits, no markup' }),
    limits: 'not documented (open beta); 1 to 10 results a call', status: 'beta',
    capabilities: {
        search: {
            units: () => ({ request: 1 }),
            request: (req, { base, creds }) => bearerJson(`${base}/client/v4/accounts/${encodeURIComponent(creds.CLOUDFLARE_ACCOUNT_ID)}/ai/websearch/`, creds.CLOUDFLARE_API_TOKEN, { query: withSites(req).slice(0, 1024), provider: 'ceramic', limit: Math.min(req.limit, 10), options: { gateway: { id: creds.CLOUDFLARE_AI_GATEWAY ?? 'default' } } }),
            // The docs show the body without Cloudflare's v4 envelope; both forms are read.
            parse: ({ json }) => {
                if (json.success === false) throw Error((json.errors ?? []).map(e => e.message).join('; ') || 'refused');
                const items = json.result?.items ?? json.items ?? [];
                return { results: items.map(i => result({ url: i.url, title: i.title, snippet: i.description, published: i.publishedDate ?? i.published_date, extra: { latencyMs: (json.result?.metadata ?? json.metadata)?.latencyMs } }, 'cloudflare-web-search')) };
            },
        },
    },
};

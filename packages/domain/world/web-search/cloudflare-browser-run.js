/* Cloudflare Browser Run, formerly Browser Rendering (https://developers.cloudflare.com/browser-run/quick-actions/):
   a real browser renders a page and answers it as markdown (/markdown), or crawls a site (/crawl: a job, then its
   records). Billed by browser time: $0.09 an hour beyond the 10 included hours a month, so $0.000025 a second. The
   answer's X-Browser-Ms-Used header, or a crawl's browserSecondsUsed, gives the time used. */
import { result, bearerJson, price } from './grammar.js';

const path = (creds, action) => `/client/v4/accounts/${encodeURIComponent(creds.CLOUDFLARE_ACCOUNT_ID)}/browser-run/${action}`;
const SECONDS_PER_PAGE = 10;

export default {
    id: 'cloudflare-browser-run', name: 'Cloudflare Browser Run', homepage: 'https://developers.cloudflare.com/browser-run/', docs: 'https://developers.cloudflare.com/browser-run/quick-actions/',
    base: 'https://api.cloudflare.com', hosts: ['api.cloudflare.com'],
    credentials: [{ env: 'CLOUDFLARE_ACCOUNT_ID', platform: 'cloudflare.ACCOUNT_ID' }, { env: 'CLOUDFLARE_API_TOKEN', platform: 'cloudflare.API_TOKEN' }],
    price: price('cloudflare-browser-run', { 'browser-second': 25 }, { sourceUrl: 'https://developers.cloudflare.com/browser-run/pricing/', note: '$0.09 per browser hour (Workers Paid, beyond 10 hours a month)' }),
    limits: 'Workers Paid: 30 requests a second; Workers Free: one every 10 s, 5 crawls a day of 100 pages',
    capabilities: {
        fetch: {
            units: () => ({ 'browser-second': SECONDS_PER_PAGE }),
            request: (req, { base, creds }) => bearerJson(`${base}${path(creds, 'markdown')}`, creds.CLOUDFLARE_API_TOKEN, { url: req.url }),
            parse: ({ json, headers }, req) => {
                if (!json?.success) throw Error((json?.errors ?? []).map(e => e.message).join('; ') || 'refused');
                const ms = Number(headers?.['x-browser-ms-used']);
                return { results: [result({ url: req.url, title: /^#\s+(.+)$/m.exec(json.result)?.[1] ?? '', content: json.result }, 'cloudflare-browser-run')], ...(Number.isFinite(ms) ? { units: { 'browser-second': Math.ceil(ms / 1000) } } : {}) };
            },
        },
        crawl: {
            units: req => ({ 'browser-second': SECONDS_PER_PAGE * req.pages }),
            request: (req, { base, creds }) => bearerJson(`${base}${path(creds, 'crawl')}`, creds.CLOUDFLARE_API_TOKEN, { url: req.url, limit: req.pages, formats: ['markdown'] }),
            parse: ({ json }) => {
                if (!json?.success) throw Error((json?.errors ?? []).map(e => e.message).join('; ') || 'refused');
                return { job: json.result };
            },
            poll: {
                everyMs: 3000, maxMs: 300000,
                request: (job, req, { base, creds }) => ({ method: 'GET', url: `${base}${path(creds, 'crawl')}/${encodeURIComponent(job)}?limit=${req.pages}`, headers: { authorization: `Bearer ${creds.CLOUDFLARE_API_TOKEN}` } }),
                parse: ({ json }) => {
                    const r = json.result ?? {};
                    if (r.status === 'running') return { done: false };
                    if (r.status !== 'completed') throw Error(`crawl ${r.status}`);
                    return {
                        done: true,
                        results: (r.records ?? []).filter(x => x.status === 'completed').map(x => result({ url: x.url, title: x.metadata?.title ?? '', content: x.markdown ?? null, extra: { status: x.metadata?.status } }, 'cloudflare-browser-run')),
                        units: { 'browser-second': Math.ceil(r.browserSecondsUsed ?? 0) },
                    };
                },
            },
        },
    },
};

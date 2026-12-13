/* Jina (https://jina.ai/reader): r.jina.ai/<url> answers a page as clean text, keyless at 20 calls a minute; a key
   raises that to 500. s.jina.ai searches the web and reads the top results, and refuses a call with no key (40 a
   minute with one). Both are billed by output tokens ($0.05 per million at the 1B-token package). */
import { result, price, withSites } from './grammar.js';

/** Jina's search is the reader's sibling origin: the one base (or the reader's proxy) with its host swapped. */
const searchBase = base => base.replace(/\/\/r\.jina\.ai(?=$|\/)/, '//s.jina.ai');

export default {
    id: 'jina', name: 'Jina', homepage: 'https://jina.ai/reader', docs: 'https://jina.ai/reader',
    base: 'https://r.jina.ai', hosts: ['r.jina.ai', 's.jina.ai'],
    credentials: [{ env: 'JINA_API_KEY', platform: 'jina.API_KEY', optional: true }],
    price: price('jina', { token: 0.05 }, { sourceUrl: 'https://jina.ai/reader#pricing', note: '$50 per 1 billion tokens; keyless calls are free and rate limited' }),
    limits: 'reader: keyless 20 a minute, with a key 500; search: with a key 40 a minute (no key is refused)', rate: access => (access === 'byo' ? { calls: 500, ms: 60000 } : { calls: 20, ms: 60000 }),
    capabilities: {
        /* One site is X-Site, the header Jina documents for an in-site search; several are spelled into the query. */
        search: {
            needsKey: true,
            units: () => ({ token: 10000 }),
            request: (req, { base, creds }) => {
                const one = req.domains.length === 1 && req.excludeDomains.length === 0;
                return {
                    method: 'POST', url: `${searchBase(base)}/`,
                    headers: { authorization: `Bearer ${creds.JINA_API_KEY}`, 'content-type': 'application/json', accept: 'application/json', ...(one ? { 'x-site': `https://${req.domains[0]}` } : {}) },
                    body: JSON.stringify({ q: one ? req.query : withSites(req), num: Math.min(req.limit, 20), ...(req.country ? { gl: req.country } : {}), ...(req.language ? { hl: req.language } : {}) }),
                };
            },
            parse: ({ json }) => {
                const data = json.data ?? [];
                return {
                    results: data.map(d => result({ url: d.url, title: d.title ?? '', snippet: d.description ?? '', content: d.content ?? null }, 'jina')),
                    units: { token: data.reduce((sum, d) => sum + (Number(d.usage?.tokens) || 0), 0) },
                };
            },
        },
        fetch: {
            units: () => ({ token: 20000 }),
            request: (req, { base, creds }) => ({ method: 'GET', url: `${base}/${req.url}`, headers: { accept: 'application/json', ...(creds.JINA_API_KEY ? { authorization: `Bearer ${creds.JINA_API_KEY}` } : {}) } }),
            parse: ({ json }) => {
                const d = json.data ?? {};
                return {
                    results: [result({ url: d.url, title: d.title ?? '', snippet: d.description ?? '', content: d.content ?? null, published: d.publishedTime, extra: { warning: d.warning, httpStatus: d.httpStatus } }, 'jina')],
                    units: { token: d.usage?.tokens ?? json.meta?.usage?.tokens ?? 0 },
                };
            },
        },
    },
};

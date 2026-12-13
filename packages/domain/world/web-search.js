/* Web search: one abstraction over many context search backends (docs/search.md). Pure: no network, no clock, no
   storage. The executor (packages/runtime/adapters/web-search.js) sends what this module plans, on the local host and in
   the api worker alike, so both pick, merge and price a call the same way.

   Why it is in the ontology package: the host (.mjs) and the worker (TypeScript) must share one implementation, and
   only this package is imported by both. A provider's HTTP API is a grammar like the device protocols beside it
   (protocols/*): requests built and answers read, tested against the provider's documented examples.

   The parts:
     CAPABILITIES   what a call asks for (search, news, academic, code, social, images, video, similar, fetch, crawl,
                    answer, research)
     PROVIDERS      one grammar per provider (./web-search/providers.js): its capability table, its hosts, the
                    environment names of its keys, its price in the pass-through shape (PassthroughPrice,
                    packages/domain/core/src/passthrough-price.ts)
     validateRequest  a call in the one shape, or a refusal
     plan           which providers answer a call: the one named, else the capable and available ones in the order
                    settings prefer, then by price
     merge          several providers' results as one list: duplicates folded by canonical URL, every provider that
                    returned a result named on it (honest attribution), ranks fused
     cacheKey/cacheSeconds  the cache policy */

import { PROVIDERS } from './web-search/providers.js';
export { PROVIDERS };

/** What a call can ask for, and what it needs: a query or a URL. */
export const CAPABILITIES = Object.freeze({
    search: { needs: 'query', label: 'web pages for a query' },
    news: { needs: 'query', label: 'recent news for a query' },
    academic: { needs: 'query', label: 'papers for a query' },
    code: { needs: 'query', label: 'code and repositories for a query' },
    social: { needs: 'query', label: 'posts and discussions for a query' },
    images: { needs: 'query', label: 'images for a query' },
    video: { needs: 'query', label: 'videos for a query' },
    similar: { needs: 'url', label: 'pages like a page' },
    fetch: { needs: 'url', label: 'one page as clean text' },
    crawl: { needs: 'url', label: 'many pages of one site as clean text' },
    answer: { needs: 'query', label: 'an answer written from search results, with citations' },
    research: { needs: 'query', label: 'a long report from many searches, with citations (minutes)' },
});
export const CAPABILITY_IDS = Object.freeze(Object.keys(CAPABILITIES));
/** The capabilities a `web_search` call takes; fetch, crawl, answer and research have tools of their own. */
export const SEARCH_KINDS = Object.freeze(['search', 'news', 'academic', 'code', 'social', 'images', 'video', 'similar']);

export const LIMIT_MAX = 50, PAGES_MAX = 100, FAN_OUT_MAX = 5, QUERY_MAX = 2000;
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const DOMAIN = /^[a-z0-9.-]{1,253}$/i;

/** A refusal with a stable code a route maps to a status (docs/search.md § errors). */
export class WebSearchError extends Error {
    constructor(code, message, need) { super(message); this.name = 'WebSearchError'; this.code = code; if (need) this.need = need; }
}
const refuse = (code, message) => { throw new WebSearchError(code, message); };
/** WebSearchError codes → HTTP statuses: the host's route and the api worker's agree. */
export const ERROR_STATUS = Object.freeze({ bad_request: 400, unknown_provider: 400, provider_cannot: 409, over_cost_cap: 409, insufficient_credits: 402, member_required: 403, provider_not_configured: 503, platform_error: 502 });

export const providerById = id => PROVIDERS.find(p => p.id === id) ?? null;

/** A call in the one shape: defaults filled, everything else refused with why. */
export function validateRequest(input) {
    const r = input ?? {};
    const capability = r.capability ?? 'search';
    if (!CAPABILITIES[capability]) refuse('bad_request', `capability is one of ${CAPABILITY_IDS.join(', ')}`);
    const out = { capability };
    if (CAPABILITIES[capability].needs === 'query') {
        if (typeof r.query !== 'string' || !r.query.trim()) refuse('bad_request', `${capability} needs a query`);
        if (r.query.length > QUERY_MAX) refuse('bad_request', `a query is at most ${QUERY_MAX} characters`);
        out.query = r.query.trim();
    }
    else {
        let url;
        try { url = new URL(String(r.url ?? '')); } catch { refuse('bad_request', `${capability} needs an http(s) url`); }
        if (!/^https?:$/.test(url.protocol)) refuse('bad_request', `${capability} needs an http(s) url`);
        out.url = url.href;
    }
    const int = (k, lo, hi, dflt) => {
        const v = r[k] ?? dflt;
        if (!Number.isInteger(v) || v < lo || v > hi) refuse('bad_request', `${k} is a whole number from ${lo} to ${hi}`);
        return v;
    };
    out.limit = int('limit', 1, LIMIT_MAX, 10);
    if (capability === 'crawl') out.pages = int('pages', 1, PAGES_MAX, 10);
    for (const k of ['since', 'until'])
        if (r[k] != null) {
            if (Number.isNaN(Date.parse(r[k]))) refuse('bad_request', `${k} is an ISO date`);
            out[k] = new Date(Date.parse(r[k])).toISOString();
        }
    for (const k of ['domains', 'excludeDomains']) {
        const v = r[k] ?? [];
        if (!Array.isArray(v) || v.length > 20 || !v.every(d => typeof d === 'string' && DOMAIN.test(d))) refuse('bad_request', `${k} is a list of at most 20 domains`);
        out[k] = v.map(d => d.toLowerCase());
    }
    for (const k of ['language', 'country'])
        if (r[k] != null) {
            if (typeof r[k] !== 'string' || !/^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})?$/.test(r[k])) refuse('bad_request', `${k} is a language or country code`);
            out[k] = r[k];
        }
    if (r.provider != null) {
        if (!providerById(r.provider)) refuse('unknown_provider', `no web search provider named "${r.provider}" (web_providers lists them)`);
        out.provider = r.provider;
    }
    if (r.fanOut != null) out.fanOut = int('fanOut', 1, FAN_OUT_MAX, 1);
    return out;
}

/**
 * Why a capability's grammar cannot take this particular call, or null when it can. A grammar that reads only its own
 * pages (Wikipedia finds pages like a page only for a Wikipedia article) says so here, so the plan leaves it out and a
 * call it cannot answer is refused with the reason rather than answered with nothing.
 */
const cannotTake = (provider, req) => provider.capabilities[req.capability]?.accepts?.(req) ?? null;

/** The units one call to a provider uses, before it is made (what a hold covers) and after (what its answer says). */
export function estimateUnits(provider, req) {
    const cap = provider.capabilities[req.capability];
    return cap?.units ? cap.units(req) : {};
}

/**
 * The provider's list price of `units`, in micro-USD, rounded up to the whole micro. A unit the price does not list
 * costs nothing: the grammar names only units its price lists (a golden test holds that).
 */
export function listMicros(provider, units) {
    if (!provider.price) return 0;
    let sum = 0;
    for (const [unit, n] of Object.entries(units ?? {})) {
        const rate = provider.price.usage.find(u => u.unit === unit);
        if (rate && n > 0) sum += n * rate.micros;
    }
    return Math.ceil(Math.round(sum * 1e6) / 1e6);
}

/**
 * What the provider needs to be called: the environment names of its keys. An `optional` key raises a keyless
 * provider's limits (Jina's reader); a provider whose keys are all optional is keyless.
 */
export const credentialNames = provider => provider.credentials.filter(c => !c.optional).map(c => c.env);
export const keyless = provider => provider.credentials.every(c => c.optional);

/** The settings this module reads (packages/domain/world/settings.js `web.*`), with their defaults. */
export const WEB_SETTINGS_DEFAULTS = Object.freeze({ providers: [], exclude: [], fanOut: 1, maxCostMicros: 50000, cacheSeconds: null, searxng: null });

/** The `web.*` values of merged settings (settings.js `get`) as this module's settings object. */
export const webSettings = get => Object.fromEntries(Object.keys(WEB_SETTINGS_DEFAULTS).map(k => [k, get(`web.${k}`) ?? WEB_SETTINGS_DEFAULTS[k]]));

/**
 * How a place can call a provider. `keySource(env)` says where a key of that name is: 'byo' (the account's or this
 * computer's own), 'platform' (CommandAGI's), or null. A provider at an address the person sets (SearXNG) needs that
 * setting. Any CommandAGI key in the call makes it a platform call: the account is charged.
 */
export function accessOf(provider, { keySource, settings = {} }) {
    if (provider.setting && !settings[provider.setting]) return null;
    const required = provider.credentials.filter(c => !c.optional);
    const sources = (required.length ? required : provider.credentials).map(c => keySource(c.env));
    // A keyless provider never spends CommandAGI's optional key: the account's own key raises its limits, else none.
    if (!required.length) return sources.includes('byo') ? 'byo' : 'keyless';
    if (sources.some(s => !s)) return null;
    return sources.includes('platform') ? 'platform' : 'byo';
}

/**
 * Which providers answer a call, in order. `access(provider)` says how this place can call it: 'byo' (a key of the
 * account's own), 'platform' (CommandAGI's key: the account is charged the list price), 'keyless', or null (it cannot
 * be called here). Order: the named provider alone; else the capable, reachable, not excluded providers, those the
 * settings list first in their order, then the rest: whole-web indexes before narrow ones, then by the provider's list
 * price for the call (cheapest first; a keyless call is free), then by id. A provider whose
 * estimate is above `maxCostMicros` is left out. `fanOut` providers are asked; the rest stand by for a failure.
 */
export function plan(req, { access, settings = {} }) {
    const s = { ...WEB_SETTINGS_DEFAULTS, ...settings };
    // A capability its provider refuses without a key (Jina's search) is not offered to a place that has none: it
    // would be asked, refused, and the plan would have counted it as an answer.
    const howFor = p => {
        const h = access(p);
        return h === 'keyless' && p.capabilities[req.capability]?.needsKey ? null : h;
    };
    const needs = p => (p.capabilities[req.capability]?.needsKey ? p.credentials.map(c => c.env) : credentialNames(p));
    const row = p => {
        const how = howFor(p);
        const units = estimateUnits(p, req);
        const micros = how === 'byo' || how === 'keyless' ? 0 : listMicros(p, units);
        return { id: p.id, access: how, units, estimateMicros: micros, listMicros: listMicros(p, units) };
    };
    if (req.provider) {
        const p = providerById(req.provider);
        if (!p.capabilities[req.capability]) refuse('provider_cannot', `${p.name} does not offer ${req.capability}`);
        const why = cannotTake(p, req);
        if (why) refuse('provider_cannot', `${p.name} cannot take this call: ${why}`);
        const r = row(p);
        if (!r.access) refuse('provider_not_configured', `${p.name} needs ${needs(p).join(' and ')} (docs/search.md § keys)`);
        if (r.estimateMicros > s.maxCostMicros) refuse('over_cost_cap', `${p.name} would cost about ${r.estimateMicros} micro-USD, above web.maxCostMicros (${s.maxCostMicros})`);
        return { candidates: [r], fanOut: 1 };
    }
    const offered = PROVIDERS.filter(p => p.capabilities[req.capability] && !s.exclude.includes(p.id));
    if (!offered.length) refuse('provider_cannot', `no provider offers ${req.capability}`);
    const capable = offered.filter(p => !cannotTake(p, req));
    if (!capable.length) refuse('provider_cannot', `no provider can take this call: ${offered.map(p => `${p.name} — ${cannotTake(p, req)}`).join('; ')}`);
    const rows = capable.map(row).filter(r => r.access);
    if (!rows.length) refuse('provider_not_configured', `no provider that offers ${req.capability} can be called here: ${capable.map(p => `${p.id} needs ${needs(p).join(' and ')}`).join('; ')}`);
    const affordable = rows.filter(r => r.estimateMicros <= s.maxCostMicros);
    if (!affordable.length) refuse('over_cost_cap', `every provider of ${req.capability} costs more than web.maxCostMicros (${s.maxCostMicros} micro-USD)`);
    const preferred = id => { const i = s.providers.indexOf(id); return i === -1 ? Infinity : i; };
    // A narrow index (Wikipedia for `search`) answers a web search only when nothing that searches the whole web can.
    const narrow = id => (providerById(id).narrow ? 1 : 0);
    // Cheapest by what the call costs whoever pays: the list price, on the account's key as on CommandAGI's; nothing for a keyless call.
    const cost = r => (r.access === 'keyless' ? 0 : r.listMicros);
    affordable.sort((a, b) => preferred(a.id) - preferred(b.id) || narrow(a.id) - narrow(b.id) || cost(a) - cost(b) || a.id.localeCompare(b.id));
    return { candidates: affordable, fanOut: Math.min(req.fanOut ?? s.fanOut, affordable.length) };
}

const TRACKING = /^(utm_[a-z]+|fbclid|gclid|mc_[a-z]+|ref|ref_src|igshid|si)$/i;
/** The one form of a URL that two providers' results are compared by: no fragment, no tracking query, no www., no trailing slash. */
export function canonicalUrl(href) {
    let u;
    try { u = new URL(href); } catch { return String(href); }
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    const keep = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
    u.search = keep.length ? `?${new URLSearchParams(keep)}` : '';
    if (u.protocol === 'http:') u.protocol = 'https:';
    return u.href.replace(/\/(?=$|\?)/, '');
}

/** Reciprocal rank fusion's constant: rank 1 at one provider weighs a little more than rank 2 at two. */
const RRF_K = 60;

/**
 * Several providers' result lists as one. A page two providers returned is one result: the first provider's fields,
 * the longest content, and `sources` naming every provider with its rank there. Ordered by fused rank (Σ 1/(60 + rank)),
 * ties by first appearance. At most `limit`.
 */
export function merge(lists, limit = LIMIT_MAX) {
    const byUrl = new Map();
    let order = 0;
    for (const { provider, results } of lists)
        results.forEach((r, i) => {
            const key = canonicalUrl(r.url);
            const seen = byUrl.get(key);
            if (!seen) {
                byUrl.set(key, { ...r, sources: [{ provider, rank: i + 1 }], fused: 1 / (RRF_K + i + 1), order: order++ });
                return;
            }
            seen.sources.push({ provider, rank: i + 1 });
            seen.fused += 1 / (RRF_K + i + 1);
            if ((r.content?.length ?? 0) > (seen.content?.length ?? 0)) seen.content = r.content;
            if (!seen.snippet && r.snippet) seen.snippet = r.snippet;
            if (!seen.published && r.published) seen.published = r.published;
        });
    return [...byUrl.values()]
        .sort((a, b) => b.fused - a.fused || a.order - b.order)
        .slice(0, limit)
        .map(({ fused, order: _, ...r }) => r);
}

/** How long an answer stays fresh, by capability: news and answers age fast, a fetched page less. */
export const CACHE_SECONDS = Object.freeze({ search: 3600, news: 600, academic: 86400, code: 3600, social: 600, images: 86400, video: 86400, similar: 86400, fetch: 86400, crawl: 86400, answer: 3600, research: 86400 });

/** The cache lifetime of a call: `web.cacheSeconds` when set (0 turns the cache off), else the capability's. */
export const cacheSeconds = (req, settings = {}) => (settings.cacheSeconds ?? null) !== null ? settings.cacheSeconds : CACHE_SECONDS[req.capability];

/**
 * The cache key of one provider's answer to one call, for one account. The account is in the key so that one account
 * cannot learn from a cache hit what another asked.
 */
export function cacheKey(account, providerId, req) {
    const { provider: _, fanOut: __, ...asked } = req;
    const stable = JSON.stringify(Object.keys(asked).sort().map(k => [k, asked[k]]));
    return `web-search/v1/${account}/${providerId}/${fnv(stable)}`;
}

/** FNV-1a 64 bit as hex: a short, stable cache key, not a security hash. */
function fnv(text) {
    let h = 0xcbf29ce484222325n;
    for (const c of new TextEncoder().encode(text)) { h ^= BigInt(c); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
    return h.toString(16).padStart(16, '0');
}

/** The catalog as `web_providers` lists it: what each offers, what it needs and costs, and whether it can be called here. */
export function describeProviders(access) {
    return PROVIDERS.map(p => ({
        id: p.id, name: p.name, homepage: p.homepage, docs: p.docs,
        capabilities: Object.keys(p.capabilities),
        credentials: credentialNames(p),
        access: access ? access(p) : null,
        price: p.price,
        limits: p.limits ?? null,
        status: p.status ?? 'available',
    }));
}

/**
 * The rate a provider's own limits allow: `{ calls, ms }` — at most `calls` in any window of `ms` — or null when its
 * docs publish no figure or the figure depends on a plan this place cannot know. Grammar: `rate` is that object, or a
 * function of `access` (Jina's keyless 20 a minute against 500 with a key). A limit is about the key, so callers key
 * the limiter by account, provider and access.
 */
export const rateOf = (provider, access) => {
    const r = typeof provider.rate === 'function' ? provider.rate(access) : provider.rate;
    return r && r.calls > 0 && r.ms > 0 ? r : null;
};

/**
 * Which calls a provider's limits still allow, per key. `take(key, rate)` records a call and says it may go, or says
 * how long until it may (and records nothing). Kept in memory by each host and each worker isolate: a limit is a
 * courtesy to the provider, not a spend bound, so nothing is written to a file (docs/search.md § providers).
 */
export function rateLimiter(now = () => Date.now()) {
    const calls = new Map();
    return {
        take(key, rate) {
            if (!rate) return { ok: true, waitMs: 0 };
            const t = now();
            const seen = (calls.get(key) ?? []).filter(at => at > t - rate.ms);
            if (seen.length >= rate.calls) {
                calls.set(key, seen);
                return { ok: false, waitMs: Math.max(1, seen[0] + rate.ms - t) };
            }
            seen.push(t);
            calls.set(key, seen);
            return { ok: true, waitMs: 0 };
        },
    };
}

/** The environment name that sends a provider's calls to another origin (an egress proxy; a fake in a demo). */
export const baseUrlEnv = provider => `${provider.id.toUpperCase().replace(/-/g, '_')}_BASE_URL`;

/** The hosts a provider's file may name: what `check-web-search-hosts` allows in that file alone. */
export const providerHosts = () => Object.fromEntries(PROVIDERS.map(p => [p.id, p.hosts]));

// ── tools: one family, the same on this computer's MCP server and the platform's ─────────────────────────────────

const said = description => ({ type: 'string', description });
const common = {
    provider: said('one provider by id (web_providers lists them); omit to let the settings and the prices choose'),
    limit: { type: 'integer', minimum: 1, maximum: LIMIT_MAX, description: 'at most this many results (default 10)' },
};
const filters = {
    since: said('only pages published on or after this ISO date'),
    until: said('only pages published before this ISO date'),
    domains: { type: 'array', items: { type: 'string' }, description: 'only these domains' },
    excludeDomains: { type: 'array', items: { type: 'string' }, description: 'never these domains' },
    language: said('a language code, e.g. en'),
    country: said('a country code, e.g. us'),
    fanOut: { type: 'integer', minimum: 1, maximum: FAN_OUT_MAX, description: 'ask this many providers at once and merge their results (default: the setting web.fanOut)' },
};
const COST = 'Each provider is named on its results and in `providers`, with what it did and what it cost: charged to the account\'s credits at the provider\'s list price (held before the call), billed to the account\'s own key, or free.';
/** The MCP tools of web search. `web_search` takes every query kind; the others are their own verbs. */
export const WEB_TOOLS = Object.freeze([
    { name: 'web_search', description: `Search the web and other indexes through many providers (docs/search.md). kind: search (web pages), news, academic (papers), code, social (posts), images, video, or similar (pages like the url). ${COST}`, inputSchema: { type: 'object', properties: { query: said('what to search for (every kind but similar)'), url: said('for kind similar: the page to find pages like'), kind: { type: 'string', enum: [...SEARCH_KINDS], description: 'default search' }, ...common, ...filters }, additionalProperties: false } },
    { name: 'web_fetch', description: `Read one page as clean text (markdown where the provider gives it). ${COST}`, inputSchema: { type: 'object', properties: { url: said('the page'), ...common }, required: ['url'], additionalProperties: false } },
    { name: 'web_crawl', description: `Read many pages of one site, starting at a URL. ${COST}`, inputSchema: { type: 'object', properties: { url: said('where to start'), pages: { type: 'integer', minimum: 1, maximum: PAGES_MAX, description: 'at most this many pages (default 10)' }, ...common }, required: ['url'], additionalProperties: false } },
    { name: 'web_answer', description: `An answer written from web search results, with its citations. depth research: a long report from many searches (minutes, and it costs more). ${COST}`, inputSchema: { type: 'object', properties: { question: said('the question'), depth: { type: 'string', enum: ['answer', 'research'], description: 'default answer' }, ...common, ...filters }, required: ['question'], additionalProperties: false } },
    { name: 'web_providers', description: 'The web search providers: what each offers, the keys it needs, its price per unit (provider list price), its limits, and whether it can be called here (byo: your key, platform: CommandAGI\'s key, your credits pay; keyless: free; null: not here).', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
]);

/** A web tool's arguments as a call (validateRequest checks the rest). */
export function toolRequest(name, args = {}) {
    const { kind, question, depth, ...rest } = args;
    if (name === 'web_search') return { ...rest, capability: kind ?? 'search' };
    if (name === 'web_fetch') return { ...rest, capability: 'fetch' };
    if (name === 'web_crawl') return { ...rest, capability: 'crawl' };
    if (name === 'web_answer') return { ...rest, query: question, capability: depth === 'research' ? 'research' : 'answer' };
    throw new WebSearchError('bad_request', `unknown web tool ${name}`);
}

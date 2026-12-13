/**
 * Web search on this computer (docs/search.md). The plan, the grammars and the merge are pure
 * (packages/domain/world/web-search.js); the calls are the executor's (packages/runtime/adapters/web-search.js).
 *
 * Keys: a provider's key is read from this host's environment at call time, by the name the provider's grammar gives
 * (EXA_API_KEY, BRAVE_API_KEY …: the names a person's own keys have). A key here is the person's own (byo): the provider bills it, and nothing is held on
 * the account's credits. A key is never in settings, a file this host writes, a log line or an answer.
 *
 * When no provider can answer here and this host is signed in, the call goes to the platform (`POST /v1/web/search` on the
 * API) as the account: the platform's providers answer and the account's credits pay, held before each call.
 *
 * `<PROVIDER>_BASE_URL` in the environment sends a provider's calls to another origin (an egress proxy, or a fake in a
 * demo); SearXNG's address is the setting web.searxng.
 */
import { PROVIDERS, accessOf, describeProviders, webSettings, validateRequest, WebSearchError, baseUrlEnv, rateLimiter } from '../../domain/world/web-search.js';
import { webSearch } from '../adapters/web-search.js';

const CACHE_MAX = 500;

/** An in-memory cache with lifetimes, oldest out first: answers are reused, never written to disk. */
export function memoryCache(now = () => Date.now()) {
    const m = new Map();
    return {
        get(key) {
            const hit = m.get(key);
            if (!hit) return null;
            if (hit.until < now()) { m.delete(key); return null; }
            return hit.value;
        },
        put(key, value, seconds) {
            m.delete(key);
            m.set(key, { value, until: now() + seconds * 1000 });
            while (m.size > CACHE_MAX) m.delete(m.keys().next().value);
        },
    };
}

/**
 * `settings()` → merged settings (settings.js; the folder's chain on the host), `platform()` → { api, apiKey } of the
 * account this host is signed in as (nulls when it is not), `env` where keys are read.
 */
export function createWebSearch({ settings = async () => null, platform = async () => ({ api: null, apiKey: null }), env = process.env, fetchImpl = fetch, timeoutMs = 30000, account = 'local', cache = memoryCache(), limiter = rateLimiter() } = {}) {
    const keySource = name => (env[name] ? 'byo' : null);
    // A provider that answered 429 is left alone until its Retry-After: one host process remembers it, as the cache does.
    const cooling = new Map();
    const current = async () => {
        const merged = await settings().catch(() => null);
        return webSettings(k => merged?.get(k));
    };
    async function search(input) {
        const s = await current();
        const access = p => accessOf(p, { keySource, settings: s });
        try {
            return {
                ...(await webSearch(input, {
                    account, access, settings: s, fetch: fetchImpl, timeoutMs, cache, limiter,
                    cooldown: { get: id => cooling.get(id) ?? null, set: (id, until) => cooling.set(id, until) },
                    credentials: async p => Object.fromEntries(p.credentials.filter(c => env[c.env]).map(c => [c.env, env[c.env]])),
                    baseUrl: p => (p.setting ? s[p.setting] : env[baseUrlEnv(p)]) ?? null,
                })),
                via: 'host',
            };
        }
        catch (e) {
            if (!(e instanceof WebSearchError) || e.code !== 'provider_not_configured') throw e;
            const { api, apiKey } = await platform().catch(() => ({}));
            if (!api || !apiKey) throw e;
            validateRequest(input);
            const r = await fetchImpl(new URL('/v1/web/search', api), { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(timeoutMs * 2) });
            const body = await r.json().catch(() => ({}));
            if (!r.ok) throw Object.assign(new WebSearchError(body.code ?? (body.error === 'insufficient_credits' ? body.error : 'platform_error'), `the platform: ${body.error ?? `HTTP ${r.status}`}`), body.topUp ? { topUp: body.topUp } : {});
            return { ...body, via: 'platform' };
        }
    }
    async function providers() {
        const s = await current();
        return describeProviders(p => accessOf(p, { keySource, settings: s }));
    }
    return { search, providers, PROVIDERS };
}

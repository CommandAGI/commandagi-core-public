/**
 * The web search executor (docs/search.md): sends what packages/domain/world/web-search.js plans, to each provider's
 * HTTP API, and returns one answer. The local host (packages/runtime/local-host/web-search.mjs) and the api worker
 * (routes/web-search.ts) both call it; each gives its own way to reach keys, its cache and, in the worker, its meter.
 *
 * Money rule (the pass-through contract, docs/billing.md): a call on CommandAGI's key is charged before it is made.
 *   hold the estimate → call the provider → settle the actual units (the meter charges the larger of the two)
 *   a definitive refusal (the provider answered 4xx, or the connection was refused) → release the hold
 *   an unknown outcome (a timeout, a reset, a 5xx: the provider may have counted it) → settle the estimate
 * A call on the account's own key (byo) or a keyless provider holds nothing: the provider bills that key, or nobody.
 *
 * A failed provider is not retried. When a call fans out, the next planned provider stands in for a failed one, and
 * the answer names both: what failed, why, and what it cost.
 */
import { validateRequest, plan, providerById, merge, listMicros, cacheKey, cacheSeconds, rateOf, WebSearchError } from '../../domain/world/web-search.js';

const ERROR_TEXT_MAX = 300;
const pause = ms => new Promise(r => setTimeout(r, ms));
const PERIOD = { 1000: 'a second', 60000: 'a minute', 3600000: 'an hour' };
/** A wait as a person reads it; the provider's limit as the grammar wrote it. */
const after = ms => `${Math.max(1, Math.ceil(ms / 1000))} s`;
const limitText = rate => `${rate.calls} call${rate.calls === 1 ? '' : 's'} ${PERIOD[rate.ms] ?? `every ${rate.ms / 1000} s`}`;

/** The words of an error with every credential value cut out: a provider may echo a key back. */
function scrub(text, creds) {
    let s = String(text ?? '');
    for (const v of Object.values(creds ?? {})) if (v && String(v).length >= 6) s = s.split(String(v)).join('[key]');
    return s.length > ERROR_TEXT_MAX ? `${s.slice(0, ERROR_TEXT_MAX - 1)}…` : s;
}

/** The words of a provider's refusal, from the shapes providers use; else its body as text. */
function errorText({ json, text }) {
    const pick = [json?.errors?.[0]?.message, json?.error?.message, json?.error?.code, json?.message, typeof json?.error === 'string' ? json.error : null, typeof json?.detail === 'string' ? json.detail : json?.detail?.message];
    return pick.find(x => typeof x === 'string' && x) ?? text;
}

/** Send one request: { status, json, text } or a thrown error with `.definitive` (true: nothing reached the provider). */
async function send(fetchImpl, http, timeoutMs) {
    let res;
    try {
        res = await fetchImpl(http.url, { method: http.method ?? 'GET', headers: http.headers ?? {}, body: http.body, signal: AbortSignal.timeout(timeoutMs) });
    }
    catch (e) {
        const code = e?.cause?.code ?? e?.code;
        throw Object.assign(Error(code === 'ECONNREFUSED' ? 'connection refused' : e?.name === 'TimeoutError' ? 'no answer in time' : `no answer (${code ?? e?.name ?? 'error'})`), { definitive: code === 'ECONNREFUSED' || code === 'ENOTFOUND' });
    }
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch { /* XML, text or HTML: the grammar reads `text` */ }
    return { status: res.status, json, text, headers: Object.fromEntries(res.headers ?? []) };
}

/**
 * One web search call. `opts`:
 *   account                 whose call (the cache is per account)
 *   access(provider)        'byo' | 'platform' | 'keyless' | null: how this place can call the provider
 *   credentials(provider, access) → { ENV_NAME: value }   the key(s); never logged, never returned
 *   baseUrl(provider)       an origin that replaces the provider's own (an egress proxy; a fake in a test), or null
 *   settings                the `web.*` settings (providers, exclude, fanOut, maxCostMicros, cacheSeconds)
 *   fetch, timeoutMs        the HTTP edge
 *   cache                   { get(key) → value | null, put(key, value, seconds) } or none
 *   limiter                 rateLimiter() (domain/world/web-search.js) or none: a provider its own limits bar is not
 *                           asked, and the next planned provider stands in, as for a failure
 *   meter                   { hold({ provider, micros, units, ref }) → holdId, settle(holdId, { actualMicros, ref }),
 *                             release(holdId, reason) } — the worker's pass-through charges; none on the host
 *   ref                     the call's id, carried on every hold
 *   onAnswer(provider, access, { status, headers, text })   each answer to a request (the worker marks a refused
 *                           service account by it; docs/services.md); never given the key
 *   cooldown                { get(providerId) → epoch ms until which it asked to be left alone, set(providerId, ms) }:
 *                           a provider that answered 429 is not asked again before its Retry-After
 */
export async function webSearch(input, opts) {
    const { account = 'local', access, credentials = async () => ({}), baseUrl = () => null, settings = {}, fetch: fetchImpl = globalThis.fetch, timeoutMs = 30000, cache = null, limiter = null, meter = null, ref = `web-${Date.now().toString(36)}`, sleep = pause, onAnswer = null, cooldown = null } = opts;
    const req = validateRequest(input);
    const { candidates, fanOut } = plan(req, { access, settings });
    const ttl = cacheSeconds(req, settings);
    const queue = [...candidates];
    const done = [];
    const run = row => callProvider(row, { req, account, credentials, baseUrl, fetchImpl, timeoutMs, cache, ttl, limiter, meter, ref: `${ref}:${row.id}`, sleep, onAnswer, cooldown });
    // Ask `fanOut` providers at once; each failure lets the next planned one stand in, once.
    const lanes = Array.from({ length: fanOut }, async () => {
        while (queue.length) {
            const row = queue.shift();
            // A provider that just asked to be left alone is not asked: the next planned one stands in, and the
            // answer says why this one did not. Its request would be a guaranteed refusal.
            const until = await coolingUntil(cooldown, row.id);
            if (until > Date.now()) {
                done.push({ provider: row.id, state: 'failed', access: row.access, micros: 0, listMicros: 0, units: {}, ms: 0, error: `${providerById(row.id).name} asked to wait until ${new Date(until).toISOString()}` });
                continue;
            }
            const outcome = await run(row);
            done.push(outcome);
            if (outcome.state === 'ok' || outcome.state === 'cached') return;
        }
    });
    await Promise.all(lanes);
    // Answers arrive in any order; the plan's order decides whose fields and whose answer lead.
    const rank = id => candidates.findIndex(c => c.id === id);
    done.sort((a, b) => rank(a.provider) - rank(b.provider));
    const good = done.filter(d => d.state === 'ok' || d.state === 'cached');
    const answered = good.find(d => d.answer);
    return {
        capability: req.capability,
        ...(req.query !== undefined ? { query: req.query } : { url: req.url }),
        results: merge(good.map(d => ({ provider: d.provider, results: d.results })), req.limit),
        ...(answered ? { answer: { ...answered.answer, provider: answered.provider } } : {}),
        providers: done.map(({ results, answer, ...d }) => ({ ...d, results: results?.length ?? 0 })),
        micros: done.reduce((s, d) => s + d.micros, 0),
        ok: good.length > 0,
    };
}

async function callProvider(row, ctx) {
    const provider = providerById(row.id), cap = provider.capabilities[ctx.req.capability];
    const started = Date.now();
    const outcome = (state, fields) => ({ provider: provider.id, state, access: row.access, micros: 0, listMicros: 0, units: {}, ms: Date.now() - started, ...fields });
    const key = cacheKey(ctx.account, provider.id, ctx.req);
    let hit = null;
    if (ctx.cache && ctx.ttl > 0) {
        hit = await Promise.resolve(ctx.cache.get(key)).catch(() => null);
        if (hit && !hit.pending) return outcome('cached', { results: hit.results, answer: hit.answer, listMicros: hit.listMicros ?? 0 });
    }
    // A provider's own limits, known before the call: a slot it will not take means the next planned provider stands
    // in, exactly as for a refusal (and nothing is spent on the call it would have refused).
    const rate = ctx.limiter ? rateOf(provider, row.access) : null;
    if (rate) {
        const slot = ctx.limiter.take(`${ctx.account}:${provider.id}:${row.access}`, rate);
        if (!slot.ok) return outcome('failed', { error: `${provider.name} is at its rate limit (${limitText(rate)}); ask again in ${after(slot.waitMs)}` });
    }
    const creds = await ctx.credentials(provider, row.access);
    const base = (ctx.baseUrl(provider) ?? provider.base).replace(/\/+$/, '');
    const pc = { creds, base };
    // A job that outlived its wait is asked about again, never started twice: no request, no second hold.
    if (hit?.pending && cap.poll && hit.pending.provider === provider.id) {
        const resumed = await resumeJob(row, provider, cap, hit, outcome, ctx, pc, key);
        if (resumed) return resumed;
    }
    const charged = row.access === 'platform' && row.estimateMicros > 0 && ctx.meter;
    // Charged before use: a hold the balance cannot cover throws (402) and nothing is sent.
    const holdId = charged ? await ctx.meter.hold({ provider: provider.id, micros: row.estimateMicros, units: row.units, ref: ctx.ref }) : null;
    const settle = async (units) => {
        const list = listMicros(provider, units);
        if (!holdId) return { micros: 0, listMicros: list };
        const actual = Math.max(list, row.estimateMicros);
        const r = await ctx.meter.settle(holdId, { actualMicros: list, ref: ctx.ref });
        return { micros: r?.chargedMicros ?? actual, listMicros: list };
    };
    const release = async reason => { if (holdId) await ctx.meter.release(holdId, reason); };
    let res;
    try {
        res = await send(ctx.fetchImpl, cap.request(ctx.req, pc), ctx.timeoutMs);
    }
    catch (e) {
        if (e.definitive) {
            await release(e.message);
            return outcome('failed', { error: scrub(e.message, creds) });
        }
        return outcome('unknown', { error: `${scrub(e.message, creds)}; the provider may have counted the call`, ...(await settle(row.units)), units: row.units });
    }
    if (ctx.onAnswer) await Promise.resolve(ctx.onAnswer(provider, row.access, { status: res.status, headers: res.headers, text: res.text })).catch(() => { });
    if (res.status >= 400 && res.status < 500 && res.status !== 408) {
        if (res.status === 429) await noteCooldown(ctx.cooldown, provider.id, res.headers);
        await release(`HTTP ${res.status}`);
        return outcome('failed', { error: `${provider.name} refused (HTTP ${res.status}): ${scrub(errorText(res), creds)}` });
    }
    if (res.status >= 300) return outcome('unknown', { error: `${provider.name} answered HTTP ${res.status}; the provider may have counted the call`, ...(await settle(row.units)), units: row.units });
    let read;
    try {
        read = cap.parse(res, ctx.req, pc);
        if (read.job) read = await poll(cap, read.job, ctx, pc);
    }
    catch (e) {
        return outcome('unknown', { error: `${provider.name}'s answer could not be read: ${scrub(e.message, creds)}`, ...(await settle(row.units)), units: row.units });
    }
    if (read.pending) {
        const cost = await settle(row.units);
        // The job is kept for the next identical call: a report that takes longer than the wait is not lost, and the
        // provider is not asked to make a second one.
        if (ctx.cache && ctx.ttl > 0) await Promise.resolve(ctx.cache.put(key, { pending: { provider: provider.id, job: read.pending }, units: row.units, ...cost }, ctx.ttl)).catch(() => { });
        return outcome('unknown', { error: `${provider.name} is still working on job ${read.pending}; the next call about this continues it`, ...cost, units: row.units });
    }
    const units = read.units ?? row.units;
    const cost = await settle(units);
    const results = (read.results ?? []).slice(0, ctx.req.limit);
    if (ctx.cache && ctx.ttl > 0) await Promise.resolve(ctx.cache.put(key, { results, answer: read.answer ?? null, listMicros: cost.listMicros }, ctx.ttl)).catch(() => { });
    return outcome('ok', { results, ...(read.answer ? { answer: read.answer } : {}), units, ...cost });
}

/**
 * Continue a job an earlier call started and left unfinished (its wait ran out). Polls cost nothing, so nothing is held
 * and no request starts a second job; when the report arrives, what it cost beyond the first call's settle is charged.
 * Returns null when the job cannot be continued here, and the call asks the provider afresh.
 */
async function resumeJob(row, provider, cap, entry, outcome, ctx, pc, key) {
    let read;
    try {
        read = await poll(cap, entry.pending.job, ctx, pc);
    }
    catch (e) {
        // The job is kept: a poll that failed says nothing about the report's own progress.
        await keep(entry.pending.job, entry, ctx, key);
        return outcome('unknown', { error: `${provider.name}'s job ${entry.pending.job} could not be read: ${scrub(e.message, pc.creds)}`, units: entry.units, micros: entry.micros, listMicros: entry.listMicros });
    }
    if (read.pending) {
        await keep(read.pending, entry, ctx, key);
        return outcome('unknown', { error: `${provider.name} is still working on job ${read.pending}`, units: entry.units, micros: entry.micros, listMicros: entry.listMicros });
    }
    const units = read.units ?? entry.units ?? {};
    const list = listMicros(provider, units);
    let micros = entry.micros ?? 0;
    // The first call settled the estimate; a report that cost more than it is charged the rest, held as before.
    if (row.access === 'platform' && ctx.meter && list > micros) {
        const holdId = await ctx.meter.hold({ provider: provider.id, micros: list - micros, units, ref: ctx.ref });
        const r = await ctx.meter.settle(holdId, { actualMicros: list - micros, ref: ctx.ref });
        micros += r?.chargedMicros ?? list - micros;
    }
    const results = (read.results ?? []).slice(0, ctx.req.limit);
    if (ctx.cache && ctx.ttl > 0) await Promise.resolve(ctx.cache.put(key, { results, answer: read.answer ?? null, listMicros: list }, ctx.ttl)).catch(() => { });
    return outcome('ok', { results, ...(read.answer ? { answer: read.answer } : {}), units, micros, listMicros: list });
}

const keep = async (job, entry, ctx, key) => {
    if (ctx.cache && ctx.ttl > 0) await Promise.resolve(ctx.cache.put(key, { ...entry, pending: { provider: entry.pending.provider, job } }, ctx.ttl)).catch(() => { });
};

/** Epoch ms until which a provider asked to be left alone (0 when it did not, or nothing remembers). */
const coolingUntil = async (cooldown, providerId) => {
    if (!cooldown) return 0;
    const until = await Promise.resolve(cooldown.get(providerId)).catch(() => null);
    return typeof until === 'number' ? until : 0;
};

/** Remember a provider's Retry-After (seconds or a date; a minute when it names none): the next calls skip it. */
async function noteCooldown(cooldown, providerId, headers) {
    if (!cooldown) return;
    const raw = headers?.['retry-after'], seconds = Number(raw), at = Date.parse(raw);
    const waitMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Number.isFinite(at) ? Math.max(0, at - Date.now()) : 60000;
    await Promise.resolve(cooldown.set(providerId, Date.now() + waitMs)).catch(() => { });
}

/** A provider that answers with a job id is asked again until it is done or `maxMs` has passed. Polls cost nothing. */
async function poll(cap, job, ctx, pc) {
    const { everyMs = 2000, maxMs = 120000, pendingStatus = null } = cap.poll;
    for (let waited = 0; waited < maxMs; waited += everyMs) {
        await ctx.sleep(everyMs);
        const res = await send(ctx.fetchImpl, cap.poll.request(job, ctx.req, pc), ctx.timeoutMs);
        // A provider that holds the poll open may answer "still working" with a status rather than a body.
        if (res.status === pendingStatus) continue;
        if (res.status >= 400) throw Error(`job ${job}: HTTP ${res.status}`);
        const read = cap.poll.parse(res, ctx.req, pc);
        if (read.done) return read;
    }
    return { pending: job };
}

export { WebSearchError };

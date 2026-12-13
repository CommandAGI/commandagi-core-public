/**
 * THE SHIPPING CALLS, ONE WAY ON EVERY HOST (docs/shipping.md § the runner). A host (local-host/shipping.mjs) and the
 * api worker (routes/shipping.ts) give this module their fetch, their service accounts, a place for the accounts'
 * marks and a clock; it chooses the account (docs/services.md § choice and failover), adds the provider's credential to
 * each request, and calls the provider's operation (./usps.js, ./ups.js …). It opens no connection of its own.
 *
 *   quoteShipment   every provider that offers a quote and can rate the shipment, each through its first free
 *                   account; a read, so a provider that limits or refuses one account moves to the next. The offline
 *                   table always answers.
 *   readWith        one read (validate, track) through a provider
 *   actWith         one act (buy, void, pickup): the account is chosen, `before(account)` records the act, then the
 *                   act is sent once. It never moves to another account and is never sent again: a refusal is the
 *                   provider's answer, and a lost answer is `unknown` (AGENTS.md § autonomy).
 *
 * A shipment to or from a place no shipment goes (../shipping/destinations.js) is refused here, before any provider is
 * asked: a quote says so for every provider it would have asked, and a buy or a pickup throws with nothing sent.
 */
import { runWithAccounts, unavailableText } from '../services.js';
import { ProviderRefused, PROVIDER_IDS, destinationRefusal, international, parseWant, pickQuote, placeRefusal, validateShipment } from '../shipping.js';
import retail from './usps-retail-provider.js';
import usps from './usps.js';
import ups from './ups.js';
import fedex from './fedex.js';
import dhl from './dhl-express.js';
import easypost from './easypost.js';
import alibaba from './alibaba.js';

export const PROVIDERS = Object.freeze({ 'usps-retail': retail, usps, ups, fedex, 'dhl-express': dhl, easypost, alibaba });
for (const id of PROVIDER_IDS) if (!PROVIDERS[id]) throw Error(`shipping provider ${id} has no module`);

/** Whether a provider offers an operation: it lists it and has it. The runner asks a provider for nothing else. */
export const offers = (provider, op) => !!provider && provider.operations.includes(op) && typeof provider[op] === 'function';
/** What each provider offers, by operation, and the account fields each needs (`<service>.<FIELD>`): a listing's truth. */
export const capabilities = () => PROVIDER_IDS.map(id => {
    const p = PROVIDERS[id];
    return { id, name: p.name, carriers: p.carriers, operations: p.operations.filter(op => offers(p, op)), estimate: !!p.estimate, ...(p.service ? { service: p.service, needs: Object.fromEntries(p.operations.filter(op => offers(p, op)).map(op => [op, needsOf(p, op)])) } : {}) };
});

/**
 * The fields an operation of a provider needs, as `<service>.<FIELD>` needs (docs/services.md): its own, else its
 * quote's, else its first operation's (a provider that offers no quote, as Alibaba.com's tracking).
 */
export const needsOf = (provider, op) => (provider.needs[op] ?? provider.needs.quote ?? provider.needs[provider.operations[0]] ?? []).map(f => `${provider.service}.${f}`);
/** Which of the provider's environments an account calls: its `ENVIRONMENT` field (`test` | `production`, production when absent), or the provider's own rule. */
export const environmentOf = (provider, fields) => provider.environment ? provider.environment(fields) : fields.ENVIRONMENT === 'test' ? 'test' : 'production';

const text = body => (typeof body === 'string' ? body : JSON.stringify(body));
/** Why a provider cannot rate this shipment's parcels, or null: a parcel with no size goes only to a `sizeless` provider. */
export function sizeRefusal(provider, s) {
    const i = (s?.parcels ?? []).findIndex(p => !p.mm);
    return i < 0 || provider.sizeless ? null : `${provider.name} rates a parcel by its size: give parcels[${i}].mm`;
}
import { withTimeout } from '../source-read.js';
const b64 = s => (typeof btoa === 'function' ? btoa(s) : Buffer.from(s).toString('base64'));
/**
 * A provider bound to one account: `send(request)` makes the request with the account's credential and gives back
 * `{ status, headers, body }` (a JSON body parsed). Bearer tokens are kept in `tokens` (a Map, by account) until a
 * minute before they end. A request that cannot reach the provider throws (the caller says what that means).
 */
export function sessionFor(provider, account, { fetch, tokens = new Map(), now = () => Date.now(), timeoutMs = 30000 }) {
    const fields = account?.fields ?? {};
    const environment = environmentOf(provider, fields);
    const base = provider.base(environment);
    async function raw(req, auth) {
        const headers = { accept: 'application/json', ...(req.headers ?? {}), ...auth };
        let body;
        if (req.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(req.json); }
        else if (req.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(req.form).toString(); }
        // A file the provider takes as it is (an upload): the request names its own content type, or FormData sets it.
        else if (req.raw !== undefined) body = req.raw;
        if (req.basic) headers.authorization = `Basic ${b64(`${req.basic[0]}:${req.basic[1]}`)}`;
        const { r, got } = await withTimeout(timeoutMs, async (signal) => {
            const res = await fetch(`${base}${req.path}`, { method: req.method, headers, ...(body !== undefined ? { body } : {}), signal });
            return { r: res, got: await res.text() };
        });
        let parsed = got;
        try { parsed = got ? JSON.parse(got) : null; } catch { /* a body that is not JSON is kept as text */ }
        return { status: r.status, headers: Object.fromEntries([...r.headers].map(([k, v]) => [k.toLowerCase(), v])), body: parsed };
    }
    async function authHeader() {
        const a = provider.auth;
        if (!a) return {};
        if (a.kind === 'basic') return { authorization: `Basic ${b64(`${a.user(fields)}:${a.password(fields)}`)}` };
        const key = `${provider.id}|${account?.id}|${environment}`, held = tokens.get(key);
        if (held && held.until > now()) return { authorization: `Bearer ${held.token}` };
        const answer = await raw(a.request(fields), {});
        const { token, ttlMs } = a.parse(answer);
        tokens.set(key, { token, until: now() + Math.max(0, ttlMs - 60_000) });
        return { authorization: `Bearer ${token}` };
    }
    const answers = [];
    return {
        provider, account: account?.id ?? null, fields, environment,
        /** Every answer of this session, in order: the last refusal says what the provider thought of the account. */
        answers,
        // `auth: false` sends the request without the session's token (an operation that gets its own, as DigiKey's orders do).
        async send(req) { const a = await raw(req, req.auth === false ? {} : await authHeader()); answers.push(a); return a; },
    };
}

/** What a provider's answer to the session says of its account: the last refusal, else a success. */
const answerOf = s => [...s.answers].reverse().find(a => a.status >= 400) ?? s.answers.at(-1) ?? null;
// A 4xx says the provider refused and did nothing; a 5xx says nothing of what it did (it may have acted).
const refusalOf = e => (e instanceof ProviderRefused && e.status < 500 ? { status: e.status, reason: e.message } : null);

/**
 * Quote a shipment at every provider that can serve it now: the offline table always, each other provider through its
 * accounts (`accountsOf(service)` → Account[]). `providers` limits the providers asked. `want` (on the shipment or
 * here) chooses the quote the call answers with (`chosen`); every quote is kept (`quotes`), and every provider that
 * gave none says why (`refused`). A shipment to or from a sanctioned place asks no provider: every provider is refused
 * with the reason, and `sanctioned` names the place, its lists and their sources. → { quotes, chosen, refused, asked,
 * sanctioned? }.
 */
export async function quoteShipment(input, { accountsOf = () => [], marks, fetch, now = () => Date.now(), providers = null, want = null, tokens, onMove } = {}) {
    const s = validateShipment(input);
    const w = parseWant(want ?? s.want ?? 'cheapest');
    // A provider that offers no quote is never asked; one named in `providers` says why, with nothing sent.
    const quotes = [], refused = (providers ?? []).filter(id => PROVIDERS[id] && !offers(PROVIDERS[id], 'quote')).map(provider => ({ provider, reason: `${PROVIDERS[provider].name} offers no quote` }));
    const asked = (providers ?? PROVIDER_IDS).filter(id => PROVIDERS[id] && offers(PROVIDERS[id], 'quote') && (!w.carrier || PROVIDERS[id].carriers.includes(w.carrier) || id === w.carrier));
    const sanctioned = destinationRefusal(s);
    if (sanctioned) {
        refused.push(...asked.map(provider => ({ provider, reason: sanctioned.reason, sanctioned: true })));
        return { shipment: s, international: international(s), want: w, quotes, chosen: null, refused, asked, sanctioned };
    }
    await Promise.all(asked.map(async id => {
        const p = PROVIDERS[id];
        const ws = { ...s, ...(w.carrier && (p.carriers.includes(w.carrier) || id === w.carrier) ? { want: w } : {}) };
        const sizeless = sizeRefusal(p, s);
        if (sizeless) { refused.push({ provider: id, reason: sizeless }); return; }
        if (!p.service) {
            const r = p.quote(ws);
            quotes.push(...r.quotes);
            refused.push(...r.refused.map(x => ({ provider: id, service: x.service, reason: x.reason })));
            return;
        }
        const accounts = accountsOf(p.service) ?? [];
        if (!accounts.length) { refused.push({ provider: id, reason: `no account of ${p.service} is set (docs/shipping.md § accounts)` }); return; }
        const run = await runWithAccounts({ service: p.service, accounts, marks, needs: needsOf(p, 'quote'), now, repeatable: true, onMove, call: async account => {
            const session = sessionFor(p, account, { fetch, tokens, now });
            try { return { value: await p.quote(ws, { ...session, account: account.id }), answer: answerOf(session) }; }
            catch (e) { return { value: { error: e instanceof ProviderRefused ? e.message : `${p.name} did not answer: ${e.message}` }, answer: answerOf(session) }; }
        } });
        if (run.unavailable) { refused.push({ provider: id, reason: unavailableText(run.unavailable) }); return; }
        if (run.value.error) { refused.push({ provider: id, account: run.account.id, reason: run.value.error }); return; }
        quotes.push(...run.value.quotes);
        refused.push(...(run.value.refused ?? []).map(x => ({ provider: id, account: run.account.id, ...x })));
    }));
    const order = q => PROVIDER_IDS.indexOf(q.provider);
    quotes.sort((a, b) => order(a) - order(b) || a.cost.amount - b.cost.amount);
    return { shipment: s, international: international(s), want: w, quotes, chosen: pickQuote(quotes, w), refused, asked };
}

/** One read through `providerId` (validate, track): an idempotent call, so it moves to the next account on a refusal. */
export async function readWith(providerId, op, input, { accountsOf = () => [], marks, fetch, now = () => Date.now(), tokens, onMove, options = {} } = {}) {
    const p = PROVIDERS[providerId];
    if (!p) throw Object.assign(Error(`no shipping provider ${providerId} (${PROVIDER_IDS.join(', ')})`), { status: 400 });
    if (!offers(p, op)) throw Object.assign(Error(`${p.name} offers no ${op}`), { status: 400 });
    const run = await runWithAccounts({ service: p.service, accounts: accountsOf(p.service) ?? [], marks, needs: needsOf(p, op), now, repeatable: true, onMove, call: async account => {
        const session = sessionFor(p, account, { fetch, tokens, now });
        try { return { value: { ok: await p[op](input, { ...session, ...options, account: account.id }) }, answer: answerOf(session) }; }
        catch (e) { return { value: { error: e }, answer: answerOf(session) }; }
    } });
    if (run.unavailable) throw Object.assign(Error(unavailableText(run.unavailable)), { status: 503 });
    if (run.value.error) throw Object.assign(run.value.error, { status: run.value.error.status ?? 502, account: run.account.id });
    return { provider: providerId, account: run.account.id, ...run.value.ok };
}

/**
 * One act through `providerId` (buy, void, pickup). `before({ account, environment })` is awaited after the account is
 * chosen and before anything is sent: the caller records the act there, naming the account (and may refuse by
 * throwing). The act is made once. → { state: 'done', value, account, environment } | { state: 'refused', error,
 * status } (the provider said no: nothing happened there) | { state: 'unknown', error } (no answer that reads: it may
 * have happened). Nothing moves to another account and nothing is sent again.
 */
export async function actWith(providerId, op, input, { accountsOf = () => [], marks, fetch, now = () => Date.now(), tokens, before = async () => { }, options = {} } = {}) {
    const p = PROVIDERS[providerId];
    if (!p?.service) throw Object.assign(Error(`${providerId === 'usps-retail' ? 'usps-retail is a published price table: its quotes are estimates, never bought' : `no shipping provider ${providerId}`}`), { status: 400 });
    if (!offers(p, op)) throw Object.assign(Error(`${p.name} offers no ${op}${op === 'void' ? ' (a label not shipped is not charged; ask the carrier)' : ''}`), { status: 400 });
    const sanctioned = op === 'buy' ? destinationRefusal(input) : op === 'pickup' ? placeRefusal(input?.address, 'from') : null;
    if (sanctioned) throw Object.assign(Error(`${sanctioned.reason}; nothing was sent`), { status: 451, sanctioned });
    const sizeless = op === 'buy' ? sizeRefusal(p, input) : null;
    if (sizeless) throw Object.assign(Error(`${sizeless}; nothing was sent`), { status: 400 });
    let out = null;
    const run = await runWithAccounts({ service: p.service, accounts: accountsOf(p.service) ?? [], marks, needs: needsOf(p, op), now, repeatable: false, call: async account => {
        const session = sessionFor(p, account, { fetch, tokens, now });
        await before({ account: account.id, environment: session.environment });
        try { out = { state: 'done', value: await p[op](input, { ...session, ...options, account: account.id }), account: account.id, environment: session.environment }; }
        catch (e) {
            const refusal = refusalOf(e) ?? (e.status && e.status < 500 && !session.answers.length ? { status: e.status, reason: e.message } : null);
            out = refusal ? { state: 'refused', error: refusal.reason, status: refusal.status, account: account.id, environment: session.environment } : { state: 'unknown', error: e.message, account: account.id, environment: session.environment };
        }
        return { value: out, answer: answerOf(session) };
    } });
    if (run.unavailable) throw Object.assign(Error(`${unavailableText(run.unavailable)}; nothing was sent`), { status: 503 });
    return out;
}

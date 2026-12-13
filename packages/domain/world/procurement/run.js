/**
 * THE SUPPLIER CALLS, ONE WAY ON EVERY HOST (docs/procurement.md § the runner). The api worker (data/procurement.ts)
 * and a host give this module their fetch, their service accounts, a place for the accounts' marks and a clock; it
 * chooses the account (docs/services.md § choice and failover), adds the supplier's credential to each request (the
 * shipping runner's session, ../shipping/run.js `sessionFor`), and calls the supplier's operation. It opens no
 * connection of its own.
 *
 *   quoteNeeds   every supplier that can quote each need, each through its first free account; a read, so a supplier
 *                that limits or refuses one account moves to the next. A supplier with no account set says so.
 *   readOrder    one status read of an order at its supplier (a read: it moves on a refusal)
 *   placeOrder   one order: the account is chosen, `before(account)` records it, then it is sent once. It never moves
 *                to another account and is never sent again: a refusal is the supplier's answer, a lost answer is
 *                `unknown` (AGENTS.md § autonomy, safety and authority).
 *   cancelOrder  one cancel, the same way: an act, sent once.
 *
 * A BUYER supplier (`buyer`: Alibaba.com) is called as the paying owner's own connected account: the caller gives
 * `connectionOf(service)` → { id, accessToken } | { refused } | null for a quote, and the order's own `connection` for
 * every later read and act. Without one nothing is sent, and the runner never falls back to a platform account or to
 * another buyer's connection. The app's service account still signs (and a read may move between app accounts on a
 * 429, as any read does); the buyer's token never moves.
 */
import { runWithAccounts, unavailableText } from '../services.js';
import { ProviderRefused } from '../shipping.js';
import { sessionFor } from '../shipping/run.js';
import { quoteOf } from '../procurement.js';
import digikey from './digikey.js';
import mouser from './mouser.js';
import pcbway from './pcbway.js';
import makepartsnow from './makepartsnow.js';
import alibaba from './alibaba.js';

/**
 * The suppliers, by service: each module says which needs it quotes and what each operation needs. A supplier whose
 * request shapes are not public (JLCPCB, Craftcloud) has no module: docs/procurement.md § the survey says why.
 */
export const SUPPLIERS = Object.freeze({ digikey, mouser, pcbway, makepartsnow, alibaba });

/**
 * How a part from `venue` is fulfilled: `agent` only where this runner can place the order with the platform's own
 * account (docs/stores.md § 1). A buyer supplier (Alibaba.com) orders only as the buyer's own connected account, so a
 * relisted store of it stays a seller checkout.
 */
export const partCheckout = (venue) => {
    const s = SUPPLIERS[venue];
    return s?.order && s.kinds.includes('part') && !s.buyer ? 'agent' : 'seller';
};

/** The fields an operation needs, as `<service>.<FIELD>` (docs/services.md). */
export const needsOf = (s, op) => (s.needs[op] ?? s.needs.quote ?? []).map((f) => `${s.service}.${f}`);

/**
 * A supplier that replaces a credential field each time it is used (DigiKey's refresh token) names it in `rotates`.
 * The account's binding or secret is only the first value of that field; the newest is kept by `keeper`:
 *   get(account, field) → { value, basis } | null     set(account, field, { value, basis }) → resolves once it is durable
 * `basis` is the hash of the binding the value descends from. A person who consents again puts a new value in the
 * binding, its hash is not the basis, and the binding wins again. A write that fails leaves the newest value in
 * `pending` (this process) so the next call still has it.
 */
const pending = new Map();
const sha = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The shipping runner's session for a supplier account, with the supplier's own headers on every request. */
async function sessionOf(s, account, opts) {
    const keeper = opts.keeper ?? null;
    const bases = {};
    let fields = account.fields ?? {};
    for (const f of s.rotates ?? []) {
        if (!fields[f]) continue;
        bases[f] = await sha(fields[f]);
        const kept = pending.get(`${s.service}|${account.id}|${f}`) ?? (keeper ? await keeper.get(account.id, f) : null);
        if (kept && kept.basis === bases[f]) fields = { ...fields, [f]: kept.value };
    }
    const base = sessionFor(s, { ...account, fields }, opts);
    const keep = keeper && Object.keys(bases).length
        ? async (field, value) => {
            const key = `${s.service}|${account.id}|${field}`, record = { value, basis: bases[field] };
            pending.set(key, record);
            try { await keeper.set(account.id, field, record).catch(() => keeper.set(account.id, field, record)); }
            catch (e) { throw Object.assign(Error(`${field} of ${account.id} was not written: ${e.message}`), { cause: e }); }
            pending.delete(key);
        }
        : null;
    const session = { ...base, keep };
    if (!s.headers) return session;
    const send = session.send;
    return { ...session, send: (req) => send({ ...req, headers: { ...s.headers(session.fields), ...(req.headers ?? {}) } }) };
}

const answerOf = (session) => [...session.answers].reverse().find((a) => a.status >= 400) ?? session.answers.at(-1) ?? null;

/**
 * Quote every need at every supplier that takes its kind (`suppliers` limits them). `files(path)` gives a board's or a
 * print's bytes (a Uint8Array) for the suppliers that price an uploaded file. → { quotes, refusals: [{ service, need?,
 * account?, reason }] }. Nothing is invented: a supplier that gives no price for a need gives a refusal with its words.
 */
export async function quoteNeeds(needs, { accountsOf = () => [], marks, fetch, now = () => Date.now(), tokens, keeper, files = async () => null, suppliers = null, shipTo = null, onMove, connectionOf = async () => null, owner = 'the paying account' } = {}) {
    const quotes = [];
    const refusals = [];
    const asked = Object.values(SUPPLIERS).filter((s) => !suppliers || suppliers.includes(s.service));
    await Promise.all(asked.map(async (s) => {
        const mine = needs.filter((n) => s.kinds.includes(n.kind) && (!s.takes || s.takes(n)));
        if (!mine.length) return;
        let connection = null;
        if (s.buyer) {
            const c = await connectionOf(s.service);
            if (!c?.accessToken) {
                const reason = c?.refused ?? `no ${s.service} buyer account is connected for ${owner}`;
                refusals.push(...mine.map((n) => ({ service: s.service, need: n.id, reason: `${reason}; nothing was sent` })));
                return;
            }
            connection = c;
        }
        const accounts = s.needs.quote?.length ? accountsOf(s.service) ?? [] : [{ id: `${s.service}/public`, service: s.service, fields: {}, enabled: true, priority: 0, purposes: [] }];
        if (!accounts.length) {
            refusals.push(...mine.map((n) => ({ service: s.service, need: n.id, reason: `no account of ${s.service} is set (${s.access})` })));
            return;
        }
        const run = await runWithAccounts({
            service: s.service, accounts, marks, needs: needsOf(s, 'quote'), now, repeatable: true, onMove,
            call: async (account) => {
                const session = await sessionOf(s, account, { fetch, tokens, now, keeper });
                const got = [], said = [];
                for (const n of mine) {
                    try {
                        const r = await s.quote(n, { ...session, account: account.id, files, now, shipTo, connection });
                        if (r) got.push(...(Array.isArray(r) ? r : [r]).map((q) => quoteOf({ ...q, service: s.service, ...(s.storefront ? { storefront: s.storefront } : {}), ...(connection ? { connection: connection.id } : {}), need: n.id, qty: q.qty ?? n.qty, account: account.id, readAt: q.readAt ?? new Date(now()).toISOString() })));
                    } catch (e) {
                        said.push({ need: n.id, reason: e instanceof ProviderRefused ? e.message : `${s.name} did not answer: ${e.message}` });
                        // A refusal of the account itself (401, 403, 429) ends this account's turn: the runner moves.
                        if (e instanceof ProviderRefused && [401, 402, 403, 429].includes(e.status)) break;
                    }
                }
                return { value: { got, said }, answer: answerOf(session) };
            },
        });
        if (run.unavailable) { refusals.push(...mine.map((n) => ({ service: s.service, need: n.id, reason: unavailableText(run.unavailable) }))); return; }
        quotes.push(...run.value.got);
        refusals.push(...run.value.said.map((r) => ({ service: s.service, account: run.account.id, ...r })));
    }));
    return { quotes, refusals };
}

/**
 * A buyer supplier's call needs the order's own connection; without it, a refusal that names reconnecting (nothing is
 * sent, the order's state is not touched).
 */
function buyerRefusal(s, connection) {
    if (!s.buyer || connection?.accessToken) return null;
    return Object.assign(Error(`the ${s.name} buyer account this order was placed with${connection?.id ? ` (${connection.id})` : ''} is not connected any more: the buyer reconnects it; nothing was sent`), { status: 409, code: 'reconnect' });
}

/** One status read of an order at its supplier: { state, tracking?, detail }. */
export async function readOrder(service, order, { accountsOf = () => [], marks, fetch, now = () => Date.now(), tokens, keeper, account = null, connection = null } = {}) {
    const s = SUPPLIERS[service];
    if (!s?.status) throw Object.assign(Error(`${s?.name ?? service} has no order status door`), { status: 400 });
    const gone = buyerRefusal(s, connection);
    if (gone) throw gone;
    const accounts = (accountsOf(s.service) ?? []).filter((a) => !account || a.id === account);
    const run = await runWithAccounts({
        service: s.service, accounts, marks, needs: needsOf(s, 'status'), now, repeatable: true,
        call: async (a) => {
            const session = await sessionOf(s, a, { fetch, tokens, now, keeper });
            try { return { value: { ok: await s.status(order, { ...session, account: a.id, now, connection }) }, answer: answerOf(session) }; }
            catch (e) { return { value: { error: e }, answer: answerOf(session) }; }
        },
    });
    if (run.unavailable) throw Object.assign(Error(unavailableText(run.unavailable)), { status: 503 });
    if (run.value.error) throw Object.assign(run.value.error, { status: run.value.error.status ?? 502 });
    return run.value.ok;
}

/**
 * Place one order (`order`: { lines: [{ need, sku, qty, quote }], shipTo, reference, files }) at `service`, once.
 * `keeper` keeps a field a supplier replaces on each use (`rotates`, above).
 * `before({ account, environment })` is awaited after the account is chosen and before anything is sent: the caller
 * records the order there (and may refuse by throwing). → { state: 'submitted', value, account } | { state:
 * 'refused', error, status, account } | { state: 'unknown', error, account }. A supplier whose door is a link never
 * reaches here: it is refused by name.
 */
export async function placeOrder(service, order, { accountsOf = () => [], marks, fetch, now = () => Date.now(), tokens, keeper, files = async () => null, before = async () => {}, account = null, connection = null } = {}) {
    const s = SUPPLIERS[service];
    if (!s) throw Object.assign(Error(`no supplier ${service} (${Object.keys(SUPPLIERS).join(', ')})`), { status: 400 });
    if (!s.order) throw Object.assign(Error(`${s.name} takes no order by API: ${s.access}`), { status: 400 });
    const gone = buyerRefusal(s, connection);
    if (gone) throw gone;
    let out = null;
    const accounts = (accountsOf(s.service) ?? []).filter((a) => !account || a.id === account);
    const run = await runWithAccounts({
        service: s.service, accounts, marks, needs: needsOf(s, 'order'), now, repeatable: false,
        call: async (a) => {
            const session = await sessionOf(s, a, { fetch, tokens, now, keeper });
            await before({ account: a.id, environment: session.environment });
            try { out = { state: 'submitted', value: await s.order(order, { ...session, account: a.id, files, now, connection }), account: a.id, environment: session.environment }; }
            catch (e) {
                // A 4xx refusal with an answer read means the supplier did nothing; anything else may have placed it.
                const refused = e instanceof ProviderRefused && e.status < 500;
                out = refused ? { state: 'refused', error: e.message, status: e.status, account: a.id, environment: session.environment } : { state: 'unknown', error: e.message, account: a.id, environment: session.environment };
            }
            return { value: out, answer: answerOf(session) };
        },
    });
    if (run.unavailable) throw Object.assign(Error(`${unavailableText(run.unavailable)}; nothing was sent`), { status: 503 });
    return out;
}

/**
 * Cancel one order at its supplier, once, through the account it was placed with (and, for a buyer supplier, its own
 * connection). `before()` records the act first. → { state: 'cancelled' } | { state: 'refused', error, status } |
 * { state: 'unknown', error }: as an order, a 4xx answered means nothing happened, anything else may have.
 */
export async function cancelOrder(service, order, { accountsOf = () => [], marks, fetch, now = () => Date.now(), tokens, keeper, before = async () => {}, account = null, connection = null } = {}) {
    const s = SUPPLIERS[service];
    if (!s?.cancel) throw Object.assign(Error(`${s?.name ?? service} has no cancel door`), { status: 400 });
    const gone = buyerRefusal(s, connection);
    if (gone) throw gone;
    let out = null;
    const accounts = (accountsOf(s.service) ?? []).filter((a) => !account || a.id === account);
    const run = await runWithAccounts({
        service: s.service, accounts, marks, needs: needsOf(s, 'cancel'), now, repeatable: false,
        call: async (a) => {
            const session = await sessionOf(s, a, { fetch, tokens, now, keeper });
            await before({ account: a.id });
            try { out = { ...(await s.cancel(order, { ...session, account: a.id, now, connection })), account: a.id }; }
            catch (e) { out = e instanceof ProviderRefused && e.status < 500 ? { state: 'refused', error: e.message, status: e.status, account: a.id } : { state: 'unknown', error: e.message, account: a.id }; }
            return { value: out, answer: answerOf(session) };
        },
    });
    if (run.unavailable) throw Object.assign(Error(`${unavailableText(run.unavailable)}; nothing was sent`), { status: 503 });
    return out;
}

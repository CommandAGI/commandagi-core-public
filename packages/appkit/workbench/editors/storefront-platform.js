/**
 * What a storefront's profile asks the platform (editors/storefront.js), kept apart from its drawing so each rule is
 * tested alone (tests/workbench/storefront-platform.test.mjs):
 *
 *   storesPath      the stores a holder lists by venue or tag: one page of `GET /me/files/storefronts` (the index; no
 *                   file is read)
 *   itemPath        what the platform holds of one item of the store: `GET /suppliers/<address>/items/<id>`
 *   observed        that answer as figures: each with the time it was read and how fresh it is. Never called live.
 *   quoted          an `agent` quote's answer as figures: the seller's price now and what CommandAGI holds it at. A
 *                   sandbox quote and a store with the seller's own checkout give none: only a real quote is live.
 *   focusReader     one read for the offer in focus: it waits until the focus rests, reads once, and keeps the answer
 *                   for a while, so moving along the cards asks nothing and coming back asks nothing again.
 *
 * Pure but for the reader's timer: no DOM, no fetch of its own (the surface gives it the platform's door).
 */

/** The account a file's address names (`cloud://home/<account>/…`), or null for a file in no cloud home. */
export const holderOf = address => /^cloud:\/\/home\/([^/]+)\//.exec(String(address ?? ''))?.[1] ?? null;

/** One page of the stores `holder` lists: by `venue`, by `tag`, after the previous page's `next`. */
export function storesPath({ holder, venue = null, tag = null, after = null, limit = 50 }) {
    const q = new URLSearchParams({ holder });
    if (venue)
        q.set('venue', venue);
    if (tag)
        q.set('tag', tag);
    if (after)
        q.set('after', after);
    q.set('limit', String(limit));
    return `/me/files/storefronts?${q}`;
}

/** What the platform holds of item `id` of the storefront at `address`. */
export const itemPath = (address, id) => `/suppliers/${encodeURIComponent(address)}/items/${encodeURIComponent(id)}`;

const FRESHNESS = ['fresh', 'stale', 'unknown'];

/**
 * The item route's answer as figures: `{ figures: [{ kind: 'price' | 'stock' | 'lead', value, at }], freshness,
 * quote }`. `at` is when the platform read the figure (ms); `freshness` is the route's own word, `unknown` when it
 * names none; `quote` is the route to ask for an `agent` quote, or null (the seller's own checkout, or no profile).
 */
export function observed(answer) {
    const latest = answer?.latest && typeof answer.latest === 'object' ? answer.latest : {}, figures = [];
    const price = latest['price.observed'], stock = latest['inventory.observed'];
    if (price?.price)
        figures.push({ kind: 'price', value: `${price.price.amount} ${String(price.price.currency ?? '').toUpperCase()}`.trim(), at: price.observedAt ?? null });
    if (stock?.inventory)
        figures.push({ kind: 'stock', value: `${stock.inventory.quantity} ${stock.inventory.unit ?? ''}`.trim(), at: stock.observedAt ?? null });
    const lead = Object.values(latest).find(o => Number.isFinite(o?.leadTimeDays));
    if (lead)
        figures.push({ kind: 'lead', value: String(lead.leadTimeDays), at: lead.observedAt ?? null });
    const quote = answer?.purchase?.checkout === 'agent' && typeof answer.purchase.quote === 'string' && answer.purchase.quote.startsWith('/') ? answer.purchase.quote : null;
    return { figures, freshness: FRESHNESS.includes(answer?.freshness) ? answer.freshness : 'unknown', quote };
}

const dollars = cents => (cents / 100).toFixed(2);

/**
 * An `agent` quote's answer as live figures: `[{ kind: 'unit' | 'held' | 'stock', value }]`, or null when the answer
 * is no live quote: the seller's own checkout (a last price seen is not live), a sandbox quote (it buys nothing), or
 * an answer with no price.
 */
export function quoted(answer) {
    const q = answer?.quote;
    if (answer?.checkout !== 'agent' || !q || !Number.isFinite(q.unitCents))
        return null;
    if (answer.sandbox === true || q.sandbox === true || answer.priceProtection?.basis === 'sandbox')
        return null;
    const currency = q.currency ?? 'USD', figures = [{ kind: 'unit', value: `${dollars(q.unitCents)} ${currency}` }];
    if (Number.isFinite(answer.totalCents))
        figures.push({ kind: 'held', value: `${dollars(answer.totalCents)} ${currency}` });
    if (Number.isFinite(q.stock))
        figures.push({ kind: 'stock', value: String(q.stock) });
    return figures;
}

/**
 * One read for the thing in focus. `focus(key, read, done)`: after `wait` ms with no other focus, `read()` runs once
 * and `done(answer)` is called; an answer younger than `keep` ms is given at once and nothing is read. A focus on a key
 * whose read is on its way starts no second read: the answer goes to the newest `done` of that key. A focus that moved
 * on before its read came back gets no `done`. A `read` that throws answers null, and null is not kept (the next focus
 * reads again). `stop()` drops the waiting read and the focus.
 */
export function focusReader({ wait = 600, keep = 5 * 60_000, now = () => Date.now(), later = (f, ms) => setTimeout(f, ms), cancel = id => clearTimeout(id) } = {}) {
    const kept = new Map(), flying = new Set();
    let waiting = null, current = null;
    const drop = () => {
        if (waiting !== null)
            cancel(waiting);
        waiting = null;
    };
    return {
        focus(key, read, done) {
            drop();
            current = { key, done };
            const had = kept.get(key);
            if (had && now() - had.at < keep)
                return done(had.answer);
            if (flying.has(key))
                return;
            waiting = later(async () => {
                waiting = null;
                flying.add(key);
                const answer = await Promise.resolve().then(read).catch(() => null);
                flying.delete(key);
                if (answer !== null && answer !== undefined)
                    kept.set(key, { answer, at: now() });
                if (current?.key === key)
                    current.done(answer ?? null);
            }, wait);
        },
        stop() {
            drop();
            current = null;
        },
    };
}

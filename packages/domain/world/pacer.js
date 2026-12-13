/**
 * The pacer of a rate bucket (docs/scripts.md § the pacer), pure. One service account is shared by many monitors: an
 * adapter declares the limits of an account of the service it reads with (`rate: { by: '<service>', limits: [{ per:
 * '1s' | '1m' | '1h' | '1d', max }] }`; an account's own declared limits come first, `limitsOf`), and every read with
 * that account takes from one bucket. A keyless source names a word instead (`by: 'crossref'`). The api worker keeps
 * a bucket per account in a Durable Object; a host keeps its own in memory. Both call `admit`.
 *
 * The bucket is a sliding log: the times of the requests in the longest window. A read of n requests is admitted when,
 * for each limit, the requests in its window plus n are at most `max`. A refused caller waits in line: while an older
 * caller waits, a newer one is refused even when there is room, so two monitors on a full bucket take turns instead of
 * the first one to tick always winning. A waiter that does not come back within `holdMs` leaves the line.
 *
 * A publisher that asks for a gap between requests instead of a count (`rate.every`: arXiv's one request every three
 * seconds, GDELT's every five) is spaced: the bucket reserves the read's slots one `every` after the last request it
 * admitted, and answers `sendInMs` when the read must wait for its own slot. The read then happens, later; it is not
 * refused, because a burst of monitors that tick in the same minute would otherwise starve the ones at the back of it.
 * A slot further than `SLOT_WAIT_MS` is not reserved: that read is paced and reads at its next tick.
 */
export const PER_MS = Object.freeze({ '1s': 1000, '1m': 60000, '1h': 3600000, '1d': 86400000 });
/**
 * A read waits for its own slot (a publisher's gap) at most this long. A slot further off is not taken: the read is
 * paced instead, so a burst too big for one tick does not spend the read's ten-minute deadline asleep, and no slot is
 * reserved for a read that will not come.
 */
export const SLOT_WAIT_MS = 5 * 60000;
const EVERY_MS = Object.freeze({ ms: 1, s: 1000, m: 60000, h: 3600000 });
/** A declared gap as milliseconds (`'3s'`, `'5s'`, `'500ms'`), or null when it is not one. */
export function everyMsOf(every) {
    if (every === undefined) return null;
    const m = /^(\d+)(ms|s|m|h)$/.exec(String(every));
    return m ? Number(m[1]) * EVERY_MS[m[2]] : null;
}

/** Why a declared rate is not one (null when it is). */
export function rateProblem(rate) {
    if (rate === undefined) return null;
    if (!rate || typeof rate !== 'object') return 'rate is { by, limits } or { by, every }';
    if (typeof rate.by !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(rate.by)) return 'rate.by names what the bucket is per (the service whose account reads, or a word)';
    if (rate.every !== undefined && !everyMsOf(rate.every)) return `a rate's every is a gap such as "3s", not ${JSON.stringify(rate.every)}`;
    if (rate.limits === undefined ? rate.every === undefined : !Array.isArray(rate.limits) || !rate.limits.length)
        return 'rate.limits is a list of { per, max }, or rate.every is a gap between requests';
    for (const l of rate.limits ?? []) {
        if (!Object.hasOwn(PER_MS, l?.per)) return `a rate's per is ${Object.keys(PER_MS).join(', ')}, not ${JSON.stringify(l?.per)}`;
        if (!Number.isSafeInteger(l.max) || l.max < 1) return 'a rate\'s max is a whole number ≥ 1';
    }
    return null;
}

/**
 * The bucket an adapter's reads take from, shared by every script: one per service account when `rate.by` names the
 * service of the account that reads (`account:alpaca/paper`), else one per word (`key:crossref`, a keyless source).
 */
export const bucketOf = (adapter, account = null) =>
    !adapter?.rate ? null : account && account.service === adapter.rate.by ? `account:${account.id}` : `key:${adapter.rate.by}`;

/** The limits of a read's bucket: the account's own when its declaration gives any, else the adapter's. */
export const limitsOf = (adapter, account = null) =>
    account && account.service === adapter?.rate?.by && account.limits?.length ? account.limits : (adapter?.rate?.limits ?? []);

export const emptyBucket = () => ({ log: [], waiting: {} });

/**
 * Admit a read of `n` requests by `caller` at `now` (ms), or refuse it.
 * → { ok: true, state, sendInMs? } (the read's first request goes `sendInMs` from now, its slot after the last one)
 *   | { ok: false, state, waitMs } (the read is paced: the bucket is full, or its slot is further off than maxSendMs)
 *   | { ok: false, state, never: '<why>' } (n over a limit: no wait helps)
 */
export function admit(state, { limits, n = 1, caller, now, holdMs = 10 * 60000, everyMs = 0, maxSendMs = SLOT_WAIT_MS, guardMs = 0 }) {
    for (const l of limits)
        if (n > l.max) return { ok: false, state: state ?? emptyBucket(), never: `a read of ${n} requests is more than the key allows (${l.max} a ${l.per})` };
    // `guardMs` widens each window: a request is counted when it is taken and arrives a little later, so a send delayed by
    // up to guardMs (a busy event loop, the network) still arrives inside a window the publisher counts as the bucket did.
    const windowOf = l => PER_MS[l.per] + guardMs;
    const longest = Math.max(limits.length ? Math.max(...limits.map(windowOf)) : 0, everyMs > 0 ? everyMs + guardMs : 0);
    const log = (state?.log ?? []).filter(t => t > now - longest);
    const waiting = Object.fromEntries(Object.entries(state?.waiting ?? {}).filter(([, w]) => w.until > now));
    const mine = waiting[caller];
    // The requests of the callers that waited longer are kept for them.
    const kept = Object.entries(waiting).filter(([c, w]) => c !== caller && (!mine || w.since < mine.since)).reduce((s, [, w]) => s + w.n, 0);
    let waitMs = 0;
    for (const l of limits) {
        const inWindow = log.filter(t => t > now - windowOf(l));
        const over = inWindow.length + n + kept - l.max;
        if (over > 0) waitMs = Math.max(waitMs, over <= inWindow.length ? inWindow[over - 1] + windowOf(l) - now : windowOf(l));
    }
    if (waitMs > 0) {
        waiting[caller] = { since: mine?.since ?? now, until: now + holdMs, n };
        return { ok: false, state: { log, waiting }, waitMs: Math.max(waitMs, 1) };
    }
    delete waiting[caller];
    // The read's slots: one `every` apart, the first after the last request the bucket has admitted (a reserved slot
    // is in the log, so the next read queues behind it).
    // A gap is widened by the guard as a window is: a send held back up to guardMs still arrives a whole gap after the
    // one before it (slots exactly 5 s apart reached GDELT 4.8 s apart, and it answered 429).
    const gap = everyMs > 0 ? everyMs + guardMs : 0;
    const last = log.length ? Math.max(...log) : -Infinity;
    const at = Math.max(now, last + gap);
    // A slot past what the read may wait for is not taken: the read takes nothing and comes back at its next tick.
    if (at - now > maxSendMs) return { ok: false, state: { log, waiting }, waitMs: Math.max(1, at - now) };
    for (let i = 0; i < n; i++) log.push(at + i * gap);
    return { ok: true, state: { log, waiting }, ...(at > now ? { sendInMs: at - now } : {}) };
}

/**
 * A source's spend (docs/scripts.md § the pacer, § approaches): a `vm` or `android-vm` read launches a machine that
 * bills by the minute, so its source declares `maxCostPerDay` (USD) and every charge it makes is taken from a sliding
 * day. A charge is taken before the money is spent: a launch takes the machine's price for its first minutes, and a
 * machine kept warm takes the minutes it was kept before the next read uses it. A charge the day cannot take is
 * refused with the time the oldest charges leave the window; then the machine is not launched (or is released).
 *
 * → { ok: true, state, spentUsd } | { ok: false, state, spentUsd, waitMs } | { ok: false, state, never } (one charge
 *   over the whole budget: no wait helps)
 */
export const SPEND_WINDOW_MS = PER_MS['1d'];
export const emptySpend = () => ({ charges: [] });
export function admitSpend(state, { maxPerDay, usd, now, why = 'launch' }) {
    if (!(maxPerDay > 0)) return { ok: false, state: state ?? emptySpend(), never: 'a source that launches a machine says maxCostPerDay' };
    if (!(usd >= 0) || !Number.isFinite(usd)) return { ok: false, state: state ?? emptySpend(), never: `a charge is a price in USD, not ${usd}` };
    if (usd > maxPerDay) return { ok: false, state: state ?? emptySpend(), never: `one ${why} costs $${usd.toFixed(4)}, more than the source's maxCostPerDay ($${maxPerDay})` };
    const charges = (state?.charges ?? []).filter(c => c.t > now - SPEND_WINDOW_MS);
    const spent = charges.reduce((s, c) => s + c.usd, 0);
    if (spent + usd > maxPerDay + 1e-9) {
        // From when enough of the window's charges have left it for this one to fit.
        let over = spent + usd - maxPerDay, at = now;
        for (const c of charges) {
            at = c.t + SPEND_WINDOW_MS;
            over -= c.usd;
            if (over <= 1e-9) break;
        }
        return { ok: false, state: { charges }, spentUsd: spent, waitMs: Math.max(1, at - now) };
    }
    charges.push({ t: now, usd, why });
    return { ok: true, state: { charges }, spentUsd: spent + usd };
}

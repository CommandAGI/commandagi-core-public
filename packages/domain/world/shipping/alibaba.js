/**
 * Alibaba.com's order tracking (docs/shipping.md § Alibaba.com; docs/alibaba.md). Tracking only: Alibaba.com offers no
 * rate quote, no label, no address check, no void and no pickup, so this provider names one operation.
 *
 *   track     POST /rest/order/logistics/tracking/get with `trade_id`: an ORDER's id, not a tracking number. One order
 *             may ship in several packages, so the answer carries `packages` beside the order's own status
 *
 * Every call is signed by the app (service account `alibaba`: APP_KEY, APP_SECRET) and made with the buyer's access
 * token, which the caller gives (`accessToken`) from that buyer's connected account. Never a platform credential and
 * never another buyer's: without it nothing is sent. Only `DELIVERED` has a documented meaning; every other event code
 * is `unknown`, kept as said in `code` (../alibaba.js EVENT_STATUS).
 */
import { ProviderRefused, trackedStatus } from '../shipping.js';
import { AlibabaRefused, GATEWAY, SERVICE, call, packagesOf } from '../alibaba.js';

export const PATH = '/order/logistics/tracking/get';

/**
 * An answer's packages as one order's tracking. The order is `delivered` only when every package is; else its status is
 * the newest event's among the packages not yet delivered. `events` holds every package's events, each naming its
 * package; `delivered` counts the packages delivered of all.
 */
export function trackAnswer(tradeId, body) {
    const packages = packagesOf(body).map(({ said, ...p }) => ({ ...p, ...(said ? { code: said } : {}) }));
    const done = packages.filter(p => p.status === 'delivered');
    const open = packages.filter(p => p.status !== 'delivered');
    const status = packages.length && !open.length ? 'delivered' : trackedStatus(open.flatMap(p => p.events));
    const events = packages.flatMap(p => p.events.map(e => ({ ...e, ...(p.trackingNumber ? { package: p.trackingNumber } : {}) })));
    return { tradeId: String(tradeId), status, events, packages, delivered: { packages: done.length, of: packages.length } };
}

export async function track(tradeId, { send, fields, accessToken = null, now = () => Date.now() }) {
    if (!accessToken) throw new ProviderRefused("the buyer's Alibaba.com account is not connected", 401);
    try { return trackAnswer(tradeId, await call(send, PATH, { trade_id: String(tradeId) }, { app: fields, accessToken, now })); }
    catch (e) {
        // A refusal Alibaba.com answered (not its back end failing) is the provider's: the runner reads it as such.
        if (e instanceof AlibabaRefused && e.kind !== 'isp') throw new ProviderRefused(e.message, e.status, e.body);
        throw e;
    }
}

export default {
    id: 'alibaba', name: 'Alibaba.com', carriers: [], service: SERVICE,
    needs: { track: ['APP_KEY', 'APP_SECRET'] },
    operations: ['track'],
    base: () => GATEWAY,
    track,
};

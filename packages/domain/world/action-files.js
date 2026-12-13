/**
 * ACTION FILES — the files whose lines are authority-bearing actions, written only through their action routes by an
 * agent (docs/devices.md § action files; docs/formats.md § orders, docs/outreach.md).
 *
 * A market file's `order` and `cancel` lines are orders that its principal placed under a market grant. The host
 * recorded each one before it went anywhere. An outreach thread's run records each message sent under an outreach
 * grant. Those lines record what a principal did under authority. So an agent writes them only through the action that
 * checks the grant and records first, never by editing the file. A person's own edits (the workbench, the files door
 * with their own key or session) stay allowed: it is their file. Pure: a path in, a verdict out.
 *
 *   <anything>.market.tsx              the market actions: the host's market_order / market_cancel / market_account,
 *                                        the cloud's POST /trading/order|cancel|account (trade_* MCP tools)
 *   …runs/outreach-<campaign>-<who>/…    the outreach actions: outreach_send / outreach_reply / outreach_inbox /
 *                                        outreach_outcome / outreach_advance
 */
import { isMarketPath } from './market.js';

const OUTREACH_RUN = /(^|\/)runs\/outreach-[^/]+(\/|$)/i;

/** `path` (a folder-relative path, any leading `/` ignored) → which action file it is ('market' | 'outreach'), or null. */
export function actionFileOf(path) {
    if (typeof path !== 'string')
        return null;
    const p = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (isMarketPath(p))
        return 'market';
    if (OUTREACH_RUN.test(p))
        return 'outreach';
    return null;
}
export const isActionFile = path => actionFileOf(path) !== null;

/** The sentence that refuses an agent's direct write to an action file. It names the actions that write the file. */
export function actionFileRefusal(path, { cloud = false } = {}) {
    const kind = actionFileOf(path);
    if (kind === 'market')
        return `${path} is a market file: its order, amend and cancel lines are actions under a market grant, recorded first, so an agent writes it only through ${cloud ? 'POST /trading/order, /trading/amend, /trading/cancel and /trading/account (the trade_order, trade_amend, trade_cancel and trade_account tools)' : 'market_order, market_amend, market_cancel and market_account'}; the account's person may edit it directly`;
    if (kind === 'outreach')
        return `${path} is an outreach thread's run: its lines are messages sent under an outreach grant, recorded first, so an agent writes it only through outreach_send, outreach_reply, outreach_inbox, outreach_outcome and outreach_advance; the account's person may edit it directly`;
    return null;
}

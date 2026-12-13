/**
 * Orders from the market view (docs/formats.md § market file, § orders). Pure: the ticket, the records an order and a
 * cancel leave in their `<name>.market.tsx` (or `.py`, `.rs`), the simulated fill, the bounds of a market grant and what a read-back
 * adds. ./venues.js holds the venues: what to ask each and how to read its answers. The local host
 * (packages/runtime/local-host/market.mjs) and the api worker (data/market-actions.ts) check the standing grant, append
 * the records and make the calls.
 *
 * An order is an action under a standing grant (an external-order grant, AGENTS.md). The host records it before it goes anywhere:
 *
 *   { kind: 'order', id, sym, side, qty, type, limit?, stop?, takeProfit?, stopLoss?, effect?, tif, venue, mode, instrument?, by, grant, account?, connection? }
 *   { kind: 'order-update', order, leg?, state, mode, ref?, filled?, avg?, error?, src? }   what became of it (the latest wins)
 *   { kind: 'fill', sym, side, price, qty, by, order, leg?, mode, ref?, at? }    an execution of it
 *   { kind: 'cancel', id, venue, mode, ref, order?, leg?, connection?, by, grant, account? }   a cancel, recorded before it is sent (`leg`: the exit of a bracket whose own venue id `ref` is)
 *   { kind: 'cancel-update', cancel, state, mode, error? }                       what the venue said to the cancel
 *   { kind: 'amend', id, order, venue, mode, ref, sym, side, qty, type, limit?, tif, connection?, by, grant, account? }
 *                                                                               a replacement of a resting order's terms
 *   { kind: 'amend-update', amend, state, mode, ref?, error? }                   what the venue said to the amendment
 *
 * A bracket is an order with `takeProfit` and `stopLoss`: one entry (market or limit) and two exits on the other side
 * for its quantity, a limit at `takeProfit` and a stop at `stopLoss`. The venue rests both exits once the entry fills
 * and cancels one when the other fills (./venues.js says how each venue is asked, and which refuse). The order's own
 * state is its entry's; an order-update or a fill with `leg: 'take-profit' | 'stop-loss'` is one exit's, as the venue
 * read back states it. A bracket is pending while its entry is, or while it has filled and an exit is not final.
 *
 * An option contract is a symbol in one spelling (./option-contracts.js: `AAPL 2026-12-18 C 200`). Its quantity is whole
 * contracts and its notional is quantity × price × multiplier, so a grant's notional bound holds the money at stake.
 * `effect` (open | close) says whether it opens or closes a position: a venue whose order must say it (Tradier) refuses
 * an option order without it.
 *
 * Every price and quantity of a record is decimal text ("184.80"): a ticket's numbers become it once, when it is
 * checked (`validateTicket`), and a venue's reading when it is recorded. Comparisons are exact, in base 10.
 *
 * Three modes, never mixed, each named the same way everywhere:
 *   sim    simulated here: the host matches the order once, when it is placed, against the prices the file recorded at
 *          that moment (the latest book, else the latest quote). A buy crosses at the best ask, a sell at the best bid. A
 *          limit that does not cross, a stop the price has not reached, or a market order with no recorded price to
 *          cross, expires (immediate-or-cancel: nothing rests). A sim fill is never a position that anything holds: the
 *          fold keeps sim positions apart.
 *   paper  sent to a venue's own paper-trading or test account (Alpaca paper, Binance testnet, Tradier sandbox, an IBKR
 *          paper account). A real venue that simulates the fills: orders rest, fill, get cancelled there; no money
 *          moves. Never physical or financial evidence.
 *   live   sent to a venue account that trades real money (Alpaca, Coinbase, Kraken, Binance, Binance.US, Tradier, IBKR).
 * A paper or live venue's acceptance is `accepted`, not a fill. The host reads back from the venue what became of the
 * order (`reconcile`) and records it as order-updates and fills with `src: 'venue'`. A 4xx is `rejected` (nothing
 * placed). A timeout or a 5xx is `unknown` (maybe placed: the order carries its id as the venue's client order id, so a
 * read-back can still find it). Never retried. A cancel is a safing action: any principal with any unexpired market grant
 * on the venue may send it; an amendment is not (it changes what is owed): it needs a market grant whose venue and
 * bounds the amended ticket keeps. The venue's 2xx is `requested`, never `cancelled` or a resting amended order; the
 * order's own state, read back, says that.
 */
import { VENUES, tifsOf, typesOf, ORDER_TYPES, LIMIT_TYPES, STOP_TYPES, BRACKET_TYPES, LEGS, plain, times, compareDecimal, multipleOf } from './venues.js';
import { SYMBOL, optionOf, symbolRefusal, occOf } from './option-contracts.js';
import { ACTOR_PRINCIPAL } from './grants.js';
export { VENUES, ORDER_TYPES, LIMIT_TYPES, STOP_TYPES, BRACKET_TYPES, LEGS, SYMBOL };
export const ORDER_MODES = Object.freeze(['sim', 'paper', 'live']);
export const ORDER_STATES = Object.freeze(['accepted', 'partial', 'filled', 'cancelled', 'expired', 'rejected', 'failed', 'unknown']);
/** States after which nothing more happens to an order. */
export const FINAL_STATES = Object.freeze(['filled', 'cancelled', 'expired', 'rejected', 'failed']);
export const CANCEL_STATES = Object.freeze(['requested', 'rejected', 'failed', 'unknown']);
export const AMEND_STATES = Object.freeze(['requested', 'rejected', 'failed', 'unknown']);
export const SIDES = Object.freeze(['buy', 'sell']);
/** What an option order does to a position: it opens one or closes one. */
export const EFFECTS = Object.freeze(['open', 'close']);
export const ORDER_ID = /^o-[a-z0-9]{6,32}$/;
const CANCEL_ID = /^x-[a-z0-9]{6,32}$/;
const AMEND_ID = /^m-[a-z0-9]{6,32}$/;
const fin = v => typeof v === 'number' && Number.isFinite(v);
/** Plain decimal text: every price and quantity of a record. */
const DECIMAL = /^-?\d+(\.\d+)?$/;
const dec = v => typeof v === 'string' && DECIMAL.test(v);
/**
 * A price or quantity as a ticket gives it → decimal text above 0, or null. Text must be plain decimal text already
 * (no exponent, no sign, no separators: what the form's field takes); a number becomes the shortest decimal that names it.
 */
const positive = v => {
    const d = typeof v === 'string' ? (DECIMAL.test(v.trim()) ? v.trim() : null) : fin(v) ? plain(v) : null;
    return d !== null && compareDecimal(d, 0) === 1 ? plain(d) : null;
};
/** A venue's or a ticket's number as the file holds it, or undefined when it states none. */
const decimalOf = v => (fin(v) || (typeof v === 'string' && compareDecimal(v, 0) !== null)) ? plain(v) : undefined;
const text = (v, n = 200) => typeof v === 'string' ? v.slice(0, n) : v === undefined || v === null ? '' : String(v).slice(0, n);

/**
 * A ticket as a person or agent fills it in → the ticket, or throws one sentence. Its quantity, limit and stop may come
 * as numbers or decimal text; the ticket holds them as decimal text.
 */
export function validateTicket(t) {
    if (!t || typeof t !== 'object') throw Error('a ticket is { sym, side, qty, type, limit?, venue }');
    const badSym = symbolRefusal(t.sym);
    if (badSym) throw Error(badSym);
    if (!SIDES.includes(t.side)) throw Error('side is buy or sell');
    const qty = positive(t.qty), limit = positive(t.limit), stop = positive(t.stop);
    if (!qty) throw Error('qty is a number above 0');
    if (!ORDER_TYPES.includes(t.type)) throw Error(`type is ${ORDER_TYPES.join(' or ')}`);
    if (LIMIT_TYPES.includes(t.type) && !limit) throw Error(`a ${t.type} order needs a limit price above 0`);
    if (!LIMIT_TYPES.includes(t.type) && t.limit !== undefined) throw Error(`a ${t.type} order has no limit price`);
    if (STOP_TYPES.includes(t.type) && !stop) throw Error(`a ${t.type} order needs a stop price above 0`);
    if (!STOP_TYPES.includes(t.type) && t.stop !== undefined) throw Error(`a ${t.type} order has no stop price`);
    const venue = VENUES[t.venue];
    if (!venue) throw Error(`venue is one of ${Object.keys(VENUES).join(', ')}`);
    const contract = optionOf(t.sym), bracket = t.takeProfit !== undefined || t.stopLoss !== undefined;
    if (contract) {
        // Never mapped to something near it: a venue with no option account refuses the contract by name.
        if (!venue.options) throw Error(`${venue.label} (${t.venue}) takes no option contract: ${venue.noOption ?? 'no option order is asked of it'}`);
        const o = venue.options;
        if (!o.types.includes(t.type)) throw Error(`${venue.label} (${t.venue}) takes an option as ${o.types.join(', ')}, not ${t.type}`);
        if (bracket) throw Error('an option order is not a bracket here: place its exits as orders of their own');
        if (!multipleOf(qty, 1)) throw Error(`an option order is whole contracts: ${qty} is not`);
        if (o.multiplier && contract.multiplier !== o.multiplier) throw Error(`${venue.label} (${t.venue}) takes only contracts of ${o.multiplier} shares: its order states no multiplier, and ${t.sym} is ${contract.multiplier}`);
        if (o.effect === 'required' && t.effect === undefined) throw Error(`${venue.label} (${t.venue}) needs an option order to say whether it opens or closes a position (effect: ${EFFECTS.join(' or ')})`);
        if (o.spelling === 'occ') {
            try { occOf(contract); }
            catch (e) { throw Error(`${venue.label} (${t.venue}) names a contract by its OCC symbol, and ${e.message}`); }
        }
    }
    else if (!typesOf(t.venue).includes(t.type)) throw Error(`${t.venue} takes ${typesOf(t.venue).join(', ')}, not ${t.type}`);
    if (t.effect !== undefined && !(contract && EFFECTS.includes(t.effect))) throw Error(contract ? `effect is ${EFFECTS.join(' or ')}` : 'only an option order says whether it opens or closes (effect)');
    const takeProfit = positive(t.takeProfit), stopLoss = positive(t.stopLoss);
    if (bracket) {
        if (!takeProfit || !stopLoss) throw Error('a bracket needs a take-profit price and a stop-loss price, each above 0');
        if (!BRACKET_TYPES.includes(t.type)) throw Error(`a bracket's entry is a market or a limit order, not ${t.type}`);
        // Never emulated: a venue with no bracket order is refused by name, before anything is recorded or sent.
        if (!venue.bracket) throw Error(`${venue.label} (${t.venue}) takes no bracket: ${venue.noBracket}`);
        if (venue.bracketTypes && !venue.bracketTypes.includes(t.type)) throw Error(`${venue.label} (${t.venue}) takes a bracket only on a ${venue.bracketTypes.join(' or ')} entry, not ${t.type}`);
        if (venue.bracketSides && !venue.bracketSides.includes(t.side)) throw Error(`${venue.label} (${t.venue}) takes a bracket only on a ${venue.bracketSides.join(' or ')} entry, not a ${t.side}`);
        // A buy takes its profit above the entry and stops its loss below it; a sell the other way round.
        const up = t.side === 'buy' ? 1 : -1, above = up === 1 ? 'above' : 'below', below = up === 1 ? 'below' : 'above';
        if (compareDecimal(takeProfit, stopLoss) !== up) throw Error(`a ${t.side} bracket's take-profit is ${above} its stop-loss: ${takeProfit} is not ${above} ${stopLoss}`);
        if (t.type === 'limit' && (compareDecimal(takeProfit, limit) !== up || compareDecimal(stopLoss, limit) !== -up))
            throw Error(`a ${t.side} bracket's take-profit is ${above} its limit ${limit} and its stop-loss ${below} it: ${takeProfit} and ${stopLoss} are not`);
    }
    const tifs = tifsOf(t.venue, t.type, bracket, !!contract);
    const tif = t.tif ?? tifs[0];
    if (!tifs.includes(tif)) throw Error(`${t.venue} takes ${contract ? 'an option as ' : bracket && venue.bracketTif ? 'a bracket as ' : t.type === 'market' && venue.marketTif ? 'a market order as ' : ''}time in force ${tifs.join(', ')}, not ${tif}`);
    return { sym: t.sym, side: t.side, qty, type: t.type, ...(LIMIT_TYPES.includes(t.type) ? { limit } : {}), ...(STOP_TYPES.includes(t.type) ? { stop } : {}), ...(bracket ? { takeProfit, stopLoss } : {}), ...(t.effect !== undefined ? { effect: t.effect } : {}), tif, venue: t.venue, mode: venue.mode, ...(typeof t.connection === 'string' && t.connection ? { connection: t.connection.slice(0, 200) } : {}) };
}

/**
 * Why a market grant does not cover this order, or null when it does. These are the bounds a grant may set, the same on
 * this computer's host (grants.json) and in the cloud (a standing grant's `market`): a symbol outside `symbols`, a
 * quantity over `maxQty`, a notional over `maxNotional` (under such a bound it refuses an order whose notional cannot be
 * known, such as a market order on a file with no recorded price), or `perDay` orders already placed under it in 24
 * hours (`placedToday`, which the caller counts from its records). The caller checks first who holds the grant, and its
 * project, venues and expiry.
 */
export function marketBoundsRefusal(g, { sym, qty, notional = null, placedToday = 0 }) {
    if (g.symbols && !g.symbols.includes(sym)) return `${sym} is not among ${g.symbols.join(', ')}`;
    if (g.maxQty !== undefined && g.maxQty !== null && compareDecimal(qty, g.maxQty) === 1) return `quantity ${plain(qty)} is over ${plain(g.maxQty)}`;
    if (g.maxNotional !== undefined && g.maxNotional !== null && (notional === null || compareDecimal(notional, g.maxNotional) === 1))
        return notional === null ? `the notional is not known (no price is recorded) and the grant bounds it at ${plain(g.maxNotional)}` : `notional ${plain(notional)} is over ${plain(g.maxNotional)}`;
    if (g.perDay !== undefined && g.perDay !== null && placedToday >= g.perDay) return `${g.perDay} orders a day have been placed`;
    return null;
}

/**
 * The action, recorded before anything happens to it. `instrument` is the venue's own id for the ordered thing, where
 * the symbol alone does not name it (an IBKR contract id).
 */
export function orderRecord({ id, ticket, by, grant, account, instrument }) {
    if (!ORDER_ID.test(id ?? '')) throw Error(`invalid order id ${id}`);
    if (!ACTOR_PRINCIPAL.test(by ?? '')) throw Error('an order names the principal that placed it');
    if (typeof grant !== 'string' || !grant) throw Error('an order names the grant it was placed under');
    const t = validateTicket(ticket);
    return { kind: 'order', id, ...t, ...(instrument ? { instrument: text(instrument, 64) } : {}), by, grant, ...(account ? { account } : {}) };
}
/**
 * What became of an order. `src: 'venue'` when the host read it back from the venue, not from the answer to placing.
 * `avg` is the average price of what filled, as the venue states it (where the venue itemizes no executions, as at
 * Tradier, that and `filled` are all there is).
 */
export function orderUpdate({ order, leg, state, mode, ref, filled, avg, error, src }) {
    if (!ORDER_ID.test(order ?? '')) throw Error(`invalid order id ${order}`);
    if (leg !== undefined && !LEGS.includes(leg)) throw Error(`a leg is ${LEGS.join(' or ')}`);
    if (!ORDER_STATES.includes(state)) throw Error(`an order's state is one of ${ORDER_STATES.join(', ')}`);
    if (!ORDER_MODES.includes(mode)) throw Error(`mode is ${ORDER_MODES.join(', ')}`);
    const f = decimalOf(filled), a = decimalOf(avg);
    return { kind: 'order-update', order, ...(leg ? { leg } : {}), state, mode, ...(ref ? { ref: text(ref) } : {}), ...(f !== undefined ? { filled: f } : {}), ...(a !== undefined && compareDecimal(a, 0) === 1 ? { avg: a } : {}), ...(error ? { error: text(error, 300) } : {}), ...(src ? { src: 'venue' } : {}) };
}
/** A cancel of a resting venue order. The host records it before it sends it. */
export function cancelRecord({ id, venue, ref, order, leg, connection, by, grant, account }) {
    if (leg !== undefined && !LEGS.includes(leg)) throw Error(`a leg is ${LEGS.join(' or ')}`);
    if (!CANCEL_ID.test(id ?? '')) throw Error(`invalid cancel id ${id}`);
    const v = VENUES[venue];
    if (!v || v.mode === 'sim') throw Error('a cancel goes to a venue (a sim order never rests)');
    if (typeof ref !== 'string' || !ref) throw Error('a cancel names the venue\'s order id (ref)');
    if (!ACTOR_PRINCIPAL.test(by ?? '')) throw Error('a cancel names the principal that sent it');
    if (typeof grant !== 'string' || !grant) throw Error('a cancel names the grant it was sent under');
    return { kind: 'cancel', id, venue, mode: v.mode, ref: text(ref), ...(order ? { order } : {}), ...(leg ? { leg } : {}), ...(connection ? { connection: text(connection) } : {}), by, grant, ...(account ? { account } : {}) };
}
export function cancelUpdate({ cancel, state, mode, error }) {
    if (!CANCEL_ID.test(cancel ?? '')) throw Error(`invalid cancel id ${cancel}`);
    if (!CANCEL_STATES.includes(state)) throw Error(`a cancel's state is one of ${CANCEL_STATES.join(', ')}`);
    return { kind: 'cancel-update', cancel, state, mode, ...(error ? { error: text(error, 300) } : {}) };
}
/**
 * Why an order of a file cannot be amended, or null when it can. An amendment replaces the terms of an order that
 * rests, so only a limit order at a venue that may still change can take one, and it must change something: the
 * quantity, the limit price or the time in force. The result is the ticket the venue is asked for.
 */
export function amendRefusal(o, changes = {}) {
    if (!o) return 'there is no such order in the file';
    if (o.mode === 'sim') return 'a sim order never rests: there is nothing to amend';
    if (FINAL_STATES.includes(o.state)) return `the file says ${o.id} is ${o.state}; read the venue back if you think it still rests`;
    if (o.legs) return `${o.id} is a bracket: its entry and its exits are not amended here; cancel it and place another`;
    if (o.type !== 'limit') return `${o.id} is a ${o.type} order: it does not rest, so there is nothing to amend`;
    if (changes.qty === undefined && changes.limit === undefined && changes.tif === undefined) return 'an amendment changes the quantity, the limit or the time in force: name at least one';
    if (changes.qty !== undefined && compareDecimal(changes.qty, o.qty) === 0) return `the order already asks for ${o.qty}`;
    if (changes.limit !== undefined && compareDecimal(changes.limit, o.limit) === 0) return `the order already asks for ${o.limit}`;
    if (changes.tif !== undefined && changes.tif === o.tif) return `the order is already ${o.tif}`;
    return null;
}
/** The ticket an amendment asks the venue for: the order's own terms with the changes over them. */
export function amendedTicket(o, changes = {}) {
    return {
        sym: o.sym, side: o.side, type: o.type,
        ...(o.effect ? { effect: o.effect } : {}),
        qty: changes.qty ?? o.qty,
        ...(o.type === 'limit' ? { limit: changes.limit ?? o.limit } : {}),
        tif: changes.tif ?? o.tif,
        venue: o.venue,
    };
}
/** An amendment of a resting order, recorded before it is sent. It holds the terms the order would then have. */
export function amendRecord({ id, order, ticket, ref, connection, by, grant, account }) {
    if (!AMEND_ID.test(id ?? '')) throw Error(`invalid amend id ${id}`);
    if (!ORDER_ID.test(order ?? '')) throw Error(`invalid order id ${order}`);
    const v = VENUES[ticket?.venue];
    if (!v || v.mode === 'sim') throw Error('an amendment goes to a venue (a sim order never rests)');
    if (typeof ref !== 'string' || !ref) throw Error('an amendment names the venue\'s order id (ref)');
    if (!ACTOR_PRINCIPAL.test(by ?? '')) throw Error('an amendment names the principal that sent it');
    if (typeof grant !== 'string' || !grant) throw Error('an amendment names the grant it was sent under');
    const t = validateTicket(ticket);
    return { kind: 'amend', id, ...t, order, ref: text(ref), by, grant, ...(connection ? { connection: text(connection) } : {}), ...(account ? { account } : {}) };
}
/** What the venue said to an amendment. `requested` is the venue taking it, not the order resting as amended: a read-back says that. */
export function amendUpdate({ amend, state, mode, ref, error }) {
    if (!AMEND_ID.test(amend ?? '')) throw Error(`invalid amend id ${amend}`);
    if (!AMEND_STATES.includes(state)) throw Error(`an amendment's state is one of ${AMEND_STATES.join(', ')}`);
    if (!ORDER_MODES.includes(mode)) throw Error(`mode is ${ORDER_MODES.join(', ')}`);
    return { kind: 'amend-update', amend, state, mode, ...(ref ? { ref: text(ref) } : {}), ...(error ? { error: text(error, 300) } : {}) };
}
/** Check an order, order-update, cancel, cancel-update, amend or amend-update line of a market file (market.js calls this for those kinds). */
export function validateOrderLine(r) {
    if (r.kind === 'order') {
        if (!ORDER_ID.test(r.id ?? '')) throw Error('an order has an id (o-…)');
        if (!ACTOR_PRINCIPAL.test(r.by ?? '') || typeof r.grant !== 'string') throw Error('an order names its principal (by) and grant');
        if (!ORDER_MODES.includes(r.mode) || VENUES[r.venue]?.mode !== r.mode) throw Error('an order names its venue and that venue\'s mode');
        validateTicket(r);
        return r;
    }
    if (r.kind === 'cancel') {
        if (!CANCEL_ID.test(r.id ?? '') || !ACTOR_PRINCIPAL.test(r.by ?? '') || typeof r.grant !== 'string' || typeof r.ref !== 'string') throw Error('a cancel has an id (x-…), the venue\'s order id (ref), its principal (by) and grant');
        if (VENUES[r.venue]?.mode !== r.mode || r.mode === 'sim') throw Error('a cancel names a venue and that venue\'s mode');
        return r;
    }
    if (r.kind === 'cancel-update') {
        if (!CANCEL_ID.test(r.cancel ?? '') || !CANCEL_STATES.includes(r.state)) throw Error(`a cancel-update names the cancel and a state (${CANCEL_STATES.join(', ')})`);
        return r;
    }
    if (r.kind === 'amend') {
        if (!AMEND_ID.test(r.id ?? '') || !ORDER_ID.test(r.order ?? '')) throw Error('an amendment has an id (m-…) and names the order it amends (o-…)');
        if (!ACTOR_PRINCIPAL.test(r.by ?? '') || typeof r.grant !== 'string' || typeof r.ref !== 'string') throw Error('an amendment names the venue\'s order id (ref), its principal (by) and grant');
        if (!ORDER_MODES.includes(r.mode) || VENUES[r.venue]?.mode !== r.mode || r.mode === 'sim') throw Error('an amendment names a venue and that venue\'s mode');
        validateTicket(r);
        return r;
    }
    if (r.kind === 'amend-update') {
        if (!AMEND_ID.test(r.amend ?? '') || !AMEND_STATES.includes(r.state)) throw Error(`an amend-update names the amendment and a state (${AMEND_STATES.join(', ')})`);
        return r;
    }
    if (!ORDER_ID.test(r.order ?? '') || !ORDER_STATES.includes(r.state) || !ORDER_MODES.includes(r.mode)) throw Error(`an order-update names the order, a state (${ORDER_STATES.join(', ')}) and its mode`);
    if (r.leg !== undefined && !LEGS.includes(r.leg)) throw Error(`an order-update's leg is ${LEGS.join(' or ')}`);
    if (r.filled !== undefined && !(dec(r.filled) && !r.filled.startsWith('-'))) throw Error('an order-update\'s filled is a quantity (decimal text)');
    if (r.avg !== undefined && !(dec(r.avg) && compareDecimal(r.avg, 0) === 1)) throw Error('an order-update\'s avg is a price (decimal text)');
    return r;
}

/**
 * The sim fill of a ticket against the prices recorded up to `at` (ms): the latest book's best level on the other side,
 * else the latest quote's ask (buy) or bid (sell). → { state: 'filled', price } (decimal text, as recorded) or
 * { state: 'expired', reason }.
 */
export function simFill(records, ticket, at = Infinity) {
    let book = null, quote = null;
    for (const r of records) {
        if (Date.parse(r.t) > at || r.sym !== ticket.sym) continue;
        if (r.kind === 'book') book = r;
        if (r.kind === 'quote') quote = r;
    }
    const buy = ticket.side === 'buy';
    const best = (levels, side) => [...levels].sort((a, b) => side * compareDecimal(a[0], b[0]))[0]?.[0];
    const fromBook = book ? (buy ? best(book.asks, 1) : best(book.bids, -1)) : undefined;
    const fromQuote = quote ? (buy ? quote.ask : quote.bid) : undefined;
    const price = dec(fromBook) && (!quote || !book || Date.parse(book.t) >= Date.parse(quote.t)) ? fromBook : dec(fromQuote) ? fromQuote : dec(fromBook) ? fromBook : null;
    if (price === null) return { state: 'expired', reason: `no ${buy ? 'ask' : 'bid'} is recorded for ${ticket.sym} to fill against` };
    // A stop is triggered by the price reaching it: a buy's stop is above the market, a sell's below it.
    if (STOP_TYPES.includes(ticket.type) && compareDecimal(price, ticket.stop) === (buy ? -1 : 1))
        return { state: 'expired', reason: `the ${buy ? 'best ask' : 'best bid'} ${price} has not reached the stop ${ticket.stop}; a sim order does not rest` };
    if (LIMIT_TYPES.includes(ticket.type) && compareDecimal(price, ticket.limit) === (buy ? 1 : -1)) return { state: 'expired', reason: `the ${buy ? 'best ask' : 'best bid'} ${price} does not cross the limit ${ticket.limit}; a sim order does not rest` };
    return { state: 'filled', price };
}

const priceOf = (records, ticket) => {
    let px = null;
    for (const r of records) if (r.sym === ticket.sym && r.kind === 'quote') px = r.last ?? (ticket.side === 'buy' ? r.ask : r.bid) ?? px;
    return dec(px) ? px : null;
};
/** The file's last recorded price of a symbol, as plain decimal text (a market order's notional is judged at it), or null. */
export const lastPriceOf = (records, ticket) => { const px = priceOf(records, ticket); return px === null ? null : plain(px); };
/**
 * A notional to bound an order by: qty × the limit (or the stop of a stop order), else × the latest recorded
 * last/ask/bid; null when none is known. An option contract's price is per share, so its notional is × its multiplier
 * too (2 contracts at 3.10 of 100 shares are 620). Plain decimal text, multiplied in base 10: a bound of 0.7 covers
 * exactly 0.7 (10 × 0.07), never 0.7000000000000001.
 */
export function notionalOf(records, ticket) {
    const px = LIMIT_TYPES.includes(ticket.type) ? ticket.limit : ticket.type === 'stop' ? ticket.stop : priceOf(records, ticket);
    const contract = optionOf(ticket.sym), n = times(ticket.qty, px);
    return contract && n !== null ? times(n, contract.multiplier) : n;
}

/**
 * The orders of a file, newest first: each with its latest state, cumulative `filled`, its cancels and its amendments.
 * An order with no update reads `unknown`: it may or may not have gone anywhere (the interrupted-record rule). An
 * amendment the venue took (`requested`) is the order's terms now — the quantity, the limit and the time in force it
 * asks for — until it is read back: the venue's own state is what the read-back records.
 */
export function ordersOf(records, at = null) {
    const by = new Map(), cancels = new Map(), amends = new Map(), amendedOrder = new Map();
    for (const r of records) {
        if (at !== null && Date.parse(r.t) > at) break;
        if (r.kind === 'order') by.set(r.id, { ...r, t: Date.parse(r.t), state: 'unknown', cancels: [], amends: [], ...(r.takeProfit ? { legs: [{ leg: 'take-profit', price: r.takeProfit, state: 'unknown' }, { leg: 'stop-loss', price: r.stopLoss, state: 'unknown' }] } : {}) });
        // One exit of a bracket: its own state, ref, filled quantity and average price.
        else if (r.kind === 'order-update' && r.leg && by.get(r.order)?.legs) {
            const o = by.get(r.order);
            by.set(r.order, { ...o, legs: o.legs.map(l => l.leg !== r.leg ? l : { ...l, state: r.state, ...(r.ref ? { ref: r.ref } : {}), ...(r.error ? { error: r.error } : {}), ...(dec(r.filled) ? { filled: r.filled } : {}), ...(dec(r.avg) ? { avg: r.avg } : {}), updated: Date.parse(r.t) }) });
        }
        else if (r.kind === 'order-update' && !r.leg && by.has(r.order)) by.set(r.order, { ...by.get(r.order), state: r.state, ...(r.ref ? { ref: r.ref } : {}), ...(r.error ? { error: r.error } : {}), ...(dec(r.filled) ? { filled: r.filled } : {}), ...(dec(r.avg) ? { avg: r.avg } : {}), updated: Date.parse(r.t) });
        else if (r.kind === 'cancel') {
            const c = { id: r.id, ref: r.ref, by: r.by, t: Date.parse(r.t), state: 'unknown', ...(r.leg ? { leg: r.leg } : {}) };
            cancels.set(r.id, c);
            const o = r.order ? by.get(r.order) : [...by.values()].find(o => o.ref === r.ref);
            // An exit's cancel belongs to the exit, not to the order's entry.
            if (r.leg && o?.legs) o.legs = o.legs.map(l => l.leg === r.leg ? { ...l, cancels: [...(l.cancels ?? []), c] } : l);
            else o?.cancels.push(c);
        }
        else if (r.kind === 'cancel-update' && cancels.has(r.cancel)) Object.assign(cancels.get(r.cancel), { state: r.state, ...(r.error ? { error: r.error } : {}) });
        else if (r.kind === 'amend' && by.has(r.order)) {
            const a = { id: r.id, qty: r.qty, ...(r.limit !== undefined ? { limit: r.limit } : {}), tif: r.tif, by: r.by, t: Date.parse(r.t), state: 'unknown' };
            amends.set(r.id, a);
            amendedOrder.set(r.id, r.order);
            by.get(r.order).amends.push(a);
        }
        else if (r.kind === 'amend-update' && amends.has(r.amend)) {
            const a = Object.assign(amends.get(r.amend), { state: r.state, ...(r.ref ? { ref: r.ref } : {}), ...(r.error ? { error: r.error } : {}) });
            const o = by.get(amendedOrder.get(r.amend));
            // Only an amendment the venue took is the order's terms: a refused or unanswered one changed nothing there.
            if (o && r.state === 'requested') Object.assign(o, { qty: a.qty, ...(a.limit !== undefined ? { limit: a.limit } : {}), tif: a.tif, amended: a.t, ...(r.ref ? { ref: r.ref } : {}) });
        }
    }
    return [...by.values()].reverse();
}
/**
 * Whether a venue may still do something to this order (so a read-back or a cancel is worth asking): its entry is not
 * final, or it is a bracket whose entry filled (wholly or in part) and an exit of which is not final.
 */
export const isPending = o => o.mode !== 'sim' && (!FINAL_STATES.includes(o.state) || (!!o.legs && compareDecimal(o.filled ?? 0, 0) === 1 && o.legs.some(l => !FINAL_STATES.includes(l.state))));

/** Whether the order's entry itself may still rest at the venue (a cancel of it ends a bracket and its exits). */
export const entryRests = o => !FINAL_STATES.includes(o.state);
/**
 * A bracket's exits that rest at the venue and whose own venue id the file holds (a read-back records it): each can be
 * cancelled alone by that id. Where the venue keeps both exits in one order (Coinbase) or ends a pair together
 * (Binance), the venue's cancel of one ends both.
 */
export const restingExits = o => o.mode === 'sim' || entryRests(o) ? [] : (o.legs ?? []).filter(l => l.ref && !FINAL_STATES.includes(l.state));
/**
 * The exit of a bracket that a cancel by `leg` names → { exit } (a resting exit with its own venue id) or { error,
 * status }. A cancel of an exit is sent to that exit's id, never the entry's.
 */
export function exitToCancel(o, leg) {
    if (!LEGS.includes(leg)) return { error: `a leg is ${LEGS.join(' or ')}`, status: 422 };
    if (!o.legs) return { error: `${o.id} is not a bracket: it has no exits`, status: 422 };
    if (entryRests(o)) return { error: `the entry of ${o.id} is still ${o.state}: cancel the order, and the venue ends the bracket`, status: 409 };
    const exit = o.legs.find(l => l.leg === leg);
    if (!exit || FINAL_STATES.includes(exit.state)) return { error: `the file says the ${leg} of ${o.id} is ${exit?.state ?? 'not recorded'}; read the venue back if you think it still rests`, status: 409 };
    if (!exit.ref) return { error: `the file holds no venue id for the ${leg} of ${o.id}: read the venue back, then cancel it`, status: 409 };
    return { exit };
}

/**
 * What a read-back adds to the file: for each pending order of `venue` (and `connection`), the venue's view of it
 * (`venueOrders`, by its ref or client id) and its executions (`fills`, deduplicated by the activity id already
 * recorded). → records to append: fills first, then an order-update wherever the state or the filled quantity changed.
 * An order that the venue says it never had (`missing`: its client id is unknown there) was not placed: `failed`.
 */
export function reconcile(records, { venue, connection = null, venueOrders = [], fills = [], missing = [] }) {
    const out = [], seen = new Set(records.filter(r => r.kind === 'fill' && r.ref).map(r => r.ref));
    const pending = ordersOf(records).filter(o => o.venue === venue && isPending(o) && (!connection || !o.connection || o.connection === connection));
    for (const o of pending.reverse()) {
        const v = venueOrders.find(x => (o.ref && x.ref === o.ref) || x.client === o.id);
        if (!v) {
            if (missing.includes(o.id)) out.push(orderUpdate({ order: o.id, state: 'failed', mode: o.mode, error: 'the venue has no order with this id: it was not placed', src: 'venue' }));
            continue;
        }
        for (const f of fills.filter(f => ((f.orderRef && f.orderRef === v.ref) || (f.client && f.client === o.id)) && !seen.has(f.ref))) {
            seen.add(f.ref);
            out.push({ kind: 'fill', sym: o.sym, side: o.side, price: plain(f.price), qty: plain(f.qty), by: o.by, order: o.id, mode: o.mode, ref: f.ref, ...(f.at ? { at: String(f.at).slice(0, 40) } : {}) });
        }
        if (v.state !== o.state || compareDecimal(v.filled ?? 0, o.filled ?? 0) !== 0 || (!o.ref && v.ref))
            out.push(orderUpdate({ order: o.id, state: v.state, mode: o.mode, ref: v.ref, filled: v.filled ?? 0, avg: v.avgPrice ?? undefined, src: 'venue' }));
        // A bracket's exits, each as the venue states it: its executions (on the other side), then its state. The venue
        // ends them together; the file records what it says, and a read-back that cannot see an exit adds nothing for it.
        for (const l of o.legs ?? []) {
            const lv = (v.legs ?? []).find(x => x.leg === l.leg);
            if (!lv) continue;
            // Exits that share one venue order (Coinbase's attached bracket): a fill is the exit that the read-back says filled.
            for (const f of fills.filter(f => ((f.orderRef && f.orderRef === lv.ref) || (f.client && lv.client && f.client === lv.client)) && !seen.has(f.ref) && (!lv.shared || compareDecimal(lv.filled ?? 0, 0) === 1))) {
                seen.add(f.ref);
                out.push({ kind: 'fill', sym: o.sym, side: o.side === 'buy' ? 'sell' : 'buy', price: plain(f.price), qty: plain(f.qty), by: o.by, order: o.id, leg: l.leg, mode: o.mode, ref: f.ref, ...(f.at ? { at: String(f.at).slice(0, 40) } : {}) });
            }
            if (lv.state !== l.state || compareDecimal(lv.filled ?? 0, l.filled ?? 0) !== 0 || (!l.ref && lv.ref))
                out.push(orderUpdate({ order: o.id, leg: l.leg, state: lv.state, mode: o.mode, ref: lv.ref, filled: lv.filled ?? 0, avg: lv.avgPrice ?? undefined, src: 'venue' }));
        }
    }
    return out;
}

/** Positions from sim fills only (qty and average price per symbol, as numbers to draw). Never a holding of anything. */
export function simPositionsOf(records, at = null) {
    const held = new Map();
    for (const r of records) {
        if (at !== null && Date.parse(r.t) > at) break;
        if (r.kind !== 'fill' || r.mode !== 'sim') continue;
        const p = held.get(r.sym) ?? { sym: r.sym, qty: 0, cost: 0 };
        const fillQty = Number(r.qty), fillPrice = Number(r.price);
        const signedQty = r.side === 'buy' ? fillQty : -fillQty;
        // Average price of what is held: a reducing fill leaves the average; one that flips the side starts it again.
        if (Math.sign(p.qty) === Math.sign(signedQty) || p.qty === 0) p.cost += signedQty * fillPrice;
        else if (Math.abs(signedQty) > Math.abs(p.qty)) p.cost = (p.qty + signedQty) * fillPrice;
        else p.cost += signedQty * (p.cost / p.qty);
        p.qty += signedQty;
        held.set(r.sym, p);
    }
    return [...held.values()].filter(p => Math.abs(p.qty) > 1e-12).map(p => ({ sym: p.sym, qty: p.qty, avg: p.cost / p.qty }));
}

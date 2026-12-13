/**
 * The venues an order from a market file can go to (docs/formats.md § orders, § venues), and how each is asked and read.
 * Pure: what to send (a call spec) and how to read the answer. The caller sends. The local host
 * (packages/runtime/local-host/market.mjs) and the api worker (data/market-actions.ts) give a session a `send(spec)`
 * through the platform's integration proxy (the proxy injects the connection's key and signs with it, at the edge), a
 * `sendPublic(url)` for a venue's public market data, or, for Interactive Brokers, the Client Portal Gateway on the
 * host's own computer.
 *
 * A venue is one account kind at one broker or exchange. Its mode says what an order there is. Modes never mix:
 *   paper  a venue's own paper-trading or test account: a real venue that simulates the fills; no money moves
 *   live   real money
 * (This host simulates `sim` against the file's prices: orders.js.) A broker with no paper account (Coinbase, Kraken,
 * Binance.US) has only a live venue here. This file offers no paper venue that the broker itself does not have.
 *
 *   id               mode   reached through                       what it trades (the symbol as the venue writes it)
 *   alpaca-paper     paper  the platform, an Alpaca paper key      US stocks, crypto (AAPL, BTC/USD)
 *   alpaca           live   the platform, an Alpaca live key       "
 *   coinbase         live   the platform, a Coinbase Advanced Trade key (CDP)   crypto (BTC-USD)
 *   kraken           live   the platform, a Kraken key             crypto (XBTUSD)
 *   binance-testnet  paper  the platform, a Binance Spot Testnet key (testnet.binance.vision)   crypto (BTCUSDT)
 *   binance          live   the platform, a Binance key (api.binance.com; refused from restricted places, the US
 *                           among them)                           crypto (BTCUSDT)
 *   binance-us       live   the platform, a Binance.US key (api.binance.us)   crypto (BTCUSD)
 *   tradier-sandbox  paper  the platform, a Tradier sandbox token (sandbox.tradier.com)   US stocks (AAPL)
 *   tradier          live   the platform, a Tradier token          US stocks (AAPL)
 *   ibkr-paper       paper  this computer's IBKR Client Portal Gateway, logged in to a paper account   US stocks
 *   ibkr             live   the gateway, logged in to a live account   US stocks (AAPL, or a contract id)
 *
 * `venueOfConnection` finds the venue of a platform connection: its integration, and for an integration with both
 * kinds, its own `meta.paper` (set at connect time). A paper order never reaches a live account.
 *
 * An amendment replaces a resting order's quantity, limit and time in force where the venue has a way to. Alpaca
 * replaces the order (a new order id), Coinbase and Kraken and Tradier and IBKR change it in place, and Binance cancels
 * and replaces — where its answer says the old order went and the new one did not, the amendment reads `failed` and
 * nothing rests. The venue's answer is `requested`, never "the order rests as amended": the read-back says that.
 *
 * Every price and quantity crosses the wire as the decimal text of the ticket's number (never exponent notation). The
 * session reads a venue's decimal text back as a number. Before the host records an order, the session reads the
 * symbol's rules at the venue (`rulesOf`: the price step, the quantity step, the minimum and maximum quantity, the
 * minimum notional, whether it trades now). It refuses a ticket that breaks one (`rulesRefusal`): nothing is recorded
 * or sent. Rules that the session cannot read do not stop an order (the venue still judges it); the answer says so. A
 * market order's notional is judged at the venue's own last price (`price`: Coinbase states it in the product answer,
 * Kraken and Binance answer a ticker), and at the file's last price only where the venue states none.
 *
 * An order is one of four types (`ORDER_TYPES`): `market`, `limit`, `stop` (a market order once the price reaches its
 * stop) and `stop-limit` (a limit order once it does). A limit price goes with `limit` and `stop-limit`, a stop price
 * with `stop` and `stop-limit`. A venue states the types it takes (`types`): Coinbase takes a stop only with a limit.
 * Each adapter asks the venue in its own words for the type (a stop-loss at Kraken, STOP_LOSS_LIMIT at Binance, STP
 * LMT at IBKR), with the trigger in the field its API names.
 *
 * A bracket is one entry (a market or a limit order) with two exits: a take-profit leg (a limit order at `takeProfit`)
 * and a stop-loss leg (a stop order at `stopLoss`), each on the other side for the entry's quantity. The exits rest
 * together once the entry fills, and end together: when one fills, the venue cancels the other. Each venue is asked in
 * its own words — Alpaca's `order_class: bracket`, Tradier's `class=otoco`, IBKR's parent order with two child orders
 * (`parentId`), Binance's OTOCO order list (a buy on a limit entry), Coinbase's attached `trigger_bracket_gtc` (a buy;
 * ONE order that carries both exits, so its exits share a venue id). A venue with no such order refuses a bracket by name before anything is recorded
 * (`VENUES[v].noBracket` says why): nothing here places the three orders one by one and plays the venue's part. Kraken's
 * conditional close attaches ONE exit to an entry, not two that end each other, so a Kraken bracket is refused.
 *
 * An option contract is a symbol in one spelling (./option-contracts.js: `AAPL 2026-12-18 C 200`). A venue that takes
 * options states what it takes of them (`options`: the types, the times in force, the one multiplier its order can
 * state, and whether an order must say it opens or closes); each adapter asks in the venue's own spelling — the OCC
 * symbol at Alpaca and Tradier, the contract id that IBKR's contract search names. A venue that takes none refuses an
 * option by name (`noOption`) before anything is recorded.
 */
import { optionOf, optionSymbol, occOf, fromOcc, ibkrMonth, ibkrMaturity } from './option-contracts.js';

const num = v => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const text = (v, n = 200) => typeof v === 'string' ? v.slice(0, n) : v === undefined || v === null ? '' : String(v).slice(0, n);
const arr = v => Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : [];
const iso = ms => { const n = num(ms); return n === null ? null : new Date(n).toISOString(); };
const enc = encodeURIComponent;
/** A ticket's decimal text where a venue's JSON takes a number (IBKR's quantity and prices): only on that wire. */
const wireNumber = v => Number(v);

// ─── decimals: steps and minimums compared exactly, in base 10 ────────────────────────────────────────────────────

/** A number or decimal text → { n: BigInt, s: scale } (value = n / 10^s), or null. Reads exponent notation. */
export function decimal(x) {
    const s = typeof x === 'number' ? (Number.isFinite(x) ? String(x) : '') : typeof x === 'string' ? x.trim() : '';
    const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(s);
    if (!m || (m[2] === '' && (m[3] ?? '') === '')) return null;
    let digits = (m[2] || '') + (m[3] || ''), scale = (m[3] || '').length - Number(m[4] || 0);
    if (scale < 0) { digits += '0'.repeat(-scale); scale = 0; }
    return { n: BigInt((m[1] === '-' ? '-' : '') + (digits.replace(/^0+(?=\d)/, '') || '0')), s: scale };
}
const aligned = (a, b) => { const s = Math.max(a.s, b.s); return [a.n * 10n ** BigInt(s - a.s), b.n * 10n ** BigInt(s - b.s)]; };
/** True when `value` is a whole multiple of `step`. A missing or zero step means no step. */
export function multipleOf(value, step) {
    const a = decimal(value), b = decimal(step);
    if (!a || !b || b.n === 0n) return true;
    const [x, y] = aligned(a, b);
    return x % y === 0n;
}
/** -1, 0 or 1; null when either is not a decimal. */
export function compareDecimal(a, b) {
    const x = decimal(a), y = decimal(b);
    if (!x || !y) return null;
    const [p, q] = aligned(x, y);
    return p < q ? -1 : p > q ? 1 : 0;
}
/** A number as plain decimal text for the wire: 1e-7 → "0.0000001" (a venue does not read exponent notation). */
export function plain(x) {
    const d = decimal(x);
    if (!d) return String(x);
    const neg = d.n < 0n, digits = (neg ? -d.n : d.n).toString().padStart(d.s + 1, '0');
    const out = d.s ? `${digits.slice(0, -d.s)}.${digits.slice(-d.s)}`.replace(/\.?0+$/, '') : digits;
    return (neg ? '-' : '') + out;
}
/** The exact product of two decimals as plain text (10 × 0.07 → "0.7", never 0.7000000000000001), or null. */
export function times(a, b) {
    const x = decimal(a), y = decimal(b);
    return x && y ? plain(`${x.n * y.n}e-${x.s + y.s}`) : null;
}
const positive = v => { const d = decimal(v); return d && d.n > 0n ? v : null; };
/** A price as a number above 0 (a last price is arithmetic, not a step to compare text-wise), or null. */
const positiveNum = v => { const n = num(v); return n !== null && n > 0 ? n : null; };

// ─── the venues ────────────────────────────────────────────────────────────────────────────────────────────────────

const STOCK_TIF = ['day', 'gtc', 'ioc', 'fok'];
/**
 * The order types a ticket may name, and the two pairs: a type that carries a limit price, a type that carries a stop
 * price. A venue states the ones it takes (`types`): a stop at Coinbase is refused before anything is recorded.
 */
export const ORDER_TYPES = Object.freeze(['market', 'limit', 'stop', 'stop-limit']);
export const LIMIT_TYPES = Object.freeze(['limit', 'stop-limit']);
export const STOP_TYPES = Object.freeze(['stop', 'stop-limit']);
/** The entry types a bracket takes, and its two legs (as an order-update's and a fill's `leg` names them). */
export const BRACKET_TYPES = Object.freeze(['market', 'limit']);
export const LEGS = Object.freeze(['take-profit', 'stop-loss']);
const ALL_TYPES = [...ORDER_TYPES];
// Option contracts, venue by venue. Alpaca takes market and limit orders, day only, and infers the position's effect
// unless it is sent (`position_intent`); Tradier's order side must say it opens or closes (`buy_to_open` …), and its
// option order states no multiplier, so only the standard contract goes; IBKR finds the contract by its month, strike,
// right, expiry and multiplier, and decides the effect from the account's position.
const ALPACA_OPTIONS = { types: ['market', 'limit'], tif: ['day'], spelling: 'occ', effect: 'sent' };
const TRADIER_OPTIONS = { types: ALL_TYPES, tif: ['day', 'gtc'], spelling: 'occ', multiplier: '100', effect: 'required' };
const IBKR_OPTIONS = { types: ALL_TYPES, tif: ['day', 'gtc'], effect: 'inferred' };
const NO_OPTION_SPOT = 'a spot crypto account lists no option contracts';
const NO_BRACKET_BINANCE_US = 'its documented order lists are OCO only (no OTOCO: one entry that opens a pair of exits)';
// Binance's OTOCO takes a LIMIT or LIMIT_MAKER entry; its pending-below types have no LIMIT_MAKER, so a sell bracket's
// take-profit (a buy limit below the entry) has no documented form. Only a buy bracket on a limit entry is asked.
const BINANCE_BRACKET = { bracket: true, bracketTif: ['gtc'], bracketTypes: ['limit'], bracketSides: ['buy'] };
export const VENUES = Object.freeze({
    sim: { mode: 'sim', tif: ['ioc'], types: ALL_TYPES, label: 'sim', noBracket: 'a sim order fills now or expires, so no exit can rest', options: { types: ALL_TYPES, tif: ['ioc'], effect: 'inferred' } },
    'alpaca-paper': { mode: 'paper', paper: true, integration: 'alpaca', family: 'alpaca', tif: STOCK_TIF, types: ALL_TYPES, label: 'Alpaca', symbol: 'AAPL', bracket: true, bracketTif: ['day', 'gtc'], options: ALPACA_OPTIONS },
    alpaca: { mode: 'live', paper: false, integration: 'alpaca', family: 'alpaca', tif: STOCK_TIF, types: ALL_TYPES, label: 'Alpaca', symbol: 'AAPL', bracket: true, bracketTif: ['day', 'gtc'], options: ALPACA_OPTIONS },
    // Coinbase Advanced Trade takes a stop only together with a limit price.
    coinbase: { mode: 'live', paper: false, integration: 'coinbase', family: 'coinbase', tif: ['gtc', 'ioc', 'fok'], marketTif: ['ioc'], stopTif: ['gtc', 'fok'], types: ['market', 'limit', 'stop-limit'], label: 'Coinbase', symbol: 'BTC-USD', bracket: true, bracketTif: ['gtc'], bracketSides: ['buy'], publicBase: 'https://api.coinbase.com', noOption: NO_OPTION_SPOT },
    kraken: { mode: 'live', paper: false, integration: 'kraken', family: 'kraken', tif: ['gtc', 'ioc'], marketTif: ['ioc'], types: ALL_TYPES, label: 'Kraken', symbol: 'XBTUSD', noBracket: 'its conditional close attaches one exit to an entry, not two exits that end each other', publicBase: 'https://api.kraken.com', noOption: NO_OPTION_SPOT },
    'binance-testnet': { mode: 'paper', paper: true, integration: 'binance', family: 'binance', tif: ['gtc', 'ioc', 'fok'], marketTif: ['ioc'], types: ALL_TYPES, label: 'Binance testnet', symbol: 'BTCUSDT', ...BINANCE_BRACKET, publicBase: 'https://testnet.binance.vision', noOption: 'its spot API lists no option contracts (Binance options are a separate account and API, not asked here)' },
    binance: { mode: 'live', paper: false, integration: 'binance', family: 'binance', tif: ['gtc', 'ioc', 'fok'], marketTif: ['ioc'], types: ALL_TYPES, label: 'Binance', symbol: 'BTCUSDT', ...BINANCE_BRACKET, publicBase: 'https://api.binance.com', noOption: 'its spot API lists no option contracts (Binance options are a separate account and API, not asked here)' },
    'binance-us': { mode: 'live', paper: false, integration: 'binance-us', family: 'binance', tif: ['gtc', 'ioc', 'fok'], marketTif: ['ioc'], types: ALL_TYPES, label: 'Binance.US', symbol: 'BTCUSD', noBracket: NO_BRACKET_BINANCE_US, publicBase: 'https://api.binance.us', noOption: NO_OPTION_SPOT },
    'tradier-sandbox': { mode: 'paper', paper: true, integration: 'tradier', family: 'tradier', tif: ['day', 'gtc'], types: ALL_TYPES, label: 'Tradier sandbox', symbol: 'AAPL', bracket: true, options: TRADIER_OPTIONS },
    tradier: { mode: 'live', paper: false, integration: 'tradier', family: 'tradier', tif: ['day', 'gtc'], types: ALL_TYPES, label: 'Tradier', symbol: 'AAPL', bracket: true, options: TRADIER_OPTIONS },
    'ibkr-paper': { mode: 'paper', paper: true, gateway: 'ibkr', family: 'ibkr', tif: ['day', 'gtc', 'ioc'], types: ALL_TYPES, label: 'IBKR', symbol: 'AAPL', bracket: true, options: IBKR_OPTIONS },
    ibkr: { mode: 'live', paper: false, gateway: 'ibkr', family: 'ibkr', tif: ['day', 'gtc', 'ioc'], types: ALL_TYPES, label: 'IBKR', symbol: 'AAPL', bracket: true, options: IBKR_OPTIONS },
});
/** The venues an order can go to at a broker or exchange (every venue but sim). */
export const venueIds = () => Object.keys(VENUES).filter(id => VENUES[id].mode !== 'sim');
/** The order types a venue takes. */
export const typesOf = venue => VENUES[venue]?.types ?? ['market', 'limit'];
/** The order types a venue takes for an option contract (none where it takes no option). */
export const optionTypesOf = venue => VENUES[venue]?.options?.types ?? [];
/**
 * The times in force a venue takes for an order type: a crypto market order is immediate-or-cancel by nature, and a
 * venue whose stop orders take fewer says so (`stopTif`).
 */
export const tifsOf = (venue, type, bracket = false, option = false) => {
    const v = VENUES[venue];
    if (!v) return [];
    if (option) return v.options?.tif ?? [];
    if (bracket && v.bracketTif && !(type === 'market' && v.marketTif)) return v.bracketTif;
    if (type === 'market' && v.marketTif) return v.marketTif;
    if (STOP_TYPES.includes(type) && v.stopTif) return v.stopTif;
    return v.tif ?? [];
};

/**
 * Which venue a platform connection is: its integration's only venue, or — an integration with a paper and a live
 * venue — the one its own `meta.paper` names. null when it does not say; the caller then refuses it and never guesses.
 */
export function venueOfConnection(integrationId, meta) {
    const ids = Object.keys(VENUES).filter(id => VENUES[id].integration === integrationId);
    if (ids.length <= 1) return ids[0] ?? null;
    const paper = typeof meta?.paper === 'boolean' ? meta.paper : null;
    return paper === null ? null : ids.find(id => VENUES[id].paper === paper) ?? null;
}

/**
 * One call to a platform venue through the platform's integration proxy (`POST /v1/integrations/<integration>/call`,
 * api-worker routes/integrations.ts), relative to the platform API; `connection` names which connected account acts.
 * The proxy injects that connection's key, signs with it and targets the host of the connection. This code chooses no
 * key and no host. `act` names what the call is for (the principal, the venue, the grant, the record: `VenueAct`): the
 * proxy holds every venue write to that principal's market grant (api-worker data/market-actions.ts `venueWriteRefusal`).
 */
export function platformCall(venue, spec, connection, act) {
    const v = VENUES[venue];
    if (!v?.integration) throw Error(`${venue} is not a venue reached through the platform`);
    return { method: 'POST', path: `/v1/integrations/${v.integration}/call`, body: { method: spec.method, path: spec.path, ...(spec.query ? { query: spec.query } : {}), ...(spec.body !== undefined ? { body: spec.body } : {}), maxBytes: 400000, ...(connection ? { account: connection } : {}), ...(act ? { act } : {}) } };
}

// ─── reading a venue's words ──────────────────────────────────────────────────────────────────────────────────────

/** A venue's error body in one line, whatever shape it has. */
export function errorText(b) {
    if (b === null || b === undefined) return '';
    if (typeof b === 'string') return text(b, 300);
    const e = b.error_response ?? b.errors ?? b;
    const pick = e.message ?? e.msg ?? e.preview_failure_reason ?? e.failure_reason ?? e.error ?? e.detail;
    if (Array.isArray(pick)) return text(pick.join('; '), 300);
    if (pick && typeof pick === 'object') return errorText(pick);
    return text(pick ?? JSON.stringify(b), 300);
}
const account = (o = {}) => ({ currency: 'USD', value: null, buyingPower: null, cash: null, equity: null, dayChange: null, dayChangePct: null, status: null, ...o });
const position = (o = {}) => ({ sym: '', qty: null, side: 'long', avg: null, price: null, value: null, pl: null, plPct: null, ...o });
/**
 * An order as a venue states it: { ref, client, sym, side, qty, filled, avgPrice, type, limit, tif, status, state,
 * submitted, legs? }. A bracket's `legs` are its exits as the venue states them: { leg, ref, client, filled, avgPrice,
 * status, state }.
 */
function order(o, state) {
    const filled = o.filled ?? 0;
    return { ref: text(o.ref), client: o.client ? text(o.client, 128) : null, sym: text(o.sym, 24), side: o.side === 'sell' ? 'sell' : 'buy', qty: o.qty ?? null, filled, avgPrice: filled > 0 ? o.avgPrice ?? null : null, type: text(o.type, 20), limit: o.limit ?? null, tif: o.tif ? text(o.tif, 10) : null, status: text(o.status, 30), state: state === 'accepted' && filled > 0 ? 'partial' : state, submitted: o.submitted ?? null, ...(o.legs?.length ? { legs: o.legs } : {}), ...(o.attached ? { attached: text(o.attached) } : {}) };
}
function legOf(l, state) {
    const filled = l.filled ?? 0;
    return { leg: l.leg, ref: text(l.ref), client: l.client ? text(l.client, 128) : null, filled, avgPrice: filled > 0 ? l.avgPrice ?? null : null, status: text(l.status, 30), state: state === 'accepted' && filled > 0 ? 'partial' : state, ...(l.shared ? { shared: true } : {}) };
}
const FINAL = ['filled', 'cancelled', 'expired', 'rejected', 'failed'];
/** An order the venue may still act on: its entry, or one of a bracket's exits. */
const resting = o => !FINAL.includes(o.state) || (o.legs ?? []).some(l => !FINAL.includes(l.state));
/** The other side: a bracket's exits close what its entry opened. */
const otherSide = side => side === 'buy' ? 'sell' : 'buy';
/** A bracket leg's client order id where the venue lists each leg as an order of its own (IBKR): the entry's id and -tp or -sl. */
export const legClient = (id, leg) => `${id}-${leg === 'take-profit' ? 'tp' : 'sl'}`;
/**
 * A venue's flat list of orders with each bracket's exits under its entry: an order whose client id is another's and
 * -tp or -sl is that order's leg, not an order of its own.
 */
function nestLegs(list) {
    const byClient = new Map(list.filter(o => o.client).map(o => [o.client, o])), children = new Set();
    for (const o of list) {
        const m = /^(.+)-(tp|sl)$/.exec(o.client ?? ''), parent = m && byClient.get(m[1]);
        if (!parent) continue;
        parent.legs = [...(parent.legs ?? []), legOf({ leg: m[2] === 'tp' ? 'take-profit' : 'stop-loss', ref: o.ref, client: o.client, filled: o.filled, avgPrice: o.avgPrice, status: o.status }, o.state)];
        children.add(o);
    }
    return list.filter(o => !children.has(o));
}
/** A read-back reads at most this many pages of one listing, and asks after at most LOOKUPS orders one by one. */
export const PAGES = 20;
export const LOOKUPS = 100;
/** A venue's own order status → an order state here. A status not named stays `accepted` (open at the venue). */
function stateBy(map) {
    return status => map[String(status ?? '').toLowerCase()] ?? 'accepted';
}
const COMMON = { filled: 'filled', partially_filled: 'partial', canceled: 'cancelled', cancelled: 'cancelled', expired: 'expired', rejected: 'rejected' };
/** US equities: a price of $1 or more steps by a cent, under $1 by a hundredth of a cent (SEC Rule 612). */
const EQUITY_TICK = { tick: '0.01', tickBelow1: '0.0001' };

// ─── the adapters: one per family of venues ───────────────────────────────────────────────────────────────────────
//
//   prelude(read)                 async → ctx (an account number, a gateway's selected account …) before anything
//   instrument(t, read)           async → the venue's id for the symbol when it is not the symbol (IBKR's conid)
//   place(t, id, ctx)             the call that places a ticket; its id is the venue's client order id
//   placed(body)                  a 2xx answer to placing → { state: accepted, ref } | { state: rejected|unknown, error }
//   placeFailure(status, body)    a non-2xx answer that the default (4xx rejected, 5xx unknown) misreads, or null
//   cancel(ref, sym, ctx)         the call that cancels; cancelled(body) → { state: requested } | { state, error }
//   amend(t, ref, ctx)            the call that replaces a resting order's terms (quantity, limit, time in force)
//   amended(body)                 a 2xx answer to amending → { state: requested, ref? } | { state: rejected|unknown|failed, error }
//   amendFailure(status, body)    a non-2xx answer the default (4xx rejected, 5xx unknown) misreads, or null
//   reads(ctx)                    { account, positions, open } calls (the session makes a repeated call once)
//   account(raw) positions(raw) open(raw)         → the account, its positions, its orders
//   byRef(ref, o, ctx) one(raw)                   one order by the venue's id
//   byClient(id, o, ctx) oneByClient(raw, id)     one order by the client order id → the order, null (the venue does
//                                                  not have it: it was not placed) or undefined (cannot tell)
//   fills(since, orders, ctx) readFills(raw)      the venue's own executions (none where it itemizes none: Tradier)
//   next(raw, spec)                               the call for the next page of a listing (open orders, fills), or
//                                                  null on its last page
//   rules(sym, ctx) readRules(raw, sym)           the symbol's rules: { spec } through the platform, { url } public,
//                                                  or { rules } known without asking
//   error(body) missing(status, body)             a 2xx body that is an error (Kraken), and "no such order/symbol"

/** A symbol as an OCC venue (Alpaca, Tradier) writes it: a contract's OCC symbol, else the symbol itself. */
const occSym = sym => { const c = optionOf(sym); return c ? occOf(c) : sym; };
/** A venue's symbol read back: its OCC symbol as the contract's spelling here, else the symbol as the venue wrote it. */
const readSym = s => fromOcc(s) ?? s;
/** What an option order opens or closes, in the side's words (`buy_to_open` …), where the ticket says it. */
const intentOf = t => t.effect ? `${t.side}_to_${t.effect}` : undefined;
/** The rules of a contract where the venue is not asked: whole contracts, the price step the venue judges. */
const OPTION_RULES = { tradable: null, lot: '1' };

// Alpaca Trading API v2 (as old commandagi's trading adapter used it: packages/domain/core/src/trading.ts). The proxy
// targets the host of the connection (paper-api or api .alpaca.markets).
const alpacaState = stateBy({ ...COMMON, replaced: 'cancelled' });
// A bracket's legs, nested under its entry: the limit leg takes the profit, the stop or stop_limit leg stops the loss.
// A leg waiting for its entry to fill is `held`: open at the venue.
const alpacaLegs = o => arr(o?.legs).map(l => legOf({ leg: /^stop/.test(String(l?.type ?? l?.order_type ?? '')) ? 'stop-loss' : 'take-profit', ref: l?.id, client: l?.client_order_id, filled: num(l?.filled_qty) ?? 0, avgPrice: num(l?.filled_avg_price), status: l?.status }, alpacaState(l?.status)));
const alpacaOrder = o => order({ ref: o?.id, client: o?.client_order_id, sym: readSym(o?.symbol), side: o?.side, qty: num(o?.qty), filled: num(o?.filled_qty) ?? 0, avgPrice: num(o?.filled_avg_price), type: o?.type ?? o?.order_type, limit: num(o?.limit_price), tif: o?.time_in_force, status: o?.status, submitted: o?.submitted_at ?? o?.created_at ?? null, legs: alpacaLegs(o) }, alpacaState(o?.status));
const alpaca = {
    // A contract goes by its OCC symbol; what it opens or closes is sent only where the ticket says it.
    place: (t, id) => ({ method: 'POST', path: '/v2/orders', body: { symbol: occSym(t.sym), ...(intentOf(t) ? { position_intent: intentOf(t) } : {}), qty: plain(t.qty), side: t.side, type: t.type.replace('-', '_'), time_in_force: t.tif, ...(LIMIT_TYPES.includes(t.type) ? { limit_price: plain(t.limit) } : {}), ...(STOP_TYPES.includes(t.type) ? { stop_price: plain(t.stop) } : {}), ...(t.takeProfit ? { order_class: 'bracket', take_profit: { limit_price: plain(t.takeProfit) }, stop_loss: { stop_price: plain(t.stopLoss) } } : {}), ...(id ? { client_order_id: id } : {}) } }),
    placed: b => ({ state: 'accepted', ref: text(b?.id ?? b?.client_order_id ?? '') }),
    cancel: ref => ({ method: 'DELETE', path: `/v2/orders/${enc(ref)}` }),
    cancelled: () => ({ state: 'requested' }),
    // Alpaca replaces an order (PATCH /v2/orders/{id}): the replacement is a NEW order and id; the file's order is its
    // client order id, so the read-back still finds the order the file holds.
    amend: (t, ref) => ({ method: 'PATCH', path: `/v2/orders/${enc(ref)}`, body: { qty: plain(t.qty), ...(t.type === 'limit' ? { limit_price: plain(t.limit) } : {}), time_in_force: t.tif } }),
    amended: b => b?.id ? { state: 'requested', ref: text(b.id) } : { state: 'unknown', error: 'the venue answered without an order id' },
    reads: () => ({ account: { method: 'GET', path: '/v2/account' }, positions: { method: 'GET', path: '/v2/positions' }, open: { method: 'GET', path: '/v2/orders', query: { status: 'open', limit: '500', nested: 'true', direction: 'asc' } } }),
    account(raw) {
        const equity = num(raw?.equity), last = num(raw?.last_equity), day = equity !== null && last !== null ? equity - last : null;
        return account({ currency: text(raw?.currency || 'USD', 8), value: num(raw?.portfolio_value) ?? equity, buyingPower: num(raw?.buying_power), cash: num(raw?.cash), equity, dayChange: day, dayChangePct: day !== null && last ? day / last : null, status: raw?.status ? text(raw.status, 40) : null });
    },
    positions: raw => arr(raw).map(p => position({ sym: readSym(text(p?.symbol, 24)), qty: num(p?.qty), side: p?.side === 'short' ? 'short' : 'long', avg: num(p?.avg_entry_price), price: num(p?.current_price), value: num(p?.market_value), pl: num(p?.unrealized_pl), plPct: num(p?.unrealized_plpc) })),
    open: raw => arr(raw).map(alpacaOrder),
    byRef: ref => ({ method: 'GET', path: `/v2/orders/${enc(ref)}`, query: { nested: 'true' } }),
    one: alpacaOrder,
    byClient: id => ({ method: 'GET', path: '/v2/orders:by_client_order_id', query: { client_order_id: id, nested: 'true' } }),
    oneByClient: raw => alpacaOrder(raw),
    fills: since => [{ method: 'GET', path: '/v2/account/activities/FILL', query: { after: since, direction: 'asc', page_size: '100' } }],
    // A full page has a next one: the orders after the last one's submission, the activities after the last one's id.
    next(raw, spec) {
        const list = arr(raw), lastOne = list.at(-1), q = spec.query ?? {};
        if (q.page_size) return list.length >= Number(q.page_size) && lastOne?.id ? { ...spec, query: { ...q, page_token: String(lastOne.id) } } : null;
        return list.length >= Number(q.limit) && (lastOne?.submitted_at ?? lastOne?.created_at) ? { ...spec, query: { ...q, after: lastOne.submitted_at ?? lastOne.created_at } } : null;
    },
    readFills: raw => arr(raw).filter(a => (a?.activity_type ?? 'FILL') === 'FILL' && num(a?.price) !== null && num(a?.qty) > 0).map(a => ({ ref: text(a.id), orderRef: text(a.order_id), sym: text(a.symbol, 24), side: a.side === 'sell' ? 'sell' : 'buy', price: num(a.price), qty: num(a.qty), at: a.transaction_time ?? null })),
    // A contract's rules are its own (GET /v2/options/contracts/{symbol}): whether it trades, and its multiplier.
    rules: sym => ({ spec: { method: 'GET', path: optionOf(sym) ? `/v2/options/contracts/${enc(occSym(sym))}` : `/v2/assets/${enc(sym)}` } }),
    readRules(a, sym) {
        const tradable = a?.tradable !== false && (a?.status ?? 'active') === 'active';
        const why = a?.tradable === false ? 'the venue says it is not tradable' : a?.status && a.status !== 'active' ? `its status is ${text(a.status, 20)}` : null;
        if (optionOf(sym)) return { tradable, why, lot: '1', multiplier: positive(a?.multiplier) };
        if (a?.class === 'crypto') return { tradable, why, tick: positive(a?.price_increment), lot: positive(a?.min_trade_increment), minQty: positive(a?.min_order_size) };
        // A US equity: the sub-penny rule applies. A fraction of a share is allowed only where the venue says the asset
        // is fractionable, and then only as a day order.
        return { tradable, why, ...EQUITY_TICK, lot: a?.fractionable ? '0.000000001' : '1', fractionalTif: a?.fractionable ? ['day'] : null };
    },
};

// Coinbase Advanced Trade (/api/v3/brokerage): the proxy signs each call as an ES256 JWT. It answers placing and
// cancelling with 200; `success` says whether anything happened.
const cbState = stateBy({ open: 'accepted', filled: 'filled', cancelled: 'cancelled', expired: 'expired', failed: 'rejected' });
const cbLeg = cfg => cfg?.limit_limit_gtc ? ['limit', 'gtc', cfg.limit_limit_gtc] : cfg?.limit_limit_fok ? ['limit', 'fok', cfg.limit_limit_fok] : cfg?.sor_limit_ioc ? ['limit', 'ioc', cfg.sor_limit_ioc] : cfg?.limit_limit_gtd ? ['limit', 'gtd', cfg.limit_limit_gtd] : cfg?.stop_limit_stop_limit_gtc ? ['stop-limit', 'gtc', cfg.stop_limit_stop_limit_gtc] : cfg?.stop_limit_stop_limit_fok ? ['stop-limit', 'fok', cfg.stop_limit_stop_limit_fok] : cfg?.stop_limit_stop_limit_gtd ? ['stop-limit', 'gtd', cfg.stop_limit_stop_limit_gtd] : cfg?.market_market_ioc ? ['market', 'ioc', cfg.market_market_ioc] : cfg?.trigger_bracket_gtc ? ['trigger-bracket', 'gtc', cfg.trigger_bracket_gtc] : [null, null, {}];
function cbOrder(o) {
    const [type, tif, leg] = cbLeg(o?.order_configuration);
    return order({ ref: o?.order_id, client: o?.client_order_id, sym: o?.product_id, side: String(o?.side ?? '').toLowerCase(), qty: num(leg.base_size), filled: num(o?.filled_size) ?? 0, avgPrice: num(o?.average_filled_price), type: type ?? String(o?.order_type ?? '').toLowerCase(), limit: num(leg.limit_price), tif, status: o?.status, submitted: o?.created_time ?? null, attached: o?.attached_order_id || null }, cbState(o?.status));
}
const CB_CASH = ['USD', 'USDC'];
const coinbase = {
    place: (t, id) => {
        const size = { base_size: plain(t.qty) };
        const cfg = t.type === 'market' ? { market_market_ioc: size }
            : t.type === 'stop-limit' ? { [`stop_limit_stop_limit_${t.tif}`]: { ...size, limit_price: plain(t.limit), stop_price: plain(t.stop) } }
                : t.tif === 'gtc' ? { limit_limit_gtc: { ...size, limit_price: plain(t.limit), post_only: false } } : t.tif === 'fok' ? { limit_limit_fok: { ...size, limit_price: plain(t.limit) } } : { sor_limit_ioc: { ...size, limit_price: plain(t.limit) } };
        // Attached exits: one trigger bracket (a limit sell at the take-profit, a stop that sells at the stop-loss) of the
        // entry's own size, which the venue places when the entry fills. A size is not sent: the venue gives it the entry's.
        const attached = t.takeProfit ? { attached_order_configuration: { trigger_bracket_gtc: { limit_price: plain(t.takeProfit), stop_trigger_price: plain(t.stopLoss) } } } : {};
        return { method: 'POST', path: '/api/v3/brokerage/orders', body: { client_order_id: id, product_id: t.sym, side: t.side.toUpperCase(), order_configuration: cfg, ...attached } };
    },
    placed: b => b?.success === true && b.success_response?.order_id ? { state: 'accepted', ref: text(b.success_response.order_id) } : { state: 'rejected', error: `the venue did not take it: ${errorText(b)}` },
    cancel: ref => ({ method: 'POST', path: '/api/v3/brokerage/orders/batch_cancel', body: { order_ids: [ref] } }),
    cancelled: b => { const r = arr(b?.results)[0]; return r?.success === true ? { state: 'requested' } : { state: 'rejected', error: `the venue did not take the cancel: ${text(r?.failure_reason ?? errorText(b))}` }; },
    // Coinbase edits a resting limit order's size and price in place (POST /api/v3/brokerage/orders/edit) and answers
    // asynchronously: its answer is the venue taking the edit; the read-back says what the order is now.
    amend: (t, ref) => ({ method: 'POST', path: '/api/v3/brokerage/orders/edit', body: { order_id: ref, size: plain(t.qty), ...(t.type === 'limit' ? { price: plain(t.limit) } : {}) } }),
    amended: b => b?.success === true ? { state: 'requested', ...(b.order_id ? { ref: text(b.order_id) } : {}) } : { state: 'rejected', error: `the venue did not take the amendment: ${errorText(b)}` },
    reads: () => { const accounts = { method: 'GET', path: '/api/v3/brokerage/accounts', query: { limit: '250' } }; return { account: accounts, positions: accounts, open: { method: 'GET', path: '/api/v3/brokerage/orders/historical/batch', query: { order_status: 'OPEN', limit: '100' } } }; },
    account(raw) {
        let cash = null;
        for (const a of arr(raw?.accounts)) if (CB_CASH.includes(a?.currency)) cash = (cash ?? 0) + (num(a?.available_balance?.value) ?? 0);
        return account({ cash, buyingPower: cash });
    },
    positions: raw => arr(raw?.accounts).map(a => ({ sym: text(a?.currency, 24), qty: (num(a?.available_balance?.value) ?? 0) + (num(a?.hold?.value) ?? 0) })).filter(p => p.qty > 0 && !CB_CASH.includes(p.sym)).map(p => position(p)),
    open: raw => arr(raw?.orders).map(cbOrder),
    byRef: ref => ({ method: 'GET', path: `/api/v3/brokerage/orders/historical/${enc(ref)}` }),
    one: raw => raw?.order ? cbOrder(raw.order) : null,
    // Coinbase has no lookup by client order id, so search the orders since placing. An order absent from a list with
    // no more pages is an order that the venue does not have.
    byClient: (id, o) => ({ method: 'GET', path: '/api/v3/brokerage/orders/historical/batch', query: { start_date: new Date(o.t - 60000).toISOString(), limit: '1000' } }),
    oneByClient: (raw, id) => { const o = arr(raw?.orders).find(x => x?.client_order_id === id); return o ? cbOrder(o) : raw?.has_next ? undefined : null; },
    fills: since => [{ method: 'GET', path: '/api/v3/brokerage/orders/historical/fills', query: { start_sequence_timestamp: since, limit: '100', sort_by: 'TRADE_TIME' } }],
    next: (raw, spec) => raw?.cursor && (raw.has_next ?? true) && (arr(raw.fills).length || arr(raw.orders).length) ? { ...spec, query: { ...spec.query, cursor: String(raw.cursor) } } : null,
    readFills: raw => arr(raw?.fills).map(f => { const price = num(f?.price), size = num(f?.size); return { ref: text(f?.entry_id ?? f?.trade_id), orderRef: text(f?.order_id), sym: text(f?.product_id, 24), side: String(f?.side).toLowerCase() === 'sell' ? 'sell' : 'buy', price, qty: f?.size_in_quote && price ? size / price : size, at: f?.trade_time ?? null }; }).filter(f => f.price !== null && f.qty > 0),
    rules: (sym, v) => ({ url: `${v.publicBase}/api/v3/brokerage/market/products/${enc(sym)}` }),
    readRules: p => {
        const off = p?.trading_disabled || p?.is_disabled || p?.cancel_only || (p?.status && p.status !== 'online');
        // The product states its own last price: a market order's notional is judged at it, not at the file's price.
        return { tradable: !off, why: off ? `its status is ${text(p?.status || 'disabled', 20)}${p?.cancel_only ? ' (cancel only)' : ''}` : null, marketOk: !p?.limit_only, tick: positive(p?.price_increment ?? p?.quote_increment), lot: positive(p?.base_increment), minQty: positive(p?.base_min_size), maxQty: positive(p?.base_max_size), minNotional: positive(p?.quote_min_size), last: positiveNum(p?.price) };
    },
    /**
     * A bracket's exits are ONE attached order (the entry's `attached_order_id`) that carries both prices: both exits
     * share its venue id, and a cancel of either ends both. A fill is the take-profit when it is at or above the bracket's limit price and the
     * stop-loss when it is at or below its stop price; a fill between them is not attributed (both exits stay `unknown`).
     */
    async legs(one, o, read) {
        if (!o?.takeProfit) return null;
        const mk = (leg, x, state) => legOf({ leg, ref: x.ref, client: x.client, filled: x.filled, avgPrice: x.avgPrice, status: x.status, shared: true }, state);
        // Until the entry has filled in full it has no attached order: the exits stay as the file has them.
        if (!one.attached) return [];
        const raw = await read({ method: 'GET', path: `/api/v3/brokerage/orders/historical/${enc(one.attached)}` });
        const x = raw?.order ? cbOrder(raw.order) : null, cfg = raw?.order?.order_configuration?.trigger_bracket_gtc;
        if (!x) return [];
        if (x.state !== 'filled' && !(x.filled > 0)) return ['take-profit', 'stop-loss'].map(leg => mk(leg, x, x.state));
        const px = x.avgPrice, tp = num(cfg?.limit_price), sl = num(cfg?.stop_trigger_price);
        const won = px !== null && tp !== null && px >= tp ? 'take-profit' : px !== null && sl !== null && px <= sl ? 'stop-loss' : null;
        return ['take-profit', 'stop-loss'].map(leg => !won ? legOf({ leg, ref: x.ref, status: 'unattributed', shared: true }, 'unknown')
            : leg === won ? mk(leg, x, x.state) : mk(leg, { ...x, filled: 0, avgPrice: null }, x.state === 'filled' ? 'cancelled' : 'accepted'));
    },
    missing: status => status === 404,
};

// Kraken spot REST: a private call is a POST of a form that the proxy signs (HMAC-SHA512 with a nonce). Every answer
// is 200 `{ error: [], result }`; the error list says what went wrong.
const krState = stateBy({ pending: 'accepted', open: 'accepted', closed: 'filled', canceled: 'cancelled', expired: 'expired' });
const krOrder = (txid, o) => order({ ref: txid, client: o?.cl_ord_id, sym: o?.descr?.pair, side: o?.descr?.type, qty: num(o?.vol), filled: num(o?.vol_exec) ?? 0, avgPrice: num(o?.price) || null, type: o?.descr?.ordertype, limit: o?.descr?.ordertype === 'limit' ? num(o?.descr?.price) : null, tif: o?.timeinforce ? String(o.timeinforce).toLowerCase() : null, status: o?.status, submitted: iso(num(o?.opentm) === null ? null : num(o.opentm) * 1000) }, krState(o?.status));
/** Kraken's errors that mean its engine did not answer: the order may or may not be placed. */
const krUnsure = errors => errors.some(e => /^EService:|^EGeneral:Internal|^EAPI:.*timeout/i.test(e));
const krErrors = b => arr(b?.error).map(String);
const kraken = {
    // A stop-loss carries its trigger in `price`; a stop-loss-limit carries the limit in `price` and the trigger in `price2`.
    place: (t, id) => ({
        method: 'POST', path: '/0/private/AddOrder',
        body: {
            pair: t.sym, type: t.side, ordertype: t.type === 'stop' ? 'stop-loss' : t.type === 'stop-limit' ? 'stop-loss-limit' : t.type, volume: plain(t.qty),
            ...(t.type === 'stop' ? { price: plain(t.stop), timeinforce: t.tif.toUpperCase() } : {}),
            ...(t.type === 'stop-limit' ? { price: plain(t.limit), price2: plain(t.stop), timeinforce: t.tif.toUpperCase() } : {}),
            ...(t.type === 'limit' ? { price: plain(t.limit), timeinforce: t.tif.toUpperCase() } : {}),
            ...(id ? { cl_ord_id: id } : {}),
        },
    }),
    placed: b => { const e = krErrors(b); return e.length ? { state: krUnsure(e) ? 'unknown' : 'rejected', error: `the venue answered ${e.join('; ')}` } : arr(b?.result?.txid)[0] ? { state: 'accepted', ref: text(arr(b.result.txid)[0]) } : { state: 'unknown', error: 'the venue answered without an order id' }; },
    cancel: ref => ({ method: 'POST', path: '/0/private/CancelOrder', body: { txid: ref } }),
    cancelled: b => { const e = krErrors(b); return e.length ? { state: krUnsure(e) ? 'unknown' : 'rejected', error: `the venue answered ${e.join('; ')}` } : num(b?.result?.count) > 0 ? { state: 'requested' } : { state: 'rejected', error: 'the venue found nothing to cancel' }; },
    // Kraken amends a resting order in place (POST /0/private/AmendOrder): its result states ok with the order's id, or
    // err with a reason.
    amend: (t, ref) => ({ method: 'POST', path: '/0/private/AmendOrder', body: { txid: ref, order_qty: plain(t.qty), ...(t.type === 'limit' ? { limit_price: plain(t.limit) } : {}) } }),
    amended: b => {
        const e = krErrors(b);
        if (e.length) return { state: krUnsure(e) ? 'unknown' : 'rejected', error: `the venue answered ${e.join('; ')}` };
        const r = b?.result;
        if (r?.status === 'ok') return { state: 'requested', ...(r.order_id ? { ref: text(r.order_id) } : {}) };
        return { state: 'rejected', error: `the venue answered ${text(r?.reason ?? r?.status ?? errorText(b), 200)}` };
    },
    reads: () => { const bal = { method: 'POST', path: '/0/private/Balance' }; return { account: bal, positions: bal, open: { method: 'POST', path: '/0/private/OpenOrders' } }; },
    error: b => krErrors(b).join('; ') || null,
    body: b => b?.result,
    account: r => { const cash = num(r?.ZUSD ?? r?.USD); return account({ cash, buyingPower: cash }); },
    positions: r => Object.entries(r && typeof r === 'object' ? r : {}).map(([k, v]) => ({ sym: text(k, 24), qty: num(v) })).filter(p => p.qty > 0 && !['ZUSD', 'USD'].includes(p.sym)).map(p => position(p)),
    open: r => Object.entries(r?.open ?? {}).map(([k, o]) => krOrder(k, o)),
    byRef: ref => ({ method: 'POST', path: '/0/private/QueryOrders', body: { txid: ref } }),
    one: (r, ref) => r?.[ref] ? krOrder(ref, r[ref]) : null,
    byClient: id => ({ method: 'POST', path: '/0/private/ClosedOrders', body: { cl_ord_id: id } }),
    oneByClient: (r, id) => { const hit = Object.entries(r?.closed ?? {}).find(([, o]) => o?.cl_ord_id === id); return hit ? krOrder(hit[0], hit[1]) : null; },
    fills: since => [{ method: 'POST', path: '/0/private/TradesHistory', body: { start: String(Math.floor(Date.parse(since) / 1000)) } }],
    // TradesHistory answers 50 a call and the count of all: the next page starts at the offset read so far.
    next(r, spec) {
        const seen = Number(spec.body?.ofs ?? 0) + Object.keys(r?.trades ?? {}).length;
        return spec.path === '/0/private/TradesHistory' && seen > Number(spec.body?.ofs ?? 0) && seen < num(r?.count) ? { ...spec, body: { ...spec.body, ofs: String(seen) } } : null;
    },
    readFills: r => Object.entries(r?.trades ?? {}).map(([id, x]) => ({ ref: text(id), orderRef: text(x?.ordertxid), sym: text(x?.pair, 24), side: x?.type === 'sell' ? 'sell' : 'buy', price: num(x?.price), qty: num(x?.vol), at: iso(num(x?.time) === null ? null : num(x.time) * 1000) })).filter(f => f.price !== null && f.qty > 0),
    rules: (sym, v) => ({ url: `${v.publicBase}/0/public/AssetPairs?pair=${enc(sym)}` }),
    readRules: b => {
        const e = krErrors(b);
        if (e.some(x => /Unknown asset pair/i.test(x))) return null;
        if (e.length) throw Error(`the venue answered ${e.join('; ')}`);
        const p = Object.values(b?.result ?? {})[0];
        if (!p) return null;
        const status = p.status ?? 'online';
        return { tradable: status === 'online' || status === 'limit_only' || status === 'post_only', why: `its status is ${text(status, 20)}`, marketOk: status === 'online', tick: positive(p.tick_size), lot: Number.isInteger(p.lot_decimals) ? plain(10 ** -p.lot_decimals) : null, minQty: positive(p.ordermin), minNotional: positive(p.costmin) };
    },
    // The pair's last trade (a market order's notional is judged at it, not at the file's price).
    price: (sym, v) => ({ url: `${v.publicBase}/0/public/Ticker?pair=${enc(sym)}` }),
    readPrice: b => { const e = krErrors(b); if (e.length) return null; const p = Object.values(b?.result ?? {})[0]; return num(p?.c?.[0]); },
    missing: (status, b) => status === 404 || krErrors(b).some(e => /EOrder:(Unknown|Invalid) order|EQuery:Unknown asset pair|EGeneral:Unknown asset pair/i.test(e)),
};

// Binance spot (and Binance.US, the same /api/v3): every parameter goes in the query; the proxy signs it (HMAC-SHA256).
const bnState = stateBy({ ...COMMON, expired_in_match: 'expired', pending_cancel: 'accepted' });
const bnOrder = o => { const filled = num(o?.executedQty) ?? 0; return order({ ref: o?.orderId, client: o?.clientOrderId, sym: o?.symbol, side: String(o?.side).toLowerCase(), qty: num(o?.origQty), filled, avgPrice: filled > 0 && num(o?.cummulativeQuoteQty) !== null ? num(o.cummulativeQuoteQty) / filled : null, type: String(o?.type ?? '').toLowerCase(), limit: String(o?.type).includes('LIMIT') ? num(o?.price) : null, tif: o?.timeInForce ? String(o.timeInForce).toLowerCase() : null, status: o?.status, submitted: iso(o?.time) }, bnState(o?.status)); };
const bnFilter = (s, type) => arr(s?.filters).find(f => f?.filterType === type) ?? {};
const binance = {
    // Binance's stop words: STOP_LOSS takes the trigger alone, STOP_LOSS_LIMIT the limit and the trigger.
    // A bracket is one OTOCO order list: the working entry (a LIMIT) goes on the book, and when it is filled in full its
    // two pending orders — a LIMIT_MAKER above (the take-profit) and a STOP_LOSS below (the stop-loss) — form an OCO pair.
    // The entry takes the order's id; the list and the exits take names made from it, so a read-back finds each.
    place: (t, id) => t.takeProfit ? {
        method: 'POST', path: '/api/v3/orderList/otoco',
        query: {
            symbol: t.sym, listClientOrderId: `${id}-l`, newOrderRespType: 'ACK',
            workingType: 'LIMIT', workingSide: t.side.toUpperCase(), workingClientOrderId: id, workingPrice: plain(t.limit), workingQuantity: plain(t.qty), workingTimeInForce: t.tif.toUpperCase(),
            pendingSide: otherSide(t.side).toUpperCase(), pendingQuantity: plain(t.qty),
            pendingAboveType: 'LIMIT_MAKER', pendingAboveClientOrderId: legClient(id, 'take-profit'), pendingAbovePrice: plain(t.takeProfit),
            pendingBelowType: 'STOP_LOSS', pendingBelowClientOrderId: legClient(id, 'stop-loss'), pendingBelowStopPrice: plain(t.stopLoss),
        },
    } : ({
        method: 'POST', path: '/api/v3/order',
        query: {
            symbol: t.sym, side: t.side.toUpperCase(), type: t.type === 'stop' ? 'STOP_LOSS' : t.type === 'stop-limit' ? 'STOP_LOSS_LIMIT' : t.type.toUpperCase(), quantity: plain(t.qty),
            ...(LIMIT_TYPES.includes(t.type) ? { price: plain(t.limit), timeInForce: t.tif.toUpperCase() } : {}),
            ...(STOP_TYPES.includes(t.type) ? { stopPrice: plain(t.stop) } : {}),
            ...(id ? { newClientOrderId: id } : {}), newOrderRespType: 'ACK',
        },
    }),
    // An order list answers its orders, the working one first.
    placed: b => { const id = b?.orderId ?? b?.orders?.[0]?.orderId; return id !== undefined ? { state: 'accepted', ref: text(id) } : { state: 'unknown', error: 'the venue answered without an order id' }; },
    // -1007: "timeout waiting for response from backend server; send status unknown; execution status unknown".
    placeFailure: (status, b) => b?.code === -1007 ? { state: 'unknown', error: `the venue answered ${status}: ${errorText(b)}` } : null,
    cancel: (ref, sym) => ({ method: 'DELETE', path: '/api/v3/order', query: { symbol: sym, orderId: ref } }),
    cancelled: () => ({ state: 'requested' }),
    // Binance has no edit: it cancels and replaces (PUT /api/v3/order, cancelReplace). STOP_ON_FAILURE: the old order is
    // kept when the new one is refused by the venue's own check.
    amend: (t, ref) => ({ method: 'PUT', path: '/api/v3/order', query: { symbol: t.sym, side: t.side.toUpperCase(), type: t.type.toUpperCase(), cancelReplaceMode: 'STOP_ON_FAILURE', quantity: plain(t.qty), ...(t.type === 'limit' ? { price: plain(t.limit), timeInForce: t.tif.toUpperCase() } : {}), orderId: ref } }),
    amended: b => {
        if (b?.newOrderResult === 'SUCCESS' && b?.newOrderResponse?.orderId !== undefined) return { state: 'requested', ref: text(b.newOrderResponse.orderId) };
        // The cancel took and the replacement did not: NOTHING rests now, and the file must say so rather than let the
        // person believe the old order is still there.
        if (b?.cancelResult === 'SUCCESS') return { state: 'failed', error: `the venue cancelled the order and did not place the amended one: ${errorText(b?.newOrderResponse ?? b)}` };
        return { state: 'rejected', error: `the venue did not take the amendment: ${errorText(b)}` };
    },
    amendFailure: (status, b) => b?.code === -1007 ? { state: 'unknown', error: `the venue answered ${status}: ${errorText(b)}; the cancel and the replacement may or may not have happened — read it back` } : null,
    reads: () => { const acct = { method: 'GET', path: '/api/v3/account' }; return { account: acct, positions: acct, open: { method: 'GET', path: '/api/v3/openOrders' } }; },
    account: raw => { const cash = arr(raw?.balances).filter(b => ['USDT', 'USD', 'USDC'].includes(b?.asset)).reduce((a, b) => a === null ? num(b.free) : a + (num(b.free) ?? 0), null); return account({ currency: 'USD', cash, buyingPower: cash, status: raw?.canTrade === false ? 'cannot trade' : raw?.accountType ? text(raw.accountType, 40) : null }); },
    positions: raw => arr(raw?.balances).map(b => ({ sym: text(b?.asset, 24), qty: (num(b?.free) ?? 0) + (num(b?.locked) ?? 0) })).filter(p => p.qty > 0 && !['USDT', 'USD', 'USDC'].includes(p.sym)).map(p => position(p)),
    open: raw => nestLegs(arr(raw).map(bnOrder)),
    // A bracket's exits are orders of their own, listed after their entry: the orders from the entry's id on name them.
    byRef: (ref, o) => o?.takeProfit ? { method: 'GET', path: '/api/v3/allOrders', query: { symbol: o.sym, orderId: ref, limit: '10' } } : { method: 'GET', path: '/api/v3/order', query: { symbol: o.sym, orderId: ref } },
    one: (raw, ref) => Array.isArray(raw) ? nestLegs(raw.map(bnOrder)).find(x => x.ref === String(ref)) ?? null : bnOrder(raw),
    byClient: (id, o) => ({ method: 'GET', path: '/api/v3/order', query: { symbol: o.sym, origClientOrderId: id } }),
    oneByClient: raw => bnOrder(raw),
    fills: (since, orders) => [...new Set(orders.map(o => o.sym))].map(symbol => ({ method: 'GET', path: '/api/v3/myTrades', query: { symbol, startTime: String(Date.parse(since)), limit: '1000' } })),
    // A full page of trades has a next one: from the trade after the last (fromId replaces the start time).
    next: (raw, spec) => { const list = arr(raw); if (spec.path !== '/api/v3/myTrades' || list.length < Number(spec.query.limit) || list.at(-1)?.id === undefined) return null; const { startTime, ...q } = spec.query; return { ...spec, query: { ...q, fromId: String(Number(list.at(-1).id) + 1) } }; },
    readFills: raw => arr(raw).map(x => ({ ref: `${text(x?.symbol, 24)}:${text(x?.id)}`, orderRef: text(x?.orderId), sym: text(x?.symbol, 24), side: x?.isBuyer ? 'buy' : 'sell', price: num(x?.price), qty: num(x?.qty), at: iso(x?.time) })).filter(f => f.price !== null && f.qty > 0),
    rules: (sym, v) => ({ url: `${v.publicBase}/api/v3/exchangeInfo?symbol=${enc(sym)}` }),
    readRules: b => {
        const s = arr(b?.symbols)[0];
        if (!s) return null;
        const price = bnFilter(s, 'PRICE_FILTER'), lot = bnFilter(s, 'LOT_SIZE'), nf = bnFilter(s, 'NOTIONAL'), mn = bnFilter(s, 'MIN_NOTIONAL');
        const types = arr(s.orderTypes);
        return { tradable: s.status === 'TRADING', why: `its status is ${text(s.status, 20)}`, marketOk: !types.length || types.includes('MARKET'), tick: positive(price.tickSize), minPrice: positive(price.minPrice), maxPrice: positive(price.maxPrice), lot: positive(lot.stepSize), minQty: positive(lot.minQty), maxQty: positive(lot.maxQty), minNotional: positive(nf.minNotional ?? mn.minNotional), maxNotional: positive(nf.maxNotional), minNotionalMarket: nf.applyMinToMarket ?? mn.applyToMarket ?? true, avgPriceMins: num(nf.avgPriceMins ?? mn.avgPriceMins) ?? 0 };
    },
    // Binance judges a market order's notional at the symbol's average price over `avgPriceMins` minutes (0: its last
    // trade), not at the file's price.
    price: (sym, v, r) => ({ url: r?.avgPriceMins > 0 ? `${v.publicBase}/api/v3/avgPrice?symbol=${enc(sym)}` : `${v.publicBase}/api/v3/ticker/price?symbol=${enc(sym)}` }),
    readPrice: b => num(b?.price),
    missing: (status, b) => status === 404 || (status === 400 && (b?.code === -2013 || b?.code === -1121)),
};

// Tradier brokerage (/v1): a bearer token; writes are forms. An account's calls are under its account number, which
// the session reads first from the profile. Tradier lists no executions, so the host records no fill from it. The
// session reads the filled quantity and average price back on the order.
const trState = stateBy({ ...COMMON, error: 'rejected', pending_cancel: 'accepted' });
// An OTOCO order lists its three orders as `leg`: the first is the entry, the limit one takes the profit, the stop one
// stops the loss. The entry's own terms and state are the order's.
function trOrder(o) {
    const legs = String(o?.class) === 'otoco' ? arr(o?.leg) : [], e = legs[0] ?? o;
    const exits = legs.slice(1).map(x => legOf({ leg: String(x?.type).startsWith('stop') ? 'stop-loss' : 'take-profit', ref: x?.id, filled: num(x?.exec_quantity) ?? 0, avgPrice: num(x?.avg_fill_price), status: x?.status }, trState(x?.status)));
    return order({ ref: o?.id, client: o?.tag, sym: e?.option_symbol ? readSym(e.option_symbol) : e?.symbol ?? o?.symbol, side: String(e?.side ?? '').startsWith('sell') ? 'sell' : 'buy', qty: num(e?.quantity), filled: num(e?.exec_quantity) ?? 0, avgPrice: num(e?.avg_fill_price), type: e?.type, limit: e?.type === 'limit' ? num(e?.price) : null, tif: e?.duration ?? o?.duration, status: e?.status, submitted: o?.create_date ?? e?.create_date ?? null, legs: exits }, trState(e?.status));
}
/**
 * A bracket at Tradier is one OTOCO order: the entry, then a limit and a stop on the other side. A sell bracket opens a
 * short (`sell_short`), and its exits cover it (`buy_to_cover`).
 */
function trBracket(t, id) {
    const exit = t.side === 'buy' ? 'sell' : 'buy_to_cover';
    const legs = [{ side: t.side === 'buy' ? 'buy' : 'sell_short', type: t.type, ...(t.type === 'limit' ? { price: plain(t.limit) } : {}) }, { side: exit, type: 'limit', price: plain(t.takeProfit) }, { side: exit, type: 'stop', stop: plain(t.stopLoss) }];
    return form({ class: 'otoco', duration: t.tif, tag: id, ...Object.fromEntries(legs.flatMap(({ side, type, ...px }, i) => [[`symbol[${i}]`, t.sym], [`side[${i}]`, side], [`quantity[${i}]`, plain(t.qty)], [`type[${i}]`, type], ...Object.entries(px).map(([k, v]) => [`${k}[${i}]`, v])])) });
}
function trOption(t, id) {
    const c = optionOf(t.sym);
    return form({ class: 'option', symbol: c.underlying, option_symbol: occOf(c), side: intentOf(t), quantity: plain(t.qty), type: t.type.replace('-', '_'), duration: t.tif, price: LIMIT_TYPES.includes(t.type) ? plain(t.limit) : undefined, stop: STOP_TYPES.includes(t.type) ? plain(t.stop) : undefined, tag: id });
}
const form = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();
const tradier = {
    prelude: async read => {
        const p = await read({ method: 'GET', path: '/v1/user/profile' });
        const a = arr(p?.profile?.account).find(x => x?.account_number);
        if (!a) throw Error('the venue\'s profile names no account');
        return { account: String(a.account_number), label: String(a.account_number) };
    },
    // A contract is an order of class option: the underlying, the OCC symbol, and a side that says it opens or closes.
    place: (t, id, c) => ({ method: 'POST', path: `/v1/accounts/${enc(c.account)}/orders`, body: t.takeProfit ? trBracket(t, id) : optionOf(t.sym) ? trOption(t, id) : form({ class: 'equity', symbol: t.sym, side: t.side, quantity: plain(t.qty), type: t.type.replace('-', '_'), duration: t.tif, price: LIMIT_TYPES.includes(t.type) ? plain(t.limit) : undefined, stop: STOP_TYPES.includes(t.type) ? plain(t.stop) : undefined, tag: id }) }),
    placed: b => b?.order?.id !== undefined ? { state: 'accepted', ref: text(b.order.id) } : { state: 'rejected', error: `the venue did not take it: ${errorText(b)}` },
    cancel: (ref, _sym, c) => ({ method: 'DELETE', path: `/v1/accounts/${enc(c.account)}/orders/${enc(ref)}` }),
    cancelled: b => b?.order?.id !== undefined ? { state: 'requested' } : { state: 'rejected', error: `the venue did not take the cancel: ${errorText(b)}` },
    // Tradier changes a resting order's price, quantity, type and duration in place (POST the order's own path).
    amend: (t, ref, c) => ({ method: 'POST', path: `/v1/accounts/${enc(c.account)}/orders/${enc(ref)}`, body: form({ type: t.type, duration: t.tif, quantity: plain(t.qty), price: t.type === 'limit' ? plain(t.limit) : undefined }) }),
    amended: b => b?.order?.id !== undefined ? { state: 'requested', ref: text(b.order.id) } : { state: 'rejected', error: `the venue did not take the amendment: ${errorText(b)}` },
    reads: c => ({ account: { method: 'GET', path: `/v1/accounts/${enc(c.account)}/balances` }, positions: { method: 'GET', path: `/v1/accounts/${enc(c.account)}/positions` }, open: { method: 'GET', path: `/v1/accounts/${enc(c.account)}/orders`, query: { includeTags: 'true' } } }),
    account: raw => { const b = raw?.balances ?? {}; return account({ value: num(b.total_equity), equity: num(b.total_equity), cash: num(b.total_cash), buyingPower: num(b.margin?.stock_buying_power ?? b.cash?.cash_available ?? b.pdt?.stock_buying_power), status: b.account_type ? text(b.account_type, 40) : null }); },
    positions: raw => arr(raw?.positions === 'null' ? null : raw?.positions?.position).map(p => { const qty = num(p?.quantity), cost = num(p?.cost_basis); return position({ sym: readSym(text(p?.symbol, 24)), qty, side: qty < 0 ? 'short' : 'long', avg: qty && cost !== null ? Math.abs(cost / qty) : null }); }),
    open: raw => arr(raw?.orders === 'null' ? null : raw?.orders?.order).map(trOrder).filter(resting),
    byRef: (ref, _o, c) => ({ method: 'GET', path: `/v1/accounts/${enc(c.account)}/orders/${enc(ref)}`, query: { includeTags: 'true' } }),
    one: raw => raw?.order ? trOrder(raw.order) : null,
    // Search the account's orders of the day by tag. An order absent from that list is not proof that it was never placed.
    byClient: (_id, _o, c) => ({ method: 'GET', path: `/v1/accounts/${enc(c.account)}/orders`, query: { includeTags: 'true' } }),
    oneByClient: (raw, id) => { const o = arr(raw?.orders === 'null' ? null : raw?.orders?.order).find(x => x?.tag === id); return o ? trOrder(o) : undefined; },
    rules: sym => ({ rules: optionOf(sym) ? OPTION_RULES : { tradable: null, ...EQUITY_TICK, lot: '1' } }),
};

// Interactive Brokers' Client Portal Web API, through the Client Portal Gateway that the account's person runs and logs
// in to on this computer (https://localhost:5000 by default; settings `market.ibkrGateway`). The gateway holds the
// session; no key passes through commandagi. The logged-in account says paper or live (`isPaper`).
const ibState = stateBy({ filled: 'filled', cancelled: 'cancelled', apicancelled: 'cancelled' });
function ibOrder(o) {
    const side = String(o?.side ?? '').toUpperCase();
    const type = String(o?.orderType ?? o?.order_type ?? o?.origOrderType ?? '').toUpperCase();
    return order({ ref: o?.orderId ?? o?.order_id, client: o?.order_ref ?? o?.cOID, sym: o?.ticker ?? o?.symbol, side: side === 'SELL' || side === 'S' ? 'sell' : 'buy', qty: num(o?.totalSize ?? o?.total_size ?? o?.size), filled: num(o?.filledQuantity ?? o?.cum_fill) ?? 0, avgPrice: num(o?.avgPrice ?? o?.average_price), type: type.startsWith('L') ? 'limit' : type.startsWith('M') ? 'market' : type.toLowerCase(), limit: num(o?.price ?? o?.limit_price), tif: o?.timeInForce ?? o?.tif ?? null, status: o?.status ?? o?.order_status, submitted: iso(o?.lastExecutionTime_r) }, ibState(o?.status ?? o?.order_status));
}
const ibAmount = x => num(x?.amount ?? x);
const ibAccepted = b => {
    const first = arr(b)[0] ?? {};
    if (first.order_id !== undefined) return { state: 'requested', ref: text(first.order_id) };
    // The gateway holds the order until someone answers a question. This code answers no question for anyone, so the
    // order is not placed (the account's person can turn such questions off in the gateway: /iserver/questions/suppress).
    if (first.id !== undefined && first.message) return { state: 'rejected', error: `the venue asks a question that is not answered here, so it was not placed: ${text(arr(first.message).join(' '), 280)}` };
    return { state: 'rejected', error: `the venue did not take it: ${errorText(b?.error ? b : first)}` };
};
const ibkr = {
    prelude: async read => {
        const auth = await read({ method: 'POST', path: '/iserver/auth/status' });
        if (!auth?.authenticated) throw Error('the IBKR gateway\'s session is not logged in: log in to it (its address, https://localhost:5000 by default, in a browser), then place the order again');
        const a = await read({ method: 'GET', path: '/iserver/accounts' });
        const accounts = arr(a?.accounts).map(String);
        const selected = a?.selectedAccount ? String(a.selectedAccount) : accounts[0];
        if (!selected) throw Error('the IBKR gateway names no account');
        await read({ method: 'GET', path: '/portfolio/accounts' }); // the portfolio calls need this call first
        return { account: selected, label: selected, accounts, paper: typeof a?.isPaper === 'boolean' ? a.isPaper : null };
    },
    /** A US stock's contract id: a number is one already; a symbol must name exactly one US stock contract. */
    instrument: async (t, read) => {
        if (/^\d+$/.test(t.sym)) return ibkrStockId(t.sym, read);
        const c = optionOf(t.sym);
        if (c) return ibkrOption(c, t.sym, read);
        const r = await read({ method: 'GET', path: '/trsrv/stocks', query: { symbols: t.sym } });
        const us = arr(r?.[t.sym]).flatMap(s => arr(s?.contracts)).filter(c => c?.isUS && c?.conid);
        if (us.length !== 1) throw Error(us.length ? `${t.sym} names ${us.length} US stock contracts at IBKR (${us.map(c => `${c.conid} on ${c.exchange}`).join(', ')}); place the order by its contract id` : `IBKR lists no US stock ${t.sym}`);
        return String(us[0].conid);
    },
    // An IBKR stop carries its trigger in `price`; a stop limit carries the limit in `price` and the trigger in `auxPrice`.
    // A bracket is the parent order and two child orders that name it (`parentId`, the parent's cOID): a limit that takes
    // the profit and a stop that stops the loss, on the other side. Each child's cOID is the parent's and -tp or -sl.
    place: (t, id, c) => {
        const base = { acctId: c.account, conid: Number(c.instrument), quantity: wireNumber(t.qty), tif: t.tif.toUpperCase() };
        const entry = { ...base, cOID: id, orderType: t.type === 'limit' ? 'LMT' : t.type === 'stop' ? 'STP' : t.type === 'stop-limit' ? 'STP LMT' : 'MKT', side: t.side.toUpperCase(), ...(t.type === 'limit' || t.type === 'stop-limit' ? { price: wireNumber(t.limit) } : {}), ...(t.type === 'stop' ? { price: wireNumber(t.stop) } : {}), ...(t.type === 'stop-limit' ? { auxPrice: wireNumber(t.stop) } : {}) };
        const exit = otherSide(t.side).toUpperCase();
        const exits = t.takeProfit ? [{ ...base, cOID: legClient(id, 'take-profit'), parentId: id, orderType: 'LMT', side: exit, price: wireNumber(t.takeProfit) }, { ...base, cOID: legClient(id, 'stop-loss'), parentId: id, orderType: 'STP', side: exit, price: wireNumber(t.stopLoss) }] : [];
        return { method: 'POST', path: `/iserver/account/${enc(c.account)}/orders`, body: { orders: [entry, ...exits] } };
    },
    placed: b => {
        const first = arr(b)[0] ?? {};
        if (first.order_id !== undefined) return { state: 'accepted', ref: text(first.order_id) };
        // The gateway holds the order until someone answers a question. This code answers no question for anyone, so the
        // order is not placed (the account's person can turn such questions off in the gateway: /iserver/questions/suppress).
        if (first.id !== undefined && first.message) return { state: 'rejected', error: `the venue asks a question that is not answered here, so it was not placed: ${text(arr(first.message).join(' '), 280)}` };
        return { state: 'rejected', error: `the venue did not take it: ${errorText(b?.error ? b : first)}` };
    },
    cancel: (ref, _sym, c) => ({ method: 'DELETE', path: `/iserver/account/${enc(c.account)}/order/${enc(ref)}` }),
    cancelled: b => b?.error ? { state: 'rejected', error: `the venue did not take the cancel: ${errorText(b)}` } : { state: 'requested' },
    // IBKR modifies a resting order in place (POST /iserver/account/{account}/order/{orderId}).
    amend: (t, ref, c) => ({ method: 'POST', path: `/iserver/account/${enc(c.account)}/order/${enc(ref)}`, body: { ...(c.instrument ? { conid: Number(c.instrument) } : {}), orderType: t.type === 'limit' ? 'LMT' : 'MKT', quantity: wireNumber(t.qty), ...(t.type === 'limit' ? { price: wireNumber(t.limit) } : {}), tif: t.tif.toUpperCase() } }),
    amended: b => { const v = ibAccepted(b); return v.error ? { ...v, error: v.error.replace('so it was not placed', 'so it was not amended') } : v; },
    reads: c => ({ account: { method: 'GET', path: `/portfolio/${enc(c.account)}/summary` }, positions: { method: 'GET', path: `/portfolio/${enc(c.account)}/positions/0` }, open: { method: 'GET', path: '/iserver/account/orders' } }),
    account: s => account({ currency: text(s?.netliquidation?.currency || 'USD', 8), value: ibAmount(s?.netliquidation), equity: ibAmount(s?.equitywithloanvalue ?? s?.netliquidation), cash: ibAmount(s?.totalcashvalue), buyingPower: ibAmount(s?.buyingpower) }),
    positions: raw => arr(raw).map(p => position({ sym: text(p?.ticker ?? p?.contractDesc ?? p?.conid, 24), qty: num(p?.position), side: num(p?.position) < 0 ? 'short' : 'long', avg: num(p?.avgPrice ?? p?.avgCost), price: num(p?.mktPrice), value: num(p?.mktValue), pl: num(p?.unrealizedPnl) })),
    open: raw => nestLegs(arr(raw?.orders).map(ibOrder)).filter(resting),
    // One order's status names no children: a bracket is read from the order list, where its legs are orders of their own.
    byRef: (ref, o) => o?.takeProfit ? { method: 'GET', path: '/iserver/account/orders' } : { method: 'GET', path: `/iserver/account/order/status/${enc(ref)}` },
    one: (raw, ref) => raw?.orders ? nestLegs(arr(raw.orders).map(ibOrder)).find(x => x.ref === String(ref)) ?? null : raw && (raw.order_id ?? raw.orderId) !== undefined ? ibOrder(raw) : null,
    byClient: () => ({ method: 'GET', path: '/iserver/account/orders' }),
    oneByClient: (raw, id) => nestLegs(arr(raw?.orders).map(ibOrder)).find(x => x.client === id) ?? undefined,
    fills: () => [{ method: 'GET', path: '/iserver/account/trades' }],
    readFills: raw => arr(raw).map(x => ({ ref: text(x?.execution_id), orderRef: x?.order_id !== undefined ? text(x.order_id) : '', client: x?.order_ref ? text(x.order_ref, 128) : null, sym: text(x?.symbol, 24), side: String(x?.side).toUpperCase().startsWith('S') ? 'sell' : 'buy', price: num(x?.price), qty: num(x?.size), at: iso(x?.trade_time_r) })).filter(f => f.ref && f.price !== null && f.qty > 0),
    rules: sym => ({ rules: optionOf(sym) ? OPTION_RULES : { tradable: null, ...EQUITY_TICK, lot: '1' } }),
    missing: status => status === 404,
};

/**
 * A bare contract id is placed only when IBKR says it is a stock. A grant's notional bound counts a bare symbol as shares
 * (quantity × price), so an id that names an option, or one whose kind is not known, would be counted 100 times too low:
 * both refuse, never assume a multiplier of 1.
 */
async function ibkrStockId(conid, read) {
    let info;
    try { info = await read({ method: 'GET', path: `/iserver/contract/${conid}/info` }); }
    catch (e) { throw Error(`the contract id ${conid} could not be read at IBKR (${text(e.message, 120)}), so whether it is a stock is not known, and a grant's notional bound needs to know; place the order by its symbol (AAPL, or an option as AAPL 2026-12-18 C 200)`); }
    const kind = String(info?.instrument_type ?? info?.secType ?? '').toUpperCase();
    if (!info || (!kind && !info.con_id)) throw Error(`IBKR does not know the contract id ${conid}; place the order by its symbol (AAPL, or an option as AAPL 2026-12-18 C 200)`);
    if (kind === 'STK') return conid;
    let spelled = '';
    if (kind === 'OPT') {
        try { spelled = optionSymbol({ underlying: String(info.symbol), expiry: String(info.maturity_date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'), right: String(info.right), strike: info.strike, multiplier: String(info.multiplier ?? '100') }); }
        catch { /* the contract's parts are not all stated: the general spelling is named */ }
    }
    throw Error(`the contract id ${conid} is ${kind === 'OPT' ? 'an OPT (option)' : `a ${kind || 'not stated'}`} contract at IBKR, not a stock, and a bare id counts no multiplier in a grant's notional bound; ${kind === 'OPT' ? `place it by its contract spelling ${spelled || '(<underlying> <expiry YYYY-MM-DD> <C|P> <strike>, for example AAPL 2026-12-18 C 200)'}` : 'place only stocks by id'}`);
}

/**
 * An option contract's id at IBKR: the underlying's one listing with options (`/iserver/secdef/search`), then the
 * contracts of the expiry's month at the strike and right (`/iserver/secdef/info`), of which exactly one has the
 * expiry and the multiplier. Anything else is refused by name, with the ids it found.
 */
async function ibkrOption(c, sym, read) {
    const found = arr(await read({ method: 'GET', path: '/iserver/secdef/search', query: { symbol: c.underlying, secType: 'STK' } }));
    const under = found.filter(s => s?.conid && arr(s?.sections).some(x => x?.secType === 'OPT'));
    if (under.length !== 1) throw Error(under.length ? `${c.underlying} names ${under.length} underlyings with options at IBKR (${under.map(s => `${s.conid} ${text(s.description ?? s.companyHeader ?? '', 40)}`.trim()).join(', ')}); none was chosen` : `IBKR lists no options on ${c.underlying}`);
    const info = arr(await read({ method: 'GET', path: '/iserver/secdef/info', query: { conid: String(under[0].conid), sectype: 'OPT', month: ibkrMonth(c), strike: c.strike, right: c.right } }));
    const hits = info.filter(x => x?.conid && String(x.maturityDate) === ibkrMaturity(c) && String(x.right).toUpperCase().startsWith(c.right) && compareDecimal(String(x.strike), c.strike) === 0 && compareDecimal(String(x.multiplier ?? '100'), c.multiplier) === 0);
    if (hits.length !== 1) throw Error(hits.length ? `${sym} names ${hits.length} contracts at IBKR (${hits.map(x => `${x.conid}${x.tradingClass ? ` ${x.tradingClass}` : ''}${x.exchange ? ` on ${x.exchange}` : ''}`).join(', ')}); none was chosen` : `IBKR lists no contract ${sym}`);
    return String(hits[0].conid);
}

const ADAPTERS = { alpaca, coinbase, kraken, binance, tradier, ibkr };
export const adapterOf = venue => ADAPTERS[VENUES[venue]?.family] ?? null;

// ─── the rules a ticket must keep ─────────────────────────────────────────────────────────────────────────────────

/**
 * Why a ticket breaks the symbol's rules at its venue, or null: not tradable now, a market order where only limits go,
 * a limit or a stop off the price step (or outside the venue's price band), a quantity off the quantity step or
 * outside its minimum and maximum, a fraction where only whole units go (or as a time in force a fraction cannot
 * take), a notional under the minimum (a stop's is judged at its stop, a market order's at `price`: the venue's own last
 * price when it states one).
 */
export function rulesRefusal(r, t, price = null) {
    if (!r) return null;
    const at = `${t.sym} at ${t.venue}`;
    if (r.tradable === false) return `${at} does not trade now${r.why ? ` (${r.why})` : ''}`;
    const contract = optionOf(t.sym);
    if (contract && r.multiplier && compareDecimal(r.multiplier, contract.multiplier) !== 0)
        return `${at} is a contract of ${plain(r.multiplier)} shares, not ${contract.multiplier}: its symbol is ${optionSymbol({ ...contract, multiplier: plain(r.multiplier) })}`;
    if (t.type === 'market' && r.marketOk === false) return `${at} takes only limit orders now`;
    if (LIMIT_TYPES.includes(t.type)) {
        const tick = r.tickBelow1 && compareDecimal(t.limit, 1) < 0 ? r.tickBelow1 : r.tick;
        if (tick && !multipleOf(t.limit, tick)) return `the limit ${plain(t.limit)} is not a multiple of ${at}'s price step ${plain(tick)}`;
        if (r.minPrice && compareDecimal(t.limit, r.minPrice) < 0) return `the limit ${plain(t.limit)} is under ${at}'s lowest price ${plain(r.minPrice)}`;
        if (r.maxPrice && compareDecimal(t.limit, r.maxPrice) > 0) return `the limit ${plain(t.limit)} is over ${at}'s highest price ${plain(r.maxPrice)}`;
    }
    // A stop price, and a bracket's take-profit and stop-loss, are prices the venue must place too: each takes the
    // symbol's step and its band.
    for (const [word, px] of [['stop', STOP_TYPES.includes(t.type) ? t.stop : undefined], ['take-profit', t.takeProfit], ['stop-loss', t.stopLoss]]) {
        if (px === undefined) continue;
        const tick = r.tickBelow1 && compareDecimal(px, 1) < 0 ? r.tickBelow1 : r.tick;
        if (tick && !multipleOf(px, tick)) return `the ${word} ${plain(px)} is not a multiple of ${at}'s price step ${plain(tick)}`;
        if (r.minPrice && compareDecimal(px, r.minPrice) < 0) return `the ${word} ${plain(px)} is under ${at}'s lowest price ${plain(r.minPrice)}`;
        if (r.maxPrice && compareDecimal(px, r.maxPrice) > 0) return `the ${word} ${plain(px)} is over ${at}'s highest price ${plain(r.maxPrice)}`;
    }
    const whole = multipleOf(t.qty, 1);
    if (r.fractionalTif && !whole && !r.fractionalTif.includes(t.tif)) return `a fraction of ${t.sym} goes to ${t.venue} only as a ${r.fractionalTif.join(' or ')} order`;
    if (r.lot && !multipleOf(t.qty, r.lot)) return r.lot === '1' ? `${at} takes whole units: ${plain(t.qty)} is not` : `quantity ${plain(t.qty)} is not a multiple of ${at}'s quantity step ${plain(r.lot)}`;
    if (r.minQty && compareDecimal(t.qty, r.minQty) < 0) return `quantity ${plain(t.qty)} is under ${at}'s minimum ${plain(r.minQty)}`;
    if (r.maxQty && compareDecimal(t.qty, r.maxQty) > 0) return `quantity ${plain(t.qty)} is over ${at}'s maximum ${plain(r.maxQty)}`;
    const px = LIMIT_TYPES.includes(t.type) ? t.limit : t.type === 'stop' ? t.stop : price;
    const atMarket = t.type === 'market' || t.type === 'stop';
    const notional = px === null || px === undefined ? null : times(t.qty, px);
    if (r.minNotional && notional !== null && (!atMarket || r.minNotionalMarket !== false) && compareDecimal(notional, r.minNotional) < 0)
        return `the notional ${notional} is under ${at}'s minimum ${plain(r.minNotional)}${atMarket ? ` (judged at ${plain(px)}, a market order's price)` : ''}`;
    if (r.maxNotional && notional !== null && compareDecimal(notional, r.maxNotional) > 0) return `the notional ${notional} is over ${at}'s maximum ${plain(r.maxNotional)}`;
    return null;
}

// ─── a session with one venue account ─────────────────────────────────────────────────────────────────────────────

const unsure = s => s === 0 || s === 408 || s >= 500;
/** A refusal from a venue session (a read that failed, no such symbol, a gateway not logged in …). */
export class VenueError extends Error {
    constructor(message, { status = 502, missing = false } = {}) { super(message); this.name = 'VenueError'; this.status = status; this.missing = missing; }
}

/**
 * Reads the platform's answer to placing for `venue`. 200 `{ ok: true, body }` is the venue's own 2xx (its body says
 * accepted — or, at Coinbase and Kraken, what went wrong). 502 `{ status, body }` is the venue's 4xx (rejected: not
 * placed) or 5xx (unknown: maybe placed). 400 `{ error: "request to … failed" }` is silence (unknown). Any other refusal
 * by the platform (not connected, no credential) is failed (nothing sent).
 */
export function readVenue(status, json, venue = 'alpaca-paper') {
    const a = adapterOf(venue) ?? alpaca;
    if (status === 200 && json?.ok === true) return a.placed(json.body);
    if (status === 502 && Number.isInteger(json?.status)) return a.placeFailure?.(json.status, json.body) ?? { state: unsure(json.status) ? 'unknown' : 'rejected', error: `the venue answered ${json.status}: ${errorText(json.body)}` };
    if (/^request to .* failed/.test(String(json?.error ?? ''))) return { state: 'unknown', error: `${json.error}: no answer` };
    return { state: unsure(status) ? 'unknown' : 'failed', error: `the platform did not place it (${status}): ${text(json?.error ?? '')}` };
}
/** The answer to a cancel: the venue taking it is `requested` (not cancelled); a 4xx rejected; a 5xx or silence unknown. */
export function readCancel(status, json, venue = 'alpaca-paper') {
    const a = adapterOf(venue) ?? alpaca;
    if (status === 200 && json?.ok === true) return a.cancelled(json.body);
    const v = readVenue(status, json, venue);
    return { state: v.state === 'accepted' ? 'requested' : v.state, ...(v.error ? { error: v.error.replace('did not place it', 'did not send it') } : {}) };
}
/**
 * The answer to an amendment: the venue taking it is `requested` (the order's own state and terms are the read-back's);
 * a 4xx rejected; a 5xx or silence unknown. A venue whose answer says the old order went and the new one did not
 * (Binance's cancelReplace) reads `failed` and says so.
 */
export function readAmend(status, json, venue = 'alpaca-paper') {
    const a = adapterOf(venue) ?? alpaca;
    if (status === 200 && json?.ok === true) return a.amended(json.body);
    if (status === 502 && Number.isInteger(json?.status)) return a.amendFailure?.(json.status, json.body) ?? { state: unsure(json.status) ? 'unknown' : 'rejected', error: `the venue answered ${json.status}: ${errorText(json.body)}` };
    if (/^request to .* failed/.test(String(json?.error ?? ''))) return { state: 'unknown', error: `${json.error}: no answer` };
    return { state: unsure(status) ? 'unknown' : 'failed', error: `the platform did not send it (${status}): ${text(json?.error ?? '')}` };
}

/**
 * One venue account, asked through `send(spec) → { status, json }` (the platform proxy's answer: 200 `{ ok: true, body }`,
 * 502 `{ status, body }`, else `{ error }`; it throws when nothing answered, with `refused: true` when the connection
 * was refused) and `sendPublic(url)` for the venue's public market data. The session retries nothing.
 */
export function venueSession(venue, { send, sendPublic = null }) {
    const v = VENUES[venue], a = adapterOf(venue);
    if (!a) throw new VenueError(`${venue} is not a venue`, { status: 422 });
    let ctx = null;
    // The session sends a GET once per read-back, even when it needs it twice (the same account call for the balance
    // and the positions, the same order list for several orders). Placing or cancelling clears the cache.
    const cache = new Map();
    /** A read → the body; null when the venue says there is no such thing; a VenueError otherwise. */
    async function read(spec) {
        const key = JSON.stringify(spec);
        if (spec.method === 'GET' && cache.has(key)) return cache.get(key);
        const r = await send(spec).catch(e => { throw new VenueError(`no answer to ${spec.method} ${spec.path} (${e?.cause?.code ?? e?.code ?? e?.name ?? 'error'})`); });
        const env = r.json;
        let out;
        if (r.status === 200 && env?.ok === true) {
            const err = a.error?.(env.body);
            if (err) {
                if (a.missing?.(200, env.body)) out = null;
                else throw new VenueError(`the venue answered ${spec.method} ${spec.path}: ${err}`);
            }
            else out = a.body ? a.body(env.body) : env.body;
        }
        else if (r.status === 502 && Number.isInteger(env?.status)) {
            if ((a.missing ?? (s => s === 404))(env.status, env.body)) out = null;
            else throw new VenueError(`the venue answered ${env.status} to ${spec.method} ${spec.path}: ${errorText(env.body)}`);
        }
        else throw new VenueError(`the platform did not pass ${spec.method} ${spec.path} (${r.status}): ${text(env?.error ?? '')}${env?.detail ? ` — ${text(typeof env.detail === 'string' ? env.detail : JSON.stringify(env.detail))}` : ''}`);
        if (spec.method === 'GET') cache.set(key, out);
        return out;
    }
    /**
     * Every page of a listing, as `parse` reads each page → { items, more } (`more`: the listing went on past PAGES
     * pages, which the caller says). A page the venue repeats ends it.
     */
    async function pages(spec, parse) {
        const items = [], asked = new Set();
        for (let s = spec, n = 0; s; n++) {
            if (n === PAGES) return { items, more: true };
            asked.add(JSON.stringify(s));
            const raw = await read(s);
            items.push(...parse(raw ?? null));
            const next = raw === null ? null : a.next?.(raw, s) ?? null;
            s = next && !asked.has(JSON.stringify(next)) ? next : null;
        }
        return { items, more: false };
    }
    /** Where a venue states a bracket's exits in an order of their own (Coinbase's attached order), they are asked after the entry. */
    async function withExits(one, o) {
        if (!a.legs) return one;
        // The entry's own state is still recorded when its exits cannot be read now: they stay as they were until the next read-back.
        const legs = await a.legs(one, o, read).catch(() => null);
        return legs ? { ...one, legs } : one;
    }
    const session = {
        venue, read,
        /** The account's context at the venue (asked once): { account?, label?, paper? … }. */
        async context() {
            if (!ctx) {
                try { ctx = a.prelude ? await a.prelude(read) : {}; }
                catch (e) { throw e instanceof VenueError ? e : new VenueError(e.message, { status: 422 }); }
            }
            return ctx;
        },
        /**
         * The symbol's rules → { rules } read (or known), { refusal } (the venue lists no such symbol), or
         * { unread } (the session could not read them; the venue still judges the order).
         */
        async rules(sym) {
            const src = a.rules?.(sym, v, await session.context());
            if (!src) return { unread: 'this venue states no rules' };
            if (src.rules) return { rules: src.rules };
            try {
                let raw;
                if (src.spec) raw = await read(src.spec);
                else {
                    if (!sendPublic) return { unread: 'the venue\'s public market data is not reachable from here' };
                    const r = await sendPublic(src.url);
                    raw = r.status >= 200 && r.status < 300 ? r.body : (a.missing ?? (s => s === 404))(r.status, r.body) ? null : undefined;
                    if (raw === undefined) return { unread: `the venue answered ${r.status}: ${errorText(r.body)}` };
                }
                const rules = raw === null ? null : a.readRules(raw, sym);
                return rules ? { rules } : { refusal: `${venue} lists no ${sym}${v.symbol ? ` (it writes symbols like ${v.symbol})` : ''}` };
            }
            catch (e) { return { unread: e.message }; }
        },
        /**
         * The venue's own last price of a symbol, from its public market data: a market order's notional is judged at it,
         * not at the file's price. null where the venue states none this way or cannot be asked — the caller then
         * judges at the file's last price, and says so.
         */
        async price(sym, rules = null) {
            const src = a.price?.(sym, v, rules);
            if (!src || !sendPublic) return null;
            try {
                const r = await sendPublic(src.url);
                const px = r.status >= 200 && r.status < 300 ? a.readPrice?.(r.body) : null;
                return positiveNum(px);
            }
            catch { return null; }
        },
        /** The venue's id for the ticket's instrument, where it is not the symbol (IBKR's contract id); else null. */
        async instrument(t) {
            if (!a.instrument) return null;
            try { return await a.instrument(t, read); }
            catch (e) { throw e instanceof VenueError ? e : new VenueError(e.message, { status: 422 }); }
        },
        /** Place, once. → { state: accepted, ref } | { state: rejected | unknown | failed, error }. Never throws. */
        async place(t, id, instrument = null) {
            cache.clear(); // what the session read before the order is not what the venue holds after it
            if (t.takeProfit && !v.bracket) return { state: 'failed', error: `${v.label} takes no bracket here (${v.noBracket ?? 'no bracket order is asked of it'}); nothing was placed` };
            let r;
            try { r = await send(a.place(t, id, { ...(await session.context()), instrument })); }
            catch (e) {
                if (e instanceof VenueError) return { state: 'failed', error: `${e.message}; nothing was placed` };
                return e?.refused ? { state: 'failed', error: 'the connection was refused; nothing was placed' } : { state: 'unknown', error: `no answer (${e?.cause?.code ?? e?.code ?? e?.name ?? 'error'}); the order may or may not have been placed — a read-back finds it by its id` };
            }
            return readVenue(r.status, r.json, venue);
        },
        /** Cancel, once. → { state: requested | rejected | unknown | failed, error? }. Never throws. */
        async cancel(ref, sym) {
            cache.clear();
            let r;
            try { r = await send(a.cancel(ref, sym, await session.context())); }
            catch (e) {
                if (e instanceof VenueError) return { state: 'failed', error: `${e.message}; the cancel was not sent` };
                return { state: 'unknown', error: `no answer (${e?.cause?.code ?? e?.code ?? e?.name ?? 'error'}); the cancel may or may not have reached the venue` };
            }
            return readCancel(r.status, r.json, venue);
        },
        /**
         * Replace a resting order's terms, once: `t` is the ticket the order would then have. →
         * { state: requested | rejected | unknown | failed, ref?, error? }. Never throws.
         */
        async amend(t, ref, instrument = null) {
            cache.clear();
            if (!a.amend) return { state: 'failed', error: `${VENUES[venue].label} has no way to amend an order here: cancel it and place another` };
            let r;
            try { r = await send(a.amend(t, ref, { ...(await session.context()), instrument })); }
            catch (e) {
                if (e instanceof VenueError) return { state: 'failed', error: `${e.message}; the amendment was not sent` };
                return { state: 'unknown', error: `no answer (${e?.cause?.code ?? e?.code ?? e?.name ?? 'error'}); the amendment may or may not have reached the venue — read the order back` };
            }
            return readAmend(r.status, r.json, venue);
        },
        /** The account as the venue states it now: { account, positions, open }. */
        async account() {
            const reads = a.reads(await session.context());
            const [acct, pos, open] = await Promise.all([read(reads.account), read(reads.positions), pages(reads.open, raw => a.open(raw))]);
            return { account: a.account(acct), positions: a.positions(pos), open: open.items.filter(resting), ...(open.more ? { more: `the venue lists more than ${PAGES} pages of open orders; the first ${PAGES} were read` } : {}) };
        },
        /**
         * What the venue says of the file's pending orders not among `known` (its open orders): → { venueOrders,
         * missing (client ids the venue has no order for: not placed), problems }.
         */
        async states(pending, known = []) {
            const c = await session.context(), venueOrders = [], missing = [], problems = [];
            let asked = 0, left = 0;
            for (const o of pending) {
                if ([...known, ...venueOrders].some(x => (o.ref && x.ref === o.ref) || x.client === o.id)) continue;
                if (asked === LOOKUPS) { left++; continue; }
                asked++;
                try {
                    if (o.ref) {
                        const raw = await read(a.byRef(o.ref, o, c));
                        const one = raw === null ? null : a.one(raw, o.ref);
                        if (one) venueOrders.push(await withExits(one, o));
                        else problems.push(`${o.id}: the venue has no order ${o.ref}`);
                        continue;
                    }
                    const raw = await read(a.byClient(o.id, o, c));
                    const one = raw === null ? null : a.oneByClient(raw, o.id);
                    if (one) venueOrders.push(await withExits(one, o));
                    else if (one === null) missing.push(o.id);
                    else problems.push(`${o.id}: the venue cannot be asked by the order's id here; it stays unknown`);
                }
                catch (e) { problems.push(`${o.id}: ${e.message}`); }
            }
            if (left) problems.push(`${left} more pending orders that the venue does not list as open were not asked this read-back (${LOOKUPS} a read-back): read back again`);
            return { venueOrders, missing, problems };
        },
        /** The venue's executions since `since` (ISO) for these orders → { fills, itemized, problems }. */
        async fills(since, pending) {
            const specs = a.fills?.(since, pending, await session.context());
            if (!specs) return { fills: [], itemized: false, problems: [] };
            const fills = [], problems = [];
            for (const s of specs) {
                try {
                    const got = await pages(s, raw => a.readFills(raw ?? []));
                    fills.push(...got.items);
                    if (got.more) problems.push(`fills: the venue lists more than ${PAGES} pages since ${since}; the first ${PAGES} were read`);
                }
                catch (e) { problems.push(`fills: ${e.message}`); }
            }
            return { fills, itemized: true, problems };
        },
    };
    return session;
}

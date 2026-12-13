/**
 * THE MARKET VIEW'S OPERATION, declared once (docs/operations-and-tools.md § market, phone, postal, web search and run
 * review): place one order from a `<name>.market.tsx`. One declaration makes the order ticket of the market view
 * (workbench/editors/market.js draws it in the page with `operationForm`) and the arguments of the local host's
 * `market_order` tool (local-host/mcp.mjs: `operationAppTool(placeOrderOperation, MARKET_AGENT).inputSchema`).
 *
 * The params are the body of `POST /market/order` less `path` (the market file is the target, not a param), with the
 * same names. What one field alone can say is in the schema, from the constants the host's own check reads
 * (./orders.js `validateTicket`: SYMBOL, SIDES, ORDER_TYPES, VENUES). A limit price is required while a type carries
 * one, and a stop price while a type carries one (`x-required` with `x-showIf`): the ticket and an agent's call are
 * refused without them, as the host refuses them. A stop order is a market order once its price is reached; a
 * stop-limit order then needs its limit to cross too. A take-profit and a stop-loss price together make a market or
 * limit order a bracket (./orders.js): the host refuses a bracket at a venue that has none, by name. The time in force is a picked field (`x-pick: "tif"`): the
 * ticket lists the ones the chosen venue takes for the chosen order type (`tifsOf`), and the host still refuses any
 * other with one sentence before anything is recorded (an agent's call names it from the whole list).
 *
 * REAL MONEY. `run` places nothing itself:
 *
 *   ctx.order(params)   → the host's answer ({ order, state, mode, venue, price?, ref?, error? }). The page posts to
 *                         /market/order as its person; the host calls market.order(who, { path, ...params }). Either
 *                         way the host checks the market grant, reads the venue's rules, and records the order in the
 *                         file BEFORE it is sent (local-host/market.mjs). It throws the host's refusal (nothing was
 *                         recorded). When no answer came back it does not throw: it returns { unanswered: message },
 *                         because the order may or may not have been recorded.
 *
 * No field has a default: an agent names every part of an order. The ticket's first values are the page's (`initial`).
 * Pure: no DOM, no network, no import of the layer.
 */
import { SYMBOL, SIDES, ORDER_TYPES, ORDER_ID, EFFECTS } from './orders.js';
import { VENUES } from './venues.js';

export const MARKET_ROOT = 'workbench.market';

/** Every time in force some venue takes, in the order the venues list them. */
export const TIFS = Object.freeze([...new Set(Object.values(VENUES).flatMap(v => [...v.tif, ...(v.marketTif ?? [])]))]);

/** A venue's name for people: its mode is in the name, with the same words everywhere. */
const venueWords = (id, v) => v.mode === 'sim' ? 'Sim (simulated here)' : v.mode === 'paper' ? `${v.label} · paper (no money)` : `${v.label} · live (real money)`;
/** A value's word for people: its own word with a capital, a time in force in capitals (GTC, IOC, FOK). */
const TIF_WORDS = { gtc: 'GTC', ioc: 'IOC', fok: 'FOK' };
const words = values => Object.fromEntries(values.map(v => [v, TIF_WORDS[v] ?? v[0].toUpperCase() + v.slice(1)]));

/** The English catalog of this declaration (es and zh-Hans are in the shell's catalogs). */
export const MARKET_MESSAGES = {
    operations: {
        placeOrder: {
            label: 'Place order',
            description: 'Place one order from a market file, as your principal, under your market grant. The host records the order in the file before it goes anywhere. Sim is filled once, here, against the recorded prices, and nobody holds it. A paper venue is a real venue where no money moves. A live venue is REAL MONEY. A venue\'s "accepted" is not a fill: read the venue back. An order is never retried.',
            params: { sym: 'Symbol', side: 'Side', qty: 'Quantity', type: 'Order type', limit: 'Limit price', stop: 'Stop price', takeProfit: 'Take-profit price', stopLoss: 'Stop-loss price', effect: 'Opens or closes', venue: 'Venue', tif: 'Time in force', connection: 'Venue account' },
            values: {
                side: words(SIDES),
                type: words(ORDER_TYPES),
                effect: { open: 'Opens a position', close: 'Closes a position' },
                venue: Object.fromEntries(Object.entries(VENUES).map(([id, v]) => [id, venueWords(id, v)])),
                tif: words(TIFS),
            },
        },
        amendOrder: {
            label: 'Amend order',
            description: 'Replace the terms of an order that rests at a venue: its quantity, its limit price or its time in force. At least one of them is named, and the amended order must keep the symbol\'s rules at the venue and your market grant\'s bounds. The host records the amendment in the file before it is sent. The venue taking it is "requested", not an order resting as amended: read the order back. Where the venue cancels and replaces (Binance), an answer saying the old order went and the new one did not reads "failed" and nothing rests.',
            params: { qty: 'Quantity', limit: 'Limit price', tif: 'Time in force' },
            values: { tif: words(TIFS) },
        },
    },
};

/**
 * A quantity or a price: decimal text ("0.5", "184.80"), which the file records as it is, or a number, which the
 * ticket's check turns into decimal text. The form draws it as text, so a person types the digits that are recorded.
 */
const DECIMAL_PARAM = { type: ['string', 'number'], pattern: '^(?=.*[1-9])\\d+(\\.\\d+)?$', exclusiveMinimum: 0 };

export const placeOrderOperation = Object.freeze({
    id: 'placeOrder',
    label: `${MARKET_ROOT}.operations.placeOrder.label`,
    params: {
        type: 'object',
        properties: {
            sym: { type: 'string', pattern: SYMBOL.source, 'x-pick': 'symbol', description: 'The symbol as the venue writes it (AAPL, BTC-USD at coinbase, XBTUSD at kraken, BTCUSDT at binance; an IBKR contract id also goes), or an option contract in its one spelling: underlying, expiry, C or P, strike, and x<multiplier> only when it is not 100 ("AAPL 2026-12-18 C 200"). Alpaca, Tradier, IBKR and sim take options; every crypto venue refuses one by name.' },
            side: { type: 'string', enum: [...SIDES] },
            qty: { ...DECIMAL_PARAM, description: 'The quantity, above 0, as decimal text ("0.5") or a number.' },
            type: { type: 'string', enum: [...ORDER_TYPES], description: 'market, limit, stop (a market order once its stop price is reached) or stop-limit (a limit order once it is). A venue takes some of them: market_venues says which.' },
            limit: { ...DECIMAL_PARAM, 'x-showIf': { type: ['limit', 'stop-limit'] }, 'x-required': true, description: 'The limit price, above 0, as decimal text ("184.80") or a number: a limit or a stop-limit order needs it, and a market, stop order has none.' },
            stop: { ...DECIMAL_PARAM, 'x-showIf': { type: ['stop', 'stop-limit'] }, 'x-required': true, description: 'The stop price, above 0, as decimal text or a number: the price whose being reached makes the order live. A stop or a stop-limit order needs it, and a market, limit order has none.' },
            takeProfit: { ...DECIMAL_PARAM, 'x-showIf': { type: ['market', 'limit'] }, description: 'With stopLoss, makes the order a bracket: the entry, then two exits on the other side for its quantity that rest together once it fills and end together (when one fills the venue cancels the other). This is the exit limit price that takes the profit: above the entry for a buy, below it for a sell. Alpaca, Tradier and IBKR take a bracket; Binance takes a buy on a limit entry (its OTOCO order list) and Coinbase a buy (its attached trigger bracket, one order for both exits); every other venue refuses it by name.' },
            stopLoss: { ...DECIMAL_PARAM, 'x-showIf': { type: ['market', 'limit'] }, description: 'With takeProfit, makes the order a bracket. This is the exit stop price that stops the loss: below the entry for a buy, above it for a sell.' },
            venue: { type: 'string', enum: Object.keys(VENUES), description: 'Where the order goes: sim (simulated on this host), a paper venue (no money moves) or a live venue (REAL MONEY). market_venues lists them with what is reachable now.' },
            tif: { type: 'string', enum: [...TIFS], 'x-pick': 'tif', description: 'The time in force. Absent: the first one the venue takes for this order type (sim is ioc; a crypto market order is ioc). The host refuses one the venue does not take.' },
            effect: { type: 'string', enum: [...EFFECTS], description: 'An option order only: whether it opens or closes a position. Tradier needs it; Alpaca sends it when given; IBKR and sim decide from the position.' },
            connection: { type: 'string', pattern: '\\S', description: 'Which connected venue account (its id or label), when the account has several of that venue.' },
        },
        required: ['sym', 'side', 'qty', 'type', 'venue'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        return ctx.order(p);
    },
});

export const MARKET_OPERATIONS = [placeOrderOperation];

/**
 * Amend a resting order's terms: its quantity, its limit price or its time in force. The order it amends is the pane's
 * (`ctx.amend(params)` holds it), so no field names it here: `market_amend` names the order beside the params. The
 * host refuses an amendment that changes nothing, one of an order that no longer rests, and one that breaks the
 * venue's rules or the grant's bounds — all before it is recorded. It is not in `MARKET_OPERATIONS`: it runs on an
 * order of the file, which the shell's declarations have no target for.
 */
export const amendOrderOperation = Object.freeze({
    id: 'amendOrder',
    label: `${MARKET_ROOT}.operations.amendOrder.label`,
    params: {
        type: 'object',
        properties: {
            qty: { ...DECIMAL_PARAM, description: 'The new quantity, above 0, as decimal text or a number. Absent: the quantity stays.' },
            limit: { ...DECIMAL_PARAM, description: 'The new limit price, above 0, as decimal text or a number. Absent: the limit stays. A market order has none, and it does not rest.' },
            tif: { type: 'string', enum: [...TIFS], description: 'The new time in force, one the venue takes. Absent: the time in force stays.' },
        },
        required: [],
        additionalProperties: false,
    },
    async run(p, ctx) {
        return ctx.amend(p);
    },
});

/**
 * How an agent reaches it: the local host's `market_order` takes the market file (`path`) beside the params. The tool
 * keeps its own name and handler (it needs the caller's principal), so it is not in `agents`, which would make a second
 * tool of the same order.
 */
export const MARKET_AGENT = {
    prefix: 'market', root: MARKET_ROOT, messages: MARKET_MESSAGES,
    target: { properties: { path: { type: 'string', description: 'The .market.tsx the order is placed from and recorded in: an address, an absolute path, or a path in the folder.' } }, required: ['path'] },
    note: 'A venue order is sent once, as the one connected account of that venue; a paper order never reaches a live account.',
};

/** How an agent amends one: the market file and the order in it beside the amendment's fields. */
export const MARKET_AMEND_AGENT = {
    prefix: 'market', root: MARKET_ROOT, messages: MARKET_MESSAGES,
    target: {
        properties: {
            path: { type: 'string', description: 'The .market.tsx whose order is amended and recorded: an address, an absolute path, or a path in the folder.' },
            order: { type: 'string', pattern: ORDER_ID.source, description: 'The order in that file (o-…): it must rest at a venue, be a limit order, and the file must not say it is final.' },
        },
        required: ['path', 'order'],
    },
    note: 'An amendment is sent once, as the one connected account of the order\'s venue; the venue taking it is requested, not an order resting as amended.',
};
/** This module as the shell's index lists it (./declared.js). */
export const MARKET = { root: MARKET_ROOT, messages: MARKET_MESSAGES, operations: MARKET_OPERATIONS, agents: [] };

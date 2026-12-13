/**
 * Market records for people (docs/formats.md "market file"): pure folds from a `<name>.market.tsx` (or `.py`, `.rs`) —
 * one code file whose records only grow while it records (./market-code.js reads and writes it) — to what the market
 * editor draws: a ticker tape, a price chart with its volume and
 * spread band, an order book, the executions, news, positions with their profit and loss, fills. No DOM, no network,
 * no storage. Ported from the old web app's components/market/ (QuoteStrip, PriceChart, DepthTable, RecentTrades,
 * Fills, InstrumentHeader) and its trading workbench's account summary.
 *
 * It is a viewer of the records, never a ledger or a venue. Prices and quantities are decimal text ("185.09"), never
 * numbers, shown at the decimals that the records themselves carry; a fold turns them into numbers only to draw them.
 * Nothing here matches, charges or sends an order. A value that the records do not state is "–" (a missing best ask is
 * not a zero price). One element per record, `t` an ISO time; as a record:
 *
 *   { kind: 'quote',    sym, last?, bid?, ask?, vol? }      the price series (vol = size traded since the last quote)
 *   { kind: 'trade',    sym, price, qty, side? }             one execution on the tape (side = the aggressor: buy | sell)
 *   { kind: 'book',     sym, bids: [[price, qty]], asks: [[price, qty]] }   a depth snapshot (its <bid>, <ask>); the latest wins
 *   { kind: 'news',     sym?, headline, source?, tone? }     tone: good | bad | neutral
 *   { kind: 'position', sym, qty, avg }                      the account's position; the latest per symbol wins
 *   { kind: 'fill',     sym, side, price, qty, by?, order?, leg?, mode?, ref?, at? }  an execution (by = the principal that
 *                                                            sent the order; mode sim = simulated here, never held;
 *                                                            paper = a venue's paper account; live = real money)
 *   { kind: 'note',     text }                               says what the file is (a synthetic example says so)
 *   { kind: 'order', … } { kind: 'order-update', … }         orders placed from the view, recorded first, and what became
 *   { kind: 'cancel', … } { kind: 'cancel-update', … }       of them; cancels of resting venue orders (orders.js)
 *   { kind: 'amend', … } { kind: 'amend-update', … }         amendments of a resting order's quantity, limit and time
 *                                                            in force, recorded before they are sent
 *   { kind: 'account', …, positions?, open?, problems? }     a venue account as a read-back found it (accountRecord; its
 *                                                            <holding>, <open-order> and <problem> children): the
 *                                                            latest per venue and connection wins. It is what the venue
 *                                                            said at that time, never the file's own holding
 */
import { validateOrderLine, ORDER_MODES, VENUES, LEGS } from './orders.js';
import { symbolRefusal } from './option-contracts.js';
import { readMarketText, marketLanguage, MARKET_FILE, DECIMAL } from './market-code.js';
import { plain, compareDecimal } from './venues.js';
export { MARKET_FILE, marketLanguage, DECIMAL };
export const isMarketPath = path => typeof path === 'string' && marketLanguage(path) !== null;
export const MARKET_KINDS = Object.freeze(['quote', 'trade', 'book', 'news', 'position', 'fill', 'note', 'order', 'order-update', 'cancel', 'cancel-update', 'amend', 'amend-update', 'account']);
export const MARKET_VIEWS = Object.freeze(['terminal', 'tape', 'chart', 'book', 'trades', 'news', 'positions', 'fills', 'orders', 'ticket', 'account']);
const SIDES = ['buy', 'sell'], TONES = ['good', 'bad', 'neutral'];
/** A position's side as a venue states it (`venues.js` `position`): long or short, never buy or sell. */
const POSITION_SIDES = ['long', 'short'];
/** An ISO time, as the SDKs check it (`ISO_TIME` in market.ts): a date, a time and its zone. */
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;
const time = t => typeof t === 'string' && ISO_TIME.test(t) && !Number.isNaN(Date.parse(t));
/** Decimal text: what the file holds for every price and quantity. */
const dec = v => typeof v === 'string' && DECIMAL.test(v);
const opt = v => v === undefined || dec(v);
const above0 = v => dec(v) && !v.startsWith('-') && /[1-9]/.test(v);
const atLeast0 = v => dec(v) && !v.startsWith('-');
/** A decimal of the file as a number, to draw or to add up (never to record), or null. */
export const num = v => dec(v) ? Number(v) : typeof v === 'number' && Number.isFinite(v) ? v : null;
const fin = v => num(v) !== null;
const levels = l => Array.isArray(l) && l.every(x => Array.isArray(x) && x.length === 2 && dec(x[0]) && atLeast0(x[1]));
const sym = v => symbolRefusal(v) === null;
const textOf = (v, n = 200) => typeof v === 'string' ? v.slice(0, n) : v === undefined || v === null ? '' : String(v).slice(0, n);
/** The account's numbers, as a venue states them: each one it does not state is absent, never a zero. */
const ACCOUNT_NUMBERS = ['value', 'buyingPower', 'cash', 'equity', 'dayChange', 'dayChangePct'];
const ACCOUNT_LABELS = ['currency', 'status'];
/** A position as a venue states it (`venues.js` `position`): sym and qty are the two it always means. */
const ACCOUNT_POSITION_NUMBERS = ['qty', 'avg', 'price', 'value', 'pl', 'plPct'];
/** An open order as a venue states it (`venues.js` `order`). */
const ACCOUNT_ORDER_NUMBERS = ['qty', 'filled', 'avgPrice', 'limit'];

/** Check one record → the record, or throws one sentence. */
export function validateMarketRecord(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r))
        throw Error('a record is an object');
    if (!time(r.t))
        throw Error('needs an ISO time t');
    if (!MARKET_KINDS.includes(r.kind))
        throw Error(`kind must be one of ${MARKET_KINDS.join(', ')}`);
    if (r.kind === 'order' || r.kind === 'order-update' || r.kind === 'cancel' || r.kind === 'cancel-update' || r.kind === 'amend' || r.kind === 'amend-update')
        return validateOrderLine(r);
    if (r.kind === 'account')
        return validateAccountLine(r);
    if (r.kind !== 'note' && r.kind !== 'news' && !(typeof r.sym === 'string' && r.sym))
        throw Error(`${r.kind} needs a sym`);
    if (r.sym !== undefined && symbolRefusal(r.sym))
        throw Error(symbolRefusal(r.sym));
    if (r.kind === 'quote' && !(opt(r.last) && opt(r.bid) && opt(r.ask) && opt(r.vol) && (dec(r.last) || dec(r.bid) || dec(r.ask))))
        throw Error('a quote states last, bid or ask as decimal text (vol optional)');
    if (r.kind === 'quote' && dec(r.bid) && dec(r.ask) && compareDecimal(r.bid, r.ask) > 0)
        throw Error(`crossed quote: bid ${r.bid} is above ask ${r.ask}`);
    if (r.kind === 'trade' && !(dec(r.price) && above0(r.qty) && (r.side === undefined || SIDES.includes(r.side))))
        throw Error('a trade needs a price, a quantity above 0 (decimal text) and (optionally) side buy or sell');
    if (r.kind === 'book' && !(levels(r.bids) && levels(r.asks)))
        throw Error('a book has bids and asks as lists of [price, quantity] in decimal text');
    if (r.kind === 'news' && (typeof r.headline !== 'string' || !r.headline || (r.tone !== undefined && !TONES.includes(r.tone))))
        throw Error('news needs a headline (tone good, bad or neutral)');
    if (r.kind === 'position' && !(dec(r.qty) && dec(r.avg)))
        throw Error('a position needs qty and avg as decimal text');
    if (r.kind === 'fill' && !(SIDES.includes(r.side) && dec(r.price) && above0(r.qty)))
        throw Error('a fill needs side buy or sell, a price and a quantity above 0 (decimal text)');
    if (r.kind === 'fill' && r.leg !== undefined && !LEGS.includes(r.leg))
        throw Error(`a fill's leg is ${LEGS.join(' or ')} (an exit of a bracket)`);
    if (r.kind === 'fill' && r.mode !== undefined && !ORDER_MODES.includes(r.mode))
        throw Error(`a fill's mode is ${ORDER_MODES.join(', ')}`);
    if (r.kind === 'note' && typeof r.text !== 'string')
        throw Error('a note has text');
    return r;
}

/**
 * A venue account as a read-back found it: the snapshot the account panel shows, recorded in the file so what the
 * venue said is there without asking it again. → the record, or throws one sentence. `positions` and `open` are the
 * venue's own reading ({ sym, qty, … } and { sym, status, … } as packages/domain/world/venues.js states them), not
 * the file's holding: a holding of the file is a `position` record.
 */
function validateAccountLine(r) {
    const v = VENUES[r.venue];
    if (!v || v.mode !== r.mode)
        throw Error('an account record names a venue and that venue\'s mode');
    if (r.connection !== undefined && (typeof r.connection !== 'string' || !r.connection))
        throw Error('an account\'s connection is the account\'s id there');
    for (const k of ACCOUNT_NUMBERS)
        if (r[k] !== undefined && !dec(r[k]))
            throw Error(`an account's ${k} is decimal text`);
    for (const k of ACCOUNT_LABELS)
        if (r[k] !== undefined && typeof r[k] !== 'string')
            throw Error(`an account's ${k} is text`);
    if (r.positions !== undefined && !(Array.isArray(r.positions) && r.positions.every(p => p && typeof p === 'object' && sym(p.sym) && dec(p.qty) && ACCOUNT_POSITION_NUMBERS.every(k => opt(p[k])) && (p.side === undefined || POSITION_SIDES.includes(p.side)))))
        throw Error('an account\'s positions are [{ sym, qty, … }] as the venue states them');
    if (r.open !== undefined && !(Array.isArray(r.open) && r.open.every(o => o && typeof o === 'object' && sym(o.sym) && typeof o.status === 'string' && ACCOUNT_ORDER_NUMBERS.every(k => opt(o[k])) && (o.side === undefined || SIDES.includes(o.side)) && ['ref', 'client', 'order', 'type', 'tif', 'submitted'].every(k => o[k] === undefined || typeof o[k] === 'string'))))
        throw Error('an account\'s open orders are [{ sym, status, … }] as the venue states them');
    if (r.problems !== undefined && !(Array.isArray(r.problems) && r.problems.every(p => typeof p === 'string')))
        throw Error('an account\'s problems are sentences');
    return r;
}

/**
 * The fields a venue states, each as the file holds it: a number as decimal text (`plain`: the shortest decimal that
 * names it, never exponent notation), every other value as text.
 */
const stated = (src, keys, decimals) => Object.fromEntries(keys.filter(k => src[k] !== undefined && src[k] !== null && !(typeof src[k] === 'number' && !Number.isFinite(src[k]))).map(k => [k, decimals.includes(k) ? plain(src[k]) : String(src[k])]));

/** The `account` record of a read-back: what the venue said of the account, its positions and its open orders. */
export function accountRecord({ venue, mode, connection, account = {}, positions = [], open = [], problems = [] }) {
    const record = { kind: 'account', venue, mode, ...(connection ? { connection: textOf(connection, 200) } : {}), ...stated(account, [...ACCOUNT_LABELS, ...ACCOUNT_NUMBERS], ACCOUNT_NUMBERS) };
    if (positions.length)
        record.positions = positions.map(p => stated(p, ['sym', 'side', ...ACCOUNT_POSITION_NUMBERS], ACCOUNT_POSITION_NUMBERS));
    if (open.length)
        record.open = open.map(o => stated(o, ['ref', 'client', 'order', 'sym', 'side', 'type', 'tif', 'status', 'state', 'submitted', ...ACCOUNT_ORDER_NUMBERS], ACCOUNT_ORDER_NUMBERS));
    const said = problems.map(p => textOf(p, 300)).filter(Boolean);
    if (said.length)
        record.problems = said;
    return validateAccountLine(record);
}

/** Whether a read-back's account record says the same as the one already in the file (the times aside). */
export function sameAccountReading(prev, next) {
    const of = r => JSON.stringify(Object.keys(r).filter(k => k !== 't').sort().map(k => [k, r[k]]));
    return !!prev && of(prev) === of(next);
}
/**
 * Read the file (`at`: its path or address, which says its language). Reports every record that does not read with its
 * line and leaves it out; repairs nothing. Times may not go backwards. `open` is true while a writer has not finished
 * the text (a reader keeps what it had and waits for the rest).
 */
export function parseMarket(text, at) {
    const lang = marketLanguage(at) ?? (['tsx', 'py', 'rs'].includes(at) ? at : null);
    if (!lang)
        throw Error(`${at} is not a market file (<name>.market.tsx, .market.py or .market.rs)`);
    const read = readMarketText(text, lang), records = [], problems = [...read.problems];
    let last = -Infinity;
    read.records.forEach((r, i) => {
        try {
            const checked = validateMarketRecord(r), t = Date.parse(checked.t);
            if (t < last)
                throw Error(`time goes backwards (${r.t})`);
            last = t;
            records.push(checked);
        }
        catch (e) {
            problems.push({ line: read.lines[i], message: e.message });
        }
    });
    return { records, problems: problems.sort((a, b) => a.line - b.line), open: read.open };
}
const ms = r => Date.parse(r.t);
/** The records up to and including `at` (ms); everything when `at` is null. */
export const upTo = (records, at = null) => at === null || !Number.isFinite(at) ? records : records.filter(r => ms(r) <= at);
/** The symbols in the order they first appear (quotes and trades name the market; positions and news do not add one). */
export function symbolsOf(records) {
    const out = [];
    for (const r of records)
        if ((r.kind === 'quote' || r.kind === 'trade' || r.kind === 'book') && !out.includes(r.sym))
            out.push(r.sym);
    return out;
}
/** How many decimals to show a symbol's prices at: the most any of its records carry, at most 6, at least 2. */
export function decimalsOf(records, sym) {
    let d = 2;
    const count = v => { const s = String(v), i = s.indexOf('.'); return i < 0 || /e/i.test(s) ? 0 : s.length - i - 1; };
    for (const r of records)
        if (r.sym === sym)
            for (const v of [r.last, r.bid, r.ask, r.price, r.avg])
                if (fin(v))
                    d = Math.max(d, Math.min(6, count(v)));
    return d;
}
/** A price, decimal text or a number, at `dp` decimals. */
export const price = (v, dp = 2) => fin(v) ? num(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }) : '–';
/** A quantity as it was stated: decimal text as written (its whole part grouped), a number up to 8 decimals; none added. */
export const quantity = v => {
    if (dec(v)) {
        const [whole, part] = v.replace(/^-/, '').split('.');
        return (v.startsWith('-') ? '-' : '') + BigInt(whole).toLocaleString('en-US') + (part ? `.${part}` : '');
    }
    return fin(v) ? num(v).toLocaleString('en-US', { maximumFractionDigits: 8 }) : '–';
};
export const signed = (v, dp = 2) => { const n = num(v); return n !== null ? (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }) : '–'; };
export const percent = v => { const n = num(v); return n !== null ? (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n * 100).toFixed(2) + '%' : '–'; };
export const clock = t => new Date(t).toISOString().slice(11, 19);

/**
 * The price series of one symbol: [{ t (ms), last, bid, ask, vol }]. The fold carries the last price forward across a
 * quote that moved without a trade (a line through a gap would draw a price nobody paid); bid and ask are what that quote stated.
 */
export function series(records, sym, at = null) {
    const out = [];
    let last = null;
    for (const r of upTo(records, at)) {
        if (r.sym !== sym || r.kind !== 'quote')
            continue;
        last = num(r.last) ?? last;
        out.push({ t: ms(r), last, bid: num(r.bid), ask: num(r.ask), vol: num(r.vol) ?? 0 });
    }
    return out.filter(p => p.last !== null);
}
/** The tape: one row per symbol — last, change since the first quote, the spread, a sparkline of the last 40 prints. */
export function tape(records, at = null) {
    const rows = [], seen = upTo(records, at);
    for (const sym of symbolsOf(seen)) {
        const s = series(seen, sym);
        if (!s.length)
            continue;
        const first = s[0].last, now = s.at(-1);
        rows.push({ sym, last: now.last, bid: now.bid, ask: now.ask, change: now.last - first, pct: first ? (now.last - first) / first : null, spark: s.slice(-40).map(p => p.last), dp: decimalsOf(seen, sym), t: now.t });
    }
    return rows;
}
/** The latest depth snapshot of a symbol at `at`: bids high → low, asks low → high, the spread, and one scale for both sides' bars. */
export function bookOf(records, sym, at = null) {
    let snap = null;
    for (const r of upTo(records, at))
        if (r.kind === 'book' && r.sym === sym)
            snap = r;
    if (!snap)
        return null;
    const level = ([p, q]) => [num(p), num(q)];
    const bids = snap.bids.map(level).sort((a, b) => b[0] - a[0]), asks = snap.asks.map(level).sort((a, b) => a[0] - b[0]);
    return { t: ms(snap), bids, asks, spread: bids.length && asks.length ? asks[0][0] - bids[0][0] : null, max: Math.max(0, ...bids.map(l => l[1]), ...asks.map(l => l[1])) };
}
/** The executions of a symbol (all when null), newest first. */
export function tradesOf(records, sym = null, at = null, limit = 200) {
    return upTo(records, at).filter(r => r.kind === 'trade' && (!sym || r.sym === sym)).map(r => ({ t: ms(r), sym: r.sym, price: num(r.price), qty: r.qty, side: r.side ?? null })).reverse().slice(0, limit);
}
/** News about a symbol (or all of it when sym is null; general news always), newest first. */
export function newsOf(records, sym = null, at = null, limit = 100) {
    return upTo(records, at).filter(r => r.kind === 'news' && (!sym || !r.sym || r.sym === sym)).map(r => ({ t: ms(r), sym: r.sym ?? null, headline: r.headline, source: r.source ?? null, tone: r.tone ?? 'neutral' })).reverse().slice(0, limit);
}
/**
 * The account's positions: the latest `position` record per symbol, marked at the latest quote. A symbol with no quote
 * has no mark, so no profit and loss (it is "–", not zero). → { rows: [{ sym, qty, avg, mark, value, pnl, pct }], value, pnl }
 */
export function positionsOf(records, at = null) {
    const seen = upTo(records, at), held = new Map();
    for (const r of seen)
        if (r.kind === 'position')
            held.set(r.sym, r);
    const rows = [...held.values()].filter(p => num(p.qty) !== 0).map(p => {
        const s = series(seen, p.sym), mark = s.at(-1)?.last ?? null, qty = num(p.qty), avg = num(p.avg);
        return { sym: p.sym, qty: p.qty, avg: p.avg, mark, value: mark === null ? null : mark * qty, pnl: mark === null ? null : (mark - avg) * qty, pct: mark === null || !avg ? null : (mark - avg) / avg * Math.sign(qty), dp: decimalsOf(seen, p.sym) };
    });
    const sum = key => rows.every(r => r[key] === null) ? null : rows.reduce((a, r) => a + (r[key] ?? 0), 0);
    return { rows, value: sum('value'), pnl: sum('pnl') };
}
/** The account's fills, newest first, with the principal that sent each order. */
export function fillsOf(records, at = null, limit = 200) {
    return upTo(records, at).filter(r => r.kind === 'fill').map(r => ({ t: ms(r), sym: r.sym, side: r.side, price: num(r.price), qty: r.qty, by: r.by ?? null, mode: r.mode ?? null, order: r.order ?? null })).reverse().slice(0, limit);
}
/**
 * The account's fills of one symbol, each placed at the quote it was done under (the last quote at or before it): a
 * Map from a quote's time to its fills, oldest first. The price chart's cursor and table read it, so they name the
 * fills drawn as triangles on the line. `quotes` is `series()` (times ascending); a fill before the first quote has no place.
 */
export function fillsByQuote(quotes, fills) {
    const out = new Map();
    for (const f of [...fills].sort((a, b) => a.t - b.t)) {
        let at = null;
        for (const q of quotes) { if (q.t > f.t) break; at = q.t; }
        if (at !== null) out.set(at, [...(out.get(at) ?? []), f]);
    }
    return out;
}
/** The notes (what the file says it is). */
export const notesOf = records => records.filter(r => r.kind === 'note').map(r => r.text);
/**
 * The last `account` record of a venue (and of one connection there, when `connection` is given): what the venue said
 * when it was last read back, with its time in ms. → { …, t } or null. The account panel shows the live read when it
 * makes one; this is what the file already holds.
 */
export function accountOf(records, { venue, connection = null }, at = null) {
    let found = null;
    for (const r of upTo(records, at))
        if (r.kind === 'account' && r.venue === venue && (connection === null || r.connection === connection))
            found = r;
    return found ? { ...found, t: ms(found) } : null;
}
/** First and last record times (ms), or null. */
export function span(records) {
    return records.length ? { start: ms(records[0]), end: ms(records.at(-1)) } : null;
}

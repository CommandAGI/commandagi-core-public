/**
 * Market viewer for `<name>.market.tsx` (or `.py`, `.rs`; domain/world/market.js, docs/formats.md "market file"): the old web app's
 * market components (QuoteStrip, PriceChart, DepthTable, RecentTrades, Fills, InstrumentHeader) and its trading
 * workbench's account, positions and orders, as one editor. Its pane shows one part or the whole terminal. A dashboard names the part:
 * `view: { view: 'tape' | 'chart' | 'book' | 'trades' | 'news' | 'positions' | 'fills' | 'orders' | 'ticket' | 'account' | 'terminal', symbol?, layout? }`.
 * Six charts of six symbols are six panes on one file. A pane follows the file while the host appends to it, reading
 * only what was written since (adapters/files.js followFile); a reload reads only the part the file grew by, not the
 * whole file again (readRecording: this file only grows). Inline SVG, no library.
 *
 * The order ticket (`view: 'ticket'`, and in the terminal) places an order as the page's person, under a market grant,
 * through the door of the file's drive (`marketDoor`): a file of the person's cloud home goes to the platform
 * (`/platform/v1/trading/*`, data/market-actions.ts; from the hosted site and from a host alike), any other file to
 * this computer's host (packages/runtime/local-host/market.mjs, POST /market/order). The door records the order in
 * this file before it goes anywhere. Three modes, with the same badge everywhere: the host
 * simulates sim against the prices this file recorded, and it is nobody's position; paper goes to the account's Alpaca
 * paper account (a real venue, no money); live is real money. The view shows a venue's acceptance as accepted, not
 * filled, and reads it back (POST /market/sync: once when the view opens with a pending venue order, every 15 s while
 * one stays pending and the pane shows the latest records, and on "read back"). The host appends the outcome (partial,
 * filled, cancelled, expired) and its executions. `view:
 * 'orders'` lists every order in the file with its outcome, a cancel and an amend (its quantity, limit or time in force)
 * where it can rest; `view: 'account'` is the venue account read back (value, buying power, cash, day change, positions
 * with unrealized P/L, open orders with cancel). A cancel is safing (any market grant naming the venue); an amendment is
 * not, and the amended order keeps the grant's bounds. Both are recorded first, and when the venue takes either it reads
 * "requested", not cancelled or amended. Without a grant, the view says so and offers the grant to the person (their explicit
 * act, bounded in time).
 */
import { h, button, tool, notice } from '../dom.js';
import { fileBar } from './chrome.js';
import { svg, readable } from './charts.js';
import { ticks } from './chart.js';
import { parseMarket, symbolsOf, decimalsOf, series, tape, bookOf, tradesOf, newsOf, positionsOf, fillsOf, fillsByQuote, notesOf, span, accountOf, price, quantity, signed, percent, clock, MARKET_VIEWS, isMarketPath } from '../../../domain/world/market.js';
import { ordersOf, simPositionsOf, isPending, restingExits, entryRests } from '../../../domain/world/orders.js';
import { placeOrderOperation, amendOrderOperation, MARKET_MESSAGES } from '../../../domain/world/market-operations.js';
import { operationForm } from '../op-panel.js';
import { VENUES, tifsOf } from '../../../domain/world/venues.js';
import { l10n } from '../i18n.js';
import { folderHeader, followFile, rewrittenTail } from '../../../runtime/adapters/files.js';
import { address, folderOf, parseAddress } from '../../../domain/world/addresses.js';
import { palette, surface, drawLines } from '../picture.js';

const decode = b => new TextDecoder().decode(b);
const tone = v => v > 0 ? 'up' : v < 0 ? 'down' : 'flat';

function sparkline(values, cls = 'mk-spark') {
    const w = 80, hgt = 22, lo = Math.min(...values), hi = Math.max(...values);
    const d = values.map((v, i) => `${i ? 'L' : 'M'}${(i / Math.max(1, values.length - 1) * w).toFixed(1)} ${(hi === lo ? hgt / 2 : hgt - 1 - (v - lo) / (hi - lo) * (hgt - 2)).toFixed(1)}`).join('');
    return svg('svg', { class: cls, viewBox: `0 0 ${w} ${hgt}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('path', { d, fill: 'none', 'stroke-width': 1.3, 'vector-effect': 'non-scaling-stroke' }));
}
/** One symbol of the tape: symbol, last, change and percent since the first print, and a sparkline. */
function cellOf(r, { onPick, active }) {
    return h('button', { type: 'button', class: `mk-cell ${tone(r.change)}${active ? ' on' : ''}`, 'data-sym': r.sym, title: l10n('workbench.ui.sym-bid-price-ask-price2', '{sym}: bid {price} · ask {price2}', { sym: r.sym, price: price(r.bid, r.dp), price2: price(r.ask, r.dp) }), onClick: () => onPick?.(r.sym) }, h('b', {}, r.sym), h('span', { class: 'mk-last' }, price(r.last, r.dp)), h('span', { class: 'mk-chg' }, `${signed(r.change, r.dp)} ${percent(r.pct)}`), sparkline(r.spark));
}
/** The ticker tape: a strip that scrolls when it is wider than the pane (but not when the viewer asks for less motion), or a list. */
function tapeEl(rows, { layout = 'strip', onPick, symbol, flag = null }) {
    if (!rows.length)
        return notice(l10n('workbench.ui.no-quotes-yet', 'No quotes yet.'), 'muted');
    const cells = () => [...(flag ? [h('div', { class: 'mk-flag', title: flag }, l10n('workbench.ui.synthetic-data', 'Synthetic data'))] : []), ...rows.map(r => cellOf(r, { onPick, active: r.sym === symbol }))];
    if (layout === 'list')
        return h('div', { class: 'mk-tape list', 'aria-label': l10n('workbench.ui.ticker-tape', 'Ticker tape') }, cells());
    const track = h('div', { class: 'mk-track' }, cells());
    const el = h('div', { class: 'mk-tape strip', 'aria-label': l10n('workbench.ui.ticker-tape', 'Ticker tape') }, track);
    // After layout: if it is wider than the pane, repeat the cells after the first set, and the track slides by one set.
    requestAnimationFrame(() => { if (track.scrollWidth > el.clientWidth + 4) {
        track.append(...cells().map(c => { c.setAttribute('aria-hidden', 'true'); c.tabIndex = -1; return c; }));
        track.style.setProperty('--mk-shift', `${track.scrollWidth / 2}px`);
        track.style.setProperty('--mk-secs', `${Math.max(12, rows.length * 4)}s`);
        el.classList.add('moving');
    } });
    return el;
}
/** Instrument header + quote strip: last, bid, ask, spread. A missing side is "–", never 0. */
function headerEl(records, sym, at) {
    const s = series(records, sym, at), now = s.at(-1), first = s[0], dp = decimalsOf(records, sym);
    const cell = (k, v, cls = '') => h('div', { class: `mk-q ${cls}` }, h('span', {}, k), h('b', {}, v));
    const spread = now?.bid != null && now?.ask != null ? now.ask - now.bid : null;
    return h('div', { class: 'mk-head' }, h('div', { class: 'mk-title' }, h('strong', {}, sym), now ? h('span', { class: `mk-chg ${tone(now.last - first.last)}` }, `${signed(now.last - first.last, dp)} ${percent(first.last ? (now.last - first.last) / first.last : null)}`) : null), h('div', { class: 'mk-quotes' }, cell('last', price(now?.last, dp), 'strong'), cell('bid', price(now?.bid, dp)), cell('ask', price(now?.ask, dp)), cell('spread', price(spread, dp))));
}
/**
 * The price line (last print carried forward), the bid/ask band, and the volume strip under it. It is readable
 * without its picture (charts.js `readable`): a hidden table of time, last, bid, ask and volume, and a cursor the
 * keyboard moves on the focused plot as the pointer does.
 */
function chartEl(records, sym, at, { compact = false } = {}) {
    const s = series(records, sym, at), dp = decimalsOf(records, sym), box = h('div', { class: 'mk-chart', 'data-sym': sym });
    if (!s.length)
        return h('div', { class: 'mk-chart empty' }, notice(l10n('workbench.ui.no-quotes-for-sym', 'No quotes for {sym}.', { sym }), 'muted'));
    const draw = () => {
        const W = Math.max(200, box.clientWidth), H = Math.max(90, box.clientHeight), m = { l: 52, r: 8, t: 6, b: 16 }, volH = Math.min(30, H * .2);
        const vals = s.flatMap(p => [p.last, p.bid, p.ask].filter(v => v !== null)), lo0 = Math.min(...vals), hi0 = Math.max(...vals), span = hi0 === lo0 ? 1 : hi0 - lo0, lo = lo0 - span * .06, hi = hi0 + span * .06;
        const t0 = s[0].t, t1 = s.at(-1).t, X = t => m.l + (t1 === t0 ? .5 : (t - t0) / (t1 - t0)) * (W - m.l - m.r), plotB = H - m.b - volH - 2, Y = v => plotB - (v - lo) / (hi - lo) * (plotB - m.t);
        const label = l10n('workbench.ui.market-chart-label', '{sym} price, {lo} to {hi}', { sym, lo: price(lo0, dp), hi: price(hi0, dp) });
        const el = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'mk-svg', role: 'img', 'aria-label': label });
        for (const t of ticks(lo, hi, Math.max(2, Math.floor(H / 40))))
            el.append(svg('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: 'cv-grid' }), svg('text', { x: m.l - 5, y: Y(t) + 3, class: 'cv-tick', 'text-anchor': 'end' }, price(t, dp)));
        const bandTop = s.filter(p => p.ask !== null && p.bid !== null);
        if (bandTop.length > 1)
            el.append(svg('polygon', { points: [...bandTop.map(p => `${X(p.t).toFixed(1)},${Y(p.ask).toFixed(1)}`), ...[...bandTop].reverse().map(p => `${X(p.t).toFixed(1)},${Y(p.bid).toFixed(1)}`)].join(' '), class: 'mk-band' }));
        el.append(svg('path', { d: s.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)} ${Y(p.last).toFixed(1)}`).join(''), class: 'mk-line', fill: 'none' }));
        const vmax = Math.max(...s.map(p => p.vol), 0);
        if (vmax > 0)
            for (const p of s)
                if (p.vol > 0) {
                    const bh = Math.max(1, p.vol / vmax * volH);
                    el.append(svg('rect', { x: X(p.t) - 1.5, y: H - m.b - bh, width: 3, height: bh, class: 'mk-vol' }));
                }
        // Mark the account's own fills on this symbol on the line, where each was done: a triangle up for a buy, down for a sell.
        const mine = fillsOf(records, at, 400).filter(f => f.sym === sym && f.t >= t0 && f.t <= t1);
        for (const f of mine) {
            const x = X(f.t), y = Y(f.price), up = f.side === 'buy';
            // Draw a sim fill hollow: it was simulated here, against these prices, and nobody holds it.
            el.append(svg('path', { d: up ? `M${x} ${y - 2}l-5 9h10z` : `M${x} ${y + 2}l-5 -9h10z`, class: `mk-fill ${up ? 'up' : 'down'}${f.mode === 'sim' ? ' sim' : ''}` }, svg('title', {}, `${f.mode ? `${f.mode} · ` : ''}${f.side} ${quantity(f.qty)} at ${price(f.price, dp)} · ${f.by ?? l10n('workbench.ui.principal-not-recorded', 'Principal not recorded')}`)));
        }
        // The cursor and the table name those fills too: each quote's column holds the fills done under it.
        const fillWords = f => `${f.mode ? `${f.mode} ` : ''}${f.side} ${quantity(f.qty)} at ${price(f.price, dp)}`, doneAt = fillsByQuote(s, mine);
        const stamp = t => t1 - t0 > 36 * 3600 * 1000 ? new Date(t).toISOString().slice(5, 10) : clock(t);
        el.append(svg('text', { x: m.l, y: H - 3, class: 'cv-tick' }, stamp(t0)), svg('text', { x: W - m.r, y: H - 3, class: 'cv-tick', 'text-anchor': 'end' }, stamp(t1)));
        const cross = svg('line', { x1: -10, x2: -10, y1: m.t, y2: plotB, class: 'cv-cursor' }), tip = h('div', { class: 'mk-tip' });
        el.append(cross);
        const when = t => `${t1 - t0 > 36 * 3600 * 1000 ? new Date(t).toISOString().slice(5, 10) + ' ' : ''}${clock(t)}`;
        const byT = new Map(s.map(p => [p.t, p]));
        const show = a => {
            box.chartAt = a?.x;
            cross.setAttribute('x1', a ? X(a.x) : -10);
            cross.setAttribute('x2', a ? X(a.x) : -10);
            const p = a && byT.get(a.x);
            tip.textContent = p ? `${when(p.t)} · ${price(p.last, dp)}${p.vol ? ` · ${l10n('workbench.ui.market-vol', 'Vol {vol}', { vol: p.vol })}` : ''}${doneAt.has(p.t) ? ` · ${doneAt.get(p.t).map(fillWords).join('; ')}` : ''}` : '';
        };
        const pts = k => s.filter(p => p[k] !== null && p[k] !== undefined).map(p => [p.t, p[k]]);
        const words = readable(el, { caption: label, xName: l10n('workbench.ui.time', 'Time'), fmtX: when, fmtY: v => price(v, dp), show,
            series: [{ label: l10n('workbench.ui.market-last', 'Last'), points: pts('last') }, { label: l10n('workbench.ui.market-bid', 'Bid'), points: pts('bid') }, { label: l10n('workbench.ui.market-ask', 'Ask'), points: pts('ask') }, ...(vmax > 0 ? [{ label: l10n('workbench.ui.market-volume', 'Volume'), points: pts('vol'), fmt: quantity }] : []), ...(mine.length ? [{ label: l10n('workbench.ui.fills', 'Fills'), points: [...doneAt].map(([t, fs]) => [t, fs.map(fillWords).join('; ')]), fmt: String }] : [])] });
        el.addEventListener('pointermove', e => {
            const r = el.getBoundingClientRect();
            words.select(words.nearest(t0 + (e.clientX - r.left - m.l) / (r.width - m.l - m.r) * (t1 - t0)));
        });
        el.addEventListener('pointerleave', () => { if (document.activeElement !== el) words.select(-1); });
        // A redraw (the pane resized) keeps the keyboard and the cursor where they were.
        const focused = box.contains(document.activeElement) && document.activeElement.matches('.mk-svg');
        box.replaceChildren(el, tip, words.table, words.live);
        if (box.chartAt !== undefined && byT.has(box.chartAt))
            words.select(words.nearest(box.chartAt));
        if (focused)
            el.focus();
    };
    box.draw = draw;
    return box;
}
/** Depth: bids and asks in priority order, with bars scaled by one maximum across both sides. */
function bookEl(records, sym, at, { limit = 10 } = {}) {
    const b = bookOf(records, sym, at), dp = decimalsOf(records, sym);
    if (!b)
        return h('div', { class: 'mk-book empty' }, notice(l10n('workbench.ui.no-order-book-for-sym', 'No order book for {sym}.', { sym }), 'muted'));
    const side = (name, levels, cls) => h('table', { class: `mk-depth ${cls}`, 'aria-label': l10n('workbench.ui.name-levels', '{name} levels', { name }) }, h('thead', {}, h('tr', {}, h('th', {}, name), h('th', { class: 'r' }, l10n('workbench.ui.size', 'Size')))), h('tbody', {}, levels.slice(0, limit).map(([p, q]) => h('tr', { style: { '--fill': `${Math.max(2, q / b.max * 100).toFixed(1)}%` } }, h('td', {}, price(p, dp)), h('td', { class: 'r' }, price(q, 0))))));
    return h('div', { class: 'mk-book', 'data-sym': sym }, h('div', { class: 'mk-book-head' }, l10n('workbench.ui.sym-depth', '{sym} depth', { sym }), h('span', {}, b.spread === null ? l10n('workbench.ui.one-sided', 'One-sided') : l10n('workbench.ui.spread-price', 'Spread {price}', { price: price(b.spread, dp) }))), h('div', { class: 'mk-sides' }, side('bid', b.bids, 'bids'), side('ask', b.asks, 'asks')));
}
function tradesEl(records, sym, at) {
    const rows = tradesOf(records, sym, at, 60);
    if (!rows.length)
        return h('div', { class: 'mk-trades empty' }, notice(l10n('workbench.ui.no-executions-yet', 'No executions yet.'), 'muted'));
    return h('div', { class: 'mk-scroll' }, h('table', { class: 'mk-table trades', 'aria-label': l10n('workbench.ui.executions', 'Executions') }, h('thead', {}, h('tr', {}, h('th', {}, l10n('workbench.ui.price', 'Price')), h('th', { class: 'r' }, l10n('workbench.ui.size', 'Size')), sym ? null : h('th', {}, l10n('workbench.ui.sym', 'Sym')), h('th', { class: 'r' }, l10n('workbench.ui.time', 'Time')))), h('tbody', {}, rows.map(t => h('tr', {}, h('td', { class: t.side === 'buy' ? 'up' : t.side === 'sell' ? 'down' : '', title: t.side ? l10n('workbench.ui.aggressor-side', 'Aggressor {side}', { side: t.side }) : l10n('workbench.ui.the-tape-does-not-say-who', 'The tape does not say who aggressed') }, price(t.price, decimalsOf(records, t.sym))), h('td', { class: 'r' }, quantity(t.qty)), sym ? null : h('td', {}, t.sym), h('td', { class: 'r dim' }, clock(t.t)))))));
}
function newsEl(records, sym, at) {
    const rows = newsOf(records, sym, at);
    if (!rows.length)
        return h('div', { class: 'mk-news empty' }, notice(l10n('workbench.ui.no-news', 'No news.'), 'muted'));
    return h('ul', { class: 'mk-news', 'aria-label': l10n('workbench.ui.news', 'News') }, rows.map(n => h('li', { class: n.tone }, h('div', { class: 'mk-news-meta' }, h('span', { class: 'dim' }, clock(n.t)), n.sym ? h('b', {}, n.sym) : null, n.source ? h('span', { class: 'dim' }, n.source) : null), h('span', { class: 'mk-headline' }, n.headline))));
}
/** Positions folded from sim fills: simulated here against the file's prices, listed separately, never anyone's holding. */
function simEl(records, at) {
    const rows = simPositionsOf(records, at);
    if (!rows.length)
        return null;
    return h('div', { class: 'mk-paper' }, h('div', { class: 'mk-sub' }, l10n('workbench.ui.sim-positions-simulated-here-not-held', 'Sim positions (simulated here, not held)')), h('table', { class: 'mk-table sim-positions', 'aria-label': l10n('workbench.ui.sim-positions', 'Sim positions') }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.symbol', 'Symbol'), l10n('workbench.ui.qty', 'Qty'), l10n('workbench.ui.avg', 'Avg')].map((c, i) => h('th', { class: i ? 'r' : '' }, c)))), h('tbody', {}, rows.map(r => h('tr', { class: 'sim' }, h('td', {}, h('b', {}, r.sym)), h('td', { class: 'r' }, quantity(r.qty)), h('td', { class: 'r' }, price(r.avg, decimalsOf(records, r.sym))))))));
}
function positionsEl(records, at) {
    const p = positionsOf(records, at), sim = simEl(records, at);
    if (!p.rows.length)
        return h('div', { class: 'mk-pos empty' }, notice(l10n('workbench.ui.no-positions', 'No positions.'), 'muted'), sim);
    return h('div', { class: 'mk-scroll' }, h('table', { class: 'mk-table positions', 'aria-label': l10n('workbench.ui.positions', 'Positions') }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.symbol', 'Symbol'), l10n('workbench.ui.qty', 'Qty'), l10n('workbench.ui.avg', 'Avg'), l10n('workbench.ui.mark', 'Mark'), l10n('workbench.ui.value', 'Value'), 'P&L', '%'].map((c, i) => h('th', { class: i ? 'r' : '' }, c)))), h('tbody', {}, p.rows.map(r => h('tr', {}, h('td', {}, h('b', {}, r.sym)), h('td', { class: 'r' }, quantity(r.qty)), h('td', { class: 'r' }, price(r.avg, r.dp)), h('td', { class: 'r' }, price(r.mark, r.dp)), h('td', { class: 'r' }, price(r.value, 2)), h('td', { class: `r ${tone(r.pnl)}` }, signed(r.pnl, 2)), h('td', { class: `r ${tone(r.pct)}` }, percent(r.pct))))), h('tfoot', {}, h('tr', {}, h('td', { colSpan: 4 }, l10n('workbench.ui.total', 'Total')), h('td', { class: 'r' }, price(p.value, 2)), h('td', { class: `r ${tone(p.pnl)}` }, signed(p.pnl, 2)), h('td', {})))), sim);
}
function fillsEl(records, at) {
    const rows = fillsOf(records, at, 80);
    if (!rows.length)
        return h('div', { class: 'mk-fills empty' }, notice(l10n('workbench.ui.no-fills', 'No fills.'), 'muted'));
    return h('div', { class: 'mk-scroll' }, h('table', { class: 'mk-table fills', 'aria-label': l10n('workbench.ui.fills', 'Fills') }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.time', 'Time'), l10n('workbench.ui.symbol', 'Symbol'), l10n('workbench.ui.side', 'Side'), l10n('workbench.ui.price', 'Price'), l10n('workbench.ui.qty', 'Qty'), l10n('workbench.ui.sent-by', 'Sent by'), l10n('workbench.ui.mode', 'Mode')].map((c, i) => h('th', { class: i > 2 && i < 5 ? 'r' : '' }, c)))), h('tbody', {}, rows.map(f => h('tr', { class: f.mode === 'sim' ? 'sim' : '' }, h('td', { class: 'dim' }, clock(f.t)), h('td', {}, f.sym), h('td', { class: f.side === 'buy' ? 'up' : 'down' }, f.side), h('td', { class: 'r' }, price(f.price, decimalsOf(records, f.sym))), h('td', { class: 'r' }, quantity(f.qty)), h('td', { class: 'dim' }, f.by ?? l10n('workbench.ui.not-recorded', 'Not recorded')), h('td', {}, modeBadge(f.mode)))))));
}
/** Sim, paper or live, with the same words everywhere: sim was simulated here; paper went to a venue's paper account; live is real money. */
function modeBadge(mode) {
    if (!mode)
        return h('span', { class: 'dim' }, '–');
    const [label, title] = mode === 'sim' ? [l10n('workbench.ui.sim', 'Sim'), l10n('workbench.ui.simulated-here-against-the-recorded-prices-nobody', 'Simulated here against the recorded prices; nobody holds it')]
        : mode === 'paper' ? [l10n('workbench.ui.paper', 'Paper'), l10n('workbench.ui.sent-to-a-venue-s-paper-trading-account', 'Sent to a venue\'s paper-trading account: a real venue, no money moves')]
            : [l10n('workbench.ui.live-real-money', 'Live'), l10n('workbench.ui.sent-to-a-venue-account-that-trades-real', 'Sent to a venue account that trades real money')];
    return h('span', { class: `mk-mode ${mode}`, title }, label);
}
/** A venue's name for people. */
function venueLabel(id) {
    const v = VENUES[id];
    return id === 'sim' ? l10n('workbench.ui.sim-simulated-here', 'Sim (simulated here)') : !v ? id : v.mode === 'paper' ? l10n('workbench.ui.venue-paper-no-money', '{venue} · paper (no money)', { venue: v.label }) : l10n('workbench.ui.venue-live-real-money', '{venue} · live (real money)', { venue: v.label });
}

// ─── the door: orders, read-back and cancel go to the file's drive, as the page's person ─────────────────────────
const windowToken = () => document.querySelector('meta[name="commandagi-window"]')?.content ?? '';
/**
 * Where a market file's orders go (pure but for `fetch`). A file of an account's cloud home: the platform's market
 * actions (`/platform/v1/trading/*`, the path in the home; the page's session on the hosted site, the host's key on a
 * host). Any other file: this computer's host (`/market/*`, the file by its address, `hdr` naming its folder). Every
 * answer is `{ ok, status, json }` with the host's words: a refusal's `json.error`, and `json.grant` when a market
 * grant would let it through.
 */
export function marketDoor(fileAt, { token = windowToken(), hdr = {}, signedIn = () => true } = {}) {
    let home = null;
    try {
        const a = fileAt ? parseAddress(fileAt) : null;
        if (a?.scheme === 'cloud' && a.drive.startsWith('cloud://home/') && a.path)
            home = { drive: a.drive, account: a.drive.slice('cloud://home/'.length), path: a.path };
    }
    catch { /* not an address: the host's */ }
    const auth = token ? { 'x-commandagi-window': token } : {};
    async function send(method, url, body, extra = {}) {
        const r = await fetch(url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...auth, ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const json = await r.json().catch(() => ({}));
        // The platform says a refusal as { error: 'market', detail }; the view reads the host's { error, grant }.
        if (home && !r.ok)
            return { ok: false, status: r.status, json: { ...json, error: json.detail ?? json.error ?? String(r.status), grant: r.status === 403 && /holds no market grant/.test(json.detail ?? '') } };
        return { ok: r.ok, status: r.status, json };
    }
    if (home) {
        const v1 = p => `/platform/v1${p}`;
        return {
            ready: true, path: home.path, cloud: true,
            // Signed out, a person has no venues: the page does not ask (its 401 was an error in a visitor's console on
            // the shipped example terminal).
            venues: () => signedIn() ? send('GET', v1('/trading/venues')).then(r => (r.ok ? r.json.venues ?? [] : [])) : Promise.resolve([]),
            order: body => send('POST', v1('/trading/order'), { ...body, path: home.path }),
            sync: body => send('POST', v1('/trading/account'), { ...body, ...(body.path ? { path: home.path } : {}) }),
            cancel: body => send('POST', v1('/trading/cancel'), { ...body, path: home.path }),
            amend: body => send('POST', v1('/trading/amend'), { ...body, path: home.path }),
            // i18n-ignore: the note is written into the grant (a record), not shown in the shell
            grant: venue => send('POST', v1('/accounts/me/standing-grants'), { principal: `person:${home.account}`, market: { folder: folderOf(fileAt), venues: [venue] }, expiresAt: Date.now() + 8 * 3600000, note: `orders from ${home.path}` }),
        };
    }
    return {
        ready: !!token, path: fileAt, cloud: false,
        venues: () => send('GET', '/market/venues').then(r => (r.ok && Array.isArray(r.json) ? r.json : []), () => []),
        order: body => send('POST', '/market/order', { ...body, path: fileAt }, hdr),
        sync: body => send('POST', '/market/sync', { ...body, ...(body.path ? { path: fileAt } : {}) }, hdr),
        cancel: body => send('POST', '/market/cancel', { ...body, path: fileAt }, hdr),
        amend: body => send('POST', '/market/amend', { ...body, path: fileAt }, hdr),
        // i18n-ignore: the note is written into grants.json (a record), not shown in the shell
        grant: venue => send('POST', '/devices/grants', { venues: [venue], hours: 8, note: `orders from ${fileAt}` }, hdr),
    };
}
/** The venue's answer at the last read-back of each (file, venue), kept while the page lives (a reload remounts the view). */
const readBacks = new Map();
const readKey = (path, venue) => `${path ?? ''}\u0000${venue}`;
/** The time of the last automatic read-back of each (file, pending orders), so a remount does not ask the venue again at once. */
const autoRead = new Map();
/** Each door's venues, asked once while the page lives. */
const venuesAsked = new Map();
const venuesNow = door => { const k = door.cloud ? 'cloud' : 'host'; if (!venuesAsked.has(k)) venuesAsked.set(k, door.venues().catch(() => [])); return venuesAsked.get(k); };
/** How often an open view reads a pending venue order back. A sim order never rests, so it is never polled. */
const POLL_MS = 15000;
/** Reads in flight, so the timer does not ask a venue while a person's own read or cancel is asking it. */
let reading = 0;
/** The timer's reads in flight: a person's own order or cancel waits for them, so the file's records do not interleave. */
let asking = Promise.resolve();
/** Wait for the timer's read, but not forever: a stuck read must never hold a person's order. */
const settled = () => Promise.race([asking, new Promise(r => setTimeout(r, 5000))]);
/** Read a venue back: the account, and the outcome of this file's pending orders there (the door appends it). */
async function readBack(door, venue, withFile = true) {
    reading++;
    try {
        const r = await door.sync({ ...(withFile ? { path: door.path } : {}), venue }).catch(e => ({ ok: false, json: { error: e.message } }));
        readBacks.set(readKey(door.path, venue), r.ok ? r.json : { venue, error: r.json.error ?? String(r.status) });
        return r;
    }
    finally { reading--; }
}
/** The grant that the person makes at the page (their explicit act, 8 hours, this file's folder) when an action was refused for lack of a grant. */
function grantButton(venue, door, result) {
    return button(l10n('workbench.ui.grant-my-person-orders-on-venue-for', 'Grant my person orders on {venue} for 8 hours', { venue }), async () => {
        const r = await door.grant(venue).catch(e => ({ ok: false, json: { error: e.message } }));
        result.replaceChildren(r.ok ? notice(l10n('workbench.ui.granted-send-it-again', 'Granted: send it again'), 'success') : notice(r.json.error ?? r.json.detail ?? String(r.status), 'error'));
    });
}
/** Cancel a resting venue order (safing: any market grant naming the venue), then read the venue back. */
async function cancelOrder({ door, order, leg, ref, venue, sym }, result, after) {
    result.replaceChildren(notice(l10n('workbench.ui.recording-the-cancel', 'Recording the cancel…'), 'muted'));
    await settled();
    try {
        const r = await door.cancel({ ...(order ? { order, ...(leg ? { leg } : {}) } : { ref, venue, ...(sym ? { sym } : {}) }) });
        if (!r.ok) {
            result.replaceChildren(notice(r.json.error ?? String(r.status), 'error'), ...(r.json.grant ? [grantButton(venue, door, result)] : []));
            return;
        }
        // i18n-ignore: the cancel's id and its recorded state word, and the venue's own error
        result.replaceChildren(notice(`${r.json.cancel}: ${r.json.state}${r.json.error ? ` — ${r.json.error}` : ''}`, r.json.state === 'requested' ? 'success' : r.json.state === 'unknown' ? 'warn' : 'error'), notice(l10n('workbench.ui.requested-is-not-cancelled-the-read-back', 'Requested is not cancelled: the read-back says what became of the order'), 'muted'));
        await readBack(door, r.json.venue ?? venue);
        after?.();
    }
    catch (e) {
        result.replaceChildren(notice(l10n('workbench.ui.no-answer-from-the-host-the-cancel', 'No answer from the host ({message}): the cancel may or may not have been recorded; read the file before sending it again', { message: e.message }), 'warn'));
    }
}

/** Amend a resting order's terms (the declared `amendOrder`), then read the venue back: the read-back says whether it rests as amended. */
async function amendOrder({ door, order, result, box, after }) {
    // The form's fields are the file's decimal text, so an unchanged field is the same text and is not sent.
    const initial = { qty: order.qty, ...(order.limit !== undefined ? { limit: order.limit } : {}), ...(order.tif ? { tif: order.tif } : {}) };
    const ctx = {
        /** The host's answer; its refusal thrown (nothing was recorded); `{ unanswered }` when no answer came back. */
        async amend(params) {
            // The form starts at the order's terms; only what the person changed is sent (an amendment names what changes).
            const changes = Object.fromEntries(Object.entries(params).filter(([k, v]) => v !== undefined && v !== initial[k]));
            let r;
            try { r = await door.amend({ order: order.id, ...changes }); }
            catch (e) { return { unanswered: e.message }; }
            if (!r.ok) throw Error(r.json.error ?? String(r.status));
            return r.json;
        },
    };
    const form = await operationForm(amendOrderOperation, ctx, {
        messages: MARKET_MESSAGES, applyLabel: l10n('workbench.ui.send-the-amendment', 'Send the amendment'), initial,
        onDone(j) {
            // No answer is not a refusal: the amendment may be in the file, so the view does not say it was not sent.
            if (j.unanswered !== undefined)
                return void result.replaceChildren(notice(l10n('workbench.ui.no-answer-from-the-host-message-the-amendment', 'No answer from the host ({message}): the amendment may or may not have been recorded; read the file before sending it again', { message: j.unanswered }), 'warn'));
            const level = j.state === 'requested' ? 'success' : j.state === 'unknown' ? 'warn' : 'error';
            // i18n-ignore: an amendment's id, its recorded state word and the venue's own error
            result.replaceChildren(notice(`${j.amend}: ${j.state}${j.ref ? ` · ${j.ref}` : ''}${j.error ? ` — ${j.error}` : ''}`, level), notice(l10n('workbench.ui.requested-is-not-an-order-resting-as-amended', 'Requested is not an order resting as amended: the read-back says what became of the order'), 'muted'));
            void readBack(door, order.venue).then(() => after?.());
        },
    });
    box.replaceChildren(h('div', { class: 'mk-sub' }, l10n('workbench.ui.amend-order', 'Amend {order}', { order: order.id })), form.element);
}

/** Every order in the file, newest first, with its outcome (an order with no answer is unknown), and a cancel where it rests. */
function ordersEl(records, at, { door, onChanged } = {}) {
    const rows = ordersOf(records, at);
    if (!rows.length)
        return h('div', { class: 'mk-orders empty' }, notice(l10n('workbench.ui.no-orders', 'No orders.'), 'muted'));
    const can = !!door?.ready && !!door.path && at === null, result = h('div', { class: 'mk-ticket-result', role: 'status' }), amendBox = h('div', { class: 'mk-amend' });
    const pendingVenues = [...new Set(rows.filter(isPending).map(o => o.venue))];
    // A toolbar's action is an icon, its name on hover: the venue's state is brought into the file.
    const readBtn = can && pendingVenues.length ? tool('download', l10n('workbench.ui.read-back-from-the-venue', 'Read back from the venue'), async () => {
        result.replaceChildren(notice(l10n('workbench.ui.asking-the-venue', 'Asking the venue…'), 'muted'));
        const answers = await Promise.all(pendingVenues.map(v => readBack(door, v)));
        const bad = answers.find(a => !a.ok);
        if (bad)
            result.replaceChildren(notice(bad.json.error ?? String(bad.status), 'error'));
        if (answers.some(a => a.ok && a.json.recorded))
            onChanged?.();
        else if (!bad)
            result.replaceChildren(notice(l10n('workbench.ui.nothing-changed-at-the-venue', 'Nothing changed at the venue'), 'muted'));
    }, { class: 'mk-read' }) : null;
    // The state and its action are together (the cancel beside the state it would change), before the columns that a
    // narrow pane can cut off. The venue shows as its mode's badge (sim · paper · live), with its name on hover.
    // The order in its own words: its type and the price or prices the record holds for it.
    // A bracket adds its two exits, each with the state the venue last said: they end together.
    const exitWords = (o, dp) => o.legs ? o.legs.map(l => ` · ${l.leg} ${price(l.price, dp)} ${l.state}`).join('') : '';
    const orderWords = (o, dp) => (o.type === 'stop-limit' ? `${o.type} ${price(o.limit, dp)} · stop ${price(o.stop, dp)}` : o.type === 'stop' ? `${o.type} ${price(o.stop, dp)}` : o.type === 'limit' ? `${o.type} ${price(o.limit, dp)}` : o.type) + exitWords(o, dp);
    const stateOf = o => {
        const c = o.cancels?.at(-1);
        // An amendment the venue took is the order's terms now: say when, so the row's quantity and limit are not read
        // as what was first placed.
        const amended = o.amended ? h('span', { class: 'dim', title: l10n('workbench.ui.amended-at-time', 'Amended at {time}', { time: clock(o.amended) }) }, ` · ${l10n('workbench.ui.amended', 'Amended')}`) : null;
        return h('td', { class: `mk-state ${o.state}`, title: o.error ?? o.ref ?? '' }, h('span', { class: 'mk-state-text' }, o.state, amended, c && isPending(o) ? h('span', { class: 'dim' }, ` · ${l10n('workbench.ui.cancel-state', 'Cancel {state}', { state: c.state })}`) : null), can && isPending(o) && entryRests(o) ? button(l10n('workbench.ui.cancel', 'Cancel'), () => void cancelOrder({ door, order: o.id, venue: o.venue }, result, onChanged), { class: 'mk-cancel', 'data-cancel': o.id }) : null, ...(can ? restingExits(o) : []).map(l => button(l10n('workbench.ui.cancel-exit', 'Cancel {leg}', { leg: l.leg }), () => void cancelOrder({ door, order: o.id, leg: l.leg, venue: o.venue }, result, onChanged), { class: 'mk-cancel', 'data-cancel': o.id, 'data-leg': l.leg })), can && isPending(o) && o.type === 'limit' ? button(l10n('workbench.ui.amend', 'Amend'), () => void amendOrder({ door, order: o, result, box: amendBox, after: onChanged }), { class: 'mk-amend-btn', 'data-amend': o.id }) : null);
    };
    return h('div', { class: 'mk-orders' }, readBtn || can ? h('div', { class: 'mk-trow' }, readBtn) : null, result, amendBox, h('div', { class: 'mk-scroll' }, h('table', { class: 'mk-table orders', 'aria-label': l10n('workbench.ui.orders', 'Orders') }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.time', 'Time'), l10n('workbench.ui.symbol', 'Symbol'), l10n('workbench.ui.side', 'Side'), l10n('workbench.ui.qty', 'Qty'), l10n('workbench.ui.type', 'Type'), l10n('workbench.ui.venue', 'Venue'), l10n('workbench.ui.state', 'State'), l10n('workbench.ui.sent-by', 'Sent by')].map((c, i) => h('th', { class: [i === 3 ? 'r' : '', i === 0 ? 'mk-o-time' : '', i === 7 ? 'mk-o-by' : ''].filter(Boolean).join(' ') }, c)))), h('tbody', {}, rows.map(o => h('tr', { 'data-order': o.id, 'data-state': o.state, title: `${clock(o.t)} · ${o.venue} · ${o.by ?? ''}` }, h('td', { class: 'dim mk-o-time' }, clock(o.t)), h('td', {}, o.sym), h('td', { class: o.side === 'buy' ? 'up' : 'down' }, o.side), h('td', { class: 'r' }, o.filled !== undefined && o.filled !== o.qty ? `${quantity(o.filled)}/${quantity(o.qty)}` : quantity(o.qty)), h('td', {}, orderWords(o, decimalsOf(records, o.sym))), h('td', { class: 'mk-o-venue', title: o.venue }, modeBadge(o.mode)), stateOf(o), h('td', { class: 'dim mk-o-by' }, o.by)))))));
}

/**
 * A venue account read back through the platform (the old trading workbench's portfolio and orders): value, buying
 * power, cash, day change; positions with unrealized P/L; open orders, each with cancel. The host appends to the file
 * what the account says about this file's orders, and the account as it stated it (`account` records,
 * domain/world/market.js `accountOf`): before this page reads the venue, or when it cannot, the panel shows the last
 * read recorded in the file, with the time of that read. A recorded snapshot offers no cancel: it is a recording, not
 * the venue's open list now.
 */
function accountEl({ door, venue: wanted, onVenue, onChanged, records = null, at = null }) {
    const box = h('div', { class: 'mk-account', 'aria-label': l10n('workbench.ui.venue-account', 'Venue account') });
    if (!door.ready) {
        box.append(notice(l10n('workbench.ui.venue-accounts-are-read-through-this-computer-s', 'Venue accounts are read through this computer\'s commandagi host; this page has none'), 'muted'));
        return box;
    }
    // The platform never reaches a computer's own gateway (IBKR): a cloud file's account is not read there.
    const ids = Object.keys(VENUES).filter(id => VENUES[id].mode !== 'sim' && !(door.cloud && VENUES[id].gateway));
    let venue = ids.includes(wanted) ? wanted : ids[0];
    const sel = h('select', { 'aria-label': l10n('workbench.ui.venue', 'Venue'), onChange: e => { venue = e.target.value; onVenue?.(venue); render(); } }, ids.map(id => h('option', { value: id, selected: id === venue }, venueLabel(id))));
    const result = h('div', { class: 'mk-ticket-result', role: 'status' }), body = h('div', { class: 'mk-account-body' });
    const refresh = tool('download', l10n('workbench.ui.read-back', 'Read back'), async () => {
        refresh.disabled = true;
        result.replaceChildren(notice(l10n('workbench.ui.asking-the-venue', 'Asking the venue…'), 'muted'));
        const r = await readBack(door, venue);
        refresh.disabled = false;
        result.replaceChildren();
        if (r.ok && r.json.recorded)
            onChanged?.();
        else
            render();
    }, { class: 'mk-read' });
    const card = (k, v, cls = '') => h('div', { class: `mk-q ${cls}` }, h('span', {}, k), h('b', {}, v));
    /** The file's last `account` record of this venue, in the shape the live answer has. */
    function recorded() {
        const r = records && accountOf(records, { venue }, at);
        if (!r)
            return null;
        return { live: false, mode: r.mode, connection: r.connection ? { label: r.connection } : null, account: r, positions: r.positions ?? [], open: r.open ?? [], problems: r.problems ?? [], read: new Date(r.t).toISOString() };
    }
    function render() {
        const live = readBacks.get(readKey(door.path, venue)), kept = recorded();
        // The newer reading wins: another reader (an agent's read-back) may have recorded the account after this page read it.
        const shown = live && !live.error && !(kept && Date.parse(kept.read) > Date.parse(live.read)) ? { ...live, live: true } : kept;
        body.replaceChildren();
        if (live?.error)
            body.append(notice(live.error, 'error'));
        if (!shown)
            return void body.append(notice(l10n('workbench.ui.not-read-yet-read-back-asks-the', 'Not read yet: read back asks the venue, through the platform, for this account'), 'muted'));
        const a = shown.account;
        // i18n-ignore: the venue's own words (account status, connection label, problems, order status), numbers and %
        body.append(...(shown.live ? [] : [notice(l10n('workbench.ui.recorded-at-time-the-venue-said-this', 'Recorded at {time}: the venue said this when it was last read back', { time: clock(Date.parse(shown.read)) }), 'muted')]), h('div', { class: 'mk-account-head' }, modeBadge(shown.mode), h('b', {}, shown.connection?.label ?? ''), a.status ? h('span', { class: 'dim' }, a.status) : null, shown.live ? h('span', { class: 'dim' }, l10n('workbench.ui.read-at-time', 'Read at {time}', { time: clock(Date.parse(shown.read)) })) : null), ...(shown.problems?.length ? [notice(shown.problems.join('; '), 'warn')] : []), h('div', { class: 'mk-quotes mk-cards' }, card(l10n('workbench.ui.portfolio-value', 'Portfolio value'), price(a.value, 2), 'strong'), card(l10n('workbench.ui.buying-power', 'Buying power'), price(a.buyingPower, 2)), card(l10n('workbench.ui.cash', 'Cash'), price(a.cash, 2)), card(l10n('workbench.ui.day-change', 'Day change'), `${signed(a.dayChange, 2)} ${percent(a.dayChangePct)}`, tone(a.dayChange))), h('div', { class: 'mk-sub' }, l10n('workbench.ui.positions-at-the-venue', 'Positions at the venue')), shown.positions.length ? h('div', { class: 'mk-scroll' }, h('table', { class: 'mk-table venue-positions', 'aria-label': l10n('workbench.ui.positions-at-the-venue', 'Positions at the venue') }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.symbol', 'Symbol'), l10n('workbench.ui.qty', 'Qty'), l10n('workbench.ui.avg', 'Avg'), l10n('workbench.ui.price', 'Price'), l10n('workbench.ui.value', 'Value'), l10n('workbench.ui.unrealized-p-l', 'Unrealized P/L'), '%'].map((c, i) => h('th', { class: i ? 'r' : '' }, c)))), h('tbody', {}, shown.positions.map(p => h('tr', {}, h('td', {}, h('b', {}, p.sym), p.side === 'short' ? h('span', { class: 'dim' }, ` ${l10n('workbench.ui.short', 'Short')}`) : null), h('td', { class: 'r' }, quantity(p.qty)), h('td', { class: 'r' }, price(p.avg, 2)), h('td', { class: 'r' }, price(p.price, 2)), h('td', { class: 'r' }, price(p.value, 2)), h('td', { class: `r ${tone(p.pl)}` }, signed(p.pl, 2)), h('td', { class: `r ${tone(p.plPct)}` }, percent(p.plPct))))))) : notice(l10n('workbench.ui.no-positions', 'No positions.'), 'muted'), h('div', { class: 'mk-sub' }, l10n('workbench.ui.open-orders-at-the-venue', 'Open orders at the venue')), shown.open.length ? h('div', { class: 'mk-scroll' }, h('table', { class: 'mk-table venue-open', 'aria-label': l10n('workbench.ui.open-orders-at-the-venue', 'Open orders at the venue') }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.symbol', 'Symbol'), l10n('workbench.ui.side', 'Side'), l10n('workbench.ui.filled', 'Filled'), l10n('workbench.ui.type', 'Type'), l10n('workbench.ui.state', 'State'), l10n('workbench.ui.order', 'Order'), ''].map((c, i) => h('th', { class: i === 2 ? 'r' : '' }, c)))), h('tbody', {}, shown.open.map(o => h('tr', { 'data-ref': o.ref }, h('td', {}, h('b', {}, o.sym)), h('td', { class: o.side === 'buy' ? 'up' : 'down' }, o.side), h('td', { class: 'r' }, `${quantity(o.filled)}/${quantity(o.qty)}`), h('td', {}, `${o.type}${o.limit != null ? ` ${price(o.limit, 2)}` : ''}${o.tif ? ` · ${o.tif}` : ''}`), h('td', { class: `mk-state ${o.state}`, title: o.status }, o.status), h('td', { class: 'dim', title: o.ref }, o.order ?? l10n('workbench.ui.not-from-this-file', 'Not from this file')), h('td', {}, shown.live && door.path ? button(l10n('workbench.ui.cancel', 'Cancel'), () => void cancelOrder({ door, ...(o.order ? { order: o.order } : { ref: o.ref, sym: o.sym }), venue }, result, onChanged), { class: 'mk-cancel', 'data-cancel-ref': o.ref }) : null)))))) : notice(l10n('workbench.ui.no-open-orders', 'No open orders.'), 'muted'));
    }
    box.append(h('div', { class: 'mk-trow' }, sel, refresh), result, body);
    render();
    return box;
}

/**
 * The order ticket: the declared `placeOrder` (domain/world/market-operations.js) drawn in the page, a person's order
 * through this computer's host under their market grant. The host records it in the file first. A sim order fills
 * there; a venue answers accepted, rejected or unknown, and the view reads it back after. `onPlaced` reads the file
 * again.
 */
/** The values in each file's ticket, and its last answer, kept while the page lives (an order reads the file again, which remounts the view). */
const tickets = new Map();
function ticketEl({ records, sym, symbols, door, onPlaced, pick }) {
    const path = door.path;
    const box = h('div', { class: 'mk-ticket', role: 'group', 'aria-label': l10n('workbench.ui.order-ticket', 'Order ticket') }, h('div', { class: 'mk-sub' }, l10n('workbench.ui.order-ticket', 'Order ticket')));
    if (!door.ready || !path) {
        box.append(notice(l10n('workbench.ui.orders-are-placed-through-this-computer-s', 'Orders are placed through this computer\'s commandagi host, with a file of an open project; this page has neither'), 'muted'));
        return box;
    }
    const kept = tickets.get(path) ?? {};
    const dp = sym ? decimalsOf(records, sym) : 2;
    // A limit order starts at the symbol's last recorded price, in view before it is placed; a kept price of another symbol is dropped.
    const lastQuote = sym ? [...records].reverse().find(r => r.kind === 'quote' && r.sym === sym && r.last !== undefined) : null;
    const last = lastQuote ? lastQuote.last : null;
    const { limit: keptLimit, ...keptValues } = kept.values ?? {};
    const initial = { side: 'buy', qty: '1', type: 'market', venue: 'sim', ...keptValues, ...(kept.sym === sym && keptLimit !== undefined ? { limit: keptLimit } : last !== null ? { limit: last } : {}), ...(sym ? { sym } : {}) };
    let known = [], now = initial;
    const mode = h('div', { class: 'mk-ticket-mode' });
    const result = h('div', { class: 'mk-ticket-result', role: 'status' });
    /** What the order is and where it goes, for the values now: drawn above the button (the form's `aside`). */
    function words() {
        const v = VENUES[now.venue];
        if (!v)
            return void mode.replaceChildren();
        const m = v.mode, k = known.find(x => x.id === now.venue), gw = !!v.gateway, name = v.label;
        const said = m === 'sim' ? l10n('workbench.ui.simulated-here-against-this-file-s-prices', 'Simulated here against this file\'s prices; fills now or expires, never rests')
            : m === 'paper' ? (gw ? l10n('workbench.ui.sent-to-your-paper-account-through-the-ibkr-gateway', 'Sent to your {venue} account through the IBKR gateway on this computer: a real venue, no money moves; accepted is not filled', { venue: name }) : l10n('workbench.ui.sent-to-your-paper-account-through-the-platform', 'Sent to your {venue} account through the platform: a real venue, no money moves; accepted is not filled', { venue: name }))
                : gw ? l10n('workbench.ui.real-money-sent-through-the-ibkr-gateway', 'Real money: sent to your {venue} account through the IBKR gateway on this computer; accepted is not filled', { venue: name }) : l10n('workbench.ui.real-money-sent-to-your-live-account', 'Real money: sent to your {venue} account through the platform; accepted is not filled', { venue: name });
        const tifs = tifsOf(now.venue, now.type), accounts = k?.connections ?? [];
        // i18n-ignore: the order in the record's own words (side, symbol, prices, venue id), as the file will say it
        const exits = now.takeProfit !== undefined || now.stopLoss !== undefined ? ` · take-profit ${now.takeProfit ?? '?'} · stop-loss ${now.stopLoss ?? '?'}` : '';
        const prices = (now.type === 'stop-limit' ? ` @ ${now.limit ?? '?'} stop ${now.stop ?? '?'}` : now.type === 'stop' ? ` stop ${now.stop ?? '?'}` : now.type === 'limit' ? ` @ ${now.limit ?? '?'}` : '') + exits;
        const order = `${now.side ?? ''} ${now.qty ?? 0} ${now.sym ?? ''}${prices} · ${now.venue}`;
        mode.replaceChildren(h('b', { class: `mk-order ${now.side ?? ''}${m === 'live' ? ' live' : ''}` }, order), modeBadge(m), h('span', { class: m === 'live' ? 'mk-live-words' : 'dim' }, said),
            ...(v.symbol ? [h('span', { class: 'dim mk-sym-hint' }, l10n('workbench.ui.symbols-there-look-like', 'Symbols there look like {symbol}', { symbol: v.symbol }))] : []),
            h('span', { class: 'dim mk-tifs', 'data-tifs': tifs.join(' ') }, l10n('workbench.ui.time-in-force-there', 'Time in force there: {list} ({first} when not set)', { list: tifs.join(', '), first: tifs[0] ?? '' })),
            ...(accounts.length > 1 ? [h('span', { class: 'dim mk-accounts' }, l10n('workbench.ui.several-accounts-name-one', 'Accounts there: {list}; name one as venue account', { list: accounts.map(c => c.label).join(', ') }))] : []),
            ...(k && !k.available ? [h('span', { class: 'mk-unavailable' }, k.reason ?? l10n('workbench.ui.not-reachable-now', 'Not reachable now'))] : []));
    }
    const say = (text, level) => { result.replaceChildren(notice(text, level)); tickets.set(path, { ...tickets.get(path), said: { text, level } }); };
    const ctx = {
        /** The host's answer; its refusal thrown (nothing was recorded); `{ unanswered }` when no answer came back. */
        async order(params) {
            result.replaceChildren(notice(l10n('workbench.ui.recording-the-order', 'Recording the order…'), 'muted'));
            await settled();
            let r;
            try {
                r = await door.order(params);
            }
            catch (e) {
                return { unanswered: e.message };
            }
            if (!r.ok) {
                result.replaceChildren(...(r.json.grant ? [grantButton(params.venue, door, result)] : []));
                throw Error(r.json.error ?? String(r.status));
            }
            return r.json;
        },
    };
    void operationForm(placeOrderOperation, ctx, {
        messages: MARKET_MESSAGES, applyLabel: l10n('workbench.ui.place-order', 'Place order'), initial,
        pick: {
            symbol: { options: () => symbols.map(x => ({ value: x, label: x })) },
            // The times in force the chosen venue takes for the chosen order type; left out, the venue's first one.
            tif: { options: values => tifsOf(values.venue, values.type).map(x => ({ value: x, label: x })), none: l10n('workbench.ui.the-venue-s-first', 'The venue\'s first') },
        },
        aside(params) {
            now = params;
            tickets.set(path, { ...tickets.get(path), sym, values: params });
            // Another symbol in the ticket is the view's symbol: the chart, the book and the ticket show one.
            if (params.sym && params.sym !== sym)
                queueMicrotask(() => pick?.(params.sym));
            words();
            return mode;
        },
        onDone(j) {
            // No answer is not a refusal: the order may be in the file, so the ticket does not say it was not placed.
            if (j.unanswered !== undefined)
                return void result.replaceChildren(notice(l10n('workbench.ui.no-answer-from-the-host-message', 'No answer from the host ({message}): the order may or may not have been recorded; read the file before placing it again', { message: j.unanswered }), 'warn'));
            const level = j.state === 'filled' || j.state === 'accepted' ? 'success' : j.state === 'unknown' ? 'warn' : 'error';
            // i18n-ignore: an order id, its recorded state word, a price and the venue's own reference or error
            say(`${j.order}: ${j.state}${j.price !== undefined ? ` @ ${price(j.price, dp)}` : ''}${j.ref ? ` · ${j.ref}` : ''}${j.error ? ` — ${j.error}` : ''}`, level);
            onPlaced?.();
        },
    }).then(form => box.insertBefore(form.element, result));
    if (kept.said)
        result.replaceChildren(notice(kept.said.text, kept.said.level));
    void venuesNow(door).then(v => { known = Array.isArray(v) ? v : []; words(); });
    box.append(result);
    return box;
}

export default {
    id: 'market', name: 'Market view', settings: { app: 'market' }, extensions: [], match: path => isMarketPath(path), defaults: true, capabilities: { edit: false },
    /** The price line of its first symbol, the last print carried forward, as the chart draws it (docs/suggestions.md § previews). */
    preview(file, ctx) {
        const { records } = parseMarket(decode(file.bytes), ctx?.path ?? file.path ?? file.name), sym = symbolsOf(records)[0];
        const points = sym ? series(records, sym).filter(p => p.last !== null).map(p => [p.t, p.last]) : [];
        return points.length > 1 ? drawLines(surface(ctx.width, ctx.height), [{ label: sym, points }], { colors: palette(ctx.theme) })?.canvas ?? null : null;
    },
    mount(container, file, ctx) {
        // Orders, read-backs and cancels are about the folder this file is in (a market grant names it): every request
        // to the host names it.
        const fileAt = ctx.source?.id && (ctx.path ?? file.path) ? address(ctx.source.id, ctx.path ?? file.path) : null;
        // The host names the market file by its address (a path would be read in the header's folder); the platform by
        // its path in the account's home.
        const door = marketDoor(fileAt ?? ctx.path, { hdr: fileAt ? folderHeader(folderOf(fileAt)) : {}, signedIn: () => ctx.services?.signedIn?.() ?? true });
        let view = { ...(ctx.state ?? {}) }, disposed = false;
        // The file as it is read. A writer writes each record before the file's closing and then the closing again, so
        // a read in the middle of a write is a file that stops early (`open`): the view keeps what it read before and
        // waits for the rest, and a record a writer has half written never flashes as a broken one.
        const at0 = ctx.path ?? file.path ?? file.name;
        let bytes = ArrayBuffer.isView(file.bytes) ? new Uint8Array(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength) : new Uint8Array(file.bytes), follow = null;
        let records = [], problems = [], symbols = [], sp = null;
        const parse = () => {
            const p = parseMarket(decode(bytes), at0);
            if (p.open && records.length)
                return false;
            if (!p.records.length && p.problems.length && records.length)
                return false;
            records = p.records;
            problems = p.problems;
            symbols = symbolsOf(records);
            sp = span(records);
            return true;
        };
        parse();
        const body = h('div', { class: 'mk-body' }), notes = h('div', { class: 'ed-notes' });
        const sym = () => symbols.includes(view.symbol) ? view.symbol : symbols[0] ?? null, mode = () => MARKET_VIEWS.includes(view.view) ? view.view : 'terminal';
        const at = () => Number.isFinite(view.at) ? view.at : null;
        const set = patch => { view = { ...view, ...patch }; ctx.onState?.(view); draw(); controls(); };
        const pick = h('select', { 'aria-label': l10n('workbench.ui.symbol', 'Symbol'), onChange: e => set({ symbol: e.target.value }) }, symbols.map(s => h('option', { value: s }, s)));
        const modes = h('select', { 'aria-label': l10n('workbench.keys.view', 'View'), onChange: e => set({ view: e.target.value }) }, MARKET_VIEWS.map(v => h('option', { value: v }, v)));
        const range = sp && sp.end > sp.start ? h('input', { type: 'range', class: 'mk-range', min: sp.start, max: sp.end, step: 1, 'aria-label': l10n('workbench.ui.replay-time', 'Replay time'), onInput: e => set({ at: Number(e.target.value) >= sp.end ? null : Number(e.target.value) }) }) : null;
        const latest = tool('step', l10n('workbench.ui.latest', 'Latest'), () => set({ at: null }), { title: l10n('workbench.ui.the-latest-records', 'The latest records') });
        const reload = ctx.reload ? tool('refresh', l10n('workbench.ui.reload', 'Reload'), () => ctx.reload(), { title: l10n('workbench.ui.read-the-file-again-it-grows', 'Read the file again (it grows while it records)') }) : null;
        const barEl = view.bar === false ? null : fileBar(file, ctx, pick, modes, range, latest, reload);
        container.append(...[barEl, notes, body].filter(Boolean));
        const changed = () => { if (!disposed) ctx.reload?.(); };
        function controls() {
            // A symbol printed for the first time while the file grows gets its row in the picker.
            if ([...pick.options].map(o => o.value).join('\n') !== symbols.join('\n'))
                pick.replaceChildren(...symbols.map(s => h('option', { value: s }, s)));
            pick.value = sym() ?? '';
            modes.value = mode();
            if (range && sp) {
                range.min = sp.start;
                range.max = sp.end;
                range.value = String(at() ?? sp.end);
            }
            latest.disabled = at() === null;
        }
        const charts = [];
        function draw() {
            if (disposed)
                return;
            charts.length = 0;
            const s = sym(), t = at(), m = mode(), layout = view.layout;
            body.dataset.view = m;
            // In the whole terminal, what the file says it is stays in view; in a part, the tape carries a flag.
            notes.hidden = m !== 'terminal';
            const account = () => accountEl({ door, venue: view.venue, onVenue: v => { view = { ...view, venue: v }; ctx.onState?.(view); }, onChanged: changed, records, at: t });
            if (m === 'account')
                return void body.replaceChildren(account());
            if (!records.length)
                return void body.replaceChildren(notice(l10n('workbench.ui.no-market-records', 'No market records.'), 'muted'));
            const mkChart = () => { const c = chartEl(records, s, t); charts.push(c); return c; };
            const ticket = () => ticketEl({ records, sym: s, symbols, door, onPlaced: changed, pick: x => set({ symbol: x }) });
            if (m === 'tape')
                body.replaceChildren(tapeEl(tape(records, t), { layout: layout ?? 'list', onPick: x => set({ symbol: x }), symbol: s, flag: notesOf(records)[0] ?? null }));
            else if (m === 'chart')
                body.replaceChildren(headerEl(records, s, t), mkChart());
            else if (m === 'book')
                body.replaceChildren(bookEl(records, s, t));
            else if (m === 'trades')
                body.replaceChildren(tradesEl(records, view.all ? null : s, t));
            else if (m === 'news')
                body.replaceChildren(newsEl(records, view.all ? null : s, t));
            else if (m === 'positions')
                body.replaceChildren(positionsEl(records, t));
            else if (m === 'fills')
                body.replaceChildren(fillsEl(records, t));
            else if (m === 'orders')
                body.replaceChildren(ordersEl(records, t, { door, onChanged: changed }));
            else if (m === 'ticket')
                body.replaceChildren(ticket());
            else
                // The terminal: at a phone's width it is one column (chart, ticket, book, executions, then the rest).
                // editors.css gives each part its own height; the parts do not share the pane's height.
                body.replaceChildren(tapeEl(tape(records, t), { layout: layout ?? 'strip', onPick: x => set({ symbol: x }), symbol: s, flag: notesOf(records)[0] ?? null }), h('div', { class: 'mk-grid' }, h('div', { class: 'mk-main' }, headerEl(records, s, t), mkChart()), h('div', { class: 'mk-side' }, ticket(), bookEl(records, s, t, { limit: 6 }), h('div', { class: 'mk-sub' }, l10n('workbench.ui.executions', 'Executions')), tradesEl(records, s, t))), h('div', { class: 'mk-lower' }, h('div', {}, h('div', { class: 'mk-sub' }, l10n('workbench.ui.news', 'News')), newsEl(records, s, t)), h('div', {}, h('div', { class: 'mk-sub' }, l10n('workbench.ui.positions', 'Positions')), positionsEl(records, t)), h('div', {}, h('div', { class: 'mk-sub' }, l10n('workbench.ui.orders', 'Orders')), ordersEl(records, t, { door, onChanged: changed })), h('div', {}, h('div', { class: 'mk-sub' }, l10n('workbench.ui.venue-account', 'Venue account')), account())));
            for (const c of charts)
                c.draw?.();
        }
        const sayNotes = () => notes.replaceChildren(...(problems.length ? [notice(l10n('workbench.ui.count-lines-could-not-be-read', '{count, plural, one {# line} other {# lines}} could not be read (left out, nothing repaired): line {line}: {message}', { count: problems.length, line: problems[0].line, message: problems[0].message }), 'warn')] : []), ...notesOf(records).map(n => h('div', { class: 'mk-note', title: n }, n)));
        sayNotes();
        controls();
        draw();
        // When the view opens, it reads back once a venue order that is still pending in the file (the page's person reads
        // their own account). The host appends the outcome, and the view reads the file again when anything changed.
        const pending = ordersOf(records).filter(isPending);
        if (door.ready && door.path && pending.length) {
            const sig = `${ctx.path}|${pending.map(o => `${o.id}:${o.state}:${o.filled ?? ''}`).join(',')}`;
            if (Date.now() - (autoRead.get(sig) ?? 0) > 10000) {
                autoRead.set(sig, Date.now());
                const run = Promise.all([...new Set(pending.map(o => o.venue))].map(v => readBack(door, v)));
                asking = run.then(() => { }, () => { });
                void run.then(rs => { if (rs.some(r => r.ok && r.json.recorded)) changed(); else draw(); });
            }
        }
        // A venue order that rests changes at the venue, not in this file. While this pane shows the latest records, the
        // pending venue orders are read back on a timer, so their state and fills reach the file without the person
        // pressing "read back" (docs/formats.md § orders). Nothing is asked while the page is hidden, while another read
        // is in flight, or with no pending venue order; a person's own order or cancel waits for the read the timer has
        // in flight (asking); a read that fails stops the timer (the person presses "read back" to ask again), and the
        // timer ends with the pane.
        let poll = null;
        const polled = [...new Set(ordersOf(records).filter(isPending).map(o => o.venue))];
        if (door.ready && door.path && polled.length) {
            poll = setInterval(() => {
                if (disposed || at() !== null || reading || document.visibilityState === 'hidden')
                    return;
                const run = Promise.all(polled.map(v => readBack(door, v)));
                asking = run.then(() => { }, () => { });
                void run.then(rs => {
                    if (disposed)
                        return;
                    if (rs.some(r => !r.ok)) {
                        clearInterval(poll);
                        poll = null;
                    }
                    else if (rs.some(r => r.json?.recorded))
                        changed();
                });
            }, POLL_MS);
        }
        // A growing file (the host appends prints, orders and outcomes as they happen): only the bytes written since are
        // read (adapters/files.js followFile), and the view is drawn from what is held — the whole file is not read again.
        // A file at a drive's root, or on a drive with no watcher (a cloud home), is looked at every two seconds instead.
        // Each read starts where the file's closing started (`rewrittenTail`): the writer wrote the new records there and
        // the closing again after them, so the bytes from there replace the ones held.
        follow = ctx.source && (ctx.path ?? file.path) ? followFile(ctx.source, ctx.path ?? file.path, { from: bytes.byteLength, rewind: () => rewrittenTail(at0, bytes), everyMs: () => document.visibilityState === 'visible' ? 2000 : 10000, onBytes: (b, { reset, at }) => {
            const next = new Uint8Array((reset ? 0 : at) + b.byteLength), was = bytes;
            if (!reset)
                next.set(bytes.subarray(0, at), 0);
            next.set(b, reset ? 0 : at);
            bytes = next;
            if (disposed)
                return;
            // What was read does not make a file that reads (read in the middle of a write, or the file was saved whole
            // over the closing): the view keeps what it showed and reads the whole file again.
            if (!parse()) {
                bytes = was;
                follow?.close();
                return void changed();
            }
            sayNotes();
            controls();
            draw();
        } }) : null;
        const resize = new ResizeObserver(() => { clearTimeout(resize.t); resize.t = setTimeout(() => { for (const c of charts)
            c.draw?.(); }, 60); });
        resize.observe(body);
        return () => { disposed = true; if (poll) clearInterval(poll); follow?.close(); resize.disconnect(); clearTimeout(resize.t); };
    }
};

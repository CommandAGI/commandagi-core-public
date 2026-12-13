import { clockOf, secret } from './text.js';
import { IEX_COVERAGE } from '../schemas/market.js';

const FEED = 'iex';
const CHANNELS = ['trades', 'quotes', 'bars'];

/**
 * Alpaca's real-time market data stream, v2 IEX (docs/sources.md § alpaca-stream): trades, quotes and 1-minute bars of
 * the subscribed symbols, pushed over one websocket. A stream adapter does not poll: a host holds the connection open
 * (`mode: stream`, `via: host`, docs/scripts.md § stream mode) and calls these pure parts.
 *
 * The free (Basic) plan allows ONE connection per key and 30 symbols on it, so a host keeps one connection per key
 * (`stream.connection`) for every stream script that uses the key, subscribed to the union of their symbols; a
 * subscription that would pass `maxSymbols` is refused before it is sent. Alpaca answers 405 "symbol limit exceeded"
 * and 406 "connection limit exceeded" itself as well.
 *
 * The protocol (https://docs.alpaca.markets/docs/real-time-stock-pricing-data): every frame is a JSON array of
 * messages. `{T:"success",msg:"connected"}` on open; the client sends `{action:"auth",key,secret}` and gets
 * `{T:"success",msg:"authenticated"}` or `{T:"error",code,msg}`; `{action:"subscribe",trades,quotes,bars}` is answered
 * with `{T:"subscription",…}` listing what is subscribed now. Data: `t` a trade, `q` a quote, `b` a minute bar.
 */
export default {
    id: 'alpaca-stream',
    describe: 'Alpaca real-time market data (v2 IEX websocket): trades, quotes and minute bars of up to 30 symbols; runs on a host',
    classes: ['market.trade', 'market.quote', 'market.bar'],
    terms: 'alpaca',
    needs: ['alpaca.KEY_ID', 'alpaca.SECRET_KEY'],
    optional: [],
    minEvery: '30s',
    params: { symbols: 'string[]', channels: 'string[]?' },
    stream: {
        /** The secret whose holder may have one connection: a host keeps one per value of it. */
        connection: 'alpaca.KEY_ID',
        maxSymbols: 30,
        url: () => `wss://stream.data.alpaca.markets/v2/${FEED}`,
        auth: secrets => ({ action: 'auth', key: secret(secrets, 'alpaca.KEY_ID', 'alpaca-stream'), secret: secret(secrets, 'alpaca.SECRET_KEY', 'alpaca-stream') }),
        /** What `params` asks for: { trades, quotes, bars } (each a list of upper-case symbols). */
        wants({ symbols, channels }) {
            const on = channels ?? CHANNELS;
            for (const c of on) if (!CHANNELS.includes(c)) throw new Error(`alpaca-stream: a channel is ${CHANNELS.join(', ')}, not ${JSON.stringify(c)}`);
            const list = [...new Set(symbols.map(s => s.trim().toUpperCase()))];
            for (const s of list) if (!/^[A-Z][A-Z0-9.]{0,9}$/.test(s)) throw new Error(`alpaca-stream: ${JSON.stringify(s)} is not a symbol`);
            return Object.fromEntries(CHANNELS.map(c => [c, on.includes(c) ? list : []]));
        },
        subscribe: wants => ({ action: 'subscribe', ...wants }),
        unsubscribe: wants => ({ action: 'unsubscribe', ...wants }),
        /** A frame's messages: a JSON array (a lone object is read as one message). */
        messages(text) {
            const v = JSON.parse(text);
            return Array.isArray(v) ? v : [v];
        },
        /** What a control message says: connected, authenticated, subscription, error; null for data. */
        control(m) {
            if (m?.T === 'success') return { kind: m.msg === 'authenticated' ? 'authenticated' : m.msg === 'connected' ? 'connected' : 'success', msg: m.msg };
            if (m?.T === 'error') return { kind: 'error', code: m.code ?? null, msg: String(m.msg ?? 'error') };
            if (m?.T === 'subscription') return { kind: 'subscription', subscribed: { trades: m.trades ?? [], quotes: m.quotes ?? [], bars: m.bars ?? [] } };
            return null;
        },
        /** A data message as a record `{ key, class, at, title, about, data }`, or null for one this adapter does not keep. */
        record(m) {
            if (!m || typeof m.S !== 'string' || typeof m.t !== 'string') return null;
            const symbol = m.S, about = `ticker:${symbol}`, time = m.t.slice(11, 19);
            // The feed's time to the nanosecond; IEX's own prints and book, a share of the consolidated market.
            const clock = clockOf(m.t), coverage = IEX_COVERAGE;
            if (m.T === 't' && typeof m.p === 'number')
                return {
                    key: `${symbol}:${FEED}:t:${m.t}:${m.i}`, class: 'market.trade', at: m.t, about,
                    title: `${symbol} ${m.s} @ ${m.p} ${time} (IEX)`,
                    data: { symbol, price: m.p, size: m.s, currency: 'USD', venue: m.x ?? null, feed: FEED, id: m.i ?? null, conditions: m.c ?? [], tape: m.z ?? null },
                    quality: { coverage, clock },
                };
            if (m.T === 'q' && typeof m.bp === 'number' && typeof m.ap === 'number')
                return {
                    key: `${symbol}:${FEED}:q:${m.t}:${m.bp}:${m.bs}:${m.ap}:${m.as}`, class: 'market.quote', at: m.t, about,
                    title: `${symbol} ${m.bp} × ${m.ap} ${time} (IEX)`,
                    data: { symbol, bid: m.bp, bidSize: m.bs, ask: m.ap, askSize: m.as, currency: 'USD', bidVenue: m.bx ?? null, askVenue: m.ax ?? null, feed: FEED, consolidated: false, conditions: m.c ?? [], tape: m.z ?? null },
                    quality: { coverage, clock, ...(m.bp > 0 && m.ap > 0 && m.bp > m.ap ? { flags: ['crossed'] } : {}) },
                };
            if (m.T === 'b' && typeof m.c === 'number')
                return {
                    key: `${symbol}:${FEED}:b:1m:${m.t}`, class: 'market.bar', at: m.t, about,
                    title: `${symbol} 1m ${time} (IEX): close ${m.c}, volume ${m.v}`,
                    data: { symbol, window: '1m', date: m.t.slice(0, 10), open: m.o, high: m.h, low: m.l, close: m.c, volume: m.v, vwap: m.vw ?? null, trades: m.n ?? null, feed: FEED, adjusted: false },
                    quality: { coverage, clock },
                };
            return null;
        },
    },
};

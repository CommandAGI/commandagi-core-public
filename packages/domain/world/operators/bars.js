/**
 * `bars`: open, high, low, close, volume and VWAP of each window of trades (docs/records.md § 6.1). Exact within the
 * feed: prices and sizes are prints. The coverage is the trades' (IEX bars cover IEX's share).
 */
import { combine } from '../quality.js';
import { output, show } from './common.js';
import { TRADE_PARAMS, tradeStep } from './trade-windows.js';

export default {
    id: 'bars',
    describe: 'Open, high, low, close, volume and VWAP of each window of trades',
    inputs: { trades: 'market.trade' },
    params: TRADE_PARAMS,
    output: ['market.bar'],
    propagation: 'exact',
    lateness: '5s',
    init: () => ({ windows: null }),
    step(state, input, params) {
        return tradeStep(state, input, params, (items, { late, about, start, suffix }) => {
            const prices = items.map(x => x.price);
            const volume = items.reduce((s, x) => s + x.size, 0);
            const vwap = items.reduce((s, x) => s + x.price * x.size, 0) / volume;
            const symbol = items[0].symbol ?? about;
            const feed = items[0].feed ?? 'iex';
            const exactAll = items.every(x => x.sd === 0);
            return output({
                key: `bar:${about}:${start}:${params.window}:${feed}${suffix}`,
                cls: 'market.bar',
                at: start,
                about,
                title: `${symbol} ${params.window} bar ${show(items[0].price)} → ${show(items[items.length - 1].price)} on ${volume}${late ? ' (revised)' : ''}`,
                data: {
                    symbol,
                    window: params.window,
                    date: start.slice(0, 10),
                    open: items[0].price,
                    high: Math.max(...prices),
                    low: Math.min(...prices),
                    close: items[items.length - 1].price,
                    volume,
                    vwap,
                    trades: items.length,
                    feed,
                    adjusted: false,
                },
                u: exactAll ? { vwap: 'exact' } : { vwap: combine(items.map(x => x.size / volume), items.map(x => x.sd)) },
                entries: items.map(x => x.entry),
                ...(late ? { status: 'revised', flags: ['late'] } : {}),
            });
        });
    },
};

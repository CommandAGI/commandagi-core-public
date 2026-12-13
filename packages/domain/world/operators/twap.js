/**
 * `twap`: the time-weighted average price of each window of trades (docs/records.md § 6.1). Each trade's price holds
 * from its time to the next trade (the last to the window's end). First order: ∂twap/∂pᵢ = Δtᵢ / T.
 */
import { combine } from '../quality.js';
import { atMs, output, show } from './common.js';
import { TRADE_PARAMS, tradeStep } from './trade-windows.js';

export default {
    id: 'twap',
    describe: 'The time-weighted average price of each window of trades',
    inputs: { trades: 'market.trade' },
    params: TRADE_PARAMS,
    output: ['market.vwap'],
    propagation: 'first-order',
    lateness: '5s',
    init: () => ({ windows: null }),
    step(state, input, params) {
        return tradeStep(state, input, params, (items, { late, about, start, windowMs, suffix }) => {
            const end = atMs(start) + windowMs;
            const spans = items.map((x, i) => (i + 1 < items.length ? items[i + 1].t : end) - x.t);
            const total = spans.reduce((s, x) => s + x, 0);
            // Every trade at one instant: each holds equally.
            const weights = total > 0 ? spans.map(s => s / total) : items.map(() => 1 / items.length);
            const twap = items.reduce((s, x, i) => s + x.price * weights[i], 0);
            const volume = items.reduce((s, x) => s + x.size, 0);
            return output({
                key: `twap:${about}:${start}:${params.window}${suffix}`,
                cls: 'market.vwap',
                at: start,
                about,
                title: `${items[0].symbol ?? about} TWAP ${params.window} ${show(twap)}${late ? ' (revised)' : ''}`,
                data: { kind: 'twap', window: params.window, vwap: twap, volume, trades: items.length },
                u: { vwap: combine(weights, items.map(x => x.sd)) },
                entries: items.map(x => x.entry),
                ...(late ? { status: 'revised', flags: ['late'] } : {}),
            });
        });
    },
};

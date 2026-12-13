/**
 * `vwap`: the volume-weighted average price of each window of trades (docs/records.md § 6.1). First order:
 * ∂vwap/∂pᵢ = vᵢ / V; sizes are exact counts. The coverage is the trades' (an IEX VWAP covers IEX's share).
 */
import { combine } from '../quality.js';
import { output, show } from './common.js';
import { TRADE_PARAMS, tradeStep } from './trade-windows.js';

export default {
    id: 'vwap',
    describe: 'The volume-weighted average price of each window of trades',
    inputs: { trades: 'market.trade' },
    params: TRADE_PARAMS,
    output: ['market.vwap'],
    propagation: 'first-order',
    lateness: '5s',
    init: () => ({ windows: null }),
    step(state, input, params) {
        return tradeStep(state, input, params, (items, { late, about, start, suffix }) => {
            const volume = items.reduce((s, x) => s + x.size, 0);
            const vwap = items.reduce((s, x) => s + x.price * x.size, 0) / volume;
            return output({
                key: `vwap:${about}:${start}:${params.window}${suffix}`,
                cls: 'market.vwap',
                at: start,
                about,
                title: `${items[0].symbol ?? about} VWAP ${params.window} ${show(vwap)} on ${volume} shares${late ? ' (revised)' : ''}`,
                data: { kind: 'vwap', window: params.window, vwap, volume, trades: items.length },
                u: { vwap: combine(items.map(x => x.size / volume), items.map(x => x.sd)) },
                entries: items.map(x => x.entry),
                ...(late ? { status: 'revised', flags: ['late'] } : {}),
            });
        });
    },
};

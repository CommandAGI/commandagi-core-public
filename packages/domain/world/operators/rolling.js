/**
 * `rolling`: a statistic of the last `n` values of each subject's series (docs/records.md § 6.1): mean, sd, min, max,
 * z-score of the newest value, realized volatility of the log returns (annualized by `periods`). First order, and a
 * small n adds its sampling error: the mean's s/√n, the sd's s/√(2(n−1)), the z-score's √(1/n + z²/(2(n−1))).
 */
import { combine } from '../quality.js';
import { hashKeys, output, show } from './common.js';
import { aboutOf, fieldFor, previousPoint, SERIES_PARAMS } from './series.js';

const STATS = ['mean', 'sd', 'min', 'max', 'z-score', 'realized-vol'];

const meanOf = xs => xs.reduce((s, x) => s + x, 0) / xs.length;
const sdOfSample = xs => {
    const m = meanOf(xs);
    return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};

export default {
    id: 'rolling',
    describe: 'A statistic of the last n values of a series: mean, sd, min, max, z-score, realized volatility',
    inputs: { a: '*' },
    params: { stat: STATS, n: 'integer?', periods: 'number?', ...SERIES_PARAMS },
    output: ['derived.rolling'],
    propagation: 'first-order',
    init: () => ({ histories: [] }),
    step(state, input, params) {
        const n = params.n ?? 20;
        const r = previousPoint(state, input, params, n);
        if (!r.point) return { state, out: [] };
        const pts = r.history;
        // The statistic is of the window that ends at the newest value; a late value older than it changes nothing given.
        if (pts[pts.length - 1] !== r.point || pts.length < 2) return { state, out: [] };
        const xs = pts.map(p => p.value), sds = pts.map(p => p.sd);
        const s = sdOfSample(xs);
        let value, u;
        switch (params.stat) {
            case 'mean': {
                value = meanOf(xs);
                const meas = combine(xs.map(() => 1 / xs.length), sds);
                u = meas === null ? null : Math.sqrt(meas ** 2 + s ** 2 / xs.length);
                break;
            }
            case 'sd':
                value = s;
                u = sds.some(x => x === null) ? null : s / Math.sqrt(2 * (xs.length - 1));
                break;
            case 'min':
            case 'max': {
                const i = xs.indexOf(params.stat === 'min' ? Math.min(...xs) : Math.max(...xs));
                value = xs[i];
                u = sds[i];
                break;
            }
            case 'z-score': {
                if (!(s > 0)) return { state, out: [] };
                const last = pts[pts.length - 1];
                value = (last.value - meanOf(xs)) / s;
                u = last.sd === null ? null : Math.sqrt((last.sd / s) ** 2 + 1 / xs.length + value ** 2 / (2 * (xs.length - 1)));
                break;
            }
            case 'realized-vol': {
                if (xs.some(x => !(x > 0)) || xs.length < 3) return { state, out: [] };
                const rets = xs.slice(1).map((x, i) => Math.log(x / xs[i]));
                value = sdOfSample(rets) * Math.sqrt(params.periods ?? 252);
                u = sds.some(x => x === null) ? null : value / Math.sqrt(2 * (rets.length - 1));
                break;
            }
            default:
                return { state, out: [] };
        }
        const entries = pts.map(p => p.entry);
        return {
            state,
            out: [output({
                key: `rolling:${params.stat}:${r.point.entry.at}:${hashKeys(entries.map(e => e.key))}`,
                cls: 'derived.rolling',
                at: r.point.entry.at,
                about: aboutOf(params, r.point.entry),
                title: `${params.stat} of ${xs.length} ${fieldFor('a', params)}: ${show(value)}`,
                data: { stat: params.stat, window: String(n), value, n: xs.length },
                u: { value: u },
                entries,
                ...(r.replaced ? { status: 'revised' } : {}),
            })],
        };
    },
};

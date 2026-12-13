/** `pct-change`: (a / b − 1) · 100 (docs/records.md § 6.1). First order: ∂/∂a = 100/b, ∂/∂b = −100·a/b². */
import { valueOperator } from './value-op.js';

export default valueOperator({
    id: 'pct-change',
    describe: 'The change in percent from b to a, or from a series\' value before',
    f: (a, b) => (b === 0 ? NaN : (a / b - 1) * 100),
    partials: (a, b) => [100 / b, (-100 * a) / b ** 2],
    symbol: 'vs',
});

/** `log-return`: ln(a / b) (docs/records.md § 6.1). First order: ∂/∂a = 1/a, ∂/∂b = −1/b. Both must be positive. */
import { valueOperator } from './value-op.js';

export default valueOperator({
    id: 'log-return',
    describe: 'ln(a / b): the log return from b to a, or from a series\' value before',
    f: (a, b) => (a > 0 && b > 0 ? Math.log(a / b) : NaN),
    partials: (a, b) => [1 / a, -1 / b],
    symbol: 'vs',
});

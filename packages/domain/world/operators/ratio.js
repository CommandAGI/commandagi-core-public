/** `ratio`: a / b (docs/records.md § 6.1). First order: ∂/∂a = 1/b, ∂/∂b = −a/b². */
import { valueOperator } from './value-op.js';

export default valueOperator({
    id: 'ratio',
    describe: 'a / b of two series at one time, or of a value and the one before it',
    f: (a, b) => (b === 0 ? NaN : a / b),
    partials: (a, b) => [1 / b, -a / b ** 2],
    symbol: '/',
});

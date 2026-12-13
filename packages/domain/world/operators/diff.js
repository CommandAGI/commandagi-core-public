/** `diff`: a − b, or the change of a series from its value before (docs/records.md § 6.1). First order. */
import { valueOperator } from './value-op.js';

export default valueOperator({
    id: 'diff',
    describe: 'a − b of two series at one time, or the change of a series from the value before it',
    f: (a, b) => a - b,
    partials: () => [1, -1],
    symbol: '−',
});

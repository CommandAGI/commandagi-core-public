/** Types for streamview.js (a stream's records as the viewers read them): the part a caller outside the shell reads. */
import type { StreamRecord } from './streams.js';
/** Numeric series from state records' values: { key: [[ms, v], …] }. */
export declare function series(records: StreamRecord[], keys?: string[] | null): Record<string, Array<[number, number]>>;

export interface SequenceResult<R> { ok: boolean; attempted: number; remaining: number; stoppedAt?: number; results: R[] }
export function executeSequence<S, R>(steps: S[], execute: (step: S, index: number) => Promise<R>, options?: { limit?: number; failed?: (result: R) => boolean }): Promise<SequenceResult<R>>;

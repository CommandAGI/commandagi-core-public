/** Cleanup failure is fatal to an optimization; it must never become an ordinary bad candidate. */
export class NativeCleanupError extends AggregateError {}

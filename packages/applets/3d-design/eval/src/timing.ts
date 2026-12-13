/**
 * A User Timing measure that is safe at every place the kernel runs. workerd (the cloud place) has
 * `performance.now()` but no `performance.measure`; calling it threw "performance.measure is not a function" and
 * failed the kernel check on 2026-11-08. The browser keeps the measure the journeys read; elsewhere it is a no-op.
 */
export function measureSince(name: string, start: number): void {
  const p = typeof performance === "undefined" ? undefined : (performance as Partial<Performance>);
  if (typeof p?.measure !== "function") return;
  try {
    p.measure(name, { start, end: performance.now() });
  } catch {
    // A measure is a trace; a runtime that refuses the options form loses the trace, not the build.
  }
}

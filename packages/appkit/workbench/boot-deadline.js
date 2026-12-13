/** How long the boot waits for one of its own requests. A door that never answers must end the wait with an error the boot
 *  shows ("workspace could not open"), not leave the page at "opening workspace…" for good. */
export const BOOT_REQUEST_MS = 15000;

/** `fetch` that gives up after `ms` (the abort covers the body too), with the signal of a caller kept. */
export function fetchWithin(url, init = {}, ms = BOOT_REQUEST_MS) {
    const deadline = AbortSignal.timeout(ms);
    return fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
}

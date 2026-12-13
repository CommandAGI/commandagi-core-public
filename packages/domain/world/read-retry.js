/**
 * A read that a dropped request does not end: the page's file reads (runtime/adapters/files.js) and the code
 * sandbox's own assets (document/code/warm.ts) use it.
 */
/** The waits before a read whose request got no answer is asked again (as `import-retry.js` asks a failed import). */
export const READ_RETRY_DELAYS = [400, 1600];
/**
 * `fetchImpl` for reads that a dropped request does not end (pure: the fetch is the caller's). A GET or HEAD that got no answer at all (`fetch` rejects
 * with a TypeError: the browser's `net::ERR_NETWORK_CHANGED` when the machine's network links change, a reset
 * connection) is asked again after each of `delays`. An answer of any status is the answer, an abort is the caller's,
 * and a request that changes something (POST, PUT, DELETE) is sent once. Why: on 2026-11-24 Chrome failed every request
 * in flight on a network change, two opens in three of a design read its placed room as absent, and the 3D app said
 * "Could not read linked model" for a file that was there.
 */
export function readRetrying(fetchImpl, { delays = READ_RETRY_DELAYS, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    return async (url, init = {}) => {
        const method = String(init?.method ?? 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD')
            return fetchImpl(url, init);
        for (let n = 0;; n++) {
            try {
                return await fetchImpl(url, init);
            }
            catch (e) {
                if (n >= delays.length || e?.name !== 'TypeError' || init?.signal?.aborted)
                    throw e;
            }
            await wait(delays[n]);
        }
    };
}
/**
 * `read()` asked again after each of `delays` when it fails with no answer (a TypeError: the request, or its body, was
 * dropped): a read whose body is large is in flight long enough for a change of network to cut it, which `readRetrying`
 * (the request alone) does not cover. The code sandbox's QuickJS (about 1 MB) is read so: on 2026-11-24 one cut read of
 * it failed every definition, world and dashboard the page ran then ("Failed to fetch"; "does not read here").
 */
export async function againOnDrop(read, { delays = READ_RETRY_DELAYS, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    for (let n = 0;; n++) {
        try {
            return await read();
        }
        catch (e) {
            if (n >= delays.length || e?.name !== 'TypeError')
                throw e;
        }
        await wait(delays[n]);
    }
}

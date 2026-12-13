/**
 * A lazy import that a failed fetch does not end (docs/regions.md § a part that did not load). A browser keeps a
 * module's failed fetch in its module map for the page's life, so `import()` of the same URL fails again at once: on
 * 2026-11-23, over 5 Mbit/s, the agent bar's chunk (`chunks/agent-dock-….js`) failed once, every editor that wears the
 * bar threw while it rendered, and the 3D editor's pane stayed black for 600 s. A failed import is asked again at most
 * twice, after 0.4 and 1.6 s, under the same URL with a query (`?retry=…`), which the module map does not hold.
 *
 * `load` is the import as written (`() => import('./agent-dock.jsx')`): the bundler names its chunk. The URL comes back
 * in the browser's error ("Failed to fetch dynamically imported module: <url>", "error loading dynamically imported
 * module: <url>"); an error that names none (a module that ran and threw) is not a fetch's, and is thrown as it is.
 */
export const IMPORT_RETRY_DELAYS = [400, 1600];

/** The module URL a failed dynamic import names, or null. */
export function failedModuleUrl(error) {
    const m = /dynamically imported module:?\s+(\S+)/i.exec(String(error?.message ?? error ?? ''));
    return m ? m[1] : null;
}

/**
 * What "Try again" does after `error`: `reload` (the document again) when a part of the page did not load, since the
 * page asks for that same URL again and the module map answers with the failure it kept; else `rerun` (the page again).
 */
export const retryAfter = (error, { rerun, reload }) => failedModuleUrl(error) ? reload : rerun;

/** `url` with a query a module map has not seen. */
export const freshUrl = (url, n) => `${url}${url.includes('?') ? '&' : '?'}retry=${n}-${Date.now().toString(36)}`;

export async function importWithRetry(load, { delays = IMPORT_RETRY_DELAYS, importUrl = url => import(/* @vite-ignore */ url), wait = ms => new Promise(r => setTimeout(r, ms)), onRetry = () => { } } = {}) {
    try {
        return await load();
    }
    catch (first) {
        const url = failedModuleUrl(first);
        if (!url)
            throw first;
        let last = first;
        for (let n = 1; n <= delays.length; n++) {
            await wait(delays[n - 1]);
            onRetry(url, n);
            try {
                return await importUrl(freshUrl(url, n));
            }
            catch (e) {
                last = e;
            }
        }
        throw last;
    }
}

/**
 * A page's long-lived streams to its host, held only while the page is shown. A browser holds six HTTP/1.1 connections
 * to one host for ALL its tabs together. Each workbench page keeps streams open (the agent's window events, the watch
 * of its drives), so three or four pages of one host in one browser took all six, and every other request of every
 * page waited for ever: files stayed "loading", pictures kept their glyphs, a new page did not load (measured
 * 2026-10-28: with six pages open, `fetch` in a page got no answer in 10 s while curl answered in 4 ms). A hidden page
 * lets its streams go after `HIDDEN_RELEASE_MS` and opens them again when it is shown.
 */
export const HIDDEN_RELEASE_MS = 10_000;

const doc = () => globalThis.document ?? null;

/** Aborts `ctl` when the page closes: a stream never retries for a page that is gone. A page kept to come back stays. */
export function closesWithPage(ctl) {
    const page = globalThis.window;
    const closed = e => { if (!e.persisted)
        ctl.abort(); };
    page?.addEventListener?.('pagehide', closed);
    ctl.signal.addEventListener('abort', () => page?.removeEventListener?.('pagehide', closed), { once: true });
}

/** Resolves when the page is shown (at once where there is no document), or when `signal` aborts. */
export function shown(signal) {
    const d = doc();
    if (!d || !d.hidden || signal?.aborted)
        return Promise.resolve();
    return new Promise(resolve => {
        const done = () => { d.removeEventListener('visibilitychange', check); signal?.removeEventListener('abort', done); resolve(); };
        const check = () => { if (!d.hidden)
            done(); };
        d.addEventListener('visibilitychange', check);
        signal?.addEventListener('abort', done, { once: true });
    });
}

/**
 * A signal that aborts once the page has stayed hidden for `ms`: the stream it is given to lets its connection go.
 * `end()` stops listening (the stream ended for another reason).
 */
export function releasedWhenHidden(ms = HIDDEN_RELEASE_MS) {
    const ctl = new AbortController(), d = doc();
    if (!d)
        return { signal: ctl.signal, end: () => { } };
    let timer = 0;
    const check = () => { clearTimeout(timer); if (d.hidden)
        timer = setTimeout(() => { end(); ctl.abort(); }, ms); };
    const end = () => { clearTimeout(timer); d.removeEventListener('visibilitychange', check); };
    d.addEventListener('visibilitychange', check);
    check();
    return { signal: ctl.signal, end };
}

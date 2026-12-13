/**
 * Workbench URL hash synchronization.
 *
 * Keeps `location.hash` in sync with the active workbench state without ever mutating
 * `location.pathname`, without ever wiping `history.state`, and without adding history
 * entries during in-place updates (always uses `history.replaceState`).
 *
 * Also:
 * - Shortens canonical file/folder addresses (`local://…`, `cloud://…`, `browser://…`, …)
 *   to deterministic 8-char `#f/<id>` / `#d/<id>` refs via `url-refs.js` (while continuing to
 *   decode full `#file?path=…` links).
 * - Strips stale `?sel=` written by the File Browser once the active view leaves `/app/files`
 *   while preserving all other query parameters (`?open=`, `?tab=`, `?share=`, `?present=`, etc.).
 * - Leaves device pairing handoff hashes (`#h=…&k=…`) untouched.
 */
import { decodeUrlState, encodeUrlState, isPairingHash } from '../../domain/world/url-state.js';
import { createUrlRefs } from './url-refs.js';

const normalizeHash = h => (!h || h === '#' ? '' : h);

function safeStorage(win) {
    try {
        return win?.localStorage ?? null;
    }
    catch {
        return null;
    }
}

/** True when `state` is showing the File Browser (`/app/files` or a folder view), where `?sel=` belongs. */
export function isFilesBrowserState(state) {
    const v = state?.view;
    if (!v || typeof v !== 'object')
        return false;
    if (v.kind === 'folder')
        return true;
    if (v.kind === 'page' && typeof v.route === 'string') {
        const pathname = v.route.split(/[?#]/)[0];
        return pathname === '/app/files' || pathname.startsWith('/app/files/');
    }
    return false;
}

/**
 * Remove stale `?sel=` from `search` whenever the workbench is not showing the File Browser.
 * Leaves every other query parameter (`open`, `tab`, `share`, `present`, …) completely intact.
 */
export function cleanSearchForState(search, state) {
    const cur = typeof search === 'string' ? search : '';
    if (!cur || isFilesBrowserState(state))
        return cur;
    const raw = cur.startsWith('?') ? cur.slice(1) : cur;
    if (!raw)
        return '';
    const params = new URLSearchParams(raw);
    if (!params.has('sel'))
        return cur;
    params.delete('sel');
    const next = params.toString();
    return next ? `?${next}` : '';
}

/**
 * Create a URL sync controller bound to `win`.
 *   readState()                → current workbench UrlState
 *   applyState(state, meta)    → apply a decoded UrlState (`meta.source`: 'boot' | 'hashchange' | 'popstate')
 *   enabled()                  → whether sync is active (default true)
 *   debounceMs                 → delay for non-immediate writes (default 180 ms)
 *   includeBg                  → embed background view in `&bg=…` when an overlay is open (default false)
 *   refs                       → optional `url-refs` registry (defaults to `createUrlRefs({ storage: win.localStorage })`; pass `false` to disable short IDs)
 */
export function createUrlSync({ win = globalThis.window, readState, applyState, enabled = () => true, debounceMs = 180, includeBg = false, refs } = {}) {
    let disposed = false;
    let applying = 0;
    let timer = null;
    let pendingState = undefined;
    let hasPendingState = false;
    let lastWrittenHash = null;

    const activeRefs = refs === false
        ? null
        : (refs && typeof refs === 'object' ? refs : createUrlRefs({ storage: safeStorage(win) }));
    const shortenFn = activeRefs
        ? (typeof activeRefs.shortenAddress === 'function'
            ? target => activeRefs.shortenAddress(target)
            : typeof activeRefs.shorten === 'function'
                ? target => activeRefs.shorten(target)
                : undefined)
        : undefined;
    const resolveFn = activeRefs && typeof activeRefs.resolve === 'function'
        ? id => activeRefs.resolve(id)
        : undefined;
    const encodeOpts = shortenFn ? { includeBg, shorten: shortenFn } : { includeBg };
    const decodeOpts = resolveFn ? { resolve: resolveFn } : {};

    const clearTimer = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        pendingState = undefined;
        hasPendingState = false;
    };

    function runApplying(fn) {
        applying += 1;
        try {
            const res = fn();
            if (res && typeof res.then === 'function') {
                res.finally(() => { applying = Math.max(0, applying - 1); });
                return res;
            }
            applying = Math.max(0, applying - 1);
            return res;
        }
        catch (err) {
            applying = Math.max(0, applying - 1);
            throw err;
        }
    }

    function writeNow(stateOverride, useOverride = false) {
        if (disposed || applying > 0 || !enabled())
            return false;
        const curHash = normalizeHash(win.location.hash);
        if (!useOverride && isPairingHash(curHash))
            return false;
        const state = useOverride ? stateOverride : readState?.();
        const nextHash = encodeUrlState(state, encodeOpts);
        const curSearch = win.location.search || '';
        const nextSearch = cleanSearchForState(curSearch, state);
        if (nextHash === curHash && nextSearch === curSearch) {
            lastWrittenHash = nextHash;
            return false;
        }
        lastWrittenHash = nextHash;
        win.history.replaceState(win.history.state, '', `${win.location.pathname}${nextSearch}${nextHash}`);
        return true;
    }

    /**
     * Build the full URL (preserving `pathname` and non-stale `search`) for `stateOverride` (or `readState()`),
     * suitable for passing to existing `history.pushState` / `replaceState` calls.
     */
    function currentUrl(stateOverride) {
        const useOverride = arguments.length > 0 && stateOverride !== undefined;
        const curHash = normalizeHash(win.location.hash);
        if (!enabled() || (!useOverride && isPairingHash(curHash)))
            return `${win.location.pathname}${win.location.search}${curHash}`;
        const state = useOverride ? stateOverride : readState?.();
        const nextHash = encodeUrlState(state, encodeOpts);
        const nextSearch = cleanSearchForState(win.location.search, state);
        lastWrittenHash = nextHash;
        return `${win.location.pathname}${nextSearch}${nextHash}`;
    }

    /** Schedule (or immediately write) the current hash via `history.replaceState`. */
    function sync({ immediate = false, state } = {}) {
        if (disposed || applying > 0 || !enabled())
            return false;
        const useOverride = state !== undefined;
        if (!useOverride && isPairingHash(win.location.hash))
            return false;
        clearTimer();
        if (immediate || debounceMs <= 0)
            return writeNow(state, useOverride);
        pendingState = state;
        hasPendingState = useOverride;
        timer = setTimeout(() => {
            const s = pendingState;
            const use = hasPendingState;
            timer = null;
            pendingState = undefined;
            hasPendingState = false;
            writeNow(s, use);
        }, debounceMs);
        return true;
    }

    /**
     * Read `win.location.hash` on boot and apply it via `applyState(parsed, { source: 'boot' })`.
     * Returns `true` if a valid workbench state was decoded and applied, `false` otherwise
     * (including pairing hashes, which are never modified).
     */
    function restoreFromLocation() {
        if (disposed || !enabled())
            return false;
        const rawHash = normalizeHash(win.location.hash);
        if (!rawHash || isPairingHash(rawHash))
            return false;
        const parsed = decodeUrlState(rawHash, decodeOpts);
        if (!parsed)
            return false;
        clearTimer();
        lastWrittenHash = rawHash;
        runApplying(() => applyState?.(parsed, { source: 'boot' }));
        return true;
    }

    function applyIncomingHash(source) {
        if (disposed || applying > 0 || !enabled())
            return false;
        const rawHash = normalizeHash(win.location.hash);
        if (isPairingHash(rawHash))
            return false;
        if (rawHash === lastWrittenHash)
            return false;
        clearTimer();
        if (!rawHash) {
            lastWrittenHash = '';
            runApplying(() => applyState?.(null, { source }));
            return true;
        }
        const parsed = decodeUrlState(rawHash, decodeOpts);
        if (!parsed)
            return false;
        lastWrittenHash = rawHash;
        runApplying(() => applyState?.(parsed, { source }));
        return true;
    }

    const onHashChange = () => {
        applyIncomingHash('hashchange');
    };

    /**
     * Reconcile the URL on `popstate` without fighting `connectStack()`.
     * Stack entries (`{ tab }` / `{ overlay }`) sync the hash from `readState()`;
     * non-stack hash entries decode and apply the target hash.
     */
    function onPopState(event) {
        if (disposed || applying > 0 || !enabled())
            return false;
        const curHash = normalizeHash(win.location.hash);
        if (isPairingHash(curHash))
            return false;
        clearTimer();
        const st = event?.state;
        const isStackEntry = Boolean(st && typeof st === 'object' && ('tab' in st || 'overlay' in st));
        if (isStackEntry) {
            return writeNow(undefined, false);
        }
        return applyIncomingHash('popstate');
    }

    win.addEventListener('hashchange', onHashChange);

    function dispose() {
        if (disposed)
            return;
        disposed = true;
        clearTimer();
        win.removeEventListener('hashchange', onHashChange);
    }

    return { sync, currentUrl, restoreFromLocation, onPopState, dispose, refs: activeRefs };
}

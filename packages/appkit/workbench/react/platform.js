/**
 * The platform account a bundled app acts as, and where its API calls go. Bundled only (react/host.jsx imports it).
 *
 * In the Next site the server reached the api worker for the pages; here the local host does that with its own account
 * credential (packages/runtime/local-host/account.mjs, the host's one door). `/platform.json` says whether the host is
 * linked and as whom (PUT signs in with an account key, DELETE signs out); `/platform/v1/*` forwards
 * to the api worker; `/platform/v1/rt/*` sockets dial upstream with the credential. The credential never reaches the
 * page: the old API client (web-app-worker `lib/api/_client.ts`) runs in desktop mode with a placeholder bearer that
 * the host replaces. A page with no commandagi host (the static site) has no platform link and says so.
 */
import { l10n } from '../i18n.js';
export const pageToken = () => (typeof document !== 'undefined' ? document.querySelector('meta[name="commandagi-window"]')?.content : null) ?? '';
let current = null, loading = null;
const listeners = new Set();
/** The last known platform state ({ state: 'linked' | 'off' | 'unreachable' | 'absent', account?, reason? }), or null. */
export const platformNow = () => current;
/** Called with the new state whenever it is (re)read. */
export function onPlatform(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** Reads /platform.json once (again with `fresh`). Never rejects: an absent host is a state. */
export function loadPlatform({ fresh = false } = {}) {
    if (loading && !fresh)
        return loading;
    loading = (async () => {
        let value;
        // The shell read the door at boot (app.js realizeAccount): reuse that answer, do not ask again.
        const shell = globalThis.__COMMANDAGI_DOOR, booted = !fresh && shell && Date.now() - shell.at < 15_000 ? shell.door : null;
        delete globalThis.__COMMANDAGI_DOOR;
        try {
            if (booted)
                value = booted;
            else {
                const r = await fetch(`/platform.json${fresh ? '?fresh=1' : ''}`, { cache: 'no-store' });
                value = r.ok ? await r.json() : { state: 'absent', reason: l10n('workbench.ui.this-page-is-not-served-by', 'This page is not served by a commandagi host, so it has no platform account') };
            }
        }
        catch (e) {
            value = { state: 'absent', reason: l10n('workbench.ui.no-commandagi-host-answered-message', 'No commandagi host answered ({message})', { message: e.message }) };
        }
        current = value;
        for (const fn of listeners)
            fn(value);
        return value;
    })();
    return loading;
}
/**
 * An explicit account action: the host starts a browser sign-in and the person finishes it on the platform's own
 * page. `opened` is a window opened in the click, so the browser lets it through. `provider` (an OAuth provider the
 * door offers) starts that provider at once. Resolves when the host is linked.
 */
export async function signIn({ provider = null } = {}) {
    const opened = window.open('', '_blank');
    try {
        const r = await fetch(`/platform.json${provider ? `?provider=${encodeURIComponent(provider)}` : ''}`, { method: 'POST', headers: { 'x-commandagi-window': pageToken() } });
        if (!r.ok)
            throw Error(await r.text() || l10n('workbench.ui.sign-in-failed-status', 'Sign-in failed ({status})', { status: r.status }));
        const { authorizeUrl } = await r.json();
        if (opened)
            opened.location = authorizeUrl;
        else
            location.assign(authorizeUrl);
    }
    catch (e) {
        opened?.close();
        throw e;
    }
    for (let i = 0; i < 150; i++) {
        await new Promise(ok => setTimeout(ok, 2000));
        if ((await loadPlatform({ fresh: true }))?.state === 'linked') {
            dispatchEvent(new CustomEvent('commandagi:account'));
            return current;
        }
    }
    throw Error(l10n('workbench.ui.sign-in-timed-out', 'Sign-in timed out'));
}
/**
 * An explicit account action: the host trades the account's email and password for its key at the platform, in place
 * (the page sends them once, to its own host, and keeps neither). Resolves to the linked state; throws the host's reason.
 */
export async function signInWithPassword({ email, password }) {
    const r = await fetch('/platform.json', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': pageToken() }, body: JSON.stringify({ email, password }) });
    if (!r.ok)
        throw Object.assign(Error(await r.text() || l10n('workbench.ui.sign-in-failed-status', 'Sign-in failed ({status})', { status: r.status })), { status: r.status });
    return loadPlatform({ fresh: true });
}
/** Forget the account key this host keeps. */
export async function signOut() {
    const r = await fetch('/platform.json', { method: 'DELETE', headers: { 'x-commandagi-window': pageToken() } });
    if (!r.ok)
        throw Error(await r.text() || l10n('workbench.ui.sign-out-failed-status', 'Sign-out failed ({status})', { status: r.status }));
    await loadPlatform({ fresh: true });
    dispatchEvent(new CustomEvent('commandagi:account'));
}

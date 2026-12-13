/**
 * The page's one answer to "is there a newer commandagi?", after jterm (src/lib/updates.ts). Checks run 20 s after
 * start, every 6 h, and on focus after an hour away. The badge (settings.js updateButton) and Settings → Updates read
 * this one state. An update depends on where commandagi runs:
 *
 *   hosted    this page's modules carry a stamp (build.js); /version.json is what the site serves now → reload
 *   checkout  npm run dev from git: the local host's /version.json is what runs; /cloud/version.json is the deployed
 *             site's → "git pull and restart" (no git is ever run for you)
 *   local     a local host that is not a checkout → install the new version
 *   desktop   Electron: main process (deployments/clients/electron-desktop-app/src/workbench/updates.mjs) over window.commandagi.updates → download on click,
 *             restart on click; or a download link where the copy cannot replace itself
 *
 * Nothing installs, reloads or restarts without a click. A failed check shows and waits for the next one.
 */
import STAMP from './build.js';
import { UPDATE_SCHEDULE, dueOnFocus, offersUpdate, updateOffer, validateVersionInfo } from '../../domain/world/version.js';
import { choose, dirtyDrafts } from './editors/save.js';
import { l10n } from './i18n.js';
const listeners = new Set();
let state = { host: null, current: null, channel: null, commit: null, built: null, notes: null, install: null, reason: null, checking: false, lastCheck: null, lastAttempt: NaN, latest: null, available: null, downloading: null, downloaded: false, error: null };
let started = null;
const desktop = () => globalThis.window?.commandagi?.updates ?? null;
function set(patch) { state = { ...state, ...patch }; for (const fn of listeners)
    try {
        fn(state);
    }
    catch (e) {
        console.error(e);
    } return state; }
export const updateState = () => state;
/** fn(state) on every change; returns unsubscribe. */
export function onUpdates(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/**
 * The Settings → updates status line for a state (pure). A copy that never checks (`install: none`, a desktop dev run
 * an update cannot replace) says so; it does not promise a first check that never comes.
 */
export function updateStatus(s) {
    if (s.checking)
        return l10n('workbench.ui.checking', 'Checking…');
    if (s.error)
        return l10n('workbench.ui.last-check-failed-error', 'Last check failed: {error}', { error: s.error });
    if (s.available)
        return l10n('workbench.ui.version-is-available', '{version} is available', { version: s.available.version });
    if (s.lastCheck)
        return l10n('workbench.ui.no-newer-version-found', 'No newer version found');
    if (s.install === 'none')
        return l10n('workbench.ui.this-copy-never-checks-see-this', 'This copy never checks (see "this copy")');
    return l10n('workbench.ui.not-checked-yet-first-check-20', 'Not checked yet (first check 20 s after start, then every 6 h)');
}
/** What the update button should say now (core/version.js updateOffer), or null. */
export const currentOffer = () => state.host ? updateOffer(state.host, state) : null;
/** Desktop state from the main process, kept next to the page's own state. */
const fromDesktop = s => s ? set({ host: 'desktop', current: s.current, channel: s.channel, install: s.install, reason: s.reason, checking: s.checking, lastCheck: s.lastCheck, available: s.available, latest: s.available, downloading: s.downloading, downloaded: s.downloaded, error: s.error }) : state;
async function json(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok)
    throw Error(`${url}: ${r.status} ${(await r.text()).slice(0, 120)}`); return validateVersionInfo(await r.json()); }
/** Learn what runs here and start the schedule. Idempotent. */
export function startUpdates() {
    return started ??= (async () => {
        try {
            if (desktop()) {
                desktop().onState(fromDesktop);
                fromDesktop(await desktop().state());
            }
            else if (STAMP)
                set({ host: 'hosted', ...pick(STAMP) });
            else {
                const running = await fetch('/version.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
                if (running)
                    set({ host: running.source === 'checkout' ? 'checkout' : 'local', ...pick(validateVersionInfo(running)) });
                else
                    set({ host: 'hosted', error: l10n('workbench.ui.this-build-has-no-version-stamp', 'This build has no version stamp') });
            }
        }
        catch (e) {
            set({ error: e.message });
        }
        setTimeout(checkNow, UPDATE_SCHEDULE.firstMs);
        setInterval(checkNow, UPDATE_SCHEDULE.everyMs);
        const onFocus = () => { if (document.visibilityState !== 'hidden' && dueOnFocus(state.lastAttempt, Date.now()))
            void checkNow(); };
        addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onFocus);
    })();
}
const pick = v => ({ current: v.version, channel: v.channel, commit: v.commit, built: v.built, notes: v.notes });
/** Check once now (Check now, or the schedule). Returns the state. */
export async function checkNow() {
    if (!state.host || state.checking)
        return state;
    set({ lastAttempt: Date.now() });
    if (state.host === 'desktop')
        return fromDesktop(await desktop().check().catch(e => ({ ...state, error: e.message })));
    set({ checking: true, error: null });
    try {
        const latest = await json(state.host === 'hosted' ? '/version.json' : '/cloud/version.json');
        return set({ checking: false, lastCheck: Date.now(), latest, available: state.current && offersUpdate(state.current, latest.version) ? latest : null });
    }
    catch (e) {
        return set({ checking: false, lastCheck: Date.now(), error: e.message });
    }
}
/** Unsaved work a reload would lose: modified open editors and kept sessions with edits. */
export function unsavedWork() {
    const open = document.querySelectorAll('.detail-row .cagi-dirty').length;
    return Math.max(open, dirtyDrafts());
}
/**
 * The button's click. Returns 'instructions' when the answer is words (checkout/local; Settings → Updates shows them).
 * Every path is a person's explicit click; reload and restart ask first when work would be lost.
 */
export async function applyUpdate() {
    const offer = currentOffer();
    if (!offer)
        return null;
    if (offer.action === 'reload') {
        const n = unsavedWork();
        if (n) {
            const go = await choose({ title: l10n('workbench.ui.update-to-version', 'Update to {version}', { version: state.available.version }), message: [l10n('workbench.ui.editors-have-unsaved-edits-reload', '{count, plural, one {# editor has} other {# editors have}} unsaved edits that reloading would lose.', { count: n }), l10n('workbench.ui.save-them-first-or-reload-anyway', 'Save them first, or reload anyway. World drafts are kept in this browser either way.')], choices: [{ label: l10n('workbench.ui.reload-anyway', 'Reload anyway'), value: true, tone: 'danger' }] });
            if (!go)
                return null;
        }
        location.reload();
        return 'reload';
    }
    if (offer.action === 'download')
        return fromDesktop(await desktop().download()), 'download';
    if (offer.action === 'get')
        return await desktop().openDownload(), 'get';
    if (offer.action === 'restart') {
        const n = unsavedWork();
        const go = await choose({ title: l10n('workbench.ui.restart-to-update', 'Restart to update'), message: [l10n('workbench.ui.commandagi-closes-installs-value-and-opens', 'CommandAGI closes, installs {value} and opens again.', { value: state.available?.version ?? 'the update' }), n ? l10n('workbench.ui.editors-have-unsaved-edits-lost', '{count, plural, one {# editor has} other {# editors have}} unsaved edits that would be lost.', { count: n }) : l10n('workbench.ui.nothing-unsaved-is-open', 'Nothing unsaved is open.')], choices: [{ label: l10n('workbench.ui.restart-now', 'Restart now'), value: true, tone: n ? 'danger' : 'primary' }] });
        if (go)
            await desktop().install();
        return go ? 'restart' : null;
    }
    return 'instructions';
}

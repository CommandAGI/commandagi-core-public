/**
 * Desktop updates (main process). The renderer asks through the scoped `updates:*` IPC (src/main.ts, src/preload.ts); this
 * module holds the one state and does only what a click asked for: check, download, restart to install, or open a
 * download page. Nothing installs or restarts on its own.
 *
 * Feed: electron-builder's generic provider at the R2 bucket root — `<channel>-linux.yml`, `<channel>.yml` (Windows),
 * `<channel>-mac.yml` — whose files point at `v<version>/<artifact>` (see scripts/workbench/publish-update.mjs).
 * Which copies can replace themselves: an AppImage and an NSIS install (electron-updater). A .deb, an unzipped
 * Windows folder and the unsigned macOS build cannot, so they are offered a download of the new version instead.
 * Electron-free: every Electron and electron-updater object is passed in, so node tests drive it with fakes.
 */
import path from 'node:path';
import { PRODUCTION_WORKBENCH_URL } from '../../../../../packages/domain/world/settings.js';
import { channelOf, offersUpdate, updateInfoFile, downloadsFile, parseVersion } from '../../../../../packages/domain/world/version.js';
/** The feed and its files: the bucket `commandagi-downloads`, served by the API worker (`/downloads/*`) because a
 *  differential update asks for several byte ranges in one request and R2's own r2.dev address answers that with 400. */
export const UPDATE_BASE = 'https://api.commandagi.com/downloads/';
export const SITE = `${PRODUCTION_WORKBENCH_URL}/`;
/** How this copy was installed decides whether it can update itself. */
export function installKind({ packaged, platform, env = {}, execPath = '', exists = () => false, packageType = null, signed = false }) {
    if (!packaged)
        return { install: 'none', reason: 'a development run (pnpm workbench:desktop) has nothing an update could replace: git pull and restart' };
    if (platform === 'linux') {
        if (env.APPIMAGE)
            return { install: 'auto', reason: null };
        if (packageType)
            return { install: 'manual', reason: `installed from a .${packageType} package: download the new package and install it` };
        return { install: 'manual', reason: 'run from an unpacked folder: download the new version' };
    }
    if (platform === 'win32')
        return exists(path.join(path.dirname(execPath), 'Uninstall CommandAGI.exe')) ? { install: 'auto', reason: null } : { install: 'manual', reason: 'an unzipped copy cannot replace itself: download the new version' };
    if (platform === 'darwin')
        return signed ? { install: 'auto', reason: null } : { install: 'manual', reason: 'unsigned macOS builds cannot replace themselves: download the new version' };
    return { install: 'manual', reason: null };
}
/**
 * Whether the running macOS app carries a Developer ID signature (only such a copy can replace itself: Squirrel.Mac
 * refuses an update to an unsigned or ad-hoc app). `output` is what `codesign -dv --verbose=4 <CommandAGI.app>` printed
 * (it prints to stderr); anything else, including no output, is not signed.
 */
export function macSigned(output) {
    const t = String(output ?? '');
    return /^Authority=Developer ID Application:/m.test(t) && !/^Signature=adhoc/m.test(t);
}
/** Top-level `key: value` lines of an electron-builder update-info file (all this needs; not a YAML parser). */
export function parseUpdateInfo(text) {
    const out = {};
    for (const line of String(text).split(/\r?\n/)) {
        const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
        if (m && m[2] !== '')
            out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
    if (!parseVersion(out.version ?? ''))
        throw Error('update info has no valid version');
    return out;
}
const notesText = n => Array.isArray(n) ? n.map(x => x?.note ?? '').filter(Boolean).join('\n\n') : typeof n === 'string' ? n.replace(/<[^>]+>/g, '').trim() : null;
/** os/arch and the kinds of file (best first) a manual update should offer, matching downloads.json entries. */
export function manualTarget(platform, arch, packageType) {
    if (platform === 'win32')
        return { os: 'windows', arch, kinds: ['exe', 'zip'] };
    if (platform === 'darwin')
        return { os: 'macos', arch, kinds: ['dmg', 'zip'] };
    return { os: platform, arch, kinds: packageType ? [packageType] : ['AppImage'] };
}
/**
 * The feed this copy was built for: the `url` of the generic provider in its resources/app-update.yml, which
 * electron-builder writes from electron-builder.yml's `publish` (the bucket) — or from `-c.publish.url=…` for a
 * verification build against a local feed, which publishes nothing. Anything else (no file, another provider, a
 * non-http(s) URL) is the bucket.
 */
export function feedBase(appUpdateYml) {
    const text = String(appUpdateYml ?? '');
    if (!/^provider:\s*generic\s*$/m.test(text))
        return UPDATE_BASE;
    const url = /^url:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(text)?.[1];
    if (!url || !/^https?:\/\/[^/]/.test(url))
        return UPDATE_BASE;
    return url.replace(/\/?$/, '/');
}
/**
 * current: app version · kind: installKind() · autoUpdater: electron-updater's (null when install is not 'auto')
 * fetchText(url) → text · emit(state) to the window · openExternal(url) · base: the feed (feedBase(), default the bucket)
 */
export function createUpdates({ current, kind, platform, arch, packageType = null, autoUpdater = null, fetchText, emit = () => { }, openExternal = () => { }, now = () => Date.now(), base = UPDATE_BASE }) {
    const channel = channelOf(current);
    let state = { host: 'desktop', current, channel, install: kind.install, reason: kind.reason, checking: false, lastCheck: null, available: null, downloading: null, downloaded: false, error: null };
    const set = patch => { state = { ...state, ...patch }; emit(state); return state; };
    if (autoUpdater) {
        autoUpdater.autoDownload = false;
        autoUpdater.autoInstallOnAppQuit = false;
        autoUpdater.setFeedURL({ provider: 'generic', url: base, channel });
        autoUpdater.channel = channel;
        // Setting a channel turns downgrades on in electron-updater; an update is only ever newer (offersUpdate).
        autoUpdater.allowDowngrade = false;
        autoUpdater.on('download-progress', p => set({ downloading: { percent: p.percent ?? 0, transferred: p.transferred ?? 0, total: p.total ?? 0 } }));
        autoUpdater.on('update-downloaded', () => set({ downloading: null, downloaded: true }));
        autoUpdater.on('error', e => set({ downloading: null, checking: false, error: String(e?.message ?? e).split('\n')[0] }));
    }
    const offered = info => info && offersUpdate(current, info.version) ? { version: info.version, notes: notesText(info.releaseNotes), date: info.releaseDate ?? null, url: info.url ?? null } : null;
    async function manualInfo() {
        const info = parseUpdateInfo(await fetchText(base + updateInfoFile(channel, platform, arch)));
        // downloads.json (downloads-<channel>.json off the stable channel; published beside the feed) names the exact file for this kind of install.
        const want = manualTarget(platform, arch, packageType);
        const list = await fetchText(base + downloadsFile(channel)).then(JSON.parse).catch(() => null);
        const mine = list?.version === info.version ? (list.files ?? []).filter(f => f.os === want.os && f.arch === want.arch) : [];
        const file = want.kinds.map(k => mine.find(f => f.kind === k)).find(Boolean);
        return { ...info, url: file?.url?.startsWith(base) ? file.url : SITE };
    }
    return {
        state: () => state,
        async check() {
            if (state.install === 'none' || state.checking || state.downloading)
                return state;
            set({ checking: true, error: null });
            try {
                const info = state.install === 'auto' ? (await autoUpdater.checkForUpdates())?.updateInfo : await manualInfo();
                return set({ checking: false, lastCheck: now(), available: state.downloaded ? state.available : offered(info) });
            }
            catch (e) {
                return set({ checking: false, lastCheck: now(), error: String(e?.message ?? e).split('\n')[0] });
            }
        },
        /** Explicit click only: fetch the offered version (AppImage/NSIS). Progress arrives as state. */
        async download() {
            if (state.install !== 'auto' || !state.available || state.downloading || state.downloaded)
                return state;
            set({ downloading: { percent: 0, transferred: 0, total: 0 }, error: null });
            autoUpdater.downloadUpdate().catch(e => set({ downloading: null, error: String(e?.message ?? e).split('\n')[0] }));
            return state;
        },
        /** Explicit click only, after a finished download: quit, install, start again. */
        install() {
            if (!state.downloaded)
                throw Error('no downloaded update to install');
            autoUpdater.quitAndInstall(false, true);
            return state;
        },
        /** A copy that cannot replace itself: open the new version's download in the system browser. */
        openDownload() {
            if (state.install !== 'manual' || !state.available)
                throw Error('no download to open');
            const url = state.available.url ?? SITE;
            if (!url.startsWith(base) && url !== SITE)
                throw Error('refusing to open an unexpected download URL');
            openExternal(url);
            return state;
        }
    };
}

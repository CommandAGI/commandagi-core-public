/**
 * Versions and update decisions, shared by the client (hosted, local host) and the desktop main process.
 * Pure: no DOM, network or Electron. The app's version lives in packages/appkit/workbench/package.json; a build adds its commit and time.
 *
 *   channel: a stable version is on `latest`; a prerelease is on its first prerelease identifier
 *   (0.3.0-beta.2 → `beta`). That is electron-updater's convention, so the same name picks `<channel>-linux.yml`.
 */
const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
/** '1.2.3-beta.1+sha' → { major, minor, patch, pre: ['beta', 1], build } ; anything else → null. */
export function parseVersion(text) {
    const m = typeof text === 'string' ? SEMVER.exec(text.trim()) : null;
    if (!m)
        return null;
    const pre = m[4] ? m[4].split('.').map(x => /^\d+$/.test(x) ? Number(x) : x) : [];
    if (pre.some(x => typeof x === 'number' && !Number.isSafeInteger(x)))
        return null;
    return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre, build: m[5] ?? null };
}
const must = v => { const p = typeof v === 'string' ? parseVersion(v) : v; if (!p)
    throw Error(`not a version: ${JSON.stringify(v)}`); return p; };
/** Semver precedence (build metadata ignored): -1, 0 or 1. Throws on something that is not a version. */
export function compareVersions(a, b) {
    const x = must(a), y = must(b);
    for (const k of ['major', 'minor', 'patch'])
        if (x[k] !== y[k])
            return x[k] < y[k] ? -1 : 1;
    // A release outranks any of its prereleases.
    if (!x.pre.length || !y.pre.length)
        return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
    for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
        const p = x.pre[i], q = y.pre[i];
        if (p === undefined || q === undefined)
            return p === undefined ? -1 : 1;
        if (p === q)
            continue;
        if (typeof p !== typeof q)
            return typeof p === 'number' ? -1 : 1;
        return p < q ? -1 : 1;
    }
    return 0;
}
/** True only when both are versions and `candidate` is strictly newer. Garbage from a server is never "newer". */
export function isNewer(candidate, current) {
    return !!parseVersion(candidate) && !!parseVersion(current) && compareVersions(candidate, current) > 0;
}
/** 'latest' for a release, else the first prerelease identifier ('beta', 'alpha', …). */
export function channelOf(version) {
    const p = must(version);
    return p.pre.length ? String(p.pre[0]).toLowerCase() : 'latest';
}
/** Channel names are file-name parts (`<channel>-linux.yml`), so they use only a small safe alphabet. */
export function parseChannel(text) {
    const c = String(text ?? '').trim().toLowerCase();
    return /^[a-z][a-z0-9-]{0,31}$/.test(c) ? c : null;
}
/**
 * Whether an update on `offered` should be shown to someone running `current`: a newer version on the same channel,
 * or a newer stable release for someone on a prerelease channel (they are never moved onto a less stable channel).
 */
export function offersUpdate(current, offered) {
    if (!isNewer(offered, current))
        return false;
    const from = channelOf(current), to = channelOf(offered);
    return to === from || to === 'latest';
}
/** electron-builder's update-info file for a channel and platform (arch only matters for arm64 Linux). */
export function updateInfoFile(channel, platform, arch = 'x64') {
    const c = parseChannel(channel);
    if (!c)
        throw Error(`bad channel ${channel}`);
    if (platform === 'win32' || platform === 'windows')
        return `${c}.yml`;
    if (platform === 'darwin' || platform === 'mac')
        return `${c}-mac.yml`;
    if (platform === 'linux')
        return arch === 'arm64' ? `${c}-linux-arm64.yml` : `${c}-linux.yml`;
    throw Error(`unknown platform ${platform}`);
}
/**
 * The manual-install manifest a release publishes at the feed root: `downloads.json` for the stable channel, so a
 * prerelease never replaces what a stable copy is offered, and `downloads-<channel>.json` for any other channel.
 */
export function downloadsFile(channel) {
    const c = parseChannel(channel);
    if (!c)
        throw Error(`bad channel ${channel}`);
    return c === 'latest' ? 'downloads.json' : `downloads-${c}.json`;
}
/**
 * A /version.json body: { version, channel, commit, built, notes? }. Throws unless the version parses. Normalizes the
 * rest (an unknown commit/built stays null; nothing invents it).
 */
export function validateVersionInfo(x) {
    if (!x || typeof x !== 'object')
        throw Error('version info must be an object');
    const version = String(x.version ?? '');
    if (!parseVersion(version))
        throw Error(`version info: bad version ${JSON.stringify(x.version)}`);
    const channel = x.channel === undefined ? channelOf(version) : parseChannel(x.channel);
    if (!channel)
        throw Error(`version info: bad channel ${JSON.stringify(x.channel)}`);
    const text = (v, max) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
    return { version, channel, commit: text(x.commit, 64), built: text(x.built, 40), notes: text(x.notes, 4000) };
}
/** jterm's schedule: first check shortly after start (so it does not compete with opening), then every six hours. */
export const UPDATE_SCHEDULE = Object.freeze({ firstMs: 20_000, everyMs: 6 * 60 * 60 * 1000, idleMs: 60 * 60 * 1000 });
/** On focus/visibility: check again only when the last check (or its attempt) is older than `idleMs`. */
export function dueOnFocus(lastAttempt, now, schedule = UPDATE_SCHEDULE) {
    return !Number.isFinite(lastAttempt) || now - lastAttempt >= schedule.idleMs;
}
/**
 * What the one update button says, given the host and what is known. Pure so every platform's wording is tested.
 * host: 'hosted' | 'checkout' | 'local' | 'desktop'. desktop.install: 'auto' (AppImage, NSIS) | 'manual' (deb, zip, mac)
 * state: { current, available: {version}|null, downloading: {percent}|null, downloaded: bool }
 * → null (nothing to offer) or { action, label, title }
 *   actions: reload (hosted) · instructions (local checkout: git pull and restart) · download (desktop, fetch it) ·
 *            progress (downloading; not a control) · restart (desktop, downloaded) · get (desktop manual install)
 */
export function updateOffer(host, state) {
    const v = state?.available?.version;
    if (host === 'desktop' && state?.downloaded)
        return { action: 'restart', label: 'restart to update', title: `commandagi ${v ?? ''} is downloaded; restart to start using it` };
    if (host === 'desktop' && state?.downloading)
        return { action: 'progress', label: `updating… ${Math.round(state.downloading.percent ?? 0)}%`, title: `downloading commandagi ${v ?? ''}` };
    if (!v || !state?.current || !offersUpdate(state.current, v))
        return null;
    if (host === 'hosted')
        return { action: 'reload', label: `update to ${v}`, title: `commandagi ${v} is live; reload to use it` };
    if (host === 'checkout')
        return { action: 'instructions', label: `update to ${v}`, title: `commandagi ${v} is available — git pull and restart` };
    if (host === 'desktop')
        return state.install === 'auto' ? { action: 'download', label: `update to ${v}`, title: `download commandagi ${v}; you choose when to restart` } : { action: 'get', label: `download ${v}`, title: `this copy cannot replace itself; download commandagi ${v} and install it` };
    return { action: 'instructions', label: `update to ${v}`, title: `commandagi ${v} is available` };
}

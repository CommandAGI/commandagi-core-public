/**
 * Every settings level's settings.json (core/settings.js, docs/addresses.md § settings), merged broad → specific:
 *
 *   global              cloud://home/user-commandagi/global/settings.json (what ships)                         read-only
 *   cloud/<owners…>     the accounts that own yours, root first: their .commandagi/settings.json   read-only here
 *   cloud/<account>     your account (signed in): its .commandagi/settings.json on the platform
 *   user                this computer's ~/.commandagi/settings.json, or this browser's .commandagi/ (signed out on
 *                       the hosted site; signed in there, the account's level is the person's own)
 *   folder:<address>    every .commandagi/settings.json from the focused pane's drive root down to its folder, the
 *                       nearest winning — they change as focus moves (setFolderSettings)
 *
 * localStorage mirrors the raw files so the theme applies before first paint; a loaded file replaces its mirror.
 * A write rewrites one level's file, naming the version it read (files.js). If the file changed elsewhere, the host
 * refuses; we read it again, apply only our one setting on top, and write once more. A second refusal is reported,
 * not retried. The other change is never overwritten. A level's writes are queued, so the last change a person makes
 * is the one its file holds even when two are in flight.
 */
import { mergeSettings, parseJsonc, settingsWithValue, SETTINGS } from '../../domain/world/settings.js';
import { settingsOrder as orderOf, folderOfRealization } from '../../domain/world/scopes.js';
import { versionOf, changedElsewhere } from '../../runtime/adapters/files.js';
import { saveAccountSettings, settingsVersion } from './cloud-levels.js';
import { l10n } from './i18n.js';
const MIRROR = 'commandagi-settings-layers';
const FILE = '.commandagi/settings.json';
/** Per level: sinks[r](object, expect) → { version }; readers[r]() → { text, version } | null; versions[r]: the version
 *  read or written. order: the levels now ({ accounts, user, folders }, scopes.js settingsOrder). */
let order = { accounts: null, user: true, folders: [] }, layers = {}, sinks = {}, readers = {}, versions = {}, where = {}, merged = null;
const listeners = new Set();
function readMirror() { try {
    const m = JSON.parse(localStorage.getItem(MIRROR) || '{}');
    return m && typeof m === 'object' && m.order && typeof m.order === 'object' ? m : { order, layers: {} };
}
catch {
    return { order, layers: {} };
} }
/** The levels settings merge in now, broad → specific. */
export const settingsOrder = () => { try {
    return orderOf(order);
}
catch {
    return ['global', 'user'];
} };
function remerge() {
    const allowed = settingsOrder();
    merged = mergeSettings(Object.fromEntries(Object.entries(layers).filter(([r]) => allowed.includes(r))), order);
    try {
        localStorage.setItem(MIRROR, JSON.stringify({ order: { ...order, folders: [] }, layers: Object.fromEntries(Object.entries(layers).filter(([r]) => !folderOfRealization(r))) }));
    }
    catch { }
    for (const fn of listeners)
        fn();
}
{ const m = readMirror(); order = { accounts: Array.isArray(m.order.accounts) && m.order.accounts.length ? m.order.accounts : null, user: m.order.user !== false, folders: [] }; layers = m.layers ?? {}; }
try {
    remerge();
}
catch {
    layers = {};
    order = { accounts: null, user: true, folders: [] };
    remerge();
}
/** Optionally for a file extension. */
export const setting = (key, opts) => merged.get(key, opts);
/** Where the effective value comes from: a realization id, or 'default'. */
export const settingOrigin = (key, opts) => merged.origin(key, opts);
/** Realizations overridden by a more specific one for this key, most specific first. */
export const settingShadowed = (key, opts) => merged.shadowed(key, opts);
/** Values or files that were skipped: [{ realization, key, message }]. */
export const settingProblems = () => merged.problems;
/** Realizations the page can write, broad → specific. */
export const writableLevels = () => settingsOrder().filter(r => sinks[r]);
/** Default level for personal settings: `user`, or the account's when it is the person's own (hosted, signed in). */
export const personalLevel = () => order.user ? 'user' : order.accounts ? `cloud/${order.accounts.at(-1)}` : 'user';
/** The level a person's own choice is written to (a guide seen, the speed review's rate): personalLevel, else the most specific writable one. */
export const ownSettingsLevel = () => { const mine = personalLevel(), all = writableLevels(); return all.includes(mine) || !all.length ? mine : all.at(-1); };
/** A human path for a level's file, for the settings page. */
export const settingsFileOf = r => where[r] ?? null;
/** The raw object in one level's file. */
export const settingsLayer = r => layers[r] ?? {};
/** Per-extension values of a per-extension setting as they resolve now: { '.md': 'text', ... }. */
export function extensionSettings(key) {
    const exts = new Set(Object.values(layers).flatMap(f => Object.entries(f ?? {}).filter(([k, v]) => /^\[\..+\]$/.test(k) && v && typeof v === 'object' && key in v).map(([k]) => k.slice(1, -1))));
    return Object.fromEntries([...exts].map(ext => [ext, merged.get(key, { ext })]).filter(([, v]) => v !== null));
}
export function onSettings(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/**
 * One level's file is written by one write at a time. Two changes in quick succession (`/` twice, then a click on the
 * angle it lands on) are two requests to one host, and a host may finish the first after the second: the older whole
 * file then overwrites the newer one and the person's last choice is lost, with no error to show for it.
 */
const writing = new Map();
/**
 * value null removes the setting. Applies at once; resolves when the file is written — after this level's earlier
 * writes. Without a writable file for the level, the change lives only in this browser's mirror.
 */
export async function updateSetting(realization, key, value, { ext } = {}) {
    if (!SETTINGS[key])
        throw Error(l10n('workbench.ui.unknown-setting-key', 'Unknown setting {key}', { key }));
    const next = settingsWithValue(layers[realization] ?? {}, key, value, { ext });
    layers = { ...layers, [realization]: next };
    remerge();
    const sink = sinks[realization];
    if (!sink)
        return;
    const write = async () => {
        // The file's snapshot is taken when it is written, so a change learned while this one waited (an outside edit,
        // a merge after a refusal) is kept; this change's own key and value are applied over it.
        const snapshot = settingsWithValue(layers[realization] ?? {}, key, value, { ext });
        try {
            versions[realization] = (await sink(snapshot, versions[realization] ?? null))?.version ?? null;
        }
        catch (e) {
            if (!changedElsewhere(e) || !readers[realization])
                throw e;
            // Changed elsewhere: apply only this change on top of the current file.
            const fresh = await readers[realization]();
            let base;
            try {
                base = fresh ? parseJsonc(fresh.text) : {};
            }
            catch (err) {
                throw Error(l10n('workbench.ui.value-changed-elsewhere-and-no-longer', '{value} changed elsewhere and no longer parses ({message}); {key} was not written', { value: settingsFileOf(realization) ?? realization, message: err.message, key }));
            }
            const merged2 = settingsWithValue(base, key, value, { ext });
            layers = { ...layers, [realization]: merged2 };
            remerge();
            versions[realization] = (await sink(merged2, fresh?.version ?? null))?.version ?? null;
        }
    };
    // A refused write must not stop the ones after it: the level's chain carries the outcome, not the failure.
    const queued = (writing.get(realization) ?? Promise.resolve()).then(write, write);
    const chain = queued.catch(() => {});
    writing.set(realization, chain);
    chain.then(() => { if (writing.get(realization) === chain) writing.delete(realization); });
    return queued;
}
const text = obj => new TextEncoder().encode(JSON.stringify(obj, null, 2) + '\n');
/** A file of a source with its version; null when there is none. */
async function readSourceFile(source, path) { try {
    if (source.exists && !(await source.exists(path)))
        return null;
    const f = await source.read(path);
    return { text: new TextDecoder().decode(f.bytes), version: f.version ?? await versionOf(f.bytes) };
}
catch {
    return null;
} }
/**
 * The folder levels: `folders` [{ address, source }] from the focused pane's drive root down to its folder, each a
 * source rooted at that folder (its .commandagi/settings.json is read when there is one; a level a folder can write
 * goes there, naming the version read). Read together; the levels change at once when they are all read.
 */
let folderSeq = 0;
export async function setFolderSettings(folders = []) {
    const seq = ++folderSeq, read = await Promise.all(folders.map(async f => ({ ...f, file: await readSourceFile(f.source, FILE) })));
    if (seq !== folderSeq)
        return;
    const next = Object.fromEntries(Object.entries(layers).filter(([r]) => !folderOfRealization(r)));
    for (const r of Object.keys(sinks).concat(Object.keys(readers), Object.keys(versions), Object.keys(where)))
        if (folderOfRealization(r)) {
            delete sinks[r];
            delete readers[r];
            delete versions[r];
            delete where[r];
        }
    const problems = [];
    for (const f of read) {
        const r = `folder:${f.address}`;
        readers[r] = () => readSourceFile(f.source, FILE);
        versions[r] = f.file?.version ?? null;
        where[r] = f.label ? `${f.label}/${FILE}` : `${f.address}/${FILE}`;
        if (f.file?.text)
            try {
                next[r] = parseJsonc(f.file.text);
            }
            catch (e) {
                problems.push({ realization: r, key: 'settings.json', message: e.message });
            }
        if (f.source.write)
            sinks[r] = (obj, expect) => f.source.write(FILE, text(obj), { expect });
    }
    order = { ...order, folders: read.map(f => f.address) };
    layers = next;
    remerge();
    merged.problems.push(...problems);
}
/**
 * At boot and when the account changes: `global` (a source of the folder global/ of cloud://home/user-commandagi), `user` (the user level's folder as a
 * source: ~/.commandagi through the host, or this browser's .commandagi/), and `cloud`, the signed-in account's levels
 * (cloud-levels.js loadCloudLevels) or a promise of them, so other levels load meanwhile. `hosted`: on the hosted site,
 * signed in, the account's own level is the person's (no separate `user` level). An unreadable level is absent; a file
 * that does not parse is reported (settingProblems) and never rewritten. The folder levels are kept.
 */
export async function loadSettings({ global = null, user = null, userWhere = null, cloud = null, hosted = false, token = '' } = {}) {
    const fresh = Object.fromEntries(Object.entries(layers).filter(([r]) => folderOfRealization(r))), bad = [];
    const take = (r, raw) => { if (raw === null || raw === undefined)
        return; try {
        fresh[r] = parseJsonc(raw);
    }
    catch (e) {
        bad.push({ realization: r, key: 'settings.json', message: e.message });
    } };
    const level = async (r, read) => { readers[r] = read; const f = await read().catch(() => null); versions[r] = f?.version ?? null; take(r, f?.text ?? null); };
    for (const store of [sinks, readers, versions, where])
        for (const r of Object.keys(store))
            if (!folderOfRealization(r))
                delete store[r];
    // Levels independent of the account load in parallel with it.
    const own = Promise.all([
        global ? level('global', () => readSourceFile(global, 'settings.json')) : null,
        user ? level('user', () => readSourceFile(user, 'settings.json')) : null
    ]);
    own.catch(() => { });
    where.global = 'cloud://home/user-commandagi/global/settings.json';
    cloud = await cloud;
    const accounts = cloud?.signedIn && cloud.accounts?.length ? cloud.accounts : null;
    // The account's chain from the platform. Writes go to PUT /v1/accounts/<account>/settings (schema-checked), to the
    // organisation's when the person works in one (cloud-levels.js workingAccount). Owner levels are read-only here.
    for (const lvl of accounts ? cloud.levels : []) {
        const mine = lvl.account === accounts.at(-1);
        where[lvl.realization] = l10n('workbench.ui.name-settings-json-on-the-platform', '{name}: settings.json on the platform{value}', { name: lvl.name, value: mine ? '' : l10n('workbench.ui.an-account-that-owns-this-one', ' (an account that owns this one)') });
        take(lvl.realization, lvl.settings);
        if (mine) {
            // If-Match the version read; on conflict, the change is reapplied through readers as at every level.
            versions[lvl.realization] = await settingsVersion(lvl.settings);
            readers[lvl.realization] = () => readSourceFile(lvl.source, FILE);
            sinks[lvl.realization] = (obj, expect) => saveAccountSettings(obj, { expect, account: lvl.account, token });
        }
    }
    await own;
    const personal = !(hosted && accounts);
    if (user && personal) {
        where.user = userWhere ?? `${user.name}/settings.json`;
        if (user.write)
            sinks.user = (obj, expect) => user.write('settings.json', text(obj), { expect });
    }
    else if (user && accounts) {
        // Signing in on the hosted site replaces this browser's level with the account's. An account with no
        // settings.json yet takes the browser's signed-out settings once; the browser keeps its copy for sign-out.
        const mineRealization = `cloud/${accounts.at(-1)}`, kept = fresh.user ?? null;
        delete fresh.user;
        delete readers.user;
        delete versions.user;
        if (!fresh[mineRealization] && kept && Object.keys(kept).length)
            try {
                await sinks[mineRealization]?.(kept, null);
                fresh[mineRealization] = kept;
            }
            catch (e) {
                bad.push({ realization: mineRealization, key: 'settings.json', message: l10n('workbench.ui.this-browser-s-settings-were-not', 'This browser\'s settings were not moved into your account: {message}', { message: e.message }) });
            }
    }
    order = { accounts, user: personal, folders: order.folders };
    // Mirror-only settings move into the first personal level that becomes writable.
    const mine = personalLevel(), pending = layers[mine];
    layers = fresh;
    if (!fresh[mine] && pending && Object.keys(pending).length && sinks[mine]) {
        layers[mine] = pending;
        // Only into a level with no file: a file that appeared meanwhile is kept (the write is refused).
        versions[mine] = await sinks[mine](pending, versions[mine] ?? null).then(r => r?.version ?? null, () => versions[mine] ?? null);
    }
    remerge();
    merged.problems.push(...bad);
}

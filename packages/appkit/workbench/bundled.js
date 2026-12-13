/**
 * Old commandagi's bundled React editors and apps, registered into the workbench (apps.js has the index, react/host.jsx
 * the React side). An editor becomes an editor-registry entry for the extensions it opens (its own formats by default;
 * imports and views under "open with"). An app becomes an app-registry entry. Both mount through the same vanilla
 * context, built here from what the pane gives (editors/registry.js ctx). Files are the project's plain files, read
 * and written through its source; nothing reaches a cloud drive.
 */
import { h, download } from './dom.js';
import { importApp, importPreview, loadAppIndex, loadNodeKinds, editorFields, openingOf, routeOf, resolveRelative, settingsFromJson } from './apps.js';
import { setting, updateSetting, onSettings, personalLevel, writableLevels, settingsLayer, extensionSettings } from './prefs.js';
import { writeInPlace } from './editors/save.js';
import { walk, walkEntries, changedElsewhere, ShareSource } from '../../runtime/adapters/files.js';
import { createBackendClient, byLink } from './backend.js';
import { staleOwnedFiles, assetsDirOf } from './owned.js';
import { moveToTrash, trashable } from './trash.js';
import { CIRCUIT_FILE, renameCircuit } from './editors/circuit-files.js';
import { l10n } from './i18n.js';
import { freeName, isAddress, address, refFrom } from '../../domain/world/addresses.js';
import { peerSelections } from '../../domain/world/multiplayer.js';

let backendClient = null;
/** The page's backend client (local-host/backend.mjs), one per page. */
const backend = () => backendClient ??= createBackendClient();

/** How an editor's link to a page (a thread, an agent) opens: through the shell's page navigation (app.js navigatePage). */
let routeNavigator = null, routeAnswers = null;
/** `answers(href)`: whether an app shows that page (apps.json `pages`). If so, the app wins over a file-path reading of it. */
export function setPageNavigator(fn, answers = null) { routeNavigator = fn; routeAnswers = answers; }
const dirOf = path => (path ?? '').split('/').slice(0, -1).join('/');
const join = (dir, name) => dir ? `${dir}/${name}` : name;

/**
 * The file kind of a name (old editors call it `fileType`): old commandagi's taxonomy (@commandagi/node-kinds)
 * when it was bundled (the shell's "open with" uses the same classifier), else the bundled editors' `opens`.
 */
export function kindResolver(index, nodeKinds = null) {
    return name => { if (nodeKinds)
        try {
            return nodeKinds.resolveNodeKind({ name: String(name ?? '').split('/').pop() }).id;
        }
        catch { /* fall back to what the editors open */ }
    for (const a of index.apps) {
        const o = openingOf(a, name);
        if (o)
            return o.kind;
    } return 'other'; };
}

/** A watch of the drive and a watch of this page's other editors, as one (bundled.js mountEditorApp `watch`). */
const watchWithPage = (drive, page) => (onChange, paths) => { const offs = [drive(onChange, paths), page(onChange, paths)]; return () => { for (const off of offs)
    off?.(); }; };
/**
 * This page's own writes of a file, told to every other editor of this page that watches it (a code pane beside the
 * document it declares). The drive's watch leaves out what this page wrote (files.js `followed`): the editor that wrote
 * shows it already, but another pane of the same file does not, and must read it again.
 */
const pageWrites = new Set();
const tellWritten = (source, path, by) => { for (const hear of [...pageWrites])
    try {
        hear(source?.id, path, by);
    }
    catch { /* a listener's own failure is not the writer's */ } };
const toBuffer = b => b instanceof ArrayBuffer ? b : ArrayBuffer.isView(b) ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : new TextEncoder().encode(String(b ?? '')).buffer;
/**
 * Files a document names by a path relative to its own folder (a circuit's schematic and board name each other):
 * read(rel) → bytes | null, and write(rel, bytes) when the source is writable. A write names the version this document
 * read (or null: it read none, so the file must not exist), and asks if the file changed elsewhere since (editors/save.js;
 * it offers no copy, because the pair names each other by path). `pathOf()` is the opened file's current path (a first
 * save moves an untitled one). Pure apart from the source it closes over.
 *
 * `own` is the pane's record of the document itself ({ path, version }: editors/registry.js ctx). The document has
 * that one version record whichever door wrote it last (the pane's save, or this one). So an editor that writes its
 * own file here after the pane's first save, or after a rename, names the right version and reads nothing again.
 */
export function siblingAccess(source, pathOf, { writeFile = writeInPlace, own = null, elsewhere = null, wrote = null } = {}) {
    const others = new Map(); // path → { version, bytes } read or written there: a later save merges from the bytes (save.js)
    const isOwn = target => !!own && own.path === target;
    const readAt = {
        get: target => isOwn(target) ? own.version : others.get(target)?.version,
        base: target => isOwn(target) ? own.base ?? null : others.get(target)?.bytes ?? null,
        set: (target, version, bytes = null) => {
            if (!isOwn(target))
                others.set(target, { version, bytes });
            else if (typeof own.resumeAt === 'function')
                own.resumeAt(version, bytes);
            else
                own.version = version;
        },
    };
    const at = rel => { try {
        return resolveRelative(pathOf(), rel);
    }
    catch {
        return null;
    } };
    return {
        async read(rel) {
            // A ref may be an address (a part from a library folder on another drive): read where it is, never written.
            if (isAddress(rel))
                return elsewhere ? await elsewhere(rel).catch(() => null) : null;
            const target = at(rel);
            if (target === null)
                return null;
            try {
                // A sibling is optional (a footprint index, a partner file not made yet): where the source can say a file
                // is absent from a listing, it is not read into a 404.
                if (typeof source.exists === 'function' && !(await source.exists(target).catch(() => true)))
                    return null;
                const file = await source.read(target);
                let bytes = file.bytes;
                // Streamed media (>32 MiB audio or >64 MiB video) come back from source.read() as a 0-byte handle
                // with `size` and `href`; fetch the real bytes via ranged chunks so editors (e.g. VSE) get audio/video.
                if (bytes && bytes.byteLength === 0 && file.size > 0 && file.size <= 256 * 1024 * 1024 && typeof source.readBytes === 'function') {
                    const out = new Uint8Array(file.size);
                    const CHUNK = 32 * 1024 * 1024;
                    for (let off = 0; off < file.size; off += CHUNK) {
                        const part = await source.readBytes(target, { from: off, to: Math.min(file.size, off + CHUNK) });
                        out.set(part, off);
                    }
                    bytes = out.buffer;
                }
                readAt.set(target, file.version ?? null, bytes);
                return bytes;
            }
            catch {
                return null;
            }
        },
        write: typeof source?.write === 'function' ? async (rel, data) => {
            const target = resolveRelative(pathOf(), rel), bytes = toBuffer(data);
            const r = await writeFile({ source, path: target, name: target.split('/').pop(), bytes, version: readAt.get(target) ?? null, base: readAt.base(target) });
            readAt.set(target, r.version, r.bytes ?? bytes);
            wrote?.(target);
        } : undefined,
        // Grow a file in place by bytes at its end (a recording: docs/sync.md § rule 2). `expectSize` is the size the
        // caller last left (0 for a file it creates); the source refuses the append when the file is another size.
        append: typeof source?.append === 'function' ? async (rel, data, { expectSize } = {}) => {
            const target = resolveRelative(pathOf(), rel), bytes = toBuffer(data);
            return await source.append(target, bytes, expectSize === undefined ? {} : { expectSize });
        } : undefined
    };
}

/**
 * After a save of the document at `path` (`before` → `after`, its bytes on disk then and now): delete the owned files
 * (`<stem>.assets/…`, owned.js) that it no longer names and that no sibling in the folder names. Each delete names the
 * version read just before (files.js `remove(path, { expect })`). So a file that changed since (another writer put
 * something new under that name) stays, and `log` says so. Pure apart from the source it gets.
 */
export async function dropStaleOwned({ source, path, before, after, log = () => { } }) {
    if (!path || typeof source?.remove !== 'function')
        return [];
    const name = path.split('/').pop(), dir = dirOf(path), removed = [];
    if (!staleOwnedFiles({ name, before, after }).length)
        return removed;
    const others = [];
    for (const e of await source.list(dir).catch(() => []))
        if (e.kind !== 'directory' && e.name !== name && assetsDirOf(e.name) === assetsDirOf(name))
            try {
                others.push({ name: e.name, bytes: (await source.read(join(dir, e.name))).bytes });
            }
            catch {
                log(l10n('workbench.ui.kept-assetsdirof-as-it-is-name', 'Kept {assetsDirOf}/ as it is ({name} shares it and could not be read)', { assetsDirOf: assetsDirOf(name), name: e.name }));
                return removed;
            }
    for (const rel of staleOwnedFiles({ name, before, after, others })) {
        const at = join(dir, rel);
        try {
            const { version } = await source.read(at);
            await source.remove(at, { expect: version });
            removed.push(at);
            log(l10n('workbench.ui.removed-at-name-no-longer-uses', 'Removed {at} ({name} no longer uses it)', { at, name }));
        }
        catch (e) {
            log(l10n('workbench.ui.kept-at-value', 'Kept {at}: {value}', { at, value: changedElsewhere(e) ? l10n('workbench.ui.it-changed-since-it-was-read', 'It changed since it was read') : e.message }));
        }
    }
    return removed;
}

/** How often a page with no watch reads an open code file again while it is in view. */
export const WATCH_IN_VIEW_MS = 3000;

/**
 * A source with neither a live session nor a host watch to follow (a static drive, this browser's own storage): the
 * page reads the file again now and then while it is in view, so a change from elsewhere reaches the editor without a
 * reload (the reader drops a text it already holds, so an unchanged file costs one read and no redraw). A hidden tab
 * reads nothing; it reads once more when it comes back into view. → stop.
 */
export function watchInView(onChange, { everyMs = WATCH_IN_VIEW_MS, document: doc = globalThis.document, window: win = globalThis } = {}) {
    const tick = () => { if (!doc || doc.visibilityState !== 'hidden')
        onChange(); };
    const timer = setInterval(tick, everyMs);
    win?.addEventListener?.('focus', tick);
    doc?.addEventListener?.('visibilitychange', tick);
    return () => {
        clearInterval(timer);
        win?.removeEventListener?.('focus', tick);
        doc?.removeEventListener?.('visibilitychange', tick);
    };
}
/**
 * An editor's `listFolder` over a drive: one folder's file names by a path from the document's folder (`fromDoc` reads a
 * ref as a path of the drive, null where it leaves the drive), on every drive that lists (a host's, the cloud home's).
 * A folder that is not there lists nothing and is not an error: an editor walks the folders above a document for the
 * tables it may hold (`search-path` in the 3D app), so the ones that are absent are the usual answer, not a failure the
 * page logs.
 */
export function folderLister(source, fromDoc) {
    if (typeof source?.list !== 'function')
        return undefined;
    return async (rel) => {
        const at = fromDoc(`${rel.replace(/\/+$/, '')}/_`);
        if (at === null)
            return null;
        const entries = await source.list(dirOf(at), { missing: 'empty' }).catch(() => []);
        return entries.filter(e => e.kind !== 'directory').map(e => e.name ?? String(e.path).split('/').pop());
    };
}
/**
 * An editor's `versionOf` over a drive: a marker that changes when the file a ref names changes (its listing's size and
 * time), got from the folder's listing without reading the file, so a placed STEP file is read and hashed once per
 * version (3d-design `placed-parts.ts`). A folder is listed once for the 78 files of an assembly (the listing is held
 * for `VERSION_HOLD_MS`). Null where the drive lists no time or the ref leaves it.
 */
const VERSION_HOLD_MS = 1500;
export function versionLister(source, fromDoc) {
    if (typeof source?.list !== 'function')
        return undefined;
    const held = new Map();
    return async (rel) => {
        const at = fromDoc(rel);
        if (at === null)
            return null;
        const dir = dirOf(at), now = Date.now();
        let listing = held.get(dir);
        if (!listing || now - listing.at > VERSION_HOLD_MS) {
            listing = { at: now, entries: source.list(dir, { missing: 'empty' }).catch(() => []) };
            held.set(dir, listing);
        }
        const name = at.split('/').pop(), entry = (await listing.entries).find(e => (e.name ?? String(e.path).split('/').pop()) === name);
        return entry && entry.mtime !== undefined && entry.mtime !== null ? `${entry.size ?? ''}:${entry.mtime}` : null;
    };
}
/**
 * Mounts bundled editor `meta` for `file` into `host` with the editor-registry ctx. Returns dispose.
 * ctx.surface (registry.js) carries the pane's live parts: header (an element that the pane shows in its header row) and
 * setPanels (what the editor hoists into the docks).
 */
async function mountEditorApp(meta, kindOf, host, file, ctx) {
    const module = await importApp(meta.name);
    const opening = openingOf(meta, file.name) ?? { kind: 'other', capability: 'own', ext: '' };
    // The page of the app this file opens as (an `opens` row's route, e.g. the Evals app at the eval's slug). It reads
    // the slug from the file's code, so an edit that changes the slug opens the app at the new one; `{address}` is the
    // file's address (an agent's agent.tsx opens in Agents on that agent).
    const pageRoute = routeOf(opening, file.bytes, typeof ctx.source?.id === 'string' && isAddress(ctx.source.id) && ctx.path ? address(ctx.source.id, ctx.path) : null);
    const describe = () => ({ name: ctx.path ? ctx.path.split('/').pop() : file.name, path: ctx.path ?? null, dir: ctx.path ? dirOf(ctx.path) : ctx.untitledDir ?? '', bytes: file.bytes, type: opening.kind, capability: opening.capability, ext: opening.ext, mode: opening.mode ?? null });
    const source = ctx.source;
    // An untitled document named in its editor's own steps has its path before its first save: its siblings are there.
    const docPath = () => ctx.path ?? ctx.namedPath ?? join(describe().dir, file.name);
    // This mount, as the writer the other editors of this page hear about (pageWrites).
    const writer = {};
    const siblings = siblingAccess(source, docPath, { own: ctx, elsewhere: ctx.services?.readAddress ?? null, wrote: target => tellWritten(source, target, writer) });
    // An editor names the other files it uses (a slicing job's model, a part) by a path from the document's own folder:
    // a ref (docs/addresses.md), so a folder copied elsewhere keeps working. `fromDoc` reads one as a path of the drive.
    const fromDoc = rel => { try {
        return resolveRelative(docPath(), rel);
    }
    catch {
        return null;
    } };
    const watchedPaths = paths => paths ? paths().map(p => fromDoc(p) ?? p) : [docPath()];
    const toDoc = drivePath => { const here = describe().dir.split('/').filter(Boolean), there = drivePath.split('/').filter(Boolean); let i = 0;
        while (i < here.length && i < there.length - 1 && here[i] === there[i])
            i++;
        return [...here.slice(i).map(() => '..'), ...there.slice(i)].join('/'); };
    const header = ctx.surface?.header ?? null;
    // An editor that asks to be told of its file follows it itself: the pane does not mount it again when the file
    // changes (app.js), which would drop its selection and playhead.
    const following = watch => (onChange, paths) => { if (ctx.surface) ctx.surface.followsFile = true; return watch(onChange, paths); };
    const exportFile = async (bytes, name, type) => {
        const dir = describe().dir;
        if (typeof source?.write !== 'function') {
            download(name, bytes, type ?? 'application/octet-stream');
            ctx.toast(l10n('workbench.ui.name-downloaded-this-folder-is-read', '{name} downloaded (this folder is read-only)', { name }));
            return null;
        }
        const taken = new Set((await source.list(dir).catch(() => [])).map(e => e.name)), final = freeName(name, taken), path = join(dir, final);
        await source.write(path, bytes, { expect: null }); // a new file: refused (changed elsewhere) if one appeared in between
        ctx.log(l10n('workbench.ui.label-wrote-path', '{label}: wrote {path}', { label: meta.label, path }));
        ctx.toast(l10n('workbench.ui.wrote-path', 'Wrote {path}', { path }));
        return { path, name: final };
    };
    // The document on disk as this editor last read or wrote it. A save that stops naming an owned file
    // (`<stem>.assets/…`) deletes that file afterwards (owned.js), and deletes only such a file.
    let onDisk = file.bytes;
    async function dropStale(bytes) {
        await dropStaleOwned({ source, path: ctx.path, before: onDisk, after: bytes, log: m => ctx.log(`${meta.label}: ${m}`) });
    }
    const renamable = typeof source?.rename === 'function';
    /** Rename the opened file (a circuit renames its pair and reopens from the files). */
    async function rename(newName) {
        const name = String(newName ?? '').trim();
        if (!name || !ctx.path || name === ctx.path.split('/').pop())
            return;
        if (CIRCUIT_FILE.test(ctx.path)) {
            if (!await ctx.services.confirm({ title: l10n('workbench.ui.rename-the-circuit-to-name', 'Rename the circuit to {name}', { name }), body: l10n('workbench.ui.the-schematic-and-its-board-are', 'The schematic and its board are renamed together and the circuit reopens from its files: unsaved edits are discarded. Save first to keep them.'), confirmLabel: l10n('workbench.ui.rename', 'Rename') }))
                return;
            await ctx.rename(name, { move: (from, to) => renameCircuit(source, from, to), remount: true });
            return;
        }
        await ctx.rename(name);
        handle.update({ file: describe() });
    }
    /** Rename or delete another file that the editor shows (a sibling, a part). Paths are from the document's folder. */
    async function renameFile(rel, newName) {
        const path = fromDoc(rel);
        if (path === null)
            throw Error(l10n('workbench.ui.rel-is-outside-this-drive', '{rel} is outside this drive', { rel }));
        if (path === ctx.path)
            return rename(newName);
        const name = String(newName ?? '').trim();
        if (!renamable)
            throw Error(l10n('workbench.ui.value-cannot-rename-files', '{value} cannot rename files', { value: source?.name ?? l10n('workbench.ui.this-folder', 'This folder') }));
        if (!name || /[\\/\0]/.test(name) || name.startsWith('.'))
            throw Error(l10n('workbench.ui.a-file-name-without-folders', 'A file name, without folders'));
        const to = join(dirOf(path), name);
        await source.rename(path, to);
        ctx.log(l10n('workbench.ui.label-renamed-path-to', '{label}: renamed {path} → {to}', { label: meta.label, path, to }));
    }
    async function removeFile(rel) {
        const path = fromDoc(rel);
        if (path === null)
            throw Error(l10n('workbench.ui.rel-is-outside-this-drive', '{rel} is outside this drive', { rel }));
        if (!trashable(source))
            throw Error(l10n('workbench.ui.value-cannot-delete-files', '{value} cannot delete files', { value: source?.name ?? l10n('workbench.ui.this-folder', 'This folder') }));
        if (path === ctx.path)
            throw Error(l10n('workbench.ui.path-is-the-open-document-close', '{path} is the open document; close it and delete it from the files view', { path }));
        const { to } = await moveToTrash(source, path);
        ctx.log(l10n('workbench.ui.label-deleted-path-in-trash', '{label}: deleted {path} — it is in {to}; the Trash restores it', { label: meta.label, path, to }));
    }
    const vanilla = {
        kind: meta.kind,
        file: describe(),
        // An app that opens a file (apps.json `kind: "app"` with `opens`) is still an app: its page over the pane's
        // files, the same `files` a page app gets, so a file it opens does not take that away.
        ...(meta.kind === 'app' ? { files: projectFiles(source, { open: ctx.openFile }) } : {}),
        // An app over pages shows one page of its own (page-links.js): the one this file's `opens` row names, with the
        // pane's runs as its page has them from a route (an agent's file opened from the agents Home showed no
        // "Cost and work": its page had no runs to ask).
        ...(pageRoute ? { route: pageRoute, runs: ctx.runs ?? null } : {}),
        // The pane's first view (a dashboard pane's `view`, docs/formats.md): the editor's own state to open in.
        state: ctx.state ?? null,
        writable: typeof source?.write === 'function' && !ctx.services?.readOnlyOf?.(source, ctx.path),
        renamable,
        removable: trashable(source),
        sourceId: source?.id ?? 'none',
        // Opened from someone's share link (read-only; with no account signed in, no account services: host.jsx).
        shared: source instanceof ShareSource,
        // Why the file cannot be written here and the way forward (app.js readOnlyOf), as the platform's answer comes.
        readOnly: { get: () => ctx.services?.readOnlyOf?.(source, ctx.path) ?? null, follow: f => ctx.services?.followReach?.(f) ?? (() => { }) },
        kindOf,
        async save(bytes, type) {
            const r = await ctx.save(bytes, { type });
            if (r.written) {
                tellWritten(source, docPath(), writer);
                // A merge with another program's edit (save.js) is what the file holds now.
                if (r.merged)
                    bytes = r.merged;
                await dropStale(bytes);
                onDisk = bytes;
                // The file as it is now: its name (a first save names an untitled document) and the bytes just written.
                handle.update({ file: { ...describe(), bytes } });
            }
            return r;
        },
        rename,
        renameFile,
        removeFile,
        nameDocument: given => ctx.nameDocument?.(given) ?? Promise.resolve(describe().name),
        // A file opened from a share link is observed, exported, measured and drawn through the link (also when
        // signed out; backend.js observeShared, opShared). After an edit the last build is drawn at once, marked stale,
        // while the new one builds.
        backend: source instanceof ShareSource ? { ...backend(), observe: byLink((_docId, docText, digest, signal, _parts, placed) => backend().observeShared(source.token, ctx.path, docText, digest, signal, placed, { stale: true })), op: (name, body, signal) => backend().opShared(source.token, ctx.path, name, body, signal) } : backend(),
        /** Generative output becomes a file beside the document, in the document's own source. */
        async generate(req) {
            const out = await backend().generate(req);
            if (!out)
                return null;
            const written = await exportFile(out.bytes, out.file.name, out.file.contentType);
            if (!written)
                throw Error(l10n('workbench.ui.name-was-generated-and-downloaded-this-folder', '{name} was generated and downloaded: this folder is read-only', { name: out.file.name }));
            const { bytes: _bytes, ...rest } = out;
            return { ...rest, file: { id: toDoc(written.path), name: written.name, type: kindOf(written.name), contentType: out.file.contentType } };
        },
        designRuns: ctx.services?.designRuns ? () => ctx.services.designRuns({ path: () => ctx.path, sourceId: source?.id }) : null,
        launchSimulation: ctx.services?.launchSimulation ? artifact => ctx.services.launchSimulation({ ...artifact, path: ctx.path, sourceId: source?.id }) : null,
        // The semantic diff of the file against a version of it, made by the drive's host (files.js HostSource).
        designDiff: typeof source?.designDiff === 'function' ? opts => source.designDiff(docPath(), opts) : null,
        // The roll-up of each design an open document's items name, priced by the drive's host (files.js HostSource):
        // each ref is by this document's folder, as `readSibling` takes it, and the host takes a path of the drive.
        designRollups: typeof source?.designRollups === 'function' ? async (items, opts) => {
            const withPath = items.map(it => ({ it, path: fromDoc(it.ref) }));
            const asked = withPath.filter(x => x.path !== null);
            const answers = asked.length ? await source.designRollups(asked.map(({ it, path }) => ({ path, ...(it.flow ? { flow: true } : {}), quantities: it.quantities })), opts) : [];
            let n = 0;
            // One answer per line, in the order asked: a ref that leaves the drive is priced nowhere, and says so.
            return withPath.map(({ it, path }) => (path === null ? { path: it.ref, problems: 1, error: l10n('workbench.ui.ref-is-outside-this-drive', '{ref} is outside this drive', { ref: it.ref }) } : answers[n++]));
        } : null,
        exportFile,
        async read(path) { const at = fromDoc(path); if (at === null)
            return null; try {
            return (await source.read(at)).bytes;
        }
        catch {
            return null;
        } },
        // The document's folder and what is under it, by paths from that folder (never a whole drive: it may be a home);
        // each file's `mtime` when the drive lists one, so an editor can show what changed most recently.
        async list() { return (await walkEntries(source, describe().dir)).map(e => { const path = toDoc(e.path); return { path, name: path.split('/').pop(), dir: dirOf(path), ...(e.mtime === undefined ? {} : { mtime: e.mtime }) }; }); },
        readSibling: siblings.read,
        // The ref this document holds for the file at an address (docs/addresses.md § refs): a path from its folder on
        // the same drive, else the address. A tile dragged from the library is placed by it, never copied.
        refTo: typeof source?.id === 'string' && isAddress(source.id) ? to => refFrom(address(source.id, docPath()), to) : null,
        // The address of the file a ref from this document's folder names (null when it leaves the drive): a placed STEP
        // file goes to the platform's 3D service by it (docs/formats.md § a 3D document as it is built).
        addressOf: typeof source?.id === 'string' && isAddress(source.id) ? rel => { if (isAddress(rel))
            return rel; const at = fromDoc(rel); return at === null ? null : address(source.id, at); } : null,
        // A marker that changes when a file's listing does, so a placed file is not read again to be hashed.
        versionOf: typeof source?.id === 'string' && isAddress(source.id) ? versionLister(source, fromDoc) : undefined,
        // One folder's files by a path from the document's folder (an editor's search path: `../materials`). A path
        // that leaves the drive is null, a folder that is not there lists nothing.
        listFolder: folderLister(source, fromDoc),
        writeSibling: siblings.write,
        // The same file grown in place, for a page that records while it runs (the study mode's runs): each stream's
        // records.jsonl changes only by bytes at its end, never by a rewrite of everything written so far.
        ...(siblings.append ? { appendSibling: siblings.append } : {}),
        // The shell's file picker over the document's drive, opened at its folder: the file chosen as a path from that
        // folder (a ref, docs/addresses.md), or the text typed in (a path, an address, a URL); null when cancelled.
        pickFile: ctx.services?.pickFile && typeof source?.list === 'function' ? async ({ title, body, accept, initialValue } = {}) => {
            const answer = await ctx.services.pickFile({ title, body, accept, initialValue, drives: [{ id: source.id, name: source.name ?? source.id }], start: { drive: source.id, path: describe().dir }, list: (_drive, path) => source.list(path) });
            return !answer ? null : typeof answer === 'string' ? answer : toDoc(answer.path);
        } : null,
        // The opened file changed on disk under unsaved edits: merge them with it (editors/registry.js ctx.mergeOnDisk). →
        // { merged, disk } (texts) or null: then the edits stand, and their save keeps the file's version in the Trash.
        ...(typeof ctx.mergeOnDisk === 'function' ? { mergeOnDisk: async text => {
                const r = await ctx.mergeOnDisk(new TextEncoder().encode(text));
                return r && { merged: new TextDecoder().decode(r.merged), disk: new TextDecoder().decode(r.disk) };
            } } : {}),
        // The opened file changed on disk (the host's watch of its folder): an editor whose document is code reads it again.
        // An untitled document is watched where its first save puts it (the folder it starts in). A file that people
        // edit live (the cloud Drive) is watched through its live session: each write of it by anyone, at once
        // (docs/sync.md § multiplayer). A document of several files (a board and its schematic) says so with `paths`,
        // named as its editor names them (from the document's folder): each is read as a path of the drive, and each
        // live file is one session of its own. A source with neither (a static drive, this browser's own storage) is read
        // again when the page comes back into view and every few seconds while it is: an outside change reaches the
        // editor without a reload, which is the most a page can do without a watch.
        // A source whose files cannot change while the page lives (`unchanging`: the site's cloud://home/user-commandagi/global in an embed,
        // which changes only with a new build, and so a new page) is not read again: an embed asked East Peak's file
        // 131 times in 280 s for nothing (docs/research/matrix-performance.md).
        // `docPath()` is a path of the drive already; only the editor's `paths` are read from the document's folder.
        watch: following(watchWithPage(typeof source?.live === 'function' ? (onChange, paths) => {
            const sessions = watchedPaths(paths).map(p => source.live(p));
            const offs = sessions.map(session => session.on('changed', () => onChange()));
            return () => { for (const off of offs) off(); for (const session of sessions) session.close(); };
        } : typeof source?.watch === 'function' ? (onChange, paths) => source.watch(({ paths: changed = [], more = false }) => {
            const want = watchedPaths(paths);
            if (more || want.some(p => changed.includes(p)))
                onChange();
        }, { path: dirOf(docPath()) }) : source?.unchanging ? () => () => { } : onChange => watchInView(onChange), (onChange, paths) => {
            // What another editor of this page wrote, which the drive's watch does not say here.
            const hear = (id, path, by) => { if (by !== writer && id === source?.id && watchedPaths(paths).includes(path))
                onChange(); };
            pageWrites.add(hear);
            return () => pageWrites.delete(hear);
        })),
        // The editor's answer to "what is at this point?" (its deixis picker), for the pane's presence: a person's
        // selection, as the others see it.
        setPicker: fn => { if (ctx.surface)
            ctx.surface.pick = fn; },
        // What the other people in a file that people edit live selected (multiplayer.js peerSelections), each time
        // it changes: the editor outlines it in its own view, in the person's colour. → unsubscribe.
        peers: typeof source?.live === 'function' ? onPeers => {
            const session = source.live(docPath()), tell = list => onPeers(peerSelections(list, session.me()?.session ?? null));
            const off = session.on('peers', tell);
            tell(session.peers());
            return () => { off(); session.close(); };
        } : undefined,
        // "Open the code" (the editor `code`) opens the file beside the editor that asked: the code and the document it
        // declares side by side, each edit seen in both (CodeSourceBanners.tsx).
        openPath: (path, editorId) => { const at = fromDoc(path); if (at !== null)
            ctx.openFile?.(at, editorId, { beside: editorId === 'code' }); },
        // The pane shows another file in place, by its address (the pane's own navigation, app.js onOpenPath), with `view`
        // the first view of this same editor there; and this editor's view of this file, kept by the pane (`ctx.onState`).
        openHere: typeof ctx.onOpenPath === 'function' ? (addr, view = null) => ctx.onOpenPath(addr, { view, editor: ctx.editor }) : null,
        setState: s => ctx.onState?.(s),
        // A file by its address on any drive here (a walk file in the person's home, docs/fpv-walker.md § decisions 4):
        // read (null when it is not there) and written in place (save.js writeInPlace); the person's home folder.
        readAt: async (addr) => { const at = ctx.locate?.(addr); if (!at?.source)
            return null; try {
            if (typeof at.source.exists === 'function' && !(await at.source.exists(at.path).catch(() => true)))
                return null;
            return (await at.source.read(at.path)).bytes;
        }
        catch {
            return null;
        } },
        writeAt: async (addr, bytes) => { const at = ctx.locate?.(addr); if (typeof at?.source?.write !== 'function')
            throw Error(l10n('workbench.ui.address-cannot-be-written-here', '{address} cannot be written here', { address: addr })); await writeInPlace({ source: at.source, path: at.path, bytes }); },
        homeFolder: () => ctx.homeFolder?.() ?? null,
        openApp: id => ctx.openApp?.(id) ?? false,
        close: () => ctx.closePane?.(),
        // (A launched simulation's thread is already open beside the editor: the shell's navigator knows, app.js.)
        navigate: (href, how) => routeNavigator ? routeNavigator(href, how) : ctx.toast(l10n('workbench.ui.label-asked-for-href-which-has', '{label} asked for {href}, which has no place in the workbench yet', { label: meta.label, href })),
        answersRoute: href => routeAnswers?.(href) ?? false,
        header,
        mark: ctx.surface?.mark ?? null,
        annotations: ctx.surface?.annotations ?? null,
        catalog: meta.catalog ?? null,
        setPanels: list => ctx.surface?.setPanels(list),
        setCommands: list => ctx.surface?.setCommands?.(list),
        reveal: (region, id) => ctx.surface?.reveal?.(region, id),
        isFocused: () => ctx.surface ? ctx.surface.isFocused() : (ctx.focused ?? true),
        onFocus: ctx.surface?.onFocus ?? null,
        // The pane shows this file as its node graph (file-menu.js): the frame shows the editor's published graph.
        asGraph: !!ctx.asGraph, showGraph: () => ctx.showGraph?.(),
        openMenu: (anchor, rows) => ctx.openMenu?.(anchor, rows),
        // The pane's own clock (clock.js): a recording player in the app follows the pane's time (shims/web/windowClock.js).
        clock: ctx.clock ?? null,
        // The tab's linked selection (linked-selection.js) and who this pane is on it.
        linked: ctx.linked ?? null, paneId: ctx.paneId ?? null,
        services: { ...ctx.services, settings: settingsService }
    };
    host.classList.add('cagi-host');
    const mountPoint = h('div');
    host.append(mountPoint);
    const mounted = performance.now(), handle = module.mount(mountPoint, vanilla);
    // The editor's mount and its unmount, as a journey reads the page's stages (`bundled:mount`, `bundled:unmount`).
    performance.measure('bundled:mount', { start: mounted, end: performance.now(), detail: { editor: meta.id ?? null } });
    return () => { const at = performance.now(); handle.unmount(); mountPoint.remove(); performance.measure('bundled:unmount', { start: at, end: performance.now(), detail: { editor: meta.id ?? null } }); };
}

/**
 * The project's files for an app that opened none (pure apart from the source it closes over): read(path) → bytes |
 * null; write(path, bytes) replaces or creates a file. It asks first when the file changed on disk since this app read
 * it, or exists and this app never read it: an app never overwrites a file it has not seen without asking.
 * exportFile(bytes, name) writes a NEW file under a free name (`name` can carry a folder: `runs/a.json`).
 * A read-only project has no writers.
 */
export function projectAccess(source, { writeFile = writeInPlace } = {}) {
    const readAt = new Map(); // path → the version this app read or wrote there
    const writable = typeof source?.write === 'function';
    return {
        writable,
        async read(path) {
            try {
                const file = await source.read(path);
                readAt.set(path, file.version ?? null);
                return file.bytes;
            }
            catch {
                return null;
            }
        },
        async list() { return (await walk(source)).map(path => ({ path, name: path.split('/').pop(), dir: dirOf(path) })); },
        write: writable ? async (path, data) => {
            const r = await writeFile({ source, path, name: path.split('/').pop(), bytes: toBuffer(data), version: readAt.get(path) ?? null });
            if (!r)
                throw Error(l10n('workbench.ui.path-was-not-saved', '{path} was not saved', { path }));
            readAt.set(r.path, r.version);
            return { path: r.path };
        } : undefined,
        exportFile: writable ? async (data, name) => {
            const dir = dirOf(name), base = name.split('/').pop();
            const taken = new Set((await source.list(dir).catch(() => [])).map(e => e.name)), final = freeName(base, taken), path = join(dir, final);
            const r = await source.write(path, toBuffer(data), { expect: null });
            readAt.set(path, r?.version ?? null);
            return { path, name: final };
        } : undefined
    };
}

/**
 * The workbench's settings as bundled code reads and writes them (react/settings-bridge.js): `get` is the merged
 * value; `byExtension` a per-extension setting's merged values by extension; `own` is the value at the person's own level (what an old "your override" control edits). Writes go to the
 * person's level (local/user, or cloud/user when hosted). Where that level is not writable, the write is refused.
 */
const settingsService = { get: key => setting(key), own: key => settingsLayer(personalLevel())[key], byExtension: key => extensionSettings(key), on: fn => onSettings(fn), update: (key, value) => {
        const level = personalLevel();
        if (!writableLevels().includes(level))
            return Promise.reject(Error(l10n('workbench.ui.level-settings-are-not-writable-here', '{level} settings are not writable here', { level })));
        return updateSetting(level, key, value);
    } };
/**
 * The open project's plain files for an app with no file of its own (the tasks and projects apps read and write
 * `.task.tsx`/`.project.tsx` files): list() → paths, read(path) → bytes | null, write(path, bytes) when the source is
 * writable (it asks before it replaces a file that changed on disk: editors/save.js writeInPlace), remove(path) when the
 * source can move a file to its Trash, removeFolder(path) and rename when the source has them, open(path).
 */
export function projectFiles(source, { open, writeFile = writeInPlace } = {}) {
    const readAt = new Map(); // path → the version read or written there
    return {
        sourceId: source?.id ?? 'none',
        name: source?.name ?? '',
        writable: typeof source?.write === 'function',
        async list(dir = '') { return source ? walk(source, dir || undefined) : []; },
        async read(path) {
            try {
                const file = await source.read(path);
                readAt.set(path, file.version ?? null);
                return file.bytes;
            }
            catch {
                return null;
            }
        },
        /** Replace a file that this app read (or create one it did not read). Asks when the file changed elsewhere (editors/save.js). */
        write: typeof source?.write === 'function' ? async (path, data) => {
            const r = await writeFile({ source, path, name: path.split('/').pop(), bytes: toBuffer(data), version: readAt.get(path) ?? null });
            if (!r)
                throw Error(l10n('workbench.ui.path-was-not-saved', '{path} was not saved', { path }));
            readAt.set(r.path, r.version);
            return { path: r.path };
        } : undefined,
        /**
         * Replace a file only while it is the version `expect` (a compare-and-set, never a question): a change proposal's
         * approval (react/apps/proposal-files.js applyChanges). Throws when it changed elsewhere. → the new version.
         */
        replace: typeof source?.write === 'function' ? async (path, data, expect) => {
            const { version } = await source.write(path, toBuffer(data), { expect });
            readAt.set(path, version ?? null);
            return version;
        } : undefined,
        /** A change proposal's review made where the files are (the platform, for a home: AccountSource.changeReview). Absent elsewhere. */
        changeReview: typeof source?.changeReview === 'function' ? taskPath => source.changeReview(taskPath) : undefined,
        /** Changes to the project's files as they happen (the host's watch): onChange({ paths, more }) → unsubscribe. Absent where the source cannot report changes. */
        watch: typeof source?.watch === 'function' ? onChange => source.watch(onChange) : undefined,
        /**
         * Delete a file this app shows by moving it to the project's Trash (workbench/trash.js `moveToTrash`): the tasks
         * app's Trash panel lists it and restores it. Undefined where the source cannot move a file.
         */
        remove: trashable(source) ? async path => {
            await moveToTrash(source, path);
            readAt.delete(path);
        } : undefined,
        /** Remove a folder and everything under it (a Trash emptied for good; the folder a delete emptied). Absent where the source cannot. */
        removeFolder: typeof source?.removeFolder === 'function' ? async path => {
            await source.removeFolder(path);
            for (const at of [...readAt.keys()])
                if (at === path || at.startsWith(`${path}/`))
                    readAt.delete(at);
        } : undefined,
        /** Move one file. It never replaces: an existing destination is refused. The tasks app's Trash moves files with it. */
        rename: typeof source?.rename === 'function' && typeof source?.write === 'function' ? async (from, to) => {
            await source.rename(from, to);
            readAt.delete(from);
            readAt.delete(to);
        } : undefined,
        // `options` ({ line }) is the shell's third argument (paneHost.openFile(path, editorId, options)): an app that opens
        // a file at a line (a task's refusal) chooses no editor itself, so the line's own editor is the shell's pick.
        open: (path, options) => open?.(path, null, options)
    };
}
/** A bundled app with no file (kind 'app'): mount(container, ctx) for the app registry. */
async function mountPlainApp(meta, container, ctx) {
    const module = await importApp(meta.name);
    container.classList.add('cagi-host');
    // An app fills its pane (a page scrolls inside itself; a page's full-screen overlay fills the pane, not the shell).
    container.style.height = '100%';
    const mountPoint = h('div', { style: { height: '100%' } });
    container.append(mountPoint);
    const files = projectAccess(ctx.source);
    const exportFile = async (bytes, name, type) => {
        if (!files.exportFile) {
            download(name.split('/').pop(), bytes, type ?? 'application/octet-stream');
            ctx.toast(l10n('workbench.ui.pop-downloaded-this-folder-is-read', '{pop} downloaded (this folder is read-only)', { pop: name.split('/').pop() }));
            return null;
        }
        const r = await files.exportFile(bytes, name);
        ctx.log?.(l10n('workbench.ui.label-wrote-path', '{label}: wrote {path}', { label: meta.label, path: r.path }));
        ctx.toast(l10n('workbench.ui.wrote-path', 'Wrote {path}', { path: r.path }));
        return r;
    };
    // An app over pages shows one page of its own (page-links.js). navigate/back move the pane; runs are the project's.
    const handle = module.mount(mountPoint, { catalog: meta.catalog ?? null, kind: 'app', file: null, appLabel: ctx.appLabel ?? null, writable: files.writable, sourceId: ctx.source?.id ?? 'none', kindOf: () => 'other', header: ctx.surface?.header ?? null, mark: ctx.surface?.mark ?? null, annotations: ctx.surface?.annotations ?? null, noPanels: !!ctx.surface?.noPanels, isFocused: () => ctx.surface ? ctx.surface.isFocused() : true, onFocus: ctx.surface?.onFocus ?? null, setPanels: list => ctx.surface?.setPanels(list), setCommands: list => ctx.surface?.setCommands?.(list), openMenu: ctx.openMenu, openPath: (path, editorId) => ctx.openFile?.(path, editorId), openFile: (path, editorId, options) => ctx.openFile?.(path, editorId, options), openApp: id => ctx.openApp?.(id) ?? false, worlds: () => ctx.worlds?.() ?? [], openWorld: id => ctx.openWorld?.(id) ?? false, close: ctx.closePane, navigate: ctx.navigate ?? ((href, how) => routeNavigator ? routeNavigator(href, how) : ctx.toast(l10n('workbench.ui.label-asked-for-href-which-has', '{label} asked for {href}, which has no place in the workbench yet', { label: meta.label, href }))), answersRoute: href => routeAnswers?.(href) ?? false, locate: ctx.locate ?? null, driveWrites: ctx.driveWrites ?? null, atFolder: ctx.atFolder ?? null, picture: ctx.picture ?? null, route: ctx.route ?? null, paneState: ctx.paneState ?? (() => null), setPaneState: ctx.setPaneState ?? (() => { }), back: ctx.back ?? (() => false), reveal: ctx.reveal ?? null, runs: ctx.runs ?? null, save: async () => ({ written: false }), exportFile, writePath: files.write, read: files.read, list: files.list, openRoute: href => ctx.openRoute ? ctx.openRoute(href) : ctx.toast(l10n('workbench.ui.label-asked-for-href-which-has', '{label} asked for {href}, which has no place in the workbench yet', { label: meta.label, href })), files: projectFiles(ctx.source, { open: ctx.openFile }), clock: ctx.clock ?? ctx.services?.clock ?? null, services: { ...ctx.services, settings: settingsService } });
    return () => { handle.unmount(); mountPoint.remove(); };
}

/**
 * Registers every bundled editor and app. Resolves to the index (empty when nothing was bundled). Idempotent per
 * registry: it skips an id that is already registered, with a warning (a built-in keeps its id).
 * Each declares its own settings (`settings: { app: <its name> }`), so its pane's gear opens them when it has any.
 */
export async function registerBundled({ editors, apps }) {
    const index = await loadAppIndex(), kindOf = kindResolver(index, await loadNodeKinds());
    for (const meta of index.apps)
        try {
            // A built-in editor that is this bundled app's shell (editors/eda.js: it claims files by name and shows
            // the source when nothing was bundled) already holds the id. It mounts through mountBundledEditor.
            if (meta.kind !== 'app' && editors.get?.(meta.name)?.app === meta.name)
                continue;
            // A part is not an app: the shell mounts it where it belongs (mountPart).
            if (meta.kind === 'part')
                continue;
            if (meta.kind === 'app') {
                apps.register({ id: meta.name, name: meta.label, icon: meta.icon, bundled: true, settings: { app: meta.name }, ...(meta.home ? { home: meta.home, opensExt: meta.opens.filter(o => o.capability === 'own').flatMap(o => o.ext) } : {}), ...(meta.actions ? { actions: meta.actions } : {}), ...(meta.catalog ? { catalog: meta.catalog } : {}), ...(meta.pages?.length ? { pages: [...meta.pages] } : {}), ...(meta.gate ? { gate: meta.gate } : {}), ...(meta.showInAppPicker === false ? { showInAppPicker: false } : {}), ...(meta.connections ? { connections: [...meta.connections] } : {}), ...(meta.settings ? { contributes: { settings: settingsFromJson(meta.name, meta.settings) } } : {}), mount: (container, ctx) => mountPlainApp(meta, container, ctx) });
                // An app that also opens files (docs/formats.md § an eval and a metric in code): the file opens as the
                // app's page for it, so an eval and its form are one window. A `part` never opens a file.
                if (meta.opens.length)
                    editors.register({ ...editorFields(meta), bundled: true, settings: { app: meta.name }, icon: meta.icon, load: () => importApp(meta.name), mount: (host, file, ctx) => mountEditorApp(meta, kindOf, host, file, ctx) });
            }
            else
                editors.register({ ...editorFields(meta), bundled: true, settings: { app: meta.name }, icon: meta.icon, ...(meta.home ? { home: meta.home, opensExt: meta.opens.filter(o => o.capability === 'own').flatMap(o => o.ext) } : {}), ...(meta.actions ? { actions: meta.actions } : {}), ...(meta.preview ? { preview: (file, ctx) => bundledPreview(meta.name, file, ctx) } : {}), ...(meta.showInAppPicker === false ? { showInAppPicker: false } : {}), load: () => importApp(meta.name), mount: (host, file, ctx) => mountEditorApp(meta, kindOf, host, file, ctx) });
        }
        catch (e) {
            console.warn(`bundled ${meta.name}: ${e.message}`);
        }
    return index;
}

/**
 * Mounts bundled part `name` (apps.json `kind: "part"`: pages that the shell shows in their place, not in a pane of
 * their own, such as the welcome modal and Settings' account sections) into `element` at page `route`. `ctx` is what a
 * plain app's pane gets (source, toast, navigate, openFile …). Returns dispose.
 */
export async function mountPart(name, element, ctx) {
    const index = await loadAppIndex(), meta = index.apps.find(a => a.name === name && a.kind === 'part');
    if (!meta)
        throw Error(l10n('workbench.ui.no-bundled-part-named-name-run', 'No bundled part named {name} (run pnpm workbench:bundle)', { name }));
    return mountPlainApp(meta, element, ctx);
}

/** The picture of `file` that bundled editor `name` draws (docs/suggestions.md § previews), or null when it has none. */
export async function bundledPreview(name, file, ctx) {
    const meta = (await loadAppIndex()).apps.find(a => a.name === name);
    return meta?.preview ? (await importPreview(name)).preview(file, ctx) : null;
}
/** Mounts bundled editor `name` for `file` (a built-in shell editor's mount; see registerBundled). Returns dispose. */
export async function mountBundledEditor(name, host, file, ctx) {
    const index = await loadAppIndex(), meta = index.apps.find(a => a.name === name && a.kind !== 'app');
    if (!meta)
        throw Error(l10n('workbench.ui.no-bundled-editor-named-name-run', 'No bundled editor named {name} (run pnpm workbench:bundle)', { name }));
    return mountEditorApp(meta, kindResolver(index, await loadNodeKinds()), host, file, ctx);
}

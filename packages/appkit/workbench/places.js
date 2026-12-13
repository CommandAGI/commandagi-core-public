/**
 * PLACES (docs/addresses.md, docs/namespace.md § drives). Every pane is in a folder of a drive: `pane.source` (the
 * drive's address) and `pane.cwd` (a path in it). A new tab starts at the root of the home drive. There is no project:
 * what a pane offers — the worlds it shows, the device definitions a unit may name, the dashboard templates — is the
 * files found along its SEARCH PATH (domain/world/catalogs.js; and the proposals its new tab offers): its folder and every folder above it, the user level
 * (`.commandagi/`), then what ships (cloud://home/user-commandagi/global). Each entry is a file at an address; nothing is merged or shadowed by name.
 *
 * `hereOf(pane)` answers at once with what has been read (`loading` while a folder of its path or a definition its
 * worlds name is still being read) and calls `changed()` when more is known. A catalog is listed, not read: `deviceFiles`
 * and `dashboardFiles` are the addresses its folders' listings name (what ships: one listing, /fs/list/global.json), and
 * `defs` holds only the definitions the worlds' units name. A pane that shows a whole catalog (the Library's devices,
 * the templates a new tab offers) asks for it, `want(pane, kind)`, and only then is each of its files read; one
 * template is read by its name or address (`dashboardNamed`). Reason: on 2026-11-24 a cold /app read the 834 shipped
 * definitions (13 MB) and 79 dashboards before a linked design, and the site's try links showed the home screen for
 * minutes. Folders are read once and kept until
 * `forget(address)` (a write there, the host's watch), `recheck(pane, kind)` finds them changed (a new tab checks its
 * proposals) or `reset()`.
 *
 * A design (a `.3d.tsx` that places units or holds a scene: docs/formats.md § a 3D document's units) is read by its
 * address (`design`, `designAt`) as the graph its code declares, and written back into its code (`writeDesign`). One
 * that a pane shows as a world (`showDesign`, or a pane whose `world` names it) is among the worlds of every place whose
 * search path holds its folder, so the world view, the devices app and the outline show it as they show a world.
 *
 * Unsaved world edits (drafts) are this browser's: localStorage `commandagi-world-drafts` = { world address: the world
 * as it would be saved }. A draft of a world that has no file yet (a new world) shows wherever its folder is on the path.
 *
 * A world, a definition and a dashboard are code (`world.tsx`, `definition.tsx`, `<name>.dashboard.tsx`: docs/formats.md
 * § the ontology's files). Each is opened through the shared layer's session loop (`code()`,
 * dist-apps/code/documents.js `documentSession`): it runs in the sandbox and reads as the document it declares.
 * The session keeps its text and where each element was written; `writeCode(address, document, expect)` writes an edit
 * back into that text as the smallest change, or throws the refusal word for word. A code world that declares nothing
 * yet (an empty file) is listed in `undeclared`, for its pane to ask what kind of world it is.
 *
 * What a document imports is read from its own drive, by refs relative to it (docs/code-sandbox.md § imports). A change
 * to an imported file is a change to each document that imports it: `forget` and `recheck` read those again, and
 * `imports()` names the files for the shell to watch.
 */
import { address, parseAddress, resolveRef, within as inside, nameOf, isAddress, isShipped, GLOBAL } from '../../domain/world/addresses.js';
import { searchPath, CATALOGS, catalogFile, isDesign } from '../../domain/world/catalogs.js';
import { readDesign, placementsOf } from '../../domain/world/designs.js';
import { readWorld, exportWorld } from '../../domain/world/worlds.js';
import { readDevice } from '../../domain/world/models.js';
import { deviceKey, definitionAt } from '../../domain/world/factory.js';
import { validateWorldSet } from '../../domain/world/world-sets.js';
import { dashboardId, validateDashboard } from '../../domain/world/dashboards.js';
import { cleanPath, joinPath } from '../../domain/world/drives.js';
import { walk } from '../../runtime/adapters/files.js';
import { l10n } from './i18n.js';
const DRAFTS = 'commandagi-world-drafts';
const decode = b => new TextDecoder().decode(b);
/** The folder that holds the file at `addr`. */
const folderOfFile = addr => { const { drive, path } = parseAddress(addr); return address(drive, path.split('/').slice(0, -1).join('/')); };
/** The folder whose catalog holds a file of `kind` at `addr` (`<folder>/worlds/<name>/world.tsx` → `<folder>`), or null. */
export function catalogFolderOf(addr, kind) {
    const c = CATALOGS[kind], { drive, path } = parseAddress(addr), segs = path.split('/');
    const n = c.ext ? 2 : 3;
    if (segs.length < n || segs[segs.length - n] !== c.dir || !catalogFile(kind, segs.at(-1)))
        return null;
    return address(drive, segs.slice(0, -n).join('/'));
}
/**
 * `sources()` → every source this page has (drives, and folders with a door of their own: the user level), each with
 * `id` its address; `peer(driveAddress)` → a paired host's drive (made when first asked) or undefined; `home()` → the
 * home drive's address; `user()` → the user level's folder address, or null; `changed()` when something read arrives;
 * `forgot(address)` when what is at or under an address is to be read again (its pictures go too: previews.js);
 * `log(message)` for what could not be read; `storage` (localStorage).
 */
export function createPlaces({ sources, peer = () => undefined, home, user = () => null, changed = () => { }, forgot = () => { }, log = () => { }, storage = globalThis.localStorage, code = null }) {
    const folders = new Map(); // `${kind}|${folder address}` → { value: [file addresses] | undefined, promise }
    const files = new Map(); // address → { value: { doc, version } | { empty, version } | { error } | undefined, promise }
    const coded = new Map(); // address of a document in code → Promise of { session, version, expect, error, refused, problem }
    // The same, run in the background lane: a list's read (the Library's definitions) is never the one a pane waits on.
    const codedBackground = new Map();
    const atInputs = new Map(); // a definition's key at a unit's inputs (factory.js deviceKey) → Promise of the definition | null
    const imported = new Map(); // address of a document in code → Map of the address of each file it imports → its version
    // An imported file, read once for every document that imports it: address → Promise of { version, text } | null.
    // Dropped when the file changes (`forget`, `recheck`, `importChanged`). Before, each document read each file it
    // imports for itself: the 1970s office's open read each of the factory kit's files about 100 times in its first 3 s
    // (the Library's 101 definitions that import it), each a request to the host (docs/research/3d-performance.md
    // § one read of a shared import).
    const importReads = new Map();
    const readImport = (at, loc, path) => {
        let r = importReads.get(at);
        if (!r) {
            r = loc.source.read(path).then(f => ({ version: f.version ?? null, text: decode(f.bytes) }), () => null);
            importReads.set(at, r);
            // A file that was not there is asked again next time: its arrival is a change.
            void r.then(got => { if (!got && importReads.get(at) === r)
                importReads.delete(at); });
        }
        return r;
    };
    const dropImports = (addr) => { for (const k of [...importReads.keys()])
        if (inside(k, addr))
            importReads.delete(k); };
    // The catalogs a pane shows whole, by `${kind}|${folder}|${user level}` (want): only these are read file by file.
    const wanted = new Set();
    const designs = new Map(); // address of a design → { value: { design, run, features, version } | { empty, version } | { error } | undefined, promise }
    const shown = new Set(); // addresses of the designs a pane shows as a world
    // What hereOf made, per folder, until anything it reads changes (`gen`): a draw asks it many times.
    let gen = 0;
    const made = new Map();
    const arrived = () => { gen++; changed(); };
    // A draft is keyed by its world file's address; a key that is not one (an earlier shell keyed drafts by world id) is
    // left out, not read: one stray entry in this browser must not stop every pane from drawing.
    const readDrafts = () => { try {
        const d = JSON.parse(storage?.getItem(DRAFTS) || '{}');
        return d && typeof d === 'object' && !Array.isArray(d) ? Object.fromEntries(Object.entries(d).filter(([k]) => isAddress(k))) : {};
    }
    catch {
        return {};
    } };
    const writeDrafts = d => { try {
        storage?.setItem(DRAFTS, JSON.stringify(d));
    }
    catch { /* private mode: the drafts live in this page */ } };
    /**
     * The source an address is read through and its path there: the source whose address holds it most closely (the
     * user level's own door before the home drive's), else a paired host's drive. null when nothing here reaches it.
     */
    function locate(addr) {
        let best = null;
        for (const s of sources())
            if (s?.id && inside(addr, s.id) && (!best || s.id.length > best.id.length))
                best = s;
        if (!best) {
            const p = peer(parseAddress(addr).drive);
            if (p)
                best = p;
        }
        if (!best)
            return null;
        const root = parseAddress(best.id), at = parseAddress(addr);
        return { source: best, path: root.path ? at.path.slice(root.path.length).replace(/^\//, '') : at.path };
    }
    /** Where a pane is: its drive (the home drive when it names none, or one this page no longer has), folder and its address. */
    function placeOf(pane) {
        const d = (pane?.source && isAddress(pane.source) && locate(pane.source)?.source) || sources().find(s => s.id === home());
        let cwd = '';
        try {
            cwd = cleanPath(pane?.cwd ?? '');
        }
        catch { /* a hand-edited layout: the drive's root */ }
        return { drive: d ?? null, cwd, folder: d ? address(d.id, cwd) : null };
    }
    /** The files of `kind` one folder holds (sync: undefined while it is read). */
    function catalog(folder, kind) {
        const key = `${kind}|${folder}`;
        let f = folders.get(key);
        if (!f) {
            f = { value: undefined };
            f.promise = listed(folder, kind).then(list => {
                f.value = list;
                arrived();
                return f.value;
            });
            folders.set(key, f);
        }
        return f.value;
    }
    /** The addresses of the `kind` files one folder holds, as its drive lists them now. */
    async function listed(folder, kind) {
        const c = CATALOGS[kind], loc = locate(folder);
        if (!loc)
            return [];
        const dir = joinPath(loc.path, c.dir), paths = await walk(loc.source, dir, 2000).catch(() => []);
        return paths.filter(p => p.startsWith(dir + '/') && p.slice(dir.length + 1).split('/').length === (c.ext ? 1 : 2) && catalogFile(kind, p.split('/').pop())).sort().map(p => address(loc.source.id, p));
    }
    /**
     * The session loop over a document in code at `addr` (one per address until it is forgotten). `background`: a file
     * only a list shows, run in the sandbox's background queue (code/client.ts `background`).
     */
    function codeEntry(addr, background = false) {
        const coded_ = background ? codedBackground : coded;
        let c = coded_.get(addr);
        if (!c) {
            c = (async () => {
                const loc = locate(addr);
                if (!loc)
                    throw Error(l10n('workbench.ui.addr-no-drive-here-reaches-it', '{addr}: no drive here reaches it', { addr }));
                if (!code)
                    throw Error(l10n('workbench.ui.addr-is-code-and-this-page-cannot-run-it', '{addr} is code, and this page cannot run code', { addr }));
                // The file is asked for beside the code sandbox's module: on a slow line they arrive together.
                let first = loc.source.read(loc.path);
                first.catch(() => { });
                const m = await code(), e = { version: null, readError: null, expect: null, error: null, refused: null, problem: null };
                e.session = m.documentSession(loc.path, {
                    // A file that is not there reads as empty (its first edit writes it, naming no version it replaces).
                    read: async () => {
                        e.readError = null;
                        const asked = first ?? loc.source.read(loc.path);
                        first = null;
                        const r = await asked.catch(err => { e.readError = err; return null; });
                        e.version = r?.version ?? null;
                        return r ? decode(r.bytes) : null;
                    },
                    // An import stays in the document's drive. One that is not there is kept too: its arrival is a change.
                    importText: async (path) => {
                        if (path.startsWith('..'))
                            return null;
                        const seen = imported.get(addr) ?? imported.set(addr, new Map()).get(addr), at = address(loc.source.id, path);
                        seen.set(at, null);
                        const r = await readImport(at, loc, path);
                        seen.set(at, r?.version ?? null);
                        return r ? r.text : null;
                    },
                    write: async (text) => {
                        if (!loc.source.write)
                            throw Error(l10n('workbench.ui.addr-cannot-be-written-here', '{addr} cannot be written here', { addr }));
                        try {
                            e.version = (await loc.source.write(loc.path, new TextEncoder().encode(text), { expect: e.expect }))?.version ?? null;
                            e.expect = e.version;
                        }
                        catch (err) {
                            // The source's own error (a version conflict) reaches the caller as it was thrown.
                            e.error = err;
                            throw err;
                        }
                    },
                }, { shown: () => null, onRefused: reason => { e.refused = reason; }, onProblem: message => { e.problem = message; }, ...(background ? { run: input => m.runInWorker(input, { background: true }) } : {}) });
                return e;
            })();
            c.catch(() => coded_.delete(addr));
            coded_.set(addr, c);
        }
        return c;
    }
    /**
     * Write `doc` into the code at `addr` (`expect`: the version the edit was made on; absent, the version the session
     * read) → the new version. A refusal is thrown word for word (`refusal: true`), a failed write as the source threw it.
     */
    async function writeCode(addr, doc, expect = undefined) {
        const e = await codeEntry(addr);
        // The file as it is now (a save is rare; the code may have changed elsewhere since the pane read it): the edit
        // is written into that text, and a version it was not made on is the person's to resolve.
        await e.session.open();
        const why = e.session.refusal(doc);
        if (why)
            throw Object.assign(Error(why), { refusal: true });
        Object.assign(e, { expect: expect === undefined ? e.version : expect, error: null, refused: null, problem: null });
        e.session.write(doc);
        await e.session.settled();
        if (e.error)
            throw e.error;
        if (e.refused)
            throw Object.assign(Error(e.refused), { refusal: true });
        if (e.problem)
            throw Error(e.problem);
        return e.version;
    }
    /**
     * The document one file declares (sync: undefined while it is run; { empty } when it declares nothing yet; { error }
     * when it cannot be read or run). `parse` reads the declared document (a dashboard's own checks). `background`: a
     * file a list shows (`codeEntry`).
     */
    function json(addr, parse = doc => doc, background = false) {
        let f = files.get(addr);
        // A file a list asked for in the background that a pane or a unit now waits on is run again in an open lane: the
        // background lane holds the Library's every definition, and Factory C's machines waited 15 s behind them.
        if (!f || (f.background && !background && f.value === undefined)) {
            f = { value: undefined, background };
            f.promise = codeEntry(addr, background).then(async e => {
                const doc = await e.session.open();
                if (e.readError)
                    throw e.readError;
                return doc === null ? { empty: true, version: e.version } : { doc: parse(doc), version: e.version };
            })
                .catch(e => ({ error: e.message }))
                .then(v => { f.value = v; arrived(); return v; });
            files.set(addr, f);
        }
        return f.value;
    }
    /** What `folder` (an address) is called in a list: the user level, what ships, else its own name. */
    const labelOf = folder => folder === user() ? 'user' : folder === GLOBAL ? 'global' : nameOf(folder);
    /** What a pane's place offers (see the top). */
    function hereOf(pane) {
        if (typeof pane?.world === 'string' && isDesign({ address: pane.world }) && !shown.has(pane.world))
            showDesign(pane.world);
        const { folder } = placeOf(pane), key = `${folder}|${user()}`, kept = made.get(key);
        if (kept?.gen === gen)
            return kept.value;
        const value = makeHere(pane);
        made.set(key, { gen, value });
        return value;
    }
    function makeHere(pane) {
        const { drive, cwd, folder } = placeOf(pane);
        const path = searchPath(folder, { user: user() }), whole = kind => wanted.has(`${kind}|${folder}|${user()}`);
        let loading = !drive;
        const problems = [], drafts = readDrafts();
        const entries = kind => path.flatMap(f => { const list = catalog(f, kind); if (list === undefined)
            loading = true; return (list ?? []).map(a => ({ address: a, at: f, where: labelOf(f) })); });
        // `background`: what only a list shows (the definitions, dashboard templates and proposals on the path); the
        // worlds, and the definitions their units name, run at once.
        const read = (list, make, background = false) => list.flatMap(e => {
            const v = json(e.address, undefined, background);
            if (v === undefined) {
                loading = true;
                return [];
            }
            if (v.error || v.empty) {
                problems.push(`${e.address}: ${v.error ?? l10n('workbench.ui.declares-nothing-yet', 'Declares nothing yet')}`);
                return [];
            }
            try {
                return [{ ...make(v.doc, e.address), at: e.at, where: e.where, version: v.version }];
            }
            catch (err) {
                problems.push(`${e.address}: ${err.message}`);
                return [];
            }
        });
        const worldFiles = entries('worlds');
        // A draft of a world on this path replaces what its file says; a draft with no file yet shows at its folder.
        const onPath = new Set(path);
        for (const a of Object.keys(drafts))
            if (!worldFiles.some(e => e.address === a)) {
                const at = catalogFolderOf(a, 'worlds');
                if (at && onPath.has(at))
                    worldFiles.push({ address: a, at, where: labelOf(at), unsaved: true });
            }
        // A world in code whose file declares nothing yet (and that no draft fills): its pane asks what kind it is.
        const undeclared = worldFiles.filter(e => !drafts[e.address] && !e.unsaved && json(e.address)?.empty).map(e => ({ address: e.address, at: e.at, where: e.where, name: e.address.split('/').at(-2) }));
        const worlds = worldFiles.filter(e => !undeclared.some(u => u.address === e.address)).flatMap(e => {
            if (drafts[e.address])
                try {
                    return [{ ...readWorld(drafts[e.address], e.address), at: e.at, where: e.where, draft: true, ...(e.unsaved ? { unsaved: true } : { version: json(e.address)?.version ?? null }) }];
                }
                catch { /* a draft that no longer reads is dropped from view, not from storage */ }
            return e.unsaved ? [] : read([e], readWorld);
        });
        // The designs panes show, each in the folder that holds it: a world here when that folder is on the path. A
        // design that ships is on every path, as what ships is (a document anywhere may name its units by address).
        for (const a of shown) {
            const at = folderOfFile(a);
            if (!onPath.has(at) && !(isShipped(a) && onPath.has(GLOBAL)))
                continue;
            const v = design(a);
            if (v === undefined)
                loading = true;
            else if (v.error || v.empty)
                problems.push(`${a}: ${v.error ?? l10n('workbench.ui.declares-nothing-yet', 'Declares nothing yet')}`);
            else
                worlds.push({ ...v.design, ...(v.features > 0 ? { model: a.split('/').at(-1) } : {}), at, where: labelOf(at), version: v.version });
        }
        const defs = {};
        // The definitions the worlds' units name are asked for first, at once: the world view waits for them, and the
        // catalog's own request would put them in its background queue.
        for (const w of worlds)
            for (const u of w.units)
                json(u.deviceAddress);
        // The catalog is its listing; its files are read only for a pane that shows it whole (want).
        const deviceFiles = entries('devices');
        if (whole('devices'))
            for (const d of read(deviceFiles, readDevice, true))
                defs[d.address] = d;
        // What a world's units name that is not on the path (an absolute ref, a folder below): read by its address.
        for (const w of worlds)
            for (const u of w.units)
                if (!defs[u.deviceAddress]) {
                    const v = json(u.deviceAddress);
                    if (v === undefined)
                        loading = true;
                    else if (!v.error)
                        try {
                            defs[u.deviceAddress] = { ...readDevice(v.doc, u.deviceAddress), where: labelOf(catalogFolderOf(u.deviceAddress, 'devices') ?? u.deviceAddress), version: v.version };
                        }
                        catch (err) {
                            problems.push(`${u.deviceAddress}: ${err.message}`);
                        }
                }
        // Each unit's calibration (docs/formats.md § a unit's calibration), read by its address: what a servo-bus driver
        // of the unit applies (devices.js bind). One that does not read is kept as its error, so binding refuses it.
        const calibrations = {};
        for (const w of worlds)
            for (const u of w.units)
                if (u.calibrationAddress && !(u.calibrationAddress in calibrations)) {
                    const v = json(u.calibrationAddress);
                    if (v === undefined)
                        loading = true;
                    else
                        calibrations[u.calibrationAddress] = v.error ? { error: v.error } : v.empty ? { error: l10n('workbench.ui.declares-nothing-yet', 'Declares nothing yet') } : { doc: v.doc };
                }
        const dashboards = {}, dashboardFiles = entries('dashboards'), allDashboards = whole('dashboards');
        for (const e of dashboardFiles) {
            // A template no pane asked for is not read: it is in `dashboardFiles` by its address.
            if (!allDashboards && !files.has(e.address))
                continue;
            const v = json(e.address, validateDashboard, true);
            if (v === undefined)
                loading = true;
            else if (v.error || v.empty)
                problems.push(`${e.address}: ${v.error ?? l10n('workbench.ui.declares-nothing-yet', 'Declares nothing yet')}`);
            else
                dashboards[e.address] = { id: dashboardId(e.address), address: e.address, at: e.at, where: e.where, name: v.doc.name, description: v.doc.description ?? null, dashboard: v.doc };
        }
        // The proposals here (docs/suggestions.md § proposals): tasks in code, as they declare themselves; the new tab
        // offers those still `proposed` and not past `expires`.
        const proposals = read(entries('proposals'), (doc, addr) => ({ address: addr, doc }), true);
        const set = { worlds };
        let problem = null;
        try {
            validateWorldSet(set);
        }
        catch (err) {
            problem = err.message;
        }
        return { key: folder ?? 'none', folder, drive, cwd, path, set, worlds, undeclared, defs, deviceFiles: deviceFiles.map(e => e.address), calibrations, dashboards, dashboardFiles, proposals, problems, problem, loading };
    }
    /** A pane shows the whole `kind` catalog of its place ('devices', 'dashboards'): its files are read from now on. */
    function want(pane, kind) {
        const { folder } = placeOf(pane), key = `${kind}|${folder}|${user()}`;
        if (folder && !wanted.has(key)) {
            wanted.add(key);
            gen++;
        }
    }
    /**
     * The template named by `ref` along a pane's path: its address, else the nearest whose file name
     * (`<name>.dashboard.tsx`) is `ref`. Only that file is read. → Promise of the template as `hereOf` lists it, or null.
     */
    async function dashboardNamed(pane, ref) {
        for (let i = 0; i < 6; i++) {
            const h = hereOf(pane), e = h.dashboardFiles.find(x => x.address === ref) ?? h.dashboardFiles.find(x => dashboardId(x.address) === ref);
            if (e) {
                json(e.address, validateDashboard);
                await files.get(e.address)?.promise;
                return hereOf(pane).dashboards[e.address] ?? null;
            }
            if (!h.loading)
                return null;
            await Promise.all([...folders.values()].map(f => f.promise));
        }
        return null;
    }
    /** Promise of a pane's place once everything on its path is read. */
    async function ready(pane) {
        for (let i = 0; i < 6; i++) {
            const h = hereOf(pane);
            if (!h.loading)
                return h;
            await Promise.all([...folders.values(), ...files.values(), ...designs.values()].map(f => f.promise));
        }
        return hereOf(pane);
    }
    /** Read again what is at or under `addr`, and the folders at or above it whose lists may hold it. */
    function forget(addr) {
        dropImports(addr);
        for (const [k, f] of [...folders]) {
            const folder = k.slice(k.indexOf('|') + 1);
            if (inside(folder, addr) || inside(addr, folder))
                folders.delete(k);
            void f;
        }
        const importers = [...imported].filter(([, seen]) => [...seen.keys()].some(a => inside(a, addr))).map(([a]) => a);
        for (const a of [addr, ...importers])
            for (const map of [files, coded, codedBackground, imported, designs, atInputs])
                for (const k of [...map.keys()])
                    if (inside(k, a) || k.startsWith(`${a}?inputs=`))
                        map.delete(k);
        gen++;
        for (const a of [addr, ...importers])
            forgot(a);
    }
    /** The files the documents read here import, by address. */
    const imports = () => [...new Set([...imported.values()].flatMap(seen => [...seen.keys()]))];
    /** Whether a file `doc` imported has another version now. */
    async function importChanged(doc) {
        for (const [a, version] of imported.get(doc) ?? []) {
            const loc = locate(a);
            if (loc && (await loc.source.read(loc.path).then(r => r.version ?? null, () => null)) !== version) {
                dropImports(a);
                return true;
            }
        }
        return false;
    }
    /**
     * Check the `kind` files of a pane's place against their drives: each folder of its search path is listed again,
     * and each file read here is asked for its version. A folder whose list or files differ is forgotten, to be read
     * again; what is the same stays. → whether anything differed (the caller then draws again: `changed()` is for
     * what a draw waits on). For what another program may have written while nothing here watched the folder (an
     * agent's proposal, a review in another pane).
     */
    async function recheck(pane, kind) {
        const { folder } = placeOf(pane);
        let differed = false;
        if (!folder)
            return differed;
        for (const f of searchPath(folder, { user: user() })) {
            const key = `${kind}|${f}`, had = folders.get(key);
            if (had?.value === undefined)
                continue; // not read yet, or being read now: it will be current
            const now = await listed(f, kind);
            let same = now.join('\n') === had.value.join('\n');
            for (const a of same ? now : []) {
                const kept = files.get(a)?.value, loc = kept && locate(a);
                if ((loc && (await loc.source.read(loc.path).then(r => r.version ?? null, () => null)) !== (kept.version ?? null)) || await importChanged(a)) {
                    same = false;
                    break;
                }
            }
            if (same || folders.get(key) !== had)
                continue;
            const dir = address(f, CATALOGS[kind].dir);
            folders.delete(key);
            dropImports(dir);
            for (const map of [files, coded, imported])
                for (const a of [...map.keys()])
                    if (inside(a, dir))
                        map.delete(a);
            forgot(dir);
            gen++;
            differed = true;
        }
        return differed;
    }
    function reset() { folders.clear(); files.clear(); coded.clear(); codedBackground.clear(); imported.clear(); importReads.clear(); designs.clear(); gen++; }
    /**
     * A design by address (sync: undefined while its code runs; { empty } when it declares nothing yet; { error } when it
     * cannot be read, run or read as a design, with `unread` when the file itself could not be read; else { design, run, features, version }: the design with its address as
     * its id, what its code declared, and how many features its document makes).
     */
    function design(addr) {
        let f = designs.get(addr);
        if (!f) {
            f = { value: undefined };
            f.promise = (async () => {
                const loc = locate(addr);
                if (!loc)
                    throw Error(l10n('workbench.ui.addr-no-drive-here-reaches-it', '{addr}: no drive here reaches it', { addr }));
                if (!code)
                    throw Error(l10n('workbench.ui.addr-is-code-and-this-page-cannot-run-it', '{addr} is code, and this page cannot run code', { addr }));
                // A file that could not be read is `unread`: a link to it says so (a design whose code fails opens in its editor).
                // The file is asked for beside the code sandbox's module: on a slow line they arrive together.
                const reading = loc.source.read(loc.path).catch(e => { throw Object.assign(e instanceof Error ? e : Error(String(e)), { unread: true }); });
                reading.catch(() => { });
                const m = await code(), r = await reading, version = r.version ?? null;
                const run = await m.runDesign(loc.path, decode(r.bytes), undefined, async (p) => { const got = await loc.source.read(p).catch(() => null); return got ? decode(got.bytes) : null; });
                return run ? { design: { ...readDesign(run.graph, addr), id: addr }, run, features: m.designFeatures(run.graph), version } : { empty: true, version };
            })().catch(e => ({ error: e.message, ...(e.unread ? { unread: true } : {}) })).then(v => { f.value = v; arrived(); return v; });
            designs.set(addr, f);
        }
        return f.value;
    }
    /** A design by address, once its code has run (`design`'s answer). */
    async function designAt(addr) {
        design(addr);
        return designs.get(addr).promise;
    }
    /** Show the design at `addr` as a world wherever its folder is on a pane's path. */
    function showDesign(addr) {
        shown.add(addr);
        gen++;
    }
    /**
     * Write `next` (the design at `addr` as read, its units or its scene edited) into its code: the file as it is now
     * is run again, and each unit and the scene are written over it as the smallest change → the new version. A refusal
     * is thrown word for word (`refusal: true`).
     */
    async function writeDesign(addr, next) {
        const loc = locate(addr);
        if (!loc?.source.write)
            throw Error(l10n('workbench.ui.addr-cannot-be-written-here', '{addr} cannot be written here', { addr }));
        designs.delete(addr);
        const now = await designAt(addr);
        if (now.error || now.empty)
            throw Error(now.error ?? l10n('workbench.ui.declares-nothing-yet', 'Declares nothing yet'));
        const w = (await code()).writeDesign(now.run, { placements: placementsOf(next), ...(next.scene !== undefined ? { scene: next.scene } : {}) });
        if (w.kind !== 'ok')
            throw Object.assign(Error(w.reason), { refusal: true });
        const version = (await loc.source.write(loc.path, new TextEncoder().encode(w.text), { expect: now.version }))?.version ?? null;
        forget(addr);
        return version;
    }
    /** An edit of a world: kept as this browser's draft of the file at its address until it is saved. */
    function setDraft(world) {
        const d = readDrafts();
        d[world.address] = JSON.parse(exportWorld(world));
        writeDrafts(d);
        gen++;
    }
    function dropDraft(addr) {
        const d = readDrafts();
        delete d[addr];
        writeDrafts(d);
        gen++;
    }
    /** A device definition by address, read on demand (sync: undefined while it is read, null when it cannot be). */
    function device(addr) {
        const v = json(addr);
        if (v === undefined)
            return undefined;
        try {
            return v.error ? null : readDevice(v.doc, addr);
        }
        catch {
            return null;
        }
    }
    /**
     * A device definition by address, once it is read (null when it cannot be). With a unit's `inputs` it is run at
     * them (docs/formats.md § factories), each size read once and held to the definition's params.
     */
    async function deviceAt(addr, inputs = null) {
        if (inputs && Object.keys(inputs).length) {
            const key = deviceKey(addr, inputs);
            if (!atInputs.has(key))
                atInputs.set(key, (async () => {
                    const loc = locate(addr);
                    if (!loc || !code)
                        return null;
                    const m = await code(), r = await loc.source.read(loc.path);
                    const d = await m.declaredAtInputs(loc.path, decode(r.bytes), inputs, async path => { if (path.startsWith('..')) return null; const x = await loc.source.read(path).catch(() => null); return x ? decode(x.bytes) : null; });
                    return d.doc ? definitionAt(readDevice(d.doc, addr), addr, inputs) : null;
                })().catch(() => null));
            return atInputs.get(key);
        }
        // A read that failed is read again, twice, a second and then two apart: under load the code sandbox can fail a
        // definition once (2026-11-24: Factory C's and the G1 tasks' units stood as nothing for the page's whole life,
        // "does not read here", while the same files read a minute later), and a failure was kept for good.
        for (let attempt = 0; ; attempt++) {
            json(addr);
            await files.get(addr)?.promise;
            const failed = files.get(addr)?.value?.error;
            if (failed && attempt < 2) {
                console.warn(`[places] ${addr} did not read (${failed}); reading it again`);
                files.delete(addr);
                await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
                continue;
            }
            return device(addr) ?? null;
        }
    }
    /** A declared document by address, once it is read (`json`'s answer: { doc } | { empty } | { error }). */
    async function jsonAt(addr) {
        json(addr);
        await files.get(addr)?.promise;
        return json(addr);
    }
    /** A ref read in the file at `from`, as an address (null when it does not resolve). */
    const resolve = (from, ref) => { try {
        return resolveRef(from, ref);
    }
    catch {
        return null;
    } };
    return { placeOf, hereOf, want, dashboardNamed, ready, forget, recheck, imports, reset, setDraft, dropDraft, locate, device, deviceAt, labelOf, resolve, json, jsonAt, writeCode, design, designAt, showDesign, writeDesign };
}

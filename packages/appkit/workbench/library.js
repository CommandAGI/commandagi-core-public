/**
 * THE LIBRARY (docs/regions.md § the library): a left tab of folders whose files an editor takes. The folders are the
 * setting `library.folders` (packages/domain/world/library.js), merged from global (CommandAGI's asset folders) down
 * to the focused pane's folder; their files are what their drives list now. Nothing here is a catalog: a file is in
 * the library because it is in one of those folders.
 *
 * An editor mounts it with the endings it takes (`accepts`) and, optionally, `onInsert(address)` for Enter and a
 * double click, and `hide(address)` for a file it does not offer (the open document itself). A tile drags its file's address (LIBRARY_DRAG_TYPE); the editor's drop target writes a ref to it.
 *
 * An editor whose document places things that are not one file each (a world's units: the device definitions along
 * the pane's search path, a simulated computer of a system) gives them as `groups()` → [{ id, label, icon, items:
 * [{ key, name, title?, icon?, picture? (an address whose picture the tile shows), drag? ({ type: value }), run() }] }].
 * Each group is a tile before the folders; inside it a click (or Enter) runs an item and a drag carries `drag`. The
 * search finds them by name too. The mount's `refresh()` draws the groups again when what they hold changed.
 *
 * A group may hold groups (`groups: [...]`, shelves inside a group): it is browsed as a folder is, one level at a time.
 *
 * Every tile is the same size: a square picture and its name below, at most two lines. A picture is the one drawn of
 * the file elsewhere (a KiCad model's render), else the Drive's stored picture of a cloud file (drawn once by the
 * Drive's renderer, `source.pictureUrl`; a connector entry's is its source's own, read through the platform), else the
 * file's own drawn here (previews.js). A folder shows its source's picture of it, else up to four of its items'
 * pictures in one plate (a 2×2; one fills it, two and three share it): each file this editor takes and each folder in
 * its first items, by a picture that is not drawn here (a folder that has none gives its own first item's, one level
 * down), kept for this page a few minutes; a folder none of whose first items has such a picture shows the picture of
 * its first file this editor takes. Nothing is written to the folder (docs/libraries.md § folder pictures). Each is read
 * only when its tile is in view. Only the rows in view are in the page, so a folder of thousands of models scrolls as
 * one of ten.
 *
 * THE SEARCH is an index made once per folder of the library for this page (every file under it, from one listing
 * where its drive lists recursively: `source.files`), started when the library is first shown, and filtered in
 * memory on each keystroke. Nothing is fetched while a person types. A folder whose index is not ready yet adds its
 * files when it is. The time from the keystroke to the drawn results is kept on the library (`data-search-ms`).
 *
 * A folder that is a catalog of SimReady assets (docs/libraries.md § SimReady assets) shows its index, not its folders:
 * one tile for each asset, its picture the asset's render and its file the asset's root layer. The index comes from the
 * drive when it builds one (`source.catalogIndex(path)`: the platform's, from the Hugging Face Hub's tree in one call), else
 * from a walk of the folder. Each such tile says the asset's licence, read from its packaging file when the tile is in
 * view; a file whose licence is not one we can read is not offered (licences.js), and its tile says so.
 * A file of a public asset source (asset-sources.js: Sand3D) says the licence its source states for every file.
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { shownName } from './file-names.js';
import { l10n } from './i18n.js';
import { preview, previewFor } from './previews.js';
import { setting, settingsLayer, settingsOrder, personalLevel, updateSetting, onSettings } from './prefs.js';
import { walkEntries } from '../../runtime/adapters/files.js';
import { address, nameOf, parseAddress, within } from '../../domain/world/addresses.js';
import { LIBRARY_SETTING, LIBRARY_DRAG_TYPE, LIBRARY_DEVICE_TYPE, DEVICE_SHELVES, libraryFolders, setFolder, takes, pictureOf, picturesFolderOf } from '../../domain/world/library.js';
import { SIMREADY_PACKAGING, simreadyAttribution, simreadyIndex, licenceOfPackaging } from '../../domain/world/simready.js';
import { licenceTerms, licenceLabel, redistribution } from '../../domain/world/licences.js';
import { assetSourceLabel, assetSourceOf } from '../../domain/world/asset-sources.js';

/** INDEX_LIMIT: the most files a walk reads to index a catalog (the platform's own listing cap); SEARCH_LIMIT: the most
 *  files one folder of the library adds to the search (KiCad's symbols are about 22,000). */
const TILE_MIN = 84, GAP = 8, NAME_LINES = 34, SEARCH_LIMIT = 60000, INDEX_LIMIT = 20000;
/** A folder's plate: at most MOSAIC pictures, found among its first MOSAIC_PROBE items, kept MOSAIC_KEPT_MS. */
const MOSAIC = 4, MOSAIC_PROBE = 12, MOSAIC_KEPT_MS = 10 * 60 * 1000;
/**
 * How many folder levels a plate looks down for a picture. Four: a pack's own preview image is two levels below its
 * source (kenney/car-kit/Preview.png), and a SimReady package's four (standardbots--simready-core/standardbots_core/
 * core/preview/standardbots_core.png). Below the plate's own level a folder is looked down one path, one listing a level
 * (pictureDown).
 */
const MOSAIC_DEPTH = 4;
/** An image file: a picture of its folder as it is, never drawn here (a pack's Preview.png, a package's preview/). */
const IMAGE_FILE = /\.(png|jpe?g|webp|gif|avif)$/i;
/** A folder that holds a package's pictures (a SimReady package's `preview/`): taken first on the way down. */
const PREVIEW_FOLDER = /^(previews?|thumbnails?|images?|renders?)$/i;
const IMAGE_TYPE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };
/** How often and how long a tile asks the Drive again for a picture its renderer is drawing (ms). */
const DRAWING_RETRIES = [3000, 6000, 12000, 24000];
const themeNow = () => globalThis.document?.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
const later = ms => new Promise(r => setTimeout(r, ms));

/**
 * A connector entry's tile title (docs/libraries.md § licences, hands-off): its name, its licence and what it lets a
 * person do, its author, whom to credit, its source page, how it is placed, its address. A licence that forbids
 * passing the file on says it is read from its source; the designer keeps its terms.
 */
export function provenanceWords(name, p, at) {
    const terms = licenceTerms(p.licence);
    const credit = [p.author, p.credit].filter(Boolean).join(', ');
    const licence = terms ? licenceWords(terms, credit || p.credit || '') : p.licence
        ? l10n('workbench.ui.library-licence-as-stated', 'Licence: {licence} (its source\'s terms)', { licence: licenceLabel(p.licence) ?? p.licence })
        : l10n('workbench.ui.library-licence-not-stated', 'Its source states no licence');
    const r = redistribution(p.licence);
    return [
        name,
        licence,
        p.author ? l10n('workbench.ui.library-by-author', 'By {author}', { author: p.author }) : null,
        p.credit ? l10n('workbench.ui.library-credit', 'Credit: {credit}', { credit: p.credit }) : null,
        p.source ? l10n('workbench.ui.library-from-source', 'From {source}', { source: p.source }) : null,
        r.copy ? l10n('workbench.ui.library-placed-by-ref', 'Placed by its ref, never copied: its licence stays with it')
            : l10n('workbench.ui.library-by-reference-only', 'Listed by reference only: {why}; placed, it is read from its source', { why: r.why }),
        at,
    ].filter(Boolean).join('\n');
}

/** Whose a connector's entry is, on its picture: its own author(s) as its source names them (a Poly Haven asset's
 *  authors, an Objaverse object's), never only the source's name, which the tile's title gives as its credit. */
export function authorLine(author) {
    return h('span', { class: 'library-author', 'data-author': author, title: l10n('workbench.ui.library-by-author', 'By {author}', { author }) }, author);
}

/** What a licence lets a person do, in one line: the words a tile's title and a placement's toast say. */
export function licenceWords(terms, who) {
    const parts = [
        terms.commercial ? null : l10n('workbench.ui.licence-not-commercial', 'Not for commercial use'),
        terms.adapt ? null : l10n('workbench.ui.licence-no-changes', 'No changed versions'),
        terms.shareAlike ? l10n('workbench.ui.licence-share-alike', 'A changed version keeps this licence') : null,
        terms.attribution ? l10n('workbench.ui.licence-credit-who', 'Credit {who}', { who }) : null,
    ].filter(Boolean);
    return parts.length ? l10n('workbench.ui.licence-name-terms', '{name}: {terms}', { name: terms.name, terms: parts.join(', ') }) : terms.name;
}

const SHELF_WORDS = {
    production: () => l10n('workbench.ui.library-shelf-production', 'Factory: production and test'),
    handling: () => l10n('workbench.ui.library-shelf-handling', 'Factory: storage and handling'),
    computers: () => l10n('workbench.ui.library-shelf-computers', 'Computers and phones'),
    robots: () => l10n('workbench.ui.library-shelf-robots', 'Robots and vehicles'),
    machines: () => l10n('workbench.ui.library-shelf-machines', 'Machines that make things'),
    instruments: () => l10n('workbench.ui.library-shelf-instruments', 'Instruments'),
    cameras: () => l10n('workbench.ui.library-shelf-cameras', 'Cameras'),
    other: () => l10n('workbench.ui.library-shelf-other', 'Other devices'),
};
const SHELF_ICONS = { production: 'printer', handling: 'box', computers: 'laptop', robots: 'bot', machines: 'printer', instruments: 'chart', cameras: 'camera', other: 'cpu' };
/**
 * The library's devices group: the device definitions given (`{ address, name, title, shelf, model }`), on shelves read
 * from their channels (domain/world/library.js deviceShelf). `act(device)` → what its tile does: `{ drag, run }`.
 * A world places a unit of the definition; an editor of 3D models places the definition's model.
 */
export function deviceGroup(devices, act) {
    return {
        // A list not read yet (the group is closed: libraryDevices) gives its length as `count`.
        id: 'devices', label: l10n('workbench.ui.library-devices', 'Devices'), icon: 'cpu', items: [], ...(Number.isFinite(devices.count) ? { count: devices.count } : {}),
        groups: DEVICE_SHELVES.map(id => ({ id: `devices:${id}`, label: SHELF_WORDS[id](), icon: SHELF_ICONS[id], items: devices.filter(d => d.shelf === id).map(d => ({ key: d.address, name: d.name, title: d.title, picture: d.address, ...act(d) })) })),
    };
}

/**
 * `reach(address)` → { source, path } | null: the drive that reads an address (a home of another account is made when
 * first asked). `pickFolder()` → a folder's address, or null when cancelled. `devices(open)` → the device definitions the
 * focused pane offers (`{ address, name, title, shelf, model }`, model: the address of its 3D model or null): an editor
 * that takes 3D models and gives no groups of its own shows them as its devices group, each placed as its model.
 */
export function createLibrary({ reach, pickFolder, toast = () => { }, devices = () => [], sharedFolders = async () => [] }) {
    const mounted = new Set(); // each mount's refresh
    // The asset folders shared with the person (sharedAssetFolders), asked when a library is first shown; each mount
    // draws its folders again when they arrive.
    let shared = [], sharedAsked = null;
    const sharedChanged = new Set();
    const askShared = () => sharedAsked ??= Promise.resolve().then(sharedFolders).then(list => {
        shared = Array.isArray(list) ? list : [];
        for (const f of sharedChanged)
            f();
    }, () => { });
    const pictures = new Map(); // address → Promise of { url } | null
    /** A picture drawn of the file elsewhere, read as an image: its URL, or null when there is none. */
    function pictureElsewhere(file) {
        const at = pictureOf(file);
        if (!at)
            return Promise.resolve(null);
        if (!pictures.has(at))
            pictures.set(at, (async () => {
                const loc = reach(at);
                if (!loc)
                    return null;
                const r = await loc.source.read(loc.path).catch(() => null);
                return r ? { url: URL.createObjectURL(new Blob([r.bytes], { type: 'image/png' })) } : null;
            })());
        return pictures.get(at);
    }
    const stored = new Map(); // picture URL → Promise of { url } | null
    /**
     * The Drive's stored picture at `url` as an image URL, or null when the Drive has none for the file. While its
     * renderer draws it (404 `drawing`) it is asked for again a few times; a stale one is shown and asked for again.
     */
    function drivePicture(url) {
        if (!stored.has(url))
            stored.set(url, (async () => {
                for (const wait of [0, ...DRAWING_RETRIES]) {
                    if (wait)
                        await later(wait);
                    // A source's picture (the platform's public picture route) is kept a day by the browser; the Drive's is asked fresh.
                    const r = await fetch(url, { cache: /\/drive\/public\/picture\?/.test(url) ? 'default' : 'no-store' }).catch(() => null);
                    if (r?.ok && /^image\//.test(r.headers.get('content-type') ?? ''))
                        return { url: URL.createObjectURL(await r.blob()), stale: r.headers.get('x-commandagi-picture') === 'stale' };
                    const said = r ? await r.json().catch(() => null) : null;
                    // A busy platform (503, 429) or no answer is asked again, as a picture being drawn is: under load a
                    // folder's plate kept the folder icon for its ten minutes.
                    if (!said?.drawing && !(r === null || r.status === 503 || r.status === 429))
                        return null;
                }
                return null;
            })());
        return stored.get(url);
    }
    /** An image file as its own picture, read from its drive (the Drive keeps no picture of it yet). */
    function imageItself(at) {
        const key = `image:${at}`;
        if (!pictures.has(key))
            pictures.set(key, (async () => {
                const loc = reach(at);
                const r = loc ? await loc.source.read(loc.path).catch(() => null) : null;
                const ext = String(at).split('.').pop().toLowerCase();
                return r ? { url: URL.createObjectURL(new Blob([r.bytes], { type: IMAGE_TYPE[ext] ?? 'image/png' })) } : null;
            })());
        return pictures.get(key);
    }
    /** A picture of a file or folder that is not drawn here: drawn elsewhere, else the Drive's (or its source's), else null. */
    async function quickPicture(at) {
        const elsewhere = await pictureElsewhere(at);
        if (elsewhere)
            return elsewhere;
        const loc = reach(at), url = loc?.source.pictureUrl?.(loc.path, themeNow()) ?? null;
        return url ? drivePicture(url) : null;
    }
    /** The picture of a file: drawn elsewhere, else the Drive's, else its own drawn here. `onNewer` gets a newer one. */
    async function pictureFor(file, onNewer = () => { }) {
        const elsewhere = await pictureElsewhere(file);
        if (elsewhere)
            return elsewhere;
        const loc = reach(file), url = loc?.source.pictureUrl?.(loc.path, themeNow()) ?? null;
        if (url) {
            const got = await drivePicture(url);
            // A stale picture is shown while the Drive draws this version; the newer one replaces it when it is there.
            if (got?.stale)
                void later(DRAWING_RETRIES[1]).then(() => { stored.delete(url); return drivePicture(url); }).then(p => { if (p?.url && !p.stale)
                    onNewer(p); });
            return got;
        }
        const own = await Promise.resolve(preview(file, { width: 160, height: 160 })).catch(() => null);
        return own?.url ? own : null;
    }
    async function list(folder) {
        const loc = reach(folder);
        if (!loc)
            throw Error(l10n('workbench.ui.addr-no-drive-here-reaches-it', '{addr}: no drive here reaches it', { addr: folder }));
        const entries = await loc.source.list(loc.path);
        // A connector's entry names what it is (`title`: an object's name where its file is an id) and whose it is
        // (`provenance`: its licence, author, source and credit, docs/libraries.md § licences, hands-off).
        return entries.filter(e => !e.name.startsWith('.')).map(e => ({ name: e.title ?? (e.kind === 'directory' ? e.name : shownName(e.path)), kind: e.kind === 'directory' ? 'folder' : 'file', address: address(loc.source.id, e.path), ...(e.kind !== 'directory' ? { file: e.name } : {}), ...(e.provenance ? { provenance: e.provenance } : {}) }));
    }
    const trees = new Map(); // folder address → Promise of its files as tiles, each with `match` (what a search matches)
    /**
     * Every file under a folder of the library, made once for this page. `quick`: only from one listing (a drive that
     * lists recursively), else null, so showing the library never walks a drive a folder at a time; a search does.
     */
    function treeOf(folder, { quick = false } = {}) {
        if (trees.has(folder))
            return trees.get(folder);
        const loc = reach(folder);
        if (!loc)
            return Promise.resolve([]);
        const made = (async () => {
            // A catalog is searched by its index: a walk of a mount of 100,000 files is a request for every folder.
            const index = await indexAt(folder);
            const files = index ? indexItems(index) : await (async () => {
                const listed = typeof loc.source.files === 'function' ? await loc.source.files(loc.path).catch(() => null) : null;
                if (!listed && quick)
                    return null;
                // A folder whose drive does not answer is not read: said by the search, never an empty folder.
                if (!listed)
                    await loc.source.list(loc.path);
                const under = listed ? listed.filter(f => !loc.path || f.path.startsWith(loc.path + '/')).slice(0, SEARCH_LIMIT) : await walkEntries(loc.source, loc.path, SEARCH_LIMIT);
                return under.map(e => ({ name: e.path.split('/').pop(), kind: 'file', address: address(loc.source.id, e.path) }));
            })();
            // A search matches the file's path in the folder (`bolts/hex-head/iso-4017-m6.3d.tsx` for "bolt") and its title.
            const inFolder = a => parseAddress(a).path.slice(loc.path.length).replace(/^\//, '');
            return files?.map(f => ({ ...f, match: `${inFolder(f.address)} ${f.name} ${f.title ?? ''}`.toLowerCase() })) ?? null;
        })().catch(() => null);
        trees.set(folder, made);
        // A quick index that was not made (or failed) is made by the search that asks for it.
        void made.then(t => { if (!t && trees.get(folder) === made)
            trees.delete(folder); });
        return made;
    }
    const indexes = new Map(); // folder address → Promise of its index, or null
    /** The index of `folder` when it is a SimReady catalog: the drive's own (`catalogIndex`), else a walk when it, or its first folder, holds a packaging file. Null otherwise. */
    function indexAt(folder) {
        if (!indexes.has(folder))
            indexes.set(folder, (async () => {
                const loc = reach(folder);
                if (!loc)
                    return null;
                // A drive that indexes catalogs says so in one call (kept for a day on the platform); it is not asked to
                // list an asset's folder, which a remote mount may refuse for a moment (the Hub answers 502).
                if (typeof loc.source.catalogIndex === 'function') {
                    const index = await loc.source.catalogIndex(loc.path);
                    return index ? { ...index, drive: loc.source.id } : null;
                }
                const holds = entries => entries.some(e => e.kind !== 'directory' && e.name === SIMREADY_PACKAGING);
                const entries = await loc.source.list(loc.path);
                const first = entries.find(e => e.kind === 'directory' && !e.name.startsWith('.'));
                if (!holds(entries) && !(first && holds(await loc.source.list(first.path).catch(() => []))))
                    return null;
                const index = simreadyIndex(await walkEntries(loc.source, loc.path, INDEX_LIMIT), loc.path);
                return index ? { ...index, drive: loc.source.id } : null;
            })().catch(() => null));
        return indexes.get(folder);
    }
    /** An index's assets as file tiles: the root layer's address, the asset's name, its picture and its packaging file. */
    const indexItems = index => index.assets.map(a => ({ name: a.name, kind: 'file', file: a.root.split('/').pop(), address: address(index.drive, a.root), picture: a.picture ? address(index.drive, a.picture) : null, packaging: address(index.drive, a.packaging), attribution: simreadyAttribution(address(index.drive, a.root)) }));
    const licences = new Map(); // packaging address → Promise of { id, terms }
    /** The licence an asset's packaging file states, and its terms (null when nothing here can say what it allows). */
    function licenceOf(item) {
        if (!licences.has(item.packaging))
            licences.set(item.packaging, (async () => {
                const loc = reach(item.packaging), r = loc ? await loc.source.read(loc.path).catch(() => null) : null;
                const id = r ? licenceOfPackaging(new Uint8Array(r.bytes)) : null;
                return { id, terms: licenceTerms(id) };
            })());
        return licences.get(item.packaging);
    }
    const folders = () => libraryFolders(setting(LIBRARY_SETTING), shared);
    async function show(folder, on) {
        const level = personalLevel(), own = settingsLayer(level)[LIBRARY_SETTING];
        // A shared asset folder is shown by no level: taking it out writes false, as for a folder a broader level names.
        const broader = shared.includes(folder) || settingsOrder().some(r => r !== level && settingsLayer(r)[LIBRARY_SETTING]?.[folder] === true);
        await updateSetting(level, LIBRARY_SETTING, setFolder(own, folder, on, broader));
    }

    /** Draw the library into `el` for an editor that takes `accepts` (endings with the dot). → a function that stops it. */
    function mount(el, { accepts = [], onInsert = null, hide = () => false, groups = null } = {}) {
        // An editor of 3D models places a device's model (`<externalPart>` of it): its devices group, before the folders.
        // A definition with no 3D model drags the definition, which the editor refuses by name. Each also carries its
        // definition's address (LIBRARY_DEVICE_TYPE): the editor reads what the device is (a person is placed as one).
        if (!groups && takes(accepts, 'model.glb'))
            groups = ({ open }) => [deviceGroup(devices(open), d => ({ drag: { [LIBRARY_DRAG_TYPE]: d.model ?? d.address, [LIBRARY_DEVICE_TYPE]: d.address, 'text/plain': d.model ?? d.address }, run: () => onInsert?.(d.model ?? d.address, { device: d.address }) }))];
        groups ??= () => [];
        // `group`: the path of group ids open now (a group may hold groups), empty at the top or in a folder.
        let at = null, group = [], query = '', items = [], seq = 0, stopped = false, asked = 0, started = false;
        // `open`: the devices group or a search is shown, so its definitions are read (a closed group is its count:
        // the catalog of definitions is 834 files, which a cold page must not read before what a link opens).
        const groupsNow = () => { try {
            return groups({ open: group[0] === 'devices' || !!query }) ?? [];
        }
        catch {
            return [];
        } };
        /** The group at a path of ids, or null. */
        const groupAt = (path, gs = groupsNow()) => { let g = null, level = gs; for (const id of path) {
            g = level.find(x => x.id === id) ?? null;
            if (!g)
                return null;
            level = g.groups ?? [];
        } return g; };
        /** Every item of a group and of the groups in it, each with the group it is in. */
        const allIn = g => [...(g.items ?? []).map(it => [g, it]), ...(g.groups ?? []).flatMap(allIn)];
        const countIn = g => g.count ?? allIn(g).length;
        const entryOf = (g, it) => ({ ...it, kind: 'entry', group: g.id, icon: it.icon ?? g.icon, match: `${it.name} ${it.title ?? ''}`.toLowerCase() });
        const groupTile = (g, path) => ({ name: g.label, kind: 'group', group: g.id, path, icon: g.icon, count: countIn(g) });
        const groupSignature = () => JSON.stringify(groupsNow().map(function sig(g) { return [g.id, g.label, (g.items ?? []).map(i => i.key ?? i.name), (g.groups ?? []).map(sig)]; }));
        const input = h('input', { class: 'search library-search', type: 'search', placeholder: l10n('workbench.ui.search-the-library', 'Search the library'), 'aria-label': l10n('workbench.ui.search-the-library', 'Search the library') });
        const add = button(icon('plus', 14), () => void addFolder(), { class: 'quiet library-add', title: l10n('workbench.ui.add-a-folder-to-the-library', 'Add a folder to the library'), 'aria-label': l10n('workbench.ui.add-a-folder-to-the-library', 'Add a folder to the library') });
        const crumbs = h('nav', { class: 'library-crumbs', 'aria-label': l10n('workbench.ui.where-in-the-library', 'Where in the library') });
        const space = h('div', { class: 'library-space', role: 'list' }), scroll = h('div', { class: 'library-scroll' }, space), note = h('div', { class: 'library-note muted', role: 'status' });
        const root = h('div', { class: 'library' }, h('div', { class: 'library-bar' }, input, add), crumbs, note, scroll);
        el.replaceChildren(root);
        let layout = { cols: 3, w: TILE_MIN, rowH: TILE_MIN + NAME_LINES };
        const nodes = new Map(); // index → tile
        // What this editor takes of each folder's index, filtered once (folder address → Promise of tiles).
        const taken = new Map();
        const takenOf = folder => {
            if (!taken.has(folder))
                taken.set(folder, (async () => {
                    let tree = await treeOf(folder);
                    if (!tree)
                        tree = await treeOf(folder);
                    if (!tree) {
                        // Not read (the drive did not answer): said by the search, and asked again by the next one.
                        taken.delete(folder);
                        return null;
                    }
                    return tree.filter(f => takes(accepts, f.file ?? f.name) && !hide(f.address));
                })());
            return taken.get(folder);
        };
        const unread = new Set(); // folders whose index could not be read for the search shown now
        /** The indexes this editor's search reads now, started when the library is shown (one listing each). */
        const ready = new Map(); // folder address → tiles, once its index is made
        const mosaics = new Map(); // folder address → { until, value: Promise of up to MOSAIC pictures } (mosaicOf)
        function prefetch() {
            for (const f of folders())
                void treeOf(f, { quick: true }).then(t => t ? takenOf(f) : null).then(tiles => {
                    if (!tiles || stopped)
                        return;
                    ready.set(f, tiles);
                    // A search waiting on this folder draws again with its files.
                    if (query)
                        void load();
                });
        }

        async function addFolder() {
            const picked = await pickFolder();
            if (!picked)
                return;
            try {
                await show(address(parseAddress(picked).drive, parseAddress(picked).path), true);
            }
            catch (e) {
                toast(e, true);
            }
        }
        const rootOf = a => folders().find(f => within(a, f)) ?? null;
        function drawCrumbs() {
            const top = button(l10n('workbench.ui.library', 'Library'), () => go(null), { class: 'quiet library-crumb' });
            const sep = () => h('span', { class: 'library-sep', 'aria-hidden': 'true' }, '›');
            if (group.length)
                return crumbs.replaceChildren(top, ...group.flatMap((id, i) => { const g = groupAt(group.slice(0, i + 1)); return g ? [sep(), button(g.label, () => openGroup(group.slice(0, i + 1)), { class: 'quiet library-crumb' })] : []; }));
            if (!at)
                return crumbs.replaceChildren(top);
            const r = rootOf(at) ?? at, rp = parseAddress(r), segs = parseAddress(at).path.slice(rp.path.length).split('/').filter(Boolean);
            const parts = [{ name: assetSourceLabel(r) ?? nameOf(r), a: r }, ...segs.map((s, i) => ({ name: s, a: address(rp.drive, [rp.path, ...segs.slice(0, i + 1)].filter(Boolean).join('/')) }))];
            crumbs.replaceChildren(top, ...parts.flatMap(p => [sep(), button(p.name, () => go(p.a), { class: 'quiet library-crumb', title: p.a })]));
        }
        function go(a) {
            at = a;
            group = [];
            scroll.scrollTop = 0;
            void load();
        }
        function openGroup(path) {
            at = null;
            group = path;
            scroll.scrollTop = 0;
            void load();
        }
        /**
         * What a search shows now, from what is in memory: the groups' items and every folder's index that is ready.
         * → { found, waiting }: waiting, the folders whose index is still being made.
         */
        function searched(q) {
            const gs = groupsNow(), inGroup = group.length ? groupAt(group, gs) : null;
            const own = at ? [] : (inGroup ? allIn(inGroup) : gs.flatMap(allIn)).map(([g, it]) => entryOf(g, it)).filter(it => it.match.includes(q));
            const roots = group.length ? [] : at ? [rootOf(at) ?? at] : folders();
            const files = [], waiting = [];
            for (const r of roots) {
                const tiles = ready.get(r);
                if (!tiles) {
                    if (!unread.has(r))
                        waiting.push(r);
                    continue;
                }
                for (const f of tiles)
                    if (f.match.includes(q) && (!at || within(f.address, at)))
                        files.push(f);
            }
            return { found: [...own, ...files], waiting };
        }
        async function load() {
            const mine = ++seq;
            drawCrumbs();
            note.textContent = '';
            let next, unplaceable = 0, searching = '';
            try {
                const gs = groupsNow();
                if (query) {
                    const { found, waiting } = searched(query.toLowerCase());
                    next = found;
                    if (waiting.length) {
                        searching = l10n('workbench.ui.library-searching-folders', 'Searching {count, plural, one {# folder} other {# folders}} more…', { count: waiting.length });
                        // A folder whose index is not made yet: made now (a walk where its drive lists one folder at a time).
                        for (const r of waiting)
                            void takenOf(r).then(tiles => { if (stopped)
                                return; if (tiles)
                                ready.set(r, tiles);
                            else
                                unread.add(r); if (query)
                                void load(); });
                    }
                    else if (unread.size)
                        searching = l10n('workbench.ui.library-folders-unread', '{count, plural, one {# folder} other {# folders}} could not be read, so {count, plural, one {it is} other {they are}} not searched', { count: unread.size });
                }
                else if (group.length) {
                    const g = groupAt(group, gs);
                    next = g ? [...(g.groups ?? []).filter(x => countIn(x)).map(x => groupTile(x, [...group, x.id])), ...(g.items ?? []).map(it => entryOf(g, it))] : [];
                }
                else if (!at)
                    next = [...gs.filter(g => countIn(g)).map(g => groupTile(g, [g.id])), ...folders().map(a => ({ name: assetSourceLabel(a) ?? nameOf(a), kind: 'folder', address: a, root: true }))];
                else {
                    note.textContent = l10n('workbench.ui.loading-ellipsis', 'Loading…');
                    const index = await indexAt(at);
                    if (index) {
                        next = indexItems(index).filter(f => takes(accepts, f.file) && !hide(f.address));
                        unplaceable = index.unplaceable?.length ?? 0;
                    }
                    else {
                        const entries = await list(at);
                        next = [...entries.filter(e => e.kind === 'folder'), ...entries.filter(e => e.kind === 'file' && takes(accepts, e.file ?? e.name) && !hide(e.address))];
                    }
                }
            }
            catch (e) {
                if (mine === seq) {
                    items = [];
                    paint(true);
                    note.textContent = String(e?.message ?? e);
                }
                return;
            }
            if (mine !== seq || stopped)
                return;
            items = next;
            note.textContent = searching || (items.length ? (unplaceable ? l10n('workbench.ui.library-assets-unplaceable', '{count, plural, one {# asset has} other {# assets have}} no root layer to place', { count: unplaceable }) : '') : query ? l10n('workbench.ui.no-file-here-matches', 'No file here matches') : at || group.length ? l10n('workbench.ui.nothing-here-this-editor-takes', 'Nothing here that this editor takes') : l10n('workbench.ui.no-folders-add-one-with', 'No folders: add one with +'));
            paint(true);
        }
        function measure() {
            const w = scroll.clientWidth || el.clientWidth || 260, cols = Math.max(2, Math.floor((w + GAP) / (TILE_MIN + GAP))), tile = (w - GAP * (cols - 1)) / cols;
            layout = { cols, w: tile, rowH: tile + NAME_LINES + GAP };
        }
        const image = url => h('img', { src: url, alt: '', loading: 'lazy', draggable: false });
        /** A folder's picture: its first file this editor takes, once the folder's index is made. */
        async function folderPicture(folder) {
            const r = rootOf(folder) ?? folder, tiles = ready.get(r) ?? await treeOf(r, { quick: true }).then(t => t ? takenOf(r) : null);
            const first = tiles?.find(f => within(f.address, folder));
            return first ? pictureFor(first.picture ?? first.address) : null;
        }
        /**
         * Up to MOSAIC pictures of a folder's items, in its order and each once: its files this editor takes and its
         * folders, each by a picture not drawn here; a folder with none of its own gives its first item's (`depth`
         * levels down). From one listing of the folder, asked four items at a time, kept MOSAIC_KEPT_MS.
         */
        function mosaicOf(folder, depth = MOSAIC_DEPTH - 1) {
            const held = mosaics.get(folder);
            if (held && held.until > Date.now())
                return held.value;
            const value = (async () => {
                // A folder whose pictures are kept elsewhere (KiCad's renders) is pictured from there.
                const renders = picturesFolderOf(folder);
                if (renders && renders !== folder)
                    return mosaicOf(renders, depth);
                // A listing that failed is not kept as "no pictures": the next draw of the tile asks again.
                const listed = await list(folder).catch(() => { mosaics.delete(folder); return []; });
                const image = e => e.kind === 'file' && IMAGE_FILE.test(e.file ?? e.name);
                // An image of the folder comes first (a pack's Preview.png), then its folders and the files this editor takes.
                const entries = [...listed.filter(image), ...listed.filter(e => !image(e) && (e.kind === 'folder' || (takes(accepts, e.file ?? e.name) && !hide(e.address))))].slice(0, MOSAIC_PROBE);
                const out = [], seen = new Set();
                for (let i = 0; i < entries.length && out.length < MOSAIC; i += MOSAIC) {
                    const got = await Promise.all(entries.slice(i, i + MOSAIC).map(async e => (await quickPicture(e.address).catch(() => null)) ?? (image(e) ? await imageItself(e.address).catch(() => null) : null) ?? (e.kind === 'folder' && depth > 0 ? await pictureDown(e.address, depth - 1) : null)));
                    for (const p of got)
                        if (p?.url && !seen.has(p.url) && out.length < MOSAIC) {
                            seen.add(p.url);
                            out.push(p);
                        }
                }
                return out;
            })();
            mosaics.set(folder, { until: Date.now() + MOSAIC_KEPT_MS, value });
            return value;
        }
        /**
         * One picture of a folder below a plate's own level, found along one path down: at each level one listing, its
         * images and the files this editor takes (four at most), then one folder (a preview folder first, else the first).
         * One listing a level, never one for every folder: a plate that listed every folder at every level asked the
         * platform for hundreds of listings and production's database refused them (2026-11-21).
         */
        async function pictureDown(folder, depth) {
            const listed = await list(folder).catch(() => []);
            const image = e => e.kind === 'file' && IMAGE_FILE.test(e.file ?? e.name);
            const files = [...listed.filter(image), ...listed.filter(e => e.kind === 'file' && !image(e) && takes(accepts, e.file ?? e.name) && !hide(e.address))].slice(0, MOSAIC);
            for (const p of await Promise.all(files.map(async e => (await quickPicture(e.address).catch(() => null)) ?? (image(e) ? await imageItself(e.address).catch(() => null) : null))))
                if (p?.url)
                    return p;
            const folders = listed.filter(e => e.kind === 'folder');
            const next = folders.find(e => PREVIEW_FOLDER.test(e.name)) ?? folders[0];
            if (!next)
                return null;
            return (await quickPicture(next.address).catch(() => null)) ?? (depth > 0 ? pictureDown(next.address, depth - 1) : null);
        }
        /** A folder's plate: its source's picture of it, else a mosaic of its items', else its first file's drawn here. */
        async function drawFolder(folder, plate, keep = [], tries = 0) {
            const own = await quickPicture(folder).catch(() => null);
            if (own?.url)
                return plate.replaceChildren(image(own.url), ...keep);
            const some = await mosaicOf(folder);
            if (some.length)
                return plate.replaceChildren(h('div', { class: 'library-mosaic', 'data-count': String(some.length) }, ...some.map(p => image(p.url))), ...keep);
            const failed = { listing: false };
            const first = await folderPicture(folder).catch(() => null) ?? await drawnPicture(folder, MOSAIC_DEPTH - 1, failed);
            if (first?.url)
                return plate.replaceChildren(image(first.url), ...keep);
            // A listing the platform did not give (busy) is asked again a few times, the plate still on the page.
            if ((failed.listing || !mosaics.has(folder)) && tries < DRAWING_RETRIES.length)
                void later(DRAWING_RETRIES[tries]).then(() => plate.isConnected && drawFolder(folder, plate, keep, tries + 1));
        }
        /**
         * The last way to a folder's picture: its first file that a preview draws, whatever this editor takes (a KiCad
         * symbol library in the 3D editor's Library), looked for MOSAIC_DEPTH levels down along the first folders.
         */
        async function drawnPicture(folder, depth = MOSAIC_DEPTH - 1, failed = { listing: false }) {
            const entries = (await list(folder).catch(() => { failed.listing = true; return []; })).slice(0, MOSAIC_PROBE);
            const file = entries.find(e => e.kind === 'file' && previewFor(e.address));
            if (file)
                return pictureFor(file.address).catch(() => null);
            // One path down, as pictureDown: one listing a level.
            const next = entries.find(e => e.kind === 'folder');
            return next && depth > 0 ? drawnPicture(next.address, depth - 1, failed) : null;
        }
        function tileOf(item, i) {
            const plate = h('div', { class: 'library-plate' }, icon(item.icon ?? (item.kind === 'folder' ? 'folder' : 'file'), 28), item.kind === 'group' ? h('span', { class: 'library-count' }, String(item.count)) : null);
            const drags = item.kind === 'file' || (item.kind === 'entry' && !!item.drag);
            const tile = h('div', { class: `library-tile ${item.kind}`, role: 'listitem', tabindex: '0', title: item.title ?? item.address ?? item.name, 'data-address': item.address ?? null, 'data-library-group': item.kind === 'group' ? item.group : null, 'data-library-entry': item.kind === 'entry' ? item.key ?? item.name : null, 'aria-label': item.name, draggable: drags ? 'true' : 'false' }, plate, h('div', { class: 'library-name' }, item.name));
            if (item.root)
                tile.append(button(icon('x', 12), e => { e.stopPropagation(); void show(item.address, false).catch(err => toast(err, true)); }, { class: 'quiet library-remove', title: l10n('workbench.ui.remove-from-the-library', 'Remove from the library'), 'aria-label': l10n('workbench.ui.remove-name-from-the-library', 'Remove {name} from the library', { name: item.name }) }));
            // An indexed asset is offered once its licence is read and known (`licence` holds it then).
            let licence = null;
            const notOffered = l => l10n('workbench.ui.library-not-offered', '{name}: its licence ({licence}) is not one we can read, so it is not offered', { name: item.name, licence: l.id ?? l10n('workbench.ui.licence-none-stated', 'None stated') });
            const refused = () => toast(licence ? notOffered(licence) : l10n('workbench.ui.library-licence-reading', '{name}: its licence is still being read', { name: item.name }), true);
            const open = () => { if (item.kind === 'folder')
                go(item.address);
            else if (item.kind === 'group')
                openGroup(item.path);
            else if (item.kind === 'entry')
                item.run?.();
            else if (item.packaging && !licence?.terms)
                refused();
            else
                onInsert?.(item.address); };
            tile.addEventListener(item.kind === 'file' ? 'dblclick' : 'click', open);
            tile.addEventListener('keydown', e => { if (e.key === 'Enter') {
                e.preventDefault();
                open();
            } });
            // A connector's folder (a Poly Haven asset, an Objaverse group) says whose it is, as its files do.
            const folderBy = item.kind === 'folder' && item.provenance?.author ? authorLine(item.provenance.author) : null;
            if (item.kind === 'folder' && item.provenance)
                tile.title = provenanceWords(item.name, item.provenance, item.address);
            if (folderBy)
                plate.append(folderBy);
            if (item.kind === 'folder')
                void drawFolder(item.address, plate, [folderBy].filter(Boolean));
            if (item.kind === 'entry') {
                if (item.drag)
                    tile.addEventListener('dragstart', e => {
                        for (const [type, value] of Object.entries(item.drag))
                            e.dataTransfer.setData(type, value);
                        e.dataTransfer.effectAllowed = 'copyLink';
                    });
                if (item.picture)
                    void pictureFor(item.picture).then(p => {
                        if (p?.url)
                            plate.replaceChildren(image(p.url));
                    });
            }
            if (item.kind === 'file') {
                tile.addEventListener('dragstart', e => {
                    if (item.packaging && !licence?.terms) {
                        e.preventDefault();
                        return refused();
                    }
                    e.dataTransfer.setData(LIBRARY_DRAG_TYPE, item.address);
                    e.dataTransfer.setData('text/plain', item.address);
                    e.dataTransfer.effectAllowed = 'copyLink';
                });
                // A file of a public asset source (asset-sources.js) has the licence its source states for every file; a
                // connector's entry carries its own (`provenance`), which the tile says with its author, credit and page.
                const given = item.packaging ? null : item.provenance ?? null;
                const source = item.packaging || given ? null : assetSourceOf(item.address), sourceTerms = source ? licenceTerms(source.licence) : null;
                const givenLabel = given?.licence ? licenceLabel(given.licence) : null;
                const badge = item.packaging ? h('span', { class: 'library-licence', 'data-licence': '' }, l10n('workbench.ui.licence-reading', 'Licence…'))
                    : sourceTerms ? h('span', { class: 'library-licence', 'data-licence': source.licence, 'data-offered': 'true' }, sourceTerms.name)
                        : givenLabel ? h('span', { class: 'library-licence', 'data-licence': given.licence, 'data-offered': 'true', 'data-copy': String(redistribution(given.licence).copy) }, givenLabel) : null;
                if (sourceTerms)
                    tile.title = [item.name, licenceWords(sourceTerms, source.credit), l10n('workbench.ui.library-placed-by-ref', 'Placed by its ref, never copied: its licence stays with it'), item.address].join('\n');
                else if (given)
                    tile.title = provenanceWords(item.name, given, item.address);
                const by = given?.author ? authorLine(given.author) : null;
                const draw = img => plate.replaceChildren(...[img, badge, by].filter(Boolean));
                if (badge || by)
                    draw(plate.firstChild);
                if (item.packaging) {
                    tile.draggable = false;
                    void licenceOf(item).then(l => {
                        licence = l;
                        badge.dataset.offered = String(!!l.terms);
                        badge.dataset.licence = l.id ?? '';
                        badge.textContent = l.terms ? l.terms.name : l10n('workbench.ui.licence-unknown', 'No known licence');
                        tile.title = [item.name, l.terms ? licenceWords(l.terms, item.attribution) : notOffered(l), l.terms ? l10n('workbench.ui.library-placed-by-ref', 'Placed by its ref, never copied: its licence stays with it') : null, item.address].filter(Boolean).join('\n');
                        tile.draggable = !!l.terms;
                    });
                }
                const drawn = p => { if (p?.url)
                    draw(image(p.url)); };
                void pictureFor(item.picture ?? item.address, drawn).then(drawn);
            }
            const r = Math.floor(i / layout.cols), c = i % layout.cols;
            Object.assign(tile.style, { left: `${c * (layout.w + GAP)}px`, top: `${r * layout.rowH}px`, width: `${layout.w}px`, height: `${layout.rowH - GAP}px` });
            return tile;
        }
        function paint(fresh = false) {
            if (fresh) {
                for (const n of nodes.values())
                    n.remove();
                nodes.clear();
                measure();
            }
            const rows = Math.ceil(items.length / layout.cols);
            space.style.height = `${rows * layout.rowH}px`;
            const first = Math.max(0, Math.floor(scroll.scrollTop / layout.rowH) - 2), last = Math.min(rows, Math.ceil((scroll.scrollTop + (scroll.clientHeight || 600)) / layout.rowH) + 2);
            const keep = new Set();
            for (let i = first * layout.cols; i < Math.min(items.length, last * layout.cols); i++) {
                keep.add(i);
                if (!nodes.has(i)) {
                    const t = tileOf(items[i], i);
                    nodes.set(i, t);
                    space.append(t);
                }
            }
            for (const [i, n] of nodes)
                if (!keep.has(i)) {
                    n.remove();
                    nodes.delete(i);
                }
        }
        let frame = 0;
        scroll.addEventListener('scroll', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => paint()); });
        const resized = new ResizeObserver(() => { const was = layout.cols, w = layout.w; measure(); if (layout.cols !== was || Math.abs(layout.w - w) > 1)
            paint(true); });
        resized.observe(scroll);
        // Each keystroke filters what is in memory and draws at once; the time to the drawn results is kept on the library.
        input.addEventListener('input', e => {
            const from = e.timeStamp || performance.now(), mine = ++asked;
            query = input.value.trim();
            // A folder that could not be read is asked again by the next search, not by each key of this one.
            if (!query)
                unread.clear();
            void load().then(() => requestAnimationFrame(() => setTimeout(() => { if (mine === asked && !stopped)
                root.dataset.searchMs = String(Math.round(performance.now() - from)); })));
        });
        // Settings change often (a theme, a focus move); the library draws again only when its folders did.
        let shown = folders().join('\n');
        const foldersMayHaveChanged = () => {
            const now = folders().join('\n');
            if (now === shown)
                return;
            shown = now;
            if (!started)
                return;
            prefetch();
            if (!group.length && (!at || !rootOf(at)))
                go(null);
        };
        const unwatchSettings = onSettings(foldersMayHaveChanged);
        sharedChanged.add(foldersMayHaveChanged);
        const unwatch = () => { unwatchSettings(); sharedChanged.delete(foldersMayHaveChanged); };
        let drawnGroups = groupSignature();
        /** What the groups hold changed (a world read its definitions): draw them again where they are shown. */
        function refresh() {
            const now = groupSignature();
            if (now === drawnGroups || stopped)
                return;
            drawnGroups = now;
            if (group.length && !groupAt(group))
                group = [];
            if (!at && started)
                void load();
        }
        // Read when first shown, not when mounted: an editor mounts its Library tab with itself, hidden, and the
        // folders' listings, indexes and pictures (about 74 requests for global's asset folders) then took the page's
        // connections to its host while the editor read its own files and started its code workers (the exocortex
        // helmet's dashboard, 2026-11-04: the helmet's run waited 3 s for its worker's script).
        const start = () => {
            if (started || stopped)
                return;
            started = true;
            seen?.disconnect();
            void load();
            prefetch();
            void askShared();
        };
        const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting))
            start(); }) : null;
        if (seen)
            seen.observe(el);
        else
            start();
        mounted.add(refresh);
        return Object.assign(() => { stopped = true; mounted.delete(refresh); unwatch(); resized.disconnect(); seen?.disconnect(); cancelAnimationFrame(frame); }, { refresh });
    }
    /** What the places offer changed (a folder's definitions were read): each mount draws its groups again if they did. */
    const refresh = () => { for (const r of mounted)
        r(); };
    return { mount, folders, refresh };
}

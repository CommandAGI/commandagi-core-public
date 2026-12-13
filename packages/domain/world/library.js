/**
 * The library (docs/regions.md § the library): folders whose files an editor takes by a dragged tile. The folders are
 * the setting `library.folders` (folder address → true or false, merged by entry across the levels), and the asset
 * folders shared with the person (sharedAssetFolders); what they hold is what their drives list. Pure: strings only.
 */
import { address, isAddress, parseAddress } from './addresses.js';
import { KICAD_LIBRARY_ADDRESS, KICAD_FOLDERS } from './kicad-refs.js';
import { PART_RENDERS_FOLDER, partRenderPath } from './part-models.js';

export const LIBRARY_SETTING = 'library.folders';
/** What a dragged tile carries: the file's address. A drop target reads it and writes a ref to the file. */
export const LIBRARY_DRAG_TYPE = 'application/x-commandagi-address';
/** What a dragged device's tile carries beside its model's address: its definition's address, which says what it is. */
export const LIBRARY_DEVICE_TYPE = 'application/x-commandagi-device';

const folderAddress = a => { try { return isAddress(a) ? address(parseAddress(a).drive, parseAddress(a).path) : null; } catch { return null; } };

/**
 * The folders the merged setting shows, in its order (each once, as a clean address), then each asset folder shared
 * with the person (`shared`: addresses, sharedAssetFolders) that the setting does not turn off (`false`).
 */
export function libraryFolders(value, shared = []) {
    const out = [], off = new Set();
    for (const [a, on] of Object.entries(value ?? {})) {
        const clean = folderAddress(a);
        if (clean && on === false)
            off.add(clean);
        if (clean && on === true && !out.includes(clean))
            out.push(clean);
    }
    for (const a of sharedAssetFolders(shared))
        if (!off.has(a) && !out.includes(a))
            out.push(a);
    return out;
}

/**
 * Of the folders of other homes shared with the person (addresses, `GET /drive/shared-folders`: to them, or to an
 * organisation they are a member of), the asset folders: `assets/` of a home or a folder in it. The library pins each,
 * so a folder kept for an organisation's members (CommandAGI's CAD corpora, `assets/cad-corpora`, for org-commandagi:
 * docs/cad-seed.md) is in their libraries and in no one else's. A shared calendar or mailbox is not an asset folder.
 */
export function sharedAssetFolders(shared) {
    const out = [];
    for (const a of shared ?? []) {
        const clean = folderAddress(a);
        if (!clean || out.includes(clean))
            continue;
        const { drive, path } = parseAddress(clean);
        if (drive.startsWith('cloud://home/') && (path === 'assets' || path.startsWith('assets/')))
            out.push(clean);
    }
    return out;
}

/**
 * The value one level writes to show `folder` (`on` true) or to stop showing it (`on` false). `own` is the level's
 * own value; `broader` whether another level shows the folder, so taking it out writes false there and only drops the
 * key when nothing else names it.
 */
export function setFolder(own, folder, on, broader = false) {
    const next = { ...(own ?? {}) };
    if (on)
        next[folder] = true;
    else if (broader)
        next[folder] = false;
    else
        delete next[folder];
    return next;
}

/** The endings an editor takes, as it declares them (`step`, `.stl`, `3d.tsx`), lowercase with the dot. */
export const endings = list => [...new Set((list ?? []).map(e => `.${String(e).toLowerCase().replace(/^\./, '')}`))];
/** Whether an editor that takes `accepts` (endings with the dot) takes the file `name`. */
export function takes(accepts, name) {
    const n = String(name ?? '').toLowerCase();
    return accepts.some(e => n.length > e.length && n.endsWith(e));
}

/**
 * The name a part placed from the library takes: the file's name without its ending, or for a device's converted model
 * (`devices/<id>/assets/model.glb`) or its definition the device's folder name.
 */
export function libraryPartName(file) {
    const parts = String(file ?? '').split('/'), name = parts.pop() ?? '';
    if (/^definition\.[a-z]+$/i.test(name) && parts.length)
        return parts.at(-1);
    if (parts.at(-1) === 'assets' && parts.length >= 2 && /^model(\.local)?\.glb$/i.test(name))
        return parts.at(-2);
    return name.replace(/\.3d\.(tsx|jsx|py|rs)$|\.[^.]+$/i, '');
}

/**
 * The folder that holds the pictures of a folder's files, drawn somewhere else, or null: a KiCad models folder's renders
 * are the same folder in the renders folder (renders exist for some models only, so a plate reads that folder for its
 * pictures instead of asking each model for its own).
 */
export function picturesFolderOf(folder) {
    const models = `${KICAD_LIBRARY_ADDRESS}/${KICAD_FOLDERS.model}`;
    if (typeof folder !== 'string' || (folder !== models && !folder.startsWith(`${models}/`)))
        return null;
    return address(parseAddress(KICAD_LIBRARY_ADDRESS).drive, `${PART_RENDERS_FOLDER}${folder.slice(models.length)}`);
}
/**
 * The picture of a file that is drawn somewhere else, or null. A KiCad model's picture is its render, at the model's
 * path in the renders folder of the same account (docs/part-renders.md).
 */
export function pictureOf(file) {
    const models = `${KICAD_LIBRARY_ADDRESS}/${KICAD_FOLDERS.model}/`;
    if (typeof file !== 'string' || !file.startsWith(models) || !/\.(step|stp)$/i.test(file))
        return null;
    return address(parseAddress(KICAD_LIBRARY_ADDRESS).drive, `${PART_RENDERS_FOLDER}/${partRenderPath(file.slice(models.length))}`);
}

/**
 * The shelf of a world's library that a device definition sits on, read from what its channels carry: a definition
 * is only its channels, so a shelf is a way to browse, never a device type. The first shelf that matches wins (a
 * phone has a camera, but it is a computer); a definition that matches none is on `other`.
 */
const SHELVES = [
    ['computers', ['computer-use', 'shell', 'cdp', 'hid-control']],
    ['robots', ['servo-bus', 'xarm-sdk', 'robot-ctrl', 'centaur-link', 'mavlink', 'mavlink-command', 'mavlink-param', 'drone-rc']],
    ['machines', ['gcode-chat', 'print-job', 'linuxcnc-rsh', 'pick-place-job', 'brother-ql-raster']],
    ['instruments', ['scpi', 'saleae-automation', 'eeg', 'bioshake', 'byonoy-absorbance', 'opentrons-run']],
    ['cameras', ['video']],
];
/**
 * A factory machine (a definition with `machine`, docs/factories.md § the machine contract) is on a factory shelf read
 * from what it does: what stores, carries, moves or ships goods (a task verb of HANDLING, or a machine that drives
 * itself, `dynamics.floating`) is on `handling`; every other one, which makes, joins, tests or holds work, on `production`.
 */
const HANDLING = new Set(['convey', 'sort', 'merge', 'divert', 'store', 'pick', 'put', 'pack', 'weigh', 'label', 'tape', 'carry', 'lift', 'haul', 'tow', 'drive', 'dock', 'load', 'unload', 'ship', 'receive', 'stack']);
export const DEVICE_SHELVES = ['production', 'handling', ...SHELVES.map(([id]) => id), 'other'];
export function deviceShelf(def) {
    if (def?.machine && typeof def.machine === 'object')
        return def.dynamics?.floating || (def.machine.tasks ?? []).some(t => HANDLING.has(t?.verb)) ? 'handling' : 'production';
    const channels = def?.channels ?? [], formats = new Set(channels.map(c => c.format));
    for (const [id, carries] of SHELVES)
        if (carries.some(f => formats.has(f)) || (id === 'robots' && (def?.links || channels.some(c => c.kinematics))))
            return id;
    return 'other';
}

/**
 * The workbench's writers on a drive: what the explorer and the file browser change, by the drive object both read
 * through (runtime/adapters/files.js). One of each, so a rule is written once:
 *
 *   a new file    never replaces one: a taken name gets "<stem> 2<ext>" … (`writeFreeIn`)
 *   a save        names the version it replaces; the drive refuses when the file is no longer that version
 *   a move        the drive's own rename where it has one (a host and a cloud home refuse a taken name). A drive
 *                 with none moves one file: it is written at its new path, where no file may be, before the original
 *                 goes at the version read, so a failure part way leaves the file where it was (`moveOn`)
 *   a folder      made empty (`makeFolder`), renamed, moved and deleted on a drive that says it does folders
 *                 (`source.folders`: its rename carries a folder with everything under it, as one act of the drive)
 *   a delete      goes to the drive's Trash (trash.js), never for good
 *
 * A drive's own refusals (a taken name, a version that changed, no permission) are thrown as they are. What a drive
 * cannot do is said by `driveCan`, so no surface offers it. `driveWrites` names files by address, for the file browser
 * (web-app-worker lib/addressDrive.ts calls nothing else).
 */
import { address } from '../../domain/world/addresses.js';
import { joinPath } from '../../domain/world/drives.js';
import { bareName } from '../../domain/world/home.js';
import { changedElsewhere } from '../../runtime/adapters/files.js';
import { moveToTrash, trashable } from './trash.js';
import { l10n } from './i18n.js';

/** What may change on `source`: a new file or a save; a file moved or renamed; a file to the Trash; the same for folders, and an empty one made. */
export function driveCan(source) {
    const write = typeof source?.write === 'function', renames = typeof source?.rename === 'function';
    return { write, move: write && (renames || typeof source?.remove === 'function'), remove: write && trashable(source), folders: write && renames && source.folders === true && typeof source.makeFolder === 'function' };
}
/** Write `bytes` as `name` in `folder` of `drive`, under a free name when that one is taken. → the path written. */
export async function writeFreeIn(drive, folder, name, bytes) {
    const stem = bareName(name), ext = name.slice(stem.length);
    for (let n = 1; n < 100; n++) {
        const to = joinPath(folder, n === 1 ? name : `${stem} ${n}${ext}`);
        try {
            await drive.write(to, bytes, { expect: null });
        }
        catch (e) {
            if (changedElsewhere(e))
                continue;
            throw e;
        }
        return to;
    }
    throw Error(l10n('workbench.ui.no-free-name-for-name', 'No free name for {name} in this folder', { name }));
}
/** Move one file, or on a drive that does folders one folder (`directory`), to another path of its drive. */
export async function moveOn(source, from, to, { directory = false } = {}) {
    if (directory && !driveCan(source).folders)
        throw Object.assign(Error(l10n('workbench.ui.drive-does-not-move-this', '{name} does not move this', { name: source.name ?? source.id })), { status: 405 });
    if (to === from || (directory && to.startsWith(`${from}/`)))
        throw Object.assign(Error(l10n('workbench.ui.a-folder-does-not-move-into-itself', 'A folder does not move into itself')), { status: 400 });
    if (typeof source.rename === 'function')
        return void await source.rename(from, to);
    if (typeof source.write !== 'function' || typeof source.remove !== 'function')
        throw Object.assign(Error(l10n('workbench.ui.drive-does-not-move-this', '{name} does not move this', { name: source.name ?? source.id })), { status: 405 });
    const file = await source.read(from), bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
    await source.write(to, bytes, { expect: null });
    await source.remove(from, file.version ? { expect: file.version } : {});
}
/**
 * The writers by address. `locate(address)` → `{ source, path }` or null (the shell's); `readOnly()` when this page
 * writes nothing (a share link); `moved(source, from, to)` and `wrote()` tell the shell what to follow and draw again;
 * `drives()` the page's drives, of which `drives()` here answers the ones a person may write to.
 */
export function driveWrites({ locate, readOnly = () => false, moved = () => { }, wrote = () => { }, drives = () => [] }) {
    const at = addr => {
        const hit = locate(addr);
        if (!hit)
            throw Object.assign(Error(l10n('workbench.ui.addr-no-drive-here-reaches-it', '{addr}: no drive here reaches it', { addr })), { status: 404 });
        return hit;
    };
    const taken = e => changedElsewhere(e) ? Object.assign(e, { status: 409 }) : e;
    return {
        can(addr) {
            const none = { write: false, move: false, remove: false, folders: false };
            return readOnly() ? none : driveCan(locate(addr)?.source);
        },
        /** The drives a move or a copy may go to: `{ address, name }` of each the person may write to. */
        drives() {
            return readOnly() ? [] : drives().filter(s => driveCan(s).write).map(s => ({ address: s.id, name: s.name ?? s.id }));
        },
        async create(folder, name, bytes) {
            const { source, path } = at(folder), to = await writeFreeIn(source, path, name, bytes);
            wrote();
            return address(source.id, to);
        },
        async save(addr, bytes, expect) {
            const { source, path } = at(addr);
            const version = expect ?? await source.read(path).then(r => r?.version ?? null, () => null);
            await source.write(path, bytes, { expect: version }).catch(e => { throw taken(e); });
            wrote();
        },
        /** An empty folder `name` in `folder`: refused where the name is taken. → its address. */
        async makeFolder(folder, name) {
            const { source, path } = at(folder), to = joinPath(path, name);
            if (!driveCan(source).folders)
                throw Object.assign(Error(l10n('workbench.ui.drive-does-not-move-this', '{name} does not move this', { name: source.name ?? source.id })), { status: 405 });
            await source.makeFolder(to);
            wrote();
            return address(source.id, to);
        },
        async move(from, to, directory = false) {
            const a = at(from), b = at(to);
            if (a.source !== b.source)
                throw Object.assign(Error(l10n('workbench.ui.move-stays-on-one-drive', 'A file moves within its drive')), { status: 400 });
            await moveOn(a.source, a.path, b.path, { directory }).catch(e => { throw taken(e); });
            moved(a.source, a.path, b.path);
            wrote();
        },
        async trash(addr) {
            const { source, path } = at(addr);
            await moveToTrash(source, path);
            wrote();
        }
    };
}

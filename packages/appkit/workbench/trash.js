/**
 * The Trash a delete in the workbench moves a file to: the plain folder `Trash/<when>/` at the root of the folder's
 * drive, holding each file at the path it had (`Trash/2026-09-30T05-40-12Z/notes.md`). One Trash for the whole drive:
 * the files app's delete, a calendar event's and a task's land in the same place, and the tasks app's Trash panel
 * lists them, restores a delete whole and empties it for good (`react/apps/task-server.js`; docs/formats.md § the
 * Trash). Pure apart from the source it moves files through.
 */
import { TRASH_DIR, trashStamp, inTrash } from './react/apps/task-files.js';
import { l10n } from './i18n.js';

/**
 * Whether `source` can move a file into its Trash: it renames one, or it writes and removes one (the bytes are copied
 * first, then the original goes).
 */
export const trashable = source => typeof source?.rename === 'function' || (typeof source?.write === 'function' && typeof source?.remove === 'function');

/**
 * The folder a delete goes to now: `Trash/<when>`, then ` 2`, ` 3`… for a second delete in the same second, so two
 * deletes never share a folder (restoring one group would then bring back another's files).
 */
async function freeGroup(source, now) {
    const taken = new Set((await source.list(TRASH_DIR).catch(() => [])).map(e => String(e.path ?? e.name ?? '').split('/')[1]).filter(Boolean));
    let when = trashStamp(now);
    for (let i = 2; taken.has(when); i++)
        when = `${trashStamp(now)} ${i}`;
    return `${TRASH_DIR}/${when}`;
}

/**
 * Move one file into the drive's Trash: → { from, to } (`to` is where the file is now). The bytes reach the Trash
 * before the original goes, so a source that fails part way has left the file where it was: a delete here never loses
 * bytes. Refused (throws) for a file already in the Trash, and for a source that cannot move one (`trashable`).
 */
export async function moveToTrash(source, path, { now = Date.now() } = {}) {
    if (!trashable(source))
        throw Error(`this folder cannot move files to its Trash: ${source?.name ?? 'it'} has no rename, write and remove`); // i18n-ignore: every caller offers the delete only where `trashable` holds
    if (!path)
        throw Error('a delete names a file'); // i18n-ignore: a programming error, never shown to a person
    if (inTrash(path))
        throw Error(l10n('workbench.ui.value-is-already-in-the-trash', '{path} is already in the Trash', { path }));
    const to = `${await freeGroup(source, now)}/${path}`;
    if (typeof source.rename === 'function')
        await source.rename(path, to);
    else {
        const file = await source.read(path);
        if (!file)
            throw Error(l10n('workbench.ui.value-does-not-exist', '{path} does not exist', { path }));
        const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
        await source.write(to, bytes, { expect: null });
        await source.remove(path, file.version ? { expect: file.version } : {});
    }
    return { from: path, to };
}

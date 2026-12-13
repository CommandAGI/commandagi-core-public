/**
 * THE ONE DRIVE READER: the files of one drive as tools and code files read them, by paths in the drive (a graph's
 * sources and a file's imports are relative to their file, and may climb to the drive's root, never above). It refuses
 * with a reason: a dotfile segment, a link that leads out of the drive or into a dot folder, and the user level wherever
 * the drive holds it. A file that is not there is null. A code file's import is whatever its author wrote, so each
 * reader handed to the sandbox is this one or `readableWithin` (./paths.mjs), which holds the same rule for a folder.
 *
 * `from`: the path of the file that asks, when it sits in a dot folder (a skill or a world at the user level). The
 * first folder below its last dot segment is its own (`.commandagi/skills`), so it keeps the files beside it; nothing
 * above that folder opens, and a link there stays inside it.
 */
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { address } from '../../domain/world/addresses.js';
import { hiddenSegments } from './paths.mjs';

const refusal = message => Object.assign(Error(message), { status: 403 });
const within = (dir, p) => p === dir || p.startsWith(dir + path.sep);
const absent = e => e.code === 'ENOENT' || e.code === 'EISDIR' || e.code === 'ENOTDIR';
/** The folder a file in a dot folder keeps, or null: a file directly in the dot folder keeps none. */
function ownFolder(from) {
    const parts = typeof from === 'string' ? from.split('/').slice(0, -1) : [], last = parts.findLastIndex(x => x.startsWith('.'));
    return last >= 0 && last + 1 < parts.length ? parts.slice(0, last + 2).join('/') : null;
}

/** `here`: anything with `locate`, `pathOf` and `user` (./mounts.mjs, ./here.mjs). */
export function driveReader(here, drive, { from } = {}) {
    const at = p => address(drive, p), own = ownFolder(from);
    const isOwn = p => own !== null && String(p).startsWith(`${own}/`);
    const abs = p => {
        if (hiddenSegments(isOwn(p) ? String(p).slice(own.length + 1) : String(p)))
            throw refusal(`${at(p)}: dotfiles are not read`);
        return here.pathOf(at(p));
    };
    /** The file's real path: where a link leads is held to the same rule as the path that was asked for. */
    const real = async p => {
        const file = abs(p), root = await realpath(here.locate(at(p)).root), r = await realpath(file);
        if (!within(root, r))
            throw refusal(`${at(p)} leads outside its drive`);
        const frame = isOwn(p) ? await realpath(here.pathOf(at(own))) : root;
        if (!within(frame, r) || hiddenSegments(path.relative(frame, r).split(path.sep).join('/')))
            throw refusal(`${at(p)} is a link to a private file: dotfiles are not read`);
        const level = isOwn(p) ? null : await realpath(here.user).catch(() => null);
        if (level && within(level, r) && !within(level, root))
            throw refusal(`${at(p)}: this host's own files are not read`);
        return r;
    };
    const whenThere = async read => { try {
        return await read();
    }
    catch (e) {
        if (absent(e))
            return null;
        throw e;
    } };
    return {
        at, abs, real,
        text: p => whenThere(async () => readFile(await real(p), 'utf8')),
        bytes: p => whenThere(async () => new Uint8Array(await readFile(await real(p)))),
    };
}

/** A person's local selection becomes plain files in their cloud home before a link is made (docs/shares.md). */
import { safeRelativePath } from './files.js';

export async function uploadShareFiles(source, target, paths, folder) {
    const root = safeRelativePath(folder);
    if (!root || !paths.length) throw Error('choose files and a new destination folder');
    const planned = paths.map(path => ({ path: safeRelativePath(path), to: `${root}/${safeRelativePath(path)}` }));
    for (const file of planned)
        if (await target.exists(file.to)) throw Error(`${file.to} already exists; choose another folder`);
    for (const file of planned) {
        const read = await source.read(file.path);
        // A source may leave large audio as an address for the player.
        const bytes = read.href ? await fetch(read.href).then(async r => {
            if (!r.ok) throw Error(`${file.path}: upload stopped (HTTP ${r.status})`);
            return r.arrayBuffer();
        }) : read.bytes;
        await target.write(file.to, bytes, { expect: null });
    }
    return planned.map(file => file.to);
}

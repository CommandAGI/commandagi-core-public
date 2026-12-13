import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
/**
 * A folder's files (without dotfiles and without what `skip` refuses): what a browser needs to list a folder it cannot
 * read itself. A folder that `skip` refuses is not walked: the user level holds the host's worktrees (a repository per
 * task, millions of files), and walking them held the shell's start for many minutes. `levels`: each folder's `.commandagi/settings.json` is listed too, a settings level of a folder that
 * cannot be listed any other way (an example's: docs/namespace.md § drives).
 */
const LEVEL_FILE = '.commandagi/settings.json';
export async function listFolder(dir, url, { skip = () => false, levels = false } = {}) {
    const out = [];
    async function walk(d) { for (const e of await readdir(d, { withFileTypes: true })) {
        if (levels && e.name === '.commandagi' && e.isDirectory()) {
            const f = path.join(d, LEVEL_FILE), s = await stat(f).catch(() => null), relative = path.relative(dir, f).split(path.sep).join('/');
            if (s?.isFile())
                out.push({ path: relative, url: url + relative, size: s.size });
            continue;
        }
        if (e.name.startsWith('.'))
            continue;
        const f = path.join(d, e.name), relative = path.relative(dir, f).split(path.sep).join('/');
        if (skip(relative))
            continue;
        if (e.isDirectory())
            await walk(f);
        else
            out.push({ path: relative, url: url + relative, size: (await stat(f)).size });
    } }
    await walk(dir);
    return out.sort((a, b) => a.path.localeCompare(b.path));
}

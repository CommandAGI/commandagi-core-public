/**
 * File search by meaning on this computer (docs/system-one.md § file search): runs sgrep once in the folder, with no
 * shell, and reads its answer (the grammar: packages/domain/world/file-search.js). sgrep and ripgrep are found on
 * PATH; a computer without them is told how to install them. Its index and its model are kept in this host's own
 * cache folder (the index holds copies of the passages it ranked), never in the folder that is searched.
 */
import { mkdir, stat } from 'node:fs/promises';
import { FILE_SEARCH, validateSearch, searchArgs, parseSearch } from '../../domain/world/file-search.js';
import { which } from './drivers/exec.mjs';
import { execFile } from 'node:child_process';

const refuse = (message, status) => Object.assign(Error(message), { status });

/** `here` (./here.mjs) gives a folder's path on this computer; `cacheDir`: where the index and the model are kept. */
export function createFileSearch({ here, cacheDir, env = process.env, timeoutMs = 120000, find = which }) {
    /** Why file search cannot run here, or null. */
    async function problem() {
        for (const bin of [FILE_SEARCH.bin, FILE_SEARCH.needs]) if (!await find(bin, env)) return `${bin} is not installed on this computer: ${FILE_SEARCH.install}`;
        return null;
    }
    /** → { folder, query, results: [{ path, start, end, text }] }; `folder` is an address. */
    async function search({ folder, ...asked }) {
        const q = validateSearch(asked);
        const dir = here.pathOf(folder);
        if (!(await stat(dir).then(s => s.isDirectory(), () => false))) throw refuse(`${folder} is not a folder`, 404);
        const why = await problem();
        if (why) throw refuse(why, 503);
        await mkdir(cacheDir, { recursive: true, mode: 0o700 });
        const bin = await find(FILE_SEARCH.bin, env);
        // sgrep: 0 results, 1 none, 2 an error (its README § search options).
        const stdout = await new Promise((resolve, reject) => execFile(bin, searchArgs(q, cacheDir), { cwd: dir, env, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 << 20 }, (err, out, errOut) => {
            if (!err) return resolve(String(out));
            if (err.code === 1) return resolve('[]');
            reject(refuse(`sgrep: ${String(errOut || err.message).trim().slice(0, 300)}`, 502));
        }));
        return { folder, query: q.query, results: parseSearch(stdout, folder) };
    }
    return { search, problem };
}

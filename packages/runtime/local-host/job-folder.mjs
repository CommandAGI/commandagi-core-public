/**
 * AN ENGINEERING JOB'S FOLDER ON A COMPUTER (docs/next/serverless.md § B, one implementation, two edges): the files
 * of one job under `root`, through the calls the agents' code makes on its folder. The Workflow's edge has the same
 * calls over R2 (deployments/platform/cloudflare/engineering-worker/src/folder.ts). A path is relative to the root, or
 * absolute inside it; a path outside it is refused.
 *
 *   read(p)        the file as text            readBytes(p)   its bytes
 *   write(p, data) the whole file (text or bytes), its folders made
 *   exists(p)      a file or a folder is there  list(p)       every file under p (relative to p), sorted
 *   remove(p)      a file, or a folder and all in it; nothing there is no error
 *   size(p)        its bytes, or null          copy(from, to)  a file
 *   abs(p)         the path on this computer (only here: a host function runs on real files)
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SKIP = new Set(['node_modules']);

export function nodeFolder(root) {
    root = path.resolve(root);
    const abs = p => {
        const a = path.resolve(root, String(p ?? ''));
        const r = path.relative(root, a);
        if (r.startsWith('..') || path.isAbsolute(r))
            throw Error(`${p} is not inside the job's folder`);
        return a;
    };
    const walk = (dir, base, out) => {
        for (const n of readdirSync(dir).sort()) {
            if (SKIP.has(n))
                continue;
            const p = path.join(dir, n);
            if (statSync(p).isDirectory())
                walk(p, base, out);
            else
                out.push(path.relative(base, p).split(path.sep).join('/'));
        }
        return out;
    };
    return {
        where: 'computer',
        root,
        abs,
        read: p => readFile(abs(p), 'utf8'),
        readBytes: async p => new Uint8Array(await readFile(abs(p))),
        write: async (p, data) => { const a = abs(p); await mkdir(path.dirname(a), { recursive: true }); await writeFile(a, data); },
        exists: async p => existsSync(abs(p)),
        list: async (p = '') => { const a = abs(p); return existsSync(a) && statSync(a).isDirectory() ? walk(a, a, []) : []; },
        remove: p => rm(abs(p), { recursive: true, force: true }),
        size: async p => { const a = abs(p); return existsSync(a) ? statSync(a).size : null; },
        copy: async (from, to) => { const a = abs(to); await mkdir(path.dirname(a), { recursive: true }); await copyFile(abs(from), a); },
    };
}

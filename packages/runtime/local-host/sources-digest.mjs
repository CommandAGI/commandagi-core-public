/**
 * What the platform link's build was made from, as one digest. The daemon's build writes it beside its bundle
 * (`deployments/clients/computer-host-daemon/esbuild.mjs` → `dist/sources.sha256`); the host compares it to the
 * sources on disk at start (`platform.mjs` daemonEntries).
 *
 * A modification time alone is not enough. A checkout, a restore or a `cp -p` puts a source back with the time it
 * had before it changed, and a build that looks newer than every source is then trusted while it runs old code —
 * the 2026-09-28 build that registered a new machine at every start was found that way. The digest answers what
 * the build was actually made from.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** The file the build writes beside `index.js`: the digest of the sources it was bundled from, as hex. */
export const SOURCES_DIGEST = 'sources.sha256';

/**
 * One sha256 over the path and the content of every `.ts/.mts/.js/.mjs` file under `dirs` (tests and
 * `node_modules` excluded), in a fixed order. Each dir is numbered by its place in `dirs`, so the same tree gives
 * the same digest in any checkout, and moving a file between two of the dirs changes it.
 */
export function sourcesDigest(dirs) {
    const files = [];
    dirs.forEach((dir, index) => {
        const walk = rel => {
            let entries;
            try {
                entries = readdirSync(path.join(dir, rel), { withFileTypes: true });
            }
            catch {
                return;
            }
            for (const e of entries) {
                const r = path.join(rel, e.name);
                if (e.isDirectory()) {
                    if (e.name !== 'node_modules')
                        walk(r);
                }
                else if (/\.(m?ts|m?js)$/.test(e.name) && !/\.test\./.test(e.name))
                    files.push({ index, rel: r.split(path.sep).join('/') });
            }
        };
        walk('');
    });
    files.sort((a, b) => a.index - b.index || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const digest = createHash('sha256');
    for (const f of files) {
        digest.update(`${f.index}/${f.rel}\0`);
        digest.update(createHash('sha256').update(readFileSync(path.join(dirs[f.index], f.rel))).digest());
    }
    return digest.digest('hex');
}

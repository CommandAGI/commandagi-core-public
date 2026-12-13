/**
 * Where this host keeps the large uploads it has begun and not completed: one file per upload under
 * `<userDir>/sync/uploads/`, holding its upload id and the parts that landed ({ partNumber, etag }). A later write of
 * the same version over the same version goes on from there (adapters/files.js `writeParts`). The Drive's store drops
 * an upload that is not completed after seven days, so a kept one older than six days is not resumed.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const UPLOAD_KEPT_MS = 6 * 24 * 60 * 60_000;
/** The part a host sends: small enough that one lands within a request's bound on a slow uplink (8 MiB at 35 KB/s: 4 min). */
export const HOST_PART_BYTES = 8 * 1024 * 1024;

export function hostUploads(userDir, { now = () => Date.now() } = {}) {
    const dir = path.join(userDir, 'sync', 'uploads');
    const fileOf = key => path.join(dir, `${createHash('sha256').update(key).digest('hex')}.json`);
    return {
        async get(key) {
            const held = await readFile(fileOf(key), 'utf8').then(JSON.parse, () => null);
            return held && held.key === key && now() - held.at < UPLOAD_KEPT_MS ? held : null;
        },
        async set(key, held) {
            await mkdir(dir, { recursive: true });
            const file = fileOf(key), part = `${file}.${process.pid}.part`;
            await writeFile(part, JSON.stringify({ ...held, key }));
            await rename(part, file);
        },
        async drop(key) {
            await rm(fileOf(key), { force: true });
        },
    };
}

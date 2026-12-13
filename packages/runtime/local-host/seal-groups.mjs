/**
 * The groups a device-sealed channel holds while they wait for their seal, kept on disk so a host that stops
 * mid-second loses none of them (docs/integrity.md § who seals). One folder per device's link (a socket's hub of
 * ./drivers/host-wire.mjs, a serial port of ./drivers/centaur-link-sealed.mjs),
 * `~/.commandagi/seal-groups/<hash of the hub>/`, and one file per channel whose group is open. The file only grows
 * while its group waits, and is removed when the group is kept or dropped:
 *
 *   {"open":"cam","at":"/…/runs/<run>/streams/cam-1.cam@<host>","media":"video.mjpeg","channel":{…}}   the group begins
 *   {"media":"<base64>"}  |  {"lines":["…"]}                                                           what came
 *
 * `at` is the stream's folder: a host that started again records into a new run, so a group of the run before it is
 * finished there, in the file it extends. The folder holds no secret: the hub's name, which holds the device key, is
 * hashed. A hub that never opens again is removed at a host's start (`sweepSealGroups`).
 */
import { appendFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { chainStands } from '../../domain/world/seals.js';
import { endTornLine } from './strands.mjs';
/** A group not written for this long is one whose device never came back: it is dropped when its hub opens again, or at a host's start. */
export const HELD_FOR_MS = 60 * 60 * 1000;
const hash = s => createHash('sha256').update(String(s)).digest('hex').slice(0, 32);
/** The folder of held groups under the host's user folder. */
export const SEAL_GROUPS = 'seal-groups';
export const sealGroupsDir = user => path.join(user, SEAL_GROUPS);
/** A held group's file → { channel, at, mediaFile, held }, or null. A line the stop cut short is not read: what it held never came whole. */
function groupIn(text) {
    let g = null;
    for (const line of text.split('\n')) {
        let x;
        try {
            x = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (!g) {
            if (typeof x?.open === 'string' && typeof x.at === 'string' && x.channel?.id === x.open)
                g = { channel: x.channel, at: x.at, mediaFile: typeof x.media === 'string' ? x.media : null, held: { lines: [], media: [], bytes: 0 } };
            else
                return null;
        }
        else if (typeof x?.media === 'string') {
            const b = Buffer.from(x.media, 'base64');
            g.held.media.push(b);
            g.held.bytes += b.length;
        }
        else if (Array.isArray(x?.lines))
            for (const l of x.lines.filter(l => typeof l === 'string')) {
                g.held.lines.push(l);
                g.held.bytes += l.length;
            }
    }
    return g;
}
/**
 * At a host's start, before any hub opens: removes each hub folder under `dir` whose files are all older than
 * HELD_FOR_MS, with one `log` note per group it held. A hub with a file still within its hour reads the rest itself.
 */
export async function sweepSealGroups(dir, { now = () => Date.now(), log = () => { } } = {}) {
    for (const hub of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (!hub.isDirectory())
            continue;
        const folder = path.join(dir, hub.name), files = await readdir(folder);
        const stats = await Promise.all(files.map(f => stat(path.join(folder, f))));
        if (stats.some(st => now() - st.mtimeMs <= HELD_FOR_MS))
            continue;
        for (const [i, f] of files.entries()) {
            const g = groupIn(await readFile(path.join(folder, f), 'utf8'));
            log(g ? `[seal-groups] dropped a group whose device never came back: stream ${g.at}, channel ${g.channel.id}, ${g.held.bytes} bytes`
                : `[seal-groups] dropped a held file with no group in it: ${path.join(hub.name, f)}, ${stats[i].size} bytes`);
        }
        await rm(folder, { recursive: true, force: true });
    }
}
/** The held groups of one hub (`id`: its socket's bind, port and key, or its serial port and device) under `dir`. */
export function sealGroupLog(dir, id, { now = () => Date.now() } = {}) {
    const folder = path.join(dir, hash(id));
    const fileOf = channelId => path.join(folder, `${hash(channelId)}.jsonl`);
    let chain = Promise.resolve();
    const run = fn => (chain = chain.then(fn, fn));
    const write = (channelId, x) => run(async () => {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await appendFile(fileOf(channelId), JSON.stringify(x) + '\n', { mode: 0o600 });
    });
    return {
        folder,
        /**
         * The groups held open: [{ channel, at, mediaFile, held: { lines, media: [Buffer], bytes } }]. A file left for
         * longer than HELD_FOR_MS is dropped.
         */
        restore: () => run(async () => {
            const groups = [];
            for (const name of await readdir(folder).catch(() => [])) {
                const file = path.join(folder, name);
                const st = await stat(file).catch(() => null);
                if (!st || now() - st.mtimeMs > HELD_FOR_MS) {
                    await rm(file, { force: true });
                    continue;
                }
                const g = groupIn(await readFile(file, 'utf8'));
                if (g && fileOf(g.channel.id) === file)
                    groups.push(g);
                else
                    await rm(file, { force: true });
            }
            return groups;
        }),
        open: (channel, { at, mediaFile }) => write(channel.id, { open: channel.id, at, media: mediaFile, channel }),
        lines: (channelId, lines) => write(channelId, { lines }),
        media: (channelId, bytes) => write(channelId, { media: Buffer.from(bytes).toString('base64') }),
        /** The group is kept or dropped. */
        close: channelId => run(() => rm(fileOf(channelId), { force: true })),
        /** Every group dropped (the device resumes where the files stand). */
        clear: () => run(() => rm(folder, { recursive: true, force: true }))
    };
}
/** Where a stream's files in `at` stand now (seals.js checkSealGroup `after`), read from the disk. */
export async function standsAt(at, mediaFile) {
    const text = await readFile(path.join(at, 'records.jsonl'), 'utf8').catch(e => { if (e.code === 'ENOENT')
        return ''; throw e; });
    const media = mediaFile ? { file: mediaFile, bytes: (await stat(path.join(at, mediaFile)).catch(() => null))?.size ?? 0 } : null;
    return { ...(await chainStands(text.split('\n').filter(Boolean))), media };
}
/** A kept group, appended to the stream's files in `at`: its media bytes first, then its lines and its seal. */
export async function appendAt(at, mediaFile, lines, media) {
    if (media?.length)
        await appendFile(path.join(at, mediaFile), media);
    await endTornLine(path.join(at, 'records.jsonl'));
    await appendFile(path.join(at, 'records.jsonl'), lines.map(l => l + '\n').join(''));
}

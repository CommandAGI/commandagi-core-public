/**
 * THE MOVES THIS HOST MADE ON ITS DRIVES (docs/addresses.md § moved paths, "on a host's drive"). `/fs/rename` records
 * each move it makes: one row for a file, one row for a folder (never one per file under it). A read of a path that
 * holds nothing follows the rows to where the file is now, as the cloud's Drive does (`Drive.resolveMoved`).
 *
 * The rows are host state (`<user folder>/moves.json`), beside the sync journals: nothing is written into the drive,
 * so a folder holds no pointer or marker file. A move another program makes (a shell's `mv`, `git checkout`) is not
 * recorded, and is not followed.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The rows kept: the earliest go first when there are more. */
export const MOVES_KEPT = 4096;
/** The most rows one read follows (the cloud's bound). */
export const FOLLOW_MAX = 32;
/** The header of a read that followed a move: the path the file is at now, its segments percent-encoded (adapters/files.js MOVED_TO_HEADER). */
export const MOVED_TO_HEADER = 'x-commandagi-moved-to';
/** The file that holds the rows of every drive of this host. */
export const MOVES_FILE = 'moves.json';
export const movesPath = userDir => path.join(userDir, MOVES_FILE);

/** `file`: where the rows are kept. `log(line)`: a row that could not be kept is said, and the move stands. */
export function createMoves({ file, log = () => { } }) {
    let rows = null, last = 0, writing = Promise.resolve();
    const load = async () => {
        if (rows)
            return rows;
        let kept = [];
        try {
            kept = JSON.parse(await readFile(file, 'utf8')).moves;
        }
        catch { }
        rows = (Array.isArray(kept) ? kept : []).filter(r => Number.isSafeInteger(r?.n) && typeof r.mount === 'string' && typeof r.from === 'string' && typeof r.to === 'string');
        last = rows.reduce((m, r) => Math.max(m, r.n), 0);
        return rows;
    };
    const save = () => writing = writing.then(async () => {
        const tmp = `${file}.${process.pid}.part`;
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(tmp, JSON.stringify({ moves: rows }), { mode: 0o600 });
        await rename(tmp, file);
    }).catch(e => log(`[moves] ${file} was not written: ${e.message}`));
    return {
        /** One move made on the drive `mount`: `from` and `to` are paths of the drive, `kind` is `file` or `folder`. */
        async record(mount, from, to, kind) {
            await load();
            rows.push({ n: ++last, mount, from, to, kind, at: new Date().toISOString() });
            if (rows.length > MOVES_KEPT)
                rows.splice(0, rows.length - MOVES_KEPT);
            await save();
        },
        /**
         * Where the file once at `at` on `mount` is now, or null. `live(path)` says whether a file is at a path, under
         * the read's own checks (so a follow never reads what the read itself would refuse). The moves of the path and of
         * each folder above it are followed in the order of the acts: after one act only later acts apply. Of those,
         * the latest goes first; a chain that reaches no file goes back to an earlier act.
         */
        async follow(mount, at, live) {
            const all = (await load()).filter(r => r.mount === mount);
            let left = FOLLOW_MAX;
            const from = async (p, after) => {
                for (let i = all.length - 1; i >= 0; i--) {
                    const r = all[i];
                    if (r.n <= after)
                        break;
                    if (!(p === r.from || (r.kind === 'folder' && p.startsWith(r.from + '/'))))
                        continue;
                    if (left-- <= 0)
                        return null;
                    const next = r.to + p.slice(r.from.length);
                    if (await live(next))
                        return next;
                    const further = await from(next, r.n);
                    if (further)
                        return further;
                }
                return null;
            };
            return from(at, 0);
        },
        /** Resolves when every row recorded so far is on disk. */
        settled: () => writing
    };
}

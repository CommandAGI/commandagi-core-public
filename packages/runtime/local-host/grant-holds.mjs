/**
 * The count and the record of a grant's daily bound as one step (docs/devices.md § standing grants).
 *
 * An order or a message is counted, then checked at a venue or by the outbound guard, and only then recorded. A place in
 * the day is therefore HELD from the count to the record: under the grant's lock, the host counts what is recorded and
 * what is held, and takes a place only if one is left. The record replaces the hold; a refusal gives it back. Nothing is
 * retried.
 *
 * `withFileLock` turns one process's calls; the `.lock` file made with `wx` turns the processes of this computer (the
 * host and each `commandagi mcp`). The lock is held while files are read, never while a venue is asked, so a slow venue
 * delays no other order.
 *
 *   <user level>/grant-holds/<grant id>.lock         the grant's lock
 *   <user level>/grant-holds/<grant id>/<hold id>    a held place; it ends when the place is recorded or given back
 *   <user level>/grant-holds/<grant id>.spent/<ms>-<id>  a place a message used, removed once it is a day old
 *   <user level>/grant-holds/<sha256 of a path>.lock the lock of one file that two processes append to
 *
 * A host that dies leaves these behind, and no bound stays stuck. A lock older than LOCK_STALE_MS is taken away; a hold
 * older than HOLD_LAPSES_MS no longer counts. A hold that is older than HOLD_KEPT_MS, half of that, cannot be recorded, so a
 * place that lapsed was not also used.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withFileLock } from './versions.mjs';

export const LOCK_STALE_MS = 30_000;
export const HOLD_LAPSES_MS = 600_000;
export const HOLD_KEPT_MS = HOLD_LAPSES_MS / 2;
const LOCK_WAIT_MS = 20_000;
const DAY_MS = 86_400_000;
const refuse = message => Object.assign(Error(message), { status: 409 });

async function lockOnce(lock, token) {
    await mkdir(path.dirname(lock), { recursive: true });
    const until = Date.now() + LOCK_WAIT_MS;
    for (;;) {
        try {
            await writeFile(lock, token, { flag: 'wx' });
            return;
        }
        catch (e) { if (e.code !== 'EEXIST') throw e; }
        const made = await stat(lock).then(s => s.mtimeMs, () => null);
        // Moved aside first: of the waiters that find it stale, one moves it.
        if (made !== null && Date.now() - made > LOCK_STALE_MS) {
            const aside = `${lock}.${token}`;
            await rename(lock, aside).then(() => rm(aside, { force: true }), () => { });
            continue;
        }
        if (Date.now() > until) throw refuse(`${path.basename(lock)} stayed locked for ${LOCK_WAIT_MS / 1000} s; nothing was placed`);
        await delay(2 + Math.random() * 18);
    }
}

/**
 * Run `fn(mine)` while no other process of this computer holds `lock`. `mine()` says the lock is still this call's: a
 * holder slower than LOCK_STALE_MS asks it before it writes.
 */
function withHostLock(lock, fn) {
    return withFileLock(lock, async () => {
        const token = randomBytes(8).toString('hex');
        await lockOnce(lock, token);
        const mine = async () => await readFile(lock, 'utf8').catch(() => null) === token;
        try {
            return await fn(mine);
        }
        finally {
            if (await mine()) await rm(lock, { force: true });
        }
    });
}

/** The holds of the host whose grants are in `grantsFile`. */
export function createGrantHolds(grantsFile) {
    const root = path.join(path.dirname(grantsFile), 'grant-holds');
    const holdsOf = id => path.join(root, id);
    /** The places held now under one grant. A lapsed hold is removed; one that cannot be read still counts. */
    async function heldUnder(id) {
        const names = await readdir(holdsOf(id)).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
        let n = 0;
        for (const name of names) {
            const file = path.join(holdsOf(id), name);
            const made = await stat(file).then(s => s.mtimeMs, e => { if (e.code === 'ENOENT') return null; throw e; });
            if (made === null) continue;
            if (Date.now() - made > HOLD_LAPSES_MS) await rm(file, { force: true });
            else n++;
        }
        return n;
    }
    /**
     * The places grant `id` used in the 24 hours before `at`. The folder holds at most `perDay` of them, so this costs the
     * same on any drive, wherever the messages were sent from. A name that does not read still counts.
     */
    async function spentUnder(id, at) {
        const dir = `${holdsOf(id)}.spent`;
        const names = await readdir(dir).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
        let n = 0;
        for (const name of names) {
            if (at - Number.parseInt(name, 10) >= DAY_MS) await rm(path.join(dir, name), { force: true });
            else n++;
        }
        return n;
    }
    const nested = (ids, fn, all = []) => ids.length
        ? withHostLock(path.join(root, `${ids[0]}.lock`), mine => nested(ids.slice(1), fn, [...all, mine]))
        : fn(all);
    return {
        /** One writer at a time on `file`, over every process of this computer; this process's own writers of it take the file's lock. */
        spentUnder,
        appending: (file, fn) => withFileLock(file, () => withHostLock(path.join(root, `${createHash('sha256').update(path.resolve(file)).digest('hex')}.lock`), fn)),
        /**
         * Take a place: `decide(countOf)` → the grant that covers the act, given what each grant has used (`counted(g)`
         * plus its holds), or it throws the refusal. Every grant of `bounded` is locked first, in id order, so two calls
         * never wait on each other and a choice between grants sees one moment. → { grant, keep, spend, release }: `keep()`
         * before the record refuses a hold that outlived its time, `spend(at)` counts the place for a day from `at`
         * (spentUnder) for a verb whose records are not all in one folder, `release()` ends the hold (twice is once). With
         * `reserve: false` (a dry run) it decides and holds nothing; a grant with no daily bound holds nothing either.
         */
        async take(bounded, counted, decide, { reserve = true } = {}) {
            const ids = [...new Set(bounded.map(g => g.id))].sort();
            return nested(ids, async locks => {
                const counts = new Map();
                for (const g of bounded) counts.set(g.id, await counted(g) + await heldUnder(g.id));
                const grant = decide(g => counts.get(g.id) ?? 0);
                if (!reserve || !ids.includes(grant.id)) return { grant, keep: async () => { }, spend: async () => { }, release: async () => { } };
                if (!(await Promise.all(locks.map(mine => mine()))).every(Boolean)) throw refuse(`the count under grant ${grant.id} took too long; nothing was placed`);
                const file = path.join(holdsOf(grant.id), `h-${randomBytes(8).toString('hex')}`);
                await mkdir(holdsOf(grant.id), { recursive: true });
                await writeFile(file, JSON.stringify({ grant: grant.id, pid: process.pid }) + '\n', { flag: 'wx' });
                return {
                    grant,
                    async keep() {
                        const made = await stat(file).then(s => s.mtimeMs, () => null);
                        if (made === null || Date.now() - made > HOLD_KEPT_MS) throw refuse(`the place held under grant ${grant.id} ran out of time before it was recorded; nothing was placed`);
                    },
                    async spend(at) {
                        await mkdir(`${holdsOf(grant.id)}.spent`, { recursive: true });
                        await writeFile(path.join(`${holdsOf(grant.id)}.spent`, `${Math.trunc(at)}-${randomBytes(8).toString('hex')}`), '', { flag: 'wx' });
                    },
                    release: () => rm(file, { force: true }),
                };
            });
        },
    };
}

/**
 * The sync runner (docs/sync.md § the runner): the one thing that starts a round. It reads this computer's pairs from
 * the setting `host.sync` and keeps each folder in sync with its other copy, through the one transfer step
 * (packages/runtime/adapters/sync.js `syncPair`) and the one replica interface:
 *
 *   folder                 local://<this host>/<drive>/<path>    a folder store with the host's journal (./sync.mjs)
 *   with: cloud://home/<account>/<path>
 *                          the account's cloud Drive              `accountReplica` over the account door, with the
 *                                                                 host's account key; skipped when signed out
 *                          and the local platform's Drive         the same door of the local platform, while it runs
 *                                                                 (docs/local-platform.md: a working copy of the folder)
 *   with: local://<this host>/<drive>/<path>
 *                          another folder of this computer         an external drive, a second disk
 *
 * The folder is the hub: each round is the folder with one copy. A round runs on a change in the folder (a watch, after
 * the burst settles), on a timer, and when an agent or a script asks (`commandagi sync now`). Nobody else is asked
 * anything: sync is invisible (docs/sync.md). Rounds run one at a time. Before a round that replaces or removes a file
 * of the folder, the folder gets a git checkpoint (decision 4), so what the round replaced is in the folder's history.
 * Two edits of one file settle in the round (three ways from a base this host kept, `hostBases`, else the newer
 * version, the other in the drive's Trash). A copy that cannot be reached ends its round as `stopped`; the next round
 * (a change, or the timer a minute later) tries again.
 *
 * Each round's report is kept (the last {@link KEPT}); every round writes one line to the log. A round is bounded: every request waits
 * at most {@link REQUEST_TIMEOUT_MS}, a round still running after {@link SLOW_ROUND_MS} says so as it runs, a round
 * that passes {@link ROUND_BUDGET_MS} starts no more actions and is cut when none of its calls answered for
 * {@link QUIET_MS}, and says so, and one action that fails is one path (the transfer goes on
 * with the rest). A pair with no complete round for {@link STALLED_MS} is `stalled` in `commandagi sync status` and
 * said once in the log. A strand that arrives in the folder is told to the host's open recorders (`onArrived`), so
 * what this host writes next sorts after it (sync.js `tick`).
 *
 * A pair with `tree: true` is a working tree (docs/sync.md § a working tree): a folder such as an account's seed
 * folder, whose repositories and programs live in it. It carries dot files and ignored files, never `.git` and never
 * what the folder's ignore files name (the defaults, `IGNORE_DEFAULTS`, then each `.commandagiignore`; § the ignore file), and its environment files and the files `secret` names
 * as secret files. Its rounds take no git checkpoint and make no git link: a working tree's history moves only by git,
 * to and from its own origin.
 *
 * A pair the setting refuses (a removed key, an address that is not one) is that pair alone: the others round, and the
 * refused one is said once in the log and listed in `commandagi sync status` (`refusedPairs`, from `refusedPairs()`).
 * A pair whose folder on this computer is not there (moved, removed, a drive unplugged) is broken: its rounds are
 * skipped, it is said once in the log when it breaks and once when it is back, and the status names it (`broken`).
 * Nothing is read as removals while it is gone (decision 12).
 *
 * The cloud takes a thread's home only when it is asked (docs/sync.md § rule 3). After a round with the cloud carried
 * an effects strand whose handoff names `cloud`, the runner asks the cloud to accept (`POST /threads/:id/home`); a
 * refusal is asked again after the next round with the cloud, until the handoff is accepted or gone.
 */
import path from 'node:path';
import { open, readFile, stat } from 'node:fs/promises';
import { parseAddress } from '../../domain/world/addresses.js';
import { HOST_PART_BYTES, hostUploads } from './uploads.mjs';
import { accountReplica, syncPair, replacesAt, pairScope } from '../adapters/sync.js';
import { AccountSource } from '../adapters/files.js';
import { driveReplica, hostBases, folderStore, hostListingStore, closeDriveJournals } from './sync.mjs';
import { closeVersionCache } from './versions.mjs';
import { gitCheckpointFolder } from './tools.mjs';
import { homeState } from './home.mjs';
import { EFFECTS, strandFile, treeHolds } from '../../domain/world/sync.js';
import { gitCredentials } from './account.mjs';
import { cloudFolder, before as linkBefore, after as linkAfter } from './sync-link.mjs';
import { RUN_WRITTEN } from './run-records.mjs';

export const ROUND_EVERY_MS = 60_000, AFTER_CHANGE_MS = 1_500, KEPT = 100;
/**
 * Maximum number of sync pairs executing their listing/transfer round simultaneously: prevents 24 pairs from holding
 * all local and cloud entry maps in RAM and hammering disk/cloud at once, while keeping fast pairs unblocked behind
 * any single slow multi-minute upload.
 */
export const MAX_CONCURRENT_ROUNDS = 3;
/**
 * A strand's growth goes to a copy at most once in this long: what its writer adds meanwhile waits and goes as one append
 * (each append is a write of the cloud's database, and on 2026-11-10 agents on two hosts appending many times a minute
 * overloaded production's D1). A growth past {@link STRAND_BYTES_MAX} goes at once, and a round's other files keep
 * their own timing.
 */
export const STRAND_EVERY_MS = 5_000, STRAND_BYTES_MAX = 256 * 1024;
/**
 * A strand's append the copy refused (412: the copy holds other bytes than its listing names) is not sent again
 * unchanged: the next try waits a minute, then twice as long each time, at most an hour, and goes at once when the
 * copy's file changes (another size). It is said once in the log and kept in `commandagi sync status` (`refused`).
 * On 2026-11-10 two hosts resent one refused append each a minute, for days.
 */
export const REFUSED_FIRST_MS = 60_000, REFUSED_MOST_MS = 60 * 60_000;
/** A pair with no finished round for this long is stalled: four timer rounds missed (`commandagi sync status`). */
export const STALLED_MS = 5 * 60_000;
/** A round still running after this long is said in the log, once, as it runs: a lock, a listing or a write that hung. */
export const SLOW_ROUND_MS = 2 * 60_000;
/**
 * A round starts no action after this budget: what it could not start in time is the next round's, and the round says
 * so. A provider that pages, retries or answers slowly forever must not hold a pair's rounds, since rounds never
 * overlap: ten minutes is enough for a folder of thousands of small files (a round of 1,200 files with 50 task files
 * two hosts edited is about two seconds) and still a bound.
 */
export const ROUND_BUDGET_MS = 10 * 60_000;
/**
 * Past its budget, a round is cut only when none of its calls answered for this long. A transfer that still moves
 * finishes: a cut upload is abandoned and the next round starts it from its first byte, so a file that takes longer
 * than the budget never landed (2026-11-23: three 3 GB renders restarted every ten minutes for a day,
 * and the Drive never had them). A call that never returns (a dead mount) still ends the round. A large file marks
 * progress once a part (32 MiB), so the quiet bound is the bound of one request: two minutes cut the same renders
 * again on a shared uplink of about 1.7 Mbit/s, where one part takes about 160 s.
 */
export const QUIET_MS = 5 * 60_000;
/**
 * No request of a round waits longer than this for an answer: a hung socket is an error, not a round that never ends.
 * A part of a large file is 32 MiB (`adapters/sync.js` TRANSFER_PART), so five minutes still moves one on a link of
 * about 1 Mbit/s.
 */
export const REQUEST_TIMEOUT_MS = 5 * 60_000;
const CLOCK = /^\d{15}-\d{5}$/;

/**
 * → { status(), now({ folder? }), push(abs, why), emptied(folder), linkFolder(abs), folders(), close() }
 *   hostId, userDir     this host; the journals live in <userDir>/sync/
 *   mounts              ./mounts.mjs: where a local:// address is on disk
 *   pairs               () → the `host.sync` setting (its valid pairs)
 *   refusedPairs        () → the pairs the setting refused: [{ key, message, entry? }] (settings.js `items`)
 *   cloud               () → { api, apiKey } of the account (./account.mjs credential), apiKey null when signed out
 *   localPlatform       () → { api, apiKey, replica } of the local platform while it runs (./local-platform.mjs door),
 *                       or null. Its replica id is its own, never the cloud's `cloud` (docs/sync.md § rule 2)
 *   watches             ./watch.mjs createWatches (a round after a change)
 *   onArrived           ({ file, clock }) → a strand of this folder took records from a peer: its absolute file and
 *                       the last clock it holds
 *   fetch               the network (tests point it at a local worker)
 *   unrecorded          (abs) → whether a run's record stays on this host (./agent-writes.mjs): the round skips it
 *   runWritten          (abs, version) → a round took this version of a run's record from another copy
 */
/** A thread's run folder (`runs/<id>/` with its run.json): a sync round takes no git checkpoint of it. */
export const isRunFolder = abs => path.basename(path.dirname(abs)) === 'runs' ? stat(path.join(abs, 'run.json')).then(s => s.isFile(), () => false) : Promise.resolve(false);

/** The account door of a platform (`api`, with its key) as an account source the transfer can use. */
export const accountDoor = (api, apiKey, account, doFetch, { uploads = null, listingStore = null } = {}) => new AccountSource(account, {
    writable: true,
    // A large file goes up in parts a slow uplink lands within a request's bound, and resumes from those that landed.
    ...(uploads ? { uploads, partBytes: HOST_PART_BYTES } : {}),
    // The platform and the key: a round's listing is kept by them, and the next round asks only what changed.
    listingKey: `${api}|${apiKey}`,
    ...(listingStore ? { listingStore } : {}),
    fetchImpl: (url, init = {}) => doFetch(String(url).replace(/^\/platform\/v1\//, `${api.replace(/\/+$/, '')}/v1/`), { ...init, headers: { ...init.headers, authorization: `Bearer ${apiKey}` } }),
});

export function createSyncRunner({ strandEveryMs = STRAND_EVERY_MS, strandBytesMax = STRAND_BYTES_MAX, unrecorded = async () => false, runWritten = async () => { }, hostId, userDir, mounts, pairs, refusedPairs = async () => [], cloud = async () => ({ apiKey: null }), localPlatform = () => null, watches = null, onArrived = () => { }, log = () => { }, fetch: doFetch = globalThis.fetch, everyMs = ROUND_EVERY_MS, afterChangeMs = AFTER_CHANGE_MS, stalledMs = STALLED_MS, slowRoundMs = SLOW_ROUND_MS, roundBudgetMs = ROUND_BUDGET_MS, quietMs = QUIET_MS, requestTimeoutMs = REQUEST_TIMEOUT_MS, maxConcurrent = MAX_CONCURRENT_ROUNDS, checkpoint = gitCheckpointFolder, store = folderStore }) {
    const reports = [], state = new Map(); // folder address → { since, last, absent }
    /** What a pair's folder holds: a working tree's test (`treeHolds`), or null for the folder's usual rule. */
    const holdsOf = pair => (pair.tree ? treeHolds() : null);
    const bases = hostBases(userDir); // earlier versions for three-way merges, host state
    const stalledSaid = new Set(); // folder addresses already said to be stalled
    const refusedPairsSaid = new Set(); // the refused pairs' messages already said
    /** Each refused pair is said once in the log, and again only after the setting changed and refused it anew. */
    async function sayRefusedPairs() {
        const list = await refusedPairs().catch(e => [{ key: 'host.sync', message: e.message }]);
        const now = new Set(list.map(x => x.message));
        for (const m of now)
            if (!refusedPairsSaid.has(m))
                log(`sync: ${m}; the other pairs keep syncing`);
        refusedPairsSaid.clear();
        for (const m of now)
            refusedPairsSaid.add(m);
        return list;
    }
    // Every request a round makes is bounded: a socket that never answers is an error, not a round that never ends.
    const timedFetch = (url, init = {}) => doFetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(requestTimeoutMs) });
    let seq = 0, timer = null, closed = false;
    // Each pair rounds on its own chain and its own wait after a change: a run folder that changes all the time and
    // takes minutes a round never holds back the task folder beside it (2026-10-26: the backlog's task folder went 20
    // minutes without a round, so a claim on one host reached the others late and theirs failed as changed elsewhere).
    const chains = new Map(), busy = new Map(), again = new Map(), waiting = new Map(); // folder address → its chain, rounds asked, wait after a change, the round that waits
    const busyOf = folder => busy.get(folder) ?? 0;
    const anyBusy = () => [...busy.values()].some(n => n > 0);
    const allChains = () => Promise.all([...chains.values()]);
    const emptiedNext = new Set();
    const subscriptions = new Map(); // folder abs → unsubscribe
    const handedToCloud = new Set(); // a run folder (abs) whose handoff to the cloud the cloud has not accepted yet
    const running = new Map(); // folder address → the stops of its rounds running now (one at a time; a set to be safe)
    const grown = new Map(); // `<folder>|<copy>|<path>` → when this host last sent that strand's growth to that copy
    const paced = new Map(); // folder address → the round asked for the growth a round deferred
    const refused = new Map(); // `<folder>|<copy>|<path>` → { size, tries, next, message, since }: an append the copy refused

    /**
     * A replica whose every call ends when the round is stopped: the call answers the stop's reason at once, and its
     * own promise is left where it waits (a call on a dead drive may never return). After the stop every call is
     * refused, so a round that is left records and settles nothing when its call answers late.
     */
    function stoppable(replica, signal, moved = () => { }) {
        const ended = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        ended.catch(() => { });
        const out = { ...replica };
        for (const [k, v] of Object.entries(replica))
            if (typeof v === 'function')
                out[k] = (...args) => {
                    if (signal.aborted)
                        return Promise.reject(signal.reason);
                    const p = Promise.resolve().then(() => v.apply(replica, args));
                    p.then(moved, () => { });
                    return Promise.race([p, ended]);
                };
        return out;
    }

    const refusedSaid = new Set();
    /** A folder on this computer as a round uses it: a run's record an agent's process wrote is not read, so no copy gets it. */
    const guarded = (replica, abs) => ({
        ...replica,
        async read(rel, range) {
            if (await unrecorded(path.join(abs, rel))) {
                if (!refusedSaid.has(rel)) {
                    refusedSaid.add(rel);
                    log(`sync: ${rel} stays on this host: an agent's process wrote this run's record, not the host`);
                }
                throw Object.assign(Error(`${rel}: a run's record the host did not write`), { code: 'unrecorded' });
            }
            return replica.read(rel, range);
        },
        async write(rel, bytes, o) {
            if (RUN_WRITTEN.test(rel))
                await runWritten(path.join(abs, rel), o.entry.id);
            return replica.write(rel, bytes, o);
        },
    });

    const uploads = hostUploads(userDir);
    const listingStore = userDir ? hostListingStore(userDir) : null;
    // `moved`: a round's progress, told when each request answers (a part of a large file that landed is progress).
    const doorSource = (api, apiKey, account, moved = () => { }) => accountDoor(api, apiKey, account, (url, init) => timedFetch(url, init).then(r => { moved(); return r; }), { uploads, listingStore });

    // Bounded concurrency semaphore with shortest-last-round-first scheduling: caps peak transient RAM and network/disk
    // contention when many pairs fire at once, while letting fast pairs overtake a slow multi-minute upload.
    const slotLimit = Math.max(1, Number(maxConcurrent) || MAX_CONCURRENT_ROUNDS);
    let activeRounds = 0;
    const slotWaiters = [];
    const lastDuration = new Map();
    async function withRoundSlot(folder, fn) {
        if (closed)
            return [];
        if (activeRounds >= slotLimit) {
            await new Promise(resolve => {
                slotWaiters.push({ priority: lastDuration.get(folder) ?? 0, resolve });
            });
            if (closed)
                return [];
        }
        activeRounds++;
        const t0 = Date.now();
        try {
            return await fn();
        }
        finally {
            lastDuration.set(folder, Date.now() - t0);
            activeRounds--;
            if (slotWaiters.length) {
                let bestIdx = 0;
                for (let i = 1; i < slotWaiters.length; i++)
                    if (slotWaiters[i].priority < slotWaiters[bestIdx].priority)
                        bestIdx = i;
                const [next] = slotWaiters.splice(bestIdx, 1);
                next.resolve();
            }
        }
    }

    /**
     * The replicas of one pair: the folder, and each copy it meets now (with the reason a copy is not met). Each is
     * `open(signal)`: a round opens its own, under its stop.
     */
    async function replicasOf(pair) {
        const at = mounts.locate(pair.folder);
        if (at.kind !== 'mount')
            throw Error(`${pair.folder} is not a folder of a drive of this host`);
        const holds = holdsOf(pair);
        const folder = { abs: at.abs, holds, open: signal => guarded(driveReplica({ hostId, userDir, mount: at.mount, root: at.root, folder: at.rel, store, signal, holds }), at.abs) };
        const copies = [], absent = [];
        const w = parseAddress(pair.with);
        if (w.scheme === 'local') {
            const other = mounts.locate(pair.with);
            if (other.kind !== 'mount')
                throw Error(`${pair.with} is not a folder of a drive of this host`);
            // Another folder of this host: its own replica id, since this host writes its strands in the first folder.
            copies.push({ name: pair.with, open: signal => guarded(driveReplica({ hostId: `${hostId}-${other.mount.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`.slice(0, 63), userDir, mount: other.mount, root: other.root, folder: other.rel, store, signal, holds }), other.abs) });
        }
        else {
            const [, account, ...rest] = w.drive.slice('cloud://'.length).split('/'), inHome = [rest.join('/'), w.path].filter(Boolean).join('/');
            const door = localPlatform();
            if (door)
                copies.push({ name: 'local platform', open: (signal, moved) => accountReplica(doorSource(door.api, door.apiKey, account, moved), { id: door.replica, folder: inHome, secret: pair.secret, holds }) });
            const c = await cloud();
            if (c?.apiKey) {
                // What the cloud's git says of the folder: its repository (one history, ./sync-link.mjs), and where the
                // folder is now when it was renamed or moved. The round follows it there. A working tree makes no git
                // link: its repositories move by git to their own origins.
                const source = doorSource(c.api, c.apiKey, account), git = await cloudFolder(source, inHome);
                const link = pair.tree ? { cloud: null, folder: inHome, api: c.api, apiKey: c.apiKey, none: true } : { cloud: git, folder: inHome, api: c.api, apiKey: c.apiKey };
                copies.push({ name: 'cloud', open: (signal, moved) => accountReplica(doorSource(c.api, c.apiKey, account, moved), { folder: git?.movedTo ?? inHome, secret: pair.secret, holds }), link });
            }
            else
                absent.push({ name: 'cloud', why: 'this host is not signed in' });
        }
        return { folder, copies, absent };
    }

    /** The newest clock a strand file holds (its last line's `hlc`), or null. Reads only the file's tail so a huge strand never loads whole. */
    async function lastClock(file) {
        let handle;
        try {
            handle = await open(file, 'r');
            const size = (await handle.stat()).size;
            if (!size)
                return null;
            const maxWindow = Math.min(size, 4 * 1024 * 1024);
            for (let window = Math.min(size, 64 * 1024); ; window = Math.min(maxWindow, window * 4)) {
                const start = size - window;
                const buf = Buffer.allocUnsafe(window);
                const { bytesRead } = await handle.read(buf, 0, window, start);
                const lines = buf.subarray(0, bytesRead).toString('utf8').trimEnd().split('\n');
                // When we started mid-file, the first slice may be a partial line; skip it unless it's the whole file.
                const from = start > 0 && lines.length > 1 ? 1 : 0;
                for (let i = lines.length - 1; i >= from; i--) {
                    try {
                        const hlc = JSON.parse(lines[i]).hlc;
                        if (CLOCK.test(hlc ?? ''))
                            return hlc;
                    }
                    catch { /* a line being written */ }
                }
                if (window >= maxWindow)
                    return null;
            }
        }
        catch {
            return null;
        }
        finally {
            await handle?.close().catch(() => { });
        }
    }

    /**
     * Ask the cloud to accept each handoff to it that this folder holds: those this round moved, and those refused
     * before. → the thread ids the cloud accepted.
     */
    async function acceptAtCloud(folderAbs, done, { api, apiKey }) {
        for (const a of done) {
            const at = strandFile(a.path);
            if (at?.stream === EFFECTS.id)
                handedToCloud.add(path.join(folderAbs, ...at.run.split('/').filter(Boolean)));
        }
        const accepted = [];
        for (const runDir of handedToCloud) {
            if (runDir !== folderAbs && !runDir.startsWith(folderAbs + path.sep))
                continue;
            const { pending } = await homeState(runDir).catch(() => ({ pending: null }));
            const thread = pending?.to === 'cloud' && JSON.parse(await readFile(path.join(runDir, 'run.json'), 'utf8').catch(() => '{}')).thread;
            if (!thread) {
                handedToCloud.delete(runDir);
                continue;
            }
            const r = await timedFetch(`${api.replace(/\/+$/, '')}/v1/threads/${encodeURIComponent(thread)}/home`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ event: 'accept' }) })
                .catch(e => ({ ok: false, status: 0, text: async () => e.message }));
            if (r.ok) {
                await r.arrayBuffer?.();
                handedToCloud.delete(runDir);
                accepted.push(thread);
            }
            else
                log(`sync: the cloud did not accept the home of ${thread} (${r.status}): ${(await r.text()).slice(0, 200)}; asked again after the next round`);
        }
        return accepted;
    }

    /** A round that threw (a git link, an accept, a checkpoint), or was stopped: the pair's round still happened, and it is loud. */
    function failedRound(pair, copy, why, e, started = null) {
        const report = {
            id: ++seq, at: new Date().toISOString(), why, folder: pair.folder, with: pair.with, copy: copy?.name ?? null,
            done: 0, settled: [], elsewhere: [], forks: [], restored: [], erased: [], skipped: 0, failed: [], held: [], problems: [], stopped: e.message, ms: started === null ? 0 : Date.now() - started,
        };
        reports.push(report);
        if (reports.length > KEPT)
            reports.splice(0, reports.length - KEPT);
        log(`sync ${pair.folder} with ${report.copy}: stopped: ${e.message}`);
        return report;
    }

    /**
     * One round of one pair with one copy. → the kept report. The round ends at its deadline or at a cancel even when a
     * call on a drive never returns (a dead mount): each call of both replicas is raced against the round's signal, the
     * round's own promise too, and a stopped round is left where it waits. What it left records nothing: every call of
     * its replicas is refused from then on, the journal's commit too, so its late answer settles nothing and the next
     * round starts fresh from what reached each side. The replicas are the round's own, so a write it left gives up its
     * file's lock at the stop (./versions.mjs `withFileLock`): the host's later writes of that file do not wait for it.
     */
    async function roundOf(pair, folder, copy, why) {
        const started = Date.now(), stop = new AbortController();
        const slow = setTimeout(() => log(`sync ${pair.folder} with ${copy.name}: a round has been running for ${Math.round((Date.now() - started) / 1000)} s (a lock, a listing or a write that hung)`), slowRoundMs);
        slow.unref?.();
        // Past the budget the round is cut only when it is quiet: a part of a large file that keeps arriving is a
        // round still working (QUIET_MS).
        const quiet = quietMs;
        let lastMoved = started, late = null;
        const moved = () => { lastMoved = Date.now(); };
        const watch = () => {
            const idle = Date.now() - lastMoved;
            if (idle >= quiet)
                return stop.abort(Error(`the round passed its deadline (${Math.round(roundBudgetMs / 1000)} s) and nothing moved for ${Math.round(idle / 1000)} s`));
            late = setTimeout(watch, quiet - idle);
            late.unref?.();
        };
        late = setTimeout(watch, roundBudgetMs);
        late.unref?.();
        const ended = new Promise(resolve => stop.signal.addEventListener('abort', () => resolve(null), { once: true }));
        let held = running.get(pair.folder);
        if (!held)
            running.set(pair.folder, held = new Set());
        held.add(stop);
        try {
            const work = roundOfCopy(pair, { ...folder, replica: stoppable(folder.open(stop.signal), stop.signal, moved) }, { ...copy, replica: stoppable(copy.open(stop.signal, moved), stop.signal, moved) }, why, started, stop.signal);
            work.catch(() => { });
            const report = await Promise.race([work, ended]);
            return report ?? failedRound(pair, copy, why, stop.signal.reason, started);
        }
        finally {
            clearTimeout(slow);
            clearTimeout(late);
            held.delete(stop);
            if (!held.size && running.get(pair.folder) === held)
                running.delete(pair.folder);
        }
    }

    async function roundOfCopy(pair, folder, copy, why, started, signal) {
        // The round's bound, shared by its listing and its transfers: a copy that pages or answers slowly forever ends
        // here, saying so, and the next round reads the state that reached the provider.
        const deadline = started + roundBudgetMs;
        const emptied = emptiedNext.has(pair.folder) ? folder.replica.id : null;
        let checkpointed = null;
        const credentialFor = copy.link && gitCredentials({ userDir, accountKey: async () => copy.link.apiKey });
        const linked = copy.link && !copy.link.none ? await linkBefore({ abs: folder.abs, cloud: copy.link.cloud, folder: copy.link.folder, credentialFor }) : null;
        const paceKey = path => `${pair.folder}|${copy.name}|${path}`;
        // The folder's strand growth to this copy, paced (`STRAND_EVERY_MS`): the first goes at once, then at most one
        // append a strand in each such span, unless what waits passes `STRAND_BYTES_MAX`.
        const defer = act => {
            if (act.from !== 'a')
                return 0;
            const last = grown.get(paceKey(act.path));
            if (last === undefined || act.entry.size - act.size > strandBytesMax)
                return 0;
            return Math.max(0, last + strandEveryMs - Date.now());
        };
        // An append this copy refused waits its backoff, unless the copy's file changed since (another size).
        const refrain = act => {
            const r = act.do === 'grow' && act.from === 'a' ? refused.get(paceKey(act.path)) : null;
            return !!r && r.size === act.size && Date.now() < r.next;
        };
        const r = await syncPair(folder.replica, copy.replica, {
            scope: pairScope(pair), emptied, deadline, signal, bases, defer, refrain, ...(folder.holds ? { holds: folder.holds } : {}),
            // A git checkpoint of the folder before the round replaces or removes one of its files (decision 4). A run
            // folder is not checkpointed: its history is its strands, and a commit would put a thread's records on the
            // branch of the repository it sits in (the backlog thread of 2026-10-24: three commits on main, 87 000 lines).
            before: async actions => {
                // A working tree is not checkpointed either: its history is its own repositories', moved only by git.
                if (replacesAt(actions, 'a') && !pair.tree && !(await isRunFolder(folder.abs)))
                    checkpointed = (await checkpoint(folder.abs, `checkpoint before sync with ${copy.name}`))?.hash ?? null;
            },
        });
        // A round stopped by its signal has its report already (`roundOf`): it says and changes nothing more.
        if (signal.aborted)
            return null;
        if (emptied && !r.stopped)
            emptiedNext.delete(pair.folder);
        for (const a of r.arrived.filter(x => x.replica === folder.replica.id)) {
            const file = path.join(folder.abs, ...a.path.split('/'));
            const clock = await lastClock(file);
            if (clock)
                await Promise.resolve(onArrived({ file, clock })).catch(e => log(`sync: a recorder did not take the clock of ${a.path}: ${e.message}`));
        }
        // The strands whose growth went to this copy start their pace now; a growth that waits is sent by a round asked
        // for when its wait is over (one for the pair, the soonest), so what a writer adds last is never left behind.
        const sentAt = Date.now();
        for (const d of r.done)
            if (d.do === 'grow') {
                grown.set(paceKey(d.path), sentAt);
                if (refused.delete(paceKey(d.path)))
                    log(`sync ${pair.folder} with ${copy.name}: ${d.path} took its append again`);
            }
        for (const f of r.skipped)
            if (f.refused && f.from === 'a') {
                const was = refused.get(paceKey(f.path)), tries = was && was.size === f.size ? was.tries + 1 : 1;
                const wait = Math.min(REFUSED_FIRST_MS * 2 ** (tries - 1), REFUSED_MOST_MS);
                refused.set(paceKey(f.path), { folder: pair.folder, copy: copy.name, path: f.path, size: f.size, tries, next: sentAt + wait, message: f.message, since: was?.since ?? new Date(sentAt).toISOString() });
                if (tries === 1)
                    log(`sync ${pair.folder} with ${copy.name}: ${copy.name} refused the append to ${f.path} (${f.message}); it is not sent again unchanged, next in ${Math.round(wait / 1000)} s, then less often`);
            }
        if (r.deferred.length && !paced.has(pair.folder) && !closed) {
            const t = setTimeout(() => {
                paced.delete(pair.folder);
                if (!closed)
                    void serial({ folder: pair.folder, why: 'a strand\'s paced growth' }).catch(e => log(`sync: ${e.message}`));
            }, Math.min(...r.deferred.map(d => d.wait)) + 50);
            t.unref?.();
            paced.set(pair.folder, t);
        }
        // A stopped round changes no history: its files did not all move.
        const git = linked && (r.stopped ? linked : await linkAfter({ abs: folder.abs, state: linked, credentialFor, refuses: rel => unrecorded(path.join(folder.abs, rel)) }));
        const movedTo = copy.link?.cloud?.movedTo;
        const accepted = copy.link && !r.stopped ? await acceptAtCloud(folder.abs, r.done, copy.link) : [];
        const report = {
            id: ++seq, at: new Date().toISOString(), why, folder: pair.folder, with: pair.with, copy: copy.name,
            done: r.done.length, settled: r.settled, elsewhere: r.elsewhere, forks: r.forks,
            restored: Object.values(r.restored).flat(), stopped: r.stopped, erased: r.erased,
            skipped: r.skipped.length, failed: r.failed, held: r.held, problems: r.problems, ms: Date.now() - started,
            ...(r.deferred.length ? { deferred: r.deferred.map(d => d.path) } : {}),
            ...(checkpointed ? { checkpoint: checkpointed } : {}),
            ...(git ? { git } : {}), ...(movedTo ? { movedTo } : {}), ...(accepted.length ? { accepted } : {}),
        };
        const violations = report.problems.filter(p => p.violation).map(p => `${p.path}: ${p.message}`), links = report.problems.filter(p => p.link).map(p => p.message);
        reports.push(report);
        if (reports.length > KEPT)
            reports.splice(0, reports.length - KEPT);
        // One line for each round, whatever it did: a pair that stops is a line that stops, not silence.
        log(`sync ${pair.folder} with ${copy.name}: ${[`${report.done} change(s)`, report.settled.length && `${report.settled.length} file(s) two edits settled (${report.settled.map(x => `${x.path}: ${x.how}`).join(', ')})`, report.elsewhere.length && `${report.elsewhere.length} file(s) left at the other copy for room`, report.forks.length && `${report.forks.length} fork(s)`, report.restored.length && `${report.restored.length} restored`, report.skipped && `${report.skipped} skipped`, links.length && links.join('; '), report.failed.length && `${report.failed.length} failed`, report.held.length && `held to the next round: ${report.held.map(h => `the run ${h.run || '.'} (${h.skipped.length} more of its file(s))`).join(', ')}`, report.erased.length && `${report.erased.length} erased`, violations.length && `${violations.length} marker(s) with no erase command`, report.stopped && `stopped: ${report.stopped}`, git?.diverged && `the history diverged from ${git.remote}/${git.branch}: no push`, git?.error && `git: ${git.error}`, movedTo && `the cloud folder is now ${movedTo}`].filter(Boolean).join(', ')} (${report.ms} ms)`);
        return report;
    }

    /**
     * One round of every pair (or of one folder's, or of those `which` keeps), each on its pair's chain: a pair's rounds
     * never overlap, and a round asked during one runs after it. A pair has at most one round running and one waiting:
     * an ask while one waits is that waiting round, which reads what is there when it starts. Every ask joins it (a
     * change, the timer, an agent's claim, a post), so a round that hangs holds one waiting round, never a queue that
     * grows with each ask (2026-11-04: a dev host's rounds with the cloud hung while its agents kept asking).
     * → the reports, in the pairs' order.
     */
    async function pass({ folder: only = null, why = 'asked', which = () => true } = {}) {
        const list = (await pairs()).filter(p => (!only || p.folder === only) && which(p));
        if (only && !list.length)
            throw Object.assign(Error(`${only} is in no pair of host.sync`), { status: 404 });
        return (await Promise.all(list.map(pair => {
            const queued = waiting.get(pair.folder);
            if (queued)
                return queued;
            busy.set(pair.folder, busyOf(pair.folder) + 1);
            const p = (chains.get(pair.folder) ?? Promise.resolve()).then(() => {
                waiting.delete(pair.folder);
                return withRoundSlot(pair.folder, () => roundsOf(pair, why));
            }).finally(() => busy.set(pair.folder, busyOf(pair.folder) - 1));
            waiting.set(pair.folder, p);
            chains.set(pair.folder, p.catch(() => { }));
            return p;
        }))).flat();
    }
    async function roundsOf(pair, why) {
        const out = [];
        const s = state.get(pair.folder) ?? {};
        state.set(pair.folder, s);
        s.since ??= new Date().toISOString();
        // A folder that is not there is a broken pair: skipped, said once, never read as removals (decision 12).
        const gone = await missingFolder(pair);
        if (gone) {
            if (s.broken !== gone)
                log(`sync ${pair.folder} with ${pair.with}: broken: ${gone}; its rounds are skipped until it is back`);
            s.broken = gone;
            return [{ id: ++seq, at: new Date().toISOString(), why, folder: pair.folder, with: pair.with, copy: null, done: 0, settled: [], elsewhere: [], forks: [], restored: [], erased: [], skipped: 0, failed: [], held: [], problems: [], stopped: null, broken: gone, ms: 0 }];
        }
        if (s.broken) {
            log(`sync ${pair.folder} with ${pair.with}: the folder is back; its rounds run again`);
            s.broken = null;
        }
        let found;
        try {
            found = await replicasOf(pair);
        }
        catch (e) {
            out.push(failedRound(pair, null, why, e));
            return out;
        }
        follow(pair.folder, found.folder.abs, found.folder.holds);
        s.absent = found.absent;
        // One copy's round that throws (a git link, an accept) is that round, not the end of the pair: the other
        // copies are still met, and the report says what happened.
        for (const copy of found.copies) {
            try {
                out.push(await roundOf(pair, found.folder, copy, why));
            }
            catch (e) {
                out.push(failedRound(pair, copy, why, e));
            }
        }
        // A cloud folder that was renamed or moved is followed by every round (`replicasOf`): nobody is asked.
        // `last` is the last round that met every copy to its end. A round cut at its deadline or by a failure is not
        // one: a pair whose rounds all stop is stalled, not healthy (2026-11-23: a drive's rounds stopped at
        // their deadline for a day, and its status said ok).
        if (out.every(r => !r.stopped))
            s.last = new Date().toISOString();
        return out;
    }
    const serial = opts => pass(opts);
    /** Why the pair's folder on this computer is not there, or null (it is, or the address is not of this host's drives: its round says so). */
    async function missingFolder(pair) {
        let at;
        try {
            at = mounts.locate(pair.folder);
        }
        catch {
            return null;
        }
        if (at.kind !== 'mount')
            return null;
        return stat(at.abs).then(st => (st.isDirectory() ? null : `${at.abs} is not a folder`), e => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? `${at.abs} is not there (moved or removed, or its drive is unplugged)` : null));
    }

    /**
     * A change in a synced folder asks for a round once the burst settles. A round's own writes in the folder ask for one
     * more round, which finds nothing to do and writes nothing, so it ends there.
     */
    function follow(folderAddress, abs, holds = null) {
        if (!watches || subscriptions.has(abs) || closed)
            return;
        const sub = watches.subscribe(abs, ({ paths }) => {
            // A change the pair does not carry (a repository's `.git`, a build's output in a working tree) asks for no round.
            if (paths.every(p => p.startsWith('.git/') || (holds && !holds(p))))
                return;
            clearTimeout(again.get(folderAddress));
            const t = setTimeout(() => {
                again.delete(folderAddress);
                if (!closed)
                    void serial({ folder: folderAddress, why: 'a change in the folder' }).catch(e => log(`sync: ${e.message}`));
            }, afterChangeMs);
            t.unref?.();
            again.set(folderAddress, t);
        });
        subscriptions.set(abs, () => sub.unsubscribe());
    }

    timer = setInterval(() => {
        if (closed)
            return;
        // A pair that has stopped rounding is said in the log, also when nobody asks its status.
        void pairs().then(list => { for (const p of list) standing(p); }, e => log(`sync: ${e.message}`));
        void sayRefusedPairs();
        void serial({ why: 'the timer', which: p => !busyOf(p.folder) }).catch(e => log(`sync: ${e.message}`));
    }, everyMs);
    timer.unref?.();
    void sayRefusedPairs();

    /**
     * How long each pair has gone without a complete round (one that met every copy and did not stop), and whether
     * that is a stall: none for `stalledMs` (four timer rounds), rounds that stop, or a round still running. A pair that stalls is said once in the log, and again when its
     * rounds finish.
     */
    function standing(p) {
        const s = state.get(p.folder) ?? {};
        state.set(p.folder, s);
        s.since ??= new Date().toISOString();
        const last = s.last ?? null, since = Date.parse(last ?? s.since), idleMs = Number.isFinite(since) ? Date.now() - since : null;
        // A broken pair is skipped on purpose, and said as broken: it is not a stall.
        const stalled = !s.broken && idleMs !== null && idleMs > stalledMs;
        if (stalled && !stalledSaid.has(p.folder)) {
            stalledSaid.add(p.folder);
            const idle = idleMs < 120_000 ? `${Math.round(idleMs / 1000)} s` : `${Math.round(idleMs / 60_000)} minutes`;
            log(`sync ${p.folder} with ${p.with}: stalled, no round completed for ${idle}${busyOf(p.folder) ? ' (a round is still running)' : ''}`);
        }
        else if (!stalled && stalledSaid.delete(p.folder))
            log(`sync ${p.folder} with ${p.with}: a round completed again`);
        return { last, stalled, idleMs };
    }

    return {
        /** Every pair with where it stands, and the reports kept (newest last). */
        async status() {
            const list = await pairs();
            return {
                running: anyBusy(),
                pairs: list.map(p => ({ ...p, ...standing(p), broken: state.get(p.folder)?.broken ?? null, absent: state.get(p.folder)?.absent ?? [] })),
                // The pairs the setting refused, each alone, with why (the others are in `pairs`).
                refusedPairs: (await sayRefusedPairs()).map(({ key, message, entry }) => ({ key, message, ...(entry && typeof entry === 'object' ? { folder: entry.folder ?? null } : {}) })),
                reports: reports.slice(),
                // Appends a copy refused, each once, with when it is tried next (REFUSED_FIRST_MS).
                refused: [...refused.values()].map(r => ({ folder: r.folder, copy: r.copy, path: r.path, since: r.since, tries: r.tries, next: new Date(r.next).toISOString(), message: r.message })),
            };
        },
        /** The rounds asked of each pair that has one running or waiting: { <folder address>: 1 | 2 }. */
        asked: () => Object.fromEntries([...busy].filter(([, n]) => n > 0)),
        /** A round of every pair now (or of one folder's). → the reports of this pass. */
        now: ({ folder = null } = {}) => serial({ folder, why: 'asked' }),
        /**
         * A round now of every pair that holds the folder `abs` (itself, or a folder above it), and wait for it: the
         * pair's waiting round, as every ask (`pass`). → the pairs.
         */
        async push(abs, why) {
            const holds = p => { try { const at = mounts.locate(p.folder).abs; return at === abs || abs.startsWith(at + path.sep); } catch { return false; } };
            const list = (await pairs()).filter(holds);
            await serial({ why, which: holds });
            await Promise.all(list.map(p => chains.get(p.folder)));
            return list.length;
        },
        /**
         * End the round that runs now of the pair of `folder` (its address): it ends `stopped` at once, also when a
         * call on its drive never returns, and the pair's next round starts fresh. → { folder, cancelled } (0 when no
         * round runs).
         */
        async cancel(folder) {
            if (!(await pairs()).some(p => p.folder === folder))
                throw Object.assign(Error(`${folder} is in no pair of host.sync`), { status: 404 });
            const held = [...(running.get(folder) ?? [])];
            for (const stop of held)
                stop.abort(Error('the round was cancelled'));
            if (held.length)
                log(`sync ${folder}: ${held.length} round(s) cancelled`);
            return { folder, cancelled: held.length };
        },
        /**
         * A person says they emptied the folder on purpose: its next round takes the empty folder as removals, where it
         * otherwise reads as a drive that is not there (docs/sync.md decision 12). Then the round runs.
         */
        async emptied(folder) {
            if (!(await pairs()).some(p => p.folder === folder))
                throw Object.assign(Error(`${folder} is in no pair of host.sync`), { status: 404 });
            emptiedNext.add(folder);
            return serial({ folder, why: 'the folder was emptied' });
        },
        /**
         * A person started a repository in the folder `abs` (the host's `init`). When a pair has that folder and its
         * cloud folder is a repository, the pair is linked now: the remote `cloud`, a fetch, and the cloud's history
         * (./sync-link.mjs). Between rounds, never during one. → the link's state, or null when no such pair.
         */
        async linkFolder(abs) {
            const run = allChains().then(async () => {
                for (const pair of await pairs()) {
                    let at;
                    try {
                        at = mounts.locate(pair.folder);
                    }
                    catch {
                        continue;
                    }
                    if (at.kind !== 'mount' || path.resolve(at.abs) !== path.resolve(abs) || parseAddress(pair.with).scheme === 'local')
                        continue;
                    const { folder, copies } = await replicasOf(pair);
                    const copy = copies.find(c => c.link && !c.link.none);
                    if (copy)
                        return linkBefore({ abs: folder.abs, cloud: copy.link.cloud, folder: copy.link.folder, credentialFor: gitCredentials({ userDir, accountKey: async () => copy.link.apiKey }), linkOnly: true });
                }
                return null;
            });
            for (const f of chains.keys())
                chains.set(f, run.catch(() => { }));
            return run;
        },
        /** The folders this runner rounds (absolute), for the host's trigger tick. */
        async folders() {
            const out = [];
            for (const p of await pairs())
                try {
                    out.push(mounts.locate(p.folder).abs);
                }
                catch { /* a pair of another host's address: reported at its round */ }
            return out;
        },
        async close() {
            closed = true;
            clearInterval(timer);
            for (const t of again.values())
                clearTimeout(t);
            for (const t of paced.values())
                clearTimeout(t);
            for (const off of subscriptions.values())
                off();
            subscriptions.clear();
            // A round left waiting on a dead drive must not hold the host's close.
            for (const held of running.values())
                for (const stop of held)
                    stop.abort(Error('the host is closing'));
            while (slotWaiters.length)
                slotWaiters.shift().resolve();
            await allChains();
            listingStore?.close();
            if (userDir) {
                closeDriveJournals(userDir);
                closeVersionCache(userDir);
            }
        },
    };
}

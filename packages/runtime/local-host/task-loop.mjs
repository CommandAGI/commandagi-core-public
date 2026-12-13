/**
 * THE TASK LOOP OF THIS HOST'S THREADS (docs/agents.md § the task loop; docs/agent-clis.md § mounted tasks). A thread run
 * by this host's own agents (an agent CLI, a single-task model) mounts tasks with the same file as a
 * thread on the platform: `mounts.tsx` (or `.jsx`, `.py`, `.rs`) in its run folder. The machine is the one pure loop
 * (packages/domain/world/task-loop.js); this module gives it its ports on this computer:
 *
 *   view     the mounts file, run in this host's sandbox (./ontology.mjs), and the task files (`.task.tsx`, `.py`, `.rs`) each mount covers,
 *            read the same way: a task is its file, so every status is the file's
 *   wake     a write of a mounted task's file (or its `.md`) under the folders the mounts cover, of the mounts file in
 *            the run folder (watched from the thread's start, or from the host's start for the threads it is the home
 *            of), or of a file the mounts file imports (that file alone, not its neighbours), seen by this host's file watch (./watch.mjs), or a mount through the host's route: the loop reads its
 *            work again, and an idle thread with work it can take starts
 *   turns    a continuation goal is a turn of the thread, asked by the loop's principal (`agent:task-loop@<host>`), and
 *            recorded before it runs as any turn is (./agent-clis.mjs); what the loop says goes in the conversation
 *
 * A ref in the mounts file is a path relative to the run folder, or an address of this computer
 * (`local://<host>/<drive>/…`). The platform's drives are not read here: a mount of `cloud://…` reads the folder this
 * host syncs with it (host.sync, `syncedCopy`), so hosts that sync one cloud folder work the same tasks; any other
 * `cloud://` mount is listed as not readable on this host. What a mount covers on this computer:
 *
 *   task      the one task file
 *   folder    every task file at or under the folder (not in `runs/`, `.git`, `node_modules`, or a repository's data
 *             trees `working/` and `tests/`: a task file there is example or test data, not work; and no conflict copy)
 *   project   the tasks at or under the project file's folder whose `projects` name the project's id
 *   a query   (`assignee`, `labels`, `status`) narrows the others; alone, it covers the tasks under the run root (the
 *             folder that holds `runs/`), walked as a folder is
 *
 * A task's `blockedBy` names tasks of its own drive by id; a blocker is looked for among the tasks the view read and the
 * tasks of the blocked task's own folder. The loop's memory is this process's (a cache, safe to lose). A host's agents
 * spend the person's own subscriptions, not credits: the loop's bounds here are its no-progress stop and its turn cap.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ThreadTaskLoop, PER_MOUNT, isOpen, namedPass, workOrder, withHolds, HOLD_LEASE_MS } from '../../domain/world/task-loop.js';
import { folderOf, parseAddress, resolveRef } from '../../domain/world/addresses.js';
import { hostSlug } from '../../domain/world/agent-clis.js';
import { isConflictCopy } from '../../domain/world/sync.js';
import { declaredIn, importTextOn } from './ontology.mjs';

/** The principal the loop asks a thread's turns as on a host (it fits runs.js parseMemberRef). */
export const taskLoopPrincipal = host => `agent:task-loop@${hostSlug(host)}`;

const MOUNT_FILES = ['mounts.tsx', 'mounts.jsx', 'mounts.py', 'mounts.rs'];
const TASK_FILE = /\.task\.(?:[jt]sx|py|rs)$/i;
/** A file of the mounted work: a task file. A sync's conflict copy of one is for a person to settle, never a task. */
const isTaskFile = name => TASK_FILE.test(name) && !isConflictCopy(name);
/** Folders a mount's walk does not go into: this host's own run folders, a repository's housekeeping, and its data
 * trees — `working/` (the Drives' working copies) and `tests/` (its fixtures). A `.task.tsx` there is
 * example or test data, never work: claiming one writes a file that ships, and the tests that read it fail (2026-10-26:
 * a mount of a checkout with only a status query claimed the tasks example and a test fixture; its members blocked them
 * in place, and the example's own test went red). */
const SKIPPED = new Set(['runs', '.git', 'node_modules', 'tests']);
/** The trees a checkout holds at its top (`global/`, the Drives' checkouts `working/`, the examples among them): skipped only
 * directly under the folder a mount walks, since a `global/` deeper down may be a person's own. */
const TOP_SKIPPED = new Set(['working']);
const EXCERPT_CHARS = 400, EXCERPTS = 12, MAX_FILES = 2000;

/**
 * The mounts a run folder's file declares, and the file's address; null when the run folder has none. What the file
 * imports is read from its drive at `runAddress`, through `here` (./ontology.mjs `importTextOn`); `imports` collects the
 * paths on this computer of the files it read, an import's own imports too, even when the mounts file then does not run.
 */
export async function mountsOf(runDir, runAddress, here, imports = new Set()) {
    for (const name of MOUNT_FILES) {
        const text = await readFile(path.join(runDir, name), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
        if (text === null) continue;
        if (!text.trim()) return { file: `${runAddress}/${name}`, mounts: [] };
        const file = `${runAddress}/${name}`, importText = importTextOn(here);
        const doc = (await declaredIn(file, text, async to => {
            const got = await importText(file, to);
            if (got !== null) imports.add(here.pathOf(to));
            return got;
        })).doc;
        return { file, mounts: doc?.mounts ?? [] };
    }
    return null;
}

/**
 * The task files (`.task.tsx`, `.jsx`, `.py`, `.rs`) at or under a folder of this computer (absolute paths), at most
 * MAX_FILES. A folder that is not there is not an empty one: it throws, so its mount says so (docs/agent-clis.md §
 * mounted tasks). A folder under it that does not read is skipped.
 */
async function taskFilesUnder(dir) {
    await stat(dir);
    const out = [], stack = [dir];
    while (stack.length && out.length < MAX_FILES) {
        const d = stack.pop();
        for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
            if (e.isDirectory() && !SKIPPED.has(e.name) && !(d === dir && TOP_SKIPPED.has(e.name)) && !e.isSymbolicLink()) stack.push(path.join(d, e.name));
            else if (e.isFile() && isTaskFile(e.name)) out.push(path.join(d, e.name));
        }
    }
    return out.sort();
}

/**
 * The task file a task's id names at or under a folder of this computer (absolute paths): of several files that
 * declare it (passes), the open one, else the one written last (task-loop.js namedPass), as the platform's index and
 * the shell's routes name it. → its path, or null.
 */
export async function taskFileById(dir, id, here) {
    const importText = importTextOn(here), hits = [];
    for (const file of await taskFilesUnder(dir).catch(() => [])) {
        if (isConflictCopy(path.basename(file))) continue;
        try {
            const address = here.addressOf(file), doc = (await declaredIn(address, await readFile(file, 'utf8'), to => importText(address, to))).doc;
            if (doc?.id === id) hits.push({ file, status: doc.status ?? 'todo', updatedAt: doc.updatedAt ?? Math.round((await stat(file)).mtimeMs) });
        }
        catch { }
    }
    return namedPass(hits)?.file ?? null;
}

/**
 * A `cloud://` address inside a folder this host syncs (`pairs`: host.sync's `{ folder, with }`) → the same path in
 * the folder's copy here; any other address as it is.
 */
export function syncedCopy(at, pairs = []) {
    if (!at.startsWith('cloud://')) return at;
    for (const p of pairs) {
        const cloud = String(p?.with ?? '').replace(/\/+$/, ''), local = String(p?.folder ?? '').replace(/\/+$/, '');
        if (cloud && local.startsWith('local://') && (at === cloud || at.startsWith(`${cloud}/`))) return local + at.slice(cloud.length);
    }
    return at;
}

/**
 * The view the loop reads each turn: `{ tasks, unreadable, truncated }` as the platform's (task-loop.d.ts MountedView),
 * or null when the run folder mounts nothing. `here` maps addresses to this computer's paths (./here.mjs).
 * `folders` collects the folders of this computer the mounts cover, and `imports` the files the mounts file imported,
 * both for the wake. `synced`: host.sync's pairs. A task another thread holds at `now` (its lease, `leaseMs`) is marked
 * `heldElsewhere` (task-loop.js withHolds), as the platform's view marks it.
 */
export async function hostMountedView({ runDir, runAddress, runRoot, here, folders = new Set(), imports = new Set(), synced = [], now = Date.now(), leaseMs = HOLD_LEASE_MS }) {
    let read;
    try {
        read = await mountsOf(runDir, runAddress, here, imports);
    }
    catch (e) {
        return { tasks: [], unreadable: [`mounts file: ${e.message}`], truncated: 0 };
    }
    if (!read || !read.mounts.length) return null;
    const view = { tasks: [], unreadable: [], truncated: 0 };
    /** Every task file read (by path): one read per file per view. */
    const cache = new Map(), importText = importTextOn(here);
    const readTask = async file => {
        if (!cache.has(file))
            cache.set(file, (async () => {
                const text = await readFile(file, 'utf8'), address = here.addressOf(file);
                const doc = (await declaredIn(address, text, to => importText(address, to))).doc;
                if (!doc?.id) throw Error('it declares no task');
                const mtime = (await stat(file)).mtimeMs;
                return { file, doc, address, updatedAt: doc.updatedAt ?? Math.round(mtime) };
            })().catch(e => ({ file, problem: e.message, code: e.code })));
        return cache.get(file);
    };
    /**
     * Whether the loop would write a claim into the file: it writes one into every task it takes. A file this host
     * reads but never writes — its copy of `cloud://home/user-commandagi/global` and the shipped examples (`mounts.writable`) — is not work.
     */
    const claimable = file => {
        try {
            return here.writable(here.addressOf(file));
        }
        catch {
            return false;
        }
    };
    const local = ref => {
        const at = syncedCopy(resolveRef(read.file, ref), synced);
        if (!at.startsWith('local://')) throw Error(`${ref}: a thread of this host reads this computer's files (local://…); a thread on the platform reads the cloud`);
        return { at, abs: here.pathOf(at) };
    };
    const seen = new Set(), texts = new Map();
    for (const m of read.mounts) {
        let files, base;
        try {
            if (m.task) {
                const t = local(m.task);
                files = [t.abs];
                base = path.dirname(t.abs);
            }
            else {
                let projectId = null, projectFolder = null;
                if (m.project) {
                    const p = local(m.project);
                    const doc = (await declaredIn(p.at, await readFile(p.abs, 'utf8'), to => importText(p.at, to))).doc;
                    if (!doc?.id) throw Error(`${m.project}: no project there`);
                    projectId = doc.id;
                    base = path.dirname(p.abs);
                    // A project is a folder (docs/formats.md § a project is a folder): its tasks are in the folder beside it.
                    projectFolder = path.join(base, path.basename(p.abs).replace(/\.project\.(?:tsx|jsx|py|rs)$/i, ''));
                }
                if (m.folder) base = local(m.folder).abs;
                base ??= here.pathOf(runRoot);
                files = await taskFilesUnder(base);
                if (projectId) files = (await Promise.all(files.map(readTask))).filter(t => t.doc?.projects?.includes(projectId) || t.file.startsWith(projectFolder + path.sep)).map(t => t.file);
            }
        }
        catch (e) {
            view.unreadable.push(`${m.label}: ${e.code === 'ENOENT' ? 'nothing there' : e.message}`);
            continue;
        }
        folders.add(base);
        const rows = [];
        for (const f of files) {
            // A mount of one read-only file says why it offers nothing; a folder's scan leaves the examples out, as the
            // tasks of that drive they are not.
            if (!claimable(f)) {
                if (m.task) view.unreadable.push(`${m.label}: ${here.addressOf(f)} is read-only here (this host's copy of cloud://home/user-commandagi/global and the examples): a task it takes is a file it writes a claim into`);
                continue;
            }
            const t = await readTask(f);
            if (t.problem) {
                if (m.task) view.unreadable.push(`${m.label}: ${t.code === 'ENOENT' ? 'nothing there' : `${here.addressOf(f)} does not read (${t.problem})`}`);
                continue;
            }
            const d = t.doc, status = d.status ?? 'todo';
            if (m.assignee && !(d.assignees ?? []).includes(m.assignee)) continue;
            if (m.labels?.length && !(d.labels ?? []).some(l => m.labels.includes(l))) continue;
            if (m.status?.length && !m.status.includes(status)) continue;
            rows.push({ t, status });
        }
        // Work a member can take first (todo, doing), then the other open tasks (blocked), then the newest: the mount's first
        // PER_MOUNT, as the platform's. Blocked tasks ahead of todo hid the todo ones (2026-10-26).
        const rank = r => (r.status === 'todo' || r.status === 'doing' ? 0 : isOpen(r) ? 1 : 2);
        rows.sort((a, b) => rank(a) - rank(b) || b.t.updatedAt - a.t.updatedAt || a.t.address.localeCompare(b.t.address));
        if (rows.length > PER_MOUNT) view.truncated += rows.length - PER_MOUNT;
        for (const { t, status } of rows.slice(0, PER_MOUNT)) {
            if (seen.has(t.address)) continue;
            seen.add(t.address);
            const d = t.doc;
            view.tasks.push({ id: d.id, title: d.title ?? '', status, priority: d.priority ?? 'none', dueAt: d.dueAt ?? null, updatedAt: t.updatedAt, blockedBy: [...(d.blockedBy ?? [])].sort(), assignees: [...(d.assignees ?? [])].sort(), labels: [...(d.labels ?? [])].sort(), address: t.address, mount: m.label, ...(d.threadId ? { threadId: d.threadId } : {}) });
            if (d.readme) texts.set(t.address, path.resolve(path.dirname(t.file), d.readme));
        }
    }
    // What an open task waits on: its blockers of the same drive that are open, among the tasks read and its folder's.
    const byDriveId = new Map();
    const note = t => { if (!t.problem) byDriveId.set(`${parseAddress(t.address).drive}\u0000${t.doc.id}`, t); };
    for (const t of cache.values()) note(await t);
    let excerpts = 0;
    for (const task of view.tasks.filter(isOpen).sort(workOrder)) {
        const drive = parseAddress(task.address).drive;
        if (task.blockedBy.some(id => !byDriveId.has(`${drive}\u0000${id}`)))
            for (const f of (await readdir(here.pathOf(folderOf(task.address))).catch(() => [])).filter(isTaskFile))
                note(await readTask(path.join(here.pathOf(folderOf(task.address)), f)));
        const waits = task.blockedBy.map(id => byDriveId.get(`${drive}\u0000${id}`)).filter(b => b && isOpen({ status: b.doc.status ?? 'todo' })).map(b => b.doc.title ?? b.doc.id);
        if (waits.length) task.waitsOn = waits;
        const md = texts.get(task.address);
        if (md && excerpts < EXCERPTS) {
            excerpts++;
            const text = await readFile(md, 'utf8').catch(() => null);
            if (text?.trim()) task.excerpt = text.trim().slice(0, EXCERPT_CHARS);
        }
    }
    // The run folder's name is the thread's run id: a task another thread holds is not this thread's to take.
    return withHolds(view, path.basename(runDir), now, leaseMs);
}

/**
 * The loops of this host's threads, one per thread (by its run's address). `thread` is the host's thread door
 * (./agent-clis.mjs): `turn(run, goal)` asks a turn as the loop's principal, `say(run, text)` speaks as it,
 * `running(run)` and `ended(run)` say what the thread is doing. `watches` is the host's file watch (./watch.mjs).
 * `synced` → the setting `host.sync`'s pairs, so a cloud mount reads this host's copy (docs/agent-clis.md § members on
 * other hosts). `waitingForHuman` says whether the thread waits for an answer to its agent's question (./agent-clis.mjs
 * reads it from the run's conversation): the loop pauses, as the machine's rule says.
 */
export function createHostTaskLoops({ here, watches = null, thread, synced = async () => [], waitingForHuman = async () => false, log = () => { } }) {
    const loops = new Map(); // run address → { loop, memory, run, folders, imports, watched: Map<dir, unsubscribe> }
    // After closeAll the loops say nothing, ask no turn and watch nothing: a read of the work already on its way (a wake,
    // the host's tick) ends there, and no loop is made again (CI 2026-10-25 to 10-27: a closed host's loop said "next"
    // and "done" in a thread beside the loop of the host that started again).
    let closed = false;
    function of(run) {
        let entry = loops.get(run.address);
        if (entry) {
            entry.run = run;
            return entry;
        }
        entry = { run, memory: undefined, folders: new Set(), imports: new Set(), watched: new Map(), chain: Promise.resolve() };
        const runDir = path.join(run.dir, 'runs', run.id);
        entry.loop = new ThreadTaskLoop({
            view: async () => {
                const folders = new Set([runDir]), imports = new Set();
                const view = await hostMountedView({ runDir, runAddress: run.address, runRoot: run.root, here, folders, imports, synced: await synced() });
                entry.imports = imports;
                watch(entry, folders);
                for (const file of imports) listen(entry, path.dirname(file));
                // A mount that did not read may read on the next tick: it is in no watch, because its folder is not there.
                entry.unreadable = !!view?.unreadable?.length;
                return view;
            },
            load: async () => entry.memory,
            save: async m => { entry.memory = m; },
            appendSystem: text => { if (!closed) void thread.say(entry.run, text).catch(e => log(`[task-loop] ${run.address}: ${e.message}`)); },
            dispatch: goal => { if (!closed) void thread.turn(entry.run, goal).catch(e => log(`[task-loop] ${run.address}: the turn was not started: ${e.message}`)); },
            record: data => log(`[task-loop] ${run.address}: ${JSON.stringify(data)}`),
            creditsAccrued: () => 0,
            budget: async () => Infinity,
            turnInFlight: () => thread.running(entry.run),
            paused: () => thread.ended(entry.run),
        });
        if (!closed) loops.set(run.address, entry);
        return entry;
    }
    /** Watch the folders the mounts cover (and the run folder, for the mounts file): a write there wakes the loop. */
    function watch(entry, folders) {
        for (const dir of folders) {
            entry.folders.add(dir);
            listen(entry, dir);
        }
    }
    /**
     * Listen to one folder. A file the mounts file imports wakes the loop wherever it is, by its exact path; the names
     * of mounted work count only in a folder the mounts cover, so the neighbours of an imported file stay quiet.
     */
    function listen(entry, dir) {
        if (!watches || closed || entry.watched.has(dir)) return;
        entry.watched.set(dir, watches.subscribe(dir, ev => {
            const covered = entry.folders.has(dir);
            const mounts = ev.more || ev.paths.some(p => (covered && MOUNT_FILES.includes(p)) || entry.imports.has(path.join(dir, p)));
            if (mounts || (covered && ev.paths.some(p => TASK_FILE.test(p) || /\.md$/i.test(p))))
                wake(entry, { mounts });
        }));
    }
    /** The loop reads its work again; one at a time per thread, so two changes never start two turns. */
    function wake(entry, reason) {
        entry.chain = entry.chain.then(() => closed ? undefined : entry.loop.onChanged(reason)).catch(e => log(`[task-loop] ${entry.run.address}: ${e.message}`));
        return entry.chain;
    }
    return {
        /** Whether this process holds a loop for `run` yet: a host that started again holds none, and reads its mounts. */
        knows: run => loops.has(run.address),
        /** Whether the loop's last read had a mount that did not read: its folder may have arrived since. */
        unreadable: run => loops.get(run.address)?.unreadable === true,
        /** The context section a turn of `run` starts with ("" when it mounts nothing); marks the turn's start. */
        contextForTurn: run => closed ? Promise.resolve('') : of(run).loop.contextForTurn().catch(e => { log(`[task-loop] ${run.address}: ${e.message}`); return ''; }),
        /**
         * A turn of `run` ended: → the goal of its continuation, or null. `by`: who asked the turn.
         * `waitingForHuman` says whether the thread waits for an answer to its agent's question (./agent-clis.mjs
         * reads it from the run's conversation): the loop pauses, as the machine's rule says.
         */
        afterTurn: async (run, by) => {
            if (closed) return null;
            const waiting = await waitingForHuman(run).catch(() => false);
            return of(run).loop.afterTurn({ waitingForHuman: waiting, origin: by?.startsWith('person:') ? 'human' : undefined })
                .catch(e => { log(`[task-loop] ${run.address}: ${e.message}`); return null; });
        },
        /** The loop's state and reason. */
        status: run => of(run).loop.status(),
        /** Watch the thread's run folder: a mounts file written there while the thread is idle wakes it. */
        watchRun(run) {
            watch(of(run), new Set([path.join(run.dir, 'runs', run.id)]));
        },
        /** The mounts changed through this host (its mount route): the loop reads its work again. → when it has. */
        changed: run => wake(of(run), { mounts: true }),
        /** Forget a thread's loop (it closed): its watches end. */
        forget(run) {
            const entry = loops.get(run.address);
            if (!entry) return;
            for (const off of entry.watched.values()) try { off?.unsubscribe(); } catch { }
            loops.delete(run.address);
        },
        /** → when each loop's read already on its way has ended. */
        closeAll() {
            closed = true;
            const chains = [...loops.values()].map(entry => entry.chain);
            for (const entry of loops.values()) for (const off of entry.watched.values()) try { off?.unsubscribe(); } catch { }
            loops.clear();
            return Promise.all(chains);
        },
    };
}


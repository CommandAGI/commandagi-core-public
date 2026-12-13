/**
 * A WATCH ON THE OPEN PROJECT (docs/next.md §2, wave F `pim`): what changes in the project folder while a pane is open
 * — an agent writing an `.ics`, another program saving a `.vcf`, `git checkout` — reaches the panes that show it as a
 * batch of paths. Without it, a pane stays as it was until someone reloads.
 *
 *   GET /fs/watch?mount=<drive>&path=<folder>[&path=<folder>…]   (the page's token, like every /fs route that is not a
 *                   listing)   text/event-stream. A page watches all its folders of a drive over this one stream.
 *                   `data: {"path":"<folder>","paths":["calendar/work/a.ics", …]}`  one event per burst of changes in one
 *                   folder: the paths that changed (relative to that folder, `/`-separated; a path that no longer
 *                   exists was removed or renamed away),
 *                   coalesced over {@link BURST_MS}, at most {@link MAX_PATHS} named (`"more":true` when there were more:
 *                   the reader re-lists everything). The first line says how far the watch reaches: `: watching`,
 *                   `: watching polled <n>` (the system's watches ran out — `ENOSPC`, `EMFILE` — so the host reads <n>
 *                   folders again every {@link POLL_MS} instead: changes arrive, later), `: watching partial <n>` (the
 *                   host could not watch <n> folders at all: {@link MAX_DIRS}, or the folder went) or
 *                   `: unavailable "<why>"` (the host cannot watch the project folder itself: nothing pretends it saw a
 *                   change; the stream stays open and silent). `: ping` every {@link PING_MS} keeps a proxy from closing it.
 *
 * One watch per folder of the project, made here and not by `fs.watch(dir, { recursive: true })`. Node's recursive
 * watch on Linux walks EVERY directory (a project's `node_modules` and `.git` too, tens of thousands of watches) and
 * reports a system that ran out of watches (`ENOSPC`) as silence. This walks the project's folders itself, skips `.git`
 * and `node_modules`, watches at most {@link MAX_DIRS}, adds a watch for a folder created while it runs, drops one for a
 * folder that went, and says when it could not make a watch. Every open stream shares the one watch per project
 * folder, and it closes with the last stream. It watches a hidden file (`.view.json`); it does not follow a symlinked folder.
 *
 * The host writes nothing here and reads nothing of a file: it only says a path changed. The page reads the file, through
 * the same door as any file. So the host watches an example project (read-only) the same way, and it never changes.
 */
import { watch, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export const BURST_MS = 120, PING_MS = 20000, MAX_PATHS = 200, MAX_DIRS = 2000, POLL_MS = 1500;
const IGNORED = new Set(['.git', 'node_modules']);

/** The project-relative path a watch name is, or null when it is not one to report (pure). */
export function watchedPath(name) {
    if (typeof name !== 'string' || !name)
        return null;
    const rel = name.split(path.sep).join('/').replace(/^\.\//, '');
    if (!rel || rel.startsWith('/') || rel.split('/').some(s => s === '..'))
        return null;
    return rel.split('/').some(s => IGNORED.has(s)) ? null : rel;
}

/**
 * `fs.watch` of one folder, or — when the system's watches or file descriptors are used up (`ENOSPC`, `EMFILE`, `ENFILE`;
 * inotify's limit is per user and other programs, an editor watching a whole repository, can spend all of it) — the same
 * folder read again every `everyMs`. A name that appeared, went or changed (its size or time) counts as a change.
 * The handle says which it is (`polled`). Any other error goes to the caller as a throw.
 */
export function watchOrPoll(dir, opts, cb, { everyMs = POLL_MS, open = watch } = {}) {
    try {
        return open(dir, opts, cb);
    }
    catch (e) {
        if (!['ENOSPC', 'EMFILE', 'ENFILE'].includes(e?.code))
            throw e;
    }
    const look = () => {
        const seen = new Map();
        try {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                let sig = entry.isDirectory() ? 'd' : '';
                if (!entry.isDirectory())
                    try {
                        const st = statSync(path.join(dir, entry.name));
                        sig = `${st.size}:${st.mtimeMs}`;
                    }
                    catch { sig = 'gone'; }
                seen.set(entry.name, sig);
            }
        }
        catch { /* the folder went: everything in it did */ }
        return seen;
    };
    let before = look();
    const timer = setInterval(() => {
        const now = look();
        for (const [name, sig] of now)
            if (!before.has(name))
                cb('rename', name);
            else if (before.get(name) !== sig)
                cb('change', name);
        for (const name of before.keys())
            if (!now.has(name))
                cb('rename', name);
        before = now;
    }, everyMs);
    timer.unref?.();
    return { polled: true, close: () => clearInterval(timer), on() { return this; } };
}

/**
 * Watchers of project folders, shared: `subscribe(dir, listener)` calls `listener({ paths, more })` for each burst of
 * changes under `dir` and returns { unavailable, partial, unsubscribe }. `unavailable`: why nothing is watched, else
 * null. `partial`: folders it could not watch. `polled`: folders it reads again on a timer, because the system's
 * watches are used up. The last listener to leave closes every watch. `open` is `fs.watch` (injectable for tests).
 * `closeAll()` ends every watch (the host closing).
 */
export function createWatches({ open = watchOrPoll, burstMs = BURST_MS, maxDirs = MAX_DIRS } = {}) {
    const watches = new Map(); // resolved dir → { listeners, pending, timer, handles, unavailable, partial, polled }
    function flush(w) {
        w.timer = null;
        const all = [...w.pending];
        w.pending.clear();
        if (!all.length)
            return;
        const event = { paths: all.slice(0, MAX_PATHS), ...(all.length > MAX_PATHS ? { more: true } : {}) };
        for (const l of [...w.listeners])
            try {
                l(event);
            }
            catch { /* a listener that throws is its stream's problem, not the watch's */ }
    }
    function note(w, rel) {
        w.pending.add(rel);
        w.timer ??= setTimeout(() => flush(w), burstMs);
    }
    function subdirs(abs) {
        try {
            return readdirSync(abs, { withFileTypes: true }).filter(e => e.isDirectory() && !e.isSymbolicLink() && !IGNORED.has(e.name)).map(e => e.name);
        }
        catch {
            return [];
        }
    }
    /**
     * Watch `abs` (project-relative `rel`) and every folder below it. Count a folder that cannot be watched; it is not
     * fatal.
     */
    function addTree(w, root, rel) {
        const stack = [rel];
        while (stack.length) {
            const r = stack.pop(), abs = r ? path.join(root, ...r.split('/')) : root;
            if (w.handles.has(r))
                continue;
            if (w.handles.size >= maxDirs) {
                w.partial++;
                continue;
            }
            let handle;
            try {
                handle = open(abs, { persistent: false }, (kind, name) => onEvent(w, root, r, kind, name == null ? null : String(name)));
            }
            catch (e) {
                if (r === '')
                    w.unavailable = `${e.code ?? 'error'}: ${e.message}`;
                else
                    w.partial++;
                continue;
            }
            handle.on?.('error', () => { w.partial++; w.handles.delete(r); try { handle.close(); } catch { } });
            if (handle.polled)
                w.polled++;
            w.handles.set(r, handle);
            for (const d of subdirs(abs))
                stack.push(r ? `${r}/${d}` : d);
        }
    }
    function onEvent(w, root, dirRel, kind, name) {
        if (!name)
            return;
        const rel = watchedPath(dirRel ? `${dirRel}/${name}` : name);
        if (!rel)
            return;
        note(w, rel);
        if (kind !== 'rename')
            return;
        // Watch a folder that appeared, and name its files: something may have written them before the watch was there.
        // Stop watching a folder that went.
        const abs = path.join(root, ...rel.split('/'));
        let isDir = false;
        try {
            isDir = statSync(abs).isDirectory();
        }
        catch {
            for (const key of [...w.handles.keys()])
                if (key === rel || key.startsWith(`${rel}/`)) {
                    try { w.handles.get(key).close(); } catch { }
                    w.handles.delete(key);
                }
            return;
        }
        if (isDir && !w.handles.has(rel)) {
            addTree(w, root, rel);
            const inside = [rel];
            while (inside.length) {
                const d = inside.pop();
                try {
                    for (const e of readdirSync(path.join(root, ...d.split('/')), { withFileTypes: true })) {
                        const child = watchedPath(`${d}/${e.name}`);
                        if (!child)
                            continue;
                        note(w, child);
                        if (e.isDirectory() && !e.isSymbolicLink())
                            inside.push(child);
                    }
                }
                catch { /* gone again */ }
            }
        }
    }
    function start(dir) {
        const w = { listeners: new Set(), pending: new Set(), timer: null, handles: new Map(), unavailable: null, partial: 0, polled: 0 };
        addTree(w, dir, '');
        return w;
    }
    const closeWatch = w => {
        clearTimeout(w.timer);
        for (const h of w.handles.values())
            try {
                h.close();
            }
            catch { }
        w.handles.clear();
        w.listeners.clear();
    };
    return {
        subscribe(dir, listener) {
            const key = path.resolve(dir);
            let w = watches.get(key);
            if (!w)
                watches.set(key, w = start(key));
            w.listeners.add(listener);
            return { unavailable: w.unavailable, partial: w.partial, polled: w.polled, folders: w.handles.size, unsubscribe() {
                    w.listeners.delete(listener);
                    if (w.listeners.size === 0 && watches.get(key) === w) {
                        watches.delete(key);
                        closeWatch(w);
                    }
                } };
        },
        get size() { return watches.size; },
        closeAll() {
            for (const w of watches.values())
                closeWatch(w);
            watches.clear();
        }
    };
}

/**
 * Serves one `GET /fs/watch` stream on `res` for the folders `folders` ([{ path, dir }]: the folder as the request named
 * it, and where it is): headers, a line per folder saying how far its watch reaches (`: <path>: watching` …), each
 * burst as an event that names its folder (`{"path":"<path>","paths":[…]}`, the paths relative to that folder), a
 * ping every {@link PING_MS}. A page watches all its folders of a drive over one stream: a browser holds six
 * connections to a host. It releases everything when the client goes away.
 */
export function serveWatch(watches, folders, req, res, { pingMs = PING_MS } = {}) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const subs = folders.map(({ path: at, dir }) => {
        const sub = watches.subscribe(dir, event => res.write(`data: ${JSON.stringify({ path: at, ...event })}\n\n`));
        res.write(`: ${at}: ${sub.unavailable ? `unavailable ${JSON.stringify(sub.unavailable)}` : sub.partial ? `watching partial ${sub.partial}` : sub.polled ? `watching polled ${sub.polled}` : 'watching'}\n\n`);
        return sub;
    });
    const ping = setInterval(() => res.write(': ping\n\n'), pingMs);
    ping.unref?.();
    const done = () => { clearInterval(ping); for (const sub of subs.splice(0)) sub.unsubscribe(); };
    req.on('close', done);
    res.on('close', done);
}

/**
 * A STARTUP FILE AN AGENT'S TURN MAKES OR REPOINTS IS UNDONE (docs/agent-clis.md § what an agent writes does not run
 * as the person).
 *
 * Linux's confinement holds a startup file by a read-only bind (./agent-sandbox.mjs). A bind needs a file at its path,
 * and bubblewrap makes one in the person's real home: an empty `~/.bash_profile` made where only `~/.profile` is would
 * change which file bash reads. A startup file that is a symbolic link (a dotfiles manager's) is held at its target, and
 * the link itself is an entry of the home, which stays writable. So the host judges those paths instead:
 *
 *   at the first start    what is at each one (`stateOf`): nothing, or a link and where it points
 *   while any runs        a watch of the home's folder: a name made or changed there is judged at once
 *   at each end           every one is judged again (a path deeper than the home's folder is judged only here)
 *
 * A path that has something it did not have, or a link that points elsewhere or is gone, is undone: what is there now
 * goes to the Trash of its drive (`Trash/<when>/<path in the drive>`, where the Trash panel restores it), and the link
 * is made again. Each undo is one record in the user level's writes.jsonl under the agent's principal
 * (`action: 'agent_startup_file'`), and the session that was running hears of it (its turn's stream says so).
 *
 *   createStartupGuard({ paths, home, trashOf, record, log }) → { begin(who, fields) → session, end(session) → undone }
 *     paths(): the startup paths, files and folders (personStartup). trashOf(p, now) → where `p` goes in the Trash.
 *     undone: [{ path, was: 'none' | 'link', link?, trash? }] that the session saw, from its start or its last `take`.
 *     take(session): the same, so far; a terminal's session reports at each turn.
 */
import { watch } from 'node:fs';
import { cp, lstat, mkdir, readlink, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';

export const AGENT_STARTUP_FILE = 'agent_startup_file';

/** What is at `p`, not following a link: nothing, a link and what it names, or something else. */
async function stateOf(p) {
    const s = await lstat(p).catch(() => null);
    if (!s) return { kind: 'none' };
    if (s.isSymbolicLink()) return { kind: 'link', to: await readlink(p).catch(() => null) };
    return { kind: 'other' };
}
const same = (a, b) => a.kind === b.kind && (a.kind !== 'link' || a.to === b.to);

/** Moves `p` to `to`; across file systems, a copy (links kept as links) and then the removal. */
async function moveAway(p, to) {
    await mkdir(path.dirname(to), { recursive: true });
    try { await rename(p, to); }
    catch (e) {
        if (e.code !== 'EXDEV') throw e;
        await cp(p, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
        await rm(p, { recursive: true, force: true });
    }
}

export function createStartupGuard({ paths, trashOf, record, log = () => { }, now = () => Date.now(), home }) {
    /** path → its state at the first start: only what a bind cannot hold (nothing there, or a link). */
    let before = null, watcher = null, chain = Promise.resolve(), ready = null;
    const live = [];

    async function judge(p) {
        const was = before?.get(p);
        if (!was) return;
        const is = await stateOf(p);
        if (same(was, is)) return;
        let trash;
        if (is.kind !== 'none') { trash = trashOf(p, now()); await moveAway(p, trash); }
        if (was.kind === 'link') await symlink(was.to, p).catch(e => log(`[agents] ${p}: the link to ${was.to} was not made again: ${e.message}`));
        const entry = { path: p, was: was.kind, ...(was.kind === 'link' ? { link: was.to } : {}), ...(trash ? { trash } : {}) };
        for (const s of live) s.undone.push(entry);
        const [first, ...others] = live;
        if (first) await record(first.who, { action: AGENT_STARTUP_FILE, ...entry, ...first.fields, ...(others.length ? { with: others.map(s => s.who.principal) } : {}) });
    }
    // One judgement at a time: a watch's events and an end's look may name one path together.
    const queue = ps => (chain = chain.then(async () => { for (const p of ps) await judge(p).catch(e => log(`[agents] ${p}: a startup file was not judged: ${e.message}`)); }));

    async function note() {
        const { files, dirs } = paths();
        before = new Map();
        for (const p of files) { const s = await stateOf(p); if (s.kind !== 'other') before.set(p, s); }
        // A folder that is not there is made by the confinement (empty) and held: only a linked one is judged.
        for (const p of dirs) { const s = await stateOf(p); if (s.kind === 'link') before.set(p, s); }
        try {
            watcher = watch(home, { persistent: false }, (_, name) => { if (name) { const p = path.join(home, String(name)); if (before?.has(p)) queue([p]); } });
            watcher.on('error', () => { });
        }
        catch { watcher = null; }
    }

    return {
        async begin(who, fields = {}) {
            const session = { who, fields, undone: [] };
            // The first session notes what is there; one that starts meanwhile waits for that, so there is one note.
            if (!live.length) ready = note();
            live.push(session);
            await ready;
            return session;
        },
        async take(session) { await queue([...before?.keys() ?? []]); return session.undone.splice(0); },
        async end(session) {
            await queue([...before?.keys() ?? []]);
            const i = live.indexOf(session);
            if (i >= 0) live.splice(i, 1);
            if (!live.length) { watcher?.close(); watcher = null; before = null; }
            return session.undone.splice(0);
        },
    };
}

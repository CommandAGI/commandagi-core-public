/**
 * This page's sync runner (docs/sync.md § the runner). On the site with no host, each pair of `browser.sync` is a
 * folder of this browser's storage (`browser://…`) and a folder of the account's cloud Drive; the page runs their rounds
 * while it is open. Sync has no view: two edits of one file settle themselves (docs/sync.md § rule 1), so there is
 * nothing to show and nothing to ask.
 *
 * A round runs when the page opens, each minute while the page is in view, and once the saves of a burst settle
 * (`changed`, told by the drive's `onWrite`), as the host's watch starts one. The first round asks the browser to keep
 * the storage (navigator.storage.persist).
 *   pairs       () → the `browser.sync` setting
 *   id          this browser's replica id (replica.js)
 *   root        () → the origin's storage (navigator.storage.getDirectory())
 *   home        drive address → the account source the page is signed in to there (writable), or null
 *   bases       earlier versions by content id, for three-way merges (files.js pageBases: this browser's IndexedDB)
 */
import { parseAddress } from '../../domain/world/addresses.js';
import { accountReplica, syncPair, pairScope } from '../../runtime/adapters/sync.js';
import { browserReplica, keepStorage } from '../../runtime/adapters/browser-sync.js';
import { pageBases } from '../../runtime/adapters/files.js';

export const ROUND_EVERY_MS = 60_000, AFTER_SAVE_MS = 1_500;

export function pageRunner({ pairs, id, root, home, storage = globalThis.navigator?.storage, bases = pageBases(), everyMs = ROUND_EVERY_MS, afterSaveMs = AFTER_SAVE_MS }) {
    const saved = new Set();
    let chain = Promise.resolve(), busy = 0, kept = null, again = null;
    async function round(pair) {
        const w = parseAddress(pair.with), source = home(w.drive);
        if (!source)
            return;
        kept ??= keepStorage(storage);
        await kept;
        const here = await browserReplica({ id, root: await root(), folder: parseAddress(pair.folder).path, storage });
        // The versions this browser kept (IndexedDB, by content id) are the bases of a three-way merge.
        await syncPair(here, accountReplica(source, { folder: w.path }), { scope: pairScope(pair), bases });
    }
    const pass = (folder = null) => {
        busy++;
        const p = chain.then(async () => {
            for (const pair of (pairs() ?? []).filter(x => !folder || x.folder === folder))
                // A round that stops is tried again at the next one; nobody is told.
                await round(pair).catch(() => { });
        }).finally(() => { busy--; });
        chain = p.catch(() => { });
        return p;
    };
    const tick = () => { if (!busy && globalThis.document?.visibilityState !== 'hidden' && pairs()?.length) void pass(); };
    const timer = setInterval(tick, everyMs);
    setTimeout(tick, 0);
    /** The folders of the pairs that hold `path` (a path in `browser://`). */
    const holding = path => (pairs() ?? []).filter(p => {
        const dir = parseAddress(p.folder).path;
        return !dir || path === dir || path.startsWith(dir + '/');
    }).map(p => p.folder);
    return {
        now: folder => pass(folder),
        /**
         * A file of `browser://` was saved (or removed, or renamed): a round of each pair that holds it, once the burst
         * settles. Rounds stay one at a time (the same chain); a round's own writes do not come through here.
         */
        changed(path) {
            for (const f of holding(path))
                saved.add(f);
            if (!saved.size)
                return;
            clearTimeout(again);
            again = setTimeout(() => {
                const folders = [...saved];
                saved.clear();
                for (const f of folders)
                    void pass(f);
            }, afterSaveMs);
        },
        close: () => { clearInterval(timer); clearTimeout(again); },
    };
}

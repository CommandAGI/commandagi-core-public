/**
 * A guest keeps what a prompt made (docs/worlds-and-runs.md § keep it: sign up). A guest's prompt opens a design in the
 * guest's home, this browser's storage (`browser://`). The thread offers once to keep it: sign up, and the browser
 * drive merges into the account's Drive at the same paths, by the sync rules (docs/sync.md § rule 1: a three-way merge
 * where edits do not overlap, else the newer is the file and the other goes to the Trash). The thread and its records
 * are files of that drive, so they move with it. Then the guest lands on the same design, open, and every open pane on
 * the browser drive points at the account's copy at the same path (repointPanes). Refs still resolve: a design names
 * its shipped definitions by absolute address (`cloud://home/user-commandagi/global/…`) and a run's `of` is relative, so neither changes.
 *
 * The offer is the thread's: the shell hands it to the thread page of the prompt's run (app.js runServices `keep`).
 *
 * The offer stores the wish (`INTENT`: the path of the design), because signing up leaves the page. At the next
 * opening, signed in, the page merges and opens the design.
 *
 * Nothing is lost: the merge removes no file from the browser drive (a file the account's newer copy replaces is kept
 * in its Trash). A merge that stops keeps the browser drive, the wish stays, and the person is told so.
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { accountReplica, syncPair, pairScope } from '../../runtime/adapters/sync.js';
import { browserReplica } from '../../runtime/adapters/browser-sync.js';
import { pageBases } from '../../runtime/adapters/files.js';
import { address } from '../../domain/world/addresses.js';

export const INTENT = 'commandagi-keep-guest', OFFERED = 'commandagi-keep-offered';

const storageOf = () => { try { return globalThis.localStorage; } catch { return null; } };

/**
 * The offer, or null when it was made before (once for a browser). `path`: the design the prompt opened, in the
 * browser drive. The sign-up link remembers the wish when it is followed. `signUp`: the site's sign-up address.
 * `onDone`: called when the person says "not now", so the thread drops the offer.
 */
export function keepOffer({ path, signUp = '/signup', storage = storageOf(), back = '/', onDone = () => { } }) {
    if (!path || !storage || storage.getItem(OFFERED))
        return null;
    storage.setItem(OFFERED, '1');
    const text = l10n('workbench.ui.keep-it-sign-up', 'Keep it: sign up');
    const root = h('div', { class: 'keep-offer', role: 'status', 'data-keep-offer': path },
        h('span', { class: 'keep-offer-text' }, text),
        h('a', {
            class: 'button primary keep-offer-sign-up', href: `${signUp}?callbackUrl=${encodeURIComponent(back)}`, title: text, 'aria-label': text,
            onclick: () => storage.setItem(INTENT, JSON.stringify({ path, at: Date.now() })),
        }, icon('user-plus')),
        h('button', {
            type: 'button', class: 'keep-offer-dismiss', title: l10n('workbench.ui.not-now', 'Not now'), 'aria-label': l10n('workbench.ui.not-now', 'Not now'),
            onclick: () => { root.remove(); onDone(); },
        }, icon('x')));
    return root;
}

/** The design a guest asked to keep, or null. */
export function keepWish(storage = storageOf()) {
    try {
        const wish = JSON.parse(storage?.getItem(INTENT) ?? 'null');
        return typeof wish?.path === 'string' && wish.path ? wish : null;
    }
    catch { return null; }
}
export const forgetWish = (storage = storageOf()) => storage?.removeItem(INTENT);

/** The top-level names of a listing that a guest made: not the user level's `.commandagi`, which is the account's own. */
const guestScope = entries => [...new Set(Object.keys(entries).map(p => p.split('/')[0]))].filter(name => name && !name.startsWith('.')).sort();

/**
 * Merge the browser drive into the account's Drive. `guest` and `account` are replicas (browserReplica, accountReplica).
 * → { ok: true, report } or { ok: false, why }. A merge that stops, fails a file or throws loses nothing: the sync rule
 * never deletes a loser (it goes to the Trash of the side that lost), and the browser drive keeps every other file.
 */
export async function mergeGuestDrive({ guest, account, bases = pageBases() }) {
    try {
        const scope = guestScope((await guest.listing({})).entries);
        if (!scope.length)
            return { ok: true, report: null };
        const report = await syncPair(guest, account, { scope: pairScope({ scope }), bases });
        if (report.stopped)
            return { ok: false, why: report.stopped, report };
        if (report.failed.length)
            return { ok: false, why: report.failed.map(f => `${f.path}: ${f.message}`).join('; '), report };
        return { ok: true, report };
    }
    catch (e) {
        return { ok: false, why: e?.message ?? String(e) };
    }
}

/**
 * The page's merge after a sign-up or sign-in: the wish, if any, merged and forgotten. → null with no wish, else
 * { ok, path, why }. `source`: the account's writable home source.
 */
export async function keepGuestWork({ source, id, root = () => globalThis.navigator.storage.getDirectory(), guest = null, storage = storageOf(), bases = pageBases() }) {
    const wish = keepWish(storage);
    if (!wish)
        return null;
    try {
        const done = await mergeGuestDrive({ guest: guest ?? await browserReplica({ id, root: await root() }), account: accountReplica(source), bases });
        if (done.ok)
            forgetWish(storage);
        return { ...done, path: wish.path };
    }
    catch (e) {
        return { ok: false, why: e?.message ?? String(e), path: wish.path };
    }
}

/** A path the merge moved: everything but the dot folders, the user level `.commandagi/` among them (guestScope). */
const merged = path => !String(path ?? '').split('/')[0].startsWith('.');

/**
 * After the merge, the open panes on the guest's drive (`from`: its id, `browser://`) point at the account's home
 * (`to`) at the same path: a pane's drive, a world pane's world address and the explorer's open folders. A pane in a
 * dot folder stays: it was not merged. `tabs`: the shell's tabs ({ panes }). → the number of panes moved.
 */
export function repointPanes(tabs, { from, to }) {
    const rehome = a => typeof a === 'string' && a.startsWith(from) && merged(a.slice(from.length)) ? address(to, a.slice(from.length)) : a;
    let moved = 0;
    for (const pane of tabs.flatMap(t => Object.values(t.panes ?? {}))) {
        if (pane.source !== from || !merged(pane.cwd) || !merged(pane.selected))
            continue;
        pane.source = to;
        if (pane.world)
            pane.world = rehome(pane.world);
        if (pane.tree)
            pane.tree = Object.fromEntries(Object.entries(pane.tree).map(([k, v]) => [k.startsWith(`${from}:`) ? `${to}:${k.slice(from.length + 1)}` : k, v]));
        moved++;
    }
    return moved;
}

/** What a person is told when the merge stopped: the browser drive is whole, and the next opening tries again. */
export const keptWords = why => l10n('workbench.ui.your-files-are-still-in-this-browser', 'Your files are still in this browser, and nothing was lost. They were not merged into your account yet: {why}. The next opening of this page tries again.', { why });

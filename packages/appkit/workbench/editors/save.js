/* Shared save rules for editors.
   - An editor writes nothing without an explicit click (or Ctrl/Cmd+S, which is the same explicit action).
   - A source can write only when it exposes write(path, bytes, { expect }); otherwise the editor offers a download.
   - Every write names the version it replaces: the version the editor read (files.js), or null for a new file.
   - Two edits of one file settle themselves, and nobody is asked (docs/sync.md § sync is invisible; owner,
     2026-10-28): a save that meets a newer version (an agent, another pane, another program, another person) merges
     both edits when they changed different lines (mergeEdits, from the version the editor's edits started on);
     otherwise this save, the edits the person is looking at, is the file, and the version it replaces goes to the
     drive's Trash first (`Trash/<when> <8 hex>/<path>`), where it is restored like any deleted file.
   - Unsaved edits survive a re-render of the pane as in-memory drafts (never persisted). */
import { h, button, download } from '../dom.js';
import { changedElsewhere } from '../../../runtime/adapters/files.js';
import { mergeEdits } from '../../../domain/world/multiplayer.js';
import { keepIn } from '../../../runtime/adapters/sync.js';
import { l10n } from '../i18n.js';

/**
 * Told when a save met another person's edit of other lines and kept both (docs/sync.md § multiplayer): the shell writes
 * one quiet line in its events. Nothing is asked and nothing pops up; the part or page already shows the merge.
 */
let mergedSave = () => { };
export const onMergedSave = f => { mergedSave = typeof f === 'function' ? f : () => { }; };

export const canWrite = source => typeof source?.write === 'function';
export const editedName = name => /\.[^./]+$/.test(name) ? name.replace(/(\.[^./]+)$/, '.edited$1') : name + '.edited';
export const siblingPath = (path, name) => path.split('/').slice(0, -1).concat(name).join('/');

export function ensureEditorStyles() {
    const href = new URL('../editors.css', import.meta.url).href;
    if ([...document.querySelectorAll('link[rel=stylesheet]')].some(l => l.href === href))
        return Promise.resolve();
    const link = h('link', { rel: 'stylesheet', href });
    const ready = new Promise(res => { link.onload = res; link.onerror = res; });
    document.head.append(link);
    return ready;
}

const drafts = new Map();
export const draftKey = (source, path, name) => `${source?.id ?? 'none'}:${path ?? name}`;
export const getDraft = key => drafts.get(key);
/** The number of kept editor sessions that hold unsaved edits (a reload would lose them). */
export const dirtyDrafts = () => [...drafts.values()].filter(v => v.dirty).length;
/** Above a small cap, sessions of clean files are evicted. A session with unsaved edits is never evicted. */
export function setDraft(key, value) {
    drafts.delete(key);
    if (value === undefined)
        return;
    drafts.set(key, value);
    const clean = [...drafts].filter(([, v]) => !v.dirty);
    for (const [k] of clean.slice(0, Math.max(0, clean.length - 8)))
        drafts.delete(k);
}

/** A modal choice built from DOM. choices: [{ label, value, tone? }]. Resolves the chosen value or null. */
export function choose({ title, message, choices }) {
    return new Promise(resolve => {
        const dlg = h('dialog', { class: 'ed-dialog' });
        const done = value => { dlg.close(); dlg.remove(); resolve(value); };
        dlg.append(h('div', { class: 'ed-dialog-title' }, title), ...[].concat(message).map(m => h('p', {}, m)), h('div', { class: 'ed-dialog-actions' }, choices.map(c => button(c.label, () => done(c.value), { class: c.tone ?? '' })), button(l10n('workbench.ui.cancel', 'Cancel'), () => done(null))));
        dlg.addEventListener('cancel', e => { e.preventDefault(); done(null); });
        document.body.append(dlg);
        dlg.showModal();
    });
}

export const sameBytes = (a, b) => { if (a.byteLength !== b.byteLength)
    return false; const x = new Uint8Array(a), y = new Uint8Array(b); for (let i = 0; i < x.length; i++)
    if (x[i] !== y[i])
        return false; return true; };

/**
 * How an editor takes up the session it kept over the bytes its source holds now (the text editor's rule, for the
 * document and table editors). The bytes unchanged: the session, as it was. The bytes changed under unsaved edits: the
 * session too, and `changed`: the edits are never dropped for another program's write, the editor says the file
 * changed, and its save names the version the edits were made on (`session.version`), so it asks before it replaces
 * the change. The bytes changed with nothing unsaved: no session, so the file's version shows.
 */
export function resumeOf(session, bytes) {
    if (!session)
        return null;
    if (sameBytes(session.original, bytes))
        return { session, changed: !!session.changedOnDisk };
    return session.dirty ? { session, changed: true } : null;
}

/** The text of two edits merged from the version both started on (mergeEdits), or null: not text, no base, or one
 *  place with two edits. `mine` is the save, `theirs` the file now; at one place what was saved first comes first. */
export function settleText(base, mine, theirs) {
    const [b, m, t] = [base, mine, theirs].map(x => (x ? textOf(new Uint8Array(x)) : null));
    if (b === null || m === null || t === null)
        return null;
    const out = mergeEdits(b, m, t);
    return out.clean ? new TextEncoder().encode(out.text) : null;
}
/**
 * Write `bytes` over `path`, which this editor read at `version` (null: it expects no file there) and whose bytes then
 * were `base` (when the editor kept them; a live source finds them itself, `bytesAt`). A save that meets a newer
 * version settles itself, with nobody asked: the edits merge when they touch other lines, else this save is the file
 * and the version it replaces is kept in the Trash first (`replaced`: where). A file that is gone takes this save.
 * → { path, version, merged?, bytes?, replaced? }. `bytes` is what was written when it is not the editor's own text
 * (a merge with another program's edit): the editor shows it. In a live session the editor keeps its own text (its
 * next save merges again, docs/sync.md § multiplayer).
 */
export async function writeInPlace({ source, path, name = path.split('/').pop(), bytes, version = null, base = null }) {
    let expect = version ?? null, replaced = null, own = null;
    const live = typeof source?.live === 'function';
    for (let tries = 0;; tries++) {
        try {
            const r = await source.write(path, bytes, { expect });
            if (own && live) {
                // The editor still holds its own text, not the merged one. So the version it holds is its own text's: its
                // next save meets the merged file and merges again from its own text, and it reads the file again meanwhile.
                const mine = await hex(own);
                source.merged?.(path, mine, own);
                mergedSave({ path, name });
                return { path, version: mine, merged: true };
            }
            if (own)
                mergedSave({ path, name });
            return { path, version: r?.version ?? null, ...(own ? { merged: true, bytes } : {}), ...(replaced ? { replaced } : {}) };
        }
        catch (e) {
            if (!changedElsewhere(e) || tries >= 8)
                throw e;
            const now = await source.read(path).catch(() => null);
            if (!now?.bytes) {
                expect = null;
                continue;
            }
            const from = base ?? (expect !== null && typeof source.bytesAt === 'function' ? await source.bytesAt(expect).catch(() => null) : null);
            const merged = expect === null ? null : settleText(from, own ?? bytes, now.bytes);
            if (merged) {
                own ??= bytes;
                bytes = merged;
            }
            else
                replaced = await keepIn(source, path, new Uint8Array(now.bytes), { id: now.version ?? await hex(now.bytes), now: Date.now() });
            // The file now is the base of a later merge of this same save.
            base = now.bytes;
            expect = now.version ?? null;
        }
    }
}
const textOf = bytes => { try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
catch {
    return null;
} };
const hex = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
/** Write to a sibling name: in place over a file that this editor wrote (`owned`: path → version), else as a new file; a file there that it did not write is kept in the Trash first. → the path. */
export async function writeSibling({ source, path, name, bytes, ownedPaths }) {
    const target = siblingPath(path, name);
    const r = await writeInPlace({ source, path: target, name, bytes, version: ownedPaths.get(target) ?? null });
    if (!r)
        return null;
    ownedPaths.set(target, r.version);
    return target;
}
export const downloadBytes = (name, bytes, type) => download(name, bytes, type);

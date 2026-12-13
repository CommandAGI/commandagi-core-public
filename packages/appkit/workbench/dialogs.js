/**
 * The shell's two modal questions, in its own style (the `ed-dialog` of editors.css): a yes/no and a one-line answer.
 * Old commandagi editors ask through appkit-ui's confirmSheet/promptSheet; the React host routes those here, so every
 * question that a pane asks looks the same. Both resolve and never reject: false / null when the person dismisses them.
 */
import { fileName } from './file-names.js';
import { h, button, twinOf } from './dom.js';
import { ensureEditorStyles } from './editors/save.js';
import { l10n } from './i18n.js';
import { dictation } from './dictation.js';
import { icon } from './icons.js';

/**
 * The focus and the selection now, and how to put them back: a caret in a page's text survives a question asked and a
 * redraw of the shell. They are put back only when nothing else took the focus meanwhile.
 */
export function keepFocus() {
    const el = document.activeElement, sel = globalThis.getSelection?.();
    // A caret in editable text is kept as character offsets in the element: an editor may write the element's text
    // again meanwhile (new text nodes, the same words).
    const range = el instanceof HTMLElement && el.isContentEditable && sel?.rangeCount && el.contains(sel.getRangeAt(0).startContainer) ? sel.getRangeAt(0) : null;
    const offsetOf = (node, offset) => { const r = document.createRange(); r.setStart(el, 0); r.setEnd(node, offset); return r.toString().length; };
    const kept = range ? { start: offsetOf(range.startContainer, range.startOffset), end: offsetOf(range.endContainer, range.endOffset) } : null;
    const pointAt = at => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(), seen = 0; n; n = walk.nextNode()) {
            if (seen + n.length >= at)
                return [n, at - seen];
            seen += n.length;
        }
        return [el, el.childNodes.length];
    };
    const restore = () => {
        // A redraw may have put a new element at its place (a rail's button): the focus goes to that one.
        const at = twinOf(el);
        if (!(at instanceof HTMLElement) || at === document.body)
            return;
        const now = document.activeElement;
        if (now && now !== document.body && now !== at)
            return;
        at.focus({ preventScroll: true });
        if (kept && at === el) {
            const r = document.createRange();
            r.setStart(...pointAt(kept.start));
            r.setEnd(...pointAt(kept.end));
            sel.removeAllRanges();
            sel.addRange(r);
        }
    };
    // Nothing held the focus: there is nothing to put back (a redraw that began while another redraw had dropped the
    // focus sees the page body here, and must not forget what the first one kept).
    restore.empty = !(el instanceof HTMLElement) || el === document.body;
    return restore;
}
function modal(build) {
    return new Promise(resolve => {
        void ensureEditorStyles();
        const dlg = h('dialog', { class: 'ed-dialog' }), restore = keepFocus();
        const done = value => { if (!dlg.open)
            return; dlg.close(); dlg.remove(); restore(); resolve(value); };
        build(dlg, done);
        dlg.addEventListener('cancel', e => { e.preventDefault(); done(null); });
        document.body.append(dlg);
        dlg.showModal();
    });
}
/** { title, body?, confirmLabel?, cancelLabel?, danger? } → true when confirmed. */
export async function confirmDialog({ title, body, confirmLabel, cancelLabel, danger = false }) {
    return !!await modal((dlg, done) => dlg.append(h('div', { class: 'ed-dialog-title' }, title), ...(body ? [h('p', {}, body)] : []),
        h('div', { class: 'ed-dialog-actions' }, button(confirmLabel ?? (danger ? l10n('workbench.ui.delete', 'Delete') : l10n('workbench.ui.confirm', 'Confirm')), () => done(true), { class: danger ? 'danger' : 'primary' }), button(cancelLabel ?? l10n('workbench.ui.cancel', 'Cancel'), () => done(false)))));
}
/**
 * { title, body?, placeholder?, initialValue?, confirmLabel?, check?(value) → error | null, required? } → the answer, or
 * null. `required: false` takes an empty answer ('').
 */
export function promptDialog({ title, body, placeholder = '', initialValue = '', confirmLabel = 'save', check = () => null, dictate = false, required = true }) {
    return modal((dlg, done) => {
        const input = h('input', { value: initialValue, placeholder, 'aria-label': title, style: { width: '100%' } }), error = h('p', { class: 'ed-dialog-error', role: 'alert' });
        // `dictate`: the prompt bar's mic beside the field (dictation.js): the words go in at the caret and stay editable.
        const mic = dictate ? dictation({ field: () => input, onInput: () => { } }) : null;
        const submit = () => { const v = input.value.trim(), problem = v ? check(v) : required ? l10n('workbench.ui.a-value-is-needed', 'A value is needed') : null; if (problem)
            error.textContent = problem;
        else {
            void mic?.stop();
            done(v);
        } };
        input.addEventListener('keydown', e => { if (e.key === 'Enter') {
            e.preventDefault();
            submit();
        } });
        dlg.append(h('div', { class: 'ed-dialog-title' }, title), ...(body ? [h('p', {}, body)] : []), mic ? h('div', { class: 'ed-dialog-dictate' }, input, mic.button(), mic.note()) : input, error, h('div', { class: 'ed-dialog-actions' }, dictate ? h('button', { type: 'button', class: 'send-round', onClick: submit, title: confirmLabel, 'aria-label': confirmLabel }, icon('arrow-up', 14)) : button(confirmLabel, submit, { class: 'primary' }), button(l10n('workbench.ui.cancel', 'Cancel'), () => done(null))));
        requestAnimationFrame(() => { input.focus(); const dot = initialValue.lastIndexOf('.'); input.setSelectionRange(0, dot > 0 ? dot : initialValue.length); });
    });
}
/**
 * Pick a file anywhere (docs/addresses.md § the lists, "browse…"): a drive, then folders, then a file that `accept(name)`
 * takes; or a ref or address typed in. `drives` [{ id: address, name }], `start` { drive, path } (a folder),
 * `list(drive, path)` → entries ({ name, path, kind }). → the typed text, or `{ drive, path }` of the file picked, or null.
 * `folder`: a folder is picked instead: the one shown when nothing is typed (files are listed, not chosen).
 */
export function fileDialog({ title, body, drives, start, list, accept = () => true, initialValue = '', confirmLabel = l10n('workbench.ui.choose', 'Choose'), folder = false }) {
    return modal((dlg, done) => {
        let drive = drives.some(d => d.id === start?.drive) ? start.drive : drives[0]?.id, dir = drive === start?.drive ? start.path ?? '' : '', seq = 0;
        const pick = h('select', { 'aria-label': l10n('workbench.ui.drive', 'Drive') }, drives.map(d => h('option', { value: d.id, selected: d.id === drive }, d.name)));
        const crumbs = h('div', { class: 'ed-dialog-crumbs' }), rows = h('div', { class: 'ed-dialog-files', role: 'listbox', style: { maxHeight: '320px', overflowY: 'auto' } });
        // The dialog's width, not the list's: a list wider than the dialog's content drew a horizontal scroll bar.
        dlg.style.width = 'min(460px, calc(100vw - 32px))';
        const input = h('input', { value: initialValue, placeholder: l10n('workbench.ui.or-a-path-or-an-address', 'or a path or an address'), 'aria-label': title, style: { width: '100%' } }), error = h('p', { class: 'ed-dialog-error', role: 'alert' });
        const draw = async () => {
            const mine = ++seq, segs = dir.split('/').filter(Boolean);
            crumbs.replaceChildren(...[{ name: drives.find(d => d.id === drive)?.name ?? drive, path: '' }, ...segs.map((name, i) => ({ name, path: segs.slice(0, i + 1).join('/') }))].map(c => button(c.name, () => { dir = c.path; void draw(); }, { class: 'quiet' })));
            rows.replaceChildren(h('p', { class: 'muted' }, l10n('workbench.ui.loading-ellipsis', 'Loading…')));
            let entries;
            try {
                entries = await list(drive, dir);
            }
            catch (e) {
                if (mine === seq)
                    rows.replaceChildren(h('p', { class: 'ed-dialog-error' }, e.message));
                return;
            }
            if (mine !== seq)
                return;
            const shown = [...entries].filter(e => e.kind === 'directory' || accept(e.name)).sort((a, b) => (a.kind !== 'directory') - (b.kind !== 'directory') || a.name.localeCompare(b.name));
            rows.replaceChildren(...(shown.length ? shown.map(e => button(e.kind === 'directory' ? '▸ ' + e.name : fileName(e.path ?? e.name, { among: shown.filter(x => x.kind !== 'directory').map(x => x.path ?? x.name) }), () => { if (e.kind === 'directory') {
                    dir = e.path;
                    void draw();
                }
                else if (!folder)
                    done({ drive, path: e.path }); }, { class: 'quiet', role: 'option', disabled: folder && e.kind !== 'directory', style: { display: 'block', width: '100%', textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis' } })) : [h('p', { class: 'muted' }, folder ? l10n('workbench.ui.no-folder-inside-this-one', 'No folder inside this one') : l10n('workbench.ui.nothing-to-choose-here', 'Nothing to choose here'))]));
        };
        pick.addEventListener('change', () => { drive = pick.value; dir = ''; void draw(); });
        const submit = () => { const v = input.value.trim(); if (v)
            done(v);
        else if (folder)
            done({ drive, path: dir });
        else
            error.textContent = l10n('workbench.ui.a-value-is-needed', 'A value is needed'); };
        input.addEventListener('keydown', e => { if (e.key === 'Enter') {
            e.preventDefault();
            submit();
        } });
        dlg.append(h('div', { class: 'ed-dialog-title' }, title), ...(body ? [h('p', {}, body)] : []), pick, crumbs, rows, input, error, h('div', { class: 'ed-dialog-actions' }, button(confirmLabel, submit, { class: 'primary' }), button(l10n('workbench.ui.cancel', 'Cancel'), () => done(null))));
        void draw();
    });
}

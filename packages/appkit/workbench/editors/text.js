/** Plain text editor for any text file (and the fallback for unknown text formats): line numbers, find (Ctrl/Cmd+F),
 * soft wrap, explicit save through ctx.save (Ctrl/Cmd+S). It has no toolbar row: find, wrap and save lead the pane's ⋯
 * menu, and the unsaved dot sits beside the file's name (chrome.js headerActions). Non-text bytes get the hex view
 * instead. Unsaved edits survive pane re-renders only in memory (save.js drafts); the editor never persists them. */
import { h, button, tool, notice } from '../dom.js';
import { looksText } from '../../../domain/world/editors.js';
import { draftKey, getDraft, setDraft, sameBytes } from './save.js';
import { binaryView } from './binary.js';
import { kb, headerActions } from './chrome.js';
import { showKey } from '../keybindings.js';
import { l10n } from '../i18n.js';
const EDIT_LIMIT = 5 * 1048576, VIEW_LIMIT = 2000000;
// Text editor and Code editor are separate, mostly-overlapping/enveloping apps:
// - `text` (this lightweight plain-text editor) is the default for plain text, logs, and drill files (`.txt`, `.text`,
//   `.log`, `.drl`) and the fallback for unknown text files, while also remaining available via "Open with" for source
//   and config files (and as the offline/unbundled fallback when no app bundle is loaded).
// - `code` (the full CodeMirror IDE app in apps.json) is the default for source code, markup, and config files (`.ts`,
//   `.tsx`, `.js`, `.py`, `.rs`, `.json`, `.yaml`, ...) and envelops plain text files via "Open with".
const TEXT = ['.txt', '.text', '.json', '.jsonl', '.py', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.rs', '.go', '.sql', '.css', '.scss', '.html', '.htm', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.sh', '.scad', '.gcode', '.nc', '.tap', '.kicad_pcb', '.kicad_sch', '.kicad_pro', '.csv', '.tsv', '.md', '.markdown', '.svg', '.obj', '.gbr', '.gtl', '.gbl', '.gts', '.gbs', '.gto', '.gbo', '.gm1', '.drl', '.log'];
export default {
    id: 'text', name: 'Text editor', extensions: TEXT, defaults: ['.txt', '.text', '.log', '.drl'], fallback: 'text', capabilities: { edit: true },
    mount(container, file, ctx) {
        if (file.bytes.byteLength && !looksText(file.bytes))
            return binaryView(container, file, ctx, l10n('workbench.ui.not-text-nul-bytes-or-invalid', 'Not text (NUL bytes or invalid UTF-8); showing the first 512 bytes.'));
        const big = file.bytes.byteLength > EDIT_LIMIT, key = 'text|' + draftKey(ctx.source, ctx.path, file.name);
        let source = new TextDecoder().decode(file.bytes);
        if (big)
            source = source.slice(0, VIEW_LIMIT);
        // A draft with unsaved edits comes back even when the file changed on disk since (a redraw reads the file
        // again): the edits stay on the version they were made on, and merge with the file's (changedOnDisk below). A
        // draft without edits gives way to the file.
        const session = getDraft(key), same = !!session && sameBytes(session.original, file.bytes), resume = same || !!session?.dirty;
        if (resume && !same)
            ctx.resumeAt ? ctx.resumeAt(session.version, session.original) : (ctx.version = session.version);
        let original = resume ? session.original : file.bytes;
        let saved = resume ? session.saved : source, wrap = resume ? session.wrap : false, lines = 0;
        const notes = h('div', { class: 'ed-notes' });
        const gutter = h('pre', { class: 'ed-gutter', 'aria-hidden': 'true' });
        const text = h('textarea', { class: 'ed-text', spellcheck: false, wrap: 'off', readOnly: big, 'aria-label': l10n('workbench.ui.name-text', '{name} text', { name: file.name }) });
        text.value = resume ? session.text : source;
        const find = h('input', { class: 'ed-filter', type: 'search', placeholder: l10n('workbench.ui.find', 'Find'), 'aria-label': l10n('workbench.ui.find-in-file', 'Find in file') }), count = h('span', { class: 'ed-ro' });
        const findBar = h('div', { class: 'ed-bar ev-find', hidden: !(resume && session.query) }, find, tool('chevron-up', l10n('workbench.ui.previous-match', 'Previous match'), () => step(-1), { title: l10n('workbench.ui.previous-shift-enter', 'Previous (shift+enter)') }), tool('chevron-down', l10n('workbench.ui.next-match', 'Next match'), () => step(1), { title: l10n('workbench.ui.next-enter', 'Next (enter)') }), count, h('span', { class: 'ed-grow' }), tool('x', l10n('workbench.ui.close-find', 'Close find'), () => closeFind()));
        find.value = resume ? session.query ?? '' : '';
        const status = h('div', { class: 'ed-status' });
        const ext = /\.[^./]+$/.exec(file.name)?.[0].slice(1).toLowerCase() ?? 'txt';
        container.append(h('div', { class: 'ed ed-doc ev-text' }, findBar, notes, h('div', { class: 'ed-doc-body' }, h('div', { class: 'ed-source' }, gutter, text)), status));
        if (big)
            notes.append(notice(l10n('workbench.ui.kb-is-over-the-kb2-edit', '{kb} is over the {kb2} edit limit: showing the first {kb3} read-only. Download retains the complete file.', { kb: kb(file.bytes.byteLength), kb2: kb(EDIT_LIMIT), kb3: kb(VIEW_LIMIT) }), 'warn'));
        // The edits a remount brought back: said until they are saved or discarded.
        const restored = resume && session.text !== session.saved ? h('div', { class: 'ed-restored' }, notice(l10n('workbench.ui.restored-unsaved-edits-from-this-session', 'Restored unsaved edits from this session (held in memory only).'), 'warn'), h('div', { class: 'toolbar' }, button(l10n('workbench.ui.discard-edits', 'Discard edits'), () => { text.value = saved; update(); }))) : null;
        if (restored)
            notes.append(restored);
        const dirty = () => text.value !== saved;
        // A new document is not a file until its first save names it, edited or not: its Save dot shows.
        const unsaved = () => dirty() || (ctx.untitledDir != null && !ctx.path);
        // A read-only source saves as a download; the header's meta already says so.
        const paintDot = headerActions(ctx.surface, { dirty: unsaved, save: big ? null : save, items: () => [
                { label: l10n('workbench.ui.find', 'Find'), icon: 'search', hint: showKey('Mod+F'), run: openFind },
                { label: l10n('workbench.ui.wrap', 'Wrap'), glyph: '', current: wrap, run: () => { wrap = !wrap; layout(); keep(); } },
                big ? null : { label: ctx.writable ? l10n('workbench.ui.save', 'Save') : l10n('workbench.ui.download-edited-copy', 'Download edited copy'), ...(ctx.writable ? { glyph: '' } : { icon: 'download' }), hint: showKey('Mod+S'), run: save }
            ] });
        function layout() { text.wrap = wrap ? 'soft' : 'off'; gutter.hidden = wrap; }
        function paintGutter() {
            const n = text.value.split('\n').length;
            if (n !== lines) {
                lines = n;
                gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n') + '\n';
            }
            gutter.scrollTop = text.scrollTop;
        }
        function paintStatus() {
            const v = text.value, at = text.selectionStart, ln = v.slice(0, at).split('\n').length, col = at - v.lastIndexOf('\n', at - 1);
            status.replaceChildren(h('span', { class: 'ed-ref' }, l10n('workbench.ui.ln-ln-col-col', 'Ln {ln}, col {col}', { ln, col })), h('span', { class: 'ed-grow' }), h('span', {}, l10n('workbench.ui.lines-lines-length-chars-value', '{lines} lines · {length} chars{value}', { lines, length: v.length, value: big ? l10n('workbench.ui.read-only', ' · read-only') : '' })));
            paintDot();
            if (!dirty())
                restored?.remove();
        }
        function update() { paintGutter(); paintStatus(); keep(); if (!findBar.hidden)
            paintCount(); }
        // find: case-insensitive plain substring. The editor selects the match in the textarea and scrolls it into view.
        const matches = () => { const q = find.value.toLowerCase(); if (!q)
            return []; const v = text.value.toLowerCase(), out = []; for (let i = v.indexOf(q); i >= 0 && out.length < 100000; i = v.indexOf(q, i + q.length))
            out.push(i); return out; };
        function paintCount() { const m = matches(), i = m.findIndex(x => x === text.selectionStart && text.selectionEnd - x === find.value.length); count.textContent = find.value ? (m.length ? `${i >= 0 ? i + 1 : '–'}/${m.length}` : l10n('workbench.ui.no-matches', 'No matches')) : ''; }
        function step(dir) {
            const m = matches();
            if (!m.length)
                return paintCount();
            const from = dir > 0 ? text.selectionEnd : text.selectionStart;
            const at = dir > 0 ? (m.find(x => x >= from) ?? m[0]) : ([...m].reverse().find(x => x < from) ?? m.at(-1));
            text.focus({ preventScroll: true });
            text.setSelectionRange(at, at + find.value.length);
            const line = text.value.slice(0, at).split('\n').length, lh = parseFloat(getComputedStyle(text).lineHeight) || 18;
            text.scrollTop = Math.max(0, (line - 3) * lh);
            paintGutter();
            paintStatus();
            paintCount();
            find.focus({ preventScroll: true });
        }
        function openFind() { findBar.hidden = false; const sel = text.value.slice(text.selectionStart, text.selectionEnd); if (sel && !sel.includes('\n'))
            find.value = sel; find.focus(); find.select(); paintCount(); }
        function closeFind() { findBar.hidden = true; text.focus({ preventScroll: true }); keep(); }
        find.addEventListener('input', () => { text.setSelectionRange(text.selectionStart, text.selectionStart); step(1); keep(); });
        find.addEventListener('keydown', e => { if (e.key === 'Enter') {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
        }
        else if (e.key === 'Escape') {
            e.preventDefault();
            closeFind();
        } });
        async function save() {
            if (big)
                return;
            try {
                const r = await ctx.save(new TextEncoder().encode(text.value), { type: 'text/plain' });
                notes.querySelector('.ed-saved')?.remove();
                if (r.written) {
                    // Merged with another program's edit of other lines: the pane shows what the file holds now.
                    if (r.merged)
                        show(new TextDecoder().decode(r.merged));
                    saved = text.value;
                    notes.append(h('div', { class: 'notice success ed-saved' }, l10n('workbench.ui.saved-path', 'Saved {path}', { path: r.path })));
                }
                else if (r.downloaded)
                    notes.append(h('div', { class: 'notice success ed-saved' }, l10n('workbench.ui.downloaded-an-edited-copy-name-the', 'Downloaded an edited copy ({name}). The source is unchanged.', { name: file.name })));
                update();
            }
            catch (e) {
                notes.append(h('div', { class: 'notice error ed-saved' }, l10n('workbench.ui.save-failed-message', 'Save failed: {message}', { message: e.message })));
            }
        }
        // The file changed on disk while open (docs/regions.md § an open file that changes on disk). With no unsaved edits
        // the pane shows the file's text. With unsaved edits it merges them with the file's, from the version they
        // started on (ctx.mergeOnDisk); where both changed one place the person's edits stand, and their save keeps the
        // file's version in the Trash (save.js). Nobody is asked and nothing is shown.
        /** Show `value` in place of the text, the caret where it was. */
        function show(value) {
            const at = text.selectionStart, end = text.selectionEnd, top = text.scrollTop;
            text.value = value;
            text.setSelectionRange(Math.min(at, value.length), Math.min(end, value.length));
            text.scrollTop = top;
        }
        async function reload() {
            const bytes = await ctx.reread();
            original = bytes;
            show(saved = new TextDecoder().decode(bytes));
            update();
        }
        async function changedOnDisk() {
            const r = await ctx.mergeOnDisk?.(new TextEncoder().encode(text.value));
            if (!r || disposed)
                return;
            original = r.disk;
            saved = new TextDecoder().decode(r.disk);
            show(new TextDecoder().decode(r.merged));
            update();
        }
        let disposed = false;
        const stopWatch = big || !ctx.watch ? () => { } : ctx.watch(() => void (dirty() ? changedOnDisk() : reload()).catch(() => { }));
        text.addEventListener('input', update);
        text.addEventListener('scroll', () => { gutter.scrollTop = text.scrollTop; }, { passive: true });
        text.addEventListener('keyup', paintStatus);
        text.addEventListener('click', paintStatus);
        // Universal Annotations (doc style): capture selected text or clicked line, jump straight to line/offset.
        const captureTextAnchor = (clientPoint = null) => {
            const v = text.value, start = text.selectionStart ?? 0, end = text.selectionEnd ?? start;
            const line = v.slice(0, start).split('\n').length;
            const endLine = v.slice(0, end).split('\n').length;
            const selected = v.slice(start, end).trim();
            const lineText = (v.split('\n')[line - 1] ?? '').trim();
            const quote = (selected || lineText).slice(0, 400);
            return {
                anchor: { kind: 'text', line, ...(endLine > line ? { endLine } : {}), startOffset: start, endOffset: end, ...(quote ? { quote } : {}) },
                ...(clientPoint ? { clientPoint } : {}),
            };
        };
        let annotating = false;
        text.addEventListener('mouseup', e => {
            if (!annotating) return;
            const start = text.selectionStart ?? 0, end = text.selectionEnd ?? start;
            if (end > start || e.detail === 1)
                ctx.surface?.annotations?.requestCreate(captureTextAnchor({ x: e.clientX, y: e.clientY }));
        });
        ctx.surface?.setAnnotator?.({
            id: `text:${ctx.path ?? file.name}`,
            style: 'doc',
            setAnnotating(on) { annotating = !!on; },
            captureSelection: () => captureTextAnchor(),
            jumpTo(item) {
                if (item.anchor?.kind !== 'text') return;
                const v = text.value;
                let from = item.anchor.startOffset, to = item.anchor.endOffset;
                if (from === undefined && item.anchor.line) {
                    const ls = v.split('\n');
                    let off = 0;
                    for (let i = 0; i < Math.min(item.anchor.line - 1, ls.length); i++)
                        off += ls[i].length + 1;
                    from = off;
                    to = off + (ls[item.anchor.line - 1]?.length ?? 0);
                }
                else if (from === undefined && item.anchor.quote) {
                    const idx = v.indexOf(item.anchor.quote);
                    if (idx >= 0) { from = idx; to = idx + item.anchor.quote.length; }
                }
                if (from === undefined) return;
                text.focus({ preventScroll: true });
                text.setSelectionRange(from, to ?? from);
                const ln = v.slice(0, from).split('\n').length, lh = parseFloat(getComputedStyle(text).lineHeight) || 18;
                text.scrollTop = Math.max(0, (ln - 3) * lh);
                paintGutter();
                paintStatus();
            },
        });
        const keys = e => {
            const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
            if (mod && k === 's') {
                e.preventDefault();
                save();
            }
            else if (mod && k === 'f') {
                e.preventDefault();
                openFind();
            }
            else if (e.key === 'Tab' && e.target === text && !mod && !e.altKey && !big) {
                e.preventDefault();
                if (!document.execCommand?.('insertText', false, '  '))
                    text.setRangeText('  ', text.selectionStart, text.selectionEnd, 'end');
                update();
            }
        };
        container.addEventListener('keydown', keys);
        const beforeUnload = e => { if (dirty()) {
            e.preventDefault();
            e.returnValue = '';
        } };
        window.addEventListener('beforeunload', beforeUnload);
        // A pane drawn again has handed its session to the editor that replaces it: a late watch event of this one must not overwrite it.
        function keep() { if (disposed) return; setDraft(key, { original, version: ctx.version, dirty: dirty(), text: text.value, saved, wrap, query: findBar.hidden ? '' : find.value, start: text.selectionStart, end: text.selectionEnd, scroll: text.scrollTop, focused: document.activeElement === text }); }
        layout();
        paintGutter();
        paintStatus();
        if (resume && dirty() && !same)
            void changedOnDisk().catch(() => { });
        if (resume) {
            text.setSelectionRange(session.start, session.end);
            text.scrollTop = session.scroll;
            paintGutter();
            if (session.focused)
                text.focus({ preventScroll: true });
            if (!findBar.hidden)
                paintCount();
        }
        return () => {
            if (disposed)
                return;
            stopWatch();
            if (text.isConnected)
                keep();
            disposed = true;
            window.removeEventListener('beforeunload', beforeUnload);
        };
    }
};

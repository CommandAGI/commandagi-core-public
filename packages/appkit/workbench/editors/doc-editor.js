/* Document editor for .md / .txt: mono source with line numbers, a live preview built from the
   domain/world/markdown.js node tree (textContent only, never innerHTML), and a heading outline. */
import { h, button, tool, notice, checkbox } from '../dom.js';
import { parseMarkdown, outline, linkKind, resolvePath } from '../../../domain/world/markdown.js';
import { canWrite, ensureEditorStyles, draftKey, getDraft, setDraft, writeInPlace, downloadBytes, resumeOf } from './save.js';
import { l10n } from '../i18n.js';
import { headerActions } from './chrome.js';
import { showKey } from '../keybindings.js';

const MODES = ['edit', 'split', 'preview'];
const modeLabel = m => ({ edit: l10n('workbench.ui.mode-edit', 'Edit'), split: l10n('workbench.ui.mode-split', 'Split'), preview: l10n('workbench.ui.mode-preview', 'Preview') })[m];
// Phones get one column: preview first, no outline; wider screens keep split; the outline is a left-dock tab.
const narrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches;
let lastMode = narrow() ? 'preview' : 'split';

/** Build DOM for a markdown tree. `link(href, anchor)` wires clicks; `image(src)` → Promise<url|null>. */
export function renderMarkdown(tree, { onLink, loadImage, idPrefix = 'md-' } = {}) {
    const frag = document.createDocumentFragment();
    const inlines = (nodes, parent) => { for (const n of nodes)
        parent.append(inlineNode(n)); return parent; };
    function inlineNode(n) {
        switch (n.type) {
            case 'text': return document.createTextNode(n.value);
            case 'break': return h('br');
            case 'code': return h('code', {}, n.value);
            case 'strong': return inlines(n.children, h('strong'));
            case 'em': return inlines(n.children, h('em'));
            case 'del': return inlines(n.children, h('del'));
            case 'link': {
                const kind = linkKind(n.href);
                if (!kind)
                    return inlines(n.children, h('span', { class: 'md-blocked', title: l10n('workbench.ui.link-not-followed-href', 'Link not followed: {href}', { href: n.href }) }));
                const a = h('a', { href: kind === 'external' || kind === 'mailto' ? n.href : '#', title: n.title ?? n.href });
                if (kind === 'external') {
                    a.target = '_blank';
                    a.rel = 'noopener noreferrer';
                }
                else if (kind !== 'mailto')
                    a.addEventListener('click', e => { e.preventDefault(); onLink?.(n.href, kind); });
                a.dataset.kind = kind;
                return inlines(n.children, a);
            }
            case 'image': {
                const kind = linkKind(n.src);
                const box = h('span', { class: 'md-img' });
                if (kind === 'relative' && loadImage) {
                    box.textContent = `[${n.alt || 'image'}]`;
                    loadImage(n.src).then(url => { if (url)
                        box.replaceChildren(h('img', { src: url, alt: n.alt, title: n.title ?? n.alt })); else
                        box.textContent = l10n('workbench.ui.image-not-found-src', '[image not found: {src}]', { src: n.src }); });
                }
                else
                    box.append(`[${n.alt || 'image'}: `, kind === 'external' ? h('a', { href: n.src, target: '_blank', rel: 'noopener noreferrer' }, l10n('workbench.ui.remote-image-not-loaded', 'Remote image not loaded')) : l10n('workbench.ui.not-loaded', 'Not loaded'), ']');
                return box;
            }
            default: return document.createTextNode('');
        }
    }
    function block(n, tight = false) {
        switch (n.type) {
            case 'heading': return inlines(n.children, h('h' + n.level, { id: idPrefix + n.id, class: 'md-h', 'data-line': n.line }));
            case 'paragraph': return tight ? inlines(n.children, h('span', { class: 'md-tight', 'data-line': n.line })) : inlines(n.children, h('p', { 'data-line': n.line }));
            case 'code': return h('pre', { class: 'md-code', 'data-line': n.line, 'data-lang': n.lang || null }, h('code', {}, n.text));
            case 'hr': return h('hr', { 'data-line': n.line });
            case 'blockquote': return blocks(n.children, h('blockquote', { 'data-line': n.line }));
            case 'list': {
                const el = h(n.ordered ? 'ol' : 'ul', { 'data-line': n.line, start: n.ordered && n.start !== 1 ? n.start : null });
                for (const item of n.items) {
                    const li = h('li', { class: item.task === null ? null : 'md-task' });
                    if (item.task !== null)
                        li.append(checkbox({ checked: item.task, disabled: true, 'aria-label': item.task ? l10n('workbench.ui.done', 'Done') : l10n('workbench.ui.open', 'Open') }));
                    blocks(item.children, li, n.tight);
                    el.append(li);
                }
                return el;
            }
            case 'table': {
                const cell = (tag, nodes, k) => inlines(nodes, h(tag, { style: n.align[k] ? { textAlign: n.align[k] } : null }));
                return h('div', { class: 'md-table', 'data-line': n.line }, h('table', {}, h('thead', {}, h('tr', {}, n.head.map((c, k) => cell('th', c, k)))), h('tbody', {}, n.rows.map(r => h('tr', {}, r.map((c, k) => cell('td', c, k)))))));
            }
            default: return document.createTextNode('');
        }
    }
    function blocks(nodes, parent, tight = false) { for (const n of nodes)
        parent.append(block(n, tight)); return parent; }
    blocks(tree.children, frag);
    return frag;
}

/**
 * `state` is a dashboard pane's `view`: { mode: 'edit' | 'split' | 'preview' } — a document read in a
 * small pane opens as its preview. Its view-mode icons (Edit / Split / Preview) sit in the pane header's right icon
 * stack (`surface.header`) before Annotate and ⋯ (falling back to `.ed-bar` only when mounted without a pane header);
 * the outline is its left-dock tab; wrap, save and download lead the pane's ⋯ menu and the unsaved dot sits beside
 * the file's name (`surface`, chrome.js headerActions).
 */
export async function openDoc(container, file, { source, path, onOpenPath, state = null, surface = null } = {}) {
    await ensureEditorStyles();
    const name = file.name, isMd = /\.(md|markdown)$/i.test(name), key = draftKey(source, path, name);
    const originalText = new TextDecoder().decode(file.bytes);
    // A session keeps text, caret, scroll and mode across pane remounts while the file on the source does not change.
    const session = getDraft(key), kept = resumeOf(session, file.bytes);
    const resume = !!kept;
    let changed = !!kept?.changed;
    // The edits of a changed file were made on the version read before the change: the save names that one, and merges
    // from its bytes (save.js writeInPlace: nobody is asked).
    let version = changed ? session.version : file.version, base = changed ? session.original : file.bytes;
    let saved = resume && !changed ? session.saved : originalText, mode = isMd ? (resume ? session.mode : MODES.includes(state?.mode) ? state.mode : lastMode) : 'edit', timer = 0, wrap = resume ? session.wrap : false, disposed = false;
    const blobs = new Map(), writable = canWrite(source) && !!path;

    const root = h('div', { class: 'ed ed-doc' });
    const inHeader = !!(isMd && surface?.header);
    const modeButtons = isMd ? MODES.map(m => tool(({ edit: 'pencil', split: 'columns', preview: 'eye' })[m], modeLabel(m), () => {
        mode = lastMode = m;
        paintLayout();
        if (m !== 'edit')
            paintPreview();
    }, { 'aria-pressed': String(mode === m), 'data-doc-mode': m })) : [];
    const modeBar = isMd ? h('span', { class: inHeader ? 'ed-doc-modes' : 'toolbar ed-doc-modes', role: 'group' }, ...modeButtons) : null;
    const bar = isMd && !inHeader ? h('div', { class: 'ed-bar' }, modeBar) : null;
    const notes = h('div', { class: 'ed-notes' });
    const gutter = h('pre', { class: 'ed-gutter', 'aria-hidden': 'true' });
    const text = h('textarea', { class: 'ed-text', spellcheck: false, wrap: 'off', 'aria-label': l10n('workbench.ui.name-source', '{name} source', { name }) });
    text.value = resume ? session.text : originalText;
    const source_ = h('div', { class: 'ed-source' }, gutter, text);
    const preview = h('article', { class: 'ed-preview md' });
    // The outline is the pane's own left-dock tab (docs/regions.md), not a column of the pane.
    const outlineEl = h('nav', { class: 'ed-outline', 'aria-label': l10n('workbench.ui.outline', 'Outline') });
    if (isMd) {
        surface?.setPanels?.([{ id: 'outline', region: 'left', label: () => l10n('workbench.ui.outline-tab', 'Outline'), icon: 'list', order: 5, element: outlineEl }]);
    }
    const panes = h('div', { class: 'ed-doc-body' }, source_, isMd ? preview : null);
    const status = h('div', { class: 'ed-status' });
    root.append(...[bar, notes, panes, status].filter(Boolean));
    container.append(root);
    // The edits a remount brought back: said until they are saved or discarded.
    const restored = resume && session.text !== session.saved ? h('div', { class: 'ed-restored' }, notice(l10n('workbench.ui.restored-unsaved-edits-from-this-session', 'Restored unsaved edits from this session (held in memory only).'), 'warn'), h('div', { class: 'toolbar' }, button(l10n('workbench.ui.discard-edits', 'Discard edits'), () => { text.value = saved; update(); paintPreview(); }))) : null;
    if (restored)
        notes.append(restored);

    const dirty = () => text.value !== saved;
    // A read-only source saves as a download; the header's meta already says so.
    const paintDot = headerActions(surface, { dirty, save: () => primarySave(), items: () => [
            { label: l10n('workbench.ui.wrap', 'Wrap'), glyph: '', current: wrap, run: () => { wrap = !wrap; paintLayout(); } },
            writable ? { label: l10n('workbench.ui.save', 'Save'), glyph: '', hint: showKey('Mod+S'), run: save } : null,
            { label: writable ? l10n('workbench.ui.download', 'Download') : l10n('workbench.ui.download-edited-copy', 'Download edited copy'), icon: 'download', hint: writable ? null : showKey('Mod+S'), run: downloadCopy }
        ] });
    if (inHeader && modeBar)
        surface.header.append(modeBar);
    function paintLayout() {
        root.dataset.mode = mode;
        text.wrap = wrap ? 'soft' : 'off';
        gutter.hidden = wrap;
        for (let i = 0; i < modeButtons.length; i++)
            modeButtons[i].setAttribute('aria-pressed', String(mode === MODES[i]));
        source_.hidden = mode === 'preview';
        preview.hidden = mode === 'edit';
    }
    let lines = 0;
    function paintGutter() {
        const n = text.value.split('\n').length;
        if (n !== lines) {
            lines = n;
            gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n') + '\n';
        }
        gutter.scrollTop = text.scrollTop;
    }
    function lineOfCaret() { return text.value.slice(0, text.selectionStart).split('\n').length; }
    function paintStatus() {
        const v = text.value, ln = lineOfCaret(), col = text.selectionStart - v.lastIndexOf('\n', text.selectionStart - 1);
        status.replaceChildren(h('span', { class: 'ed-ref' }, l10n('workbench.ui.ln-ln-col-col', 'Ln {ln}, col {col}', { ln, col })), h('span', { class: 'ed-grow' }), h('span', {}, l10n('workbench.ui.length-words-length2-chars-lines-lines', '{length} words · {length2} chars · {lines} lines', { length: (v.match(/\S+/g) ?? []).length, length2: v.length, lines })));
        paintDot();
        if (!dirty())
            restored?.remove();
    }
    const lineHeight = () => parseFloat(getComputedStyle(text).lineHeight) || 18;
    function goToLine(line) {
        const at = text.value.split('\n').slice(0, line).reduce((a, l) => a + l.length + 1, 0);
        if (mode !== 'preview') {
            text.focus({ preventScroll: true });
            text.setSelectionRange(at, at);
            text.scrollTop = Math.max(0, line * lineHeight() - 24);
            paintGutter();
        }
        const target = preview.querySelector(`[data-line="${line}"]`);
        if (target && mode !== 'edit')
            preview.scrollTop = target.offsetTop - preview.offsetTop - 8;
        paintStatus();
    }
    async function loadImage(src) {
        const p = resolvePath(path ?? name, src);
        if (!p || !source)
            return null;
        if (!blobs.has(p))
            blobs.set(p, source.read(p).then(f => URL.createObjectURL(new Blob([f.bytes], { type: /\.svg$/i.test(p) ? 'image/svg+xml' : f.mime || '' }))).catch(() => null));
        return blobs.get(p);
    }
    function onLink(href, kind) {
        if (kind === 'anchor') {
            const el = preview.querySelector('#' + CSS.escape('md-' + decodeURIComponent(href.slice(1))));
            if (el)
                preview.scrollTop = el.offsetTop - preview.offsetTop - 8;
            return;
        }
        const target = resolvePath(path ?? name, href);
        if (!target)
            notes.replaceChildren(notice(l10n('workbench.ui.link-leaves-the-project-href', 'Link leaves the project: {href}', { href }), 'warn'));
        else if (onOpenPath)
            onOpenPath(target);
        else
            notes.replaceChildren(notice(l10n('workbench.ui.open-target-from-the-explorer', 'Open {target} from the explorer', { target }), 'muted'));
    }
    function paintPreview() {
        if (!isMd)
            return;
        const tree = parseMarkdown(text.value), top = preview.scrollTop;
        if (mode !== 'edit') {
            preview.replaceChildren(renderMarkdown(tree, { onLink, loadImage }));
            preview.scrollTop = top;
        }
        const heads = outline(tree);
        outlineEl.replaceChildren(...(heads.length ? heads.map(x => h('button', { type: 'button', class: 'ed-outline-item', style: { paddingLeft: 8 + (x.level - 1) * 10 + 'px' }, title: x.text, onClick: () => goToLine(x.line) }, x.text || l10n('workbench.ui.empty', '(empty)'))) : [h('div', { class: 'ed-outline-empty' }, l10n('workbench.ui.no-headings', 'No headings'))]));
    }
    function update() {
        paintGutter();
        paintStatus();
        clearTimeout(timer);
        timer = setTimeout(paintPreview, 150);
        keep();
    }
    text.addEventListener('input', update);
    text.addEventListener('scroll', () => {
        gutter.scrollTop = text.scrollTop;
        if (mode === 'split') {
            const top = Math.floor(text.scrollTop / lineHeight());
            const blocks = [...preview.querySelectorAll('[data-line]')];
            const target = blocks.find(b => Number(b.dataset.line) >= top);
            if (target)
                preview.scrollTop = target.offsetTop - preview.offsetTop - 8;
        }
    }, { passive: true });
    text.addEventListener('keyup', paintStatus);
    text.addEventListener('click', paintStatus);
    text.addEventListener('keydown', e => {
        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            if (!document.execCommand?.('insertText', false, '  '))
                text.setRangeText('  ', text.selectionStart, text.selectionEnd, 'end');
            update();
        }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            primarySave();
        }
    });

    const encode = () => new TextEncoder().encode(text.value);
    const result = n => { notes.querySelector('.ed-saved')?.remove(); n.classList.add('ed-saved'); notes.append(n); };
    async function save() {
        try {
            const bytes = encode();
            const r = await writeInPlace({ source, path, name, bytes, version, base });
            {
                // Merged with another program's edit of other lines: the pane shows what the file holds now.
                if (r.bytes)
                    text.value = new TextDecoder().decode(r.bytes);
                const now = r.bytes ?? bytes;
                file = { ...file, bytes: now.buffer.slice(now.byteOffset, now.byteOffset + now.byteLength), version: r.version };
                version = r.version;
                base = file.bytes;
                changed = false;
                saved = text.value;
                keep();
                result(notice(l10n('workbench.ui.saved-path', 'Saved {path}', { path }), 'success'));
                paintStatus();
            }
        }
        catch (e) {
            result(notice(l10n('workbench.ui.save-failed-message', 'Save failed: {message}', { message: e.message }), 'error'));
        }
    }
    function downloadCopy() {
        downloadBytes(name, encode(), isMd ? 'text/markdown' : 'text/plain');
        result(notice(l10n('workbench.ui.downloaded-an-edited-copy-name-the', 'Downloaded an edited copy ({name}). The source is unchanged.', { name }), 'success'));
    }
    const primarySave = () => writable ? save() : downloadCopy();
    const beforeUnload = e => { if (dirty()) {
        e.preventDefault();
        e.returnValue = '';
    } };
    window.addEventListener('beforeunload', beforeUnload);

    function keep() {
        setDraft(key, { original: base, version, dirty: dirty(), changedOnDisk: changed && dirty(), text: text.value, saved, mode, wrap, start: text.selectionStart, end: text.selectionEnd, scroll: text.scrollTop, previewScroll: preview.scrollTop, focused: document.activeElement === text });
    }
    paintLayout();
    paintGutter();
    paintStatus();
    paintPreview();
    if (resume) {
        text.setSelectionRange(session.start, session.end);
        text.scrollTop = session.scroll;
        preview.scrollTop = session.previewScroll;
        paintGutter();
        if (session.focused)
            text.focus({ preventScroll: true });
    }
    return () => {
        if (disposed)
            return;
        disposed = true;
        if (isMd)
            surface?.setPanels?.([]);
        if (inHeader)
            modeBar?.remove();
        if (root.isConnected)
            keep();
        clearTimeout(timer);
        window.removeEventListener('beforeunload', beforeUnload);
        for (const p of blobs.values())
            p.then(u => u && URL.revokeObjectURL(u));
    };
}

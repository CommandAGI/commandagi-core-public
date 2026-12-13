/** Shared chrome for editor modules: the bar (an editor's own tools; no kind label, docs/wave-j.md §3), its file actions in the pane's ⋯ menu, and a padded scrolling body. */
import { h, button } from '../dom.js';
import { l10n } from '../i18n.js';
import { showKey } from '../keybindings.js';
/**
 * A file editor's actions in the pane's header, not in a toolbar row of its own (docs/regions.md § an editor's
 * menu): `items()` → menu rows ({ label, hint, current, run }) that lead the pane's ⋯ menu, and the unsaved dot beside
 * the file's name, shown while `dirty()`; a click on the dot runs `save`. The shell reads the rows from the hidden
 * `[data-pane-menu]` button, as it does a React editor's (react/host.jsx). → paint(), to call when `dirty()` may have
 * changed. Without a surface (no pane header) the editor keeps only its keys.
 */
export function headerActions(surface, { items, dirty = () => false, save = null }) {
    if (!surface)
        return () => { };
    const menu = h('button', { type: 'button', hidden: true, 'data-pane-menu': '', 'aria-hidden': 'true', tabIndex: -1 });
    menu.paneMenu = () => items().filter(Boolean);
    surface.header.replaceChildren(menu);
    const label = l10n('workbench.ui.unsaved-changes-save-shortcut', 'Unsaved changes. Save ({shortcut})', { shortcut: showKey('Mod+S') });
    const dot = h('button', { type: 'button', class: 'cagi-dirty cagi-head-button', title: label, 'aria-label': l10n('workbench.ui.save', 'Save'), onclick: () => save?.() }, h('span', { 'aria-hidden': 'true' }));
    const paint = () => { const d = !!save && dirty(); if (d !== dot.isConnected)
        d ? surface.mark.replaceChildren(dot) : dot.remove(); };
    paint();
    return paint;
}
export const kb = n => n < 1024 ? `${n} b` : n < 1048576 ? `${(n / 1024).toFixed(1)} kb` : `${(n / 1048576).toFixed(1)} mb`;
export const flow = (...children) => h('div', { class: 'ev-flow' }, ...children);
/**
 * A view editor's own tools, in a row of their own. In a pane, download (with the file's size) leads the pane's ⋯ menu
 * (headerActions), so an editor with no tools draws no row. Outside a pane (no surface) the row keeps size and download.
 */
export function fileBar(file, ctx, ...tools) {
    const size = file.bytes.byteLength;
    if (ctx.surface) {
        headerActions(ctx.surface, { items: () => [size ? { label: l10n('workbench.ui.download', 'Download'), icon: 'download', detail: kb(size), run: () => ctx.download() } : null] });
        return h('div', { class: 'ed-bar', hidden: !tools.some(Boolean) }, ...tools);
    }
    return h('div', { class: 'ed-bar' }, ...tools, h('span', { class: 'ed-grow' }), size ? h('span', { class: 'ed-ro' }, kb(size)) : null, size ? button(l10n('workbench.ui.download', 'Download'), () => ctx.download()) : null);
}
/**
 * Dissolve a small set of view controls (2–3 icon buttons or a compact summary badge) directly into the pane header
 * (`ctx.surface.header`, before Annotate & ⋯) instead of drawing a redundant `.ed-bar` ribbon underneath. Returns
 * `null` when dissolved into the pane header, or falls back to `fileBar(file, ctx, ...tools)` when mounted standalone.
 */
export function headerTools(file, ctx, ...tools) {
    const shown = tools.filter(Boolean);
    if (ctx?.surface?.header) {
        const size = file?.bytes?.byteLength ?? 0;
        headerActions(ctx.surface, { items: () => [size ? { label: l10n('workbench.ui.download', 'Download'), icon: 'download', detail: kb(size), run: () => ctx.download?.() } : null] });
        if (shown.length)
            ctx.surface.header.append(h('span', { class: 'ed-head-tools', role: 'group' }, ...shown));
        return null;
    }
    return fileBar(file, ctx, ...tools);
}
/** Classic 16-bytes-per-row hex + ASCII dump of the first `limit` bytes. */
export function hexdump(bytes, limit = 512) {
    const b = new Uint8Array(bytes, 0, Math.min(limit, bytes.byteLength)), rows = [];
    for (let i = 0; i < b.length; i += 16) {
        const row = [...b.subarray(i, i + 16)];
        rows.push(i.toString(16).padStart(8, '0') + '  ' + row.map(x => x.toString(16).padStart(2, '0')).join(' ').padEnd(48) + '  ' + row.map(x => x >= 32 && x < 127 ? String.fromCharCode(x) : '.').join(''));
    }
    return rows.join('\n');
}

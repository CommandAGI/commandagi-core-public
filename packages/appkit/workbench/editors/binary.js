/** The fallback for bytes that no editor understands: size, a hex dump of the head, download. It never interprets the content. */
import { h, notice } from '../dom.js';
import { flow, fileBar, hexdump, kb } from './chrome.js';
import { l10n } from '../i18n.js';
export function binaryView(container, file, ctx, why = l10n('workbench.ui.no-editor-for-this-format-showing', 'No editor for this format; showing the first 512 bytes.')) {
    container.append(fileBar(file, ctx), flow(notice(`${file.name} · ${kb(file.bytes.byteLength)} · ${why}`), h('pre', { class: 'source-code ev-hex' }, hexdump(file.bytes) || l10n('workbench.ui.empty-file', '(empty file)'))));
}
export default {
    id: 'binary', name: 'Hex viewer', extensions: [], fallback: 'binary', capabilities: { edit: false },
    mount(container, file, ctx) { binaryView(container, file, ctx); }
};

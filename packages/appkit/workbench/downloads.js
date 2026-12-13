import { h, button } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';

/** The desktop builds (unsigned). The list comes from the manifest that is published with them. */
export async function showDownloads() {
    const d = await (await fetch('/packages/appkit/workbench/downloads.json')).json(), dialog = h('dialog', { class: 'download-modal', 'aria-labelledby': 'download-title' });
    const mb = n => `${Math.round(n / 1048576)} MB`;
    const close = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.append(
        h('div', { class: 'download-heading' }, h('span', { class: 'download-icon' }, icon('monitor', 24)), button(icon('x', 18), close, { class: 'download-close', 'aria-label': l10n('workbench.ui.close', 'Close') })),
        h('h2', { id: 'download-title' }, l10n('workbench.ui.download-desktop-title', 'CommandAGI for your computer')),
        h('p', { class: 'download-intro' }, l10n('workbench.ui.download-desktop-intro', 'Your workbench, right on your desktop.')),
        h('div', { class: 'download-files' }, d.files.map(f => h('article', { class: 'download-card' },
            h('div', { class: 'download-file-info' }, h('strong', {}, `${f.os === 'linux' ? 'Linux' : f.os === 'macos' ? 'macOS' : f.os === 'windows' ? 'Windows' : f.os} · ${f.arch}`), h('span', {}, `${f.kind} · ${mb(f.size)}`)),
            h('a', { class: 'download-action', href: f.url, download: f.name }, icon('download', 16), l10n('workbench.ui.download-desktop-action', 'Download')),
            h('details', { class: 'download-checksum' }, h('summary', {}, l10n('workbench.ui.download-checksum', 'Verify download')), h('code', { class: 'selectable' }, `SHA-256: ${f.sha256}`))))),
        h('p', { class: 'download-notes selectable' }, d.notes),
        h('div', { class: 'download-footer' }, h('span', {}, d.version), button(l10n('workbench.ui.close', 'Close'), close)));
    document.body.append(dialog);
    dialog.showModal();
}

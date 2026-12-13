/**
 * A hardware release (`<rev>.release.tsx`, docs/formats.md § a hardware release), read-only: what it froze and whether
 * the folder is still as released. The record is run as code (the shared layer); the page's own host compares the
 * folder now with it (files.js HostSource.releaseStatus) and says what each changed design does (the semantic diff of
 * the frozen copy and the file now).
 *
 *   the files       each path, its digest, and its state now: as released, changed since, or removed; open the frozen
 *                   copy (`files/<path>` beside the record) or the file now
 *   the checks      each declared check's verdict at the frozen digest (accepted: every finding accepted in the design)
 *   the outputs     STEP, drawings, bills of materials, fabrication files: open each
 *
 * Nothing here writes: a release is never rewritten, and a new revision is a new release (the palette's "release this
 * folder…").
 */
import { h, button, notice } from '../dom.js';
import { codeDocuments } from '../apps.js';
import { ensureEditorStyles } from './save.js';
import { l10n } from '../i18n.js';
import { diffHeadline, diffItems } from '../design-diff-words.js';

const dec = new TextDecoder();
const dirOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
/** A path of the drive from a folder and a relative path (`..` climbs). */
function join(dir, rel) {
    const out = dir ? dir.split('/') : [];
    for (const s of rel.split('/')) {
        if (s === '..')
            out.pop();
        else if (s && s !== '.')
            out.push(s);
    }
    return out.join('/');
}
const verdictName = s => ({ passed: l10n('workbench.ui.verdict-passed', 'Passed'), failed: l10n('workbench.ui.verdict-failed', 'Failed'), skipped: l10n('workbench.ui.verdict-not-run', 'Not run'), accepted: l10n('workbench.ui.verdict-accepted', 'Accepted in the design'), unverified: l10n('workbench.ui.verdict-unverified', 'Parts not verified') })[s] ?? s;

async function mountRelease(container, file, ctx) {
    ensureEditorStyles();
    const m = await codeDocuments();
    let release;
    try {
        release = (await m.runCodeDocument(ctx.path || file.name, dec.decode(file.bytes))).doc;
    }
    catch (e) {
        container.append(notice(l10n('workbench.ui.this-release-does-not-read-message', 'This release does not read: {message}', { message: e.message })));
        return;
    }
    const here = dirOf(ctx.path ?? ''), folder = join(here, release.of ?? '..');
    const open = (p, beside = true) => ctx.openFile ? ctx.openFile(p, undefined, { beside }) : ctx.onOpenPath?.(p);
    const statusLine = h('p', { class: 'muted', role: 'status', 'data-release-status': 'reading' }, l10n('workbench.ui.comparing-the-folder-with-the-release', 'Comparing the folder now with the release…'));
    const rows = new Map();
    const fileRow = f => {
        const state = h('td', { 'data-state': '' }, '…'), what = h('td', { class: 'muted' });
        const tr = h('tr', { 'data-file': f.path },
            h('td', {}, f.path),
            h('td', { class: 'mono', title: f.digest }, f.digest.slice(0, 12)),
            state,
            h('td', {}, button(l10n('workbench.ui.the-frozen-copy', 'The frozen copy'), () => open(join(here, `files/${f.path}`)), { class: 'quiet' }), button(l10n('workbench.ui.the-file-now', 'The file now'), () => open(join(folder, f.path)), { class: 'quiet' })));
        // What a changed design does, below its row: shown once the folder is compared and the file changed.
        const below = h('tr', { class: 'release-what', hidden: true }, h('td', { colspan: 4 }, what));
        rows.set(f.path, { state, what, tr, below });
        return [tr, below];
    };
    container.append(h('div', { class: 'ev-flow release-view', 'data-release': release.rev },
        h('h2', {}, l10n('workbench.ui.release-rev-of-product', 'Release {rev} of {product}', { rev: release.rev, product: release.product ?? release.id })),
        h('p', { class: 'muted' }, l10n('workbench.ui.made-at-by-who', 'Made {at} by {who}', { at: release.createdAt ? new Date(release.createdAt).toLocaleString() : '—', who: release.by ?? '—' }), ' ',
            release.note ? button(l10n('workbench.ui.the-release-note', 'The release note'), () => open(join(here, release.note)), { class: 'quiet' }) : null),
        statusLine,
        h('h3', {}, l10n('workbench.ui.files-count', '{count, plural, one {# file} other {# files}}', { count: release.files.length })),
        h('table', { class: 'release-table' }, h('tbody', {}, ...release.files.flatMap(fileRow))),
        h('h3', {}, l10n('workbench.ui.checks-at-the-frozen-digests', 'Checks at the frozen digests')),
        release.checks.length ? h('table', { class: 'release-table' }, h('tbody', {}, ...release.checks.map(c => h('tr', { 'data-check': `${c.file}#${c.id}` }, h('td', {}, c.file), h('td', {}, `${c.id} (${c.kind})`), h('td', { 'data-verdict': c.status }, verdictName(c.status), c.accepted ? ` · ${c.accepted}` : ''))))) : h('p', { class: 'muted' }, l10n('workbench.ui.its-designs-declare-no-checks', 'Its designs declare no checks')),
        h('h3', {}, l10n('workbench.ui.outputs', 'Outputs')),
        h('ul', {}, ...release.outputs.map(o => h('li', { 'data-output': o.path }, button(o.path, () => open(join(here, o.path)), { class: 'quiet' }), h('span', { class: 'muted' }, ` ${o.kind ?? ''}`))))));
    if (typeof ctx.source?.releaseStatus !== 'function') {
        statusLine.dataset.releaseStatus = 'unknown';
        statusLine.textContent = l10n('workbench.ui.this-drive-has-no-host-to-compare', 'This drive has no host to compare the folder with the release: the frozen copies are as recorded');
        return;
    }
    try {
        const s = await ctx.source.releaseStatus(ctx.path);
        statusLine.dataset.releaseStatus = s.same ? 'same' : 'changed';
        statusLine.textContent = s.same ? l10n('workbench.ui.the-folder-is-as-released', 'The folder is as released')
            : l10n('workbench.ui.the-folder-changed-since-this-release', 'The folder changed since this release: {changed} changed, {removed} removed, {added} added', { changed: s.changed.length, removed: s.removed.length, added: s.added.length });
        for (const [p, row] of rows) {
            const changed = s.changed.find(c => c.path === p), removed = s.removed.includes(p);
            row.state.dataset.state = changed ? 'changed' : removed ? 'removed' : 'released';
            row.state.textContent = changed ? l10n('workbench.ui.changed-since', 'Changed since') : removed ? l10n('workbench.ui.removed-since', 'Removed since') : l10n('workbench.ui.as-released', 'As released');
            if (changed?.diff) {
                row.below.hidden = false;
                row.what.append(h('div', {}, diffHeadline(changed.diff)), ...diffItems(changed.diff).map(i => h('div', { 'data-kind': i.kind }, i.text)));
            }
        }
        for (const p of s.added)
            statusLine.after(h('p', { class: 'muted', 'data-added': p }, l10n('workbench.ui.path-is-new-since-this-release', '{path} is new since this release', { path: p })));
    }
    catch (e) {
        statusLine.dataset.releaseStatus = 'unknown';
        statusLine.textContent = l10n('workbench.ui.the-folder-was-not-compared-message', 'The folder was not compared: {message}', { message: e.message });
    }
}

export default {
    id: 'release', name: 'Hardware release', icon: 'package', extensions: [], match: path => /\.release\.(?:[jt]sx|py|rs)$/i.test(String(path ?? '')), defaults: true, capabilities: { edit: false },
    mount(container, file, ctx) { return mountRelease(container, file, ctx); },
};

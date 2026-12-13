"use client";
/**
 * A project's hub, above its views (projects.jsx): how far its tasks are, and the files it links. The pane's header
 * row holds its icons (useHeaderActions): open its tasks in the tasks app, link a file, open its code. A link is a ref
 * in the project's `files` (docs/formats.md § tasks and projects in code), by path from the project file's folder, so
 * the code says it and an agent edits it as text; the page reads it again when the file changes (FilesWatch).
 */
import { createElement as h, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useHeaderActions } from '@web/components/appHeader.tsx';
import { usePageTitle } from '@web/components/PageHeader.tsx';
import { Icons, Sheet } from '../../../ui/src/index.ts';
import { relativeTo } from './task-files.js';
import { l10n } from '../../i18n.js';
import { field } from '../fields.js';
import { MarkLoading } from '../mark-loading.jsx';

const glyph = Icon => h(Icon, { className: 'h-4 w-4', 'aria-hidden': true });
/** A file a person links: not a task or project record, not in the Trash or a dot folder. */
const linkable = p => !/\.(task|project)\.(tsx|jsx|py|rs)$/i.test(p) && !p.split('/').some(s => s.startsWith('.') || s === 'Trash');

async function patchFiles(id, files) {
    const r = await fetch(`/platform/v1/me/projects/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ doc: { files } }) });
    if (!r.ok)
        throw Error((await r.json().catch(() => null))?.error ?? String(r.status));
}

/**
 * `progress`: { total, done, open } of the project's tasks (in its folder, or naming it) (cancelled and declined ones not counted).
 * `files`: [{ ref, path, exists }]. `list()`: every path of the pane's folder. `open(path)`: the file in a pane.
 */
export function ProjectHub({ id, name, path, progress, files, list, open, writable }) {
    const router = useRouter();
    usePageTitle(name);
    const [linking, setLinking] = useState(false);
    const [error, setError] = useState(null);
    const refs = files.map(f => f.ref);
    const save = async next => {
        setError(null);
        try {
            await patchFiles(id, next);
            router.refresh();
        }
        catch (e) {
            setError(e.message);
        }
    };
    useHeaderActions([
        { id: 'open-tasks', label: l10n('workbench.ui.open-the-projects-tasks', 'Open the project\'s tasks'), icon: glyph(Icons.List), onSelect: () => router.push(`/app/projects/tasks?project=${encodeURIComponent(id)}`) },
        ...(writable ? [{ id: 'link-file', label: l10n('workbench.ui.link-a-file', 'Link a file'), icon: glyph(Icons.Link), onSelect: () => setLinking(true) }] : []),
        ...(open ? [{ id: 'open-code', label: l10n('workbench.ui.open-the-code', 'Open the code'), hint: path, icon: glyph(Icons.Code), onSelect: () => open(path) }] : [])
    ], [id, path, writable, open]);
    const share = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
    return h('section', { 'aria-label': l10n('workbench.ui.project', 'Project'), 'data-project-hub': id, className: 'flex flex-col gap-3' },
        h('div', { className: 'flex flex-col gap-1.5' },
            h('div', { className: 'flex items-baseline justify-between gap-3 text-xs text-muted' },
                h('span', { 'data-progress': '' }, progress.total
                    ? l10n('workbench.ui.done-of-total-tasks-done-open-open', '{done} of {total} tasks done · {open} open', { done: progress.done, total: progress.total, open: progress.open })
                    : l10n('workbench.ui.no-tasks-in-this-project-yet', 'No tasks in this project yet')),
                h('span', { className: 'truncate', title: path }, path)),
            h('div', { role: 'progressbar', 'aria-label': l10n('workbench.ui.progress', 'Progress'), 'aria-valuemin': 0, 'aria-valuemax': progress.total, 'aria-valuenow': progress.done, className: 'h-1.5 overflow-hidden rounded-full bg-panel-2' },
                h('div', { className: 'h-full rounded-full bg-[var(--accent)] transition-[width]', style: { width: `${share}%` } }))),
        h('div', { 'aria-label': l10n('workbench.ui.files', 'Files'), role: 'group', className: 'flex flex-wrap items-center gap-1.5' },
            h('span', { className: 'mr-1 text-xs text-muted' }, l10n('workbench.ui.files', 'Files')),
            files.length ? null : h('span', { className: 'text-xs text-muted' }, l10n('workbench.ui.no-files-linked', 'No files linked')),
            files.map(f => h('span', { key: f.ref, 'data-linked-file': f.ref, className: 'inline-flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-xs' },
                h(Icons.FileText, { className: 'h-3.5 w-3.5 text-muted', 'aria-hidden': true }),
                h('button', { type: 'button', title: f.exists ? f.path : l10n('workbench.ui.missing-path', 'Missing: {path}', { path: f.path }), disabled: !f.exists || !open, onClick: () => open(f.path), className: f.exists ? 'text-text hover:underline' : 'text-bad line-through' }, f.ref.split('/').pop()),
                writable ? h('button', { type: 'button', title: l10n('workbench.ui.unlink-name', 'Unlink {name}', { name: f.ref }), 'aria-label': l10n('workbench.ui.unlink-name', 'Unlink {name}', { name: f.ref }), className: 'text-muted hover:text-text', onClick: () => save(refs.filter(r => r !== f.ref)) }, h(Icons.X, { className: 'h-3 w-3', 'aria-hidden': true })) : null))),
        error ? h('p', { role: 'status', className: 'text-xs text-bad' }, error) : null,
        linking ? h(LinkSheet, { path, linked: new Set(files.map(f => f.path)), list, onClose: () => setLinking(false), onPick: async p => { setLinking(false); await save([...refs, relativeTo(path, p)]); } }) : null);
}

/** The folder's files, filtered as a person types; a click links one. */
function LinkSheet({ path, linked, list, onClose, onPick }) {
    const [all, setAll] = useState(null);
    const [q, setQ] = useState('');
    useEffect(() => { let live = true; list().then(ps => { if (live)
        setAll(ps.filter(p => linkable(p) && !linked.has(p)).sort()); }, () => live && setAll([])); return () => { live = false; }; }, []);
    const shown = useMemo(() => (all ?? []).filter(p => p.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 200), [all, q]);
    return h(Sheet, { open: true, onClose, closeLabel: l10n('workbench.ui.close', 'Close'), title: l10n('workbench.ui.link-a-file', 'Link a file') },
        h('div', { className: 'flex flex-col gap-2' },
            h('input', { type: 'search', autoFocus: true, value: q, onChange: e => setQ(e.target.value), 'aria-label': l10n('workbench.ui.find-a-file', 'Find a file'), placeholder: l10n('workbench.ui.find-a-file', 'Find a file'), className: field }),
            h('p', { className: 'text-xs text-muted' }, l10n('workbench.ui.a-link-is-a-ref-from-path', 'A link is a path from {path}, written in the project\'s code', { path })),
            all === null ? h(MarkLoading, { compact: true, ariaLabel: l10n('workbench.ui.reading-the-folder', 'Reading the folder…') })
                : shown.length ? h('ul', { role: 'listbox', 'aria-label': l10n('workbench.ui.files', 'Files'), className: 'max-h-80 overflow-y-auto' }, shown.map(p => h('li', { key: p, role: 'option', 'aria-selected': false },
                    h('button', { type: 'button', 'data-link-pick': p, onClick: () => onPick(p), className: 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-panel-2' }, h(Icons.FileText, { className: 'h-3.5 w-3.5 shrink-0 text-muted', 'aria-hidden': true }), h('span', { className: 'truncate' }, p)))))
                    : h('p', { className: 'text-xs text-muted' }, l10n('workbench.ui.no-file-matches', 'No file matches'))));
}

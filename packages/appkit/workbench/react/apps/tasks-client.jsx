"use client";
/**
 * Old commandagi's tasks board (web-app-worker routes/app/tasks/TasksWorkspace.tsx), copied, with no page header: the
 * board starts at the top of the pane. The pane's header row holds two icons (useHeaderActions): the view (board /
 * timeline / table / calendar, a menu) and + (a new task: the app's declared operation in its op panel,
 * docs/operations-and-tools.md § tasks). "show closed tasks" and "mount to a thread…" lead the pane's ⋯ menu
 * (useHeaderMenu). The view and "show closed" are the pane's own state (`paneState`, kept with the pane), so two panes
 * on one folder never share them; a pane with no choice of its own starts at the folder's `.view.json` `view`
 * (dir-view.js), else the board.
 */
import { createElement as h, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, navigateTo } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useFormatContext } from '@web/components/FormattingProvider.tsx';
import { useHeaderActions, useHeaderMenu } from '@web/components/appHeader.tsx';
import { usePageTitle } from '@web/components/PageHeader.tsx';
import { Button, Chip, Icons, Sheet } from '../../../ui/src/index.ts';
import { TaskViewSwitch } from '@web/components/tasks/TaskViewSwitch.tsx';
import { useNewTaskPanel } from '@web/components/tasks/TaskOperations.tsx';
import { useTaskWrites } from '@web/lib/useTaskWrites.ts';
import { TASK_VIEW_MODES } from '@web/lib/tasks.ts';
import { useWorkbenchBridge } from '../host.jsx';
import { usePlatform } from '../pages.jsx';
import { fetchPastLocal } from '../cloud.js';
import { agentsClient } from '../../agents.js';
import { parseAddress, fileHref } from '../../../../domain/world/addresses.js';
import { TaskTimelineView } from './task-timeline-view.jsx';
import { l10n } from '../../i18n.js';

const VIEW_ICON = { board: Icons.Grid, timeline: Icons.Chart, table: Icons.List, calendar: Icons.Calendar };
const viewName = mode => ({ board: l10n('workbench.ui.board-view', 'Board view'), timeline: l10n('workbench.ui.timeline-view', 'Timeline view'), table: l10n('workbench.ui.table-view', 'Table view'), calendar: l10n('workbench.ui.calendar-view', 'Calendar view') })[mode];
const glyph = Icon => h(Icon, { className: 'h-4 w-4', 'aria-hidden': true });

export function TasksWorkspace({ dir, title, project = null, folder, tasks: initial, initialView, people, hrefs, laneLabels, subtasks, unreadable, readOnly, timeline = null }) {
    const t = useTranslations('app.tasks.tasksWorkspace');
    const fmt = useFormatContext();
    const router = useRouter();
    const bridge = useWorkbenchBridge();
    usePageTitle(title);
    const { tasks, change, error, dismissError } = useTaskWrites(initial, { surface: 'tasks_app' });
    // The pane's own view state, read on each mount (a change to the files remounts the board).
    const [view, setView] = useState(() => {
        const own = bridge?.live().paneState?.() ?? null;
        const mode = TASK_VIEW_MODES.includes(own?.mode) ? own.mode : TASK_VIEW_MODES.includes(initialView) ? initialView : 'board';
        return { mode, closed: own?.closed === true };
    });
    const keep = useCallback(patch => setView(v => { const next = { ...v, ...patch }; bridge?.live().setPaneState?.(next); return next; }), [bridge]);
    const [mounting, setMounting] = useState(false);
    // A task made on this board goes in the board's folder, and names the project the board shows.
    const born = useMemo(() => ({ dir, ...(project ? { projects: [project] } : {}) }), [dir, project]);
    const { panels, openNewTask } = useNewTaskPanel({ tasks, people, projects: laneLabels, born, surface: 'tasks_app', onDone: () => router.refresh(), enabled: !readOnly });
    useHeaderActions([
        { id: 'view', label: l10n('workbench.ui.switch-view', 'Switch view'), hint: l10n('workbench.ui.switch-view-now-name', 'Switch view (now: {name})', { name: viewName(view.mode) }), icon: glyph(VIEW_ICON[view.mode]),
            menu: TASK_VIEW_MODES.map(m => ({ id: `view-${m}`, label: viewName(m), icon: glyph(VIEW_ICON[m]), pressed: m === view.mode, onSelect: () => keep({ mode: m }) })) },
        ...(readOnly ? [] : [{ id: 'new-task', label: l10n('workbench.ui.new-task', 'New task'), icon: glyph(Icons.Plus), onSelect: () => openNewTask(document.activeElement) }])
    ], [view.mode, readOnly, openNewTask, keep]);
    useHeaderMenu([
        { id: 'show-closed', label: l10n('workbench.ui.show-closed-tasks', 'Show closed tasks'), icon: null, pressed: view.closed, onSelect: () => keep({ closed: !view.closed }) },
        { id: 'mount', label: l10n('workbench.ui.mount-to-a-thread-ellipsis', 'Mount to a thread…'), icon: null, onSelect: () => setMounting(true) }
    ], [view.closed, keep]);
    const newButton = readOnly ? null : h(Button, { size: 'sm', 'data-operation-open': 'create', onClick: e => openNewTask(e.currentTarget) }, glyph(Icons.Plus), t('newTask'));
    return h('div', { className: 'relative flex flex-col gap-4', 'data-op-root': '', 'data-tasks-folder': folder ?? '', 'data-tasks-project': project ?? '', 'data-tasks-view': view.mode, 'data-tasks-closed': String(view.closed) },
        error ? h(Banner, { tone: 'bad', onDismiss: dismissError }, error) : null,
        unreadable.length ? h(Banner, { tone: 'warn' }, `${t('unreadableTasksExplainer', { count: unreadable.length })} ${unreadable.map(u => `${u.path} (${u.reason})`).join('; ')}`) : null,
        readOnly ? h(Banner, { tone: 'warn' }, l10n('workbench.ui.this-folder-is-read-only-open', 'This folder is read-only: open another folder to change its tasks')) : null,
        h(TaskViewSwitch, { mode: view.mode, onModeChange: mode => keep({ mode }), modeTabs: false, fmt, tasks, people, hrefs, laneLabels, subtasks, onChange: readOnly ? undefined : change, filter: { includeClosed: view.closed }, emptyAction: newButton,
            timelineView: timeline ? (props, dated) => h(TaskTimelineView, { ...timeline, tasks: props.allTasks ?? props.tasks, hrefs, readOnly, dated, now: Date.now() }) : undefined }),
        mounting ? h(MountSheet, { folder, onClose: () => setMounting(false) }) : null,
        panels.element);
}
function Banner({ tone, children, onDismiss }) {
    const t = useTranslations('app.tasks.tasksWorkspace');
    return h('div', { role: 'status', className: `flex items-start gap-3 border-b py-2.5 text-sm ${tone === 'bad' ? 'border-bad/40 text-bad' : 'border-line text-text-soft'}` },
        h('span', { className: 'min-w-0 flex-1' }, children),
        onDismiss ? h('button', { type: 'button', onClick: onDismiss, className: 'text-muted hover:text-text shrink-0 text-xs font-medium' }, t('dismiss')) : null);
}
/**
 * The project's Trash, below the board: one row per delete (the task, and how many files went with it: its text and
 * its subtasks'), newest first. Each row restores (task-server.js restore: all or none, never over an existing file).
 * The files are plain files in Trash/<when>/; a person can also move or delete them by hand.
 * "empty" asks once, then removes every row's folder for good (task-server.js emptyTrash) — nothing restores that.
 */
export function TaskTrash({ groups, restore, empty = null }) {
    const router = useRouter();
    const [busy, setBusy] = useState(null);
    const [message, setMessage] = useState(null);
    const [confirming, setConfirming] = useState(false);
    if (!groups.length && !message)
        return null;
    const act = async (g) => {
        setBusy(g.dir);
        try {
            await restore(g.dir);
            setMessage({ tone: 'ok', text: l10n('workbench.ui.restored-title', 'Restored {title}', { title: g.tasks.map(t => t.title).join(', ') || g.dir }) });
            router.refresh();
        }
        catch (e) {
            setMessage({ tone: 'bad', text: e.message });
        }
        finally {
            setBusy(null);
        }
    };
    const emptyAll = async () => {
        setBusy('*');
        setConfirming(false);
        try {
            const { emptied } = await empty();
            setMessage({ tone: 'ok', text: l10n('workbench.ui.emptied-the-trash-count-deletes', 'Emptied the Trash: {count} deletes', { count: emptied.length }) });
            router.refresh();
        }
        catch (e) {
            setMessage({ tone: 'bad', text: e.message });
        }
        finally {
            setBusy(null);
        }
    };
    return h('section', { 'aria-label': l10n('workbench.ui.trash', 'Trash'), className: 'mt-8 border-t border-line pt-4' },
        h('h3', { className: 'flex items-center gap-2 text-sm font-medium text-text-strong' }, h(Icons.Trash, { className: 'h-4 w-4 text-muted', 'aria-hidden': true }), l10n('workbench.ui.trash', 'Trash'), h('span', { className: 'text-xs font-normal text-muted tabular-nums' }, groups.length),
            empty && groups.length ? h('span', { className: 'ml-auto flex items-center gap-2' },
                confirming ? h('button', { type: 'button', className: 'text-xs font-normal text-muted hover:text-text', onClick: () => setConfirming(false) }, l10n('workbench.ui.cancel', 'Cancel')) : null,
                h(Button, { size: 'sm', variant: confirming ? 'danger' : 'ghost', disabled: busy !== null, onClick: () => (confirming ? emptyAll() : setConfirming(true)) }, confirming ? l10n('workbench.ui.delete-for-good', 'Delete for good') : l10n('workbench.ui.empty-trash', 'Empty trash'))) : null),
        h('p', { className: 'mt-1 text-xs text-muted' }, l10n('workbench.ui.deleted-files-and-tasks-with-their', 'Deleted files and tasks, with their text and subtasks, in {dir}/ — restoring puts every file back where it was', { dir: 'Trash' })),
        confirming ? h('p', { role: 'status', className: 'mt-1 text-xs text-warn' }, l10n('workbench.ui.emptying-the-trash-removes-every-delete', 'Emptying the Trash removes every delete for good: nothing restores it')) : null,
        message ? h('p', { role: 'status', className: `mt-2 text-xs ${message.tone === 'bad' ? 'text-bad' : 'text-muted'}` }, message.text) : null,
        h('div', { className: 'mt-2 divide-y divide-line' }, groups.map(g => h('div', { key: g.dir, className: 'flex min-h-11 items-center gap-3 py-2' },
            h('span', { className: 'min-w-0 flex-1' },
                h('span', { className: 'block truncate text-sm text-text-strong' }, g.tasks.map(t => t.title).join(', ') || g.dir),
                h('span', { className: 'block truncate text-xs text-muted', title: g.files.map(f => f.to).join('\n') }, l10n('workbench.ui.count-files-from-path-deleted-when', '{count} files from {path} · deleted {when}', { count: g.files.length, path: g.tasks[0]?.path ?? g.files[0]?.to ?? '', when: g.when }))),
            restore ? h(Button, { size: 'sm', variant: 'secondary', disabled: busy !== null, onClick: () => act(g) }, l10n('workbench.ui.restore', 'Restore')) : null))));
}
/** Opens a task's code in the editor the person chose for .task.tsx. */
export function OpenFileButton({ path, open }) {
    return open ? h(Button, { size: 'sm', variant: 'ghost', onClick: () => open(path), title: path }, l10n('workbench.ui.open-the-file', 'Open the file')) : null;
}

const windowToken = () => (typeof document === 'undefined' ? '' : document.querySelector('meta[name="commandagi-window"]')?.content ?? '');
/**
 * A call to the platform through this host (`/platform/v1/*`), past the routes this app answers from its pane's files
 * (cloud.js fetchPastLocal): `/me/tasks` here is every drive's, not this folder's. → { status, body }; never throws for
 * an HTTP status.
 */
async function platformCall(path, init = {}) {
    const r = await fetchPastLocal(`/platform/v1${path}`, { ...init, cache: 'no-store', headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), 'x-commandagi-window': windowToken() } });
    const text = await r.text();
    let body = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* a text answer stays text */ }
    return { status: r.status, body };
}
const errorOf = r => (typeof r.body === 'string' && r.body) || r.body?.detail || r.body?.error || String(r.status);
const signedInTo = platform => platform?.state === 'linked' && !!platform.account?.id;

/**
 * "mount to a thread…" (the pane's ⋯ menu): the board's folder, by its absolute address, becomes a mount of a thread
 * the account has (POST /threads/:id/mounts `{ folder }`). The thread's agent is then prompted with each open task of
 * the folder until all are closed. A cloud folder goes to a thread of the platform (signed in); a folder of this
 * computer goes to a thread of this computer's host.
 */
function MountSheet({ folder, onClose }) {
    const platform = usePlatform();
    const local = !!folder && folder.startsWith('local://');
    const cloud = !!folder && folder.startsWith('cloud://home/');
    const why = local ? null
        : !cloud ? ['not-mountable', l10n('workbench.ui.this-folder-is-in-neither-the-cloud-drive-nor-this-computer', 'This folder is not in your cloud Drive or on this computer, so it cannot be mounted to a thread.')]
            : !signedInTo(platform) ? ['signed-out', l10n('workbench.ui.sign-in-to-mount-this-folder', 'Sign in to mount this folder to a thread.')] : null;
    return h(Sheet, { open: true, onClose, title: l10n('workbench.ui.mount-to-a-thread', 'Mount to a thread'), size: 'sm', closeLabel: l10n('workbench.ui.close', 'Close') },
        why ? h('p', { className: 'text-sm text-muted', 'data-mount-unavailable': why[0] }, why[1]) : local ? h(MountHostThread, { folder, onClose }) : h(MountThreads, { folder, onClose }));
}

/**
 * A folder of this computer is read by a thread of this computer's host (a thread of the platform cannot read it): the
 * sheet starts one with the folder mounted (POST /agents/threads { mount }), the fields the platform's mount takes.
 */
function MountHostThread({ folder, onClose }) {
    const [problem, setProblem] = useState(null);
    const [busy, setBusy] = useState(false);
    const [made, setMade] = useState(null);
    const start = async () => {
        setBusy(true);
        setProblem(null);
        try {
            const name = decodeURIComponent(String(folder).replace(/\/+$/, '').split('/').pop() ?? '');
            const client = agentsClient({ windowToken, folder: () => ({ 'x-commandagi-folder': folder }) });
            const t = await client.start(null, 'auto', name, undefined, folder);
            setMade({ address: t.address, title: name });
        }
        catch (e) {
            setProblem(l10n('workbench.ui.the-mount-was-refused-error', 'The mount was refused: {error}', { error: e.message }));
        }
        finally {
            setBusy(false);
        }
    };
    return h('div', { className: 'flex flex-col gap-3', 'data-mount-sheet': 'host' },
        h('p', { className: 'text-xs text-muted' }, l10n('workbench.ui.the-agent-of-the-thread-is-prompted', 'The agent of the thread is prompted with each open task in {folder} until all of them are closed.', { folder })),
        made
            ? h('div', { role: 'status', className: 'flex flex-col gap-2 text-sm', 'data-mounted': made.address },
                h('span', null, l10n('workbench.ui.mounted-to-title', 'Mounted to {title}', { title: made.title })),
                h(Button, { size: 'sm', onClick: () => { onClose(); navigateTo(fileHref(`${made.address}/run.json`), { beside: true }); } }, l10n('workbench.ui.open-the-thread', 'Open the thread')))
            : h('button', { type: 'button', disabled: busy, 'data-new-thread': '', className: 'flex min-h-11 w-full items-center gap-3 border-b border-line px-2 text-left text-sm font-medium text-text-strong hover:bg-panel-2 disabled:opacity-50', onClick: start },
                h('span', { className: 'min-w-0 flex-1 truncate' }, l10n('workbench.ui.a-new-thread-for-this-folder', 'A new thread for this folder')),
                h('span', { className: 'shrink-0 text-xs text-muted' }, busy ? l10n('workbench.ui.mounting', 'Mounting…') : l10n('workbench.ui.start', 'Start'))),
        problem ? h('p', { role: 'alert', className: 'text-sm text-bad' }, problem) : null);
}

function MountThreads({ folder, onClose }) {
    const [threads, setThreads] = useState(null);
    const [problem, setProblem] = useState(null);
    const [busy, setBusy] = useState(null);
    const [mounted, setMounted] = useState(null);
    useEffect(() => {
        let alive = true;
        platformCall('/me/threads').then(r => {
            if (!alive)
                return;
            if (r.status !== 200)
                return setProblem(l10n('workbench.ui.the-threads-could-not-be-read-error', 'The threads could not be read: {error}', { error: errorOf(r) }));
            setThreads(Array.isArray(r.body?.threads) ? r.body.threads : []);
        }, e => alive && setProblem(e.message));
        return () => { alive = false; };
    }, []);
    const mount = async (thread) => {
        setBusy(thread.id);
        setProblem(null);
        try {
            const r = await platformCall(`/threads/${encodeURIComponent(thread.id)}/mounts`, { method: 'POST', body: JSON.stringify({ folder }) });
            if (r.status === 200)
                setMounted({ thread, label: r.body?.mount?.label ?? '' });
            else if (r.status === 403)
                setProblem(l10n('workbench.ui.that-thread-cannot-read-this-folder', 'That thread cannot read the tasks of this folder.'));
            else
                setProblem(l10n('workbench.ui.the-mount-was-refused-error', 'The mount was refused: {error}', { error: errorOf(r) }));
        }
        catch (e) {
            setProblem(e.message);
        }
        finally {
            setBusy(null);
        }
    };
    /** A thread for this folder (the common next step; one thread per task list): made, then the folder mounted to it. */
    const startThread = async () => {
        setBusy('new');
        setProblem(null);
        try {
            const name = decodeURIComponent(String(folder).replace(/\/+$/, '').split('/').pop() ?? '');
            const made = await platformCall('/threads', { method: 'POST', body: JSON.stringify({ title: name }) });
            if (made.status >= 300 || !made.body?.threadId)
                return setProblem(l10n('workbench.ui.the-thread-could-not-be-made-error', 'The thread could not be made: {error}', { error: errorOf(made) }));
            await mount({ id: made.body.threadId, title: name });
        }
        catch (e) {
            setProblem(e.message);
        }
        finally {
            setBusy(null);
        }
    };
    // A thread is its run: by its run's address when the list gave it, else by its id (`/run/<id>` finds the run).
    const openThread = t => navigateTo(t.run ? fileHref(t.run) : `/run/${encodeURIComponent(t.id)}`, { beside: true });
    const newThread = h('button', { type: 'button', disabled: busy !== null, 'data-new-thread': '', className: 'flex min-h-11 w-full items-center gap-3 border-b border-line px-2 text-left text-sm font-medium text-text-strong hover:bg-panel-2 disabled:opacity-50', onClick: startThread },
        h('span', { className: 'min-w-0 flex-1 truncate' }, l10n('workbench.ui.a-new-thread-for-this-folder', 'A new thread for this folder')),
        h('span', { className: 'shrink-0 text-xs text-muted' }, busy === 'new' ? l10n('workbench.ui.mounting', 'Mounting…') : l10n('workbench.ui.start', 'Start')));
    return h('div', { className: 'flex flex-col gap-3', 'data-mount-sheet': '' },
            h('p', { className: 'text-xs text-muted' }, l10n('workbench.ui.the-agent-of-the-thread-is-prompted', 'The agent of the thread is prompted with each open task in {folder} until all of them are closed.', { folder })),
            mounted
                ? h('div', { role: 'status', className: 'flex flex-col gap-2 text-sm', 'data-mounted': mounted.thread.id },
                    h('span', null, l10n('workbench.ui.mounted-to-title', 'Mounted to {title}', { title: mounted.thread.title || mounted.thread.id })),
                    h(Button, { size: 'sm', onClick: () => { onClose(); openThread(mounted.thread); } }, l10n('workbench.ui.open-the-thread', 'Open the thread')))
                : threads === null && !problem ? h('p', { className: 'text-sm text-muted' }, l10n('workbench.ui.reading', 'Reading…'))
                    : threads && !threads.length ? h('div', { className: 'flex flex-col gap-2' }, newThread, h('p', { className: 'text-sm text-muted' }, l10n('workbench.ui.you-have-no-thread-yet', 'You have no thread yet. Start one, then mount this folder to it.')))
                        : h('ul', { className: 'flex flex-col divide-y divide-line' }, h('li', { key: 'new' }, newThread), (threads ?? []).map(t => h('li', { key: t.id },
                            h('button', { type: 'button', disabled: busy !== null, 'data-thread-id': t.id, className: 'flex min-h-11 w-full items-center gap-3 px-2 text-left text-sm hover:bg-panel-2 disabled:opacity-50', onClick: () => mount(t) },
                                h('span', { className: 'min-w-0 flex-1 truncate text-text-strong' }, t.title || t.id),
                                h('span', { className: 'shrink-0 text-xs text-muted' }, busy === t.id ? l10n('workbench.ui.mounting', 'Mounting…') : l10n('workbench.ui.mount', 'Mount')))))),
            problem ? h('p', { role: 'alert', className: 'text-sm text-bad' }, problem) : null);
}

/**
 * "assigned to me": the tasks assigned to the signed-in account in every drive it can read (GET /me/tasks?assignee=me
 * on the platform), each with the drive it is in. Read when opened, and on "refresh".
 */
export function AssignedToMe() {
    const platform = usePlatform();
    const [open, setOpen] = useState(false);
    const [rows, setRows] = useState(null);
    const [problem, setProblem] = useState(null);
    const load = useCallback(async () => {
        setProblem(null);
        const r = await platformCall('/me/tasks?assignee=me').catch(e => ({ status: 0, body: e.message }));
        if (r.status !== 200)
            return setProblem(l10n('workbench.ui.the-tasks-assigned-to-you-could-not', 'The tasks assigned to you could not be read: {error}', { error: errorOf(r) }));
        setRows(Array.isArray(r.body?.tasks) ? r.body.tasks : []);
    }, []);
    useEffect(() => { if (open)
        void load(); }, [open, load]);
    if (!signedInTo(platform))
        return null;
    // The account's home is its id without its kind (docs/addresses.md § the cloud).
    const own = `cloud://home/${String(platform.account.id).split(':').pop()}`;
    const driveName = row => {
        try {
            const d = parseAddress(row.address).drive;
            return d === own ? l10n('workbench.ui.your-drive', 'your Drive') : d;
        }
        catch {
            return `${row.ownerType ?? ''} ${row.ownerId ?? ''}`.trim();
        }
    };
    const openRow = row => {
        try {
            const a = parseAddress(row.address);
            navigateTo(`/file?drive=${encodeURIComponent(a.drive)}&path=${encodeURIComponent(a.path)}`, { beside: true });
        }
        catch { /* a row with no address has nothing to open */ }
    };
    return h('section', { 'aria-label': l10n('workbench.ui.assigned-to-me', 'Assigned to me'), className: 'mt-6 border-t border-line pt-4', 'data-assigned-to-me': open ? 'open' : 'closed' },
        h('div', { className: 'flex items-center gap-2' },
            h(Chip, { selected: open, onClick: () => setOpen(!open) }, l10n('workbench.ui.assigned-to-me', 'Assigned to me')),
            open ? h(Button, { size: 'sm', variant: 'ghost', onClick: () => void load() }, l10n('workbench.ui.refresh', 'Refresh')) : null,
            open ? h('span', { className: 'text-xs text-muted' }, l10n('workbench.ui.in-every-drive-you-can-read', 'In every drive you can read')) : null),
        !open ? null
            : problem ? h('p', { role: 'alert', className: 'mt-2 text-sm text-bad' }, problem)
                : rows === null ? h('p', { className: 'mt-2 text-sm text-muted' }, l10n('workbench.ui.reading', 'Reading…'))
                    : !rows.length ? h('p', { className: 'mt-2 text-sm text-muted' }, l10n('workbench.ui.no-task-is-assigned-to-you', 'No task is assigned to you.'))
                        : h('ul', { className: 'mt-2 divide-y divide-line' }, rows.map(row => h('li', { key: row.address ?? row.id, 'data-assigned-task': row.id, className: 'flex min-h-11 items-center gap-3 py-1' },
                            h('button', { type: 'button', className: 'min-w-0 flex-1 truncate text-left text-sm text-text-strong hover:underline', title: row.address, onClick: () => openRow(row) }, row.title || row.name),
                            h('span', { className: 'shrink-0 text-xs text-muted', 'data-drive': '' }, driveName(row)),
                            h('span', { className: 'shrink-0 text-xs text-muted' }, row.status)))));
}

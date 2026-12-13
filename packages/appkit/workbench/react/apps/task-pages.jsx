/**
 * The task pages of the Projects app over `.task.tsx` files (docs/formats.md § tasks and projects in code; docs/home.md:
 * a task is a file type that opens in Projects, not an app). Old commandagi's pages asked the platform's task index;
 * these server halves read the files (local-tasks.jsx) and render the same client components: the board with board /
 * timeline / table / calendar views (tasks-client.jsx), "new task", and TaskDetail (verbatim). Its writes to
 * /platform/v1/me/tasks now go to the project's files (task-server.js). projects.jsx mounts them:
 *
 *   /app/projects/tasks              every task; `?dir=Notes` only those under a folder (new tasks go there, else in
 *                                    Tasks/); `?project=<id>` only those that name a project (a project's "open the
 *                                    project's tasks"), and a new task names it
 *   /app/projects/tasks/<id | path>  one task
 *
 * A subtask shows under its parent in every view except the calendar (`subtasks`: parent id → child ids,
 * task-files.js subtaskIds). Below the board: the project's Trash, each delete restorable (task-server.js).
 *
 * The board has no page header: it starts at the top of the pane (tasks-client.jsx: the view and + icons in the pane's
 * header row, "show closed tasks" and "mount to a thread…" in its ⋯ menu). "mount to a thread" mounts the board's folder, by its absolute address, to a thread of the account,
 * whose agent is then prompted with each open task until all are closed (docs/formats.md § tasks and projects in code).
 * Only a folder of a cloud home can be mounted (a thread runs on the platform); elsewhere the sheet says why. "assigned to me" lists the platform's
 * tasks assigned to the account across every drive it can read.
 */
import { createElement as h } from 'react';
import { notFound } from 'next/navigation';
import { PageShell } from '@web/components/PageShell.tsx';
import { TaskDetail } from '@web/routes/app/projects/TaskDetail.tsx';
import { TasksWorkspace, OpenFileButton, TaskTrash, AssignedToMe } from './tasks-client.jsx';
import { subtaskIds, CODE_RECORD, boardFolders } from './task-files.js';
import { loadTasks, peopleOf, taskHref, projectHref, laneLabelsOf, taskStore } from './local-tasks.jsx';
import { readDirView } from './dir-view.js';
import { readTimelineSettings, readTaskRecords } from './task-timeline-data.js';
import { FilesWatch } from './watch-client.jsx';
import { ProposalReview } from './proposal-review.jsx';
import { proposalRuns, addressOn } from './proposal-files.js';
import { isProposal } from '../../../../domain/world/proposals.js';
import { inProject, projectFolderOf } from '@commandagi/primitives/task';
import { l10n } from '../../i18n.js';

export async function TasksBoard({ searchParams }) {
    const { dir: raw, project: projectId } = await searchParams;
    const dir = String(raw ?? '').replace(/^\/+|\/+$/g, '');
    // Only the folder's tasks are read: a drive's whole tree (a home folder) is cut off long before most folders in it.
    const { tasks, projects, unreadable } = await loadTasks(dir);
    const project = projectId ? projects.find(p => p.doc.id === projectId) ?? null : null;
    // The folder the board shows draws by its own .view.json and timeline settings (board when absent): `?dir=`, a
    // project's folder (docs/formats.md § a project is a folder), else the pane's folder. A new task goes in that folder,
    // or in Tasks/ of the pane's folder.
    const { shown, board } = boardFolders(dir, project ? projectFolderOf(project.path) : null), view = await readDirView(taskStore().files, shown);
    const ofProject = t => !projectId || (project ? inProject({ path: t.path, projects: t.doc.projects }, { path: project.path, id: project.doc.id }) : t.doc.projects.includes(projectId));
    const scoped = tasks.filter(t => (!dir || t.path.startsWith(`${dir}/`)) && ofProject(t));
    // Remount when the files change (here, or an agent's edit of a task in code), so the board's optimistic state starts
    // from the files.
    const key = versionOf(scoped.map(t => [t.path, t.doc]));
    const trash = await taskStore().trash();
    const timeline = await timelineOf(scoped, shown);
    // The pane's title names the folder the board shows.
    const title = project ? project.doc.name : dir ? dir.split('/').pop() : taskStore().name || l10n('workbench.ui.tasks', 'Tasks');
    return h('div', { className: 'mx-auto max-w-7xl px-4 pb-8 pt-3' },
        h(FilesWatch, { files: taskStore().files, match: p => /\.md$|\.view\.json$|\.commandagi\/settings\.json$|\/streams\/tasks@[^/]+\/records\.jsonl$/i.test(p) || CODE_RECORD.test(p) }),
        h(TasksWorkspace, { key: `${key}|${view.config.view ?? ''}`, dir: board, title, project: projectId || null, folder: folderAddress(taskStore().files, dir), initialView: view.config.view ?? 'board', tasks: scoped.map(t => t.doc), people: peopleOf(scoped), hrefs: Object.fromEntries(scoped.map(t => [t.doc.id, taskHref(t.doc.id)])), laneLabels: laneLabelsOf(projects), subtasks: subtaskIds(scoped), unreadable: unreadable.filter(u => !dir || u.path.startsWith(`${dir}/`)), readOnly: !taskStore().writable, timeline }),
        h(AssignedToMe, null),
        h(TaskTrash, { key: trash.map(g => `${g.dir}:${g.files.length}`).join('|'), groups: trash, restore: taskStore().writable ? dir => taskStore().restore(dir) : null, empty: taskStore().writable && typeof taskStore().files?.removeFolder === 'function' ? () => taskStore().emptyTrash() : null }));
}

/** What the timeline view draws beside the tasks: the folder's settings, and the records of its thread's tasks stream. */
export async function timelineOf(scoped, dir) {
    const files = taskStore().files, settings = await readTimelineSettings(files, dir);
    const { records, run } = await readTaskRecords(files, dir, settings.thread);
    return { settings, records, run, files, dir, paths: Object.fromEntries(scoped.map(t => [t.doc.id, t.path])) };
}

/** The absolute address of the folder the board shows (`dir` of the pane's drive, or its root), or null. */
function folderAddress(files, dir) {
    try {
        return addressOn(files, dir);
    }
    catch {
        return null;
    }
}

/** One short text that changes when any of `value` does (FNV-1a of its JSON). */
function versionOf(value) {
    const text = JSON.stringify(value);
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `${h.toString(16)}-${text.length}`;
}

export async function TaskPage({ params }) {
    const { node } = await params;
    const addressed = (Array.isArray(node) ? node : [node]).map(s => { try {
        return decodeURIComponent(s);
    }
    catch {
        return s;
    } }).join('/');
    const { tasks, projects } = await loadTasks();
    const found = tasks.find(t => t.doc.id === addressed) ?? tasks.find(t => t.path === addressed);
    if (!found)
        notFound();
    // A subtask is its own file (named by its parent's `subtasks`), shown and edited like any task.
    const record = await taskStore().read('task', found.path);
    const doc = found.doc;
    const link = t => ({ id: t.doc.id, title: t.doc.title, status: t.doc.status, href: taskHref(t.doc.id) });
    const subtasks = record.subtasks.map(s => ({ id: s.doc.id, title: s.doc.title ?? s.path, path: s.path }));
    // A proposal's page is its review: the sketch, each ask in words, approve and decline (docs/suggestions.md § proposals).
    const files = taskStore().files, address = addressOn(files, found.path);
    const review = isProposal(doc) ? await proposalRuns(files, address, doc) : null;
    const runDirs = review ? [review.sketch?.path, review.actual?.path].filter(Boolean).map(p => p.replace(/run\.json$/, '')) : [];
    return h(PageShell, { title: doc.title, subtitle: found.path, width: '4xl', action: h(OpenFileButton, { path: found.path, open: taskStore().open }) },
        h(FilesWatch, { files: taskStore().files, match: p => p === found.path || /\.md$/i.test(p) || runDirs.some(d => p.startsWith(d)) || (!!review && /\/runs\/[^/]+\/run\.json$/.test(p)) }),
        review ? h(ProposalReview, { key: `review:${taskStore().versionKey(found.path, record.etag)}`, task: doc, path: found.path, address, etag: record.etag, sketch: review.sketch, actual: review.actual, writable: taskStore().writable, open: taskStore().open, files }) : null,
        h('p', { 'data-code-part': '', className: 'mb-4 border-b border-line pb-3 text-sm text-text-soft' }, l10n('workbench.ui.this-task-is-code-path-is-the-source', 'This task is code: {path} is its source. Each edit here is written into it; what the code computes is changed in the code.', { path: found.path })),
        h(TaskDetail, {
            // A change to the file from elsewhere (an agent's edit of the code) starts the page from the file again; its own
            // saves do not (the sheet or the draft open on it stays).
            key: taskStore().versionKey(found.path, record.etag),
            task: doc,
            body: record.text,
            // The version read; every save sends it as If-Match.
            etag: taskStore().writable ? record.etag : null,
            filePath: found.path,
            people: peopleOf([{ doc }]),
            subtasks,
            blockedBy: tasks.filter(t => doc.blockedBy.includes(t.doc.id)).map(link),
            blocks: tasks.filter(t => t.doc.blockedBy.includes(doc.id)).map(link),
            projects: doc.projects.map(id => { const p = projects.find(x => x.doc.id === id); return { id, name: p ? p.doc.name : id, href: projectHref(id) }; }),
            allProjects: projects.map(p => ({ id: p.doc.id, name: p.doc.name })),
            candidates: tasks.filter(t => t.doc.id !== doc.id).map(t => ({ id: t.doc.id, title: t.doc.title, status: t.doc.status })),
            // A thread is a run (docs/worlds-and-runs.md): `/run/<id>` opens it, or the cloud thread of that id when no run
            // here has it (threads.jsx).
            threadHref: doc.threadId ? `/run/${encodeURIComponent(doc.threadId)}` : null,
            // The refusal notice names the line the code computes the field at: this opens that file as code, beside,
            // at that line (docs/formats.md § tasks and projects in code).
            onOpenCode: line => taskStore().open(found.path, { line })
        }));
}


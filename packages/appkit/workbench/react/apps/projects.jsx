/**
 * The projects app over `.project.tsx` files (docs/formats.md § tasks and projects in code). Old commandagi's pages
 * (routes/app/projects/page.tsx and [...node]/page.tsx) asked the platform's index; these server halves read the
 * files (local-tasks.jsx) and render old ProjectWorkspace verbatim. A project's named views (board /
 * timeline / table / calendar, grouped and filtered) stay in its own `.project.tsx` file (task-server.js answers
 * /platform/v1/me/projects).
 *
 *   /app/projects             the shell's Home (docs/home.md: "My Projects"); no page here answers it
 *   /app/projects/new         a new project (the Home's Blank)
 *   /app/projects/<id | path> one project: its progress and linked files (project-hub.jsx), then its board
 *   /app/projects/tasks…      the tasks: a folder's board and one task (task-pages.jsx); a `.task.tsx` opens here
 *
 * Both pages read the files again when a record changes on disk (FilesWatch): an agent's edit of a `.project.tsx` or a
 * `.task.tsx` shows without a reload.
 */
import { createElement as h } from 'react';
import { notFound } from 'next/navigation';
import { pages } from '../pages.jsx';
import { NewProjectPage } from '@web/routes/app/projects/NewProject.tsx';
import { TasksBoard, TaskPage } from './task-pages.jsx';
import { ProjectWorkspace } from '@web/routes/app/projects/[...node]/ProjectWorkspace.tsx';
import { TaskTimelineView } from './task-timeline-view.jsx';
import { readTimelineSettings, readTaskRecords } from './task-timeline-data.js';
import { subtaskIds, isRecordPath, resolveFrom, CODE_RECORD } from './task-files.js';
import { FilesWatch } from './watch-client.jsx';
import { ProjectHub } from './project-hub.jsx';
import { loadTasks, peopleOf, taskHref, laneLabelsOf, withProjectTasks, taskStore } from './local-tasks.jsx';
import { inProject, projectFolderOf } from '@commandagi/primitives/task';

const CLOSED = ['done', 'cancelled'];
/** The records and their texts: what both pages draw. */
const drawn = p => CODE_RECORD.test(p) || /\.md$/i.test(p);
/** One short text that changes when any of `value` does (FNV-1a of its JSON): a page keyed by it starts again from the files. */
function versionOf(value) {
    const text = JSON.stringify(value);
    let x = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        x ^= text.charCodeAt(i);
        x = Math.imul(x, 0x01000193) >>> 0;
    }
    return `${x.toString(16)}-${text.length}`;
}
/** The project's linked files, each resolved from the project file's folder, and whether its folder lists it. */
async function linkedFiles(files, path, refs) {
    const listed = new Map();
    return Promise.all(refs.map(async ref => {
        const at = resolveFrom(path, ref), dir = at.split('/').slice(0, -1).join('/');
        if (!listed.has(dir))
            listed.set(dir, files.list(dir).then(ps => new Set(ps), () => new Set()));
        return { ref, path: at, exists: (await listed.get(dir)).has(at) };
    }));
}
async function ProjectPage({ params }) {
    const { node } = await params;
    const addressed = (Array.isArray(node) ? node : [node]).map(s => { try {
        return decodeURIComponent(s);
    }
    catch {
        return s;
    } }).join('/');
    const { tasks, projects, unreadable } = await loadTasks();
    const project = projects.find(p => p.doc.id === addressed) ?? projects.find(p => p.path === addressed);
    if (!project)
        notFound();
    const mine = tasks.filter(t => inProject({ path: t.path, projects: t.doc.projects }, { path: project.path, id: project.doc.id }));
    // A project is a folder: its timeline reads that folder's settings and thread, and a task made on it is written there.
    const folder = projectFolderOf(project.path), files = taskStore().files;
    const settings = await readTimelineSettings(files, folder), { records, run } = await readTaskRecords(files, folder, settings.thread);
    const timeline = { settings, records, run, files, dir: folder, paths: Object.fromEntries(mine.map(t => [t.doc.id, t.path])), readOnly: !taskStore().writable };
    const counted = mine.filter(t => !['cancelled', 'declined'].includes(t.doc.status));
    const progress = { total: counted.length, done: counted.filter(t => t.doc.status === 'done').length, open: counted.filter(t => !CLOSED.includes(t.doc.status)).length };
    const linked = await linkedFiles(files, project.path, project.doc.files ?? []);
    // The page starts again from the files whenever the project or one of its tasks changed (here, or an agent's edit).
    const version = versionOf([project.doc, mine.map(t => t.doc)]);
    return h('div', { className: 'mx-auto flex max-w-7xl flex-col gap-4 px-4 pb-8 pt-3' },
        h(FilesWatch, { files, match: drawn }),
        h(ProjectWorkspace, {
            key: version,
            summary: h(ProjectHub, { id: project.doc.id, name: project.doc.name, path: project.path, progress, files: linked, list: () => files.list(''), open: taskStore().open, writable: taskStore().writable }),
            project: project.doc,
            folder,
            tasks: mine.map(t => t.doc),
            people: peopleOf(mine),
            hrefs: Object.fromEntries(mine.map(t => [t.doc.id, taskHref(t.doc.id)])),
            laneLabels: laneLabelsOf(projects),
            subtasks: subtaskIds(mine),
            timelineView: (props, dated) => h(TaskTimelineView, { ...timeline, tasks: props.allTasks ?? props.tasks, hrefs: props.hrefs ?? {}, dated, now: Date.now() }),
            unreadable: unreadable.filter(u => isRecordPath(u.path, 'task')).length
        }));
}

export default withProjectTasks(pages({
    '/app/projects/new': NewProjectPage,
    '/app/projects/tasks': TasksBoard,
    '/app/projects/tasks/[...node]': TaskPage,
    '/app/projects/[...node]': ProjectPage
}, { home: '/app/projects' }));

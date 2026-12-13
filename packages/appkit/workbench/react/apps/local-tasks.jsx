/**
 * The shared half of the tasks and projects apps: the project's files as old commandagi's task backend
 * (task-server.js), installed while either app is mounted, and the data the server halves read (old lib/tasksClient,
 * from files). One shared chunk, so both apps see one store.
 */
import { createElement as h, useEffect, useMemo } from 'react';
import { TaskDoc, ProjectDoc } from '@commandagi/primitives/task';
import { answerEdgeLocally } from '../cloud.js';
import { createTaskServer, isTaskRoute } from './task-server.js';
import { taskCode } from './task-code.js';
import { l10n } from '../../i18n.js';

let current = null;
const mounted = new Set();
/** The store the pages read: the project of the most recently mounted tasks/projects pane. */
export function taskStore() {
    if (!current)
        throw Error(l10n('workbench.ui.the-tasks-app-has-no-folder', 'The tasks app has no folder (open it from the workbench)'));
    return current;
}
/** Wraps an app's page component: the pane's `files` become the task store and answer the task routes. */
export function withProjectTasks(Inner) {
    return function ProjectTasksApp(props) {
        const store = useMemo(() => props.files ? createTaskServer({ files: props.files, code: taskCode(), shape: (kind, doc) => (kind === 'task' ? TaskDoc : ProjectDoc).safeParse(doc).data ?? doc }) : null, [props.files]);
        if (store)
            current = store;
        useEffect(() => {
            if (!store)
                return;
            mounted.add(store);
            const off = answerEdgeLocally(isTaskRoute, (method, url, headers, text) => store.handle(method, url, headers, text));
            return () => { off(); mounted.delete(store); if (current === store)
                current = [...mounted].pop() ?? null; };
        }, [store]);
        if (!store)
            return h('div', { className: 'p-6 text-sm text-muted' }, l10n('workbench.ui.this-pane-has-no-folder', 'This pane has no folder'));
        return h(Inner, props);
    };
}
/**
 * All tasks and projects (under `dir` when given: a board of one folder never walks the whole drive), validated as old TaskDoc / ProjectDoc. A record the schema rejects is reported with the
 * reason, like a file that is not JSON.
 */
export async function loadTasks(dir = '') {
    const { tasks, projects, unreadable } = await taskStore().load(dir);
    const bad = [...unreadable];
    const ok = (schema, list) => list.flatMap(r => { const p = schema.safeParse(r.doc); if (p.success)
        return [{ ...r, doc: p.data }]; bad.push({ path: r.path, reason: p.error.issues.map(i => `${i.path.join('.') || 'doc'}: ${i.message}`).join('; ') }); return []; });
    return { tasks: ok(TaskDoc, tasks), projects: ok(ProjectDoc, projects), unreadable: bad };
}
/** Assignee refs → display. Old resolvePeople asked the platform; a file names them by ref only. */
export function peopleOf(tasks) {
    const out = {};
    for (const t of tasks)
        for (const ref of t.doc.assignees ?? []) {
            const [kind, ...rest] = ref.split(':');
            out[ref] ??= { name: rest.join(':') || ref, kind: kind === 'agent' ? 'agent' : 'user' };
        }
    return out;
}
export const taskHref = id => `/app/projects/tasks/${encodeURIComponent(id)}`;
export const projectHref = id => `/app/projects/${encodeURIComponent(id)}`;
export const laneLabelsOf = projects => Object.fromEntries(projects.map(p => [p.doc.id, p.doc.name]));

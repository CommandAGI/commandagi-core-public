/**
 * Old commandagi's task and project routes (`/platform/v1/me/tasks…`, `/platform/v1/me/projects…`, once D1 and R2)
 * answered from the project's plain files. Its client components (lib/useTaskWrites, lib/useTaskDocument,
 * components/tasks/TaskOperations, NewProject, ProjectWorkspace) run unchanged against it. A create takes every field
 * the app's New task operation sets (docs/operations-and-tools.md § tasks), and its text.
 *
 * The contract: a PATCH is a compare-and-set on `if-match` (an etag of the file's bytes); 412 `stale_file` when the file
 * changed, as the platform answers it;
 * no force path. A refused write (changed on disk and the person keeps theirs, or a read-only project) is a 409/403
 * the caller reports. Nothing is retried. Pure apart from `files` ({ list, read, write? }) and `code` (task-code.js).
 *
 * Markdown and subtasks are separate files (task-files.js): the etag is the record file's; text is written after its
 * record; a new subtask is written before the parent that lists it.
 *
 * DELETE moves the task's file, text and all subtask files to the Trash together (task-files.js `TRASH_DIR`), after
 * dropping a subtask from its parent's list, so a parent never lists a missing file. `restore(dir)` moves them back;
 * `trash()` lists them. A delete also removes the folders it emptied. `emptyTrash()` removes the Trash's folders for
 * good — the one act here that nothing restores, so only a person's own action calls it.
 *
 * A record is code (`.task.tsx`, `.project.tsx`, or the same in Python or Rust; docs/formats.md § tasks and projects in code). `code` (task-code.js)
 * runs it to read it, and writes each change back into its text as the smallest edit, from the text and the run this
 * request read; a new record is the whole file written from empty. What the code cannot say (a field it computes, a
 * subtask its loop writes) is refused before anything is written: 422 `{ error: <why, with the line>, code:
 * 'code_refused' }`.
 */
import { readRecordAt, listRecords, patchTask, resolveFrom, textFile, readText, subtaskPath, subtaskPaths, relativeTo, splitRecordPath, newTask, newProject, recordFileName, taskGroup, listTrash, trashDirFor, inTrash, isRecordPath, TRASH_DIR, TASK_EXT, PROJECT_EXT } from './task-files.js';
import { l10n } from '../../i18n.js';
import { CODE_EXTENSIONS } from '../../../../domain/world/catalogs.js';
import { doneRefusal } from '../../../../domain/world/task-evidence.js';
import { namedPass, holdElsewhere } from '../../../../domain/world/task-loop.js';

/** FNV-1a, hex (pure). It names a version; it is not a security boundary. */
export function etagOf(bytes) {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
        h ^= bytes[i];
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `"${h.toString(16).padStart(8, '0')}-${bytes.length}"`;
}
const json = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const ROUTE = /^\/platform\/v1\/me\/(tasks|projects)(?:\/([^/?#]+))?(?:\/(subtasks))?\/?(?:[?#].*)?$/;
/** `url`: a path, or a full URL on this origin (pure). */
export function isTaskRoute(url) { return ROUTE.test(String(url ?? '')); }
/**
 * A task set `done` must show the evidence it declares (domain/world/task-evidence.js): an `accepted:` line for each
 * `accept:` line, and no report of work not done. → the refusal to answer the write with, or null.
 */
function doneGate(text) {
    const r = doneRefusal(text);
    if (!r) return null;
    return r.code === 'accept-not-shown'
        ? json(422, { error: l10n('workbench.ui.the-accept-line-has-no-accepted-line', 'This task is not done: the accept line "{accept}" has no "accepted:" line.', { accept: r.accept }), code: 'evidence_refused', accept: r.accept })
        : json(422, { error: l10n('workbench.ui.the-task-text-says-the-work-was-not-done', 'This task is not done: its text says {marker}. Measure it, or set the task blocked with the reason.', { marker: r.marker }), code: 'evidence_refused', marker: r.marker });
}

/**
 * Remove the folders `paths` were in, each once the move left it holding nothing, deepest first: a folder, then each
 * parent the removal emptied. A folder that still holds a file stays, and so does one the source will not remove (a
 * folder left behind is cosmetic; the delete it follows has already happened). → the folders removed.
 */
async function pruneEmptied(files, paths) {
    if (typeof files.removeFolder !== 'function')
        return [];
    const gone = [], dirs = [...new Set(paths.map(p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')).filter(Boolean))];
    for (const dir of dirs.sort((a, b) => b.split('/').length - a.split('/').length)) {
        let at = dir;
        while (at && !gone.some(g => at === g || at.startsWith(`${g}/`))) {
            // A folder its source will not list is not one to remove.
            if (await files.list(at).then(entries => entries.length > 0, () => true))
                break;
            if (!(await files.removeFolder(at).then(() => true, () => false)))
                break;
            gone.push(at);
            at = at.includes('/') ? at.slice(0, at.lastIndexOf('/')) : '';
        }
    }
    return gone;
}

/**
 * `shape(kind, doc)`: a document as the app reads it (its schema's defaults filled), for what a route answers. A record
 * in code says only what is not a default, and the app's client reads every field; what is written is never shaped.
 */
export function createTaskServer({ files, code = null, shape = (_kind, doc) => doc, now = () => Date.now(), tasksDir = 'Tasks', addressOf = p => p }) {
    /** path → the version this server wrote last; path → the last version it did not write (`versionKey`). */
    const own = new Map(), outside = new Map();
    const bytesOf = b => b instanceof Uint8Array ? b : typeof b === 'string' ? new TextEncoder().encode(b) : new Uint8Array(b);
    /** The record at `path` as read (task-files.js readRecordAt), or null. */
    async function readAt(path, kind) {
        const raw = await files.read(path);
        if (!raw)
            return null;
        const r = await readRecordAt(path, raw, kind, code);
        return { path, ...r, bytes: bytesOf(raw) };
    }
    /**
     * The record a call names: { path, bytes, raw, code? } or null. A conflict copy of it never answers. The name is a
     * path, an address that ends with the path (docs/addresses.md), or an id (docs/agents.md § the task loop). One
     * folder may hold several files of one id (each pass of a section's task is its own file). A read by such an id
     * takes the open one, else the one written last (`namedPass`). A write by it is refused (`ambiguous`): it names
     * every address, and the caller names one (2026-10-25: two members' `task_update` by id wrote the pass-2 task).
     */
    async function find(kind, id, { write = false } = {}) {
        const paths = (await files.list('')).filter(p => isRecordPath(p, kind) && !inTrash(p));
        const named = typeof id === 'string' && /\.(tsx|jsx|py|rs)$/i.test(id) ? paths.find(p => id === p || id.endsWith(`/${p}`)) : null;
        if (named) {
            try {
                const r = await readAt(named, kind);
                if (r)
                    return r;
            }
            catch { }
        }
        const hits = [];
        for (const path of paths) {
            try {
                const r = await readAt(path, kind);
                if (r?.doc.id === id)
                    hits.push(r);
            }
            catch { }
        }
        if (write && hits.length > 1)
            return { ambiguous: hits.map(r => addressOf(r.path)) };
        return namedPass(hits.map(r => ({ status: r.raw.body.status, updatedAt: r.raw.body.updatedAt, r })))?.r ?? null;
    }
    /**
     * Write `document` at `path`: a text as it is, or a record as the change from `from` (the record as read; none for a
     * new file) written back into its code. → { bytes } or { refused: Response }.
     */
    async function write(path, document, from = null) {
        if (!files.write)
            return { refused: json(403, { error: l10n('workbench.ui.this-folder-is-read-only', 'This folder is read-only'), code: 'read_only' }) };
        let bytes;
        if (typeof document !== 'string') {
            if (!code)
                return { refused: json(403, { error: l10n('workbench.ui.a-record-in-code-runs-in-the-sandbox', 'A {kind} in code runs in the code sandbox, which this reader does not have', { kind: document.kind }), code: 'read_only' }) };
            const r = code.write(path, from?.code?.text ?? '', from?.code?.declared ?? null, document.body);
            if (r.kind === 'refused')
                return { refused: json(422, { error: r.reason, code: 'code_refused' }) };
            bytes = new TextEncoder().encode(r.text);
        }
        else
            bytes = new TextEncoder().encode(document);
        try {
            await files.write(path, bytes);
        }
        catch (e) {
            return { refused: json(409, { error: e.message, code: 'not_written' }) };
        }
        own.set(path, etagOf(bytes));
        return { bytes };
    }
    async function takenIn(dir) {
        return new Set((await files.list(dir)).filter(p => p.split('/').slice(0, -1).join('/') === dir).map(p => p.split('/').pop()));
    }
    /** The live task whose list names `path`, as read, or null. */
    async function parentOf(path) {
        for (const r of (await listRecords(files, 'task', '', code)).records)
            if (subtaskPaths(r.path, r.doc).includes(path))
                return readAt(r.path, 'task');
        return null;
    }
    /** Moves `moves` ([{ from, to }]) in order; on a refusal moves back what moved and throws. */
    async function moveAll(moves) {
        const done = [];
        try {
            for (const m of moves) {
                await files.rename(m.from, m.to);
                done.push(m);
            }
        }
        catch (e) {
            for (const m of done.reverse())
                await files.rename(m.to, m.from).catch(() => { });
            throw e;
        }
    }
    /**
     * A new task with every field the caller gave (the api Worker's `POST /me/tasks` takes the same `doc`): what New
     * task's panel and `task_create` set. Its id, its dates of record and what it lists are never the caller's.
     */
    function createdTask(given) {
        const { title, projects, id: _i, createdAt: _c, updatedAt: _u, closedAt: _x, createdBy: _b, ...rest } = given ?? {};
        return patchTask(newTask({ title, projects: projects ?? [], now: now() }), rest, now());
    }
    /** The task naming its `.md` when it is created with text: → { raw, path } (task-files.js textFile), else null. */
    const withText = (document, path, text) => typeof text === 'string' && text ? textFile(document, path) : null;
    /**
     * The task of this folder that a create's key names, as a route answers it, or null. A repeat of a create with a key
     * answers the task it made and writes nothing (an agent repeats a create: 2026-11-11). A task in the Trash is not listed.
     */
    async function keyedTask(given) {
        const key = given?.taskKey;
        if (typeof key !== 'string' || !key)
            return null;
        for (const r of (await listRecords(files, 'task', '', code)).records)
            if (r.doc.taskKey === key)
                return json(200, { task: { doc: shape('task', r.doc), path: r.path }, existing: true });
        return null;
    }
    async function freePath(dir, title, ext) {
        const name = recordFileName(title, ext, await takenIn(dir));
        return dir ? `${dir}/${name}` : name;
    }
    return {
        name: files.name ?? '',
        /**
         * A page's version of the file at `path`: the last version this server did not write. A page keyed by it starts
         * again from the file when the file changed from elsewhere (an agent's edit), and not after its own save.
         */
        versionKey(path, etag) {
            if (own.get(path) !== etag)
                outside.set(path, etag);
            return outside.get(path) ?? etag;
        },
        writable: typeof files.write === 'function',
        /** dir-view.js reads a folder's `.view.json` through these. */
        files,
        open: (path, options) => files.open?.(path, options),
        async handle(method, url, headers, text) {
            const m = ROUTE.exec(String(url).replace(/^https?:\/\/[^/]+/, ''));
            if (!m)
                return json(404, { error: l10n('workbench.ui.not-a-task-route', 'Not a task route') });
            const [, what, id, sub] = m, body = text ? JSON.parse(text) : {}, ifMatch = headers.get?.('if-match') ?? headers['if-match'] ?? null;
            const kind = what === 'tasks' ? 'task' : 'project';
            if (method === 'POST' && !id) {
                const existing = kind === 'task' ? await keyedTask(body.doc) : null;
                if (existing)
                    return existing;
                const dir = typeof body.dir === 'string' ? body.dir.replace(/^\/+|\/+$/g, '') : tasksDir;
                let document = kind === 'task' ? createdTask(body.doc) : newProject({ name: body.doc?.name, now: now() });
                if (kind === 'project' && body.doc?.glyph)
                    document.body.glyph = body.doc.glyph;
                const path = await freePath(dir, kind === 'task' ? document.body.title : document.body.name, kind === 'task' ? TASK_EXT : PROJECT_EXT);
                // A task's or a project's text is its own `.md` beside it, as on the platform.
                const said = withText(document, path, body.body);
                if (kind === 'task' && (said?.raw ?? document).body.status === 'done') {
                    const refused = doneGate(body.body);
                    if (refused)
                        return refused;
                }
                const w = await write(path, said?.raw ?? document);
                if (w.refused)
                    return w.refused;
                const t = said ? await write(said.path, body.body) : null;
                return t?.refused ?? json(201, { [kind]: { doc: shape(kind, (said?.raw ?? document).body), path } }, { etag: etagOf(w.bytes) });
            }
            const wanted = id ? decodeURIComponent(id) : null, found = wanted ? await find(kind, wanted, { write: method !== 'GET' }) : null;
            if (found?.ambiguous)
                return json(409, { error: 'ambiguous_task', message: l10n('workbench.ui.the-id-names-several-files', 'The id {value} names {count} files: {addresses}. Name one file by its address.', { value: wanted, count: found.ambiguous.length, addresses: found.ambiguous.join(', ') }), addresses: found.ambiguous });
            if (!found)
                return json(404, { error: l10n('workbench.ui.no-kind-value-in-this-folder', 'No {kind} {value} in this folder', { kind, value: id ?? '' }) });
            if (method === 'GET')
                return json(200, { [kind]: { doc: shape(kind, found.raw.body), body: await readText(files, found.path, found.raw.body), path: found.path, code: true } }, { etag: etagOf(found.bytes) });
            if (ifMatch && ifMatch !== etagOf(found.bytes))
                return json(412, { error: 'stale_file', message: l10n('workbench.ui.path-changed-since-it-was-read', '{path} changed since it was read', { path: found.path }) });
            if (method === 'DELETE' && kind === 'task' && !sub) {
                if (!files.write || typeof files.rename !== 'function')
                    return json(403, { error: l10n('workbench.ui.this-folder-cannot-move-files-to-its-trash', 'This folder cannot move files to its Trash'), code: 'read_only' });
                // Drop from the parent's list first: a parent never lists a missing file.
                const parent = await parentOf(found.path);
                if (parent) {
                    const kept = parent.raw.body.subtasks.filter(rel => resolveFrom(parent.path, rel) !== found.path);
                    const w = await write(parent.path, { ...parent.raw, body: { ...parent.raw.body, subtasks: kept, updatedAt: now() } }, parent);
                    if (w.refused)
                        return w.refused;
                }
                const group = await taskGroup(files, found.path, new Set(), code), dir = await trashDirFor(files, now());
                try {
                    await moveAll(group.map(p => ({ from: p, to: `${dir}/${p}` })));
                }
                catch (e) {
                    // Put the parent's bytes back as they were read.
                    if (parent)
                        await files.write(parent.path, parent.bytes);
                    return json(409, { error: e.message, code: 'not_moved' });
                }
                // The folders the move emptied go too: a task that took its folder's last file leaves no empty folder.
                return json(200, { ok: true, deleted: found.raw.body.id, trash: dir, trashed: group, folders: await pruneEmptied(files, group) });
            }
            if (method === 'DELETE' && kind === 'project' && !sub) {
                // The project's file and its text go to the Trash; its folder and its tasks stay where they are.
                if (!files.write || typeof files.rename !== 'function')
                    return json(403, { error: l10n('workbench.ui.this-folder-cannot-move-files-to-its-trash', 'This folder cannot move files to its Trash'), code: 'read_only' });
                const readme = found.raw.body.readme ? resolveFrom(found.path, found.raw.body.readme) : null;
                const group = [found.path, ...(readme && (await files.read(readme).catch(() => null)) ? [readme] : [])], dir = await trashDirFor(files, now());
                try {
                    await moveAll(group.map(p => ({ from: p, to: `${dir}/${p}` })));
                }
                catch (e) {
                    return json(409, { error: e.message, code: 'not_moved' });
                }
                return json(200, { ok: true, deleted: found.raw.body.id, trash: dir, trashed: group });
            }
            if (method === 'POST' && sub === 'subtasks' && kind === 'task') {
                const existing = await keyedTask(body.doc);
                if (existing)
                    return existing;
                // Write the child first; then the parent lists it.
                let child = createdTask(body.doc);
                const { dir, stem } = splitRecordPath(found.path), folder = dir ? `${dir}/${stem}` : stem;
                const childPath = subtaskPath(found.path, child.body.title, await takenIn(folder));
                const next = { ...found.raw, body: { ...found.raw.body, subtasks: [...(found.raw.body.subtasks ?? []), relativeTo(found.path, childPath)] } };
                // A parent whose code cannot say the new list (a loop writes its subtasks) refuses before the child is written.
                const said = code?.write(found.path, found.code.text, found.code.declared, next.body);
                if (said?.kind === 'refused')
                    return json(422, { error: said.reason, code: 'code_refused' });
                const text = withText(child, childPath, body.body);
                if (text)
                    child = text.raw;
                const c = await write(childPath, child);
                if (c.refused)
                    return c.refused;
                const t = text ? await write(text.path, body.body) : null;
                if (t?.refused)
                    return t.refused;
                const w = await write(found.path, next, found);
                return w.refused ?? json(201, { task: { doc: shape('task', child.body), path: childPath } }, { etag: etagOf(w.bytes) });
            }
            if (method === 'PATCH') {
                // A project's id, its dates of record and its text's name are the file's, never the caller's (the platform's
                // route keeps them the same way).
                const { id: _i, createdAt: _c, updatedAt: _u, readme: _r, ...projectPatch } = kind === 'project' ? body.doc ?? {} : {};
                // One task, one holder (docs/agent-clis.md § one task, one holder): a `doing` write while another thread's lease
                // stands is refused, and a thread's own `doing` write is its hold, stamped with its run id and the time.
                const thread = headers.get?.('x-commandagi-thread') ?? headers['x-commandagi-thread'] ?? null;
                if (kind === 'task' && body.doc?.status === 'doing' && thread) {
                    const held = holdElsewhere(found.raw.body, thread, now());
                    if (held)
                        return json(409, { error: 'held_elsewhere', message: l10n('workbench.ui.the-thread-holds-the-task', 'The thread {thread} holds this task; its lease lasts until {until}.', { thread: held.thread, until: new Date(held.until).toISOString() }), thread: held.thread, until: held.until });
                    body.doc = { ...body.doc, threadId: thread };
                }
                let next = kind === 'task' ? patchTask(found.raw, body.doc ?? {}, now()) : { ...found.raw, body: { ...found.raw.body, ...projectPatch, updatedAt: now() } };
                const text = typeof body.body === 'string' && (body.body || next.body.readme) ? textFile(next, found.path) : null;
                if (text)
                    next = text.raw;
                // The evidence rule reads the text the write leaves: the one given, else the task's own.
                if (kind === 'task' && next.body.status === 'done') {
                    const refused = doneGate(text ? body.body : await readText(files, found.path, next.body));
                    if (refused)
                        return refused;
                }
                const w = await write(found.path, next, found);
                if (w.refused)
                    return w.refused;
                if (text) {
                    const t = await write(text.path, body.body);
                    if (t.refused)
                        return t.refused;
                }
                return json(200, { [kind]: { doc: shape(kind, next.body), body: text ? body.body : await readText(files, found.path, next.body), path: found.path } }, { etag: etagOf(w.bytes) });
            }
            return json(405, { error: l10n('workbench.ui.method-is-not-answered-here', '{method} is not answered here', { method }) });
        },
        /** Every record of `kind` in the folder (task-files.js listRecords, through this server's code). */
        records: kind => listRecords(files, kind, '', code),
        /** task-files.js listTrash, newest delete first. */
        trash: () => listTrash(files, code),
        /**
         * Every group's folder goes, for good: one delete each (task-files.js `Trash/<when>/`), the folders under them
         * with it, and the Trash folder itself once it holds nothing. Refused before anything moves when the source
         * cannot remove a folder. → { emptied: [dirs], folders: [dirs removed beyond them] }.
         */
        async emptyTrash() {
            if (typeof files.removeFolder !== 'function')
                throw Error(l10n('workbench.ui.this-folder-cannot-empty-its-trash', 'This folder cannot empty its Trash: its files cannot be removed here'));
            const groups = await listTrash(files, code);
            for (const g of groups)
                await files.removeFolder(g.dir);
            return { emptied: groups.map(g => g.dir), folders: await pruneEmptied(files, groups.map(g => g.dir)) };
        },
        /**
         * All or none: an existing file is never replaced (refused before anything moves). A task restored into a
         * task's folder is listed by that task again. → { restored: [paths] }.
         */
        async restore(dir) {
            const group = (await listTrash(files, code)).find(g => g.dir === dir);
            if (!group)
                throw Error(l10n('workbench.ui.nothing-in-the-trash-at-dir', 'Nothing in the Trash at {dir}', { dir }));
            if (typeof files.rename !== 'function')
                throw Error(l10n('workbench.ui.this-folder-cannot-move-files-to-its-trash', 'This folder cannot move files to its Trash'));
            for (const f of group.files)
                if (await files.read(f.to))
                    throw Error(l10n('workbench.ui.path-already-exists-nothing-was-restored', '{path} already exists: nothing was restored', { path: f.to }));
            await moveAll(group.files.map(f => ({ from: f.from, to: f.to })));
            for (const t of group.tasks) {
                const { dir: folder } = splitRecordPath(t.path);
                if (!folder)
                    continue;
                // The task whose folder it is back in: `<folder>.task.<language>`.
                try {
                    let parentPath = null, parent = null;
                    for (const x of CODE_EXTENSIONS)
                        if ((parent = await readAt(parentPath = `${folder}.task.${x}`, 'task')))
                            break;
                    if (parent && !subtaskPaths(parentPath, parent.raw.body).includes(t.path))
                        await write(parentPath, { ...parent.raw, body: { ...parent.raw.body, subtasks: [...(parent.raw.body.subtasks ?? []), relativeTo(parentPath, t.path)], updatedAt: now() } }, parent);
                }
                catch { }
            }
            return { restored: group.files.map(f => f.to) };
        },
        /** { tasks, projects, unreadable } with paths and etags (listRecords), under `dir` when given. */
        async load(dir = '') {
            const [t, p] = await Promise.all([listRecords(files, 'task', dir, code), listRecords(files, 'project', dir, code)]);
            return { tasks: t.records, projects: p.records, unreadable: [...t.unreadable, ...p.unreadable] };
        },
        async read(kind, path) {
            const r = await readAt(path, kind);
            if (!r)
                return null;
            const subtasks = [];
            for (const p of kind === 'task' ? subtaskPaths(path, r.doc) : []) {
                try {
                    const child = await readAt(p, 'task');
                    if (child)
                        subtasks.push({ path: p, doc: child.doc });
                }
                catch { }
            }
            return { path, doc: r.doc, text: await readText(files, path, r.doc), subtasks, etag: etagOf(r.bytes), code: true };
        }
    };
}

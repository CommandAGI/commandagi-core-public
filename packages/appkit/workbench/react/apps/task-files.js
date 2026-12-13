/**
 * Tasks and projects as files in code (docs/formats.md § tasks and projects in code): a `.task.tsx` or `.project.tsx`
 * declares old commandagi's TaskDoc / ProjectDoc. It is read by running it (`code.read`: the sandbox) and written by
 * writing each edit back into it (`code.write`: the shared layer's write-back, or a refusal by name and line). `code`
 * is `task-code.js`'s; without it a record is listed as unreadable, with the reason. Its markdown is a separate `.md`
 * file named by `readme`. Subtasks are separate `.task.tsx` files in a folder named after the task's stem, listed by
 * relative path in `subtasks`. No index, no server: a change writes the files it touches.
 *
 * In memory a record travels as `{ kind, body }`: `body` is the document the code declares.
 *
 * Pure (no DOM, no React); react/apps/tasks.jsx and projects.jsx render and write through it.
 */
import { l10n } from '../../i18n.js';
import { codeFile } from '../../../../domain/world/catalogs.js';
import { TRASH_DIR, trashStamp } from '../../../../domain/world/sync.js';
export const TASK_EXT = '.task.tsx', PROJECT_EXT = '.project.tsx';
/** A task or a project in any language: `Ship it.task.tsx`, `Launch.project.py`, `Order pumps.task.rs`. */
export const CODE_RECORD = codeFile('\\.(task|project)', 'i');
const RECORD = { task: codeFile('\\.task', 'i'), project: codeFile('\\.project', 'i') };
/** Whether `path` is a record of `kind`. */
export const isRecordPath = (path, kind) => RECORD[kind === 'task' ? 'task' : 'project'].test(path);
/** The ending of a task written in the language of the record at `path` (`.task.py` beside a `.task.py`). */
export const taskExtBeside = path => ['', 'task', CODE_RECORD.exec(path)?.[0].split('.').pop().toLowerCase() ?? 'tsx'].join('.');
const CLOSED = ['done', 'cancelled', 'declined'];
const decoder = new TextDecoder();

/** `Notes/Ship it.task.tsx` → { dir: 'Notes', name: 'Ship it.task.tsx', stem: 'Ship it' } (pure). */
export function splitRecordPath(path) {
    const i = path.lastIndexOf('/'), name = i < 0 ? path : path.slice(i + 1), code = CODE_RECORD.exec(name);
    return { dir: i < 0 ? '' : path.slice(0, i), name, stem: code ? name.slice(0, code.index) : name };
}
/** Refuses a path that leaves the project. */
export function resolveFrom(from, rel) {
    const out = splitRecordPath(from).dir.split('/').filter(Boolean);
    for (const seg of String(rel).split('/')) {
        if (!seg || seg === '.')
            continue;
        if (seg === '..') {
            if (!out.length)
                throw Error(l10n('workbench.ui.rel-leaves-the-project', '{rel} leaves the project', { rel }));
            out.pop();
        }
        else
            out.push(seg);
    }
    return out.join('/');
}
/** The inverse of resolveFrom. */
export function relativeTo(from, full) {
    const a = splitRecordPath(from).dir.split('/').filter(Boolean), b = full.split('/').filter(Boolean);
    let i = 0;
    while (i < a.length && i < b.length - 1 && a[i] === b[i])
        i++;
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/** FNV-1a of a text, 8 hex digits (pure). */
function fnv(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}
/**
 * What an empty record in code is until its first edit: its id from its path (the same on every read, so the board can
 * address it; the first edit writes it into the file) and its stem as its title or name.
 */
export function emptyCodeRecord(path, kind) {
    const { stem } = splitRecordPath(path), slug = stem.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || kind;
    return { id: `${slug}-${fnv(path)}`, [kind === 'task' ? 'title' : 'name']: stem };
}
/**
 * The record at `path` → { kind, doc, raw, bytes, code } (`code`: the text and what its run declared, which a
 * write-back starts from), or throws with the reason.
 */
export async function readRecordAt(path, bytes, want, code) {
    if (!isRecordPath(path, want))
        throw Error(l10n('workbench.ui.not-a-kind-in-code', 'Not a {kind} in code (.{kind}.tsx, .{kind}.py or .{kind}.rs)', { kind: want }));
    if (!code)
        throw Error(l10n('workbench.ui.a-record-in-code-runs-in-the-sandbox', 'A {kind} in code runs in the code sandbox, which this reader does not have', { kind: want }));
    const text = typeof bytes === 'string' ? bytes : decoder.decode(bytes), declared = await code.read(path, text);
    if (declared.format !== want)
        throw Error(l10n('workbench.ui.a-kind-document-not-a-want', 'A {kind} document, not a {want}', { kind: declared.format, want }));
    const doc = declared.doc ?? emptyCodeRecord(path, want);
    if (typeof doc.id !== 'string' || !doc.id)
        throw Error(l10n('workbench.ui.it-declares-no-id', 'It declares no id'));
    return { kind: want, doc, raw: { kind: want, body: doc }, bytes, code: { text, declared } };
}
/** The project paths of the subtask files a task's body lists, in its order (pure). */
export const subtaskPaths = (path, doc) => (Array.isArray(doc?.subtasks) ? doc.subtasks : []).map(rel => resolveFrom(path, rel));
/** '' when the body names no `.md` or the file is missing. */
export async function readText(files, path, doc) {
    if (!doc?.readme)
        return '';
    const bytes = await files.read(resolveFrom(path, doc.readme));
    return bytes ? (typeof bytes === 'string' ? bytes : decoder.decode(bytes)) : '';
}

/**
 * files: { list(dir) → paths, read(path) → bytes | null }. Resolves to
 * { records: [{ path, doc, parent, subtasks: { total, done } | null }], unreadable: [{ path, reason }] }.
 * `parent` is the task whose list names it (null at top level); `subtasks` counts listed subtasks that were read.
 * An unreadable file is reported, never dropped or guessed.
 */
export async function listRecords(files, kind, dir = '', code = null) {
    const paths = (await files.list(dir)).filter(p => isRecordPath(p, kind) && !p.split('/').some(s => s.startsWith('.')) && !inTrash(p));
    const records = [], unreadable = [];
    await Promise.all(paths.map(async (path) => {
        const bytes = await files.read(path);
        if (!bytes)
            return void unreadable.push({ path, reason: l10n('workbench.ui.could-not-be-read', 'Could not be read') });
        try {
            const r = await readRecordAt(path, bytes, kind, code);
            records.push({ path, doc: r.doc, parent: null, subtasks: null });
        }
        catch (e) {
            unreadable.push({ path, reason: e.message });
        }
    }));
    const byPath = new Map(records.map(r => [r.path, r]));
    for (const r of records) {
        const kids = kind === 'task' ? subtaskPaths(r.path, r.doc).map(p => byPath.get(p)).filter(Boolean) : [];
        for (const k of kids)
            k.parent = r.path;
        if (kids.length)
            r.subtasks = { total: kids.length, done: kids.filter(k => CLOSED.includes(k.doc.status)).length };
    }
    records.sort((a, b) => a.path.localeCompare(b.path));
    unreadable.sort((a, b) => a.path.localeCompare(b.path));
    return { records, unreadable };
}

/**
 * Parent id → ids of its listed subtasks that were read, in list order (pure). An unlisted task in a task's folder
 * is drawn at the top level.
 */
export function subtaskIds(records) {
    const byPath = new Map(records.map(r => [r.path, r.doc.id])), out = {};
    for (const r of records) {
        const ids = subtaskPaths(r.path, r.doc).map(p => byPath.get(p)).filter(id => id && id !== r.doc.id);
        if (ids.length)
            out[r.doc.id] = [...new Set(ids)];
    }
    return out;
}

/**
 * Trash: `Trash/<when>/<original path>`, one folder per delete (`<when> 2` for a second delete in the same second).
 * Restore moves files back. Only the files' location records the move.
 */
/**
 * The folders of a tasks board: `shown`, the folder it shows and whose `.view.json` and timeline settings it reads
 * (`?dir=`, else a project's folder, else the pane's folder: ''), and `board`, where a new task is written (that
 * folder, or `Tasks/` of the pane's folder).
 */
export function boardFolders(dir, projectFolder = null) {
    const shown = String(dir ?? '').replace(/^\/+|\/+$/g, '') || projectFolder || '';
    return { shown, board: shown || 'Tasks' };
}
export { TRASH_DIR, trashStamp };
export const inTrash = path => path === TRASH_DIR || path.startsWith(`${TRASH_DIR}/`);
/** The paths a listing gives: a file source lists entries, the project's files list paths. */
const listedPaths = entries => (entries ?? []).map(e => (typeof e === 'string' ? e : e.path));
/**
 * The Trash folder the next delete goes in: `Trash/<when>`, or `Trash/<when> 2` when a delete already took that
 * second. Nothing is made here: moving a file into it makes the folder.
 */
export async function trashDirFor(files, now = Date.now()) {
    const taken = new Set(listedPaths(await files.list(TRASH_DIR).catch(() => [])).map(p => p.split('/')[1]));
    let when = trashStamp(now);
    for (let i = 2; taken.has(when); i++)
        when = `${trashStamp(now)} ${i}`;
    return `${TRASH_DIR}/${when}`;
}
/**
 * Delete one file into the project's Trash: it moves to `Trash/<when>/<its path>`, where the tasks app lists and
 * restores it and "empty trash" removes it for good (docs/formats.md § the Trash). A delete is never for good. → its
 * path in the Trash.
 */
export async function moveToTrash(files, path, now = Date.now()) {
    if (inTrash(path))
        throw Error(l10n('workbench.ui.path-is-already-in-the-trash', '{path} is already in the Trash', { path }));
    if (typeof files?.rename !== 'function')
        throw Error(l10n('workbench.ui.this-folder-cannot-move-files-to-its-trash', 'This folder cannot move files to its Trash'));
    const to = `${await trashDirFor(files, now)}/${path}`;
    await files.rename(path, to);
    return to;
}
/**
 * A task's files in order: its file, its text, then each listed subtask recursively, if present. An unlisted orphan in
 * its folder is not part of it.
 */
export async function taskGroup(files, path, seen = new Set(), code = null) {
    if (seen.has(path))
        return [];
    seen.add(path);
    const bytes = await files.read(path);
    if (!bytes)
        return [];
    const out = [path];
    let doc;
    try {
        doc = (await readRecordAt(path, bytes, 'task', code)).doc;
    }
    catch {
        return out;
    }
    if (doc.readme) {
        const text = resolveFrom(path, doc.readme);
        if (!seen.has(text) && await files.read(text)) {
            seen.add(text);
            out.push(text);
        }
    }
    for (const child of subtaskPaths(path, doc))
        out.push(...await taskGroup(files, child, seen, code));
    return out;
}
/**
 * One entry per delete, newest first: { dir: 'Trash/<when>', when, files: [{ from, to }], tasks: [{ path, title }] }.
 * `to` is the original path; `tasks` are the group's roots. A file put in the Trash by hand is listed too.
 */
export async function listTrash(files, code = null) {
    const groups = new Map();
    for (const from of await files.list(TRASH_DIR)) {
        const rest = from.slice(TRASH_DIR.length + 1), cut = rest.indexOf('/');
        if (cut < 0)
            continue;
        const when = rest.slice(0, cut), g = groups.get(when) ?? { dir: `${TRASH_DIR}/${when}`, when, files: [], tasks: [] };
        g.files.push({ from, to: rest.slice(cut + 1) });
        groups.set(when, g);
    }
    for (const g of groups.values()) {
        const records = [];
        for (const f of g.files.filter(f => isRecordPath(f.to, 'task')))
            try {
                records.push({ path: f.to, doc: (await readRecordAt(f.to, await files.read(f.from), 'task', code)).doc });
            }
            catch { }
        const listed = new Set(records.flatMap(r => subtaskPaths(r.path, r.doc)));
        g.tasks = records.filter(r => !listed.has(r.path)).map(r => ({ path: r.path, title: r.doc.title ?? r.path })).sort((a, b) => a.path.localeCompare(b.path));
        g.files.sort((a, b) => a.to.localeCompare(b.to));
    }
    return [...groups.values()].sort((a, b) => b.when.localeCompare(a.when));
}

/**
 * The caller owns `updatedAt` and `closedAt` (old useTaskWrites' contract): closedAt is set on a closed status and
 * cleared on reopen. `readme`, `subtasks` and unknown keys are kept.
 */
export function patchTask(raw, patch, now) {
    const before = raw.body ?? {}, { readme: _r, subtasks: _s, ...rest } = patch ?? {}, doc = { ...before, ...rest, updatedAt: now };
    if (rest.status !== undefined) {
        if (CLOSED.includes(rest.status) && !CLOSED.includes(before.status))
            doc.closedAt = now;
        else if (!CLOSED.includes(rest.status))
            delete doc.closedAt;
    }
    for (const [k, v] of Object.entries(doc))
        if (v === undefined)
            delete doc[k];
    return { ...raw, body: doc };
}
/**
 * The `.md` the body names, else `<stem>.md` beside it. → { raw: the document naming it, path }.
 */
export function textFile(raw, path) {
    const readme = raw.body?.readme || `${splitRecordPath(path).stem}.md`;
    return { raw: raw.body?.readme ? raw : { ...raw, body: { ...raw.body, readme } }, path: resolveFrom(path, readme) };
}
/** `<dir>/<stem>/<title>.task.<the parent's language>`, free in `taken`. */
export function subtaskPath(path, title, taken) {
    const { dir, stem } = splitRecordPath(path), folder = dir ? `${dir}/${stem}` : stem;
    return `${folder}/${recordFileName(title, taskExtBeside(path), taken)}`;
}

const uuid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
/**
 * What old POST /me/tasks created. Only what is not the schema's default is said: the reader fills priority, the
 * empty lists and createdBy as it does for any task.
 */
export function newTask({ title, projects = [], now, id = uuid() }) {
    const name = title || l10n('workbench.ui.untitled-task', 'Untitled task');
    return { kind: 'task', body: { id, title: name, status: 'todo', ...(projects.length ? { projects } : {}), createdAt: now, updatedAt: now } };
}
/** With old commandagi's two starting views. */
export function newProject({ name, now, id = uuid() }) {
    const filter = { status: [], priority: [], assignees: [], labels: [], projects: [], q: '', includeClosed: false };
    return { kind: 'project', body: { id, name: name || 'Untitled project', views: [{ id: 'board', name: 'Board', mode: 'board', groupBy: 'status', filter, laneOrder: [] }, { id: 'due', name: 'By date', mode: 'timeline', groupBy: 'due', filter, laneOrder: [] }], subprojects: [], archived: false, createdAt: now, updatedAt: now } };
}
/** A record's file name: no slashes, control characters or leading dot; free in `taken`. */
export function recordFileName(title, ext, taken) {
    const base = String(title ?? '').replace(/[/\\]/g, '-').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 120).trim() || 'Untitled';
    let name = `${base}${ext}`;
    for (let i = 2; taken.has(name) || taken.has(`${name.slice(0, -ext.length)}.md`); i++)
        name = `${base} ${i}${ext}`;
    return name;
}

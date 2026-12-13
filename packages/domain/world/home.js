/**
 * The Home (pure; docs/home.md): what a document app shows with no file, and what the new tab shows. One shape for
 * both, from the top: the app's icon, the prompt bar, one row of suggestions, then a list. An app's list is "My
 * <things>" with a sort (A–Z, Created, Updated); the new tab is the Home with no app, and its list is "Recent", with no
 * sort.
 *
 * An app declares its Home in apps.json (`home`, checked by `validHome`):
 *
 *   home: { things, folder?, list?, ext?, blank?, templates?, views? }
 *     things     the plural its list is named by ("Documents" → "My Documents"); data, not shell words
 *     folder     where its new documents go by default ("Electrical Designs"): the default of its setting
 *                `<app>.home.folder` (homeFolderSettings), a folder path from the drive's root
 *     list       where its rows come from: "files" (default: the files of its own kinds under the pane's folder), a
 *                record source the shell reads from the platform ("sites", "evals", "skills"), "threads" (this
 *                folder's runs, the account's live threads and its cloud threads) or "agents" (this computer's
 *                agents, the account's, and those that joined this folder's runs)
 *     ext        the endings of its own files, when its `opens` rows do not say them (an app over pages)
 *     blank      what its Blank suggestion starts, for an app with no untitled document of its own: a page
 *                ("/app/new/eval"), another editor's new document ("editor:company"), or a file the shell writes
 *                at once ("file:.csv": blank-files.js says its bytes)
 *     templates  where its templates are: a folder of CommandAGI's Drive's `templates/` ("docs"; a skill's template
 *                is a folder of its own: "skills"), or "site-templates"
 *     views      other pages of the app the row offers after the blanks: [{ page, name }] (Projects' board of every
 *                task in the folder); `name` is data, as `things` is
 *
 * This module decides the content; packages/appkit/workbench/home.js draws it. Nothing here reads a file or a network.
 */
import { kindOf } from './document-kinds.js';
import { bucketOf, lastActive } from './command-center.js';
import { GLOBAL, fileHref, within } from './addresses.js';
/** Whether an address is a file of what ships (a base instance's folder is in `global/agents/`). */
const isGlobalFile = a => { try { return typeof a === 'string' && within(a, GLOBAL); } catch { return false; } };

export const HOME_SORTS = ['name', 'created', 'updated'];
/** Rows and suggestions shown before "more". */
export const HOME_FIRST = 5;
const LISTS = ['files', 'sites', 'evals', 'skills', 'threads', 'agents'];
const EXT = /^(\.[a-z0-9_+-]{1,24}){1,3}$/, BLANK = /^(\/app\/[a-z0-9/-]*|editor:[a-z0-9][a-z0-9-]{0,47}|file:(\.[a-z0-9_+-]{1,24}){1,3})$/, FOLDER = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** Throws when an apps.json `home` is not one (the bundler and the shell's index reader both ask). */
export function validHome(home, where = 'home') {
    if (home === undefined)
        return home;
    if (!home || typeof home !== 'object' || Array.isArray(home))
        throw Error(`${where}: home is { things, folder?, list?, ext?, blank?, templates?, views? }`);
    if (typeof home.things !== 'string' || !home.things.trim() || home.things.length > 32)
        throw Error(`${where}: home.things is the plural its list is named by ("Docs")`);
    if (home.list !== undefined && !LISTS.includes(home.list))
        throw Error(`${where}: home.list is one of ${LISTS.join(', ')}`);
    if (home.ext !== undefined && (!Array.isArray(home.ext) || !home.ext.length || !home.ext.every(x => EXT.test(x))))
        throw Error(`${where}: home.ext is a list of endings (".project.tsx")`);
    if (home.blank !== undefined && !(typeof home.blank === 'string' && BLANK.test(home.blank)))
        throw Error(`${where}: home.blank is a page ("/app/new/eval"), "editor:<id>" or "file:<ext>"`);
    if (home.folder !== undefined && !(folderPathOk(home.folder) && home.folder))
        throw Error(`${where}: home.folder is a folder path from the drive's root ("Electrical Designs")`);
    if (home.templates !== undefined && !(typeof home.templates === 'string' && FOLDER.test(home.templates)))
        throw Error(`${where}: home.templates is a folder name ("docs", "site-templates")`);
    if (home.views !== undefined && (!Array.isArray(home.views) || !home.views.every(v => v && typeof v.page === 'string' && /^\/app\/[a-z0-9/-]*$/.test(v.page) && typeof v.name === 'string' && v.name.trim() && v.name.length <= 32)))
        throw Error(`${where}: home.views is [{ page: "/app/…", name }]`);
    return home;
}

/**
 * The Home of `app` (an app index entry: { name, icon, home?, opens?, untitled? }), or null when the app keeps its own
 * view. With no app: the new tab's Home. → { app, icon, things, list, ext, blank, templates, sorts }.
 */
export function homeOf(app) {
    if (!app)
        return { app: null, icon: null, things: null, list: 'recent', ext: [], blank: null, templates: null, sorts: [] };
    const d = app.home;
    if (!d?.things)
        return null;
    const own = (app.opens ?? []).filter(o => o.capability === 'own').flatMap(o => o.ext);
    return { app: app.name, icon: app.icon ?? null, things: d.things, folder: d.folder ?? null, list: d.list ?? 'files', ext: d.ext ?? own, blank: d.blank ?? null, templates: d.templates ?? null, views: d.views ?? [], sorts: HOME_SORTS };
}

/**
 * A folder path from a drive's root, as a person names it ("Electrical Designs", "Work/Boards"); "" is the root. No
 * empty, dot-led or `..` segment and no backslash: a setting never points above the folder it is relative to, nor at a
 * level's `.commandagi/`.
 */
export const folderPathOk = v => typeof v === 'string' && v.length <= 200 && !/[\\\u0000-\u001f]/.test(v) && (v === '' || v.split('/').every(s => s.trim() && !s.startsWith('.')));
/** The setting that names where app `id`'s new documents go. */
export const homeFolderKey = id => `${id}.home.folder`;
/**
 * The settings an app's Home declares (settings.js `defineSettings` entries): `<app>.home.folder`, whose default is
 * the app's `home.folder`. Every level may set it (docs/home.md § where New saves); {} for an app with no folder.
 */
export function homeFolderSettings(id, home) {
    if (!home?.folder)
        return {};
    return { [homeFolderKey(id)]: { check: folderPathOk, describe: 'a folder path from the root of the drive ("Electrical Designs"); "" is the root', default: home.folder, title: `where a new ${home.things} document goes: a folder from the root of the drive, or from the folder whose .commandagi/settings.json sets it` } };
}
const segs = p => String(p ?? '').split('/').filter(Boolean);
/**
 * The folder New saves in (docs/home.md § where New saves), as a path of the pane's drive. `cwd`: the pane's folder.
 * `folder`: the merged `<app>.home.folder`. `at`: the folder of the level that set it (its `.commandagi/settings.json`'s
 * folder), "" for the default and for the global, account and user levels, which speak from the drive's root.
 *
 * The setting speaks for the folder it is relative to: a pane in that folder saves in `<at>/<folder>`. A pane in any
 * other folder is in a folder the person chose (they went there), and New saves there. A setting that is not a folder
 * path is no setting.
 */
export function newDocumentFolder({ cwd = '', folder = '', at = '' } = {}) {
    const here = segs(cwd).join('/'), base = segs(at).join('/');
    if (here !== base || !folderPathOk(folder))
        return here;
    return [...segs(base), ...segs(folder)].join('/');
}

/**
 * The page a page-Blank opens, told the folder New saves in (`?dir=`; Projects' new-project page writes there). No
 * folder (the drive's root, or an app with none) leaves the page as it is.
 */
export function blankPage(page, folder = '') {
    const dir = segs(folder).join('/');
    return dir ? `${page}${page.includes('?') ? '&' : '?'}dir=${encodeURIComponent(dir)}` : page;
}

/**
 * What an app's Blank suggestion starts (docs/home.md § the Blank), from its Home and `untitled` (the extensions its
 * editor starts new documents in; [""] for a blank file, which has no name and no extension until its first save):
 *   { kind: 'untitled', editor }   a new, unnamed document of that editor (its own app's, or `blank: "editor:<id>"`'s)
 *   { kind: 'file', ext }          a file the shell writes at once in the New folder and opens (`blank: "file:.csv"`)
 *   { kind: 'page', page }         the app's page that makes one (`blank: "/app/new/eval"`)
 *   { kind: 'site' }               a site, made at the platform
 *   { kind: 'fork' }               an agent: each base of this computer is a fork
 * null when the app starts nothing.
 */
export function blankOf(home, untitled = []) {
    if (!home?.app)
        return null;
    const b = home.blank;
    if (b?.startsWith('editor:'))
        return { kind: 'untitled', editor: b.slice(7) };
    if (b?.startsWith('file:'))
        return { kind: 'file', ext: b.slice(5) };
    if (b)
        return { kind: 'page', page: b };
    if (home.list === 'sites')
        return { kind: 'site' };
    if (home.list === 'agents')
        return { kind: 'fork' };
    return untitled.length ? { kind: 'untitled', editor: home.app } : null;
}

const endsIn = (path, ext) => ext.some(x => String(path).toLowerCase().endsWith(x));
/** The suggestion's subject is a file of the app's own kinds. */
const about = (t, ext) => typeof t.ref === 'string' && endsIn(t.ref.split('?')[0], ext);

/**
 * The row of suggestions (docs/home.md § suggestions). The new tab: every type of content, as `recommendedActions`
 * gave it (`tiles`). An app: its blanks first (`blanks`, its own kind before the other kinds it starts), then what the
 * user agent's awareness put in `tiles` (`aware`: it was asked about this app in this folder, so they sharpen the line
 * above the prompt bar), then its declared views, then its templates (`templates`), then the generated ones about its
 * own files (the `open`, `ask` and `review` tiles of `tiles` whose ref is a file of its endings). One tile per id.
 */
export function homeSuggestions(home, { tiles = [], blanks = [], templates = [] } = {}) {
    if (!home?.app)
        return tiles;
    const starts = tiles.filter(t => t.verb === 'start' && t.ref.startsWith(`start:${home.app}:`));
    const generated = [...starts, ...tiles.filter(t => (t.verb === 'open' || t.verb === 'ask' || t.verb === 'review') && about(t, home.ext))];
    const seen = new Set();
    const views = (home.views ?? []).map(v => ({ id: `page:${v.page}`, verb: 'app', ref: `page:${v.page}`, name: v.name }));
    return [...blanks, ...tiles.filter(t => t.aware), ...views, ...templates, ...generated].filter(t => !seen.has(t.id) && seen.add(t.id));
}

/** A file's name without its endings: what a row and a tile call it. */
export const bareName = path => String(path).split('/').pop().replace(/(\.[^.]+)+$/, '') || String(path).split('/').pop();
/**
 * The "My" rows of a files list: each file of `files` ([{ path, created?, mtime? }]) that ends in one of the app's
 * endings → { id: path, ref: path, name, created?, updated? }. A file of a `runs/` or `.commandagi/` folder is a record
 * or a level file, not the person's document.
 */
export function fileRows(files, ext) {
    return files.filter(f => f?.path && endsIn(f.path, ext) && !/(^|\/)(runs|\.commandagi|Trash)\//.test(f.path)).map(f => ({ id: f.path, ref: f.path, name: kindOf(f.path).stem, ...(Number.isFinite(f.created) ? { created: f.created } : {}), ...(Number.isFinite(f.mtime) ? { updated: f.mtime } : {}) }));
}

/**
 * The rows in the order `sort` asks (pure): `name` A–Z by the locale's collation; `created` and `updated` newest
 * first. A row without that time goes after the rows that have it. Ties go by name, then id, so the order is stable.
 * An unknown sort is `name`.
 */
export function sortRows(rows, sort = 'name', locale = undefined) {
    const collate = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
    const byName = (a, b) => collate.compare(a.name ?? '', b.name ?? '') || String(a.id).localeCompare(String(b.id));
    const key = sort === 'created' ? 'created' : sort === 'updated' ? 'updated' : null;
    const has = r => Number.isFinite(r[key]);
    return [...rows].sort(key ? (a, b) => (has(b) - has(a)) || (has(a) ? b[key] - a[key] : 0) || byName(a, b) : byName);
}

const CLOSED = ['done', 'cancelled'];
/**
 * How much work each project carries: for each project ({ path, id }), the tasks ({ path, projects?, status }) in it,
 * and how many of them are not done or cancelled → Map(path → { open, total }). A task is in a project when it names
 * the project's id, or when its file is under the project's folder (the project's file without its endings): the rule
 * of `inProject` in packages/domain/core/src/task.ts, which the shell cannot import.
 */
export function projectTaskCounts(projects, tasks) {
    const out = new Map();
    for (const p of projects) {
        const folder = `${[...p.path.split('/').slice(0, -1), bareName(p.path)].join('/')}/`;
        const mine = tasks.filter(t => (p.id && t.projects?.includes(p.id)) || t.path.startsWith(folder));
        out.set(p.path, { open: mine.filter(t => !CLOSED.includes(t.status)).length, total: mine.length });
    }
    return out;
}

const ms = v => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? t : undefined; };
/**
 * The rows of "My Threads": this folder's runs ({ run, standing, of }, as the shell's run services list them), the
 * account's live threads (thread-live.js `liveThread` views) and its cloud threads (the platform's ThreadViews). One
 * row a thread: a live view goes into its run's row (the same id), or into its cloud thread's row (its run.json names
 * the `thread`), so a live thread shows its live state in its own row. → [{ id, name, route, created?, updated?, t?,
 * of?, reality?, standing?, live?, state? }]. `live`: { members, working, tasks, costUsd, home }; `state`: a cloud
 * thread's bucket (command-center.js: needs, working, ready, inactive). A row opens a folder run's theater
 * (`/run/<id>`), a cloud thread's run by its address (its ThreadView's `run`, the run.json in its owner's Drive), else
 * the live thread's own view (`/app/threads/live/<id>`).
 */
export function threadRows({ runs = [], live = [], cloud = [] } = {}, now = Date.now()) {
    const rows = new Map();
    for (const { run, standing, of } of runs) {
        const started = ms(run.started);
        rows.set(run.id, { id: run.id, name: run.title ?? `${run.kind ?? 'run'} ${run.id}`, route: `/run/${encodeURIComponent(run.id)}`, of: of?.name ?? run.of ?? null, reality: run.reality ?? null, standing: standing ?? null, ...(started ? { created: started, t: started } : {}) });
    }
    // A cloud thread's run (`…/runs/<id>/run.json`) is also what the live view of the account's home finds: one row.
    const byRun = new Map();
    for (const t of cloud) {
        const created = ms(t.createdAt ?? t.startedAt), last = lastActive(t);
        const runId = /\/runs\/([^/]+)\/run\.json$/.exec(String(t.run ?? ''))?.[1];
        if (runId) byRun.set(runId, `thread:${t.id}`);
        rows.set(`thread:${t.id}`, { id: `thread:${t.id}`, name: t.title ?? t.id, ...(t.run ? { route: fileHref(t.run) } : {}), state: bucketOf(t, now), ...(created ? { created } : {}), ...(last !== null ? { updated: last, t: last } : {}) });
    }
    for (const v of live) {
        const row = rows.get(v.id) ?? rows.get(byRun.get(v.id)) ?? (v.thread ? rows.get(`thread:${v.thread}`) : null);
        const state = { members: v.members.length, working: v.members.filter(m => m.state === 'working').length, tasks: v.tasks, costUsd: v.costUsd ?? null, home: v.home ?? null };
        const last = ms(v.lastAt);
        if (row)
            Object.assign(row, { live: state }, last ? { updated: last, t: last } : {});
        else
            rows.set(v.id, { id: v.id, name: v.title ?? v.id, route: `/app/threads/live/${encodeURIComponent(v.id)}`, live: state, ...(last ? { updated: last, t: last } : {}) });
    }
    return [...rows.values()];
}

/**
 * The rows of "My Agents": this computer's agents (the local host's `GET /agents` instances: each CLI's base and the
 * forks along the folder's search path), the account's own agents (`GET /agents/lineage` instances) this computer
 * does not list, and the agents that joined this folder's runs (command-center.js `localAgents`) that neither lists.
 * `programs` are the host's own harnesses (`GET /agents` programs). → [{ id, name, route, here?, base?, program?, model?,
 * effort?, signIn?, needs?, refused?, joined?, t? }]. A row opens the agent's file by its address (its `agent.tsx`, which
 * opens in the Agents app's view of it: its lineage, its threads, its cost): this computer's from the host's `file`, a
 * host harness's from cloud://home/user-commandagi/global/agents/<id>/, an account agent's from its Drive (the lineage's `address`). One that
 * runs a CLI can be forked. An agent known only from a run it joined opens the file its join named (its owner's
 * `agent.tsx`); one whose join named none opens `/app/agents/agent:<id>`, which says its file is not shared here.
 */
/** The route of a row that opens an agent's file (`{}` when it names none). */
const agentFile = file => (file ? { route: fileHref(file) } : {});
export function agentRows({ instances = [], programs = [], account = [], joined = [] } = {}) {
    const rows = new Map();
    for (const i of instances)
        rows.set(i.id, { id: i.id, name: i.label ?? i.id, ...agentFile(i.file), here: true, base: isGlobalFile(i.address), model: i.model ?? null, effort: i.effort ?? null, signIn: i.signIn ?? null, refused: i.refused?.why ?? null });
    // The host's own harnesses (single-task models, live sessions): agents of this computer that run no CLI, and are
    // not forked here.
    for (const p of programs)
        if (!rows.has(p.id))
            rows.set(p.id, { id: p.id, name: p.label ?? p.id, ...agentFile(p.file ?? `cloud://home/user-commandagi/global/agents/${p.id}/agent.tsx`), here: true, program: true, base: false, model: p.model ?? null, needs: p.needs ?? null, refused: null });
    for (const i of account)
        if (!rows.has(i.id))
            rows.set(i.id, { id: i.id, name: i.name ?? i.id, ...agentFile(i.address) });
    for (const a of joined) {
        const row = rows.get(a.id), t = a.lastSaid ? ms(a.lastSaid.t) : undefined;
        if (row)
            Object.assign(row, { joined: a.runs.length }, t ? { t, updated: t } : {});
        else
            rows.set(a.id, { id: a.id, name: a.id, joined: a.runs.length, route: a.file ? fileHref(a.file) : `/app/agents/${encodeURIComponent(`agent:${a.id}`)}`, ...(t ? { t, updated: t } : {}) });
    }
    return [...rows.values()];
}

/**
 * A THREAD, LIVE (pure; docs/agent-clis.md § the live view of an account's threads). What a person sees of a thread
 * from its synced run folder alone, on any host or in the hosted workbench: title, home, each agent member's state
 * (the newest word the thread's `tasks` stream says of it), the tasks by what became of them, the last messages of
 * its conversation and what its turns cost. Nothing here asks a host: a host writes these records, the folder syncs.
 */
import { memberOf, turnsOf } from './agent-cost.js';
import { foldTaskClaims } from './thread-tasks.js';

/** A thread is active while its run has no end and its newest record is no older than this. */
export const ACTIVE_MS = 6 * 3600_000;
const STATE_EVENTS = new Set(['claimed', 'turn', 'paused', 'backing off', 'done', 'released', 'lost', 'idle', 'grant ended', 'interrupted']);

const TASK_FILE = /\.task\.(?:[jt]sx|py|rs)$/i;
const baseOf = p => String(p).split('/').pop();

/** The folders that hold a `runs/<id>/run.json` among `files` ({ path }), at any depth ('' is the drive's root). */
export function runParents(files) {
    const out = new Set();
    for (const f of files) {
        const m = /^(?:(.+)\/)?runs\/[^/]+\/run\.json$/.exec(f.path);
        if (m) out.add(m[1] ?? '');
    }
    return [...out].sort();
}

/** `a/b/../c` → `a/c`; null when it climbs out of the drive. */
function normal(path) {
    const out = [];
    for (const part of String(path).split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') { if (!out.length) return null; out.pop(); } else out.push(part);
    }
    return out.join('/');
}

/**
 * The folders and files a thread's `mounts.tsx` names that this account's home may hold, as home paths. The text is
 * read for the `folder` and `task` refs it declares (the host runs the file; this view cannot): a relative ref is from
 * the run folder, `cloud://home/<account>/…` is this home's. A ref of a computer (`local://…`) is not in the home, so
 * it counts nothing here.
 */
export function mountRefs(text, { runDir, homeId }) {
    const refs = [];
    for (const m of String(text ?? '').matchAll(/\b(folder|task)\s*[=:]\s*\{?\s*(["'`])([^"'`\n]+)\2/g)) {
        const ref = m[3].trim(), own = homeId ? `${homeId}/` : null;
        const path = own && ref.startsWith(own) ? normal(ref.slice(own.length)) : /^[a-z][a-z0-9+.-]*:\/\//i.test(ref) ? null : normal(`${runDir}/${ref}`);
        if (path !== null) refs.push({ kind: m[1], path });
    }
    return refs;
}

/**
 * The refs of a mounts file that name another drive than this home (`local://<host>/<mount>/…`, a share, global): as
 * { kind, address }. The page lists each through the drive's own listing (the source `locate` finds) and gives the
 * listing to `mountedTaskPaths`, so a computer's task files count beside the home's.
 */
export function externalMountRefs(text, { homeId }) {
    const out = [], own = homeId ? `${homeId}/` : null;
    for (const m of String(text ?? '').matchAll(/\b(folder|task)\s*[=:]\s*\{?\s*(["'`])([^"'`\n]+)\2/g)) {
        const ref = m[3].trim();
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref) && !(own && ref.startsWith(own))) out.push({ kind: m[1], address: ref.replace(/\/+$/, '') });
    }
    return out;
}

/** The task files (home paths) the refs cover among `files` ({ path }); a `runs/` folder's files are not work. */
export function mountedTaskPaths(refs, files) {
    const out = new Set();
    for (const f of files) {
        if (!TASK_FILE.test(f.path) || /(^|\/)runs\//.test(f.path)) continue;
        if (refs.some(r => r.kind === 'task' ? f.path === r.path : !r.path || f.path.startsWith(`${r.path}/`))) out.add(f.path);
    }
    return [...out].sort();
}

/** One `tasks` record's word for the member it names: { state, task?, until?, why? }, or null when it says nothing of one. */
function wordOf(r) {
    if (r.kind !== 'event' || !r.agent) return null;
    switch (r.event) {
        case 'claimed': case 'turn': case 'interrupted': return { state: 'working', task: r.task };
        case 'paused': return { state: r.reason === 'usage policy' ? 'over its cap' : r.reason === 'usage unknown' ? 'usage unknown' : r.reason === 'no files grant' ? 'no files grant' : 'at its limit', until: r.until, why: r.why };
        case 'backing off': return { state: 'backing off', task: r.task, until: r.until };
        case 'grant ended': return { state: 'no files grant', task: r.task, why: r.why };
        case 'done': case 'released': case 'lost': return { state: 'free' };
        default: return null;
    }
}

/**
 * The live view of one thread.
 * `thread`: { run, members (members.jsonl records), streams: { chat: records, tasks: records, [agent-<id>]: records },
 * mounted (the mounted task files this view can read, home paths: `unclaimed` counts those no claim names) }.
 * → { id, title, reality, ended, members: [{ id, state, task?, until?, signIn?, via?, model?, costUsd }], tasks: { claimed,
 * done, blocked, released, unclaimed }, last: [chat records, newest last], costUsd (null: no turn priced), lastAt (ms), active }.
 */
export function liveThread({ run, members = [], streams = {}, mounted = [] }, { now = Date.now(), last = 8 } = {}) {
    const tasks = streams.tasks ?? [], chat = streams.chat ?? [];
    const byMember = new Map();
    const of = id => { if (!byMember.has(id)) byMember.set(id, { id, state: 'waiting', costUsd: null }); return byMember.get(id); };
    // Members that joined (a person adds an agent before it claims anything).
    const joined = new Set();
    for (const m of members) {
        const id = m.agent ? String(m.agent).replace(/^agent:/, '').split('@')[0] : null;
        if (!id) continue;
        if (m.event === 'leave') joined.delete(id); else if (m.event === 'join') joined.add(id);
    }
    for (const id of joined) of(id);
    for (const r of tasks) {
        const id = memberOf(r.agent), word = id && STATE_EVENTS.has(r.event) ? wordOf(r) : null;
        if (!word) continue;
        const m = of(id);
        m.state = word.state; m.task = word.task; m.until = word.until; m.why = word.why;
        if (r.signIn) m.signIn = r.signIn;
    }
    let spend = null;
    for (const [name, records] of Object.entries(streams)) {
        const id = /^agent-(.+)$/.exec(name)?.[1];
        if (!id || !byMember.has(id)) continue;
        const m = byMember.get(id), turns = turnsOf(records), priced = turns.filter(t => typeof t.costUsd === 'number');
        const prompt = records.findLast(r => r.verb === 'prompt');
        if (prompt) { m.signIn ??= prompt.signIn; m.via = prompt.via; m.model = prompt.model ?? turns.findLast(t => t.model)?.model; m.cli = prompt.cli; }
        if (priced.length) { m.costUsd = Math.round(priced.reduce((s, t) => s + t.costUsd, 0) * 1e6) / 1e6; spend = (spend ?? 0) + m.costUsd; }
    }
    const counts = { claimed: 0, done: 0, blocked: 0, released: 0, unclaimed: 0 };
    const claims = foldTaskClaims(tasks);
    for (const t of claims) if (t.state in counts) counts[t.state]++;
    // A task file is matched to its claim by file name: the claim names it by its host's address, the home by its path.
    const named = new Set(claims.map(t => baseOf(t.task)));
    counts.unclaimed = mounted.filter(p => !named.has(baseOf(p))).length;
    const times = [...chat, ...tasks].map(r => Date.parse(r.t)).filter(Number.isFinite);
    const lastAt = times.length ? Math.max(...times) : Date.parse(run.started);
    return {
        id: run.id, title: run.title ?? run.id, reality: run.reality ?? null, ended: run.ended ?? null,
        members: [...byMember.values()], tasks: counts, last: chat.slice(-last), costUsd: spend === null ? null : Math.round(spend * 100) / 100, lastAt,
        active: !run.ended && now - lastAt <= ACTIVE_MS
    };
}

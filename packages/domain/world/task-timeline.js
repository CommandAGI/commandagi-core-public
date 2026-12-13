/**
 * THE TIMELINE OF A FOLDER OF TASKS AND OF A THREAD (docs/formats.md § tasks and projects in code, § the timeline view).
 * Pure: the tasks app reads the task files and the thread's `tasks` stream (thread-tasks.js `tasksStream`), this module
 * says where each task sits in time.
 *
 *   done       a bar from the task's first claim to its `done` record (`measured`). Without those records the bar is
 *              one point at the task's `updatedAt`, `measured: false`: the time it took is not known and is never guessed.
 *   doing      a bar from the claim (else the task's `updatedAt`, which is the claim's write time) to `now`.
 *   projected  an open task no person holds, after the work its member has in hand, as long as the MEDIAN of the measured
 *              durations. With no measured duration nothing is projected: the queue is listed, with the reason.
 *   waiting    an open task assigned to a person, or blocked with no agent on it, or blocked by a task a person holds.
 *              It waits on a person, so it is in the "waiting on you" lane and not in the projection.
 *
 * A bar belongs to the member that claimed the task last (else its first assignee); the host is what follows the `@` of
 * the member's principal. The filters (`status`, `label`, `member`, `host`; an empty list lets everything through) are
 * the view's settings (`timelineSettings`); the options they offer are read from the unfiltered tasks.
 */
const CLOSED = new Set(['done', 'cancelled', 'declined']);
const PRIORITY = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
/** The filters a view keeps in the task folder's `.commandagi/settings.json` under `tasks.timeline`. */
export const TIMELINE_FILTERS = Object.freeze(['status', 'label', 'member', 'host']);

const ms = v => { if (typeof v === 'number') return v; const t = Date.parse(v ?? ''); return Number.isNaN(t) ? null : t; };
const person = ref => /^(user|person):/.test(ref ?? '');
/** The host of a principal: `agent:a6@workstation-1` → `workstation-1`. */
export const hostOf = ref => (/@([^@]+)$/.exec(ref ?? '') ?? [])[1] ?? '';
const median = xs => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** What a folder's settings hold for the view, cleaned: lists of words per filter, and the thread (a run's address) it draws. */
export function timelineSettings(raw) {
    const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const list = v => (Array.isArray(v) ? v : []).filter(x => typeof x === 'string' && x).slice(0, 100);
    return { ...Object.fromEntries(TIMELINE_FILTERS.map(k => [k, list(o[k])])), ...(typeof o.thread === 'string' && o.thread ? { thread: o.thread } : {}), ...(o.you === true ? { you: true } : {}) };
}

/** The member a task's bar is drawn for: its last claimant in the records, else its first assignee, else ''. */
function memberOf(task, claims) {
    return claims.at(-1)?.agent ?? task.assignees?.[0] ?? '';
}

/** `records`: the thread's `tasks` stream, merged. A task is matched by its address, its path or its id. */
function eventsOf(task, records) {
    const keys = new Set([task.address, task.path, task.id].filter(Boolean));
    const tails = [task.path].filter(Boolean).map(p => `/${p}`);
    return records.filter(r => r.kind === 'event' && typeof r.task === 'string' && (keys.has(r.task) || tails.some(t => r.task.endsWith(t))));
}

export function taskTimeline({ tasks = [], records = [], now = Date.now(), filter = {}, you = null } = {}) {
    const all = tasks.map(t => ({ ...t, labels: t.labels ?? [], assignees: t.assignees ?? [] }));
    const bars = [];
    const facts = new Map();
    for (const task of all) {
        const ev = eventsOf(task, records).map(r => ({ ...r, at: ms(r.t ?? r.at) })).filter(r => r.at !== null).sort((a, b) => a.at - b.at);
        const claims = ev.filter(r => r.event === 'claimed');
        const done = ev.filter(r => r.event === 'done' && r.status === 'done').at(-1);
        const member = memberOf(task, claims);
        facts.set(task.id, { task, claims, done, member, host: hostOf(member), updated: ms(task.updatedAt), created: ms(task.createdAt) });
    }
    const options = {
        status: [...new Set(all.map(t => t.status))].sort(),
        label: [...new Set(all.flatMap(t => t.labels))].sort(),
        member: [...new Set([...facts.values()].map(f => f.member).filter(Boolean))].sort(),
        host: [...new Set([...facts.values()].map(f => f.host).filter(Boolean))].sort()
    };
    const keep = f => {
        const { task } = f;
        const pick = (k, v) => !filter[k]?.length || (Array.isArray(v) ? v.some(x => filter[k].includes(x)) : filter[k].includes(v));
        return pick('status', task.status) && pick('label', task.labels) && pick('member', f.member) && pick('host', f.host);
    };
    const shown = [...facts.values()].filter(keep);
    const open = new Map(all.filter(t => !CLOSED.has(t.status)).map(t => [t.id, t]));

    // Which open tasks wait on a person: assigned to one, or blocked with no agent on it, or blocked by one that waits.
    const waitingOn = new Map();
    for (const t of open.values()) {
        const people = t.assignees.filter(person);
        if (people.length) waitingOn.set(t.id, { why: 'assigned', who: people });
        else if (t.status === 'blocked' && !t.assignees.some(a => !person(a))) waitingOn.set(t.id, { why: 'blocked', who: [] });
    }
    for (const t of open.values()) {
        if (waitingOn.has(t.id)) continue;
        const by = (t.blockedBy ?? []).map(id => waitingOn.get(id)).find(Boolean);
        if (by && t.status === 'blocked') waitingOn.set(t.id, { why: 'blocked', who: by.who });
    }

    const measured = [];
    for (const f of facts.values()) {
        const { task } = f;
        if (task.status === 'done') {
            const start = f.claims[0]?.at ?? null;
            if (start !== null && f.done) measured.push(Math.max(0, f.done.at - start));
        }
    }
    const estimate = median(measured);

    const make = (f, state, start, end, extra = {}) => ({ id: f.task.id, title: f.task.title ?? f.task.id, status: f.task.status, state, member: f.member, host: f.host, labels: f.task.labels, start, end, measured: false, ...extra });
    for (const f of shown) {
        const { task } = f;
        if (task.status === 'done') {
            const start = f.claims[0]?.at ?? null;
            const end = f.done?.at ?? f.updated;
            if (end === null) continue;
            if (start !== null && f.done) bars.push(make(f, 'done', start, end, { measured: true }));
            else bars.push(make(f, 'done', end, end));
        }
        else if (task.status === 'doing') {
            const start = f.claims.at(-1)?.at ?? f.updated ?? now;
            bars.push(make(f, 'doing', Math.min(start, now), now));
        }
    }

    // The projection: the open tasks nobody holds, best priority first, each after its member's work in hand.
    const queue = shown.filter(f => open.has(f.task.id) && !waitingOn.has(f.task.id) && f.task.status !== 'doing' && f.task.status !== 'blocked')
        .sort((a, b) => (PRIORITY[a.task.priority ?? 'none'] ?? 4) - (PRIORITY[b.task.priority ?? 'none'] ?? 4) || (a.created ?? a.updated ?? 0) - (b.created ?? b.updated ?? 0) || String(a.task.id).localeCompare(String(b.task.id)));
    const members = [...new Set([...facts.values()].filter(f => f.task.status === 'doing' || f.task.status === 'done').map(f => f.member).filter(m => m && !person(m)))];
    const free = new Map(members.map(m => [m, now]));
    const endOf = new Map();
    const queued = [];
    for (const f of queue) {
        const mine = f.task.assignees.find(a => !person(a));
        if (estimate === null || !members.length) { queued.push(make(f, 'queued', null, null, { member: mine ?? '' })); continue; }
        const member = mine ?? [...free].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))[0][0];
        const after = Math.max(free.get(member) ?? now, ...(f.task.blockedBy ?? []).map(id => endOf.get(id) ?? 0));
        const end = after + estimate;
        free.set(member, end);
        endOf.set(f.task.id, end);
        bars.push(make(f, 'projected', after, end, { member, host: hostOf(member) }));
    }
    const nobody = estimate === null ? 'no task has been measured claim to done yet' : !members.length ? 'no member has worked a task yet' : null;

    // `you` (the signed-in person's ref) narrows the lane to what waits on that person or on any person.
    const mine = f => !you || waitingOn.get(f.task.id).who.length === 0 || waitingOn.get(f.task.id).who.includes(you);
    const waiting = shown.filter(f => waitingOn.has(f.task.id) && mine(f)).map(f => ({ id: f.task.id, title: f.task.title ?? f.task.id, status: f.task.status, labels: f.task.labels, ...waitingOn.get(f.task.id), since: f.updated }));
    const times = bars.flatMap(b => [b.start, b.end]).filter(v => v !== null);
    const axis = times.length ? { start: Math.min(...times, now), end: Math.max(...times, now), now } : null;
    const lanes = [...new Set(bars.map(b => b.member))].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b)).map(member => ({ member, host: hostOf(member), bars: bars.filter(b => b.member === member).sort((a, b) => a.start - b.start) }));
    return { axis, lanes, waiting, queued, projection: { estimateMs: estimate, measured: measured.length, ...(nobody ? { reason: nobody } : {}) }, options };
}

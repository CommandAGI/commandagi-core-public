/**
 * A THREAD'S AGENT MEMBERS WORK ITS MOUNTED TASKS (docs/agent-clis.md § a thread's agent members; the design:
 * docs/research/agent-harness-runtimes.md § 4). The abstractions are the thread, the agent and the thread membership:
 * an agent is a member of a thread by its `join` in the thread's members.jsonl (runs.js), an agent may be a member of
 * several threads, and a thread may have no, one or several agent members. When a thread mounts tasks (its
 * `mounts.tsx`, as for the task loop: ./task-loop.js) and has agent members that are CLI agents of this host, the
 * thread's task loop gives each member a task of its own and runs the members' turns in parallel. Pure: the host
 * (local-host/thread-tasks.mjs) reads the files, claims, starts the turns and records; this module decides.
 *
 *   claim      a member takes a task by writing the task file: `status: doing`, its principal among the assignees,
 *              the thread's run id as `threadId`. The write names the version it read, so two writers never both take
 *              one task. The claim is recorded in the thread's `tasks` stream before the file is written.
 *   free       a member with no turn running in this thread whose sign-in is installed, signed in, not at its limit
 *              and not over the account's usage policy (`agents.usagePolicy`: agent-clis.js usageAllows).
 *   bounds     at most `agents.concurrency[<sign-in>]` turns at once on one sign-in, over every thread of the host
 *              (default 1; a member on a CLI's default home counts under the CLI's word), and at most
 *              `agents.hostConcurrency` turns of all threads of the host.
 *   limits     a sign-in at its limit pauses its own members only. The task its member holds stays its claim, or moves
 *              to a member of another provider. It never moves to another sign-in of the same provider: not another
 *              consumer sign-in (the providers' terms: agent-clis.js chooseCli), and not an API key (a Claude Code
 *              agent is signed in with its claude.ai account, never with an API key). With no such member it waits for
 *              the window to reset.
 *   policy     a sign-in over its cap in the account's usage policy pauses its own members as a limit does. Its plan
 *              is not at the provider's limit, so the task its member holds may move to any other member.
 *   unknown    a sign-in the policy caps whose reading is missing or stale (or whose window reset since it was read)
 *              is refused a turn, as unknown is not allowed, but it is not over its cap: its member waits while the
 *              host reads the usage again (every round, no turn spent), and its claim stays its own. The pause names
 *              a time minutes away (USAGE_REREAD_MS), never the window's reset.
 *   dead       a task that a member of the thread holds, with no turn of this thread on it, is released when the claim
 *              (the task's `updatedAt`) is older than the claim timeout. A host that stopped leaves such claims.
 *   hold       the file's claim is the thread's hold: `threadId` names the holding thread, and its lease runs from
 *              `updatedAt` for `HOLD_LEASE_MS` (the holding loop renews it). A task another thread holds is never this
 *              thread's member's, whatever its assignees: it is not claimed, released or continued while the lease
 *              stands, and once it lapses it is taken by a recorded move into this thread.
 *   review     a routed member's done task with a branch goes to a login member (`reviewNeeded`): always when it touches
 *              a sensitive path, else in the sample `agents.routedReview` sets. Its verdict rates the worker.
 *   waiting    an open task no free member may take is named with what holds it (`heldReason`), so a member that waits
 *              says what it waits for: a person's task, another thread's claim, a task let go. The host says them.
 *   cloud      a cloud thread's object runs the same planner (api-worker thread-members-loop.ts): its members' sign-ins
 *              are kept in the account, a turn takes the sign-in's one lease, so the bound on a sign-in is a queue
 *              across thread objects (`queued`), not `agents.concurrency`.
 */
import { isWorkable, workOrder, taskName, holdOf, HOLD_LEASE_MS } from './task-loop.js';
import { headroom, signInKey, usageAllows } from './agent-clis.js';
import { folderOf } from './addresses.js';
import { ACTOR_PRINCIPAL } from './grants.js';

/** The thread's own records of its task loop: `streams/tasks@<replica>/` (each claim before its write, each release, each branch). */
export const tasksStream = Object.freeze({ id: 'tasks', dir: 'out', medium: 'records', format: 'task-claims' });
/** A claim with no turn of the thread on it is released after this long (the task's `updatedAt` is the claim's time). */
export const CLAIM_TIMEOUT_MS = 30 * 60_000;
/** A turn running longer is stopped (safing, recorded) and its claim released. */
export const TURN_TIMEOUT_MS = 2 * 3600_000;
/**
 * A claim by a member of another host is stale after this long: the thread's task files are shared between hosts, so
 * such a claim is drawn with a host that stopped — a turn is stopped at `TURN_TIMEOUT_MS` — and the host left its
 * claim in the file (docs/agent-clis.md § members on other hosts). A free member here takes it then, and the write
 * that names the version it read makes one host the taker. A file says nothing about a turn in progress, so this is the
 * window of a claim with no heartbeat to read; a host whose heartbeat stopped loses its claims after `CLAIM_LIVENESS_MS`.
 */
export const CROSS_HOST_CLAIM_MS = TURN_TIMEOUT_MS + CLAIM_TIMEOUT_MS;
/** A host that holds a claim ref pushes its one heartbeat ref this often, whatever the number of claims it holds. */
export const CLAIM_BEAT_MS = 3 * 60_000;
/** A heartbeat older than this has no live host: three beats, so one lost push or a slow remote takes no claim. */
export const CLAIM_LIVENESS_MS = 10 * 60_000;
/** A member whose sign-in's usage is unknown waits about this long for the host's next reading (it asks every round). */
export const USAGE_REREAD_MS = 5 * 60_000;
/** Turns in a row that leave the task as it was before the member lets it go (the task loop's no-progress stop). */
export const NO_PROGRESS_TURNS = 2;
/** A member whose turn failed waits this long before its next one; each failure in a row doubles it, to the cap. */
export const RETRY_FIRST_MS = 60_000;
export const RETRY_MAX_MS = 15 * 60_000;
/** How long a member waits after `failures` turns in a row that failed (ms). */
export const retryWait = (failures, { first = RETRY_FIRST_MS, max = RETRY_MAX_MS } = {}) => Math.min(first * 2 ** Math.max(0, failures - 1), max);
/** `agents.hostConcurrency` when no level sets it. */
export const HOST_CONCURRENCY = 4;

/** A member on a login can audit routed work; an API route cannot audit another API route. */
export const isLoginMember = m => !m.via && ['claude', 'codex'].includes(m.cli);
const mayWork = (m, t) => !t.labels?.includes('routed-review') || isLoginMember(m);

/**
 * Paths whose change a login member always reviews when a routed member made it: authority, secrets, sandboxes, money,
 * CI and deploys.
 */
export const REVIEW_PATHS = Object.freeze(['authority', 'grants', 'secret', 'keys', 'sandbox', 'outbound', 'integration-guard', 'payment', 'stripe', 'escrow', 'billing', '.github/', 'scripts/release/', 'migrations/', 'deploy']);
/**
 * Whether a routed member's done task gets a login review (owner, 2026-10-24: less time on supervision, more on
 * features): a change to a sensitive path always, else one task in `sample` of them, picked by its address so a restart
 * reviews the same ones. `agents.routedReview`: { sample: 0…1 (default 0.25: one in four, owner 2026-10-27), paths: [more prefixes] }.
 */
export function reviewNeeded({ address, paths = [], policy = null }) {
    const sensitive = [...REVIEW_PATHS, ...((policy ?? {}).paths ?? [])];
    if ((paths ?? []).some(f => sensitive.some(x => f.includes(x)))) return true;
    const sample = typeof policy?.sample === 'number' ? policy.sample : 0.25;
    const h = [...String(address)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
    return (h % 1000) / 1000 < sample;
}

/**
 * Why an open mounted task is not for the thread's members now, in a few words, or null when a free member may take it:
 * what holds it (`doing` by a person, by an agent that is not a member, by another thread of this host), why it waits, or
 * why this thread let it go. The loop says these, so a member's wait names what it waits for.
 */
export function heldReason(t, { members = [], elsewhere = new Set(), stalled = new Set() } = {}) {
    if (t.status === 'blocked' || t.status === 'proposed' || t.waitsOn?.length || t.heldElsewhere) return holdOf(t);
    if (stalled.has(t.address)) return 'let go after two turns that changed nothing';
    if (elsewhere.has(t.address)) return 'held by another thread of this host';
    if (t.status === 'doing') {
        const names = t.assignees ?? [];
        if (names.some(a => members.some(m => m.principal === a))) return `held by ${names.join(', ')}`;
        if (names.every(a => a.startsWith('user:'))) return `a person has it (${names.join(', ')})`;
        if (names.length) return `held by ${names.join(', ')}, which is not a member of this thread`;
        return 'set doing with no one assigned';
    }
    return null;
}

/**
 * The sign-in a member's turns count against: its name, or the CLI's word for the CLI's default home. A member on an
 * API route (`via`) has a slot of its own: a key is billed by the call and has no plan window to share.
 */
export const signInSlot = m => (m.via ? `${m.via}:${m.id}` : m.signIn ?? m.cli);
/**
 * Whether member `to` may take over the task that `from` holds while `from`'s sign-in is at its limit: only a member
 * of another provider. Never another sign-in of the same provider, of any kind.
 */
export const mayTakeOver = (from, to) => to.id !== from.id && to.cli !== from.cli;
/** When a sign-in at its limit has room again: the earliest reset of a window still in force (ms), or null. */
export function resetsAt(limit, now = Date.now()) {
    const t = (limit?.windows ?? []).map(w => Date.parse(w.resetsAt)).filter(x => Number.isFinite(x) && x > now);
    return t.length ? Math.min(...t) : null;
}

/**
 * What a member can do now: free, working, no files grant (it holds none on the folders the thread works in: its CLI
 * would only read), at its limit, over its cap (the usage policy, on a fresh reading), usage unknown (the policy caps
 * it and its reading is missing or stale), not installed or not signed in. `ungranted`: the members with no files grant.
 */
export function memberState(m, { busy, limits, now, policy = null, ungranted = new Set() }) {
    if (!m.installed) return 'not installed';
    if (m.signedIn !== true) return m.missing ? 'no such sign-in' : 'not signed in';
    if (busy.has(m.id)) return 'working';
    if (ungranted.has(m.id)) return 'no files grant';
    // A person signs it in again: no turn of this loop says anything new (docs/agent-clis.md § named sign-ins).
    if (m.refused) return 'refused by its provider';
    // A plan's windows and the usage policy cap sign-ins; an API route has neither.
    if (m.via) return 'free';
    if (headroom(limits[signInKey(m.cli, m.signIn)], now) === 0) return 'at its limit';
    const v = usageAllows({ cli: m.cli, signIn: m.signIn ?? null, policy, limits, now });
    return v.allowed ? 'free' : v.reading === 'fresh' ? 'over its cap' : 'usage unknown';
}
/**
 * A member that may not take a turn now and that waits (a window's reset, a new reading, a person's grant): its claim
 * stays (paused).
 */
export const pausedState = state => state === 'at its limit' || state === 'over its cap' || state === 'usage unknown' || state === 'no files grant' || state === 'refused by its provider';
/** Until when a paused member waits (ms, or null): the next reading for an unknown usage, the window's reset, or a person's act (null). */
export const pausedUntil = (state, limit, now) => state === 'no files grant' || state === 'refused by its provider' ? null : state === 'usage unknown' ? now + USAGE_REREAD_MS : resetsAt(limit, now);

/**
 * One round of a thread's task loop (pure). `members`: the thread's agent members in the order they joined, each
 * { id, principal, cli, signIn, kind, installed, signedIn }; `tasks`: the mounted view's tasks (task-loop.js
 * MountedView); `claims`: the claims the thread holds now (task address → { agent: member id }); `busy`: the members
 * with a turn of this thread running; `stalled`: tasks the thread let go for want of progress; `running` /
 * `perSignIn`: the turns of all threads of the host now, in all and by sign-in slot; `concurrency`:
 * `agents.concurrency`; `hostCap`: `agents.hostConcurrency`; `limits`: each sign-in's last reading (signInKey →
 * limit); `policy`: `agents.usagePolicy`; `ungranted`: the members that hold no files grant on the thread's folder, and
 * so may not work at all (their CLI would only read); `waiting`: each member backing off after a failed turn (id → until,
 * ms); `denied`: per member, the task folders it holds no files grant on
 * (it takes no task there, and another member may take over the task it holds there, while the folders it does hold
 * stay its own: the host reads its grants, the loop makes none); `choose`: (task, members) → the member that should take a task nobody
 * holds (routing: docs/agent-routing.md), else the members in the order they joined take the tasks in work order. A
 * `choose` may answer `{ refused }` instead: a routing rule denies every member, and the task waits unclaimed.
 *
 * → { starts: [{ agent, task, how: 'claim' | 'continue' | 'move' | 'take', from? }], releases: [{ task, agent, reason }],
 *     forget: [{ task, agent, why }], states: { agent: state }, withheld: [{ task, why, agents }] }.
 */
export function planMemberTurns({ members, tasks, thread = null, claims = new Map(), busy = new Set(), stalled = new Set(), limits = {}, policy = null, concurrency = {}, hostCap = HOST_CONCURRENCY, running = 0, perSignIn = {}, now = Date.now(), claimTimeoutMs = CLAIM_TIMEOUT_MS, crossHostMs = CROSS_HOST_CLAIM_MS, leaseMs = HOLD_LEASE_MS, livenessMs = CLAIM_LIVENESS_MS, goneHosts = new Set(), ungranted = new Set(), denied = new Map(), waiting = new Map(), choose = null }) {
    const byId = new Map(members.map(m => [m.id, m]));
    const byPrincipal = new Map(members.map(m => [m.principal, m]));
    const task = new Map(tasks.map(t => [t.address, t]));
    const states = Object.fromEntries(members.map(m => [m.id, memberState(m, { busy, limits, now, policy, ungranted })]));
    // A member may work a task only in a folder its files grants cover: one unmatched folder keeps it off that one
    // task, never off the tasks of every other folder (the backlog thread of 2026-10-23 paused every task for it).
    const deniedOn = (id, t) => !!t && !!denied.get(id)?.has(folderOf(t.address));
    const may = (m, t) => !!m && !!t && !deniedOn(m.id, t);
    // A member whose turn failed takes no turn until its wait is over: its claim was released, and the loop would hand
    // the same task back at once (2026-10-24: a worktree that was gone was claimed and released about 500 times in an hour).
    for (const m of members) if (states[m.id] === 'free' && (waiting.get(m.id) ?? 0) > now) states[m.id] = 'backing off';
    // Another thread's hold (the file's `threadId`): never a member's claim here, even when that agent is a member of both.
    const otherThread = t => thread != null && t.status === 'doing' && !!t.threadId && t.threadId !== thread;
    const holderOf = t => t.status === 'doing' && !otherThread(t) ? t.assignees.map(a => byPrincipal.get(a)).find(Boolean) ?? null : null;
    const releases = [], forget = [], starts = [];
    // The thread's memory against the files: a claim whose task no longer names its member as doing it was changed
    // elsewhere (a person closed it, reassigned it), or its member left the thread: the loop lets it go without writing.
    for (const [address, c] of claims) {
        const t = task.get(address);
        if (busy.has(c.agent)) continue;
        if (!t || holderOf(t)?.id !== c.agent) forget.push({ task: address, agent: c.agent, why: !t ? 'no longer mounted' : otherThread(t) ? `the thread ${t.threadId} holds it in the task file` : byId.has(c.agent) ? 'changed elsewhere' : 'its member left the thread' });
    }
    const forgotten = new Set(forget.map(f => f.task));
    // Claims of the thread's members that no turn of this thread holds: a dead turn's (or a host's that stopped).
    for (const t of tasks) {
        const h = holderOf(t);
        if (!h || claims.has(t.address)) continue;
        if (now - (t.updatedAt ?? 0) > claimTimeoutMs) releases.push({ task: t.address, agent: h.id, reason: 'dead claim' });
    }
    const released = new Set(releases.map(r => r.task));
    const capOf = slot => concurrency[slot] ?? 1;
    const per = { ...perSignIn };
    let total = running;
    const taken = new Set();
    const held = [...claims].filter(([a, c]) => !forgotten.has(a) && !busy.has(c.agent));
    // A task another host's member holds: its holder is no member here, and its claim is the one a host that stopped
    // left. One older than `crossHostMs` is open to this host's members (a `take`); one younger still waits. In `goneHosts`
    // (a task whose holder's heartbeat stopped, and a ref decides the take) `livenessMs` is enough.
    // Another thread's hold is foreign whoever its assignees are, and stale once its lease lapsed.
    const foreignHolders = t => t.status === 'doing' && (otherThread(t) || !(t.assignees ?? []).some(a => byPrincipal.has(a)))
        ? (t.assignees ?? []).filter(a => String(a).startsWith('agent:')) : [];
    const staleForeign = t => { const f = foreignHolders(t); return f.length && now - (t.updatedAt ?? 0) > (otherThread(t) ? leaseMs : goneHosts.has(t.address) ? livenessMs : crossHostMs) ? f : null; };
    const open = tasks.filter(t => isWorkable(t) && (t.status !== 'doing' || staleForeign(t)) && !stalled.has(t.address) && !claims.has(t.address) && !released.has(t.address)).sort(workOrder);
    // A member's own claim and a take-over come first. The free members left take the open tasks, a task at a time in
    // work order, each by the member `choose` names among those left (the first of them without a router).
    const free = [];
    const admit = m => {
        if (states[m.id] !== 'free' || total >= hostCap) return null;
        const slot = signInSlot(m);
        if ((per[slot] ?? 0) >= capOf(slot)) return null;
        per[slot] = (per[slot] ?? 0) + 1;
        total++;
        return slot;
    };
    for (const m of members) {
        if (states[m.id] !== 'free') continue;
        let start = null;
        const own = held.find(([a, c]) => c.agent === m.id && !taken.has(a) && mayWork(m, task.get(a)) && may(m, task.get(a)));
        if (own) start = { agent: m.id, task: own[0], how: 'continue' };
        if (!start) {
            // A task whose holder cannot go on (`at its limit`, `over its cap`, `no files grant`, or no grant on that
            // task's folder) may move to a member that can: any other member for a cap, another provider for a limit.
            const over = held.find(([a, c]) => !taken.has(a) && mayWork(m, task.get(a)) && may(m, task.get(a)) && c.agent !== m.id
                && (states[c.agent] === 'at its limit' ? mayTakeOver(byId.get(c.agent), m) : states[c.agent] === 'over its cap' || states[c.agent] === 'no files grant' || deniedOn(c.agent, task.get(a))));
            if (over) start = { agent: m.id, task: over[0], how: 'move', from: over[1].agent };
        }
        if (!start) { free.push(m); continue; }
        if (admit(m) === null) continue;
        taken.add(start.task);
        starts.push(start);
    }
    const claimers = free.filter(m => admit(m) !== null);
    const withheld = [];
    for (const t of open) {
        if (!claimers.length) break;
        // A task that names its assignees is theirs: it waits for one of them (the owner's choice of a member, 2026-10-24).
        // A stale claim of another host names that host's member, so any free member here may take it (its write names
        // the version read, so one host takes it).
        const foreign = staleForeign(t);
        const allowed = claimers.filter(x => mayWork(x, t) && may(x, t) && (foreign || !t.assignees?.length || t.assignees.includes(x.principal)));
        if (!allowed.length) continue;
        // A router that refuses (`{ refused }`: a rule denies every member) leaves the task unclaimed: it waits for a
        // member a rule allows instead of going to a denied one (docs/agent-routing.md § knowledge and its layers).
        const pick = choose ? choose(t, allowed) : null;
        if (pick && typeof pick === 'object' && typeof pick.refused === 'string') { withheld.push({ task: t.address, why: pick.refused, agents: allowed.map(m => m.principal) }); continue; }
        const m = allowed.find(x => x.id === pick) ?? allowed[0];
        claimers.splice(claimers.indexOf(m), 1);
        starts.push(foreign ? { agent: m.id, task: t.address, how: 'take', from: foreign[0] } : { agent: m.id, task: t.address, how: 'claim' });
    }
    return { starts, releases, forget, states, withheld };
}

// ── the task file's claim (pure: the documents; the host writes them against the version it read) ──

/** The task as `principal` claims it for the thread `thread` (its run id) at `at` (ms). */
export const claimDoc = (doc, principal, { at, thread }) => ({ ...doc, status: 'doing', assignees: [...new Set([...(doc.assignees ?? []), principal])], updatedAt: at, threadId: thread });
/** The task with `principal`'s claim let go: back to `todo`, the principal no longer among its assignees. */
export const releaseDoc = (doc, principal, { at }) => ({ ...doc, status: 'todo', assignees: (doc.assignees ?? []).filter(a => a !== principal), updatedAt: at });
/** The task moved from one member's claim to another's (still `doing`); `thread`: the run id of the thread that takes it. */
export const moveDoc = (doc, from, to, { at, thread = doc.threadId }) => ({ ...doc, status: 'doing', assignees: [...new Set([...(doc.assignees ?? []).filter(a => a !== from), to])], updatedAt: at, ...(thread ? { threadId: thread } : {}) });
/** Whether the task's file still says `principal` is doing it (for the thread `thread`, when one is named). */
export const heldBy = (doc, principal, thread = null) => doc?.status === 'doing' && (doc.assignees ?? []).includes(principal) && (thread == null || !doc.threadId || doc.threadId === thread);

// ── what a member is told ──

/** The branch of a task's worktree: `threads/<run id>/<task id>` (a git ref name). */
export const taskBranch = (runId, taskId) => `threads/${runId}/${String(taskId).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'task'}`;
/** The ref on the shared GitHub remote whose one holder works a task of a thread across hosts (docs/agent-clis.md § claims across hosts). */
export const claimRef = (runId, taskId) => `refs/heads/${taskBranch(runId, taskId).replace(/^threads\//, 'claims/')}`;
/** The one ref a host renews while it holds claim refs on a remote; each claim names it (docs/agent-clis.md § claims across hosts). */
export const heartbeatRef = hostId => `refs/heads/heartbeats/${String(hostId).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'host'}`;
/**
 * The goal of a turn on `task`: its line, a check that it can be done here before the work, then what to do with the
 * file. The check comes first because a task that will block should block in minutes, not after hours of work (the
 * backlog thread of 2026-10-23: 13 of 33 tasks ended blocked, on reasons known at the start: a deploy, an owner's
 * account, hardware, a commit in another repository).
 */
export function taskGoal(task, view, text = '') {
    return [
        `Your task: "${task.title}" (task ${taskName(task, view)}, ${task.status}, ${task.priority} priority).`,
        // A worktree does not reach the task's folder, so its text comes with the turn.
        text.trim() ? `The task's text:\n${text.trim()}` : null,
        'First, in your first few minutes, check that you can do it here: the access, accounts, hardware, repositories, decisions and other tasks it needs. When none of it can be done here, set it `blocked` at once with the reason; when only part can, do that part and say what is left and why.',
        'Then work on it. Record its state in the task file with task_update: `done` when it is finished, or `blocked` with the reason in its text when you cannot go on. Do not change another task.',
        // A task's text is its evidence (task-evidence.js): a done write is refused when it does not show what it declares.
        'A task set `done` must show its evidence: every `accept:` line of its text needs an `accepted: …` line with the same words, and a text that says "[Not measured]", or has a line that begins "not run", is refused. Use `blocked` for work you did not measure.',
    ].filter(Boolean).join('\n');
}
// ── posts to a member (docs/agent-clis.md § posts to a member) ──

/** At most this many posts open one turn: the newest. */
export const POSTS_MAX = 20;
/**
 * Whether a post of the thread's conversation (runs.js messages: { from, text, to?, now? }) is for member `m` working
 * `task` (pure). A post names its addressees in `to`: `task:<address or id>` (whoever holds the task), a member's
 * principal, or `members` (every member that had joined by then: `m.joined`, the clock of its join, a post whose `hlc`
 * sorts before it is not for `m`). A
 * person may also write `@<task id>`, `@<member id>` or `@members` in the words. An agent's words are not read for mentions: the task loop says each turn's goal in the thread, and that goal
 * quotes the posts it delivers. The speaker is the line's writer: `by` when it has one (an agent that wrote for its
 * owner), else `from` (docs/worlds-and-runs.md § who writes a run).
 */
export function postFor(post, m, task) {
    const speaker = typeof post?.by === 'string' ? post.by : post?.from;
    if (!post || speaker === m.principal) return false;
    const to = new Set(Array.isArray(post.to) ? post.to : []);
    const id = m.principal.replace(/^agent:/, '').split('@')[0];
    if (String(speaker).startsWith('person:'))
        for (const x of String(post.text).matchAll(/(?:^|\s)@([A-Za-z0-9_-][A-Za-z0-9._-]*)/g)) {
            const w = x[1].replace(/\.+$/, '');
            to.add(w === 'members' ? 'members' : w === id ? m.principal : `task:${w}`);
        }
    if (to.has(m.principal) || to.has(`agent:${id}`) || to.has(`task:${task.address}`) || (task.id !== undefined && to.has(`task:${task.id}`))) return true;
    // A side with no clock cuts nothing, and a wall time never stands in for one: two hosts' `t` are not comparable, and
    // a post lost is worse than a post given once too often.
    return to.has('members') && !(post.hlc && m.joined && post.hlc < m.joined);
}
/** The section that opens a member's turn with the posts for it, oldest first (pure). '' when there are none. */
export function postsSection(posts) {
    if (!posts.length) return '';
    return [
        `MESSAGES FOR YOU — ${posts.length === 1 ? 'a post' : `${posts.length} posts`} in this thread since your last turn on this task. Read ${posts.length === 1 ? 'it' : 'them'} first: ${posts.length === 1 ? 'it' : 'they'} may change what you do.`,
        ...posts.map(p => `- ${p.from}${p.t ? ` (${p.t})` : ''}: ${String(p.text).trim()}`),
    ].join('\n');
}
/**
 * What changed in a task's text between two turns (pure): the lines taken out (`- `) and put in (`+ `), between the
 * lines both keep at the start and at the end. '' when nothing changed. At most `max` characters.
 */
export function textDiff(before, after, max = 4000) {
    if (before === after) return '';
    const a = String(before).split('\n'), b = String(after).split('\n');
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    const out = [...a.slice(head, a.length - tail).map(l => `- ${l}`), ...b.slice(head, b.length - tail).map(l => `+ ${l}`)].join('\n');
    return out.length > max ? `${out.slice(0, max)}\n[… cut at ${max} characters]` : out;
}
/**
 * What a turn says changed in its task's text (pure). `before`: the text the loop gave at the member's last turn, kept in
 * memory (undefined after the host starts again); `priorHash`: the hash that turn recorded in its `turn` event. With only
 * the hash left, a different text is said changed without lines; no record of a prior turn says nothing.
 */
export function textChange({ before, priorHash, text, hash }) {
    if (before !== undefined) return textDiff(before, text);
    if (priorHash && priorHash !== hash) return '(The host started again since your last turn: the lines are not known. Read the task file again.)';
    return '';
}
/** The section that tells a member its task's text changed since its last turn on it (pure). */
export const textChangedSection = diff => diff ? `THE TASK'S TEXT CHANGED since your last turn on it (a person or another agent edited it). The change:\n${diff}` : '';
/** What a turn interrupted for a post goes on with: the posts, then the goal again (pure). */
export const resumeText = (posts, goal) => [postsSection(posts), 'Your turn was interrupted for these posts. Go on with your task in this session, with them in mind.', goal].filter(Boolean).join('\n\n');

/** The context section of a member's turn: who else works, which task is this member's, and where its edits go. */
export function memberContext({ member, task, view, members, branch, worktree, ready }) {
    const others = view.tasks.filter(t => t.address !== task.address && t.status === 'doing' && t.assignees.length).map(t => `- ${taskName(t, view)} · ${t.title} (${t.assignees.join(', ')})`);
    return [
        `THREAD MEMBERS — you are ${member.principal}, one of ${members} agent members of this thread working its mounted tasks in parallel. Each member claims a task by writing its file (status doing, the member among its assignees). The task "${task.title}" (${taskName(task, view)}) is yours: work only on it.`,
        worktree ? `You work in a git worktree of your own on the branch ${branch}. Your edits stay on that branch: the host commits them there when the task is done or blocked, and a person or an integrator merges the branch. Do not merge it yourself.` : null,
        worktree ? 'Run the test files you touch with the run_tests tool (paths relative to this worktree): the host runs `node --test` on them there and answers what they printed, whatever your own shell may run.' : null,
        worktree ? ready ?? null : null,
        others.length ? `The other members are working on:\n${others.slice(0, 20).join('\n')}` : null,
    ].filter(Boolean).join('\n');
}

// ── what is recorded ──

const VERBS = ['start', 'claim', 'move', 'release', 'stop', 'review'];
const EVENTS = ['claimed', 'lost', 'turn', 'paused', 'queued', 'withheld', 'backing off', 'done', 'released', 'stopped', 'idle', 'grant ended', 'rated', 'interrupted', 'refilled', 'revived', 'reaped'];
// A task file of a host's drive or of the cloud's (a cloud thread's members claim Drive task files).
const TASK_REF = /^(local|cloud):\/\//;
/** A command of the thread's `tasks` stream, written BEFORE the act it names (a claim before the file is written). */
export function tasksCommand(verb, fields) {
    if (!VERBS.includes(verb)) throw Error(`a thread's task commands are ${VERBS.join(', ')}`);
    if (!ACTOR_PRINCIPAL.test(fields.by ?? '')) throw Error('a task command names the principal that sent it (by)');
    if (verb !== 'start' && verb !== 'stop' && !TASK_REF.test(fields.task ?? '')) throw Error('a claim, move or release names the task file\'s address');
    return defined({ src: 'operator', kind: 'command', verb, ...fields });
}
/** An event of the thread's `tasks` stream: what became of a claim, a turn, a branch. */
export function tasksEvent(event, fields = {}) {
    if (!EVENTS.includes(event)) throw Error(`a thread's task events are ${EVENTS.join(', ')}`);
    return defined({ src: 'operator', kind: 'event', event, ...fields });
}
const defined = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/**
 * The tasks of a thread as its `tasks` stream tells (pure): [{ task, agents (each claim's and move's, in order), state
 * (claimed, done, blocked, released), branch?, commit? }], in the order first claimed.
 */
export function foldTaskClaims(records) {
    const out = new Map();
    const of = task => { if (!out.has(task)) out.set(task, { task, agents: [], state: 'claimed' }); return out.get(task); };
    for (const r of records ?? []) {
        if (r.kind === 'event' && r.event === 'claimed') { const t = of(r.task); t.agents.push(r.agent); t.state = 'claimed'; }
        else if (r.kind === 'event' && r.event === 'released' && out.has(r.task)) { out.get(r.task).state = 'released'; }
        else if (r.kind === 'event' && r.event === 'done' && out.has(r.task)) Object.assign(out.get(r.task), defined({ state: r.status === 'done' ? 'done' : r.status, branch: r.branch ?? undefined, commit: r.commit ?? undefined }));
    }
    return [...out.values()];
}

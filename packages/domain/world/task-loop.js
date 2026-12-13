/**
 * THE TASK LOOP — a thread that mounts tasks works through them as a state machine (docs/agents.md § the task loop).
 * Pure: the platform's thread object (api-worker agent-thread.ts) and a host's own threads (local-host
 * task-loop.mjs, for its agent CLIs and single-task models) drive this one machine through its ports, so the view,
 * the stops and the words said in the thread are the same wherever the thread's home is.
 *
 * The mounts are the thread's `mounts.tsx`; the tasks are their `.task.tsx` files. The loop holds no task state: each
 * turn it reads the mounted work again (`ports.view()`), so every status is the file's. What it keeps (a cache that is
 * safe to lose) is only what it needs between turns: the version of each task it saw at the end of the last turn ("what
 * changed since"), and its counters. A task is keyed by its file's address: two drives may each hold a task of one id.
 *
 *   turn start   the context carries the mounted open work, the next task, and what changed since the last turn
 *   turn end     a mounted task changed? → progress. Then, in order:
 *                  the agent asked a person in the thread           → paused (the person's answer wakes it)
 *                  nothing open, and a mount did not read or a task was left out → paused (what did not read is said)
 *                  every mounted task is closed                      → done (said once)
 *                  every open task is blocked or waits on a task     → paused (each one's reason is said)
 *                  two turns in a row changed no mounted task        → stopped
 *                  the thread spent its budget since the loop began → stopped
 *                  else                                              → working: the next task, as a continuation goal
 *   a task changes from elsewhere (a person in the tasks app, another agent, a seed): the no-progress and turn counters
 *   start again, and a loop that is not working starts working when there is workable work and budget left. Its own
 *   writes (seen at its turn's end) do not.
 *
 * Bounds, so it never spins: the no-progress stop, the thread's budget in credits, the thread's run state (a paused
 * thread runs nothing) and MAX_TURNS. Only a person's act starts the credit count again while work goes on: two threads
 * that mount one folder each see the other's task_update as a change from elsewhere, so a change alone would hold
 * neither to its budget. Work that ended (every task closed, nothing mounted) leaves no count: new work begins its own.
 */

/** The statuses that close a task (core task.ts CLOSED_TASK_STATUSES; tests/workbench/task-loop-host.test.mjs holds them equal). */
export const CLOSED_STATUSES = Object.freeze(['done', 'cancelled', 'declined']);
/** Turns in a row that change no mounted task before the loop stops. */
export const NO_PROGRESS_STOP = 2;
/** The most continuation turns between two outside changes, whatever else holds. */
export const MAX_TURNS = 50;
/** The most tasks one mount brings into the view (newest first): the rest are counted, not shown. */
// A mount shows at most this many tasks, claimable first. 50 hid the open tasks of a 150-task backlog from new hosts'
// members (2026-10-26): every todo task it showed was assigned to other members.
export const PER_MOUNT = 300;

const PRIORITY = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

/** Whether a mounted task is still open work. */
export const isOpen = (t) => !CLOSED_STATUSES.includes(t.status);
/** Whether the loop may take a mounted task now: open, not blocked, not a proposal, not waiting on an open task. */
/**
 * Of several files of one task id in one drive (each pass of a section's task is its own file), the one a call by id
 * names: an open one, else the one written last. Every door applies this rule, so a task_update by id writes the same
 * file on the platform, in the shell and on a host (2026-10-25: two members' task_update by id wrote the closed pass).
 * `passes`: [{ status, updatedAt (ms or an ISO time) }] → one of them, or null for none.
 */
export function namedPass(passes) {
    const open = passes.filter(isOpen), pool = open.length ? open : passes;
    const when = p => (typeof p.updatedAt === 'number' ? p.updatedAt : Date.parse(p.updatedAt ?? '') || 0);
    return pool.reduce((a, b) => (a === null || when(b) > when(a) ? b : a), null);
}
export const isWorkable = (t) => isOpen(t) && t.status !== 'blocked' && t.status !== 'proposed' && !t.waitsOn?.length && !t.heldElsewhere;

/**
 * A thread's hold on a task is in the task file, where every claimer reads it (docs/agent-clis.md § one task, one
 * holder): `status: doing`, the holder among its assignees, the holding thread's run id as `threadId`. Its lease runs
 * from the file's `updatedAt` for this long, and the holding loop renews it (writes `updatedAt` again) every third of it
 * while its claim stands. A lapsed lease is a holder that stopped.
 */
export const HOLD_LEASE_MS = 15 * 60_000;
/**
 * The hold another thread has on `t` and that still stands at `now`: { thread, until } (ms), or null. A hold of
 * `thread` itself, a `doing` with no `threadId` (a person's), and a lapsed lease are null.
 */
export function holdElsewhere(t, thread, now, leaseMs = HOLD_LEASE_MS) {
    if (thread == null || t?.status !== 'doing' || !t.threadId || t.threadId === thread) return null;
    const until = (Number(t.updatedAt) || 0) + leaseMs;
    return until > now ? { thread: t.threadId, until } : null;
}
/** The view as thread `thread` reads it at `now`: each task another thread holds is marked `heldElsewhere` (not workable). */
export function withHolds(view, thread, now = Date.now(), leaseMs = HOLD_LEASE_MS) {
    for (const t of view?.tasks ?? []) {
        const h = holdElsewhere(t, thread, now, leaseMs);
        if (h) t.heldElsewhere = h;
        else delete t.heldElsewhere;
    }
    return view;
}

/** The order the loop takes open work in: doing first, then priority, then the soonest due, then the oldest. */
export function workOrder(a, b) {
    return (Number(b.status === 'doing') - Number(a.status === 'doing') ||
        (PRIORITY[a.priority] ?? 4) - (PRIORITY[b.priority] ?? 4) ||
        (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) ||
        a.updatedAt - b.updatedAt ||
        a.address.localeCompare(b.address));
}

const fresh = () => ({ state: 'idle', seen: {}, atTurnStart: null, noProgress: 0, turns: 0, creditsAtStart: 0 });
// A hold's renewal writes only `updatedAt`: while another thread holds a task, its version is the hold, so a renewal is
// no change (and no progress) for this loop.
const versionOf = (t) => (t.heldElsewhere ? `${t.status}|held:${t.heldElsewhere.thread}` : `${t.status}|${t.updatedAt}`);
const versions = (v) => Object.fromEntries(v.tasks.map((t) => [t.address, versionOf(t)]));
const same = (a, b) => {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};
const day = (ms) => (ms == null ? '' : new Date(ms).toISOString().slice(0, 10));
const oneLine = (s, n) => s.replace(/\s+/g, ' ').trim().slice(0, n);
/** What this view does not show: each mount that did not read, and the tasks past a mount's first PER_MOUNT. */
const notRead = (v) => [
    ...(v.unreadable ?? []),
    ...(v.truncated ? [`${v.truncated} more mounted task${v.truncated === 1 ? ' is' : 's are'} not shown`] : []),
];

/**
 * The name the agent gives a task's tools: its id, or its file's address when another mounted task has the same id
 * (the task tools take either).
 */
export function taskName(t, view) {
    return view.tasks.some((o) => o.id === t.id && o.address !== t.address) ? t.address : t.id;
}

/** Why an open task is not workable, in a few words (the members' loop names what holds each task it cannot take). */
export function holdOf(t) {
    if (t.heldElsewhere) return `held by the thread ${t.heldElsewhere.thread}, its lease until ${new Date(t.heldElsewhere.until).toISOString()}`;
    if (t.waitsOn?.length) return `waits on ${t.waitsOn.map((x) => `"${x}"`).join(', ')}`;
    if (t.status === 'proposed') return "a proposal waiting for a person's review";
    return `blocked${t.excerpt ? `: ${oneLine(t.excerpt, 160)}` : ' (its text gives no reason)'}`;
}

/** The next task the loop takes, or null. */
export function nextTask(view) {
    return view.tasks.filter(isWorkable).sort(workOrder)[0] ?? null;
}

/** The goal a continuation turn starts with. */
export function continuationGoal(next, view) {
    const left = view.tasks.filter(isWorkable).length;
    return [
        `Continue the mounted work (${left} open task${left === 1 ? '' : 's'} you can take). Next: "${next.title}" (task ${taskName(next, view)}, ${next.status}, ${next.priority} priority${next.dueAt ? `, due ${day(next.dueAt)}` : ''}).`,
        'Work on it now. Record each change in the task file with task_update: `doing` when you start, `done` when it is finished, ' +
            'or `blocked` with the reason (who or what it waits on) in its text when you cannot go on. Do not stop to ask unless only a person can answer.',
    ].join('\n');
}

/** The context section a turn starts with: the mounted work, compact, with what changed since the last turn. */
export function contextSection(view, seen) {
    const openTasks = view.tasks.filter(isOpen).sort(workOrder);
    const closedCount = view.tasks.length - openTasks.length;
    const next = nextTask(view);
    const lines = [
        'MOUNTED TASKS — this thread works through these tasks (its run folder\'s mounts.tsx). Each line: id · status · priority · due · blocked by · title. ' +
            'Change a task only with task_update (the file is the record). A task you cannot finish: set it `blocked` and say why in its text.',
    ];
    for (const t of openTasks) {
        const changed = seen[t.address] === undefined ? ' [new since your last turn]' : seen[t.address] !== versionOf(t) ? ' [changed since your last turn]' : '';
        lines.push(`- ${taskName(t, view)} · ${t.status} · ${t.priority}${t.dueAt ? ` · due ${day(t.dueAt)}` : ''}${t.blockedBy.length ? ` · blocked by ${t.blockedBy.join(', ')}` : ''} · ${t.title}${changed}` +
            (t.assignees.length ? ` (assigned ${t.assignees.join(', ')})` : '') +
            (isWorkable(t) ? '' : ` — ${holdOf(t)}`) +
            (t.excerpt && isWorkable(t) ? `\n    ${oneLine(t.excerpt, 300)}` : ''));
    }
    const closedNow = view.tasks.filter((t) => !isOpen(t) && seen[t.address] !== undefined && seen[t.address] !== versionOf(t));
    for (const t of closedNow) lines.push(`- ${taskName(t, view)} · ${t.status} · ${t.title} [closed since your last turn]`);
    if (closedCount) lines.push(`${closedCount} mounted task${closedCount === 1 ? ' is' : 's are'} closed.`);
    if (view.truncated) lines.push(`${view.truncated} more mounted tasks are not shown (each mount shows its ${PER_MOUNT} newest).`);
    for (const u of view.unreadable) lines.push(`Not readable now: ${u}`);
    lines.push(next ? `Next task: ${taskName(next, view)} "${next.title}".` : openTasks.length ? 'No open task can be taken now: each one is blocked or waits.' : notRead(view).length ? 'Every task shown is closed, but not all the mounted work is read.' : 'Every mounted task is closed.');
    return lines.join('\n');
}

export class ThreadTaskLoop {
    #ports;
    #memory = null;
    /** The loop's calls run one at a time: each reads the memory, awaits, then writes it, so two at once decide on one state. */
    #queue = Promise.resolve();

    constructor(ports) {
        this.#ports = ports;
    }

    async #mem() {
        if (!this.#memory) this.#memory = { ...fresh(), ...((await this.#ports.load().catch(() => undefined)) ?? {}) };
        return this.#memory;
    }

    async #put(m) {
        this.#memory = m;
        await this.#ports.save(m).catch(() => undefined);
    }

    #serial(work) {
        const run = this.#queue.then(work);
        this.#queue = run.catch(() => undefined);
        return run;
    }

    /** The loop's state and reason, for the thread's Tasks section. */
    async status() {
        const m = await this.#mem();
        return { state: m.state, ...(m.reason ? { reason: m.reason } : {}) };
    }

    /** The section a turn's context carries, or "" when the thread mounts nothing. Marks the turn's start. */
    contextForTurn() {
        return this.#serial(() => this.#contextForTurn());
    }

    async #contextForTurn() {
        const view = await this.#ports.view().catch(() => null);
        if (!view) return '';
        const m = await this.#mem();
        const section = contextSection(view, m.seen);
        await this.#put({ ...m, atTurnStart: versions(view) });
        return section;
    }

    #say(m, text) {
        if (m.said === text) return;
        m.said = text;
        this.#ports.appendSystem(text);
    }

    /**
     * An agent's turn ended. → the goal of the next turn (a continuation), or null when the loop does not go on.
     * `waitingForHuman`: the agent asked a person in the thread and waits for the answer. A turn a person's message
     * began (`origin: "human"`) starts the counters again, as a person's edit of a task does.
     */
    afterTurn(input) {
        return this.#serial(() => this.#afterTurn(input));
    }

    async #afterTurn(input) {
        const view = await this.#ports.view().catch(() => null);
        if (!view) return null;
        const m = await this.#mem();
        const now = versions(view);
        const before = m.atTurnStart ?? m.seen;
        const progressed = !same(before, now);
        const byPerson = input.origin === 'human';
        const next = {
            ...m,
            seen: now,
            atTurnStart: null,
            noProgress: progressed || byPerson ? 0 : m.noProgress + 1,
            ...(byPerson ? { turns: 0, creditsAtStart: this.#ports.creditsAccrued() } : {}),
        };
        const result = await this.#decide(next, view, input.waitingForHuman, true);
        await this.#put(next);
        return result;
    }

    /**
     * A mounted task (or the mounts) changed from elsewhere. Its own writes — what the loop saw at its turn's end — change
     * nothing. Else the no-progress and turn counters start again, and a loop that is not working starts when there is
     * work it can take. `person`: a person made the change, so the credit count starts again too; another agent's change
     * must not, or two threads of one folder would never reach their budget.
     */
    onChanged(reason) {
        return this.#serial(() => this.#onChanged(reason));
    }

    async #onChanged(reason) {
        if (this.#ports.turnInFlight()) {
            if (reason.person) await this.#put({ ...(await this.#mem()), creditsAtStart: this.#ports.creditsAccrued() });
            return;
        }
        const view = await this.#ports.view().catch(() => null);
        const m = await this.#mem();
        if (!view) {
            if (m.state !== 'idle') await this.#put({ ...fresh(), said: m.said });
            return;
        }
        const now = versions(view);
        // A loop held because a mount did not read looks again: the mount can read with no task changed.
        if (!reason.mounts && !m.unread && same(m.seen, now)) return;
        const next = { ...m, noProgress: 0, turns: 0, ...(reason.person ? { creditsAtStart: this.#ports.creditsAccrued() } : {}) };
        if (m.state === 'working') {
            await this.#put(next);
            return;
        }
        const goal = await this.#decide(next, view, false, false);
        await this.#put(next);
        if (goal) this.#ports.dispatch(goal);
    }

    /** Set the loop's state from the work; → the goal to run next, or null. Mutates `m`. */
    async #decide(m, view, waitingForHuman, afterTurn) {
        const set = (state, reason) => {
            m.state = state;
            if (reason) m.reason = reason;
            else delete m.reason;
            delete m.unread;
        };
        // A paused or stopped loop keeps its count: the same work goes on when it wakes.
        if (!afterTurn && (m.state === 'idle' || m.state === 'done')) m.creditsAtStart = this.#ports.creditsAccrued();
        if (this.#ports.paused()) {
            set('paused', 'the thread is paused');
            return null;
        }
        if (afterTurn && waitingForHuman) {
            set('paused', "the agent waits for a person's answer in this thread");
            return null;
        }
        const openTasks = view.tasks.filter(isOpen);
        if (!view.tasks.length) {
            // An empty answer has two causes, and a reader acts differently on each: a folder with no task yet, or a
            // mount that does not read at all (a folder not there, a cloud folder this host does not sync).
            set('idle', view.unreadable?.length
                ? `the mounts do not read: ${view.unreadable.join('; ')}`
                : 'the mounts cover no task yet');
            return null;
        }
        if (!openTasks.length) {
            // Done is a claim about all the mounted work, and a dropped mount's open tasks are in no view.
            const hidden = notRead(view).join('; ');
            if (hidden) {
                set('paused', `the mounted work is not all read: ${hidden}`);
                m.unread = true;
                this.#say(m, `Task loop: paused. Every task shown is closed, but the mounted work is not all read: ${hidden}. The loop reads the mounts again when one changes.`);
                return null;
            }
            const was = m.state;
            const all = `${view.tasks.length} mounted task${view.tasks.length === 1 ? ' is' : 's are'}`;
            set('done', `all ${all} done or cancelled`);
            if (was !== 'done') this.#say(m, `Task loop: done. All ${all} done or cancelled; the loop ends.`);
            return null;
        }
        const next = nextTask(view);
        if (!next) {
            const held = openTasks.map((t) => `"${t.title}" ${holdOf(t)}`).join('; ');
            set('paused', `every open task is held: ${held}`);
            this.#say(m, `Task loop: paused. No open mounted task can be taken now: ${held}. A change to one of them wakes the thread.`);
            return null;
        }
        if (afterTurn && m.noProgress >= NO_PROGRESS_STOP) {
            set('stopped', `${m.noProgress} turns in a row changed no mounted task`);
            this.#say(m, `Task loop: stopped. ${m.noProgress} turns in a row changed no mounted task, so the thread is not prompted again. A change to a mounted task, a message or a new mount starts it again.`);
            return null;
        }
        // Also on a wake: a loop stopped here and woken by each outside change would buy one more turn each time.
        const spent = this.#ports.creditsAccrued() - m.creditsAtStart;
        const budget = await this.#ports.budget().catch(() => Infinity);
        if (spent >= budget) {
            set('stopped', `the loop spent ${spent.toFixed(2)} credits, the thread's budget of ${budget}`);
            this.#say(m, `Task loop: stopped. It spent ${spent.toFixed(2)} credits since it began, the thread's budget of ${budget} credits. A person's message or a person's edit of a mounted task starts it again.`);
            return null;
        }
        if (afterTurn && m.turns >= MAX_TURNS) {
            set('stopped', `${MAX_TURNS} turns since the last change from outside the loop`);
            this.#say(m, `Task loop: stopped after ${MAX_TURNS} turns with no change from outside it.`);
            return null;
        }
        m.turns = afterTurn ? m.turns + 1 : m.turns;
        set('working', `on "${next.title}"`);
        this.#say(m, `Task loop: next mounted task "${next.title}" (${taskName(next, view)}).`);
        this.#ports.record({ event: 'task_loop', state: 'working', task: next.id, address: next.address, turns: m.turns, noProgress: m.noProgress });
        return continuationGoal(next, view);
    }
}

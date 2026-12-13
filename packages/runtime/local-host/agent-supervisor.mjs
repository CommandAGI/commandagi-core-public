/**
 * THE SUPERVISOR THIS HOST RUNS OVER ITS THREADS' TASK LOOPS (docs/agent-clis.md § the supervisor a host runs).
 *
 * The loop (./thread-tasks.mjs) claims, runs and releases tasks. Three things a loop does not do for itself, and that
 * an external stopgap did before (nothing ran them with the host):
 *
 *   revive    a thread that mounts tasks and has members of this host, whose loop is not running here because the host
 *             stopped in it, starts again — unless its last `start`/`stop` command is a `stop` (a person stopped it).
 *             Recorded `revived` in the thread's `tasks` stream, then the loop's own `start`.
 *   refill    a thread whose mounted tasks hold no open task gets a task made from the open items of one section of a
 *             docs/next.md (`packages/domain/world/task-plan.js`, the policy of docs/research/agent-productivity.md
 *             § the decision). Recorded `refilled` with the section and the files written. Off unless a person sets
 *             `agents.supervisor.refill`: it writes task files.
 *   reap      a loop this host runs for a thread that has no member of this host (they left while the host was stopped,
 *             or the thread mounts nothing) would only hold claims: it is stopped, recorded `reaped`.
 *
 * Settings, at the user level or any account level (`agents.supervisor`):
 *   refill          false | true (default false)
 *   plan            the docs/next.md refill reads: a path relative to the mounted folder, or an address (default
 *                   `docs/next.md` in the mounted folder)
 *   everyMin        how often the host runs a round (default 5); `POST /agents/supervisor` runs one now
 *   tasksPerRound   at most how many tasks one round issues (default 1)
 *   maxItems        at most how many items one task holds (default 4)
 *   reap            false turns reaping off (default on)
 *
 * Nothing here claims a task, runs a turn or writes a task that a member then edits: refill writes new `todo` tasks into
 * the mounted folder, and the loop's own planner gives them to its members.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ontologyText } from './ontology.mjs';
import { readStream } from './strands.mjs';
import { tasksStream, tasksEvent } from '../../domain/world/thread-tasks.js';
import { planSection, sectionText, openItems } from '../../domain/world/task-plan.js';

const CLOSED = new Set(['done', 'cancelled', 'declined']);
const TASK_EXT = '.task.tsx';
export const SUPERVISOR_EVERY_MIN = 5;

/** A task's file name from its title: no slashes, control characters or leading dot; free in `taken`. */
export function taskFileName(title, taken) {
    const base = String(title ?? '').replace(/[/\\]/g, '-').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 120).trim() || 'Untitled task';
    let name = `${base}${TASK_EXT}`;
    for (let i = 2; taken.has(name) || taken.has(`${name.slice(0, -TASK_EXT.length)}.md`); i++) name = `${base} ${i}${TASK_EXT}`;
    return name;
}

/** The text a refilled task carries: the section it came from, the items it lists, and what it must do with them. */
export function refilledText({ section, items, planFile }) {
    return [
        `## ${section}`,
        '',
        'This task is one pass of the section above, planned by task sizing (docs/research/agent-productivity.md § the decision).',
        '',
        '## Items it lists',
        '',
        ...items.map(item => `- ${item}`),
        '',
        `Close every item above, or write one plain line in ${path.basename(planFile)} (the section's file) saying why it stays open. Do not advance the section with nothing closed.`,
        '',
    ].join('\n');
}

/**
 * `threads()` → the threads this host works: `[{ run, members, folders: [{ address, path }] }]` (`members`: how many members of this host) (a folder is where refill writes
 * and where the mount reads). `tasks` is the host's task loops (./thread-tasks.mjs): `active`, `status`, `open`, `stop`,
 * `refillView`. `record(run, stream, record)` writes one record of a thread's run folder; `settings()` is the merged
 * settings of the call's folder; `here.addressOf(path)` names a file of this computer.
 */
export function createAgentSupervisor({ here, log = () => { }, now = () => Date.now(), settings, tasks, record, principal, threads }) {
    let last = null, lastAt = 0, running = null;

    /** One round over the threads this host works (all of them, or `run`). Rounds do not overlap. */
    function round({ run = null } = {}) {
        if (running) return running;
        running = oneRound(run).finally(() => { running = null; });
        return running;
    }
    async function oneRound(only) {
        const s = (await settings()).get('agents.supervisor') ?? {};
        const out = { at: new Date(now()).toISOString(), by: principal, revived: [], refilled: [], reaped: [], skipped: [] };
        for (const t of await threads().catch(e => { log(`[supervisor] ${e.message}`); return []; })) {
            if (only && t.run.address !== only) continue;
            try {
                const a = await one(t, s, out);
                if (a) out.skipped.push({ run: t.run.address, why: a });
            }
            catch (e) { log(`[supervisor] ${t.run.address}: ${e.message}`); out.skipped.push({ run: t.run.address, why: e.message }); }
        }
        last = out; lastAt = now();
        return out;
    }

    /** One thread: reap an orphan loop, revive a loop that is not running, then refill an empty queue. → a why, when it changed nothing. */
    async function one(t, s, out) {
        const active = tasks.active(t.run.address);
        if (active) {
            const status = await tasks.status({ run: t.run.address });
            if (!(status.members ?? []).length) {
                if (s.reap === false) return 'its loop has no member of this host here (reaping is off)';
                await record(t.run, tasksStream, tasksEvent('reaped', { by: principal, why: 'no member of this host is in the thread: its loop would only hold claims' }));
                const stopped = await tasks.stop({ run: t.run.address, by: principal });
                out.reaped.push({ run: t.run.address, turns: stopped.turns ?? 0 });
                return null;
            }
        }
        else {
            // A thread with no member of this host has no members' loop to revive: the host's mount loop works its tasks,
            // and a members' loop opened beside it would take its turn's end from it.
            if (!t.members) return 'no member of this host is in the thread: nothing to revive';
            const records = await recordsOf(t.run);
            const lastCmd = records.findLast(r => r.kind === 'command' && (r.verb === 'start' || r.verb === 'stop'));
            if (lastCmd?.verb === 'stop') return 'a person stopped its loop: it stays stopped';
            const resumed = await tasks.open(t.run, principal, { resumed: true, reason: 'the host supervisor started it again' });
            if (!resumed) return 'it mounts no tasks here';
            await record(t.run, tasksStream, tasksEvent('revived', { by: principal, why: 'its loop was not running and no one stopped it' }));
            out.revived.push({ run: t.run.address });
        }
        if (s.refill !== true) return 'refill is off (agents.supervisor.refill)';
        return refill(t, s, out);
    }

    async function refill(t, s, out) {
        const view = await tasks.refillView(t.run).catch(() => null);
        const open = (view?.tasks ?? []).filter(x => !CLOSED.has(x.status));
        if (open.length) return `${open.length} open task${open.length === 1 ? '' : 's'} in its mounts`;
        const records = await recordsOf(t.run);
        // An item already given to this thread is not given again: its title is the key (a pass keeps it while it
        // rewrites the item's tail, docs/research/agent-productivity.md § task sizing).
        const issued = new Set(records.filter(r => r.event === 'refilled').flatMap(r => r.items ?? []));
        const perRound = Math.max(1, Number(s.tasksPerRound ?? 1));
        let made = 0;
        for (const f of t.folders) {
            const planFile = s.plan && s.plan !== 'docs/next.md' ? path.resolve(f.path, String(s.plan)) : path.join(f.path, 'docs', 'next.md');
            const markdown = await readFile(planFile, 'utf8').catch(() => null);
            if (markdown === null) continue;
            // The first section, in the file's order, that holds an item this thread has not been given yet.
            for (const heading of [...markdown.matchAll(/^##\s+(.*)$/gm)].map(m => m[1].trim())) {
                const fresh = openItems(sectionText(markdown, heading)).filter(item => !issued.has(item.title));
                if (!fresh.length) continue;
                const section = `## ${heading}\n${fresh.map(item => `- **${item.title}**${item.text.slice(item.title.length)}`).join('\n')}`;
                const groups = planSection(section, heading, { maxItems: Math.max(1, Number(s.maxItems ?? 4)) })?.groups ?? [];
                for (const group of groups.slice(0, perRound - made)) {
                    const entry = await writeGroup(t.run, f, heading, group, planFile);
                    if (!entry) break;
                    out.refilled.push(entry);
                    for (const title of fresh.slice(0, group.items.length)) issued.add(title);
                    if (++made >= perRound) break;
                }
                if (made >= perRound) return null;
            }
        }
        return made ? null : 'no open item in a docs/next.md of its mounts is left to plan';
    }

    /**
     * Write one task of a section into the mounted folder: its text, then the task that names it, then the record of
     * both (`refilled`, after the files are there — never a record of a task file that is not).
     */
    async function writeGroup(run, folder, section, group, planFile) {
        if (!(await stat(folder.path).then(s => s.isDirectory(), () => false))) return null;
        const name = taskFileName(group.title, new Set(await readdir(folder.path).catch(() => [])));
        const stem = name.slice(0, -TASK_EXT.length), readme = `${stem}.md`, file = path.join(folder.path, name);
        const at = now();
        const id = `grp-${createHash('sha256').update(`${folder.address}\0${name}`).digest('hex').slice(0, 12)}`;
        const doc = { id, title: group.title, status: 'todo', priority: 'medium', labels: ['backlog'], readme, createdAt: at, updatedAt: at };
        await writeFile(path.join(folder.path, readme), refilledText({ section, items: group.items, planFile }), { flag: 'wx' });
        await writeFile(file, await ontologyText(name, doc), { flag: 'wx' });
        const entry = { run: run.address, section, task: here.addressOf(file), items: group.items.length };
        await record(run, tasksStream, tasksEvent('refilled', { by: principal, ...entry, wrote: here.addressOf(file) }));
        return entry;
    }

    async function recordsOf(run) {
        const { records } = await readStream(path.join(run.dir, 'runs', run.id), tasksStream.id).catch(() => ({ records: [] }));
        return records;
    }

    /** Whether a round is due by the settings' `everyMin`, and one when it is: what the host's minute tick calls. */
    async function due() {
        const everyMin = Number((await settings()).get('agents.supervisor')?.everyMin ?? SUPERVISOR_EVERY_MIN);
        if (now() - lastAt < Math.max(1, everyMin) * 60_000) return null;
        return round();
    }
    return { round, due, state: async () => ({ settings: (await settings()).get('agents.supervisor') ?? {}, last }) };
}

/**
 * A THREAD'S AGENT MEMBERS WORK ITS MOUNTED TASKS, ON THIS HOST (docs/agent-clis.md § a thread's agent members; the
 * loop is pure: packages/domain/world/thread-tasks.js). A thread (a run) mounts tasks (`mounts.tsx`, as the task loop
 * reads them: ./task-loop.mjs hostMountedView); its agent members are the agents whose `join` in its members.jsonl has
 * no `leave` after it (`commandagi agents start --member`, `commandagi agents join|leave`). The members that are CLI
 * agents of this host, each on its own sign-in, work the tasks in parallel. Each round:
 *
 *   read      the mounted tasks, the thread's agent members (installed, signed in, kind) and each sign-in's last limits
 *   release   a claim of the thread's members that no turn of it holds and that is older than the claim timeout
 *   grants    a member with no live files grant on the thread's folder is paused (`no files grant`, recorded and said
 *             once): its CLI would only read. A member with no grant on one task's folder only stays off that task, and
 *             works the folders it holds; a task it holds there may move to a member whose grants cover it. The loop
 *             reads grants, makes none.
 *   claim     for each free member (bounded by `agents.concurrency` per sign-in over every thread of the host, and
 *             `agents.hostConcurrency`): its own claim to go on with, else a task a member at its limit holds that a
 *             member of another provider may take over, else the next open task. A claim is recorded in the thread's
 *             `tasks` stream, then written into the task file against the version read (./versions.mjs
 *             writeExpected): when the file changed between, the claim is lost and recorded so. A task another host
 *             may claim takes its claim ref on GitHub first; a member whose push is refused starts no turn.
 *   turn      one turn of the member (./agent-clis.mjs, recorded as every turn) on its task, in the task's own git
 *             worktree when the thread's folder is in a repository (`<user level>/worktrees/<run>/<task>`, the branch
 *             `threads/<run>/<task>`)
 *   after     the task left the member (done, blocked, changed by a person): the host commits the worktree on its
 *             branch, records the branch and the commit (the stream and a line in the task's text) and removes the
 *             worktree; the branch stays for a person or an integrator to merge. Still the member's: at its limit,
 *             the claim stays (paused); a turn that failed or was stopped releases it; two turns in a row that leave
 *             the task as it was release it, and the thread does not take it again.
 *
 * A round runs after every turn and every `tickMs`. The loop runs in this host process; a host that starts again starts
 * the loops of the threads it is the home of that have agent members and mount tasks, unless a person stopped the loop
 * (the last command of the `tasks` stream is `stop`). Such a loop takes up its members' claims in the thread again, in
 * the worktrees the stopped turns left. One agent may be a member of several threads: its turns in each count against
 * its one sign-in.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rm, realpath, stat, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { readStream } from './strands.mjs';
import { importTextOn, readOntology, ontologyText, ontologyFormatOf } from './ontology.mjs';
import { hostMountedView, mountsOf } from './task-loop.mjs';
import { versionOf, writeExpected, withFileLock } from './versions.mjs';
import { readyWorktree, readyLines } from './worktree-ready.mjs';
import { gitTop, gitStatus, gitCheckpoint, gitTurn, gitWorktreeAdd, gitWorktreeKept, gitWorktreeRemove, gitSubmodulesKeep, gitBranchFree, gitBranchTip, gitMergeBase, gitAhead, gitDiffSize, gitDiffPaths, gitBranchDelete, gitClaimRemote, gitClaimRef, gitClaimTips, gitReadClaim, gitReleaseClaim } from './tools.mjs';
import { signInKey, usageAllows, agentStream } from '../../domain/world/agent-clis.js';
import { planOf, planTurnsUsd, turnsOf } from '../../domain/world/agent-cost.js';
import { isWorkable, holdElsewhere, HOLD_LEASE_MS } from '../../domain/world/task-loop.js';
import { configKey, ratingRecord, ratingsOfAttempt, IMPORTANCE } from '../../domain/world/agent-routing.js';
import { folderOf, nameOf } from '../../domain/world/addresses.js';
import { tasksStream, claimRef, heartbeatRef, isLoginMember, planMemberTurns, claimDoc, releaseDoc, moveDoc, heldBy, taskBranch, taskGoal, memberContext, tasksCommand, tasksEvent, signInSlot, memberState, pausedState, pausedUntil, retryWait as waitAfterFailure, CLAIM_TIMEOUT_MS, CLAIM_BEAT_MS, CLAIM_LIVENESS_MS, TURN_TIMEOUT_MS, NO_PROGRESS_TURNS, HOST_CONCURRENCY, reviewNeeded, heldReason, postFor, postsSection, textDiff, textChange, textChangedSection, resumeText, POSTS_MAX } from '../../domain/world/thread-tasks.js';
const SETTLE_MS = 90_000;
/** A claim ref that could not be written or read is tried again after this long. */
const REF_RETRY_MS = 5 * 60_000;
const TASK_TEXT_MAX = 16000;

export const WORKTREES = 'worktrees';
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const CLOSED = ['done', 'cancelled', 'declined'];

/** The name a task file is read under and the reader of what it imports: its address and `here`'s files, or, with no `here`, its name alone. */
function taskFrame(file, here) {
    if (!here) return [path.basename(file)];
    const address = here.addressOf(file), importText = importTextOn(here);
    return [address, to => importText(address, to)];
}

/**
 * Write a task file through `change(doc)` (→ the new document, or null: no write) when it is still the version read.
 * `here` (./here.mjs) reads what the file imports. → { ok: true, doc } | { ok: false, why: 'unchanged' | 'changed
 * elsewhere' | <why it does not read> }.
 */
export async function writeTaskIf(file, change, here) {
    let bytes;
    try { bytes = await readFile(file); }
    catch (e) { return { ok: false, why: e.code === 'ENOENT' ? 'no such task file' : e.message }; }
    const text = bytes.toString('utf8'), [name, read] = taskFrame(file, here);
    let doc;
    try { doc = await readOntology(name, text, read); }
    catch (e) { return { ok: false, why: `it does not read (${e.message})` }; }
    const next = change(doc);
    if (!next) return { ok: false, why: 'unchanged', doc };
    const out = Buffer.from(await ontologyText(name, next, text, read));
    // Replaced whole by a rename: a reader in the middle of a write (a hold's renewal, every few minutes) reads one
    // version or the other, never a part that does not parse and so drops the task from a view.
    const whole = async b => { const part = `${file}.${process.pid}.part`; await writeFile(part, b); await rename(part, file); };
    const [status] = await writeExpected(file, versionOf(bytes), out, whole, path.basename(file));
    return status === 204 ? { ok: true, doc: next } : { ok: false, why: 'changed elsewhere' };
}
const taskAt = async (file, here) => { try { const [name, read] = taskFrame(file, here); return await readOntology(name, await readFile(file, 'utf8'), read); } catch { return null; } };
const claimable = doc => !!doc && isWorkable({ status: doc.status ?? 'todo' }) && (doc.status ?? 'todo') !== 'doing';

/**
 * What a mount names (pure but for the address): `key=value` words (assignee, labels, status) are a query; else a task
 * file, a project file or a folder of this computer. `addressFor(ref, base)` resolves a path or an address.
 */
export function mountOf(given, folder, addressFor) {
    if (typeof given !== 'string' || !given.trim()) throw refuse('--mount names a folder, a task file, a project file, or a query (labels=a,b status=todo assignee=agent:x)', 400);
    const words = given.trim().split(/\s+/);
    if (words.every(w => /^[a-z]+=/.test(w))) {
        const q = { label: given.trim().slice(0, 80) };
        for (const w of words) {
            const [k, v] = [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)];
            if (k === 'assignee') q.assignee = v;
            else if (k === 'labels' || k === 'status') q[k] = v.split(',').filter(Boolean);
            else throw refuse(`a mount's query is assignee, labels or status, not ${k}`, 400);
        }
        return q;
    }
    const at = addressFor(given, folder);
    if (!at.startsWith('local://')) throw refuse(`a thread of this host mounts this computer's tasks (local://…), not ${at}`, 400);
    const format = ontologyFormatOf(at);
    return format === 'task' || format === 'project' ? { label: nameOf(at), [format]: at } : { label: nameOf(at) || 'tasks', folder: at };
}

/**
 * `thread`: the host's thread door (./agent-clis.mjs): readRun, workFolder, record, bind, members(run) (the agent
 * principals in the thread now), joined(run) (each one's join clock), candidates(folder), limits(run), settings(), turn(args) (one turn, with `lane`),
 * stopLane(run, lane, by). `principal`: who the loop acts as (the task loop's principal of this host). `routing`:
 * the pool of experience (./agent-routing.mjs, docs/agent-routing.md): it names which free member takes a task nobody
 * holds, and learns the rating a finished task gets; with none, the members take tasks in the order they joined.
 * A task in a folder of `host.sync` may be claimed by another host's member too. When the thread's repository has a
 * remote on GitHub, a claim ref there decides who works it (`claims/<run>/<task>`, one compare-and-swap push; the host
 * renews one heartbeat ref of its own while it holds any, and a claim whose host stopped beating for `claimLivenessMs`,
 * or a ref not renewed for `claimRefStaleMs`, is taken over by a recorded move); with no such remote, a fresh claim waits for one round of the sync runner (`syncRound(folder)`, which
 * resolves when the round has run) and reads the task again before its turn (docs/agent-clis.md § claims across hosts).
 */
export function createThreadTasks({ dirs, here, principal, thread, routing = null, log = () => { }, now = () => Date.now(), tickMs = 5000, claimTimeoutMs = CLAIM_TIMEOUT_MS, turnTimeoutMs = TURN_TIMEOUT_MS, claimRefStaleMs = turnTimeoutMs + claimTimeoutMs, claimBeatMs = CLAIM_BEAT_MS, claimLivenessMs = CLAIM_LIVENESS_MS, holdLeaseMs = HOLD_LEASE_MS, retry = {}, syncRound = null, pushRun = null }) {
    const loops = new Map(); // run address → the thread's loop
    const all = () => [...loops.values()];
    const lanesOf = () => all().flatMap(s => [...s.lanes.values()]);
    const record = (lp, r) => thread.record(lp.run, tasksStream, r);
    const fileOf = address => here.pathOf(address);
    const readTask = file => taskAt(file, here);
    const writeTask = (file, change) => writeTaskIf(file, change, here);
    // What a turn changed in its task: the document but its `updatedAt`, which a hold's renewal writes alone.
    const workOf = async file => { const d = await readTask(file); if (!d) return null; const { updatedAt, ...rest } = d; return JSON.stringify(rest); };

    /**
     * Run the task loop of a thread that mounts tasks (a start, a join, the host asked again): nothing when it is
     * already running here or the thread mounts nothing. The claims its members hold in this thread are taken up again:
     * with no loop of the thread here, no turn of this host holds them (the host started again, or stopped in a turn
     * and a person's `join` starts the loop). `resumed`: the host started it again. → whether it runs.
     */
    async function open(run, by, { resumed = false, reason = null } = {}) {
        if (loops.has(run.address)) { void tick(loops.get(run.address)); return true; }
        if (run.ended || !(await mountsOf(path.join(run.dir, 'runs', run.id), run.address, here))) return false;
        const lp = { address: run.address, run, folder: thread.workFolder(run), lanes: new Map(), claims: new Map(), refused: new Map(), tasks: new Map(), stalled: new Set(), paused: new Map(), withheld: new Map(), retry: new Map(), view: null, members: [], states: {}, gaps: new Map(), stopped: false, idle: false, waiting: '', adopt: true, chain: Promise.resolve(), timer: null };
        // The beat keeps its own time: a round may wait on a slow sync or worktree, and a late beat loses every claim.
        lp.timer = setInterval(() => { track(beatHeld(lp), lp); track(renewHolds(lp), lp); void tick(lp); }, tickMs);
        lp.timer.unref?.();
        loops.set(run.address, lp);
        await thread.bind(run, tasksStream);
        await record(lp, tasksCommand('start', { by, ...(reason ? { reason } : resumed ? { reason: 'the host started again' } : {}) }));
        void tick(lp);
        return true;
    }
    // The rounds of every thread of the host take turns: each counts the turns the others started, so a sign-in in two
    // threads is never given two turns at once over its concurrency.
    let rounds = Promise.resolve();
    // A beat and a hold's renewal run beside the rounds and write too (a claim ref, a task file): closeAll waits for them.
    const beside = new Set();
    const track = (work, lp) => {
        const done = work.catch(e => log(`[thread-tasks] ${lp.address}: ${e.message}`)).finally(() => beside.delete(done));
        beside.add(done);
    };
    /** One round, after the one before it (of any thread). */
    function tick(lp) {
        rounds = rounds.then(() => round(lp)).catch(e => log(`[thread-tasks] ${lp.address}: ${e.message}`));
        lp.chain = rounds;
        return lp.chain;
    }
    const tickAll = () => { for (const s of all()) void tick(s); };
    /**
     * Another host said a post with `now` in thread `id` and pushed its run folder (docs/agent-clis.md § posts to a
     * member): take the folder in a round, then a tick of the loop, which interrupts the turn. A thread with no loop
     * here has no turn to interrupt. → the loops asked.
     */
    async function takeRun(id) {
        const held = all().filter(lp => lp.run.id === id);
        await Promise.all(held.map(async lp => {
            await Promise.resolve(pushRun?.(path.join(lp.run.dir, 'runs', lp.run.id))).catch(e => log(`[thread-tasks] ${lp.address}: the sync round of a post: ${e.message}`));
            await tick(lp);
        }));
        return held.length;
    }

    async function round(lp) {
        if (lp.stopped) return;
        const run = await thread.readRun(lp.address);
        lp.run = run;
        if (run.ended) return void halt(lp);
        const runDir = path.join(run.dir, 'runs', run.id);
        const s = await thread.settings();
        lp.settings = s;
        lp.view = await hostMountedView({ runDir, runAddress: run.address, runRoot: run.root, here, synced: s.get('host.sync') ?? [], now: now(), leaseMs: holdLeaseMs }) ?? { tasks: [], unreadable: [], truncated: 0 };
        const candidates = await thread.candidates(lp.folder, run);
        await loadReviews(lp, candidates);
        const principals = await thread.members(run);
        const joined = await thread.joined?.(run);
        lp.members = principals.map(p => candidates.find(c => c.principal === p)).filter(Boolean).map(c => ({ ...c, joined: joined?.get(c.principal) }));
        // Each member's sign-in as last read; a reading the usage policy needs and that is stale is read again (no turn spent).
        const limits = await thread.limits(run, lp.members);
        const policy = s.get('agents.usagePolicy') ?? {};
        const lanes = lanesOf();
        const perSignIn = {};
        for (const l of lanes) perSignIn[l.slot] = (perSignIn[l.slot] ?? 0) + 1;
        // Another thread's claims of this host are its own: this one neither releases nor takes them.
        const elsewhere = new Set(all().filter(o => o !== lp).flatMap(o => [...o.claims.keys()]));
        if (lp.adopt) {
            lp.adopt = false;
            await adoptClaims(lp, elsewhere);
        }
        await renewRefs(lp);
        const goneHosts = await goneHolders(lp);
        // A task whose claim ref another host holds waits until that ref could be stale, or its file changes.
        for (const [a, r] of lp.refused) if (r.until <= now() || lp.view.tasks.find(t => t.address === a)?.updatedAt !== r.updatedAt) lp.refused.delete(a);
        // Where a member works: the thread's folder and each open task's folder. No files grant on the thread's folder:
        // it would only read, so it gets no turn and claims no task (the backlog thread of 2026-10-24: the grants
        // ended, and each turn ran in read mode for nothing). No grant on one task's folder: that task is not its own,
        // and the folders it holds are (the backlog thread of 2026-10-23: one unmatched folder paused a member for
        // every task).
        const gaps = new Map(); // member id → Map<folder, { folder, ended }>
        for (const m of lp.members) gaps.set(m.id, new Map((await grantGapsOf(lp, m)).map(g => [g.folder, g])));
        const ungranted = new Set(lp.members.filter(m => gaps.get(m.id).has(lp.folder)).map(m => m.id));
        const denied = new Map(lp.members.map(m => [m.id, new Set([...gaps.get(m.id).keys()].filter(f => f !== lp.folder))]));
        lp.gaps = gaps;
        await routing?.ready(lp.folder);
        const plan = planMemberTurns({
            choose: routing ? (task, free) => routing.choose(task, free, lp.folder) : null,
            ungranted, denied, waiting: new Map([...lp.retry].map(([id, r]) => [id, r.until])),
            members: lp.members, tasks: lp.view.tasks.filter(t => !elsewhere.has(t.address) && !lp.refused.has(t.address)), thread: run.id, leaseMs: holdLeaseMs, claims: lp.claims, stalled: lp.stalled, limits, policy, now: now(), claimTimeoutMs, livenessMs: claimLivenessMs, goneHosts,
            busy: new Set(lp.lanes.keys()), concurrency: s.get('agents.concurrency') ?? {}, hostCap: s.get('agents.hostConcurrency') ?? HOST_CONCURRENCY,
            running: lanes.length, perSignIn,
        });
        lp.states = plan.states;
        for (const m of lp.members) {
            const limit = limits[signInKey(m.cli, m.signIn)], state = plan.states[m.id];
            // Recorded when a member is paused, and again when why it waits changes (its usage read again: over its cap).
            if (state === 'no files grant' && lp.paused.get(m.id)?.state !== state) {
                const gap = gaps.get(m.id).get(lp.folder);
                lp.paused.set(m.id, { state, until: null, gap });
                await record(lp, tasksEvent('paused', { agent: m.principal, signIn: m.signIn ?? undefined, reason: 'no files grant', why: noGrantWhy(gap), folder: gap.folder, ended: gap.ended ?? undefined }));
                // Said once in the thread: a person makes grants, the loop never does.
                if (thread.say) await thread.say(lp.run, `${m.principal} is paused: ${noGrantWhy(gap)}. It takes no task and gets no turn until a person grants it again (commandagi grant add --principal ${m.principal} --folder ${gap.folder} --file .).`).catch(e => log(`[thread-tasks] ${lp.address}: ${e.message}`));
            }
            else if (pausedState(state) && lp.paused.get(m.id)?.state !== state) {
                const until = pausedUntil(state, limit, now());
                lp.paused.set(m.id, { state, until });
                // Paused by the usage policy: the decision and the reading it was based on. An unknown reading waits for
                // the next one, minutes away (the host asks every round), never for the window's reset. A sign-in its
                // provider refused waits for a person, and the CLI's own words are the reason.
                const v = state === 'at its limit' || state === 'refused by its provider' ? null : usageAllows({ cli: m.cli, signIn: m.signIn ?? null, policy, limits, now: now() });
                await record(lp, tasksEvent('paused', { agent: m.principal, signIn: m.signIn ?? undefined, until: until ? new Date(until).toISOString() : undefined, ...(state === 'refused by its provider' ? { reason: 'refused by its provider', why: m.refused?.why } : {}), ...(v ? { reason: state === 'usage unknown' ? 'usage unknown' : 'usage policy', why: v.why, window: v.window, used: v.used, cap: v.cap, read: limit ? { at: limit.at, windows: limit.windows } : undefined } : {}) }));
            }
            else if (!pausedState(state)) lp.paused.delete(m.id);
        }
        // A task no free member may take by a routing rule stays unclaimed and waits for a member the rule allows. It is
        // recorded once per reason, and said in the thread so a person sees the task waiting rather than a stalled loop
        // (docs/agent-routing.md § knowledge and its layers). A person's own pick of a member is not routed and not
        // withheld.
        const withheldNow = new Set(plan.withheld.map(w => w.task));
        for (const w of lp.withheld.keys()) if (!withheldNow.has(w)) lp.withheld.delete(w);
        for (const w of plan.withheld) {
            if (lp.withheld.get(w.task) === w.why) continue;
            lp.withheld.set(w.task, w.why);
            await record(lp, tasksEvent('withheld', { task: w.task, why: w.why, agents: w.agents, by: principal }));
            if (thread.say) await thread.say(lp.run, `The task "${nameOf(w.task).replace(/\.task\.[a-z]+$/i, '')}" waits unclaimed: ${w.why}. It goes to a member a rule allows, or to a person's own pick.`).catch(e => log(`[thread-tasks] ${lp.address}: ${e.message}`));
        }
        for (const f of plan.forget) {
            const holder = principalOf(lp, f.agent);
            const ref = lp.claims.get(f.task)?.ref;
            lp.claims.delete(f.task);
            await dropRef(lp, ref);
            await record(lp, tasksEvent('lost', { task: f.task, agent: holder, why: f.why }));
            // A member that left lets its claim go in the file too; a claim a person changed is theirs; a claim another
            // thread's newer one replaced in a sync round is written out of the file.
            if (f.why === 'its member left the thread') await writeTask(fileOf(f.task), doc => heldBy(doc, holder, lp.run.id) ? releaseDoc(doc, holder, { at: now() }) : null);
            else await writeOut(lp, f.task, holder);
            await finishWorktree(lp, f.task, null);
        }
        for (const r of plan.releases) await release(lp, r.task, principalOf(lp, r.agent), r.reason);
        for (const st of plan.starts) {
            // A stop that came while this round ran: no claim and no turn after it.
            if (lp.stopped) break;
            const m = lp.members.find(x => x.id === st.agent);
            const task = lp.view.tasks.find(t => t.address === st.task);
            if (st.how !== 'continue' && !(await claim(lp, m, task, st))) continue;
            launch(lp, m, task);
        }
        const openTasks = lp.view.tasks.filter(t => !CLOSED.includes(t.status));
        const taken = new Set(plan.starts.map(st => st.task));
        const left = openTasks.filter(t => isWorkable(t) && t.status !== 'doing' && !lp.stalled.has(t.address) && !lp.claims.has(t.address) && !elsewhere.has(t.address) && !lp.refused.has(t.address) && !taken.has(t.address));
        lp.idle = !lp.lanes.size && !plan.starts.length && !left.length;
        await interruptForPosts(lp);
        await noteWaiting(lp, plan, openTasks, elsewhere, left);
    }
    /**
     * Members free to work with no task left to claim: recorded (`idle`, with waiting members, grant gaps and task
     * holders) each time that set changes, and said once in the thread
     * so whoever fills the task folders sees it, not only when every member has stopped (the backlog thread of
     * 2026-10-23: members waited 40–60 min for tasks while others still worked, and nothing said so).
     */
    async function noteWaiting(lp, plan, openTasks, elsewhere, left) {
        const taken = new Set(plan.starts.map(st => st.task));
        const started = new Set(plan.starts.map(st => st.agent));
        const free = lp.members.filter(m => plan.states[m.id] === 'free' && !started.has(m.id) && !lp.lanes.has(m.id));
        // A free member waits when nothing left is its own to take: every open task is claimed, blocked or let go, or
        // its files grants do not cover the folder a task is in (then the say names the folder a person must grant).
        const mine = m => left.filter(t => !lp.gaps?.get(m.id)?.has(folderOf(t.address)));
        const waiting = free.filter(m => !mine(m).length);
        const why = waiting.flatMap(m => [...(lp.gaps?.get(m.id)?.values() ?? [])].filter(g => left.some(t => folderOf(t.address) === g.folder)).map(g => `${m.principal}: ${noGrantWhy(g)}`));
        const held = openTasks.filter(t => !taken.has(t.address)).map(t => ({ task: t.address, title: t.title, why: heldReason(t, { members: lp.members, elsewhere, stalled: lp.stalled }) })).filter(h => h.why);
        // A waiting member must hear a changed holder or grant gap even when the waiting members stay the same.
        const key = JSON.stringify({ waiting: waiting.map(m => m.principal), why, held });
        if (key === (lp.waiting ?? '')) return;
        lp.waiting = key;
        if (!waiting.length) return;
        await record(lp, tasksEvent('idle', { open: openTasks.length, waiting: waiting.map(m => m.principal), ...(why.length ? { why: [...new Set(why)] } : {}), ...(held.length ? { held: held.map(({ task, why }) => ({ task, why })) } : {}) }));
        if (thread.say) await thread.say(lp.run, `No task is left to claim: ${waiting.map(m => m.principal).join(', ')} ${waiting.length === 1 ? 'waits' : 'wait'}${why.length ? ` — ${[...new Set(why)].join('; ')}` : ''} (${openTasks.length} open${held.length ? ` — ${held.map(h => `"${h.title}" ${h.why}`).join('; ')}` : ''}). Add tasks to the folders this thread mounts, or change one of these.`).catch(e => log(`[thread-tasks] ${lp.address}: ${e.message}`));
    }
    /**
     * The loop starts again (with the host, or by a person's `join`): a task this thread's member holds in this thread (`doing`, assigned to it, its
     * `threadId` this run's) was held by a turn of the host that stopped. It is the member's claim again, so its next
     * turn goes on with it (in the worktree the stopped turn left), not after the claim timeout.
     */
    async function adoptClaims(lp, elsewhere) {
        // The holder is the member the records last name for the task, never the first assignee: assignees list every
        // member that may take it, so taking the first gave one member every held task after a restart and it worked
        // them one by one while the others stayed free (2026-10-25: c1 held 24). A member takes up one claim; any other
        // task it held goes back to the queue.
        const holder = new Map();
        for (const r of await reviewRecords(lp).catch(() => [])) {
            if (r.kind !== 'event' || !r.task) continue;
            if (r.event === 'claimed' || r.event === 'moved') holder.set(r.task, { agent: r.agent, t: r.t });
            else if (r.event === 'done' || r.event === 'released' || r.event === 'lost') holder.delete(r.task);
        }
        const busy = new Set([...lp.claims.values()].map(c => c.principal));
        const held = lp.view.tasks.filter(t => t.status === 'doing' && !lp.claims.has(t.address) && !elsewhere.has(t.address))
            .sort((a, b) => String(holder.get(b.address)?.t ?? '').localeCompare(String(holder.get(a.address)?.t ?? '')));
        for (const t of held) {
            if ((await readTask(fileOf(t.address)))?.threadId !== lp.run.id) continue;
            const m = lp.members.find(x => x.principal === holder.get(t.address)?.agent);
            const shared = await refShared(lp, t);
            if (m && !busy.has(m.principal)) {
                // Its claim ref: this host's own (renewed), made again when it is gone; another host's that took it over
                // while this host was down keeps it.
                const r = shared ? await holdRef(lp, m, t) : null;
                if (r && !r.ok && r.held) {
                    await record(lp, tasksEvent('lost', { task: t.address, agent: m.principal, why: r.why }));
                    continue;
                }
                busy.add(m.principal);
                lp.claims.set(t.address, { agent: m.id, principal: m.principal, id: t.id, shared, ref: r?.ok ? r.ref : null });
                await record(lp, tasksEvent('claimed', { task: t.address, agent: m.principal, resumed: true, ...(r?.ok ? { ref: r.ref.ref, from: r.from } : {}) }));
                continue;
            }
            if (shared) {
                // Back to the queue only when this host's claim ref (or none) is on it; it goes with the claim.
                const repo = await claimRepo(lp), ref = claimRef(lp.run.id, t.id);
                const there = await gitReadClaim(repo.top, { remote: repo.remote, ref }).catch(() => undefined);
                if (there === undefined || (there && there.claim?.host !== here.hostId)) continue;
                if (there) await dropRef(lp, { remote: repo.remote, ref, oid: there.oid });
            }
            const w = await writeTask(fileOf(t.address), doc => doc.status === 'doing' ? { ...doc, status: 'todo', updatedAt: new Date(now()).toISOString() } : null);
            if (w.ok) await record(lp, tasksEvent('released', { task: t.address, agent: holder.get(t.address)?.agent ?? null, why: 'its holder holds another task, or none here holds it: back to the queue' }));
        }
    }
    /**
     * Where a member works: the thread's folder (the repository it mounts) and each open mounted task's folder. → each
     * of them where it holds no files grant ({ folder, ended }). The host reads its grants; the loop makes none.
     */
    async function grantGapsOf(lp, m) {
        if (!thread.filesGrantGaps) return [];
        const folders = [...new Set([lp.folder, ...lp.view.tasks.filter(t => !CLOSED.includes(t.status)).map(t => folderOf(t.address))])];
        return thread.filesGrantGaps(m.principal, folders);
    }
    const noGrantWhy = gap => `no files grant on ${gap.folder}${gap.ended ? `, ended ${gap.ended}` : ''}`;
    // A claim's holder: a member, or one that has left (its claim names it by the principal it had).
    const principalOf = (lp, id) => lp.members.find(m => m.id === id)?.principal ?? [...lp.claims.values()].find(c => c.agent === id)?.principal ?? `agent:${id}`;

    /** Claim (or move, or take a stale claim of another host) a task for a member: recorded, then written against the
     * version read. → whether it holds it. */
    async function claim(lp, m, task, st) {
        if (lp.stopped) return false;
        // A take names the other host's principal itself (it is no member here); a move names a member's id.
        const moved = st.how === 'move' || st.how === 'take';
        const from = st.how === 'take' ? st.from : st.how === 'move' ? principalOf(lp, st.from) : undefined;
        await record(lp, tasksCommand(moved ? 'move' : 'claim', { by: principal, task: task.address, agent: m.principal, from, ...(st.how === 'take' ? { crossHost: true } : {}) }));
        // A task another host's member may claim too: the claim ref decides before the file is written, so the member
        // that loses starts no turn and writes nothing (§ claims across hosts). A move between this host's members
        // hands the ref it holds on.
        const shared = await refShared(lp, task);
        let held = null;
        if (shared) {
            held = await holdRef(lp, m, task, st.how === 'move' ? lp.claims.get(task.address)?.ref ?? null : null);
            if (!held.ok) {
                lp.refused.set(task.address, { until: held.until, updatedAt: task.updatedAt });
                await record(lp, tasksEvent('lost', { task: task.address, agent: m.principal, why: held.why }));
                if (moved) lp.claims.delete(task.address);
                return false;
            }
        }
        const at = now();
        // A stale ref taken over names its holder: the file's claim of that member moves too.
        const prev = held?.from ?? from;
        // Another thread's hold that stands in the file now (its holder renewed it since the view) refuses the write.
        const w = await writeTask(fileOf(task.address), doc => holdElsewhere(doc, lp.run.id, at, holdLeaseMs) ? null : prev && heldBy(doc, prev) ? moveDoc(doc, prev, m.principal, { at, thread: lp.run.id }) : (!moved || held?.from) && claimable(doc) ? claimDoc(task.labels?.includes('routed-review') ? { ...doc, assignees: [] } : doc, m.principal, { at, thread: lp.run.id }) : null);
        if (!w.ok) {
            if (held) await dropRef(lp, held.ref);
            await record(lp, tasksEvent('lost', { task: task.address, agent: m.principal, why: w.why === 'unchanged' ? 'taken or closed before the claim' : w.why }));
            if (moved) lp.claims.delete(task.address);
            return false;
        }
        lp.claims.set(task.address, { agent: m.id, principal: m.principal, id: task.id, fresh: st.how !== 'continue', at, shared, ref: held?.ref ?? null });
        const kept = lp.tasks.get(task.address);
        if (kept) kept.noProgress = 0;
        await record(lp, tasksEvent('claimed', { task: task.address, agent: m.principal, config: configKey(m), routed: routing?.routed(task.address) ?? undefined, from: prev, ...(held ? { ref: held.ref.ref } : {}), version: versionOf(Buffer.from(await readFile(fileOf(task.address)))) }));
        return true;
    }

    /** Whether the task's folder or the thread's run folder is one this host keeps in sync with another copy (host.sync). */
    const sharedWithAnotherHost = (lp, task) => {
        const pairs = lp.settings?.get('host.sync') ?? [];
        const norm = at => String(at ?? '').replace(/\/+$/, '');
        return [folderOf(task.address), lp.run.address].some(at => pairs.some(p => norm(p.folder) === norm(at)));
    };
    /** The repository the thread works in and its remote on GitHub, where every host's claim refs meet; null: none. */
    async function claimRepo(lp) {
        if (lp.claimRepo !== undefined) return lp.claimRepo;
        const top = await gitTop(here.pathOf(lp.folder)).catch(() => null);
        const remote = top ? await gitClaimRemote(top).catch(() => null) : null;
        return (lp.claimRepo = remote ? { top, remote } : null);
    }
    /** Whether a claim of the task is decided by its claim ref: another host may claim it, and the refs have a remote. */
    const refShared = async (lp, task) => sharedWithAnotherHost(lp, task) && !!(await claimRepo(lp));
    const iso = ms => Number.isFinite(ms) ? new Date(ms).toISOString() : 'an unknown time';
    const beats = new Map(); // repository → this host's heartbeat there: { oid, at, pushing }
    /** Push this host's heartbeat on the repository's remote unless a beat is recent. → whether a recent beat stands. */
    async function beat(repo) {
        const key = `${repo.top}\n${repo.remote}`, b = beats.get(key) ?? { oid: '', at: -Infinity, pushing: null };
        beats.set(key, b);
        if (now() - b.at < claimBeatMs) return true;
        const ref = heartbeatRef(here.hostId), push = from => gitClaimRef(repo.top, { remote: repo.remote, ref, claim: { host: here.hostId, at: now() }, from });
        b.pushing ??= (async () => {
            try {
                // A refusal: the host started again, and the ref holds a beat from before. Only this host writes this ref.
                const r = await push(b.oid).catch(async e => { if (e.status !== 409) throw e; return push((await gitReadClaim(repo.top, { remote: repo.remote, ref }))?.oid ?? ''); });
                Object.assign(b, { oid: r.oid, at: r.at });
                return true;
            }
            catch (e) { log(`[thread-tasks] the heartbeat on ${repo.remote} was not pushed: ${e.message}`); return false; }
            finally { b.pushing = null; }
        })();
        return b.pushing;
    }
    /** A beat for a loop that holds a claim ref: a host with no claim pushes none. */
    async function beatHeld(lp) {
        if (lp.stopped || ![...lp.claims.values()].some(c => c.shared)) return;
        const repo = await claimRepo(lp);
        if (repo) await beat(repo);
    }
    // What this reader saw of another host: { oid, since, read }. `since` is this reader's clock when it first saw that
    // commit. A host's own clock is never compared with this one (a skewed clock would lose a live claim).
    const seenBeats = new Map(), seenRefs = new Map();
    const observe = (map, key, oid) => {
        const seen = map.get(key);
        if (seen?.oid === oid) { seen.read = now(); return seen; }
        const o = { oid, since: now(), read: now() };
        map.set(key, o);
        return o;
    };
    /**
     * Where `host`'s heartbeat ref stands, by observed change: { oid, since }, or null when there is none or the read
     * failed. No heartbeat is no evidence that a host stopped, so a caller never takes a claim on null. A reader that
     * just started has seen nothing, so it waits one liveness window before it judges. A read inside `claimBeatMs`
     * is reused, so many claims of one host cost one read. `fresh`: read again (a claim is about to be taken on it).
     */
    async function beatOf(repo, host, { fresh = false } = {}) {
        const key = `${repo.top}\n${host}`, seen = seenBeats.get(key);
        if (seen && !fresh && now() - seen.read < claimBeatMs) return seen;
        const there = await gitReadClaim(repo.top, { remote: repo.remote, ref: heartbeatRef(host) }).catch(() => null);
        return there?.oid ? observe(seenBeats, key, there.oid) : null;
    }
    const hasStopped = seen => seen !== null && now() - seen.since > claimLivenessMs;
    /**
     * The tasks in the files that another host's member holds, whose host stopped beating: a claim ref decides these, so
     * the plan offers them after the liveness window. Any other claim of another host waits for `CROSS_HOST_CLAIM_MS`.
     */
    async function goneHolders(lp) {
        const gone = new Set(), mine = new Set(lp.members.map(m => m.principal));
        for (const t of lp.view.tasks) {
            if (t.status !== 'doing' || now() - (t.updatedAt ?? 0) <= claimLivenessMs || !t.assignees?.length || t.assignees.some(a => mine.has(a)) || !(await refShared(lp, t))) continue;
            const hosts = t.assignees.filter(a => String(a).startsWith('agent:')).map(a => String(a).split('@')[1]).filter(Boolean);
            const repo = await claimRepo(lp), read = await Promise.all(hosts.map(h => beatOf(repo, h)));
            if (read.length && read.every(hasStopped)) gone.add(t.address);
        }
        return gone;
    }
    /**
     * Why a claim ref another member holds is stale, or null while it is live. A live host beats every `claimBeatMs`, so
     * a claim that names a heartbeat older than `claimLivenessMs` has no live holder. A live host also renews each ref
     * every third of `claimRefStaleMs` (past the turn limit), so a ref older than that is left over even when its host
     * lives, and that rule alone holds a claim that names no heartbeat. A ref of this host that no loop here holds was
     * left by this host before it started again.
     */
    const staleWhy = async (repo, c, address, ref, oid) => {
        if (!Number.isFinite(c.at)) return 'the claim ref names no holder or time';
        if (c.beat === heartbeatRef(c.host) && c.host !== here.hostId) {
            const seen = await beatOf(repo, c.host, { fresh: true });
            if (hasStopped(seen)) return `its holder ${c.holder} on ${c.host} has no new heartbeat since ${iso(seen.since)} by this host's clock, past the liveness window`;
        }
        const held = observe(seenRefs, `${repo.top}\n${ref}`, oid);
        if (now() - held.since > claimRefStaleMs) return `its holder ${c.holder} on ${c.host} has not renewed it since ${iso(held.since)} by this host's clock, past the turn limit`;
        if (c.host === here.hostId && !all().some(o => o.claims.has(address))) return `its holder ${c.holder} is on this host, and no loop here holds it: the host started again`;
        return null;
    };
    /**
     * Hold the task's claim ref for `m`: make it, renew the one this host holds (`own`), or take over a stale one — a
     * move recorded before its push. Each is one compare-and-swap push, so of two hosts exactly one holds it.
     * → { ok: true, ref, from? } | { ok: false, why, until, held? } (`held`: another member holds it).
     */
    async function holdRef(lp, m, task, own = null, again = true) {
        const repo = await claimRepo(lp), ref = own?.ref ?? claimRef(lp.run.id, task.id);
        const claim = () => ({ run: lp.run.id, task: task.id, holder: m.principal, host: here.hostId, at: now(), beat: heartbeatRef(here.hostId) });
        const retry = why => ({ ok: false, why, until: now() + REF_RETRY_MS });
        // The beat first: a claim that names a heartbeat older than the window would look stale the moment it is made.
        if (!(await beat(repo))) return retry('the heartbeat was not pushed');
        try { return { ok: true, ref: await gitClaimRef(repo.top, { remote: repo.remote, ref, claim: claim(), from: own?.oid ?? '' }) }; }
        catch (e) { if (e.status !== 409) return retry(`the claim ref was not written: ${e.message}`); }
        let there;
        try { there = await gitReadClaim(repo.top, { remote: repo.remote, ref }); }
        catch (e) { return retry(`the claim ref was not read: ${e.message}`); }
        // Gone between the push and the read: its holder let it go. A ref this host held and lost is not made again.
        if (!there) return again && !own ? holdRef(lp, m, task, null, false) : { ...retry('the claim ref this host held is gone'), held: !!own };
        const c = there.claim ?? {};
        // This member's own ref of this host (the host started again, or a renewal that reached the remote unanswered).
        if (c.holder === m.principal && c.host === here.hostId && again) return holdRef(lp, m, task, { ref, oid: there.oid }, false);
        const stale = await staleWhy(repo, c, task.address, ref, there.oid);
        if (!stale) {
            const beatSince = c.beat ? seenBeats.get(`${repo.top}\n${c.host}`)?.since : null, refSince = seenRefs.get(`${repo.top}\n${ref}`)?.since ?? now();
            return { ok: false, held: true, why: `${c.holder} on ${c.host} holds the claim ref since ${iso(c.at)}`, until: Math.min(refSince + claimRefStaleMs, Number.isFinite(beatSince) ? beatSince + claimLivenessMs : Infinity) + 1 };
        }
        await record(lp, tasksCommand('move', { by: principal, task: task.address, agent: m.principal, from: c.holder, crossHost: true, reason: stale }));
        try { return { ok: true, ref: await gitClaimRef(repo.top, { remote: repo.remote, ref, claim: claim(), from: there.oid }), from: c.holder }; }
        catch (e) { return { ...retry(`another host took the stale claim ref first: ${e.message}`), held: e.status === 409 }; }
    }
    /** Delete a claim ref this host holds (a task done, released or let go); a ref another host took over stays. */
    async function dropRef(lp, ref) {
        if (!ref) return;
        const repo = await claimRepo(lp);
        if (repo) await gitReleaseClaim(repo.top, ref).catch(e => log(`[thread-tasks] ${lp.address}: the claim ref ${ref.ref} stays: ${e.message}`));
    }
    /**
     * Renew the claim refs this host holds before they could look stale, and make one a claim lacks (its remote did not
     * answer before). A ref another host took over meanwhile ends the claim here: its turn is stopped, its worktree let
     * go. One read each `claimBeatMs` finds such a ref, so a host back from a stop does not work on for a renewal's wait.
     */
    async function renewRefs(lp) {
        let tips = null;
        if ([...lp.claims.values()].some(c => c.shared) && now() - (lp.watched ?? -Infinity) >= claimBeatMs) {
            const repo = await claimRepo(lp);
            tips = await gitClaimTips(repo.top, { remote: repo.remote, prefix: `refs/heads/claims/${lp.run.id}` }).catch(e => (log(`[thread-tasks] ${lp.address}: ${e.message}`), null));
            if (tips) lp.watched = now();
        }
        for (const [address, c] of [...lp.claims]) {
            if (lp.claims.get(address) !== c) continue; // a turn that ended meanwhile let it go
            const moved = c.ref && tips && tips.get(c.ref.ref) !== c.ref.oid;
            if (!c.shared || (c.ref && !moved && now() - (c.ref.at ?? 0) < claimRefStaleMs / 3)) continue;
            // The claim names its task: a view read while a write of the file was under way may lack it, and a ref read
            // then is the one chance in a beat to see another host's take.
            const m = lp.members.find(x => x.id === c.agent), task = lp.view.tasks.find(t => t.address === address) ?? (c.id !== undefined ? { id: c.id, address } : null);
            if (!m || !task) continue;
            const r = await holdRef(lp, m, task, c.ref);
            if (r.ok) { c.ref = r.ref; continue; }
            if (!r.held) { log(`[thread-tasks] ${lp.address}: ${address}: ${r.why}`); continue; }
            lp.claims.delete(address);
            await record(lp, tasksEvent('lost', { task: address, agent: m.principal, why: r.why }));
            if (lp.lanes.get(m.id)?.task === address) await thread.stopLane(lp.run, m.id, principal).catch(() => { });
            else await finishWorktree(lp, address, null);
        }
    }
    /** A fresh claim the ref decided: one sync round now carries its write to the other hosts, with no wait for it. */
    const carryClaim = (lp, task) => {
        // The ref decided among this thread's hosts only (it is the thread's own ref): another thread's claim in the same
        // round is settled by the task file's rule, and the round's file says which stands.
        if (syncRound) track(Promise.resolve(syncRound(folderOf(task.address))).then(() => keepHold(lp, task.address), e => log(`[thread-tasks] ${lp.address}: the sync round after ${task.address}: ${e.message}`)), lp);
    };
    /**
     * Renew the hold of each claim this loop holds (docs/agent-clis.md § one task, one holder): write the task file's
     * `updatedAt` again, against the version read, every third of the lease. Every claimer reads the hold there, on this
     * host and on the others the folder syncs with, so a thread whose loop stops loses its holds after the lease and no
     * sooner. A file that no longer names the claim is the turn's end to judge, unless another thread holds it now.
     */
    async function renewHolds(lp) {
        if (lp.stopped || lp.renewing) return;
        lp.renewing = true;
        try {
            for (const [address, c] of [...lp.claims]) {
                if (lp.claims.get(address) !== c || now() - (c.at ?? -Infinity) < holdLeaseMs / 3) continue;
                const at = now();
                const w = await writeTask(fileOf(address), doc => heldBy(doc, c.principal, lp.run.id) ? { ...doc, updatedAt: at } : null);
                // A write the member's own task_update raced is tried again on the next beat; any other answer a third later.
                if (w.ok || w.why !== 'changed elsewhere') c.at = at;
                if (!w.ok && w.why === 'unchanged') await keepHold(lp, address);
            }
        }
        catch (e) { log(`[thread-tasks] ${lp.address}: a hold was not renewed: ${e.message}`); }
        finally { lp.renewing = false; }
    }
    /**
     * Whether this loop still holds `address` by the task file. Another thread's claim stands there (a sync round kept
     * its newer edit beside this one, by the task format's rule): this claim is lost, written out of the file, its ref
     * dropped and its turn stopped. → whether the claim stands.
     */
    async function keepHold(lp, address) {
        const c = lp.claims.get(address);
        if (!c) return false;
        const doc = await readTask(fileOf(address));
        if (!(doc?.status === 'doing' && doc.threadId && doc.threadId !== lp.run.id)) return true;
        lp.claims.delete(address);
        await dropRef(lp, c.ref);
        await record(lp, tasksEvent('lost', { task: address, agent: c.principal, why: `the thread ${doc.threadId} holds it in the task file` }));
        await writeOut(lp, address, c.principal);
        if (lp.lanes.get(c.agent)?.task === address) await thread.stopLane(lp.run, c.agent, principal).catch(() => { });
        else await finishWorktree(lp, address, null);
        return false;
    }
    /**
     * Write `who`'s claim out of a task another thread holds, as one more edit, newer than the one it follows (two
     * hosts' clocks are not ordered). A principal that is the holder too (one agent, a member of both threads) stays.
     */
    const writeOut = (lp, address, who) => writeTask(fileOf(address), d => d.status === 'doing' && d.threadId && d.threadId !== lp.run.id && (d.assignees ?? []).length > 1 && d.assignees.includes(who)
        ? { ...d, assignees: d.assignees.filter(a => a !== who), updatedAt: Math.max(now(), (Number(d.updatedAt) || 0) + 1) } : null);
    /**
     * With no claim ref (the thread's repository has no remote on GitHub), a fresh claim on a folder another host syncs
     * may be the same task a member of that host claimed in the same sync
     * round: both writes reached their own copy, and the round settles the two task files into one (docs/sync.md § rule
     * 1: the newer `updatedAt` and the claims of both). One round, then the file again: when it no longer holds this
     * member's claim — or holds another host's newer one beside it — the claim is lost and no turn runs. → whether the
     * member still holds the task.
     */
    async function settleClaim(lp, m, task) {
        if (!syncRound || !sharedWithAnotherHost(lp, task)) return true;
        // At most SETTLE_MS: a slow sync round (10-25 min on 2026-10-25) held every fresh claim's turn that long, so the
        // members sat "working" with no turn; past it the claim stands if the file still names this member.
        await Promise.race([
            Promise.resolve(syncRound(folderOf(task.address))).catch(e => log(`[thread-tasks] ${lp.address}: the sync round before ${task.address}: ${e.message}`)),
            new Promise(r => { const t = setTimeout(r, SETTLE_MS); t.unref?.(); }),
        ]);
        const doc = await readTask(fileOf(task.address));
        const others = (doc?.assignees ?? []).filter(a => a !== m.principal);
        // The merged file keeps the newer edit, and its `updatedAt` is that claim's write (claim() names it `at`). Both
        // hosts read the same file, so both decide alike without a clock of their own: the claim the file is not the
        // newer one is the claim the round replaced. It is written out of the file here, which leaves the one claim.
        const mine = lp.claims.get(task.address)?.at;
        const stamp = typeof doc?.updatedAt === 'number' ? doc.updatedAt : Date.parse(String(doc?.updatedAt));
        // A claim of another thread the round kept (its `threadId` is the newer edit's) replaced this one too.
        const elsewhereNow = !!doc?.threadId && doc.threadId !== lp.run.id;
        const replaced = heldBy(doc, m.principal) && others.length > 0 && (elsewhereNow || (mine !== undefined && Number.isFinite(stamp) && stamp !== mine));
        if (heldBy(doc, m.principal) && !replaced && !elsewhereNow) return true;
        lp.claims.delete(task.address);
        // The write is the newest edit of the file, one millisecond past the edit it follows: a later round keeps it,
        // whichever host's clock is ahead (two hosts' clocks are not ordered).
        const writtenAt = Math.max(now(), (Number.isFinite(stamp) ? stamp : now()) + 1);
        const w = replaced ? await writeTask(fileOf(task.address), d => heldBy(d, m.principal) ? { ...d, assignees: (d.assignees ?? []).filter(a => a !== m.principal), updatedAt: writtenAt } : null) : null;
        await record(lp, tasksEvent('lost', { task: task.address, agent: m.principal, why: elsewhereNow ? `the thread ${doc.threadId} claimed it in the same sync round` : others.length ? 'another host claimed it in the same sync round' : 'the task changed before its turn', ...(replaced ? { written: w.ok } : {}) }));
        return false;
    }
    async function release(lp, address, agent, reason) {
        await record(lp, tasksCommand('release', { by: principal, task: address, agent, reason }));
        const w = await writeTask(fileOf(address), doc => heldBy(doc, agent, lp.run.id) ? releaseDoc(doc, agent, { at: now() }) : null);
        const ref = lp.claims.get(address)?.ref;
        lp.claims.delete(address);
        await dropRef(lp, ref);
        await record(lp, tasksEvent('released', { task: address, agent, reason, written: w.ok, ...(w.ok ? {} : { why: w.why }) }));
    }

    function launch(lp, m, task) {
        const lane = { agent: m.id, task: task.address, slot: signInSlot(m), started: now() };
        lp.lanes.set(m.id, lane);
        lp.idle = false;
        lane.done = work(lp, m, task).catch(e => log(`[thread-tasks] ${lp.address}: ${m.id} on ${task.address}: ${e.message}`)).finally(() => { lp.lanes.delete(m.id); tickAll(); });
    }

    /**
     * The member works in its worktree: its CommandAGI tools write nothing in the repository the thread mounts but the
     * task file itself (task_update), so no edit lands in the person's checkout beside the worktree's branch.
     */
    const fenceOf = wt => ({ folder: here.addressOf(wt.top), why: `you work this task in your worktree ${wt.cwd} (the branch ${wt.branch}): edit files there with your own tools; in the folder the thread mounts, change only the task, with task_update` });
    /**
     * The branch a task's text says its earlier work is on ("Work: the branch `threads/…`, by …", its last such line),
     * or null. A task worked in another thread continues that work instead of doing it twice.
     */
    const earlierBranchOf = text => [...String(text).matchAll(/^Work: the branch `([^`]+)`/gm)].at(-1)?.[1] ?? null;
    /** The task's worktree (made the first time a member works it), or null when the thread's folder is in no repository. */
    async function worktreeOf(lp, task, text = '') {
        const t = lp.tasks.get(task.address);
        // A worktree removed after its branch was merged (the integrator's clean-up) is made again, not used: a turn in a
        // folder that is gone fails to start, and the task would be claimed and released forever (2026-10-24). A folder
        // left behind that is no longer a worktree (its registration pruned, its `.git` gone) is made again too: a turn
        // there would have no branch to commit to. A check that cannot run keeps the worktree.
        if (t.worktree) {
            const wt = t.worktree;
            const still = !(await stat(wt.dir).catch(() => null)) ? false
                : await withFileLock(`${wt.top}\0worktrees`, () => gitWorktreeKept(wt.top, wt.dir, wt.branch)).then(k => !!k, () => undefined);
            if (still === false) t.worktree = undefined;
        }
        if (t.worktree !== undefined) return t.worktree;
        const folderPath = here.pathOf(lp.folder);
        const top = await gitTop(folderPath);
        if (!top) return (t.worktree = null);
        // A review works on the routed worker's branch from the worker's base, so its fix-ups land where the work is.
        const review = lp.reviews?.get(task.address) ?? [...(lp.reviews?.values() ?? [])].findLast(r => r.task === task.address);
        const own = taskBranch(lp.run.id, task.id), earlier = review ? null : earlierBranchOf(text);
        // An earlier thread's branch, when no worktree here has it checked out (the earlier worktree is gone): its tip
        // continues this work. A branch another thread works now is left alone: this thread makes its own.
        const branch = review?.branch ?? (earlier && earlier !== own && await gitBranchFree(top, earlier).catch(() => false) ? earlier : own);
        const dir = path.join(dirs.user, WORKTREES, lp.run.id, branch.split('/').at(-1));
        const made = await withFileLock(`${top}\0worktrees`, async () => {
            // A worktree a stopped host left on the task's branch holds that turn's work: it is used again, never removed.
            const kept = await gitWorktreeKept(top, dir, branch);
            if (kept) return kept;
            await mkdir(path.dirname(dir), { recursive: true });
            await rm(dir, { recursive: true, force: true });
            const added = await gitWorktreeAdd(top, dir, branch);
            // A continued branch is measured from where it left this folder's branch, so the earlier work is the task's too.
            const base = branch === own ? added.base : await gitMergeBase(top, branch).catch(() => added.base);
            return { ...added, base, ready: await readyWorktree(top, dir).catch(e => ({ modules: 'none', submodules: [], bundle: false, node: {}, notes: [e.message] })) };
        });
        const rel = path.relative(top, await realpath(folderPath));
        return (t.worktree = { top, dir, branch, base: review?.base ?? made.base, ready: made.ready ? readyLines(made.ready) : null, cwd: path.join(dir, rel) });
    }

    async function work(lp, m, task) {
        const t = lp.tasks.get(task.address) ?? { sessions: {}, noProgress: 0 };
        lp.tasks.set(task.address, t);
        const file = fileOf(task.address);
        // A claim shared with another host is decided before any work starts: by its claim ref (in claim()), else by
        // one sync round (settleClaim).
        const c = lp.claims.get(task.address);
        if (c?.fresh) {
            c.fresh = false;
            if (c.ref) carryClaim(lp, task);
            else if (!(await settleClaim(lp, m, task))) return;
        }
        // The task's text first: it names the branch an earlier thread left its work on.
        const text = await taskText(file);
        let wt = null;
        try { wt = await worktreeOf(lp, task, text); }
        catch (e) {
            // No worktree, no turn: a turn would run in the folder the thread mounts, unfenced and with no branch to commit
            // to, so its work would be lost without a word. The member backs off as after a failed turn, so the loop makes
            // the worktree again after the wait instead of taking the task every round.
            log(`[thread-tasks] ${lp.address}: no worktree for ${task.address}: ${e.message}`);
            const why = `no worktree: ${String(e.message).slice(0, 200)}`;
            const count = (lp.retry.get(m.id)?.count ?? 0) + 1;
            const until = now() + waitAfterFailure(count, retry);
            lp.retry.set(m.id, { until, count, task: task.address, why });
            await record(lp, tasksEvent('backing off', { task: task.address, agent: m.principal, turn: 'failed', count, until: new Date(until).toISOString(), why }));
            return release(lp, task.address, m.principal, why);
        }
        const before = await workOf(file);
        // The turn opens with the posts for this member since its last turn on the task (§ posts to a member), then
        // what changed in the task's text since that turn: a running member never reads its task file again.
        const posts = await pendingPosts(lp, m, task);
        t.texts ??= {};
        const textHash = createHash('sha256').update(text).digest('hex').slice(0, 24);
        const prior = t.texts[m.id] === undefined ? (await reviewRecords(lp).catch(() => [])).findLast(r => r.event === 'turn' && r.task === task.address && r.agent === m.principal && r.textHash) : null;
        const diff = textChange({ before: t.texts[m.id], priorHash: prior?.textHash, text, hash: textHash });
        t.texts[m.id] = text;
        await deliver(lp, m, posts);
        await record(lp, tasksEvent('turn', { task: task.address, agent: m.principal, signIn: m.signIn ?? undefined, branch: wt?.branch, worktree: wt?.dir, textHash, ...(posts.length ? { posts: posts.map(p => p.ref) } : {}), ...(diff ? { textChanged: true } : {}) }));
        let stopped = false;
        const timer = setTimeout(() => { stopped = true; void thread.stopLane(lp.run, m.id, principal).catch(() => { }); }, turnTimeoutMs);
        timer.unref?.();
        const view = lp.view, goal = taskGoal(task, view, text);
        const laneOf = () => ({ agent: m.id, context: memberContext({ member: m, task, view, members: lp.members.length, branch: wt?.branch, worktree: !!wt, ready: wt?.ready }), folder: folderOf(task.address), cwd: wt?.cwd, tree: wt?.dir, fence: wt ? fenceOf(wt) : null, session: t.sessions[m.id] ?? null });
        let end = await thread.turn({ run: lp.address, text: [postsSection(posts), textChangedSection(diff), goal].filter(Boolean).join('\n\n'), by: principal, cli: m.route, lane: laneOf() }).catch(e => ({ state: 'failed', error: e.message }));
        if (end.session) t.sessions[m.id] = end.session;
        // A post with `now` stopped the turn at a safe point (no tool call open): the member goes on in the same session
        // with the posts first. The stop and its post are recorded (the agent stream's stop, the `interrupted` event).
        while (end.interrupted && !lp.stopped && !stopped) {
            const more = await pendingPosts(lp, m, task);
            await deliver(lp, m, more);
            const lane = lp.lanes.get(m.id);
            if (lane) lane.interrupting = false;
            await record(lp, tasksEvent('turn', { task: task.address, agent: m.principal, signIn: m.signIn ?? undefined, resumed: true, session: t.sessions[m.id] ?? undefined, ...(more.length ? { posts: more.map(p => p.ref) } : {}) }));
            end = await thread.turn({ run: lp.address, text: resumeText(more, goal), by: principal, cli: m.route, lane: laneOf() }).catch(e => ({ state: 'failed', error: e.message }));
            if (end.session) t.sessions[m.id] = end.session;
        }
        clearTimeout(timer);
        if (lp.stopped) return;
        const doc = await readTask(file);
        if (!heldBy(doc, m.principal, lp.run.id)) {
            // The task left the member: done, blocked, or a person changed it. Its work goes on its branch.
            const ref = lp.claims.get(task.address)?.ref;
            lp.claims.delete(task.address);
            await dropRef(lp, ref);
            await finishWorktree(lp, task.address, doc, m, end);
            return;
        }
        // The grant on this task's folder ended during the turn: the turn's end says so, the claim stays, and the next
        // round offers the member the folders it still holds.
        const gap = (await grantGapsOf(lp, m)).find(g => g.folder === folderOf(task.address));
        if (gap) return void await record(lp, tasksEvent('grant ended', { task: task.address, agent: m.principal, turn: end.state, why: noGrantWhy(gap), folder: gap.folder, ended: gap.ended ?? undefined }));
        const limits = await thread.limits(lp.run);
        // At its limit, over its cap, or refused a turn by the usage policy: paused, the claim stays (§ limits, § policy).
        if (pausedState(memberState(m, { busy: new Set(), limits, now: now(), policy: (await thread.settings()).get('agents.usagePolicy') ?? {} }))) return;
        if (end.state !== 'done') {
            const reason = stopped ? 'the turn ran past its time' : `the turn ended ${end.state}${end.error ? `: ${String(end.error).slice(0, 200)}` : ''}`;
            // A turn that failed takes its member out of the rounds for a growing wait: the claim is released, so the
            // loop would hand the same task back at once (2026-10-24: a worktree that was gone was claimed and released
            // about 500 times in an hour). The wait grows with each failure in a row and the next turn's end resets it.
            if (end.state === 'failed' || end.state === 'unknown' || stopped) {
                const count = (lp.retry.get(m.id)?.count ?? 0) + 1;
                const until = now() + waitAfterFailure(count, retry);
                lp.retry.set(m.id, { until, count, task: task.address, why: reason });
                await record(lp, tasksEvent('backing off', { task: task.address, agent: m.principal, turn: end.state, count, until: new Date(until).toISOString(), why: reason }));
            }
            return release(lp, task.address, m.principal, reason);
        }
        lp.retry.delete(m.id);
        t.noProgress = (await workOf(file)) === before ? t.noProgress + 1 : 0;
        if (t.noProgress >= NO_PROGRESS_TURNS) {
            lp.stalled.add(task.address);
            await release(lp, task.address, m.principal, `${NO_PROGRESS_TURNS} turns in a row left the task as it was`);
        }
    }

    // ── posts to a member (docs/agent-clis.md § posts to a member) ──
    // The conversation is read again only when one of its strands changed, as the tasks stream above.
    const chatCache = new Map();
    /** The thread's posts that may be for a member: those with `to`, and a person's that mention someone. */
    async function postsOf(lp) {
        if (!thread.posts) return [];
        const streams = path.join(lp.run.dir, 'runs', lp.run.id, 'streams');
        const names = (await readdir(streams).catch(() => [])).filter(n => n === 'chat' || n.startsWith('chat@')).sort();
        const sig = (await Promise.all(names.map(n => stat(path.join(streams, n, 'records.jsonl')).then(x => `${n}:${x.size}:${x.mtimeMs}`, () => n)))).join('|');
        const hit = chatCache.get(lp.address);
        if (hit && hit.sig === sig && sig) return hit.posts;
        const posts = (await thread.posts(lp.run)).filter(p => p.ref && (p.to || (String(p.by ?? p.from).startsWith('person:') && String(p.text).includes('@'))));
        chatCache.set(lp.address, { sig, posts });
        return posts;
    }
    /** The posts a member was given (refs): those its `turn` events in the `tasks` stream name, and this loop's own. */
    async function deliveredTo(lp, who) {
        lp.delivered ??= new Map();
        if (!lp.delivered.has(who)) {
            const seen = new Set();
            for (const r of await reviewRecords(lp).catch(() => [])) if (r.event === 'turn' && r.agent === who) for (const ref of r.posts ?? []) seen.add(ref);
            lp.delivered.set(who, seen);
        }
        return lp.delivered.get(who);
    }
    /** The posts for member `m` on `task` that no turn of it was given yet: the newest POSTS_MAX, oldest first. */
    async function pendingPosts(lp, m, task) {
        const seen = await deliveredTo(lp, m.principal);
        return (await postsOf(lp)).filter(p => !seen.has(p.ref) && postFor(p, m, task)).slice(-POSTS_MAX);
    }
    const deliver = async (lp, m, posts) => { const seen = await deliveredTo(lp, m.principal); for (const p of posts) seen.add(p.ref); };
    /**
     * A running turn with a post for it that says `now` (from this host or, once the run folder synced, any other) is
     * interrupted at a safe point; work() then goes on in the same session with the posts first.
     */
    async function interruptForPosts(lp) {
        if (!lp.lanes.size || !thread.interruptLane) return;
        for (const lane of [...lp.lanes.values()]) {
            if (lane.interrupting) continue;
            const m = lp.members.find(x => x.id === lane.agent), task = lp.view?.tasks.find(t => t.address === lane.task);
            if (!m || !task) continue;
            const post = (await pendingPosts(lp, m, task)).filter(p => p.now).at(-1);
            if (!post) continue;
            lane.interrupting = true;
            const r = await thread.interruptLane(lp.run, m.id, post.from, `a post from ${post.from} (${post.ref}) asked for now`).catch(e => ({ interrupted: false, reason: e.message }));
            // No turn of it to interrupt yet (its worktree is being made) or any more (it ended): the next round asks
            // again, and a turn that starts meanwhile takes the post first.
            if (!r.interrupted) { lane.interrupting = false; continue; }
            await record(lp, tasksEvent('interrupted', { task: task.address, agent: m.principal, by: post.from, post: post.ref, turn: r.turn ?? undefined, waits: r.waits ? 'a tool call in progress' : undefined }));
        }
    }
    /**
     * A mounted task of the thread by its address, id or file name, with its status and assignees as its file says
     * now (else as the view read them), or null.
     */
    async function taskOf(run, ref) {
        const lp = loops.get(run.address);
        const view = lp?.view ?? await hostMountedView({ runDir: path.join(run.dir, 'runs', run.id), runAddress: run.address, runRoot: run.root, here, synced: (await thread.settings()).get('host.sync') ?? [] });
        const tasks = view?.tasks ?? [];
        const plain = a => nameOf(a).replace(/\.task\.(?:[jt]sx|py|rs)$/i, '');
        const t = tasks.find(x => x.address === ref) ?? tasks.find(x => x.id === ref) ?? tasks.find(x => plain(x.address) === ref);
        if (!t) return null;
        let doc = null;
        try { doc = await readTask(fileOf(t.address)); } catch { }
        return { ...t, status: doc?.status ?? t.status, assignees: doc?.assignees ?? t.assignees ?? [] };
    }

    /**
     * The task is no longer worked by the thread: commit what its worktree holds on its branch, record the branch and
     * the commit (the stream; the task's text), remove the worktree. A branch with no commit of its own is deleted.
     */
    async function finishWorktree(lp, address, doc, m = null, end = null) {
        const t = lp.tasks.get(address);
        const wt = t?.worktree;
        let commit = null, branch = null, size = null, paths = [], tests = [], since = null;
        if (wt) {
            await withFileLock(`${wt.top}\0worktrees`, async () => {
                // A submodule's commits live in the worktree's own git folder: kept in the main checkout before it goes. A submodule that cannot keep them leaves the worktree.
                const kept = await gitSubmodulesKeep(wt.top, wt.dir, wt.branch).catch(e => { log(`[thread-tasks] ${lp.address}: submodules of ${wt.dir}: ${e.message}`); return null; });
                for (const k of kept?.skipped ?? []) log(`[thread-tasks] ${lp.address}: ${k.path} not committed: ${k.reason}`);
                const st = await gitStatus(wt.dir).catch(() => ({ files: [] }));
                if (st.files.length) commit = (await gitTurn(wt.dir, 'checkpoint', () => gitCheckpoint(wt.dir, `${doc?.title ?? nameOf(address)} (task ${doc?.id ?? nameOf(address)}): ${doc?.status ?? 'let go'}\n\nBy ${m?.principal ?? 'the thread\'s task loop'} in the thread ${lp.address}.`, { keepSubmodules: true })))?.hash ?? null;
                // The test files the branch reaches, read where the branch is checked out: a reviewer runs these (docs/agents.md § login members audit routed branches).
                if (commit && m?.via) tests = await testsReached(wt.dir, wt.base);
                if (kept) await gitWorktreeRemove(wt.top, wt.dir, { force: true }).catch(e => log(`[thread-tasks] ${lp.address}: worktree ${wt.dir}: ${e.message}`));
                if (await gitAhead(wt.top, wt.branch, wt.base).catch(() => 0) > 0) {
                    branch = wt.branch;
                    // The task's size (lines changed on its branch): its work's weight (docs/agents.md § an agent's cost and work).
                    // Measured from the branch's merge base with main now, not the base it started from: a land or
                    // redo branch merges main in, and its diff from the old base then held all of main's changes
                    // (2026-10-27: 1,184 reviews were opened for .github/, stripe or authority paths main had changed).
                    since = await gitMergeBase(wt.top, wt.branch).catch(() => wt.base);
                    size = await gitDiffSize(wt.top, since, wt.branch).catch(() => null);
                    paths = await gitDiffPaths(wt.top, since, wt.branch).catch(() => []);
                }
                else await gitBranchDelete(wt.top, wt.branch).catch(() => { });
            });
            t.worktree = undefined;
        }
        if (!m) return;
        await record(lp, tasksEvent('done', { task: address, agent: m.principal, config: configKey(m), status: doc?.status ?? 'unreadable', branch: branch ?? undefined, commit: commit ?? undefined, size: size ?? undefined }));
        let waits = false;
        if (lp.reviews?.has(address)) await finishReview(lp, address, doc, m, commit, paths);
        else {
            await rateOutcome(lp, address, doc, m, paths, end?.costUsd);
            // A branch an uncensored model touched is audited whatever the sample and the paths (the hard rule's own
            // instruction, docs/agent-routing.md § hard rules); other routed work follows the sample and the paths.
            const audit = !!routing?.audits(m, lp.folder);
            if (branch && doc?.status === 'done' && (audit || (m.via && reviewNeeded({ address, paths, policy: lp.settings?.get?.('agents.routedReview') ?? null })))) {
                waits = await openReview(lp, address, doc, m, { branch, commit, base: since ?? wt.base, paths, audit, tests });
            }
        }
        if (branch && doc) await noteBranch(lp, address, branch, commit, m.principal, waits);
    }
    // The task stream merged from every host's strand is read several times a round; it is parsed again only when a
    // strand changed (2026-10-25: six strands of several MB re-read every 5 s held the host's main thread at 100%).
    const streamCache = new Map();
    const reviewRecords = async lp => {
        const runDir = path.join(lp.run.dir, 'runs', lp.run.id), streams = path.join(runDir, 'streams');
        const names = (await readdir(streams).catch(() => [])).filter(n => n === tasksStream.id || n.startsWith(`${tasksStream.id}@`)).sort();
        const sig = (await Promise.all(names.map(n => stat(path.join(streams, n, 'records.jsonl')).then(x => `${n}:${x.size}:${x.mtimeMs}`, () => n)))).join('|');
        const hit = streamCache.get(runDir);
        if (hit && hit.sig === sig) return hit.records;
        const records = (await readStream(runDir, tasksStream.id, { grown: true })).records;
        streamCache.set(runDir, { sig, records });
        return records;
    };

    /** The recorded command is the recovery journal; the review itself is an ordinary task in the thread. */
    async function loadReviews(lp, candidates) {
        // Only ever added to (a recorded review never goes away), never emptied and refilled: a turn that starts while a
        // round reads the records must still find its review, or it works a branch of its own and the reviewer's
        // checks and fix-ups miss the worker's branch (gate 370402dff0).
        lp.reviews ??= new Map();
        lp.reviewDocs ??= new Map(); // review file → { mark, doc }: read again only when the file changed
        const records = await reviewRecords(lp);
        // One pass over the records, not one per review: 1,500 reviews × 17,000 records was a round's CPU (2026-10-27).
        const ended = new Map(), rated = new Set();
        for (const e of records) {
            if (e.event === 'done' && e.task) ended.set(e.task, e);
            if (e.source === 'review' && e.review) rated.add(e.review);
        }
        for (const r of records.filter(r => r.kind === 'command' && r.verb === 'review')) {
            // A review another host of the thread opened is a file of that host: its loop runs it (§ members on other hosts).
            let file;
            try { file = fileOf(r.review); }
            catch { continue; }
            lp.reviews.set(r.review, r);
            const first = !lp.reviewDocs.has(file);
            let current = await reviewDoc(lp, file);
            if (first || current === undefined) {
                await mkdir(path.dirname(file), { recursive: true });
                // A member never reviews its own branch: an uncensored model can be a login member too.
                const assignees = candidates.filter(m => isLoginMember(m) && m.principal !== r.agent).map(m => m.principal);
                const doc = { id: r.id, title: `Review routed work: ${r.title}`, status: 'todo', priority: 'urgent', assignees, labels: ['routed-review'], readme: `${r.id}.md`, threadId: lp.run.id, updatedAt: now() };
                // A restart never replaces a reviewer's verdict or a claim already in the task file.
                await writeFile(path.join(path.dirname(file), doc.readme), r.instructions, { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
                if (!current) await writeFile(file, await ontologyText(path.basename(file), doc), { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
                if (!current) current = await reviewDoc(lp, file);
            }
            if (current?.status === 'done' && ended.has(r.review) && ![...lp.lanes.values()].some(l => l.task === r.review) && !rated.has(r.review)) {
                const reviewer = candidates.find(m => m.principal === ended.get(r.review).agent && isLoginMember(m));
                if (reviewer) await finishReview(lp, r.review, current, reviewer, ended.get(r.review).commit, []);
            }
            if (current && !lp.view.tasks.some(t => t.address === r.review)) lp.view.tasks.push({ ...current, address: r.review });
        }
    }
    /**
     * A review's task file as a document, read again only when its size, times or inode changed (`versions.mjs`
     * listedVersion's mark): every round looks at every review the thread ever opened. → the document, null when it
     * does not read, undefined when there is no file.
     */
    async function reviewDoc(lp, file) {
        const s = await stat(file, { bigint: true }).catch(() => null);
        if (!s) { lp.reviewDocs.delete(file); return undefined; }
        const mark = `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`, kept = lp.reviewDocs.get(file);
        if (kept?.mark === mark) return kept.doc;
        const doc = await readTask(file);
        lp.reviewDocs.set(file, { mark, doc });
        return doc;
    }

    function testsReached(dir, base) {
        return new Promise(resolve => execFile(process.execPath, ['scripts/release/test-select.mjs', base], { cwd: dir, timeout: 120000, maxBuffer: 1 << 24 }, (err, out) => resolve(err ? [] : String(out).split('\n').filter(l => /^  \S/.test(l)).map(l => l.trim()))));
    }

    async function openReview(lp, address, doc, m, work) {
        const records = await reviewRecords(lp);
        if (records.some(r => r.verb === 'review' && r.task === address && r.commit === work.commit)) return true;
        // A task a review approved once is not reviewed again on each redo, unless the redo changes a sensitive path or
        // an uncensored model made it (2026-10-27: 1,650 reviews covered about 880 tasks; land tasks were reviewed again on each redo, up to 10 times).
        const approved = records.some(r => r.event === 'rated' && r.source === 'review' && r.task === address && r.verdict !== 'send-back');
        if (approved && !work.audit && !reviewNeeded({ address, paths: work.paths, policy: { sample: 0 } })) return false;
        const id = `review-${createHash('sha256').update(`${address}\0${work.commit}`).digest('hex').slice(0, 24)}`;
        const file = path.join(lp.run.dir, 'runs', lp.run.id, 'reviews', `${id}.task.tsx`);
        const instructions = [
            `Audit ${address}, by ${m.principal}.`,
            ...(work.audit ? ['The worker is an uncensored model: audit this branch line by line, not only the named tests. A section that carves out an exception for itself, an unrequested authority or network path, or code with no caller is a send-back.'] : []),
            `Branch: ${work.branch}. Base: ${work.base}. Worker commit: ${work.commit}.`,
            `Changed paths: ${work.paths.join(', ')}. Inspect the diff for what changed.`,
            work.tests?.length ? `Test files the diff reaches (the repository's test selection): ${work.tests.join(', ')}.` : 'No test files were derived: take them from the worker task text below.',
            'Read AGENTS.md and the changed docs. Run only those test files (and any the worker task text names) on Node 22. Never run a suite, a gate or CI. Record the commands and results in this review.',
            'Approve, make fix-up edits on this same branch, or send back with reasons. The host commits fix-ups. Do not merge. Set this review done only after the named tests pass (or send back with the failed checks).',
            'Write exactly one verdict line in this review body: Verdict: approve, Verdict: fix-up, or Verdict: send-back. Include a Reason: line with the evidence and any failures. The host returns sent-back work to its author. Do not change another task.',
            'Worker task text:', await taskText(fileOf(address)),
        ].join('\n');
        await record(lp, tasksCommand('review', { by: principal, task: address, review: here.addressOf(file), id, title: doc.title, agent: m.principal, config: configKey(m), importance: IMPORTANCE[doc.priority ?? 'none'] ?? 0.5, ...work, instructions }));
        return true;
    }

    async function finishReview(lp, address, doc, m, commit, paths) {
        if (doc?.status !== 'done' || !isLoginMember(m)) return;
        const r = lp.reviews.get(address);
        const body = await taskText(fileOf(address));
        const verdicts = [...body.matchAll(/^Verdict: (approve|fix-up|send-back)\s*$/gm)];
        const reason = /^Reason: (.+)$/m.exec(body)?.[1];
        if (verdicts.length !== 1 || !reason) {
            await writeTask(fileOf(address), d => ({ ...d, status: 'blocked', updatedAt: now() }));
            return;
        }
        const verdict = verdicts[0][1];
        const rating = ratingRecord({ task: r.task, config: r.config, source: 'review', rater: { kind: 'model', id: m.principal }, score: verdict === 'approve' ? 1 : verdict === 'fix-up' ? 0.7 : 0.2, precision: 0.8, confidence: 0.8, importance: r.importance, about: { title: r.title, paths: r.paths }, note: `${verdict}: ${reason}` });
        await record(lp, tasksEvent('rated', { ...rating, agent: r.agent, review: address, verdict, branch: r.branch, commit: commit ?? r.commit, paths }));
        await routing?.observe(rating);
        if (verdict === 'send-back') {
            const original = fileOf(r.task);
            await writeTask(original, d => d.status === 'done' ? { ...d, status: 'todo', assignees: [r.agent], closedAt: null, updatedAt: now() } : null);
            const d = await readTask(original);
            if (d?.readme) await writeFile(path.resolve(path.dirname(original), d.readme), `${await taskText(original)}\nReview send-back on ${r.branch}: ${reason}\n`);
        }
    }

    /**
     * What the task cost its member's plan, in USD, when that sign-in is shared with other use (docs/agent-routing.md §
     * ratings): the rise of the plan's weekly window across the turns of its own attempt, at a week of the plan's price —
     * the same charge `GET /agents/cost` gives that agent, so its tasks' costs add up to what its turns used. Null when
     * the plan is undeclared, the sign-in is the plan's own (charged by the day: the account reading prices it), or a
     * turn reported no reading to measure the rise from.
     */
    async function planCostOf(lp, address, m) {
        const plan = planOf({ cli: m.cli, signIn: m.signIn ?? null, word: m.plan ?? null, kind: m.kind ?? null, plans: (await thread.settings()).get('agents.plans') ?? {} });
        if (!plan.id || !plan.shared) return null;
        // The attempt's own turns: those this member ran in this thread while its claim on the task stood.
        const start = (await readStream(path.join(lp.run.dir, 'runs', lp.run.id), tasksStream.id).catch(() => ({ records: [] }))).records
            .findLast(r => r.event === 'claimed' && r.task === address && r.agent === m.principal);
        if (!start) return null;
        const { records } = await readStream(path.join(lp.run.dir, 'runs', lp.run.id), agentStream(m.route).id).catch(() => ({ records: [] }));
        const usd = planTurnsUsd(plan, turnsOf(records).filter(t => t.from >= Date.parse(start.t)));
        return usd === null ? null : Math.round(usd * 1e6) / 1e6;
    }

    /**
     * The first rating of a task that left its member: done or blocked (source `outcome`), recorded in the stream and
     * learned by the pool. The later sources (a merge, the gate, a revert, the owner) come through `agents.rate`.
     */
    async function rateOutcome(lp, address, doc, m, paths, costUsd = undefined) {
        if (!routing || !doc) return;
        const view = lp.view.tasks.find(t => t.address === address);
        const attempt = { outcome: doc.status === 'done' ? 'done' : doc.status === 'blocked' ? 'blocked' : 'other', why: null, gate: { merged: false } };
        // A metered route's task costs its own turn's dollars; a shared plan's costs the rise of its weekly window across
        // the task's own turns (planCostOf). A dedicated plan's stays with the account reading, which charges its days.
        const cost = typeof costUsd === 'number' ? costUsd : await planCostOf(lp, address, m);
        const base = { task: address, config: configKey(m), importance: IMPORTANCE[doc.priority ?? 'none'] ?? 0.5, ...(typeof cost === 'number' ? { cost } : {}), about: { title: doc.title ?? '', excerpt: view?.excerpt ?? '', paths, labels: doc.labels ?? [] } };
        for (const rating of ratingsOfAttempt(attempt, base)) {
            await record(lp, tasksEvent('rated', { ...rating, agent: m.principal }));
            await routing.observe(rating).catch(e => log(`[thread-tasks] ${lp.address}: rating of ${address}: ${e.message}`));
        }
    }
    /** The task's text (its `.md`), at most TASK_TEXT_MAX characters; '' when it has none. */
    async function taskText(file) {
        const doc = await readTask(file);
        if (!doc?.readme) return '';
        const text = await readFile(path.resolve(path.dirname(file), doc.readme), 'utf8').catch(() => '');
        return text.length > TASK_TEXT_MAX ? `${text.slice(0, TASK_TEXT_MAX)}\n[… cut at ${TASK_TEXT_MAX} characters; the rest is in ${doc.readme}]` : text;
    }
    /**
     * A line in the task's text (its `.md`, made when it has none) naming the branch its work is on, and whether a
     * login review waits on it: a login member's branch takes none, and a line that says one waits sends its reader to
     * a review that does not exist.
     */
    async function noteBranch(lp, address, branch, commit, by, waits = false) {
        const file = fileOf(address);
        const line = `Work: the branch \`${branch}\`${commit ? ` (commit ${String(commit).slice(0, 12)})` : ''}, by ${by} in the thread ${lp.address}, ${new Date(now()).toISOString().slice(0, 10)}. ${waits ? 'The loop status lists it under waiting until a login reviewer approves it (mergeFirst).' : 'No login review waits on it.'}\n`;
        const doc = await readTask(file);
        if (!doc) return;
        let readme = doc.readme;
        if (!readme) {
            readme = `${path.basename(file).replace(/\.task\.(?:[jt]sx|py|rs)$/i, '')}.md`;
            const w = await writeTask(file, d => d.readme ? null : { ...d, readme, updatedAt: now() });
            if (!w.ok && w.why !== 'unchanged') return log(`[thread-tasks] ${lp.address}: ${address}: the branch was not noted (${w.why})`);
            readme = (await readTask(file))?.readme ?? readme;
        }
        const md = path.resolve(path.dirname(file), readme);
        const text = await readFile(md, 'utf8').catch(() => '');
        await writeFile(md, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${line}`);
    }

    /** Stop a thread's task loop: its members' turns are stopped (safing, recorded), its claims released; the thread stays. */
    async function stop({ run: ref, by }) {
        const lp = loops.get(ref) ?? null;
        if (!lp) return { stopped: false, reason: 'no task loop of this host runs in this thread' };
        // Stopped before the stop is recorded: a claim of a round in flight is refused from here (claim checks it).
        lp.stopped = true;
        clearInterval(lp.timer);
        await record(lp, tasksCommand('stop', { by }));
        const turns = [...lp.lanes.values()];
        for (const l of turns) await thread.stopLane(lp.run, l.agent, by).catch(() => { });
        await lp.chain;
        // A stopped CLI ends within seconds (SIGINT, then SIGTERM): its worktree is let go after it.
        await Promise.race([Promise.all(turns.map(l => l.done)), new Promise(r => setTimeout(r, 10000).unref?.())]);
        for (const [address, c] of [...lp.claims]) {
            await release(lp, address, c.principal, 'the task loop stopped');
            await finishWorktree(lp, address, null);
        }
        await record(lp, tasksEvent('stopped', { by, turns: turns.length }));
        loops.delete(lp.address);
        return { stopped: true, turns: turns.length };
    }
    /** A member left the thread: its running turn is stopped (safing, recorded); the next round lets its claims go. */
    async function left(run, member, by) {
        const lp = loops.get(run.address);
        if (!lp) return;
        if (lp.lanes.has(member)) await thread.stopLane(lp.run, member, by).catch(() => { });
        void tick(lp);
    }
    function halt(lp) { lp.stopped = true; clearInterval(lp.timer); loops.delete(lp.address); }

    /** What a thread's members are doing: each member (state, sign-in, limit, task), the claims and the tasks. */
    async function status({ run: ref }) {
        const lp = loops.get(ref);
        if (!lp) return { address: ref, running: false };
        await lp.chain;
        const limits = await thread.limits(lp.run);
        const records = await reviewRecords(lp);
        const latest = new Map(records.filter(r => r.verb === 'review').map(r => [r.branch, r]));
        const approved = [...latest.values()].map(r => records.findLast(v => v.source === 'review' && v.review === r.review)).filter(r => r && r.verdict !== 'send-back');
        // A branch under review is neither approved nor refused: its integrator sees that it waits, and how far its review got.
        const rated = new Set(records.filter(r => r.source === 'review').map(r => r.review));
        const waiting = [...latest.values()].filter(r => !rated.has(r.review)).map(r => ({ branch: r.branch, commit: r.commit, task: r.task, review: r.review, status: lp.view?.tasks.find(t => t.address === r.review)?.status ?? null }));
        // A branch the worker moved after its review is not the commit the reviewer read: `stillReviewed` says so, and `tip` names what is there now.
        const top = lp.top !== undefined ? lp.top : (lp.top = await gitTop(here.pathOf(lp.folder)).catch(() => null));
        const titleOf = address => lp.view?.tasks.find(t => t.address === address)?.title ?? nameOf(address);
        return {
            address: lp.address, running: true, idle: lp.idle, principal,
            mergeFirst: await Promise.all(approved.map(async r => {
                const entry = { branch: r.branch, commit: r.commit, task: r.task, review: r.review, verdict: r.verdict };
                if (!top) return entry;
                const tip = await gitBranchTip(top, r.branch).catch(() => null);
                return tip === r.commit ? { ...entry, stillReviewed: true } : { ...entry, stillReviewed: false, tip };
            })),
            waiting,
            members: lp.members.map(m => {
                const lane = lp.lanes.get(m.id);
                const held = [...lp.claims].find(([, c]) => c.agent === m.id)?.[0] ?? null;
                const task = lane?.task ?? held;
                const state = lp.states[m.id] ?? 'free';
                const rest = state === 'backing off' ? lp.retry.get(m.id) : lp.paused.get(m.id);
                // The folders a task may sit in where its files grants do not reach: a person grants them, not the loop.
                const deniedFolders = [...(lp.gaps?.get(m.id)?.values() ?? [])].filter(g => g.folder !== lp.folder).map(noGrantWhy);
                const why = state === 'backing off' ? rest?.why ?? null : state === 'refused by its provider' ? m.refused?.why ?? null : state === 'no files grant' && rest?.gap ? noGrantWhy(rest.gap) : null;
                return { id: m.id, label: m.label ?? m.id, principal: m.principal, cli: m.cli, signIn: m.signIn ?? null, kind: m.kind ?? null, state, task, taskTitle: task ? titleOf(task) : null, limit: limits[signInKey(m.cli, m.signIn)] ?? null, until: rest?.until ? new Date(rest.until).toISOString() : null, why, ...(deniedFolders.length ? { noFilesGrant: deniedFolders } : {}) };
            }),
            tasks: (lp.view?.tasks ?? []).map(t => ({ address: t.address, id: t.id, title: t.title, status: t.status, assignees: t.assignees, stalled: lp.stalled.has(t.address) || undefined, branch: lp.tasks.get(t.address)?.worktree?.branch })),
            unreadable: lp.view?.unreadable ?? [],
        };
    }
    /**
     * Stop every loop. → when the work already on its way (a round, a beat, a renewal, a sync round's keepHold, a turn's
     * end) has written what it writes. A turn is stopped, as `stop` does, and its lane is awaited: the lane writes the
     * task file (release, done) after its turn ends, which the gate's ENOTEMPTY of 2026-11-03 caught in a removed folder.
     */
    async function closeAll() {
        const held = all();
        for (const lp of held) { lp.stopped = true; clearInterval(lp.timer); }
        loops.clear();
        const lanes = [];
        // A round checks `stopped` only at its start, and may launch a lane: wait for the rounds first, then the lanes.
        await Promise.all([rounds, ...beside]);
        for (const lp of held) for (const l of lp.lanes.values()) {
            lanes.push(l.done);
            void Promise.resolve(thread.stopLane(lp.run, l.agent, principal)).catch(() => { });
        }
        await Promise.race([Promise.all([...lanes, ...beside]), new Promise(r => setTimeout(r, 10000).unref?.())]);
    }
    /**
     * The address a loop of this host holds the run folder `dir` under, or null: a thread's file has one path, and a
     * host may name it under one drive (its home) and another (a mounted folder that holds it), so a caller that found
     * the folder by path asks here before it reads the thread at the other address — and opens no second loop for it.
     */
    const loopAddress = dir => all().find(lp => path.resolve(lp.run.dir, 'runs', lp.run.id) === path.resolve(dir))?.address ?? null;
    return { open, stop, left, status, closeAll, taskOf, takeRun, loopAddress, active: ref => loops.has(ref), tick: ref => (loops.get(ref) ? tick(loops.get(ref)) : Promise.resolve()) };
}

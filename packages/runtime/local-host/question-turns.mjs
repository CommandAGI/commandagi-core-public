/**
 * Durable FIFO queue & single-flight scheduler for unstarted question-driven turns
 * (packages/runtime/local-host/agent-clis.mjs).
 *
 * Persists unstarted question wakes (`agent-question-turns.json`, 0600, atomic via updateJsonFile) BEFORE scheduling
 * `setImmediate`, and coordinates per-thread reservation synchronously so:
 *   1. Host crashes or clean closes before a queued wake starts never lose the pending ask/answer wake.
 *   2. Concurrent question wakes (`waitsFor` with several assignees, rapid replies) serialize strictly per thread
 *      instead of colliding with `409 already has a turn running` during `setImmediate`/`readRun`.
 *   3. Once a turn crosses its commit boundary (`drop(wakeId)` right before writing prompt/command), it leaves this
 *      queue permanently: started turns that fail or end unknown are never retried.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { updateJsonFile } from './versions.mjs';

const sameWake = (a, b) => a.run === b.run && a.kind === b.kind && a.questionId === b.questionId && a.cli === b.cli;

function normalizeWake(w) {
    if (!w || typeof w !== 'object') return null;
    if (typeof w.id !== 'string' || !w.id || typeof w.run !== 'string' || !w.run) return null;
    if (w.kind !== 'asked' && w.kind !== 'answered') return null;
    if (typeof w.questionId !== 'string' || !w.questionId || typeof w.cli !== 'string' || !w.cli || typeof w.goal !== 'string' || !w.goal) return null;
    const on = w.on && typeof w.on === 'object' && typeof w.on.ref === 'string' && w.on.ref ? { ref: w.on.ref } : undefined;
    return {
        id: w.id,
        run: w.run,
        kind: w.kind,
        questionId: w.questionId,
        cli: w.cli,
        ...(typeof w.principal === 'string' && w.principal ? { principal: w.principal } : {}),
        goal: w.goal,
        ...(typeof w.by === 'string' && w.by ? { by: w.by } : {}),
        ...(on ? { on } : {}),
        enqueuedAt: typeof w.enqueuedAt === 'number' && Number.isFinite(w.enqueuedAt) ? w.enqueuedAt : 0,
    };
}

const readTurns = cur => (Array.isArray(cur?.turns) ? cur.turns.map(normalizeWake).filter(Boolean) : []);

/**
 * Create a durable FIFO queue of pending question turns backed by `file`.
 * `isBusy(run)` reports whether the host already holds an active/settling/starting turn for `run`.
 * `runTurn(wake)` starts the turn (receiving `{ id, run, kind, questionId, cli, principal?, goal, by?, on? }`).
 */
export function createQuestionTurnQueue({ file, now = () => Date.now(), isBusy = () => false, runTurn, log = () => { } }) {
    const scheduled = new Map(); // run address -> { entry, timer, committed }
    const pending = new Map();   // run address -> QuestionWake[]
    const draining = new Set();  // run addresses currently awaiting finish cleanup before next shift
    const activeTurns = new Set();
    let closed = false;
    let diskChain = Promise.resolve();

    const serialize = fn => {
        const next = diskChain.then(fn, fn);
        diskChain = next.catch(() => { });
        return next;
    };

    const hasQueued = entry => {
        const slot = scheduled.get(entry.run);
        if (slot && !slot.committed && sameWake(slot.entry, entry)) return true;
        return pending.get(entry.run)?.some(w => sameWake(w, entry)) ?? false;
    };

    const pushPending = (entry, { front = false } = {}) => {
        const list = pending.get(entry.run) ?? [];
        if (front) list.unshift(entry);
        else list.push(entry);
        pending.set(entry.run, list);
    };

    const fireSlot = (slot, entry) => {
        slot.timer = setImmediate(() => {
            slot.timer = null;
            if (closed) return;
            const p = Promise.resolve().then(() => runTurn(entry)).catch(e => log(`[questions] ${entry.run}: ${entry.cli} turn error: ${e.message}`)).finally(() => activeTurns.delete(p));
            activeTurns.add(p);
        });
    };

    const scheduleSlot = entry => {
        const slot = { entry, timer: null, committed: false };
        scheduled.set(entry.run, slot);
        fireSlot(slot, entry);
        return slot;
    };

    const persistAdd = entry => serialize(() => updateJsonFile(file, cur => {
        const turns = readTurns(cur);
        if (turns.some(t => t.id === entry.id || sameWake(t, entry))) return undefined;
        return { turns: [...turns, entry] };
    }, { mode: 0o600 }));

    const persistDrop = predicate => serialize(() => updateJsonFile(file, cur => {
        const turns = readTurns(cur);
        const next = turns.filter(t => !predicate(t));
        return next.length === turns.length ? undefined : { turns: next };
    }, { mode: 0o600 }));

    const readStored = () => serialize(async () => {
        try {
            return readTurns(JSON.parse(await readFile(file, 'utf8')));
        }
        catch {
            return [];
        }
    });

    /** Enqueue one unstarted question wake: persisted first, then scheduled immediately unless `run` is busy. */
    async function enqueue(input) {
        if (closed) return false;
        const entry = normalizeWake({ id: `q-${randomBytes(6).toString('hex')}`, ...input, enqueuedAt: now() });
        if (!entry) return false;
        if (hasQueued(entry)) return true;
        const claimSlot = !isBusy(entry.run) && !scheduled.has(entry.run) && !draining.has(entry.run);
        if (claimSlot) scheduled.set(entry.run, { entry, timer: null, committed: false });
        else pushPending(entry);
        await persistAdd(entry).catch(e => log(`[questions] ${entry.run}: pending turn was not persisted: ${e.message}`));
        if (claimSlot) {
            const slot = scheduled.get(entry.run);
            if (slot?.entry === entry && !closed) fireSlot(slot, entry);
        }
        return true;
    }

    /** Commit boundary: remove `wakeId` from disk so a started turn cannot replay after crash. */
    async function drop(wakeId) {
        if (!wakeId) return;
        for (const slot of scheduled.values()) {
            if (slot.entry.id === wakeId) slot.committed = true;
        }
        for (const [run, list] of pending) {
            const next = list.filter(w => w.id !== wakeId);
            if (next.length !== list.length) {
                if (next.length) pending.set(run, next);
                else pending.delete(run);
            }
        }
        await persistDrop(t => t.id === wakeId).catch(e => log(`[questions] pending turn ${wakeId} was not cleared: ${e.message}`));
    }

    /**
     * Complete a turn for `run`, releasing `wakeId` (re-queuing at the front on `hitConflict`, keeping on disk during
     * shutdown, or dropping otherwise) and scheduling the next queued wake if idle. → whether a wake was scheduled.
     */
    async function finish(run, wakeId = null, { dropOnDisk = true, hitConflict = false, purgeThread = false } = {}) {
        draining.add(run);
        try {
            const slot = scheduled.get(run);
            let droppedId = null;
            if (wakeId && slot?.entry?.id === wakeId) {
                if (slot.timer) clearImmediate(slot.timer);
                scheduled.delete(run);
                if (hitConflict && !slot.committed && !purgeThread) {
                    const list = pending.get(run) ?? [];
                    if (!list.some(w => sameWake(w, slot.entry))) pushPending(slot.entry, { front: true });
                }
                else if (dropOnDisk && !slot.committed) {
                    droppedId = wakeId;
                }
            }
            if (purgeThread && !closed) {
                if (slot) {
                    if (slot.timer) clearImmediate(slot.timer);
                    scheduled.delete(run);
                }
                pending.delete(run);
                await persistDrop(t => t.run === run).catch(e => log(`[questions] ${run}: ${e.message}`));
                return false;
            }
            if (droppedId) {
                await persistDrop(t => t.id === droppedId).catch(e => log(`[questions] ${run}: ${e.message}`));
            }
            if (closed || hitConflict || scheduled.has(run) || isBusy(run)) return false;
            const list = pending.get(run);
            const next = list?.shift();
            if (list && !list.length) pending.delete(run);
            if (!next) return false;
            scheduleSlot(next);
            return true;
        }
        finally {
            draining.delete(run);
        }
    }

    /** Load persisted unstarted wakes on host start, pruning invalid/already-handled ones and scheduling survivors. */
    async function restore(validate = async () => true) {
        if (closed) return [];
        const stored = await readStored();
        if (closed || !stored.length) return [];
        const keep = [];
        const dropIds = new Set();
        for (const entry of stored) {
            if (closed) return [];
            if (keep.some(k => sameWake(k, entry))) {
                dropIds.add(entry.id);
                continue;
            }
            const ok = await Promise.resolve(validate(entry)).catch(() => false);
            if (closed) return [];
            if (ok) keep.push(entry);
            else dropIds.add(entry.id);
        }
        if (dropIds.size) {
            await persistDrop(t => dropIds.has(t.id)).catch(e => log(`[questions] pending queue prune: ${e.message}`));
        }
        if (closed) return [];
        const resumed = [];
        for (const entry of keep) {
            if (closed) break;
            if (hasQueued(entry)) continue;
            resumed.push(entry);
            if (!isBusy(entry.run) && !scheduled.has(entry.run) && !draining.has(entry.run)) scheduleSlot(entry);
            else pushPending(entry);
        }
        return resumed;
    }

    /** Stop launching unstarted timers (preserving unstarted wakes on disk for the next host start). */
    function cancelPending() {
        closed = true;
        for (const slot of scheduled.values()) {
            if (slot.timer) {
                clearImmediate(slot.timer);
                slot.timer = null;
            }
        }
    }

    /** Finish active turn callbacks and pending disk writes before host teardown completes. */
    async function close() {
        cancelPending();
        await Promise.allSettled([...activeTurns]);
        await diskChain;
    }

    const busy = run => scheduled.has(run) || draining.has(run) || (pending.get(run)?.length ?? 0) > 0;
    const isStartingOther = (run, wakeId = null) => {
        const slot = scheduled.get(run);
        if (!slot || slot.committed) return false;
        return !wakeId || slot.entry.id !== wakeId;
    };

    return { enqueue, drop, finish, restore, cancelPending, close, busy, isStartingOther };
}

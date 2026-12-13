/**
 * The host's own writes of a run's record (run.json, evidence/). Many callers write runs through one sink, and sync must
 * tell those writes from an agent's process (./agent-writes.mjs `unrecorded`). Each process that writes runs subscribes
 * with its user level's writes.jsonl, which a confined process cannot reach. A failed record leaves the file unsynced, it
 * never fails the write: a confined `commandagi` has no real user level, and that write is the agent's anyway.
 *
 *   onRunRecord(fn) → unsubscribe     fn(file, version), awaited before the bytes change
 *   runRecordWritten(file, rel, bytes)    `rel`: the path in the run root, or any path that ends in it
 */
import { versionOf } from './versions.mjs';

export const RUN_WRITTEN = /(^|\/)runs\/[^/]+\/(run\.json|evidence\/.+)$/;
const listeners = new Set();
export const onRunRecord = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export async function runRecordWritten(file, rel, bytes) {
    if (!listeners.size || !RUN_WRITTEN.test(rel)) return;
    const version = versionOf(bytes);
    for (const fn of listeners) await fn(file, version).catch(() => { });
}

/**
 * The agent command center's buckets (pure) for an account's agent threads, by the rule of old commandagi's CLI
 * command center (.old/docs/records/questions/2026-09-27-forty-of-fifty-dev-threads-say-running-for-weeks.md):
 * `status: running` means the run is open, not that its agent works, so "working" also needs activity in the last ten
 * minutes.
 *
 *   needs you   the thread has an open error (a terminal failure worth a person's attention);
 *   working     running, and something happened in it in the last WORKING_MS;
 *   ready       running and quiet, but active within READY_MS: the agent answered and waits for the next turn;
 *   inactive    all others (stopped, or quiet longer than READY_MS); known only up to its last activity.
 *
 * Local agents are members of this folder's runs (docs/worlds-and-runs.md); `localAgents` lists who spoke where,
 * from the records only.
 */
export const WORKING_MS = 10 * 60 * 1000;
export const READY_MS = 24 * 60 * 60 * 1000;
export const BUCKETS = ['needs', 'working', 'ready', 'inactive'];

/** A thread's last activity (ms) from the platform's fields; null when none was recorded. */
export function lastActive(t) {
    const v = [t?.lastActivityAt, t?.lastEvent?.at, t?.startedAt, t?.createdAt].find(x => Number.isFinite(x));
    return v ?? null;
}
export function bucketOf(t, now) {
    if (t?.error)
        return 'needs';
    const at = lastActive(t), running = t?.status === 'running' || t?.status === 'live';
    if (running && at !== null && now - at <= WORKING_MS)
        return 'working';
    if (running && at !== null && now - at <= READY_MS)
        return 'ready';
    return 'inactive';
}
/** Threads grouped by bucket, each most recently active first. → { needs: [], working: [], ready: [], inactive: [] } */
export function bucketThreads(threads, now) {
    const out = Object.fromEntries(BUCKETS.map(b => [b, []]));
    for (const t of threads ?? [])
        out[bucketOf(t, now)].push(t);
    for (const b of BUCKETS)
        out[b].sort((a, b2) => (lastActive(b2) ?? 0) - (lastActive(a) ?? 0));
    return out;
}
/**
 * Agents seen in this folder's runs (pure): `runs` [{ run, members: membersAt(...), memberships?: joinsOf(...), messages }] →
 * [{ id, runs: [run ids], lastSaid: { run, t, text } | null, file: the agent.tsx its join named | null }], most recently
 * heard first.
 */
export function localAgents(runs) {
    const by = new Map();
    for (const r of runs ?? []) {
        const ids = new Set([...(r.members?.agents ?? []), ...(r.messages ?? []).filter(m => m.kind === 'agent').map(m => m.from.slice('agent:'.length))]);
        for (const id of ids) {
            const a = by.get(id) ?? { id, runs: [], lastSaid: null, file: null };
            a.runs.push(r.run.id);
            // The file its join named (runs.js MEMBERSHIP_FIELDS `file`): the first run's that names one.
            a.file ??= (r.memberships ?? []).find(m => m.kind === 'agent' && m.id === id && m.file)?.file ?? null;
            for (const m of r.messages ?? [])
                if (m.from === `agent:${id}` && (!a.lastSaid || Date.parse(m.t) > Date.parse(a.lastSaid.t)))
                    a.lastSaid = { run: r.run.id, t: m.t, text: m.text };
            by.set(id, a);
        }
    }
    return [...by.values()].sort((a, b) => (b.lastSaid ? Date.parse(b.lastSaid.t) : 0) - (a.lastSaid ? Date.parse(a.lastSaid.t) : 0) || a.id.localeCompare(b.id));
}

/**
 * A conversation's records (`phone/<line>/<correspondent>.jsonl`, docs/phone.md) as the phone editor shows them (pure).
 *
 * A `status` record names an earlier record by `of`; it is folded onto that record, never shown as its own row. The
 * state shown is only what a status said: a message with no status is `none` ("no status yet"), never "delivered".
 * Providers send callbacks out of order (a `sent` can arrive after `delivered`), so a later stage wins over an earlier
 * one, and among equals the later record wins. A status for a record not in the list is dropped.
 *
 * An agent's call also has an `outcome` record and a `transcript` record (docs/formats.md § phone conversations), each
 * naming the call by `of`: they are folded onto the call's row (`outcome`, `lines`), never rows of their own.
 */
const FOLDED = new Set(['status', 'outcome', 'transcript']);
const STAGE = { queued: 1, accepted: 1, scheduled: 1, initiated: 1, sending: 2, ringing: 2, sent: 3, 'in-progress': 3, answered: 3, delivered: 4, undelivered: 4, failed: 4, read: 5, completed: 4, busy: 4, 'no-answer': 4, canceled: 4 };
const stage = s => STAGE[s] ?? 0;

/** records → [{ ...record, state, reason?, duration?, statuses }] in time order, statuses folded in. */
export function foldConversation(records) {
    const ordered = records.map((r, i) => ({ r, i })).sort((a, b) => String(a.r.at ?? '').localeCompare(String(b.r.at ?? '')) || a.i - b.i).map(x => x.r);
    const rows = [], byId = new Map();
    for (const r of ordered) {
        if (FOLDED.has(r.kind))
            continue;
        const row = { ...r, statuses: [], state: r.kind === 'sms' || r.kind === 'mms' || r.kind === 'call' ? (r.direction === 'in' ? 'received' : 'none') : null };
        rows.push(row);
        if (r.id)
            byId.set(r.id, row);
    }
    for (const s of ordered) {
        if (!FOLDED.has(s.kind))
            continue;
        const row = byId.get(s.of);
        if (!row)
            continue;
        if (s.kind === 'outcome') {
            row.outcome = s.outcome;
            continue;
        }
        if (s.kind === 'transcript') {
            row.lines = s.lines ?? [];
            continue;
        }
        row.statuses.push(s);
        const best = row.statuses.reduce((a, b) => stage(b.status) >= stage(a.status) ? b : a);
        row.state = best.status ?? 'unknown';
        row.reason = best.reason;
        if (best.duration !== undefined)
            row.duration = best.duration;
    }
    return rows;
}

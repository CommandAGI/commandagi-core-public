/**
 * Helpers of the legislature adapters (uk-parliament, europarl, eur-lex, canada-parliament, kokkai, openstates;
 * docs/sources.md § legislatures). Pure: no clock is read.
 */

/** The offset (ms) of `timeZone` from UTC at the instant `t`. */
function offsetAt(t, timeZone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(new Date(t)).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(t / 1000) * 1000;
}

/**
 * A wall-clock time the source writes without a zone (`2026-09-11T14:30:00`, its fraction kept to the millisecond)
 * as an ISO time in UTC, read in `timeZone` (Europe/London: Parliament's APIs write London time). Null for a text that
 * is not such a time.
 */
export function zonedTime(local, timeZone) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(String(local ?? '').trim());
    if (!m) return null;
    const ms = Number((m[7] ?? '0').slice(0, 3).padEnd(3, '0'));
    const naive = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0), ms);
    let t = naive - offsetAt(naive, timeZone);
    t = naive - offsetAt(t, timeZone);
    return new Date(t).toISOString().replace('.000Z', 'Z');
}

/** `passed` or `rejected` from the two counts of a division; null on a tie (the chair's casting vote is not in the count). */
export function outcome(ayes, noes) {
    if (!Number.isFinite(ayes) || !Number.isFinite(noes) || ayes === noes) return null;
    return ayes > noes ? 'passed' : 'rejected';
}

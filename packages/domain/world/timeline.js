/**
 * The window's one clock (the time bar at the bottom of the shell; workbench/clock.js holds the instance). Pure: no timers, no DOM; the caller
 * passes wall-clock `now` (ms) and the run's span `{ start, end }` (ms; `end: null` while the run is streaming).
 *
 *   live     the playhead is the newest moment; views update as records arrive
 *   paused   the playhead stays put; views of a real world stop updating even though the world itself does not
 *            (the caller also asks a simulation to pause; see workbench/clock.js)
 *   playing  replay from a past moment at `rate`, behind live; reaching the end of a streaming run joins live
 *
 * Scrubbing is free. Within `magnetMs` of a streaming run's end the playhead sticks to live. A finished run has no
 * live end: it opens paused at its start, and playing stops at its end.
 */
export function newClock(span = { end: null }) {
    return span.end === null || span.end === undefined ? { mode: 'live', t: null, wall: null, rate: 1 } : { mode: 'paused', t: span.start ?? 0, wall: null, rate: 1 };
}
const streaming = span => span.end === null || span.end === undefined;
const endOf = (span, now) => streaming(span) ? now : span.end;
const clamp = (t, span, now) => Math.max(span.start ?? -Infinity, Math.min(endOf(span, now), t));
/** The moment views show. */
export function clockAt(c, span, now) {
    if (c.mode === 'live')
        return endOf(span, now);
    if (c.mode === 'paused')
        return clamp(c.t, span, now);
    return clamp(c.t + (now - c.wall) * c.rate, span, now);
}
export function pause(c, span, now) { return { ...c, mode: 'paused', t: clockAt(c, span, now), wall: null }; }
/** Play from where the playhead is; at the end of a streaming run that is live. */
export function play(c, span, now) {
    const t = clockAt(c, span, now);
    if (streaming(span) && t >= now)
        return { ...c, mode: 'live', t: null, wall: null };
    if (!streaming(span) && t >= span.end)
        return { ...c, mode: 'playing', t: span.start, wall: now };
    return { ...c, mode: 'playing', t, wall: now };
}
/** Move the playhead to `t`. A paused clock stays paused; otherwise it plays from there, or sticks to live. */
export function scrub(c, span, t, { now, magnetMs = 0 }) {
    const at = clamp(t, span, now);
    if (c.mode !== 'paused' && streaming(span) && now - at <= magnetMs)
        return { ...c, mode: 'live', t: null, wall: null };
    return c.mode === 'paused' ? { ...c, t: at } : { ...c, mode: 'playing', t: at, wall: now };
}
/**
 * The window's one clock runs over the union of every time-aware pane's span: from the earliest start to the latest
 * end, open (`end: null`) while any of them is still streaming. → { start, end } or null when nothing is time-aware.
 */
export function unionSpan(spans) {
    let start = Infinity, end = -Infinity, open = false;
    for (const s of spans) {
        if (!s || !Number.isFinite(s.start))
            continue;
        start = Math.min(start, s.start);
        if (streaming(s))
            open = true;
        else
            end = Math.max(end, s.end);
    }
    if (start === Infinity)
        return null;
    return { start, end: open ? null : Math.max(end, start) };
}
/**
 * What one pane shows for the window's playhead `t`: the playhead held inside the pane's own span (a stream that began
 * later or ended earlier shows its edge), and which side it is outside of, so the pane can say so instead of pretending.
 * → { t, outside: 'before' | 'after' | null }
 */
export function paneTime(t, span, now) {
    const end = endOf(span, now);
    if (t < span.start)
        return { t: span.start, outside: 'before' };
    if (t > end)
        return { t: end, outside: 'after' };
    return { t, outside: null };
}
/** Settle a playing clock: joins live at a streaming run's end, pauses at a finished run's end. Call per frame. */
export function follow(c, span, now) {
    if (c.mode !== 'playing')
        return c;
    const t = c.t + (now - c.wall) * c.rate;
    if (streaming(span) && t >= now)
        return { ...c, mode: 'live', t: null, wall: null };
    if (!streaming(span) && t >= span.end)
        return { ...c, mode: 'paused', t: span.end, wall: null };
    return c;
}
/**
 * The speed review of a finished span (docs/testing.md § test review): play it at `rate`, skip each stretch with no mark
 * for longer than twice `idleMs` (it keeps `idleMs / 2` of lead-in and lead-out around marks), and stop at each mark that
 * waits for an answer (`state: 'open'`). Other annotations pass as captions while it plays.
 *   marks: [{ t, state?, ... }] (ms)  →  { rate, segments: [{ from, to }], stops: [mark], captions: [mark] }
 */
export function reviewPlan(span, marks, { rate = 4, idleMs = 2500 } = {}) {
    const ts = marks.map(m => m.t).filter(t => Number.isFinite(t) && t >= span.start && t <= span.end).sort((a, b) => a - b);
    const pad = idleMs / 2, segments = [];
    let from = span.start, last = span.start;
    for (const t of [...ts, span.end]) {
        if (t - last > 2 * idleMs) {
            segments.push({ from, to: Math.min(span.end, last + pad) });
            from = Math.max(span.start, t - pad);
        }
        last = t;
    }
    segments.push({ from, to: span.end });
    const inSpan = m => Number.isFinite(m.t) && m.t >= span.start && m.t <= span.end, byT = (a, b) => a.t - b.t;
    return { rate, segments: segments.filter(s => s.to > s.from), stops: marks.filter(m => inSpan(m) && m.state === 'open').sort(byT), captions: marks.filter(m => inSpan(m) && m.state && m.state !== 'open').sort(byT) };
}

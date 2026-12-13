/**
 * Time per pane (docs/addresses.md § time, docs/regions.md § the time bar). Every time-aware pane (a world view, the
 * simulator, a stream viewer, a run replay, a recording's player) has its own clock: its moment, its span, its play
 * speed and its mode. What it shows of a run (the live one or a past one) is the pane's too (runs.js pickRun).
 *
 *   live     the newest moment: streaming panes update as records arrive; a pane of finished data shows its end
 *   paused   the playhead does not move; the pane holds that moment. A real world and its recording continue (nothing
 *            is sent to it); the clock asks a simulation to pause (`onPause`), and live camera previews to hold (`onHold`)
 *   playing  replay from the playhead at `rate`, behind live; at a streaming end the clock joins live
 *
 * `createClock()` is one pane's clock: the pure state machine of domain/world/timeline.js over the union of what the
 * pane registers (a world view registers its world; an editor its stream or recording), with its subscribers and a
 * frame timer that runs only while playing. `createClocks()` holds one per pane and is the time bar's clock:
 *
 *   - the bar shows the most recently focused pane that has a time source (`focus(paneId)`); a focused pane with
 *     none leaves the bar on the last one that had;
 *   - what a play, pause, scrub, step or speed change on the bar moves is its **scope** (`setScope`): `pane` (the
 *     bar's pane alone, the default), `tab` (every time-aware pane of the active tab) or `world` (every pane of this
 *     window on the same world). The shell says which panes those are (`setGroups(fn)`); each moves inside its own span.
 *
 * Times are epoch milliseconds, the same clock that the runs' records carry.
 */
import { newClock, clockAt, pause, play, scrub, follow, unionSpan, paneTime } from '../../domain/world/timeline.js';

export const MAGNET_PX = 14;
/** The time with no time source in a pane after which its clock starts over (live). */
const IDLE_MS = 1000;
/** What a scrub on the bar moves. */
export const TIME_SCOPES = ['pane', 'tab', 'world'];
const SCOPE_KEY = 'commandagi-time-scope';

/** One pane's clock. `changed(kind)`: told of every change (the registry forwards the bar's pane to the bar). */
export function createClock({ now = Date.now, setTimer = setInterval, clearTimer = clearInterval, frameMs = 80, changed = () => { } } = {}) {
    let c = newClock(), timer = null;
    const sources = new Map(), subs = new Set();
    let wasPaused = false, wasHeld = false, emptiedAt = -Infinity;
    const span = () => unionSpan([...sources.values()].map(s => s.span()));
    const modeOf = sp => sp ? c.mode : 'none';
    const emit = kind => { const e = { kind, mode: modeOf(span()) }; for (const fn of [...subs])
        fn(e); changed(kind); };
    /** Tell the sources that hold something (a simulation, a live camera) when the clock starts or stops holding. */
    const flags = () => {
        const paused = c.mode === 'paused', held = c.mode !== 'live';
        if (paused !== wasPaused) {
            wasPaused = paused;
            for (const s of [...sources.values()])
                s.onPause?.(paused);
        }
        if (held !== wasHeld) {
            wasHeld = held;
            for (const s of [...sources.values()])
                s.onHold?.(held);
        }
    };
    let watched = 0;
    const timerWanted = () => c.mode === 'playing' && (subs.size > 0 || watched > 0) && sources.size > 0;
    const retime = () => {
        if (timerWanted() && !timer)
            timer = setTimer(frame, frameMs);
        else if (!timerWanted() && timer) {
            clearTimer(timer);
            timer = null;
        }
    };
    /** A playing clock settles at a streaming end (joins live) or a finished end (pauses). */
    const settle = () => {
        const sp = span();
        if (!sp)
            return false;
        const next = follow(c, sp, now());
        if (next === c)
            return false;
        c = next;
        flags();
        retime();
        return true;
    };
    /** A read that settles the clock (it reached its end between frames) tells the subscribers after the read. */
    const settleRead = () => { if (settle())
        queueMicrotask(() => emit('mode')); };
    function frame() {
        const changedMode = settle();
        emit(changedMode ? 'mode' : 'frame');
    }
    const change = (next, kind) => { c = next; flags(); retime(); emit(kind); };
    const clock = {
        /** The union span of this pane's sources, `{ start, end | null }`, or null when it has none. */
        span,
        /** 'live' | 'paused' | 'playing' | 'none' (nothing time-aware in this pane). */
        mode() { settleRead(); return modeOf(span()); },
        get rate() { return c.rate; },
        /** The pane's playhead (epoch ms), or null when nothing is time-aware. */
        time() { const sp = span(); if (!sp)
            return null; settleRead(); return clockAt(c, sp, now()); },
        /** What a source with `paneSpan` shows: the playhead held inside the span, and on which side the playhead is outside it. */
        at(paneSpan) { const sp = span(), n = now(); return paneTime(sp ? clockAt(c, sp, n) : n, paneSpan, n); },
        /** The moment that views show while the clock is not live, else null (everything, up to now). */
        shown(paneSpan) { settleRead(); return c.mode === 'live' || !span() ? null : clock.at(paneSpan).t; },
        /** This pane's time sources: [{ id, label, kind, span, marks }]. `marks`: the moments a source flags ([{ t, state, label }]). */
        sources() { return [...sources.entries()].map(([id, s]) => ({ id, label: s.label ?? id, kind: s.kind ?? null, span: s.span(), marks: s.marks?.() ?? [] })); },
        get size() { return sources.size; },
        /** A source's span changed (a recording's length became known): the pane and the bar read it again. */
        touch() { emit('sources'); },
        subscribe(fn) { subs.add(fn); retime(); return () => { subs.delete(fn); retime(); }; },
        /** The bar watches this clock: its frame timer runs while it plays even with no subscriber of its own. */
        watch(on) { watched = Math.max(0, watched + (on ? 1 : -1)); retime(); },
        pause() {
            if (c.mode === 'paused')
                return;
            const sp = span();
            // A view between renders has no source for that moment; a playing clock still stops where it is, so the
            // bar's pause is never lost on the pane that redrew (a shell render closes and reopens panes at once).
            if (sp)
                change(pause(c, sp, now()), 'mode');
            else if (c.mode === 'playing')
                change({ ...c, mode: 'paused', wall: null }, 'mode');
        },
        /** Play from the playhead: from a pause, or, when everything shown is finished, from the start of it. */
        play() { const sp = span(); if (sp && (c.mode === 'paused' || c.mode === 'live' && sp.end !== null))
            change(play(c, sp, now()), 'mode'); },
        /** Whether a toggle would play (paused, or at the end of finished data) rather than pause. */
        wouldPlay() { const sp = span(); if (!sp)
            return false; settleRead(); return c.mode === 'paused' || c.mode === 'live' && sp.end !== null; },
        /** Pause a moving clock, play a paused one (from the playhead; at a finished end, from the start). */
        toggle() { if (!span())
            return; clock.wouldPlay() ? clock.play() : clock.pause(); },
        goLive() { const sp = span(); if (sp && c.mode !== 'live')
            change({ ...c, mode: 'live', t: null, wall: null }, 'mode'); },
        /** Move the playhead. A paused clock stays paused (so does one over finished data); near a streaming end (`magnetMs`) it sticks to live. */
        scrub(t, { magnetMs = 0 } = {}) {
            const sp = span();
            if (!sp)
                return;
            const was = c.mode;
            // Everything shown is finished: there is no live end to follow, so a scrub holds where it lands.
            if (c.mode === 'live' && sp.end !== null)
                c = pause(c, sp, now());
            c = scrub(c, sp, t, { now: now(), magnetMs });
            flags();
            retime();
            emit(c.mode !== was ? 'mode' : 'seek');
        },
        step(ms) { const t = clock.time(); if (t !== null)
            clock.scrub(t + ms); },
        setRate(rate) {
            const sp = span(), r = Number(rate) > 0 ? Number(rate) : 1;
            if (sp && c.mode === 'playing')
                c = { ...c, t: clockAt(c, sp, now()), wall: now(), rate: r };
            else
                c = { ...c, rate: r };
            emit('rate');
        },
        /**
         * Register a time source: `span()` → { start, end | null } | null (read when it matters), `onPause(paused)`
         * for what really pauses (a simulation), `onHold(held)` for what only holds still (a live camera preview),
         * `marks()` → [{ t, state, label }] the moments it flags on the time bar (a run's annotations).
         * A second registration under the same id replaces the first. → dispose.
         */
        register(id, src) {
            // A shell render closes and reopens its panes at once. Only a period with nothing open starts the clock over.
            if (!sources.size && now() - emptiedAt > IDLE_MS) {
                c = newClock();
                wasPaused = wasHeld = false;
            }
            sources.set(id, src);
            emit('sources');
            return () => {
                if (sources.get(id) !== src)
                    return;
                sources.delete(id);
                if (!sources.size)
                    emptiedAt = now();
                retime();
                emit('sources');
            };
        },
        /**
         * A source follows this pane's clock: `onTime(t, { outside, mode })` runs now and whenever the playhead moves,
         * with the moment held inside the source's own span. `seek(t)` is the source's own scrubber, `toggle()` its own
         * play button. → { seek, toggle, at, dispose }.
         */
        link({ id, label, kind, span: srcSpan, onTime, onPause, onHold, marks }) {
            const show = () => { const sp = srcSpan(); if (!sp)
                return; const a = clock.at(sp); onTime(a.t, { outside: a.outside, mode: clock.mode() }); };
            const off = clock.register(id, { span: () => srcSpan(), label, kind, onPause, onHold, marks });
            const unsub = clock.subscribe(show);
            show();
            return {
                get mode() { return clock.mode(); },
                seek(t, opts) { clock.scrub(t, opts); },
                toggle() { clock.toggle(); },
                at() { const sp = srcSpan(); return sp ? clock.at(sp) : null; },
                dispose() { unsub(); off(); }
            };
        },
        /** Drop every source and subscriber (a test's `finally`). */
        dispose() { sources.clear(); subs.clear(); if (timer)
            clearTimer(timer); timer = null; c = newClock(); wasPaused = wasHeld = false; emptiedAt = -Infinity; watched = 0; }
    };
    return clock;
}

const readScope = storage => { try {
    const s = storage?.getItem(SCOPE_KEY);
    return TIME_SCOPES.includes(s) ? s : 'pane';
}
catch {
    return 'pane';
} };

/**
 * The clocks of a window, one per pane, and the time bar's view of them (see the top). The bar's methods (`span`,
 * `mode`, `time`, `rate`, `sources`, `toggle`, `play`, `pause`, `goLive`, `scrub`, `step`, `setRate`, `subscribe`) are
 * those of the bar's pane; its actions also move the panes of its scope.
 */
export function createClocks({ now = Date.now, setTimer = setInterval, clearTimer = clearInterval, frameMs = 80, storage = globalThis.localStorage } = {}) {
    const panes = new Map(), subs = new Set();
    /** Clocks that follow each other at an offset (follow()): clock → [{ other, offset }]. */
    const followers = new Map();
    let history = [], scope = readScope(storage), groups = pane => [pane], shownPane = null, mirroring = false;
    /** A followed clock moved (a scrub, a play or pause, a speed): the clocks that follow it do the same at their offset. */
    const mirror = (c, kind) => {
        const links = followers.get(c);
        if (mirroring || !links?.length || !['seek', 'mode', 'rate'].includes(kind))
            return;
        mirroring = true;
        try {
            const t = c.time(), mode = c.mode();
            for (const { other, offset } of links) {
                if (other.rate !== c.rate)
                    other.setRate(c.rate);
                if (t !== null)
                    other.scrub(t + offset);
                if (mode === 'playing')
                    other.play();
                else if (mode === 'paused')
                    other.pause();
            }
        }
        finally {
            mirroring = false;
        }
    };
    const emit = kind => { const e = { kind, mode: bar.mode() }; for (const fn of [...subs])
        fn(e); };
    /** The pane the bar shows: the most recently focused one that has a time source. */
    const barPane = () => history.find(id => (panes.get(id)?.size ?? 0) > 0) ?? null;
    const current = () => { const id = barPane(); return id === null ? null : panes.get(id); };
    /** The bar's pane changed (focus, or a pane gained or lost its sources): the bar's timer follows it. */
    const follow = () => {
        const next = barPane();
        if (next === shownPane)
            return false;
        if (shownPane !== null)
            panes.get(shownPane)?.watch(false);
        shownPane = next;
        if (next !== null)
            panes.get(next).watch(true);
        return true;
    };
    function forPane(id) {
        if (id === undefined || id === null)
            throw Error('a pane clock needs the pane id'); // i18n-ignore: a programming error, never shown to a person
        let c = panes.get(id);
        if (!c) {
            c = createClock({ now, setTimer, clearTimer, frameMs, changed: kind => { mirror(panes.get(id), kind); const moved = follow(); if (id === barPane() || moved)
                    emit(moved ? 'sources' : kind); } });
            panes.set(id, c);
        }
        return c;
    }
    /** The panes a bar action moves: the bar's pane and, by the scope, the others the shell names. */
    const members = () => { const id = barPane(); if (id === null)
        return []; return [...new Set([id, ...(scope === 'pane' ? [] : groups(id, scope) ?? [])])].map(p => panes.get(p)).filter(Boolean); };
    const bar = {
        span: () => current()?.span() ?? null,
        mode: () => current()?.mode() ?? 'none',
        get rate() { return current()?.rate ?? 1; },
        time: () => current()?.time() ?? null,
        at: paneSpan => current()?.at(paneSpan) ?? paneTime(now(), paneSpan, now()),
        sources: () => current()?.sources() ?? [],
        subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
        pause() { for (const c of members())
            c.pause(); },
        play() { for (const c of members())
            c.play(); },
        /** One decision for every pane it moves: the bar's pane's (they stay together). */
        toggle() { const c = current(); if (!c)
            return; const playing = c.wouldPlay(); for (const m of members())
            playing ? m.play() : m.pause(); },
        goLive() { for (const c of members())
            c.goLive(); },
        scrub(t, opts) { for (const c of members())
            c.scrub(t, opts); },
        step(ms) { const t = bar.time(); if (t !== null)
            bar.scrub(t + ms); },
        setRate(rate) { for (const c of members())
            c.setRate(rate); },
        /** The pane that has focus now; the bar follows it when it has a time source. */
        focus(pane) {
            if (pane === undefined || pane === null || history[0] === pane)
                return;
            history = [pane, ...history.filter(p => p !== pane)].slice(0, 64);
            if (follow())
                emit('sources');
        },
        /** The pane the bar shows, or null. */
        barPane,
        scope: () => scope,
        setScope(next) {
            if (!TIME_SCOPES.includes(next) || next === scope)
                return;
            scope = next;
            try {
                storage?.setItem(SCOPE_KEY, next);
            }
            catch { /* private mode: this window only */ }
            emit('scope');
        },
        /** `fn(pane, scope)` → the other panes a bar action moves for that scope ('tab' | 'world'). */
        setGroups(fn) { groups = fn; },
        forPane,
        /**
         * Two pane clocks follow each other: a scrub, play, pause or speed change of either moves the other, `offset` ms
         * apart (b = a + offset). Two recordings of one case from two days, compared from their own starts. → dispose.
         */
        follow(a, b, offset = 0) {
            const add = (x, y, off) => followers.set(x, [...(followers.get(x) ?? []).filter(l => l.other !== y), { other: y, offset: off }]);
            const drop = (x, y) => { const left = (followers.get(x) ?? []).filter(l => l.other !== y); if (left.length)
                followers.set(x, left);
            else
                followers.delete(x); };
            add(a, b, offset);
            add(b, a, -offset);
            return () => { drop(a, b); drop(b, a); };
        },
        /** A pane closed: its clock goes. */
        forget(pane) { const c = panes.get(pane); if (!c)
            return; followers.delete(c); for (const [x, links] of followers)
            followers.set(x, links.filter(l => l.other !== c)); c.dispose(); panes.delete(pane); history = history.filter(p => p !== pane); if (follow())
            emit('sources'); },
        dispose() { for (const c of panes.values())
            c.dispose(); panes.clear(); subs.clear(); followers.clear(); history = []; shownPane = null; }
    };
    return bar;
}

/** The window's clocks, one per pane, and the time bar's view of them. */
export const windowClock = createClocks();

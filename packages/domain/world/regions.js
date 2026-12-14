/**
 * Shell regions (docs/regions.md), the pure half: how a dock drag resolves, what a reveal request changes, and how the
 * shell counts cinema claims. No DOM here; client/regions.js binds it.
 *
 * Region state, as the shell keeps it:
 *   left   { tab, width, collapsed }        collapses to its icon rail
 *   right  { width, collapsed, tab }        the inspector; collapses to the rail of its tabs' icons
 */

/** How far past a dock's minimum a drag must go before the dock collapses, and (from collapsed) how far back out
 * before it returns. One margin both ways is the hysteresis: a pointer resting on the boundary cannot chatter. */
export const DOCK_COLLAPSE_MARGIN = 56;

/** The width of the left and right rails: the docks' tab icons at the window's edges, always shown (owner 2026-11-07).
 *  Matches ComputaCo's 56px icon rail so 38px rounded rail buttons center cleanly on the 62px header band. */
export const RAIL = 56;
/** Each dock's size range and its size while collapsed (0: it vanishes; a left or right dock beside its rail). */
export const DOCKS = Object.freeze({
    left: Object.freeze({ min: 200, max: 520, collapsedSize: 0 }),
    right: Object.freeze({ min: 240, max: 640, collapsedSize: 0 })
});

/** Clamp a requested size into a dock's shown range. */
export function clampDockSize(requested, geo) {
    return Math.max(geo.min, Math.min(geo.max, Math.round(requested)));
}
/** Below this an open dock collapses (never below its collapsed size, or a person could never drag a wide rail shut). */
export function dockCollapseAt(geo) { return Math.max(geo.collapsedSize, geo.min - DOCK_COLLAPSE_MARGIN); }
/** At or above this a collapsed dock reopens: a full margin out from its collapsed size, so a stray pixel on a hidden
 * dock's edge never reopens it. */
export function dockExpandAt(geo) { return geo.collapsedSize + DOCK_COLLAPSE_MARGIN; }

/**
 * One frame, for every dock: the raw size the pointer asks for (any number) and the dock's state at the start of the
 * frame → the state to commit. `size` is always a legal shown size; while collapsed it is the size to come back at.
 * A drag goes through moveDockDrag, which supplies the hysteresis this frame rule needs (see there).
 */
export function resolveDockDrag(requested, current, geo) {
    const size = Number.isFinite(current.size) ? clampDockSize(current.size, geo) : geo.min;
    if (!Number.isFinite(requested))
        return { size, collapsed: !!current.collapsed };
    if (current.collapsed)
        return { size, collapsed: requested < dockExpandAt(geo) };
    return requested < dockCollapseAt(geo) ? { size, collapsed: true } : { size: clampDockSize(requested, geo), collapsed: false };
}
/** A drag in progress: where it measures from, the committed state, and the size to come back at (the dock's size
 * when the drag began — not the minimum it passed through on its way out). */
export function startDockDrag(state, geo) {
    const rest = Number.isFinite(state.size) ? clampDockSize(state.size, geo) : geo.min;
    return { origin: dockHandleValue(state, geo), state: { size: rest, collapsed: !!state.collapsed }, rest };
}
/**
 * Move a drag to `travel` px from where it started (signed so positive grows the dock). Past the collapse point the
 * dock collapses and keeps the size it had when the drag began; pulled a margin back out, it returns at that size.
 * Each change of state rebases the origin so that the new size sits under the pointer (collapsed size on the way in,
 * the restored size on the way out). That is the hysteresis: after either flip the pointer is a full margin or more
 * from the opposite threshold, so a pointer that holds still or wobbles never flips the dock between frames.
 */
export function moveDockDrag(drag, travel, geo) {
    let state = resolveDockDrag(drag.origin + travel, drag.state, geo), origin = drag.origin;
    if (state.collapsed) {
        if (!drag.state.collapsed)
            origin = geo.collapsedSize - travel;
        state = { size: drag.rest, collapsed: true };
    }
    else if (drag.state.collapsed) {
        state = { size: drag.rest, collapsed: false };
        origin = drag.rest - travel;
    }
    return { ...drag, origin, state };
}
/** Where a drag measures from: a collapsed dock from its collapsed size, so the first move never jumps. */
export function dockHandleValue(state, geo) { return state.collapsed ? geo.collapsedSize : state.size; }

const LEFT_TABS = ['nav', 'git'];
/** A tab a pane contributed (`<owner>#<id>`, panels.js panelKey), as opposed to one of the shell's own. */
const isPanelKey = tab => typeof tab === 'string' && tab.includes('#');
/**
 * A reveal request: `region` is 'left' | 'right' (optionally with the tab to show: one of the shell's own, or one a
 * pane contributed). The shell owns open state; this says what a request changes. It never leaves cinema: it keeps a
 * request made in cinema and applies it on the way back (`deferred`). On a phone the docks are drawers over the work.
 * Only the left dock's drawer opens on request (the inspector drawer would cover the selection that it inspects).
 * Returns { left, right, drawer, deferred } — new objects only where something changed.
 */
export function reveal(state, region, { tab = null, phone = false, cinema = false } = {}) {
    let { left, right, drawer = null } = state;
    if (region === 'left') {
        left = { ...left, collapsed: false, ...(tab && (LEFT_TABS.includes(tab) || isPanelKey(tab)) ? { tab } : {}) };
        if (phone && !cinema)
            drawer = 'left';
    }
    else if (region === 'right')
        right = { ...right, collapsed: false, ...(typeof tab === 'string' && tab ? { tab } : {}) };
    else
        throw Error(`unknown region ${region}`);
    return { left, right, drawer, deferred: cinema };
}

/**
 * A pane's panels changed owner (a new document saved under its name is the file's now, `view:<pane>` →
 * `file:<source>:<path>`; a renamed file is its new path's): a region that showed one of its tabs shows the same tab
 * of the new owner. Open state does not change. Returns { left, right } — new objects only where a tab moved.
 */
export function rehome(state, from, to) {
    const move = r => typeof r?.tab === 'string' && from && to && from !== to && r.tab.startsWith(`${from}#`) ? { ...r, tab: `${to}${r.tab.slice(from.length)}` } : r;
    return { left: move(state.left), right: move(state.right) };
}

/**
 * Cinema: the focused pane alone, no docks or strip. The shell counts claims per owner (a pane id). A surface that is
 * worth watching (a live camera, the 3D world view) claims while it is mounted. The invariant: cinema never outlives the
 * claim of the pane it shows. Otherwise the shell is chromeless over a surface with nothing to watch.
 * State: { claims: { [owner]: n }, on: boolean }.
 */
export const noCinema = () => ({ claims: {}, on: false });
export function claimCinema(state, owner, delta) {
    const n = Math.max(0, (state.claims[owner] ?? 0) + delta), claims = { ...state.claims };
    if (n)
        claims[owner] = n;
    else
        delete claims[owner];
    return { ...state, claims };
}
export const cinemaCapable = (state, owner) => (state.claims[owner] ?? 0) > 0;
/** Enter/leave. Cinema refuses to enter unless the focused pane claims it. */
export function setCinema(state, on, focus) {
    const next = !!on && cinemaCapable(state, focus);
    return next === state.on ? state : { ...state, on: next };
}
/** After a render settles: drop cinema if the focused pane no longer claims it (it closed, or focus moved). */
export function settleCinema(state, focus) { return state.on && !cinemaCapable(state, focus) ? { ...state, on: false } : state; }

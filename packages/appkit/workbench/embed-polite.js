/**
 * The embed page's manners in a frame (docs/embeds.md § polite in a frame). The wheel scrolls the page around the frame,
 * not the view, until the visitor takes the pane: by a press in it, or by Tab into it (`commandagi:embed-held`). The press
 * itself works at once (a force drag starts on the first press). Escape, or a press outside the frame (the frame's window
 * loses focus), gives the wheel and the keys back (`commandagi:embed-released`).
 *
 * `robotOnly` (`take=robot`: a stage's ground, the pane under the page's words): untaken, only a press on a robot takes
 * the pane, and that press works at once. Every other press, and a hover off a robot, stay the page's: the view neither
 * orbits nor picks, and the focus that press gives the frame does not take it. Over a robot the cursor says it can be
 * taken (`cursor(on)`), and the parent is told (`commandagi:embed-over { robot }`) so its hint can say so.
 *
 *   politeFrame(window, { tell, robotOnly, onRobot(event) → boolean, cursor(on), unhover() }) → { held() }
 */
/** A press refused off a robot focuses the frame all the same; a focus this soon after it is that press's. */
const REFUSED_FOCUS_MS = 800;
/** What an untaken ground holds back from the view: the rest of a refused press, and any click or menu. */
const HELD_BACK = ['pointerup', 'pointercancel', 'click', 'dblclick', 'contextmenu', 'mousedown', 'mouseup'];

export function politeFrame(win, { tell, robotOnly = false, onRobot = () => false, cursor = () => { }, unhover = () => { } }) {
    const root = win.document.documentElement;
    let held = false, refusedAt = -Infinity, over = false, overFrame = 0;
    const capture = { capture: true };
    function hold(on) {
        if (held === on)
            return;
        held = on;
        root.dataset.held = String(on);
        if (on)
            setOver(false);
        tell(on ? 'commandagi:embed-held' : 'commandagi:embed-released');
    }
    function setOver(on) {
        if (over === on)
            return;
        over = on;
        root.dataset.over = on ? 'robot' : '';
        cursor(on);
        if (!held)
            tell('commandagi:embed-over', { robot: on });
    }
    root.dataset.held = 'false';
    if (robotOnly) {
        win.addEventListener('pointerdown', e => {
            if (held)
                return;
            if (onRobot(e))
                return void hold(true);
            refusedAt = win.performance.now();
            e.preventDefault();
            e.stopImmediatePropagation();
        }, capture);
        for (const type of HELD_BACK)
            win.addEventListener(type, e => {
                if (held)
                    return;
                e.preventDefault();
                e.stopImmediatePropagation();
            }, capture);
        win.addEventListener('pointermove', e => {
            if (held || e.buttons)
                return;
            // Off a robot the view hears nothing (no hover light on a cube it may not take yet).
            if (!over)
                e.stopImmediatePropagation();
            win.cancelAnimationFrame(overFrame);
            overFrame = win.requestAnimationFrame(() => {
                if (held)
                    return;
                setOver(onRobot(e));
                if (!over)
                    unhover();
            });
        }, capture);
        win.addEventListener('pointerleave', () => setOver(false));
    }
    else
        win.addEventListener('pointerdown', () => hold(true), capture);
    win.addEventListener('wheel', e => {
        if (held)
            return;
        // Before the view zooms or a panel scrolls: the page around the frame scrolls by what the wheel turned.
        e.preventDefault();
        e.stopImmediatePropagation();
        const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? win.innerHeight : 1;
        try {
            win.parent.scrollBy({ left: e.deltaX * k, top: e.deltaY * k, behavior: 'instant' });
        }
        catch {
            // Another site's page (an embed share's frame) cannot be scrolled from here: it is told by how much.
            tell('commandagi:embed-wheel', { dx: e.deltaX * k, dy: e.deltaY * k });
        }
    }, { capture: true, passive: false });
    win.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !held)
            return;
        e.preventDefault();
        e.stopImmediatePropagation();
        hold(false);
    }, capture);
    // Focus comes with a press in the pane, or with Tab from the page: either takes it, but not a refused press's.
    win.addEventListener('focus', () => { if (win.performance.now() - refusedAt > REFUSED_FOCUS_MS)
        hold(true); });
    win.addEventListener('blur', () => hold(false));
    return { held: () => held };
}

/**
 * Shared native non-passive trackpad pinch-zoom and two-finger pan helper for vanilla
 * workbench editors (`editors/*.js`, `scene.js`, `graph-view.js`).
 *
 * Always calls `preventDefault()` on pinch (`ctrlKey`/`metaKey` + `wheel` and Safari
 * `gesturestart`/`gesturechange`/`gestureend`) so the browser never zooms the entire page.
 */
function normalizeDelta(e) {
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    return { dx: e.deltaX * scale, dy: e.deltaY * scale };
}

function clampFactor(factor) {
    if (!Number.isFinite(factor) || factor <= 0)
        return 1;
    return Math.max(0.5, Math.min(2, factor));
}

/**
 * @param {EventTarget} el
 * @param {{
 *   onZoom?: (factor: number, cursor: { clientX: number, clientY: number }, event: Event) => void,
 *   onPan?: (dx: number, dy: number, event: WheelEvent) => void,
 *   zoomWithoutModifier?: boolean,
 *   pinchSensitivity?: number,
 *   wheelSensitivity?: number,
 *   shouldHandle?: (event: Event) => boolean,
 * }} options
 * @returns {() => void}
 */
export function attachTrackpadGestures(el, options = {}) {
    let gestureActive = false;
    let lastGestureScale = 1;
    const pinchSens = options.pinchSensitivity ?? 0.01;
    const wheelSens = options.wheelSensitivity ?? 0.0025;

    const onWheel = e => {
        if (options.shouldHandle && !options.shouldHandle(e))
            return;
        const isPinch = e.ctrlKey || e.metaKey;
        const { dx, dy } = normalizeDelta(e);
        if (isPinch) {
            e.preventDefault();
            if (gestureActive)
                return;
            if (options.onZoom && dy !== 0) {
                options.onZoom(clampFactor(Math.exp(-dy * pinchSens)), { clientX: e.clientX, clientY: e.clientY }, e);
            }
            return;
        }
        if (options.onPan) {
            if (dx === 0 && dy === 0)
                return;
            e.preventDefault();
            options.onPan(-dx, -dy, e);
            return;
        }
        if (options.zoomWithoutModifier && options.onZoom) {
            if (dy === 0)
                return;
            e.preventDefault();
            options.onZoom(clampFactor(Math.exp(-dy * wheelSens)), { clientX: e.clientX, clientY: e.clientY }, e);
        }
    };

    const onGestureStart = e => {
        if (options.shouldHandle && !options.shouldHandle(e))
            return;
        e.preventDefault();
        gestureActive = true;
        lastGestureScale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
    };

    const onGestureChange = e => {
        if (options.shouldHandle && !options.shouldHandle(e))
            return;
        e.preventDefault();
        if (!options.onZoom)
            return;
        const scale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
        const factor = clampFactor(scale / (lastGestureScale || 1));
        lastGestureScale = scale;
        if (factor !== 1)
            options.onZoom(factor, { clientX: e.clientX ?? 0, clientY: e.clientY ?? 0 }, e);
    };

    const onGestureEnd = e => {
        if (options.shouldHandle && !options.shouldHandle(e))
            return;
        e.preventDefault();
        gestureActive = false;
        lastGestureScale = 1;
    };

    const opts = { passive: false };
    el.addEventListener('wheel', onWheel, opts);
    el.addEventListener('gesturestart', onGestureStart, opts);
    el.addEventListener('gesturechange', onGestureChange, opts);
    el.addEventListener('gestureend', onGestureEnd, opts);
    return () => {
        el.removeEventListener('wheel', onWheel, opts);
        el.removeEventListener('gesturestart', onGestureStart, opts);
        el.removeEventListener('gesturechange', onGestureChange, opts);
        el.removeEventListener('gestureend', onGestureEnd, opts);
    };
}

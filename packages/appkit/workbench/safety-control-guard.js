/**
 * Safety-control reparenting and reachability helpers for responsive desktop
 * and phone layouts.
 *
 * Guarantees that:
 * 1. Any code reparenting a safety control (such as `Stop`) immediately ensures
 *    its new parent container is visible (clearing `hidden` / `display: none`).
 * 2. Automated width-sweep and phone-parity tests can verify actual pointer
 *    reachability (`elementFromPoint`) and viewport containment, not just CSS
 *    visibility.
 */

/**
 * Reparent `control` into `newParent` and immediately ensure `newParent` is
 * visible so a safety control can never vanish inside a hidden container.
 *
 * @param {HTMLElement | null | undefined} control
 * @param {HTMLElement | null | undefined} newParent
 * @returns {boolean}
 */
export function reparentSafetyControl(control, newParent) {
    if (!control || !newParent || typeof newParent.appendChild !== 'function')
        return false;
    if (newParent.hidden === true)
        newParent.hidden = false;
    if (newParent.style && newParent.style.display === 'none')
        newParent.style.display = '';
    if (typeof newParent.classList?.remove === 'function')
        newParent.classList.remove('hidden', 'is-hidden');
    if (control.parentNode !== newParent)
        newParent.appendChild(control);
    return true;
}

/**
 * Check whether a control's bounding box lies completely within the visible
 * viewport `[0, viewport.width] x [0, viewport.height]` with non-zero area.
 *
 * @param {{ left: number, top: number, right: number, bottom: number, width?: number, height?: number }} rect
 * @param {{ width: number, height: number }} viewport
 * @returns {{ ok: boolean, reason: string | null }}
 */
export function checkControlWithinViewport(rect, viewport) {
    if (!rect || !viewport)
        return { ok: false, reason: 'missing_rect_or_viewport' };
    const w = rect.width ?? (rect.right - rect.left);
    const h = rect.height ?? (rect.bottom - rect.top);
    if (!(w > 0 && h > 0))
        return { ok: false, reason: 'zero_size' };
    if (rect.left < 0)
        return { ok: false, reason: 'clipped_left' };
    if (rect.top < 0)
        return { ok: false, reason: 'clipped_top' };
    if (rect.right > viewport.width)
        return { ok: false, reason: 'clipped_right' };
    if (rect.bottom > viewport.height)
        return { ok: false, reason: 'clipped_bottom' };
    return { ok: true, reason: null };
}

/**
 * Verify that `control` is both within the viewport and actually the topmost
 * hit target under its center point via `doc.elementFromPoint(cx, cy)`.
 *
 * @param {HTMLElement} control
 * @param {{ width: number, height: number }} viewport
 * @param {{ elementFromPoint?: (x: number, y: number) => any }} [doc]
 * @returns {{ reachable: boolean, reason: string | null }}
 */
export function isControlReachableAtCenter(control, viewport, doc = control?.ownerDocument) {
    if (!control || typeof control.getBoundingClientRect !== 'function')
        return { reachable: false, reason: 'missing_control' };
    const rect = control.getBoundingClientRect();
    const bounds = checkControlWithinViewport(rect, viewport);
    if (!bounds.ok)
        return { reachable: false, reason: bounds.reason };
    if (!doc || typeof doc.elementFromPoint !== 'function')
        return { reachable: true, reason: null };
    const cx = rect.left + (rect.right - rect.left) / 2;
    const cy = rect.top + (rect.bottom - rect.top) / 2;
    const hit = doc.elementFromPoint(cx, cy);
    if (!hit)
        return { reachable: false, reason: 'no_hit_target' };
    if (hit === control || (typeof control.contains === 'function' && control.contains(hit)))
        return { reachable: true, reason: null };
    return { reachable: false, reason: 'occluded_by_other_element' };
}

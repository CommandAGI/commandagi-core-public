/**
 * Fixed-position popover placement helper that compensates for transformed
 * `<dialog>` or ancestor containing blocks.
 *
 * When an ancestor (such as an animated `<dialog>` with a filled `transform`)
 * establishes a containing block for `position: fixed`, CSS `left: 0; top: 0`
 * lands at the ancestor's origin rather than the viewport's. Subtracting the
 * measured host fixed origin keeps custom select/listbox popovers anchored
 * directly to their trigger without clipping or corner offset.
 */

/**
 * Measure where `position: fixed; left: 0; top: 0` actually lands inside `host`
 * relative to the viewport. Returns `{ x: 0, y: 0 }` when `host` is not a
 * transformed containing block or in non-DOM environments.
 *
 * @param {HTMLElement | null | undefined} host
 * @returns {{ x: number, y: number }}
 */
export function measureHostFixedOrigin(host) {
    if (!host || typeof host.ownerDocument?.createElement !== 'function')
        return { x: 0, y: 0 };
    const probe = host.ownerDocument.createElement('div');
    probe.style.position = 'fixed';
    probe.style.left = '0px';
    probe.style.top = '0px';
    probe.style.width = '0px';
    probe.style.height = '0px';
    probe.style.pointerEvents = 'none';
    probe.style.visibility = 'hidden';
    host.appendChild(probe);
    try {
        const rect = probe.getBoundingClientRect();
        return {
            x: Number.isFinite(rect?.left) ? rect.left : 0,
            y: Number.isFinite(rect?.top) ? rect.top : 0,
        };
    }
    finally {
        probe.remove();
    }
}

/**
 * Compute viewport-clamped `left`, `top`, `maxHeight`, and `placement`
 * (`'below' | 'above'`) for a fixed-position popover, subtracting any
 * `hostFixedOrigin` offset from a transformed ancestor.
 *
 * @param {{
 *   anchorRect: { left: number, top: number, bottom: number, width: number, height?: number },
 *   popoverSize: { width: number, height: number },
 *   viewport: { width: number, height: number },
 *   hostFixedOrigin?: { x: number, y: number },
 *   gap?: number,
 *   margin?: number,
 * }} params
 * @returns {{ left: number, top: number, maxHeight: number, placement: 'below' | 'above' }}
 */
export function computeFixedPopoverPosition({
    anchorRect,
    popoverSize,
    viewport,
    hostFixedOrigin = { x: 0, y: 0 },
    gap = 4,
    margin = 8,
}) {
    const originX = Number.isFinite(hostFixedOrigin?.x) ? hostFixedOrigin.x : 0;
    const originY = Number.isFinite(hostFixedOrigin?.y) ? hostFixedOrigin.y : 0;
    const vw = Math.max(0, Number(viewport?.width) || 0);
    const vh = Math.max(0, Number(viewport?.height) || 0);
    const width = Math.max(0, Number(popoverSize?.width) || 0);
    const height = Math.max(0, Number(popoverSize?.height) || 0);

    const spaceBelow = Math.max(0, vh - anchorRect.bottom - gap - margin);
    const spaceAbove = Math.max(0, anchorRect.top - gap - margin);
    const openAbove = spaceBelow < height && spaceAbove > spaceBelow;
    const placement = openAbove ? 'above' : 'below';
    const availableHeight = openAbove ? spaceAbove : spaceBelow;
    const effectiveHeight = Math.min(height, availableHeight);

    const rawTop = openAbove
        ? anchorRect.top - gap - effectiveHeight
        : anchorRect.bottom + gap;
    const clampedTop = Math.max(margin, Math.min(rawTop, Math.max(margin, vh - margin - effectiveHeight)));
    const clampedLeft = Math.max(margin, Math.min(anchorRect.left, Math.max(margin, vw - margin - width)));

    return {
        left: clampedLeft - originX,
        top: clampedTop - originY,
        maxHeight: Math.max(0, availableHeight),
        placement,
    };
}

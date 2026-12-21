/**
 * Non-hijacking scroll-pinning and Alt+Up/Down message-jump helpers for thread views.
 *
 * Pure, zero-dependency workbench module. Tracks whether the viewport is pinned
 * to the bottom of a live thread so streaming or incoming messages auto-scroll
 * ONLY while pinned, and accumulate an unread count without hijacking scroll
 * while the user is reading earlier history.
 */

export const DEFAULT_BOTTOM_THRESHOLD_PX = 48;

/**
 * Create an initial scroll-pin state.
 *
 * @param {{ pinned?: boolean, unreadCount?: number, bottomThresholdPx?: number }} [opts]
 * @returns {{ pinned: boolean, unreadCount: number, bottomThresholdPx: number }}
 */
export function createScrollPinState(opts = {}) {
    const src = opts && typeof opts === 'object' ? opts : {};
    const pinned = typeof src.pinned === 'boolean' ? src.pinned : true;
    const unreadCount = Number.isFinite(src.unreadCount) && src.unreadCount > 0
        ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(src.unreadCount))
        : 0;
    const bottomThresholdPx = Number.isFinite(src.bottomThresholdPx) && src.bottomThresholdPx >= 0
        ? src.bottomThresholdPx
        : DEFAULT_BOTTOM_THRESHOLD_PX;
    return { pinned, unreadCount, bottomThresholdPx };
}

/**
 * Update scroll-pin state in response to a user scroll event.
 *
 * Unpins immediately if the viewport's distance from the bottom exceeds
 * `bottomThresholdPx`. Re-pins and resets `unreadCount` to 0 when the user
 * scrolls back within `bottomThresholdPx` of the bottom.
 *
 * @param {{ pinned: boolean, unreadCount: number, bottomThresholdPx: number }} state
 * @param {{ scrollTop: number, scrollHeight: number, clientHeight: number }} metrics
 * @returns {{ pinned: boolean, unreadCount: number, bottomThresholdPx: number }}
 */
export function onUserScroll(state, metrics) {
    const base = createScrollPinState(state);
    if (!metrics || typeof metrics !== 'object')
        return base;
    const { scrollTop, scrollHeight, clientHeight } = metrics;
    if (
        !Number.isFinite(scrollTop)
        || !Number.isFinite(scrollHeight)
        || !Number.isFinite(clientHeight)
        || scrollHeight < 0
        || clientHeight <= 0
    ) {
        return base;
    }

    const distanceFromBottom = Math.max(0, scrollHeight - (scrollTop + clientHeight));
    if (distanceFromBottom > base.bottomThresholdPx) {
        return {
            pinned: false,
            unreadCount: base.unreadCount,
            bottomThresholdPx: base.bottomThresholdPx,
        };
    }

    return {
        pinned: true,
        unreadCount: 0,
        bottomThresholdPx: base.bottomThresholdPx,
    };
}

/**
 * Handle arrival of new messages without hijacking the user's scroll position.
 *
 * When `pinned` is true and `count > 0`, signals `shouldScrollToBottom: true`.
 * When `pinned` is false, increments `unreadCount` by `count` and returns
 * `shouldScrollToBottom: false`.
 *
 * @param {{ pinned: boolean, unreadCount: number, bottomThresholdPx: number }} state
 * @param {number} [count=1]
 * @returns {{ state: { pinned: boolean, unreadCount: number, bottomThresholdPx: number }, shouldScrollToBottom: boolean }}
 */
export function onNewMessages(state, count = 1) {
    const base = createScrollPinState(state);
    const delta = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    if (delta === 0)
        return { state: base, shouldScrollToBottom: false };

    if (base.pinned) {
        return {
            state: {
                pinned: true,
                unreadCount: 0,
                bottomThresholdPx: base.bottomThresholdPx,
            },
            shouldScrollToBottom: true,
        };
    }

    return {
        state: {
            pinned: false,
            unreadCount: Math.min(Number.MAX_SAFE_INTEGER, base.unreadCount + delta),
            bottomThresholdPx: base.bottomThresholdPx,
        },
        shouldScrollToBottom: false,
    };
}

/**
 * Explicitly jump back to the bottom of the thread, re-pinning and clearing unread count.
 *
 * @param {{ pinned: boolean, unreadCount: number, bottomThresholdPx: number }} state
 * @returns {{ state: { pinned: boolean, unreadCount: number, bottomThresholdPx: number }, shouldScrollToBottom: boolean }}
 */
export function jumpToBottom(state) {
    const base = createScrollPinState(state);
    return {
        state: {
            pinned: true,
            unreadCount: 0,
            bottomThresholdPx: base.bottomThresholdPx,
        },
        shouldScrollToBottom: true,
    };
}

/**
 * Resolve the target message index for `Alt+Up` (`'prev'`) and `Alt+Down` (`'next'`)
 * turn navigation, clamped to `[0, totalMessages - 1]`.
 *
 * Returns `-1` when `totalMessages <= 0` or not finite.
 *
 * @param {number | null | undefined} currentIndex
 * @param {number} totalMessages
 * @param {'prev' | 'next'} direction
 * @returns {number}
 */
export function resolveMessageJumpIndex(currentIndex, totalMessages, direction) {
    const count = Math.floor(totalMessages);
    if (!Number.isFinite(totalMessages) || count <= 0)
        return -1;

    const last = count - 1;
    const hasCurrent = Number.isFinite(currentIndex) && currentIndex >= 0;

    if (direction === 'prev') {
        if (!hasCurrent)
            return last;
        const target = Math.floor(currentIndex) - 1;
        return Math.max(0, Math.min(last, target));
    }

    if (direction === 'next') {
        if (!hasCurrent)
            return 0;
        const target = Math.floor(currentIndex) + 1;
        return Math.max(0, Math.min(last, target));
    }

    if (!hasCurrent)
        return -1;
    return Math.max(0, Math.min(last, Math.floor(currentIndex)));
}

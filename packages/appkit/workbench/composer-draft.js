/**
 * Thread composer draft persistence with a resurrection guard.
 *
 * Draft keys include both `threadId` and `lastSentMessageId`. Sending clears
 * every draft key for that `threadId`, and any advance in `lastSentMessageId`
 * isolates subsequent drafts from older pre-send entries so already-sent text
 * cannot resurrect on stale hydration or fast tab switches.
 */

const KEY_PREFIX = 'commandagi:composer-draft:';

function normalizeId(value) {
    if (value === null || value === undefined)
        return '';
    return String(value).trim();
}

function threadPrefix(threadId) {
    const id = normalizeId(threadId);
    if (!id)
        return '';
    return `${KEY_PREFIX}${encodeURIComponent(id)}:`;
}

/**
 * Build the storage key for a composer draft scoped to `threadId` and the
 * latest sent message ID (`lastSentMessageId`). Returns `''` when `threadId`
 * is empty.
 */
export function draftStorageKey(threadId, lastSentMessageId = '') {
    const prefix = threadPrefix(threadId);
    if (!prefix)
        return '';
    const sent = normalizeId(lastSentMessageId);
    return `${prefix}${encodeURIComponent(sent || '0')}`;
}

/**
 * Persist a composer draft for `(threadId, lastSentMessageId)`. Storing empty
 * or non-string text removes the scoped draft key instead of saving blanks.
 */
export function saveComposerDraft(storage, threadId, lastSentMessageId, text) {
    const key = draftStorageKey(threadId, lastSentMessageId);
    if (!storage || !key)
        return false;
    try {
        if (typeof text !== 'string' || text.length === 0) {
            storage.removeItem?.(key);
            return false;
        }
        storage.setItem?.(key, text);
        return true;
    }
    catch {
        return false;
    }
}

/**
 * Load the composer draft for the exact `(threadId, lastSentMessageId)` key.
 * Returns `''` if missing or when `lastSentMessageId` has advanced past an
 * older saved draft.
 */
export function loadComposerDraft(storage, threadId, lastSentMessageId) {
    const key = draftStorageKey(threadId, lastSentMessageId);
    if (!storage || !key)
        return '';
    try {
        const value = storage.getItem?.(key);
        return typeof value === 'string' ? value : '';
    }
    catch {
        return '';
    }
}

/**
 * Remove every stored draft key belonging to `threadId` (current and older
 * `lastSentMessageId` revisions). Call on send so an already-sent draft can
 * never resurrect on stale hydration or fast tab switches.
 */
export function clearComposerDraft(storage, threadId) {
    const prefix = threadPrefix(threadId);
    if (!storage || !prefix)
        return 0;
    try {
        const keys = [];
        const len = typeof storage.length === 'number' ? storage.length : 0;
        for (let i = 0; i < len; i++) {
            const k = storage.key?.(i);
            if (typeof k === 'string' && k.startsWith(prefix))
                keys.push(k);
        }
        for (const k of keys)
            storage.removeItem?.(k);
        return keys.length;
    }
    catch {
        return 0;
    }
}

function normalizeDraftText(value) {
    if (typeof value !== 'string')
        return '';
    return value.trim().replace(/\s+/g, ' ');
}

/**
 * Return `true` only when `draft` matches a sent or queued message exactly
 * after whitespace normalization (`draft.trim().replace(/\s+/g, ' ')`).
 * Never uses substring matching so short drafts like "ok", "yes", or "check"
 * are never wiped when a longer message happens to contain them.
 */
export function shouldPurgeComposerDraft(draft, sentOrQueuedMessages) {
    const normalizedDraft = normalizeDraftText(draft);
    if (!normalizedDraft || !Array.isArray(sentOrQueuedMessages) || sentOrQueuedMessages.length === 0)
        return false;
    for (const entry of sentOrQueuedMessages) {
        const msg = typeof entry === 'string'
            ? entry
            : (entry && typeof entry === 'object' && typeof entry.text === 'string' ? entry.text : null);
        if (msg === null)
            continue;
        if (normalizeDraftText(msg) === normalizedDraft)
            return true;
    }
    return false;
}

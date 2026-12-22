/**
 * Pinned active thread trees with clear status dot tokens.
 *
 * Pure, zero-dependency workbench module. Groups non-paused child threads
 * (`parentId` / `parentThreadId`) strictly under their parent in the active
 * tree so idle-but-non-paused children are NEVER demoted into a flat "Recent"
 * list. Paused and archived threads are separated cleanly.
 *
 * Cycle-safe and iterative so 50+ (or 5,000+) deep or cyclic hierarchies
 * never infinite-loop or overflow the call stack.
 */

const PAUSED_STATUSES = new Set([
    'paused',
    'archived',
    'archive',
    'suspended',
]);

const COMPLETED_STATUSES = new Set([
    'completed',
    'complete',
    'done',
    'finished',
]);

// i18n-ignore: canonical wire status tokens matched against thread.status/state, not UI copy
const ATTENTION_STATUSES = new Set([
    'waiting',
    'blocked',
    'failed',
    'fail',
    'error',
    'errored',
    'halt',
    'halted',
    'escalate',
    'escalated',
    'needs_attention',
    'needs-attention',
    'attention',
    'stalled',
    'backing_off',
    'backing off',
    'at_limit',
    'at its limit',
    'over_cap',
    'over its cap',
    'warn',
    'warning',
]);

const RUNNING_STATUSES = new Set([
    'running',
    'active',
    'working',
    'live',
    'streaming',
    'executing',
    'busy',
    'in_progress',
    'in-progress',
]);

const ATTENTION_SEVERITIES = new Set(['halt', 'escalate', 'warn']);

const STATUS_DOT_COLOR = Object.freeze({
    running: 'green',
    attention: 'yellow',
    idle: 'grey',
    paused: 'grey',
});

const ACTIVE_STATUS_RANK = Object.freeze({
    attention: 0,
    running: 1,
    idle: 2,
});

function nonEmptyString(value) {
    if (typeof value !== 'string')
        return '';
    const trimmed = value.trim();
    return trimmed;
}

function firstText(...values) {
    for (const v of values) {
        const s = nonEmptyString(v);
        if (s)
            return s;
    }
    return '';
}

function toEpochMs(value) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed))
            return parsed;
    }
    return 0;
}

function idText(value) {
    const s = nonEmptyString(value);
    if (s)
        return s;
    if (typeof value === 'number' && Number.isFinite(value))
        return String(value);
    return '';
}

function threadIdOf(raw) {
    return idText(raw.id) || idText(raw.threadId) || idText(raw.thread_id);
}

function parentIdOf(raw, ownId) {
    const parent = idText(raw.parentId)
        || idText(raw.parentThreadId)
        || idText(raw.parent_thread_id)
        || idText(raw.parent_id)
        || idText(raw.parent?.id);
    if (!parent || parent === ownId)
        return null;
    return parent;
}

function isThreadPaused(raw, status) {
    const archivedFlag = raw.archived ?? raw.isArchived ?? raw.is_archived;
    const pausedFlag = raw.paused ?? raw.isPaused ?? raw.is_paused;

    if (archivedFlag === true || pausedFlag === true)
        return true;

    const hasArchivedAt = Boolean(raw.archivedAt || raw.archived_at);
    const hasPausedAt = Boolean(raw.pausedAt || raw.paused_at);

    if (hasArchivedAt && archivedFlag !== false)
        return true;
    if (hasPausedAt && pausedFlag !== false)
        return true;

    if (status === 'paused' || status === 'suspended')
        return pausedFlag !== false;
    if (status === 'archived' || status === 'archive')
        return archivedFlag !== false;

    return PAUSED_STATUSES.has(status) && pausedFlag !== false && archivedFlag !== false;
}

/**
 * Determine a thread's canonical status dot token (`'running'`, `'attention'`,
 * `'idle'`, or `'paused'`) and color token (`'green'`, `'yellow'`, or `'grey'`).
 */
export function threadStatusDot(thread) {
    if (!thread || typeof thread !== 'object')
        return 'idle';
    const status = firstText(thread.status, thread.state).toLowerCase();
    if (isThreadPaused(thread, status))
        return 'paused';

    const severity = firstText(thread.attentionSeverity, thread.attention_severity, thread.severity).toLowerCase();
    if (
        thread.needsAttention === true
        || thread.needs_attention === true
        || thread.blocked === true
        || thread.hasError === true
        || ATTENTION_SEVERITIES.has(severity)
        || ATTENTION_STATUSES.has(status)
    ) {
        return 'attention';
    }

    if (
        RUNNING_STATUSES.has(status)
        || thread.running === true
        || thread.isRunning === true
        || thread.live === true
    ) {
        return 'running';
    }

    return 'idle';
}

function compareIds(a, b) {
    if (a === b)
        return 0;
    return a < b ? -1 : 1;
}

function compareActiveEntries(a, b) {
    const rankDiff = ACTIVE_STATUS_RANK[a.statusDot] - ACTIVE_STATUS_RANK[b.statusDot];
    if (rankDiff !== 0)
        return rankDiff;
    if (a.updatedAt !== b.updatedAt)
        return b.updatedAt - a.updatedAt;
    return compareIds(a.id, b.id);
}

function comparePausedEntries(a, b) {
    if (a.updatedAt !== b.updatedAt)
        return b.updatedAt - a.updatedAt;
    return compareIds(a.id, b.id);
}

function isDemotableFanoutWorker(node) {
    if (node.coordinatorDepth < 3)
        return false;
    if (node.statusDot !== 'idle')
        return false;
    const raw = node.thread;
    const isEphemeral = Boolean(raw?.ephemeral === true || raw?.isEphemeral === true || raw?.is_ephemeral === true);
    const isCompleted = COMPLETED_STATUSES.has(node.status)
        || raw?.completed === true
        || raw?.done === true
        || raw?.finished === true;
    return isEphemeral || isCompleted;
}

function makeNode(entry, depth, cycleBroken) {
    return {
        id: entry.id,
        parentId: entry.parentId,
        title: entry.title,
        status: entry.status,
        statusDot: entry.statusDot,
        statusColor: STATUS_DOT_COLOR[entry.statusDot],
        paused: entry.paused,
        archived: entry.archived,
        pinned: !entry.paused,
        depth,
        coordinatorDepth: depth,
        ...(cycleBroken ? { cycleBroken: true } : {}),
        updatedAt: entry.updatedAt,
        thread: entry.raw,
        children: [],
        subtreeCounts: {
            total: 0,
            running: 0,
            attention: 0,
            idle: 0,
        },
    };
}

function addSubtreeCounts(parentNode, childNode) {
    parentNode.subtreeCounts.total += 1 + childNode.subtreeCounts.total;
    parentNode.subtreeCounts.running += (childNode.statusDot === 'running' ? 1 : 0) + childNode.subtreeCounts.running;
    parentNode.subtreeCounts.attention += (childNode.statusDot === 'attention' ? 1 : 0) + childNode.subtreeCounts.attention;
    parentNode.subtreeCounts.idle += (childNode.statusDot === 'idle' ? 1 : 0) + childNode.subtreeCounts.idle;
}

/**
 * Build a cycle-safe pinned active thread tree and separated paused/archived list.
 *
 * All non-paused children (`parentId` / `parentThreadId`) remain strictly pinned under
 * their active parent regardless of depth or whether the child is running,
 * waiting/blocked/failed, or idle/held, so subagents never hop back and forth between
 * "Recent" and their parent subsection. Active children whose parent is missing or
 * paused are promoted to top-level `active` roots. Callers may optionally pass
 * `{ demoteCompletedDepth3: true }` to demote idle completed/ephemeral depth >= 3
 * workers into `recent`.
 *
 * @param {Array<object>} threads
 * @param {{ demoteCompletedDepth3?: boolean }} [options]
 * @returns {{
 *   active: Array<object>,
 *   recent: Array<object>,
 *   paused: Array<object>,
 *   counts: { total: number, active: number, running: number, attention: number, idle: number, paused: number },
 * }}
 */
export function buildPinnedThreadTree(threads, options = {}) {
    const demoteCompletedDepth3 = options?.demoteCompletedDepth3 === true;
    const counts = { total: 0, active: 0, running: 0, attention: 0, idle: 0, paused: 0 };
    if (!Array.isArray(threads) || threads.length === 0)
        return { active: [], recent: [], paused: [], counts };

    const activeById = new Map();
    const pausedEntries = [];
    const seenIds = new Set();

    for (const raw of threads) {
        if (!raw || typeof raw !== 'object')
            continue;
        const id = threadIdOf(raw);
        if (!id || seenIds.has(id))
            continue;
        seenIds.add(id);

        const status = firstText(raw.status, raw.state).toLowerCase();
        const statusDot = threadStatusDot(raw);
        const paused = statusDot === 'paused';
        const archivedFlag = raw.archived ?? raw.isArchived ?? raw.is_archived;
        const archived = Boolean(
            archivedFlag === true
            || (archivedFlag !== false && (
                raw.archivedAt
                || raw.archived_at
                || status === 'archived'
                || status === 'archive'
            )),
        );
        const entry = {
            id,
            parentId: parentIdOf(raw, id),
            title: firstText(raw.displayName, raw.display_name, raw.title, raw.name, id),
            status: status || (paused ? 'paused' : 'idle'),
            statusDot,
            paused,
            archived,
            updatedAt: toEpochMs(
                raw.updatedAt ?? raw.updated_at ?? raw.lastAt ?? raw.last_at ?? raw.updated ?? raw.createdAt ?? raw.created_at ?? raw.t,
            ),
            raw,
        };

        counts.total++;
        counts[statusDot]++;
        if (paused) {
            pausedEntries.push(entry);
        }
        else {
            counts.active++;
            activeById.set(id, entry);
        }
    }

    const childrenByParent = new Map();
    const rootEntries = [];

    for (const entry of activeById.values()) {
        if (entry.parentId && activeById.has(entry.parentId)) {
            let list = childrenByParent.get(entry.parentId);
            if (!list) {
                list = [];
                childrenByParent.set(entry.parentId, list);
            }
            list.push(entry);
        }
        else {
            rootEntries.push(entry);
        }
    }

    rootEntries.sort(compareActiveEntries);
    for (const list of childrenByParent.values())
        list.sort(compareActiveEntries);

    const visited = new Set();
    const active = [];
    const recent = [];

    const materializeSubtree = (rootEntry, cycleBroken) => {
        if (visited.has(rootEntry.id))
            return null;
        const rootNode = makeNode(rootEntry, 0, cycleBroken);
        visited.add(rootEntry.id);

        /** Post-order iterative build so `subtreeCounts` aggregate bottom-up without recursion limits. */
        const stack = [{ node: rootNode, entry: rootEntry, childIndex: 0 }];
        while (stack.length > 0) {
            const frame = stack[stack.length - 1];
            const kids = childrenByParent.get(frame.entry.id);
            if (!kids || frame.childIndex >= kids.length) {
                stack.pop();
                if (stack.length > 0) {
                    const parentNode = stack[stack.length - 1].node;
                    const childNode = frame.node;
                    if (
                        demoteCompletedDepth3
                        && isDemotableFanoutWorker(childNode)
                        && childNode.subtreeCounts.running === 0
                        && childNode.subtreeCounts.attention === 0
                    ) {
                        childNode.pinned = false;
                        recent.push(childNode);
                        counts.active -= 1 + childNode.subtreeCounts.total;
                    }
                    else {
                        parentNode.children.push(childNode);
                        addSubtreeCounts(parentNode, childNode);
                    }
                }
                continue;
            }
            const nextEntry = kids[frame.childIndex++];
            if (visited.has(nextEntry.id)) {
                frame.node.cycleBroken = true;
                continue;
            }
            visited.add(nextEntry.id);
            const childNode = makeNode(nextEntry, frame.node.depth + 1, false);
            stack.push({ node: childNode, entry: nextEntry, childIndex: 0 });
        }

        return rootNode;
    };

    for (const rootEntry of rootEntries) {
        const node = materializeSubtree(rootEntry, false);
        if (node)
            active.push(node);
    }

    // Any remaining unvisited active thread participates in (or hangs off) a cycle.
    // Iteratively peel out-degree-0 leaves so only actual cycle members are broken into roots;
    // non-cycle descendants stay attached under their cycle parent without `cycleBroken: true`.
    if (visited.size < activeById.size) {
        const remaining = [];
        const remainingIds = new Set();
        for (const entry of activeById.values()) {
            if (!visited.has(entry.id)) {
                remaining.push(entry);
                remainingIds.add(entry.id);
            }
        }
        const outDegree = new Map();
        const queue = [];
        for (const entry of remaining) {
            const kids = childrenByParent.get(entry.id);
            let deg = 0;
            if (kids) {
                for (const kid of kids) {
                    if (remainingIds.has(kid.id))
                        deg++;
                }
            }
            outDegree.set(entry.id, deg);
            if (deg === 0)
                queue.push(entry);
        }
        const nonCycleIds = new Set();
        for (let qIdx = 0; qIdx < queue.length; qIdx++) {
            const leaf = queue[qIdx];
            nonCycleIds.add(leaf.id);
            if (leaf.parentId && remainingIds.has(leaf.parentId)) {
                const nextDeg = outDegree.get(leaf.parentId) - 1;
                outDegree.set(leaf.parentId, nextDeg);
                if (nextDeg === 0)
                    queue.push(activeById.get(leaf.parentId));
            }
        }
        remaining.sort(compareActiveEntries);
        for (const entry of remaining) {
            if (visited.has(entry.id) || nonCycleIds.has(entry.id))
                continue;
            const node = materializeSubtree(entry, true);
            if (node)
                active.push(node);
        }
    }

    recent.sort(comparePausedEntries);
    pausedEntries.sort(comparePausedEntries);
    const paused = pausedEntries.map(entry => makeNode(entry, 0, false));

    return { active, recent, paused, counts };
}

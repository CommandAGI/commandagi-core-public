/**
 * Universal artifact ontology, human-facing display labels, and scale-ready
 * "needs a look" ordering for CommandAGI entities.
 *
 * Pure, zero-dependency domain module shared by the workbench shell, platform
 * workers, and local tooling.
 */

export const ARTIFACT_KINDS = Object.freeze([
    'thread',
    'agent',
    'run',
    'world',
    'device',
    'computer',
    'objective',
    'file',
    'playbook',
    'profile',
]);

export const ATTENTION_SEVERITIES = Object.freeze(['halt', 'escalate', 'warn', 'info']);

const KIND_SET = new Set(ARTIFACT_KINDS);

const SEVERITY_RANK = Object.freeze({
    halt: 0,
    escalate: 1,
    warn: 2,
    info: 3,
});

const UNSPECIFIED_SEVERITY_RANK = 4;

const ATTENTION_STATUSES = new Set([
    'blocked',
    'halted',
    'escalated',
    'needs_attention',
    'needs-attention',
    'attention',
    'error',
    'failed',
    'stalled',
]);

function firstText(...values) {
    for (const v of values) {
        if (typeof v === 'string') {
            const trimmed = v.trim();
            if (trimmed)
                return trimmed;
        }
    }
    return '';
}

function preserveString(...values) {
    for (const v of values) {
        if (typeof v === 'string' && v.length > 0)
            return v;
    }
    return '';
}

function inferKindFromPrefix(value) {
    if (typeof value !== 'string' || !value)
        return null;
    const match = /^([a-z]+):/i.exec(value);
    if (!match)
        return null;
    const prefix = match[1].toLowerCase();
    return KIND_SET.has(prefix) ? prefix : null;
}

function resolveKind(raw, id, uri) {
    const explicit = firstText(raw.kind, raw.artifactKind, raw.artifact_kind, raw.type).toLowerCase();
    if (KIND_SET.has(explicit))
        return explicit;
    return inferKindFromPrefix(uri) ?? inferKindFromPrefix(id) ?? 'file';
}

function resolveSeverity(raw) {
    const value = firstText(raw.attentionSeverity, raw.attention_severity, raw.severity).toLowerCase();
    return Object.prototype.hasOwnProperty.call(SEVERITY_RANK, value) ? value : null;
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

function severityRank(severity) {
    return severity && Object.prototype.hasOwnProperty.call(SEVERITY_RANK, severity)
        ? SEVERITY_RANK[severity]
        : UNSPECIFIED_SEVERITY_RANK;
}

function compareIds(a, b) {
    if (a === b)
        return 0;
    return a < b ? -1 : 1;
}

/**
 * Normalize any CommandAGI entity into the universal artifact shape.
 * Preserves canonical `id` and `uri` (especially for agents) while deriving a
 * clean human-facing `displayName` from `displayName || display_name || title || name || id`.
 */
export function normalizeArtifact(raw) {
    if (!raw || typeof raw !== 'object') {
        return {
            id: '',
            kind: 'file',
            displayName: '',
            uri: null,
            needsAttention: false,
            attentionSeverity: null,
            attentionReason: null,
            mandateId: null,
            updatedAt: 0,
            archived: false,
        };
    }

    const id = preserveString(raw.id, raw.agentId, raw.agent_id, raw.canonicalId, raw.canonical_id, raw.uri)
        || (raw.id !== undefined && raw.id !== null ? String(raw.id) : '');
    const uri = preserveString(raw.uri, raw.canonicalUri, raw.canonical_uri, raw.href, raw.url) || null;
    const kind = resolveKind(raw, id, uri);
    const displayName = firstText(raw.displayName, raw.display_name, raw.title, raw.name, id);
    const status = firstText(raw.status).toLowerCase();
    const attentionSeverity = resolveSeverity(raw);

    let needsAttention;
    if (typeof raw.needsAttention === 'boolean')
        needsAttention = raw.needsAttention;
    else if (typeof raw.needs_attention === 'boolean')
        needsAttention = raw.needs_attention;
    else if (raw.blocked === true)
        needsAttention = true;
    else if (attentionSeverity === 'halt' || attentionSeverity === 'escalate' || attentionSeverity === 'warn')
        needsAttention = true;
    else
        needsAttention = ATTENTION_STATUSES.has(status);

    const attentionReason = firstText(
        raw.attentionReason,
        raw.attention_reason,
        raw.blockedReason,
        raw.blocked_reason,
        raw.reason,
    ) || null;

    const mandateId = firstText(
        raw.mandateId,
        raw.mandate_id,
        raw.parentMandateId,
        raw.parent_mandate_id,
        raw.mandate?.id,
    ) || null;

    const updatedAt = toEpochMs(
        raw.updatedAt ?? raw.updated_at ?? raw.lastAt ?? raw.last_at ?? raw.updated ?? raw.t,
    );

    const archived = Boolean(
        raw.archived
        || raw.isArchived
        || raw.is_archived
        || raw.archivedAt
        || raw.archived_at
        || status === 'archived',
    );

    return {
        id,
        kind,
        displayName,
        uri,
        needsAttention,
        attentionSeverity,
        attentionReason,
        mandateId,
        updatedAt,
        archived,
    };
}

/**
 * Derive compact human pill label vs canonical identity for rendering.
 */
export function artifactDisplayLabel(artifact) {
    const normalized = normalizeArtifact(artifact);
    return {
        label: normalized.displayName || normalized.id,
        canonicalId: normalized.id,
        kind: normalized.kind,
    };
}

function compareNormalized(a, b) {
    if (a.archived !== b.archived)
        return a.archived ? 1 : -1;
    if (a.needsAttention !== b.needsAttention)
        return a.needsAttention ? -1 : 1;
    if (a.needsAttention) {
        const rankDiff = severityRank(a.attentionSeverity) - severityRank(b.attentionSeverity);
        if (rankDiff !== 0)
            return rankDiff;
    }
    if (a.updatedAt !== b.updatedAt)
        return b.updatedAt - a.updatedAt;
    return compareIds(a.id, b.id);
}

/**
 * Scale-ready non-mutating comparator for 50–500 live items:
 * 1. Non-archived before archived.
 * 2. `needsAttention === true` before healthy/idle items (severity: `halt` > `escalate` > `warn` > `info`).
 * 3. Most recently updated first (`updatedAt` descending), deterministic tie-breaker by `id`.
 */
export function sortNeedsALookFirst(items) {
    if (!Array.isArray(items) || items.length === 0)
        return [];
    const keyed = items.map(item => ({ item, norm: normalizeArtifact(item) }));
    keyed.sort((a, b) => compareNormalized(a.norm, b.norm));
    return keyed.map(entry => entry.item);
}

function lookupMandateTitle(mandateId, titles) {
    if (!mandateId || !titles)
        return '';
    if (titles instanceof Map)
        return firstText(titles.get(mandateId));
    if (typeof titles === 'object')
        return firstText(titles[mandateId]);
    return '';
}

/**
 * Roll up objectives under their parent mandates, ordering mandates with
 * `needsAttentionCount > 0` first and items inside each mandate via `sortNeedsALookFirst`.
 */
export function groupByMandate(objectives, opts = {}) {
    if (!Array.isArray(objectives) || objectives.length === 0)
        return [];
    const unassignedTitle = firstText(opts.unassignedTitle) || 'Unassigned';
    const mandateTitles = opts.mandateTitles;
    const groups = new Map();

    for (const raw of objectives) {
        const norm = normalizeArtifact(raw);
        const mandateId = norm.mandateId;
        const groupKey = mandateId ?? '';
        let group = groups.get(groupKey);
        if (!group) {
            const explicitTitle = lookupMandateTitle(mandateId, mandateTitles)
                || firstText(raw?.mandateTitle, raw?.mandate_title, raw?.mandate?.title);
            group = {
                mandateId,
                mandateTitle: explicitTitle || mandateId || unassignedTitle,
                hasExplicitTitle: Boolean(explicitTitle),
                entries: [],
                needsAttentionCount: 0,
                topNorm: null,
            };
            groups.set(groupKey, group);
        }
        else if (!group.hasExplicitTitle) {
            const explicitTitle = firstText(raw?.mandateTitle, raw?.mandate_title, raw?.mandate?.title);
            if (explicitTitle) {
                group.mandateTitle = explicitTitle;
                group.hasExplicitTitle = true;
            }
        }
        group.entries.push({ item: raw, norm });
        if (!norm.archived && norm.needsAttention)
            group.needsAttentionCount++;
    }

    const result = [];
    for (const group of groups.values()) {
        group.entries.sort((a, b) => compareNormalized(a.norm, b.norm));
        group.topNorm = group.entries[0]?.norm ?? null;
        result.push(group);
    }

    result.sort((a, b) => {
        const aAtt = a.needsAttentionCount > 0;
        const bAtt = b.needsAttentionCount > 0;
        if (aAtt !== bAtt)
            return aAtt ? -1 : 1;
        if (a.needsAttentionCount !== b.needsAttentionCount)
            return b.needsAttentionCount - a.needsAttentionCount;
        if (a.topNorm && b.topNorm) {
            const topCmp = compareNormalized(a.topNorm, b.topNorm);
            if (topCmp !== 0)
                return topCmp;
        }
        if (a.mandateId === null && b.mandateId !== null)
            return 1;
        if (a.mandateId !== null && b.mandateId === null)
            return -1;
        return compareIds(a.mandateId ?? '', b.mandateId ?? '');
    });

    return result.map(group => ({
        mandateId: group.mandateId,
        mandateTitle: group.mandateTitle,
        needsAttentionCount: group.needsAttentionCount,
        totalCount: group.entries.length,
        items: group.entries.map(entry => entry.item),
    }));
}

/**
 * Summarize an attention queue so large lists lead with every item needing a look
 * plus a bounded slice of healthy items, folding the rest.
 */
export function summarizeAttentionQueue(items, opts = {}) {
    if (!Array.isArray(items) || items.length === 0) {
        return {
            needsAttentionCount: 0,
            totalCount: 0,
            visible: [],
            foldedCount: 0,
        };
    }

    const rawMaxHealthy = Number(opts.maxHealthy);
    const maxHealthy = Number.isFinite(rawMaxHealthy) && rawMaxHealthy >= 0
        ? Math.floor(rawMaxHealthy)
        : 5;
    const rawMaxVisible = opts.maxVisible !== undefined ? Number(opts.maxVisible) : NaN;
    const maxVisible = Number.isFinite(rawMaxVisible) && rawMaxVisible >= 0
        ? Math.floor(rawMaxVisible)
        : null;
    const includeArchived = Boolean(opts.includeArchived);

    const keyed = items.map(item => ({ item, norm: normalizeArtifact(item) }));
    keyed.sort((a, b) => compareNormalized(a.norm, b.norm));

    const attention = [];
    const healthy = [];
    const archived = [];
    for (const entry of keyed) {
        if (entry.norm.archived)
            archived.push(entry.item);
        else if (entry.norm.needsAttention)
            attention.push(entry.item);
        else
            healthy.push(entry.item);
    }

    const tail = healthy.slice(0, maxHealthy);
    if (includeArchived && tail.length < maxHealthy)
        tail.push(...archived.slice(0, maxHealthy - tail.length));

    let visible = attention.concat(tail);
    if (maxVisible !== null && visible.length > maxVisible)
        visible = visible.slice(0, maxVisible);

    const totalCount = keyed.length;
    return {
        needsAttentionCount: attention.length,
        totalCount,
        visible,
        foldedCount: Math.max(0, totalCount - visible.length),
    };
}

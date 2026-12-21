export type ArtifactKind =
    | 'thread'
    | 'agent'
    | 'run'
    | 'world'
    | 'device'
    | 'computer'
    | 'objective'
    | 'file'
    | 'playbook'
    | 'profile';

export type AttentionSeverity = 'halt' | 'escalate' | 'warn' | 'info';

export const ARTIFACT_KINDS: readonly [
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
];

export const ATTENTION_SEVERITIES: readonly ['halt', 'escalate', 'warn', 'info'];

export interface ArtifactInput {
    id?: string | number | null;
    agentId?: string | null;
    agent_id?: string | null;
    canonicalId?: string | null;
    canonical_id?: string | null;
    kind?: string | null;
    artifactKind?: string | null;
    artifact_kind?: string | null;
    type?: string | null;
    displayName?: string | null;
    display_name?: string | null;
    title?: string | null;
    name?: string | null;
    uri?: string | null;
    canonicalUri?: string | null;
    canonical_uri?: string | null;
    href?: string | null;
    url?: string | null;
    status?: string | null;
    blocked?: boolean;
    needsAttention?: boolean;
    needs_attention?: boolean;
    attentionSeverity?: string | null;
    attention_severity?: string | null;
    severity?: string | null;
    attentionReason?: string | null;
    attention_reason?: string | null;
    blockedReason?: string | null;
    blocked_reason?: string | null;
    reason?: string | null;
    mandateId?: string | null;
    mandate_id?: string | null;
    parentMandateId?: string | null;
    parent_mandate_id?: string | null;
    mandateTitle?: string | null;
    mandate_title?: string | null;
    mandate?: { id?: string | null; title?: string | null } | null;
    updatedAt?: number | string | null;
    updated_at?: number | string | null;
    lastAt?: number | string | null;
    last_at?: number | string | null;
    updated?: number | string | null;
    t?: number | string | null;
    archived?: boolean;
    isArchived?: boolean;
    is_archived?: boolean;
    archivedAt?: number | string | null;
    archived_at?: number | string | null;
    [key: string]: unknown;
}

export interface NormalizedArtifact {
    id: string;
    kind: ArtifactKind;
    displayName: string;
    uri: string | null;
    needsAttention: boolean;
    attentionSeverity: AttentionSeverity | null;
    attentionReason: string | null;
    mandateId: string | null;
    updatedAt: number;
    archived: boolean;
}

export interface ArtifactDisplayLabel {
    label: string;
    canonicalId: string;
    kind: ArtifactKind;
}

export interface MandateGroup<T = ArtifactInput> {
    mandateId: string | null;
    mandateTitle: string;
    needsAttentionCount: number;
    totalCount: number;
    items: T[];
}

export interface GroupByMandateOptions {
    mandateTitles?: Map<string, string> | Record<string, string>;
    unassignedTitle?: string;
}

export interface SummarizeAttentionQueueOptions {
    maxHealthy?: number;
    maxVisible?: number;
    includeArchived?: boolean;
}

export interface AttentionQueueSummary<T = ArtifactInput> {
    needsAttentionCount: number;
    totalCount: number;
    visible: T[];
    foldedCount: number;
}

export function normalizeArtifact(raw?: ArtifactInput | null): NormalizedArtifact;
export function artifactDisplayLabel(artifact?: ArtifactInput | null): ArtifactDisplayLabel;
export function sortNeedsALookFirst<T extends ArtifactInput>(items?: readonly T[]): T[];
export function groupByMandate<T extends ArtifactInput>(
    objectives?: readonly T[],
    opts?: GroupByMandateOptions,
): MandateGroup<T>[];
export function summarizeAttentionQueue<T extends ArtifactInput>(
    items?: readonly T[],
    opts?: SummarizeAttentionQueueOptions,
): AttentionQueueSummary<T>;

/**
 * Types for the unified `llm_inference` workload abstraction and 4-tier
 * hierarchical org topology (`core/packages/domain/world/workloads.js`).
 */
import type { CapacityClass, CapacityPoolInput } from './agent-routing.js';

export type InferenceBackend = 'local' | 'ssh' | 'cloud_gpu' | 'api' | 'cli_subscription';

export declare const INFERENCE_BACKENDS: readonly [
    'local',
    'ssh',
    'cloud_gpu',
    'api',
    'cli_subscription',
];

export interface InferenceWorkloadInput {
    id?: string;
    kind?: 'llm_inference' | string;
    backend?: InferenceBackend | string;
    model?: string;
    engine?: string | null;
    endpoint?: string | null;
    hostId?: string | null;
    sshTarget?: string | null;
    gpuCount?: number | null;
    maxConcurrency?: number | null;
    capacityClass?: CapacityClass | string | null;
    marginalUsdPerMtok?: number | null;
    healthy?: boolean;
    reserved?: boolean;
    owned?: boolean;
    billing?: string | null;
    secretRef?: string | null;
    tags?: string[];
    [key: string]: unknown;
}

export interface NormalizedInferenceWorkload {
    id: string;
    kind: 'llm_inference';
    backend: InferenceBackend;
    model: string;
    engine: string | null;
    endpoint: string | null;
    hostId: string | null;
    sshTarget: string | null;
    gpuCount: number;
    maxConcurrency: number;
    capacityClass: CapacityClass;
    marginalUsdPerMtok: number;
    healthy: boolean;
    tags: string[];
    secretRef?: string;
}

export interface InferenceEndpointMetadata {
    id: string;
    kind: 'llm_inference';
    backend: InferenceBackend;
    model: string;
    engine: string | null;
    capacityClass: CapacityClass;
    baseUrl: string | null;
    origin: string | null;
    protocol: string | null;
    hostname: string | null;
    port: number | null;
    path: string | null;
    isLocal: boolean;
    hostId: string | null;
    sshTarget: string | null;
    authConfigured: boolean;
    secretRef: string | null;
    healthy: boolean;
    tags: string[];
}

export declare function workloadCapacityClass(workload?: InferenceWorkloadInput | null): CapacityClass;
export declare function validateInferenceWorkload(spec: InferenceWorkloadInput): NormalizedInferenceWorkload;
export declare function inferenceEndpointOf(workload: InferenceWorkloadInput): InferenceEndpointMetadata;

export type OrgTier = 1 | 2 | 3 | 4;

export declare const ORG_TIERS: Readonly<{
    PORTFOLIO: 1;
    LANE: 2;
    EXECUTION: 3;
    FANOUT: 4;
}>;

export interface OrgParticipantInput {
    id?: string;
    agentId?: string;
    uri?: string;
    name?: string;
    displayName?: string;
    model?: string | null;
    modelFamily?: string | null;
    model_family?: string | null;
    writeAccess?: boolean;
    readOnly?: boolean;
    minCapability?: number;
    requiredTags?: string[];
    estimatedUnits?: number;
}

export interface NormalizedOrgParticipant {
    id: string;
    name: string;
    model: string | null;
    modelFamily: string | null;
    writeAccess: boolean | null;
    minCapability: number;
    requiredTags: string[];
    estimatedUnits: number;
}

export interface OrgFanoutBudgetInput {
    count?: number;
    maxFanout?: number;
    tasks?: number;
    estimatedUnits?: number;
    minCapability?: number;
    requiredTags?: string[];
}

export interface NormalizedOrgFanoutBudget {
    count: number;
    estimatedUnits: number;
    minCapability: number;
    requiredTags: string[];
}

export interface OrgLaneInput {
    id?: string;
    owner?: string | OrgParticipantInput;
    impl?: string | OrgParticipantInput;
    evaluator?: string | OrgParticipantInput;
    fanoutBudget?: number | OrgFanoutBudgetInput | null;
}

export interface NormalizedOrgLane {
    id: string;
    owner: NormalizedOrgParticipant;
    impl: NormalizedOrgParticipant;
    evaluator: NormalizedOrgParticipant;
    fanoutBudget: NormalizedOrgFanoutBudget;
    flags: {
        sameModelFamily: boolean;
        evaluatorWriteAccess: boolean;
        readOnlyEvaluator: boolean;
    };
}

export interface FourTierOrgInput {
    portfolioCoordinator?: string | OrgParticipantInput;
    lanes?: OrgLaneInput[];
}

export interface NormalizedFourTierOrg {
    portfolioCoordinator: NormalizedOrgParticipant;
    lanes: NormalizedOrgLane[];
}

export interface OrgDiagnostic {
    code: string;
    path: string;
    laneId?: string;
    message: string;
}

export interface OrgValidationFlags {
    hasSameModelFamily: boolean;
    hasWritableEvaluator: boolean;
    lanesWithSameModelFamily: string[];
    lanesWithWritableEvaluator: string[];
}

export interface FourTierOrgValidationResult {
    ok: boolean;
    valid: boolean;
    errors: OrgDiagnostic[];
    warnings: OrgDiagnostic[];
    flags: OrgValidationFlags;
    org: NormalizedFourTierOrg | null;
}

export declare function validateFourTierOrg(org?: FourTierOrgInput | null): FourTierOrgValidationResult;

export interface FourTierDispatchOptions {
    nowMs?: number;
    remainingGrantUsd?: number;
    reserveMarginalForCritical?: boolean;
    allowMarginalForBackground?: boolean;
    consumePerishableRatio?: number;
}

export interface FourTierDispatchAssignment {
    id: string;
    tier: OrgTier;
    role: 'portfolioCoordinator' | 'owner' | 'impl' | 'evaluator' | 'fanout';
    laneId: string | null;
    kind: 'interactive' | 'eval' | 'fanout';
    assigned: boolean;
    poolId: string | null;
    capacityClass: CapacityClass | null;
    reason: string;
    estimatedCostUsd: number;
}

export interface FourTierDispatchPlan {
    assignments: FourTierDispatchAssignment[];
    byTier: Record<OrgTier, FourTierDispatchAssignment[]>;
    warnings: OrgDiagnostic[];
    flags: OrgValidationFlags;
    initialGrantUsd: number | null;
    remainingGrantUsd: number | null;
    marginalSpendUsd: number;
    summary: {
        total: number;
        perishableAssignedCount: number;
        marginalAssignedCount: number;
        unassignedCount: number;
        marginalSpendUsd: number;
    };
}

export declare function planFourTierDispatch(
    org: FourTierOrgInput,
    pools?: CapacityPoolInput[],
    opts?: FourTierDispatchOptions,
): FourTierDispatchPlan;

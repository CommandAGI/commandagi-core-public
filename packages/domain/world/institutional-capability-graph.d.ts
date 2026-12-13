export type ExternalOutcomeState =
    | 'intended'
    | 'prepared'
    | 'authorized'
    | 'submitted'
    | 'acknowledged'
    | 'accepted'
    | 'effective'
    | 'disputed'
    | 'expired'
    | 'revoked';

export type DifficultySourceId =
    | 'legal_authority'
    | 'institutional_recognition'
    | 'licensure_accreditation'
    | 'contractual_access'
    | 'financial_guarantees'
    | 'physical_execution'
    | 'human_judgment'
    | 'ongoing_obligations';

export type IntegrationStatus = 'operational' | 'adapter_ready' | 'simulated';

export interface ExternalOutcomeRecord {
    id?: string;
    externalState: ExternalOutcomeState;
    externalRef?: string | null;
    externalEvidence?: string[];
    expiresOn?: string | null;
    history?: Array<{
        from: ExternalOutcomeState;
        to: ExternalOutcomeState;
        actor: string | null;
        externalRef: string | null;
        evidenceAdded: string[];
        reason: string | null;
        at: string | null;
    }>;
    [key: string]: unknown;
}

export interface CapabilityBlocker {
    kind: string;
    source: DifficultySourceId;
    detail: string;
    requiredEvidence: string[];
    acquisitionPath: 'capability_acquisition' | 'provider_integration' | 'human_intermediary';
}

export interface CapabilityNode {
    readonly id: string;
    readonly name: string;
    readonly domain: string;
    readonly jurisdictions: readonly string[];
    readonly prerequisites: readonly string[];
    readonly requiredCredentials: readonly string[];
    readonly requiredLicenses: readonly string[];
    readonly requiredInsurance: readonly string[];
    readonly requiredCapitalOrBond: string | null;
    readonly requiredProfessionals: readonly string[];
    readonly physicalInfrastructure: readonly string[];
    readonly authoritativeExternalSystems: readonly string[];
    readonly processes: {
        readonly application: string;
        readonly verification: string;
        readonly approval: string;
        readonly renewal: string;
        readonly revocation: string;
    };
    readonly accountablePrincipals: readonly string[];
    readonly permissibleDelegation: string;
    readonly requiredInterventions: readonly string[];
    readonly verifiableEvidenceRequirements: readonly string[];
    readonly difficultySources: readonly DifficultySourceId[];
    readonly integrationStatus: IntegrationStatus;
    readonly executionLevels: Readonly<Record<string, string>>;
}

export interface OrgCapabilityState {
    jurisdiction?: string;
    asOf?: string;
    capabilities?: Record<string, ExternalOutcomeRecord>;
    credentials?: string[];
    licenses?: Array<string | { id?: string; kind?: string; externalState?: ExternalOutcomeState; expiresOn?: string }>;
    insurancePolicies?: Array<string | { kind: string; externalState?: ExternalOutcomeState; expiresOn?: string }>;
    professionals?: string[];
    infrastructure?: string[];
    evidence?: string[];
}

export declare const EXTERNAL_OUTCOME_STATES: readonly ExternalOutcomeState[];
export declare const EXTERNAL_OUTCOME_TRANSITIONS: Readonly<Record<ExternalOutcomeState, readonly ExternalOutcomeState[]>>;
export declare const DIFFICULTY_SOURCES: Readonly<Record<DifficultySourceId, { readonly id: DifficultySourceId; readonly label: string; readonly description: string }>>;
export declare const EXECUTION_LEVELS: readonly { readonly id: string; readonly level: number; readonly label: string; readonly description: string }[];
export declare const INSTITUTIONAL_CAPABILITY_DOMAINS: readonly {
    readonly id: string;
    readonly name: string;
    readonly softwareLayer: string;
    readonly nonSoftwareLayer: string;
    readonly difficultySources: readonly DifficultySourceId[];
    readonly jurisdictionSensitivity: 'high' | 'medium' | 'low';
}[];
export declare const CAPABILITY_NODES: Readonly<Record<string, CapabilityNode>>;

export declare function transitionExternalOutcome(
    record: ExternalOutcomeRecord,
    nextState: ExternalOutcomeState,
    options?: {
        actor?: string;
        evidence?: string | string[];
        externalRef?: string;
        timestamp?: string;
        reason?: string;
    },
): { ok: true; record: ExternalOutcomeRecord } | { ok: false; code: string; reason: string };

export declare function getCapabilityNode(capabilityId: string): CapabilityNode | null;

export declare function evaluateCapabilityReadiness(
    orgState: OrgCapabilityState,
    capabilityId: string,
    options?: { jurisdiction?: string; asOf?: string },
): {
    ok: boolean;
    capabilityId: string;
    name?: string;
    domain?: string;
    integrationStatus?: IntegrationStatus;
    ready: boolean;
    currentExternalState: string;
    blockers: CapabilityBlocker[];
    missingPrerequisites: string[];
    recommendedAcquisitionTasks: Array<{ task: string; capabilityId: string; ownerKind: string; acquisitionPath: string }>;
    availableLevels: Array<{ id: string; level: number; label: string; description: string; approach?: string; currentlyViable?: boolean }>;
};

export declare function planCapabilityAcquisition(
    orgState: OrgCapabilityState,
    targetCapabilityId: string,
    options?: { jurisdiction?: string; asOf?: string },
): {
    ok: boolean;
    targetCapabilityId: string;
    targetName?: string;
    reason?: string;
    alreadyReady?: boolean;
    orderedCapabilityIds: string[];
    totalSteps?: number;
    remainingStepsCount?: number;
    steps: Array<Record<string, unknown>>;
};

export declare function listOrgCapabilities(
    orgState: OrgCapabilityState,
    options?: { jurisdiction?: string; asOf?: string },
): {
    effective: Array<Record<string, unknown>>;
    in_progress: Array<Record<string, unknown>>;
    blocked: Array<Record<string, unknown>>;
    expiring_or_revoked: Array<Record<string, unknown>>;
    summary: { total: number; effective: number; in_progress: number; blocked: number; expiring_or_revoked: number };
};

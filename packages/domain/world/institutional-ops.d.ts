export * from './institutional-capability-graph.js';

import type { ExternalOutcomeState, IntegrationStatus, OrgCapabilityState } from './institutional-capability-graph.js';

export interface InstitutionalDomainDef {
    readonly id: string;
    readonly number: number;
    readonly name: string;
    readonly existingModules: readonly string[];
    readonly newCapabilities: readonly string[];
    readonly primaryExternalOutcomes: readonly string[];
}

export interface IntegrationBoundaryDef {
    readonly id: string;
    readonly domain: string;
    readonly name: string;
    readonly status: IntegrationStatus;
    readonly backing: string;
    readonly notes: string;
}

export interface CustodyChain {
    id: string;
    title: string;
    jurisdiction: string;
    contentDigest: string;
    attachments: Array<{ name: string; mime: string; digest: string }>;
    requiredSigners: Array<{ principal: string; role: string; order: number }>;
    consents: Array<Record<string, unknown>>;
    signatures: Array<Record<string, unknown>>;
    stage: string;
    externalState: ExternalOutcomeState;
    externalEvidence: string[];
    sealedDigest: string | null;
    entries: Array<{
        seq: number;
        documentId: string;
        stage: string;
        actor: string;
        detail: Record<string, unknown>;
        timestamp: string | null;
        prevHash: string;
        entryHash: string;
    }>;
}

export interface AuthorityDecision {
    principal: string;
    principalKind: 'agent' | 'person' | 'unknown';
    action: string;
    monetaryAmountCents: number;
    jurisdiction: string;
    outcome: 'allow' | 'deny' | 'require_human_signoff' | 'require_dual_control';
    allowed: boolean;
    requiresHumanSignOff: boolean;
    requiresDualControl: boolean;
    dualControlApprover: string | null;
    delegationId: string | null;
    reasons: string[];
    asOf: string | null;
    timestamp: string | null;
    decisionHash: string;
}

export declare const INSTITUTIONAL_DOMAINS: readonly InstitutionalDomainDef[];
export declare const INTEGRATION_BOUNDARIES: readonly IntegrationBoundaryDef[];
export declare const CUSTODY_STAGES: readonly string[];
export declare const EMPLOYMENT_STATES: readonly string[];
export declare const EMPLOYMENT_TRANSITIONS: Readonly<Record<string, readonly string[]>>;
export declare const REQUIRED_ONBOARDING_ITEMS: readonly string[];
export declare const REQUIRED_OFFBOARDING_ITEMS: readonly string[];
export declare const CASE_STATES: readonly string[];
export declare const CASE_TRANSITIONS: Readonly<Record<string, readonly string[]>>;
export declare const INVOICE_STATES: readonly string[];
export declare const STAKEHOLDER_ROLES: readonly string[];
export declare const PROCUREMENT_CYCLE_STATES: readonly string[];
export declare const INSTITUTIONAL_ACTIONS: readonly string[];
export declare const HUMAN_MANDATORY_ACTIONS: readonly string[];

export declare function createCustodyChain(input: Record<string, unknown>): Promise<CustodyChain>;
export declare function recordConsent(chain: CustodyChain, input: Record<string, unknown>): Promise<{ ok: boolean; code?: string; reason?: string; chain?: CustodyChain }>;
export declare function executeSignature(chain: CustodyChain, input: Record<string, unknown>): Promise<{ ok: boolean; code?: string; reason?: string; allSigned?: boolean; chain?: CustodyChain }>;
export declare function sealCustodyDocument(chain: CustodyChain, options?: Record<string, unknown>): Promise<{ ok: boolean; code?: string; reason?: string; sealedDigest?: string; chain?: CustodyChain }>;
export declare function verifyCustodyChain(chain: CustodyChain, options?: { currentContent?: string | null; currentAttachments?: Array<{ name: string; content?: string; digest?: string }> | null }): Promise<{ valid: boolean; errors: string[]; entryCount: number; headHash?: string; sealedDigest?: string | null }>;
export declare function assembleEvidentiaryBundle(chain: CustodyChain, options?: Record<string, unknown>): Promise<{ ok: boolean; code?: string; reason?: string; bundleDigest?: string; manifest?: Record<string, unknown>; chain?: CustodyChain }>;

export declare function adoptResolution(resolution: Record<string, unknown>, options?: Record<string, unknown>): Record<string, unknown>;
export declare function issueEquityChecked(companyState: Record<string, unknown>, grant: Record<string, unknown>): Record<string, unknown>;

export declare function evaluateOnboardingCompliance(record: Record<string, unknown>): { complete: boolean; missing: string[]; completedCount: number; total: number };
export declare function evaluateOffboardingCompliance(record: Record<string, unknown>): { complete: boolean; missing: string[]; completedCount: number; total: number };
export declare function advanceEmploymentState(record: Record<string, unknown>, nextState: string, context?: Record<string, unknown>): Record<string, unknown>;
export declare function validatePayrollRun(run: Record<string, unknown>, employees?: Array<Record<string, unknown>>, options?: Record<string, unknown>): Record<string, unknown>;

export declare function createCase(input: Record<string, unknown>): Record<string, unknown>;
export declare function advanceCaseState(caseRecord: Record<string, unknown>, nextState: string, options?: Record<string, unknown>): Record<string, unknown>;
export declare function addCaseCorrespondence(caseRecord: Record<string, unknown>, input: Record<string, unknown>): Record<string, unknown>;
export declare function attachCaseExhibit(caseRecord: Record<string, unknown>, input: Record<string, unknown>): Promise<Record<string, unknown>>;
export declare function evaluateCaseDeadlines(caseRecord: Record<string, unknown>, options?: { asOf?: string }): Record<string, unknown>;
export declare function prepareAppeal(caseRecord: Record<string, unknown>, options: Record<string, unknown>): Record<string, unknown>;

export declare function reconcileLedgerToStatement(journalEntries?: Array<Record<string, unknown>>, bankTransactions?: Array<Record<string, unknown>>, options?: { dateToleranceDays?: number }): Record<string, unknown>;
export declare function evaluateBudgetVariance(budgetLines?: Array<Record<string, unknown>>, actuals?: Array<Record<string, unknown>>, options?: { warningThresholdPct?: number; criticalThresholdPct?: number }): Record<string, unknown>;
export declare function advanceInvoiceState(invoice: Record<string, unknown>, nextState: string, options?: Record<string, unknown>): Record<string, unknown>;
export declare function buildTaxObligationCalendar(options: Record<string, unknown>): Array<Record<string, unknown>>;

export declare function evaluateStakeholderReadiness(stakeholder: Record<string, unknown>, options?: { asOf?: string }): Record<string, unknown>;
export declare function summarizeStakeholders(stakeholders?: Array<Record<string, unknown>>, options?: { asOf?: string }): Record<string, unknown>;

export declare function performThreeWayMatch(input: Record<string, unknown>): Record<string, unknown>;
export declare function capitalizeOrDispatch(record: Record<string, unknown>, options?: Record<string, unknown>): Record<string, unknown>;

export declare function evaluateComplianceObligations(input?: Record<string, unknown>): Record<string, unknown>;
export declare function detectCoverageGaps(insurancePolicies?: Array<Record<string, unknown>>, requiredPolicies?: Array<unknown>, options?: { asOf?: string }): Record<string, unknown>;
export declare function checkOperationalBlocks(complianceState?: Record<string, unknown>, options?: { asOf?: string }): { blocked: boolean; blocks: Array<{ blockedAction: string; domain: string; reason: string }> };

export declare function evaluateAuthority(input: Record<string, unknown>): Promise<AuthorityDecision>;

export declare function parseInstitutionalWorkspace(raw: unknown): Record<string, unknown> & { capabilityState: OrgCapabilityState };
export declare function buildInstitutionalSnapshot(rawDoc: unknown, options?: { asOf?: string | null }): Record<string, unknown>;

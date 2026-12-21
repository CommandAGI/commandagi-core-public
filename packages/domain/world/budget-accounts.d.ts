export const MICROS_PER_USD: 1_000_000;

export const BUDGET_LEDGER_SCHEMA: 'commandagi.budget-ledger/v1';

export type GrantBasis = 'direct' | 'periodic' | 'milestone';
export const GRANT_BASES: readonly ['direct', 'periodic', 'milestone'];

export type PeriodicCadence =
    | 'minutely'
    | 'hourly'
    | 'daily'
    | 'weekly'
    | 'monthly'
    | 'quarterly'
    | 'yearly';
export const PERIODIC_CADENCES: readonly [
    'minutely',
    'hourly',
    'daily',
    'weekly',
    'monthly',
    'quarterly',
    'yearly',
];

export type RequestStatus = 'pending' | 'approved' | 'returned' | 'rejected' | 'cancelled';
export const REQUEST_STATUSES: readonly ['pending', 'approved', 'returned', 'rejected', 'cancelled'];

export type MilestoneStatus = 'reserved' | 'evidence_submitted' | 'returned' | 'released' | 'cancelled';
export const MILESTONE_STATUSES: readonly [
    'reserved',
    'evidence_submitted',
    'returned',
    'released',
    'cancelled',
];

export type GrantStatus = 'active' | 'completed' | 'cancelled';
export const GRANT_STATUSES: readonly ['active', 'completed', 'cancelled'];

export type MilestoneDecisionKind = 'release' | 'return' | 'cancel';

export class BudgetLedgerError extends Error {
    code: string;
    details?: Record<string, unknown>;
    constructor(code: string, message: string, details?: Record<string, unknown>);
}

export interface BudgetAccount {
    id: string;
    parentId: string | null;
    name: string;
    budgetMicros: number;
    directSpentMicros: number;
    paused: boolean;
    pauseReason: string | null;
    pausedBy: string | null;
    pausedAt: string | null;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
    childIds: string[];
}

export interface AccountBalances {
    accountId: string;
    budgetMicros: number;
    allocatedToChildrenMicros: number;
    directSpentMicros: number;
    activeReservedMicros: number;
    remainingMicros: number;
    availableMicros: number;
    paused: boolean;
    effectivePaused: boolean;
}

export interface FundingRequest {
    id: string;
    parentId: string;
    childId: string;
    basis: GrantBasis;
    amountMicros: number;
    requester: string;
    criterion: string | null;
    cadence: PeriodicCadence | null;
    interval: number | null;
    startIso: string | null;
    paymentCount: number | null;
    reason: string | null;
    status: RequestStatus;
    idempotencyKey: string;
    createdAt: string;
    grantId: string | null;
    decidedBy: string | null;
    decidedAt: string | null;
}

export interface GrantRecord {
    id: string;
    basis: GrantBasis;
    parentId: string;
    childId: string;
    authorizedMicros: number;
    releasedMicros: number;
    reservedMicros: number;
    status: GrantStatus;
    requester: string;
    approver: string;
    approverIsHuman?: boolean;
    reason: string | null;
    createdAt: string;
    updatedAt: string;
    amountPerReleaseMicros?: number;
    cadence?: PeriodicCadence;
    interval?: number;
    startIso?: string;
    paymentCount?: number;
    releasedCount?: number;
    reserveTotal?: boolean;
    nextReleaseAt?: string | null;
    criterion?: string;
    isRootMilestone?: boolean;
}

export interface MilestoneEvidence {
    version: number;
    ref: string;
    summary: string | null;
    submitter: string;
    submittedAt: string;
}

export interface MilestoneDecisionRecord {
    decision: MilestoneDecisionKind;
    reviewer: string;
    reviewerIsHuman: boolean;
    reason: string | null;
    evidenceVersion: number | null;
    releasedMicros: number;
    freedMicros: number;
    at: string;
}

export interface MilestoneRecord {
    id: string;
    parentId: string;
    childId: string;
    basis: 'milestone';
    authorizedMicros: number;
    reservedMicros: number;
    releasedMicros: number;
    criterion: string;
    requester: string;
    approver: string;
    approverIsHuman: boolean;
    isRootMilestone: boolean;
    status: MilestoneStatus;
    evidence: MilestoneEvidence[];
    latestEvidenceVersion: number;
    latestSubmitter: string | null;
    decisions: MilestoneDecisionRecord[];
    reason: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface BudgetLedgerEvent {
    revision: number;
    type: string;
    actor: string;
    at: string;
    [key: string]: unknown;
}

export interface BudgetLedger {
    schema: 'commandagi.budget-ledger/v1';
    rootId: string;
    rootCeilingMicros: number;
    revision: number;
    nextSeq: number;
    accounts: Record<string, BudgetAccount>;
    grants: Record<string, GrantRecord>;
    requests: Record<string, FundingRequest>;
    milestones: Record<string, MilestoneRecord>;
    events: BudgetLedgerEvent[];
}

export interface CreateBudgetLedgerInput {
    rootId: string;
    rootCeilingMicros: number;
    actor: string;
    name?: string;
    now?: string;
}

export interface CreateChildAccountInput {
    id: string;
    parentId: string;
    budgetMicros: number;
    actor: string;
    expectedRevision?: number;
    name?: string;
    now?: string;
}

export interface SetAccountPausedInput {
    accountId: string;
    paused: boolean;
    actor: string;
    reason?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface RecordDirectSpendInput {
    accountId: string;
    amountMicros: number;
    actor: string;
    memo?: string | null;
    reference?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface TransferBetweenBranchesInput {
    fromId: string;
    toId: string;
    amountMicros: number;
    actor: string;
    reason?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface RequestFundingInput {
    id?: string;
    parentId: string;
    childId: string;
    basis: GrantBasis;
    amountMicros: number;
    requester: string;
    criterion?: string;
    cadence?: PeriodicCadence;
    interval?: number;
    startIso?: string;
    paymentCount?: number;
    reason?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface ApproveDirectGrantInput {
    id?: string;
    parentId: string;
    childId: string;
    amountMicros: number;
    requester?: string;
    actor: string;
    approverIsHuman?: boolean;
    reason?: string | null;
    requestId?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface ApprovePeriodicGrantInput {
    id?: string;
    parentId: string;
    childId: string;
    amountPerReleaseMicros: number;
    cadence: PeriodicCadence;
    interval?: number;
    startIso: string;
    paymentCount: number;
    requester?: string;
    actor: string;
    approverIsHuman?: boolean;
    reason?: string | null;
    reserveTotal?: boolean;
    requestId?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface ReleasePeriodicTrancheInput {
    grantId: string;
    actor: string;
    expectedRevision?: number;
    now: string;
}

export interface CancelPeriodicGrantInput {
    grantId: string;
    actor: string;
    reason?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface ApproveMilestoneGrantInput {
    id?: string;
    parentId: string;
    childId: string;
    amountMicros: number;
    criterion: string;
    requester: string;
    approver?: string;
    actor?: string;
    approverIsHuman?: boolean;
    reason?: string | null;
    requestId?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface SubmitMilestoneEvidenceInput {
    milestoneId: string;
    evidenceRef: string;
    submitter: string;
    summary?: string | null;
    expectedRevision?: number;
    now?: string;
}

export interface DecideMilestoneReleaseInput {
    milestoneId: string;
    decision: MilestoneDecisionKind;
    reviewer: string;
    reviewerIsHuman?: boolean;
    amountMicros?: number;
    evidenceVersion?: number;
    reason?: string | null;
    expectedRevision?: number;
    now?: string;
}

export function nextPeriodicReleaseAt(
    startIso: string,
    cadence: PeriodicCadence,
    interval?: number,
    releaseIndex?: number,
): string;

export function createBudgetLedger(input: CreateBudgetLedgerInput): BudgetLedger;

export function accountBalances(ledger: BudgetLedger, accountId: string): AccountBalances;

export function createChildAccount(
    ledger: BudgetLedger,
    input: CreateChildAccountInput,
): { ledger: BudgetLedger; account: BudgetAccount };

export function setAccountPaused(
    ledger: BudgetLedger,
    input: SetAccountPausedInput,
): { ledger: BudgetLedger; account: BudgetAccount };

export function recordDirectSpend(
    ledger: BudgetLedger,
    input: RecordDirectSpendInput,
): { ledger: BudgetLedger; account: BudgetAccount };

export function transferBetweenBranches(
    ledger: BudgetLedger,
    input: TransferBetweenBranchesInput,
): {
    ledger: BudgetLedger;
    lcaId: string;
    amountMicros: number;
    fromAccount: BudgetAccount;
    toAccount: BudgetAccount;
};

export function requestFunding(
    ledger: BudgetLedger,
    input: RequestFundingInput,
): {
    ledger: BudgetLedger;
    request: FundingRequest;
    requestId: string;
    deduplicated: boolean;
};

export function approveDirectGrant(
    ledger: BudgetLedger,
    input: ApproveDirectGrantInput,
): { ledger: BudgetLedger; grant: GrantRecord };

export function approvePeriodicGrant(
    ledger: BudgetLedger,
    input: ApprovePeriodicGrantInput,
): { ledger: BudgetLedger; grant: GrantRecord };

export function releasePeriodicTranche(
    ledger: BudgetLedger,
    input: ReleasePeriodicTrancheInput,
): {
    ledger: BudgetLedger;
    grant: GrantRecord;
    releaseIndex: number;
    releasedMicros: number;
    nextReleaseAt: string | null;
};

export function cancelPeriodicGrant(
    ledger: BudgetLedger,
    input: CancelPeriodicGrantInput,
): { ledger: BudgetLedger; grant: GrantRecord; freedMicros: number };

export function approveMilestoneGrant(
    ledger: BudgetLedger,
    input: ApproveMilestoneGrantInput,
): { ledger: BudgetLedger; milestone: MilestoneRecord; grant: GrantRecord };

export function submitMilestoneEvidence(
    ledger: BudgetLedger,
    input: SubmitMilestoneEvidenceInput,
): { ledger: BudgetLedger; milestone: MilestoneRecord; evidence: MilestoneEvidence };

export function decideMilestoneRelease(
    ledger: BudgetLedger,
    input: DecideMilestoneReleaseInput,
): {
    ledger: BudgetLedger;
    milestone: MilestoneRecord;
    releasedMicros: number;
    freedMicros: number;
};

export function verifyLedgerInvariants(ledger: BudgetLedger): { ok: true; accountsChecked: number };

/** First-Class Process Intelligence & Operational Outcome Ledger (docs/process-intelligence.md). */

export type DataScopeId = "org_private" | "public_and_platform" | "benchmark_opt_in";

export interface DataScopeDefinition {
  readonly id: DataScopeId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export type ProcessOutcomeStatus = "succeeded" | "partial" | "failed" | "blocked";

export interface ProcessStep {
  readonly id: string;
  readonly title: string;
  readonly actor: string;
  readonly humanGate: boolean;
  readonly externalSystem: string | null;
  readonly notes: string | null;
}

export interface ProcessDefinitionInput {
  id?: string;
  slug: string;
  title: string;
  domain: string;
  capabilityRef?: string | null;
  dataScope?: DataScopeId;
  externalSystems?: readonly string[];
  steps: readonly (string | {
    id?: string;
    title: string;
    actor?: string;
    humanGate?: boolean;
    externalSystem?: string | null;
    notes?: string | null;
  })[];
  expectedCostUsd?: number | null;
  expectedLeadTimeHours?: number | null;
  successCriteria?: readonly string[];
  humanGates?: readonly string[];
  provenance?: Record<string, unknown>;
}

export interface ProcessDefinition {
  readonly kind: "commandagi.process";
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly domain: string;
  readonly capabilityRef: string | null;
  readonly dataScope: DataScopeId;
  readonly externalSystems: readonly string[];
  readonly steps: readonly ProcessStep[];
  readonly expectedCostUsd: number | null;
  readonly expectedLeadTimeHours: number | null;
  readonly successCriteria: readonly string[];
  readonly humanGates: readonly string[];
  readonly provenance: Readonly<Record<string, unknown>>;
}

export interface ProcessValidationResult {
  readonly ok: boolean;
  readonly errors: string[];
  readonly warnings: string[];
  readonly process: ProcessDefinition | null;
}

export interface ParsedProcessSourceResult extends ProcessValidationResult {
  readonly outcomes?: OperationalOutcomeEntry[] | null;
  readonly playbook?: string | null;
}

export interface OperationalOutcomeInput {
  id: string;
  processSlug: string;
  runRef: string;
  recordedAt: string;
  relationshipId?: string;
  capabilityId?: string;
  integrationId?: string;
  quotedCostUsd?: number;
  actualCostUsd?: number;
  quotedLeadTimeHours?: number;
  actualLeadTimeHours?: number;
  outcome: ProcessOutcomeStatus;
  failureMode?: string;
  blockerSource?: string;
  notesRef?: string;
  dataScope: DataScopeId;
  evidenceRef?: string;
}

export interface OperationalOutcomeEntry extends OperationalOutcomeInput {
  readonly prevHash: string | null;
  readonly hash: string;
}

export type OutcomeLedgerSource =
  | readonly OperationalOutcomeEntry[]
  | { readonly entries: readonly OperationalOutcomeEntry[] }
  | string
  | null
  | undefined;

export interface OutcomeLedgerVerification {
  readonly valid: boolean;
  readonly entryCount: number;
  readonly headHash: string | null;
  readonly problems: {
    readonly index: number;
    readonly id: string | null;
    readonly code: string;
    readonly message: string;
  }[];
}

export interface ProcessPriors {
  readonly sampleSize: number;
  readonly confidence: "unobserved" | "low" | "moderate" | "high";
  readonly expectedCompletionProbability: number | null;
  readonly baselineCostUsd: number | null;
  readonly updatedExpectedCostUsd: number | null;
  readonly p90ExpectedCostUsd: number | null;
  readonly costMultiplier: number;
  readonly baselineLeadTimeHours: number | null;
  readonly updatedExpectedLeadTimeHours: number | null;
  readonly p90ExpectedLeadTimeHours: number | null;
  readonly leadTimeMultiplier: number;
  readonly topFailureMode: string | null;
  readonly topBlockerSource: string | null;
  readonly recommendedFocus: readonly string[];
}

export interface CounterpartyReliability {
  readonly relationshipId: string;
  readonly allowedScopes: DataScopeId[];
  readonly runCount: number;
  readonly excludedByScopeCount: number;
  readonly completionRate: number | null;
  readonly onTimeRate: number | null;
  readonly onBudgetRate: number | null;
  readonly medianCostVariancePct: number | null;
  readonly medianLeadTimeSlippageHours: number | null;
  readonly reliabilityScore: number | null;
  readonly status: "unobserved" | "reliable" | "watch" | "unreliable";
  readonly topFailureModes: { mode: string; count: number; share: number }[];
  readonly blockerSources: { source: string; count: number; share: number }[];
}

export interface IntegrationReliability {
  readonly integrationId: string;
  readonly allowedScopes: DataScopeId[];
  readonly runCount: number;
  readonly excludedByScopeCount: number;
  readonly completionRate: number | null;
  readonly failureRate: number | null;
  readonly blockedRate: number | null;
  readonly medianLeadTimeSlippageHours: number | null;
  readonly reliabilityScore: number | null;
  readonly status: "unobserved" | "reliable" | "watch" | "unreliable";
  readonly topFailureModes: { mode: string; count: number; share: number }[];
  readonly blockerSources: { source: string; count: number; share: number }[];
}

export interface ProcessIntelligenceSummary {
  readonly processSlug: string | null;
  readonly processTitle: string | null;
  readonly processDataScope: DataScopeId | null;
  readonly allowedScopes: DataScopeId[];
  readonly totalEntries: number;
  readonly includedCount: number;
  readonly excludedByScopeCount: number;
  readonly scopeBreakdown: Record<DataScopeId | "unknown", number>;
  readonly outcomeCounts: Record<ProcessOutcomeStatus, number>;
  readonly completionRate: number | null;
  readonly effectiveSuccessRate: number | null;
  readonly cost: {
    readonly sampleCount: number;
    readonly medianQuotedUsd: number | null;
    readonly medianActualUsd: number | null;
    readonly p90ActualUsd: number | null;
    readonly medianVarianceUsd: number | null;
    readonly p90VarianceUsd: number | null;
    readonly medianVariancePct: number | null;
    readonly p90VariancePct: number | null;
  };
  readonly leadTime: {
    readonly sampleCount: number;
    readonly medianQuotedHours: number | null;
    readonly medianActualHours: number | null;
    readonly p90ActualHours: number | null;
    readonly medianSlippageHours: number | null;
    readonly p90SlippageHours: number | null;
    readonly medianSlippagePct: number | null;
    readonly p90SlippagePct: number | null;
  };
  readonly topFailureModes: { mode: string; count: number; share: number }[];
  readonly institutionalBlockers: { source: string; count: number; share: number }[];
  readonly counterparties: CounterpartyReliability[];
  readonly integrations: IntegrationReliability[];
  readonly priors: ProcessPriors;
}

export declare const OUTCOME_HASH_DOMAIN: string;
export declare const DATA_SCOPES: Readonly<Record<DataScopeId, DataScopeDefinition>>;
export declare const DATA_SCOPE_IDS: readonly DataScopeId[];
export declare const PROCESS_OUTCOMES: readonly ProcessOutcomeStatus[];
export declare const PROCESS_FOLDER_ANATOMY: Readonly<{
  definition: "process.tsx";
  runsDir: "runs/";
  notesDir: "notes/";
  outcomesLedger: "outcomes.jsonl";
  dataDir: "data/";
}>;

export declare function isValidDataScope(scope: unknown): scope is DataScopeId;
export declare function validateProcess(input: unknown): ProcessValidationResult;
export declare function defineProcess(input: ProcessDefinitionInput): ProcessDefinition;
export declare function parseProcessSource(source: string, filePath?: string): ParsedProcessSourceResult;
export declare function computeOutcomeHash(entryWithoutHash: Record<string, unknown>): Promise<string>;
export declare function recordOperationalOutcome(
  ledger: OutcomeLedgerSource,
  entry: OperationalOutcomeInput,
): Promise<{
  readonly entry: OperationalOutcomeEntry;
  readonly entries: readonly OperationalOutcomeEntry[];
  readonly line: string;
}>;
export declare function serializeOutcomeJsonl(
  entriesOrEntry: OperationalOutcomeEntry | readonly OperationalOutcomeEntry[],
): string;
export declare function parseOutcomesJsonl(text: string): {
  readonly entries: OperationalOutcomeEntry[];
  readonly errors: { readonly line: number; readonly message: string }[];
};
export declare function verifyOutcomeLedger(entriesOrText: OutcomeLedgerSource): Promise<OutcomeLedgerVerification>;
export declare function filterOutcomesByScope(
  outcomes: OutcomeLedgerSource,
  opts?: { allowedScopes?: readonly DataScopeId[] | Set<DataScopeId> | DataScopeId; defaultScope?: DataScopeId },
): {
  readonly included: OperationalOutcomeEntry[];
  readonly excluded: OperationalOutcomeEntry[];
  readonly allowedScopes: DataScopeId[];
  readonly scopeBreakdown: Record<DataScopeId | "unknown", number>;
};
export declare function synthesizeProcessPriors(
  process: ProcessDefinition | null | undefined,
  outcomesOrStats: OutcomeLedgerSource | Partial<ProcessIntelligenceSummary>,
  opts?: { allowedScopes?: readonly DataScopeId[] | Set<DataScopeId> | DataScopeId },
): ProcessPriors;
export declare function computeCounterpartyReliability(
  outcomes: OutcomeLedgerSource,
  relationshipId: string,
  opts?: { allowedScopes?: readonly DataScopeId[] | Set<DataScopeId> | DataScopeId },
): CounterpartyReliability;
export declare function computeIntegrationReliability(
  outcomes: OutcomeLedgerSource,
  integrationId: string,
  opts?: { allowedScopes?: readonly DataScopeId[] | Set<DataScopeId> | DataScopeId },
): IntegrationReliability;
export declare function summarizeProcessIntelligence(
  process: ProcessDefinition | null | undefined,
  outcomes: OutcomeLedgerSource,
  opts?: { allowedScopes?: readonly DataScopeId[] | Set<DataScopeId> | DataScopeId },
): ProcessIntelligenceSummary;

export type PulseSeverity = 'info' | 'warn' | 'escalate' | 'halt';

export const PULSE_SEVERITIES: readonly ['info', 'warn', 'escalate', 'halt'];

export interface PulseThresholds {
    stagnationThreshold: number;
    escalateStagnationThreshold: number;
    staleRunningMs: number;
    allowanceWarnRatio: number;
    allowanceHaltRatio: number;
    minSinkUsd: number;
    maxSpendDeltaUsd: number;
    maxConsecutiveHolds: number;
    approvalAgingHours: number;
    counterpartyOverdueHours: number;
    repeatEveryHours: number | null;
}

export const DEFAULT_PULSE_THRESHOLDS: Readonly<PulseThresholds>;

export interface BusinessPulseAction {
    key: string;
    severity: PulseSeverity;
    kind: string;
    category: string;
    subject: string;
    title: string;
    at: string;
    data: Record<string, unknown>;
}

export interface BusinessPulseSummary {
    wakes: number;
    escalations: number;
    halts: number;
    budgetWarnings: number;
    sinkAlerts: number;
}

export interface RankedFactorEconomicsEntry {
    totalCostUsd: number;
    capabilityGain: number;
    capabilityPerDollar: number;
    [key: string]: unknown;
}

export interface BusinessPulseInput {
    objectivesDoc?: unknown;
    objectiveEvents?: unknown[];
    threads?: unknown[];
    allowances?: unknown[];
    spendByAllowance?: Record<string, number>;
    agentEconomics?: unknown[];
    now?: number | string;
    thresholds?: Partial<PulseThresholds> | Record<string, unknown>;
    appendedKeys?: string[];
    roleTargets?: Record<string, unknown>;
}

export interface BusinessPulseResult {
    at: string;
    summary: BusinessPulseSummary;
    actions: BusinessPulseAction[];
    rankedEconomics: RankedFactorEconomicsEntry[];
}

export function evaluateBusinessPulse(input?: BusinessPulseInput): BusinessPulseResult;

export interface CostDriverTurnRecord {
    threadId: string;
    model: string;
    reasoningEffort?: string | null;
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    llmUsd?: number;
    toolUsd?: number;
    gpuHours?: number;
    gpuUsd?: number;
    verifiedOutcomes?: number;
}

export interface CostDriverOptions {
    cacheHitWarnThreshold?: number;
    topN?: number;
}

export interface ThreadModelCostBreakdown {
    model: string;
    reasoningEffort: string | null;
    turns: number;
    usd: number;
}

export interface ThreadCostDriverEntry {
    threadId: string;
    turns: number;
    totalUsd: number;
    llmUsd: number;
    toolUsd: number;
    gpuUsd: number;
    gpuHours: number;
    byModel: ThreadModelCostBreakdown[];
    avgInputTokens: number;
    avgOutputTokens: number;
    avgCachedTokens: number;
    cacheHitRatio: number;
    cacheMissRegression: boolean;
    verifiedOutcomes: number;
    outcomesPerDollar: number | null;
}

export interface ThreadCostDriversResult {
    threads: ThreadCostDriverEntry[];
    totalUsd: number;
    topBurners: ThreadCostDriverEntry[];
}

export function attributeThreadCostDrivers(
    turns?: CostDriverTurnRecord[],
    opts?: CostDriverOptions,
): ThreadCostDriversResult;

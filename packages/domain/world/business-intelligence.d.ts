export const BI_SCHEMA_VERSION: number;
export const PROVENANCE_STATUSES: readonly ['observed', 'derived', 'modeled', 'planned'];
export const RISK_CLASSES: readonly ['low', 'medium', 'high', 'critical'];
export const APPROVAL_POLICIES: readonly ['auto_within_limit', 'owner_review', 'dual_approval', 'manual_only'];
export const COMMAND_STATES: readonly ['draft', 'pending_approval', 'approved', 'executing', 'completed', 'rolled_back', 'rejected'];
export const SIGNAL_DIRECTIONS: readonly ['rising', 'falling', 'inflection', 'anomaly', 'stable'];
export const DATASET_LENSES: readonly ['sensor_tower', 'consumer_edge', 'whop', 'gamalytic', 'airdna', 'first_party', 'macro'];

export type ProvenanceStatus = (typeof PROVENANCE_STATUSES)[number];
export type RiskClass = (typeof RISK_CLASSES)[number];
export type ApprovalPolicy = (typeof APPROVAL_POLICIES)[number];
export type CommandState = (typeof COMMAND_STATES)[number];
export type SignalDirection = (typeof SIGNAL_DIRECTIONS)[number];
export type DatasetLens = (typeof DATASET_LENSES)[number];

export interface Provenance {
    status: ProvenanceStatus;
    source: string;
    observedAt: string | null;
    confidence: number | null;
    notes: string | null;
}

export interface ProductLine {
    id: string;
    name: string;
    pricingModel?: string;
    mrrUsd?: number;
    grossMarginPct?: number;
}

export interface BusinessProfile {
    id: string;
    name: string;
    category: string;
    stage: string;
    currency: string;
    website: string | null;
    productLines: ProductLine[];
}

export interface UnitEconomicsInput {
    currency?: string;
    mrrUsd?: number;
    arrUsd?: number;
    gmvUsd?: number;
    revenueUsd?: number;
    cogsUsd?: number;
    activeCustomers?: number;
    newCustomers?: number;
    salesMarketingSpendUsd?: number;
    avgMonthlyRevenuePerCustomerUsd?: number;
    monthlyChurnRate?: number;
    grossMarginPct?: number;
    startingMrrUsd?: number;
    expansionMrrUsd?: number;
    contractionMrrUsd?: number;
    churnedMrrUsd?: number;
    netBurnUsd?: number;
    netNewArrUsd?: number;
    cacUsd?: number;
    ltvUsd?: number;
    netDollarRetentionPct?: number;
    grossDollarRetentionPct?: number;
    provenance?: Partial<Provenance>;
}

export interface UnitEconomics {
    currency: string;
    mrrUsd: number | null;
    arrUsd: number | null;
    gmvUsd: number | null;
    revenueUsd: number | null;
    takeRatePct: number | null;
    grossMarginPct: number | null;
    arpuUsd: number | null;
    cacUsd: number | null;
    ltvUsd: number | null;
    ltvToCac: number | null;
    paybackMonths: number | null;
    monthlyChurnRatePct: number | null;
    netDollarRetentionPct: number | null;
    grossDollarRetentionPct: number | null;
    burnMultiple: number | null;
    healthFlags: Array<{ code: string; severity: 'good' | 'warn'; message: string }>;
    provenance: Provenance;
}

export interface ChannelInput {
    id?: string;
    name?: string;
    kind?: string;
    spendUsd?: number;
    revenueUsd?: number;
    customers?: number;
    grossMarginPct?: number;
    provenance?: Partial<Provenance>;
}

export interface ChannelMix {
    totalSpendUsd: number | null;
    totalRevenueUsd: number | null;
    totalCustomers: number;
    blendedRoas: number | null;
    blendedCacUsd: number | null;
    channels: Array<{
        id: string;
        name: string;
        kind: string;
        spendUsd: number | null;
        revenueUsd: number | null;
        customers: number;
        spendSharePct: number | null;
        revenueSharePct: number | null;
        roas: number | null;
        cacUsd: number | null;
        contributionUsd: number | null;
        provenance: Provenance;
    }>;
}

export interface MarketCategory {
    id?: string;
    name?: string;
    lens?: DatasetLens;
    region?: string;
    period?: string | null;
    totalMonthlyRevenueUsd?: number;
    provenance?: Partial<Provenance>;
}

export interface CompetitorSnapshot {
    id?: string;
    name?: string;
    isSelf?: boolean;
    estimatedMonthlyRevenueUsd?: number;
    estimatedMonthlyDownloads?: number;
    estimatedActiveUsers?: number;
    momGrowthPct?: number;
    yoyGrowthPct?: number;
    avgRating?: number;
    primaryChannel?: string | null;
    pricingSummary?: string | null;
    provenance?: Partial<Provenance>;
}

export interface MarketShareEstimate {
    category: { id: string; name: string; lens: DatasetLens; region: string; period: string | null };
    totalMonthlyRevenueUsd: number | null;
    hhi: number | null;
    concentration: 'fragmented' | 'moderate' | 'concentrated';
    selfRank: number | null;
    selfSharePct: number | null;
    competitors: Array<CompetitorSnapshot & { rank: number; sharePct: number | null; provenance: Provenance }>;
    provenance: Provenance;
}

export interface MetricSeries {
    id?: string;
    name?: string;
    category?: string;
    unit?: string;
    points: Array<{ period: string; value: number; provenance?: Partial<Provenance> }>;
    provenance?: Partial<Provenance>;
}

export interface TrendSignal {
    id: string;
    seriesId: string;
    name: string;
    category: string | null;
    unit: string;
    period: string | null;
    previousPeriod: string | null;
    latestValue: number | null;
    previousValue: number | null;
    delta: number | null;
    deltaPct: number | null;
    zScore: number | null;
    direction: SignalDirection;
    provenance: Provenance;
}

export interface PricingMove {
    id: string;
    competitor: string;
    plan: string;
    kind: string;
    oldPriceUsd: number | null;
    newPriceUsd: number | null;
    pctChange: number | null;
    observedAt: string | null;
    notes: string | null;
    provenance: Provenance;
}

export interface DatasetQuery {
    lens?: DatasetLens;
    category?: string;
    region?: string;
    status?: ProvenanceStatus | ProvenanceStatus[];
    minConfidence?: number;
    search?: string;
    limit?: number;
}

export interface DatasetRecord {
    id: string;
    name: string;
    lens: DatasetLens;
    category: string;
    region: string;
    cadence: string;
    rowCount: number | null;
    priceUsdPerMonth: number | null;
    description: string;
    provenance: Provenance;
}

export interface RevenueFunnelStepInput {
    id?: string;
    name?: string;
    visitors: number;
    avgOrderValueUsd?: number;
    benchmarkConversionRate?: number;
    recommendedAction?: string;
}

export interface RevenueFunnel {
    periodDays: number;
    avgOrderValueUsd: number | null;
    entryVisitors: number;
    convertedVisitors: number;
    overallConversionRatePct: number | null;
    observedRevenueUsd: number | null;
    totalRevenueAtRiskUsd: number | null;
    totalRecoverableRevenueUsd: number | null;
    biggestLeakStepId: string | null;
    steps: Array<{
        id: string;
        name: string;
        visitors: number;
        dropOffCount: number;
        conversionRatePct: number | null;
        cumulativeRatePct: number | null;
        downstreamConversionPct: number | null;
        revenueAtRiskUsd: number | null;
        monthlyRevenueAtRiskUsd: number | null;
        recoverableRevenueUsd: number | null;
        monthlyRecoverableRevenueUsd: number | null;
        recommendedAction: string | null;
    }>;
    provenance: Provenance;
}

export interface CohortRetentionTable {
    periods: number;
    cohorts: Array<{
        cohort: string;
        startingRevenueUsd: number | null;
        startingLogos: number;
        revenueRetentionPct: Array<number | null>;
        logoRetentionPct: Array<number | null>;
    }>;
    avgRevenueRetentionPct: Array<number | null>;
    avgLogoRetentionPct: Array<number | null>;
    provenance: Provenance;
}

export interface SessionOpportunity {
    id: string;
    sessionId: string;
    path: string;
    findingKind: string;
    summary: string;
    impactedVisitorsPerMonth: number;
    conversionDropPct: number | null;
    avgOrderValueUsd: number | null;
    estimatedMonthlyLossUsd: number | null;
    estimatedAnnualLossUsd: number | null;
    severity: RiskClass;
    recommendedFix: string;
    suggestedCommand: Record<string, unknown> | null;
    provenance: Provenance;
}

export interface ExperimentReadout {
    id: string;
    name: string;
    hypothesis: string;
    control: { visitors: number; conversions: number; revenueUsd: number | null; conversionRatePct: number | null; rpvUsd: number | null };
    variant: { visitors: number; conversions: number; revenueUsd: number | null; conversionRatePct: number | null; rpvUsd: number | null };
    conversionLiftPct: number | null;
    rpvDeltaUsd: number | null;
    rpvLiftPct: number | null;
    estimatedMonthlyImpactUsd: number | null;
    estimatedAnnualImpactUsd: number | null;
    zScore: number | null;
    pValue: number | null;
    confidencePct: number | null;
    statisticallySignificant: boolean;
    decision: 'ship_variant' | 'keep_control' | 'keep_running' | 'inconclusive';
    provenance: Provenance;
}

export interface BusinessCommand {
    id: string;
    title: string;
    intent: string;
    target: string;
    action: string;
    spendLimitUsd: number | null;
    riskClass: RiskClass;
    approvalPolicy: ApprovalPolicy;
    expectedImpactUsd: number | null;
    expectedRoiMultiple: number | null;
    rollbackPlan: string;
    evidenceRefs: string[];
    state: CommandState;
    createdAt: string;
    approvedBy: string | null;
    approvedAt: string | null;
}

export interface TelemetryRollup {
    telemetrySummary: {
        totalEvents: number;
        uniqueSessions: number;
        pageviews: number;
        clicks: number;
        rageClicks: number;
        deadClicks: number;
        errors: number;
        errorRatePct: number | null;
        p95LatencyMs: number | null;
        flagExposures: Record<string, number>;
    };
    businessRollup: {
        revenueObservedUsd: number | null;
        ordersCount: number;
        avgOrderValueUsd: number | null;
        revenuePerSessionUsd: number | null;
        funnel: RevenueFunnel;
        frictionHotspots: Array<{
            path: string;
            pageviews: number;
            rageClicks: number;
            deadClicks: number;
            errors: number;
            frictionScore: number;
            estimatedRevenueDragUsd: number | null;
        }>;
    };
    provenance: Provenance;
}

export interface BusinessIntelligenceSnapshot {
    schemaVersion: number;
    profile: BusinessProfile;
    economics: UnitEconomics;
    channelMix: ChannelMix;
    market: MarketShareEstimate;
    signals: TrendSignal[];
    pricing: { totalMoves: number; increases: number; decreases: number; avgPctChange: number | null; moves: PricingMove[] };
    datasets: DatasetRecord[];
    funnel: RevenueFunnel;
    cohorts: CohortRetentionTable;
    sessionOpportunities: { count: number; totalMonthlyLossUsd: number | null; totalAnnualLossUsd: number | null; opportunities: SessionOpportunity[] };
    experiments: ExperimentReadout[];
    commands: BusinessCommand[];
    telemetry: TelemetryRollup;
}

export function provenance(input?: Partial<Provenance>): Provenance;
export function computeUnitEconomics(input?: UnitEconomicsInput): UnitEconomics;
export function computeChannelMix(channels?: ChannelInput[]): ChannelMix;
export function computeMarketShare(category?: MarketCategory, competitors?: CompetitorSnapshot[], own?: CompetitorSnapshot & { mrrUsd?: number } | null): MarketShareEstimate;
export function detectTrendSignals(seriesList?: MetricSeries[], opts?: { zThreshold?: number; minHistory?: number }): TrendSignal[];
export function summarizePricingMoves(moves?: Array<Partial<PricingMove>>): { totalMoves: number; increases: number; decreases: number; avgPctChange: number | null; moves: PricingMove[] };
export function filterDatasets(datasets?: Array<Record<string, unknown>>, query?: DatasetQuery): DatasetRecord[];
export function analyzeRevenueFunnel(steps?: RevenueFunnelStepInput[], opts?: { avgOrderValueUsd?: number; periodDays?: number; recoverableCaptureRate?: number }): RevenueFunnel;
export function buildCohortRetentionTable(cohorts?: Array<{ cohort: string; revenueByPeriodUsd?: number[]; logosByPeriod?: number[] }>): CohortRetentionTable;
export function scoreSessionOpportunities(opportunities?: Array<Partial<SessionOpportunity>>): { count: number; totalMonthlyLossUsd: number | null; totalAnnualLossUsd: number | null; opportunities: SessionOpportunity[] };
export function evaluateExperiment(exp?: Record<string, unknown>): ExperimentReadout;
export function validateBusinessCommand(cmd: unknown): string[];
export function createBusinessCommand(input?: Partial<BusinessCommand>): BusinessCommand;
export function commandFromSessionOpportunity(opportunity: Partial<SessionOpportunity>, overrides?: Partial<BusinessCommand>): BusinessCommand;
export function rollupTelemetryToBusiness(events?: Array<Record<string, unknown>>, orders?: Array<Record<string, unknown>>, sessions?: Array<Record<string, unknown>>, opts?: { defaultAvgOrderValueUsd?: number; periodDays?: number }): TelemetryRollup;
export function validateBusinessWorkspace(doc: unknown): string[];
export function buildBusinessSnapshot(doc?: Record<string, unknown>): BusinessIntelligenceSnapshot;
export function parseBusinessWorkspace(text: string): { doc: Record<string, unknown> | null; snapshot: BusinessIntelligenceSnapshot | null; problems: string[] };

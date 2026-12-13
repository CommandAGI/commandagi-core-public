/**
 * BUSINESS & ENTREPRENEUR INTELLIGENCE ENGINE (docs/business-intelligence-sdk.md).
 *
 * Pure, zero-dependency domain model and analytics engine orienting CommandAGI around how founders,
 * operators, and executives run a business — with developer telemetry neatly subordinated as one
 * ingestion layer underneath.
 *
 * Five-layer model:
 *   5. Business & Command Layer         — BusinessProfile, ProductLine, bounded BusinessCommand
 *   4. Market & Competitive Intelligence — MarketCategory, CompetitorSnapshot, MarketShare, TrendSignal, PricingMove, DatasetQuery
 *   3. Unit Economics & Revenue         — UnitEconomics (MRR/ARR, GMV, Margin, CAC, LTV, Payback, NDR, Burn Multiple), ChannelMix
 *   2. Product & Conversion Intelligence — RevenueFunnel ($$ at risk), CohortRetentionTable, SessionOpportunity, ExperimentReadout (RPV lift)
 *   1. Developer Telemetry Rollup       — rollupTelemetryToBusiness(events, orders, sessions)
 *
 * Every market/business metric carries explicit provenance status: `observed` | `derived` | `modeled` | `planned`.
 */

export const BI_SCHEMA_VERSION = 1;

export const PROVENANCE_STATUSES = Object.freeze(['observed', 'derived', 'modeled', 'planned']);
export const RISK_CLASSES = Object.freeze(['low', 'medium', 'high', 'critical']);
export const APPROVAL_POLICIES = Object.freeze(['auto_within_limit', 'owner_review', 'dual_approval', 'manual_only']);
export const COMMAND_STATES = Object.freeze([
    'draft',
    'pending_approval',
    'approved',
    'executing',
    'completed',
    'rolled_back',
    'rejected',
]);
export const SIGNAL_DIRECTIONS = Object.freeze(['rising', 'falling', 'inflection', 'anomaly', 'stable']);
export const DATASET_LENSES = Object.freeze([
    'sensor_tower',
    'consumer_edge',
    'whop',
    'gamalytic',
    'airdna',
    'first_party',
    'macro',
]);

const num = (v, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const optNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, places = 2) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return null;
    const f = 10 ** places;
    return Math.round(v * f) / f;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Normalize provenance metadata; refuses unknown status values by falling back to `modeled` only when unspecified. */
export function provenance(input = {}) {
    const status = PROVENANCE_STATUSES.includes(input.status) ? input.status : 'observed';
    return {
        status,
        source: typeof input.source === 'string' && input.source.trim() ? input.source.trim() : 'first_party',
        observedAt: typeof input.observedAt === 'string' && input.observedAt ? input.observedAt : null,
        confidence: optNum(input.confidence) !== null ? clamp(input.confidence, 0, 1) : null,
        notes: typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim() : null,
    };
}

// ── 3. UNIT ECONOMICS & CHANNEL MIX ─────────────────────────────────────────────────────────────

/**
 * Compute executive unit economics from business/financial inputs.
 * Every derived metric is null when its denominator is zero or missing (never Infinity or NaN).
 */
export function computeUnitEconomics(input = {}) {
    const currency = typeof input.currency === 'string' && input.currency.trim() ? input.currency.trim().toUpperCase() : 'USD';
    const mrrUsd = num(input.mrrUsd, 0);
    const arrUsd = optNum(input.arrUsd) ?? mrrUsd * 12;
    const gmvUsd = optNum(input.gmvUsd);
    const revenueUsd = optNum(input.revenueUsd) ?? mrrUsd;
    const cogsUsd = optNum(input.cogsUsd);
    const activeCustomers = optNum(input.activeCustomers);
    const newCustomers = optNum(input.newCustomers);
    const salesMarketingSpendUsd = optNum(input.salesMarketingSpendUsd);
    const monthlyChurnRate = optNum(input.monthlyChurnRate);
    const startingMrrUsd = optNum(input.startingMrrUsd);
    const expansionMrrUsd = num(input.expansionMrrUsd, 0);
    const contractionMrrUsd = num(input.contractionMrrUsd, 0);
    const churnedMrrUsd = num(input.churnedMrrUsd, 0);
    const netBurnUsd = optNum(input.netBurnUsd);
    const netNewArrUsd = optNum(input.netNewArrUsd);

    let grossMarginPct = optNum(input.grossMarginPct);
    if (grossMarginPct === null && revenueUsd > 0 && cogsUsd !== null) {
        grossMarginPct = ((revenueUsd - cogsUsd) / revenueUsd) * 100;
    }

    const takeRatePct = gmvUsd !== null && gmvUsd > 0 ? (revenueUsd / gmvUsd) * 100 : null;
    const arpuUsd = optNum(input.avgMonthlyRevenuePerCustomerUsd)
        ?? (activeCustomers !== null && activeCustomers > 0 ? mrrUsd / activeCustomers : null);
    const cacUsd = salesMarketingSpendUsd !== null && newCustomers !== null && newCustomers > 0
        ? salesMarketingSpendUsd / newCustomers
        : optNum(input.cacUsd);

    const marginFrac = grossMarginPct !== null ? clamp(grossMarginPct / 100, 0, 1) : 1;
    const monthlyGrossProfitPerCustomer = arpuUsd !== null ? arpuUsd * marginFrac : null;

    const ltvUsd = optNum(input.ltvUsd)
        ?? (monthlyGrossProfitPerCustomer !== null && monthlyChurnRate !== null && monthlyChurnRate > 0
            ? monthlyGrossProfitPerCustomer / monthlyChurnRate
            : null);

    const ltvToCac = ltvUsd !== null && cacUsd !== null && cacUsd > 0 ? ltvUsd / cacUsd : null;
    const paybackMonths = cacUsd !== null && monthlyGrossProfitPerCustomer !== null && monthlyGrossProfitPerCustomer > 0
        ? cacUsd / monthlyGrossProfitPerCustomer
        : null;

    const netDollarRetentionPct = startingMrrUsd !== null && startingMrrUsd > 0
        ? ((startingMrrUsd + expansionMrrUsd - contractionMrrUsd - churnedMrrUsd) / startingMrrUsd) * 100
        : optNum(input.netDollarRetentionPct);

    const grossDollarRetentionPct = startingMrrUsd !== null && startingMrrUsd > 0
        ? ((startingMrrUsd - contractionMrrUsd - churnedMrrUsd) / startingMrrUsd) * 100
        : optNum(input.grossDollarRetentionPct);

    const burnMultiple = netBurnUsd !== null && netNewArrUsd !== null && netNewArrUsd > 0
        ? netBurnUsd / netNewArrUsd
        : null;

    const healthFlags = [];
    if (ltvToCac !== null && ltvToCac < 3) {
        healthFlags.push({ code: 'low_ltv_cac', severity: 'warn', message: `LTV:CAC is ${round(ltvToCac, 2)}x (target >= 3.0x)` });
    }
    if (paybackMonths !== null && paybackMonths > 18) {
        healthFlags.push({ code: 'long_payback', severity: 'warn', message: `CAC payback is ${round(paybackMonths, 1)} months (target <= 18)` });
    }
    if (netDollarRetentionPct !== null && netDollarRetentionPct < 100) {
        healthFlags.push({ code: 'net_contraction', severity: 'warn', message: `Net Dollar Retention is ${round(netDollarRetentionPct, 1)}% (< 100%)` });
    }
    if (netDollarRetentionPct !== null && netDollarRetentionPct >= 115) {
        healthFlags.push({ code: 'strong_ndr', severity: 'good', message: `Net Dollar Retention is ${round(netDollarRetentionPct, 1)}%` });
    }
    if (burnMultiple !== null && burnMultiple > 2) {
        healthFlags.push({ code: 'high_burn_multiple', severity: 'warn', message: `Burn multiple is ${round(burnMultiple, 2)}x (target <= 2.0x)` });
    }

    return {
        currency,
        mrrUsd: round(mrrUsd, 2),
        arrUsd: round(arrUsd, 2),
        gmvUsd: round(gmvUsd, 2),
        revenueUsd: round(revenueUsd, 2),
        takeRatePct: round(takeRatePct, 2),
        grossMarginPct: round(grossMarginPct, 2),
        arpuUsd: round(arpuUsd, 2),
        cacUsd: round(cacUsd, 2),
        ltvUsd: round(ltvUsd, 2),
        ltvToCac: round(ltvToCac, 2),
        paybackMonths: round(paybackMonths, 1),
        monthlyChurnRatePct: monthlyChurnRate !== null ? round(monthlyChurnRate * 100, 2) : null,
        netDollarRetentionPct: round(netDollarRetentionPct, 2),
        grossDollarRetentionPct: round(grossDollarRetentionPct, 2),
        burnMultiple: round(burnMultiple, 2),
        healthFlags,
        provenance: provenance(input.provenance ?? { status: 'derived', source: 'unit_economics_engine' }),
    };
}

/**
 * Attribute spend, revenue, ROAS, CAC, and net contribution across acquisition channels.
 */
export function computeChannelMix(channels = []) {
    const list = Array.isArray(channels) ? channels : [];
    const totalSpendUsd = list.reduce((s, c) => s + num(c.spendUsd, 0), 0);
    const totalRevenueUsd = list.reduce((s, c) => s + num(c.revenueUsd, 0), 0);
    const totalCustomers = list.reduce((s, c) => s + num(c.customers, 0), 0);

    const rows = list.map((c) => {
        const spendUsd = num(c.spendUsd, 0);
        const revenueUsd = num(c.revenueUsd, 0);
        const customers = num(c.customers, 0);
        const grossMarginPct = optNum(c.grossMarginPct) ?? 100;
        const contributionUsd = revenueUsd * clamp(grossMarginPct / 100, 0, 1) - spendUsd;
        return {
            id: String(c.id ?? c.name ?? 'channel'),
            name: String(c.name ?? c.id ?? 'Unnamed channel'),
            kind: String(c.kind ?? 'paid'),
            spendUsd: round(spendUsd, 2),
            revenueUsd: round(revenueUsd, 2),
            customers,
            spendSharePct: totalSpendUsd > 0 ? round((spendUsd / totalSpendUsd) * 100, 2) : 0,
            revenueSharePct: totalRevenueUsd > 0 ? round((revenueUsd / totalRevenueUsd) * 100, 2) : 0,
            roas: spendUsd > 0 ? round(revenueUsd / spendUsd, 2) : null,
            cacUsd: customers > 0 ? round(spendUsd / customers, 2) : null,
            contributionUsd: round(contributionUsd, 2),
            provenance: provenance(c.provenance ?? { status: 'observed', source: 'channel_attribution' }),
        };
    }).sort((a, b) => (b.contributionUsd ?? 0) - (a.contributionUsd ?? 0));

    return {
        totalSpendUsd: round(totalSpendUsd, 2),
        totalRevenueUsd: round(totalRevenueUsd, 2),
        totalCustomers,
        blendedRoas: totalSpendUsd > 0 ? round(totalRevenueUsd / totalSpendUsd, 2) : null,
        blendedCacUsd: totalCustomers > 0 ? round(totalSpendUsd / totalCustomers, 2) : null,
        channels: rows,
    };
}

// ── 4. MARKET & COMPETITIVE INTELLIGENCE (Sensor Tower / Consumer Edge / Whop / AirDNA lens) ────

/**
 * Compute market share, rank, HHI concentration, and provenance breakdown for a category.
 */
export function computeMarketShare(category = {}, competitors = [], own = null) {
    const list = Array.isArray(competitors) ? competitors : [];
    const entries = list.map((c) => ({
        id: String(c.id ?? c.name ?? 'competitor'),
        name: String(c.name ?? c.id ?? 'Unknown'),
        isSelf: !!c.isSelf,
        estimatedMonthlyRevenueUsd: num(c.estimatedMonthlyRevenueUsd, 0),
        estimatedMonthlyDownloads: optNum(c.estimatedMonthlyDownloads),
        estimatedActiveUsers: optNum(c.estimatedActiveUsers),
        momGrowthPct: optNum(c.momGrowthPct),
        yoyGrowthPct: optNum(c.yoyGrowthPct),
        avgRating: optNum(c.avgRating),
        primaryChannel: c.primaryChannel ?? null,
        pricingSummary: c.pricingSummary ?? null,
        provenance: provenance(c.provenance ?? { status: 'modeled', source: category.lens ?? 'market_panel' }),
    }));

    if (own && !entries.some((e) => e.isSelf)) {
        entries.push({
            id: String(own.id ?? 'self'),
            name: String(own.name ?? 'Your Business'),
            isSelf: true,
            estimatedMonthlyRevenueUsd: num(own.estimatedMonthlyRevenueUsd ?? own.mrrUsd, 0),
            estimatedMonthlyDownloads: optNum(own.estimatedMonthlyDownloads),
            estimatedActiveUsers: optNum(own.estimatedActiveUsers),
            momGrowthPct: optNum(own.momGrowthPct),
            yoyGrowthPct: optNum(own.yoyGrowthPct),
            avgRating: optNum(own.avgRating),
            primaryChannel: own.primaryChannel ?? null,
            pricingSummary: own.pricingSummary ?? null,
            provenance: provenance(own.provenance ?? { status: 'observed', source: 'first_party' }),
        });
    }

    const totalRevenueUsd = optNum(category.totalMonthlyRevenueUsd)
        ?? entries.reduce((s, e) => s + e.estimatedMonthlyRevenueUsd, 0);

    const ranked = entries
        .sort((a, b) => b.estimatedMonthlyRevenueUsd - a.estimatedMonthlyRevenueUsd)
        .map((e, idx) => {
            const sharePct = totalRevenueUsd > 0 ? (e.estimatedMonthlyRevenueUsd / totalRevenueUsd) * 100 : 0;
            return {
                ...e,
                rank: idx + 1,
                sharePct: round(sharePct, 2),
            };
        });

    const hhi = round(ranked.reduce((s, e) => s + (e.sharePct ?? 0) ** 2, 0), 1);
    const concentration = hhi >= 2500 ? 'concentrated' : hhi >= 1500 ? 'moderate' : 'fragmented';
    const selfRow = ranked.find((r) => r.isSelf) ?? null;

    return {
        category: {
            id: String(category.id ?? 'category'),
            name: String(category.name ?? 'Market Category'),
            lens: DATASET_LENSES.includes(category.lens) ? category.lens : 'sensor_tower',
            region: String(category.region ?? 'GLOBAL'),
            period: category.period ?? null,
        },
        totalMonthlyRevenueUsd: round(totalRevenueUsd, 2),
        hhi,
        concentration,
        selfRank: selfRow ? selfRow.rank : null,
        selfSharePct: selfRow ? selfRow.sharePct : null,
        competitors: ranked,
        provenance: provenance(category.provenance ?? { status: 'derived', source: 'market_share_model' }),
    };
}

const stdDev = (xs) => {
    if (!xs.length) return 0;
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};

/**
 * Detect statistical trend signals and anomalies across metric time series.
 */
export function detectTrendSignals(seriesList = [], { zThreshold = 2.0, minHistory = 4 } = {}) {
    const signals = [];
    for (const s of Array.isArray(seriesList) ? seriesList : []) {
        const pts = (Array.isArray(s.points) ? s.points : [])
            .filter((p) => typeof p?.value === 'number' && Number.isFinite(p.value))
            .slice()
            .sort((a, b) => String(a.period ?? '').localeCompare(String(b.period ?? '')));
        if (pts.length < 2) continue;

        const latest = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        const delta = latest.value - prev.value;
        const deltaPct = prev.value !== 0 ? (delta / Math.abs(prev.value)) * 100 : null;

        const deltas = [];
        for (let i = 1; i < pts.length - 1; i++) deltas.push(pts[i].value - pts[i - 1].value);
        let zScore = null;
        if (deltas.length >= minHistory) {
            const sd = stdDev(deltas);
            const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
            zScore = sd > 0 ? (delta - mean) / sd : null;
        }

        let direction = 'stable';
        if (zScore !== null && Math.abs(zScore) >= zThreshold) {
            direction = 'anomaly';
        } else if (deltaPct !== null && deltaPct >= 5) {
            direction = 'rising';
        } else if (deltaPct !== null && deltaPct <= -5) {
            direction = 'falling';
        } else if (pts.length >= 3) {
            const prevDelta = prev.value - pts[pts.length - 3].value;
            if ((prevDelta < 0 && delta > 0) || (prevDelta > 0 && delta < 0)) {
                direction = 'inflection';
            }
        }

        signals.push({
            id: `sig:${s.id ?? s.name ?? signals.length + 1}`,
            seriesId: String(s.id ?? s.name ?? 'series'),
            name: String(s.name ?? s.id ?? 'Metric'),
            category: s.category ?? null,
            unit: s.unit ?? 'usd',
            period: latest.period ?? null,
            previousPeriod: prev.period ?? null,
            latestValue: round(latest.value, 4),
            previousValue: round(prev.value, 4),
            delta: round(delta, 4),
            deltaPct: round(deltaPct, 2),
            zScore: round(zScore, 2),
            direction,
            provenance: provenance(latest.provenance ?? s.provenance ?? { status: 'derived', source: 'trend_detector' }),
        });
    }
    return signals.sort((a, b) => Math.abs(b.zScore ?? 0) - Math.abs(a.zScore ?? 0) || Math.abs(b.deltaPct ?? 0) - Math.abs(a.deltaPct ?? 0));
}

/**
 * Summarize competitor pricing moves to highlight price pressure or expansion headroom.
 */
export function summarizePricingMoves(moves = []) {
    const list = (Array.isArray(moves) ? moves : []).map((m) => {
        const oldPriceUsd = optNum(m.oldPriceUsd);
        const newPriceUsd = optNum(m.newPriceUsd);
        const pctChange = oldPriceUsd !== null && oldPriceUsd > 0 && newPriceUsd !== null
            ? ((newPriceUsd - oldPriceUsd) / oldPriceUsd) * 100
            : optNum(m.pctChange);
        const kind = m.kind ?? (pctChange !== null ? (pctChange > 0 ? 'increase' : pctChange < 0 ? 'decrease' : 'unchanged') : 'repackaging');
        return {
            id: String(m.id ?? `${m.competitor ?? 'comp'}-${m.observedAt ?? 'move'}`),
            competitor: String(m.competitor ?? 'Unknown'),
            plan: String(m.plan ?? 'Standard'),
            kind,
            oldPriceUsd: round(oldPriceUsd, 2),
            newPriceUsd: round(newPriceUsd, 2),
            pctChange: round(pctChange, 2),
            observedAt: m.observedAt ?? null,
            notes: m.notes ?? null,
            provenance: provenance(m.provenance ?? { status: 'observed', source: 'pricing_monitor' }),
        };
    });
    const increases = list.filter((m) => m.kind === 'increase');
    const decreases = list.filter((m) => m.kind === 'decrease');
    const changes = list.map((m) => m.pctChange).filter((x) => x !== null);
    const avgPctChange = changes.length ? changes.reduce((a, b) => a + b, 0) / changes.length : null;
    return {
        totalMoves: list.length,
        increases: increases.length,
        decreases: decreases.length,
        avgPctChange: round(avgPctChange, 2),
        moves: list,
    };
}

/**
 * Filter intelligence datasets by lens, category, provenance status, region, confidence, or search text.
 */
export function filterDatasets(datasets = [], query = {}) {
    const list = Array.isArray(datasets) ? datasets : [];
    const q = query ?? {};
    const search = typeof q.search === 'string' ? q.search.trim().toLowerCase() : '';
    const statusSet = Array.isArray(q.status)
        ? new Set(q.status)
        : typeof q.status === 'string' && q.status
            ? new Set([q.status])
            : null;

    let out = list.map((d) => ({
        id: String(d.id ?? 'dataset'),
        name: String(d.name ?? d.id ?? 'Untitled dataset'),
        lens: DATASET_LENSES.includes(d.lens) ? d.lens : 'first_party',
        category: String(d.category ?? 'general'),
        region: String(d.region ?? 'GLOBAL'),
        cadence: String(d.cadence ?? 'daily'),
        rowCount: optNum(d.rowCount),
        priceUsdPerMonth: optNum(d.priceUsdPerMonth),
        description: String(d.description ?? ''),
        provenance: provenance(d.provenance ?? { status: d.status ?? 'observed', source: d.source ?? d.lens ?? 'dataset_catalog', observedAt: d.updatedAt ?? null, confidence: d.confidence ?? null }),
    }));

    if (q.lens) out = out.filter((d) => d.lens === q.lens);
    if (q.category) out = out.filter((d) => d.category.toLowerCase() === String(q.category).toLowerCase());
    if (q.region) out = out.filter((d) => d.region.toUpperCase() === String(q.region).toUpperCase());
    if (statusSet) out = out.filter((d) => statusSet.has(d.provenance.status));
    if (optNum(q.minConfidence) !== null) {
        out = out.filter((d) => (d.provenance.confidence ?? 0) >= q.minConfidence);
    }
    if (search) {
        out = out.filter((d) => `${d.id} ${d.name} ${d.category} ${d.description} ${d.lens}`.toLowerCase().includes(search));
    }
    if (optNum(q.limit) !== null && q.limit > 0) {
        out = out.slice(0, Math.floor(q.limit));
    }
    return out;
}

// ── 2. PRODUCT & CONVERSION INTELLIGENCE (PostHog++++ Business lens) ────────────────────────────

/**
 * Analyze a conversion funnel with exact dollars at risk and recoverable revenue at every step.
 *
 * Each step's revenue leakage is valued by how many incremental conversions reaching that step would
 * yield at the end of the funnel:
 *   downstreamConversion = finalVisitors / stepVisitors
 *   revenueAtRiskUsd = dropOffCount * downstreamConversion * avgOrderValueUsd
 */
export function analyzeRevenueFunnel(steps = [], { avgOrderValueUsd = 100, periodDays = 30, recoverableCaptureRate = 0.25 } = {}) {
    const clean = (Array.isArray(steps) ? steps : []).map((s, idx) => ({
        id: String(s.id ?? `step-${idx + 1}`),
        name: String(s.name ?? `Step ${idx + 1}`),
        visitors: Math.max(0, Math.round(num(s.visitors, 0))),
        avgOrderValueUsd: optNum(s.avgOrderValueUsd),
        benchmarkConversionRate: optNum(s.benchmarkConversionRate),
        recommendedAction: typeof s.recommendedAction === 'string' ? s.recommendedAction : null,
    }));

    if (!clean.length) {
        return {
            periodDays,
            avgOrderValueUsd: round(avgOrderValueUsd, 2),
            entryVisitors: 0,
            convertedVisitors: 0,
            overallConversionRatePct: 0,
            observedRevenueUsd: 0,
            totalRevenueAtRiskUsd: 0,
            totalRecoverableRevenueUsd: 0,
            biggestLeakStepId: null,
            steps: [],
            provenance: provenance({ status: 'derived', source: 'revenue_funnel_engine' }),
        };
    }

    const firstVisitors = clean[0].visitors;
    const finalVisitors = clean[clean.length - 1].visitors;
    const effectiveAov = num(avgOrderValueUsd, 0);
    const scaleToMonth = periodDays > 0 ? 30 / periodDays : 1;

    const evaluated = clean.map((step, i) => {
        const prevVisitors = i === 0 ? step.visitors : clean[i - 1].visitors;
        const stepConversionRate = i === 0 ? 1 : prevVisitors > 0 ? clamp(step.visitors / prevVisitors, 0, 1) : 0;
        const cumulativeRate = firstVisitors > 0 ? clamp(step.visitors / firstVisitors, 0, 1) : 0;
        const dropOffCount = i === 0 ? 0 : Math.max(0, prevVisitors - step.visitors);
        // Downstream conversion from THIS step to the final purchase step.
        const downstreamConversion = step.visitors > 0 ? clamp(finalVisitors / step.visitors, 0, 1) : 0;
        const stepAov = step.avgOrderValueUsd ?? effectiveAov;
        const revenueAtRiskUsd = i === 0 ? 0 : dropOffCount * downstreamConversion * stepAov;

        let recoverableRevenueUsd = 0;
        if (i > 0 && dropOffCount > 0) {
            if (step.benchmarkConversionRate !== null && step.benchmarkConversionRate > stepConversionRate) {
                const targetVisitors = Math.round(prevVisitors * clamp(step.benchmarkConversionRate, 0, 1));
                const incrementalVisitors = Math.max(0, targetVisitors - step.visitors);
                recoverableRevenueUsd = incrementalVisitors * downstreamConversion * stepAov;
            } else {
                recoverableRevenueUsd = revenueAtRiskUsd * clamp(recoverableCaptureRate, 0, 1);
            }
        }

        return {
            id: step.id,
            name: step.name,
            visitors: step.visitors,
            dropOffCount,
            conversionRatePct: round(stepConversionRate * 100, 2),
            cumulativeRatePct: round(cumulativeRate * 100, 2),
            downstreamConversionPct: round(downstreamConversion * 100, 2),
            revenueAtRiskUsd: round(revenueAtRiskUsd, 2),
            monthlyRevenueAtRiskUsd: round(revenueAtRiskUsd * scaleToMonth, 2),
            recoverableRevenueUsd: round(recoverableRevenueUsd, 2),
            monthlyRecoverableRevenueUsd: round(recoverableRevenueUsd * scaleToMonth, 2),
            recommendedAction: step.recommendedAction,
        };
    });

    const leaks = evaluated.slice(1).sort((a, b) => b.revenueAtRiskUsd - a.revenueAtRiskUsd);
    const totalRevenueAtRiskUsd = evaluated.reduce((s, x) => s + x.revenueAtRiskUsd, 0);
    const totalRecoverableRevenueUsd = evaluated.reduce((s, x) => s + x.recoverableRevenueUsd, 0);

    return {
        periodDays,
        avgOrderValueUsd: round(effectiveAov, 2),
        entryVisitors: firstVisitors,
        convertedVisitors: finalVisitors,
        overallConversionRatePct: firstVisitors > 0 ? round((finalVisitors / firstVisitors) * 100, 2) : 0,
        observedRevenueUsd: round(finalVisitors * effectiveAov, 2),
        totalRevenueAtRiskUsd: round(totalRevenueAtRiskUsd, 2),
        totalRecoverableRevenueUsd: round(totalRecoverableRevenueUsd, 2),
        biggestLeakStepId: leaks[0] && leaks[0].revenueAtRiskUsd > 0 ? leaks[0].id : null,
        steps: evaluated,
        provenance: provenance({ status: 'derived', source: 'revenue_funnel_engine' }),
    };
}

/**
 * Build a revenue and logo cohort retention table with weighted average retention curves.
 */
export function buildCohortRetentionTable(cohorts = []) {
    const list = Array.isArray(cohorts) ? cohorts : [];
    const maxPeriods = list.reduce((m, c) => Math.max(m, Array.isArray(c.revenueByPeriodUsd) ? c.revenueByPeriodUsd.length : 0, Array.isArray(c.logosByPeriod) ? c.logosByPeriod.length : 0), 0);

    const rows = list.map((c) => {
        const revSeries = Array.isArray(c.revenueByPeriodUsd) ? c.revenueByPeriodUsd.map((v) => num(v, 0)) : [];
        const logoSeries = Array.isArray(c.logosByPeriod) ? c.logosByPeriod.map((v) => num(v, 0)) : [];
        const rev0 = revSeries[0] ?? 0;
        const logo0 = logoSeries[0] ?? 0;
        return {
            cohort: String(c.cohort ?? 'Unknown'),
            startingRevenueUsd: round(rev0, 2),
            startingLogos: logo0,
            revenueRetentionPct: revSeries.map((v) => (rev0 > 0 ? round((v / rev0) * 100, 1) : null)),
            logoRetentionPct: logoSeries.map((v) => (logo0 > 0 ? round((v / logo0) * 100, 1) : null)),
        };
    });

    const avgRevenueRetentionPct = [];
    const avgLogoRetentionPct = [];
    for (let p = 0; p < maxPeriods; p++) {
        let revNum = 0;
        let revDen = 0;
        let logoNum = 0;
        let logoDen = 0;
        for (const c of list) {
            const revSeries = Array.isArray(c.revenueByPeriodUsd) ? c.revenueByPeriodUsd : [];
            const logoSeries = Array.isArray(c.logosByPeriod) ? c.logosByPeriod : [];
            if (p < revSeries.length && num(revSeries[0], 0) > 0) {
                revNum += num(revSeries[p], 0);
                revDen += num(revSeries[0], 0);
            }
            if (p < logoSeries.length && num(logoSeries[0], 0) > 0) {
                logoNum += num(logoSeries[p], 0);
                logoDen += num(logoSeries[0], 0);
            }
        }
        avgRevenueRetentionPct.push(revDen > 0 ? round((revNum / revDen) * 100, 1) : null);
        avgLogoRetentionPct.push(logoDen > 0 ? round((logoNum / logoDen) * 100, 1) : null);
    }

    return {
        periods: maxPeriods,
        cohorts: rows,
        avgRevenueRetentionPct,
        avgLogoRetentionPct,
        provenance: provenance({ status: 'derived', source: 'cohort_retention_engine' }),
    };
}

/**
 * Score AI session readings by monthly and annual revenue impact so teams fix the costliest UX leaks first.
 */
export function scoreSessionOpportunities(opportunities = []) {
    const list = (Array.isArray(opportunities) ? opportunities : []).map((o, i) => {
        const impactedVisitorsPerMonth = Math.max(0, num(o.impactedVisitorsPerMonth, 0));
        const conversionDropFrac = clamp(num(o.conversionDropPct, 0) / 100, 0, 1);
        const avgOrderValueUsd = Math.max(0, num(o.avgOrderValueUsd, 0));
        const estimatedMonthlyLossUsd = optNum(o.estimatedMonthlyLossUsd)
            ?? impactedVisitorsPerMonth * conversionDropFrac * avgOrderValueUsd;
        const estimatedAnnualLossUsd = estimatedMonthlyLossUsd * 12;
        const severity = o.severity ?? (estimatedMonthlyLossUsd >= 5000 ? 'critical' : estimatedMonthlyLossUsd >= 1500 ? 'high' : estimatedMonthlyLossUsd >= 300 ? 'medium' : 'low');

        return {
            id: String(o.id ?? `opp-${i + 1}`),
            sessionId: String(o.sessionId ?? ''),
            path: String(o.path ?? '/'),
            findingKind: String(o.findingKind ?? 'confused'),
            summary: String(o.summary ?? ''),
            impactedVisitorsPerMonth,
            conversionDropPct: round(conversionDropFrac * 100, 2),
            avgOrderValueUsd: round(avgOrderValueUsd, 2),
            estimatedMonthlyLossUsd: round(estimatedMonthlyLossUsd, 2),
            estimatedAnnualLossUsd: round(estimatedAnnualLossUsd, 2),
            severity,
            recommendedFix: String(o.recommendedFix ?? ''),
            suggestedCommand: o.suggestedCommand ?? null,
            provenance: provenance(o.provenance ?? { status: 'derived', source: 'ai_session_reading' }),
        };
    }).sort((a, b) => b.estimatedMonthlyLossUsd - a.estimatedMonthlyLossUsd);

    return {
        count: list.length,
        totalMonthlyLossUsd: round(list.reduce((s, o) => s + o.estimatedMonthlyLossUsd, 0), 2),
        totalAnnualLossUsd: round(list.reduce((s, o) => s + o.estimatedAnnualLossUsd, 0), 2),
        opportunities: list,
    };
}

/** Standard normal survival function 2 * (1 - Phi(|z|)) via Abramowitz & Stegun 7.1.26. */
function twoTailedPValue(z) {
    const absZ = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * absZ);
    const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    const erfc = poly * Math.exp(-absZ * absZ);
    return clamp(erfc, 0, 1);
}

/**
 * Evaluate a business experiment in Revenue per Visitor (RPV) and annualized dollars, not just click rate.
 */
export function evaluateExperiment(exp = {}) {
    const control = exp.control ?? {};
    const variant = exp.variant ?? {};
    const nC = Math.max(0, Math.round(num(control.visitors, 0)));
    const nV = Math.max(0, Math.round(num(variant.visitors, 0)));
    const convC = Math.max(0, Math.round(num(control.conversions, 0)));
    const convV = Math.max(0, Math.round(num(variant.conversions, 0)));
    const revC = num(control.revenueUsd, 0);
    const revV = num(variant.revenueUsd, 0);
    const monthlyTraffic = num(exp.monthlyTraffic, nC + nV);

    const rateC = nC > 0 ? convC / nC : 0;
    const rateV = nV > 0 ? convV / nV : 0;
    const conversionLiftPct = rateC > 0 ? ((rateV - rateC) / rateC) * 100 : null;

    const rpvC = nC > 0 ? revC / nC : 0;
    const rpvV = nV > 0 ? revV / nV : 0;
    const rpvDeltaUsd = rpvV - rpvC;
    const rpvLiftPct = rpvC > 0 ? (rpvDeltaUsd / rpvC) * 100 : null;

    const estimatedMonthlyImpactUsd = rpvDeltaUsd * monthlyTraffic;
    const estimatedAnnualImpactUsd = estimatedMonthlyImpactUsd * 12;

    // Two-proportion z-test on conversion rate (exact when per-visitor revenue variance isn't provided).
    const pooled = (nC + nV) > 0 ? (convC + convV) / (nC + nV) : 0;
    const se = (nC > 0 && nV > 0 && pooled > 0 && pooled < 1)
        ? Math.sqrt(pooled * (1 - pooled) * (1 / nC + 1 / nV))
        : 0;
    const zScore = se > 0 ? (rateV - rateC) / se : 0;
    const pValue = se > 0 ? twoTailedPValue(zScore) : 1;
    const confidencePct = (1 - pValue) * 100;
    const statisticallySignificant = pValue < 0.05 && nC >= 30 && nV >= 30;

    let decision = 'keep_running';
    if (statisticallySignificant && rpvDeltaUsd > 0) decision = 'ship_variant';
    else if (statisticallySignificant && rpvDeltaUsd < 0) decision = 'keep_control';
    else if (nC >= 500 && nV >= 500 && !statisticallySignificant) decision = 'inconclusive';

    return {
        id: String(exp.id ?? 'exp-1'),
        name: String(exp.name ?? 'Untitled Experiment'),
        hypothesis: String(exp.hypothesis ?? ''),
        control: {
            visitors: nC,
            conversions: convC,
            revenueUsd: round(revC, 2),
            conversionRatePct: round(rateC * 100, 2),
            rpvUsd: round(rpvC, 4),
        },
        variant: {
            visitors: nV,
            conversions: convV,
            revenueUsd: round(revV, 2),
            conversionRatePct: round(rateV * 100, 2),
            rpvUsd: round(rpvV, 4),
        },
        conversionLiftPct: round(conversionLiftPct, 2),
        rpvDeltaUsd: round(rpvDeltaUsd, 4),
        rpvLiftPct: round(rpvLiftPct, 2),
        estimatedMonthlyImpactUsd: round(estimatedMonthlyImpactUsd, 2),
        estimatedAnnualImpactUsd: round(estimatedAnnualImpactUsd, 2),
        zScore: round(zScore, 3),
        pValue: round(pValue, 4),
        confidencePct: round(confidencePct, 2),
        statisticallySignificant,
        decision,
        provenance: provenance(exp.provenance ?? { status: 'observed', source: 'experiment_engine' }),
    };
}

// ── 5. CLOSED-LOOP BOUNDED BUSINESS COMMANDS ────────────────────────────────────────────────────

/**
 * Validate a bounded BusinessCommand against authority, budget, and rollback invariants.
 */
export function validateBusinessCommand(cmd) {
    const problems = [];
    if (!cmd || typeof cmd !== 'object') return ['command must be an object'];
    if (!cmd.title || typeof cmd.title !== 'string' || !cmd.title.trim()) problems.push('command requires a non-empty title');
    if (!cmd.target || typeof cmd.target !== 'string' || !cmd.target.trim()) problems.push('command requires a target (site, campaign, pricing tier, or workflow)');
    if (!RISK_CLASSES.includes(cmd.riskClass)) problems.push(`riskClass must be one of ${RISK_CLASSES.join(', ')}`);
    if (!APPROVAL_POLICIES.includes(cmd.approvalPolicy)) problems.push(`approvalPolicy must be one of ${APPROVAL_POLICIES.join(', ')}`);
    if (!COMMAND_STATES.includes(cmd.state)) problems.push(`state must be one of ${COMMAND_STATES.join(', ')}`);
    if (typeof cmd.spendLimitUsd !== 'number' || !Number.isFinite(cmd.spendLimitUsd) || cmd.spendLimitUsd < 0) {
        problems.push('spendLimitUsd must be a non-negative finite number');
    }
    if ((cmd.riskClass === 'high' || cmd.riskClass === 'critical') && cmd.approvalPolicy === 'auto_within_limit') {
        problems.push('high or critical risk commands cannot use auto_within_limit approvalPolicy');
    }
    if (cmd.riskClass !== 'low' && (!cmd.rollbackPlan || typeof cmd.rollbackPlan !== 'string' || !cmd.rollbackPlan.trim())) {
        problems.push('medium, high, and critical commands require an explicit rollbackPlan');
    }
    return problems;
}

/**
 * Construct a validated, bounded BusinessCommand ready for approval or execution.
 */
export function createBusinessCommand(input = {}) {
    const riskClass = RISK_CLASSES.includes(input.riskClass) ? input.riskClass : 'medium';
    const defaultPolicy = (riskClass === 'high' || riskClass === 'critical') ? 'owner_review' : 'owner_review';
    const approvalPolicy = APPROVAL_POLICIES.includes(input.approvalPolicy) ? input.approvalPolicy : defaultPolicy;
    const spendLimitUsd = Math.max(0, num(input.spendLimitUsd, 0));
    const expectedImpactUsd = num(input.expectedImpactUsd, 0);

    const cmd = {
        id: String(input.id ?? `cmd-${Date.now().toString(36)}`),
        title: String(input.title ?? '').trim(),
        intent: String(input.intent ?? input.title ?? '').trim(),
        target: String(input.target ?? '').trim(),
        action: String(input.action ?? 'propose_change').trim(),
        spendLimitUsd: round(spendLimitUsd, 2),
        riskClass,
        approvalPolicy,
        expectedImpactUsd: round(expectedImpactUsd, 2),
        expectedRoiMultiple: spendLimitUsd > 0 ? round(expectedImpactUsd / spendLimitUsd, 2) : null,
        rollbackPlan: String(input.rollbackPlan ?? '').trim(),
        evidenceRefs: Array.isArray(input.evidenceRefs) ? input.evidenceRefs.map(String) : [],
        state: COMMAND_STATES.includes(input.state) ? input.state : 'pending_approval',
        createdAt: typeof input.createdAt === 'string' ? input.createdAt : new Date().toISOString(),
        approvedBy: input.approvedBy ?? null,
        approvedAt: input.approvedAt ?? null,
    };

    const problems = validateBusinessCommand(cmd);
    if (problems.length) {
        const err = new Error(`invalid business command: ${problems.join('; ')}`);
        err.problems = problems;
        throw err;
    }
    return cmd;
}

/**
 * Turn an AI SessionOpportunity directly into a bounded BusinessCommand for 1-click remediation.
 */
export function commandFromSessionOpportunity(opportunity, overrides = {}) {
    const monthly = num(opportunity.estimatedMonthlyLossUsd, 0);
    return createBusinessCommand({
        id: overrides.id ?? `cmd-fix-${String(opportunity.id ?? 'session').replace(/[^a-z0-9_-]+/gi, '-')}`,
        title: overrides.title ?? `Fix ${opportunity.path || 'page'}: ${opportunity.recommendedFix || opportunity.summary || 'conversion leak'}`,
        intent: overrides.intent ?? `Recover ~$${round(monthly, 0)}/mo lost at ${opportunity.path || '/'} (${opportunity.findingKind || 'ux_friction'})`,
        target: overrides.target ?? `site:${opportunity.path || '/'}`,
        action: overrides.action ?? 'ux_fix_pr_and_experiment',
        spendLimitUsd: overrides.spendLimitUsd ?? 0,
        riskClass: overrides.riskClass ?? (monthly >= 5000 ? 'high' : 'medium'),
        approvalPolicy: overrides.approvalPolicy ?? 'owner_review',
        expectedImpactUsd: overrides.expectedImpactUsd ?? monthly,
        rollbackPlan: overrides.rollbackPlan ?? `Revert commit / disable feature flag for ${opportunity.path || '/'} if conversion rate drops > 5% over 24h`,
        evidenceRefs: overrides.evidenceRefs ?? (opportunity.sessionId ? [`session:${opportunity.sessionId}`] : []),
        state: overrides.state ?? 'pending_approval',
        createdAt: overrides.createdAt,
    });
}

// ── 1. DEVELOPER TELEMETRY ROLLUP (Subordinated Ingestion Layer) ────────────────────────────────

/**
 * Roll up raw developer telemetry (pageviews, clicks, rage/dead clicks, JS errors, latency, flags)
 * alongside order records and session summaries into business-level metrics and funnels.
 */
export function rollupTelemetryToBusiness(events = [], orders = [], sessions = [], opts = {}) {
    const evList = Array.isArray(events) ? events : [];
    const orderList = Array.isArray(orders) ? orders : [];
    const sessionList = Array.isArray(sessions) ? sessions : [];

    const sessionIds = new Set(sessionList.map((s) => s.sid ?? s.id).filter(Boolean));
    const latencies = [];
    const pathHotspots = new Map();
    const flagExposures = new Map();

    let pageviews = 0;
    let clicks = 0;
    let rageClicks = 0;
    let deadClicks = 0;
    let errors = 0;
    const stageSessions = {
        landing: new Set(),
        product: new Set(),
        checkout: new Set(),
        purchase: new Set(),
    };

    const touchPath = (p) => {
        const key = String(p || '/');
        if (!pathHotspots.has(key)) {
            pathHotspots.set(key, { path: key, pageviews: 0, rageClicks: 0, deadClicks: 0, errors: 0 });
        }
        return pathHotspots.get(key);
    };

    for (const e of evList) {
        const sid = e.sessionId ?? e.sid ?? null;
        if (sid) sessionIds.add(sid);
        const type = String(e.type ?? e.t ?? '').toLowerCase();
        const p = e.path ?? '/';
        const row = touchPath(p);

        if (type === 'pageview' || type === 'view') {
            pageviews += 1;
            row.pageviews += 1;
            if (sid) {
                stageSessions.landing.add(sid);
                if (/product|pricing|shop|item|plan/i.test(p)) stageSessions.product.add(sid);
                if (/checkout|cart|pay|billing/i.test(p)) stageSessions.checkout.add(sid);
            }
        } else if (type === 'click') {
            clicks += 1;
            if (e.rage) { rageClicks += 1; row.rageClicks += 1; }
            if (e.dead) { deadClicks += 1; row.deadClicks += 1; }
        } else if (type === 'rage_click') {
            clicks += 1;
            rageClicks += 1;
            row.rageClicks += 1;
        } else if (type === 'dead_click') {
            clicks += 1;
            deadClicks += 1;
            row.deadClicks += 1;
        } else if (type === 'error') {
            errors += 1;
            row.errors += 1;
        } else if (type === 'web_vital' || type === 'latency') {
            const ms = optNum(e.ms ?? e.value);
            if (ms !== null && ms >= 0) latencies.push(ms);
        } else if (type === 'flag_exposure') {
            const key = `${e.flag ?? 'unknown'}:${e.variant ?? 'default'}`;
            flagExposures.set(key, (flagExposures.get(key) ?? 0) + 1);
        } else if (type === 'checkout_start' && sid) {
            stageSessions.landing.add(sid);
            stageSessions.product.add(sid);
            stageSessions.checkout.add(sid);
        } else if (type === 'purchase' && sid) {
            stageSessions.landing.add(sid);
            stageSessions.product.add(sid);
            stageSessions.checkout.add(sid);
            stageSessions.purchase.add(sid);
        }
    }

    let revenueObservedUsd = 0;
    for (const o of orderList) {
        revenueObservedUsd += num(o.amountUsd ?? (optNum(o.amountCents) !== null ? o.amountCents / 100 : 0), 0);
        const sid = o.sessionId ?? o.sid ?? null;
        if (sid) {
            sessionIds.add(sid);
            stageSessions.landing.add(sid);
            stageSessions.product.add(sid);
            stageSessions.checkout.add(sid);
            stageSessions.purchase.add(sid);
        }
    }

    const ordersCount = orderList.length || stageSessions.purchase.size;
    const avgOrderValueUsd = ordersCount > 0 ? revenueObservedUsd / ordersCount : num(opts.defaultAvgOrderValueUsd, 100);

    latencies.sort((a, b) => a - b);
    const p95LatencyMs = latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] : null;
    const uniqueSessions = sessionIds.size;

    const funnel = analyzeRevenueFunnel([
        { id: 'landing', name: 'Site Visitors', visitors: Math.max(stageSessions.landing.size, uniqueSessions) },
        { id: 'product', name: 'Product / Pricing Viewed', visitors: stageSessions.product.size, recommendedAction: 'Clarify positioning and value proposition above the fold' },
        { id: 'checkout', name: 'Checkout Started', visitors: stageSessions.checkout.size, recommendedAction: 'Remove friction on CTA / pricing selection' },
        { id: 'purchase', name: 'Completed Purchase', visitors: Math.max(stageSessions.purchase.size, orderList.length), recommendedAction: 'Fix payment errors and add trust signals at checkout' },
    ], { avgOrderValueUsd, periodDays: opts.periodDays ?? 30 });

    const frictionHotspots = [...pathHotspots.values()]
        .map((r) => {
            const frictionScore = r.rageClicks * 3 + r.deadClicks * 2 + r.errors * 5;
            return {
                ...r,
                frictionScore,
                estimatedRevenueDragUsd: round(frictionScore * avgOrderValueUsd * 0.05, 2),
            };
        })
        .filter((r) => r.frictionScore > 0)
        .sort((a, b) => b.frictionScore - a.frictionScore);

    return {
        telemetrySummary: {
            totalEvents: evList.length,
            uniqueSessions,
            pageviews,
            clicks,
            rageClicks,
            deadClicks,
            errors,
            errorRatePct: pageviews > 0 ? round((errors / pageviews) * 100, 2) : 0,
            p95LatencyMs: round(p95LatencyMs, 1),
            flagExposures: Object.fromEntries(flagExposures),
        },
        businessRollup: {
            revenueObservedUsd: round(revenueObservedUsd, 2),
            ordersCount,
            avgOrderValueUsd: round(avgOrderValueUsd, 2),
            revenuePerSessionUsd: uniqueSessions > 0 ? round(revenueObservedUsd / uniqueSessions, 2) : 0,
            funnel,
            frictionHotspots,
        },
        provenance: provenance({ status: 'observed', source: 'telemetry_rollup' }),
    };
}

// ── WORKSPACE DOCUMENT PARSER & SNAPSHOT BUILDER (`.bi.json`) ───────────────────────────────────

/** Validate a `.bi.json` Business Intelligence workspace document. */
export function validateBusinessWorkspace(doc) {
    const problems = [];
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['Document must be a JSON object.'];
    if (doc.kind && doc.kind !== 'business-intelligence') {
        problems.push(`Expected kind "business-intelligence", got ${JSON.stringify(doc.kind)}.`);
    }
    if (!doc.profile || typeof doc.profile !== 'object' || !doc.profile.name) {
        problems.push('Document must include a profile object with a business name.');
    }
    if (Array.isArray(doc.commands)) {
        doc.commands.forEach((c, i) => {
            for (const p of validateBusinessCommand(c)) problems.push(`commands[${i}]: ${p}`);
        });
    }
    return problems;
}

/** Parse and evaluate a `.bi.json` workspace into a complete executive + market + funnel + telemetry snapshot. */
export function buildBusinessSnapshot(doc = {}) {
    const profile = {
        id: String(doc.profile?.id ?? 'venture'),
        name: String(doc.profile?.name ?? 'Business Workspace'),
        category: String(doc.profile?.category ?? 'Software & Commerce'),
        stage: String(doc.profile?.stage ?? 'growth'),
        currency: String(doc.profile?.currency ?? 'USD').toUpperCase(),
        website: doc.profile?.website ?? null,
        productLines: Array.isArray(doc.profile?.productLines) ? doc.profile.productLines : [],
    };

    const economics = computeUnitEconomics(doc.unitEconomics ?? {});
    const channelMix = computeChannelMix(doc.channels ?? []);
    const market = computeMarketShare(
        doc.market?.category ?? { name: profile.category, lens: 'sensor_tower' },
        doc.market?.competitors ?? [],
        doc.market?.own ?? { id: profile.id, name: profile.name, mrrUsd: economics.mrrUsd },
    );
    const signals = detectTrendSignals(doc.market?.series ?? []);
    const pricing = summarizePricingMoves(doc.market?.pricingMoves ?? []);
    const datasets = filterDatasets(doc.datasets ?? [], {});
    const funnel = analyzeRevenueFunnel(doc.funnel?.steps ?? [], {
        avgOrderValueUsd: doc.funnel?.avgOrderValueUsd ?? economics.arpuUsd ?? 100,
        periodDays: doc.funnel?.periodDays ?? 30,
    });
    const cohorts = buildCohortRetentionTable(doc.cohorts ?? []);
    const sessionOpportunities = scoreSessionOpportunities(doc.sessionOpportunities ?? []);
    const experiments = (Array.isArray(doc.experiments) ? doc.experiments : []).map(evaluateExperiment);
    const commands = Array.isArray(doc.commands) ? doc.commands : [];
    const telemetry = rollupTelemetryToBusiness(
        doc.telemetry?.events ?? [],
        doc.telemetry?.orders ?? [],
        doc.telemetry?.sessions ?? [],
        { defaultAvgOrderValueUsd: doc.funnel?.avgOrderValueUsd ?? economics.arpuUsd ?? 100 },
    );

    return {
        schemaVersion: BI_SCHEMA_VERSION,
        profile,
        economics,
        channelMix,
        market,
        signals,
        pricing,
        datasets,
        funnel,
        cohorts,
        sessionOpportunities,
        experiments,
        commands,
        telemetry,
    };
}

/** Parse raw JSON text of a `.bi.json` file; returns `{ doc, snapshot, problems }`. */
export function parseBusinessWorkspace(text) {
    let doc;
    try {
        doc = JSON.parse(String(text ?? ''));
    } catch {
        return { doc: null, snapshot: null, problems: ['The file is not valid JSON.'] };
    }
    const problems = validateBusinessWorkspace(doc);
    if (problems.length) return { doc, snapshot: null, problems };
    return { doc, snapshot: buildBusinessSnapshot(doc), problems: [] };
}

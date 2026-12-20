/**
 * Peer-review trust capping and internal-proxy filtering (pure, zero dependencies).
 *
 * Evaluates a report against its reviewer records:
 * - Impact tiers are ordered from internal toy proxies to downstream-integrated work.
 * - `effectiveImpactTier` takes the lower-median of valid reviewer tier assessments.
 * - `distinctFamilies` counts unique reviewer model families excluding `report.authorFamily`.
 * - Any `toy_internal` tier or low external relevance (`meanRelevanceScore < 2.5`) caps
 *   `trustScore` at `INTERNAL_PROXY_TRUST_CAP` and blocks certification.
 */

export const IMPACT_TIERS = Object.freeze([
    'toy_internal',
    'calibrated_twin',
    'external_frontier',
    'downstream_integrated',
]);

export const INTERNAL_PROXY_TRUST_CAP = 2.5;
export const MIN_INDEPENDENT_FAMILIES = 2;

const MIN_CERTIFIED_SCORE = 3.5;
const MIN_RELEVANCE_SCORE = 2.5;

const TIER_RANKS = new Map(IMPACT_TIERS.map((tier, index) => [tier, index]));

function normalizeFamily(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function meanOf(values) {
    if (values.length === 0)
        return 0;
    let sum = 0;
    for (const value of values)
        sum += value;
    return sum / values.length;
}

function lowerMedianTier(reviews) {
    const ranks = [];
    for (const review of reviews) {
        const tier = typeof review?.impactTier === 'string' ? review.impactTier.trim() : '';
        const rank = TIER_RANKS.get(tier);
        if (rank !== undefined)
            ranks.push(rank);
    }
    if (ranks.length === 0)
        return null;
    ranks.sort((a, b) => a - b);
    return IMPACT_TIERS[ranks[Math.floor((ranks.length - 1) / 2)]];
}

/**
 * Summarize peer reviews for a single report.
 *
 * @param {{ authorFamily?: string | null }} report
 * @param {Array<{ score?: number, relevanceScore?: number, impactTier?: string, reviewerFamily?: string }>} reviews
 */
export function summarizePeerReviews(report = {}, reviews = []) {
    const list = Array.isArray(reviews) ? reviews : [];
    const authorFamily = normalizeFamily(report?.authorFamily);

    const scores = [];
    const relevanceScores = [];
    const familySet = new Set();

    for (const review of list) {
        if (Number.isFinite(review?.score))
            scores.push(review.score);
        if (Number.isFinite(review?.relevanceScore))
            relevanceScores.push(review.relevanceScore);
        const reviewerFamily = normalizeFamily(review?.reviewerFamily);
        if (reviewerFamily && reviewerFamily !== authorFamily)
            familySet.add(reviewerFamily);
    }

    const meanScore = meanOf(scores);
    const meanRelevanceScore = meanOf(relevanceScores);
    const effectiveImpactTier = lowerMedianTier(list);
    const distinctFamilies = [...familySet].sort();
    const trustCapped = effectiveImpactTier === 'toy_internal' || meanRelevanceScore < MIN_RELEVANCE_SCORE;
    const trustScore = trustCapped ? Math.min(meanScore, INTERNAL_PROXY_TRUST_CAP) : meanScore;
    const certified = distinctFamilies.length >= MIN_INDEPENDENT_FAMILIES
        && !trustCapped
        && meanScore >= MIN_CERTIFIED_SCORE;

    return {
        reviewCount: list.length,
        meanScore,
        meanRelevanceScore,
        effectiveImpactTier,
        distinctFamilies,
        trustCapped,
        trustScore,
        certified,
    };
}

/**
 * Return true when a peer-review summary represents an internal proxy (toy tier or trust-capped review).
 * Unreviewed reports (`reviewCount === 0` without an explicit `toy_internal` tier) are not flagged.
 */
export function isInternalProxy(summary) {
    if (!summary || typeof summary !== 'object')
        return false;
    if (summary.effectiveImpactTier === 'toy_internal')
        return true;
    if (summary.reviewCount === 0)
        return false;
    return Boolean(summary.trustCapped)
        || (Number.isFinite(summary.meanRelevanceScore) && summary.meanRelevanceScore < MIN_RELEVANCE_SCORE);
}

function summaryForReport(entry) {
    if (!entry || typeof entry !== 'object')
        return null;
    if (entry.reviewSummary && typeof entry.reviewSummary === 'object')
        return entry.reviewSummary;
    if (entry.summary && typeof entry.summary === 'object')
        return entry.summary;
    if (Array.isArray(entry.reviews))
        return summarizePeerReviews(entry, entry.reviews);
    return entry;
}

/**
 * Filter a list of reports (each carrying `reviewSummary`, `summary`, `reviews`, or summary fields).
 * Returns `{ visible, hiddenCount }` without mutating the input array.
 */
export function filterReports(reports = [], { hideInternalProxies = true } = {}) {
    const list = Array.isArray(reports) ? reports : [];
    if (!hideInternalProxies)
        return { visible: [...list], hiddenCount: 0 };

    const visible = [];
    let hiddenCount = 0;
    for (const report of list) {
        if (isInternalProxy(summaryForReport(report)))
            hiddenCount += 1;
        else
            visible.push(report);
    }
    return { visible, hiddenCount };
}

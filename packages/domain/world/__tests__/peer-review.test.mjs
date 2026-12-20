import test from 'node:test';
import assert from 'node:assert/strict';
import {
    IMPACT_TIERS,
    INTERNAL_PROXY_TRUST_CAP,
    MIN_INDEPENDENT_FAMILIES,
    summarizePeerReviews,
    isInternalProxy,
    filterReports,
} from '../peer-review.js';

test('constants are frozen and have expected values', () => {
    assert.equal(Object.isFrozen(IMPACT_TIERS), true);
    assert.deepEqual(IMPACT_TIERS, [
        'toy_internal',
        'calibrated_twin',
        'external_frontier',
        'downstream_integrated',
    ]);
    assert.equal(INTERNAL_PROXY_TRUST_CAP, 2.5);
    assert.equal(MIN_INDEPENDENT_FAMILIES, 2);
});

test('summarizePeerReviews certifies strong, relevant, multi-family non-toy reports', () => {
    const report = { authorFamily: 'FamilyA' };
    const reviews = [
        { score: 4.5, relevanceScore: 4.0, impactTier: 'external_frontier', reviewerFamily: 'familya' },
        { score: 4.0, relevanceScore: 4.5, impactTier: 'calibrated_twin', reviewerFamily: 'FamilyB' },
        { score: 5.0, relevanceScore: 5.0, impactTier: 'downstream_integrated', reviewerFamily: 'familyc' },
        { score: 4.5, relevanceScore: 4.5, impactTier: 'external_frontier', reviewerFamily: ' familyb ' },
    ];
    const summary = summarizePeerReviews(report, reviews);

    assert.equal(summary.reviewCount, 4);
    assert.equal(summary.meanScore, 4.5);
    assert.equal(summary.meanRelevanceScore, 4.5);
    // Sorted ranks: [1, 2, 2, 3] -> lower median index 1 -> rank 2 ('external_frontier').
    assert.equal(summary.effectiveImpactTier, 'external_frontier');
    assert.deepEqual(summary.distinctFamilies, ['familyb', 'familyc']);
    assert.equal(summary.trustCapped, false);
    assert.equal(summary.trustScore, 4.5);
    assert.equal(summary.certified, true);
    assert.equal(isInternalProxy(summary), false);
});

test('lower-median chooses the lower tier on ties and caps toy_internal trust', () => {
    const report = { authorFamily: 'family-alpha' };
    const reviews = [
        { score: 5.0, relevanceScore: 5.0, impactTier: 'toy_internal', reviewerFamily: 'family-beta' },
        { score: 5.0, relevanceScore: 5.0, impactTier: 'downstream_integrated', reviewerFamily: 'family-gamma' },
    ];
    const summary = summarizePeerReviews(report, reviews);

    assert.equal(summary.effectiveImpactTier, 'toy_internal');
    assert.equal(summary.trustCapped, true);
    assert.equal(summary.trustScore, INTERNAL_PROXY_TRUST_CAP);
    assert.equal(summary.certified, false);
    assert.equal(isInternalProxy(summary), true);
});

test('low external relevance caps trust even for higher impact tiers', () => {
    const report = { authorFamily: 'family-alpha' };
    const reviews = [
        { score: 4.8, relevanceScore: 2.0, impactTier: 'external_frontier', reviewerFamily: 'family-beta' },
        { score: 4.6, relevanceScore: 2.4, impactTier: 'external_frontier', reviewerFamily: 'family-gamma' },
    ];
    const summary = summarizePeerReviews(report, reviews);

    assert.equal(summary.effectiveImpactTier, 'external_frontier');
    assert.equal(summary.meanRelevanceScore, 2.2);
    assert.equal(summary.trustCapped, true);
    assert.equal(summary.trustScore, INTERNAL_PROXY_TRUST_CAP);
    assert.equal(summary.certified, false);
    assert.equal(isInternalProxy(summary), true);
});

test('trust capping does not boost scores already below the cap', () => {
    const summary = summarizePeerReviews(
        { authorFamily: 'family-alpha' },
        [
            { score: 1.8, relevanceScore: 1.5, impactTier: 'toy_internal', reviewerFamily: 'family-beta' },
        ],
    );
    assert.equal(summary.trustCapped, true);
    assert.equal(summary.trustScore, 1.8);
    assert.equal(summary.certified, false);
});

test('certification requires at least MIN_INDEPENDENT_FAMILIES and rigor >= 3.5', () => {
    const oneFamily = summarizePeerReviews(
        { authorFamily: 'family-alpha' },
        [
            { score: 4.5, relevanceScore: 4.0, impactTier: 'calibrated_twin', reviewerFamily: 'family-beta' },
            { score: 4.5, relevanceScore: 4.5, impactTier: 'calibrated_twin', reviewerFamily: 'family-beta' },
            { score: 5.0, relevanceScore: 5.0, impactTier: 'calibrated_twin', reviewerFamily: 'family-alpha' },
        ],
    );
    assert.deepEqual(oneFamily.distinctFamilies, ['family-beta']);
    assert.equal(oneFamily.trustCapped, false);
    assert.equal(oneFamily.certified, false);

    const lowRigor = summarizePeerReviews(
        { authorFamily: 'family-alpha' },
        [
            { score: 3.4, relevanceScore: 4.0, impactTier: 'calibrated_twin', reviewerFamily: 'family-beta' },
            { score: 3.4, relevanceScore: 4.0, impactTier: 'calibrated_twin', reviewerFamily: 'family-gamma' },
        ],
    );
    assert.equal(lowRigor.distinctFamilies.length, 2);
    assert.equal(lowRigor.trustCapped, false);
    assert.equal(lowRigor.trustScore, 3.4);
    assert.equal(lowRigor.certified, false);

    const thresholdBoundary = summarizePeerReviews(
        { authorFamily: 'family-alpha' },
        [
            { score: 3.5, relevanceScore: 2.5, impactTier: 'calibrated_twin', reviewerFamily: 'family-beta' },
            { score: 3.5, relevanceScore: 2.5, impactTier: 'calibrated_twin', reviewerFamily: 'family-gamma' },
        ],
    );
    assert.equal(thresholdBoundary.trustCapped, false);
    assert.equal(thresholdBoundary.trustScore, 3.5);
    assert.equal(thresholdBoundary.certified, true);
});

test('empty reviews and unknown impact tiers are handled safely', () => {
    const empty = summarizePeerReviews({ authorFamily: 'family-alpha' }, []);
    assert.equal(empty.reviewCount, 0);
    assert.equal(empty.meanScore, 0);
    assert.equal(empty.meanRelevanceScore, 0);
    assert.equal(empty.effectiveImpactTier, null);
    assert.deepEqual(empty.distinctFamilies, []);
    assert.equal(empty.trustCapped, true);
    assert.equal(empty.trustScore, 0);
    assert.equal(empty.certified, false);
    assert.equal(isInternalProxy(empty), false);

    const unknownTier = summarizePeerReviews(
        { authorFamily: 'family-alpha' },
        [
            { score: 4.0, relevanceScore: 4.0, impactTier: 'unknown_tier', reviewerFamily: 'family-beta' },
            { score: 4.0, relevanceScore: 4.0, impactTier: 'external_frontier', reviewerFamily: 'family-gamma' },
        ],
    );
    assert.equal(unknownTier.effectiveImpactTier, 'external_frontier');
    assert.equal(unknownTier.certified, true);
});

test('isInternalProxy handles direct summary objects safely', () => {
    assert.equal(isInternalProxy(null), false);
    assert.equal(isInternalProxy(undefined), false);
    assert.equal(isInternalProxy({ effectiveImpactTier: 'toy_internal' }), true);
    assert.equal(isInternalProxy({ trustCapped: true }), true);
    assert.equal(isInternalProxy({ trustCapped: false, effectiveImpactTier: 'calibrated_twin', meanRelevanceScore: 4.0 }), false);
    assert.equal(isInternalProxy({ trustCapped: false, effectiveImpactTier: 'calibrated_twin', meanRelevanceScore: 2.0 }), true);
});

test('filterReports hides internal proxies by default and supports showing all', () => {
    const realReport = {
        id: 'real-1',
        authorFamily: 'family-alpha',
        reviews: [
            { score: 4.2, relevanceScore: 4.0, impactTier: 'external_frontier', reviewerFamily: 'family-beta' },
            { score: 4.4, relevanceScore: 4.5, impactTier: 'downstream_integrated', reviewerFamily: 'family-gamma' },
        ],
    };
    const toyReport = {
        id: 'toy-1',
        authorFamily: 'family-alpha',
        reviews: [
            { score: 4.9, relevanceScore: 4.5, impactTier: 'toy_internal', reviewerFamily: 'family-beta' },
        ],
    };
    const lowRelReport = {
        id: 'low-rel-1',
        summary: {
            reviewCount: 2,
            meanScore: 4.5,
            meanRelevanceScore: 1.8,
            effectiveImpactTier: 'calibrated_twin',
            distinctFamilies: ['family-beta', 'family-gamma'],
            trustCapped: true,
            trustScore: INTERNAL_PROXY_TRUST_CAP,
            certified: false,
        },
    };
    const unreviewedReport = {
        id: 'unreviewed-1',
        authorFamily: 'family-alpha',
        reviews: [],
    };
    const reports = [realReport, toyReport, lowRelReport, unreviewedReport];

    const filtered = filterReports(reports);
    assert.deepEqual(filtered.visible.map(r => r.id), ['real-1', 'unreviewed-1']);
    assert.equal(filtered.hiddenCount, 2);

    const unfiltered = filterReports(reports, { hideInternalProxies: false });
    assert.equal(unfiltered.visible.length, 4);
    assert.equal(unfiltered.hiddenCount, 0);
    assert.notEqual(unfiltered.visible, reports);
});

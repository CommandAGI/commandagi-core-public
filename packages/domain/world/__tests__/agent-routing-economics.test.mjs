import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilityPerDollar, rankByFactorEconomics } from '../agent-routing.js';

test('capabilityPerDollar computes verified capability gain per total dollar (API + GPU)', () => {
    const apiOnly = capabilityPerDollar({ quality: 0.8, verifiedOutcomes: 5, spendUsd: 2 });
    assert.equal(apiOnly, 2);

    const apiAndGpu = capabilityPerDollar({ quality: 0.8, verifiedOutcomes: 5, spendUsd: 2, gpuHours: 2, gpuHourUsd: 1 });
    assert.equal(apiAndGpu, 1);

    const gpuOnly = capabilityPerDollar({ quality: 0.6, verifiedOutcomes: 4, spendUsd: 0, gpuHours: 2, gpuHourUsd: 1.5 });
    assert.ok(Math.abs(gpuOnly - 0.8) < 1e-12);

    // Omitting verifiedOutcomes defaults to a single unit outcome.
    assert.ok(Math.abs(capabilityPerDollar({ quality: 0.8, spendUsd: 4 }) - 0.2) < 1e-12);
});

test('capabilityPerDollar handles zero, missing, negative, and non-finite inputs without NaN or Infinity', () => {
    const cases = [
        {},
        { quality: 0.9, verifiedOutcomes: 3, spendUsd: 0 },
        { quality: 0.9, verifiedOutcomes: 3, spendUsd: undefined },
        { quality: 0.9, verifiedOutcomes: 3, spendUsd: -2, gpuHours: 0, gpuHourUsd: 0 },
        { quality: 0.9, verifiedOutcomes: 0, spendUsd: 2 },
        { quality: NaN, verifiedOutcomes: 3, spendUsd: 2 },
        { quality: 0.9, verifiedOutcomes: NaN, spendUsd: 2 },
        { quality: 0.9, verifiedOutcomes: 3, spendUsd: Infinity },
        { quality: 0.9, verifiedOutcomes: 3, spendUsd: NaN, gpuHours: Infinity, gpuHourUsd: 1 },
        { quality: 0.9, verifiedOutcomes: 3, spendUsd: 0, gpuHours: 1e308, gpuHourUsd: 1e308 },
    ];
    for (const input of cases) {
        const value = capabilityPerDollar(input);
        assert.equal(value, 0, JSON.stringify(input));
        assert.equal(Number.isFinite(value), true);
        assert.equal(Number.isNaN(value), false);
    }
});

test('rankByFactorEconomics orders by capabilityPerDollar descending without mutating inputs', () => {
    assert.deepEqual(rankByFactorEconomics([]), []);

    const entries = [
        { id: 'slow-gpu', quality: 0.9, verifiedOutcomes: 2, spendUsd: 1, gpuHours: 4, gpuHourUsd: 2 }, // 1.8 / 9 = 0.2
        { id: 'no-spend', quality: 0.95, verifiedOutcomes: 10, spendUsd: 0 },                         // 0 (handled cleanly)
        { id: 'best-api', quality: 0.8, verifiedOutcomes: 4, spendUsd: 1.6 },                         // 3.2 / 1.6 = 2.0
        { id: 'tie-lower-gain', quality: 0.5, verifiedOutcomes: 2, spendUsd: 1 },                     // 1.0 / 1.0 = 1.0
        { id: 'tie-higher-gain', quality: 0.8, verifiedOutcomes: 5, spendUsd: 4 },                    // 4.0 / 4.0 = 1.0
    ];
    const snapshot = structuredClone(entries);
    const ranked = rankByFactorEconomics(entries);

    assert.deepEqual(entries, snapshot, 'input entries are not mutated');
    assert.deepEqual(ranked.map(r => r.id), ['best-api', 'tie-higher-gain', 'tie-lower-gain', 'slow-gpu', 'no-spend']);
    assert.ok(Math.abs(ranked[0].capabilityPerDollar - 2.0) < 1e-12);
    assert.equal(ranked[0].totalCostUsd, 1.6);
    assert.ok(Math.abs(ranked[0].capabilityGain - 3.2) < 1e-12);
    assert.equal(ranked[3].totalCostUsd, 9);
    assert.ok(Math.abs(ranked[3].capabilityPerDollar - 0.2) < 1e-12);
    assert.equal(ranked[4].capabilityPerDollar, 0);
    assert.equal(Number.isFinite(ranked[4].capabilityPerDollar), true);
});

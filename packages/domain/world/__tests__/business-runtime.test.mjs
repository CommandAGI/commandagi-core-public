import test from 'node:test';
import assert from 'node:assert/strict';
import { PULSE_SEVERITIES, evaluateBusinessPulse } from '../business-runtime.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const HOUR = 3_600_000;
const MIN = 60_000;

test('PULSE_SEVERITIES exposes the canonical severity order', () => {
    assert.deepEqual(PULSE_SEVERITIES, ['info', 'warn', 'escalate', 'halt']);
    assert.equal(Object.isFrozen(PULSE_SEVERITIES), true);
});

test('evaluateBusinessPulse returns an empty deterministic report for an empty snapshot', () => {
    const report = evaluateBusinessPulse({ now: NOW });
    assert.equal(report.at, '2026-12-20T12:00:00.000Z');
    assert.deepEqual(report.summary, {
        wakes: 0,
        escalations: 0,
        halts: 0,
        budgetWarnings: 0,
        sinkAlerts: 0,
    });
    assert.deepEqual(report.actions, []);
    assert.deepEqual(report.rankedEconomics, []);
});

test('evaluateBusinessPulse unifies objective stalls, spend stalls, repeat holds, and graduations', () => {
    const objectivesDoc = {
        objectives: [
            {
                id: 'obj-stalled',
                kind: 'quantified',
                title: 'Grow active teams',
                target: 100,
                current: 20,
                updatedAt: new Date(NOW - 72 * HOUR).toISOString(),
                staleAfterHours: 48,
            },
            {
                id: 'obj-spend',
                kind: 'quantified',
                title: 'Reduce inference latency',
                target: 50,
                current: 10,
                updatedAt: new Date(NOW - 4 * HOUR).toISOString(),
                maxSpendDeltaUsd: 50,
            },
            {
                id: 'obj-hold',
                kind: 'semantic',
                title: 'Launch self-serve onboarding',
                statement: 'Publish the self-serve flow externally',
                updatedAt: new Date(NOW - 4 * HOUR).toISOString(),
                maxConsecutiveHolds: 2,
            },
            {
                id: 'obj-grad',
                kind: 'quantified',
                title: 'Publish reliability report',
                target: 1,
                current: 1,
                status: 'met',
                updatedAt: new Date(NOW - 1 * HOUR).toISOString(),
            },
        ],
    };

    const objectiveEvents = [
        // Spend stall: $75 spent since last progress (limit $50)
        { kind: 'objective.progress', objectiveId: 'obj-spend', t: new Date(NOW - 10 * HOUR).toISOString() },
        { kind: 'objective.spend', objectiveId: 'obj-spend', t: new Date(NOW - 8 * HOUR).toISOString(), amountUsd: 40 },
        { kind: 'objective.spend', objectiveId: 'obj-spend', t: new Date(NOW - 6 * HOUR).toISOString(), amountUsd: 35 },
        // Repeat hold: 2 consecutive internal-only holds
        { kind: 'objective.review', objectiveId: 'obj-hold', t: new Date(NOW - 12 * HOUR).toISOString(), decision: 'hold', scope: 'internal_only' },
        { kind: 'objective.review', objectiveId: 'obj-hold', t: new Date(NOW - 6 * HOUR).toISOString(), decision: 'defer', scope: 'internal_only' },
        // Aging approval (> 24h)
        { kind: 'approval.requested', id: 'apr-1', objectiveId: 'obj-stalled', waitingOn: 'founder', t: new Date(NOW - 30 * HOUR).toISOString() },
        // Overdue counterparty (> 72h)
        { kind: 'counterparty.asked', id: 'ask-1', objectiveId: 'obj-stalled', role: 'supplier', actorId: 'sup-1', t: new Date(NOW - 80 * HOUR).toISOString() },
        // Graduation event
        { kind: 'objective.milestone_published', id: 'ms-1', objectiveId: 'obj-grad', artifact: 'reports/reliability-v1.md', version: 1, t: new Date(NOW - 2 * HOUR).toISOString() },
    ];

    const report = evaluateBusinessPulse({ objectivesDoc, objectiveEvents, now: NOW });
    const kinds = report.actions.map(a => a.kind);
    assert.ok(kinds.includes('objective_stalled'));
    assert.ok(kinds.includes('objective_spend_stalled'));
    assert.ok(kinds.includes('objective_repeat_hold'));
    assert.ok(kinds.includes('approval_aging'));
    assert.ok(kinds.includes('counterparty_overdue'));
    assert.ok(kinds.includes('objective_graduated'));

    // Graduations are info with role targets
    const grad = report.actions.find(a => a.kind === 'objective_graduated');
    assert.equal(grad.severity, 'info');
    assert.equal(grad.data.roleTargets.review_chair, 'role:review_chair');
    assert.equal(grad.data.roleTargets.supervisor, 'role:supervisor');
    assert.deepEqual(grad.data.roleTargets.consumers, ['role:consumers']);

    // Respects appendedKeys for idempotency
    const second = evaluateBusinessPulse({
        objectivesDoc,
        objectiveEvents,
        now: NOW,
        appendedKeys: report.actions.map(a => a.key),
    });
    assert.deepEqual(second.actions, []);
});

test('evaluateBusinessPulse flags thread stagnation, supervisor escalation, exemptions, and stale-running threads', () => {
    const report = evaluateBusinessPulse({
        now: NOW,
        threads: [
            { id: 'th-ok', agentId: 'ag-ok', consecutiveZeroToolTurns: 1 },
            { id: 'th-wake', agentId: 'ag-wake', consecutiveZeroToolTurns: 2 },
            { id: 'th-esc', agentId: 'ag-esc', consecutiveZeroToolTurns: 3 },
            { id: 'th-exempt', agentId: 'ag-rev', consecutiveZeroToolTurns: 5, stagnationExempt: true },
            { id: 'th-hung', agentId: 'ag-hung', status: 'running', runningSince: NOW - 20 * MIN },
            { id: 'th-idle-old', agentId: 'ag-idle', status: 'idle', runningSince: NOW - 60 * MIN },
            { id: 'th-fresh', agentId: 'ag-fresh', status: 'running', runningSince: NOW - 5 * MIN },
        ],
    });

    const byKey = report.actions.map(a => [a.subject, a.kind, a.severity]);
    assert.deepEqual(byKey, [
        ['thread:th-esc', 'supervisor_escalation', 'escalate'],
        ['thread:th-hung', 'recover_stale_thread', 'escalate'],
        ['thread:th-wake', 'stagnation_wake', 'warn'],
    ]);
    assert.equal(report.summary.escalations, 2);
    assert.equal(report.summary.wakes, 2);
});

test('evaluateBusinessPulse evaluates allowance warning and exhaustion thresholds', () => {
    const report = evaluateBusinessPulse({
        now: NOW,
        allowances: [
            { id: 'al-ok', usdPerMonth: 100 },
            { id: 'al-warn', usdPerMonth: 100, label: 'Growth agents' },
            { id: 'al-halt', usdPerMonth: 200, label: 'Compute pool' },
            { id: 'al-inline', usdPerMonth: 50, spentUsd: 45 },
            { id: 'al-zero', usdPerMonth: 0 },
        ],
        spendByAllowance: {
            'al-ok': 84.99,
            'al-warn': 85,
            'al-halt': 210,
        },
    });

    assert.equal(report.summary.halts, 1);
    assert.equal(report.summary.budgetWarnings, 2);
    assert.deepEqual(
        report.actions.map(a => [a.subject, a.kind, a.severity]),
        [
            ['allowance:al-halt', 'allowance_exhausted', 'halt'],
            ['allowance:al-warn', 'allowance_warning', 'warn'],
            ['allowance:al-inline', 'allowance_warning', 'warn'],
        ],
    );
    assert.equal(report.actions[0].data.burnRatio, 1.05);
    assert.equal(report.actions[1].data.burnRatio, 0.85);
});

test('evaluateBusinessPulse ranks factor economics and flags zero-capability high-spend sinks', () => {
    const report = evaluateBusinessPulse({
        now: NOW,
        thresholds: { minSinkUsd: 25 },
        agentEconomics: [
            { id: 'sink-low', quality: 0, verifiedOutcomes: 0, spendUsd: 10 },
            { id: 'sink-high', quality: 0, verifiedOutcomes: 3, spendUsd: 40 },
            { id: 'best', quality: 0.9, verifiedOutcomes: 4, spendUsd: 2 },
            { id: 'solid', quality: 0.8, verifiedOutcomes: 2, spendUsd: 4 },
        ],
    });

    assert.deepEqual(
        report.rankedEconomics.map(r => r.id),
        ['best', 'solid', 'sink-low', 'sink-high'],
    );
    assert.equal(report.summary.sinkAlerts, 1);
    assert.equal(report.summary.escalations, 1);
    assert.equal(report.actions.length, 1);
    assert.equal(report.actions[0].kind, 'zero_capability_sink');
    assert.equal(report.actions[0].subject, 'agent:sink-high');
    assert.equal(report.actions[0].data.spendUsd, 40);
    assert.equal(report.actions[0].data.capabilityGain, 0);
});

test('evaluateBusinessPulse sorts all actions halt -> escalate -> warn -> info', () => {
    const report = evaluateBusinessPulse({
        now: NOW,
        objectivesDoc: {
            objectives: [
                { id: 'o-met', kind: 'quantified', title: 'Done', target: 1, current: 1, status: 'met', updatedAt: new Date(NOW - HOUR).toISOString() },
            ],
        },
        objectiveEvents: [
            { kind: 'objective.certified', id: 'cert-1', objectiveId: 'o-met', t: new Date(NOW - HOUR).toISOString() },
        ],
        threads: [
            { id: 't-warn', consecutiveZeroToolTurns: 2 },
            { id: 't-esc', consecutiveZeroToolTurns: 4 },
        ],
        allowances: [
            { id: 'a-warn', usdPerMonth: 100 },
            { id: 'a-halt', usdPerMonth: 100 },
        ],
        spendByAllowance: { 'a-warn': 90, 'a-halt': 105 },
        agentEconomics: [
            { id: 'e-sink', quality: 0, verifiedOutcomes: 0, spendUsd: 50 },
        ],
    });

    assert.deepEqual(
        report.actions.map(a => a.severity),
        ['halt', 'escalate', 'escalate', 'warn', 'warn', 'info'],
    );
    assert.deepEqual(report.summary, {
        wakes: 1,
        escalations: 2,
        halts: 1,
        budgetWarnings: 1,
        sinkAlerts: 1,
    });
});

test('evaluateBusinessPulse rejects invalid now values', () => {
    assert.throws(() => evaluateBusinessPulse({ now: 'not-a-timestamp' }), /now must be/);
});

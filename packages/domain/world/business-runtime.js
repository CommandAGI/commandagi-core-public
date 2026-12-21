/**
 * Autonomous Business Runtime Pulse (pure, zero external dependencies).
 *
 * Unifies autonomous business governance signals into one deterministic evaluator
 * so a lights-out business runtime knows at any instant what needs waking, what is
 * stagnating or sandbagging, what is burning money without verified progress, and
 * what needs human approval or an immediate halt.
 *
 * Signals composed here:
 *   - Objectives (`./objectives.js`): stalled objectives, aging approvals, overdue
 *     counterparties, spend stalls, repeated holds, and milestone graduations.
 *   - Threads: consecutive zero-tool commentary turns (`stagnation_wake` or
 *     `supervisor_escalation`) and stale-running threads (`recover_stale_thread`).
 *   - Allowances: monthly spend burn proximity (`allowance_warning` at >= 85%,
 *     `allowance_exhausted` halt at >= 100%).
 *   - Factor economics (`./agent-routing.js`): ranks active agents/initiatives by
 *     verified capability gain per total dollar and flags zero-capability high-spend
 *     sinks (`spendUsd >= minSinkUsd && capabilityGain === 0`).
 *
 * Pure: no DOM, no network, no ambient state. Pass `now` for deterministic output.
 */
import {
    DEFAULT_APPROVAL_AGING_HOURS,
    DEFAULT_COUNTERPARTY_OVERDUE_HOURS,
    DEFAULT_MAX_CONSECUTIVE_HOLDS,
    DEFAULT_MAX_SPEND_DELTA_USD,
    evaluateObjectiveGraduations,
    evaluateObjectiveStalls,
    evaluateRepeatHold,
    evaluateSpendStalled,
} from './objectives.js';
import { rankByFactorEconomics } from './agent-routing.js';

/** Severity order from lowest to highest. */
export const PULSE_SEVERITIES = Object.freeze(['info', 'warn', 'escalate', 'halt']);

/** Action sort priority: halt -> escalate -> warn -> info. */
const SEVERITY_SORT_ORDER = Object.freeze({
    halt: 0,
    escalate: 1,
    warn: 2,
    info: 3,
});

const WAKE_ACTION_KINDS = new Set([
    'stagnation_wake',
    'recover_stale_thread',
    'objective_stalled',
    'counterparty_overdue',
]);

export const DEFAULT_PULSE_THRESHOLDS = Object.freeze({
    stagnationThreshold: 2,
    escalateStagnationThreshold: 3,
    staleRunningMs: 15 * 60_000,
    allowanceWarnRatio: 0.85,
    allowanceHaltRatio: 1.0,
    minSinkUsd: 25,
    maxSpendDeltaUsd: DEFAULT_MAX_SPEND_DELTA_USD,
    maxConsecutiveHolds: DEFAULT_MAX_CONSECUTIVE_HOLDS,
    approvalAgingHours: DEFAULT_APPROVAL_AGING_HOURS,
    counterpartyOverdueHours: DEFAULT_COUNTERPARTY_OVERDUE_HOURS,
    repeatEveryHours: null,
});

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmptyStr = s => typeof s === 'string' && s.trim().length > 0;
const finite = n => typeof n === 'number' && Number.isFinite(n);
const positive = n => finite(n) && n > 0;
const nonNegative = n => finite(n) && n >= 0;
const positiveInt = n => Number.isInteger(n) && n >= 1;
const round1 = x => Math.round(x * 10) / 10;
const round2 = x => Math.round(x * 100) / 100;
const round4 = x => Math.round(x * 10000) / 10000;

function toMs(value) {
    if (finite(value) && value >= 0 && value <= 8.64e15) return value;
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
}

function resolveThresholds(overrides) {
    const t = isObject(overrides) ? overrides : {};
    const stagnationThreshold = positiveInt(t.stagnationThreshold)
        ? t.stagnationThreshold
        : DEFAULT_PULSE_THRESHOLDS.stagnationThreshold;
    const escalateStagnationThreshold =
        positiveInt(t.escalateStagnationThreshold) && t.escalateStagnationThreshold > stagnationThreshold
            ? t.escalateStagnationThreshold
            : stagnationThreshold + 1;
    const allowanceWarnRatio = positive(t.allowanceWarnRatio)
        ? t.allowanceWarnRatio
        : DEFAULT_PULSE_THRESHOLDS.allowanceWarnRatio;
    const allowanceHaltRatio =
        positive(t.allowanceHaltRatio) && t.allowanceHaltRatio >= allowanceWarnRatio
            ? t.allowanceHaltRatio
            : Math.max(DEFAULT_PULSE_THRESHOLDS.allowanceHaltRatio, allowanceWarnRatio);
    return {
        stagnationThreshold,
        escalateStagnationThreshold,
        staleRunningMs: positive(t.staleRunningMs) ? t.staleRunningMs : DEFAULT_PULSE_THRESHOLDS.staleRunningMs,
        allowanceWarnRatio,
        allowanceHaltRatio,
        minSinkUsd: nonNegative(t.minSinkUsd) ? t.minSinkUsd : DEFAULT_PULSE_THRESHOLDS.minSinkUsd,
        maxSpendDeltaUsd: positive(t.maxSpendDeltaUsd) ? t.maxSpendDeltaUsd : DEFAULT_PULSE_THRESHOLDS.maxSpendDeltaUsd,
        maxConsecutiveHolds: positiveInt(t.maxConsecutiveHolds)
            ? t.maxConsecutiveHolds
            : DEFAULT_PULSE_THRESHOLDS.maxConsecutiveHolds,
        approvalAgingHours: positive(t.approvalAgingHours)
            ? t.approvalAgingHours
            : DEFAULT_PULSE_THRESHOLDS.approvalAgingHours,
        counterpartyOverdueHours: positive(t.counterpartyOverdueHours)
            ? t.counterpartyOverdueHours
            : DEFAULT_PULSE_THRESHOLDS.counterpartyOverdueHours,
        repeatEveryHours: positive(t.repeatEveryHours) ? t.repeatEveryHours : null,
    };
}

function pushAction(actions, action) {
    actions.push({ ...action, _order: actions.length });
}

function evaluateObjectiveSignals(objectivesDoc, objectiveEvents, nowMs, at, t, options, actions) {
    if (!objectivesDoc) return;
    const events = Array.isArray(objectiveEvents) ? objectiveEvents : [];
    const appendedKeys = Array.isArray(options.appendedKeys) ? options.appendedKeys : [];
    const roleTargets = isObject(options.roleTargets) ? options.roleTargets : {};

    const stallRecords = evaluateObjectiveStalls(objectivesDoc, events, nowMs, {
        appendedKeys,
        approvalAgingHours: t.approvalAgingHours,
        counterpartyOverdueHours: t.counterpartyOverdueHours,
        repeatEveryHours: t.repeatEveryHours,
    });
    for (const rec of stallRecords) {
        if (rec.class === 'approval.aging') {
            pushAction(actions, {
                key: rec.key,
                severity: 'escalate',
                kind: 'approval_aging',
                category: 'objective',
                subject: rec.about,
                title: rec.title,
                at,
                data: rec.data,
            });
        } else if (rec.class === 'counterparty.overdue') {
            pushAction(actions, {
                key: rec.key,
                severity: 'warn',
                kind: 'counterparty_overdue',
                category: 'objective',
                subject: rec.about,
                title: rec.title,
                at,
                data: rec.data,
            });
        } else {
            pushAction(actions, {
                key: rec.key,
                severity: 'warn',
                kind: 'objective_stalled',
                category: 'objective',
                subject: rec.about,
                title: rec.title,
                at,
                data: rec.data,
            });
        }
    }

    const spendRecords = evaluateSpendStalled(objectivesDoc, events, nowMs, {
        appendedKeys,
        maxSpendDeltaUsd: t.maxSpendDeltaUsd,
    });
    for (const rec of spendRecords) {
        pushAction(actions, {
            key: rec.key,
            severity: 'escalate',
            kind: 'objective_spend_stalled',
            category: 'objective',
            subject: rec.about,
            title: rec.title,
            at,
            data: rec.data,
        });
    }

    const holdRecords = evaluateRepeatHold(objectivesDoc, events, nowMs, {
        appendedKeys,
        maxConsecutiveHolds: t.maxConsecutiveHolds,
    });
    for (const rec of holdRecords) {
        pushAction(actions, {
            key: rec.key,
            severity: 'escalate',
            kind: 'objective_repeat_hold',
            category: 'objective',
            subject: rec.about,
            title: rec.title,
            at,
            data: rec.data,
        });
    }

    const graduationRecords = evaluateObjectiveGraduations(objectivesDoc, events, nowMs, {
        appendedKeys,
        roleTargets,
    });
    for (const rec of graduationRecords) {
        pushAction(actions, {
            key: rec.key,
            severity: 'info',
            kind: 'objective_graduated',
            category: 'objective',
            subject: rec.about,
            title: rec.title,
            at,
            data: rec.data,
        });
    }
}

function evaluateThreadSignals(threads, nowMs, at, t, actions) {
    if (!Array.isArray(threads)) return;
    for (const th of threads) {
        if (!isObject(th)) continue;
        const threadId = nonEmptyStr(th.id) ? th.id.trim() : (nonEmptyStr(th.threadId) ? th.threadId.trim() : null);
        if (!threadId) continue;
        const agentId = nonEmptyStr(th.agentId) ? th.agentId.trim() : null;

        const exempt = th.exempt === true || th.stagnationExempt === true;
        if (!exempt && nonNegative(th.consecutiveZeroToolTurns)) {
            const turns = th.consecutiveZeroToolTurns;
            if (turns >= t.escalateStagnationThreshold) {
                pushAction(actions, {
                    key: `thread.supervisor_escalation:${threadId}:${turns}`,
                    severity: 'escalate',
                    kind: 'supervisor_escalation',
                    category: 'thread',
                    subject: `thread:${threadId}`,
                    title: `Thread ${threadId} stalled for ${turns} consecutive zero-tool turns (supervisor escalation)`,
                    at,
                    data: {
                        threadId,
                        agentId,
                        consecutiveZeroToolTurns: turns,
                        stagnationThreshold: t.stagnationThreshold,
                        escalateStagnationThreshold: t.escalateStagnationThreshold,
                    },
                });
            } else if (turns >= t.stagnationThreshold) {
                pushAction(actions, {
                    key: `thread.stagnation_wake:${threadId}:${turns}`,
                    severity: 'warn',
                    kind: 'stagnation_wake',
                    category: 'thread',
                    subject: `thread:${threadId}`,
                    title: `Thread ${threadId} has ${turns} consecutive zero-tool turns (stagnation wake)`,
                    at,
                    data: {
                        threadId,
                        agentId,
                        consecutiveZeroToolTurns: turns,
                        stagnationThreshold: t.stagnationThreshold,
                        escalateStagnationThreshold: t.escalateStagnationThreshold,
                    },
                });
            }
        }

        const isRunning = th.status === undefined || th.status === null || th.status === 'running';
        const runningSinceMs = isRunning ? toMs(th.runningSince) : null;
        if (runningSinceMs !== null) {
            const elapsedMs = nowMs - runningSinceMs;
            if (elapsedMs > t.staleRunningMs) {
                const runningSinceIso = new Date(runningSinceMs).toISOString();
                pushAction(actions, {
                    key: `thread.recover_stale:${threadId}:${runningSinceIso}`,
                    severity: 'escalate',
                    kind: 'recover_stale_thread',
                    category: 'thread',
                    subject: `thread:${threadId}`,
                    title: `Thread ${threadId} running for ${round1(elapsedMs / 60_000)} min (stale threshold ${round1(t.staleRunningMs / 60_000)} min)`,
                    at,
                    data: {
                        threadId,
                        agentId,
                        runningSince: runningSinceIso,
                        elapsedMs,
                        staleRunningMs: t.staleRunningMs,
                    },
                });
            }
        }
    }
}

function evaluateAllowanceSignals(allowances, spendByAllowance, at, t, actions) {
    if (!Array.isArray(allowances)) return;
    const spendMap = isObject(spendByAllowance) ? spendByAllowance : {};
    for (const al of allowances) {
        if (!isObject(al)) continue;
        const status = nonEmptyStr(al.state) ? al.state.trim().toLowerCase() : null;
        if (status === 'paused') continue;
        const allowanceId = nonEmptyStr(al.id) ? al.id.trim() : (nonEmptyStr(al.allowanceId) ? al.allowanceId.trim() : null);
        if (!allowanceId) continue;
        const usdPerMonth = al.usdPerMonth;
        if (!positive(usdPerMonth)) continue;

        const hasMappedSpend = Object.prototype.hasOwnProperty.call(spendMap, allowanceId);
        const rawSpend = hasMappedSpend ? spendMap[allowanceId] : al.spentUsd;
        const spentUsd = nonNegative(rawSpend) ? rawSpend : 0;
        const burnRatio = spentUsd / usdPerMonth;

        if (burnRatio >= t.allowanceHaltRatio) {
            pushAction(actions, {
                key: `allowance.exhausted:${allowanceId}`,
                severity: 'halt',
                kind: 'allowance_exhausted',
                category: 'allowance',
                subject: `allowance:${allowanceId}`,
                title: `Allowance ${allowanceId} exhausted ($${round2(spentUsd)} / $${round2(usdPerMonth)}, ${round1(burnRatio * 100)}%)`,
                at,
                data: {
                    allowanceId,
                    spentUsd: round4(spentUsd),
                    usdPerMonth: round4(usdPerMonth),
                    burnRatio: round4(burnRatio),
                    threshold: t.allowanceHaltRatio,
                    owner: nonEmptyStr(al.owner) ? al.owner.trim() : null,
                    label: nonEmptyStr(al.label) ? al.label.trim() : null,
                },
            });
        } else if (burnRatio >= t.allowanceWarnRatio) {
            pushAction(actions, {
                key: `allowance.warning:${allowanceId}`,
                severity: 'warn',
                kind: 'allowance_warning',
                category: 'allowance',
                subject: `allowance:${allowanceId}`,
                title: `Allowance ${allowanceId} at ${round1(burnRatio * 100)}% of monthly limit ($${round2(spentUsd)} / $${round2(usdPerMonth)})`,
                at,
                data: {
                    allowanceId,
                    spentUsd: round4(spentUsd),
                    usdPerMonth: round4(usdPerMonth),
                    burnRatio: round4(burnRatio),
                    threshold: t.allowanceWarnRatio,
                    owner: nonEmptyStr(al.owner) ? al.owner.trim() : null,
                    label: nonEmptyStr(al.label) ? al.label.trim() : null,
                },
            });
        }
    }
}

function evaluateEconomicsSignals(agentEconomics, at, t, actions) {
    if (!Array.isArray(agentEconomics) || agentEconomics.length === 0) return [];
    const ranked = rankByFactorEconomics(agentEconomics);
    for (let i = 0; i < ranked.length; i++) {
        const entry = ranked[i];
        const spendUsd = nonNegative(entry.spendUsd) ? entry.spendUsd : 0;
        if (spendUsd >= t.minSinkUsd && entry.capabilityGain === 0) {
            const entryId = nonEmptyStr(entry.id)
                ? entry.id.trim()
                : (nonEmptyStr(entry.agentId)
                    ? entry.agentId.trim()
                    : (nonEmptyStr(entry.initiativeId) ? entry.initiativeId.trim() : `entry-${i}`));
            pushAction(actions, {
                key: `economics.sink:${entryId}`,
                severity: 'escalate',
                kind: 'zero_capability_sink',
                category: 'economics',
                subject: `agent:${entryId}`,
                title: `Zero-capability spend sink: ${entryId} ($${round2(spendUsd)} spent, capabilityGain=0)`,
                at,
                data: {
                    id: entryId,
                    rank: i + 1,
                    spendUsd: round4(spendUsd),
                    totalCostUsd: round4(entry.totalCostUsd),
                    capabilityGain: entry.capabilityGain,
                    capabilityPerDollar: entry.capabilityPerDollar,
                    minSinkUsd: t.minSinkUsd,
                },
            });
        }
    }
    return ranked;
}

/**
 * Evaluate the complete governance pulse for an autonomous business snapshot.
 * Returns `{ at, summary: { wakes, escalations, halts, budgetWarnings, sinkAlerts }, actions, rankedEconomics }`
 * with `actions` deterministically sorted by severity (`halt` -> `escalate` -> `warn` -> `info`).
 */
export function evaluateBusinessPulse({
    objectivesDoc = null,
    objectiveEvents = [],
    threads = [],
    allowances = [],
    spendByAllowance = {},
    agentEconomics = [],
    now = Date.now(),
    thresholds = {},
    appendedKeys = [],
    roleTargets = {},
} = {}) {
    const nowMs = toMs(now);
    if (nowMs === null) {
        throw new Error('now must be an ISO 8601 time or epoch milliseconds.');
    }
    const at = new Date(nowMs).toISOString();
    const t = resolveThresholds(thresholds);
    const rawActions = [];

    evaluateObjectiveSignals(objectivesDoc, objectiveEvents, nowMs, at, t, { appendedKeys, roleTargets }, rawActions);
    evaluateThreadSignals(threads, nowMs, at, t, rawActions);
    evaluateAllowanceSignals(allowances, spendByAllowance, at, t, rawActions);
    const rankedEconomics = evaluateEconomicsSignals(agentEconomics, at, t, rawActions);

    rawActions.sort((a, b) => (SEVERITY_SORT_ORDER[a.severity] ?? 99) - (SEVERITY_SORT_ORDER[b.severity] ?? 99) || a._order - b._order);
    const actions = rawActions.map(({ _order, ...action }) => action);

    const summary = {
        wakes: 0,
        escalations: 0,
        halts: 0,
        budgetWarnings: 0,
        sinkAlerts: 0,
    };
    for (const action of actions) {
        if (WAKE_ACTION_KINDS.has(action.kind)) summary.wakes += 1;
        if (action.severity === 'escalate') summary.escalations += 1;
        if (action.severity === 'halt') summary.halts += 1;
        if (action.kind === 'allowance_warning') summary.budgetWarnings += 1;
        if (action.kind === 'zero_capability_sink') summary.sinkAlerts += 1;
    }

    return { at, summary, actions, rankedEconomics };
}

/**
 * Attribute per-thread cost drivers ("What's burning the most?") from turn/usage records.
 *
 * Pure and zero-dependency. Aggregates LLM, tool, and GPU spend per `threadId`,
 * breaks down spend by `(model, reasoningEffort)`, computes token averages and
 * cache-hit ratio (flagging `cacheMissRegression` when `avgInputTokens >= 1000`
 * and `cacheHitRatio < cacheHitWarnThreshold`), and reports `outcomesPerDollar`.
 */
export function attributeThreadCostDrivers(turns, opts = {}) {
    if (!Array.isArray(turns) || turns.length === 0) {
        return { threads: [], totalUsd: 0, topBurners: [] };
    }

    const options = isObject(opts) ? opts : {};
    const cacheHitWarnThreshold =
        finite(options.cacheHitWarnThreshold) &&
        options.cacheHitWarnThreshold >= 0 &&
        options.cacheHitWarnThreshold <= 1
            ? options.cacheHitWarnThreshold
            : 0.25;
    const topN = Number.isInteger(options.topN) && options.topN >= 0 ? options.topN : 10;

    const byThread = new Map();
    let grandTotalUsd = 0;

    for (const rec of turns) {
        if (!isObject(rec)) continue;
        const threadId = nonEmptyStr(rec.threadId) ? rec.threadId.trim() : null;
        if (!threadId) continue;

        const model = nonEmptyStr(rec.model) ? rec.model.trim() : 'unknown';
        const reasoningEffort = nonEmptyStr(rec.reasoningEffort) ? rec.reasoningEffort.trim() : null;

        const inputTokens = nonNegative(rec.inputTokens) ? rec.inputTokens : 0;
        const outputTokens = nonNegative(rec.outputTokens) ? rec.outputTokens : 0;
        const cachedTokens = nonNegative(rec.cachedTokens) ? rec.cachedTokens : 0;
        const llmUsd = nonNegative(rec.llmUsd) ? rec.llmUsd : 0;
        const toolUsd = nonNegative(rec.toolUsd) ? rec.toolUsd : 0;
        const gpuHours = nonNegative(rec.gpuHours) ? rec.gpuHours : 0;
        const gpuUsd = nonNegative(rec.gpuUsd) ? rec.gpuUsd : 0;
        const verifiedOutcomes = nonNegative(rec.verifiedOutcomes) ? rec.verifiedOutcomes : 0;
        const turnUsd = llmUsd + toolUsd + gpuUsd;

        let bucket = byThread.get(threadId);
        if (!bucket) {
            bucket = {
                threadId,
                turns: 0,
                llmUsd: 0,
                toolUsd: 0,
                gpuUsd: 0,
                gpuHours: 0,
                inputTokens: 0,
                outputTokens: 0,
                cachedTokens: 0,
                verifiedOutcomes: 0,
                byModel: new Map(),
            };
            byThread.set(threadId, bucket);
        }

        bucket.turns += 1;
        bucket.llmUsd += llmUsd;
        bucket.toolUsd += toolUsd;
        bucket.gpuUsd += gpuUsd;
        bucket.gpuHours += gpuHours;
        bucket.inputTokens += inputTokens;
        bucket.outputTokens += outputTokens;
        bucket.cachedTokens += cachedTokens;
        bucket.verifiedOutcomes += verifiedOutcomes;
        grandTotalUsd += turnUsd;

        const modelKey = JSON.stringify([model, reasoningEffort]);
        let modelBucket = bucket.byModel.get(modelKey);
        if (!modelBucket) {
            modelBucket = { model, reasoningEffort, turns: 0, usd: 0 };
            bucket.byModel.set(modelKey, modelBucket);
        }
        modelBucket.turns += 1;
        modelBucket.usd += turnUsd;
    }

    const compareStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

    const threadRows = [];
    for (const bucket of byThread.values()) {
        const rawTotalUsd = bucket.llmUsd + bucket.toolUsd + bucket.gpuUsd;
        const rawAvgInputTokens = bucket.inputTokens / bucket.turns;
        const rawAvgOutputTokens = bucket.outputTokens / bucket.turns;
        const rawAvgCachedTokens = bucket.cachedTokens / bucket.turns;
        const rawCacheHitRatio = bucket.inputTokens > 0
            ? Math.min(1, bucket.cachedTokens / bucket.inputTokens)
            : 0;
        const cacheMissRegression =
            rawAvgInputTokens >= 1000 && rawCacheHitRatio < cacheHitWarnThreshold;

        const byModel = Array.from(bucket.byModel.values())
            .sort((a, b) =>
                b.usd - a.usd ||
                compareStr(a.model, b.model) ||
                compareStr(a.reasoningEffort ?? '', b.reasoningEffort ?? ''),
            )
            .map(m => ({
                model: m.model,
                reasoningEffort: m.reasoningEffort,
                turns: m.turns,
                usd: round4(m.usd),
            }));

        threadRows.push({
            _rawTotalUsd: rawTotalUsd,
            entry: {
                threadId: bucket.threadId,
                turns: bucket.turns,
                totalUsd: round4(rawTotalUsd),
                llmUsd: round4(bucket.llmUsd),
                toolUsd: round4(bucket.toolUsd),
                gpuUsd: round4(bucket.gpuUsd),
                gpuHours: round4(bucket.gpuHours),
                byModel,
                avgInputTokens: round2(rawAvgInputTokens),
                avgOutputTokens: round2(rawAvgOutputTokens),
                avgCachedTokens: round2(rawAvgCachedTokens),
                cacheHitRatio: round4(rawCacheHitRatio),
                cacheMissRegression,
                verifiedOutcomes: round4(bucket.verifiedOutcomes),
                outcomesPerDollar: rawTotalUsd > 0 ? round4(bucket.verifiedOutcomes / rawTotalUsd) : null,
            },
        });
    }

    threadRows.sort((a, b) =>
        b._rawTotalUsd - a._rawTotalUsd || compareStr(a.entry.threadId, b.entry.threadId),
    );

    const threads = threadRows.map(r => r.entry);
    const topBurners = threads.slice(0, topN);

    return {
        threads,
        totalUsd: round4(grandTotalUsd),
        topBurners,
    };
}

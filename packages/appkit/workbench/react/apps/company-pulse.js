/**
 * Pure adapter between loaded Company view state and `evaluateBusinessPulse`
 * (domain/world/business-runtime.js). Zero DOM, zero network calls, zero mock data.
 *
 * Kept in its own JSX-free module so Node unit tests can import it directly
 * alongside `company.jsx`.
 */
import { PULSE_SEVERITIES, evaluateBusinessPulse } from '../../../../domain/world/business-runtime.js';

export { PULSE_SEVERITIES };

/** Maximum number of actions shown in the compact Business Pulse summary strip. */
export const MAX_VISIBLE_PULSE_ACTIONS = 5;

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmptyStr = s => typeof s === 'string' && s.trim().length > 0;

function finiteNumber(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
        const n = Number(value.trim());
        if (Number.isFinite(n)) return n;
    }
    return null;
}

/** Pick the first defined value across `{ view, company }` wrapper or flat state. */
function pickField(state, key) {
    if (isObject(state.view) && state.view[key] !== undefined) return state.view[key];
    if (isObject(state.company) && state.company[key] !== undefined) return state.company[key];
    return state[key];
}

function normalizeObjectivesDoc(state) {
    const doc = pickField(state, 'objectivesDoc');
    if (isObject(doc) && Array.isArray(doc.objectives)) return doc;
    const list = pickField(state, 'objectives');
    if (Array.isArray(list)) return { objectives: list };
    return null;
}

function normalizeAllowances(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const row of raw) {
        if (!isObject(row)) continue;
        const status = nonEmptyStr(row.state) ? row.state.trim().toLowerCase() : null;
        if (status === 'paused') continue;
        const id = nonEmptyStr(row.id)
            ? row.id.trim()
            : nonEmptyStr(row.allowanceId)
                ? row.allowanceId.trim()
                : nonEmptyStr(row.allowance)
                    ? row.allowance.trim()
                    : null;
        const usdPerMonth = finiteNumber(row.usdPerMonth ?? row.usd_per_month);
        if (!id || usdPerMonth === null || usdPerMonth <= 0) continue;
        const spentUsd = finiteNumber(row.spentUsd ?? row.spent_usd);
        const owner = nonEmptyStr(row.owner) ? row.owner.trim() : undefined;
        const label = nonEmptyStr(row.label)
            ? row.label.trim()
            : nonEmptyStr(row.thread)
                ? row.thread.trim()
                : undefined;
        out.push({
            id,
            usdPerMonth,
            ...(spentUsd !== null && spentUsd >= 0 ? { spentUsd } : {}),
            ...(owner ? { owner } : {}),
            ...(label ? { label } : {}),
        });
    }
    return out;
}

function normalizeSpendMap(raw) {
    if (!isObject(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
        const n = finiteNumber(v);
        if (n !== null && n >= 0) out[k] = n;
    }
    return out;
}

/**
 * Derive the autonomous business governance pulse from already-loaded company state.
 * Accepts either a flat state object (`{ objectivesDoc, objectiveEvents, threads, allowances,
 * spendByAllowance, agentEconomics, now }`) or a `{ view, company }` pair from `company.jsx`.
 *
 * Returns `{ at, summary, actions, rankedEconomics }` from `evaluateBusinessPulse`.
 */
export function deriveCompanyPulse(state, options = {}) {
    const src = isObject(state) ? state : {};
    const now = options.now ?? pickField(src, 'now') ?? Date.now();
    const objectivesDoc = normalizeObjectivesDoc(src);
    const rawEvents = pickField(src, 'objectiveEvents');
    const objectiveEvents = Array.isArray(rawEvents) ? rawEvents : [];
    const rawThreads = pickField(src, 'threads');
    const threads = Array.isArray(rawThreads) ? rawThreads : [];
    const allowances = normalizeAllowances(pickField(src, 'allowances'));
    const spendByAllowance = normalizeSpendMap(pickField(src, 'spendByAllowance'));
    const rawEcon = pickField(src, 'agentEconomics');
    const agentEconomics = Array.isArray(rawEcon) ? rawEcon : [];
    const rawThresholds = options.thresholds ?? pickField(src, 'thresholds');
    const thresholds = isObject(rawThresholds) ? rawThresholds : {};
    const rawAppended = options.appendedKeys ?? pickField(src, 'appendedKeys');
    const appendedKeys = Array.isArray(rawAppended) ? rawAppended : [];
    const rawRoleTargets = options.roleTargets ?? pickField(src, 'roleTargets');
    const roleTargets = isObject(rawRoleTargets) ? rawRoleTargets : {};

    return evaluateBusinessPulse({
        objectivesDoc,
        objectiveEvents,
        threads,
        allowances,
        spendByAllowance,
        agentEconomics,
        now,
        thresholds,
        appendedKeys,
        roleTargets,
    });
}

/** Count actions by severity (`{ halt, escalate, warn, info }`). */
export function pulseSeverityCounts(pulse) {
    const counts = { halt: 0, escalate: 0, warn: 0, info: 0 };
    const actions = Array.isArray(pulse?.actions) ? pulse.actions : [];
    for (const action of actions) {
        if (action && Object.prototype.hasOwnProperty.call(counts, action.severity)) {
            counts[action.severity] += 1;
        }
    }
    return counts;
}

/** Return up to `limit` highest-severity actions from a pulse report. */
export function topPulseActions(pulse, limit = MAX_VISIBLE_PULSE_ACTIONS) {
    const actions = Array.isArray(pulse?.actions) ? pulse.actions : [];
    return actions.slice(0, Math.max(0, limit));
}

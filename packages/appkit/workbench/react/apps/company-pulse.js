/**
 * Pure adapter between loaded Company view state and `evaluateBusinessPulse`
 * (domain/world/business-runtime.js). Zero DOM, zero network calls, zero mock data.
 *
 * Kept in its own JSX-free module so Node unit tests can import it directly
 * alongside `company.jsx`.
 */
import { PULSE_SEVERITIES, evaluateBusinessPulse } from '../../../../domain/world/business-runtime.js';
import { groupByMandate, summarizeAttentionQueue } from '../../../../domain/world/artifacts.js';

export { PULSE_SEVERITIES };

/** Maximum number of actions shown in the compact Business Pulse summary strip. */
export const MAX_VISIBLE_PULSE_ACTIONS = 5;

/** Maximum number of mandate groups shown in the compact Mandate Rollup strip. */
export const MAX_VISIBLE_MANDATES = 6;

const PULSE_SEVERITY_RANK = Object.freeze({ halt: 0, escalate: 1, warn: 2, info: 3 });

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

export function normalizeAllowances(raw) {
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
        const threadId = nonEmptyStr(row.threadId) ? row.threadId.trim() : undefined;
        const threadIds = Array.isArray(row.threadIds)
            ? row.threadIds.filter(nonEmptyStr).map(t => t.trim())
            : undefined;
        out.push({
            id,
            usdPerMonth,
            ...(spentUsd !== null && spentUsd >= 0 ? { spentUsd } : {}),
            ...(owner ? { owner } : {}),
            ...(label ? { label } : {}),
            ...(threadId ? { threadId } : {}),
            ...(threadIds && threadIds.length > 0 ? { threadIds } : {}),
        });
    }
    return out;
}

function normalizeSpendMap(raw) {
    const out = Object.create(null);
    if (!isObject(raw)) return out;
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

function extractPulseAttentionByObjectiveId(pulse) {
    const actions = Array.isArray(pulse?.actions) ? pulse.actions : [];
    if (actions.length === 0) return null;
    const byId = new Map();
    for (const action of actions) {
        if (!isObject(action) || action.category !== 'objective') continue;
        const sev = typeof action.severity === 'string' ? action.severity.toLowerCase() : '';
        if (sev !== 'halt' && sev !== 'escalate' && sev !== 'warn') continue;
        const id = nonEmptyStr(action.data?.objectiveId)
            ? action.data.objectiveId.trim()
            : (typeof action.subject === 'string' && action.subject.startsWith('objective:')
                ? action.subject.slice('objective:'.length).trim()
                : '');
        if (!id) continue;
        const prev = byId.get(id);
        if (!prev || PULSE_SEVERITY_RANK[sev] < PULSE_SEVERITY_RANK[prev.severity]) {
            const title = nonEmptyStr(action.title)
                ? action.title.trim()
                : (nonEmptyStr(action.reason) ? action.reason.trim() : null);
            byId.set(id, { severity: sev, title });
        }
    }
    return byId.size > 0 ? byId : null;
}

function overlayPulseAttention(items, pulse) {
    const byId = extractPulseAttentionByObjectiveId(pulse);
    if (!byId || items.length === 0) return items;
    let changed = false;
    const out = items.map(item => {
        const id = nonEmptyStr(item.id) ? item.id.trim() : '';
        const flag = id ? byId.get(id) : undefined;
        if (!flag) return item;
        const existingSev = typeof item.attentionSeverity === 'string'
            ? item.attentionSeverity.toLowerCase()
            : (typeof item.attention_severity === 'string' ? item.attention_severity.toLowerCase() : '');
        const existingRank = Object.prototype.hasOwnProperty.call(PULSE_SEVERITY_RANK, existingSev)
            ? PULSE_SEVERITY_RANK[existingSev]
            : 4;
        const upgraded = PULSE_SEVERITY_RANK[flag.severity] < existingRank;
        const nextSeverity = upgraded
            ? flag.severity
            : (existingSev || flag.severity);
        const existingReason = item.attentionReason ?? item.attention_reason;
        const nextReason = upgraded
            ? (flag.title ?? existingReason ?? null)
            : (existingReason ?? flag.title);
        changed = true;
        return {
            ...item,
            needsAttention: true,
            attentionSeverity: nextSeverity,
            attentionReason: nextReason,
        };
    });
    return changed ? out : items;
}

function collectCompanyItems(src, options = {}) {
    let rawItems;
    if (Array.isArray(options.items)) {
        rawItems = options.items;
    } else if (Array.isArray(options.objectives)) {
        rawItems = options.objectives;
    } else {
        const doc = normalizeObjectivesDoc(src);
        const objectives = doc ? doc.objectives : [];
        const rawInitiatives = pickField(src, 'initiatives');
        const initiatives = Array.isArray(rawInitiatives) ? rawInitiatives : [];
        rawItems = initiatives.length > 0 ? objectives.concat(initiatives) : objectives;
    }
    const items = [];
    for (const item of rawItems) {
        if (isObject(item)) items.push(item);
    }
    return overlayPulseAttention(items, options.pulse);
}

function resolveMandateTitles(src, options = {}) {
    const raw = options.mandateTitles ?? pickField(src, 'mandateTitles');
    if (raw instanceof Map || isObject(raw)) return raw;
    const mandates = options.mandates ?? pickField(src, 'mandates');
    if (!Array.isArray(mandates) || mandates.length === 0) return undefined;
    const map = Object.create(null);
    for (const m of mandates) {
        if (!isObject(m) || !nonEmptyStr(m.id)) continue;
        const title = nonEmptyStr(m.title)
            ? m.title.trim()
            : (nonEmptyStr(m.name) ? m.name.trim() : '');
        if (title) map[m.id.trim()] = title;
    }
    return Object.keys(map).length > 0 ? map : undefined;
}

/**
 * Roll up a company's objectives and initiatives under their parent mandates,
 * ordering mandates with `needsAttentionCount > 0` first and items within each
 * mandate by "needs a look" severity/recency.
 *
 * Accepts either a flat state object or a `{ view, company }` pair from `company.jsx`.
 * Pass `opts.pulse` (already computed by `deriveCompanyPulse`) to reflect pulse-detected
 * stalls/escalations without re-evaluating the pulse.
 */
export function deriveCompanyMandateRollup(state, opts = {}) {
    const src = isObject(state) ? state : {};
    const options = isObject(opts) ? opts : {};
    const items = collectCompanyItems(src, options);
    if (items.length === 0) return [];
    const mandateTitles = resolveMandateTitles(src, options);
    return groupByMandate(items, {
        ...(mandateTitles ? { mandateTitles } : {}),
        ...(nonEmptyStr(options.unassignedTitle) ? { unassignedTitle: options.unassignedTitle } : {}),
    });
}

/**
 * Summarize a company's attention queue across objectives and initiatives so
 * healthy/idle items fold cleanly when a company has 50-500 live objectives.
 *
 * Accepts either a flat state object or a `{ view, company }` pair from `company.jsx`.
 * Pass `opts.pulse` to include pulse-detected stalls/escalations without extra work.
 */
export function deriveCompanyAttentionSummary(state, opts = {}) {
    const src = isObject(state) ? state : {};
    const options = isObject(opts) ? opts : {};
    const items = collectCompanyItems(src, options);
    return summarizeAttentionQueue(items, {
        ...(options.maxHealthy !== undefined ? { maxHealthy: options.maxHealthy } : {}),
        ...(options.maxVisible !== undefined ? { maxVisible: options.maxVisible } : {}),
        ...(options.includeArchived !== undefined ? { includeArchived: options.includeArchived } : {}),
    });
}

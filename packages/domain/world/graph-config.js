/**
 * Graph display, dedicated agent, minimum agent (model floor) and routing configuration rules (pure; zero DOM deps).
 *
 * Maps directly onto real `settings.js` keys (`threads.agent`, `threads.agentControl`, `agent.model`, `agent.effort`,
 * `agent.voice`, `agent.replyLanguage`, `connections.modelFloor`, `agents.sandbox`, `agents.routedReview`,
 * `agents.routing`, `agents.hostConcurrency`, `agents.concurrency`, `agents.network.allow`) and evaluates minimum
 * agent floors through `model-floor.js`.
 */
import {
    EFFORTS,
    MODEL_TIERS,
    MODEL_FLOOR_KEY,
    floorVerdict,
    floorMeets,
    floorOk,
    parseModel,
    describeFloor,
    describeRan,
} from './model-floor.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------- Display & spherical space config ----------

export const GRAPH_COLOR_MODES = Object.freeze(['kind', 'cluster', 'folder']);
export const GRAPH_SCOPES = Object.freeze(['accessible', 'current']);

export const DEFAULT_GRAPH_CONFIG = Object.freeze({
    depthSpread: 0.08,
    autoRotate: false,
    showEdges: true,
    showLabels: true,
    showGraticule: true,
    colorBy: 'kind',
    scope: 'accessible',
    pointSize: 5,
});

/** Normalize graph display & spherical projection configuration with safe defaults and bounds. */
export function normalizeGraphConfig(raw = null) {
    const src = plain(raw) ? raw : {};
    const depthSpread = src.depthSpread === undefined || src.depthSpread === null || !Number.isFinite(Number(src.depthSpread))
        ? DEFAULT_GRAPH_CONFIG.depthSpread
        : clamp(Number(src.depthSpread), 0, 0.25);
    const pointSize = src.pointSize === undefined || src.pointSize === null || !Number.isFinite(Number(src.pointSize))
        ? DEFAULT_GRAPH_CONFIG.pointSize
        : clamp(Number(src.pointSize), 2, 12);
    return {
        depthSpread: Math.round(depthSpread * 1000) / 1000,
        autoRotate: typeof src.autoRotate === 'boolean' ? src.autoRotate : DEFAULT_GRAPH_CONFIG.autoRotate,
        showEdges: typeof src.showEdges === 'boolean' ? src.showEdges : DEFAULT_GRAPH_CONFIG.showEdges,
        showLabels: typeof src.showLabels === 'boolean' ? src.showLabels : DEFAULT_GRAPH_CONFIG.showLabels,
        showGraticule: typeof src.showGraticule === 'boolean' ? src.showGraticule : DEFAULT_GRAPH_CONFIG.showGraticule,
        colorBy: GRAPH_COLOR_MODES.includes(src.colorBy) ? src.colorBy : DEFAULT_GRAPH_CONFIG.colorBy,
        scope: GRAPH_SCOPES.includes(src.scope) ? src.scope : DEFAULT_GRAPH_CONFIG.scope,
        pointSize: Math.round(pointSize * 10) / 10,
    };
}

// ---------- Dedicated agent config ----------

export const DEDICATED_AGENT_PRESETS = Object.freeze({
    off: Object.freeze({ id: 'off', scopes: Object.freeze([]), label: 'Off' }),
    observer: Object.freeze({ id: 'observer', scopes: Object.freeze(['viewer']), label: 'Observer' }),
    orchestrator: Object.freeze({ id: 'orchestrator', scopes: Object.freeze(['operator', 'configure']), label: 'Orchestrator' }),
    full: Object.freeze({ id: 'full', scopes: Object.freeze(['*']), label: 'Full' }),
});

export const DEDICATED_AGENT_MODELS = Object.freeze([
    'claude-sonnet-4-6',
    'claude-opus-4-6',
    'claude-haiku-4-5',
    'gpt-5.4',
    'gemini-2.5-pro',
]);

export const DEFAULT_DEDICATED_AGENT = Object.freeze({
    agentId: 'agent:mcp',
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    voice: 'marin',
    replyLanguage: 'auto',
    accessPreset: 'full',
    reach: 'project',
    maxChildren: 3,
    maxDepth: 2,
    confirmSpend: true,
    agentControl: true,
});

const PRESET_KEYS = Object.keys(DEDICATED_AGENT_PRESETS);

/** Normalize dedicated agent configuration, reading overrides from `raw` and fallback values from `settings`. */
export function normalizeDedicatedAgent(raw = null, settings = null) {
    const src = plain(raw) ? raw : {};
    const cfg = plain(settings) ? settings : {};
    const agentRaw = src.agentId ?? cfg['threads.agent'] ?? DEFAULT_DEDICATED_AGENT.agentId;
    const agentId = typeof agentRaw === 'string' && agentRaw.trim() ? agentRaw.trim() : DEFAULT_DEDICATED_AGENT.agentId;
    const modelRaw = src.model !== undefined ? src.model : (cfg['agent.model'] ?? DEFAULT_DEDICATED_AGENT.model);
    const model = typeof modelRaw === 'string' && modelRaw.trim() ? modelRaw.trim() : DEFAULT_DEDICATED_AGENT.model;
    const effortRaw = src.effort !== undefined ? src.effort : (cfg['agent.effort'] ?? DEFAULT_DEDICATED_AGENT.effort);
    const effort = effortRaw === null || effortRaw === '' ? null : (EFFORTS.includes(effortRaw) ? effortRaw : DEFAULT_DEDICATED_AGENT.effort);
    const voiceRaw = src.voice ?? cfg['agent.voice'] ?? DEFAULT_DEDICATED_AGENT.voice;
    const voice = typeof voiceRaw === 'string' && voiceRaw.trim() ? voiceRaw.trim() : DEFAULT_DEDICATED_AGENT.voice;
    const langRaw = src.replyLanguage ?? cfg['agent.replyLanguage'] ?? DEFAULT_DEDICATED_AGENT.replyLanguage;
    const replyLanguage = typeof langRaw === 'string' && langRaw.trim() ? langRaw.trim() : DEFAULT_DEDICATED_AGENT.replyLanguage;
    const accessPreset = PRESET_KEYS.includes(src.accessPreset) ? src.accessPreset : DEFAULT_DEDICATED_AGENT.accessPreset;
    const reach = src.reach === 'account' || src.reach === 'project' ? src.reach : DEFAULT_DEDICATED_AGENT.reach;
    const maxChildren = Number.isFinite(Number(src.maxChildren))
        ? clamp(Math.round(Number(src.maxChildren)), 0, 64)
        : DEFAULT_DEDICATED_AGENT.maxChildren;
    const maxDepth = Number.isFinite(Number(src.maxDepth))
        ? clamp(Math.round(Number(src.maxDepth)), 1, 8)
        : DEFAULT_DEDICATED_AGENT.maxDepth;
    const confirmSpend = typeof src.confirmSpend === 'boolean' ? src.confirmSpend : DEFAULT_DEDICATED_AGENT.confirmSpend;
    const agentControl = typeof src.agentControl === 'boolean'
        ? src.agentControl
        : (typeof cfg['threads.agentControl'] === 'boolean' ? cfg['threads.agentControl'] : DEFAULT_DEDICATED_AGENT.agentControl);
    return {
        agentId,
        model,
        effort,
        voice,
        replyLanguage,
        accessPreset,
        reach,
        maxChildren,
        maxDepth,
        confirmSpend,
        agentControl,
    };
}

/** Map a normalized dedicated agent config to the real `settings.js` keys. */
export function dedicatedAgentToSettings(config) {
    const c = normalizeDedicatedAgent(config);
    return {
        'threads.agent': c.agentId,
        'threads.agentControl': c.agentControl,
        'agent.model': c.model,
        'agent.effort': c.effort,
        'agent.voice': c.voice,
        'agent.replyLanguage': c.replyLanguage,
    };
}

// ---------- Minimum agent / model floor config ----------

export const MODEL_TIERS_LIST = Object.freeze([...MODEL_TIERS.anthropic]);
export const EFFORT_LEVELS = EFFORTS;

/** Representative model ID for each Anthropic tier (compatible with `model-floor.js` `parseModel`). */
export const TIER_DEFAULT_MODELS = Object.freeze({
    haiku: 'anthropic/claude-haiku-4-5',
    sonnet: 'anthropic/claude-sonnet-4-6',
    opus: 'anthropic/claude-opus-4-6',
    fable: 'anthropic/claude-fable-1',
});

export const DEFAULT_MINIMUM_AGENT = Object.freeze({
    enabled: false,
    globalFloor: Object.freeze({ model: 'anthropic/claude-sonnet-4-6', effort: 'medium' }),
    overrides: Object.freeze({}),
    sandbox: 'os',
    routedReviewSample: 0.2,
});

function normalizeSingleFloor(raw, fallback = DEFAULT_MINIMUM_AGENT.globalFloor) {
    if (!plain(raw))
        return { model: fallback.model, effort: fallback.effort };
    const model = typeof raw.model === 'string' && raw.model.trim() && parseModel(raw.model.trim())
        ? raw.model.trim()
        : fallback.model;
    const effort = raw.effort === undefined || raw.effort === null || raw.effort === ''
        ? undefined
        : (EFFORTS.includes(raw.effort) ? raw.effort : fallback.effort);
    return effort ? { model, effort } : { model };
}

/** Normalize minimum agent / model floor configuration from `raw` and optional `settings`. */
export function normalizeMinimumAgent(raw = null, settings = null) {
    const src = plain(raw) ? raw : {};
    const cfg = plain(settings) ? settings : {};
    const storedFloor = plain(cfg[MODEL_FLOOR_KEY]) ? cfg[MODEL_FLOOR_KEY] : {};

    let enabled = typeof src.enabled === 'boolean'
        ? src.enabled
        : Boolean(storedFloor['*'] && storedFloor['*'] !== false);

    const rawGlobal = src.globalFloor !== undefined
        ? src.globalFloor
        : (Array.isArray(storedFloor['*']) ? storedFloor['*'][0] : storedFloor['*']);
    const globalFloor = normalizeSingleFloor(rawGlobal, DEFAULT_MINIMUM_AGENT.globalFloor);

    const overrides = {};
    const sourceOverrides = plain(src.overrides) ? src.overrides : storedFloor;
    for (const [k, v] of Object.entries(sourceOverrides)) {
        if (k === '*' || !k || typeof k !== 'string')
            continue;
        if (v === false) {
            overrides[k] = false;
        } else if (Array.isArray(v) && v.length) {
            const cleaned = v.filter(x => plain(x) && floorOk(normalizeSingleFloor(x))).map(x => normalizeSingleFloor(x));
            if (cleaned.length)
                overrides[k] = cleaned.length === 1 ? cleaned[0] : cleaned;
        } else if (plain(v)) {
            const nf = normalizeSingleFloor(v);
            if (floorOk(nf))
                overrides[k] = nf;
        }
    }

    const sandboxRaw = src.sandbox ?? cfg['agents.sandbox'] ?? DEFAULT_MINIMUM_AGENT.sandbox;
    const sandbox = sandboxRaw === 'off' ? 'off' : 'os';

    const reviewRaw = src.routedReviewSample !== undefined
        ? src.routedReviewSample
        : (plain(cfg['agents.routedReview']) ? cfg['agents.routedReview'].sample : DEFAULT_MINIMUM_AGENT.routedReviewSample);
    const routedReviewSample = Number.isFinite(Number(reviewRaw))
        ? Math.round(clamp(Number(reviewRaw), 0, 1) * 100) / 100
        : DEFAULT_MINIMUM_AGENT.routedReviewSample;

    return {
        enabled,
        globalFloor,
        overrides,
        sandbox,
        routedReviewSample,
    };
}

/** Convert a normalized minimum-agent config to a `connections.modelFloor` setting object. */
export function minimumAgentToModelFloor(config) {
    const c = normalizeMinimumAgent(config);
    const out = {};
    if (c.enabled && floorOk(c.globalFloor))
        out['*'] = c.globalFloor.effort ? { model: c.globalFloor.model, effort: c.globalFloor.effort } : { model: c.globalFloor.model };
    for (const [k, v] of Object.entries(c.overrides)) {
        if (k === '*')
            continue;
        if (v === false)
            out[k] = false;
        else if (Array.isArray(v))
            out[k] = v.map(f => (f.effort ? { model: f.model, effort: f.effort } : { model: f.model }));
        else if (plain(v) && floorOk(v))
            out[k] = v.effort ? { model: v.model, effort: v.effort } : { model: v.model };
    }
    return out;
}

/**
 * Evaluate a dedicated agent configuration against a minimum agent / model floor config using `model-floor.js`.
 * Returns `{ allowed, reason, required, actual, key, floors }`.
 */
export function evaluateMinimumAgent(dedicatedAgent, minimumConfig, ids = {}) {
    const agent = normalizeDedicatedAgent(dedicatedAgent);
    const min = normalizeMinimumAgent(minimumConfig);
    const entries = minimumAgentToModelFloor(min);
    const ran = { model: agent.model, effort: agent.effort };
    const verdict = floorVerdict(entries, ids, ran);
    return {
        allowed: verdict.ok,
        reason: verdict.ok ? '' : (verdict.why ?? 'below minimum floor'),
        required: describeFloor(verdict.floors),
        actual: describeRan(ran),
        key: verdict.key,
        floors: verdict.floors,
    };
}

export { floorVerdict, floorMeets, MODEL_TIERS, EFFORTS, MODEL_FLOOR_KEY, parseModel };

// ---------- Routing & budgets config ----------

export const ROUTING_MODES = Object.freeze(['order', 'headroom']);

export const DEFAULT_ROUTING_CONFIG = Object.freeze({
    routing: 'order',
    hostConcurrency: 4,
    concurrency: Object.freeze({}),
    networkAllow: Object.freeze([]),
});

/** Normalize routing, concurrency and network allowlist settings. */
export function normalizeRoutingConfig(raw = null, settings = null) {
    const src = plain(raw) ? raw : {};
    const cfg = plain(settings) ? settings : {};
    const routingRaw = src.routing ?? cfg['agents.routing'] ?? DEFAULT_ROUTING_CONFIG.routing;
    const routing = ROUTING_MODES.includes(routingRaw) ? routingRaw : DEFAULT_ROUTING_CONFIG.routing;
    const hostRaw = src.hostConcurrency !== undefined ? src.hostConcurrency : (cfg['agents.hostConcurrency'] ?? DEFAULT_ROUTING_CONFIG.hostConcurrency);
    const hostConcurrency = Number.isFinite(Number(hostRaw))
        ? clamp(Math.round(Number(hostRaw)), 1, 64)
        : DEFAULT_ROUTING_CONFIG.hostConcurrency;

    const concRaw = plain(src.concurrency) ? src.concurrency : (plain(cfg['agents.concurrency']) ? cfg['agents.concurrency'] : {});
    const concurrency = {};
    for (const [k, v] of Object.entries(concRaw)) {
        if (!k || typeof k !== 'string')
            continue;
        if (Number.isFinite(Number(v)))
            concurrency[k] = clamp(Math.round(Number(v)), 1, 16);
    }

    const netRaw = Array.isArray(src.networkAllow)
        ? src.networkAllow
        : (Array.isArray(cfg['agents.network.allow']) ? cfg['agents.network.allow'] : []);
    const seen = new Set();
    const networkAllow = [];
    for (const entry of netRaw) {
        if (typeof entry !== 'string')
            continue;
        const trimmed = entry.trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            networkAllow.push(trimmed);
        }
    }

    return {
        routing,
        hostConcurrency,
        concurrency,
        networkAllow,
    };
}

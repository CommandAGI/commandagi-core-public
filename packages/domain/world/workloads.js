/**
 * Unified `llm_inference` workload abstraction and 4-tier hierarchical org
 * topology validation/dispatch planning.
 *
 * Pure domain module aligned with {@link CAPACITY_CLASSES} and
 * {@link selectCapacityPool} from `./agent-routing.js`.
 */

import { CAPACITY_CLASSES, selectCapacityPool } from './agent-routing.js';

// ── Unified `llm_inference` workloads ──

/** Supported execution backends for `llm_inference` workloads. */
export const INFERENCE_BACKENDS = Object.freeze([
    'local',
    'ssh',
    'cloud_gpu',
    'api',
    'cli_subscription',
]);

const BACKEND_SET = new Set(INFERENCE_BACKENDS);

const PERISHABLE_BACKENDS = new Set(['local', 'ssh', 'cli_subscription']);

const SECRET_PLACEHOLDER_RE = /^\$\{secret:([A-Z][A-Z0-9_]{0,127})\}$/;
const SECRET_REF_NAME_RE = /^[A-Z][A-Z0-9_]{0,127}$/;
const RAW_SECRET_PREFIX_RE = /^(?:sk-|pk_live_|rk_live_|ghp_|gho_|github_pat_|aiza|akia|xox[abp]-|bearer\s+)/i;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

const FORBIDDEN_SECRET_KEYS = new Set([
    'apikey',
    'token',
    'accesstoken',
    'authtoken',
    'bearertoken',
    'password',
    'passwd',
    'secret',
    'clientsecret',
    'privatekey',
    'authorization',
]);

const SECRET_QUERY_KEYS = new Set([
    'apikey',
    'api_key',
    'token',
    'access_token',
    'auth_token',
    'password',
    'passwd',
    'secret',
    'key',
]);

const badRequest = (message, code = 'invalid_argument', extra = null) => {
    const err = new Error(message);
    err.status = 400;
    err.code = code;
    if (extra && typeof extra === 'object') Object.assign(err, extra);
    return err;
};

const isPlainObject = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const normalizeTags = raw => {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    for (const item of raw) {
        const tag = String(item ?? '').trim().toLowerCase();
        if (tag) seen.add(tag);
    }
    return [...seen];
};

const trimOrNull = v => {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') return null;
    const trimmed = v.trim();
    return trimmed || null;
};

const normalizeSecretKey = key => String(key ?? '').toLowerCase().replace(/[_-]/g, '');

const parseSecretPlaceholder = value => {
    if (typeof value !== 'string') return null;
    const match = SECRET_PLACEHOLDER_RE.exec(value.trim());
    return match ? match[1] : null;
};

const stripBrackets = hostname => String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');

const parseIpv4Octets = host => {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!m) return null;
    const octets = m.slice(1).map(Number);
    return octets.every(n => n >= 0 && n <= 255) ? octets : null;
};

const isAlwaysBlockedHost = hostname => {
    const h = stripBrackets(hostname).replace(/\.+$/, '');
    if (!h) return true;
    const v4 = parseIpv4Octets(h);
    if (v4) {
        const [a, b] = v4;
        if (a === 0) return true;                              // 0.0.0.0/8 unspecified
        if (a === 169 && b === 254) return true;               // 169.254.0.0/16 link-local / cloud metadata
        if (a >= 224) return true;                             // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
        return false;
    }
    if (h === '::' || h === '0:0:0:0:0:0:0:0') return true;    // unspecified IPv6
    if (h.startsWith('::ffff:')) return true;                  // IPv4-mapped IPv6 bypass
    if (/^fe[89ab][0-9a-f]:/.test(h)) return true;             // fe80::/10 link-local IPv6
    if (/^ff[0-9a-f]{2}:/.test(h)) return true;                // ff00::/8 multicast IPv6
    if (h === 'metadata.google.internal' || h.endsWith('.metadata.google.internal')) return true;
    return false;
};

const isLocalhostHost = hostname => {
    const h = stripBrackets(hostname).replace(/\.+$/, '');
    if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') return true;
    const v4 = parseIpv4Octets(h);
    return Boolean(v4 && v4[0] === 127);                       // 127.0.0.0/8 loopback
};

const isPrivateRfc1918Host = hostname => {
    const h = stripBrackets(hostname).replace(/\.+$/, '');
    const v4 = parseIpv4Octets(h);
    if (v4) {
        const [a, b] = v4;
        if (a === 10) return true;                             // 10.0.0.0/8
        if (a === 172 && b >= 16 && b <= 31) return true;      // 172.16.0.0/12
        if (a === 192 && b === 168) return true;               // 192.168.0.0/16
        return false;
    }
    if (/^f[cd][0-9a-f]{2}:/.test(h)) return true;             // fc00::/7 unique local IPv6
    return false;
};

function scanForPlaintextSecrets(obj, pathPrefix, foundRefs) {
    for (const [key, value] of Object.entries(obj)) {
        if (value === undefined || value === null) continue;
        const normKey = normalizeSecretKey(key);
        const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
        if (FORBIDDEN_SECRET_KEYS.has(normKey)) {
            if (typeof value === 'string') {
                const refName = parseSecretPlaceholder(value);
                if (refName) {
                    foundRefs.push(refName);
                    continue;
                }
            }
            throw badRequest(
                `workload field "${fullPath}" must not contain a plaintext secret; use \${secret:NAME} or secretRef`,
                'plaintext_secret',
            );
        }
        if ((normKey === 'headers' || normKey === 'auth' || normKey === 'env') && isPlainObject(value)) {
            scanForPlaintextSecrets(value, fullPath, foundRefs);
        }
    }
}

function validateSecretRef(raw) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string' || !raw.trim()) {
        throw badRequest('workload field "secretRef" must be a non-empty secret reference name or ${secret:NAME}', 'invalid_secret_ref');
    }
    const trimmed = raw.trim();
    const placeholder = parseSecretPlaceholder(trimmed);
    if (placeholder) return placeholder;
    if (RAW_SECRET_PREFIX_RE.test(trimmed) || !SECRET_REF_NAME_RE.test(trimmed)) {
        throw badRequest(
            'workload field "secretRef" must be a secret reference name or ${secret:NAME}, not a raw credential',
            'plaintext_secret',
        );
    }
    return trimmed;
}

function validateAndParseEndpoint(raw, backend = null) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') {
        throw badRequest('workload field "endpoint" must be a URL string', 'invalid_endpoint');
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;

    let url;
    try {
        url = new URL(trimmed);
    } catch {
        throw badRequest(`workload endpoint "${trimmed}" is not a valid URL`, 'invalid_endpoint');
    }

    if (url.username || url.password) {
        throw badRequest('workload endpoint must not embed credentials in the URL', 'plaintext_secret');
    }

    if (isAlwaysBlockedHost(url.hostname)) {
        throw badRequest(
            `workload endpoint host "${url.hostname}" is not allowed (unspecified, link-local, IPv4-mapped IPv6, and multicast addresses are blocked)`,
            'insecure_endpoint',
        );
    }

    const isLocal = isLocalhostHost(url.hostname);
    const isPrivate = isPrivateRfc1918Host(url.hostname);
    const allowLoopback = backend === 'local' || backend === 'ssh';
    const allowPrivate = backend === 'local' || backend === 'ssh';

    if (url.protocol === 'http:') {
        if (!isLocal) {
            throw badRequest(
                `workload endpoint "${url.origin}" must use https:// (http:// is allowed only for localhost)`,
                'insecure_endpoint',
            );
        }
        if (!allowLoopback) {
            throw badRequest(
                `loopback http:// endpoint "${url.origin}" is not allowed for backend "${backend}"`,
                'insecure_endpoint',
            );
        }
    } else if (url.protocol !== 'https:') {
        throw badRequest(
            `workload endpoint protocol "${url.protocol}" is not allowed; use https:// (or http:// for localhost)`,
            'insecure_endpoint',
        );
    }

    if (isLocal && !allowLoopback) {
        throw badRequest(
            `loopback endpoint "${url.origin}" is not allowed for backend "${backend}"`,
            'insecure_endpoint',
        );
    }

    if (isPrivate && !allowPrivate) {
        throw badRequest(
            `private network endpoint "${url.origin}" is not allowed for backend "${backend}"`,
            'insecure_endpoint',
        );
    }

    for (const [paramKey, paramValue] of url.searchParams.entries()) {
        if (SECRET_QUERY_KEYS.has(paramKey.toLowerCase()) && !parseSecretPlaceholder(paramValue)) {
            throw badRequest(
                `workload endpoint query parameter "${paramKey}" must not contain a plaintext secret`,
                'plaintext_secret',
            );
        }
    }

    const cleanPath = url.pathname.replace(/\/+$/, '');
    const normalized = `${url.origin}${cleanPath}${url.search}`;
    return {
        baseUrl: normalized,
        origin: url.origin,
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80),
        path: cleanPath,
        isLocal,
    };
}

/**
 * Map an `llm_inference` workload to its economic capacity class:
 * - `local`, `ssh`, `cli_subscription`, and reserved/owned `cloud_gpu` -> `CAPACITY_CLASSES.PERISHABLE`
 * - on-demand `api` and on-demand `cloud_gpu` -> `CAPACITY_CLASSES.MARGINAL`
 *
 * An explicit `capacityClass` of `'perishable'` or `'marginal'` takes precedence,
 * matching `classifyCapacityPool` in `./agent-routing.js`.
 */
export function workloadCapacityClass(workload) {
    const src = isPlainObject(workload) ? workload : {};
    const explicit = typeof src.capacityClass === 'string' ? src.capacityClass.trim().toLowerCase() : '';
    if (explicit === CAPACITY_CLASSES.PERISHABLE || explicit === CAPACITY_CLASSES.MARGINAL) {
        return explicit;
    }

    const backend = typeof src.backend === 'string' ? src.backend.trim().toLowerCase() : '';
    if (PERISHABLE_BACKENDS.has(backend)) {
        return CAPACITY_CLASSES.PERISHABLE;
    }

    if (backend === 'cloud_gpu') {
        const billing = typeof src.billing === 'string' ? src.billing.trim().toLowerCase() : '';
        const tags = normalizeTags(src.tags);
        const onDemand = billing === 'on-demand'
            || billing === 'ondemand'
            || billing === 'spot'
            || billing === 'pay-per-token'
            || billing === 'metered'
            || tags.includes('on-demand')
            || tags.includes('ondemand')
            || tags.includes('spot');
        const reserved = src.reserved === true
            || src.owned === true
            || billing === 'reserved'
            || billing === 'owned'
            || tags.includes('reserved')
            || tags.includes('owned')
            || tags.includes('perishable');
        return reserved && !onDemand ? CAPACITY_CLASSES.PERISHABLE : CAPACITY_CLASSES.MARGINAL;
    }

    return CAPACITY_CLASSES.MARGINAL;
}

/**
 * Validate and normalize an `llm_inference` workload specification.
 *
 * Throws a 400 error on:
 * - missing `id` or `model`
 * - invalid `backend` (must be in {@link INFERENCE_BACKENDS})
 * - non-`https` / non-`localhost` endpoints or embedded URL credentials
 * - plaintext secret fields (`apiKey`, `token`, `password`, etc. — require `${secret:NAME}` or `secretRef`)
 * - invalid `gpuCount`, `maxConcurrency`, `marginalUsdPerMtok`, or `capacityClass`
 */
export function validateInferenceWorkload(spec) {
    if (!isPlainObject(spec)) {
        throw badRequest('workload specification must be an object', 'invalid_workload');
    }

    const foundSecretRefs = [];
    scanForPlaintextSecrets(spec, '', foundSecretRefs);

    const id = trimOrNull(spec.id);
    if (!id) {
        throw badRequest('workload requires a non-empty "id"', 'missing_id');
    }
    if (FORBIDDEN_IDS.has(id)) {
        throw badRequest(`workload id "${id}" is reserved`, 'invalid_id');
    }

    const kind = spec.kind === undefined || spec.kind === null
        ? 'llm_inference'
        : String(spec.kind).trim();
    if (kind !== 'llm_inference') {
        throw badRequest(`workload kind must be "llm_inference", got "${kind}"`, 'invalid_kind');
    }

    const backend = typeof spec.backend === 'string' ? spec.backend.trim().toLowerCase() : '';
    if (!BACKEND_SET.has(backend)) {
        throw badRequest(
            `workload backend must be one of: ${INFERENCE_BACKENDS.join(', ')}`,
            'invalid_backend',
        );
    }

    const model = trimOrNull(spec.model);
    if (!model) {
        throw badRequest('workload requires a non-empty "model"', 'missing_model');
    }

    if (spec.engine !== undefined && spec.engine !== null && typeof spec.engine !== 'string') {
        throw badRequest('workload field "engine" must be a string when provided', 'invalid_engine');
    }
    const engine = trimOrNull(spec.engine);

    const parsedEndpoint = validateAndParseEndpoint(spec.endpoint, backend);

    if (spec.hostId !== undefined && spec.hostId !== null && typeof spec.hostId !== 'string') {
        throw badRequest('workload field "hostId" must be a string when provided', 'invalid_host_id');
    }
    const hostId = trimOrNull(spec.hostId);

    if (spec.sshTarget !== undefined && spec.sshTarget !== null && typeof spec.sshTarget !== 'string') {
        throw badRequest('workload field "sshTarget" must be a string when provided', 'invalid_ssh_target');
    }
    const sshTarget = trimOrNull(spec.sshTarget);
    if (sshTarget && (/\s/.test(sshTarget) || /^[^@\s]+:[^@\s]+@/.test(sshTarget))) {
        throw badRequest('workload field "sshTarget" must not contain whitespace or embedded passwords', 'invalid_ssh_target');
    }

    let gpuCount = 0;
    if (spec.gpuCount !== undefined && spec.gpuCount !== null) {
        if (typeof spec.gpuCount !== 'number' || !Number.isInteger(spec.gpuCount) || spec.gpuCount < 0) {
            throw badRequest('workload field "gpuCount" must be a non-negative integer', 'invalid_gpu_count');
        }
        gpuCount = spec.gpuCount;
    }

    let maxConcurrency = 1;
    if (spec.maxConcurrency !== undefined && spec.maxConcurrency !== null) {
        if (typeof spec.maxConcurrency !== 'number' || !Number.isInteger(spec.maxConcurrency) || spec.maxConcurrency < 1) {
            throw badRequest('workload field "maxConcurrency" must be a positive integer', 'invalid_max_concurrency');
        }
        maxConcurrency = spec.maxConcurrency;
    }

    if (spec.capacityClass !== undefined && spec.capacityClass !== null) {
        const rawClass = typeof spec.capacityClass === 'string' ? spec.capacityClass.trim().toLowerCase() : '';
        if (rawClass !== CAPACITY_CLASSES.PERISHABLE && rawClass !== CAPACITY_CLASSES.MARGINAL) {
            throw badRequest(
                `workload field "capacityClass" must be "${CAPACITY_CLASSES.PERISHABLE}" or "${CAPACITY_CLASSES.MARGINAL}"`,
                'invalid_capacity_class',
            );
        }
    }

    const tags = normalizeTags(spec.tags);
    const capacityClass = workloadCapacityClass({ ...spec, backend, tags });

    let marginalUsdPerMtok = 0;
    if (spec.marginalUsdPerMtok !== undefined && spec.marginalUsdPerMtok !== null) {
        if (typeof spec.marginalUsdPerMtok !== 'number' || !Number.isFinite(spec.marginalUsdPerMtok) || spec.marginalUsdPerMtok < 0) {
            throw badRequest('workload field "marginalUsdPerMtok" must be a finite non-negative number', 'invalid_cost');
        }
        marginalUsdPerMtok = spec.marginalUsdPerMtok;
    }

    const healthy = spec.healthy === undefined ? true : Boolean(spec.healthy);
    const explicitSecretRef = validateSecretRef(spec.secretRef);
    const secretRef = explicitSecretRef ?? foundSecretRefs[0] ?? null;

    const normalized = {
        id,
        kind: 'llm_inference',
        backend,
        model,
        engine,
        endpoint: parsedEndpoint ? parsedEndpoint.baseUrl : null,
        hostId,
        sshTarget,
        gpuCount,
        maxConcurrency,
        capacityClass,
        marginalUsdPerMtok,
        healthy,
        tags,
    };

    if (secretRef) normalized.secretRef = secretRef;
    return normalized;
}

/**
 * Return the normalized OpenAI-compatible base URL and safe metadata for an
 * `llm_inference` workload without leaking any credentials.
 */
export function inferenceEndpointOf(workload) {
    const normalized = validateInferenceWorkload(workload);
    const parsed = validateAndParseEndpoint(normalized.endpoint, normalized.backend);
    const secretRef = normalized.secretRef ?? null;

    return {
        id: normalized.id,
        kind: normalized.kind,
        backend: normalized.backend,
        model: normalized.model,
        engine: normalized.engine,
        capacityClass: normalized.capacityClass,
        baseUrl: parsed ? parsed.baseUrl : null,
        origin: parsed ? parsed.origin : null,
        protocol: parsed ? parsed.protocol : null,
        hostname: parsed ? parsed.hostname : null,
        port: parsed ? parsed.port : null,
        path: parsed ? parsed.path : null,
        isLocal: parsed
            ? parsed.isLocal
            : (normalized.backend === 'local' || normalized.backend === 'cli_subscription'),
        hostId: normalized.hostId,
        sshTarget: normalized.sshTarget,
        authConfigured: Boolean(secretRef),
        secretRef,
        healthy: normalized.healthy,
        tags: normalized.tags,
    };
}

// ── 4-tier hierarchical org topology ──

/** Numeric tier levels for the 4-tier hierarchical agent organization. */
export const ORG_TIERS = Object.freeze({
    PORTFOLIO: 1,
    LANE: 2,
    EXECUTION: 3,
    FANOUT: 4,
});

function inferModelFamily(model) {
    const m = String(model ?? '').trim().toLowerCase();
    if (!m) return null;
    if (m.includes('claude') || m.includes('anthropic')) return 'anthropic';
    if (m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4') || m.includes('openai')) return 'openai';
    if (m.includes('gemini') || m.includes('google')) return 'google';
    if (m.includes('deepseek')) return 'deepseek';
    if (m.includes('qwen')) return 'qwen';
    if (m.includes('llama') || m.includes('meta-llama')) return 'meta';
    if (m.includes('mistral') || m.includes('mixtral')) return 'mistral';
    return null;
}

function normalizeParticipant(raw) {
    if (typeof raw === 'string') {
        const id = raw.trim();
        if (!id) return null;
        return {
            id,
            name: id,
            model: null,
            modelFamily: null,
            writeAccess: null,
            minCapability: 0,
            requiredTags: [],
            estimatedUnits: 1,
        };
    }
    if (!isPlainObject(raw)) return null;
    const id = trimOrNull(raw.id ?? raw.agentId ?? raw.uri);
    if (!id) return null;
    const name = trimOrNull(raw.name ?? raw.displayName) ?? id;
    const model = trimOrNull(raw.model);
    const explicitFamily = trimOrNull(raw.modelFamily ?? raw.model_family);
    const modelFamily = explicitFamily ? explicitFamily.toLowerCase() : inferModelFamily(model);

    let writeAccess = null;
    if (typeof raw.writeAccess === 'boolean') writeAccess = raw.writeAccess;
    else if (typeof raw.readOnly === 'boolean') writeAccess = !raw.readOnly;

    const minCapability = typeof raw.minCapability === 'number' && Number.isFinite(raw.minCapability)
        ? Math.max(0, Math.min(1, raw.minCapability))
        : 0;
    const estimatedUnits = typeof raw.estimatedUnits === 'number' && Number.isFinite(raw.estimatedUnits) && raw.estimatedUnits > 0
        ? raw.estimatedUnits
        : 1;

    return {
        id,
        name,
        model,
        modelFamily,
        writeAccess,
        minCapability,
        requiredTags: normalizeTags(raw.requiredTags),
        estimatedUnits,
    };
}

function normalizeFanoutBudget(raw, laneId, path, errors) {
    if (raw === undefined || raw === null) {
        return { count: 0, estimatedUnits: 1, minCapability: 0, requiredTags: [] };
    }
    if (typeof raw === 'number') {
        if (!Number.isInteger(raw) || raw < 0) {
            errors.push({
                code: 'invalid_fanout_budget',
                path,
                laneId,
                message: `Lane "${laneId}": fanoutBudget must be a non-negative integer`,
            });
            return { count: 0, estimatedUnits: 1, minCapability: 0, requiredTags: [] };
        }
        return { count: raw, estimatedUnits: 1, minCapability: 0, requiredTags: [] };
    }
    if (isPlainObject(raw)) {
        const rawCount = raw.count ?? raw.maxFanout ?? raw.tasks ?? 0;
        if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount < 0) {
            errors.push({
                code: 'invalid_fanout_budget',
                path,
                laneId,
                message: `Lane "${laneId}": fanoutBudget.count must be a non-negative integer`,
            });
            return { count: 0, estimatedUnits: 1, minCapability: 0, requiredTags: [] };
        }
        const estimatedUnits = typeof raw.estimatedUnits === 'number' && Number.isFinite(raw.estimatedUnits) && raw.estimatedUnits > 0
            ? raw.estimatedUnits
            : 1;
        const minCapability = typeof raw.minCapability === 'number' && Number.isFinite(raw.minCapability)
            ? Math.max(0, Math.min(1, raw.minCapability))
            : 0;
        return {
            count: rawCount,
            estimatedUnits,
            minCapability,
            requiredTags: normalizeTags(raw.requiredTags),
        };
    }
    errors.push({
        code: 'invalid_fanout_budget',
        path,
        laneId,
        message: `Lane "${laneId}": fanoutBudget must be a non-negative integer or budget object`,
    });
    return { count: 0, estimatedUnits: 1, minCapability: 0, requiredTags: [] };
}

/**
 * Validate a 4-tier hierarchical org specification:
 * `{ portfolioCoordinator, lanes: [{ id, owner, impl, evaluator, fanoutBudget }] }`.
 *
 * Hard structural invariant:
 * - Every lane's `evaluator` MUST be distinct from `impl`.
 *
 * Warnings / flags:
 * - `same_model_family` if `evaluator.modelFamily === impl.modelFamily`
 * - `evaluator_has_write_access` if `evaluator.writeAccess === true`
 */
export function validateFourTierOrg(org) {
    const errors = [];
    const warnings = [];
    const lanesWithSameModelFamily = [];
    const lanesWithWritableEvaluator = [];

    const emptyFlags = {
        hasSameModelFamily: false,
        hasWritableEvaluator: false,
        lanesWithSameModelFamily,
        lanesWithWritableEvaluator,
    };

    if (!isPlainObject(org)) {
        errors.push({
            code: 'invalid_org',
            path: '',
            message: '4-tier org specification must be an object',
        });
        return { ok: false, valid: false, errors, warnings, flags: emptyFlags, org: null };
    }

    const portfolioCoordinator = normalizeParticipant(org.portfolioCoordinator);
    if (!portfolioCoordinator) {
        errors.push({
            code: 'missing_portfolio_coordinator',
            path: 'portfolioCoordinator',
            message: '4-tier org requires a portfolioCoordinator with a non-empty id',
        });
    }

    if (!Array.isArray(org.lanes)) {
        errors.push({
            code: 'invalid_lanes',
            path: 'lanes',
            message: '4-tier org requires a "lanes" array',
        });
        return { ok: false, valid: false, errors, warnings, flags: emptyFlags, org: null };
    }

    const seenLaneIds = new Set();
    const normalizedLanes = [];

    for (let i = 0; i < org.lanes.length; i++) {
        const rawLane = org.lanes[i];
        const lanePath = `lanes[${i}]`;
        if (!isPlainObject(rawLane)) {
            errors.push({
                code: 'invalid_lane',
                path: lanePath,
                message: `Lane at index ${i} must be an object`,
            });
            continue;
        }

        const laneId = trimOrNull(rawLane.id);
        if (!laneId) {
            errors.push({
                code: 'missing_lane_id',
                path: `${lanePath}.id`,
                message: `Lane at index ${i} requires a non-empty "id"`,
            });
            continue;
        }
        if (seenLaneIds.has(laneId)) {
            errors.push({
                code: 'duplicate_lane_id',
                path: `${lanePath}.id`,
                laneId,
                message: `Duplicate lane id "${laneId}"`,
            });
            continue;
        }
        seenLaneIds.add(laneId);

        const owner = normalizeParticipant(rawLane.owner);
        if (!owner) {
            errors.push({
                code: 'missing_lane_owner',
                path: `${lanePath}.owner`,
                laneId,
                message: `Lane "${laneId}" requires an owner with a non-empty id`,
            });
        }

        const impl = normalizeParticipant(rawLane.impl);
        if (!impl) {
            errors.push({
                code: 'missing_lane_impl',
                path: `${lanePath}.impl`,
                laneId,
                message: `Lane "${laneId}" requires an impl participant with a non-empty id`,
            });
        }

        const evaluator = normalizeParticipant(rawLane.evaluator);
        if (!evaluator) {
            errors.push({
                code: 'missing_lane_evaluator',
                path: `${lanePath}.evaluator`,
                laneId,
                message: `Lane "${laneId}" requires an evaluator participant with a non-empty id`,
            });
        }

        let sameModelFamily = false;
        let evaluatorWriteAccess = false;

        if (impl && evaluator) {
            const sameIdentity = evaluator.id.toLowerCase() === impl.id.toLowerCase()
                || (isPlainObject(rawLane.impl) && rawLane.impl === rawLane.evaluator);
            if (sameIdentity) {
                errors.push({
                    code: 'evaluator_not_distinct_from_impl',
                    path: `${lanePath}.evaluator`,
                    laneId,
                    message: `Lane "${laneId}": evaluator "${evaluator.id}" must be distinct from impl "${impl.id}"`,
                });
            }

            if (evaluator.modelFamily && impl.modelFamily && evaluator.modelFamily === impl.modelFamily) {
                sameModelFamily = true;
                lanesWithSameModelFamily.push(laneId);
                warnings.push({
                    code: 'same_model_family',
                    path: `${lanePath}.evaluator.modelFamily`,
                    laneId,
                    message: `Lane "${laneId}": evaluator and impl share model family "${evaluator.modelFamily}"`,
                });
            }

            if (evaluator.writeAccess === true) {
                evaluatorWriteAccess = true;
                lanesWithWritableEvaluator.push(laneId);
                warnings.push({
                    code: 'evaluator_has_write_access',
                    path: `${lanePath}.evaluator.writeAccess`,
                    laneId,
                    message: `Lane "${laneId}": independent evaluator "${evaluator.id}" has writeAccess=true; evaluators must be read-only on implementation code`,
                });
            }
        }

        const fanoutBudget = normalizeFanoutBudget(rawLane.fanoutBudget, laneId, `${lanePath}.fanoutBudget`, errors);

        if (owner && impl && evaluator) {
            normalizedLanes.push({
                id: laneId,
                owner,
                impl,
                evaluator,
                fanoutBudget,
                flags: {
                    sameModelFamily,
                    evaluatorWriteAccess,
                    readOnlyEvaluator: !evaluatorWriteAccess,
                },
            });
        }
    }

    const ok = errors.length === 0;
    const flags = {
        hasSameModelFamily: lanesWithSameModelFamily.length > 0,
        hasWritableEvaluator: lanesWithWritableEvaluator.length > 0,
        lanesWithSameModelFamily,
        lanesWithWritableEvaluator,
    };

    return {
        ok,
        valid: ok,
        errors,
        warnings,
        flags,
        org: ok ? { portfolioCoordinator, lanes: normalizedLanes } : null,
    };
}

const roundUsd = v => {
    const r = Math.round(v * 1e9) / 1e9;
    return r <= 0 ? 0 : r;
};

/**
 * Plan capacity assignment across a 4-tier org using {@link selectCapacityPool}
 * from `./agent-routing.js`.
 *
 * - Phase 1 (perishable-first background work): eagerly assigns Tier 4 ephemeral
 *   fanouts and Tier 3 evaluations to `perishable` capacity pools first. By default
 *   (`reserveMarginalForCritical !== false`), `marginal` cash pools are reserved
 *   for Tier 1/2/3 critical-path work and are not spent on background work unless
 *   `opts.allowMarginalForBackground === true`.
 * - Phase 2 (critical-path work): assigns Tier 1 portfolio coordinator, Tier 2 lane
 *   owners, and Tier 3 lane implementations across eligible pools while strictly
 *   staying within `opts.remainingGrantUsd`.
 *
 * Throws a 400 error if `org` fails {@link validateFourTierOrg}.
 */
export function planFourTierDispatch(org, pools = [], opts = {}) {
    const validation = validateFourTierOrg(org);
    if (!validation.ok) {
        throw badRequest(
            `Invalid 4-tier org: ${validation.errors.map(e => e.message).join('; ')}`,
            'invalid_org',
            { errors: validation.errors },
        );
    }

    const o = isPlainObject(opts) ? opts : {};
    const nowMs = typeof o.nowMs === 'number' && Number.isFinite(o.nowMs) ? o.nowMs : Date.now();
    const hasGrantCap = typeof o.remainingGrantUsd === 'number' && Number.isFinite(o.remainingGrantUsd);
    const initialGrantUsd = hasGrantCap ? Math.max(0, o.remainingGrantUsd) : Infinity;
    let remainingGrantUsd = initialGrantUsd;

    const allowMarginalForBackground = Boolean(o.allowMarginalForBackground);
    const reserveMarginalForCritical = o.reserveMarginalForCritical !== false && !allowMarginalForBackground;
    const consumePerishableRatio = typeof o.consumePerishableRatio === 'number' && Number.isFinite(o.consumePerishableRatio) && o.consumePerishableRatio > 0
        ? o.consumePerishableRatio
        : 0;

    // Shallow-clone pools so optional ratio tracking never mutates caller inputs.
    const workingPools = Array.isArray(pools)
        ? pools.map(p => (isPlainObject(p) ? { ...p } : p))
        : [];

    const assignments = [];
    let marginalSpendUsd = 0;

    function recordSelection({ id, tier, role, laneId, kind, task, background }) {
        const grantForCall = background && reserveMarginalForCritical
            ? 0
            : remainingGrantUsd;
        const result = selectCapacityPool(workingPools, task, {
            nowMs,
            remainingGrantUsd: grantForCall,
        });

        let assigned = Boolean(result.selected);
        let poolId = result.selected ? result.selected.id : null;
        let capacityClass = result.selected ? result.selected.capacityClass : null;
        let reason = result.reason;
        let estimatedCostUsd = 0;

        if (result.selected) {
            const candidate = result.candidates.find(c => c.id === result.selected.id);
            estimatedCostUsd = candidate?.estimatedCostUsd ?? 0;
            if (result.selected.capacityClass === CAPACITY_CLASSES.MARGINAL) {
                marginalSpendUsd = roundUsd(marginalSpendUsd + estimatedCostUsd);
                if (hasGrantCap) {
                    remainingGrantUsd = roundUsd(remainingGrantUsd - estimatedCostUsd);
                }
            } else if (consumePerishableRatio > 0) {
                const idx = workingPools.findIndex(p => isPlainObject(p) && String(p.id ?? p.name ?? p.config ?? 'unknown') === poolId);
                if (idx >= 0) {
                    const current = typeof workingPools[idx].remainingRatio === 'number' && Number.isFinite(workingPools[idx].remainingRatio)
                        ? workingPools[idx].remainingRatio
                        : result.selected.remainingRatio;
                    workingPools[idx].remainingRatio = Math.max(0, roundUsd(current - consumePerishableRatio));
                }
            }
        } else if (background && reserveMarginalForCritical && result.reason === 'grant_exhausted') {
            reason = 'marginal_reserved_for_critical_path';
        }

        const entry = {
            id,
            tier,
            role,
            laneId,
            kind,
            assigned,
            poolId,
            capacityClass,
            reason,
            estimatedCostUsd,
        };
        assignments.push(entry);
        return entry;
    }

    const normOrg = validation.org;

    // Phase 1: Eagerly schedule Tier 4 fanouts & Tier 3 evaluations onto perishable pools.
    for (const lane of normOrg.lanes) {
        for (let i = 0; i < lane.fanoutBudget.count; i++) {
            recordSelection({
                id: `${lane.id}:fanout:${i + 1}`,
                tier: ORG_TIERS.FANOUT,
                role: 'fanout',
                laneId: lane.id,
                kind: 'fanout',
                background: true,
                task: {
                    kind: 'fanout',
                    minCapability: lane.fanoutBudget.minCapability,
                    requiredTags: lane.fanoutBudget.requiredTags,
                    estimatedUnits: lane.fanoutBudget.estimatedUnits,
                },
            });
        }
        recordSelection({
            id: `${lane.id}:evaluator:${lane.evaluator.id}`,
            tier: ORG_TIERS.EXECUTION,
            role: 'evaluator',
            laneId: lane.id,
            kind: 'eval',
            background: true,
            task: {
                kind: 'eval',
                minCapability: lane.evaluator.minCapability,
                requiredTags: lane.evaluator.requiredTags,
                estimatedUnits: lane.evaluator.estimatedUnits,
            },
        });
    }

    // Phase 2: Critical-path work (Tier 1 -> Tier 2 -> Tier 3 impl) using remaining grant.
    recordSelection({
        id: `portfolio:${normOrg.portfolioCoordinator.id}`,
        tier: ORG_TIERS.PORTFOLIO,
        role: 'portfolioCoordinator',
        laneId: null,
        kind: 'interactive',
        background: false,
        task: {
            kind: 'interactive',
            minCapability: normOrg.portfolioCoordinator.minCapability,
            requiredTags: normOrg.portfolioCoordinator.requiredTags,
            estimatedUnits: normOrg.portfolioCoordinator.estimatedUnits,
        },
    });

    for (const lane of normOrg.lanes) {
        recordSelection({
            id: `${lane.id}:owner:${lane.owner.id}`,
            tier: ORG_TIERS.LANE,
            role: 'owner',
            laneId: lane.id,
            kind: 'interactive',
            background: false,
            task: {
                kind: 'interactive',
                minCapability: lane.owner.minCapability,
                requiredTags: lane.owner.requiredTags,
                estimatedUnits: lane.owner.estimatedUnits,
            },
        });
    }

    for (const lane of normOrg.lanes) {
        recordSelection({
            id: `${lane.id}:impl:${lane.impl.id}`,
            tier: ORG_TIERS.EXECUTION,
            role: 'impl',
            laneId: lane.id,
            kind: 'interactive',
            background: false,
            task: {
                kind: 'interactive',
                minCapability: lane.impl.minCapability,
                requiredTags: lane.impl.requiredTags,
                estimatedUnits: lane.impl.estimatedUnits,
            },
        });
    }

    // Order returned assignments by tier ascending for readability.
    assignments.sort((a, b) => a.tier - b.tier);

    const byTier = {
        [ORG_TIERS.PORTFOLIO]: assignments.filter(a => a.tier === ORG_TIERS.PORTFOLIO),
        [ORG_TIERS.LANE]: assignments.filter(a => a.tier === ORG_TIERS.LANE),
        [ORG_TIERS.EXECUTION]: assignments.filter(a => a.tier === ORG_TIERS.EXECUTION),
        [ORG_TIERS.FANOUT]: assignments.filter(a => a.tier === ORG_TIERS.FANOUT),
    };

    const perishableAssignedCount = assignments.filter(a => a.assigned && a.capacityClass === CAPACITY_CLASSES.PERISHABLE).length;
    const marginalAssignedCount = assignments.filter(a => a.assigned && a.capacityClass === CAPACITY_CLASSES.MARGINAL).length;
    const unassignedCount = assignments.filter(a => !a.assigned).length;

    return {
        assignments,
        byTier,
        warnings: validation.warnings,
        flags: validation.flags,
        initialGrantUsd: hasGrantCap ? initialGrantUsd : null,
        remainingGrantUsd: hasGrantCap ? remainingGrantUsd : null,
        marginalSpendUsd,
        summary: {
            total: assignments.length,
            perishableAssignedCount,
            marginalAssignedCount,
            unassignedCount,
            marginalSpendUsd,
        },
    };
}

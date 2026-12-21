/**
 * Unified `llm_inference` runtime broker for local hosts.
 *
 * Persists registered `llm_inference` workloads in `<dir>/workloads.json` using
 * an exclusive lockfile and atomic temp-file + rename writes (same pattern as
 * `./gpu-leases.mjs`), refuses plaintext secrets and invalid endpoints via
 * `validateInferenceWorkload`, and probes OpenAI-compatible `<endpoint>/models`
 * with strict timeouts, manual redirect rejection, bounded reads, and edge-only
 * `${secret:NAME}` resolution via `./secret-refs.mjs`.
 *
 * Zero external dependencies.
 */
import { randomBytes } from 'node:crypto';
import {
    closeSync,
    constants as fsConstants,
    fstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
    validateInferenceWorkload,
    inferenceEndpointOf,
    workloadCapacityClass,
} from '../../domain/world/workloads.js';
import { resolveSecretValue } from './secret-refs.mjs';

export const WORKLOADS_FILENAME = 'workloads.json';
export const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
export const MAX_PROBE_TIMEOUT_MS = 60_000;
export const MAX_PROBE_RESPONSE_BYTES = 256 * 1024;

const STORE_VERSION = 1;
const INFERENCE_ENV_SECRET_PREFIX = 'COMMANDAGI_INFERENCE_';
const LOCK_STALE_MS = 10_000;
const LOCK_MAX_WAIT_MS = 5_000;
const LOCK_MAX_ATTEMPTS = 250;
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

/** Resolve the workloads registry JSON path inside `dir`. */
export function workloadsPath(dir) {
    return path.join(dir, WORKLOADS_FILENAME);
}

function lockFilePath(dir) {
    return `${workloadsPath(dir)}.lock`;
}

function sleepSync(ms) {
    if (ms > 0)
        Atomics.wait(SLEEP_CELL, 0, 0, ms);
}

function withStoreLock(dir, fn) {
    mkdirSync(dir, { recursive: true });
    const lockPath = lockFilePath(dir);
    const deadline = Date.now() + LOCK_MAX_WAIT_MS;
    const openFlags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
    let lockIno = null;
    let acquired = false;

    for (let attempt = 0; attempt < LOCK_MAX_ATTEMPTS; attempt++) {
        let fd;
        try {
            fd = openSync(lockPath, openFlags, 0o600);
            acquired = true;
        }
        catch (err) {
            if (!err || err.code !== 'EEXIST')
                throw err;
            try {
                const st = statSync(lockPath);
                if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
                    try { unlinkSync(lockPath); }
                    catch (unlinkErr) {
                        if (!unlinkErr || unlinkErr.code !== 'ENOENT')
                            throw unlinkErr;
                    }
                    continue;
                }
            }
            catch (statErr) {
                if (statErr && statErr.code === 'ENOENT')
                    continue;
                throw statErr;
            }
            if (Date.now() >= deadline)
                break;
            sleepSync(Math.min(50, 5 + attempt * 5));
            continue;
        }
        try {
            lockIno = fstatSync(fd).ino;
            writeFileSync(fd, `${process.pid} ${Date.now()}\n`, 'utf8');
        }
        finally {
            try { closeSync(fd); } catch { /* ignore close failure */ }
        }
        break;
    }

    if (!acquired)
        throw Object.assign(new Error(`timed out waiting for workloads lock: ${lockPath}`), { code: 'ELOCKTIMEOUT' });

    try {
        return fn();
    }
    finally {
        try {
            if (lockIno === null || statSync(lockPath).ino === lockIno)
                unlinkSync(lockPath);
        }
        catch { /* lock already gone or replaced after stale recovery */ }
    }
}

function readStore(dir) {
    const file = workloadsPath(dir);
    let raw;
    try {
        raw = readFileSync(file, 'utf8');
    }
    catch (err) {
        if (err && err.code === 'ENOENT')
            return { version: STORE_VERSION, updatedAt: null, workloads: Object.create(null) };
        throw err;
    }
    const parsed = JSON.parse(raw);
    const workloads = Object.create(null);
    if (parsed && typeof parsed.workloads === 'object' && parsed.workloads !== null && !Array.isArray(parsed.workloads)) {
        for (const [key, val] of Object.entries(parsed.workloads)) {
            if (val && typeof val === 'object' && !Array.isArray(val))
                workloads[key] = val;
        }
    }
    return {
        version: STORE_VERSION,
        updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
        workloads,
    };
}

function writeStoreAtomic(dir, store, nowMs) {
    mkdirSync(dir, { recursive: true });
    const file = workloadsPath(dir);
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    const serializable = Object.create(null);
    for (const id of Object.keys(store.workloads).sort())
        serializable[id] = store.workloads[id];
    const payload = JSON.stringify({
        version: STORE_VERSION,
        updatedAt: new Date(nowMs).toISOString(),
        workloads: serializable,
    }, null, 2) + '\n';
    try {
        writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
        renameSync(tmp, file);
    }
    catch (err) {
        try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup failure */ }
        throw err;
    }
}

function formatWorkload(record) {
    const normalized = validateInferenceWorkload(record);
    const capacityClass = workloadCapacityClass(normalized);
    const endpointInfo = inferenceEndpointOf(normalized);
    return {
        ...endpointInfo,
        endpoint: endpointInfo.baseUrl,
        endpointInfo,
        capacityClass,
        gpuCount: normalized.gpuCount,
        maxConcurrency: normalized.maxConcurrency,
        marginalUsdPerMtok: normalized.marginalUsdPerMtok,
        ...(typeof record.registeredAt === 'string' ? { registeredAt: record.registeredAt } : {}),
        ...(typeof record.updatedAt === 'string' ? { updatedAt: record.updatedAt } : {}),
    };
}

function scrubSecret(text, secretValue) {
    let s = String(text ?? '');
    if (!secretValue || typeof secretValue !== 'string')
        return s;
    s = s.split(secretValue).join('[REDACTED]');
    const stripped = secretValue.replace(/^bearer\s+/i, '').trim();
    if (stripped && stripped !== secretValue)
        s = s.split(stripped).join('[REDACTED]');
    return s;
}

function normalizeTimeoutMs(raw) {
    if (raw === undefined || raw === null)
        return DEFAULT_PROBE_TIMEOUT_MS;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
        const err = new Error('timeoutMs must be a positive finite number');
        err.status = 400;
        err.code = 'invalid_timeout';
        throw err;
    }
    return Math.min(MAX_PROBE_TIMEOUT_MS, Math.max(1, Math.floor(raw)));
}

function buildModelsUrl(baseUrl) {
    const url = new URL(baseUrl);
    const cleanPath = url.pathname.replace(/\/+$/, '');
    url.pathname = `${cleanPath}/models`;
    return url.toString();
}

async function readBoundedText(response, maxBytes) {
    if (!response.body || typeof response.body.getReader !== 'function') {
        const buf = Buffer.from(await response.arrayBuffer());
        if (buf.byteLength > maxBytes)
            return { ok: false, bytes: buf.byteLength };
        return { ok: true, text: buf.toString('utf8') };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            total += value.byteLength;
            if (total > maxBytes) {
                try { await reader.cancel(); } catch { /* ignore cancel failure */ }
                return { ok: false, bytes: total };
            }
            chunks.push(Buffer.from(value));
        }
    }
    finally {
        try { reader.releaseLock?.(); } catch { /* ignore release failure */ }
    }
    return { ok: true, text: Buffer.concat(chunks).toString('utf8') };
}

/**
 * Validate and atomically register an `llm_inference` workload in `<dir>/workloads.json`.
 * Refuses plaintext secrets, invalid endpoints, and malformed specs without writing to disk.
 */
export function registerWorkload(dir, spec, { nowMs = Date.now() } = {}) {
    const normalized = validateInferenceWorkload(spec);
    const nowIso = new Date(nowMs).toISOString();

    return withStoreLock(dir, () => {
        const store = readStore(dir);
        const existing = Object.hasOwn(store.workloads, normalized.id) ? store.workloads[normalized.id] : null;
        const record = {
            ...normalized,
            registeredAt: typeof existing?.registeredAt === 'string' ? existing.registeredAt : nowIso,
            updatedAt: nowIso,
        };
        store.workloads[normalized.id] = record;
        writeStoreAtomic(dir, store, nowMs);
        return {
            ok: true,
            replaced: Boolean(existing),
            workload: formatWorkload(record),
        };
    });
}

/**
 * List all registered `llm_inference` workloads with `capacityClass` and sanitized
 * `inferenceEndpointOf(w)` metadata.
 */
export function listWorkloads(dir) {
    const store = readStore(dir);
    const workloads = Object.keys(store.workloads)
        .sort()
        .map(id => formatWorkload(store.workloads[id]));
    return { workloads };
}

/** Return a single registered workload by id, or `null` if absent. */
export function getWorkload(dir, id) {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!trimmed)
        return null;
    const store = readStore(dir);
    if (!Object.hasOwn(store.workloads, trimmed))
        return null;
    return formatWorkload(store.workloads[trimmed]);
}

/**
 * Idempotently remove a registered workload by id from `<dir>/workloads.json`.
 */
export function removeWorkload(dir, id, { nowMs = Date.now() } = {}) {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!trimmed) {
        const err = new Error('workload id must be a non-empty string');
        err.status = 400;
        err.code = 'missing_id';
        throw err;
    }

    return withStoreLock(dir, () => {
        const store = readStore(dir);
        if (!Object.hasOwn(store.workloads, trimmed))
            return { ok: true, removed: false, id: trimmed };
        delete store.workloads[trimmed];
        writeStoreAtomic(dir, store, nowMs);
        return { ok: true, removed: true, id: trimmed };
    });
}

/**
 * Probe a workload's OpenAI-compatible `<endpoint>/models` URL with:
 * - strict `AbortSignal.timeout(opts.timeoutMs ?? 5000)`
 * - `redirect: 'manual'` (rejects 3xx responses)
 * - bounded response read (`<= 256 KiB`)
 * - optional `${secret:NAME}` Authorization injection resolved at dispatch time
 *   via `./secret-refs.mjs` (never leaked in results or error messages)
 *
 * Returns `{ ok, status, latencyMs, models, capacityClass, error? }`.
 */
export async function probeWorkload(workload, opts = {}) {
    const started = performance.now();
    const elapsedMs = () => Math.max(0, Math.round(performance.now() - started));

    let normalized;
    let endpointInfo;
    let capacityClass;
    try {
        normalized = validateInferenceWorkload(workload);
        capacityClass = workloadCapacityClass(normalized);
        endpointInfo = inferenceEndpointOf(normalized);
    }
    catch (err) {
        return {
            ok: false,
            status: null,
            latencyMs: elapsedMs(),
            models: [],
            capacityClass: null,
            error: err?.message ?? String(err),
        };
    }

    if (!endpointInfo.baseUrl) {
        return {
            ok: false,
            status: null,
            latencyMs: elapsedMs(),
            models: [],
            capacityClass,
            error: 'workload has no HTTP endpoint configured',
        };
    }

    let timeoutMs;
    try {
        timeoutMs = normalizeTimeoutMs(opts?.timeoutMs);
    }
    catch (err) {
        return {
            ok: false,
            status: null,
            latencyMs: elapsedMs(),
            models: [],
            capacityClass,
            error: err?.message ?? String(err),
        };
    }

    const headers = { Accept: 'application/json' };
    let secretValue = null;
    if (endpointInfo.secretRef) {
        const secretName = endpointInfo.secretRef;
        const hasExplicitSecrets = opts?.secrets !== undefined || opts?.secretsFile !== undefined;
        const isAllowedEnvSecret = secretName.startsWith(INFERENCE_ENV_SECRET_PREFIX);
        if (!hasExplicitSecrets && !isAllowedEnvSecret) {
            return {
                ok: false,
                status: null,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: `secret reference "${secretName}" is not permitted from environment; use ${INFERENCE_ENV_SECRET_PREFIX}* or pass secrets/secretsFile`,
            };
        }
        let resolved;
        try {
            resolved = resolveSecretValue(secretName, {
                env: isAllowedEnvSecret ? opts?.env : {},
                secrets: opts?.secrets,
                secretsFile: opts?.secretsFile,
            });
        }
        catch (err) {
            return {
                ok: false,
                status: null,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: err?.message ?? 'failed to resolve secret reference',
            };
        }
        if (resolved === undefined) {
            return {
                ok: false,
                status: null,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: `missing secret reference: ${secretName}`,
            };
        }
        secretValue = resolved;
        headers.Authorization = /^bearer\s+/i.test(resolved) ? resolved : `Bearer ${resolved}`;
    }

    const probeUrl = buildModelsUrl(endpointInfo.baseUrl);
    try {
        const res = await fetch(probeUrl, {
            method: 'GET',
            headers,
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.status >= 300 && res.status < 400) {
            try { await res.body?.cancel?.(); } catch { /* ignore cancel failure */ }
            return {
                ok: false,
                status: res.status,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: `redirect refused (HTTP ${res.status})`,
            };
        }

        if (!res.ok) {
            try { await res.body?.cancel?.(); } catch { /* ignore cancel failure */ }
            return {
                ok: false,
                status: res.status,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: `HTTP ${res.status}`,
            };
        }

        const body = await readBoundedText(res, MAX_PROBE_RESPONSE_BYTES);
        if (!body.ok) {
            return {
                ok: false,
                status: res.status,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: `probe response exceeded ${MAX_PROBE_RESPONSE_BYTES} byte limit`,
            };
        }

        let parsed;
        try {
            parsed = JSON.parse(body.text);
        }
        catch {
            return {
                ok: false,
                status: res.status,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: 'probe response was not valid JSON',
            };
        }

        const rawModels = Array.isArray(parsed?.data) ? parsed.data : [];
        const models = rawModels
            .map(entry => (typeof entry === 'string' ? entry : (entry && typeof entry.id === 'string' ? entry.id : null)))
            .filter(Boolean)
            .map(id => scrubSecret(id, secretValue));

        return {
            ok: true,
            status: res.status,
            latencyMs: elapsedMs(),
            models,
            capacityClass,
        };
    }
    catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        const rawMsg = isTimeout ? `probe timed out after ${timeoutMs}ms` : (err?.message ?? String(err));
        return {
            ok: false,
            status: null,
            latencyMs: elapsedMs(),
            models: [],
            capacityClass,
            error: scrubSecret(rawMsg, secretValue),
        };
    }
}

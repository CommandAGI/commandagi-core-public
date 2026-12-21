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
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
    accessSync,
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
import { acquireGpuLease, releaseGpuLease, listGpuLeases } from './gpu-leases.mjs';
import { resolveSecretValue } from './secret-refs.mjs';

export const WORKLOADS_FILENAME = 'workloads.json';
export const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
export const MAX_PROBE_TIMEOUT_MS = 60_000;
export const MAX_PROBE_RESPONSE_BYTES = 256 * 1024;
export const INFERENCE_RUNTIMES = Object.freeze(['vllm', 'sglang', 'mlx', 'llama.cpp', 'ollama']);
export const INFERENCE_BROKER_OWNER = 'inference-broker';
export const RUNTIME_PROBE_CACHE_TTL_MS = 15_000;
export const MAX_WORKLOAD_ID_LENGTH = 247; // 'workload:' (9) + 247 = 256 (gpu-leases MAX_JOB_ID_LENGTH)

const STORE_VERSION = 1;
const INFERENCE_ENV_SECRET_PREFIX = 'COMMANDAGI_INFERENCE_';
const LOCK_STALE_MS = 10_000;
const LOCK_MAX_WAIT_MS = 5_000;
const LOCK_MAX_ATTEMPTS = 250;
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
let cachedRuntimeProbe = null;
let cachedRuntimeProbeAtMs = 0;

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
    const reservedGpuIndex = typeof record.reservedGpuIndex === 'number'
        && Number.isInteger(record.reservedGpuIndex)
        && record.reservedGpuIndex >= 0
        ? record.reservedGpuIndex
        : null;
    return {
        ...endpointInfo,
        endpoint: endpointInfo.baseUrl,
        endpointInfo,
        capacityClass,
        gpuCount: normalized.gpuCount,
        maxConcurrency: normalized.maxConcurrency,
        marginalUsdPerMtok: normalized.marginalUsdPerMtok,
        ...(reservedGpuIndex !== null ? { reservedGpuIndex } : {}),
        ...(typeof record.registeredAt === 'string' ? { registeredAt: record.registeredAt } : {}),
        ...(typeof record.updatedAt === 'string' ? { updatedAt: record.updatedAt } : {}),
    };
}

function defaultWhich(bin) {
    if (typeof bin !== 'string' || !bin)
        return null;
    const rawPath = process.env.PATH ?? '';
    if (!rawPath)
        return null;
    const dirs = rawPath.split(path.delimiter).filter(Boolean);
    const isWin = process.platform === 'win32';
    const exts = isWin
        ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
        : [''];
    for (const dir of dirs) {
        for (const ext of exts) {
            const candidate = path.join(dir, bin + ext);
            try {
                const st = statSync(candidate);
                if (!st.isFile())
                    continue;
                if (!isWin)
                    accessSync(candidate, fsConstants.X_OK);
                return candidate;
            }
            catch {
                // continue searching PATH
            }
        }
    }
    return null;
}

function defaultExec(cmd, args = []) {
    try {
        return execFileSync(cmd, args, {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 2_500,
        });
    }
    catch {
        return null;
    }
}

/**
 * Probe host availability of standard inference runtimes (`vllm`, `sglang`, `mlx`,
 * `llama.cpp`, `ollama`) without throwing on missing binaries.
 *
 * Accepts injectable `{ which, exec, platform, arch }` for deterministic testing.
 * Returns `{ platform, arch, runtimes }` where each entry has
 * `{ runtime, state: 'ready' | 'installable' | 'unsupported', binary?, reason? }`.
 */
export function probeInferenceRuntimes(opts = {}) {
    const bypassCache = opts?.cache === false
        || opts?.platform !== undefined
        || opts?.arch !== undefined
        || typeof opts?.which === 'function'
        || typeof opts?.exec === 'function';
    const nowMs = Date.now();
    if (!bypassCache && cachedRuntimeProbe && (nowMs - cachedRuntimeProbeAtMs) < RUNTIME_PROBE_CACHE_TTL_MS) {
        return structuredClone(cachedRuntimeProbe);
    }

    const platform = opts?.platform ?? process.platform;
    const arch = opts?.arch ?? process.arch;
    const whichFn = typeof opts?.which === 'function' ? opts.which : defaultWhich;
    const execFn = typeof opts?.exec === 'function' ? opts.exec : defaultExec;

    const safeWhich = bin => {
        try {
            const res = whichFn(bin);
            return typeof res === 'string' && res.trim() ? res.trim() : null;
        }
        catch {
            return null;
        }
    };

    const safeExecOk = (cmd, args) => {
        try {
            const res = execFn(cmd, args);
            if (res === true || typeof res === 'string')
                return true;
            if (res && typeof res === 'object')
                return res.ok === true || res.status === 0;
            return false;
        }
        catch {
            return false;
        }
    };

    const pyBin = safeWhich('python3') || safeWhich('python');
    const uvBin = safeWhich('uv');
    const hasPyModule = mod => Boolean(
        pyBin && safeExecOk(pyBin, ['-c', `import importlib.util, sys; sys.exit(0 if importlib.util.find_spec(${JSON.stringify(mod)}) else 1)`]),
    );

    const probePythonRuntime = (runtime, binName, modName) => {
        const bin = safeWhich(binName);
        if (bin)
            return { runtime, state: 'ready', binary: bin };
        if (hasPyModule(modName))
            return { runtime, state: 'ready', binary: pyBin, reason: `python module ${modName} installed` };
        if (uvBin || pyBin)
            return { runtime, state: 'installable', reason: `${uvBin ? 'uv' : 'python3'} available; ${runtime} not installed` };
        return { runtime, state: 'unsupported', reason: `neither ${runtime} nor python3/uv found` };
    };

    const probeMlx = () => {
        if (platform !== 'darwin' || arch !== 'arm64') {
            return {
                runtime: 'mlx',
                state: 'unsupported',
                reason: `mlx requires darwin/arm64 (got ${platform}/${arch})`,
            };
        }
        const bin = safeWhich('mlx_lm.server') || safeWhich('mlx_lm');
        if (bin)
            return { runtime: 'mlx', state: 'ready', binary: bin };
        if (hasPyModule('mlx_lm'))
            return { runtime: 'mlx', state: 'ready', binary: pyBin, reason: 'python module mlx_lm installed' };
        if (uvBin || pyBin)
            return { runtime: 'mlx', state: 'installable', reason: `${uvBin ? 'uv' : 'python3'} available; mlx_lm not installed` };
        return { runtime: 'mlx', state: 'unsupported', reason: 'neither mlx_lm nor python3/uv found' };
    };

    const probeLlamaCpp = () => {
        const bin = safeWhich('llama-server') || safeWhich('llama-cli');
        if (bin)
            return { runtime: 'llama.cpp', state: 'ready', binary: bin };
        const installer = safeWhich('brew') || safeWhich('cmake') || safeWhich('git');
        if (installer)
            return { runtime: 'llama.cpp', state: 'installable', reason: `${path.basename(installer)} available; llama-server not installed` };
        return { runtime: 'llama.cpp', state: 'unsupported', reason: 'llama-server not found and no build/install tool (brew/cmake/git) available' };
    };

    const probeOllama = () => {
        const bin = safeWhich('ollama');
        if (bin)
            return { runtime: 'ollama', state: 'ready', binary: bin };
        const installer = safeWhich('brew') || safeWhich('curl');
        if (installer)
            return { runtime: 'ollama', state: 'installable', reason: `${path.basename(installer)} available; ollama not installed` };
        return { runtime: 'ollama', state: 'unsupported', reason: 'ollama not found and no install tool (brew/curl) available' };
    };

    const runtimes = [
        probePythonRuntime('vllm', 'vllm', 'vllm'),
        probePythonRuntime('sglang', 'sglang', 'sglang'),
        probeMlx(),
        probeLlamaCpp(),
        probeOllama(),
    ];

    const result = { platform, arch, runtimes };
    if (!bypassCache) {
        cachedRuntimeProbe = structuredClone(result);
        cachedRuntimeProbeAtMs = nowMs;
    }
    return result;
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
 * When `spec.reserveGpuIndex` is a non-negative integer, reserves that GPU slot via
 * `acquireGpuLease` and fails cleanly with `{ ok: false, code: 'gpu_lease_conflict', holder }`
 * if another live job already holds the GPU.
 */
export function registerWorkload(dir, spec, { nowMs = Date.now() } = {}) {
    if (spec && typeof spec === 'object' && Object.hasOwn(spec, 'reservedGpuIndex') && spec.reservedGpuIndex !== undefined) {
        const err = new Error('use "reserveGpuIndex" instead of "reservedGpuIndex" when registering a workload');
        err.status = 400;
        err.code = 'invalid_gpu_index';
        throw err;
    }
    const normalized = validateInferenceWorkload(spec);
    if (normalized.id.length > MAX_WORKLOAD_ID_LENGTH) {
        const err = new Error(`workload id must be at most ${MAX_WORKLOAD_ID_LENGTH} characters`);
        err.status = 400;
        err.code = 'invalid_workload_id';
        throw err;
    }
    let reserveGpuIndex = null;
    if (spec?.reserveGpuIndex !== undefined && spec?.reserveGpuIndex !== null) {
        if (typeof spec.reserveGpuIndex !== 'number' || !Number.isInteger(spec.reserveGpuIndex) || spec.reserveGpuIndex < 0) {
            const err = new Error('reserveGpuIndex must be a non-negative integer');
            err.status = 400;
            err.code = 'invalid_gpu_index';
            throw err;
        }
        if (normalized.backend !== 'local' && normalized.backend !== 'ssh') {
            const err = new Error(`reserveGpuIndex is only supported for "local" or "ssh" backends (got "${normalized.backend}")`);
            err.status = 400;
            err.code = 'invalid_gpu_index';
            throw err;
        }
        if (spec.gpuCount !== undefined && spec.gpuCount !== null && normalized.gpuCount === 0) {
            const err = new Error('reserveGpuIndex cannot be set when gpuCount is 0');
            err.status = 400;
            err.code = 'invalid_gpu_index';
            throw err;
        }
        reserveGpuIndex = spec.reserveGpuIndex;
    }
    const nowIso = new Date(nowMs).toISOString();
    const jobId = `workload:${normalized.id}`;

    return withStoreLock(dir, () => {
        const store = readStore(dir);
        const existing = Object.hasOwn(store.workloads, normalized.id) ? store.workloads[normalized.id] : null;
        let acquiredLease = null;
        let acquiredNewSlot = false;

        if (reserveGpuIndex !== null) {
            const leaseRes = acquireGpuLease(dir, {
                gpuIndex: reserveGpuIndex,
                owner: INFERENCE_BROKER_OWNER,
                jobId,
                purpose: `llm_inference:${normalized.model}`,
                ...(spec.leaseTtlMs !== undefined ? { ttlMs: spec.leaseTtlMs } : {}),
                nowMs,
            });
            if (!leaseRes.ok) {
                if (leaseRes.reason === 'already_leased') {
                    return {
                        ok: false,
                        code: 'gpu_lease_conflict',
                        holder: leaseRes.holder,
                    };
                }
                return {
                    ok: false,
                    code: leaseRes.reason ?? 'gpu_lease_failed',
                    error: leaseRes.error ?? 'failed to acquire GPU lease',
                };
            }
            acquiredLease = leaseRes.lease;
            acquiredNewSlot = !leaseRes.renewed;
        }

        const record = {
            ...normalized,
            ...(reserveGpuIndex !== null ? { reservedGpuIndex: reserveGpuIndex } : {}),
            registeredAt: typeof existing?.registeredAt === 'string' ? existing.registeredAt : nowIso,
            updatedAt: nowIso,
        };
        store.workloads[normalized.id] = record;
        try {
            writeStoreAtomic(dir, store, nowMs);
        }
        catch (err) {
            if (acquiredNewSlot) {
                try {
                    releaseGpuLease(dir, { gpuIndex: reserveGpuIndex, owner: INFERENCE_BROKER_OWNER, jobId, nowMs });
                }
                catch { /* preserve original write error */ }
            }
            throw err;
        }

        const prevGpuIndex = typeof existing?.reservedGpuIndex === 'number' ? existing.reservedGpuIndex : null;
        if (prevGpuIndex !== null && prevGpuIndex !== reserveGpuIndex) {
            try {
                releaseGpuLease(dir, { gpuIndex: prevGpuIndex, owner: INFERENCE_BROKER_OWNER, jobId, nowMs });
            }
            catch { /* ignore old lease cleanup failure */ }
        }

        return {
            ok: true,
            replaced: Boolean(existing),
            workload: formatWorkload(record),
            ...(acquiredLease ? { lease: acquiredLease } : {}),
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
 * Idempotently remove a registered workload by id from `<dir>/workloads.json`,
 * releasing any matching `workload:<id>` GPU lease held by `inference-broker`.
 */
export function removeWorkload(dir, id, { nowMs = Date.now() } = {}) {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!trimmed) {
        const err = new Error('workload id must be a non-empty string');
        err.status = 400;
        err.code = 'missing_id';
        throw err;
    }
    const jobId = `workload:${trimmed}`;

    return withStoreLock(dir, () => {
        const store = readStore(dir);
        const existing = Object.hasOwn(store.workloads, trimmed) ? store.workloads[trimmed] : null;
        const gpuIndices = new Set();
        if (typeof existing?.reservedGpuIndex === 'number' && Number.isInteger(existing.reservedGpuIndex) && existing.reservedGpuIndex >= 0)
            gpuIndices.add(existing.reservedGpuIndex);
        try {
            const { active } = listGpuLeases(dir, { nowMs });
            for (const lease of active) {
                if (lease.owner === INFERENCE_BROKER_OWNER && lease.jobId === jobId && typeof lease.gpuIndex === 'number')
                    gpuIndices.add(lease.gpuIndex);
            }
        }
        catch { /* ignore unreadable lease board on removal */ }

        if (existing) {
            delete store.workloads[trimmed];
            writeStoreAtomic(dir, store, nowMs);
        }

        const releasedLeases = [];
        for (const gpuIndex of gpuIndices) {
            const rel = releaseGpuLease(dir, { gpuIndex, owner: INFERENCE_BROKER_OWNER, jobId, nowMs });
            if (rel.ok && rel.released && rel.lease)
                releasedLeases.push(rel.lease);
        }

        return {
            ok: true,
            removed: Boolean(existing),
            id: trimmed,
            ...(releasedLeases.length ? { releasedLeases } : {}),
        };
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
        const hasExplicitSecrets = opts?.secrets !== undefined;
        const isAllowedInferenceSecret = secretName.startsWith(INFERENCE_ENV_SECRET_PREFIX);
        if (!hasExplicitSecrets && !isAllowedInferenceSecret) {
            return {
                ok: false,
                status: null,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: `secret reference "${secretName}" is not permitted from environment or secretsFile; use ${INFERENCE_ENV_SECRET_PREFIX}* or pass secrets`,
            };
        }
        let resolved;
        try {
            resolved = resolveSecretValue(secretName, {
                env: isAllowedInferenceSecret ? opts?.env : {},
                secrets: opts?.secrets,
                secretsFile: isAllowedInferenceSecret ? opts?.secretsFile : undefined,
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
                error: 'endpoint did not return an OpenAI-compatible JSON model list',
            };
        }

        const hasData = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.hasOwn(parsed, 'data') && Array.isArray(parsed.data));
        const hasModels = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.hasOwn(parsed, 'models') && Array.isArray(parsed.models));
        if (!hasData && !hasModels) {
            return {
                ok: false,
                status: res.status,
                latencyMs: elapsedMs(),
                models: [],
                capacityClass,
                error: 'endpoint did not return an OpenAI-compatible JSON model list',
            };
        }

        const rawModels = hasData ? parsed.data : parsed.models;
        const models = rawModels
            .map(entry => {
                if (typeof entry === 'string')
                    return entry;
                if (entry && typeof entry === 'object') {
                    if (typeof entry.id === 'string')
                        return entry.id;
                    if (typeof entry.name === 'string')
                        return entry.name;
                }
                return null;
            })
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

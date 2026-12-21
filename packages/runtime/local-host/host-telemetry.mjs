/**
 * Local host resource and process telemetry for the workbench and /host/telemetry.
 * Zero external dependencies: uses node:os and optional nvidia-smi / ps probes with
 * TTL caching (default 60 s) and single-flight coalescing so repeated requests never
 * pile up subprocesses.
 */
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_TTL_MS = 60_000;
const EXEC_TIMEOUT_MS = 3_000;
const EXEC_MAX_BUFFER = 1024 * 1024;
const TOP_PIDS_LIMIT = 10;

async function defaultExec(file, args) {
    const { stdout } = await execFileAsync(file, args, {
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: EXEC_MAX_BUFFER,
        windowsHide: true,
    });
    return stdout;
}

function parseNum(raw) {
    if (typeof raw !== 'string')
        return null;
    const text = raw.trim();
    if (!text || /^\[?(?:n\/a|not supported|insufficient permissions)\]?$/i.test(text))
        return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
}

/**
 * Parse `nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,power.draw,temperature.gpu --format=csv,noheader,nounits`.
 * Lines without a numeric index or fewer than 5 columns (blank lines, error prose) are ignored.
 */
export function parseNvidiaGpuCsv(text) {
    if (typeof text !== 'string' || !text.trim())
        return [];
    const out = [];
    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        const parts = trimmed.split(',').map(p => p.trim());
        if (parts.length < 5)
            continue;
        const index = parseNum(parts[0]);
        if (index === null)
            continue;
        out.push({
            index,
            name: parts[1] ?? '',
            utilPercent: parseNum(parts[2]),
            memoryUsedMiB: parseNum(parts[3]),
            memoryTotalMiB: parseNum(parts[4]),
            powerWatts: parseNum(parts[5]),
            tempC: parseNum(parts[6]),
        });
    }
    return out;
}

/**
 * Parse `nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader,nounits`.
 * Non-process lines (headers, empty lines, "[No running processes]") are ignored.
 */
export function parseNvidiaAppsCsv(text) {
    if (typeof text !== 'string' || !text.trim())
        return [];
    const out = [];
    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        const parts = trimmed.split(',').map(p => p.trim());
        if (parts.length < 2)
            continue;
        const pid = parseNum(parts[0]);
        if (pid === null)
            continue;
        out.push({
            pid,
            name: parts[1] ?? '',
            memoryUsedMiB: parseNum(parts[2]),
        });
    }
    return out;
}

/**
 * Parse `ps -Ao pid=,pcpu=,pmem=,comm=` output into top processes sorted by CPU then memory.
 * Header lines or malformed rows are ignored cleanly.
 */
export function parsePsOutput(text, { limit = TOP_PIDS_LIMIT } = {}) {
    if (typeof text !== 'string' || !text.trim())
        return [];
    const rows = [];
    for (const line of text.split(/\r?\n/)) {
        const m = /^\s*(\d+)\s+([0-9]+(?:\.[0-9]+)?)\s+([0-9]+(?:\.[0-9]+)?)\s+(.+?)\s*$/.exec(line);
        if (!m)
            continue;
        const pid = Number(m[1]);
        const cpuPercent = Number(m[2]);
        const memPercent = Number(m[3]);
        if (!Number.isFinite(pid) || !Number.isFinite(cpuPercent) || !Number.isFinite(memPercent))
            continue;
        rows.push({ pid, cpuPercent, memPercent, command: m[4].trim() });
    }
    rows.sort((a, b) => b.cpuPercent - a.cpuPercent || b.memPercent - a.memPercent || a.pid - b.pid);
    return Number.isFinite(limit) && limit >= 0 ? rows.slice(0, limit) : rows;
}

let cached = null; // { exec, at, value }
let inflight = null; // { exec, promise }

/** Clear the module-level telemetry snapshot cache. */
export function resetHostTelemetryCache() {
    cached = null;
}

async function runProbe(exec, file, args) {
    try {
        const out = await exec(file, args);
        return typeof out === 'string' ? out : '';
    }
    catch {
        return '';
    }
}

async function gatherSnapshot(exec, now) {
    const cpus = os.cpus();
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const loadAvg = os.loadavg().map(v => Math.round(v * 100) / 100);

    const [gpuCsv, appsCsv, psText] = await Promise.all([
        runProbe(exec, 'nvidia-smi', [
            '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,power.draw,temperature.gpu',
            '--format=csv,noheader,nounits',
        ]),
        runProbe(exec, 'nvidia-smi', [
            '--query-compute-apps=pid,process_name,used_memory',
            '--format=csv,noheader,nounits',
        ]),
        runProbe(exec, 'ps', ['-Ao', 'pid=,pcpu=,pmem=,comm=']),
    ]);

    return {
        collectedAt: new Date(now()).toISOString(),
        cpu: {
            cores: cpus.length,
            model: cpus[0]?.model ?? null,
            loadAvg,
        },
        memory: {
            totalBytes,
            freeBytes,
            usedBytes,
        },
        gpus: parseNvidiaGpuCsv(gpuCsv),
        gpuPids: parseNvidiaAppsCsv(appsCsv),
        topPids: parsePsOutput(psText),
    };
}

/**
 * Collect a cached snapshot of host CPU, memory, NVIDIA GPU/VRAM/PIDs, and top processes.
 * Concurrent calls share a single in-flight probe (single-flight coalescing), and snapshots
 * are cached for `ttlMs` (default 60 s).
 */
export function collectHostTelemetry({ ttlMs = DEFAULT_TTL_MS, exec = defaultExec, now = Date.now, force = false } = {}) {
    const ts = now();
    if (!force && cached && cached.exec === exec && ts - cached.at < ttlMs)
        return Promise.resolve(cached.value);
    if (!force && inflight && inflight.exec === exec)
        return inflight.promise;
    const promise = gatherSnapshot(exec, now).then(value => {
        cached = { exec, at: now(), value };
        return value;
    }).finally(() => {
        if (inflight?.promise === promise)
            inflight = null;
    });
    inflight = { exec, promise };
    return promise;
}

const DEFAULT_STUCK_MS = 10 * 60_000;
const DEFAULT_MAX_IDLE_UTIL_PERCENT = 2;
const DEFAULT_MIN_MEMORY_MIB = 512;

function toEpochMs(value) {
    if (typeof value === 'number')
        return Number.isFinite(value) ? value : null;
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value === 'string' && value.trim()) {
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : null;
    }
    return null;
}

function normalizeLeaseList(leases) {
    if (Array.isArray(leases))
        return leases;
    if (leases && typeof leases === 'object' && Array.isArray(leases.active))
        return leases.active;
    return [];
}

/**
 * Pure detector that cross-references a telemetry snapshot against active GPU leases
 * (and optional `snapshot.gpuApps` / `snapshot.gpuPids` entries holding significant VRAM)
 * to flag idle/stuck GPU jobs. Never throws on empty or missing arrays.
 */
export function detectStuckGpuJobs(snapshot, leases, opts = {}) {
    const gpus = Array.isArray(snapshot?.gpus) ? snapshot.gpus : [];
    if (gpus.length === 0)
        return [];

    const nowMs = Number.isFinite(opts?.nowMs)
        ? opts.nowMs
        : (toEpochMs(snapshot?.collectedAt) ?? Date.now());
    const stuckMs = Number.isFinite(opts?.stuckMs) && opts.stuckMs >= 0
        ? opts.stuckMs
        : DEFAULT_STUCK_MS;
    const maxIdleUtilPercent = Number.isFinite(opts?.maxIdleUtilPercent) && opts.maxIdleUtilPercent >= 0
        ? opts.maxIdleUtilPercent
        : DEFAULT_MAX_IDLE_UTIL_PERCENT;
    const minMemoryMiB = Number.isFinite(opts?.minMemoryMiB) && opts.minMemoryMiB >= 0
        ? opts.minMemoryMiB
        : DEFAULT_MIN_MEMORY_MIB;

    const gpuByIndex = new Map();
    for (const gpu of gpus) {
        if (gpu && typeof gpu.index === 'number' && Number.isFinite(gpu.index))
            gpuByIndex.set(gpu.index, gpu);
    }

    const stuck = [];
    const leasedIndices = new Set();

    for (const lease of normalizeLeaseList(leases)) {
        if (!lease || typeof lease.gpuIndex !== 'number' || !Number.isFinite(lease.gpuIndex))
            continue;
        const expiresAtMs = toEpochMs(lease.expiresAt);
        if (expiresAtMs !== null && nowMs >= expiresAtMs)
            continue;

        leasedIndices.add(lease.gpuIndex);
        const gpu = gpuByIndex.get(lease.gpuIndex);
        if (!gpu)
            continue;
        if (typeof gpu.utilPercent !== 'number' || !Number.isFinite(gpu.utilPercent))
            continue;
        if (gpu.utilPercent > maxIdleUtilPercent)
            continue;

        const anchorMs = toEpochMs(lease.lastActiveAt) ?? toEpochMs(lease.acquiredAt);
        if (anchorMs === null)
            continue;
        const idleMs = nowMs - anchorMs;
        if (idleMs <= stuckMs)
            continue;

        stuck.push({
            gpuIndex: gpu.index,
            owner: lease.owner ?? null,
            jobId: lease.jobId ?? null,
            utilPercent: gpu.utilPercent,
            memoryUsedMiB: gpu.memoryUsedMiB ?? null,
            idleMs,
            reason: 'zero_util_stuck_lease',
        });
    }

    const apps = Array.isArray(snapshot?.gpuApps)
        ? snapshot.gpuApps
        : (Array.isArray(snapshot?.gpuPids) ? snapshot.gpuPids : []);

    for (const app of apps) {
        if (!app || typeof app.memoryUsedMiB !== 'number' || !Number.isFinite(app.memoryUsedMiB))
            continue;
        if (app.memoryUsedMiB < minMemoryMiB)
            continue;

        let targetGpu = null;
        if (typeof app.gpuIndex === 'number' && Number.isFinite(app.gpuIndex))
            targetGpu = gpuByIndex.get(app.gpuIndex) ?? null;
        else if (gpus.length === 1)
            targetGpu = gpus[0];

        if (!targetGpu || leasedIndices.has(targetGpu.index))
            continue;
        if (typeof targetGpu.utilPercent !== 'number' || !Number.isFinite(targetGpu.utilPercent))
            continue;
        if (targetGpu.utilPercent > maxIdleUtilPercent)
            continue;

        stuck.push({
            gpuIndex: targetGpu.index,
            owner: null,
            jobId: null,
            pid: app.pid ?? null,
            processName: app.name ?? null,
            utilPercent: targetGpu.utilPercent,
            memoryUsedMiB: app.memoryUsedMiB,
            idleMs: null,
            reason: 'unleased_idle_vram',
        });
    }

    stuck.sort((a, b) => a.gpuIndex - b.gpuIndex);
    return stuck;
}

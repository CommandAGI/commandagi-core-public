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

#!/usr/bin/env node
/**
 * `commandagi hardware` — honest local hardware discovery and bench bringup verification.
 *
 * Wraps existing zero-dependency host primitives:
 *   - `./drivers/busy-guard.mjs`     exclusive device-path & TCP port holder checks
 *   - `./drivers/telemetry-bus.mjs`  isolated worker_threads high-rate telemetry soak & watchdog
 *   - `./drivers/arming.mjs`         400 ms deadman-halt latch verification
 *
 * Never fabricates devices or telemetry: missing serial devices, absent `nvidia-smi`,
 * or unavailable procfs checks are reported honestly.
 *
 * Zero external dependencies; pure Node ESM.
 */
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
    createArming,
    DEFAULT_DEADMAN_MS,
    MAX_DEADMAN_MS,
} from './drivers/arming.mjs';
import {
    checkDevicePathBusy,
    checkTcpPortBusy,
} from './drivers/busy-guard.mjs';
import {
    createIsolatedTelemetryWorker,
    DEFAULT_POLL_HZ,
    DEFAULT_PUBLISH_HZ,
    DEFAULT_STALL_MS,
    MAX_POLL_HZ,
} from './drivers/telemetry-bus.mjs';

const execFileAsync = promisify(execFile);

const SERIAL_ENTRY_RE = /^(?:tty\.|cu\.|ttyUSB|ttyACM)/;
const NVIDIA_SMI_ARGS = [
    '--query-gpu=index,name,memory.total,memory.used,utilization.gpu',
    '--format=csv,noheader,nounits',
];
const DEFAULT_BENCH_DURATION_MS = 250;
const EXEC_TIMEOUT_MS = 3000;

export const HARDWARE_USAGE = `commandagi hardware probe [--port <port>]... [--device <path>]... [--dev-dir <path>] [--json]
                                                 honestly discover attached serial devices, GPUs, and busy-guard conflicts
commandagi hardware bench --driver <id> [--rate <hz>] [--publish-hz <hz>] [--duration-ms <ms>] [--deadman-ms <ms>] [--stall-ms <ms>] [--json]
                                                 run isolated telemetry worker soak and deadman-halt latch verification`;

const BOOLEAN_FLAGS = new Set(['json', 'help']);
const VALUED_FLAGS = new Set(['driver', 'rate', 'publish-hz', 'duration-ms', 'deadman-ms', 'stall-ms', 'dev-dir', 'port', 'device']);
const REPEATABLE_FLAGS = new Set(['port', 'device']);

function usageError(message, code = 'usage_error') {
    return Object.assign(new Error(message), { exitCode: 2, code });
}

function defaultWrite(text) {
    process.stdout.write(text);
}

function defaultSetExitCode(code) {
    process.exitCode = code;
}

function defaultExec(cmd, args) {
    return execFileAsync(cmd, args, {
        timeout: EXEC_TIMEOUT_MS,
        windowsHide: true,
        encoding: 'utf8',
    });
}

function parseOptionalNumber(raw) {
    if (raw === undefined || raw === null)
        return null;
    const text = String(raw).trim();
    if (!text || text.toUpperCase() === '[N/A]' || text.toUpperCase() === 'N/A')
        return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
}

function parseNvidiaSmiOutput(stdout) {
    const gpus = [];
    for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line)
            continue;
        const fields = line.split(',').map(part => part.trim());
        if (fields.length < 2)
            continue;
        const index = Number(fields[0]);
        if (!Number.isInteger(index) || index < 0)
            continue;
        gpus.push({
            index,
            name: fields[1],
            memoryTotalMiB: parseOptionalNumber(fields[2]),
            memoryUsedMiB: parseOptionalNumber(fields[3]),
            utilPercent: parseOptionalNumber(fields[4]),
        });
    }
    return gpus;
}

function sleep(ms) {
    return new Promise(resolve => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
}

function round2(value) {
    return Number.isFinite(value) ? Number(value.toFixed(2)) : 0;
}

function validatePositiveHz(value, fallback, name) {
    if (value === undefined)
        return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0)
        throw usageError(`${name} must be a positive finite number (got ${JSON.stringify(value)})`);
    return Math.min(MAX_POLL_HZ, n);
}

function validatePositiveMs(value, fallback, name) {
    if (value === undefined)
        return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0)
        throw usageError(`${name} must be a positive finite number (got ${JSON.stringify(value)})`);
    return n;
}

function validateNonNegativeMs(value, fallback, name) {
    if (value === undefined)
        return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0)
        throw usageError(`${name} must be a non-negative finite number (got ${JSON.stringify(value)})`);
    return n;
}

function parsePortList(ports) {
    if (ports === undefined || ports === null)
        return [];
    const list = Array.isArray(ports) ? ports : [ports];
    const out = [];
    const seen = new Set();
    for (const raw of list) {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 65535)
            throw usageError(`port must be an integer between 1 and 65535 (got ${JSON.stringify(raw)})`);
        if (!seen.has(n)) {
            seen.add(n);
            out.push(n);
        }
    }
    return out;
}

function parseCliArgs(argv = []) {
    const positionals = [];
    const flags = {};
    let endOfFlags = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = String(argv[i]);
        if (endOfFlags || !arg.startsWith('-') || arg === '-') {
            positionals.push(arg);
            continue;
        }
        if (arg === '--') {
            endOfFlags = true;
            continue;
        }
        if (arg === '-h') {
            flags.help = true;
            continue;
        }
        if (!arg.startsWith('--'))
            throw usageError(`unknown option: ${arg}\n${HARDWARE_USAGE}`);
        const eq = arg.indexOf('=');
        const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
        const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
        if (BOOLEAN_FLAGS.has(name)) {
            flags[name] = inlineVal === undefined ? true : inlineVal !== 'false' && inlineVal !== '0';
            continue;
        }
        if (VALUED_FLAGS.has(name)) {
            let val;
            if (inlineVal !== undefined)
                val = inlineVal;
            else if (i + 1 < argv.length)
                val = String(argv[++i]);
            else
                throw usageError(`option --${name} requires a value\n${HARDWARE_USAGE}`);
            if (REPEATABLE_FLAGS.has(name)) {
                if (!Array.isArray(flags[name]))
                    flags[name] = [];
                flags[name].push(val);
            }
            else {
                flags[name] = val;
            }
            continue;
        }
        throw usageError(`unknown option: --${name}\n${HARDWARE_USAGE}`);
    }
    return { positionals, flags };
}

function parseNumberFlag(raw, name, { min = 0, strictMin = false, integer = false } = {}) {
    if (raw === undefined)
        return undefined;
    const trimmed = String(raw).trim();
    if (!trimmed)
        throw usageError(`option --${name} must be a number`);
    const n = Number(trimmed);
    const tooSmall = strictMin ? n <= min : n < min;
    if (!Number.isFinite(n) || tooSmall || (integer && !Number.isInteger(n))) {
        const cmp = strictMin ? `> ${min}` : `>= ${min}`;
        const kind = integer ? 'integer' : 'finite number';
        throw usageError(`option --${name} must be an ${kind} ${cmp} (got ${JSON.stringify(raw)})`);
    }
    return n;
}

/**
 * Honestly probe hardware interfaces attached to this machine.
 *
 * Inspects:
 *   - Serial devices in `devDir` (default `/dev`) matching `tty.*`, `cu.*`, `ttyUSB*`, `ttyACM*`
 *   - Optional NVIDIA GPUs via `nvidia-smi`
 *   - `busy-guard` exclusive holder checks for specified TCP `ports`, `devicePaths`,
 *     and discovered serial device paths
 *
 * Accepts injectable `readdir`, `exec`, `checkDeviceBusy`, and `checkPortBusy` for
 * deterministic unit tests. Never fabricates fake devices.
 */
export async function probeHardwareInterfaces(opts = {}) {
    const {
        devDir = '/dev',
        readdir = readdirSync,
        exec = defaultExec,
        ports = [],
        devicePaths = [],
        checkDeviceBusy = checkDevicePathBusy,
        checkPortBusy = checkTcpPortBusy,
        procRoot,
        procNetTcp,
        selfPid,
        platform = process.platform,
        arch = process.arch,
        now = Date.now,
    } = opts;

    const validatedPorts = parsePortList(ports);
    const explicitDevicePaths = Array.isArray(devicePaths)
        ? devicePaths.filter(p => typeof p === 'string' && p.trim().length > 0).map(p => p.trim())
        : [];
    const deviceGuardOpts = {
        ...(procRoot !== undefined ? { procRoot } : {}),
        ...(selfPid !== undefined ? { selfPid } : {}),
    };
    const portGuardOpts = {
        ...(procNetTcp !== undefined ? { procNetTcp } : {}),
    };

    let serialNames = [];
    let serialProbe = { available: true };
    try {
        const entries = await readdir(devDir);
        const unique = new Set();
        for (const entry of Array.isArray(entries) ? entries : []) {
            const name = typeof entry === 'string' ? entry : entry?.name;
            if (typeof name === 'string' && SERIAL_ENTRY_RE.test(name))
                unique.add(name);
        }
        serialNames = Array.from(unique).sort();
    }
    catch (err) {
        serialProbe = {
            available: false,
            error: err?.message ? String(err.message) : String(err),
        };
    }

    const serial = [];
    const deviceBusyByPath = new Map();
    for (const name of serialNames) {
        const devicePath = path.posix.join(devDir, name);
        const guard = checkDeviceBusy(devicePath, deviceGuardOpts) ?? { busy: false };
        const busy = Boolean(guard.busy);
        const record = {
            path: devicePath,
            name,
            transport: 'serial',
            busy,
            ...(busy && guard.pid !== undefined ? { pid: guard.pid } : {}),
            ...(busy && guard.comm ? { comm: guard.comm } : {}),
            ...(busy && Array.isArray(guard.holders) ? { holders: guard.holders } : {}),
        };
        serial.push(record);
        if (busy)
            deviceBusyByPath.set(devicePath, record);
    }

    const explicitDeviceChecks = [];
    for (const devicePath of explicitDevicePaths) {
        const existing = deviceBusyByPath.get(devicePath);
        if (existing) {
            explicitDeviceChecks.push(existing);
            continue;
        }
        const guard = checkDeviceBusy(devicePath, deviceGuardOpts) ?? { busy: false };
        const busy = Boolean(guard.busy);
        const record = {
            path: devicePath,
            busy,
            ...(busy && guard.pid !== undefined ? { pid: guard.pid } : {}),
            ...(busy && guard.comm ? { comm: guard.comm } : {}),
            ...(busy && Array.isArray(guard.holders) ? { holders: guard.holders } : {}),
        };
        explicitDeviceChecks.push(record);
        deviceBusyByPath.set(devicePath, record);
    }

    const busyDevices = [];
    const seenBusyPaths = new Set();
    for (const item of explicitDeviceChecks) {
        if (!seenBusyPaths.has(item.path)) {
            seenBusyPaths.add(item.path);
            busyDevices.push(item);
        }
    }
    for (const [devicePath, item] of deviceBusyByPath) {
        if (item.busy && !seenBusyPaths.has(devicePath)) {
            seenBusyPaths.add(devicePath);
            busyDevices.push(item);
        }
    }

    const portChecks = validatedPorts.map(port => {
        const guard = checkPortBusy(port, portGuardOpts) ?? { busy: false };
        const busy = Boolean(guard.busy);
        return {
            port,
            busy,
            ...(busy && guard.count !== undefined ? { count: guard.count } : {}),
            ...(busy && Array.isArray(guard.connections) ? { connections: guard.connections } : {}),
        };
    });

    let gpus = [];
    let gpuProbe = { available: true };
    try {
        const res = await exec('nvidia-smi', NVIDIA_SMI_ARGS);
        const stdout = typeof res === 'string' ? res : (res?.stdout ?? '');
        gpus = parseNvidiaSmiOutput(stdout);
    }
    catch (err) {
        const isEnoent = err?.code === 'ENOENT' || /\bENOENT\b/.test(String(err?.message ?? ''));
        if (platform === 'darwin' && arch === 'arm64' && isEnoent) {
            gpuProbe = {
                available: true,
                backend: 'metal',
                note: 'Apple Silicon unified GPU (Metal)',
            };
        }
        else {
            gpuProbe = {
                available: false,
                error: err?.message ? String(err.message) : String(err),
            };
        }
    }

    const busyDeviceCount = busyDevices.filter(d => d.busy).length;
    const busyPortCount = portChecks.filter(p => p.busy).length;

    return {
        ok: true,
        platform,
        arch,
        devDir,
        serial,
        serialProbe,
        gpus,
        gpuProbe,
        busy: {
            devices: busyDevices,
            ports: portChecks,
            hasConflict: busyDeviceCount > 0 || busyPortCount > 0,
        },
        counts: {
            serial: serial.length,
            gpus: gpus.length,
            busyDevices: busyDeviceCount,
            busyPorts: busyPortCount,
        },
        probedAt: new Date(now()).toISOString(),
    };
}

/**
 * Run a real bench bringup verification for `driver`:
 *   1. Dedicated `worker_threads` high-rate telemetry soak (`createIsolatedTelemetryWorker`)
 *      measuring actual received frames, dropped frames, rolling rateHz, and stall watchdog behavior.
 *   2. Real `arming.mjs` deadman-halt verification confirming the gate starts disarmed,
 *      allows actions while live, halts and freezes the release posture on timeout while
 *      remaining armed, and refuses subsequent actions until heartbeat resumes or disarms.
 *
 * Always terminates the worker thread and closes the arming gate in `finally`.
 */
export async function runHardwareBench(params = {}, opts = {}) {
    const driver = typeof params.driver === 'string' ? params.driver.trim() : '';
    if (!driver)
        throw usageError('driver must be a non-empty string');

    const pollHz = validatePositiveHz(params.pollHz, DEFAULT_POLL_HZ, 'pollHz');
    const publishHz = validatePositiveHz(params.publishHz, DEFAULT_PUBLISH_HZ, 'publishHz');
    const durationMs = validatePositiveMs(params.durationMs, DEFAULT_BENCH_DURATION_MS, 'durationMs');
    const requestedDeadmanMs = validatePositiveMs(params.deadmanMs, DEFAULT_DEADMAN_MS, 'deadmanMs');
    const effectiveDeadmanMs = Math.min(MAX_DEADMAN_MS, requestedDeadmanMs);
    const stallMs = validateNonNegativeMs(params.stallMs, DEFAULT_STALL_MS, 'stallMs');

    const workerErrors = [];
    const topic = `bench/${driver}`;
    const startedAtMs = Date.now();
    const worker = createIsolatedTelemetryWorker({
        topic,
        pollHz,
        publishHz,
        capacity: opts.capacity,
        stallMs,
        pollFn: opts.pollFn,
        onError: err => workerErrors.push(err?.message ? String(err.message) : String(err)),
    });

    let liveHealth;
    let finalStats;
    let busStats;
    let watchdog;
    try {
        await sleep(durationMs);
        liveHealth = worker.health();
        finalStats = await worker.stop();
        busStats = worker.bus.stats();
        const referenceTs = busStats.lastFrameAt ?? Date.now();
        const effectiveStallMs = worker.bus.stallMs;
        const boundaryHealth = worker.bus.health(referenceTs + effectiveStallMs);
        const stalledHealth = worker.bus.health(referenceTs + effectiveStallMs + 1);
        const boundaryHealthy = busStats.receivedFrames > 0 && boundaryHealth.healthy && !boundaryHealth.stalled;
        const stalledAfterTimeout = stalledHealth.stalled && !stalledHealth.healthy;
        watchdog = {
            ok: boundaryHealthy && stalledAfterTimeout,
            boundaryHealthy,
            stalledAfterTimeout,
            silenceAtStallMs: stalledHealth.silenceMs,
        };
    }
    finally {
        if (!finalStats)
            finalStats = await worker.stop();
    }

    const elapsedMs = Math.max(1, Date.now() - startedAtMs);
    const receivedFrames = busStats.receivedFrames;
    const droppedInBus = busStats.droppedFrames;
    const droppedInWorker = finalStats.droppedInWorker;
    const droppedFrames = droppedInBus + droppedInWorker;
    const busRateHz = (receivedFrames * 1000) / elapsedMs;
    const telemetryOk = receivedFrames > 0
        && finalStats.polls > 0
        && Boolean(liveHealth?.healthy)
        && !liveHealth?.stalled
        && watchdog.ok
        && finalStats.terminated
        && workerErrors.length === 0;

    const telemetry = {
        ok: telemetryOk,
        pollHz: finalStats.pollHz,
        publishHz: finalStats.publishHz,
        durationMs,
        elapsedMs,
        polls: finalStats.polls,
        snapshotsPublished: finalStats.snapshotsPublished,
        snapshotsReceived: finalStats.snapshotsReceived,
        receivedFrames,
        droppedFrames,
        droppedInBus,
        droppedInWorker,
        rateHz: round2(finalStats.workerRateHz),
        busRateHz: round2(busRateHz),
        stallMs: worker.bus.stallMs,
        healthyDuringRun: Boolean(liveHealth?.healthy),
        stalledDuringRun: Boolean(liveHealth?.stalled),
        watchdog,
        workerTerminated: finalStats.terminated,
        errors: workerErrors,
    };

    const unitKey = opts.unitKey ?? `bench:${driver}`;
    const records = [];
    let timeoutEvent = null;
    let timeoutAtMs = null;
    let resolveTimeout;
    const timeoutPromise = new Promise(resolve => {
        resolveTimeout = resolve;
    });
    const gate = createArming({
        unitKey,
        label: driver,
        deadman: true,
        deadmanMs: effectiveDeadmanMs,
        minGapMs: 0,
        perMinute: 1000,
        onRecord: rec => records.push(rec),
        onDeadmanTimeout: ev => {
            timeoutAtMs = Date.now();
            timeoutEvent = ev;
            resolveTimeout?.(ev);
        },
    });

    let deadman;
    try {
        const startsDisarmed = !gate.armed;
        gate.arm({
            verb: 'arm',
            confirmed: true,
            confirmedUnitKey: unitKey,
            by: 'hardware-bench',
        });
        const releasePose = { mode: 'hold', driver, joints: [0, 0, 0] };
        const hbStartedMs = Date.now();
        gate.heartbeat({ deadman: true, releasePose });

        let allowedWhileLive = false;
        try {
            allowedWhileLive = Boolean(await gate.act(async () => true));
        }
        catch {
            allowedWhileLive = false;
        }

        let capTimer = null;
        try {
            await Promise.race([
                timeoutPromise,
                new Promise(resolve => {
                    capTimer = setTimeout(resolve, effectiveDeadmanMs + 400);
                    capTimer.unref?.();
                }),
            ]);
        }
        finally {
            if (capTimer !== null)
                clearTimeout(capTimer);
        }

        const timedOut = timeoutEvent !== null;
        const elapsedToHaltMs = timeoutAtMs !== null ? Math.max(0, timeoutAtMs - hbStartedMs) : null;
        const remainedArmed = gate.armed === true;
        const deadmanLiveAfterTimeout = gate.deadmanLive === false;
        const statusAfterTimeout = gate.status;
        const latched = gate.latchedPose;
        const poseLatched = latched !== null && latched.mode === 'hold' && latched.driver === driver;
        const poseFrozen = latched !== null && Object.isFrozen(latched) && Object.isFrozen(latched.joints);

        let refusedAfterHalt = false;
        try {
            await gate.act(async () => true);
        }
        catch (err) {
            refusedAfterHalt = Boolean(err?.safety && err?.deadman === false);
        }

        gate.disarm('bench complete');
        const disarmedCleanly = !gate.armed;

        const deadmanOk = startsDisarmed
            && allowedWhileLive
            && timedOut
            && remainedArmed
            && deadmanLiveAfterTimeout
            && statusAfterTimeout === 'armed · deadman halt'
            && poseLatched
            && poseFrozen
            && refusedAfterHalt
            && disarmedCleanly;

        deadman = {
            ok: deadmanOk,
            unitKey,
            deadmanMs: effectiveDeadmanMs,
            elapsedToHaltMs,
            startsDisarmed,
            allowedWhileLive,
            timedOut,
            remainedArmed,
            deadmanLiveAfterTimeout,
            statusAfterTimeout,
            poseLatched,
            poseFrozen,
            refusedAfterHalt,
            disarmedCleanly,
            latchedPose: latched ? { ...latched, joints: [...latched.joints] } : null,
            recordCount: records.length,
        };
    }
    finally {
        gate.close();
    }

    return {
        ok: telemetry.ok && deadman.ok,
        driver,
        level: 'bench',
        telemetry,
        deadman,
        checkedAt: new Date().toISOString(),
    };
}

function formatHumanProbe(report) {
    const lines = [
        `Hardware probe (${report.platform}/${report.arch}) — ${report.devDir}`,
    ];
    if (!report.serialProbe.available) {
        lines.push(`  serial: unavailable (${report.serialProbe.error})`);
    }
    else if (report.serial.length === 0) {
        lines.push('  serial: none detected');
    }
    else {
        lines.push(`  serial (${report.serial.length}):`);
        for (const dev of report.serial) {
            const busyTag = dev.busy
                ? ` [BUSY${dev.pid !== undefined ? ` pid=${dev.pid}` : ''}${dev.comm ? ` comm=${dev.comm}` : ''}]`
                : ' [free]';
            lines.push(`    ${dev.path}${busyTag}`);
        }
    }

    if (!report.gpuProbe.available) {
        lines.push(`  gpus: unavailable (${report.gpuProbe.error})`);
    }
    else if (report.gpus.length === 0) {
        lines.push(report.gpuProbe.note ? `  gpus: ${report.gpuProbe.note}` : '  gpus: none detected');
    }
    else {
        lines.push(`  gpus (${report.gpus.length}):`);
        for (const gpu of report.gpus) {
            const mem = gpu.memoryTotalMiB !== null ? `${gpu.memoryUsedMiB ?? 0}/${gpu.memoryTotalMiB} MiB` : 'n/a';
            const util = gpu.utilPercent !== null ? `${gpu.utilPercent}%` : 'n/a';
            lines.push(`    gpu ${gpu.index}: ${gpu.name} (util=${util}, mem=${mem})`);
        }
    }

    if (report.busy.devices.length > 0 || report.busy.ports.length > 0) {
        lines.push(`  busy-guard: ${report.busy.hasConflict ? 'CONFLICT' : 'clear'}`);
        for (const dev of report.busy.devices) {
            const state = dev.busy ? `BUSY${dev.pid !== undefined ? ` pid=${dev.pid}` : ''}` : 'free';
            lines.push(`    device ${dev.path}: ${state}`);
        }
        for (const port of report.busy.ports) {
            const state = port.busy ? `BUSY (${port.count ?? 1} established)` : 'free';
            lines.push(`    port ${port.port}: ${state}`);
        }
    }

    return lines.join('\n') + '\n';
}

function formatHumanBench(report) {
    const t = report.telemetry;
    const d = report.deadman;
    const status = report.ok ? 'PASS' : 'FAIL';
    const lines = [
        `Hardware bench [${status}] driver=${report.driver} level=${report.level}`,
        `  telemetry [${t.ok ? 'ok' : 'fail'}]: polls=${t.polls} received=${t.receivedFrames} dropped=${t.droppedFrames} (worker=${t.droppedInWorker}, bus=${t.droppedInBus}) rate=${t.rateHz} Hz watchdog=${t.watchdog.ok ? 'ok' : 'fail'} terminated=${t.workerTerminated}`,
        `  deadman   [${d.ok ? 'ok' : 'fail'}]: limit=${d.deadmanMs}ms halt=${d.elapsedToHaltMs ?? 'n/a'}ms status=${JSON.stringify(d.statusAfterTimeout)} poseLatched=${d.poseLatched} poseFrozen=${d.poseFrozen} refusedAfterHalt=${d.refusedAfterHalt}`,
    ];
    if (t.errors.length > 0)
        lines.push(`  errors: ${t.errors.join('; ')}`);
    return lines.join('\n') + '\n';
}

function emit(write, asJson, payload, formatHuman) {
    if (asJson)
        write(`${JSON.stringify(payload, null, 2)}\n`);
    else
        write(formatHuman(payload));
    return payload;
}

/**
 * `commandagi hardware` CLI handler.
 *
 * Supports:
 *   - `probe [--port <port>]... [--device <path>]... [--dev-dir <path>] [--json]`
 *   - `bench --driver <id> [--rate <hz>] [--publish-hz <hz>] [--duration-ms <ms>] [--deadman-ms <ms>] [--stall-ms <ms>] [--json]`
 */
export async function hardwareCli(argv = [], opts = {}) {
    const {
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        probe = probeHardwareInterfaces,
        runBench = runHardwareBench,
        readdir,
        exec,
        checkDeviceBusy,
        checkPortBusy,
        procRoot,
        procNetTcp,
        selfPid,
        now,
        pollFn,
    } = opts;

    const { positionals, flags } = parseCliArgs(argv);
    const asJson = Boolean(flags.json);
    const sub = positionals[0] ?? 'probe';

    if (flags.help || sub === 'help') {
        const out = { ok: true, usage: HARDWARE_USAGE };
        return emit(write, asJson, out, () => `${HARDWARE_USAGE}\n`);
    }

    switch (sub) {
        case 'probe': {
            if (positionals.length > 1)
                throw usageError(`unexpected argument "${positionals[1]}"\n${HARDWARE_USAGE}`);
            if (flags.driver !== undefined)
                throw usageError(`--driver only applies to "hardware bench", not "hardware probe"\n${HARDWARE_USAGE}`);
            const ports = Array.isArray(flags.port)
                ? flags.port.map(raw => parseNumberFlag(raw, 'port', { min: 1, integer: true }))
                : [];
            for (const p of ports) {
                if (p > 65535)
                    throw usageError(`option --port must be between 1 and 65535 (got ${p})`);
            }
            const report = await probe({
                ...(flags['dev-dir'] !== undefined ? { devDir: flags['dev-dir'] } : {}),
                ...(readdir !== undefined ? { readdir } : {}),
                ...(exec !== undefined ? { exec } : {}),
                ...(checkDeviceBusy !== undefined ? { checkDeviceBusy } : {}),
                ...(checkPortBusy !== undefined ? { checkPortBusy } : {}),
                ...(procRoot !== undefined ? { procRoot } : {}),
                ...(procNetTcp !== undefined ? { procNetTcp } : {}),
                ...(selfPid !== undefined ? { selfPid } : {}),
                ...(now !== undefined ? { now } : {}),
                ports,
                devicePaths: Array.isArray(flags.device) ? flags.device : [],
            });
            return emit(write, asJson, report, formatHumanProbe);
        }

        case 'bench': {
            if (positionals.length > 1)
                throw usageError(`unexpected argument "${positionals[1]}"\n${HARDWARE_USAGE}`);
            const driver = typeof flags.driver === 'string' ? flags.driver.trim() : '';
            if (!driver)
                throw usageError(`hardware bench requires --driver <id>\n${HARDWARE_USAGE}`);
            const pollHz = parseNumberFlag(flags.rate, 'rate', { min: 0, strictMin: true });
            const publishHz = parseNumberFlag(flags['publish-hz'], 'publish-hz', { min: 0, strictMin: true });
            const durationMs = parseNumberFlag(flags['duration-ms'], 'duration-ms', { min: 0, strictMin: true });
            const deadmanMs = parseNumberFlag(flags['deadman-ms'], 'deadman-ms', { min: 0, strictMin: true });
            const stallMs = parseNumberFlag(flags['stall-ms'], 'stall-ms', { min: 0 });
            const report = await runBench(
                {
                    driver,
                    ...(pollHz !== undefined ? { pollHz } : {}),
                    ...(publishHz !== undefined ? { publishHz } : {}),
                    ...(durationMs !== undefined ? { durationMs } : {}),
                    ...(deadmanMs !== undefined ? { deadmanMs } : {}),
                    ...(stallMs !== undefined ? { stallMs } : {}),
                },
                {
                    ...(pollFn !== undefined ? { pollFn } : {}),
                },
            );
            if (!report.ok)
                setExitCode(1);
            return emit(write, asJson, report, formatHumanBench);
        }

        default:
            throw usageError(`unknown hardware command "${sub}" (expected: probe, bench)\n${HARDWARE_USAGE}`);
    }
}

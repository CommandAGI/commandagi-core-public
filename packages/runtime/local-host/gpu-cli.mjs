#!/usr/bin/env node
/**
 * `commandagi gpu` — JSON-first CLI for cooperative GPU leases and stuck-job inspection.
 * Zero external dependencies: wraps `./gpu-leases.mjs` and `./host-telemetry.mjs`.
 */
import os from 'node:os';
import path from 'node:path';
import {
    acquireGpuLease,
    gpuLeaseBoardPath,
    listGpuLeases,
    releaseGpuLease,
} from './gpu-leases.mjs';
import {
    collectHostTelemetry,
    detectStuckGpuJobs,
} from './host-telemetry.mjs';

export const GPU_USAGE = `commandagi gpu [ls] [--json] [--dir <path>]
                                                 list active and expired GPU leases
commandagi gpu acquire <gpuIndex> --owner <id> --job <id> [--purpose <text>] [--ttl <ms>] [--json] [--dir <path>]
                                                 acquire or renew a GPU lease (exit 2 on already_leased conflict)
commandagi gpu release <gpuIndex> [--owner <id>] [--job <id>] [--json] [--dir <path>]
                                                 release a GPU lease (exit 2 on not_owner conflict)
commandagi gpu stuck [--stuck-ms <ms>] [--max-util <pct>] [--strict] [--json] [--dir <path>]
                                                 inspect 0%-util stuck GPU jobs (exit 2 when --strict finds stuck jobs)`;

const BOOLEAN_FLAGS = new Set(['json', 'strict', 'help']);
const VALUED_FLAGS = new Set(['dir', 'owner', 'job', 'purpose', 'ttl', 'stuck-ms', 'max-util']);

function usageError(message) {
    return Object.assign(new Error(message), { exitCode: 2 });
}

function defaultUserDir() {
    return process.env.COMMANDAGI_USER_DIR ?? path.join(os.homedir(), '.commandagi');
}

function defaultWrite(text) {
    process.stdout.write(text);
}

function defaultSetExitCode(code) {
    process.exitCode = code;
}

function parseCliArgs(argv) {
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
            throw usageError(`unknown option: ${arg}\n${GPU_USAGE}`);
        const eq = arg.indexOf('=');
        const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
        const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
        if (BOOLEAN_FLAGS.has(name)) {
            flags[name] = inlineVal === undefined ? true : inlineVal !== 'false' && inlineVal !== '0';
            continue;
        }
        if (VALUED_FLAGS.has(name)) {
            if (inlineVal !== undefined)
                flags[name] = inlineVal;
            else if (i + 1 < argv.length)
                flags[name] = String(argv[++i]);
            else
                throw usageError(`option --${name} requires a value\n${GPU_USAGE}`);
            continue;
        }
        throw usageError(`unknown option: --${name}\n${GPU_USAGE}`);
    }
    return { positionals, flags };
}

function parseGpuIndex(raw) {
    if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim()))
        throw usageError(`gpuIndex must be a non-negative integer (got ${JSON.stringify(raw)})\n${GPU_USAGE}`);
    const idx = Number(raw.trim());
    if (!Number.isSafeInteger(idx) || idx < 0)
        throw usageError(`gpuIndex must be a non-negative integer (got ${JSON.stringify(raw)})\n${GPU_USAGE}`);
    return idx;
}

function parseNumberFlag(raw, name, { min = 0, strictMin = false } = {}) {
    if (raw === undefined)
        return undefined;
    const trimmed = String(raw).trim();
    if (!trimmed)
        throw usageError(`option --${name} must be a number`);
    const n = Number(trimmed);
    const tooSmall = strictMin ? n <= min : n < min;
    if (!Number.isFinite(n) || tooSmall) {
        const cmp = strictMin ? `> ${min}` : `>= ${min}`;
        throw usageError(`option --${name} must be a finite number ${cmp} (got ${JSON.stringify(raw)})`);
    }
    return n;
}

function formatDurationMs(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms))
        return 'n/a';
    const totalSec = Math.max(0, Math.round(ms / 1000));
    if (totalSec < 60)
        return `${totalSec}s`;
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return sec > 0 ? `${min}m${sec}s` : `${min}m`;
}

function formatLeaseLine(lease, state) {
    const job = lease.jobId != null ? ` job=${lease.jobId}` : '';
    const purpose = lease.purpose ? ` purpose=${JSON.stringify(lease.purpose)}` : '';
    return `  gpu ${lease.gpuIndex} [${state}] owner=${lease.owner}${job} expires=${lease.expiresAt}${purpose}`;
}

function formatHumanList(out) {
    const lines = [];
    if (out.active.length === 0 && out.expired.length === 0)
        return `No GPU leases in ${out.boardPath}.\n`;
    lines.push(`GPU leases (${out.active.length} active, ${out.expired.length} expired) — ${out.boardPath}`);
    for (const lease of out.active)
        lines.push(formatLeaseLine(lease, 'active'));
    for (const lease of out.expired)
        lines.push(formatLeaseLine(lease, 'expired'));
    return lines.join('\n') + '\n';
}

function formatHumanAcquire(out) {
    if (out.ok) {
        const verb = out.renewed ? 'Renewed' : 'Acquired';
        const job = out.lease.jobId != null ? ` job=${out.lease.jobId}` : '';
        return `${verb} GPU ${out.lease.gpuIndex} lease for owner=${out.lease.owner}${job} (expires ${out.lease.expiresAt}).\n`;
    }
    if (out.reason === 'already_leased' && out.holder) {
        const job = out.holder.jobId != null ? ` job=${out.holder.jobId}` : '';
        return `Conflict: GPU ${out.holder.gpuIndex} is already leased by owner=${out.holder.owner}${job} until ${out.holder.expiresAt}.\n`;
    }
    return `Failed to acquire GPU lease (${out.reason}): ${out.error ?? 'unknown error'}\n`;
}

function formatHumanRelease(out, gpuIndex) {
    if (out.ok) {
        if (!out.released)
            return `GPU ${gpuIndex} has no active lease.\n`;
        const suffix = out.expired ? ' (already expired)' : '';
        return `Released GPU ${gpuIndex} lease${suffix}.\n`;
    }
    if (out.reason === 'not_owner' && out.holder) {
        const job = out.holder.jobId != null ? ` job=${out.holder.jobId}` : '';
        return `Conflict: GPU ${gpuIndex} is held by owner=${out.holder.owner}${job}; cannot release.\n`;
    }
    return `Failed to release GPU ${gpuIndex} lease (${out.reason}): ${out.error ?? 'unknown error'}\n`;
}

function formatHumanStuck(out) {
    if (out.stuck.length === 0)
        return `No stuck GPU jobs (${out.gpuCount} GPU${out.gpuCount === 1 ? '' : 's'}, ${out.activeLeaseCount} active lease${out.activeLeaseCount === 1 ? '' : 's'}).\n`;
    const lines = [
        `Stuck GPU jobs detected: ${out.stuck.length} (${out.gpuCount} GPU${out.gpuCount === 1 ? '' : 's'}, ${out.activeLeaseCount} active lease${out.activeLeaseCount === 1 ? '' : 's'})`,
    ];
    for (const item of out.stuck) {
        const vram = item.memoryUsedMiB != null ? `${item.memoryUsedMiB} MiB` : 'n/a';
        const util = item.utilPercent != null ? `${item.utilPercent}%` : 'n/a';
        if (item.reason === 'unleased_idle_vram') {
            lines.push(`  gpu ${item.gpuIndex} [${item.reason}] pid=${item.pid ?? 'n/a'} proc=${item.processName ?? 'n/a'} util=${util} vram=${vram}`);
        }
        else {
            const job = item.jobId != null ? ` job=${item.jobId}` : '';
            lines.push(`  gpu ${item.gpuIndex} [${item.reason}] owner=${item.owner ?? 'n/a'}${job} util=${util} vram=${vram} idle=${formatDurationMs(item.idleMs)}`);
        }
    }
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
 * `commandagi gpu` CLI handler.
 *
 * Supports `ls`, `acquire`, `release`, and `stuck` with JSON-first output (`--json`),
 * custom lease board directory (`--dir`), and deterministic dependency injection via `opts`.
 */
export async function gpuCli(argv = [], opts = {}) {
    const {
        userDir = defaultUserDir(),
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        collectTelemetry = collectHostTelemetry,
        nowMs,
    } = opts;

    const { positionals, flags } = parseCliArgs(argv);
    const asJson = Boolean(flags.json);
    const sub = positionals[0] ?? 'ls';

    if (flags.help || sub === 'help') {
        const out = { ok: true, usage: GPU_USAGE };
        return emit(write, asJson, out, () => `${GPU_USAGE}\n`);
    }

    const dir = path.resolve(flags.dir ?? userDir);
    const nowOpt = nowMs !== undefined ? { nowMs } : {};

    switch (sub) {
        case 'ls': {
            if (positionals.length > 1)
                throw usageError(`unexpected argument "${positionals[1]}"\n${GPU_USAGE}`);
            const { active, expired } = listGpuLeases(dir, nowOpt);
            const out = {
                ok: true,
                dir,
                boardPath: gpuLeaseBoardPath(dir),
                active,
                expired,
            };
            return emit(write, asJson, out, formatHumanList);
        }

        case 'acquire': {
            if (positionals.length < 2)
                throw usageError(`gpu acquire requires <gpuIndex>\n${GPU_USAGE}`);
            if (positionals.length > 2)
                throw usageError(`unexpected argument "${positionals[2]}"\n${GPU_USAGE}`);
            const gpuIndex = parseGpuIndex(positionals[1]);
            const owner = flags.owner;
            const jobId = flags.job;
            if (typeof owner !== 'string' || !owner.trim())
                throw usageError(`gpu acquire requires --owner <id>\n${GPU_USAGE}`);
            if (typeof jobId !== 'string' || !jobId.trim())
                throw usageError(`gpu acquire requires --job <id>\n${GPU_USAGE}`);
            const ttlMs = parseNumberFlag(flags.ttl, 'ttl', { min: 0, strictMin: true });
            const res = acquireGpuLease(dir, {
                gpuIndex,
                owner,
                jobId,
                purpose: flags.purpose ?? '',
                ...(ttlMs !== undefined ? { ttlMs } : {}),
                ...nowOpt,
            });
            if (!res.ok)
                setExitCode(2);
            return emit(write, asJson, res, formatHumanAcquire);
        }

        case 'release': {
            if (positionals.length < 2)
                throw usageError(`gpu release requires <gpuIndex>\n${GPU_USAGE}`);
            if (positionals.length > 2)
                throw usageError(`unexpected argument "${positionals[2]}"\n${GPU_USAGE}`);
            const gpuIndex = parseGpuIndex(positionals[1]);
            const res = releaseGpuLease(dir, {
                gpuIndex,
                ...(flags.owner !== undefined ? { owner: flags.owner } : {}),
                ...(flags.job !== undefined ? { jobId: flags.job } : {}),
                ...nowOpt,
            });
            if (!res.ok)
                setExitCode(2);
            return emit(write, asJson, res, payload => formatHumanRelease(payload, gpuIndex));
        }

        case 'stuck': {
            if (positionals.length > 1)
                throw usageError(`unexpected argument "${positionals[1]}"\n${GPU_USAGE}`);
            const stuckMs = parseNumberFlag(flags['stuck-ms'], 'stuck-ms', { min: 0 });
            const maxIdleUtilPercent = parseNumberFlag(flags['max-util'], 'max-util', { min: 0 });
            const strict = Boolean(flags.strict);
            const { active } = listGpuLeases(dir, nowOpt);
            const snapshot = await collectTelemetry();
            const stuck = detectStuckGpuJobs(snapshot, active, {
                ...(stuckMs !== undefined ? { stuckMs } : {}),
                ...(maxIdleUtilPercent !== undefined ? { maxIdleUtilPercent } : {}),
                ...nowOpt,
            });
            const hasConflict = strict && stuck.length > 0;
            const out = {
                ok: !hasConflict,
                dir,
                collectedAt: snapshot?.collectedAt ?? null,
                gpuCount: Array.isArray(snapshot?.gpus) ? snapshot.gpus.length : 0,
                activeLeaseCount: active.length,
                stuckCount: stuck.length,
                stuck,
            };
            if (hasConflict)
                setExitCode(2);
            return emit(write, asJson, out, formatHumanStuck);
        }

        default:
            throw usageError(`unknown gpu command "${sub}" (expected: ls, acquire, release, stuck)\n${GPU_USAGE}`);
    }
}

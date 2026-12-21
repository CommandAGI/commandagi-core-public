#!/usr/bin/env node
/**
 * `commandagi workload` — JSON-first CLI for registered `llm_inference` workloads.
 * Zero external dependencies: wraps `./inference-broker.mjs`.
 */
import os from 'node:os';
import path from 'node:path';
import {
    getWorkload,
    listWorkloads,
    probeWorkload,
    registerWorkload,
    removeWorkload,
    workloadsPath,
} from './inference-broker.mjs';

export const WORKLOAD_USAGE = `commandagi workload [ls] [--json] [--dir <path>]
                                                 list registered llm_inference workloads
commandagi workload register --id <id> --backend <local|ssh|cloud_gpu|api|cli_subscription> --model <model> [--endpoint <url>] [--engine <name>] [--secret-ref <NAME>] [--gpu-count <n>] [--json] [--dir <path>]
                                                 register an llm_inference workload (exit 2 on validation/plaintext-secret error)
commandagi workload remove <id> [--json] [--dir <path>]
                                                 remove a registered workload
commandagi workload probe <id> [--timeout-ms <ms>] [--json] [--dir <path>]
                                                 probe live /v1/models endpoint (exit 0 if reachable, exit 2 if unreachable or missing)`;

const BOOLEAN_FLAGS = new Set(['json', 'help']);
const VALUED_FLAGS = new Set(['dir', 'id', 'backend', 'model', 'endpoint', 'engine', 'secret-ref', 'gpu-count', 'timeout-ms']);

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
            throw usageError(`unknown option: ${arg}\n${WORKLOAD_USAGE}`);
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
                throw usageError(`option --${name} requires a value\n${WORKLOAD_USAGE}`);
            continue;
        }
        throw usageError(`unknown option: --${name}\n${WORKLOAD_USAGE}`);
    }
    return { positionals, flags };
}

function parseNonNegativeInt(raw, name) {
    if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim()))
        throw usageError(`option --${name} must be a non-negative integer (got ${JSON.stringify(raw)})`);
    const n = Number(raw.trim());
    if (!Number.isSafeInteger(n) || n < 0)
        throw usageError(`option --${name} must be a non-negative integer (got ${JSON.stringify(raw)})`);
    return n;
}

function parsePositiveNumber(raw, name) {
    const trimmed = String(raw).trim();
    if (!trimmed)
        throw usageError(`option --${name} must be a finite number > 0`);
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0)
        throw usageError(`option --${name} must be a finite number > 0 (got ${JSON.stringify(raw)})`);
    return n;
}

function formatWorkloadLine(w) {
    const engine = w.engine ? ` engine=${w.engine}` : '';
    const endpoint = w.baseUrl ? ` endpoint=${w.baseUrl}` : '';
    const gpu = w.gpuCount > 0 ? ` gpus=${w.gpuCount}` : '';
    const auth = w.secretRef ? ` secret=${w.secretRef}` : '';
    return `  ${w.id} [${w.capacityClass}] backend=${w.backend} model=${w.model}${engine}${endpoint}${gpu}${auth}`;
}

function formatHumanList(out) {
    if (out.workloads.length === 0)
        return `No inference workloads in ${out.registryPath}.\n`;
    const lines = [`Inference workloads (${out.workloads.length}) — ${out.registryPath}`];
    for (const w of out.workloads)
        lines.push(formatWorkloadLine(w));
    return lines.join('\n') + '\n';
}

function formatHumanRegister(out) {
    if (out.ok) {
        const verb = out.replaced ? 'Updated' : 'Registered';
        const w = out.workload;
        const endpoint = w.baseUrl ? ` endpoint=${w.baseUrl}` : '';
        return `${verb} workload ${w.id} [${w.capacityClass}] backend=${w.backend} model=${w.model}${endpoint}.\n`;
    }
    return `Failed to register workload (${out.code ?? 'error'}): ${out.error ?? 'unknown error'}\n`;
}

function formatHumanRemove(out) {
    if (out.ok) {
        return out.removed
            ? `Removed workload ${out.id}.\n`
            : `Workload ${out.id} was not registered.\n`;
    }
    return `Failed to remove workload (${out.code ?? 'error'}): ${out.error ?? 'unknown error'}\n`;
}

function formatHumanProbe(out) {
    if (out.ok) {
        const models = Array.isArray(out.models) && out.models.length
            ? ` models=${out.models.join(',')}`
            : '';
        return `Workload ${out.id} [${out.capacityClass ?? 'n/a'}] reachable (HTTP ${out.status}, ${out.latencyMs}ms)${models}.\n`;
    }
    const detail = out.status != null ? `HTTP ${out.status}` : (out.code ?? 'unreachable');
    return `Workload ${out.id} probe failed (${detail}, ${out.latencyMs}ms): ${out.error ?? 'unknown error'}\n`;
}

function emit(write, asJson, payload, formatHuman) {
    if (asJson)
        write(`${JSON.stringify(payload, null, 2)}\n`);
    else
        write(formatHuman(payload));
    return payload;
}

/**
 * `commandagi workload` CLI handler.
 *
 * Supports `ls`, `register`, `remove`, and `probe` with JSON-first output (`--json`),
 * custom registry directory (`--dir`), and deterministic dependency injection via `opts`.
 */
export async function workloadCli(argv = [], opts = {}) {
    const {
        userDir = defaultUserDir(),
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        probe = probeWorkload,
        env,
        secrets,
        secretsFile,
        nowMs,
    } = opts;

    const { positionals, flags } = parseCliArgs(argv);
    const asJson = Boolean(flags.json);
    const sub = positionals[0] ?? 'ls';

    if (flags.help || sub === 'help') {
        const out = { ok: true, usage: WORKLOAD_USAGE };
        return emit(write, asJson, out, () => `${WORKLOAD_USAGE}\n`);
    }

    const dir = path.resolve(flags.dir ?? userDir);
    const nowOpt = nowMs !== undefined ? { nowMs } : {};

    switch (sub) {
        case 'ls': {
            if (positionals.length > 1)
                throw usageError(`unexpected argument "${positionals[1]}"\n${WORKLOAD_USAGE}`);
            const { workloads } = listWorkloads(dir);
            const out = {
                ok: true,
                dir,
                registryPath: workloadsPath(dir),
                workloads,
            };
            return emit(write, asJson, out, formatHumanList);
        }

        case 'register': {
            if (positionals.length > 1)
                throw usageError(`unexpected argument "${positionals[1]}"\n${WORKLOAD_USAGE}`);
            if (typeof flags.id !== 'string' || !flags.id.trim())
                throw usageError(`workload register requires --id <id>\n${WORKLOAD_USAGE}`);
            if (typeof flags.backend !== 'string' || !flags.backend.trim())
                throw usageError(`workload register requires --backend <local|ssh|cloud_gpu|api|cli_subscription>\n${WORKLOAD_USAGE}`);
            if (typeof flags.model !== 'string' || !flags.model.trim())
                throw usageError(`workload register requires --model <model>\n${WORKLOAD_USAGE}`);

            const spec = {
                id: flags.id,
                backend: flags.backend,
                model: flags.model,
                ...(flags.endpoint !== undefined ? { endpoint: flags.endpoint } : {}),
                ...(flags.engine !== undefined ? { engine: flags.engine } : {}),
                ...(flags['secret-ref'] !== undefined ? { secretRef: flags['secret-ref'] } : {}),
                ...(flags['gpu-count'] !== undefined ? { gpuCount: parseNonNegativeInt(flags['gpu-count'], 'gpu-count') } : {}),
            };

            try {
                const res = registerWorkload(dir, spec, nowOpt);
                return emit(write, asJson, res, formatHumanRegister);
            }
            catch (err) {
                setExitCode(2);
                const out = {
                    ok: false,
                    code: err?.code ?? 'invalid_workload',
                    error: err?.message ?? String(err),
                };
                return emit(write, asJson, out, formatHumanRegister);
            }
        }

        case 'remove': {
            if (positionals.length < 2)
                throw usageError(`workload remove requires <id>\n${WORKLOAD_USAGE}`);
            if (positionals.length > 2)
                throw usageError(`unexpected argument "${positionals[2]}"\n${WORKLOAD_USAGE}`);
            try {
                const res = removeWorkload(dir, positionals[1], nowOpt);
                return emit(write, asJson, res, formatHumanRemove);
            }
            catch (err) {
                setExitCode(2);
                const out = {
                    ok: false,
                    code: err?.code ?? 'invalid_argument',
                    error: err?.message ?? String(err),
                };
                return emit(write, asJson, out, formatHumanRemove);
            }
        }

        case 'probe': {
            if (positionals.length < 2)
                throw usageError(`workload probe requires <id>\n${WORKLOAD_USAGE}`);
            if (positionals.length > 2)
                throw usageError(`unexpected argument "${positionals[2]}"\n${WORKLOAD_USAGE}`);
            const id = positionals[1];
            const timeoutMs = flags['timeout-ms'] !== undefined
                ? parsePositiveNumber(flags['timeout-ms'], 'timeout-ms')
                : undefined;
            const workload = getWorkload(dir, id);
            if (!workload) {
                setExitCode(2);
                const out = {
                    ok: false,
                    code: 'not_found',
                    id,
                    status: null,
                    latencyMs: 0,
                    models: [],
                    capacityClass: null,
                    error: `unknown workload "${id}"`,
                };
                return emit(write, asJson, out, formatHumanProbe);
            }
            const res = await probe(workload, {
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                ...(env !== undefined ? { env } : {}),
                ...(secrets !== undefined ? { secrets } : {}),
                ...(secretsFile !== undefined ? { secretsFile } : {}),
            });
            const out = { id, ...res };
            if (!res.ok)
                setExitCode(2);
            return emit(write, asJson, out, formatHumanProbe);
        }

        default:
            throw usageError(`unknown workload command "${sub}" (expected: ls, register, remove, probe)\n${WORKLOAD_USAGE}`);
    }
}

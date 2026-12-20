#!/usr/bin/env node
/**
 * `commandagi fleet` — agent-first unified orchestrator across real registered computers/phones
 * (ComputaCo `computatrum:<id>`), cloud environments / hosted agents (`env:<id>[/<agent>]`),
 * and local/paired CommandAGI hosts (`host:<id>` or `local`).
 *
 * Designed for orchestrator agents:
 *   - JSON-first output on stdout (predictable envelope with `ok`)
 *   - Deterministic target addressing via `parseTarget(raw)`
 *   - Predictable exit codes (0 ok, 1 runtime/HTTP/failed command, 2 usage/invalid target)
 *   - Zero interactive prompts, zero external dependencies
 *
 * Environment variables:
 *   COMPUTERWORLD_API_KEY || COMPUTACO_API_KEY  bearer token for ComputaCo API routes
 *   COMPUTACO_API_BASE                          override base URL (default: https://computaco.ai)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_API_BASE = 'https://computaco.ai';
export const TERMINAL_STATUSES = Object.freeze(new Set(['completed', 'failed', 'stopped', 'waiting']));
const VALID_KINDS = new Set(['computatrum', 'env', 'host']);
const BOOLEAN_FLAGS = new Set(['json', 'wait', 'help']);
const VALUED_FLAGS = new Set(['kind', 'timeout', 'poll-ms', 'harness', 'out', 'command', 'name']);

export const FLEET_USAGE = `commandagi fleet [ls] [--kind computatrum|env|host] [--json]
                                                 unified inventory (computatrums, cloud environments, local host)
commandagi fleet prompt <target> <message> [--wait] [--timeout 120] [--poll-ms 1000] [--harness <name>] [--json]
                                                 send a message/task to a target (top-level shortcut: commandagi prompt)
commandagi fleet screen <target> [--out <path>] [--json]
                                                 capture a target screen PNG/JSON (top-level shortcut: commandagi screen)
commandagi fleet reply <target> <answer> [--command <id>] [--json]
                                                 resolve a waiting prompt/approval (top-level shortcut: commandagi reply)
commandagi fleet stop <target> [--json]          safing stop: halt a running agent/command (top-level shortcut: commandagi stop)
commandagi fleet env ls [--json]                 list cloud environments
commandagi fleet env boot <template> [--name <n>] [--json]
                                                 boot a new cloud environment from a template
commandagi fleet env fork <id> [--json]          fork a cloud environment
commandagi fleet env rm <id> [--json]            remove a cloud environment
commandagi fleet harnesses [--json]              list available agent harnesses

Targets:
  computatrum:<id>       real registered computer/phone via ComputaCo /v1/computatrums
  env:<id>               cloud environment via /v1/environments
  env:<id>/<agent>       hosted agent inside a cloud environment
  host:<id> | local      local or paired CommandAGI host

Environment:
  COMPUTERWORLD_API_KEY (or COMPUTACO_API_KEY)   API bearer key for ComputaCo
  COMPUTACO_API_BASE                             API base URL (default: ${DEFAULT_API_BASE})`;

function usageError(message) {
    return Object.assign(Error(message), { exitCode: 2 });
}

function runtimeError(message, extra = {}) {
    return Object.assign(Error(message), { exitCode: 1, ...extra });
}

/**
 * Parse a deterministic fleet target address.
 * Supports:
 *   - `computatrum:<id>`
 *   - `env:<id>` or `env:<id>/<agent>`
 *   - `host:<id>` or `local`
 */
export function parseTarget(raw) {
    if (typeof raw !== 'string')
        throw usageError('target must be a non-empty string (computatrum:<id>, env:<id>[/<agent>], host:<id>, or local)');
    const text = raw.trim();
    if (!text)
        throw usageError('target cannot be empty (expected computatrum:<id>, env:<id>[/<agent>], host:<id>, or local)');
    if (/\s/.test(text))
        throw usageError(`invalid target "${raw}": whitespace is not allowed`);
    if (text === 'local')
        return { kind: 'host', id: 'local', raw: 'local' };

    const sep = text.indexOf(':');
    if (sep <= 0 || sep === text.length - 1)
        throw usageError(`invalid target "${raw}": expected computatrum:<id>, env:<id>[/<agent>], host:<id>, or local`);

    const prefix = text.slice(0, sep);
    const rest = text.slice(sep + 1);

    if (prefix === 'computatrum') {
        if (rest.includes('/'))
            throw usageError(`invalid computatrum target "${raw}": unexpected "/"`);
        return { kind: 'computatrum', id: rest, raw: text };
    }
    if (prefix === 'env') {
        const parts = rest.split('/');
        if (parts.length === 1) {
            if (!parts[0])
                throw usageError(`invalid env target "${raw}": missing environment id`);
            return { kind: 'env', id: parts[0], agent: null, raw: text };
        }
        if (parts.length === 2) {
            if (!parts[0] || !parts[1])
                throw usageError(`invalid env target "${raw}": expected env:<id>/<agent>`);
            return { kind: 'env', id: parts[0], agent: parts[1], raw: text };
        }
        throw usageError(`invalid env target "${raw}": too many "/" segments (expected env:<id>[/<agent>])`);
    }
    if (prefix === 'host') {
        if (rest.includes('/'))
            throw usageError(`invalid host target "${raw}": unexpected "/"`);
        return { kind: 'host', id: rest, raw: text };
    }
    throw usageError(`invalid target "${raw}": unknown kind "${prefix}" (expected computatrum, env, or host)`);
}

function parseArgs(argv = []) {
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
            throw usageError(`unknown option: ${arg}`);
        const eq = arg.indexOf('=');
        const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
        const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
        if (BOOLEAN_FLAGS.has(name)) {
            flags[name] = inlineVal === undefined ? true : inlineVal !== 'false' && inlineVal !== '0';
            continue;
        }
        if (VALUED_FLAGS.has(name)) {
            if (inlineVal !== undefined) {
                flags[name] = inlineVal;
            }
            else if (i + 1 < argv.length) {
                flags[name] = String(argv[++i]);
            }
            else {
                throw usageError(`option --${name} requires a value`);
            }
            continue;
        }
        throw usageError(`unknown option: --${name}`);
    }
    return { positionals, flags };
}

function parseNumberFlag(value, name, { defaultValue, min = 0, allowZero = false } = {}) {
    if (value === undefined)
        return defaultValue;
    const n = Number(value);
    if (!Number.isFinite(n) || (allowZero ? n < min : n <= min))
        throw usageError(`--${name} must be a finite number ${allowZero ? '>=' : '>'} ${min}, got "${value}"`);
    return n;
}

function extractList(data, keys) {
    if (Array.isArray(data))
        return data;
    if (data && typeof data === 'object') {
        for (const key of keys) {
            if (Array.isArray(data[key]))
                return data[key];
        }
    }
    return [];
}

function baseRouteFor(target) {
    if (target.kind === 'computatrum')
        return `/v1/computatrums/${encodeURIComponent(target.id)}`;
    if (target.kind === 'env')
        return `/v1/environments/${encodeURIComponent(target.id)}`;
    throw usageError(`target "${target.raw}" is a host target; ComputaCo command routes apply only to computatrum:<id> and env:<id>[/<agent>]`);
}

function summarizeCommand(target, data, { timedOut = false } = {}) {
    const src = data && typeof data === 'object' ? data : {};
    const cmd = src.command && typeof src.command === 'object' ? src.command : src;
    const commandId = src.commandId ?? src.command_id ?? cmd.commandId ?? cmd.command_id ?? cmd.id ?? src.id ?? undefined;
    const status = String(src.status ?? cmd.status ?? (timedOut ? 'timeout' : 'queued'));
    const output = src.output ?? cmd.output ?? src.result ?? cmd.result ?? src.response ?? cmd.response ?? undefined;
    const actions = src.actions ?? cmd.actions ?? undefined;
    const waitingPrompt = src.waitingPrompt ?? src.waiting_prompt ?? cmd.waitingPrompt ?? cmd.waiting_prompt ?? src.prompt ?? cmd.prompt ?? undefined;
    const error = src.error ?? cmd.error ?? undefined;
    const ok = !timedOut && status !== 'failed' && status !== 'error';
    return {
        ok,
        target: target.raw,
        ...(commandId !== undefined ? { commandId } : {}),
        status,
        ...(output !== undefined ? { output } : {}),
        ...(actions !== undefined ? { actions } : {}),
        ...(waitingPrompt !== undefined ? { waitingPrompt } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(timedOut ? { timedOut: true } : {}),
    };
}

async function defaultProbeHost(userDir) {
    try {
        const [{ probeHost }, { defaultDirs }] = await Promise.all([
            import('./service.mjs'),
            import('./server.mjs'),
        ]);
        return await probeHost(userDir ?? defaultDirs().user);
    }
    catch {
        return null;
    }
}

/**
 * Unified agent-first `commandagi fleet` CLI dispatcher.
 */
export async function fleetCli(argv = [], opts = {}) {
    const env = opts.env ?? process.env;
    const fetchImpl = opts.fetch ?? globalThis.fetch;
    const write = opts.write ?? (v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'));
    const writeText = opts.writeText ?? (t => process.stdout.write(t));
    const sleep = opts.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const now = opts.now ?? Date.now;
    const setExitCode = opts.setExitCode ?? (code => { process.exitCode = code; });
    const apiBase = String(opts.apiBase ?? env.COMPUTACO_API_BASE ?? DEFAULT_API_BASE).replace(/\/+$/, '');
    const apiKey = opts.apiKey !== undefined ? opts.apiKey : (env.COMPUTERWORLD_API_KEY || env.COMPUTACO_API_KEY || null);

    const { positionals, flags } = parseArgs(argv);
    const sub = positionals[0];

    if (flags.help || sub === 'help' || sub === '--help') {
        if (flags.json) {
            const payload = { ok: true, usage: FLEET_USAGE };
            write(payload);
            return payload;
        }
        writeText(FLEET_USAGE + '\n');
        return { ok: true, usage: FLEET_USAGE };
    }

    const requireKey = () => {
        if (!apiKey) {
            throw runtimeError('ComputaCo API key is not configured: set COMPUTERWORLD_API_KEY or COMPUTACO_API_KEY');
        }
    };

    const request = async (method, route, { body, expectRaw = false } = {}) => {
        requireKey();
        if (typeof fetchImpl !== 'function')
            throw runtimeError('no fetch implementation available');
        const url = `${apiBase}${route}`;
        const headers = {
            authorization: `Bearer ${apiKey}`,
            'user-agent': 'commandagi-fleet/1',
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        };
        let res;
        try {
            res = await fetchImpl(url, {
                method,
                headers,
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            });
        }
        catch (e) {
            throw runtimeError(`request failed (${method} ${route}): ${e?.message ?? e}`);
        }
        if (res.status === 204)
            return { res, data: null, raw: null, contentType: res.headers?.get?.('content-type') ?? '' };
        const contentType = res.headers?.get?.('content-type') ?? '';
        const isJson = /\bjson\b/i.test(contentType);
        if (!res.ok) {
            let msg = `HTTP ${res.status}`;
            try {
                const text = await res.text();
                if (text) {
                    try {
                        const parsed = JSON.parse(text);
                        msg = parsed?.error?.message ?? (typeof parsed?.error === 'string' ? parsed.error : null) ?? parsed?.message ?? msg;
                    }
                    catch {
                        msg = `${msg}: ${text.slice(0, 300)}`;
                    }
                }
            }
            catch { /* keep status message */ }
            throw runtimeError(`${method} ${route} failed: ${msg}`, { status: res.status });
        }
        if (expectRaw && !isJson) {
            const buf = Buffer.from(await res.arrayBuffer());
            return { res, data: null, raw: buf, contentType };
        }
        const text = await res.text();
        if (!text)
            return { res, data: {}, raw: null, contentType };
        try {
            return { res, data: JSON.parse(text), raw: null, contentType };
        }
        catch {
            return { res, data: { text }, raw: null, contentType };
        }
    };

    const emit = (result) => {
        write(result);
        if (result && result.ok === false)
            setExitCode(1);
        return result;
    };

    // 1. Inventory: fleet [ls] [--kind computatrum|env|host] [--json]
    if (!sub || sub === 'ls' || sub === 'list') {
        const kind = flags.kind ?? null;
        if (kind && !VALID_KINDS.has(kind))
            throw usageError(`--kind must be one of computatrum, env, host (got "${kind}")`);

        const wantComputatrums = !kind || kind === 'computatrum';
        const wantEnvs = !kind || kind === 'env';
        const wantHosts = !kind || kind === 'host';

        const computatrums = { configured: Boolean(apiKey), items: [], count: 0 };
        const environments = { configured: Boolean(apiKey), items: [], count: 0 };
        const hosts = { configured: true, items: [], count: 0 };

        const tasks = [];
        if (wantComputatrums && apiKey) {
            tasks.push((async () => {
                try {
                    const { data } = await request('GET', '/v1/computatrums');
                    const items = extractList(data, ['computatrums', 'items', 'data']);
                    computatrums.items = items;
                    computatrums.count = items.length;
                }
                catch (e) {
                    computatrums.error = e.message;
                }
            })());
        }
        if (wantEnvs && apiKey) {
            tasks.push((async () => {
                try {
                    const { data } = await request('GET', '/v1/environments');
                    const items = extractList(data, ['environments', 'items', 'data']);
                    environments.items = items;
                    environments.count = items.length;
                }
                catch (e) {
                    environments.error = e.message;
                }
            })());
        }
        if (wantHosts) {
            tasks.push((async () => {
                const probe = opts.probeHost ?? defaultProbeHost;
                const found = await Promise.resolve(probe(opts.userDir)).catch(() => null);
                const state = found?.state && typeof found.state === 'object' ? found.state : {};
                const hostEntry = {
                    target: 'host:local',
                    kind: 'host',
                    id: state.hostId ?? 'local',
                    hosting: Boolean(found),
                    ...(found?.record?.port !== undefined ? { port: found.record.port } : {}),
                    ...(state.url ? { url: state.url } : {}),
                    ...(state.owner ? { owner: state.owner } : {}),
                };
                hosts.items = [hostEntry];
                hosts.count = 1;
            })());
        }
        await Promise.all(tasks);

        const targets = [];
        if (wantComputatrums) {
            for (const c of computatrums.items) {
                const id = c?.id ?? c?.computatrumId;
                targets.push({ ...c, target: `computatrum:${id}`, kind: 'computatrum', id });
            }
        }
        if (wantEnvs) {
            for (const e of environments.items) {
                const id = e?.id ?? e?.environmentId ?? e?.envId;
                targets.push({ ...e, target: `env:${id}`, kind: 'env', id });
            }
        }
        if (wantHosts) {
            for (const h of hosts.items)
                targets.push(h);
        }

        const hasError = (wantComputatrums && Boolean(computatrums.error)) || (wantEnvs && Boolean(environments.error));
        return emit({
            ok: !hasError,
            ...(kind ? { kind } : {}),
            ...(wantComputatrums ? { computatrums } : {}),
            ...(wantEnvs ? { environments } : {}),
            ...(wantHosts ? { hosts } : {}),
            targets,
        });
    }

    // 2. Prompt: fleet prompt <target> <message> [--wait] [--timeout 120] [--poll-ms 1000] [--harness <name>] [--json]
    if (sub === 'prompt') {
        const targetRaw = positionals[1];
        const message = positionals.slice(2).join(' ').trim();
        if (!targetRaw || !message)
            throw usageError('usage: commandagi fleet prompt <target> <message> [--wait] [--timeout 120] [--poll-ms 1000] [--harness <name>] [--json]');
        const target = parseTarget(targetRaw);
        const route = baseRouteFor(target);
        const wait = Boolean(flags.wait);
        const timeoutSec = parseNumberFlag(flags.timeout, 'timeout', { defaultValue: 120, min: 0, allowZero: false });
        const pollMs = parseNumberFlag(flags['poll-ms'], 'poll-ms', { defaultValue: 1000, min: 0, allowZero: true });
        const harness = flags.harness ?? null;

        const body = {
            type: 'message',
            message,
            ...(target.agent ? { agent: target.agent } : {}),
            ...(harness ? { harness } : {}),
        };
        const { data: initial } = await request('POST', `${route}/commands`, { body });
        let summary = summarizeCommand(target, initial);

        if (wait && summary.commandId !== undefined && !TERMINAL_STATUSES.has(summary.status)) {
            const deadline = now() + timeoutSec * 1000;
            let timedOut = false;
            while (!TERMINAL_STATUSES.has(summary.status)) {
                const remaining = deadline - now();
                if (remaining <= 0) {
                    timedOut = true;
                    break;
                }
                await sleep(Math.min(pollMs, remaining));
                const { data: polled } = await request('GET', `${route}/commands/${encodeURIComponent(String(summary.commandId))}`);
                summary = summarizeCommand(target, polled);
            }
            if (timedOut) {
                summary = { ...summary, ok: false, timedOut: true };
            }
        }

        return emit(summary);
    }

    // 3. Screen: fleet screen <target> [--out <path>] [--json]
    if (sub === 'screen') {
        const targetRaw = positionals[1];
        if (!targetRaw)
            throw usageError('usage: commandagi fleet screen <target> [--out <path>] [--json]');
        const target = parseTarget(targetRaw);
        const baseRoute = baseRouteFor(target);
        const query = target.agent ? `?agent=${encodeURIComponent(target.agent)}` : '';
        const { data, raw, contentType } = await request('GET', `${baseRoute}/screen${query}`, { expectRaw: true });

        if (raw !== null) {
            if (flags.out) {
                const outPath = path.resolve(flags.out);
                mkdirSync(path.dirname(outPath), { recursive: true });
                writeFileSync(outPath, raw);
                return emit({ ok: true, target: target.raw, out: outPath, bytes: raw.length, contentType });
            }
            return emit({
                ok: true,
                target: target.raw,
                contentType,
                bytes: raw.length,
                base64: raw.toString('base64'),
            });
        }

        if (flags.out && data && typeof data === 'object') {
            const encoded = data.base64 ?? data.png ?? data.image ?? data.data;
            if (typeof encoded === 'string' && encoded.length > 0) {
                const cleaned = encoded.replace(/^data:[^;]+;base64,/, '');
                const buf = Buffer.from(cleaned, 'base64');
                const outPath = path.resolve(flags.out);
                mkdirSync(path.dirname(outPath), { recursive: true });
                writeFileSync(outPath, buf);
                return emit({ ok: true, target: target.raw, out: outPath, bytes: buf.length, contentType });
            }
        }
        return emit({ ok: true, target: target.raw, contentType, ...(data && typeof data === 'object' ? data : { data }) });
    }

    // 4. Reply: fleet reply <target> <answer> [--command <id>] [--json]
    if (sub === 'reply') {
        const targetRaw = positionals[1];
        const answer = positionals.slice(2).join(' ').trim();
        if (!targetRaw || !answer)
            throw usageError('usage: commandagi fleet reply <target> <answer> [--command <id>] [--json]');
        const target = parseTarget(targetRaw);
        const route = baseRouteFor(target);
        const commandId = flags.command ?? null;
        const body = {
            type: 'resolve',
            answer,
            ...(commandId ? { commandId } : {}),
            ...(target.agent ? { agent: target.agent } : {}),
        };
        const { data } = await request('POST', `${route}/commands`, { body });
        return emit({
            ok: true,
            ...(data && typeof data === 'object' ? data : {}),
            target: target.raw,
            ...(commandId ? { commandId } : {}),
        });
    }

    // 5. Stop (safing verb): fleet stop <target> [--json]
    if (sub === 'stop') {
        const targetRaw = positionals[1];
        if (!targetRaw)
            throw usageError('usage: commandagi fleet stop <target> [--json]');
        const target = parseTarget(targetRaw);
        const route = baseRouteFor(target);
        const body = {
            type: 'stop',
            ...(target.agent ? { agent: target.agent } : {}),
        };
        const { data } = await request('POST', `${route}/commands`, { body });
        return emit({
            ok: true,
            stopped: true,
            ...(data && typeof data === 'object' ? data : {}),
            target: target.raw,
        });
    }

    // 6. Environments: fleet env ls | boot <template> [--name <n>] | fork <id> | rm <id> [--json]
    if (sub === 'env') {
        const verb = positionals[1] ?? 'ls';
        if (verb === 'ls' || verb === 'list') {
            const { data } = await request('GET', '/v1/environments');
            const environments = extractList(data, ['environments', 'items', 'data']);
            return emit({ ok: true, environments, count: environments.length });
        }
        if (verb === 'boot') {
            const template = positionals[2];
            if (!template)
                throw usageError('usage: commandagi fleet env boot <template> [--name <n>] [--json]');
            const body = {
                template,
                ...(flags.name ? { name: flags.name } : {}),
            };
            const { data } = await request('POST', '/v1/environments', { body });
            return emit({
                ok: true,
                environment: data,
                ...(data?.id !== undefined ? { id: data.id, target: `env:${data.id}` } : {}),
            });
        }
        if (verb === 'fork') {
            const id = positionals[2];
            if (!id)
                throw usageError('usage: commandagi fleet env fork <id> [--json]');
            const { data } = await request('POST', `/v1/environments/${encodeURIComponent(id)}/fork`);
            return emit({
                ok: true,
                environment: data,
                ...(data?.id !== undefined ? { id: data.id, target: `env:${data.id}` } : {}),
            });
        }
        if (verb === 'rm' || verb === 'remove' || verb === 'delete') {
            const id = positionals[2];
            if (!id)
                throw usageError('usage: commandagi fleet env rm <id> [--json]');
            const { data } = await request('DELETE', `/v1/environments/${encodeURIComponent(id)}`);
            return emit({
                ok: true,
                id,
                removed: true,
                ...(data && typeof data === 'object' ? data : {}),
            });
        }
        throw usageError(`unknown fleet env command "${verb}" (expected ls | boot | fork | rm)`);
    }

    // 7. Harnesses: fleet harnesses [--json]
    if (sub === 'harnesses') {
        const { data } = await request('GET', '/v1/harnesses');
        const harnesses = extractList(data, ['harnesses', 'items', 'data']);
        return emit({ ok: true, harnesses, count: harnesses.length });
    }

    throw usageError(`unknown fleet command "${sub}"\n${FLEET_USAGE}`);
}

export const promptCli = (argv = [], opts = {}) => fleetCli(['prompt', ...argv], opts);
export const screenCli = (argv = [], opts = {}) => fleetCli(['screen', ...argv], opts);
export const replyCli = (argv = [], opts = {}) => fleetCli(['reply', ...argv], opts);
export const stopCli = (argv = [], opts = {}) => fleetCli(['stop', ...argv], opts);

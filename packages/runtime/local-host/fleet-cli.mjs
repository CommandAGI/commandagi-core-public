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
 *   COMPUTERWORLD_API_KEY || COMPUTACO_API_KEY || SVC__COMPUTACO__COMMANDAGI__API_KEY  bearer token for ComputaCo API routes
 *   (falls back to .env.api in the current or ancestor directory when env has none)
 *   COMPUTACO_API_BASE                          override base URL (default: https://computaco.ai)
 */
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
    validateCallSession,
    buildCallJoinPrompt,
} from '../../domain/world/call-presence.js';

export const DEFAULT_API_BASE = 'https://computaco.ai';
export const USER_AGENT = 'commandagi-fleet-cli/1.0';
export const API_KEY_ENV_NAMES = Object.freeze([
    'COMPUTERWORLD_API_KEY',
    'COMPUTACO_API_KEY',
    'SVC__COMPUTACO__COMMANDAGI__API_KEY',
]);
export const CALL_LEAVE_PROMPT = 'Leave the active call gracefully now: say a brief goodbye if appropriate, disconnect audio/video, emit final call.outcome notes (summary, participants, decisions, and follow-ups), and exit cleanly.';
export const COMPUTATRUM_TERMINAL_STATUSES = Object.freeze(new Set(['idle', 'waiting', 'paused', 'offline', 'failed', 'stopped']));
export const ENV_TERMINAL_STATUSES = Object.freeze(new Set(['idle', 'asking', 'stopped', 'failed', 'finished']));
export const TERMINAL_STATUSES = COMPUTATRUM_TERMINAL_STATUSES;
const VALID_KINDS = new Set(['computatrum', 'env', 'host']);
const BOOLEAN_FLAGS = new Set(['json', 'wait', 'help', 'record']);
const OPTIONAL_BOOLEAN_FLAGS = new Set(['approved']);
const VALUED_FLAGS = new Set(['kind', 'timeout', 'poll-ms', 'harness', 'out', 'command', 'request', 'name', 'seed', 'place', 'idle-ttl', 'brief', 'audio-device', 'video-device', 'max-seconds', 'platform', 'run-id', 'thread-id']);

export const FLEET_USAGE = `commandagi fleet [ls] [--kind computatrum|env|host] [--json]
                                                 unified inventory (computatrums, cloud environments, local host)
commandagi fleet prompt <target> <message> [--wait] [--timeout 120] [--poll-ms 1000] [--harness <name>] [--json]
                                                 send a message/task to a target (top-level shortcut: commandagi prompt)
commandagi fleet screen <target> [--out <path>] [--json]
                                                 capture a target screen PNG/JPEG/JSON (top-level shortcut: commandagi screen)
commandagi fleet reply <target> <answer> [--request <id>] [--command <id>] [--approved true|false] [--json]
                                                 resolve a waiting prompt/approval (top-level shortcut: commandagi reply)
commandagi fleet stop <target> [--json]          safing stop: halt a running agent/command (top-level shortcut: commandagi stop)
commandagi fleet call join <target> <destination> [--brief <text>] [--audio-device <name>] [--video-device <name>] [--record] [--max-seconds <n>] [--wait] [--harness <name>] [--json]
                                                 join an audio/video or PSTN call on a target via virtual devices
commandagi fleet call leave <target> [--json]    gracefully leave/hang up an active call and stop the target
commandagi fleet call status <target> [--json]   inspect active call/target status
commandagi fleet env ls [--json]                 list cloud environments
commandagi fleet env boot <template> [--name <n>] [--seed <s>] [--place <p>] [--idle-ttl <sec>] [--json]
                                                 boot a new cloud environment from a template
commandagi fleet env fork <id> [--name <n>] [--place <p>] [--idle-ttl <sec>] [--json]
                                                 fork a cloud environment
commandagi fleet env rm <id> [--json]            remove a cloud environment
commandagi fleet harnesses [--json]              list available agent harnesses

Targets:
  computatrum:<id>       real registered computer/phone via ComputaCo /v1/computatrums
  env:<id>               cloud environment via /v1/environments
  env:<id>/<agent>       hosted agent inside a cloud environment
  host:<id> | local      local or paired CommandAGI host

Environment:
  COMPUTERWORLD_API_KEY (or COMPUTACO_API_KEY, SVC__COMPUTACO__COMMANDAGI__API_KEY)
                                                 API bearer key for ComputaCo (also read from .env.api)
  COMPUTACO_API_BASE                             API base URL (default: ${DEFAULT_API_BASE})`;

function usageError(message, code = 'usage_error') {
    return Object.assign(Error(message), { exitCode: 2, code });
}

function runtimeError(message, extra = {}) {
    return Object.assign(Error(message), { exitCode: 1, code: extra.code ?? 'error', ...extra });
}

function parseDotEnvValue(raw) {
    const trimmed = raw.trim();
    if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))))
        return trimmed.slice(1, -1);
    const commentIdx = trimmed.search(/\s+#/);
    return (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
}

function readKeyFromEnvFile(filePath) {
    let text;
    try {
        text = readFileSync(filePath, 'utf8');
    }
    catch {
        return null;
    }
    const found = {};
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#'))
            continue;
        const normalized = line.startsWith('export ') ? line.slice(7).trim() : line;
        const eq = normalized.indexOf('=');
        if (eq <= 0)
            continue;
        const name = normalized.slice(0, eq).trim();
        if (!API_KEY_ENV_NAMES.includes(name))
            continue;
        const value = parseDotEnvValue(normalized.slice(eq + 1));
        if (value)
            found[name] = value;
    }
    for (const name of API_KEY_ENV_NAMES) {
        if (found[name])
            return found[name];
    }
    return null;
}

function findEnvApiKey({ envFile, cwd = process.cwd() } = {}) {
    if (envFile === false)
        return null;
    if (typeof envFile === 'string' && envFile)
        return readKeyFromEnvFile(envFile);
    let dir = path.resolve(cwd);
    for (let depth = 0; depth < 8; depth++) {
        const candidate = path.join(dir, '.env.api');
        if (existsSync(candidate)) {
            const key = readKeyFromEnvFile(candidate);
            if (key)
                return key;
        }
        const parent = path.dirname(dir);
        if (parent === dir)
            break;
        dir = parent;
    }
    return null;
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
        if (OPTIONAL_BOOLEAN_FLAGS.has(name)) {
            const rawBool = inlineVal !== undefined
                ? inlineVal
                : (i + 1 < argv.length && /^(?:true|false|1|0)$/i.test(String(argv[i + 1])) ? String(argv[++i]) : undefined);
            if (rawBool === undefined) {
                flags[name] = true;
            }
            else if (/^(?:true|1)$/i.test(rawBool)) {
                flags[name] = true;
            }
            else if (/^(?:false|0)$/i.test(rawBool)) {
                flags[name] = false;
            }
            else {
                throw usageError(`--${name} must be true or false, got "${rawBool}"`);
            }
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

function requireRemoteTarget(target) {
    if (target.kind === 'computatrum' || target.kind === 'env')
        return target;
    throw usageError(`target "${target.raw}" is a host target; ComputaCo command routes apply only to computatrum:<id> and env:<id>[/<agent>]`);
}

function parseScreenMeta(res) {
    const parseVal = (raw) => {
        if (raw === null || raw === undefined || raw === '')
            return undefined;
        const n = Number(raw);
        return Number.isFinite(n) ? n : raw;
    };
    const meta = {};
    const screenSeq = parseVal(res?.headers?.get?.('x-screen-seq'));
    const width = parseVal(res?.headers?.get?.('x-width'));
    const height = parseVal(res?.headers?.get?.('x-height'));
    if (screenSeq !== undefined)
        meta.screenSeq = screenSeq;
    if (width !== undefined)
        meta.width = width;
    if (height !== undefined)
        meta.height = height;
    return meta;
}

function extractSeq(payload, fallback) {
    if (payload && typeof payload === 'object') {
        if (typeof payload.lastSeq === 'number' && Number.isFinite(payload.lastSeq))
            return payload.lastSeq;
        if (typeof payload.seq === 'number' && Number.isFinite(payload.seq))
            return payload.seq;
        if (typeof payload.cursor === 'number' && Number.isFinite(payload.cursor))
            return payload.cursor;
        if (Array.isArray(payload.messages) && payload.messages.length > 0) {
            const last = payload.messages[payload.messages.length - 1];
            if (typeof last?.seq === 'number' && Number.isFinite(last.seq))
                return last.seq;
            if (typeof last?.id === 'number' && Number.isFinite(last.id))
                return last.id;
        }
    }
    return fallback;
}

function appendMessages(targetList, seenKeys, incoming) {
    if (!Array.isArray(incoming))
        return;
    for (const msg of incoming) {
        const key = msg && typeof msg === 'object'
            ? (msg.seq !== undefined && msg.seq !== null ? `seq:${msg.seq}` : (msg.id !== undefined && msg.id !== null ? `id:${msg.id}` : null))
            : null;
        if (key !== null) {
            if (seenKeys.has(key))
                continue;
            seenKeys.add(key);
        }
        targetList.push(msg);
    }
}

function parseSeedValue(raw) {
    if (raw === undefined)
        return undefined;
    return /^-?\d+$/.test(raw) ? Number(raw) : raw;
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
    const envApiKey = env.COMPUTERWORLD_API_KEY || env.COMPUTACO_API_KEY || env.SVC__COMPUTACO__COMMANDAGI__API_KEY || null;
    const apiKey = opts.apiKey !== undefined
        ? opts.apiKey
        : (envApiKey || ((opts.envFile !== undefined || opts.env === undefined)
            ? findEnvApiKey({ envFile: opts.envFile, cwd: opts.cwd })
            : null));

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
            throw runtimeError('ComputaCo API key is not configured: set COMPUTERWORLD_API_KEY, COMPUTACO_API_KEY, or SVC__COMPUTACO__COMMANDAGI__API_KEY', { code: 'missing_api_key' });
        }
    };

    const request = async (method, route, { body, expectRaw = false } = {}) => {
        requireKey();
        if (typeof fetchImpl !== 'function')
            throw runtimeError('no fetch implementation available');
        const url = `${apiBase}${route}`;
        const headers = {
            Authorization: `Bearer ${apiKey}`,
            'User-Agent': USER_AGENT,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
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

    const resolveEnvAgent = async (envId, explicitAgent, { harness = null, createIfMissing = false } = {}) => {
        if (explicitAgent)
            return explicitAgent;
        const { data } = await request('GET', `/v1/environments/${encodeURIComponent(envId)}/agents`);
        const agents = extractList(data, ['agents', 'items', 'data']);
        const hosted = agents.find(a => a && a.kind === 'hosted' && (a.id ?? a.agentId)) ?? null;
        if (hosted)
            return String(hosted.id ?? hosted.agentId);
        if (createIfMissing) {
            const { data: created } = await request('POST', `/v1/environments/${encodeURIComponent(envId)}/agents`, {
                body: { kind: 'hosted', ...(harness ? { harness } : {}) },
            });
            const createdId = created?.id ?? created?.agent?.id ?? created?.agentId;
            if (!createdId)
                throw runtimeError(`POST /v1/environments/${envId}/agents did not return an agent id`);
            return String(createdId);
        }
        throw runtimeError(`no hosted agent found in environment "${envId}"`);
    };

    const dispatchPrompt = async (target, text, { wait = false, timeoutSec = 120, pollMs = 1000, harness = null } = {}) => {
        if (target.kind === 'computatrum') {
            const base = `/v1/computatrums/${encodeURIComponent(target.id)}`;
            if (harness) {
                await request('POST', `${base}/harness`, { body: { harness } });
            }
            const { data: initial } = await request('POST', `${base}/messages`, { body: { text } });
            let instance = initial?.instance ?? null;
            const command = initial?.command ?? null;
            const commandId = command?.id;
            let status = instance?.status ?? command?.status ?? 'queued';
            let timedOut = false;

            if (wait && !COMPUTATRUM_TERMINAL_STATUSES.has(status)) {
                const deadline = now() + timeoutSec * 1000;
                while (!COMPUTATRUM_TERMINAL_STATUSES.has(status)) {
                    const remaining = deadline - now();
                    if (remaining <= 0) {
                        timedOut = true;
                        break;
                    }
                    await sleep(Math.min(pollMs, remaining));
                    const { data: polled } = await request('GET', base);
                    instance = polled?.instance ?? polled ?? instance;
                    status = instance?.status ?? status;
                }
            }

            const ok = !timedOut && status !== 'failed' && status !== 'error';
            return {
                ok,
                target: target.raw,
                ...(commandId !== undefined ? { commandId } : {}),
                status,
                waitingRequest: instance?.waitingRequest ?? null,
                ...(instance?.messages !== undefined ? { messages: instance.messages } : {}),
                ...(timedOut ? { timedOut: true } : {}),
            };
        }

        // Cloud environment (agent-scoped)
        const agentId = await resolveEnvAgent(target.id, target.agent, { harness, createIfMissing: true });
        const msgRoute = `/v1/environments/${encodeURIComponent(target.id)}/agents/${encodeURIComponent(agentId)}/messages`;
        const { data: initial } = await request('POST', msgRoute, { body: { text } });
        const messages = [];
        const seenKeys = new Set();
        appendMessages(messages, seenKeys, initial?.messages);
        let after = extractSeq(initial, 0);
        let state = initial?.state ?? initial?.status ?? 'running';
        let timedOut = false;

        if (wait && !ENV_TERMINAL_STATUSES.has(state)) {
            const deadline = now() + timeoutSec * 1000;
            while (!ENV_TERMINAL_STATUSES.has(state)) {
                const remainingMs = deadline - now();
                if (remainingMs <= 0) {
                    timedOut = true;
                    break;
                }
                const waitSec = Math.min(20, Math.max(1, Math.ceil(remainingMs / 1000)));
                const { data: polled } = await request('GET', `${msgRoute}?after=${encodeURIComponent(String(after))}&wait=${waitSec}`);
                state = polled?.state ?? polled?.status ?? state;
                const incoming = polled?.messages;
                appendMessages(messages, seenKeys, incoming);
                const hasExplicitCursor = typeof polled?.lastSeq === 'number'
                    || typeof polled?.seq === 'number'
                    || typeof polled?.cursor === 'number'
                    || (Array.isArray(incoming) && incoming.some(m => typeof m?.seq === 'number'));
                if (hasExplicitCursor) {
                    after = extractSeq(polled, after);
                }
                else if (Array.isArray(incoming) && incoming.length > 0) {
                    after += incoming.length;
                }
            }
        }

        const ok = !timedOut && state !== 'failed' && state !== 'error';
        return {
            ok,
            target: target.raw,
            agentId,
            status: state,
            messages,
            ...(timedOut ? { timedOut: true } : {}),
        };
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
                    const items = extractList(data, ['instances', 'computatrums', 'items', 'data']);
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
        const target = requireRemoteTarget(parseTarget(targetRaw));
        const wait = Boolean(flags.wait);
        const timeoutSec = parseNumberFlag(flags.timeout, 'timeout', { defaultValue: 120, min: 0, allowZero: false });
        const pollMs = parseNumberFlag(flags['poll-ms'], 'poll-ms', { defaultValue: 1000, min: 0, allowZero: true });
        const harness = flags.harness ?? null;

        return emit(await dispatchPrompt(target, message, { wait, timeoutSec, pollMs, harness }));
    }

    // 3. Screen: fleet screen <target> [--out <path>] [--json]
    if (sub === 'screen') {
        const targetRaw = positionals[1];
        if (!targetRaw)
            throw usageError('usage: commandagi fleet screen <target> [--out <path>] [--json]');
        const target = requireRemoteTarget(parseTarget(targetRaw));
        let route;
        let agentId = null;
        if (target.kind === 'computatrum') {
            route = `/v1/computatrums/${encodeURIComponent(target.id)}/screen`;
        }
        else {
            agentId = await resolveEnvAgent(target.id, target.agent, { createIfMissing: false });
            route = `/v1/environments/${encodeURIComponent(target.id)}/agents/${encodeURIComponent(agentId)}/render?width=1280&height=800`;
        }
        const { res, data, raw, contentType } = await request('GET', route, { expectRaw: true });
        const screenMeta = parseScreenMeta(res);
        const agentMeta = agentId !== null ? { agentId } : {};

        if (raw !== null) {
            if (flags.out) {
                const outPath = path.resolve(flags.out);
                mkdirSync(path.dirname(outPath), { recursive: true });
                writeFileSync(outPath, raw);
                return emit({ ok: true, target: target.raw, ...agentMeta, ...screenMeta, out: outPath, bytes: raw.length, contentType });
            }
            return emit({
                ok: true,
                target: target.raw,
                ...agentMeta,
                ...screenMeta,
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
                return emit({ ok: true, target: target.raw, ...agentMeta, ...screenMeta, out: outPath, bytes: buf.length, contentType });
            }
        }
        return emit({ ok: true, target: target.raw, ...agentMeta, ...screenMeta, contentType, ...(data && typeof data === 'object' ? data : { data }) });
    }

    // 4. Reply: fleet reply <target> <answer> [--request <id>] [--command <id>] [--approved true|false] [--json]
    if (sub === 'reply') {
        const targetRaw = positionals[1];
        const answer = positionals.slice(2).join(' ').trim();
        if (!targetRaw || !answer)
            throw usageError('usage: commandagi fleet reply <target> <answer> [--request <id>] [--command <id>] [--approved true|false] [--json]');
        const target = requireRemoteTarget(parseTarget(targetRaw));

        if (target.kind === 'computatrum') {
            const base = `/v1/computatrums/${encodeURIComponent(target.id)}`;
            let reqId = flags.request ?? flags.command ?? null;
            if (!reqId) {
                const { data: got } = await request('GET', base);
                reqId = got?.instance?.waitingRequest?.id ?? null;
                if (!reqId)
                    throw usageError(`computatrum "${target.id}" has no waitingRequest; pass --request <id>`);
            }
            const approved = flags.approved !== undefined ? flags.approved : true;
            const { data } = await request('POST', `${base}/requests/${encodeURIComponent(String(reqId))}/resolve`, {
                body: { value: answer, approved },
            });
            const instance = data?.instance ?? null;
            const command = data?.command ?? null;
            return emit({
                ok: true,
                ...(data && typeof data === 'object' ? data : {}),
                target: target.raw,
                requestId: reqId,
                approved,
                ...(command?.id !== undefined ? { commandId: command.id } : {}),
                ...(instance?.status !== undefined ? { status: instance.status } : {}),
            });
        }

        const agentId = await resolveEnvAgent(target.id, target.agent, { createIfMissing: false });
        const { data } = await request('POST', `/v1/environments/${encodeURIComponent(target.id)}/agents/${encodeURIComponent(agentId)}/messages`, {
            body: { text: answer },
        });
        return emit({
            ok: true,
            ...(data && typeof data === 'object' ? data : {}),
            target: target.raw,
            agentId,
        });
    }

    // 5. Stop (safing verb): fleet stop <target> [--json]
    if (sub === 'stop') {
        const targetRaw = positionals[1];
        if (!targetRaw)
            throw usageError('usage: commandagi fleet stop <target> [--json]');
        const target = requireRemoteTarget(parseTarget(targetRaw));

        if (target.kind === 'computatrum') {
            const { data } = await request('POST', `/v1/computatrums/${encodeURIComponent(target.id)}/stop`, { body: {} });
            const instance = data?.instance ?? null;
            const command = data?.command ?? null;
            return emit({
                ok: true,
                stopped: true,
                ...(data && typeof data === 'object' ? data : {}),
                target: target.raw,
                ...(command?.id !== undefined ? { commandId: command.id } : {}),
                ...(instance?.status !== undefined ? { status: instance.status } : {}),
            });
        }

        const agentId = await resolveEnvAgent(target.id, target.agent, { createIfMissing: false });
        const { data } = await request('POST', `/v1/environments/${encodeURIComponent(target.id)}/agents/${encodeURIComponent(agentId)}/stop`, { body: {} });
        return emit({
            ok: true,
            stopped: true,
            ...(data && typeof data === 'object' ? data : {}),
            target: target.raw,
            agentId,
        });
    }

    // 6. Universal call presence: fleet call join | leave | status
    if (sub === 'call') {
        const verb = positionals[1];
        if (verb === 'join') {
            const targetRaw = positionals[2];
            const destination = positionals[3];
            if (!targetRaw || !destination)
                throw usageError('usage: commandagi fleet call join <target> <destination> [--brief <text>] [--audio-device <name>] [--video-device <name>] [--record] [--max-seconds <n>] [--wait] [--harness <name>] [--json]');
            const target = requireRemoteTarget(parseTarget(targetRaw));
            const wait = Boolean(flags.wait);
            const timeoutSec = parseNumberFlag(flags.timeout, 'timeout', { defaultValue: 120, min: 0, allowZero: false });
            const pollMs = parseNumberFlag(flags['poll-ms'], 'poll-ms', { defaultValue: 1000, min: 0, allowZero: true });
            const harness = flags.harness ?? null;
            const maxSeconds = flags['max-seconds'] !== undefined
                ? parseNumberFlag(flags['max-seconds'], 'max-seconds', { min: 0, allowZero: false })
                : undefined;

            let session;
            try {
                session = validateCallSession({
                    target: target.raw,
                    destination,
                    ...(flags.platform !== undefined ? { platform: flags.platform } : {}),
                    ...(flags.brief !== undefined ? { brief: flags.brief } : {}),
                    ...(flags['audio-device'] !== undefined ? { audioDevice: flags['audio-device'] } : {}),
                    ...(flags['video-device'] !== undefined ? { videoDevice: flags['video-device'] } : {}),
                    record: Boolean(flags.record),
                    ...(maxSeconds !== undefined ? { maxSeconds } : {}),
                    ...(flags['run-id'] !== undefined ? { runId: flags['run-id'] } : {}),
                    ...(flags['thread-id'] !== undefined ? { threadId: flags['thread-id'] } : {}),
                });
            }
            catch (e) {
                throw usageError(e?.message ?? String(e));
            }

            const prompt = buildCallJoinPrompt(session);
            const dispatched = await dispatchPrompt(target, prompt, { wait, timeoutSec, pollMs, harness });
            return emit({
                ...dispatched,
                action: 'call.join',
                target: target.raw,
                platform: session.platform,
                destination: session.destination,
                record: session.record,
                ...(session.audioDevice !== undefined ? { audioDevice: session.audioDevice } : {}),
                ...(session.videoDevice !== undefined ? { videoDevice: session.videoDevice } : {}),
                ...(session.maxSeconds !== undefined ? { maxSeconds: session.maxSeconds } : {}),
                ...(session.runId !== undefined ? { runId: session.runId } : {}),
                ...(session.threadId !== undefined ? { threadId: session.threadId } : {}),
            });
        }
        if (verb === 'leave') {
            const targetRaw = positionals[2];
            if (!targetRaw)
                throw usageError('usage: commandagi fleet call leave <target> [--json]');
            const target = requireRemoteTarget(parseTarget(targetRaw));

            if (target.kind === 'computatrum') {
                const base = `/v1/computatrums/${encodeURIComponent(target.id)}`;
                const { data: msgData } = await request('POST', `${base}/messages`, { body: { text: CALL_LEAVE_PROMPT } });
                const { data: stopData } = await request('POST', `${base}/stop`, { body: {} });
                const leaveCommandId = msgData?.command?.id;
                const stopCommandId = stopData?.command?.id;
                const status = stopData?.instance?.status ?? msgData?.instance?.status;
                return emit({
                    ok: true,
                    action: 'call.leave',
                    target: target.raw,
                    stopped: true,
                    ...(leaveCommandId !== undefined ? { commandId: leaveCommandId } : {}),
                    ...(stopCommandId !== undefined ? { stopCommandId } : {}),
                    ...(status !== undefined ? { status } : {}),
                });
            }

            const agentId = await resolveEnvAgent(target.id, target.agent, { createIfMissing: false });
            const base = `/v1/environments/${encodeURIComponent(target.id)}/agents/${encodeURIComponent(agentId)}`;
            const { data: msgData } = await request('POST', `${base}/messages`, { body: { text: CALL_LEAVE_PROMPT } });
            const { data: stopData } = await request('POST', `${base}/stop`, { body: {} });
            const status = stopData?.state ?? stopData?.status ?? msgData?.state ?? msgData?.status;
            return emit({
                ok: true,
                action: 'call.leave',
                target: target.raw,
                agentId,
                stopped: true,
                ...(status !== undefined ? { status } : {}),
            });
        }
        if (verb === 'status') {
            const targetRaw = positionals[2];
            if (!targetRaw)
                throw usageError('usage: commandagi fleet call status <target> [--json]');
            const target = requireRemoteTarget(parseTarget(targetRaw));

            if (target.kind === 'computatrum') {
                const { data } = await request('GET', `/v1/computatrums/${encodeURIComponent(target.id)}`);
                const instance = data?.instance ?? data ?? {};
                return emit({
                    ok: true,
                    action: 'call.status',
                    target: target.raw,
                    status: instance?.status ?? 'unknown',
                    waitingRequest: instance?.waitingRequest ?? null,
                    ...(instance?.messages !== undefined ? { messages: instance.messages } : {}),
                });
            }

            const agentId = await resolveEnvAgent(target.id, target.agent, { createIfMissing: false });
            const { data } = await request('GET', `/v1/environments/${encodeURIComponent(target.id)}/agents/${encodeURIComponent(agentId)}/messages`);
            return emit({
                ok: true,
                action: 'call.status',
                target: target.raw,
                agentId,
                status: data?.state ?? data?.status ?? 'unknown',
                ...(Array.isArray(data?.messages) ? { messages: data.messages } : {}),
            });
        }
        throw usageError(`unknown fleet call command "${verb ?? ''}" (expected join | leave | status)`);
    }

    // 7. Environments: fleet env ls | boot <template> [--name <n>] [--seed <s>] [--place <p>] [--idle-ttl <sec>] | fork <id> [--name <n>] [--place <p>] [--idle-ttl <sec>] | rm <id> [--json]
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
                throw usageError('usage: commandagi fleet env boot <template> [--name <n>] [--seed <s>] [--place <p>] [--idle-ttl <sec>] [--json]');
            const body = { template };
            if (flags.name !== undefined)
                body.name = flags.name;
            if (flags.seed !== undefined)
                body.seed = parseSeedValue(flags.seed);
            if (flags.place !== undefined)
                body.place = flags.place;
            if (flags['idle-ttl'] !== undefined)
                body.idle_ttl = parseNumberFlag(flags['idle-ttl'], 'idle-ttl', { min: 0, allowZero: true });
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
                throw usageError('usage: commandagi fleet env fork <id> [--name <n>] [--place <p>] [--idle-ttl <sec>] [--json]');
            const body = {};
            if (flags.name !== undefined)
                body.name = flags.name;
            if (flags.place !== undefined)
                body.place = flags.place;
            if (flags['idle-ttl'] !== undefined)
                body.idle_ttl = parseNumberFlag(flags['idle-ttl'], 'idle-ttl', { min: 0, allowZero: true });
            const { data } = await request('POST', `/v1/environments/${encodeURIComponent(id)}/fork`, { body });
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
        return emit({
            ok: true,
            ...(data?.default !== undefined ? { default: data.default } : {}),
            harnesses,
            count: harnesses.length,
        });
    }

    throw usageError(`unknown fleet command "${sub}"\n${FLEET_USAGE}`);
}

export const promptCli = (argv = [], opts = {}) => fleetCli(['prompt', ...argv], opts);
export const screenCli = (argv = [], opts = {}) => fleetCli(['screen', ...argv], opts);
export const replyCli = (argv = [], opts = {}) => fleetCli(['reply', ...argv], opts);
export const stopCli = (argv = [], opts = {}) => fleetCli(['stop', ...argv], opts);
export const callCli = (argv = [], opts = {}) => fleetCli(['call', ...argv], opts);

/**
 * Programmatic wrapper around `fleetCli` that captures structured JSON output
 * (and raw screen image payload + metadata for `screen`) without writing to
 * stdout/stderr or mutating `process.exitCode`.
 *
 * Returns `{ ok, exitCode, data, image?: { base64, mimeType, bytes, meta } }`.
 */
export async function runFleetAction(argv = [], opts = {}) {
    let captured;
    let capturedText = '';
    let exitCode = 0;
    let returned;
    try {
        returned = await fleetCli(argv, {
            ...opts,
            write: v => { captured = v; },
            writeText: t => { capturedText += String(t); },
            setExitCode: code => { exitCode = code; },
        });
    }
    catch (e) {
        const code = Number.isInteger(e?.exitCode) ? e.exitCode : 1;
        return {
            ok: false,
            exitCode: code,
            data: {
                ok: false,
                error: e?.message ?? String(e),
                code: e?.code ?? 'error',
                ...(e?.status !== undefined ? { status: e.status } : {}),
            },
        };
    }

    const data = captured !== undefined
        ? captured
        : (returned !== undefined
            ? returned
            : (capturedText ? { ok: exitCode === 0, text: capturedText.trimEnd() } : { ok: exitCode === 0 }));
    const ok = Boolean(data && typeof data === 'object' && 'ok' in data ? data.ok : exitCode === 0);
    const finalExitCode = exitCode !== 0 ? exitCode : (ok ? 0 : 1);

    let image;
    if (String(argv?.[0] ?? '') === 'screen' && ok && data && typeof data === 'object') {
        const rawCt = String(data.contentType ?? '').split(';')[0].trim().toLowerCase();
        const encoded = typeof data.base64 === 'string' && data.base64.length > 0 ? data.base64
            : typeof data.png === 'string' && data.png.length > 0 ? data.png
            : typeof data.image === 'string' && data.image.length > 0 ? data.image
            : null;
        if (encoded) {
            const dataUrlMatch = /^data:([^;,]+);base64,(.+)$/is.exec(encoded);
            const base64 = dataUrlMatch ? dataUrlMatch[2] : encoded;
            const mimeType = dataUrlMatch
                ? dataUrlMatch[1].trim().toLowerCase()
                : (rawCt.startsWith('image/') ? rawCt : 'image/png');
            const bytes = typeof data.bytes === 'number' && Number.isFinite(data.bytes)
                ? data.bytes
                : Buffer.from(base64, 'base64').length;
            const { base64: _b64, png: _png, image: _img, ...meta } = data;
            image = { base64, mimeType, bytes, meta };
        }
    }

    return image
        ? { ok, exitCode: finalExitCode, data, image }
        : { ok, exitCode: finalExitCode, data };
}

/**
 * Universal Code-Mode Sandbox Runner (zero external dependencies).
 *
 * Executes bounded JavaScript (Node ESM), Python, or Bash scripts inside an
 * isolated scratch directory with:
 * - strict runtime validation (`node`, `python`, `bash`)
 * - clamped timeout enforcement (`SIGTERM` → `SIGKILL` on the process group)
 * - minimal clean environment (host env secrets are never inherited)
 * - per-stream output byte caps with `truncated` signaling
 * - automatic secret redaction (plain, URL-encoded, base64, base64url, and JSON-escaped forms)
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const CODE_MODE_RUNTIMES = Object.freeze(['node', 'python', 'bash']);
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 65_536;

const MIN_TIMEOUT_MS = 1_000;
const MIN_SECRET_LENGTH = 6;
const KILL_GRACE_MS = 250;
const REDACT_LOOKAHEAD_BYTES = 4_096;
const MAX_LOOKAHEAD_BYTES = 65_536;
const REDACTED = '[REDACTED]';

const DANGEROUS_ENV_KEY_RE = /^(?:NODE_OPTIONS|LD_.*|DYLD_.*|PYTHON.*|BASH_ENV|ENV|PATH|HOME|TMPDIR|PLAYBOOK_.*|CODE_EXEC_.*)$/i;
const FORBIDDEN_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_INTERNAL_ENV_KEYS = new Set([
    'PLAYBOOK_NAME',
    'PLAYBOOK_DIR',
    'PLAYBOOK_ARGS_JSON',
    'CODE_EXEC_ARGS_JSON',
]);

/**
 * Return true if `key` is a dangerous loader/runtime or reserved internal env var
 * that must not be overridden by caller-supplied `env`.
 */
export function isDangerousEnvKey(key) {
    return typeof key === 'string' && (FORBIDDEN_ENV_KEYS.has(key) || DANGEROUS_ENV_KEY_RE.test(key));
}

/**
 * Return a shallow copy of `env` with dangerous loader/runtime and reserved
 * internal env keys stripped (case-insensitive check).
 */
export function stripDangerousEnvKeys(env) {
    const out = {};
    if (!env || typeof env !== 'object' || Array.isArray(env))
        return out;
    for (const [key, value] of Object.entries(env)) {
        if (value === undefined || value === null)
            continue;
        if (isDangerousEnvKey(key))
            continue;
        out[key] = String(value);
    }
    return out;
}

const RUNTIME_SPEC = Object.freeze({
    node: { filename: 'script.mjs', command: () => process.execPath },
    python: { filename: 'script.py', command: () => 'python3' },
    bash: { filename: 'script.sh', command: () => 'bash' },
});

function buildSecretVariants(secretValues = []) {
    const variants = new Set();
    if (!Array.isArray(secretValues) || secretValues.length === 0)
        return [];
    for (const raw of secretValues) {
        if (typeof raw !== 'string' || raw.length < MIN_SECRET_LENGTH)
            continue;
        variants.add(raw);
        const urlEncoded = encodeURIComponent(raw);
        if (urlEncoded.length >= MIN_SECRET_LENGTH)
            variants.add(urlEncoded);
        const buf = Buffer.from(raw, 'utf8');
        const base64 = buf.toString('base64');
        if (base64.length >= MIN_SECRET_LENGTH)
            variants.add(base64);
        const base64url = buf.toString('base64url');
        if (base64url.length >= MIN_SECRET_LENGTH)
            variants.add(base64url);
        const jsonEscaped = JSON.stringify(raw).slice(1, -1);
        if (jsonEscaped.length >= MIN_SECRET_LENGTH)
            variants.add(jsonEscaped);
    }
    // Replace longest forms first so shorter substrings do not leave fragments.
    return [...variants].sort((a, b) => b.length - a.length);
}

/**
 * Redact known secret values from `text`, replacing plain, URL-encoded, base64,
 * base64url, and JSON-escaped forms with `[REDACTED]`. Secrets shorter than 6
 * characters are ignored to avoid corrupting ordinary output.
 */
export function redactSecrets(text, secretValues = []) {
    if (text === null || text === undefined)
        return '';
    let out = String(text);
    if (!out)
        return out;

    const sorted = buildSecretVariants(secretValues);
    if (sorted.length === 0)
        return out;

    for (const secret of sorted) {
        if (out.includes(secret))
            out = out.split(secret).join(REDACTED);
    }
    return out;
}

function sliceUtf8Bytes(str, maxBytes) {
    const buf = Buffer.from(str, 'utf8');
    if (buf.length <= maxBytes)
        return { text: str, sliced: false };
    let end = maxBytes;
    // Do not split a multi-byte UTF-8 character (skip continuation bytes 0b10xxxxxx).
    while (end > 0 && (buf[end] & 0xc0) === 0x80)
        end--;
    return { text: buf.subarray(0, end).toString('utf8'), sliced: true };
}

function clampTimeoutMs(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return DEFAULT_TIMEOUT_MS;
    return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(value)));
}

function normalizeMaxOutputBytes(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
        return DEFAULT_MAX_OUTPUT_BYTES;
    return Math.max(1, Math.round(value));
}

function killChildTree(child, signal) {
    if (!child || child.pid === undefined)
        return;
    if (process.platform !== 'win32') {
        try {
            process.kill(-child.pid, signal);
            return;
        }
        catch {
            // Process group may already be gone; fall back to direct child signal.
        }
    }
    try {
        child.kill(signal);
    }
    catch {
        // Process already exited.
    }
}

/**
 * Execute a bounded script in an isolated temp workspace.
 *
 * @param {object} options
 * @param {'node'|'python'|'bash'} [options.runtime='node']
 * @param {string} options.code
 * @param {string|null} [options.cwd=null]
 * @param {number} [options.timeoutMs=30000]
 * @param {number} [options.maxOutputBytes=65536]
 * @param {Record<string, string>} [options.env={}]
 * @param {Record<string, string>} [options.internalEnv={}]
 * @param {string[]} [options.secretValues=[]]
 */
export async function executeCodeMode({
    runtime = 'node',
    code,
    cwd = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
    env = {},
    internalEnv = {},
    secretValues = [],
} = {}) {
    if (!CODE_MODE_RUNTIMES.includes(runtime))
        throw Error(`Unsupported code-mode runtime "${String(runtime)}"; expected one of: ${CODE_MODE_RUNTIMES.join(', ')}`);
    if (typeof code !== 'string' || !code.trim())
        throw Error('code must be a non-empty string');

    const effectiveTimeoutMs = clampTimeoutMs(timeoutMs);
    const effectiveMaxBytes = normalizeMaxOutputBytes(maxOutputBytes);
    const longestVariantLen = buildSecretVariants(secretValues)[0]?.length ?? 0;
    const lookaheadBytes = Math.min(MAX_LOOKAHEAD_BYTES, Math.max(REDACT_LOOKAHEAD_BYTES, longestVariantLen));
    const captureMaxBytes = effectiveMaxBytes + lookaheadBytes;
    const spec = RUNTIME_SPEC[runtime];

    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'commandagi-code-mode-'));
    const workDir = typeof cwd === 'string' && cwd.length > 0 ? cwd : tempDir;
    const scriptPath = path.join(tempDir, spec.filename);
    const start = Date.now();

    try {
        await writeFile(scriptPath, code, 'utf8');

        const childEnv = {
            PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
            HOME: workDir,
            TMPDIR: tempDir,
            LANG: process.env.LANG || 'C.UTF-8',
            NO_COLOR: '1',
        };
        const safeCallerEnv = stripDangerousEnvKeys(env);
        for (const [key, value] of Object.entries(safeCallerEnv)) {
            childEnv[key] = value;
        }
        if (internalEnv && typeof internalEnv === 'object' && !Array.isArray(internalEnv)) {
            for (const [key, value] of Object.entries(internalEnv)) {
                if (value !== undefined && value !== null && RESERVED_INTERNAL_ENV_KEYS.has(key))
                    childEnv[key] = String(value);
            }
        }

        const result = await new Promise(resolve => {
            const stdoutChunks = [];
            const stderrChunks = [];
            let stdoutBytes = 0;
            let stderrBytes = 0;
            let rawTruncated = false;
            let timedOut = false;
            let settled = false;
            let killTimer = null;

            const finish = (exitCode, spawnError = null) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timeoutTimer);
                if (killTimer)
                    clearTimeout(killTimer);
                const durationMs = Date.now() - start;
                const rawStdout = Buffer.concat(stdoutChunks).toString('utf8');
                const rawStderr = spawnError
                    ? spawnError.message
                    : Buffer.concat(stderrChunks).toString('utf8');
                const redactedStdout = redactSecrets(rawStdout, secretValues);
                const redactedStderr = redactSecrets(rawStderr, secretValues);
                const stdoutOut = sliceUtf8Bytes(redactedStdout, effectiveMaxBytes);
                const stderrOut = sliceUtf8Bytes(redactedStderr, effectiveMaxBytes);
                resolve({
                    ok: exitCode === 0 && !timedOut && !spawnError,
                    runtime,
                    exitCode,
                    timedOut,
                    durationMs,
                    stdout: stdoutOut.text,
                    stderr: stderrOut.text,
                    truncated: rawTruncated || stdoutOut.sliced || stderrOut.sliced,
                });
            };

            const child = spawn(spec.command(), [scriptPath], {
                cwd: workDir,
                env: childEnv,
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: process.platform !== 'win32',
            });

            const timeoutTimer = setTimeout(() => {
                timedOut = true;
                killChildTree(child, 'SIGTERM');
                killTimer = setTimeout(() => {
                    killChildTree(child, 'SIGKILL');
                }, KILL_GRACE_MS);
                killTimer.unref?.();
            }, effectiveTimeoutMs);
            timeoutTimer.unref?.();

            child.stdout.on('data', chunk => {
                const remaining = captureMaxBytes - stdoutBytes;
                if (remaining <= 0) {
                    rawTruncated = true;
                    return;
                }
                if (chunk.length > remaining) {
                    stdoutChunks.push(chunk.subarray(0, remaining));
                    stdoutBytes += remaining;
                    rawTruncated = true;
                }
                else {
                    stdoutChunks.push(chunk);
                    stdoutBytes += chunk.length;
                }
            });

            child.stderr.on('data', chunk => {
                const remaining = captureMaxBytes - stderrBytes;
                if (remaining <= 0) {
                    rawTruncated = true;
                    return;
                }
                if (chunk.length > remaining) {
                    stderrChunks.push(chunk.subarray(0, remaining));
                    stderrBytes += remaining;
                    rawTruncated = true;
                }
                else {
                    stderrChunks.push(chunk);
                    stderrBytes += chunk.length;
                }
            });

            child.on('error', err => {
                finish(-1, err);
            });

            child.on('close', exitCode => {
                finish(exitCode ?? (timedOut ? -1 : 1));
            });
        });

        return result;
    }
    finally {
        await rm(tempDir, { recursive: true, force: true });
    }
}

/**
 * Universal Code-Mode Sandbox Runner (zero external dependencies).
 *
 * Executes bounded JavaScript (Node ESM), Python, or Bash scripts inside an
 * isolated scratch directory with:
 * - strict runtime validation (`node`, `python`, `bash`)
 * - clamped timeout enforcement (`SIGTERM` → `SIGKILL` on the process group)
 * - minimal clean environment (host env secrets are never inherited)
 * - per-stream output byte caps with `truncated` signaling
 * - automatic secret redaction (plain, URL-encoded, and base64 forms)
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
const REDACTED = '[REDACTED]';

const RUNTIME_SPEC = Object.freeze({
    node: { filename: 'script.mjs', command: () => process.execPath },
    python: { filename: 'script.py', command: () => 'python3' },
    bash: { filename: 'script.sh', command: () => 'bash' },
});

/**
 * Redact known secret values from `text`, replacing plain, URL-encoded, and
 * base64 forms with `[REDACTED]`. Secrets shorter than 6 characters are ignored
 * to avoid corrupting ordinary output.
 */
export function redactSecrets(text, secretValues = []) {
    if (text === null || text === undefined)
        return '';
    let out = String(text);
    if (!out || !Array.isArray(secretValues) || secretValues.length === 0)
        return out;

    const variants = new Set();
    for (const raw of secretValues) {
        if (typeof raw !== 'string' || raw.length < MIN_SECRET_LENGTH)
            continue;
        variants.add(raw);
        const urlEncoded = encodeURIComponent(raw);
        if (urlEncoded.length >= MIN_SECRET_LENGTH)
            variants.add(urlEncoded);
        const base64 = Buffer.from(raw, 'utf8').toString('base64');
        if (base64.length >= MIN_SECRET_LENGTH)
            variants.add(base64);
    }

    if (variants.size === 0)
        return out;

    // Replace longest forms first so shorter substrings do not leave fragments.
    const sorted = [...variants].sort((a, b) => b.length - a.length);
    for (const secret of sorted) {
        if (out.includes(secret))
            out = out.split(secret).join(REDACTED);
    }
    return out;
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
 * @param {string[]} [options.secretValues=[]]
 */
export async function executeCodeMode({
    runtime = 'node',
    code,
    cwd = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
    env = {},
    secretValues = [],
} = {}) {
    if (!CODE_MODE_RUNTIMES.includes(runtime))
        throw Error(`Unsupported code-mode runtime "${String(runtime)}"; expected one of: ${CODE_MODE_RUNTIMES.join(', ')}`);
    if (typeof code !== 'string' || !code.trim())
        throw Error('code must be a non-empty string');

    const effectiveTimeoutMs = clampTimeoutMs(timeoutMs);
    const effectiveMaxBytes = normalizeMaxOutputBytes(maxOutputBytes);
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
        if (env && typeof env === 'object') {
            for (const [key, value] of Object.entries(env)) {
                if (value !== undefined && value !== null)
                    childEnv[key] = String(value);
            }
        }

        const result = await new Promise(resolve => {
            const stdoutChunks = [];
            const stderrChunks = [];
            let stdoutBytes = 0;
            let stderrBytes = 0;
            let truncated = false;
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
                resolve({
                    ok: exitCode === 0 && !timedOut && !spawnError,
                    runtime,
                    exitCode,
                    timedOut,
                    durationMs,
                    stdout: redactSecrets(rawStdout, secretValues),
                    stderr: redactSecrets(rawStderr, secretValues),
                    truncated,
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
                const remaining = effectiveMaxBytes - stdoutBytes;
                if (remaining <= 0) {
                    truncated = true;
                    return;
                }
                if (chunk.length > remaining) {
                    stdoutChunks.push(chunk.subarray(0, remaining));
                    stdoutBytes += remaining;
                    truncated = true;
                }
                else {
                    stdoutChunks.push(chunk);
                    stdoutBytes += chunk.length;
                }
            });

            child.stderr.on('data', chunk => {
                const remaining = effectiveMaxBytes - stderrBytes;
                if (remaining <= 0) {
                    truncated = true;
                    return;
                }
                if (chunk.length > remaining) {
                    stderrChunks.push(chunk.subarray(0, remaining));
                    stderrBytes += remaining;
                    truncated = true;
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

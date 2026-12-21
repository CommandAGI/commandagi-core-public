/**
 * Drive-backed reusable playbooks and skills runner (zero external dependencies).
 *
 * Playbooks live at `<driveDir>/skills/<name>/SKILL.md` with optional executable
 * entrypoints:
 *   - `run.mjs` → `node`
 *   - `run.py`  → `python`
 *   - `run.sh`  → `bash`
 *
 * Executable playbooks run inside the bounded code-mode sandbox (`./code-mode.mjs`)
 * with `PLAYBOOK_ARGS_JSON` passed via environment, timeout enforcement, output
 * caps, and automatic secret redaction.
 *
 * Also exports `playbookCli` and `profileCli` for CommandAGI's agent-first CLI.
 */
import { constants as fsConstants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
    CODE_MODE_RUNTIMES,
    DEFAULT_MAX_OUTPUT_BYTES,
    DEFAULT_TIMEOUT_MS,
    executeCodeMode,
    stripDangerousEnvKeys,
} from './code-mode.mjs';
import { listProfiles, openProfileSession, readProfile } from './profiles.mjs';
import { resolveSecretRefs } from './secret-refs.mjs';

const SKILLS_SUBDIR = 'skills';
const SKILL_FILENAME = 'SKILL.md';
export const PLAYBOOK_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FORBIDDEN_FRONTMATTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const OPEN_NOFOLLOW_FLAGS = process.platform !== 'win32'
    ? fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW
    : fsConstants.O_RDONLY;

const ENTRYPOINTS = Object.freeze([
    { file: 'run.mjs', runtime: 'node' },
    { file: 'run.py', runtime: 'python' },
    { file: 'run.sh', runtime: 'bash' },
]);

const FRONTMATTER_KEYS = Object.freeze([
    'name',
    'description',
    'runtime',
    'profile',
    'timeoutMs',
    'inputs',
]);

const PLAYBOOK_BOOLEAN_FLAGS = new Set(['json', 'help']);
const PLAYBOOK_VALUED_FLAGS = new Set(['args', 'dir', 'timeout']);
const PROFILE_BOOLEAN_FLAGS = new Set(['json', 'wait', 'help']);
const PROFILE_VALUED_FLAGS = new Set(['dir', 'harness']);

export const PLAYBOOK_USAGE = `commandagi playbook [ls] [--dir <driveDir>] [--json]
commandagi playbook show <name> [--dir <driveDir>] [--json]
commandagi playbook run <name> [--args '<json>'] [--dir <driveDir>] [--timeout <ms>] [--json]`;

export const PROFILE_USAGE = `commandagi profile [ls] [--dir <driveDir>] [--json]
commandagi profile show <id> [--dir <driveDir>] [--json]
commandagi profile open <id> <task> [--wait] [--harness <h>] [--dir <driveDir>] [--json]`;

function usageError(message) {
    return Object.assign(new Error(message), { exitCode: 2 });
}

function defaultWrite(value) {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function defaultSetExitCode(code) {
    process.exitCode = code;
}

function skillsDirOf(driveDir) {
    if (typeof driveDir !== 'string' || !driveDir.trim())
        throw new Error('driveDir must be a non-empty string');
    return path.resolve(driveDir, SKILLS_SUBDIR);
}

function assertValidPlaybookName(name) {
    if (typeof name !== 'string' || !PLAYBOOK_NAME_PATTERN.test(name))
        throw new Error(`invalid playbook name "${name}": expected /^[a-z0-9][a-z0-9._-]{0,63}$/`);
    return name;
}

function playbookDirOf(driveDir, name) {
    assertValidPlaybookName(name);
    const skillsDir = skillsDirOf(driveDir);
    const dir = path.resolve(skillsDir, name);
    if (path.dirname(dir) !== skillsDir || !dir.startsWith(skillsDir + path.sep))
        throw new Error(`invalid playbook name "${name}": escapes skills directory`);
    return { skillsDir, dir };
}

function stripInlineComment(raw) {
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (inDouble) {
            if (ch === '\\')
                escaped = true;
            else if (ch === '"')
                inDouble = false;
            continue;
        }
        if (inSingle) {
            if (ch === "'") {
                if (raw[i + 1] === "'")
                    i++;
                else
                    inSingle = false;
            }
            continue;
        }
        if (ch === '"') {
            inDouble = true;
        }
        else if (ch === "'") {
            inSingle = true;
        }
        else if (ch === '#' && i > 0 && /\s/.test(raw[i - 1])) {
            return raw.slice(0, i).trim();
        }
    }
    return raw.trim();
}

function splitInlineArrayItems(inner) {
    const items = [];
    let current = '';
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (escaped) {
            current += ch;
            escaped = false;
            continue;
        }
        if (inDouble) {
            current += ch;
            if (ch === '\\')
                escaped = true;
            else if (ch === '"')
                inDouble = false;
            continue;
        }
        if (inSingle) {
            current += ch;
            if (ch === "'") {
                if (inner[i + 1] === "'") {
                    current += inner[++i];
                }
                else {
                    inSingle = false;
                }
            }
            continue;
        }
        if (ch === '"') {
            inDouble = true;
            current += ch;
        }
        else if (ch === "'") {
            inSingle = true;
            current += ch;
        }
        else if (ch === ',') {
            const trimmed = current.trim();
            if (trimmed)
                items.push(parseScalar(trimmed));
            current = '';
        }
        else {
            current += ch;
        }
    }
    const tail = current.trim();
    if (tail)
        items.push(parseScalar(tail));
    return items;
}

function assertSafeFrontmatterKey(key) {
    if (FORBIDDEN_FRONTMATTER_KEYS.has(key))
        throw new Error(`forbidden frontmatter key "${key}"`);
    return key;
}

function assertNoForbiddenKeys(value) {
    if (!value || typeof value !== 'object')
        return value;
    if (Array.isArray(value)) {
        for (const item of value)
            assertNoForbiddenKeys(item);
        return value;
    }
    for (const key of Object.keys(value)) {
        assertSafeFrontmatterKey(key);
        assertNoForbiddenKeys(value[key]);
    }
    return value;
}

function parseScalar(raw) {
    const value = stripInlineComment(raw);
    if (value === '')
        return '';
    if (value === 'null' || value === '~')
        return null;
    if (value === 'true')
        return true;
    if (value === 'false')
        return false;
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
        try {
            return JSON.parse(value);
        }
        catch {
            return value.slice(1, -1);
        }
    }
    if (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
        return value.slice(1, -1).replace(/''/g, "'");
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))
        return Number(value);
    if (value.startsWith('[') && value.endsWith(']')) {
        try {
            return assertNoForbiddenKeys(JSON.parse(value));
        }
        catch (err) {
            if (err instanceof Error && err.message.startsWith('forbidden frontmatter key'))
                throw err;
            const inner = value.slice(1, -1).trim();
            return inner ? splitInlineArrayItems(inner) : [];
        }
    }
    if (value.startsWith('{') && value.endsWith('}')) {
        try {
            return assertNoForbiddenKeys(JSON.parse(value));
        }
        catch (err) {
            if (err instanceof Error && err.message.startsWith('forbidden frontmatter key'))
                throw err;
            return value;
        }
    }
    return value;
}

function parseIndentedBlock(lines, startIndex, parentIndent) {
    let i = startIndex;
    while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith('#')))
        i++;
    if (i >= lines.length)
        return { value: null, nextIndex: i };

    const firstIndent = lines[i].match(/^[ \t]*/)[0].length;
    if (firstIndent <= parentIndent)
        return { value: null, nextIndex: i };

    const isList = lines[i].trimStart().startsWith('-');
    if (isList) {
        const items = [];
        while (i < lines.length) {
            const line = lines[i];
            if (!line.trim() || line.trim().startsWith('#')) {
                i++;
                continue;
            }
            const indent = line.match(/^[ \t]*/)[0].length;
            if (indent <= parentIndent)
                break;
            const trimmed = line.trimStart();
            if (!trimmed.startsWith('- ') && trimmed !== '-')
                break;
            const rest = trimmed === '-' ? '' : trimmed.slice(2).trim();
            i++;

            const kvMatch = rest ? /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(rest) : null;
            if (kvMatch) {
                const obj = {};
                obj[assertSafeFrontmatterKey(kvMatch[1])] = kvMatch[2] !== undefined && kvMatch[2].trim() !== ''
                    ? parseScalar(kvMatch[2])
                    : null;
                while (i < lines.length) {
                    const sub = lines[i];
                    if (!sub.trim() || sub.trim().startsWith('#')) {
                        i++;
                        continue;
                    }
                    const subIndent = sub.match(/^[ \t]*/)[0].length;
                    if (subIndent <= indent)
                        break;
                    const subKv = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(sub.trim());
                    if (!subKv)
                        break;
                    obj[assertSafeFrontmatterKey(subKv[1])] = subKv[2] !== undefined && subKv[2].trim() !== ''
                        ? parseScalar(subKv[2])
                        : null;
                    i++;
                }
                items.push(obj);
            }
            else {
                items.push(parseScalar(rest));
            }
        }
        return { value: items, nextIndex: i };
    }

    const map = {};
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim() || line.trim().startsWith('#')) {
            i++;
            continue;
        }
        const indent = line.match(/^[ \t]*/)[0].length;
        if (indent <= parentIndent)
            break;
        const kv = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(line.trim());
        if (!kv) {
            i++;
            continue;
        }
        const key = assertSafeFrontmatterKey(kv[1]);
        const rawVal = kv[2] ?? '';
        if (rawVal.trim() === '') {
            const nested = parseIndentedBlock(lines, i + 1, indent);
            map[key] = nested.value;
            i = nested.nextIndex;
        }
        else {
            map[key] = parseScalar(rawVal);
            i++;
        }
    }
    return { value: map, nextIndex: i };
}

/**
 * Lightweight YAML frontmatter parser for `--- ... ---` blocks in `SKILL.md`.
 * Supports `name`, `description`, `runtime`, `profile`, `timeoutMs`, and `inputs`
 * (as well as simple scalar/list/map keys). Returns `{ meta, body }`.
 */
export function parseFrontmatter(md) {
    const text = typeof md === 'string' ? md.replace(/^\uFEFF/, '') : '';
    const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/.exec(text);
    if (!match)
        return { meta: {}, body: text };

    const rawBlock = match[1];
    const body = text.slice(match[0].length);
    const lines = rawBlock.split(/\r?\n/);
    const meta = {};

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim() || line.trim().startsWith('#')) {
            i++;
            continue;
        }
        const indent = line.match(/^[ \t]*/)[0].length;
        const kv = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(line.trim());
        if (!kv) {
            i++;
            continue;
        }
        const key = assertSafeFrontmatterKey(kv[1]);
        const rawVal = kv[2] ?? '';
        if (rawVal.trim() === '') {
            const nested = parseIndentedBlock(lines, i + 1, indent);
            meta[key] = nested.value;
            i = nested.nextIndex;
        }
        else {
            meta[key] = parseScalar(rawVal);
            i++;
        }
    }

    if (meta.timeoutMs !== undefined && meta.timeoutMs !== null) {
        const num = Number(meta.timeoutMs);
        if (Number.isFinite(num))
            meta.timeoutMs = num;
    }

    // Ensure string fields declared in the schema keep string type when numeric-looking.
    for (const key of FRONTMATTER_KEYS) {
        if (key === 'name' || key === 'description' || key === 'runtime' || key === 'profile') {
            if (meta[key] !== undefined && meta[key] !== null && typeof meta[key] !== 'string')
                meta[key] = String(meta[key]);
        }
    }

    return { meta, body };
}

async function detectEntrypoint(dir, meta) {
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    }
    catch {
        entries = [];
    }
    const fileNames = new Set(entries.filter(e => e.isFile()).map(e => e.name));
    for (const candidate of ENTRYPOINTS) {
        if (fileNames.has(candidate.file)) {
            return {
                entrypoint: path.join(dir, candidate.file),
                runtime: candidate.runtime,
            };
        }
    }
    const fallbackRuntime = typeof meta?.runtime === 'string' && CODE_MODE_RUNTIMES.includes(meta.runtime)
        ? meta.runtime
        : null;
    return { entrypoint: null, runtime: fallbackRuntime };
}

async function assertContainedRealpath(parentDir, childPath, label) {
    const parentReal = await realpath(parentDir);
    const childReal = await realpath(childPath);
    if (!childReal.startsWith(parentReal + path.sep))
        throw new Error(`invalid ${label}: escapes allowed directory`);
    return childReal;
}

async function readContainedFile(parentReal, filePath, label) {
    await assertContainedRealpath(parentReal, filePath, label);
    const safePath = path.join(parentReal, path.basename(filePath));
    let fh;
    try {
        fh = await open(safePath, OPEN_NOFOLLOW_FLAGS);
        const st = await fh.stat();
        if (!st.isFile())
            throw new Error(`invalid ${label}: must be a regular file`);
        return await fh.readFile('utf8');
    }
    finally {
        await fh?.close();
    }
}

/**
 * Scan `<driveDir>/skills/*\/SKILL.md`, detect optional executable entrypoints
 * (`run.mjs` → `node`, `run.py` → `python`, `run.sh` → `bash`), and return
 * `{ playbooks, errors }` sorted by `name`.
 */
export async function listPlaybooks(driveDir) {
    const skillsDir = skillsDirOf(driveDir);
    let entries;
    try {
        entries = await readdir(skillsDir, { withFileTypes: true });
    }
    catch (err) {
        if (err && err.code === 'ENOENT')
            return { playbooks: [], errors: [] };
        throw err;
    }

    const playbooks = [];
    const errors = [];
    for (const entry of entries) {
        if (!entry.isDirectory())
            continue;
        const dirName = entry.name;
        const dir = path.join(skillsDir, dirName);
        const skillPath = path.join(dir, SKILL_FILENAME);
        try {
            assertValidPlaybookName(dirName);
            const dirReal = await assertContainedRealpath(skillsDir, dir, `playbook "${dirName}"`);
            const raw = await readContainedFile(dirReal, skillPath, `playbook "${dirName}" SKILL.md`);
            const { meta, body } = parseFrontmatter(raw);
            const { entrypoint, runtime } = await detectEntrypoint(dirReal, meta);
            const publicEntrypoint = entrypoint ? path.join(dir, path.basename(entrypoint)) : null;
            if (entrypoint)
                await assertContainedRealpath(dirReal, entrypoint, `playbook "${dirName}" entrypoint`);
            playbooks.push({
                name: dirName,
                dir,
                skillPath,
                meta,
                body,
                entrypoint: publicEntrypoint,
                runtime,
            });
        }
        catch (err) {
            if (err && err.code === 'ENOENT')
                continue;
            errors.push({ name: dirName, path: skillPath, error: err?.message ?? String(err) });
        }
    }

    playbooks.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { playbooks, errors };
}

/**
 * Read a single playbook at `<driveDir>/skills/<name>/SKILL.md` with path-traversal protection.
 * Returns `{ name, dir, skillPath, meta, body, entrypoint, runtime }`.
 */
export async function readPlaybook(driveDir, name) {
    const { playbook } = await readPlaybookInternal(driveDir, name, false);
    return playbook;
}

/**
 * Read a single playbook and its entrypoint source (if any) under one verified
 * containment check and `O_NOFOLLOW` open, eliminating TOCTOU between inspection
 * and execution.
 */
export async function readPlaybookWithCode(driveDir, name) {
    return readPlaybookInternal(driveDir, name, true);
}

async function readPlaybookInternal(driveDir, name, loadCode) {
    const { skillsDir, dir } = playbookDirOf(driveDir, name);
    const skillPath = path.join(dir, SKILL_FILENAME);
    if (path.dirname(skillPath) !== dir)
        throw new Error(`invalid playbook name "${name}": escapes playbook directory`);

    const dirReal = await assertContainedRealpath(skillsDir, dir, `playbook "${name}"`);
    const raw = await readContainedFile(dirReal, skillPath, `playbook "${name}" SKILL.md`);

    const { meta, body } = parseFrontmatter(raw);
    const { entrypoint, runtime } = await detectEntrypoint(dirReal, meta);
    const publicEntrypoint = entrypoint ? path.join(dir, path.basename(entrypoint)) : null;
    let entrypointCode = null;
    if (entrypoint) {
        if (loadCode) {
            entrypointCode = await readContainedFile(dirReal, entrypoint, `playbook "${name}" entrypoint`);
        }
        else {
            await assertContainedRealpath(dirReal, entrypoint, `playbook "${name}" entrypoint`);
        }
    }

    return {
        playbook: {
            name,
            dir,
            skillPath,
            meta,
            body,
            entrypoint: publicEntrypoint,
            runtime,
        },
        entrypointCode,
    };
}

/**
 * Read and execute a playbook's entrypoint script (`run.mjs`, `run.py`, or `run.sh`)
 * via `executeCodeMode`, passing `PLAYBOOK_ARGS_JSON` in `internalEnv` with timeout clamping,
 * output byte caps, and automatic secret redaction.
 *
 * Accepts optional `playbook` and `entrypointCode` from `readPlaybookWithCode` to avoid
 * re-reading the entrypoint from disk (eliminating TOCTOU).
 */
export async function runPlaybook(driveDir, name, {
    args = {},
    env = {},
    secretValues = [],
    secrets,
    secretEnv,
    secretsFile,
    allowMissingSecrets = false,
    timeoutMs,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
    cwd = null,
    execute = executeCodeMode,
    playbook: preloadedPlaybook = null,
    entrypointCode: preloadedCode = null,
} = {}) {
    let playbook = preloadedPlaybook;
    let code = typeof preloadedCode === 'string' ? preloadedCode : null;

    if (!playbook || code === null) {
        const loaded = await readPlaybookInternal(driveDir, name, true);
        playbook = loaded.playbook;
        code = loaded.entrypointCode;
    }
    else {
        assertValidPlaybookName(playbook.name);
    }

    if (!playbook.entrypoint || !playbook.runtime || code === null)
        throw new Error(`playbook "${name}" has no executable entrypoint (expected run.mjs, run.py, or run.sh)`);

    const safeInputEnv = stripDangerousEnvKeys(env);
    const resolved = resolveSecretRefs(
        {
            args: args ?? {},
            env: safeInputEnv,
        },
        {
            ...(secrets !== undefined ? { secrets } : {}),
            env: secretEnv !== undefined ? secretEnv : process.env,
            ...(secretsFile !== undefined ? { secretsFile } : {}),
            allowMissing: allowMissingSecrets,
        },
    );
    const serializedArgs = JSON.stringify(resolved.value.args);
    const effectiveTimeoutMs = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
        ? timeoutMs
        : (typeof playbook.meta?.timeoutMs === 'number' && Number.isFinite(playbook.meta.timeoutMs)
            ? playbook.meta.timeoutMs
            : DEFAULT_TIMEOUT_MS);

    const safeEnv = stripDangerousEnvKeys(resolved.value.env);
    const internalEnv = {
        PLAYBOOK_NAME: playbook.name,
        PLAYBOOK_DIR: playbook.dir,
        PLAYBOOK_ARGS_JSON: serializedArgs,
    };

    const mergedSecretValues = [...new Set([
        ...(Array.isArray(secretValues) ? secretValues : []),
        ...resolved.secretValues,
    ])];

    const result = await execute({
        runtime: playbook.runtime,
        code,
        cwd,
        timeoutMs: effectiveTimeoutMs,
        maxOutputBytes,
        env: safeEnv,
        internalEnv,
        secretValues: mergedSecretValues,
    });

    return {
        ...result,
        ok: Boolean(result?.ok),
        name: playbook.name,
        runtime: playbook.runtime,
        entrypoint: playbook.entrypoint,
        ...(playbook.meta?.profile ? { profile: playbook.meta.profile } : {}),
    };
}

function parseCliArgs(argv, booleanFlags, valuedFlags, usage) {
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
            throw usageError(`unknown option: ${arg}\n${usage}`);
        const eq = arg.indexOf('=');
        const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
        const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
        if (booleanFlags.has(name)) {
            flags[name] = inlineVal === undefined ? true : inlineVal !== 'false' && inlineVal !== '0';
            continue;
        }
        if (valuedFlags.has(name)) {
            if (inlineVal !== undefined) {
                flags[name] = inlineVal;
            }
            else if (i + 1 < argv.length) {
                flags[name] = String(argv[++i]);
            }
            else {
                throw usageError(`option --${name} requires a value\n${usage}`);
            }
            continue;
        }
        throw usageError(`unknown option: --${name}\n${usage}`);
    }
    return { positionals, flags };
}

/**
 * `commandagi playbook` CLI handler.
 * Subcommands: `ls`, `show <name>`, `run <name> [--args '<json>'] [--dir <driveDir>] [--timeout <n>] [--json]`.
 */
export async function playbookCli(argv = [], opts = {}) {
    const {
        driveDir: defaultDriveDir = process.cwd(),
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        execute = executeCodeMode,
        secretValues = [],
        secrets,
        secretEnv,
        secretsFile,
        allowMissingSecrets,
        env = {},
    } = opts;

    const { positionals, flags } = parseCliArgs(argv, PLAYBOOK_BOOLEAN_FLAGS, PLAYBOOK_VALUED_FLAGS, PLAYBOOK_USAGE);
    if (flags.help || positionals[0] === 'help') {
        const out = { ok: true, usage: PLAYBOOK_USAGE };
        write(out);
        return out;
    }

    const sub = positionals[0] ?? 'ls';
    const driveDir = path.resolve(flags.dir ?? defaultDriveDir);

    if (sub === 'ls' || sub === 'list') {
        const { playbooks, errors } = await listPlaybooks(driveDir);
        const out = { ok: true, driveDir, playbooks, errors };
        write(out);
        return out;
    }

    if (sub === 'show' || sub === 'get') {
        const name = positionals[1];
        if (!name)
            throw usageError(`missing playbook name\n${PLAYBOOK_USAGE}`);
        const playbook = await readPlaybook(driveDir, name);
        const out = { ok: true, playbook };
        write(out);
        return out;
    }

    if (sub === 'run') {
        const name = positionals[1];
        if (!name)
            throw usageError(`missing playbook name\n${PLAYBOOK_USAGE}`);
        let parsedArgs = {};
        if (flags.args !== undefined) {
            try {
                parsedArgs = JSON.parse(flags.args);
            }
            catch (err) {
                throw usageError(`invalid JSON for --args: ${err?.message ?? String(err)}`);
            }
        }
        let timeoutMs;
        if (flags.timeout !== undefined) {
            timeoutMs = Number(flags.timeout);
            if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
                throw usageError(`invalid --timeout "${flags.timeout}": expected a positive number of milliseconds`);
        }
        const out = await runPlaybook(driveDir, name, {
            args: parsedArgs,
            env,
            secretValues,
            secrets,
            secretEnv,
            secretsFile,
            allowMissingSecrets,
            timeoutMs,
            execute,
        });
        write(out);
        if (!out.ok)
            setExitCode(1);
        return out;
    }

    throw usageError(`unknown playbook command "${sub}"\n${PLAYBOOK_USAGE}`);
}

/**
 * `commandagi profile` CLI handler.
 * Subcommands: `ls`, `show <id>`, `open <id> <task> [--wait] [--harness <h>] [--dir <driveDir>] [--json]`.
 */
export async function profileCli(argv = [], opts = {}) {
    const {
        driveDir: defaultDriveDir = process.cwd(),
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        runFleetAction,
        fleetOpts,
    } = opts;

    const { positionals, flags } = parseCliArgs(argv, PROFILE_BOOLEAN_FLAGS, PROFILE_VALUED_FLAGS, PROFILE_USAGE);
    if (flags.help || positionals[0] === 'help') {
        const out = { ok: true, usage: PROFILE_USAGE };
        write(out);
        return out;
    }

    const sub = positionals[0] ?? 'ls';
    const driveDir = path.resolve(flags.dir ?? defaultDriveDir);

    if (sub === 'ls' || sub === 'list') {
        const { profiles, errors } = await listProfiles(driveDir);
        const out = { ok: true, driveDir, profiles, errors };
        write(out);
        return out;
    }

    if (sub === 'show' || sub === 'get') {
        const id = positionals[1];
        if (!id)
            throw usageError(`missing profile id\n${PROFILE_USAGE}`);
        const profile = await readProfile(driveDir, id);
        const out = { ok: true, profile };
        write(out);
        return out;
    }

    if (sub === 'open') {
        const id = positionals[1];
        const task = positionals.slice(2).join(' ').trim();
        if (!id || !task)
            throw usageError(`usage: commandagi profile open <id> <task> [--wait] [--harness <h>] [--dir <driveDir>] [--json]`);
        const session = await openProfileSession(driveDir, id, {
            task,
            wait: Boolean(flags.wait),
            ...(flags.harness !== undefined ? { harness: flags.harness } : {}),
            ...(runFleetAction ? { runFleetAction } : {}),
            ...(fleetOpts !== undefined ? { fleetOpts } : {}),
        });
        write(session);
        if (!session.ok)
            setExitCode(1);
        return session;
    }

    throw usageError(`unknown profile command "${sub}"\n${PROFILE_USAGE}`);
}

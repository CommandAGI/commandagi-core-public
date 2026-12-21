/**
 * General secret-at-the-edge injection (`${secret:NAME}`) for playbooks and profiles.
 *
 * Resolves strict `${secret:NAME}` placeholders at the final dispatch boundary without
 * exposing raw secret values in prompts, transcripts, error messages, or logs.
 *
 * Zero external dependencies.
 */
import { closeSync, constants as fsConstants, fstatSync, openSync, readFileSync } from 'node:fs';

export const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,127}$/;

const SECRET_REF_TEST_RE = /\$\{secret:([A-Z][A-Z0-9_]{0,127})\}/;
const SECRET_REF_SOURCE = SECRET_REF_TEST_RE.source;
const OPEN_NOFOLLOW_FLAGS = process.platform !== 'win32'
    ? fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW
    : fsConstants.O_RDONLY;

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/**
 * Error thrown when one or more `${secret:NAME}` references cannot be resolved.
 * Only secret *names* are ever attached or formatted — never values.
 */
export class SecretRefError extends Error {
    constructor(missingNames = [], message = null) {
        const missing = [...new Set(missingNames)].sort();
        super(message ?? `Missing secret reference(s): ${missing.join(', ')}`);
        this.name = 'SecretRefError';
        this.missing = missing;
    }
}

/**
 * Return true if `str` contains at least one valid `${secret:NAME}` reference.
 */
export function hasSecretRef(str) {
    return typeof str === 'string' && SECRET_REF_TEST_RE.test(str);
}

/**
 * Recursively find all unique secret names referenced via `${secret:NAME}` in
 * strings, arrays, or plain objects. Returns a sorted array of names.
 */
export function findSecretRefs(input) {
    const names = new Set();
    const seen = new WeakSet();

    const walk = node => {
        if (typeof node === 'string') {
            const re = new RegExp(SECRET_REF_SOURCE, 'g');
            for (const match of node.matchAll(re)) {
                names.add(match[1]);
            }
            return;
        }
        if (!node || typeof node !== 'object')
            return;
        if (seen.has(node))
            return;
        seen.add(node);

        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i++)
                walk(node[i]);
            return;
        }
        if (isPlainObject(node)) {
            for (const value of Object.values(node))
                walk(value);
        }
    };

    walk(input);
    return [...names].sort();
}

function readSecretsFile(file) {
    if (typeof file !== 'string' || !file.trim())
        return {};

    let fd;
    let raw;
    try {
        fd = openSync(file, OPEN_NOFOLLOW_FLAGS);
        const st = fstatSync(fd);
        if (!st.isFile())
            throw new Error(`secretsFile "${file}" must be a regular file`);
        if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
            const modeStr = (st.mode & 0o777).toString(8).padStart(4, '0');
            throw new Error(`secretsFile "${file}" has insecure permissions (${modeStr}); expected owner-only (0600)`);
        }
        raw = readFileSync(fd, 'utf8');
    }
    catch (err) {
        if (err && err.code === 'ENOENT')
            return {};
        if (err && err.code === 'ELOOP')
            throw new Error(`secretsFile "${file}" must not be a symlink`);
        if (err instanceof Error && err.message.startsWith('secretsFile "'))
            throw err;
        throw new Error(`failed to read secretsFile "${file}": ${err?.code ?? 'unknown error'}`);
    }
    finally {
        if (fd !== undefined) {
            try {
                closeSync(fd);
            }
            catch {
                // ignore close errors
            }
        }
    }

    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        // Never rethrow the raw JSON SyntaxError, which can quote secret content.
        throw new Error(`secretsFile "${file}" is not valid JSON`);
    }
    if (!isPlainObject(parsed))
        throw new Error(`secretsFile "${file}" must contain a JSON object`);
    return parsed;
}

function lookupSecret(source, name) {
    if (!source)
        return undefined;
    if (source instanceof Map) {
        if (!source.has(name))
            return undefined;
        const val = source.get(name);
        return typeof val === 'string' && val.length > 0 ? val : undefined;
    }
    if (typeof source === 'object' && Object.hasOwn(source, name)) {
        const val = source[name];
        return typeof val === 'string' && val.length > 0 ? val : undefined;
    }
    return undefined;
}

/**
 * Resolve a single secret name from:
 *   (a) explicit `opts.secrets` map or object
 *   (b) `opts.env || process.env`
 *   (c) optional `opts.secretsFile` JSON store (mode-checked owner-only)
 *
 * Returns `undefined` if the name is invalid or not found.
 */
export function resolveSecretValue(name, opts = {}) {
    if (typeof name !== 'string' || !SECRET_NAME_PATTERN.test(name))
        return undefined;

    const fromMap = lookupSecret(opts?.secrets, name);
    if (fromMap !== undefined)
        return fromMap;

    const envSource = opts?.env || process.env;
    const fromEnv = lookupSecret(envSource, name);
    if (fromEnv !== undefined)
        return fromEnv;

    if (opts?.secretsFile) {
        const fileData = opts._secretsFileData ?? readSecretsFile(opts.secretsFile);
        const fromFile = lookupSecret(fileData, name);
        if (fromFile !== undefined)
            return fromFile;
    }

    return undefined;
}

/**
 * Deep-clone strings, arrays, and plain objects, replacing `${secret:NAME}`
 * references at the final dispatch boundary.
 *
 * Returns `{ value, resolvedNames, secretValues }`.
 * Throws `SecretRefError` listing only secret names if any reference is missing,
 * unless `opts.allowMissing === true`.
 */
export function resolveSecretRefs(input, opts = {}) {
    const allowMissing = opts?.allowMissing === true;
    const resolvedNames = new Set();
    const missingNames = new Set();
    const secretValues = new Set();
    const cache = new Map();
    const ancestors = new WeakSet();

    let fileLoaded = false;
    let fileData = null;
    const getFileData = () => {
        if (!fileLoaded) {
            fileLoaded = true;
            fileData = opts?.secretsFile ? readSecretsFile(opts.secretsFile) : {};
        }
        return fileData;
    };

    const lookupCached = name => {
        if (cache.has(name))
            return cache.get(name);
        const fromMap = lookupSecret(opts?.secrets, name);
        if (fromMap !== undefined) {
            cache.set(name, fromMap);
            return fromMap;
        }
        const envSource = opts?.env || process.env;
        const fromEnv = lookupSecret(envSource, name);
        if (fromEnv !== undefined) {
            cache.set(name, fromEnv);
            return fromEnv;
        }
        if (opts?.secretsFile) {
            const fromFile = lookupSecret(getFileData(), name);
            if (fromFile !== undefined) {
                cache.set(name, fromFile);
                return fromFile;
            }
        }
        cache.set(name, undefined);
        return undefined;
    };

    const resolveNode = node => {
        if (typeof node === 'string') {
            if (!hasSecretRef(node))
                return node;
            const re = new RegExp(SECRET_REF_SOURCE, 'g');
            return node.replace(re, (match, name) => {
                const resolved = lookupCached(name);
                if (resolved === undefined) {
                    missingNames.add(name);
                    return match;
                }
                resolvedNames.add(name);
                secretValues.add(resolved);
                return resolved;
            });
        }
        if (!node || typeof node !== 'object')
            return node;
        if (ancestors.has(node))
            throw new Error('circular reference in input passed to resolveSecretRefs');

        if (Array.isArray(node)) {
            ancestors.add(node);
            try {
                return node.map(item => resolveNode(item));
            }
            finally {
                ancestors.delete(node);
            }
        }
        if (isPlainObject(node)) {
            ancestors.add(node);
            try {
                const out = {};
                for (const [key, val] of Object.entries(node))
                    out[key] = resolveNode(val);
                return out;
            }
            finally {
                ancestors.delete(node);
            }
        }
        return node;
    };

    const value = resolveNode(input);
    if (missingNames.size > 0 && !allowMissing)
        throw new SecretRefError([...missingNames]);

    return {
        value,
        resolvedNames: [...resolvedNames].sort(),
        secretValues: [...secretValues],
    };
}

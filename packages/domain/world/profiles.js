/**
 * Identity-bound persistent profiles (plain vanilla JSON files stored at `profiles/<slug>.profile.json`
 * inside an account or company Drive).
 *
 * A profile binds a business identity (for example a brand social account, supplier portal login,
 * ad account, or phone identity) to a persistent computer, phone, or browser profile under standing
 * grants without ever storing plaintext secrets.
 *
 * Pure ESM, zero external dependencies.
 */

export const PROFILE_TARGET_KINDS = Object.freeze(['computatrum', 'env', 'host']);
export const SECRET_REF_PATTERN = /^\$\{(?:secret|env):[A-Z0-9_]+\}$/;

const SECRET_ONLY_REF_PATTERN = /^\$\{secret:[A-Z0-9_]+\}$/;
const STRICT_SECRET_REF_PATTERN = /^\$\{secret:[A-Z][A-Z0-9_]{0,127}\}$/;
const REF_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SECRET_KEY_PATTERN = /token|secret|password|cookie|apikey|api_key|private_key/i;
const GRANT_SCOPE_KEYS = Object.freeze(['world', 'folder', 'allowance']);
const CONTROL_CHAR_PATTERN = /[\0\r\n]/;

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertNonEmptyString(value, field, maxLen = 256) {
    if (typeof value !== 'string')
        throw new Error(`${field} must be a string`);
    const trimmed = value.trim();
    if (!trimmed)
        throw new Error(`${field} must be a non-empty string`);
    if (trimmed.length > maxLen)
        throw new Error(`${field} must be at most ${maxLen} characters`);
    if (CONTROL_CHAR_PATTERN.test(trimmed))
        throw new Error(`${field} must not contain control characters`);
    return trimmed;
}

function parseProfileTarget(raw) {
    if (typeof raw !== 'string')
        throw new Error('target must be a string');
    const text = raw.trim();
    if (!text)
        throw new Error('target must be a non-empty string');
    if (/\s/.test(text))
        throw new Error(`target "${raw}" must not contain whitespace`);
    if (text === 'local')
        return { kind: 'host', id: 'local', agent: null, raw: 'local' };

    const sep = text.indexOf(':');
    if (sep <= 0 || sep === text.length - 1)
        throw new Error(`invalid target "${raw}": expected computatrum:<id>, env:<id>[/<agent>], host:<id>, or local`);

    const kind = text.slice(0, sep);
    const rest = text.slice(sep + 1);
    if (!PROFILE_TARGET_KINDS.includes(kind))
        throw new Error(`invalid target "${raw}": unknown kind "${kind}" (expected ${PROFILE_TARGET_KINDS.join(', ')})`);

    if (kind === 'env') {
        const parts = rest.split('/');
        if (parts.length === 1) {
            if (!parts[0])
                throw new Error(`invalid env target "${raw}": missing environment id`);
            return { kind, id: parts[0], agent: null, raw: text };
        }
        if (parts.length === 2) {
            if (!parts[0] || !parts[1])
                throw new Error(`invalid env target "${raw}": expected env:<id>/<agent>`);
            return { kind, id: parts[0], agent: parts[1], raw: text };
        }
        throw new Error(`invalid env target "${raw}": too many "/" segments`);
    }

    if (rest.includes('/'))
        throw new Error(`invalid ${kind} target "${raw}": unexpected "/"`);
    return { kind, id: rest, agent: null, raw: text };
}

function inspectSecrets(value, jsonPath, inSecretField, seen) {
    if (typeof value === 'string') {
        if (inSecretField && value.trim().length > 0 && !SECRET_REF_PATTERN.test(value))
            throw new Error(`plaintext secret rejected at ${jsonPath}: expected \${secret:NAME} or \${env:NAME} reference`);
        return;
    }
    if (!value || typeof value !== 'object')
        return;
    if (seen.has(value))
        return;
    seen.add(value);

    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            inspectSecrets(value[i], `${jsonPath}[${i}]`, inSecretField, seen);
        }
        return;
    }

    for (const [key, entry] of Object.entries(value)) {
        const keyIsSecret = SECRET_KEY_PATTERN.test(key);
        inspectSecrets(entry, `${jsonPath}.${key}`, inSecretField || keyIsSecret, seen);
    }
}

/**
 * Recursively inspect a value and throw if any key matching
 * `/token|secret|password|cookie|apikey|api_key|private_key/i` holds a non-empty string
 * that is not a `${secret:NAME}` or `${env:NAME}` reference.
 */
export function assertNoPlaintextSecrets(obj) {
    inspectSecrets(obj, '$', false, new WeakSet());
}

/**
 * Validate and normalize an identity-bound profile object.
 * Rejects plaintext secrets anywhere in `raw` and rejects raw TOTP seeds in `totpSecretRef`.
 */
export function validateProfile(raw) {
    if (!isPlainObject(raw))
        throw new Error('profile must be a plain object');

    assertNoPlaintextSecrets(raw);

    if (typeof raw.id !== 'string' || !PROFILE_ID_PATTERN.test(raw.id))
        throw new Error('id must match /^[a-z0-9][a-z0-9._-]{0,63}$/');
    const id = raw.id;

    const identity = assertNonEmptyString(raw.identity, 'identity', 256);
    const target = parseProfileTarget(raw.target).raw;

    const profile = { id, identity, target };

    if (raw.browserProfile !== undefined && raw.browserProfile !== null)
        profile.browserProfile = assertNonEmptyString(raw.browserProfile, 'browserProfile', 128);

    if (raw.deviceProfile !== undefined && raw.deviceProfile !== null)
        profile.deviceProfile = assertNonEmptyString(raw.deviceProfile, 'deviceProfile', 128);

    if (raw.phoneLineId !== undefined && raw.phoneLineId !== null)
        profile.phoneLineId = assertNonEmptyString(raw.phoneLineId, 'phoneLineId', 128);

    if (raw.totpSecretRef !== undefined && raw.totpSecretRef !== null) {
        if (typeof raw.totpSecretRef !== 'string' || !SECRET_ONLY_REF_PATTERN.test(raw.totpSecretRef))
            throw new Error('totpSecretRef must be a ${secret:NAME} reference (raw TOTP seeds and ${env:...} refs are rejected)');
        profile.totpSecretRef = raw.totpSecretRef;
    }

    if (raw.exitRegion !== undefined && raw.exitRegion !== null)
        profile.exitRegion = assertNonEmptyString(raw.exitRegion, 'exitRegion', 64);

    if (raw.surfaces !== undefined && raw.surfaces !== null) {
        if (!Array.isArray(raw.surfaces))
            throw new Error('surfaces must be an array of non-empty strings');
        const seenSurfaces = new Set();
        const surfaces = [];
        for (let i = 0; i < raw.surfaces.length; i++) {
            const surface = assertNonEmptyString(raw.surfaces[i], `surfaces[${i}]`, 256);
            if (!seenSurfaces.has(surface)) {
                seenSurfaces.add(surface);
                surfaces.push(surface);
            }
        }
        profile.surfaces = surfaces;
    }

    if (raw.grantScope !== undefined && raw.grantScope !== null) {
        if (!isPlainObject(raw.grantScope))
            throw new Error('grantScope must be a plain object');
        const grantScope = {};
        for (const key of Object.keys(raw.grantScope)) {
            if (!GRANT_SCOPE_KEYS.includes(key))
                throw new Error(`grantScope has unknown field "${key}" (expected ${GRANT_SCOPE_KEYS.join(', ')})`);
        }
        for (const key of GRANT_SCOPE_KEYS) {
            const val = raw.grantScope[key];
            if (val !== undefined && val !== null)
                grantScope[key] = assertNonEmptyString(val, `grantScope.${key}`, 1024);
        }
        profile.grantScope = grantScope;
    }

    if (raw.secretRefs !== undefined && raw.secretRefs !== null) {
        if (!isPlainObject(raw.secretRefs))
            throw new Error('secretRefs must be a plain object');
        const secretRefs = {};
        for (const [key, val] of Object.entries(raw.secretRefs)) {
            if (!REF_KEY_PATTERN.test(key))
                throw new Error(`secretRefs key "${key}" must match /^[A-Za-z_][A-Za-z0-9_]{0,127}$/`);
            if (typeof val !== 'string' || !STRICT_SECRET_REF_PATTERN.test(val))
                throw new Error(`secretRefs.${key} must be a \${secret:NAME} reference`);
            secretRefs[key] = val;
        }
        profile.secretRefs = secretRefs;
    }

    if (raw.envRefs !== undefined && raw.envRefs !== null) {
        if (!isPlainObject(raw.envRefs))
            throw new Error('envRefs must be a plain object');
        const envRefs = {};
        for (const [key, val] of Object.entries(raw.envRefs)) {
            if (!REF_KEY_PATTERN.test(key))
                throw new Error(`envRefs key "${key}" must match /^[A-Za-z_][A-Za-z0-9_]{0,127}$/`);
            if (typeof val !== 'string')
                throw new Error(`envRefs.${key} must be a string`);
            if (val.length > 4096)
                throw new Error(`envRefs.${key} must be at most 4096 characters`);
            if (CONTROL_CHAR_PATTERN.test(val))
                throw new Error(`envRefs.${key} must not contain control characters`);
            envRefs[key] = val;
        }
        profile.envRefs = envRefs;
    }

    if (raw.notes !== undefined && raw.notes !== null) {
        if (typeof raw.notes !== 'string')
            throw new Error('notes must be a string');
        if (raw.notes.length > 4096)
            throw new Error('notes must be at most 4096 characters');
        profile.notes = raw.notes;
    }

    return profile;
}

/**
 * Build a deterministic, agent-ready launch prompt envelope for a validated profile and task.
 * Never includes plaintext secret values; `totpSecretRef` is referenced only by name.
 */
export function buildProfileLaunchPrompt(profile, task) {
    const validated = validateProfile(profile);
    if (typeof task !== 'string' || !task.trim())
        throw new Error('task must be a non-empty string');
    const cleanTask = task.trim();

    const lines = [
        '[Identity-Bound Profile Session]',
        `Profile: ${validated.id}`,
        `Identity: ${validated.identity}`,
        `Target: ${validated.target}`,
    ];

    if (validated.browserProfile)
        lines.push(`Browser Profile: ${validated.browserProfile}`);
    if (validated.deviceProfile)
        lines.push(`Device Profile: ${validated.deviceProfile}`);
    if (validated.phoneLineId)
        lines.push(`Phone Line: ${validated.phoneLineId}`);
    if (validated.totpSecretRef)
        lines.push(`TOTP Secret Ref: ${validated.totpSecretRef}`);
    if (validated.exitRegion)
        lines.push(`Exit Region: ${validated.exitRegion}`);
    if (validated.surfaces && validated.surfaces.length > 0)
        lines.push(`Surfaces: ${validated.surfaces.join(', ')}`);
    if (validated.grantScope && Object.keys(validated.grantScope).length > 0) {
        const parts = [];
        if (validated.grantScope.world)
            parts.push(`world=${validated.grantScope.world}`);
        if (validated.grantScope.folder)
            parts.push(`folder=${validated.grantScope.folder}`);
        if (validated.grantScope.allowance)
            parts.push(`allowance=${validated.grantScope.allowance}`);
        if (parts.length > 0)
            lines.push(`Grant Scope: ${parts.join('; ')}`);
    }
    if (validated.notes && validated.notes.trim())
        lines.push(`Notes: ${validated.notes.trim()}`);

    lines.push(
        '',
        'Constraints:',
        '- Use the bound browser/device profile and stay on the listed surfaces.',
        '- Never print, export, or expose passwords, tokens, cookies, API keys, private keys, or TOTP seeds.',
        '',
        'Task:',
        cleanTask,
    );

    return lines.join('\n');
}

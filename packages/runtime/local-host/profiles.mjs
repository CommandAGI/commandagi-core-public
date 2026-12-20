/**
 * Drive-backed persistence and fleet session launcher for identity-bound persistent profiles.
 *
 * Profiles live at `<driveDir>/profiles/<slug>.profile.json` and are strictly validated
 * (including plaintext-secret refusal) before read, write, and launch dispatch.
 *
 * Zero external dependencies.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
    assertNoPlaintextSecrets,
    buildProfileLaunchPrompt,
    validateProfile,
} from '../../domain/world/profiles.js';
import { runFleetAction as defaultRunFleetAction } from './fleet-cli.mjs';
import { resolveSecretRefs } from './secret-refs.mjs';

const PROFILES_SUBDIR = 'profiles';
const PROFILE_EXT = '.profile.json';
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function profilesDirOf(driveDir) {
    if (typeof driveDir !== 'string' || !driveDir.trim())
        throw new Error('driveDir must be a non-empty string');
    return path.join(driveDir, PROFILES_SUBDIR);
}

function profilePathOf(driveDir, id) {
    if (typeof id !== 'string' || !PROFILE_ID_PATTERN.test(id))
        throw new Error(`invalid profile id "${id}": expected /^[a-z0-9][a-z0-9._-]{0,63}$/`);
    const dir = profilesDirOf(driveDir);
    const fullPath = path.join(dir, `${id}${PROFILE_EXT}`);
    if (path.dirname(fullPath) !== dir)
        throw new Error(`invalid profile id "${id}": escapes profiles directory`);
    return fullPath;
}

/**
 * List and validate all `profiles/*.profile.json` files under `driveDir`.
 * Returns `{ profiles, errors }`. A missing `profiles/` directory returns empty arrays cleanly.
 */
export async function listProfiles(driveDir) {
    const dir = profilesDirOf(driveDir);
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    }
    catch (err) {
        if (err && err.code === 'ENOENT')
            return { profiles: [], errors: [] };
        throw err;
    }

    const names = entries
        .filter(entry => entry.isFile() && entry.name.endsWith(PROFILE_EXT))
        .map(entry => entry.name)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const profiles = [];
    const errors = [];
    for (const file of names) {
        const fullPath = path.join(dir, file);
        try {
            const rawText = await readFile(fullPath, 'utf8');
            const parsed = JSON.parse(rawText);
            const profile = validateProfile(parsed);
            profiles.push(profile);
        }
        catch (err) {
            errors.push({ file, path: fullPath, error: err?.message ?? String(err) });
        }
    }

    return { profiles, errors };
}

/**
 * Read, parse, and validate `<driveDir>/profiles/<id>.profile.json`.
 */
export async function readProfile(driveDir, id) {
    const fullPath = profilePathOf(driveDir, id);
    const rawText = await readFile(fullPath, 'utf8');
    const parsed = JSON.parse(rawText);
    return validateProfile(parsed);
}

/**
 * Validate a profile (including plaintext-secret checks) and atomically write it to
 * `<driveDir>/profiles/<profile.id>.profile.json`.
 */
export async function writeProfile(driveDir, profile) {
    assertNoPlaintextSecrets(profile);
    const validated = validateProfile(profile);
    const dir = profilesDirOf(driveDir);
    const finalPath = profilePathOf(driveDir, validated.id);
    await mkdir(dir, { recursive: true });

    const tmpName = `.${validated.id}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
    const tmpPath = path.join(dir, tmpName);
    const payload = `${JSON.stringify(validated, null, 2)}\n`;
    try {
        await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
        await rename(tmpPath, finalPath);
    }
    catch (err) {
        await unlink(tmpPath).catch(() => {});
        throw err;
    }

    return { path: finalPath, profile: validated };
}

/**
 * Resolve `${secret:NAME}` references in a profile's `secretRefs` and `envRefs`
 * at dispatch time without persisting plaintext secrets to disk.
 * Returns `{ env, resolvedNames, secretValues }`.
 */
export function resolveProfileEnv(profile, opts = {}) {
    if (!profile || typeof profile !== 'object' || Array.isArray(profile))
        throw new Error('profile must be a plain object');
    assertNoPlaintextSecrets(profile);

    const merged = {};
    if (profile.envRefs !== undefined && profile.envRefs !== null) {
        if (typeof profile.envRefs !== 'object' || Array.isArray(profile.envRefs))
            throw new Error('envRefs must be a plain object');
        for (const [key, value] of Object.entries(profile.envRefs))
            merged[key] = value;
    }
    if (profile.secretRefs !== undefined && profile.secretRefs !== null) {
        if (typeof profile.secretRefs !== 'object' || Array.isArray(profile.secretRefs))
            throw new Error('secretRefs must be a plain object');
        for (const [key, value] of Object.entries(profile.secretRefs))
            merged[key] = value;
    }

    const resolved = resolveSecretRefs(merged, opts);
    return {
        env: resolved.value,
        resolvedNames: resolved.resolvedNames,
        secretValues: resolved.secretValues,
    };
}

/**
 * Load and validate a profile, build its deterministic launch prompt, and dispatch it
 * through `runFleetAction` (injectable for deterministic testing).
 */
export async function openProfileSession(driveDir, id, options = {}) {
    const {
        task,
        runFleetAction = defaultRunFleetAction,
        fleetOpts,
        wait,
        harness,
    } = options ?? {};

    const profile = await readProfile(driveDir, id);
    const prompt = buildProfileLaunchPrompt(profile, task);

    const argv = ['prompt', profile.target, prompt];
    if (wait)
        argv.push('--wait');
    if (harness !== undefined && harness !== null) {
        if (typeof harness !== 'string' || !harness.trim())
            throw new Error('harness must be a non-empty string');
        argv.push('--harness', harness.trim());
    }

    const result = await runFleetAction(argv, fleetOpts);
    return {
        ok: Boolean(result?.ok),
        profile,
        target: profile.target,
        prompt,
        argv,
        result,
    };
}

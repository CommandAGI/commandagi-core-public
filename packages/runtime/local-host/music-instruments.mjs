/**
 * The sound kernel's sample sets on this computer (docs/music.md § the sampled instruments). A sampled instrument
 * names its recordings by their address, `cloud://home/user-commandagi/assets/instruments/<set>/<file>`: public
 * files of CommandAGI's Drive. Here a recording is read from the first folder that has it:
 *
 *   1. `COMMANDAGI_INSTRUMENTS`, a folder of sets; without it, the repository's `working/home+user-commandagi+assets/instruments/`, where this
 *      runs in a checkout that staged them;
 *   2. the user's copy, `~/.local/share/commandagi/instruments/` (or under `XDG_DATA_HOME`).
 *
 * A recording none of them has is fetched from the platform as the public file it is, with no credential, and kept
 * in the user's copy.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_API } from './account.mjs';

export const INSTRUMENTS_ACCOUNT = 'user-commandagi';
export const INSTRUMENTS_FOLDER = 'assets/instruments';
export const INSTRUMENTS_ADDRESS = `cloud://home/${INSTRUMENTS_ACCOUNT}/${INSTRUMENTS_FOLDER}`;

/** `<set>/<file>` of an instrument address, or null for any other path. A path never leaves the folder. */
export function instrumentPath(address) {
    if (typeof address !== 'string' || !address.startsWith(`${INSTRUMENTS_ADDRESS}/`))
        return null;
    const rel = address.slice(INSTRUMENTS_ADDRESS.length + 1);
    return /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.#-]+$/.test(rel) && !rel.includes('..') ? rel : null;
}

const userCopy = env => path.join(env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share'), 'commandagi', 'instruments');
const repositoryCopy = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../working/home+user-commandagi+assets/instruments');

/** The folders a recording is looked for in, in order. */
export function instrumentFolders(env = process.env) {
    return [env.COMMANDAGI_INSTRUMENTS || repositoryCopy(), userCopy(env)].filter(dir => dir && existsSync(dir));
}

/**
 * The bytes of the recording at an instrument address. `fetchImpl` and `api` are the platform's (a test gives its
 * own); `fetchMissing: false` reads this computer only. Refused by name when it is nowhere.
 */
export async function instrumentBytes(address, { env = process.env, fetchImpl = fetch, api = env.COMMANDAGI_BASE_URL || DEFAULT_API, fetchMissing = true } = {}) {
    const rel = instrumentPath(address);
    if (!rel)
        throw Error(`${address} is not a recording of a sample set (${INSTRUMENTS_ADDRESS}/<set>/<file>)`);
    for (const dir of instrumentFolders(env)) {
        const file = path.join(dir, ...rel.split('/'));
        if (existsSync(file))
            return readFile(file);
    }
    if (!fetchMissing)
        throw Error(`the recording ${rel} of a sample set is not on this computer (${[env.COMMANDAGI_INSTRUMENTS, userCopy(env)].filter(Boolean).join(', ')})`);
    const base = api.replace(/\/+$/, '').replace(/\/v1$/, '');
    const [set, name] = rel.split('/');
    const owner = `owner=user&ownerScope=${encodeURIComponent(INSTRUMENTS_ACCOUNT)}`;
    const listed = await fetchImpl(`${base}/drive/public?${owner}&path=${encodeURIComponent(`${INSTRUMENTS_FOLDER}/${set}`)}`).catch(e => { throw Error(`the sample set ${set} (${INSTRUMENTS_ADDRESS}/${set}) was not reached at ${base}: ${e.cause?.code ?? e.message}`); });
    if (!listed.ok)
        throw Error(`the sample set ${set} (${INSTRUMENTS_ADDRESS}/${set}) is not listed at ${base}: HTTP ${listed.status}`);
    const id = ((await listed.json()).files ?? []).find(f => f.name === name)?.id;
    if (!id)
        throw Error(`the sample set ${set} at ${base} has no recording ${name}`);
    const got = await fetchImpl(`${base}/drive/${encodeURIComponent(id)}/content`);
    if (!got.ok)
        throw Error(`the recording ${rel} was not given by ${base}: HTTP ${got.status}`);
    const bytes = Buffer.from(await got.arrayBuffer());
    const kept = path.join(userCopy(env), set);
    await mkdir(kept, { recursive: true });
    await writeFile(path.join(kept, name), bytes);
    return bytes;
}

/** Every recording of the sets that are on this computer, as bytes under its address: what a reconstruction tries. */
export async function instrumentsAtHand(env = process.env) {
    const out = {};
    for (const dir of instrumentFolders(env)) {
        for (const set of await readdir(dir, { withFileTypes: true })) {
            if (!set.isDirectory())
                continue;
            for (const name of await readdir(path.join(dir, set.name))) {
                const address = `${INSTRUMENTS_ADDRESS}/${set.name}/${name}`;
                if (name.endsWith('.wav') && !(address in out))
                    out[address] = await readFile(path.join(dir, set.name, name));
            }
        }
    }
    return out;
}

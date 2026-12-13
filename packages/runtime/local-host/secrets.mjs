/**
 * This host's secret store (docs/scripts.md § the host path): named values a host-run source adapter needs. One plain
 * owner-only file, as the host's other secrets are (network.json, host-key.json):
 *
 *   ~/.commandagi/.secrets/env.json   (mode 0600, its folder 0700)   { "<NAME>": "<value>", … }
 *
 * A credential of a third-party service is one field of one of the person's accounts of that service, named by the
 * scheme of docs/services.md: `SVC__<SERVICE>__<ACCOUNT>__<FIELD>` (`SVC__ALPACA__PAPER__KEY_ID`). An adapter asks
 * for `alpaca.KEY_ID`; `accountsHeld` gives the accounts, and the read chooses one. A name not in the file is read
 * from this process's environment. A value never leaves the host: the api worker sends names, never values, and a
 * source reads them here. `commandagi secret set <service>.<FIELD> [--account <name>]` takes the value from standard
 * input (never from the command line, which a shell keeps in its history); `list` shows names only.
 */
import path from 'node:path';
import { mkdir, readFile, writeFile, chmod, rename } from 'node:fs/promises';
import { accountsFrom, parseSecretName, secretName } from '../../domain/world/services.js';

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const secretsPath = userDir => path.join(userDir, '.secrets', 'env.json');

async function readStore(file) {
    try {
        const doc = JSON.parse(await readFile(file, 'utf8'));
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw Error(`${file} is not an object of names`);
        return doc;
    }
    catch (e) {
        if (e.code === 'ENOENT') return {};
        throw e;
    }
}

async function writeStore(file, doc) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => { });
}

export async function setSecret(file, name, value) {
    if (!NAME.test(name ?? '')) throw Error(`a secret's name is a word of letters, digits and _ (${JSON.stringify(name)} is not)`);
    if (typeof value !== 'string' || !value) throw Error(`${name}: an empty value is not a secret; remove it instead`);
    await writeStore(file, { ...(await readStore(file)), [name]: value });
}

export async function removeSecret(file, name) {
    const doc = await readStore(file);
    if (!Object.hasOwn(doc, name)) return false;
    delete doc[name];
    await writeStore(file, doc);
    return true;
}

/** The names the store holds (never the values). */
export async function secretNames(file) {
    return Object.keys(await readStore(file)).sort();
}

/**
 * The service accounts this host holds: { <service>: Account[] } from the scheme's names in the store and in `env`
 * (the store's value wins). No declaration is read here: a person's accounts of one service are equals, used in
 * the order of their names, unless a read says otherwise.
 */
export async function accountsHeld(file, env = process.env) {
    const doc = await readStore(file), values = {};
    for (const [name, value] of Object.entries(env)) if (parseSecretName(name)) values[name] = value;
    for (const [name, value] of Object.entries(doc)) if (parseSecretName(name)) values[name] = value;
    return accountsFrom(values).services;
}

/** The fields of one account (`<service>/<account>`, as accountId names it) this host holds, or null. */
export async function accountFields(file, id, env = process.env) {
    const [service, name] = String(id).split('/');
    return (await accountsHeld(file, env))[service]?.find(a => a.name === name)?.fields ?? null;
}

/**
 * One field of one named account (`openrouter/work`), as a caller names it: its value, or null when this computer holds
 * no such account, the account is disabled, or it holds no such field. A route's key bound to an account
 * (`agents.routeAccounts`) is read with it, by the host and by `commandagi agents launch`.
 */
export async function heldAccountField(file, id, field, env = process.env) {
    const [service, name] = String(id).split('/');
    const a = (await accountsHeld(file, env).catch(() => ({})))[service]?.find(a => a.name === name);
    return a && a.enabled !== false ? a.fields?.[field] ?? null : null;
}

/**
 * One field, as a caller names it (`deepseek.API_KEY`): the first enabled account of that service that holds it, or
 * null. The host reads an API route's key with it, and so does `commandagi agents launch`, which a routed agent's
 * terminal starts as the person: a route bound to an account (`agents.routeAccounts`) reads that account instead
 * (`heldAccountField`).
 */
export async function heldField(file, need, env = process.env) {
    const [service, field] = String(need).split('.');
    const accounts = (await accountsHeld(file, env).catch(() => ({})))[service] ?? [];
    return accounts.find(a => a.enabled !== false && a.fields?.[field])?.fields[field] ?? null;
}

/** One value by its plain name (a MAVLink signing key: `commandagi secret set MAVLINK_VTOL_1`): the store's, else the environment's, else null. */
export async function heldSecret(file, name, env = process.env) {
    if (!NAME.test(name ?? ''))
        return null;
    const doc = await readStore(file);
    const value = Object.hasOwn(doc, name) ? doc[name] : env[name];
    return typeof value === 'string' && value ? value : null;
}


/**
 * The keeper the procurement runner (domain/world/procurement/run.js) writes a replaced credential to (DigiKey's refresh
 * token): this store, under the field's own name. The store's value wins over the environment's, so the next read of
 * the account finds the newest. `setSecret` writes a temporary file and renames it, so a crash leaves the old file or
 * the new one, never half of one. One keeper's writes run one after another.
 */
export function secretKeeper(file) {
    let chain = Promise.resolve();
    return {
        get: async () => null,
        set: (id, field, { value }) => {
            const [service, account] = String(id).split('/');
            const write = chain.then(() => setSecret(file, secretName(service, account, field), value));
            chain = write.catch(() => { });
            return write;
        },
    };
}

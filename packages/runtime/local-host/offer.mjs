/**
 * `commandagi offer` (docs/addresses.md § mounts and clones): the folders this computer offers its account. Each
 * offered folder is a `remote-host` mount at `cloud://home/<account>/<device>/<folder>/`, read live from this disk
 * while this computer is online and refused while it is not. The list is the platform link's `namedMounts`
 * (host.json, the same list the desktop app's Drives settings write): an offered folder is a named mount rooted at
 * the folder with the whole folder visible. The link sends the list to the platform when it connects and when it
 * changes, so a folder withdrawn here loses its mount there.
 *
 *   commandagi offer                         the folders offered now
 *   commandagi offer add <folder> [--name N] [--write]
 *                                            offer a folder (read only unless --write); its name in the account's
 *                                            home is N, else the folder's own name
 *   commandagi offer remove <name|folder>    withdraw it
 *
 * Offering is the person's explicit act: nothing offers a folder by itself. The home directory's default named mount
 * offers what is checked in it, and `remove` unchecks it rather than removing the entry.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { updateJsonFile } from './versions.mjs';
import { applyToHost, probeHost } from './service.mjs';

/** The id a folder's named mount has: the same folder is the same offer, on every run. */
export const offerId = abs => `offer-${createHash('sha256').update(abs).digest('hex').slice(0, 16)}`;

/** Whether a named mount offers something (a folder checked visible in it): only those are folders of the home. */
export const offers = m => (m.visiblePaths ?? []).length > 0;

/** The named mounts with `folder` offered (pure): a folder offered again takes the new name and access. */
export function withOffer(namedMounts, folder, { name = null, write = false } = {}) {
    const abs = path.resolve(folder), id = offerId(abs);
    const entry = { id, root: abs, label: (name ?? path.basename(abs)) || abs, visiblePaths: [''], writablePaths: write ? [''] : [] };
    return [...namedMounts.filter(m => m.id !== id), entry];
}

/** The named mounts with the offer named by `which` (its label, or its folder) withdrawn (pure). → { namedMounts, found }. */
export function withoutOffer(namedMounts, which) {
    const abs = path.resolve(which);
    const hit = m => offers(m) && (m.label === which || (m.root && path.resolve(m.root) === abs));
    const found = namedMounts.filter(hit);
    // The default named mount (the home directory, root "") stays, with nothing checked in it.
    const next = namedMounts.flatMap(m => (!hit(m) ? [m] : m.root ? [] : [{ ...m, visiblePaths: [], writablePaths: [] }]));
    return { namedMounts: next, found };
}

/** What a person reads of an offer: its name, its folder and whether the account may write it. */
const shown = m => ({ name: m.label, folder: m.root || '~', write: (m.writablePaths ?? []).length > 0, ...(m.root ? {} : { visible: m.visiblePaths }) });

export async function offerCli(argv, { userDir, env = process.env, write = text => process.stdout.write(text) }) {
    const [op = 'list', ...rest] = argv;
    const file = path.join(env.COMMANDAGI_CONFIG_DIR || userDir, 'host.json');
    const current = async () => {
        const saved = await readFile(file, 'utf8').then(t => JSON.parse(t).namedMounts, () => null);
        // The link seeds the home directory's mount when host.json names none (config.ts loadConfig): keep it.
        return Array.isArray(saved) && saved.length ? saved : [{ id: 'default', root: '', label: 'Home directory', visiblePaths: [], writablePaths: [] }];
    };
    const save = async namedMounts => {
        // The host that runs now applies it at once (the link saves it to host.json and tells the platform); with none
        // running, host.json holds it until the link starts.
        if (await probeHost(userDir))
            await applyToHost({ namedMounts }, userDir);
        else
            await updateJsonFile(file, cur => ({ ...cur, namedMounts }), { mode: 0o600 });
    };
    const flag = f => { const i = rest.indexOf(f); return i >= 0 ? rest[i + 1] : null; };
    if (op === 'list') {
        const list = (await current()).filter(offers).map(shown);
        write(`${JSON.stringify(list, null, 2)}\n`);
        return list;
    }
    if (op === 'add') {
        const folder = rest.find(a => !a.startsWith('--') && a !== flag('--name'));
        if (!folder)
            throw Error('commandagi offer add <folder> [--name N] [--write]');
        const s = await stat(path.resolve(folder)).catch(() => null);
        if (!s?.isDirectory())
            throw Error(`${folder} is not a folder of this computer`);
        const namedMounts = withOffer(await current(), folder, { name: flag('--name'), write: rest.includes('--write') });
        await save(namedMounts);
        const added = shown(namedMounts.at(-1));
        write(`offered ${added.folder} as ${added.name}${added.write ? ' (the account may write it)' : ' (read only)'}\n`);
        return added;
    }
    if (op === 'remove') {
        const which = rest[0];
        if (!which)
            throw Error('commandagi offer remove <name|folder>');
        const { namedMounts, found } = withoutOffer(await current(), which);
        if (!found.length)
            throw Error(`${which} is not an offered folder (commandagi offer lists them)`);
        await save(namedMounts);
        write(`withdrew ${found.map(m => m.label).join(', ')}\n`);
        return found.map(shown);
    }
    throw Error('commandagi offer [list] | add <folder> [--name N] [--write] | remove <name|folder>');
}

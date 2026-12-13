/**
 * WHERE THIS HOST READS KICAD'S LIBRARIES (docs/eda-authoring.md § KiCad's libraries). The lookup itself is
 * packages/domain/world/kicad-refs.js; this module makes its source for a computer.
 *
 * Each kind (footprints, symbols, 3D models) is read from the first place that has it:
 *
 *   1. a folder of this computer: KICAD_FOOTPRINT_DIR / KICAD_SYMBOL_DIR / KICAD_3DMODEL_DIR, KiCad's own
 *      KICAD<n>_FOOTPRINT_DIR … (10 down to 6), then the places an install puts them on Linux, macOS and Windows
 *   2. the platform's shipped libraries, at their one address (KICAD_LIBRARY_ADDRESS). They are public files: the
 *      host asks for them with no credential, signed in or not
 *
 * A result names the place it was read (`source.from`). A kind that is in neither place is named with what to set.
 */
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { KICAD_ATTRIBUTION, KICAD_FOLDERS, KICAD_LIBRARY_ACCOUNT, KICAD_LIBRARY_ADDRESS, KICAD_LIBRARY_FOLDER, kicadNotice, symbolForms } from '../../domain/world/kicad-refs.js';

const KINDS = { footprint: 'FOOTPRINT', symbol: 'SYMBOL', model: '3DMODEL' };
const PROBES = { footprint: ['Resistor_SMD.pretty'], symbol: ['Device.kicad_sym', 'Device.kicad_symdir'], model: ['Resistor_SMD.3dshapes'] };
const VERSIONS = [10, 9, 8, 7, 6];
const KIND_OF_FOLDER = Object.fromEntries(Object.entries(KICAD_FOLDERS).map(([kind, folder]) => [folder, kind]));

/** The share folders a KiCad install uses, most specific first. */
function shareDirs(env) {
    const out = ['/usr/share/kicad', '/usr/local/share/kicad', '/var/lib/flatpak/app/org.kicad.KiCad/current/active/files/share/kicad', '/Applications/KiCad/KiCad.app/Contents/SharedSupport'];
    for (const v of VERSIONS)
        out.push(path.join(env.ProgramFiles ?? 'C:\\Program Files', 'KiCad', `${v}.0`, 'share', 'kicad'));
    return out;
}

/** Where each library is on this computer: `{ footprint, symbol, model }`, each a folder or null. */
export function kicadFolders(env = process.env) {
    const find = kind => {
        const named = [env[`KICAD_${KINDS[kind]}_DIR`], ...VERSIONS.map(v => env[`KICAD${v}_${KINDS[kind]}_DIR`])].filter(Boolean);
        for (const dir of [...named, ...shareDirs(env).map(d => path.join(d, KICAD_FOLDERS[kind]))])
            if (PROBES[kind].some(p => existsSync(path.join(dir, p))) || (named.includes(dir) && existsSync(dir)))
                return dir;
        return null;
    };
    return { footprint: find('footprint'), symbol: find('symbol'), model: find('model') };
}

/**
 * The 3D models a board names (`(model "${KICAD10_3DMODEL_DIR}/<Lib>.3dshapes/<name>.step")` in its `.kicad_pcb`),
 * fetched one by one from the door COMMANDAGI_KICAD_MODELS_URL names (the engineering worker's `/kicad-models`: R2,
 * else KiCad's release) into `dir`, laid out as the library is. → `dir`, or null with no door. A model the door does
 * not have is left out: the part is a bare footprint in the STEP, as KiCad exports a part with no model.
 */
export async function fetchKicadModels(pcbText, dir, { env = process.env, fetchImpl = fetch } = {}) {
    const base = env.COMMANDAGI_KICAD_MODELS_URL;
    if (!base)
        return null;
    const named = [...new Set([...String(pcbText).matchAll(/\(model\s+"\$\{KICAD\d*_3DMODEL_DIR\}\/([^"]+)"/g)].map(m => m[1]))];
    const { mkdir, writeFile } = await import('node:fs/promises');
    await Promise.all(named.map(async rel => {
        const step = rel.replace(/\.wrl$/i, '.step');
        const r = await fetchImpl(`${base.replace(/\/$/, '')}/${step.split('/').map(encodeURIComponent).join('/')}`, { headers: { authorization: `Bearer ${env.COMMANDAGI_KICAD_MODELS_TOKEN ?? ''}` } });
        if (!r.ok)
            return;
        await mkdir(path.join(dir, path.dirname(step)), { recursive: true });
        await writeFile(path.join(dir, step), new Uint8Array(await r.arrayBuffer()));
    }));
    return dir;
}

/** What to do about a kind that is nowhere this host reads. */
const howToInstall = kind => `install them (the kicad-${kind === 'model' ? 'packages3D' : `${kind}s`} package of KiCad 6 or later; https://www.kicad.org/download/), or name their folder in KICAD_${KINDS[kind]}_DIR`;

/** A path of the library (`footprints/X.pretty/Y.kicad_mod`) as its kind and the rest. */
function split(p) {
    const at = p.indexOf('/'), kind = KIND_OF_FOLDER[p.slice(0, at)];
    if (!kind)
        throw Error(`${p} is not a path of KiCad's libraries`);
    return { kind, rest: p.slice(at + 1) };
}

/** KiCad's libraries in folders of this computer: one folder for each kind (an install, or the folders the variables name). */
export function folderSource(dirs) {
    // The release's record of what it published sits at the libraries' root, beside the kind folders
    // (`assets/kicad/provenance.json`); a KiCad install has none, and a folder with none carries no notice.
    const provenance = async kind => {
        if (!dirs[kind])
            return null;
        const file = path.join(dirs[kind], '..', 'provenance.json');
        if (!existsSync(file))
            return null;
        try {
            return JSON.parse(await readFile(file, 'utf8'));
        }
        catch (e) {
            throw Error(`${file} is not JSON (${e.message}), so ${path.basename(dirs[kind])} carries no notice it can name`);
        }
    };
    return {
        where: kind => dirs[kind],
        async notice(kind, library) {
            const record = await provenance(kind);
            return record ? kicadNotice(record, kind, library) : undefined;
        },
        async find(kind, words, library) {
            const dir = dirs[kind], out = [];
            const keep = name => library === null || name.toLowerCase().startsWith(library);
            for (const entry of (await readdir(dir)).sort()) {
                const ext = ['.pretty', '.kicad_symdir', '.kicad_sym'].find(e => entry.endsWith(e));
                if (!ext || (kind === 'footprint') !== (ext === '.pretty') || !keep(entry.slice(0, -ext.length)))
                    continue;
                const name = entry.slice(0, -ext.length);
                if (ext === '.kicad_sym')
                    for (const symbol of symbolForms(await readFile(path.join(dir, entry), 'utf8')).keys())
                        out.push(`${name}:${symbol}`);
                else
                    for (const file of await readdir(path.join(dir, entry)))
                        if (file.endsWith(kind === 'footprint' ? '.kicad_mod' : '.kicad_sym'))
                            out.push(`${name}:${file.slice(0, file.lastIndexOf('.'))}`);
            }
            return out.filter(ref => words.every(w => ref.toLowerCase().includes(w)));
        },
        async read(p) {
            const { kind, rest } = split(p), file = path.join(dirs[kind], ...rest.split('/'));
            // A path of the library never leaves its folder.
            if (rest.split('/').includes('..') || !existsSync(file))
                return null;
            return new Uint8Array(await readFile(file));
        },
    };
}

/**
 * The platform's shipped libraries, read over HTTP as the public files they are, with no credential. `platform`:
 * `async () => ({ api })`, the platform this host is on (its account's, account.mjs). A folder is listed once for a
 * source; a find asks the platform's listing (`GET /kicad/library/refs`).
 */
export function platformSource(platform, fetchImpl = fetch) {
    const owner = `owner=user&ownerScope=${encodeURIComponent(KICAD_LIBRARY_ACCOUNT)}`;
    const listings = new Map();
    async function get(route) {
        const { api } = await platform();
        const base = (api || 'https://api.commandagi.com').replace(/\/+$/, '').replace(/\/v1$/, '');
        // A read changes nothing, so an answer that says "try again" (a 5xx, a 429) is asked for again, three times in all.
        for (let attempt = 1; ; attempt++) {
            let res;
            try {
                res = await fetchImpl(`${base}${route}`);
            }
            catch (e) {
                throw Error(`the platform's KiCad libraries (${KICAD_LIBRARY_ADDRESS}) were not reached at ${base}: ${e.cause?.code ?? e.cause?.errors?.[0]?.code ?? e.message}`);
            }
            if (attempt === 3 || (res.status < 500 && res.status !== 429))
                return res;
            await new Promise(resolve => setTimeout(resolve, 400 * attempt));
        }
    }
    const folder = dir => {
        if (!listings.has(dir)) {
            const listing = get(`/drive/public?${owner}&path=${encodeURIComponent(dir ? `${KICAD_LIBRARY_FOLDER}/${dir}` : KICAD_LIBRARY_FOLDER)}`).then(async res => {
                if (!res.ok)
                    throw Error(`the platform's KiCad libraries (${KICAD_LIBRARY_ADDRESS}) did not list ${dir}: HTTP ${res.status}`);
                return new Map(((await res.json()).files ?? []).map(f => [f.name, f.id]));
            });
            listing.catch(() => listings.delete(dir));
            listings.set(dir, listing);
        }
        return listings.get(dir);
    };
    /** The bytes of a file of the library, or null: a find lists a folder once, and the file is read by its id. */
    async function readPublic(p) {
        const at = p.lastIndexOf('/'), id = (await folder(at < 0 ? '' : p.slice(0, at))).get(p.slice(at + 1));
        if (!id)
            return null;
        const res = await get(`/drive/${encodeURIComponent(id)}/content`);
        if (res.status === 404)
            return null;
        if (!res.ok)
            throw Error(`the platform's KiCad libraries (${KICAD_LIBRARY_ADDRESS}) did not give ${p}: HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
    };
    // The release's own record of what its files say of their terms (`provenance.json` at the library's root), read
    // once for this source: a source with no record answers no notice.
    let record;
    const provenance = () => (record ??= readPublic('provenance.json').then(bytes => bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null).catch(() => null));
    return {
        where: () => KICAD_LIBRARY_ADDRESS,
        attribution: () => KICAD_ATTRIBUTION,
        async find(kind, words, library) {
            const res = await get(`/kicad/library/refs?${new URLSearchParams({ kind, words: words.join(' '), ...(library === null ? {} : { library }) })}`);
            if (!res.ok)
                throw Error(`the platform's KiCad libraries (${KICAD_LIBRARY_ADDRESS}) did not answer the search (GET /kicad/library/refs: HTTP ${res.status}); a part is still read by its ref`);
            return (await res.json()).refs ?? [];
        },
        read: readPublic,
        // The notice one library folder carries, from the release's record at the library's root: two files read, and
        // no answer when the platform's record has not reached that release.
        async notice(kind, library) {
            const found = await provenance();
            return found ? kicadNotice(found, kind, library) : undefined;
        },
    };
}

/**
 * This host's source of KiCad's libraries: each kind from its folder on this computer when it has one, else from the
 * platform. A kind the platform cannot give either (no network) is refused with both ways to get it.
 */
export function kicadSource({ env = process.env, platform = async () => ({ api: null }), fetchImpl } = {}) {
    const dirs = kicadFolders(env), local = folderSource(dirs), shipped = platformSource(platform, fetchImpl);
    const of = kind => (dirs[kind] ? local : shipped);
    const reach = async (kind, run) => {
        try {
            return await run(of(kind));
        }
        catch (e) {
            if (dirs[kind] || !/were not reached/.test(e.message))
                throw e;
            throw Error(`KiCad's ${kind} libraries are not on this computer, and ${e.message}. To read them here: ${howToInstall(kind)}`);
        }
    };
    return {
        where: kind => of(kind).where(kind),
        attribution: kind => of(kind).attribution?.(kind),
        notice: (kind, library) => of(kind).notice?.(kind, library),
        find: (kind, words, library) => reach(kind, s => s.find(kind, words, library)),
        read: p => reach(split(p).kind, s => s.read(p)),
    };
}

/**
 * Where the lists look (docs/addresses.md § the lists): a choice of device definition, world or dashboard template, the
 * new tab's proposals and a part's engineering material (./materials.js) come from the files found along a SEARCH PATH — the pane's folder and every folder above it to its drive's root, then
 * the user level, then cloud://home/user-commandagi/global. Each entry says where it lives; nothing hides another (two files with one folder
 * name are two entries). Pure: the folders, and the files a listing of one holds.
 */
import { parseAddress, address } from './addresses.js';
/** The languages a document in code is written in (TSX, JSX, Python, Rust): a regex fragment for its last extension. */
export const CODE = '(?:[jt]sx|py|rs)';
/** The extensions of a document in code. */
export const CODE_EXTENSIONS = Object.freeze(['tsx', 'jsx', 'py', 'rs']);
/**
 * A document in code whose name ends in `head` (a regex source) and one of the languages:
 * `codeFile('(^|/)world')` matches `worlds/shop/world.py`; `codeFile('\\.dashboard', 'i')` matches `Bench.dashboard.rs`.
 */
export const codeFile = (head, flags = '') => new RegExp(`${head}\\.${CODE}$`, flags);
/** A 3D document in code (`<name>.3d.tsx`): a design, which may place units and hold a scene (./designs.js). */
export const DESIGN_FILE = codeFile('\\.3d', 'i');
/** Whether a read file (`{ address }`) is a design. */
export const isDesign = file => DESIGN_FILE.test(String(file?.address ?? ''));
/** Whether every run of a read file is simulated: a design's (a unit of a design is never real). */
export const simulatedOnly = isDesign;
/** A world's file in code (`world.tsx`, `world.py`, `world.rs`). */
export const WORLD_FILE = codeFile('(^|/)world');
/**
 * Whether a read world (or a design a pane shows as one) names real things: every world does (docs/worlds-and-runs.md
 * § a world names real things), a design never.
 */
export const realWorld = w => !!w && !simulatedOnly(w);
/**
 * Whether a read file is a world: what a physical run may be of with a unit in it (streams.js unitMayJoin). Known by its
 * file's name; a world held in memory with no address is one when it is read as a world (`units`, no design).
 */
export const isWorld = file => realWorld(file) && (WORLD_FILE.test(String(file.address ?? '')) || (file.address === undefined && Array.isArray(file.units)));
/**
 * What each list looks for in a folder: `<kind>/<name>/<file>` or `<kind>/<name><ext>`. Each is code in any of the
 * languages (docs/formats.md § the ontology's files); a folder holding a `.tsx` and a `.py` lists both: two files are
 * two entries.
 */
export const CATALOGS = Object.freeze({
    devices: { dir: 'devices', files: CODE_EXTENSIONS.map(x => `definition.${x}`) },
    worlds: { dir: 'worlds', files: CODE_EXTENSIONS.map(x => `world.${x}`) },
    dashboards: { dir: 'dashboards', ext: CODE_EXTENSIONS.map(x => `.dashboard.${x}`) },
    // A skill a computer-use harness distils (docs/computer-use.md § skills and frozen chains): `skills/<name>/skill.tsx`.
    skills: { dir: 'skills', files: CODE_EXTENSIONS.map(x => `skill.${x}`) },
    // An agent instance (docs/agents.md § files): `agents/<folder>/agent.tsx`. A host runs the ones of its CLI harnesses.
    agents: { dir: 'agents', files: CODE_EXTENSIONS.map(x => `agent.${x}`) },
    // A proposal is a task with status `proposed` (docs/suggestions.md § proposals): `proposals/<name>.task.tsx`.
    proposals: { dir: 'proposals', ext: ['.task.tsx', '.task.jsx', '.task.py', '.task.rs'] },
    // An engineering materials table (./materials.js): `materials/<name>.csv`. Recorded data, not a document in code.
    materials: { dir: 'materials', ext: ['.csv'] }
});
/** Whether a file name is one a catalog of `kind` lists (`world.tsx`, `bench.dashboard.py`). */
export const catalogFile = (kind, name) => { const c = CATALOGS[kind]; return c.ext ? c.ext.some(x => name.endsWith(x) && name.length > x.length) : c.files.includes(name); };
/** A document whose source of truth is code. */
export const isCodeDocument = name => codeFile('', 'i').test(name);
/** The language of a document in code (`tsx`, `jsx`, `py`, `rs`), by its last extension; null for any other file. */
export const codeLanguage = name => isCodeDocument(name) ? String(name).split('.').pop().toLowerCase() : null;
/**
 * The folders of the search path for a pane at `folder` (an address): it and every folder above it, root last; then
 * `user` (the user level's folder address, or null); then `global` (cloud://home/user-commandagi/global unless given). Each appears once.
 */
export function searchPath(folder, { user = null, global = 'cloud://home/user-commandagi/global' } = {}) {
    const out = [];
    if (folder) {
        const { drive, path } = parseAddress(folder), segs = path.split('/').filter(Boolean);
        for (let n = segs.length; n >= 0; n--)
            out.push(address(drive, segs.slice(0, n).join('/')));
    }
    for (const f of [user, global])
        if (f && !out.includes(f))
            out.push(f);
    return out;
}
/** The user level, as a ref names it: each reader maps it to its user folder (`~/.commandagi/`). */
export const USER_LEVEL = '~/.commandagi/';
/** How many folders above a ref's folder are looked at, at most: a drive deeper than this is not walked. */
const MAX_UP = 64;
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
/** A catalog's file at the end of a path: `devices/<name>/definition.tsx`, `dashboards/<name>.dashboard.tsx`. */
const CATALOG_TAIL = new RegExp(`^(?:(.*)/)?((?:${Object.values(CATALOGS).map(c => c.ext ? `${c.dir}/[^/]+(?:${c.ext.map(x => x.replace(/\./g, '\\.')).join('|')})` : `${c.dir}/[^/]+/(?:${c.files.map(x => x.replace(/\./g, '\\.')).join('|')})`).join('|')}))$`);
/** A relative ref with its `.` and `..` resolved; the `..` that leave its folder stay in front. */
function plainRef(ref) {
    const out = [];
    for (const p of ref.split('/')) {
        if (p === '' || p === '.')
            continue;
        if (p === '..' && out.length && out[out.length - 1] !== '..')
            out.pop();
        else
            out.push(p);
    }
    return out.join('/');
}
/**
 * WHERE A REF TO A CATALOG'S FILE IS LOOKED FOR, nearest first (docs/addresses.md § the lists): a ref from a file's
 * folder to `devices/<name>/definition.tsx` (any catalog's shape) is read as written, then as the same path from each
 * folder above the one it names (`near`: a reader stops where a path leaves its drive), then at the user level and in
 * `cloud://home/user-commandagi/global` (`far`). An address, or a ref to a file of no catalog's shape, is read only as written.
 */
export function refSearchPath(ref) {
    if (SCHEME.test(ref))
        return { near: [ref], far: [] };
    const plain = plainRef(ref), m = CATALOG_TAIL.exec(plain);
    if (!m)
        return { near: [plain], far: [] };
    const from = m[1] ?? '', tail = m[2];
    const near = [plain];
    for (let up = 1; up <= MAX_UP; up++)
        near.push(plainRef(`${from ? `${from}/` : ''}${'../'.repeat(up)}${tail}`));
    return { near, far: [USER_LEVEL + tail, `cloud://home/user-commandagi/global/${tail}`] };
}
/**
 * A ref read along its search path (refSearchPath): the first place `read` finds it → { at, value }, else null. `read`
 * answers null (or undefined) for a file that is not there, and throws where a path leaves its drive: no folder above
 * that is asked, and the user level and cloud://home/user-commandagi/global still are. A throw for the ref as written is the answer.
 */
export async function readAlongSearchPath(ref, read) {
    const { near, far } = refSearchPath(ref);
    for (const at of near) {
        let got;
        try {
            got = await read(at);
        }
        catch (e) {
            if (at === near[0])
                throw e;
            break;
        }
        if (got !== null && got !== undefined)
            return { at, value: got };
    }
    for (const at of far) {
        const got = await read(at).catch(() => null);
        if (got !== null && got !== undefined)
            return { at, value: got };
    }
    return null;
}
/**
 * The files of one kind a folder holds, from the listings of its catalog folder: `entries` is the listing of
 * `<folder>/<dir>` ([{ name, kind }]), `inside(name)` the listing of one entry's folder (for kinds that keep a file per
 * folder). → [file addresses].
 */
export async function catalogIn(folder, kind, { list }) {
    const c = CATALOGS[kind];
    if (!c)
        throw Error(`no catalog ${kind}`);
    const base = address(parseAddress(folder).drive, [parseAddress(folder).path, c.dir].filter(Boolean).join('/'));
    const entries = await list(base).catch(() => []);
    if (c.ext)
        return entries.filter(e => e.kind !== 'directory' && catalogFile(kind, e.name)).map(e => address(parseAddress(base).drive, `${parseAddress(base).path}/${e.name}`));
    const out = [];
    for (const e of entries.filter(e => e.kind === 'directory')) {
        const inner = await list(address(parseAddress(base).drive, `${parseAddress(base).path}/${e.name}`)).catch(() => []);
        for (const file of c.files)
            if (inner.some(f => f.name === file && f.kind !== 'directory'))
                out.push(address(parseAddress(base).drive, `${parseAddress(base).path}/${e.name}/${file}`));
    }
    return out;
}

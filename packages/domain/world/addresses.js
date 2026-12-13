/**
 * Addresses and refs (docs/addresses.md). Every file has one address: a drive and a path in it.
 *
 *   cloud://home/<account>/<path>      a person's or an organisation's files in the cloud; what ships with
 *                                      CommandAGI is two public folders of the platform's own account,
 *                                      cloud://home/user-commandagi/global/ and cloud://home/user-commandagi/examples/
 *   local://<host-id>/<mount>/<path>   a drive a host offers (its home is the mount `home`)
 *   browser://<path>                   this browser's own storage
 *   share://<token>/<path>             what a share link reaches (read-only)
 *   folder://<name>/<path>             a folder this browser opened (File System Access)
 *   picked://<n>/<path>                files picked in a dialog (gone with the page)
 *
 * A ref is a path relative to the folder of the file that holds it, or an absolute address. Pure: strings only.
 */
const SEG = /^[A-Za-z0-9._~@+-][A-Za-z0-9 ._~@+()-]*$/;
/** The drive part of each scheme: how many segments after `<scheme>://` name the drive. */
const DRIVE_SEGMENTS = { cloud: null, local: 2, browser: 0, share: 1, folder: 1, picked: 1 };
export const SCHEMES = Object.keys(DRIVE_SEGMENTS);
/** Whether `ref` is an absolute address (`<scheme>://…`). */
export const isAddress = ref => typeof ref === 'string' && /^[a-z]+:\/\//.test(ref);
function cleanSegments(path, what) {
    const out = [];
    for (const s of String(path ?? '').split('/')) {
        if (!s || s === '.')
            continue;
        if (s === '..' || s.includes('\\') || s.includes('\0'))
            throw Error(`${what}: not a clean path: ${String(path).slice(0, 160)}`);
        out.push(s);
    }
    return out;
}
/** The account whose Drive holds what ships with CommandAGI (docs/namespace.md § where things live). */
export const SHIPPED_ACCOUNT = 'user-commandagi';
/** That account's drive. */
export const SHIPPED_DRIVE = `cloud://home/${SHIPPED_ACCOUNT}`;
/** What ships: the device definitions, simulations, factories, agents, dashboards, trust lists and the global settings. */
export const GLOBAL = `${SHIPPED_DRIVE}/global`;
/** The example folders that ship (`<name>/…`). */
export const EXAMPLES = `${SHIPPED_DRIVE}/examples`;
/** The two shipped folders: anyone may read them (docs/addresses.md § what ships). */
export const SHIPPED_FOLDERS = Object.freeze(['global', 'examples']);
/**
 * The path of a shipped file or folder in the platform account's Drive (`global/<path>`, `examples/<name>/<path>`,
 * `global`, `examples`), which is also the path every build serves it at (`/global/…`, `/examples/…`); null for any
 * other address or a string that is none.
 */
export function shippedPath(a) {
    let p;
    try {
        p = parseAddress(a);
    }
    catch {
        return null;
    }
    if (p.drive !== SHIPPED_DRIVE)
        return null;
    const top = p.path.split('/')[0];
    return SHIPPED_FOLDERS.includes(top) ? p.path : null;
}
/**
 * The path of a file of what ships inside `global/` (`devices/x/definition.tsx`; '' for the folder itself), or null for
 * any other address.
 */
export function globalPathOf(a) {
    const p = shippedPath(a);
    return p === 'global' ? '' : p?.startsWith('global/') ? p.slice('global/'.length) : null;
}
/** Whether an address names a shipped file or folder (in either shipped folder). */
export const isShipped = a => shippedPath(a) !== null;
/** The address of `path` in what ships (`global/`). */
export const globalAddress = (path = '') => address(GLOBAL, path);
/** `cloud://home/<account>` is a cloud drive. */
function cloudDrive(segs, a) {
    if (segs[0] === 'home' && segs[1])
        return 2;
    throw Error(`not an address (cloud:// is cloud://home/<account>/…): ${a.slice(0, 160)}`);
}
/** An address split into `{ scheme, drive, path }` (`drive` is the address of the drive's root, `path` its path in it). */
export function parseAddress(a) {
    const m = /^([a-z]+):\/\/(.*)$/.exec(typeof a === 'string' ? a : '');
    if (!m || !(m[1] in DRIVE_SEGMENTS))
        throw Error(`not an address: ${String(a).slice(0, 160)}`);
    const [, scheme, rest] = m, segs = cleanSegments(rest, 'address');
    const n = scheme === 'cloud' ? cloudDrive(segs, a) : DRIVE_SEGMENTS[scheme];
    if (segs.length < n)
        throw Error(`not an address (its drive is incomplete): ${a.slice(0, 160)}`);
    return { scheme, drive: `${scheme}://${segs.slice(0, n).join('/')}`, path: segs.slice(n).join('/') };
}
/** The address of `path` on `drive` (a drive address, as parseAddress names it). */
export function address(drive, path = '') {
    const raw = String(drive), d = raw.endsWith('://') ? raw : raw.replace(/\/+$/, ''), p = cleanSegments(path, 'path').join('/');
    if (!p)
        return d;
    return d.endsWith('://') ? `${d}${p}` : `${d}/${p}`;
}
export const driveOf = a => parseAddress(a).drive;
export const pathOf = a => parseAddress(a).path;
/** The folder an address is in (its drive's root for a file at the root). */
export function folderOf(a) {
    const { drive, path } = parseAddress(a);
    return address(drive, path.split('/').slice(0, -1).join('/'));
}
/**
 * The address a ref names, read in the file at `from` (an address): an absolute ref as it is; a relative one against
 * the folder `from` is in. A relative ref may climb with `..`, never above its drive's root.
 */
export function resolveRef(from, ref) {
    if (typeof ref !== 'string' || !ref)
        throw Error('a ref is a path or an address');
    if (isAddress(ref)) {
        const { drive, path } = parseAddress(ref);
        return address(drive, path);
    }
    if (ref.startsWith('/'))
        throw Error(`a ref is relative or an address, not ${ref.slice(0, 160)}`);
    const { drive, path } = parseAddress(from), segs = path.split('/').filter(Boolean).slice(0, -1);
    for (const s of ref.split('/')) {
        if (!s || s === '.')
            continue;
        if (s === '..') {
            if (!segs.length)
                throw Error(`${ref} climbs above the root of ${drive}`);
            segs.pop();
        }
        else if (s.includes('\\') || s.includes('\0'))
            throw Error(`not a clean ref: ${ref.slice(0, 160)}`);
        else
            segs.push(s);
    }
    return address(drive, segs.join('/'));
}
/** The ref the file at `from` holds for `to`: relative when both are on one drive, else `to`'s address. */
export function refFrom(from, to) {
    return refTo(folderOf(from), to);
}
/** The ref a folder (`folder`, an address) holds for `to`: relative when both are on one drive, else `to`'s address. */
export function refTo(folder, to) {
    const a = parseAddress(folder), b = parseAddress(to);
    if (a.drive !== b.drive)
        return address(b.drive, b.path);
    const here = a.path.split('/').filter(Boolean), there = b.path.split('/').filter(Boolean);
    let i = 0;
    while (i < here.length && i < there.length - 1 && here[i] === there[i])
        i++;
    return [...here.slice(i).map(() => '..'), ...there.slice(i)].join('/') || there.at(-1);
}
/** Whether `a` is the folder `root` or inside it (both addresses). */
export function within(a, root) {
    const x = parseAddress(a), r = parseAddress(root);
    return x.drive === r.drive && (!r.path || x.path === r.path || x.path.startsWith(r.path + '/'));
}
/** A short label for an address: the last path segment, else the drive. */
export const nameOf = a => { const { drive, path } = parseAddress(a); return path ? path.split('/').pop() : drive; };
export const validSegment = s => SEG.test(s);
/**
 * A free name in a folder whose names are `taken`: "part.stl", then "part-2.stl", … An export never silently replaces
 * a file: the shell's editors and the local host's operation tools both name a made file with this.
 */
export function freeName(name, taken) {
    if (!taken.has(name))
        return name;
    const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 2;; i++)
        if (!taken.has(`${stem}-${i}${ext}`))
            return `${stem}-${i}${ext}`;
}
/**
 * The shell's link that opens the file at `a` by its address (`/file?path=<address>`, docs/regions.md § the address):
 * an agent's `agent.tsx`, a thread's run (`…/runs/<id>/run.json`), any file. `question` opens a run on that question.
 * Every link to a file is this one link; there is no page per kind of thing.
 */
export function fileHref(a, { question } = {}) {
    parseAddress(a);
    return `/file?path=${encodeURIComponent(a)}${question ? `&question=${encodeURIComponent(question)}` : ''}`;
}

/**
 * THE DRIVES THIS HOST OFFERS (docs/addresses.md § drives a device offers). Every file this host reads or writes has an
 * address, and this module maps the two ways:
 *
 *   local://<host-id>/home/<path>             the person's home folder (the mount `home`)
 *   local://<host-id>/home/.commandagi/<path> the user level (~/.commandagi; its own door, /user/*)
 *   local://<host-id>/<name>/<path>           a folder the settings offer (`host.mounts`: [{ dir, name? }]: the name
 *                                             is the folder's own when not given), or a connector's tree
 *                                             ([{ connector, name? }]: read-only, no folder here; ./connector-mounts.mjs)
 *   cloud://home/user-commandagi/global/<path>          what ships, from this host's own copy (global; read-only)
 *   cloud://home/user-commandagi/examples/<name>/<path> the example folders, from this host's copy (examples; read-only)
 *
 * A mount's name is public; its `dir` never leaves this host (no answer, listing or error names it), so the folders
 * above a mount stay private. `host.mounts` is read from this computer's own settings files (global and user levels,
 * never a folder's) and read again when either file changes. Sync: every call maps strings and stats two files.
 */
import { readFileSync, statSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseJsonc, mergeSettings, mountName } from '../../domain/world/settings.js';
import { parseAddress, address, SHIPPED_DRIVE, GLOBAL as GLOBAL_ADDRESS, EXAMPLES as EXAMPLES_ADDRESS } from '../../domain/world/addresses.js';
const refuse = (message, status = 400) => Object.assign(Error(message), { status });
const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
const real = p => { try {
    return realpathSync(p);
}
catch {
    return path.resolve(p);
} };
export const MOUNT_NAME = /^[A-Za-z0-9._-]{1,64}$/;
/**
 * `hostId` this host's id; `home` the home folder; `user` the user level (~/.commandagi, which may sit outside home in a
 * test); `global` and `examples` this host's copies of cloud://home/user-commandagi/global and its examples.
 */
export function createMounts({ hostId, home, user, global, examples }) {
    const settingsFiles = [['global', path.join(global, 'settings.json')], ['user', path.join(user, 'settings.json')]];
    let seen = null, offered = [], connectors = [];
    /** host.mounts from this computer's settings, read again when a settings file changed (its mtime or size). */
    function configured() {
        const stamp = settingsFiles.map(([, f]) => { try {
            const s = statSync(f);
            return `${s.mtimeMs}:${s.size}`;
        }
        catch {
            return '-';
        } }).join('|');
        if (stamp === seen)
            return offered;
        seen = stamp;
        const layers = {};
        for (const [level, f] of settingsFiles)
            try {
                layers[level] = parseJsonc(readFileSync(f, 'utf8'));
            }
            catch { /* none, or not readable: no mounts from it */ }
        try {
            const all = (mergeSettings(layers, { folders: [] }).get('host.mounts') ?? [])
                .filter(m => (typeof m?.dir === 'string' && m.dir.startsWith('/')) || typeof m?.connector === 'string')
                .map(m => (typeof m.dir === 'string' ? { name: mountName(m), dir: path.resolve(m.dir) } : { name: mountName(m), connector: m.connector }))
                .filter(m => MOUNT_NAME.test(m.name) && m.name !== 'home')
                // A name is public: two mounts that would share one offer the first only, never silently the second.
                .filter((m, i, all) => all.findIndex(x => x.name === m.name) === i);
            offered = all.filter(m => m.dir);
            connectors = all.filter(m => m.connector);
        }
        catch {
            offered = [];
            connectors = [];
        }
        return offered;
    }
    const drive = name => `local://${hostId}/${name}`;
    const userAddress = address(drive('home'), '.commandagi');
    const globalRoot = GLOBAL_ADDRESS, examplesRoot = EXAMPLES_ADDRESS;
    /** Every mount: `home` first, then the ones the settings offer ({ name, dir }: dir is this host's only). */
    const list = () => [{ name: 'home', dir: path.resolve(home) }, ...configured()];
    const mount = name => list().find(m => m.name === name) ?? null;
    /** The connector mounts the settings offer ({ name, connector }): a connector's tree, no folder on this host. */
    const connectorMounts = () => (configured(), connectors);
    const connector = name => connectorMounts().find(m => m.name === name) ?? null;
    /** The absolute path an address names on this host → { abs, root, kind, mount?, writable } or a refusal. */
    function locate(a) {
        let p;
        try {
            p = parseAddress(a);
        }
        catch (e) {
            throw refuse(e.message);
        }
        const segs = p.path.split('/').filter(Boolean);
        // What ships is the platform account's two public folders, global/ and examples/: this host's copies of them.
        if (p.drive === SHIPPED_DRIVE && segs[0] === 'examples') {
            if (!segs[1])
                return { abs: examples, root: examples, kind: 'examples', writable: false };
            return { abs: path.join(examples, ...segs.slice(1)), root: path.join(examples, segs[1]), kind: 'example', example: segs[1], writable: false };
        }
        if (p.drive === SHIPPED_DRIVE && segs[0] === 'global')
            return { abs: path.join(global, ...segs.slice(1)), root: global, kind: 'global', writable: false };
        if (p.scheme !== 'local')
            throw refuse(`${a} is not a file of this host (it reads local://${hostId}/…, ${GLOBAL_ADDRESS}/… and ${EXAMPLES_ADDRESS}/…)`, 409);
        const [, host, name] = /^local:\/\/([^/]+)\/(.+)$/.exec(p.drive) ?? [];
        if (host !== hostId)
            throw refuse(`${a} is on host ${host}, not this one (${hostId}): reach it through that host`, 409);
        if (name === 'home' && segs[0] === '.commandagi')
            return { abs: path.join(user, ...segs.slice(1)), root: user, kind: 'user', mount: 'home', writable: true };
        const m = mount(name);
        if (!m && connector(name))
            throw refuse(`${name} is a connector's tree: it has no folder on this computer, and is listed and read through its connector, read-only`, 409);
        if (!m)
            throw refuse(`this host offers no drive ${name}`, 404);
        return { abs: path.join(m.dir, ...segs), root: m.dir, kind: 'mount', mount: m.name, rel: segs.join('/'), writable: true };
    }
    /** The address of an absolute path on this host, or null when no drive of it holds the path. */
    function addressOf(abs) {
        const r = real(abs), sub = root => path.relative(real(root), r).split(path.sep).filter(Boolean).join('/');
        if (inside(r, real(examples)))
            return address(examplesRoot, sub(examples));
        if (inside(r, real(global)))
            return address(globalRoot, sub(global));
        if (inside(r, real(user)))
            return address(userAddress, sub(user));
        // The mount that holds it most closely (a mount may sit inside home).
        const holders = list().filter(m => inside(r, real(m.dir))).sort((x, y) => real(y.dir).length - real(x.dir).length);
        return holders.length ? address(drive(holders[0].name), sub(holders[0].dir)) : null;
    }
    /** The absolute path of an address of this host (see locate). */
    const pathOf = a => locate(a).abs;
    /**
     * Whether this host writes the folder or file at an address: a drive of its own, never its copies of cloud://home/user-commandagi/global
     * and the examples (also where a mount holds them: a mount of the folder this checkout sits in).
     */
    function writable(a) {
        let l;
        try {
            l = locate(a);
        }
        catch {
            return false;
        }
        const r = real(l.abs);
        return l.writable && !inside(r, real(global)) && !inside(r, real(examples));
    }
    /**
     * Where a drive of this host holds its copies of what ships (a developer's checkout in home, or a mount of it):
     * { [mount name]: [{ path, address }] }, each path relative to the mount. The host refuses a write there (writable),
     * so the page marks a file under one read-only as the shipped file it is, not a file of that drive.
     */
    function shippedIn() {
        const out = {};
        for (const m of list())
            for (const [dir, at] of [[global, globalRoot], [examples, examplesRoot]]) {
                const r = real(dir), d = real(m.dir);
                if (r !== d && inside(r, d))
                    (out[m.name] ??= []).push({ path: path.relative(d, r).split(path.sep).join('/'), address: at });
            }
        return out;
    }
    return { hostId, user, list, mount, shippedIn, connectors: connectorMounts, connector, locate, addressOf, pathOf, writable, drive, userAddress, globalRoot, examplesRoot, public: () => [...list().map(m => ({ name: m.name })), ...connectorMounts().map(m => ({ name: m.name, readOnly: true }))] };
}
/**
 * The address of a path on this computer, for a tool that runs beside the host (the CLI, the bench and deploy
 * scripts): this host's drives as its settings offer them, with the id the host keeps in host.json. A host that never
 * started has no id: the caller names an address instead.
 */
export function addressOnThisHost(abs, { user, home, global, examples, configDir = process.env.COMMANDAGI_CONFIG_DIR || user }) {
    let hostId;
    try {
        hostId = JSON.parse(readFileSync(path.join(configDir, 'host.json'), 'utf8')).hostId;
    }
    catch { /* below */ }
    if (typeof hostId !== 'string' || !hostId)
        throw refuse('this computer\'s host has no id yet: start it once (`commandagi daemon start`), or name the address', 409);
    const a = createMounts({ hostId, home, user, global, examples }).addressOf(abs);
    if (!a)
        throw refuse(`${abs} is in none of this host's drives (home, and the folders host.mounts offers)`, 403);
    return a;
}

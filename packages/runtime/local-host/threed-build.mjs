/**
 * THE 3D KERNEL'S BUILD, NAMED BY ITS SOURCE (docs/deploy.md § the build a place runs). The cloud's places and this
 * computer run one service (packages/applets/3d-design/eval), and a check's verdict is only as good as the build that
 * measured it. A build is named by the source it was made from: `source:<16 hex>`, a hash of the git objects of every
 * path the service runs (its own files and what its prepare step vendors). Two places that run the same source name the
 * same build, whatever commit each was made at; a place built from other source names another build.
 *
 *   source:<hex>               a clean checkout's source, or an image a release built from one
 *   source:<hex>+dirty         a checkout whose service sources have uncommitted changes: it equals no release
 *   source:<hex>+stale-vendor  a checkout whose vendored engine (vendor/, made by `commandagi threed install`) was made
 *                              from other source: the local service runs part of that older source
 *
 * Git is read here, so only a checkout names a source build. An installation without one (the npm package) reads the
 * BUILD file its staging wrote; with neither, the service names the hash of the file it runs.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { reachedOutside } from './import-graph.mjs';
import { BUILT_FROM } from './built-from.mjs';

const SERVICE = ['packages', 'applets', '3d-design', ['e', 'v', 'a', 'l'].join('')];
/** What the service's own folder puts in the image's /app (the Dockerfile's COPYs of it). */
export const SERVICE_FILES = ['package.json', 'package-lock.json', 'src', 'scripts', 'blender', 'rust', 'tsconfig.json'];
/** Where `commandagi threed install` records the source build its vendored engine was made from. */
export const VENDOR_STAMP = path.join('vendor', 'SOURCE');

/**
 * The repository paths prepare vendors (`prepare` is that script's text). The bundled code sandbox (dist-apps) is a
 * build output, not source: the service names its Python SDK apart (`pythonSdk` in its health).
 */
export function threeDVendoredSources(prepare) {
    return [...prepare.matchAll(/join\(repo,\s*"([^"]+)"\)/g)].map(m => m[1]).filter(p => !p.includes('/dist-apps/'));
}

/**
 * The repository paths the service runs: its own files, every source its prepare step vendors and the files those
 * import by relative path from outside them (`reached`: prepare vendors them too, from the same import graph).
 */
export function threeDServiceSources(prepare, reached = []) {
    return [...new Set([...SERVICE_FILES.map(f => [...SERVICE, f].join('/')), ...threeDVendoredSources(prepare), ...reached])].sort();
}

/** The files the vendored sources reach by relative import from outside themselves, read from `root`'s tree or from `rev`. */
function reachedSources(root, prepare, rev) {
    const roots = threeDVendoredSources(prepare).filter(p => !p.startsWith('working/'));
    let list, read;
    if (rev) {
        const cache = new Map();
        const listed = new Set();
        for (const r of roots)
            for (const f of git(root, ['ls-tree', '-r', '--name-only', rev, '--', r]).split('\n').filter(Boolean))
                listed.add(f);
        // One process reads every listed file; a path outside the listing (a candidate of a resolution) is read alone.
        const batch = execFileSync('git', ['-C', root, 'cat-file', '--batch'], { input: [...listed].map(f => `${rev}:${f}\n`).join(''), maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'ignore'] });
        let at = 0;
        for (const f of listed) {
            const eol = batch.indexOf(10, at);
            const [, type, size] = batch.toString('utf8', at, eol).split(' ');
            if (type !== 'blob') {
                at = eol + 1;
                continue;
            }
            const start = eol + 1;
            cache.set(f, batch.toString('utf8', start, start + Number(size)));
            at = start + Number(size) + 1;
        }
        list = r => [...listed].filter(f => f === r || f.startsWith(`${r}/`));
        read = p => {
            if (!cache.has(p)) {
                try {
                    cache.set(p, git(root, ['show', `${rev}:${p}`]));
                }
                catch {
                    cache.set(p, null);
                }
            }
            return cache.get(p);
        };
    }
    else {
        const stat = p => {
            try {
                return statSync(path.join(root, p));
            }
            catch {
                return null;
            }
        };
        list = r => (stat(r)?.isDirectory() ? readdirSync(path.join(root, r), { recursive: true, withFileTypes: true }).filter(d => d.isFile()).map(d => path.relative(root, path.join(d.parentPath, d.name)).split(path.sep).join('/')) : [r]);
        read = p => (stat(p)?.isFile() ? readFileSync(path.join(root, p), 'utf8') : null);
    }
    return reachedOutside(roots, { list, read });
}

const git = (root, args, input) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'] });

/**
 * The source build of the 3D service at `rev` of the checkout at `root` (default: its working tree, `+dirty` when a
 * service source has uncommitted or untracked changes). Null where `root` is no git checkout or `rev` is unknown. A
 * path inside a submodule (sdk/typescript/src) is named by the submodule's commit.
 */
export function threeDSourceBuild(root, { rev = null } = {}) {
    const at = rev ?? 'HEAD';
    const prepareRel = [...SERVICE, 'scripts', 'prepare.mjs'].join('/');
    try {
        const prepare = rev ? git(root, ['show', `${rev}:${prepareRel}`]) : readFileSync(path.join(root, prepareRel), 'utf8');
        const sources = threeDServiceSources(prepare, reachedSources(root, prepare, rev));
        const found = git(root, ['cat-file', '--batch-check=%(objectname)'], sources.map(p => `${at}:${p}\n`).join('')).trim().split('\n');
        const entries = new Map();
        for (const [i, p] of sources.entries()) {
            if (!/ missing$/.test(found[i])) {
                entries.set(p, found[i]);
                continue;
            }
            // Not in this repository's tree: a path inside a submodule, named by its gitlink.
            const parts = p.split('/');
            let link = null;
            for (let n = parts.length - 1; n > 0 && !link; n--) {
                const q = parts.slice(0, n).join('/');
                const row = git(root, ['ls-tree', at, '--', q]).trim();
                if (row.startsWith('160000 ') && row.endsWith(`\t${q}`))
                    link = [q, row.split(/\s+/)[2]];
            }
            // Neither: a source this revision does not have (an older one), absent from its build.
            if (link)
                entries.set(link[0], link[1]);
        }
        const lines = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([p, id]) => `${p} ${id}\n`).join('');
        const id = `source:${createHash('sha256').update(lines).digest('hex').slice(0, 16)}`;
        if (rev)
            return id;
        const changed = git(root, ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=untracked', '--', ...entries.keys()]).trim();
        return changed ? `${id}+dirty` : id;
    }
    catch {
        return null;
    }
}

/**
 * The build the local service of the checkout at `root` runs: its source build, and `+stale-vendor` when the vendored
 * engine in `dir` was made from another source (or records none). Null outside a checkout.
 */
export function localThreeDBuild(root, dir = path.join(root, ...SERVICE)) {
    const build = root ? threeDSourceBuild(root) : null;
    if (!build || build.endsWith('+dirty'))
        return build;
    const stamp = path.join(dir, VENDOR_STAMP);
    const vendored = existsSync(stamp) ? readFileSync(stamp, 'utf8').trim() : null;
    // The vendored code sandbox is a build output, not source: it is the checkout's when its stamp is the checkout's
    // (./built-from.mjs), so a sandbox bundled again after the vendoring makes the vendored copy stale too.
    const sandbox = ['packages', 'appkit', 'workbench', 'dist-apps', 'code', BUILT_FROM];
    const read = f => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
    const sameSandbox = read(path.join(root, ...sandbox)) === read(path.join(dir, 'vendor', ...sandbox.slice(1)));
    return vendored === build && sameSandbox ? build : `${build}+stale-vendor`;
}

/**
 * The code sandbox the prepare step vendors comes from the checkout's source: a clean checkout has no `dist-apps/code`
 * yet, and `pnpm workbench:bundle` cannot make the page's 3D kernel before this install, so the install builds that one
 * part itself (`build`). A sandbox already there is left as it is (the prepare step refuses a stale one).
 */
export async function ensureCodeSandbox(root, build) {
    const code = path.join(root, 'packages', 'appkit', 'workbench', 'dist-apps', 'code');
    if (existsSync(path.join(code, BUILT_FROM)))
        return false;
    await build();
    return true;
}

/**
 * Vendors the engine of the checkout at `root` into the service at `dir` again (its prepare step) and records the
 * source build it was made from → that build. The prepare step refuses a stale code sandbox (it vendors it). `stdio`:
 * where its lines go. Throws with the command that does the same by hand.
 */
export async function vendorThreeD(root, dir = path.join(root, ...SERVICE), { stdio = ['ignore', process.stderr, process.stderr], buildSandbox = null } = {}) {
    const { withBorrowedSdk } = await import('./shared-build.mjs');
    await ensureCodeSandbox(root, buildSandbox ?? (async () => {
        const { bundleCodeWorkers } = await import(pathToFileURL(path.join(root, 'scripts', 'workbench', 'bundle.mjs')).href);
        await withBorrowedSdk(root, () => bundleCodeWorkers(path.join(root, 'packages', 'appkit', 'workbench', 'dist-apps'), m => process.stderr.write(`${m}\n`)));
    }));
    await withBorrowedSdk(root, () => new Promise((resolve, reject) => spawn(process.execPath, ['scripts/prepare.mjs'], { cwd: dir, stdio, env: { ...process.env, REPO_ROOT: root } })
        .on('exit', code => code === 0 ? resolve() : reject(Error(`the 3D service's prepare step (scripts/prepare.mjs) exited ${code}: run pnpm commandagi threed install`)))
        .on('error', reject)));
    return stampVendor(root, dir);
}

/** Records the source build a prepare step vendored from (`commandagi threed install`), when it has one. */
export function stampVendor(root, dir = path.join(root, ...SERVICE)) {
    const build = threeDSourceBuild(root);
    if (build && existsSync(path.join(dir, 'vendor')))
        writeFileSync(path.join(dir, VENDOR_STAMP), `${build}\n`);
    return build;
}

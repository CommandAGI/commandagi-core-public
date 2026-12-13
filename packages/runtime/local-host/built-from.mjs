/**
 * WHAT A BUILD OUTPUT WAS BUILT FROM (docs/agent-clis.md § a stale bundle). A gitignored build folder (the code sandbox
 * dist-apps/code, the apps' dist-apps) stays on disk when the checkout moves: after `git checkout` and `git submodule
 * update sdk/typescript`, `commandagi check` ran the SDK of the last `pnpm workbench:bundle`, and refused the new SDK's
 * fields with nothing to say why. So a build writes `built-from.json` into its folder: every file it read (from
 * esbuild's metafile), each with its size, modification time and SHA-256, and the commit of each SDK submodule. A reader
 * compares that to the checkout and refuses a stale build, naming what changed and the command that rebuilds it.
 *
 * Only a checkout is compared (a folder with `.git` at `root`): an installation (the npm package, the 3D service's
 * vendored copy) carries the build it was made with and no sources to hold it to.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const BUILT_FROM = 'built-from.json';
export const SDK_SUBMODULES = ['typescript', 'python', 'rust'];
export const isCheckout = root => !!root && existsSync(path.join(root, '.git'));

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const slash = p => p.split(path.sep).join('/');
const commitOf = dir => {
    try {
        return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    }
    catch {
        return null;
    }
};

/**
 * The folder that holds `sdk/<sub>` for the checkout at `root`: its own, or, in a worktree whose submodule folder is
 * empty, the main checkout's (the bundle builds with it linked in: shared-build.mjs withBorrowedSdk).
 */
function sdkHome(root, sub, memo) {
    if (memo.has(sub))
        return memo.get(sub);
    const own = path.join(root, 'sdk', sub);
    let home = own;
    try {
        if (readdirSync(own).length === 0) {
            const first = execFileSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').find(l => l.startsWith('worktree '))?.slice(9);
            if (first && path.resolve(first) !== path.resolve(root))
                home = path.join(first, 'sdk', sub);
        }
    }
    catch { /* no folder, or no git: its own */ }
    memo.set(sub, home);
    return home;
}

/** A recorded path (relative to the checkout, or absolute outside it) as a file on this disk. */
function located(root, rel, memo) {
    if (path.isAbsolute(rel))
        return rel;
    const m = /^sdk\/([^/]+)\/(.*)$/.exec(rel);
    return m && SDK_SUBMODULES.includes(m[1]) ? path.join(sdkHome(root, m[1], memo), m[2]) : path.join(root, rel);
}

/**
 * A file the build read, as the stamp names it: relative to `root`, with a path through an SDK folder linked in from
 * the main checkout (or esbuild's resolved form of it) named `sdk/<sub>/…` as the checkout names it.
 */
export function stampPath(root, file) {
    const abs = path.resolve(root, file);
    for (const sub of SDK_SUBMODULES) {
        let real = null;
        try {
            real = realpathSync(path.join(root, 'sdk', sub));
        }
        catch { /* not there */ }
        if (real && (abs === real || abs.startsWith(real + path.sep)))
            return `sdk/${sub}/${slash(path.relative(real, abs))}`;
    }
    const rel = path.relative(root, abs);
    return rel.startsWith('..') ? abs : slash(rel);
}

/** Writes `built-from.json` into `dir`: the `files` (paths as esbuild gives them, relative to `root`) that exist. */
export function recordBuiltFrom(dir, root, files) {
    const memo = new Map(), listed = {};
    for (const f of [...new Set([...files].map(f => stampPath(root, f)))].sort()) {
        const at = located(root, f, memo);
        let s;
        try {
            s = statSync(at);
        }
        catch {
            continue;
        }
        if (s.isFile())
            listed[f] = [s.size, Math.floor(s.mtimeMs), sha256(readFileSync(at))];
    }
    const sdk = Object.fromEntries(SDK_SUBMODULES.map(sub => [sub, commitOf(sdkHome(root, sub, memo))]));
    writeFileSync(path.join(dir, BUILT_FROM), `${JSON.stringify({ sdk, files: listed })}\n`);
    return { sdk, files: Object.keys(listed).length };
}

/**
 * The paths of the stamp in `dir` whose file in the checkout at `root` is not the one the build read (changed, or gone),
 * or null when `dir` has no stamp. A file whose size and modification time are the ones recorded is not read again.
 */
export function changedSince(dir, root) {
    let stamp;
    try {
        stamp = JSON.parse(readFileSync(path.join(dir, BUILT_FROM), 'utf8'));
    }
    catch {
        return null;
    }
    const memo = new Map(), changed = [];
    for (const [rel, [size, mtime, hash]] of Object.entries(stamp.files ?? {})) {
        const at = located(root, rel, memo);
        let s;
        try {
            s = statSync(at);
        }
        catch {
            changed.push(rel);
            continue;
        }
        if (s.size === size && Math.floor(s.mtimeMs) === mtime)
            continue;
        if (s.size !== size || sha256(readFileSync(at)) !== hash)
            changed.push(rel);
    }
    return { sdk: stamp.sdk ?? {}, changed, memo };
}

const gitOut = (dir, args) => {
    try {
        return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    }
    catch {
        return null;
    }
};
/**
 * The first SDK submodule whose folder is at an ancestor of the commit the checkout's HEAD pins (or at a commit that
 * folder does not have the pin of): `{ sub, at, pin }`, or null. A folder ahead of its pin is an SDK being edited, not
 * stale; a folder with no gitlink (the borrowed SDK of a worktree, a checkout that does not track it) says nothing.
 */
export function sdkBehindPin(root) {
    const memo = new Map();
    for (const sub of SDK_SUBMODULES) {
        const pin = /^160000 commit ([0-9a-f]{40})\t/.exec(gitOut(root, ['ls-tree', 'HEAD', `sdk/${sub}`]) ?? '')?.[1];
        const home = sdkHome(root, sub, memo), at = commitOf(home);
        if (!pin || !at || at === pin)
            continue;
        const known = gitOut(home, ['cat-file', '-t', pin]) === 'commit';
        if (!known || gitOut(home, ['merge-base', '--is-ancestor', at, pin]) !== null)
            return { sub: `sdk/${sub}`, at, pin };
    }
    return null;
}

/**
 * Why the build in `dir` is not what the checkout at `root` builds now, or null when it is (or `root` is no checkout).
 * `what` names the build in the sentence; `command` the one that rebuilds it.
 */
export function staleBuild(dir, root, { what = path.relative(root ?? '', dir) || dir, command = 'pnpm workbench:bundle' } = {}) {
    if (!isCheckout(root))
        return null;
    // An SDK folder behind the commit the checkout pins builds the older SDK, so a bundle that matches it is stale
    // too (2026-11-06: the shared checkout's sdk/typescript had no brands.ts, and `commandagi check` refused a brand).
    const behind = sdkBehindPin(root);
    if (behind)
        return `${what} would run an older SDK: ${behind.sub} is at ${behind.at.slice(0, 12)}, behind the ${behind.pin.slice(0, 12)} this checkout pins: run git submodule update --init ${behind.sub}, then ${command}`;
    const seen = changedSince(dir, root);
    if (!seen)
        return `${what} records nothing of what it was built from (no ${BUILT_FROM}; it was built before builds recorded it, or by hand): run ${command}`;
    if (!seen.changed.length)
        return null;
    const moved = SDK_SUBMODULES.filter(sub => seen.changed.some(f => f.startsWith(`sdk/${sub}/`)))
        .map(sub => `sdk/${sub} is at ${commitOf(sdkHome(root, sub, seen.memo))?.slice(0, 12) ?? 'no commit'} and it was built at ${seen.sdk[sub]?.slice(0, 12) ?? 'no commit'}`);
    const shown = seen.changed.slice(0, 3).join(', ') + (seen.changed.length > 3 ? ` and ${seen.changed.length - 3} more` : '');
    return `${what} was built from other sources than this checkout has, so it would run an older ${moved.length ? 'SDK' : 'build'}: ${moved.length ? `${moved.join('; ')}; ` : ''}${seen.changed.length} file${seen.changed.length === 1 ? '' : 's'} changed since (${shown}). Run ${command}`;
}

const DIST = 'packages/appkit/workbench/dist-apps/';
const SERVED = [['code/', 'code', 'the code sandbox'], ['kernel/3d/', 'kernel/3d', "the page's 3D kernel"]];
const served = new Map();
/**
 * Why the host must not serve `rel` (a path of the checkout at `root`) from a stale build, or null: the code sandbox's
 * files, the page kernel's, and the apps' index.json (the page's door to every app; `appsWatched`: the dev server's
 * watcher rebuilds the apps, and its stamp, on each change). A verdict is kept for a second.
 */
export function staleServed(rel, root, { appsWatched = false } = {}) {
    if (!rel.startsWith(DIST))
        return null;
    const sub = rel.slice(DIST.length);
    const hit = SERVED.find(([prefix]) => sub.startsWith(prefix)) ?? (sub === 'index.json' && !appsWatched ? ['', '', 'the bundled apps'] : null);
    if (!hit)
        return null;
    const dir = path.join(root, DIST, hit[1]), kept = served.get(dir);
    if (kept && Date.now() - kept.at < 1000)
        return kept.why;
    const why = existsSync(dir) ? staleBuild(dir, root, { what: `${hit[2]} (${DIST}${hit[1]})`.replace(/\/\)$/, ')') }) : null;
    served.set(dir, { at: Date.now(), why });
    return why;
}

/**
 * Build products shared by the worktrees of one machine (docs/agent-clis.md § a task worktree's bundle and 3D service).
 * A folder is kept under the cache root, named by a key over its inputs; a worktree whose inputs give the same key
 * copies it instead of building. The cache is only a speed: a miss builds as before, and a copy is never linked, so a
 * worktree that writes into its copy cannot change another's.
 *
 * Root: $COMMANDAGI_BUILD_CACHE, else $XDG_CACHE_HOME/commandagi/builds, else ~/.cache/commandagi/builds.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { cp, mkdir, readdir, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const KEEP_ENTRIES = 6;

export function buildCacheRoot(env = process.env) {
    return env.COMMANDAGI_BUILD_CACHE || path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'commandagi', 'builds');
}

const git = (root, args) => execFileSync('git', args, { cwd: root, maxBuffer: 1 << 28 }).toString('utf8');

/**
 * The key of the files `paths` (pathspecs, `:!x` excludes) in the repository at `root`, plus `extra` words: the git
 * object of each tracked file, the content of each file the worktree changed or added, and the gitlink of each
 * submodule. A deleted file leaves the key. Null when `root` is not a git worktree.
 */
export function inputsKey(root, paths, extra = []) {
    let staged;
    try { staged = git(root, ['ls-files', '-s', '-z', '--', ...paths]); } catch { return null; }
    const lines = new Map();
    for (const e of staged.split('\0').filter(Boolean)) {
        const tab = e.indexOf('\t');
        lines.set(e.slice(tab + 1), e.slice(0, tab));
    }
    const changed = git(root, ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...paths]).split('\0').filter(Boolean);
    for (let i = 0; i < changed.length; i++) {
        const code = changed[i].slice(0, 2), file = changed[i].slice(3);
        if (code[0] === 'R' || code[0] === 'C') i++; // the entry after it is the path it came from
        const mode = lines.get(file)?.slice(0, 6);
        if (mode === '160000') continue; // a submodule: its gitlink is the version, whatever the folder holds
        let content;
        try { content = readFileSync(path.join(root, file)); } catch { lines.delete(file); continue; }
        // git's own object name, so an edit gives one key before and after it is committed
        lines.set(file, `${mode ?? '100644'} ${createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')} 0`);
        if (code[0] === 'R' || code[0] === 'C') lines.delete(changed[i]);
    }
    const hash = createHash('sha256');
    for (const word of extra) hash.update(`${word}\n`);
    for (const file of [...lines.keys()].sort()) hash.update(`${file}\0${lines.get(file).split(' ').slice(1, 2)}\n`);
    return hash.digest('hex').slice(0, 24);
}

/** The key of the content of `files` (a missing one counts as empty) and `extra` words. */
export function filesKey(files, extra = []) {
    const hash = createHash('sha256');
    for (const word of extra) hash.update(`${word}\n`);
    for (const f of files) { let c = ''; try { c = readFileSync(f); } catch { /* none */ } hash.update(`${path.basename(f)}\0`).update(c).update('\n'); }
    return hash.digest('hex').slice(0, 24);
}

const entryDir = (kind, key, env) => path.join(buildCacheRoot(env), kind, key);

/**
 * Copies the cached folder of `kind`/`key` to `into` (replacing it). False when there is none, or when it lacks a file
 * of `requires` (paths inside the entry): an entry some earlier build saved incomplete is rebuilt, not reused.
 */
export async function restoreBuild(kind, key, into, { env = process.env, requires = [] } = {}) {
    const from = entryDir(kind, key, env);
    if (!key || !existsSync(path.join(from, '.done'))) return false;
    if (requires.some(f => !existsSync(path.join(from, 'files', f)))) return false;
    await rm(into, { recursive: true, force: true });
    await mkdir(path.dirname(into), { recursive: true });
    await cp(path.join(from, 'files'), into, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
    const now = new Date();
    await utimes(from, now, now).catch(() => { });
    return true;
}

/** Keeps a copy of `from` as `kind`/`key`; the entry appears whole or not at all. Older entries beyond KEEP_ENTRIES go. */
export async function saveBuild(kind, key, from, { env = process.env, keep = KEEP_ENTRIES } = {}) {
    if (!key) return false;
    const dest = entryDir(kind, key, env);
    if (existsSync(path.join(dest, '.done'))) return false;
    const tmp = `${dest}.${process.pid}.tmp`;
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    await cp(from, path.join(tmp, 'files'), { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
    await writeFile(path.join(tmp, '.done'), `${new Date().toISOString()}\n`);
    await rm(dest, { recursive: true, force: true });
    try { await rename(tmp, dest); } catch { await rm(tmp, { recursive: true, force: true }); return false; }
    await pruneBuilds(kind, { env, keep });
    return true;
}

export async function pruneBuilds(kind, { env = process.env, keep = KEEP_ENTRIES } = {}) {
    const dir = path.join(buildCacheRoot(env), kind);
    const names = await readdir(dir).catch(() => []);
    const entries = [];
    for (const name of names) {
        const at = await stat(path.join(dir, name)).then(s => s.mtimeMs, () => null);
        if (at !== null) entries.push({ name, at });
    }
    entries.sort((a, b) => b.at - a.at);
    for (const e of entries.slice(keep)) await rm(path.join(dir, e.name), { recursive: true, force: true });
    return entries.slice(keep).map(e => e.name);
}

/**
 * The checkout a worktree was made from (the first of `git worktree list`), whose submodules are checked out.
 * Null when `root` is that checkout.
 */
export function mainCheckout(root) {
    try {
        const first = git(root, ['worktree', 'list', '--porcelain']).split('\n').find(l => l.startsWith('worktree '))?.slice(9);
        return first && path.resolve(first) !== path.resolve(root) ? first : null;
    } catch { return null; }
}

/**
 * A worktree has no submodule checked out. Runs `run` with the main checkout's SDK folders linked in where they hold the
 * commit this worktree names (the bundle and the 3D service's prepare step read the SDK), and puts the empty folders
 * back after.
 */
export async function withBorrowedSdk(repo, run) {
    const main = mainCheckout(repo), borrowed = [];
    if (main)
        for (const sub of ['typescript', 'python', 'rust']) {
            const mine = path.join(repo, 'sdk', sub), theirs = path.join(main, 'sdk', sub);
            const empty = await readdir(mine).then(l => l.length === 0, () => false);
            if (!empty || !(await readdir(theirs).then(l => l.length > 0, () => false)))
                continue;
            const want = git(repo, ['ls-files', '-s', '--', `sdk/${sub}`]).split(/\s+/)[1];
            let have;
            try { have = git(theirs, ['rev-parse', 'HEAD']).trim(); } catch { continue; }
            if (want !== have)
                continue;
            await rm(mine, { recursive: true });
            await symlink(theirs, mine);
            borrowed.push(mine);
        }
    try {
        return await run();
    }
    finally {
        for (const mine of borrowed) {
            await rm(mine, { force: true });
            await mkdir(mine);
        }
    }
}

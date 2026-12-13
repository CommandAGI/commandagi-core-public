/**
 * Git for the local host (the sidebar's git tab, `commandagi git`, the host MCP's git tools). Everything runs inside one
 * repository's top folder (gitTop: the repository a folder of a drive is in): git through execFile (no shell), paths
 * checked to stay inside it. Changes to the repository happen only on an explicit call. The platform's folder door
 * (`/accounts/<id>/git/*`, the api worker's `data/repo-tree.ts`) answers the same operations with the same shapes and the
 * same statuses; `gitOperation` is this door's one dispatcher, and `tests/workbench/git-scenario.mjs` holds both doors to it.
 *
 * A refusal is a GitRefusal: `status` (400 bad input, 404 no such thing, 409 files in the way, a conflict or a name
 * taken, 502 a remote that did not answer), `message` (the detail) and, for files, `paths`.
 *
 * Remotes are real git remotes. Their credentials are never written into `.git/config`: a remote's URL carries no
 * password (refused), and a remote names a service account of this host's secret store
 * (`remote.<name>.commandagiAccount = <service>/<account>`, ./secrets.mjs) whose TOKEN is handed to git for one call
 * through a credential helper that reads it from that child's environment. The remote `cloud` of a synced folder acts
 * as this host's own account (`remote.cloud.commandagiCredential = account`, ./sync-link.mjs): its key goes the same
 * way. A remote with no account uses the person's own git setup (their credential helper, their SSH agent). git never
 * prompts here.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
export class GitRefusal extends Error {
    constructor(status, detail, paths) {
        super(detail);
        this.status = status;
        if (paths?.length)
            this.paths = paths;
    }
}
const refuse = (status, detail, paths) => { throw new GitRefusal(status, detail, paths); };
/**
 * No prompt ever waits for a person who is not at a terminal; ext:: and fd:: never run a command. A read (a status the
 * git tab polls) never takes the index lock (GIT_OPTIONAL_LOCKS=0), so a person's own `git commit` in the folder never
 * meets it; a write still takes the locks it needs.
 */
const BASE_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '' };
const SAFE = ['-c', 'protocol.ext.allow=never', '-c', 'protocol.fd.allow=never'];
function run(cwd, args, { env, timeout = 0, encoding = 'utf8', maxBuffer = 16 * 1024 * 1024 } = {}) {
    return new Promise((resolve, reject) => execFile('git', [...SAFE, ...args], { cwd, maxBuffer, timeout, encoding, env: { ...process.env, ...BASE_ENV, ...(env ?? {}) } }, (e, out, err) => e ? reject(Object.assign(new GitRefusal(400, String(err || e.message).trim()), { code: e.code, stdout: String(out ?? '') })) : resolve(out)));
}
const git = (cwd, args, opts) => run(cwd, args, opts);
/** How long a git tool waits for its turn before it is refused. */
export const GIT_TURN_WAIT_MS = 30_000;
const turns = new Map();
/**
 * `fn`, alone among the changes of this repository: every tool that moves HEAD, the index or the files takes a turn, so
 * what a tool checks and judges is still true when it writes (`docs/devices.md` § standing grants). Worktrees share a
 * repository's turns, as they share its branches. Turns go in the order they were asked for; one that has waited `wait`
 * is refused (409) by the holder's name. Reads, a fetch and a push take none: they change no HEAD, index or file, and a
 * network call must not stop the others. A turn does not nest.
 */
export async function gitTurn(dir, what, fn, { wait = GIT_TURN_WAIT_MS } = {}) {
    const key = (await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    const line = turns.get(key);
    if (line) {
        await new Promise((resolve, reject) => {
            const turn = () => { clearTimeout(timer); resolve(); };
            const timer = setTimeout(() => {
                line.waiting.splice(line.waiting.indexOf(turn), 1);
                reject(new GitRefusal(409, `git ${line.what} is working on this repository: try again when it ends`));
            }, wait);
            line.waiting.push(turn);
        });
        line.what = what;
    }
    const held = line ?? { what, waiting: [] };
    turns.set(key, held);
    try {
        return await fn();
    }
    finally {
        const next = held.waiting.shift();
        if (next)
            next();
        else
            turns.delete(key);
    }
}
/** A git command of a sync round's checkpoint answers within this, or the round fails with git's words. */
export const CHECKPOINT_TIMEOUT_MS = 120_000;
const insideRelative = p => typeof p === 'string' && p && !p.startsWith('/') && !p.includes('\\') && !p.split('/').some(x => x === '..' || x === '');
const commitId = id => typeof id === 'string' && /^[0-9a-f]{4,64}$/i.test(id);
async function isRepo(dir) { try {
    return (await git(dir, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
}
catch {
    return false;
} }
/** Whether `dir` is gitignored by the repository whose top folder is `top`. */
async function isIgnoredIn(top, dir) {
    const [realTop, realDir] = await Promise.all([
        realpath(top).catch(() => path.resolve(top)),
        realpath(dir).catch(() => path.resolve(dir)),
    ]);
    const rel = path.relative(realTop, realDir).split(path.sep).join('/');
    if (!rel || rel === '.' || rel.startsWith('../') || rel === '..')
        return false;
    return git(realTop, ['check-ignore', '-q', '--', rel]).then(() => true, () => false);
}
/**
 * `{ top, ignored }`: the top folder of the repository `dir` belongs to (absolute, real), or `top: null` when it is
 * in none or when the ancestor repository ignores `dir` (such as a Drive working copy under a gitignored `working/`
 * folder; a nested repository inside it resolves its own `top` with `rel === ''` and is never ignored).
 */
export async function gitTopInfo(dir) {
    try {
        const top = (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
        if (!top)
            return { top: null, ignored: false };
        if (await isIgnoredIn(top, dir))
            return { top: null, ignored: true };
        return { top, ignored: false };
    }
    catch {
        return { top: null, ignored: false };
    }
}
/** The top folder of the repository `dir` is in (absolute, real), or null when it is in none or gitignored by an ancestor repo. */
export async function gitTop(dir) {
    return (await gitTopInfo(dir)).top;
}
/** What git commits as when the person set no identity (`user.name`, `user.email`): the host, never a guess at a person. */
async function identity(dir) {
    const has = async (key) => (await git(dir, ['config', '--get', key]).catch(() => '')).trim();
    return [...(await has('user.name') ? [] : ['-c', 'user.name=CommandAGI']), ...(await has('user.email') ? [] : ['-c', 'user.email=host@commandagi.local'])];
}
const hasHead = dir => git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false);
const headOid = dir => git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).then(o => o.trim(), () => null);
const isUntracked = async (dir, file) => !!(await git(dir, ['ls-files', '--others', '--exclude-standard', '--', file])).trim();
/** `git diff --no-index` exits 1 when the files differ: that is its answer, not a failure. */
const diffNoIndex = (dir, file) => new Promise((resolve, reject) => execFile('git', ['diff', '--no-color', '--no-index', '--', '/dev/null', file], { cwd: dir, maxBuffer: 16 * 1024 * 1024 }, (e, out, err) => e && e.code !== 1 ? reject(new GitRefusal(400, (err || e.message).trim())) : resolve(out)));
/** The checked-out branch, or null on a detached HEAD. */
const currentBranch = async dir => (await git(dir, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '')).trim() || null;
/**
 * `{ repo, staging: true, branch, head, ahead, behind, files }`. `branch` is null on a detached HEAD, and `head` is the
 * checked-out commit (null before the first one).
 */
export async function gitStatus(dir) {
    const { top, ignored } = await gitTopInfo(dir);
    if (!top)
        return ignored ? { repo: false, ignored: true } : { repo: false };
    const out = await git(top, ['status', '--porcelain=v1', '--branch', '-z', '--untracked-files=all']);
    const [, ...entries] = out.split('\0').filter(Boolean);
    const ahead = /ahead (\d+)/.exec(out.split('\0')[0])?.[1], behind = /behind (\d+)/.exec(out.split('\0')[0])?.[1];
    const files = [];
    for (let i = 0; i < entries.length; i++) {
        const e = entries[i], x = e[0], y = e[1], p = e.slice(3);
        if (x === 'R' || x === 'C')
            i++; // the original path follows a rename
        files.push({ path: p, staged: x !== ' ' && x !== '?', index: x, worktree: y, untracked: x === '?' });
    }
    return { repo: true, staging: true, branch: await currentBranch(top), head: await headOid(top), ahead: Number(ahead ?? 0), behind: Number(behind ?? 0), files };
}
/** The working tree against the index (or the index against HEAD, `staged`); one commit with `commit`; an untracked file as all added. */
export async function gitDiff(dir, file, staged = false, commit = null) {
    if (file && !insideRelative(file))
        refuse(400, 'paths stay inside the folder');
    if (commit) {
        if (!commitId(commit))
            refuse(400, 'not a commit');
        const oid = (await git(dir, ['rev-parse', '--verify', '-q', `${commit}^{commit}`]).catch(() => '')).trim();
        if (!oid)
            refuse(404, 'no such commit');
        return git(dir, ['show', '--no-color', '--stat', '--patch', oid]);
    }
    if (file && !staged && await isUntracked(dir, file))
        return diffNoIndex(dir, file);
    return git(dir, ['diff', '--no-color', ...(staged ? ['--cached'] : []), '--', ...(file ? [file] : [])]);
}
/** A revision as git takes it (a commit, a branch, `HEAD~1`), never an option. */
export const isRevision = rev => typeof rev === 'string' && /^[A-Za-z0-9._/~^@{}-]{1,200}$/.test(rev) && !rev.startsWith('-') && !rev.includes('..');
/**
 * The bytes of a file at a revision (a path of the repository whose top is `dir`) → a Buffer, or null when the
 * revision has no such file. A revision git does not know is refused.
 */
export async function gitShow(dir, file, rev = 'HEAD') {
    if (!insideRelative(file))
        refuse(400, 'paths stay inside the folder');
    if (!isRevision(rev))
        refuse(400, 'not a revision');
    const commit = (await git(dir, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]).catch(() => '')).trim();
    if (!commit)
        refuse(404, `no revision ${rev}`);
    return new Promise((resolve, reject) => execFile('git', ['cat-file', 'blob', `${commit}:${file}`], { cwd: dir, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => {
        if (!e)
            return resolve(out);
        // git names a path the revision lacks; that is an answer (the file was added after it), not a failure.
        return /does not exist|exists on disk, but not in|bad object|Not a valid object name/i.test(String(err)) ? resolve(null) : reject(new GitRefusal(400, String(err || e.message).trim()));
    }));
}
/** The commits of a branch (the checked-out commit's without a name), newest first; `date` is the committer's, ISO in UTC. */
export async function gitLog(dir, n = 50, branch = null) {
    if (!await isRepo(dir))
        return [];
    if (branch && !(await gitBranches(dir)).branches.some(b => b.name === branch))
        refuse(404, 'no such branch');
    const out = await git(dir, ['log', `-${n}`, '--pretty=format:%H%x1f%an%x1f%ct%x1f%s', ...(branch ? [`refs/heads/${branch}`, '--'] : [])]).catch(() => '');
    return out.split('\n').filter(Boolean).map(l => { const [hash, author, at, subject] = l.split('\x1f'); return { hash, author, date: new Date(Number(at) * 1000).toISOString(), subject }; });
}
const pathsArg = paths => {
    if (!Array.isArray(paths) || !paths.length)
        refuse(400, 'paths must name files');
    if (!paths.every(insideRelative))
        refuse(400, 'paths stay inside the folder');
    return paths;
};
export async function gitStage(dir, paths, unstage = false) {
    pathsArg(paths);
    await git(dir, unstage ? ['restore', '--staged', '--', ...paths] : ['add', '--', ...paths]);
    return gitStatus(dir);
}
/**
 * A commit with a message. `paths` named: those files' changes and nothing else (what is staged of other files stays
 * staged). Without `paths`: what is staged, or, when nothing is, every change (as the cloud door, which has no index).
 */
export async function gitCommit(dir, message, paths) {
    if (typeof message !== 'string' || !message.trim())
        refuse(400, 'a commit needs a message');
    const st = await gitStatus(dir);
    const named = Array.isArray(paths) && paths.length ? pathsArg(paths) : null;
    if (named) {
        const changed = new Set(st.files.map(f => f.path));
        const chosen = named.filter(p => changed.has(p));
        if (!chosen.length)
            refuse(400, 'nothing has changed since the last commit');
        await git(dir, ['add', '-A', '--', ...chosen]);
        await git(dir, [...await identity(dir), 'commit', '-q', '-m', message.trim(), '--', ...chosen]);
    }
    else {
        if (!st.files.length)
            refuse(400, 'nothing has changed since the last commit');
        if (!st.files.some(f => f.staged))
            await git(dir, ['add', '-A']);
        await git(dir, [...await identity(dir), 'commit', '-q', '-m', message.trim()]);
    }
    return (await gitLog(dir, 1))[0];
}
/** A checkpoint: every change of the working tree (what .gitignore keeps out stays out) in one commit, its message made here. */
export async function gitCheckpoint(dir, message = '', { keepSubmodules = false } = {}) {
    const before = await gitStatus(dir);
    if (!before.files.length)
        refuse(400, 'nothing has changed since the last commit');
    await git(dir, ['add', '-A']);
    if (keepSubmodules) {
        // A submodule a worktree does not check out, put back as a file or a symlink (to run tests against a checkout),
        // stays the commit it was: the commit would replace its gitlink, and a merge would break the submodule.
        const raw = await git(dir, ['diff', '--cached', '--raw', '--no-renames', '-z']);
        const parts = raw.split('\0');
        const replaced = [];
        for (let i = 0; i + 1 < parts.length; i += 2)
            if (/^:160000 (?!160000)/.test(parts[i]))
                replaced.push(parts[i + 1]);
        if (replaced.length)
            await git(dir, ['reset', '-q', '--', ...replaced]);
        if (!(await git(dir, ['diff', '--cached', '--name-only'])).trim())
            return null;
    }
    const text = typeof message === 'string' && message.trim() ? message.trim() : `checkpoint · ${before.files.length} ${before.files.length === 1 ? 'file' : 'files'}`;
    await git(dir, [...await identity(dir), 'commit', '-q', '-m', text]);
    return (await gitLog(dir, 1))[0];
}
/**
 * A checkpoint of one synced folder before a sync round replaces or removes one of its files (docs/sync.md decision
 * 4): every change under `dir` is committed, and nothing else of the repository it is in (a commit with the folder as
 * its pathspec). A folder in no repository starts its own. This is the host's act under the person's `host.sync`
 * setting, not a click. → the commit that holds the folder as it is now: one made now, or, when nothing under the
 * folder changed since, the current commit (`made: false`; a round just before took the checkpoint); null for an
 * empty folder in a repository with no commit.
 */
export async function gitCheckpointFolder(dir, message) {
    // A checkpoint is a sync round's step: a git that does not answer (a stale index.lock, a slow disk) must fail the
    // round with its words, not hold the pair's rounds forever.
    const quick = (args, opts = {}) => git(dir, args, { timeout: CHECKPOINT_TIMEOUT_MS, ...opts });
    if (!await isRepo(dir))
        await quick(['init', '-q', '-b', 'main']);
    return gitTurn(dir, 'checkpoint', async () => {
        await quick(['add', '-A', '--', '.']);
        if (!(await quick(['diff', '--cached', '--name-only', '--', '.'])).trim())
            return await hasHead(dir) ? { ...(await gitLog(dir, 1))[0], made: false } : null;
        await quick([...await identity(dir), 'commit', '-q', '--no-verify', '-m', message, '--', '.']);
        return { ...(await gitLog(dir, 1))[0], made: true };
    });
}
/** `{ current, head, branches: [{ name, oid, current }] }`; `current` names the branch even before its first commit, and is null on a detached HEAD. */
export async function gitBranches(dir) {
    if (!await isRepo(dir))
        return { current: null, head: null, branches: [] };
    const out = await git(dir, ['for-each-ref', '--format=%(refname:short)%1f%(objectname)%1f%(HEAD)', 'refs/heads']);
    const branches = out.split('\n').filter(Boolean).map(l => { const [name, oid, head] = l.split('\x1f'); return { name, oid, current: head === '*' }; });
    return { current: await currentBranch(dir), head: await headOid(dir), branches };
}
async function branchName(dir, name) {
    if (typeof name !== 'string' || !name || name.startsWith('-'))
        refuse(400, 'a branch needs a name');
    await git(dir, ['check-ref-format', '--branch', name]).catch(() => refuse(400, `"${name}" is not a branch name`));
    return name;
}
const branchTip = (dir, name) => git(dir, ['rev-parse', '--verify', '-q', `refs/heads/${name}`]).then(o => o.trim(), () => null);
/** The commit a branch names now, or null when there is no such branch. */
export async function gitBranchTip(top, name) { return isRevision(name) ? branchTip(top, name) : null; }
/** Make a branch at the current commit and switch to it. */
export async function gitBranchCreate(dir, name) {
    const n = await branchName(dir, name);
    if ((await gitBranches(dir)).branches.some(b => b.name === n))
        refuse(409, `branch ${n} exists`);
    await git(dir, ['switch', '-c', n]);
    return gitBranches(dir);
}
/** Refuse while a tracked file is changed or gone: a switch, a checkout, a merge or a pull never takes a person's edit with it. */
async function requireTrackedClean(dir) {
    const dirty = (await gitStatus(dir)).files.filter(f => !f.untracked).map(f => f.path);
    if (dirty.length)
        refuse(409, 'files have changed: checkpoint or discard them first', dirty);
}
/** git refuses to overwrite an untracked file: the paths it names, as the cloud door's "files in the way". */
const inTheWay = e => {
    const m = /untracked working tree files would be (?:overwritten|removed) by [a-z]+:\n((?:\t.*\n?)+)/.exec(String(e.message));
    return m ? m[1].split('\n').map(l => l.trim()).filter(Boolean) : null;
};
async function moveTo(dir, args) {
    try {
        await git(dir, args);
    }
    catch (e) {
        const paths = inTheWay(e);
        if (paths)
            refuse(409, 'files in the way: checkpoint or discard them first', paths);
        throw e;
    }
}
export async function gitSwitch(dir, name, before) {
    const n = await branchName(dir, name);
    if (!(await gitBranches(dir)).branches.some(b => b.name === n))
        refuse(404, 'no such branch');
    if (n === await currentBranch(dir))
        return gitBranches(dir);
    await requireTrackedClean(dir);
    await before?.(async () => `refs/heads/${n}`);
    await moveTo(dir, ['switch', n]);
    return gitBranches(dir);
}
/**
 * Check out a branch (as a switch) or a commit as a detached HEAD: the files become that commit's, and a later commit
 * belongs to no branch until one is made. → the branches, with `current` null and `head` the commit when detached.
 */
export async function gitCheckout(dir, rev, before) {
    if (typeof rev !== 'string' || !rev)
        refuse(400, 'a checkout names a branch or a commit');
    if (!rev.startsWith('-') && await branchTip(dir, rev))
        return gitSwitch(dir, rev, before);
    if (!commitId(rev))
        refuse(isRevision(rev) ? 404 : 400, isRevision(rev) ? 'no such branch or commit' : 'not a branch or a commit');
    const oid = (await git(dir, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]).catch(() => '')).trim();
    if (!oid)
        refuse(404, 'no such commit');
    if (oid !== await headOid(dir) || await currentBranch(dir)) {
        await requireTrackedClean(dir);
        await before?.(async () => oid);
        await moveTo(dir, ['switch', '-q', '--detach', oid]);
    }
    return gitBranches(dir);
}
/** Only a branch whose commits are in the current one (git's own -d). */
export async function gitBranchDelete(dir, name) {
    const n = await branchName(dir, name);
    if (n === await currentBranch(dir))
        refuse(409, 'the current branch is not deleted');
    if (!await branchTip(dir, n))
        refuse(404, 'no such branch');
    await git(dir, ['branch', '-d', n]).catch(() => refuse(409, `branch ${n} is not merged`));
    return gitBranches(dir);
}
/**
 * A worktree of the repository `top` at `dir` (an absolute path outside it) on the branch `name`: a new branch at the
 * current commit, or the branch as it is when it exists (a task taken up again). → { dir, branch, base, made }.
 */
export async function gitWorktreeAdd(top, dir, name) {
    const n = await branchName(top, name);
    const tip = await branchTip(top, n);
    await git(top, ['worktree', 'add', '-q', ...(tip ? [dir, n] : ['-b', n, dir])]);
    return { dir, branch: n, base: tip ?? await headOid(top), made: !tip };
}
/**
 * The worktree at `dir` on the branch `name` when it is already there (a host that stopped in a turn left it, with that
 * turn's work in it): { dir, branch, base, made: false }, `base` where the branch left the checked-out branch; else
 * null. Registrations of worktrees whose folders are gone are pruned first.
 */
export async function gitWorktreeKept(top, dir, name) {
    const n = await branchName(top, name);
    await git(top, ['worktree', 'prune']).catch(() => { });
    const at = await realpath(dir).catch(() => null);
    if (!at)
        return null;
    const blocks = (await git(top, ['worktree', 'list', '--porcelain'])).split('\n\n');
    if (!blocks.some(b => /^worktree (.+)$/m.exec(b)?.[1] === at && b.includes(`branch refs/heads/${n}`)))
        return null;
    return { dir, branch: n, base: (await git(top, ['merge-base', 'HEAD', n])).trim(), made: false };
}
/**
 * Whether `name` is a branch here and no worktree has it checked out: a worktree may be added on it (git refuses two
 * worktrees on one branch).
 */
export async function gitBranchFree(top, name) {
    const n = await branchName(top, name);
    if (!(await branchTip(top, n)))
        return false;
    await git(top, ['worktree', 'prune']).catch(() => { });
    const blocks = (await git(top, ['worktree', 'list', '--porcelain'])).split('\n\n');
    return !blocks.some(b => b.includes(`branch refs/heads/${n}`));
}
/** Where the branch `name` left the checked-out branch (its work's base), or where it is when they have none. */
export async function gitMergeBase(top, name) {
    const n = await branchName(top, name);
    return (await git(top, ['merge-base', 'HEAD', n]).catch(() => git(top, ['rev-parse', n]))).trim();
}
/**
 * The commits a worktree's checked-out submodules hold, kept before the worktree goes. A submodule's git folder lives
 * under the worktree's own `.git`, so removing the worktree would delete its commits while the superproject's commit
 * still names them. Each checked-out submodule: a change in its files is committed there (the host's checkpoint), and its
 * head is fetched into the main checkout's clone of that submodule as the branch `branch` (`<branch>-<short commit>` when
 * that branch holds other work). → [{ path, commit, branch }], the submodules that moved from the gitlink; `.skipped` lists the ones not checked out (a working tree that deletes most of the repository is never committed). A submodule the
 * main checkout has no clone of is an error: its commits would be lost, so the worktree stays.
 */
/** Whether a submodule's tracked files are mostly gone from its working tree (never checked out), so committing would delete the repository. */
async function emptyCheckout(here, changed) {
    if (!await headOid(here))
        return true;
    const gone = changed.filter(f => f.worktree === 'D' || f.index === 'D').length;
    if (!gone)
        return false;
    const tracked = (await git(here, ['ls-files']).catch(() => '')).split('\n').filter(Boolean).length;
    return gone * 2 > tracked;
}
export async function gitSubmodulesKeep(top, dir, branch) {
    const n = await branchName(top, branch);
    const listed = await git(dir, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']).catch(() => '');
    const kept = [];
    const skipped = kept.skipped = [];
    for (const line of listed.split('\n')) {
        const sub = line.split(' ')[1];
        if (!sub || !insideRelative(sub))
            continue;
        const here = path.join(dir, sub);
        if (!await isRepo(here) || await gitTop(here) !== await realpath(here).catch(() => null))
            continue;
        const changed = (await gitStatus(here).catch(() => ({ files: [] }))).files;
        if (await emptyCheckout(here, changed)) {
            // Not a real checkout (never populated): its files look deleted. Nothing is committed and the gitlink stays.
            skipped.push({ path: sub, reason: 'the submodule is not checked out here: its working tree is empty' });
            continue;
        }
        if (changed.length)
            await gitCheckpoint(here, `${n}: the work in ${sub}`);
        const head = await headOid(here);
        const link = /^160000 commit ([0-9a-f]+)/.exec(await git(dir, ['ls-tree', 'HEAD', '--', sub]).catch(() => ''))?.[1];
        if (!head || head === link)
            continue;
        const main = path.join(top, sub);
        if (!await isRepo(main) || await gitTop(main) !== await realpath(main).catch(() => null))
            refuse(409, `${sub} has the commit ${head.slice(0, 10)} in this worktree, and the main checkout has no clone of ${sub} to keep it in`);
        await git(main, ['fetch', '-q', here, head]);
        const have = await branchTip(main, n);
        const mine = !have || have === head || await git(main, ['merge-base', '--is-ancestor', have, head]).then(() => true, () => false);
        const name = mine ? n : `${n}-${head.slice(0, 8)}`;
        await git(main, ['branch', '-f', name, head]);
        kept.push({ path: sub, commit: head, branch: name });
    }
    return kept;
}
/** Remove a worktree that `gitWorktreeAdd` made (its branch stays). A worktree with changes is refused unless `force`. */
export async function gitWorktreeRemove(top, dir, { force = false } = {}) {
    await git(top, ['worktree', 'remove', ...(force ? ['--force'] : []), dir]);
    await git(top, ['worktree', 'prune']).catch(() => { });
}
/** The commits of `branch` that `base` does not have (a count). */
export async function gitAhead(top, branch, base) {
    if (!isRevision(branch) || !commitId(base))
        refuse(400, 'a branch and a commit');
    return Number((await git(top, ['rev-list', '--count', `${base}..${branch}`])).trim()) || 0;
}
/** What `branch` changed since `base`: { files, added, removed } (lines), as `git diff --shortstat` says. */
export async function gitDiffSize(top, base, branch) {
    if (!isRevision(branch) || !commitId(base))
        refuse(400, 'a branch and a commit');
    const out = await git(top, ['diff', '--shortstat', `${base}...${branch}`]);
    const n = re => Number(re.exec(out)?.[1] ?? 0);
    return { files: n(/(\d+) files? changed/), added: n(/(\d+) insertions?/), removed: n(/(\d+) deletions?/) };
}
/** The paths `branch` changed since `base` (at most 200). */
export async function gitDiffPaths(top, base, branch) {
    if (!isRevision(branch) || !commitId(base))
        refuse(400, 'a branch and a commit');
    return (await git(top, ['diff', '--name-only', `${base}...${branch}`])).split('\n').filter(Boolean).slice(0, 200);
}
/** The paths that differ between HEAD and the tree-ish `to`. A rename is a delete and an add. An unborn HEAD has no files. */
export async function gitPathsChanged(dir, to) {
    const from = await headOid(dir);
    return (await git(dir, from ? ['diff-tree', '-r', '-z', '--no-renames', '--name-only', from, to] : ['ls-tree', '-r', '-z', '--name-only', to])).split('\0').filter(Boolean);
}
/** The text of `p` at the tree-ish `rev`, or null where it has no such file. */
export const gitTextAt = (dir, rev, p) => git(dir, ['cat-file', 'blob', `${rev}:${p}`]).catch(() => null);
/** The paths of every file of the working tree that is tracked or not ignored and whose name `pick` accepts. */
export async function gitFiles(dir, pick) {
    return (await git(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(p => p && pick(p));
}
/**
 * The conflict markers at a line's start in the files `ref` changed since the merge base — the files a merge would
 * write — each as `path:line`. A marker at column 0 is the shape git writes, and a marker is a merge that kept both
 * sides instead of resolving them, which no check reads before it lands (`docs/next.md` § the gate c81ad3c failures).
 * A marker main already holds is not this merge's, so only the changed files are read. An unborn HEAD (the first pull
 * into an empty repository) has no merge base, and that pull writes the whole incoming tree, so all of it is read.
 * `git grep` exits 1 for no match.
 */
async function mergeMarkers(dir, ref) {
    const base = (await git(dir, ['merge-base', 'HEAD', ref]).catch(() => '')).trim();
    const changed = base ? (await git(dir, ['diff', '--name-only', '--diff-filter=d', base, ref])).split('\n').filter(Boolean) : null;
    if (changed && !changed.length)
        return [];
    const out = await git(dir, ['grep', '-n', '-I', '-E', '^(<{7} |>{7} )', ref, ...(changed ? ['--', ...changed] : [])]).catch((e) => {
        if (e.code === 1)
            return '';
        throw e;
    });
    return out.split('\n').filter(Boolean).map(line => line.slice(ref.length + 1));
}
/**
 * The tree a merge of `ref` into HEAD would write, with nothing changed. An unborn HEAD takes `ref` whole. A conflict
 * still gives a tree: its conflicted files hold git's markers.
 */
async function mergedTree(dir, ref) {
    if (!await headOid(dir))
        return ref;
    const out = await git(dir, ['merge-tree', '--write-tree', 'HEAD', ref]).catch((e) => {
        if (e.code === 1)
            return e.stdout;
        throw e;
    });
    return out.split('\n')[0].trim();
}
/** What git says of a merge of this ref; it cannot say it of the commit id it is given. */
const mergeMessage = ref => ref.startsWith('refs/heads/') ? `Merge branch '${ref.slice('refs/heads/'.length)}'` : `Merge remote-tracking branch '${ref.slice('refs/remotes/'.length)}'`;
/**
 * Merge a commit-ish (`ref`, already checked) into the current branch. A merge that conflicts is aborted and reported
 * with the paths in conflict: the working tree is never left half-merged. A branch that would bring a conflict marker
 * is refused before the merge, so a resolution that kept both sides never lands. The commit `ref` names now is what is
 * read, judged and merged: a fetch, which takes no turn, may move a remote's branch after the judgement.
 */
async function mergeRef(dir, ref, before) {
    await requireTrackedClean(dir);
    const oid = (await git(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])).trim();
    const markers = await mergeMarkers(dir, oid);
    if (markers.length)
        refuse(409, `${ref.replace(/^refs\/(heads|remotes)\//, '')} carries ${markers.length} conflict marker(s) — a merge that kept both sides is not a resolution: ${markers.slice(0, 5).join(', ')}${markers.length > 5 ? ' …' : ''}. Rebuild the conflict on the branch, then merge it.`, [...new Set(markers.map(m => m.slice(0, m.lastIndexOf(':'))))]);
    await before?.(() => mergedTree(dir, oid));
    const was = await headOid(dir);
    try {
        const out = await run(dir, [...await identity(dir), 'merge', '--no-edit', '-m', mergeMessage(ref), oid]);
        const now = await headOid(dir);
        return { ok: true, oid: now, fastForward: /Fast-forward/.test(out) || (!was && !!now), upToDate: /Already up to date/.test(out) };
    }
    catch (e) {
        const paths = (await git(dir, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
        if (!paths.length) {
            const way = inTheWay(e);
            if (way)
                refuse(409, 'files in the way: checkpoint or discard them first', way);
            throw e;
        }
        await git(dir, ['merge', '--abort']);
        return { ok: false, conflict: true, paths };
    }
}
/**
 * A sync round's merge of the cloud's diverged branch (docs/sync.md § one history). The round's transfer already
 * settled every file both sides changed, and the checkpoint committed that, so where git's merge meets a conflict this
 * side's commit holds the settled file: each such path takes it, and the merge commit has both histories as parents
 * (the cloud's version stays in its own commits). Nobody is asked. → `{ ok, oid, settled: [path] }`.
 */
export const gitMergeSettled = (dir, remote, branch) => gitTurn(dir, 'merge', () => mergeSettled(dir, `refs/remotes/${remote}/${branch}`));
async function mergeSettled(dir, ref) {
    try {
        const out = await run(dir, [...await identity(dir), 'merge', '--no-edit', ref]);
        return { ok: true, oid: await headOid(dir), fastForward: /Fast-forward/.test(out), settled: [] };
    }
    catch (e) {
        const paths = (await git(dir, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
        if (!paths.length) {
            await git(dir, ['merge', '--abort']).catch(() => { });
            throw e;
        }
        try {
            for (const p of paths) {
                const ours = await git(dir, ['cat-file', '-e', `HEAD:${p}`]).then(() => true, () => false);
                await git(dir, ours ? ['checkout', '--ours', '--', p] : ['rm', '-q', '--', p]);
                if (ours)
                    await git(dir, ['add', '--', p]);
            }
            await git(dir, [...await identity(dir), 'commit', '-q', '--no-verify', '--no-edit']);
        }
        catch (e2) {
            await git(dir, ['merge', '--abort']).catch(() => { });
            throw e2;
        }
        return { ok: true, oid: await headOid(dir), settled: paths };
    }
}
export async function gitMerge(dir, from, before) {
    const n = await branchName(dir, from);
    if (!await branchTip(dir, n))
        refuse(404, 'no such branch');
    if (!await headOid(dir))
        refuse(409, 'this branch has no commits yet');
    if (!await currentBranch(dir))
        refuse(409, 'a merge needs a branch checked out');
    if (n === await currentBranch(dir))
        return { ok: true, oid: await headOid(dir), fastForward: false, upToDate: true };
    return mergeRef(dir, `refs/heads/${n}`, before);
}
/** Put files back as the last commit has them (a new file is removed): the person's explicit discard. */
export async function gitRestore(dir, paths) {
    pathsArg(paths);
    const head = await hasHead(dir);
    for (const p of paths) {
        if (await isUntracked(dir, p))
            await git(dir, ['clean', '-f', '-q', '--', p]);
        else if (head)
            await git(dir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', p]);
        else
            await git(dir, ['rm', '-f', '-q', '--cached', '--', p]);
    }
    return gitStatus(dir);
}
/** `git init` in a folder that is in no repository. */
export async function gitInit(dir) {
    if (await isRepo(dir))
        refuse(409, 'this folder is already in a repository');
    await git(dir, ['init', '-q', '-b', 'main']);
    return gitStatus(dir);
}
// ── remotes ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ACCOUNT = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const remoteName = name => (typeof name === 'string' && REMOTE_NAME.test(name) && !name.endsWith('.lock') && !name.includes('..')) ? name : refuse(400, `"${name ?? ''}" is not a remote name`);
/**
 * A remote's URL as git takes it: https, http, ssh, git, file, scp-like `user@host:path`, or an absolute path of this
 * computer. Never an option, a command transport (ext::), or a password.
 */
export function remoteUrl(url) {
    if (typeof url !== 'string' || !url.trim() || url.length > 2000 || /[\s\0]/.test(url.trim()))
        refuse(400, 'a remote needs a URL');
    const u = url.trim();
    if (u.startsWith('-') || /^[a-z][a-z0-9+.-]*::/i.test(u))
        refuse(400, `${u} is not a URL git fetches from`);
    if (/^(https?|ssh|git|file):\/\//i.test(u)) {
        let parsed;
        try {
            parsed = new URL(u);
        }
        catch {
            refuse(400, `${u} is not a URL`);
        }
        if (parsed.password)
            refuse(400, 'a remote\'s URL carries no password: name an account of this host\'s secret store, or use your own git credential helper');
        return u;
    }
    if (u.startsWith('/') || /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^/]/.test(u) || /^[A-Za-z0-9.-]+:[^/\\][^:]*$/.test(u))
        return u;
    refuse(400, `${u} is not a URL git fetches from`);
}
/** A URL as it is shown: never a user name's secret part, should git's config hold one from elsewhere. */
const shownUrl = u => { try {
    const p = new URL(u);
    if (p.password) {
        p.password = '';
        return p.href;
    }
}
catch { /* scp-like or a path */ } return u; };
/** `{ remotes: [{ name, url, account }] }`: the repository's remotes, with the secret-store account each acts as (or null). */
export async function gitRemotes(dir) {
    const names = (await git(dir, ['remote']).catch(() => '')).split('\n').filter(Boolean).sort();
    const remotes = [];
    for (const name of names) {
        const url = (await git(dir, ['config', '--get', `remote.${name}.url`]).catch(() => '')).trim();
        const account = (await git(dir, ['config', '--get', `remote.${name}.commandagiAccount`]).catch(() => '')).trim() || null;
        const own = (await git(dir, ['config', '--get', `remote.${name}.commandagiCredential`]).catch(() => '')).trim() === ACCOUNT_KEY;
        remotes.push({ name, url: shownUrl(url), account, ...(own ? { credential: ACCOUNT_KEY } : {}) });
    }
    return { remotes };
}
/**
 * The remote `name` at `url`, acting as this host's own account (./sync-link.mjs: a synced folder's cloud repository).
 * A remote of that name the person made (no such credential) is theirs: refused, never changed. The refusal is marked
 * `clash`, so the sync round reports the pair unlinked rather than linked with an error (./sync-link.mjs). → whether it
 * was made.
 */
export async function gitAccountRemote(dir, name, url) {
    const n = remoteName(name), u = remoteUrl(url);
    const had = (await gitRemotes(dir)).remotes.find(r => r.name === n);
    if (had && had.credential !== ACCOUNT_KEY)
        throw Object.assign(new GitRefusal(409, `this repository has a remote ${n} of its own: rename it, so the synced cloud folder can be ${n}`), { clash: true });
    if (had && had.url === u)
        return false;
    await git(dir, had ? ['remote', 'set-url', '--', n, u] : ['remote', 'add', '--', n, u]);
    await git(dir, ['config', `remote.${n}.commandagiCredential`, ACCOUNT_KEY]);
    return !had;
}
/** A named remote. `account` (`<service>/<account>`, e.g. github/main) names the secret-store account it acts as. */
export async function gitRemoteAdd(dir, { name, url, account } = {}) {
    const n = remoteName(name), u = remoteUrl(url);
    if (account !== undefined && account !== null && account !== '' && !(typeof account === 'string' && ACCOUNT.test(account)))
        refuse(400, 'an account is <service>/<account> as this host\'s secret store names it (github/main)');
    if ((await gitRemotes(dir)).remotes.some(r => r.name === n))
        refuse(409, `remote ${n} exists`);
    await git(dir, ['remote', 'add', '--', n, u]);
    if (account)
        await git(dir, ['config', `remote.${n}.commandagiAccount`, account]);
    return gitRemotes(dir);
}
export async function gitRemoteRemove(dir, name) {
    const n = remoteName(name);
    if (!(await gitRemotes(dir)).remotes.some(r => r.name === n))
        refuse(404, 'no such remote');
    await git(dir, ['remote', 'remove', n]);
    return gitRemotes(dir);
}
/** The user name a host's token goes with, when the account names none (GitLab's OAuth tokens want oauth2). */
const TOKEN_USER = { github: 'x-access-token', gitlab: 'oauth2' };
/**
 * What `credentialFor` is asked for a remote that acts as this host's own account (`remote.<name>.commandagiCredential
 * = account`): the remote `cloud` of a synced folder (./sync-link.mjs). Not a `<service>/<account>`, so no service
 * account of the secret store can take its place.
 */
export const ACCOUNT_KEY = 'account';
/**
 * The environment and options one network call of `remote` runs with: the person's own git setup, or, for a remote
 * that names an account, that account's TOKEN through a credential helper reading this child's environment only.
 */
async function networkOf(dir, remote, credentialFor) {
    const own = (await git(dir, ['config', '--get', `remote.${remote}.commandagiCredential`]).catch(() => '')).trim() === ACCOUNT_KEY;
    const account = own ? ACCOUNT_KEY : (await git(dir, ['config', '--get', `remote.${remote}.commandagiAccount`]).catch(() => '')).trim();
    const env = { ...(process.env.GIT_SSH_COMMAND ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }) };
    if (!account)
        return { env, args: [] };
    const held = typeof credentialFor === 'function' ? await credentialFor(account) : null;
    if (!held?.TOKEN)
        refuse(409, own ? `remote ${remote} acts as this host's account, and this host is not signed in (sign it in, so ~/.commandagi/host.json holds the account key)` : `remote ${remote} acts as ${account}, which this host's secret store does not hold: commandagi secret set ${account.split('/')[0]}.TOKEN --account ${account.split('/')[1]}`);
    const service = account.split('/')[0];
    return {
        env: { ...env, COMMANDAGI_GIT_USERNAME: held.USERNAME || TOKEN_USER[service] || 'git', COMMANDAGI_GIT_PASSWORD: held.TOKEN },
        // The first empty helper drops the person's helpers for this call; the second answers from the environment.
        args: ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { test "$1" = get && printf "username=%s\\npassword=%s\\n" "$COMMANDAGI_GIT_USERNAME" "$COMMANDAGI_GIT_PASSWORD"; }; f'],
    };
}
const NETWORK_MS = 5 * 60_000;
/** What a remote's refusal says, in this door's terms: not a fast-forward, a refused update, or no answer at all. */
function remoteFailure(e, remote) {
    // `push --porcelain` says what each ref did on standard output.
    const text = `${e.stdout ?? ''}\n${e.message}`.trim();
    if (/\[rejected\]|non-fast-forward|fetch first/.test(text))
        refuse(409, `${remote} has commits this branch does not have: pull first`);
    if (/\[remote rejected\]/.test(text))
        refuse(409, `${remote} refused the update: ${/\[remote rejected\][^\n]*/.exec(text)[0]}`);
    if (/couldn't find remote ref|does not appear to be a git repository|not found/i.test(text) && !/Authentication|could not read Username/i.test(text))
        refuse(404, `${remote} has no such repository or branch: ${text.split('\n').pop()}`);
    refuse(502, `${remote} did not answer: ${text.split('\n').filter(Boolean).pop() ?? text}`);
}
async function knownRemote(dir, remote = 'origin') {
    const n = remoteName(remote);
    if (!(await gitRemotes(dir)).remotes.some(r => r.name === n))
        refuse(404, 'no such remote');
    return n;
}
/** Fetch a remote's branches into `refs/remotes/<remote>/*` (never a branch of this repository). → `{ remote, branches: [{ name, oid }] }`. */
export async function gitFetch(dir, { remote, credentialFor } = {}) {
    const n = await knownRemote(dir, remote ?? 'origin');
    const net = await networkOf(dir, n, credentialFor);
    await run(dir, [...net.args, 'fetch', '--prune', '--no-write-fetch-head', '--', n], { env: net.env, timeout: NETWORK_MS }).catch(e => remoteFailure(e, n));
    const out = await git(dir, ['for-each-ref', '--format=%(refname)%1f%(objectname)', `refs/remotes/${n}/`]);
    const branches = out.split('\n').filter(Boolean).map(l => { const [ref, oid] = l.split('\x1f'); return { name: ref.slice(`refs/remotes/${n}/`.length), oid }; }).filter(b => b.name !== 'HEAD');
    return { remote: n, branches };
}
/**
 * The pairings of a remote's branches: git's push refspecs (`remote.<remote>.push = refs/heads/<ours>:refs/heads/<its>`,
 * which plain `git push <remote>` follows too) → [{ ours, theirs }]. A synced pair records its two checked-out branches
 * so (./sync-link.mjs), whatever their names.
 */
export async function gitPairings(dir, remote) {
    const out = await git(dir, ['config', '--get-all', `remote.${remote}.push`]).catch(() => '');
    return out.split('\n').map(l => /^\+?refs\/heads\/([^:]+):refs\/heads\/(.+)$/.exec(l.trim())).filter(Boolean).map(m => ({ ours: m[1], theirs: m[2] }));
}
/** The remote's branch that the local branch `name` is paired with ({@link gitPairings}), or null. */
export const gitPairedOn = async (dir, name, remote) => (await gitPairings(dir, remote)).find(p => p.ours === name)?.theirs ?? null;
/**
 * Fetch, then merge `refs/remotes/<remote>/<branch>` into the current branch. The default branch is the one the current
 * branch is paired with on that remote ({@link gitPairedOn}), else the current branch's name. The fetch comes before the
 * turn, so all of this is settled again inside it: another tool may have switched branches while it ran.
 */
export async function gitPull(dir, { remote, branch, credentialFor, before } = {}) {
    const target = async () => {
        const current = await currentBranch(dir);
        if (!current)
            refuse(409, 'a pull needs a branch checked out');
        return branch ? branchName(dir, branch) : (await gitPairedOn(dir, current, remoteName(remote ?? 'origin'))) ?? current;
    };
    await target();
    await requireTrackedClean(dir);
    const { remote: n } = await gitFetch(dir, { remote, credentialFor });
    return gitTurn(dir, 'pull', async () => {
        const b = await target(), ref = `refs/remotes/${n}/${b}`;
        if (!(await git(dir, ['rev-parse', '--verify', '-q', ref]).catch(() => '')).trim())
            refuse(404, `${n} has no branch ${b}`);
        return { ...await mergeRef(dir, ref, before), remote: n, branch: b };
    });
}
/**
 * Push a branch (default the current one) to the remote's branch it is paired with ({@link gitPairedOn}), else to the
 * same name; a push that is not a fast-forward is refused unless `force`.
 */
export async function gitPush(dir, { remote, branch, force = false, credentialFor } = {}) {
    const n = await knownRemote(dir, remote ?? 'origin');
    const b = branch ? await branchName(dir, branch) : await currentBranch(dir);
    if (!b)
        refuse(409, 'a push names a branch: this checkout is on no branch');
    const oid = await branchTip(dir, b);
    if (!oid)
        refuse(404, 'no such branch');
    const to = (await gitPairedOn(dir, b, n)) ?? b;
    const net = await networkOf(dir, n, credentialFor);
    await run(dir, [...net.args, 'push', '--porcelain', ...(force ? ['--force'] : []), '--', n, `refs/heads/${b}:refs/heads/${to}`], { env: net.env, timeout: NETWORK_MS }).catch(e => remoteFailure(e, n));
    return { ok: true, remote: n, branch: b, ...(to !== b ? { to } : {}), oid };
}
// ── task claims across hosts (docs/agent-clis.md § claims across hosts) ─────────────────────────────────────────────
const GITHUB_URL = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])/i;
/**
 * The remote a repository's task claims go to: its remote on GitHub (`github`, else `origin`, else the first), or null.
 * Every host of a thread clones the same GitHub repository, so their claim refs meet there.
 */
export async function gitClaimRemote(dir) {
    const on = (await gitRemotes(dir)).remotes.filter(r => GITHUB_URL.test(r.url));
    return (on.find(r => r.name === 'github') ?? on.find(r => r.name === 'origin') ?? on[0])?.name ?? null;
}
/**
 * Push a claim commit to `ref` on `remote` in one compare-and-swap: `from` is the commit the ref must hold now (a
 * renewal or a take-over), or empty (the ref must not exist). The commit is a root commit with the empty tree whose
 * message carries the claim (`{ run, task, holder, host, at, beat }`, or a host's heartbeat `{ host, at }`, and a nonce): no history of this repository leaves with
 * it, and no two claims are the same commit, so two hosts can never both win. A refusal is a 409; no answer is a 502.
 * → { remote, ref, oid, at }.
 */
export async function gitClaimRef(dir, { remote, ref, claim, from = '', credentialFor } = {}) {
    const n = await knownRemote(dir, remote);
    if (!/^refs\/heads\/(?:claims|heartbeats)\/[A-Za-z0-9._/-]+$/.test(String(ref)) || /\.\.|\/\.|\.lock(?:\/|$)/.test(ref))
        refuse(400, 'a claim ref is refs/heads/claims/<run>/<task> or refs/heads/heartbeats/<host>');
    if (from && !commitId(from))
        refuse(400, 'a claim replaces a commit id');
    const tree = (await git(dir, ['hash-object', '-t', 'tree', '-w', '/dev/null'])).trim();
    const body = JSON.stringify({ ...claim, nonce: randomUUID() });
    const oid = (await git(dir, [...await identity(dir), 'commit-tree', tree, '-m', claim?.run ? `Task claim ${claim.run}/${claim.task}` : `Host heartbeat ${claim?.host}`, '-m', body])).trim();
    const net = await networkOf(dir, n, credentialFor);
    await run(dir, [...net.args, 'push', '--porcelain', `--force-with-lease=${ref}:${from}`, '--', n, `${oid}:${ref}`], { env: net.env, timeout: NETWORK_MS }).catch(e => remoteFailure(e, n));
    return { remote: n, ref, oid, at: claim?.at };
}
/** The claim `ref` holds on `remote` now: { oid, claim } (the claim as its commit says it), or null when there is none. */
export async function gitReadClaim(dir, { remote, ref, credentialFor } = {}) {
    const n = await knownRemote(dir, remote);
    const net = await networkOf(dir, n, credentialFor);
    // Read through a ref of this repository's own (never a branch), so the commit read is the one the remote had.
    const local = `refs/commandagi/${ref.slice('refs/heads/'.length)}-${process.pid}-${randomUUID().slice(0, 8)}`;
    try {
        await run(dir, [...net.args, 'fetch', '--no-write-fetch-head', '--no-tags', '--', n, `+${ref}:${local}`], { env: net.env, timeout: NETWORK_MS });
    }
    catch (e) {
        if (/couldn't find remote ref/i.test(`${e.stdout ?? ''}\n${e.message}`)) return null;
        remoteFailure(e, n);
    }
    try {
        const oid = (await git(dir, ['rev-parse', '--verify', '-q', local])).trim();
        const message = await git(dir, ['log', '-1', '--format=%B', oid]);
        let claim = null;
        try { claim = JSON.parse(message.trim().split('\n\n').pop()); } catch { /* a ref someone pushed by hand: no claim it can read */ }
        return { oid, claim };
    }
    finally { await git(dir, ['update-ref', '-d', local]).catch(() => { }); }
}
/** The commit each ref under `prefix` holds on `remote` now: Map(ref → oid); one read, however many refs. */
export async function gitClaimTips(dir, { remote, prefix, credentialFor } = {}) {
    const n = await knownRemote(dir, remote);
    const net = await networkOf(dir, n, credentialFor);
    const out = await run(dir, [...net.args, 'ls-remote', '--', n, `${prefix}/*`], { env: net.env, timeout: NETWORK_MS }).catch(e => remoteFailure(e, n));
    return new Map(out.split('\n').filter(Boolean).map(l => l.split('\t').reverse()));
}
/** Delete a claim ref, only while it still holds the commit this host pushed (`claim.oid`). → whether it went. */
export async function gitReleaseClaim(dir, claim, { credentialFor } = {}) {
    if (!claim?.remote || !claim?.ref || !commitId(claim?.oid)) return false;
    const net = await networkOf(dir, claim.remote, credentialFor);
    return run(dir, [...net.args, 'push', '--porcelain', `--force-with-lease=${claim.ref}:${claim.oid}`, '--', claim.remote, `:${claim.ref}`], { env: net.env, timeout: NETWORK_MS }).then(() => true, e => {
        // Another host took it over: its claim is not this host's to delete.
        if (/stale info|\[rejected\]|\[remote rejected\]/i.test(`${e.stdout ?? ''}\n${e.message}`)) return false;
        return remoteFailure(e, claim.remote);
    });
}
// ── the door ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The operations of the folder door that only a cloud folder has. */
export const CLOUD_ONLY = new Set(['fork']);
/** The operations of the door that take a turn whole ({@link gitTurn}); a pull takes one after its fetch. */
const TAKES_A_TURN = new Set(['stage', 'unstage', 'restore', 'commit', 'checkpoint', 'branch', 'switch', 'checkout', 'branch/delete', 'merge']);
/**
 * One operation of the door on the repository whose top is `top` (the caller found it and checked it is one it may
 * reach). → `{ json }`, `{ text }` (a diff) or `{ bytes }` (show). `credentialFor(account)` gives a secret-store
 * account's fields for a remote that names one. `before(tree)` runs when a switch, a checkout, a merge or a pull has
 * passed its checks and the files are about to change: `await tree()` is the tree-ish they become, and a throw stops
 * the operation with nothing changed. An operation that changes HEAD, the index or the files runs in its turn
 * ({@link gitTurn}), its own checks and `before` included.
 */
export async function gitOperation(top, method, op, options = {}) {
    return method === 'POST' && TAKES_A_TURN.has(op) ? gitTurn(top, op, () => operate(top, method, op, options)) : operate(top, method, op, options);
}
async function operate(top, method, op, { query = {}, body = {}, credentialFor, before } = {}) {
    const q = name => (typeof query.get === 'function' ? query.get(name) : query[name]) ?? null;
    const b = body ?? {};
    if (method === 'GET') {
        switch (op) {
            case 'status': return { json: await gitStatus(top) };
            case 'log': return { json: await gitLog(top, 50, q('branch')) };
            case 'diff': return { text: await gitDiff(top, q('path'), q('staged') === '1', q('commit')) };
            case 'branches': return { json: await gitBranches(top) };
            case 'remotes': return { json: await gitRemotes(top) };
            // The service accounts a remote may name (the person's choice in the remote form): names, never values.
            case 'accounts': return { json: { accounts: credentialFor?.accounts ? await credentialFor.accounts() : [] } };
            case 'show': {
                const bytes = await gitShow(top, q('path'), q('rev') || 'HEAD');
                return bytes ? { bytes } : refuse(404, 'the revision has no such file');
            }
        }
    }
    if (method === 'POST') {
        switch (op) {
            case 'stage': return { json: await gitStage(top, b.paths) };
            case 'unstage': return { json: await gitStage(top, b.paths, true) };
            case 'restore': return { json: await gitRestore(top, b.paths) };
            case 'commit': return { json: await gitCommit(top, b.message, b.paths) };
            case 'checkpoint': return { json: await gitCheckpoint(top, b.message) };
            case 'branch': return { json: await gitBranchCreate(top, b.name) };
            case 'switch': return { json: await gitSwitch(top, b.name, before) };
            case 'checkout': return { json: await gitCheckout(top, b.rev, before) };
            case 'branch/delete': return { json: await gitBranchDelete(top, b.name) };
            case 'merge': return { json: await gitMerge(top, b.from, before) };
            case 'remote/add': return { json: await gitRemoteAdd(top, b) };
            case 'remote/remove': return { json: await gitRemoteRemove(top, b.name) };
            case 'fetch': return { json: await gitFetch(top, { remote: b.remote, credentialFor }) };
            case 'pull': return { json: await gitPull(top, { remote: b.remote, branch: b.branch, credentialFor, before }) };
            case 'push': return { json: await gitPush(top, { remote: b.remote, branch: b.branch, force: b.force === true, credentialFor }) };
        }
    }
    if (CLOUD_ONLY.has(op))
        refuse(404, 'a fork makes a repository in the cloud: a folder of this computer has no fork (add a remote and push to it instead)');
    refuse(404, `no git operation ${method} ${op}`);
}

/**
 * One history for a synced pair (docs/sync.md § one history; docs/research/git-seams.md stitch 16). A folder of this
 * computer and its cloud folder hold the same files through the sync round, and the same history through git: the
 * folder's repository has the remote `cloud`, the URL of the cloud folder's repository (`/git/<owner handle>/<slug>`,
 * fixed when it was made, so a renamed cloud folder keeps it). The remote acts as this host's account
 * (`remote.cloud.commandagiCredential = account`): git gets the account key for one call from its child's environment,
 * and the key is never written into `.git/config`.
 *
 * A round with the cloud, for a linked pair:
 *   before   fetch `cloud`; a folder with no commit yet takes the cloud's history (its files stay as they are); every
 *            change in the folder is committed; a branch behind the cloud's moves up to it (fast-forward only)
 *   the round's file transfer, as for any pair
 *   after    every change the round brought is committed, and the branch is pushed to `cloud` when that is a
 *            fast-forward. A branch and a cloud branch that both have commits the other lacks have diverged: the round
 *            merges the cloud's branch, then pushes (never a force). Where git's merge meets a conflict, the file
 *            the round's transfer settled (committed here) is the merge's (`gitMergeSettled`): nobody is asked.
 *
 * The pair is linked when the cloud folder is the top of a repository and the folder is the top of its own or of
 * none. A folder in no repository becomes one with the cloud's history (as `init` there would). A folder whose cloud
 * side is no repository is not linked; its rounds say why, and checkpoint it as any pair's (./sync-runner.mjs).
 *
 * The two checked-out branches are paired, whatever their names: the round moves the files of one working tree to the
 * other, so their histories must be one. The first link records the pairing as git's push refspec of the remote
 * (`remote.cloud.push = refs/heads/<the folder's>:refs/heads/<the cloud's>`), which `git push cloud` and the door's push
 * and pull follow. A folder on `master` and a cloud folder on `main` are one history; nothing renames either branch.
 * When one side later checks out another branch, the pair is not linked until the two agree with a pairing again (or
 * both are on branches that no pairing names yet, which the round then pairs).
 */
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { gitTop, gitFetch, gitPush, gitCheckpointFolder, gitAccountRemote, gitMergeSettled, gitPairings } from './tools.mjs';

export const CLOUD_REMOTE = 'cloud';
const run = (cwd, args) => new Promise((resolve, reject) => execFile('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (e, out, err) => (e ? reject(Object.assign(Error(String(err || e.message).trim()), { code: e.code })) : resolve(out.trim()))));
const tipOf = (dir, ref) => run(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).catch(() => null);
const isAncestor = (dir, a, b) => run(dir, ['merge-base', '--is-ancestor', a, b]).then(() => true, () => false);

/**
 * What the cloud's folder door says of the cloud folder (`source.git`, runtime/adapters/files.js): { repo, url, top,
 * branch, movedTo? }, where `movedTo` is the folder's path now when it was renamed or moved. Null when the door did not
 * answer: the round then goes on without git. `files=0`: the repository only, with no file of the cloud folder read.
 */
export async function cloudFolder(source, folder) {
    try {
        return await (await source.git('GET', 'status', { folder, query: { files: '0' } })).json();
    }
    catch {
        return null;
    }
}

/** Why the pair is not linked, or null when it is: the folder `abs` and what the door said of its cloud folder. */
async function unlinked(abs, cloud, folder) {
    if (!cloud)
        return 'the cloud folder\'s git did not answer';
    if (!cloud.repo)
        return 'the cloud folder is not a repository';
    if (cloud.top !== (cloud.movedTo ?? folder))
        return `the cloud folder is inside the repository ${cloud.top}`;
    if (!cloud.branch)
        return 'the cloud folder has a commit checked out, not a branch';
    if (!cloud.url)
        return 'the cloud folder\'s repository has no URL';
    const top = await gitTop(abs);
    if (top && await realpath(top) !== await realpath(abs))
        return `this folder is inside the repository ${top}`;
    if (top) {
        const branch = await run(abs, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => null);
        if (!branch)
            return 'this folder has a commit checked out, not a branch';
        const pairings = await gitPairings(abs, CLOUD_REMOTE);
        const mine = pairings.find(p => p.ours === branch), theirs = pairings.find(p => p.theirs === cloud.branch);
        if (mine && mine.theirs !== cloud.branch)
            return `this folder's ${branch} is paired with the cloud's ${mine.theirs}, and the cloud folder has ${cloud.branch} checked out`;
        if (!mine && theirs)
            return `the cloud's ${cloud.branch} is paired with this folder's ${theirs.ours}, and this folder has ${branch} checked out`;
    }
    return null;
}

/**
 * Before a round's transfer: link the pair when it can be, fetch, take the cloud's history into a folder that has
 * none, commit the folder's changes, move a branch that is behind. → the link's state for {@link after}, which is also
 * the report's `git`: { linked: false, why } or { linked: true, remote, url, branch, adopted?, pulled?, diverged?,
 * error? }.
 */
export async function before({ abs, cloud, folder, credentialFor, linkOnly = false }) {
    const why = await unlinked(abs, cloud, folder);
    if (why)
        return { linked: false, why };
    const state = { linked: true, remote: CLOUD_REMOTE, url: cloud.url, branch: cloud.branch };
    try {
        if (!await gitTop(abs))
            await run(abs, ['init', '-q', '-b', cloud.branch]);
        else if (!await tipOf(abs, 'HEAD'))
            await run(abs, ['symbolic-ref', 'HEAD', `refs/heads/${cloud.branch}`]);
        if (await gitAccountRemote(abs, CLOUD_REMOTE, cloud.url))
            state.added = true;
        const mine = await run(abs, ['symbolic-ref', '-q', '--short', 'HEAD']);
        if (mine !== cloud.branch)
            state.folderBranch = mine;
        if (!(await gitPairings(abs, CLOUD_REMOTE)).some(p => p.ours === mine))
            await run(abs, ['config', '--add', `remote.${CLOUD_REMOTE}.push`, `refs/heads/${mine}:refs/heads/${cloud.branch}`]);
        await gitFetch(abs, { remote: CLOUD_REMOTE, credentialFor });
        const theirs = await tipOf(abs, `refs/remotes/${CLOUD_REMOTE}/${cloud.branch}`);
        // A folder with no commit takes the cloud's history. Its files stay, as changes on top of it; a file it lacks
        // was never removed here, so it comes as the history has it.
        if (theirs && !await tipOf(abs, 'HEAD')) {
            await run(abs, ['reset', '-q', theirs]);
            const lacks = (await run(abs, ['-c', 'core.quotePath=false', 'ls-files', '--deleted', '-z'])).split('\0').filter(Boolean);
            if (lacks.length)
                await run(abs, ['checkout', '-q', '--', ...lacks]);
            state.adopted = theirs;
        }
        // An init in the folder (the person's click) links and fetches; the round commits.
        if (linkOnly)
            return report(state);
        state.theirs = theirs;
        const ours = await tipOf(abs, 'HEAD');
        // Commits on both sides that the other lacks: no branch moves before the transfer; the round merges after it.
        if (theirs && ours && ours !== theirs && !await isAncestor(abs, theirs, ours) && !await isAncestor(abs, ours, theirs))
            return { ...state, diverged: await divergence(abs, ours, theirs) };
        // Behind: the branch moves up to the cloud's, and the folder's own changes ride along uncommitted. git refuses
        // when a change is to a file the cloud's commits changed too: committed here, those are a divergence.
        if (theirs && ours && ours !== theirs && await isAncestor(abs, ours, theirs)) {
            const moved = await run(abs, ['merge', '-q', '--ff-only', theirs]).then(() => true, () => false);
            if (moved)
                state.pulled = theirs;
        }
        await gitCheckpointFolder(abs, 'sync: this folder before a round with the cloud');
        const now = await tipOf(abs, 'HEAD');
        if (theirs && now && now !== theirs && !await isAncestor(abs, theirs, now))
            return { ...state, diverged: await divergence(abs, now, theirs) };
        return state;
    }
    catch (e) {
        // A remote `cloud` the person made is theirs (../tools.mjs gitAccountRemote): nothing is linked, and the round
        // says so instead of claiming a link under a remote it never changed. `error` keeps it in the round's notice.
        if (e.clash)
            return { linked: false, why: e.message, error: e.message };
        return { ...state, error: e.message };
    }
}

/** How far two branches went apart: { ahead, behind } (commits each has that the other lacks), or unrelated. */
async function divergence(dir, ours, theirs) {
    if (!await run(dir, ['merge-base', ours, theirs]).catch(() => null))
        return { unrelated: true };
    const [ahead, behind] = (await run(dir, ['rev-list', '--left-right', '--count', `${ours}...${theirs}`])).split(/\s+/).map(Number);
    return { ahead, behind };
}

/**
 * After the round's transfer: commit what it brought, merge a diverged cloud branch when git merges it cleanly, and
 * push when that is a fast-forward. A push that would carry a run's record sync refuses does not happen (`refuses`,
 * ./agent-writes.mjs `unrecorded`): the commit stays here, and the report names the file. → the report's `git`.
 */
export async function after({ abs, state, credentialFor, refuses = async () => false }) {
    if (!state?.linked || state.error || (state.diverged && !('ahead' in state.diverged)))
        return report(state);
    try {
        await gitCheckpointFolder(abs, 'sync: a round with the cloud');
        if (state.diverged) {
            // The transfer made the files of both sides alike (a file both changed is settled, docs/sync.md rule 1), so
            // git's merge of the two histories mostly finds the same bytes on each side; where it meets a conflict, the
            // settled file this side committed is the merge's, and the cloud's version stays in its own commits.
            const merged = await gitMergeSettled(abs, CLOUD_REMOTE, state.branch);
            state.merged = merged.oid;
            if (merged.settled.length)
                state.settled = merged.settled;
            delete state.diverged;
        }
        const ours = await tipOf(abs, 'HEAD');
        if (ours && ours !== state.theirs && (!state.theirs || await isAncestor(abs, state.theirs, ours))) {
            const pushed = (await run(abs, ['-c', 'core.quotePath=false', ...(state.theirs ? ['diff', '--name-only', '-z', state.theirs, ours] : ['ls-tree', '-r', '--name-only', '-z', ours])])).split('\0').filter(Boolean);
            for (const rel of pushed)
                if (await refuses(rel)) {
                    state.error = `${rel}: an agent's process wrote this run's record, so this folder's branch is not pushed until a person saves it through the host`;
                    return report(state);
                }
            try {
                await gitPush(abs, { remote: CLOUD_REMOTE, branch: state.folderBranch ?? state.branch, credentialFor });
                state.pushed = ours;
            }
            catch (e) {
                // The cloud's branch moved since the fetch: the next round fetches it and judges again.
                if (e.status === 409 && /pull first/.test(e.message))
                    state.diverged = { moved: true };
                else
                    state.error = e.message;
            }
        }
    }
    catch (e) {
        state.error = e.message;
    }
    return report(state);
}

const report = s => s && Object.fromEntries(Object.entries(s).filter(([k, v]) => k !== 'theirs' && v !== undefined && v !== null));

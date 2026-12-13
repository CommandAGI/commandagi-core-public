/**
 * THE GATE OF A TASK'S MERGE, read from the repository (docs/agents.md § an agent's cost and work): the host's
 * `GET /agents/cost` and `scripts/agents/thread-report.mjs` read it the same way.
 *
 * A task's commit is merged when it is an ancestor of the branch the work lands on (`branch`: the checkout's HEAD for
 * the host, `--main` for the report); its merge is the oldest first-parent commit of that branch that contains it. Its
 * gate is the first conclusive verdict of each gate (`.local-runs/verdicts/`, written by `scripts/release/local.mjs
 * ci`) on that commit or a newer first-parent commit. The merge broke the gate when that verdict failed and the gate's
 * last conclusive verdict before the merge passed (agent-cost.js `gateAfter`). A failure counts against every task
 * merged in that range: a suspect count, an upper bound, until a bisect names the branch. A `git revert` of a task's
 * commit or of its merge, newer than the merge, marks the attempt reverted (a rating source, docs/agent-routing.md).
 */
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { gateAfter } from '../../domain/world/agent-cost.js';

const git = (repo, args) => new Promise(resolve => execFile('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }, (e, stdout, stderr) => resolve({ status: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout, stderr })));

/** The repository a folder is in (its top level), or null. */
export async function repoOf(dir) {
    const r = await git(dir, ['rev-parse', '--show-toplevel']);
    return r.status === 0 ? r.stdout.trim() : null;
}

/** The first-parent history of `branch`, newest first. */
export async function firstParents(repo, branch) {
    const r = await git(repo, ['rev-list', '--first-parent', branch]);
    if (r.status !== 0) throw Error(`git rev-list ${branch} in ${repo}: ${r.stderr.trim()}`);
    return r.stdout.trim().split('\n').filter(Boolean);
}

/**
 * The merge index of every commit `branch` contains: Map<sha, index in `line`> (`line`: its first parents, newest
 * first): the oldest first-parent commit that contains it, read with one git command. The host judges every done
 * attempt of its threads every few minutes: a binary search of `git merge-base` calls per attempt was 25 000 child
 * processes for 2 500 attempts, and each fork of the 2.5 GB host held its main thread (2026-10-27: 41% of
 * it). Oldest first parent first, each takes the commits its merge brought in that no older one holds.
 */
export async function mergeIndices(repo, branch, line) {
    const r = await git(repo, ['rev-list', '--parents', branch]);
    if (r.status !== 0) throw Error(`git rev-list --parents ${branch} in ${repo}: ${r.stderr.trim()}`);
    const parents = new Map();
    for (const l of r.stdout.split('\n')) {
        const [sha, ...ps] = l.trim().split(' ');
        if (sha) parents.set(sha, ps);
    }
    const index = new Map();
    for (let i = line.length - 1; i >= 0; i--) {
        const stack = [line[i]];
        while (stack.length) {
            const sha = stack.pop();
            if (index.has(sha) || !parents.has(sha)) continue;
            index.set(sha, i);
            stack.push(...parents.get(sha));
        }
    }
    return index;
}

/**
 * The conclusive gate verdicts in `dir`, by sha: { <sha>: { <gate>: 'pass' | 'fail' } }. A verdict passes when every
 * job succeeded or was skipped, fails when one failed; a cancelled one (superseded) says nothing. A record that names
 * no gate is the whole of CI (`full`).
 */
export async function readVerdicts(dir) {
    const out = {};
    for (const f of dir ? await readdir(dir).catch(() => []) : []) {
        const m = /^([0-9a-f]{40})(?:\.(deterministic|browser))?\.json$/.exec(f);
        if (!m) continue;
        let record;
        try { record = JSON.parse(await readFile(path.join(dir, f), 'utf8')); } catch { continue; }
        if (record.workflow && record.workflow !== 'ci.yml') continue;
        const results = (record.jobs ?? []).map(j => j.result);
        const verdict = results.includes('failure') ? 'fail' : results.length && results.every(r => r === 'success' || r === 'skipped') ? 'pass' : null;
        if (verdict) (out[m[1]] ??= {})[record.gate ?? m[2] ?? 'full'] = verdict;
    }
    return out;
}

/**
 * The commits `git revert` reverted on `branch`'s first-parent line: [{ reverted, commit }], `reverted` the abbreviated
 * sha in the revert's message (`This reverts commit <sha>.`; a merge's adds `, reversing changes made to …`), `commit`
 * the revert commit. A revert of a merge names the merge, so it reverts every task that merge brought in: a suspect,
 * like a failed gate that counts against every task in its range. Read once, with the line.
 */
export async function revertedCommits(repo, branch) {
    const r = await git(repo, ['log', '--first-parent', '--format=%H%x1f%B%x1e', branch]);
    if (r.status !== 0) throw Error(`git log ${branch} in ${repo}: ${r.stderr.trim()}`);
    const out = [];
    for (const entry of r.stdout.split('\x1e')) {
        const [commit, body] = entry.replace(/^\n/, '').split('\x1f');
        if (!commit || !body) continue;
        // A merge's revert reads `This reverts commit <sha>, reversing changes made to <parent>.`
        for (const m of body.matchAll(/This reverts commit ([0-9a-f]{7,40})(?![0-9a-f])/g)) out.push({ reverted: m[1], commit });
    }
    return out;
}

/**
 * The gates of `branch` of `repo`, its verdicts from `verdicts` (else the repository's `.local-runs/verdicts/`), read
 * once: → { line, judge(attempts) }. `judge` sets each attempt's gate (`a.gate`), merge index (`a.mergeIndex`) and
 * whether its work was reverted (`a.reverted`); a released attempt, or one with no commit, is not merged. A revert
 * counts only when it is newer than the merge: a re-merged branch that was reverted before is not reverted now.
 */
export async function gateReader(repo, { branch, verdicts = null }) {
    const line = await firstParents(repo, branch);
    const judged = await readVerdicts(verdicts ?? path.join(repo, '.local-runs', 'verdicts'));
    const reverted = await revertedCommits(repo, branch).catch(() => []);
    const at = new Map(line.map((sha, i) => [sha, i]));
    const entries = reverted.map(r => ({ ...r, i: at.get(r.commit) })).filter(r => r.i !== undefined);
    // A revert a newer revert undoes (git revert of the revert) is not a revert of the work.
    const undone = r => entries.some(o => o.i < r.i && r.commit.startsWith(o.reverted));
    // Each reverted sha's newest revert commit, by its first-parent index.
    const newest = new Map();
    for (const r of entries) {
        if (undone(r)) continue;
        if (!newest.has(r.reverted) || r.i < newest.get(r.reverted)) newest.set(r.reverted, r.i);
    }
    const wasReverted = (sha, mergeIndex) => !!sha && [...newest].some(([p, i]) => sha.startsWith(p) && i < mergeIndex);
    let indices = null;
    // A commit named in full is looked up; an abbreviated one is the one commit of the branch it begins.
    const indexOf = sha => {
        if (indices.has(sha)) return indices.get(sha);
        if (!/^[0-9a-f]{7,39}$/.test(sha)) return -1;
        const found = [...indices.keys()].filter(k => k.startsWith(sha));
        return found.length === 1 ? indices.get(found[0]) : -1;
    };
    async function judge(attempts) {
        for (const a of attempts) {
            const merged = a.commit && a.outcome !== 'released';
            indices ??= merged ? await mergeIndices(repo, branch, line) : null;
            a.mergeIndex = merged ? indexOf(a.commit) : -1;
            a.gate = merged ? gateAfter(line, a.mergeIndex, judged) : { merged: false, gates: {}, broke: [] };
            a.reverted = merged && (wasReverted(a.commit, a.mergeIndex) || wasReverted(line[a.mergeIndex], a.mergeIndex));
        }
    }
    return { line, judge };
}

/** Lines added and removed from `base` (its merge base with `commit`) to `commit`: { files, added, removed }, or null. */
export async function diffSize(repo, base, commit) {
    const r = await git(repo, ['diff', '--shortstat', `${base}...${commit}`]);
    if (r.status !== 0) return null;
    const n = re => Number(re.exec(r.stdout)?.[1] ?? 0);
    return { files: n(/(\d+) files? changed/), added: n(/(\d+) insertions?/), removed: n(/(\d+) deletions?/) };
}

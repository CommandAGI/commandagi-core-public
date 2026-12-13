/**
 * A git repository as a replica (docs/sync.md § the replica interface, phase S7). The working tree of a folder holds
 * the files; git history is the journal. Each version of a path is read from the commits that touched it, so a
 * repository that nobody synced before has a history all the same: its first commit of a path is that path's first
 * version, and each later commit of other bytes is a version with the one before as its parent.
 *
 * A round writes into the working tree and ends with one commit (`commit`), whose message holds the entries that the
 * round recorded (a peer's version, a removal, a joined history): the entries that the commits' bytes alone cannot
 * say. A message entry counts only where it names the bytes that its commit holds. A git repository has no append:
 * a strand that grows is written whole, and each round is one commit.
 *
 * What it cannot do: an erasure does not reach its history (docs/sync.md § the right to erase), and a commit that
 * nobody listed is a version that no peer saw.
 */
import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { observe, shown, replicaHolds } from '../../domain/world/sync.js';
import { replicaOf } from '../adapters/sync.js';
import { folderStore } from './sync.mjs';
import { listedFile } from './versions.mjs';

/** The line that opens the entries of a sync commit's message, with the folder whose paths they name. */
const MARK = 'commandagi-sync-entries';
/** A git command answers within this: a hung repository must not hold a round (docs/sync.md § the runner). */
export const GIT_MS = Number(process.env.COMMANDAGI_GIT_MS) || 120_000;
const run = (cwd, args, input) => new Promise((resolve, reject) => {
    const child = execFile('git', args, { cwd, maxBuffer: 1 << 30, encoding: 'utf8', timeout: GIT_MS, killSignal: 'SIGKILL' }, (e, out, err) => e
        ? reject(Object.assign(Error(e.killed || e.signal ? `git ${args[0]}: no answer within ${Math.round(GIT_MS / 1000)} s` : `git ${args[0]}: ${(err || e.message).trim()}`), { code: e.code }))
        : resolve(out));
    if (input !== undefined)
        child.stdin.end(input);
});
const ok = p => p.then(() => true, () => false);

/** The content id and size of each git blob, read once (`git cat-file --batch`). A blob's bytes never change. */
const contents = new Map();
async function contentOf(top, blobs) {
    const want = [...new Set(blobs)].filter(b => !contents.has(b));
    if (!want.length)
        return;
    const { createHash } = await import('node:crypto');
    await new Promise((resolve, reject) => {
        const child = spawn('git', ['cat-file', '--batch'], { cwd: top, stdio: ['pipe', 'pipe', 'pipe'] });
        let buf = Buffer.alloc(0), at = 0, err = '';
        child.stdout.on('data', chunk => {
            buf = Buffer.concat([buf, chunk]);
            for (;;) {
                const nl = buf.indexOf(10);
                if (nl < 0)
                    return;
                const [sha, kind, size] = buf.subarray(0, nl).toString().split(' ');
                if (kind === 'missing') {
                    buf = buf.subarray(nl + 1);
                    at++;
                    continue;
                }
                const n = Number(size);
                if (buf.length < nl + 1 + n + 1)
                    return;
                contents.set(sha, { id: createHash('sha256').update(buf.subarray(nl + 1, nl + 1 + n)).digest('hex'), size: n });
                buf = buf.subarray(nl + 1 + n + 1);
                at++;
            }
        });
        child.stderr.on('data', d => { err += d; });
        child.on('error', reject);
        child.on('close', code => (code === 0 && at === want.length ? resolve() : reject(Error(`git cat-file: ${err.trim() || `read ${at} of ${want.length}`}`))));
        child.stdin.end(want.join('\n') + '\n');
    });
}

/** Whether `rel` (a path of the folder) is in one of the folders `within`; every path is when `within` is not given. */
const isWithin = (rel, within) => !within || within.some(d => rel === d || rel.startsWith(`${d}/`));

/** A path of the repository as a path of `folder`, through `moves`; null for a path of neither. */
function inFolder(p, folder, moves) {
    const under = (top) => p === top ? '' : !top ? p : p.startsWith(`${top}/`) ? p.slice(top.length + 1) : null;
    const here = under(folder);
    if (here !== null)
        return here;
    for (const { from, rel } of moves) {
        const rest = under(from);
        if (rest !== null)
            return path.posix.join(rel, rest);
    }
    return null;
}

/**
 * The commits that changed paths under `folder` (relative to the repository's top), oldest first:
 * [{ sha, body, changes: [{ status, path, from?, blob }] }], paths relative to the folder. `range` limits them
 * (`<a>..<b>`); `moves` (`movesInto`) reads the places the folder's files came from too, with every rename among them
 * (`-l0`: a move of thousands of files is one call, about 5 s for 8 000 rewritten files). `within` (folders of the
 * folder) reads only their paths: the records tree's move (working/home+<id>/ → records/, 223k files) read whole took more
 * than the 120 s a git command has, and a seed of a sample needs the sample's folders only.
 */
async function commitsOf(top, folder, { range = 'HEAD', moves = [], within } = {}) {
    const base = ['-c', 'core.quotePath=false', 'log', '--no-merges', '-M', ...(moves.length ? ['-l0'] : []), '--raw', '--no-abbrev', '--format=%x1e%H%x1f%B%x1f'];
    const parse = (out) => out.split('\x1e').slice(1).map(chunk => {
        const [sha, body, rest = ''] = chunk.split('\x1f'), changes = [];
        const placeOf = p => (moves.length ? inFolder(p, folder, moves) : p);
        for (const line of rest.split('\n')) {
            const m = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*\t([^\t]+)(?:\t(.+))?$/.exec(line);
            if (!m)
                continue;
            const [, was, blob, status, first, second] = m, before = /^0+$/.test(was) ? null : was, to = placeOf(second ?? first);
            if (to === null || !isWithin(to, within))
                continue;
            const from = second ? placeOf(first) : null;
            changes.push(from !== null ? { status, from, path: to, before, blob } : { status, path: to, before, blob });
        }
        return { sha, body, changes };
    });
    const relative = folder && !moves.length ? [`--relative=${folder}`] : [];
    // A path filter leaves out a commit that changed no file: a round that only recorded versions. Those commits are
    // found by their message and put in their place among the others.
    const [changed, noted, order] = await Promise.all([
        run(top, [...base, ...relative, range, '--', ...(within ? within.map(d => path.posix.join(folder, d)) : [folder || '.']), ...moves.map(m => m.from)]),
        run(top, [...base, ...relative, '--fixed-strings', `--grep=${MARK} ${JSON.stringify(folder)}`, range]),
        run(top, ['rev-list', '--topo-order', '--reverse', range]),
    ]);
    const bySha = new Map([...parse(changed), ...parse(noted)].map(c => [c.sha, c]));
    return order.split('\n').filter(sha => bySha.has(sha)).map(sha => bySha.get(sha));
}

/**
 * Where a folder's files came from: [{ from, rel }], `from` a path of the repository and `rel` the path in the folder
 * it became. From inside a folder a move is files that appear, so the bytes they had before are in no commit of the
 * folder (working/ moved on 2026-10-28 and rewrote 7 700 monitors, 2026-10-30). A commit that added files is asked for its
 * exact renames, which cost no comparison of contents. Two files that moved the same way name a folder; one alone names
 * itself. A folder found is read the same way, until no commit names another. A move in which at most one file kept its
 * bytes is not found.
 */
async function movesInto(top, folder, range, within) {
    const moves = [], asked = new Set();
    for (;;) {
        const adding = (await commitsOf(top, folder, { range, moves, within })).filter(c => !asked.has(c.sha) && c.changes.some(x => x.status === 'A')).map(c => c.sha);
        if (!adding.length)
            return moves;
        adding.forEach(sha => asked.add(sha));
        const out = await run(top, ['-c', 'core.quotePath=false', 'diff-tree', '--stdin', '--root', '-r', '-M100%', '-l0', '--raw', '--no-abbrev', '--diff-filter=R'], adding.join('\n') + '\n');
        const found = new Map();
        for (const line of out.split('\n')) {
            const m = /^:\S+ \S+ \S+ \S+ R\d*\t([^\t]+)\t(.+)$/.exec(line);
            const rel = m && inFolder(m[2], folder, moves);
            if (rel === null || inFolder(m[1], folder, moves) !== null)
                continue;
            // The names both paths end in are not part of the move.
            const was = m[1].split('/'), now = rel.split('/');
            while (was.length > 1 && now.length && was.at(-1) === now.at(-1)) {
                was.pop();
                now.pop();
            }
            const key = `${was.join('/')}\0${now.join('/')}`;
            found.set(key, [...(found.get(key) ?? []), { from: m[1], rel }]);
        }
        const before = moves.length;
        for (const [key, files] of found) {
            const [from, rel] = key.split('\0');
            // A move of a folder that holds, or is inside, one of `within`.
            if (within && !isWithin(rel, within) && !within.some(d => !rel || d.startsWith(`${rel}/`)))
                continue;
            moves.push(...(files.length > 1 ? [{ from, rel }] : files));
        }
        if (moves.length === before)
            return moves;
    }
}

/** The entries a sync commit's message records for `folder`: { <path>: entry }. */
function messageEntries(body, folder) {
    const lines = body.split('\n'), at = lines.findIndex(l => l === `${MARK} ${JSON.stringify(folder)}`);
    if (at < 0)
        return {};
    const out = {};
    for (const line of lines.slice(at + 1)) {
        try {
            const { path: p, ...entry } = JSON.parse(line);
            if (typeof p === 'string' && entry && 'id' in entry && Array.isArray(entry.anc))
                out[p] = entry;
        }
        catch { /* not an entry line */ }
    }
    return out;
}
const bare = entry => entry && shown(Object.fromEntries(Object.entries(entry).filter(([k]) => k !== 'mtime')));

/**
 * The entries of history: each commit, oldest first, changes the entries of the paths it touched. A path a commit
 * gave other bytes is a version with the earlier one as its parent (sync.js `observe`), unless the commit's message
 * records the entry of exactly those bytes. A rename carries the path's history to its new path. A merge's own changes
 * are not read: the bytes a commit's change started from are a version too.
 */
async function replay(top, commits, entries, folder) {
    await contentOf(top, commits.flatMap(c => c.changes.flatMap(x => [x.before, x.status === 'D' ? null : x.blob]).filter(Boolean)));
    for (const { body, changes } of commits) {
        const given = messageEntries(body, folder), touched = new Set();
        for (const change of changes) {
            let prev = entries[change.path];
            if (change.from !== undefined && change.from !== change.path) {
                prev = entries[change.from];
                const gone = await observe(prev, null);
                if (gone.entry)
                    entries[change.from] = given[change.from]?.id === null ? given[change.from] : shown(gone.entry);
                touched.add(change.from);
            }
            // The bytes the path had before this commit, when no commit read here gave them (a merge made them, or a
            // history that starts later): a version before this one.
            const had = change.before && contents.get(change.before);
            if (had && (prev?.id ?? null) !== had.id)
                prev = bare((await observe(prev, { id: had.id, size: had.size })).entry);
            const seen = change.status === 'D' ? null : contents.get(change.blob);
            const recorded = given[change.path];
            const next = recorded && recorded.id === (seen?.id ?? null) ? recorded : (await observe(prev, seen && { id: seen.id, size: seen.size })).entry;
            if (next)
                entries[change.path] = bare(next);
            touched.add(change.path);
        }
        // A version recorded with no bytes changed (two histories joined, a removal both sides know).
        for (const [p, entry] of Object.entries(given))
            if (!touched.has(p) && (entries[p]?.id ?? null) === entry.id)
                entries[p] = entry;
    }
    return entries;
}

/** The repository a folder is in: { top, folder } (folder relative to the top, '' for the top itself). */
export async function repositoryOf(dir) {
    const top = (await run(dir, ['rev-parse', '--show-toplevel'])).trim();
    return { top, folder: path.relative(top, dir).split(path.sep).join('/') };
}
const headOf = top => run(top, ['rev-parse', '--verify', '-q', 'HEAD']).then(s => s.trim(), () => null);

/**
 * Git history as a journal of one folder: `load()` → { <path>: entry } from the commits (kept between rounds and
 * read on from where it was when HEAD moved on); `save(entries)` keeps what a round recorded until `commit`.
 * `moves`: the history includes the places the folder's files came from, in one pass (`movesInto`). `within`: only
 * these folders of the folder (a seed's sample). `base`: a journal whose entries this one's history continues (the
 * history an earlier repository held of the same files).
 */
export function gitJournal(top, folder, { moves: acrossMoves = false, within, base } = {}) {
    let known = null, pending = null, moves = [];
    const load = async () => {
        const head = await headOf(top);
        if (!head)
            return (known = { head: null, entries: {} }).entries;
        if (known?.head === head)
            return known.entries;
        const from = known?.head && await ok(run(top, ['merge-base', '--is-ancestor', known.head, head])) ? known : null;
        if (acrossMoves && !from)
            moves = await movesInto(top, folder, head, within);
        const entries = await replay(top, await commitsOf(top, folder, { range: from ? `${from.head}..${head}` : head, moves, within }), from ? { ...from.entries } : base ? await base.load() : {}, folder);
        known = { head, entries };
        return entries;
    };
    return {
        load: async () => structuredClone(await load()),
        async save(entries) { pending = Object.fromEntries(Object.entries(entries).map(([p, e]) => [p, bare(e)])); },
        /**
         * One commit of the folder as it is now, with the entries recorded since the last one that its bytes cannot
         * say. Nothing changed and nothing recorded: no commit. → the commit, or null.
         */
        async commit(message) {
            const spec = folder || '.';
            await run(top, ['add', '-A', '--', spec]);
            const staged = new Set((await run(top, ['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--no-renames', ...(folder ? [`--relative=${folder}`] : []), '--', spec])).split('\n').filter(Boolean));
            const before = known?.entries ?? {};
            const record = Object.entries(pending ?? {}).filter(([p, e]) => staged.has(p) || JSON.stringify(e) !== JSON.stringify(before[p]));
            pending = null;
            if (!staged.size && !record.length)
                return null;
            const body = [message, '', `${MARK} ${JSON.stringify(folder)}`, ...record.map(([p, e]) => JSON.stringify({ path: p, ...e }))].join('\n');
            const who = async key => (await run(top, ['config', '--get', key]).catch(() => '')).trim();
            const identity = [...(await who('user.name') ? [] : ['-c', 'user.name=CommandAGI']), ...(await who('user.email') ? [] : ['-c', 'user.email=host@commandagi.local'])];
            await run(top, [...identity, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '--allow-empty', '-F', '-', '--', spec], body);
            await load();
            return known.head;
        },
    };
}

/**
 * The working tree of a folder as a store: the files git tracks or would add (ignored files are build output, not the
 * folder's), read and written as a folder store does.
 */
export function gitStore(top, folder) {
    // No append: a growing file is written whole (the transfer step's way for a provider with no append).
    const root = path.join(top, folder), { append, ...files } = folderStore(root);
    void append;
    return {
        ...files,
        async list() {
            await stat(root);
            const out = [];
            const listed = await run(top, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', ...(folder ? [`--`, folder] : [])]);
            for (const repoPath of new Set(listed.split('\0').filter(Boolean))) {
                const rel = folder ? repoPath.slice(folder.length + 1) : repoPath;
                if (!replicaHolds(rel))
                    continue;
                const file = path.join(root, rel);
                // A tracked link to a file outside the folder is not the folder's: its target is never hashed.
                const info = await files.inside(rel) ? await stat(file).catch(() => null) : null;
                const seen = info?.isFile() && await listedFile(file);
                if (seen)
                    out.push({ path: rel, id: seen.version, size: seen.size });
            }
            return out;
        },
    };
}

/**
 * A folder in a git repository as a replica: the working tree, history as its journal, one commit for each round
 * (`commit`, which the transfer step calls when a round ends). A folder in no repository starts its own.
 */
export async function gitReplica({ id, dir }) {
    if (!await ok(run(dir, ['rev-parse', '--show-toplevel'])))
        await run(dir, ['init', '-q', '-b', 'main']);
    const { top, folder } = await repositoryOf(dir), journal = gitJournal(top, folder), store = gitStore(top, folder);
    // Each round reads its journal from history again: a commit pulled from elsewhere is part of it. The round before
    // it writes what it recorded first (`flush`), so the new one starts from it.
    let round = replicaOf(id, store, journal);
    return {
        id, store, top, folder,
        async listing(opts) {
            await round.flush();
            return (round = replicaOf(id, store, journal)).listing(opts);
        },
        read: (p, range) => round.read(p, range),
        write: (p, body, opts) => round.write(p, body, opts),
        remove: (p, opts) => round.remove(p, opts),
        note: (p, entry) => round.note(p, entry),
        async commit({ peer, done } = {}) {
            await round.flush();
            return journal.commit(`sync: ${done ?? 0} change(s) from a round${peer ? ` with ${peer}` : ''}`);
        },
    };
}

/**
 * What a proposal's review reads beside its task (docs/suggestions.md § proposals): its sketch run, and the latest
 * physical run that names it (run.json `proposal`), as `{ run, streams: [{ meta, records }] }` for compareRuns; and a
 * change proposal's files, and its approval (`applyChanges`). `files` is the pane's drive (`{ sourceId, list(dir),
 * read(path), replace(path, bytes, expect) }`; tasks.jsx's taskStore().files), its paths the drive's. Pure apart from `files`.
 */
import { parseRecords, validateRun } from '../../../../domain/world/streams.js';
import { decodeFrames, framesAsRecords } from '../../../../domain/world/bytes.js';
import { mergeStrands, strandOf } from '../../../../domain/world/sync.js';
import { parseAddress, address, resolveRef, folderOf } from '../../../../domain/world/addresses.js';
import { askScope, changesOf } from '../../../../domain/world/proposals.js';
import { l10n } from '../../i18n.js';
const decoder = new TextDecoder();
const text = bytes => bytes ? (typeof bytes === 'string' ? bytes : decoder.decode(bytes)) : null;
/** The path on this drive of `address`, or null when it is on another drive. */
export function drivePath(files, address) {
    try {
        const a = parseAddress(address), d = parseAddress(files.sourceId);
        return a.drive === d.drive && (!d.path || a.path.startsWith(`${d.path}/`)) ? a.path.slice(d.path ? d.path.length + 1 : 0) : null;
    }
    catch {
        return null;
    }
}
/** The address of a path of this drive. */
export function addressOn(files, path) {
    const d = parseAddress(files.sourceId);
    return address(d.drive, [d.path, path].filter(Boolean).join('/'));
}
/** The run whose run.json is at `path`: { run, streams, path } — or { error } when it does not read. */
export async function readRunAt(files, path) {
    try {
        const run = validateRun(JSON.parse(text(await files.read(path)) ?? 'null'));
        const dir = path.replace(/\/run\.json$/, ''), streams = [];
        // Each folder under streams/ is one replica's strand: a stream is its strands in one order (sync.js mergeStrands).
        const strands = [];
        for (const p of (await files.list(`${dir}/streams`)).filter(p => p.endsWith('/stream.json')).sort()) {
            const meta = JSON.parse(text(await files.read(p)) ?? 'null'), folder = p.split('/').at(-2);
            if (!meta || !strandOf(folder))
                continue;
            if (meta.medium === 'records')
                strands.push({ dir: folder, meta, records: parseRecords(text(await files.read(p.replace(/stream\.json$/, 'records.jsonl'))) ?? '').records });
            else if (meta.medium === 'bytes' && meta.encoding?.type === 'frames') {
                // A frames stream's records are its frames (bytes.js framesAsRecords), as the run's picture reads them.
                const raw = await files.read(p.replace(/stream\.json$/, 'data.bin')).catch(() => null);
                const bytes = raw ? (typeof raw === 'string' ? new TextEncoder().encode(raw) : raw) : null;
                strands.push({ dir: folder, meta, records: bytes ? framesAsRecords(decodeFrames(meta.encoding, bytes), meta.started, run.reality === 'simulation' ? 'sim' : 'device') : [] });
            }
        }
        for (const m of mergeStrands(strands))
            streams.push({ meta: m.meta, records: m.records });
        return { run, streams, path };
    }
    catch (e) {
        return { error: e.message, path };
    }
}
/**
 * A change proposal's files as drive paths (docs/suggestions.md § change proposals): each change's file and edited
 * copy, from the task at `address`; a change on another drive is named, never written. → [{ n, file, proposed, base }]
 * or throws the first change that is not on this drive.
 */
export function changePaths(files, address, doc) {
    return changesOf(doc, address).map(c => {
        const file = drivePath(files, c.file), proposed = drivePath(files, c.proposed);
        if (file === null || proposed === null)
            throw Error(l10n('workbench.ui.change-n-is-on-another-drive', 'Change {n} is on another drive', { n: c.n }));
        return { n: c.n, file, proposed, base: c.base };
    });
}
/**
 * Approve a change proposal's changes, the person's act at the page: each edited copy is written over its file, a
 * compare-and-set on the version the change was made from (`base`). All or none: a file that changed since the
 * proposal refuses the approval before anything is written, and when a write is refused, the files already written
 * are put back (each a compare-and-set on what was just written there). `files`: { read(path) → bytes | null,
 * replace(path, bytes, expect) → the new version }; `versionOf(bytes)` → content id. → [{ file, from, to, before }]
 * (`before`: the bytes it replaced, for `revertChanges`).
 */
export async function applyChanges(files, changes, versionOf) {
    const plan = [];
    for (const c of changes) {
        const now = await files.read(c.file), proposed = await files.read(c.proposed);
        if (!proposed)
            throw Error(l10n('workbench.ui.the-edited-copy-path-is-not-there', 'The edited copy {path} is not there', { path: c.proposed }));
        const version = now ? await versionOf(now) : null;
        if (version !== c.base)
            throw Error(l10n('workbench.ui.file-changed-since-the-proposal', '{file} changed since the proposal was made: nothing was written; the agent proposes again from the file as it is', { file: c.file }));
        plan.push({ ...c, before: now, proposed });
    }
    const done = [];
    try {
        for (const c of plan)
            done.push({ file: c.file, from: c.base, to: await files.replace(c.file, c.proposed, c.base), before: c.before });
    }
    catch (e) {
        await revertChanges(files, done);
        throw e;
    }
    return done;
}
/** Put back what `applyChanges` wrote (its answer), each file only while it is what was written. */
export async function revertChanges(files, done) {
    for (const d of [...done].reverse())
        await files.replace(d.file, d.before, d.to).catch(() => { });
}
/**
 * The proposal's sketch and the newest physical run that names it, from the task at `address` (`doc`: its document).
 * A physical run is looked for beside each world its asks name, and beside the proposal itself: a run of a world that
 * is not writable here is recorded in the folder the call named (docs/worlds-and-runs.md). → { sketch | null,
 * actual | null }.
 */
export async function proposalRuns(files, address, doc) {
    const at = ref => { try {
        return resolveRef(address, ref);
    }
    catch {
        return null;
    } };
    const sketchAt = doc.sketch ? at(doc.sketch) : null, sketchPath = sketchAt && drivePath(files, sketchAt);
    const sketch = sketchPath ? await readRunAt(files, sketchPath) : sketchAt ? { error: l10n('workbench.ui.the-sketch-is-on-another-drive', 'The sketch is on another drive'), path: sketchAt } : null;
    let actual = null;
    const worlds = new Set((doc.asks ?? []).map(a => { try {
        return askScope(a, address).world;
    }
    catch {
        return null;
    } }).filter(Boolean));
    // The folders whose runs can name this proposal: each ask's world, and the proposal's own.
    const dirs = new Set([...worlds].map(w => drivePath(files, folderOf(w))).filter(d => d !== null));
    const own = drivePath(files, folderOf(address));
    if (own !== null)
        dirs.add(own);
    for (const dir of dirs) {
        for (const p of (await files.list(`${dir}/runs`)).filter(p => /\/runs\/[^/]+\/run\.json$/.test(p))) {
            const r = JSON.parse(text(await files.read(p)) ?? 'null');
            if (!r?.proposal)
                continue;
            // The run's ref is read from its own run.json.
            const named = (() => { try {
                return resolveRef(addressOn(files, p), r.proposal);
            }
            catch {
                return null;
            } })();
            if (named === address && (!actual || Date.parse(r.started) > Date.parse(actual.run.started)))
                actual = await readRunAt(files, p);
        }
    }
    return { sketch, actual };
}

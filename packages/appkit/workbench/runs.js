/**
 * Past runs, read from their files in a RUN ROOT — a folder holding `runs/` (the folder of the file a run is of, or the
 * folder of the pane a run was started from: docs/worlds-and-runs.md): runs/<run>/run.json, members.jsonl, streams/*.
 * A run names the file it is of by ref (`of`); each run listed carries `ofAddress`, that ref read in its run.json. When
 * a file's timeline picks a run, the file's views show it at the clock's moment instead of the open session. Read-only (the
 * devices view's RunWriter writes runs). A stream with no end that nobody here holds is interrupted: known only up to
 * its last record. A stream folder is one replica's strand (`<stream>@<replica>`, docs/sync.md § rule 2): a run read
 * here holds one stream per stream name, its strands merged into one order (sync.js mergeStrands).
 */
import { validateRun, parseRecords, parseStreamDir } from '../../domain/world/streams.js';
import { parseMembers, runsOf, runStanding } from '../../domain/world/runs.js';
import { mergeStrands, strandOf } from '../../domain/world/sync.js';
import { decodeFrames, framesAsRecords } from '../../domain/world/bytes.js';
import { l10n } from './i18n.js';
import { address, resolveRef } from '../../domain/world/addresses.js';
const decode = b => new TextDecoder().decode(b);
const listings = new Map(); // run root address → { source, value }
const loaded = new Map(), ready = new Map(), listeners = new Set();
/** What each pane shows of a file: pane id → { of, run } (a past run), absent for the file's open run (live). */
const picked = new Map();
/** The open run each pane shows live of a file: pane id -> { of, run }, absent for the file's last opened run. */
const livePicked = new Map();
/** A run already read in full (loadRun resolved), or undefined: for views that draw synchronously. */
export const readyRun = id => ready.get(id);
/** Called with a pane id when the run that pane shows changes. */
export function onRunPick(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/**
 * The past run a pane shows of the file at `of` (its address), or null for the file's open run (live). What a pane
 * shows is its own (docs/addresses.md § time): two panes on one file may show two runs.
 */
export const pickedRun = (paneId, of) => { const p = picked.get(paneId); return p && p.of === of ? p.run : null; };
/** What pane `paneId` picked, `{ of, run }`, or null (each file's open run): what the pane keeps with its state. */
export const pickOf = paneId => picked.get(paneId) ?? null;
export function pickRun(paneId, of, runId) {
    if (pickedRun(paneId, of) === (runId ?? null) && (runId || !picked.has(paneId)))
        return;
    if (runId)
        picked.set(paneId, { of, run: runId });
    else
        picked.delete(paneId);
    for (const fn of listeners)
        fn(paneId);
}
/**
 * The open run pane `paneId` shows live of the file at `of` (its id), or null: the file's last opened run, which is
 * what a pane shows until it picks another. Two panes on one file may show two open runs live, as they may show two
 * past runs (docs/addresses.md, time).
 */
export const liveRunOf = (paneId, of) => { const p = livePicked.get(paneId); return p && p.of === of ? p.run : null; };
/** Show the open run `runId` live in pane `paneId`; null shows the file's last opened run again. */
export function pickLiveRun(paneId, of, runId) {
    if (liveRunOf(paneId, of) === (runId ?? null) && (runId || !livePicked.has(paneId)))
        return;
    if (runId)
        livePicked.set(paneId, { of, run: runId });
    else
        livePicked.delete(paneId);
    for (const fn of listeners)
        fn(paneId);
}
/** Every pane that showed a past run of the file at `of` shows its open run again (its run just closed or forked). */
export function unpickRuns(of) {
    for (const [pane, p] of [...picked])
        if (p.of === of) {
            picked.delete(pane);
            for (const fn of listeners)
                fn(pane);
        }
}
/** Forget what was read (a run was just written, or a folder changed). */
export function forgetRuns() { listings.clear(); loaded.clear(); ready.clear(); below.clear(); }
const below = new Map(); // folder address → { source, value: Promise<string[]> }
/**
 * The folders below a run root's folder that hold `runs/` too: a run is written beside the file it is of, so a task's
 * follow-up thread is in `follow-ups/runs/<id>` and a subtask's run in `Tasks/Launch/runs/<id>`. The drive walks the
 * folder's tree once (`files`; heavy and hidden folders skipped) and the answer is kept until a run is written
 * (forgetRuns). → the folders' paths relative to `source` (empty when the drive cannot walk the folder).
 */
export async function runFoldersBelow(source, { fresh = false } = {}) {
    if (!source?.files)
        return [];
    const kept = below.get(source.id);
    if (kept && !fresh && kept.source === source)
        return kept.value;
    const value = (async () => {
        const files = await source.files().catch(() => []);
        const folders = new Set();
        for (const f of files) {
            const m = /^(?:(.+)\/)?runs\/[^/]+\/run\.json$/.exec(f.path);
            if (m?.[1])
                folders.add(m[1]);
        }
        return [...folders].sort();
    })();
    below.set(source.id, { source, value });
    return value;
}
/**
 * A run by its id, from the run roots `roots` (the pane's own) and, when they do not hold it, from the roots `below`
 * gives (the folders under the pane's: a task's thread link names a run in `follow-ups/runs/<id>`). Throws the
 * not-found error when none holds it: a link to an id nothing here has stays "not found".
 */
export async function loadRunAnywhere(roots, id, below = async () => [], { fresh = true } = {}) {
    let miss = null;
    try {
        return await loadRun(roots, id, { fresh });
    }
    catch (e) {
        if (e.code !== 'ENOENT')
            throw e;
        miss = e;
    }
    for (const source of await below())
        try {
            return await loadRun([source], id, { fresh });
        }
        catch (e) {
            if (e.code !== 'ENOENT')
                throw e;
        }
    throw miss;
}
/** The address a run's `of` names (null when it has none or it does not read). */
function ofRun(source, run) { try {
    return run.of ? resolveRef(address(source.id, `runs/${run.id}/run.json`), run.of) : null;
}
catch {
    return null;
} }
/** Every readable run.json in a run root, parsed; unreadable ones are left out (and counted). */
export async function listRuns(source, { fresh = false } = {}) {
    if (!source?.list)
        return { runs: [], unreadable: 0 };
    const listing = listings.get(source.id);
    if (listing && !fresh && listing.source === source)
        return listing.value;
    const value = (async () => {
        const dirs = (await source.list('runs', { missing: 'empty', fresh }).catch(() => [])).filter(e => e.kind === 'directory');
        let unreadable = 0;
        const runs = (await Promise.all(dirs.map(async d => { try {
            const run = validateRun(JSON.parse(decode((await source.read(`runs/${d.name}/run.json`)).bytes)));
            return { ...run, ofAddress: ofRun(source, run), root: source };
        }
        catch {
            unreadable++;
            return null;
        } }))).filter(Boolean);
        // A run with no end is open when nothing in it can be in an unknown state (every stream closed, or only the
        // run's conversation, e.g. an outreach thread between messages); otherwise interrupted (runs.js runStanding).
        // An ended physical run is interrupted when a stream's link was cut. So the stream.json files of unended runs
        // and of ended physical runs are read; an ended simulated run or conversation has no state to lose.
        const standings = new Map(await Promise.all(runs.filter(r => !r.ended || r.reality === 'physical').map(async r => {
            const entries = (await source.list(`runs/${r.id}/streams`, { fresh, missing: 'empty' }).catch(() => [])).filter(e => e.kind === 'directory');
            const metas = await Promise.all(entries.map(async e => { try {
                // A stream folder whose stream.json is not written yet is not read into a 404 (loadRun's rule).
                const files = await source.list(`runs/${r.id}/streams/${e.name}`, { fresh }).catch(() => null);
                if (files && !files.some(f => f.kind === 'file' && f.name === 'stream.json'))
                    return null;
                return JSON.parse(decode((await source.read(`runs/${r.id}/streams/${e.name}/stream.json`)).bytes));
            }
            catch {
                return null;
            } }));
            return [r.id, runStanding(r, { streams: metas })];
        })));
        return { runs: runs.map(r => ({ ...r, standing: standings.get(r.id) ?? runStanding(r) })), unreadable };
    })();
    listings.set(source.id, { source, value });
    return value;
}
/** The runs of the file at `of` (its address) in any of `sources` (run roots), newest first. */
export async function runsOfFile(sources, of, opts) {
    const all = await Promise.all([sources].flat().filter(Boolean).map(s => listRuns(s, opts)));
    return runsOf(all.flatMap(x => x.runs), of);
}
/**
 * One run in full, from the first of `sources` (run roots) that holds it: run.json, members, and each stream's stream.json with its records (records streams), decoded
 * frames as in-memory state records (bytes frames), or only its header (media, raw). Cached per run.
 * -> { run, members, problems, streams: [{ id, unit, channel, meta, records, order, erased, frames?, problems, dir,
 *      strands }], lastKnown (ms) }
 * A stream is every strand of one stream name merged: `id` is the stream's name (`chat`, `<uid>.<channel>`), `order`
 * its records with their refs (`<replica>#<seq>`), `erased` the markers of erased records, `strands` each replica's
 * folder as read ({ dir, replica, meta, records, problems }), and `dir` the first strand's folder name.
 */
export function loadRun(sources, id, { fresh = false } = {}) {
    if (!fresh && loaded.has(id))
        return loaded.get(id);
    const p = (async () => {
        // The run root that holds it: the first of `sources` (run roots, nearest first) with that run.
        const all = [sources].flat().filter(Boolean);
        let source = null;
        for (const s of all)
            if (await (s.exists ? s.exists(`runs/${id}/run.json`) : s.list(`runs/${id}`).then(e => e.some(x => x.name === 'run.json'))).catch(() => false)) {
                source = s;
                break;
            }
        if (!source)
            throw Object.assign(Error(l10n('workbench.ui.no-run-id-here', 'No run {id} here', { id })), { code: 'ENOENT' });
        const dir = `runs/${id}`, problems = [];
        // `address`: the run's own address (its root's, then runs/<id>): what the local host names a thread by (agents.js).
        const read = validateRun(JSON.parse(decode((await source.read(`${dir}/run.json`)).bytes))), run = { ...read, ofAddress: ofRun(source, read), address: address(source.id, dir) };
        // What the run's folders hold, listed before they are read: a file not there yet (members.jsonl before anyone
        // joined, a stream's stream.json before its recorder wrote it) is not read into a 404. `fresh` lists again: a live
        // run grows files that an earlier listing did not have. A source that cannot list is read as before.
        const unlisted = async at => { const files = await source.list(at, { fresh }).then(es => new Set(es.filter(e => e.kind === 'file').map(e => e.name)), () => null); return name => !!files && !files.has(name); };
        const runAbsent = await unlisted(dir);
        let members = [];
        if (!runAbsent('members.jsonl')) try {
            const parsed = parseMembers(decode((await source.read(`${dir}/members.jsonl`)).bytes));
            members = parsed.records;
            if (parsed.problems.length)
                problems.push(l10n('workbench.ui.members-jsonl-length-line-s-could', 'members.jsonl: {length} line(s) could not be read', { length: parsed.problems.length }));
        }
        catch { /* a run from before anyone joined, or one written without members */ }
        const entries = (await source.list(`${dir}/streams`, { fresh, missing: 'empty' }).catch(() => [])).filter(e => e.kind === 'directory');
        const strands = await Promise.all(entries.map(async e => {
            const s = { id: e.name, dir: e.name, unit: null, channel: null, meta: null, records: [], erased: [], problems: [] };
            try {
                Object.assign(s, parseStreamDir(e.name));
            }
            catch {
                s.problems.push(l10n('workbench.ui.not-a-stream-folder-name', 'Not a stream folder name'));
            }
            const sdir = `${dir}/streams/${e.name}`, absent = await unlisted(sdir);
            try {
                s.meta = absent('stream.json') ? null : JSON.parse(decode((await source.read(`${sdir}/stream.json`)).bytes));
            }
            catch { /* unreadable: said below */ }
            if (!s.meta) {
                s.problems.push(l10n('workbench.ui.no-readable-stream-json', 'No readable stream.json'));
                return s;
            }
            if (s.meta.medium === 'records') {
                if (absent('records.jsonl'))
                    s.problems.push(l10n('workbench.ui.no-records-jsonl-yet', 'No records.jsonl yet'));
                else try {
                    const parsed = parseRecords(decode((await source.read(`${sdir}/records.jsonl`)).bytes));
                    s.records = parsed.records;
                    s.erased = parsed.erased;
                    if (parsed.problems.length)
                        s.problems.push(l10n('workbench.ui.length-record-line-s-could-not', '{length} record line(s) could not be read', { length: parsed.problems.length }));
                }
                catch {
                    s.problems.push(l10n('workbench.ui.no-records-jsonl-yet', 'No records.jsonl yet'));
                }
            }
            else if (s.meta.medium === 'bytes' && s.meta.encoding?.type === 'frames') {
                try {
                    const decoded = decodeFrames(s.meta.encoding, (await source.read(`${sdir}/data.bin`)).bytes);
                    s.frames = decoded;
                    s.records = framesAsRecords(decoded, s.meta.started, run.reality === 'simulation' ? 'sim' : 'device');
                    for (const x of decoded.problems)
                        s.problems.push(`frame ${x.frame}: ${x.message}`);
                }
                catch (err) {
                    s.problems.push(`data.bin: ${err.message}`);
                }
            }
            else if (s.meta.medium === 'bytes' && s.meta.encoding?.type === 'raw') {
                // A raw capture's timing and what went in (a terminal's input) are its records, beside data.bin.
                if (!absent('records.jsonl')) try {
                    const parsed = parseRecords(decode((await source.read(`${sdir}/records.jsonl`)).bytes));
                    s.records = parsed.records;
                    s.erased = parsed.erased;
                    if (parsed.problems.length)
                        s.problems.push(l10n('workbench.ui.length-record-line-s-could-not', '{length} record line(s) could not be read', { length: parsed.problems.length }));
                }
                catch { /* a capture with no timing yet */ }
            }
            return s;
        }));
        const streams = mergeRead(strands);
        let lastKnown = Date.parse(run.started);
        for (const s of streams) {
            for (const t of [s.meta?.ended, s.records.at(-1)?.t])
                if (t)
                    lastKnown = Math.max(lastKnown, Date.parse(t));
        }
        for (const m of members)
            lastKnown = Math.max(lastKnown, Date.parse(m.t));
        return { run, members, problems, streams, lastKnown, root: source };
    })();
    loaded.set(id, p);
    p.then(r => { if (loaded.get(id) === p)
        ready.set(id, r); }, () => loaded.delete(id));
    return p;
}
/**
 * Stream folders as read (each { id: the folder's name, dir, unit, channel, meta, records, erased, frames?, media?,
 * problems }) as the run's streams: the strands of one stream name merged into one order (`id` becomes the stream's
 * name; `dir` stays the first strand's). A folder that is not `<stream>@<replica>` is no stream: it is kept alone, with
 * its problem. A stream of bytes or media that two replicas recorded is two files, which nothing can merge: each strand
 * is then shown on its own, under its folder's name.
 */
export function mergeRead(strands) {
    const alone = s => ({ ...s, order: [], erased: s.erased ?? [], strands: [s] });
    const named = strands.filter(s => strandOf(s.id)), out = strands.filter(s => !strandOf(s.id)).map(alone);
    for (const m of mergeStrands(named.map(s => ({ ...s, folder: s.dir, dir: s.id })))) {
        const parts = m.strands.map(({ folder, ...s }) => ({ ...s, dir: folder })), first = parts[0];
        if (parts.length > 1 && parts.some(s => s.meta && s.meta.medium !== 'records')) {
            out.push(...parts.map(alone));
            continue;
        }
        out.push({ ...first, id: m.stream, meta: m.meta, records: m.records, order: m.order, erased: m.erased, problems: parts.flatMap(s => parts.length > 1 ? s.problems.map(x => `${s.replica}: ${x}`) : s.problems), strands: parts });
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Erasing one record of a run on this computer (docs/integrity.md § erasing one record, docs/sync.md § the right to
 * erase). The one case where an earlier byte of a strand changes:
 *
 *   1. the erase command is appended to the run's own stream `streams/erasures@<this host>/`, with the person who
 *      erases and why, BEFORE any byte changes;
 *   2. the record's line, in this host's copy of the strand, is replaced by a marker that keeps its seq, its clock
 *      and its leaf hash, so every seal of the strand still verifies;
 *   3. a title the run took from that record's words (a thread named by its person's first message) is dropped.
 *
 * A record that is a marker already is left as it is, and nothing is recorded.
 *
 * Other replicas erase their own copies when the command reaches them in a sync round (adapters/sync.js). Only a
 * person erases: the caller gives `by` as the person it authenticated, and the pure rule refuses anything else.
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from './versions.mjs';
import { appendStrand } from './strands.mjs';
import { openStream, validateRun, streamPaths, titleFromWords } from '../../domain/world/streams.js';
import { ERASURES, eraseCommand, eraseIn, erasable, eraseRefusalStatus, strandOf, clockOf } from '../../domain/world/sync.js';
import { isErased } from '../../domain/world/seals.js';

const refuse = (message, status) => Object.assign(Error(message), { status });
const text = file => readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
const records = t => (t ?? '').split('\n').filter(Boolean).map(l => { try {
    return JSON.parse(l);
}
catch {
    return null;
} }).filter(Boolean);

/**
 * Erase record `seq` of the strand `stream` (`<stream>@<replica>`) in the run folder `runDir` (an absolute path whose
 * parent is `runs/`). `hostId` is this host's replica id, `by` the person (`person:<id>`), `why` a short reason, `seal`
 * the host's key (strands.mjs appendStrand).
 * → { erased: [seq], command: { stream, seq } }, or { erased: [] } with nothing recorded when the record is a marker
 * already: the act changed nothing, and the cloud's door answers the same (`ThreadRun.erase`).
 * Throws with `status`: 404 no such run, strand or record; 409 a record that is never erased; 400 a bad request.
 */
export async function eraseRecord({ runDir, hostId, stream, seq, by, why, now = () => new Date().toISOString(), seal = null }) {
    let command;
    try {
        command = eraseCommand({ stream, seq, by, why, t: now() });
    }
    catch (e) {
        throw refuse(e.message, eraseRefusalStatus(e.message));
    }
    const runText = await text(path.join(runDir, 'run.json'));
    if (runText === null)
        throw refuse('no such run here', 404);
    const run = validateRun(JSON.parse(runText));
    if (path.basename(runDir) !== run.id || path.basename(path.dirname(runDir)) !== 'runs')
        throw refuse('the folder is not that run\'s', 400);
    const root = path.dirname(path.dirname(runDir)), target = path.join(runDir, 'streams', stream, 'records.jsonl');
    // The strand's lock holds from the check to the marker, so of two erasures at once the second reads the first's
    // marker. The command's strand is never this one: `eraseCommand` refuses a strand of erase commands.
    return withFileLock(target, async () => {
        const held = await text(target);
        const record = records(held).find(r => r.seq === seq);
        if (!strandOf(stream) || held === null || !record)
            throw refuse(`${stream} seq ${seq} is not in this run here`, 404);
        if (isErased(record))
            return { erased: [] };
        if (!erasable(record))
            throw refuse(`seq ${seq} of ${stream} is never erased: it is a seal or a record the effect rule reads`, 409);
        // 1. The act, recorded first, in this host's strand of the run's erase commands. Its clock is later than the
        // record it names.
        const own = streamPaths(run.id, null, ERASURES.id, hostId), ms = Date.parse(command.t);
        await mkdir(path.dirname(path.join(root, own.meta)), { recursive: true });
        await writeFile(path.join(root, own.meta), JSON.stringify(openStream(run, null, ERASURES, command.t), null, 2) + '\n', { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST')
            throw e; });
        const { t: _t, ...body } = command;
        const line = await appendStrand(path.join(root, own.records), body, { now: () => ms, after: clockOf(record), seal, sealEveryMs: 0 });
        // 2. The bytes: this host's copy of the strand, replaced whole by a rename.
        const r = await eraseIn(held, new Set([seq]));
        const tmp = `${target}.${process.pid}.part`;
        await writeFile(tmp, r.text);
        await rename(tmp, target);
        // 3. A thread its person did not name took its title from their first words (agent-clis.mjs): the title goes
        // with the message, or the erased words stay in run.json.
        if (typeof record.text === 'string' && run.title && run.title === titleFromWords(record.text)) {
            const { title: _title, ...untitled } = JSON.parse(runText), runTmp = path.join(runDir, `run.json.${process.pid}.part`);
            await writeFile(runTmp, JSON.stringify(untitled, null, 2) + '\n');
            await rename(runTmp, path.join(runDir, 'run.json'));
        }
        return { erased: r.erased, command: { stream: path.basename(own.dir), seq: line.seq } };
    });
}

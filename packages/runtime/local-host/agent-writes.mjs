/**
 * WHAT AN AGENT'S OWN PROCESS WROTE TO AN AUTHORITY FILE (docs/agent-clis.md § an agent's process cannot change authority).
 *
 * The confinement holds the authority files a turn could reach (./authority-files.mjs). Some it cannot hold: a
 * calibration or release a unit names, with no file yet, in a folder that is there (Linux binds only a path that is
 * there), and a file that becomes authority during the turn (a world the agent writes where there was none, a settings
 * level it adds under the folder). So at a turn's end (a terminal's: each turn its recorder marks, and the session's
 * end) the host looks again: each authority file whose bytes changed
 * during the turn, with no write of the host's that left those bytes, is recorded in the user level's writes.jsonl
 * under the agent's principal (`action: 'agent_process_write'`, the versions from → to). From then on the host does
 * not read those bytes as authority: a world, a definition or a calibration whose bytes are the ones recorded does
 * not read, a settings level is read as empty, and a routing layer is left out. A person's write of the file through the host (a save, a resave of
 * the same bytes) is a newer record, and the file reads again.
 *
 * Before a turn's end nothing is recorded yet. So while a turn is live, an authority path that had no file when it began
 * does not read either, unless a write of the host's left those bytes: the file a turn creates cannot be read as the
 * person's in the moment before its record (./agent-clis.mjs `authorityAt`).
 *
 * A run's record is held by its `runs/` folder (./authority-files.mjs), which a bind needs to be there. In a `runs/` with
 * no run yet, in a folder outside the working folder, and where nothing is held (Windows, no confinement), an agent's
 * process can still make a run, and a sync round would carry it under the account key. So sync asks `unrecorded` before
 * it reads a run's run.json or evidence: a file whose status changed while an agent's process ran (its ctime, which a
 * process cannot set back) stays on this host unless a write of the host's left those bytes. The host's writes are
 * records in writes.jsonl, under the user level no confined process reaches (`action: 'run_record'`, from ./run-records.mjs;
 * a person's save has its own record). A stream has too many lines to record each: it goes with its run's run.json.
 * The host's own readers ask it too (`runRecordReader`): a past run, a fork's parent, a proposal's sketch, a study's
 * sweeps and a requirement's results read a run's record through it, so an unrecorded run never counts as a run or as
 * evidence here. Its files are not hidden: a person still opens them as files.
 *
 *   createAgentWrites({ userDir }) → { refused(address, text), hostWrote(address, version), record(who, fields), watch(unborn, since), runWritten(file, version), unrecorded(file, addressOf) }
 *     refused: whether the text at `address` is what an agent's process wrote (its newest record is one), or sits at
 *       a path a live turn watches with no write of the host's that left it.
 *     hostWrote: whether the newest record of `address` is a write of the host's that left `version`.
 *     watch: `unborn` (a Set of addresses, which its owner may change) is watched until the answered function is called.
 *       An agent's process runs from `since` until then: the span is kept in writes.jsonl when it ends.
 *     runWritten: the host wrote `version` at the run record `file`.
 *     unrecorded: whether the run record `file` stays on this host. `addressOf`: a real path's address, when it has one.
 *       `via`: what asked, kept in the record it writes when it finds one.
 *
 *   runRecordReader(unrecorded?) → read(file): the text of a run's record (run.json, evidence), null when it is not
 *     there; refused (`code: 'unrecorded'`, the message says why) when `unrecorded(file)` holds it on this host.
 */
import { open, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { listedVersion, versionOf } from './versions.mjs';
import { recordWrite } from './write.mjs';

export const AGENT_PROCESS_WRITE = 'agent_process_write';
export const AGENT_PROCESS_RAN = 'agent_process_ran';
export const RUN_RECORD_WRITTEN = 'run_record';
const RUN_RECORD_FILE = /^(.*\/runs\/[^/]+)\/(run\.json|evidence\/.+|streams\/.+)$/;
export const AGENT_WROTE = 'its bytes were written by an agent\'s own process, not through the host (writes.jsonl): it is not read until a person writes it';
export const RUN_UNRECORDED = 'an agent\'s own process wrote this run\'s record, not this host (writes.jsonl): it does not count as a run or as evidence here; its files still open';

/** The one reader of a run's record on this host (see the head of this file). */
export function runRecordReader(unrecorded = async () => false) {
    return async file => {
        const text = await readFile(file, 'utf8').catch(() => null);
        if (text !== null && await unrecorded(file))
            throw Object.assign(Error(`${file}: ${RUN_UNRECORDED}`), { code: 'unrecorded', reason: RUN_UNRECORDED });
        return text;
    };
}

/** The real path of a file that may not be there yet: its folder's, and its name. */
const realPath = async file => path.join(await realpath(path.dirname(file)).catch(() => path.dirname(file)), path.basename(file));

export function createAgentWrites({ userDir }) {
    const file = path.join(userDir, 'writes.jsonl');
    /** address → { agent, to }: the newest record of each address that says which version it left. */
    const newest = new Map();
    // writes.jsonl only grows: what was read is kept, and only what was appended since is read.
    let at = { ino: null, offset: 0, rest: Buffer.alloc(0) };
    /** One Set of addresses per live turn. */
    const live = new Set();
    /** When an agent's process ran: { from, until } (null: it runs now), with the key of each one in writes.jsonl. */
    const spans = [], kept = new Set();
    const span = (from, until) => { const k = `${from}:${until}`; if (!kept.has(k)) { kept.add(k); spans.push({ from, until }); } };
    async function load() {
        const s = await stat(file).catch(() => null);
        if (!s) { newest.clear(); at = { ino: null, offset: 0, rest: Buffer.alloc(0) }; return; }
        if (s.ino !== at.ino || s.size < at.offset) { newest.clear(); at = { ino: s.ino, offset: 0, rest: Buffer.alloc(0) }; }
        if (s.size === at.offset) return;
        const fh = await open(file, 'r');
        let chunk;
        try {
            chunk = Buffer.alloc(s.size - at.offset);
            const { bytesRead } = await fh.read(chunk, 0, chunk.length, at.offset);
            chunk = chunk.subarray(0, bytesRead);
        }
        finally { await fh.close(); }
        at.offset += chunk.length;
        const text = Buffer.concat([at.rest, chunk]), end = text.lastIndexOf(0x0a);
        at.rest = Buffer.from(text.subarray(end + 1));
        for (const line of text.subarray(0, end + 1).toString('utf8').split('\n')) {
            let r;
            try { r = JSON.parse(line); } catch { continue; }
            if (r?.action === AGENT_PROCESS_RAN) span(r.from, r.until);
            else if (typeof r?.path === 'string' && 'to' in r) newest.set(r.path, { agent: r.action === AGENT_PROCESS_WRITE, to: r.to });
        }
    }
    return {
        async refused(address, text) {
            await load();
            const n = newest.get(address);
            if (n?.to === versionOf(text)) return n.agent;
            return [...live].some(unborn => unborn.has(address));
        },
        async hostWrote(address, version) {
            await load();
            const n = newest.get(address);
            return !!n && !n.agent && n.to === version;
        },
        record: (who, fields) => recordWrite(userDir, who, { action: AGENT_PROCESS_WRITE, ...fields }),
        watch(unborn, since = Date.now()) {
            const ran = { from: since, until: null };
            spans.push(ran);
            live.add(unborn);
            return () => {
                live.delete(unborn);
                if (ran.until !== null) return;
                ran.until = Date.now();
                kept.add(`${ran.from}:${ran.until}`);
                recordWrite(userDir, { principal: 'host' }, { action: AGENT_PROCESS_RAN, from: ran.from, until: ran.until }).catch(() => { });
            };
        },
        runWritten: async (file, version) => recordWrite(userDir, { principal: 'host' }, { action: RUN_RECORD_WRITTEN, path: await realPath(file), to: version }),
        async unrecorded(file, addressOf = () => null, via = 'sync') {
            const m = RUN_RECORD_FILE.exec(file.split(path.sep).join('/'));
            if (!m) return false;
            const run = path.join(m[1], 'run.json');
            const judged = await realPath(m[2].startsWith('streams/') && await stat(run).catch(() => null) ? run : file);
            const s = await stat(judged).catch(() => null);
            if (!s) return false;
            await load();
            const version = await listedVersion(judged);
            const records = [newest.get(judged), newest.get(addressOf(judged))].filter(n => n?.to === version);
            if (records.length) return records.some(n => n.agent);
            if (!spans.some(({ from, until }) => s.ctimeMs >= from && (until === null || s.ctimeMs <= until))) return false;
            await recordWrite(userDir, { principal: 'host' }, { action: AGENT_PROCESS_WRITE, path: addressOf(judged) ?? judged, to: version, via });
            return true;
        },
    };
}

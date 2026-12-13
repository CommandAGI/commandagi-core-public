/**
 * QUESTIONS ON THIS HOST (docs/questions.md). A question is a record of a run's conversation (annotations.js): an
 * annotation that waits for an answer, with its assignees and its scope. There is no store of questions: this module
 * reads the conversations of the runs this host has, and writes asks, answers and withdrawals as records of them.
 *
 *   the runs     every run folder (`runs/<id>/run.json`) at most three folders below a folder of `folders()`: the
 *                folders of host.mounts and host.sync, and `questions.folders` (a folder of recorded demos:
 *                `<batch>/runs/<run>`); not in `.git` or `node_modules`
 *   list         the questions of those runs, newest first: open (or every state), for one principal (`waitsFor`),
 *                about a task or a project (their refs resolved to addresses)
 *   ask/reply/   one record of the run's conversation, in this host's own strand (`chat@<host id>`): through the
 *   withdraw     thread's own writer when this host holds the run (an agent's thread, an open run), else appended to
 *                the strand file. `onAsked` and `onAnswered` let the agents of this host act on it (./agent-clis.mjs)
 *
 * A run folder's questions are read again only when one of its conversation's files or its members.jsonl changed
 * (size and time), so listing a folder of a hundred recorded demos reads each run once.
 */
import { readdir, readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { annotationsOf, annotationId, annotationRecord, replyRecord, withdrawRecord, reassignRecord, supervisorsOf, waitsFor, agentRefusal } from '../../domain/world/annotations.js';
import { CHAT, parseMembers, membershipsOf, parseMemberRef } from '../../domain/world/runs.js';
import { validateRun, openStream, streamPaths, parseRecords } from '../../domain/world/streams.js';
import { mergeStrands, strandOf } from '../../domain/world/sync.js';
import { folderOf, nameOf, resolveRef } from '../../domain/world/addresses.js';
import { appendStrand } from './strands.mjs';
import { withFileLock } from './versions.mjs';

const SKIP = new Set(['node_modules', '.git', '.commandagi', '.pnpm', 'dist-apps', '.turbo', '.next', '__pycache__']);
/** How deep below a folder a `runs/` folder is looked for: `<folder>/runs`, `<folder>/<a>/runs`, `<folder>/<a>/<b>/runs`. */
export const DEPTH = 3;
/** How long the run folders found under a folder are used before it is walked again (ms). */
export const WALK_MS = 60_000;
/** Upper bound on concurrent filesystem reads/walks during a questions scan. */
export const SCAN_CONCURRENCY = 24;
const RUN_ID = /^[a-z0-9][a-z0-9-]*$/;
const refuse = (message, status = 400) => Object.assign(Error(message), { status });

/** Run `fn` over `items` with at most `limit` in-flight calls, preserving input order. */
async function mapLimit(items, limit, fn) {
    if (!items.length)
        return [];
    const out = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        for (; ;) {
            const i = next++;
            if (i >= items.length)
                return;
            out[i] = await fn(items[i], i);
        }
    });
    await Promise.all(workers);
    return out;
}

/** The run folders (absolute paths) at most `depth` folders below `folder` (bounded-concurrency breadth-first walk). */
export async function runDirsUnder(folder, depth = DEPTH) {
    const out = [];
    let frontier = [{ dir: folder, left: depth - 1 }];
    while (frontier.length) {
        const nextFrontier = [];
        await mapLimit(frontier, SCAN_CONCURRENCY, async ({ dir, left }) => {
            const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
            const runsDirs = [];
            for (const e of entries) {
                if (!e.isDirectory() || e.isSymbolicLink() || SKIP.has(e.name) || e.name.startsWith('.'))
                    continue;
                if (e.name === 'runs')
                    runsDirs.push(path.join(dir, 'runs'));
                else if (left > 0)
                    nextFrontier.push({ dir: path.join(dir, e.name), left: left - 1 });
            }
            for (const rd of runsDirs) {
                for (const r of await readdir(rd, { withFileTypes: true }).catch(() => []))
                    if (r.isDirectory() && RUN_ID.test(r.name))
                        out.push(path.join(rd, r.name));
            }
        });
        frontier = nextFrontier;
    }
    return out;
}

const statSig = s => (s ? `${s.size}:${s.mtimeMs}` : '-');

/** A run folder read for its questions: { run, records, members, questions } (null when it is no run). */
export async function readRunQuestions(runDir) {
    let run;
    try {
        run = validateRun(JSON.parse(await readFile(path.join(runDir, 'run.json'), 'utf8')));
    }
    catch {
        return null;
    }
    const entries = await readdir(path.join(runDir, 'streams'), { withFileTypes: true }).catch(() => []);
    const chatDirs = entries.filter(e => e.isDirectory() && strandOf(e.name)?.stream === CHAT.id).map(e => e.name).sort();
    const [strands, membersText] = await Promise.all([
        Promise.all(chatDirs.map(async name => {
            const text = await readFile(path.join(runDir, 'streams', name, 'records.jsonl'), 'utf8').catch(() => '');
            const parsed = parseRecords(text);
            return { dir: name, meta: null, records: parsed.records, erased: parsed.erased };
        })),
        readFile(path.join(runDir, 'members.jsonl'), 'utf8').catch(() => null),
    ]);
    const records = mergeStrands(strands)[0]?.records ?? [];
    let members = [];
    if (membersText !== null) {
        try {
            members = parseMembers(membersText).records;
        }
        catch { /* a run nobody joined */ }
    }
    let supervisorOf = () => null;
    try { supervisorOf = supervisorsOf(membershipsOf(members)); }
    catch { /* members that do not fold: no supervisor is known */ }
    return { run, records, members, questions: annotationsOf(records, { supervisorOf }).filter(q => q.expectsAnswer && !q.pin) };
}

/**
 * `here` maps addresses to paths (./here.mjs); `folders()` → the absolute folders whose runs hold questions; `hostId`
 * names this host's strand; `writerAt(runAddress)` → a RunWriter this host holds for the run, or null; `seal` signs
 * the strand (./strands.mjs). `onAsked({ run, address, question })` and `onAnswered(…)` hear what was written here.
 */
export function createQuestions({ here, folders, hostId, writerAt = () => null, seal = null, now = () => Date.now(), onAsked = async () => { }, onAnswered = async () => { } }) {
    // Two-level mtime/size-keyed cache:
    //  - runCache: runDir → { streamsMtimeMs, chatDirs, runSig, membersSig, strandSigs, read }
    //  - strandCache: recordsPath → { sig, parsed }
    // Unchanged run folders never re-read run.json, members.jsonl or records.jsonl; unchanged streams/ dirs skip readdir.
    const runCache = new Map();
    const strandCache = new Map();
    const inFlightRead = new Map();
    const inFlightWalk = new Map();
    const stats = { hits: 0, misses: 0, filesRead: 0 };
    /** Where the runs are: each folder walked at most once a minute (a home holds many folders); a new run there shows within it. */
    const walked = new Map(); // folder → { at, dirs }
    async function walkFolder(f) {
        const w = walked.get(f);
        if (w && now() - w.at <= WALK_MS)
            return w.dirs;
        const pending = inFlightWalk.get(f);
        if (pending)
            return pending;
        const p = (async () => {
            const dirs = await runDirsUnder(f);
            walked.set(f, { at: now(), dirs });
            return dirs;
        })();
        inFlightWalk.set(f, p);
        try {
            return await p;
        }
        finally {
            if (inFlightWalk.get(f) === p)
                inFlightWalk.delete(f);
        }
    }
    async function runDirs() {
        const list = await folders();
        const found = await Promise.all(list.map(f => walkFolder(f)));
        const out = new Set();
        for (const dirs of found)
            for (const d of dirs)
                out.add(d);
        return [...out];
    }
    async function readFresh(runDir) {
        const runJsonPath = path.join(runDir, 'run.json');
        const membersPath = path.join(runDir, 'members.jsonl');
        const streamsDir = path.join(runDir, 'streams');
        const [rStat, mStat, sStat] = await Promise.all([
            stat(runJsonPath).catch(() => null),
            stat(membersPath).catch(() => null),
            stat(streamsDir).catch(() => null),
        ]);
        if (!rStat) {
            runCache.delete(runDir);
            return null;
        }
        const was = runCache.get(runDir);
        const runSig = statSig(rStat);
        const membersSig = statSig(mStat);
        const streamsMtimeMs = sStat ? sStat.mtimeMs : null;
        // Only readdir(streams/) when streams/ is new or its mtime changed (new/removed strand directory).
        let chatDirs;
        if (!sStat)
            chatDirs = [];
        else if (was && was.streamsMtimeMs === streamsMtimeMs)
            chatDirs = was.chatDirs;
        else {
            const entries = await readdir(streamsDir, { withFileTypes: true }).catch(() => []);
            chatDirs = entries.filter(e => e.isDirectory() && strandOf(e.name)?.stream === CHAT.id).map(e => e.name).sort();
        }
        const strandStats = chatDirs.length
            ? await Promise.all(chatDirs.map(name => stat(path.join(streamsDir, name, 'records.jsonl')).catch(() => null)))
            : [];
        const strandSigs = chatDirs.map((name, i) => `${name}:${statSig(strandStats[i])}`).join('|');
        if (was && was.runSig === runSig && was.membersSig === membersSig && was.strandSigs === strandSigs) {
            stats.hits++;
            return was.read;
        }
        stats.misses++;
        let run;
        if (was?.read?.run && was.runSig === runSig)
            run = was.read.run;
        else {
            try {
                stats.filesRead++;
                run = validateRun(JSON.parse(await readFile(runJsonPath, 'utf8')));
            }
            catch {
                runCache.delete(runDir);
                return null;
            }
        }
        let members;
        if (was?.read && was.membersSig === membersSig)
            members = was.read.members;
        else if (!mStat)
            members = [];
        else {
            members = [];
            try {
                stats.filesRead++;
                members = parseMembers(await readFile(membersPath, 'utf8')).records;
            }
            catch { /* a run nobody joined */ }
        }
        const strands = chatDirs.length ? await Promise.all(chatDirs.map(async (name, i) => {
            const recPath = path.join(streamsDir, name, 'records.jsonl');
            const sig = statSig(strandStats[i]);
            const cached = strandCache.get(recPath);
            if (cached && cached.sig === sig)
                return { dir: name, meta: null, records: cached.parsed.records, erased: cached.parsed.erased };
            let text = '';
            if (strandStats[i]) {
                stats.filesRead++;
                text = await readFile(recPath, 'utf8').catch(() => '');
            }
            const parsed = parseRecords(text);
            strandCache.set(recPath, { sig, parsed });
            return { dir: name, meta: null, records: parsed.records, erased: parsed.erased };
        })) : [];
        const records = strands.length ? (mergeStrands(strands)[0]?.records ?? []) : [];
        let supervisorOf = () => null;
        try { supervisorOf = supervisorsOf(membershipsOf(members)); }
        catch { /* members that do not fold: no supervisor is known */ }
        const got = { run, records, members, questions: records.length ? annotationsOf(records, { supervisorOf }).filter(q => q.expectsAnswer && !q.pin) : [] };
        runCache.set(runDir, { streamsMtimeMs, chatDirs, runSig, membersSig, strandSigs, read: got });
        return got;
    }
    function read(runDir) {
        const pending = inFlightRead.get(runDir);
        if (pending)
            return pending;
        const p = readFresh(runDir);
        inFlightRead.set(runDir, p);
        p.finally(() => { if (inFlightRead.get(runDir) === p) inFlightRead.delete(runDir); });
        return p;
    }
    /** A run by its address (`<folder>/runs/<id>`) → { runDir, address, ...read }. */
    async function runAt(address) {
        const a = String(address ?? '').replace(/\/run\.json$/, '');
        if (nameOf(folderOf(a)) !== 'runs' || !RUN_ID.test(nameOf(a)))
            throw refuse(`a run is named by its folder's address (<folder>/runs/<id>), not ${a.slice(0, 160)}`);
        const runDir = here.pathOf(a);
        const got = await readRunQuestions(runDir);
        if (!got)
            throw refuse(`no run ${a}`, 404);
        return { runDir, address: a, ...got };
    }
    /** A question's refs (task, project, file) as addresses: they are relative to the run folder. */
    const resolved = (address, ref) => { if (!ref) return null; try { return resolveRef(`${address}/run.json`, ref); } catch { return ref; } };
    const row = (address, run, q) => ({
        run: address, title: run.title ?? null, kind: run.kind ?? null, agent: run.agent?.route ?? null,
        ...(run.test ? { case: run.test.case ?? null, batch: run.test.batch ?? null } : {}),
        id: q.id, text: q.text, from: q.from, t: q.t, moment: q.moment, at: q.at, options: q.options, meanings: q.meanings,
        assignees: q.assignees, waitsFor: q.waitsFor, task: resolved(address, q.task), project: resolved(address, q.project),
        file: resolved(address, q.file), element: q.element, state: q.state, answer: q.answer, withdrawn: q.withdrawn, reassigned: q.reassigned, forOwner: q.forOwner, replies: q.replies,
    });
    /**
     * The questions of this host's runs: `who` (person:<id> or agent:<id>: only those that wait for it), `state` ('open',
     * else every state), `task` and `project` (addresses: only those about it). → { questions, runs } newest first.
     */
    async function list({ who = null, state = 'open', task = null, project = null } = {}) {
        const dirs = await runDirs();
        const scanned = await mapLimit(dirs, SCAN_CONCURRENCY, runDir => read(runDir).catch(() => null));
        const out = [];
        for (let i = 0; i < dirs.length; i++) {
            const got = scanned[i];
            if (!got?.questions.length)
                continue;
            const address = here.addressOf(dirs[i]);
            for (const q of got.questions) {
                if (state === 'open' && q.state !== 'open')
                    continue;
                if (who && !(state === 'open' ? waitsFor(q, who) : q.waitsFor.length ? q.waitsFor.includes(who) : who.startsWith('person:')))
                    continue;
                const r = row(address, got.run, q);
                if (task && r.task !== task)
                    continue;
                if (project && r.project !== project)
                    continue;
                out.push(r);
            }
        }
        out.sort((a, b) => Date.parse(b.t) - Date.parse(a.t) || a.id.localeCompare(b.id));
        return { questions: out, runs: dirs.length };
    }
    /** One record of the run's conversation, in this host's strand (its writer's, when this host holds the run). */
    async function write(at, record) {
        const writer = await writerAt(at.address);
        if (writer) {
            const out = await writer.note(record);
            runCache.delete(at.runDir);
            return out;
        }
        const p = streamPaths(nameOf(at.address), null, CHAT.id, hostId);
        const root = path.dirname(path.dirname(at.runDir));
        const meta = path.join(root, p.meta);
        await withFileLock(meta, async () => {
            const there = await readFile(meta, 'utf8').then(() => true, () => false);
            if (!there) {
                await mkdir(path.dirname(meta), { recursive: true });
                const t = new Date(now()).toISOString();
                await writeFile(meta, JSON.stringify(openStream(at.run, null, CHAT, t < at.run.started ? at.run.started : t), null, 2) + '\n');
            }
        });
        const out = await appendStrand(path.join(root, p.records), record, { now, seal });
        runCache.delete(at.runDir);
        return out;
    }
    const question = (at, id) => {
        const q = at.questions.find(x => x.id === id);
        if (!q)
            throw refuse(`run ${at.address} has no question ${String(id).slice(0, 40)}`, 404);
        return q;
    };
    return {
        list,
        /** Cache counters for diagnostics and tests: `{ hits, misses, filesRead }`. */
        cacheStats: () => ({ ...stats }),
        /** The questions of one run (every state). */
        async of(run) { const at = await runAt(run); return at.questions.map(q => row(at.address, at.run, q)); },
        /**
         * Ask in a run: `by` asks; `to` names who answers; `task`, `project`, `file` are refs relative to the run folder or
         * addresses. → the question as listed.
         */
        async ask({ run, by, text, options, to, task, project, file, element, at: place, moment }) {
            parseMemberRef(by);
            const at = await runAt(run);
            const t = new Date(now()).toISOString();
            const record = annotationRecord({ id: await annotationId(`${at.address}\n${t}`, String(text ?? '').trim()), from: by, text, t, moment: moment ?? t, options, answer: true, at: place, to, task, project, file, element });
            await write(at, record);
            // A run asked in for the first time is listed at once, not after the next walk.
            if (![...walked.values()].some(w => w.dirs.includes(at.runDir)))
                walked.clear();
            const after = await runAt(at.address);
            const q = question(after, record.annotation.id);
            await onAsked({ run: after.run, address: after.address, question: q });
            return row(after.address, after.run, q);
        },
        /**
         * Answer a question: `option` one of its options, `text` words (or why). An agent's answer is an answer (`answer:
         * true`): it closes the question, and a person can answer over it; it is refused (403), with nothing written, what is a
         * person's to decide (annotations.js agentRefusal). → the question after it.
         */
        async reply({ run, by, id, option, text }) {
            const at = await runAt(run);
            const q = question(at, id);
            const no = agentRefusal(q, by);
            if (no)
                throw refuse(no, 403);
            if (option !== undefined && option !== null && option !== '' && !q.options.includes(option))
                throw refuse(`${option} is not an option of this question (${q.options.join(', ')})`);
            await write(at, replyRecord({ re: q.id, from: by, option: option || undefined, text: text ?? '', t: new Date(now()).toISOString(), answer: true }));
            const after = await runAt(at.address);
            const q2 = question(after, id);
            if (q.state === 'open' && q2.state === 'answered')
                await onAnswered({ run: after.run, address: after.address, question: q2 });
            return row(after.address, after.run, q2);
        },
        /**
         * Give a question to others (`to`; role:owner for the owner's decision), saying why. → the question after it. An
         * agent is refused (403) what is a person's to decide (annotations.js agentRefusal).
         */
        async reassign({ run, by, id, to, text }) {
            const at = await runAt(run);
            const q = question(at, id);
            const given = to === 'owner' ? ['role:owner'] : [to].flat();
            const no = agentRefusal(q, by, { to: given });
            if (no)
                throw refuse(no, 403);
            await write(at, reassignRecord({ re: q.id, from: by, to: given, text, t: new Date(now()).toISOString() }));
            const after = await runAt(at.address);
            const q2 = question(after, id);
            await onAsked({ run: after.run, address: after.address, question: q2 });
            return row(after.address, after.run, q2);
        },
        /** Take a question back: any principal of the run, the withdrawal naming who. → the question after it. */
        async withdraw({ run, by, id, text }) {
            const at = await runAt(run);
            const q = question(at, id);
            await write(at, withdrawRecord({ re: q.id, from: by, text: text ?? '', t: new Date(now()).toISOString() }));
            const after = await runAt(at.address);
            return row(after.address, after.run, question(after, id));
        },
        /** A question of a run as it is now (as listed), or a 404. */
        async get(run, id) { const at = await runAt(run); return row(at.address, at.run, question(at, id)); },
    };
}

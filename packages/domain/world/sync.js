/**
 * Sync (docs/sync.md): the pure rules that let any two replicas of a folder agree. A replica is one copy of a folder at
 * one state provider (a disk, the account's cloud Drive, browser storage, a git repository, another person's copy).
 * Nothing here reads a file, a clock or a network: the caller gives listings and records and gets a plan or a decision.
 *
 * Four rules:
 *   1. A growing file has one writer. A replica that records writes its own stream folder, `<stream>@<replica>`. A
 *      thread's order is a merge of those strands by clock, so no strand is ever rewritten.
 *   2. A file has a version with known ancestors. The side whose version is an ancestor of the other takes the other.
 *   3. Two versions with no such relation settle themselves, and nobody is asked: settings merge key by key, a task file
 *      by its own rule, a text file three ways when the edits do not overlap; otherwise the newer version (`t`, the time
 *      its replica saw it made) is the file, and the other goes to the Trash of each drive. Nothing is lost.
 *   4. An effect runs at one place, the thread's home. Only the home gives the home away.
 *
 * One exception to rule 1, and only one: an ERASURE (§ erasing one record). A person's recorded erase command lets every
 * replica replace that record's line, in its own copy, by a marker that keeps the seq, the clock and the line's digest.
 */
import { sha256, hex, leafHash, isErased, erasedLine } from './seals.js';

/** How many ancestors an entry keeps. A replica further behind than this sees a conflict, never a silent replace. */
export const ANCESTORS = 32;
export const REPLICA = /^[a-z0-9][a-z0-9-]{0,62}$/;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------------- the clock

const HLC = /^(\d{15})-(\d{5})$/;
/** A hybrid logical clock value: milliseconds and a counter, as text that sorts in order. */
export const hlc = (ms, n = 0) => `${String(ms).padStart(15, '0')}-${String(n).padStart(5, '0')}`;
export function hlcParts(value) {
    const m = HLC.exec(value ?? '');
    if (!m)
        throw Error(`not a clock value: ${value}`);
    return [Number(m[1]), Number(m[2])];
}
/**
 * The next clock value at a replica: later than everything it wrote or read (`last`), and not before its wall clock.
 * A wall clock that runs slow or jumps back cannot make a reply sort before its cause.
 */
export function tick(last, wallMs) {
    const wall = Math.max(0, Math.floor(wallMs));
    if (!last)
        return hlc(wall);
    const [ms, n] = hlcParts(last);
    if (wall > ms)
        return hlc(wall);
    return n >= 99999 ? hlc(ms + 1) : hlc(ms, n + 1);
}
/** The later of two clock values (either may be absent): what a replica remembers after it reads a record. */
export const later = (a, b) => (!a ? b ?? null : !b ? a : a > b ? a : b);
/**
 * A record's clock. A replica stamps `hlc` on every record it writes. A line that a device seals itself is kept byte
 * for byte and may carry none: its clock is then its own time `t`, which is all a device that reads nobody has.
 */
export const clockOf = record => (HLC.test(record?.hlc ?? '') ? record.hlc : hlc(Math.max(0, Date.parse(record?.t) || 0)));
/**
 * The random salt a replica puts in each record it writes (`salt`). An erasure's marker keeps the line's digest and
 * nothing else, so a person who can guess a line (a yes, a known phone number, with the time) could confirm the guess
 * from the marker — unless the digest covers bytes only that line held. `docs/integrity.md` § erasing one record.
 */
export const recordSalt = () => hex(globalThis.crypto.getRandomValues(new Uint8Array(8)));
/** True when a record's clock is further ahead of this replica's wall clock than `boundMs`: its writer's clock lies. */
export const clockSuspect = (value, wallMs, boundMs = 24 * 3600 * 1000) => hlcParts(value)[0] - wallMs > boundMs;

// ---------------------------------------------------------------------------------------------------- strands

/** The folder of the stream a replica writes: one writer for each growing file. */
export function strandFolder(stream, replica) {
    if (typeof replica !== 'string' || !REPLICA.test(replica))
        throw Error(`invalid replica id ${replica}`);
    if (!stream || /[@/]/.test(stream))
        throw Error(`invalid stream name ${stream}`);
    return `${stream}@${replica}`;
}
/** The replica that writes a file, from its stream folder (`…/<stream>@<replica>/<file>`), or null. */
export function writerOf(path) {
    const m = /(?:^|\/)[^/@]+@([a-z0-9][a-z0-9-]*)\/[^/]+$/.exec(path);
    return m ? m[1] : null;
}
/** A stream folder's name as its parts: `<stream>@<replica>` → { stream, replica }, or null. */
export function strandOf(name) {
    const m = /^([^@/]+)@([a-z0-9][a-z0-9-]{0,62})$/.exec(name ?? '');
    return m ? { stream: m[1], replica: m[2] } : null;
}
/** A strand's records file (`…/streams/<stream>@<replica>/records.jsonl`) as { run, folder, stream, replica }, or null. */
export function strandFile(path) {
    const m = /^(.*\/)?streams\/(([^@/]+)@([a-z0-9][a-z0-9-]{0,62}))\/records\.jsonl$/.exec(path);
    return m ? { run: (m[1] ?? '').replace(/\/$/, ''), folder: m[2], stream: m[3], replica: m[4] } : null;
}
/**
 * A copy of a strand's records file that a fork left beside it (`…/streams/<stream>@<replica>/records.conflict-<id>.jsonl`,
 * also a copy of that copy) as `strandFile`'s parts, or null. It holds the same records as a strand of the same name, so
 * an erasure reaches it and two copies of it reconcile as one strand does; it is not a strand that a replica writes.
 */
export function strandCopyFile(path) {
    const m = /^(.*\/)?streams\/(([^@/]+)@([a-z0-9][a-z0-9-]{0,62}))\/records(?:\.conflict-[0-9a-f]{12})+\.jsonl$/.exec(path);
    return m ? { run: (m[1] ?? '').replace(/\/$/, ''), folder: m[2], stream: m[3], replica: m[4] } : null;
}
/** A file that only grows while it records (AGENTS.md § files). Every other file is replaced whole. */
export function isGrowing(path) {
    // Only what records may grow (AGENTS.md § files; keepsGrowth, world-authority.js): a stream's records.jsonl, its
    // data.bin and its one media file, and a run's members.jsonl. Any other .jsonl (a repository's corpus, an eval
    // set, a study's results) is a file that is rewritten: two edits of it settle as any file's do (rule 3). As a
    // growing file it forked, and the lower content id kept the path: an older version replaced the newer in the
    // working copies of large multi-repo drives, with the newer beside it as a conflict copy (2026-11-21).
    return /(^|\/)runs\/[a-z0-9][a-z0-9-]*\/members\.jsonl$/.test(path)
        || /(^|\/)streams\/[^/]+\/(records\.jsonl|data\.bin|(video|audio)\.[a-z0-9]+)$/.test(path);
}
/** A fork copy of a growing file (rule 2: two writers of one strand). It declares nothing: no trigger, script or world is
 *  read from it. */
export const isConflictCopy = path => /\.conflict-[0-9a-f]{12}(\.|$)/.test(path.split('/').pop());
/** Where the other version of a forked growing file goes: beside the file, with the same kind. */
export function conflictPath(path, id) {
    const at = path.lastIndexOf('/') + 1, name = path.slice(at), dot = name.indexOf('.', 1);
    const mark = `.conflict-${id.slice(0, 12)}`;
    return path.slice(0, at) + (dot < 0 ? name + mark : name.slice(0, dot) + mark + name.slice(dot));
}
/** The drive's Trash (docs/formats.md § the Trash): `Trash/<when>/<path>`, where the Trash panel lists and restores it. */
export const TRASH_DIR = 'Trash';
/** `2026-09-30T05-40-12Z`: UTC, no colons, so every file system takes it. */
export const trashStamp = now => new Date(now).toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
/**
 * Where a version that two edits replaced is kept: the drive's Trash, in a group named by the round's time and the
 * version's content id (`Trash/<when> <8 hex>/<path in the drive>`). Both replicas of a pair name it alike, so where a
 * pair carries the Trash too the two copies are one version, and two different versions never meet at one name.
 */
export const keptPath = (path, id, now) => `${TRASH_DIR}/${trashStamp(now)} ${id.slice(0, 8)}/${path}`;
/**
 * Which of two concurrent versions is the newer: the larger `t` (when its replica saw it made), then the larger
 * content id, so every pair chooses alike. → 'a' | 'b'.
 */
export const newerOf = (x, y) => ((x.t ?? 0) !== (y.t ?? 0) ? ((x.t ?? 0) > (y.t ?? 0) ? 'a' : 'b') : x.id > y.id ? 'a' : 'b');
/** Files that never leave their replica: the host's own store of connection secrets (`~/.commandagi/.secrets/`,
 *  `.profile`). Nothing else is held back by its name: an environment file (`.env*`) and a key file (`.keys/…`) are
 *  ordinary files of the Drive, pushed and pulled like any other (owner, 2026-11-13). The Drive keeps environment
 *  files private to their account as secret files (`isSecretFile`). */
export const neverSynced = path => path.split('/').some(part => part === '.secrets' || part === '.profile');
/** An environment file: `.env` or `.env.<anything>`. */
export const isEnvFile = path => /^\.env(\..+)?$/.test(path.split('/').pop() ?? '');
/**
 * The names of files that are secret by rule wherever they are (docs/sync.md § secret files): environment files, a
 * program's private file (`*.local.json`), a Worker's local variables (`.dev.vars`), a `secrets` folder and a private
 * key (`*.p8`). A pair may declare more (`secret`); the cloud keeps such a file marked.
 */
export const SECRET_FILES = Object.freeze(['.env', '.env.*', '*.local.json', '.dev.vars', 'secrets', '*.p8']);
/** Whether a path is secret by the rule, or by one of a pair's own patterns (`patternTest`). */
export const isSecretFile = (path, extra = []) => [...SECRET_FILES, ...extra].some(p => patternTest(p)(path));
/** The ignore file (docs/sync.md § the ignore file): what a local copy of a Drive folder does not pull or push. */
export const IGNORE_FILE = '.commandagiignore';
/**
 * What every local copy leaves out before an ignore file says anything (docs/sync.md § the ignore file): what a build
 * or a tool makes again, an editor's and a coding agent's state, and the list of an account's private repositories.
 * Names only (no `/`), so `patternTest` reads each one the same way. An ignore file's `!<name>` takes one away. `.git`
 * is not in this list: no copy ever carries it. No secret file is: `.env` syncs like any file.
 */
export const IGNORE_DEFAULTS = Object.freeze(['node_modules', '.pnpm-store', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', 'dist', 'build', '.next', '.nuxt', '.turbo', '.parcel-cache', '.cache', '.vercel', '.open-next', '.wrangler', '.pio', 'target', '.gradle', 'coverage', 'test-results', '.claude', '.idea', '.vscode', '*.pyc', '*.tsbuildinfo', '*.swp', '*.log', '.DS_Store', 'repositories.csv']);
const globPart = part => new RegExp(`^${part.split('*').map(x => x.split('?').map(y => y.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('[^/]')).join('[^/]*')}$`);
/**
 * A pattern as a test of a path. A pattern with no `/` is a name: it matches a path when one of its names matches (a
 * folder of that name and everything under it, or a file). A pattern with a `/` is a path from the folder's top, and
 * matches it and everything under it. `*` stands for any part of one name.
 */
export function patternTest(pattern) {
    const clean = pattern.replace(/^\/+|\/+$/g, '');
    if (!clean.includes('/')) {
        const re = globPart(clean);
        return path => path.split('/').some(part => re.test(part));
    }
    const parts = clean.split('/').map(globPart);
    return path => {
        const names = path.split('/');
        return names.length >= parts.length && parts.every((re, i) => re.test(names[i]));
    };
}
/**
 * The rules of one ignore file, in its order, each `{ negate, test }` with `test(path, isDir)` saying whether the rule
 * names a path (relative to the tree's top). The syntax is `.gitignore`'s: a blank line and a `#` line say nothing;
 * `!` takes a path back; a trailing `/` names a folder only; a pattern with a `/` elsewhere is a path from `folder`
 * (the ignore file's folder, relative to the top; '' at the top) and one without is a name at any depth under it; `*`
 * is any part of one name, `?` one character, `**` any run of names. A rule names a folder's whole content.
 */
export function ignoreRules(text, folder = '') {
    const under = folder ? folder.split('/') : [];
    const rules = [];
    for (const raw of text.split('\n')) {
        const line = raw.replace(/\r$/, '').replace(/(?<!\\)\s+$/, '');
        if (!line || line.startsWith('#'))
            continue;
        const negate = line.startsWith('!'), body = (negate ? line.slice(1) : line).replace(/^\\(?=[#!])/, '');
        const dirOnly = body.endsWith('/'), trimmed = body.replace(/\/+$/, '');
        const anchored = trimmed.includes('/');
        const res = trimmed.replace(/^\/+/, '').split('/').map(p => (p === '**' ? null : globPart(p)));
        // → the index after the last name the pattern matched from `names[i]`, or -1.
        const deep = res.includes(null);
        const matchFrom = (names, i) => {
            if (!deep) {
                if (i + res.length > names.length)
                    return -1;
                for (let r = 0; r < res.length; r++)
                    if (!res[r].test(names[i + r]))
                        return -1;
                return i + res.length;
            }
            const go = (ri, ni) => {
                if (ri === res.length)
                    return ni;
                if (res[ri] === null) {
                    for (let k = ni; k <= names.length; k++) {
                        const end = go(ri + 1, k);
                        if (end !== -1)
                            return end;
                    }
                    return -1;
                }
                return ni < names.length && res[ri].test(names[ni]) ? go(ri + 1, ni + 1) : -1;
            };
            return go(0, i);
        };
        // `names`: the path split at `/`, when the caller has it (treeHolds splits each path once for all its rules).
        const test = (path, isDir = false, names = path.split('/')) => {
            if (under.length) {
                if (names.length <= under.length)
                    return false;
                for (let i = 0; i < under.length; i++)
                    if (names[i] !== under[i])
                        return false;
            }
            const last = anchored ? under.length : names.length - 1;
            for (let i = under.length; i <= last; i++) {
                const end = matchFrom(names, i);
                // The match ends at a folder of the path (a name follows it), or at its last name.
                if (end !== -1 && (end < names.length || !dirOnly || isDir))
                    return true;
            }
            return false;
        };
        rules.push({ negate, test });
    }
    return rules;
}
/**
 * What a working tree's pair holds (docs/sync.md § a working tree, § the ignore file): every file, dot files and
 * ignored files too, but no `.part` file, nothing in or named `.git` (a working tree's history moves only by git), no
 * connection secret of the host (`.secrets`, `.profile`), and nothing the ignore rules name: the defaults
 * (`IGNORE_DEFAULTS`), then each ignore file's rules in the order its folder is met, the last matching rule winning.
 * Environment files and key files are held like any file; the Drive keeps environment files marked secret.
 * `holds.add(folder, text)` adds an ignore file's rules as a walk or a listing meets it (`holds.file` is its name,
 * `holds.loaded(path)` whether that file's rules are in). A round makes its own `holds`, so no rule outlives it.
 * `holds(path, isDir)`: `isDir` lets a folder-only rule (`dist/`) name a folder a walk is about to enter.
 */
export function treeHolds({ rules = [] } = {}) {
    const all = [...ignoreRules(IGNORE_DEFAULTS.join('\n')), ...rules], loaded = new Set(), texts = [];
    // A round asks about each path several times (its walk, its journal's scope, its plan): each answer is kept until
    // the rules change. 2026-11-24: the host's rounds asked about 190,000 paths three times each, at 27 µs an answer,
    // and that was a third of the host's CPU.
    const known = new Map();
    const holds = (path, isDir = false) => {
        const key = isDir ? `/${path}` : path;
        let answer = known.get(key);
        if (answer === undefined) {
            known.set(key, answer = decide(path, isDir));
        }
        return answer;
    };
    const decide = (path, isDir) => {
        if (path.endsWith('.part'))
            return false;
        const names = path.split('/');
        for (const part of names)
            if (part === '.git' || part === '.secrets' || part === '.profile')
                return false;
        // The last rule that names the path decides.
        for (let i = all.length - 1; i >= 0; i--)
            if (all[i].test(path, isDir, names))
                return all[i].negate;
        return true;
    };
    holds.file = IGNORE_FILE;
    holds.loaded = path => loaded.has(path);
    /** What the rules are: a listing kept under other rules does not answer for these. */
    holds.key = () => texts.join('\0');
    holds.add = (folder, text) => {
        const at = folder ? `${folder}/${IGNORE_FILE}` : IGNORE_FILE;
        if (loaded.has(at))
            return false;
        loaded.add(at);
        texts.push(at, text);
        all.push(...ignoreRules(text, folder));
        known.clear();
        return true;
    };
    return holds;
}
/**
 * Whether a folder's replica can hold a path: no dot file, no dot folder and no `.part` file, except a folder's level of
 * settings. Each store's walk lists only these and the plan moves only these: a path one side's walk cannot see would
 * read as a removal there, and a path like `.git/config` would be written into the host's own machinery.
 */
export const replicaHolds = path => !path.endsWith('.part') && path.split('/').every((part, i, all) => !part.startsWith('.') || (part === '.commandagi' && i === all.length - 2 && all[i + 1] === 'settings.json'));

/** An event's identity: its strand and its place in it. A ref, not a global id. */
export const eventRef = (replica, seq) => `${replica}#${seq}`;
/** What is wrong with one strand: every record needs the next seq and a later clock than the one before it. */
export function strandProblems(replica, records) {
    const problems = [];
    let seq = 0, clock = null;
    for (const r of records) {
        if (r.seq !== seq + 1)
            problems.push({ ref: eventRef(replica, r.seq), message: `seq ${r.seq} does not follow ${seq}` });
        if (isErased(r)) {
            seq = Math.max(seq, r.seq);
            clock = later(clock, HLC.test(r.hlc ?? '') ? r.hlc : null);
            continue;
        }
        if (!HLC.test(r.hlc ?? ''))
            problems.push({ ref: eventRef(replica, r.seq), message: 'no clock value (hlc)' });
        else if (clock && r.hlc <= clock)
            problems.push({ ref: eventRef(replica, r.seq), message: `clock ${r.hlc} is not later than ${clock}` });
        seq = Math.max(seq, r.seq ?? 0);
        clock = later(clock, HLC.test(r.hlc ?? '') ? r.hlc : null);
    }
    return problems;
}
/** True when `longer` is `shorter` with more lines after it: the only way a strand may change. */
export const extendsStrand = (shorter, longer) => longer.length >= shorter.length && longer.startsWith(shorter) && (shorter === '' || shorter.endsWith('\n'));
/**
 * A thread's order: every strand's records, by clock, then replica, then seq. `strands` is { <replica>: records[] }.
 * Any replica that holds the same strands computes the same order. A strand that arrives late lands where its clocks
 * say, so the order of what a reader already saw does not change; the late records appear between them.
 */
export function threadOrder(strands) {
    const out = [];
    for (const replica of Object.keys(strands))
        for (const record of strands[replica])
            out.push({ ref: eventRef(replica, record.seq), replica, seq: record.seq, hlc: clockOf(record), record });
    return out.sort((a, b) => cmp(a.hlc, b.hlc) || cmp(a.replica, b.replica) || a.seq - b.seq);
}
/** The latest clock value in what a replica holds: `tick` starts from it. */
export const latestClock = strands => Object.values(strands).reduce((m, records) => records.reduce((x, r) => later(x, HLC.test(r.hlc ?? '') ? r.hlc : null), m), null);
/**
 * A run's stream folders as the streams a reader shows: every strand of one stream merged into one order. `strands` is
 * [{ dir: '<stream>@<replica>', meta (stream.json or null), records, erased? }] (records parsed, oldest first).
 * → [{ stream, meta, records, order, erased, strands }], by stream name:
 *   records   the records of every strand in the thread's order (the same objects)
 *   order     the same with each record's identity: [{ ref, replica, seq, hlc, record }]
 *   erased    the markers of erased records: [{ ref, replica, seq, hlc? }]
 *   meta      the one strand's stream.json; of several, the earliest start, an end only when every strand ended, and
 *             every strand's spans in time order
 *   strands   what was given, by replica
 */
export function mergeStrands(strands) {
    const by = new Map();
    for (const s of strands) {
        const at = strandOf(s.dir);
        if (!at)
            throw Error(`not a stream folder (<stream>@<replica>): ${s.dir}`);
        if (!by.has(at.stream))
            by.set(at.stream, []);
        by.get(at.stream).push({ ...s, replica: at.replica });
    }
    return [...by.keys()].sort().map(stream => {
        const parts = by.get(stream).sort((a, b) => cmp(a.replica, b.replica));
        const order = threadOrder(Object.fromEntries(parts.map(p => [p.replica, p.records ?? []])));
        const erased = parts.flatMap(p => (p.erased ?? []).map(e => ({ ref: eventRef(p.replica, e.seq), replica: p.replica, ...e })));
        const metas = parts.map(p => p.meta).filter(Boolean);
        let meta = metas[0] ?? null;
        if (metas.length > 1) {
            const started = metas.map(m => m.started).sort()[0], open = metas.some(m => m.ended === undefined);
            const spans = metas.flatMap(m => m.spans ?? [{ started: m.started, ...(m.ended ? { ended: m.ended } : {}) }]).sort((a, b) => cmp(a.started, b.started));
            const { ended: _ended, spans: _spans, ...rest } = metas.find(m => m.started === started);
            meta = { ...rest, ...(open ? {} : { ended: metas.map(m => m.ended).sort().at(-1) }), spans };
        }
        return { stream, meta, records: order.map(e => e.record), order, erased, strands: parts };
    });
}

// ---------------------------------------------------------------------------------------------------- erasing one record

/**
 * The run's own stream of erase commands: `streams/erasures@<replica>/`. An erasure is an act, so it is recorded
 * before any byte changes, with the person who did it and why, in the strand of the replica that took the command.
 */
export const ERASURES = Object.freeze({ id: 'erasures', dir: 'in', medium: 'records', format: 'erasures' });
const ERASER = /^(person|agent):[A-Za-z0-9][A-Za-z0-9._@:+-]{0,127}$/;
/**
 * The erase command for one record: `of` names it by its strand folder and its seq (a ref, not a global id). A named
 * principal erases (`by: person:<id>` or `agent:<id>`; owner decision 2026-10-31: people are not privileged over
 * agents): an erasure destroys evidence, so the record names who did it. `why` is a short reason and must not repeat
 * what is erased. A record of an erasures stream is never erased, so the act stays on the record.
 */
export function eraseCommand({ stream, seq, by, why, t }) {
    const at = strandOf(stream);
    if (!at || !Number.isInteger(seq) || seq < 1)
        throw Error('an erasure names a record: { stream: <stream>@<replica>, seq }');
    if (at.stream === ERASURES.id)
        throw Error('an erase command is never erased: the act stays on the record');
    if (!ERASER.test(by ?? ''))
        throw Error(`an erasure names who erased (person:<id> or agent:<id>), not ${by}`);
    if (typeof why !== 'string' || !why.trim() || why.length > 300)
        throw Error('an erasure says why, in at most 300 characters');
    return { ...(t ? { t } : {}), src: 'operator', kind: 'command', verb: 'erase', of: { stream, seq }, by, why };
}
/** The status of a request `eraseCommand` refused, the same at every door: 403 no named eraser, 409 never erased, else 400. */
export const eraseRefusalStatus = message => /names who erased/.test(message) ? 403 : /never erased/.test(message) ? 409 : 400;
/**
 * What a record says, whichever strand holds it: its line without what its strand gave it (`seq`, `hlc`, `salt`). One
 * thing recorded into two runs (a thread's and a recording's) has this one text and two seqs.
 */
export const recordContent = ({ seq: _seq, hlc: _hlc, salt: _salt, ...said }) => JSON.stringify(said);
/**
 * What a run's erase commands allow: { <strand folder>: Set<seq> }. `records` are the records of every `erasures@…`
 * strand the replica holds. A command that names no eraser, or no record, allows nothing and is reported.
 */
export function erasuresOf(records) {
    const allowed = {}, problems = [];
    for (const r of records) {
        if (r?.kind !== 'command' || r.verb !== 'erase')
            continue;
        try {
            eraseCommand({ stream: r.of?.stream, seq: r.of?.seq, by: r.by, why: r.why });
        }
        catch (e) {
            problems.push({ seq: r.seq, message: e.message });
            continue;
        }
        (allowed[r.of.stream] ??= new Set()).add(r.of.seq);
    }
    return { allowed, problems };
}
const STRUCTURAL = new Set(['open', 'handoff', 'accept', 'seize', 'intent']);
/**
 * Whether a record may be erased. An erasure removes content. It never removes what the effect rule reads: a home
 * event, an intent, a command that names its intent (`for`) and an outcome (`of`). Those hold refs and no content, and
 * without them an effect could run twice. A seal holds no content either, and a marker is already erased.
 */
export const erasable = r => !!r && typeof r === 'object' && !isErased(r) && r.kind !== 'seal' && r.for === undefined && r.of === undefined && !(r.kind === 'event' && STRUCTURAL.has(r.event));
const strandLines = text => { const out = text.split('\n'); return out.at(-1) === '' ? out.slice(0, -1) : null; };
const parsed = line => { try {
    return JSON.parse(line);
}
catch {
    return null;
} };
/**
 * A strand's text with the records of `seqs` erased: each of their lines replaced, in place, by its marker. The only
 * way an earlier byte of a strand ever changes. → { text, erased: [seq], refused: [seq] } (erased: the lines this call
 * replaced; refused: records that are never erased, see `erasable`).
 */
export async function eraseIn(text, seqs) {
    const lines = strandLines(text), erased = [], refused = [];
    if (!lines)
        throw Error('a strand ends with a whole line');
    for (let i = 0; i < lines.length; i++) {
        const r = parsed(lines[i]);
        if (!r || !seqs.has(r.seq) || isErased(r))
            continue;
        if (!erasable(r)) {
            refused.push(r.seq);
            continue;
        }
        lines[i] = await erasedLine(lines[i]);
        erased.push(r.seq);
    }
    return { text: lines.length ? lines.join('\n') + '\n' : '', erased, refused };
}
/** The most lines one request at the account door makes markers: each opens a read there. */
export const MARKS_MAX = 64;
/**
 * How `next`, which is `held` with lines replaced by their markers and then any growth, is sent to a door that makes
 * the markers itself (`PATCH`, `docs/sync.md` § the right to erase). → { steps, growth }: each step names at most
 * {@link MARKS_MAX} lines as { at, size } in bytes, no newline counted, of the text before it, and `text` is the strand
 * after it; `growth` is what follows the last held line.
 */
export function markSteps(held, next) {
    const lines = strandLines(held), now = next.split('\n');
    if (!lines)
        throw Error('a strand ends with a whole line');
    const encoder = new TextEncoder(), changed = lines.flatMap((line, i) => (line === now[i] ? [] : [i])), steps = [];
    for (let n = 0; n < changed.length; n += MARKS_MAX) {
        const batch = new Set(changed.slice(n, n + MARKS_MAX)), named = [];
        let at = 0;
        lines.forEach((line, i) => {
            const size = encoder.encode(line).byteLength;
            if (batch.has(i))
                named.push({ at, size });
            at += size + 1;
        });
        for (const i of batch)
            lines[i] = now[i];
        steps.push({ lines: named, text: lines.join('\n') + '\n' });
    }
    return { steps, growth: now.slice(lines.length).join('\n') };
}
/** Whether two lines are one record: the same bytes, or a marker and the line whose digest it kept. */
async function sameRecord(x, y) {
    if (x === y)
        return true;
    const a = parsed(x), b = parsed(y), ea = isErased(a), eb = isErased(b);
    if (ea === eb || !a || !b || a.seq !== b.seq)
        return false;
    return (ea ? a.erased : b.erased) === hex(await leafHash(ea ? y : x));
}
/** Whether two texts are one strand, line for line, where an erased marker stands for the line it replaced. */
export const sameStrand = async (a, b) => await extendsErased(a, b) && await extendsErased(b, a);
/** True when `longer` is `shorter` with more lines after it, where an erased marker stands for the line it replaced. */
export async function extendsErased(shorter, longer) {
    const a = strandLines(shorter), b = strandLines(longer);
    if (!a || !b || b.length < a.length)
        return false;
    for (let i = 0; i < a.length; i++)
        if (!await sameRecord(a[i], b[i]))
            return false;
    return true;
}
/**
 * Two copies of one strand as each must stand after a round. `allowed` is { a: Set<seq>, b: Set<seq> }: the records of
 * this strand that an erase command HELD AT THAT SIDE names. The rules:
 *   - line by line the two copies are one record (the same bytes, or a marker and the line it replaced); else a fork;
 *   - the copy with fewer lines takes the other's later lines (the only growth there is);
 *   - a side that holds the command holds the marker afterwards, whatever it held. A side that does not hold the
 *     command keeps its line until the command reaches it: a replica never holds a marker without its command;
 *   - a marker never becomes a record again. A marker that no command at either side names stays where it is, the
 *     other side keeps its line, and the answer says so (`unrecorded`): an erasure nobody recorded is not passed on.
 * → { fork: true } | { a, b (each side's text, or null when it does not change), erased: { a: [seq], b: [seq] },
 *     unrecorded: [seq], lines: { a, b } (how many lines each side held) }
 */
export async function reconcileStrand(a, b, allowed = { a: new Set(), b: new Set() }) {
    const x = strandLines(a), y = strandLines(b);
    if (!x || !y)
        return { fork: true };
    const n = Math.min(x.length, y.length), out = { a: [], b: [] }, erased = { a: [], b: [] }, unrecorded = [];
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        let la = x[i] ?? y[i], lb = y[i] ?? x[i];
        if (i < n && !await sameRecord(la, lb))
            return { fork: true };
        const ra = parsed(la), rb = parsed(lb), seq = ra?.seq;
        if (isErased(ra) !== isErased(rb)) {
            const holdsLine = isErased(ra) ? 'b' : 'a';
            if (allowed[holdsLine].has(seq)) {
                erased[holdsLine].push(seq);
                la = lb = isErased(ra) ? la : lb;
            }
            else if (!allowed.a.has(seq) && !allowed.b.has(seq))
                unrecorded.push(seq);
        }
        else if (erasable(ra)) {
            const marker = allowed.a.has(seq) || allowed.b.has(seq) ? await erasedLine(la) : null;
            if (allowed.a.has(seq)) {
                la = marker;
                erased.a.push(seq);
            }
            if (allowed.b.has(seq)) {
                lb = marker;
                erased.b.push(seq);
            }
        }
        out.a.push(la);
        out.b.push(lb);
    }
    const text = lines => (lines.length ? lines.join('\n') + '\n' : '');
    const ta = text(out.a), tb = text(out.b);
    return { a: ta === a ? null : ta, b: tb === b ? null : tb, erased, unrecorded, lines: { a: x.length, b: y.length } };
}

// ---------------------------------------------------------------------------------------------------- versions

/**
 * A version's id: the content's id and the versions it came from. Two replicas that hold the same bytes with no
 * history compute the same version. `id` is the SHA-256 of the bytes (the `version` every file source already uses),
 * or null for "absent".
 */
export async function versionId(parents, id) {
    return hex(await sha256(`commandagi.version\n${[...parents].sort().join(',')}\n${id ?? 'absent'}`)).slice(0, 32);
}
const keep = anc => {
    const seen = new Set();
    return anc.filter(p => !seen.has(p[0]) && seen.add(p[0])).slice(0, ANCESTORS);
};
/**
 * What a replica's journal says about one path after a look at the file. `entry` is what the journal held (or
 * undefined); `seen` is the file now, `{ id, size, mtime?, t? }`, or null when it is absent. The answer names the change:
 *   same | made | edited | removed | restored
 * `restored` means the file went back to one of its own ancestors: a growing file got shorter, or a file's time moved
 * back. That is a backup put back, not an edit, so the replica is behind and takes what its peers hold.
 * An entry not yet shown in a listing (`open`) is replaced in place, so ancestry counts what a peer could have seen.
 */
export async function observe(entry, seen, { growing = false } = {}) {
    if (!seen) {
        if (!entry || entry.id === null)
            return { entry, change: 'same' };
        const anc = keep([[entry.ver, entry.id], ...entry.anc]);
        return { entry: { id: null, size: 0, ver: await versionId([entry.ver], null), anc, open: true }, change: 'removed' };
    }
    // `t`: when this replica saw the version made (the file's time, or the provider's), which `newerOf` compares.
    const time = seen.mtime === undefined ? {} : { mtime: seen.mtime }, when = seen.t ?? seen.mtime, made = Number.isFinite(when) ? { t: Math.floor(when) } : {};
    if (!entry)
        return { entry: { id: seen.id, size: seen.size, ver: await versionId([], seen.id), anc: [], ...made, ...time, open: true }, change: 'made' };
    // The same bytes have the size the file has: a journal that kept another size for them would cut every copy short.
    if (entry.id === seen.id)
        return { entry: { ...entry, ...(seen.size === undefined ? {} : { size: seen.size }), ...time }, change: 'same' };
    const back = entry.anc.findIndex(p => p[1] === seen.id);
    const shrank = growing && entry.id !== null && seen.size < entry.size;
    const older = seen.mtime !== undefined && entry.mtime !== undefined && seen.mtime < entry.mtime;
    if (back >= 0 && (shrank || older))
        return { entry: { id: seen.id, size: seen.size, ver: entry.anc[back][0], anc: entry.anc.slice(back + 1), ...time }, change: 'restored' };
    const parent = entry.open ? entry.anc[0] : [entry.ver, entry.id];
    const anc = entry.open ? entry.anc : keep([parent, ...entry.anc]);
    return { entry: { id: seen.id, size: seen.size, ver: await versionId(parent ? [parent[0]] : [], seen.id), anc, ...made, ...time, open: true }, change: 'edited' };
}
/** An entry as a listing shows it: once a peer may have seen a version, the next edit is a new version. */
export const shown = entry => {
    if (!entry?.open)
        return entry;
    const { open, ...rest } = entry;
    return rest;
};
/**
 * How entry x stands to entry y (either may be undefined: nothing known at that replica):
 *   same | behind (y is newer) | ahead (x is newer) | join (same bytes, two histories) | concurrent
 * A side with no history (a checkout, a copy, a journal that was lost) that holds bytes in the other's history is that
 * older version. Its file's time says nothing: a checkout writes every file now.
 */
export function relate(x, y) {
    if (!x && !y)
        return 'same';
    if (!x)
        return 'behind';
    if (!y)
        return 'ahead';
    if (x.ver === y.ver)
        return 'same';
    if (y.anc.some(p => p[0] === x.ver))
        return 'behind';
    if (x.anc.some(p => p[0] === y.ver))
        return 'ahead';
    if (x.id === y.id)
        return 'join';
    if (x.id !== null && !x.anc.length && y.anc.some(p => p[1] === x.id))
        return 'behind';
    if (y.id !== null && !y.anc.length && x.anc.some(p => p[1] === y.id))
        return 'ahead';
    return 'concurrent';
}
/** Two histories of the same bytes become one: the lower version, with both ancestries. */
export function joined(x, y) {
    const [low, high] = x.ver < y.ver ? [x, y] : [y, x];
    return { id: low.id, size: low.size, ver: low.ver, anc: keep([...low.anc, [high.ver, high.id], ...high.anc].filter(p => p[0] !== low.ver)), ...(low.t === undefined ? {} : { t: low.t }) };
}
/** The entry of a settled file (merged, or the newer of two): a version with both sides as parents, as new as either. */
export async function mergedEntry(x, y, id, size) {
    const t = Math.max(x.t ?? 0, y.t ?? 0);
    return { id, size, ver: await versionId([x.ver, y.ver], id), anc: keep([[x.ver, x.id], [y.ver, y.id], ...x.anc, ...y.anc]), ...(t ? { t } : {}) };
}
/**
 * The common ancestors of two concurrent versions, newest of x's first, as content ids: the bytes a three-way merge
 * starts from (`base`), when a replica still holds them.
 */
export const commonAncestors = (x, y) => {
    const theirs = new Set(y.anc.map(p => p[0]));
    return [...new Set(x.anc.filter(p => theirs.has(p[0]) && p[1] !== null).map(p => p[1]))];
};

// ---------------------------------------------------------------------------------------------------- the plan

const other = side => (side === 'a' ? 'b' : 'a');
const BEHIND_OWN = 'this replica\'s own strand is longer at its peer: it was put back from a backup';
/**
 * The plan for one pair of replicas: a pure function of their two listings. `a` and `b` are { <path>: entry } (an
 * entry with `id: null` is a removal that the replica remembers). `ids` names the two replicas, so the plan can say
 * when a replica's own strand is longer elsewhere (the replica was put back from a backup). `scope(path)` limits the
 * pair to part of the folder. Each action is one step that the transfer does through the replica interface:
 *
 *   copy     { path, from, expect }            write the whole file at the other side, if it still holds `expect`
 *   grow     { path, from, size }              append the bytes after `size`, once the prefix is checked;
 *                                              not a prefix: a fork. A growing file is never replaced
 *   remove   { path, at, expect }              remove the file at one side
 *   note     { path, a?, b? }                  only the journals change (same bytes, or a removal both sides know)
 *   merge    { path, newer }                   settings: merge key by key; a key with two values takes the newer's
 *   settle   { path, newer }                   a task file: the newer status by `updatedAt` with the claims merged
 *                                              (settleTasks), else as `resolve`
 *   resolve  { path, newer }                   any other file: three ways from a common ancestor a replica still holds
 *                                              when the edits do not overlap; else the newer version is the file
 *   (`newer` is the side whose version is newer, `newerOf`. A version that a settled file replaced whole goes to the
 *   Trash of both drives before anything replaces it.)
 *   fork     { path, keep, copy }              a growing file with two writers: save the other version as `copy` on
 *                                              both sides, then make both sides hold the kept one at `path`
 * `holds` is what both sides can hold (`replicaHolds`): a seed's repository and Drive hold dot files, and name their own.
 * Only the host's connection secrets (`neverSynced`) are left out of every plan.
 */
export function planSync(a, b, { ids = {}, scope = () => true, holds = replicaHolds } = {}) {
    const actions = [], problems = [];
    // Erase commands move first: a replica takes the command before any round gives it the marker the command allows.
    // Skip paths whose versions already match before filtering or sorting (a 223k-file pair with 0 changes allocates
    // no Set, no giant key arrays, and runs zero regexes or sorts).
    const first = p => (strandFile(p)?.stream === ERASURES.id ? 0 : 1);
    const paths = [];
    for (const p in a) {
        const x = a[p], y = b[p];
        if (x && y && x.ver === y.ver)
            continue;
        if (scope(p) && holds(p) && !neverSynced(p))
            paths.push(p);
    }
    for (const p in b) {
        if (p in a)
            continue;
        if (scope(p) && holds(p) && !neverSynced(p))
            paths.push(p);
    }
    if (paths.length > 1)
        paths.sort((p, q) => first(p) - first(q) || cmp(p, q));
    // An erase command outlives a folder put back from a copy: while a side still holds any file of the run, the
    // absence of the run's `erasures@…` strand there is never a removal to spread. The side takes the strand back.
    const holdsRun = (side, run) => {
        const prefix = run + '/';
        for (const p in side)
            if (p.startsWith(prefix) && side[p].id !== null)
                return true;
        return false;
    };
    for (const path of paths) {
        const x = a[path], y = b[path], rel = relate(x, y), growing = isGrowing(path);
        if (rel === 'same')
            continue;
        // Only a strand has a writer that a shorter copy at that writer accuses. A conflict copy of one (or any file)
        // has none: an erasure shortens it, and that is not a folder put back from a backup.
        const own = strandFile(path) ? writerOf(path) : null;
        const commands = strandFile(path)?.stream === ERASURES.id ? strandFile(path).run : null;
        if (commands !== null && x && y && (x.id === null) !== (y.id === null) && holdsRun(x.id === null ? a : b, commands)) {
            const from = x.id === null ? 'b' : 'a';
            actions.push({ do: 'copy', path, from, expect: null, entry: from === 'a' ? x : y });
            continue;
        }
        if (rel === 'join') {
            // A side with no history takes the other's, and the side that has one is not written: a first round over
            // thousands of identical files changes nothing in the Drive.
            const entry = joined(x, y);
            actions.push(!x.anc.length ? { do: 'note', path, a: y } : !y.anc.length ? { do: 'note', path, b: x } : { do: 'note', path, a: entry, b: entry });
            continue;
        }
        if (rel === 'behind' || rel === 'ahead') {
            const from = rel === 'behind' ? 'b' : 'a', to = other(from), src = from === 'a' ? x : y, dst = from === 'a' ? y : x;
            if (src.id === null || src.id === dst?.id)
                actions.push(src.id === null && dst && dst.id !== null ? { do: 'remove', path, at: to, expect: dst.id, entry: src } : { do: 'note', path, [to]: src });
            else if (growing && dst && dst.id !== null) {
                actions.push({ do: 'grow', path, from, size: dst.size, entry: src });
                if (src.size > dst.size && own && own === ids[to])
                    problems.push({ path, replica: ids[to], message: BEHIND_OWN });
            }
            else
                actions.push({ do: 'copy', path, from, expect: dst?.id ?? null, entry: src });
            continue;
        }
        // Concurrent. A removal against an edit: the edit stays.
        if (x.id === null || y.id === null) {
            const from = x.id === null ? 'b' : 'a';
            actions.push({ do: 'copy', path, from, expect: null, entry: from === 'a' ? x : y });
            continue;
        }
        if (growing && x.size !== y.size) {
            const from = x.size > y.size ? 'a' : 'b', to = other(from);
            actions.push({ do: 'grow', path, from, size: Math.min(x.size, y.size), entry: from === 'a' ? x : y });
            if (own && own === ids[to])
                problems.push({ path, replica: ids[to], message: BEHIND_OWN });
            continue;
        }
        if (growing) {
            // A strand's records fork (the lower content id keeps the path, so every pair chooses alike); any other
            // growing file settles to the newer version, the other in the Trash.
            actions.push(strandFile(path) || strandCopyFile(path) ? forkOf(path, x, y) : forkOf(path, x, y, newerOf(x, y)));
            continue;
        }
        actions.push({ do: /(^|\/)settings\.json$/.test(path) ? 'merge' : isTaskFile(path) ? 'settle' : 'resolve', path, newer: newerOf(x, y) });
    }
    return { actions, problems };
}
/** Two writers of one growing file (rule 2): the lower content id keeps the path, or `keepSide` when a side cannot give it up; the other is kept beside it. */
export function forkOf(path, x, y, keepSide = x.id < y.id ? 'a' : 'b') {
    const lost = keepSide === 'a' ? y : x;
    return { do: 'fork', path, keep: keepSide, copy: conflictPath(path, lost.id), entry: keepSide === 'a' ? x : y, lost };
}
/** A task document (`docs/formats.md` § code as the source of truth: tasks and projects in code). The SDK writes it in
 *  the file's language: `<task …>` in a `.task.tsx` or a `.task.jsx`, `task(…)` with keyword arguments in a `.task.py`,
 *  and the builder chain `task(…).updated_at(…)` in a `.task.rs`. */
export const isTaskFile = path => /\.task\.(?:tsx|jsx|py|rs)$/.test(path);
/** The `<task …>` element of a task file as { start, close, tag }: `tag` is the whole opening tag, `close` where its `/>`
 *  or `>` begins. A `>` inside a quoted value is part of the value. Null when the file holds no such element. */
function taskTag(text) {
    const start = text.search(/<task\b/);
    if (start < 0)
        return null;
    let quote = null;
    for (let i = start + '<task'.length; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            if (c === '\\')
                i++;
            else if (c === quote)
                quote = null;
            continue;
        }
        if (c === '"' || c === "'") {
            quote = c;
            continue;
        }
        if (c === '>')
            return { start, close: text[i - 1] === '/' ? i - 1 : i, tag: text.slice(start, i + 1) };
    }
    return null;
}
/** A task's attribute value (`name="…"`, `name='…'` or `name={…}`), trimmed, or null. */
function taskAttr(tag, name) {
    const m = new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)'|\\{([\\s\\S]*?)\\})(?=[\\s/>])`).exec(tag);
    return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null;
}
/** A task's list attribute (`assignees={["user:ada"]}`) as strings, or null when it is not one. */
function taskList(tag, name) {
    const raw = taskAttr(tag, name), m = raw === null ? null : /^\[([\s\S]*)\]$/.exec(raw);
    if (!m)
        return null;
    try {
        const value = JSON.parse(`[${m[1]}]`);
        return Array.isArray(value) && value.every(x => typeof x === 'string') ? value : null;
    }
    catch {
        return null;
    }
}
/** The `assignees={[…]}` attribute of a task tag and where it is: a value of quoted strings only. */
const ASSIGNEES = /assignees=\{\s*\[(?:\s*"(?:[^"\\]|\\.)*"\s*,?)*\s*\]\s*\}/;
/** The index of the quote that closes the string literal that starts at `at`, or -1. A Python triple-quoted string is
 *  one literal. */
function stringClose(text, at, lang) {
    const q = text[at], triple = lang === 'py' && text.startsWith(q.repeat(3), at);
    if (triple) {
        const end = text.indexOf(q.repeat(3), at + 3);
        return end < 0 ? -1 : end + 2;
    }
    for (let i = at + 1; i < text.length; i++) {
        if (text[i] === '\\') {
            i++;
            continue;
        }
        if (text[i] === q)
            return i;
    }
    return -1;
}
/** Where a comment of `lang` ('py' or 'rs') that starts at `at` ends, or -1. */
function commentEnd(text, at, lang) {
    if (lang === 'py' && text[at] === '#')
        return text.indexOf('\n', at);
    if (lang === 'rs' && text[at] === '/') {
        if (text[at + 1] === '/')
            return text.indexOf('\n', at);
        if (text[at + 1] === '*') {
            const end = text.indexOf('*/', at + 2);
            return end < 0 ? -1 : end + 1;
        }
    }
    return -1;
}
/** The index of the bracket that closes the one at `at`, reading the strings and comments of `lang`, or -1. Each
 *  bracket closes its own kind, so a call of a call is inside the first. */
function bracketEnd(text, at, lang) {
    const closes = { '(': ')', '[': ']', '{': '}' }, stack = [];
    for (let i = at; i < text.length; i++) {
        const c = text[i];
        if (c === '"' || c === "'") {
            i = stringClose(text, i, lang);
            if (i < 0)
                return -1;
            continue;
        }
        const end = commentEnd(text, i, lang);
        if (end >= 0) {
            i = end;
            continue;
        }
        if (closes[c])
            stack.push(closes[c]);
        else if (c === ')' || c === ']' || c === '}') {
            if (stack.pop() !== c)
                return -1;
            if (!stack.length)
                return i;
        }
    }
    return -1;
}
/** The arguments of the bracket that opens at `open` and closes at `close`, as { start, end, name, valueStart,
 *  valueEnd }: the argument's span, and for a keyword argument its name and the span of its value. A comma inside a
 *  string, a nested bracket or a comment is part of the argument. */
function argSpans(text, open, close, lang) {
    const out = [];
    let depth = 0, start = open + 1;
    const push = end => {
        let s = start, e = end;
        while (s < e && /\s/.test(text[s])) s++;
        while (e > s && /\s/.test(text[e - 1])) e--;
        if (s === e)
            return;
        const m = /^([A-Za-z_]\w*)\s*=/.exec(text.slice(s, e));
        out.push(m
            ? { start: s, end: e, name: m[1], valueStart: s + m[0].length, valueEnd: e }
            : { start: s, end: e, name: null, valueStart: s, valueEnd: e });
    };
    for (let i = open + 1; i < close; i++) {
        const c = text[i];
        if (c === '"' || c === "'") {
            i = stringClose(text, i, lang);
            if (i < 0)
                return null;
            continue;
        }
        const end = commentEnd(text, i, lang);
        if (end >= 0) {
            i = end;
            continue;
        }
        if (c === '(' || c === '[' || c === '{')
            depth++;
        else if (c === ')' || c === ']' || c === '}')
            depth--;
        else if (c === ',' && depth === 0) {
            push(i);
            start = i + 1;
        }
    }
    push(close);
    return out;
}
/** A string literal that is the whole of `text` from `start` to `end` as its value, or null when it is not one. */
function literalString(text, start, end) {
    const s = text.slice(start, end).trim(), m = /^"([^"\\]*)"$/.exec(s) ?? /^'([^'\\]*)'$/.exec(s);
    return m ? m[1] : null;
}
/** A list of string literals that is the whole of `text` from `start` to `end` as its values, or null when it is not
 *  one (a computed list, or an element that is not a literal). */
function literalList(text, start, end) {
    const s = text.slice(start, end).trim();
    if (!/^\[[\s\S]*\]$/.test(s))
        return null;
    const inner = s.slice(1, -1), parts = [];
    let at = 0, quote = null;
    for (let i = 0; i < inner.length; i++) {
        const c = inner[i];
        if (quote) {
            if (c === '\\')
                i++;
            else if (c === quote)
                quote = null;
            continue;
        }
        if (c === '"' || c === "'")
            quote = c;
        else if (c === ',') {
            parts.push(inner.slice(at, i));
            at = i + 1;
        }
    }
    parts.push(inner.slice(at));
    const out = [];
    for (const part of parts.filter(p => p.trim() !== '')) {
        const v = literalString(part, 0, part.length);
        if (v === null)
            return null;
        out.push(v);
    }
    return out;
}
/**
 * A task document's declaration, read from whichever of the SDK's four forms its text holds, as
 *
 *   id, updatedAt     the literal values of the declaration (null when absent or not a literal)
 *   claims            the literal assignees list (null when the declaration names none)
 *   unreadable        the declaration names claims this reader cannot read (a computed value)
 *   withClaims(list)  the text with its claims set to `list`, or null when it cannot be written there
 *
 * Null when the text holds no task declaration this reader knows. A computed value is never guessed at.
 */
function taskDecl(text) {
    return tsxDecl(text) ?? pyDecl(text) ?? rsDecl(text);
}
function tsxDecl(text) {
    const tag = taskTag(text);
    if (!tag)
        return null;
    const claims = taskList(tag.tag, 'assignees');
    return {
        id: taskAttr(tag.tag, 'id'), updatedAt: taskAttr(tag.tag, 'updatedAt'),
        claims, unreadable: taskAttr(tag.tag, 'assignees') !== null && claims === null,
        withClaims(list) {
            const value = `assignees={[${list.map(c => JSON.stringify(c)).join(', ')}]}`;
            if (taskAttr(tag.tag, 'assignees') === null)
                return text.slice(0, tag.close) + (/\s$/.test(text.slice(0, tag.close)) ? '' : ' ') + value + text.slice(tag.close);
            const m = ASSIGNEES.exec(tag.tag);
            return m ? text.slice(0, tag.start + m.index) + value + text.slice(tag.start + m.index + m[0].length) : null;
        },
    };
}
function pyDecl(text) {
    const m = /(^|[^\w.])task\s*\(/.exec(text);
    if (!m)
        return null;
    const open = text.indexOf('(', m.index + m[1].length), close = bracketEnd(text, open, 'py');
    if (close < 0)
        return null;
    const args = argSpans(text, open, close, 'py');
    if (!args)
        return null;
    const kw = name => args.find(a => a.name === name) ?? null, updated = kw('updated_at');
    // The Python form names the clock `updated_at`: a `task(…)` call without it is not a task document.
    if (!updated)
        return null;
    const claimsArg = kw('assignees'), claims = claimsArg ? literalList(text, claimsArg.valueStart, claimsArg.valueEnd) : null;
    return {
        id: kw('id') ? literalString(text, kw('id').valueStart, kw('id').valueEnd) : null,
        updatedAt: literalString(text, updated.valueStart, updated.valueEnd),
        claims, unreadable: !!claimsArg && claims === null,
        withClaims(list) {
            const value = `[${list.map(c => JSON.stringify(c)).join(', ')}]`;
            if (claimsArg)
                return text.slice(0, claimsArg.valueStart) + value + text.slice(claimsArg.valueEnd);
            // A declaration that names no claims takes them as one more keyword argument, after the last one.
            const last = args.at(-1), rest = text.slice(last.end, close), commaAt = rest.indexOf(',');
            if (commaAt >= 0) {
                const at = last.end + commaAt + 1;
                return text.slice(0, at) + ` assignees=${value},` + text.slice(at);
            }
            return text.slice(0, last.end) + `, assignees=${value}` + text.slice(last.end);
        },
    };
}
function rsDecl(text) {
    const m = /(^|[^\w.])task\s*\(/.exec(text);
    if (!m)
        return null;
    const open = text.indexOf('(', m.index + m[1].length), close = bracketEnd(text, open, 'rs');
    if (close < 0)
        return null;
    // The builder chain after the call: `.name(argument)` one after another, each with its own bracket.
    const calls = [];
    for (let at = close + 1; at < text.length;) {
        while (at < text.length && /\s/.test(text[at])) at++;
        const name = /^\.([A-Za-z_]\w*)\s*\(/.exec(text.slice(at));
        if (!name)
            break;
        const callOpen = at + name[0].length - 1, callClose = bracketEnd(text, callOpen, 'rs');
        if (callClose < 0)
            break;
        calls.push({ name: name[1], open: callOpen, close: callClose });
        at = callClose + 1;
    }
    const call = name => calls.find(c => c.name === name) ?? null, first = c => argSpans(text, c.open, c.close, 'rs')?.[0] ?? null;
    const updated = call('updated_at'), idCall = call('id'), claimsCall = call('assignees');
    // The Rust form names the clock `.updated_at(…)`: the chain without it is not a task document.
    if (!updated || !first(updated))
        return null;
    const claimsArg = claimsCall ? first(claimsCall) : null, claims = claimsArg ? literalList(text, claimsArg.start, claimsArg.end) : null;
    const chainEnd = (calls.at(-1) ?? { close }).close + 1;
    return {
        id: idCall && first(idCall) ? literalString(text, first(idCall).start, first(idCall).end) : null,
        updatedAt: literalString(text, first(updated).start, first(updated).end),
        claims, unreadable: !!claimsCall && claims === null,
        withClaims(list) {
            const value = `[${list.map(c => JSON.stringify(c)).join(', ')}]`;
            if (claimsCall)
                return text.slice(0, claimsArg.start) + value + text.slice(claimsArg.end);
            // A chain that names no claims takes them as one more builder call, on its own line as the chain is.
            const last = calls.at(-1), lineStart = text.lastIndexOf('\n', last.open) + 1;
            const indent = /^[ \t]*/.exec(text.slice(lineStart, last.open))?.[0] ?? '';
            return text.slice(0, chainEnd) + `\n${indent}.assignees(${value})` + text.slice(chainEnd);
        },
    };
}
/**
 * TWO EDITS OF ONE TASK FILE, SETTLED BY THE TASK FORMAT'S OWN RULE, or null when the rule cannot order them. A task
 * file is the one document that is written by many replicas on purpose: members on several hosts claim the same task
 * (its status, its assignees, its `updatedAt`), so its claims must merge, not only the newer text stand.
 *
 * The rule (the format's own clock and the format's own meaning):
 *   - the newer `updatedAt` is the edit that stands: its status, its fields and its text are the file;
 *   - the claims merge: the assignees of both versions are the file's assignees, so a member whose claim lost the
 *     clock is still listed as working it;
 *   - with no `updatedAt` on either side, or the same one on both, nothing orders the two: null, and the transfer
 *     settles them as any other document (`resolve`: three ways, else the newer version and the other in the Trash);
 *   - two declarations that name different task ids are not two edits of one task: null too.
 * A clock or a claim that is not a literal value (a computed one) is not guessed at: null.
 * The answer is the same whichever side is passed first, so both replicas write the same bytes.
 */
export function settleTasks(a, b) {
    if (a === b)
        return a;
    const da = taskDecl(a), db = taskDecl(b);
    if (!da || !db)
        return null;
    if (da.id !== null && db.id !== null && da.id !== db.id)
        return null;
    if (da.unreadable || db.unreadable)
        return null;
    const at = Date.parse(da.updatedAt ?? ''), bt = Date.parse(db.updatedAt ?? '');
    if (!Number.isFinite(at) || !Number.isFinite(bt) || at === bt)
        return null;
    const [newer, dn, other] = at > bt ? [a, da, db] : [b, db, da];
    const claims = [...new Set([...(other.claims ?? []), ...(dn.claims ?? [])])].sort();
    const had = dn.claims;
    // Every claim is already the newer file's own: its bytes are the file.
    if (had && had.length === claims.length && claims.every(c => had.includes(c)))
        return newer;
    if (!had && !claims.length)
        return newer;
    return dn.withClaims(claims);
}

/**
 * Two edits of one JSON object (a settings file) as one. A key that one side lacks is kept: without the common ancestor,
 * a removed key and an added key look the same, so nothing is dropped. A key with two different values takes the value
 * of `prefer` ('a' | 'b', the newer side); with no `prefer` the answer is null.
 */
export function mergeKeys(a, b, { prefer = null } = {}) {
    const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    const merge = (x, y) => {
        if (!plain(x) || !plain(y))
            return JSON.stringify(x) === JSON.stringify(y) ? [x] : prefer ? [prefer === 'a' ? x : y] : null;
        const out = {};
        for (const key of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) {
            const got = !(key in x) ? [y[key]] : !(key in y) ? [x[key]] : merge(x[key], y[key]);
            if (!got)
                return null;
            out[key] = got[0];
        }
        return [out];
    };
    return plain(a) && plain(b) ? merge(a, b)?.[0] ?? null : null;
}

// ---------------------------------------------------------------------------------------------------- effects

/**
 * Where each class of effect runs. `home`: the thread's home. `link`: the host that holds the unit's link (a physical
 * command has one wire). `host`: the host the intent names (a thread member's task turn runs where its CLI is; the
 * claim in the task file decides who works the task). `cloud`: authority and money have one writer, the cloud platform.
 */
export const EFFECT_PLACE = { model: 'home', member: 'host', trigger: 'home', message: 'home', code: 'home', device: 'link', money: 'cloud', authority: 'cloud' };
/**
 * A thread's home, from its ordered records (`threadOrder`). Home events are `kind: 'event'` records:
 *   open              the first one makes its writer the home
 *   handoff { to }    only from the home; after it nobody is home until `to` accepts
 *   accept            from the replica a handoff named
 *   seize             a person's act when the home is lost; records that effects before it are unknown
 * There is no lease and no timeout: a home that stops answering stays the home until a person seizes it. So two
 * replicas never both believe they are the home, except after a seize or after a backup is put back.
 */
export function homeOf(order) {
    let home = null, pending = null, opened = false, seized = null;
    const problems = [];
    order.forEach((e, index) => {
        const r = e.record;
        if (r.kind !== 'event')
            return;
        if (r.event === 'open') {
            if (!opened)
                [home, opened] = [e.replica, true];
            else
                problems.push({ ref: e.ref, message: 'the thread was opened twice; the first open holds' });
        }
        else if (r.event === 'handoff') {
            if (e.replica === home)
                [home, pending] = [null, { from: e.replica, to: r.to, ref: e.ref }];
            else
                problems.push({ ref: e.ref, message: 'a handoff from a replica that is not the home' });
        }
        else if (r.event === 'accept') {
            if (pending?.to === e.replica)
                [home, pending] = [e.replica, null];
            else
                problems.push({ ref: e.ref, message: 'an accept with no handoff to this replica' });
        }
        else if (r.event === 'seize') {
            seized = { index, from: home ?? pending?.from ?? null, by: e.replica, ref: e.ref };
            [home, pending] = [e.replica, null];
        }
    });
    return { home, pending, seized, problems };
}
/**
 * May this replica run the effect that an intent asks for? An intent is a record `{ kind: 'event', event: 'intent',
 * effect: <class>, unit? }`; the run is a `command` record `{ for: <the intent's ref> }` written before the effect is
 * sent, and its outcome is a record `{ of: <the command's ref> }`. The answer:
 *   run        this replica is the place and nothing shows the effect was started
 *   done       a command and its outcome are recorded
 *   unknown    a command with no outcome, or an intent from before a seize: it may have run; nothing resends it
 *   elsewhere  another replica is the place (`at`), or nobody is yet
 * `ctx` is { self, cloud = 'cloud', links = { <unit>: <replica> } }.
 */
export function effectDecision(order, ctx, ref) {
    const at = order.findIndex(e => e.ref === ref), intent = order[at]?.record;
    if (!intent || intent.event !== 'intent')
        return { decision: 'elsewhere', why: 'no such intent here' };
    const command = order.find(e => e.record.kind === 'command' && e.record.for === ref);
    if (command)
        return order.some(e => e.record.of === command.ref) ? { decision: 'done', by: command.replica } : { decision: 'unknown', by: command.replica, why: 'sent with no outcome recorded' };
    const place = EFFECT_PLACE[intent.effect];
    if (!place)
        return { decision: 'elsewhere', why: `unknown effect class ${intent.effect}` };
    const state = homeOf(order);
    const where = place === 'cloud' ? ctx.cloud ?? 'cloud' : place === 'link' ? ctx.links?.[intent.unit] ?? null : place === 'host' ? intent.host ?? null : state.home;
    if (where !== ctx.self)
        return { decision: 'elsewhere', at: where };
    if (place === 'home' && state.seized && at < state.seized.index && state.seized.from !== ctx.self)
        return { decision: 'unknown', by: state.seized.from, why: 'asked before the home was seized' };
    return { decision: 'run' };
}
/**
 * When a firing of a trigger that fires every `everyMs` was due, for a firing at `atMs`: the start of its slot of the
 * epoch's grid (a multiple of the period), as an ISO time. Every replica names one firing the same way, so a firing
 * that ran at one replica is the same intent at another after a handoff, and is not run again.
 */
export function firingDue(everyMs, atMs) {
    if (!(Number.isFinite(everyMs) && everyMs > 0) || !Number.isFinite(atMs))
        throw Error('a firing\'s period and time are numbers of milliseconds');
    return new Date(Math.floor(atMs / everyMs) * everyMs).toISOString();
}
/** The run folder a trigger's firing opens: the same name at every replica, so a firing made twice is one thread. */
export function firingName(label, dueIso) {
    const slug = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    const due = new Date(dueIso);
    if (!slug || Number.isNaN(due.getTime()))
        throw Error('a firing needs a label and the time it was due');
    return `thread-${slug}-${due.toISOString().slice(0, 16).replace(/[-:]/g, '').toLowerCase()}`;
}

// ---------------------------------------------------------------------------------------------------- the records of the home

/**
 * A thread's own stream of home events, intents, commands and outcomes: `streams/effects@<replica>/`. One stream, so
 * `homeOf` and `effectDecision` read them in one order; not the conversation, so a thread that fires every minute does
 * not fill what people read.
 */
export const EFFECTS = Object.freeze({ id: 'effects', dir: 'duplex', medium: 'records', format: 'effects' });
/** The events that move a thread's home (`homeOf`). They are records of the thread's `effects` stream. */
export const HOME_EVENTS = ['open', 'handoff', 'accept', 'seize'];
/**
 * One home event, as a record of a replica's conversation strand: `open` (the replica that opened the thread), `handoff
 * { to }` (the home gives itself to replica `to`), `accept` (the replica a handoff named takes it), `seize { by }` (a
 * person takes the home for the replica that writes it, when the home is lost; `by` is person:<id>).
 */
export function homeEvent(event, { to, by, why } = {}) {
    if (!HOME_EVENTS.includes(event))
        throw Error(`a home event is one of ${HOME_EVENTS.join(', ')}`);
    if (event === 'handoff' && !(typeof to === 'string' && REPLICA.test(to)))
        throw Error('a handoff names the replica it goes to');
    if (event === 'seize' && !/^person:[A-Za-z0-9][A-Za-z0-9._@:+-]{0,127}$/.test(by ?? ''))
        throw Error('only a person seizes a home (by: person:<id>)');
    return { src: 'operator', kind: 'event', event, ...(event === 'handoff' ? { to } : {}), ...(by ? { by } : {}), ...(why ? { why: String(why).slice(0, 300) } : {}) };
}
/**
 * An intent: a replica wants an effect of class `effect` (EFFECT_PLACE). `unit` names the unit a device effect is for.
 * `what` says which effect it is, for a person and for a replica that looks for one it already asked (a trigger's
 * firing: `{ trigger, due }`).
 */
export function intentRecord(effect, { unit, ...what } = {}) {
    if (!EFFECT_PLACE[effect])
        throw Error(`unknown effect class ${effect}`);
    return { src: 'operator', kind: 'event', event: 'intent', effect, ...(unit ? { unit } : {}), ...what };
}
/** The command that runs an intent (`for`: the intent's ref), recorded before the effect is sent, with its principal. */
export const commandRecord = (forRef, { by, ...fields } = {}) => ({ src: 'operator', kind: 'command', for: forRef, ...(by ? { by } : {}), ...fields });
/** What became of a command (`of`: the command's ref): `ok`, or not, with why. It never claims more than was seen. */
export const outcomeRecord = (ofRef, { ok, detail } = {}) => ({ src: 'operator', kind: 'event', event: 'outcome', of: ofRef, ok: !!ok, ...(detail ? { detail: String(detail).slice(0, 500) } : {}) });
/**
 * The intent already asked for this effect, if any: an intent of the same class whose `what` fields are the same. A
 * replica looks before it writes one, so a firing that reaches it twice is one intent.
 */
export function intentFor(order, effect, what) {
    const keys = Object.keys(what);
    return order.find(e => e.record.kind === 'event' && e.record.event === 'intent' && e.record.effect === effect && keys.every(k => JSON.stringify(e.record[k]) === JSON.stringify(what[k]))) ?? null;
}
/** The intents that no command names yet: what the places that run them have still to decide. */
export const openIntents = order => order.filter(e => e.record.kind === 'event' && e.record.event === 'intent' && !order.some(c => c.record.kind === 'command' && c.record.for === e.ref));

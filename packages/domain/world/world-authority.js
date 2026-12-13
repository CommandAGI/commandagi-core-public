/**
 * WORLD UNITS ARE AUTHORITY (docs/devices.md § standing grants: what an agent may change in a world).
 *
 * A grant names a world and, optionally, its units (no `units` = every unit), and a thread's grant covers its whole
 * world. So the units of a physical world and the definitions they name are authority: an agent that adds a unit,
 * points a granted uid at another device, or at another release or calibration, widens what its own grant reaches or
 * changes what a command means; one that edits a definition so a channel no longer offers a safing verb takes away the
 * stop that every grant keeps; one that loosens a channel's bounds (a verb added, a limit widened, a minimum interval
 * shortened, a joint's range widened, a coupled limit weakened) widens what the driver's admission gate lets through; one
 * that adds a channel gives the unit something new to command. A principal that holds a files grant over them, a
 * person or an agent alike, makes those changes (owner decision 2026-10-31: a person is not privileged over an agent);
 * a credential that names no principal does not: the api worker's Drive doors hold a program's token to this rule
 * (http/world-authority.ts). Pure: documents in, a verdict out (null, or the sentence that refuses).
 *
 * A world or a definition is judged by what its code declares, so a file it imports by a relative path is authority as
 * it is: each door compiles the importer before and after the change and asks the same rule (`importsOf`).
 */
import { channelVerbs } from './drivers.js';
import { resolveRef } from './addresses.js';
import { validateRun, validateRecord, KINDS_BY_DIR } from './streams.js';
import { mayAppend } from './worlds.js';
import { memberOf, validateMember } from './runs.js';
import { realWorld } from './catalogs.js';

/** uid → the unit, for a world read with readWorld (or a world document); empty unless the world is physical. */
const physicalUnits = w => new Map(realWorld(w) ? (w.units ?? []).map(u => [u.uid, u]) : []);
/** The address a unit's ref names (readWorld resolves `device`, `release`, `calibration` to `<ref>Address`). */
const refOf = (u, key) => u?.[`${key}Address`] ?? u?.[key] ?? null;

/**
 * An agent's change of the world at `path` from `before` to `after` (each a world read with readWorld, or null: no
 * file, or a file that does not read). Refused when the units of a physical world change: a uid added or removed (a
 * kind changed to or from physical counts), or a uid's device, release or calibration ref naming another file; or when
 * one of its interlocks is removed or changed.
 */
export function worldUnitsRefusal(path, before, after) {
    const a = physicalUnits(before), b = physicalUnits(after);
    const added = [...b.keys()].filter(u => !a.has(u)), removed = [...a.keys()].filter(u => !b.has(u));
    const kept = [...b.keys()].filter(u => a.has(u));
    const moved = key => kept.filter(u => refOf(a.get(u), key) !== refOf(b.get(u), key));
    const repointed = moved('device'), released = moved('release'), calibrated = moved('calibration'), interlocks = [];
    if (realWorld(before))
        interlocksLoosening(before.interlocks, after?.interlocks, interlocks);
    const what = [
        added.length ? `add ${added.join(', ')}` : '',
        interlocks.length ? `loosen its interlocks (${interlocks.join(', ')})` : '',
        removed.length ? `remove ${removed.join(', ')}` : '',
        repointed.length ? `point ${repointed.join(', ')} at another device` : '',
        released.length ? `point the release of ${released.join(', ')} at another file` : '',
        calibrated.length ? `point the calibration of ${calibrated.join(', ')} at another file` : '',
    ].filter(Boolean).join(', ');
    if (!what)
        return null;
    return `${path} is a physical world: this change would ${what}. Its units, the devices they name, the release and calibration each was built and zeroed by, and its interlocks are authority (a grant covers them), so a person or an agent changes them with their own credential, never a program's token`;
}

/** channel id → the safing verbs it offers (safing.js through drivers.js channelVerbs). */
const safingVerbs = def => new Map((def?.channels ?? []).map(c => [c.id, channelVerbs(c).filter(v => v.safing).map(v => v.verb)]));

/** A limit key whose number is a floor: a smaller one lets more through. Every other number is a cap. */
const FLOOR = /^(min|above|lower|floor)$|^min[A-Z_]|_min$/;
const isPair = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);

/**
 * The places where the bound `b` lets through more than `a` (pushed to `out` as `at` paths). A number is a cap (a
 * floor when its key says so); a [min, max] pair a range; a list of strings a set of what is allowed; an object its
 * keys. A bound removed loosens; a bound added tightens. Any other change (a string, a boolean, a list of a different
 * length) is not judged tighter, so it counts as loosening.
 */
function loosened(a, b, key, at, out) {
    if (a === undefined)
        return;
    if (b === undefined)
        return void out.push(`${at} removed`);
    if (typeof a === 'number') {
        if (typeof b !== 'number' || (FLOOR.test(key) ? b < a : b > a))
            out.push(at);
        return;
    }
    if (Array.isArray(a)) {
        if (!Array.isArray(b))
            return void out.push(at);
        if (isPair(a)) {
            if (!isPair(b) || b[0] < a[0] || b[1] > a[1])
                out.push(at);
            return;
        }
        if (a.every(x => typeof x === 'string')) {
            if (b.some(x => !a.includes(x)))
                out.push(at);
            return;
        }
        if (a.length !== b.length)
            return void out.push(at);
        a.forEach((x, i) => loosened(x, b[i], key, `${at}[${i}]`, out));
        return;
    }
    if (a && typeof a === 'object') {
        if (!b || typeof b !== 'object' || Array.isArray(b))
            return void out.push(at);
        for (const k of Object.keys(a))
            loosened(a[k], b[k], k, `${at}.${k}`, out);
        return;
    }
    if (a !== b)
        out.push(at);
}

/**
 * The places where a joint map (`[{ name, id, min, max, home, semantics }]`, docs/devices.md § servo-bus) lets through
 * more: a joint added or removed, its range wider, its servo id or any other field changed. `home` is a pose inside the
 * range, not a bound.
 */
function jointsLoosening(before, after, out) {
    if (!Array.isArray(before))
        return;
    if (!Array.isArray(after))
        return void out.push('joints removed');
    const next = new Map(after.map(j => [j?.name, j])), had = new Set(before.map(j => j?.name));
    for (const j of before) {
        const k = next.get(j?.name), at = `joints.${j?.name}`;
        if (!k) {
            out.push(`${at} removed`);
            continue;
        }
        if (!(k.min >= j.min))
            out.push(`${at}.min`);
        if (!(k.max <= j.max))
            out.push(`${at}.max`);
        for (const key of new Set([...Object.keys(j), ...Object.keys(k)]))
            if (!['name', 'min', 'max', 'home'].includes(key) && JSON.stringify(j[key]) !== JSON.stringify(k[key]))
                out.push(`${at}.${key}`);
    }
    out.push(...after.filter(j => !had.has(j?.name)).map(j => `joints.${j?.name} added`));
}

/** Whether a term of a coupled rule keeps at least the region `a` keeps: its sum unchanged, its bound no nearer. */
const termHolds = (a, b) => !!b && JSON.stringify(a.joints) === JSON.stringify(b.joints) && (a.below === undefined ? b.below === undefined : b.below >= a.below) && (a.above === undefined ? b.above === undefined : b.above <= a.above);

/**
 * The rules of a `coupled` list that forbid less (docs/formats.md § coupled limits). A rule forbids the region where
 * every term holds, so a rule removed, a term added or a bound moved in shrinks it. A rule added forbids more.
 */
function coupledLoosening(before, after, out) {
    if (!Array.isArray(before))
        return;
    const next = new Map((Array.isArray(after) ? after : []).map(r => [r?.name, r]));
    for (const rule of before) {
        const k = next.get(rule?.name), at = `coupled.${rule?.name}`;
        if (!k)
            out.push(`${at} removed`);
        else if (!Array.isArray(k.forbid) || k.forbid.length !== rule.forbid?.length || !rule.forbid.every((t, i) => termHolds(t, k.forbid[i])))
            out.push(at);
    }
}

/**
 * The places where a channel's declared `bounds` (declared-bounds.js) let through more: a bound removed, its `min`
 * lower, its `max` higher, its `maxRate` or `maxSpeed` higher or removed. `why` is not a bound.
 */
function boundsLoosening(before, after, out) {
    if (!Array.isArray(before))
        return;
    const next = new Map((Array.isArray(after) ? after : []).map(b => [b?.field, b]));
    for (const b of before) {
        const k = next.get(b?.field), at = `bounds.${b?.field}`;
        if (!k) {
            out.push(`${at} removed`);
            continue;
        }
        if (b.min !== undefined && !(k.min >= b.min))
            out.push(`${at}.min`);
        for (const cap of ['max', 'maxRate', 'maxSpeed'])
            if (b[cap] !== undefined && !(k[cap] <= b[cap]))
                out.push(`${at}.${cap}`);
    }
}

/**
 * The interlocks (declared-bounds.js) that `after` guards less by: one removed, or changed in any way (an interlock is
 * not judged tighter, so any change counts). One added guards more.
 */
function interlocksLoosening(before, after, out) {
    if (!Array.isArray(before))
        return;
    const next = new Map((Array.isArray(after) ? after : []).map(il => [il?.name, il]));
    for (const il of before) {
        const k = next.get(il?.name);
        if (!k)
            out.push(`interlocks.${il?.name} removed`);
        else if (JSON.stringify(k) !== JSON.stringify(il))
            out.push(`interlocks.${il?.name}`);
    }
}

/**
 * The bounds of one channel that `after` loosens from `before` (the driver's admission gate: docs/devices.md § the
 * admission gate): a verb it offers that it did not (its `verbs` list grown or gone, or a format whose driver offers
 * more), a `limits` entry widened or removed, `minIntervalMs` shortened or removed, its joint map, coupled limits or
 * declared `bounds` made wider.
 */
export function channelLoosening(before, after) {
    const out = [], id = before.id;
    const had = new Set(channelVerbs(before).map(v => v.verb));
    const gained = channelVerbs(after).map(v => v.verb).filter(v => !had.has(v));
    if (gained.length)
        out.push(`${id}: verbs ${gained.join(', ')} added`);
    else if (Array.isArray(before.verbs) && (!Array.isArray(after.verbs) || after.verbs.some(v => !before.verbs.includes(v))))
        out.push(`${id}: verbs ${Array.isArray(after.verbs) ? after.verbs.filter(v => !before.verbs.includes(v)).join(', ') + ' added' : 'no longer listed (every verb)'}`);
    if (Number.isFinite(before.minIntervalMs) && !(after.minIntervalMs >= before.minIntervalMs))
        out.push(`${id}: minIntervalMs ${Number.isFinite(after.minIntervalMs) ? `${before.minIntervalMs} → ${after.minIntervalMs}` : 'removed'}`);
    const wider = [];
    loosened(before.limits, after.limits, 'limits', 'limits', wider);
    jointsLoosening(before.joints, after.joints, wider);
    coupledLoosening(before.coupled, after.coupled, wider);
    boundsLoosening(before.bounds, after.bounds, wider);
    out.push(...wider.map(w => `${id}: ${w}`));
    return out;
}

/**
 * An agent's change of the definition at `path` from `before` to `after` (definition documents, or null), when a
 * physical world names it. Refused when a channel would stop offering a safing verb it offers now (the channel removed,
 * or its format changed to one whose driver has no such verb), when a channel it keeps loosens its bounds
 * (channelLoosening), when the unit's coupled limits across its buses forbid less, an interlock is removed or
 * changed, or its support table is removed or changed, when it adds a channel, or when the
 * file goes or stops being a definition. A bound made tighter passes. A definition that was not there adds every
 * channel it declares: the path a unit names is authority before the file is.
 */
export function definitionRefusal(path, before, after) {
    const a = safingVerbs(before), b = safingVerbs(after), lost = [];
    for (const [id, verbs] of a)
        for (const v of verbs)
            if (!(b.get(id) ?? []).includes(v))
                lost.push(`${id}: ${v}`);
    const next = new Map((after?.channels ?? []).map(c => [c.id, c]));
    const looser = (before?.channels ?? []).filter(c => next.has(c.id)).flatMap(c => channelLoosening(c, next.get(c.id)));
    const unit = [];
    coupledLoosening(before?.coupled, after?.coupled, unit);
    interlocksLoosening(before?.interlocks, after?.interlocks, unit);
    // The support table (declared-bounds.js) is not judged tighter or looser: any change of it counts, as an interlock's.
    if (before?.support !== undefined && JSON.stringify(before.support) !== JSON.stringify(after?.support))
        unit.push(after?.support === undefined ? 'support removed' : 'support');
    const had = new Set((before?.channels ?? []).map(c => c.id));
    const added = [...next.keys()].filter(id => !had.has(id));
    const what = [
        before && !after ? 'remove it' : '',
        lost.length ? `take away its safing verbs (${lost.join(', ')})` : '',
        looser.length || unit.length ? `loosen its channels' bounds (${[...looser, ...unit].join('; ')})` : '',
        added.length ? `add channels (${added.join(', ')})` : '',
    ].filter(Boolean).join(' and ');
    if (!what)
        return null;
    return `${path} is the definition of a unit of a physical world: this change would ${what}. Safing is always allowed on a unit, the bounds are what its driver admits and its channels are what a grant reaches, so a person or an agent changes them with their own credential, never a program's token`;
}

/**
 * Whether one of `worlds` (each read with readWorld) is physical and has a unit whose device ref names the definition
 * at `address`: by a path from the world's folder or by an absolute address, both resolved to `deviceAddress`.
 */
export const namedByPhysical = (worlds, address) => worlds.some(w => realWorld(w) && (w.units ?? []).some(u => refOf(u, 'device') === address));

/** A definition's file name in any of its languages: what a world's unit names. */
const DEFINITION_REF = /(^|\/)definition\.(?:tsx|jsx|py|rs)$/i;
/** A word that names a definition, quoted or not, as Python and Rust write a string (`"…"`, `'…'`, `r"…"`). */
const REF_WORDS = [/"((?:[^"\\\n]|\\.)*)"/g, /'((?:[^'\\\n]|\\.)*)'/g, /([^\s"'`()[\]{},;=]*definition\.(?:tsx|jsx|py|rs))(?![\w.])/gi];

/**
 * A world whose code this place does not run (a `world.py` or `world.rs` in the cloud), read from its text so that it
 * fails closed: every definition ref its text holds is a unit's device (the SDKs' `unit(device="…")` and
 * `unit().device("…")` put it in a string, resolved from `address` as readWorld resolves `device`); every world is
 * real. What `namedByPhysical`, `authorityAddresses` and an index read, never a world to show.
 */
export function scannedWorld(text, address) {
    const refs = new Set();
    for (const words of REF_WORDS)
        for (const [, word] of String(text).matchAll(words)) {
            const ref = word.replace(/\\(.)/g, '$1');
            if (!DEFINITION_REF.test(ref))
                continue;
            try {
                refs.add(resolveRef(address, ref));
            }
            catch { /* a ref that does not resolve names no file */ }
        }
    return { address, units: [...refs].map((deviceAddress, i) => ({ uid: `ref-${i + 1}`, deviceAddress })) };
}

/**
 * A file an importer may reach, by its name: what a relative import may name (the code runner's IMPORTABLE,
 * packages/domain/document/code/imports.ts, read here with no sandbox), and what a Python file sees in its folder
 * (local-host/code.mjs PYTHON_VISIBLE).
 */
export const IMPORTABLE_FILE = /\.(?:tsx?|jsx?|json|py|toml|ya?ml|csv|tsv|txt|ini|cfg)$/i;

/**
 * The files the code file at `path` imports, its imports' imports included, by path in the frame of `path`. `loader`
 * is the one loader (packages/domain/document/code/imports.ts, the module the sandbox runs by), and the importer's
 * language chooses its gatherer here, so no caller can ask the wrong one. A file that is not there counts: the path an
 * importer names is authority before the file is, and a module that would shadow the standard library's is one. So
 * does a chain the loader refuses, up to where it stopped: the importer does not read then, and the rule judges that.
 * Python's list has no bound: its gatherer stops silently at a run's bound, and a name past it would go unjudged.
 */
export async function importsOf(loader, path, text, read) {
    const seen = new Set();
    const noted = async p => {
        seen.add(p);
        return (await read(p)) ?? '';
    };
    const gathered = /\.py$/i.test(path) ? loader.gatherPythonFiles(path, text, noted, { files: Infinity }) : loader.gatherImports(path, text, noted);
    await gathered.catch(() => { });
    return seen;
}

/** The sentence that refuses a change of `file` because of what it does to `importer`, which `why` says. */
export const importedRefusal = (file, importer, why) => `${file} is imported by ${importer}: ${why}`;

/**
 * The addresses that `worlds` (each read with readWorld) make authority: each physical world's own file and every
 * device, release and calibration ref of its units. The rules above judge a write to these; the host's confinement
 * makes them read-only to an agent's own process (local-host/authority-files.mjs).
 */
export const authorityAddresses = worlds => [...new Set(worlds.filter(realWorld)
    .flatMap(w => [w.address, ...(w.units ?? []).flatMap(u => ['device', 'release', 'calibration'].map(k => refOf(u, k)))]).filter(Boolean))];

/** A run's memberships: who joined and left carries privileges, and only the run's home writes it. */
export const MEMBERS_FILE = /(^|\/)runs\/[a-z0-9][a-z0-9-]*\/members\.jsonl$/;

/**
 * A run's record, by the path a file door names: its folder, its `run.json`, its `evidence/` and each stream under
 * `streams/`. Evidence reads `reality` and `result` from `run.json` and a verdict from `evidence/`, and a stream's lines
 * only grow, so only the run's home writes them (RunWriter, the thread's run; docs/worlds-and-runs.md § who writes a
 * run). Other files in a run's folder (a thread's memory, an agent's notes) are ordinary files. A folder's id takes the
 * run-id grammar so that a file beside the runs (`runs/README.md`) stays a file.
 */
export const RUN_RECORD = /(^|\/)runs\/(?:[a-z0-9][a-z0-9-]*|[^/]+\/(?:run\.json|evidence(?:\/.*)?|streams(?:\/.*)?))$/i;

/**
 * A run's conversation (`streams/chat@<replica>/records.jsonl`). It is part of the record, but it holds what was said,
 * not what a device or a simulator did, so an agent key may add its own lines at its end, the one door of a sealed file
 * (the account door's append, api-worker routes/account-files.ts; {@link conversationLinesRefusal}). Replacing it stays
 * refused.
 */
export const CONVERSATION_RECORDS = /(^|\/)runs\/[^/]+\/streams\/chat@[^/]+\/records\.jsonl$/i;

/**
 * Why `principal` may not add `added` to a conversation, or null. Pure. Readers take a line's speaker (`by` when the
 * line has it, else `from`; {@link speakerOf}) as who spoke (a person's @mention moves a member, thread-tasks.js
 * `postFor`), so a credential that is not a person's adds only whole lines in its own name, or lines for the one person
 * it speaks for (`speaksFor`: an agent key's owner) that name it in `by` (`{ from: "person:<owner>", by:
 * "agent:<id>" }`). Such a line is the agent's word: readers read no @mention in it. A line with no end is refused too:
 * the next write would finish it unjudged. A person's key is judged by {@link conversationSpeakers} instead.
 */
export function conversationLinesRefusal(added, principal, speaksFor = null) {
    if (!added)
        return null;
    if (!added.endsWith('\n'))
        return `a conversation takes whole lines from ${principal}: this one has no end`;
    for (const line of added.slice(0, -1).split('\n')) {
        let record;
        try {
            record = JSON.parse(line);
        }
        catch {
            return `a conversation takes whole lines from ${principal}: this one does not read`;
        }
        if (record?.by === undefined ? record?.from === principal : record.by === principal && speaksFor !== null && record.from === speaksFor)
            continue;
        return record?.by === undefined
            ? `this writer is ${principal}: its line may not say ${JSON.stringify(record?.from) ?? 'no one'} in from`
            : `this writer is ${principal}: a line it writes for another says ${speaksFor ?? 'no one'} in from and itself in by, not ${JSON.stringify(record.from) ?? 'no one'} by ${JSON.stringify(record.by)}`;
    }
    return null;
}

/** Who spoke a line of a conversation (pure): its `by` when it has one (the line was written for `from`), else its `from`. */
export const speakerOf = record => (typeof record?.by === 'string' ? record.by : record?.from);

/**
 * The people who speak in `added` lines of a conversation, or the refusal of those lines (pure). A person's key relays
 * what a host recorded, so it may carry any agent's line; each `person:` speaker ({@link speakerOf}) must be a name the
 * writer holds in the home (api-worker data/strand-writers.ts `speakerRefusal`). A line with no end is refused: the
 * next write would finish it unjudged. A whole line that does not read names nobody, and readers pass it by.
 */
export function conversationSpeakers(added) {
    if (!added)
        return { refusal: null, people: [] };
    if (!added.endsWith('\n'))
        return { refusal: 'a conversation takes whole lines: this one has no end', people: [] };
    const people = new Set();
    for (const line of added.slice(0, -1).split('\n')) {
        let record;
        try {
            record = JSON.parse(line);
        }
        catch {
            continue;
        }
        const speaker = speakerOf(record);
        if (typeof speaker === 'string' && speaker.startsWith('person:'))
            people.add(speaker);
    }
    return { refusal: null, people: [...people] };
}

/** A level's settings (`.commandagi/settings.json`) or the level folder that holds it: limits, anchoring and confirmation thresholds are read from it. */
export const SETTINGS_LEVEL = /(^|\/)\.commandagi(\/settings\.json)?$/;

/**
 * Whether a path is a file a program's token does not write through a file door: a level's settings, a run's members or a run's
 * record. The cloud's doors (api-worker http/authority-files.ts) and this host's write door (local-host/mcp.mjs) ask this one question.
 */
export const isAccountAuthorityPath = p => { const full = String(p).replace(/\/+/g, '/').replace(/^\/+|\/+$/g, ''); return SETTINGS_LEVEL.test(full) || MEMBERS_FILE.test(full) || RUN_RECORD.test(full); };

/** The refusal of an agent's write to such a file. */
export const accountAuthorityRefusal = p => `${p} is authority (a level's settings, a run's members or a run's record): a person or an agent writes it with their own credential, never a program's token; a run's record comes from the run's home`;

/**
 * What run.json says of a run for good, to a runtime: each stays as it was written, absent included. `title`,
 * `visibility` and `description` are a thread's own fields: its index and its public viewer grant are read from them, and
 * they change only through the run's home. `result` is the run's verdict, which evidence reads, and `proposal`,
 * `testplan` and `rollout` name what authorizes or plans a run: all are the home's or a recipe's word, never a
 * token's in a container. The runtime owns `kind`, `ended`, and `reality` and `simulator` once (below).
 */
const RUN_FIXED = ['id', 'of', 'started', 'from', 'parent', 'title', 'visibility', 'description', 'result', 'proposal', 'testplan', 'rollout'];
/** What run.json says once, later than its start (`realize`, `simulates`): it stays once it is there. */
const RUN_ONCE = ['reality', 'simulator'];
/** What a strand's bytes are read by, and whose they are. The rest of its stream.json changes as the stream closes and rejoins. */
const STREAM_FIXED = ['run', 'unit', 'device', 'channel', 'dir', 'medium', 'format', 'file', 'encoding', 'seals'];
const differ = (a, b) => JSON.stringify(a) !== JSON.stringify(b);

/**
 * Whether a runtime's whole-file copy into a run folder (api-worker data/run-files.ts `writeRunBytes`) keeps its
 * bytes as they are: a stream's file and members.jsonl only grow. Each stream folder holds one such file beside its
 * stream.json. `path` is the file's path in the drive.
 */
export const onlyGrows = path => /\/(?:members\.jsonl|streams\/[^/]+\/(?!stream\.json$)[^/]+)$/.test(path);

/**
 * Whether a door keeps what a whole-file write of a drive `path` replaces: a strand's file but its stream.json, or a
 * run's members.jsonl. A strand changes by growth and by a recorded erasure, a run's membership only by growth.
 */
export const keepsGrowth = path => MEMBERS_FILE.test(path) || /(?:^|\/)streams\/[^/@]+@[a-z0-9][a-z0-9-]{0,62}\/(?!stream\.json$)[^/]+$/.test(path);

/**
 * A runtime's change of `run.json` from `before` (null: no file yet) to `after` (each parsed, in the folder named
 * `folder`), or of a `stream.json`: the sentence that refuses it, or null. Pure. A runtime records simulations
 * (`docs/worlds-and-runs.md` § who writes a run), so it never says a run is physical, in a new run or a first reality.
 * `thread`: the thread its token is of. Every run it writes names that thread, from the first run.json on. A thread's
 * and a recording's run are named by their home (`thread-…`, `rec-…`), and a home takes a run.json it finds as its own,
 * so a runtime does not begin a folder of those names. Who may read a run is a person's act, so a run a runtime begins
 * says no visibility but private.
 */
export function runChangeRefusal(folder, before, after, thread) {
    try {
        validateRun(after);
    }
    catch (e) {
        return `this is no run: ${e.message}`;
    }
    if (after.id !== folder)
        return `this run says it is ${after.id}, and its folder is ${folder}`;
    if (after.thread !== thread)
        return `a runtime's run names its own thread, ${thread}`;
    if (!before && /^(?:thread|rec)-/.test(folder))
        return 'a thread\'s or a recording\'s run comes from its home';
    if (after.reality === 'physical' && before?.reality !== 'physical')
        return 'a runtime records a simulation: it does not make a run physical';
    if (!before)
        return after.visibility === undefined || after.visibility === 'private' ? null : 'a runtime\'s run is private: who may read it is a person\'s act';
    const moved = [...RUN_FIXED.filter(k => differ(before[k], after[k])), ...RUN_ONCE.filter(k => before[k] !== undefined && differ(before[k], after[k]))];
    return moved.length ? `a run keeps what it wrote once: this changes ${moved.join(', ')}` : null;
}

/** A strand's lines: its other files (a media file, `data.bin`) are bytes and say nothing of who wrote them. */
const STRAND_LINES = /\/streams\/[^/]+\/records\.jsonl$/;

/**
 * Whether a runtime's copy to `path` adds lines the door reads: a strand's records or a run's members. `path` is the
 * file's path in the drive.
 */
export const holdsLines = path => STRAND_LINES.test(path) || MEMBERS_FILE.test(path);

/** A conversation's lines, a run's or a stream's with no run around it, under every name a reader reads (`chat`, `chat@<replica>`). */
const CONVERSATION_STRAND = /(^|\/)streams\/chat(@[^/]+)?\/records\.jsonl$/i;

/**
 * The lines a runtime's copy adds at the end of a file ({@link holdsLines}), against `run` (its run.json, parsed; null:
 * no run): the sentence that refuses them, or null. Pure. `midLine`: the file holds a last line with no end, which
 * these bytes would finish. A line that does not end would be finished by the next write, so it is not judged here.
 * A run's own reality judges each line's `src` (`mayAppend`). A runtime records simulations, so it adds nothing to a
 * physical run. A membership carries privileges, so it adds a unit's line and no person's or agent's.
 * `principal`: who the token says writes. It is the only source of `by`: a line names that principal or no one, and an
 * operator's line must name it. `last`: the file's last line as text (null: the file is empty). The lines follow it:
 * each seq rises and each clock is later. A blank line is refused, since the next write would read it as the last.
 * No person is behind a runtime's token, so a conversation's line does not say `from: person:…`.
 * `dir`: the direction (`in`, `out`, `duplex`) the strand's stream.json gives its channel, or undefined when the strand
 * has none. A strand's line must be a kind its channel's direction carries (`KINDS_BY_DIR`): a command does not
 * go on a sensor-only (`out`) channel. A strand with no stream.json takes no line, since nothing says what it carries.
 */
export function addedLinesRefusal(path, run, added, { midLine = false, principal, last = null, dir } = {}) {
    if (!added)
        return null;
    if (!run)
        return 'a run\'s lines follow its run.json: this folder has none';
    if (run.reality === 'physical')
        return 'a runtime records a simulation: it adds no line to a physical run';
    if (midLine || !added.endsWith('\n'))
        return 'a run\'s file takes whole lines';
    const strand = STRAND_LINES.test(path);
    if (strand && !KINDS_BY_DIR[dir])
        return 'a strand\'s lines follow its stream.json, which says the channel\'s direction: this strand has none';
    const judge = MEMBERS_FILE.test(path) ? validateMember : validateRecord;
    let seq = 0, clock;
    if (last !== null) {
        try {
            ({ seq, hlc: clock } = JSON.parse(last));
        }
        catch {
            seq = undefined;
        }
        if (!Number.isInteger(seq))
            return 'the file\'s last line does not read, so nothing follows it';
    }
    for (const line of added.slice(0, -1).split('\n')) {
        if (!line.trim())
            return 'a run\'s file takes whole lines: this one is blank';
        let record;
        try {
            record = judge(JSON.parse(line));
            if (judge === validateMember && memberOf(record).kind !== 'unit')
                return 'a person\'s or an agent\'s membership comes from the run\'s home';
        }
        catch (e) {
            return `this line is no record: ${e.message}`;
        }
        if (strand && !KINDS_BY_DIR[dir].includes(record.kind))
            return `a ${record.kind} line does not belong on a channel whose direction is ${dir}`;
        if (CONVERSATION_STRAND.test(path) && String(record.from).startsWith('person:'))
            return `this writer is ${principal}: its line may not say ${record.from}`;
        if (!mayAppend(run, record.src))
            return `${record.src} may not append to ${run.reality ? `a ${run.reality} run` : 'a run with no reality'}`;
        if (record.by !== undefined ? record.by !== principal : record.src === 'operator')
            return record.by !== undefined ? `this writer is ${principal}: its line may not say ${record.by}` : `an operator's line names its writer, ${principal}`;
        if (record.seq <= seq)
            return `seq ${record.seq} must exceed ${seq}`;
        if (record.hlc === undefined)
            return 'a record needs a clock value (hlc)';
        if (clock !== undefined && record.hlc <= clock)
            return `clock ${record.hlc} must be later than ${clock}`;
        ({ seq, hlc: clock } = record);
    }
    return null;
}

/** {@link runChangeRefusal} of a stream.json: `before` as held, `after` as written. */
export function streamChangeRefusal(before, after) {
    if (after === null || typeof after !== 'object' || Array.isArray(after))
        return 'this is no stream.json';
    const moved = STREAM_FIXED.filter(k => differ(before?.[k], after[k]));
    return moved.length ? `a stream keeps what its bytes are read by: this changes ${moved.join(', ')}` : null;
}

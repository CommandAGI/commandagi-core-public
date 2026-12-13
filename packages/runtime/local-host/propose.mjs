/**
 * PROPOSE (docs/suggestions.md § proposals): an agent asks for authority to act by writing a proposal, never by taking
 * it. `propose(who, { world, units, program | commands, title, readme, asks, expires })`:
 *
 *   1. the world: it is sketched in a simulated run of itself (its twin: no second world), from the world as it is
 *      now: the state at the end of its latest physical run, folded (forkSeed; an unknown state is seeded unknown),
 *      else each unit's rest state;
 *   2. the sketch: the program (or the commands) runs headless in the simulator (drivers/simulate.js) on each unit,
 *      on a clock of the run's own (a discrete-event clock: the simulator's steps take no wall time), into a simulated
 *      run of the world beside it (`runs/<the title's slug>/`, run.json `reality: simulation`, `from` and
 *      `simulator`). A sketch is a prediction, never physical evidence;
 *   3. the proposal: `<home>/proposals/<title>.task.tsx` (status `proposed`, the agent its one assignee, `sketch` the
 *      run's run.json, `asks`, `expires`) and its readme `<title>.md` beside it. `<home>` is the folder whose `worlds/`
 *      holds the world (else the world's folder; the call's folder when this host cannot write it).
 *
 * Authority is never widened by proposing. The agent writes only what its files grants cover: each file of the task,
 * the readme and the sketch run is checked against the grants (grants.mjs authorizeWrite) before anything is written,
 * and the act is recorded with the principal in writes.jsonl first. A proposal's asks become grants only when a person
 * approves them at the page. Nothing here retries.
 */
import { deviceKey } from '../../domain/world/factory.js';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { RunWriter } from '../adapters/streams.js';
import { readStrands } from './strands.mjs';
import { runRecordReader } from './agent-writes.mjs';
import { mergeStrands } from '../../domain/world/sync.js';
import { open as openSimulator } from '../adapters/drivers/simulate.js';
import { folderSink } from './control.mjs';
import { readGrants, authorizeWrite } from './grants.mjs';
import { ontologyText } from './ontology.mjs';
import { restState, forkSeed } from '../../domain/world/runs.js';
import { channelsOf, simulatorStart, stateAt, validateRun, validateStream } from '../../domain/world/streams.js';
import { bindingFor, SIMULATION } from '../../domain/world/drivers.js';
import { parseGcode } from '../../domain/world/gcode.js';
import { folderOf, nameOf, refFrom, resolveRef, isAddress } from '../../domain/world/addresses.js';
import { validateAsk, PROPOSED } from '../../domain/world/proposals.js';
import { realWorld } from '../../domain/world/catalogs.js';
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
/** A name a file may have: no slashes, control characters or leading dot. */
const fileName = title => String(title).replace(/[/\\]/g, '-').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 120).trim();
const slug = title => String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'proposal';
/**
 * A clock of the sketch's own: `wait(ms)` resolves at that simulated moment, and the earliest waiting step goes first
 * (one at a time, after the steps in flight have queued their next wait), so units sketched together move together in
 * the run's time without any wall time passing.
 */
function simClock(start) {
    let now = start, seq = 0, pumping = false;
    const timers = [];
    const pump = () => {
        pumping = false;
        if (!timers.length)
            return;
        timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
        const t = timers.shift();
        now = Math.max(now, t.at);
        t.resolve();
        if (timers.length)
            schedule();
    };
    const schedule = () => { if (!pumping) {
        pumping = true;
        setImmediate(pump);
    } };
    return {
        now: () => new Date(now).toISOString(),
        wait: ms => new Promise(resolve => { timers.push({ at: now + Math.max(0, ms), seq: seq++, resolve }); schedule(); })
    };
}
/** A run of a run root on this computer (`abs`: the folder holding runs/): its run.json and its records streams. */
async function readRunAt(abs, id, readRunRecord) {
    const dir = path.join(abs, 'runs', id);
    const run = validateRun(JSON.parse(await readRunRecord(path.join(dir, 'run.json'))));
    // One stream per name: every replica's strand of it, merged (./strands.mjs). A stream.json of another run is no stream.
    const strands = (await readStrands(dir)).filter(s => { try {
        return validateStream(s.meta, run).medium === 'records';
    }
    catch {
        return false;
    } });
    return { run, streams: mergeStrands(strands).map(s => ({ meta: s.meta, records: s.records })) };
}
/** The latest physical run of a world beside it (its folder's runs/): { run, streams, id } or null. A run an agent's process made is none. */
async function latestRun(abs, ofRef, readRunRecord) {
    let best = null;
    for (const id of await readdir(path.join(abs, 'runs')).catch(() => [])) {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
            continue;
        const r = await readRunAt(abs, id, readRunRecord).catch(() => null);
        if (!r || r.run.of !== ofRef || r.run.reality !== 'physical')
            continue;
        if (!best || Date.parse(r.run.started) > Date.parse(best.run.started))
            best = { ...r, id };
    }
    return best;
}
/** The moment a run's state is known to: its end, else its last record (a run with no end is interrupted after it). */
const lastMoment = r => r.run.ended ?? r.streams.flatMap(s => s.records.map(x => x.t)).sort().at(-1) ?? r.run.started;
/**
 * `here` (./here.mjs), `files` (./catalog.mjs), `grantsFile`; `recordWrite(who, fields)` (writes.jsonl) and
 * `writeTarget` / `writeExpectedFile` (./write.mjs: a write that never leaves its drive, against the version read);
 * `readRunRecord` (./agent-writes.mjs `runRecordReader`: the one reader of a run's record here).
 */
export function createPropose({ here, files, grantsFile, recordWrite, writeTarget, writeExpectedFile, now = () => Date.now(), readRunRecord = runRecordReader() }) {
    /** The folder a world's proposals go in: the one whose worlds/ holds it, else its own; the call's when not writable. */
    function homeOf(w) {
        const worldFolder = folderOf(w.address), parent = folderOf(worldFolder);
        const home = nameOf(parent) === 'worlds' ? folderOf(parent) : worldFolder;
        if (here.writable(home))
            return home;
        const call = here.folder();
        if (call && here.writable(call))
            return call;
        throw refuse(`this host cannot write beside ${w.address}${call ? ` nor in ${call}` : ''}: propose from a folder of your own`, 409);
    }
    /** A file name in `folder` (an address) that is free: `<base><ext>`, else `<base> 2<ext>` … */
    async function freeName(folder, base, exts) {
        const taken = new Set(await readdir(here.pathOf(folder)).catch(() => []));
        for (let i = 1;; i++) {
            const stem = i === 1 ? base : `${base} ${i}`;
            if (exts.every(x => !taken.has(`${stem}${x}`)))
                return stem;
        }
    }
    async function propose(who, args = {}) {
        const { world: worldRef, units, channel: channelId, programFile, commands, title, readme, asks = [], expires } = args;
        let { program } = args;
        if (typeof title !== 'string' || !fileName(title))
            throw refuse('title names the proposal (its file is <title>.task.tsx)', 400);
        if ([program, programFile, commands].filter(x => x !== undefined).length !== 1)
            throw refuse('give the work as a program (its text), a programFile (a ref) or commands (records sent in order), one of them', 400);
        if (program !== undefined && (typeof program !== 'string' || !program.trim()))
            throw refuse('program is the program\'s text', 400);
        if (commands !== undefined && (!Array.isArray(commands) || !commands.length || !commands.every(c => c && typeof c === 'object' && !Array.isArray(c))))
            throw refuse('commands is a list of command records', 400);
        if (!Array.isArray(units) || !units.length || !units.every(u => typeof u === 'string'))
            throw refuse('units names the units the work runs on (their uids)', 400);
        if (!Array.isArray(asks))
            throw refuse('asks is a list of asks: each the shape of one standing grant', 400);
        if (readme !== undefined && typeof readme !== 'string')
            throw refuse('readme is the proposal\'s text (Markdown)', 400);
        const until = expires === undefined || expires === null ? null : typeof expires === 'number' ? expires : Date.parse(expires);
        if (until !== null && !(Number.isFinite(until) && until > now()))
            throw refuse('expires is a time in the future (an ISO time), or absent', 400);
        const w = await files.world(files.addressFor(String(worldRef ?? ''), here.folder()));
        // A program file: an address, an absolute path of this computer, or a ref from the world's file.
        let programAt = null;
        if (programFile !== undefined) {
            if (typeof programFile !== 'string' || !programFile)
                throw refuse('programFile is a ref to the program: relative to the world\'s file, or an address', 400);
            programAt = isAddress(programFile) || path.isAbsolute(programFile) ? files.addressFor(programFile, here.folder()) : resolveRef(w.address, programFile);
            program = await readFile(here.pathOf(programAt), 'utf8').catch(e => { throw refuse(e.code === 'ENOENT' ? `no program ${programAt}` : `${programAt} could not be read`, 404); });
        }
        if (program !== undefined) {
            const parsed = parseGcode(program);
            if (!parsed.executable)
                throw refuse(`the program does not run: ${parsed.warnings.join('; ')}`);
        }
        const { defs } = await files.devicesOf(w);
        // Each unit the work runs on, and the channel its simulator takes it on.
        const targets = units.map(uid => {
            const unit = w.units.find(u => u.uid === uid);
            if (!unit)
                throw refuse(`${w.address} has no unit ${uid}`, 404);
            const def = defs[deviceKey(unit.deviceAddress, unit.inputs)];
            if (!def)
                throw refuse(`no definition at ${unit.deviceAddress}`, 404);
            const takes = ch => bindingFor(ch, 'simulation', unit).adapter === 'simulate' && ch.dir !== 'out' && (program !== undefined ? ch.format === 'gcode-chat' : ch.format === 'servo-bus');
            const channel = channelsOf(def, unit).find(ch => (channelId ? ch.id === channelId : true) && takes(ch));
            if (!channel)
                throw refuse(`${uid} has no channel ${channelId ? `${channelId} ` : ''}that the simulator runs ${program !== undefined ? 'a program' : 'commands'} on`, 422);
            return { unit, channel };
        });
        // Where everything goes, and the grants that cover it: all checked before a byte is written.
        const home = homeOf(w), proposals = `${home}/proposals`;
        const stem = await freeName(proposals, fileName(title), ['.task.tsx', '.md']);
        const task = `${proposals}/${stem}.task.tsx`, text = `${proposals}/${stem}.md`;
        const place = files.runRoot(w, here.folder());
        const taken = new Set(await readdir(path.join(place.abs, 'runs')).catch(() => []));
        let id = slug(title);
        for (let i = 2; taken.has(id); i++)
            id = `${slug(title)}-${i}`;
        const runAddress = `${place.root}/runs/${id}`, sketchFile = `${runAddress}/run.json`;
        asks.forEach((a, i) => validateAsk(a, { task, n: i + 1 }));
        const all = await readGrants(grantsFile);
        const by = target => authorizeWrite(all, { principal: who.principal, account: who.account, target });
        const grants = [...new Set([by(task), ...(readme ? [by(text)] : []), by(sketchFile)].map(g => g.id))];
        const taskTarget = await writeTarget(here, task), textTarget = readme ? await writeTarget(here, text) : null;
        await recordWrite(who, { grants, action: 'propose', path: task, world: w.address, sketch: runAddress });
        // The sketch: forked from the world as it is now (its latest physical run's last known moment), else from rest.
        const clock = simClock(now());
        const sink = folderSink(place.abs);
        const simulator = { driver: SIMULATION.driver, settings: { ...SIMULATION.settings } };
        const runTitle = `sketch: ${title} (a simulation of the proposal; never physical evidence)`.slice(0, 300);
        const parentRoot = realWorld(w) ? (() => { try {
            return { root: folderOf(w.address), abs: here.pathOf(folderOf(w.address)) };
        }
        catch {
            return null;
        } })() : null;
        const parent = parentRoot ? await latestRun(parentRoot.abs, refFrom(`${parentRoot.root}/runs/r/run.json`, w.address), readRunRecord) : null;
        let writer;
        if (parent && forkSeed({ parent: parent.run, parentStreams: parent.streams, t: lastMoment(parent), reality: 'simulation', units: w.units }).length)
            writer = await RunWriter.fork(sink, { of: w, ofRef: place.ofRef, parent: { run: parent.run, ref: refFrom(`${place.root}/runs/${id}/run.json`, `${parentRoot.root}/runs/${parent.id}`), streams: parent.streams }, t: lastMoment(parent), simulator, title: runTitle, id, replica: here.hostId, now: clock.now });
        else
            writer = await RunWriter.start(sink, { of: w, ofRef: place.ofRef, reality: 'simulation', kind: 'session', simulator, title: runTitle, id, replica: here.hostId, now: clock.now });
        let steps = 0;
        try {
            await Promise.all(targets.map(async ({ unit, channel }) => {
                const stream = await writer.open(unit, channel, { reason: `sketch by ${who.principal}` });
                if (!stream.records.some(r => r.kind === 'state')) {
                    const rest = restState(channel);
                    if (rest)
                        stream.append(rest);
                }
                const st = stateAt(stream.records, clock.now());
                // What the simulator says of itself (src sim: an assumed rate) is its own, never the principal's.
                const onRecord = r => { steps++; stream.append(!r.by && r.src !== 'sim' && (r.kind === 'command' || r.kind === 'note') ? { ...r, by: who.principal } : r); };
                stream.append({ src: 'operator', kind: 'note', text: `${who.principal}: sketch ${programAt ? programAt : program !== undefined ? `a ${program.split('\n').length}-line program` : `${commands.length} commands`} for the proposal ${nameOf(task)}`, by: who.principal });
                // What was fed into the channel, as a hand run keeps it (run_program): the program the sketch ran.
                if (program !== undefined && channel.dir !== 'out')
                    await stream.input(programAt ? nameOf(programAt) : 'program.gcode', new TextEncoder().encode(program));
                const session = await openSimulator({ unit: { uid: unit.uid, device: unit.deviceAddress }, channel, onRecord, start: simulatorStart(st), settings: simulator.settings, services: { wait: clock.wait } });
                try {
                    if (program !== undefined)
                        await session.run(program);
                    else
                        for (const c of commands)
                            await session.send(c);
                }
                finally {
                    await session.close?.();
                }
            }));
        }
        finally {
            await writer.close({ reason: 'sketch done' });
        }
        // The proposal and its text. Nothing adds a default the app's schema fills.
        const doc = {
            // A task's id is unique among the tasks of a drive: the file's name, and a hash of its address.
            id: `${slug(stem)}-${createHash('sha256').update(task).digest('hex').slice(0, 6)}`,
            title: String(title).trim(),
            status: PROPOSED,
            assignees: [who.principal],
            createdBy: 'agent',
            ...(readme ? { readme: `${stem}.md` } : {}),
            ...(until !== null ? { expires: until } : {}),
            createdAt: now(),
            updatedAt: now(),
            sketch: refFrom(task, sketchFile),
            ...(asks.length ? { asks } : {})
        };
        if (readme)
            await writeExpectedFile(textTarget, text, null, Buffer.from(readme.endsWith('\n') ? readme : `${readme}\n`));
        const version = await writeExpectedFile(taskTarget, task, null, Buffer.from(await ontologyText(task, doc, '')));
        return {
            proposal: task, version, ...(readme ? { readme: text } : {}), sketch: sketchFile, world: w.address,
            ...(writer.run.from ? { from: writer.run.from } : {}), records: steps,
            note: 'the proposal asks; it grants nothing. A person approves it at the page (the tasks app), which makes its asks grants; then act in a physical run that names it (open_channel proposal)'
        };
    }
    return { propose };
}

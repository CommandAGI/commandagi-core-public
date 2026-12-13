/**
 * A world's arm unit's planned motion written as a KUKA (KRL) or ABB (RAPID) robot program (docs/formats.md § robot
 * programs): `commandagi robot program export`, the MCP tool `export_robot_program`, the host's `POST
 * /fs/robot-program-export` (the run row's "export robot program" in the shell) and the tests run it. The program is
 * made by packages/domain/world/robot-programs.js; this module reads the files it needs and writes the program's files.
 *
 *   the unit     a world's unit (its uid) or a scene robot (its id: a design's, or a world's twin's), whose definition's channel of
 *                format krl or rapid is its controller
 *   the motion   a run's commands to that unit (every stream's command records whose robotId is the unit, or in a
 *                stream named <unit>.<channel>; a command the engine rejected is not part of the motion), or a pick
 *                plan (pick-plans.js pickPlan's JSON, as a planner's evidence/plan.json holds it)
 *   the time     of a command in a simulated run is the engine's (its `applied` event's `at`), else its record's `t`
 *                from the run's first command
 *   or a state   a 3D document's state of motion (`dynamics.states.<state>`): the track it names for the robot, of
 *                joint targets (domain/world/trajectories.js), on the definition of the document's `<unit>` of that
 *                id (or the one `device` names, when the document places no such unit). Its curve is sampled into
 *                moves, each of its waypoints kept as a target (robot-programs.js trackProgram)
 *
 * The files go to `into` (default: programs/ beside the world or the document), each a new file: a name that is taken gets the next
 * free number. Nothing else is written: the run and the world stay as they are.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateWorld } from '../../domain/world/worlds.js';
import { readDevice } from '../../domain/world/models.js';
import { isAddress } from '../../domain/world/addresses.js';
import { channelsOf } from '../../domain/world/streams.js';
import { robotProgram, programTrajectory, controllerOf, trackProgram } from '../../domain/world/robot-programs.js';
import { evaluateCodePart } from './code.mjs';
import { readKrl } from '../../domain/world/protocols/krl.js';
import { readRapid } from '../../domain/world/protocols/rapid.js';
import { addressPath } from './address-files.mjs';
import { readOntologyFile } from './ontology.mjs';

const MOTION_VERBS = new Set(['trajectory', 'grip', 'ik', 'pose', 'ctrl', 'actuator']);
const status = (e, s) => Object.assign(e, { status: s });

/** The unit and its definition: { uid, device (its ref), definition, address (where the definition is) }. */
async function unitOf(worldFile, uid) {
    if (!existsSync(worldFile))
        throw status(Error(`${worldFile}: no such world`), 404);
    const world = validateWorld(await readOntologyFile(worldFile));
    const unit = world.units.find(u => u.uid === uid), robot = world.scene?.robots?.find(r => r.id === uid);
    const ref = unit?.device ?? robot?.device;
    if (!ref)
        throw status(Error(`world ${world.name} has no unit or scene robot ${uid} (its units: ${[...world.units.map(u => u.uid), ...(world.scene?.robots ?? []).map(r => r.id)].join(', ') || 'none'})`), 404);
    const at = isAddress(ref) ? addressPath(ref) : path.resolve(path.dirname(worldFile), ref);
    if (!at || !existsSync(at))
        throw status(Error(`unit ${uid}: its definition ${ref} is not on this computer`), 404);
    const read = readDevice(await readOntologyFile(at), ref);
    // The unit's own channel settings (a cell's gripper output) over its definition's.
    const definition = unit ? { ...read, channels: channelsOf(read, unit) } : read;
    return { world, uid, device: ref, definition, address: at };
}

/** A definition named by its ref (an address, or a path relative to `from`'s folder): { device, definition, address }. */
async function definitionAt(from, ref) {
    const at = isAddress(ref) ? addressPath(ref) : path.resolve(path.dirname(from), ref);
    if (!at || !existsSync(at))
        throw status(Error(`the definition ${ref} is not on this computer`), 404);
    return { device: ref, definition: readDevice(await readOntologyFile(at), ref), address: at };
}

/**
 * The track a 3D document's state of motion names for `robot` (dynamics.states.<state>.tracks[] with that `robot`),
 * and the document's `<unit>` of that id, when it places one (the arm's definition by ref, and its channel tuning):
 * → { name (the document's), track: { id, robot, path }, unit: { id, device, channels? } | null }. Refuses by name a
 * missing state, robot or document.
 */
export async function documentTrack(file, state, robot) {
    if (!existsSync(file))
        throw status(Error(`${file}: no such document`), 404);
    const dir = path.dirname(file), result = await evaluateCodePart({ rel: path.basename(file), read: async rel => readFileSync(path.join(dir, rel), 'utf8'), ir: true });
    const run = result.runs?.[0];
    if (run?.error || !run?.graph)
        throw status(Error(`${path.basename(file)}: ${run?.error ?? 'it declares no 3D document'}`), 422);
    const dynamics = Object.values(run.graph.nodes ?? {}).find(n => n.type === '3d.dynamics')?.inputs ?? {}, states = dynamics.states ?? {};
    if (!(state in states))
        throw status(Error(`${path.basename(file)} has no state ${state} (its states: ${Object.keys(states).join(', ') || 'none'})`), 404);
    const tracks = (states[state].tracks ?? []).filter(t => t.robot === robot);
    if (tracks.length !== 1)
        throw status(Error(`state ${state} of ${path.basename(file)} ${tracks.length ? `has ${tracks.length} tracks` : 'has no track'} of robot ${robot} (the robots its tracks name: ${[...new Set((states[state].tracks ?? []).map(t => t.robot).filter(Boolean))].join(', ') || 'none'})`), 422);
    const unit = (run.graph.nodes?.placements?.inputs?.value ?? []).find(u => u?.id === robot) ?? null;
    return { name: run.graph.name ?? path.basename(file), track: { id: `${state}:${robot}`, robot, path: tracks[0].path }, unit };
}

/** A run's commands to the unit, in the order and at the times the run gave them: [{ at, verb, … }]. */
export function runCommands(runDir, uid) {
    const streams = path.join(runDir, 'streams');
    if (!existsSync(streams))
        throw status(Error(`${runDir}: not a run (it has no streams/)`), 404);
    const found = [];
    for (const e of readdirSync(streams, { withFileTypes: true })) {
        const file = path.join(streams, e.name, 'records.jsonl');
        if (!e.isDirectory() || !existsSync(file))
            continue;
        const ofUnit = e.name.startsWith(`${uid}.`), records = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
        const applied = new Map(), rejected = new Set();
        for (const r of records)
            if (r.kind === 'event' && r.command !== undefined)
                (r.event === 'applied' ? applied.set(r.command, r) : r.event === 'rejected' && rejected.add(r.command));
        for (const r of records)
            if (r.kind === 'command' && MOTION_VERBS.has(r.verb) && (r.robotId === uid || (ofUnit && r.robotId === undefined)) && !rejected.has(r.id))
                found.push({ r, engineAt: applied.get(r.id)?.at });
    }
    if (!found.length)
        throw status(Error(`the run gave unit ${uid} no motion command (trajectory, grip, ik, pose, ctrl or actuator)`), 422);
    const byEngine = found.every(f => Number.isFinite(f.engineAt)), t0 = byEngine ? Math.min(...found.map(f => f.engineAt)) : Math.min(...found.map(f => Date.parse(f.r.t)));
    return found.map(({ r, engineAt }) => {
        const { t, seq, hlc, salt, src, kind, by, id, robotId, ...cmd } = r;
        return { ...cmd, at: byEngine ? engineAt - t0 : (Date.parse(t) - t0) / 1000 };
    }).sort((a, b) => a.at - b.at);
}

/** The next name in `dir` not yet taken by any of `files` (`pick.src`, `pick-2.src` …), keeping their pairing. */
function freeNames(dir, files) {
    for (let n = 1; ; n++) {
        const named = Object.entries(files).map(([f, text]) => [n === 1 ? f : f.replace(/(\.[a-z]+)$/i, `_${n}$1`), text]);
        if (named.every(([f]) => !existsSync(path.join(dir, f))))
            return named;
    }
}

/**
 * What an export writes, without writing it. `world` the world file, `unit` its uid, `run` a run folder or `plan` a
 * pick plan file, `language` krl | rapid (default: the controller's), `into` the folder, `options` robotProgram's.
 * → { files: [{ rel (from into), bytes }], report }.
 */
export async function planRobotProgram({ world = null, unit, run = null, plan = null, document = null, state = null, device = null, language = null, into = null, options = {} }) {
    if (document)
        return planStateProgram({ document: path.resolve(document), state, robot: unit, device, language, into, options });
    const u = await unitOf(path.resolve(world), unit);
    const lang = language ?? controllerOf(u.definition, { where: u.device }).language;
    if (!run === !plan)
        throw status(Error('name the motion: a run folder (run) or a pick plan file (plan), one of them'), 400);
    const commands = run ? runCommands(path.resolve(run), unit) : null;
    const planned = plan ? JSON.parse(readFileSync(path.resolve(plan), 'utf8')) : null;
    const source = run ? `run ${path.basename(path.resolve(run))} of world ${u.world.name}, unit ${unit}` : `pick plan ${path.basename(plan)} for unit ${unit} of world ${u.world.name}`;
    const name = options.name ?? `${unit}_${run ? path.basename(path.resolve(run)) : path.basename(plan).replace(/\..*$/, '')}`;
    const made = robotProgram({ definition: u.definition, commands, plan: planned, language: lang, where: u.device, options: { ...options, name, source } });
    const dir = path.resolve(into ?? path.join(path.dirname(path.resolve(world)), 'programs'));
    const files = freeNames(dir, made.files).map(([rel, text]) => ({ rel, bytes: Buffer.from(text, 'utf8') }));
    return { files, dir, report: { language: lang, unit, device: u.device, ...made.summary, files: files.map(f => f.rel), verified: 'none' } };
}

/**
 * A document's state's track of `robot` as its program (planRobotProgram with `document`). The arm is the document's
 * `<unit>` of that id (its definition, with the unit's channel tuning), or `device` when the document places none; a
 * `device` that names another definition than the unit's is refused by name.
 */
async function planStateProgram({ document, state, robot, device, language, into, options }) {
    if (!state || !robot)
        throw status(Error('a document\'s state names its motion: give state (a name of dynamics.states) and unit (the robot its track names)'), 400);
    const { name: docName, track, unit } = await documentTrack(document, state, robot);
    if (unit && device && device !== unit.device)
        throw status(Error(`${path.basename(document)} places unit ${robot} as ${unit.device}, not ${device}: leave device out, or name the unit's`), 422);
    if (!unit && !device)
        throw status(Error(`${path.basename(document)} places no unit ${robot}: give device (the arm's definition)`), 422);
    device = unit?.device ?? device;
    const read = await definitionAt(document, device), d = unit ? { ...read, definition: { ...read.definition, channels: channelsOf(read.definition, unit) } } : read;
    const lang = language ?? controllerOf(d.definition, { where: device }).language;
    const name = options.name ?? `${robot}_${state}`;
    const made = trackProgram({ definition: d.definition, track, language: lang, where: device, options: { ...options, name, source: `state ${state} of ${docName}, robot ${robot}` } });
    const dir = path.resolve(into ?? path.join(path.dirname(document), 'programs'));
    const files = freeNames(dir, made.files).map(([rel, text]) => ({ rel, bytes: Buffer.from(text, 'utf8') }));
    return { files, dir, report: { language: lang, unit: robot, state, device, ...made.summary, files: files.map(f => f.rel), verified: 'none' } };
}

/** Plan an export and write its files. → the report, with `written` (paths). */
export async function exportRobotProgram(args) {
    const { files, dir, report } = await planRobotProgram(args);
    await mkdir(dir, { recursive: true });
    for (const f of files)
        await writeFile(path.join(dir, f.rel), f.bytes, { flag: 'wx' });
    return { ...report, into: dir, written: files.map(f => path.join(dir, f.rel)) };
}

/**
 * Every program of a run (the shell's "export robot program" on a run's row): the world is the run's `of`; each of its
 * units (and scene robots) whose definition has a KRL or RAPID controller and that the run moved gets its program, in
 * programs/ beside the world. → { world, programs: [report], refused: [{ unit, why }] }: a unit's refusal is named and
 * the others are still written. A run of no such unit is refused, and so is a world outside `within` (a drive's root).
 */
export async function exportRunPrograms({ run, within = null, options = {} }) {
    const dir = path.resolve(run), meta = path.join(dir, 'run.json');
    if (!existsSync(meta))
        throw status(Error(`${run}: not a run (it has no run.json)`), 404);
    const of = JSON.parse(readFileSync(meta, 'utf8')).of;
    const world = typeof of === 'string' && !isAddress(of) ? path.resolve(dir, of) : (isAddress(of ?? '') ? addressPath(of) : null);
    if (!world || !/(^|[\\/])world\.(tsx|jsx|py|rs)$/.test(world) || !existsSync(world))
        throw status(Error(`the run is of ${of ?? 'nothing'}, not a world on this computer: a robot program is written for a world's unit`), 422);
    // A drive's caller writes only inside its drive: a run whose world is elsewhere is refused.
    if (within && path.relative(path.resolve(within), world).startsWith('..'))
        throw status(Error(`the run's world ${of} is not in this drive`), 403);
    const w = validateWorld(await readOntologyFile(world));
    const programs = [], refused = [];
    for (const uid of [...w.units.map(u => u.uid), ...(w.scene?.robots ?? []).map(r => r.id)]) {
        let u;
        try {
            u = await unitOf(world, uid);
            controllerOf(u.definition, { where: u.device });
        }
        catch {
            continue;
        }
        try {
            programs.push(await exportRobotProgram({ world, unit: uid, run: dir, options }));
        }
        catch (e) {
            if (!/gave unit .* no motion command/.test(e.message))
                refused.push({ unit: uid, why: e.message });
        }
    }
    if (!programs.length && !refused.length)
        throw status(Error(`world ${w.name} has no KUKA or ABB arm unit (a definition whose channel of format krl or rapid declares its kinematics) that this run moved`), 422);
    return { world, programs, refused };
}

/**
 * A KRL (`.src`, with the `.dat` beside it) or RAPID (`.mod`) program read back as the commands of a planned
 * trajectory of the unit's arm (robot-programs.js programTrajectory). → { language, commands }.
 */
export async function readRobotProgram({ world = null, unit = null, device = null, file, gripper = null }) {
    const at = path.resolve(file), text = readFileSync(at, 'utf8');
    // The arm: a world's unit, else a definition named from the program's folder (an address or a relative path).
    const u = world ? await unitOf(path.resolve(world), unit) : device ? await definitionAt(at, device) : (() => { throw status(Error('name the arm: a world and its unit, or its definition (device)'), 400); })();
    if (/\.src$/i.test(at)) {
        const datFile = at.replace(/\.src$/i, '.dat');
        const program = readKrl(text, existsSync(datFile) ? readFileSync(datFile, 'utf8') : null, { file: path.basename(at), datFile: path.basename(datFile) });
        return { language: 'krl', commands: programTrajectory({ definition: u.definition, language: 'krl', program, where: u.device, gripper }) };
    }
    if (/\.mod$/i.test(at)) {
        const program = readRapid(text, { file: path.basename(at) });
        return { language: 'rapid', commands: programTrajectory({ definition: u.definition, language: 'rapid', program, where: u.device, gripper }) };
    }
    throw status(Error(`${file}: a KRL program is a .src file, a RAPID one a .mod file`), 400);
}

export const USAGE = `commandagi robot program export <world.tsx> --unit UID (--run RUN | --plan PLAN.json) [--language krl|rapid]
    [--motion joint|linear] [--into DIR] [--name N] [--gripper-output N | --gripper-signal NAME] [--tool JSON] [--base JSON]
    [--tolerance-deg D] [--tolerance-mm D] [--zone-mm Z]
commandagi robot program export <file.3d.tsx> --state STATE --unit ROBOT [--device DEFINITION, when the document places no unit ROBOT] [the options above]
commandagi robot program read (<world.tsx> --unit UID | --device DEFINITION) <file.src | file.mod> [--gripper-output N | --gripper-signal NAME]`;

/** `commandagi robot program export|read …` (./cli.mjs). */
export async function robotProgramCli(argv, { write = o => process.stdout.write(JSON.stringify(o, null, 2) + '\n'), cwd = process.cwd() } = {}) {
    const [verb, ...args] = argv;
    if (!['export', 'read'].includes(verb))
        throw Error(USAGE);
    // The first operand is the world (or, for an export, a 3D document) unless the arm is named by --device alone.
    const first = args[0] && !args[0].startsWith('--') && !/\.(src|mod)$/i.test(args[0]) ? args[0] : null, rest = first ? args.slice(1) : args;
    const a = { ...(first && /\.3d\.(tsx|jsx|py|rs)$/.test(first) ? { document: path.resolve(cwd, first) } : first ? { world: path.resolve(cwd, first) } : {}), options: {} }, json = (flag, v) => { try {
        return JSON.parse(v);
    }
    catch {
        throw Error(`${flag} takes JSON\n${USAGE}`);
    } };
    const num = { '--tolerance-deg': 'tolerance_deg', '--tolerance-mm': 'tolerance_mm', '--zone-mm': 'zone_mm' };
    for (let i = 0; i < rest.length; i++) {
        const f = rest[i];
        if (f === '--unit')
            a.unit = rest[++i];
        else if (f === '--run')
            a.run = path.resolve(cwd, rest[++i]);
        else if (f === '--plan')
            a.plan = path.resolve(cwd, rest[++i]);
        else if (f === '--language')
            a.language = rest[++i];
        else if (f === '--state')
            a.state = rest[++i];
        else if (f === '--device')
            a.device = rest[++i];
        else if (f === '--into')
            a.into = path.resolve(cwd, rest[++i]);
        else if (f === '--name')
            a.options.name = rest[++i];
        else if (f === '--motion')
            a.options.motion = rest[++i];
        else if (f === '--gripper-output')
            a.gripper = { output: Number(rest[++i]) };
        else if (f === '--gripper-signal')
            a.gripper = { signal: rest[++i] };
        else if (f === '--tool' || f === '--base')
            a.options[f.slice(2)] = json(f, rest[++i]);
        else if (num[f])
            a.options[num[f]] = Number(rest[++i]);
        else if (verb === 'read' && !f.startsWith('--') && !a.file)
            a.file = path.resolve(cwd, f);
        else
            throw Error(`unknown flag ${f}\n${USAGE}`);
    }
    if (!a.unit && !(verb === 'read' && a.device))
        throw Error(`--unit names the arm's unit\n${USAGE}`);
    if (!a.world && !a.document && !a.device)
        throw Error(USAGE);
    if (verb === 'read' && !a.file)
        throw Error(`read takes the program's file\n${USAGE}`);
    const out = verb === 'export'
        ? await exportRobotProgram({ world: a.world ?? null, document: a.document ?? null, state: a.state ?? null, device: a.device ?? null, unit: a.unit, run: a.run, plan: a.plan, language: a.language, into: a.into, options: { ...a.options, gripper: a.gripper ?? null } })
        : await readRobotProgram({ world: a.world ?? null, unit: a.unit ?? null, device: a.device ?? null, file: a.file, gripper: a.gripper ?? null });
    write(out);
    return out;
}

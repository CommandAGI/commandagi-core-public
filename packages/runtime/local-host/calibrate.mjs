/**
 * `commandagi calibrate` (docs/formats.md § a unit's calibration): a unit's `<name>.calibration.tsx` on this computer.
 *
 *   commandagi calibrate show <file> [--folder F]                       each joint's zero and gains as they stand now,
 *                                                                       each camera's lens, pose and residual, and the
 *                                                                       age check against the definition's bound
 *   commandagi calibrate rezero <file> --joint J --zero Z [--reason R] [--by person:<id>|agent:<id>] [--folder F]
 *   commandagi calibrate camera <world.tsx> --camera <uid> [--channel C] [--robot R] [--poses N] [--seed S]
 *                               [--distortion k1,k2,p1,p2,k3 | none] [--by …] [--folder F]
 *
 * A re-zero is an event of the unit: it is appended to the file (domain/world/calibration.js `rezero`) with when, who
 * and why, through the code's write-back, which refuses a change of an earlier one. The definition the calibration
 * names is read when it can be (a ref beside the file, or `cloud://home/user-commandagi/global/…`), so a joint it does not have is refused.
 * Each file reads what it imports inside the folder the command reads: --folder, else the file's repository.
 *
 * `camera` runs a camera's calibration in the world's simulation (adapters/camera-calibration-run.js): the scene's arm
 * shows the camera a marker in N poses, and the run, in runs/ beside the world, solves the camera's intrinsics and its
 * pose against the arm with their residual. The result is the `<camera>` of the calibration the camera unit names
 * (`<unit calibration="cam.calibration.tsx">`), written into its code (a file that is not there yet is made), said to
 * be simulated: it never counts as physical evidence.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { globalPathOf } from '../../domain/world/addresses.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importTextAt, ontologyText, readOntology } from './ontology.mjs';
import { calibrationProblems, effectiveCalibration, rezero, withCamera, cameraSummary, calibrationAgeCheck, calibrationMaxAgeDays } from '../../domain/world/calibration.js';
import { robotModel } from '../../domain/world/sim-robots.js';
import { readDesign, twinScene } from '../../domain/world/designs.js';
import { evaluateCodePart } from './code.mjs';
import { runCameraCalibration } from '../adapters/camera-calibration-run.js';
import { folderSink } from './control.mjs';

const USAGE = 'commandagi calibrate show <file.calibration.tsx> | rezero <file.calibration.tsx> --joint J --zero Z (rad) [--reason R] [--by person:<id>|agent:<id>] [--folder F] | camera <world.tsx> --camera <uid> [--channel C] [--robot R] [--poses N] [--seed S] [--distortion k1,k2,p1,p2,k3 | none] [--by person:<id>|agent:<id>] [--folder F]';
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

/**
 * The definition a calibration names and its machine: { definition, model }, each null when it cannot be read here (then
 * joints are not checked against it) or is no robot (a camera).
 */
async function machineOf(file, doc, globalDir, folder) {
    const at = globalPathOf(doc.device) !== null ? path.join(globalDir, globalPathOf(doc.device)) : path.resolve(path.dirname(file), doc.device);
    let definition = null;
    try {
        definition = await readOntology(at, await readFile(at, 'utf8'), importTextAt(at, folder));
        return { definition, model: robotModel(definition, doc.device) };
    }
    catch {
        return { definition, model: null };
    }
}

/** A ref of a file at `from` (a path), or a `cloud://home/user-commandagi/global/…` address, as a path on this computer. */
const pathOf = (from, ref, globalDir) => globalPathOf(ref) !== null ? path.join(globalDir, globalPathOf(ref)) : path.resolve(path.dirname(from), ref);
/** A ref from the folder of `from` to `to` (both paths), as a code file writes it. */
const refFrom = (from, to) => path.relative(path.dirname(from), to).split(path.sep).join('/');

/**
 * Write `camera` (calibration.js withCamera) into the calibration at `file`, or make the file with `device` (a ref from
 * it to the camera's definition). → the document written.
 */
export async function writeCameraCalibration(file, { device, camera, folder }) {
    const text = await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
    const imports = importTextAt(file, folder);
    const doc = text.trim() ? await readOntology(file, text, imports) : { device, joints: [], rezeros: [] };
    const next = withCamera(doc, camera);
    await writeFile(file, await ontologyText(file, next, text, imports));
    return next;
}

/** The scene a world's twin steps (designs.js twinScene): its model's, read from the world's file on this disk. */
async function twinSceneAt(worldFile, world) {
    if (!world.model)
        return null;
    const modelFile = path.resolve(path.dirname(worldFile), world.model), at = p => `local://cli${p}`;
    const text = await readFile(modelFile, 'utf8');
    const { runs } = await evaluateCodePart({ rel: path.basename(modelFile), read: rel => rel === path.basename(modelFile) ? text : readFile(path.resolve(path.dirname(modelFile), rel), 'utf8') });
    if (runs[0]?.error)
        throw Error(`${world.model}: ${runs[0].error}`);
    return twinScene({ ...world, address: at(worldFile) }, readDesign(runs[0].graph, at(modelFile)));
}
/** `commandagi calibrate camera <world.tsx> --camera <uid> …`: the run, then the `<camera>` in the unit's calibration. */
async function cameraCli(argv, { write, globalDir, now }) {
    const worldFile = path.resolve(argv[1]), uid = flag(argv, 'camera');
    if (!uid || !/(^|\/)world\.(tsx|jsx|py|rs)$/i.test(worldFile))
        throw Error(USAGE);
    const folder = flag(argv, 'folder');
    const world = await readOntology(worldFile, await readFile(worldFile, 'utf8'), importTextAt(worldFile, folder));
    const unit = (world.units ?? []).find(u => u.uid === uid);
    if (!unit)
        throw Error(`${argv[1]} has no unit ${uid} (its units: ${(world.units ?? []).map(u => u.uid).join(', ') || 'none'})`);
    if (!unit.calibration)
        throw Error(`unit ${uid} names no calibration: give it one in the world (calibration="${uid}.calibration.tsx"), and the run writes the camera there`);
    const scene = await twinSceneAt(worldFile, world);
    if (!scene)
        throw Error(`${argv[1]} has no model with a scene: its twin steps its model's scene (model="model.3d.tsx")`);
    const robot = (scene.robots ?? []).find(r => !flag(argv, 'robot') || r.id === flag(argv, 'robot'));
    if (!robot)
        throw Error(`the world's scene has no robot ${flag(argv, 'robot') ?? ''} to hold the marker`);
    const readDoc = async ref => { const p = pathOf(worldFile, ref, globalDir); return readOntology(p, await readFile(p, 'utf8'), importTextAt(p, folder)); };
    const cameraDefinition = await readDoc(unit.device), robotDefinition = await readDoc(robot.device);
    const poses = Number(flag(argv, 'poses') ?? 16), seed = Number(flag(argv, 'seed') ?? 1);
    const terms = flag(argv, 'distortion'), distortion = terms === undefined ? undefined : terms === 'none' ? [] : terms.split(',').map(s => s.trim()).filter(Boolean);
    const out = await runCameraCalibration(folderSink(path.dirname(worldFile)), { world, worldRef: `../../${path.basename(worldFile)}`, scene, camera: uid, channel: flag(argv, 'channel') ?? null, robot: robot.id, cameraDefinition, robotDefinition, poses, seed, ...(distortion ? { distortion } : {}), principal: flag(argv, 'by') ?? 'person:local', replica: 'calibrate', now: () => new Date(now()).toISOString() });
    const calFile = pathOf(worldFile, unit.calibration, globalDir);
    const camera = { ...out.camera, run: refFrom(calFile, path.join(path.dirname(worldFile), out.camera.run)) };
    const doc = await writeCameraCalibration(calFile, { device: globalPathOf(unit.device) !== null ? unit.device : refFrom(calFile, pathOf(worldFile, unit.device, globalDir)), camera, folder });
    const result = { file: path.relative(process.cwd(), calFile) || calFile, run: out.run, camera: cameraSummary(camera), views: `${out.views.filter(v => v.kept).length} of ${out.views.length} kept`, problems: calibrationProblems(doc) };
    write(result);
    return { ...result, written: camera };
}

export async function calibrateCli(argv, { write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), now = () => Date.now(), globalDir = process.env.COMMANDAGI_GLOBAL_DIR ?? fileURLToPath(new URL('../../../working/home+user-commandagi+global/', import.meta.url)) } = {}) {
    const [cmd, target] = argv;
    if (cmd === 'camera' && target && !target.startsWith('--'))
        return cameraCli(argv, { write, globalDir, now });
    if (!['show', 'rezero'].includes(cmd) || !target || target.startsWith('--') || !/\.calibration\.(tsx|jsx|py|rs)$/i.test(target))
        throw Error(USAGE);
    const file = path.resolve(target), text = await readFile(file, 'utf8');
    const folder = flag(argv, 'folder'), imports = importTextAt(file, folder);
    const doc = await readOntology(file, text, imports);
    const { definition, model } = await machineOf(file, doc, globalDir, folder);
    if (cmd === 'show') {
        const age = calibrationAgeCheck(doc, { maxAgeDays: calibrationMaxAgeDays(definition), now: now() });
        const out = { file: target, device: doc.device, ...(doc.serial ? { serial: doc.serial } : {}), joints: effectiveCalibration(doc), ...(doc.cameras?.length ? { cameras: doc.cameras.map(cameraSummary) } : {}), problems: calibrationProblems(doc, model), checks: [age], rezeros: doc.rezeros.length };
        write(out);
        return out;
    }
    const zero = Number(flag(argv, 'zero'));
    if (!flag(argv, 'joint') || flag(argv, 'zero') === undefined || !Number.isFinite(zero))
        throw Error(USAGE);
    const event = { joint: flag(argv, 'joint'), zero, at: now(), by: flag(argv, 'by') ?? 'person:local', ...(flag(argv, 'reason') ? { reason: flag(argv, 'reason') } : {}) };
    const next = rezero(doc, event, model);
    await writeFile(file, await ontologyText(file, next, text, imports));
    const out = { file: target, rezero: event, joint: effectiveCalibration(next)[event.joint], checked: model ? `against ${model.name}` : 'the definition could not be read here: the joint is not checked against it' };
    write(out);
    return out;
}

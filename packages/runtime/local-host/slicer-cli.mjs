/**
 * `commandagi slicer install | status | slice`: the local slicer (./slicer.mjs) from the command line.
 *
 *   install   build the slicer's image (docker): its selfcheck slices for the Ender-3 V3 SE in the build
 *   status    whether this computer can run it, and how (native PrusaSlicer, the image, or a configured one)
 *   slice <file> [--folder F] [--device <definition>] [--profile ID] [--set name=value]… [--out FILE]
 *             slice an STL or a 3D document in code on this computer, for the printer the device definition declares
 *             (`process.print`: its build volume, nozzle and slicer bundles; default the slicer's own default, the
 *             Ender-3 V3 SE). Writes the G-code beside the file (<stem>.gcode) or to --out, and prints what the slicer
 *             said: the printer and bundle, time, filament, support, its warnings as codes, and where it ran. A resin
 *             printer's slice is an SL1 layer archive (<stem>.sl1) with its layers, resin (ml) and an estimate of time.
 *             A slicing setup (<name>.slice.tsx, .py, .rs) is run as it declares: its mesh (`source`, else `design`),
 *             its profile and overrides (`params`; --profile and --set over them), and its printer: its `device` (a
 *             definition), else the unit it runs on (`machine`: the definition the world places there); --device over
 *             both. What a 3D document imports or places is read inside the folder the run reads, as for every
 *             command: --folder, else the file's repository
 *
 * The command runs the kernels here (the local 3D design service for a 3D document's mesh, the local slicer): no
 * network. A G-code is never validated on a machine by this: the answer says `unvalidated`.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { globalPathOf } from '../../domain/world/addresses.js';
import path from 'node:path';
import { callKernel } from '../../domain/world/kernels.js';
import { importTextAt, readOntology } from './ontology.mjs';
import { onePath, readsFolder } from './paths.mjs';
import { evaluateCodePart, folderReader } from './code.mjs';
import { DESIGN_FILE } from '../../domain/world/catalogs.js';
import { readDesign } from '../../domain/world/designs.js';
import { createThreeDService, threeDOp } from './threed.mjs';
import { loadDocumentTools, threedDocument } from './threed-cli.mjs';
import { printChecks, processLimits } from '../../domain/world/dfm.js';
import { createSlicerService, installSlicer, setupMesh, sliceSetup, SLICE_SETUP, slicerDir, slicerPrinter, slicerRuntime, slicerTransport, sliceFile } from './slicer.mjs';

const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const flags = (argv, name) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] !== undefined ? [argv[i + 1]] : []));
const USAGE = 'commandagi slicer install | status | slice <file.stl | file.3d.tsx | file.slice.tsx> [--folder F] [--device <definition.tsx>] [--profile ID] [--set name=value]… [--out FILE]';

/** A file's path in the folder a run reads, or why it is not in it. */
function inFolder(base, abs) {
    const rel = path.relative(base, abs).split(path.sep).join('/');
    if (!rel || rel.startsWith('../') || path.isAbsolute(rel))
        throw Error(`${abs} is not inside the folder ${base}, which this run reads (--folder names a folder that holds both)`);
    return rel;
}
/** What a 3D document imports or places, read inside the folder the run reads; null for a file that is not there. */
const readerIn = base => folderReader(base, base, { bytes: true });

/** A ref read on this computer: a cloud://home/user-commandagi/global address of a shipped file, else a path from `base`. */
function localPath(root, base, ref) {
    if (globalPathOf(ref) !== null)
        return path.join(root, 'working/home+user-commandagi+global', globalPathOf(ref));
    if (/^[a-z]+:\/\//i.test(ref))
        throw Error(`${ref}: the command line reads a path or a cloud://home/user-commandagi/global address (a shipped file)`);
    return path.resolve(base, ref);
}

/** A device definition (a path on this computer, or a cloud://home/user-commandagi/global address of a shipped one) → its printer. */
export async function printerOf(root, device, base = process.cwd(), folder) {
    const file = localPath(root, base, device);
    return slicerPrinter(await readOntology(file, await readFile(file, 'utf8'), importTextAt(file, folder)), device);
}

/**
 * The definition a unit (`<world or design>#<uid>`, from `base`) places: its path on this computer. A design's units are
 * read as the host reads a design (its code run, readDesign).
 */
export async function unitDefinition(root, base, unit, folder) {
    const [world, uid] = String(unit).split('#');
    if (!uid)
        throw Error(`${unit} is not a unit: <world or design address>#<uid>`);
    const file = localPath(root, base, world);
    const text = await readFile(file, 'utf8').catch(() => { throw Error(`${world} does not exist`); });
    const doc = DESIGN_FILE.test(file) ? await designAt(file, text) : await readOntology(file, text, importTextAt(file, folder));
    const placed = (doc.units ?? []).find(u => u.uid === uid);
    if (!placed?.device)
        throw Error(`${world} places no unit ${uid} with a device`);
    return localPath(root, path.dirname(file), placed.device);
}

/** A design on this computer, read as the host reads one: its units by uid, each `device` as its code writes it. */
async function designAt(file, text) {
    const base = path.basename(file);
    const { runs } = await evaluateCodePart({ rel: base, read: rel => rel === base ? text : readFile(path.resolve(path.dirname(file), rel), 'utf8') });
    if (runs[0]?.error)
        throw Error(`${file}: ${runs[0].error}`);
    return readDesign(runs[0].graph, `local://cli${file}`);
}

/**
 * What one slice is, from the command line: the file to slice and its params. A slicing setup is read for its mesh,
 * profile, overrides and unit; the flags stand over what it declares. → { file, params, setup?, definition? } (the
 * printer's definition: its path, or the address --device names).
 */
export async function sliceJob(root, abs, argv) {
    const base = path.dirname(abs);
    const folder = flag(argv, 'folder');
    let definition = flag(argv, 'device') ?? null, file = abs, setup = null, profile = flag(argv, 'profile'), overrides = overridesOf(flags(argv, 'set'));
    if (SLICE_SETUP.test(abs)) {
        setup = await sliceSetup(path.basename(abs), folderReader(readsFolder(abs), base));
        file = localPath(root, base, setupMesh(setup));
        profile ??= setup.profile;
        overrides = { ...(setup.params ?? {}), ...overrides };
        // The printer: the setup's device definition, else the unit's; a setup that names both names one printer.
        const own = setup.device ? localPath(root, base, setup.device) : null;
        const placed = setup.machine?.unit ? await unitDefinition(root, base, setup.machine.unit, folder) : null;
        if (own && placed && path.resolve(own) !== path.resolve(placed))
            throw Error(`the setup's device ${setup.device} is not the device of its unit ${setup.machine.unit} (${placed}): name one printer`);
        definition ??= own ?? placed;
    }
    const printer = definition ? await printerOf(root, definition, process.cwd(), folder) : null;
    return { file, setup, definition, params: { ...(profile ? { profile } : {}), overrides, ...(printer ? { printer } : {}) } };
}

/** `--set name=value` → the slicer's overrides (numbers, and true/false). */
function overridesOf(sets) {
    const out = {};
    for (const s of sets) {
        const [name, value] = s.split('=');
        if (!name || value === undefined)
            throw Error(`--set ${s}: name=value (layerHeightMm=0.16, infillPct=30, supports=true …)`);
        out[name] = value === 'true' ? true : value === 'false' ? false : Number(value);
        if (typeof out[name] === 'number' && !Number.isFinite(out[name]))
            throw Error(`--set ${s}: the value is a number, true or false`);
    }
    return out;
}

/** An STL's triangles (binary or ASCII) as a body the manufacturability checks read: { positions, indices }. */
export function stlBody(bytes) {
    const buf = Buffer.from(bytes), positions = [];
    const binary = buf.length >= 84 && 84 + 50 * buf.readUInt32LE(80) === buf.length;
    if (binary)
        for (let i = 0, n = buf.readUInt32LE(80); i < n; i++)
            for (let v = 0; v < 3; v++)
                for (let k = 0; k < 3; k++)
                    positions.push(buf.readFloatLE(84 + 50 * i + 12 + 12 * v + 4 * k));
    else
        for (const m of buf.toString('utf8').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g))
            positions.push(Number(m[1]), Number(m[2]), Number(m[3]));
    return { positions: new Float64Array(positions), indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) };
}

/**
 * `commandagi check <name>.slice.tsx`: the setup run as it declares, with nothing written. Its part's printability on
 * the printer's `process.print` (a 3D document through the 3D kernel's `dfm` op, an STL here), and the slicer's dry
 * run: its warnings as findings, its time and material. → { report, problems } (problems: errors and checks that
 * could not run).
 */
export async function checkSliceSetup({ root, abs, rel, base: folder = readsFolder(abs), env = process.env, threeD = null, slicer = null }) {
    const base = { file: rel, kind: 'slice' };
    let job;
    try {
        job = await sliceJob(root, abs, ['--folder', folder]);
    }
    catch (e) {
        return { report: { ...base, error: e.message }, problems: 1 };
    }
    const findings = [], checks = [];
    const report = { ...base, part: path.relative(path.dirname(abs), job.file).split(path.sep).join('/'), printer: job.params.printer?.name ?? null, profile: job.params.profile ?? null, overrides: job.params.overrides, checks, findings };
    // Printability: the part on the printer's own limits.
    try {
        if (!job.definition)
            throw Error('the setup names no printer: <slice device> (a definition), or a unit (<machine unit>) whose definition declares one');
        const file = localPath(root, process.cwd(), job.definition);
        const limits = processLimits(await readOntology(file, await readFile(file, 'utf8'), importTextAt(file, folder)), 'print');
        if (!limits)
            throw Error(`${job.definition} declares no print limits (process.print)`);
        let dfm;
        if (/\.stl$/i.test(job.file))
            dfm = printChecks({ part: path.basename(job.file), bodies: [stlBody(await readFile(job.file))] }, limits);
        else {
            const exitCode = process.exitCode;
            try {
                dfm = await threedDocument('dfm', ['dfm', inFolder(folder, job.file), '--folder', folder, '--process', 'print', '--device', file], { root, env, write: () => { }, ...(threeD ? { service: threeD } : {}) });
            }
            finally {
                process.exitCode = exitCode;
            }
        }
        for (const f of dfm.findings.filter(x => x.status !== 'pass'))
            findings.push({ check: 'printability', rule: f.check, severity: f.status === 'fail' ? 'error' : 'warning', message: f.message, data: { value: f.value, limit: f.limit, unit: f.unit, where: f.where } });
        checks.push({ id: 'printability', status: dfm.verdict === 'pass' ? 'passed' : dfm.verdict === 'fail' ? 'failed' : 'warned' });
    }
    catch (e) {
        checks.push({ id: 'printability', status: 'skipped', reason: e.message });
    }
    // The slicer's dry run: nothing is written.
    const service = threeD ?? createThreeDService({ root, env }), kernel = slicer ?? createSlicerService({ root, env, output: process.stderr });
    try {
        const sliced = await sliceFile({
            file: { name: inFolder(folder, job.file), bytes: new Uint8Array(await readFile(job.file)) },
            read: readerIn(folder),
            kernel: async (route, body) => { const { docText, ...rest } = body ?? {}; return threeDOp(service, route.replace(/^\//, ''), docText, rest); },
            tools: loadDocumentTools,
            slice: (op, files, p) => callKernel({ kernel: 'slicer', op, files, params: p, places: ['local'], at: { local: slicerTransport(kernel) } }),
            params: job.params,
        });
        const { warnings = [], ...result } = sliced.result;
        for (const w of warnings)
            findings.push({ check: 'slice', rule: `slicer.${w.code}`, severity: 'warning', message: w.text });
        report.slice = { ...result, ran: sliced.ran };
        checks.push({ id: 'slice', status: warnings.length ? 'warned' : 'passed' });
    }
    catch (e) {
        checks.push({ id: 'slice', status: 'skipped', reason: e.message });
    }
    finally {
        if (!threeD)
            service.close?.();
        if (!slicer)
            kernel.close();
    }
    report.errors = findings.filter(f => f.severity === 'error').length;
    report.warnings = findings.length - report.errors;
    return { report, problems: report.errors + checks.filter(c => c.status === 'skipped').length };
}

export async function slicerCli(argv, { root, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), env = process.env, threeD = null, slicer = null } = {}) {
    const [cmd = 'status'] = argv, dir = slicerDir(root);
    if (cmd === 'status')
        return write({ dir, ...slicerRuntime({ dir, env }) });
    if (cmd === 'install') {
        const { tag } = await installSlicer({ root, output: process.stderr });
        return write({ dir, installed: tag });
    }
    if (cmd !== 'slice')
        throw Error(USAGE);
    const target = onePath(argv, 'slicer slice', { skip: 1 });
    if (!target)
        throw Error(USAGE);
    const { file: abs, setup, params } = await sliceJob(root, path.resolve(target), argv);
    // The folder the slice reads, as every command's: --folder, else the file's repository (paths.mjs readsFolder).
    const base = path.resolve(flag(argv, 'folder') ?? readsFolder(path.resolve(target)));
    const service = threeD ?? createThreeDService({ root, env }), kernel = slicer ?? createSlicerService({ root, env, output: process.stderr });
    try {
        const sliced = await sliceFile({
            file: { name: inFolder(base, abs), bytes: new Uint8Array(await readFile(abs)) },
            read: readerIn(base),
            kernel: async (route, body) => { const { docText, ...rest } = body ?? {}; return threeDOp(service, route.replace(/^\//, ''), docText, rest); },
            tools: loadDocumentTools,
            slice: (op, files, p) => callKernel({ kernel: 'slicer', op, files, params: p, places: ['local'], at: { local: slicerTransport(kernel) } }),
            params,
        });
        // The answer is written beside the setup (or the part): <stem>.gcode, or a resin printer's <stem>.sl1.
        const named = setup ? path.resolve(target) : abs, ext = sliced.sl1 ? 'sl1' : 'gcode';
        const out = path.resolve(flag(argv, 'out') ?? path.join(path.dirname(named), `${path.basename(named).replace(/\.(stl|3d\.(tsx|jsx|py|rs)|slice\.(tsx|jsx|py|rs))$/i, '')}.${ext}`));
        await writeFile(out, sliced.sl1 ?? sliced.gcode);
        const { warnings, ...result } = sliced.result;
        const answer = { ...(setup ? { setup: named } : {}), file: abs, [ext]: out, ...result, ...(warnings ? { warnings } : {}), ran: sliced.ran };
        write(answer);
        return answer;
    }
    finally {
        if (!threeD)
            service.close?.();
        if (!slicer)
            kernel.close();
    }
}

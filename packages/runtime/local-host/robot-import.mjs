/**
 * A robot's URDF, xacro or MJCF as a device definition (docs/devices.md § a robot from its URDF or MJCF):
 * `commandagi robot import`, the host's `POST /fs/robot-import` (the Files explorer's and a pane's "open as robot") and
 * the tests run it. The CAD pipeline's scripts/workbench/cad/robot_import.py reads the robot as MuJoCo reads it, copies
 * its files into `devices/<name>/source/`, writes the model (`assets/model.glb`, or `model.local.glb` when its licence
 * does not let it be passed on) and prints the definition; this module writes that as `devices/<name>/definition.tsx`,
 * code (./ontology.mjs), and nothing else.
 *
 * Its Python, first found wins: COMMANDAGI_CAD_PYTHON (a command, split on spaces); `python3` when it imports what
 * scripts/workbench/cad/requirements.txt names; `uv run --with-requirements` that file (uv installs them once, in its
 * cache).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ontologyText } from './ontology.mjs';
import { checkInertials } from '../../domain/world/pose.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** The CAD pipeline's folder in an installation (the checkout or the staged host tree). */
export const cadDir = (root = ROOT) => path.join(root, 'scripts', 'workbench', 'cad');
const MODULES = 'import mujoco, trimesh, scipy, fast_simplification, xacro, collada';

/** The command that runs the CAD pipeline's Python here, or a refusal that says what to install. */
export function cadPython({ root = ROOT, env = process.env, spawnSyncImpl = spawnSync } = {}) {
    if (env.COMMANDAGI_CAD_PYTHON?.trim())
        return env.COMMANDAGI_CAD_PYTHON.trim().split(/\s+/);
    const ok = (cmd, args) => spawnSyncImpl(cmd, args, { env, stdio: 'ignore', timeout: 30000 }).status === 0;
    if (ok('python3', ['-c', MODULES]))
        return ['python3'];
    if (ok('uv', ['--version']))
        return ['uv', 'run', '-q', '--no-project', '--with-requirements', path.join(cadDir(root), 'requirements.txt'), 'python'];
    throw Object.assign(Error(`importing a robot needs Python with the CAD pipeline's packages (pip install -r ${path.join(cadDir(root), 'requirements.txt')}) or uv (https://docs.astral.sh/uv/)`), { status: 501 });
}

/** A folder name from a robot's name: lower case letters, digits and -. */
export const robotSlug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'robot';

/** The name a robot's file gives it (URDF `<robot name>`, MJCF `<mujoco model>`), else its file name's stem. */
export async function robotName(file) {
    const text = (await readFile(file, 'utf8')).slice(0, 65536);
    const m = /<mujoco[^>]*\smodel="([^"]+)"/.exec(text) ?? /<robot[^>]*\sname="([^"]+)"/.exec(text);
    return m && !m[1].includes('$') ? m[1] : path.basename(file).split('.')[0];
}

const FLAGS = { gripper: '--gripper', tip: '--tip', maxVelocity: '--max-velocity', floating: '--floating', sourceUrl: '--source-url', manufacturer: '--manufacturer', publisher: '--publisher', license: '--license', fidelity: '--fidelity', retrieved: '--retrieved' };

/**
 * Import the robot `file` (a path) into `<into>/devices/<name>/`. `name` names the definition and, as a slug, its
 * folder (default: the robot's own name); `free` takes the next free name (`-2`, `-3` …) instead of refusing one that is taken. `options`:
 * { gripper, noGripper, tip, maxVelocity, floating, decompose, xacroArgs (`name=value` strings), sourceUrl, manufacturer, publisher, license,
 * redistributable, fidelity, retrieved } (robot_import.py's flags). A failed import leaves no folder behind.
 * → { definition (its path), folder, name, kind, files, simulated, why?, chain?, gripper?, held?, tip?, physics? }: `physics`
 * is each dynamics channel's inertial check (`checkInertials`: errors for a tensor no body has, warnings for a mass the
 * volume cannot hold).
 */
export async function importRobot({ file, into, name = null, free = false, options = {}, root = ROOT, env = process.env, spawnImpl = spawn, python = null }) {
    const src = path.resolve(file);
    if (!existsSync(src))
        throw Object.assign(Error(`${file}: no such file`), { status: 404 });
    const devices = path.join(path.resolve(into), 'devices');
    let slug = robotSlug(name ?? await robotName(src)), n = 1;
    while (existsSync(path.join(devices, slug + (n > 1 ? `-${n}` : '')))) {
        if (!free)
            throw Object.assign(Error(`${path.join(devices, slug)} is there already: give the import another --name`), { status: 409 });
        n++;
    }
    const folder = path.join(devices, slug + (n > 1 ? `-${n}` : ''));
    const args = [path.join(cadDir(root), 'robot_import.py'), src, folder, ...(name ? ['--name', name] : [])];
    for (const [k, flag] of Object.entries(FLAGS))
        if (options[k] !== undefined && options[k] !== null && options[k] !== '')
            args.push(flag, String(options[k]));
    for (const a of options.xacroArgs ?? [])
        args.push('--xacro-arg', a);
    for (const [k, flag] of [['noGripper', '--no-gripper'], ['decompose', '--decompose'], ['redistributable', '--redistributable']])
        if (options[k])
            args.push(flag);
    const [cmd, ...pre] = python ?? cadPython({ root, env });
    await mkdir(devices, { recursive: true });
    const { code, out, err } = await new Promise((resolve, reject) => {
        const child = spawnImpl(cmd, [...pre, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { err += d; });
        child.on('error', reject);
        child.on('close', code => resolve({ code, out, err }));
    });
    try {
        if (code !== 0)
            throw Object.assign(Error(err.trim().split('\n').filter(Boolean).pop() ?? `robot_import.py exited ${code}`), { status: 422 });
        const [doc, summary] = out.trim().split('\n').map(l => JSON.parse(l));
        const definition = path.join(folder, 'definition.tsx');
        await writeFile(definition, await ontologyText(definition, doc, ''));
        // The URDF's inertials are the usual wrong part (docs/devices.md § inertial checks): report them, never refuse the import.
        const physics = (doc.channels ?? []).filter(c => c.dynamics).map(c => ({ channel: c.id, ...checkInertials(c.dynamics) }));
        return { definition, folder, name: doc.name, ...summary.import, ...(physics.length ? { physics } : {}) };
    }
    catch (e) {
        await rm(folder, { recursive: true, force: true });
        throw e;
    }
}

/** `commandagi robot import <file> [--into DIR] [--name N] [flags]`: prints what it imported, as JSON. */
export async function robotCli(argv, { write = o => process.stdout.write(JSON.stringify(o, null, 2) + '\n'), cwd = process.cwd() } = {}) {
    const [verb, file, ...rest] = argv;
    if (verb !== 'import' || !file)
        throw Error(USAGE);
    const options = {}, keys = Object.fromEntries(Object.entries(FLAGS).map(([k, f]) => [f, k]));
    let into = cwd, name = null;
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--into')
            into = rest[++i];
        else if (a === '--name')
            name = rest[++i];
        else if (keys[a])
            options[keys[a]] = rest[++i];
        else if (a === '--xacro-arg')
            (options.xacroArgs ??= []).push(rest[++i]);
        else if (a === '--no-gripper')
            options.noGripper = true;
        else if (a === '--decompose')
            options.decompose = true;
        else if (a === '--redistributable')
            options.redistributable = true;
        else
            throw Error(`unknown flag ${a}\n${USAGE}`);
    }
    const made = await importRobot({ file: path.resolve(cwd, file), into: path.resolve(cwd, into), name, options });
    write(made);
    return made;
}

export const USAGE = `commandagi robot import <file.urdf | file.xacro | file.xml> [--into DIR] [--name N] [--gripper JOINT | --no-gripper]
    [--tip LINK] [--max-velocity RAD_S] [--floating LINK] [--decompose] [--xacro-arg NAME=VALUE ...] [--source-url URL] [--manufacturer M]
    [--publisher P] [--license L] [--redistributable] [--fidelity manufacturer-cad|open-hardware-cad|community-cad]`;

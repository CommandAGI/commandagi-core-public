/**
 * The flow kernel on this computer: OpenFOAM (OpenCFD's run image) in a container, a case written into a folder the
 * caller names, its logs kept beside it, and the answer judged by the credibility checks
 * (packages/domain/world/flow.js; docs/engineering.md § flow). The solver's "converged" message never decides.
 *
 *   runCase({ dir, image, cpus, script })      run a shell script in the image on the case folder → its exit code
 *   pipeBenchmark({ dir, image, cpus, ... })   the laminar pipe (Hagen–Poiseuille) at three mesh levels → the checks
 *   ductStudy({ dir, study, ... })             a part's channel from STL files (snappyHexMesh, k-ω SST) at three levels:
 *                                              one or more inlets and outlets, and the field on a plane
 *   flowTransport({ image, cpus })             the flow kernel on the kernel contract (`solve`), run in this process: the
 *                                              `local` place of `kernels.flow.place`
 *
 * The container has no network and runs as this user, at the lowest priority. Nothing here retries.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, readdir, copyFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSolverLog, parseCheckMesh, parseFlowRates, parseYPlus, flowChecks, flowPatchesProblem } from '../../domain/world/flow.js';
import { verdictOf } from '../../domain/world/dfm.js';

export const FLOW_IMAGE = 'opencfd/openfoam-run:2606';

/** Whether docker and the image are here → null, or why not. */
export function flowUnavailable(image = FLOW_IMAGE) {
    const v = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', image], { encoding: 'utf8' });
    if (v.error)
        return `docker is not on this computer (${v.error.code})`;
    if (v.status !== 0)
        return `the image ${image} is not here: docker pull ${image}`;
    return null;
}

/** OpenFOAM's own environment, loaded before a case's script: the image's shell, and the image's place inside it. */
const PRELUDE = 'set +u; . "$(ls -d /usr/lib/openfoam/openfoam*/etc/bashrc | head -1)"; set -e';

/** Run `script` and keep the end of what it printed → { code, ms, tail }. */
function spawnScript(command, args, options, signal) {
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
        const p = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], signal, ...options });
        let tail = '';
        const keep = d => { tail = (tail + d).slice(-8000); };
        p.stdout.on('data', keep);
        p.stderr.on('data', keep);
        p.on('error', reject);
        p.on('close', code => resolve({ code, ms: Date.now() - t0, tail }));
    });
}

/** Run `script` (bash, OpenFOAM's environment loaded) in the image with `dir` as /case → { code, ms }. */
export function runCase({ dir, image = FLOW_IMAGE, cpus = 1, script, signal }) {
    const args = ['run', '--rm', '--network', 'none', '--cpus', String(cpus), '--user', `${os.userInfo().uid}:${os.userInfo().gid}`,
        '-e', 'HOME=/tmp', '-v', `${path.resolve(dir)}:/case`, '--entrypoint', '/bin/bash', image, '-c', `${PRELUDE}; cd /case\n${script}`];
    return spawnScript('nice', ['-n', '19', 'docker', ...args], {}, signal);
}

/**
 * Run `script` in this process's own OpenFOAM (`dir` as its working folder) → { code, ms, tail }: the same script
 * `runCase` runs in the image here, for the flow kernel's own container (`deployments/workloads/kernels/flow`, the engineering worker's FlowSolver),
 * where docker is not there to nest. Nothing is retried.
 */
export function runCaseHere({ dir, script, signal }) {
    return spawnScript('/bin/bash', ['-c', `${PRELUDE}\n${script}`], { cwd: path.resolve(dir), env: { ...process.env, HOME: process.env.HOME ?? '/tmp' } }, signal);
}

// ── reading a finished case ───────────────────────────────────────────────────────────────────────────────────────

/** The latest time folder of a case (a number other than 0). */
async function latestTime(dir) {
    const times = (await readdir(dir)).filter(n => /^[\d.eE+-]+$/.test(n) && Number(n) > 0).sort((a, b) => Number(a) - Number(b));
    return times.at(-1) ?? null;
}

/** An ASCII OpenFOAM field's internal values: scalars → numbers, vectors → [x, y, z]. */
export function internalField(text) {
    const m = /internalField\s+nonuniform\s+List<(scalar|vector)>\s*(\d+)\s*\(/.exec(text);
    if (!m) {
        const u = /internalField\s+uniform\s+([^;]+);/.exec(text);
        return u ? { uniform: u[1].trim() } : null;
    }
    const body = text.slice(m.index + m[0].length);
    const n = Number(m[2]);
    if (m[1] === 'scalar') {
        const vals = body.split(/\s+/).filter(Boolean).slice(0, n).map(Number);
        return vals;
    }
    return [...body.matchAll(/\(([^()]+)\)/g)].slice(0, n).map(v => v[1].trim().split(/\s+/).map(Number));
}

/** A function object's time series (`postProcessing/<name>/0/<file>.dat`) → [[time, …values]]. */
async function series(dir, name) {
    const base = path.join(dir, 'postProcessing', name, '0');
    if (!existsSync(base))
        return [];
    const file = (await readdir(base)).find(f => f.endsWith('.dat'));
    if (!file)
        return [];
    return (await readFile(path.join(base, file), 'utf8')).split('\n').filter(l => l && !l.startsWith('#')).map(l => l.trim().split(/\s+/).map(Number));
}

const read = (dir, name) => readFile(path.join(dir, name), 'utf8').catch(() => '');

// ── the laminar pipe ──────────────────────────────────────────────────────────────────────────────────────────────

const header = (cls, object) => `FoamFile { version 2.0; format ascii; class ${cls}; object ${object}; }\n`;

/** A wedge of a round pipe along x (axisymmetric), `nx` × `nr` cells, uniform inlet, laminar. */
export function pipeCase({ length, radius, velocity, nu, nx, nr, iterations = 3000 }) {
    const a = 2.5 * Math.PI / 180, c = radius * Math.cos(a), s = radius * Math.sin(a);
    return {
        'system/blockMeshDict': header('dictionary', 'blockMeshDict') + `scale 1;
vertices ( (0 0 0) (${length} 0 0) (${length} ${c} ${s}) (0 ${c} ${s}) (${length} ${c} ${-s}) (0 ${c} ${-s}) );
blocks ( hex (0 1 4 5 0 1 2 3) (${nx} ${nr} 1) simpleGrading (1 1 1) );
edges ( arc 2 4 (${length} ${radius} 0) arc 3 5 (0 ${radius} 0) );
boundary
(
    inlet { type patch; faces ((0 5 3 0)); }
    outlet { type patch; faces ((1 2 4 1)); }
    wall { type wall; faces ((5 4 2 3)); }
    front { type wedge; faces ((0 1 2 3)); }
    back { type wedge; faces ((0 5 4 1)); }
);
`,
        'system/controlDict': header('dictionary', 'controlDict') + `application simpleFoam; startFrom latestTime; startTime 0; stopAt endTime;
endTime ${iterations}; deltaT 1; writeControl timeStep; writeInterval ${iterations}; purgeWrite 0; writeFormat ascii;
writePrecision 10; writeCompression off; timeFormat general; timePrecision 6; runTimeModifiable false;
functions
{
    inletPressure
    {
        type surfaceFieldValue; libs (fieldFunctionObjects); writeControl timeStep; writeInterval 1; log false;
        writeFields false; regionType patch; name inlet; operation areaAverage; fields (p);
    }
}
`,
        'system/fvSchemes': header('dictionary', 'fvSchemes') + `ddtSchemes { default steadyState; }
gradSchemes { default Gauss linear; }
divSchemes { default none; div(phi,U) bounded Gauss linearUpwind grad(U); div((nuEff*dev2(T(grad(U))))) Gauss linear; }
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }
`,
        'system/fvSolution': header('dictionary', 'fvSolution') + `solvers
{
    p { solver GAMG; smoother GaussSeidel; tolerance 1e-10; relTol 0.05; }
    U { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-12; relTol 0.1; }
}
// Only p stops the run: the wedge's Uz residual is noise (flow.js residualCheck), and U follows p here.
SIMPLE { nNonOrthogonalCorrectors 0; consistent yes; residualControl { p 1e-9; } }
relaxationFactors { equations { U 0.9; } }
`,
        'constant/transportProperties': header('dictionary', 'transportProperties') + `transportModel Newtonian;\nnu ${nu};\n`,
        'constant/turbulenceProperties': header('dictionary', 'turbulenceProperties') + 'simulationType laminar;\n',
        '0/U': header('volVectorField', 'U') + `dimensions [0 1 -1 0 0 0 0];
internalField uniform (0 0 0);
boundaryField
{
    inlet { type fixedValue; value uniform (${velocity} 0 0); }
    outlet { type zeroGradient; }
    wall { type noSlip; }
    front { type wedge; }
    back { type wedge; }
}
`,
        '0/p': header('volScalarField', 'p') + `dimensions [0 2 -2 0 0 0 0];
internalField uniform 0;
boundaryField
{
    inlet { type zeroGradient; }
    outlet { type fixedValue; value uniform 0; }
    wall { type zeroGradient; }
    front { type wedge; }
    back { type wedge; }
}
`,
    };
}

/** Write a case's files (`{ 'system/blockMeshDict': text, … }`) into `dir`. */
export async function writeCase(dir, files) {
    for (const [name, text] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
        await writeFile(path.join(dir, name), text);
    }
}

/** Least-squares slope of p(x) over the cells with x in [x0, x1], weighted by volume: the developed pressure gradient. */
function slope(xs, ps, vs, x0, x1) {
    let sw = 0, sx = 0, sp = 0, sxx = 0, sxp = 0;
    xs.forEach((x, i) => {
        if (x < x0 || x > x1)
            return;
        const w = vs[i];
        sw += w; sx += w * x; sp += w * ps[i]; sxx += w * x * x; sxp += w * x * ps[i];
    });
    return (sw * sxp - sx * sp) / (sw * sxx - sx * sx);
}

const SOLVE = `blockMesh > log.blockMesh 2>&1
checkMesh > log.checkMesh 2>&1 || true
simpleFoam > log.simpleFoam 2>&1
postProcess -latestTime -func writeCellCentres > log.centres 2>&1
postProcess -latestTime -func writeCellVolumes > log.volumes 2>&1
postProcess -latestTime -func 'flowRatePatch(name=inlet)' > log.in 2>&1
postProcess -latestTime -func 'flowRatePatch(name=outlet)' > log.out 2>&1
`;

/**
 * The laminar pipe benchmark: Re = U D / ν (100 by default), three meshes at a ratio of 2 in each direction. The
 * developed pressure gradient (over 50–90% of the length) is held to Hagen–Poiseuille, dp/dx = 8 ν U / R² (kinematic),
 * and judged by the checks; the GCI is of the gradient. → { levels, checks, poiseuille, error }
 */
export async function pipeBenchmark({ dir, image = FLOW_IMAGE, cpus = 1, length = 0.2, radius = 0.005, velocity = 0.1, nu = 1e-5, base = [40, 5], log = () => {} }) {
    const why = flowUnavailable(image);
    if (why)
        throw Object.assign(Error(why), { code: 'flow_unavailable' });
    const expected = 8 * nu * velocity / radius ** 2;
    const levels = [];
    for (const k of [4, 2, 1]) {
        const caseDir = path.join(dir, `level-${k}x`);
        await writeCase(caseDir, pipeCase({ length, radius, velocity, nu, nx: base[0] * k, nr: base[1] * k }));
        log(`level ${k}x: ${base[0] * k} × ${base[1] * k} cells`);
        const ran = await runCase({ dir: caseDir, image, cpus, script: SOLVE });
        if (ran.code !== 0)
            throw Error(`level ${k}x: the case failed (exit ${ran.code}); logs in ${caseDir}\n${ran.tail}`);
        levels.push({ k, dir: caseDir, ms: ran.ms, ...(await readLevel(caseDir, { length })) });
    }
    const study = { part: 'laminar pipe', inlets: ['inlet'], outlets: ['outlet'], wallModel: 'laminar', dims: 2, residualFields: ['Ux', 'Uy', 'p'] };
    const checks = flowChecks(levels, study);
    const fine = levels[0].quantities.dpdx, error = Number.isFinite(fine) ? Math.abs(fine - expected) / expected : null;
    // The benchmark's own check: the finest mesh against the exact answer, within 1%.
    checks.findings.push({ check: 'flow.benchmark.poiseuille', status: error === null ? 'unknown' : error <= 0.01 ? 'pass' : 'fail', value: error, limit: 0.01, unit: 'relative', where: [], message: error === null ? 'no pressure gradient was read' : `dp/dx ${fine.toPrecision(5)} against Hagen–Poiseuille ${expected.toPrecision(5)} m/s²: ${(error * 100).toPrecision(3)}% off` });
    checks.verdict = verdictOf(checks.findings);
    return { expected, levels: levels.map(({ dir: d, ...l }) => ({ dir: d, k: l.k, cells: l.mesh.cells, ms: l.ms, dpdx: l.quantities.dpdx, iterations: l.solver.iterations, converged: l.solver.converged })), checks, error };
}

/** One finished pipe level → the inputs of flowChecks. */
async function readLevel(dir, { length }) {
    const time = await latestTime(dir);
    const solver = parseSolverLog(await read(dir, 'log.simpleFoam'));
    const mesh = parseCheckMesh(await read(dir, 'log.checkMesh'));
    const flows = { ...parseFlowRates(await read(dir, 'log.in')), ...parseFlowRates(await read(dir, 'log.out')) };
    let dpdx = null;
    if (time) {
        const C = internalField(await read(dir, `${time}/C`)), p = internalField(await read(dir, `${time}/p`)), V = internalField(await read(dir, `${time}/V`));
        if (Array.isArray(C) && Array.isArray(p) && Array.isArray(V))
            dpdx = -slope(C.map(c => c[0]), p, V, 0.5 * length, 0.9 * length);
    }
    const inlet = (await series(dir, 'inletPressure')).map(r => r[1]);
    return { solver, mesh, flows, yPlus: {}, quantities: { dpdx }, history: inlet.length ? { pressureDrop: inlet } : {} };
}

// ── a part's channel from STL ────────────────────────────────────────────────────────────────────────────────────

/**
 * The plane a duct's field is shown on: through the point inside the fluid, normal to the block's shortest side, so
 * the plane holds the channel's length. → { point, normal }
 */
export function fieldPlane(bounds, inside) {
    const ext = [0, 1, 2].map(i => bounds[1][i] - bounds[0][i]);
    const axis = ext.indexOf(Math.min(...ext));
    return { point: inside, normal: [0, 1, 2].map(i => (i === axis ? 1 : 0)) };
}

/**
 * What is read from a solved case, as one dictionary of function objects (`postProcess -dict system/readings`): the
 * flow rate through every inlet and outlet, the mean pressure on every inlet, and p and U on the field's plane (VTK's
 * classic ASCII format, `postProcessing/cut/<time>/plane.vtk`).
 */
function readingsDict(patches, plane) {
    const value = (name, patch, operation, field) => `    ${name} { type surfaceFieldValue; libs (fieldFunctionObjects); log true; writeFields false; regionType patch; name ${patch}; operation ${operation}; fields (${field}); }`;
    const v = a => `(${a.join(' ')})`;
    return header('dictionary', 'readings') + `functions
{
${patches.filter(p => p.role !== 'wall').map(p => value(`flow_${p.name}`, p.name, 'sum', 'phi')).join('\n')}
${patches.filter(p => p.role === 'inlet').map(p => value(`pressure_${p.name}`, p.name, 'areaAverage', 'p')).join('\n')}
    cut
    {
        type surfaces; libs (sampling); surfaceFormat vtk; formatOptions { vtk { format ascii; legacy true; precision 9; } }
        fields (p U); interpolationScheme cellPoint;
        surfaces { plane { type cuttingPlane; point ${v(plane.point)}; normal ${v(plane.normal)}; interpolate true; } }
    }
}
`;
}

/** Each inlet's `areaAverage(<inlet>) of p = …` in a postProcess log → { <inlet>: p }. */
export function parseInletPressures(text) {
    const out = {};
    for (const [, patch, v] of String(text).matchAll(/areaAverage\(([\w.-]+)\) of p = ([\d.eE+-]+)/g))
        out[patch] = Number(v);
    return out;
}

/** The inlets' pressures as one value: their mean weighted by each inlet's area (`area`, m²; equal weights without). */
export function meanInletPressure(pressures, inlets) {
    let sw = 0, s = 0;
    for (const p of inlets) {
        const v = pressures[p.name], w = p.area > 0 ? p.area : 1;
        if (!Number.isFinite(v))
            return null;
        sw += w;
        s += w * v;
    }
    return sw ? s / sw : null;
}

/**
 * An ASCII polydata in VTK's classic file format (what OpenFOAM's `surfaces` function object writes) → { positions,
 * triangles, fields }: its points (flat x, y, z), its polygons as triangles (a fan from each polygon's first point) and
 * its point data by name (flat, `components` values per point).
 */
export function parseVtkPolydata(text) {
    const tokens = String(text).split(/\s+/).filter(Boolean);
    let i = 0;
    const numbers = n => {
        const out = new Array(n);
        for (let k = 0; k < n; k++)
            out[k] = Number(tokens[i++]);
        return out;
    };
    let positions = [], triangles = [];
    const fields = {};
    while (i < tokens.length) {
        const t = tokens[i++];
        if (t === 'POINTS') {
            const n = Number(tokens[i]);
            i += 2;
            positions = numbers(3 * n);
        }
        else if (t === 'POLYGONS') {
            const n = Number(tokens[i]);
            i += 2;
            for (let k = 0; k < n; k++) {
                const ids = numbers(Number(tokens[i++]));
                for (let j = 1; j + 1 < ids.length; j++)
                    triangles.push(ids[0], ids[j], ids[j + 1]);
            }
        }
        else if (t === 'POINT_DATA') {
            i++;
            if (tokens[i] === 'FIELD') {
                const count = Number(tokens[i + 2]);
                i += 3;
                for (let f = 0; f < count; f++) {
                    const [name, comps, n] = [tokens[i], Number(tokens[i + 1]), Number(tokens[i + 2])];
                    i += 4;
                    fields[name] = numbers(comps * n);
                }
            }
        }
    }
    return { positions, triangles, fields };
}

/**
 * The field of a finished case on its plane, as the study mode shows it (`evidence/field.json`): positions in the
 * part's millimetres, triangles, the kinematic pressure (m²/s²) and the velocity (m/s, flat x, y, z) at each point.
 * null when the case wrote no plane.
 */
export async function caseField(dir, plane) {
    const time = await latestTime(dir);
    const file = time ? path.join(dir, 'postProcessing', 'cut', time, 'plane.vtk') : null;
    if (!file || !existsSync(file))
        return null;
    const { positions, triangles, fields } = parseVtkPolydata(await readFile(file, 'utf8'));
    if (!positions.length || !fields.p || !fields.U)
        return null;
    return { units: 'mm', quantities: { pressure: 'm²/s²', velocity: 'm/s' }, plane, positions: positions.map(x => +(x * 1000).toPrecision(9)), triangles, pressure: fields.p, velocity: fields.U };
}

/**
 * A duct study from STL: the background block covers the STL's box, snappyHexMesh cuts it, k-ω SST; each inlet at its
 * velocity, each outlet at pressure 0. `study` (paths relative to `from`): { patches: [{ name, role: inlet | outlet |
 * wall, stl, velocity? ([vx, vy, vz] m/s, into the body), area? (m²) }], nu, bounds: [[x0, y0, z0], [x1, y1, z1]],
 * inside: [x, y, z], cells (at the coarsest level), levels: [1, 2, 4] (refinement multipliers of the cells), iterations?,
 * wallModel: 'wall-functions' | 'resolved' }. The pressure drop is the inlets' area-weighted mean pressure. → { levels
 * (finest first), checks, field (the finest level's, on `fieldPlane`) }
 */
export async function ductStudy({ dir, from, study, image = FLOW_IMAGE, cpus = 1, log = () => {}, run = null }) {
    const problem = flowPatchesProblem(study.patches);
    if (problem)
        throw Error(problem);
    // `run` is another way to run a case (this container's own OpenFOAM, `runCaseHere`); without one, the image here.
    const solve = run ?? ((o) => runCase({ ...o, image, cpus }));
    if (!run) {
        const why = flowUnavailable(image);
        if (why)
            throw Object.assign(Error(why), { code: 'flow_unavailable' });
    }
    const inlets = study.patches.filter(p => p.role === 'inlet'), outlets = study.patches.filter(p => p.role === 'outlet'), walls = study.patches.filter(p => p.role === 'wall');
    const plane = fieldPlane(study.bounds, study.inside);
    const levels = [];
    const mults = [...(study.levels ?? [1, 2, 4])].sort((a, b) => b - a);
    for (const k of mults) {
        const caseDir = path.join(dir, `level-${k}x`);
        await mkdir(path.join(caseDir, 'constant/triSurface'), { recursive: true });
        for (const p of study.patches)
            await copyFile(path.resolve(from, p.stl), path.join(caseDir, 'constant/triSurface', `${p.name}.stl`));
        await writeCase(caseDir, { ...ductCase({ ...study, cells: study.cells.map(n => n * k) }), 'system/readings': readingsDict(study.patches, plane) });
        log(`level ${k}x`);
        const ran = await solve({ dir: caseDir, script: `blockMesh > log.blockMesh 2>&1
${walls.map(w => `surfaceCheck constant/triSurface/${w.name}.stl > log.surfaceCheck.${w.name} 2>&1 || true`).join('\n')}
snappyHexMesh -overwrite > log.snappyHexMesh 2>&1
checkMesh > log.checkMesh 2>&1 || true
simpleFoam > log.simpleFoam 2>&1
simpleFoam -postProcess -latestTime -func yPlus > log.yplus 2>&1
postProcess -latestTime -dict system/readings -fields '(p U phi)' > log.readings 2>&1
` });
        if (ran.code !== 0)
            throw Error(`level ${k}x: the case failed (exit ${ran.code}); logs in ${caseDir}\n${ran.tail}`);
        const solver = parseSolverLog(await read(caseDir, 'log.simpleFoam'));
        const mesh = parseCheckMesh(await read(caseDir, 'log.checkMesh'));
        const readings = await read(caseDir, 'log.readings');
        const flows = parseFlowRates(readings);
        const yPlus = parseYPlus(await read(caseDir, 'log.yplus'));
        const pressures = parseInletPressures(readings);
        // The steadiness history: each inlet's pressure at every iteration, weighted as the drop is.
        const series_ = await Promise.all(inlets.map(p => series(caseDir, `inletPressure_${p.name}`).then(rows => rows.map(r => r[1]))));
        const n = Math.min(...series_.map(s => s.length));
        const history = n > 0 ? Array.from({ length: n }, (_, j) => meanInletPressure(Object.fromEntries(inlets.map((p, q) => [p.name, series_[q][j]])), inlets)) : [];
        levels.push({ k, dir: caseDir, ms: ran.ms, solver, mesh, flows, yPlus, pressures, quantities: { pressureDrop: meanInletPressure(pressures, inlets) }, history: history.length ? { pressureDrop: history } : {} });
    }
    const checks = flowChecks(levels, { part: study.part ?? null, inlets: inlets.map(p => p.name), outlets: outlets.map(p => p.name), wallModel: study.wallModel ?? 'wall-functions', walls: walls.map(p => p.name), dims: 3 });
    const onPlane = await caseField(levels[0].dir, plane);
    return { levels: levels.map(l => ({ dir: l.dir, k: l.k, cells: l.mesh.cells, ms: l.ms, pressureDrop: l.quantities.pressureDrop, pressures: l.pressures, flows: l.flows, iterations: l.solver.iterations, converged: l.solver.converged })), checks, field: onPlane };
}

/** The case files of a duct study (each patch's STL goes in constant/triSurface/<name>.stl beside them). */
export function ductCase({ bounds, cells, inside, nu, patches, iterations = 3000, turbulence = { k: 1e-3, omega: 1 } }) {
    const [[x0, y0, z0], [x1, y1, z1]] = bounds;
    const v = (x, y, z) => `(${x} ${y} ${z})`;
    const by = (role, text) => Object.fromEntries(patches.filter(p => p.role === role).map(p => [p.name, typeof text === 'function' ? text(p) : text]));
    const conditions = (inlet, outlet, wall) => ({ ...by('inlet', inlet), ...by('outlet', outlet), ...by('wall', wall) });
    return {
        'system/blockMeshDict': header('dictionary', 'blockMeshDict') + `scale 1;
vertices ( ${v(x0, y0, z0)} ${v(x1, y0, z0)} ${v(x1, y1, z0)} ${v(x0, y1, z0)} ${v(x0, y0, z1)} ${v(x1, y0, z1)} ${v(x1, y1, z1)} ${v(x0, y1, z1)} );
blocks ( hex (0 1 2 3 4 5 6 7) (${cells.join(' ')}) simpleGrading (1 1 1) );
boundary ( background { type patch; faces ((0 3 2 1) (4 5 6 7) (0 4 7 3) (1 2 6 5) (0 1 5 4) (3 7 6 2)); } );
`,
        'system/snappyHexMeshDict': header('dictionary', 'snappyHexMeshDict') + `castellatedMesh true; snap true; addLayers false;
geometry
{
${patches.map(p => `    ${p.name}.stl { type triSurfaceMesh; name ${p.name}; }`).join('\n')}
}
castellatedMeshControls
{
    maxLocalCells 2000000; maxGlobalCells 4000000; minRefinementCells 0; nCellsBetweenLevels 2; maxLoadUnbalance 0.1;
    features ();
    refinementSurfaces
    {
${patches.map(p => `        ${p.name} { level (0 0); patchInfo { type ${p.role === 'wall' ? 'wall' : 'patch'}; } }`).join('\n')}
    }
    resolveFeatureAngle 30; refinementRegions {}; locationInMesh ${v(...inside)}; allowFreeStandingZoneFaces false;
}
snapControls { nSmoothPatch 3; tolerance 2.0; nSolveIter 50; nRelaxIter 5; nFeatureSnapIter 10; implicitFeatureSnap true; explicitFeatureSnap false; multiRegionFeatureSnap false; }
addLayersControls { relativeSizes true; layers {} expansionRatio 1.2; finalLayerThickness 0.5; minThickness 0.1; nGrow 0; featureAngle 60; nRelaxIter 3; nSmoothSurfaceNormals 1; nSmoothNormals 3; nSmoothThickness 10; maxFaceThicknessRatio 0.5; maxThicknessToMedialRatio 0.3; minMedialAxisAngle 90; nBufferCellsNoExtrude 0; nLayerIter 50; }
meshQualityControls { #includeEtc "caseDicts/meshQualityDict" nSmoothScale 4; errorReduction 0.75; }
mergeTolerance 1e-6;
`,
        'system/controlDict': header('dictionary', 'controlDict') + `application simpleFoam; startFrom latestTime; startTime 0; stopAt endTime;
endTime ${iterations}; deltaT 1; writeControl timeStep; writeInterval ${iterations}; purgeWrite 0; writeFormat ascii;
writePrecision 10; writeCompression off; timeFormat general; timePrecision 6; runTimeModifiable false;
functions
{
${patches.filter(p => p.role === 'inlet').map(p => `    inletPressure_${p.name}
    {
        type surfaceFieldValue; libs (fieldFunctionObjects); writeControl timeStep; writeInterval 1; log false;
        writeFields false; regionType patch; name ${p.name}; operation areaAverage; fields (p);
    }`).join('\n')}
}
`,
        'system/fvSchemes': header('dictionary', 'fvSchemes') + `ddtSchemes { default steadyState; }
gradSchemes { default Gauss linear; grad(U) cellLimited Gauss linear 1; }
divSchemes { default none; div(phi,U) bounded Gauss linearUpwind grad(U); div(phi,k) bounded Gauss upwind; div(phi,omega) bounded Gauss upwind; div((nuEff*dev2(T(grad(U))))) Gauss linear; }
laplacianSchemes { default Gauss linear limited corrected 0.5; }
interpolationSchemes { default linear; }
snGradSchemes { default limited corrected 0.5; }
wallDist { method meshWave; }
`,
        'system/fvSolution': header('dictionary', 'fvSolution') + `solvers
{
    p { solver GAMG; smoother GaussSeidel; tolerance 1e-9; relTol 0.05; }
    "(U|k|omega)" { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-10; relTol 0.1; }
}
SIMPLE { nNonOrthogonalCorrectors 1; consistent yes; residualControl { p 1e-6; U 1e-7; "(k|omega)" 1e-7; } }
relaxationFactors { equations { U 0.9; "(k|omega)" 0.7; } fields { p 0.9; } }
`,
        'constant/transportProperties': header('dictionary', 'transportProperties') + `transportModel Newtonian;\nnu ${nu};\n`,
        'constant/turbulenceProperties': header('dictionary', 'turbulenceProperties') + 'simulationType RAS;\nRAS { RASModel kOmegaSST; turbulence on; printCoeffs off; }\n',
        '0/U': field('volVectorField', 'U', '[0 1 -1 0 0 0 0]', 'uniform (0 0 0)', conditions(p => `type fixedValue; value uniform (${p.velocity.join(' ')});`, 'type zeroGradient;', 'type noSlip;')),
        '0/p': field('volScalarField', 'p', '[0 2 -2 0 0 0 0]', 'uniform 0', conditions('type zeroGradient;', 'type fixedValue; value uniform 0;', 'type zeroGradient;')),
        '0/k': field('volScalarField', 'k', '[0 2 -2 0 0 0 0]', `uniform ${turbulence.k}`, conditions(`type fixedValue; value uniform ${turbulence.k};`, 'type zeroGradient;', `type kqRWallFunction; value uniform ${turbulence.k};`)),
        '0/omega': field('volScalarField', 'omega', '[0 0 -1 0 0 0 0]', `uniform ${turbulence.omega}`, conditions(`type fixedValue; value uniform ${turbulence.omega};`, 'type zeroGradient;', `type omegaWallFunction; value uniform ${turbulence.omega};`)),
        '0/nut': field('volScalarField', 'nut', '[0 2 -1 0 0 0 0]', 'uniform 0', conditions('type calculated; value uniform 0;', 'type calculated; value uniform 0;', 'type nutkWallFunction; value uniform 0;')),
    };
}

function field(cls, name, dims, internal, patches) {
    return header(cls, name) + `dimensions ${dims};\ninternalField ${internal};\nboundaryField\n{\n${Object.entries(patches).map(([p, b]) => `    ${p} { ${b} }`).join('\n')}\n}\n`;
}

// ── the flow kernel on the kernel contract ──────────────────────────────────────────────────────────────────────────

/** This kernel's build: the image it runs and a hash of this file, which writes its cases. */
export const FLOW_BUILD = `${FLOW_IMAGE} ${createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 12)}`;
/**
 * Bytes a case's cell holds at its peak, as an estimate: snappyHexMesh's castellation and simpleFoam's k-ω SST fields
 * take about 1 to 2 KB a cell (OpenFOAM's rule of thumb; not measured on our cases). The higher end, so a case under
 * the bound fits.
 */
export const FLOW_BYTES_PER_CELL = 2048;

/**
 * A study's peak memory, estimated: its finest level's background cells (the coarsest `cells` times the largest level
 * multiplier, on each axis) times FLOW_BYTES_PER_CELL. snappyHexMesh removes the cells outside the part, so this is
 * the most it holds. → { cells, bytes }
 */
export function flowCaseBytes(params) {
    const k = Math.max(...(params?.levels ?? [1, 2, 4]).map(Number));
    const cells = (params?.cells ?? []).reduce((n, c) => n * Number(c) * k, 1);
    return { cells, bytes: cells * FLOW_BYTES_PER_CELL };
}

/** The most of a level's solver log an answer carries (its end, where the residuals and the stop are). */
const LOG_TAIL = 64 * 1024;

/**
 * The flow kernel as a transport of the kernel contract (packages/domain/world/kernels.js), run in this process
 * (`local`): the case is written in a folder of its own under `tmp` and removed after the answer.
 *
 *   POST /v1/solve  { inputs: { <patch name>: STL }, params: { patches: [{ name, role, velocity?, area? }], nu, bounds,
 *                   inside, cells, levels?, iterations?, wallModel?, part? } }
 *                 → { outputs: { field (field.json), log-<k>x (the end of each level's solver log) }, result: { levels,
 *                   checks }, ran: { kernel: 'flow', build } }
 *   GET  /v1/health → { kernel: 'flow', build }
 *
 * Without docker or the image it is absent (the next place is tried). A case that fails is a 422 with the reason.
 * The flow kernel's own container (`deployments/workloads/kernels/flow`, the engineering worker's FlowSolver) passes
 * `solve` (this container's own OpenFOAM), `unavailable: () => null` (nothing to look for), its `build` and its
 * memory's bound `maxBytes`: a case whose estimate (flowCaseBytes) passes it is a 422 `too_large` with both numbers.
 */
export function flowTransport({ image = FLOW_IMAGE, cpus = 1, log = () => {}, tmp = os.tmpdir(), solve = ductStudy, unavailable = flowUnavailable, build: said = null, maxBytes = null } = {}) {
    const build = said ?? (image === FLOW_IMAGE ? FLOW_BUILD : `${image} ${FLOW_BUILD.split(' ')[1]}`);
    return async (route, request) => {
        const why = unavailable(image);
        if (why)
            throw Object.assign(Error(why), { absent: true });
        if (route === '/v1/health')
            return { status: 200, body: { kernel: 'flow', build } };
        if (route !== '/v1/solve')
            return { status: 404, body: { error: `the flow kernel has no op ${route.replace('/v1/', '')}` } };
        const params = request?.params ?? {};
        const problem = flowPatchesProblem(params.patches);
        if (problem)
            return { status: 400, body: { error: problem } };
        if (maxBytes) {
            const { cells, bytes } = flowCaseBytes(params);
            if (!(bytes <= maxBytes))
                return { status: 422, body: { error: 'too_large', reason: `the finest level's ${cells} cells need about ${(bytes / 2 ** 30).toFixed(1)} GiB at ${FLOW_BYTES_PER_CELL} bytes a cell; this place holds ${(maxBytes / 2 ** 30).toFixed(1)} GiB: fewer cells or levels, or the local place`, estimate: { cells, bytes }, limit: maxBytes } };
        }
        const files = {}, need = [];
        for (const p of params.patches) {
            const f = request.inputs?.[p.name];
            if (!f || typeof f.id !== 'string')
                return { status: 400, body: { error: `inputs.${p.name} is the patch's STL: { id, bytes }` } };
            if (typeof f.bytes !== 'string') {
                need.push(p.name);
                continue;
            }
            const bytes = Buffer.from(f.bytes, 'base64');
            if (createHash('sha256').update(bytes).digest('hex') !== f.id)
                return { status: 400, body: { error: `inputs.${p.name}: its bytes are not the file its id names` } };
            files[p.name] = bytes;
        }
        if (need.length)
            return { status: 422, body: { error: 'needs_bytes', need } };
        const dir = await mkdtemp(path.join(tmp, 'commandagi-flow-'));
        try {
            await mkdir(path.join(dir, 'stl'));
            for (const [name, bytes] of Object.entries(files))
                await writeFile(path.join(dir, 'stl', `${name}.stl`), bytes);
            let answer;
            try {
                answer = await solve({ dir: path.join(dir, 'case'), from: path.join(dir, 'stl'), study: { ...params, patches: params.patches.map(p => ({ ...p, stl: `${p.name}.stl` })) }, image, cpus, log });
            }
            catch (e) {
                return { status: 422, body: { error: 'solve_failed', reason: e.message.replaceAll(dir, '<case>') } };
            }
            const enc = new TextEncoder();
            const outputs = {};
            if (answer.field)
                outputs.field = { bytes: enc.encode(JSON.stringify(answer.field)) };
            for (const l of answer.levels)
                outputs[`log-${l.k}x`] = { bytes: enc.encode((await read(l.dir, 'log.simpleFoam')).slice(-LOG_TAIL)) };
            return { status: 200, body: { outputs, result: { levels: answer.levels.map(({ dir: _d, ...l }) => l), checks: answer.checks }, ran: { kernel: 'flow', build } } };
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    };
}

/**
 * The flow kernel as this host keeps it: `describe()` → { available } or { available: false, reason } (docker and the
 * image looked for at most every ten seconds while missing, once when found), and `transport` (flowTransport). The
 * cores a case uses: `cpus`, else COMMANDAGI_FLOW_CPUS, else 2.
 */
export function createFlowKernel({ image = FLOW_IMAGE, env = process.env, cpus = Number(env.COMMANDAGI_FLOW_CPUS) || 2, log = () => {}, unavailable = flowUnavailable } = {}) {
    let known = null, at = 0;
    const describe = () => {
        if (!known?.available && Date.now() - at > 10000) {
            at = Date.now();
            const why = unavailable(image);
            known = why ? { available: false, reason: `the flow kernel is not here: ${why}` } : { available: true };
        }
        return known;
    };
    return { describe, transport: flowTransport({ image, cpus, log }) };
}

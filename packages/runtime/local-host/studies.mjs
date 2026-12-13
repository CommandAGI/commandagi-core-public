/**
 * A study on this computer (docs/formats.md § studies): what the MCP tools (`study_run`, `study_check`,
 * `study_results`) and the command line (`commandagi study …`, ./study-cli.mjs) share. A study file runs headless in the
 * sandbox (./code.mjs) and declares its question; its part runs the same way and is built and exported as STEP by the
 * 3D kernel; the `fea` kernel solves each level (./fea.mjs); the runner (adapters/study-run.js) writes the runs beside
 * the study.
 */
import path from 'node:path';
import { globalPathOf } from '../../domain/world/addresses.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { evaluateCodePart } from './code.mjs';
import { resolveWithin } from './paths.mjs';
import { runStudy } from '../adapters/study-run.js';
import { runStepResponseSweep, stepMachine } from '../adapters/step-response-run.js';
import { callKernel, kernelFile } from '../../domain/world/kernels.js';
import { STEP_RESPONSE, searchGains, studyProblems, tunedModel, verdictDistance } from '../../domain/world/studies.js';
import { materialsAlong } from '../../domain/world/materials.js';
import { robotModel } from '../../domain/world/sim-robots.js';
import { USER_LEVEL, readAlongSearchPath } from '../../domain/world/catalogs.js';
import { ontologyText } from './ontology.mjs';
import { runFlowStudy } from './flow-study.mjs';
import { armDesignEdit as adoptVariant, runArmDesignSweep } from '../adapters/arm-design-run.js';
import { simRapier } from './sim-rapier.mjs';
import { runStrategySearch } from '../adapters/strategy-search-run.js';
import { STRATEGY_SEARCH } from '../../domain/world/strategy-search.js';
import { ARM_DESIGN, armMachineText, cadLinks, linkPartBodies, linkPartDoc, linkPartPath } from '../../domain/world/arm-design.js';

/** The shipped `cloud://home/user-commandagi/global` of this installation: COMMANDAGI_GLOBAL_DIR, else the checkout's seed. */
const defaultGlobalDir = () => process.env.COMMANDAGI_GLOBAL_DIR ?? fileURLToPath(new URL('../../../working/home+user-commandagi+global/', import.meta.url));

/**
 * The files a step-response study's machine is read from (docs/formats.md § a step-response study): a ref from the
 * study's folder, a definition looked for along its search path (the folder, each folder above it inside the run's
 * folder, then `cloud://home/user-commandagi/global`: catalogs.js refSearchPath), or a `cloud://home/user-commandagi/global` address (the shipped definitions).
 * → { textOf(ref), documentOf(ref) }, refs from the study's folder.
 */
function stepFiles(rel, read, globalDir) {
    const base = path.posix.dirname(rel) === '.' ? '' : `${path.posix.dirname(rel)}/`;
    // A file by its path in the run's folder, or an address; this run has no user level.
    const fileAt = async at => globalPathOf(at) !== null ? readFile(await resolveWithin(globalDir, globalPathOf(at)), 'utf8') : at.startsWith(USER_LEVEL) ? null : read(at);
    const locate = ref => readAlongSearchPath(globalPathOf(ref) !== null ? ref : path.posix.normalize(base + ref), fileAt);
    const textOf = async ref => (await locate(ref))?.value ?? null;
    const documentOf = async ref => {
        const name = ref.split('/').pop();
        const at = (await locate(ref))?.at ?? (globalPathOf(ref) !== null ? ref : path.posix.normalize(base + ref));
        // What the file imports is read beside it, where it was found.
        const r = await evaluateCodePart({ rel: name, read: p => fileAt(at.slice(0, at.lastIndexOf('/') + 1) + p), ir: true });
        const run = r.runs[0];
        if (run?.error)
            throw Error(`${ref}: ${run.error}`);
        if (!run?.document)
            throw Error(`${ref} declares no document`);
        return run.document.document;
    };
    return { textOf, documentOf, fileAt, placeOf: async ref => (await locate(ref))?.at ?? ref };
}
/**
 * The content id of the machine a step-response study runs on: its definition and, for a unit that names one, its
 * calibration. A sweep keeps it as `inputs.part`, so the planner reruns the study when either changes.
 */
async function machineVersion(machine, textOf) {
    const device = await textOf(machine.deviceRef), calibration = machine.calibrationRef ? await textOf(machine.calibrationRef) : '';
    return (await kernelFile(calibration ? `${device}\n${calibration}` : device)).id;
}
/** The content id of the machine of the step-response study at `rel` (machineVersion): the planner's view of its part. */
export async function stepMachineVersion({ rel, read, globalDir = defaultGlobalDir() }) {
    const study = await declaredStudy(rel, read), files = stepFiles(rel, read, globalDir);
    return machineVersion(await stepMachine(study.part, files.documentOf), files.textOf);
}
/** A step-response study (docs/formats.md § a step-response study): stepped here by adapters/step-response-run.js; no kernel. */
async function runStepResponseHere({ rel, study, read, sink, principal, replica, now, globalDir }) {
    const { textOf, documentOf } = stepFiles(rel, read, globalDir);
    const machine = await stepMachine(study.part, documentOf);
    const name = rel.split('/').pop();
    const inputs = { study: { ref: name, id: (await kernelFile(await read(rel))).id }, part: { ref: study.part, id: await machineVersion(machine, textOf) } };
    const r = await runStepResponseSweep(sink, { study, studyRef: `../../${name}`, name, machine, principal, replica, now, inputs });
    return { ...r, levels: r.steps, material: null, ran: { kernel: STEP_RESPONSE, place: 'local' } };
}

/**
 * The gain search of a failed step-response study (docs/formats.md § a step-response study: tuning): each candidate the
 * search tries (studies.js searchGains, within the study's `<tune>` bounds) is a sweep run beside the study, marked as
 * a candidate. What it finds is not applied: when the study's part is a unit whose calibration file is in the study's
 * folder, the result is that file's code with the gains (and the run that measured them) written into its `<joint>`s,
 * to be proposed as a change; the caller proposes it. `onTry(entry)` after each candidate.
 * → { found: searchGains's answer, sweeps: [run id], edit: { file (from the study's folder), text, before } | null,
 *     why: why there is no edit | null }.
 */
export async function tuneStepResponse({ rel, read, sink, principal, replica, now, onTry = () => { }, globalDir = defaultGlobalDir(), options = {} }) {
    const study = await declaredStudy(rel, read);
    if (study.kind !== STEP_RESPONSE || !(study.tune ?? []).length)
        throw Error(`${rel}: only a step-response study with <tune> bounds is tuned`);
    const { textOf, documentOf, fileAt, placeOf } = stepFiles(rel, read, globalDir);
    const machine = await stepMachine(study.part, documentOf);
    const name = rel.split('/').pop(), dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    const model = robotModel(machine.definition, machine.deviceRef);
    const now0 = tunedModel(model, study, machine.calibration).model;
    const start = Object.fromEntries(study.tune.map(t => { const j = now0.joints.find(x => x.name === t.joint); return [t.joint, { kp: j.kp, kv: j.kv }]; }));
    const inputs = { study: { ref: name, id: (await kernelFile(await read(rel))).id }, part: { ref: study.part, id: await machineVersion(machine, textOf) } };
    const tunedJoints = new Set(study.tune.map(t => t.joint)), sweeps = new Map();
    const found = await searchGains(study.tune, start, async gains => {
        const candidate = { ...study, gains: [...(study.gains ?? []).filter(g => !tunedJoints.has(g.joint)), ...gains] };
        const r = await runStepResponseSweep(sink, { study: candidate, studyRef: `../../${name}`, name, machine, principal, replica, now, inputs, candidate: gains });
        const distance = verdictDistance(r.verdict);
        sweeps.set(JSON.stringify(gains), r.sweep);
        onTry({ gains, sweep: r.sweep, status: r.verdict.status, distance });
        return { pass: r.verdict.status === 'pass', distance };
    }, options);
    const at = sweeps.get(JSON.stringify(found.gains));
    if (!found.pass)
        return { found, sweeps: [...sweeps.values()], edit: null, why: found.reason };
    if (!machine.calibrationRef)
        return { found, sweeps: [...sweeps.values()], edit: null, why: `${study.part} names no calibration file to hold the gains: a unit of a world that names its .calibration.tsx does` };
    if (machine.calibrationRef.includes('://') || machine.calibrationRef.startsWith('../'))
        return { found, sweeps: [...sweeps.values()], edit: null, why: `the calibration ${machine.calibrationRef} is not in the study's folder, where the planner proposes its changes` };
    const file = path.posix.normalize(machine.calibrationRef), before = await textOf(file);
    const runRef = path.posix.relative(path.posix.dirname(path.posix.join(dir || '.', file)), path.posix.join(dir || '.', 'runs', at, 'run.json'));
    const doc = structuredClone(machine.calibration);
    for (const g of found.gains) {
        const j = doc.joints.find(x => x.name === g.joint);
        if (j)
            Object.assign(j, { kp: g.kp, kv: g.kv, run: runRef });
        else
            doc.joints.push({ name: g.joint, kp: g.kp, kv: g.kv, run: runRef });
    }
    const text = await ontologyText(await placeOf(file), doc, before, fileAt);
    return { found, sweeps: [...sweeps.values()], edit: { file, text, before, run: at }, why: null };
}
/** The definition an arm-design study varies: its path in the study's folder (partPath), its text and its document. */
async function armDefinition(rel, study, read) {
    const file = partPath(rel, study), text = await read(file), run = await declared(file, read);
    if (!run.document?.document)
        throw Error(`${file} declares no definition`);
    return { file, text, definition: run.document.document };
}
/**
 * The content id of the machine an arm-design study varies (arm-design.js armMachineText): its definition's and, when
 * its links name their parts (`dynamics.links[].cad`), theirs too. A sweep keeps it as `inputs.part`, so the planner
 * reruns the study when the definition or a link's part changes.
 */
const armVersion = async (file, text, definition, read) => (await kernelFile(await armMachineText(file, text, definition, read))).id;
/** The content id of the arm-design study at `rel`'s machine (armVersion): the planner's view of its part. */
export async function armMachineVersion({ rel, read }) {
    const study = await declaredStudy(rel, read), { file, text, definition } = await armDefinition(rel, study, read);
    return armVersion(file, text, definition, read);
}
/**
 * A link's part built by the 3D kernel at a variant's lengths (adapters/arm-design-run.js `readLink`): the part's graph
 * with each of `values` the part declares as a parameter set (arm-design.js linkPartDoc), observed with its triangles
 * (linkPartBodies). The 3D app's study mode reads its links by the same two functions through the page's kernel
 * (applets/3d-design/src/study/arm-design-sweep.ts). → { bodies: [{ id, grams, volume, centre, inertia, positions,
 * indices }], parameters }.
 */
export function linkReader({ file, read, threeD, materials = [] }) {
    return async ({ cad, values }) => {
        const at = linkPartPath(file, cad), run = await declared(at, read);
        if (!run.graph)
            throw Error(`${at} declares no 3D document`);
        const { docText, parameters } = linkPartDoc(run.graph, values);
        return { bodies: linkPartBodies(at, values, await threeD('observe', docText, { digest: '', materials: materialsAlong(materials) })), parameters };
    };
}
/**
 * An arm-design study (docs/formats.md § an arm-design study): every variant scored here by adapters/arm-design-run.js,
 * its best stepped in the engine. A definition whose links name their parts needs the 3D kernel (`threeD`): each
 * part is built at each variant's lengths (linkReader).
 */
async function runArmDesignHere({ rel, study, read, sink, principal, replica, now, onVariant, threeD, materials }) {
    const { file, text, definition } = await armDefinition(rel, study, read);
    const name = rel.split('/').pop(), cad = cadLinks(definition).length > 0;
    if (cad && !threeD)
        throw Error(`${file}: its links name their parts (dynamics.links[].cad), and no 3D kernel was given to build them`);
    const inputs = { study: { ref: name, id: (await kernelFile(await read(rel))).id }, part: { ref: study.part, id: await armVersion(file, text, definition, read) } };
    const readLink = cad ? linkReader({ file, read, threeD, materials }) : null;
    const r = await runArmDesignSweep(sink, { study, studyRef: `../../${name}`, name, definition, principal, replica, now, inputs, rapier: await simRapier(), readLink, onVariant });
    return { ...r, part: file, levels: [], material: null, ran: { kernel: ARM_DESIGN, place: 'local' } };
}
/**
 * A strategy-search study (docs/formats.md § a strategy-search study): the recorded sweep its `<sweep ref>` names
 * (a ref from the study's folder), ranked by adapters/strategy-search-run.js. No part is built and no kernel runs.
 */
async function runStrategySearchHere({ rel, study, read, sink, principal, replica, now }) {
    const name = rel.split('/').pop(), sweepFile = path.posix.normalize(path.posix.join(path.posix.dirname(rel), study.sweep?.ref ?? ''));
    if (!study.sweep?.ref)
        throw Error(`${rel}: the study needs <sweep ref quantity>, the recorded sweep it ranks`);
    const sweepText = await read(sweepFile);
    const inputs = { study: { ref: name, id: (await kernelFile(await read(rel))).id }, part: { ref: study.sweep.ref, id: (await kernelFile(sweepText)).id } };
    const r = await runStrategySearch(sink, { study, studyRef: `../../${name}`, name, sweepText, principal, replica, now, inputs });
    return { ...r, part: sweepFile, levels: [], material: null, ran: { kernel: STRATEGY_SEARCH, place: 'local' } };
}
/**
 * The edit that writes an arm-design sweep's best variant into the definition the study varies
 * (adapters/arm-design-run.js `armDesignEdit`, through this host's write-back). `rel`: the study, relative to the
 * folder `read` reads; `best`: { values }; `sweep`: the run's id or null. → { file (from that folder), text, before }.
 */
export async function armDesignEdit({ rel, read, best, sweep }) {
    const study = await declaredStudy(rel, read);
    if (study.kind !== ARM_DESIGN)
        throw Error(`${rel}: only an arm-design study writes a variant into its definition`);
    const { file, text: before, definition } = await armDefinition(rel, study, read);
    const edit = await adoptVariant({ study, definition, before, best, sweep, writeBack: (doc, was) => ontologyText(file, doc, was) });
    return { ...edit, file };
}
/** The shipped materials table of an installation (`cloud://home/user-commandagi/global/materials/engineering.csv`). */
export const shippedMaterials = root => path.join(root, 'working/home+user-commandagi+global', 'materials', 'engineering.csv');

/** What a code file declares → { format, document } of its first run, or throws with the run's error. */
async function declared(rel, read) {
    const result = await evaluateCodePart({ rel, read, ir: true });
    const run = result.runs[0];
    if (run?.error)
        throw Error(`${rel}: ${run.error}`);
    return run;
}

/** The study a `.study.tsx` (or `.py`, `.rs`) declares. `read(rel)` → its text, relative to the folder `rel` is in. */
export async function declaredStudy(rel, read) {
    if (!/\.study\.(tsx|jsx|py|rs)$/i.test(rel))
        throw Error(`${rel} is not a study: a study is <name>.study.tsx (or .py, .rs)`);
    const run = await declared(rel, read);
    if (run.document?.format !== 'study')
        throw Error(`${rel} declares ${run.document?.format ?? 'no document'}, not a study (<study>)`);
    return run.document.document;
}

/** The text the 3D kernel builds for a part (the JSON of the graph its code declares). */
export async function partDocText(rel, read) {
    const run = await declared(rel, read);
    if (!run.graph)
        throw Error(`${rel} declares no 3D document`);
    return JSON.stringify(run.graph);
}

/**
 * The files an assembly (`rel`, its graph) places that are documents in code, as the 3D kernel takes them (`parts`):
 * each read by the path the placement names, through `textOf(path)` → the JSON of its graph, and sent under the key the
 * rebuild looks the placement up by (3d-core linked-assets.ts `linkedModelCacheKey`: its file name, else its feature id)
 * and under its path, by which a bill of materials names its lines. A file that cannot be read is left out: its
 * placement then fails the build by name.
 */
export async function placedParts(rel, graph, textOf) {
    const parts = {};
    for (const node of Object.values(graph?.nodes ?? {})) {
        const ref = node.type === 'externalPart' ? (node.inputs?.path ?? node.inputs?.fileName) : null;
        if (typeof ref !== 'string' || !/\.3d\.(tsx|jsx|py|rs)$/i.test(ref))
            continue;
        const keys = [node.inputs?.fileName ? `3d:name:${node.inputs.fileName}` : `3d:feature:${node.id}`, `3d:name:${ref}`];
        const at = path.posix.normalize(path.posix.join(path.posix.dirname(rel), ref));
        if (keys.every(k => parts[k]) || at.startsWith('../'))
            continue;
        const text = await Promise.resolve().then(() => textOf(at)).catch(() => undefined);
        if (text !== undefined)
            for (const k of keys)
                parts[k] = { docText: text };
    }
    return parts;
}

/**
 * What a part imports, as the content ids of the files it places: [{ ref, id }] by path in the part's folder, every
 * level down (an imported part's own imports too), each file once. A sweep keeps it as `inputs.imports`, so a change
 * in a sub-part makes the sweep stale. A placement whose file cannot be read is left out, as `placedParts` leaves it.
 */
export async function partImports(rel, read) {
    const seen = new Map();
    const visit = async at => {
        let graph;
        try {
            graph = JSON.parse(await partDocText(at, read));
        }
        catch {
            return;
        }
        for (const node of Object.values(graph?.nodes ?? {})) {
            const ref = node.type === 'externalPart' ? (node.inputs?.path ?? node.inputs?.fileName) : null;
            if (typeof ref !== 'string')
                continue;
            const to = path.posix.normalize(path.posix.join(path.posix.dirname(at), ref));
            if (to.startsWith('../') || path.posix.isAbsolute(to) || seen.has(to))
                continue;
            const text = await Promise.resolve().then(() => read(to)).catch(() => null);
            if (typeof text !== 'string')
                continue;
            seen.set(to, (await kernelFile(text)).id);
            if (/\.3d\.(tsx|jsx|py|rs)$/i.test(to))
                await visit(to);
        }
    };
    await visit(rel);
    return [...seen].map(([ref, id]) => ({ ref, id })).sort((a, b) => a.ref.localeCompare(b.ref));
}

/** The part a study names, as a path beside the study (a ref relative to the study's folder). */
export function partPath(studyRel, study) {
    const at = path.posix.normalize(path.posix.join(path.posix.dirname(studyRel), study.part ?? ''));
    if (!study.part || at.startsWith('../') || path.posix.isAbsolute(at))
        throw Error(`the study's part ${study.part ?? '(none)'} is not a path in its folder's drive`);
    return at;
}

/**
 * The transports a run needs, from a 3D kernel op and a fea kernel transport: `export` → { text } (the part's STEP),
 * `faces` → which faces of that part each face pick finds (the 3D kernel's `faces` op), and `solve` → { status, body }
 * (one call of the fea kernel through `callKernel`, with `ran` set by where it went).
 */
export function studyTransports({ partText, parts, threeD, fea }) {
    const placed = parts && Object.keys(parts).length ? { parts } : {};
    return {
        async exportStep({ bodies } = {}) {
            const r = await threeD('export', partText, { format: 'step', ...(bodies ? { bodies } : {}), ...placed });
            if (typeof r?.content !== 'string' || !r.content)
                throw Error('the 3D kernel exported no STEP');
            return { text: r.content };
        },
        async faces(picks, { bodies } = {}) {
            const r = await threeD('faces', partText, { picks, ...(bodies ? { bodies } : {}), ...placed });
            if (!Array.isArray(r?.picks))
                throw Error('the 3D kernel did not answer which faces the study picks');
            return r.picks;
        },
        solve: ({ step, study, params }) => fea('solve', { step, study }, params),
    };
}

/** Whether a study names a region (`{ inBox }`): the one check that needs the part itself, not only its file. */
function namesRegion(study) {
    const boxed = r => !!r && typeof r === 'object' && r.inBox !== undefined;
    return (study.fixtures ?? []).some(f => boxed(f?.region)) || (study.criteria ?? []).some(c => boxed(c?.region) || boxed(c?.region?.not));
}

/**
 * What a study lacks before it can run, as `commandagi study check` and MCP `study_check` answer it. A structural study
 * that names a region is checked against the part itself, built by the 3D kernel, as the study page checks it: the
 * part's bounds (`observe`), so a fixture's or a criterion's region outside the part fails, and the faces each fixture
 * picks (`faces`), so a fixture's region that holds none of them fails, before a mesh is made (studies.js
 * `studyProblems`). A study that names no region, and a part that cannot be built here (no 3D kernel, a build that
 * fails), leave those checks unclaimed: `part.unread` says why, so a caller prints it rather than letting the study
 * look checked. → { study, checks, part: { regions, built?, unread? } }.
 */
export async function studyCheckHere({ rel, read, materials: tables = [], threeD, facePick }) {
    const study = await declaredStudy(rel, read);
    const needs = study.kind !== 'flow' && study.kind !== STEP_RESPONSE && study.kind !== ARM_DESIGN && study.kind !== STRATEGY_SEARCH && namesRegion(study);
    const bare = why => ({ study, checks: studyProblems(study, tables, { facePick }), part: { regions: needs, ...(needs ? { unread: why } : {}) } });
    if (!needs)
        return bare(null);
    if (!threeD)
        return bare('no 3D kernel here, so the part the regions name was not built');
    let part;
    try {
        part = partPath(rel, study);
        const partRun = await declared(part, read);
        if (!partRun.graph)
            throw Error(`${part} declares no 3D document`);
        const partText = JSON.stringify(partRun.graph);
        const parts = await placedParts(part, partRun.graph, at => partDocText(at, read));
        const placed = Object.keys(parts).length ? { parts } : {};
        const { observation } = (await threeD('observe', partText, { digest: '', materials: materialsAlong(tables), ...placed })) ?? {};
        const bodies = (observation?.bodies ?? []).filter(b => b?.bounds?.min?.length === 3 && b?.bounds?.max?.length === 3);
        if (!bodies.length)
            return bare(`${part} built no body, so the part its regions name has no bounds`);
        const bounds = { min: [0, 1, 2].map(i => Math.min(...bodies.map(b => b.bounds.min[i]))), max: [0, 1, 2].map(i => Math.max(...bodies.map(b => b.bounds.max[i]))) };
        // The faces each fixture with a region picks, as the kernel answers them (in the part's own coordinates).
        const picks = (study.fixtures ?? []).filter(f => f?.region?.inBox && f.faces).map(f => f.faces);
        const answers = new Map();
        if (picks.length) {
            const r = await threeD('faces', partText, { picks, ...placed });
            if (Array.isArray(r?.picks))
                picks.forEach((p, i) => answers.set(p, r.picks[i]));
        }
        return {
            study,
            checks: studyProblems(study, tables, { facePick, bounds, faces: pick => answers.get(pick) }),
            part: { regions: true, built: part, ...(picks.length && !answers.size ? { unread: 'the 3D kernel did not answer which faces the fixtures pick' } : {}) },
        };
    }
    catch (e) {
        return bare(`${part ?? study.part}: ${e instanceof Error ? e.message : String(e)}`);
    }
}

/** A fea transport placed by `callKernel` (the command line: here only). */
export const feaHere = transport => (op, files, params) => callKernel({ kernel: 'fea', op, files, params, places: ['local'], at: { local: transport } });

/**
 * Run a study whose files are read through `read` and whose runs are written to `sink` (its folder). A flow study runs
 * on the flow kernel (./flow-study.mjs `runFlowStudy`), and takes `flow` ({ image, cpus, log, places, local, cloud }).
 * `keep`: 'all' (the default), 'finest' or 'field', the evidence files a structural sweep keeps (adapters/study-run.js).
 */
export async function runStudyHere({ rel, read, sink, materials, threeD, fea, flow = {}, principal, replica, now, keep, onLevel, globalDir = defaultGlobalDir() }) {
    const study = await declaredStudy(rel, read);
    if (study.kind === STEP_RESPONSE)
        return runStepResponseHere({ rel, study, read, sink, principal, replica, now, globalDir });
    if (study.kind === ARM_DESIGN)
        return runArmDesignHere({ rel, study, read, sink, principal, replica, now, threeD, materials });
    if (study.kind === STRATEGY_SEARCH)
        return runStrategySearchHere({ rel, study, read, sink, principal, replica, now });
    const part = partPath(rel, study);
    const partRun = await declared(part, read);
    if (!partRun.graph)
        throw Error(`${part} declares no 3D document`);
    const partText = JSON.stringify(partRun.graph);
    // A part that is an assembly is exported whole, with the files it places.
    const parts = await placedParts(part, partRun.graph, at => partDocText(at, read));
    const name = rel.split('/').pop();
    // The content ids of the files it ran on, and of every part its part imports: a later plan knows the sweep is stale
    // when one changes. The material row it used is kept by the runner (adapters/study-run.js).
    const inputs = { study: { ref: name, id: (await kernelFile(await read(rel))).id }, part: { ref: study.part, id: (await kernelFile(await read(part))).id }, imports: await partImports(part, read) };
    if (study.kind === 'flow') {
        const r = await runFlowStudy({ study, studyRef: `../../${name}`, name, sink, partText, threeD, principal, replica, now, inputs, ...flow });
        return { ...r, levels: [], material: null };
    }
    return runStudy(sink, { study, studyRef: `../../${name}`, name, materials, ...studyTransports({ partText, parts, threeD, fea }), principal, replica, now, inputs, keep, onLevel });
}

/**
 * Whether a run is a study's sweep: the fea or the flow sweep (it names `levels`), an arm-design sweep (it names
 * `variants`), or a step-response sweep (it names
 * `steps`) of the study as written: a gain search's candidate (`settings.candidate`) is a record of what it tried, not
 * the study's verdict.
 */
const isSweep = run => (['fea', 'flow'].includes(run.simulator?.driver) && run.simulator.settings?.levels !== undefined) || (run.simulator?.driver === ARM_DESIGN && run.simulator.settings?.variants !== undefined) || (run.simulator?.driver === STRATEGY_SEARCH && run.simulator.settings?.interventions !== undefined) || (run.simulator?.driver === STEP_RESPONSE && run.simulator.settings?.steps !== undefined && run.simulator.settings.candidate === undefined);
/**
 * The newest sweep of a study among run.json files of its folder ([{ id, run }]): a run `of` the study that is its
 * sweep (`isSweep`). null when the study has not run.
 */
export function latestSweep(runs, studyName) {
    return runs
        .filter(({ run }) => typeof run?.of === 'string' && run.of.split('/').pop() === studyName && isSweep(run))
        .sort((a, b) => String(b.run.started).localeCompare(String(a.run.started)))[0] ?? null;
}

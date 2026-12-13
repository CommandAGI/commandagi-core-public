/**
 * `commandagi check <file> [<file>…] [--folder F] [--no-warnings] [--layout] [--rule NAME=MM]… [--raw] [--watch]`: the checks a design in code declares, run on this
 * computer with no editor open (docs/formats.md § design checks); the 3D kernel where COMMANDAGI_THREED places it.
 *
 * Several files are one run: a report and a verdict line each, in the order named, and one 3D service start for all of
 * them (each document still builds its own shapes; nothing crosses documents); exit 1 while any of them has a problem,
 * and `--json` lists their reports as an array. `--out` and `--watch` name one file, so either takes one.
 *
 *   a 3D document (.3d.tsx, .3d.py, .3d.rs)   its `<check>` elements (interference, clearance, holes, fasteners, edges,
 *                                             symmetry, a registered kind), built and measured by the local 3D design
 *                                             service (`threed_check`, the MCP tool of the same function); its
 *                                             `<accept>` and `<permitted>` applied
 *   a circuit (.sch.*, .pcb.*)                the electrical rule check, and for a board the design rule check
 *                                             (`sch_erc`, `pcb_drc`); its `<check severity>` and `<accept>` applied;
 *                                             each --rule a DRC rule of `pcb_drc` over the board's own (`clearance=0.3`);
 *                                             with --layout, a board's layout checks too (`pcb_check_layout`,
 *                                             docs/eda-layout.md); with --parts, its parts' pinout and footprint checks
 *                                             even where it declares neither (a release runs them); with --bodies
 *                                             <3D document>, its components joined to that model's bodies at depth
 *                                             (`pcb_bodies`): a component with no body, or whose bodies state another
 *                                             part number, is an error; several circuits in one run are held to one pin
                                             map per part and package (`checkPinMaps`, docs/eda-authoring.md § a pin
                                             map is its package's)
 *   a slicing setup (.slice.tsx, .py, .rs)    run as it declares, writing nothing: its part's printability on the
 *                                             printer of its unit (`process.print`) and the slicer's dry run, whose
 *                                             warnings are findings (./slicer-cli.mjs `checkSliceSetup`)
 *   a company (.company.tsx, .py, .rs)        the company app's reading of it, headless (./company-check.mjs): its
 *                                             validation, each ref it names that is not there, its brands', books',
 *                                             cap table's and people's problems, what falls due to its horizon, and
 *                                             each fact it declares unknown (an open fact, never a problem)
 *   a brand (.brand.tsx, .py, .rs)            its validation, and each logo, design system and site folder not there
 *   a geo document (.geo.tsx, .shock.tsx,     the geo studio's reading of it, headless (./geo-check.mjs): its type's
 *   .scenario.tsx, .geomodel.tsx,             schema; a shock's targets are known places; a scenario's shocks, models
 *   .geoparams.tsx, .geolayer.tsx,            and parameter sets are there and check as their kinds; a model's runtime
 *   .geoformula.tsx, .geoview.tsx,            runs; a layer's renderer is drawn and its sources are there; a formula's
 *   .georeport.tsx, .geograph.tsx;            inputs are there and its expression reads only them; a view's layers,
 *   .py, .rs)                                 a report's refs and a graph's edge ends are there
 *   a world (world.tsx, .py, .rs)              each unit's definition read and held to the unit (./world-check.mjs): a
 *                                             definition that is not there or does not validate, a model file it names
 *                                             that is not there, a channel the unit tunes that its definition lacks
 *   a device definition (definition.tsx …)    the firmware it names held to it (docs/devices.md § firmware): the
 *                                             firmware's `firmware.tsx` declares the channels it gives and the hardware
 *                                             revisions it is built for; each channel the definition declares must be one
 *                                             it gives, with the same direction, medium, format, dialect and transport
 *
 * Either kind runs the logistics checks it declares (sourcing, process, assembly … cost: docs/formats.md § logistics) and
 * reports its roll-up: cost at the cost check's quantities and the longest lead time. A 3D document's `<item ref>` that
 * names a circuit or another 3D document is priced by that design's own roll-up, level by level. `--live` puts the component catalogs' prices beside the
 * declared ones (./supplier-prices.mjs), never in their place.
 *
 * Standard output is the report as JSON: every finding with its location (a 3D finding: in model coordinates and in its
 * body's own frame, with the part number). Standard error has one line per run that a person reads. The exit code is
 * 1 while a finding of severity error stands or a declared check could not run (`skipped`), else 0: a CI step.
 *
 * `--watch` runs the checks again each time a file of the document's folder changes, until it is stopped; the 3D
 * service stays up between runs. It reads the files and writes nothing.
 */
import { watch as watchFolder, readFileSync, existsSync, statSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { apiOrigin } from './account.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { circuitTools, operationTools } from './circuit-tools.mjs';
export { circuitTools };
import { namedFile, namedPaths, onePath, resolveWithin } from './paths.mjs';
import { createThreeDService, threeDOp, kernelRunsSummary, kernelRunsWords } from './threed.mjs';
import { threeDQuery, materialTablesFrom } from './threed-cli.mjs';
import { threeDSourceBuild } from './threed-build.mjs';
import { materialsAlong } from '../../domain/world/materials.js';
import { kernelAnswers } from '../../domain/world/kernel-answers.js';
import { readOntology, readOntologyFile } from './ontology.mjs';
import { readDevice, isDocumentModel, documentModelProblem } from '../../domain/world/models.js';
import { checkInertials } from '../../domain/world/pose.js';
import { firmwareOf, firmwareProblems, releaseDefinitionProblems } from '../../domain/world/firmware.js';
import { createHash } from 'node:crypto';
import { globalPathOf, isAddress } from '../../domain/world/addresses.js';
import { SHIPPED_HOME, WORKING_TREE, addressPath, homeFolder } from './address-files.mjs';
import { SYSTEMS_FILE, checkSystemsFile, systemsSentence } from './systems.mjs';
import { amountOf, measured, packWords } from '../../domain/world/offer-quantity.js';
import { companySentence, companyLines } from './company-check.mjs';
import { geoSentence } from './geo-check.mjs';

const USAGE = 'commandagi check <file: .3d.tsx | .sch.tsx | .pcb.tsx | .logistics.tsx | .company.tsx | .brand.tsx | .scenario.tsx | .shock.tsx | .geo.tsx | .req.tsx | .system.tsx | .interface.tsx | .flow.tsx | platformio.ini | definition.tsx | world.tsx …> [<file>…] [--folder F] [--only CHECK]… [--json | --out FILE] [--timeout S] [--no-warnings] [--layout] [--rule NAME=MM]… [--parts] [--bodies 3D-DOCUMENT] [--on YYYY-MM-DD] [--live] [--raw] [--env E] [--watch]';
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
/** The flags that take a value: the word after one is not the file. */
const VALUE_FLAGS = ['--folder', '--env', '--only', '--out', '--timeout', '--rule', '--bodies', '--on'];
/** `--only a --only b` or `--only a,b`: the checks of a 3D document to run. */
const onlyOf = argv => argv.flatMap((a, i) => (a === '--only' && argv[i + 1] !== undefined ? argv[i + 1].split(',').map(s => s.trim()).filter(Boolean) : []));
const print = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n');
const THREED = /\.3d\.(?:[jt]sx|py|rs)$/i;
const CIRCUIT = /\.(sch|pcb)\.(?:[jt]sx|py|rs)$/i;
const DEFINITION = /(^|\/)definition\.(?:[jt]sx|py|rs)$/i;
const WORLD = /(^|\/)world\.(?:[jt]sx|py|rs)$/i;
const TASK = /\.task\.(?:[jt]sx|py|rs)$/i;
const SLICE = /\.slice\.(?:[jt]sx|py|rs)$/i;
const PLAN = /\.logistics\.(?:[jt]sx|py|rs)$/i;
const COMPANY = /\.company\.(?:[jt]sx|py|rs)$/i;
const BRAND = /\.brand\.(?:[jt]sx|py|rs)$/i;
const GEO = /\.(?:geo|shock|scenario|geomodel|geoparams|geolayer|geoformula|geoview|georeport|geograph)\.(?:[jt]sx|py|rs)$/i;
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** The file named, and the folder the run reads (--folder, else the file's repository: paths.mjs readsFolder). */
function target(argv) {
    const named = argv.find((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(argv[i - 1]));
    if (!named)
        throw Error(USAGE);
    const { base, rel, abs } = namedFile(named, flag(argv, 'folder'));
    if (!THREED.test(rel) && !CIRCUIT.test(rel) && !SYSTEMS_FILE.test(rel) && !DEFINITION.test(rel) && !WORLD.test(rel) && !TASK.test(rel) && !SLICE.test(rel) && !PLAN.test(rel) && !COMPANY.test(rel) && !BRAND.test(rel) && !GEO.test(rel))
        throw Error(`${named} is not a design in code: a 3D document (.3d.tsx, .3d.py, .3d.rs), a circuit (.sch.* or .pcb.*), a logistics plan (.logistics.*), a company (.company.tsx, .company.py, .company.rs), a brand (.brand.tsx, .brand.py, .brand.rs), a geo document (.geo.tsx, .shock.tsx, .scenario.tsx, .geomodel.tsx, .geoparams.tsx, .geolayer.tsx, .geoformula.tsx, .geoview.tsx, .georeport.tsx, .geograph.tsx), requirements (.req.*), a system (.system.*), an interface (.interface.*), a process flow (.flow.*), a slicing setup (.slice.tsx), a device definition (definition.tsx), a world (world.tsx) or a change proposal (.task.tsx)`);
    return { base, rel, abs };
}

/**
 * Every design file named, in the order given: a `check` of several files is one run, which pays one 3D service start
 * for all of them (each document still builds its own shapes: nothing crosses documents). A `platformio.ini` is a
 * check of its own, so it is named alone.
 */
function targets(argv) {
    const named = argv.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(argv[i - 1]));
    if (!named.length)
        throw Error(USAGE);
    const folder = flag(argv, 'folder');
    return named.map(n => target([n, ...(folder !== undefined ? ['--folder', folder] : [])]));
}

/**
 * One run of a 3D document's checks → { report, problems }; the designs its items name priced into its roll-up. The
 * files it places are read inside `base` (the folder the run was given); the materials tables along its folder go with
 * it (with `userDir`, the user level's too), so the process check names a grade that no table has. `only`: the checks
 * to run, by id. `quantities`: the product quantities its roll-up prices, in place of its cost check's (an assembly that
 * names it by an `<item ref>` asks for qty × each of its own); `seen`: the designs above it, so a loop of items is
 * named, not followed.
 */
export async function checkThreeD({ base, rel, abs }, service, { userDir = null, only = [], quantities, raw = false, seen = new Set([rel]) } = {}) {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const materials = materialsAlong(materialTablesFrom(path.dirname(abs), userDir));
    // The service stays up for the designs its items name, and stops (as a query stops it) when this run ends.
    const real = service ?? createThreeDService({ root });
    const kept = { describe: () => real.describe(), ensure: () => real.ensure(), places: real.places, env: real.env, cloud: real.cloud, kernelRuns: real.kernelRuns, parts: real.parts, answers: real.answers, close() { }, stop() { } };
    try {
        const answer = await threeDQuery({ root, query: 'check', file: abs, folder: base, userDir, service: kept, args: { materials, ...(only.length ? { only } : {}), ...(quantities ? { quantities } : {}), ...(raw ? { raw } : {}) } });
        if (answer.error)
            return { report: { file: rel, kind: '3d', error: answer.result?.error ?? answer.result, ...(answer.result?.detail ? { detail: answer.result.detail } : {}) }, problems: 1 };
        return await withDesigns({ file: rel, kind: '3d', ...answer.result }, { base, rel }, kept, seen);
    }
    finally {
        real.stop?.();
    }
}

/**
 * A facility's own checks (docs/factories.md § 1, `checkFactory`): null when the design holds no plant, else its
 * findings (empty: it holds). Its units' definitions are read beside it (an address of cloud://home/user-commandagi/global from this
 * checkout's global/), each at its unit's `inputs`.
 */
export async function checkPlant({ abs }) {
    const { readFile } = await import('node:fs/promises');
    const { designGraph, importTextAt, readOntology } = await import('./ontology.mjs');
    const { readDesign } = await import('../../domain/world/designs.js');
    const { checkFactory } = await import('../../domain/world/factory.js');
    const { readDevice } = await import('../../domain/world/models.js');
    const design = readDesign(await designGraph(abs, await readFile(abs, 'utf8'), importTextAt(abs)), abs);
    if (!(design.scene?.systems ?? []).some(y => y.kind === 'operations'))
        return null;
    const fileOf = ref => globalPathOf(ref) !== null ? path.join(ROOT, 'working/home+user-commandagi+global', globalPathOf(ref)) : path.resolve(path.dirname(abs), ref);
    const defs = new Map();
    for (const u of design.units ?? []) {
        const key = `${u.device}|${JSON.stringify(u.inputs ?? null)}`;
        if (defs.has(key))
            continue;
        try {
            // Read as a file of its folder's tree (cloud://home/user-commandagi/global/… from this checkout's global/), so its imports resolve there.
            const f = fileOf(u.device), tree = globalPathOf(u.device) !== null ? path.join(ROOT, 'working/home+user-commandagi+global') : path.dirname(abs);
            const name = path.relative(tree, f).split(path.sep).join('/');
            defs.set(key, readDevice(await readOntology(name.startsWith('..') ? path.basename(f) : name, await readFile(f, 'utf8'), importTextAt(f, name.startsWith('..') ? undefined : tree), { inputs: u.inputs ?? null }), u.device));
        }
        catch {
            defs.set(key, null);
        }
    }
    return checkFactory(design, u => defs.get(`${u.device}|${JSON.stringify(u.inputs ?? null)}`) ?? null);
}

/** The DRC rules a command line gives (`--rule clearance=0.3`, repeated): the tool's schema judges each. */
function drcRules(argv) {
    const rules = {};
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] !== '--rule')
            continue;
        const [name, value] = String(argv[++i] ?? '').split('=');
        rules[name] = value === undefined || value.trim() === '' || !Number.isFinite(Number(value)) ? value : Number(value);
    }
    return rules;
}

/**
 * The model `--bodies` names, by its path from the circuit's folder (`pcb_bodies` reads it so). The path is the
 * command line's: from the folder the run reads (`--folder`) or the working directory, and inside that folder.
 */
function bodiesModel({ base, rel }, argv) {
    const named = flag(argv, 'bodies');
    if (named === undefined)
        return null;
    if (!named || named.startsWith('--') || !THREED.test(named))
        throw Error(`--bodies names a 3D document in code (.3d.tsx, .3d.py, .3d.rs): ${USAGE}`);
    const model = namedFile(named, base);
    return path.relative(path.dirname(path.join(base, rel)), model.abs).split(path.sep).join('/');
}

/** The join in a finding per component that fails it: no body, or bodies of another part number. */
export function bodyFindings(map) {
    return map.rows.filter(r => r.status !== 'mapped').map(r => ({
        severity: 'error',
        rule: r.status,
        ref: r.ref,
        message: r.status === 'missing'
            ? `${r.ref}: no body of the model is named ${r.ref}`
            : `${r.ref}: its part number is ${r.partNumber}, and its bodies state ${r.bodies.map(b => `${b.name} ${b.partNumber ?? 'none'}`).join(', ')}`,
    }));
}

/** One run of a circuit's checks → { report, problems }. */
export async function checkCircuit({ base, rel }, argv) {
    const kind = CIRCUIT.exec(rel)[1].toLowerCase();
    const model = bodiesModel({ base, rel }, argv);
    const run = await circuitTools({ base, rel });
    // The datasheet checks of its parts, when the circuit declares them (docs/eda-authoring.md § datasheet-checked parts);
    // `--parts` runs both anyway, as a release does.
    const parts = await run('sch_part_checks', argv.includes('--parts') ? { all: true } : {});
    // The logistics checks the circuit declares (docs/formats.md § logistics), with its roll-up.
    const logistics = await run('sch_logistics', {});
    // A schematic opens with the board of its name beside it when that board names it: the report says which joined.
    const joined = kind === 'sch' ? (await run('sch_files', {})).files?.find(f => /\.pcb\./i.test(f)) : undefined;
    const report = {
        file: rel,
        kind: 'circuit',
        ...(joined ? { board: path.posix.join(path.posix.dirname(rel), joined) } : {}),
        erc: await run('sch_erc', argv.includes('--no-warnings') ? { warnings: false } : {}),
        ...(kind === 'pcb' ? { drc: await run('pcb_drc', drcRules(argv)) } : {}),
        // The layout checks against the board's constraints (docs/eda-layout.md § the checks), when asked.
        ...(kind === 'pcb' && argv.includes('--layout') ? { layout: await run('pcb_check_layout', { limit: 10 }) } : {}),
        ...(parts.error || parts.checks.length ? { parts: parts.error ? { error: parts.error } : parts.checks } : {}),
        ...(logistics.error || logistics.checks.length ? { logistics } : {}),
    };
    // The board's components joined to a 3D model's bodies at depth, when asked (docs/eda-authoring.md § a part's
    // engineering data).
    if (model) {
        const map = await run('pcb_bodies', { model });
        const findings = map.error ? [] : bodyFindings(map);
        report.bodies = map.error ? { model, error: map.error } : { ...map, errors: findings.length, warnings: 0, findings };
    }
    const layoutErrors = report.layout ? (report.layout.error ? 1 : report.layout.checks.filter(c => !c.pass && c.severity === 'error').length) : 0;
    const partErrors = report.parts ? (report.parts.error ? 1 : report.parts.reduce((n, c) => n + c.errors, 0)) : 0;
    const logisticsErrors = report.logistics ? (report.logistics.error ? 1 : report.logistics.errors) : 0;
    const bodyErrors = report.bodies ? (report.bodies.error ? 1 : report.bodies.errors) : 0;
    // Its parts' pin maps, which a run of several circuits compares (docs/eda-authoring.md § a pin map is its package's).
    const pinMaps = await run('sch_package_pins', {});
    const problems = (report.erc.error ? 1 : report.erc.errors + (report.erc.skipped?.length ?? 0)) + (report.drc ? (report.drc.error ? 1 : report.drc.errors) : 0) + layoutErrors + partErrors + logisticsErrors + bodyErrors;
    return { report, problems, ...(pinMaps.error ? {} : { pinMaps: pinMaps.parts }) };
}

/**
 * THE CROSS-BOARD PIN MAP CHECK of a run of several circuits: one part number on one package has one pin map
 * (`comparePinMaps`). → { report, problems }, or null when fewer than two circuits gave their parts.
 */
export async function checkPinMaps(boards) {
    if (boards.length < 2)
        return null;
    const findings = (await operationTools()).comparePinMaps(boards);
    return { report: { kind: 'pin maps', files: boards.map(b => b.file), errors: findings.length, warnings: 0, findings }, problems: findings.length };
}

/**
 * ONE PENDING LINE, PRICED BY ITS OWN ROLL-UP: the design an `<item ref>` names (a 3D document or a circuit), or the
 * process flow that makes a part (`p.flow`), at the quantities the design that names it needs (`quantities`: the item's
 * qty × each of that design's product quantities). → { sub, design, problems }: `sub` is the line's roll-up, which
 * `logistics.js`'s `completeRollUp` merges; `problems` counts the standing findings of the design it read, and a line
 * that cannot be priced has a `design.error` and no `sub`. `commandagi check` and the page's Checks tab (through the
 * host's `/fs/design-rollups`) both call this, so a roll-up over other files is completed once, the same way.
 */
export async function pricePending({ base, rel }, p, { quantities = [], service = null, seen = new Set([rel]) } = {}) {
    const dir = path.posix.dirname(rel);
    const file = path.posix.normalize(dir === '.' ? p.ref : `${dir}/${p.ref}`);
    const at = { item: p.id, file };
    if (p.flow) {
        // A part a process flow makes: the flow's labour (its steps' minutes at their rates, its setup over the
        // order) is the part's process cost, counted once (docs/formats.md § a process flow).
        const { flowRollUp } = await import('../../domain/world/flows.js');
        const { folderIo } = await import('./systems.mjs');
        let flow;
        try {
            flow = await flowRollUp(file, folderIo(base, { threeD: service }));
        }
        catch (e) {
            flow = { status: 'unknown', reason: e.message };
        }
        if (!flow.cost)
            return { design: { ...at, error: flow.reason ?? `${file} rolls up no labour` }, problems: 1 };
        const currencies = [...new Set([...Object.keys(flow.cost), ...Object.keys(flow.setupCost ?? {})])];
        const sub = {
            quantities: quantities.map(need => {
                const c = currencies.length === 1 ? currencies[0] : null;
                const total = c ? Math.round(((flow.cost[c] ?? 0) + (flow.setupCost?.[c] ?? 0) / need) * 10000) / 10000 : null;
                return { quantity: need, currency: c, total, unpriced: flow.unpriced ?? [] };
            }),
            criticalPath: { leadTimeDays: null, line: null, unknown: [] },
        };
        const findings = (flow.findings ?? []).filter(f => f.severity === 'error' || f.severity === 'warning');
        return {
            sub,
            design: { ...at, flow: { status: flow.status, steps: flow.steps, minutes: flow.minutes, setupMinutes: flow.setupMinutes, cost: flow.cost, setupCost: flow.setupCost, toolVisits: flow.toolVisits }, findings },
            problems: flow.status === 'fail' ? 1 : 0,
        };
    }
    if (THREED.test(file)) {
        if (seen.has(file))
            return { design: { ...at, error: `${file} names, through its items, the design that names it: a loop is not priced` }, problems: 1 };
        const sub = await checkThreeD({ base, rel: file, abs: path.join(base, file) }, service, { quantities, seen: new Set([...seen, file]) });
        const r = sub.report;
        if (r.error)
            return { design: { ...at, error: typeof r.error === 'string' ? r.error : JSON.stringify(r.error) }, problems: 1 };
        if (!r.logistics?.quantities)
            return { design: { ...at, error: `${file} declares no cost check, so it rolls up no cost (<check id="cost" kind="cost" />)` }, problems: 1 };
        return {
            sub: r.logistics,
            design: { ...at, checks: r.checks, errors: r.errors, warnings: r.warnings, findings: r.findings.filter(f => !f.suppressedBy && !f.permittedBy), ...(r.designs ? { designs: r.designs } : {}) },
            problems: sub.problems,
        };
    }
    if (!CIRCUIT.test(file))
        return { design: { ...at, error: 'only a circuit (.sch.*, .pcb.*) or a 3D document (.3d.*) an item names is priced' }, problems: 1 };
    try {
        const run = await circuitTools({ base, rel: file });
        const out = await run('sch_logistics', { quantities });
        if (out.error)
            throw Error(typeof out.error === 'string' ? out.error : JSON.stringify(out.error));
        return {
            sub: out.logistics,
            design: { ...at, checks: out.checks, errors: out.errors, warnings: out.warnings, findings: out.findings.filter(f => !f.suppressedBy) },
            problems: out.errors,
        };
    }
    catch (e) {
        return { design: { ...at, error: e.message }, problems: 1 };
    }
}

/**
 * The roll-ups' check answers, kept by what was asked (kernel-answers.js): a check's request holds the
 * document and every file it places, so a design asked again with the same files is answered without a rebuild, for
 * as long as this process lives (the host's: every open of a plan after the first).
 */
const ROLLUP_CHECKS = kernelAnswers({ max: 64 });

/**
 * THE ROLL-UPS OF THE DESIGNS A DOCUMENT NAMES, for the page's Checks tab (the host's `POST /fs/design-rollups`):
 * `items` is each pending line of that document's roll-up ({ path, flow?, quantities }), `path` read from the folder
 * `base`. → one result per item, `{ path, rollup?, problems?, error? }`: `rollup` is what `completeRollUp` merges. One
 * 3D service prices them all: `service`, the host's own that stays up (its editor's), else one started here and stopped
 * when they are done. A check stops the service it is given (`checkThreeD`, a single run), so each design gets it with
 * a stop that does nothing: on 2026-11-06 a plan of six designs started the service six times.
 */
export async function designRollUps(base, items, { service: given = null } = {}) {
    const service = given ?? createThreeDService({ root: ROOT });
    const kept = { ...service, answers: ROLLUP_CHECKS, stop() { } };
    const out = [];
    try {
        for (const it of items) {
            const rel = String(it.path ?? '');
            const quantities = (Array.isArray(it.quantities) ? it.quantities : []).map(Number).filter(n => Number.isFinite(n) && n > 0);
            try {
                // A ref never reaches outside the folder the run reads (a drive), as every ref of a check.
                await resolveWithin(base, rel).catch(() => { throw Object.assign(Error(`no such file ${rel}`), { status: 404 }); });
                const priced = await pricePending({ base, rel }, { id: rel, name: rel, qty: 1, ref: path.posix.basename(rel), ...(it.flow ? { flow: true } : {}) }, { quantities, service: kept, seen: new Set() });
                out.push({ path: rel, ...(priced.sub ? { rollup: priced.sub } : {}), problems: priced.problems, ...(priced.design.error ? { error: priced.design.error } : {}) });
            }
            catch (e) {
                out.push({ path: rel, problems: 1, error: e.message });
            }
        }
        return out;
    }
    finally {
        if (!given)
            service.close?.();
    }
}

/**
 * THE PRODUCT'S ROLL-UP: a 3D report whose `<item ref>` names a circuit or another 3D design gets that design's own
 * roll-up at the item's quantities (qty × each product quantity), its findings as a design of the product, and the
 * cost check judged again on the completed roll-up (docs/formats.md § logistics, the roll-up). A 3D design is checked
 * by the same function, so the designs its own items name are priced in turn: the bill of materials is hierarchical,
 * and its critical path runs through every level.
 */
async function withDesigns(report, { base, rel }, service, seen = new Set([rel])) {
    const pending = report.logistics?.pending ?? [];
    if (!pending.length)
        return { report, problems: report.problems };
    const { withSubDesigns } = await import('../../domain/world/logistics.js');
    const subs = {}, designs = [];
    let problems = report.problems;
    for (const p of pending) {
        const priced = await pricePending({ base, rel }, p, { quantities: report.logistics.quantities.map(q => p.qty * q.quantity), service, seen });
        if (priced.sub)
            subs[p.id] = priced.sub;
        designs.push(priced.design);
        problems += priced.problems;
    }
    return withSubDesigns(report, subs, problems, designs);
}

/**
 * One run of a change proposal's checks (`proposals/<title>.task.tsx`, docs/suggestions.md § change proposals) →
 * { report, problems }: each change's file is still the version the edit was made from (its base), its edited copy is
 * there, and the declared checks of the folder as approval would leave it (the review's own function, ./change-proposals.mjs
 * reviewChanges). A stale base, a missing copy and a check that fails or cannot run after approval are problems.
 */
async function checkTask({ base, rel }, service) {
    const { reviewChanges } = await import('./change-proposals.mjs');
    const doc = await readOntologyFile(path.join(base, rel), base);
    if (!Array.isArray(doc?.changes) || !doc.changes.length)
        return { report: { file: rel, kind: 'proposal', title: doc?.title ?? null, note: 'a task that changes no file: nothing to check', changes: [], problems: 0 }, problems: 0 };
    const kernel = (route, body) => { const { docText, ...params } = body ?? {}; return threeDOp(service, route.replace(/^\//, ''), docText, params); };
    // The task's refs are read in this folder; the address only names it for the refs' rules.
    const review = await reviewChanges({ root: base, task: rel, address: `local://here/folder/${rel}`, kernel }).finally(() => service.stop?.());
    let problems = 0;
    const changes = review.changes.map(c => {
        const after = c.checks.after.filter(v => v.status === 'failed' || v.status === 'skipped');
        const missing = c.lines.some(l => / is not there/.test(l));
        problems += (c.stale ? 1 : 0) + (missing ? 1 : 0) + after.length;
        return { n: c.n, file: c.file, proposed: c.proposed, stale: c.stale, base: c.base, now: c.now, lines: c.lines, checks: c.checks };
    });
    return { report: { file: rel, kind: 'proposal', title: review.title, status: review.status, changes, totals: review.totals, problems }, problems };
}

/** One run of a requirements file's, a system's or an interface's checks → { report, problems } (unknown is a problem). */
/**
 * A LOGISTICS PLAN, CHECKED (docs/formats.md § logistics, a logistics plan): the plan and its suppliers run as code, each
 * `<bom>`'s roll-up at the plan's quantity (`designRollUps`, as the page's host prices it), read by `logisticsPlan`:
 * how each line is filled and by whom, what is short and what would fill it, each order's order-by date for the
 * plan's build date, the services' fees and the landed cost. A short line, a late order and what the plan cannot
 * route or read are its problems.
 */
async function checkPlan({ base, rel }, today = new Date().toISOString().slice(0, 10)) {
    const { runCodeHeadless } = await import('./code.mjs');
    const { logisticsPlan, joinRef, planReads } = await import('../../domain/world/logistics.js');
    const read = async r => {
        const out = await runCodeHeadless({ path: path.posix.basename(r), source: await readFile(path.join(base, r), 'utf8') }, { folder: path.join(base, path.posix.dirname(r)) });
        return out.document?.document ?? null;
    };
    const plan = await read(rel);
    if (!plan)
        throw Error(`${rel} declares no logistics plan`);
    const here = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    const quantity = plan.quantity ?? 1;
    const asked = (plan.boms ?? []).map(b => ({ path: joinRef(here, b.ref), qty: b.qty ?? 1 }));
    const priced = await designRollUps(base, asked.map(b => ({ path: b.path, quantities: [quantity * b.qty] })));
    const boms = asked.map((b, i) => ({ ...b, rollup: priced[i]?.rollup ?? null, ...(priced[i]?.error ? { error: priced[i].error } : {}) }));
    // The supplier files its routes and its offers name, and the earlier plans it holds stock from: one list, the page's too.
    const wanted = planReads(plan, rel, boms);
    const readAll = async paths => Object.fromEntries((await Promise.all(paths.map(async at => [at, await read(at).catch(() => null)]))).filter(([, d]) => d));
    const suppliers = await readAll(wanted.suppliers);
    const plans = await readAll(wanted.plans);
    const out = logisticsPlan({ plan, planPath: rel, suppliers, plans, boms, today });
    const problems = out.problems.length + out.short.length + out.orders.filter(o => o.late).length + out.unrouted.length + out.unsourced.length;
    return { report: { file: rel, kind: 'logistics', name: plan.name ?? null, today, ...out }, problems };
}

async function checkSystems({ base, rel }) {
    const report = await checkSystemsFile(base, rel);
    return { report, problems: report.status === 'pass' ? 0 : 1 };
}

const FIRMWARE_FILES = ['firmware.tsx', 'firmware.jsx', 'firmware.py', 'firmware.rs'];

const RELEASE_FILE = /\.firmware\.(?:[jt]sx|py|rs)$/i;
/** Folders not searched for releases. */
const NOT_SEARCHED = new Set(['node_modules', '.git', 'runs', 'build', 'dist']);
/** The release files under `dir`, `depth` folders down (0: only its own files). */
function releaseFiles(dir, depth) {
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return [];
    }
    return entries.flatMap(e => e.isFile() && RELEASE_FILE.test(e.name) ? [path.join(dir, e.name)]
        : e.isDirectory() && depth > 0 && !e.name.startsWith('.') && !NOT_SEARCHED.has(e.name) ? releaseFiles(path.join(dir, e.name), depth - 1) : []);
}
/**
 * Where a release named by its digest may be, in order: the definition's folder and every folder above it, then
 * cloud://home/user-commandagi/global (global), then the seeded accounts' hardware folders (`<account>/hardware/`, where a product's
 * firmware lives). Each candidate is a file whose text holds the digest.
 */
function releaseCandidates(abs, digest) {
    const dirs = [];
    for (let d = path.dirname(abs); ; d = path.dirname(d)) {
        dirs.push([d, 0]);
        if (path.dirname(d) === d)
            break;
    }
    dirs.push([path.join(ROOT, 'working/home+user-commandagi+global'), 0]);
    // An account's hardware/ is in its checkout: the whole account's (`home+<id>/hardware`) or its own (`home+<id>+hardware`).
    const drives = path.join(ROOT, WORKING_TREE);
    for (const name of existsSync(drives) ? readdirSync(drives) : [])
        dirs.push([/\+hardware$/.test(name) ? path.join(drives, name) : path.join(drives, name, 'hardware'), 4]);
    const seen = new Set();
    return dirs.flatMap(([d, depth]) => releaseFiles(d, depth)).filter(f => !seen.has(f) && seen.add(f) && readFileSync(f, 'utf8').includes(digest));
}
/**
 * A definition that names a release by digest, held to it (docs/devices.md § firmware): the release whose `sha256` is
 * the digest, found along the definition's search path; it must be for this definition (`device`), support its
 * revision, and its image file, when this computer has it, must have that digest. A firmware declaration
 * (`firmware.tsx`) beside the release holds the channels too.
 */
async function checkRelease({ rel, abs, def, report, named, skipped }, argv) {
    const digest = named.release;
    let found = null;
    for (const file of releaseCandidates(abs, digest)) {
        const doc = await readOntologyFile(file).catch(() => null);
        if (doc?.sha256 === digest) {
            found = { file, doc };
            break;
        }
    }
    if (!found)
        return skipped(`no release (<name>.firmware.tsx) with sha256:${digest.slice(0, 12)}… is in this definition's folder or a folder above it, in cloud://home/user-commandagi/global or in a seeded hardware folder`);
    const { file, doc: release } = found, at = path.dirname(file);
    const device = typeof release.device === 'string' ? (isAddress(release.device) ? addressPath(release.device) : path.resolve(at, release.device)) : null;
    const imageFile = typeof release.image === 'string' ? (isAddress(release.image) ? addressPath(release.image) : path.resolve(at, release.image)) : null;
    const bytes = imageFile && existsSync(imageFile) ? readFileSync(imageFile) : null;
    const image = bytes ? { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length } : null;
    const problems = releaseDefinitionProblems(def, release, { forThis: device === abs, image });
    const declaration = FIRMWARE_FILES.map(n => path.join(at, n)).find(f => existsSync(f));
    if (declaration)
        problems.push(...firmwareProblems(def, await readOntologyFile(declaration)).filter(p => p.field !== 'revision'));
    const shown = problems.filter(p => p.severity === 'error' || !argv.includes('--no-warnings'));
    const errors = shown.filter(p => p.severity === 'error').length;
    const relOf = f => path.relative(path.dirname(abs), f).split(path.sep).join('/');
    return {
        report: { ...report, firmware: def.firmware, release: relOf(file), version: release.version, ...(declaration ? { declaration: relOf(declaration) } : {}), name: `release ${release.version}`, errors, warnings: shown.length - errors, problems: shown },
        problems: errors,
    };
}

/** One run of a device definition's check: the firmware it names, held to it → { report, problems }. */
async function checkDefinition({ rel, abs }, argv) {
    const def = readDevice(await readOntologyFile(abs), rel);
    const base = { file: rel, kind: 'definition', ...(def.revision !== undefined ? { revision: def.revision } : {}) };
    const own = await checkFirmware({ rel, abs, def, report: base }, argv);
    const physics = inertialFindings(def, argv), model = modelFindings(def, abs);
    const problems = [...own.report.problems, ...model, ...physics.problems], errors = own.report.errors + physics.errors + model.length;
    return { report: { ...own.report, ...(physics.channels.length ? { physics: physics.channels } : {}), errors, warnings: own.report.warnings + physics.problems.length - physics.errors, problems }, problems: own.problems + physics.errors + model.length };
}
/** A 3D document model (a ref from the definition's folder) that is missing here or climbs above its drive's root. */
export function modelFindings(def, abs) {
    if (!isDocumentModel(def))
        return [];
    const file = def.model.file, escape = documentModelProblem(file, 'local://check/' + abs.split(path.sep).filter(Boolean).join('/'));
    if (escape)
        return [{ severity: 'error', field: 'model', message: escape }];
    return isAddress(file) || existsSync(path.resolve(path.dirname(abs), file)) ? [] : [{ severity: 'error', field: 'model', message: `model.file ${file} is not a file here (a ref from the definition's folder)` }];
}

/**
 * A definition's robot physics (docs/devices.md § inertial checks): each dynamics channel's inertials, and those of the
 * definition's own dynamics (a tree over several channels: reported with no channel), as findings.
 */
export function inertialFindings(def, argv = []) {
    const out = { problems: [], errors: 0, channels: [] };
    const sets = [...(def.channels ?? []).filter(c => c.dynamics).map(c => [c.id, c.dynamics, `channel ${c.id}`]), ...(def.dynamics ? [[null, def.dynamics, 'dynamics']] : [])];
    for (const [id, dynamics, where] of sets) {
        const r = checkInertials(dynamics);
        out.channels.push(id === null ? { links: r.links } : { channel: id, links: r.links });
        for (const [severity, list] of [['error', r.errors], ['warning', r.warnings]])
            for (const message of list)
                if (severity === 'error' || !argv.includes('--no-warnings'))
                    out.problems.push({ severity, field: 'dynamics', ...(id === null ? {} : { channel: id }), message: `${where}: ${message}` });
    }
    out.errors = out.problems.filter(p => p.severity === 'error').length;
    return out;
}

/** The firmware a definition names, held to it → { report, problems }; a definition that names none has nothing to hold. */
async function checkFirmware({ rel, abs, def, report }, argv) {
    const named = firmwareOf(def);
    if (!named)
        return { report: { ...report, firmware: null, note: 'it names no firmware: nothing to hold it to', errors: 0, warnings: 0, problems: [] }, problems: 0 };
    const skipped = reason => ({ report: { ...report, firmware: def.firmware, skipped: reason, errors: 0, warnings: 0, problems: [] }, problems: 1 });
    if (named.release)
        return checkRelease({ rel, abs, def, report, named, skipped }, argv);
    const at = isAddress(named.ref) ? addressPath(named.ref) : path.resolve(path.dirname(abs), named.ref);
    if (!at)
        return skipped(`${named.ref} is an address this computer has no copy of`);
    const file = existsSync(at) && statSync(at).isDirectory() ? FIRMWARE_FILES.map(n => path.join(at, n)).find(f => existsSync(f)) : existsSync(at) ? at : null;
    if (!file)
        return skipped(`${named.ref} holds no firmware declaration (${FIRMWARE_FILES[0]}: the channels it gives)`);
    const firmware = await readOntologyFile(file).catch(e => { throw Error(`${named.ref}: ${e.message}`); });
    const found = firmwareProblems(def, firmware).filter(p => p.severity === 'error' || !argv.includes('--no-warnings'));
    const errors = found.filter(p => p.severity === 'error').length;
    return { report: { ...report, firmware: def.firmware, declaration: path.relative(path.dirname(abs), file).split(path.sep).join('/'), name: firmware.name, errors, warnings: found.length - errors, problems: found }, problems: errors };
}

/** The line a person reads for one run. */
function sentence(report, problems) {
    if (report.error)
        return `check ${report.file}: not checked: ${typeof report.error === 'string' ? report.error : JSON.stringify(report.error)}`;
    if (['requirements', 'system', 'interface', 'flow'].includes(report.kind))
        return systemsSentence(report);
    if (report.kind === 'proposal') {
        const after = report.changes.flatMap(c => c.checks?.after ?? []);
        const stale = report.changes.filter(c => c.stale).length;
        return `check ${report.file}: change proposal ${report.title ? `"${report.title}" ` : ''}${report.status ? `(${report.status}) ` : ''}— ${report.changes.length} change(s)${stale ? `, ${stale} stale (the file changed since the edit was made)` : ''}; checks after approval: ${['passed', 'accepted', 'failed', 'skipped'].map(s => `${after.filter(v => v.status === s).length} ${s}`).join(', ')}${problems ? '' : ' — passed'}`;
    }
    if (report.kind === 'slice') {
        const each = report.checks.map(c => `${c.id} ${c.status}${c.reason ? ` (${c.reason})` : ''}`).join(', ');
        const s = report.slice, made = s ? `; ${s.technology === 'sla' ? `${s.layers} layers, ${s.resinMl} ml of resin` : `${s.filamentG} g of filament`}, ${s.timeS} s on the ${s.printer}` : '';
        return `check ${report.file}: ${report.part} with ${report.profile ?? 'the default profile'}: ${report.errors} error(s), ${report.warnings} warning(s); ${each}${made}`;
    }
    if (report.kind === 'definition')
        return report.firmware === null ? `check ${report.file}: ${report.note}${report.physics ? `; physics: ${report.errors} error(s), ${report.warnings} warning(s)${report.problems.length ? `; ${report.problems.map(p => p.message).join('; ')}` : ' — the inertials hold'}` : ''}`
            : report.skipped ? `check ${report.file}: firmware ${report.firmware} not checked: ${report.skipped}`
                : `check ${report.file}: firmware ${report.name} (${report.release ?? report.declaration}): ${report.errors} error(s), ${report.warnings} warning(s)${report.problems.length ? `; ${report.problems.map(p => p.message).join('; ')}` : report.release ? ' — it agrees' : ' — the channels agree'}`;
    if (report.kind === 'world')
        return `check ${report.file}: world ${report.name}: ${report.units} unit(s) of ${report.definitions} definition(s): ${report.errors} error(s), ${report.warnings} warning(s)${report.problems.length ? `; ${report.problems.map(p => p.message).join('; ')}` : ' — every unit\'s definition reads'}`;
    if (report.kind === 'logistics')
        return planWords(report, problems);
    if (report.kind === 'company' || report.kind === 'brand')
        return companySentence(report, problems);
    if (report.kind === 'geo')
        return geoSentence(report, problems);
    if (report.kind === '3d') {
        const each = report.checks.map(c => `${c.id} ${c.status}${c.reason ? ` (${c.reason})` : ''}`).join(', ');
        return `check ${report.file}: ${report.errors} error(s), ${report.warnings} warning(s), ${report.suppressed} accepted; ${each}${rollUpWords(report.logistics)}${report.ran ? `; ${kernelRunsWords(report.ran)}` : ''}`;
    }
    const part = (name, r) => r ? (r.error ? `${name} not run (${typeof r.error === 'string' ? r.error : JSON.stringify(r.error)})` : `${name} ${r.errors} error(s), ${r.warnings ?? 0} warning(s), ${r.suppressed ?? 0} accepted`) : null;
    const parts = report.parts ? (report.parts.error ? [`parts not run (${report.parts.error})`] : report.parts.map(c => part(c.check.id, c))) : [];
    return `check ${report.file}${report.board ? ` (with its board ${report.board})` : ''}: ${[part('erc', report.erc), part('drc', report.drc), ...parts, part('logistics', report.logistics), bodiesWords(report.bodies)].filter(Boolean).join('; ')}${rollUpWords(report.logistics?.logistics)}${problems ? '' : ' — passed'}`;
}

/** The join to a 3D model's bodies in words (`--bodies`), or null when it was not asked for. */
const bodiesWords = b => !b ? null : b.error ? `bodies of ${b.model} not read (${b.error})` : `bodies of ${b.model}: ${b.counts.mapped} mapped, ${b.counts.pn_mismatch} part number differs, ${b.counts.missing} with no body`;

/** A time in ms as a person reads it: "0.04 s", "2.4 s", "37 s". */
const secondsText = ms => ms < 100 ? `${(ms / 1000).toFixed(2)} s` : ms < 10000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
/**
 * What a swept check covered, so a pass claims no more than was checked: the grid, the cells between poses proved
 * clear, the pairs with cells left unproved, and the least distance measured.
 */
function sweptWords(s) {
    const step = a => { const d = Math.max(...a.values.slice(1).map((v, i) => v - a.values[i])); return a.unit === 'rad' ? `${Number((d * 180 / Math.PI).toFixed(2))}°` : `${Number(d.toFixed(2))} mm`; };
    const grid = s.axes.map(a => `${a.name} ${a.values.length} values, ${step(a)} apart`).join(' × ');
    const p = s.proof ?? { proved: 0, contact: [], unproved: [] };
    const open = p.unproved.length ? `; ${p.unproved.length} pair(s) with cells not proved clear (a contact there is not ruled out: ${p.unproved.slice(0, 3).map(u => `${u.a} / ${u.b}`).join(', ')}${p.unproved.length > 3 ? ', …' : ''})` : '';
    const least = s.least ? `; least distance ${Number(s.least.distance.toFixed(3))} mm (${s.least.a} / ${s.least.b})` : '';
    return `swept ${s.poses} pose(s): ${grid}${s.solved ? `; loops closed by ${s.solved.join(', ')}` : ''}; ${p.proved} cell(s) between poses proved clear${p.contact.length ? `, ${p.contact.length} pair(s) in contact` : ''}${open}${least}`;
}
/** How many findings of one rule a compact report shows. */
const SHOWN = 3;
/** Where a finding is, in a few words: its body and point, or the line of the element. */
function findingPlace(f) {
    const at = Array.isArray(f.world) ? ` at ${f.world.map(n => Math.round(n * 100) / 100).join(', ')}` : '';
    if (f.body)
        return ` [${f.body.name ?? f.body.id}${at}]`;
    const el = f.elements?.find(e => e.line);
    return el ? ` [line ${el.line}${el.ref ? `, ${el.ref}` : ''}]` : f.where ? ` [${f.where}]` : '';
}
/**
 * Standing findings (not accepted or permitted), grouped by rule: one line per rule, the first few of each below it.
 * `covered` lists the findings an accept or permit covers instead (`--raw`): each keeps the accept it names.
 */
function ruleLines(findings, indent, { covered = false } = {}) {
    const standing = findings.filter(f => covered ? (f.suppressedBy || f.permittedBy) : (!f.suppressedBy && !f.permittedBy && !f.accepted));
    const groups = new Map();
    for (const f of standing) {
        const key = `${f.severity ?? 'error'}\u0000${f.rule ?? f.kind ?? 'finding'}`;
        groups.set(key, [...(groups.get(key) ?? []), f]);
    }
    const rank = { error: 0, warning: 1 };
    return [...groups.entries()].sort(([a], [b]) => (rank[a.split('\u0000')[0]] ?? 2) - (rank[b.split('\u0000')[0]] ?? 2) || a.localeCompare(b)).flatMap(([key, list]) => {
        const [severity, rule] = key.split('\u0000');
        return [
            `${indent}${rule}: ${list.length} ${severity}${list.length === 1 ? '' : 's'}`,
            ...list.slice(0, SHOWN).map(f => `${indent}  ${f.message}${findingPlace(f)}`),
            ...(list.length > SHOWN ? [`${indent}  … ${list.length - SHOWN} more`] : []),
        ];
    });
}
/**
 * The report as a person reads it at a terminal: the verdict line, each check with its status and counts, and its
 * standing findings grouped by rule (the first few of each). The whole report is `--json` or `--out FILE`.
 */
export function compactReport(report, problems, { seconds, out } = {}) {
    const took = seconds === undefined ? '' : ` (${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s)`;
    const lines = [`${sentence(report, problems)}${took}`];
    // Where the 3D kernel ran (COMMANDAGI_THREED), said under every verdict that used it, the 3D one included.
    if (report.ran && (report.kind !== '3d' || report.error))
        lines.push(`  ${kernelRunsWords(report.ran)}`);
    const failures = report.detail?.failures ?? [];
    for (const f of failures)
        lines.push(`  ${f.name ? `${f.name} (${f.feature})` : f.feature}${f.type ? `, a ${f.type}` : ''}: ${f.message}`);
    // The build every check shares, then each check with the facts it read measured (IC1-09).
    if (report.kind === '3d' && !report.error && report.buildMs !== undefined)
        lines.push(`  build: ${secondsText(report.buildMs)}`);
    if (report.kind === '3d' && !report.error)
        for (const c of report.checks ?? []) {
            lines.push(`  ${c.id} (${c.kind}): ${c.status}${c.findings ? `, ${c.findings} finding(s)` : ''}${c.reason ? ` — ${c.reason}` : ''}${c.ms !== undefined ? ` (${secondsText(c.ms)})` : ''}`);
            if (c.data?.sweep)
                lines.push(`    ${sweptWords(c.data.sweep)}`);
            lines.push(...ruleLines((report.findings ?? []).filter(f => f.check === c.id), '    '));
        }
    if (report.kind === '3d' && !report.error && report.logistics?.lines)
        lines.push(...bulkLines(report.logistics));
    if (report.factory)
        lines.push(`  factory: ${report.factory.length ? `${report.factory.length} problem(s)` : 'pass'}`, ...report.factory.map(f => `    error: ${f.rule}: ${f.message}`));
    if (report.kind === 'logistics' && !report.error)
        lines.push(...planLines(report));
    if ((report.kind === 'company' || report.kind === 'brand') && !report.error)
        lines.push(...companyLines(report));
    // `--raw`: the clashes the accepts and permits cover, as they would stand without them.
    if (report.kind === '3d' && report.raw?.length) {
        lines.push(`  raw: ${report.raw.length} accepted clash${report.raw.length === 1 ? '' : 'es'}`);
        lines.push(...ruleLines(report.raw, '    ', { covered: true }));
    }
    if (report.kind === 'circuit') {
        const section = (name, r) => {
            if (!r)
                return;
            if (r.error) {
                lines.push(`  ${name}: not run (${typeof r.error === 'string' ? r.error : JSON.stringify(r.error)})`);
                return;
            }
            lines.push(`  ${name}: ${r.errors ?? 0} error(s), ${r.warnings ?? 0} warning(s)${r.suppressed ? `, ${r.suppressed} accepted` : ''}`);
            lines.push(...ruleLines(r.violations ?? r.findings ?? [], '    '));
        };
        section('erc', report.erc);
        section('drc', report.drc);
        if (Array.isArray(report.parts))
            for (const c of report.parts)
                section(c.check?.id ?? 'parts', c);
        else if (report.parts?.error)
            section('parts', report.parts);
        section('logistics', report.logistics);
        section('bodies', report.bodies);
    }
    if (report.kind === 'proposal')
        for (const c of report.changes) {
            lines.push(`  ${c.n}. ${c.file} ← ${c.proposed}${c.stale ? ' (stale: the file is not the version the edit was made from)' : ''}`);
            lines.push(...c.lines.map(l => `     ${l}`));
            for (const v of c.checks?.after ?? [])
                if (v.status === 'failed' || v.status === 'skipped')
                    lines.push(`     after approval, check ${v.id} (${v.kind}) ${v.status}${v.reason ? `: ${v.reason}` : ''}`);
        }
    if (report.kind === 'definition')
        for (const p of report.problems ?? [])
            lines.push(`  ${p.severity}: ${p.message}`);
    const whole = out ? `the whole report is in ${out}` : 'the whole report: --json, or --out FILE';
    if (lines.length > 1)
        lines.push(`(${whole})`);
    return lines.join('\n');
}

const by = o => Object.entries(o ?? {}).map(([c, v]) => `${v} ${c}`).join(' + ') || '0';
/** A plan in words: its landed cost, what is short, and the order that must be placed first. */
function planWords(r, problems) {
    const cp = r.criticalPath;
    const first = cp.line === null ? 'no order states its lead time' : `order first: ${cp.line} from ${cp.offer}, ${cp.days} d before the build${cp.orderBy ? ` (by ${cp.orderBy})` : ''}`;
    const late = r.orders.filter(o => o.late).length;
    return `check ${r.file}: ${r.quantity} products${r.build ? ` built ${r.build}` : ''}; landed ${by(r.landed)} (goods ${by(r.goods)}, shipping ${by(r.shipping)}, services ${by(r.services)}); ${r.short.length} line(s) short, ${late} order(s) late; ${first}${problems ? '' : ' — passed'}`;
}
/**
 * A plan's lines a person reads: each short line with what would fill it (an error: this order cannot be filled), then
 * each order with its order-by date.
 */
function planLines(r) {
    const n = v => String(v);
    return [
        ...r.short.map(s => `  error: short: ${s.name} (${s.line}): ${n(s.covered)} of ${n(s.need)} covered, ${n(s.short)} short${s.next.length ? `; next: ${s.next.map(x => `${x.offer}${x.alternate ? ` (${x.alternate})` : ''} ${n(x.fills)}${x.confidence === 'indication' ? ' (an indication)' : ''}`).join(', ')}` : ''}`),
        ...r.orders.map(o => `  ${o.late ? 'late' : 'order'}: ${o.line} ${o.unit ? amountWords(o.qty, o.unit) : n(o.qty)}${o.ordered !== undefined ? ` (buy ${o.ordered}${o.pack !== undefined || (o.unit && o.unit !== 'each') ? ` × ${packWords(o.pack ?? 1, o.unit)}` : ''})` : ''} from ${o.offer}${o.alternate ? ` (${o.alternate})` : ''}${o.via ? ` through ${o.via}` : ''}: ${o.days === null ? 'lead not known' : `${o.days} d (lead ${o.leadTimeDays}, service ${o.serviceDays}, transit ${o.transitDays})${o.orderBy ? `, by ${o.orderBy}` : ''}`}`),
        // Stock on hand fills a line first; units bought ahead are this order's goods, for the later plan named.
        ...(r.stock ?? []).filter(s => s.line).map(s => `  on hand: ${s.line} ${n(s.used)} of ${n(s.qty)}${s.from ? ` bought ahead by ${s.from}` : ''}${s.arrives ? `, there by ${s.arrives}` : ''}`),
        ...(r.ahead ?? []).map(a => `  ahead: ${a.line} ${n(a.covered)} of ${n(a.qty)} bought for ${a.for}`),
        ...r.problems.map(p => `  problem: ${p.message}`),
    ];
}

/** An amount in its unit, its thousands in the larger one: 53 kg, 640 mm, 3. */
const amountWords = (v, unit) => { const a = amountOf(v, unit); return a.unit ? `${a.value} ${a.unit}` : String(a.value); };
/** What a use buys where it is not what it uses: "59 × 1 kg from prusa3d.com", "1 from eBay.de" (a share of one). */
const buyWords = (u, unit) => `${u.ordered}${u.pack !== undefined || (unit && unit !== 'each') ? ` × ${packWords(u.pack ?? 1, unit)}` : ''} from ${u.offer}`;
/**
 * A design's measures, each a line: what one product uses times each quantity, what the order needs (its spares and
 * attrition), and what is bought, in whole packs. "PETG: 530 g × 100 = 53 kg, need 58.3 kg, buy 59 × 1 kg from prusa3d.com".
 */
function bulkLines(rollup) {
    const out = [];
    for (const l of rollup.lines)
        if (measured(l.qty, l.unit) && l.sourcing) {
            const at = Object.entries(l.sourcing).map(([n, s]) => {
                const use = Math.round(l.qty * Number(n) * 10000) / 10000;
                return `× ${n} = ${amountWords(use, l.unit)}${s.need > use ? `, need ${amountWords(s.need, l.unit)}` : ''}, buy ${s.uses.map(u => buyWords(u, l.unit)).join(' + ') || 'nothing'}${s.short > 0 ? `, ${amountWords(s.short, l.unit)} short` : ''}`;
            });
            out.push(`  bulk: ${l.partNumber && l.partNumber !== l.name ? `${l.name} (${l.partNumber})` : l.name}: ${amountWords(l.qty, l.unit)} ${at.join('; ')}`);
        }
    return out;
}

/** The roll-up in words: the cost at each quantity and the longest lead time. */
function rollUpWords(r) {
    if (!r?.quantities)
        return '';
    const cost = r.quantities.map(q => `${q.quantity}: ${q.currency ? `${q.total}${q.totalHigh !== undefined ? ` to ${q.totalHigh}` : ''} ${q.currency}` : Object.entries(q.byCurrency ?? {}).map(([c, v]) => `${v}${q.byCurrencyHigh?.[c] > v ? ` to ${q.byCurrencyHigh[c]}` : ''} ${c}`).join(' + ')}${q.unpriced.length ? ` (${q.unpriced.length} unpriced)` : ''}${q.short?.length ? ` (${q.short.length} short)` : ''}`).join(', ');
    const via = r.criticalPath.path?.length > 1 ? r.criticalPath.path.join(' → ') : r.criticalPath.line;
    const lead = r.criticalPath.leadTimeDays === null ? 'no lead time known' : `longest lead ${r.criticalPath.leadTimeDays} d (${via})`;
    return `; unit cost at ${cost}; ${lead}`;
}

/**
 * Run the checks once (or, with --watch, each time the folder changes). `write` takes each report (one a file, in the
 * order the files are named); `say` the line; `signal` stops a watch; `service` is the 3D service to ask (default: this
 * installation's). Returns one file's report, or the array of them when several files are named.
 */
export async function check(argv, write = null, { say = line => process.stderr.write(line + '\n'), signal, service, live = {}, userDir = null } = {}) {
    // From the terminal (no `write`): the compact report on standard output, or with --json the whole report; --out
    // writes the whole report to a file too. A caller in code gets the report object and the line, as before.
    const terminal = write === null, json = argv.includes('--json'), outFile = flag(argv, 'out');
    // How long one call to the 3D service may take (./threed.mjs threeDTimeoutMs).
    if (flag(argv, 'timeout'))
        process.env.COMMANDAGI_THREED_TIMEOUT = flag(argv, 'timeout');
    const named = argv.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(argv[i - 1]));
    // The reports a batch of files gives, in the order of the files: --json prints them as an array.
    const reports = [];
    let several = false;
    const emit = (report, lines, compact) => {
        if (outFile)
            writeFileSync(path.resolve(outFile), JSON.stringify(report, null, 2) + '\n');
        if (!terminal || json) {
            if (write)
                write(report);
            else if (several)
                reports.push(report);
            else
                print(report);
            for (const line of lines)
                say(line);
        }
        else
            process.stdout.write(compact() + '\n');
    };
    // A firmware's PlatformIO file: its pin tables against its schematic (./firmware-pins.mjs).
    const ini = named.find(a => /(^|[\\/])platformio\.ini$/.test(a));
    if (ini) {
        if (named.length > 1)
            throw Error(`${ini} is checked alone: a firmware's pin tables are one file's (${USAGE})`);
        const { checkFirmware } = await import('./firmware-pins.mjs');
        const { report, problems } = await checkFirmware(ini, argv);
        const lines = report.targets.flatMap(t => [
            ...t.findings.map(f => `  ${f.severity}: ${f.where}: ${f.message}`),
            `check ${report.file} [env:${t.env}]: pins of ${t.part} in ${t.schematic}: ${t.bindings.length} binding(s), ${t.tables.reduce((n, x) => n + x.rows, 0)} table row(s); ${t.errors} error(s), ${t.warnings} warning(s)${t.errors ? '' : ' — passed'}`,
        ]);
        emit(report, lines, () => lines.join('\n'));
        process.exitCode = problems > 0 ? 1 : 0;
        return report;
    }
    const files = targets(argv);
    several = files.length > 1;
    const watching = argv.includes('--watch');
    if (several && watching)
        throw Error(`--watch takes one file: ${files.length} are named (${USAGE})`);
    if (several && outFile)
        throw Error(`--out writes one file's report: ${files.length} are named, so --json lists their reports, or check one file at a time`);
    const only = onlyOf(argv);
    const notThreeD = only.length ? files.find(f => !THREED.test(f.rel)) : undefined;
    if (notThreeD)
        throw Error(`--only names checks of a 3D document; ${notThreeD.rel} is not one`);
    // --bodies joins a circuit's board to a model: a run of any other file is refused, never silently passed.
    const notCircuit = flag(argv, 'bodies') !== undefined ? files.find(f => !CIRCUIT.test(f.rel)) : undefined;
    if (notCircuit)
        throw Error(`--bodies joins a board's components to a 3D document; ${notCircuit.rel} is not a circuit (.sch.*, .pcb.*)`);
    // --live: the catalogs' prices beside the declared ones (./supplier-prices.mjs), as this host's signed-in account.
    const priced = async report => {
        if (!argv.includes('--live'))
            return report;
        const { withLivePrices, liveFindings, LIVE_MARGIN } = await import('./supplier-prices.mjs');
        const margin = flag(argv, 'live-margin') !== undefined ? Number(flag(argv, 'live-margin')) : LIVE_MARGIN;
        // A live price outside the declared one is a warning of the cost check: the code may be out of date.
        const warned = (r, rollup, at = r) => {
            const found = liveFindings(rollup, margin);
            if (!found.length)
                return r;
            const check = at.checks?.find(c => c.kind === 'cost')?.id ?? at.logistics?.cost?.check ?? 'cost';
            const byId = new Map(rollup.lines.map(l => [l.id, l]));
            at.findings = [...(at.findings ?? []), ...found.map(f => ({ check, kind: 'cost', rule: f.rule, severity: f.severity, message: f.message, ...(f.line ? { body: { id: f.line, name: byId.get(f.line)?.name ?? f.line } } : {}), data: f.data }))];
            at.warnings = (at.warnings ?? 0) + found.length;
            return r;
        };
        const config = process.env.COMMANDAGI_CONFIG_DIR || (await import('./server.mjs')).defaultDirs().user;
        const options = {
            platform: async () => {
                const saved = await readFile(path.join(config, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
                const apiKey = process.env.COMMANDAGI_API_KEY || saved.apiKey;
                return { api: apiKey ? apiOrigin(process.env, saved) : null, apiKey: apiKey ?? null };
            },
            cacheFile: path.join(config, 'cache', 'supplier-prices.json'),
            ...live,
        };
        if (report.kind === '3d' && report.logistics) {
            const out = { ...report, logistics: await withLivePrices(report.logistics, options) };
            return warned(out, out.logistics);
        }
        if (report.logistics?.logistics) {
            const out = { ...report, logistics: { ...report.logistics, logistics: await withLivePrices(report.logistics.logistics, options) } };
            return warned(out, out.logistics.logistics, out.logistics);
        }
        return report;
    };
    // A batch and a watch keep one service up for every file and every run; a single run stops it after.
    const mine = !service;
    const own = files.some(f => THREED.test(f.rel) || TASK.test(f.rel)) ? (service ?? createThreeDService({ root: fileURLToPath(new URL('../../../', import.meta.url)) })) : null;
    const kept = own && (watching || several) ? { ...own, stop() { } } : own;
    let problems = 0;
    // The files whose run had a problem, so a batch says which: its exit code alone names none of them.
    const failing = [];
    // Each circuit's parts' pin maps, compared across the batch once every file has run.
    const pinMaps = [];
    // This checkout's 3D service source, read once and only when a place other than local answered (about 1 s of git).
    let checkout;
    const checkoutBuild = () => (checkout === undefined ? (checkout = threeDSourceBuild(ROOT)) : checkout);
    const once = async file => {
        const threeD = THREED.test(file.rel);
        let out;
        const started = Date.now(), runsBefore = own?.kernelRuns?.length ?? 0;
        // A 3D check builds and measures every body first, which takes a while on a large assembly: say so at once.
        if (terminal && threeD)
            process.stderr.write(`check ${file.rel}: building and measuring${only.length ? ` for ${only.join(', ')}` : ''}…\n`);
        try {
            out = threeD ? await checkThreeD(file, kept, { userDir, only, raw: argv.includes('--raw') }) : SLICE.test(file.rel) ? await (await import('./slicer-cli.mjs')).checkSliceSetup({ root: ROOT, ...file }) : TASK.test(file.rel) ? await checkTask(file, kept) : PLAN.test(file.rel) ? await checkPlan(file) : COMPANY.test(file.rel) ? await (await import('./company-check.mjs')).checkCompanyFile(file, flag(argv, 'on') ? { on: flag(argv, 'on') } : {}) : BRAND.test(file.rel) ? await (await import('./company-check.mjs')).checkBrandFile(file) : GEO.test(file.rel) ? await (await import('./geo-check.mjs')).checkGeoFile(file) : DEFINITION.test(file.rel) ? await checkDefinition(file, argv) : WORLD.test(file.rel) ? await (await import('./world-check.mjs')).checkWorldFile(file) : SYSTEMS_FILE.test(file.rel) ? await checkSystems(file) : await checkCircuit(file, argv);
            out = { ...out, report: await priced(out.report) };
            // A design that holds a plant (an operations system) is a facility: its stations' and resources' units, their
            // levels and their service zones are checked against the definitions it places (factory.js checkFactory).
            if (threeD && !out.report.error) {
                const plant = await checkPlant(file);
                if (plant) {
                    out = { ...out, report: { ...out.report, factory: plant }, problems: out.problems + plant.length };
                }
            }
        }
        catch (e) {
            if (!watching)
                throw e;
            out = { report: { file: file.rel, error: e.message }, problems: 1 };
        }
        // Where this run's kernel calls ran (COMMANDAGI_THREED): `place` and `build`, and each place passed over.
        const ran = kernelRunsSummary(own?.kernelRuns?.slice(runsBefore), { here: checkoutBuild });
        if (ran)
            out.report = { ...out.report, ran };
        // A verdict two builds measured is no one kernel's verdict (docs/deploy.md § the build a place runs).
        if (ran?.mixed)
            out = { ...out, problems: out.problems + 1 };
        if (out.pinMaps)
            pinMaps.push({ file: file.rel, parts: out.pinMaps });
        const report = watching ? { at: new Date().toISOString(), ...out.report } : out.report;
        emit(report, [sentence(out.report, out.problems)], () => compactReport(out.report, out.problems, { seconds: (Date.now() - started) / 1000, out: outFile }));
        // A batch is 1 while any of its files has a problem; one file is its own run's verdict (a watch's each run).
        problems = several ? problems + out.problems : out.problems;
        if (out.problems > 0)
            failing.push(file.rel);
        process.exitCode = problems > 0 ? 1 : 0;
        return out.report;
    };
    const runAll = async () => {
        const all = [];
        for (const file of files)
            all.push(await once(file));
        // One part number on one package has one pin map on every board of the batch.
        const across = several ? await checkPinMaps(pinMaps) : null;
        if (across) {
            const lines = [...across.report.findings.map(f => `  error: ${f.rule}: ${f.message}`), `check pin maps of ${across.report.files.length} circuits: ${across.problems} error(s)${across.problems ? '' : ' — passed'}`];
            emit(across.report, lines, () => lines.join('\n'));
            problems += across.problems;
            if (across.problems)
                failing.push('pin maps');
            process.exitCode = problems > 0 ? 1 : 0;
            all.push(across.report);
        }
        return several ? all : all[0];
    };
    let first;
    try {
        first = await runAll();
    }
    catch (e) {
        if (mine)
            own?.close?.();
        throw e;
    }
    if (several && json && !write)
        print(reports);
    // A batch says which of its files had a problem: the exit code alone names none.
    if (several && terminal)
        say(`check ${files.length} files: ${files.length - failing.filter(f => f !== 'pin maps').length} passed, ${failing.length} with problems${failing.length ? ` (${failing.join(', ')})` : ''}`);
    if (!watching) {
        if (mine)
            own?.close?.();
        return first;
    }
    const file = files[0];
    let timer = null, running = Promise.resolve();
    const folder = path.dirname(file.abs);
    const watcher = watchFolder(folder, (_event, name) => {
        if (name && /(^|\/)\.|~$/.test(String(name)))
            return;
        clearTimeout(timer);
        timer = setTimeout(() => { running = running.then(() => once(file), () => once(file)); }, 250);
    });
    let stop;
    try {
        await new Promise(resolve => {
            stop = () => resolve();
            if (signal)
                signal.aborted ? stop() : signal.addEventListener('abort', stop, { once: true });
            process.once('SIGINT', stop);
            process.once('SIGTERM', stop);
        });
    }
    finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        clearTimeout(timer);
        watcher.close();
        await running.catch(() => { });
        if (mine)
            own?.close?.();
    }
    return first;
}

const EXPORT_USAGE = 'commandagi export kicad <board.pcb.tsx | .pcb.py | .pcb.rs> [--out DIR] [--folder F] [--no-schematic]';
/**
 * `commandagi export kicad <board> [--out DIR]`: the board as a KiCad project (`pcb_export_kicad`, the same operation
 * as the editor's Export KiCad and the MCP tool): `<stem>.kicad_pcb`, `<stem>.kicad_sch` (with its symbol library and
 * sym-lib-table), `<stem>.kicad_pro` and fp-lib-table, written into DIR (default: beside the board). The footprint
 * libraries stay where they are; fp-lib-table names them from DIR. Prints the files written.
 */
export async function exportCli(argv, write = print) {
    const [format, ...rest] = argv;
    if (format !== 'kicad')
        throw Error(EXPORT_USAGE);
    // One board's export: a second path is refused by name, never dropped.
    onePath(rest, 'export kicad', { noun: 'board' });
    const file = target(rest.filter((a, i) => a !== '--no-schematic' && a !== '--out' && rest[i - 1] !== '--out'));
    if (!/\.pcb\./i.test(file.rel))
        throw Error(`${file.rel} is not a board in code (.pcb.tsx, .pcb.py, .pcb.rs): ${EXPORT_USAGE}`);
    const run = await circuitTools(file);
    const out = await run('pcb_export_kicad', rest.includes('--no-schematic') ? { schematic: false } : {}, { keep: true });
    if (out.error)
        throw Error(`${file.rel}: ${typeof out.error === 'string' ? out.error : JSON.stringify(out.error)}`);
    const boardDir = path.dirname(file.abs);
    const dir = path.resolve(flag(rest, 'out') ?? boardDir);
    mkdirSync(dir, { recursive: true });
    // A library is named from the project's folder: beside the board unless the project is written elsewhere.
    const fromDir = library => `\${KIPRJMOD}/${path.relative(dir, path.join(boardDir, library)).split(path.sep).join('/')}`;
    const written = [];
    for (const f of out.writes) {
        const name = path.basename(f.path), text = new TextDecoder().decode(f.bytes);
        const content = name === 'fp-lib-table' ? text.replace(/\(uri "\$\{KIPRJMOD\}\/([^"]*)"\)/g, (_m, l) => `(uri "${fromDir(l)}")`) : text;
        writeFileSync(path.join(dir, name), content);
        written.push(path.join(dir, name));
    }
    write({ board: file.rel, files: written });
    return written;
}

const IMPORT_USAGE = 'commandagi import kicad <board.kicad_pcb | .kicad_sch | .kicad_pro> [--folder F]';
/**
 * `commandagi import kicad <file>`: a KiCad file as a circuit in code (`kicad_import`, the import the editor makes when
 * it opens a loose KiCad file and saves it). The schematic, the board and the libraries their parts name are written
 * beside the KiCad file, under a stem that collides with nothing; the KiCad files are not changed. Prints the files
 * written and the import's report (what it could not carry).
 */
export async function importCli(argv, write = print) {
    const [format, ...rest] = argv;
    if (format !== 'kicad')
        throw Error(IMPORT_USAGE);
    const named = onePath(rest, 'import kicad', { noun: 'KiCad file' });
    if (!named || !/\.kicad_(?:pcb|sch|pro)$/i.test(named))
        throw Error(IMPORT_USAGE);
    const file = namedFile(named, flag(rest, 'folder'));
    const run = await circuitTools(file);
    const out = await run('kicad_import', {}, { keep: true });
    if (out.error)
        throw Error(`${file.rel}: ${typeof out.error === 'string' ? out.error : JSON.stringify(out.error)}`);
    const dir = path.dirname(file.abs), written = [];
    for (const w of out.writes) {
        // The KiCad files the circuit carries are named with the same text: they are not written again.
        const to = path.resolve(dir, w.path), bytes = Buffer.from(w.bytes);
        if (existsSync(to) && readFileSync(to).equals(bytes))
            continue;
        mkdirSync(path.dirname(to), { recursive: true });
        writeFileSync(to, bytes);
        written.push(to);
    }
    const { writes: _writes, files: _files, ...answer } = out;
    write({ from: file.rel, written, ...answer });
    return written;
}

/** The board commands of a terminal, each the operation tool of the same function (microfab EDA-17). */
const BOARD_COMMANDS = { layout: 'pcb_layout', route: 'pcb_route_nets', fabricate: 'pcb_fabricate' };
const boardUsage = command => `commandagi ${command} <board.pcb.tsx | .pcb.py | .pcb.rs> [--folder F] [--out ${command === 'fabricate' ? 'DIR' : 'BOARD'}] [--<option> <value>]… (commandagi ${command} <board> --help lists the options of ${BOARD_COMMANDS[command]})`;

/** `--budget-minutes 12` or `--budgetMinutes 12` → { budgetMinutes: 12 }, each value read as the tool's schema types it. */
function boardArgs(argv, schema, usage) {
    const props = schema?.properties ?? {}, args = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--'))
            continue;
        const key = a.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
        if (key === 'folder' || key === 'out') {
            i++;
            continue;
        }
        const p = props[key];
        if (!p || key === 'path' || key === 'display')
            throw Error(`${a} is not an option: ${usage}`);
        const type = Array.isArray(p.type) ? p.type.find(t => t !== 'null') : p.type;
        const next = argv[i + 1];
        if (type === 'boolean' && !/^(true|false)$/.test(next ?? '')) {
            args[key] = true;
            continue;
        }
        if (next === undefined)
            throw Error(`${a} needs a value: ${usage}`);
        i++;
        const one = (v, t) => {
            if (t === 'number' || t === 'integer') {
                const n = Number(v);
                if (v === '' || !Number.isFinite(n))
                    throw Error(`${a} is a number, not ${v}`);
                return n;
            }
            return t === 'boolean' ? v === 'true' : v;
        };
        args[key] = type === 'array' ? next.split(',').map(v => one(v.trim(), p.items?.type)) : type === 'object' ? JSON.parse(next) : one(next, type);
    }
    return args;
}

/**
 * `commandagi layout|route <board> [--out BOARD]` and `commandagi fabricate <board> [--out DIR]`, each with
 * `[--<option> <value>]…`: the placer and router (`pcb_layout`, `pcb_route_nets`) and the fabrication outputs
 * (`pcb_fabricate`), run on this computer by the operation tools the editor and the platform run (microfab EDA-17). A
 * layout or a route is written into the board's code, or into the board file BOARD names beside it; the fabrication files
 * (`<stem>-*`: Gerbers, drill, BOM, positions) beside the board, or into DIR. Every file is written once, at the end. The options are the tool's own
 * (`--help`). Prints the tool's answer and the files written; exits 1 when a layout or a route leaves a connection open.
 */
export async function boardCli(command, argv, write = print, say = line => process.stderr.write(`${line}\n`)) {
    const tool = BOARD_COMMANDS[command], usage = boardUsage(command);
    // One board's answer: a second is refused by name, never dropped (--out names a board file too, so its value is no path).
    const boards = namedPaths(argv).filter(a => /\.pcb\.(?:[jt]sx|py|rs)$/i.test(a));
    if (boards.length > 1)
        throw Error(`${command} takes one board: ${boards.length} are named (${boards.join(', ')}); run it once for each`);
    const named = argv.find(a => /\.pcb\.(?:[jt]sx|py|rs)$/i.test(a)) ?? (argv[0] && !argv[0].startsWith('--') ? argv[0] : undefined);
    const fileOf = () => target([named, ...(flag(argv, 'folder') ? ['--folder', flag(argv, 'folder')] : [])]);
    if (!named || argv.includes('--help')) {
        const schema = named ? (await circuitTools(fileOf())).schemaOf(tool) : null;
        write({ usage, ...(schema ? { options: Object.fromEntries(Object.entries(schema.properties).filter(([k]) => k !== 'path' && k !== 'display').map(([k, p]) => [k, p.description ?? p.type])) } : {}) });
        if (!named)
            process.exitCode = 1;
        return null;
    }
    const file = fileOf();
    if (!/\.pcb\./i.test(file.rel))
        throw Error(`${file.rel} is not a board in code (.pcb.tsx, .pcb.py, .pcb.rs): ${usage}`);
    // A layout or a route written elsewhere: --out names the board file, in the board's folder, since its references
    // (its schematic, its libraries) are paths from that folder.
    const editOut = command !== 'fabricate' && flag(argv, 'out') ? path.resolve(flag(argv, 'out')) : null;
    if (editOut && (path.dirname(editOut) !== path.dirname(file.abs) || !/\.pcb\.(?:[jt]sx|py|rs)$/i.test(editOut) || path.extname(editOut) !== path.extname(file.abs)))
        throw Error(`--out names the board file the ${command} is written to, beside ${file.rel} with its extension (its schematic and libraries are named from that folder): ${usage}`);
    const run = await circuitTools(file);
    const args = boardArgs(argv.filter(a => a !== named), run.schemaOf(tool), usage);
    const t0 = Date.now();
    say(`${command} ${file.rel}${Object.keys(args).length ? ` ${JSON.stringify(args)}` : ''}`);
    const out = await run(tool, args, { keep: true });
    if (out.error)
        throw Error(`${file.rel}: ${typeof out.error === 'string' ? out.error : JSON.stringify(out.error)}`);
    const boardDir = path.dirname(file.abs), outDir = path.resolve(flag(argv, 'out') ?? boardDir);
    const written = [];
    for (const w of out.writes) {
        // A made file (a Gerber, the BOM) goes beside the board or into --out DIR; an edit is the board's code, where it
        // is, or the board file --out names (microfab EDA-22). Every file is written once, after the tool is done.
        const edited = path.resolve(boardDir, w.path);
        const to = w.made ? path.join(outDir, path.basename(w.path)) : editOut && edited === file.abs ? editOut : edited;
        const bytes = Buffer.from(w.bytes);
        if (existsSync(to) && readFileSync(to).equals(bytes))
            continue;
        mkdirSync(path.dirname(to), { recursive: true });
        writeFileSync(to, bytes);
        written.push(to);
    }
    const { writes: _writes, ...answer } = out;
    write({ board: file.rel, seconds: Math.round((Date.now() - t0) / 100) / 10, ...answer, written });
    if (answer.complete === false)
        process.exitCode = 1;
    return { ...answer, written };
}

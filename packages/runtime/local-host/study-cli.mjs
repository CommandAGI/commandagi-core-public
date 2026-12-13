/**
 * `commandagi study check | run | results <file.study.tsx>` and `commandagi fea install | status`: a study from the
 * command line, on this computer only (docs/formats.md § studies).
 *
 *   check     what the study lacks before it can run (no solve): one check record each; exit 1 when one fails
 *   run       the sweep: the part built and exported by the local 3D service, each level solved by the local fea
 *             kernel, the runs written beside the study; prints the verdict; exit 1 unless it passes. `--keep finest`
 *             keeps the deck and results of the finest level only (a sweep of three levels can be 800 MB);
 *             `--keep field` only the finest level's field (what the study mode draws) and every level's log
 *             An arm-design study scores each variant here and ranks them; `--adopt` writes the best one into the
 *             definition it varies (an edit of its code)
 *   results   the newest sweep's verdict (its evidence/checks.json)
 *   new       a flow study of a part (`--kind flow`), and its surfaces as STL, made by the local 3D kernel
 *             (./flow-study.mjs); a flow study's run is solved by the flow kernel (OpenFOAM in a container)
 *   fea install   build the fea kernel's image (docker; its selfcheck runs in the build)
 *   fea status    whether this computer can run the fea kernel, and how
 *
 * The runs name the principal `--principal` (person:<id> or agent:<id>; default person:local, the person at this
 * terminal). The materials tables are those along the study's folder up to --folder, the user level's, then the
 * shipped table.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { folderSink } from './control.mjs';
import { createAgentWrites, runRecordReader } from './agent-writes.mjs';
import { codeSandboxDir, folderReader } from './code.mjs';
import { loadDocumentTools, loadFacePickCheck, materialTablesFrom } from './threed-cli.mjs';
import { validateDesign } from './validate.mjs';
import { proposeInFolder } from './change-proposals.mjs';
import { benchAttempts, benchGripper, benchThread } from './bench.mjs';
import { summarizeGripper } from '../../domain/world/gripper-benchmark.js';
import { createFeaService, feaKernelDir, feaRuntime, feaTransport, installFea } from './fea.mjs';
import { createThreeDService, threeDOp, kernelRunsSummary, kernelRunsWords } from './threed.mjs';
import { namedFile, onePath, readableWithin } from './paths.mjs';
import { armDesignEdit, declaredStudy, feaHere, latestSweep, partDocText, runStudyHere, shippedMaterials, studyCheckHere } from './studies.mjs';
import { STEP_RESPONSE } from '../../domain/world/studies.js';
import { ARM_DESIGN } from '../../domain/world/arm-design.js';
import { flowStudyProblems } from '../../domain/world/flow.js';
import { axisPick, flowStudyNameFor, newFlowStudy, writeBeside } from './flow-study.mjs';

const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const USAGE = 'commandagi study check|run|results <file.study.tsx> [--folder F] [--principal person:<id>] [--keep all|finest|field] [--adopt] | study new <part.3d.tsx> --kind flow --inlet … --outlet …';

/** The materials tables of a study's folder on this computer, nearest first, with the shipped table last. */
export function studyTables(dir, base, userDir, root) {
    const tables = materialTablesFrom(dir, userDir);
    const shipped = shippedMaterials(root);
    if (existsSync(shipped) && !tables.some(t => path.resolve(t.address) === path.resolve(shipped)))
        tables.push({ address: 'cloud://home/user-commandagi/global/materials/engineering.csv', text: readFileSync(shipped, 'utf8') });
    return tables;
}

/** The reader of a run's record of a command here: what the user level `userDir` records holds an agent's run (./agent-writes.mjs). */
export const runReaderOf = userDir => runRecordReader(userDir ? file => createAgentWrites({ userDir }).unrecorded(file, undefined, 'read') : undefined);

/** The runs beside a study on this computer: [{ id, run }]. A run an agent's process made is none (`readRunRecord`). */
export async function runsBeside(dir, readRunRecord = runRecordReader()) {
    const runs = path.join(dir, 'runs');
    if (!existsSync(runs))
        return [];
    const out = [];
    for (const id of readdirSync(runs))
        await readRunRecord(path.join(runs, id, 'run.json')).then(text => { const run = JSON.parse(text); if (run) out.push({ id, run }); }, () => { });
    return out;
}

/**
 * A level's console line: its nodes, time and equation solver when it solved, else why not (the kernel's refusal, or
 * the check that stopped the level, with the place it names), so a person watching the run knows without reading the
 * closing JSON.
 */
export function levelLine(lv, loadCase, entry) {
    const head = `level ${lv.level} (h ${lv.size} mm), ${loadCase}`;
    const r = entry.result;
    if (!r)
        return `${head}: refused: ${entry.refusal?.reason ?? entry.refusal?.error}`;
    const mesh = r.checks?.find(c => c.id === 'mesh' && c.value);
    const repaired = mesh ? ` (${mesh.value} inverted element(s) straightened)` : '';
    // Which equation solver ran and why (the kernel's choice by the level's size and the memory it has).
    const solver = r.solver?.choice ? `; ${r.solver.choice}` : '';
    if (r.solved)
        return `${head}: ${r.level?.nodes} nodes, ${r.solver?.seconds} s${repaired}${solver}`;
    const why = r.checks?.find(c => c.status === 'fail');
    return `${head}: not solved: ${why ? `${why.id}: ${why.detail}` : 'the kernel gave no reason'}${repaired}${solver}`;
}

export async function studyCli(argv, { root, userDir = null, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), env = process.env, threeD, fea, flow, now } = {}) {
    const [cmd] = argv;
    const target = argv.find((a, i) => i > 0 && !a.startsWith('--') && !argv[i - 1].startsWith('--'));
    if (cmd === 'new') {
        onePath(argv, 'study new', { skip: 1 });
        return newStudyCli(argv, target, { root, write, env, threeD });
    }
    if (!['check', 'run', 'results'].includes(cmd) || !target)
        throw Error(USAGE);
    // One study's answer: a second path is refused by name, never dropped.
    onePath(argv, `study ${cmd}`, { skip: 1 });
    const { base, rel } = namedFile(target, flag(argv, 'folder'));
    const dir = path.dirname(path.join(base, rel)), name = path.basename(rel);
    const read = async r => readFileSync(await readableWithin(base, r), 'utf8');
    if (cmd === 'results') {
        const readRunRecord = runReaderOf(userDir);
        const sweep = latestSweep(await runsBeside(dir, readRunRecord), name);
        if (!sweep)
            throw Error(`${rel} has no sweep beside it yet: run it (commandagi study run ${rel})`);
        const checks = JSON.parse(await readRunRecord(path.join(dir, 'runs', sweep.id, 'evidence', 'checks.json')));
        // checks.json names the study from its run's folder (../../X.study.tsx); the answer names it as it was asked.
        const { study: _fromRun, ...evidence } = checks;
        const out = { study: rel, sweep: `runs/${sweep.id}`, ...evidence };
        write(out);
        if (checks.status !== 'pass')
            process.exitCode = 1;
        return out;
    }
    const tables = studyTables(dir, base, userDir, root);
    if (cmd === 'check') {
        // A study that names a region is checked against the part itself, built here by the 3D kernel (./studies.mjs
        // `studyCheckHere`). The service starts only when the study needs it, and a part that cannot be built is said,
        // not passed off as checked.
        let service = null;
        try {
            const r = await studyCheckHere({
                rel, read, materials: tables, facePick: await loadFacePickCheck(),
                threeD: (op, docText, params) => threeD ? threeD(op, docText, params) : threeDOp(service ??= createThreeDService({ root, env }), op, docText, params),
            });
            const out = { study: rel, status: r.checks.some(c => c.status === 'fail') ? 'fail' : 'pass', checks: r.checks, part: r.part };
            write(out);
            if (r.part.unread)
                process.stderr.write(`study ${rel}: the region checks did not run: ${r.part.unread}\n`);
            if (out.status !== 'pass')
                process.exitCode = 1;
            return out;
        }
        finally {
            service?.close?.();
        }
    }
    const principal = flag(argv, 'principal') ?? 'person:local';
    // An arm-design study is scored here (./studies.mjs); the 3D kernel builds the links that name their parts, and
    // starts only when one does. `--adopt` writes the best variant into the definition the study varies, as an edit of
    // its code.
    const declaredKind = (await declaredStudy(rel, read)).kind;
    if (declaredKind === ARM_DESIGN) {
        let service = null;
        const r = await runStudyHere({ rel, read, sink: folderSink(dir), materials: tables, principal, replica: 'cli', now,
            threeD: (op, docText, params) => threeDOp(threeD ?? (service ??= createThreeDService({ root, env })), op, docText, params) })
            .finally(() => service?.close?.());
        const ranking = r.ranked.map(v => ({ rank: v.rank, variant: v.id, values: v.values, coverage: v.scores.coverage, collided: v.scores.collided, 'manipulability.min': v.scores.manipulability.min, 'torque.ratio': v.scores.torque.ratio, 'torque.dynamic': v.scores.dynamic?.needed.ratio ?? null, passed: v.criteria.filter(c => c.status === 'pass').map(c => c.id) }));
        let adopted = null;
        if (argv.includes('--adopt')) {
            const edit = await armDesignEdit({ rel, read, best: r.ranked[0], sweep: r.sweep });
            if (edit.text !== edit.before)
                writeFileSync(path.join(base, edit.file), edit.text);
            adopted = { file: edit.file, variant: r.ranked[0].id, values: r.ranked[0].values, changed: edit.text !== edit.before };
        }
        const out = { study: rel, sweep: `runs/${r.sweep}`, status: r.verdict.status, best: r.verdict.best, ranking, criteria: r.verdict.criteria, checks: r.verdict.checks, adopted, ran: r.ran };
        write(out);
        if (out.status !== 'pass')
            process.exitCode = 1;
        return out;
    }
    // A step-response study needs no kernel: the machine is stepped here (./studies.mjs).
    if (declaredKind === STEP_RESPONSE) {
        const r = await runStudyHere({ rel, read, sink: folderSink(dir), principal, replica: 'cli', now, globalDir: path.join(root, 'working/home+user-commandagi+global') });
        const out = { study: rel, sweep: `runs/${r.sweep}`, steps: r.steps.map(id => `runs/${id}`), status: r.verdict.status, criteria: r.verdict.criteria, checks: r.verdict.checks, gains: r.gains, ran: r.ran };
        write(out);
        if (out.status !== 'pass')
            process.exitCode = 1;
        return out;
    }
    const three = threeD ?? createThreeDService({ root, env });
    const kernel = fea ?? createFeaService({ root, env, log: line => process.stderr.write(`${line}\n`) });
    try {
        const r = await runStudyHere({
            rel, read, sink: folderSink(dir), materials: tables, principal, replica: 'cli', now, keep: flag(argv, 'keep'),
            flow: { ...(flag(argv, 'cpus') ? { cpus: Number(flag(argv, 'cpus')) } : {}), log: line => process.stderr.write(`flow: ${line}\n`), ...flow },
            threeD: (op, docText, params) => threeDOp(three, op, docText, params),
            fea: feaHere(feaTransport(kernel)),
            onLevel: (lv, loadCase, entry) => process.stderr.write(`${levelLine(lv, loadCase, entry)}\n`),
        });
        // `ran`: where the solver ran; `threeD`: where the 3D kernel built, exported and picked the part (COMMANDAGI_THREED).
        const threeDRan = kernelRunsSummary(three.kernelRuns);
        const out = { study: rel, sweep: `runs/${r.sweep}`, levels: r.levels.map(id => `runs/${id}`), status: r.verdict.status, criteria: r.verdict.criteria, checks: r.verdict.checks, material: r.material, ran: r.ran, ...(threeDRan ? { threeD: threeDRan } : {}) };
        if (threeDRan)
            process.stderr.write(`study ${rel}: ${kernelRunsWords(threeDRan)}\n`);
        write(out);
        if (out.status !== 'pass')
            process.exitCode = 1;
        return out;
    }
    finally {
        if (!threeD)
            three.close?.();
        if (!fea)
            kernel.close();
    }
}

const NEW_USAGE = 'commandagi study new <part.3d.tsx> --kind flow --inlet [id:]<-x|+x|…|pick JSON> … --outlet [id:]<…> … [--body B] [--nu m²/s] [--velocity m/s] [--cells nx,ny,nz] [--levels 1,2,4] [--limit m²/s²] [--name N.study.tsx] [--folder F]';
const flags = (argv, name) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] !== undefined ? [argv[i + 1]] : []));
/** A face pick from the command line: an axis (`-x`: the faces facing −x, the farthest that way) or a pick as JSON. */
function pickArg(text, what) {
    const axis = axisPick(text);
    if (axis)
        return axis;
    try {
        return JSON.parse(text);
    }
    catch {
        throw Error(`--${what} is an axis (-x, +x, -y, +y, -z, +z) or a face pick as JSON ({"kind":"face","select":{…}}), not ${text}`);
    }
}
/**
 * Every `--inlet` (or `--outlet`) → [{ id, faces }]. One may name its id first (`side:+y`); else the first is `inlet`
 * (`outlet`) and the next `inlet2`, `inlet3` …
 */
function endsArg(argv, what) {
    const given = flags(argv, what);
    if (!given.length)
        throw Error(`--${what} is required: an axis (-x, +y …) or a face pick as JSON, after an id and a colon when you name it\n${NEW_USAGE}`);
    return given.map((text, i) => {
        const named = /^([A-Za-z][A-Za-z0-9_-]*):(.+)$/.exec(text);
        return { id: named ? named[1] : i ? `${what}${i + 1}` : what, faces: pickArg(named ? named[2] : text, what) };
    });
}

/**
 * `commandagi study new <part> --kind flow …`: a flow study of a part, beside it (`<stem>-flow.study.tsx`), and the
 * STL files of its surfaces (one per inlet and outlet, and the walls), made from the part by the local 3D kernel
 * (./flow-study.mjs `newFlowStudy`). A study already there is not written over.
 */
async function newStudyCli(argv, target, { root, write, env, threeD }) {
    if (!target)
        throw Error(NEW_USAGE);
    if (flag(argv, 'kind') !== 'flow')
        throw Error(`study new makes a flow study (--kind flow); a structural study starts in the 3D editor's New study, or from its example (docs/formats.md § studies)\n${NEW_USAGE}`);
    const { base, rel } = namedFile(target, flag(argv, 'folder'));
    if (!/\.3d\.(tsx|jsx|py|rs)$/i.test(rel))
        throw Error(`${target} is not a 3D document (<name>.3d.tsx, .py or .rs)`);
    const dir = path.dirname(path.join(base, rel)), part = path.basename(rel);
    const name = flag(argv, 'name') ?? flowStudyNameFor(part);
    if (existsSync(path.join(dir, name)))
        throw Error(`${name} is already there; it is not written over (--name names another)`);
    const num = k => (flag(argv, k) === undefined ? undefined : Number(flag(argv, k)));
    const cells = flag(argv, 'cells')?.split(',').map(Number);
    const levels = flag(argv, 'levels')?.split(',').map(Number);
    const three = threeD ?? createThreeDService({ root, env });
    try {
        const read = async r => readFileSync(await readableWithin(base, r), 'utf8');
        const partText = await partDocText(rel, read);
        const out = await newFlowStudy({
            name, part, partText, threeD: (op, docText, params) => threeDOp(three, op, docText, params), draft: draftText, write: writeBeside(dir),
            inlets: endsArg(argv, 'inlet'), outlets: endsArg(argv, 'outlet'),
            ...(flag(argv, 'body') ? { body: flag(argv, 'body') } : {}), ...(num('nu') !== undefined ? { nu: num('nu') } : {}), ...(num('velocity') !== undefined ? { velocity: num('velocity') } : {}), ...(cells ? { cells } : {}), ...(levels ? { levels } : {}), ...(num('limit') !== undefined ? { limit: num('limit') } : {}),
        });
        const dirRel = path.posix.dirname(rel) === '.' ? '' : `${path.posix.dirname(rel)}/`;
        const answer = { study: `${dirRel}${out.study}`, stl: Object.fromEntries(Object.entries(out.stl).map(([k, v]) => [k, `${dirRel}${v}`])), surfaces: out.surfaces, problems: flowStudyProblems(out.doc).filter(c => c.status === 'fail') };
        write(answer);
        return answer;
    }
    finally {
        if (!threeD)
            three.close?.();
    }
}

/** The doors of a design folder on this computer (validate.mjs `files`). A run or a checks.json an agent's process made is not read. */
export function folderFiles(dir, readRunRecord = runRecordReader()) {
    return {
        list: async () => readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name),
        read: folderReader(dir, dir),
        runs: async () => runsBeside(dir, readRunRecord),
        checks: async id => readRunRecord(path.join(dir, 'runs', id, 'evidence', 'checks.json')).then(JSON.parse).catch(() => null),
    };
}

/**
 * Set a part's parameter on this computer through the operation tool the MCP offers (`threed_set_parameter`): the
 * edit written into the part's code, and the files it writes written here.
 */
export async function setParameterHere(dir, part, name, value, tools) {
    const tool = (tools ?? await loadDocumentTools()).find(t => t.name === 'threed_set_parameter');
    if (!tool)
        throw Error('the operation tools bundle has no threed_set_parameter (pnpm workbench:bundle)');
    const io = { read: folderReader(dir, dir, { bytes: true }), siblings: async () => [], list: async () => [], files: async () => [], kernel: async () => { throw Error('no kernel here'); } };
    const out = await tool.run({ name: part, bytes: new Uint8Array(readFileSync(path.join(dir, part))) }, { path: part, name, value }, io);
    if (out.error)
        throw Error(`${part}: ${JSON.stringify(out.result).slice(0, 300)}`);
    for (const w of out.writes ?? [])
        writeFileSync(path.join(dir, w.path), w.bytes);
}

/** A drafted study as code, written by the shared write-back (the same text the study mode writes). */
export async function draftText(name, doc) {
    const documents = await import(pathToFileURL(path.join(codeSandboxDir(), 'documents.js')).href).catch(e => { throw Error(`the code bundle is not built here (pnpm workbench:bundle): ${e.message}`); });
    const w = documents.writeBackDocument('study', '', null, doc, documents.codeStem(name));
    if (w.kind === 'refused')
        throw Error(`${name}: ${w.reason}`);
    return w.text;
}

/**
 * `commandagi validate <folder> [--draft] [--run] [--revise] [--principal person:<id>]`: the validation planner on a
 * design folder (./validate.mjs). With no flag it only plans; each flag allows one kind of act. Exit 1 unless every
 * entry of the plan after acting is current.
 */
export async function validateCli(argv, { root, userDir = null, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), env = process.env, threeD, fea, now } = {}) {
    const target = onePath(argv, 'validate', { noun: 'folder' });
    if (!target)
        throw Error('commandagi validate <folder> [--draft] [--run] [--revise] [--principal person:<id>]');
    const dir = path.resolve(target);
    const act = { draft: argv.includes('--draft'), run: argv.includes('--run'), revise: argv.includes('--revise') };
    const tables = studyTables(dir, dir, userDir, root);
    const three = threeD ?? createThreeDService({ root, env });
    const kernel = fea ?? createFeaService({ root, env, log: line => process.stderr.write(`${line}\n`) });
    try {
        const tools = act.revise ? await loadDocumentTools() : null;
        const out = await validateDesign({
            files: folderFiles(dir, runReaderOf(userDir)), sink: folderSink(dir), tables, principal: flag(argv, 'principal') ?? 'person:local', replica: 'cli', act, now,
            threeD: (op, docText, params) => threeDOp(three, op, docText, params),
            fea: feaHere(feaTransport(kernel)),
            setParameter: (part, name, value) => setParameterHere(dir, part, name, value, tools),
            writeDraft: async (name, doc) => writeFileSync(path.join(dir, name), await draftText(name, doc)),
            proposeChange: change => proposeInFolder({ dir, principal: flag(argv, 'principal') ?? 'person:local', now: now ? () => Date.parse(now()) : undefined, ...change }),
            onStep: a => process.stderr.write(`${a.action} ${a.study ?? a.part}${a.value !== undefined ? ` ${a.parameter} = ${a.value}` : ''}${a.status ? `: ${a.status}` : ''}\n`),
        });
        write(out);
        if (out.after.some(e => e.action !== 'current'))
            process.exitCode = 1;
        return out;
    }
    finally {
        if (!threeD)
            three.close?.();
        if (!fea)
            kernel.close();
    }
}

/**
 * The running host's thread doors for the harness, with this machine's host token: a thread is started and its turn
 * put as the person at this computer, as `commandagi agents ask` does. The turn's answer streams one event a line.
 */
export async function hostDoors(userDir) {
    const { probeHost } = await import('./service.mjs');
    const found = await probeHost(userDir ?? undefined);
    if (!found)
        throw Error('nothing is hosting this machine — run `commandagi daemon start`: the harness runs its threads on the host');
    const call = (route, body) => fetch(`http://127.0.0.1:${found.record.port}${route}`, { method: 'POST', headers: { authorization: `Bearer ${found.record.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = async r => { const b = await r.json().catch(() => ({})); if (!r.ok) throw Error(b.error ?? `HTTP ${r.status}`); return b; };
    const addressOf = new Map();
    return {
        async start({ folder, agent, title }) {
            const started = await json(await call('/agents/threads', { agent, folder, title: title ?? `gripper benchmark · ${path.basename(folder)}` }));
            const runDir = path.join(folder, 'runs', started.run.id);
            addressOf.set(runDir, started.address);
            return { runDir };
        },
        async turn({ runDir, text }) {
            const r = await call('/agents/turn', { run: addressOf.get(runDir), text });
            if (!r.ok)
                throw Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
            let end = null, buf = '';
            for await (const chunk of r.body) {
                buf += Buffer.from(chunk).toString('utf8');
                for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
                    const e = JSON.parse(buf.slice(0, i));
                    if (e.type === 'end' || e.type === 'error')
                        end = e.type === 'error' ? { state: 'failed', message: e.message } : e;
                }
            }
            return end;
        },
        stop: ({ runDir }) => call('/agents/stop', { run: addressOf.get(runDir) }).then(json),
    };
}

const BENCH_USAGE ='commandagi bench factory [<task.3d.tsx | folder> …] [--policy scripted | agent:<route> | plan:<plan.json>] [--seeds 1,2,3] [--out DIR] [--shots] | commandagi bench gripper <folder> [--done <ISO time>] | bench gripper --thread <run folder> | bench gripper run --agent <route or instance> [--runs N] [--first N] [--parallel N] [--minutes M] [--out DIR]';

/**
 * `commandagi bench gripper …`: the gripper benchmark's score of one attempt's folder, of one thread (its folder and
 * its done event), or of attempts the live harness starts on the running host (./bench.mjs). The harness appends each
 * attempt's result to `<out>/results.jsonl` as its turn ends and prints the summary (mean, sd, range per agent).
 */
export async function benchCli(argv, { root, userDir = null, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), env = process.env, threeD, host: givenHost } = {}) {
    const [which, target] = argv;
    if (which === 'factory')
        return (await import('./factory-bench.mjs')).factoryBenchCli(argv.slice(1), { root, write, env, host: givenHost ?? null, userDir });
    if (which !== 'gripper' || !target)
        throw Error(BENCH_USAGE);
    const thread = flag(argv, 'thread');
    if (target.startsWith('--') && !thread)
        throw Error(BENCH_USAGE);
    if (target !== 'run' && !thread)
        // One attempt's folder: a second path is refused by name, never dropped.
        onePath(argv, 'bench gripper', { skip: 1, noun: 'folder' });
    const three = threeD ?? createThreeDService({ root, env });
    const threeDCall = (op, docText, params) => threeDOp(three, op, docText, params);
    const readRunRecord = runReaderOf(userDir);
    const scoreThread = runDir => benchThread({ runDir, filesOf: dir => folderFiles(dir, readRunRecord), tablesOf: dir => studyTables(dir, dir, userDir, root), threeD: threeDCall, readRunRecord });
    try {
        if (thread) {
            const out = await scoreThread(path.resolve(thread));
            write(out);
            return out;
        }
        if (target === 'run') {
            const agent = flag(argv, 'agent');
            if (!agent)
                throw Error(BENCH_USAGE);
            const out = path.resolve(flag(argv, 'out') ?? path.join(process.cwd(), 'gripper-bench'));
            const host = givenHost ?? await hostDoors(userDir);
            const lines = path.join(out, 'results.jsonl');
            await mkdir(out, { recursive: true });
            const results = await benchAttempts({
                host, agent, out, runs: Number(flag(argv, 'runs') ?? 3), first: Number(flag(argv, 'first') ?? 1), parallel: Number(flag(argv, 'parallel') ?? 1),
                timeoutMs: Number(flag(argv, 'minutes') ?? 90) * 60000, readRunRecord, score: scoreThread,
                onResult: async r => { await appendFile(lines, JSON.stringify(r) + '\n'); process.stderr.write(`${agent}-${r.attempt}: ${r.thread.state}, score ${r.score} (${r.thread.minutes} min)\n`); },
            });
            const summary = { results: lines, attempts: results.map(r => ({ attempt: r.attempt, folder: r.thread.folder, state: r.thread.state, score: r.score })), summary: summarizeGripper(results) };
            write(summary);
            return summary;
        }
        const dir = path.resolve(target);
        const out = await benchGripper({ files: folderFiles(dir, readRunRecord), tables: studyTables(dir, dir, userDir, root), threeD: threeDCall, doneAt: flag(argv, 'done') });
        write(out);
        return out;
    }
    finally {
        if (!threeD)
            three.close?.();
    }
}

export async function feaCli(argv, { root, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n') } = {}) {
    const [cmd = 'status'] = argv, dir = feaKernelDir(root);
    if (cmd === 'status')
        return write({ dir, ...feaRuntime({ dir }) });
    if (cmd === 'install') {
        const { tag } = await installFea({ root, output: process.stderr });
        return write({ dir, installed: tag });
    }
    throw Error(`unknown fea command: ${cmd} (install | status)`);
}

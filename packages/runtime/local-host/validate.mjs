/**
 * The validation planner on this computer (docs/formats.md § studies: the validation planner): read a design folder,
 * plan (packages/domain/world/validation.js), and act on the plan when asked:
 *
 *   draft    write each drafted study beside its part (`<part>.study.tsx`, its code from the shared write-back)
 *   run      run each study that never ran or is stale (a structural one through the fea kernel; another kind through
 *            the runner its kind registered, `registerStudyRunner`)
 *   revise   for a failed study that names `<revise parameter min max>`: set the parameter in the part's code
 *            (threed_set_parameter: the edit written into the code), run again, and search until the criteria hold
 *            or the bounds are spent; the part keeps the weakest value that passed. For a failed step-response study
 *            that names `<tune joint kp kv>`: search the gains (./studies.mjs tuneStepResponse), each candidate a run,
 *            and propose what passes as a change of the unit's calibration (`proposeChange`), never written here
 *
 * The caller gives the folder's doors: `files` { list() → names, read(name) → text | null, runs() → [{ id, run }],
 * checks(id) → the sweep's checks.json | null, write(name, text) }, a `sink` for runs, the kernels (`threeD(op, docText,
 * params)`, `fea(op, files, params)`), the materials `tables`, and `setParameter(part, name, value)`.
 */
import { planValidation, searchRevisions } from '../../domain/world/validation.js';
import { kernelFile } from '../../domain/world/kernels.js';
import { materialsAlong } from '../../domain/world/materials.js';
import { STEP_RESPONSE } from '../../domain/world/studies.js';
import { ARM_DESIGN } from '../../domain/world/arm-design.js';
import { armMachineVersion, declaredStudy, latestSweep, partDocText, partImports, partPath, runStudyHere, stepMachineVersion, tuneStepResponse } from './studies.mjs';

const PART = /\.3d\.(tsx|jsx|py|rs)$/i, STUDY = /\.study\.(tsx|jsx|py|rs)$/i, SLICE = /\.slice\.(tsx|jsx|py|rs)$/i, CAM = /\.cam\.(tsx|jsx|py|rs)$/i;
const runners = new Map();

/**
 * The runner of a kind of study other than structural: `run({ name, read, sink, tables, kernels, principal, replica })`
 * → { sweep, verdict: { status, checks, criteria } }. Its sweep writes `evidence/checks.json` in the contract's shape
 * (docs/formats.md § studies), with `inputs`, so the planner reads it as it reads a structural one.
 */
export function registerStudyRunner(kind, run) {
    runners.set(kind, run);
}
// A step-response study needs no kernel: the planner runs it as `commandagi study run` does (./studies.mjs).
registerStudyRunner(STEP_RESPONSE, ({ name, read, sink, principal, replica }) => runStudyHere({ rel: name, read, sink, principal, replica }));
// Nor does an arm-design study, but for its links that name their parts: the 3D kernel builds those.
registerStudyRunner(ARM_DESIGN, ({ name, read, sink, tables, kernels, principal, replica }) => runStudyHere({ rel: name, read, sink, materials: tables, threeD: kernels?.threeD, principal, replica }));

/** The design a folder holds (validation.js `planValidation`'s input). */
export async function readDesign({ files, tables, threeD }) {
    const names = (await files.list()).sort();
    const read = async name => { const t = await files.read(name); if (t === null) throw Error(`${name} does not exist`); return t; };
    const versions = {};
    for (const n of names.filter(n => PART.test(n) || STUDY.test(n)))
        versions[n] = (await kernelFile(await read(n))).id;
    const runs = await files.runs();
    const studies = [];
    for (const n of names.filter(n => STUDY.test(n))) {
        try {
            const study = await declaredStudy(n, read);
            // A step-response study's part is a machine (a definition, or a unit with its calibration): its version
            // is theirs, as its sweep keeps it.
            if (study.kind === STEP_RESPONSE)
                versions[partPath(n, study)] = await stepMachineVersion({ rel: n, read });
            // An arm-design study's part is the definition it varies: its version is that file's and its links' parts'.
            if (study.kind === ARM_DESIGN)
                versions[partPath(n, study)] = await armMachineVersion({ rel: n, read });
            const sweep = latestSweep(runs, n);
            const machine = study.kind === STEP_RESPONSE || study.kind === ARM_DESIGN;
            studies.push({ path: n, study, partPath: partPath(n, study), ...(machine ? {} : { imports: await partImports(partPath(n, study), read) }), ...(sweep ? { latest: { ...(await files.checks(sweep.id)), sweep: sweep.id } } : {}) });
        }
        catch (e) {
            studies.push({ path: n, study: null, partPath: '', error: e.message });
        }
    }
    // Which setups make which part: a slicing or machining setup names its source part by file name.
    const madeBy = {};
    for (const n of names.filter(n => SLICE.test(n) || CAM.test(n))) {
        const text = await read(n);
        for (const p of names.filter(p => PART.test(p)))
            if (text.includes(p.replace(/\.3d\.(tsx|jsx|py|rs)$/i, '')))
                (madeBy[p] ??= []).push({ path: n, process: SLICE.test(n) ? 'print' : 'mill' });
    }
    const parts = [];
    for (const n of names.filter(n => PART.test(n))) {
        const part = { path: n, ...(madeBy[n] ? { madeBy: madeBy[n] } : {}) };
        if (threeD) {
            try {
                const { observation } = await threeD('observe', await partDocText(n, read), { digest: '', materials: materialsAlong(tables) });
                const bodies = observation.bodies ?? [];
                if (bodies.length) {
                    part.bounds = { min: [0, 1, 2].map(i => Math.min(...bodies.map(b => b.bounds.min[i]))), max: [0, 1, 2].map(i => Math.max(...bodies.map(b => b.bounds.max[i]))) };
                    part.bodies = bodies.map(b => ({ id: b.id, ...(b.mass?.massFrom?.material ? { material: b.mass.massFrom.material } : {}) }));
                }
            }
            catch (e) {
                part.error = e.message;
            }
        }
        parts.push(part);
    }
    return { parts, studies, versions, tables };
}

/** How many times the planner plans and acts in one call: a run's verdict can call for a revision, which runs again. */
const ROUNDS = 3;

/**
 * Plan a design folder and act on the plan as `act` allows ({ draft, run, revise }), in rounds: what a round did is
 * planned again, until nothing more is allowed or wanted. A study is revised at most once per call. → { plan (the
 * first), actions: [what was done, in order], after: the plan of the folder as it is now }.
 */
export async function validateDesign({ files, sink, tables, threeD, fea, setParameter, proposeChange = null, principal, replica, act = {}, now, writeDraft, onStep = () => { } }) {
    const read = async name => { const t = await files.read(name); if (t === null) throw Error(`${name} does not exist`); return t; };
    let plan = planValidation(await readDesign({ files, tables, threeD }));
    const first = plan;
    const revised = new Set();
    const actions = [];
    const step = a => { actions.push(a); onStep(a); };
    const runOne = async (entry) => {
        if (entry.kind === 'structural') {
            const r = await runStudyHere({ rel: entry.study, read, sink, materials: tables, threeD, fea, principal, replica, now });
            return { sweep: r.sweep, status: r.verdict.status, criteria: r.verdict.criteria.map(c => ({ id: c.id, status: c.status, value: c.value, limit: c.limit })) };
        }
        const run = runners.get(entry.kind);
        if (!run)
            return { status: 'unknown', reason: `no runner for ${entry.kind} studies on this computer` };
        const r = await run({ name: entry.study, read, sink, tables, kernels: { threeD, fea }, principal, replica });
        return { sweep: r.sweep, status: r.verdict.status };
    };
    /** Every parameter the study names, searched together (validation.js `searchRevisions`); a larger value is the stronger one. */
    async function revise(entry) {
        revised.add(entry.study);
        const names = entry.revise.map(r => r.parameter), base = { study: entry.study, part: entry.part, parameter: names[0], ...(names.length > 1 ? { parameters: names } : {}) };
        // The values now: `input` nodes of the graph the part's code declares (any of its languages).
        const nodes = Object.values(JSON.parse(await partDocText(entry.part, read)).nodes ?? {});
        const start = {};
        for (const n of names) {
            const node = nodes.find(x => x.type === 'input' && (x.label ?? x.id) === n);
            if (!node)
                return step({ action: 'revised', ...base, reason: `${entry.part} declares no parameter ${n}` });
            start[n] = Number(node.inputs?.value);
        }
        const show = values => names.length > 1 ? { values } : { value: values[names[0]] };
        const set = async values => { for (const n of names) await setParameter(entry.part, n, values[n]); };
        let last = start;
        const found = await searchRevisions(entry.revise, start, async values => {
            await set(values);
            last = values;
            const out = await runOne(entry);
            step({ action: 'revise', ...base, ...show(values), ...out });
            return { pass: out.status === 'pass' };
        });
        // The part keeps the weakest values that passed, or the values it had when none did. When the search ended on
        // other values, the kept ones are set and run once more, so the newest sweep is of the part as it is.
        if (names.some(n => last[n] !== found.values[n])) {
            await set(found.values);
            step({ action: 'revise', ...base, ...show(found.values), ...(await runOne(entry)), kept: true });
        }
        step({ action: 'revised', ...base, ...show(found.values), ...(found.unchanged ? { unchanged: true } : {}), reason: found.reason, tried: found.tried.map(t => ({ ...(names.length > 1 ? { values: t.values } : { value: t.values[names[0]] }), pass: t.pass })) });
    }
    /**
     * A failed step-response study's gains searched within its `<tune>` bounds; what passes is proposed as a change of
     * the unit's calibration (`proposeChange({ title, readme, changes: [{ file, text }] })`, a change proposal a
     * person approves), never written by the planner.
     */
    async function tune(entry) {
        revised.add(entry.study);
        const r = await tuneStepResponse({ rel: entry.study, read, sink, principal, replica, now, onTry: t => step({ action: 'tune', study: entry.study, ...t }) });
        const base = { action: 'tuned', study: entry.study, gains: r.found.gains, pass: r.found.pass, reason: r.found.reason, tried: r.found.tried.length };
        if (!r.edit)
            return step({ ...base, proposed: null, why: r.why });
        if (!proposeChange)
            return step({ ...base, proposed: null, why: 'this caller cannot propose a change: the calibration is not edited', edit: { file: r.edit.file, text: r.edit.text } });
        const title = `${entry.study.split('/').pop().replace(STUDY, '')} gains`;
        const readme = [`The validation planner searched the gains of ${entry.study} within its <tune> bounds (${r.found.tried.length} candidate runs) and found that it passes at:`, '', ...r.found.gains.map(g => `- ${g.joint}: kp ${g.kp} N·m/rad, kv ${g.kv} N·m·s/rad`), '', `The passing candidate's sweep is runs/${r.edit.run}. Approving writes these gains into ${r.edit.file}; the next run of the study then runs at them.`].join('\n');
        const proposed = await proposeChange({ title, readme, changes: [{ file: r.edit.file, text: r.edit.text }] });
        step({ ...base, proposed });
    }
    async function draft(entry) {
        const name = entry.part.replace(PART, '.study.tsx');
        if ((await files.read(name)) !== null)
            return step({ action: 'draft', part: entry.part, skipped: `${name} exists` });
        await writeDraft(name, entry.draft);
        step({ action: 'draft', part: entry.part, wrote: name });
    }
    const wanted = e => (e.action === 'draft' && act.draft) || ((e.action === 'run' || e.action === 'rerun') && act.run) || ((e.action === 'revise' || e.action === 'tune') && act.revise && !revised.has(e.study));
    for (let round = 0; round < ROUNDS && plan.some(wanted); round++) {
        for (const entry of plan.filter(wanted)) {
            if (entry.action === 'draft')
                await draft(entry);
            else if (entry.action === 'revise')
                await revise(entry);
            else if (entry.action === 'tune')
                await tune(entry);
            else
                step({ action: entry.action, study: entry.study, ...(await runOne(entry)) });
        }
        plan = planValidation(await readDesign({ files, tables, threeD }));
    }
    return { plan: first, actions, after: plan };
}

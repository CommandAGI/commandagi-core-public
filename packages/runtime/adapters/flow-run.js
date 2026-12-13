/**
 * The flow study runner (docs/formats.md § studies: a flow study): from a part's surfaces to a sweep run beside the
 * study. The 3D kernel's `surfaces` op cuts the part's fluid body into its inlets, outlets and walls (STL, metres); the
 * flow kernel's `solve` op (OpenFOAM, placed by `callKernel`: this computer, else the platform) solves the case at
 * every mesh level and answers its credibility checks, the field on a plane and the end of each level's solver log.
 * One run, simulated and `of` the study: its `outcomes` stream holds a record per level, per check and per criterion,
 * then the verdict; its `evidence/` holds the surfaces it sent, `checks.json` (the contract every kind of study writes),
 * `field.json` (what the study mode draws) and `logs/`. A study's result never counts as physical evidence.
 *
 * Runs anywhere: the local host (`commandagi study run`, MCP `study_run`), the page (the 3D app's study mode). The
 * caller gives its transports: `surfaces(study)` → the 3D kernel's answer, and `solve(files, params)` → { status, body }
 * (one call of the flow kernel's `solve`).
 */
import { RunWriter } from './streams.js';
import { flowCaseOf, flowMesh, flowStudyProblems, flowVerdict } from '../../domain/world/flow.js';
import { STUDY_OUTCOMES } from '../../domain/world/studies.js';

const bytesOf = b => {
    if (b instanceof Uint8Array)
        return b;
    const bin = atob(b), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
        out[i] = bin.charCodeAt(i);
    return out;
};
const enc = s => new TextEncoder().encode(s);
const finiteData = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && (typeof v !== 'number' || Number.isFinite(v))));

/** The 3D kernel's `surfaces` request of a flow study: its fluid body, and each inlet's and outlet's id and face pick. */
export const surfacesRequest = study => ({
    inlets: (study.inlets ?? []).map(i => ({ id: i.id, faces: i.faces })),
    outlets: (study.outlets ?? []).map(o => ({ id: o.id, faces: o.faces })),
    ...(study.fluid?.body ? { body: study.fluid.body } : {}),
});

/** Each patch's STL beside a study: `<study stem>.<patch>.stl`. */
export const surfaceFileOf = (studyName, patch) => `${studyName.split('/').pop().replace(/\.study\.(tsx|jsx|py|rs)$/i, '')}.${patch}.stl`;

/**
 * `sink`: the folder that holds runs/ (the study's folder); `study`: what the `.study.tsx` declares; `studyRef`: the ref
 * the run.json writes for it (`../../<name>.study.tsx`); `surfaces(request)` → the 3D kernel's `surfaces` answer for
 * the part the study names; `solve(files, params)` → { status, body }; `principal`: person:<id> | agent:<id>;
 * `inputs`: { study, part } content ids, kept in checks.json. → { sweep, verdict, surfaces, levels, ran }. Throws
 * before any run is written when the study cannot run as written or its surfaces cannot be made; a refusal of the
 * flow kernel closes the run with its reason and throws it.
 */
export async function runFlowSweep(sink, { study, studyRef, name, surfaces, solve, principal, replica, now, inputs, onLevel = () => { } }) {
    if (study?.kind !== 'flow')
        throw Error(`this runner runs flow studies, not ${study?.kind}`);
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a study run needs the principal that starts it (person:<id> or agent:<id>)');
    const failed = flowStudyProblems(study).filter(c => c.status === 'fail');
    if (failed.length)
        throw Error(`the study cannot run: ${failed.map(c => c.detail).join('; ')}`);
    const mesh = flowMesh(study);
    const made = await surfaces(surfacesRequest(study));
    if (!Array.isArray(made?.patches) || !made.patches.length)
        throw Error('the 3D kernel did not answer the surfaces of the part');
    const flowCase = flowCaseOf(study, made);
    const files = Object.fromEntries(made.patches.map(p => [p.name, p.stl]));
    const params = { ...flowCase, patches: flowCase.patches.map(({ stl: _s, ...p }) => ({ ...p, area: made.patches.find(m => m.name === p.name)?.area })) };
    const label = name ?? studyRef.split('/').pop();
    const [who, id] = [principal.split(':')[0], principal.slice(principal.indexOf(':') + 1)];
    const sweep = await RunWriter.start(sink, { ofRef: studyRef, reality: 'simulation', replica, ...(now ? { now } : {}), kind: 'recipe', title: `${label}: flow at ${mesh.levels.length} levels`, simulator: { driver: 'flow', settings: { levels: mesh.levels.length, cells: mesh.cells.join(' × '), multipliers: mesh.levels.join(', '), inlets: (study.inlets ?? []).length, outlets: (study.outlets ?? []).length } } });
    sweep.join({ [who]: id, reason: 'ran the study' });
    const outcomes = await sweep.open(null, STUDY_OUTCOMES);
    const evidence = `runs/${sweep.id}/evidence`;
    try {
        for (const p of made.patches)
            await sweep.put(`${evidence}/surfaces/${p.name}.stl`, enc(p.stl));
        const answer = await solve(files, params);
        const ran = answer.body?.ran ?? null;
        if (answer.status !== 200)
            throw Error(`the flow kernel refused the case: ${answer.body?.reason ?? answer.body?.error ?? `HTTP ${answer.status}`}`);
        const result = answer.body.result;
        const outputs = answer.body.outputs ?? {};
        if (outputs.field?.bytes)
            await sweep.put(`${evidence}/field.json`, bytesOf(outputs.field.bytes));
        for (const [k, f] of Object.entries(outputs))
            if (/^log-\d+x$/.test(k) && f?.bytes)
                await sweep.put(`${evidence}/logs/${k.slice(4)}.simpleFoam.log`, bytesOf(f.bytes));
        for (const l of [...result.levels].reverse()) {
            outcomes.append({ src: 'sim', kind: 'event', event: 'level', data: finiteData({ k: l.k, cells: l.cells, iterations: l.iterations, ms: l.ms, pressureDrop: l.pressureDrop }) });
            onLevel(l);
        }
        const verdict = flowVerdict(study, result, { assumed: mesh.assumed });
        for (const c of verdict.checks)
            outcomes.append({ src: 'sim', kind: 'event', event: 'check', data: { id: c.id, status: c.status, detail: String(c.detail).slice(0, 1000) } });
        for (const c of verdict.criteria)
            outcomes.append({ src: 'sim', kind: 'event', event: 'criterion', data: finiteData({ id: c.id, quantity: c.quantity, status: c.status, limit: c.limit, value: c.value }) });
        outcomes.append({ src: 'sim', kind: 'event', event: 'verdict', data: { status: verdict.status } });
        const summary = { body: made.body, patches: made.patches.map(({ stl: _s, ...p }) => p), bounds: made.bounds, inside: made.inside, directions: made.directions };
        await sweep.put(`${evidence}/checks.json`, enc(JSON.stringify({ study: studyRef, kind: 'flow', status: verdict.status, ...(inputs ? { inputs } : {}), surfaces: summary, checks: verdict.checks, criteria: verdict.criteria, levels: [], cases: result.levels, ...(outputs.field?.bytes ? { field: 'field.json' } : {}), ran }, null, 2) + '\n'));
        sweep.run = { ...sweep.run, result: { summary: `${verdict.status}: ${verdict.criteria.map(c => `${c.id} ${c.status}`).join(', ') || 'no criteria'}`, status: 'ok', ref: 'evidence/checks.json', t: (now ?? (() => new Date().toISOString()))() } };
        await sweep.close({ reason: `verdict ${verdict.status}` });
        return { sweep: sweep.id, verdict, surfaces: summary, levels: result.levels, ran };
    }
    catch (err) {
        await sweep.close({ reason: `failed: ${err.message}` }).catch(() => { });
        throw err;
    }
}

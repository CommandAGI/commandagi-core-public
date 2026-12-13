/**
 * The study runner (docs/formats.md § studies): runs a structural study's sweep and writes it as runs beside the study.
 * One run per mesh level, holding each load case's solve (its `fea` stream, and the deck, results, field and log in
 * `evidence/<load case>/`), and one sweep run whose `outcomes` stream holds a record per level and load case, per
 * check and per criterion, then the verdict; its `evidence/checks.json` is every check and criterion (the contract
 * every kind of study writes). Every run is `of` the study and simulated: a study's result never counts as physical
 * evidence.
 *
 * Runs anywhere: the local host (MCP `study_run`, `commandagi study run`), the page (the 3D app's study mode). The
 * caller gives its transports: `exportStep({ bodies })` → { text } (the 3D kernel's STEP export), `faces(picks, {
 * bodies })` → [{ faces } | { refused }] (the 3D kernel's `faces` op on the same part) and `solve({ step, study, params
 * })` → { status, body } (one call of the `fea` kernel, placed by `callKernel`).
 */
import { RunWriter } from './streams.js';
import { fixtureRegionProblem, studyFacePicks, studyLevels, studyMaterial, studyVerdict, STUDY_OUTCOMES, STUDY_SOLVE } from '../../domain/world/studies.js';

// An output's bytes: base64 text as the contract carries it, or a Uint8Array where the transport decoded it as it
// arrived (the local host's: local-host/kernel-service.mjs `answerReader`, for outputs larger than a string).
const bytesOf = b64 => {
    if (b64 instanceof Uint8Array)
        return b64;
    const bin = atob(b64), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
        out[i] = bin.charCodeAt(i);
    return out;
};
// The deck holds the mesh (its nodes and elements), and the results hold it again: no Gmsh file is kept beside them.
const FILE_NAMES = { deck: 'job.inp', frd: 'job.frd', field: 'field.json', log: 'ccx.log' };
/** The files of a level that `keep` keeps: null is every file. */
const KEPT = { all: () => null, finest: finest => finest ? null : ['log'], field: finest => finest ? ['field', 'log'] : ['log'] };
const finiteData = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && (typeof v !== 'number' || Number.isFinite(v))));

/**
 * `sink`: the folder that holds runs/ (the study's folder); `study`: what the `.study.tsx` declares; `studyRef`: the ref
 * each run.json writes for it (`../../<name>.study.tsx`); `materials`: the materials tables along the study's search
 * path ([{ address, text }], nearest first); `exportStep({ bodies? })` → { text }: the part the study names, built and
 * exported; `faces(picks, { bodies? })`: which faces of that part each face pick finds; `principal`: person:<id> |
 * agent:<id>; `replica`: this recorder's id; `onLevel(level, loadCase, entry)` after each solve; `inputs`: { study: {
 * ref, id }, part: { ref, id } }, the content ids of the files it ran on, kept in checks.json so a planner knows when a
 * sweep is stale; `keep`: 'all' (every level's deck, results, field and log), 'finest' (those of the finest level, and
 * only the log of the coarser ones: a coarser level's numbers are in the outcomes stream) or 'field' (the finest level's
 * field, which the study mode draws, and every level's log: a few MB where the deck and results of 211,000 nodes are
 * 100 MB, PCBC-19). → { sweep, levels: [run ids], verdict, material, ran, results }. Throws before any run is written
 * when the study cannot be run as written (no size, no material row, no ν, a part whose build failed, a face pick the
 * 3D kernel refuses).
 */
export async function runStudy(sink, { study, studyRef, name, materials: tables, exportStep, faces, solve, principal, replica, now, inputs, keep = 'all', onLevel = () => { } }) {
    if (!Object.hasOwn(KEPT, keep))
        throw Error(`keep is all, finest or field, not ${keep}`);
    if (study?.kind !== 'structural')
        throw Error(`this runner runs structural studies, not ${study?.kind}`);
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a study run needs the principal that starts it (person:<id> or agent:<id>)');
    const { levels, assumed } = studyLevels(study);
    const material = studyMaterial(study.material, tables);
    const cases = (study.loadCases ?? []).map(c => c.id);
    if (!cases.length)
        throw Error('the study has no <loadCase>: nothing loads the part');
    const label = name ?? studyRef.split('/').pop();
    const [who, id] = [principal.split(':')[0], principal.slice(principal.indexOf(':') + 1)];
    const of = { ofRef: studyRef, reality: 'simulation', replica, ...(now ? { now } : {}) };

    // The part is built once and exported once; a build that fails is never meshed.
    const only = study.material?.body ? { bodies: [study.material.body] } : {};
    const exported = await exportStep(only);
    // Every face pick is answered by the 3D kernel (its `faces` op: one reading of the rule, which the study mode
    // draws too), and the fea kernel is sent the faces it found, by centre and area: a pick by `createdBy` or
    // `signature` then follows its face through edits, and what is drawn is what is meshed.
    const solved = structuredClone(study);
    const picks = studyFacePicks(solved);
    if (picks.length) {
        const answers = await faces(picks.map(p => p.holder[p.key]), only);
        picks.forEach((p, i) => {
            const a = answers[i];
            if (!a || a.refused !== undefined || !Array.isArray(a.faces))
                throw Error(`${p.where}: ${a?.refused ?? 'the 3D kernel did not answer its face pick'}`);
            // A fixture's region holds nodes only where its faces reach into its box: refused here, before a level is
            // meshed, rather than by the fea kernel after it is (`fixtureRegionProblem`, the rule the study mode's
            // list shows too).
            const region = fixtureRegionProblem(p.holder, a.faces.map(f => f.bbox));
            if (region)
                throw Error(`${p.where}: ${region}`);
            p.holder[p.key] = { kind: 'face', match: a.faces.map(f => ({ center: f.center, area: f.area })) };
        });
    }
    const sweep = await RunWriter.start(sink, { ...of, kind: 'recipe', title: `${label}: sweep of ${levels.length} levels`, simulator: { driver: 'fea', settings: { levels: levels.length, size: levels[0].size, order: levels[0].order, loadCases: cases.length } } });
    sweep.join({ [who]: id, reason: 'ran the study' });
    const outcomes = await sweep.open(null, STUDY_OUTCOMES);
    const results = [], runIds = [];
    let ran = null;
    try {
        for (const lv of levels) {
            const run = await RunWriter.start(sink, { ...of, kind: 'recipe', title: `${label}: level ${lv.level} (h ${lv.size} mm)`, simulator: { driver: 'fea', settings: { level: lv.level, size: lv.size, order: lv.order, sweep: sweep.id } } });
            run.join({ [who]: id, reason: 'ran the study' });
            runIds.push(run.id);
            const stream = await run.open(null, STUDY_SOLVE);
            for (const loadCase of cases) {
                // A level is sent only the files it keeps.
                const wanted = KEPT[keep](lv === levels.at(-1)), kept = wanted ? { outputs: wanted } : {};
                const answer = await solve({ step: exported.text, study: JSON.stringify(solved), params: { loadCase, size: lv.size, coarsest: levels[0].size, order: lv.order, material, hotspotRadius: 2 * levels[0].size, ...(study.solver?.timeout ? { timeout: study.solver.timeout } : {}), ...kept } });
                ran = answer.body?.ran ?? ran;
                const entry = { loadCase, level: lv.level, size: lv.size, run: run.id };
                if (answer.status === 200) {
                    for (const [k, f] of Object.entries(answer.body.outputs ?? {}))
                        if (FILE_NAMES[k] && f?.bytes && (!wanted || wanted.includes(k)))
                            await run.put(`runs/${run.id}/evidence/${loadCase}/${FILE_NAMES[k]}`, bytesOf(f.bytes));
                    entry.result = answer.body.result;
                    const r = entry.result;
                    stream.append({ src: 'sim', kind: 'event', event: 'solved', data: finiteData({ loadCase, solved: r.solved ? 1 : 0, nodes: r.level?.nodes, elements: r.level?.elements, seconds: r.solver?.seconds, displacementMax: r.peaks?.displacement?.value, vonMisesMax: r.peaks?.vonMises?.value, build: answer.body.ran?.build, place: answer.body.ran?.place }) });
                }
                else {
                    entry.refusal = answer.body ?? { error: `the fea kernel answered ${answer.status}` };
                    stream.append({ src: 'sim', kind: 'event', event: 'refused', data: finiteData({ loadCase, reason: String(entry.refusal.reason ?? entry.refusal.error ?? answer.status).slice(0, 500) }) });
                }
                results.push(entry);
                outcomes.append({ src: 'sim', kind: 'event', event: 'level', data: finiteData({ level: lv.level, loadCase, size: lv.size, run: run.id, solved: entry.result?.solved ? 1 : 0, nodes: entry.result?.level?.nodes, elements: entry.result?.level?.elements }) });
                onLevel(lv, loadCase, entry);
            }
            await run.close({ reason: 'level solved' });
        }
        const verdict = studyVerdict(study, material, results, { assumed });
        for (const c of verdict.checks)
            outcomes.append({ src: 'sim', kind: 'event', event: 'check', data: finiteData({ id: c.id, status: c.status, detail: String(c.detail).slice(0, 1000), value: c.value, limit: c.limit }) });
        for (const c of verdict.criteria)
            outcomes.append({ src: 'sim', kind: 'event', event: 'criterion', data: finiteData({ id: c.id, loadCase: c.loadCase, quantity: c.quantity, status: c.status, value: c.value, limit: c.limit, detail: c.detail }) });
        outcomes.append({ src: 'sim', kind: 'event', event: 'verdict', data: { status: verdict.status } });
        await sweep.put(`runs/${sweep.id}/evidence/checks.json`, new TextEncoder().encode(JSON.stringify({ study: studyRef, status: verdict.status, ...(inputs ? { inputs: { ...inputs, material } } : {}), material, checks: verdict.checks, criteria: verdict.criteria, levels: runIds, ran }, null, 2) + '\n'));
        sweep.run = { ...sweep.run, result: { summary: `${verdict.status}: ${verdict.criteria.map(c => `${c.id} ${c.status}`).join(', ') || 'no criteria'}`, status: 'ok', ref: 'evidence/checks.json', t: (now ?? (() => new Date().toISOString()))() } };
        await sweep.close({ reason: `verdict ${verdict.status}` });
        return { sweep: sweep.id, levels: runIds, verdict, material, ran, results };
    }
    catch (err) {
        await sweep.close({ reason: `failed: ${err.message}` }).catch(() => { });
        throw err;
    }
}

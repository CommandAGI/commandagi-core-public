/**
 * The arm-design study runner (docs/formats.md § an arm-design study): every variant of the study's `<vary>`s scored
 * on its workspace (domain/world/arm-design.js), ranked, as one run beside the study. Its `outcomes` stream holds a
 * `variant` event per variant (its values and scores), a `rank` event per variant in rank order, the checks, the best
 * variant's criteria and the verdict; its `evidence/checks.json` is the contract every kind of study writes, with
 * `variants` (each one's values, scores, criteria and rank) and `stepped` (the best variant's trajectory in the engine). The run is `of` the study and simulated: a ranking of the
 * declared model, never physical evidence.
 *
 * Reads nothing itself: the caller gives the definition the study's part declares, Rapier, and `readLink` when the
 * definition's links name their parts (`dynamics.links[].cad`): the 3D kernel's build of a part at the variant's lengths.
 * `armDesignEdit` is the one edit that writes a variant into that definition, for the command line and the study mode.
 */
import { RunWriter } from './streams.js';
import { SimEngine } from './sim-engine.js';
import { forward, placement, robotModel } from '../../domain/world/sim-robots.js';
import { STUDY_OUTCOMES } from '../../domain/world/studies.js';
import { ARM_DESIGN, RAMP_S, SPREAD_SEEDS, TABLE_Z_MM, armCollision, armDesignProblems, armDesignVerdict, armTrajectory, armVariants, cadBody, cadLinks, obstacleBoxes, rankVariants, scoreVariant, variantCriteria, variantDefinition, variedBodies, workspacePoints, writtenValues } from '../../domain/world/arm-design.js';

const enc = s => new TextEncoder().encode(s);
/** The scene's contact stiffness (Hz): a link meets the table as the engine's contact model has it at 150 Hz. */
const CONTACT_HZ = 150;
/** How often (steps) the tool point's lag and the links' self contact are read. */
const READ_EVERY = 10;

/**
 * A variant's trajectory (armTrajectory) stepped in the engine (./sim-engine.js): the arm on a fixed table whose top is
 * the model frame's z = 0, each of the study's `<obstacle>`s as fixed boxes (a bin as its floor and walls), the payload
 * as the robot's `load`, each step's targets set before the step. The servos, their torque and speed limits and the
 * contact model are the engine's: a link that would press into the table or an obstacle stalls there.
 * → { steps, saturated_s (s some joint's servo was at its rated torque), saturated: { <joint>: s }, lag_mm (the
 * furthest the tool point fell from the trajectory's), table_s (s a link stood on the table), obstacle_s (s a link
 * pressed on an obstacle), first_contact, self_s (s, read every READ_EVERY steps, a link met another or the base) }.
 * `onStep({ k, t, q, contact })`, when given, sees each step's joint angles (a view of the engine's, read it at once)
 * and the robot's contact: what a picture of the run is drawn from.
 */
export function stepArmTrajectory({ rapier, definition, part, model, trajectory, start, payload, obstacles = [], onStep = null }) {
    const dt = trajectory.dt, n = model.chain, names = model.joints.map(j => j.name);
    const scene = {
        name: 'arm-design', hz: Math.round(1 / dt), gravity: payload.gravity, contact_hz: CONTACT_HZ,
        bodies: [
            { id: 'table', type: 'fixed', shape: { type: 'box', hx: 1, hy: 1, hz: 0.01 }, at: [0, 0, -0.01] },
            // A scene's ids are lower case: the obstacle's place in the study and the box's in it.
            ...obstacles.flatMap((o, k) => obstacleBoxes(o).map((b, i) => ({ id: `obstacle-${k + 1}-${i + 1}`, type: 'fixed', shape: { type: 'box', hx: (b.max[0] - b.min[0]) / 2000, hy: (b.max[1] - b.min[1]) / 2000, hz: (b.max[2] - b.min[2]) / 2000 }, at: [0, 1, 2].map(k => (b.min[k] + b.max[k]) / 2000) }))),
        ],
        robots: [{ id: 'arm', device: part, at: [0, 0, 0], joints: Object.fromEntries(names.map((x, i) => [x, start[i]])), ...(payload.mass > 0 ? { load: { mass: payload.mass } } : {}) }],
    };
    const engine = new SimEngine(scene, { rapier, devices: { [part]: definition } }), robot = engine.robots[0], st = robot.state, place = placement({ at: [0, 0, 0] });
    const saturated = Object.fromEntries(names.slice(0, n).map(x => [x, 0])), plan = Float64Array.from(start), targets = {};
    let any = 0, lag = 0, table = 0, struck = 0, self = 0, first = null;
    for (let k = 1; k < trajectory.targets.length; k++) {
        const goal = trajectory.targets[k];
        for (let c = 0; c < n; c++)
            targets[names[c]] = goal[c];
        engine.apply({ verb: 'ctrl', robotId: 'arm', targets });
        let at = false;
        for (let c = 0; c < n; c++) {
            const j = model.joints[c];
            if (Math.abs(j.kp * (st.target[c] - st.q[c]) - j.kv * st.qd[c]) > j.maxTorque) {
                saturated[j.name] += dt;
                at = true;
            }
        }
        if (at)
            any += dt;
        engine.step();
        onStep?.({ k, t: k * dt, q: st.q, contact: robot.contact ?? null });
        if (robot.contact) {
            if (robot.contact.body === 'table')
                table += dt;
            else
                struck += dt;
            first ??= { link: robot.contact.link, joints: robot.contact.joints, t: Math.round(k * dt * 1000) / 1000 };
        }
        if (k % READ_EVERY === 0) {
            plan.set(goal);
            const fk = forward(model, st.q, place), want = forward(model, plan, place);
            lag = Math.max(lag, Math.hypot(...fk.tool.p.map((x, i) => x - want.tool.p[i])) * 1000);
            if (armCollision(model, fk, { table: null }))
                self += dt * READ_EVERY;
        }
    }
    const r3 = x => Math.round(x * 1000) / 1000;
    return { steps: trajectory.targets.length - 1, saturated_s: r3(any), saturated: Object.fromEntries(Object.entries(saturated).map(([k, v]) => [k, r3(v)])), lag_mm: Math.round(lag * 10) / 10, table_s: r3(table), obstacle_s: r3(struck), first_contact: first, self_s: r3(self) };
}

/**
 * `sink`: the folder that holds runs/ (the study's); `study`: what the `.study.tsx` declares; `studyRef`: the ref
 * run.json writes for it (`../../<name>.study.tsx`); `definition`: the document its part declares; `principal`:
 * person:<id> | agent:<id>; `replica`: this recorder's id; `inputs`: the content ids of the files it ran on, kept in
 * checks.json; `rapier`: an initialised Rapier module (the engine steps the best variant's trajectory); `onVariant(entry)`
 * after each variant. `readLink({ after, cad, values })`: the part `cad` (a ref from the definition's folder) built with
 * the parameters `values` (cadLinks) → { bodies (cadBody's input), parameters (the names the part declares) }; each
 * build is read once. Without it a link that names its part is stretched, and the 'assumptions' check is unknown. The
 * evidence keeps each build's body (`links`), so a variant's definition is made again from the sweep (sweepBodies).
 * → { sweep, verdict, ranked (each with its `bodies` read from CAD) }. Throws before any run is written when the study
 * cannot run as written.
 */
export async function runArmDesignSweep(sink, { study, studyRef, name, definition, principal, replica, now, inputs, rapier, readLink = null, onVariant = () => { } }) {
    if (study?.kind !== ARM_DESIGN)
        throw Error(`this runner runs arm-design studies, not ${study?.kind}`);
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a study run needs the principal that starts it (person:<id> or agent:<id>)');
    if (!rapier)
        throw Error('an arm-design study steps its best variant in the simulation engine: give it Rapier (sim-rapier.mjs)');
    const failed = armDesignProblems(study, { definition }).filter(c => c.status === 'fail');
    if (failed.length)
        throw Error(`the study cannot run: ${failed.map(c => c.detail).join('; ')}`);
    const machine = robotModel(definition, study.part);
    const variants = armVariants(study);
    const label = name ?? studyRef.split('/').pop();
    const [who, id] = [principal.split(':')[0], principal.slice(principal.indexOf(':') + 1)];
    const clockNow = now ?? (() => new Date().toISOString());
    const sweep = await RunWriter.start(sink, { ofRef: studyRef, reality: 'simulation', replica, now: clockNow, kind: 'recipe', title: `${label}: ${variants.length} variants of ${machine.name}`, simulator: { driver: ARM_DESIGN, settings: { variants: variants.length, points: workspacePoints(study.workspace).length, step: study.workspace.step, down: !!study.workspace.down, payload_kg: study.payload.mass, seeds: 2 + SPREAD_SEEDS, table_z_mm: TABLE_Z_MM, obstacles: (study.obstacles ?? []).length, ramp_s: RAMP_S, contact_hz: CONTACT_HZ } } });
    sweep.join({ [who]: id, reason: 'ran the study' });
    const outcomes = await sweep.open(null, STUDY_OUTCOMES);
    // Each build of a link's part, once: the variants that share its lengths share its body.
    const builds = new Map(), reads = [];
    const built = r => {
        const key = JSON.stringify([r.after, r.cad, r.values]);
        if (!builds.has(key))
            builds.set(key, Promise.resolve(readLink({ after: r.after, cad: r.cad, values: r.values })).then(({ bodies, parameters }) => {
                const lacks = r.varied.filter(p => !parameters.includes(p));
                if (lacks.length)
                    throw Error(`${r.cad} declares no parameter ${lacks.join(', ')}: the study varies it, and the part must follow it (docs/formats.md § a link read from CAD)`);
                const body = cadBody(bodies, r);
                reads.push({ after: r.after, cad: r.cad, values: r.values, body });
                return body;
            }));
        return builds.get(key);
    };
    try {
        const scored = [], poses = new Map();
        for (const v of variants) {
            const stretched = variantDefinition(definition, study, v.values), links = readLink ? cadLinks(stretched, study) : [];
            const bodies = Object.fromEntries(await Promise.all(links.map(async r => [r.after, await built(r)])));
            const doc = links.length ? variantDefinition(definition, study, v.values, { bodies }) : stretched, where = `${study.part} ${v.id}`;
            const { poses: reached, ...scores } = scoreVariant(doc, study, where);
            const path = armTrajectory(robotModel(doc, where), reached, study.payload);
            scores.dynamic = path ? { needed: path.needed, duration_s: path.duration_s } : null;
            poses.set(v.id, { doc, reached, path });
            const entry = { ...v, scores, criteria: variantCriteria(study, scores), bodies };
            scored.push(entry);
            outcomes.append({ src: 'sim', kind: 'event', event: 'variant', data: { variant: v.id, values: v.values, coverage: scores.coverage, reached: scores.reached, collided: scores.collided, met: scores.met, sampled: scores.sampled, volume_mm3: scores.volume_mm3, 'manipulability.min': scores.manipulability.min, 'torque.ratio': scores.torque.ratio, 'torque.joint': scores.torque.joint, 'torque.dynamic': scores.dynamic?.needed.ratio ?? null, 'torque.dynamic.joint': scores.dynamic?.needed.joint ?? null } });
            onVariant(entry);
        }
        const ranked = rankVariants(study, scored);
        for (const r of ranked)
            outcomes.append({ src: 'sim', kind: 'event', event: 'rank', data: { rank: r.rank, variant: r.id, values: r.values, passed: r.criteria.filter(c => c.status === 'pass').length, of: r.criteria.length } });
        // The best variant's coverage again on a grid of half the step: the study's grid resolves the workspace.
        const best = ranked[0], fine = { ...study.workspace, step: study.workspace.step / 2 };
        const sampling = { step: fine.step, coverage: scoreVariant(poses.get(best.id).doc, { ...study, workspace: fine }, `${study.part} ${best.id}`).coverage };
        // The best variant's trajectory in the engine: whether its servos follow it at their rated speeds.
        const own = poses.get(best.id), stepped = own.path ? stepArmTrajectory({ rapier, definition: own.doc, part: study.part, model: robotModel(own.doc, study.part), trajectory: own.path, start: own.reached[0].q, payload: study.payload, obstacles: study.obstacles ?? [] }) : null;
        const now0 = writtenValues(definition, study), same = ranked.find(r => Object.entries(r.values).every(([k, x]) => now0[k] === x));
        const named = cadLinks(definition, study), fromCad = new Set(reads.map(r => r.after));
        const bodies = named.length ? { cad: named.map(c => ({ after: c.after, cad: c.cad, builds: reads.filter(r => r.after === c.after).length })), stretched: variedBodies(definition, study).filter(a => !fromCad.has(a)), unread: readLink ? null : 'no 3D kernel was given to build them' } : null;
        const verdict = armDesignVerdict(study, ranked, { machine, sampling, stepped, written: same ? { id: same.id, rank: same.rank } : { values: now0 }, bodies });
        for (const c of verdict.checks)
            outcomes.append({ src: 'sim', kind: 'event', event: 'check', data: { id: c.id, status: c.status, detail: String(c.detail).slice(0, 1000) } });
        for (const c of verdict.criteria)
            outcomes.append({ src: 'sim', kind: 'event', event: 'criterion', data: { id: c.id, quantity: c.quantity, status: c.status, limit: c.limit, ...(c.value === null ? {} : { value: c.value }), variant: best.id } });
        outcomes.append({ src: 'sim', kind: 'event', event: 'verdict', data: { status: verdict.status, best: best.id } });
        const evidence = `runs/${sweep.id}/evidence`;
        await sweep.put(`${evidence}/checks.json`, enc(JSON.stringify({
            study: studyRef, kind: ARM_DESIGN, status: verdict.status, ...(inputs ? { inputs } : {}),
            machine: { part: study.part, name: machine.name, rated_nm: Object.fromEntries(machine.joints.map(j => [j.name, j.maxTorque])) },
            checks: verdict.checks, criteria: verdict.criteria, levels: [], best: best.id, written: now0, ...(stepped ? { stepped: { variant: best.id, ...stepped } } : {}),
            variants: ranked.map(r => ({ rank: r.rank, id: r.id, values: r.values, scores: r.scores, criteria: r.criteria })),
            ...(reads.length ? { links: [...reads].sort((a, b) => JSON.stringify([a.after, a.values]).localeCompare(JSON.stringify([b.after, b.values]))) } : {}),
        }, null, 2) + '\n'));
        sweep.run = { ...sweep.run, result: { summary: `${verdict.status}: best ${best.id} (${Object.entries(best.values).map(([k, x]) => `${k} ${x} mm`).join(', ')}) of ${ranked.length}; ${verdict.criteria.map(c => `${c.id} ${c.value ?? '—'} ${c.status}`).join(', ')}`, status: 'ok', ref: 'evidence/checks.json', t: clockNow() } };
        await sweep.close({ reason: `verdict ${verdict.status}` });
        return { sweep: sweep.id, verdict, ranked };
    }
    catch (err) {
        await sweep.close({ reason: `failed: ${err.message}` }).catch(() => { });
        throw err;
    }
}

/**
 * The edit that writes an arm-design variant into the definition the study varies (`commandagi study run --adopt`, the
 * study mode's **Adopt**): the definition's document with each `<vary>` set to the variant's values and the sweep that
 * chose them kept on what it set (`run`, a ref from the definition's folder to `runs/<sweep>/run.json` beside the
 * study), written back into the definition's code by `writeBack(doc, before)` (the code's write-back: the smallest
 * change of the file). `study`: the study (its `part` is a path in the study's folder); `definition`: the document its
 * part declares; `before`: the part's text; `best`: { values, bodies? } (a ranked variant; `bodies`, the bodies the
 * sweep read from CAD, are written as they were read); `sweep`: the run's id, or null for values no sweep chose (each
 * `run` is then taken away). → { file (the study's `part`), text, before }.
 */
export async function armDesignEdit({ study, definition, before, best, sweep, writeBack }) {
    if (study?.kind !== ARM_DESIGN)
        throw Error('only an arm-design study writes a variant into its definition');
    const up = study.part.split('/').slice(0, -1).reduce((n, s) => s === '..' ? n - 1 : s && s !== '.' ? n + 1 : n, 0);
    const run = sweep ? `${'../'.repeat(up)}runs/${sweep}/run.json` : null;
    return { file: study.part, text: await writeBack(variantDefinition(definition, study, best.values, { run, bodies: best.bodies ?? {} }), before), before };
}

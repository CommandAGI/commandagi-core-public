/**
 * THE MECHANICAL ENGINEER (docs/mech-engineer.md): a product's proposal (the maker API's `Proposal`) to its mechanical
 * body as one 3D document in code, `<Stem>.3d.tsx`, checked by the platform's own kernel and checks.
 *
 *   the model      a model agent with tools (OpenRouter) writes the files: the printed parts, each in its print pose
 *                  in a part file of its own (`parts/<Part>.3d.tsx`), the bought parts it chose from the library
 *                  (copied into `parts/`), the board (its `.pcb.tsx`, or its envelope from the proposal), the
 *                  assembly that places them with joints, fasteners, assembly steps and checks, and a structural study
 *                  for each part that carries a load. The proposal's words go to the model; no code here reads them.
 *   the gates      deterministic, run on every `check` the model asks for and again at `finish`; a failure goes back
 *                  to the model, never past it:
 *                    design     `commandagi check` of the assembly: 0 problems, and the checks it must declare are
 *                               declared (interference, fasteners, printability on the named printer, assembly, cost)
 *                    motion     every actuator's output joint (`<placement>/output`, the bought part's own range) is
 *                               swept by a passing interference check: horns and arms through their whole range
 *                    access     every keep-out a bought part carries (a plug, a cable's exit) is clear: the
 *                               interference check holds them, and no accept may cover one; every fastener can be
 *                               driven at its step: a driver as wide as its head, 60 mm along its axis, meets nothing
 *                               assembled by then
 *                    strength   each actuator's stall torque on the part its screws hold, and a drop from desk height
 *                               on the part that carries the rest, by the fea kernel, at least the loads computed here
 *                               (`requiredLoads`), every criterion holding (von Mises at most half the yield)
 *                    print      each printed part sliced for the named printer (PrusaSlicer): time, filament, support
 *   the record     `engineering.json` beside the assembly: each gate's verdict, per printed part its STL, 3MF, G-code,
 *                  orientation, mass, time and filament, the bill of materials with the instant price the maker API
 *                  computes from the studio's price book, and every open question.
 *
 * Every provider answer is kept in `record`, so a run can be replayed.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { deflateSync, inflateRawSync, crc32 } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROUTES } from '../../domain/world/system-one.js';
import { MECH_MODEL, PRINTER, engineer } from './mech-agent.mjs';
export { MECH_MODEL, PRINTER };
import { createSlicerService } from './slicer.mjs';
import { fitGate, CONNECTOR_REF } from './board-fit.mjs';

/** The folders of the bought parts' library, in this checkout (each part a `.3d.tsx` drawn from its datasheet). */
export const LIBRARY = ['working/home+user-commandagi+assets/electronics/actuators', 'working/home+user-commandagi+assets/electronics/displays', 'working/home+user-commandagi+assets/electronics/lights', 'working/home+user-commandagi+assets/electronics/audio', 'working/home+user-commandagi+assets/electronics/containers', 'working/home+user-commandagi+assets/electronics/power', 'working/home+user-commandagi+assets/electronics/pumps', 'working/home+user-commandagi+assets/electronics/sensors', 'working/home+user-commandagi+assets/electronics/switches', 'working/home+user-commandagi+assets/electronics/valves', 'working/home+user-commandagi+assets/mechanical-kit/wheels'];
/** The shared helpers a design may import (copied into its `lib/`). */
export const KIT = 'working/home+user-commandagi+assets/mechanical-kit';
/**
 * The drop: from a desk (0.75 m) onto a wooden floor, the impact stopped over 2 mm (the shell's and the floor's give).
 * As a static load the parts a part carries weigh g·h/δ = 375 times their weight. An assumption, said in every record.
 */
export const DROP = Object.freeze({ heightM: 0.75, stopMm: 2 });
const G = 9.80665;
/** The criteria a study must hold: von Mises at most half the yield (a margin of 2 on the material's datasheet yield). */
const STRENGTH_LIMIT = 'yield / 2';
const ROUTE = ROUTES.openrouter;
const here = path.dirname(fileURLToPath(import.meta.url));
export const checkoutRoot = () => path.resolve(here, '../../..');

// ── the tools the gates run: this checkout's own commands, on one 3D design service ───────────────────────────────

/**
 * `commandagi <args>` in a process of its own, on the 3D service `service` names (its url and token), so the gates
 * share one kernel. → { code, stdout, stderr }; `json` parses standard output.
 */
export function runCommand(root, args, { service = null, cwd = root, timeoutMs = 600_000, env = process.env } = {}) {
    return new Promise(resolve => {
        const childEnv = { ...env, ...(service ? { COMMANDAGI_THREED_URL: service.url, COMMANDAGI_THREED_TOKEN: service.token } : {}) };
        const child = spawn(process.execPath, [path.join(root, 'packages/runtime/local-host/cli.mjs'), ...args], { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        child.stdout.on('data', d => { stdout += d; });
        child.stderr.on('data', d => { stderr = (stderr + d).slice(-20_000); });
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
}
const parsed = text => { try { return JSON.parse(text); } catch { return null; } };
const lastLines = (text, n = 12) => String(text ?? '').trim().split('\n').slice(-n).join('\n');

/** A code file's graph as the SDK declares it (`commandagi code eval`): nodes by id, or the document it declares. */
export async function graphOf(root, abs, opts = {}) {
    const out = await runCommand(root, ['code', 'eval', abs], opts);
    const run = parsed(out.stdout)?.runs?.[0];
    if (!run || run.error)
        throw Error(`${path.basename(abs)} does not evaluate: ${run?.error ?? lastLines(out.stderr, 4)}`);
    return run;
}

// ── the library ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A file's opening comment: what the part is and where its numbers come from. */
function header(text) {
    const lines = [];
    for (const line of text.split('\n')) {
        if (!line.startsWith('//'))
            break;
        lines.push(line.replace(/^\/\/ ?/, ''));
    }
    return lines.join('\n');
}
/** The bought parts the library holds: each file's path from the checkout and its opening comment. */
export function catalog(root) {
    const out = [];
    for (const dir of LIBRARY) {
        const abs = path.join(root, dir);
        if (!existsSync(abs))
            continue;
        for (const name of readdirSync(abs).filter(n => n.endsWith('.3d.tsx')).sort())
            out.push({ part: `${dir}/${name}`, about: header(readFileSync(path.join(abs, name), 'utf8')) });
    }
    return out;
}

// ── the gates ───────────────────────────────────────────────────────────────────────────────────────────────────

const nodesOf = run => Object.values(run.graph?.nodes ?? {});
const valueOf = (run, type) => nodesOf(run).find(n => n.type === type)?.inputs?.value ?? [];
/** The placed files of an assembly's graph: each `<externalPart>` with the path of its file from the design's folder. */
const placementsOf = run => nodesOf(run).filter(n => n.type === 'externalPart').map(n => ({ id: n.id, name: n.label ?? n.id, file: n.inputs.fileName ?? n.inputs.path, placement: n.inputs.placement, importer: n.inputs.importer }));
/** A part file's parameters (`<parameter name value>`): what the gates read of a bought part (its stall torque). */
const parametersOf = run => Object.fromEntries(nodesOf(run).filter(n => n.type === 'input').map(n => [n.id, n.inputs?.value]));
const bodyMetaOf = run => nodesOf(run).filter(n => n.type === '3d.bodyMeta').flatMap(n => Object.entries(n.inputs?.value ?? n.inputs ?? {}));

/** What the gates read of the design: its graph, its placed files' graphs, and what they say of themselves. */
export async function readDesign(root, dir, stem, opts = {}) {
    const assembly = path.join(dir, `${stem}.3d.tsx`);
    if (!existsSync(assembly))
        throw Error(`${stem}.3d.tsx is not written yet`);
    const run = await graphOf(root, assembly, opts);
    const placed = [];
    for (const p of placementsOf(run)) {
        const abs = path.resolve(dir, p.file ?? '');
        const isCode = /\.3d\.tsx$/.test(abs) && existsSync(abs);
        const g = isCode ? await graphOf(root, abs, opts) : null;
        const meta = g ? bodyMetaOf(g) : [];
        const engineering = meta.map(([, m]) => m?.engineering).filter(Boolean);
        const params = g ? parametersOf(g) : {};
        placed.push({
            ...p, abs, rel: path.relative(dir, abs).split(path.sep).join('/'), board: /\.pcb\.(tsx|py|rs)$/.test(abs),
            printed: engineering.some(e => e.process && e.process !== 'purchased' && e.process !== 'reference'),
            bought: engineering.some(e => e.process === 'purchased'),
            material: engineering.find(e => e.process && e.process !== 'purchased' && e.process !== 'reference')?.material,
            massG: engineering.reduce((s, e) => s + (e.process !== 'reference' && typeof e.mass?.grams === 'number' ? e.mass.grams : 0), 0),
            stallNm: typeof params.stall_torque_Nm === 'number' ? params.stall_torque_Nm : null,
            joints: valueOf(g ?? { graph: { nodes: {} } }, '3d.dynamics').joints ?? (nodesOf(g ?? {}).find(n => n.type === '3d.dynamics')?.inputs?.joints ?? []),
            // A board's mounting holes, in its own frame (the board part's engineering.mountingHoles): the fit gate's.
            holes: engineering.flatMap(e => (Array.isArray(e.mountingHoles) ? e.mountingHoles : [])),
            keepOuts: meta.filter(([, m]) => m?.engineering?.process === 'reference' && /keep-out/i.test(m?.name ?? '')).map(([id, m]) => ({ id, name: m.name })),
            // The bodies that are not the part (`process: "reference"`): keep-outs, the buyer's own things drawn beside it.
            reference: meta.filter(([, m]) => m?.engineering?.process === 'reference').map(([id]) => id),
            allReference: meta.length > 0 && meta.every(([, m]) => m?.engineering?.process === 'reference'),
            // Each body: its id, its name and what its engineering says (the fit gate reads a lead, a view, cells, clear).
            bodies: meta.map(([id, m]) => ({ id, name: m?.name ?? id, engineering: m?.engineering ?? {} })),
        });
    }
    const dynamics = nodesOf(run).find(n => n.type === '3d.dynamics')?.inputs ?? {};
    return { run, assembly, placed, checks: valueOf(run, '3d.checks'), fasteners: valueOf(run, '3d.fasteners'), steps: valueOf(run, '3d.assemblySteps'), items: valueOf(run, '3d.items'), joints: dynamics.joints ?? [] };
}

/** The checks a design must declare, by kind, and the printer its printability check must name. */
function declaredProblems(design, printer) {
    const problems = [];
    const has = kind => design.checks.some(c => c.kind === kind && !c.sweep);
    for (const kind of ['interference', 'fasteners', 'assembly', 'cost'])
        if (!has(kind))
            problems.push(`declare <check kind="${kind}" />: the design must pass it`);
    const print = design.checks.find(c => c.kind === 'printability');
    if (!print)
        problems.push(`declare <check id="print" kind="printability" options={{ device: "${printer}" }} />: every printed part is judged on the printer it is sliced for`);
    else if (print.options?.device !== printer)
        problems.push(`the printability check names ${print.options?.device ?? 'no device'}; it must name ${printer}, the printer the parts are sliced for`);
    if (!design.placed.some(p => p.printed))
        problems.push('the design places no printed part (a part file under parts/ whose body states process "fdm-printing")');
    for (const p of design.placed)
        if (p.printed && !p.rel.startsWith('parts/'))
            problems.push(`${p.rel}: a printed part is a part file of its own under parts/, drawn in its print pose`);
    return problems;
}

/** Every actuator's output joint, placed: `<placement>/output`, which a passing swept check must name. */
function motionProblems(design, report) {
    const problems = [], swept = [];
    for (const p of design.placed) {
        const output = p.joints.find(j => j.id === 'output');
        if (!output)
            continue;
        const id = `${p.id}/output`;
        const check = design.checks.find(c => c.sweep?.joints?.includes(id));
        const outcome = check && report?.checks?.find(c => c.id === check.id);
        swept.push({ joint: id, part: p.rel, limits: output.limits, check: check?.id ?? null, status: outcome?.status ?? null, sweep: outcome?.data?.sweep ? { poses: outcome.data.sweep.poses?.length ?? outcome.data.sweep.poses, least: outcome.data.sweep.least } : undefined });
        if (!check)
            problems.push(`${id} (${p.name}'s output through its range ${JSON.stringify(output.limits)}) is swept by no check: declare <check id="rom-${p.id}" kind="interference" sweep={{ joints: ["${id}"], step: 0.1745 }} />, with what it moves jointed to ${p.id}/horn by a fixed joint`);
        else if (outcome && outcome.status !== 'passed')
            problems.push(`${check.id}: the sweep of ${id} ${outcome.status}`);
    }
    return { problems, swept };
}

/** The errors that stand in a report, compact (and its skipped checks): what fails the design. */
function standing(report, limit = 40) {
    const out = [];
    for (const f of report?.findings ?? [])
        if (f.severity === 'error')
            out.push(`error ${f.check}/${f.rule}: ${f.message}${f.world ? ` at ${JSON.stringify(f.world.map(v => Math.round(v * 10) / 10))}` : ''}`);
    for (const c of report?.checks ?? [])
        if (c.status === 'skipped')
            out.push(`skipped ${c.id}: ${c.reason}`);
    return out.slice(0, limit).concat(out.length > limit ? [`… ${out.length - limit} more`] : []);
}
/** Its warnings: said to the model and kept in the record, failing nothing (a limit the printer does not declare). */
const warningsOf = (report, limit = 20) => (report?.findings ?? []).filter(f => f.severity === 'warning').map(f => `${f.check}/${f.rule}: ${f.message}`).slice(0, limit);

/** No accept may cover a keep-out: a plug, a cable or a horn's way is clear or the design fails. */
function keepOutProblems(report) {
    return (report?.findings ?? []).filter(f => f.suppressedBy && /keep-out/i.test(`${f.body?.name} ${f.other?.name}`)).map(f => `${f.suppressedBy} covers ${f.message}: a keep-out is kept clear, never accepted`);
}

/** The driver's reach: a cylinder as wide as the head, from 0.3 mm over the head, 60 mm back along the screw's axis. */
/** ISO 4762 heads (dk, k) by thread, as the fastener library draws them; other standards by their tables' ratios. */
const ISO4762 = { 1.6: [3, 1.6], 2: [3.8, 2], 2.5: [4.5, 2.5], 3: [5.5, 3], 4: [7, 4], 5: [8.5, 5], 6: [10, 6], 8: [13, 8] };
const HEAD = { 'iso-4762': { dk: d => ISO4762[d]?.[0] ?? 1.7 * d, k: d => d }, 'iso-7380-1': { dk: d => 1.9 * d, k: d => 0.55 * d }, 'iso-10642': { dk: d => 2 * d, k: d => 0.6 * d } };
const headOf = part => {
    const [, std, size] = /^(iso-[0-9-]+?)-m([0-9.]+(?:-[0-9])?)$/.exec(String(part)) ?? [];
    const d = Number(String(size ?? '').replace('-', '.'));
    const h = HEAD[std] ?? HEAD['iso-4762'];
    return d > 0 ? { d, dk: h.dk(d), k: h.k(d) } : null;
};
const unit3 = v => { const n = Math.hypot(...v); return v.map(x => x / n); };

/**
 * The access probe of one assembly step: the design placed whole less what later steps put in, and a driver for each
 * fastener of this step. → the probe's text.
 */
export function accessProbe(stem, design, step) {
    const later = design.steps.filter(s => s.order > step.order);
    const omit = [...new Set([...later.flatMap(s => s.parts ?? []), ...later.flatMap(s => s.fasteners ?? [])])];
    const drivers = [];
    for (const id of step.fasteners ?? []) {
        const f = design.fasteners.find(x => x.id === id);
        const head = f && headOf(f.part);
        if (!f || !head)
            continue;
        const axis = unit3(f.axis ?? [0, 0, -1]);
        const start = f.at.map((v, i) => Math.round((v - axis[i] * (head.k + 0.3)) * 1e4) / 1e4);
        drivers.push({ id: `driver_${id}`, fastener: id, center: start, axis: axis.map(v => -v), radius: Math.round(head.dk / 2 * 1e4) / 1e4 });
    }
    const text = [
        `// The access probe of step ${step.id} of ${stem}.3d.tsx (written by the mechanical engineer, removed after): the design`,
        '// less what later steps put in, and a driver as wide as each screw head, 60 mm along its axis from 0.3 mm over the head.',
        'export default () => (',
        `  <assembly name="access ${step.id}">`,
        `    <externalPart id="design" name="design" fileName="../${stem}.3d.tsx" importer="3d" placement={{ position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} omit={${JSON.stringify(omit)}} operation="new" />`,
        ...drivers.map(d => `    <cylinder id="${d.id}" name="Driver for ${d.fastener}" center={${JSON.stringify(d.center)}} axis={${JSON.stringify(d.axis)}} radius={${d.radius}} height={60} operation="new" />`),
        ...drivers.map(d => `    <body id="${d.id}" name="Driver for ${d.fastener}" engineering={{ process: "reference" }} />`),
        drivers.length ? `    <check id="access" kind="interference" bodies={${JSON.stringify(drivers.map(d => d.id))}} />` : '',
        '  </assembly>',
        ');',
        '',
    ].join('\n');
    return { text, drivers };
}

/** Every fastener reached at its step: one probe a step. */
async function accessGate(root, dir, stem, design, opts) {
    const problems = [], steps = [];
    const unstepped = design.fasteners.filter(f => !design.steps.some(s => (s.fasteners ?? []).includes(f.id)));
    for (const f of unstepped)
        problems.push(`fastener ${f.id} is driven in no <assemble> step`);
    const probeDir = path.join(dir, '.probe');
    await mkdir(probeDir, { recursive: true });
    try {
        for (const step of [...design.steps].sort((a, b) => a.order - b.order)) {
            const { text, drivers } = accessProbe(stem, design, step);
            if (!drivers.length) {
                steps.push({ step: step.id, fasteners: 0, status: 'no fastener' });
                continue;
            }
            const file = path.join(probeDir, `access-${step.id}.3d.tsx`);
            await writeFile(file, text);
            const out = await runCommand(root, ['check', file, '--folder', dir, '--only', 'access', '--json'], opts);
            const report = parsed(out.stdout);
            const outcome = report?.checks?.find(c => c.id === 'access');
            const blocked = (report?.findings ?? []).filter(f => f.check === 'access' && f.severity === 'error').map(f => `step ${step.id}: ${f.message}`);
            steps.push({ step: step.id, fasteners: drivers.length, status: outcome?.status ?? 'not run', ...(blocked.length ? { blocked } : {}) });
            if (!outcome)
                problems.push(`step ${step.id}: the access probe did not run: ${lastLines(out.stderr, 3)}${report ? ` ${standing(report, 3).join('; ')}` : ''}`);
            problems.push(...blocked.map(b => `${b} (no driver reaches the screw: open a way along its axis, or drive it at an earlier step)`));
        }
    }
    finally {
        await rm(probeDir, { recursive: true, force: true });
    }
    return { problems, steps };
}

const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const mag = v => Math.hypot(...(v ?? [0, 0, 0]));

/**
 * The loads the studies must carry (docs/mech-engineer.md § the loads):
 *   stall   an actuator stalled holds its stall torque against its mount: the part its screws go into takes a couple,
 *           each of its two forces T / s (s: the farthest two of those screws apart; with fewer than two, the smallest
 *           side of the actuator's box)
 *   drop    the part that receives the most screws (the chassis) carries what stands inside its box: each other
 *           placed part whose box's centre lies in the chassis's box weighs (its mass) · g · h / δ on it
 * `boxes`: each placement's box in the assembly ({ min, max }); `massG`: each placement's mass and the total.
 */
export function requiredLoads(design, massG, boxes = {}) {
    const loads = [];
    const size = b => b ? b.max.map((v, i) => v - b.min[i]) : null;
    for (const p of design.placed) {
        if (!p.stallNm)
            continue;
        const screws = design.fasteners.filter(f => (f.clamped ?? []).some(c => c === p.id || c.startsWith(`${p.id}/`)));
        const receivers = [...new Set(screws.map(f => f.receiver).filter(Boolean))];
        let s = 0;
        for (const a of screws)
            for (const b of screws)
                s = Math.max(s, dist(a.at, b.at));
        const sides = size(boxes[p.id]);
        const spacingMm = s > 0 ? s : Math.min(...(sides ?? [10]));
        const forceN = p.stallNm / (spacingMm / 1000);
        // Held by no screw, it is held by what meets it: a printed part whose box meets its box (a clamp, a pocket).
        const meets = (a, b) => a && b && a.min.every((v, i) => v <= b.max[i] + 0.05 && b.min[i] <= a.max[i] + 0.05);
        const holders = receivers.length ? receivers.map(r => design.placed.find(x => x.id === r || r.startsWith(`${x.id}/`))?.rel ?? r) : design.placed.filter(x => x.printed && meets(boxes[x.id], boxes[p.id])).map(x => x.rel);
        const rule = `each force at least T / s = ${p.stallNm} N·m / ${Math.round(spacingMm * 100) / 100} mm${receivers.length ? '' : ' (no screw holds it: s is the smallest side of its box)'}`;
        if (receivers.length)
            for (const part of holders)
                loads.push({ case: `stall-${p.id}`, actuator: p.id, part, torqueNm: p.stallNm, spacingMm: Math.round(spacingMm * 100) / 100, forceN: Math.round(forceN * 10) / 10, rule });
        else
            loads.push({ case: `stall-${p.id}`, actuator: p.id, part: holders[0] ?? null, anyOf: holders, torqueNm: p.stallNm, spacingMm: Math.round(spacingMm * 100) / 100, forceN: Math.round(forceN * 10) / 10, rule });
    }
    const count = new Map();
    for (const f of design.fasteners)
        if (f.receiver)
            count.set(f.receiver.split('/')[0], (count.get(f.receiver.split('/')[0]) ?? 0) + 1);
    const chassisId = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const chassis = chassisId && design.placed.find(x => x.id === chassisId);
    const cbox = chassis && boxes[chassis.id];
    if (chassis && cbox) {
        const inside = c => c.every((v, i) => v >= cbox.min[i] - 1e-6 && v <= cbox.max[i] + 1e-6);
        const carried = design.placed.filter(p => p.id !== chassis.id && boxes[p.id] && inside(boxes[p.id].min.map((v, i) => (v + boxes[p.id].max[i]) / 2)));
        const grams = carried.reduce((a, p) => a + (massG.parts[p.id] ?? 0), 0);
        const unweighed = carried.filter(p => !(massG.parts[p.id] > 0)).map(p => p.rel);
        const factor = DROP.heightM * 1000 / DROP.stopMm;
        loads.push({ case: 'drop', part: chassis.rel, carried: carried.map(p => p.id), carriedG: Math.round(grams * 10) / 10, ...(unweighed.length ? { unweighed } : {}), factor, forceN: Math.round(grams / 1000 * G * factor * 10) / 10, rule: `the total at least the ${Math.round(grams)} g inside its box · g · h / δ (${DROP.heightM * 1000} mm / ${DROP.stopMm} mm = ${factor})` });
    }
    return loads;
}

/** Each placement's box in the assembly (the union of its bodies' boxes), from `commandagi threed observe`. */
export async function placementBoxes(root, dir, stem, opts, shipped = null) {
    const out = await runCommand(root, ['threed', 'observe', path.join(dir, `${stem}.3d.tsx`), '--folder', dir], opts);
    const o = parsed(out.stdout);
    const boxes = {};
    for (const b of o?.bodies ?? []) {
        // Only what ships counts (the cost check's lines): a keep-out or the buyer's own bottle drawn beside the
        // product is neither carried in a drop nor packed.
        if (!b.bounds || (shipped && !shipped(b)))
            continue;
        const id = String(b.id).split('/')[0];
        const into = boxes[id] ??= { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
        for (let i = 0; i < 3; i++) { into.min[i] = Math.min(into.min[i], b.bounds.min[i]); into.max[i] = Math.max(into.max[i], b.bounds.max[i]); }
    }
    return boxes;
}

/**
 * What a study's solve depends on, as one hash: the study as it declares itself, and the part it names as its code
 * declares it (its graph, without where in the code each node is), with every part it places, each level down. Code
 * is deterministic, so the same hash is the same solve.
 */
export async function studyKey(root, dir, s, opts) {
    const h = createHash('sha256').update(JSON.stringify(s.doc));
    const seen = new Set();
    const visit = async rel => {
        if (seen.has(rel) || seen.size > 40)
            return;
        seen.add(rel);
        const g = await graphOf(root, path.join(dir, rel), opts);
        // A node's `meta` is where its code says it (lines, offsets): a comment moves it, and nothing built changes.
        h.update(rel).update(JSON.stringify(g.graph ?? g.document ?? null, (k, v) => (k === 'meta' ? undefined : v)));
        for (const node of Object.values(g.graph?.nodes ?? {})) {
            const ref = node.type === 'externalPart' ? (node.inputs?.path ?? node.inputs?.fileName) : null;
            const to = typeof ref === 'string' ? path.posix.normalize(path.posix.join(path.posix.dirname(rel), ref)) : null;
            if (to && !to.startsWith('../') && /\.3d\.(tsx|jsx|py|rs)$/i.test(to))
                await visit(to);
        }
    };
    await visit(s.part);
    return h.digest('hex');
}

/** Each study beside the parts (`parts/*.study.tsx`): its load cases' forces, and its run's verdict. */
async function strengthGate(root, dir, design, loads, opts, { run = true, solved = null } = {}) {
    const problems = [], studies = [], unavailable = [];
    const partsDir = path.join(dir, 'parts');
    const files = existsSync(partsDir) ? readdirSync(partsDir).filter(n => /\.study\.tsx$/.test(n)) : [];
    const declared = [];
    for (const name of files) {
        const g = await graphOf(root, path.join(partsDir, name), opts).catch(e => ({ error: e.message }));
        const doc = g.document?.document;
        if (!doc) {
            problems.push(`parts/${name}: ${g.error ?? 'is not a study'}`);
            continue;
        }
        declared.push({ name, part: `parts/${doc.part}`, doc });
    }
    for (const need of loads) {
        const parts = need.anyOf?.length ? need.anyOf : [need.part];
        const study = declared.find(s => parts.includes(s.part) && s.doc.loadCases?.some(c => c.id === need.case));
        if (!study) {
            problems.push(`no study of ${parts.length > 1 ? `one of ${parts.join(', ')} (what holds ${need.actuator})` : parts[0] ?? `the part that holds ${need.actuator} (no printed part meets it)`} has the load case "${need.case}": write parts/<Part>.study.tsx (kind structural, its material, fixtures, <loadCase id="${need.case}"> with forces of at least ${need.forceN} N (${need.rule}), and <criterion quantity="vonMises.max" limit="${STRENGTH_LIMIT}" />)`);
            continue;
        }
        const forces = study.doc.loadCases.find(c => c.id === need.case).loads.filter(l => l.type === 'force').map(l => mag(l.total));
        const enough = need.case === 'drop' ? forces.reduce((a, b) => a + b, 0) >= need.forceN - 0.05 : forces.length >= 1 && forces.every(f => f >= need.forceN - 0.05);
        if (!enough)
            problems.push(`${study.name} ${need.case}: its forces are ${forces.map(f => Math.round(f * 10) / 10).join(', ')} N; ${need.rule}, ${need.forceN} N`);
        if (!study.doc.criteria?.some(c => c.quantity === 'vonMises.max' && String(c.limit).replace(/\s/g, '') === STRENGTH_LIMIT.replace(/\s/g, '')))
            problems.push(`${study.name}: it needs <criterion id="strength" quantity="vonMises.max" limit="${STRENGTH_LIMIT}" />`);
    }
    for (const s of declared) {
        if (!run || !loads.some(l => l.part === s.part || l.anyOf?.includes(s.part)))
            continue;
        const key = solved ? await studyKey(root, dir, s, opts).catch(() => null) : null;
        const out = key && solved.has(key) ? solved.get(key) : await runCommand(root, ['study', 'run', path.join(partsDir, s.name), '--keep', 'field'], { ...opts, timeoutMs: 1_800_000 });
        const r = parsed(out.stdout);
        // A solve that had no solver is not kept: the next attempt may have one.
        if (key && r && (r.status ?? r.verdict?.status) !== 'not_available')
            solved.set(key, out);
        const status = r?.status ?? r?.verdict?.status ?? 'unknown';
        // A singular sharp inside edge names its remedy (studies.js filletRemedy): the part, the edges and the fillet's
        // code, or what to change where no round fits, so the designer applies it rather than guessing at the base.
        const remedies = (r?.checks ?? []).filter(c => c.remedy).map(c => ({ part: s.part, check: c.id, ...c.remedy }));
        studies.push({ study: `parts/${s.name}`, part: s.part, status, criteria: (r?.criteria ?? []).map(c => ({ id: c.id, loadCase: c.loadCase, quantity: c.quantity, value: c.value, limit: c.limit, status: c.status, ...(c.method ? { method: c.method.measure, ...(c.method.distance !== undefined ? { distanceMm: c.method.distance } : {}) } : {}) })), failed: (r?.checks ?? []).filter(c => c.status !== 'pass').map(c => `${c.id} ${c.status}: ${c.detail}`),
            ...(remedies.length ? { remedies } : {}),
            ...((r?.checks ?? []).some(c => c.singular) ? { singularities: r.checks.filter(c => c.singular).map(c => c.detail) } : {}), sweep: r?.sweep ? (path.isAbsolute(r.sweep) ? path.relative(dir, r.sweep) : `parts/${r.sweep.replace(/^.*?(runs\/)/, '$1')}`) : undefined, material: r?.material ? { grade: r.material.grade, yield: r.material.yield, E: r.material.E, source: r.material.source } : undefined });
        if (status === 'not_available') {
            // The solver ran nowhere (the fea kernel's reason names its install command): not judged, not failed.
            unavailable.push(`strength: parts/${s.name}: ${(r.checks ?? []).find(c => c.unavailable)?.detail ?? 'the fea kernel is not available here'}`);
            continue;
        }
        if (status !== 'pass')
            problems.push(`parts/${s.name}: ${status}${r ? `; ${[...(r.checks ?? r.failed ?? []).filter(c => c.status !== 'pass').map(c => `${c.id} ${c.status}: ${String(c.detail ?? '').slice(0, 300)}`), ...(r.criteria ?? []).filter(c => c.status === 'fail').map(c => `${c.id} ${c.quantity} ${c.value} > ${c.limit}`)].slice(0, 6).join('; ')}${remedies.length ? `; remedy: ${remedies.map(m => `in ${m.part}, ${m.sdk ?? m.advice}`).join('; ')}` : ''}` : `: ${lastLines(out.stderr, 4)}`}`);
    }
    return { problems, studies, unavailable };
}

/**
 * Each printed part: its STL, 3MF and G-code beside the design (out/), and the slicer's time, filament and support.
 * A computer where no place can run the slicer (`commandagi slicer status`) slices nothing: `unavailable` is the
 * slicer's own reason with its install command, and no part fails for it. → { problems, parts, unavailable? }
 */
export async function printGate(root, dir, design, printer, opts) {
    const problems = [], parts = [];
    const outDir = path.join(dir, 'out');
    await mkdir(outDir, { recursive: true });
    const slicer = createSlicerService({ root, env: opts.env ?? process.env }).describe();
    const unavailable = slicer.available ? null : `the slicer is not available here: ${slicer.reason}`;
    for (const p of design.placed.filter(x => x.printed)) {
        const stem = path.basename(p.rel).replace(/\.3d\.tsx$/, '');
        const profile = /petg/i.test(p.material ?? '') ? 'fdm_petg_0.20' : 'fdm_pla_0.20_draft';
        const files = {};
        for (const format of ['stl', '3mf']) {
            const to = path.join(outDir, `${stem}.${format}`);
            const out = await runCommand(root, ['threed', 'export', p.abs, '--format', format, '--out', to, '--folder', dir], opts);
            if (out.code !== 0 || !existsSync(to))
                problems.push(`${p.rel}: its ${format} did not export: ${lastLines(out.stderr, 3)}`);
            else
                files[format] = path.relative(dir, to);
        }
        if (unavailable)
            continue;
        const gcode = path.join(outDir, `${stem}.gcode`);
        const out = await runCommand(root, ['slicer', 'slice', p.abs, '--device', printer, '--profile', profile, '--out', gcode, '--folder', dir], opts);
        const s = parsed(out.stdout);
        if (!s || out.code !== 0) {
            problems.push(`${p.rel}: it does not slice on ${printer}: ${lastLines(out.stderr, 4)}`);
            continue;
        }
        parts.push({
            part: p.rel, placement: p.id, material: p.material, orientation: 'as drawn in its part file: +Z is the build direction, its lowest face on the bed', files: { ...files, gcode: path.relative(dir, gcode) },
            printer: s.printer, profile: s.profile, bundle: s.bundle, timeS: s.timeS, filamentG: s.filamentG, supportG: s.supportG, warnings: s.warnings, slicer: s.ran,
        });
        if (s.warnings?.length)
            problems.push(`${p.rel}: the slicer warns ${s.warnings.map(w => (typeof w === 'string' ? w : `${w.text ?? w.code}${w.code ? ` (${w.code})` : ''}`)).join('; ')}`);
    }
    return { problems, parts, ...(unavailable ? { unavailable } : {}) };
}

/**
 * Whether the 3D editor can write an edit back into the design's files (the assembly's first placement, a feature of
 * each printed part): the editor's own write-back (`app-3d-design` `ui/model/editable-design.ts`). → problems
 */
async function editableGate(root, dir, stem) {
    const pkg = path.join(root, 'packages/applets/3d-design');
    const out = await new Promise(resolve => {
        const child = spawn(process.execPath, ['--import', 'tsx', 'src/ui/model/editable-design.ts', path.resolve(dir), `${stem}.3d.tsx`], { cwd: pkg, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        child.stdout.on('data', d => { stdout += d; });
        child.stderr.on('data', d => { stderr = (stderr + d).slice(-4000); });
        child.on('close', code => resolve({ code, stdout, stderr }));
    });
    const r = parsed(out.stdout.trim().split('\n').pop());
    return r ? r.problems : [`the editable gate did not run: ${lastLines(out.stderr, 4)}`];
}

/** The masses: each made part by the kernel (its volume × density), each bought part by its stated mass. */
async function massesOf(root, dir, stem, design, opts) {
    const out = await runCommand(root, ['threed', 'bom', path.join(dir, `${stem}.3d.tsx`), '--folder', dir], opts);
    const bom = parsed(out.stdout);
    const parts = {};
    let total = 0, unweighed = [];
    for (const p of design.placed) {
        if (p.printed) {
            const line = (bom?.lines ?? []).find(l => l.source === p.rel || l.source === path.basename(p.rel));
            const g = typeof line?.massG === 'number' ? line.massG : null;
            if (g === null)
                unweighed.push(p.rel);
            parts[p.id] = g ?? 0;
        }
        else
            parts[p.id] = p.massG;
        if (!p.printed && !p.massG && !p.board)
            unweighed.push(p.rel);
        total += parts[p.id];
    }
    return { total, parts, bom, unweighed };
}

/**
 * The studio's price book as this checkout holds it, with the rows an engineering job wrote for its creation
 * (`priceRows`: that job's `price-book/parts.csv`, ./price-rows.mjs) joined to its parts, as the maker API joins them.
 */
async function bookTexts(root, Instant, priceRows) {
    const book = path.join(root, 'working/home+user-commandagi+infra/maker-price-book');
    const texts = Object.fromEntries(Instant.PRICE_BOOK_FILES.map(f => [f, existsSync(path.join(book, f)) ? readFileSync(path.join(book, f), 'utf8') : null]));
    if (priceRows && texts['parts.csv'] !== null) {
        const { readRows, joinedPartsText } = await import('./price-rows.mjs');
        texts['parts.csv'] = joinedPartsText(texts['parts.csv'], await readRows(priceRows));
    }
    return texts;
}

/** Optional instant-pricing module loader (returns null in standalone open-core checkouts without private pricing). */
async function loadInstantPrice(root) {
    const candidates = [
        process.env.COMMANDAGI_INSTANT_PRICE_MODULE,
        path.join(root, 'deployments', 'platform', 'cloudflare', 'api-worker', 'src', 'data', 'instant-price.ts'),
    ].filter(Boolean);
    for (const target of candidates) {
        try {
            const href = target.startsWith('file://') ? target : pathToFileURL(path.resolve(target)).href;
            return await import(href);
        }
        catch {
            // Optional private pricing module unavailable at this path.
        }
    }
    return null;
}

/** A catalogue row of the studio's price book (`parts.csv`) as a supplier offer the design's cost check reads. */
export async function bookOffer(root, partNumber, priceRows = null) {
    const Instant = await loadInstantPrice(root);
    if (!Instant)
        return null;
    const read = Instant.readPriceBook(await bookTexts(root, Instant, priceRows));
    const row = typeof read === 'string' ? null : read.parts.find(r => r.partNumber === partNumber);
    return row ? { name: row.supplier, currency: row.currency, priceBreaks: row.priceBreaks, source: `working/home+user-commandagi+infra/maker-price-book/parts.csv ${partNumber}: ${row.source}`, date: row.observedAt } : null;
}

/**
 * The instant price, as the maker API computes it (data/instant-price.ts, the same function): the
 * design's cost roll-up and its bill of materials against the studio's price book (this checkout's
 * `infra/maker-price-book/`), one unit shipped to the US. Each printed part is priced by the slice the print gate
 * made of it (`print`: `commandagi slicer slice`, the platform's slicer service), and the parcel by the design's size
 * (`boxes`: each placement's box, from `commandagi threed observe`) and its packed mass. `unsliced`: why the print gate
 * sliced nothing (its `unavailable`), the estimate of each made part that has no slice.
 */
export async function instantPriceOf(root, report, bom, { country = 'US', quantity = 1, print = [], boxes = {}, unsliced = null, priceRows = null } = {}) {
    const Instant = await loadInstantPrice(root);
    if (!Instant)
        return { priced: false, blocked: [{ line: 'price book', name: 'price book', reason: 'instant pricing module is not installed in this checkout' }] };
    const read = Instant.readPriceBook(await bookTexts(root, Instant, priceRows));
    if (typeof read === 'string')
        return { priced: false, blocked: [{ line: 'price book', name: 'price book', reason: read }] };
    const lines = [...(report?.logistics?.lines ?? []), ...(report?.logistics?.pending ?? []).map(p => ({ id: p.id, name: p.name, qty: p.qty, make: true, ref: p.ref }))];
    const fab = {};
    for (const l of lines.filter(x => x.make && !x.ref)) {
        const source = Instant.bomOf(bom?.lines ?? [], l)?.source;
        const s = source && print.find(p => p.part === source || path.basename(p.part) === path.basename(source));
        if (s && typeof s.filamentG === 'number' && typeof s.timeS === 'number')
            fab[l.id] = { method: 'slice', filamentG: s.filamentG, timeS: s.timeS, supportG: s.supportG ?? null, profile: s.profile, printer: s.printer, bundle: s.bundle, by: `sliced by commandagi slicer slice (${s.slicer?.place ?? 'local'}${s.slicer?.build ? `, build ${s.slicer.build}` : ''}, bundle ${s.bundle}, profile ${s.profile}) for the ${s.printer}: ${s.filamentG} g of filament in ${s.timeS} s, as its G-code states` };
        else if (unsliced)
            fab[l.id] = { method: 'refused', reason: unsliced };
    }
    const all = Object.values(boxes);
    const size = all.length
        ? { sizeMm: [0, 1, 2].map(i => Math.max(...all.map(b => b.max[i])) - Math.min(...all.map(b => b.min[i]))) }
        : { reason: 'the design was not observed (commandagi threed observe), so its placements have no box' };
    // Every line built by the studio (the `build_all` preset, docs/maker.md § fulfilment): a first unit made whole.
    return Instant.instantPrice({ lines, bom: bom?.lines ?? [], fab, size }, read, { quantity, country, fulfilment: { lines: {}, default: 'build' } });
}

/**
 * The proposal's parts against the model's coverage: each part, by the name the proposal writes, is placements of the
 * design (each a placement that is there) or says why the body does not hold it. Names are compared exactly: the
 * proposal's words are not read here, only matched. → problems
 */
/**
 * THE CONNECTOR GATE: what the board reaches through a connector is a part of the body. The board's record says, for
 * each part of the proposal, which of its parts are it (`coverage[].refs`); a part the board has built only as
 * connectors (J3 for the soil probe, J5 for a panel button) is off the board, so the body places it as a bought part
 * (its part file says `process: "purchased"`, with its maker and part number, so the price gate lists and prices it).
 * The model's word ("the board carries it") does not cover it. → problems, each naming the part, the connector and
 * what the body must do.
 */
export function connectorProblems(boardRecord, coverage, design) {
    const problems = [];
    const byId = new Map((design?.placed ?? []).map(p => [p.id, p]));
    for (const b of boardRecord?.coverage ?? []) {
        const refs = b.refs ?? [];
        if (b.state !== 'built' || !refs.length || !refs.every(r => CONNECTOR_REF.test(r)))
            continue;
        const c = (coverage ?? []).find(x => x.part === b.part);
        const placed = (c?.placements ?? []).map(id => byId.get(String(id).split('/')[0])).filter(Boolean);
        if (!placed.length)
            problems.push(`"${b.part}" reaches the board through ${refs.join(', ')} (a connector): it is a part of the body, not of the board. Place it as a bought part (its part file with engineering.process "purchased", its manufacturer, mpn and mass with their sources; price_part when the price book lacks it), name its placement in finish's coverage, and give its lead a way to its connector (a hole or a slot where it leaves the case).`);
        else if (!placed.some(p => p.bought))
            problems.push(`"${b.part}" (through ${refs.join(', ')}): its placements ${placed.map(p => p.id).join(', ')} are no bought part; the part itself is placed (engineering.process "purchased"), so the price lists it.`);
    }
    return problems;
}

export function coverageProblems(proposal, coverage, design) {
    const problems = [];
    // What a coverage entry may name: a placement, a fastener stack, an item of the assembly.
    const ids = new Set([...(design?.placed?.map(p => p.id) ?? []), ...(design?.fasteners?.map(f => f.id) ?? []), ...(design?.items?.map(i => i.id) ?? [])]);
    for (const part of proposal.parts ?? []) {
        const c = (coverage ?? []).find(x => x.part === part.name);
        // A printed or bought part is in the body: placed, screwed or boxed. Electronics may be on the board, and a
        // custom part may be left to another step, each with its why.
        const mustPlace = part.kind === 'printed' || part.kind === 'off_the_shelf';
        if (!c)
            problems.push(`the proposal's part "${part.name}" (${part.quantity} × ${part.kind}) is in no coverage entry: name its placements, or say why the body does not hold it`);
        else if (mustPlace && !(c.placements?.length))
            problems.push(`coverage of "${part.name}": a ${part.kind} part is placed in the design (a placement, a fastener stack or an <item>), not only explained`);
        else if (!(c.placements?.length) && !String(c.why ?? '').trim())
            problems.push(`coverage of "${part.name}": neither placements nor a why`);
        else
            for (const p of c.placements ?? [])
                if (!ids.has(String(p).split('/')[0]))
                    problems.push(`coverage of "${part.name}": ${p} is no placement, fastener stack or item of the assembly`);
    }
    return problems;
}

/**
 * Every gate on the design as it stands. `full` also slices, exports and runs the studies (the `finish` gates).
 * `verdict`: `fail` when a gate found a problem; else `not_available` when a gate's tool is not on this computer
 * (`notAvailable`: each such gate with the tool's install command; the slicer, and the price of the parts it did not
 * slice); else `pass`. `pass` is `verdict === 'pass'`.
 * → { verdict, pass, problems, notAvailable, report, design, motion, access, loads, strength, print, masses, price }
 */
export async function gates({ root, dir, stem, printer = PRINTER, service, full = false, priceRequired = true, priceRows = null, solved = null, coverage = null }) {
    const opts = { service };
    let design;
    try {
        design = await readDesign(root, dir, stem, opts);
    }
    catch (e) {
        return { verdict: 'fail', pass: false, problems: [e.message], notAvailable: [] };
    }
    const checked = await runCommand(root, ['check', design.assembly, '--folder', dir, '--json'], opts);
    const report = parsed(checked.stdout);
    const problems = [...declaredProblems(design, printer)];
    if (!report)
        problems.push(`the design does not build: ${lastLines(checked.stderr, 8)}`);
    else
        problems.push(...standing(report), ...keepOutProblems(report));
    const motion = motionProblems(design, report);
    problems.push(...motion.problems);
    const editable = await editableGate(root, dir, stem);
    problems.push(...editable);
    const masses = await massesOf(root, dir, stem, design, opts);
    const notShipped = new Set(design.placed.flatMap(p => (p.allReference ? [p.id] : p.reference.map(r => `${p.id}/${r}`))));
    const boxes = report ? await placementBoxes(root, dir, stem, opts, b => !notShipped.has(String(b.id)) && !notShipped.has(String(b.id).split('/')[0])) : {};
    const loads = requiredLoads(design, masses, boxes);
    for (const l of loads)
        if (l.unweighed)
            problems.push(`the drop load on ${l.part} cannot be computed: ${l.unweighed.join(', ')} states no mass (engineering.mass with its source)`);
    const access = report ? await accessGate(root, dir, stem, design, opts) : { problems: [], steps: [] };
    problems.push(...access.problems);
    // The board in its body (./board-fit.mjs): null when the folder holds no designed board.
    const fit = await fitGate({ dir, stem, design, report, boxes, coverage, run: args => runCommand(root, args, opts), graphOf: abs => graphOf(root, abs, opts), courtyardOf, meshesOf: bytes => meshesOf3mf(bytes, { all: true }) });
    problems.push(...(fit?.problems ?? []));
    const strength = await strengthGate(root, dir, design, loads, opts, { run: full, solved });
    problems.push(...strength.problems);
    const print = full ? await printGate(root, dir, design, printer, opts) : { problems: [], parts: [] };
    problems.push(...print.problems);
    const notAvailable = [...strength.unavailable, ...(print.unavailable ? [`print: ${print.unavailable}`] : [])];
    const price = full && report ? await instantPriceOf(root, report, masses.bom, { print: print.parts, boxes, unsliced: print.unavailable ?? null, priceRows }) : null;
    if (price && !price.priced && priceRequired)
        for (const b of price.blocked)
            (print.unavailable && b.reason === print.unavailable ? notAvailable : problems).push(`the instant price is blocked by ${b.name}: ${b.reason}`);
    const verdict = problems.length ? 'fail' : notAvailable.length ? 'not_available' : 'pass';
    return { verdict, pass: verdict === 'pass', problems, notAvailable, warnings: warningsOf(report), report, design, editable: editable.length ? editable : 'passed', motion: motion.swept, access: access.steps, fit: fit?.checks ?? null, loads, strength: strength.studies, print: print.parts, masses, price };
}

// ── a designed board as a part: its STEP, its holes, its connectors' and antenna's keep-outs ───────────────────────

/** The top-level forms of a KiCad s-expression's root, each as its text. */
function sexpForms(text) {
    const out = [];
    let depth = 0, start = -1, quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; continue; }
        if (c === '"') quoted = true;
        else if (c === '(') { if (depth === 1) start = i; depth++; }
        else if (c === ')') { depth--; if (depth === 1 && start >= 0) { out.push(text.slice(start, i + 1)); start = -1; } }
    }
    return out;
}
/** A footprint's courtyard box (its F.CrtYd lines, rectangles and polygons), in its own frame (y down). */
export function courtyardOf(kicadMod) {
    const xs = [], ys = [];
    for (const form of sexpForms(kicadMod)) {
        if (!/^\((fp_line|fp_rect|fp_poly|fp_circle|fp_arc)\b/.test(form) || !form.includes('"F.CrtYd"'))
            continue;
        for (const m of form.matchAll(/\((?:start|end|xy|mid|center) (-?[\d.]+) (-?[\d.]+)\)/g)) { xs.push(Number(m[1])); ys.push(Number(m[2])); }
    }
    return xs.length ? { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] } : null;
}
/**
 * What the board part draws for each kind of footprint the STEP may lack, and the way its mating part needs. By the
 * footprint's library name (a machine name, not words): each row's source is its maker's datasheet.
 *   height    the part's height over the board where its model is missing (an envelope over its courtyard)
 *   plug      the mating plug's keep-out: `edge` (out through the board's nearest edge: its size across and up, its
 *             length), or `up` (straight up from the part's top: how far)
 */
const FOOTPRINTS = [
    { match: /^Connector_USB:USB_C_Receptacle/, height: 3.31, plug: { edge: { across: 12.35, high: 6.5, length: 20 } }, source: 'HRO TYPE-C-31-M-12 drawing: 3.31 mm high; the plug\'s overmold at most 12.35 x 6.5 mm (USB Type-C specification R2.2 § 3.2.4)' },
    { match: /^Connector_JST:JST_PH_.*_Vertical/, height: 6.0, plug: { up: 15 }, source: 'JST PH datasheet: the vertical header 6.0 mm high; its plug (PHR) and the cable\'s bend take 15 mm over it' },
    { match: /^Connector_PinHeader_2\.54mm:PinHeader_.*_Vertical/, height: 8.6, plug: { up: 20 }, source: '2.54 mm header 8.5 mm high (2.5 insulator + 6 post; KiCad\'s model 8.52 over the board); a servo\'s 2.54 mm plug and its lead take 20 mm over it' },
    { match: /^Connector_JST:JST_SH_.*_Horizontal/, height: 2.9, source: 'JST SH SM..B-SRSS-TB: 2.9 mm high; the side its plug enters is not read from the footprint, so its plug\'s room is not drawn (an open question of the record)' },
    { match: /^Button_Switch_SMD:SW_SPDT_Shouhan_MSK12C02/, height: 1.5, plug: { edge: { across: 4, high: 3, length: 8 } }, source: 'Shouhan MSK12C02: body 1.5 mm high, its lever out over the board\'s edge; a finger\'s room to slide it' },
    { match: /^Button_Switch_SMD:SW_Push_1P1T_XKB_TS-1187A/, height: 1.5, source: 'XKB TS-1187A: 5.1 x 5.1 x 1.5 mm' },
    { match: /^Package_DFN_QFN:|^Package_SON:|^Package_LGA:/, height: 1.0, source: 'a no-lead package, at most 1.0 mm high (JEDEC MO-220 / MO-229)' },
];
const r4 = v => Math.round(v * 1e4) / 1e4;

/**
 * A designed board (`<stem>.pcb.tsx` with the electronics step's record beside it, `result.json`) as a part file the
 * assembly places: the board's STEP (KiCad's export, every model it has), an envelope for each part whose model is
 * missing, its mounting holes, and the keep-outs of its plugs and its antenna. Frame: the STEP's (x right, y = -the
 * board's y, the board's bottom face z = 0, its top 1.6). → { text, holes, size }
 */
export function boardPartText({ name, partNumber, stepRel, graph, result, pretty, offer = null }) {
    const nodes = Object.values(graph.nodes);
    const width = result.outline?.widthMm, depth = result.outline?.depthMm;
    const missing = (result.model3d?.missingModels ?? []).map(m => m.split('/').pop().replace(/\.step$/i, ''));
    const lines = [], bodies = [], keepOuts = [];
    let n = 0;
    // KiCad's STEP puts the board's bottom face at z = 0 and its top at 1.6: what stands on it is drawn from TOP.
    const TOP = 1.6;
    const box = (id, label, lo, hi, keep) => {
        const min = [lo[0], lo[1], lo[2] + TOP], max = [hi[0], hi[1], hi[2] + TOP];
        const center = min.map((v, i) => r4((v + max[i]) / 2)), size = min.map((v, i) => r4(max[i] - v));
        lines.push(`    <box id="${id}" name="${label}" center={${JSON.stringify(center)}} size={${JSON.stringify(size)}} operation="new" />`);
        (keep ? keepOuts : bodies).push({ id, label });
    };
    for (const fp of nodes.filter(x => x.type === 'eda.footprint')) {
        const { ref, footprint, placement } = fp.inputs;
        const row = FOOTPRINTS.find(f => f.match.test(footprint));
        if (!row || placement.side !== 'top')
            continue;
        const court = courtyardOf(pretty(footprint.split(':')[1]) ?? '');
        if (!court)
            continue;
        // The courtyard turned by the placement (KiCad turns counter-clockwise on screen, y down) and moved to it.
        const a = -(placement.rot ?? 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        const corners = [[court.min[0], court.min[1]], [court.max[0], court.min[1]], [court.max[0], court.max[1]], [court.min[0], court.max[1]]].map(([x, y]) => [placement.x + x * c - y * s, placement.y + x * s + y * c]);
        const bx = [Math.min(...corners.map(p => p[0])), Math.max(...corners.map(p => p[0]))], by = [Math.min(...corners.map(p => p[1])), Math.max(...corners.map(p => p[1]))];
        const model = footprint.split(':')[1];
        if (missing.includes(model))
            box(`env${++n}`, `${ref} envelope`, [bx[0], -by[1], 0], [bx[1], -by[0], row.height]);
        if (row.plug?.up)
            box(`ko${++n}`, `${ref} plug (keep-out)`, [bx[0], -by[1], row.height], [bx[1], -by[0], row.height + row.plug.up], true);
        if (row.plug?.edge) {
            const gaps = { top: by[0], bottom: depth - by[1], left: bx[0], right: width - bx[1] };
            const edge = Object.entries(gaps).sort((p, q) => p[1] - q[1])[0][0];
            const { across, high, length } = row.plug.edge, cx = (bx[0] + bx[1]) / 2, cy = (by[0] + by[1]) / 2, zc = row.height / 2;
            const z = [Math.max(zc - high / 2, -1.6 - high / 2), zc + high / 2];
            if (edge === 'bottom') box(`ko${++n}`, `${ref} plug (keep-out)`, [cx - across / 2, -depth - length, z[0]], [cx + across / 2, -depth, z[1]], true);
            else if (edge === 'top') box(`ko${++n}`, `${ref} plug (keep-out)`, [cx - across / 2, 0, z[0]], [cx + across / 2, length, z[1]], true);
            else if (edge === 'left') box(`ko${++n}`, `${ref} plug (keep-out)`, [-length, -cy - across / 2, z[0]], [0, -cy + across / 2, z[1]], true);
            else box(`ko${++n}`, `${ref} plug (keep-out)`, [width, -cy - across / 2, z[0]], [width + length, -cy + across / 2, z[1]], true);
        }
        if (row.plug?.side) {
            const [lx, ly] = [0, court.max[1] + row.plug.side / 2];
            const px = placement.x + lx * c - ly * s, py = placement.y + lx * s + ly * c, w = court.max[0] - court.min[0];
            const turned = Math.abs(Math.sin(a)) > 0.5;
            const half = [turned ? row.plug.side / 2 : w / 2, turned ? w / 2 : row.plug.side / 2];
            box(`ko${++n}`, `${ref} plug (keep-out)`, [px - half[0], -py - half[1], 0], [px + half[0], -py + half[1], row.height], true);
        }
    }
    // The antenna: its copper keep-out on the board, carried through the board's thickness and 10 mm over and under
    // it, and 3 mm out past its edge (the enclosure's wall stands beyond that: thin, plastic, no metal; Espressif's
    // ESP32-S3 Hardware Design Guidelines § PCB layout for modules, the electronics step's antenna check).
    for (const a of result.antenna ?? []) {
        const rects = a.keepout ?? [];
        if (!rects.length)
            continue;
        const x0 = Math.min(...rects.map(r => r[0])), x1 = Math.max(...rects.map(r => r[2])), y1 = Math.max(...rects.map(r => r[3]));
        // Over the module (its can is 3.1 mm high: Espressif's WROOM drawings), under the board, and past its edge.
        if (a.edge === 'top') {
            box(`ko${++n}`, `${a.ref} antenna over (keep-out)`, [x0, -y1, 3.3], [x1, 0, 10], true);
            box(`ko${++n}`, `${a.ref} antenna under (keep-out)`, [x0, -y1, -11.6], [x1, 0, -1.9], true); // under the board and its back's parts (0.21 mm)
            box(`ko${++n}`, `${a.ref} antenna edge (keep-out)`, [x0, 0, -11.6], [x1, 3, 10], true);
        }
    }
    const holes = (result.outline?.holes ?? []).map(h => ({ at: [h.x, -h.y, 1.6], axis: [0, 0, -1], diameter: h.drill, depth: 1.6 }));
    // The bare board's mass: FR-4 at 1.85 g/cm³ (IPC-4101's typical) over its outline, 1.6 mm; its parts are not weighed.
    const grams = r4(width * depth * 1.6 / 1000 * 1.85);
    const eng = { partNumber, description: `${name}, assembled (the electronics step's board)`, process: 'purchased', manufacturer: 'JLCPCB (fabrication and assembly)', mpn: partNumber, mass: { grams, source: 'the bare board: FR-4 at 1.85 g/cm³ over the outline, 1.6 mm; its parts are not weighed' }, mountingHoles: holes, ...(offer ? { suppliers: [offer] } : {}) };
    const text = [
        `// ${name}: the board the electronics step designed, as a part the assembly places (written by the mechanical engineer,`,
        '// docs/mech-engineer.md § the board). The 3D editor writes each edit to this file; edit it here as well.',
        '//',
        `// Frame: KiCad's STEP of the board (${stepRel}): x right, y the board's -y, the board's bottom face at z = 0.`,
        `// Outline ${width} x ${depth} mm; mounting holes from the electronics step's record (result.json).`,
        '// Its top face is at z = 1.6 and its bottom at z = 0 (as KiCad exports it). An envelope stands for each part whose 3D model the STEP lacks, and each plug and the antenna keep their room:',
        ...FOOTPRINTS.map(f => `//   ${f.source}`),
        `export default () => (`,
        `  <part name="${name}">`,
        `    <externalPart id="pcb" name="${name}" fileName="${stepRel}" importer="step" placement={{ position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`,
        ...lines,
        `    <body id="pcb" name="${name}" material={{ color: "#1f6b3a" }} engineering={${JSON.stringify(eng)}} />`,
        ...bodies.map(b => `    <body id="${b.id}" name="${b.label}" engineering={{ process: "reference", description: "a part of the board whose model the STEP lacks" }} />`),
        ...keepOuts.map(b => `    <body id="${b.id}" name="${b.label}" engineering={{ process: "reference", description: "no part may stand here" }} />`),
        '  </part>',
        ');',
        '',
    ].join('\n');
    return { text, holes, size: [width, depth] };
}

/** The electronics step's cost of one board at each batch it priced, as a supplier offer (without the bare board). */
export function recordOffer(result) {
    const parts = result.cost?.parts ?? [], fab = result.cost?.fabrication ?? [];
    const breaks = parts.map(p => {
        const f = fab.find(x => x.boards === p.boards);
        return f?.assembly ? { quantity: p.boards, unitPrice: Math.round((p.perBoardUsd + f.assembly.perBoardUsd) * 100) / 100 } : null;
    }).filter(Boolean);
    return breaks.length ? { name: 'JLCPCB (fabrication and assembly)', currency: 'USD', priceBreaks: breaks, source: 'the electronics step\'s record (result.json): its parts at LCSC and JLCPCB\'s published assembly rules; the bare board is not in it', date: String(result.at ?? '').slice(0, 10) || undefined } : null;
}

/**
 * The board part from a `.pcb.tsx` of the folder (`board`, relative): its KiCad project exported by `commandagi export
 * kicad`, its STEP by KiCad (`kicad-cli pcb export step`), and the part file written to `parts/Board.3d.tsx`.
 */
export async function writeBoardPart({ root, dir, board, partNumber, name, offer = null, service = null }) {
    const abs = path.join(dir, board), bdir = path.dirname(abs), stem = path.basename(board).replace(/\.pcb\.(tsx|py|rs)$/, '');
    const result = JSON.parse(await readFile(path.join(bdir, 'result.json'), 'utf8').catch(() => { throw Error(`${path.dirname(board)}/result.json (the electronics step's record) is not beside the board`); }));
    const kicad = path.join(dir, '.kicad');
    await mkdir(kicad, { recursive: true });
    try {
        const exported = await runCommand(root, ['export', 'kicad', abs, '--out', kicad], { service });
        const pcb = path.join(kicad, `${stem}.kicad_pcb`);
        if (!existsSync(pcb))
            throw Error(`the board does not export to KiCad: ${lastLines(exported.stderr, 4)}`);
        const stepRel = `${path.dirname(board)}/${stem}-board.step`;
        // KiCad's 3D models: where this computer keeps them (kicad-library.mjs), else the checkout's own copy. With none,
        // the STEP would be a bare board and the parts on it would clash with nothing: refused.
        const { kicadFolders, fetchKicadModels } = await import('./kicad-library.mjs');
        const models = kicadFolders(process.env).model ?? (existsSync(path.join(root, 'working/home+user-commandagi+assets/kicad/3dmodels/Resistor_SMD.3dshapes')) ? path.join(root, 'working/home+user-commandagi+assets/kicad/3dmodels') : await fetchKicadModels(await readFile(pcb, 'utf8'), path.join(kicad, '3dmodels')));
        if (!models)
            throw Error('KiCad\'s 3D models are not on this computer: install KiCad\'s packages3D, or name their folder in KICAD_3DMODEL_DIR');
        const out = await new Promise(resolve => {
            const child = spawn('kicad-cli', ['pcb', 'export', 'step', '--subst-models', '--force', '-o', path.join(dir, stepRel), pcb], { env: { ...process.env, KICAD10_3DMODEL_DIR: models, KICAD9_3DMODEL_DIR: models }, stdio: ['ignore', 'pipe', 'pipe'] });
            let err = '';
            child.stderr.on('data', d => { err += d; });
            child.on('error', e => resolve({ code: -1, err: e.message }));
            child.on('close', code => resolve({ code, err }));
        });
        if (out.code !== 0 || !existsSync(path.join(dir, stepRel)))
            throw Error(`KiCad did not export the board's STEP: ${lastLines(out.err, 4)}`);
        const graph = (await graphOf(root, abs, { service })).graph;
        const prettyDir = path.join(bdir, `${stem}.pretty`);
        const pretty = model => { const f = path.join(prettyDir, `${model}.kicad_mod`); return existsSync(f) ? readFileSync(f, 'utf8') : null; };
        // With no row of the price book, the board's offer is the electronics step's own cost: its parts and the
        // assembly at each batch it priced (the bare board, which JLCPCB does not publish, is not in it).
        const own = offer ?? recordOffer(result);
        const part = boardPartText({ name, partNumber, stepRel: `../${stepRel}`, graph, result, pretty, offer: own });
        await writeFile(path.join(dir, 'parts', 'Board.3d.tsx'), part.text);
        return { part: 'parts/Board.3d.tsx', step: stepRel, ...part };
    }
    finally {
        await rm(kicad, { recursive: true, force: true });
    }
}

// ── pictures: the assembly drawn from the kernel's own tessellation ──────────────────────────────────────────────

/**
 * An assembly's bodies (`meshesOf3mf`) shaded from three sides and from above (orthographic, a z-buffer, light from the camera's upper
 * left), each body in its own colour; `explode` moves each body out from the middle by that share of its distance.
 * Enough for a model to see what it made.
 */
export function shadedViews(parts, { size = 512, explode = 0 } = {}) {
    const all = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    const centres = parts.map(p => {
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < p.positions.length; i++) { const j = i % 3; min[j] = Math.min(min[j], p.positions[i]); max[j] = Math.max(max[j], p.positions[i]); }
        for (let j = 0; j < 3; j++) { all.min[j] = Math.min(all.min[j], min[j]); all.max[j] = Math.max(all.max[j], max[j]); }
        return min.map((v, j) => (v + max[j]) / 2);
    });
    const mid = all.min.map((v, j) => (v + all.max[j]) / 2);
    const views = [
        { name: 'front (looking along +y)', right: [1, 0, 0], up: [0, 0, 1], toward: [0, -1, 0] },
        { name: 'side (looking along -x)', right: [0, 1, 0], up: [0, 0, 1], toward: [1, 0, 0] },
        { name: 'top (looking down)', right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1] },
        { name: 'iso (from front left above)', right: unit3([1, 1, 0]), up: unit3([-1, 1, 2]), toward: unit3([-1, 1, -1]).map(v => -v) },
    ];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    return views.map(v => {
        // The camera looks along -toward; depth grows toward the camera.
        const look = v.toward;
        const pts = [];
        let span = 0;
        for (const [k, p] of parts.entries()) {
            const off = centres[k].map((c, j) => (c - mid[j]) * explode);
            for (let i = 0; i < p.positions.length; i += 3) {
                const q = [p.positions[i] + off[0] - mid[0], p.positions[i + 1] + off[1] - mid[1], p.positions[i + 2] + off[2] - mid[2]];
                const s = [dot(q, v.right), dot(q, v.up), dot(q, look)];
                span = Math.max(span, Math.abs(s[0]), Math.abs(s[1]));
                pts.push(s);
            }
        }
        const w = size, h = size, scale = (size / 2 - 8) / (span || 1);
        const depth = new Float32Array(w * h).fill(-Infinity), rgb = new Uint8Array(w * h * 3).fill(250);
        let at = 0;
        const light = unit3([-0.4, 0.6, 1]);
        for (const [k, p] of parts.entries()) {
            const color = p.color ?? [0.6, 0.6, 0.6];
            for (let t = 0; t < p.positions.length / 9; t++, at += 3) {
                const [a, b, c] = [pts[at], pts[at + 1], pts[at + 2]];
                const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
                const n = unit3([e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]);
                if (!n.every(Number.isFinite))
                    continue;
                const shade = 0.35 + 0.65 * Math.abs(dot(n, light));
                const px = s => [w / 2 + s[0] * scale, h / 2 - s[1] * scale];
                const [A, B, C] = [px(a), px(b), px(c)];
                const x0 = Math.max(0, Math.floor(Math.min(A[0], B[0], C[0]))), x1 = Math.min(w - 1, Math.ceil(Math.max(A[0], B[0], C[0])));
                const y0 = Math.max(0, Math.floor(Math.min(A[1], B[1], C[1]))), y1 = Math.min(h - 1, Math.ceil(Math.max(A[1], B[1], C[1])));
                const area = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
                if (Math.abs(area) < 1e-9)
                    continue;
                for (let y = y0; y <= y1; y++)
                    for (let x = x0; x <= x1; x++) {
                        const w0 = ((B[0] - x) * (C[1] - y) - (B[1] - y) * (C[0] - x)) / area, w1 = ((C[0] - x) * (A[1] - y) - (C[1] - y) * (A[0] - x)) / area, w2 = 1 - w0 - w1;
                        if (w0 < 0 || w1 < 0 || w2 < 0)
                            continue;
                        const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
                        if (z <= depth[y * w + x])
                            continue;
                        depth[y * w + x] = z;
                        for (let j = 0; j < 3; j++)
                            rgb[(y * w + x) * 3 + j] = Math.round(255 * Math.min(1, color[j] * shade));
                    }
            }
            void k;
        }
        // Silhouettes: a pixel whose depth jumps from its neighbour's is drawn dark, so parts read apart.
        for (let y = 1; y < h - 1; y++)
            for (let x = 1; x < w - 1; x++) {
                const d = depth[y * w + x];
                if (d === -Infinity)
                    continue;
                const jump = [depth[y * w + x + 1], depth[(y + 1) * w + x]].some(n => n === -Infinity || Math.abs(n - d) > 2 / scale * 3);
                if (jump)
                    for (let j = 0; j < 3; j++)
                        rgb[(y * w + x) * 3 + j] = 40;
            }
        return { name: v.name, png: png(w, h, rgb), mmPerPixel: Math.round(1 / scale * 1000) / 1000 };
    });
}
function png(w, h, rgb) {
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1); }
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** The files of a zip (stored or deflated), by name: what a 3MF is. */
function unzip(buf) {
    const out = {};
    let eocd = buf.length - 22;
    while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
    if (eocd < 0) throw Error('not a zip');
    let at = buf.readUInt32LE(eocd + 16);
    for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
        const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28), extra = buf.readUInt16LE(at + 30), comment = buf.readUInt16LE(at + 32), local = buf.readUInt32LE(at + 42);
        const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(start, start + size);
        out[name] = method === 8 ? inflateRawSync(data) : data;
        at += 46 + nameLen + extra + comment;
    }
    return out;
}
/**
 * A 3MF's bodies (its objects, by name), each its triangles' corners (mm) and a colour: what the views draw. `all`:
 * the keep-outs and envelopes too (the fit gate's cables check reads every body).
 */
export function meshesOf3mf(bytes, { all = false } = {}) {
    const files = unzip(Buffer.from(bytes));
    const model = Object.entries(files).find(([n]) => n.endsWith('.model'))?.[1]?.toString('utf8') ?? '';
    const parts = [];
    for (const m of model.matchAll(/<object id="(\d+)"[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/object>/g)) {
        const name = m[2];
        if (!all && /keep-out|envelope/i.test(name))
            continue;
        const v = [...m[3].matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].map(x => [Number(x[1]), Number(x[2]), Number(x[3])]);
        const positions = [];
        for (const t of m[3].matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/g))
            for (const k of [t[1], t[2], t[3]]) positions.push(...v[Number(k)]);
        let h = 0;
        for (const c of name.split('/')[0]) h = (h * 31 + c.charCodeAt(0)) >>> 0;
        const color = /board/i.test(name) ? [0.15, 0.45, 0.25] : [0.35 + (h % 7) / 12, 0.35 + ((h >> 3) % 7) / 12, 0.35 + ((h >> 6) % 7) / 12];
        parts.push({ name, positions, color });
    }
    return parts;
}
/**
 * The bodies as one binary glTF (GLB) a page can turn: a mesh of each body with its colour, flat-shaded, in metres and
 * y up (glTF's frame; the design is millimetres and z up, so the root node turns and scales it).
 */
export function glbOf(parts) {
    const chunks = [], views = [], accessors = [], meshes = [], materials = [], nodes = [];
    let offset = 0;
    const push = buf => { const pad = (4 - (buf.length % 4)) % 4; chunks.push(buf, Buffer.alloc(pad)); views.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, target: 34962 }); offset += buf.length + pad; return views.length - 1; };
    for (const p of parts) {
        const pos = new Float32Array(p.positions), nor = new Float32Array(pos.length);
        if (pos.length < 9)
            continue;
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < pos.length; i += 9) {
            const a = [pos[i], pos[i + 1], pos[i + 2]], b = [pos[i + 3], pos[i + 4], pos[i + 5]], c = [pos[i + 6], pos[i + 7], pos[i + 8]];
            const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            const l = Math.hypot(...n) || 1;
            n = n.map(x => x / l);
            for (let k = 0; k < 3; k++)
                nor.set(n, i + k * 3);
        }
        for (let i = 0; i < pos.length; i++) { min[i % 3] = Math.min(min[i % 3], pos[i]); max[i % 3] = Math.max(max[i % 3], pos[i]); }
        const pv = push(Buffer.from(pos.buffer)), nv = push(Buffer.from(nor.buffer));
        accessors.push({ bufferView: pv, componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max }, { bufferView: nv, componentType: 5126, count: pos.length / 3, type: 'VEC3' });
        materials.push({ name: p.name, pbrMetallicRoughness: { baseColorFactor: [...(p.color ?? [0.7, 0.7, 0.7]), 1], metallicFactor: 0, roughnessFactor: 0.8 } });
        meshes.push({ name: p.name, primitives: [{ attributes: { POSITION: accessors.length - 2, NORMAL: accessors.length - 1 }, material: materials.length - 1 }] });
        nodes.push({ name: p.name, mesh: meshes.length - 1 });
    }
    const root = { name: 'design', rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], scale: [0.001, 0.001, 0.001], children: nodes.map((_, i) => i) };
    const bin = Buffer.concat(chunks);
    const json = { asset: { version: '2.0', generator: 'CommandAGI mech-engineer.mjs' }, scene: 0, scenes: [{ nodes: [nodes.length] }], nodes: [...nodes, root], meshes, materials, accessors, bufferViews: views, buffers: [{ byteLength: bin.length }] };
    let text = Buffer.from(JSON.stringify(json));
    text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
    const header = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
    header.write('glTF', 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
    jh.writeUInt32LE(text.length, 0); jh.write('JSON', 4);
    bh.writeUInt32LE(bin.length, 0); bh.write('BIN\0', 4);
    return Buffer.concat([header, jh, text, bh, bin]);
}

/**
 * What a person looks at of the body: the assembly as one GLB (`out/<stem>.glb`, every part placed: the printed ones,
 * the board and the bought parts) and its pictures (`views/`, assembled and exploded, ./writeViews). → the files written.
 */
export async function writeBodyModel({ root, dir, stem, service }) {
    const glb = glbOf(await meshesOf(root, path.join(dir, `${stem}.3d.tsx`), dir, { service }));
    await mkdir(path.join(dir, 'out'), { recursive: true });
    await writeFile(path.join(dir, 'out', `${stem}.glb`), glb);
    return [`out/${stem}.glb`, ...(await writeViews({ root, dir, stem, service }))];
}

/** A document's bodies from the kernel, by way of its 3MF (`commandagi threed export --format 3mf`). */
async function meshesOf(root, abs, dir, opts) {
    const to = path.join(dir, '.views.3mf');
    const out = await runCommand(root, ['threed', 'export', abs, '--format', '3mf', '--out', to, '--folder', dir], opts);
    if (out.code !== 0 || !existsSync(to))
        throw Error(`${path.basename(abs)} does not build: ${lastLines(out.stderr, 6)}`);
    const bytes = await readFile(to);
    await rm(to, { force: true });
    return meshesOf3mf(bytes);
}

/**
 * The assembly exploded, as a 3D document of its own beside it (`.views/Exploded.3d.tsx`, removed after): each placed
 * part moved out from the assembly's middle by `k` times its distance, and up by its assembly step's order, so the
 * parts read apart in the order they go together. Fasteners are left out. → its text
 */
export function explodedText(stem, design, boxes, k = 0.8) {
    const all = Object.values(boxes);
    const mid = [0, 1, 2].map(i => (Math.min(...all.map(b => b.min[i])) + Math.max(...all.map(b => b.max[i]))) / 2);
    const height = Math.max(...all.map(b => b.max[2])) - Math.min(...all.map(b => b.min[2]));
    const stepOf = p => Math.min(...design.steps.filter(s => (s.parts ?? []).some(sel => sel === p.id || sel === p.name || String(sel).startsWith(`${p.name}/`) || String(sel).startsWith(`${p.id}/`))).map(s => s.order), 99);
    const lines = design.placed.map(p => {
        const b = boxes[p.id];
        const c = b ? b.min.map((v, i) => (v + b.max[i]) / 2) : mid;
        const order = stepOf(p);
        const shift = c.map((v, i) => (v - mid[i]) * k + (i === 2 && order < 99 ? order * height * 0.08 : 0));
        const pl = p.placement ?? { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 };
        const position = pl.position.map((v, i) => Math.round((v + shift[i]) * 1000) / 1000);
        return `    <externalPart id="${p.id}" name="${p.name}" fileName="../${p.file}" importer="${p.importer ?? '3d'}" placement={${JSON.stringify({ ...pl, position })}} operation="new" />`;
    });
    return [`// ${stem} exploded (the mechanical engineer's views): each part moved out from the middle and up by its step.`, 'export default () => (', `  <assembly name="${stem} exploded">`, ...lines, '  </assembly>', ');', ''].join('\n');
}

/**
 * The design's pictures (`views/`): assembled and exploded, each from four sides, shaded from the kernel's own
 * tessellation. → the files written
 */
export async function writeViews({ root, dir, stem, service }) {
    const opts = { service };
    const design = await readDesign(root, dir, stem, opts);
    const boxes = await placementBoxes(root, dir, stem, opts);
    await mkdir(path.join(dir, 'views'), { recursive: true });
    await mkdir(path.join(dir, '.views'), { recursive: true });
    const written = [];
    try {
        const exploded = path.join(dir, '.views', 'Exploded.3d.tsx');
        await writeFile(exploded, explodedText(stem, design, boxes));
        for (const [name, abs] of [['assembled', path.join(dir, `${stem}.3d.tsx`)], ['exploded', exploded]]) {
            const views = shadedViews(await meshesOf(root, abs, dir, opts), { size: 900 });
            for (const v of views) {
                const file = path.join(dir, 'views', `${name}-${v.name.split(' ')[0]}.png`);
                await writeFile(file, v.png);
                written.push(path.relative(dir, file));
            }
        }
    }
    finally {
        await rm(path.join(dir, '.views'), { recursive: true, force: true });
    }
    return written;
}

// ── the model agent ─────────────────────────────────────────────────────────────────────────────────────────────


/** The kit (lib/) the design may import, copied beside it. */
async function copyKit(root, dir) {
    const from = path.join(root, KIT);
    if (!existsSync(from))
        return [];
    await mkdir(path.join(dir, 'lib'), { recursive: true });
    const names = readdirSync(from).filter(n => n.endsWith('.tsx'));
    for (const n of names)
        await copyFile(path.join(from, n), path.join(dir, 'lib', n));
    return names.map(n => `lib/${n}`);
}
/** A path of the design folder: relative, inside it. */
const inside = (dir, rel) => {
    const abs = path.resolve(dir, String(rel ?? ''));
    if (!rel || path.relative(dir, abs).startsWith('..') || path.isAbsolute(path.relative(dir, abs)))
        throw Error(`${rel} is not a path inside the design folder`);
    return abs;
};
/** The gates' answer, as the model reads it. */
const gateText = g => ({
    pass: g.pass, problems: g.problems, ...(g.warnings?.length ? { warnings: g.warnings } : {}),
    // A tool this computer lacks: nothing in the design to repair, and another round would only repeat it.
    ...(g.notAvailable?.length ? { notAvailable: g.notAvailable } : {}),
    ...(g.loads?.length ? { studiesNeeded: g.loads.map(l => ({ part: l.part, loadCase: l.case, forceN: l.forceN, rule: l.rule })) } : {}),
    ...(g.motion?.length ? { motion: g.motion } : {}),
    ...(g.access?.length ? { access: g.access } : {}),
    // The board in its body: each check with its numbers, and for a failed one what to change (./board-fit.mjs).
    ...(g.fit ? { fit: g.fit } : {}),
    ...(g.masses ? { massG: Math.round(g.masses.total * 10) / 10 } : {}),
    ...(g.strength?.length ? { studies: g.strength } : {}),
    ...(g.print?.length ? { printed: g.print.map(p => ({ part: p.part, timeS: p.timeS, filamentG: p.filamentG, supportG: p.supportG })) } : {}),
    ...(g.price ? { price: g.price.priced ? { amountUsd: g.price.amountCents / 100, confidence: g.price.confidence } : { blocked: g.price.blocked } } : {}),
});

/** The record written beside the design: what was checked and what it found, with every number's source. */
export function engineeringRecord({ stem, proposal, board, printer, model, result, at = new Date().toISOString() }) {
    const g = result.gates ?? {};
    const checks = (g.report?.checks ?? []).map(c => ({ id: c.id, kind: c.kind, status: c.status, findings: c.findings, ...(c.reason ? { reason: c.reason } : {}) }));
    const accepted = (g.report?.findings ?? []).filter(f => f.suppressedBy).map(f => ({ check: f.check, rule: f.rule, by: f.suppressedBy, message: f.message }));
    return {
        design: `${stem}.3d.tsx`, at, verdict: result.verdict ?? (result.pass ? 'pass' : 'fail'), pass: result.pass, notAvailable: g.notAvailable ?? [], model, turns: result.turns, usd: result.usd,
        proposal: { title: proposal.title, sizeMm: proposal.sizeMm, weightGrams: proposal.weightGrams },
        board: board ?? 'parts/Board.3d.tsx: an envelope from the proposal, until the board is designed',
        printer,
        verdicts: {
            design: { status: g.report ? (g.report.problems === 0 ? 'passed' : 'failed') : 'not built', problems: g.report?.problems ?? null, checks },
            editable: g.editable ?? null,
            motion: g.motion ?? [],
            access: g.access ?? [],
            fit: g.fit ?? null,
            strength: { loads: g.loads ?? [], drop: { ...DROP, assumption: 'a static equivalent of the drop: the impact stopped over δ, so what a part carries weighs g·h/δ times its weight; not a dynamic analysis' }, studies: g.strength ?? [] },
            print: g.print ?? [],
        },
        massG: g.masses ? { total: Math.round(g.masses.total * 10) / 10, parts: g.masses.parts, unweighed: g.masses.unweighed } : null,
        bom: g.report?.logistics?.lines ?? [],
        price: g.price ?? null,
        coverage: result.coverage ?? g.coverage ?? [],
        coverageProblems: g.coverageProblems ?? null,
        accepted,
        review: result.review ?? null,
        problems: g.problems ?? [],
        openQuestions: [
            ...result.openQuestions,
            'Each printed part is judged by the material\'s datasheet yield; FDM layers are weaker across the layers, so the margin of 2 covers some but not all of it: print one part and load it.',
            `The drop is a static equivalent (δ = ${DROP.stopMm} mm onto a wooden floor), not a dynamic analysis or a test.`,
            // A study judged at a distance from a sharp inside edge says so: the edge's own stress waits on its radius.
            ...(g.strength ?? []).flatMap(s => (s.remedies ?? []).map(m => `${s.study} was judged on the stress more than a distance from a sharp inside edge of ${m.part} (${m.at.map(x => +x.toFixed(2)).join(', ')}), a singularity of the model; the edge's own stress depends on its printed radius (a peak that counts in fatigue and for a brittle print): its remedy is ${m.sdk ?? m.advice}.`)),
            ...(board ? [] : ['The board is an envelope from the proposal: place the real .pcb.tsx and check again when it is designed.']),
        ],
    };
}

/**
 * The design's own files, and no others: a part file in parts/ that no placement reaches (a scratch part the model
 * tried, a library part it copied and did not place), a study of such a part, and its print files leave the folder, so
 * nothing the design does not use is sent, listed or priced. → the files removed.
 */
export async function pruneUnplaced({ root, dir, stem, service }) {
    const opts = { service };
    const design = await readDesign(root, dir, stem, opts);
    const kept = new Set();
    const visit = async rel => {
        if (kept.has(rel) || !existsSync(path.join(dir, rel)))
            return;
        kept.add(rel);
        if (!/\.3d\.(tsx|jsx|py|rs)$/.test(rel))
            return;
        const g = await graphOf(root, path.join(dir, rel), opts).catch(() => null);
        for (const node of Object.values(g?.graph?.nodes ?? {})) {
            const ref = node.type === 'externalPart' ? (node.inputs?.path ?? node.inputs?.fileName) : null;
            const to = typeof ref === 'string' ? path.posix.normalize(path.posix.join(path.posix.dirname(rel), ref)) : null;
            if (to && !to.startsWith('../'))
                await visit(to);
        }
    };
    for (const p of design.placed)
        await visit(p.rel);
    const removed = [];
    const partsDir = path.join(dir, 'parts');
    for (const n of existsSync(partsDir) ? readdirSync(partsDir) : []) {
        const rel = `parts/${n}`;
        const study = n.match(/^(.*)\.study\.tsx$/);
        const gone = study ? !kept.has(`parts/${study[1]}.3d.tsx`) : /\.3d\.(tsx|jsx|py|rs)$/.test(n) && !kept.has(rel);
        if (!gone)
            continue;
        await rm(path.join(partsDir, n), { force: true });
        removed.push(rel);
        const base = n.replace(/\.(study|3d)\.(tsx|jsx|py|rs)$/, '');
        for (const ext of ['stl', '3mf', 'gcode'])
            if (existsSync(path.join(dir, 'out', `${base}.${ext}`)) && !study) {
                await rm(path.join(dir, 'out', `${base}.${ext}`), { force: true });
                removed.push(`out/${base}.${ext}`);
            }
    }
    return removed;
}

// ── the loop's host functions (./mech-agent.mjs; docs/next/serverless.md § B, item 3) ───────────────────────────────

/**
 * What the loop asks of this computer's programs and files, each one call: in the Workflow one short call of the
 * `HostTools` container (./engineering-host.mjs), on a computer here (./mech-agent.mjs `localEdge`). Each writes only
 * in the design's folder. What lasts between calls is in the folder: the gates' last answer and the studies already
 * solved (`runs/mechanical/`, which never leaves the job's folder), so a call holds nothing in memory for the next.
 */
const RUNS = dir => path.join(dir, 'runs', 'mechanical');
const readJsonFile = async (file, fallback) => (existsSync(file) ? parsed(await readFile(file, 'utf8')) ?? fallback : fallback);
const writeJsonFile = async (file, value) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(value)); };

/** The board's folder of the electronics step into `folder/ee/`. → { pcb } or { error } */
export async function mechanicalBoard({ board, folder }) {
    const { cp } = await import('node:fs/promises');
    const pcb = board && existsSync(board) ? readdirSync(board).find(n => /\.pcb\.tsx$/.test(n)) : null;
    if (!pcb)
        return { error: `the electronics step left no board in ${board}` };
    const bstem = pcb.replace(/\.pcb\.tsx$/, '');
    await mkdir(path.join(folder, 'ee'), { recursive: true });
    for (const n of readdirSync(board).filter(n => n === 'result.json' || n.startsWith(`${bstem}.`)))
        await cp(path.join(board, n), path.join(folder, 'ee', n), { recursive: true });
    return { pcb };
}

/**
 * Before the model starts: the board's part file (STEP, holes, keep-outs), the kit, the proposal, and what an earlier
 * run left (the model goes on from its files). → { kit, earlier, fixed, catalog }
 */
export async function mechanicalStart({ root = checkoutRoot(), dir, stem, proposal, board = null, boardPart = null, priceRows = null, service = null }) {
    await mkdir(path.join(dir, 'parts'), { recursive: true });
    const kit = await copyKit(root, dir);
    const fixed = new Set();
    if (board) {
        const offer = boardPart?.partNumber ? await bookOffer(root, boardPart.partNumber, priceRows) : null;
        await writeBoardPart({ root, dir, board, partNumber: boardPart?.partNumber ?? 'BOARD', name: boardPart?.name ?? 'Board', offer, service });
        fixed.add('parts/Board.3d.tsx');
    }
    await writeFile(path.join(dir, 'proposal.json'), `${JSON.stringify(proposal, null, 2)}\n`);
    const earlier = [];
    const walk = (d, pre = '') => { for (const e of readdirSync(d, { withFileTypes: true })) { const r = pre ? `${pre}/${e.name}` : e.name; if (e.isDirectory() && !['lib', 'ee', 'out', 'runs', 'views', '.probe', '.views'].includes(e.name)) walk(path.join(d, e.name), r); else if (/\.tsx$/.test(e.name) && !fixed.has(r)) earlier.push(r); } };
    const parts = catalog(root);
    const library = new Set(parts.map(c => path.basename(c.part)));
    walk(dir);
    for (const r of [...earlier])
        if (r.startsWith('parts/') && library.has(path.basename(r))) { fixed.add(r); earlier.splice(earlier.indexOf(r), 1); }
    void stem;
    return { kit, earlier, fixed: [...fixed], catalog: parts };
}

/**
 * One tool call of the model that needs this computer: use_part, check, measure, view, slice, finish, price_part.
 * `fixed`: the files the model may not write (the board, the bought parts). → { result, fixed?, pictures?, verdict? }:
 * `result` is what the model reads; finish's `verdict` (its coverage folded in) is the loop's to judge further.
 */
export async function mechanicalTool({ root = checkoutRoot(), dir, stem, name, args = {}, fixed = [], proposal = {}, printer = PRINTER, priceRequired = true, priceRows = null, service = null, accounts = async () => [], quote = null, fetchImpl = fetch, log = () => { } }) {
    const opts = { service };
    // A study whose inputs did not change since its last solve answers that solve again (a solve takes minutes and
    // tens of GB; finish runs every study, at every attempt).
    const solvedFile = path.join(RUNS(dir), 'studies.json');
    const run = async (full, coverage = null) => {
        const solved = new Map(await readJsonFile(solvedFile, []));
        const g = await gates({ root, dir, stem, printer, service, full, priceRequired, priceRows, solved, coverage });
        await writeJsonFile(solvedFile, [...solved]);
        return g;
    };
    if (name === 'use_part') {
        const from = path.resolve(root, String(args.part ?? ''));
        if (!LIBRARY.some(d => from.startsWith(path.join(root, d) + path.sep)) || !existsSync(from))
            throw Error(`${args.part} is no part of the library (catalog lists them)`);
        const to = path.join(dir, 'parts', path.basename(from));
        await mkdir(path.dirname(to), { recursive: true });
        await copyFile(from, to);
        return { result: { path: `parts/${path.basename(from)}`, text: await readFile(to, 'utf8') }, fixed: [...new Set([...fixed, `parts/${path.basename(from)}`])] };
    }
    if (name === 'check') {
        const last = await run(false);
        await writeJsonFile(path.join(RUNS(dir), 'gates.json'), last);
        log(`check: ${last.pass ? 'pass' : `${last.problems.length} problem(s)`}`);
        return { result: gateText(last) };
    }
    if (name === 'measure') {
        const abs = args.path ? inside(dir, args.path) : path.join(dir, `${stem}.3d.tsx`);
        const out = await runCommand(root, ['threed', 'observe', abs, '--folder', dir], opts);
        const o = parsed(out.stdout);
        return { result: o ? { bodies: (o.bodies ?? []).map(b => ({ id: b.id, name: b.name, box: b.box ?? b.bbox, volumeMm3: b.volume, massG: b.massG })) } : { error: lastLines(out.stderr, 6) } };
    }
    if (name === 'view') {
        const abs = args.path ? inside(dir, args.path) : path.join(dir, `${stem}.3d.tsx`);
        const views = shadedViews(await meshesOf(root, abs, dir, opts), { explode: Number(args.explode) || 0 });
        return { result: { views: views.map(v => `${v.name}: ${v.mmPerPixel} mm a pixel`) }, pictures: views.map(v => ({ name: v.name, png: v.png.toString('base64') })) };
    }
    if (name === 'slice') {
        const abs = inside(dir, args.path);
        const out = await runCommand(root, ['slicer', 'slice', abs, '--device', printer, '--out', path.join(dir, '.slice.gcode'), '--folder', dir], opts);
        await rm(path.join(dir, '.slice.gcode'), { force: true });
        const s = parsed(out.stdout);
        return { result: s ? { timeS: s.timeS, cycleMinutes: Math.ceil(s.timeS / 60), filamentG: s.filamentG, supportG: s.supportG, warnings: s.warnings } : { error: lastLines(out.stderr, 6) } };
    }
    if (name === 'finish') {
        const coverage = Array.isArray(args.coverage) ? args.coverage : [];
        const g = await run(true, coverage);
        const boardRecord = existsSync(path.join(dir, 'ee', 'result.json')) ? JSON.parse(await readFile(path.join(dir, 'ee', 'result.json'), 'utf8')) : null;
        const covered = [...coverageProblems(proposal, coverage, g.design), ...connectorProblems(boardRecord, coverage, g.design)];
        const verdict = covered.length ? 'fail' : g.verdict;
        const last = { ...g, coverage, coverageProblems: covered, problems: [...g.problems, ...covered], verdict, pass: verdict === 'pass' };
        await writeJsonFile(path.join(RUNS(dir), 'gates.json'), last);
        return { result: gateText(last), verdict };
    }
    if (name === 'price_part' && priceRows) {
        // A supplier's price for a part the book lacks, written as the job's row; never a number of the model's.
        const { supplierRow, addRow } = await import('./price-rows.mjs');
        const held = quote ? {} : { digikey: await accounts('digikey'), mouser: await accounts('mouser') };
        const row = await supplierRow({
            partNumber: String(args.part_number ?? ''), manufacturer: String(args.manufacturer ?? ''), mpn: String(args.mpn ?? ''), name: String(args.name ?? ''),
            massG: typeof args.mass_g === 'number' && args.mass_g >= 0 && args.mass_source ? args.mass_g : null, massSource: args.mass_source ? `listed: ${String(args.mass_source).slice(0, 300)}` : '',
            by: `program: the mechanical engineer's price_part (procurement/run.js quoteNeeds), for the engineering job`,
            accountsOf: s => (held[s] ?? []).map(a => ({ ...a, id: a.id ?? `${s}/${a.name}` })), fetchImpl, ...(quote ? { quote } : {}),
        });
        if (row.refused)
            return { result: { error: row.refused } };
        await addRow(priceRows, row);
        return { result: { written: row.part_number, price_breaks: row.price_breaks, supplier: row.supplier, mass_g: row.mass_g || 'none: the parcel cannot be priced without it' } };
    }
    return { result: { error: `no tool ${name}` } };
}

/** The gates' last answer as the loop ended it: the folder's, with what the review added and the loop's verdict. */
export async function finalGates(dir, result) {
    const g = await readJsonFile(path.join(RUNS(dir), 'gates.json'), {});
    return { ...g, problems: [...(g.problems ?? []), ...(result.problemsAdded ?? [])], verdict: result.verdict, pass: result.verdict === 'pass', ...(result.boardFindings ? { boardFindings: result.boardFindings } : {}) };
}

/** The design's pictures for the review (`views/*.png`). → { views } */
export async function mechanicalViews({ root = checkoutRoot(), dir, stem, service = null }) {
    return { views: await writeViews({ root, dir, stem, service }) };
}

/**
 * After the loop: only the design's own files stay, the record (`engineering.json`), and the body as a person sees it
 * (one GLB of the assembly and its pictures, which the creation's album shows). → the job step's answer.
 */
export async function mechanicalEnd({ root = checkoutRoot(), dir, stem, proposal, board, model = MECH_MODEL, result, service = null, log = () => { } }) {
    // Only the design's own files leave: a part the model tried and did not place is not the product's.
    if (result.verdict !== 'fail')
        await pruneUnplaced({ root, dir, stem, service }).then(r => r.length && log(`left out, placed nowhere: ${r.join(', ')}`), e => log(`the folder was not pruned: ${e.message}`));
    const record = engineeringRecord({ stem, proposal, board, printer: PRINTER, model, result: { ...result, gates: await finalGates(dir, result) } });
    if (record.verdict !== 'fail')
        await writeBodyModel({ root, dir, stem, service }).then(f => log(`the body's model and pictures: ${f.join(', ')}`), e => log(`the body's model was not written: ${e.message}`));
    await writeFile(path.join(dir, 'engineering.json'), `${JSON.stringify(record, null, 2)}\n`);
    // A gate whose tool is not installed has no verdict: the step is not_available, named by the tool and its install command.
    const missing = record.verdict === 'not_available' ? record.notAvailable.join('; ') : null;
    // The studies' stop rule ended the loop (./mech-agent.mjs studyRounds): the step's why names the study and its cause.
    return { ...(missing ? { state: 'not_available', why: missing } : result.stopped ? { why: result.stopped } : {}), verdict: missing ? null : record.verdict, design: `${stem}.3d.tsx`, record: 'engineering.json', usd: result.usd?.model ?? 0, boardFindings: result.boardFindings ?? null, summary: { verdicts: bodyVerdicts(record), assembly: record.verdicts.fit, review: record.review ? { open: record.review.open, rounds: record.review.rounds.length, last: record.review.rounds.at(-1) ?? null } : null, massG: record.massG?.total ?? null, printed: record.verdicts.print.map(p => ({ part: p.part, timeS: p.timeS, filamentG: p.filamentG })), problems: record.problems.slice(0, 20), price: record.price } };
}

/**
 * The body's gate's checks, each pass or fail from the record (`gates.body`, docs/maker.md § the job's verdict on the
 * record): the kernel's declared checks, the screws' access, the studies, the print, the price, the coverage and the
 * function review. A family the record does not hold is left out. The fit is the assembly's gate (`summary.assembly`).
 */
export function bodyVerdicts(record) {
    const v = record.verdicts ?? {}, out = {};
    if (v.design?.status && v.design.status !== 'not built')
        out.design = v.design.status === 'passed' ? 'pass' : 'fail';
    else if (v.design)
        out.design = 'fail';
    if (v.access?.length)
        out.access = v.access.every(a => a.status === 'passed' || a.status === 'no fastener') ? 'pass' : 'fail';
    if (v.strength?.studies?.length)
        out.strength = v.strength.studies.every(s => s.status === 'pass') ? 'pass' : 'fail';
    if (v.print?.length)
        out.print = v.print.every(p => !p.warnings?.length) ? 'pass' : 'fail';
    if (record.price)
        out.price = record.price.priced ? 'pass' : 'fail';
    if (Array.isArray(record.coverageProblems))
        out.coverage = record.coverageProblems.length ? 'fail' : 'pass';
    if (record.review)
        out.review = record.review.open?.length ? 'fail' : 'pass';
    return out;
}

/** The loop's host functions by name (./mech-agent.mjs calls them through its edge; ./engineering-host.mjs serves them). */
export const MECH_HOST = {
    'mechanical.board': mechanicalBoard,
    'mechanical.start': mechanicalStart,
    'mechanical.tool': mechanicalTool,
    'mechanical.views': mechanicalViews,
    'mechanical.end': mechanicalEnd,
};

// ── on this computer: `commandagi engineer` ─────────────────────────────────────────────────────────────────────

/** The person's accounts of a service: this host's secret store, then the environment. */
async function heldAccounts(userDir, env) {
    const { accountsHeld, secretsPath } = await import('./secrets.mjs');
    const all = await accountsHeld(secretsPath(userDir), env);
    return async service => all[service] ?? [];
}

const USAGE = 'commandagi engineer <proposal.json> --out <folder> [--stem S] [--board <file.pcb.tsx> --board-part <its price book part number>] [--printer <definition>] [--model M] [--cap USD] [--turns N] [--gates-only] [--views] [--record FILE]';

/**
 * `commandagi engineer <proposal.json> --out <folder>`: the model writes the design in the folder and every gate runs;
 * `--gates-only` runs the gates in full on the folder as it is (no model). Writes `engineering.json` beside the
 * design and prints its verdicts; exits 1 unless every gate passed.
 */
export async function engineerCli(argv, { root = checkoutRoot(), userDir, write, env = process.env }) {
    const flag = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
    const named = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
    if (!named || !flag('out'))
        throw Error(USAGE);
    const proposal = JSON.parse(await readFile(named, 'utf8'));
    const dir = path.resolve(flag('out'));
    const stem = flag('stem') ?? (String(proposal.title ?? 'Design').replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'Design');
    const printer = flag('printer') ?? PRINTER, model = flag('model') ?? MECH_MODEL;
    const board = flag('board') ? path.relative(dir, path.resolve(flag('board'))).split(path.sep).join('/') : null;
    const boardPart = { partNumber: flag('board-part'), name: flag('board-name') ?? `${stem} board` };
    const { createThreeDService } = await import('./threed.mjs');
    const token = randomBytes(24).toString('hex');
    const threeD = createThreeDService({ root, env, token });
    try {
        const service = await threeD.ensure();
        const say = line => process.stderr.write(`${line}\n`);
        if (argv.includes('--views')) {
            write({ views: await writeViews({ root, dir, stem, service }) });
            return;
        }
        const result = argv.includes('--gates-only')
            ? await (async () => { await mkdir(dir, { recursive: true }); const g = await gates({ root, dir, stem, printer, service, full: true }); return { verdict: g.verdict, pass: g.pass, gates: g, turns: 0, usd: { model: 0 }, record: [], openQuestions: [] }; })()
            : await engineer({ root, dir, stem, proposal, board, boardPart, accounts: await heldAccounts(userDir, env), service, printer, model, cap: Number(flag('cap') ?? 25), maxTurns: Number(flag('turns') ?? 80), log: say }).then(async r => ({ ...r, gates: await finalGates(dir, r) }));
        const rec = engineeringRecord({ stem, proposal, board, printer, model: argv.includes('--gates-only') ? null : model, result });
        await writeFile(path.join(dir, 'engineering.json'), `${JSON.stringify(rec, null, 2)}\n`);
        if (flag('record'))
            await writeFile(path.resolve(flag('record')), `${JSON.stringify(result.record, null, 1)}\n`);
        write({ design: path.join(dir, `${stem}.3d.tsx`), record: path.join(dir, 'engineering.json'), verdict: rec.verdict, pass: rec.pass, problems: rec.problems, ...(rec.notAvailable.length ? { notAvailable: rec.notAvailable } : {}), price: rec.price?.priced ? { usd: rec.price.amountCents / 100, confidence: rec.price.confidence, leadDays: rec.price.leadDays } : rec.price, massG: rec.massG?.total, turns: rec.turns, usd: rec.usd });
        // As `commandagi check`: 0 pass, 1 fail, 2 neither (a gate's tool is not on this computer).
        process.exitCode = rec.verdict === 'pass' ? 0 : rec.verdict === 'fail' ? 1 : 2;
    }
    finally {
        threeD.close();
    }
}

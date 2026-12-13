/**
 * Flow (CFD) credibility checks: whether a solver's answer may be used (docs/engineering.md § flow; the research in
 * docs/research/manufacturability.md § CFD). Pure: it reads the solver's own logs and numbers, never runs anything.
 *
 * The solver's "converged" message is recorded and never decides. A study passes when its mesh is sound, its residuals
 * fell by the stated orders, its criterion quantities stopped moving, mass balances, the wall treatment matches the
 * first cells (y+), and the quantity does not depend on the mesh (the grid convergence index over three levels).
 *
 * Findings have the shape of every check (packages/domain/world/dfm.js):
 *   { check, status: 'pass' | 'fail' | 'unknown', value, limit, unit, where, message }
 */

import { verdictOf } from './dfm.js';

const r4 = x => (Number.isFinite(x) ? Number(x.toPrecision(4)) : x);
const finding = (check, status, value, limit, unit, where, message) => ({ check, status, value: value ?? null, limit: limit ?? null, unit, where: where ?? [], message });

/**
 * An OpenFOAM solver log → { iterations, residuals: { <field>: [initial residual per iteration] }, converged: the
 * iteration the solver said it converged at, or null }. Only the first solve of a field in an iteration counts (a
 * corrector's second solve starts from a smaller residual).
 */
export function parseSolverLog(text) {
    const residuals = {};
    let iteration = 0, seen = new Set(), converged = null;
    for (const line of String(text).split('\n')) {
        const time = /^Time = ([\d.eE+-]+)\s*$/.exec(line.trim());
        if (time) {
            iteration++;
            seen = new Set();
            continue;
        }
        const m = /Solving for (\w+), Initial residual = ([\d.eE+-]+)/.exec(line);
        if (m && iteration > 0 && !seen.has(m[1])) {
            seen.add(m[1]);
            (residuals[m[1]] ??= []).push(Number(m[2]));
            continue;
        }
        const c = /solution converged in (\d+) iterations/.exec(line);
        if (c)
            converged = Number(c[1]);
    }
    return { iterations: iteration, residuals, converged };
}

/** `checkMesh` output → { ok, failed, cells }: "Mesh OK." or "Failed N mesh checks.". */
export function parseCheckMesh(text) {
    const s = String(text);
    const failed = /Failed (\d+) mesh checks?/.exec(s);
    const cells = /^\s*cells:\s+(\d+)/m.exec(s);
    return { ok: /Mesh OK\./.test(s) && !failed, failed: failed ? Number(failed[1]) : 0, cells: cells ? Number(cells[1]) : null };
}

/** `postProcess -func 'flowRatePatch(name=<patch>)'` output → { <patch>: Σ phi } (the last value written). */
export function parseFlowRates(text) {
    const out = {};
    for (const [, patch, v] of String(text).matchAll(/sum\(([\w.-]+)\) of phi = ([\d.eE+-]+)/g))
        out[patch] = Number(v);
    return out;
}

/** `yPlus` function object output → { <patch>: { min, max, mean } } (the last value written per patch). */
export function parseYPlus(text) {
    const out = {};
    for (const [, patch, min, max, mean] of String(text).matchAll(/patch (\S+) y\+ : min = ([\d.eE+-]+), max = ([\d.eE+-]+), average = ([\d.eE+-]+)/g))
        out[patch] = { min: Number(min), max: Number(max), mean: Number(mean) };
    return out;
}

// ── the checks ────────────────────────────────────────────────────────────────────────────────────────────────────

export function meshCheck(mesh) {
    if (!mesh)
        return finding('flow.mesh', 'unknown', null, 0, 'failed checks', [], 'no checkMesh output');
    return finding('flow.mesh', mesh.ok ? 'pass' : 'fail', mesh.failed, 0, 'failed checks', [], mesh.ok ? `checkMesh: Mesh OK (${mesh.cells} cells)` : `checkMesh failed ${mesh.failed} check(s)`);
}

/**
 * Each field's initial residual fell by at least `orders` from its first to its last iteration. The solver's own
 * "converged" (its residualControl) is reported beside, and never passes the check.
 */
export function residualCheck(solver, orders = 3, only) {
    // `only`: the fields that carry the answer. A wedge's out-of-plane velocity is zero, and its residual, scaled by a
    // zero norm, is noise forever (measured on the pipe benchmark: Uz stays near 2e-3 for 20,000 iterations).
    const fields = Object.entries(solver?.residuals ?? {}).filter(([f, s]) => s.length && (!only || only.includes(f)));
    if (!fields.length)
        return finding('flow.residuals', 'unknown', null, orders, 'orders', [], 'no residuals in the solver log');
    const drops = fields.map(([f, s]) => ({ field: f, orders: Math.log10(Math.max(...s.slice(0, 3)) / Math.max(s[s.length - 1], 1e-300)) }));
    const worst = drops.reduce((a, b) => (b.orders < a.orders ? b : a));
    const ok = worst.orders >= orders;
    const said = solver.converged !== null ? `; the solver said "converged" at iteration ${solver.converged}` : '';
    return finding('flow.residuals', ok ? 'pass' : 'fail', r4(worst.orders), orders, 'orders', drops.filter(d => d.orders < orders).map(d => ({ field: d.field, orders: r4(d.orders) })),
        ok ? `every residual fell at least ${orders} orders (least: ${worst.field}, ${r4(worst.orders)})${said}` : `${worst.field} fell only ${r4(worst.orders)} orders of ${orders}${said}`);
}

/** A criterion quantity's last `window` values move less than `tolerance` (relative) — the answer stopped changing. */
export function steadinessCheck(name, series, { window = 50, tolerance = 1e-3 } = {}) {
    if (!Array.isArray(series) || series.length < window)
        return finding(`flow.steady.${name}`, 'unknown', null, tolerance, 'relative', [], `fewer than ${window} values of ${name}`);
    const tail = series.slice(-window), last = tail[tail.length - 1];
    const spread = (Math.max(...tail) - Math.min(...tail)) / Math.max(Math.abs(last), 1e-300);
    return finding(`flow.steady.${name}`, spread <= tolerance ? 'pass' : 'fail', r4(spread), tolerance, 'relative', [], `${name} moved ${r4(spread * 100)}% over the last ${window} iterations`);
}

/** |Σ in + Σ out| / |Σ in| under `limit` (OpenFOAM's phi is negative into the domain). */
export function massBalanceCheck(flows, inlets, outlets, limit = 1e-3) {
    const sum = names => names.reduce((s, n) => s + (flows?.[n] ?? NaN), 0);
    const qin = sum(inlets), qout = sum(outlets);
    if (!Number.isFinite(qin) || !Number.isFinite(qout) || qin === 0)
        return finding('flow.mass', 'unknown', null, limit, 'relative', [], 'no flow rate on an inlet or an outlet');
    const imbalance = Math.abs(qin + qout) / Math.abs(qin);
    return finding('flow.mass', imbalance <= limit ? 'pass' : 'fail', r4(imbalance), limit, 'relative', [], `inflow ${r4(Math.abs(qin))}, outflow ${r4(Math.abs(qout))} m³/s: imbalance ${r4(imbalance * 100)}%`);
}

/**
 * The first cells' y+ suits the wall model: `resolved` (a low-Re model, the viscous sublayer resolved) wants y+ ≲ 5
 * (about 1 is best); `wall-functions` wants 30–300. Between 5 and 30 is the buffer layer, where neither model holds.
 */
export function yPlusCheck(yPlus, wallModel, patches = Object.keys(yPlus ?? {})) {
    if (wallModel === 'laminar')
        return finding('flow.y-plus', 'pass', null, null, 'y+', [], 'laminar: no wall model to match');
    const rows = patches.map(p => ({ patch: p, ...yPlus?.[p] })).filter(r => Number.isFinite(r.mean));
    if (!rows.length)
        return finding('flow.y-plus', 'unknown', null, null, 'y+', [], 'no y+ on the walls');
    const band = wallModel === 'wall-functions' ? [30, 300] : wallModel === 'resolved' ? [0, 5] : null;
    if (!band)
        return finding('flow.y-plus', 'unknown', null, null, 'y+', [], `unknown wall model "${wallModel}" (resolved | wall-functions | laminar)`);
    const bad = rows.filter(r => r.mean < band[0] || r.mean > band[1]);
    return finding('flow.y-plus', bad.length ? 'fail' : 'pass', r4(Math.max(...rows.map(r => r.mean))), band, 'y+', bad.map(r => ({ patch: r.patch, mean: r4(r.mean), min: r4(r.min), max: r4(r.max) })),
        bad.length ? `the mean y+ on ${bad.map(r => `${r.patch} (${r4(r.mean)})`).join(', ')} is outside ${band[0]}–${band[1]}, the band of ${wallModel}${bad.some(r => r.mean > 5 && r.mean < 30) ? ': the buffer layer, where neither wall model holds' : ''}` : `y+ suits ${wallModel} on every wall`);
}

/**
 * The grid convergence index (Celik et al., ASME J. Fluids Eng. 130, 2008) of a quantity on three meshes, finest
 * first: `values` [f1, f2, f3], `cells` [N1, N2, N3] (or `ratios` [r21, r32]), `dims` 2 or 3. → { order, extrapolated,
 * gciFine, oscillatory } or { reason } when no index exists (oscillation, no convergence).
 */
export function gci(values, { cells, ratios, dims = 3, safety = 1.25 } = {}) {
    const [f1, f2, f3] = values;
    const [r21, r32] = ratios ?? [(cells[0] / cells[1]) ** (1 / dims), (cells[1] / cells[2]) ** (1 / dims)];
    const e21 = f2 - f1, e32 = f3 - f2;
    if (e21 === 0 && e32 === 0)
        return { order: Infinity, extrapolated: f1, gciFine: 0, oscillatory: false };
    if (e21 === 0 || e32 === 0)
        return { reason: 'two levels gave the same value: the order is not defined' };
    const s = Math.sign(e32 / e21), oscillatory = s < 0;
    // Fixed-point iteration for the observed order p (Celik's eq. 3), with q(p) for unequal ratios.
    let p = Math.abs(Math.log(Math.abs(e32 / e21))) / Math.log(r21);
    for (let i = 0; i < 100; i++) {
        const q = Math.log((r21 ** p - s) / (r32 ** p - s));
        const next = Math.abs(Math.log(Math.abs(e32 / e21)) + q) / Math.log(r21);
        if (!Number.isFinite(next))
            break;
        if (Math.abs(next - p) < 1e-10) {
            p = next;
            break;
        }
        p = next;
    }
    if (Math.abs(e21) > Math.abs(e32))
        return { reason: `the differences grow with refinement (${r4(e32)} then ${r4(e21)}): the quantity does not converge on these meshes`, oscillatory };
    const extrapolated = (r21 ** p * f1 - f2) / (r21 ** p - 1);
    const ea21 = Math.abs((f1 - f2) / f1);
    const gciFine = safety * ea21 / (r21 ** p - 1);
    return { order: p, extrapolated, gciFine, oscillatory };
}

/** The GCI of one criterion quantity as a check: under `limit` (relative) on the finest mesh. */
export function gciCheck(name, values, options, limit = 0.05) {
    if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite))
        return finding(`flow.gci.${name}`, 'unknown', null, limit, 'relative', [], `${name} needs three mesh levels`);
    const g = gci(values, options);
    if (g.reason)
        return finding(`flow.gci.${name}`, 'fail', null, limit, 'relative', [], `${name}: ${g.reason}`);
    const ok = g.gciFine <= limit && !g.oscillatory;
    return finding(`flow.gci.${name}`, ok ? 'pass' : 'fail', r4(g.gciFine), limit, 'relative', [{ order: r4(g.order), extrapolated: r4(g.extrapolated) }],
        `${name}: GCI ${r4(g.gciFine * 100)}% on the finest mesh (observed order ${r4(g.order)}, extrapolated ${r4(g.extrapolated)})${g.oscillatory ? ', oscillating' : ''}`);
}

/**
 * The checks of a study's levels, finest first. `levels`: [{ mesh, solver, flows, yPlus, quantities: { <name>: value },
 * history?: { <name>: [values] } }]; `study`: { inlets, outlets, wallModel, walls?, residualOrders?, residualFields?,
 * massLimit?, gciLimit?, dims? }. Every level's mesh, residuals, mass and y+ are checked; the quantities by GCI.
 */
export function flowChecks(levels, study) {
    const findings = [];
    levels.forEach((l, i) => {
        const tag = f => ({ ...f, check: levels.length > 1 ? `${f.check}@${i + 1}` : f.check });
        findings.push(tag(meshCheck(l.mesh)));
        findings.push(tag(residualCheck(l.solver, study.residualOrders ?? 3, study.residualFields)));
        findings.push(tag(massBalanceCheck(l.flows, study.inlets, study.outlets, study.massLimit ?? 1e-3)));
        findings.push(tag(yPlusCheck(l.yPlus, study.wallModel, study.walls)));
        for (const [name, series] of Object.entries(l.history ?? {}))
            findings.push(tag(steadinessCheck(name, series)));
    });
    if (levels.length === 3)
        for (const name of Object.keys(levels[0].quantities ?? {}))
            findings.push(gciCheck(name, levels.map(l => l.quantities?.[name]), { cells: levels.map(l => l.mesh?.cells), dims: study.dims ?? 3 }, study.gciLimit ?? 0.05));
    else
        findings.push(finding('flow.gci', 'unknown', null, null, 'relative', [], `mesh independence needs three levels (${levels.length} run)`));
    return { process: 'flow', part: study.part ?? null, findings, verdict: verdictOf(findings) };
}

// ── a flow study (docs/formats.md § studies: a flow study) ──────────────────────────────────────────────────────────

/** The units a flow study is in: metres, kilograms, seconds (its face picks are the part's, in millimetres). */
export const FLOW_UNITS = 'm-kg-s';
/** What a flow study's criterion may read: the kinematic pressure drop, inlet to outlet (p/ρ, m²/s²). */
export const FLOW_QUANTITIES = Object.freeze(['pressureDrop']);
/** What the runner takes when the study does not say; each is reported as assumed. */
export const ASSUMED_FLOW = Object.freeze({ levels: Object.freeze([1, 2, 4]), iterations: 3000, wallModel: 'wall-functions' });
const WALL_MODELS = ['wall-functions', 'resolved'];

const finiteNumber = x => typeof x === 'number' && Number.isFinite(x);
const pickOk = p => !!p && typeof p === 'object' && p.kind === 'face' && !!(p.select || p.signature);
/** The patch the walls are: every face no inlet or outlet picks. */
export const WALLS = 'walls';
/** An inlet's or an outlet's id names its patch (an OpenFOAM patch and a file's name). */
export const PATCH_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** The mesh levels of a flow study → { cells, levels, iterations, wallModel, assumed }. Throws what it cannot read. */
export function flowMesh(study) {
    const m = study.flowMesh ?? {};
    if (!Array.isArray(m.cells) || m.cells.length !== 3 || !m.cells.every(n => Number.isInteger(n) && n > 0))
        throw Error('the study needs <flowMesh cells={[nx, ny, nz]}>: the background block\'s cells at the coarsest level, whole numbers above 0');
    const assumed = [];
    const levels = m.levels ?? (assumed.push(`levels ${ASSUMED_FLOW.levels.join(', ')}`), ASSUMED_FLOW.levels);
    if (!Array.isArray(levels) || !levels.length || !levels.every(n => Number.isInteger(n) && n > 0) || levels.some((n, i) => i && n <= levels[i - 1]))
        throw Error('<flowMesh levels> is a list of increasing whole multipliers of the cells, such as [1, 2, 4]');
    const iterations = m.iterations ?? (assumed.push(`${ASSUMED_FLOW.iterations} iterations at most`), ASSUMED_FLOW.iterations);
    if (!Number.isInteger(iterations) || iterations < 1)
        throw Error('<flowMesh iterations> is a whole number above 0');
    const wallModel = m.wallModel ?? (assumed.push(`wall model ${ASSUMED_FLOW.wallModel}`), ASSUMED_FLOW.wallModel);
    if (!WALL_MODELS.includes(wallModel))
        throw Error(`<flowMesh wallModel> is ${WALL_MODELS.join(' or ')}, not ${JSON.stringify(wallModel)}`);
    return { cells: m.cells, levels, iterations, wallModel, assumed };
}

/** What a flow study lacks before it can run, without solving it: one check record each (as studies.js `studyProblems`). */
export function flowStudyProblems(study) {
    const out = [];
    const add = (id, ok, detail) => out.push({ id, status: ok ? 'pass' : 'fail', detail });
    add('units', (study.units ?? FLOW_UNITS) === FLOW_UNITS, study.units === undefined ? `the study names no units; the runner reads ${FLOW_UNITS}` : `units ${study.units}${study.units === FLOW_UNITS ? '' : `: a flow study is in ${FLOW_UNITS}`}`);
    add('part', typeof study.part === 'string' && /\.3d\.(tsx|jsx|py|rs)$/i.test(study.part), `part ${study.part || '(none)'}${/\.3d\./i.test(study.part ?? '') ? '' : ': a study names a 3D document (<name>.3d.tsx)'}`);
    const nu = study.fluid?.nu;
    add('fluid', finiteNumber(nu) && nu > 0, finiteNumber(nu) && nu > 0 ? `ν ${nu} m²/s${study.fluid?.body ? `, body ${study.fluid.body}` : ''}` : 'the study needs <fluid nu={…}>: the kinematic viscosity, m²/s (water at 20 °C: 1.0e-6)');
    const inlets = study.inlets ?? [], outlets = study.outlets ?? [];
    const seen = new Set();
    /** Why an inlet's or an outlet's id cannot name its patch, or null. */
    const badId = (id, what) => {
        if (typeof id !== 'string' || !PATCH_ID.test(id))
            return `${what} ${JSON.stringify(id)}: an id is letters, digits, _ and -, starting with a letter`;
        if (id === WALLS)
            return `${what} "${WALLS}": that is the walls' patch, name it otherwise`;
        if (seen.has(id))
            return `${what} ${id}: another inlet or outlet has this id`;
        seen.add(id);
        return null;
    };
    const inletWhy = inlets.map(i => badId(i.id, 'inlet') ?? (!pickOk(i.faces) ? `inlet ${i.id} needs faces: a face pick` : !(finiteNumber(i.velocity) && i.velocity > 0) ? `inlet ${i.id}: velocity is m/s, above 0` : null)).filter(Boolean);
    add('inlets', inlets.length > 0 && !inletWhy.length, !inlets.length ? 'no <inlet>: where the fluid enters (an id, a face pick and a velocity)' : inletWhy.length ? inletWhy.join('; ') : inlets.map(i => `${i.id} at ${i.velocity} m/s`).join(', '));
    const outletWhy = outlets.map(o => badId(o.id, 'outlet') ?? (!pickOk(o.faces) ? `outlet ${o.id} needs faces: a face pick` : null)).filter(Boolean);
    add('outlets', outlets.length > 0 && !outletWhy.length, !outlets.length ? 'no <outlet>: where the fluid leaves (an id and a face pick)' : outletWhy.length ? outletWhy.join('; ') : `${outlets.map(o => o.id).join(', ')} at pressure 0`);
    try {
        const m = flowMesh(study);
        add('mesh', true, `${m.levels.length} levels of ${m.cells.join(' × ')} cells × ${m.levels.join(', ')}${m.assumed.length ? `; assumed: ${m.assumed.join('; ')}` : ''}`);
        if (m.levels.length !== 3)
            add('convergence', false, `${m.levels.length} level(s): mesh independence needs three`);
    }
    catch (e) {
        add('mesh', false, e.message);
    }
    const criteria = study.criteria ?? [];
    add('criteria', criteria.length > 0, criteria.length ? criteria.map(c => `${c.id}: ${c.quantity} ≤ ${c.limit}`).join('; ') : 'no <criterion>: a study without one never passes');
    for (const c of criteria) {
        if (!FLOW_QUANTITIES.includes(c.quantity))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: quantity is ${FLOW_QUANTITIES.join(' or ')}, not ${c.quantity}`);
        if (!finiteNumber(c.limit))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: limit is a number (m²/s²)`);
    }
    return out;
}

/**
 * The case the flow kernel runs (its `solve` op, local-host/flow.mjs `ductStudy`) from a study and the surfaces the 3D
 * kernel made of its part (its `surfaces` op: patches, bounds, a point inside and each inlet's inward direction, in
 * metres). Each patch's STL is the file `<name>.stl`. An inlet's velocity points into the body, along its inward
 * normal. → { part, patches: [{ name, role, stl, velocity? }], nu, bounds, inside, cells, levels, iterations, wallModel }
 */
export function flowCaseOf(study, surfaces) {
    const m = flowMesh(study);
    const speed = Object.fromEntries((study.inlets ?? []).map(i => [i.id, i.velocity]));
    const patches = surfaces.patches.map(p => {
        if (p.role !== 'inlet')
            return { name: p.name, role: p.role, stl: `${p.name}.stl` };
        const d = surfaces.directions?.[p.name];
        if (!Array.isArray(d) || !finiteNumber(speed[p.name]))
            throw Error(`the surfaces name an inlet ${p.name} the study has no velocity or direction for`);
        return { name: p.name, role: 'inlet', stl: `${p.name}.stl`, velocity: d.map(x => +(x * speed[p.name]).toPrecision(12)) };
    });
    return { part: study.part, patches, nu: study.fluid.nu, bounds: surfaces.bounds, inside: surfaces.inside, cells: m.cells, levels: m.levels, iterations: m.iterations, wallModel: m.wallModel };
}

/**
 * A flow case's patches as the kernel's request checks them: one or more inlets, each with a velocity [vx, vy, vz]
 * (m/s), one or more outlets, and the walls, each name once. → null, or why not.
 */
export function flowPatchesProblem(patches) {
    if (!Array.isArray(patches) || !patches.length)
        return 'patches is a list of { name, role: inlet | outlet | wall, velocity? }';
    const names = new Set();
    for (const p of patches) {
        if (!p || typeof p.name !== 'string' || !PATCH_ID.test(p.name))
            return `a patch's name is letters, digits, _ and -, starting with a letter: ${JSON.stringify(p?.name)}`;
        if (names.has(p.name))
            return `two patches are named ${p.name}`;
        names.add(p.name);
        if (!['inlet', 'outlet', 'wall'].includes(p.role))
            return `patch ${p.name}: role is inlet, outlet or wall, not ${JSON.stringify(p.role)}`;
        if (p.role === 'inlet' && !(Array.isArray(p.velocity) && p.velocity.length === 3 && p.velocity.every(finiteNumber)))
            return `inlet ${p.name}: velocity is [vx, vy, vz] in m/s`;
    }
    for (const role of ['inlet', 'outlet', 'wall'])
        if (!patches.some(p => p.role === role))
            return `a flow case needs at least one ${role} patch`;
    return null;
}

/**
 * The verdict of a flow study's run: the kernel's credibility checks as check records, and each criterion read on the
 * finest level. Pass only when every check passed and every criterion holds (studies.js `studyVerdict`'s rule).
 * `answer`: ductStudy's { levels (finest first), checks }.
 */
export function flowVerdict(study, answer, { assumed = [] } = {}) {
    const checks = answer.checks.findings.map(f => ({ id: f.check, status: f.status, detail: f.message, ...(f.value !== null ? { value: f.value } : {}), ...(f.limit !== null ? { limit: f.limit } : {}) }));
    if (assumed.length)
        checks.push({ id: 'assumed', status: 'pass', detail: `assumed: ${assumed.join('; ')}` });
    const finest = answer.levels[0];
    const criteria = (study.criteria ?? []).map(c => {
        const value = finest?.[c.quantity];
        const status = !finiteNumber(value) || !finiteNumber(c.limit) ? 'unknown' : value <= c.limit ? 'pass' : 'fail';
        return { id: c.id, quantity: c.quantity, status, ...(finiteNumber(value) ? { value: r4(value) } : {}), limit: c.limit, values: answer.levels.map(l => l[c.quantity] ?? null).reverse(), detail: finiteNumber(value) ? `${c.quantity} ${r4(value)} m²/s² on the finest level (${finest.cells} cells), limit ${c.limit}` : `${c.quantity} was not read` };
    });
    const all = [...checks, ...criteria];
    const status = all.some(c => c.status === 'fail') ? 'fail' : all.some(c => c.status === 'unknown') || !criteria.length ? 'unknown' : 'pass';
    return { status, checks, criteria };
}

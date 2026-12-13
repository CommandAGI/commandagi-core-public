/**
 * Studies (docs/formats.md § studies, docs/engineering.md § studies): what a study's sweep needs that is not one
 * solve. The `fea` kernel answers one load case at one mesh level, with that level's checks
 * (deployments/workloads/kernels/fea/fea.py). This file plans the levels, reads the material from the
 * materials table, and judges the sweep: convergence (observed order, Richardson extrapolation, GCI), singularities,
 * each criterion and the verdict. Pure: no files, no network.
 *
 * A check is a record { id, status: 'pass' | 'fail' | 'unknown', detail, value?, limit?, where? }: the one shape every
 * kind of study writes in `runs/<run>/evidence/checks.json` (docs/formats.md § studies: the contract). "unknown" is a
 * result: a check that could not run never passes. A study passes only when every check passed and every criterion
 * holds on the finest level.
 */
import { materialsAlong } from './materials.js';
import { flowStudyProblems } from './flow.js';
import { placement, robotState, stepRobot, substepsFor } from './sim-robots.js';
import { effectiveCalibration } from './calibration.js';
import { ARM_DESIGN, armDesignProblems } from './arm-design.js';
import { STRATEGY_SEARCH, strategySearchProblems } from './strategy-search.js';

export const STUDY_UNITS = 'mm-N-MPa-t';
/** GCI above this fails convergence (Roache's three-grid index, safety factor 1.25 or 3). */
export const GCI_LIMIT = 0.05;
/** The order quadratic tetrahedra converge at in stress (displacement converges faster): what an observed order is held to. */
export const FORMAL_ORDER = 2;
/** A peak that grows more than this per refinement, at a fixture edge, a load edge or a re-entrant edge, is singular. */
export const SINGULAR_GROWTH = 0.05;
/** The mesh levels a study gets when it names its size and nothing else: quadratic tetrahedra, three levels. */
export const ASSUMED_MESH = Object.freeze({ order: 2, refine: Object.freeze([1, 0.7, 0.5]) });
export const CHECK_STATUSES = Object.freeze(['pass', 'fail', 'unknown']);

const finite = x => typeof x === 'number' && Number.isFinite(x);

/** A check record (the contract's shape). */
export function checkRecord(id, status, detail, extra = {}) {
    if (!CHECK_STATUSES.includes(status))
        throw Error(`a check's status is pass, fail or unknown, not ${status}`);
    return { id, status, detail, ...extra };
}

/**
 * The mesh levels of a structural study → { levels: [{ level, size, order }], assumed: [what the study did not say] }.
 * Throws when the study names no size: the size is the part's, and nothing guesses it.
 */
export function studyLevels(study) {
    const mesh = study.mesh ?? {};
    if (!finite(mesh.size) || mesh.size <= 0)
        throw Error('the study needs <mesh size={…}> (mm): the element size of its coarsest level');
    const assumed = [];
    const order = mesh.order ?? (assumed.push('order 2 (quadratic tetrahedra)'), ASSUMED_MESH.order);
    const refine = mesh.refine ?? (assumed.push('three levels, refine [1, 0.7, 0.5]'), ASSUMED_MESH.refine);
    if (![1, 2].includes(order))
        throw Error(`<mesh order> is 1 or 2, not ${order}`);
    if (!Array.isArray(refine) || !refine.length || !refine.every(r => finite(r) && r > 0) || refine.some((r, i) => i && r >= refine[i - 1]))
        throw Error('<mesh refine> is a list of decreasing factors of size, such as [1, 0.7, 0.5]');
    return { levels: refine.map((r, i) => ({ level: i + 1, size: +(mesh.size * r).toPrecision(6), order })), assumed };
}

/**
 * The material of a study from the materials tables along its folder's search path (`tables`: [{ address, text }],
 * nearest first, as a mass reads them: ./materials.js `materialsAlong`): the nearest row with the grade's id. E and
 * yield in MPa, density in t/mm³, with the row's source and table. ν is the row's `poissons_ratio`, or the study's
 * `poisson` when it states one: a stated ν wins, and one that differs from the row's is reported in `poissonDisagrees`
 * and in `source`, never silently. Neither → throws, and the study or the table must say it.
 */
export function studyMaterial(material, tables) {
    if (!material?.grade)
        throw Error('the study needs <material grade="…"> (a row of a materials table)');
    const rows = materialsAlong(tables);
    const row = rows.find(r => r.id === material.grade);
    if (!row)
        throw Error(`no row "${material.grade}" in the materials tables (${tables.map(t => t.address).join(', ') || 'none found'}): one of ${[...new Set(rows.map(r => r.id))].slice(0, 40).join(', ')}`);
    if (!finite(row.youngsModulusGPa))
        throw Error(`${row.table}: ${material.grade} has no Young's modulus`);
    const stated = material.poisson ?? undefined, table = row.poissonsRatio;
    if (stated !== undefined && !(finite(stated) && stated >= 0 && stated < 0.5))
        throw Error(`<material poisson> is ν, from 0 to below 0.5, not ${JSON.stringify(stated)}`);
    if (stated === undefined && !finite(table))
        throw Error(`${row.table}: ${material.grade} has no Poisson's ratio: write <material grade="${material.grade}" poisson={…} /> with the value you rely on (0 ≤ ν < 0.5), or add the row's poissons_ratio with its source`);
    const disagrees = stated !== undefined && finite(table) && stated !== table;
    const nuSource = stated === undefined ? `Poisson's ratio ${table} from the table`
        : disagrees ? `Poisson's ratio ${stated} from the study, which disagrees with the table's ${table}`
            : `Poisson's ratio ${stated} from the study${finite(table) ? ', as the table says' : ''}`;
    return {
        grade: material.grade,
        E: row.youngsModulusGPa * 1000,
        nu: stated ?? table,
        nuFrom: stated === undefined ? 'table' : 'study',
        ...(disagrees ? { poissonDisagrees: { study: stated, table, row: row.table } } : {}),
        ...(finite(row.yieldStrengthMPa) ? { yield: row.yieldStrengthMPa } : {}),
        ...(finite(row.tensileStrengthMPa) ? { tensile: row.tensileStrengthMPa } : {}),
        density: row.densityGCm3 * 1e-9,
        source: `${row.source} (${row.table}); ${nuSource}`,
    };
}

/**
 * A criterion's limit: a number, or an expression of the material's `yield`, `tensile` and `E` with + − * / and
 * brackets ("yield / 2"). Throws on anything else, and when the material lacks a name it uses.
 */
export function limitValue(limit, material) {
    if (finite(limit))
        return limit;
    if (typeof limit !== 'string' || !limit.trim())
        throw Error(`a limit is a number or an expression such as "yield / 2", not ${JSON.stringify(limit)}`);
    const tokens = limit.match(/\s*([A-Za-z_]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?|[-+*/()])\s*/gy);
    if (!tokens || tokens.join('').length !== limit.length)
        throw Error(`"${limit}" is not a limit: numbers, yield, tensile, E, + − * / and brackets`);
    const t = tokens.map(s => s.trim());
    let i = 0;
    const peek = () => t[i], take = () => t[i++];
    const atom = () => {
        const x = take();
        if (x === '(') { const v = sum(); if (take() !== ')') throw Error(`"${limit}": a bracket is not closed`); return v; }
        if (x === '-') return -atom();
        if (/^\d/.test(x ?? '')) return Number(x);
        if (['yield', 'tensile', 'E'].includes(x)) {
            if (!finite(material?.[x])) throw Error(`the limit "${limit}" reads ${x}, which the material ${material?.grade ?? ''} does not have`);
            return material[x];
        }
        throw Error(`"${limit}": ${x === undefined ? 'it ends too early' : `"${x}" is not read`}`);
    };
    const prod = () => { let v = atom(); while (peek() === '*' || peek() === '/') v = take() === '*' ? v * atom() : v / atom(); return v; };
    const sum = () => { let v = prod(); while (peek() === '+' || peek() === '-') v = take() === '+' ? v + prod() : v - prod(); return v; };
    const v = sum();
    if (i !== t.length || !finite(v))
        throw Error(`"${limit}" is not a limit`);
    return v;
}

/**
 * Convergence of one quantity over three levels, coarse to fine (Celik et al. 2008, ASME J. Fluids Eng., the
 * procedure for three grids with non-constant ratios). `values`: the quantity per level; `cells`: the element count
 * per level (the refinement ratio of an unstructured mesh is (N_fine / N_coarse)^(1/3)).
 * → { status, order?, extrapolated?, gci?, ratios, detail }.
 */
export function convergence(values, cells) {
    const solved = values.map((v, i) => [v, cells[i]]).filter(([v, n]) => finite(v) && finite(n) && n > 0);
    if (values.length >= 3 && solved.length === 2)
        return twoLevels(solved);
    if (solved.length < 3 || values.length < 3)
        return { status: 'unknown', detail: 'three solved levels are needed' };
    if (solved.length < values.length)
        ({ values, cells } = { values: solved.map(s => s[0]), cells: solved.map(s => s[1]) });
    const [f3, f2, f1] = values.slice(-3), [n3, n2, n1] = cells.slice(-3);
    const r21 = Math.cbrt(n1 / n2), r32 = Math.cbrt(n2 / n3), ratios = [r32, r21];
    const e21 = f2 - f1, e32 = f3 - f2, scale = Math.max(Math.abs(f1), 1e-30);
    if (Math.abs(e21) / scale < 1e-9 && Math.abs(e32) / scale < 1e-9)
        return { status: 'pass', order: null, extrapolated: f1, gci: 0, ratios, detail: 'the quantity does not change with the mesh' };
    if (r21 <= 1.05 || r32 <= 1.05)
        return { status: 'unknown', ratios, detail: `the levels are too alike to judge (refinement ratios ${r32.toFixed(3)}, ${r21.toFixed(3)}; above 1.05 is needed)` };
    // No observed order when the quantity oscillates, or when it moves more on the finer step (it diverges, or its
    // changes are below the solution's noise). Then the uncertainty is half the range of the three values, with
    // Roache's safety factor for an unconfirmed order (3): a diverging peak fails on it, noise passes.
    if (e21 === 0 || e32 === 0 || Math.sign(e32 / e21) < 0 || Math.abs(e21) > Math.abs(e32)) {
        const lo = Math.min(f1, f2, f3), hi = Math.max(f1, f2, f3), gci = 3 * (hi - lo) / 2 / scale;
        const status = gci <= GCI_LIMIT ? 'pass' : 'fail';
        const how = Math.sign(e32 / e21) < 0 ? 'oscillates with the mesh' : 'moves more on the finer step';
        return { status, order: null, extrapolated: null, gci, ratios, detail: `the quantity ${how} (${values.slice(-3).map(v => v.toPrecision(5)).join(' → ')}), so it has no observed order; uncertainty 3 × half its range = ${(gci * 100).toFixed(2)}%${status === 'fail' ? ` (over ${GCI_LIMIT * 100}%: it does not converge)` : ''}` };
    }
    const s = Math.sign(e32 / e21);
    let p = Math.abs(Math.log(Math.abs(e32 / e21))) / Math.log(r21);
    for (let k = 0; k < 100; k++) {
        const q = Math.log((r21 ** p - s) / (r32 ** p - s));
        const next = Math.abs(Math.log(Math.abs(e32 / e21)) + q) / Math.log(r21);
        if (!finite(next)) break;
        if (Math.abs(next - p) < 1e-10) { p = next; break; }
        p = next;
    }
    // An observed order far from the elements' own is not trusted as it is (Roache; Eça and Hoekstra 2014): it is held
    // to [0.5, the formal order], and the safety factor is 3 unless it is within 10% of the formal order. An order
    // near 0 from changes of 0.07% would otherwise make a settled quantity's GCI large.
    const used = Math.min(Math.max(p, 0.5), FORMAL_ORDER), fs = Math.abs(p - FORMAL_ORDER) <= 0.1 * FORMAL_ORDER ? 1.25 : 3;
    const extrapolated = (r21 ** used * f1 - f2) / (r21 ** used - 1);
    const gci = fs * Math.abs(e21 / f1) / (r21 ** used - 1);
    const status = gci <= GCI_LIMIT ? 'pass' : 'fail';
    return { status, order: p, extrapolated, gci, ratios, detail: `observed order ${p.toFixed(2)}${used !== p ? ` (held to ${used.toFixed(2)})` : ''}, Richardson ${extrapolated.toPrecision(6)}, GCI ${(gci * 100).toFixed(2)}% (Fs ${fs})${status === 'fail' ? `, over ${GCI_LIMIT * 100}%` : ''}` };
}

/**
 * Two solved levels of a sweep that planned three or more (one level failed to mesh or to solve): Roache's two-grid
 * GCI, which assumes the formal order (2) and uses the safety factor 3 because the order is not observed (Roache 1998,
 * ch. 5; Celik et al. 2008). No Richardson value is given: with an assumed order it is not evidence.
 */
function twoLevels(solved) {
    const [[f2, n2], [f1, n1]] = solved, r = Math.cbrt(n1 / n2), scale = Math.max(Math.abs(f1), 1e-30);
    if (r <= 1.05)
        return { status: 'unknown', ratios: [r], detail: `two solved levels, too alike to judge (refinement ratio ${r.toFixed(3)}; above 1.05 is needed)` };
    const gci = 3 * Math.abs(f2 - f1) / scale / (r ** FORMAL_ORDER - 1);
    const status = gci <= GCI_LIMIT ? 'pass' : 'fail';
    return { status, order: null, extrapolated: null, gci, ratios: [r], twoLevels: true, detail: `two of the levels solved (${f2.toPrecision(6)} → ${f1.toPrecision(6)}): two-grid GCI with the formal order ${FORMAL_ORDER} and Fs 3 = ${(gci * 100).toFixed(3)}%${status === 'fail' ? `, over ${GCI_LIMIT * 100}%` : ''}` };
}

/**
 * Whether a criterion's verdict depends on the mesh when its quantity has not converged to GCI_LIMIT. Only a quantity
 * that converges monotonically with an observed order (a Richardson value) has a trusted band: the finest value ± GCI.
 * When the whole band, and the Richardson value, are on one side of the limit, the mesh error cannot change the
 * verdict. A quantity that oscillates, grows faster on the finer step or has two levels only has no such band.
 */
export function verdictBand(conv, value, limit) {
    if (conv.status !== 'fail' || !finite(conv.extrapolated) || !finite(conv.gci) || !finite(value) || !finite(limit))
        return null;
    const hi = Math.max(Math.abs(value) * (1 + conv.gci), Math.abs(conv.extrapolated)), lo = Math.min(Math.abs(value) * (1 - conv.gci), Math.abs(conv.extrapolated));
    if (hi <= limit)
        return { holds: true, bound: hi };
    if (lo > limit)
        return { holds: false, bound: lo };
    return null;
}

/**
 * Whether a stress peak is singular: on the finest level it sits at a fixture edge, a load edge or a re-entrant edge
 * (the kernel's `near`). The elasticity solution is unbounded there (a sharp re-entrant corner, the edge of an ideal
 * clamp or of a load patch), so the peak is a number of the mesh, not of the part, whether or not it has grown yet:
 * the criterion then reads the stress away from that place (the kernel's `away`). `growth` per refinement and
 * `converges` (the peak's own convergence status) say how it behaved.
 */
export function singular(levelQuantities, converges = 'pass') {
    const qs = levelQuantities.filter(q => q && finite(q.value));
    if (qs.length < 2) return null;
    const finest = qs.at(-1);
    if (!finest.near) return null;
    const growth = qs.slice(1).map((q, i) => q.value / qs[i].value - 1);
    return { near: finest.near, ...(finest.of?.length ? { of: finest.of } : {}), ...(finest.edge ? { edge: finest.edge } : {}), at: finest.at, growth, grows: growth.every(g => g > SINGULAR_GROWTH), converges };
}

/** Why the elastic stress has no value at each kind of singular place (the record's `why`). */
const SINGULAR_WHY = {
    're-entrant edge': 'at a sharp re-entrant (inside) corner the elastic stress is unbounded: it grows as r^(λ−1), λ < 1, toward the edge, so each finer mesh reads a higher peak',
    'fixture edge': 'at the edge of an ideal clamp the elastic stress is unbounded: a real support gives a little, and the model\'s does not',
    'load edge': 'at the edge of a uniform load patch the elastic stress is unbounded: a real contact spreads its load',
};
/**
 * How a von Mises criterion is read beside a singular place (the criterion's `method`). The peak there is a number of
 * the mesh; the static check reads the largest stress more than `distance` mm from it, a distance fixed for every level
 * (twice the coarsest element), so that stress converges. This is the standards' practice for a static check: ASME
 * BPVC VIII-2 Part 5 (5.2.2) classes the stress a notch adds as peak stress, which counts only in fatigue (5.5).
 */
export const STRESS_AT_DISTANCE = 'stress at a distance';
const methodOf = (away, radius, where) => away
    ? { measure: STRESS_AT_DISTANCE, distance: radius, excludes: where, basis: `the largest von Mises stress of the region more than ${radius} mm from every fixture edge, load edge and re-entrant edge, the same distance at every level; the peak at ${where} has no value and is left out of the static check, as ASME BPVC VIII-2 Part 5 (5.2.2) leaves peak stress to the fatigue check (5.5)` }
    : { measure: 'peak', basis: 'the largest value at a node of the region on the finest level' };

/** The least round a remedy names: the stock nozzle's 0.4 mm line (board-fit.mjs FIT.clearanceMm) prints no smaller. */
export const ROUND_LEAST_MM = 0.4;

/**
 * The remedy of a singular re-entrant edge (pure): a fillet on that edge, or, when no round that can be built there
 * would help, what to change instead. The radius wanted is the study's coarsest element size (at least 1 mm), so every
 * level of the same study resolves the round and its peak converges; a larger round lowers the peak further. It is
 * capped by the room the kernel measured (`edge.room.radius`: each face beside the edge reaches `widths` mm from it,
 * and a round's tangent line lies r / tan(φ/2) from the edge, φ the open angle). An edge that meets other sharp inside
 * edges at its ends (`edge.chain`: the end of a wall meets the wall's sides, its length the wall's thickness) is
 * rounded with them, and every edge of the chain caps the radius. A radius under the study's finest element
 * (`finest`, at least ROUND_LEAST_MM) is not resolved by any level and cannot make the peak a number of the part: then
 * the remedy is to thicken the part there or to move the load path, and it names no fillet (`sdk` null, `advice`).
 * `sdk` is the feature as the part's code writes it, with each edge's signature when the kernel named the edge (its
 * ends, middle and length), else the peak's node beside it (a pick by a point the edge passes near: move it onto the
 * edge). An edge with no `room` (a kernel before 2026-11-14) is not capped.
 */
export function filletRemedy(sing, coarsest, finest) {
    const want = Math.max(1, +(finite(coarsest) ? coarsest : 1).toPrecision(3));
    const least = Math.max(ROUND_LEAST_MM, finite(finest) ? +finest.toPrecision(3) : 0);
    const e = sing.edge;
    const dirOf = x => { const d = x.to.map((v, i) => v - x.from[i]), n = Math.hypot(...d) || 1; return d.map(v => +(v / n).toFixed(4)); };
    const pickOf = x => `{ kind: "edge", signature: { point: [${x.point.join(', ')}], length: ${x.length}, dir: [${dirOf(x).join(', ')}] } }`;
    const point = e?.point ?? sing.at.map(x => +x.toFixed(3));
    const chain = e ? [e, ...(e.chain ?? [])] : [];
    // The edge of the chain with the least room, and that room.
    const tight = chain.filter(x => finite(x.room?.radius)).sort((a, b) => a.room.radius - b.room.radius)[0] ?? null;
    const room = tight ? tight.room.radius : null;
    const edge = e ? { from: e.from, to: e.to, point, length: e.length, dir: dirOf(e), ...(e.room ? { room: e.room } : {}) } : {};
    const base = { near: sing.near, at: sing.at, ...(e ? { edge } : {}), ...(chain.length > 1 ? { chain: chain.slice(1).map(x => ({ from: x.from, to: x.to, point: x.point, length: x.length, dir: dirOf(x), ...(x.room ? { room: x.room } : {}) })) } : {}) };
    const at = x => `(${x.point.map(v => +v.toFixed(2)).join(', ')})`;
    const where = tight ? `the faces beside the ${tight === e ? 'edge' : `sharp inside edge it meets at ${at(tight)}`} reach ${tight.room.widths.filter(finite).map(w => `${+w.toFixed(2)} mm`).join(' and ')} from it, at an open angle of ${+tight.room.angle.toFixed(1)}°` : null;
    const ends = chain.length > 1 ? `; it joins ${chain.length - 1} more sharp inside edge${chain.length > 2 ? 's' : ''} end to end (the end of a wall joins the wall's sides), so they are rounded together: a round of one alone would stop against the next` : '';
    const radius = room === null || room >= want ? want : Math.floor(room * 10) / 10;
    if (radius < least) {
        const half = Math.tan((tight.room.angle * Math.PI / 180) / 2) || 1;
        const need = +(want / half).toFixed(1);
        return {
            ...base, action: 'thicken', radius: null, room: +room.toFixed(2), least,
            why: `no round that can be built there would help: ${where}, so a round there is at most ${+room.toFixed(2)} mm, under the study's finest element (${least} mm), which then reads it as sharp${ends}`,
            advice: `make the faces beside the edge at ${at(tight)} reach at least ${need} mm from it (widen or thicken the part there), so that a ${want} mm round fits; or move the load path away from that edge (a support or a rib that carries the load past it, or the load spread farther from it)`,
            sdk: null,
        };
    }
    const capped = radius < want;
    return {
        ...base, action: 'fillet', radius, ...(room !== null ? { room: +room.toFixed(2) } : {}),
        why: `a round gives the corner a finite stress, which the criterion then reads at its peak; ${capped ? `${radius} mm is the most that fits (${where}), under the study's coarsest element size (${want} mm): the coarse levels resolve it less well, so mesh the study finer if it does not converge` : `${radius} mm is the study's coarsest element size, so every level resolves it (a larger round lowers the peak${room !== null ? `, up to ${+room.toFixed(2)} mm fits there` : ''})`}${ends}`,
        sdk: `<fillet id="…" radius={${radius}} edges={[${e ? chain.map(pickOf).join(', ') : `{ kind: "edge", signature: { point: [${point.join(', ')}] } }`}]} consumes={["<the feature before it>"]} />`,
    };
}

const quantityOf = (result, criterion) => result?.quantities?.find(q => q.criterion === criterion) ?? null;

/**
 * The verdict of a sweep. `levels`: per load case, the kernel's answers coarse to fine:
 * [{ loadCase, level, size, result | refusal }]. → { status, checks, criteria }.
 */
export function studyVerdict(study, material, levels, { assumed = [] } = {}) {
    const checks = [];
    const cases = [...new Set(levels.map(l => l.loadCase))];
    if (assumed.length)
        checks.push(checkRecord('assumptions', 'pass', `the study did not say, so the runner assumed: ${assumed.join('; ')}`));
    // A level lost to its mesh or its solver (a refusal, or the kernel's `solve` check failed) does not fail the study
    // when its load case planned three levels or more and still has two solved: the verdict rests on those, and says so.
    const lost = l => !l.result?.solved && (!!l.refusal || !!l.result?.checks?.some(c => c.id === 'solve' && c.status === 'fail'));
    const spared = new Set();
    for (const lc of cases) {
        const mine = levels.filter(l => l.loadCase === lc), ok = mine.filter(l => l.result?.solved);
        const gone = mine.filter(lost);
        if (!gone.length || mine.length < 3 || ok.length < 2 || ok.length + gone.length !== mine.length)
            continue;
        gone.forEach(l => spared.add(l));
        const why = l => l.refusal ? (l.refusal.reason ?? l.refusal.error) : l.result.checks.find(c => c.id === 'solve' && c.status === 'fail').detail;
        checks.push(checkRecord(`levels:${lc}`, 'pass', `${gone.map(l => `level ${l.level} did not solve (${why(l)})`).join('; ')}; the verdict rests on level${ok.length > 1 ? 's' : ''} ${ok.map(l => l.level).join(', ')}`));
    }
    const judged = levels.filter(l => !spared.has(l));
    // The checks of each level, as one record each: passed where every level passed.
    const ids = [...new Set(judged.flatMap(l => (l.result?.checks ?? []).map(c => c.id)))];
    for (const id of ids) {
        const per = judged.map(l => ({ l, c: l.result?.checks?.find(c => c.id === id) }));
        const bad = per.find(x => x.c && x.c.status !== 'pass');
        const missing = per.filter(x => !x.c);
        // The mesh check passes with a repair (inverted quadratic elements made straight): every level that had one says where.
        const repaired = id === 'mesh' ? per.filter(x => x.c?.value > 0) : [];
        checks.push(bad ? { ...bad.c, detail: `${bad.l.loadCase}, level ${bad.l.level}: ${bad.c.detail}` }
            : repaired.length && !missing.length ? { ...repaired[0].c, value: repaired.reduce((s, x) => s + x.c.value, 0), detail: repaired.map(x => `${x.l.loadCase}, level ${x.l.level}: ${x.c.detail}`).join('; ') }
            : missing.length ? checkRecord(id, 'unknown', `not checked at ${missing.map(x => `${x.l.loadCase} level ${x.l.level}`).join(', ')}`)
                : { ...per.at(-1).c, detail: `${per.at(-1).c.detail} (every level)` });
    }
    // No place could run the solver (the kernel's own `kernel_unavailable`, with the install command in its reason): the
    // study was not judged, which is not a failure. Any other refusal fails.
    for (const l of judged.filter(l => l.refusal))
        checks.push(l.refusal.error === 'kernel_unavailable'
            ? checkRecord('solve', 'unknown', `${l.loadCase}, level ${l.level}: ${l.refusal.reason ?? l.refusal.error}`, { unavailable: true })
            : checkRecord('solve', 'fail', `${l.loadCase}, level ${l.level}: ${l.refusal.reason ?? l.refusal.error}`, l.refusal.correction ? { correction: l.refusal.correction } : {}));
    for (const l of judged.filter(l => l.result && l.result.solved === false && !l.result.checks?.some(c => c.status === 'fail')))
        checks.push(checkRecord('solve', 'fail', `${l.loadCase}, level ${l.level}: not solved`));

    const criteria = [];
    for (const cr of study.criteria ?? []) {
        let limit;
        try {
            limit = limitValue(cr.limit, material);
        }
        catch (e) {
            criteria.push({ id: cr.id, quantity: cr.quantity, status: 'unknown', detail: e.message });
            continue;
        }
        for (const lc of cr.loadCase ? [cr.loadCase] : cases) {
            const mine = levels.filter(l => l.loadCase === lc);
            const qs = mine.map(l => quantityOf(l.result, cr.id));
            const cells = mine.map(l => l.result?.level?.elements ?? null);
            const peak = convergence(qs.map(q => q?.value ?? null), cells);
            const sing = cr.quantity.startsWith('vonMises') ? singular(qs, peak.status) : null;
            // A peak near a re-entrant edge that does not grow with the mesh and converges is not singular under this
            // load (CORE-56: the 600 mm profile's slot edges run along its bending stress; its peak changed -0.1%,
            // +0.04%): the criterion reads the peak. A sharp corner that is singular grows 10% or more per refinement.
            const settled = sing?.near === 're-entrant edge' && peak.status === 'pass' && sing.growth.every(g => Math.abs(g) <= SINGULAR_GROWTH);
            const away = !!sing && !settled;
            const read = q => (away ? q?.away : q) ?? null;
            const values = qs.map(q => read(q)?.value ?? null);
            const conv = away ? convergence(values, cells) : peak;
            // The finest level that solved (a spared level has no value).
            const finest = read(qs.findLast(q => q && finite(read(q)?.value)));
            const radius = mine.at(-1)?.result?.hotspotRadius ?? '?';
            // Every node of the region is near an edge the kernel excludes: there is no stress away from it to read.
            const noAway = away && !values.some(finite) && qs.some(q => finite(q?.value));
            const where = sing ? `${sing.near}${sing.of ? ` (the edge of ${sing.of.join(' and of ')})` : ''} (${sing.at.map(x => x.toFixed(2)).join(', ')})` : null;
            const record = { id: cr.id, loadCase: lc, quantity: cr.quantity, limit, values, ...(finest ? { value: finest.value, at: finest.at } : {}), ...(cr.quantity.startsWith('vonMises') ? { method: methodOf(away, radius, `the ${where}`) } : {}) };
            const band = verdictBand(conv, finest?.value, limit);
            if (sing) {
                record.singular = sing;
                const how = `${sing.grows ? 'grows' : 'changes'} ${sing.growth.map(g => `${g >= 0 ? '+' : ''}${(g * 100).toFixed(1)}%`).join(', ')} per refinement`;
                if (settled)
                    checks.push(checkRecord(`singularity:${cr.id}:${lc}`, 'pass', `${cr.quantity} peaks within ${radius} mm of a ${where}, but ${how} and converges (${peak.detail}): it is not a singularity under this load, and the criterion reads the peak`, { where: { at: sing.at, near: sing.near } }));
                else {
                    // A singularity is a finding with a place and a cause, not an unknown: the peak there diverges
                    // (it grows with each refinement, or does not converge) and is a number of the mesh. The verdict
                    // rests on the stress a distance from it, judged by its own convergence check below. A sharp
                    // re-entrant corner also gets its remedy: its real stress depends on its real radius.
                    const diverges = sing.grows || peak.status === 'fail';
                    const settles = !noAway && (conv.status === 'pass' || !!band);
                    const remedy = sing.near === 're-entrant edge' ? filletRemedy(sing, mine[0]?.size, mine.findLast(l => finite(l.size))?.size) : null;
                    sing.diverges = diverges;
                    sing.why = SINGULAR_WHY[sing.near] ?? 'the elastic stress is unbounded there';
                    const away_ = noAway ? 'there is no stress more than that distance from it to read' : `the stress more than ${radius} mm from it ${settles ? 'converges' : 'does not converge'} (${conv.detail})`;
                    checks.push(checkRecord(`singularity:${cr.id}:${lc}`, 'pass',
                        `a stress singularity at the ${where}: ${cr.quantity} there ${how}${diverges ? ' and has no limit' : ''} (${peak.detail}), because ${sing.why}. It is left out: ${away_}, and the criterion reads that stress (${STRESS_AT_DISTANCE})${!remedy ? '' : remedy.sdk ? `. Remedy: round that edge, a fillet of ${remedy.radius} mm (${remedy.sdk}); then its peak is a number of the part and the criterion reads it` : `. Remedy: ${remedy.why}; ${remedy.advice}`}`,
                        { where: { at: sing.at, near: sing.near, ...(sing.of ? { of: sing.of } : {}), ...(sing.edge ? { edge: sing.edge } : {}) }, singular: { near: sing.near, diverges, growth: sing.growth, why: sing.why, peaks: qs.map(q => q?.value ?? null) }, ...(remedy ? { remedy } : {}) }));
                }
            }
            const none = `every node of its region is within ${radius} mm of a fixture edge, a load edge or a re-entrant edge, so there is no stress away from them to read: make the region reach farther from them, or model the corner's radius`;
            const decided = band ? `; but the value with that uncertainty stays ${band.holds ? 'within' : 'over'} the limit (${band.bound.toPrecision(5)} ${band.holds ? '≤' : '>'} ${limit.toPrecision(5)}), with the Richardson value too: the mesh cannot change the verdict` : '';
            checks.push(checkRecord(`convergence:${cr.id}:${lc}`, band ? 'pass' : conv.status, `${cr.quantity}${away ? ' (away from the singularity)' : ''}: ${noAway ? none : conv.detail}${decided}`, conv.gci === undefined ? {} : { value: conv.gci, limit: GCI_LIMIT }));
            if (!finest || !finite(finest.value)) {
                criteria.push({ ...record, status: 'unknown', detail: noAway ? `the finest level has no value: ${none}` : 'the finest level has no value' });
                continue;
            }
            const holds = Math.abs(finest.value) <= limit;
            criteria.push({ ...record, status: holds ? 'pass' : 'fail', detail: `|${finest.value.toPrecision(5)}| ${holds ? '≤' : '>'} ${limit.toPrecision(5)}${typeof cr.limit === 'string' ? ` (${cr.limit})` : ''}` });
        }
    }
    const all = [...checks, ...criteria];
    const status = all.some(c => c.status === 'fail') ? 'fail' : checks.some(c => c.unavailable) ? 'not_available' : all.some(c => c.status === 'unknown') || !criteria.length ? 'unknown' : 'pass';
    return { status, checks, criteria };
}

/**
 * Whether a fixture's `region` box holds any part of the faces its pick finds, and why not: a level holds a node in
 * the region only where a face lies in the box, so a box that meets none of them holds nothing (the fea kernel refuses
 * such a level: "it holds no node"). `boxes`: each picked face's box, in the part's own coordinates (the 3D kernel's
 * `faces` op answers them there, placed as the body is), or null when the picks were not answered.
 * Returns null when the region may hold nodes, or when it cannot be judged.
 */
export function fixtureRegionProblem(fixture, boxes) {
    const box = fixture?.region?.inBox;
    if (!box || !Array.isArray(boxes))
        return null;
    const meets = (a, b) => [0, 1, 2].every(i => a.min[i] <= b.max[i] + 1e-6 && b.min[i] <= a.max[i] + 1e-6);
    const reached = boxes.filter(b => b && meets(box, b)).length;
    if (!boxes.length || reached)
        return null;
    const at = box.min.map((x, i) => `[${x}, ${box.max[i]}]`).join(' × ');
    return `its region ${at} holds none of the faces it picks, so a level would hold no node: move the region onto them, or pick the faces it should hold`;
}

/**
 * What a study lacks before it can run, without solving it (MCP `study_check`, `commandagi study check`, the study
 * mode's list): one check record each. `tables`: the materials tables along its search path. A flow study is checked
 * by its own rules (./flow.js `flowStudyProblems`). `facePick(pick)` → why a face pick is refused, or null: the 3D
 * kernel's own reading (app-3d-design face-picks.ts `facePickProblem`), so a check refuses what a run refuses.
 * `bounds` (`{ min, max }`, mm): the part's bounds, when the caller has them (the study page reads them from the
 * rebuild), so a region that lies outside the part is caught here and not by the level after meshing.
 * `faces(pick)` → the 3D kernel's answer to a face pick (`{ faces: [{ bbox }] }` or `{ refused }`), or undefined when
 * it was not asked: a fixture's region inside the part's bounds is then judged against its own faces
 * (`fixtureRegionProblem`).
 */
export function studyProblems(study, tables, { facePick, bounds, faces, machine } = {}) {
    if (study?.kind === 'flow')
        return flowStudyProblems(study);
    if (study?.kind === STEP_RESPONSE)
        return stepResponseProblems(study, { model: machine ?? null });
    if (study?.kind === ARM_DESIGN)
        return armDesignProblems(study);
    if (study?.kind === STRATEGY_SEARCH)
        return strategySearchProblems(study);
    const out = [];
    const add = (id, ok, detail) => out.push(checkRecord(id, ok ? 'pass' : 'fail', detail));
    // The part's bounds, as a box. Null when the caller gave none or gave something that is not a box: a check never
    // pretends to know the part.
    const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(finite);
    const part = bounds && vec3(bounds.min) && vec3(bounds.max) && bounds.min.every((x, i) => x <= bounds.max[i]) ? bounds : null;
    const mm = x => Math.round(x * 1000) / 1000;
    const boundsWords = b => ['x', 'y', 'z'].map((axis, i) => `${axis} ${mm(b.min[i])} to ${mm(b.max[i])}`).join(', ');
    /** A region's box that shares no point with the part's bounds (apart on one axis is enough): it holds no node. */
    const outside = b => !!part && [0, 1, 2].some(i => b.max[i] < part.min[i] || b.min[i] > part.max[i]);
    add('units', (study.units ?? STUDY_UNITS) === STUDY_UNITS, study.units === undefined ? `the study names no units; the runner reads ${STUDY_UNITS}` : `units ${study.units}${study.units === STUDY_UNITS ? '' : `: a study is in ${STUDY_UNITS}`}`);
    add('part', typeof study.part === 'string' && /\.3d\.(tsx|jsx|py|rs)$/i.test(study.part), `part ${study.part || '(none)'}${/\.3d\./i.test(study.part ?? '') ? '' : ': a study names a 3D document (<name>.3d.tsx)'}`);
    let material = null;
    try {
        material = studyMaterial(study.material, tables);
        add('material', true, `${material.grade}: E ${material.E} MPa, ν ${material.nu}, yield ${material.yield ?? 'not stated'} MPa (${material.source})`);
    }
    catch (e) {
        add('material', false, e.message);
    }
    try {
        const { levels, assumed } = studyLevels(study);
        add('mesh', true, `${levels.length} levels, h ${levels.map(l => l.size).join(' → ')} mm, order ${levels[0].order}${assumed.length ? `; assumed: ${assumed.join('; ')}` : ''}`);
        if (levels[0].order !== 2)
            add('element', false, 'linear tetrahedra lock in bending; use <mesh order={2}>');
        if (levels.length < 3)
            add('convergence', false, `${levels.length} level(s): convergence needs three`);
    }
    catch (e) {
        add('mesh', false, e.message);
    }
    const fixtures = study.fixtures ?? [];
    add('fixtures', fixtures.length > 0, fixtures.length ? `${fixtures.length} fixture(s): ${fixtures.map(f => `${f.id} (${f.type})`).join(', ')}` : 'nothing holds the part: add a <fixture type="fixed">');
    const isBox = r => r?.inBox && [r.inBox.min, r.inBox.max].every(v => Array.isArray(v) && v.length === 3 && v.every(finite)) && r.inBox.min.every((x, i) => x <= r.inBox.max[i]);
    const vec = v => Array.isArray(v) && v.length === 3 && v.every(finite);
    for (const f of fixtures) {
        if (!['fixed', 'roller', 'spring', 'pin'].includes(f.type))
            add(`fixture:${f.id}`, false, `fixture ${f.id}: type is fixed, roller, spring or pin, not ${f.type}`);
        if (f.type === 'spring' && !(finite(f.stiffness) && f.stiffness > 0))
            add(`fixture:${f.id}`, false, `fixture ${f.id}: a spring needs stiffness, N/mm per mm² of its faces (more than 0)`);
        if (f.type !== 'spring' && f.stiffness !== undefined)
            add(`fixture:${f.id}`, false, `fixture ${f.id}: stiffness is a spring's, not a ${f.type} fixture's`);
        if (f.type === 'pin' && !(vec(f.axis?.point) && vec(f.axis?.direction) && f.axis.direction.some(x => x !== 0)))
            add(`fixture:${f.id}`, false, `fixture ${f.id}: a pin needs axis { point: [x, y, z], direction: [x, y, z] }, the line it turns about`);
        if (f.type !== 'pin' && f.axis !== undefined)
            add(`fixture:${f.id}`, false, `fixture ${f.id}: axis is a pin's, not a ${f.type} fixture's`);
        if (f.region !== undefined && !(isBox(f.region) && Object.keys(f.region).length === 1))
            add(`fixture:${f.id}`, false, `fixture ${f.id}: region is { inBox: { min: [x, y, z], max: [x, y, z] } }, the part of its faces it holds (a hinge's line, a latch's patch, a point)`);
        else if (isBox(f.region) && outside(f.region.inBox))
            add(`fixture:${f.id}:region`, false, `fixture ${f.id}: its region lies outside the part (the part is ${boundsWords(part)}; the region is ${boundsWords(f.region.inBox)}): it holds no node, so the level refuses it after meshing`);
    }
    const timeout = study.solver?.timeout;
    if (timeout !== undefined && !(finite(timeout) && timeout > 0))
        add('solver', false, `<solver timeout> is seconds per solve, more than 0, not ${JSON.stringify(timeout)}`);
    const cases = study.loadCases ?? [];
    add('loads', cases.length > 0 && cases.every(c => (c.loads ?? []).length), cases.length ? cases.map(c => `${c.id}: ${(c.loads ?? []).length} load(s)`).join('; ') : 'no <loadCase>: nothing loads the part');
    for (const c of cases)
        for (const l of c.loads ?? []) {
            if (l.type === 'force' && !(Array.isArray(l.total) && l.total.length === 3 && l.total.every(finite) && l.total.some(x => x !== 0)))
                add(`load:${l.id}`, false, `force ${l.id}: total is [Fx, Fy, Fz] in N, not all 0`);
            if (l.type === 'pressure' && !finite(l.value))
                add(`load:${l.id}`, false, `pressure ${l.id}: value is MPa`);
        }
    const criteria = study.criteria ?? [];
    add('criteria', criteria.length > 0, criteria.length ? criteria.map(c => `${c.id}: ${c.quantity} ≤ ${c.limit}`).join('; ') : 'no <criterion>: a study without one never passes');
    for (const c of criteria) {
        if (!/^(displacement\.max|displacement\.[xyz]\.(max|min)|vonMises\.max)$/.test(c.quantity ?? ''))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: quantity is displacement.max, displacement.<x|y|z>.<max|min> or vonMises.max, not ${c.quantity}`);
        if (c.loadCase && !cases.some(lc => lc.id === c.loadCase))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: no load case ${c.loadCase}`);
        // A criterion's region narrows where its value is read (and `not`, where it is not): one outside the part reads
        // nothing, and the study would be judged on an empty set.
        for (const [region, where] of [[c.region, `criterion ${c.id}`], [c.region?.not, `criterion ${c.id} (not)`]])
            if (isBox(region) && outside(region.inBox))
                add(`criterion:${c.id}:region${where.endsWith('(not)') ? ':not' : ''}`, false, `${where}: its region lies outside the part (the part is ${boundsWords(part)}; the region is ${boundsWords(region.inBox)}): it reads no node`);
        if (material)
            try {
                limitValue(c.limit, material);
            }
            catch (e) {
                add(`criterion:${c.id}`, false, `criterion ${c.id}: ${e.message}`);
            }
    }
    if (facePick)
        for (const p of studyFacePicks(study)) {
            const problem = facePick(p.holder[p.key]);
            if (problem)
                add(`faces:${p.where}`, false, `${p.where}: ${problem}`);
        }
    if (faces)
        for (const f of fixtures) {
            const answer = f.faces ? faces(f.faces) : undefined;
            if (!f.region?.inBox || !answer || answer.refused !== undefined || !Array.isArray(answer.faces))
                continue;
            // The bounds check above already says this region holds no node: one fixture gives one reason.
            if (isBox(f.region) && outside(f.region.inBox))
                continue;
            const problem = fixtureRegionProblem(f, answer.faces.map(x => x.bbox));
            if (problem)
                add(`region:${f.id}`, false, `fixture ${f.id}: ${problem}`);
        }
    return out;
}

/**
 * Every face pick a structural study holds, in the order the 3D kernel's `faces` op is asked them: each fixture's,
 * each load's, then each criterion's region (and the region its `not` holds). Each entry is `{ holder, key, where }`:
 * the pick is `holder[key]`, so a caller can read it or put the kernel's answer in its place; `where` names it.
 */
export function studyFacePicks(study) {
    const out = [];
    const region = (r, where) => {
        if (!r || typeof r !== 'object')
            return;
        if (r.faces)
            out.push({ holder: r, key: 'faces', where });
        if (r.not)
            region(r.not, `${where} (not)`);
    };
    for (const f of study?.fixtures ?? [])
        if (f?.faces)
            out.push({ holder: f, key: 'faces', where: `fixture ${f.id}` });
    for (const c of study?.loadCases ?? [])
        for (const l of c?.loads ?? [])
            if (l?.faces)
                out.push({ holder: l, key: 'faces', where: `load ${l.id}` });
    for (const c of study?.criteria ?? [])
        region(c?.region, `criterion ${c?.id}`);
    return out;
}

/** The outcomes stream of a sweep run (one record per level and load case, per criterion and per check, then one verdict). */
export const STUDY_OUTCOMES = Object.freeze({ id: 'outcomes', dir: 'out', medium: 'records', format: 'study-outcome' });
/** The stream of one level's run: one record per load case it solved. */
export const STUDY_SOLVE = Object.freeze({ id: 'fea', dir: 'out', medium: 'records', format: 'fea-solve' });

// ── step response: a joint servo's tuning (docs/formats.md § a step-response study) ─────────────────────────────────
/*
 * A step-response study steps one joint at a time of the machine a device definition declares (./sim-robots.js: each
 * joint a position servo, torque = clamp(kp·e − kv·q̇), with gravity, damping, friction and the joint's limits) and
 * reads the classical measures of the response: overshoot, rise time (10 to 90 % of the step), settling time (the
 * last time it is outside the band around the target) and the steady-state error. The checks say whether those numbers
 * are numbers of the machine and not of the simulation: the same step with half the integration step gives the same
 * measures (`timestep`), the window holds the settled response (`window`), the rise is sampled finely enough
 * (`resolution`), and whether the servo ran into its torque or speed limit (`saturation`, where the response is no
 * longer the linear loop's). A simulated step never counts as physical evidence: the same step on the unit is a
 * physical run of its world, set beside the simulated one by proposals.js `compareRuns`.
 */
export const STEP_RESPONSE = 'step-response';
/** A step-response study's units: radians and seconds (torques in N·m, gains in N·m/rad and N·m·s/rad). */
export const STEP_RESPONSE_UNITS = 'rad-s';
/** The quantities a step-response criterion reads, each with its unit. */
export const STEP_QUANTITIES = Object.freeze({ overshoot: '%', riseTime: 's', settlingTime: 's', steadyStateError: 'rad' });
/** What a study that names only its window gets: a 1 ms sample period and a 2 % settling band. */
export const ASSUMED_RESPONSE = Object.freeze({ dt: 0.001, band: 0.02 });
/** How long the joint holds its start before the step, so the step starts from rest (s). */
export const STEP_HOLD_S = 0.5;
/** The stream of one step's run: the stepped joint's angle, speed and target at each sample. */
export const STEP_CHANNEL_FORMAT = 'joint-state';

/** A study's `part` as the file and the unit it names: `world.tsx#arm` → { file: 'world.tsx', unit: 'arm' }. */
export function stepPart(part) {
    const s = typeof part === 'string' ? part : '', hash = s.indexOf('#');
    return hash < 0 ? { file: s, unit: null } : { file: s.slice(0, hash), unit: s.slice(hash + 1) || null };
}
const DEFINITION = /(^|\/)definition\.(tsx|jsx|py|rs)$/i, WORLD = /(^|\/)world\.(tsx|jsx|py|rs)$/i;

/** The window of a step-response study → { duration, dt, band, assumed: [what it did not say] }. */
export function stepWindow(study) {
    const r = study?.response ?? {}, assumed = [];
    const dt = r.dt ?? (assumed.push(`a sample period of ${ASSUMED_RESPONSE.dt * 1000} ms`), ASSUMED_RESPONSE.dt);
    const band = r.band ?? (assumed.push(`a settling band of ${ASSUMED_RESPONSE.band * 100} % of the step`), ASSUMED_RESPONSE.band);
    return { duration: r.duration, dt, band, assumed };
}

/**
 * What a step-response study lacks before it can run (the study mode's list, `study check`, the runner's refusal).
 * `model`: the machine its part declares (./sim-robots.js `robotModel`), when the caller has read it: its joints and
 * ranges are then checked too.
 */
export function stepResponseProblems(study, { model = null } = {}) {
    const out = [];
    const add = (id, ok, detail) => out.push(checkRecord(id, ok ? 'pass' : 'fail', detail));
    add('units', (study.units ?? STEP_RESPONSE_UNITS) === STEP_RESPONSE_UNITS, study.units === undefined ? `the study names no units; the runner reads ${STEP_RESPONSE_UNITS}` : `units ${study.units}${study.units === STEP_RESPONSE_UNITS ? '' : `: a step-response study is in ${STEP_RESPONSE_UNITS} (radians, seconds)`}`);
    const { file, unit } = stepPart(study.part);
    const partOk = DEFINITION.test(file) ? !unit : WORLD.test(file) && !!unit;
    add('part', partOk, partOk ? `part ${study.part}${model ? `: ${model.name}` : ''}` : `part ${study.part || '(none)'}: a step-response study names a device definition (definition.tsx) or a unit of a world (world.tsx#<uid>)`);
    const w = stepWindow(study);
    const windowOk = finite(w.duration) && w.duration > 0 && finite(w.dt) && w.dt >= 0.001 && w.dt <= w.duration / 20 && finite(w.band) && w.band > 0 && w.band < 0.5;
    add('response', windowOk, windowOk ? `${w.duration} s at ${w.dt * 1000} ms, settling band ${w.band * 100} %${w.assumed.length ? `; assumed: ${w.assumed.join('; ')}` : ''}`
        : !finite(w.duration) || w.duration <= 0 ? 'no <response duration={…}> (s): the window a step is watched for'
            : !(finite(w.dt) && w.dt >= 0.001) ? `<response dt> is the sample period, at least 0.001 s (a record's time is in milliseconds), not ${JSON.stringify(w.dt)}`
                : w.dt > w.duration / 20 ? `<response dt> ${w.dt} s gives fewer than 20 samples in ${w.duration} s`
                    : `<response band> is a fraction of the step, above 0 and below 0.5, not ${JSON.stringify(w.band)}`);
    const steps = study.steps ?? [];
    add('steps', steps.length > 0, steps.length ? steps.map(s => `${s.id}: ${s.joint} ${s.from} → ${s.to} rad`).join('; ') : 'no <step>: nothing moves');
    const joint = name => model?.joints.find(j => j.name === name) ?? null;
    const names = model ? model.joints.map(j => j.name).join(', ') : '';
    const ids = new Set();
    for (const s of steps) {
        if (ids.has(s.id))
            add(`step:${s.id}`, false, `step ${s.id}: one id names one step`);
        ids.add(s.id);
        if (!finite(s.from) || !finite(s.to) || s.from === s.to)
            add(`step:${s.id}`, false, `step ${s.id}: from and to are two different angles (rad)`);
        else if (model) {
            const j = joint(s.joint);
            if (!j)
                add(`step:${s.id}`, false, `step ${s.id}: ${model.name} has no joint ${s.joint} (its joints: ${names})`);
            else if ([s.from, s.to].some(x => x < j.lo || x > j.hi))
                add(`step:${s.id}`, false, `step ${s.id}: ${s.joint} moves from ${j.lo.toFixed(3)} to ${j.hi.toFixed(3)} rad, and ${s.from} → ${s.to} leaves that range`);
        }
    }
    for (const g of study.gains ?? []) {
        if (model && !joint(g.joint))
            add(`gains:${g.joint}`, false, `gains of ${g.joint}: ${model.name} has no such joint (its joints: ${names})`);
        if (g.kp !== undefined && !(finite(g.kp) && g.kp > 0))
            add(`gains:${g.joint}`, false, `gains of ${g.joint}: kp is a positive number (N·m/rad), not ${JSON.stringify(g.kp)}`);
        if (g.kv !== undefined && !(finite(g.kv) && g.kv >= 0))
            add(`gains:${g.joint}`, false, `gains of ${g.joint}: kv is at least 0 (N·m·s/rad), not ${JSON.stringify(g.kv)}`);
        if (g.kp === undefined && g.kv === undefined)
            add(`gains:${g.joint}`, false, `gains of ${g.joint}: give kp, kv or both`);
    }
    const tuned = new Set();
    for (const t of study.tune ?? []) {
        const at = `tune:${t.joint}`;
        if (tuned.has(t.joint))
            add(at, false, `tune of ${t.joint}: a joint's gains are searched within one <tune>`);
        tuned.add(t.joint);
        if (model && !joint(t.joint))
            add(at, false, `tune of ${t.joint}: ${model.name} has no such joint (its joints: ${names})`);
        if (t.kp === undefined && t.kv === undefined)
            add(at, false, `tune of ${t.joint}: give kp={[low, high]}, kv={[low, high]} or both`);
        for (const [f, least] of [['kp', 'above 0'], ['kv', 'at least 0']])
            if (t[f] !== undefined && !gainRange(t[f], f === 'kp'))
                add(at, false, `tune of ${t.joint}: ${f} is [low, high] with low below high and ${least}, not ${JSON.stringify(t[f])}`);
    }
    const criteria = study.criteria ?? [];
    add('criteria', criteria.length > 0, criteria.length ? criteria.map(c => `${c.id}: ${c.quantity} ≤ ${c.limit}${c.step ? ` (step ${c.step})` : ''}`).join('; ') : 'no <criterion>: a study without one never passes');
    for (const c of criteria) {
        if (!Object.hasOwn(STEP_QUANTITIES, c.quantity))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: quantity is ${Object.keys(STEP_QUANTITIES).join(', ')}, not ${c.quantity}`);
        if (!(finite(c.limit) && c.limit >= 0))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: limit is a number of at least 0 (${STEP_QUANTITIES[c.quantity] ?? 'its unit'})`);
        if (c.step !== undefined && !steps.some(s => s.id === c.step))
            add(`criterion:${c.id}`, false, `criterion ${c.id}: no step ${c.step}`);
    }
    return out;
}

const gainRange = (r, positive) => Array.isArray(r) && r.length === 2 && r.every(finite) && r[0] < r[1] && (positive ? r[0] > 0 : r[0] >= 0);

/**
 * How far a step-response verdict is from passing, as one number the gain search lowers: each failed criterion's
 * excess over its limit as a fraction of the limit (one when the limit is 0), and 10 for a criterion with no value or
 * an unknown one and for each failed or unknown check (a number of the integration, a window too short), which no gain
 * excuses. 0 is a pass.
 */
export function verdictDistance(verdict) {
    let d = 0;
    for (const c of verdict.criteria ?? [])
        if (c.status !== 'pass')
            d += c.status === 'fail' && finite(c.value) ? (c.value - c.limit) / (c.limit > 0 ? c.limit : 1) : 10;
    for (const c of verdict.checks ?? [])
        if (c.status !== 'pass')
            d += 10;
    return verdict.status === 'pass' ? 0 : Math.max(d, 1e-9);
}

/** `count` values from `lo` to `hi`, both ends kept: evenly spaced in their logarithm for a stiffness (kp), else evenly. */
export function gainGrid([lo, hi], count, log) {
    if (count < 2)
        return [lo];
    return Array.from({ length: count }, (_, i) => {
        const f = i / (count - 1), v = log ? lo * (hi / lo) ** f : lo + (hi - lo) * f;
        return +v.toPrecision(4);
    });
}

/** The grid the gain search tries in each `<tune>` bound: this many values from low to high (`searchGains`' `points`). */
export const TUNE_POINTS = 5;

/**
 * The step between two neighbouring grid values of a bound: the ratio for kp (the grid is evenly spaced in the
 * logarithm), the difference for kv. -> null when the bound is not [low, high].
 */
export function tuneStep(range, field, points = TUNE_POINTS) {
    if (!gainRange(range, field === 'kp'))
        return null;
    return +(field === 'kp' ? (range[1] / range[0]) ** (1 / (points - 1)) : (range[1] - range[0]) / (points - 1)).toPrecision(4);
}

/**
 * One end of one bound of a `<tune>` set to `value` (`index` 0 low, 1 high; `field` 'kp' | 'kv'): the new `tune` list,
 * or null when the bound would not be valid ([low, high], low below high, kp above 0, kv at least 0) or the joint has
 * no such bound. The panel takes an edit only when this answers a list, so the code is never written a bound
 * `studyProblems` refuses.
 */
export function setTuneBound(tune, joint, field, index, value) {
    const at = (tune ?? []).findIndex(t => t.joint === joint);
    if (at < 0 || !['kp', 'kv'].includes(field) || ![0, 1].includes(index) || !finite(value))
        return null;
    const range = tune[at][field];
    if (!Array.isArray(range))
        return null;
    const next = index === 0 ? [value, range[1]] : [range[0], value];
    if (!gainRange(next, field === 'kp'))
        return null;
    return tune.map((t, i) => (i === at ? { ...t, [field]: next } : t));
}

/** A `<tune>` for a joint that has none: bounds a factor of 4 either side of the gains it runs at (kv from 0). */
export function addTuneBounds(tune, joint, { kp, kv }) {
    if ((tune ?? []).some(t => t.joint === joint))
        return tune;
    const entry = { joint };
    if (finite(kp) && kp > 0)
        entry.kp = [+(kp / 4).toPrecision(3), +(kp * 4).toPrecision(3)];
    if (finite(kv) && kv > 0)
        entry.kv = [0, +(kv * 4).toPrecision(3)];
    if (!entry.kp && !entry.kv)
        entry.kp = [1, 10];
    return [...(tune ?? []), entry];
}

/**
 * The gain search of a failed step-response study (docs/formats.md § a step-response study: tuning): coordinate
 * descent over a fixed grid within each `<tune>`'s bounds, so the same study and machine try the same gains in the same
 * order every time. It starts at the gains the study runs at now (`start`: { <joint>: { kp, kv } }, each clamped into
 * its bounds), then for each round takes each tuned gain in turn (the joints in the order the study tunes them, kp
 * before kv), tries every grid value of it with the others held, and keeps the one nearest a pass (verdictDistance;
 * the first in grid order on a tie). It stops at the first pass, after a round that changed nothing, or at `maxRuns`.
 * `evaluate(gains)` runs the study at `gains` ([{ joint, kp, kv }]) → { pass, distance }.
 * → { gains, pass, distance, tried: [{ gains, pass, distance }], reason }.
 */
export async function searchGains(tune, start, evaluate, { points = 5, rounds = 3, maxRuns = 40 } = {}) {
    const axes = [];
    for (const t of tune)
        for (const f of ['kp', 'kv'])
            if (t[f])
                axes.push({ joint: t.joint, field: f, grid: gainGrid(t[f], points, f === 'kp'), range: t[f] });
    const current = Object.fromEntries(tune.map(t => [t.joint, { ...start[t.joint] }]));
    for (const a of axes)
        current[a.joint][a.field] = Math.min(a.range[1], Math.max(a.range[0], current[a.joint][a.field]));
    const tried = [], seen = new Map();
    const asList = g => tune.map(t => ({ joint: t.joint, kp: g[t.joint].kp, kv: g[t.joint].kv }));
    const key = g => JSON.stringify(asList(g));
    const run = async g => {
        const k = key(g);
        if (!seen.has(k)) {
            const r = await evaluate(asList(g));
            const entry = { gains: asList(g), pass: !!r.pass, distance: r.distance };
            seen.set(k, entry);
            tried.push(entry);
        }
        return seen.get(k);
    };
    let best = await run(current);
    if (best.pass)
        return { gains: best.gains, pass: true, distance: 0, tried, reason: 'the study passes at the gains it runs at now' };
    for (let r = 0; r < rounds; r++) {
        let moved = false;
        for (const a of axes) {
            for (const v of a.grid) {
                if (tried.length >= maxRuns)
                    return { gains: best.gains, pass: false, distance: best.distance, tried, reason: `no gains within the bounds passed in ${maxRuns} runs` };
                const g = structuredClone(current);
                g[a.joint][a.field] = v;
                const e = await run(g);
                if (e.distance < best.distance) {
                    best = e;
                    current[a.joint][a.field] = v;
                    moved = true;
                }
                if (e.pass)
                    return { gains: e.gains, pass: true, distance: 0, tried, reason: `the study passes at ${e.gains.map(x => `${x.joint} kp ${x.kp} kv ${x.kv}`).join(', ')}` };
            }
        }
        if (!moved)
            return { gains: best.gains, pass: false, distance: best.distance, tried, reason: 'no gain on the grid within the bounds comes nearer a pass' };
    }
    return { gains: best.gains, pass: false, distance: best.distance, tried, reason: `no gains within the bounds passed in ${rounds} rounds` };
}

/**
 * The machine with the gains a study runs it at: the study's `<gains>` for a joint it names, else the unit's
 * calibration (`calibration`: the `.calibration.tsx` document), else the definition's. → { model, gains: [{ joint, kp,
 * kv, from: 'study' | 'calibration' | 'definition' }] } for every joint a step moves.
 */
export function tunedModel(model, study, calibration = null) {
    const cal = effectiveCalibration(calibration), mine = new Map((study.gains ?? []).map(g => [g.joint, g]));
    const stepped = new Set((study.steps ?? []).map(s => s.joint));
    const gains = [];
    const joints = model.joints.map(j => {
        const g = mine.get(j.name), c = cal[j.name];
        const kp = g?.kp ?? c?.kp ?? j.kp, kv = g?.kv ?? c?.kv ?? j.kv;
        const from = g && (g.kp !== undefined || g.kv !== undefined) ? 'study' : c && (c.kp !== undefined || c.kv !== undefined) ? 'calibration' : 'definition';
        if (stepped.has(j.name))
            gains.push({ joint: j.name, kp, kv, from });
        return kp === j.kp && kv === j.kv ? j : { ...j, kp, kv };
    });
    return { model: { ...model, joints }, gains };
}

/**
 * One step of one joint (./sim-robots.js `stepRobot`): every joint at `start` (rad by name), the stepped one at
 * `from`; the machine holds that for STEP_HOLD_S, then the joint's target moves to `to` and it is watched for
 * `duration` s at `dt`, each sample stepped in `substeps` (gravity `gravity`, the base upright at the origin).
 * → { start: the angle it stepped from, samples: [{ t, q, qd }] (t s from the step; the first at 0),
 * torqueLimited: s, speedLimited: s, substeps }.
 */
export function simulateStep(model, { joint, from, to, duration, dt, start = {}, substeps = substepsFor(model, dt), gravity = [0, 0, -9.81] }) {
    const i = model.joints.findIndex(j => j.name === joint);
    if (i < 0)
        throw Error(`${model.name} has no joint ${joint}`);
    const q0 = model.joints.map(j => Math.min(j.hi, Math.max(j.lo, j.name === joint ? from : (start[j.name] ?? 0))));
    const state = robotState(model, q0), place = placement({ at: [0, 0, 0] });
    for (let k = 0, n = Math.round(STEP_HOLD_S / dt); k < n; k++)
        stepRobot(model, state, place, dt, gravity, null, substeps);
    const j = model.joints[i], startAngle = state.q[i], samples = [{ t: 0, q: startAngle, qd: state.qd[i] }];
    state.target[i] = to;
    let torqueLimited = 0, speedLimited = 0;
    for (let k = 1, n = Math.round(duration / dt); k <= n; k++) {
        const servo = j.kp * (to - state.q[i]) - j.kv * state.qd[i];
        if (Math.abs(servo) > j.maxTorque)
            torqueLimited += dt;
        stepRobot(model, state, place, dt, gravity, null, substeps);
        if (Math.abs(state.qd[i]) >= j.maxVelocity * (1 - 1e-9))
            speedLimited += dt;
        samples.push({ t: +(k * dt).toFixed(9), q: state.q[i], qd: state.qd[i] });
    }
    return { start: startAngle, samples, torqueLimited, speedLimited, substeps };
}

/**
 * The classical measures of a step response (`samples` from simulateStep, or a physical run's), relative to the angle
 * it stepped from (`start`) and its target (`to`): overshoot (% of the step past the target), rise time (s, from 10 %
 * to 90 % of the step; null when it never reaches 90 %), settling time (s: the first sample after the last one outside
 * `band` × the step around the target; null when the last sample is outside it), steady-state error (rad: the mean
 * distance from the target over the window's last 5 %).
 */
export function stepMetrics(samples, { start, to, band }) {
    const span = to - start, y = samples.map(s => (s.q - start) / span), tol = band * Math.abs(span);
    const first = f => samples[y.findIndex(f)]?.t ?? null;
    const t10 = first(v => v >= 0.1), t90 = first(v => v >= 0.9);
    let outside = -1;
    samples.forEach((s, k) => { if (Math.abs(s.q - to) > tol) outside = k; });
    const tail = samples.slice(Math.floor(samples.length * 0.95));
    const mean = tail.reduce((a, s) => a + s.q, 0) / tail.length;
    return {
        overshoot: Math.max(0, (Math.max(...y) - 1) * 100),
        riseTime: t10 !== null && t90 !== null ? t90 - t10 : null,
        settlingTime: outside === samples.length - 1 ? null : samples[outside + 1].t,
        steadyStateError: Math.abs(mean - to),
        peak: samples[y.indexOf(Math.max(...y))].q,
    };
}

/** Whether two measures of one quantity agree to within what the sample period can tell apart. */
function agrees(quantity, a, b, dt) {
    if (a === null || b === null)
        return a === b;
    const d = Math.abs(a - b);
    if (quantity === 'overshoot')
        return d <= Math.max(0.5, 0.02 * Math.abs(b));
    if (quantity === 'steadyStateError')
        return d <= Math.max(1e-4, 0.02 * Math.abs(b));
    return d <= Math.max(2 * dt, 0.02 * Math.abs(b));
}
const fmtQ = (q, v) => v === null ? 'none' : q === 'overshoot' ? `${v.toFixed(2)} %` : q === 'steadyStateError' ? `${v.toExponential(2)} rad` : `${(v * 1000).toFixed(1)} ms`;

/**
 * The verdict of a step-response sweep. `steps`: one entry per step, [{ step, fine, coarse, torqueLimited,
 * speedLimited, substeps }] where `fine` are the measures at twice the substeps of `coarse` (the criteria read `fine`);
 * `gains`: tunedModel's; `machine`: { name, source }. → { status, checks, criteria }.
 */
export function stepResponseVerdict(study, steps, { gains = [], machine = null, assumed = [] } = {}) {
    const { duration, dt } = stepWindow(study), checks = [];
    if (assumed.length)
        checks.push(checkRecord('assumptions', 'pass', `the study did not say, so the runner assumed: ${assumed.join('; ')}`));
    checks.push(checkRecord('units', (study.units ?? STEP_RESPONSE_UNITS) === STEP_RESPONSE_UNITS ? 'pass' : 'fail', `units ${study.units ?? `${STEP_RESPONSE_UNITS} (assumed)`}`));
    if (machine)
        checks.push(checkRecord('machine', 'pass', `${machine.name}: the servo model of its definition's dynamics${machine.source?.url ? ` (${machine.source.url})` : ''}; ${gains.map(g => `${g.joint} kp ${g.kp}, kv ${g.kv} from the ${g.from}`).join('; ')}`));
    for (const s of steps) {
        const id = s.step.id, diff = Object.keys(STEP_QUANTITIES).filter(q => !agrees(q, s.coarse[q], s.fine[q], dt));
        checks.push(checkRecord(`timestep:${id}`, diff.length ? 'fail' : 'pass', diff.length
            ? `with ${s.substeps} and ${s.substeps * 2} substeps a sample the measures differ (${diff.map(q => `${q} ${fmtQ(q, s.coarse[q])} → ${fmtQ(q, s.fine[q])}`).join('; ')}): they are numbers of the integration, not of the machine; make dt smaller`
            : `with ${s.substeps} and ${s.substeps * 2} substeps a sample the measures agree (overshoot ${fmtQ('overshoot', s.coarse.overshoot)} → ${fmtQ('overshoot', s.fine.overshoot)}, settling ${fmtQ('settlingTime', s.coarse.settlingTime)} → ${fmtQ('settlingTime', s.fine.settlingTime)})`, { value: s.substeps * 2 }));
        const settled = s.fine.settlingTime !== null && s.fine.settlingTime <= 0.9 * duration;
        checks.push(checkRecord(`window:${id}`, settled ? 'pass' : 'unknown', settled
            ? `settled at ${fmtQ('settlingTime', s.fine.settlingTime)}, within the first 90 % of the ${duration} s window`
            : `${s.fine.settlingTime === null ? 'it had not settled at the end' : `it settled only at ${fmtQ('settlingTime', s.fine.settlingTime)}, in the last 10 %`} of the ${duration} s window: the steady state is not seen, so lengthen <response duration>`));
        const samplesInRise = s.fine.riseTime === null ? null : s.fine.riseTime / dt;
        checks.push(checkRecord(`resolution:${id}`, samplesInRise === null ? 'unknown' : samplesInRise >= 5 ? 'pass' : 'fail', samplesInRise === null
            ? 'it never reached 90 % of the step, so the rise was not sampled'
            : `${Math.round(samplesInRise)} samples in the rise${samplesInRise >= 5 ? '' : ': fewer than 5, so the rise time is a number of dt; make dt smaller'}`));
        const limited = s.torqueLimited > 0 || s.speedLimited > 0;
        checks.push(checkRecord(`saturation:${id}`, 'pass', limited
            ? `the servo ran at its limit (torque for ${(s.torqueLimited * 1000).toFixed(0)} ms, speed for ${(s.speedLimited * 1000).toFixed(0)} ms): this response is the limited machine's, and a smaller step may respond otherwise`
            : 'the servo stayed within its torque and speed limits: the response is the linear loop\'s', { value: +(s.torqueLimited + s.speedLimited).toFixed(6) }));
    }
    const criteria = [];
    for (const c of study.criteria ?? [])
        for (const s of steps.filter(x => !c.step || x.step.id === c.step)) {
            const value = s.fine[c.quantity], unit = STEP_QUANTITIES[c.quantity], record = { id: c.id, step: s.step.id, quantity: c.quantity, limit: c.limit };
            if (!Object.hasOwn(STEP_QUANTITIES, c.quantity) || !finite(c.limit)) {
                criteria.push({ ...record, status: 'unknown', detail: `${c.quantity} ≤ ${c.limit} is not a criterion of a step-response study` });
                continue;
            }
            if (value === null || value === undefined) {
                // Not settled (or not risen) within the window: longer than the window, so over a limit shorter than it.
                const over = c.limit < duration;
                criteria.push({ ...record, status: over ? 'fail' : 'unknown', detail: `${c.quantity === 'riseTime' ? 'it never reached 90 % of the step' : 'it did not settle'} within ${duration} s${over ? `, so it is over ${c.limit} ${unit}` : ''}` });
                continue;
            }
            const holds = value <= c.limit;
            criteria.push({ ...record, value, status: holds ? 'pass' : 'fail', detail: `${fmtQ(c.quantity, value)} ${holds ? '≤' : '>'} ${c.limit} ${unit}` });
        }
    const all = [...checks, ...criteria];
    const status = all.some(c => c.status === 'fail') ? 'fail' : all.some(c => c.status === 'unknown') || !criteria.length ? 'unknown' : 'pass';
    return { status, checks, criteria };
}

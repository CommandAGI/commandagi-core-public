/**
 * The validation planner (docs/formats.md § studies: the validation planner; docs/engineering.md § studies): which
 * studies a design needs, in what order, and what to do with their results. Pure: the caller reads the folder and
 * runs what the plan says (packages/runtime/local-host/validate.mjs).
 *
 * A design is the files of one folder: its parts (`.3d.tsx`), the studies that name them (`.study.tsx`, any kind), the
 * setups that make them (`.slice.tsx`, `.cam.tsx`) and each study's newest sweep (its `evidence/checks.json`). The plan
 * is one entry per study or part that needs something, each with its reason:
 *
 *   complete   the study cannot run as written (studyProblems): what it lacks
 *   run        the study never ran
 *   rerun      the study or its part changed since its newest sweep
 *   revise     the newest sweep failed and the study names parameters to revise (`<revise parameter min max>`): the
 *              planner changes them in the part's code and runs again until the criteria hold or the bounds are spent
 *   tune       a step-response study's newest sweep failed and it names `<tune joint kp kv>` bounds: the planner
 *              searches the gains (studies.js searchGains), each candidate a run, and proposes what passes as a change
 *              of the unit's calibration file; it never writes the calibration itself
 *   fix        the newest sweep did not pass and nothing may be revised: what failed, where, and what would change it
 *   draft      a part that will be made, or that has a structural material, has no structural study: a draft of one
 *   current    the newest sweep passed on the files as they are
 *
 * Other kinds of study (DFM, flow) join through `registerKindPlanner` (their own `needs`) and the host's runner
 * registry; their sweeps write the same `evidence/checks.json`, so this file reads every kind's verdict the same way.
 */
import { studyProblems, studyMaterial, STUDY_UNITS, STEP_RESPONSE, STEP_QUANTITIES } from './studies.js';
import { ARM_QUANTITIES } from './arm-design.js';

const kindPlanners = new Map();

/**
 * Add the planning rule of a kind of study (`needs(design)` → [{ kind, part, action, reason, draft? }]). A kind's own
 * studies are planned here like any other (complete, run, rerun, revise, fix, current); `needs` adds what only the
 * kind knows, such as a print study for a part a slicing setup names.
 */
export function registerKindPlanner(kind, { needs }) {
    if (typeof needs !== 'function')
        throw Error(`the planner of kind ${kind} needs a needs(design) function`);
    kindPlanners.set(kind, { needs });
}

/** A coarsest mesh size for a draft: half the part's thinnest extent, rounded to one significant digit, 0.5 to 20 mm. */
export function draftMeshSize(bounds) {
    if (!bounds?.min || !bounds?.max)
        return null;
    const thin = Math.min(...bounds.max.map((v, i) => v - bounds.min[i]).filter(x => x > 0));
    if (!Number.isFinite(thin))
        return null;
    const h = Math.min(20, Math.max(0.5, thin / 2));
    return Number(h.toPrecision(1));
}

/** The draft of a structural study of a part: what the planner knows, and nothing it would have to guess. */
export function draftStudy(part) {
    const grade = part.bodies?.map(b => b.material).find(Boolean);
    const size = draftMeshSize(part.bounds);
    return {
        kind: 'structural',
        part: part.path.split('/').pop(),
        units: STUDY_UNITS,
        ...(grade ? { material: { grade } } : {}),
        mesh: { order: 2, ...(size ? { size } : {}), refine: [1, 0.7, 0.5] },
    };
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether a sweep no longer holds: it kept no inputs, or a file it ran on changed, or (a structural or flow study) a
 * part its part imports changed, or (a structural study) the material row it used is not the table's row now. A sweep
 * from before it kept the imports or the row cannot say what it read, so it is stale. Other rows of the table are not
 * inputs.
 */
const stale = (latest, versions, s, tables) => {
    const { path: studyPath, partPath, study } = s, kind = study?.kind ?? 'structural';
    if (!latest?.inputs || latest.inputs.study?.id !== versions[studyPath] || latest.inputs.part?.id !== versions[partPath])
        return true;
    if (kind !== 'structural' && kind !== 'flow')
        return false;
    if (!sameJson(latest.inputs.imports, s.imports ?? []))
        return true;
    if (kind !== 'structural')
        return false;
    try {
        const kept = latest.inputs.material;
        return !kept || !sameJson(kept, studyMaterial(study.material, tables));
    }
    catch {
        return true;
    }
};

/** What a failed or unknown sweep says to change: each failed criterion and check, with where it is. */
export function findings(latest) {
    const out = [];
    for (const c of latest?.criteria ?? [])
        if (c.status !== 'pass')
            out.push({ what: `criterion ${c.id}${c.loadCase ? ` (${c.loadCase})` : c.step ? ` (step ${c.step})` : ''}`, status: c.status, detail: c.detail, ...(c.at ? { at: c.at } : {}), change: Object.hasOwn(STEP_QUANTITIES, c.quantity ?? '') ? 'tune the joint\'s gains: <gains> to try them, or <tune joint kp kv> bounds for the planner to search' : Object.hasOwn(ARM_QUANTITIES, c.quantity ?? '') ? 'no variant meets it: widen the <vary> values, add a <vary>, or ask less of the workspace or the payload' : c.status === 'fail' ? (c.quantity?.startsWith('vonMises') ? `lower the stress near (${(c.at ?? []).map(x => Number(x).toFixed(1)).join(', ')}): more section there, a larger radius at a corner, or a stronger grade` : 'stiffen the part: more section along the load path, or a stiffer grade') : 'make the criterion computable (see its detail)' });
    for (const c of latest?.checks ?? [])
        if (c.status !== 'pass')
            out.push({ what: `check ${c.id}`, status: c.status, detail: c.detail, ...(c.where?.at ? { at: c.where.at } : {}), change: c.where?.near === 're-entrant edge' ? 'model the corner\'s radius: a fillet on that edge' : c.correction ?? 'make the study answerable (see its detail)' });
    return out;
}

/**
 * The plan of a design → [{ kind, study?, part, action, reason, problems?, findings?, revise?, draft? }], studies first
 * (in path order), then the parts that need a study, then what the kinds' planners add.
 *
 * design: {
 *   parts: [{ path, bounds?, bodies?: [{ id, material? }], madeBy?: [{ path, process: 'print' | 'mill' }] }],
 *   studies: [{ path, study, partPath, imports?: [{ ref, id }] (every part the part imports), latest?: the newest sweep's checks.json (with inputs: { study: { id }, part: { id }, imports, material }) }],
 *   versions: { [path]: content id }, tables: materials tables along the folder's search path
 * }
 */
export function planValidation(design) {
    const plan = [];
    const studied = new Set();
    for (const s of [...design.studies].sort((a, b) => a.path.localeCompare(b.path))) {
        // A study whose code does not run (a kind this computer has no vocabulary for, an error in the file).
        if (s.error) {
            plan.push({ kind: s.study?.kind ?? null, study: s.path, part: s.partPath || null, action: 'complete', reason: `the study does not run: ${s.error}` });
            continue;
        }
        const kind = s.study?.kind ?? 'structural';
        if (kind === 'structural')
            studied.add(s.partPath);
        const base = { kind, study: s.path, part: s.partPath };
        if (kind === 'structural') {
            // The part's bounds, when the design read them (the host observes each part with the 3D kernel): a region
            // outside its part fails `complete` before anyone runs the study, as the study page's checks do.
            const bounds = (design.parts ?? []).find(p => p?.path === s.partPath && p.bounds)?.bounds;
            const problems = studyProblems(s.study, design.tables ?? [], bounds ? { bounds } : {}).filter(c => c.status !== 'pass');
            if (problems.length) {
                plan.push({ ...base, action: 'complete', reason: `the study cannot run as written: ${problems.map(p => p.detail).join('; ')}`, problems });
                continue;
            }
        }
        if (!s.latest) {
            plan.push({ ...base, action: 'run', reason: 'the study never ran' });
            continue;
        }
        if (stale(s.latest, design.versions ?? {}, s, design.tables ?? [])) {
            plan.push({ ...base, action: 'rerun', reason: 'the study, its part, a part it imports or its material row changed since its newest sweep' });
            continue;
        }
        if (s.latest.status === 'pass') {
            plan.push({ ...base, action: 'current', reason: 'the newest sweep passed on the files as they are' });
            continue;
        }
        const f = findings(s.latest);
        if (s.latest.status === 'fail' && kind === STEP_RESPONSE && (s.study.tune ?? []).length)
            plan.push({ ...base, action: 'tune', reason: `the newest sweep failed (${f.map(x => x.what).join(', ')}); the study may search ${s.study.tune.map(t => [t.kp ? `${t.joint} kp in [${t.kp.join(', ')}]` : null, t.kv ? `${t.joint} kv in [${t.kv.join(', ')}]` : null].filter(Boolean).join(', ')).join(', ')}`, tune: s.study.tune, findings: f });
        else if (s.latest.status === 'fail' && (s.study.revise ?? []).length && !(s.latest.checks ?? []).some(c => c.status === 'fail' && !c.id.startsWith('convergence')))
            plan.push({ ...base, action: 'revise', reason: `the newest sweep failed (${f.map(x => x.what).join(', ')}); the study may revise ${s.study.revise.map(r => `${r.parameter} in [${r.min}, ${r.max}]`).join(', ')}`, revise: s.study.revise, findings: f });
        else
            plan.push({ ...base, action: 'fix', reason: `the newest sweep says ${s.latest.status}: ${f.map(x => x.what).join(', ') || 'no finding'}`, findings: f });
    }
    for (const part of [...design.parts].sort((a, b) => a.path.localeCompare(b.path))) {
        if (studied.has(part.path))
            continue;
        const made = part.madeBy ?? [];
        const grade = part.bodies?.map(b => b.material).find(Boolean);
        if (!made.length && !grade)
            continue;
        const why = made.length ? `it will be made (${made.map(m => `${m.process}: ${m.path.split('/').pop()}`).join(', ')}) and no study checks that it carries its loads` : `it is ${grade}, a structural material, and no study checks that it carries its loads`;
        plan.push({ kind: 'structural', part: part.path, action: 'draft', reason: `${why}: a structural study names its fixtures, loads and criteria`, draft: draftStudy(part) });
    }
    for (const [kind, p] of kindPlanners)
        for (const need of p.needs(design) ?? [])
            plan.push({ kind, ...need });
    return plan;
}

/**
 * The next value of a revised parameter: bisection between the largest value that failed and the smallest that passed
 * (`tried`: [{ value, pass }]), or the bound first. A larger value is assumed to be stronger (a thickness, a radius);
 * a parameter whose larger value is weaker says so with min > max. A parameter that must be neither too large nor too
 * small passes at neither end, so it is searched by `searchInside` instead (`searchRevisions`), which finds the values
 * inside the range. → { value } or { done, value?, reason }.
 */
export function nextRevision(revise, tried, { tolerance } = {}) {
    const up = revise.max >= revise.min;
    const lo = Math.min(revise.min, revise.max), hi = Math.max(revise.min, revise.max);
    const tol = tolerance ?? Math.max((hi - lo) / 64, 1e-6);
    const stronger = (a, b) => up ? a > b : a < b;
    const passing = tried.filter(t => t.pass).map(t => t.value), failing = tried.filter(t => !t.pass).map(t => t.value);
    const bound = up ? hi : lo;
    if (!tried.some(t => t.value === bound) && !passing.length)
        return { value: bound };
    if (!passing.length)
        return { done: true, reason: `the criteria fail even at ${revise.parameter} = ${bound}, the bound the study allows` };
    const best = passing.reduce((a, b) => stronger(a, b) ? b : a);
    const worst = failing.length ? failing.reduce((a, b) => stronger(a, b) ? a : b) : (up ? lo : hi);
    if (!failing.length && tried.some(t => t.value === worst))
        return { done: true, value: best, reason: `${revise.parameter} = ${best} passes` };
    if (Math.abs(best - worst) <= tol)
        return { done: true, value: best, reason: `${revise.parameter} = ${best} passes; ${worst} failed (within ${tol})` };
    return { value: Number(((best + worst) / 2).toPrecision(6)) };
}

/** The unit of a parameter's range: one end failing and the other passing are told apart to a 1/64 of it. */
const toleranceOf = (revise) => {
    const lo = Math.min(revise.min, revise.max), hi = Math.max(revise.min, revise.max);
    return Math.max((hi - lo) / 64, 1e-6);
};

/**
 * The values inside a parameter's range that are tried when the bound where it is strongest fails, in the order tried:
 * the middle, then the middle of each half (`1/2, 1/4, 3/4, …`). A parameter that must be neither too large nor too
 * small passes somewhere inside the range, and its passing values lie around the middle as often as not.
 */
function probesInside(revise, count = 3) {
    const lo = Math.min(revise.min, revise.max), hi = Math.max(revise.min, revise.max);
    const out = [];
    let gaps = [[lo, hi]];
    for (let i = 0; i < count; i++) {
        const [a, b] = gaps[0];
        const mid = Number(((a + b) / 2).toPrecision(6));
        gaps = [...gaps.slice(1), [a, mid], [mid, b]];
        if (mid > lo && mid < hi)
            out.push(mid);
    }
    return out;
}

/** Bisect from a value that passes (`from`) toward a value that fails (`toward`): the passing value nearest `toward`. */
async function edgeOf(from, toward, tol, pass, spent = () => false) {
    let p = from, f = toward;
    while (Math.abs(p - f) > tol && !spent()) {
        const mid = Number(((p + f) / 2).toPrecision(6));
        if (mid === p || mid === f)
            break;
        if (await pass(mid))
            p = mid;
        else
            f = mid;
    }
    return p;
}

/**
 * A parameter that fails at the bound where it is strongest, searched inside its range: the probes are tried (the
 * middle first), and the first that passes settles which kind of parameter it is.
 *
 *   - The bound where it is weakest passes too: a larger value is still the stronger one (the bound failed only because
 *     the passing values are higher up), so the weakest value that passes is kept, as for any parameter.
 *   - Neither end passes: the parameter must be neither too large nor too small, so its passing values are an interval
 *     inside the range. Both edges of that interval are bisected and its middle is kept: the value with the most margin
 *     on both sides.
 *
 * `pass(value)` runs the study at that value and says whether the criteria hold. → { value, kind: "weakest" | "middle",
 * lowest?, highest?, probes } or null (nothing that was tried passes; the caller's reason says what was tried).
 */
async function searchInside(revise, pass, { probes = 3, spent = () => false } = {}) {
    const tolerance = toleranceOf(revise);
    const lo = Math.min(revise.min, revise.max), hi = Math.max(revise.min, revise.max);
    const strong = revise.max >= revise.min ? hi : lo, weak = strong === hi ? lo : hi;
    const tried = probesInside(revise, probes);
    let anchor = null;
    for (const v of tried) {
        if (spent())
            return null;
        if (await pass(v)) {
            anchor = v;
            break;
        }
    }
    if (anchor === null)
        return null;
    if (spent() || (await pass(weak))) {
        const value = await edgeOf(anchor, weak, tolerance, pass, spent);
        return { value, kind: 'weakest', probes: tried };
    }
    const lowest = await edgeOf(anchor, weak, tolerance, pass, spent);
    const highest = await edgeOf(anchor, strong, tolerance, pass, spent);
    return { value: Number(((lowest + highest) / 2).toPrecision(6)), kind: 'middle', lowest, highest, probes: tried };
}

/** What a search inside a range found, said in one sentence for the plan's reason. */
function insideReason(revise, found) {
    const lo = Math.min(revise.min, revise.max), hi = Math.max(revise.min, revise.max);
    return found.kind === 'middle'
        ? `${revise.parameter} = ${found.value} passes: it must be neither too large nor too small, and ${found.lowest} to ${found.highest} passes`
        : `${revise.parameter} = ${found.value} passes: the criteria fail at ${revise.max >= revise.min ? hi : lo}, where it is strongest, because its passing values are lower`;
}

/**
 * The weakest value of one parameter that still passes, with every other parameter held at what it has now (`from`
 * passes): bisection from `from` down to the bound the study allows. It is what a later pass uses, where a neighbour
 * has moved since this parameter was last cut.
 */
async function weakestFrom(revise, from, run) {
    const weak = revise.max >= revise.min ? Math.min(revise.min, revise.max) : Math.max(revise.min, revise.max);
    return edgeOf(from, weak, toleranceOf(revise), run);
}

/**
 * The search over every parameter a study may revise (`<revise>` elements), with `evaluate(values) → { pass }` setting
 * the values and running the study. One parameter: `nextRevision` from the value it has. Several: all at the bound
 * that is stronger first, then each in the order the study names them is bisected with the others held, so the first
 * named keeps the least change to it that the later ones' strength allows. A later cut can make an earlier one too
 * strong (two parameters that trade against each other trade their strength): each parameter is then cut again, in the
 * order named, whenever a neighbour has moved since its last cut, until no value moves (`maxPasses` bounds the rounds,
 * `maxRuns` the study runs).
 *
 * A parameter is not always monotone: one that must be neither too large nor too small fails at both ends and passes
 * only inside the range. When the set fails at the bounds where every parameter is strongest, each parameter is
 * searched inside its range in turn (`searchInside`), and a value found there is kept the way the search keeps any
 * other; when that leaves the set passing, the cutting goes on from there. → { values, tried: [{ values, pass }],
 * reason, unchanged? }.
 */
export async function searchRevisions(revises, start, evaluate, { maxRuns = 64, maxPasses = 4 } = {}) {
    const tried = [];
    const run = async values => {
        const r = await evaluate({ ...values });
        tried.push({ values: { ...values }, pass: !!r.pass });
        return !!r.pass;
    };
    const bound = r => r.max >= r.min ? r.max : r.min;
    const spent = () => tried.length >= maxRuns;
    /** How each parameter was searched inside its range, when it was: a two-sided one is searched again that way. */
    const kinds = new Map();
    let values = { ...start };
    const reasons = [];
    if (revises.length === 1) {
        const r = revises[0], seen = [{ value: start[r.parameter], pass: false }];
        let next = nextRevision(r, seen), last;
        while (!next.done && !spent()) {
            const v = next.value, pass = await run({ ...values, [r.parameter]: v });
            if (pass)
                last = v;
            seen.push({ value: v, pass });
            next = nextRevision(r, seen);
        }
        let found = null;
        // Nothing passed at the bound where the parameter is strongest, and it may be neither too large nor too small.
        if (next.done && next.value === undefined && !spent())
            found = await searchInside(r, async v => run({ ...values, [r.parameter]: v }), { spent });
        if (found) {
            kinds.set(r.parameter, found.kind);
            values[r.parameter] = found.value;
            reasons.push(insideReason(r, found));
        }
        else {
            reasons.push(next.done ? next.reason : `the search stopped after ${maxRuns} runs`);
            if (next.done ? next.value !== undefined : last !== undefined)
                values[r.parameter] = next.done ? next.value : last;
        }
    }
    else {
        const strongest = Object.fromEntries(revises.map(r => [r.parameter, bound(r)]));
        if (await run(strongest))
            values = strongest;
        else {
            // The bounds where every parameter is strongest failed. A parameter that must be neither too large nor too
            // small fails at its bound: each is searched inside its range in turn, with the others where they stand.
            values = { ...strongest };
            const inside = [];
            for (const r of revises) {
                const found = await searchInside(r, async v => run({ ...values, [r.parameter]: v }), { spent });
                if (!found)
                    continue;
                kinds.set(r.parameter, found.kind);
                values[r.parameter] = found.value;
                inside.push(insideReason(r, found));
            }
            if (!inside.length || !(await run(values)))
                return { values: { ...start }, tried, unchanged: true, reason: `${inside.length ? `${inside.join('; ')}; but` : 'the criteria fail'} with ${revises.map(r => `${r.parameter} = ${bound(r)}`).join(' and ')}, the bounds the study allows, and at every value probed inside them: nothing the study allows passes` };
            reasons.push(...inside);
        }
        // The other parameters' values at the moment this one was cut: a change to them is what makes its cut stale.
        const others = r => JSON.stringify(Object.entries(values).filter(([k]) => k !== r.parameter));
        const cut = new Map();
        for (const r of revises) {
            // A parameter that passed at neither end keeps the middle of its passing interval: cutting it down would
            // find the interval's low edge, the value with no margin on that side.
            if (kinds.get(r.parameter) === 'middle') {
                cut.set(r.parameter, others(r));
                continue;
            }
            const seen = [{ value: values[r.parameter], pass: true }];
            let next = nextRevision(r, seen), last = values[r.parameter];
            while (!next.done && !spent()) {
                const v = next.value, pass = await run({ ...values, [r.parameter]: v });
                if (pass)
                    last = v;
                seen.push({ value: v, pass });
                next = nextRevision(r, seen);
            }
            // Out of runs, the value kept is the last one that passed: a nextRevision candidate was never tried.
            values[r.parameter] = next.done ? next.value : last;
            cut.set(r.parameter, others(r));
            reasons.push(next.done ? next.reason : `${r.parameter} = ${last} (the search ran out of runs)`);
        }
        let again = 0;
        for (let pass = 0; pass < maxPasses && !spent(); pass++) {
            let moved = false;
            for (const r of revises) {
                if (cut.get(r.parameter) === others(r))
                    continue;
                const runIt = async v => run({ ...values, [r.parameter]: v });
                // A parameter that passed at neither end is searched inside its range again: its neighbours' values
                // decide where that range's passing interval is.
                const researched = kinds.get(r.parameter) === 'middle' ? await searchInside(r, runIt, { spent }) : null;
                const weak = researched ? researched.value : await weakestFrom(r, values[r.parameter], runIt);
                cut.set(r.parameter, others(r));
                if (weak !== values[r.parameter]) {
                    values[r.parameter] = weak;
                    moved = true;
                }
            }
            if (!moved)
                break;
            again++;
        }
        if (again)
            reasons.push(`the parameters trade against each other: cut again ${again === 1 ? 'once' : `${again} times`} until none moved`);
        if (spent())
            reasons.push(`the search stopped after ${maxRuns} runs`);
    }
    const unchanged = revises.every(r => values[r.parameter] === start[r.parameter]);
    return { values, tried, ...(unchanged ? { unchanged: true } : {}), reason: reasons.join('; ') };
}

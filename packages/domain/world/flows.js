/**
 * A process flow in code (`<name>.flow.tsx`, docs/formats.md § a process flow): the ordered steps that make one thing,
 * the tools they visit, their recipe parameters with units, and the measurements taken in the process. One pure check
 * on every surface (`commandagi check`, a requirement's `verifiedBy`, the editor); the caller gives the same `io` as
 * systems.js (`read`, `run`).
 *
 * The same document with action steps is a workflow (`docs/workflows.md`). A run of one (local-host/workflows.mjs)
 * takes its steps from `workflowOrder`, binds its values with `substitute` at the edge that acts, writes each step's
 * records on `WORKFLOW_STEPS`, and judges an `<expect>` with `observationHolds`; `scrub` keeps a value the run must
 * hold out of what it writes.
 *
 * The roll-up is the flow's labour: each work step's minutes at its rate (the step's, else its tool's), its setup apart,
 * and each tool's visits. A step's `<visit tool minutes>` is one more tool the step goes to: its minutes at its rate
 * (the visit's, else its tool's, else the step's) and one visit of that tool, inside the one step. A made part whose `make.flow` names the flow is priced by this roll-up, so its time is
 * stated once (docs/formats.md § logistics).
 */
import { within } from './addresses.js';
import { refPath, splitRef, unitOf } from './systems.js';

export const FLOW = /\.flow\.(?:[jt]sx|py|rs)$/i;
const THREED = /\.3d\.(?:[jt]sx|py|rs)$/i;
const DEFINITION = /(^|\/)definition\.(?:[jt]sx|py|rs)$/i;

/**
 * Units a recipe or an in-process measurement states that systems.js does not convert: pressure, gas flow, rotation,
 * dose, temperature in °C, fractions. Known by name only; nothing here converts them.
 */
const RECIPE_UNITS = new Set([
    'nm', 'µm', 'Å', 'Pa', 'kPa', 'MPa', 'bar', 'mbar', 'Torr', 'mTorr', 'psi', 'atm', 'sccm', 'slm', 'L/min', 'mL/min',
    '°C', 'degC', 'rpm', 'L', 'mL', 'uL', 'µL', 'J', 'mJ', 'mJ/cm2', 'mJ/cm²', 'uC/cm2', 'µC/cm²', 'cm-2', 'cm⁻²', 'W/cm2',
    'mW/cm2', 'mW/cm²', 'nm/min', 'nm/s', 'Å/s', 'um/min', 'mm/s', 'mm/min', 'keV', 'eV', '%', 'ppm', 'ohm/sq', 'Ω/sq', 'Ω',
    'mΩ', 'kΩ', 'pH', 'g/L', 'mol/L', 'M',
]);
/** Whether a unit is one this knows: systems.js's (they convert) or a recipe's (named only). */
export const knownUnit = u => typeof u === 'string' && (!!unitOf(u) || RECIPE_UNITS.has(u));

const round = (v, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
const verdictOf = findings => findings.some(f => f.severity === 'error') ? 'fail' : findings.some(f => f.severity === 'unknown') ? 'unknown' : 'pass';
/** A work step takes time on a tool; a note, an action and a call do not (an action's time is its own `minutes`). */
const isWork = s => s.kind === undefined || s.kind === 'work';

/** The step kinds that act on a channel or call another workflow (the SDKs' `FLOW_ACTION_KINDS`). */
const ACTION_KINDS = new Set(['message', 'command', 'computer', 'robot', 'chain', 'workflow', 'decision', 'agent']);

/** What a 3D document declares by its id, name or part number (an `<item>`, a `<body>`, a feature), or null. */
function declaredIn(graph, id) {
    const nodes = Object.values(graph?.nodes ?? {});
    const items = nodes.filter(n => n.type === '3d.items').flatMap(n => n.inputs?.value ?? []);
    const item = items.find(it => it.id === id || it.name === id || it.engineering?.partNumber === id);
    if (item)
        return { kind: 'item', id: item.id, name: item.name };
    for (const n of nodes.filter(n => n.type === '3d.bodyMeta'))
        for (const [key, meta] of Object.entries(n.inputs ?? {}))
            if (key === id || meta?.name === id || meta?.engineering?.partNumber === id)
                return { kind: 'body', id: key, name: meta?.name ?? key };
    const feature = nodes.find(n => n.id === id && !n.type.startsWith('3d.'));
    return feature ? { kind: 'feature', id: feature.id, name: feature.label ?? feature.id } : null;
}

/**
 * What a ref names (a tool's, or the flow's `of`) → null when it is read and found, else a finding's
 * { rule, severity, message }. A device definition must be one; a 3D document's `#<id>` must be one of its items, bodies
 * or features. An address is read by the host that holds it, not here: a warning.
 */
async function refProblem(io, from, ref, what) {
    let at;
    try {
        at = refPath(from, ref);
    }
    catch (e) {
        return { rule: 'not-read', severity: 'warning', message: `${what} ${ref} is not read here: ${e.message}` };
    }
    const { fragment } = splitRef(ref);
    if (await io.read(at) === null)
        return { rule: 'missing-ref', severity: 'error', message: `${what} ${ref}: ${at} does not exist` };
    let out;
    try {
        out = await io.run(at);
    }
    catch (e) {
        return { rule: 'missing-ref', severity: 'error', message: `${what} ${ref}: ${e.message}` };
    }
    if (DEFINITION.test(at))
        return out?.document?.format === 'device' ? null : { rule: 'missing-ref', severity: 'error', message: `${what} ${ref}: ${at} declares ${out?.document?.format ?? 'no document'}, not a device definition` };
    if (THREED.test(at)) {
        if (!fragment)
            return null;
        return declaredIn(out?.graph, fragment) ? null : { rule: 'missing-ref', severity: 'error', message: `${what} ${ref}: ${at} declares no item, body or feature ${fragment}` };
    }
    return { rule: 'not-read', severity: 'unknown', message: `${what} ${ref} is neither a device definition nor a 3D document (<file>.3d.tsx#<item or body>)` };
}

/** The labour of a flow's steps: minutes, setup, cost by currency, the steps no rate prices, each tool's visits, the measurements. */
export function rollUpFlow(flow) {
    const tools = new Map((flow.tools ?? []).map(t => [t.id, t]));
    const cost = {}, setupCost = {}, unpriced = [], visits = new Map();
    let minutes = 0, setupMinutes = 0;
    const measurements = [];
    for (const s of flow.steps ?? []) {
        for (const m of s.measures ?? [])
            measurements.push({ step: s.id, ...m });
        if (!isWork(s))
            continue;
        // The step's own tool, then each tool it visits besides: each is time at a rate and one visit of its tool.
        const legs = [{ tool: s.tool, minutes: s.minutes, setupMinutes: s.setupMinutes, ratePerHour: s.ratePerHour, currency: s.currency }, ...(s.visits ?? []).map(v => ({ ...v, ratePerHour: v.ratePerHour ?? tools.get(v.tool)?.ratePerHour ?? s.ratePerHour, currency: v.currency ?? tools.get(v.tool)?.currency ?? s.currency }))];
        let priced = true;
        for (const leg of legs) {
            const tool = leg.tool ? tools.get(leg.tool) : undefined;
            const m = leg.minutes ?? 0, setup = leg.setupMinutes ?? 0;
            minutes += m;
            setupMinutes += setup;
            const rate = leg.ratePerHour ?? tool?.ratePerHour, currency = leg.currency ?? tool?.currency;
            if (m + setup > 0) {
                if (rate === undefined || !currency)
                    priced = false;
                else {
                    cost[currency] = (cost[currency] ?? 0) + m / 60 * rate;
                    if (setup)
                        setupCost[currency] = (setupCost[currency] ?? 0) + setup / 60 * rate;
                }
            }
            if (leg.tool) {
                const v = visits.get(leg.tool) ?? { tool: leg.tool, ...(tool?.name ? { name: tool.name } : {}), ...(tool?.ref ? { ref: tool.ref } : {}), visits: 0, minutes: 0, steps: [] };
                v.visits++;
                v.minutes = round(v.minutes + m);
                v.steps.push(s.id);
                visits.set(leg.tool, v);
            }
        }
        if (!priced)
            unpriced.push(s.id);
    }
    const rounded = o => Object.fromEntries(Object.entries(o).map(([c, v]) => [c, round(v)]));
    return {
        steps: (flow.steps ?? []).filter(isWork).length, minutes: round(minutes), setupMinutes: round(setupMinutes),
        cost: rounded(cost), setupCost: rounded(setupCost), unpriced, toolVisits: [...visits.values()], measurements,
    };
}

/**
 * Check one flow (`path`, relative to the root) → { file, kind: 'flow', name, of, status, findings, rollup }. Each
 * finding names its step, tool or measure.
 */
export async function checkFlow(path, io) {
    const text = await io.read(path);
    if (text === null)
        throw Error(`${path} does not exist`);
    const out = text.trim() ? await io.run(path) : null;
    if (text.trim() && out?.document?.format !== 'flow')
        throw Error(`${path} declares ${out?.document?.format ?? 'nothing'}, not flow`);
    const flow = out?.document?.document;
    if (!flow)
        return { file: path, kind: 'flow', status: 'unknown', reason: `${path} declares nothing yet`, findings: [], rollup: rollUpFlow({}) };
    const findings = [];
    const add = (where, f) => findings.push({ ...where, ...f });
    const steps = flow.steps ?? [];
    const stepIds = new Set(steps.map(s => s.id));
    const follows = new Map();
    for (const s of steps) {
        const at = { step: s.id };
        if (ACTION_KINDS.has(s.kind)) {
            if (s.kind === 'workflow' && typeof s.ref === 'string' && s.ref.trim()) {
                let target;
                try {
                    target = refPath(path, s.ref);
                }
                catch (e) {
                    add(at, { rule: 'not-read', severity: 'warning', message: `the step ${s.id}'s workflow ${s.ref} is not read here: ${e.message}` });
                }
                if (target === path)
                    add(at, { rule: 'workflow-itself', severity: 'error', message: `the step ${s.id} calls the workflow it is in: the call never ends` });
                else if (target) {
                    const text = await io.read(target);
                    if (text === null)
                        add(at, { rule: 'missing-ref', severity: 'error', message: `the step ${s.id}'s workflow ${s.ref}: ${target} does not exist` });
                    else if (text.trim()) {
                        let out;
                        try {
                            out = await io.run(target);
                        }
                        catch (e) {
                            add(at, { rule: 'missing-ref', severity: 'error', message: `the step ${s.id}'s workflow ${s.ref}: ${e.message}` });
                        }
                        if (out && out.document?.format !== 'flow')
                            add(at, { rule: 'missing-ref', severity: 'error', message: `the step ${s.id}'s workflow ${s.ref} declares ${out.document?.format ?? 'nothing'}, not a flow` });
                    }
                }
            }
            if (s.kind === 'chain' && typeof s.ref === 'string' && s.ref.trim()) {
                let target;
                try {
                    target = refPath(path, s.ref);
                }
                catch (e) {
                    add(at, { rule: 'not-read', severity: 'warning', message: `the step ${s.id}'s frozen chain ${s.ref} is not read here: ${e.message}` });
                }
                if (target) {
                    if (await io.read(target) === null)
                        add(at, { rule: 'missing-ref', severity: 'error', message: `the step ${s.id}'s frozen chain ${s.ref}: ${target} does not exist` });
                    else {
                        // A frozen chain is an ordinary skill whose one computer_act step carries its trajectory. Its
                        // own player validates the bounds before anything acts; here the check says what it read.
                        let out = null;
                        try {
                            out = await io.run(target);
                        }
                        catch (e) {
                            add(at, { rule: 'chain-not-read', severity: 'unknown', message: `the step ${s.id}'s frozen chain ${s.ref} is not read here: ${e.message}` });
                        }
                        const step0 = out?.document?.document?.steps?.find(st => st?.tool === 'computer_act');
                        if (out && !step0?.args?.trajectory)
                            add(at, { rule: 'chain-not-frozen', severity: 'unknown', message: `the step ${s.id}'s frozen chain ${s.ref} declares no trajectory: it is not a chain this host can play` });
                    }
                }
            }
        }
        const mine = typeof s.after === 'string' ? s.after.trim().split(/\s+/).filter(id => stepIds.has(id)) : [];
        if (mine.length) follows.set(s.id, mine);
    }
    // The graph the `after` edges make must be acyclic: a cycle has no first step to run.
    const state = new Map();
    const visit = (id, trail) => {
        if (state.get(id) === 'done') return null;
        if (state.get(id) === 'open') return [...trail.slice(trail.indexOf(id)), id];
        state.set(id, 'open');
        for (const next of follows.get(id) ?? []) {
            const found = visit(next, [...trail, id]);
            if (found) return found;
        }
        state.set(id, 'done');
        return null;
    };
    for (const id of stepIds) {
        const cycle = visit(id, []);
        if (cycle) {
            add({ step: cycle[0] }, { rule: 'after-cycle', severity: 'error', message: `the steps ${cycle.join(" follows ")} follow each other: no first step to run` });
            break;
        }
    }
    if (flow.of === undefined)
        add({}, { rule: 'no-of', severity: 'warning', message: 'the flow says not what it makes (of: a 3D document, or <file>#<item or body>)' });
    else {
        const p = await refProblem(io, path, flow.of, "the flow's of");
        if (p)
            add({}, p);
    }
    const tools = new Map((flow.tools ?? []).map(t => [t.id, t]));
    for (const t of flow.tools ?? []) {
        if (!t.ref) {
            add({ tool: t.id }, { rule: 'tool-no-ref', severity: 'warning', message: `the tool ${t.id} names no ref: nothing says which device or item it is` });
            continue;
        }
        const p = await refProblem(io, path, t.ref, `the tool ${t.id}'s ref`);
        if (p)
            add({ tool: t.id }, p);
    }
    let last = 0;
    const orders = new Set();
    for (const s of flow.steps ?? []) {
        const at = { step: s.id };
        if (s.order !== undefined) {
            if (orders.has(s.order))
                add(at, { rule: 'order', severity: 'error', message: `the step ${s.id} has the order ${s.order} of another step` });
            else if (s.order <= last)
                add(at, { rule: 'order', severity: 'error', message: `the step ${s.id} has the order ${s.order}, after a step of order ${last}: the steps are written in their order` });
            orders.add(s.order);
            last = Math.max(last, s.order);
        }
        if (s.tool !== undefined && !tools.has(s.tool))
            add(at, { rule: 'unknown-tool', severity: 'error', message: `the step ${s.id} names the tool ${s.tool}, which the flow does not declare (<tool id="${s.tool}">)` });
        for (const v of s.visits ?? []) {
            if (!tools.has(v.tool))
                add({ ...at, tool: v.tool }, { rule: 'unknown-tool', severity: 'error', message: `the step ${s.id} visits the tool ${v.tool}, which the flow does not declare (<tool id="${v.tool}">)` });
            if (v.minutes === undefined)
                add({ ...at, tool: v.tool }, { rule: 'no-time', severity: 'error', message: `the step ${s.id}'s visit to ${v.tool} says not how long it takes (minutes; 0 for none)` });
        }
        if (isWork(s)) {
            if (s.minutes === undefined)
                add(at, { rule: 'no-time', severity: 'error', message: `the step ${s.id} says not how long it takes (minutes; 0 for none)` });
            if (!s.by?.trim?.())
                add(at, { rule: 'no-by', severity: 'error', message: `the step ${s.id} says not who does it (by: in-house, a shop, or a device definition's ref)` });
        }
        for (const p of s.params ?? [])
            if (p.unit !== undefined && !knownUnit(p.unit))
                add({ ...at, param: p.name }, { rule: 'unknown-unit', severity: 'error', message: `the step ${s.id}'s parameter ${p.name} is in ${p.unit}, which is not a unit this knows` });
        for (const m of s.measures ?? []) {
            const where = { ...at, measure: m.id };
            if (m.unit === undefined)
                add(where, { rule: 'measure-no-unit', severity: 'error', message: `the measurement ${m.id} of the step ${s.id} states no unit` });
            else if (!knownUnit(m.unit))
                add(where, { rule: 'unknown-unit', severity: 'error', message: `the measurement ${m.id} of the step ${s.id} is in ${m.unit}, which is not a unit this knows` });
            if (m.min === undefined && m.max === undefined && !(m.nominal !== undefined && (m.plus !== undefined || m.minus !== undefined)))
                add(where, { rule: 'measure-no-limits', severity: 'error', message: `the measurement ${m.id} of the step ${s.id} states no limits (min, max, or nominal with plus and minus): nothing accepts or rejects it` });
        }
    }
    const rollup = rollUpFlow(flow);
    for (const id of rollup.unpriced)
        add({ step: id }, { rule: 'no-rate', severity: 'warning', message: `the step ${id} takes time and neither it nor its tool states a rate and a currency: its labour is not priced` });
    return { file: path, kind: 'flow', name: flow.name ?? null, ...(flow.of ? { of: flow.of } : {}), status: verdictOf(findings), findings, rollup };
}

/** The roll-up a made part's `make.flow` prices it by, with the flow's verdict: { status, findings, ...rollup }. */
export async function flowRollUp(path, io) {
    const r = await checkFlow(path, io);
    return { status: r.status, findings: r.findings, ...r.rollup };
}

/** What a requirement's ref to a flow gives: the flow's verdict, or one step's, tool's or measurement's. */
export async function flowEvidence(io, at, fragment) {
    const r = await checkFlow(at, io);
    if (!fragment)
        return { kind: 'flow', status: r.status, detail: r.reason ?? flowSentence(r).replace(/^check [^:]*: /, '') };
    const flow = (await io.run(at))?.document?.document ?? {};
    const named = (flow.steps ?? []).some(s => s.id === fragment) || (flow.tools ?? []).some(t => t.id === fragment) || (flow.steps ?? []).some(s => (s.measures ?? []).some(m => m.id === fragment));
    if (!named)
        return { kind: 'flow', status: 'unknown', detail: `${at} has no step, tool or measurement ${fragment}` };
    const mine = r.findings.filter(f => f.step === fragment || f.tool === fragment || f.measure === fragment);
    return { kind: 'flow step', status: verdictOf(mine), detail: mine.length ? mine.map(f => f.message).join('; ') : `${fragment}: as the flow states it` };
}

/**
 * The stream a workflow's run records its steps on (docs/workflows.md § the run): one `event` record per step, named
 * `step`, its `data` { step, kind, status, expects, detail }, and one `event` named `surprise` when a step surprises the
 * run (the parent, an agent or a person is where it goes). Never a channel's stream: the steps are the run's own work.
 */
export const WORKFLOW_STEPS = Object.freeze({ id: 'steps', dir: 'out', medium: 'records', format: 'workflow-step' });

/**
 * The steps of a workflow in the order a run takes them: each step after every step its `after` names, and otherwise in
 * the order the document writes them. → { order: [id], cycle: [id, …] | null }. A cycle has no first step to run: the
 * check refuses it (`after-cycle`), and a runner that is handed one runs nothing.
 */
export function workflowOrder(flow) {
    const steps = flow?.steps ?? [];
    const known = new Set(steps.map(s => s.id));
    const follows = new Map(steps.map(s => [s.id, typeof s.after === 'string' ? s.after.trim().split(/\s+/).filter(id => known.has(id)) : []]));
    const order = [], state = new Map();
    const visit = (id, trail) => {
        if (state.get(id) === 'done')
            return null;
        if (state.get(id) === 'open')
            return [...trail.slice(trail.indexOf(id)), id];
        state.set(id, 'open');
        for (const before of follows.get(id) ?? []) {
            const cycle = visit(before, [...trail, id]);
            if (cycle)
                return cycle;
        }
        state.set(id, 'done');
        order.push(id);
        return null;
    };
    for (const id of known) {
        const cycle = visit(id, []);
        if (cycle)
            return { order: [], cycle };
    }
    return { order, cycle: null };
}

/**
 * Who may approve a step, as its `approval` says (space separated) → [{ kind: 'principal' | 'role' | 'grant', name, as }]:
 * a principal (`agent:<id>`, `person:<id>`), a role (`role:<name>`), or whoever holds a grant in force that covers an
 * address (`grant:<address>`). The SDKs' checks hold the form; this reads it.
 */
export const approversOf = step => (typeof step?.approval === 'string' ? step.approval.trim().split(/\s+/).filter(Boolean) : []).map(as => {
    const at = as.indexOf(':'), kind = as.slice(0, at);
    return kind === 'role' || kind === 'grant' ? { kind, name: as.slice(at + 1), as } : { kind: 'principal', name: as, as };
});

/** Whether grant `g` covers `at`: a world (`<world address>#<unit>` names one unit of it), or a file in a folder. */
function grantCovers(g, at) {
    const hash = at.indexOf('#'), world = hash < 0 ? at : at.slice(0, hash), unit = hash < 0 ? null : at.slice(hash + 1);
    if (g.world)
        return g.world === world && (!unit || !g.units || g.units.includes(unit));
    if (!g.folder)
        return false;
    try {
        return within(world, g.folder);
    }
    catch {
        return false;
    }
}

/**
 * The approver of `step` that lets `principal` approve or reject it now, or null. Authority is the principal's identity,
 * its roles and its grants in force, the same for a person and an agent: `roles` are the names the caller's account or
 * org membership gives it, `grants` the grants that count for its credential. → the approver as the document writes it.
 */
export function eligibleApprover(step, { principal, roles = [], grants = [], now = Date.now() }) {
    for (const a of approversOf(step)) {
        if (a.kind === 'principal' && a.name === principal)
            return a.as;
        if (a.kind === 'role' && roles.includes(a.name))
            return a.as;
        if (a.kind === 'grant' && grants.some(g => g.principal === principal && (!g.expires || Date.parse(g.expires) > now) && grantCovers(g, a.name)))
            return a.as;
    }
    return null;
}

/** The placeholders of one text: `{ kind: 'input' | 'env', name }` for `${input:name}` and `${env:NAME}`. */
export const placeholders = text => typeof text === 'string'
    ? [...text.matchAll(/\$\{([^}]*)\}/g)].map(m => {
        const at = m[1].indexOf(':');
        return at < 0 ? { kind: '', name: m[1] } : { kind: m[1].slice(0, at), name: m[1].slice(at + 1) };
    })
    : [];

/**
 * A text with its placeholders filled in at the edge that acts: `values` holds `input:<name>` and `env:<NAME>` → the
 * value a run bound, or a secret from the host's store. → { text, missing: ['<kind>:<name>', …] }: a placeholder the
 * run holds no value for stays as written, so the edge can refuse by name instead of acting on a half-bound text. The
 * document keeps the reference; only the value at the edge is ever the secret (`docs/workflows.md`).
 */
export function substitute(text, values) {
    const missing = new Set();
    const filled = String(text ?? '').replace(/\$\{([^}]*)\}/g, (whole, inner) => {
        const at = inner.indexOf(':');
        const key = at < 0 ? inner : `${inner.slice(0, at)}:${inner.slice(at + 1)}`;
        if (at >= 0 && (values?.has?.(key) ?? false))
            return String(values.get(key));
        missing.add(key);
        return whole;
    });
    return { text: filled, missing: [...missing] };
}

/** A text with every bound value taken out of it (the same length of `•`): what a record or a log line may hold. */
export function scrub(text, values) {
    let out = String(text ?? '');
    for (const value of values ?? []) {
        if (typeof value === 'string' && value.length >= 4)
            out = out.split(value).join('•'.repeat(Math.min(12, value.length)));
    }
    return out;
}

/**
 * Whether what an action step's `<expect>` says was observed: `observed` is the values the step's channel left behind,
 * by name. `equals` with a `tolerance` compares numbers; `within` (seconds) is the runner's clock, not this comparison.
 * → { status: 'pass' | 'fail' | 'unknown', detail }. An observation the step did not make is `unknown`, never a pass:
 * nothing observed is not the same as observed and right.
 */
export function observationHolds(expect, observed) {
    const name = expect?.name;
    if (!name || !Object.hasOwn(observed ?? {}, name))
        return { status: 'unknown', detail: `nothing observed ${name ?? 'an unnamed value'} after the step` };
    const got = observed[name], want = expect.equals;
    if (typeof want === 'number') {
        if (typeof got !== 'number' || !Number.isFinite(got))
            return { status: 'fail', detail: `${name} is ${JSON.stringify(got)}, not the number ${want}` };
        const tolerance = expect.tolerance ?? 0, holds = Math.abs(got - want) <= tolerance;
        return { status: holds ? 'pass' : 'fail', detail: `${name} = ${got}${holds ? '' : `, not ${want}${tolerance ? ` ± ${tolerance}` : ''}`}` };
    }
    const holds = got === want;
    return { status: holds ? 'pass' : 'fail', detail: holds ? `${name} = ${JSON.stringify(got)}` : `${name} = ${JSON.stringify(got)}, not ${JSON.stringify(want)}` };
}

/** The line a person reads for one flow's check. */
export function flowSentence(r) {
    const u = r.rollup;
    const cost = Object.entries(u.cost).map(([c, v]) => `${v} ${c}`).join(' + ') || 'no labour priced';
    const tools = u.toolVisits.map(v => `${v.tool} ×${v.visits}`).join(', ');
    const bad = r.findings.filter(f => f.severity === 'error' || f.severity === 'unknown');
    return `check ${r.file}: ${r.status}; ${u.steps} step(s), ${u.minutes} min (setup ${u.setupMinutes} min), labour ${cost}${u.unpriced.length ? ` (${u.unpriced.length} step(s) unpriced)` : ''}${tools ? `; tool visits ${tools}` : ''}${bad.length ? `; ${bad.slice(0, 3).map(f => f.message).join('; ')}` : ''}${r.reason ? `; ${r.reason}` : ''}`;
}

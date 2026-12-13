/** Frozen computer-use trajectories. Tool-specific data lives in a skill's args, not a second document format. */
import { fill } from '../../../domain/world/symbolic/skills.js';

const key = value => JSON.stringify(value);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sameTarget = (item, target) => item.role === target.role && item.name === target.name;
const itemKey = item => key([item.role, item.name, item.value ?? null]);
const POINTER = new Set(['click', 'double_click', 'triple_click', 'right_click', 'move', 'scroll', 'mouse_down', 'mouse_up', 'drag']);
const VERBS = new Set([...POINTER, 'press', 'set_text', 'type', 'key', 'wait']);
/** The verbs a run records: what a person does on a screen, and nothing a step cannot be frozen from. */
export const FREEZABLE = Object.freeze([...VERBS]);
// A frozen action never carries a place. It is placed from its target's box now (at: fractions) and the recorded
// landmark (near: a point) only breaks a tie among controls the screen gives the same role and name.
const ACTION_PLACES = ['x', 'y', 'toX', 'toY', 'at', 'toAt', 'element', 'near'];
const boxOf = item => Array.isArray(item.box) && item.box.length === 4 && item.box.every(Number.isFinite) && item.box[2] > 0 && item.box[3] > 0 ? item.box : null;
const point = value => Array.isArray(value) && value.length === 2 && value.every(n => Number.isFinite(n) && n >= 0);
const fractions = value => Array.isArray(value) && value.length === 2 && value.every(n => Number.isFinite(n) && n >= 0 && n <= 1);
const center = box => [Math.round(box[0] + box[2] / 2), Math.round(box[1] + box[3] / 2)];

/** A chain target: a control the screen names, or one it cannot name and a landmark finds. */
function checkTarget(target, what) {
    if (!target || typeof target.role !== 'string' || !target.role || typeof target.name !== 'string') throw Error(`${what} needs a semantic role and name`);
    if (!target.name && !point(target.near)) throw Error(`${what} needs a name or a landmark`);
    if (target.at !== undefined && !fractions(target.at)) throw Error(`${what} place must be fractions of its box`);
    if (target.near !== undefined && !point(target.near)) throw Error(`${what} landmark must be a point`);
    for (const field of Object.keys(target)) if (!['role', 'name', 'at', 'near'].includes(field)) throw Error(`unknown ${what} field ${field}`);
}

/** What a recorded action names: its control, the place inside it, and the landmark that finds it again. */
function targetOf(item, at = null) {
    const box = boxOf(item);
    return {
        role: item.role, name: item.name,
        ...(box ? { near: center(box) } : {}),
        ...(at && box ? { at: [(at[0] - box[0]) / box[2], (at[1] - box[1]) / box[3]].map(v => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100) } : {}),
    };
}

/**
 * What a page is in a state: a loopback page's port is not part of it (a test or a desktop app serves the same file
 * on a new port each start — `late.html` on 127.0.0.1:41234 is the same page as on :41235), while any other URL is
 * kept whole: a chain must not act on another origin.
 */
function urlKey(url) {
    if (!url)
        return '';
    try {
        const u = new URL(url);
        return /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(u.hostname) ? `${u.pathname}${u.search}${u.hash}` : String(url);
    }
    catch { return String(url); }
}

/**
 * A control's name or value that names a loopback page loses its port, as the state's url does: a test or a desktop
 * app serves the same file on a new port each start, and Chrome's address bar and status bar echo that port. Any other
 * name or value is kept whole: a chain must not overlook one that really changed.
 */
const LOOPBACK_PORT = /^((?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])):\d+/i;
const valueKey = value => typeof value === 'string' ? value.replace(LOOPBACK_PORT, '$1') : value;

/**
 * A semantic table: identifiers and boxes are deliberately excluded. Duplicate rows are retained. A state with no
 * focused window (`window: null`, as after a step that closed the only dialog) is a state too: its table is empty.
 */
export function semanticState(observation) {
    const focused = observation?.window;
    if (!observation || observation.truncated || (typeof focused !== 'string' && focused !== null) || !Array.isArray(observation.items)) throw Error('complete focused-window observation required');
    return {
        focused, url: urlKey(observation.url),
        items: observation.items.map(item => ({ role: item.role, name: valueKey(item.name), ...(item.value !== undefined ? { value: valueKey(item.value) } : {}) })).sort((a, b) => itemKey(a).localeCompare(itemKey(b))),
    };
}

/** The environment name a chain string holds as a private reference (`${env:NAME}`), or null. */
export const privateRef = text => { const m = typeof text === 'string' ? /^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(text) : null; return m ? m[1] : null; };
/**
 * An observation with a private value put back to its reference. The chain file, the trace and the record keep
 * `${env:NAME}`; only the driver holds the value, at the moment it types it.
 */
export function maskPrivate(observation, bound) {
    const entries = Object.entries(bound ?? {}).filter(([, value]) => typeof value === 'string' && value);
    if (!observation || !entries.length || !Array.isArray(observation.items)) return observation;
    return {
        ...observation, items: observation.items.map(item => {
            const hit = item.value === undefined ? undefined : entries.find(([, value]) => item.value === value);
            return hit ? { ...item, value: hit[0] } : item;
        }),
    };
}

/** A slot whose value a person chose to keep private is written as the driver's reference, never as a literal. */
function parameterize(value, slots, privateEnv = {}) {
    if (typeof value === 'string') {
        for (const [name, bound] of Object.entries(slots).sort((a, b) => String(b[1]).length - String(a[1]).length)) {
            if (typeof bound === 'string' && bound && value === bound) return privateEnv[name] ? `\${env:${privateEnv[name]}}` : `{${name}}`;
        }
        return value;
    }
    if (Array.isArray(value)) return value.map(v => parameterize(v, slots, privateEnv));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, parameterize(v, slots, privateEnv)]));
    return value;
}
const difference = (left, right) => {
    const counts = new Map();
    for (const row of right) counts.set(itemKey(row), (counts.get(itemKey(row)) ?? 0) + 1);
    return left.filter(row => { const n = counts.get(itemKey(row)) ?? 0; if (n) { counts.set(itemKey(row), n - 1); return false; } return true; });
};
const moments = (values, floor) => {
    const mu = values.reduce((a, b) => a + b, 0) / values.length;
    return { mu, sigma: Math.max(floor, Math.sqrt(values.reduce((sum, x) => sum + (x - mu) ** 2, 0) / values.length)) };
};
const regionVector = region => region === null ? null : ['x', 'y', 'width', 'height'].map(k => region?.[k]);
/**
 * A change region as fractions of the control it belongs to. A control that moves takes its change with it, so the
 * same window at another place is not a surprise; a change somewhere else still is. A step with no control it can
 * name keeps absolute screen coordinates and is honest that moving the window surprises it.
 */
const relativeRegion = (region, box) => [(region.x - box[0]) / box[2], (region.y - box[1]) / box[3], region.width / box[2], region.height / box[3]];
/** Absolute moments of a fractional area inside a box: the control's size scales both the mean and the sigma. */
const anchored = (area, box) => area.map((m, i) => {
    const size = box[i % 2 === 0 ? 2 : 3];
    return { mu: (i < 2 ? box[i] : 0) + m.mu * size, sigma: m.sigma * size };
});
/**
 * The controls at the landmark's nearest place. A page that nests panels gives several controls the same box, so the
 * nearest *place* can still be several controls; the freezer and the player both take this pool, so a change region
 * learned from one of them anchors to the same box at play.
 */
function nearestIn(found, target) {
    if (found.length <= 1 || !point(target.near)) return found;
    const distance = item => { const box = boxOf(item); return box ? (box[0] + box[2] / 2 - target.near[0]) ** 2 + (box[1] + box[3] / 2 - target.near[1]) ** 2 : Infinity; };
    const best = Math.min(...found.map(distance));
    return found.filter(item => distance(item) === best);
}

/** The one control a target names: the nearest to its landmark when several share a role and name. */
function controlIn(items, target) {
    const found = items.filter(item => sameTarget(item, target));
    if (found.length <= 1 || !point(target.near)) return found;
    const distance = item => { const box = boxOf(item); return box ? (box[0] + box[2] / 2 - target.near[0]) ** 2 + (box[1] + box[3] / 2 - target.near[1]) ** 2 : Infinity; };
    const sorted = [...found].sort((a, b) => distance(a) - distance(b));
    // A landmark picks one only when it picks it clearly; two controls equally near stay ambiguous.
    return distance(sorted[0]) < distance(sorted[1]) ? [sorted[0]] : found;
}
/**
 * The one control a target names now. When a page nests panels, several controls can sit at the very same box; a
 * pointer action then reaches that one place whichever it names, so a tie of equal boxes is still one place. Any other
 * tie, and any tie for an action that names an element (press, set_text), abstains.
 */
function onePlaceIn(found, target, verb) {
    if (found.length === 1) return found[0];
    if (!found.length) return null;
    const pool = nearestIn(found, target);
    if (!POINTER.has(verb) || pool.length < 2) return null;
    const boxes = pool.map(boxOf);
    return boxes.every(box => box && key(box) === key(boxes[0])) ? pool[0] : null;
}
function knownReply(reply) {
    const region = regionVector(reply?.region);
    // `waited` is the driver's attestation of a wait: the screen was captured after the wait, so what it changed is
    // known. The recorder gives it the wait's own duration as its settle, which is the timing its edge is learned from.
    return reply && ['sent', 'ok', 'waited'].includes(reply.status) && reply.ok !== false && !reply.error && typeof reply.changed === 'boolean' && reply.settle?.timedOut === false && Number.isFinite(reply.settle.ms) && reply.settle.ms > 0 && (region === null || region.every(Number.isFinite));
}
function validateStep(step) {
    if (!VERBS.has(step.action?.verb)) throw Error('unsupported primitive');
    if (ACTION_PLACES.some(k => step.action[k] !== undefined)) throw Error('frozen actions cannot carry pixels or element ids');
    // A release has no place of its own: it lets go wherever the held drag is. Every other action must name the control
    // it acts on, so nothing is frozen as a pixel.
    const placeless = step.action.verb === 'mouse_up' && step.target == null;
    if (step.action.verb !== 'wait' && !placeless) checkTarget(step.target, 'target');
    if (step.action.verb === 'drag') checkTarget(step.toTarget, 'drag destination');
    if (!knownReply(step.reply)) throw Error('unknown or failed transition telemetry');
}
function lcs(a, b) {
    const row = new Array(b.length + 1).fill(0);
    for (const x of a) {
        let previous = 0;
        for (let j = 1; j <= b.length; j++) { const saved = row[j]; row[j] = x === b[j - 1] ? previous + 1 : Math.max(row[j], row[j - 1]); previous = saved; }
    }
    return row[b.length];
}

/**
 * N independently target-verified eval records → bounded graph. No planner completion can substitute for `ok`. `name`
 * is the chain's name; a run's `args` are the structured values it was given ({ word: 'elephant' }), and every run gives
 * the same arg names. A value of an arg becomes the `{arg}` the chain is played with; nothing reads the goal's words.
 */
export function freezeRuns({ name, runs, disagreement = 0.3, threshold = 3, maxNodes = 64, private: privateEnv = {} }) {
    if (!Array.isArray(runs) || runs.length < 5) throw Error('freezing needs five successful runs');
    if (new Set(runs.map(r => r.run)).size !== runs.length || runs.some(r => typeof r.run !== 'string' || !r.run)) throw Error('runs must be independent and named');
    if (runs.some(r => r.ok !== true)) throw Error('every run needs an independent target verdict');
    if (!(disagreement >= 0 && disagreement <= 0.5) || !(threshold > 0 && threshold <= 10) || !(maxNodes >= 1 && maxNodes <= 64)) throw Error('invalid freezing bounds');
    if (!privateEnv || typeof privateEnv !== 'object' || Array.isArray(privateEnv)) throw Error('private parameters map a slot to an environment name');
    for (const name of Object.values(privateEnv)) if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw Error('private parameters map a slot to an environment name');
    const args = argNames(name, runs);
    const prepared = runs.map(run => {
        const slots = run.args ?? {};
        if (!Array.isArray(run.steps) || !run.steps.length || run.steps.length > 64) throw Error('runs have 1..64 steps');
        return run.steps.map(step => {
            validateStep(step);
            const before = parameterize(semanticState(step.before), slots, privateEnv), after = parameterize(semanticState(step.after), slots, privateEnv);
            const operation = parameterize({ action: step.action, target: step.target ?? null, toTarget: step.toTarget ?? null }, slots, privateEnv);
            const control = step.target ?? null, item = control ? nearestIn(controlIn(step.before.items, control), control)[0] : null;
            const box = item ? boxOf(item) : null;
            const region = step.reply.region === null ? null
                : box ? { control: { role: control.role, name: parameterize(control.name, slots, privateEnv) }, size: [box[2], box[3]], area: relativeRegion(step.reply.region, box) }
                    : { control: null, area: regionVector(step.reply.region) };
            return { before, after, operation, region, reply: step.reply };
        });
    });
    for (const steps of prepared) for (let i = 1; i < steps.length; i++) if (key(steps[i - 1].after) !== key(steps[i].before)) throw Error('step observations are not contiguous');
    const paths = prepared.map(steps => steps.map(s => key(s.operation)));
    for (let i = 1; i < paths.length; i++) if (1 - lcs(paths[0], paths[i]) / Math.max(paths[0].length, paths[i].length) > disagreement) throw Error('runs disagree beyond the path bound');
    const nodes = [], byKey = new Map(), choices = new Map(), entry = new Set();
    let contexts = 0;
    for (const steps of prepared) {
        let preceding = null;
        for (const step of steps) {
            const stateKey = key([preceding?.context ?? 'entry', step.before]), operationKey = key(step.operation);
            if (choices.has(stateKey) && choices.get(stateKey) !== operationKey) throw Error('ambiguous actions from the same observed state');
            choices.set(stateKey, operationKey);
            const signature = key([stateKey, step.operation]);
            let index = byKey.get(signature);
            if (index === undefined) { index = nodes.length; byKey.set(signature, index); nodes.push({ when: step.before, ...step.operation, transitions: [] }); }
            if (nodes.length > maxNodes) throw Error('too many trajectory states');
            if (preceding) preceding.next.add(index); else entry.add(index);
            const node = nodes[index];
            const anchoredRegion = step.region !== null && step.region.control !== null;
            let edge = node.transitions.find(e => key(e.expect.state) === key(step.after) && e.expect.changed === step.reply.changed && (e.regions[0] !== null) === (step.region !== null) && (e.regions[0] !== null && e.regions[0].control !== null) === anchoredRegion);
            if (!edge) {
                edge = { expect: { state: step.after, appeared: difference(step.after.items, step.before.items), disappeared: difference(step.before.items, step.after.items), changed: step.reply.changed }, times: [], regions: [], next: new Set(), terminal: false, context: contexts++ };
                node.transitions.push(edge);
            }
            edge.times.push(Math.log(step.reply.settle.ms)); edge.regions.push(step.region);
            preceding = edge;
        }
        preceding.terminal = true;
    }
    for (const node of nodes) for (const edge of node.transitions) {
        if (edge.terminal && edge.next.size) throw Error('ambiguous completion and continuation');
        edge.expect.samples = edge.times.length;
        edge.expect.settle = moments(edge.times, 0.15);
        const [width, height] = edge.regions[0]?.size ?? [];
        edge.expect.region = edge.regions[0] === null ? null : {
            control: edge.regions[0].control,
            // The driver ignores a change thinner than a few pixels; as a fraction that floor is those pixels of the
            // control at training, so a focus ring appearing or not is no surprise on a moved window.
            area: [0, 1, 2, 3].map(i => moments(edge.regions.map(r => r.area[i]), edge.regions[0].control ? 8 / (i % 2 === 0 ? width : height) : 8)),
        };
        edge.next = [...edge.next]; delete edge.times; delete edge.regions; delete edge.context;
    }
    // The chain's own duration over its training runs: the sum of what each run measured its transitions to settle.
    // A workflow reads its target until this learned deadline, so an application that publishes its new state after
    // the child's last action is late, not refused.
    const duration = run => run.steps.reduce((ms, step) => ms + step.reply.settle.ms, 0);
    // The run names are what a later re-freeze asks for: a run the graph already trained on is not new evidence.
    return {
        name, args, samples: runs.length, threshold, timing: { ...moments(runs.map(run => Math.log(duration(run))), 0.15), samples: runs.length },
        training: runs.map(run => run.run), entry: [...entry], nodes, drift: { runs: 0, surprises: 0, rate: 0, disabled: false },
    };
}

/** The arg names every run gives, the same in each: what a caller of the chain names. */
function argNames(name, runs) {
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name)) throw Error('a chain is named (letters, digits, . _ -)');
    const names = run => { const a = run.args ?? {}; if (!a || typeof a !== 'object' || Array.isArray(a) || Object.values(a).some(v => typeof v !== 'string' || !v)) throw Error('a run\'s args map a name to its text'); return Object.keys(a).sort(); };
    const first = key(names(runs[0]));
    if (runs.some(run => key(names(run)) !== first)) throw Error('every run gives the same args');
    return JSON.parse(first);
}

/** The class a learned chooser reads: the focused window and URL, not the whole table. */
export const stateClass = observation => key([observation?.window ?? null, observation?.url ?? '']);

/**
 * N recorded target-verified workflow runs → a chooser per level and the workflow's own timing distribution. A run's
 * `path` is the children it walked, in order: each names the child's address, its duration and the observed state that
 * selected it. The chooser is a table induced from that evidence, not a model call: the same state twice gives the
 * same child, and a tie or an unlearned state selects nothing (level 3 decides). `timing` is the workflow's own
 * log-ms distribution, so a level that hangs hands off at the workflow's learned deadline, not the run's budget.
 */
export function freezeHierarchy({ name, runs, threshold = 3, maxLevels = 8 }) {
    if (!Array.isArray(runs) || runs.length < 5) throw Error('freezing a workflow needs five successful runs');
    if (new Set(runs.map(r => r.run)).size !== runs.length || runs.some(r => typeof r.run !== 'string' || !r.run)) throw Error('runs must be independent and named');
    if (runs.some(r => r.ok !== true)) throw Error('every run needs an independent target verdict');
    // A replay of a learned workflow walks the choices it already holds, so it would only reinforce them.
    if (runs.some(r => (r.path ?? []).some(step => step?.learned === true))) throw Error('a learned replay never trains');
    if (!(threshold > 0 && threshold <= 10) || !(maxLevels >= 1 && maxLevels <= 8)) throw Error('invalid freezing bounds');
    const args = argNames(name, runs);
    const levels = [], times = [];
    for (const run of runs) {
        if (!Number.isFinite(run.ms) || run.ms <= 0) throw Error('every run names its own duration');
        if (!Array.isArray(run.path) || !run.path.length || run.path.length > maxLevels) throw Error(`runs have 1..${maxLevels} levels`);
        times.push(Math.log(run.ms));
        run.path.forEach((step, depth) => {
            if (typeof step?.address !== 'string' || !step.address) throw Error('every level names the child it ran');
            if (!Number.isFinite(step.ms) || step.ms <= 0) throw Error('every level names its own duration');
            if (!step.state || typeof step.state.window !== 'string') throw Error('every level names the state that selected it');
            const counts = ((levels[depth] ??= {})[stateClass(step.state)] ??= {});
            counts[step.address] = (counts[step.address] ?? 0) + 1;
        });
    }
    return { name, args, samples: runs.length, threshold, training: runs.map(r => r.run), timing: moments(times, 0.15), levels };
}

/** The one child a level's evidence selects for an observed state; a tie or no evidence selects nothing. */
export function chooseChild(counts, observation) {
    const row = counts?.[stateClass(observation)];
    if (!row) return null;
    const ranked = Object.entries(row).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1]) ? ranked[0][0] : null;
}

/** Validate an edited learned workflow before any command: bad timing or thin evidence must not bypass the gate. */
export function validateHierarchy(hierarchy) {
    if (!hierarchy || hierarchy.samples < 5 || !Number.isFinite(hierarchy.threshold) || hierarchy.threshold <= 0 || hierarchy.threshold > 10 || !Array.isArray(hierarchy.levels) || !hierarchy.levels.length || hierarchy.levels.length > 8) throw Error('invalid learned workflow bounds');
    const distribution = m => m && Number.isFinite(m.mu) && Number.isFinite(m.sigma) && m.sigma > 0;
    if (!distribution(hierarchy.timing) || !Array.isArray(hierarchy.training) || !hierarchy.training.length || hierarchy.training.some(n => typeof n !== 'string' || !n)) throw Error('invalid workflow timing distribution');
    for (const level of hierarchy.levels) {
        if (!level || typeof level !== 'object' || Array.isArray(level) || !Object.keys(level).length) throw Error('every level has a chooser');
        for (const counts of Object.values(level)) {
            if (!counts || typeof counts !== 'object' || !Object.keys(counts).length) throw Error('a chooser level needs evidence');
            for (const [address, count] of Object.entries(counts)) if (typeof address !== 'string' || !address || !Number.isInteger(count) || count < 1) throw Error('invalid chooser evidence');
        }
    }
    return hierarchy;
}

/**
 * Maximum marginal z; discrete mismatches and unknown states have infinite surprise. `anchor` is the box of the
 * control the expectation's change region is relative to, as this screen gives it now.
 */
export function surprise(expected, reply, observation, slots = {}, anchor = null) {
    let state;
    try { state = semanticState(observation); } catch (error) { return { score: Infinity, why: error.message }; }
    if (!knownReply(reply)) return { score: Infinity, why: 'unknown or failed telemetry' };
    // A slow window moved after the driver's settle window ended, so its "unchanged" attestation is in error — at
    // training and at play alike. Only the semantic state is evidence there, so its `changed` is not compared.
    if (key(state) !== key(fill(expected.state, slots)) || (reply.regionUnknown !== true && reply.changed !== expected.changed)) return { score: Infinity, why: 'semantic transition differs' };
    const z = (x, m) => Math.abs(x - m.mu) / m.sigma;
    let score = z(Math.log(reply.settle.ms), expected.settle);
    const region = regionVector(reply.region);
    // A change the driver's settle window ended before (the re-read saw it, the pixels were not compared) has no
    // region to check: the semantic state is the evidence, and it is compared in full above.
    if (reply.regionUnknown === true) return { score, why: score > 3 ? 'transition timing or region differs' : null };
    if ((region === null) !== (expected.region === null)) return { score: Infinity, why: 'change region differs' };
    if (region) {
        if (expected.region.control) {
            const box = Array.isArray(anchor) && anchor.length === 4 && anchor.every(Number.isFinite) && anchor[2] > 0 && anchor[3] > 0 ? anchor : null;
            if (!box) return { score: Infinity, why: 'the change region has no control to anchor to' };
            const want = anchored(expected.region.area, box);
            score = Math.max(score, ...region.map((x, i) => z(x, want[i])));
        } else score = Math.max(score, ...region.map((x, i) => z(x, expected.region.area[i])));
    }
    return { score, why: score > 3 ? 'transition timing or region differs' : null };
}

/** Drift is recorded per invocation, including failed target read-back, never per successful primitive. */
export function driftState(history, { minimum = 10, rate = 0.2 } = {}) {
    const runs = history.length, surprises = history.filter(r => r.surprise).length;
    return { runs, surprises, rate: runs ? surprises / runs : 0, disabled: runs >= minimum && surprises / runs > rate };
}

/** The action now, and the box of the control its change region is relative to. */
function place(node, observation) {
    const action = { ...node.action };
    let anchor = null;
    for (const [field, axes] of [['target', ['x', 'y']], ['toTarget', ['toX', 'toY']]]) {
        const target = node[field];
        if (!target) continue;
        const found = controlIn(observation.items, target);
        const item = onePlaceIn(found, target, action.verb);
        if (!item) throw Error(`ambiguous or absent target ${key(target)}`);
        if (field === 'target') anchor = boxOf(item);
        if (field === 'target' && ['press', 'set_text'].includes(action.verb)) {
            if (typeof item.id !== 'string' || !item.id) throw Error('target has no element to act on');
            action.element = item.id;
            continue;
        }
        if (['type', 'key'].includes(action.verb) && item.focused !== true) throw Error('keyboard target focus is unknown');
        if (!POINTER.has(action.verb)) continue;
        const box = boxOf(item);
        if (!box) throw Error('target has no visible box');
        const [fx, fy] = target.at ?? [0.5, 0.5];
        action[axes[0]] = Math.round(box[0] + box[2] * fx); action[axes[1]] = Math.round(box[1] + box[3] * fy);
    }
    return { action, anchor };
}

/**
 * The learned deadline of one node: the longest settle any alternative expects. exp(mu + threshold·sigma) is where a
 * settle that late would itself be a surprise, so it is the last moment the transition can still be the expected one.
 * Bounded to ten seconds: a chain must not hold a screen it cannot read.
 */
function deadlineOf(transitions, threshold) {
    const late = transitions.map(e => Math.exp(e.expect.settle.mu + threshold * e.expect.settle.sigma)).filter(Number.isFinite);
    return late.length ? Math.min(10_000, Math.max(...late)) : 0;
}

/**
 * The target's verdict, read again inside the terminal transition's learned deadline: a target that reads a file on
 * disk or a row saved can publish after the screen its transition was matched on. The read sends no command; a
 * verdict that never becomes true still fails the chain, once the deadline passes.
 */
async function verdictUntil(read, deadline, poll = 40, cap = 40) {
    for (let reads = 0; ; reads++) {
        const value = await read();
        if (value === true || Date.now() >= deadline || reads >= cap) return value;
        await pause(poll);
    }
}

/**
 * Whether the passing transitions agree on where the chain goes next. When the re-read, not the driver, saw the
 * change, `changed` and the region are not compared, so two edges that differ only there both pass; they are one
 * transition if they lead to the same children and the same end.
 */
function oneOutcome(scores, threshold) {
    const passing = scores.filter(s => s.score <= threshold);
    return new Set(passing.map(s => JSON.stringify([!!s.edge.terminal, [...s.edge.next].sort()]))).size === 1;
}

/**
 * Read the screen again until the transition settles: a slow window publishes its new state after the driver's own
 * settle wait, so one read after the action can be early. Polling sends nothing and ends at the learned deadline, the
 * run's budget or its poll cap. A reply the driver could not attest is unknown, not slow, so it is not waited on.
 */
async function settleUntil({ transitions, reply, computer, slots, threshold, until, anchor = null, poll = 40, cap = 40, before = null, mask = observation => observation }) {
    const deadline = Math.min(Date.now() + deadlineOf(transitions, threshold), until);
    let after, scores = [], polls = 0;
    for (;;) {
        after = mask(await computer.observe());
        // A slow window publishes its new state after the driver's settle window ended, so the driver attests "no
        // change" while the screen has moved on. The re-read is the evidence: a state that differs from the one before
        // the action is a change, whoever saw it first. The transition's after-state is still compared in full.
        let moved = false;
        if (reply.changed === false && before)
            try { moved = key(semanticState(after)) !== key(before); } catch { moved = false; }
        const evidence = moved ? { ...reply, changed: true, regionUnknown: true } : reply;
        scores = transitions.map(edge => ({ edge, ...surprise(edge.expect, evidence, after, slots, anchor) })).sort((a, b) => a.score - b.score);
        if (oneOutcome(scores, threshold) || !knownReply(reply) || Date.now() >= deadline || polls >= cap) return { after, scores, polls };
        polls++;
        await pause(poll);
    }
}

/**
 * A wait's answer attests what the screen did over the wait, not a settle after an input. Its own duration is the
 * timing the transition took, so a chain can learn a wait and hold it to that (late_modal's learned 4.8 s wait). The
 * recorder and the player both read it here; every other verb must bring the driver's settle or it is unknown.
 */
function attestWait(reply, action) {
    if (action?.verb === 'wait' && reply && reply.settle === undefined && Number.isFinite(action.ms) && reply.changed !== null)
        reply.settle = { ms: action.ms, timedOut: false };
    return reply;
}

/**
 * Play a chain on `computer`: no model calls, no retry; a surprise returns an explicit handoff to the workflow
 * (level 2). `verifyTarget` reads the target application and says whether the goal holds; without one the player sends
 * nothing. `limits.verify === false` is a replay a person watches on their own screen: the chain stops at its end and
 * answers `reachedTerminal`, and the person's own answer is the only verdict there is.
 */
export async function playChain({ chain, slots = {}, computer, verifyTarget, log = () => {}, limits = {} }) {
    let steps = 0;
    const fail = (why, expected, seen) => ({ done: false, steps, handoff: { level: 2, why, expected, seen } });
    const asked = limits.verify !== false;
    if (asked && typeof verifyTarget !== 'function') return fail('target-state verifier required', null, null);
    try { validateChain(chain); } catch (error) { return fail(error.message, null, null); }
    if (chain.drift?.disabled) return fail('chain disabled for drift', chain.drift, null);
    const until = Date.now() + Math.min(limits.seconds ?? 60, 300) * 1000;
    // Private parameters are bound at the driver's edge and masked out of every observation, so the value never
    // enters the chain's comparison, its trace or the log. The model has only ever seen the reference.
    const bound = Object.fromEntries(Object.entries(limits.private ?? {}).filter(([, value]) => typeof value === 'string' && value).map(([name, value]) => [`\${env:${name}}`, value]));
    const mask = observation => maskPrivate(observation, bound);
    let candidates = chain.entry;
    try {
        for (;;) {
            if (steps >= Math.min(limits.steps ?? 64, 64) || Date.now() >= until) return fail('trajectory budget exhausted', candidates, null);
            const before = mask(await computer.observe());
            const seen = semanticState(before);
            const matches = candidates.map(i => ({ index: i, node: fill(chain.nodes[i], slots) })).filter(({ node }) => key(node.when) === key(seen));
            if (matches.length !== 1) return fail('no unique child for this state', candidates.map(i => fill(chain.nodes[i].when, slots)), seen);
            const { index, node } = matches[0];
            const { action, anchor } = place(node, before);
            const reference = privateRef(action.text);
            if (reference) {
                const value = limits.private?.[reference];
                if (typeof value !== 'string' || !value) return fail(`private parameter ${reference} is not bound at the driver`, node.action.text, null);
                // The record keeps the reference; only this dispatch holds the value.
                action.textRef = node.action.text;
                action.text = value;
                log({ event: 'frozen-action', node: index, action: { ...action, text: node.action.text }, target: node.target });
            } else log({ event: 'frozen-action', node: index, action: node.action, target: node.target });
            steps++;
            const raw = await computer.act(action, { fast: true });
            const reply = attestWait(raw?.steps ? raw.steps.at(-1) : raw, action);
            const { after, scores, polls } = await settleUntil({ transitions: chain.nodes[index].transitions, reply, computer, slots, threshold: chain.threshold, until, anchor, poll: limits.pollMs, before: seen, mask });
            const best = scores[0];
            log({ event: 'frozen-transition', node: index, score: Number.isFinite(best.score) ? best.score : null, surprise: best.score > chain.threshold, polls });
            if (best.score > chain.threshold || !oneOutcome(scores, chain.threshold)) return fail('transition surprise or ambiguity', node.transitions.map(e => e.expect), { observation: after, reply, score: best.score });
            if (best.edge.terminal) {
                if (!asked) return { done: false, reachedTerminal: true, steps };
                const verified = await verdictUntil(verifyTarget, Math.min(Date.now() + deadlineOf([best.edge], chain.threshold), until));
                return verified === true ? { done: true, steps } : fail('target refused or state unknown', 'target success', verified);
            }
            candidates = best.edge.next;
        }
    } catch (error) { return fail(error.message, candidates, null); }
}

/** Wrap only the computer boundary. Callers attach the independent target verdict after the eval checks it. */
export function recordComputer(computer, steps) {
    // A private input's value stays out of the trace, as it stays out of the chain: the observation a record keeps
    // names the reference.
    const secrets = {};
    const mask = observation => maskPrivate(observation, secrets);
    return {
        ...computer,
        async act(action, options) {
            if (Array.isArray(action)) { const results = []; for (const a of action) { const r = await this.act(a, options); results.push(r); if (r?.status === 'error') break; } return { steps: results }; }
            if (action.textRef) secrets[action.textRef] = action.text;
            const before = mask(await computer.observe());
            const stored = { ...action };
            let target = null, toTarget = null;
            if (action.element) { const item = before.items.find(i => i.id === action.element); if (item) target = targetOf(item); }
            for (const [x, y, destination] of [['x', 'y', false], ['toX', 'toY', true]]) {
                if (!Number.isFinite(action[x]) || !Number.isFinite(action[y])) continue;
                const hits = before.items.filter(i => i.box && action[x] >= i.box[0] && action[x] < i.box[0] + i.box[2] && action[y] >= i.box[1] && action[y] < i.box[1] + i.box[3]);
                hits.sort((a, b) => a.box[2] * a.box[3] - b.box[2] * b.box[3]);
                if (hits[0]) { if (destination) toTarget = targetOf(hits[0], [action[x], action[y]]); else target = targetOf(hits[0], [action[x], action[y]]); }
            }
            if (!target && ['type', 'key'].includes(action.verb)) { const focused = before.items.filter(i => i.focused === true); if (focused.length === 1) target = targetOf(focused[0]); }
            for (const k of ACTION_PLACES) delete stored[k];
            if (action.textRef) stored.text = action.textRef;
            let answer;
            try { answer = await computer.act(action, options); } catch (error) { steps.push({ action: stored, target, before, reply: { status: 'error', error: error.message } }); throw error; }
            const reply = attestWait(answer?.steps ? answer.steps.at(-1) : answer, action);
            steps.push({ action: stored, target, ...(toTarget ? { toTarget } : {}), before, after: mask(await computer.observe()), reply });
            return answer;
        },
    };
}

/** Validate edited chain files before any command. A malformed distribution must never bypass the surprise gate. */
export function validateChain(chain) {
    if (!chain || chain.samples < 5 || !Number.isFinite(chain.threshold) || chain.threshold <= 0 || chain.threshold > 10 || !Array.isArray(chain.nodes) || !chain.nodes.length || chain.nodes.length > 64) throw Error('invalid frozen chain bounds');
    const indices = values => Array.isArray(values) && values.every(i => Number.isInteger(i) && i >= 0 && i < chain.nodes.length);
    if (!indices(chain.entry) || !chain.entry.length) throw Error('invalid entry states');
    const distribution = m => m && Number.isFinite(m.mu) && Number.isFinite(m.sigma) && m.sigma > 0;
    // A workflow waits on this: a malformed duration must not stretch or skip the wait for its target.
    if (chain.timing !== undefined && !distribution(chain.timing)) throw Error('invalid chain timing distribution');
    for (const node of chain.nodes) {
        if (!Array.isArray(node.transitions) || !node.transitions.length) throw Error('transition alternatives required');
        for (const edge of node.transitions) {
            const e = edge.expect;
            const area = value => Array.isArray(value) && value.length === 4 && value.every(distribution);
            const control = value => value === null || (!!value && typeof value.role === 'string' && !!value.role && typeof value.name === 'string');
            const region = e?.region === null || area(e?.region?.area);
            if (!e || !distribution(e.settle) || !region || !control(e.region?.control ?? null) || typeof e.changed !== 'boolean' || !e.state || !Array.isArray(e.state.items) || (typeof e.state.focused !== 'string' && e.state.focused !== null)) throw Error('invalid transition distribution');
            // A relative region names the control the step acts on: editing it to another control must not pass.
            if (e.region?.control && (!node.target || e.region.control.role !== node.target.role || e.region.control.name !== node.target.name)) throw Error('a change region is relative to its own control');
            if (!indices(edge.next) || typeof edge.terminal !== 'boolean' || (edge.terminal ? edge.next.length !== 0 : edge.next.length === 0)) throw Error('invalid continuation');
        }
        // A private parameter is text the driver binds from its own environment: only a typing action carries one,
        // and nothing but the reference may stand in its place, so an edited chain cannot smuggle in a literal.
        if (privateRef(node.action?.text) && !['type', 'set_text'].includes(node.action.verb)) throw Error('a private parameter is typed');
        validateStep({ ...node, reply: { status: 'sent', changed: true, settle: { ms: 1, timedOut: false }, region: null } });
    }
    return chain;
}

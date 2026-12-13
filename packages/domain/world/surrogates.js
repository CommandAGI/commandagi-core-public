/**
 * Neural surrogates of a graph's nodes over time (docs/formats.md § graphs, "predictions"; the design and its
 * measurements in docs/research/social-sim-surrogate.md). One mechanism for every prediction problem over connected
 * information nodes: a society's aggregates a year ahead, a robot's joints half a second ahead, a scene's state at
 * t + 5 s, a person's role a year ahead.
 *
 *   a problem   declared in a graph file's `predictions`, over the graph's own nodes and their `history` (the one shape
 *               of ./node-history.js, whatever substrate gave it): `inputs` and `targets` name nodes, with the values
 *               of each that they read (`values`, a `prefix`, or every number the node's history holds); `context` is
 *               how many observations the model sees, `horizon` how many ahead it predicts, `reality` which
 *               observations it reads (simulated and physical ones never mix)
 *   episodes    a history may hold many runs of one node: an observation's `ref.stream` names the run's stream it came
 *               from, so the observations of one stream, in `seq` order, are one episode; a window never crosses two
 *   over edges  a problem may read the edges of one kind instead (`{ edges, end? }`): each edge is one episode, its
 *               own history, and with `end` the history of the node at that end at the same times (a person's roles,
 *               each an `insider-of` edge of the company graph)
 *   its model   trained on first demand (the host's surrogates.mjs), recorded as a run of the graph file with the
 *               weights and a card as evidence: the episodes it was trained on (a fingerprint), the model's id (the
 *               SHA-256 of its weights), its error on held-out episodes beside persistence's
 *   drift       when the episodes' fingerprint changes, the cached model is scored on them: one whose error grew past
 *               `drift` times its trained error is trained again, and the check is recorded either way
 *   a set       a node whose history is a set (a scene's splats a frame: node-history.js `set`) is predicted by a set
 *               network (`model.kind: "set"`, PointNet-shaped: a shared MLP over each splat, a max over them, a shared
 *               MLP that moves each splat `horizon` frames on); scored by the Chamfer distance and the SSIM of
 *               rendered images (sim-splats.js) beside persistence, never by a normalized RMSE
 *   horizons    a problem may predict several horizons at once (`horizons`, ending at `horizon`): one network gives the
 *               targets at each, so a planner reads 3 s ahead directly and nothing is fed its own predictions
 *   a split     episodes are held out whole (`split: "episodes"`); a history that is one long series (a published
 *               daily rate) is split in time (`split: "time"`): the newest windows are held out, and no training
 *               window's targets reach into them, so the held-out error is a back-test
 *   a plan      a problem may read what a planner will set (`plan: { inputs, every }`): those values every `every`
 *               observations up to the horizon are inputs beside the context, so the surrogate predicts what a plan
 *               does (a planned surrogate: ./pick-plans.js ranks pick plans by it, and the engine checks the one chosen)
 *   an output   says it came from a surrogate (`from: { surrogate, problem, run }`); a run a surrogate stepped says
 *               so in run.json (`simulator: { driver: "surrogate", settings: { model, problem, trained } }`) and is
 *               never a simulator run's evidence (systems.js reads its reality as `surrogate`, below `simulation`)
 *
 *   the doors  the `runs` graph source, a problem's data, the cached surrogate that serves it and every answer are here,
 *               over a reader `io` of the graph's folder ({ dirs, text, bytes }: paths relative to that folder), so the
 *               local host, its MCP, the API and the graph explorer read and answer one way. Only the host trains.
 *
 * Pure but for `io`: episodes, windows, the network's forward pass, scores, the fingerprint, the drift decision, the
 * choice of the cached model and the answer's shape.
 */
import { historyOfFrames, historyOfRecords, historyOfSplatFrames, SPLAT_LAYOUT } from './node-history.js';
import { decodeFrames } from './bytes.js';
import { decodeSplats, encodeSplats, chamfer, renderSplats, ssim } from './splats.js';
import { sha256, hex } from './seals.js';

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const SURROGATE_DRIVER = 'surrogate';
export const MODEL_KINDS = Object.freeze(['mlp', 'set']);
export const SPLITS = Object.freeze(['episodes', 'time']);

/**
 * One item of `inputs` or `targets`: a node id, or `{ node, values?: [names], prefix? }`, or `{ node, until: <days> }`
 * (an input of a problem with `asOf`: the days from each row to the node's next observation, at most `until`; a calendar
 * of events, whose dates are published before they happen); or the edges of one kind,
 * `{ edges: <kind>, end?: "from" | "to", values?, prefix? }` (each edge of that kind one episode: its own history, or,
 * with `end`, the history of the node at that end, at the edge's observations' times). → the item, or a reason.
 */
export function itemOf(x) {
    if (typeof x === 'string' && x)
        return { node: x };
    if (!isObj(x) || (typeof x.node !== 'string' || !x.node) === (typeof x.edges !== 'string' || !x.edges))
        return { error: 'an input or a target is a node id, { node, values?: [names], prefix? } or { edges: <kind>, end?: from | to, values?, prefix? }' };
    const what = x.node ? `node ${x.node}` : `edges ${x.edges}`;
    for (const k of Object.keys(x))
        if (!['node', 'edges', 'end', 'values', 'prefix', 'until'].includes(k) || (k === 'end' && !x.edges) || (k === 'until' && !x.node))
            return { error: `an input or a target of ${what}: unknown field ${k}` };
    if (x.until !== undefined && !(Number.isInteger(x.until) && x.until >= 1 && x.until <= 3660 && x.values === undefined && x.prefix === undefined))
        return { error: `${what}: until is a whole number of days from 1 to 3660, and such an item reads no values` };
    if (x.end !== undefined && !['from', 'to'].includes(x.end))
        return { error: `${what}: end is from or to` };
    if (x.values !== undefined && !(Array.isArray(x.values) && x.values.length && x.values.every(v => typeof v === 'string' && v)))
        return { error: `${what}: values is a list of value names` };
    if (x.prefix !== undefined && (typeof x.prefix !== 'string' || !x.prefix))
        return { error: `${what}: prefix is text` };
    return { ...(x.node ? { node: x.node } : { edges: x.edges, ...(x.end ? { end: x.end } : {}) }), ...(x.values ? { values: x.values } : {}), ...(x.prefix ? { prefix: x.prefix } : {}), ...(x.until ? { until: x.until } : {}) };
}
/** The column of an `until` item: the days from each row to the node's next observation (`<node>/until`). */
export const UNTIL = 'until';
/** The name an item's columns start with: its node, or its edges' kind (`insider-of`, `insider-of.from`). */
export const itemName = it => it.node ?? (it.end ? `${it.edges}.${it.end}` : it.edges);

/** Validate a graph's `predictions` against its declared nodes and its sources' nodes. → null, or the first reason. */
export function predictionsProblem(graph) {
    const p = graph.predictions;
    if (p === undefined)
        return null;
    if (!Array.isArray(p))
        return 'predictions must be an array';
    // A node a host source gives (a `runs` source names its `node`) is a node of the graph before it resolves.
    const nodes = new Set([...(graph.nodes ?? []).map(n => n?.id), ...(graph.sources ?? []).map(s => s?.node).filter(Boolean)]), ids = new Set();
    for (const [i, x] of p.entries()) {
        const w = `predictions[${i}]`;
        if (!isObj(x) || !ID.test(x.id ?? '') || ids.has(x.id))
            return `${w} needs a unique id (lower-case letters, digits, - and _)`;
        ids.add(x.id);
        for (const k of Object.keys(x))
            if (!['id', 'label', 'inputs', 'targets', 'context', 'horizon', 'horizons', 'plan', 'reality', 'model', 'drift', 'holdout', 'split', 'seed', 'asOf'].includes(k))
                return `${w}: unknown field ${k}`;
        for (const k of ['inputs', 'targets']) {
            if (!Array.isArray(x[k]) || !x[k].length)
                return `${w}.${k} names one or more nodes of this graph`;
            for (const item of x[k]) {
                const it = itemOf(item);
                if (it.error)
                    return `${w}.${k}: ${it.error}`;
                if (it.node && !nodes.has(it.node))
                    return `${w}.${k}: ${it.node} is not a node of this graph`;
            }
        }
        // An episode is a node's run or an edge: a problem reads one or the other.
        const items = [...x.inputs, ...x.targets, ...(x.plan?.inputs ?? [])].map(itemOf);
        // Nodes observed on different days (a rate every day, a bill on business days) are read as of one node's days.
        if (x.asOf !== undefined && !(typeof x.asOf === 'string' && items.some(it => it.node === x.asOf && !it.until)))
            return `${w}.asOf is the node of the problem whose observations are its rows (each other node's value is its last at or before)`;
        if (x.targets.map(itemOf).some(it => it.until))
            return `${w}: an until item is an input, never a target`;
        if (items.some(it => it.until) && x.asOf === undefined)
            return `${w}: an until item reads days from a row's time: the problem names its rows (asOf)`;
        if (x.asOf !== undefined && (items.some(it => it.edges) || x.plan !== undefined || x.model?.kind === 'set'))
            return `${w}: asOf is for an mlp over nodes with no plan`;
        if (items.some(it => it.edges) && !items.every(it => it.edges && it.edges === items[0].edges))
            return `${w}: a problem over edges reads the edges of one kind (and the nodes at their ends) in every input and target`;
        if (items[0].edges && (x.plan !== undefined || x.model?.kind === 'set'))
            return `${w}: a problem over edges is an mlp with no plan`;
        for (const k of ['context', 'horizon'])
            if (!(Number.isInteger(x[k]) && x[k] >= 1 && x[k] <= 4096))
                return `${w}.${k} is a whole number of observations from 1 to 4096`;
        if (x.horizons !== undefined && !(Array.isArray(x.horizons) && x.horizons.length && x.horizons.every((h, j) => Number.isInteger(h) && h >= 1 && (j === 0 || h > x.horizons[j - 1])) && x.horizons.at(-1) === x.horizon))
            return `${w}.horizons is a list of whole numbers of observations, each larger than the one before, the last the horizon`;
        if (x.plan !== undefined) {
            if (!isObj(x.plan) || !Array.isArray(x.plan.inputs) || !x.plan.inputs.length || !(Number.isInteger(x.plan.every) && x.plan.every >= 1 && x.horizon % x.plan.every === 0) || Object.keys(x.plan).some(k => !['inputs', 'every'].includes(k)))
                return `${w}.plan is { inputs: [nodes], every: <observations, dividing the horizon> }: what a planner sets, read every \`every\` observations up to the horizon`;
            for (const item of x.plan.inputs) {
                const it = itemOf(item);
                if (it.error)
                    return `${w}.plan.inputs: ${it.error}`;
                if (!nodes.has(it.node))
                    return `${w}.plan.inputs: ${it.node} is not a node of this graph`;
            }
        }
        if ((x.horizons !== undefined || x.plan !== undefined) && x.model?.kind === 'set')
            return `${w}: a set model predicts its own horizon from its context; horizons and plan are for an mlp`;
        if (x.reality !== undefined && !['physical', 'simulation'].includes(x.reality))
            return `${w}.reality is physical or simulation (the observations it reads; the two never mix)`;
        if (x.model !== undefined && !(isObj(x.model) && MODEL_KINDS.includes(x.model.kind ?? 'mlp') && (x.model.hidden === undefined || (Array.isArray(x.model.hidden) && x.model.hidden.every(h => Number.isInteger(h) && h >= 1 && h <= 4096)))))
            return `${w}.model is { kind: ${MODEL_KINDS.join(' | ')}, hidden?: [widths], epochs?, lr? }`;
        if (x.model?.kind === 'set') {
            const one = k => x[k].length === 1 && typeof itemOf(x[k][0]).node === 'string' && !itemOf(x[k][0]).values && !itemOf(x[k][0]).prefix;
            if (!one('inputs') || !one('targets') || itemOf(x.inputs[0]).node !== itemOf(x.targets[0]).node)
                return `${w}: a set model reads one node's set and predicts it: inputs and targets are that one node`;
            if (x.model.width !== undefined && !(Number.isInteger(x.model.width) && x.model.width >= 8 && x.model.width <= 1024 && x.model.width % 2 === 0))
                return `${w}.model.width is an even whole number from 8 to 1024`;
            if (x.model.hidden !== undefined)
                return `${w}.model: a set model has a width, not hidden widths`;
        }
        if (x.drift !== undefined && !(Number.isFinite(x.drift) && x.drift >= 1))
            return `${w}.drift is how many times its trained error a model may reach on new data before it is trained again (≥ 1)`;
        if (x.holdout !== undefined && !(Number.isFinite(x.holdout) && x.holdout > 0 && x.holdout < 1))
            return `${w}.holdout is the share of episodes kept out of training (0 to 1)`;
        if (x.split !== undefined && !SPLITS.includes(x.split))
            return `${w}.split is ${SPLITS.join(' or ')}: whole episodes held out, or the newest windows of each`;
        if (x.split === 'time' && (x.model?.kind === 'set' || items[0].edges))
            return `${w}: a split in time is for an mlp over nodes`;
    }
    return null;
}

/** One problem of a graph definition, with its defaults. Throws with the reason. */
export function problemOf(graph, id) {
    const why = predictionsProblem(graph);
    if (why)
        throw Error(why);
    const x = (graph.predictions ?? []).find(p => p.id === id);
    if (!x)
        throw Error(`the graph declares no prediction ${id} (it declares ${(graph.predictions ?? []).map(p => p.id).join(', ') || 'none'})`);
    return {
        ...x, inputs: x.inputs.map(itemOf), targets: x.targets.map(itemOf), reality: x.reality ?? 'physical', drift: x.drift ?? 1.5,
        horizons: x.horizons ?? [x.horizon], plan: x.plan ? { inputs: x.plan.inputs.map(itemOf), every: x.plan.every } : null,
        holdout: x.holdout ?? 0.15, split: x.split ?? 'episodes', seed: x.seed ?? 1,
        model: x.model?.kind === 'set' ? { width: 128, epochs: 30, lr: 1e-3, ...x.model } : { kind: 'mlp', hidden: [256, 256], epochs: 60, lr: 1e-3, ...(x.model ?? {}) }
    };
}

/** The episodes of a resolved node's history of one reality: Map<ref.stream, observations in seq order>. */
export function episodesOf(node, reality) {
    const out = new Map();
    for (const o of node?.history ?? []) {
        if ((o.reality ?? 'physical') !== reality)
            continue;
        const key = o.ref?.stream ?? '';
        if (!out.has(key))
            out.set(key, []);
        out.get(key).push(o);
    }
    for (const list of out.values())
        list.sort((a, b) => (a.ref?.seq ?? 0) - (b.ref?.seq ?? 0) || Date.parse(a.at) - Date.parse(b.at));
    return out;
}

/** The value names an item reads of a node: its `values`, its `prefix`'s, or every number its first observation holds. */
export function namesOf(item, first) {
    const have = Object.keys(first?.values ?? {}).filter(k => typeof first.values[k] === 'number');
    if (item.values) {
        const missing = item.values.filter(v => !have.includes(v));
        if (missing.length)
            throw Error(`node ${item.node} holds no ${missing.slice(0, 3).join(', ')}`);
        return item.values;
    }
    const got = item.prefix ? have.filter(k => k.startsWith(item.prefix)) : have;
    if (!got.length)
        throw Error(`node ${item.node} holds no number${item.prefix ? ` starting with ${item.prefix}` : ''}`);
    return got;
}
/** A column's name: `<node>/<value>`, so two nodes' values never collide. */
export const column = (node, name) => `${node}/${name}`;

/**
 * The episodes of a problem over a resolved graph's nodes: the observations of each node joined by stream and seq,
 * each episode a table over the problem's columns. → { inputs, targets, episodes: [{ key, rows }] }.
 */
export function problemEpisodes(problem, nodesById, edges = []) {
    if (problem.model.kind === 'set')
        return setEpisodes(problem, nodesById);
    if (problem.inputs[0].edges)
        return edgeEpisodes(problem, nodesById, edges);
    const items = [...problem.inputs, ...problem.targets, ...(problem.plan?.inputs ?? [])], per = new Map();
    for (const it of items) {
        if (!nodesById.has(it.node))
            throw Error(`${problem.id}: the graph resolved no node ${it.node}`);
        if (!per.has(it.node))
            per.set(it.node, episodesOf(nodesById.get(it.node), problem.reality));
    }
    const firstOf = node => [...per.get(node).values()][0]?.[0];
    const cols = list => [...new Set(list.flatMap(it => (it.until ? [UNTIL] : namesOf(it, firstOf(it.node))).map(n => column(it.node, n))))];
    const inputs = cols(problem.inputs), targets = cols(problem.targets), planned = problem.plan ? cols(problem.plan.inputs) : [];
    const all = [...new Set([...inputs, ...targets, ...planned])];
    const keys = [...per.get(items[0].node).keys()].filter(k => [...per.values()].every(m => m.has(k))).sort();
    const episodes = [];
    for (const key of keys) {
        if (problem.asOf) {
            const { rows, times } = asOfRows(problem, items, per, key, all);
            if (rows.length > problem.context + problem.horizon)
                episodes.push({ key, rows, times });
            continue;
        }
        const bySeq = new Map();
        for (const [node, m] of per)
            for (const o of m.get(key)) {
                const seq = o.ref?.seq ?? o.at;
                if (!bySeq.has(seq))
                    bySeq.set(seq, {});
                const row = bySeq.get(seq);
                for (const [k, v] of Object.entries(o.values))
                    row[column(node, k)] = v;
            }
        const times = [...bySeq.keys()].sort((a, b) => (typeof a === 'number' ? a - b : String(a).localeCompare(String(b)))), rows = times.map(s => all.map(c => bySeq.get(s)[c]));
        // `times`: each row's seq or time, so a split in time can say from when it held out.
        if (rows.length > problem.context + problem.horizon)
            episodes.push({ key, rows, times });
    }
    const hs = problem.horizons ?? [problem.horizon], outputs = hs.length > 1 ? hs.flatMap(h => targets.map(t => `${t}@${h}`)) : targets;
    const plan = problem.plan ? { columns: planned, offsets: Array.from({ length: problem.horizon / problem.plan.every }, (_, k) => (k + 1) * problem.plan.every) } : null;
    return { inputs, targets, outputs, horizons: hs, plan, columns: all, episodes };
}

const DAY = 86400000;
/**
 * The rows of one episode read as of the `asOf` node's observations: a row each of its times, every other node's value
 * its last observation at or before that time (none before its first), and an `until` item the days to the node's next
 * observation at or after it, at most `until` (none before the node's first observation: a calendar that starts later
 * says nothing of the meetings before it, and none after its last). Nothing is read from after a row's time but a
 * calendar's dates. → { rows, times }.
 */
function asOfRows(problem, items, per, key, all) {
    // A time observed twice (a revision appended later) is one row.
    const ms = o => Date.parse(o.at), base = per.get(problem.asOf).get(key).filter((o, i, l) => l[i + 1]?.at !== o.at);
    const times = base.map(o => o.at), at = base.map(ms);
    const cols = new Map(all.map((c, i) => [c, i])), rows = at.map(() => new Array(all.length).fill(undefined));
    for (const node of new Set(items.map(it => it.node))) {
        const list = per.get(node).get(key), t = list.map(ms), until = items.find(it => it.node === node && it.until)?.until;
        const valueCols = all.filter(c => c.startsWith(`${node}/`) && c !== column(node, UNTIL));
        let j = -1, k = 0;
        for (let r = 0; r < at.length; r++) {
            while (j + 1 < list.length && t[j + 1] <= at[r])
                j++;
            if (j >= 0)
                for (const c of valueCols)
                    rows[r][cols.get(c)] = list[j].values[c.slice(node.length + 1)];
            if (until) {
                while (k < list.length && t[k] < at[r])
                    k++;
                if (at[r] >= t[0] && k < list.length)
                    rows[r][cols.get(column(node, UNTIL))] = Math.min(until, Math.round((t[k] - at[r]) / DAY));
            }
        }
    }
    return { rows, times };
}

/**
 * The episodes of a problem over the edges of one kind: each edge (`<from>→<to>`; two edges between the same two
 * nodes are one, their observations joined by time) one episode, a row each observation of its history, in time
 * order. An item with `end` reads the node at that end, at the same time (its observation then, or none).
 */
function edgeEpisodes(problem, nodesById, edges) {
    const kind = problem.inputs[0].edges, items = [...problem.inputs, ...problem.targets];
    const byKey = new Map();
    for (const e of edges) {
        if (e.kind !== kind)
            continue;
        const key = `${e.from}→${e.to}`, cur = byKey.get(key) ?? byKey.set(key, { from: e.from, to: e.to, at: new Map() }).get(key);
        for (const o of e.history ?? [])
            if ((o.reality ?? 'physical') === problem.reality && !cur.at.has(o.at))
                cur.at.set(o.at, o.values);
    }
    if (!byKey.size)
        throw Error(`${problem.id}: the graph resolved no edge of kind ${kind}`);
    const ends = new Map();
    const endAt = id => ends.get(id) ?? ends.set(id, new Map((nodesById.get(id)?.history ?? []).filter(o => (o.reality ?? 'physical') === problem.reality).map(o => [o.at, o.values]))).get(id);
    const valuesOf = (it, ep, at) => (it.end ? endAt(ep[it.end]).get(at) : ep.at.get(at));
    const sample = it => { for (const ep of byKey.values()) for (const at of ep.at.keys()) { const v = valuesOf(it, ep, at); if (v) return { values: v }; } return null; };
    const named = it => namesOf({ ...it, node: itemName(it) }, sample(it)).map(n => column(itemName(it), n));
    const inputs = [...new Set(problem.inputs.flatMap(named))], targets = [...new Set(problem.targets.flatMap(named))], all = [...new Set([...inputs, ...targets])];
    const read = all.map(c => { const cut = c.lastIndexOf('/'), it = items.find(i => itemName(i) === c.slice(0, cut)); return { it, name: c.slice(cut + 1) }; });
    const episodes = [];
    for (const [key, ep] of [...byKey].sort((a, b) => a[0].localeCompare(b[0]))) {
        const rows = [...ep.at.keys()].sort((a, b) => Date.parse(a) - Date.parse(b)).map(at => read.map(({ it, name }) => valuesOf(it, ep, at)?.[name]));
        if (rows.length > problem.context + problem.horizon)
            episodes.push({ key, rows });
    }
    const hs = problem.horizons ?? [problem.horizon], outputs = hs.length > 1 ? hs.flatMap(h => targets.map(t => `${t}@${h}`)) : targets;
    return { inputs, targets, outputs, horizons: hs, plan: null, columns: all, episodes };
}

/**
 * The episodes of a set problem: one node's observations that hold a set, by stream, each row a frame's set (its
 * bytes). Every set of the problem has one layout and one count. → { inputs, targets, columns, episodes, set }.
 */
function setEpisodes(problem, nodesById) {
    const node = problem.inputs[0].node;
    if (!nodesById.has(node))
        throw Error(`${problem.id}: the graph resolved no node ${node}`);
    const col = column(node, 'splats'), episodes = [];
    let count = null;
    for (const [key, list] of [...episodesOf(nodesById.get(node), problem.reality)].sort((a, b) => a[0].localeCompare(b[0]))) {
        const rows = list.filter(o => o.set?.layout === SPLAT_LAYOUT).map(o => o.set.bytes);
        if (!rows.length)
            continue;
        const n = list.find(o => o.set).set.count;
        if (count !== null && n !== count)
            throw Error(`${problem.id}: ${key} holds ${n} splats a frame, another episode ${count}: a set model reads one count`);
        count = n;
        if (rows.length > problem.context + problem.horizon)
            episodes.push({ key, rows });
    }
    if (count === null)
        throw Error(`${problem.id}: node ${node} holds no set (a splats stream) of reality ${problem.reality}`);
    return { inputs: [col], targets: [col], columns: [col], episodes, set: { layout: SPLAT_LAYOUT, count } };
}

/**
 * The windows of one episode (`rows` over `columns`): an input is the last `context` rows of the input columns, then
 * (a planned problem) the plan columns at each plan offset after the last; a target is the target columns at each of
 * `horizons` (default: the one `horizon`) after it. → { x, y, last, at } (`last`: the targets at the input's last row,
 * once a horizon: persistence's prediction; `at`: the row each window's input ends at).
 */
export function windowsOf(rows, columns, inputs, targets, { context, horizon, horizons = [horizon], plan = null }) {
    const ii = inputs.map(n => columns.indexOf(n)), oi = targets.map(n => columns.indexOf(n)), pi = plan ? plan.columns.map(n => columns.indexOf(n)) : [];
    const x = [], y = [], last = [], at = [];
    for (let t = context - 1; t + horizon < rows.length; t++) {
        const v = [];
        for (let c = t - context + 1; c <= t; c++)
            for (const i of ii)
                v.push(rows[c][i]);
        for (const k of plan?.offsets ?? [])
            for (const i of pi)
                v.push(rows[t + k][i]);
        const out = horizons.flatMap(h => oi.map(i => rows[t + h][i]));
        if (!v.every(Number.isFinite) || !out.every(Number.isFinite))
            continue;
        x.push(v);
        y.push(out);
        last.push(horizons.flatMap(() => oi.map(i => rows[t][i])));
        at.push(t);
    }
    return { x, y, last, at };
}

/** The forward pass of an exported MLP: normalize, layers (GELU between), the residual on the last frame, unnormalize. */
export function mlpPredict(model, x) {
    const { xMean, xStd, yMean, yStd, layers, residual } = model;
    let h = x.map((v, i) => (v - xMean[i]) / xStd[i]);
    layers.forEach((L, k) => {
        const out = new Array(L.b.length);
        for (let o = 0; o < L.b.length; o++) {
            let s = L.b[o];
            const row = L.w[o];
            for (let i = 0; i < h.length; i++)
                s += row[i] * h[i];
            out[o] = s;
        }
        h = k < layers.length - 1 ? out.map(gelu) : out;
    });
    // The network predicts the change from the last observation when `residual` names where each target sits in the
    // input's last observation; else the target itself.
    return h.map((v, o) => v * yStd[o] + yMean[o] + (residual ? x[residual[o]] : 0));
}
const gelu = v => 0.5 * v * (1 + Math.tanh(0.7978845608028654 * (v + 0.044715 * v * v * v)));

/** Error of predictions against truth, per target and in all: RMSE in each target's own units and normalized by its spread. */
export function scores(pred, truth, targets) {
    const n = truth.length, m = targets.length, rmse = new Array(m).fill(0), mean = new Array(m).fill(0), sd = new Array(m).fill(0);
    for (const row of truth)
        row.forEach((v, j) => { mean[j] += v / n; });
    for (const row of truth)
        row.forEach((v, j) => { sd[j] += (v - mean[j]) ** 2 / n; });
    for (let i = 0; i < n; i++)
        for (let j = 0; j < m; j++)
            rmse[j] += (pred[i][j] - truth[i][j]) ** 2 / n;
    // A target with no spread (a conserved total) is scored in its own units: dividing by round-off would be noise.
    const spread = j => { const s = Math.sqrt(sd[j]); return s > 1e-9 * (1 + Math.abs(mean[j])) ? s : 1; };
    const per = Object.fromEntries(targets.map((t, j) => [t, { rmse: Math.sqrt(rmse[j]), nrmse: Math.sqrt(rmse[j]) / spread(j) }]));
    const nrmse = targets.reduce((s, t) => s + per[t].nrmse, 0) / m;
    return { n, nrmse, per };
}

/**
 * Several surrogates of one target, and persistence, on the same held-out windows (docs/statistics.md § the graph,
 * "connected series"): `entries` [{ name, s, data }], each a served surrogate of several horizons and its problem's data
 * split in time. A window is the time of its input's last row; the windows compared are those every entry has, at or
 * after the latest held-out start among their cards, whose targets every horizon reaches. A window crosses a step when
 * the target moves by at least `step` from one observation to the next between its last row and that horizon.
 * → { target, from, windows, steps: [times], horizons: [{ ahead, n, rmse: { <name>, persistence }, step: { n, rmse } }] }.
 */
export function compareOnHeldOut(entries, { step = Infinity } = {}) {
    const target = entries[0].s.card.targets[0];
    if (entries.some(e => e.s.card.targets.length !== 1 || e.s.card.targets[0] !== target))
        throw Error(`compared surrogates predict one target, ${target}`);
    const hs = entries[0].s.card.horizons ?? [entries[0].s.card.horizon];
    if (entries.some(e => JSON.stringify(e.s.card.horizons ?? [e.s.card.horizon]) !== JSON.stringify(hs)))
        throw Error('compared surrogates predict the same horizons');
    const from = entries.map(e => Object.values(e.s.card.data.held_from ?? {})[0]?.at).filter(Boolean).sort().at(-1);
    if (!from)
        throw Error('compared surrogates are split in time: each card names where its held-out span starts');
    // Each entry's windows by time, and the target's own path (to find the steps).
    const byTime = entries.map(({ s, data }) => {
        const out = new Map(), shape = { ...data.problem, horizons: hs, plan: null };
        for (const e of data.episodes) {
            const w = windowsOf(e.rows, data.columns, data.inputs, data.targets, shape), ti = data.columns.indexOf(target);
            w.at.forEach((t, k) => { if (String(e.times[t]) >= from) out.set(String(e.times[t]), { x: w.x[k], y: w.y[k], last: w.last[k][0], next: String(e.times[t + 1]), path: e.rows.slice(t, t + hs.at(-1) + 1).map(r => r[ti]) }); });
        }
        return out;
    });
    const times = [...byTime[0].keys()].filter(t => byTime.every(m => m.has(t))).sort();
    const pred = entries.map(({ s }, i) => times.map(t => mlpPredict(s.model, byTime[i].get(t).x)));
    const ref = times.map(t => byTime[0].get(t)), steps = new Set();
    for (const w of ref)
        if (Math.abs(w.path[1] - w.path[0]) >= step)
            steps.add(w.next);
    const rmse = (list, f) => list.length ? Math.sqrt(list.reduce((a, i) => a + f(i) ** 2, 0) / list.length) : null;
    const horizons = hs.map((ahead, k) => {
        const all = times.map((_, i) => i), crossed = all.filter(i => ref[i].path.slice(0, ahead + 1).some((v, j, p) => j > 0 && Math.abs(v - p[j - 1]) >= step));
        const of = list => ({ ...Object.fromEntries(entries.map(({ name }, e) => [name, rmse(list, i => pred[e][i][k] - ref[i].y[k])])), persistence: rmse(list, i => ref[i].last - ref[i].y[k]) });
        return { ahead, n: all.length, rmse: of(all), step: { n: crossed.length, rmse: of(crossed) } };
    });
    return { target, from, windows: times.length, steps: [...steps].sort(), horizons };
}

/** Whether a cached model still serves episodes whose fingerprint changed: its error on them against its trained error. */
export function driftDecision({ trainedNrmse, newNrmse, drift }) {
    if (!Number.isFinite(newNrmse))
        return { retrain: true, reason: 'the new data gave no windows to score' };
    if (newNrmse > drift * trainedNrmse)
        return { retrain: true, reason: `its error on the new data is ${newNrmse.toFixed(4)}, more than ${drift} × its trained ${trainedNrmse.toFixed(4)}` };
    return { retrain: false, reason: `its error on the new data is ${newNrmse.toFixed(4)}, within ${drift} × its trained ${trainedNrmse.toFixed(4)}` };
}

/** The text a data fingerprint hashes: each episode's stream and how many observations it held. */
export const fingerprintText = episodes => episodes.map(e => `${e.key}#${e.rows.length}`).sort().join('\n');

// ── the doors: one reader of a graph's folder, the same everywhere ──────────────────────────────────────────────────

/** Paths joined and made plain (`.` and `a/..` taken out); a `..` above the start stays. */
const joinRel = (...parts) => {
    const out = [];
    for (const seg of parts.join('/').split('/')) {
        if (!seg || seg === '.')
            continue;
        if (seg === '..' && out.length && out.at(-1) !== '..')
            out.pop();
        else
            out.push(seg);
    }
    return out.join('/');
};
const jsonOr = (text, d = null) => { try { return text == null ? d : JSON.parse(text); } catch { return d; } };

/**
 * The `runs` graph source, `{ from: "runs", path, node, stream, values?, prefix?, settings? }`: every run's stream under
 * `<path>/runs/` as the node's history, each observation carrying the run's reality and its `ref` (the stream, as a
 * path from the graph's folder, and the frame or seq). A run a surrogate stepped is never read: a surrogate does not
 * learn from a surrogate. `io` reads the graph's folder. → { nodes: [{ id, history }], problems }.
 */
export async function runsHistory(s, io) {
    if (typeof s?.path !== 'string' || !s.path || s.path.startsWith('/') || typeof s.node !== 'string' || !s.node || typeof s.stream !== 'string' || !s.stream)
        throw Error('a runs source is { from: "runs", path: <a folder holding runs/>, node, stream, values?, prefix?, settings? }');
    const base = joinRel(s.path, 'runs'), history = [], problems = [];
    for (const id of [...await io.dirs(base)].sort()) {
        const runDir = joinRel(base, id), run = jsonOr(await io.text(joinRel(runDir, 'run.json')));
        if (!run || run.simulator?.driver === SURROGATE_DRIVER)
            continue;
        const dir = (await io.dirs(joinRel(runDir, 'streams'))).find(d => d === s.stream || d.startsWith(`${s.stream}@`));
        if (!dir)
            continue;
        const ref = joinRel(runDir, 'streams', dir);
        try {
            const meta = JSON.parse(await io.text(joinRel(ref, 'stream.json')));
            if (meta.encoding?.type === 'splats') {
                const raw = await io.bytes(joinRel(ref, 'data.bin')) ?? new Uint8Array(0);
                history.push(...historyOfSplatFrames(decodeFrames(meta.encoding, raw), meta.encoding.count, { started: run.started, stream: ref, reality: run.reality }));
            }
            else if (meta.encoding?.type === 'frames') {
                const fields = meta.encoding.fields, raw = await io.bytes(joinRel(ref, 'data.bin')) ?? new Uint8Array(0);
                // A Float64Array starts on an 8-byte boundary: a view into a pooled buffer may not.
                const bytes = raw.byteOffset % 8 ? raw.slice() : raw, rows = [];
                const f = new Float64Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 8 / fields.length) * fields.length);
                for (let i = 0; i < f.length; i += fields.length)
                    rows.push(f.subarray(i, i + fields.length));
                const names = s.values || s.prefix ? fields.filter(n => (s.values ?? []).includes(n) || (s.prefix && n.startsWith(s.prefix))) : fields;
                const extra = Object.fromEntries((s.settings ?? []).map(k => [k, run.simulator?.settings?.[k]]).filter(([, v]) => Number.isFinite(v)));
                history.push(...historyOfFrames(rows, fields, { started: run.started, stream: ref, reality: run.reality, names, extra }));
            }
            else {
                const text = await io.text(joinRel(ref, 'records.jsonl')) ?? '';
                history.push(...historyOfRecords(text.split('\n').filter(Boolean).map(l => JSON.parse(l)), { stream: ref, reality: run.reality }));
            }
        }
        catch (e) {
            problems.push({ path: ref, error: e.message });
        }
    }
    return { nodes: [{ id: s.node, history }], problems };
}

/** The fingerprint of a problem's episodes: the first 32 hex digits of the SHA-256 of fingerprintText. */
export const fingerprintOf = async episodes => hex(await sha256(fingerprintText(episodes))).slice(0, 32);

/**
 * The graph definition a problem is resolved from: when a source names each node the problem reads (`node`: a runs
 * source, a values file of one series), those sources only, so a problem over three series of a graph of hundreds reads
 * three files; else the whole definition. A source that names its node gives that node's history to a problem alone.
 */
export function problemGraph(def, id) {
    const p = problemOf(def, id);
    if (p.inputs[0].edges)
        return def;
    const nodes = new Set([...p.inputs, ...p.targets, ...(p.plan?.inputs ?? [])].map(it => it.node));
    const named = (def.sources ?? []).filter(s => isObj(s) && nodes.has(s.node));
    // The sources alone: no identity folder (`sameAs`) either; a source that names its node names it by its own id.
    return [...nodes].every(n => named.some(s => s.node === n)) ? { ...def, sources: named, sameAs: undefined } : def;
}

/** A problem's episodes over a resolved graph (resolveGraph's answer), with their fingerprint. */
export async function problemDataOf(def, id, graph) {
    const problem = problemOf(def, id);
    if (graph.problems?.length)
        throw Error(`${id}: the graph did not resolve: ${graph.problems.slice(0, 3).map(p => `${p.source}: ${p.error}`).join('; ')}`);
    const e = problemEpisodes(problem, new Map(graph.nodes.map(n => [n.id, n])), graph.edges ?? []);
    if (!e.episodes.length)
        throw Error(`${id}: no episode of the nodes holds more than ${problem.context + problem.horizon} observations of reality ${problem.reality}`);
    return { problem, ...e, fingerprint: await fingerprintOf(e.episodes) };
}

/** Which episodes are held out: a seeded shuffle, the first `holdout` share of them. */
function heldOut(episodes, problem) {
    let a = problem.seed >>> 0 || 1;
    const r = () => { a = (Math.imul(a ^ (a >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return a / 4294967296; };
    const order = episodes.map((x, i) => [r(), i]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
    return new Set(order.slice(0, Math.max(1, Math.round(episodes.length * problem.holdout))));
}

/**
 * The windows of a problem's episodes, each tagged with whether it is held out: its episode is (split `episodes`), or
 * it is among the newest `holdout` share of its episode's windows (split `time`; `heldFrom`, { <episode>: { index } },
 * names where the held-out span starts instead, as a card recorded it). In a split in time a window whose targets reach
 * past the first held-out window's last input is in neither set: training never sees a held-out target.
 */
export function windows(data, { heldFrom = null } = {}) {
    if (data.set)
        return setWindows(data);
    const { problem, episodes, columns, inputs, targets } = data, shape = { ...problem, horizons: data.horizons ?? [problem.horizon], plan: data.plan ?? null };
    const byTime = problem.split === 'time', held = byTime ? null : heldOut(episodes, problem), far = Math.max(...shape.horizons), from = {};
    const out = { x: [], y: [], last: [], held: [] };
    episodes.forEach((e, i) => {
        const w = windowsOf(e.rows, columns, inputs, targets, shape);
        const cut = !byTime ? null : heldFrom ? (heldFrom[e.key]?.index ?? Infinity) : w.at[w.at.length - Math.max(1, Math.round(w.at.length * problem.holdout))];
        if (byTime && Number.isFinite(cut))
            from[e.key] = { index: cut, ...(e.times ? { at: e.times[cut] } : {}) };
        for (let k = 0; k < w.x.length; k++) {
            const t = w.at[k], isHeld = byTime ? t >= cut : held.has(i);
            if (byTime && !isHeld && t + far > cut)
                continue;
            out.x.push(w.x[k]);
            out.y.push(w.y[k]);
            out.last.push(w.last[k]);
            out.held.push(isHeld);
        }
    });
    // A target that is also an input is learnt as a change from its last observation (the trainer's residual).
    const residual = targets.every(t => inputs.includes(t)) ? shape.horizons.flatMap(() => targets.map(t => (problem.context - 1) * inputs.length + inputs.indexOf(t))) : null;
    return { ...out, residual, heldEpisodes: byTime ? Object.keys(from) : [...held].map(i => episodes[i].key), ...(byTime ? { heldFrom: from } : {}) };
}

/**
 * The windows of a set problem: each `{ e, t }`, an episode's index and its frame "now" (the model reads frames
 * t - context + 1 … t and predicts frame t + horizon), tagged with whether its episode is held out.
 */
export function setWindows(data) {
    const { problem, episodes } = data, held = heldOut(episodes, problem), out = { at: [], held: [] };
    episodes.forEach((e, i) => {
        for (let t = problem.context - 1; t + problem.horizon < e.rows.length; t++) {
            out.at.push({ e: i, t });
            out.held.push(held.has(i));
        }
    });
    return { ...out, x: out.at, residual: null, heldEpisodes: [...held].map(i => episodes[i].key) };
}

/**
 * The forward pass of an exported set network (scripts/surrogates/train_set.py): `frames` the last `context` splat
 * sets (sim-splats.js columns), oldest first. Each splat's features (its position now, its moves over the context,
 * newest first, its colour now) are normalized and go through the encoder (GELU after each layer); the max over the
 * splats of the last is the scene's code; the decoder reads each splat's second layer beside the code and gives its
 * move, unnormalized and added to its position now. → Float64Array of the predicted positions (count × 3).
 */
export function setPredict(model, frames) {
    const { context, fMean, fStd, yMean, yStd, encoder: [e0, e1, e2], decoder: [d0, d1, d2] } = model, now = frames.at(-1), n = now.count;
    if (frames.length !== context || frames.some(f => f.count !== n))
        throw Error(`a set model reads the last ${context} sets, each of ${model.count} splats`);
    const layer = (L, x, act) => { const out = new Float64Array(L.b.length); for (let o = 0; o < L.b.length; o++) { const row = L.w[o]; let s = L.b[o]; for (let i = 0; i < x.length; i++) s += row[i] * x[i]; out[o] = act ? gelu(s) : s; } return out; };
    const nf = fMean.length, h2s = new Array(n), code = new Float64Array(e2.b.length).fill(-Infinity), f = new Float64Array(nf);
    for (let i = 0; i < n; i++) {
        let k = 0;
        for (let c = 0; c < 3; c++) f[k++] = now.positions[i * 3 + c];
        for (let s = 0; s < context - 1; s++) {
            const a = frames[context - 1 - s], b = frames[context - 2 - s];
            for (let c = 0; c < 3; c++) f[k++] = a.positions[i * 3 + c] - b.positions[i * 3 + c];
        }
        for (let c = 0; c < 3; c++) f[k++] = now.colors[i * 4 + c];
        for (let j = 0; j < nf; j++) f[j] = (f[j] - fMean[j]) / fStd[j];
        const h2 = layer(e1, layer(e0, f, true), true), h3 = layer(e2, h2, true);
        h2s[i] = h2;
        for (let j = 0; j < h3.length; j++) if (h3[j] > code[j]) code[j] = h3[j];
    }
    const out = new Float64Array(n * 3), z = new Float64Array(h2s[0].length + code.length);
    for (let i = 0; i < n; i++) {
        z.set(h2s[i]);
        z.set(code, h2s[i].length);
        const m = layer(d2, layer(d1, layer(d0, z, true), true), false);
        for (let c = 0; c < 3; c++) out[i * 3 + c] = now.positions[i * 3 + c] + m[c] * yStd[c] + yMean[c];
    }
    return out;
}
/** A set predicted: the splats now with the predicted positions (their colour, scale and rotation stay). */
export function movedSplats(now, positions) {
    return { ...now, positions: Float32Array.from(positions) };
}
/** The sets of a window as columns: the context frames, oldest first, and the frame `horizon` on (null past the end). */
export function setWindowFrames(model, episode, t) {
    const frames = [];
    for (let k = t - model.context + 1; k <= t; k++)
        frames.push(decodeSplats(episode.rows[k]));
    const later = episode.rows[t + model.horizon];
    return { frames, truth: later ? decodeSplats(later) : null };
}
/** How a prediction of a set and persistence's compare with the recorded set: Chamfer (m) and SSIM of renders from `camera`. */
export function setMetrics(predicted, now, truth, camera) {
    const img = c => renderSplats(c, camera), t = img(truth), W = camera.width, H = camera.height;
    return {
        chamfer_m: chamfer(predicted.positions, truth.positions), persistence_chamfer_m: chamfer(now.positions, truth.positions),
        ssim: ssim(img(predicted), t, W, H), persistence_ssim: ssim(img(now), t, W, H)
    };
}

/** The held-out error a card states, whatever its model: `{ error, persistence, metric }` (lower is better). */
export function cardError(card) {
    if (card.architecture?.kind === 'set' || card.error?.test_chamfer_m !== undefined)
        return { error: card.error.test_chamfer_m, persistence: card.error.persistence_test_chamfer_m ?? null, metric: 'chamfer_m' };
    return { error: card.error.test_nrmse, persistence: card.error.persistence_test_nrmse ?? null, metric: 'nrmse' };
}

/**
 * A model's error on a problem's held-out windows (`all`: on every window): → { nrmse, persistence, n } (a set model:
 * the mean Chamfer distance, at most `limit` windows evenly spaced, as `error`, and as `nrmse` for the drift rule).
 */
export function scoreOn(model, data, { all = false, limit = 96, heldFrom = null } = {}) {
    if (data.set) {
        const w = setWindows(data), idx = w.held.map((h, i) => (h || all ? i : -1)).filter(i => i >= 0);
        if (!idx.length)
            return { nrmse: NaN, error: NaN, persistence: NaN, n: 0 };
        const step = Math.max(1, Math.ceil(idx.length / limit)), pick = idx.filter((_, k) => k % step === 0);
        let e = 0, p = 0;
        for (const i of pick) {
            const { e: ei, t } = w.at[i], { frames, truth } = setWindowFrames(model, data.episodes[ei], t);
            e += chamfer(setPredict(model, frames), truth.positions) / pick.length;
            p += chamfer(frames.at(-1).positions, truth.positions) / pick.length;
        }
        return { nrmse: e, error: e, persistence: p, n: pick.length };
    }
    const w = windows(data, { heldFrom }), idx = w.held.map((h, i) => (h || all ? i : -1)).filter(i => i >= 0);
    if (!idx.length)
        return { nrmse: NaN, persistence: NaN, n: 0 };
    const truth = idx.map(i => w.y[i]), pred = idx.map(i => mlpPredict(model, w.x[i]));
    const names = data.outputs ?? data.targets;
    return { nrmse: scores(pred, truth, names).nrmse, persistence: w.residual ? scores(idx.map(i => w.last[i]), truth, names).nrmse : NaN, n: idx.length };
}

/** The recorded surrogates of a problem in the graph's folder, newest first: [{ id, run, card }] (`io` reads that folder). */
export async function cachedSurrogates(io, problemId) {
    const out = [];
    for (const id of await io.dirs('runs')) {
        const card = jsonOr(await io.text(`runs/${id}/evidence/card.json`));
        if (card?.problem !== problemId)
            continue;
        out.push({ id, card, run: jsonOr(await io.text(`runs/${id}/run.json`), {}) });
    }
    return out.sort((a, b) => String(b.run.started).localeCompare(String(a.run.started)) || b.id.localeCompare(a.id));
}
/** Whether a trained card is of the problem as `data` declares it: its columns, context, horizons, widths and split. */
function declaredAs(card, data) {
    const p = data.problem, same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const widths = data.set ? null : [card.architecture?.widths?.slice(1, -1), p.model.hidden];
    return same(card.inputs, data.inputs) && same(card.targets, data.targets) && card.context === p.context && card.horizon === p.horizon
        && same(card.horizons ?? [card.horizon], data.horizons ?? [p.horizon]) && (!widths || same(...widths)) && (card.data?.split ?? 'episodes') === (p.split ?? 'episodes');
}
/** The weights of a recorded surrogate. */
export const surrogateModel = async (io, c) => JSON.parse(await io.text(`runs/${c.id}/evidence/model.json`));

/**
 * Which recorded surrogate serves this data, decided from what is recorded (nothing is trained here):
 *   { serve: { model, card, run, trained: false, check? } }   the newest trained model, on this very data, or kept for it
 *                                                            by a recorded check
 *   { check, model, latest, retrain }                         the data changed: the check to record (the model scored on
 *                                                            the episodes it has not seen) and whether to train again
 *   { train: true, reason }                                   no surrogate of the problem as it is declared now is
 *                                                            trained yet
 * A model trained for the problem as it was declared before (other inputs, targets, context, horizons or widths) does
 * not serve it, whatever the data.
 */
export async function servingSurrogate(data, cached, load) {
    const problem = data.problem, latest = cached.find(c => c.card.kind === 'trained' && declaredAs(c.card, data));
    if (!latest)
        return { train: true, reason: `no surrogate of ${problem.id} as it is declared now is trained yet` };
    if (latest.card.data.fingerprint === data.fingerprint)
        return { serve: { model: await load(latest), card: latest.card, run: `runs/${latest.id}`, trained: false } };
    // A check of this model on this very data has already decided to keep it.
    const kept = cached.find(c => c.card.kind === 'drift-check' && c.card.of === `runs/${latest.id}` && c.card.data.fingerprint === data.fingerprint && !c.card.retrain);
    if (kept)
        return { serve: { model: await load(latest), card: latest.card, run: `runs/${latest.id}`, trained: false, check: `runs/${kept.id}` } };
    // Scored on what it has not seen: the episodes that are new or grew since it was trained (all of them when none is);
    // a split in time, on every window from its held-out span on (what it was scored on, and what came after).
    const seen = new Map(latest.card.data.episodes.map(e => [e.stream, e.length]));
    const unseen = data.episodes.filter(e => seen.get(e.key) !== e.rows.length), model = await load(latest);
    const score = latest.card.data.held_from ? scoreOn(model, data, { heldFrom: latest.card.data.held_from }) : scoreOn(model, unseen.length ? { ...data, episodes: unseen } : data, { all: !!unseen.length });
    const trained = cardError(latest.card), d = driftDecision({ trainedNrmse: trained.error, newNrmse: score.nrmse, drift: problem.drift });
    const check = { kind: 'drift-check', problem: problem.id, model: latest.card.model, of: `runs/${latest.id}`, data: { fingerprint: data.fingerprint, episodes: data.episodes.length, unseen_episodes: unseen.length, windows: score.n }, metric: trained.metric, nrmse: score.nrmse, trained_nrmse: trained.error, drift: problem.drift, retrain: d.retrain, reason: d.reason };
    return { check, model, latest, retrain: d.retrain };
}

/**
 * One prediction: `rows` the last `context` observations as { <node>/<value>: number }; a planned surrogate also reads
 * `plan`, one { <plan column>: number } for each of its plan offsets. Its output names the surrogate; a surrogate of
 * several horizons gives each (`path`), and `values` at the farthest.
 */
export function predict(s, rows, { plan = null } = {}) {
    const { model, card, run } = s;
    if (model.kind === 'set') {
        if (rows.length < model.context)
            throw Error(`${card.problem} needs the last ${model.context} sets`);
        const frames = rows.slice(-model.context).map(r => (r instanceof Uint8Array ? decodeSplats(r) : r));
        return { set: { layout: SPLAT_LAYOUT, count: model.count, bytes: encodeSplats(movedSplats(frames.at(-1), setPredict(model, frames))) }, horizon: model.horizon, from: { surrogate: card.model, problem: card.problem, run } };
    }
    if (rows.length < model.context)
        throw Error(`${card.problem} needs the last ${model.context} observations`);
    const x = [];
    for (const r of rows.slice(-model.context))
        for (const n of model.inputs) {
            if (!Number.isFinite(r[n]))
                throw Error(`${card.problem}: an observation has no ${n}`);
            x.push(r[n]);
        }
    if (model.plan) {
        if (!Array.isArray(plan) || plan.length !== model.plan.offsets.length)
            throw Error(`${card.problem} reads a plan: what is set ${model.plan.offsets.length} times ahead (observations ${model.plan.offsets.join(', ')})`);
        for (const p of plan)
            for (const n of model.plan.columns) {
                if (!Number.isFinite(p[n]))
                    throw Error(`${card.problem}: a step of the plan has no ${n}`);
                x.push(p[n]);
            }
    }
    const y = mlpPredict(model, x), hs = model.horizons ?? [model.horizon], m = model.targets.length;
    const path = hs.map((ahead, k) => ({ ahead, values: Object.fromEntries(model.targets.map((t, i) => [t, y[k * m + i]])) }));
    return { values: path.at(-1).values, horizon: model.horizon, ...(hs.length > 1 ? { path } : {}), from: { surrogate: card.model, problem: card.problem, run } };
}

/**
 * The surrogate fed its own predictions from observation `index` of an episode, `jumps` times (each `horizon`
 * observations ahead). An input it does not predict (t, a parameter) is the episode's own where the episode has that
 * observation; past the episode's end a parameter holds and `t` moves on at the episode's own step.
 * → [{ ahead, index, values, recorded? }] (`recorded`: the episode's own targets at that observation, when it has one).
 */
export function rolloutFrom(s, data, episode, index, jumps) {
    if (s.model.kind === 'set')
        throw Error(`${s.card.problem}: a set surrogate predicts its own horizon only; it is not fed its own predictions`);
    const m = s.model, cols = data.columns, ix = c => cols.indexOf(c), obj = row => Object.fromEntries(cols.map((c, i) => [c, row[i]]));
    if (!(Number.isInteger(index) && index >= m.context - 1 && index < episode.rows.length))
        throw Error(`${s.card.problem}: an observation of ${episode.key} is from index ${m.context - 1} (the model reads the last ${m.context}) to ${episode.rows.length - 1}`);
    const rows = episode.rows, hist = rows.slice(index - m.context + 1, index + 1).map(obj), own = m.inputs.filter(c => !m.targets.includes(c));
    const tCol = own.find(c => c.endsWith('/t')), dt = tCol && rows.length > 1 ? rows[1][ix(tCol)] - rows[0][ix(tCol)] : 0;
    if (m.plan && index + jumps * m.horizon >= rows.length)
        throw Error(`${s.card.problem} reads what was set ahead: ${episode.key} has it up to observation ${rows.length - 1}, not ${index + jumps * m.horizon}`);
    const planAt = i => m.plan ? m.plan.offsets.map(k => Object.fromEntries(m.plan.columns.map(c => [c, rows[i + k][ix(c)]]))) : null;
    const out = [];
    for (let k = 1; k <= jumps; k++) {
        const at = index + k * m.horizon, one = predict(s, hist, { plan: planAt(index + (k - 1) * m.horizon) }), p = one.values, rec = rows[at], next = { ...hist.at(-1), ...p };
        for (const c of own)
            next[c] = rec ? rec[ix(c)] : c === tCol ? hist.at(-1)[c] + m.horizon * dt : hist.at(-1)[c];
        hist.push(next);
        hist.shift();
        out.push({ ahead: k * m.horizon, index: at, values: p, ...(one.path ? { path: one.path } : {}), ...(rec ? { recorded: Object.fromEntries(m.targets.map(c => [c, rec[ix(c)]])) } : {}) });
    }
    return out;
}

export const SURROGATE_EVIDENCE = 'a surrogate\'s prediction: never a simulator run\'s evidence, never physical evidence';
/** What every surrogate answer says of the surrogate that made it: its model, its held-out error, its card. */
export function surrogateOf(s) {
    const c = s.card, e = cardError(c);
    return {
        reality: SURROGATE_DRIVER, model: c.model, problem: c.problem, label: c.label ?? null, run: s.run, trained: !!s.trained, ...(s.check ? { check: s.check } : {}),
        held_out_error: e.error, persistence_error: e.persistence,
        error: e.metric === 'chamfer_m'
            ? 'Chamfer distance in metres on held-out episodes (half the mean nearest distance each way between the predicted and the recorded splats); the card also gives the SSIM of rendered images'
            : 'normalized RMSE on held-out episodes (each target\'s RMSE over its spread, averaged over the targets)',
        ...(e.metric === 'chamfer_m' ? { held_out_ssim: c.error.test_ssim, persistence_ssim: c.error.persistence_test_ssim } : {}),
        // The card without its list of episodes (hundreds of streams): their count, the held-out count and the fingerprint.
        card: { ...c, data: { fingerprint: c.data.fingerprint, episodes: c.data.episodes.length, held_out: c.data.held_out.length, windows: c.data.windows } }
    };
}

/**
 * The answer to `predict { graph, problem, at?, horizon? }`: the surrogate's prediction `horizon` observations after
 * `at` (default: the problem's own horizon after the last observation of the last episode). `at` is `{ episode, index }`:
 * an episode's key (a run's stream, as a path from the graph's folder) and an observation of it (default its last). A
 * horizon of several of the problem's horizons is a rollout, each step fed the one before.
 */
export function predictionAnswer(s, data, { at, horizon } = {}) {
    if (s.model.kind === 'set')
        return setAnswer(s, data, { at, horizon });
    const m = s.model, h = horizon ?? m.horizon, hs = m.horizons ?? [m.horizon];
    // A surrogate of several horizons answers each of them at once, never fed its own predictions.
    if (hs.length > 1 && !hs.includes(h))
        throw Error(`${s.card.problem} predicts ${hs.join(', ')} observations ahead: horizon is one of them`);
    if (hs.length === 1 && !(Number.isInteger(h) && h >= m.horizon && h % m.horizon === 0 && h / m.horizon <= 4096))
        throw Error(`${s.card.problem} predicts ${m.horizon} observation${m.horizon === 1 ? '' : 's'} ahead: horizon is a whole multiple of ${m.horizon}`);
    if (at !== undefined && !(isObj(at) && (at.episode === undefined || typeof at.episode === 'string') && (at.index === undefined || Number.isInteger(at.index))))
        throw Error('at is { episode: <a run\'s stream, as a path from the graph\'s folder>, index: <an observation of it> }');
    const episodes = [...data.episodes].sort((a, b) => a.key.localeCompare(b.key));
    const episode = at?.episode ? episodes.find(e => e.key === at.episode) : episodes.at(-1);
    if (!episode)
        throw Error(`${s.card.problem}: no episode ${at.episode} (an episode is a run's stream, such as ${episodes[0]?.key})`);
    const index = at?.index ?? episode.rows.length - 1;
    if (hs.length > 1) {
        const step = rolloutFrom(s, data, episode, index, 1)[0], path = step.path.filter(x => x.ahead <= h), rec = episode.rows[index + h], ix = c => data.columns.indexOf(c);
        return {
            reality: SURROGATE_DRIVER, surrogate: surrogateOf(s), evidence: SURROGATE_EVIDENCE,
            at: { episode: episode.key, index, observations: episode.rows.length }, horizon: h, values: path.at(-1).values,
            ...(rec ? { recorded: Object.fromEntries(m.targets.map(c => [c, rec[ix(c)]])) } : {}), path
        };
    }
    const steps = rolloutFrom(s, data, episode, index, h / m.horizon), last = steps.at(-1);
    return {
        reality: SURROGATE_DRIVER, surrogate: surrogateOf(s), evidence: SURROGATE_EVIDENCE,
        at: { episode: episode.key, index, observations: episode.rows.length }, horizon: h, values: last.values,
        ...(last.recorded ? { recorded: last.recorded } : {}), ...(steps.length > 1 ? { path: steps.map(({ ahead, values }) => ({ ahead, values })) } : {})
    };
}

const base64 = bytes => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };
/**
 * The answer of a set surrogate: the splats `horizon` observations after `at` (only the problem's own horizon), as
 * .splat records in base64, and, where the episode has that observation, the recorded splats' Chamfer distance and
 * rendered SSIM against the prediction and against persistence (the card's camera).
 */
function setAnswer(s, data, { at, horizon } = {}) {
    const m = s.model;
    if (horizon !== undefined && horizon !== m.horizon)
        throw Error(`${s.card.problem} predicts ${m.horizon} observations ahead, and a set surrogate is not fed its own predictions: horizon is ${m.horizon}`);
    if (at !== undefined && !(isObj(at) && (at.episode === undefined || typeof at.episode === 'string') && (at.index === undefined || Number.isInteger(at.index))))
        throw Error('at is { episode: <a run\'s stream, as a path from the graph\'s folder>, index: <an observation of it> }');
    const episodes = [...data.episodes].sort((a, b) => a.key.localeCompare(b.key));
    const episode = at?.episode ? episodes.find(e => e.key === at.episode) : episodes.at(-1);
    if (!episode)
        throw Error(`${s.card.problem}: no episode ${at.episode} (an episode is a run's stream, such as ${episodes[0]?.key})`);
    const index = at?.index ?? episode.rows.length - 1;
    if (!(index >= m.context - 1 && index < episode.rows.length))
        throw Error(`${s.card.problem}: an observation of ${episode.key} is from index ${m.context - 1} (the model reads the last ${m.context}) to ${episode.rows.length - 1}`);
    const { frames, truth } = setWindowFrames(m, episode, index), predicted = movedSplats(frames.at(-1), setPredict(m, frames));
    return {
        reality: SURROGATE_DRIVER, surrogate: surrogateOf(s), evidence: SURROGATE_EVIDENCE,
        at: { episode: episode.key, index, observations: episode.rows.length }, horizon: m.horizon,
        splats: { layout: SPLAT_LAYOUT, count: m.count, base64: base64(encodeSplats(predicted)) },
        ...(truth ? { recorded: setMetrics(predicted, frames.at(-1), truth, s.card.render.camera) } : {})
    };
}

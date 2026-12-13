/**
 * A simulation as a graph source (docs/formats.md § graphs, `{ "from": "sim" }`): a design's scene's entities are nodes and
 * its relations edges. Given one of its runs, each node carries what the run recorded for it at a moment (its state,
 * what every economic system computed for it, its forecasts and their errors), and the source returns `summary`, every
 * forecast's error over the whole run. The graph explorer, its globe and its table are then surfaces of that run.
 * Nothing is copied: the graph is what the files say now.
 *
 *   { "from": "sim", "path": "../geo-hormuz/geo-hormuz.3d.tsx", "run": "../geo-hormuz/runs/<id>", "at": "end" | <seconds> }
 *
 * A society's actors (`"system": "<id>"` of a `society` system): the actors are the nodes and their relations the
 * edges (contracts, ownership, votes, influence, and the money each pair moved in the step: trade, wages, dividends,
 * taxes, transfers) at the moment `at` of the run, its playhead. A frame records the society's aggregates only, so the
 * actors' state there is the kernel stepped to that moment with the run's parameters and the acts its
 * `streams/sim-input@<replica>` records took effect (society-run.js), and refused when its aggregates are not the
 * frame's. A negotiation live in the step before the playhead (its `decisions@<replica>` records) is an edge
 * `negotiates` from its opener to each party, its data the talk's state then (`open`, or how it ended in that step), its
 * rounds and its standing terms. Without a run, the declared actors at step 0.
 *
 * `path` (the design's file) and `run` (a run folder) are relative to the graph file's folder, like every source. Pure: the host passes `read` (text) and
 * `readBytes` (bytes) over its files, `list(folder)` (the paths or names under a folder: the run's sim stream is the folder
 * `streams/sim@<replica>` of the replica that ran it), and `declare(path, text)`: what its code declares (it runs the
 * code in its sandbox): a design's graph (designs.js readDesign reads it), or the design read.
 */
import { resolvePath, dirOf } from './graphs.js';
import { sceneOf, resolveSim } from './sim.js';
import { simGraph, frameAt, forecastScores } from './sim-entities.js';
import { DESIGN_FILE } from './catalogs.js';
import { readDesign } from './designs.js';
import { strandOf } from './sync.js';
import { createSociety } from './sim-society.js';
import { appliedActs, frameDisagreement, recordedCommands, recordsOf, societyAt, societyGraph } from './society-run.js';
import { talksAt } from './society-negotiation.js';

// A talk's standing terms as an edge's fields: a policy's axes as `policy_<d>`.
const flatTerms = terms => Object.fromEntries(Object.entries(terms ?? {}).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x, i) => [`${k}_${i}`, x]) : [[k, v]])));

/** Every forecast's error over the whole run, keyed by its `err.<entity>.<target>` column (the scores of forecastScores). */
function errorSummary(fields, data) {
    const bytes = ArrayBuffer.isView(data) ? data : new Uint8Array(data), size = fields.length * 8, count = Math.floor(bytes.byteLength / size);
    const view = new DataView(bytes.buffer, bytes.byteOffset, count * size);
    const frames = Array.from({ length: count }, (_, i) => Float64Array.from(fields, (_f, k) => view.getFloat64(i * size + k * 8, true)));
    return Object.fromEntries(forecastScores(fields, frames).map(r => [`err.${r.entity}.${r.target}`, { n: r.n, bias: r.bias, mae: r.mae, rmse: r.rmse }]));
}

/** The run's sim stream folder: the one strand `sim@<replica>` under its streams/ (frames of one engine cannot be merged). */
async function simFolder(run, list) {
    const under = `${run}/streams/`, listed = list ? await list(`${run}/streams`) : [];
    const names = new Set((listed ?? []).map(p => String(p)).map(p => (p.startsWith(under) ? p.slice(under.length) : p).split('/')[0]).filter(n => strandOf(n)?.stream === 'sim'));
    if (!names.size)
        throw Error('the run has no sim stream (streams/sim@<replica>/stream.json with its fields)');
    if (names.size > 1)
        throw Error(`the run has ${names.size} sim streams (${[...names].sort().join(', ')}): frames of two replicas are not one simulation`);
    return `${under}${[...names][0]}`;
}

export async function simSource(spec, { graphPath = '', read, readBytes, declare, list }) {
    const base = dirOf(graphPath), problems = [];
    const path = typeof spec.path === 'string' ? resolvePath(base, spec.path) : null;
    if (!path || !DESIGN_FILE.test(path))
        throw Error('a sim source names a design (its <name>.3d.tsx) by its path');
    const text = await read(path);
    if (text === null || text === undefined)
        throw Error(`no such file ${path}`);
    const doc = await declare(path, text);
    const declared = sceneOf(doc?.address ? doc : readDesign(doc, path));
    let scene = resolveSim(declared).scene, values = null, summary = null, frame = null, folder = null, run = null;
    if (spec.run !== undefined) {
        run = typeof spec.run === 'string' ? resolvePath(base, spec.run.replace(/\/$/, '')) : null;
        if (!run)
            throw Error('run is the path of a run folder');
        try {
            const runJson = JSON.parse((await read(`${run}/run.json`)) ?? 'null');
            if (!runJson)
                throw Error('no run.json');
            // The parameters the run used (`simulator.settings.param.<name>`), so that declared values match what ran.
            const params = Object.fromEntries(Object.entries(runJson.simulator?.settings ?? {}).filter(([k]) => k.startsWith('param.')).map(([k, v]) => [k.slice(6), v]));
            scene = resolveSim(declared, params).scene;
            folder = await simFolder(run, list);
            const stream = JSON.parse((await read(`${folder}/stream.json`)) ?? 'null');
            const fields = stream?.encoding?.fields;
            if (!Array.isArray(fields))
                throw Error(`the run has no sim stream (${folder}/stream.json with its fields)`);
            const bytes = readBytes ? await readBytes(`${folder}/data.bin`) : null;
            if (!bytes)
                throw Error(`the run's ${folder}/data.bin could not be read here`);
            const f = frameAt(fields, bytes, spec.at ?? 'end');
            if (!f)
                throw Error('the run recorded no frame yet');
            frame = f;
            values = f.values;
            // What each forecast's error was over the whole run, not just at this moment (the charts show
            // the error column; a run's answer is its bias, mean absolute error and RMS).
            summary = errorSummary(fields, bytes);
        }
        catch (e) {
            problems.push({ path: run ?? String(spec.run), error: e.message });
        }
    }
    if (spec.system !== undefined) {
        const y = (scene.systems ?? []).find(s => s.id === spec.system && s.kind === 'society');
        if (!y)
            throw Error(`${path} has no society system ${spec.system}`);
        if (spec.run === undefined)
            return { ...societyGraph(createSociety(y, { flows: true }), y), problems };
        if (!frame)
            return { nodes: [], edges: [], problems };
        try {
            // The run's own commands, from the strand of the replica that stepped its frames.
            const strand = s => folder.replace(/\/sim@([^/]+)$/, `/${s}@$1`) + '/records.jsonl';
            const input = recordsOf(await read(strand('sim-input')));
            const step = Math.round(frame.t * scene.hz), kernel = societyAt(y, appliedActs(recordedCommands(input), y.id), step);
            const off = frameDisagreement(kernel, y, frame.values);
            if (off)
                throw Error(`at step ${step} the run recorded ${off.name} ${off.recorded}, and the society model computes ${off.computed} from the run's parameters and acts: the run was stepped by another model`);
            const g = societyGraph(kernel, y);
            // The talks of the step before the playhead (society-negotiation.js), an edge from the opener to each party.
            for (const k of talksAt(recordsOf(await read(strand('decisions'))), step))
                for (const to of k.with)
                    g.edges.push({ from: k.opener, to, kind: 'negotiates', label: `${k.topic}: ${k.state}`, data: { weight: 1, negotiation: k.id, topic: k.topic, state: k.state, round: k.round, offered_by: k.by, ...flatTerms(k.terms) } });
            return { ...g, moment: { t: frame.t, step, frame: frame.frame, frames: frame.frames }, problems };
        }
        catch (e) {
            problems.push({ path: run, error: e.message });
            return { nodes: [], edges: [], problems };
        }
    }
    const g = simGraph(scene, values);
    return { ...g, ...(summary ? { summary } : {}), problems };
}

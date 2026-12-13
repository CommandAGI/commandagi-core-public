/**
 * Surrogates on this host (packages/domain/world/surrogates.js has the format, the arithmetic and the doors' one way of
 * reading and answering; the design and the numbers in docs/research/social-sim-surrogate.md):
 *
 *   folderReader      the graph's folder on this computer as the domain's reader ({ dirs, text, bytes })
 *   runsSource        the graph source `{ "from": "runs", … }` (the domain's runsHistory) under a folder of this computer
 *   folderHome        a graph file of this computer as the place it is read and its runs are recorded
 *   driveHome         a graph file of an account's Drive, the same, through the platform's account files door
 *                     (`/accounts/<id>/files/…`, adapters/files.js AccountSource): nothing of it is on this computer
 *   ensureSurrogate   the model of one prediction problem of a graph file, trained on first demand: a recorded run of
 *                     the graph file (`runs/<id>/`, kind recipe, no reality: it records no device and no simulator)
 *                     whose evidence is the weights (`evidence/model.json`) and the card (`evidence/card.json`: the
 *                     episodes and their fingerprint, the model id, held-out error beside persistence's, the trainer).
 *                     A later call finds it by the problem and the fingerprint. When the data changed, the cached model
 *                     is scored on it: within `drift` × its trained error it is kept, past that it is trained again;
 *                     either way a run records the check and its reason. `beforeWrite` is called before either run is
 *                     recorded (the MCP's gate: a principal, a files grant)
 *   recordPrediction  a prediction (an answer, a drawing of it) as a run of the graph file whose card says it came
 *                     from a surrogate
 *   runSurrogate      a simulated run of a world whose frames the surrogate stepped instead of the engine:
 *                     `simulator: { driver: "surrogate", settings: { model, problem, trained } }` in run.json
 *
 * A set problem (a scene's splats) is trained the same way by the set network (scripts/surrogates/train_set.py, which
 * train.py runs), and its forward pass and metrics are checked here against the trainer's (`trainSet`).
 *
 * Training runs the trainer (scripts/surrogates/train.py, PyTorch) as a job on a rented GPU, never on this computer
 * (AGENTS.md § no machine of ours): the platform launches it on its GPU place and bills the caller (`platformTrainer`,
 * `POST /v1/compute/jobs/launch`, docs/compute.md § GPU jobs, "from the platform"), or, for a caller that holds a pool
 * place's lines itself, the place's own launcher does (`poolTrainer`, ./pool-jobs.mjs). A job's run names the place,
 * the seconds and the cost (the card's `trainer.job`, the run's summary). The forward pass at prediction time is the
 * pure `mlpPredict`, so a prediction needs no Python.
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunWriter } from '../adapters/streams.js';
import { AccountSource } from '../adapters/files.js';
import { SimEngine } from '../adapters/sim-engine.js';
import { platformGpuPlace } from '../adapters/platform-gpu-jobs.js';
import { resolveSim, SIM_STATE } from '../../domain/world/sim.js';
import { resolveGraph } from '../../domain/world/graphs.js';
import { companySource } from '../../domain/world/company-graph.js';
import { capturesSource } from '../../domain/world/captures.js';
import { mlpPredict, runsHistory, problemDataOf, problemGraph, windows, cachedSurrogates, surrogateModel, servingSurrogate, predict, setPredict, setWindowFrames, setMetrics, movedSplats, SURROGATE_DRIVER, SURROGATE_EVIDENCE, surrogateOf } from '../../domain/world/surrogates.js';
import { decodeSplats, cameraFor } from '../../domain/world/splats.js';
import { folderSink } from './control.mjs';
import { repoRoot } from './paths.mjs';
import { runScene } from './scene-runs.mjs';
import { runPoolJob } from './pool-jobs.mjs';

export { predict, windows, scoreOn } from '../../domain/world/surrogates.js';

const sha = b => createHash('sha256').update(b).digest('hex');
const TRAINING = Object.freeze({ id: 'surrogate', dir: 'out', medium: 'records', format: 'surrogate-training' });

/**
 * A folder of this computer as the domain's reader: paths relative to it; a missing file reads null, a missing folder
 * lists nothing. `list(p)` is every file under a folder, at any depth.
 */
export function folderReader(dir) {
    const at = p => path.resolve(dir, p);
    return {
        dirs: async p => (await readdir(at(p), { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory()).map(e => e.name),
        list: async p => (await readdir(at(p), { recursive: true, withFileTypes: true }).catch(() => [])).filter(e => e.isFile()).map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')),
        text: p => readFile(at(p), 'utf8').catch(() => null),
        bytes: async p => { const b = await readFile(at(p)).catch(() => null); return b && new Uint8Array(b.buffer, b.byteOffset, b.byteLength); }
    };
}

/** The `runs` graph source, reading under `graphDir`. */
export const runsSource = graphDir => s => runsHistory(s, folderReader(graphDir));

/**
 * Where a graph file is read and its runs are recorded: { name (the file's name), def (its definition), io (the
 * domain's reader of its folder), sink (RunWriter's sink at its folder), at (its address or path, for a message),
 * drive (a reader of the drive the file is in, by paths from its root, and the graph's path there: a company source
 * reads records from a folder above the graph's) }.
 */
export async function folderHome(graphFile) {
    const dir = path.dirname(graphFile), abs = path.resolve(graphFile), fs = folderReader(path.parse(abs).root);
    return { name: path.basename(graphFile), def: JSON.parse(await readFile(graphFile, 'utf8')), io: folderReader(dir), sink: folderSink(dir), at: graphFile, drive: { graphPath: abs.slice(path.parse(abs).root.length).split(path.sep).join('/'), text: fs.text, list: fs.list } };
}

/**
 * A graph file of an account's Drive (`source`: an AccountSource, writable for a run to be recorded; `file`: the graph's
 * path in the home). The folder is listed once, with every file under it, and again after a write; a read is one
 * file's bytes.
 */
export async function driveHome(source, file, { at = `${source.id}/${file}` } = {}) {
    const cut = file.lastIndexOf('/'), base = cut < 0 ? '' : file.slice(0, cut), name = file.slice(cut + 1);
    const full = p => [base, p].filter(Boolean).join('/');
    let listing = null;
    const files = async () => (listing ??= new Set((await source.files(base, { fresh: true })).map(f => f.path)));
    // Every listed file of a `runs/` folder is read once, 16 at a time, the first time one of them is asked for: a runs
    // source reads them all, and one at a time over the network the society's 2,132 files took 12 minutes. Any other
    // file is read when asked (a statistics graph's folder holds hundreds of MB; a problem reads three files of it). A
    // read the door fails for a moment (a 404 or a 5xx for a file the listing just named, a connection cut: each seen
    // on the production door, 2026-11-03) is asked again; a read changes nothing.
    const again = async (p, tries = 5) => { for (let i = 1; ; i++) { try { return await source.readBytes(p); } catch (e) { if (i >= tries || (e.status !== undefined && e.status !== 404 && e.status < 500)) throw e; await new Promise(r => setTimeout(r, 500 * 2 ** i)); } } };
    let bytes = new Map();
    const runsOf = f => { const i = `/${f}`.lastIndexOf('/runs/'); return i < 0 ? null : f.slice(0, i + 5); };
    const all = group => bytes.get(group) ?? bytes.set(group, (async () => {
        const list = [...await files()].filter(f => f.startsWith(group)), out = new Map();
        let next = 0;
        await Promise.all(Array.from({ length: 16 }, async () => { while (next < list.length) { const f = list[next++]; out.set(f, await again(f)); } }));
        return out;
    })()).get(group);
    const read = async p => { const f = full(p); if (!(await files()).has(f)) return null; const g = runsOf(f); return g ? ((await all(g)).get(f) ?? again(f)) : again(f); };
    const io = {
        async dirs(p) {
            const prefix = p ? `${full(p)}/` : (base ? `${base}/` : ''), out = new Set();
            for (const f of await files())
                if (f.startsWith(prefix) && f.slice(prefix.length).includes('/'))
                    out.add(f.slice(prefix.length).split('/')[0]);
            return [...out];
        },
        list: async p => { const prefix = p ? `${full(p)}/` : (base ? `${base}/` : ''); return [...await files()].filter(f => f.startsWith(prefix)).map(f => (base ? f.slice(base.length + 1) : f)); },
        text: async p => { const b = await read(p); return b && new TextDecoder().decode(b); },
        bytes: read
    };
    const changed = r => { listing = null; bytes = new Map(); return r; };
    const sink = {
        root: at,
        write: (rel, bytes, opts) => source.write(full(rel), bytes, opts).then(changed),
        append: (rel, bytes, opts) => source.append(full(rel), bytes, opts).then(changed),
        read: async rel => ({ bytes: await source.readBytes(full(rel)) })
    };
    const text = await io.text(name);
    if (text === null)
        throw Object.assign(Error(`${at} does not exist`), { status: 404 });
    const drive = {
        graphPath: file,
        text: async p => { try { return new TextDecoder().decode(await again(p)); } catch (e) { if (e.status === 404) return null; throw e; } },
        list: async d => (await source.files(d, { fresh: true })).map(f => f.path)
    };
    return { name, def: JSON.parse(text), io, sink, at, drive };
}

/** The home `account` (an account id or a home's name) of the platform at `api`, as this host's key reads and writes it. */
export const accountDrive = ({ api, apiKey }, account, fetchImpl = fetch) => new AccountSource(account, {
    writable: true, bases: null,
    fetchImpl: (url, init = {}) => fetchImpl(String(url).replace(/^\/platform\/v1\//, `${api.replace(/\/+$/, '')}/v1/`), { ...init, headers: { ...init.headers, authorization: `Bearer ${apiKey}` } })
});

/** A graph file resolved on this host (`def`: the file's definition, or the part a problem reads), with the sources a host gives (`runs`, `company`). */
export async function homeGraph(home, def = home.def) {
    return resolveGraph(def, { graphPath: home.name, read: home.io.text, list: home.io.list, extra: { runs: s => runsHistory(s, home.io), company: (s, c) => companySource(s, { ...c, graphPath: home.drive.graphPath, read: home.drive.text, list: home.drive.list }), captures: (s, c) => capturesSource(s, { ...c, graphPath: home.drive.graphPath, read: home.drive.text, list: home.drive.list }) } });
}

/** A problem's episodes as the graph resolves them, with their fingerprint (`where`: a graph file's path, or a home). */
export async function problemData(where, id) {
    const home = typeof where === 'string' ? await folderHome(where) : where;
    return problemDataOf(home.def, id, await homeGraph(home, problemGraph(home.def, id)));
}

const TRAINER = path.join(repoRoot, 'scripts/surrogates/train.py'), SET_TRAINER = path.join(repoRoot, 'scripts/surrogates/train_set.py');
const TRAINER_OUTPUTS = ['model.json', 'metrics.json', 'check.json'];

/**
 * The trainer as a job of the compute pool (./pool-jobs.mjs `runPoolJob`): on a GPU place (`place`: that place only),
 * billed through `billing` with a cap of `maxUsd`. → the job's place, seconds and cost, which the card records.
 * `program` is the trainer (a test passes its stand-in at that edge).
 */
export const poolTrainer = ({ pool, billing, maxUsd = 1, place = null, want = { kind: 'gpu' }, program = TRAINER, log = () => { } }) =>
    async dir => runPoolJob({ pool: typeof pool === 'function' ? await pool() : pool, want, place, maxUsd, billing, log, job: { dir, program, outputs: TRAINER_OUTPUTS } });

/** The GPU place the platform trains on, and its GPU (override via COMMANDAGI_GPU_PLACE / COMMANDAGI_GPU_OFFER). */
export const PLATFORM_PLACE = process.env.COMMANDAGI_GPU_PLACE || 'gcp/gpu-jobs', PLATFORM_OFFER = process.env.COMMANDAGI_GPU_OFFER || 'l4';

/**
 * The trainer as a job the platform launches on its GPU place (`POST /v1/compute/jobs/launch`), billed to the caller's
 * account with a cap of `maxUsd`: `credential()` → { api, apiKey } (a person's, an agent's or a program's that names its
 * principal). The folder and the trainer go up, the outputs come back into the folder. → the job's place, seconds and
 * cost, which the card records. `gpu` is the launcher's calls (platformGpuPlace; a test passes its own at that edge).
 */
export const platformTrainer = ({ credential, place = PLATFORM_PLACE, offer = PLATFORM_OFFER, maxUsd = 1, program = TRAINER, gpu = null, log = () => { } }) =>
    async dir => {
        const { api, apiKey } = await credential();
        if (!apiKey)
            throw Object.assign(Error('a surrogate trains on a GPU the platform rents and bills to the caller\'s account, and this caller is signed in to none: sign in (commandagi login), then ask again'), { status: 401 });
        const at = gpu ?? platformGpuPlace({ api: api.replace(/\/+$/, ''), key: apiKey, place });
        const names = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
        const inputs = [{ path: 'program.py', bytes: await readFile(program) }];
        for (const name of names)
            inputs.push({ path: name, bytes: await readFile(path.join(dir, name)) });
        const handle = await at.start({ offer, maxUsd, program: 'program.py', inputs, outputs: TRAINER_OUTPUTS });
        log(`[surrogates] ${place} (${offer}): job ${handle.id ?? handle.hold}`);
        const end = await at.finish(handle);
        const seconds = Math.round((end.seconds ?? 0) * 1000) / 1000, micros = end.chargedMicros ?? 0;
        if (end.state !== 'succeeded' || end.result?.exit !== 0)
            throw Object.assign(Error(`the training job ${end.state === 'succeeded' ? `exited ${end.result?.exit}` : end.state}${end.message ? `: ${end.message}` : ''} (${seconds} s, ${micros / 1e6} USD)`), { status: 502, seconds, cost: { micros, usd: micros / 1e6, hold: handle.hold } });
        for (const [name, bytes] of await at.outputs(handle)) {
            const file = path.resolve(dir, name);
            if (!file.startsWith(path.resolve(dir) + path.sep))
                throw Object.assign(Error(`an output outside the job folder: ${name}`), { status: 502 });
            await writeFile(file, bytes);
        }
        return {
            place: { id: place, offer: `gpu:${offer}*1`, by: 'platform' },
            seconds,
            cost: { micros, usd: micros / 1e6, hold: handle.hold, maxUsd },
            job: { id: handle.id ?? null, state: end.state, gpu: end.result?.gpu ?? null, phases: end.result?.phases ?? null }
        };
    };

async function recordRun(home, { title, principal, now, replica, files = {}, card, summary }) {
    const run = await RunWriter.start(home.sink, { of: null, ofRef: `../../${home.name}`, kind: 'recipe', title, now, replica });
    run.join({ agent: principal.replace(/^agent:/, '') });
    const s = await run.open(null, TRAINING);
    for (const [name, bytes] of Object.entries(files))
        await s.evidence(name, bytes, { src: 'operator', kind: 'evidence', by: principal });
    await s.evidence('card.json', Buffer.from(JSON.stringify(card, null, 1)), { src: 'operator', kind: 'evidence', by: principal });
    run.run = { ...run.run, result: { summary, status: 'ok', ref: 'evidence/card.json', t: (now ?? (() => new Date().toISOString()))() } };
    await run.save();
    await run.close();
    return run.run.id;
}

/**
 * A prediction recorded as a run of the graph file (kind recipe, no reality: it is no device's and no simulator's), its
 * evidence what the caller drew of it (`files`) and a card `{ kind: "prediction", problem, from: { surrogate, run },
 * reality: "surrogate", … }` that says it came from a surrogate. → the run's path.
 */
export async function recordPrediction(home, { s, title, card, files = {}, summary, principal = 'agent:surrogates', replica = 'surrogates', now }) {
    const full = { kind: 'prediction', problem: s.card.problem, reality: SURROGATE_DRIVER, evidence: SURROGATE_EVIDENCE, from: { surrogate: s.card.model, run: s.run }, ...card };
    return `runs/${await recordRun(home, { title, principal, now, replica, files, card: full, summary })}`;
}

/**
 * The surrogate of problem `id` of the graph at `graphFile` (an absolute path) or `home` (folderHome, driveHome),
 * trained when there is none for this data. `train(dir)` is the trainer (`platformTrainer`, `poolTrainer`; a test passes its
 * own at that edge); a pool job's place, seconds and cost go in the card. `beforeWrite({ kind })` runs before a run is
 * recorded (kind `drift-check` or `trained`) and may refuse by throwing. → { model, card, run, trained, check?, data }.
 */
export async function ensureSurrogate({ graphFile, home: given = null, id, principal = 'agent:surrogates', replica = 'surrogates', now, train = async () => { throw Error('a surrogate is trained by a trainer the caller names: platformTrainer or poolTrainer'); }, beforeWrite = async () => { }, log = () => { } }) {
    const home = given ?? await folderHome(graphFile), io = home.io, graphName = home.name;
    const data = await problemData(home, id), problem = data.problem;
    const decided = await servingSurrogate(data, await cachedSurrogates(io, problem.id), c => surrogateModel(io, c));
    if (decided.serve)
        return { ...decided.serve, data };
    let because = null;
    if (decided.check) {
        const { check, model, latest } = decided;
        await beforeWrite({ kind: 'drift-check' });
        const checked = await recordRun(home, { title: `drift check of ${problem.id}`, principal, now, replica, card: check, summary: `${check.retrain ? 'train again' : 'keep'}: ${check.reason}` });
        log(`[surrogates] ${problem.id}: ${check.reason}`);
        if (!decided.retrain)
            return { model, card: latest.card, run: `runs/${latest.id}`, trained: false, check: `runs/${checked}`, data };
        because = { check: `runs/${checked}`, reason: check.reason };
    }
    const w = windows(data);
    if (!w.x.length)
        throw Error(`${problem.id}: the episodes give no whole window`);
    await beforeWrite({ kind: 'trained' });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'surrogate-'));
    try {
        if (data.set) {
            const t = await trainSet(dir, { data, problem, w, train, log, graphName, because });
            const trained = await recordRun(home, { title: `surrogate ${problem.id}`, principal, now, replica, files: { 'model.json': Buffer.from(t.modelText) }, card: t.card, summary: t.summary });
            return { model: t.model, card: t.card, run: `runs/${trained}`, trained: true, data };
        }
        const n = w.x.length, d = w.x[0].length, m = w.y[0].length;
        const meta = { n, d, m, inputs: data.inputs, targets: data.targets, outputs: data.outputs ?? data.targets, horizons: data.horizons ?? [problem.horizon], plan: data.plan ?? null, context: problem.context, horizon: problem.horizon, residual: w.residual, hidden: problem.model.hidden, epochs: problem.model.epochs, lr: problem.model.lr, seed: problem.seed };
        await writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta));
        await writeFile(path.join(dir, 'x.f32'), Buffer.from(new Float32Array(w.x.flat()).buffer));
        await writeFile(path.join(dir, 'y.f32'), Buffer.from(new Float32Array(w.y.flat()).buffer));
        await writeFile(path.join(dir, 'split.u8'), Buffer.from(Uint8Array.from(w.held.map(Number))));
        log(`[surrogates] ${problem.id}: training on ${n} windows of ${data.episodes.length} episodes`);
        const job = await train(dir);
        const placed = job?.place ? { place: job.place, seconds: job.seconds, cost: job.cost } : null;
        const modelText = await readFile(path.join(dir, 'model.json'), 'utf8'), metrics = JSON.parse(await readFile(path.join(dir, 'metrics.json'), 'utf8'));
        const check = JSON.parse(await readFile(path.join(dir, 'check.json'), 'utf8')), model = JSON.parse(modelText);
        // The forward pass here is the trainer's: what JavaScript predicts must be what PyTorch did.
        const parity = Math.max(...check.x.map((x, i) => Math.max(...mlpPredict(model, x).map((v, j) => Math.abs(v - check.y[i][j]) / (Math.abs(check.y[i][j]) + 1)))));
        if (!(parity < 1e-3))
            throw Error(`the JavaScript forward pass differs from the trainer's by ${parity}`);
        const modelId = `sha256:${sha(modelText).slice(0, 16)}`;
        const card = {
            kind: 'trained', problem: problem.id, label: problem.label ?? null, graph: graphName, model: modelId, reality: problem.reality,
            architecture: { kind: 'mlp', widths: [d, ...problem.model.hidden, m], activation: 'gelu-tanh', residual: !!w.residual, parameters: metrics.parameters },
            inputs: data.inputs, targets: data.targets, context: problem.context, horizon: problem.horizon,
            ...(meta.horizons.length > 1 ? { horizons: meta.horizons } : {}), ...(data.plan ? { plan: data.plan } : {}),
            data: { fingerprint: data.fingerprint, episodes: data.episodes.map(e => ({ stream: e.key, length: e.rows.length })), held_out: w.heldEpisodes, windows: n, ...(w.heldFrom ? { split: 'time', held_from: w.heldFrom } : {}) },
            error: { test_nrmse: metrics.test_nrmse, train_nrmse: metrics.train_nrmse, persistence_test_nrmse: metrics.persistence_test_nrmse ?? null, test_rmse: metrics.test_rmse, ...(metrics.by_horizon ? { by_horizon: metrics.by_horizon } : {}) },
            trainer: { script: 'scripts/surrogates/train.py', epochs: metrics.epochs, seconds: metrics.train_seconds, device: metrics.device_name, torch: metrics.torch, seed: problem.seed, ...(placed ? { job: placed } : {}) },
            parity, ...(because ? { retrained: because } : {})
        };
        const where = placed ? `; trained on ${placed.place.id} (${placed.place.offer}) in ${placed.seconds.toFixed(1)} s for ${placed.cost.usd} USD` : '';
        const far = metrics.by_horizon?.at(-1), farText = far ? `; at ${far.ahead} ahead ${far.test_nrmse.toFixed(4)}, persistence ${far.persistence_test_nrmse.toFixed(4)}` : '';
        const trained = await recordRun(home, { title: `surrogate ${problem.id}`, principal, now, replica, files: { 'model.json': Buffer.from(modelText) }, card, summary: `${modelId}: held-out error ${metrics.test_nrmse.toFixed(4)} (normalized RMSE), persistence ${metrics.persistence_test_nrmse?.toFixed?.(4) ?? 'n/a'}${farText}${where}` });
        return { model, card, run: `runs/${trained}`, trained: true, data };
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}

/**
 * A set problem's training in `dir` (scripts/surrogates/train_set.py through train.py): every frame of every episode
 * as columns (positions, colours, each splat's largest scale), each window's frame "now", the held-out split, and the
 * camera the images are rendered from (sim-splats.js cameraFor, framing the first frame). What the trainer reports is
 * checked here: the JavaScript forward pass (setPredict) must give its positions, and the JavaScript Chamfer distance
 * and SSIM its numbers, on the windows of check.json. → { model, modelText, card, summary }.
 */
async function trainSet(dir, { data, problem, w, train, log, graphName, because }) {
    const count = data.set.count, offsets = [];
    let frames = 0;
    for (const e of data.episodes) {
        offsets.push(frames);
        frames += e.rows.length;
    }
    const P = new Float32Array(frames * count * 3), C = new Float32Array(frames * count * 4), S = new Float32Array(frames * count);
    let f = 0;
    for (const e of data.episodes)
        for (const row of e.rows) {
            const c = decodeSplats(row);
            P.set(c.positions, f * count * 3);
            C.set(c.colors, f * count * 4);
            for (let i = 0; i < count; i++)
                S[f * count + i] = Math.max(c.scales[i * 3], c.scales[i * 3 + 1], c.scales[i * 3 + 2]);
            f++;
        }
    const camera = cameraFor(decodeSplats(data.episodes[0].rows[0]).positions), m = problem.model;
    const meta = { kind: 'set', frames, count, inputs: data.inputs, targets: data.targets, context: problem.context, horizon: problem.horizon, width: m.width, epochs: m.epochs, lr: m.lr, seed: problem.seed, camera };
    await writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta));
    await writeFile(path.join(dir, 'positions.f32'), Buffer.from(P.buffer));
    await writeFile(path.join(dir, 'colors.f32'), Buffer.from(C.buffer));
    await writeFile(path.join(dir, 'sigma.f32'), Buffer.from(S.buffer));
    await writeFile(path.join(dir, 'windows.i32'), Buffer.from(Int32Array.from(w.at.map(x => offsets[x.e] + x.t)).buffer));
    await writeFile(path.join(dir, 'split.u8'), Buffer.from(Uint8Array.from(w.held.map(Number))));
    // A pool job carries the folder and train.py only: the set network goes with the folder.
    await copyFile(SET_TRAINER, path.join(dir, 'train_set.py'));
    log(`[surrogates] ${problem.id}: training a set network on ${w.at.length} windows of ${data.episodes.length} episodes (${count} splats a frame)`);
    const job = await train(dir);
    const placed = job?.place ? { place: job.place, seconds: job.seconds, cost: job.cost } : null;
    const modelText = await readFile(path.join(dir, 'model.json'), 'utf8'), metrics = JSON.parse(await readFile(path.join(dir, 'metrics.json'), 'utf8'));
    const check = JSON.parse(await readFile(path.join(dir, 'check.json'), 'utf8')), model = JSON.parse(modelText);
    // What JavaScript predicts and measures must be what PyTorch did, on the same windows.
    const at = g => { const e = offsets.findLastIndex(o => o <= g); return { episode: data.episodes[e], t: g - offsets[e] }; };
    let parity = 0, metricParity = 0;
    check.windows.forEach((g, k) => {
        const { episode, t } = at(g), { frames: fr, truth } = setWindowFrames(model, episode, t), pos = setPredict(model, fr);
        parity = Math.max(parity, ...pos.map((v, i) => Math.abs(v - check.positions[k][i])));
        const got = setMetrics(movedSplats(fr.at(-1), pos), fr.at(-1), truth, camera);
        metricParity = Math.max(metricParity, Math.abs(got.chamfer_m - check.chamfer[k]), Math.abs(got.ssim - check.ssim[k]), Math.abs(got.persistence_ssim - check.persistence_ssim[k]));
    });
    if (!(parity < 1e-4))
        throw Error(`the JavaScript forward pass of the set network differs from the trainer's by ${parity} m`);
    if (!(metricParity < 5e-3))
        throw Error(`the JavaScript Chamfer distance or SSIM differs from the trainer's by ${metricParity}`);
    const modelId = `sha256:${sha(modelText).slice(0, 16)}`, wd = m.width, nf = model.fMean.length;
    const card = {
        kind: 'trained', problem: problem.id, label: problem.label ?? null, graph: graphName, model: modelId, reality: problem.reality,
        architecture: { kind: 'set', encoder: [nf, wd / 2, wd, 2 * wd], pooling: 'max over the splats', decoder: [3 * wd, 2 * wd, wd, 3], activation: 'gelu-tanh', predicts: 'each splat\'s move; its colour, scale and rotation stay', parameters: metrics.parameters },
        inputs: data.inputs, targets: data.targets, context: problem.context, horizon: problem.horizon, set: data.set,
        data: { fingerprint: data.fingerprint, episodes: data.episodes.map(e => ({ stream: e.key, length: e.rows.length })), held_out: w.heldEpisodes, windows: w.at.length },
        error: {
            metric: 'chamfer_m', test_chamfer_m: metrics.test_chamfer_m, persistence_test_chamfer_m: metrics.persistence_test_chamfer_m, train_chamfer_m: metrics.train_chamfer_m,
            test_ssim: metrics.test_ssim, persistence_test_ssim: metrics.persistence_test_ssim, ssim_windows: metrics.ssim_windows, test_windows: metrics.test_windows,
            windows_better_chamfer: metrics.windows_better_chamfer, windows_better_ssim: metrics.windows_better_ssim
        },
        render: { camera, by: 'packages/domain/world/sim-splats.js renderSplats and ssim' },
        trainer: { script: 'scripts/surrogates/train_set.py', epochs: metrics.epochs, seconds: metrics.train_seconds, device: metrics.device_name, torch: metrics.torch, seed: problem.seed, ...(placed ? { job: placed } : {}) },
        parity, metric_parity: metricParity, ...(because ? { retrained: because } : {})
    };
    const where = placed ? `; trained on ${placed.place.id} (${placed.place.offer}) in ${placed.seconds.toFixed(1)} s for ${placed.cost.usd} USD` : '';
    const summary = `${modelId}: held-out Chamfer ${(metrics.test_chamfer_m * 1000).toFixed(2)} mm (persistence ${(metrics.persistence_test_chamfer_m * 1000).toFixed(2)} mm), SSIM ${metrics.test_ssim.toFixed(4)} (persistence ${metrics.persistence_test_ssim.toFixed(4)})${where}`;
    return { model, modelText, card, summary };
}

/**
 * A simulated run of `world` whose frames the surrogate `s` stepped. Step 0 is the engine's (the scene's declared
 * start); each frame after is `horizon` recorded frames after the one before. An input the surrogate does not predict
 * is the run's own: `t` moves with the run, a `param.*` is the run's parameter. The run's `sim` stream holds `t` and the
 * predicted fields. → { run, frames, ms }.
 */
export async function runSurrogate(sink, { world, scene, overrides = {}, steps, s, principal, replica, now, title }) {
    const { model, card } = s;
    if (model.kind === 'set')
        throw Error(`${card.problem}: a set surrogate predicts splats, not a scene's fields: it does not step a run`);
    if (model.plan)
        throw Error(`${card.problem} reads what a planner sets: a planner steps it (pick-planner.mjs), with the engine as the check`);
    const { values } = resolveSim(scene, overrides);
    const engine = new SimEngine(scene, { overrides }), names = engine.layout.fields, start = engine.frame();
    const field = c => c.slice(c.indexOf('/') + 1);
    const own = c => { const f = field(c); if (f.startsWith('param.')) return values[f.slice(6)]; const i = names.indexOf(f); if (i < 0) throw Error(`${card.problem}: ${c} is neither a field of the scene nor a parameter`); return start[i]; };
    for (const c of model.inputs)
        if (!model.targets.includes(c) && field(c) !== 't' && !field(c).startsWith('param.'))
            throw Error(`${card.problem}: a surrogate steps a run only when it predicts every series it reads but t and the parameters (${c})`);
    const first = Object.fromEntries([...new Set([...model.inputs, ...model.targets])].map(c => [c, own(c)]));
    const dt = engine.recordEvery / scene.hz, tCol = model.inputs.find(c => field(c) === 't');
    const fields = ['t', ...model.targets.map(field)];
    const run = await RunWriter.start(sink, {
        of: world, reality: 'simulation', kind: 'session', title, now, replica,
        simulator: { driver: SURROGATE_DRIVER, settings: { reality: SURROGATE_DRIVER, evidence: SURROGATE_EVIDENCE, model: card.model, problem: card.problem, trained: s.run, horizon: model.horizon, hz: scene.hz, ...Object.fromEntries(Object.entries(values).map(([k, v]) => [`param.${k}`, v])) } }
    });
    run.join({ agent: principal.replace(/^agent:/, '') });
    const state = await run.open(null, SIM_STATE, { encoding: { type: 'frames', dtype: 'f64', fields, endian: 'little' } });
    const t0 = performance.now(), hist = Array.from({ length: model.context }, () => ({ ...first }));
    const rows = [[0, ...model.targets.map(c => first[c])]];
    for (let k = 1; k <= Math.floor(steps / engine.recordEvery / model.horizon); k++) {
        const p = predict(s, hist).values;
        hist.push({ ...hist.at(-1), ...p, ...(tCol ? { [tCol]: k * model.horizon * dt } : {}) });
        hist.shift();
        rows.push([k * model.horizon * dt, ...model.targets.map(c => p[c])]);
    }
    const ms = performance.now() - t0;
    await state.appendFrames(rows);
    await run.close();
    engine.dispose?.();
    return { run: run.run, frames: rows.length, ms };
}

/**
 * The simulation editor's "run by surrogate" (docs/formats.md § graphs, "Running by the surrogate"): from one start,
 * the engine's run and the recorded surrogate's run of problem `problem` of the graph at `home`, both beside the world
 * in `sink`. Trains nothing and checks no drift: a surrogate no run recorded for these runs is refused (409), and the
 * refusal names the ask that trains it. The engine's run is the simulator's evidence; the surrogate's is neither.
 * → { engine: run id, surrogate: run id, model, held_out_error, persistence_error, frames, ms }.
 */
export async function runPair(sink, { home, problem, world, scene, overrides = {}, steps, principal, replica, now, rapier = null }) {
    const refuse = (message, status) => Object.assign(Error(message), { status });
    let s;
    try {
        s = await ensureSurrogate({
            home, id: problem, principal, replica, now,
            train: async () => { throw refuse(`${problem}: no recorded surrogate serves the runs as they are now; ask the prediction (the MCP predict) to train it`, 409); },
            beforeWrite: async () => { throw refuse(`${problem}: no recorded surrogate serves the runs as they are now (they changed since it was trained); ask the prediction (the MCP predict) first`, 409); }
        });
    }
    catch (e) {
        if (!e.status && /declares no prediction/.test(e.message))
            e.status = 404;
        throw e;
    }
    const engine = await runScene(sink, { world, scene, overrides, steps, principal, replica, now, rapier, title: `${scene.name ?? 'simulation'} (engine, beside a surrogate run)` });
    const by = await runSurrogate(sink, { world, scene, overrides, steps, s, principal, replica, now, title: `${scene.name ?? 'simulation'} (by surrogate ${s.card.model})` });
    return { engine: engine.run.id, surrogate: by.run.id, ...(({ model, held_out_error, persistence_error }) => ({ model, held_out_error, persistence_error }))(surrogateOf(s)), frames: by.frames, ms: by.ms };
}

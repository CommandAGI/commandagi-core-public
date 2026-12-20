/**
 * The self-improvement loop (docs/self-improvement.md): act → record → dataset → feedback → fine-tune → evaluate → act.
 *
 * Each generation the current policy picks the cube of the eval pick-and-place world many times with exploration
 * noise; every attempt is a simulated run of that world (the engine's frames, the commands before they land, the
 * policy's observation and action, what each camera of the world saw (its frames drawn headless from the scene, the
 * robots as their per-link models, into the camera's `video.mjpeg`), the outcome with its feedback facets, and the
 * judge's critique in the run's conversation). The dataset is read back from those run files, weighted by the feedback, and handed to the
 * model-training app's `policy` executor through the same contract the poller's `train` job uses (`bash run.sh` in a
 * folder with corpus.jsonl, CAGI_TOOL and CAGI_ARGS; one JSON object out). The fine-tuned policy is then evaluated on
 * held-out seeds, each attempt again a recorded run, and the generation's numbers go into the loop run's
 * `generations` stream. A pixel policy (`pixels: true`) also reads the camera's frame when it acts: the policy record
 * names the frame by its digest, the corpus lines name the frames as image inputs, and the executor reads their bytes.
 * Simulation only: every run here is `reality: simulation`.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SimEngine } from '../adapters/sim-engine.js';
import { startSimRun } from '../adapters/sim-run.js';
import { sceneDevices } from '../adapters/sim-devices.js';
import { sceneLooks } from '../adapters/scene-servo.js';
import { sceneMeshes, renderScene, channelCamera } from '../../domain/world/scene-render.js';
import { encodeJpeg, jpegPlanes } from '../../domain/world/protocols/screen-frames.js';
import { parseMjpeg, stampFrame } from '../../domain/world/mjpeg.js';
import { channelsOf } from '../../domain/world/streams.js';
import { calibratedCamera } from '../../domain/world/calibration.js';
import { RunWriter } from '../adapters/streams.js';
import { folderSink } from './control.mjs';
import { decodeFrames } from '../../domain/world/bytes.js';
import { parseRecords } from '../../domain/world/streams.js';
import { evaluateSuccess } from '../../domain/primitives/src/sim-success.ts';
import { CUBE_PICK, act, actionWeightsOf, corpusLine, episodeOf, facetsOf, judge, pixelFeatures, rewardOf, rngOf, startPolicy, summarise, weightsOf } from '../../domain/world/policy-loop.js';

const TRAINING_APP = fileURLToPath(new URL('../../applets/model-training/', import.meta.url));
const POLICY = Object.freeze({ id: 'policy', dir: 'in', medium: 'records', format: 'policy-action' });
const OUTCOME = Object.freeze({ id: 'outcome', dir: 'out', medium: 'records', format: 'trial-outcome' });
const OUTCOMES = Object.freeze({ id: 'outcomes', dir: 'out', medium: 'records', format: 'trial-outcome' });
const GENERATIONS = Object.freeze({ id: 'generations', dir: 'out', medium: 'records', format: 'policy-generation' });
export const JUDGE = 'agent:feedback-judge';
const DOWN = Object.freeze({ axis: '-z', along: [0, 0, -1] });

/** Deterministic SHA-256 hex digest of an episode's executed action sequence. */
export function actionSequenceSha256(actions) {
    const normalize = v => {
        if (typeof v === 'number' && Number.isFinite(v)) {
            const r = Number(v.toFixed(6));
            return r === 0 ? 0 : r;
        }
        if (Array.isArray(v))
            return v.map(normalize);
        if (v && typeof v === 'object')
            return Object.fromEntries(Object.keys(v).sort().map(k => [k, normalize(v[k])]));
        return v;
    };
    return createHash('sha256').update(JSON.stringify(normalize(Array.isArray(actions) ? actions : [actions]))).digest('hex');
}

/**
 * Detect constant/seed-invariant action collapse across a batch of episodes.
 * Flags collapse when at least `minDistinctSeeds` distinct seeds emit identical `actionSha256`
 * (or exceed `duplicateThreshold`) or exhibit zero variance across action dimensions.
 */
export function detectActionCollapse(episodes, { minDistinctSeeds = 2, duplicateThreshold = 1, varianceEpsilon = 1e-12 } = {}) {
    const list = Array.isArray(episodes) ? episodes : [];
    const distinctSeeds = new Set(list.map(e => e?.seed).filter(s => s !== undefined && s !== null)).size;
    const hashes = new Map();
    const vectors = [];
    for (const ep of list) {
        const seq = Array.isArray(ep?.actions) ? ep.actions : ep?.action !== undefined ? [ep.action] : [];
        const h = typeof ep?.actionSha256 === 'string' && ep.actionSha256
            ? ep.actionSha256
            : actionSequenceSha256(seq);
        hashes.set(h, (hashes.get(h) ?? 0) + 1);
        if (Array.isArray(ep?.action) && ep.action.every(v => typeof v === 'number' && Number.isFinite(v)))
            vectors.push(ep.action);
    }
    let topActionSha256 = null, maxCount = 0;
    for (const [h, c] of hashes.entries()) {
        if (c > maxCount) {
            maxCount = c;
            topActionSha256 = h;
        }
    }
    const uniqueActionHashes = hashes.size;
    const maxDuplicateRatio = list.length ? maxCount / list.length : 0;
    let variance = [], constantDims = [], zeroVariance = false;
    if (vectors.length >= 2) {
        const dim = vectors[0].length;
        const uniform = vectors.every(v => v.length === dim);
        if (uniform && dim > 0) {
            variance = Array.from({ length: dim }, (_, k) => {
                const mean = vectors.reduce((s, v) => s + v[k], 0) / vectors.length;
                return vectors.reduce((s, v) => s + (v[k] - mean) ** 2, 0) / vectors.length;
            });
            constantDims = variance.flatMap((v, k) => v <= varianceEpsilon ? [k] : []);
            zeroVariance = constantDims.length === dim;
        }
    }
    if (list.length < minDistinctSeeds || distinctSeeds < minDistinctSeeds) {
        return {
            collapsed: false,
            reason: 'insufficient_distinct_seeds',
            episodes: list.length,
            distinctSeeds,
            uniqueActionHashes,
            maxDuplicateRatio,
            topActionSha256,
            zeroVariance,
            variance,
            constantDims,
        };
    }
    const allIdentical = uniqueActionHashes === 1;
    const reason = allIdentical
        ? 'identical_action_sha256'
        : zeroVariance
            ? 'zero_action_variance'
            : maxDuplicateRatio >= duplicateThreshold
                ? 'duplicate_action_ratio'
                : null;
    return {
        collapsed: reason !== null,
        reason,
        episodes: list.length,
        distinctSeeds,
        uniqueActionHashes,
        maxDuplicateRatio,
        topActionSha256,
        zeroVariance,
        variance,
        constantDims,
    };
}

/** The cube-pick scene for one seed: the world's scene with the cube placed, weighed and given friction as drawn. */
function sceneFor(scene, ep) {
    const s = structuredClone(scene), cube = s.bodies.find(b => b.id === 'cube');
    cube.at = [ep.cube[0], ep.cube[1], cube.at[2]];
    cube.mass = ep.mass;
    cube.friction = ep.friction;
    return s;
}
const field = (e, name) => e.frame()[e.layout.fields.indexOf(name)];

/**
 * What an attempt needs of the world besides its scene, read once: `devices` ({ <ref>: definition } of the scene's
 * robots), `looks` (each robot's per-link model, scene-servo.js sceneLooks) and `cameras`, one for each `video` channel
 * of a unit the world places: [{ unit, channel, camera, width, height, hz }] (scene-render.js channelCamera, the frame
 * the host's simulated camera draws too). `readDevice(address)` → the definition; `readModel(definition)` → its model's
 * meshes or null (catalog.mjs `device` and `model`). A camera unit that names its calibration is drawn where that
 * calibration measured it (scene-render.js cameraAt; `readCalibration(address)` → the document, catalog.mjs
 * `calibration`), and the camera says which: `calibration` { ref, run, reality, residual } | null, so a policy that
 * sees through it acts in a frame that was checked.
 */
export async function cellOf({ world, scene, readDevice, readModel, readCalibration = null }) {
    const devices = await sceneDevices(scene, { from: world.address, read: readDevice });
    const looks = await sceneLooks(devices, readModel), cameras = [];
    for (const unit of world.units ?? []) {
        const doc = unit.calibrationAddress && readCalibration ? await readCalibration(unit.calibrationAddress) : null;
        for (const channel of channelsOf(await readDevice(unit.deviceAddress), unit))
            if (channel.format === 'video') {
                const measured = calibratedCamera(doc, channel.id);
                cameras.push({ unit, channel, ...channelCamera(unit, channel, measured), calibration: measured ? { ref: unit.calibration, run: measured.run ?? null, reality: measured.reality ?? null, residual: measured.residual } : null });
            }
    }
    return { devices, looks, cameras };
}
/**
 * A camera of an attempt: its stream of the run (`video.mjpeg`, src sim like every record of a simulated run), and a
 * frame drawn every 1/hz of the scene's time. A frame is stamped with the run's start plus the scene's time, so the
 * video plays at the simulation's pace and lines up with the `sim` frames, however fast the attempt ran. `last` is the
 * last frame as the file holds it ({ bytes, t }): what a pixel policy reads.
 */
async function cameraOf(rec, cam, cache) {
    const stream = await rec.run.open(cam.unit, cam.channel, { format: 'mjpeg' }), start = Date.parse(rec.run.run.started);
    let next = 0, frames = 0, last = null;
    return {
        cam,
        get frames() { return frames; },
        get last() { return last; },
        async shoot(e) {
            if (e.t + 1e-9 < next)
                return;
            next += 1 / cam.hz;
            const img = renderScene(sceneMeshes({ scene: e.scene, layout: e.layout, frame: e.frame(), devices: e.devices, looks: cache.looks, cache: cache.meshes }), cam.camera, { width: cam.width, height: cam.height });
            const jpeg = encodeJpeg(img.data, img.width, img.height, Number(cam.channel.view?.quality) || 70), t = new Date(start + e.t * 1000).toISOString();
            await stream.appendFrame(jpeg, t);
            last = { bytes: stampFrame(jpeg, t), t };
            frames++;
        },
    };
}
/**
 * One attempt, recorded: `ctx` { world, worldRef, scene, devices, looks, cameras, rapier, sink, principal, replica,
 * benchTop } (devices, looks and cameras: cellOf);
 * returns what the dataset needs and the run's id. The skill: open, come over the cube, turn the jaws' gap into a
 * world offset, come down, close, lift, carry over the pad, lower, open, settle. The policy acts once, at step 0, on what
 * the camera reports (and a pixel policy on the first camera's frame of step 0, which its record names by digest).
 */
export async function runEpisode(ctx, { policy, seed, explore, id, title, settings = {} }) {
    const ep = episodeOf(seed), scene = sceneFor(ctx.scene, ep);
    if (policy.kind === 'pixels' && !ctx.cameras?.length)
        throw Error('a pixel policy reads a camera: this attempt records none (cameras off, or the world places no video channel)');
    const e = new SimEngine(scene, { rapier: ctx.rapier, devices: ctx.devices });
    const rec = await startSimRun(ctx.sink, { of: ctx.world, ofRef: ctx.worldRef, scene, principal: ctx.principal, replica: ctx.replica, title, kind: 'session', settings: { seed, explore: !!explore, cube_x: ep.cube[0], cube_y: ep.cube[1], mass: ep.mass, friction: ep.friction, ...settings } });
    const frames = [Array.from(e.frame())], draw = { looks: ctx.looks ?? {}, meshes: new Map() };
    const cameras = [];
    for (const cam of ctx.cameras ?? [])
        cameras.push(await cameraOf(rec, cam, draw));
    for (const c of cameras)
        await c.shoot(e);
    let frame = null, pixels = null;
    if (policy.kind === 'pixels') {
        const { bytes, t } = cameras[0].last;
        pixels = pixelFeatures(policy.encoder, jpegPlanes(bytes, policy.encoder?.crop ?? null));
        frame = { unit: cameras[0].cam.unit.uid, channel: cameras[0].cam.channel.id, t, sha256: createHash('sha256').update(bytes).digest('hex'), ...(cameras[0].cam.calibration ? { calibration: { ref: cameras[0].cam.calibration.ref, rms_px: cameras[0].cam.calibration.residual.rms_px, reality: cameras[0].cam.calibration.reality } } : {}) };
    }
    const action = act(policy, ep.seen, explore ? rngOf(seed ^ 0x9e3779b9) : null, pixels);
    const actionSha256 = actionSequenceSha256([action]);
    const [gap, side, graspDz, approachDz, descendS, placeDz, carryS, settleS, smooth] = action;
    const run = async seconds => {
        for (let i = 0, n = Math.round(seconds * e.hz); i < n; i++) {
            e.step();
            if (e.steps % e.recordEvery === 0)
                frames.push(Array.from(e.frame()));
            for (const c of cameras)
                await c.shoot(e);
        }
    };
    let refused = null, close = null;
    const give = async cmd => {
        if (refused)
            return null;
        try {
            return await rec.command({ ...cmd, robotId: 'arm' }, c => e.apply(c) ?? { step: e.steps, t: e.t });
        }
        catch (err) {
            refused = err.message;
            return null;
        }
    };
    const policyStream = await rec.run.open(null, POLICY);
    policyStream.append({ src: 'operator', kind: 'command', by: ctx.principal, task: CUBE_PICK.id, policy: policy.kind ?? 'state', seen: ep.seen, camera_noise_m: CUBE_PICK.camera.noise, ...(frame ? { frame, pixels } : {}), action: Object.fromEntries(CUBE_PICK.actions.map((k, i) => [k, action[i]])), explore: !!explore });
    try {
        const cz = scene.bodies.find(b => b.id === 'cube').at[2], [ox, oy] = ep.seen;
        // A leg: the tool's goal moves to `target` over `smooth` of the leg's time on a minimum-jerk path, and the arm
        // has the rest of the leg to arrive. At 0 the goal jumps there and the servos chase it (the start policy). The
        // descent's six short legs each blend over `smooth` of the whole descent: each new goal takes over from where the
        // last path had got to, so the six steps become one continuous move instead of six jumps.
        const leg = async (target, seconds, tolerance, down = true, blend = smooth * seconds) => {
            await give({ verb: 'ik', target, ...(down ? DOWN : {}), tolerance, ...(blend > 0 ? { over: blend } : {}) });
            await run(seconds);
        };
        await give({ verb: 'grip', close: false });
        await run(0.5);
        await leg([ox, oy, cz + approachDz], 1.5, 0.03);
        // The jaws' gap in the world, from the tool's orientation now; `side` is across it.
        const [x, y, z, w] = ['qx', 'qy', 'qz', 'qw'].map(k => field(e, `robot.arm.tool.${k}`)), g = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w)];
        const over = [ox - g[0] * gap - g[1] * side, oy - g[1] * gap + g[0] * side];
        for (let k = 1; k <= 6; k++)
            await leg([over[0], over[1], cz + approachDz + (graspDz - approachDz) * k / 6], descendS / 6, 0.02, true, smooth * descendS);
        const closed = await give({ verb: 'grip', close: true });
        close = closed ? closed.t : null;
        await run(1);
        // The carry takes `carryS` seconds in three legs (lift, over the pad, down to `placeDz`), 5.5 s at the start
        // policy; the arm then holds still `settleS` before the jaws open.
        const pad = scene.bodies.find(b => b.id === 'pad').at;
        await leg([over[0], over[1], cz + 0.08], carryS * 0.27, 0.02, false);
        await leg([pad[0], pad[1], pad[2] + 0.1], carryS * 0.365, 0.02);
        await leg([pad[0], pad[1], pad[2] + placeDz], carryS * 0.365, 0.02);
        await run(settleS);
        await give({ verb: 'grip', close: false });
        await run(1.5);
        // The grade reads the scene as the eval harness does: positions in millimetres, the cube and the pad by name.
        const at = id => { const o = e.layout.fields.indexOf(`body.${id}.x`), f = e.frame(); return [f[o] * 1000, f[o + 1] * 1000, f[o + 2] * 1000]; };
        const grade = evaluateSuccess(CUBE_PICK.criterion, { robots: [], objects: [{ name: 'cube', world: at('cube') }, { name: 'pad', world: at('pad'), fixed: true }] });
        const facets = { ...facetsOf({ fields: e.layout.fields, frames, grade, close, benchTop: ctx.benchTop, cubeMass: ep.mass }), refused: refused ? 1 : 0 };
        const verdict = judge(facets), reward = rewardOf(facets);
        await rec.frames(frames);
        const out = await rec.run.open(null, OUTCOME);
        out.append({ src: 'sim', kind: 'event', event: 'outcome', data: { criterion: CUBE_PICK.criterion, success: facets.success, facets, reward, tags: verdict.tags, action_sha256: actionSha256, ...(refused ? { refused } : {}) } });
        await rec.run.say({ from: JUDGE, text: verdict.critique || 'No remark.' });
        return { run: rec.run.run.id, seed, seen: ep.seen, action, actionSha256, facets, reward, tags: verdict.tags, critique: verdict.critique, camera_frames: cameras.map(c => c.frames), ...(frame ? { frame, pixels } : {}) };
    }
    finally {
        await rec.close({ reason: 'episode done' });
        e.dispose();
    }
}

const readJsonl = async f => parseRecords(await readFile(f, "utf8")).records;
async function streamFile(root, runId, stream, file = 'records.jsonl') {
    const dir = path.join(root, 'runs', runId, 'streams'), name = (await readdir(dir)).find(d => d.startsWith(`${stream}@`));
    if (!name)
        throw Error(`run ${runId} has no ${stream} stream`);
    return path.join(dir, name, file);
}
/**
 * The dataset, read back from the recorded runs (nothing from memory): each run's policy record (what it saw, what it
 * did), its outcome (facets, reward, the judge's tags), the judge's critique from its conversation and `video`, its
 * cameras' `video.mjpeg` files (paths under `root`): the pixels a vision policy learns from. `images`: of each video, the
 * frame of the moment the policy acted ({ video, t, offset, length, sha256 }; the one a pixel policy's record names, whose
 * digest must match, else its first).
 */
export async function datasetFromRuns(root, runIds) {
    const rows = [];
    for (const runId of runIds) {
        const [policy] = (await readJsonl(await streamFile(root, runId, 'policy'))).filter(r => r.kind === 'command');
        const [outcome] = (await readJsonl(await streamFile(root, runId, 'outcome'))).filter(r => r.event === 'outcome');
        const said = (await readJsonl(await streamFile(root, runId, 'chat'))).find(r => r.from === JUDGE);
        const streams = path.join(root, 'runs', runId, 'streams'), video = [], images = [];
        for (const d of await readdir(streams))
            if ((await readdir(path.join(streams, d))).includes('video.mjpeg')) {
                const ref = `runs/${runId}/streams/${d}/video.mjpeg`, bytes = await readFile(path.join(root, ref));
                const { frames } = parseMjpeg(bytes), named = policy.frame && d.startsWith(`${policy.frame.unit}.${policy.frame.channel}@`);
                const f = named ? frames.find(x => x.t === policy.frame.t) : frames[0];
                if (!f)
                    throw Error(`${ref} holds no frame at ${named ? policy.frame.t : 'its start'}`);
                const sha256 = createHash('sha256').update(bytes.subarray(f.offset, f.offset + f.length)).digest('hex');
                if (named && sha256 !== policy.frame.sha256)
                    throw Error(`${ref}: the frame at ${f.t} is not the one the policy read (sha256 differs)`);
                video.push(ref);
                images.push({ video: ref, t: f.t, offset: f.offset, length: f.length, sha256 });
            }
        rows.push({ run: runId, seen: policy.seen, action: CUBE_PICK.actions.map(k => policy.action[k]), facets: outcome.data.facets, reward: outcome.data.reward, tags: outcome.data.tags, critique: said?.text ?? '', video, images });
    }
    return rows;
}
/** The facets of a recorded run, recomputed from its data.bin: what a reader checks an outcome record against. */
export async function facetsFromRecording(root, runId, { benchTop, cubeMass, grade, close }) {
    const meta = JSON.parse(await readFile(path.join(path.dirname(await streamFile(root, runId, 'sim', 'stream.json')), 'stream.json'), 'utf8'));
    const { fields, frames } = decodeFrames(meta.encoding, await readFile(await streamFile(root, runId, 'sim', 'data.bin')));
    return facetsOf({ fields, frames, grade, close, benchTop, cubeMass });
}
/**
 * The corpus lines of a dataset, weighted by its feedback, each action by the facets it serves. Each line's `images` are
 * its row's frames, each ref relative to `folder` (the corpus file's folder under the root, `datasets`).
 */
export function corpusOf(rows, beta, folder = 'datasets', { pixelsOnly = false } = {}) {
    const w = weightsOf(rows, beta), aw = actionWeightsOf(rows, beta);
    return rows.map((r, i) => corpusLine({ seen: r.seen, action: r.action, weight: w[i], actionWeights: aw[i], facets: r.facets, critique: r.critique, run: r.run, images: (r.images ?? []).map(({ video, ...im }) => ({ ref: path.posix.relative(folder, video), ...im })), pixelsOnly }));
}
/**
 * Fine-tune through the model-training app: its bundle (run.sh, policy.py, pixels.py) and corpus.jsonl in a scratch
 * folder, the train-job payload in CAGI_ARGS, `bash run.sh`, one JSON object back. The same contract the poller's `train`
 * runs. `root`: the folder whose `runs/` the corpus lines' frames are in; the scratch folder stands where `datasets/`
 * does beside it, so each frame's ref (`../runs/…`) reads as written.
 */
export async function fineTune({ corpus, base, newModelId, hyperparams = {}, root = null }) {
    const scratch = await mkdtemp(path.join(os.tmpdir(), 'cagi-train-')), dir = path.join(scratch, 'datasets');
    try {
        await mkdir(dir);
        if (root)
            await symlink(path.join(path.resolve(root), 'runs'), path.join(scratch, 'runs'), 'dir');
        await Promise.all(['run.sh', 'policy.py', 'pixels.py'].map(f => copyFile(path.join(TRAINING_APP, f), path.join(dir, f))));
        await writeFile(path.join(dir, 'corpus.jsonl'), corpus.map(l => JSON.stringify(l)).join('\n') + '\n');
        const payload = { executor: 'policy', newModelId, hyperparams: { base, ridge: 0.05, sigma_floor: [...CUBE_PICK.floor], sigma_shrink: 1, ...hyperparams } };
        const env = { PATH: process.env.PATH, HOME: dir, CAGI_TOOL: 'policy', CAGI_ARGS: JSON.stringify(payload) };
        const started = Date.now();
        const { code, stdout, stderr } = await new Promise((resolve, reject) => {
            const p = spawn('bash', ['run.sh'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
            let stdout = '', stderr = '';
            p.stdout.on('data', d => { stdout += d; });
            p.stderr.on('data', d => { stderr += d; });
            p.on('error', reject);
            p.on('close', code => resolve({ code, stdout, stderr }));
        });
        const out = JSON.parse(stdout.trim().split('\n').at(-1) || '{}');
        if (code !== 0 || out.error || !out.policy)
            throw Error(`the policy executor failed (exit ${code}): ${out.error ?? stderr.slice(-400)}`);
        return { ...out, seconds: (Date.now() - started) / 1000, log: stderr.trim() };
    }
    finally {
        await rm(scratch, { recursive: true, force: true });
    }
}

/** Write a run that holds a generation's evaluation as one table: one record per attempt, then the summary. */
async function evalSweep(ctx, { id, title, episodes, generation, summary }) {
    const sweep = await RunWriter.start(ctx.sink, { of: ctx.world, ofRef: ctx.worldRef, reality: 'simulation', kind: 'recipe', id, title, replica: ctx.replica, simulator: { driver: 'policy-loop', settings: { generation, split: 'held-out', attempts: episodes.length } } });
    const table = await sweep.open(null, OUTCOMES);
    for (const ep of episodes)
        table.append({ src: 'sim', kind: 'event', event: 'trial', data: { seed: ep.seed, success: ep.facets.success, reward: ep.reward, run: ep.run, tags: ep.tags, facets: ep.facets } });
    table.append({ src: 'sim', kind: 'event', event: 'generation', data: { generation, ...summary } });
    await sweep.close({ reason: 'evaluated' });
}

/**
 * The loop. `root`: the folder that holds runs/, datasets/ and policies/ (a drive folder; the runs' `of` is the
 * world's address). `readDevice` and `readModel` read the world's definitions and their models (cellOf). `generations` fine-tunes after generation 0's evaluation; `train` attempts per generation;
 * `heldOut` evaluation seeds (the same every generation, never trained on). `ridge` pulls the grasp actions to the
 * policy they start from, `motionRidge` the motion actions (`CUBE_PICK.motion`, which learn from the passes alone and
 * so from fewer rows). `pixels: true` makes generation 0 a pixel policy (startPolicy), which needs the cameras.
 * `start`: the policy of generation 0. `cameras: false` records no camera frames (a loop about the numeric policy,
 * about 7 times quicker). `log(line)` reports progress. Each generation's policy is the executor's artifact: written to
 * `policies/`, recorded as the generation's `model` ({ id, kind, artifactRef }), and read back from that file to act.
 * Returns { loop, generations: [{ generation, eval, trials, … }], policy }: `trials` holds each held-out cube's facets.
 */
export async function runLoop({ root, world, worldRef, scene, readDevice, readModel, readCalibration = null, rapier, generations = 5, train = 64, heldOut = 50, beta = 2, ridge = 1, motionRidge = 0.4, cameras = true, pixels = false, plateauGenerations = null, start = startPolicy(CUBE_PICK, { pixels }), principal = 'agent:policy-loop', replica = 'policy-loop', log = () => { } }) {
    if (start.kind === 'pixels' && !cameras)
        throw Error('a pixel policy reads the camera: run it with cameras');
    const sink = folderSink(root), benchTop = (() => { const b = scene.bodies.find(x => x.id === 'bench'); return b.at[2] + b.shape.hz; })();
    const cell = await cellOf({ world, scene, readDevice, readModel, readCalibration });
    const ctx = { world, worldRef, scene, ...cell, ...(cameras ? {} : { cameras: [] }), rapier, sink, principal, replica, benchTop };
    const kind = start.kind ?? 'state', loopId = `loop-${new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}${kind === 'pixels' ? '-pixels' : ''}`;
    const loop = await RunWriter.start(sink, { of: world, ofRef: worldRef, reality: 'simulation', kind: 'recipe', id: loopId, title: `Cube pick: ${generations} generations of fine-tuning${kind === 'pixels' ? ', a policy that reads the camera' : ''}`, replica, simulator: { driver: 'policy-loop', settings: { task: CUBE_PICK.id, policy: kind, generations, train, heldOut, beta, ridge, motionRidge, cameras, ...(plateauGenerations !== null ? { plateauGenerations } : {}), executor: 'policy' } } });
    const genStream = await loop.open(null, GENERATIONS);
    await mkdir(path.join(root, 'datasets'), { recursive: true });
    await mkdir(path.join(root, 'policies'), { recursive: true });
    const heldOutSeeds = Array.from({ length: heldOut }, (_, i) => 900000 + i);
    let policy = start;
    const trainRuns = [], record = [];
    const evaluate = async g => {
        const eps = [];
        for (const [i, seed] of heldOutSeeds.entries())
            eps.push(await runEpisode(ctx, { policy, seed, explore: false, title: `Cube pick · generation ${g} · held-out ${i + 1}`, settings: { generation: g, split: 'held-out', loop: loopId } }));
        const summary = summarise(eps);
        const actionCollapse = detectActionCollapse(eps);
        await evalSweep(ctx, { id: `${loopId}-g${String(g).padStart(2, '0')}-eval`, title: `Cube pick · generation ${g} · evaluation`, episodes: eps, generation: g, summary });
        return { eps, summary, actionCollapse };
    };
    // Each held-out attempt's seed and facets, so a reader compares one cube across generations.
    const trialsOf = eps => eps.map(e => ({ seed: e.seed, actionSha256: e.actionSha256, ...e.facets }));
    let bestPolicy = structuredClone(policy), bestPolicyFile = `policies/${loopId}-g00.policy.json`, bestGeneration = 0, bestSuccessRate = -Infinity, bestReward = -Infinity;
    let staleGenerations = 0, plateaued = false, stoppedReason = null;
    try {
        await writeFile(path.join(root, bestPolicyFile), JSON.stringify(policy, null, 1));
        let ev = await evaluate(0);
        bestSuccessRate = ev.summary.success_rate;
        bestReward = ev.summary.reward;
        log(`generation 0: held-out success ${(ev.summary.success_rate * 100).toFixed(0)}% (${ev.summary.successes}/${heldOut})`);
        if (ev.actionCollapse.collapsed)
            log(`generation 0: warning — action collapse detected (${ev.actionCollapse.reason})`);
        genStream.append({ src: 'sim', kind: 'event', event: 'generation', data: { generation: 0, policy: bestPolicyFile, eval: ev.summary, actionCollapse: ev.actionCollapse, bestGeneration, bestSuccessRate, staleGenerations, evalSeeds: heldOutSeeds, dataset: { rows: 0 } } });
        record.push({ generation: 0, eval: ev.summary, actionCollapse: ev.actionCollapse, bestGeneration, bestSuccessRate, staleGenerations, trials: trialsOf(ev.eps) });
        for (let g = 1; g <= generations; g++) {
            const tag = `g${String(g).padStart(2, '0')}`, eps = [];
            for (let i = 0; i < train; i++)
                eps.push(await runEpisode(ctx, { policy, seed: g * 10000 + i, explore: true, title: `Cube pick · generation ${g} · attempt ${i + 1}`, settings: { generation: g, split: 'train', loop: loopId } }));
            trainRuns.push(...eps.map(e => e.run));
            const rows = await datasetFromRuns(root, trainRuns), corpus = corpusOf(rows, beta, 'datasets', { pixelsOnly: kind === 'pixels' });
            const corpusFile = `datasets/${loopId}-${tag}.corpus.jsonl`;
            await writeFile(path.join(root, corpusFile), corpus.map(l => JSON.stringify(l)).join('\n') + '\n');
            const modelId = `policy/cube-pick-${loopId}-${tag}`;
            const tuned = await fineTune({ corpus, base: policy, newModelId: modelId, root, hyperparams: { ridge: CUBE_PICK.actions.map(a => CUBE_PICK.motion.includes(a) ? motionRidge : ridge) } });
            const policyFile = `policies/${loopId}-${tag}.policy.json`;
            await writeFile(path.join(root, policyFile), JSON.stringify(tuned.policy, null, 1));
            // The next attempts act with the artifact as written, not the executor's reply held in memory.
            policy = JSON.parse(await readFile(path.join(root, policyFile), 'utf8'));
            const model = { id: modelId, kind, artifactRef: tuned.artifactRef ?? policyFile };
            const trainSummary = summarise(eps);
            ev = await evaluate(g);
            const improvedSuccess = ev.summary.success_rate > bestSuccessRate;
            const tiedBetterReward = ev.summary.success_rate === bestSuccessRate && ev.summary.reward > bestReward;
            if (improvedSuccess) {
                bestPolicy = structuredClone(policy);
                bestPolicyFile = policyFile;
                bestGeneration = g;
                bestSuccessRate = ev.summary.success_rate;
                bestReward = ev.summary.reward;
                staleGenerations = 0;
            }
            else {
                staleGenerations++;
                if (tiedBetterReward) {
                    bestPolicy = structuredClone(policy);
                    bestPolicyFile = policyFile;
                    bestGeneration = g;
                    bestReward = ev.summary.reward;
                }
            }
            const data = { generation: g, train: trainSummary, dataset: { rows: rows.length, successes: rows.filter(r => r.facets.success).length, file: corpusFile, images: corpus.reduce((n, l) => n + (l.images?.length ?? 0), 0) }, training: { executor: 'policy', seconds: tuned.seconds, metrics: tuned.metrics }, policy: policyFile, model, eval: ev.summary, actionCollapse: ev.actionCollapse, bestGeneration, bestSuccessRate, staleGenerations };
            genStream.append({ src: 'sim', kind: 'event', event: 'generation', data });
            record.push({ ...data, trials: trialsOf(ev.eps) });
            log(`generation ${g}: ${rows.length} rows (${data.dataset.successes} successes) → fine-tuned in ${tuned.seconds.toFixed(1)} s → held-out success ${(ev.summary.success_rate * 100).toFixed(0)}% (${ev.summary.successes}/${heldOut})`);
            if (ev.actionCollapse.collapsed)
                log(`generation ${g}: warning — action collapse detected (${ev.actionCollapse.reason})`);
            if (Number.isInteger(plateauGenerations) && plateauGenerations > 0 && staleGenerations >= plateauGenerations) {
                plateaued = true;
                stoppedReason = `plateau:${plateauGenerations}`;
                log(`generation ${g}: plateau detected (${staleGenerations} consecutive generations without held-out success improvement); stopping early and retaining generation ${bestGeneration} (${(bestSuccessRate * 100).toFixed(0)}%)`);
                break;
            }
        }
    }
    finally {
        await loop.close({ reason: stoppedReason ?? 'loop done' });
    }
    return { loop: loopId, generations: record, policy: bestPolicy, bestPolicy, bestPolicyFile, bestGeneration, bestSuccessRate, plateaued, staleGenerations, stoppedReason };
}

export { fineTuneFromRuns } from './robot-ops.mjs';

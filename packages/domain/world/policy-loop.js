/**
 * The self-improvement loop's pure half (docs/self-improvement.md): the cube-pick task and its policy, the feedback
 * an episode earns from its recorded frames, the judge's critique, and the corpus line a training run takes.
 *
 * The policy is linear-Gaussian over a grasp skill: nine skill parameters, each a weighted sum of three observation
 * features (1, and where the camera saw the cube). Five make the grasp (where the fixed jaw goes beside the cube, how low
 * it closes, how high it approaches, how slowly it comes down); four make the motion (`CUBE_PICK.motion`: how high it lets
 * go over the pad, how long the carry takes, how long it holds still before it lets go, how smoothly every leg blends).
 * Exploration adds noise of a per-action spread. The model-training app's `policy` executor fine-tunes it (packages/applets/model-training/policy.py).
 * A pixel policy (`kind: 'pixels'`) reads two more features off the cell camera's frame at the moment it acts: where in
 * the picture the frame differs from the empty cell (pixelFeatures; the encoder that says so is fit by the executor,
 * packages/applets/model-training/pixels.py).
 *
 * Nothing here reads a file, a clock or a random source of its own: the runner hands in a seeded `rng`.
 */
export const CUBE_PICK = Object.freeze({
    id: 'cube-pick',
    criterion: 'cube_on_pad',
    /** Where a cube starts (metres, world): reachable, and at least 120 mm from the pad, so a pass means a carry. */
    region: Object.freeze({ x: [-0.13, -0.03], y: [-0.12, -0.02] }),
    /**
     * The overhead camera the policy sees the cube through. Its calibration is off, as a real cell's is before anyone
     * measures it: it reads positions scaled about its centre, turned by `yaw` and shifted by `offset` (metres), plus
     * `noise` (metres, one sigma). The policy is never told this; the start policy takes the reading as the truth.
     */
    camera: Object.freeze({ centre: [-0.08, -0.07], scale: 1.08, yaw: 0.1, offset: [0.018, -0.014], noise: 0.002 }),
    mass: [0.024, 0.036], friction: [0.5, 0.9],
    features: Object.freeze(['1', 'x', 'y']),
    actions: Object.freeze(['gap', 'side', 'grasp_dz', 'approach_dz', 'descend_s', 'place_dz', 'carry_s', 'settle_s', 'smooth']),
    /** The actions that shape how a pass goes (time, jerk, set-down force), credited by the passes' quality: actionWeightsOf. */
    motion: Object.freeze(['place_dz', 'carry_s', 'settle_s', 'smooth']),
    bounds: Object.freeze([[-0.01, 0.035], [-0.02, 0.02], [-0.01, 0.04], [0.03, 0.12], [0.2, 2.0], [0.01, 0.08], [2.2, 7], [0, 2], [0, 1]]),
    /** Generation 0: close on the cube's centre from 25 mm above it. It is what someone writes first, and it fails. */
    start: Object.freeze([0, 0, 0.025, 0.07, 0.5, 0.06, 5.5, 0.5, 0]),
    spread: Object.freeze([0.012, 0.006, 0.012, 0.02, 0.3, 0.02, 1.2, 0.4, 0.5]),
    floor: Object.freeze([0.0015, 0.001, 0.0015, 0.004, 0.05, 0.01, 0.6, 0.15, 0.3]),
});
/** The features a policy reads: a bias, and the cube's seen centre, centred on the region and scaled to about ±1. */
export const featuresOf = ([x, y]) => [1, (x + 0.08) / 0.05, (y + 0.07) / 0.05];
/**
 * The generation-0 policy of a task: its start actions as constants, no dependence on where the cube is. `pixels`: a
 * policy that also reads the camera's frame (`kind: 'pixels'`, the features PIXELS.features, no encoder until its first
 * fine-tune, so generation 0 acts as the state policy does).
 */
export function startPolicy(task = CUBE_PICK, { pixels = false } = {}) {
    const base = { task: task.id, kind: 'state', features: [...task.features], actions: [...task.actions], bounds: task.bounds.map(b => [...b]), W: task.start.map(a => [a, 0, 0]), sigma: [...task.spread] };
    return pixels ? { ...base, kind: 'pixels', features: ['1', ...PIXELS.features], W: task.start.map(a => [a, ...PIXELS.features.map(() => 0)]), encoder: null } : base;
}
/**
 * What a pixel policy reads off a frame. An encoder is { crop, background, level, min_mass, mean, scale }: `crop` the
 * frame's region where the cube can be (whole MCUs), `background` each component's median there over the frames it was
 * fit on (the cell with no cube where the cube is; base64, one byte a sample), `level` how far a sample must differ to count, `min_mass` how much
 * must differ before the features mean anything, `mean` and `scale` what normalises them. The executor fits it once,
 * from the first corpus, and keeps it, so a weight on a pixel feature means the same thing every generation.
 */
export const PIXELS = Object.freeze({ features: Object.freeze(['u', 'v']) });
/**
 * The pixel features of one decoded frame (`planes`: screen-frames.js jpegPlanes with the encoder's crop): the centroid,
 * in frame pixels, of how much each pixel differs from the background beyond `level` (summed over the components,
 * each sampled where the pixel falls), normalised. [0, 0] with no encoder, or when too little differs. pixels.py
 * `features` is the same arithmetic in the same order.
 */
export function pixelFeatures(encoder, planes) {
    if (!encoder)
        return PIXELS.features.map(() => 0);
    const { crop, level, min_mass, mean, scale } = encoder, comps = planes.components, background = backgroundOf(encoder);
    let m = 0, su = 0, sv = 0;
    for (let j = 0; j < crop.height; j++)
        for (let i = 0; i < crop.width; i++) {
            let d = 0;
            for (let c = 0; c < comps.length; c++) {
                const o = comps[c].crop, k = (Math.floor((crop.y + j) * comps[c].v / planes.vmax) - o.y) * o.width + Math.floor((crop.x + i) * comps[c].h / planes.hmax) - o.x;
                d += Math.abs(o.data[k] - background[c][k]);
            }
            const w = d - level;
            if (w > 0) {
                m += w;
                su += w * (i + 0.5);
                sv += w * (j + 0.5);
            }
        }
    if (m < min_mass)
        return PIXELS.features.map(() => 0);
    return [(crop.x + su / m - mean[0]) / scale[0], (crop.y + sv / m - mean[1]) / scale[1]];
}
const backgrounds = new WeakMap();
/** An encoder's background as samples: each component's is base64 of one byte a sample (it rides in CAGI_ARGS). */
function backgroundOf(encoder) {
    if (!backgrounds.has(encoder))
        backgrounds.set(encoder, encoder.background.map(b => Uint8Array.from(atob(b), ch => ch.charCodeAt(0))));
    return backgrounds.get(encoder);
}
/** The features a policy acts on: the state's for a state policy, or bias plus pixel features only for a pixel policy. */
export function observationOf(policy, seen, pixels = null) {
    if (policy.kind !== 'pixels')
        return featuresOf(seen);
    if (!Array.isArray(pixels) || pixels.length !== PIXELS.features.length)
        throw Error('a pixel policy acts on a frame: no pixel features were given');
    return [1, ...pixels];
}
/** A seeded generator: mulberry32 for uniforms, Box–Muller for normals. Same seed, same draws. */
export function rngOf(seed) {
    let s = seed >>> 0;
    const u = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    return { u, range: ([a, b]) => a + (b - a) * u(), normal: () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()) };
}
/** What one seed sets: where the cube is, its mass and friction, and where the camera sees it. */
export function episodeOf(seed, task = CUBE_PICK) {
    const r = rngOf(seed), cube = [r.range(task.region.x), r.range(task.region.y)], mass = r.range(task.mass), friction = r.range(task.friction);
    return { seed, cube, mass, friction, seen: cameraReads(cube, task.camera, r) };
}
/** Where the camera says a point is (metres, world). */
export function cameraReads([x, y], { centre: [cx, cy], scale, yaw, offset, noise }, rng) {
    const dx = (x - cx) * scale, dy = (y - cy) * scale, c = Math.cos(yaw), s = Math.sin(yaw);
    return [cx + c * dx - s * dy + offset[0] + noise * rng.normal(), cy + s * dx + c * dy + offset[1] + noise * rng.normal()];
}
/**
 * The policy's action for what it saw (`pixels`: a pixel policy's frame features, pixelFeatures): its mean, plus its
 * spread times a normal draw when it explores; held to bounds.
 */
export function act(policy, seen, rng = null, pixels = null) {
    const phi = observationOf(policy, seen, pixels);
    return policy.W.map((w, k) => {
        const mean = w.reduce((s, x, i) => s + x * phi[i], 0), a = rng ? mean + policy.sigma[k] * rng.normal() : mean, [lo, hi] = policy.bounds[k];
        return Math.min(hi, Math.max(lo, a));
    });
}
const col = (fields, name) => { const i = fields.indexOf(name); if (i < 0) throw Error(`the frames have no field ${name}`); return i; };
/**
 * The feedback facets of one episode, from its recorded frames (`fields`, `frames`: decoded data.bin) and the eval
 * world's grade of its last frame (`grade`: { pass, score } of `cube_on_pad`). `close`: the time the grip-close command
 * took effect; `benchTop`: the bench's top (metres). Every facet is a number read off the recording.
 */
export function facetsOf({ fields, frames, grade, close = null, benchTop, cubeMass, chain = ['shoulder_pan', 'shoulder_lift', 'elbow_flex', 'wrist_flex', 'wrist_roll'] }) {
    if (!frames.length)
        throw Error('an episode with no frames has no feedback');
    const T = col(fields, 't'), held = col(fields, 'robot.arm.held'), cx = col(fields, 'body.cube.x'), cy = col(fields, 'body.cube.y'), cz = col(fields, 'body.cube.z'), vz = col(fields, 'body.cube.vz');
    const tx = col(fields, 'robot.arm.tool.x'), ty = col(fields, 'robot.arm.tool.y'), tz = col(fields, 'robot.arm.tool.z'), q = chain.map(j => col(fields, `robot.arm.${j}.q`));
    // The frame's `held` is the index of the body the jaws hold, or -1.
    const first = frames[0], pickAt = frames.findIndex(f => f[held] >= 0), picked = pickAt >= 0;
    const releaseAt = picked ? frames.findIndex((f, i) => i > pickAt && f[held] < 0) : -1;
    // Pushed: how far the cube moved before the jaws held it (or in the whole episode, when they never did).
    const before = picked ? frames.slice(0, pickAt + 1) : frames;
    const push = Math.max(...before.map(f => Math.hypot(f[cx] - first[cx], f[cy] - first[cy])));
    // Lifted: how high the held cube went above where it started.
    const lift = picked ? Math.max(...frames.slice(pickAt, releaseAt < 0 ? undefined : releaseAt).map(f => f[cz] - first[cz])) : 0;
    // Table strike: how far the tool point went below the bench top.
    const table = Math.max(0, ...frames.map(f => benchTop - f[tz]));
    // Jerk: the RMS third difference of the arm's joints over the recording (rad/s^3).
    let jj = 0, n = 0;
    for (let i = 3; i < frames.length; i++) {
        const dt = frames[i][T] - frames[i - 1][T];
        if (!(dt > 0))
            continue;
        for (const c of q) {
            const j3 = (frames[i][c] - 3 * frames[i - 1][c] + 3 * frames[i - 2][c] - frames[i - 3][c]) / dt ** 3;
            jj += j3 * j3;
            n++;
        }
    }
    // Set-down: the cube's largest change of vertical speed after the jaws let go, times its mass (newtons, at the record rate).
    let impact = 0;
    if (releaseAt > 0)
        for (let i = releaseAt + 1; i < frames.length; i++) {
            const dt = frames[i][T] - frames[i - 1][T];
            if (dt > 0)
                impact = Math.max(impact, Math.abs(frames[i][vz] - frames[i - 1][vz]) / dt * cubeMass);
        }
    // Where the fixed jaw closed: the tool point beside the cube at the close (mm), what the critique names.
    const atClose = close === null ? null : frames.find(f => f[T] >= close) ?? frames.at(-1);
    const end = releaseAt > 0 ? frames[releaseAt][T] : frames.at(-1)[T];
    return {
        success: grade.pass && picked ? 1 : 0,
        graded: grade.pass ? 1 : 0,
        score: grade.score,
        picked: picked ? 1 : 0,
        lift_mm: lift * 1000,
        push_mm: push * 1000,
        table_mm: table * 1000,
        jerk: n ? Math.sqrt(jj / n) : 0,
        impact_n: impact,
        time_s: end,
        close_offset_mm: atClose ? Math.hypot(atClose[tx] - atClose[cx], atClose[ty] - atClose[cy]) * 1000 : null,
        close_height_mm: atClose ? (atClose[tz] - atClose[cz]) * 1000 : null,
    };
}
/** How much each facet counts (reward units per facet unit). Success dominates; the rest separate two successes. */
export const FEEDBACK = Object.freeze({ success: 2, picked: 0.6, score: 0.4, lift_mm: 0.004, push_mm: -0.01, table_mm: -0.05, jerk: -0.002, impact_n: -2, time_s: -0.3 });
export function rewardOf(facets, weights = FEEDBACK) {
    return Object.entries(weights).reduce((r, [k, w]) => r + w * Math.min(facets[k] ?? 0, k === 'lift_mm' ? 60 : Infinity), 0);
}
/**
 * The judge: rules over the facets, no model. It names what went wrong in words a person checks against the replay,
 * and tags it. Its tags count in the corpus weight (a clean pick earns more than a rough one with the same reward).
 */
export function judge(f) {
    const tags = [], said = [];
    if (!f.picked) {
        tags.push('miss');
        said.push(f.close_offset_mm === null ? 'The jaws never closed.' : `Missed the grasp: the fixed jaw closed ${f.close_offset_mm.toFixed(0)} mm from the cube's centre, ${f.close_height_mm.toFixed(0)} mm above it.`);
    }
    if (f.push_mm > 5) {
        tags.push('push');
        said.push(`Pushed the cube ${f.push_mm.toFixed(0)} mm before holding it.`);
    }
    if (f.table_mm > 1) {
        tags.push('table');
        said.push(`Drove the tool ${f.table_mm.toFixed(0)} mm into the bench.`);
    }
    if (f.picked && !f.graded) {
        tags.push('misplaced');
        said.push(f.lift_mm < 10 ? `Held the cube but lifted it only ${f.lift_mm.toFixed(0)} mm, and it did not reach the pad.` : 'Carried the cube but it did not end on the pad.');
    }
    if (f.impact_n > 0.5) {
        tags.push('drop');
        said.push(`Dropped it hard: about ${f.impact_n.toFixed(1)} N at the set-down.`);
    }
    if (f.jerk > 500) {
        tags.push('rough');
        said.push(`Rough motion: joint jerk ${f.jerk.toFixed(0)} rad/s³ RMS.`);
    }
    if (f.success && !tags.length) {
        tags.push('clean');
        said.push(`Clean pick and place in ${f.time_s.toFixed(1)} s.`);
    }
    else if (f.success)
        said.unshift('On the pad, but:');
    return { verdict: f.success ? 'pass' : 'fail', tags, critique: said.join(' ') };
}
/** The judge's tags as a factor on an episode's weight. */
const TAG_FACTOR = Object.freeze({ clean: 1.25, push: 0.8, table: 0.7, drop: 0.85, rough: 0.9 });
/**
 * Which facets and tags judge the motion: how a pass goes once the jaws hold the cube. Every other facet and tag judges
 * the grasp: whether it passes at all.
 */
export const MOTION_FEEDBACK = Object.freeze({ facets: Object.freeze(['time_s', 'jerk', 'impact_n']), tags: Object.freeze(['drop', 'rough', 'clean']) });
/** Reward-weighted regression over `episodes`: exp(beta·(r − best)/spread) of `reward(e)`, best and spread from `pool`. */
function rwr(episodes, beta, reward, tags, pool = episodes) {
    const r = pool.map(reward), best = Math.max(...r), mean = r.reduce((a, b) => a + b, 0) / r.length;
    const spread = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length) || 1;
    return episodes.map(e => Math.exp(beta * (reward(e) - best) / spread) * e.tags.filter(tags).reduce((w, t) => w * (TAG_FACTOR[t] ?? 1), 1));
}
/**
 * The weight each episode carries into training: reward-weighted regression, exp(beta·(r − best)/spread), times the
 * judge's tag factors. The best episode weighs 1 before its tags.
 */
export function weightsOf(episodes, beta = 3) {
    return rwr(episodes, beta, e => e.reward, () => true);
}
/** How many passing attempts a dataset needs before the motion actions learn from the passes alone. */
export const PASSES_FOR_QUALITY = 5;
/**
 * The weight of each episode for each action (`[episode][action]`): an action is credited by the facets it serves.
 * The grasp actions learn from every attempt by the grasp's facets (success, picked, score, lift, push, table) and
 * tags. The motion actions (`CUBE_PICK.motion`) decide how a pass goes, not whether it passes: once
 * `PASSES_FOR_QUALITY` attempts pass, they learn from the passes alone, by the motion's facets (time, jerk, set-down
 * force) and tags, the spread taken among the passes; until then they take `weightsOf`. With one weight for all
 * actions, the jerk of an exploring carry is noise in the grasp's credit, and the gap between a pass and a failure
 * drowns what separates two passes.
 */
export function actionWeightsOf(episodes, beta = 3, task = CUBE_PICK) {
    const motionFacet = k => MOTION_FEEDBACK.facets.includes(k), motionTag = t => MOTION_FEEDBACK.tags.includes(t);
    const part = keep => Object.fromEntries(Object.entries(FEEDBACK).filter(([k]) => keep(k)));
    const graspFeedback = part(k => !motionFacet(k)), motionFeedback = part(motionFacet);
    const grasp = rwr(episodes, beta, e => rewardOf(e.facets, graspFeedback), t => !motionTag(t));
    const passes = episodes.filter(e => e.facets.success);
    const motion = passes.length >= PASSES_FOR_QUALITY
        ? rwr(episodes, beta, e => rewardOf(e.facets, motionFeedback), motionTag, passes).map((w, i) => episodes[i].facets.success ? w : 0)
        : weightsOf(episodes, beta);
    return episodes.map((_, i) => task.actions.map(a => task.motion.includes(a) ? motion[i] : grasp[i]));
}
/**
 * One corpus line: the training app's (prompt, output) pair, here an observation and the action taken, with the weight
 * its feedback earned and each action's own (`action_weights`, actionWeightsOf). `images`: the camera frames the scene
 * showed when the policy acted, each { ref, t, offset, length, sha256 } (the frame's bytes in a `video.mjpeg`, the ref
 * relative to the corpus file's folder): a pixel policy's input. An LLM's `distill` reads the same lines; the `policy`
 * executor reads the numbers, and a pixel policy's frames.
 */
export function corpusLine({ seen, action, weight, actionWeights, facets, critique, run, images = [], pixelsOnly = false }) {
    const obs = pixelsOnly ? [1] : featuresOf(seen);
    return { prompt: JSON.stringify({ task: CUBE_PICK.id, obs }), output: JSON.stringify({ action }), weight, ...(actionWeights ? { action_weights: actionWeights } : {}), ...(images.length ? { images } : {}), verified: facets.success === 1, critique, run };
}
/** A generation's numbers from its episodes: the success rate and each facet's mean. */
export function summarise(episodes) {
    const n = episodes.length, mean = k => episodes.reduce((s, e) => s + (e.facets[k] ?? 0), 0) / n;
    const keys = ['success', 'graded', 'picked', 'push_mm', 'table_mm', 'jerk', 'impact_n', 'time_s'];
    const passed = episodes.filter(e => e.facets.success);
    // The quality facets among passing attempts only: a failure's time, jerk and set-down say nothing about how well it passed.
    const ofPassed = k => passed.length ? passed.reduce((s, e) => s + e.facets[k], 0) / passed.length : null;
    return { episodes: n, successes: passed.length, success_rate: passed.length / n, ...Object.fromEntries(keys.slice(1).map(k => [k, mean(k)])), time_s_success: ofPassed('time_s'), jerk_success: ofPassed('jerk'), impact_n_success: ofPassed('impact_n'), reward: episodes.reduce((s, e) => s + e.reward, 0) / n };
}
/**
 * Two generations' quality on the same cubes: the held-out seeds both passed (`trials`: [{ seed, success, … }] of each),
 * and the mean time, jerk and set-down force of each over those seeds. Which cubes pass changes as the grasp improves,
 * so only a paired comparison says the motion got better rather than the mix of cubes.
 */
export function pairedQuality(before, after) {
    const passed = trials => new Map(trials.filter(t => t.success).map(t => [t.seed, t]));
    const a = passed(before), b = passed(after), seeds = [...a.keys()].filter(s => b.has(s));
    const mean = (m, k) => seeds.length ? seeds.reduce((s, seed) => s + m.get(seed)[k], 0) / seeds.length : null;
    const side = m => Object.fromEntries(MOTION_FEEDBACK.facets.map(k => [k, mean(m, k)]));
    return { cubes: seeds.length, before: side(a), after: side(b) };
}

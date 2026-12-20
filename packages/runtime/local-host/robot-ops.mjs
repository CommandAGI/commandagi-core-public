/**
 * End-to-end robotics operations on this host:
 *   1. Real robot plug-in & effortless agent control (`SUPPORTED_ROBOT_DRIVERS`, `connectRobot`, `sendRobotCommand`)
 *   2. Digital-twin + real-environment trajectory inspection & camera projection (`inspectRunTrajectory`)
 *   3. Rapid fine-tuning on collected trajectory runs (`fineTuneFromRuns`)
 *   4. Reusable versioned Robot Skill Library (`createRobotSkillStore`)
 *   5. Automatic robot run error diagnosis (`diagnoseRunDir`)
 *
 * Shared by `commandagi robot ...` CLI, MCP tools (`robot_*`), and host callers.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decodeFrames } from '../../domain/world/bytes.js';
import { parseRecords } from '../../domain/world/streams.js';
import {
    extractRobotTrajectories,
    colorTrajectory,
    projectTrajectoryToImage,
    compareTwinAndRealTrajectories,
} from '../../domain/world/robot-trajectories.js';
import {
    promoteRunToSkill,
    bumpSkillVersion,
    searchRobotSkills,
    composeRobotSkills,
    replayRobotSkill,
    validateRobotSkill,
    resolveRobotSkill,
} from '../../domain/world/robot-skills.js';
import { diagnoseRobotRun } from '../../domain/world/robot-diagnose.js';
import { CUBE_PICK, pairedQuality, startPolicy, weightsOf } from '../../domain/world/policy-loop.js';
import { bindEndpoint } from './endpoints.mjs';
import { addGrant } from './grants.mjs';

const finite = x => typeof x === 'number' && Number.isFinite(x);
const round = (x, d = 6) => {
    const f = 10 ** d;
    return Math.round(x * f) / f;
};

/**
 * Verified real-robot hardware drivers registered in `packages/runtime/local-host/devices.mjs`.
 */
export const SUPPORTED_ROBOT_DRIVERS = Object.freeze([
    { driver: 'franka-fci', robots: ['Franka Research 3 (FR3)', 'Franka Emika Panda'], transport: 'fci', format: 'franka-fci', fields: ['host'], defaultPort: 1337 },
    { driver: 'unitree-sdk2-rosbridge', robots: ['Unitree G1', 'Unitree H1', 'Unitree Go2', 'Unitree Z1'], transport: 'rosbridge', format: 'unitree-sdk2', fields: ['url'], defaultPort: 9090 },
    { driver: 'ur-rtde', robots: ['Universal Robots UR3e', 'UR5e', 'UR10e', 'UR16e'], transport: 'rtde', format: 'ur-rtde', fields: ['host'], defaultPort: 30004 },
    { driver: 'xarm-tcp', robots: ['UFactory xArm 5/6/7', 'Lite 6'], transport: 'tcp', format: 'xarm-tcp', fields: ['host'], defaultPort: 502 },
    { driver: 'ros2-rosbridge', robots: ['ROS 2 Humble/Jazzy Mobile & Arm Robots', 'Clearpath Jackal J100'], transport: 'rosbridge', format: 'ros2-base', fields: ['url', 'namespace'], defaultPort: 9090 },
    { driver: 'feetech-sts-serial', robots: ['SO-101', 'SO-100', 'LeRobot Arms'], transport: 'node-serial', format: 'servo-bus', fields: ['path', 'baudRate'], defaultPort: null },
    { driver: 'centaur-link-serial', robots: ['CommandAGI Centaur-001', 'OpenArm 2.0'], transport: 'serial', format: 'centaur-link', fields: ['path'], defaultPort: null },
]);

/**
 * Read a recorded run directory (physical or simulation): run.json, decoded sim frames (`data.bin`),
 * channel state records, command records, policy records, and outcome records.
 */
export async function readRobotRunData(runDir, { robotId = null } = {}) {
    const abs = path.resolve(runDir);
    const metaPath = path.join(abs, 'run.json');
    const meta = existsSync(metaPath) ? JSON.parse(await readFile(metaPath, 'utf8')) : { id: path.basename(abs) };
    const streamsDir = path.join(abs, 'streams');
    let fields = null, frames = null;
    const states = [], commands = [], records = [], outcomes = [], policies = [];

    if (existsSync(streamsDir)) {
        const dirs = await readdir(streamsDir, { withFileTypes: true });
        for (const d of dirs) {
            if (!d.isDirectory()) continue;
            const sDir = path.join(streamsDir, d.name);
            const sMetaPath = path.join(sDir, 'stream.json');
            const binPath = path.join(sDir, 'data.bin');
            const recPath = path.join(sDir, 'records.jsonl');

            if (d.name.startsWith('sim@') && existsSync(sMetaPath) && existsSync(binPath)) {
                const sMeta = JSON.parse(await readFile(sMetaPath, 'utf8'));
                const decoded = decodeFrames(sMeta.encoding, await readFile(binPath));
                fields = decoded.fields;
                frames = decoded.frames;
            }
            if (existsSync(recPath)) {
                const parsed = parseRecords(await readFile(recPath, 'utf8')).records;
                const ofUnit = robotId ? d.name.startsWith(`${robotId}.`) : true;
                for (const r of parsed) {
                    records.push(r);
                    if (d.name.startsWith('policy@') && r.kind === 'command') policies.push(r);
                    if (d.name.startsWith('outcome@') && r.event === 'outcome') outcomes.push(r);
                    if (r.kind === 'state' && (ofUnit || r.robotId === robotId || !robotId)) states.push(r);
                    if (r.kind === 'command' && (r.robotId === robotId || ofUnit || !robotId)) commands.push(r);
                }
            }
        }
    }

    return {
        runId: meta.id ?? path.basename(abs),
        runDir: abs,
        reality: meta.reality ?? (fields ? 'simulation' : 'physical'),
        meta,
        fields,
        frames,
        states,
        commands,
        records,
        outcomes,
        policies,
    };
}

/**
 * Capability 1: Streamlined single-step connect for real or simulated robots.
 * Optionally binds a physical endpoint, creates a standing grant for the agent principal, opens the channel,
 * and arms it if requested. All actions preserve CommandAGI's standing-grant & record-before-send guarantees.
 */
export async function connectRobot({
    control,
    endpointsFile = null,
    grantsFile = null,
    principal,
    grantedBy = principal,
    world,
    unit,
    channel,
    reality = 'simulation',
    endpoint = null,
    config = {},
    grantHours = null,
    grantVerbs = ['open', 'arm', 'run', 'send'],
    grantNote = 'robot connect',
    arm = false,
}) {
    if (!control) throw Error('connectRobot requires a host control instance');
    if (!world || !unit || !channel) throw Error('connectRobot requires world, unit, and channel');
    let endpointBound = null;
    if (reality === 'physical' && endpoint && endpointsFile) {
        endpointBound = await bindEndpoint(endpointsFile, { world, unit, channel, config: endpoint, by: grantedBy });
    }
    let grant = null;
    if (reality === 'physical' && finite(grantHours) && grantHours > 0 && grantsFile) {
        const expires = new Date(Date.now() + grantHours * 3600_000).toISOString();
        grant = await addGrant(grantsFile, {
            principal,
            world,
            units: [unit],
            channels: [channel],
            verbs: grantVerbs,
            expires,
            note: grantNote,
            grantedBy,
        });
    }
    const openConfig = endpoint ? { ...endpoint, ...config } : config;
    const opened = await control.open(principal, { world, unit, channel, reality, ...(Object.keys(openConfig).length ? { config: openConfig } : {}) });
    let armed = false;
    if (arm && typeof control.arm === 'function') {
        await control.arm(principal, { session: opened.session });
        armed = true;
    }
    const latestState = typeof control.latestState === 'function' ? control.latestState(opened.session) : null;
    return {
        session: opened.session,
        run: opened.run ?? null,
        world,
        unit,
        channel,
        reality,
        endpointBound: endpointBound ? endpointBound.endpoint : null,
        grantId: grant?.id ?? null,
        armed,
        latestState,
    };
}

/**
 * Ergonomic command helper over `control.send` / `control.stop`: supports joint goals, Cartesian `atMm`,
 * gripper open/close, trajectory waypoints, or immediate safing stop.
 */
export async function sendRobotCommand({ control, principal, session, joints = null, atMm = null, down = true, gripper = null, trajectory = null, stop = false, awaitGoal = true }) {
    if (!control) throw Error('sendRobotCommand requires a host control instance');
    if (!session) throw Error('sendRobotCommand requires an open session id');
    if (stop) return control.stop(principal, { session });
    if (trajectory) {
        return control.send(principal, { session, record: { verb: 'trajectory', waypoints: trajectory } });
    }
    if (joints) {
        return control.send(principal, { session, record: { verb: 'goal', joints, ...(gripper ? { gripper } : {}), await: awaitGoal } });
    }
    if (atMm) {
        return control.send(principal, { session, record: { verb: 'goal', at: atMm, down: down !== false, ...(gripper ? { gripper } : {}), await: awaitGoal } });
    }
    if (gripper) {
        return control.send(principal, { session, record: { verb: 'grip', close: gripper === 'closed' || gripper === true } });
    }
    throw Error('sendRobotCommand needs one of joints, atMm, gripper, trajectory, or stop');
}

/**
 * Capability 2: Inspect a run's 3D trajectory, colorize by velocity or error, optionally project onto a real
 * camera's calibrated intrinsics/extrinsics, and optionally compare digital twin vs real robot trajectories.
 */
export async function inspectRunTrajectory({
    runDir,
    compareRunDir = null,
    robotId = null,
    colorMode = 'velocity',
    camera = null,
    imageWidth = 640,
    imageHeight = 480,
    spatialThresholdMm = 5,
    jointThresholdRad = 0.05,
} = {}) {
    const run = await readRobotRunData(runDir, { robotId });
    const traj = extractRobotTrajectories({ fields: run.fields, frames: run.frames, states: run.states, commands: run.commands, robotId });
    let comparison = null;
    let errorByFrame = null;

    if (compareRunDir) {
        const other = await readRobotRunData(compareRunDir, { robotId: traj.robotId });
        const otherTraj = extractRobotTrajectories({ fields: other.fields, frames: other.frames, states: other.states, commands: other.commands, robotId: traj.robotId });
        const twin = run.reality === 'simulation' ? traj : otherTraj;
        const real = run.reality === 'simulation' ? otherTraj : traj;
        comparison = compareTwinAndRealTrajectories({ twin, real, spatialThresholdMm, jointThresholdRad });
        errorByFrame = new Map(comparison.series.map(s => [s.frameIndex, s.errorMm ?? (s.maxJointErrorRad * 100)]));
    }

    const colored = colorTrajectory(traj.samples, {
        mode: colorMode,
        maxErrorMm: spatialThresholdMm * 2,
        errorByFrame,
    });

    const cameraOverlay = camera
        ? projectTrajectoryToImage(colored, camera, { width: imageWidth, height: imageHeight, units: 'm' })
        : null;

    return {
        runId: run.runId,
        reality: run.reality,
        robotId: traj.robotId,
        joints: traj.joints,
        colorMode,
        stats: traj.stats,
        samples: colored,
        comparison,
        cameraOverlay,
    };
}

/** Solve linear system A * x = b using Gaussian elimination with partial pivoting. */
function solveLinear(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
        let pivot = col;
        for (let r = col + 1; r < n; r++) {
            if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
        }
        [M[col], M[pivot]] = [M[pivot], M[col]];
        const diag = Math.abs(M[col][col]) < 1e-12 ? 1e-12 : M[col][col];
        for (let j = col; j <= n; j++) M[col][j] /= diag;
        for (let r = 0; r < n; r++) {
            if (r === col) continue;
            const factor = M[r][col];
            for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
        }
    }
    return M.map(row => row[n]);
}

/**
 * Fast local weighted ridge regression policy update:
 * Pulls weights W toward `basePolicy.W` with regularization `ridge` while fitting reward-weighted demonstrations
 * (and optional failure-contrastive repulsion when `contrastive: true`), then updates exploration sigma.
 */
function weightedRidgePolicyUpdate({ rows, basePolicy, ridge = 0.25, contrastive = false, sigmaFloor = 0.002 }) {
    const dAction = basePolicy.actions.length;
    const dFeat = basePolicy.features.length;
    const W = basePolicy.W.map(row => [...row]);
    const sigma = [...basePolicy.sigma];
    const wPos = rows.filter(r => r.weight > 0);
    if (!wPos.length) return { W, sigma, trainMse: 0 };

    let totalSqErr = 0, totalErrCount = 0;
    for (let k = 0; k < dAction; k++) {
        const reg = Array.isArray(ridge) ? (ridge[k] ?? 0.25) : ridge;
        const A = Array.from({ length: dFeat }, (_, i) => Array.from({ length: dFeat }, (_, j) => (i === j ? reg : 0)));
        const b = Array.from({ length: dFeat }, (_, i) => reg * basePolicy.W[k][i]);

        for (const r of rows) {
            const phi = r.phi, target = r.action[k];
            if (!finite(target)) continue;
            if (r.weight > 0) {
                for (let i = 0; i < dFeat; i++) {
                    b[i] += r.weight * phi[i] * target;
                    for (let j = 0; j < dFeat; j++) A[i][j] += r.weight * phi[i] * phi[j];
                }
            } else if (contrastive && r.weight < 0) {
                // Soft contrastive push away from failed actions toward current base mean.
                const basePred = basePolicy.W[k].reduce((s, wv, i) => s + wv * phi[i], 0);
                const pushTarget = basePred + 0.15 * (basePred - target);
                const cw = Math.abs(r.weight) * 0.2;
                for (let i = 0; i < dFeat; i++) {
                    b[i] += cw * phi[i] * pushTarget;
                    for (let j = 0; j < dFeat; j++) A[i][j] += cw * phi[i] * phi[j];
                }
            }
        }
        W[k] = solveLinear(A, b).map(v => round(v, 6));

        // Compute weighted residual std for exploration spread + train MSE
        let wSum = 0, wVar = 0;
        for (const r of wPos) {
            const pred = W[k].reduce((s, wv, i) => s + wv * r.phi[i], 0);
            const err = r.action[k] - pred;
            wSum += r.weight;
            wVar += r.weight * err * err;
            totalSqErr += err * err;
            totalErrCount++;
        }
        const floor = Array.isArray(sigmaFloor) ? (sigmaFloor[k] ?? 0.002) : sigmaFloor;
        const std = wSum > 0 ? Math.sqrt(wVar / wSum) : sigma[k];
        sigma[k] = round(Math.max(floor, Math.min(sigma[k], std * 0.85 + floor * 0.15)), 6);
    }

    return { W, sigma, trainMse: totalErrCount ? round(totalSqErr / totalErrCount, 6) : 0 };
}

/**
 * Check a recorded or simulated episode for basic quality-control integrity before training or promotion.
 */
export function checkEpisodeQc(episode, {
    minFrames = 0,
    minDurationS = 0,
    maxDurationS = Infinity,
    maxTableMm = 5,
    maxPushMm = Infinity,
    allowRefused = false,
    requireAction = false,
    requireFiniteReward = false,
} = {}) {
    const issues = [];
    if (!episode || typeof episode !== 'object') {
        return { ok: false, issues: [{ code: 'invalid_episode', message: 'episode must be an object' }], runId: null, seed: null };
    }
    const facets = episode.facets && typeof episode.facets === 'object' ? episode.facets : null;
    if (!allowRefused && (episode.refused || facets?.refused)) {
        issues.push({ code: 'command_refused', message: 'episode had a refused command' });
    }
    if (episode.reward !== undefined) {
        if (!finite(episode.reward))
            issues.push({ code: 'non_finite_reward', message: 'episode reward is not finite' });
    } else if (requireFiniteReward) {
        issues.push({ code: 'non_finite_reward', message: 'episode reward is missing' });
    }
    const hasAction = episode.action !== undefined || episode.actions !== undefined;
    if (requireAction && !hasAction) {
        issues.push({ code: 'missing_action', message: 'episode has no recorded action' });
    }
    const checkFiniteNested = (val, code, label) => {
        if (typeof val === 'number') {
            if (!Number.isFinite(val))
                issues.push({ code, message: `${label} contains a non-finite number` });
        } else if (Array.isArray(val)) {
            for (const item of val) checkFiniteNested(item, code, label);
        } else if (val && typeof val === 'object') {
            for (const item of Object.values(val)) checkFiniteNested(item, code, label);
        }
    };
    if (episode.action !== undefined) checkFiniteNested(episode.action, 'non_finite_action', 'action');
    if (episode.actions !== undefined) checkFiniteNested(episode.actions, 'non_finite_action', 'actions');
    if (facets) {
        for (const [k, v] of Object.entries(facets)) {
            if (typeof v === 'number' && !Number.isFinite(v))
                issues.push({ code: 'non_finite_facet', message: `facet ${k} is not finite` });
        }
    }
    const frameCount = Array.isArray(episode.frames) ? episode.frames.length : (finite(episode.frameCount) ? episode.frameCount : null);
    if (frameCount !== null && frameCount < minFrames) {
        issues.push({ code: 'too_few_frames', message: `episode has ${frameCount} frames (< ${minFrames})` });
    }
    const durationS = finite(episode.durationS) ? episode.durationS : (finite(facets?.time_s) ? facets.time_s : null);
    if (durationS !== null) {
        if (durationS < minDurationS)
            issues.push({ code: 'too_short', message: `episode duration ${durationS}s < ${minDurationS}s` });
        if (durationS > maxDurationS)
            issues.push({ code: 'too_long', message: `episode duration ${durationS}s > ${maxDurationS}s` });
    }
    if (finite(facets?.table_mm) && facets.table_mm > maxTableMm) {
        issues.push({ code: 'table_strike', message: `tool struck bench by ${facets.table_mm} mm (> ${maxTableMm} mm)` });
    }
    if (finite(facets?.push_mm) && facets.push_mm > maxPushMm) {
        issues.push({ code: 'excessive_push', message: `cube pushed ${facets.push_mm} mm (> ${maxPushMm} mm)` });
    }
    return { ok: issues.length === 0, issues, runId: episode.runId ?? episode.run ?? null, seed: episode.seed ?? null };
}

/**
 * Paired same-seed candidate-vs-reference rollout verification with episode QC gating.
 */
export function verifyPairedRollouts({
    candidateTrials = [],
    referenceTrials = [],
    minPairs = 1,
    maxRegressions = 0,
    minDeltaSuccessRate = 0,
    maxQcFailures = 0,
    qcOptions = {},
} = {}) {
    const candMap = new Map(), refMap = new Map();
    const candidateQcFailures = [], referenceQcFailures = [];
    for (const t of Array.isArray(candidateTrials) ? candidateTrials : []) {
        const qc = checkEpisodeQc(t, qcOptions);
        if (!qc.ok) candidateQcFailures.push(qc);
        if (t && t.seed !== undefined && t.seed !== null) candMap.set(t.seed, t);
    }
    for (const t of Array.isArray(referenceTrials) ? referenceTrials : []) {
        const qc = checkEpisodeQc(t, qcOptions);
        if (!qc.ok) referenceQcFailures.push(qc);
        if (t && t.seed !== undefined && t.seed !== null) refMap.set(t.seed, t);
    }
    const matchedSeeds = [...candMap.keys()].filter(s => refMap.has(s)).sort((a, b) => (a > b ? 1 : a < b ? -1 : 0));
    const unmatchedCandidateSeeds = [...candMap.keys()].filter(s => !refMap.has(s));
    const unmatchedReferenceSeeds = [...refMap.keys()].filter(s => !candMap.has(s));

    let improved = 0, regressed = 0, bothPass = 0, bothFail = 0;
    let refSuccesses = 0, candSuccesses = 0;
    let deltaRewardSum = 0, deltaRewardCount = 0;
    const perSeed = [], beforeForQuality = [], afterForQuality = [];

    for (const seed of matchedSeeds) {
        const ref = refMap.get(seed), cand = candMap.get(seed);
        const refPass = Boolean(ref.success ?? ref.facets?.success);
        const candPass = Boolean(cand.success ?? cand.facets?.success);
        const refReward = finite(ref.reward) ? ref.reward : null;
        const candReward = finite(cand.reward) ? cand.reward : null;
        if (refPass) refSuccesses++;
        if (candPass) candSuccesses++;
        if (!refPass && candPass) improved++;
        else if (refPass && !candPass) regressed++;
        else if (refPass && candPass) bothPass++;
        else bothFail++;
        if (refReward !== null && candReward !== null) {
            deltaRewardSum += candReward - refReward;
            deltaRewardCount++;
        }
        const outcome = !refPass && candPass ? 'improved' : refPass && !candPass ? 'regressed' : refPass && candPass ? 'both_pass' : 'both_fail';
        perSeed.push({ seed, reference: refPass, candidate: candPass, outcome, ...(refReward !== null && candReward !== null ? { deltaReward: round(candReward - refReward, 6) } : {}) });
        if (ref.facets || cand.facets || finite(ref.time_s) || finite(cand.time_s)) {
            beforeForQuality.push({ seed, success: refPass ? 1 : 0, ...(ref.facets ?? ref) });
            afterForQuality.push({ seed, success: candPass ? 1 : 0, ...(cand.facets ?? cand) });
        }
    }

    const pairs = matchedSeeds.length;
    const referenceSuccessRate = pairs ? round(refSuccesses / pairs, 6) : null;
    const candidateSuccessRate = pairs ? round(candSuccesses / pairs, 6) : null;
    const deltaSuccessRate = pairs ? round(candidateSuccessRate - referenceSuccessRate, 6) : null;
    const meanDeltaReward = deltaRewardCount ? round(deltaRewardSum / deltaRewardCount, 6) : null;
    const quality = beforeForQuality.length ? pairedQuality(beforeForQuality, afterForQuality) : null;

    const reasons = [];
    if (pairs < minPairs)
        reasons.push(`insufficient_pairs:${pairs}<${minPairs}`);
    if (regressed > maxRegressions)
        reasons.push(`regressions_exceeded:${regressed}>${maxRegressions}`);
    if (deltaSuccessRate !== null && deltaSuccessRate < minDeltaSuccessRate)
        reasons.push(`success_rate_below_threshold:${deltaSuccessRate}<${minDeltaSuccessRate}`);
    if (candidateQcFailures.length > maxQcFailures)
        reasons.push(`qc_failures_exceeded:${candidateQcFailures.length}>${maxQcFailures}`);

    return {
        promoted: reasons.length === 0,
        reasons,
        pairs,
        improved,
        regressed,
        bothPass,
        bothFail,
        referenceSuccessRate,
        candidateSuccessRate,
        deltaSuccessRate,
        meanDeltaReward,
        unmatchedCandidateSeeds,
        unmatchedReferenceSeeds,
        candidateQcFailures,
        referenceQcFailures,
        pairedQuality: quality,
        perSeed,
    };
}

/**
 * Capability 3: Rapid fine-tuning on collected trajectory runs (physical or twin).
 *
 * Reads recorded runs from `runDirs` (or scans `runsDir`), extracts demonstrations (either explicit `policy`+`outcome`
 * records OR general robot trajectory summary features + automatic `diagnoseRobotRun` reward), filters/weights
 * successful demonstrations + optional contrastive failure samples, writes dataset manifest + JSONL corpus,
 * runs policy improvement, evaluates on held-out split (plus optional `evalFn`), and writes a versioned policy
 * checkpoint (`policies/<modelId>.v<version>.policy.json`) + metrics report.
 */
export async function fineTuneFromRuns({
    runDirs = null,
    runsDir = null,
    outDir,
    modelId = 'robot-policy',
    basePolicy = null,
    beta = 2.5,
    ridge = 0.2,
    contrastive = false,
    holdoutFraction = 0.2,
    minReward = null,
    evalFn = null,
    pairedEval = null,
    pairedEvalFn = null,
    qcOptions = {},
    now = () => new Date().toISOString(),
} = {}) {
    if (!outDir) throw Error('fineTuneFromRuns requires outDir');
    let dirs = Array.isArray(runDirs) ? runDirs.map(d => path.resolve(d)) : [];
    if (!dirs.length && runsDir && existsSync(runsDir)) {
        const entries = await readdir(runsDir, { withFileTypes: true });
        dirs = entries.filter(e => e.isDirectory()).map(e => path.join(path.resolve(runsDir), e.name)).sort();
    }
    if (!dirs.length) throw Error('fineTuneFromRuns found no run directories');

    // Load all runs and build standardized rows ({ runId, reality, phi, action, success, reward, tags })
    const rawRows = [];
    let inferredActions = null, inferredFeatures = null;

    for (const d of dirs) {
        const run = await readRobotRunData(d);
        const pol = run.policies[0] ?? null;
        const out = run.outcomes[0]?.data ?? null;

        if (pol && pol.action && Array.isArray(pol.seen)) {
            const actionKeys = Object.keys(pol.action);
            if (!inferredActions) inferredActions = actionKeys;
            if (!inferredFeatures) inferredFeatures = ['1', 'x', 'y'];
            const [sx, sy] = pol.seen;
            const phi = [1, (sx + 0.08) / 0.05, (sy + 0.07) / 0.05];
            const action = inferredActions.map(k => Number(pol.action[k]) || 0);
            const success = Boolean(out?.success);
            const reward = finite(out?.reward) ? out.reward : (success ? 2.0 : 0.0);
            rawRows.push({ runId: run.runId, reality: run.reality, phi, action, success, reward, tags: out?.tags ?? (success ? ['clean'] : ['fail']) });
        } else {
            // General physical or twin robot run: extract joint trajectory waypoints + diagnose automatically
            const traj = extractRobotTrajectories({ fields: run.fields, frames: run.frames, states: run.states, commands: run.commands });
            if (!traj.samples.length) continue;
            const diag = diagnoseRobotRun({ runId: run.runId, fields: run.fields, frames: run.frames, records: run.records, commands: run.commands });
            const start = traj.samples[0], end = traj.samples.at(-1);
            const jointNames = traj.joints.length ? traj.joints : Object.keys(end.joints ?? {});
            if (!jointNames.length && !end.pos) continue;
            if (!inferredActions) inferredActions = jointNames.length ? jointNames : ['tx', 'ty', 'tz'];
            if (!inferredFeatures) inferredFeatures = ['1', 'start_0', 'start_1'];
            const s0 = jointNames.length ? (start.joints[jointNames[0]] ?? 0) : (start.pos?.[0] ?? 0);
            const s1 = jointNames.length ? (start.joints[jointNames[1]] ?? 0) : (start.pos?.[1] ?? 0);
            const phi = [1, s0, s1];
            const action = jointNames.length
                ? inferredActions.map(j => end.joints[j] ?? 0)
                : [end.pos[0], end.pos[1], end.pos[2]];
            const success = out ? Boolean(out.success) : diag.status === 'healthy';
            const reward = out && finite(out.reward) ? out.reward : (diag.score / 50);
            rawRows.push({ runId: run.runId, reality: run.reality, phi, action, success, reward, tags: success ? ['clean'] : diag.findings.map(f => f.category) });
        }
    }

    if (!rawRows.length) throw Error('fineTuneFromRuns: none of the provided runs contained trainable policy or trajectory data');

    // Determine policy base
    const policy0 = basePolicy
        ? structuredClone(basePolicy)
        : (inferredActions.join(',') === CUBE_PICK.actions.join(',')
            ? startPolicy(CUBE_PICK)
            : {
                task: modelId,
                kind: 'state',
                features: inferredFeatures,
                actions: inferredActions,
                bounds: inferredActions.map(() => [-Math.PI, Math.PI]),
                W: inferredActions.map(() => inferredFeatures.map(() => 0)),
                sigma: inferredActions.map(() => 0.15),
            });

    // Deterministic train / held-out split
    const holdoutCount = rawRows.length >= 4 ? Math.max(1, Math.round(rawRows.length * holdoutFraction)) : 0;
    const trainRows = holdoutCount ? rawRows.slice(0, rawRows.length - holdoutCount) : rawRows;
    const valRows = holdoutCount ? rawRows.slice(rawRows.length - holdoutCount) : [];

    // Weight successful demos (and optional negative contrastive weights for failures)
    const eligible = finite(minReward) ? trainRows.filter(r => r.reward >= minReward || contrastive) : trainRows;
    const rwrWeights = weightsOf(eligible, beta);
    const weighted = eligible.map((r, i) => {
        let w = rwrWeights[i];
        if (!r.success) w = contrastive ? -Math.min(0.5, Math.max(0.05, w)) : w * 0.15;
        return { ...r, weight: round(w, 6) };
    });

    // Determine next checkpoint version in outDir/policies
    const policiesDir = path.join(path.resolve(outDir), 'policies');
    const datasetsDir = path.join(path.resolve(outDir), 'datasets');
    await mkdir(policiesDir, { recursive: true });
    await mkdir(datasetsDir, { recursive: true });

    const existing = (await readdir(policiesDir).catch(() => []))
        .map(f => new RegExp(`^${modelId.replace(/[^a-zA-Z0-9_-]/g, '_')}\\.v(\\d+)\\.policy\\.json$`).exec(f))
        .filter(Boolean)
        .map(m => Number(m[1]));
    const version = existing.length ? Math.max(...existing) + 1 : 1;
    const safeId = modelId.replace(/[^a-zA-Z0-9_-]/g, '_');

    // Run weighted ridge fine-tune
    const t0 = Date.now();
    const { W, sigma, trainMse } = weightedRidgePolicyUpdate({
        rows: weighted,
        basePolicy: policy0,
        ridge,
        contrastive,
        sigmaFloor: policy0.task === CUBE_PICK.id ? CUBE_PICK.floor : 0.002,
    });
    const nextPolicy = {
        ...policy0,
        version,
        modelId,
        trainedAt: now(),
        sourceRuns: rawRows.map(r => r.runId),
        W,
        sigma,
    };

    // Evaluate before vs after on held-out split (successful held-out demos measure imitation accuracy)
    const evalRows = valRows.filter(r => r.success);
    const mseOf = (pol, set) => {
        if (!set.length) return null;
        let sum = 0, n = 0;
        for (const r of set) {
            for (let k = 0; k < pol.W.length; k++) {
                const pred = pol.W[k].reduce((s, wv, i) => s + wv * r.phi[i], 0);
                sum += (r.action[k] - pred) ** 2;
                n++;
            }
        }
        return n ? round(sum / n, 6) : null;
    };
    const beforeHeldOutMse = mseOf(policy0, evalRows.length ? evalRows : valRows);
    const afterHeldOutMse = mseOf(nextPolicy, evalRows.length ? evalRows : valRows);
    const customEval = typeof evalFn === 'function' ? await evalFn(nextPolicy, policy0) : null;
    const pairedInput = typeof pairedEvalFn === 'function' ? await pairedEvalFn(nextPolicy, policy0) : pairedEval;
    const pairedVerification = pairedInput
        ? verifyPairedRollouts({ ...pairedInput, qcOptions: { ...qcOptions, ...(pairedInput.qcOptions ?? {}) } })
        : null;
    const promoted = pairedVerification ? pairedVerification.promoted : true;
    const elapsedS = round((Date.now() - t0) / 1000, 4);

    // Write dataset manifest, corpus.jsonl, metrics report, and (when promoted) policy checkpoint
    const corpusPath = path.join(datasetsDir, `${safeId}.v${version}.corpus.jsonl`);
    const manifestPath = path.join(datasetsDir, `${safeId}.v${version}.manifest.json`);
    const checkpointPath = promoted ? path.join(policiesDir, `${safeId}.v${version}.policy.json`) : null;
    const metricsPath = path.join(policiesDir, `${safeId}.v${version}.metrics.json`);

    await writeFile(corpusPath, weighted.map(r => JSON.stringify({ run: r.runId, reality: r.reality, phi: r.phi, action: r.action, weight: r.weight, success: r.success, reward: r.reward })).join('\n') + '\n');
    const manifest = {
        modelId,
        version,
        createdAt: now(),
        totalRuns: rawRows.length,
        trainRuns: trainRows.length,
        heldOutRuns: valRows.length,
        successRuns: rawRows.filter(r => r.success).length,
        contrastive,
        corpusFile: path.relative(path.resolve(outDir), corpusPath),
        runs: rawRows.map(r => ({ runId: r.runId, reality: r.reality, success: r.success, reward: r.reward })),
    };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    if (checkpointPath) {
        await writeFile(checkpointPath, JSON.stringify(nextPolicy, null, 2) + '\n');
    }

    const metrics = {
        modelId,
        version,
        elapsedS,
        totalRuns: rawRows.length,
        trainRuns: trainRows.length,
        heldOutRuns: valRows.length,
        successRuns: rawRows.filter(r => r.success).length,
        trainMse,
        beforeHeldOutMse,
        afterHeldOutMse,
        improved: pairedVerification
            ? pairedVerification.promoted
            : (beforeHeldOutMse !== null && afterHeldOutMse !== null ? afterHeldOutMse < beforeHeldOutMse : true),
        promoted,
        ...(pairedVerification ? { pairedVerification } : {}),
        ...(customEval ? { evaluation: customEval } : {}),
        checkpointPath,
        manifestPath,
        corpusPath,
    };
    await writeFile(metricsPath, JSON.stringify(metrics, null, 2) + '\n');

    return { policy: nextPolicy, metrics, manifest, promoted, ...(pairedVerification ? { pairedVerification } : {}), checkpointPath, metricsPath, manifestPath, corpusPath };
}

/**
 * Capability 4: File-backed Robot Skill Library store.
 * Stores versioned `<id>.v<n>.skill.json` files and an `index.json` catalog in `skillsDir`.
 */
export function createRobotSkillStore(skillsDir) {
    const dir = path.resolve(skillsDir);

    async function loadAll() {
        if (!existsSync(dir)) return [];
        const entries = await readdir(dir);
        const skills = [];
        for (const f of entries) {
            if (!f.endsWith('.skill.json')) continue;
            try {
                skills.push(validateRobotSkill(JSON.parse(await readFile(path.join(dir, f), 'utf8'))));
            } catch { /* ignore non-skill files */ }
        }
        return skills;
    }

    async function save(skill) {
        const valid = validateRobotSkill(skill);
        await mkdir(dir, { recursive: true });
        const file = path.join(dir, `${valid.id}.v${valid.version}.skill.json`);
        await writeFile(file, JSON.stringify(valid, null, 2) + '\n');
        const all = await loadAll();
        const latest = searchRobotSkills(all, { allVersions: false, limit: 1000 });
        await writeFile(path.join(dir, 'index.json'), JSON.stringify({
            updatedAt: new Date().toISOString(),
            count: latest.length,
            totalVersions: all.length,
            skills: latest.map(s => ({ id: s.id, name: s.name, version: s.version, executionKind: s.execution.kind, compatibleRobots: s.compatibleRobots, passRate: s.metrics.passRate, tags: s.tags })),
        }, null, 2) + '\n');
        return { skill: valid, file };
    }

    return {
        dir,
        list: async (filters = {}) => searchRobotSkills(await loadAll(), filters),
        get: async (skillId, version = null) => resolveRobotSkill(await loadAll(), skillId, version),
        async promote({
            id = null,
            name,
            description = '',
            runDirs = [],
            waypoints = null,
            policyRef = null,
            policyKind = 'state',
            task = null,
            compatibleRobots = ['so-101'],
            preconditions = {},
            parameters = [],
            tags = [],
            promotedBy = 'operator',
            robotId = null,
            pairedEval = null,
            qcOptions = {},
        }) {
            const pairedVerification = pairedEval
                ? verifyPairedRollouts({ ...pairedEval, qcOptions: { ...qcOptions, ...(pairedEval.qcOptions ?? {}) } })
                : null;
            if (pairedVerification && !pairedVerification.promoted) {
                return { promoted: false, skill: null, file: null, pairedVerification };
            }
            const loadedRuns = [];
            let bestTraj = null, bestScore = -Infinity;
            for (const rd of runDirs) {
                const run = await readRobotRunData(rd, { robotId });
                const traj = extractRobotTrajectories({ fields: run.fields, frames: run.frames, states: run.states, commands: run.commands, robotId });
                const out = run.outcomes[0]?.data ?? null;
                const diag = diagnoseRobotRun({ runId: run.runId, fields: run.fields, frames: run.frames, records: run.records, commands: run.commands, robotId });
                const success = out ? Boolean(out.success) : diag.status === 'healthy';
                const score = out && finite(out.reward) ? out.reward : diag.score;
                loadedRuns.push({ runId: run.runId, success, durationS: traj.stats.durationS });
                if (success && traj.samples.length && score > bestScore) {
                    bestScore = score;
                    bestTraj = traj;
                } else if (!bestTraj && traj.samples.length) {
                    bestTraj = traj;
                }
            }
            const existing = id ? resolveRobotSkill(await loadAll(), id) : null;
            const promoted = promoteRunToSkill({
                id,
                name,
                description,
                runs: loadedRuns,
                trajectory: bestTraj,
                waypoints,
                policyRef,
                policyKind,
                task,
                compatibleRobots,
                preconditions,
                parameters,
                tags,
                promotedBy,
            });
            const finalSkill = existing
                ? bumpSkillVersion(existing, {
                    name: promoted.name,
                    description: promoted.description || existing.description,
                    compatibleRobots: promoted.compatibleRobots,
                    preconditions: promoted.preconditions,
                    parameters: promoted.parameters.length ? promoted.parameters : existing.parameters,
                    execution: promoted.execution,
                    metrics: promoted.metrics,
                    tags: [...new Set([...existing.tags, ...promoted.tags])],
                    provenance: promoted.provenance,
                })
                : promoted;
            const saved = await save(finalSkill);
            return { ...saved, promoted: true, ...(pairedVerification ? { pairedVerification } : {}) };
        },
        async compose({ id = null, name, description = '', steps, compatibleRobots = null, tags = [], promotedBy = 'operator' }) {
            const all = await loadAll();
            const composed = composeRobotSkills({ id, name, description, steps, library: all, compatibleRobots, tags, promotedBy });
            const existing = resolveRobotSkill(all, composed.id);
            const finalSkill = existing ? bumpSkillVersion(existing, composed) : composed;
            return save(finalSkill);
        },
        async replay({ skillId, version = null, args = {}, timeScale = 1, offsetM = [0, 0, 0], sampleEvery = null }) {
            const all = await loadAll();
            const skill = resolveRobotSkill(all, skillId, version);
            if (!skill) throw Error(`robot skill ${skillId}${version ? ` v${version}` : ''} not found in ${dir}`);
            return replayRobotSkill(skill, { args, library: all, timeScale, offsetM, sampleEvery });
        },
    };
}

/**
 * Capability 5: Automatically diagnose a recorded physical or digital-twin run directory.
 */
export async function diagnoseRunDir({
    runDir,
    twinRunDir = null,
    robotId = null,
    limits = {},
    jointLimits = {},
    torqueLimits = {},
    benchTopM = null,
    cubeMassKg = 0.03,
    payloadBody = 'cube',
    writeReport = false,
} = {}) {
    const run = await readRobotRunData(runDir, { robotId });
    let twinCompare = null;
    if (twinRunDir) {
        const twinRun = await readRobotRunData(twinRunDir, { robotId });
        const realTraj = extractRobotTrajectories({ fields: run.fields, frames: run.frames, states: run.states, commands: run.commands, robotId });
        const twinTraj = extractRobotTrajectories({ fields: twinRun.fields, frames: twinRun.frames, states: twinRun.states, commands: twinRun.commands, robotId: realTraj.robotId });
        twinCompare = compareTwinAndRealTrajectories({ twin: twinTraj, real: realTraj });
    }
    const report = diagnoseRobotRun({
        runId: run.runId,
        robotId,
        fields: run.fields,
        frames: run.frames,
        records: run.records,
        commands: run.commands,
        twinCompare,
        limits,
        jointLimits,
        torqueLimits,
        benchTopM,
        cubeMassKg,
        payloadBody,
    });
    if (writeReport) {
        await writeFile(path.join(run.runDir, 'diagnosis.json'), JSON.stringify(report, null, 2) + '\n');
    }
    return { ...report, reality: run.reality, twinComparison: twinCompare };
}

export const ROBOT_OPS_USAGE = `commandagi robot drivers
commandagi robot trajectory <runDir> [--robot ID] [--color velocity|error] [--compare <twinRunDir>] [--camera JSON]
commandagi robot finetune --runs <dir|r1,r2,...> [--out DIR] [--name MODEL_ID] [--contrastive] [--holdout 0.2]
commandagi robot skill promote --name NAME [--id SLUG] [--runs r1,r2] [--policy REF] [--robots a,b] [--dir DIR] [--tags a,b]
commandagi robot skill list [--dir DIR] [--query Q] [--robot R] [--tag T] [--min-pass-rate 0.8]
commandagi robot skill compose --name NAME --steps s1,s2 [--dir DIR] [--robots a,b]
commandagi robot skill replay <skillId> [--version N] [--dir DIR] [--args JSON] [--time-scale 1]
commandagi robot diagnose <runDir> [--twin <twinRunDir>] [--robot ID] [--bench-top M] [--write]`;

/** CLI entry for `commandagi robot drivers|trajectory|finetune|skill|diagnose`. */
export async function robotOpsCli(argv, { write = o => process.stdout.write(JSON.stringify(o, null, 2) + '\n'), cwd = process.cwd() } = {}) {
    const [verb, ...rest] = argv;
    const flagVal = (arr, name, def = null) => {
        const i = arr.indexOf(name);
        return i >= 0 && arr[i + 1] !== undefined ? arr[i + 1] : def;
    };
    const hasFlag = (arr, name) => arr.includes(name);

    if (verb === 'drivers') {
        const out = { drivers: SUPPORTED_ROBOT_DRIVERS };
        write(out);
        return out;
    }

    if (verb === 'trajectory') {
        const runDir = rest[0] && !rest[0].startsWith('--') ? path.resolve(cwd, rest[0]) : null;
        if (!runDir) throw Error(ROBOT_OPS_USAGE);
        const compare = flagVal(rest, '--compare');
        const camJson = flagVal(rest, '--camera');
        const out = await inspectRunTrajectory({
            runDir,
            compareRunDir: compare ? path.resolve(cwd, compare) : null,
            robotId: flagVal(rest, '--robot'),
            colorMode: flagVal(rest, '--color', 'velocity'),
            camera: camJson ? JSON.parse(camJson) : null,
        });
        write(out);
        return out;
    }

    if (verb === 'finetune') {
        const runsArg = flagVal(rest, '--runs');
        if (!runsArg) throw Error(ROBOT_OPS_USAGE);
        const parts = runsArg.split(',').map(s => path.resolve(cwd, s.trim())).filter(Boolean);
        const isRunsParent = parts.length === 1 && !existsSync(path.join(parts[0], 'run.json'));
        const outDir = path.resolve(cwd, flagVal(rest, '--out', '.'));
        const out = await fineTuneFromRuns({
            ...(isRunsParent ? { runsDir: parts[0] } : { runDirs: parts }),
            outDir,
            modelId: flagVal(rest, '--name', 'robot-policy'),
            contrastive: hasFlag(rest, '--contrastive'),
            holdoutFraction: Number(flagVal(rest, '--holdout', '0.2')),
        });
        write(out.metrics);
        return out;
    }

    if (verb === 'skill') {
        const [action, ...sRest] = rest;
        const skillsDir = path.resolve(cwd, flagVal(sRest, '--dir', path.join(cwd, 'skills', 'robot')));
        const store = createRobotSkillStore(skillsDir);
        if (action === 'promote') {
            const name = flagVal(sRest, '--name');
            if (!name) throw Error(ROBOT_OPS_USAGE);
            const runsArg = flagVal(sRest, '--runs', '');
            const runDirs = runsArg ? runsArg.split(',').map(s => path.resolve(cwd, s.trim())).filter(Boolean) : [];
            const robots = flagVal(sRest, '--robots', 'so-101').split(',').map(s => s.trim()).filter(Boolean);
            const tags = flagVal(sRest, '--tags', '').split(',').map(s => s.trim()).filter(Boolean);
            const out = await store.promote({
                id: flagVal(sRest, '--id'),
                name,
                description: flagVal(sRest, '--description', ''),
                runDirs,
                policyRef: flagVal(sRest, '--policy'),
                compatibleRobots: robots,
                tags,
            });
            write(out);
            return out;
        }
        if (action === 'list' || action === 'search') {
            const minRate = flagVal(sRest, '--min-pass-rate');
            const out = await store.list({
                query: flagVal(sRest, '--query'),
                robot: flagVal(sRest, '--robot'),
                tag: flagVal(sRest, '--tag'),
                minPassRate: minRate !== null ? Number(minRate) : null,
            });
            write({ dir: skillsDir, count: out.length, skills: out });
            return out;
        }
        if (action === 'compose') {
            const name = flagVal(sRest, '--name');
            const stepsArg = flagVal(sRest, '--steps');
            if (!name || !stepsArg) throw Error(ROBOT_OPS_USAGE);
            const steps = stepsArg.split(',').map(s => ({ skillId: s.trim() })).filter(s => s.skillId);
            const robotsArg = flagVal(sRest, '--robots');
            const out = await store.compose({
                id: flagVal(sRest, '--id'),
                name,
                description: flagVal(sRest, '--description', ''),
                steps,
                compatibleRobots: robotsArg ? robotsArg.split(',').map(s => s.trim()).filter(Boolean) : null,
            });
            write(out);
            return out;
        }
        if (action === 'replay') {
            const skillId = sRest[0] && !sRest[0].startsWith('--') ? sRest[0] : null;
            if (!skillId) throw Error(ROBOT_OPS_USAGE);
            const vArg = flagVal(sRest, '--version');
            const argsJson = flagVal(sRest, '--args');
            const out = await store.replay({
                skillId,
                version: vArg ? Number(vArg) : null,
                args: argsJson ? JSON.parse(argsJson) : {},
                timeScale: Number(flagVal(sRest, '--time-scale', '1')),
            });
            write(out);
            return out;
        }
        throw Error(ROBOT_OPS_USAGE);
    }

    if (verb === 'diagnose') {
        const runDir = rest[0] && !rest[0].startsWith('--') ? path.resolve(cwd, rest[0]) : null;
        if (!runDir) throw Error(ROBOT_OPS_USAGE);
        const twin = flagVal(rest, '--twin');
        const bench = flagVal(rest, '--bench-top');
        const out = await diagnoseRunDir({
            runDir,
            twinRunDir: twin ? path.resolve(cwd, twin) : null,
            robotId: flagVal(rest, '--robot'),
            benchTopM: bench !== null ? Number(bench) : null,
            writeReport: hasFlag(rest, '--write'),
        });
        write(out);
        return out;
    }

    throw Error(ROBOT_OPS_USAGE);
}

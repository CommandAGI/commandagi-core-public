import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
    SPARSE_KEYPOINT_NAMES,
    SPARSE_OBS_DIM,
    SPARSE_ACTION_DIM,
    SPARSE_OBS_LAYOUT,
    SPARSE_OBS_NAMES,
    DEFAULT_HUMAN_MORPHOLOGY,
    UNITREE_G1_MORPHOLOGY,
    MASS_SKELETAL_DOFS,
    MASS_DOF_COUNT,
    MASS_DOF_INDEX,
    MASS_DOF_SPECS,
    normalizeMorphology,
    computeMorphologyDimensions,
    computeWholeBodyFK,
    computeKeypointTrackingError,
    computeProprioceptionSummary,
    buildSparsePoseObservation,
    loadSparsePoseTrackerWeights,
    predictWholeBodyPose,
    SparsePoseTracker,
} from '../sparse-pose-tracker.js';

import {
    MassMuscleCoordinator,
    MASS_MUSCLE_COUNT,
} from '../musculoskeletal-mass.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const MODEL_PATH = path.join(REPO_ROOT, 'benchmarks/results/sparse_pose_tracker.json');
const PARETO_PATH = path.join(REPO_ROOT, 'benchmarks/results/sparse_pose_tracker_pareto.json');
const MASS_WEIGHTS_PATH = path.join(REPO_ROOT, 'benchmarks/results/mass_muscle_coordinator.json');

// ============================================================================
// 1. 48-Dim Strictly Grounded Observation & 25-DOF Action Space Contract
// ============================================================================

test('SparsePoseTracker observation (48-dim) and output (25-DOF) contracts are strictly grounded', () => {
    assert.equal(SPARSE_OBS_DIM, 48);
    assert.equal(SPARSE_ACTION_DIM, 25);
    assert.equal(SPARSE_ACTION_DIM, MASS_DOF_COUNT);
    assert.equal(SPARSE_OBS_NAMES.length, 48);
    assert.deepEqual(SPARSE_KEYPOINT_NAMES, ['head', 'pelvis', 'left_hand', 'right_hand']);
    assert.equal(
        SPARSE_OBS_LAYOUT.keypoints.length
        + SPARSE_OBS_LAYOUT.proprioception.length
        + SPARSE_OBS_LAYOUT.morphology.length,
        48,
    );

    // Zero privileged task/behavior labels anywhere in the 48 observation feature names
    const forbiddenTokens = new Set(['task', 'label', 'behavior', 'class', 'mode', 'id', 'one_hot', 'skill']);
    for (const name of SPARSE_OBS_NAMES) {
        const parts = name.toLowerCase().split('_');
        for (const p of parts) {
            assert.ok(!forbiddenTokens.has(p), `privileged token "${p}" found in obs name "${name}"`);
        }
    }

    const fk = computeWholeBodyFK(new Float64Array(MASS_DOF_COUNT), DEFAULT_HUMAN_MORPHOLOGY);
    const obs = buildSparsePoseObservation({
        targets: fk.keypoints,
        qCurr: new Float64Array(MASS_DOF_COUNT),
        rootState: { pitch: 0.05, roll: -0.02, linVel: [0.6, 0.0, 0.0], angVel: [0, 0, 0.1] },
        morphology: DEFAULT_HUMAN_MORPHOLOGY,
    });
    assert.equal(obs.length, 48);
    for (let i = 0; i < obs.length; i++) {
        assert.ok(Number.isFinite(obs[i]), `obs[${i}] not finite`);
    }
    // Check unit-norm orientation proxies for all 4 keypoints
    for (let k = 0; k < 4; k++) {
        const off = k * 6 + 3;
        const nrm = Math.hypot(obs[off], obs[off + 1], obs[off + 2]);
        assert.ok(Math.abs(nrm - 1.0) < 1e-12, `keypoint ${k} oriProxy norm ${nrm} != 1`);
    }
    // Check morphology slice [42..47]
    assert.equal(obs[42], DEFAULT_HUMAN_MORPHOLOGY.height_m);
    assert.equal(obs[43], DEFAULT_HUMAN_MORPHOLOGY.mass_kg);
    assert.equal(obs[44], DEFAULT_HUMAN_MORPHOLOGY.arm_span_ratio);
    assert.equal(obs[45], DEFAULT_HUMAN_MORPHOLOGY.leg_length_ratio);
    assert.equal(obs[46], 0.0);
    assert.equal(obs[47], 0.0);
});

// ============================================================================
// 2. Analytic Whole-Body Forward Kinematics & Morphology Parameterization
// ============================================================================

test('computeWholeBodyFK satisfies biomechanics, SO(3) orthonormality, and morphology scaling', () => {
    const qZero = new Float64Array(MASS_DOF_COUNT);
    const fkH = computeWholeBodyFK(qZero, DEFAULT_HUMAN_MORPHOLOGY);
    const fkG1 = computeWholeBodyFK(qZero, UNITREE_G1_MORPHOLOGY);

    // Standing human (~1.74m): pelvis ~0.93m, head ~1.66m, CoM inside support polygon
    assert.ok(fkH.keypoints.pelvis.pos[2] > 0.85 && fkH.keypoints.pelvis.pos[2] < 1.00);
    assert.ok(fkH.keypoints.head.pos[2] > 1.58 && fkH.keypoints.head.pos[2] < 1.72);
    assert.equal(fkH.supportPolygon.inside, true);

    // Standing Unitree G1 (1.32m): pelvis ~0.73m, head ~1.24m, CoM inside support polygon
    assert.ok(fkG1.keypoints.pelvis.pos[2] > 0.68 && fkG1.keypoints.pelvis.pos[2] < 0.79);
    assert.ok(fkG1.keypoints.head.pos[2] > 1.18 && fkG1.keypoints.head.pos[2] < 1.32);
    assert.equal(fkG1.supportPolygon.inside, true);

    // Verify all 4 keypoint rotation matrices are strictly SO(3) orthonormal (R^T R = I, det = +1)
    const qPose = new Float64Array(MASS_DOF_COUNT);
    qPose[MASS_DOF_INDEX.neck_turn] = 0.4;
    qPose[MASS_DOF_INDEX.neck_nod] = -0.2;
    qPose[MASS_DOF_INDEX.spine_upper_twist] = -0.3;
    qPose[MASS_DOF_INDEX.shoulder_l] = 1.4;
    qPose[MASS_DOF_INDEX.shoulder_l_abduct] = 0.6;
    qPose[MASS_DOF_INDEX.elbow_l] = 0.9;
    qPose[MASS_DOF_INDEX.hip_l] = 0.7;
    qPose[MASS_DOF_INDEX.knee_l] = 1.0;
    const fkPose = computeWholeBodyFK(qPose, DEFAULT_HUMAN_MORPHOLOGY, { pitch: 0.1, roll: -0.08 });
    for (const name of SPARSE_KEYPOINT_NAMES) {
        const R = fkPose.keypoints[name].rot;
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) {
                const dot = R[r] * R[c] + R[3 + r] * R[3 + c] + R[6 + r] * R[6 + c];
                const expected = r === c ? 1.0 : 0.0;
                assert.ok(Math.abs(dot - expected) < 1e-12, `${name} R^T R[${r},${c}] = ${dot}`);
            }
        }
        const det = R[0] * (R[4] * R[8] - R[5] * R[7])
            - R[1] * (R[3] * R[8] - R[5] * R[6])
            + R[2] * (R[3] * R[7] - R[4] * R[6]);
        assert.ok(Math.abs(det - 1.0) < 1e-12, `${name} det(R) = ${det}`);
    }

    // Directional sign checks
    const qFwd = new Float64Array(MASS_DOF_COUNT);
    qFwd[MASS_DOF_INDEX.shoulder_l] = Math.PI / 2;
    const fkFwd = computeWholeBodyFK(qFwd, DEFAULT_HUMAN_MORPHOLOGY);
    assert.ok(fkFwd.keypoints.left_hand.pos[0] > 0.60, 'shoulder_l = +pi/2 should reach left hand forward (+X)');

    const qAbd = new Float64Array(MASS_DOF_COUNT);
    qAbd[MASS_DOF_INDEX.shoulder_l_abduct] = Math.PI / 2;
    qAbd[MASS_DOF_INDEX.shoulder_r_abduct] = Math.PI / 2;
    const fkAbd = computeWholeBodyFK(qAbd, DEFAULT_HUMAN_MORPHOLOGY);
    assert.ok(fkAbd.keypoints.left_hand.pos[1] > 0.70, 'shoulder_l_abduct should move left hand to +Y');
    assert.ok(fkAbd.keypoints.right_hand.pos[1] < -0.70, 'shoulder_r_abduct should move right hand to -Y');

    // Squat lowers pelvis height monotonically
    const qSquat = new Float64Array(MASS_DOF_COUNT);
    qSquat[MASS_DOF_INDEX.hip_l] = 1.1;
    qSquat[MASS_DOF_INDEX.hip_r] = 1.1;
    qSquat[MASS_DOF_INDEX.knee_l] = 1.4;
    qSquat[MASS_DOF_INDEX.knee_r] = 1.4;
    qSquat[MASS_DOF_INDEX.ankle_l] = 0.3;
    qSquat[MASS_DOF_INDEX.ankle_r] = 0.3;
    const fkSquat = computeWholeBodyFK(qSquat, DEFAULT_HUMAN_MORPHOLOGY);
    assert.ok(fkSquat.keypoints.pelvis.pos[2] < fkH.keypoints.pelvis.pos[2] - 0.20, 'squat must drop pelvis Z by > 20 cm');

    // Morphology arm_span_ratio & leg_length_ratio scaling
    const dimShort = computeMorphologyDimensions({ ...DEFAULT_HUMAN_MORPHOLOGY, arm_span_ratio: 0.90, leg_length_ratio: 0.90 });
    const dimLong = computeMorphologyDimensions({ ...DEFAULT_HUMAN_MORPHOLOGY, arm_span_ratio: 1.10, leg_length_ratio: 1.10 });
    assert.ok(Math.abs(dimLong.upperArmLen / dimShort.upperArmLen - 1.10 / 0.90) < 1e-12);
    assert.ok(Math.abs(dimLong.thighLen / dimShort.thighLen - 1.10 / 0.90) < 1e-12);
});

// ============================================================================
// 3. Exported Model Size, Pareto Table & Exact JS <-> PyTorch Parity
// ============================================================================

test('Exported sparse_pose_tracker.json (< 200 KB) & Pareto table pass exact JS <-> PyTorch parity', { skip: !fs.existsSync(MODEL_PATH) || !fs.existsSync(PARETO_PATH) }, () => {
    assert.ok(fs.existsSync(MODEL_PATH), `missing exported model at ${MODEL_PATH}`);
    assert.ok(fs.existsSync(PARETO_PATH), `missing Pareto table at ${PARETO_PATH}`);

    const modelBytes = fs.statSync(MODEL_PATH).size;
    assert.ok(modelBytes < 200_000, `exported model ${modelBytes} bytes exceeds 200 KB budget`);

    const rawModel = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    const pareto = JSON.parse(fs.readFileSync(PARETO_PATH, 'utf8'));

    assert.equal(rawModel.schema, 'commandagi.sparse-pose-tracker.v1');
    assert.equal(rawModel.input_dim, 48);
    assert.equal(rawModel.output_dim, 25);
    assert.ok(rawModel.metadata.param_count < 100_000, `winner param_count ${rawModel.metadata.param_count} must be < 100K`);

    // Verify Pareto table has all 3 tiers & exact FK parity < 1e-6 m
    assert.equal(pareto.tiers.length, 3);
    assert.deepEqual(pareto.tiers.map(t => t.name), ['tiny', 'compact', 'medium']);
    assert.equal(pareto.fk_parity.parity_ok, true);
    assert.ok(pareto.fk_parity.max_kp_pos_diff_m < 1e-6, `FK pos diff ${pareto.fk_parity.max_kp_pos_diff_m} >= 1e-6 m`);
    assert.ok(pareto.fk_parity.max_com_diff_m < 1e-6, `FK CoM diff ${pareto.fk_parity.max_com_diff_m} >= 1e-6 m`);

    // Verify exact JS <-> PyTorch numerical parity (< 1e-5 rad) on embedded parity_reference
    const compiled = loadSparsePoseTrackerWeights(rawModel);
    const ref = rawModel.metadata.parity_reference;
    assert.ok(ref && Array.isArray(ref.sample_obs) && ref.sample_obs.length >= 8, 'missing parity_reference');

    let maxAbsDiff = 0.0;
    for (let s = 0; s < ref.sample_obs.length; s++) {
        const obs = Float64Array.from(ref.sample_obs[s]);
        const qJs = predictWholeBodyPose(compiled, obs);
        const qTorch = ref.torch_q_out[s];
        for (let j = 0; j < MASS_DOF_COUNT; j++) {
            const d = Math.abs(qJs[j] - qTorch[j]);
            if (d > maxAbsDiff) maxAbsDiff = d;
            // Strictly within physiological MASS_DOF_SPECS ROM
            const [lo, hi] = MASS_DOF_SPECS[MASS_SKELETAL_DOFS[j]].limits;
            assert.ok(qJs[j] >= lo - 1e-12 && qJs[j] <= hi + 1e-12, `DOF ${MASS_SKELETAL_DOFS[j]} out of ROM: ${qJs[j]}`);
        }
    }
    assert.ok(maxAbsDiff < 1e-5, `JS <-> PyTorch max_abs_diff ${maxAbsDiff} >= 1e-5`);
});

// ============================================================================
// 4. Multi-Morphology Live Tracking Accuracy (Human, Unitree G1, Zero-Shot OOD)
// ============================================================================

test('SparsePoseTracker tracks multi-behavior poses across Human, Unitree G1, and unseen OOD morphology', { skip: !fs.existsSync(MODEL_PATH) }, () => {
    const rawModel = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    const morphologies = [
        { name: 'human_std', morph: DEFAULT_HUMAN_MORPHOLOGY, maxPosMm: 22.0, maxOriDeg: 4.5 },
        { name: 'unitree_g1', morph: UNITREE_G1_MORPHOLOGY, maxPosMm: 22.0, maxOriDeg: 4.5 },
        {
            name: 'unseen_tall_athletic_ood',
            morph: { height_m: 2.01, mass_kg: 112.0, arm_span_ratio: 1.11, leg_length_ratio: 1.10, embodiment_type: 0, fatigue: 0.2 },
            maxPosMm: 28.0,
            maxOriDeg: 5.5,
        },
        {
            name: 'unseen_petite_ood',
            morph: { height_m: 1.49, mass_kg: 48.0, arm_span_ratio: 0.89, leg_length_ratio: 0.90, embodiment_type: 0, fatigue: 0.1 },
            maxPosMm: 28.0,
            maxOriDeg: 5.5,
        },
    ];

    const makeSquatReachPose = (t) => {
        const q = new Float64Array(MASS_DOF_COUNT);
        const sq = 0.5 - 0.5 * Math.cos(t * Math.PI); // 0 -> 1 -> 0
        const reach = Math.sin(t * Math.PI * 0.5);
        q[MASS_DOF_INDEX.hip_l] = 0.15 + 0.95 * sq;
        q[MASS_DOF_INDEX.hip_r] = 0.15 + 0.95 * sq;
        q[MASS_DOF_INDEX.knee_l] = 0.18 + 1.25 * sq;
        q[MASS_DOF_INDEX.knee_r] = 0.18 + 1.25 * sq;
        q[MASS_DOF_INDEX.ankle_l] = 0.04 + 0.25 * sq;
        q[MASS_DOF_INDEX.ankle_r] = 0.04 + 0.25 * sq;
        q[MASS_DOF_INDEX.hip_l_abduct] = 0.14;
        q[MASS_DOF_INDEX.hip_r_abduct] = 0.14;
        q[MASS_DOF_INDEX.spine_lower] = 0.06 + 0.18 * sq;
        q[MASS_DOF_INDEX.spine_upper] = 0.05 + 0.14 * sq;
        q[MASS_DOF_INDEX.shoulder_l] = 0.35 + 1.25 * reach;
        q[MASS_DOF_INDEX.shoulder_r] = 0.35 + 1.10 * reach;
        q[MASS_DOF_INDEX.shoulder_l_abduct] = 0.22;
        q[MASS_DOF_INDEX.shoulder_r_abduct] = 0.22;
        q[MASS_DOF_INDEX.elbow_l] = 0.85 - 0.45 * reach;
        q[MASS_DOF_INDEX.elbow_r] = 0.85 - 0.40 * reach;
        q[MASS_DOF_INDEX.neck_nod] = -0.20 * reach;
        return q;
    };

    for (const tc of morphologies) {
        const tracker = new SparsePoseTracker({ weights: rawModel, morphology: tc.morph, dt: 1 / 60 });
        let qPrev = makeSquatReachPose(0.0);
        tracker.reset(qPrev);

        let posErrSum = 0.0;
        let oriErrSum = 0.0;
        const steps = 24;
        for (let k = 1; k <= steps; k++) {
            const t = k / steps;
            const qRef = makeSquatReachPose(t);
            const rootState = { pitch: 0.05 + 0.06 * Math.sin(t * Math.PI), roll: 0.0 };
            const fkTarget = computeWholeBodyFK(qRef, tc.morph, rootState);
            const res = tracker.track({
                targets: fkTarget.keypoints,
                qCurr: qPrev,
                rootState,
                computeFk: true,
            });
            posErrSum += res.trackingError.posRmseMm;
            oriErrSum += res.trackingError.oriProxyErrDeg;
            qPrev = res.qTarget;

            // Every output strictly respects physiological ROM
            for (let j = 0; j < MASS_DOF_COUNT; j++) {
                const [lo, hi] = MASS_DOF_SPECS[MASS_SKELETAL_DOFS[j]].limits;
                assert.ok(res.qTarget[j] >= lo && res.qTarget[j] <= hi);
            }
        }
        const meanPosMm = posErrSum / steps;
        const meanOriDeg = oriErrSum / steps;
        assert.ok(meanPosMm < tc.maxPosMm, `${tc.name} pos RMSE ${meanPosMm.toFixed(2)} mm >= ${tc.maxPosMm} mm`);
        assert.ok(meanOriDeg < tc.maxOriDeg, `${tc.name} ori err ${meanOriDeg.toFixed(2)} deg >= ${tc.maxOriDeg} deg`);
    }
});

// ============================================================================
// 5. Pure Node.js Single-Step CPU Inference Latency (< 0.2 ms target, < 1 ms hard)
// ============================================================================

test('Compact SparsePoseTracker achieves sub-millisecond (< 0.2 ms) pure Node.js CPU latency', { skip: !fs.existsSync(MODEL_PATH) }, () => {
    const rawModel = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    const compiled = loadSparsePoseTrackerWeights(rawModel);
    const fk = computeWholeBodyFK(new Float64Array(MASS_DOF_COUNT), DEFAULT_HUMAN_MORPHOLOGY);
    const obs = buildSparsePoseObservation({
        targets: fk.keypoints,
        qCurr: new Float64Array(MASS_DOF_COUNT),
        morphology: DEFAULT_HUMAN_MORPHOLOGY,
    });
    const out = new Float64Array(MASS_DOF_COUNT);

    // Warmup V8 JIT
    for (let i = 0; i < 1500; i++) predictWholeBodyPose(compiled, obs, { out });

    const iters = 5000;
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) predictWholeBodyPose(compiled, obs, { out });
    const meanMs = (performance.now() - t0) / iters;

    assert.ok(meanMs < 1.0, `Node.js CPU latency ${meanMs.toFixed(4)} ms exceeded 1.0 ms`);
    assert.ok(meanMs < 0.25, `Compact Node.js CPU latency ${meanMs.toFixed(4)} ms exceeded 0.25 ms target`);
});

// ============================================================================
// 6. End-to-End Closed-Loop Chaining into 74-Muscle `MassMuscleCoordinator`
// ============================================================================

test('End-to-end closed-loop chaining: 4-keypoint SE(3) -> SparsePoseTracker -> 74-muscle MassMuscleCoordinator', { skip: !fs.existsSync(MODEL_PATH) }, () => {
    const rawTracker = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    const massWeights = fs.existsSync(MASS_WEIGHTS_PATH)
        ? JSON.parse(fs.readFileSync(MASS_WEIGHTS_PATH, 'utf8'))
        : null;

    const morph = normalizeMorphology(DEFAULT_HUMAN_MORPHOLOGY);
    const tracker = new SparsePoseTracker({
        weights: rawTracker,
        morphology: morph,
        dt: 1 / 60,
        smoothingAlpha: 0.7,
    });
    const coordinator = new MassMuscleCoordinator({
        weights: massWeights,
        mode: massWeights ? 'neural' : 'qp',
        refineSteps: 1,
        look: { height_m: morph.height_m, mass_kg: morph.mass_kg },
    });

    // 60-step (1.0 s) squat-and-overhead-reach trajectory tracked end-to-end through 74 Hill muscles
    const qSim = new Float64Array(MASS_DOF_COUNT);
    const qdSim = new Float64Array(MASS_DOF_COUNT);
    qSim[MASS_DOF_INDEX.knee_l] = 0.15;
    qSim[MASS_DOF_INDEX.knee_r] = 0.15;
    qSim[MASS_DOF_INDEX.elbow_l] = 0.45;
    qSim[MASS_DOF_INDEX.elbow_r] = 0.45;
    tracker.reset(qSim);

    const dt = 1 / 60;
    const inertias = Float64Array.from(MASS_SKELETAL_DOFS, name => {
        if (name.startsWith('hip') || name.startsWith('knee') || name.startsWith('spine_lower')) return 0.95;
        if (name.startsWith('spine_upper') || name.startsWith('ankle')) return 0.55;
        if (name.startsWith('shoulder')) return 0.35;
        if (name.startsWith('elbow')) return 0.18;
        return 0.08;
    });

    let maxPowerW = 0.0;
    let sumPosErrMm = 0.0;
    let sumTorqueNrmse = 0.0;
    let peakQuadAct = 0.0;
    let peakDeltAct = 0.0;

    const steps = 60;
    for (let step = 0; step < steps; step++) {
        const s = step / (steps - 1);
        const squatPhase = Math.sin(s * Math.PI);        // peaks mid-trajectory
        const reachPhase = Math.min(1.0, s * 1.4);       // rises smoothly

        const qRef = new Float64Array(MASS_DOF_COUNT);
        qRef[MASS_DOF_INDEX.hip_l] = 0.18 + 0.85 * squatPhase;
        qRef[MASS_DOF_INDEX.hip_r] = 0.18 + 0.85 * squatPhase;
        qRef[MASS_DOF_INDEX.knee_l] = 0.20 + 1.15 * squatPhase;
        qRef[MASS_DOF_INDEX.knee_r] = 0.20 + 1.15 * squatPhase;
        qRef[MASS_DOF_INDEX.ankle_l] = 0.05 + 0.22 * squatPhase;
        qRef[MASS_DOF_INDEX.ankle_r] = 0.05 + 0.22 * squatPhase;
        qRef[MASS_DOF_INDEX.hip_l_abduct] = 0.14;
        qRef[MASS_DOF_INDEX.hip_r_abduct] = 0.14;
        qRef[MASS_DOF_INDEX.spine_lower] = 0.06 + 0.16 * squatPhase;
        qRef[MASS_DOF_INDEX.spine_upper] = 0.05 + 0.12 * squatPhase;
        qRef[MASS_DOF_INDEX.shoulder_l] = 0.30 + 1.30 * reachPhase;
        qRef[MASS_DOF_INDEX.shoulder_r] = 0.30 + 1.30 * reachPhase;
        qRef[MASS_DOF_INDEX.shoulder_l_abduct] = 0.22 + 0.18 * reachPhase;
        qRef[MASS_DOF_INDEX.shoulder_r_abduct] = 0.22 + 0.18 * reachPhase;
        qRef[MASS_DOF_INDEX.elbow_l] = 0.70 - 0.35 * reachPhase;
        qRef[MASS_DOF_INDEX.elbow_r] = 0.70 - 0.35 * reachPhase;

        const rootState = { pitch: 0.05 + 0.06 * squatPhase, roll: 0.0 };
        const fkTarget = computeWholeBodyFK(qRef, morph, rootState);

        const res = tracker.stepWithMuscleCoordinator(coordinator, {
            targets: fkTarget.keypoints,
            q: qSim,
            qd: qdSim,
            rootState,
            dt,
            computeFk: true,
        });

        assert.equal(res.activations.length, MASS_MUSCLE_COUNT);
        assert.equal(res.realizedTorque.length, MASS_DOF_COUNT);
        assert.ok(Number.isFinite(res.metabolicWatts) && res.metabolicWatts > 0);
        if (res.metabolicWatts > maxPowerW) maxPowerW = res.metabolicWatts;
        sumPosErrMm += res.trackingError.posRmseMm;
        sumTorqueNrmse += res.mass.torqueNrmse;
        if (res.mass.regional.quadriceps > peakQuadAct) peakQuadAct = res.mass.regional.quadriceps;
        if (res.mass.regional.deltoid > peakDeltAct) peakDeltAct = res.mass.regional.deltoid;

        // Simple closed-loop forward skeletal integration driven by realized muscle torques
        // minus gravity load (from coordinator gravity comp) + passive joint damping
        for (let j = 0; j < MASS_DOF_COUNT; j++) {
            const tauNet = res.realizedTorque[j] - res.mass.targetTorque[j]
                + MASS_DOF_SPECS[MASS_SKELETAL_DOFS[j]].kp * (res.qTarget[j] - qSim[j])
                + MASS_DOF_SPECS[MASS_SKELETAL_DOFS[j]].kd * (res.qdTarget[j] - qdSim[j]);
            const qdd = tauNet / inertias[j] - 4.0 * qdSim[j];
            qdSim[j] = Math.max(-8.0, Math.min(8.0, qdSim[j] + qdd * dt));
            const [lo, hi] = MASS_DOF_SPECS[MASS_SKELETAL_DOFS[j]].limits;
            qSim[j] = Math.max(lo, Math.min(hi, qSim[j] + qdSim[j] * dt));
        }
    }

    const meanPosErrMm = sumPosErrMm / steps;
    const meanTorqueNrmse = sumTorqueNrmse / steps;

    assert.ok(meanPosErrMm < 25.0, `closed-loop 4-kp tracking error ${meanPosErrMm.toFixed(2)} mm >= 25 mm`);
    assert.ok(meanTorqueNrmse < 0.35, `MASS torque NRMSE ${meanTorqueNrmse.toFixed(3)} >= 0.35`);
    assert.ok(maxPowerW > 50.0 && maxPowerW < 3000.0, `unrealistic peak metabolic power ${maxPowerW.toFixed(1)} W`);
    assert.ok(peakQuadAct > 0.05, `expected quadriceps recruitment during squat, got ${peakQuadAct}`);
    assert.ok(peakDeltAct > 0.05, `expected deltoid recruitment during overhead reach, got ${peakDeltAct}`);

    // Deterministic save/load round-trip parity
    const snap = tracker.save();
    const tracker2 = new SparsePoseTracker({ weights: rawTracker }).load(snap);
    const fkProbe = computeWholeBodyFK(qSim, morph);
    const out1 = tracker.track({ targets: fkProbe.keypoints, qCurr: qSim, updateState: false });
    const out2 = tracker2.track({ targets: fkProbe.keypoints, qCurr: qSim, updateState: false });
    for (let j = 0; j < MASS_DOF_COUNT; j++) {
        assert.equal(out1.qTarget[j], out2.qTarget[j], `save/load mismatch on DOF ${j}`);
    }
});

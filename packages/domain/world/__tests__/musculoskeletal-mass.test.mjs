import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    OPENSIM_MUSCULOTENDON_ATLAS,
    MASS_SKELETAL_DOFS,
    MASS_DOF_COUNT,
    MASS_DOF_INDEX,
    MASS_DOF_SPECS,
    MASS_MUSCLE_COUNT,
    MASS_MUSCLE_INDEX,
    MASS_ANATOMICAL_REGIONS,
    hillFiberForceLength,
    hillFiberPassiveForce,
    computeMuscleJacobianAndForces,
    computeRealizedTorques,
    computeMetabolicPower,
    computeGravityCompensationTorques,
    stepMuscleFatigue,
    stepActivationDynamics,
    solveMuscleActivationsQP,
    loadCoordinatorWeights,
    predictActivations,
    getRegionalMuscleActivations,
    MassMuscleCoordinator,
} from '../musculoskeletal-mass.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEIGHTS_PATH = path.resolve(__dirname, '../../../../../benchmarks/results/mass_muscle_coordinator.json');

// ============================================================================
// 1. OpenSim Musculotendon Atlas Anatomy, Biarticular Coupling & Physiology
// ============================================================================

test('OPENSIM_MUSCULOTENDON_ATLAS covers >= 64 bilateral anatomical muscles with biarticular coupling', () => {
    assert.ok(OPENSIM_MUSCULOTENDON_ATLAS.length >= 64, `expected >= 64 muscles, got ${OPENSIM_MUSCULOTENDON_ATLAS.length}`);
    assert.equal(OPENSIM_MUSCULOTENDON_ATLAS.length, MASS_MUSCLE_COUNT);
    assert.equal(MASS_SKELETAL_DOFS.length, MASS_DOF_COUNT);

    const requiredBases = [
        // Neck & Spine
        'sternocleidomastoid', 'splenius_capitis', 'erector_spinae',
        'rectus_abdominis', 'external_oblique', 'internal_oblique', 'quadratus_lumborum',
        // Shoulder Girdle & Arm
        'trapezius_upper', 'trapezius_mid', 'serratus_anterior',
        'pectoralis_major_clav', 'pectoralis_major_stern', 'latissimus_dorsi',
        'deltoid_ant', 'deltoid_mid', 'deltoid_post',
        'biceps_brachii', 'brachialis', 'triceps_long', 'triceps_lat',
        'wrist_flexors', 'wrist_extensors',
        // Hip, Knee & Ankle
        'iliopsoas', 'gluteus_maximus', 'gluteus_medius', 'adductor_magnus',
        'rectus_femoris', 'vastus_lateralis', 'vastus_medialis',
        'biceps_femoris_lh', 'semitendinosus',
        'gastrocnemius', 'soleus', 'tibialis_anterior', 'peroneus_longus',
    ];

    for (const base of requiredBases) {
        assert.ok(MASS_MUSCLE_INDEX[`${base}_l`] !== undefined, `missing left muscle ${base}_l`);
        assert.ok(MASS_MUSCLE_INDEX[`${base}_r`] !== undefined, `missing right muscle ${base}_r`);
    }

    // Positive physiological parameters across entire atlas
    for (const m of OPENSIM_MUSCULOTENDON_ATLAS) {
        assert.ok(m.fMaxN > 100 && Number.isFinite(m.fMaxN), `${m.name}: invalid fMaxN`);
        assert.ok(m.l0M > 0.03 && m.l0M < 0.4, `${m.name}: invalid l0M`);
        assert.ok(m.lsM > 0.02 && m.lsM < 0.6, `${m.name}: invalid lsM`);
        assert.ok(m.alpha0Rad >= 0 && m.alpha0Rad < 0.6, `${m.name}: invalid alpha0Rad`);
        assert.ok(m.massKg > 0 && Number.isFinite(m.massKg), `${m.name}: invalid massKg`);
        assert.ok(m.couplings.length >= 1, `${m.name}: must span >= 1 DOF`);
        assert.ok(MASS_ANATOMICAL_REGIONS.includes(m.region), `${m.name}: unknown region ${m.region}`);
    }

    // Explicit biarticular muscles span their exact paired anatomical joints with correct signs
    const rf = OPENSIM_MUSCULOTENDON_ATLAS[MASS_MUSCLE_INDEX.rectus_femoris_l];
    assert.equal(rf.biarticular, true);
    assert.ok(rf.momentArm('hip_l', 0.5) > 0, 'rectus_femoris must be hip flexor (+)');
    assert.ok(rf.momentArm('knee_l', 0.5) < 0, 'rectus_femoris must be knee extensor (-)');

    const bf = OPENSIM_MUSCULOTENDON_ATLAS[MASS_MUSCLE_INDEX.biceps_femoris_lh_l];
    assert.equal(bf.biarticular, true);
    assert.ok(bf.momentArm('hip_l', 0.5) < 0, 'biceps_femoris_lh must be hip extensor (-)');
    assert.ok(bf.momentArm('knee_l', 0.5) > 0, 'biceps_femoris_lh must be knee flexor (+)');

    const gas = OPENSIM_MUSCULOTENDON_ATLAS[MASS_MUSCLE_INDEX.gastrocnemius_l];
    assert.equal(gas.biarticular, true);
    assert.ok(gas.momentArm('knee_l', 0.5) > 0, 'gastrocnemius must be knee flexor (+)');
    assert.ok(gas.momentArm('ankle_l', 0.0) < 0, 'gastrocnemius must be ankle plantarflexor (-)');

    const bic = OPENSIM_MUSCULOTENDON_ATLAS[MASS_MUSCLE_INDEX.biceps_brachii_l];
    assert.equal(bic.biarticular, true);
    assert.ok(bic.momentArm('shoulder_l', 0.5) > 0, 'biceps_brachii must be shoulder flexor (+)');
    assert.ok(bic.momentArm('elbow_l', 1.0) > 0, 'biceps_brachii must be elbow flexor (+)');

    const tri = OPENSIM_MUSCULOTENDON_ATLAS[MASS_MUSCLE_INDEX.triceps_long_l];
    assert.equal(tri.biarticular, true);
    assert.ok(tri.momentArm('shoulder_l', 0.5) < 0, 'triceps_long must be shoulder extensor (-)');
    assert.ok(tri.momentArm('elbow_l', 1.0) < 0, 'triceps_long must be elbow extensor (-)');
});

// ============================================================================
// 2. Exact Hill-Type Curves, Virtual Work Jacobian, Fatigue & Metabolic Power
// ============================================================================

test('Hill force-length/velocity/passive curves, exact virtual work Jacobian, and fatigue attenuation', () => {
    // Active force-length bell curve peaks at lNorm = 1.0
    assert.equal(hillFiberForceLength(1.0), 1.0);
    assert.ok(hillFiberForceLength(0.65) < 1.0 && hillFiberForceLength(0.65) > 0.5);
    assert.ok(hillFiberForceLength(1.35) < 1.0 && hillFiberForceLength(1.35) > 0.5);
    assert.ok(Math.abs(hillFiberForceLength(0.75) - hillFiberForceLength(1.25)) < 1e-12);

    // Passive elastic curve zero below onset and strictly increasing under stretch
    assert.equal(hillFiberPassiveForce(0.8), 0.0);
    assert.equal(hillFiberPassiveForce(1.05), 0.0);
    assert.ok(hillFiberPassiveForce(1.3) > 0.0);
    assert.ok(hillFiberPassiveForce(1.6) > hillFiberPassiveForce(1.3));

    // Exact virtual work: -d(lMt_i)/dq_j === Jm[i, j] to < 1e-8 across all 74 muscles x 25 DOFs
    const q0 = new Float64Array(MASS_DOF_COUNT);
    for (let j = 0; j < MASS_DOF_COUNT; j++) {
        const [lo, hi] = MASS_DOF_SPECS[MASS_SKELETAL_DOFS[j]].limits;
        q0[j] = 0.35 * lo + 0.65 * hi;
    }
    const ms0 = computeMuscleJacobianAndForces(q0);
    const eps = 1e-6;
    let maxErr = 0;
    for (let j = 0; j < MASS_DOF_COUNT; j++) {
        const qp = new Float64Array(q0); qp[j] += eps;
        const qm = new Float64Array(q0); qm[j] -= eps;
        const msp = computeMuscleJacobianAndForces(qp);
        const msm = computeMuscleJacobianAndForces(qm);
        for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
            const numR = -(msp.lMt[i] - msm.lMt[i]) / (2 * eps);
            const err = Math.abs(numR - ms0.Jm[i * MASS_DOF_COUNT + j]);
            if (err > maxErr) maxErr = err;
        }
    }
    assert.ok(maxErr < 1e-8, `virtual work Jacobian mismatch: ${maxErr}`);

    // Force-velocity concentric vs eccentric on elbow flexion (biceps_brachii_l)
    const iBic = MASS_MUSCLE_INDEX.biceps_brachii_l;
    const msIso = computeMuscleJacobianAndForces({ elbow_l: 1.0 }, { elbow_l: 0.0 }, 0);
    const msConc = computeMuscleJacobianAndForces({ elbow_l: 1.0 }, { elbow_l: 3.0 }, 0);   // shortening biceps
    const msEcc = computeMuscleJacobianAndForces({ elbow_l: 1.0 }, { elbow_l: -3.0 }, 0);   // lengthening biceps
    assert.ok(msConc.fV[iBic] < msIso.fV[iBic], 'concentric shortening must reduce active force');
    assert.ok(msEcc.fV[iBic] > msIso.fV[iBic] && msEcc.fV[iBic] <= 1.3, 'eccentric lengthening must enhance force up to 1.3x');

    // Fatigue attenuation: F_act_max scales by (1 - 0.65 * f)
    const msFresh = computeMuscleJacobianAndForces({ knee_l: 1.0 }, null, 0.0);
    const msFatigued = computeMuscleJacobianAndForces({ knee_l: 1.0 }, null, 0.8);
    const iVast = MASS_MUSCLE_INDEX.vastus_lateralis_l;
    const ratio = msFatigued.fActMax[iVast] / msFresh.fActMax[iVast];
    assert.ok(Math.abs(ratio - (1 - 0.65 * 0.8)) < 1e-12, `expected 0.48 fatigue ratio, got ${ratio}`);

    // Fatigue accumulation above aCrit and aerobic recovery below aCrit
    const fat = new Float64Array(MASS_MUSCLE_COUNT);
    const highAct = new Float64Array(MASS_MUSCLE_COUNT).fill(0.8);
    const restAct = new Float64Array(MASS_MUSCLE_COUNT).fill(0.02);
    stepMuscleFatigue(fat, highAct, 5.0);
    const afterWork = fat[iVast];
    assert.ok(afterWork > 0.05, 'sustained high activation must accumulate fatigue');
    stepMuscleFatigue(fat, restAct, 5.0);
    assert.ok(fat[iVast] < afterWork, 'low activation must allow aerobic fatigue recovery');

    // Umberger metabolic power increases monotonically with activation
    const metRest = computeMetabolicPower(msFresh, restAct);
    const metWork = computeMetabolicPower(msFresh, highAct);
    assert.ok(metWork.totalWatts > metRest.totalWatts + 300, 'high activation must substantially elevate metabolic power');
});

// ============================================================================
// 3. Analytical QP Solver Across Diverse Poses, Biarticular Sharing & Fatigue
// ============================================================================

test('solveMuscleActivationsQP accurately reproduces whole-body torques with bounded activations & biarticular load sharing', () => {
    const scenarios = [
        {
            name: 'standing',
            q: { knee_l: 0.08, knee_r: 0.08, hip_l: 0.05, hip_r: 0.05 },
            extraTau: {},
            fatigue: 0.0,
        },
        {
            name: 'squat',
            q: { hip_l: 1.25, hip_r: 1.25, knee_l: 1.45, knee_r: 1.45, ankle_l: 0.35, ankle_r: 0.35, spine_lower: 0.25 },
            extraTau: {},
            fatigue: 0.0,
        },
        {
            name: 'overhead_reach',
            q: { shoulder_l: 1.85, shoulder_r: 1.85, shoulder_l_abduct: 0.65, shoulder_r_abduct: 0.65, elbow_l: 0.35, elbow_r: 0.35 },
            extraTau: { shoulder_l: 18, shoulder_r: 18, shoulder_l_abduct: 12, shoulder_r_abduct: 12 },
            fatigue: 0.0,
        },
        {
            name: 'fatigued_squat',
            q: { hip_l: 1.1, hip_r: 1.1, knee_l: 1.3, knee_r: 1.3, ankle_l: 0.3, ankle_r: 0.3, spine_lower: 0.2 },
            extraTau: {},
            fatigue: 0.55,
        },
    ];

    for (const sc of scenarios) {
        const tauStar = computeGravityCompensationTorques(sc.q);
        for (const [dof, val] of Object.entries(sc.extraTau)) {
            tauStar[MASS_DOF_INDEX[dof]] += val;
        }
        const ms = computeMuscleJacobianAndForces(sc.q, null, sc.fatigue);
        const qp = solveMuscleActivationsQP(ms, tauStar);

        assert.ok(qp.torqueNrmse < 0.025, `${sc.name}: QP NRMSE ${(qp.torqueNrmse * 100).toFixed(2)}% >= 2.5%`);
        for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
            assert.ok(qp.activations[i] >= 0 && qp.activations[i] <= 1, `${sc.name}: activation out of [0,1]`);
        }

        // Realized torque check via independent computeRealizedTorques
        const checkTau = computeRealizedTorques(ms, qp.activations);
        for (let j = 0; j < MASS_DOF_COUNT; j++) {
            assert.ok(Math.abs(checkTau[j] - qp.realizedTorque[j]) < 1e-9);
        }
    }

    // Co-contraction baseline elevates antagonist tone while preserving torque tracking
    const msStand = computeMuscleJacobianAndForces({ elbow_l: 1.0 });
    const tauCurl = new Float64Array(MASS_DOF_COUNT);
    tauCurl[MASS_DOF_INDEX.elbow_l] = 15.0;
    const qpNoCo = solveMuscleActivationsQP(msStand, tauCurl, { coContraction: 0.0 });
    const qpCo = solveMuscleActivationsQP(msStand, tauCurl, { coContraction: 0.12 });
    assert.ok(qpCo.activations[MASS_MUSCLE_INDEX.triceps_lat_l] >= 0.12 - 1e-9, 'co-contraction floor must hold');
    assert.ok(qpCo.activations[MASS_MUSCLE_INDEX.biceps_brachii_l] > qpNoCo.activations[MASS_MUSCLE_INDEX.biceps_brachii_l], 'agonist must compensate for antagonist co-contraction');
    assert.ok(qpCo.torqueNrmse < 0.02);

    // Biarticular coupling: simultaneous hip flexion (+) + knee extension (-) strongly recruits rectus_femoris
    const msBi = computeMuscleJacobianAndForces({ hip_l: 0.65, knee_l: 0.90 });
    const tauKick = new Float64Array(MASS_DOF_COUNT);
    tauKick[MASS_DOF_INDEX.hip_l] = 45.0;
    tauKick[MASS_DOF_INDEX.knee_l] = -55.0;
    const qpKick = solveMuscleActivationsQP(msBi, tauKick);
    assert.ok(qpKick.activations[MASS_MUSCLE_INDEX.rectus_femoris_l] > 0.25, 'biarticular rectus_femoris must be recruited for hip flexion + knee extension');
});

// ============================================================================
// 4. GB10-Trained `MassMuscleCoordinatorMLP` Parity, Accuracy & Latency
// ============================================================================

test('gb10-1 trained MassMuscleCoordinatorMLP weights (<250KB) match PyTorch (<1e-5), track torques accurately, and run in <0.1ms', { skip: !fs.existsSync(WEIGHTS_PATH) }, () => {
    assert.ok(fs.existsSync(WEIGHTS_PATH), `missing trained weights at ${WEIGHTS_PATH}`);
    const stat = fs.statSync(WEIGHTS_PATH);
    assert.ok(stat.size < 250 * 1024, `weights file ${stat.size} bytes exceeds 250 KB budget`);

    const raw = JSON.parse(fs.readFileSync(WEIGHTS_PATH, 'utf8'));
    assert.ok(raw.metadata.muscle_count >= 64);
    assert.ok(raw.metadata.train_samples >= 40000);
    assert.match(String(raw.metadata.device), /GB10/i, 'weights must be trained on NVIDIA GB10 GPU');
    assert.ok(raw.metadata.heldout_mlp.r2_raw > 0.97, `pure MLP R^2 ${raw.metadata.heldout_mlp.r2_raw} <= 0.97`);
    assert.ok(raw.metadata.heldout_mlp_refine1.r2_raw > 0.99, `refined MLP R^2 ${raw.metadata.heldout_mlp_refine1.r2_raw} <= 0.99`);
    assert.ok(raw.metadata.heldout_mlp_refine1.nrmse < 0.03, `refined MLP NRMSE ${raw.metadata.heldout_mlp_refine1.nrmse} >= 3%`);

    const model = loadCoordinatorWeights(raw);

    // Exact JS <-> PyTorch parity (< 1e-5 across all exported held-out parity vectors)
    assert.ok(Array.isArray(raw.metadata.parity_checks) && raw.metadata.parity_checks.length >= 4);
    let maxParityDiff = 0;
    for (const chk of raw.metadata.parity_checks) {
        const aJs = predictActivations(model, chk.tau_star, chk.q, chk.qd, chk.fatigue, { refineSteps: 0 });
        assert.equal(aJs.length, MASS_MUSCLE_COUNT);
        for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
            assert.ok(aJs[i] >= 0 && aJs[i] <= 1);
            const d = Math.abs(aJs[i] - chk.a_torch[i]);
            if (d > maxParityDiff) maxParityDiff = d;
        }
    }
    assert.ok(maxParityDiff < 1e-5, `JS <-> PyTorch parity diff ${maxParityDiff} >= 1e-5`);

    // Torque reproduction across standing, squatting, overhead reach & fatigued states
    const testCases = [
        { name: 'standing', q: { knee_l: 0.08, knee_r: 0.08, hip_l: 0.05, hip_r: 0.05 }, fatigue: 0.0 },
        { name: 'squat', q: { hip_l: 1.25, hip_r: 1.25, knee_l: 1.45, knee_r: 1.45, ankle_l: 0.35, ankle_r: 0.35, spine_lower: 0.25 }, fatigue: 0.0 },
        { name: 'overhead_reach', q: { shoulder_l: 1.85, shoulder_r: 1.85, shoulder_l_abduct: 0.6, shoulder_r_abduct: 0.6, elbow_l: 0.3, elbow_r: 0.3 }, fatigue: 0.0 },
        { name: 'fatigued_squat', q: { hip_l: 1.1, hip_r: 1.1, knee_l: 1.3, knee_r: 1.3, ankle_l: 0.3, ankle_r: 0.3, spine_lower: 0.2 }, fatigue: 0.55 },
    ];
    for (const tc of testCases) {
        const tauStar = computeGravityCompensationTorques(tc.q);
        const ms = computeMuscleJacobianAndForces(tc.q, null, tc.fatigue);
        const aPred = predictActivations(model, tauStar, tc.q, null, tc.fatigue, { muscleState: ms, refineSteps: 1 });
        const tauReal = computeRealizedTorques(ms, aPred);
        let err2 = 0, norm2 = 0;
        for (let j = 0; j < MASS_DOF_COUNT; j++) {
            err2 += (tauReal[j] - tauStar[j]) ** 2;
            norm2 += tauStar[j] ** 2;
        }
        const nrmse = Math.sqrt(err2 / Math.max(1e-6, norm2));
        assert.ok(nrmse < 0.04, `${tc.name}: neural NRMSE ${(nrmse * 100).toFixed(2)}% >= 4%`);
    }

    // Inference latency check (< 0.1 ms per step in Node after warmup)
    const p0 = raw.metadata.parity_checks[0];
    const ms0 = computeMuscleJacobianAndForces(p0.q, p0.qd, p0.fatigue);
    const outBuf = new Float64Array(MASS_MUSCLE_COUNT);
    for (let k = 0; k < 300; k++) {
        predictActivations(model, p0.tau_star, p0.q, p0.qd, p0.fatigue, { muscleState: ms0, refineSteps: 1, out: outBuf });
    }
    const iters = 2000;
    const t0 = performance.now();
    for (let k = 0; k < iters; k++) {
        predictActivations(model, p0.tau_star, p0.q, p0.qd, p0.fatigue, { muscleState: ms0, refineSteps: 1, out: outBuf });
    }
    const latencyMs = (performance.now() - t0) / iters;
    assert.ok(latencyMs < 0.1, `neural inference latency ${latencyMs.toFixed(4)} ms >= 0.1 ms`);
});

// ============================================================================
// 5. Activation Dynamics, Two-Level Target-Pose Control & Regional Muscle Map
// ============================================================================

test('excitation-activation dynamics (15ms rise / 50ms fall), Level-1 pose control, regional bulging/stiffening, and save/load', () => {
    // 1. Asymmetric activation dynamics: no instantaneous teleportation & rise faster than fall
    const aRise = new Float64Array(MASS_MUSCLE_COUNT).fill(0.0);
    const uOne = new Float64Array(MASS_MUSCLE_COUNT).fill(1.0);
    stepActivationDynamics(aRise, uOne, 0.015); // 1 time constant -> 1 - 1/e ≈ 0.6321
    assert.ok(aRise[0] > 0.60 && aRise[0] < 0.66, `expected ~0.632 after 15ms rise, got ${aRise[0]}`);
    assert.ok(aRise[0] < 1.0, 'muscles must not teleport activation instantaneously');

    const aFall = new Float64Array(MASS_MUSCLE_COUNT).fill(1.0);
    const uZero = new Float64Array(MASS_MUSCLE_COUNT).fill(0.0);
    stepActivationDynamics(aFall, uZero, 0.015); // 15ms / 50ms -> exp(-0.3) ≈ 0.7408 (drop = 0.259)
    const riseDelta = aRise[0];
    const fallDelta = 1.0 - aFall[0];
    assert.ok(riseDelta > fallDelta * 2.0, `activation rise (${riseDelta.toFixed(3)}) must be faster than deactivation (${fallDelta.toFixed(3)})`);

    // 2. Full two-level MASS controller driven by target poses (neural when trained weights present, QP standalone)
    const hasWeights = fs.existsSync(WEIGHTS_PATH);
    const raw = hasWeights ? JSON.parse(fs.readFileSync(WEIGHTS_PATH, 'utf8')) : null;
    const mode = hasWeights ? 'neural' : 'qp';
    const coordStand = new MassMuscleCoordinator({ weights: raw, mode, refineSteps: 1 });
    const coordCurl = new MassMuscleCoordinator({ weights: raw, mode, refineSteps: 1 });
    const coordSquat = new MassMuscleCoordinator({ weights: raw, mode, refineSteps: 1 });

    const standPose = { knee_l: 0.08, knee_r: 0.08, hip_l: 0.05, hip_r: 0.05, elbow_l: 0.15, elbow_r: 0.15 };
    const curlPose = { ...standPose, elbow_l: 1.25, elbow_r: 1.25 };
    const curlTarget = { ...standPose, elbow_l: 1.70, elbow_r: 1.70 }; // active upward curl drive!
    const squatPose = { hip_l: 1.25, hip_r: 1.25, knee_l: 1.45, knee_r: 1.45, ankle_l: 0.35, ankle_r: 0.35, spine_lower: 0.25 };
    const squatStandUpTarget = { hip_l: 1.05, hip_r: 1.05, knee_l: 1.25, knee_r: 1.25, ankle_l: 0.28, ankle_r: 0.28, spine_lower: 0.18 };

    // Step 15 frames (~0.25 s) so first-order excitation-activation settles smoothly
    let resStand, resCurl, resSquat;
    for (let k = 0; k < 15; k++) {
        resStand = coordStand.step({ q: standPose, qDes: standPose, dt: 1 / 60 });
        resCurl = coordCurl.step({ q: curlPose, qDes: curlTarget, dt: 1 / 60 });
        resSquat = coordSquat.step({ q: squatPose, qDes: squatStandUpTarget, dt: 1 / 60 });
    }

    // All 11 core anatomical body regions exported with stiffnessScale >= 1 and bulgeFactor in [0, 1]
    const requiredRegions = [
        'deltoid', 'pectoralis', 'biceps', 'triceps', 'rectus_abdominis',
        'obliques', 'gluteus', 'quadriceps', 'hamstrings', 'calves', 'erector_spinae',
    ];
    const regStand = coordStand.getRegionalMuscleActivations();
    const regCurl = coordCurl.getRegionalMuscleActivations();
    const regSquat = coordSquat.getRegionalMuscleActivations();

    for (const r of requiredRegions) {
        assert.ok(typeof regSquat[r] === 'number' && regSquat[r] >= 0 && regSquat[r] <= 1, `missing/invalid region ${r}`);
        assert.ok(regSquat.stiffnessScale[r] >= 1.0, `stiffnessScale[${r}] must be >= 1`);
        assert.ok(regSquat.bulgeFactor[r] >= 0 && regSquat.bulgeFactor[r] <= 1, `bulgeFactor[${r}] must be in [0,1]`);
    }

    // Physiological regional recruitment invariants:
    assert.ok(
        regCurl.biceps > regStand.biceps + 0.15,
        `elbow flexion must strongly increase biceps activation (curl=${regCurl.biceps.toFixed(3)} vs stand=${regStand.biceps.toFixed(3)})`,
    );
    assert.ok(
        regCurl.stiffnessScale.biceps > regStand.stiffnessScale.biceps + 0.4,
        'biceps active soft-tissue stiffening must increase on elbow curl',
    );
    assert.ok(
        regSquat.quadriceps > regStand.quadriceps + 0.15,
        `squatting must strongly increase quadriceps activation (squat=${regSquat.quadriceps.toFixed(3)} vs stand=${regStand.quadriceps.toFixed(3)})`,
    );
    assert.ok(
        regSquat.gluteus > regStand.gluteus + 0.15,
        `squatting must strongly increase gluteus activation (squat=${regSquat.gluteus.toFixed(3)} vs stand=${regStand.gluteus.toFixed(3)})`,
    );
    assert.ok(
        resSquat.metabolic.totalWatts > resStand.metabolic.totalWatts + 40,
        'squatting must consume more metabolic power than quiet standing',
    );

    // Deterministic save() / load() parity
    const snap = coordSquat.save();
    const restored = new MassMuscleCoordinator({ weights: raw, mode: 'neural', refineSteps: 1 }).load(snap);
    const nextA = coordSquat.step({ q: squatPose, qDes: squatStandUpTarget, dt: 1 / 60 });
    const nextB = restored.step({ q: squatPose, qDes: squatStandUpTarget, dt: 1 / 60 });
    for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
        assert.equal(nextA.activations[i], nextB.activations[i], 'save/load must be bit-exact');
    }
    for (let j = 0; j < MASS_DOF_COUNT; j++) {
        assert.equal(nextA.realizedTorque[j], nextB.realizedTorque[j], 'save/load torques must be bit-exact');
    }
});

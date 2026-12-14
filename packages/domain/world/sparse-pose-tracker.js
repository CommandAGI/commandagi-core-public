/**
 * COMPACT SPARSE-4-KEYPOINT SE(3) MORPHOLOGY-CONDITIONED WHOLE-BODY POSE TRACKER
 * (`core/packages/domain/world/sparse-pose-tracker.js`)
 *
 * Pure ES module — zero DOM, zero external npm dependencies, Node >= 22 & browser compatible,
 * SI units, deterministic `.save()` / `.load()`.
 *
 * Implements the `HuMIT` / `BeyondMimic` / `HOVER` Pareto whole-body pose tracking interface
 * sitting directly upstream of our 74-muscle OpenSim `MassMuscleCoordinator`
 * (`core/packages/domain/world/musculoskeletal-mass.js`) and humanoid robot motor controllers:
 *
 *   1. Strictly physically grounded 48-dim whole-body observation (`SPARSE_OBS_DIM = 48`,
 *      ZERO privileged task labels):
 *        - [0..23]  Sparse 4-keypoint SE(3) targets in ground-referenced root-local frame
 *                   (`head`, `pelvis`, `left_hand`, `right_hand`: 3D pos + 3D forward/up proxy)
 *        - [24..41] Current proprioceptive state (root pitch/roll + linear vel + angular vel
 *                   + 10-dim normalized torso/limb phase & posture summary)
 *        - [42..47] Embodiment morphology conditioning (`height_m`, `mass_kg`,
 *                   `arm_span_ratio`, `leg_length_ratio`, `embodiment_type`, `fatigue`)
 *   2. Exact 25-DOF output aligned 1-to-1 with `MASS_SKELETAL_DOFS` and strictly bounded to
 *      `MASS_DOF_SPECS` physiological ROM limits.
 *   3. Exact Analytic Forward Kinematics (`computeWholeBodyFK`) parameterized by morphology
 *      (`height_m`, `arm_span_ratio`, `leg_length_ratio`, `embodiment_type`), mirrored
 *      bit-for-bit in `examples/train_sparse_pose_tracker.py` (agreement `< 1e-6 m`).
 *   4. Zero-allocation compiled pure-JSON MLP runtime (`loadSparsePoseTrackerWeights`,
 *      `predictWholeBodyPose`, `SparsePoseTracker`) supporting both dense float arrays and
 *      compact per-row int16 base64 weights (`< 200 KB`, `< 0.2 ms` single-step CPU latency).
 *   5. Direct closed-loop chaining into `MassMuscleCoordinator` (`stepWithMuscleCoordinator`).
 */

import {
    MASS_SKELETAL_DOFS,
    MASS_DOF_COUNT,
    MASS_DOF_INDEX,
    MASS_DOF_SPECS,
    WINTER_SEGMENTS,
} from './musculoskeletal-mass.js';

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const finite = x => typeof x === 'number' && Number.isFinite(x);
const SQRT1_2 = Math.SQRT1_2; // 0.7071067811865476
const RAD_TO_DEG = 180.0 / Math.PI;
const SMOOTH_MIN_EPS = 1e-8;
const TANH_LIMIT_SCALE = 1.02;

// ============================================================================
// 1. Public Constants, Observation Layout & Reference Morphologies
// ============================================================================

export const SPARSE_KEYPOINT_NAMES = Object.freeze([
    'head',
    'pelvis',
    'left_hand',
    'right_hand',
]);

export const SPARSE_OBS_DIM = 48;
export const SPARSE_ACTION_DIM = MASS_DOF_COUNT; // 25

export const SPARSE_OBS_LAYOUT = Object.freeze({
    keypoints: Object.freeze({ start: 0, length: 24, names: SPARSE_KEYPOINT_NAMES }),
    proprioception: Object.freeze({ start: 24, length: 18 }),
    morphology: Object.freeze({
        start: 42,
        length: 6,
        names: Object.freeze([
            'height_m',
            'mass_kg',
            'arm_span_ratio',
            'leg_length_ratio',
            'embodiment_type',
            'fatigue',
        ]),
    }),
});

export const SPARSE_OBS_NAMES = Object.freeze([
    // 0..23: 4 keypoints × (pos x,y,z + oriProxy x,y,z)
    'head_pos_x', 'head_pos_y', 'head_pos_z', 'head_ori_x', 'head_ori_y', 'head_ori_z',
    'pelvis_pos_x', 'pelvis_pos_y', 'pelvis_pos_z', 'pelvis_ori_x', 'pelvis_ori_y', 'pelvis_ori_z',
    'left_hand_pos_x', 'left_hand_pos_y', 'left_hand_pos_z', 'left_hand_ori_x', 'left_hand_ori_y', 'left_hand_ori_z',
    'right_hand_pos_x', 'right_hand_pos_y', 'right_hand_pos_z', 'right_hand_ori_x', 'right_hand_ori_y', 'right_hand_ori_z',
    // 24..41: 18-dim proprioceptive state
    'root_pitch', 'root_roll',
    'root_lin_vel_x', 'root_lin_vel_y', 'root_lin_vel_z',
    'root_ang_vel_x', 'root_ang_vel_y', 'root_ang_vel_z',
    'torso_flex_norm', 'torso_lean_norm', 'torso_twist_norm',
    'arm_l_posture_norm', 'arm_r_posture_norm',
    'leg_l_sagittal_norm', 'leg_r_sagittal_norm',
    'stride_hip_asym_norm', 'stride_knee_asym_norm', 'stance_width_norm',
    // 42..47: 6-dim embodiment morphology conditioning
    'height_m', 'mass_kg', 'arm_span_ratio', 'leg_length_ratio', 'embodiment_type', 'fatigue',
]);

export const DEFAULT_HUMAN_MORPHOLOGY = Object.freeze({
    height_m: 1.74,
    mass_kg: 72.0,
    arm_span_ratio: 1.0,
    leg_length_ratio: 1.0,
    embodiment_type: 0.0, // 0 = human
    fatigue: 0.0,
});

export const UNITREE_G1_MORPHOLOGY = Object.freeze({
    height_m: 1.32,
    mass_kg: 35.0,
    arm_span_ratio: 0.94,
    leg_length_ratio: 1.04,
    embodiment_type: 1.0, // 1 = humanoid_g1
    fatigue: 0.0,
});

const DOF_LIMIT_LO = Float64Array.from(MASS_SKELETAL_DOFS, k => MASS_DOF_SPECS[k].limits[0]);
const DOF_LIMIT_HI = Float64Array.from(MASS_SKELETAL_DOFS, k => MASS_DOF_SPECS[k].limits[1]);
const DOF_MID = Float64Array.from(MASS_SKELETAL_DOFS, k => 0.5 * (MASS_DOF_SPECS[k].limits[0] + MASS_DOF_SPECS[k].limits[1]));
const DOF_HALF = Float64Array.from(MASS_SKELETAL_DOFS, k => 0.5 * (MASS_DOF_SPECS[k].limits[1] - MASS_DOF_SPECS[k].limits[0]));

// ============================================================================
// 2. Vector & DOF Conversion Helpers
// ============================================================================

export function toDofVector(q, fallback = 0.0, out = null) {
    const v = out ?? new Float64Array(MASS_DOF_COUNT);
    if (q == null) {
        v.fill(fallback);
        return v;
    }
    if (ArrayBuffer.isView(q) || Array.isArray(q)) {
        for (let i = 0; i < MASS_DOF_COUNT; i++) {
            const val = q[i];
            v[i] = finite(val) ? val : fallback;
        }
        return v;
    }
    if (typeof q === 'object') {
        for (let i = 0; i < MASS_DOF_COUNT; i++) {
            const val = q[MASS_SKELETAL_DOFS[i]];
            v[i] = finite(val) ? val : fallback;
        }
        return v;
    }
    v.fill(finite(q) ? q : fallback);
    return v;
}

export function clampDofVector(q, out = null) {
    const v = out ?? new Float64Array(MASS_DOF_COUNT);
    for (let i = 0; i < MASS_DOF_COUNT; i++) {
        v[i] = clamp(q[i], DOF_LIMIT_LO[i], DOF_LIMIT_HI[i]);
    }
    return v;
}

export function dofVectorToMap(q) {
    const out = {};
    for (let i = 0; i < MASS_DOF_COUNT; i++) {
        out[MASS_SKELETAL_DOFS[i]] = q[i];
    }
    return out;
}

export function normalizeMorphology(morphology = null) {
    const m = morphology && typeof morphology === 'object' ? morphology : DEFAULT_HUMAN_MORPHOLOGY;
    const embRaw = m.embodiment_type ?? m.embodimentType ?? 0.0;
    const emb = embRaw === 'humanoid_g1' || embRaw === 'g1'
        ? 1.0
        : embRaw === 'human'
            ? 0.0
            : clamp(finite(embRaw) ? embRaw : 0.0, 0.0, 1.0);
    const defaultH = emb >= 0.5 ? UNITREE_G1_MORPHOLOGY.height_m : DEFAULT_HUMAN_MORPHOLOGY.height_m;
    const defaultM = emb >= 0.5 ? UNITREE_G1_MORPHOLOGY.mass_kg : DEFAULT_HUMAN_MORPHOLOGY.mass_kg;
    const defaultArm = emb >= 0.5 ? UNITREE_G1_MORPHOLOGY.arm_span_ratio : DEFAULT_HUMAN_MORPHOLOGY.arm_span_ratio;
    const defaultLeg = emb >= 0.5 ? UNITREE_G1_MORPHOLOGY.leg_length_ratio : DEFAULT_HUMAN_MORPHOLOGY.leg_length_ratio;
    return {
        height_m: clamp(finite(m.height_m ?? m.heightM) ? (m.height_m ?? m.heightM) : defaultH, 1.0, 2.3),
        mass_kg: clamp(finite(m.mass_kg ?? m.massKg) ? (m.mass_kg ?? m.massKg) : defaultM, 20.0, 160.0),
        arm_span_ratio: clamp(finite(m.arm_span_ratio ?? m.armSpanRatio) ? (m.arm_span_ratio ?? m.armSpanRatio) : defaultArm, 0.75, 1.30),
        leg_length_ratio: clamp(finite(m.leg_length_ratio ?? m.legLengthRatio) ? (m.leg_length_ratio ?? m.legLengthRatio) : defaultLeg, 0.75, 1.30),
        embodiment_type: emb,
        fatigue: clamp(finite(m.fatigue) ? m.fatigue : 0.0, 0.0, 1.0),
    };
}

/**
 * Exact segment lengths (SI meters) parameterized by morphology.
 * Mirrored identically in `examples/train_sparse_pose_tracker.py`.
 */
export function computeMorphologyDimensions(morphology = null) {
    const m = normalizeMorphology(morphology);
    const H = m.height_m;
    const arm = m.arm_span_ratio;
    const leg = m.leg_length_ratio;
    const emb = m.embodiment_type;
    const hum = 1.0 - emb;

    return {
        height_m: H,
        mass_kg: m.mass_kg,
        pelvisHalfWidth: H * (0.056 * hum + 0.068 * emb),
        pelvisHeight: H * (0.045 * hum + 0.042 * emb),
        lumbarLen: H * (0.105 * hum + 0.095 * emb),
        thoraxLen: H * (0.165 * hum + 0.155 * emb),
        shoulderHalfWidth: H * (0.112 * hum + 0.122 * emb) * (0.5 + 0.5 * arm),
        shoulderDrop: H * (0.026 * hum + 0.024 * emb),
        neckLen: H * (0.050 * hum + 0.044 * emb),
        headLen: H * (0.055 * hum + 0.052 * emb),
        upperArmLen: H * 0.186 * arm,
        forearmLen: H * 0.146 * arm,
        handLen: H * 0.092 * arm,
        thighLen: H * 0.245 * leg,
        shankLen: H * 0.246 * leg,
        ankleHeight: H * 0.042 * leg,
        footFwdLen: H * 0.095 * leg,
        footHalfWidth: H * (0.045 * hum + 0.048 * emb),
    };
}

// ============================================================================
// 3. Exact 3x3 Rotation Helpers & Analytic Whole-Body Forward Kinematics
// ============================================================================

function rotX(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [1, 0, 0, 0, c, -s, 0, s, c];
}

function rotY(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [c, 0, s, 0, 1, 0, -s, 0, c];
}

function rotZ(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [c, -s, 0, s, c, 0, 0, 0, 1];
}

function matMul3(A, B) {
    return [
        A[0] * B[0] + A[1] * B[3] + A[2] * B[6],
        A[0] * B[1] + A[1] * B[4] + A[2] * B[7],
        A[0] * B[2] + A[1] * B[5] + A[2] * B[8],
        A[3] * B[0] + A[4] * B[3] + A[5] * B[6],
        A[3] * B[1] + A[4] * B[4] + A[5] * B[7],
        A[3] * B[2] + A[4] * B[5] + A[5] * B[8],
        A[6] * B[0] + A[7] * B[3] + A[8] * B[6],
        A[6] * B[1] + A[7] * B[4] + A[8] * B[7],
        A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
    ];
}

function matVec3(R, x, y, z) {
    return [
        R[0] * x + R[1] * y + R[2] * z,
        R[3] * x + R[4] * y + R[5] * z,
        R[6] * x + R[7] * y + R[8] * z,
    ];
}

function addVec3(a, b) {
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function lerpVec3(a, b, t) {
    const u = 1.0 - t;
    return [a[0] * u + b[0] * t, a[1] * u + b[1] * t, a[2] * u + b[2] * t];
}

function smoothMin2(a, b) {
    const diff = a - b;
    return 0.5 * (a + b) - 0.5 * Math.sqrt(diff * diff + SMOOTH_MIN_EPS);
}

/**
 * Forward/up bisector orientation proxy: `R @ [1/sqrt(2), 0, 1/sqrt(2)]`.
 * Smooth everywhere on SO(3), unit-norm, sensitive to pitch, roll, and yaw simultaneously.
 */
function buildKeypointFrame(pos, R) {
    const fwd = [R[0], R[3], R[6]];
    const up = [R[2], R[5], R[8]];
    const oriProxy = [
        (fwd[0] + up[0]) * SQRT1_2,
        (fwd[1] + up[1]) * SQRT1_2,
        (fwd[2] + up[2]) * SQRT1_2,
    ];
    return { pos, rot: R, fwd, up, oriProxy };
}

/**
 * Exact analytic whole-body Forward Kinematics in right-handed ground-referenced root frame
 * (`+X` forward, `+Y` left, `+Z` up).
 *
 * Kinematic chain:
 *   pelvis -> lumbar -> thorax/chest -> neck -> head
 *   chest  -> shoulder_{l,r} -> elbow_{l,r} -> wrist_{l,r} -> hand_{l,r}
 *   pelvis -> hip_{l,r} -> knee_{l,r} -> ankle_{l,r} -> sole/heel/toe_{l,r}
 *
 * Ground-referenced root-local alignment shifts the whole body so that:
 *   - horizontal origin (x=0, y=0) sits at midpoint of left/right foot soles
 *   - vertical origin (z=0) sits at the smooth lowest foot contact point (heel/toe)
 *
 * Mirrored identically in PyTorch inside `examples/train_sparse_pose_tracker.py` (`< 1e-6 m` diff).
 *
 * @param {Float64Array|number[]|object} q 25-DOF joint angles matching `MASS_SKELETAL_DOFS`
 * @param {object} [morphology] `{ height_m, mass_kg, arm_span_ratio, leg_length_ratio, embodiment_type, fatigue }`
 * @param {object} [rootPose] `{ pitch?: number, roll?: number }` (radians)
 */
export function computeWholeBodyFK(q, morphology = null, rootPose = null) {
    const qv = toDofVector(q, 0.0);
    const dim = computeMorphologyDimensions(morphology);
    const rootPitch = finite(rootPose?.pitch ?? rootPose?.root_pitch) ? (rootPose.pitch ?? rootPose.root_pitch) : 0.0;
    const rootRoll = finite(rootPose?.roll ?? rootPose?.root_roll) ? (rootPose.roll ?? rootPose.root_roll) : 0.0;

    // 1. Pelvis root frame
    const pPelvisRaw = [0.0, 0.0, 0.0];
    const rPelvis = matMul3(rotY(rootPitch), rotX(rootRoll));

    // 2. Spine lower (L5/S1) -> Spine upper (T12) -> Chest/Neck base
    const pLumbarRaw = addVec3(pPelvisRaw, matVec3(rPelvis, 0.0, 0.0, dim.pelvisHeight));
    const rLumbar = matMul3(
        rPelvis,
        matMul3(rotZ(qv[MASS_DOF_INDEX.spine_lower_twist]), matMul3(rotY(qv[MASS_DOF_INDEX.spine_lower]), rotX(qv[MASS_DOF_INDEX.spine_lower_lean]))),
    );
    const pThoraxRaw = addVec3(pLumbarRaw, matVec3(rLumbar, 0.0, 0.0, dim.lumbarLen));
    const rChest = matMul3(
        rLumbar,
        matMul3(rotZ(qv[MASS_DOF_INDEX.spine_upper_twist]), matMul3(rotY(qv[MASS_DOF_INDEX.spine_upper]), rotX(qv[MASS_DOF_INDEX.spine_upper_lean]))),
    );
    const pNeckBaseRaw = addVec3(pThoraxRaw, matVec3(rChest, 0.0, 0.0, dim.thoraxLen));

    // 3. Neck & Head
    const rHead = matMul3(
        rChest,
        matMul3(rotZ(qv[MASS_DOF_INDEX.neck_turn]), matMul3(rotY(qv[MASS_DOF_INDEX.neck_nod]), rotX(qv[MASS_DOF_INDEX.neck_lean]))),
    );
    const pHeadRaw = addVec3(pNeckBaseRaw, matVec3(rHead, 0.0, 0.0, dim.neckLen + dim.headLen));

    // 4. Left (+1) and Right (-1) Arms
    const computeArm = (sideSign, iSh, iAb, iEl, iWr) => {
        const pShoulder = addVec3(pNeckBaseRaw, matVec3(rChest, 0.0, sideSign * dim.shoulderHalfWidth, -dim.shoulderDrop));
        const rUpperArm = matMul3(rChest, matMul3(rotY(-qv[iSh]), rotX(sideSign * qv[iAb])));
        const pElbow = addVec3(pShoulder, matVec3(rUpperArm, 0.0, 0.0, -dim.upperArmLen));
        const rForearm = matMul3(rUpperArm, rotY(-qv[iEl]));
        const pWrist = addVec3(pElbow, matVec3(rForearm, 0.0, 0.0, -dim.forearmLen));
        const rHand = matMul3(rForearm, rotY(-qv[iWr]));
        const pHand = addVec3(pWrist, matVec3(rHand, 0.0, 0.0, -dim.handLen));
        return { pShoulder, pElbow, pWrist, pHand, rHand };
    };
    const armL = computeArm(+1.0, MASS_DOF_INDEX.shoulder_l, MASS_DOF_INDEX.shoulder_l_abduct, MASS_DOF_INDEX.elbow_l, MASS_DOF_INDEX.wrist_l);
    const armR = computeArm(-1.0, MASS_DOF_INDEX.shoulder_r, MASS_DOF_INDEX.shoulder_r_abduct, MASS_DOF_INDEX.elbow_r, MASS_DOF_INDEX.wrist_r);

    // 5. Left (+1) and Right (-1) Legs
    const computeLeg = (sideSign, iHip, iHipAb, iKnee, iAnk) => {
        const pHip = addVec3(pPelvisRaw, matVec3(rPelvis, 0.0, sideSign * dim.pelvisHalfWidth, 0.0));
        const rThigh = matMul3(rPelvis, matMul3(rotY(-qv[iHip]), rotX(sideSign * qv[iHipAb])));
        const pKnee = addVec3(pHip, matVec3(rThigh, 0.0, 0.0, -dim.thighLen));
        const rShank = matMul3(rThigh, rotY(qv[iKnee]));
        const pAnkle = addVec3(pKnee, matVec3(rShank, 0.0, 0.0, -dim.shankLen));
        const rFoot = matMul3(rShank, rotY(-qv[iAnk]));
        const pSole = addVec3(pAnkle, matVec3(rFoot, 0.45 * dim.footFwdLen, 0.0, -dim.ankleHeight));
        const pHeel = addVec3(pAnkle, matVec3(rFoot, -0.35 * dim.footFwdLen, 0.0, -dim.ankleHeight));
        const pToe = addVec3(pAnkle, matVec3(rFoot, 1.25 * dim.footFwdLen, 0.0, -dim.ankleHeight));
        return { pHip, pKnee, pAnkle, pSole, pHeel, pToe, rFoot };
    };
    const legL = computeLeg(+1.0, MASS_DOF_INDEX.hip_l, MASS_DOF_INDEX.hip_l_abduct, MASS_DOF_INDEX.knee_l, MASS_DOF_INDEX.ankle_l);
    const legR = computeLeg(-1.0, MASS_DOF_INDEX.hip_r, MASS_DOF_INDEX.hip_r_abduct, MASS_DOF_INDEX.knee_r, MASS_DOF_INDEX.ankle_r);

    // 6. Ground-referenced support frame alignment
    const supportX = 0.5 * (legL.pSole[0] + legR.pSole[0]);
    const supportY = 0.5 * (legL.pSole[1] + legR.pSole[1]);
    const zL = smoothMin2(legL.pHeel[2], legL.pToe[2]);
    const zR = smoothMin2(legR.pHeel[2], legR.pToe[2]);
    const groundZ = smoothMin2(zL, zR);

    const shift = p => [p[0] - supportX, p[1] - supportY, p[2] - groundZ];

    const joints = {
        pelvis: shift(pPelvisRaw),
        lumbar: shift(pLumbarRaw),
        thorax: shift(pThoraxRaw),
        neck_base: shift(pNeckBaseRaw),
        head: shift(pHeadRaw),
        shoulder_l: shift(armL.pShoulder),
        elbow_l: shift(armL.pElbow),
        wrist_l: shift(armL.pWrist),
        hand_l: shift(armL.pHand),
        shoulder_r: shift(armR.pShoulder),
        elbow_r: shift(armR.pElbow),
        wrist_r: shift(armR.pWrist),
        hand_r: shift(armR.pHand),
        hip_l: shift(legL.pHip),
        knee_l: shift(legL.pKnee),
        ankle_l: shift(legL.pAnkle),
        sole_l: shift(legL.pSole),
        heel_l: shift(legL.pHeel),
        toe_l: shift(legL.pToe),
        hip_r: shift(legR.pHip),
        knee_r: shift(legR.pKnee),
        ankle_r: shift(legR.pAnkle),
        sole_r: shift(legR.pSole),
        heel_r: shift(legR.pHeel),
        toe_r: shift(legR.pToe),
    };

    // 7. Whole-body Center of Mass (Winter 2009 segment mass fractions, exact sum = 1.0)
    const segComs = [
        [WINTER_SEGMENTS.pelvis.massFrac, lerpVec3(joints.pelvis, joints.lumbar, 0.5)],
        [WINTER_SEGMENTS.abdomen_lumbar.massFrac, lerpVec3(joints.lumbar, joints.thorax, 0.5)],
        [WINTER_SEGMENTS.thorax.massFrac, lerpVec3(joints.thorax, joints.neck_base, 0.5)],
        [WINTER_SEGMENTS.head_neck.massFrac, lerpVec3(joints.neck_base, joints.head, 0.5)],
        [WINTER_SEGMENTS.upper_arm_l.massFrac, lerpVec3(joints.shoulder_l, joints.elbow_l, WINTER_SEGMENTS.upper_arm_l.comFrac)],
        [WINTER_SEGMENTS.upper_arm_r.massFrac, lerpVec3(joints.shoulder_r, joints.elbow_r, WINTER_SEGMENTS.upper_arm_r.comFrac)],
        [WINTER_SEGMENTS.forearm_l.massFrac, lerpVec3(joints.elbow_l, joints.wrist_l, WINTER_SEGMENTS.forearm_l.comFrac)],
        [WINTER_SEGMENTS.forearm_r.massFrac, lerpVec3(joints.elbow_r, joints.wrist_r, WINTER_SEGMENTS.forearm_r.comFrac)],
        [WINTER_SEGMENTS.hand_l.massFrac, lerpVec3(joints.wrist_l, joints.hand_l, WINTER_SEGMENTS.hand_l.comFrac)],
        [WINTER_SEGMENTS.hand_r.massFrac, lerpVec3(joints.wrist_r, joints.hand_r, WINTER_SEGMENTS.hand_r.comFrac)],
        [WINTER_SEGMENTS.thigh_l.massFrac, lerpVec3(joints.hip_l, joints.knee_l, WINTER_SEGMENTS.thigh_l.comFrac)],
        [WINTER_SEGMENTS.thigh_r.massFrac, lerpVec3(joints.hip_r, joints.knee_r, WINTER_SEGMENTS.thigh_r.comFrac)],
        [WINTER_SEGMENTS.shank_l.massFrac, lerpVec3(joints.knee_l, joints.ankle_l, WINTER_SEGMENTS.shank_l.comFrac)],
        [WINTER_SEGMENTS.shank_r.massFrac, lerpVec3(joints.knee_r, joints.ankle_r, WINTER_SEGMENTS.shank_r.comFrac)],
        [WINTER_SEGMENTS.foot_l.massFrac, joints.sole_l],
        [WINTER_SEGMENTS.foot_r.massFrac, joints.sole_r],
    ];
    let comX = 0.0;
    let comY = 0.0;
    let comZ = 0.0;
    for (let i = 0; i < segComs.length; i++) {
        const w = segComs[i][0];
        const p = segComs[i][1];
        comX += w * p[0];
        comY += w * p[1];
        comZ += w * p[2];
    }
    const com = [comX, comY, comZ];

    // 8. Support polygon bounds & CoM balance margin
    const minX = Math.min(joints.heel_l[0], joints.toe_l[0], joints.heel_r[0], joints.toe_r[0]);
    const maxX = Math.max(joints.heel_l[0], joints.toe_l[0], joints.heel_r[0], joints.toe_r[0]);
    const minY = Math.min(joints.heel_l[1], joints.toe_l[1], joints.heel_r[1], joints.toe_r[1]) - dim.footHalfWidth;
    const maxY = Math.max(joints.heel_l[1], joints.toe_l[1], joints.heel_r[1], joints.toe_r[1]) + dim.footHalfWidth;
    const violX = Math.max(0.0, minX - comX, comX - maxX);
    const violY = Math.max(0.0, minY - comY, comY - maxY);
    const violationM = Math.hypot(violX, violY);

    return {
        keypoints: {
            head: buildKeypointFrame(joints.head, rHead),
            pelvis: buildKeypointFrame(joints.pelvis, rPelvis),
            left_hand: buildKeypointFrame(joints.hand_l, armL.rHand),
            right_hand: buildKeypointFrame(joints.hand_r, armR.rHand),
        },
        joints,
        com,
        supportPolygon: {
            minX,
            maxX,
            minY,
            maxY,
            marginX: Math.min(comX - minX, maxX - comX),
            marginY: Math.min(comY - minY, maxY - comY),
            inside: violationM <= 1e-9,
            violationM,
        },
        groundZ,
        supportCenter: [supportX, supportY, groundZ],
    };
}

/**
 * Compute 4-keypoint SE(3) tracking error metrics between predicted FK and target FK/targets.
 */
export function computeKeypointTrackingError(fkPred, fkOrTargets) {
    const predKps = fkPred.keypoints ?? fkPred;
    const tgtKps = fkOrTargets.keypoints ?? fkOrTargets;

    let sumSqPos = 0.0;
    let sumProxyDeg = 0.0;
    let sumSo3Deg = 0.0;
    let so3Count = 0;
    const perKeypointPosMm = {};
    const perKeypointOriDeg = {};

    for (const name of SPARSE_KEYPOINT_NAMES) {
        const p = predKps[name];
        const t = tgtKps[name];
        const dx = p.pos[0] - t.pos[0];
        const dy = p.pos[1] - t.pos[1];
        const dz = p.pos[2] - t.pos[2];
        const distM = Math.hypot(dx, dy, dz);
        sumSqPos += distM * distM;
        perKeypointPosMm[name] = distM * 1000.0;

        const po = p.oriProxy;
        const to = t.oriProxy ?? t.ori ?? (t.fwd && t.up ? [
            (t.fwd[0] + t.up[0]) * SQRT1_2,
            (t.fwd[1] + t.up[1]) * SQRT1_2,
            (t.fwd[2] + t.up[2]) * SQRT1_2,
        ] : [SQRT1_2, 0, SQRT1_2]);
        const pNorm = Math.hypot(po[0], po[1], po[2]) || 1.0;
        const tNorm = Math.hypot(to[0], to[1], to[2]) || 1.0;
        const dot = clamp((po[0] * to[0] + po[1] * to[1] + po[2] * to[2]) / (pNorm * tNorm), -1.0, 1.0);
        const proxyDeg = Math.acos(dot) * RAD_TO_DEG;
        sumProxyDeg += proxyDeg;
        perKeypointOriDeg[name] = proxyDeg;

        if (p.rot && t.rot) {
            const tr = p.rot[0] * t.rot[0] + p.rot[1] * t.rot[1] + p.rot[2] * t.rot[2]
                + p.rot[3] * t.rot[3] + p.rot[4] * t.rot[4] + p.rot[5] * t.rot[5]
                + p.rot[6] * t.rot[6] + p.rot[7] * t.rot[7] + p.rot[8] * t.rot[8];
            const cosAng = clamp(0.5 * (tr - 1.0), -1.0, 1.0);
            sumSo3Deg += Math.acos(cosAng) * RAD_TO_DEG;
            so3Count++;
        }
    }

    return {
        posRmseMm: Math.sqrt(sumSqPos / SPARSE_KEYPOINT_NAMES.length) * 1000.0,
        perKeypointPosMm,
        oriProxyErrDeg: sumProxyDeg / SPARSE_KEYPOINT_NAMES.length,
        so3ErrDeg: so3Count > 0 ? sumSo3Deg / so3Count : sumProxyDeg / SPARSE_KEYPOINT_NAMES.length,
        perKeypointOriDeg,
    };
}

// ============================================================================
// 4. Strictly Physically Grounded 48-Dim Observation Builder
// ============================================================================

/**
 * Compute 18-dim proprioceptive state vector from current joint state `qCurr` and root IMU/odometry:
 *   [0..1]   root pitch, root roll (rad)
 *   [2..4]   root linear velocity [vx, vy, vz] (m/s)
 *   [5..7]   root angular velocity [wx, wy, wz] (rad/s)
 *   [8..17]  10-dim normalized torso/limb posture & phase summary
 */
export function computeProprioceptionSummary(qCurr = null, rootState = null, out = null) {
    const p = out ?? new Float64Array(18);
    const qv = toDofVector(qCurr, 0.0);
    const rs = rootState && typeof rootState === 'object' ? rootState : {};

    p[0] = finite(rs.pitch ?? rs.root_pitch) ? (rs.pitch ?? rs.root_pitch) : 0.0;
    p[1] = finite(rs.roll ?? rs.root_roll) ? (rs.roll ?? rs.root_roll) : 0.0;

    const lv = rs.linVel ?? rs.lin_vel ?? rs.linearVelocity ?? [0.0, 0.0, 0.0];
    p[2] = finite(lv[0]) ? lv[0] : 0.0;
    p[3] = finite(lv[1]) ? lv[1] : 0.0;
    p[4] = finite(lv[2]) ? lv[2] : 0.0;

    const av = rs.angVel ?? rs.ang_vel ?? rs.angularVelocity ?? [0.0, 0.0, 0.0];
    p[5] = finite(av[0]) ? av[0] : 0.0;
    p[6] = finite(av[1]) ? av[1] : 0.0;
    p[7] = finite(av[2]) ? av[2] : 0.0;

    // 10-dim normalized torso/limb phase & posture summary (exact mirror in PyTorch!)
    p[8] = (qv[MASS_DOF_INDEX.spine_lower] + qv[MASS_DOF_INDEX.spine_upper]) / 0.90;
    p[9] = (qv[MASS_DOF_INDEX.spine_lower_lean] + qv[MASS_DOF_INDEX.spine_upper_lean]) / 0.55;
    p[10] = (qv[MASS_DOF_INDEX.spine_lower_twist] + qv[MASS_DOF_INDEX.spine_upper_twist]) / 0.90;
    p[11] = (qv[MASS_DOF_INDEX.shoulder_l] + 0.5 * qv[MASS_DOF_INDEX.elbow_l] - 0.80) / 2.20;
    p[12] = (qv[MASS_DOF_INDEX.shoulder_r] + 0.5 * qv[MASS_DOF_INDEX.elbow_r] - 0.80) / 2.20;
    p[13] = (qv[MASS_DOF_INDEX.hip_l] + 0.5 * qv[MASS_DOF_INDEX.knee_l] - 0.50) / 2.00;
    p[14] = (qv[MASS_DOF_INDEX.hip_r] + 0.5 * qv[MASS_DOF_INDEX.knee_r] - 0.50) / 2.00;
    p[15] = (qv[MASS_DOF_INDEX.hip_l] - qv[MASS_DOF_INDEX.hip_r]) / 1.50;
    p[16] = (qv[MASS_DOF_INDEX.knee_l] - qv[MASS_DOF_INDEX.knee_r]) / 1.50;
    p[17] = (qv[MASS_DOF_INDEX.hip_l_abduct] + qv[MASS_DOF_INDEX.hip_r_abduct]) / 1.00;

    return p;
}

/**
 * Assemble the exact 48-dim physically grounded whole-body observation vector:
 *   [0..23]  4 keypoints (`head`, `pelvis`, `left_hand`, `right_hand`) × (3 pos + 3 oriProxy)
 *   [24..41] 18-dim proprioceptive state
 *   [42..47] 6-dim embodiment morphology conditioning
 */
export function buildSparsePoseObservation({
    targets,
    proprioception = null,
    qCurr = null,
    rootState = null,
    morphology = null,
    out = null,
} = {}) {
    const obs = out ?? new Float64Array(SPARSE_OBS_DIM);
    const kps = targets?.keypoints ?? targets ?? {};

    for (let k = 0; k < SPARSE_KEYPOINT_NAMES.length; k++) {
        const name = SPARSE_KEYPOINT_NAMES[k];
        const kp = kps[name];
        if (!kp || !kp.pos) {
            throw new Error(`buildSparsePoseObservation: missing target keypoint "${name}" with .pos`);
        }
        const off = k * 6;
        obs[off] = kp.pos[0];
        obs[off + 1] = kp.pos[1];
        obs[off + 2] = kp.pos[2];

        let ori = kp.oriProxy ?? kp.ori;
        if (!ori && kp.fwd && kp.up) {
            ori = [
                (kp.fwd[0] + kp.up[0]) * SQRT1_2,
                (kp.fwd[1] + kp.up[1]) * SQRT1_2,
                (kp.fwd[2] + kp.up[2]) * SQRT1_2,
            ];
        } else if (!ori && kp.rot) {
            ori = [
                (kp.rot[0] + kp.rot[2]) * SQRT1_2,
                (kp.rot[3] + kp.rot[5]) * SQRT1_2,
                (kp.rot[6] + kp.rot[8]) * SQRT1_2,
            ];
        } else if (!ori) {
            ori = [SQRT1_2, 0.0, SQRT1_2];
        }
        const nrm = Math.hypot(ori[0], ori[1], ori[2]) || 1.0;
        obs[off + 3] = ori[0] / nrm;
        obs[off + 4] = ori[1] / nrm;
        obs[off + 5] = ori[2] / nrm;
    }

    if (proprioception && (ArrayBuffer.isView(proprioception) || Array.isArray(proprioception)) && proprioception.length === 18) {
        for (let i = 0; i < 18; i++) obs[24 + i] = finite(proprioception[i]) ? proprioception[i] : 0.0;
    } else {
        const prop = computeProprioceptionSummary(qCurr, rootState);
        for (let i = 0; i < 18; i++) obs[24 + i] = prop[i];
    }

    const m = normalizeMorphology(morphology);
    obs[42] = m.height_m;
    obs[43] = m.mass_kg;
    obs[44] = m.arm_span_ratio;
    obs[45] = m.leg_length_ratio;
    obs[46] = m.embodiment_type;
    obs[47] = m.fatigue;

    return obs;
}

// ============================================================================
// 5. Compact Pure-JSON Weight Loader & Zero-Allocation MLP Forward Pass
// ============================================================================

const B64_LOOKUP = (() => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const lut = new Int16Array(128).fill(-1);
    for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
    return lut;
})();

/** Pure-JS base64 decoder compatible with both Node >= 22 and all browsers (zero external deps). */
function decodeBase64Bytes(b64) {
    const clean = b64.replace(/\s+/g, '');
    const len = clean.length;
    let pad = 0;
    if (len >= 1 && clean[len - 1] === '=') pad++;
    if (len >= 2 && clean[len - 2] === '=') pad++;
    const outLen = ((len * 3) >> 2) - pad;
    const out = new Uint8Array(outLen);
    let o = 0;
    for (let i = 0; i < len; i += 4) {
        const a = B64_LOOKUP[clean.charCodeAt(i)];
        const b = B64_LOOKUP[clean.charCodeAt(i + 1)];
        const c = clean[i + 2] === '=' ? 0 : B64_LOOKUP[clean.charCodeAt(i + 2)];
        const d = clean[i + 3] === '=' ? 0 : B64_LOOKUP[clean.charCodeAt(i + 3)];
        const triple = (a << 18) | (b << 12) | (c << 6) | d;
        if (o < outLen) out[o++] = (triple >> 16) & 0xff;
        if (o < outLen) out[o++] = (triple >> 8) & 0xff;
        if (o < outLen) out[o++] = triple & 0xff;
    }
    return out;
}

function decodeWeightMatrix(layerSpec, outDim, inDim) {
    const W = new Float64Array(outDim * inDim);
    if (typeof layerSpec.W_int16_b64 === 'string') {
        const bytes = decodeBase64Bytes(layerSpec.W_int16_b64);
        const expectedBytes = outDim * inDim * 2;
        if (bytes.byteLength !== expectedBytes) {
            throw new Error(`decodeWeightMatrix: expected ${expectedBytes} bytes, got ${bytes.byteLength}`);
        }
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const scales = layerSpec.W_row_scales;
        if (!Array.isArray(scales) || scales.length !== outDim) {
            throw new Error(`decodeWeightMatrix: W_row_scales must have length ${outDim}`);
        }
        for (let i = 0; i < outDim; i++) {
            const s = scales[i];
            const rowOff = i * inDim;
            for (let j = 0; j < inDim; j++) {
                const idx = rowOff + j;
                W[idx] = dv.getInt16(idx * 2, true) * s;
            }
        }
        return W;
    }

    if (Array.isArray(layerSpec.W)) {
        if (Array.isArray(layerSpec.W[0])) {
            for (let i = 0; i < outDim; i++) {
                const row = layerSpec.W[i];
                const rowOff = i * inDim;
                for (let j = 0; j < inDim; j++) W[rowOff + j] = row[j];
            }
        } else {
            for (let i = 0; i < outDim * inDim; i++) W[i] = layerSpec.W[i];
        }
        return W;
    }

    throw new Error('decodeWeightMatrix: layer missing W or W_int16_b64');
}

function compileLinearLayer(spec, expectedIn = null) {
    const inDim = spec.in_dim ?? spec.inDim ?? (Array.isArray(spec.W?.[0]) ? spec.W[0].length : expectedIn);
    const outDim = spec.out_dim ?? spec.outDim ?? (Array.isArray(spec.b) ? spec.b.length : spec.W?.length);
    if (!Number.isInteger(inDim) || !Number.isInteger(outDim) || inDim <= 0 || outDim <= 0) {
        throw new Error(`compileLinearLayer: invalid dims (${inDim} -> ${outDim})`);
    }
    if (expectedIn !== null && inDim !== expectedIn) {
        throw new Error(`compileLinearLayer: expected inDim=${expectedIn}, got ${inDim}`);
    }
    const W = decodeWeightMatrix(spec, outDim, inDim);
    const b = Float64Array.from(spec.b);
    if (b.length !== outDim) {
        throw new Error(`compileLinearLayer: bias length ${b.length} != outDim ${outDim}`);
    }
    const lnWeight = spec.ln_weight ? Float64Array.from(spec.ln_weight) : null;
    const lnBias = spec.ln_bias ? Float64Array.from(spec.ln_bias) : null;
    const lnEps = finite(spec.ln_eps) ? spec.ln_eps : 1e-5;
    return {
        inDim,
        outDim,
        W,
        b,
        activation: spec.activation ?? 'silu',
        lnWeight,
        lnBias,
        lnEps,
    };
}

/**
 * Validate and compile compact pure-JSON weights exported by `examples/train_sparse_pose_tracker.py`
 * into flat typed Float64Arrays for zero-allocation `< 0.2 ms` inference in Node and browsers.
 */
export function loadSparsePoseTrackerWeights(jsonOrObj) {
    const raw = typeof jsonOrObj === 'string' ? JSON.parse(jsonOrObj) : jsonOrObj;
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.layers) || raw.layers.length < 2) {
        throw new Error('loadSparsePoseTrackerWeights: expected JSON object with >= 2 layers');
    }

    const inDim = raw.input_dim ?? SPARSE_OBS_DIM;
    const outDim = raw.output_dim ?? SPARSE_ACTION_DIM;
    if (inDim !== SPARSE_OBS_DIM || outDim !== SPARSE_ACTION_DIM) {
        throw new Error(`loadSparsePoseTrackerWeights: expected (${SPARSE_OBS_DIM} -> ${SPARSE_ACTION_DIM}), got (${inDim} -> ${outDim})`);
    }

    const inputMean = Float64Array.from(raw.input_mean);
    const inputStd = Float64Array.from(raw.input_std);
    if (inputMean.length !== inDim || inputStd.length !== inDim) {
        throw new Error('loadSparsePoseTrackerWeights: input_mean/input_std dimension mismatch');
    }
    const invInputStd = new Float64Array(inDim);
    for (let i = 0; i < inDim; i++) {
        invInputStd[i] = 1.0 / (Math.abs(inputStd[i]) > 1e-8 ? inputStd[i] : 1.0);
    }

    let curIn = inDim;
    let maxWidth = Math.max(inDim, outDim);
    const layers = raw.layers.map((spec, idx) => {
        const defaultAct = idx < raw.layers.length - 1 ? (raw.activation ?? 'silu') : 'linear';
        const layer = compileLinearLayer({ activation: defaultAct, ...spec }, curIn);
        curIn = layer.outDim;
        if (layer.outDim > maxWidth) maxWidth = layer.outDim;
        return layer;
    });
    if (curIn !== outDim) {
        throw new Error(`loadSparsePoseTrackerWeights: final layer outDim ${curIn} != ${outDim}`);
    }

    const skipLayer = raw.skip_layer ? compileLinearLayer({ activation: 'linear', ...raw.skip_layer }, inDim) : null;
    if (skipLayer && skipLayer.outDim !== outDim) {
        throw new Error(`loadSparsePoseTrackerWeights: skip_layer outDim ${skipLayer.outDim} != ${outDim}`);
    }

    const tanhScale = finite(raw.tanh_limit_scale) ? raw.tanh_limit_scale : TANH_LIMIT_SCALE;

    return {
        schema: raw.schema ?? 'commandagi.sparse-pose-tracker.v1',
        inDim,
        outDim,
        inputMean,
        inputStd,
        invInputStd,
        layers,
        skipLayer,
        tanhScale,
        metadata: raw.metadata ?? {},
        _xNorm: new Float64Array(inDim),
        _bufA: new Float64Array(maxWidth),
        _bufB: new Float64Array(maxWidth),
        _rawOut: new Float64Array(outDim),
    };
}

/**
 * Zero-allocation forward pass of the compiled `SparsePoseTracker` MLP:
 *   48-dim physically grounded obs -> 25-DOF joint targets strictly inside `MASS_DOF_SPECS`.
 */
export function predictWholeBodyPose(compiledModel, obs, options = {}) {
    if (!compiledModel || !Array.isArray(compiledModel.layers)) {
        throw new Error('predictWholeBodyPose: requires model loaded via loadSparsePoseTrackerWeights(...)');
    }

    const inDim = compiledModel.inDim;
    const outDim = compiledModel.outDim;
    const xNorm = compiledModel._xNorm;
    const mean = compiledModel.inputMean;
    const invStd = compiledModel.invInputStd;

    for (let i = 0; i < inDim; i++) {
        xNorm[i] = (obs[i] - mean[i]) * invStd[i];
    }

    let cur = xNorm;
    let bufA = compiledModel._bufA;
    let bufB = compiledModel._bufB;
    const layers = compiledModel.layers;

    for (let l = 0; l < layers.length; l++) {
        const layer = layers[l];
        const next = (l & 1) === 0 ? bufA : bufB;
        const W = layer.W;
        const b = layer.b;
        const oD = layer.outDim;
        const iD = layer.inDim;

        for (let i = 0; i < oD; i++) {
            let s = b[i];
            const rowOff = i * iD;
            for (let j = 0; j < iD; j++) {
                s += W[rowOff + j] * cur[j];
            }
            next[i] = s;
        }

        // Optional LayerNorm before activation (exact PyTorch nn.LayerNorm semantics)
        if (layer.lnWeight && layer.lnBias) {
            let sum = 0.0;
            for (let i = 0; i < oD; i++) sum += next[i];
            const mu = sum / oD;
            let varSum = 0.0;
            for (let i = 0; i < oD; i++) {
                const d = next[i] - mu;
                varSum += d * d;
            }
            const invSigma = 1.0 / Math.sqrt(varSum / oD + layer.lnEps);
            const g = layer.lnWeight;
            const beta = layer.lnBias;
            for (let i = 0; i < oD; i++) {
                next[i] = (next[i] - mu) * invSigma * g[i] + beta[i];
            }
        }

        // Activation
        const act = layer.activation;
        if (act === 'silu') {
            for (let i = 0; i < oD; i++) {
                const z = next[i];
                next[i] = z / (1.0 + Math.exp(-z));
            }
        } else if (act === 'tanh') {
            for (let i = 0; i < oD; i++) next[i] = Math.tanh(next[i]);
        } else if (act === 'relu') {
            for (let i = 0; i < oD; i++) if (next[i] < 0.0) next[i] = 0.0;
        }

        cur = next;
    }

    const rawOut = compiledModel._rawOut;
    for (let i = 0; i < outDim; i++) rawOut[i] = cur[i];

    // Optional linear skip projection from normalized input -> raw joint logits
    const skip = compiledModel.skipLayer;
    if (skip) {
        const W = skip.W;
        const b = skip.b;
        for (let i = 0; i < outDim; i++) {
            let s = b[i];
            const rowOff = i * inDim;
            for (let j = 0; j < inDim; j++) s += W[rowOff + j] * xNorm[j];
            rawOut[i] += s;
        }
    }

    // Smoothly map raw logits into exact physiological MASS_DOF_SPECS ROM limits
    const qOut = options.out ?? new Float64Array(outDim);
    const scale = compiledModel.tanhScale;
    for (let i = 0; i < outDim; i++) {
        const qVal = DOF_MID[i] + scale * DOF_HALF[i] * Math.tanh(rawOut[i]);
        qOut[i] = clamp(qVal, DOF_LIMIT_LO[i], DOF_LIMIT_HI[i]);
    }

    return qOut;
}

// ============================================================================
// 6. Stateful `SparsePoseTracker` & Closed-Loop `MassMuscleCoordinator` Bridge
// ============================================================================

export class SparsePoseTracker {
    /**
     * @param {object} [options] `{
     *   weights?: object|string,      // compiled JSON exported by train_sparse_pose_tracker.py
     *   morphology?: object,          // human or Unitree G1 morphology parameters
     *   dt?: number,                  // nominal control timestep s (default 1/60)
     *   smoothingAlpha?: number,      // optional exponential output smoothing in (0, 1] (default 1.0 = raw)
     *   maxJointVelRadS?: number,     // optional safety velocity clamp rad/s (default 12.0)
     *   initialQ?: Float64Array|object
     * }`
     */
    constructor(options = {}) {
        this.model = options.weights ? loadSparsePoseTrackerWeights(options.weights) : null;
        this.morphology = normalizeMorphology(options.morphology ?? DEFAULT_HUMAN_MORPHOLOGY);
        this.dt = finite(options.dt) && options.dt > 0 ? options.dt : 1.0 / 60.0;
        this.smoothingAlpha = clamp(finite(options.smoothingAlpha) ? options.smoothingAlpha : 1.0, 0.05, 1.0);
        this.maxJointVelRadS = finite(options.maxJointVelRadS) && options.maxJointVelRadS > 0 ? options.maxJointVelRadS : 12.0;

        this.qPrev = toDofVector(options.initialQ, 0.0);
        clampDofVector(this.qPrev, this.qPrev);
        this.qdPrev = new Float64Array(MASS_DOF_COUNT);
        this.stepCount = 0;
        this._obsBuf = new Float64Array(SPARSE_OBS_DIM);
        this._qRawBuf = new Float64Array(MASS_DOF_COUNT);
    }

    loadWeights(jsonOrObj) {
        this.model = loadSparsePoseTrackerWeights(jsonOrObj);
        return this;
    }

    setMorphology(morphology) {
        this.morphology = normalizeMorphology({ ...this.morphology, ...(morphology ?? {}) });
        return this;
    }

    reset(initialQ = null) {
        toDofVector(initialQ, 0.0, this.qPrev);
        clampDofVector(this.qPrev, this.qPrev);
        this.qdPrev.fill(0.0);
        this.stepCount = 0;
        return this;
    }

    /**
     * Track sparse 4-keypoint SE(3) targets (`head`, `pelvis`, `left_hand`, `right_hand`)
     * -> 25-DOF target joint angles `(qTarget, qdTarget)` aligned with `MASS_SKELETAL_DOFS`.
     */
    track({
        targets,
        qCurr = null,
        rootState = null,
        proprioception = null,
        morphology = null,
        dt = null,
        computeFk = false,
        updateState = true,
    } = {}) {
        if (!this.model) {
            throw new Error('SparsePoseTracker.track: weights not loaded; pass { weights } or call loadWeights(...)');
        }

        const stepDt = finite(dt) && dt > 0 ? dt : this.dt;
        const morph = morphology ? normalizeMorphology({ ...this.morphology, ...morphology }) : this.morphology;
        const qState = qCurr != null ? toDofVector(qCurr, 0.0) : this.qPrev;

        const obs = buildSparsePoseObservation({
            targets,
            proprioception,
            qCurr: qState,
            rootState,
            morphology: morph,
            out: this._obsBuf,
        });

        predictWholeBodyPose(this.model, obs, { out: this._qRawBuf });

        const qTarget = new Float64Array(MASS_DOF_COUNT);
        const qdTarget = new Float64Array(MASS_DOF_COUNT);
        const alpha = this.stepCount === 0 ? 1.0 : this.smoothingAlpha;
        const maxDelta = this.maxJointVelRadS * stepDt;

        for (let i = 0; i < MASS_DOF_COUNT; i++) {
            let qNext = alpha < 1.0
                ? this.qPrev[i] + alpha * (this._qRawBuf[i] - this.qPrev[i])
                : this._qRawBuf[i];
            if (this.stepCount > 0 && Number.isFinite(maxDelta) && maxDelta > 0) {
                const delta = clamp(qNext - this.qPrev[i], -maxDelta, maxDelta);
                qNext = clamp(this.qPrev[i] + delta, DOF_LIMIT_LO[i], DOF_LIMIT_HI[i]);
            }
            qTarget[i] = qNext;
            qdTarget[i] = this.stepCount > 0 ? (qNext - this.qPrev[i]) / stepDt : 0.0;
        }

        if (updateState) {
            this.qPrev.set(qTarget);
            this.qdPrev.set(qdTarget);
            this.stepCount++;
        }

        let fk = null;
        let trackingError = null;
        if (computeFk) {
            fk = computeWholeBodyFK(qTarget, morph, rootState);
            trackingError = computeKeypointTrackingError(fk, targets);
        }

        return {
            qTarget,
            qdTarget,
            qTargetMap: dofVectorToMap(qTarget),
            obs: new Float64Array(obs),
            morphology: morph,
            fk,
            trackingError,
        };
    }

    /**
     * End-to-end closed-loop chaining:
     *   Sparse 4-keypoint SE(3) targets -> `SparsePoseTracker` (25-DOF qDes, qdDes)
     *   -> 74-muscle OpenSim `MassMuscleCoordinator` (realized joint torques, activations,
     *      Umberger metabolic power, per-muscle fatigue, regional muscle stiffening).
     */
    stepWithMuscleCoordinator(coordinator, {
        targets,
        q,
        qd = null,
        rootState = null,
        morphology = null,
        dt = null,
        computeFk = true,
        updateFatigue = true,
        mode = null,
        refineSteps = null,
    } = {}) {
        if (!coordinator || typeof coordinator.step !== 'function') {
            throw new Error('stepWithMuscleCoordinator: expected a MassMuscleCoordinator instance');
        }
        const stepDt = finite(dt) && dt > 0 ? dt : this.dt;
        const qCurr = toDofVector(q, 0.0);
        const qdCurr = toDofVector(qd, 0.0);

        // Reflect live mean muscle fatigue into morphology conditioning if not explicitly overridden
        let meanFatigue = this.morphology.fatigue;
        if (coordinator.fatigue && coordinator.fatigue.length > 0 && morphology?.fatigue === undefined) {
            let fSum = 0.0;
            for (let i = 0; i < coordinator.fatigue.length; i++) fSum += coordinator.fatigue[i];
            meanFatigue = clamp(fSum / coordinator.fatigue.length, 0.0, 1.0);
        }
        const effectiveMorph = normalizeMorphology({
            ...this.morphology,
            fatigue: meanFatigue,
            ...(morphology ?? {}),
        });

        const tracked = this.track({
            targets,
            qCurr,
            rootState,
            morphology: effectiveMorph,
            dt: stepDt,
            computeFk,
        });

        const massStep = coordinator.step({
            q: qCurr,
            qd: qdCurr,
            qDes: tracked.qTarget,
            qdDes: tracked.qdTarget,
            dt: stepDt,
            updateFatigue,
            mode,
            refineSteps,
        });

        return {
            tracked,
            mass: massStep,
            qTarget: tracked.qTarget,
            qdTarget: tracked.qdTarget,
            realizedTorque: massStep.realizedTorque,
            targetTorque: massStep.targetTorque,
            activations: massStep.activations,
            metabolicWatts: massStep.metabolic.totalWatts,
            trackingError: tracked.trackingError,
        };
    }

    /** Deterministic plain-data snapshot for save/restore parity. */
    save() {
        return {
            morphology: { ...this.morphology },
            dt: this.dt,
            smoothingAlpha: this.smoothingAlpha,
            maxJointVelRadS: this.maxJointVelRadS,
            stepCount: this.stepCount,
            qPrev: Array.from(this.qPrev),
            qdPrev: Array.from(this.qdPrev),
        };
    }

    /** Restore tracker state deterministically from `save()`. */
    load(snap) {
        if (!snap || typeof snap !== 'object') throw new Error('SparsePoseTracker.load: invalid snapshot');
        if (snap.morphology) this.morphology = normalizeMorphology(snap.morphology);
        if (finite(snap.dt) && snap.dt > 0) this.dt = snap.dt;
        if (finite(snap.smoothingAlpha)) this.smoothingAlpha = clamp(snap.smoothingAlpha, 0.05, 1.0);
        if (finite(snap.maxJointVelRadS) && snap.maxJointVelRadS > 0) this.maxJointVelRadS = snap.maxJointVelRadS;
        this.stepCount = Number.isInteger(snap.stepCount) ? snap.stepCount : 0;
        if (Array.isArray(snap.qPrev)) this.qPrev.set(snap.qPrev);
        if (Array.isArray(snap.qdPrev)) this.qdPrev.set(snap.qdPrev);
        return this;
    }
}

export {
    MASS_SKELETAL_DOFS,
    MASS_DOF_COUNT,
    MASS_DOF_INDEX,
    MASS_DOF_SPECS,
    WINTER_SEGMENTS,
};

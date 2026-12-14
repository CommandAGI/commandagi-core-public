/**
 * MASS-STYLE HIERARCHICAL TARGET-POSE -> ANATOMICAL MULTI-MUSCLE COORDINATION SYSTEM
 * (`core/packages/domain/world/musculoskeletal-mass.js`)
 *
 * Pure ES module — zero DOM, zero external npm dependencies, Node >= 22 & browser compatible,
 * SI units, deterministic `.save()` / `.load()`.
 *
 * Implements the two-level musculoskeletal control architecture of Lee et al. (SIGGRAPH 2019,
 * "Scalable Muscle-Actuated Human Simulation and Control" / `lsw9021/MASS`), grounded in OpenSim
 * Rajagopal/FullBody & `Super-Cognition-Labs/IHM-1` musculotendon anatomy and seamlessly aligned
 * with CommandAGI's `sim-human-state.js` (`hillForceVelocity`) and `human-biomechanics.js`
 * (`JOINT_MUSCLE_SPECS`, `WINTER_SEGMENTS`):
 *
 *   1. `OPENSIM_MUSCULOTENDON_ATLAS` (70 bilateral anatomical musculotendon units across 25
 *      whole-body skeletal DOFs, including biarticular muscles: `rectus_femoris`,
 *      `biceps_femoris_lh`, `semitendinosus`, `gastrocnemius`, `biceps_brachii`, `triceps_long`).
 *   2. `computeMuscleJacobianAndForces(q, qd, fatigue, options)`:
 *      Exact Hill-type musculotendon force-length f_L(l~), force-velocity f_V(v~), passive
 *      elastic f_P(l~), pennation cosine, fatigue derating (1 - 0.65 f_i), sparse moment-arm
 *      Jacobian J_m(q) satisfying exact virtual work r_{i,j}(q) = -d l_MT_i / d q_j, Umberger-
 *      inspired metabolic power rate (W), and per-muscle local fatigue accumulation/recovery ODE.
 *   3. Two-level `MassMuscleCoordinator`:
 *      - Level 1: Fast Target-Pose Trajectory interface (`computeDesiredTorques`) accepting
 *        `(q_des, qd_des)` from any compact pose/motion controller (`HOVER`, `PHC`, `MaskedMimic`,
 *        or `OrganicHumanMotorMLP`) with PD + anthropometric gravity compensation.
 *      - Level 2A: Analytical Sparse Projected Coordinate-Descent QP (`solveMuscleActivationsQP`)
 *        minimizing 1/2 ||W^(1/2)(J_m^T F(a) - tau*)||_2^2 + (lambda/2) ||a||_2^2, a in [0,1]^M.
 *      - Level 2B: Fast learned `MassMuscleCoordinatorMLP` (`loadCoordinatorWeights`,
 *        `predictActivations`) trained on NVIDIA GB10 GPU with optional 1-step projected
 *        torque-residual refinement.
 *      - First-order excitation-activation dynamics (tau_act = 15 ms rise, tau_deact = 50 ms fall).
 *      - Regional muscle activation & stiffening/bulge map (`getRegionalMuscleActivations`) for
 *        `VolumetricSoftTissueBody` active muscle stiffening E_eff(a) and `human-anatomy.js`
 *        dynamic pose-space bulging.
 */

import { hillForceVelocity } from './sim-human-state.js';
import { DEFAULT_HUMAN_LOOK, JOINT_MUSCLE_SPECS, WINTER_SEGMENTS } from './human-biomechanics.js';

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const finite = x => typeof x === 'number' && Number.isFinite(x);
const round4 = x => Math.round(x * 10000) / 10000;

const GRAVITY = 9.80665;
const MUSCLE_DENSITY_KG_M3 = 1059.7;
const SPECIFIC_TENSION_PA = 6.0e5; // 60 N/cm^2 (OpenSim Rajagopal standard)

// ============================================================================
// 1. Whole-Body Skeletal DOFs (25 DOFs: exact 23 ORGANIC_MOTOR_JOINTS + hip_l/r_abduct)
// ============================================================================

export const MASS_SKELETAL_DOFS = Object.freeze([
    'neck_turn',
    'neck_nod',
    'neck_lean',
    'spine_upper',
    'spine_upper_lean',
    'spine_upper_twist',
    'spine_lower',
    'spine_lower_lean',
    'spine_lower_twist',
    'shoulder_l',
    'shoulder_l_abduct',
    'elbow_l',
    'wrist_l',
    'shoulder_r',
    'shoulder_r_abduct',
    'elbow_r',
    'wrist_r',
    'hip_l',
    'hip_l_abduct',
    'knee_l',
    'ankle_l',
    'hip_r',
    'hip_r_abduct',
    'knee_r',
    'ankle_r',
]);

export const MASS_DOF_COUNT = MASS_SKELETAL_DOFS.length;

export const MASS_DOF_INDEX = Object.freeze(
    Object.fromEntries(MASS_SKELETAL_DOFS.map((name, idx) => [name, idx])),
);

/**
 * Physiological ROM limits [minRad, maxRad], reference mid-posture angle `refRad`,
 * characteristic torque normalization scale `torqueScaleNm` (aligned with `JOINT_MUSCLE_SPECS`),
 * and Level-1 PD gains (`kp`, `kd`).
 */
export const MASS_DOF_SPECS = Object.freeze({
    neck_turn:         Object.freeze({ limits: [-1.15, 1.15], ref: 0.0,  torqueScaleNm: 26,  kp: 38,  kd: 4.5, specKey: 'neck' }),
    neck_nod:          Object.freeze({ limits: [-0.55, 0.65], ref: 0.0,  torqueScaleNm: 32,  kp: 45,  kd: 5.5, specKey: 'neck' }),
    neck_lean:         Object.freeze({ limits: [-0.38, 0.38], ref: 0.0,  torqueScaleNm: 30,  kp: 42,  kd: 5.0, specKey: 'neck' }),
    spine_upper:       Object.freeze({ limits: [-0.25, 0.45], ref: 0.05, torqueScaleNm: 115, kp: 165, kd: 18.0, specKey: 'spine_thoracic' }),
    spine_upper_lean:  Object.freeze({ limits: [-0.30, 0.30], ref: 0.0,  torqueScaleNm: 110, kp: 155, kd: 16.0, specKey: 'spine_thoracic' }),
    spine_upper_twist: Object.freeze({ limits: [-0.55, 0.55], ref: 0.0,  torqueScaleNm: 85,  kp: 120, kd: 14.0, specKey: 'spine_thoracic' }),
    spine_lower:       Object.freeze({ limits: [-0.20, 0.45], ref: 0.05, torqueScaleNm: 225, kp: 280, kd: 28.0, specKey: 'spine_lumbar' }),
    spine_lower_lean:  Object.freeze({ limits: [-0.25, 0.25], ref: 0.0,  torqueScaleNm: 185, kp: 230, kd: 24.0, specKey: 'spine_lumbar' }),
    spine_lower_twist: Object.freeze({ limits: [-0.35, 0.35], ref: 0.0,  torqueScaleNm: 75,  kp: 115, kd: 13.0, specKey: 'spine_lumbar' }),
    shoulder_l:        Object.freeze({ limits: [-0.60, 2.20], ref: 0.75, torqueScaleNm: 96,  kp: 110, kd: 12.0, specKey: 'shoulder_l' }),
    shoulder_l_abduct: Object.freeze({ limits: [-0.15, 1.50], ref: 0.60, torqueScaleNm: 90,  kp: 105, kd: 11.5, specKey: 'shoulder_l' }),
    elbow_l:           Object.freeze({ limits: [0.00,  2.25], ref: 1.05, torqueScaleNm: 66,  kp: 82,  kd: 9.0,  specKey: 'elbow_l' }),
    wrist_l:           Object.freeze({ limits: [-0.80, 0.80], ref: 0.0,  torqueScaleNm: 18,  kp: 28,  kd: 3.2,  specKey: 'wrist_l' }),
    shoulder_r:        Object.freeze({ limits: [-0.60, 2.20], ref: 0.75, torqueScaleNm: 96,  kp: 110, kd: 12.0, specKey: 'shoulder_r' }),
    shoulder_r_abduct: Object.freeze({ limits: [-0.15, 1.50], ref: 0.60, torqueScaleNm: 90,  kp: 105, kd: 11.5, specKey: 'shoulder_r' }),
    elbow_r:           Object.freeze({ limits: [0.00,  2.25], ref: 1.05, torqueScaleNm: 66,  kp: 82,  kd: 9.0,  specKey: 'elbow_r' }),
    wrist_r:           Object.freeze({ limits: [-0.80, 0.80], ref: 0.0,  torqueScaleNm: 18,  kp: 28,  kd: 3.2,  specKey: 'wrist_r' }),
    hip_l:             Object.freeze({ limits: [-0.35, 1.85], ref: 0.65, torqueScaleNm: 195, kp: 260, kd: 26.0, specKey: 'hip_l' }),
    hip_l_abduct:      Object.freeze({ limits: [-0.35, 0.85], ref: 0.20, torqueScaleNm: 140, kp: 185, kd: 19.0, specKey: 'hip_l' }),
    knee_l:            Object.freeze({ limits: [0.00,  2.15], ref: 0.90, torqueScaleNm: 215, kp: 270, kd: 26.0, specKey: 'knee_l' }),
    ankle_l:           Object.freeze({ limits: [-0.55, 0.55], ref: 0.0,  torqueScaleNm: 138, kp: 190, kd: 19.0, specKey: 'ankle_l' }),
    hip_r:             Object.freeze({ limits: [-0.35, 1.85], ref: 0.65, torqueScaleNm: 195, kp: 260, kd: 26.0, specKey: 'hip_r' }),
    hip_r_abduct:      Object.freeze({ limits: [-0.35, 0.85], ref: 0.20, torqueScaleNm: 140, kp: 185, kd: 19.0, specKey: 'hip_r' }),
    knee_r:            Object.freeze({ limits: [0.00,  2.15], ref: 0.90, torqueScaleNm: 215, kp: 270, kd: 26.0, specKey: 'knee_r' }),
    ankle_r:           Object.freeze({ limits: [-0.55, 0.55], ref: 0.0,  torqueScaleNm: 138, kp: 190, kd: 19.0, specKey: 'ankle_r' }),
});

const DOF_LIMIT_LO = Float64Array.from(MASS_SKELETAL_DOFS, k => MASS_DOF_SPECS[k].limits[0]);
const DOF_LIMIT_HI = Float64Array.from(MASS_SKELETAL_DOFS, k => MASS_DOF_SPECS[k].limits[1]);
const DOF_MID = Float64Array.from(MASS_SKELETAL_DOFS, k => 0.5 * (MASS_DOF_SPECS[k].limits[0] + MASS_DOF_SPECS[k].limits[1]));
const DOF_HALF = Float64Array.from(MASS_SKELETAL_DOFS, k => 0.5 * (MASS_DOF_SPECS[k].limits[1] - MASS_DOF_SPECS[k].limits[0]));
const DOF_REF = Float64Array.from(MASS_SKELETAL_DOFS, k => MASS_DOF_SPECS[k].ref);
const DOF_TORQUE_SCALE = Float64Array.from(MASS_SKELETAL_DOFS, k => MASS_DOF_SPECS[k].torqueScaleNm);
const DOF_KP = Float64Array.from(MASS_SKELETAL_DOFS, k => MASS_DOF_SPECS[k].kp);
const DOF_KD = Float64Array.from(MASS_SKELETAL_DOFS, k => MASS_DOF_SPECS[k].kd);

// ============================================================================
// 2. OpenSim-Grounded 70-Muscle Bilateral Full-Body Atlas
// ============================================================================

/**
 * Exact angle-dependent moment arm function:
 *   r(q) = r0 * (1 + c1 * sin(q - qMid) + c2 * (cos(q - qMid) - 1))
 *
 * Exact antiderivative from qRef to q (satisfying -d(l_MT)/dq = r(q) to machine precision):
 *   DeltaL(q) = r0 * [ (1 - c2) * (q - qRef)
 *                    - c1 * (cos(q - qMid) - cos(qRef - qMid))
 *                    + c2 * (sin(q - qMid) - sin(qRef - qMid)) ]
 */
function evalMomentArmTerm(term, qVal) {
    const dqMid = qVal - term.qMid;
    return term.r0 * (1.0 + term.c1 * Math.sin(dqMid) + term.c2 * (Math.cos(dqMid) - 1.0));
}

function evalLengthDeltaTerm(term, qVal) {
    const dqMid = qVal - term.qMid;
    return term.r0 * (
        (1.0 - term.c2) * (qVal - term.qRef)
        - term.c1 * (Math.cos(dqMid) - term.cosRefMid)
        + term.c2 * (Math.sin(dqMid) - term.sinRefMid)
    );
}

/**
 * Bilateral anatomical template: each entry expands cleanly into `_l` (left, sideSign = -1)
 * and `_r` (right, sideSign = +1), producing 35 × 2 = 70 musculotendon units!
 *
 * Moment-arm sign convention:
 *   - `sideParity: 'same'`  -> identical sign for L & R (sagittal flexion/extension, limb abduction)
 *   - `sideParity: 'flip'`  -> +sideSign for lateral lean (+ = right) / ipsilateral-contralateral axial rotation
 *   - `dofTemplate` uses `{s}` replaced by `'l'` or `'r'` for bilateral limb DOFs.
 */
const BILATERAL_MUSCLE_TEMPLATES = Object.freeze([
    // ── Neck & Spine (7 bilateral pairs = 14 muscles) ────────────────────────
    {
        base: 'sternocleidomastoid', group: 'neck_spine', region: 'neck',
        fMaxN: 420, l0M: 0.145, lsM: 0.055, alpha0Rad: 0.08,
        couplings: [
            { dof: 'neck_nod',  r0:  0.036, c1: 0.08, c2: 0.04, parity: 'same' }, // flexes neck (+)
            { dof: 'neck_turn', r0: -0.038, c1: 0.05, c2: 0.04, parity: 'flip' }, // R SCM turns head left (+), L SCM turns right (-) -> -sideSign? Wait: for R (sideSign=+1), turn left is +, so parity 'neg_flip' -> +0.038!
            { dof: 'neck_lean', r0:  0.034, c1: 0.04, c2: 0.03, parity: 'flip' }, // R leans right (+), L leans left (-)
        ],
    },
    {
        base: 'splenius_capitis', group: 'neck_spine', region: 'neck',
        fMaxN: 460, l0M: 0.135, lsM: 0.045, alpha0Rad: 0.10,
        couplings: [
            { dof: 'neck_nod',  r0: -0.038, c1: -0.06, c2: 0.05, parity: 'same' }, // extends neck (-)
            { dof: 'neck_turn', r0: -0.035, c1:  0.04, c2: 0.03, parity: 'flip' }, // L turns left (+), R turns right (-)
            { dof: 'neck_lean', r0:  0.030, c1:  0.04, c2: 0.03, parity: 'flip' }, // ipsilateral lateral bend
        ],
    },
    {
        base: 'erector_spinae', group: 'neck_spine', region: 'erector_spinae',
        fMaxN: 2250, l0M: 0.165, lsM: 0.085, alpha0Rad: 0.14,
        couplings: [
            { dof: 'spine_upper',      r0: -0.052, c1: -0.08, c2: 0.06, parity: 'same' },
            { dof: 'spine_lower',      r0: -0.064, c1: -0.08, c2: 0.06, parity: 'same' },
            { dof: 'spine_upper_lean', r0:  0.032, c1:  0.03, c2: 0.02, parity: 'flip' },
            { dof: 'spine_lower_lean', r0:  0.038, c1:  0.03, c2: 0.02, parity: 'flip' },
        ],
    },
    {
        base: 'rectus_abdominis', group: 'neck_spine', region: 'rectus_abdominis',
        fMaxN: 1050, l0M: 0.210, lsM: 0.095, alpha0Rad: 0.05,
        couplings: [
            { dof: 'spine_upper',      r0: 0.062, c1: 0.06, c2: 0.04, parity: 'same' },
            { dof: 'spine_lower',      r0: 0.074, c1: 0.06, c2: 0.04, parity: 'same' },
            { dof: 'spine_upper_lean', r0: 0.020, c1: 0.02, c2: 0.02, parity: 'flip' },
        ],
    },
    {
        base: 'external_oblique', group: 'neck_spine', region: 'obliques',
        fMaxN: 920, l0M: 0.160, lsM: 0.075, alpha0Rad: 0.12,
        couplings: [
            { dof: 'spine_upper',       r0: 0.038, c1: 0.05, c2: 0.03, parity: 'same' },
            { dof: 'spine_lower',       r0: 0.032, c1: 0.04, c2: 0.03, parity: 'same' },
            { dof: 'spine_upper_lean',  r0: 0.068, c1: 0.04, c2: 0.03, parity: 'flip' },
            { dof: 'spine_lower_lean',  r0: 0.048, c1: 0.04, c2: 0.03, parity: 'flip' },
            { dof: 'spine_upper_twist', r0: 0.074, c1: 0.05, c2: 0.03, parity: 'flip' }, // R ext oblique twists torso left (+)
            { dof: 'spine_lower_twist', r0: 0.036, c1: 0.04, c2: 0.03, parity: 'flip' },
        ],
    },
    {
        base: 'internal_oblique', group: 'neck_spine', region: 'obliques',
        fMaxN: 840, l0M: 0.145, lsM: 0.065, alpha0Rad: 0.14,
        couplings: [
            { dof: 'spine_upper',       r0:  0.022, c1: 0.04, c2: 0.03, parity: 'same' },
            { dof: 'spine_lower',       r0:  0.048, c1: 0.05, c2: 0.03, parity: 'same' },
            { dof: 'spine_upper_lean',  r0:  0.040, c1: 0.04, c2: 0.03, parity: 'flip' },
            { dof: 'spine_lower_lean',  r0:  0.062, c1: 0.04, c2: 0.03, parity: 'flip' },
            { dof: 'spine_upper_twist', r0: -0.042, c1: 0.04, c2: 0.03, parity: 'flip' }, // L int oblique twists torso left (+)
            { dof: 'spine_lower_twist', r0: -0.068, c1: 0.05, c2: 0.03, parity: 'flip' },
        ],
    },
    {
        base: 'quadratus_lumborum', group: 'neck_spine', region: 'erector_spinae',
        fMaxN: 760, l0M: 0.115, lsM: 0.045, alpha0Rad: 0.12,
        couplings: [
            { dof: 'spine_lower',      r0: -0.042, c1: -0.05, c2: 0.04, parity: 'same' },
            { dof: 'spine_lower_lean', r0:  0.068, c1:  0.05, c2: 0.03, parity: 'flip' },
        ],
    },
    {
        base: 'multifidus', group: 'neck_spine', region: 'erector_spinae',
        fMaxN: 1650, l0M: 0.105, lsM: 0.045, alpha0Rad: 0.18,
        couplings: [
            { dof: 'spine_lower',       r0: -0.056, c1: -0.06, c2: 0.04, parity: 'same' },
            { dof: 'spine_lower_twist', r0:  0.038, c1:  0.04, c2: 0.03, parity: 'flip' },
        ],
    },
    {
        base: 'longissimus_thoracis', group: 'neck_spine', region: 'erector_spinae',
        fMaxN: 1450, l0M: 0.140, lsM: 0.065, alpha0Rad: 0.14,
        couplings: [
            { dof: 'spine_upper',      r0: -0.054, c1: -0.06, c2: 0.04, parity: 'same' },
            { dof: 'spine_upper_lean', r0:  0.036, c1:  0.04, c2: 0.03, parity: 'flip' },
        ],
    },

    // ── Shoulder Girdle & Arm (15 bilateral pairs = 30 muscles) ──────────────
    {
        base: 'trapezius_upper', group: 'shoulder_arm', region: 'trapezius',
        fMaxN: 620, l0M: 0.135, lsM: 0.055, alpha0Rad: 0.10,
        couplings: [
            { dof: 'neck_nod',            r0: -0.022, c1: -0.04, c2: 0.03, parity: 'same' },
            { dof: 'neck_lean',           r0:  0.028, c1:  0.03, c2: 0.02, parity: 'flip' },
            { dof: 'shoulder_{s}_abduct', r0:  0.026, c1:  0.10, c2: 0.05, parity: 'same' },
        ],
    },
    {
        base: 'trapezius_mid', group: 'shoulder_arm', region: 'trapezius',
        fMaxN: 680, l0M: 0.125, lsM: 0.050, alpha0Rad: 0.11,
        couplings: [
            { dof: 'spine_upper',      r0: -0.030, c1: -0.05, c2: 0.03, parity: 'same' },
            { dof: 'spine_upper_lean', r0:  0.024, c1:  0.03, c2: 0.02, parity: 'flip' },
            { dof: 'shoulder_{s}',     r0: -0.018, c1: -0.06, c2: 0.04, parity: 'same' },
        ],
    },
    {
        base: 'serratus_anterior', group: 'shoulder_arm', region: 'serratus',
        fMaxN: 720, l0M: 0.145, lsM: 0.055, alpha0Rad: 0.09,
        couplings: [
            { dof: 'shoulder_{s}',        r0: 0.028, c1: 0.12, c2: 0.06, parity: 'same' },
            { dof: 'shoulder_{s}_abduct', r0: 0.030, c1: 0.12, c2: 0.05, parity: 'same' },
        ],
    },
    {
        base: 'pectoralis_major_clav', group: 'shoulder_arm', region: 'pectoralis',
        fMaxN: 780, l0M: 0.155, lsM: 0.060, alpha0Rad: 0.11,
        couplings: [
            { dof: 'shoulder_{s}',        r0:  0.046, c1: -0.10, c2: 0.08, parity: 'same' },
            { dof: 'shoulder_{s}_abduct', r0: -0.024, c1:  0.06, c2: 0.04, parity: 'same' },
        ],
    },
    {
        base: 'pectoralis_major_stern', group: 'shoulder_arm', region: 'pectoralis',
        fMaxN: 1080, l0M: 0.165, lsM: 0.070, alpha0Rad: 0.13,
        couplings: [
            { dof: 'shoulder_{s}',        r0: -0.022, c1: -0.08, c2: 0.06, parity: 'same' },
            { dof: 'shoulder_{s}_abduct', r0: -0.048, c1:  0.08, c2: 0.06, parity: 'same' },
        ],
    },
    {
        base: 'latissimus_dorsi', group: 'shoulder_arm', region: 'latissimus',
        fMaxN: 1380, l0M: 0.230, lsM: 0.115, alpha0Rad: 0.10,
        couplings: [
            { dof: 'shoulder_{s}',        r0: -0.048, c1: -0.10, c2: 0.07, parity: 'same' },
            { dof: 'shoulder_{s}_abduct', r0: -0.044, c1:  0.08, c2: 0.05, parity: 'same' },
            { dof: 'spine_upper',         r0: -0.016, c1: -0.04, c2: 0.03, parity: 'same' },
        ],
    },
    {
        base: 'deltoid_ant', group: 'shoulder_arm', region: 'deltoid',
        fMaxN: 1160, l0M: 0.135, lsM: 0.075, alpha0Rad: 0.22,
        couplings: [
            { dof: 'shoulder_{s}',        r0: 0.044, c1: 0.08, c2: 0.08, parity: 'same' },
            { dof: 'shoulder_{s}_abduct', r0: 0.024, c1: 0.10, c2: 0.06, parity: 'same' },
        ],
    },
    {
        base: 'deltoid_mid', group: 'shoulder_arm', region: 'deltoid',
        fMaxN: 1350, l0M: 0.125, lsM: 0.085, alpha0Rad: 0.28,
        couplings: [
            { dof: 'shoulder_{s}_abduct', r0: 0.046, c1: 0.12, c2: 0.08, parity: 'same' },
            { dof: 'shoulder_{s}',        r0: 0.010, c1: 0.05, c2: 0.04, parity: 'same' },
        ],
    },
    {
        base: 'deltoid_post', group: 'shoulder_arm', region: 'deltoid',
        fMaxN: 880, l0M: 0.145, lsM: 0.070, alpha0Rad: 0.18,
        couplings: [
            { dof: 'shoulder_{s}',        r0: -0.042, c1: -0.08, c2: 0.07, parity: 'same' },
            { dof: 'shoulder_{s}_abduct', r0:  0.014, c1:  0.06, c2: 0.04, parity: 'same' },
        ],
    },
    {
        base: 'biceps_brachii', group: 'shoulder_arm', region: 'biceps', biarticular: true,
        fMaxN: 920, l0M: 0.145, lsM: 0.195, alpha0Rad: 0.06,
        couplings: [
            { dof: 'shoulder_{s}', r0: 0.028, c1:  0.08, c2: 0.05, parity: 'same' }, // shoulder flexor
            { dof: 'elbow_{s}',    r0: 0.044, c1:  0.14, c2: 0.12, parity: 'same' }, // elbow flexor (peaks mid-flexion)
        ],
    },
    {
        base: 'brachialis', group: 'shoulder_arm', region: 'biceps',
        fMaxN: 1140, l0M: 0.105, lsM: 0.055, alpha0Rad: 0.18,
        couplings: [
            { dof: 'elbow_{s}', r0: 0.036, c1: 0.10, c2: 0.10, parity: 'same' },
        ],
    },
    {
        base: 'triceps_long', group: 'shoulder_arm', region: 'triceps', biarticular: true,
        fMaxN: 950, l0M: 0.155, lsM: 0.165, alpha0Rad: 0.21,
        couplings: [
            { dof: 'shoulder_{s}',        r0: -0.030, c1: -0.06, c2: 0.05, parity: 'same' }, // shoulder extensor
            { dof: 'shoulder_{s}_abduct', r0: -0.016, c1:  0.05, c2: 0.03, parity: 'same' }, // mild adductor
            { dof: 'elbow_{s}',           r0: -0.034, c1: -0.08, c2: 0.08, parity: 'same' }, // elbow extensor
        ],
    },
    {
        base: 'triceps_lat', group: 'shoulder_arm', region: 'triceps',
        fMaxN: 1320, l0M: 0.115, lsM: 0.105, alpha0Rad: 0.24,
        couplings: [
            { dof: 'elbow_{s}', r0: -0.035, c1: -0.08, c2: 0.08, parity: 'same' },
        ],
    },
    {
        base: 'wrist_flexors', group: 'shoulder_arm', region: 'forearm',
        fMaxN: 1080, l0M: 0.072, lsM: 0.185, alpha0Rad: 0.17,
        couplings: [
            { dof: 'wrist_{s}', r0: 0.022, c1: 0.06, c2: 0.05, parity: 'same' },
        ],
    },
    {
        base: 'wrist_extensors', group: 'shoulder_arm', region: 'forearm',
        fMaxN: 950, l0M: 0.075, lsM: 0.195, alpha0Rad: 0.15,
        couplings: [
            { dof: 'wrist_{s}', r0: -0.021, c1: -0.06, c2: 0.05, parity: 'same' },
        ],
    },

    // ── Hip, Knee & Ankle (13 bilateral pairs = 26 muscles) ──────────────────
    {
        base: 'iliopsoas', group: 'lower_limb', region: 'hip_flexors',
        fMaxN: 2480, l0M: 0.145, lsM: 0.115, alpha0Rad: 0.18,
        couplings: [
            { dof: 'hip_{s}',        r0:  0.056, c1:  0.08, c2: 0.06, parity: 'same' }, // strong hip flexor (+)
            { dof: 'hip_{s}_abduct', r0: -0.014, c1:  0.04, c2: 0.03, parity: 'same' },
        ],
    },
    {
        base: 'gluteus_maximus', group: 'lower_limb', region: 'gluteus',
        fMaxN: 2900, l0M: 0.165, lsM: 0.135, alpha0Rad: 0.26,
        couplings: [
            { dof: 'hip_{s}',        r0: -0.068, c1: -0.10, c2: 0.08, parity: 'same' }, // primary hip extensor (-)
            { dof: 'hip_{s}_abduct', r0:  0.022, c1:  0.05, c2: 0.04, parity: 'same' },
        ],
    },
    {
        base: 'gluteus_medius', group: 'lower_limb', region: 'gluteus',
        fMaxN: 2450, l0M: 0.105, lsM: 0.075, alpha0Rad: 0.30,
        couplings: [
            { dof: 'hip_{s}_abduct', r0:  0.058, c1: 0.08, c2: 0.06, parity: 'same' }, // primary hip abductor (+)
            { dof: 'hip_{s}',        r0: -0.014, c1: 0.04, c2: 0.03, parity: 'same' },
        ],
    },
    {
        base: 'adductor_magnus', group: 'lower_limb', region: 'adductors',
        fMaxN: 1900, l0M: 0.155, lsM: 0.125, alpha0Rad: 0.21,
        couplings: [
            { dof: 'hip_{s}_abduct', r0: -0.066, c1: -0.08, c2: 0.06, parity: 'same' }, // primary hip adductor (-)
            { dof: 'hip_{s}',        r0: -0.034, c1: -0.06, c2: 0.05, parity: 'same' }, // assists hip extension (-)
        ],
    },
    {
        base: 'rectus_femoris', group: 'lower_limb', region: 'quadriceps', biarticular: true,
        fMaxN: 1580, l0M: 0.155, lsM: 0.310, alpha0Rad: 0.24,
        couplings: [
            { dof: 'hip_{s}',  r0:  0.048, c1:  0.08, c2: 0.06, parity: 'same' }, // hip flexor (+)
            { dof: 'knee_{s}', r0: -0.050, c1: -0.10, c2: 0.10, parity: 'same' }, // knee extensor (-)
        ],
    },
    {
        base: 'vastus_lateralis', group: 'lower_limb', region: 'quadriceps',
        fMaxN: 3050, l0M: 0.125, lsM: 0.155, alpha0Rad: 0.28,
        couplings: [
            { dof: 'knee_{s}', r0: -0.048, c1: -0.10, c2: 0.10, parity: 'same' }, // primary knee extensor (-)
        ],
    },
    {
        base: 'vastus_medialis', group: 'lower_limb', region: 'quadriceps',
        fMaxN: 2300, l0M: 0.118, lsM: 0.135, alpha0Rad: 0.32,
        couplings: [
            { dof: 'knee_{s}', r0: -0.046, c1: -0.08, c2: 0.09, parity: 'same' },
        ],
    },
    {
        base: 'biceps_femoris_lh', group: 'lower_limb', region: 'hamstrings', biarticular: true,
        fMaxN: 1320, l0M: 0.150, lsM: 0.320, alpha0Rad: 0.20,
        couplings: [
            { dof: 'hip_{s}',  r0: -0.062, c1: -0.08, c2: 0.06, parity: 'same' }, // hip extensor (-)
            { dof: 'knee_{s}', r0:  0.042, c1:  0.10, c2: 0.08, parity: 'same' }, // knee flexor (+)
        ],
    },
    {
        base: 'semitendinosus', group: 'lower_limb', region: 'hamstrings', biarticular: true,
        fMaxN: 1180, l0M: 0.175, lsM: 0.265, alpha0Rad: 0.22,
        couplings: [
            { dof: 'hip_{s}',  r0: -0.058, c1: -0.08, c2: 0.06, parity: 'same' }, // hip extensor (-)
            { dof: 'knee_{s}', r0:  0.046, c1:  0.10, c2: 0.08, parity: 'same' }, // knee flexor (+)
        ],
    },
    {
        base: 'gastrocnemius', group: 'lower_limb', region: 'calves', biarticular: true,
        fMaxN: 2050, l0M: 0.098, lsM: 0.385, alpha0Rad: 0.26,
        couplings: [
            { dof: 'knee_{s}',  r0:  0.032, c1:  0.08, c2: 0.06, parity: 'same' }, // knee flexor (+)
            { dof: 'ankle_{s}', r0: -0.048, c1: -0.08, c2: 0.06, parity: 'same' }, // ankle plantarflexor (-)
        ],
    },
    {
        base: 'soleus', group: 'lower_limb', region: 'calves',
        fMaxN: 3600, l0M: 0.060, lsM: 0.250, alpha0Rad: 0.42,
        couplings: [
            { dof: 'ankle_{s}', r0: -0.046, c1: -0.06, c2: 0.05, parity: 'same' }, // primary plantarflexor (-)
        ],
    },
    {
        base: 'tibialis_anterior', group: 'lower_limb', region: 'tibialis',
        fMaxN: 1700, l0M: 0.082, lsM: 0.225, alpha0Rad: 0.16,
        couplings: [
            { dof: 'ankle_{s}', r0: 0.044, c1: 0.08, c2: 0.05, parity: 'same' }, // ankle dorsiflexor (+)
        ],
    },
    {
        base: 'peroneus_longus', group: 'lower_limb', region: 'calves',
        fMaxN: 1100, l0M: 0.065, lsM: 0.310, alpha0Rad: 0.24,
        couplings: [
            { dof: 'ankle_{s}', r0: -0.025, c1: -0.05, c2: 0.04, parity: 'same' }, // assists plantarflexion (-)
        ],
    },
]);

function buildOpenSimAtlas() {
    const units = [];
    for (const tpl of BILATERAL_MUSCLE_TEMPLATES) {
        for (const side of ['l', 'r']) {
            const sideSign = side === 'r' ? 1 : -1;
            const couplings = tpl.couplings.map(c => {
                const dof = c.dof.replace('{s}', side);
                const dofIdx = MASS_DOF_INDEX[dof];
                if (dofIdx === undefined) throw new Error(`Unknown skeletal DOF in atlas: ${dof}`);
                // Exact anatomical parity:
                // - 'same': symmetric flexion/extension/abduction
                // - 'flip': right=+1, left=-1
                // Special check: sternocleidomastoid is contralateral rotator (R SCM turns head LEFT = +),
                // so in template we store r0 = -0.038 for splenius (ipsilateral) and flip for SCM:
                let r0 = c.parity === 'flip' ? c.r0 * sideSign : c.r0;
                if (tpl.base === 'sternocleidomastoid' && dof === 'neck_turn') {
                    // Contralateral rotation: right SCM (sideSign=+1) rotates head LEFT (+), left SCM rotates RIGHT (-)
                    r0 = Math.abs(c.r0) * sideSign;
                }
                const qMid = DOF_MID[dofIdx];
                const qRef = DOF_REF[dofIdx];
                return Object.freeze({
                    dof,
                    dofIdx,
                    r0,
                    c1: c.c1,
                    c2: c.c2,
                    qMid,
                    qRef,
                    cosRefMid: Math.cos(qRef - qMid),
                    sinRefMid: Math.sin(qRef - qMid),
                });
            });

            const cosA0 = Math.cos(tpl.alpha0Rad);
            const sinA0 = Math.sin(tpl.alpha0Rad);
            const thicknessM = tpl.l0M * sinA0;
            const lMtRefM = tpl.lsM + tpl.l0M * cosA0;
            const pcsaM2 = tpl.fMaxN / SPECIFIC_TENSION_PA;
            const massKg = MUSCLE_DENSITY_KG_M3 * pcsaM2 * tpl.l0M;

            // Count distinct anatomical joints spanned (shoulder flexion+abduct = 1 joint)
            const jointRoots = new Set(couplings.map(c => c.dof.replace(/_(abduct|turn|nod|lean|twist)$/, '')));
            const isBiarticular = Boolean(tpl.biarticular) || jointRoots.size >= 2;

            units.push(Object.freeze({
                index: units.length,
                name: `${tpl.base}_${side}`,
                base: tpl.base,
                side,
                group: tpl.group,
                region: tpl.region,
                biarticular: isBiarticular,
                joints: Object.freeze(couplings.map(c => c.dof)),
                fMaxN: tpl.fMaxN,
                l0M: tpl.l0M,
                lsM: tpl.lsM,
                alpha0Rad: tpl.alpha0Rad,
                thicknessM,
                lMtRefM,
                vMaxMS: 10.0 * tpl.l0M,
                massKg,
                couplings: Object.freeze(couplings),
                momentArm: (dofName, qVal) => {
                    const term = couplings.find(c => c.dof === dofName);
                    return term ? evalMomentArmTerm(term, qVal) : 0;
                },
            }));
        }
    }
    return Object.freeze(units);
}

/**
 * 70 anatomically grounded bilateral musculotendon units spanning all 25 whole-body skeletal DOFs.
 */
export const OPENSIM_MUSCULOTENDON_ATLAS = buildOpenSimAtlas();
export const MASS_MUSCLE_COUNT = OPENSIM_MUSCULOTENDON_ATLAS.length;
export const MASS_MUSCLE_INDEX = Object.freeze(
    Object.fromEntries(OPENSIM_MUSCULOTENDON_ATLAS.map((m, idx) => [m.name, idx])),
);

/**
 * Canonical anatomical surface regions exported by `getRegionalMuscleActivations()`
 * to drive `VolumetricSoftTissueBody` active muscle stiffening E_eff(a) and
 * `human-anatomy.js` dynamic pose-space muscle bulging.
 */
export const MASS_ANATOMICAL_REGIONS = Object.freeze([
    'deltoid',
    'pectoralis',
    'biceps',
    'triceps',
    'rectus_abdominis',
    'obliques',
    'gluteus',
    'quadriceps',
    'hamstrings',
    'calves',
    'erector_spinae',
    'neck',
    'trapezius',
    'latissimus',
    'serratus',
    'forearm',
    'hip_flexors',
    'adductors',
    'tibialis',
]);

// ============================================================================
// 3. Input Vector Normalization Helpers (Accept Arrays, Float64Arrays, or Named Maps)
// ============================================================================

/** Convert a pose/velocity/torque map or typed array into a Float64Array(MASS_DOF_COUNT). */
export function toDofVector(input, fill = 0, out = null) {
    const vec = out ?? new Float64Array(MASS_DOF_COUNT);
    if (input == null) {
        vec.fill(fill);
        return vec;
    }
    if (ArrayBuffer.isView(input) || Array.isArray(input)) {
        const n = Math.min(MASS_DOF_COUNT, input.length);
        for (let j = 0; j < n; j++) vec[j] = finite(input[j]) ? input[j] : fill;
        for (let j = n; j < MASS_DOF_COUNT; j++) vec[j] = fill;
        return vec;
    }
    vec.fill(fill);
    // Support both exact MASS_SKELETAL_DOFS keys and legacy JOINT_MUSCLE_SPECS aliases
    for (let j = 0; j < MASS_DOF_COUNT; j++) {
        const key = MASS_SKELETAL_DOFS[j];
        if (finite(input[key])) {
            vec[j] = input[key];
        } else if (key === 'spine_upper' && finite(input.spine_thoracic)) {
            vec[j] = input.spine_thoracic;
        } else if (key === 'spine_lower' && finite(input.spine_lumbar)) {
            vec[j] = input.spine_lumbar;
        } else if (key === 'neck_nod' && finite(input.neck)) {
            vec[j] = input.neck;
        }
    }
    return vec;
}

/** Convert a per-muscle fatigue/activation scalar, array, or map into Float64Array(MASS_MUSCLE_COUNT). */
export function toMuscleVector(input, fill = 0, out = null) {
    const vec = out ?? new Float64Array(MASS_MUSCLE_COUNT);
    if (input == null) {
        vec.fill(fill);
        return vec;
    }
    if (typeof input === 'number') {
        vec.fill(finite(input) ? input : fill);
        return vec;
    }
    if (ArrayBuffer.isView(input) || Array.isArray(input)) {
        const n = Math.min(MASS_MUSCLE_COUNT, input.length);
        for (let i = 0; i < n; i++) vec[i] = finite(input[i]) ? input[i] : fill;
        for (let i = n; i < MASS_MUSCLE_COUNT; i++) vec[i] = fill;
        return vec;
    }
    vec.fill(fill);
    for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
        const m = OPENSIM_MUSCULOTENDON_ATLAS[i];
        if (finite(input[m.name])) vec[i] = input[m.name];
        else if (finite(input[m.base])) vec[i] = input[m.base];
        else if (finite(input[m.region])) vec[i] = input[m.region];
    }
    return vec;
}

/** Convert a DOF Float64Array back to a plain `{ [dofName]: value }` object. */
export function dofVectorToMap(vec) {
    const out = {};
    for (let j = 0; j < MASS_DOF_COUNT; j++) out[MASS_SKELETAL_DOFS[j]] = vec[j];
    return out;
}

/** Convert a muscle Float64Array back to a plain `{ [muscleName]: value }` object. */
export function muscleVectorToMap(vec) {
    const out = {};
    for (let i = 0; i < MASS_MUSCLE_COUNT; i++) out[OPENSIM_MUSCULOTENDON_ATLAS[i].name] = vec[i];
    return out;
}

// ============================================================================
// 4. Exact Hill-Type Musculotendon Curves, Jacobian & Metabolic Power
// ============================================================================

/** Thelen (2003) / OpenSim Gaussian active force-length curve f_L(lNorm). Peak 1.0 at lNorm = 1.0. */
export function hillFiberForceLength(lNorm, gamma = 0.45) {
    const d = lNorm - 1.0;
    return clamp(Math.exp(-(d * d) / gamma), 0.05, 1.0);
}

/** Thelen (2003) / Millard (2013) exponential parallel passive elastic force-length curve f_P(lNorm). */
export function hillFiberPassiveForce(lNorm, kP = 4.0, eps0 = 0.75, lOnset = 1.05, passiveGain = 0.25) {
    if (lNorm <= lOnset) return 0.0;
    const denom = Math.exp(kP) - 1.0;
    const val = passiveGain * (Math.exp((kP * (lNorm - lOnset)) / eps0) - 1.0) / denom;
    return clamp(val, 0.0, 0.85);
}

/**
 * Exact Hill-type musculotendon state, forces, and moment-arm Jacobian J_m(q) in R^(M x D).
 *
 * Guarantees exact virtual-work consistency:
 *   r_{i,j}(q) = -d l_MT_i(q) / d q_j
 *   tau_realized(a) = J_m(q)^T ( F_passive(q) + diag(F_act_max(q, qd, f)) * a )
 *
 * @param {Float64Array|Array|object} q Joint angles (rad)
 * @param {Float64Array|Array|object} [qd] Joint angular velocities (rad/s)
 * @param {number|Float64Array|Array|object} [fatigue] Local muscle fatigue f_i in [0, 1]
 * @param {object} [options] `{ strengthScale?, eccentricMax?, fatigueScale? }`
 */
export function computeMuscleJacobianAndForces(q, qd = null, fatigue = 0, options = {}) {
    const qVec = toDofVector(q, 0);
    const qdVec = toDofVector(qd, 0);
    const fatVec = toMuscleVector(fatigue, 0);

    const strengthScale = finite(options.strengthScale) && options.strengthScale > 0 ? options.strengthScale : 1.0;
    const eccentricMax = finite(options.eccentricMax) ? options.eccentricMax : 1.3;
    const fatigueScale = finite(options.fatigueScale) ? options.fatigueScale : 0.65;

    const M = MASS_MUSCLE_COUNT;
    const D = MASS_DOF_COUNT;

    // Dense J_m in row-major M x D (plus sparse couplings for O(nnz) torque evaluation!)
    const Jm = new Float64Array(M * D);
    const lMt = new Float64Array(M);
    const lFiber = new Float64Array(M);
    const lNorm = new Float64Array(M);
    const vShort = new Float64Array(M);
    const vNorm = new Float64Array(M);
    const cosAlpha = new Float64Array(M);
    const fL = new Float64Array(M);
    const fV = new Float64Array(M);
    const fP = new Float64Array(M);
    const fPassive = new Float64Array(M);
    const fActMax = new Float64Array(M);
    const passiveTorque = new Float64Array(D);

    // Sparse active torque-effectiveness entries (A_{j,i} = Jm[i,j] * fActMax[i])
    const sparseCount = new Int32Array(M);
    const sparseDof = new Int32Array(M * 6);
    const sparseR = new Float64Array(M * 6);
    const sparseA = new Float64Array(M * 6);

    for (let i = 0; i < M; i++) {
        const m = OPENSIM_MUSCULOTENDON_ATLAS[i];
        const cList = m.couplings;
        const nC = cList.length;
        sparseCount[i] = nC;

        let deltaL = 0.0;
        let dlMtDt = 0.0;
        const rowOff = i * D;
        const spOff = i * 6;

        for (let k = 0; k < nC; k++) {
            const term = cList[k];
            const j = term.dofIdx;
            const qj = qVec[j];
            const r = evalMomentArmTerm(term, qj);
            deltaL += evalLengthDeltaTerm(term, qj);
            dlMtDt -= r * qdVec[j];
            Jm[rowOff + j] = r;
            sparseDof[spOff + k] = j;
            sparseR[spOff + k] = r;
        }

        // Rigid-tendon geometric pennation kinematics
        const lMtVal = m.lMtRefM - deltaL;
        const lPar = Math.max(0.35 * m.l0M, lMtVal - m.lsM);
        const lf = Math.hypot(lPar, m.thicknessM);
        const ca = lPar / lf;
        const ln = clamp(lf / m.l0M, 0.40, 1.80);

        // Shortening velocity (>0 concentric shortening, <0 eccentric lengthening)
        const vs = -dlMtDt / Math.max(ca, 0.30);
        const vn = clamp(vs / m.vMaxMS, -1.5, 1.2);

        const flVal = hillFiberForceLength(ln);
        const fvVal = hillForceVelocity(vn, eccentricMax);
        const fpVal = hillFiberPassiveForce(ln);

        const fMaxEff = m.fMaxN * strengthScale;
        const fat = clamp(fatVec[i], 0.0, 0.98);
        const fatFactor = clamp(1.0 - fatigueScale * fat, 0.22, 1.0);

        const fpForce = fMaxEff * fpVal * ca;
        const faMax = fMaxEff * fatFactor * flVal * fvVal * ca;

        lMt[i] = lMtVal;
        lFiber[i] = lf;
        lNorm[i] = ln;
        vShort[i] = vs;
        vNorm[i] = vn;
        cosAlpha[i] = ca;
        fL[i] = flVal;
        fV[i] = fvVal;
        fP[i] = fpVal;
        fPassive[i] = fpForce;
        fActMax[i] = faMax;

        for (let k = 0; k < nC; k++) {
            const j = sparseDof[spOff + k];
            const r = sparseR[spOff + k];
            passiveTorque[j] += r * fpForce;
            sparseA[spOff + k] = r * faMax;
        }
    }

    return {
        M,
        D,
        q: qVec,
        qd: qdVec,
        fatigue: fatVec,
        Jm,
        lMt,
        lFiber,
        lNorm,
        vShort,
        vNorm,
        cosAlpha,
        fL,
        fV,
        fP,
        fPassive,
        fActMax,
        passiveTorque,
        sparseCount,
        sparseDof,
        sparseR,
        sparseA,
    };
}

/**
 * Exact realized joint torque vector:
 *   tau = J_m(q)^T ( F_passive(q) + diag(F_act_max(q, qd, f)) * a )
 */
export function computeRealizedTorques(muscleState, activations, out = null) {
    const D = muscleState.D;
    const M = muscleState.M;
    const tau = out ?? new Float64Array(D);
    for (let j = 0; j < D; j++) tau[j] = muscleState.passiveTorque[j];

    const spCount = muscleState.sparseCount;
    const spDof = muscleState.sparseDof;
    const spA = muscleState.sparseA;

    for (let i = 0; i < M; i++) {
        const a = clamp(activations[i], 0.0, 1.0);
        if (a === 0.0) continue;
        const nC = spCount[i];
        const spOff = i * 6;
        for (let k = 0; k < nC; k++) {
            tau[spDof[spOff + k]] += spA[spOff + k] * a;
        }
    }
    return tau;
}

/**
 * Umberger-inspired whole-body & per-muscle metabolic power rate (Watts).
 * Sums activation/maintenance heat, shortening/lengthening heat, and positive mechanical work.
 */
export function computeMetabolicPower(muscleState, activations, options = {}) {
    const M = muscleState.M;
    const perMuscleW = new Float64Array(M);
    const basalW = finite(options.basalWatts) ? options.basalWatts : 78.0;
    let activeTotalW = 0.0;
    let mechanicalTotalW = 0.0;
    let heatTotalW = 0.0;

    for (let i = 0; i < M; i++) {
        const m = OPENSIM_MUSCULOTENDON_ATLAS[i];
        const a = clamp(activations[i], 0.0, 1.0);
        const fl = muscleState.fL[i];
        const vn = muscleState.vNorm[i];
        const vs = muscleState.vShort[i];
        const fAct = muscleState.fActMax[i] * a;

        // Activation + maintenance heat rate (Umberger 2003 blended 50% fast-twitch)
        const hAM = m.massKg * (40.0 * a + 75.0 * a * a) * (0.4 + 0.6 * fl);
        // Shortening / lengthening heat rate
        const hSL = vn >= 0.0
            ? m.massKg * 150.0 * a * vn
            : m.massKg * 45.0 * a * (-vn);
        // Concentric mechanical work rate
        const wMech = Math.max(0.0, fAct * vs);
        const totalI = Math.max(0.0, hAM + hSL + wMech);

        perMuscleW[i] = totalI;
        activeTotalW += totalI;
        mechanicalTotalW += wMech;
        heatTotalW += hAM + hSL;
    }

    return {
        totalWatts: basalW + activeTotalW,
        activeWatts: activeTotalW,
        basalWatts: basalW,
        mechanicalWatts: mechanicalTotalW,
        heatWatts: heatTotalW,
        perMuscleWatts: perMuscleW,
    };
}

/**
 * Per-muscle local fatigue accumulation / aerobic recovery ODE (Rohmert supra-threshold model,
 * matching `human-biomechanics.js` recovery/fatigue physics).
 */
export function stepMuscleFatigue(fatigue, activations, dt, options = {}) {
    const aCrit = finite(options.aCrit) ? options.aCrit : 0.15;
    const fatRate = finite(options.fatRate) ? options.fatRate : 0.055;
    const recRate = finite(options.recRate) ? options.recRate : 0.015;
    const h = Math.max(0.0, dt);

    for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
        const a = clamp(activations[i], 0.0, 1.0);
        const f = clamp(fatigue[i], 0.0, 0.95);
        let df = 0.0;
        if (a > aCrit) {
            df = fatRate * Math.pow(a - aCrit, 1.25) * (1.0 - f);
        } else {
            const restFrac = 1.0 - a / Math.max(0.01, aCrit);
            df = -recRate * restFrac * f;
        }
        fatigue[i] = clamp(f + df * h, 0.0, 0.95);
    }
    return fatigue;
}

/**
 * First-order asymmetric excitation-activation dynamics (Thelen 2003 / `sim-human-state.js`):
 *   tau_act * da/dt + a = u   (tau_act = 15 ms rise, tau_deact = 50 ms fall)
 */
export function stepActivationDynamics(activations, excitations, dt, options = {}) {
    const tauAct = finite(options.tauAct) && options.tauAct > 0 ? options.tauAct : 0.015;
    const tauDeact = finite(options.tauDeact) && options.tauDeact > 0 ? options.tauDeact : 0.050;
    const h = Math.max(0.0, dt);
    if (h === 0) return activations;

    for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
        const u = clamp(excitations[i], 0.0, 1.0);
        const a = clamp(activations[i], 0.0, 1.0);
        const tau = u > a ? tauAct : tauDeact;
        // Exact exponential integration (unconditionally stable for any dt!)
        const alpha = 1.0 - Math.exp(-h / tau);
        activations[i] = clamp(a + (u - a) * alpha, 0.0, 1.0);
    }
    return activations;
}

// ============================================================================
// 5. Level 2A: Analytical Sparse Projected Coordinate-Descent QP Solver
// ============================================================================

/**
 * Exact bounded convex QP solver for muscle activation sharing:
 *   min_{a in [0, 1]^M}  1/2 || W^(1/2) ( tau_p + A * a - tau* ) ||_2^2 + (lambda / 2) || a ||_2^2
 *
 * Uses O(nnz) Sparse Projected Coordinate Descent (exact 1D Newton-projected steps per muscle)
 * with normalized joint torque weighting W_j = 1 / torqueScaleNm_j^2.
 * Typical solve time in Node: ~0.02 - 0.06 ms for 50 sweeps!
 *
 * @param {object} muscleState Output of `computeMuscleJacobianAndForces`
 * @param {Float64Array|Array|object} targetTorques Desired joint torques tau* (N·m)
 * @param {object} [options] `{ lambda?, iterations?, warmStart?, weights?, coContraction? }`
 */
export function solveMuscleActivationsQP(muscleState, targetTorques, options = {}) {
    return refineActivations(muscleState,targetTorques,options,null);
}

// Public QP results own their arrays. Inference only needs activations and
// can reuse private model scratch space across successive synchronous calls.
function refineActivations(muscleState,targetTorques,options,scratch) {
    const D = muscleState.D;
    const M = muscleState.M;
    const tauStar = scratch?.tau ?? toDofVector(targetTorques, 0);
    const lambda = finite(options.lambda) && options.lambda >= 0 ? options.lambda : 3.0e-4;
    const iterations = Math.max(1, Math.round(options.iterations ?? 60));
    const coContraction = clamp(options.coContraction ?? 0.0, 0.0, 0.35);

    const w = scratch?.w ?? new Float64Array(D);
    if (options.weights) {
        const wIn = toDofVector(options.weights, 1);
        for (let j = 0; j < D; j++) w[j] = Math.max(1e-12, wIn[j]);
    } else {
        for (let j = 0; j < D; j++) {
            const s = DOF_TORQUE_SCALE[j];
            w[j] = 1.0 / (s * s);
        }
    }

    const a = scratch?.a ?? new Float64Array(M);
    if (options.warmStart && options.warmStart.length === M) {
        for (let i = 0; i < M; i++) a[i] = clamp(options.warmStart[i], coContraction, 1.0);
    } else if (coContraction > 0) {
        a.fill(coContraction);
    }

    const spCount = muscleState.sparseCount;
    const spDof = muscleState.sparseDof;
    const spA = muscleState.sparseA;

    // Precompute diagonal Hessian h_i = sum_j w_j A_{j,i}^2 + lambda
    const diagH = scratch?.diagH ?? new Float64Array(M);
    for (let i = 0; i < M; i++) {
        const nC = spCount[i];
        const spOff = i * 6;
        let h = lambda;
        for (let k = 0; k < nC; k++) {
            const j = spDof[spOff + k];
            const aji = spA[spOff + k];
            h += w[j] * aji * aji;
        }
        diagH[i] = Math.max(h, 1e-12);
    }

    // Residual r = tau_p + A * a - tau*
    const r = scratch?.r ?? new Float64Array(D);
    for (let j = 0; j < D; j++) r[j] = muscleState.passiveTorque[j] - tauStar[j];
    for (let i = 0; i < M; i++) {
        const ai = a[i];
        if (ai === 0.0) continue;
        const nC = spCount[i];
        const spOff = i * 6;
        for (let k = 0; k < nC; k++) {
            r[spDof[spOff + k]] += spA[spOff + k] * ai;
        }
    }

    // Symmetric Gauss-Seidel / alternating-direction coordinate descent sweeps for fast convergence
    const aRef = coContraction;
    let maxStep = 0.0;
    for (let iter = 0; iter < iterations; iter++) {
        maxStep = 0.0;
        const forward = (iter & 1) === 0;
        for (let idx = 0; idx < M; idx++) {
            const i = forward ? idx : (M - 1 - idx);
            const nC = spCount[i];
            const spOff = i * 6;
            const ai = a[i];

            let grad = lambda * (ai - aRef);
            for (let k = 0; k < nC; k++) {
                const j = spDof[spOff + k];
                grad += w[j] * spA[spOff + k] * r[j];
            }

            const aNew = clamp(ai - grad / diagH[i], aRef, 1.0);
            const da = aNew - ai;
            if (da !== 0.0) {
                a[i] = aNew;
                for (let k = 0; k < nC; k++) {
                    r[spDof[spOff + k]] += spA[spOff + k] * da;
                }
                const absDa = Math.abs(da);
                if (absDa > maxStep) maxStep = absDa;
            }
        }
        if (maxStep < 1e-6) break;
    }

    if (scratch) return a;
    const realizedTorque = new Float64Array(D);
    let weightedSqErr = 0.0;
    let rawSqErr = 0.0;
    let rawSqNorm = 0.0;
    for (let j = 0; j < D; j++) {
        realizedTorque[j] = tauStar[j] + r[j];
        weightedSqErr += w[j] * r[j] * r[j];
        rawSqErr += r[j] * r[j];
        rawSqNorm += tauStar[j] * tauStar[j];
    }

    let actSqSum = 0.0;
    for (let i = 0; i < M; i++) actSqSum += a[i] * a[i];

    return {
        activations: a,
        realizedTorque,
        residual: r,
        objective: 0.5 * weightedSqErr + 0.5 * lambda * actSqSum,
        torqueRmseNm: Math.sqrt(rawSqErr / D),
        torqueNrmse: Math.sqrt(rawSqErr / Math.max(1e-6, rawSqNorm)),
        maxStep,
    };
}

// ============================================================================
// 6. Level 2B: Fast Learned `MassMuscleCoordinatorMLP` Inference (Pure JS)
// ============================================================================

/**
 * Build the exact 145-D normalized feature vector consumed by `MassMuscleCoordinatorMLP`:
 *   x = [ tau_star_norm (25), q_norm (25), qd_norm (25), fatigue (70) ]
 */
export function buildCoordinatorFeatures(tauStar, q, qd, fatigue, out = null, scratch = null) {
    const D = MASS_DOF_COUNT;
    const M = MASS_MUSCLE_COUNT;
    const x = out ?? new Float64Array(3 * D + M);
    const tauVec = toDofVector(tauStar, 0, scratch?.tau);
    const qVec = toDofVector(q, 0, scratch?.q);
    const qdVec = toDofVector(qd, 0, scratch?.qd);
    const fatVec = toMuscleVector(fatigue, 0, scratch?.fatigue);

    for (let j = 0; j < D; j++) {
        x[j] = clamp(tauVec[j] / DOF_TORQUE_SCALE[j], -2.5, 2.5);
        x[D + j] = clamp((qVec[j] - DOF_MID[j]) / Math.max(1e-4, DOF_HALF[j]), -1.25, 1.25);
        x[2 * D + j] = clamp(qdVec[j] / 8.0, -1.5, 1.5);
    }
    const fatOff = 3 * D;
    for (let i = 0; i < M; i++) {
        x[fatOff + i] = clamp(fatVec[i], 0.0, 1.0);
    }
    return x;
}

function applyActivationFn(x, kind) {
    if (kind === 'silu' || kind === 'swish') return x / (1.0 + Math.exp(-x));
    if (kind === 'tanh') return Math.tanh(x);
    if (kind === 'relu') return x > 0 ? x : 0;
    if (kind === 'gelu') {
        const c = 0.7978845608028654 * (x + 0.044715 * x * x * x);
        return 0.5 * x * (1.0 + Math.tanh(c));
    }
    if (kind === 'sigmoid') return 1.0 / (1.0 + Math.exp(-clamp(x, -30, 30)));
    return x;
}

function compileLayers(rawLayers, expectedIn, expectedOut, label = 'model') {
    const layers = rawLayers.map((layer, idx) => {
        const inDim = layer.in_dim ?? layer.inDim;
        const outDim = layer.out_dim ?? layer.outDim;
        const activation = layer.activation ?? (idx === rawLayers.length - 1 ? 'sigmoid' : 'silu');
        const W = Float64Array.from(layer.W);
        const b = Float64Array.from(layer.b);
        if (W.length !== outDim * inDim) {
            throw new Error(`loadCoordinatorWeights(${label}): layer ${idx} W length ${W.length} != ${outDim}x${inDim}`);
        }
        if (b.length !== outDim) {
            throw new Error(`loadCoordinatorWeights(${label}): layer ${idx} b length ${b.length} != ${outDim}`);
        }
        return { inDim, outDim, activation, W, b };
    });
    if (expectedIn != null && layers[0].inDim !== expectedIn) {
        throw new Error(`loadCoordinatorWeights(${label}): input dim ${layers[0].inDim} != expected ${expectedIn}`);
    }
    if (expectedOut != null && layers[layers.length - 1].outDim !== expectedOut) {
        throw new Error(`loadCoordinatorWeights(${label}): output dim ${layers[layers.length - 1].outDim} != expected ${expectedOut}`);
    }
    return layers;
}

function evalLayerStack(layers, inputVec, bufA, bufB) {
    let src = inputVec;
    let dst = bufA;
    let alt = bufB;
    const nLayers = layers.length;
    for (let li = 0; li < nLayers; li++) {
        const { inDim, outDim, activation, W, b } = layers[li];
        for (let o = 0; o < outDim; o++) {
            let sum = b[o];
            const rowOff = o * inDim;
            for (let k = 0; k < inDim; k++) {
                sum += W[rowOff + k] * src[k];
            }
            dst[o] = applyActivationFn(sum, activation);
        }
        src = dst;
        dst = alt;
        alt = src;
    }
    return src;
}

/**
 * Validate and compile compact pure-JSON weights exported by `examples/train_mass_muscle_coordinator.py`
 * into typed Float64Arrays for zero-allocation `< 0.05 ms` inference in Node and browsers.
 * Supports both monolithic `layers[]` and anatomically factorized `blocks[]` MLP formats.
 */
export function loadCoordinatorWeights(jsonOrObj) {
    const raw = typeof jsonOrObj === 'string' ? JSON.parse(jsonOrObj) : jsonOrObj;
    if (!raw || typeof raw !== 'object') {
        throw new Error('loadCoordinatorWeights: expected JSON object');
    }

    const expectedIn = 3 * MASS_DOF_COUNT + MASS_MUSCLE_COUNT;
    const expectedOut = MASS_MUSCLE_COUNT;

    if (Array.isArray(raw.blocks) && raw.blocks.length > 0) {
        let maxBuf = expectedIn;
        const blocks = raw.blocks.map((blk, bIdx) => {
            const dofIndices = Int32Array.from(blk.dof_indices ?? blk.dofIndices);
            const muscleIndices = Int32Array.from(blk.muscle_indices ?? blk.muscleIndices);
            const inDim = 3 * dofIndices.length + muscleIndices.length;
            const outDim = muscleIndices.length;
            const layers = compileLayers(blk.layers, inDim, outDim, blk.name ?? `block_${bIdx}`);
            for (const l of layers) maxBuf = Math.max(maxBuf, l.inDim, l.outDim);
            return {
                name: blk.name ?? `block_${bIdx}`,
                dofIndices,
                muscleIndices,
                inDim,
                outDim,
                layers,
                _inBuf: new Float64Array(inDim),
            };
        });
        return {
            format: raw.format ?? 'mass_muscle_coordinator_block_mlp_v1',
            kind: 'blocks',
            inDim: expectedIn,
            outDim: expectedOut,
            blocks,
            metadata: raw.metadata ?? {},
            _bufA: new Float64Array(maxBuf),
            _bufB: new Float64Array(maxBuf),
            _feat: new Float64Array(expectedIn),
        };
    }

    if (!Array.isArray(raw.layers) || raw.layers.length < 2) {
        throw new Error('loadCoordinatorWeights: expected JSON object with non-empty layers[] or blocks[]');
    }

    const layers = compileLayers(raw.layers, expectedIn, expectedOut, 'dense');
    const maxHidden = layers.reduce((acc, l) => Math.max(acc, l.inDim, l.outDim), expectedIn);
    return {
        format: raw.format ?? 'mass_muscle_coordinator_mlp_v1',
        kind: 'dense',
        inDim: expectedIn,
        outDim: expectedOut,
        layers,
        metadata: raw.metadata ?? {},
        _bufA: new Float64Array(maxHidden),
        _bufB: new Float64Array(maxHidden),
        _feat: new Float64Array(expectedIn),
    };
}

/**
 * Forward pass of `MassMuscleCoordinatorMLP`:
 *   [tau*_norm, q_norm, qd_norm, fatigue] -> a in [0, 1]^M
 *
 * Optionally applies `refineSteps` (0, 1, or more) of fast O(nnz) projected torque-residual
 * coordinate refinement (~0.002 ms per step!) to tighten torque tracking under unseen loads.
 */
export function predictActivations(compiledModel, tauStar, q, qd = null, fatigue = 0, options = {}) {
    if (!compiledModel || (!Array.isArray(compiledModel.layers) && !Array.isArray(compiledModel.blocks))) {
        throw new Error('predictActivations requires a model loaded via loadCoordinatorWeights(...)');
    }

    const scratch = compiledModel._scratch ??= {
        tau:new Float64Array(MASS_DOF_COUNT), q:new Float64Array(MASS_DOF_COUNT),
        qd:new Float64Array(MASS_DOF_COUNT), fatigue:new Float64Array(MASS_MUSCLE_COUNT),
        w:new Float64Array(MASS_DOF_COUNT), r:new Float64Array(MASS_DOF_COUNT),
        a:new Float64Array(MASS_MUSCLE_COUNT), diagH:new Float64Array(MASS_MUSCLE_COUNT),
    };
    const feat = buildCoordinatorFeatures(tauStar, q, qd, fatigue, compiledModel._feat, scratch);
    const out = options.out ?? new Float64Array(MASS_MUSCLE_COUNT);
    const D = MASS_DOF_COUNT;

    if (compiledModel.kind === 'blocks') {
        const fatOff = 3 * D;
        for (let bi = 0; bi < compiledModel.blocks.length; bi++) {
            const blk = compiledModel.blocks[bi];
            const dIdx = blk.dofIndices;
            const mIdx = blk.muscleIndices;
            const nD = dIdx.length;
            const nM = mIdx.length;
            const x = blk._inBuf;
            for (let k = 0; k < nD; k++) {
                const j = dIdx[k];
                x[k] = feat[j];
                x[nD + k] = feat[D + j];
                x[2 * nD + k] = feat[2 * D + j];
            }
            const mOff = 3 * nD;
            for (let k = 0; k < nM; k++) {
                x[mOff + k] = feat[fatOff + mIdx[k]];
            }
            const y = evalLayerStack(blk.layers, x, compiledModel._bufA, compiledModel._bufB);
            for (let k = 0; k < nM; k++) {
                out[mIdx[k]] = clamp(y[k], 0.0, 1.0);
            }
        }
    } else {
        const y = evalLayerStack(compiledModel.layers, feat, compiledModel._bufA, compiledModel._bufB);
        for (let i = 0; i < MASS_MUSCLE_COUNT; i++) out[i] = clamp(y[i], 0.0, 1.0);
    }

    const refineSteps = Math.max(0, Math.round(options.refineSteps ?? 0));
    if (refineSteps > 0) {
        const ms = options.muscleState ?? computeMuscleJacobianAndForces(q, qd, fatigue, options);
        const refined = refineActivations(ms, tauStar, {
            warmStart: out,
            iterations: refineSteps,
            lambda: options.lambda ?? 3.0e-4,
            coContraction: options.coContraction ?? 0.0,
        },scratch);
        out.set(refined);
    }

    return out;
}

// ============================================================================
// 7. Level 1: Fast Target-Pose Trajectory Controller (PD + Gravity Compensation)
// ============================================================================

/**
 * Analytical anthropometric gravity-compensation joint torques derived from `WINTER_SEGMENTS`
 * so standing, squatting, overhead reaching, and elbow curls automatically generate
 * biomechanically realistic anti-gravity torque demands tau_grav(q).
 */
export function computeGravityCompensationTorques(q, look = DEFAULT_HUMAN_LOOK, out = null) {
    const qVec = toDofVector(q, 0);
    const tauG = out ?? new Float64Array(MASS_DOF_COUNT);
    tauG.fill(0.0);

    const heightM = clamp(look?.height_m ?? DEFAULT_HUMAN_LOOK.height_m, 1.25, 2.25);
    const massKg = finite(look?.mass_kg)
        ? clamp(look.mass_kg, 35, 190)
        : clamp((17.5 + 10.8 * clamp(look?.weight ?? 0.5, 0, 1) + 2.2 * (clamp(look?.muscle ?? 0.5, 0, 1) - 0.5)) * heightM * heightM, 40, 160);

    // Segment masses & lengths from Winter (2009)
    const mHead = massKg * WINTER_SEGMENTS.head_neck.massFrac;
    const mThorax = massKg * WINTER_SEGMENTS.thorax.massFrac;
    const mAbd = massKg * WINTER_SEGMENTS.abdomen_lumbar.massFrac;
    const mUpperArm = massKg * WINTER_SEGMENTS.upper_arm_l.massFrac;
    const mForearm = massKg * WINTER_SEGMENTS.forearm_l.massFrac;
    const mHand = massKg * WINTER_SEGMENTS.hand_l.massFrac;
    const mThigh = massKg * WINTER_SEGMENTS.thigh_l.massFrac;
    const mShank = massKg * WINTER_SEGMENTS.shank_l.massFrac;
    const mUpperBody = mHead + mThorax + mAbd + 2 * (mUpperArm + mForearm + mHand);

    const lHead = heightM * WINTER_SEGMENTS.head_neck.lengthFrac;
    const lThorax = heightM * WINTER_SEGMENTS.thorax.lengthFrac;
    const lAbd = heightM * WINTER_SEGMENTS.abdomen_lumbar.lengthFrac;
    const lUpperArm = heightM * WINTER_SEGMENTS.upper_arm_l.lengthFrac;
    const lForearm = heightM * WINTER_SEGMENTS.forearm_l.lengthFrac;
    const lHand = heightM * WINTER_SEGMENTS.hand_l.lengthFrac;
    const lThigh = heightM * WINTER_SEGMENTS.thigh_l.lengthFrac;
    const lShank = heightM * WINTER_SEGMENTS.shank_l.lengthFrac;

    // Neck & Spine anti-gravity postural moments (flexion forward q>0 requires extension torque <0)
    const qNeckNod = qVec[MASS_DOF_INDEX.neck_nod];
    const qNeckLean = qVec[MASS_DOF_INDEX.neck_lean];
    const qSpUp = qVec[MASS_DOF_INDEX.spine_upper];
    const qSpUpLean = qVec[MASS_DOF_INDEX.spine_upper_lean];
    const qSpLo = qVec[MASS_DOF_INDEX.spine_lower];
    const qSpLoLean = qVec[MASS_DOF_INDEX.spine_lower_lean];

    tauG[MASS_DOF_INDEX.neck_nod] = -mHead * GRAVITY * (0.5 * lHead) * Math.sin(qNeckNod + qSpUp + qSpLo);
    tauG[MASS_DOF_INDEX.neck_lean] = -mHead * GRAVITY * (0.5 * lHead) * Math.sin(qNeckLean + qSpUpLean + qSpLoLean);

    const mAboveThorax = mHead + mThorax + 2 * (mUpperArm + mForearm + mHand);
    tauG[MASS_DOF_INDEX.spine_upper] = -mAboveThorax * GRAVITY * (0.55 * lThorax) * Math.sin(qSpUp + qSpLo);
    tauG[MASS_DOF_INDEX.spine_upper_lean] = -mAboveThorax * GRAVITY * (0.55 * lThorax) * Math.sin(qSpUpLean + qSpLoLean);

    tauG[MASS_DOF_INDEX.spine_lower] = -mUpperBody * GRAVITY * (0.55 * (lThorax + lAbd)) * Math.sin(qSpLo + 0.5 * qSpUp);
    tauG[MASS_DOF_INDEX.spine_lower_lean] = -mUpperBody * GRAVITY * (0.55 * (lThorax + lAbd)) * Math.sin(qSpLoLean + 0.5 * qSpUpLean);

    // Upper limbs (hanging downward at q=0; flexing/abducting arm requires positive anti-gravity torque!)
    for (const s of ['l', 'r']) {
        const iSh = MASS_DOF_INDEX[`shoulder_${s}`];
        const iAb = MASS_DOF_INDEX[`shoulder_${s}_abduct`];
        const iEl = MASS_DOF_INDEX[`elbow_${s}`];
        const iWr = MASS_DOF_INDEX[`wrist_${s}`];

        const qSh = qVec[iSh];
        const qAb = qVec[iAb];
        const qEl = qVec[iEl];
        const qWr = qVec[iWr];

        const mForeHand = mForearm + mHand;
        const lForeCom = (mForearm * 0.43 * lForearm + mHand * (lForearm + 0.5 * lHand)) / mForeHand;
        const mArmTotal = mUpperArm + mForeHand;

        // Forearm + hand gravity torque about elbow (positive flexion torque holds forearm up!)
        const phiForearm = qSh + qEl;
        const tauElbowG = mForeHand * GRAVITY * lForeCom * Math.sin(phiForearm) * Math.cos(0.5 * qAb);
        const tauWristG = mHand * GRAVITY * (0.5 * lHand) * Math.sin(phiForearm + qWr);

        // Shoulder sagittal flexion & coronal abduction anti-gravity torque
        const tauShG = (
            mUpperArm * GRAVITY * (0.44 * lUpperArm) * Math.sin(qSh)
            + mForeHand * GRAVITY * (lUpperArm * Math.sin(qSh) + lForeCom * Math.sin(phiForearm))
        ) * Math.cos(0.4 * qAb);
        const tauAbG = mArmTotal * GRAVITY * (0.45 * (lUpperArm + lForearm)) * Math.sin(qAb);

        tauG[iSh] = tauShG;
        tauG[iAb] = tauAbG;
        tauG[iEl] = tauElbowG;
        tauG[iWr] = tauWristG;
    }

    // Lower limbs (closed-chain stance support under half body weight per leg:
    // flexing hip/knee in squat creates gravity flexion moments, so anti-gravity requires
    // hip extension (<0), knee extension (<0), and ankle plantarflexion (<0)!)
    const mLegLoad = 0.5 * (mUpperBody + massKg * WINTER_SEGMENTS.pelvis.massFrac);
    for (const s of ['l', 'r']) {
        const iHip = MASS_DOF_INDEX[`hip_${s}`];
        const iHipAb = MASS_DOF_INDEX[`hip_${s}_abduct`];
        const iKnee = MASS_DOF_INDEX[`knee_${s}`];
        const iAnk = MASS_DOF_INDEX[`ankle_${s}`];

        const qHip = qVec[iHip];
        const qHipAb = qVec[iHipAb];
        const qKnee = qVec[iKnee];
        const qAnk = qVec[iAnk];

        // Effective thigh & shank inclination relative to vertical during bilateral stance/squat
        const thighFlex = clamp(qHip, -0.35, 1.85);
        const kneeFlex = clamp(qKnee, 0.0, 2.15);
        const ankleDorsi = clamp(qAnk, -0.55, 0.55);

        // Squatting shifts COM behind knee & over mid-foot -> strong hip & knee extension torques (<0)
        const tauKneeG = -(mLegLoad * GRAVITY * (0.45 * lThigh) * Math.sin(0.65 * kneeFlex)
            + mShank * GRAVITY * (0.43 * lShank) * Math.sin(0.3 * kneeFlex));
        const tauHipG = -(mLegLoad * GRAVITY * (0.38 * lThigh * Math.sin(Math.max(0, thighFlex))
            + 0.22 * (lThorax + lAbd) * Math.sin(Math.max(0, qSpLo + 0.35 * thighFlex)))
            + mThigh * GRAVITY * (0.43 * lThigh) * Math.sin(thighFlex));
        // Quiet standing CoP sits slightly anterior to ankle (+0.045 m) -> tonic plantarflexion (<0)
        const tauAnkleG = -(mLegLoad * GRAVITY * (0.045 + 0.16 * lShank * Math.sin(Math.max(0, ankleDorsi + 0.25 * kneeFlex))));
        const tauHipAbG = mLegLoad * GRAVITY * 0.08 * Math.sin(qHipAb);

        tauG[iHip] = tauHipG;
        tauG[iHipAb] = tauHipAbG;
        tauG[iKnee] = tauKneeG;
        tauG[iAnk] = tauAnkleG;
    }

    return tauG;
}

// ============================================================================
// 8. Regional Muscle Activation, Stiffening & Pose-Space Bulge Export
// ============================================================================

/**
 * Aggregate live 70-muscle activations `a in [0, 1]^M` into anatomical body regions
 * (`deltoid`, `pectoralis`, `biceps`, `triceps`, `rectus_abdominis`, `obliques`,
 *  `gluteus`, `quadriceps`, `hamstrings`, `calves`, `erector_spinae`, ...)
 * with peak-force-weighted regional activation, left/right breakdown, and effective
 * active tissue Young's modulus multiplier `E_eff(a) / E_rest` for `VolumetricSoftTissueBody`
 * AND dynamic surface bulge weight for `human-anatomy.js`.
 */
export function getRegionalMuscleActivations(activations, options = {}) {
    const aVec = toMuscleVector(activations, 0);
    const maxStiffeningRatio = finite(options.maxStiffeningRatio) ? options.maxStiffeningRatio : 4.5;

    const num = Object.create(null);
    const den = Object.create(null);
    const numL = Object.create(null);
    const denL = Object.create(null);
    const numR = Object.create(null);
    const denR = Object.create(null);

    for (const reg of MASS_ANATOMICAL_REGIONS) {
        num[reg] = 0; den[reg] = 0;
        numL[reg] = 0; denL[reg] = 0;
        numR[reg] = 0; denR[reg] = 0;
    }

    for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
        const m = OPENSIM_MUSCULOTENDON_ATLAS[i];
        const a = clamp(aVec[i], 0.0, 1.0);
        const w = m.fMaxN;
        const reg = m.region;
        num[reg] += w * a;
        den[reg] += w;
        if (m.side === 'l') {
            numL[reg] += w * a;
            denL[reg] += w;
        } else {
            numR[reg] += w * a;
            denR[reg] += w;
        }
    }

    const regions = {};
    const left = {};
    const right = {};
    const stiffnessScale = {};
    const bulgeFactor = {};

    for (const reg of MASS_ANATOMICAL_REGIONS) {
        const val = den[reg] > 0 ? clamp(num[reg] / den[reg], 0, 1) : 0;
        const valL = denL[reg] > 0 ? clamp(numL[reg] / denL[reg], 0, 1) : 0;
        const valR = denR[reg] > 0 ? clamp(numR[reg] / denR[reg], 0, 1) : 0;
        regions[reg] = val;
        left[reg] = valL;
        right[reg] = valR;
        // Active muscle stiffening: E_eff(a) = E_rest * (1 + (maxRatio - 1) * a^1.3)
        stiffnessScale[reg] = 1.0 + (maxStiffeningRatio - 1.0) * Math.pow(val, 1.3);
        // Smooth physiological belly bulging factor in [0, 1] for `human-anatomy.js`
        bulgeFactor[reg] = clamp(Math.pow(val, 0.85), 0, 1);
    }

    return {
        ...regions,
        regions,
        left,
        right,
        stiffnessScale,
        bulgeFactor,
    };
}

// ============================================================================
// 9. Unified Two-Level MASS Controller (`MassMuscleCoordinator`)
// ============================================================================

export class MassMuscleCoordinator {
    /**
     * @param {object} [options] `{
     *   weights?: object|string,      // optional pre-trained MassMuscleCoordinatorMLP JSON
     *   mode?: 'auto'|'neural'|'qp',  // default 'auto' (neural if weights loaded, else QP)
     *   refineSteps?: number,         // optional projected torque-residual refinement steps (default 1)
     *   lambda?: number,              // metabolic effort weight (default 2e-3)
     *   tauAct?: number,              // activation rise time constant s (default 0.015)
     *   tauDeact?: number,            // relaxation time constant s (default 0.050)
     *   coContraction?: number,       // baseline antagonist tone (default 0.0)
     *   strengthScale?: number,       // overall peak force multiplier (default 1.0)
     *   look?: object,                // MakeHuman look parameters for gravity comp
     *   gravityCompensation?: boolean // default true
     * }`
     */
    constructor(options = {}) {
        this.mode = options.mode ?? 'auto';
        this.refineSteps = options.refineSteps ?? 1;
        this.lambda = options.lambda ?? 3.0e-4;
        this.tauAct = options.tauAct ?? 0.015;
        this.tauDeact = options.tauDeact ?? 0.050;
        this.coContraction = clamp(options.coContraction ?? 0.0, 0.0, 0.35);
        this.strengthScale = finite(options.strengthScale) && options.strengthScale > 0 ? options.strengthScale : 1.0;
        this.look = { ...DEFAULT_HUMAN_LOOK, ...(options.look ?? {}) };
        this.gravityCompensation = options.gravityCompensation !== false;
        this.qpIterations = options.qpIterations ?? 60;

        this.model = options.weights ? loadCoordinatorWeights(options.weights) : null;
        this.activations = new Float64Array(MASS_MUSCLE_COUNT);
        this.excitations = new Float64Array(MASS_MUSCLE_COUNT);
        this.fatigue = new Float64Array(MASS_MUSCLE_COUNT);
        this.timeSec = 0.0;
        this.cumulativeEnergyJ = 0.0;

        if (options.initialFatigue !== undefined) {
            toMuscleVector(options.initialFatigue, 0, this.fatigue);
        }
        if (options.initialActivations !== undefined) {
            toMuscleVector(options.initialActivations, 0, this.activations);
            this.excitations.set(this.activations);
        }
    }

    /** Load compiled pure-JSON weights trained by `examples/train_mass_muscle_coordinator.py`. */
    loadWeights(jsonOrObj) {
        this.model = loadCoordinatorWeights(jsonOrObj);
        return this;
    }

    /**
     * Level 1: Convert target pose & velocity `(qDes, qdDes)` into desired whole-body joint torques `tau*`.
     * Compatible with any compact kinematic/pose controller (`HOVER`, `PHC`, `MaskedMimic`, `OrganicHumanMotorMLP`).
     */
    computeDesiredTorques(q, qd, qDes, qdDes = null, options = {}) {
        const qVec = toDofVector(q, 0);
        const qdVec = toDofVector(qd, 0);
        const qDesVec = toDofVector(qDes, 0);
        const qdDesVec = toDofVector(qdDes, 0);

        const useGrav = options.gravityCompensation ?? this.gravityCompensation;
        const tauG = useGrav
            ? computeGravityCompensationTorques(qVec, options.look ?? this.look)
            : new Float64Array(MASS_DOF_COUNT);
        const kpScale = finite(options.kpScale) ? options.kpScale : 1.0;
        const kdScale = finite(options.kdScale) ? options.kdScale : 1.0;

        const tauStar = new Float64Array(MASS_DOF_COUNT);
        for (let j = 0; j < MASS_DOF_COUNT; j++) {
            const qTarget = clamp(qDesVec[j], DOF_LIMIT_LO[j], DOF_LIMIT_HI[j]);
            const pd = (DOF_KP[j] * kpScale) * (qTarget - qVec[j]) + (DOF_KD[j] * kdScale) * (qdDesVec[j] - qdVec[j]);
            const cap = DOF_TORQUE_SCALE[j] * 1.15 * this.strengthScale;
            tauStar[j] = clamp(pd + tauG[j], -cap, cap);
        }
        return tauStar;
    }

    /**
     * Level 2: Solve optimal muscle excitations `u in [0, 1]^M` for desired torques `tauStar`
     * using either `MassMuscleCoordinatorMLP` or analytical `solveMuscleActivationsQP`.
     */
    solveExcitations(muscleState, tauStar, options = {}) {
        const useNeural = (options.mode ?? this.mode) === 'neural'
            || ((options.mode ?? this.mode) === 'auto' && this.model !== null);

        if (useNeural) {
            if (!this.model) {
                throw new Error('MassMuscleCoordinator: neural mode requested without loaded weights');
            }
            const u = predictActivations(this.model, tauStar, muscleState.q, muscleState.qd, muscleState.fatigue, {
                muscleState,
                refineSteps: options.refineSteps ?? this.refineSteps,
                lambda: options.lambda ?? this.lambda,
                coContraction: options.coContraction ?? this.coContraction,
            });
            return { excitations: u, solver: 'neural' };
        }

        const qp = solveMuscleActivationsQP(muscleState, tauStar, {
            lambda: options.lambda ?? this.lambda,
            iterations: options.qpIterations ?? this.qpIterations,
            coContraction: options.coContraction ?? this.coContraction,
            warmStart: options.warmStart ?? this.excitations,
        });
        return { excitations: qp.activations, solver: 'qp', qp };
    }

    /**
     * Full two-level MASS control step over `dt` seconds:
     *   1. Computes desired torques `tau*` (either directly provided via `targetTorques` or from `(qDes, qdDes)`).
     *   2. Evaluates exact Hill-type musculotendon forces & Jacobian `J_m(q)`.
     *   3. Solves Level-2 neural or QP muscle excitations `u in [0, 1]^M`.
     *   4. Advances first-order excitation-activation dynamics (`tau_act = 15 ms`, `tau_deact = 50 ms`).
     *   5. Computes realized joint torques `tau_realized = J_m(q)^T (F_p + diag(F_act_max) a)`,
     *      Umberger metabolic power (W), per-muscle fatigue ODE, and anatomical region activations.
     */
    step({ q, qd = null, qDes = null, qdDes = null, targetTorques = null, dt = 1 / 60, updateFatigue = true, mode = null, refineSteps = null } = {}) {
        const qVec = toDofVector(q, 0);
        const qdVec = toDofVector(qd, 0);
        const tauStar = targetTorques != null
            ? toDofVector(targetTorques, 0)
            : this.computeDesiredTorques(qVec, qdVec, qDes ?? qVec, qdDes);

        const muscleState = computeMuscleJacobianAndForces(qVec, qdVec, this.fatigue, {
            strengthScale: this.strengthScale,
        });

        const { excitations, solver } = this.solveExcitations(muscleState, tauStar, {
            mode: mode ?? this.mode,
            refineSteps: refineSteps ?? this.refineSteps,
        });
        this.excitations.set(excitations);

        // First-order excitation-activation dynamics (muscles never teleport forces!)
        stepActivationDynamics(this.activations, this.excitations, dt, {
            tauAct: this.tauAct,
            tauDeact: this.tauDeact,
        });

        const realizedTorque = computeRealizedTorques(muscleState, this.activations);
        const excitationTorque = computeRealizedTorques(muscleState, this.excitations);
        const metabolic = computeMetabolicPower(muscleState, this.activations);

        if (updateFatigue && dt > 0) {
            stepMuscleFatigue(this.fatigue, this.activations, dt);
        }

        this.timeSec += Math.max(0, dt);
        this.cumulativeEnergyJ += metabolic.totalWatts * Math.max(0, dt);

        const regional = getRegionalMuscleActivations(this.activations);

        // Compute normalized tracking error against tauStar
        let sqErr = 0.0;
        let sqNorm = 0.0;
        for (let j = 0; j < MASS_DOF_COUNT; j++) {
            const e = realizedTorque[j] - tauStar[j];
            sqErr += e * e;
            sqNorm += tauStar[j] * tauStar[j];
        }

        return {
            solver,
            timeSec: round4(this.timeSec),
            targetTorque: tauStar,
            targetTorqueMap: dofVectorToMap(tauStar),
            excitationTorque,
            realizedTorque,
            realizedTorqueMap: dofVectorToMap(realizedTorque),
            excitations: new Float64Array(this.excitations),
            activations: new Float64Array(this.activations),
            fatigue: new Float64Array(this.fatigue),
            muscleState,
            metabolic,
            regional,
            torqueRmseNm: Math.sqrt(sqErr / MASS_DOF_COUNT),
            torqueNrmse: Math.sqrt(sqErr / Math.max(1e-6, sqNorm)),
        };
    }

    /** Current regional stiffening & bulge map for `VolumetricSoftTissueBody` / `human-anatomy.js`. */
    getRegionalMuscleActivations(options = {}) {
        return getRegionalMuscleActivations(this.activations, options);
    }

    /** Deterministic plain-data snapshot for save/restore parity. */
    save() {
        return {
            timeSec: this.timeSec,
            cumulativeEnergyJ: this.cumulativeEnergyJ,
            mode: this.mode,
            refineSteps: this.refineSteps,
            lambda: this.lambda,
            tauAct: this.tauAct,
            tauDeact: this.tauDeact,
            coContraction: this.coContraction,
            strengthScale: this.strengthScale,
            gravityCompensation: this.gravityCompensation,
            activations: Array.from(this.activations),
            excitations: Array.from(this.excitations),
            fatigue: Array.from(this.fatigue),
        };
    }

    /** Restore coordinator state deterministically from `save()`. */
    load(snap) {
        if (!snap || typeof snap !== 'object') throw new Error('MassMuscleCoordinator.load: invalid snapshot');
        this.timeSec = snap.timeSec ?? 0;
        this.cumulativeEnergyJ = snap.cumulativeEnergyJ ?? 0;
        if (snap.mode) this.mode = snap.mode;
        if (finite(snap.refineSteps)) this.refineSteps = snap.refineSteps;
        if (finite(snap.lambda)) this.lambda = snap.lambda;
        if (finite(snap.tauAct)) this.tauAct = snap.tauAct;
        if (finite(snap.tauDeact)) this.tauDeact = snap.tauDeact;
        if (finite(snap.coContraction)) this.coContraction = snap.coContraction;
        if (finite(snap.strengthScale)) this.strengthScale = snap.strengthScale;
        if (typeof snap.gravityCompensation === 'boolean') this.gravityCompensation = snap.gravityCompensation;
        this.activations.set(snap.activations);
        this.excitations.set(snap.excitations);
        this.fatigue.set(snap.fatigue);
        return this;
    }
}

export { JOINT_MUSCLE_SPECS, WINTER_SEGMENTS };

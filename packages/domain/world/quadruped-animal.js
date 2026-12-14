/**
 * Native Morphology-Specific Small Quadruped Animal Biomechanics & Sensed-State Locomotion
 * (`core/packages/domain/world/quadruped-animal.js`)
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies, deterministic,
 * strict SI units (m, kg, s, N, N*m, Pa, J, L, rad), Z-up right-handed coordinates.
 *
 * Design principles:
 *   - Strictly quadrupedal morphology (fox / cat / terrier scale, `shoulderHeightM` in [0.18, 0.65] m)
 *     with coherent allometric scaling across body sizes:
 *       lengths ~ L^1, masses ~ L^3, inertias ~ m*L^2 ~ L^5, muscle PCSA & F_max ~ L^2,
 *       moment arms ~ L^1, peak joint torques ~ L^3.
 *     Zero human biped anatomy or Winter biped tables are imposed.
 *   - Articulated skeleton (pelvis, lumbar/thoracic spine, neck/head, proximal/distal tail,
 *     and 4 quadrupedal limbs FL/FR/HL/HR with joint limits), 4 nonlinear Kelvin-Voigt compliant
 *     plantar paw pads, elastic series tendons, 24 quadruped muscle groups with Hill force/fatigue
 *     derating, and skin/fur integument descriptors.
 *   - True coupled 6-DOF torso + articulated leg-joint dynamics with ZERO sky-hook assistance:
 *     ground reaction forces act simultaneously on the torso COM/inertia AND back through leg
 *     Jacobians (+J^T F_GRF) against muscle joint torques. Disabling actuator torques causes
 *     genuine mechanical collapse under gravity and perturbation.
 *   - Sensed-state controller driven solely by vestibular IMU (orientation & gyro), limb
 *     proprioception (joint angles/velocities), and 4 plantar paw-pad force sensors.
 */

const GRAVITY_STANDARD = 9.80665; // m/s^2
const TAU = Math.PI * 2;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(deepClone);
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = deepClone(v);
    return out;
}

/** Rotate vector from body frame to world frame using ZYX Euler angles (roll, pitch, yaw). */
function bodyToWorld(v, roll, pitch, yaw) {
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);

    const r00 = cy * cp;
    const r01 = cy * sp * sr - sy * cr;
    const r02 = cy * sp * cr + sy * sr;
    const r10 = sy * cp;
    const r11 = sy * sp * sr + cy * cr;
    const r12 = sy * sp * cr - cy * sr;
    const r20 = -sp;
    const r21 = cp * sr;
    const r22 = cp * cr;

    return [
        r00 * v[0] + r01 * v[1] + r02 * v[2],
        r10 * v[0] + r11 * v[1] + r12 * v[2],
        r20 * v[0] + r21 * v[1] + r22 * v[2],
    ];
}

/** Rotate vector from world frame to body frame (transpose of ZYX Euler matrix). */
function worldToBody(v, roll, pitch, yaw) {
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);

    const r00 = cy * cp;
    const r01 = cy * sp * sr - sy * cr;
    const r02 = cy * sp * cr + sy * sr;
    const r10 = sy * cp;
    const r11 = sy * sp * sr + cy * cr;
    const r12 = sy * sp * cr - cy * sr;
    const r20 = -sp;
    const r21 = cp * sr;
    const r22 = cp * cr;

    return [
        r00 * v[0] + r10 * v[1] + r20 * v[2],
        r01 * v[0] + r11 * v[1] + r21 * v[2],
        r02 * v[0] + r12 * v[1] + r22 * v[2],
    ];
}

function cross3(a, b) {
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
}

// ============================================================================
// Capability Table & Species Presets
// ============================================================================

export const QUADRUPED_CAPABILITIES = Object.freeze({
    module: 'quadruped-animal.js',
    demonstratedBehavior: Object.freeze([
        'Morphology-specific small quadruped skeleton (pelvis, lumbar/thoracic spine, neck/head, tail, 4 three-segment limbs) with coherent allometric scaling across 0.18..0.65 m shoulder heights',
        '24 quadruped muscle groups with Hill-type torque limits & fatigue plus elastic series tendons and nonlinear Kelvin-Voigt compliant paw pads',
        'Coupled 6-DOF rigid-body + leg-joint Jacobian dynamics with zero sky-hook (zero-torque counterfactual collapses physically)',
        'Sensed-state controller (vestibular IMU + limb proprioception + 4 paw-pad GRF sensors) achieving quiet stance (sum Fz ~= mg), thoracic breathing, yaw turning with spine curvature, low-step climbing, and lateral perturbation balance recovery with tail counterbalance',
        'Deterministic bit-exact .save() / .load() serialization and replay',
    ]),
    calibratedApproximations: Object.freeze([
        'Lumped 6-DOF torso body with articulated spine/tail reaction torques rather than full 19-body Featherstone multibody matrix',
        'Nonlinear Kelvin-Voigt plantar pad contact with regularized Coulomb friction cone',
        'Parametric skin thickness and fur thermal/coat descriptors without per-hair strand dynamics',
    ]),
    scriptedBehavior: Object.freeze([
        'Diagonal gait phase generator triggered by locomotion/turning/climb commands',
    ]),
    unfinishedWork: Object.freeze([
        'Gallop/bounding aerial phases with full spine flexion-extension energy storage',
        'Deformable soft-tissue skin/muscle mesh skinning and aerodynamic fur drag',
    ]),
});

export const QUADRUPED_SPECIES = Object.freeze({
    red_fox: Object.freeze({
        id: 'red_fox',
        refShoulderHeightM: 0.36,
        refMassKg: 6.2,
        bodyLengthToHeight: 1.48,
        hipWidthToHeight: 0.52,
        tailLengthToHeight: 1.05,
        restBreathRateBpm: 24,
        pawFrictionMu: 0.88,
        fur: Object.freeze({
            coatType: 'double_dense_canid',
            guardHairLengthM: 0.048,
            undercoatDensityPerCm2: 4200,
            thermalInsulationClo: 2.6,
            skinThicknessMm: 1.8,
            dermisModulusPa: 3.2e6,
            palette: Object.freeze(['russet_orange', 'cream_ventral', 'charcoal_socks']),
        }),
    }),
    domestic_cat: Object.freeze({
        id: 'domestic_cat',
        refShoulderHeightM: 0.25,
        refMassKg: 4.1,
        bodyLengthToHeight: 1.56,
        hipWidthToHeight: 0.42,
        tailLengthToHeight: 1.12,
        restBreathRateBpm: 26,
        pawFrictionMu: 0.92,
        fur: Object.freeze({
            coatType: 'short_silky_felid',
            guardHairLengthM: 0.026,
            undercoatDensityPerCm2: 5500,
            thermalInsulationClo: 1.9,
            skinThicknessMm: 1.3,
            dermisModulusPa: 2.6e6,
            palette: Object.freeze(['tabby_ochre', 'dark_stripes', 'ivory_paws']),
        }),
    }),
    terrier: Object.freeze({
        id: 'terrier',
        refShoulderHeightM: 0.34,
        refMassKg: 7.5,
        bodyLengthToHeight: 1.32,
        hipWidthToHeight: 0.48,
        tailLengthToHeight: 0.62,
        restBreathRateBpm: 22,
        pawFrictionMu: 0.85,
        fur: Object.freeze({
            coatType: 'wiry_double_terrier',
            guardHairLengthM: 0.036,
            undercoatDensityPerCm2: 3600,
            thermalInsulationClo: 2.1,
            skinThicknessMm: 2.1,
            dermisModulusPa: 3.8e6,
            palette: Object.freeze(['wheaten_tan', 'saddle_black', 'cream_muzzle']),
        }),
    }),
});

/** Exact quadruped anatomical segment mass fractions (sum = 1.000). */
const QUADRUPED_SEGMENT_TABLE = Object.freeze({
    pelvis:             { massFrac: 0.135, lenFrac: 0.26, radFrac: 0.17, density: 1040 },
    lumbar_spine:       { massFrac: 0.145, lenFrac: 0.36, radFrac: 0.18, density: 1020 },
    thoracic_spine:     { massFrac: 0.215, lenFrac: 0.46, radFrac: 0.21, density: 960 },
    neck:               { massFrac: 0.055, lenFrac: 0.24, radFrac: 0.12, density: 1050 },
    head:               { massFrac: 0.088, lenFrac: 0.34, radFrac: 0.14, density: 1110 },
    tail_proximal:      { massFrac: 0.022, lenFrac: 0.48, radFrac: 0.045, density: 1020 },
    tail_distal:        { massFrac: 0.012, lenFrac: 0.52, radFrac: 0.032, density: 980 },
    fl_scapula_humerus: { massFrac: 0.038, lenFrac: 0.42, radFrac: 0.068, density: 1070 },
    fl_radius_ulna:     { massFrac: 0.024, lenFrac: 0.40, radFrac: 0.048, density: 1100 },
    fl_metacarpus_paw:  { massFrac: 0.012, lenFrac: 0.26, radFrac: 0.038, density: 1140 },
    fr_scapula_humerus: { massFrac: 0.038, lenFrac: 0.42, radFrac: 0.068, density: 1070 },
    fr_radius_ulna:     { massFrac: 0.024, lenFrac: 0.40, radFrac: 0.048, density: 1100 },
    fr_metacarpus_paw:  { massFrac: 0.012, lenFrac: 0.26, radFrac: 0.038, density: 1140 },
    hl_femur:           { massFrac: 0.050, lenFrac: 0.42, radFrac: 0.078, density: 1060 },
    hl_tibia_fibula:    { massFrac: 0.028, lenFrac: 0.40, radFrac: 0.052, density: 1090 },
    hl_metatarsus_paw:  { massFrac: 0.012, lenFrac: 0.26, radFrac: 0.038, density: 1140 },
    hr_femur:           { massFrac: 0.050, lenFrac: 0.42, radFrac: 0.078, density: 1060 },
    hr_tibia_fibula:    { massFrac: 0.028, lenFrac: 0.40, radFrac: 0.052, density: 1090 },
    hr_metatarsus_paw:  { massFrac: 0.012, lenFrac: 0.26, radFrac: 0.038, density: 1140 },
});

/**
 * 24 native quadruped muscle groups (reference values at refShoulderHeightM = 0.36 m).
 * Allometric scaling: PCSA & peakForceN ~ lambda^2, momentArmM ~ lambda^1, peakTorqueNm ~ lambda^3.
 */
export const QUADRUPED_MUSCLE_SPECS = Object.freeze([
    { id: 'latissimus_dorsi_l',   region: 'FL', joint: 'proximal',  refForceN: 240, refMomentArmM: 0.028, refPcsaCm2: 8.0 },
    { id: 'latissimus_dorsi_r',   region: 'FR', joint: 'proximal',  refForceN: 240, refMomentArmM: 0.028, refPcsaCm2: 8.0 },
    { id: 'triceps_brachii_l',    region: 'FL', joint: 'middle',    refForceN: 290, refMomentArmM: 0.025, refPcsaCm2: 9.7 },
    { id: 'triceps_brachii_r',    region: 'FR', joint: 'middle',    refForceN: 290, refMomentArmM: 0.025, refPcsaCm2: 9.7 },
    { id: 'biceps_brachii_l',     region: 'FL', joint: 'middle',    refForceN: 160, refMomentArmM: 0.022, refPcsaCm2: 5.3 },
    { id: 'biceps_brachii_r',     region: 'FR', joint: 'middle',    refForceN: 160, refMomentArmM: 0.022, refPcsaCm2: 5.3 },
    { id: 'carpal_extensor_l',    region: 'FL', joint: 'distal',    refForceN: 145, refMomentArmM: 0.016, refPcsaCm2: 4.8 },
    { id: 'carpal_extensor_r',    region: 'FR', joint: 'distal',    refForceN: 145, refMomentArmM: 0.016, refPcsaCm2: 4.8 },
    { id: 'gluteus_medius_l',     region: 'HL', joint: 'proximal',  refForceN: 310, refMomentArmM: 0.030, refPcsaCm2: 10.3 },
    { id: 'gluteus_medius_r',     region: 'HR', joint: 'proximal',  refForceN: 310, refMomentArmM: 0.030, refPcsaCm2: 10.3 },
    { id: 'quadriceps_femoris_l', region: 'HL', joint: 'middle',    refForceN: 340, refMomentArmM: 0.026, refPcsaCm2: 11.3 },
    { id: 'quadriceps_femoris_r', region: 'HR', joint: 'middle',    refForceN: 340, refMomentArmM: 0.026, refPcsaCm2: 11.3 },
    { id: 'biceps_femoris_l',     region: 'HL', joint: 'proximal',  refForceN: 265, refMomentArmM: 0.029, refPcsaCm2: 8.8 },
    { id: 'biceps_femoris_r',     region: 'HR', joint: 'proximal',  refForceN: 265, refMomentArmM: 0.029, refPcsaCm2: 8.8 },
    { id: 'gastrocnemius_l',      region: 'HL', joint: 'distal',    refForceN: 220, refMomentArmM: 0.024, refPcsaCm2: 7.3 },
    { id: 'gastrocnemius_r',      region: 'HR', joint: 'distal',    refForceN: 220, refMomentArmM: 0.024, refPcsaCm2: 7.3 },
    { id: 'longissimus_dorsi_l',  region: 'spine', joint: 'lumbar', refForceN: 280, refMomentArmM: 0.032, refPcsaCm2: 9.3 },
    { id: 'longissimus_dorsi_r',  region: 'spine', joint: 'lumbar', refForceN: 280, refMomentArmM: 0.032, refPcsaCm2: 9.3 },
    { id: 'rectus_abdominis_l',   region: 'spine', joint: 'thorax', refForceN: 175, refMomentArmM: 0.030, refPcsaCm2: 5.8 },
    { id: 'rectus_abdominis_r',   region: 'spine', joint: 'thorax', refForceN: 175, refMomentArmM: 0.030, refPcsaCm2: 5.8 },
    { id: 'splenius_cervicis',    region: 'neck', joint: 'neck',    refForceN: 140, refMomentArmM: 0.022, refPcsaCm2: 4.7 },
    { id: 'caudofemoralis_tail_l', region: 'tail', joint: 'tail',   refForceN: 95,  refMomentArmM: 0.018, refPcsaCm2: 3.2 },
    { id: 'caudofemoralis_tail_r', region: 'tail', joint: 'tail',   refForceN: 95,  refMomentArmM: 0.018, refPcsaCm2: 3.2 },
    { id: 'diaphragm_intercostal', region: 'thorax', joint: 'breath', refForceN: 65, refMomentArmM: 0.045, refPcsaCm2: 2.2 },
]);

const LEG_IDS = ['FL', 'FR', 'HL', 'HR'];

/**
 * Exact 3-segment leg forward kinematics + analytical 3x3 Jacobian wrt (qAbd, qProx, qMid).
 * Distal ankle angle qDist is coupled smoothly to keep paw pad roughly horizontal on level ground.
 * Returns paw position relative to hip/shoulder socket in torso body frame.
 */
function evalLegKinematics(L1, L2, L3, qAbd, qProx, qMid, qDist) {
    const a1 = qProx;
    const a2 = qProx + qMid;
    const a3 = qProx + qMid + qDist;
    const s1 = Math.sin(a1), c1 = Math.cos(a1);
    const s2 = Math.sin(a2), c2 = Math.cos(a2);
    const s3 = Math.sin(a3), c3 = Math.cos(a3);

    // Sagittal plane (x forward, z downward from socket)
    const xSag = L1 * s1 + L2 * s2 + L3 * s3;
    const zSag = -(L1 * c1 + L2 * c2 + L3 * c3);

    const ca = Math.cos(qAbd), sa = Math.sin(qAbd);
    // Abduction rotates (0, zSag) around local X axis: positive qAbd moves paw in +Y
    const px = xSag;
    const py = -zSag * sa;
    const pz = zSag * ca;

    // Partial derivatives wrt [qAbd, qProx, qMid]
    const dx_dq1 = L1 * c1 + L2 * c2 + L3 * c3;
    const dz_dq1 = L1 * s1 + L2 * s2 + L3 * s3;
    const dx_dq2 = L2 * c2 + L3 * c3;
    const dz_dq2 = L2 * s2 + L3 * s3;

    // 3x3 Jacobian: rows = [px, py, pz], cols = [qAbd, qProx, qMid]
    const J = [
        [0,             dx_dq1,      dx_dq2],
        [-zSag * ca,   -dz_dq1 * sa, -dz_dq2 * sa],
        [-zSag * sa,    dz_dq1 * ca,  dz_dq2 * ca],
    ];

    return { pos: [px, py, pz], J };
}

/** Closed-form planar 2-link+ankle inverse kinematics for foot placement targets. */
function solveLegIK(L1, L2, L3, targetBodyRel, isForelimb) {
    const [tx, ty, tz] = targetBodyRel;
    // Abduction angle to align vertical plane with (ty, tz)
    const rYZ = Math.hypot(ty, tz);
    const qAbd = clamp(Math.atan2(ty, Math.max(0.02, -tz)), -0.55, 0.55);
    const zSag = -Math.max(0.04, rYZ);

    // Keep distal paw roughly vertical (a3 = 0 => paw straight down from wrist/hock)
    const wx = tx;
    const wz = zSag + L3; // target wrist/hock position relative to socket
    const maxR = (L1 + L2) * 0.96;
    const minR = Math.abs(L1 - L2) + 0.03;
    const dist = clamp(Math.hypot(wx, wz), minR, maxR);

    const cosKnee = clamp((L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2), -0.98, 0.98);
    const interiorKnee = Math.acos(cosKnee);
    // Forelimb elbow bends backward (qMid > 0 when qProx < 0); hindlimb stifle bends forward (qMid < 0 when qProx > 0)
    const dirSign = isForelimb ? 1 : -1;
    const qMid = dirSign * (Math.PI - interiorKnee);

    const phi = Math.atan2(wx, -wz);
    const cosAlpha = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -0.98, 0.98);
    const alpha = Math.acos(cosAlpha);
    const qProx = phi - dirSign * alpha;
    const qDist = -(qProx + qMid);

    return [
        clamp(qAbd, -0.55, 0.55),
        clamp(qProx, -1.45, 1.45),
        clamp(qMid, -2.35, 2.35),
        clamp(qDist, -1.35, 1.35),
    ];
}

// ============================================================================
// QuadrupedAnimal Class
// ============================================================================

export class QuadrupedAnimal {
    /**
     * @param {object} [options]
     * @param {string} [options.species='red_fox']
     * @param {number} [options.shoulderHeightM=0.36] - clamped to [0.18, 0.65] m
     * @param {number[]} [options.position] - initial world [x, y, z] of torso COM
     * @param {number} [options.yawRad=0]
     */
    constructor(options = {}) {
        const spec = QUADRUPED_SPECIES[options.species] ?? QUADRUPED_SPECIES.red_fox;
        this.species = spec.id;
        this.spec = deepClone(spec);

        this.shoulderHeightM = clamp(options.shoulderHeightM ?? spec.refShoulderHeightM, 0.18, 0.65);
        this.lengthScale = this.shoulderHeightM / spec.refShoulderHeightM;
        const lam = this.lengthScale;

        // Exact allometric scaling: m ~ L^3, I ~ m * L^2 ~ L^5, PCSA & F_max ~ L^2
        this.totalMassKg = spec.refMassKg * lam * lam * lam;
        this.bodyLengthM = this.shoulderHeightM * spec.bodyLengthToHeight;
        this.hipWidthM = this.shoulderHeightM * spec.hipWidthToHeight;
        this.tailLengthM = this.shoulderHeightM * spec.tailLengthToHeight;

        // Build all 19 anatomical quadruped segments with exact mass sum = totalMassKg
        this.segments = {};
        let segMassCheck = 0;
        for (const [name, s] of Object.entries(QUADRUPED_SEGMENT_TABLE)) {
            const m = this.totalMassKg * s.massFrac;
            segMassCheck += m;
            const lengthM = this.shoulderHeightM * s.lenFrac;
            const radiusM = this.shoulderHeightM * s.radFrac;
            // Solid cylinder inertia about COM: I_trans = m*(3r^2 + L^2)/12, I_axial = 0.5*m*r^2
            const iTrans = m * (3 * radiusM * radiusM + lengthM * lengthM) / 12;
            const iAxial = 0.5 * m * radiusM * radiusM;
            this.segments[name] = {
                name,
                massKg: m,
                massFraction: s.massFrac,
                lengthM,
                radiusM,
                densityKgM3: s.density,
                inertiaKgM2: [iAxial, iTrans, iTrans],
            };
        }
        // Normalize tiny floating drift if any
        if (Math.abs(segMassCheck - this.totalMassKg) > 1e-12) {
            this.totalMassKg = segMassCheck;
        }

        // Composite torso principal moments of inertia (exact ~ m * L^2 ~ L^5 scaling!)
        const rx = this.hipWidthM * 0.42;
        const ry = this.bodyLengthM * 0.36;
        const rz = this.bodyLengthM * 0.40;
        this.torsoInertiaKgM2 = [
            this.totalMassKg * rx * rx, // roll Ixx
            this.totalMassKg * ry * ry, // pitch Iyy
            this.totalMassKg * rz * rz, // yaw Izz
        ];

        // 24 native quadruped muscle groups with coherent allometric PCSA ~ L^2 scaling
        this.muscles = {};
        const scaleVsFox = this.shoulderHeightM / 0.36;
        for (const ms of QUADRUPED_MUSCLE_SPECS) {
            const pcsaCm2 = ms.refPcsaCm2 * scaleVsFox * scaleVsFox;
            const peakForceN = ms.refForceN * scaleVsFox * scaleVsFox;
            const momentArmM = ms.refMomentArmM * scaleVsFox;
            const peakTorqueNm = peakForceN * momentArmM;
            this.muscles[ms.id] = {
                id: ms.id,
                region: ms.region,
                joint: ms.joint,
                pcsaCm2,
                peakForceN,
                momentArmM,
                basePeakTorqueNm: peakTorqueNm,
                admissibleTorqueNm: peakTorqueNm,
                activation: 0,
                fatigue: 0,
            };
        }

        // Elastic series tendons (stiffness ~ L^1)
        this.tendons = {
            calcaneal_hl:      { stiffnessNM: 4800 * lam, strainM: 0, storedEnergyJ: 0 },
            calcaneal_hr:      { stiffnessNM: 4800 * lam, strainM: 0, storedEnergyJ: 0 },
            digital_flexor_fl: { stiffnessNM: 3900 * lam, strainM: 0, storedEnergyJ: 0 },
            digital_flexor_fr: { stiffnessNM: 3900 * lam, strainM: 0, storedEnergyJ: 0 },
            nuchal_ligament:   { stiffnessNM: 2200 * lam, strainM: 0, storedEnergyJ: 0 },
        };

        // Skin & fur integument scaled coherently
        this.integument = {
            ...deepClone(spec.fur),
            skinThicknessMm: spec.fur.skinThicknessMm * Math.pow(lam, 0.5),
            guardHairLengthM: spec.fur.guardHairLengthM * Math.pow(lam, 0.35),
        };

        // Articulated axial joints (spine, neck, tail) with physiological limits
        this.axialJoints = {
            lumbar_pitch:   { angleRad: 0, velRadS: 0, minRad: -0.45, maxRad: 0.55 },
            lumbar_yaw:     { angleRad: 0, velRadS: 0, minRad: -0.55, maxRad: 0.55 },
            thoracic_pitch: { angleRad: 0, velRadS: 0, minRad: -0.30, maxRad: 0.35 },
            thoracic_yaw:   { angleRad: 0, velRadS: 0, minRad: -0.45, maxRad: 0.45 },
            neck_pitch:     { angleRad: 0.25, velRadS: 0, minRad: -0.65, maxRad: 0.95 },
            neck_yaw:       { angleRad: 0, velRadS: 0, minRad: -0.95, maxRad: 0.95 },
            tail_pitch:     { angleRad: -0.15, velRadS: 0, minRad: -0.95, maxRad: 0.95 },
            tail_yaw:       { angleRad: 0, velRadS: 0, minRad: -1.05, maxRad: 1.05 },
        };

        // Limb segment lengths & hip/shoulder socket attachments in torso body frame
        const L1 = this.shoulderHeightM * 0.42;
        const L2 = this.shoulderHeightM * 0.40;
        const L3 = this.shoulderHeightM * 0.26;
        const halfL = this.bodyLengthM * 0.42;
        const halfW = this.hipWidthM * 0.50;
        const socketZ = -this.shoulderHeightM * 0.06;

        // Nominal standing height: sockets sit at 0.88 * H above ground
        this.nominalStandingComZ = this.shoulderHeightM * 0.94;
        const nominalPawRelZ = -(this.nominalStandingComZ + socketZ); // ~ -0.88 * H

        // Compliant plantar paw pad Kelvin-Voigt contact parameters (Froude scaled!)
        // Target quiet standing pad compression ~ 0.012 * H
        const padLinearK = (this.totalMassKg * GRAVITY_STANDARD * 0.25) / (0.012 * this.shoulderHeightM);
        const padNonlinearK = padLinearK * 14.0 / Math.sqrt(Math.max(1e-4, this.shoulderHeightM));
        const padDamping = 2.0 * 0.72 * Math.sqrt(padLinearK * (this.totalMassKg * 0.25));

        const legDefs = [
            { id: 'FL', isFore: true,  side: 1,  socket: [ halfL,  halfW, socketZ], diagGroup: 0 },
            { id: 'FR', isFore: true,  side: -1, socket: [ halfL, -halfW, socketZ], diagGroup: 1 },
            { id: 'HL', isFore: false, side: 1,  socket: [-halfL,  halfW, socketZ], diagGroup: 1 },
            { id: 'HR', isFore: false, side: -1, socket: [-halfL, -halfW, socketZ], diagGroup: 0 },
        ];

        this.legs = {};
        for (const ld of legDefs) {
            const nomQ = solveLegIK(L1, L2, L3, [0, 0, nominalPawRelZ], ld.isFore);
            const fk = evalLegKinematics(L1, L2, L3, nomQ[0], nomQ[1], nomQ[2], nomQ[3]);
            this.legs[ld.id] = {
                id: ld.id,
                isFore: ld.isFore,
                side: ld.side,
                diagGroup: ld.diagGroup,
                socketLocal: ld.socket,
                segmentLengthsM: [L1, L2, L3],
                nominalAnglesRad: [...nomQ],
                anglesRad: [...nomQ], // [qAbd, qProx, qMid, qDist]
                velRadS: [0, 0, 0, 0],
                jointLimits: [
                    [-0.55, 0.55],
                    [-1.45, 1.45],
                    [-2.35, 2.35],
                    [-1.35, 1.35],
                ],
                pawPad: {
                    radiusM: this.shoulderHeightM * 0.062,
                    linearStiffnessNM: padLinearK,
                    nonlinearStiffnessNM15: padNonlinearK,
                    dampingNSM: padDamping,
                    frictionMu: spec.pawFrictionMu,
                    penetrationM: 0,
                    inContact: false,
                    grfWorldN: [0, 0, 0],
                    worldPos: [ld.socket[0] + fk.pos[0], ld.socket[1] + fk.pos[1], 0],
                    worldVel: [0, 0, 0],
                },
                swingPhase: 0,
                inSwing: false,
                swingStartWorld: [0, 0, 0],
                swingTargetWorld: [0, 0, 0],
                lastMuscleTorqueNm: [0, 0, 0],
            };
        }

        // 6-DOF torso state (start cleanly at quiet stance pad equilibrium!)
        const eqPen = 0.011 * this.shoulderHeightM;
        this.pos = Array.isArray(options.position)
            ? [...options.position]
            : [0, 0, this.nominalStandingComZ - eqPen];
        this.vel = [0, 0, 0];
        this.rpy = [0, 0, options.yawRad ?? 0]; // [roll, pitch, yaw]
        this.omega = [0, 0, 0]; // body-frame angular velocity [wx, wy, wz]

        // Locomotion, breathing & sensed-state tracking
        this.simTimeS = 0;
        this.gaitPhase = 0; // 0..1 cycle
        this.breathPhaseRad = 0;
        this.breathRateBpm = spec.restBreathRateBpm;
        this.thoraxExpansion01 = 0;
        this.thoraxCircumferenceM = this.shoulderHeightM * 1.15;
        this.lungTidalVolumeL = 0.012 * this.totalMassKg; // ~12 mL/kg mammalian tidal volume
        this.sensedGroundZ = 0;
        this.sensedFrontGroundZ = 0;
        this.sensedRearGroundZ = 0;
        this.collapsed = false;
        this.lastTailReactionTorqueBodyNm = [0, 0, 0];

        this._updateWorldPawKinematics();
    }

    _updateWorldPawKinematics() {
        const [roll, pitch, yaw] = this.rpy;
        for (const id of LEG_IDS) {
            const leg = this.legs[id];
            const [L1, L2, L3] = leg.segmentLengthsM;
            const [q0, q1, q2, q3] = leg.anglesRad;
            const fk = evalLegKinematics(L1, L2, L3, q0, q1, q2, q3);
            const relBody = [
                leg.socketLocal[0] + fk.pos[0],
                leg.socketLocal[1] + fk.pos[1],
                leg.socketLocal[2] + fk.pos[2],
            ];
            const relWorld = bodyToWorld(relBody, roll, pitch, yaw);
            leg.pawPad.worldPos = [
                this.pos[0] + relWorld[0],
                this.pos[1] + relWorld[1],
                this.pos[2] + relWorld[2],
            ];

            // Paw velocity in body frame: J * dq + omega x relBody
            const [dq0, dq1, dq2] = leg.velRadS;
            const vLegBody = [
                fk.J[0][0] * dq0 + fk.J[0][1] * dq1 + fk.J[0][2] * dq2,
                fk.J[1][0] * dq0 + fk.J[1][1] * dq1 + fk.J[1][2] * dq2,
                fk.J[2][0] * dq0 + fk.J[2][1] * dq1 + fk.J[2][2] * dq2,
            ];
            const wXr = cross3(this.omega, relBody);
            const vRelWorld = bodyToWorld([
                vLegBody[0] + wXr[0],
                vLegBody[1] + wXr[1],
                vLegBody[2] + wXr[2],
            ], roll, pitch, yaw);
            leg.pawPad.worldVel = [
                this.vel[0] + vRelWorld[0],
                this.vel[1] + vRelWorld[1],
                this.vel[2] + vRelWorld[2],
            ];
        }
    }

    /**
     * Collect strictly sensed proprioceptive, vestibular, and plantar contact readings.
     * The controller reads ONLY this object (never privileged terrain heights or sky-hook goals).
     */
    getSensedState() {
        const contactCount = LEG_IDS.reduce((c, id) => c + (this.legs[id].pawPad.inContact ? 1 : 0), 0);
        const totalGrfWorld = [0, 0, 0];
        const pawContacts = {};
        let stanceHeightSum = 0;
        let frontZSum = 0, frontN = 0;
        let rearZSum = 0, rearN = 0;
        const [roll, pitch, yaw] = this.rpy;

        for (const id of LEG_IDS) {
            const leg = this.legs[id];
            const pad = leg.pawPad;
            totalGrfWorld[0] += pad.grfWorldN[0];
            totalGrfWorld[1] += pad.grfWorldN[1];
            totalGrfWorld[2] += pad.grfWorldN[2];

            // Proprioceptive paw offset from torso in world Z via joint angles + IMU roll/pitch
            const [L1, L2, L3] = leg.segmentLengthsM;
            const fk = evalLegKinematics(L1, L2, L3, leg.anglesRad[0], leg.anglesRad[1], leg.anglesRad[2], leg.anglesRad[3]);
            const relBody = [
                leg.socketLocal[0] + fk.pos[0],
                leg.socketLocal[1] + fk.pos[1],
                leg.socketLocal[2] + fk.pos[2],
            ];
            const relWorld = bodyToWorld(relBody, roll, pitch, yaw);
            const pawRelZ = relWorld[2]; // negative when paw is below torso COM

            if (pad.inContact) {
                stanceHeightSum += -pawRelZ;
                const estPawZ = this.pos[2] + pawRelZ;
                if (leg.isFore) { frontZSum += estPawZ; frontN++; }
                else { rearZSum += estPawZ; rearN++; }
            }
            pawContacts[id] = {
                inContact: pad.inContact,
                normalForceN: pad.grfWorldN[2],
                grfWorldN: [...pad.grfWorldN],
                penetrationM: pad.penetrationM,
                proprioceptiveHeightM: -pawRelZ,
            };
        }

        const sensedHeightAbovePawsM = contactCount > 0
            ? stanceHeightSum / contactCount
            : this.nominalStandingComZ;

        const velBody = worldToBody(this.vel, roll, pitch, yaw);

        return {
            vestibular: {
                rollRad: roll,
                pitchRad: pitch,
                yawRad: yaw,
                omegaBodyRadS: [...this.omega],
            },
            proprioception: {
                sensedHeightAbovePawsM,
                velBodyMps: velBody,
                frontStanceZ: frontN > 0 ? frontZSum / frontN : null,
                rearStanceZ: rearN > 0 ? rearZSum / rearN : null,
            },
            pawContacts,
            contactCount,
            totalGrfWorldN: totalGrfWorld,
        };
    }

    /**
     * Get joint torque capacity for a leg from its native quadruped muscle groups.
     */
    _legTorqueLimits(legId) {
        if (legId === 'FL') {
            return [
                this.muscles.latissimus_dorsi_l.admissibleTorqueNm * 0.85,
                this.muscles.latissimus_dorsi_l.admissibleTorqueNm * 1.35,
                this.muscles.triceps_brachii_l.admissibleTorqueNm * 1.45,
            ];
        }
        if (legId === 'FR') {
            return [
                this.muscles.latissimus_dorsi_r.admissibleTorqueNm * 0.85,
                this.muscles.latissimus_dorsi_r.admissibleTorqueNm * 1.35,
                this.muscles.triceps_brachii_r.admissibleTorqueNm * 1.45,
            ];
        }
        if (legId === 'HL') {
            return [
                this.muscles.gluteus_medius_l.admissibleTorqueNm * 0.90,
                (this.muscles.gluteus_medius_l.admissibleTorqueNm + this.muscles.biceps_femoris_l.admissibleTorqueNm) * 0.9,
                this.muscles.quadriceps_femoris_l.admissibleTorqueNm * 1.45,
            ];
        }
        return [
            this.muscles.gluteus_medius_r.admissibleTorqueNm * 0.90,
            (this.muscles.gluteus_medius_r.admissibleTorqueNm + this.muscles.biceps_femoris_r.admissibleTorqueNm) * 0.9,
            this.muscles.quadriceps_femoris_r.admissibleTorqueNm * 1.45,
        ];
    }

    /**
     * Advance quadruped physics & sensed-state controller by `dtS`.
     *
     * @param {number} dtS - time step in seconds
     * @param {object} [options]
     * @param {function} [options.terrainHeightFn] - `(x, y) => z` terrain elevation in metres (default flat z = 0)
     * @param {number[]} [options.externalImpulseN=[0,0,0]] - instantaneous external force (N) applied to torso COM during this step
     * @param {object} [options.command] - `{ forwardSpeedMps, yawRateRadS, stepClimbMode, standHeightScale }`
     * @param {boolean} [options.actuatorsEnabled=true] - set `false` for zero-torque collapse counterfactual!
     */
    stepQuadruped(dtS, {
        terrainHeightFn = () => 0,
        externalImpulseN = [0, 0, 0],
        command = {},
        actuatorsEnabled = true,
    } = {}) {
        const dtTotal = Math.max(1e-5, dtS);
        // Sub-step to <= 0.001 s for crisp Kelvin-Voigt contact & joint integration
        const nSub = Math.max(1, Math.ceil(dtTotal / 0.001));
        const dt = dtTotal / nSub;

        const cmdFwd = clamp(command.forwardSpeedMps ?? 0, -0.5, 1.4);
        const cmdYaw = clamp(command.yawRateRadS ?? 0, -2.5, 2.5);
        const standScale = clamp(command.standHeightScale ?? 1.0, 0.72, 1.08);
        const moving = Math.abs(cmdFwd) > 0.02 || Math.abs(cmdYaw) > 0.04;

        for (let s = 0; s < nSub; s++) {
            this.simTimeS += dt;
            const [roll, pitch, yaw] = this.rpy;

            // 1. Thoracic breathing cycle driven by diaphragm_intercostal muscle
            const exertion = clamp(Math.abs(cmdFwd) * 0.6 + Math.abs(cmdYaw) * 0.3, 0, 1);
            this.breathRateBpm = this.spec.restBreathRateBpm * (1.0 + 0.55 * exertion);
            this.breathPhaseRad += TAU * (this.breathRateBpm / 60.0) * dt;
            this.thoraxExpansion01 = 0.5 * (1 - Math.cos(this.breathPhaseRad));
            const baseCirc = this.shoulderHeightM * 1.15;
            this.thoraxCircumferenceM = baseCirc * (1.0 + 0.045 * this.thoraxExpansion01);
            this.muscles.diaphragm_intercostal.activation = actuatorsEnabled ? (0.18 + 0.35 * this.thoraxExpansion01) : 0;

            // 2. Evaluate paw contacts against terrainHeightFn (ZERO force when paw is above terrain!)
            this._updateWorldPawKinematics();
            const totalForceWorld = [
                externalImpulseN[0] || 0,
                externalImpulseN[1] || 0,
                -this.totalMassKg * GRAVITY_STANDARD + (externalImpulseN[2] || 0),
            ];
            const totalTorqueBody = [0, 0, 0];

            for (const id of LEG_IDS) {
                const leg = this.legs[id];
                const pad = leg.pawPad;
                const zTerrain = terrainHeightFn(pad.worldPos[0], pad.worldPos[1]);
                const pen = zTerrain - pad.worldPos[2];
                if (pen > 0) {
                    pad.inContact = true;
                    pad.penetrationM = pen;
                    const vz = pad.worldVel[2];
                    // Nonlinear Hertzian + linear Kelvin-Voigt normal reaction force with physical pad compression saturation
                    const penEff = Math.min(pen, pad.radiusM * 1.55);
                    const fzRaw = pad.linearStiffnessNM * penEff
                        + pad.nonlinearStiffnessNM15 * Math.pow(penEff, 1.5)
                        - pad.dampingNSM * vz;
                    const fz = clamp(fzRaw, 0, this.totalMassKg * GRAVITY_STANDARD * 1.15);
                    // Regularized tangential traction (Coulomb friction cone)
                    const kt = pad.dampingNSM * 2.2;
                    let fx = -kt * pad.worldVel[0];
                    let fy = -kt * pad.worldVel[1];
                    const fTan = Math.hypot(fx, fy);
                    const fMax = pad.frictionMu * fz;
                    if (fTan > fMax && fTan > 1e-12) {
                        const sc = fMax / fTan;
                        fx *= sc;
                        fy *= sc;
                    }
                    pad.grfWorldN = [fx, fy, fz];
                } else {
                    pad.inContact = false;
                    pad.penetrationM = 0;
                    pad.grfWorldN = [0, 0, 0];
                }

                // Accumulate paw GRF onto torso COM & moment
                totalForceWorld[0] += pad.grfWorldN[0];
                totalForceWorld[1] += pad.grfWorldN[1];
                totalForceWorld[2] += pad.grfWorldN[2];

                const rWorld = [
                    pad.worldPos[0] - this.pos[0],
                    pad.worldPos[1] - this.pos[1],
                    pad.worldPos[2] - this.pos[2],
                ];
                const momWorld = cross3(rWorld, pad.grfWorldN);
                const momBody = worldToBody(momWorld, roll, pitch, yaw);
                totalTorqueBody[0] += momBody[0];
                totalTorqueBody[1] += momBody[1];
                totalTorqueBody[2] += momBody[2];
            }

            // Belly/torso ground stop if animal collapses onto the ground!
            const bellyZ = terrainHeightFn(this.pos[0], this.pos[1]) + this.shoulderHeightM * 0.24;
            if (this.pos[2] < bellyZ) {
                const bPen = bellyZ - this.pos[2];
                const kBelly = this.totalMassKg * GRAVITY_STANDARD / (0.015 * this.shoulderHeightM);
                const dBelly = 2.0 * 0.85 * Math.sqrt(kBelly * this.totalMassKg);
                const fBelly = Math.max(0, kBelly * bPen - dBelly * this.vel[2]);
                totalForceWorld[2] += fBelly;
                totalForceWorld[0] -= dBelly * 0.6 * this.vel[0];
                totalForceWorld[1] -= dBelly * 0.6 * this.vel[1];
                totalTorqueBody[0] -= this.torsoInertiaKgM2[0] * 14.0 * this.omega[0];
                totalTorqueBody[1] -= this.torsoInertiaKgM2[1] * 14.0 * this.omega[1];
            }

            // 3. Sensed-state controller (strictly from vestibular + proprioception + paw sensors)
            const sensed = this.getSensedState();
            const H = this.shoulderHeightM;
            const mg = this.totalMassKg * GRAVITY_STANDARD;

            // Track sensed stance ground height & slope from contacted paws (enables blind low-step climbing!)
            if (sensed.proprioception.frontStanceZ !== null) {
                this.sensedFrontGroundZ += (sensed.proprioception.frontStanceZ - this.sensedFrontGroundZ) * clamp(dt * 12, 0, 1);
            }
            if (sensed.proprioception.rearStanceZ !== null) {
                this.sensedRearGroundZ += (sensed.proprioception.rearStanceZ - this.sensedRearGroundZ) * clamp(dt * 12, 0, 1);
            }
            this.sensedGroundZ = 0.5 * (this.sensedFrontGroundZ + this.sensedRearGroundZ);

            // Gait phase progression (4-beat walk at low/climb speeds, diagonal trot at faster speeds)
            const useWalkGait = Math.abs(cmdFwd) < 0.65 || Boolean(command.stepClimbMode);
            const baseGaitHz = useWalkGait ? 1.35 : 1.95;
            const gaitFreqHz = moving ? (baseGaitHz / Math.sqrt(this.lengthScale)) : 0;
            if (moving) {
                this.gaitPhase = (this.gaitPhase + gaitFreqHz * dt) % 1.0;
            } else {
                this.gaitPhase = 0;
            }

            // Active spine curvature during turning & tail counterbalance during lateral sway/roll
            const targetSpineYaw = actuatorsEnabled ? clamp(cmdYaw * 0.24, -0.45, 0.45) : 0;
            this.axialJoints.lumbar_yaw.angleRad += (targetSpineYaw - this.axialJoints.lumbar_yaw.angleRad) * clamp(dt * 8, 0, 1);
            this.axialJoints.thoracic_yaw.angleRad += (targetSpineYaw * 0.75 - this.axialJoints.thoracic_yaw.angleRad) * clamp(dt * 8, 0, 1);

            // Tail dynamic counterbalance: when body rolls/sways right (+roll / -y), tail accelerates
            // in the +tail_yaw direction so its equal-and-opposite reaction torque (-tau_tail)
            // applies a stabilizing restoring moment opposing the roll & lateral sway!
            const latVelSensed = sensed.proprioception.velBodyMps[1];
            const tailCmdYaw = actuatorsEnabled
                ? clamp(sensed.vestibular.rollRad * 2.2 - latVelSensed * 0.95 + sensed.vestibular.omegaBodyRadS[0] * 0.25, -1.0, 1.0)
                : 0;
            const tailI = (this.segments.tail_proximal.massKg + this.segments.tail_distal.massKg) * this.tailLengthM * this.tailLengthM * 0.35;
            const tailKp = 38.0 * tailI;
            const tailKd = 11.0 * tailI;
            const tailTorqueMax = this.muscles.caudofemoralis_tail_l.admissibleTorqueNm;
            const tailTorque = actuatorsEnabled
                ? clamp(tailKp * (tailCmdYaw - this.axialJoints.tail_yaw.angleRad) - tailKd * this.axialJoints.tail_yaw.velRadS, -tailTorqueMax, tailTorqueMax)
                : 0;
            const tailAcc = (tailTorque - 0.8 * tailI * this.axialJoints.tail_yaw.velRadS) / Math.max(1e-6, tailI);
            this.axialJoints.tail_yaw.velRadS += tailAcc * dt;
            this.axialJoints.tail_yaw.angleRad = clamp(
                this.axialJoints.tail_yaw.angleRad + this.axialJoints.tail_yaw.velRadS * dt,
                this.axialJoints.tail_yaw.minRad,
                this.axialJoints.tail_yaw.maxRad,
            );
            // Equal and opposite tail reaction torque assists torso roll stabilization (strictly stabilizing!)
            const tailReactRoll = -tailTorque * 0.55;
            const tailReactYaw = -tailTorque * 0.15;
            this.lastTailReactionTorqueBodyNm = [tailReactRoll, 0, tailReactYaw];
            totalTorqueBody[0] += tailReactRoll;
            totalTorqueBody[2] += tailReactYaw;

            this.muscles.caudofemoralis_tail_l.activation = clamp(Math.max(0, tailTorque) / Math.max(1e-4, tailTorqueMax), 0, 1);
            this.muscles.caudofemoralis_tail_r.activation = clamp(Math.max(0, -tailTorque) / Math.max(1e-4, tailTorqueMax), 0, 1);
            this.muscles.longissimus_dorsi_l.activation = actuatorsEnabled ? clamp(0.12 + Math.max(0, targetSpineYaw), 0, 1) : 0;
            this.muscles.longissimus_dorsi_r.activation = actuatorsEnabled ? clamp(0.12 + Math.max(0, -targetSpineYaw), 0, 1) : 0;

            // Desired torso height & pitch from sensed stance geometry
            const stepRiseSensed = clamp(this.sensedFrontGroundZ - this.sensedRearGroundZ, -0.15 * H, 0.40 * H);
            const desiredHeightAbovePaws = this.nominalStandingComZ * standScale + Math.max(0, stepRiseSensed) * 0.22;
            const slopePitch = Math.atan2(this.sensedFrontGroundZ - this.sensedRearGroundZ, this.bodyLengthM * 0.84);
            // ZYX Euler: negative pitch raises nose (+X up)!
            const desiredPitch = clamp(-0.78 * slopePitch, -0.32, 0.32);

            // Virtual Model Control desired wrench in body frame (strictly from sensed state)
            const hErr = desiredHeightAbovePaws - sensed.proprioception.sensedHeightAbovePawsM;
            const vzSensed = sensed.proprioception.velBodyMps[2];
            const vxSensed = sensed.proprioception.velBodyMps[0];
            const vySensed = sensed.proprioception.velBodyMps[1];

            // Scale VMC gains cleanly with body mass and height (Froude consistent!)
            // Vestibular gravity-slope feedforward (-mg*sin(pitch)) enables clean push-off while climbing a step!
            const wnZ = 14.0 / Math.sqrt(this.lengthScale);
            const fzDesTotal = clamp(
                mg + this.totalMassKg * (wnZ * wnZ * hErr - 1.65 * wnZ * vzSensed),
                0.15 * mg,
                2.6 * mg,
            );
            const fxDesTotal = clamp(
                this.totalMassKg * 22.0 * (cmdFwd - vxSensed),
                -0.65 * mg,
                0.65 * mg,
            );
            // Bound commanded lateral force so its roll moment (h * Fy) stays within stance roll authority (mg * halfW)
            const maxSafeFy = 0.26 * mg;
            const fyDesTotal = clamp(this.totalMassKg * (-10.0 * vySensed), -maxSafeFy, maxSafeFy);

            const rollErr = 0 - sensed.vestibular.rollRad;
            const pitchErr = desiredPitch - sensed.vestibular.pitchRad;
            const tauRollDes = this.torsoInertiaKgM2[0] * (280.0 * rollErr - 38.0 * sensed.vestibular.omegaBodyRadS[0]);
            const tauPitchDes = this.torsoInertiaKgM2[1] * (220.0 * pitchErr - 32.0 * sensed.vestibular.omegaBodyRadS[1]);
            const tauYawDes = this.torsoInertiaKgM2[2] * (24.0 * (cmdYaw - sensed.vestibular.omegaBodyRadS[2]));

            // Exact whole-body moment compensation for horizontal traction forces acting at paw height z = -h:
            const hEff = Math.max(0.1 * H, sensed.proprioception.sensedHeightAbovePawsM);
            const tauRollFz = tauRollDes - 0.55 * hEff * fyDesTotal;
            const tauPitchFz = tauPitchDes + 0.55 * hEff * fxDesTotal;

            // Determine stance vs swing for each leg using continuous per-leg phase.
            // Use 4-beat lateral-sequence walk (duty = 0.76 -> >=3 paws always in stance) for
            // walking, turning & step-climbing stability, switching to diagonal trot at faster speeds.
            const swingDuty = useWalkGait ? 0.24 : 0.32;
            // In stepClimbMode, sequence front pair then hind pair so left/right paws step onto
            // a riser right after each other without prolonged sideways straddling; always >=3 paws in stance!
            const walkPhaseOffsets = command.stepClimbMode
                ? { FR: 0.0, FL: 0.25, HR: 0.50, HL: 0.75 }
                : { HR: 0.0, FR: 0.25, HL: 0.50, FL: 0.75 };
            let stanceLegs = [];
            for (const id of LEG_IDS) {
                const leg = this.legs[id];
                const phaseOffset = useWalkGait ? walkPhaseOffsets[id] : (leg.diagGroup === 0 ? 0.0 : 0.5);
                const legPhase = (this.gaitPhase + phaseOffset) % 1.0;
                const shouldSwing = moving && actuatorsEnabled && legPhase < swingDuty;
                leg.inSwing = shouldSwing;
                leg.swingPhase = shouldSwing ? (legPhase / swingDuty) : ((legPhase - swingDuty) / (1.0 - swingDuty));
                if (!shouldSwing) stanceLegs.push(leg);
            }
            if (stanceLegs.length === 0) stanceLegs = LEG_IDS.map(id => this.legs[id]);

            // Distribute desired virtual forces across stance legs via exact 3x3 minimum-norm wrench solve:
            //   A * fz = [fzDesTotal, tauRollFz, tauPitchFz]^T, rows = [1, y_i, -x_i]
            // Guarantees ZERO parasitic roll/pitch moment when lifting any leg in a 3-stance walk!
            const nStance = stanceLegs.length;
            const halfL = this.bodyLengthM * 0.42;
            const halfW = this.hipWidthM * 0.50;
            const fzByLeg = {};
            if (nStance >= 3) {
                // Assemble G = A * A^T (symmetric 3x3)
                let g00 = 0, g01 = 0, g02 = 0, g11 = 0, g12 = 0, g22 = 0;
                const rows = [];
                for (const sl of stanceLegs) {
                    const xi = sl.isFore ? halfL : -halfL;
                    const yi = sl.side * halfW;
                    const r0 = 1, r1 = yi, r2 = -xi;
                    rows.push({ id: sl.id, r0, r1, r2 });
                    g00 += r0 * r0; g01 += r0 * r1; g02 += r0 * r2;
                    g11 += r1 * r1; g12 += r1 * r2; g22 += r2 * r2;
                }
                // Regularize tiny diagonal epsilon for conditioning
                g00 += 1e-6; g11 += 1e-6; g22 += 1e-6;
                // Analytical 3x3 symmetric inverse of G
                const c00 = g11 * g22 - g12 * g12;
                const c01 = -(g01 * g22 - g12 * g02);
                const c02 = g01 * g12 - g11 * g02;
                const c11 = g00 * g22 - g02 * g02;
                const c12 = -(g00 * g12 - g01 * g02);
                const c22 = g00 * g11 - g01 * g01;
                const det = g00 * c00 + g01 * c01 + g02 * c02;
                const invDet = Math.abs(det) > 1e-12 ? 1.0 / det : 0;
                const b0 = fzDesTotal, b1 = tauRollFz, b2 = tauPitchFz;
                const lam0 = (c00 * b0 + c01 * b1 + c02 * b2) * invDet;
                const lam1 = (c01 * b0 + c11 * b1 + c12 * b2) * invDet;
                const lam2 = (c02 * b0 + c12 * b1 + c22 * b2) * invDet;
                for (const rw of rows) {
                    fzByLeg[rw.id] = clamp(rw.r0 * lam0 + rw.r1 * lam1 + rw.r2 * lam2, 0.02 * mg, 0.90 * mg);
                }
            } else {
                for (const sl of stanceLegs) {
                    const signX = sl.isFore ? 1 : -1;
                    const signY = sl.side;
                    fzByLeg[sl.id] = clamp(
                        fzDesTotal / nStance + (tauRollFz * signY) / (nStance * halfW) - (tauPitchFz * signX) / (nStance * halfL),
                        0.02 * mg,
                        0.90 * mg,
                    );
                }
            }

            const stridePeriodS = gaitFreqHz > 1e-4 ? (1.0 / gaitFreqHz) : 0.5;
            const stanceDurS = stridePeriodS * (1.0 - swingDuty);
            const halfStrideX = clamp(cmdFwd * stanceDurS * 0.52, -0.28 * H, 0.28 * H);

            for (const id of LEG_IDS) {
                const leg = this.legs[id];
                const [L1, L2, L3] = leg.segmentLengthsM;
                const [q0, q1, q2, q3] = leg.anglesRad;
                const fk = evalLegKinematics(L1, L2, L3, q0, q1, q2, q3);
                const grfBody = worldToBody(leg.pawPad.grfWorldN, roll, pitch, yaw);

                // Generalized joint torque applied BY ground ON leg: +J^T * F_grf_body
                const tauGrf = [
                    fk.J[0][0] * grfBody[0] + fk.J[1][0] * grfBody[1] + fk.J[2][0] * grfBody[2],
                    fk.J[0][1] * grfBody[0] + fk.J[1][1] * grfBody[1] + fk.J[2][1] * grfBody[2],
                    fk.J[0][2] * grfBody[0] + fk.J[1][2] * grfBody[1] + fk.J[2][2] * grfBody[2],
                ];

                let tauMuscle = [0, 0, 0];
                const tLimits = this._legTorqueLimits(id);
                const halfYawArcY = clamp(cmdYaw * (leg.isFore ? halfL : -halfL) * stanceDurS * 0.45, -0.16 * H, 0.16 * H);
                const halfYawArcX = clamp(-cmdYaw * (leg.side * halfW) * stanceDurS * 0.45, -0.14 * H, 0.14 * H);

                if (actuatorsEnabled) {
                    if (leg.inSwing) {
                        // Swing leg: cycloidal horizontal trajectory (-cos(pi*u)) guarantees ZERO horizontal
                        // scuff/braking velocity at touchdown, plus Raibert capture-point lateral stepping
                        // (`captureY`) using vestibular roll & lateral velocity to stabilize stance width!
                        const u = leg.swingPhase; // 0..1
                        const arcProfile = command.stepClimbMode
                            ? Math.pow(Math.sin(Math.PI * u), 0.40)
                            : Math.sin(Math.PI * u);
                        const liftHeight = H * (command.stepClimbMode ? 0.48 : 0.30) * arcProfile;
                        const sweepCoord = -Math.cos(Math.PI * u); // -1 at liftoff -> +1 at touchdown
                        const captureY = clamp(0.16 * vySensed - 0.35 * sensed.vestibular.rollRad * H, -0.18 * H, 0.18 * H);
                        const swingX = (halfStrideX + halfYawArcX) * sweepCoord;
                        const swingY = halfYawArcY * sweepCoord + captureY * u;
                        const targetHoriz = [
                            swingX,
                            swingY,
                            -(desiredHeightAbovePaws + leg.socketLocal[2]) + liftHeight,
                        ];
                        const targetRel = worldToBody(targetHoriz, roll, pitch, 0);
                        const qTarget = solveLegIK(L1, L2, L3, targetRel, leg.isFore);
                        const kpSwing = 62.0 * this.totalMassKg * H * H;
                        const kdSwing = 6.0 * this.totalMassKg * H * H;
                        tauMuscle = [
                            clamp(kpSwing * (qTarget[0] - q0) - kdSwing * leg.velRadS[0], -tLimits[0], tLimits[0]),
                            clamp(kpSwing * (qTarget[1] - q1) - kdSwing * leg.velRadS[1], -tLimits[1], tLimits[1]),
                            clamp(kpSwing * (qTarget[2] - q2) - kdSwing * leg.velRadS[2], -tLimits[2], tLimits[2]),
                        ];
                        leg.anglesRad[3] = qTarget[3];
                    } else {
                        // Stance leg: exact pseudoinverse vertical force + yaw/propulsion traction
                        const signX = leg.isFore ? 1 : -1;
                        const signY = leg.side; // +1 left, -1 right
                        const fzLeg = fzByLeg[id] ?? (fzDesTotal / nStance);
                        const fxLeg = clamp(
                            fxDesTotal / nStance - (tauYawDes * signY) / (nStance * halfW),
                            -leg.pawPad.frictionMu * fzLeg,
                            leg.pawPad.frictionMu * fzLeg,
                        );
                        const fyLeg = clamp(
                            fyDesTotal / nStance + (tauYawDes * signX) / (nStance * halfL),
                            -leg.pawPad.frictionMu * fzLeg,
                            leg.pawPad.frictionMu * fzLeg,
                        );

                        // Rotate desired horizontal-frame GRF [fxLeg, fyLeg, fzLeg] into torso body frame
                        // using vestibular (roll, pitch) so J^T exactly cancels gravity tilt components!
                        const fDesBody = worldToBody([fxLeg, fyLeg, fzLeg], roll, pitch, 0);
                        const tauVmc = [
                            -(fk.J[0][0] * fDesBody[0] + fk.J[1][0] * fDesBody[1] + fk.J[2][0] * fDesBody[2]),
                            -(fk.J[0][1] * fDesBody[0] + fk.J[1][1] * fDesBody[1] + fk.J[2][1] * fDesBody[2]),
                            -(fk.J[0][2] * fDesBody[0] + fk.J[1][2] * fDesBody[1] + fk.J[2][2] * fDesBody[2]),
                        ];

                        // Continuous stance sweep horizontally, while blending vestibular roll/pitch
                        // stabilization and vertical terrain compliance on steps.
                        const uSt = moving ? leg.swingPhase : 0.5;
                        const stanceSweepX = moving ? (halfStrideX + halfYawArcX) * (1 - 2 * uSt) : 0;
                        const stanceSweepY = moving ? halfYawArcY * (1 - 2 * uSt) : 0;
                        const curRelHoriz = bodyToWorld([fk.pos[0], fk.pos[1], fk.pos[2]], roll, pitch, 0);
                        const nomPawZ = -(desiredHeightAbovePaws + leg.socketLocal[2]);
                        const rollCompZ = clamp(
                            (sensed.vestibular.rollRad + 0.14 * sensed.vestibular.omegaBodyRadS[0]) * signY * halfW * 0.65,
                            -0.22 * H,
                            0.22 * H,
                        );
                        const pitchCompZ = clamp(
                            -((sensed.vestibular.pitchRad - desiredPitch) + 0.14 * sensed.vestibular.omegaBodyRadS[1]) * signX * halfL * 0.55,
                            -0.22 * H,
                            0.22 * H,
                        );
                        const baseZ = command.stepClimbMode && leg.pawPad.inContact
                            ? clamp(0.55 * curRelHoriz[2] + 0.45 * nomPawZ, -0.96 * H, -0.42 * H)
                            : nomPawZ;
                        const targetHoriz = [
                            stanceSweepX,
                            stanceSweepY,
                            baseZ + rollCompZ + pitchCompZ,
                        ];
                        const targetRel = worldToBody(targetHoriz, roll, pitch, 0);
                        const qNom = solveLegIK(L1, L2, L3, targetRel, leg.isFore);
                        const kpPost = 11.0 * this.totalMassKg * H * H;
                        const kdPost = 2.6 * this.totalMassKg * H * H;

                        tauMuscle = [
                            clamp(tauVmc[0] + kpPost * (qNom[0] - q0) - kdPost * leg.velRadS[0], -tLimits[0], tLimits[0]),
                            clamp(tauVmc[1] + kpPost * (qNom[1] - q1) - kdPost * leg.velRadS[1], -tLimits[1], tLimits[1]),
                            clamp(tauVmc[2] + kpPost * (qNom[2] - q2) - kdPost * leg.velRadS[2], -tLimits[2], tLimits[2]),
                        ];
                        // Keep distal paw aligned with ground
                        leg.anglesRad[3] = clamp(-(q1 + q2), leg.jointLimits[3][0], leg.jointLimits[3][1]);
                    }
                }

                leg.lastMuscleTorqueNm = [...tauMuscle];

                // Update tendon strain energy & muscle activations from realized joint torques
                const loadMag = Math.hypot(tauMuscle[1], tauMuscle[2]);
                if (id === 'HL') {
                    this.muscles.gluteus_medius_l.activation = clamp(Math.abs(tauMuscle[1]) / tLimits[1], 0, 1);
                    this.muscles.quadriceps_femoris_l.activation = clamp(Math.abs(tauMuscle[2]) / tLimits[2], 0, 1);
                    this.tendons.calcaneal_hl.strainM = (loadMag / Math.max(1e-3, L3)) / this.tendons.calcaneal_hl.stiffnessNM;
                    this.tendons.calcaneal_hl.storedEnergyJ = 0.5 * this.tendons.calcaneal_hl.stiffnessNM * Math.pow(this.tendons.calcaneal_hl.strainM, 2);
                } else if (id === 'HR') {
                    this.muscles.gluteus_medius_r.activation = clamp(Math.abs(tauMuscle[1]) / tLimits[1], 0, 1);
                    this.muscles.quadriceps_femoris_r.activation = clamp(Math.abs(tauMuscle[2]) / tLimits[2], 0, 1);
                    this.tendons.calcaneal_hr.strainM = (loadMag / Math.max(1e-3, L3)) / this.tendons.calcaneal_hr.stiffnessNM;
                    this.tendons.calcaneal_hr.storedEnergyJ = 0.5 * this.tendons.calcaneal_hr.stiffnessNM * Math.pow(this.tendons.calcaneal_hr.strainM, 2);
                } else if (id === 'FL') {
                    this.muscles.latissimus_dorsi_l.activation = clamp(Math.abs(tauMuscle[1]) / tLimits[1], 0, 1);
                    this.muscles.triceps_brachii_l.activation = clamp(Math.abs(tauMuscle[2]) / tLimits[2], 0, 1);
                    this.tendons.digital_flexor_fl.strainM = (loadMag / Math.max(1e-3, L3)) / this.tendons.digital_flexor_fl.stiffnessNM;
                    this.tendons.digital_flexor_fl.storedEnergyJ = 0.5 * this.tendons.digital_flexor_fl.stiffnessNM * Math.pow(this.tendons.digital_flexor_fl.strainM, 2);
                } else {
                    this.muscles.latissimus_dorsi_r.activation = clamp(Math.abs(tauMuscle[1]) / tLimits[1], 0, 1);
                    this.muscles.triceps_brachii_r.activation = clamp(Math.abs(tauMuscle[2]) / tLimits[2], 0, 1);
                    this.tendons.digital_flexor_fr.strainM = (loadMag / Math.max(1e-3, L3)) / this.tendons.digital_flexor_fr.stiffnessNM;
                    this.tendons.digital_flexor_fr.storedEnergyJ = 0.5 * this.tendons.digital_flexor_fr.stiffnessNM * Math.pow(this.tendons.digital_flexor_fr.strainM, 2);
                }

                // Integrate leg joint dynamics: I_limb * ddq = tauMuscle + tauGrf - c_passive * dq + tauLimit
                const limbI = Math.max(1e-4, 0.035 * this.totalMassKg * H * H);
                const cPassive = 0.25 * this.totalMassKg * H * H;
                for (let j = 0; j < 3; j++) {
                    const [lo, hi] = leg.jointLimits[j];
                    let tauLim = 0;
                    if (leg.anglesRad[j] < lo) tauLim = (lo - leg.anglesRad[j]) * 45.0 * this.totalMassKg * H * H;
                    if (leg.anglesRad[j] > hi) tauLim = (hi - leg.anglesRad[j]) * 45.0 * this.totalMassKg * H * H;

                    const ddq = (tauMuscle[j] + tauGrf[j] + tauLim - cPassive * leg.velRadS[j]) / limbI;
                    leg.velRadS[j] = clamp(leg.velRadS[j] + ddq * dt, -14.0, 14.0);
                    leg.anglesRad[j] = clamp(leg.anglesRad[j] + leg.velRadS[j] * dt, lo - 0.05, hi + 0.05);
                }
            }

            // 4. Integrate torso 6-DOF rigid-body dynamics strictly from physical forces & torques
            //    (NO sky-hook: if actuatorsEnabled === false, legs buckle under +J^T F_GRF and torso falls!)
            const invM = 1.0 / this.totalMassKg;
            this.vel[0] += totalForceWorld[0] * invM * dt;
            this.vel[1] += totalForceWorld[1] * invM * dt;
            this.vel[2] += totalForceWorld[2] * invM * dt;

            this.pos[0] += this.vel[0] * dt;
            this.pos[1] += this.vel[1] * dt;
            this.pos[2] += this.vel[2] * dt;

            this.omega[0] += (totalTorqueBody[0] / this.torsoInertiaKgM2[0]) * dt;
            this.omega[1] += (totalTorqueBody[1] / this.torsoInertiaKgM2[1]) * dt;
            this.omega[2] += (totalTorqueBody[2] / this.torsoInertiaKgM2[2]) * dt;

            // Clamp extreme tumbling angular rates for numerical safety
            this.omega[0] = clamp(this.omega[0], -12, 12);
            this.omega[1] = clamp(this.omega[1], -12, 12);
            this.omega[2] = clamp(this.omega[2], -12, 12);

            this.rpy[0] = clamp(this.rpy[0] + this.omega[0] * dt, -1.45, 1.45);
            this.rpy[1] = clamp(this.rpy[1] + this.omega[1] * dt, -1.25, 1.25);
            this.rpy[2] += this.omega[2] * dt;

            // Collapse detection (body COM drops below 52% of nominal standing height or roll exceeds 0.85 rad)
            const localGround = terrainHeightFn(this.pos[0], this.pos[1]);
            this.collapsed = (this.pos[2] - localGround) < (this.shoulderHeightM * 0.50) || Math.abs(this.rpy[0]) > 0.85;
        }

        this._updateWorldPawKinematics();
        return this.getTelemetry(terrainHeightFn);
    }

    getTelemetry(terrainHeightFn = () => 0) {
        const sensed = this.getSensedState();
        const localGroundZ = terrainHeightFn(this.pos[0], this.pos[1]);
        const pawWorldZ = {};
        for (const id of LEG_IDS) {
            pawWorldZ[id] = this.legs[id].pawPad.worldPos[2];
        }
        return {
            simTimeS: this.simTimeS,
            species: this.species,
            shoulderHeightM: this.shoulderHeightM,
            totalMassKg: this.totalMassKg,
            weightN: this.totalMassKg * GRAVITY_STANDARD,
            pos: [...this.pos],
            vel: [...this.vel],
            rpy: [...this.rpy],
            omega: [...this.omega],
            heightAboveTerrainM: this.pos[2] - localGroundZ,
            totalGrfWorldN: [...sensed.totalGrfWorldN],
            grfZOverWeight: sensed.totalGrfWorldN[2] / (this.totalMassKg * GRAVITY_STANDARD),
            contactCount: sensed.contactCount,
            pawWorldZ,
            thoraxExpansion01: this.thoraxExpansion01,
            thoraxCircumferenceM: this.thoraxCircumferenceM,
            spineYawRad: this.axialJoints.lumbar_yaw.angleRad,
            tailYawRad: this.axialJoints.tail_yaw.angleRad,
            collapsed: this.collapsed,
        };
    }

    save() {
        return {
            schema: 'worldsim.quadruped_animal.v1',
            species: this.species,
            spec: deepClone(this.spec),
            shoulderHeightM: this.shoulderHeightM,
            lengthScale: this.lengthScale,
            totalMassKg: this.totalMassKg,
            bodyLengthM: this.bodyLengthM,
            hipWidthM: this.hipWidthM,
            tailLengthM: this.tailLengthM,
            nominalStandingComZ: this.nominalStandingComZ,
            torsoInertiaKgM2: [...this.torsoInertiaKgM2],
            segments: deepClone(this.segments),
            muscles: deepClone(this.muscles),
            tendons: deepClone(this.tendons),
            integument: deepClone(this.integument),
            axialJoints: deepClone(this.axialJoints),
            legs: deepClone(this.legs),
            pos: [...this.pos],
            vel: [...this.vel],
            rpy: [...this.rpy],
            omega: [...this.omega],
            simTimeS: this.simTimeS,
            gaitPhase: this.gaitPhase,
            breathPhaseRad: this.breathPhaseRad,
            breathRateBpm: this.breathRateBpm,
            thoraxExpansion01: this.thoraxExpansion01,
            thoraxCircumferenceM: this.thoraxCircumferenceM,
            lungTidalVolumeL: this.lungTidalVolumeL,
            sensedGroundZ: this.sensedGroundZ,
            sensedFrontGroundZ: this.sensedFrontGroundZ,
            sensedRearGroundZ: this.sensedRearGroundZ,
            collapsed: this.collapsed,
            lastTailReactionTorqueBodyNm: [...this.lastTailReactionTorqueBodyNm],
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.schema !== 'worldsim.quadruped_animal.v1') {
            throw new Error('Invalid QuadrupedAnimal snapshot');
        }
        this.species = snapshot.species;
        this.spec = deepClone(snapshot.spec);
        this.shoulderHeightM = snapshot.shoulderHeightM;
        this.lengthScale = snapshot.lengthScale;
        this.totalMassKg = snapshot.totalMassKg;
        this.bodyLengthM = snapshot.bodyLengthM;
        this.hipWidthM = snapshot.hipWidthM;
        this.tailLengthM = snapshot.tailLengthM;
        this.nominalStandingComZ = snapshot.nominalStandingComZ;
        this.torsoInertiaKgM2 = [...snapshot.torsoInertiaKgM2];
        this.segments = deepClone(snapshot.segments);
        this.muscles = deepClone(snapshot.muscles);
        this.tendons = deepClone(snapshot.tendons);
        this.integument = deepClone(snapshot.integument);
        this.axialJoints = deepClone(snapshot.axialJoints);
        this.legs = deepClone(snapshot.legs);
        this.pos = [...snapshot.pos];
        this.vel = [...snapshot.vel];
        this.rpy = [...snapshot.rpy];
        this.omega = [...snapshot.omega];
        this.simTimeS = snapshot.simTimeS;
        this.gaitPhase = snapshot.gaitPhase;
        this.breathPhaseRad = snapshot.breathPhaseRad;
        this.breathRateBpm = snapshot.breathRateBpm;
        this.thoraxExpansion01 = snapshot.thoraxExpansion01;
        this.thoraxCircumferenceM = snapshot.thoraxCircumferenceM;
        this.lungTidalVolumeL = snapshot.lungTidalVolumeL;
        this.sensedGroundZ = snapshot.sensedGroundZ;
        this.sensedFrontGroundZ = snapshot.sensedFrontGroundZ;
        this.sensedRearGroundZ = snapshot.sensedRearGroundZ;
        this.collapsed = snapshot.collapsed;
        this.lastTailReactionTorqueBodyNm = [...snapshot.lastTailReactionTorqueBodyNm];
        return this;
    }

    static load(snapshot) {
        const q = new QuadrupedAnimal({ species: snapshot.species, shoulderHeightM: snapshot.shoulderHeightM });
        return q.load(snapshot);
    }
}

/**
 * Convenience functional wrapper matching the requested API signature:
 * `stepQuadruped(quadruped, dtS, options)`.
 */
export function stepQuadruped(quadruped, dtS, options = {}) {
    return quadruped.stepQuadruped(dtS, options);
}

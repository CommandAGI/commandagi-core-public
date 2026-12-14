/**
 * CONSOLIDATED HUMAN BIOMECHANICS, DIMENSIONED SI PHYSIOLOGY & NeDO DEFORMABLE GARMENT ATTACHMENT
 * (`core/packages/domain/world/human-biomechanics.js`)
 *
 * Pure ES module — zero DOM, zero external dependencies, deterministic, SI units.
 * Built directly on top of CommandAGI's `sim-human-state.js`, `sim-cloth.js`, `sim-nedo.js`,
 * `sim-particles.js`, and `nedo-weights.js`.
 *
 * Exports:
 *   1. Unified Morphological -> Mechanical Scaling:
 *      - `DEFAULT_HUMAN_LOOK`, `WINTER_SEGMENTS`, `JOINT_MUSCLE_SPECS`, `GARMENT_FABRICS`
 *      - `buildHumanBiomechanics(look, options)` -> mutually consistent anthropometric segments
 *        (Winter/Dempster lengths, masses, COMs, 3×3 principal inertias), Hill muscle peak torques
 *        & moment arms, Mifflin-St Jeor basal metabolic rate (Watts), dimensioned SI physiological
 *        reservoirs (glycogen kJ, aerobic VO2max W, hydration L, core temp °C, HR, RR) bridged with
 *        `sim-human-state.js` normalized physiology state, plus `.save()`/`.load()`
 *   2. Realized Actuator Power -> Local Fatigue & Torque Derating:
 *      - `stepHumanBiomechanics(bio, jointLoads, dt, options)` -> integrates concentric/eccentric
 *        mechanical power (`max(0, tau * omega)`) + sustained isometric holding cost (`k_iso * |tau|`),
 *        updates per-joint local muscular fatigue (0..1), systemic metabolic expenditure (W & kJ),
 *        core temperature, heart rate, respiratory rate, hydration, glycogen, and physically
 *        consequential `admissibleMaxTorqueNm` derating + rest recovery
 *      - `saveHumanBiomechanics(bio)` / `loadHumanBiomechanics(snapshot)`
 *   3. Consolidated NeDO Deformable Garment Cloth Builder & Runner:
 *      - `buildHumanGarmentNedoPatch(biomechanicsOrLook, options)` -> `sim-nedo.js`-compatible
 *        shirt / apron / lab-coat deformable cloth particle-set spec with real SI fabric properties,
 *        pinned shoulder/collar vertices on the human torso body, and body-cloth + self-contact
 *      - `initNedo(patchOrSpec, options)` / `initHumanGarmentNedo(patchOrSpec, options)`
 *      - `stepHumanGarmentNedo(garmentSim, dt, options)` (directly invokes `stepNedo` from `sim-nedo.js`)
 *      - `saveHumanGarmentNedo(garmentSim)` / `loadHumanGarmentNedo(snapshot)`
 *      - `verifyHumanGarmentDrape(biomechanicsOrLook, options)` -> self-contained verification runner
 */

import {
    resolvePhysiology,
    resolveMuscles,
} from './sim-human-state.js';
import { DEFAULT_FABRIC } from './sim-cloth.js';
import { createParticles, shapeBox } from './sim-particles.js';
import { stepNedo, NEDO_DEFAULTS } from './sim-nedo.js';
import { getNedoWeights } from './nedo-weights.js';

const STANDARD_GRAVITY = 9.80665; // m/s^2
const KCAL_TO_JOULES = 4184.0;
const SECONDS_PER_DAY = 86400.0;
const BODY_SPECIFIC_HEAT_J_KG_K = 3470.0; // human average tissue specific heat capacity
const SWEAT_LATENT_HEAT_J_KG = 2.426e6;   // evaporative cooling of sweat at 37 °C

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const round3 = x => Math.round(x * 1000) / 1000;
const round4 = x => Math.round(x * 10000) / 10000;
const finite = x => typeof x === 'number' && Number.isFinite(x);

function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(deepClone);
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = deepClone(val);
    return out;
}

// ============================================================================
// 1. Unified Morphological -> Mechanical Scaling (Winter / Dempster + Mifflin-St Jeor)
// ============================================================================

export const DEFAULT_HUMAN_LOOK = Object.freeze({
    height_m: 1.74,
    weight: 0.50,      // MakeHuman normalized weight slider 0..1 (or kg if > 20)
    muscle: 0.50,      // MakeHuman normalized muscle slider 0..1
    age_years: 30,
    body: 'neutral',   // 'feminine' | 'masculine' | 'neutral' | number (-1..1, +1 masculine)
});

/**
 * Winter (2009) / Dempster (1955) anthropometric segment tables:
 *   massFrac:   fraction of total body mass (exact sum = 1.000)
 *   lengthFrac: segment length / stature H
 *   comFrac:    proximal-to-COM distance / segment length
 *   rgTrans:    transverse radius of gyration / segment length (about COM)
 *   rgAxial:    axial radius of gyration / segment radius (solid cylinder ~0.707)
 *   density:    tissue density (kg/m^3)
 *   muscleSens: relative sensitivity of segment mass to MakeHuman muscle slider
 */
export const WINTER_SEGMENTS = Object.freeze({
    pelvis:         { massFrac: 0.142, lengthFrac: 0.105, comFrac: 0.500, rgTrans: 0.610, rgAxial: 0.72, density: 1030, muscleSens: 0.04 },
    abdomen_lumbar: { massFrac: 0.139, lengthFrac: 0.108, comFrac: 0.500, rgTrans: 0.580, rgAxial: 0.71, density: 1015, muscleSens: 0.03 },
    thorax:         { massFrac: 0.216, lengthFrac: 0.175, comFrac: 0.500, rgTrans: 0.540, rgAxial: 0.71, density: 980,  muscleSens: 0.14 },
    head_neck:      { massFrac: 0.081, lengthFrac: 0.130, comFrac: 0.500, rgTrans: 0.495, rgAxial: 0.65, density: 1110, muscleSens: -0.08 },
    upper_arm_l:    { massFrac: 0.028, lengthFrac: 0.186, comFrac: 0.436, rgTrans: 0.322, rgAxial: 0.70, density: 1070, muscleSens: 0.24 },
    upper_arm_r:    { massFrac: 0.028, lengthFrac: 0.186, comFrac: 0.436, rgTrans: 0.322, rgAxial: 0.70, density: 1070, muscleSens: 0.24 },
    forearm_l:      { massFrac: 0.016, lengthFrac: 0.146, comFrac: 0.430, rgTrans: 0.303, rgAxial: 0.70, density: 1130, muscleSens: 0.18 },
    forearm_r:      { massFrac: 0.016, lengthFrac: 0.146, comFrac: 0.430, rgTrans: 0.303, rgAxial: 0.70, density: 1130, muscleSens: 0.18 },
    hand_l:         { massFrac: 0.006, lengthFrac: 0.108, comFrac: 0.506, rgTrans: 0.297, rgAxial: 0.65, density: 1160, muscleSens: -0.05 },
    hand_r:         { massFrac: 0.006, lengthFrac: 0.108, comFrac: 0.506, rgTrans: 0.297, rgAxial: 0.65, density: 1160, muscleSens: -0.05 },
    thigh_l:        { massFrac: 0.100, lengthFrac: 0.245, comFrac: 0.433, rgTrans: 0.323, rgAxial: 0.71, density: 1050, muscleSens: 0.16 },
    thigh_r:        { massFrac: 0.100, lengthFrac: 0.245, comFrac: 0.433, rgTrans: 0.323, rgAxial: 0.71, density: 1050, muscleSens: 0.16 },
    shank_l:        { massFrac: 0.0465, lengthFrac: 0.246, comFrac: 0.433, rgTrans: 0.302, rgAxial: 0.70, density: 1090, muscleSens: 0.12 },
    shank_r:        { massFrac: 0.0465, lengthFrac: 0.246, comFrac: 0.433, rgTrans: 0.302, rgAxial: 0.70, density: 1090, muscleSens: 0.12 },
    foot_l:         { massFrac: 0.0145, lengthFrac: 0.152, comFrac: 0.500, rgTrans: 0.475, rgAxial: 0.65, density: 1100, muscleSens: -0.06 },
    foot_r:         { massFrac: 0.0145, lengthFrac: 0.152, comFrac: 0.500, rgTrans: 0.475, rgAxial: 0.65, density: 1100, muscleSens: -0.06 },
});

/**
 * Physiological reference joint torque & Hill muscle scaling parameters (70 kg, 1.75 m, age 30, muscle=0.5):
 *   refPeakNm:    isometric peak MVC torque (N·m)
 *   momentArmFrac: effective muscle moment arm / stature H
 *   kIsoWPerNm:   sustained isometric metabolic cost coefficient (W per N·m held)
 *   fatRate:      local muscular fatigue accumulation rate constant (s^-1 at supra-threshold load)
 *   recRate:      local aerobic recovery rate constant (s^-1 at rest)
 *   uCrit:        critical MVC fraction below which aerobic perfusion sustains effort (~0.15)
 *   upperBody:    whether upper-body dimorphism applies
 */
export const JOINT_MUSCLE_SPECS = Object.freeze({
    neck:           { refPeakNm: 32,  momentArmFrac: 0.022, kIsoWPerNm: 0.95, fatRate: 0.028, recRate: 0.012, uCrit: 0.16, upperBody: true },
    spine_thoracic: { refPeakNm: 115, momentArmFrac: 0.031, kIsoWPerNm: 0.75, fatRate: 0.018, recRate: 0.010, uCrit: 0.18, upperBody: false },
    spine_lumbar:   { refPeakNm: 225, momentArmFrac: 0.037, kIsoWPerNm: 0.65, fatRate: 0.016, recRate: 0.009, uCrit: 0.18, upperBody: false },
    shoulder_l:     { refPeakNm: 96,  momentArmFrac: 0.028, kIsoWPerNm: 1.05, fatRate: 0.026, recRate: 0.011, uCrit: 0.14, upperBody: true },
    shoulder_r:     { refPeakNm: 96,  momentArmFrac: 0.028, kIsoWPerNm: 1.05, fatRate: 0.026, recRate: 0.011, uCrit: 0.14, upperBody: true },
    elbow_l:        { refPeakNm: 66,  momentArmFrac: 0.026, kIsoWPerNm: 1.15, fatRate: 0.034, recRate: 0.013, uCrit: 0.14, upperBody: true },
    elbow_r:        { refPeakNm: 66,  momentArmFrac: 0.026, kIsoWPerNm: 1.15, fatRate: 0.034, recRate: 0.013, uCrit: 0.14, upperBody: true },
    wrist_l:        { refPeakNm: 18,  momentArmFrac: 0.014, kIsoWPerNm: 1.40, fatRate: 0.042, recRate: 0.015, uCrit: 0.15, upperBody: true },
    wrist_r:        { refPeakNm: 18,  momentArmFrac: 0.014, kIsoWPerNm: 1.40, fatRate: 0.042, recRate: 0.015, uCrit: 0.15, upperBody: true },
    hip_l:          { refPeakNm: 195, momentArmFrac: 0.039, kIsoWPerNm: 0.62, fatRate: 0.018, recRate: 0.010, uCrit: 0.16, upperBody: false },
    hip_r:          { refPeakNm: 195, momentArmFrac: 0.039, kIsoWPerNm: 0.62, fatRate: 0.018, recRate: 0.010, uCrit: 0.16, upperBody: false },
    knee_l:         { refPeakNm: 215, momentArmFrac: 0.030, kIsoWPerNm: 0.68, fatRate: 0.020, recRate: 0.010, uCrit: 0.16, upperBody: false },
    knee_r:         { refPeakNm: 215, momentArmFrac: 0.030, kIsoWPerNm: 0.68, fatRate: 0.020, recRate: 0.010, uCrit: 0.16, upperBody: false },
    ankle_l:        { refPeakNm: 138, momentArmFrac: 0.029, kIsoWPerNm: 0.55, fatRate: 0.015, recRate: 0.011, uCrit: 0.19, upperBody: false },
    ankle_r:        { refPeakNm: 138, momentArmFrac: 0.029, kIsoWPerNm: 0.55, fatRate: 0.015, recRate: 0.011, uCrit: 0.19, upperBody: false },
});

/** Parse MakeHuman `body` descriptor into continuous dimorphism index in [-1 (feminine), +1 (masculine)]. */
function parseBodyIndex(body) {
    if (typeof body === 'number' && Number.isFinite(body)) return clamp(body, -1, 1);
    const s = String(body ?? 'neutral').toLowerCase();
    if (s === 'masculine' || s === 'male' || s === 'm') return 1.0;
    if (s === 'feminine' || s === 'female' || s === 'f') return -1.0;
    return 0.0;
}

/**
 * Derive mutually consistent anthropometric segments, 3×3 principal inertias, Hill muscle peak
 * torques & moment arms, Mifflin-St Jeor basal metabolic rate (Watts), and dimensioned SI
 * physiological reservoirs from MakeHuman `look` parameters.
 *
 * @param {object} [look] `{ height_m, weight, muscle, age_years, body, mass_kg? }`
 * @param {object} [options] `{ physiology?, muscles?, ambientTempC? }`
 */
export function buildHumanBiomechanics(look = {}, options = {}) {
    const heightM = clamp(look.height_m ?? DEFAULT_HUMAN_LOOK.height_m, 1.25, 2.25);
    const muscle = clamp(look.muscle ?? DEFAULT_HUMAN_LOOK.muscle, 0, 1);
    const ageYears = clamp(look.age_years ?? DEFAULT_HUMAN_LOOK.age_years, 12, 95);
    const bodyIndex = parseBodyIndex(look.body ?? DEFAULT_HUMAN_LOOK.body);

    // Weight handling: accept either MakeHuman normalized 0..1 slider OR explicit mass_kg / weight > 20
    let massKg;
    let weightSlider;
    if (finite(look.mass_kg) && look.mass_kg > 20) {
        massKg = clamp(look.mass_kg, 30, 220);
        const bmi = massKg / (heightM * heightM);
        weightSlider = clamp((bmi - 17.5) / 11.0, 0, 1);
    } else if (finite(look.weight) && look.weight > 20) {
        massKg = clamp(look.weight, 30, 220);
        const bmi = massKg / (heightM * heightM);
        weightSlider = clamp((bmi - 17.5) / 11.0, 0, 1);
    } else {
        weightSlider = clamp(look.weight ?? DEFAULT_HUMAN_LOOK.weight, 0, 1);
        const bmi = 17.5 + 10.8 * weightSlider + 2.2 * (muscle - 0.5) + 0.65 * bodyIndex;
        massKg = clamp(bmi * heightM * heightM, 34, 195);
    }

    const bmi = massKg / (heightM * heightM);
    // Lean body mass fraction (Boer/anthropometric estimate adjusted by muscle & body dimorphism)
    const baseFatFrac = clamp(0.21 - 0.055 * bodyIndex + 0.14 * (weightSlider - 0.5) - 0.10 * (muscle - 0.5) + 0.0012 * Math.max(0, ageYears - 25), 0.07, 0.45);
    const leanMassKg = massKg * (1.0 - baseFatFrac);

    // 1. Winter / Dempster Anthropometric Segment Scaling (exact total mass conservation)
    const rawMassWeights = {};
    let weightSum = 0;
    for (const [name, s] of Object.entries(WINTER_SEGMENTS)) {
        const muscleMod = 1.0 + s.muscleSens * (muscle - 0.5);
        const bodyMod = name === 'thorax'
            ? (1.0 + 0.04 * bodyIndex)
            : name === 'pelvis'
                ? (1.0 - 0.04 * bodyIndex)
                : 1.0;
        const w = s.massFrac * muscleMod * bodyMod;
        rawMassWeights[name] = w;
        weightSum += w;
    }

    const segments = {};
    let checkMassSum = 0;
    for (const [name, s] of Object.entries(WINTER_SEGMENTS)) {
        const segMass = massKg * (rawMassWeights[name] / weightSum);
        checkMassSum += segMass;
        const lengthM = heightM * s.lengthFrac;
        const volM3 = segMass / s.density;
        // Effective cylinder radius from mass & density: V = pi * r^2 * L
        const radiusM = Math.sqrt(Math.max(1e-6, volM3 / (Math.PI * Math.max(0.02, lengthM))));
        const comDistM = s.comFrac * lengthM;

        // Principal moments of inertia about segment COM (Winter radii of gyration + cylinder axial)
        const kTrans = s.rgTrans * lengthM;
        const iTrans = segMass * kTrans * kTrans;
        const iAxial = segMass * (s.rgAxial * radiusM) * (s.rgAxial * radiusM);
        // For thorax/pelvis, torso is wider mediolaterally (X) than anteroposteriorly (Y)
        const aspect = (name === 'thorax' || name === 'pelvis' || name === 'abdomen_lumbar') ? 1.18 : 1.0;
        const ixx = iTrans * aspect;
        const iyy = iTrans / Math.sqrt(aspect);
        const izz = iAxial;

        segments[name] = {
            name,
            massKg: round4(segMass),
            massFraction: round4(segMass / massKg),
            lengthM: round4(lengthM),
            radiusM: round4(radiusM),
            comFraction: s.comFrac,
            comOffsetM: [0, 0, round4(-comDistM)],
            inertiaKgM2: [round5(ixx), round5(iyy), round5(izz)],
            inertiaTensor: [
                [round5(ixx), 0, 0],
                [0, round5(iyy), 0],
                [0, 0, round5(izz)],
            ],
        };
    }

    // 2. Mifflin-St Jeor Basal Metabolic Rate (kcal/day -> exact SI Watts!)
    //    s = +5 (masculine), -161 (feminine), linearly interpolated by bodyIndex in [-1, +1]
    const mifflinS = -78.0 + 83.0 * bodyIndex;
    const bmrKcalDay = Math.max(850, 10.0 * massKg + 6.25 * (heightM * 100.0) - 5.0 * ageYears + mifflinS);
    const bmrWatts = (bmrKcalDay * KCAL_TO_JOULES) / SECONDS_PER_DAY;

    // 3. Bridge with `sim-human-state.js` normalized physiology & muscles
    const resolvedPhys = resolvePhysiology(options.physiology ?? {}, {});
    const physState = resolvedPhys ? { ...resolvedPhys.state } : {
        heart_rate: 68, breath_rate: 14, glucose: 0.72, hydration: 0.85, fatigue: 0.1, energy: 0.8, exertion: 0,
    };
    const musclesConfig = resolveMuscles(true, options.muscles ?? {}, muscle);

    // Dimensioned SI physiological reservoirs
    // Glycogen: ~15 g/kg lean mass × 17.2 kJ/g ≈ 10,000..15,000 kJ max skeletal + hepatic store
    const glycogenMaxKj = clamp(leanMassKg * 15.5 * 17.2, 5000, 24000);
    const glycogenKj = glycogenMaxKj * clamp(physState.glucose ?? 0.72, 0.05, 1.0);

    // Aerobic VO2max (mL O2 / kg / min -> metabolic Watts via 20.9 kJ / L O2)
    const vo2MaxMlKgMin = clamp(
        40.0 + 6.0 * bodyIndex + 12.0 * (muscle - 0.5) - 6.0 * Math.max(0, weightSlider - 0.55) - 0.32 * Math.max(0, ageYears - 25),
        22.0,
        72.0,
    );
    const vo2MaxLMin = (vo2MaxMlKgMin * massKg) / 1000.0;
    const aerobicVo2MaxW = (vo2MaxLMin * 20900.0) / 60.0; // metabolic aerobic ceiling in Watts

    // Hydration: total body water ~0.60 * leanMass + ~0.12 * fatMass, active fluid reserve ~4.0 L
    const totalBodyWaterL = clamp(0.73 * leanMassKg, 22, 65);
    const hydrationMaxL = totalBodyWaterL;
    const hydrationL = hydrationMaxL * (0.92 + 0.08 * clamp(physState.hydration ?? 0.85, 0, 1));

    // Cardiovascular & respiratory bounds (Tanaka 2001: HR_max = 208 - 0.7 * age)
    const hrMaxBpm = clamp(208.0 - 0.7 * ageYears, 130, 205);
    const hrRestBpm = clamp((physState.heart_rate ?? 68) - 8.0 * (muscle - 0.5), 48, 88);
    const rrRestBpm = clamp(physState.breath_rate ?? 14, 10, 20);
    const thermalCapacityJK = massKg * BODY_SPECIFIC_HEAT_J_KG_K;

    // 4. Hill Muscle Peak Torques & Moment Arms per Joint
    //    Allometric strength scaling: cross-sectional area ~ (M/70)^(2/3), lever ~ (H/1.75)^(1/3)
    const massScale = Math.pow(massKg / 70.0, 2.0 / 3.0);
    const heightScale = Math.pow(heightM / 1.75, 1.0 / 3.0);
    const muscleScale = 0.65 + 0.70 * muscle; // 0.65x..1.35x
    const ageFactor = ageYears < 20
        ? clamp(0.65 + 0.35 * ((ageYears - 12) / 8), 0.65, 1.0)
        : clamp(1.0 - 0.0065 * Math.max(0, ageYears - 35), 0.55, 1.0);

    const initFatigue = clamp(physState.fatigue ?? 0.05, 0, 1);
    const joints = {};
    for (const [jName, spec] of Object.entries(JOINT_MUSCLE_SPECS)) {
        const bodyStrengthFactor = spec.upperBody
            ? (1.0 + 0.14 * bodyIndex)
            : (1.0 + 0.08 * bodyIndex);
        const baseMaxTorqueNm = spec.refPeakNm * massScale * heightScale * muscleScale * bodyStrengthFactor * ageFactor;
        const momentArmM = spec.momentArmFrac * heightM;
        const derate = clamp(1.0 - 0.65 * initFatigue, 0.25, 1.0);
        joints[jName] = {
            name: jName,
            baseMaxTorqueNm: round3(baseMaxTorqueNm),
            admissibleMaxTorqueNm: round3(baseMaxTorqueNm * derate),
            peakForceN: round3(baseMaxTorqueNm / Math.max(0.01, momentArmM)),
            momentArmM: round4(momentArmM),
            kIsoWPerNm: spec.kIsoWPerNm,
            fatRate: spec.fatRate,
            recRate: spec.recRate,
            uCrit: spec.uCrit,
            fatigue: round4(initFatigue),
            activation: 0,
            lastTorqueNm: 0,
            lastVelocityRadS: 0,
            lastMechanicalPowerW: 0,
            lastIsometricPowerW: 0,
            lastMetabolicPowerW: 0,
            cumulativeWorkJ: 0,
        };
    }

    const bio = {
        timeSec: 0,
        look: {
            height_m: round3(heightM),
            weight: round3(weightSlider),
            muscle: round3(muscle),
            age_years: round3(ageYears),
            body: look.body ?? DEFAULT_HUMAN_LOOK.body,
            bodyIndex: round3(bodyIndex),
        },
        anthropometry: {
            heightM: round3(heightM),
            massKg: round3(massKg),
            segmentMassSumKg: round3(checkMassSum),
            leanMassKg: round3(leanMassKg),
            bodyFatFraction: round4(baseFatFrac),
            bmi: round3(bmi),
            shoulderWidthM: round4(heightM * (0.242 + 0.018 * bodyIndex + 0.016 * (muscle - 0.5))),
            torsoRadiusM: round4(segments.thorax.radiusM),
            torsoLengthM: round4(segments.thorax.lengthM + segments.abdomen_lumbar.lengthM),
            shoulderHeightM: round4(heightM * 0.818),
            hipHeightM: round4(heightM * 0.530),
        },
        segments,
        joints,
        musclesConfig,
        metabolism: {
            bmrKcalDay: round3(bmrKcalDay),
            bmrWatts: round3(bmrWatts),
            metabolicPowerW: round3(bmrWatts),
            mechanicalPowerW: 0,
            isometricPowerW: 0,
            cumulativeEnergyKj: 0,
            ambientTempC: options.ambientTempC ?? 21.5,
        },
        reservoirs: {
            glycogenKj: round3(glycogenKj),
            glycogenMaxKj: round3(glycogenMaxKj),
            vo2MaxMlKgMin: round3(vo2MaxMlKgMin),
            aerobicVo2MaxW: round3(aerobicVo2MaxW),
            hydrationL: round4(hydrationL),
            hydrationMaxL: round4(hydrationMaxL),
            coreTempC: 37.0,
            heartRateBpm: round3(hrRestBpm),
            heartRateRestBpm: round3(hrRestBpm),
            heartRateMaxBpm: round3(hrMaxBpm),
            respiratoryRateBpm: round3(rrRestBpm),
            respiratoryRateRestBpm: round3(rrRestBpm),
            thermalCapacityJK: round3(thermalCapacityJK),
        },
        // Synchronized normalized state compatible with `sim-human-state.js`
        physiology: physState,
    };

    bio.save = () => saveHumanBiomechanics(bio);
    bio.load = snap => loadHumanBiomechanics(snap, bio);
    return bio;
}

function round5(x) {
    return Math.round(x * 100000) / 100000;
}

// ============================================================================
// 2. Realized Actuator Power -> Local Fatigue & Torque Derating
// ============================================================================

/**
 * Step human biomechanics & dimensioned SI physiology forward by `dt` seconds given realized
 * joint torques & angular velocities.
 *
 * Handles BOTH:
 *   - dynamic mechanical work: concentric P_conc = max(0, tau * omega) (efficiency ~0.25) +
 *     eccentric braking cost (efficiency ~0.70)
 *   - sustained isometric holding load: P_iso = k_iso * |tau| (standing / holding posture!)
 *
 * Updates per-joint local muscular fatigue (0..1), physically consequential `admissibleMaxTorqueNm`
 * torque derating, systemic metabolic power (W) & cumulative expenditure (kJ), glycogen (kJ),
 * core temperature (°C), hydration (L), heart rate (bpm), respiratory rate (breaths/min), and
 * normalized `sim-human-state.js` physiology fields.
 *
 * @param {object} bio Biomechanics state returned by `buildHumanBiomechanics`
 * @param {object|Array} [jointLoads] `{ [jointName]: { torqueNm, velocityRadS } }` or array of `{ joint, torqueNm, velocityRadS }`
 * @param {number} dt Timestep in seconds
 * @param {object} [options] `{ ambientTempC?, subStepMaxS? }`
 */
export function stepHumanBiomechanics(bio, jointLoads = {}, dt = 1 / 60, options = {}) {
    if (!bio || !bio.joints) throw new Error('stepHumanBiomechanics requires a biomechanics object from buildHumanBiomechanics');
    const totalDt = Math.max(0, dt ?? 0);
    if (totalDt === 0) return bio;

    // Normalize jointLoads into a lookup map
    const loadMap = Object.create(null);
    if (Array.isArray(jointLoads)) {
        for (const item of jointLoads) {
            if (item && item.joint) loadMap[item.joint] = item;
        }
    } else if (jointLoads && typeof jointLoads === 'object') {
        for (const [k, v] of Object.entries(jointLoads)) {
            if (v && typeof v === 'object') loadMap[k] = v;
        }
    }

    // Sub-step if caller passes a large dt (e.g. 1 s or 10 s) so fatigue & thermal ODEs stay accurate and monotonic
    const maxSub = Math.max(0.05, options.subStepMaxS ?? 0.5);
    const nSub = Math.max(1, Math.ceil(totalDt / maxSub));
    const h = totalDt / nSub;
    const ambientTempC = finite(options.ambientTempC) ? options.ambientTempC : bio.metabolism.ambientTempC;

    const etaConcentric = 0.25; // human skeletal muscle concentric mechanical efficiency (~25%)
    const etaEccentric = 0.70;  // eccentric lengthening metabolic efficiency
    const vMaxRef = bio.musclesConfig?.v_max ?? 8.0;

    let stepMechW = 0;
    let stepIsoW = 0;
    let stepActiveMetW = 0;

    for (let s = 0; s < nSub; s++) {
        const res = bio.reservoirs;
        const glyFrac = clamp(res.glycogenKj / Math.max(1, res.glycogenMaxKj), 0.05, 1.0);
        const hydFrac = clamp((res.hydrationL / Math.max(1, res.hydrationMaxL) - 0.88) / 0.12, 0.0, 1.0);
        const thermalPenalty = clamp(1.0 - 0.14 * Math.max(0, res.coreTempC - 38.2), 0.65, 1.0);
        const fuelPenalty = 0.82 + 0.18 * glyFrac;

        let mechW = 0;
        let isoW = 0;
        let activeMetW = 0;
        let fatigueSum = 0;
        let maxJointFatigue = 0;
        let jointCount = 0;

        for (const [jName, j] of Object.entries(bio.joints)) {
            const load = loadMap[jName];
            const tau = finite(load?.torqueNm) ? load.torqueNm : 0;
            const omega = finite(load?.velocityRadS) ? load.velocityRadS : 0;
            const absTau = Math.abs(tau);
            const absOmega = Math.abs(omega);

            // Dynamic mechanical work P = max(0, tau * omega) + eccentric cost + isometric holding cost k_iso * |tau|
            const pConc = Math.max(0, tau * omega);
            const pEcc = Math.max(0, -tau * omega);
            const pIso = j.kIsoWPerNm * absTau;
            const pMet = (pConc / etaConcentric) + (0.35 * pEcc / etaEccentric) + pIso;

            // Normalized effort against base isometric peak torque
            const u = absTau / Math.max(1.0, j.baseMaxTorqueNm);
            const uEff = u + 0.12 * u * (absOmega / Math.max(1.0, vMaxRef));

            // Local muscular fatigue ODE (Rohmert supra-threshold accumulation vs aerobic recovery)
            let dFat = 0;
            if (uEff > j.uCrit) {
                const excess = uEff - j.uCrit;
                const fuelDrag = 1.0 + 0.65 * (1.0 - glyFrac);
                const rate = j.fatRate * Math.pow(excess, 1.25) * 2.6 * fuelDrag;
                dFat = rate * (1.0 - j.fatigue);
            } else {
                const restFrac = 1.0 - (uEff / Math.max(0.01, j.uCrit));
                const recBoost = (0.45 + 0.55 * glyFrac) * (0.65 + 0.35 * hydFrac);
                dFat = -j.recRate * restFrac * recBoost * j.fatigue;
            }

            j.fatigue = clamp(j.fatigue + dFat * h, 0, 0.98);
            j.activation = clamp(u, 0, 1);

            // Physically consequential torque capacity derating!
            const capacityFactor = clamp((1.0 - 0.65 * j.fatigue) * fuelPenalty * thermalPenalty, 0.22, 1.0);
            j.admissibleMaxTorqueNm = j.baseMaxTorqueNm * capacityFactor;
            j.lastTorqueNm = tau;
            j.lastVelocityRadS = omega;
            j.lastMechanicalPowerW = pConc;
            j.lastIsometricPowerW = pIso;
            j.lastMetabolicPowerW = pMet;
            j.cumulativeWorkJ += pConc * h;

            mechW += pConc;
            isoW += pIso;
            activeMetW += pMet;
            fatigueSum += j.fatigue;
            if (j.fatigue > maxJointFatigue) maxJointFatigue = j.fatigue;
            jointCount++;
        }

        // Systemic metabolic expenditure (Watts & kJ)
        const totalMetW = bio.metabolism.bmrWatts + activeMetW;
        bio.metabolism.cumulativeEnergyKj += (totalMetW * h) / 1000.0;

        // Carbohydrate oxidation fraction scales with exercise intensity (35% basal -> 85% intense)
        const intensityFrac = clamp(activeMetW / Math.max(100, res.aerobicVo2MaxW), 0, 1.5);
        const carbFrac = clamp(0.35 + 0.50 * Math.min(1, intensityFrac), 0.35, 0.85);
        res.glycogenKj = Math.max(50, res.glycogenKj - (totalMetW * carbFrac * h) / 1000.0);

        // Thermoregulation: non-mechanical metabolic heat vs passive convection/radiation + active sweating
        const heatGenW = Math.max(0, totalMetW - mechW);
        // Calibrate passive heat loss so at rest (BMR) core temp equilibrates at 37.0 °C
        const deltaTAmb = Math.max(1.0, 37.0 - ambientTempC);
        const passiveConductanceWK = bio.metabolism.bmrWatts / deltaTAmb;
        const passiveLossW = passiveConductanceWK * (res.coreTempC - ambientTempC);
        const overTemp = Math.max(0, res.coreTempC - 37.0);
        const sweatCoolingW = 480.0 * overTemp * (0.35 + 0.65 * hydFrac);
        const netHeatW = heatGenW - passiveLossW - sweatCoolingW;
        res.coreTempC = clamp(res.coreTempC + (netHeatW * h) / res.thermalCapacityJK, 35.2, 41.2);

        // Sweat + insensible respiratory water loss (L)
        const sweatRateKgS = (sweatCoolingW / SWEAT_LATENT_HEAT_J_KG) + 1.2e-5 * (1 + 2.5 * intensityFrac);
        res.hydrationL = Math.max(0.75 * res.hydrationMaxL, res.hydrationL - sweatRateKgS * h);

        // Cardiovascular & respiratory dynamics (first-order autonomic response)
        const meanFatigue = jointCount > 0 ? fatigueSum / jointCount : 0;
        const systemicFatigue = clamp(0.45 * meanFatigue + 0.55 * maxJointFatigue, 0, 1);
        const exertionNorm = clamp(activeMetW / Math.max(120, 0.65 * res.aerobicVo2MaxW), 0, 1);

        const targetHr = clamp(
            res.heartRateRestBpm + (res.heartRateMaxBpm - res.heartRateRestBpm) * exertionNorm + 10.0 * Math.max(0, res.coreTempC - 37.1) + 8.0 * systemicFatigue,
            res.heartRateRestBpm * 0.9,
            res.heartRateMaxBpm,
        );
        const targetRr = clamp(
            res.respiratoryRateRestBpm + 34.0 * exertionNorm + 4.0 * systemicFatigue,
            8.0,
            65.0,
        );
        const alphaHr = clamp(h / 10.0, 0, 1);
        const alphaRr = clamp(h / 6.0, 0, 1);
        res.heartRateBpm += (targetHr - res.heartRateBpm) * alphaHr;
        res.respiratoryRateBpm += (targetRr - res.respiratoryRateBpm) * alphaRr;

        // Sync normalized `sim-human-state.js` physiology state
        if (bio.physiology) {
            bio.physiology.heart_rate = round3(res.heartRateBpm);
            bio.physiology.breath_rate = round3(res.respiratoryRateBpm);
            bio.physiology.exertion = round4(exertionNorm);
            bio.physiology.fatigue = round4(systemicFatigue);
            bio.physiology.glucose = round4(clamp(res.glycogenKj / Math.max(1, res.glycogenMaxKj), 0.05, 1));
            bio.physiology.hydration = round4(clamp((res.hydrationL / Math.max(1, res.hydrationMaxL) - 0.92) / 0.08, 0, 1));
            bio.physiology.energy = round4(clamp(0.55 * bio.physiology.glucose + 0.45 * (1 - systemicFatigue), 0, 1));
        }

        stepMechW = mechW;
        stepIsoW = isoW;
        stepActiveMetW = activeMetW;
    }

    // Round final telemetry fields cleanly
    bio.timeSec = round4(bio.timeSec + totalDt);
    bio.metabolism.mechanicalPowerW = round3(stepMechW);
    bio.metabolism.isometricPowerW = round3(stepIsoW);
    bio.metabolism.metabolicPowerW = round3(bio.metabolism.bmrWatts + stepActiveMetW);
    bio.metabolism.cumulativeEnergyKj = round4(bio.metabolism.cumulativeEnergyKj);
    bio.reservoirs.glycogenKj = round3(bio.reservoirs.glycogenKj);
    bio.reservoirs.hydrationL = round4(bio.reservoirs.hydrationL);
    bio.reservoirs.coreTempC = round4(bio.reservoirs.coreTempC);
    bio.reservoirs.heartRateBpm = round3(bio.reservoirs.heartRateBpm);
    bio.reservoirs.respiratoryRateBpm = round3(bio.reservoirs.respiratoryRateBpm);

    for (const j of Object.values(bio.joints)) {
        j.fatigue = round4(j.fatigue);
        j.activation = round4(j.activation);
        j.admissibleMaxTorqueNm = round3(j.admissibleMaxTorqueNm);
        j.lastMechanicalPowerW = round3(j.lastMechanicalPowerW);
        j.lastIsometricPowerW = round3(j.lastIsometricPowerW);
        j.lastMetabolicPowerW = round3(j.lastMetabolicPowerW);
        j.cumulativeWorkJ = round3(j.cumulativeWorkJ);
    }

    return bio;
}

/** Plain-data deterministic snapshot of a human biomechanics instance. */
export function saveHumanBiomechanics(bio) {
    return {
        timeSec: bio.timeSec,
        look: deepClone(bio.look),
        anthropometry: deepClone(bio.anthropometry),
        segments: deepClone(bio.segments),
        joints: deepClone(bio.joints),
        musclesConfig: deepClone(bio.musclesConfig),
        metabolism: deepClone(bio.metabolism),
        reservoirs: deepClone(bio.reservoirs),
        physiology: deepClone(bio.physiology),
    };
}

/** Restore a human biomechanics instance deterministically from a snapshot. */
export function loadHumanBiomechanics(snapshot, target = null) {
    const out = target ?? {};
    out.timeSec = snapshot.timeSec;
    out.look = deepClone(snapshot.look);
    out.anthropometry = deepClone(snapshot.anthropometry);
    out.segments = deepClone(snapshot.segments);
    out.joints = deepClone(snapshot.joints);
    out.musclesConfig = deepClone(snapshot.musclesConfig);
    out.metabolism = deepClone(snapshot.metabolism);
    out.reservoirs = deepClone(snapshot.reservoirs);
    out.physiology = deepClone(snapshot.physiology);
    out.save = () => saveHumanBiomechanics(out);
    out.load = snap => loadHumanBiomechanics(snap, out);
    return out;
}

// ============================================================================
// 3. Consolidated NeDO Deformable Garment Cloth Builder & Simulation Runner
// ============================================================================

export const GARMENT_FABRICS = Object.freeze({
    shirt: Object.freeze({
        density: 0.16,                 // kg/m^2 cotton poplin / jersey
        stretch: [3500, 4200],         // N/m warp/weft membrane stiffness
        shear: 48,                     // N/m in-plane shear
        bend: 1.8e-5,                  // N·m discrete hinge bending stiffness
    }),
    apron: Object.freeze({
        density: 0.28,                 // kg/m^2 heavy cotton canvas / denim apron
        stretch: [9000, 10500],
        shear: 95,
        bend: 6.5e-5,
    }),
    lab_coat: Object.freeze({
        density: 0.21,                 // kg/m^2 poly-cotton twill lab coat
        stretch: [6500, 7500],
        shear: 72,
        bend: 3.5e-5,
    }),
});

/**
 * Build a `sim-nedo.js`-compatible deformable garment cloth particle-set specification draped over
 * the human's anthropometric torso collider, with real SI fabric properties, pinned shoulder/collar
 * vertices attached to the torso body, and body-cloth + self-contact enabled.
 *
 * @param {object} biomechanicsOrLook Output of `buildHumanBiomechanics(...)` OR a MakeHuman `look` object
 * @param {object} [options] `{
 *   id?, garmentType?: 'shirt'|'apron'|'lab_coat', torsoBodyId?,
 *   torsoCenter?, torsoQuaternion?, nx?, ny?, fabric?, nedo?
 * }`
 */
export function buildHumanGarmentNedoPatch(biomechanicsOrLook = {}, options = {}) {
    const bio = biomechanicsOrLook?.anthropometry
        ? biomechanicsOrLook
        : buildHumanBiomechanics(biomechanicsOrLook);

    const garmentType = GARMENT_FABRICS[options.garmentType] ? options.garmentType : 'shirt';
    const fabricPreset = { ...DEFAULT_FABRIC, ...GARMENT_FABRICS[garmentType], ...(options.fabric ?? {}) };
    const torsoBodyId = options.torsoBodyId ?? 'human-torso';

    // Anthropometric torso capsule collider matching the person's scaled height & torso radius
    const torsoRadius = clamp(options.torsoRadiusM ?? bio.anthropometry.torsoRadiusM, 0.10, 0.24);
    const torsoHalfHeight = clamp(options.torsoHalfHeightM ?? (bio.anthropometry.torsoLengthM * 0.44), 0.14, 0.30);
    const hipH = bio.anthropometry.hipHeightM;
    const defaultCenterZ = round4(hipH + torsoHalfHeight + 0.05);
    const torsoCenter = options.torsoCenter ? [...options.torsoCenter] : [0, 0, defaultCenterZ];
    const torsoQ = options.torsoQuaternion ? [...options.torsoQuaternion] : [0, 0, 0, 1];

    const torsoCollider = {
        id: torsoBodyId,
        shape: { type: 'capsule', r: round4(torsoRadius), half: round4(torsoHalfHeight) },
        p: torsoCenter,
        q: torsoQ,
    };

    const nx = Math.max(4, Math.round(options.nx ?? 7));
    const ny = Math.max(5, Math.round(options.ny ?? 9));

    const bodyContactRadius = options.nedo?.body_contact_radius ?? 0.008;
    const contactRadius = options.nedo?.contact_radius ?? 0.003;

    // Garment geometry draped over the upper-front torso capsule:
    //   - Zero initial penetration: every vertex starts strictly outside `torsoRadius + bodyContactRadius`
    //   - Upper shoulder rows rest right at the outer contact boundary over the curved shoulder dome so
    //     gravity immediately pulls the fabric DOWN onto the dome with real non-zero contact reaction forces
    //   - Lower chest/hem rows have realistic slight forward ease so gravity visibly drapes the hem downward
    const arcSpanRad = garmentType === 'apron' ? 1.55 : 2.10; // angular wrap around front torso (+Y front)
    const lengthScale = garmentType === 'lab_coat' ? 1.25 : garmentType === 'apron' ? 1.05 : 0.92;
    const topDomeZ = torsoCenter[2] + torsoHalfHeight;
    const hemBottomZ = Math.max(0.15, torsoCenter[2] - torsoHalfHeight * lengthScale);

    const vertices = [];
    const pinVertices = [];
    const holdLocalOffsets = [];

    for (let j = 0; j < ny; j++) {
        // v = 0 at hem (bottom), v = 1 at shoulder/collar cap (top)
        const v = j / (ny - 1);
        for (let i = 0; i < nx; i++) {
            // u in [-0.5, +0.5] across left-to-right torso front
            const u = i / (nx - 1) - 0.5;
            const phi = u * arcSpanRad; // 0 = directly in front (+Y)

            let px, py, pz;
            if (v >= 0.72) {
                // Upper shoulder dome wrap over the hemispherical top cap of the torso capsule:
                // start right at `torsoRadius + 1.01 * bodyContactRadius` so there is zero upward pop
                // and gravity immediately seats the cloth onto the shoulder dome!
                const domeU = (v - 0.72) / 0.28;
                const psi = domeU * 0.76;
                const rOff = torsoRadius + bodyContactRadius * (1.01 + 0.04 * domeU);
                const rCyl = rOff * Math.cos(psi);
                px = torsoCenter[0] + rCyl * Math.sin(phi);
                py = torsoCenter[1] + rCyl * Math.cos(phi);
                pz = topDomeZ + rOff * Math.sin(psi);
            } else {
                // Chest & abdomen panel initialized at a natural ~30 deg pre-drape flare out from
                // the shoulder equator so gravity visibly swings & drapes the hem downward onto the torso!
                const cylV = v / 0.72; // 0 at hem, 1 at shoulder equator
                const distFromShoulder = (1.0 - cylV) * (topDomeZ - hemBottomZ);
                const flareRad = 0.52; // ~30 deg outward drape release angle
                const rCyl = torsoRadius + bodyContactRadius * 1.01 + distFromShoulder * Math.sin(flareRad);
                px = torsoCenter[0] + rCyl * Math.sin(phi);
                py = torsoCenter[1] + rCyl * Math.cos(phi);
                pz = topDomeZ - distFromShoulder * Math.cos(flareRad);
            }

            const vIdx = j * nx + i;
            vertices.push(round5(px), round5(py), round5(pz));

            // Pin top collar/shoulder row onto the human torso body
            if (j === ny - 1) {
                pinVertices.push(vIdx);
                holdLocalOffsets.push([
                    round5(px - torsoCenter[0]),
                    round5(py - torsoCenter[1]),
                    round5(pz - torsoCenter[2]),
                ]);
            }
        }
    }

    // Build consistent counter-clockwise triangle mesh indices
    const indices = [];
    for (let j = 0; j + 1 < ny; j++) {
        for (let i = 0; i + 1 < nx; i++) {
            const a = j * nx + i;
            const b = a + 1;
            const c = a + nx + 1;
            const d = a + nx;
            indices.push(a, b, c, a, c, d);
        }
    }

    const nedoConfig = {
        iterations: options.nedo?.iterations ?? 16,
        dat: options.nedo?.dat ?? true,
        query_radius: options.nedo?.query_radius ?? 0.025,
        dat_gamma: options.nedo?.dat_gamma ?? NEDO_DEFAULTS.dat_gamma,
        contact_radius: contactRadius,
        contact_stiffness: options.nedo?.contact_stiffness ?? 1200.0,
        body_contact_radius: bodyContactRadius,
        body_contact_stiffness: options.nedo?.body_contact_stiffness ?? 2400.0,
        damping_rate: options.nedo?.damping_rate ?? 1.5,
        cloth_friction: options.nedo?.cloth_friction ?? 0.45,
        filter_rings: options.nedo?.filter_rings ?? 2,
    };

    const spec = {
        id: options.id ?? `${torsoBodyId}-${garmentType}-nedo`,
        kind: 'cloth',
        radius: contactRadius,
        friction: nedoConfig.cloth_friction,
        ground: options.ground !== false,
        collide: [torsoBodyId],
        cloth: {
            solver: 'nedo',
            mesh: {
                vertices,
                indices,
                rest: [...vertices],
            },
            fabric: fabricPreset,
            pin: [...pinVertices],
            hold: [
                {
                    body: torsoBodyId,
                    vertices: [...pinVertices],
                    offsets: holdLocalOffsets,
                },
            ],
            nedo: nedoConfig,
        },
    };

    return {
        garmentType,
        torsoBodyId,
        torsoCollider,
        pinVertices,
        holdLocalOffsets,
        fabricPreset,
        grid: { nx, ny, vertexCount: nx * ny, triangleCount: indices.length / 3 },
        spec,
    };
}

// ---- Exact rigid-body collider push-out matching `sim-particles.js` (for standalone `stepNedo` runs) ----

const _rotTmpA = [0, 0, 0];
const _rotTmpB = [0, 0, 0];

function rotateQuat(q, x, y, z, out) {
    const tx = 2 * (q[1] * z - q[2] * y);
    const ty = 2 * (q[2] * x - q[0] * z);
    const tz = 2 * (q[0] * y - q[1] * x);
    out[0] = x + q[3] * tx + q[1] * tz - q[2] * ty;
    out[1] = y + q[3] * ty + q[2] * tx - q[0] * tz;
    out[2] = z + q[3] * tz + q[0] * ty - q[1] * tx;
    return out;
}

/** Exact signed distance from world point `(px, py, pz)` to a posed sphere/capsule/cylinder/box body. */
export function bodySignedDistance(body, px, py, pz) {
    const { shape, p, q } = body;
    const iq = [-q[0], -q[1], -q[2], q[3]];
    const l = rotateQuat(iq, px - p[0], py - p[1], pz - p[2], _rotTmpA);
    const t = shape.type;
    if (t === 'sphere') {
        return Math.hypot(l[0], l[1], l[2]) - shape.r;
    }
    if (t === 'capsule') {
        const z = clamp(l[2], -shape.half, shape.half);
        return Math.hypot(l[0], l[1], l[2] - z) - shape.r;
    }
    if (t === 'cylinder') {
        const outR = Math.hypot(l[0], l[1]) - shape.r;
        const outZ = Math.abs(l[2]) - shape.half;
        if (outR > 0 && outZ > 0) return Math.hypot(outR, outZ);
        return Math.max(outR, outZ);
    }
    const half = t === 'box' ? [shape.hx, shape.hy, shape.hz] : (body.box ?? shapeBox(shape)).half;
    const c = t === 'box' ? [0, 0, 0] : (body.box ?? shapeBox(shape)).centre;
    const qx = Math.abs(l[0] - c[0]) - half[0];
    const qy = Math.abs(l[1] - c[1]) - half[1];
    const qz = Math.abs(l[2] - c[2]) - half[2];
    const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
    const outside = Math.hypot(ox, oy, oz);
    return outside > 0 ? outside : Math.max(qx, qy, qz);
}

/** Push vertex `(px, py, pz)` of radius `r` out of posed body `body` (compatible with `sim-nedo.js` `stepNedo`). */
export function pushOutOfTorsoBody(body, px, py, pz, r, out) {
    const { shape, p, q } = body;
    const iq = [-q[0], -q[1], -q[2], q[3]];
    const l = rotateQuat(iq, px - p[0], py - p[1], pz - p[2], _rotTmpA);
    let nx = 0, ny = 0, nz = 0, depth = 0;
    const t = shape.type;

    if (t === 'sphere') {
        const d = Math.hypot(l[0], l[1], l[2]);
        const reach = shape.r + r;
        if (d >= reach) return false;
        [nx, ny, nz] = d > 1e-12 ? [l[0] / d, l[1] / d, l[2] / d] : [0, 0, 1];
        depth = reach - d;
    } else if (t === 'capsule') {
        const z = clamp(l[2], -shape.half, shape.half);
        const dx = l[0], dy = l[1], dz = l[2] - z;
        const d = Math.hypot(dx, dy, dz);
        const reach = shape.r + r;
        if (d >= reach) return false;
        [nx, ny, nz] = d > 1e-12 ? [dx / d, dy / d, dz / d] : [0, 1, 0];
        depth = reach - d;
    } else if (t === 'cylinder') {
        const rad = Math.hypot(l[0], l[1]);
        const outR = rad - shape.r;
        const outZ = Math.abs(l[2]) - shape.half;
        if (outR >= r || outZ >= r) return false;
        if (outR > 0 && outZ > 0) {
            const d = Math.hypot(outR, outZ);
            if (d >= r) return false;
            [nx, ny, nz] = [l[0] / rad * outR / d, l[1] / rad * outR / d, Math.sign(l[2]) * outZ / d];
            depth = r - d;
        } else if (outR > outZ) {
            [nx, ny, nz] = rad > 1e-12 ? [l[0] / rad, l[1] / rad, 0] : [1, 0, 0];
            depth = r - outR;
        } else {
            [nx, ny, nz] = [0, 0, Math.sign(l[2]) || 1];
            depth = r - outZ;
        }
    } else {
        const box = t === 'box' ? { centre: [0, 0, 0], half: [shape.hx, shape.hy, shape.hz] } : (body.box ??= shapeBox(shape));
        const lx = l[0] - box.centre[0], ly = l[1] - box.centre[1], lz = l[2] - box.centre[2];
        const qx = Math.abs(lx) - box.half[0], qy = Math.abs(ly) - box.half[1], qz = Math.abs(lz) - box.half[2];
        if (qx >= r || qy >= r || qz >= r) return false;
        const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
        const outside = Math.hypot(ox, oy, oz);
        if (outside > 0) {
            if (outside >= r) return false;
            [nx, ny, nz] = [Math.sign(lx) * ox / outside, Math.sign(ly) * oy / outside, Math.sign(lz) * oz / outside];
            depth = r - outside;
        } else if (qx >= qy && qx >= qz) {
            [nx, ny, nz, depth] = [Math.sign(lx) || 1, 0, 0, r - qx];
        } else if (qy >= qz) {
            [nx, ny, nz, depth] = [0, Math.sign(ly) || 1, 0, r - qy];
        } else {
            [nx, ny, nz, depth] = [0, 0, Math.sign(lz) || 1, r - qz];
        }
    }

    const n = rotateQuat(q, nx, ny, nz, _rotTmpB);
    out[0] = px + n[0] * depth;
    out[1] = py + n[1] * depth;
    out[2] = pz + n[2] * depth;
    out[3] = n[0];
    out[4] = n[1];
    out[5] = n[2];
    return true;
}

/**
 * Initialize a live NeDO garment cloth simulation state from `buildHumanGarmentNedoPatch` output
 * (or a raw `kind: 'cloth', solver: 'nedo'` spec) using CommandAGI's `createParticles` / `buildNedoCloth`.
 */
export function initHumanGarmentNedo(patchOrSpec, options = {}) {
    const isPatch = Boolean(patchOrSpec?.spec && patchOrSpec?.torsoCollider);
    const spec = isPatch ? patchOrSpec.spec : patchOrSpec;
    const bodies = options.bodies
        ? options.bodies.map(b => ({ ...b, p: [...b.p], q: [...b.q] }))
        : (isPatch ? [{ ...patchOrSpec.torsoCollider, p: [...patchOrSpec.torsoCollider.p], q: [...patchOrSpec.torsoCollider.q] }] : []);

    const set = createParticles(spec, { seed: options.seed ?? 0 });
    const sim = {
        set,
        spec,
        bodies,
        gravity: options.gravity ? [...options.gravity] : [0, 0, -STANDARD_GRAVITY],
        holdLocalOffsets: isPatch ? patchOrSpec.holdLocalOffsets.map(o => [...o]) : null,
        pinVertices: isPatch ? [...patchOrSpec.pinVertices] : [...(set.cloth?.pins ?? [])],
        stepCount: 0,
        lastContactForceN: [0, 0, 0],
        lastContactForceMagN: 0,
        lastContactPressureN: 0,
        nedoWeights: options.nedoWeights ?? getNedoWeights(),
    };
    sim.save = () => saveHumanGarmentNedo(sim);
    sim.load = snap => loadHumanGarmentNedo(snap, sim);
    return sim;
}

/** Convenience alias matching `initNedo` naming. */
export const initNedo = initHumanGarmentNedo;

/**
 * Advance a live NeDO human garment simulation by `dt` seconds directly via `stepNedo` from `sim-nedo.js`.
 * Optionally updates pinned collar/shoulder vertices to follow a moved torso collider pose.
 */
export function stepHumanGarmentNedo(garmentSim, dt = 1 / 60, options = {}) {
    const { set, bodies } = garmentSim;

    // Optional live torso pose update (rigidly carries pinned collar/shoulder vertices!)
    if (options.torsoPose && bodies.length > 0) {
        const torso = bodies[0];
        if (options.torsoPose.p) torso.p = [...options.torsoPose.p];
        if (options.torsoPose.q) torso.q = [...options.torsoPose.q];
        if (garmentSim.holdLocalOffsets && garmentSim.pinVertices.length === garmentSim.holdLocalOffsets.length) {
            const tmp = [0, 0, 0];
            for (let k = 0; k < garmentSim.pinVertices.length; k++) {
                const vi = garmentSim.pinVertices[k];
                const off = garmentSim.holdLocalOffsets[k];
                rotateQuat(torso.q, off[0], off[1], off[2], tmp);
                set.x[3 * vi] = torso.p[0] + tmp[0];
                set.x[3 * vi + 1] = torso.p[1] + tmp[1];
                set.x[3 * vi + 2] = torso.p[2] + tmp[2];
                set.v[3 * vi] = 0;
                set.v[3 * vi + 1] = 0;
                set.v[3 * vi + 2] = 0;
            }
        }
    }

    const env = {
        gravity: options.gravity ?? garmentSim.gravity,
        bodies,
        nedoWeights: options.nedoWeights ?? garmentSim.nedoWeights ?? getNedoWeights(),
    };

    stepNedo(set, dt, env, pushOutOfTorsoBody, shapeBox);
    garmentSim.stepCount++;

    // Read physically bounded body-cloth contact reaction force on the torso collider
    const onTorso = set.cloth?.on?.[0] ?? null;
    if (onTorso) {
        garmentSim.lastContactForceN = [onTorso.fx, onTorso.fy, onTorso.fz];
        garmentSim.lastContactForceMagN = Math.hypot(onTorso.fx, onTorso.fy, onTorso.fz);
        garmentSim.lastContactPressureN = onTorso.press ?? 0;
    } else {
        garmentSim.lastContactForceN = [0, 0, 0];
        garmentSim.lastContactForceMagN = 0;
        garmentSim.lastContactPressureN = 0;
    }

    return garmentSim;
}

/** Deterministic plain-data snapshot of a live NeDO garment simulation (byte-exact restore parity). */
export function saveHumanGarmentNedo(garmentSim) {
    const { set } = garmentSim;
    const n = set.count;
    return {
        spec: deepClone(garmentSim.spec),
        bodies: garmentSim.bodies.map(b => ({ id: b.id, shape: deepClone(b.shape), p: [...b.p], q: [...b.q] })),
        gravity: [...garmentSim.gravity],
        holdLocalOffsets: garmentSim.holdLocalOffsets ? garmentSim.holdLocalOffsets.map(o => [...o]) : null,
        pinVertices: [...garmentSim.pinVertices],
        stepCount: garmentSim.stepCount,
        t: set.t,
        potential: set.potential,
        x: Array.from(set.x.subarray(0, 3 * n)),
        v: Array.from(set.v.subarray(0, 3 * n)),
        age: Array.from(set.age.subarray(0, n)),
        nedo: {
            accumDt: set.nedo.accumDt,
            lastEnergy: set.nedo.lastEnergy,
            lastResidual: set.nedo.lastResidual,
            brokenCount: set.nedo.brokenCount,
            hingeRest: Array.from(set.nedo.hingeRest),
            hingeYield: set.nedo.hingeYield ? Array.from(set.nedo.hingeYield) : null,
            activeFaces: Array.from(set.nedo.activeFaces),
            activeEdges: Array.from(set.nedo.activeEdges),
            activeHinges: Array.from(set.nedo.activeHinges),
            history: {
                lastGrad: Array.from(set.nedo.history.lastGrad),
                lastUpdate: Array.from(set.nedo.history.lastUpdate),
                logScale: Array.from(set.nedo.history.logScale),
            },
        },
    };
}

/** Restore a live NeDO garment simulation deterministically from a `saveHumanGarmentNedo` snapshot. */
export function loadHumanGarmentNedo(snapshot, target = null) {
    const sim = target ?? initHumanGarmentNedo(snapshot.spec, { bodies: snapshot.bodies, gravity: snapshot.gravity });
    sim.bodies = snapshot.bodies.map(b => ({ id: b.id, shape: deepClone(b.shape), p: [...b.p], q: [...b.q] }));
    sim.gravity = [...snapshot.gravity];
    sim.holdLocalOffsets = snapshot.holdLocalOffsets ? snapshot.holdLocalOffsets.map(o => [...o]) : null;
    sim.pinVertices = [...snapshot.pinVertices];
    sim.stepCount = snapshot.stepCount ?? 0;

    const { set } = sim;
    set.t = snapshot.t;
    set.potential = snapshot.potential;
    set.x.set(snapshot.x);
    set.v.set(snapshot.v);
    set.age.set(snapshot.age);

    const sn = snapshot.nedo;
    set.nedo.accumDt = sn.accumDt;
    set.nedo.lastEnergy = sn.lastEnergy;
    set.nedo.lastResidual = sn.lastResidual;
    set.nedo.brokenCount = sn.brokenCount;
    set.nedo.hingeRest.set(sn.hingeRest);
    if (sn.hingeYield && set.nedo.hingeYield) set.nedo.hingeYield.set(sn.hingeYield);
    set.nedo.activeFaces.set(sn.activeFaces);
    set.nedo.activeEdges.set(sn.activeEdges);
    set.nedo.activeHinges.set(sn.activeHinges);
    set.nedo.history.lastGrad.set(sn.history.lastGrad);
    set.nedo.history.lastUpdate.set(sn.history.lastUpdate);
    set.nedo.history.logScale.set(sn.history.logScale);
    return sim;
}

/**
 * Self-contained verification runner exercising live `sim-nedo.js` (`buildNedoCloth` + `stepNedo`)
 * on a draped human torso garment patch.
 *
 * Verifies:
 *   - zero NaNs / all finite vertices
 *   - realistic gravity drape (free hem drops while pinned collar vertices stay anchored)
 *   - non-zero body-cloth contact reaction forces on the human torso collider
 *   - zero penetration through the torso collider (`minSignedDistanceM >= 0`)
 *   - deterministic `save`/`load` parity (continuing from a mid-run snapshot matches the uninterrupted run!)
 */
export function verifyHumanGarmentDrape(biomechanicsOrLook = {}, options = {}) {
    const steps = Math.max(4, Math.round(options.steps ?? 15));
    const dt = options.dt ?? (1 / 60);
    const snapshotStep = Math.max(1, Math.min(steps - 2, Math.floor(steps / 2)));

    const patch = buildHumanGarmentNedoPatch(biomechanicsOrLook, options);
    const sim = initHumanGarmentNedo(patch, options);

    const n = sim.set.count;
    const pinned = sim.set.nedo.pinned;
    const initialX = Float64Array.from(sim.set.x.subarray(0, 3 * n));

    let initFreeZSum = 0;
    let freeCount = 0;
    for (let i = 0; i < n; i++) {
        if (!pinned[i]) {
            initFreeZSum += initialX[3 * i + 2];
            freeCount++;
        }
    }
    const initFreeMeanZ = initFreeZSum / Math.max(1, freeCount);

    let peakContactForceN = 0;
    let peakContactPressureN = 0;
    let contactSteps = 0;
    let savedSnap = null;

    for (let st = 1; st <= steps; st++) {
        stepHumanGarmentNedo(sim, dt);
        if (sim.lastContactForceMagN > 0 || sim.lastContactPressureN > 0) {
            contactSteps++;
            if (sim.lastContactForceMagN > peakContactForceN) peakContactForceN = sim.lastContactForceMagN;
            if (sim.lastContactPressureN > peakContactPressureN) peakContactPressureN = sim.lastContactPressureN;
        }
        if (st === snapshotStep) {
            savedSnap = saveHumanGarmentNedo(sim);
        }
    }

    // Check finiteness, gravity drape, pin anchoring, and torso collider penetration
    let nanCount = 0;
    let finalFreeZSum = 0;
    let maxPinDriftM = 0;
    let minSignedDistM = Infinity;
    const torso = sim.bodies[0];

    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        const vx = sim.set.x[o], vy = sim.set.x[o + 1], vz = sim.set.x[o + 2];
        if (!(Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz))) {
            nanCount++;
            continue;
        }
        if (pinned[i]) {
            const drift = Math.hypot(vx - initialX[o], vy - initialX[o + 1], vz - initialX[o + 2]);
            if (drift > maxPinDriftM) maxPinDriftM = drift;
        } else {
            finalFreeZSum += vz;
        }
        const sd = bodySignedDistance(torso, vx, vy, vz);
        if (sd < minSignedDistM) minSignedDistM = sd;
    }

    const finalFreeMeanZ = finalFreeZSum / Math.max(1, freeCount);
    const gravityDrapeDeltaZM = finalFreeMeanZ - initFreeMeanZ;

    // Deterministic save/load parity check: reload mid-run snapshot and advance remaining steps
    const reloaded = loadHumanGarmentNedo(JSON.parse(JSON.stringify(savedSnap)));
    for (let st = snapshotStep + 1; st <= steps; st++) {
        stepHumanGarmentNedo(reloaded, dt);
    }
    let saveLoadMaxDiffM = 0;
    for (let i = 0; i < 3 * n; i++) {
        const diff = Math.abs(reloaded.set.x[i] - sim.set.x[i]);
        if (diff > saveLoadMaxDiffM) saveLoadMaxDiffM = diff;
    }

    const passed = nanCount === 0
        && gravityDrapeDeltaZM < -1e-4
        && maxPinDriftM < 1e-9
        && minSignedDistM >= -1e-6
        && peakContactForceN > 0
        && saveLoadMaxDiffM <= 1e-12;

    return {
        passed,
        garmentType: patch.garmentType,
        steps,
        dt,
        vertexCount: n,
        triangleCount: patch.grid.triangleCount,
        pinnedCount: patch.pinVertices.length,
        nanCount,
        initFreeMeanZM: round5(initFreeMeanZ),
        finalFreeMeanZM: round5(finalFreeMeanZ),
        gravityDrapeDeltaZM: round5(gravityDrapeDeltaZM),
        maxPinDriftM,
        minSignedDistanceM: round5(minSignedDistM),
        penetrationFree: minSignedDistM >= -1e-6,
        contactSteps,
        peakContactForceN: round4(peakContactForceN),
        peakContactPressureN: round4(peakContactPressureN),
        finalContactForceN: sim.lastContactForceN.map(round4),
        saveLoadParityMaxDiffM: saveLoadMaxDiffM,
        saveLoadExactParity: saveLoadMaxDiffM === 0,
    };
}

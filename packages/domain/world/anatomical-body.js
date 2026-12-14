/**
 * SHARED PARAMETRIC ANATOMICAL SPECIFICATION & 6-LAYER BIOMECHANICAL
 * SOFT-TISSUE / CONTACT-DEFORMATION ENGINE
 * (`core/packages/domain/world/anatomical-body.js`)
 *
 * Pure ES module — zero DOM, zero external npm dependencies, Node >= 22 & browser
 * compatible, strict SI units (mesh positions explicitly suffixed `Mm` when in mm,
 * matching `human-anatomy.js`), deterministic `.save()` / `.load()`.
 *
 * Architectural principle:
 *   Surface geometry is a physical consequence of skeletal anthropometry, regional
 *   muscle PCSA & live musculotendon loading (`OPENSIM_MUSCULOTENDON_ATLAS`),
 *   independent regional adipose depots, gravity, inertial dynamics, fascia skin
 *   mechanics, and external/self contact forces — never cosmetic static bumps or
 *   a 1D weight/sex morph slider.
 *
 * Coordinate conventions (body-local rest space, mm — aligned with `human-anatomy.js`):
 *   +X = anterior (forward: chest, face, toes)
 *   +Y = left lateral (midline at y = 0; +Y = left, -Y = right)
 *   +Z = superior (upward: soles near minZ, crown at maxZ)
 */

import {
    OPENSIM_MUSCULOTENDON_ATLAS,
    MASS_MUSCLE_COUNT,
    MASS_MUSCLE_INDEX,
    MASS_SKELETAL_DOFS,
    MASS_DOF_COUNT,
    MASS_DOF_INDEX,
    computeMuscleJacobianAndForces,
} from './musculoskeletal-mass.js';
import { WINTER_SEGMENTS } from './human-biomechanics.js';
import { weldMeshVertices, classifyBoneSlots } from './human-anatomy.js';

// ============================================================================
// Math & Numeric Utilities
// ============================================================================

const GRAVITY_STD = 9.80665; // m/s^2
const PI = Math.PI;

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const round4 = (x) => Math.round(x * 10000) / 10000;
const round5 = (x) => Math.round(x * 100000) / 100000;

const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0 || 1e-9), 0, 1);
    return t * t * (3 - 2 * t);
};

const gauss = (x, mu, sigma) => {
    const d = (x - mu) / (sigma || 1e-9);
    return Math.exp(-0.5 * d * d);
};

function qNorm(q) {
    if (!q || q.length < 4) return [0, 0, 0, 1];
    const l = Math.hypot(q[0], q[1], q[2], q[3]);
    if (!(l > 1e-12)) return [0, 0, 0, 1];
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function qConj(q) {
    return [-q[0], -q[1], -q[2], q[3]];
}

function qRotVec(q, vx, vy, vz) {
    const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ];
}

// ============================================================================
// 1. Multi-Dimensional Parametric Anatomy Spec & Presets
// ============================================================================

export const ANATOMY_BOUNDS = Object.freeze({
    skeletal: Object.freeze({
        statureM:            [1.40, 2.15],
        shoulderBreadthRatio:[0.200, 0.295],
        ribcageWidthRatio:   [0.135, 0.215],
        ribcageDepthRatio:   [0.095, 0.175],
        pelvicBreadthRatio:  [0.130, 0.220],
        femurTibiaRatio:     [0.85, 1.25],
        armSpanRatio:        [0.92, 1.12],
        handLengthRatio:     [0.092, 0.128],
        footArchHeight:      [0.008, 0.045],
        kyphosisRad:         [0.18, 0.95],
        lordosisRad:         [0.22, 1.05],
    }),
    musclePcsa: Object.freeze({
        upperTorso: [0.45, 1.85],
        core:       [0.45, 1.85],
        arms:       [0.45, 1.85],
        gluteHip:   [0.45, 1.85],
        legs:       [0.45, 1.85],
    }),
    adiposeDepots: Object.freeze({
        visceral:      [0.0, 1.5],
        subcutAbdomen: [0.0, 1.5],
        flanks:        [0.0, 1.5],
        gluteofemoral: [0.0, 1.5],
        upperBack:     [0.0, 1.5],
        breast:        [0.0, 1.5],
        limbs:         [0.0, 1.5],
    }),
    tissue: Object.freeze({
        ageYears:           [18, 90],
        skinElasticity:     [0.25, 1.0],
        adiposeCompliance:  [0.20, 1.0],
        bilateralAsymmetry: [-0.15, 0.15],
    }),
});

/** NHANES-calibrated median adult anthropometric defaults. */
export const DEFAULT_ANATOMY_PARAMS = Object.freeze({
    skeletal: Object.freeze({
        statureM: 1.73,
        shoulderBreadthRatio: 0.242,
        ribcageWidthRatio: 0.172,
        ribcageDepthRatio: 0.128,
        pelvicBreadthRatio: 0.168,
        femurTibiaRatio: 1.04,
        armSpanRatio: 1.01,
        handLengthRatio: 0.108,
        footArchHeight: 0.024,
        kyphosisRad: 0.42,
        lordosisRad: 0.58,
    }),
    musclePcsa: Object.freeze({
        upperTorso: 1.0,
        core: 1.0,
        arms: 1.0,
        gluteHip: 1.0,
        legs: 1.0,
    }),
    adiposeDepots: Object.freeze({
        visceral: 0.30,
        subcutAbdomen: 0.32,
        flanks: 0.30,
        gluteofemoral: 0.35,
        upperBack: 0.25,
        breast: 0.25,
        limbs: 0.28,
    }),
    tissue: Object.freeze({
        ageYears: 32,
        skinElasticity: 0.78,
        adiposeCompliance: 0.62,
        bilateralAsymmetry: 0.0,
    }),
});

function resolveBoundedGroup(input, defaults, bounds) {
    const out = {};
    const src = input && typeof input === 'object' ? input : {};
    for (const key of Object.keys(defaults)) {
        const [lo, hi] = bounds[key];
        const raw = finite(src[key]) ? src[key] : defaults[key];
        out[key] = clamp(raw, lo, hi);
    }
    return out;
}

function buildBoundedSpec(override, base, presetLabel) {
    const skeletal = resolveBoundedGroup(override?.skeletal, base.skeletal, ANATOMY_BOUNDS.skeletal);
    const musclePcsa = resolveBoundedGroup(override?.musclePcsa, base.musclePcsa, ANATOMY_BOUNDS.musclePcsa);
    const adiposeDepots = resolveBoundedGroup(override?.adiposeDepots, base.adiposeDepots, ANATOMY_BOUNDS.adiposeDepots);

    // If ageYears is explicitly overridden without explicit skinElasticity, adjust default elasticity with age
    const tissueSrc = override?.tissue && typeof override.tissue === 'object' ? { ...override.tissue } : {};
    if (finite(tissueSrc.ageYears) && !finite(tissueSrc.skinElasticity)) {
        const ageNorm = clamp((tissueSrc.ageYears - 20) / 70, 0, 1);
        tissueSrc.skinElasticity = clamp(0.88 - 0.50 * ageNorm, 0.25, 1.0);
    }
    const tissue = resolveBoundedGroup(tissueSrc, base.tissue, ANATOMY_BOUNDS.tissue);

    return {
        preset: presetLabel,
        skeletal,
        musclePcsa,
        adiposeDepots,
        tissue,
    };
}

/**
 * Five distinct, physiologically validated multi-dimensional anatomical presets.
 * Notice that `gluteofemoral_adipose_female` and `visceral_older_male` represent
 * genuinely orthogonal adipose & skeletal distributions, NOT a 1D blend.
 */
export const ANATOMY_PRESETS = Object.freeze({
    athletic_male: Object.freeze(buildBoundedSpec({
        skeletal: {
            statureM: 1.82,
            shoulderBreadthRatio: 0.268,
            ribcageWidthRatio: 0.188,
            ribcageDepthRatio: 0.138,
            pelvicBreadthRatio: 0.156,
            femurTibiaRatio: 1.05,
            armSpanRatio: 1.03,
            handLengthRatio: 0.112,
            footArchHeight: 0.027,
            kyphosisRad: 0.36,
            lordosisRad: 0.54,
        },
        musclePcsa: {
            upperTorso: 1.46,
            core: 1.38,
            arms: 1.44,
            gluteHip: 1.28,
            legs: 1.36,
        },
        adiposeDepots: {
            visceral: 0.14,
            subcutAbdomen: 0.12,
            flanks: 0.12,
            gluteofemoral: 0.15,
            upperBack: 0.12,
            breast: 0.05,
            limbs: 0.12,
        },
        tissue: {
            ageYears: 27,
            skinElasticity: 0.86,
            adiposeCompliance: 0.46,
            bilateralAsymmetry: 0.03,
        },
    }, DEFAULT_ANATOMY_PARAMS, 'athletic_male')),

    balanced_adult: Object.freeze(buildBoundedSpec({}, DEFAULT_ANATOMY_PARAMS, 'balanced_adult')),

    gluteofemoral_adipose_female: Object.freeze(buildBoundedSpec({
        skeletal: {
            statureM: 1.65,
            shoulderBreadthRatio: 0.224,
            ribcageWidthRatio: 0.158,
            ribcageDepthRatio: 0.118,
            pelvicBreadthRatio: 0.198,
            femurTibiaRatio: 1.06,
            armSpanRatio: 0.99,
            handLengthRatio: 0.104,
            footArchHeight: 0.023,
            kyphosisRad: 0.39,
            lordosisRad: 0.68,
        },
        musclePcsa: {
            upperTorso: 0.72,
            core: 0.82,
            arms: 0.70,
            gluteHip: 0.96,
            legs: 0.94,
        },
        adiposeDepots: {
            visceral: 0.22,
            subcutAbdomen: 0.44,
            flanks: 0.50,
            gluteofemoral: 1.22,
            upperBack: 0.34,
            breast: 0.96,
            limbs: 0.74,
        },
        tissue: {
            ageYears: 34,
            skinElasticity: 0.75,
            adiposeCompliance: 0.80,
            bilateralAsymmetry: -0.02,
        },
    }, DEFAULT_ANATOMY_PARAMS, 'gluteofemoral_adipose_female')),

    visceral_older_male: Object.freeze(buildBoundedSpec({
        skeletal: {
            statureM: 1.76,
            shoulderBreadthRatio: 0.248,
            ribcageWidthRatio: 0.184,
            ribcageDepthRatio: 0.154,
            pelvicBreadthRatio: 0.166,
            femurTibiaRatio: 1.03,
            armSpanRatio: 1.02,
            handLengthRatio: 0.110,
            footArchHeight: 0.017,
            kyphosisRad: 0.64,
            lordosisRad: 0.46,
        },
        musclePcsa: {
            upperTorso: 0.88,
            core: 0.80,
            arms: 0.84,
            gluteHip: 0.82,
            legs: 0.80,
        },
        adiposeDepots: {
            visceral: 1.28,
            subcutAbdomen: 0.92,
            flanks: 0.98,
            gluteofemoral: 0.28,
            upperBack: 0.62,
            breast: 0.24,
            limbs: 0.26,
        },
        tissue: {
            ageYears: 63,
            skinElasticity: 0.46,
            adiposeCompliance: 0.74,
            bilateralAsymmetry: 0.04,
        },
    }, DEFAULT_ANATOMY_PARAMS, 'visceral_older_male')),

    lean_endurance_female: Object.freeze(buildBoundedSpec({
        skeletal: {
            statureM: 1.68,
            shoulderBreadthRatio: 0.226,
            ribcageWidthRatio: 0.156,
            ribcageDepthRatio: 0.114,
            pelvicBreadthRatio: 0.174,
            femurTibiaRatio: 1.02,
            armSpanRatio: 1.00,
            handLengthRatio: 0.105,
            footArchHeight: 0.029,
            kyphosisRad: 0.34,
            lordosisRad: 0.60,
        },
        musclePcsa: {
            upperTorso: 0.78,
            core: 1.08,
            arms: 0.76,
            gluteHip: 1.14,
            legs: 1.20,
        },
        adiposeDepots: {
            visceral: 0.08,
            subcutAbdomen: 0.10,
            flanks: 0.10,
            gluteofemoral: 0.22,
            upperBack: 0.09,
            breast: 0.26,
            limbs: 0.14,
        },
        tissue: {
            ageYears: 26,
            skinElasticity: 0.88,
            adiposeCompliance: 0.48,
            bilateralAsymmetry: 0.01,
        },
    }, DEFAULT_ANATOMY_PARAMS, 'lean_endurance_female')),
});

/**
 * Create a validated, orthogonal multi-dimensional `ParametricAnatomySpec`.
 * Accepts either a preset name string or a partial nested parameter object
 * (`{ preset?, skeletal?, musclePcsa?, adiposeDepots?, tissue? }`).
 */
export function createParametricAnatomySpec(params = {}) {
    if (typeof params === 'string') {
        const preset = ANATOMY_PRESETS[params];
        if (!preset) {
            throw new Error(`createParametricAnatomySpec: unknown preset "${params}"`);
        }
        return {
            preset: params,
            skeletal: { ...preset.skeletal },
            musclePcsa: { ...preset.musclePcsa },
            adiposeDepots: { ...preset.adiposeDepots },
            tissue: { ...preset.tissue },
        };
    }

    let base = DEFAULT_ANATOMY_PARAMS;
    let label = 'custom';
    if (params && typeof params === 'object' && typeof params.preset === 'string') {
        const preset = ANATOMY_PRESETS[params.preset];
        if (preset) {
            base = preset;
            label = params.preset;
        }
    }
    return buildBoundedSpec(params, base, label);
}

// ============================================================================
// 1B. Shared Musculoskeletal Scaling (Mass, Inertia, 74-Muscle Force Capacity)
// ============================================================================

/**
 * Map each of the 19 canonical OpenSim regions (`OPENSIM_MUSCULOTENDON_ATLAS[i].region`)
 * to its primary `musclePcsa` compartment weights so every one of the 74 muscles scales
 * directly from `spec.musclePcsa` + `spec.tissue.bilateralAsymmetry`!
 */
const REGION_TO_PCSA_WEIGHTS = Object.freeze({
    deltoid:          { upperTorso: 0.85, arms: 0.15 },
    pectoralis:       { upperTorso: 1.00 },
    trapezius:        { upperTorso: 0.90, core: 0.10 },
    latissimus:       { upperTorso: 0.85, core: 0.15 },
    serratus:         { upperTorso: 0.80, core: 0.20 },
    neck:             { upperTorso: 0.60, core: 0.40 },
    rectus_abdominis: { core: 1.00 },
    obliques:         { core: 1.00 },
    erector_spinae:   { core: 1.00 },
    biceps:           { arms: 1.00 },
    triceps:          { arms: 1.00 },
    forearm:          { arms: 1.00 },
    gluteus:          { gluteHip: 1.00 },
    hip_flexors:      { gluteHip: 0.75, core: 0.25 },
    adductors:        { gluteHip: 0.60, legs: 0.40 },
    quadriceps:       { legs: 1.00 },
    hamstrings:       { legs: 0.85, gluteHip: 0.15 },
    calves:           { legs: 1.00 },
    tibialis:         { legs: 1.00 },
});

/**
 * Segment tissue composition profile (at median balanced adult: 72 kg, 1.73 m):
 *   coreFrac:   skeletal + organ + non-muscle lean mass fraction of segment
 *   muscleFrac: skeletal muscle mass fraction of segment
 *   fatFrac:    adipose mass fraction of segment (at median depot = 0.30..0.35)
 *   muscleMap:  weights over `spec.musclePcsa`
 *   adiposeMap: weights over `spec.adiposeDepots` (scaled relative to median 0.32)
 *   side:       -1 (left), +1 (right), 0 (midline)
 */
const SEGMENT_TISSUE_PROFILES = Object.freeze({
    pelvis: {
        coreFrac: 0.44, muscleFrac: 0.34, fatFrac: 0.22,
        muscleMap: { gluteHip: 0.80, core: 0.20 },
        adiposeMap: { gluteofemoral: 0.64, subcutAbdomen: 0.18, flanks: 0.18 },
        side: 0,
    },
    abdomen_lumbar: {
        coreFrac: 0.42, muscleFrac: 0.28, fatFrac: 0.30,
        muscleMap: { core: 1.0 },
        adiposeMap: { visceral: 0.46, subcutAbdomen: 0.32, flanks: 0.22 },
        side: 0,
    },
    thorax: {
        coreFrac: 0.50, muscleFrac: 0.34, fatFrac: 0.16,
        muscleMap: { upperTorso: 0.85, core: 0.15 },
        adiposeMap: { breast: 0.48, upperBack: 0.38, flanks: 0.14 },
        side: 0,
    },
    head_neck: {
        coreFrac: 0.82, muscleFrac: 0.12, fatFrac: 0.06,
        muscleMap: { upperTorso: 0.60, core: 0.40 },
        adiposeMap: { upperBack: 0.50, subcutAbdomen: 0.50 },
        side: 0,
    },
    upper_arm_l: {
        coreFrac: 0.32, muscleFrac: 0.52, fatFrac: 0.16,
        muscleMap: { arms: 0.72, upperTorso: 0.28 },
        adiposeMap: { limbs: 1.0 },
        side: -1,
    },
    upper_arm_r: {
        coreFrac: 0.32, muscleFrac: 0.52, fatFrac: 0.16,
        muscleMap: { arms: 0.72, upperTorso: 0.28 },
        adiposeMap: { limbs: 1.0 },
        side: 1,
    },
    forearm_l: {
        coreFrac: 0.44, muscleFrac: 0.46, fatFrac: 0.10,
        muscleMap: { arms: 1.0 },
        adiposeMap: { limbs: 1.0 },
        side: -1,
    },
    forearm_r: {
        coreFrac: 0.44, muscleFrac: 0.46, fatFrac: 0.10,
        muscleMap: { arms: 1.0 },
        adiposeMap: { limbs: 1.0 },
        side: 1,
    },
    hand_l: {
        coreFrac: 0.76, muscleFrac: 0.18, fatFrac: 0.06,
        muscleMap: { arms: 1.0 },
        adiposeMap: { limbs: 1.0 },
        side: -1,
    },
    hand_r: {
        coreFrac: 0.76, muscleFrac: 0.18, fatFrac: 0.06,
        muscleMap: { arms: 1.0 },
        adiposeMap: { limbs: 1.0 },
        side: 1,
    },
    thigh_l: {
        coreFrac: 0.28, muscleFrac: 0.50, fatFrac: 0.22,
        muscleMap: { legs: 0.74, gluteHip: 0.26 },
        adiposeMap: { gluteofemoral: 0.62, limbs: 0.38 },
        side: -1,
    },
    thigh_r: {
        coreFrac: 0.28, muscleFrac: 0.50, fatFrac: 0.22,
        muscleMap: { legs: 0.74, gluteHip: 0.26 },
        adiposeMap: { gluteofemoral: 0.62, limbs: 0.38 },
        side: 1,
    },
    shank_l: {
        coreFrac: 0.40, muscleFrac: 0.48, fatFrac: 0.12,
        muscleMap: { legs: 1.0 },
        adiposeMap: { limbs: 1.0 },
        side: -1,
    },
    shank_r: {
        coreFrac: 0.40, muscleFrac: 0.48, fatFrac: 0.12,
        muscleMap: { legs: 1.0 },
        adiposeMap: { limbs: 1.0 },
        side: 1,
    },
    foot_l: {
        coreFrac: 0.74, muscleFrac: 0.18, fatFrac: 0.08,
        muscleMap: { legs: 1.0 },
        adiposeMap: { limbs: 1.0 },
        side: -1,
    },
    foot_r: {
        coreFrac: 0.74, muscleFrac: 0.18, fatFrac: 0.08,
        muscleMap: { legs: 1.0 },
        adiposeMap: { limbs: 1.0 },
        side: 1,
    },
});

/**
 * Derive mutually consistent whole-body anthropometry, per-segment masses & 3x3
 * principal inertia tensors (kg, kg*m^2), AND the exact 74-muscle OpenSim
 * `maxIsometricForceN` scale vector from ONE shared `ParametricAnatomySpec`.
 */
export function deriveMusculoskeletalScaling(specInput = {}) {
    const spec = createParametricAnatomySpec(specInput);
    const { skeletal, musclePcsa, adiposeDepots, tissue } = spec;

    const H = skeletal.statureM;
    const hRef = DEFAULT_ANATOMY_PARAMS.skeletal.statureM;
    const hRatio = H / hRef;
    const baseMassRefKg = 72.0 * Math.pow(hRatio, 2.35); // allometric reference mass for median adult

    // Skeletal frame geometric multipliers relative to NHANES median
    const shRatio = skeletal.shoulderBreadthRatio / DEFAULT_ANATOMY_PARAMS.skeletal.shoulderBreadthRatio;
    const ribWRatio = skeletal.ribcageWidthRatio / DEFAULT_ANATOMY_PARAMS.skeletal.ribcageWidthRatio;
    const ribDRatio = skeletal.ribcageDepthRatio / DEFAULT_ANATOMY_PARAMS.skeletal.ribcageDepthRatio;
    const pelvRatio = skeletal.pelvicBreadthRatio / DEFAULT_ANATOMY_PARAMS.skeletal.pelvicBreadthRatio;
    const armRatio = skeletal.armSpanRatio / DEFAULT_ANATOMY_PARAMS.skeletal.armSpanRatio;
    const handRatio = skeletal.handLengthRatio / DEFAULT_ANATOMY_PARAMS.skeletal.handLengthRatio;
    const ftRatio = skeletal.femurTibiaRatio / DEFAULT_ANATOMY_PARAMS.skeletal.femurTibiaRatio;
    // Keep total leg length consistent while redistributing femur vs tibia proportions
    const thighLenScale = Math.sqrt(ftRatio);
    const shankLenScale = 1.0 / Math.sqrt(ftRatio);

    const asym = tissue.bilateralAsymmetry; // + right dominant, - left dominant

    const segments = {};
    let totalMassKg = 0;
    let totalMuscleMassKg = 0;
    let totalFatMassKg = 0;
    let totalCoreMassKg = 0;

    const regionalAdiposeMassKg = {
        visceral: 0,
        subcutAbdomen: 0,
        flanks: 0,
        gluteofemoral: 0,
        upperBack: 0,
        breast: 0,
        limbs: 0,
    };
    const regionalMuscleMassKg = {
        upperTorso: 0,
        core: 0,
        arms: 0,
        gluteHip: 0,
        legs: 0,
    };

    const FAT_MEDIAN = 0.32;

    for (const [segName, wSeg] of Object.entries(WINTER_SEGMENTS)) {
        const prof = SEGMENT_TISSUE_PROFILES[segName];
        const segBaseKg = baseMassRefKg * wSeg.massFrac;

        // Skeletal frame volume factor for core/bone mass
        let skelMod = 1.0;
        let lenScale = 1.0;
        let widthAspect = 1.0;
        let depthAspect = 1.0;

        if (segName === 'thorax') {
            skelMod = 0.45 * ribWRatio + 0.35 * ribDRatio + 0.20 * shRatio;
            widthAspect = 1.24 * (0.6 * ribWRatio + 0.4 * shRatio);
            depthAspect = 0.86 * ribDRatio;
        } else if (segName === 'abdomen_lumbar') {
            skelMod = 0.50 * ribWRatio + 0.50 * ribDRatio;
            widthAspect = 1.15 * (0.5 * ribWRatio + 0.5 * pelvRatio) * (1.0 + 0.24 * (adiposeDepots.flanks - FAT_MEDIAN));
            depthAspect = 0.90 * ribDRatio * (1.0 + 0.42 * (adiposeDepots.visceral - FAT_MEDIAN) + 0.26 * (adiposeDepots.subcutAbdomen - FAT_MEDIAN));
        } else if (segName === 'pelvis') {
            skelMod = pelvRatio;
            widthAspect = 1.26 * pelvRatio * (1.0 + 0.25 * (adiposeDepots.gluteofemoral - FAT_MEDIAN));
            depthAspect = 0.88 * (1.0 + 0.28 * (adiposeDepots.gluteofemoral - FAT_MEDIAN));
        } else if (segName.startsWith('upper_arm') || segName.startsWith('forearm')) {
            skelMod = armRatio;
            lenScale = armRatio;
        } else if (segName.startsWith('hand')) {
            skelMod = handRatio;
            lenScale = handRatio;
        } else if (segName.startsWith('thigh')) {
            skelMod = thighLenScale * (0.7 + 0.3 * pelvRatio);
            lenScale = thighLenScale;
        } else if (segName.startsWith('shank')) {
            skelMod = shankLenScale;
            lenScale = shankLenScale;
        }

        // Bilateral asymmetry applies to paired limbs (+ = right larger, - = left larger)
        const sideMod = prof.side === 0 ? 1.0 : (1.0 + 0.5 * asym * prof.side);

        // Muscle mass for segment
        let mScale = 0;
        for (const [mk, mw] of Object.entries(prof.muscleMap)) {
            mScale += mw * musclePcsa[mk];
        }
        mScale *= sideMod;

        // Adipose mass for segment (scales cleanly from 0.0 to 1.5 depots, relative to median 0.32)
        let fScale = 0;
        for (const [fk, fw] of Object.entries(prof.adiposeMap)) {
            // 0.18 baseline essential structural lipid + depot-proportional subcutaneous/visceral mass
            fScale += fw * (0.18 + (adiposeDepots[fk] / FAT_MEDIAN) * 0.82);
        }

        const coreMassKg = segBaseKg * prof.coreFrac * skelMod;
        const muscMassKg = segBaseKg * prof.muscleFrac * mScale;
        const fatMassKg  = segBaseKg * prof.fatFrac * fScale;
        const segMassKg  = coreMassKg + muscMassKg + fatMassKg;

        // Accumulate regional breakdowns
        for (const [mk, mw] of Object.entries(prof.muscleMap)) {
            regionalMuscleMassKg[mk] += muscMassKg * mw;
        }
        for (const [fk, fw] of Object.entries(prof.adiposeMap)) {
            regionalAdiposeMassKg[fk] += fatMassKg * fw;
        }

        totalCoreMassKg += coreMassKg;
        totalMuscleMassKg += muscMassKg;
        totalFatMassKg += fatMassKg;
        totalMassKg += segMassKg;

        const lengthM = H * wSeg.lengthFrac * lenScale;
        // Effective segment density blends muscle (1060 kg/m^3), adipose (915 kg/m^3), bone/organ (wSeg.density)
        const volM3 = (coreMassKg / wSeg.density) + (muscMassKg / 1059.7) + (fatMassKg / 915.0);
        const effDensity = segMassKg / Math.max(1e-6, volM3);
        const radiusMeanM = Math.sqrt(Math.max(1e-6, volM3 / (PI * Math.max(0.02, lengthM))));

        const aspectNorm = Math.sqrt(Math.max(0.25, widthAspect * depthAspect));
        const radiusXM = radiusMeanM * (depthAspect / aspectNorm); // anteroposterior (X)
        const radiusYM = radiusMeanM * (widthAspect / aspectNorm); // mediolateral (Y)

        const comDistM = wSeg.comFrac * lengthM;
        // Elliptic-cylinder + Winter radius-of-gyration principal moments of inertia (kg*m^2)
        // Coordinate convention: X = AP (forward), Y = ML (left), Z = longitudinal (up)
        const kTransL = wSeg.rgTrans * lengthM;
        const ixx = segMassKg * (kTransL * kTransL + 0.25 * radiusYM * radiusYM); // roll (about AP X)
        const iyy = segMassKg * (kTransL * kTransL + 0.25 * radiusXM * radiusXM); // pitch (about ML Y)
        const izz = segMassKg * (wSeg.rgAxial * wSeg.rgAxial * 0.5 * (radiusXM * radiusXM + radiusYM * radiusYM)); // yaw (axial Z)

        segments[segName] = {
            name: segName,
            massKg: round4(segMassKg),
            coreMassKg: round4(coreMassKg),
            muscleMassKg: round4(muscMassKg),
            adiposeMassKg: round4(fatMassKg),
            densityKgM3: round4(effDensity),
            lengthM: round4(lengthM),
            radiusMeanM: round4(radiusMeanM),
            radiusXM: round4(radiusXM),
            radiusYM: round4(radiusYM),
            comFraction: wSeg.comFrac,
            comOffsetM: [0, 0, round4(-comDistM)],
            inertiaKgM2: [round5(ixx), round5(iyy), round5(izz)],
            inertiaTensor: [
                [round5(ixx), 0, 0],
                [0, round5(iyy), 0],
                [0, 0, round5(izz)],
            ],
        };
    }

    // Backfill exact massFraction now that totalMassKg is known
    for (const seg of Object.values(segments)) {
        seg.massFraction = round4(seg.massKg / totalMassKg);
    }

    // Exact 74-muscle OpenSim `maxIsometricForceN` scaling vector
    const muscleForceScale = new Float64Array(MASS_MUSCLE_COUNT);
    const maxIsometricForceN = new Float64Array(MASS_MUSCLE_COUNT);
    const muscleScaleMap = {};

    // Stature PCSA allometric scaling + physiological age sarcopenia factor
    const statureForceScale = Math.pow(hRatio, 1.5);
    const ageForceScale = tissue.ageYears > 35
        ? clamp(1.0 - 0.0065 * (tissue.ageYears - 35), 0.58, 1.0)
        : 1.0;

    for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
        const m = OPENSIM_MUSCULOTENDON_ATLAS[i];
        const map = REGION_TO_PCSA_WEIGHTS[m.region] ?? { core: 1.0 };
        let pcsaFactor = 0;
        for (const [k, w] of Object.entries(map)) {
            pcsaFactor += w * musclePcsa[k];
        }
        // Bilateral asymmetry: right (+1) gets +0.5*asym, left (-1) gets -0.5*asym
        const sideSign = m.side === 'r' ? 1.0 : -1.0;
        const asymFactor = 1.0 + 0.5 * asym * sideSign;
        const scale = Math.max(0.25, pcsaFactor * statureForceScale * ageForceScale * asymFactor);

        muscleForceScale[i] = scale;
        maxIsometricForceN[i] = m.fMaxN * scale;
        muscleScaleMap[m.name] = round4(scale);
    }

    const leanMassKg = totalCoreMassKg + totalMuscleMassKg;
    const bodyFatFraction = totalFatMassKg / Math.max(1e-6, totalMassKg);
    const bmi = totalMassKg / (H * H);

    return {
        spec,
        totalMassKg: round4(totalMassKg),
        leanMassKg: round4(leanMassKg),
        muscleMassKg: round4(totalMuscleMassKg),
        fatMassKg: round4(totalFatMassKg),
        bodyFatFraction: round4(bodyFatFraction),
        bmi: round4(bmi),
        segments,
        regionalAdiposeMassKg,
        regionalMuscleMassKg,
        muscleCount: MASS_MUSCLE_COUNT,
        muscleForceScale,
        maxIsometricForceN,
        muscleScaleMap,
    };
}

// ============================================================================
// 2. 6-Layer Tissue Composition & Attachment Map
// ============================================================================

export const BONY_LANDMARK_NAMES = Object.freeze([
    'clavicle',
    'acromion',
    'sternum',
    'costal_arch',
    'iliac_crest',
    'asis',
    'psis',
    'c7',
    'scapular_spine',
    'patella',
    'femoral_condyles',
    'tibial_crest',
    'malleoli',
    'olecranon',
    'knuckles',
]);

export const TENDON_NAMES = Object.freeze([
    'achilles',
    'patellar',
    'quad_tendon',
    'hamstring_tendons',
    'biceps_tendon',
    'hand_extensors',
    'foot_extensors',
    'scm_tendon',
]);

export const ADIPOSE_DEPOT_NAMES = Object.freeze([
    'visceral',
    'subcutAbdomen',
    'flanks',
    'gluteofemoral',
    'upperBack',
    'breast',
    'limbs',
]);

/**
 * 23 surface anatomical muscle compartments, each directly coupled to its exact
 * OpenSim atlas indices (left & right), `musclePcsa` key, and base rest belly thickness (mm).
 */
export const MUSCLE_COMPARTMENTS = Object.freeze([
    { id: 0,  name: 'deltoid_ant',       pcsaKey: 'upperTorso', restMm: 16.5, atlasBases: ['deltoid_ant'] },
    { id: 1,  name: 'deltoid_mid',       pcsaKey: 'upperTorso', restMm: 19.0, atlasBases: ['deltoid_mid'] },
    { id: 2,  name: 'deltoid_post',      pcsaKey: 'upperTorso', restMm: 15.0, atlasBases: ['deltoid_post'] },
    { id: 3,  name: 'pectoralis_clav',   pcsaKey: 'upperTorso', restMm: 15.5, atlasBases: ['pectoralis_major_clav'] },
    { id: 4,  name: 'pectoralis_stern',  pcsaKey: 'upperTorso', restMm: 19.5, atlasBases: ['pectoralis_major_stern'] },
    { id: 5,  name: 'latissimus_dorsi',  pcsaKey: 'upperTorso', restMm: 15.5, atlasBases: ['latissimus_dorsi'] },
    { id: 6,  name: 'serratus_anterior', pcsaKey: 'upperTorso', restMm: 11.0, atlasBases: ['serratus_anterior'] },
    { id: 7,  name: 'rectus_abdominis',  pcsaKey: 'core',       restMm: 15.0, atlasBases: ['rectus_abdominis'] },
    { id: 8,  name: 'external_oblique',  pcsaKey: 'core',       restMm: 13.5, atlasBases: ['external_oblique', 'internal_oblique'] },
    { id: 9,  name: 'erector_spinae',    pcsaKey: 'core',       restMm: 18.0, atlasBases: ['erector_spinae', 'longissimus_thoracis', 'multifidus'] },
    { id: 10, name: 'trapezius_upper',   pcsaKey: 'upperTorso', restMm: 15.0, atlasBases: ['trapezius_upper'] },
    { id: 11, name: 'trapezius_mid',     pcsaKey: 'upperTorso', restMm: 13.0, atlasBases: ['trapezius_mid'] },
    { id: 12, name: 'biceps_brachii',    pcsaKey: 'arms',       restMm: 22.0, atlasBases: ['biceps_brachii', 'brachialis'] },
    { id: 13, name: 'triceps',           pcsaKey: 'arms',       restMm: 21.0, atlasBases: ['triceps_long', 'triceps_lat'] },
    { id: 14, name: 'gluteus_maximus',   pcsaKey: 'gluteHip',   restMm: 28.0, atlasBases: ['gluteus_maximus'] },
    { id: 15, name: 'gluteus_medius',    pcsaKey: 'gluteHip',   restMm: 18.5, atlasBases: ['gluteus_medius'] },
    { id: 16, name: 'rectus_femoris',    pcsaKey: 'legs',       restMm: 24.0, atlasBases: ['rectus_femoris'] },
    { id: 17, name: 'vastus_lat',        pcsaKey: 'legs',       restMm: 26.5, atlasBases: ['vastus_lateralis'] },
    { id: 18, name: 'vastus_med',        pcsaKey: 'legs',       restMm: 22.5, atlasBases: ['vastus_medialis'] },
    { id: 19, name: 'hamstrings',        pcsaKey: 'legs',       restMm: 23.0, atlasBases: ['biceps_femoris_lh', 'semitendinosus'] },
    { id: 20, name: 'gastrocnemius',     pcsaKey: 'legs',       restMm: 21.0, atlasBases: ['gastrocnemius'] },
    { id: 21, name: 'soleus',            pcsaKey: 'legs',       restMm: 17.0, atlasBases: ['soleus', 'peroneus_longus'] },
    { id: 22, name: 'tibialis_anterior', pcsaKey: 'legs',       restMm: 13.5, atlasBases: ['tibialis_anterior'] },
]);

export const MUSCLE_COMPARTMENT_INDEX = Object.freeze(
    Object.fromEntries(MUSCLE_COMPARTMENTS.map((c) => [c.name, c.id])),
);

// Precompute atlas index lookup per compartment & side ('l' / 'r')
const COMPARTMENT_ATLAS_LOOKUP = MUSCLE_COMPARTMENTS.map((c) => {
    const left = [];
    const right = [];
    for (const base of c.atlasBases) {
        const iL = MASS_MUSCLE_INDEX[`${base}_l`];
        const iR = MASS_MUSCLE_INDEX[`${base}_r`];
        if (iL !== undefined) left.push(iL);
        if (iR !== undefined) right.push(iR);
    }
    return { left: Int16Array.from(left), right: Int16Array.from(right) };
});

/** 11 independent 3D damped harmonic oscillator soft-tissue depots. */
export const OSCILLATOR_DEPOTS = Object.freeze([
    { id: 0,  name: 'subcutAbdomen',   adiposeKey: 'subcutAbdomen', side:  0, baseMassKg: 1.85, baseFreqHz: 4.2, baseZeta: 0.28, maxDispM: 0.036 },
    { id: 1,  name: 'gluteofemoral_l', adiposeKey: 'gluteofemoral', side:  1, baseMassKg: 1.95, baseFreqHz: 4.5, baseZeta: 0.30, maxDispM: 0.034 },
    { id: 2,  name: 'gluteofemoral_r', adiposeKey: 'gluteofemoral', side: -1, baseMassKg: 1.95, baseFreqHz: 4.5, baseZeta: 0.30, maxDispM: 0.034 },
    { id: 3,  name: 'breast_l',        adiposeKey: 'breast',        side:  1, baseMassKg: 0.62, baseFreqHz: 3.9, baseZeta: 0.25, maxDispM: 0.038 },
    { id: 4,  name: 'breast_r',        adiposeKey: 'breast',        side: -1, baseMassKg: 0.62, baseFreqHz: 3.9, baseZeta: 0.25, maxDispM: 0.038 },
    { id: 5,  name: 'flanks_l',        adiposeKey: 'flanks',        side:  1, baseMassKg: 0.85, baseFreqHz: 4.8, baseZeta: 0.32, maxDispM: 0.030 },
    { id: 6,  name: 'flanks_r',        adiposeKey: 'flanks',        side: -1, baseMassKg: 0.85, baseFreqHz: 4.8, baseZeta: 0.32, maxDispM: 0.030 },
    { id: 7,  name: 'thighSoft_l',     adiposeKey: 'gluteofemoral', side:  1, baseMassKg: 1.30, baseFreqHz: 5.2, baseZeta: 0.34, maxDispM: 0.028 },
    { id: 8,  name: 'thighSoft_r',     adiposeKey: 'gluteofemoral', side: -1, baseMassKg: 1.30, baseFreqHz: 5.2, baseZeta: 0.34, maxDispM: 0.028 },
    { id: 9,  name: 'armSoft_l',       adiposeKey: 'limbs',         side:  1, baseMassKg: 0.48, baseFreqHz: 5.6, baseZeta: 0.36, maxDispM: 0.024 },
    { id: 10, name: 'armSoft_r',       adiposeKey: 'limbs',         side: -1, baseMassKg: 0.48, baseFreqHz: 5.6, baseZeta: 0.36, maxDispM: 0.024 },
]);

/** Project vector `(fx, fy, fz)` into vertex surface tangent plane and normalize. */
function projectTangentUnit(fx, fy, fz, nx, ny, nz) {
    const dot = fx * nx + fy * ny + fz * nz;
    let tx = fx - dot * nx;
    let ty = fy - dot * ny;
    let tz = fz - dot * nz;
    const len = Math.hypot(tx, ty, tz);
    if (len < 1e-6) {
        // Fallback orthogonal tangent
        tx = Math.abs(nz) < 0.9 ? -ny : 0;
        ty = Math.abs(nz) < 0.9 ? nx : -nz;
        tz = Math.abs(nz) < 0.9 ? 0 : ny;
        const l2 = Math.hypot(tx, ty, tz) || 1;
        return [tx / l2, ty / l2, tz / l2];
    }
    return [tx / len, ty / len, tz / len];
}

/**
 * Build the 6-Layer Tissue Composition, Muscle-Fiber Attachment, Adipose Depot,
 * Fascia Skin-Slide, Contact-Pad, and Per-Vertex Optical Tissue Map on welded vertices.
 *
 * Plugs directly into `human-anatomy.js` (`weldMeshVertices`, `classifyBoneSlots`)
 * and `sim-mesh.js`.
 */
export function buildSixLayerTissueMap(restPosMm, restNrm, slots = [], index = null, weight = null, specInput = null, opts = {}) {
    const spec = createParametricAnatomySpec(specInput ?? {});
    const weld = opts.weld ?? weldMeshVertices(restPosMm, opts.epsMm ?? 0.15);
    const { nVerts, weldedCount, v2w, w2vLists, weldedPos } = weld;

    // Optional body-frame alignment (same convention as `human-anatomy.js`)
    const at = opts.at ?? [0, 0, 0];
    const yaw = opts.yaw ?? 0;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const atX = at[0] * 1000;
    const atY = at[1] * 1000;
    const atZ = at[2] * 1000;

    // Transform welded positions & normals into canonical body-local mm (+X fwd, +Y left, +Z up)
    const localPos = new Float32Array(weldedCount * 3);
    const localNrm = new Float32Array(weldedCount * 3);
    let minZ = Infinity, maxZ = -Infinity;

    for (let wi = 0; wi < weldedCount; wi++) {
        const px = weldedPos[3 * wi] - atX;
        const py = weldedPos[3 * wi + 1] - atY;
        const pz = weldedPos[3 * wi + 2] - atZ;
        const lx = cs * px + sn * py;
        const ly = -sn * px + cs * py;
        const lz = pz;
        localPos[3 * wi] = lx;
        localPos[3 * wi + 1] = ly;
        localPos[3 * wi + 2] = lz;
        if (lz < minZ) minZ = lz;
        if (lz > maxZ) maxZ = lz;

        // Average normals across coincident seam vertices
        const list = w2vLists[wi];
        let nx = 0, ny = 0, nz = 0;
        if (restNrm && restNrm.length >= nVerts * 3) {
            for (let k = 0; k < list.length; k++) {
                const o = 3 * list[k];
                nx += restNrm[o];
                ny += restNrm[o + 1];
                nz += restNrm[o + 2];
            }
        }
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-6) {
            nx /= nLen; ny /= nLen; nz /= nLen;
        } else {
            nx = 1; ny = 0; nz = 0;
        }
        localNrm[3 * wi] = cs * nx + sn * ny;
        localNrm[3 * wi + 1] = -sn * nx + cs * ny;
        localNrm[3 * wi + 2] = nz;
    }

    const H = opts.bodyHeightMm ?? Math.max(400, maxZ - minZ);
    const invH = 1.0 / H;
    const stScale = H / 1730.0;

    // Estimate torso center X, midline Y, and chest depth
    let torsoCx = 0, torsoCy = 0, torsoCnt = 0;
    let chestFrontX = -Infinity, chestBackX = Infinity;
    for (let wi = 0; wi < weldedCount; wi++) {
        const lx = localPos[3 * wi];
        const ly = localPos[3 * wi + 1];
        const zn = (localPos[3 * wi + 2] - minZ) * invH;
        if (zn > 0.56 && zn < 0.79 && Math.abs(ly) < 0.09 * H) {
            torsoCx += lx;
            torsoCy += ly;
            torsoCnt++;
            if (zn > 0.67 && zn < 0.78) {
                if (lx > chestFrontX) chestFrontX = lx;
                if (lx < chestBackX) chestBackX = lx;
            }
        }
    }
    if (torsoCnt > 0) {
        torsoCx /= torsoCnt;
        torsoCy /= torsoCnt;
    }
    const torsoDepth = Math.max(0.08 * H, Number.isFinite(chestFrontX - chestBackX) ? (chestFrontX - chestBackX) : 0.13 * H);

    // Bone-slot classification for crisp limb vs torso vs head separation
    const roles = classifyBoneSlots(slots);
    const armSet = new Set([roles.upperArmL, roles.upperArmR, roles.forearmL, roles.forearmR, roles.handL, roles.handR].filter((x) => x >= 0));
    const upperArmSet = new Set([roles.upperArmL, roles.upperArmR].filter((x) => x >= 0));
    const forearmSet = new Set([roles.forearmL, roles.forearmR].filter((x) => x >= 0));
    const handSet = new Set([roles.handL, roles.handR].filter((x) => x >= 0));
    const headSet = new Set([roles.head].filter((x) => x >= 0));
    const legSet = new Set([roles.thighL, roles.thighR, roles.shinL, roles.shinR, roles.footL, roles.footR].filter((x) => x >= 0));
    const thighSet = new Set([roles.thighL, roles.thighR].filter((x) => x >= 0));
    const shinSet = new Set([roles.shinL, roles.shinR].filter((x) => x >= 0));
    const footSet = new Set([roles.footL, roles.footR].filter((x) => x >= 0));

    const getSlotGroupWeight = (wi, set) => {
        if (!index || !weight || !set.size) return -1;
        const v0 = w2vLists[wi][0];
        let s = 0;
        for (let q = 0; q < 4; q++) {
            if (set.has(index[4 * v0 + q])) s += weight[4 * v0 + q];
        }
        return s;
    };

    // Estimate limb lateral centers from mesh geometry (gracefully falls back to standard proportions)
    let legCenterYSum = 0, legCenterYCnt = 0;
    let armCenterYSum = 0, armCenterYCnt = 0;
    for (let wi = 0; wi < weldedCount; wi++) {
        const ay = Math.abs(localPos[3 * wi + 1] - torsoCy) * invH;
        const zn = (localPos[3 * wi + 2] - minZ) * invH;
        const lW = getSlotGroupWeight(wi, legSet);
        const aW = getSlotGroupWeight(wi, armSet);
        if ((lW >= 0 ? lW > 0.6 : zn < 0.44) && zn > 0.08 && zn < 0.42 && ay > 0.02) {
            legCenterYSum += ay;
            legCenterYCnt++;
        }
        if ((aW >= 0 ? aW > 0.6 : ay > 0.11) && zn > 0.52 && zn < 0.78) {
            armCenterYSum += ay;
            armCenterYCnt++;
        }
    }
    const legCenterY = legCenterYCnt > 8 ? clamp(legCenterYSum / legCenterYCnt, 0.042, 0.095) : 0.058;
    const armCenterY = armCenterYCnt > 8 ? clamp(armCenterYSum / armCenterYCnt, 0.115, 0.220) : 0.138;

    // Allocate 6 normalized layer arrays
    const layerBone       = new Float32Array(weldedCount);
    const layerTendon     = new Float32Array(weldedCount);
    const layerMuscle     = new Float32Array(weldedCount);
    const layerAdipose    = new Float32Array(weldedCount);
    const layerFasciaSkin = new Float32Array(weldedCount);
    const layerContactPad = new Float32Array(weldedCount);

    // Rich structural attachment arrays
    const boneLandmarkId       = new Int16Array(weldedCount).fill(-1);
    const tendonId             = new Int8Array(weldedCount).fill(-1);
    const tendonWeight         = new Float32Array(weldedCount);
    const paratenonWeight      = new Float32Array(weldedCount);
    const tendonSide           = new Int8Array(weldedCount);
    const muscleGroupId        = new Int16Array(weldedCount).fill(-1);
    const muscleSide           = new Int8Array(weldedCount);
    const muscleBellyWeight    = new Float32Array(weldedCount);
    const muscleRestThicknessMm = new Float32Array(weldedCount);
    const fiberDir             = new Float32Array(weldedCount * 3);

    const adiposeDepotWeights  = new Float32Array(weldedCount * ADIPOSE_DEPOT_NAMES.length);
    const adiposeThicknessMm   = new Float32Array(weldedCount);
    const adiposeCompliance    = new Float32Array(weldedCount);
    const oscillatorDepotId    = new Int8Array(weldedCount).fill(-1);
    const oscillatorWeight     = new Float32Array(weldedCount);

    const skinSlideMobility    = new Float32Array(weldedCount);
    const skinThicknessMm      = new Float32Array(weldedCount);
    const compliance           = new Float32Array(weldedCount);
    const regionTag            = new Uint8Array(weldedCount); // 0=torso, 1=head, 2=arm, 3=thigh, 4=shin, 5=foot, 6=hand
    const opticalChannels      = new Float32Array(weldedCount * 4);
    const parametricOffsetMm   = new Float32Array(weldedCount);

    const { skeletal, musclePcsa, adiposeDepots, tissue } = spec;
    const ageNorm = clamp((tissue.ageYears - 20) / 70, 0, 1);
    const baseAdiposeComp = clamp(tissue.adiposeCompliance * (0.88 + 0.24 * ageNorm), 0.18, 1.0);
    const asym = tissue.bilateralAsymmetry;

    // Mean adipose index for mild optical/fascia modulation
    const meanAdipose = (
        adiposeDepots.visceral + adiposeDepots.subcutAbdomen + adiposeDepots.flanks
        + adiposeDepots.gluteofemoral + adiposeDepots.upperBack + adiposeDepots.breast + adiposeDepots.limbs
    ) / 7.0;

    // Anatomical coordinate normalized arrays (cached for fast solver evaluation)
    const normCoords = new Float32Array(weldedCount * 4); // [xn, lyNorm, zn, sideSign]

    for (let wi = 0; wi < weldedCount; wi++) {
        const lx = localPos[3 * wi];
        const ly = localPos[3 * wi + 1] - torsoCy;
        const lz = localPos[3 * wi + 2];
        const zn = (lz - minZ) * invH;
        const lyNorm = ly * invH;
        const ay = Math.abs(lyNorm);
        const sideSign = ly >= 0 ? 1 : -1; // +1 = left (+Y), -1 = right (-Y)
        const xn = (lx - torsoCx) / (0.5 * torsoDepth);

        normCoords[4 * wi]     = xn;
        normCoords[4 * wi + 1] = lyNorm;
        normCoords[4 * wi + 2] = zn;
        normCoords[4 * wi + 3] = sideSign;

        const nx = localNrm[3 * wi];
        const ny = localNrm[3 * wi + 1];
        const nz = localNrm[3 * wi + 2];

        const frontMask = smoothstep(-0.12, 0.36, nx);
        const backMask  = smoothstep(0.12, -0.36, nx);
        const latMask   = smoothstep(0.30, 0.80, Math.abs(ny));
        const upMask    = smoothstep(0.10, 0.65, nz);
        const downMask  = smoothstep(-0.10, -0.65, nz);

        const armW   = getSlotGroupWeight(wi, armSet);
        const uArmW  = getSlotGroupWeight(wi, upperArmSet);
        const fArmW  = getSlotGroupWeight(wi, forearmSet);
        const handW  = getSlotGroupWeight(wi, handSet);
        const headW  = getSlotGroupWeight(wi, headSet);
        const legW   = getSlotGroupWeight(wi, legSet);
        const thighW = getSlotGroupWeight(wi, thighSet);
        const shinW  = getSlotGroupWeight(wi, shinSet);
        const footW  = getSlotGroupWeight(wi, footSet);

        const isArm   = armW >= 0   ? smoothstep(0.30, 0.70, armW)   : smoothstep(0.098, 0.122, ay) * smoothstep(0.81, 0.75, zn) * smoothstep(0.42, 0.48, zn);
        const isHand  = handW >= 0  ? smoothstep(0.35, 0.75, handW)  : isArm * smoothstep(0.54, 0.50, zn);
        const isHead  = headW >= 0  ? smoothstep(0.40, 0.80, headW)  : smoothstep(0.865, 0.895, zn);
        const isLeg   = legW >= 0   ? smoothstep(0.25, 0.65, legW)   : smoothstep(0.515, 0.475, zn);
        const isThigh = thighW >= 0 ? smoothstep(0.30, 0.70, thighW) : isLeg * smoothstep(0.275, 0.315, zn);
        const isShin  = shinW >= 0  ? smoothstep(0.30, 0.70, shinW)  : isLeg * smoothstep(0.295, 0.255, zn) * smoothstep(0.040, 0.070, zn);
        const isFoot  = footW >= 0  ? smoothstep(0.35, 0.75, footW)  : isLeg * smoothstep(0.062, 0.042, zn);
        const isTorso = (1 - isArm) * (1 - isHead) * smoothstep(0.455, 0.505, zn) * smoothstep(0.875, 0.835, zn);

        if (isHead > 0.5) regionTag[wi] = 1;
        else if (isHand > 0.5) regionTag[wi] = 6;
        else if (isArm > 0.5) regionTag[wi] = 2;
        else if (isFoot > 0.5) regionTag[wi] = 5;
        else if (isShin > 0.5) regionTag[wi] = 4;
        else if (isThigh > 0.5) regionTag[wi] = 3;
        else regionTag[wi] = 0;

        // =====================================================================
        // LAYER 1: PALPABLE BONY LANDMARKS (zero compliance, sharp landmarks)
        // =====================================================================
        let bestBoneW = 0;
        let bestBoneId = -1;
        const considerBone = (id, wVal) => {
            if (wVal > bestBoneW) {
                bestBoneW = wVal;
                bestBoneId = id;
            }
        };

        // 0: clavicle
        if (zn > 0.765 && zn < 0.845 && isHead < 0.5) {
            const ayT = clamp((ay - 0.010) / 0.092, 0, 1);
            const clavZ = 0.799 + 0.016 * ayT + 0.0035 * Math.sin(ayT * PI);
            const wClav = (1 - isArm * 0.5) * smoothstep(0.006, 0.018, ay) * smoothstep(0.115, 0.088, ay)
                * gauss(zn, clavZ, 0.0095) * smoothstep(-0.08, 0.30, nx + 0.38 * Math.max(0, nz));
            considerBone(0, wClav);
            // 1: acromion
            const wAcr = gauss(ay, 0.104, 0.015) * gauss(zn, 0.816, 0.013) * smoothstep(-0.05, 0.55, nz + 0.35 * Math.abs(ny));
            considerBone(1, wAcr);
        }
        // 2: sternum & 3: costal_arch
        if (isTorso > 0.1 && zn > 0.615 && zn < 0.805) {
            const wStern = isTorso * frontMask * gauss(ay, 0, 0.014) * smoothstep(0.695, 0.720, zn) * smoothstep(0.805, 0.780, zn);
            considerBone(2, wStern);
            const ribT = clamp(ay / 0.075, 0, 1);
            const costalZ = 0.694 - 0.062 * Math.pow(ribT, 1.30);
            const wCostal = isTorso * smoothstep(0.006, 0.018, ay) * smoothstep(0.092, 0.068, ay)
                * gauss(zn, costalZ, 0.010) * smoothstep(-0.08, 0.40, nx + 0.45 * Math.abs(ny));
            considerBone(3, wCostal);
        }
        // 4: iliac_crest & 5: asis
        if (zn > 0.530 && zn < 0.615 && isArm < 0.5) {
            const crestZ = 0.580 - 0.018 * smoothstep(-0.2, 0.7, xn);
            const wCrest = (1 - isArm) * gauss(zn, crestZ, 0.012) * smoothstep(0.048, 0.066, ay) * smoothstep(0.115, 0.085, ay)
                * smoothstep(-0.20, 0.45, Math.abs(ny) + 0.45 * Math.max(0, nx));
            considerBone(4, wCrest);
            const wAsis = (1 - isArm) * frontMask * gauss(ay, 0.064, 0.015) * gauss(zn, 0.562, 0.013);
            considerBone(5, wAsis);
        }
        // 6: psis, 7: c7, 8: scapular_spine
        if (isTorso > 0.1 && backMask > 0.05 && zn > 0.525 && zn < 0.840) {
            const wPsis = isTorso * backMask * gauss(ay, 0.026, 0.012) * gauss(zn, 0.552, 0.012);
            considerBone(6, wPsis);
            const wC7 = isTorso * backMask * gauss(ay, 0, 0.013) * gauss(zn, 0.818, 0.011);
            considerBone(7, wC7);
            const scapT = clamp((ay - 0.026) / 0.064, 0, 1);
            const scapZ = 0.752 + 0.038 * scapT;
            const wScap = isTorso * backMask * smoothstep(0.022, 0.034, ay) * smoothstep(0.100, 0.080, ay) * gauss(zn, scapZ, 0.010);
            considerBone(8, wScap);
        }
        // 9: patella, 10: femoral_condyles, 11: tibial_crest, 12: malleoli
        if (isLeg > 0.25 && zn > 0.025 && zn < 0.335) {
            const relLegY = ay - legCenterY;
            const wPat = isLeg * frontMask * gauss(relLegY, 0.0, 0.019) * gauss(zn, 0.285, 0.016);
            considerBone(9, wPat);
            const wCond = isLeg * latMask * gauss(Math.abs(relLegY), 0.026, 0.012) * gauss(zn, 0.292, 0.014);
            considerBone(10, wCond);
            const wTib = isLeg * frontMask * gauss(relLegY, -0.004, 0.012) * smoothstep(0.080, 0.115, zn) * smoothstep(0.255, 0.225, zn);
            considerBone(11, wTib);
            const wMall = isLeg * latMask * gauss(zn, 0.055, 0.013) * smoothstep(-0.3, 0.55, Math.abs(ny));
            considerBone(12, wMall);
        }
        // 13: olecranon (posterior elbow tip) & 14: knuckles
        if (isArm > 0.35) {
            const wOlec = isArm * backMask * gauss(zn, 0.628, 0.015);
            considerBone(13, wOlec);
            if (isHand > 0.35 || zn < 0.535) {
                const wKnuck = (isHand > 0 ? isHand : isArm) * smoothstep(-0.1, 0.45, Math.abs(ny) + 0.5 * Math.max(0, -nx)) * gauss(zn, 0.490, 0.018);
                considerBone(14, wKnuck);
            }
        }
        // Subtle cranial/facial bony areas (forehead/chin/jawline)
        if (isHead > 0.65 && zn > 0.945) {
            considerBone(7, 0.45 * isHead);
        }

        // =====================================================================
        // LAYER 2: SUPERFICIAL TENDONS (anisotropic axial stiffening + ridges)
        // =====================================================================
        let bestTendW = 0;
        let bestTendId = -1;
        let paraW = 0;
        const considerTendon = (id, wVal, pVal = 0) => {
            if (wVal > bestTendW) {
                bestTendW = wVal;
                bestTendId = id;
                paraW = pVal;
            }
        };

        // 0: achilles tendon (posterior distal shank above heel)
        if (isLeg > 0.25 && zn > 0.025 && zn < 0.145) {
            const relLegY = ay - legCenterY;
            const zEnv = smoothstep(0.028, 0.048, zn) * smoothstep(0.142, 0.112, zn);
            const cord = isLeg * backMask * zEnv * gauss(relLegY, 0.0, 0.0085);
            const para = isLeg * backMask * zEnv * (gauss(relLegY, 0.014, 0.0065) + gauss(relLegY, -0.014, 0.0065));
            considerTendon(0, cord, para);
        }
        // 1: patellar tendon & 2: quad tendon & 3: hamstring tendons
        if (isLeg > 0.25 && zn > 0.230 && zn < 0.340) {
            const relLegY = ay - legCenterY;
            const wPatT = isLeg * frontMask * gauss(relLegY, 0.0, 0.011) * gauss(zn, 0.258, 0.014);
            considerTendon(1, wPatT, isLeg * frontMask * gauss(Math.abs(relLegY), 0.017, 0.007) * gauss(zn, 0.258, 0.014));
            const wQuadT = isLeg * frontMask * gauss(relLegY, 0.0, 0.014) * gauss(zn, 0.312, 0.014);
            considerTendon(2, wQuadT, 0);
            const wHamT = isLeg * backMask * gauss(Math.abs(relLegY), 0.021, 0.008) * gauss(zn, 0.292, 0.024);
            considerTendon(3, wHamT, isLeg * backMask * gauss(relLegY, 0.0, 0.010) * gauss(zn, 0.292, 0.022));
        }
        // 4: biceps_tendon (anterior elbow crease)
        if (isArm > 0.35 && zn > 0.595 && zn < 0.655) {
            const wBicT = isArm * frontMask * gauss(zn, 0.628, 0.015);
            considerTendon(4, wBicT, 0);
        }
        // 5: hand_extensors (dorsal wrist/hand)
        if ((isHand > 0.3 || (isArm > 0.4 && zn < 0.555)) && zn > 0.465 && zn < 0.555) {
            const wHandE = Math.max(isHand, isArm * smoothstep(0.555, 0.525, zn)) * smoothstep(0.0, 0.55, Math.abs(ny) - 0.3 * nx);
            considerTendon(5, wHandE * 0.85, 0);
        }
        // 6: foot_extensors (dorsal foot)
        if (isFoot > 0.3 || (isLeg > 0.3 && zn < 0.055 && xn > 0.15)) {
            const wFootE = (isFoot > 0 ? isFoot : isLeg) * upMask * smoothstep(0.0, 0.45, nx + 0.6 * nz) * smoothstep(0.012, 0.026, zn);
            considerTendon(6, wFootE * 0.90, 0);
        }
        // 7: scm_tendon (anterior-lateral neck V-cords)
        if (zn > 0.800 && zn < 0.885 && isArm < 0.4) {
            const scmT = clamp((zn - 0.808) / 0.068, 0, 1);
            const scmY = 0.010 + 0.026 * scmT;
            const wScm = smoothstep(0.802, 0.818, zn) * smoothstep(0.882, 0.860, zn)
                * gauss(ay, scmY, 0.0075) * smoothstep(-0.10, 0.45, nx + 0.45 * Math.abs(ny));
            considerTendon(7, wScm * 0.92, 0);
        }

        // =====================================================================
        // LAYER 3: MUSCLE COMPARTMENTS + ANATOMICAL FIBER UNIT DIRECTIONS
        // =====================================================================
        let bestMuscW = 0;
        let bestMuscId = -1;
        let fvx = 0, fvy = 0, fvz = 1; // raw anatomical fiber direction (body-local)

        const considerMuscle = (id, wVal, dx, dy, dz) => {
            if (wVal > bestMuscW) {
                bestMuscW = wVal;
                bestMuscId = id;
                fvx = dx; fvy = dy; fvz = dz;
            }
        };

        // Deltoids (0: ant, 1: mid, 2: post)
        if (zn > 0.735 && zn < 0.840 && ay > 0.068) {
            const dEnv = gauss(zn, 0.790, 0.028) * smoothstep(0.072, 0.098, ay) * smoothstep(0.165, 0.120, ay);
            considerMuscle(0, dEnv * frontMask, -0.25, 0.25 * sideSign, -0.92);
            considerMuscle(1, dEnv * latMask,    0.0,  0.12 * sideSign, -0.99);
            considerMuscle(2, dEnv * backMask,   0.28, 0.25 * sideSign, -0.92);
        }
        // Pectoralis (3: clavicular, 4: sternal)
        if (isTorso > 0.1 && frontMask > 0.1 && zn > 0.695 && zn < 0.802) {
            const pSpan = isTorso * frontMask * smoothstep(0.008, 0.024, ay) * smoothstep(0.098, 0.072, ay);
            considerMuscle(3, pSpan * gauss(zn, 0.778, 0.017), -0.18, 0.94 * sideSign, -0.28);
            considerMuscle(4, pSpan * gauss(zn, 0.740, 0.024), -0.15, 0.95 * sideSign,  0.25);
        }
        // Latissimus dorsi (5) & Serratus anterior (6)
        if (isTorso > 0.1 && zn > 0.600 && zn < 0.785) {
            const latT = clamp((zn - 0.620) / 0.140, 0, 1);
            const latY = 0.044 + 0.038 * latT;
            const wLat = isTorso * smoothstep(-0.15, 0.55, -nx + 0.55 * Math.abs(ny))
                * gauss(ay, latY, 0.026) * smoothstep(0.605, 0.640, zn) * smoothstep(0.782, 0.745, zn);
            considerMuscle(5, wLat, 0.22, 0.55 * sideSign, 0.80);

            const wSerr = isTorso * smoothstep(-0.10, 0.55, Math.abs(ny) + 0.35 * Math.max(0, nx))
                * gauss(ay, 0.074, 0.018) * gauss(zn, 0.692, 0.030);
            considerMuscle(6, wSerr * 0.85, -0.65, -0.50 * sideSign, 0.55);
        }
        // Rectus abdominis (7) & External oblique (8)
        if (isTorso > 0.1 && zn > 0.525 && zn < 0.705) {
            const wRect = isTorso * frontMask * smoothstep(0.004, 0.014, ay) * smoothstep(0.052, 0.036, ay)
                * smoothstep(0.530, 0.560, zn) * smoothstep(0.702, 0.675, zn);
            considerMuscle(7, wRect, 0.0, 0.0, 1.0);

            const wObl = isTorso * smoothstep(-0.15, 0.50, nx + 0.65 * Math.abs(ny))
                * gauss(ay, 0.068, 0.020) * gauss(zn, 0.610, 0.044);
            considerMuscle(8, wObl, 0.35, -0.55 * sideSign, -0.75);
        }
        // Erector spinae (9), Trapezius upper (10) & mid (11)
        if (isTorso > 0.1 && backMask > 0.1 && zn > 0.540 && zn < 0.855) {
            const wErect = isTorso * backMask * gauss(ay, 0.026, 0.018)
                * smoothstep(0.545, 0.580, zn) * smoothstep(0.745, 0.700, zn);
            considerMuscle(9, wErect, 0.0, 0.0, 1.0);

            const wTrapU = (1 - isArm * 0.4) * smoothstep(0.020, 0.045, ay) * smoothstep(0.100, 0.072, ay)
                * gauss(zn, 0.838 - 0.24 * ay, 0.020) * smoothstep(-0.30, 0.55, nz - 0.35 * nx);
            considerMuscle(10, wTrapU, -0.15, 0.78 * sideSign, -0.60);

            const wTrapM = isTorso * backMask * smoothstep(0.010, 0.026, ay) * smoothstep(0.068, 0.042, ay)
                * gauss(zn, 0.760, 0.038);
            considerMuscle(11, wTrapM, 0.0, 0.92 * sideSign, 0.38);
        }
        // Upper arm: Biceps brachii (12) & Triceps (13)
        if (isArm > 0.35 && zn > 0.625 && zn < 0.775) {
            const uEnv = (uArmW >= 0 ? smoothstep(0.25, 0.65, uArmW) : isArm) * gauss(zn, 0.695, 0.042);
            considerMuscle(12, uEnv * frontMask, 0.0, 0.0, 1.0);
            considerMuscle(13, uEnv * backMask,  0.0, 0.0, 1.0);
        }
        // Gluteus maximus (14) & Gluteus medius (15)
        if (isArm < 0.45 && zn > 0.445 && zn < 0.570) {
            const wGMax = (1 - isArm) * backMask * gauss(ay, 0.048, 0.034) * gauss(zn, 0.498, 0.034);
            considerMuscle(14, wGMax, 0.25, 0.65 * sideSign, -0.71);

            const wGMed = (1 - isArm) * latMask * smoothstep(0.052, 0.075, ay) * gauss(zn, 0.538, 0.024);
            considerMuscle(15, wGMed, 0.08, 0.25 * sideSign, -0.96);
        }
        // Thigh: Rectus femoris (16), Vastus lat (17), Vastus med (18), Hamstrings (19)
        if ((isThigh > 0.2 || (isLeg > 0.25 && zn > 0.295 && zn < 0.480))) {
            const relLegY = ay - legCenterY;
            const thEnv = (isThigh > 0 ? Math.max(isThigh, isLeg * 0.8) : isLeg) * smoothstep(0.285, 0.315, zn) * smoothstep(0.490, 0.455, zn);
            considerMuscle(16, thEnv * frontMask * gauss(relLegY, 0.0, 0.019) * gauss(zn, 0.395, 0.058), 0.0, 0.0, 1.0);
            considerMuscle(17, thEnv * smoothstep(-0.10, 0.60, nx + 0.65 * Math.abs(ny)) * gauss(relLegY, 0.024, 0.019) * gauss(zn, 0.388, 0.056), 0.08, -0.18 * sideSign, 0.98);
            considerMuscle(18, thEnv * frontMask * gauss(relLegY, -0.020, 0.016) * gauss(zn, 0.336, 0.034), 0.08, 0.28 * sideSign, 0.95);
            considerMuscle(19, thEnv * backMask * gauss(relLegY, 0.0, 0.028) * gauss(zn, 0.385, 0.058), 0.0, 0.0, 1.0);
        }
        // Shank: Gastrocnemius (20), Soleus (21), Tibialis anterior (22)
        if (isShin > 0.2 || (isLeg > 0.25 && zn > 0.075 && zn < 0.265)) {
            const relLegY = ay - legCenterY;
            const shEnv = isShin > 0 ? Math.max(isShin, isLeg * 0.8) : isLeg;
            considerMuscle(20, shEnv * backMask * gauss(zn, 0.198, 0.036) * gauss(relLegY, 0.0, 0.028), 0.0, 0.0, 1.0);
            considerMuscle(21, shEnv * smoothstep(-0.10, 0.55, -nx + 0.45 * Math.abs(ny)) * gauss(zn, 0.140, 0.034), 0.0, 0.0, 1.0);
            considerMuscle(22, shEnv * smoothstep(-0.05, 0.55, nx + 0.35 * Math.abs(ny)) * gauss(relLegY, 0.012, 0.016) * gauss(zn, 0.175, 0.045), 0.0, 0.0, 1.0);
        }

        // =====================================================================
        // LAYER 4: REGIONAL ADIPOSE DEPOTS (7 independent anatomical depots)
        // =====================================================================
        // 0: visceral (deep anterior-mid abdominal wall projection)
        const dVisceral = isTorso * frontMask * gauss(ay, 0.0, 0.068) * gauss(zn, 0.602, 0.052);
        // 1: subcutAbdomen (infra-umbilical subcutaneous soft abdominal pad)
        const dSubcutAb = isTorso * frontMask * gauss(ay, 0.0, 0.066) * gauss(zn, 0.562, 0.044);
        // 2: flanks (lateral iliac / waist love-handle pad)
        const dFlanks   = isTorso * smoothstep(0.048, 0.074, ay) * gauss(zn, 0.585, 0.038)
            * smoothstep(-0.20, 0.65, Math.abs(ny) - 0.15 * nx);
        // 3: gluteofemoral (gluteal + trochanteric hip + proximal lateral/posterior thigh)
        const dGlutHip  = (1 - isArm) * gauss(zn, 0.488, 0.054) * smoothstep(0.035, 0.075, ay)
            * smoothstep(-0.20, 0.55, Math.abs(ny) - 0.35 * nx);
        const dGlutBack = (1 - isArm) * backMask * gauss(ay, 0.048, 0.040) * gauss(zn, 0.494, 0.042);
        const dProxThigh = isThigh * gauss(zn, 0.425, 0.048) * smoothstep(-0.25, 0.50, Math.abs(ny) - 0.30 * nx);
        const dGluteo   = clamp(Math.max(dGlutHip, dGlutBack, 0.72 * dProxThigh), 0, 1);
        // 4: upperBack (subscapular & posterior thoracic pad)
        const dUpBack   = isTorso * backMask * smoothstep(0.018, 0.050, ay) * gauss(zn, 0.688, 0.048);
        // 5: breast (anterior pectoral / mammary depot)
        const dBreast   = isTorso * frontMask * gauss(ay, 0.048, 0.030) * gauss(zn, 0.728, 0.032);
        // 6: limbs (posterior upper arm + thigh/calf subcutaneous layer)
        const dArmFat   = isArm * smoothstep(0.56, 0.63, zn) * smoothstep(0.79, 0.74, zn) * (0.45 + 0.55 * backMask);
        const dLegFat   = (isThigh * 0.85 + isShin * 0.45) * smoothstep(0.11, 0.18, zn);
        const dLimbs    = clamp(Math.max(dArmFat, dLegFat * 0.85), 0, 1);

        const dOff = wi * 7;
        adiposeDepotWeights[dOff + 0] = dVisceral;
        adiposeDepotWeights[dOff + 1] = dSubcutAb;
        adiposeDepotWeights[dOff + 2] = dFlanks;
        adiposeDepotWeights[dOff + 3] = dGluteo;
        adiposeDepotWeights[dOff + 4] = dUpBack;
        adiposeDepotWeights[dOff + 5] = dBreast;
        adiposeDepotWeights[dOff + 6] = dLimbs;

        // Compute physical regional adipose thickness (mm) directly from `spec.adiposeDepots`!
        // Notice: bony landmarks suppress superficial fat thickness directly over the ridge.
        const boneClear = 1.0 - 0.85 * clamp(bestBoneW, 0, 1);
        const rawFatMm = (
            dVisceral * adiposeDepots.visceral * 26.0
            + dSubcutAb * adiposeDepots.subcutAbdomen * 28.0
            + dFlanks   * adiposeDepots.flanks * 22.0
            + dGluteo   * adiposeDepots.gluteofemoral * 30.0
            + dUpBack   * adiposeDepots.upperBack * 16.0
            + dBreast   * adiposeDepots.breast * 32.0
            + dLimbs    * adiposeDepots.limbs * 15.0
        ) * stScale * boneClear;
        adiposeThicknessMm[wi] = rawFatMm;

        // Assign primary soft-tissue harmonic oscillator depot & coupling weight
        let oscId = -1;
        let oscW = 0;
        const considerOsc = (id, wVal) => {
            if (wVal > oscW) {
                oscW = wVal;
                oscId = id;
            }
        };
        considerOsc(0, dSubcutAb * clamp(adiposeDepots.subcutAbdomen * 0.85 + 0.15, 0, 1.2));
        considerOsc(sideSign > 0 ? 1 : 2, dGluteo * smoothstep(0.445, 0.475, zn) * clamp(adiposeDepots.gluteofemoral * 0.85 + 0.18, 0, 1.2));
        considerOsc(sideSign > 0 ? 3 : 4, dBreast * clamp(adiposeDepots.breast * 0.95 + 0.08, 0, 1.2));
        considerOsc(sideSign > 0 ? 5 : 6, dFlanks * clamp(adiposeDepots.flanks * 0.85 + 0.12, 0, 1.2));
        considerOsc(sideSign > 0 ? 7 : 8, isThigh * gauss(zn, 0.395, 0.058) * clamp(0.55 * adiposeDepots.gluteofemoral + 0.45 * adiposeDepots.limbs + 0.12, 0, 1.1));
        considerOsc(sideSign > 0 ? 9 : 10, isArm * backMask * gauss(zn, 0.690, 0.044) * clamp(adiposeDepots.limbs * 0.85 + 0.12, 0, 1.1));

        oscillatorDepotId[wi] = oscW > 0.06 ? oscId : -1;
        oscillatorWeight[wi] = clamp(oscW, 0, 1) * (1.0 - 0.9 * clamp(bestBoneW, 0, 1));

        // =====================================================================
        // LAYER 5: FASCIA / SKIN SLIDING MOBILITY & SKIN THICKNESS
        // =====================================================================
        // High sliding over scapula, patella, olecranon, iliac crest; anchored at palms/soles/linea alba/gluteal fold
        const scapSlide = isTorso * backMask * gauss(ay, 0.056, 0.028) * gauss(zn, 0.742, 0.042);
        const patSlide  = isLeg * frontMask * gauss(zn, 0.285, 0.026);
        const olecSlide = isArm * backMask * gauss(zn, 0.628, 0.024);
        const crestSlide = isTorso * latMask * gauss(zn, 0.580, 0.024);
        const palmAnchor = isHand * smoothstep(-0.1, 0.55, nx);
        const soleAnchor = isFoot * downMask;
        const lineaAnchor = isTorso * frontMask * gauss(ay, 0, 0.010) * smoothstep(0.53, 0.57, zn) * smoothstep(0.70, 0.67, zn);
        const glutFoldAnchor = (1 - isArm) * backMask * gauss(zn, 0.464, 0.010);

        const slideMob = clamp(
            0.22 + 0.68 * Math.max(scapSlide, patSlide, olecSlide, crestSlide)
            - 0.20 * Math.max(palmAnchor, soleAnchor, lineaAnchor, glutFoldAnchor),
            0.04,
            0.95
        );
        skinSlideMobility[wi] = slideMob;

        // Dermis + epidermis thickness (mm)
        const baseSkinMm = 1.6
            + 2.1 * (isTorso * backMask)
            + 1.8 * Math.max(palmAnchor, soleAnchor)
            - 0.75 * (isHead * frontMask * gauss(zn, 0.925, 0.025))
            - 0.45 * bestBoneW;
        skinThicknessMm[wi] = clamp(baseSkinMm * (1.0 - 0.18 * ageNorm), 0.65, 4.2);

        // =====================================================================
        // LAYER 6: COMPLIANT CONTACT PADS (glutes, posterior thighs, soles, palms, scapular wall)
        // =====================================================================
        const padGlute   = (1 - isArm) * backMask * gauss(ay, 0.048, 0.040) * gauss(zn, 0.492, 0.045);
        const padPThigh  = isThigh * backMask * gauss(zn, 0.390, 0.068);
        const padSole    = (isFoot > 0 ? isFoot : isLeg * smoothstep(0.055, 0.025, zn)) * downMask;
        const padPalm    = isHand * smoothstep(-0.15, 0.55, nx);
        const padScapWall = isTorso * backMask * gauss(ay, 0.062, 0.034) * gauss(zn, 0.750, 0.048);
        const padDeltWall = smoothstep(0.085, 0.115, ay) * latMask * gauss(zn, 0.785, 0.036);
        const rawContactPad = clamp(Math.max(padGlute, padPThigh, padSole, padPalm, 0.75 * padScapWall, 0.70 * padDeltWall), 0, 1);

        // =====================================================================
        // NORMALIZE ALL 6 CONSTITUTIVE LAYERS TO EXACT SUM = 1.0
        // =====================================================================
        // Bone landmarks strictly dominate at palpable bony peaks (ensuring bone > 0.6 & near-zero compliance!)
        const bonePeak = clamp(bestBoneW, 0, 1);
        const boneSuppress = 1.0 - 0.88 * smoothstep(0.45, 0.85, bonePeak);

        const rawBone = bonePeak * 3.8;
        const rawTend = clamp(bestTendW, 0, 1) * 1.9 * boneSuppress;

        let rawMusc = 0;
        let restMuscThick = 0;
        if (bestMuscId >= 0 && bestMuscW > 0.02) {
            const comp = MUSCLE_COMPARTMENTS[bestMuscId];
            const pcsaScale = musclePcsa[comp.pcsaKey] * (1.0 + 0.5 * asym * (-sideSign)); // note: sideSign +1=left, -1=right; asym + = right dominant
            rawMusc = clamp(bestMuscW, 0, 1) * (0.95 + 0.55 * pcsaScale) * boneSuppress;
            restMuscThick = comp.restMm * pcsaScale * stScale * clamp(bestMuscW, 0, 1);
            muscleGroupId[wi] = bestMuscId;
            muscleSide[wi] = sideSign; // +1 = left, -1 = right
            muscleBellyWeight[wi] = clamp(bestMuscW, 0, 1) * boneSuppress;
            muscleRestThicknessMm[wi] = restMuscThick;

            const fUnit = projectTangentUnit(fvx, fvy, fvz, nx, ny, nz);
            fiberDir[3 * wi]     = fUnit[0];
            fiberDir[3 * wi + 1] = fUnit[1];
            fiberDir[3 * wi + 2] = fUnit[2];
        } else {
            // Default longitudinal tangent for non-muscle vertices
            const fUnit = projectTangentUnit(0, 0, 1, nx, ny, nz);
            fiberDir[3 * wi]     = fUnit[0];
            fiberDir[3 * wi + 1] = fUnit[1];
            fiberDir[3 * wi + 2] = fUnit[2];
        }

        const rawAdip = clamp(rawFatMm / 16.0, 0, 2.6) * boneSuppress;
        const rawFascia = (0.28 + 0.35 * slideMob) * (1.0 - 0.55 * smoothstep(0.55, 0.90, bonePeak));
        const rawPad = rawContactPad * 0.90 * boneSuppress;

        const sum6 = rawBone + rawTend + rawMusc + rawAdip + rawFascia + rawPad;
        const invSum6 = sum6 > 1e-8 ? 1.0 / sum6 : 1.0;

        const wBone   = rawBone * invSum6;
        const wTend   = rawTend * invSum6;
        const wMusc   = rawMusc * invSum6;
        const wAdip   = rawAdip * invSum6;
        const wFascia = rawFascia * invSum6;
        const wPad    = rawPad * invSum6;

        layerBone[wi]       = wBone;
        layerTendon[wi]     = wTend;
        layerMuscle[wi]     = wMusc;
        layerAdipose[wi]    = wAdip;
        layerFasciaSkin[wi] = wFascia;
        layerContactPad[wi] = wPad;

        if (bonePeak > 0.35) boneLandmarkId[wi] = bestBoneId;
        if (bestTendW > 0.12) {
            tendonId[wi] = bestTendId;
            tendonWeight[wi] = clamp(bestTendW, 0, 1);
            tendonSide[wi] = sideSign;
        }
        if (paraW > 0.08) {
            paratenonWeight[wi] = clamp(paraW, 0, 1);
            if (tendonId[wi] < 0) {
                tendonId[wi] = bestTendId;
                tendonSide[wi] = sideSign;
            }
        }

        // Per-vertex compliance (zero over palpable bone, low over tendon, high over adipose & contact pads)
        const localAdipComp = baseAdiposeComp * (0.65 + 0.35 * clamp(rawFatMm / 18.0, 0, 1));
        adiposeCompliance[wi] = localAdipComp;
        const boneBlock = Math.pow(clamp(1.0 - wBone * 1.45, 0, 1), 2.0);
        compliance[wi] = clamp(
            boneBlock * (0.04 * wTend + 0.42 * wMusc + 0.95 * localAdipComp * wAdip + 0.32 * wFascia + 0.92 * wPad + 0.35 * rawContactPad),
            0.0,
            1.0
        );

        // =====================================================================
        // PARAMETRIC STATIC REST-SHAPE OFFSET (consequence of spec!)
        // =====================================================================
        // Relative to NHANES median (musclePcsa=1.0, adiposeDepots~0.30)
        let muscDeltaMm = 0;
        if (bestMuscId >= 0) {
            const comp = MUSCLE_COMPARTMENTS[bestMuscId];
            const pcsaScale = musclePcsa[comp.pcsaKey] * (1.0 + 0.5 * asym * (-sideSign));
            muscDeltaMm = (pcsaScale - 1.0) * comp.restMm * 0.42 * clamp(bestMuscW, 0, 1) * boneSuppress;
        }
        const fatDeltaMm = (
            dVisceral * (adiposeDepots.visceral - 0.30) * 18.0
            + dSubcutAb * (adiposeDepots.subcutAbdomen - 0.32) * 17.0
            + dFlanks   * (adiposeDepots.flanks - 0.30) * 14.0
            + dGluteo   * (adiposeDepots.gluteofemoral - 0.35) * 18.5
            + dUpBack   * (adiposeDepots.upperBack - 0.25) * 10.0
            + dBreast   * (adiposeDepots.breast - 0.25) * 20.0
            + dLimbs    * (adiposeDepots.limbs - 0.28) * 9.5
        ) * boneClear;
        parametricOffsetMm[wi] = (muscDeltaMm + fatDeltaMm) * stScale;

        // =====================================================================
        // PER-VERTEX OPTICAL TISSUE CHANNELS [sssThickness, roughnessBias, vascularity, melaninVar]
        // =====================================================================
        const isEar  = isHead * latMask * gauss(zn, 0.924, 0.015);
        const isNose = isHead * frontMask * gauss(ay, 0.0, 0.010) * gauss(zn, 0.922, 0.013);
        const isCheek = isHead * frontMask * gauss(ay, 0.028, 0.019) * gauss(zn, 0.916, 0.017);
        const isElbow = isArm * gauss(zn, 0.628, 0.020);
        const isKnee  = isLeg * gauss(zn, 0.285, 0.022);

        // [0] sssThickness: thin over bone/ears/nose/knuckles, deep over muscle/adipose
        const sss = clamp(
            0.30 + 0.32 * wMusc + 0.45 * wAdip + 0.14 * wPad
            - 0.34 * wBone - 0.18 * isEar - 0.14 * isNose + 0.08 * meanAdipose,
            0.06,
            1.0
        );

        // [1] roughnessBias: rougher on palms/soles/elbows/knees, subtler specular sheen over taut bony skin
        const rough = clamp(
            0.44 + 0.26 * Math.max(palmAnchor, soleAnchor)
            + 0.16 * Math.max(isElbow, isKnee)
            - 0.10 * wBone - 0.06 * isNose
            + 0.06 * ageNorm,
            0.18,
            0.88
        );

        // [2] vascularity: warm hemoglobin on cheeks/ears/nose/knuckles/patellae/palms/feet vs cool anterior shin
        const isShinCool = isShin * frontMask * gauss(zn, 0.165, 0.055);
        const isInnerForearm = (fArmW >= 0 ? fArmW : isArm * smoothstep(0.62, 0.56, zn)) * frontMask;
        const vasc = clamp(
            0.24
            + 0.38 * isCheek + 0.42 * isEar + 0.32 * isNose
            + 0.24 * (bestBoneId === 14 ? bonePeak : 0) // knuckles
            + 0.22 * (bestBoneId === 9 ? bonePeak : 0)  // patella
            + 0.24 * Math.max(palmAnchor, isFoot * 0.85)
            - 0.12 * isShinCool - 0.10 * isInnerForearm,
            0.04,
            1.0
        );

        // [3] melaninVar: subtle regional pigmentation & anatomical crease tone (never flat uniform wax)
        const sunExposed = clamp(0.55 * Math.max(0, nz) + 0.25 * (isArm * latMask) + 0.20 * (isHead * frontMask), 0, 1);
        const creaseTone = Math.max(glutFoldAnchor, isKnee * backMask, isElbow * frontMask, isTorso * gauss(zn, 0.752, 0.015) * gauss(ay, 0.090, 0.018));
        const mel = clamp(0.08 * sunExposed - 0.12 * creaseTone - 0.05 * Math.max(palmAnchor, soleAnchor) + 0.03 * Math.sin(zn * 19.0 + ay * 37.0), -0.25, 0.25);

        const o4 = wi * 4;
        opticalChannels[o4 + 0] = sss;
        opticalChannels[o4 + 1] = rough;
        opticalChannels[o4 + 2] = vasc;
        opticalChannels[o4 + 3] = mel;
    }

    return {
        weld,
        weldedCount,
        nVerts,
        bodyHeightMm: H,
        minZMm: minZ,
        torsoCenterMm: [torsoCx, torsoCy],
        torsoDepthMm: torsoDepth,
        legCenterYNorm: legCenterY,
        armCenterYNorm: armCenterY,
        roles,
        spec,
        localPos,
        localNrm,
        normCoords,
        regionTag,
        layers: {
            bone: layerBone,
            tendon: layerTendon,
            muscle: layerMuscle,
            adipose: layerAdipose,
            fasciaSkin: layerFasciaSkin,
            contactPad: layerContactPad,
        },
        boneLandmarkId,
        tendonId,
        tendonWeight,
        paratenonWeight,
        tendonSide,
        muscleGroupId,
        muscleSide,
        muscleBellyWeight,
        muscleRestThicknessMm,
        fiberDir,
        adiposeDepotWeights,
        adiposeThicknessMm,
        adiposeCompliance,
        oscillatorDepotId,
        oscillatorWeight,
        skinSlideMobility,
        skinThicknessMm,
        compliance,
        parametricOffsetMm,
        opticalChannels,
    };
}

/**
 * Apply the parametric static rest-shape offset derived from `spec` onto a mesh
 * (watertight across welded vertices, zero UV-seam cracking).
 */
export function applyParametricAnatomyToMesh(positionsMm, tissueMap, outPosMm = null) {
    const out = outPosMm ?? new Float32Array(positionsMm.length);
    const { weld, localNrm, parametricOffsetMm } = tissueMap;
    const { nVerts, v2w } = weld;
    for (let i = 0; i < nVerts; i++) {
        const wi = v2w[i];
        const d = parametricOffsetMm[wi];
        const o3 = 3 * i;
        const w3 = 3 * wi;
        out[o3]     = positionsMm[o3]     + localNrm[w3]     * d;
        out[o3 + 1] = positionsMm[o3 + 1] + localNrm[w3 + 1] * d;
        out[o3 + 2] = positionsMm[o3 + 2] + localNrm[w3 + 2] * d;
    }
    return out;
}

// ============================================================================
// 3. Dynamic 6-Layer Soft-Tissue & Contact Mechanics Solver
// ============================================================================

/** Extract standardized bilateral pose angles from either `human-anatomy.js` or `MASS_SKELETAL_DOFS` poseState. */
function parsePoseState(poseState = {}) {
    const p = poseState && typeof poseState === 'object' ? poseState : {};
    const pick = (...keys) => {
        for (const k of keys) {
            if (finite(p[k])) return p[k];
        }
        return 0;
    };

    const shoulderElevL   = pick('shoulderElevL', 'shoulder_l', 'shoulderElev');
    const shoulderElevR   = pick('shoulderElevR', 'shoulder_r', 'shoulderElev');
    const shoulderAbductL = pick('shoulderAbductL', 'shoulder_l_abduct', 'shoulderAbduct');
    const shoulderAbductR = pick('shoulderAbductR', 'shoulder_r_abduct', 'shoulderAbduct');
    const shoulderProtractL = pick('shoulderProtractL', 'shoulderProtract');
    const shoulderProtractR = pick('shoulderProtractR', 'shoulderProtract');
    const elbowFlexL      = pick('elbowFlexL', 'elbow_l', 'elbowFlex');
    const elbowFlexR      = pick('elbowFlexR', 'elbow_r', 'elbowFlex');
    const wristDorsiL     = pick('wristDorsiL', 'wristDorsi') || Math.max(0, -pick('wrist_l'));
    const wristDorsiR     = pick('wristDorsiR', 'wristDorsi') || Math.max(0, -pick('wrist_r'));
    const spineFlex       = pick('spineFlex', 'spine_lower') + 0.5 * pick('spine_upper');
    const spineTwist      = pick('spineTwist', 'spine_upper_twist') + 0.5 * pick('spine_lower_twist');
    const spineLatBend    = pick('spineLatBend', 'spine_lower_lean') + 0.5 * pick('spine_upper_lean');
    const neckTurn        = pick('neckTurn', 'neck_turn');
    const neckNod         = pick('neckNod', 'neck_nod');
    const pelvisTilt      = pick('pelvisTilt');
    const pelvisObliquity = pick('pelvisObliquity');
    const hipFlexL        = pick('hipFlexL', 'hip_l', 'hipFlex');
    const hipFlexR        = pick('hipFlexR', 'hip_r', 'hipFlex');
    const hipAbductL      = pick('hipAbductL', 'hip_l_abduct', 'hipAbduct');
    const hipAbductR      = pick('hipAbductR', 'hip_r_abduct', 'hipAbduct');
    const kneeFlexL       = pick('kneeFlexL', 'knee_l', 'kneeFlex');
    const kneeFlexR       = pick('kneeFlexR', 'knee_r', 'kneeFlex');
    const ankleDorsiL     = pick('ankleDorsiL', 'ankle_l', 'ankleDorsi');
    const ankleDorsiR     = pick('ankleDorsiR', 'ankle_r', 'ankleDorsi');
    const toeExtL         = pick('toeExtL', 'toeExt');
    const toeExtR         = pick('toeExtR', 'toeExt');
    const rootQuat        = qNorm(p.rootQuat ?? p.bodyQuat ?? [0, 0, 0, 1]);

    return {
        shoulderElevL, shoulderElevR,
        shoulderAbductL, shoulderAbductR,
        shoulderProtractL, shoulderProtractR,
        elbowFlexL, elbowFlexR,
        wristDorsiL, wristDorsiR,
        spineFlex, spineTwist, spineLatBend,
        neckTurn, neckNod,
        pelvisTilt, pelvisObliquity,
        hipFlexL, hipFlexR,
        hipAbductL, hipAbductR,
        kneeFlexL, kneeFlexR,
        ankleDorsiL, ankleDorsiR,
        toeExtL, toeExtR,
        rootQuat,
    };
}

/** Populate a 25-DOF vector for `computeMuscleJacobianAndForces` from parsed poseState. */
function poseToMassDofs(pa, outDof) {
    outDof.fill(0);
    outDof[MASS_DOF_INDEX.neck_turn]         = pa.neckTurn;
    outDof[MASS_DOF_INDEX.neck_nod]          = pa.neckNod;
    outDof[MASS_DOF_INDEX.spine_upper]       = pa.spineFlex * 0.45;
    outDof[MASS_DOF_INDEX.spine_upper_lean]  = pa.spineLatBend * 0.45;
    outDof[MASS_DOF_INDEX.spine_upper_twist] = pa.spineTwist * 0.65;
    outDof[MASS_DOF_INDEX.spine_lower]       = pa.spineFlex * 0.55;
    outDof[MASS_DOF_INDEX.spine_lower_lean]  = pa.spineLatBend * 0.55;
    outDof[MASS_DOF_INDEX.spine_lower_twist] = pa.spineTwist * 0.35;
    outDof[MASS_DOF_INDEX.shoulder_l]        = pa.shoulderElevL;
    outDof[MASS_DOF_INDEX.shoulder_l_abduct] = pa.shoulderAbductL;
    outDof[MASS_DOF_INDEX.elbow_l]           = pa.elbowFlexL;
    outDof[MASS_DOF_INDEX.wrist_l]           = -pa.wristDorsiL;
    outDof[MASS_DOF_INDEX.shoulder_r]        = pa.shoulderElevR;
    outDof[MASS_DOF_INDEX.shoulder_r_abduct] = pa.shoulderAbductR;
    outDof[MASS_DOF_INDEX.elbow_r]           = pa.elbowFlexR;
    outDof[MASS_DOF_INDEX.wrist_r]           = -pa.wristDorsiR;
    outDof[MASS_DOF_INDEX.hip_l]             = pa.hipFlexL;
    outDof[MASS_DOF_INDEX.hip_l_abduct]      = pa.hipAbductL;
    outDof[MASS_DOF_INDEX.knee_l]            = pa.kneeFlexL;
    outDof[MASS_DOF_INDEX.ankle_l]           = pa.ankleDorsiL;
    outDof[MASS_DOF_INDEX.hip_r]             = pa.hipFlexR;
    outDof[MASS_DOF_INDEX.hip_r_abduct]      = pa.hipAbductR;
    outDof[MASS_DOF_INDEX.knee_r]            = pa.kneeFlexR;
    outDof[MASS_DOF_INDEX.ankle_r]           = pa.ankleDorsiR;
    return outDof;
}

/**
 * Exact closed-form analytical 1D damped harmonic oscillator step over `dt`:
 *   x'' + 2*zeta*wn*x' + wn^2*(x - xEq) = 0
 * Unconditionally stable for any dt and strictly energy-non-increasing during free decay!
 */
function stepDampedOscillator1D(x, v, xEq, wn, zeta, dt) {
    const dx0 = x - xEq;
    if (dt <= 0) return [x, v];

    if (zeta < 0.9999) {
        const wd = wn * Math.sqrt(1.0 - zeta * zeta);
        const env = Math.exp(-zeta * wn * dt);
        const c = Math.cos(wd * dt);
        const s = Math.sin(wd * dt);
        const A = dx0;
        const B = (v + zeta * wn * dx0) / wd;
        const dx1 = env * (A * c + B * s);
        const v1 = env * ((B * wd - A * zeta * wn) * c - (A * wd + B * zeta * wn) * s);
        return [xEq + dx1, v1];
    } else if (zeta > 1.0001) {
        const sq = Math.sqrt(zeta * zeta - 1.0);
        const r1 = -wn * (zeta - sq);
        const r2 = -wn * (zeta + sq);
        const c1 = (v - r2 * dx0) / (r1 - r2);
        const c2 = dx0 - c1;
        const e1 = Math.exp(r1 * dt);
        const e2 = Math.exp(r2 * dt);
        return [xEq + c1 * e1 + c2 * e2, c1 * r1 * e1 + c2 * r2 * e2];
    } else {
        const env = Math.exp(-wn * dt);
        const A = dx0;
        const B = v + wn * dx0;
        const dx1 = env * (A + B * dt);
        const v1 = env * (B - wn * (A + B * dt));
        return [xEq + dx1, v1];
    }
}

/**
 * Stateful, deterministic, O(N_welded) 6-Layer Biomechanical Soft-Tissue &
 * Contact-Deformation Solver.
 */
export class SoftTissueBodySolver {
    /**
     * @param {object} tissueMap Output of `buildSixLayerTissueMap`
     * @param {object} [spec] Optional `ParametricAnatomySpec` (defaults to `tissueMap.spec`)
     * @param {object} [options] `{ includeStaticGravitySag?: boolean }`
     */
    constructor(tissueMap, spec = null, options = {}) {
        if (!tissueMap || !tissueMap.layers || !tissueMap.weldedCount) {
            throw new Error('SoftTissueBodySolver: requires a valid tissueMap from buildSixLayerTissueMap');
        }
        this.tissueMap = tissueMap;
        this.spec = createParametricAnatomySpec(spec ?? tissueMap.spec);
        this.includeStaticGravitySag = options.includeStaticGravitySag !== false;

        const N = tissueMap.weldedCount;
        this.weldedCount = N;

        // Preallocated per-welded-vertex output buffers (zero GC per frame!)
        this.dispLocalMm           = new Float32Array(N * 3);
        this.muscleRadialMm        = new Float32Array(N);
        this.tendonRidgeMm         = new Float32Array(N);
        this.contactIndentMm       = new Float32Array(N);
        this.contactPressureKpa    = new Float32Array(N);
        this.erythemaField         = new Float32Array(N);
        this.compressionStrain     = new Float32Array(N);
        this.skinSlideLocalMm      = new Float32Array(N * 3);
        this.dynamicOpticalChannels = new Float32Array(tissueMap.opticalChannels);

        // Live 74-muscle buffers
        this.liveActivations  = new Float64Array(MASS_MUSCLE_COUNT);
        this.liveFiberLengths = new Float64Array(MASS_MUSCLE_COUNT).fill(1.0);
        this._dofBuf          = new Float64Array(MASS_DOF_COUNT);

        // Preallocated compact per-frame compartment & tendon scratch arrays
        this._compRadialScale = new Float32Array(MUSCLE_COMPARTMENTS.length * 2); // [c*2 + 0(L)/1(R)]
        this._compAxialStrain = new Float32Array(MUSCLE_COMPARTMENTS.length * 2);
        this._tendonTension   = new Float32Array(TENDON_NAMES.length * 2);        // [t*2 + 0(L)/1(R)]
        this._oscDispMm       = new Float32Array(OSCILLATOR_DEPOTS.length * 3);

        // Contact support is bounded in bind space. Binning the original
        // patches along z avoids testing every foot contact on the head.
        // A single band is the exhaustive reference for regression tests.
        this._contactBands = Array.from({length: options.contactBinning===false ? 1 : 32},()=>[]);
        this._contactBand = new Uint8Array(N);
        const invHeight = this._contactBands.length / tissueMap.bodyHeightMm;
        for(let wi=0;wi<N;wi++){
            const z = (tissueMap.localPos[3*wi+2]-tissueMap.minZMm)*invHeight;
            this._contactBand[wi] = clamp(Math.floor(z),0,this._contactBands.length-1);
        }
        this._patchBuffer = null;

        // Initialize 11 3D damped harmonic oscillators from `spec`
        const { adiposeDepots, tissue } = this.spec;
        const ageNorm = clamp((tissue.ageYears - 20) / 70, 0, 1);
        const stiffMod = clamp(0.76 + 0.45 * tissue.skinElasticity - 0.18 * tissue.adiposeCompliance, 0.55, 1.35);

        this.oscParams = OSCILLATOR_DEPOTS.map((d) => {
            const depotAmt = adiposeDepots[d.adiposeKey] ?? 0.30;
            const massKg = Math.max(0.12, d.baseMassKg * (0.25 + depotAmt / 0.35));
            // Larger/softer depots oscillate at slightly lower natural frequency (3.0..7.5 Hz physiological range)
            const freqHz = clamp(d.baseFreqHz * Math.sqrt(stiffMod) / Math.pow(0.80 + 0.32 * depotAmt, 0.30), 3.0, 7.5);
            const wn = 2.0 * PI * freqHz;
            const zeta = clamp(d.baseZeta * (1.02 - 0.16 * tissue.adiposeCompliance + 0.08 * ageNorm), 0.16, 0.58);
            const k = massKg * wn * wn;
            const c = 2.0 * zeta * Math.sqrt(k * massKg);
            const maxDispM = d.maxDispM * (0.65 + 0.55 * clamp(depotAmt, 0, 1.5)) * (0.80 + 0.35 * tissue.adiposeCompliance);
            return { id: d.id, name: d.name, massKg, wn, zeta, k, c, maxDispM };
        });

        // Oscillator state vectors (body-local meters & m/s)
        // Initialized at upright standing gravity equilibrium so t=0 has zero spurious startup bounce!
        this.oscU = new Float64Array(OSCILLATOR_DEPOTS.length * 3);
        this.oscV = new Float64Array(OSCILLATOR_DEPOTS.length * 3);
        this.oscRestEqZ = new Float64Array(OSCILLATOR_DEPOTS.length);
        for (let d = 0; d < OSCILLATOR_DEPOTS.length; d++) {
            const p = this.oscParams[d];
            const eqZ = clamp(-GRAVITY_STD / (p.wn * p.wn), -p.maxDispM, p.maxDispM);
            this.oscRestEqZ[d] = eqZ;
            this.oscU[3 * d + 2] = eqZ;
        }

        this.timeSec = 0;
        this.stepCount = 0;
        this.oscillatorEnergyJ = 0;
        this.lastActiveSelfContacts = [];
    }

    /** Derive realistic baseline muscle activations from pose when live `muscleState.activations` is omitted. */
    _derivePoseActivations(pa, lNorm, outAct) {
        outAct.fill(0.03); // baseline postural tone
        const setBase = (base, valL, valR = valL) => {
            const iL = MASS_MUSCLE_INDEX[`${base}_l`];
            const iR = MASS_MUSCLE_INDEX[`${base}_r`];
            if (iL !== undefined) outAct[iL] = clamp(Math.max(outAct[iL], valL), 0, 1);
            if (iR !== undefined) outAct[iR] = clamp(Math.max(outAct[iR], valR), 0, 1);
        };

        // Shoulder elevation recruits deltoids, upper trap, serratus
        const shL = smoothstep(0.15, 1.8, Math.max(pa.shoulderElevL, pa.shoulderAbductL));
        const shR = smoothstep(0.15, 1.8, Math.max(pa.shoulderElevR, pa.shoulderAbductR));
        setBase('deltoid_ant', 0.65 * shL, 0.65 * shR);
        setBase('deltoid_mid', 0.72 * shL, 0.72 * shR);
        setBase('trapezius_upper', 0.50 * shL, 0.50 * shR);
        setBase('serratus_anterior', 0.55 * shL, 0.55 * shR);

        // Elbow flexion recruits biceps/brachialis
        setBase('biceps_brachii', 0.75 * smoothstep(0.20, 1.65, pa.elbowFlexL), 0.75 * smoothstep(0.20, 1.65, pa.elbowFlexR));
        setBase('brachialis',     0.68 * smoothstep(0.20, 1.65, pa.elbowFlexL), 0.68 * smoothstep(0.20, 1.65, pa.elbowFlexR));

        // Squat / knee & hip flexion recruits quadriceps & glutes
        const sqL = Math.max(smoothstep(0.25, 1.8, pa.kneeFlexL), smoothstep(0.25, 1.5, pa.hipFlexL));
        const sqR = Math.max(smoothstep(0.25, 1.8, pa.kneeFlexR), smoothstep(0.25, 1.5, pa.hipFlexR));
        setBase('rectus_femoris',   0.72 * sqL, 0.72 * sqR);
        setBase('vastus_lateralis', 0.78 * sqL, 0.78 * sqR);
        setBase('vastus_medialis',  0.76 * sqL, 0.76 * sqR);
        setBase('gluteus_maximus',  0.60 * sqL, 0.60 * sqR);

        // Ankle dorsiflexion recruits tibialis anterior; plantarflexion/toe-off recruits calves
        setBase('tibialis_anterior', 0.70 * smoothstep(0.05, 0.45, pa.ankleDorsiL), 0.70 * smoothstep(0.05, 0.45, pa.ankleDorsiR));
        const calfL = Math.max(smoothstep(0.05, 0.45, -pa.ankleDorsiL), smoothstep(0.10, 0.55, pa.toeExtL));
        const calfR = Math.max(smoothstep(0.05, 0.45, -pa.ankleDorsiR), smoothstep(0.10, 0.55, pa.toeExtR));
        setBase('gastrocnemius', 0.72 * calfL, 0.72 * calfR);
        setBase('soleus',        0.75 * calfL, 0.75 * calfR);

        // Spine flexion/extension & lateral bend
        const er = 0.55 * smoothstep(0.10, 0.65, pa.spineFlex);
        setBase('erector_spinae', er, er);
        setBase('rectus_abdominis', 0.45 * smoothstep(0.10, 0.50, -pa.spineFlex));
        setBase('external_oblique',
            0.55 * smoothstep(0.05, 0.35, -pa.spineLatBend),
            0.55 * smoothstep(0.05, 0.35,  pa.spineLatBend)
        );

        // Stretched muscles drop active tone slightly unless explicitly activated
        for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
            if (lNorm[i] > 1.15) outAct[i] *= 0.65;
        }
    }

    /** Populate live 74-muscle activations & normalized fiber lengths `lTilde` from input or pose. */
    _resolveMuscleState(pa, muscleState) {
        poseToMassDofs(pa, this._dofBuf);
        const kinState = computeMuscleJacobianAndForces(this._dofBuf);

        // Fiber lengths lTilde
        const lIn = muscleState?.lTilde ?? muscleState?.lNorm ?? muscleState?.muscleState?.lNorm ?? null;
        if (lIn && (ArrayBuffer.isView(lIn) || Array.isArray(lIn)) && lIn.length >= MASS_MUSCLE_COUNT) {
            for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
                this.liveFiberLengths[i] = finite(lIn[i]) ? lIn[i] : kinState.lNorm[i];
            }
        } else if (lIn && typeof lIn === 'object') {
            for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
                const m = OPENSIM_MUSCULOTENDON_ATLAS[i];
                const v = finite(lIn[m.name]) ? lIn[m.name] : finite(lIn[m.base]) ? lIn[m.base] : kinState.lNorm[i];
                this.liveFiberLengths[i] = v;
            }
        } else {
            this.liveFiberLengths.set(kinState.lNorm);
        }

        // Activations a[0..73]
        const aIn = muscleState?.activations ?? muscleState?.a ?? null;
        if (aIn && (ArrayBuffer.isView(aIn) || Array.isArray(aIn)) && aIn.length >= MASS_MUSCLE_COUNT) {
            for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
                this.liveActivations[i] = clamp(finite(aIn[i]) ? aIn[i] : 0, 0, 1);
            }
        } else if (aIn && typeof aIn === 'object') {
            this.liveActivations.fill(0);
            for (let i = 0; i < MASS_MUSCLE_COUNT; i++) {
                const m = OPENSIM_MUSCULOTENDON_ATLAS[i];
                const v = finite(aIn[m.name]) ? aIn[m.name] : finite(aIn[m.base]) ? aIn[m.base] : finite(aIn[m.region]) ? aIn[m.region] : 0;
                this.liveActivations[i] = clamp(v, 0, 1);
            }
        } else {
            this._derivePoseActivations(pa, this.liveFiberLengths, this.liveActivations);
        }
    }

    /**
     * Advance all 6 coupled mechanical soft-tissue deformation fields by `dt` seconds.
     *
     * @param {object} [params] `{
     *   dt?, poseState?, muscleState?, contactWrenches?,
     *   gravityWorld?, rootLinAccelWorld?, rootAngVelWorld?, rootPosWorldMm?
     * }`
     */
    solveStep({
        dt = 1 / 60,
        poseState = {},
        muscleState = null,
        contactWrenches = [],
        respiration = null,
        gravityWorld = [0, 0, -GRAVITY_STD],
        rootLinAccelWorld = [0, 0, 0],
        rootAngVelWorld = [0, 0, 0],
        rootPosWorldMm = [0, 0, 0],
    } = {}) {
        const h = Math.max(0, finite(dt) ? dt : 1 / 60);
        const pa = parsePoseState(poseState);
        const qInv = qConj(pa.rootQuat);

        // =====================================================================
        // 1. RESOLVE LIVE 74-MUSCLE STATE & COMPARTMENT VOLUME-PRESERVING SCALE
        // =====================================================================
        this._resolveMuscleState(pa, muscleState);

        const compRadial = this._compRadialScale;
        const compAxial  = this._compAxialStrain;
        const liveA = this.liveActivations;
        const liveL = this.liveFiberLengths;

        for (let c = 0; c < MUSCLE_COMPARTMENTS.length; c++) {
            const lk = COMPARTMENT_ATLAS_LOOKUP[c];
            for (let sIdx = 0; sIdx < 2; sIdx++) {
                const indices = sIdx === 0 ? lk.left : lk.right;
                let wSum = 0, aSum = 0, lSum = 0;
                for (let k = 0; k < indices.length; k++) {
                    const mi = indices[k];
                    const fW = OPENSIM_MUSCULOTENDON_ATLAS[mi].fMaxN;
                    wSum += fW;
                    aSum += fW * liveA[mi];
                    lSum += fW * liveL[mi];
                }
                const aMean = wSum > 0 ? aSum / wSum : 0;
                const lMean = wSum > 0 ? lSum / wSum : 1.0;
                const lClamped = clamp(lMean, 0.72, 1.38);
                // Volume-preserving anisotropic radial scale:
                // lambda_perp = sqrt(1 / clamp(lTilde, 0.72, 1.38)) - 1 + 0.14 * a_m
                compRadial[c * 2 + sIdx] = Math.sqrt(1.0 / lClamped) - 1.0 + 0.14 * aMean;
                compAxial[c * 2 + sIdx]  = lClamped - 1.0;
            }
        }

        // =====================================================================
        // 2. PASSIVE & ACTIVE TENDON TENSION (8 bilateral tendon structures)
        // =====================================================================
        const tendT = this._tendonTension;
        const getAct = (base, side) => {
            const idx = MASS_MUSCLE_INDEX[`${base}_${side}`];
            return idx !== undefined ? liveA[idx] : 0;
        };
        const getL = (base, side) => {
            const idx = MASS_MUSCLE_INDEX[`${base}_${side}`];
            return idx !== undefined ? liveL[idx] : 1.0;
        };

        for (let sIdx = 0; sIdx < 2; sIdx++) {
            const s = sIdx === 0 ? 'l' : 'r';
            const ankleD = sIdx === 0 ? pa.ankleDorsiL : pa.ankleDorsiR;
            const toeE   = sIdx === 0 ? pa.toeExtL     : pa.toeExtR;
            const kneeF  = sIdx === 0 ? pa.kneeFlexL   : pa.kneeFlexR;
            const hipF   = sIdx === 0 ? pa.hipFlexL    : pa.hipFlexR;
            const elbowF = sIdx === 0 ? pa.elbowFlexL  : pa.elbowFlexR;
            const wristD = sIdx === 0 ? pa.wristDorsiL : pa.wristDorsiR;

            const aGast = getAct('gastrocnemius', s);
            const aSol  = getAct('soleus', s);
            const aQuad = Math.max(getAct('rectus_femoris', s), getAct('vastus_lateralis', s), getAct('vastus_medialis', s));
            const aHam  = Math.max(getAct('biceps_femoris_lh', s), getAct('semitendinosus', s));
            const aBic  = getAct('biceps_brachii', s);
            const aWExt = getAct('wrist_extensors', s);
            const aTib  = getAct('tibialis_anterior', s);
            const aScm  = getAct('sternocleidomastoid', s);

            // 0: achilles (ankle dorsiflexion stretch OR plantarflexor toe-off load)
            const achStretch = clamp(Math.max(0, ankleD) / 0.42, 0, 1.0);
            const achToeOff  = clamp(Math.max(aGast, aSol) * 0.85 + Math.max(0, toeE) / 0.55 * 0.65 + Math.max(0, -ankleD) / 0.45 * 0.55, 0, 1.15);
            tendT[0 * 2 + sIdx] = clamp(Math.max(achStretch, achToeOff, 0.55 * achStretch + 0.65 * achToeOff), 0, 1.15);

            // 1: patellar & 2: quad_tendon
            const quadLoad = clamp(0.60 * clamp(kneeF / 1.8, 0, 1) + 0.70 * aQuad, 0, 1.1);
            tendT[1 * 2 + sIdx] = quadLoad;
            tendT[2 * 2 + sIdx] = clamp(quadLoad * 0.90, 0, 1.1);

            // 3: hamstring_tendons
            const hamStretch = clamp((hipF - 0.55 * kneeF) / 1.2, 0, 1);
            tendT[3 * 2 + sIdx] = clamp(0.65 * hamStretch + 0.70 * aHam, 0, 1.1);

            // 4: biceps_tendon
            const bicStretch = clamp(Math.max(0, getL('biceps_brachii', s) - 1.02) / 0.25, 0, 1);
            tendT[4 * 2 + sIdx] = clamp(0.75 * aBic + 0.40 * clamp(elbowF / 1.5, 0, 1) * Math.max(0.25, aBic) + 0.45 * bicStretch, 0, 1.1);

            // 5: hand_extensors
            tendT[5 * 2 + sIdx] = clamp(0.75 * clamp(wristD / 0.65, 0, 1) + 0.65 * aWExt, 0, 1.1);

            // 6: foot_extensors
            tendT[6 * 2 + sIdx] = clamp(0.65 * clamp(Math.max(0, ankleD) / 0.45, 0, 1) + 0.65 * clamp(toeE / 0.55, 0, 1) + 0.55 * aTib, 0, 1.1);

            // 7: scm_tendon (contralateral neck turn + flexion + SCM activation)
            const contraTurn = sIdx === 0 ? Math.max(0, -pa.neckTurn) : Math.max(0, pa.neckTurn);
            tendT[7 * 2 + sIdx] = clamp(0.65 * clamp(contraTurn / 0.85, 0, 1) + 0.40 * clamp(pa.neckNod / 0.5, 0, 1) + 0.65 * aScm, 0, 1.1);
        }

        // =====================================================================
        // 3. GRAVITATIONAL SHIFT & SECOND-ORDER INERTIAL TISSUE OSCILLATORS
        // =====================================================================
        const gLocal = qRotVec(qInv, gravityWorld[0], gravityWorld[1], gravityWorld[2]);
        const aLocal = qRotVec(qInv, rootLinAccelWorld[0], rootLinAccelWorld[1], rootLinAccelWorld[2]);
        const wLocal = qRotVec(qInv, rootAngVelWorld[0], rootAngVelWorld[1], rootAngVelWorld[2]);
        const w2 = wLocal[0] * wLocal[0] + wLocal[1] * wLocal[1] + wLocal[2] * wLocal[2];

        const fxBase = gLocal[0] - aLocal[0];
        const fyBase = gLocal[1] - aLocal[1];
        const fzBase = gLocal[2] - aLocal[2];

        let totalOscEnergyJ = 0;
        const oscDispMm = this._oscDispMm;

        for (let d = 0; d < OSCILLATOR_DEPOTS.length; d++) {
            const p = this.oscParams[d];
            const meta = OSCILLATOR_DEPOTS[d];
            const o3 = 3 * d;

            // Mild outward centrifugal term for lateral depots when spinning
            const latR = meta.side * 0.11;
            const fyEff = fyBase + w2 * latR * 0.25;
            const invWn2 = 1.0 / (p.wn * p.wn);

            // Instantaneous equilibrium u_eq = (g_local - a_bone_local) / wn^2
            let eqX = fxBase * invWn2;
            let eqY = fyEff  * invWn2;
            let eqZ = fzBase * invWn2;

            // Static gravity-only equilibrium (clamped to same physiological travel limit as forcing eq)
            let gEqX = gLocal[0] * invWn2;
            let gEqY = gLocal[1] * invWn2;
            let gEqZ = gLocal[2] * invWn2;
            const gEqMag = Math.hypot(gEqX, gEqY, gEqZ);
            if (gEqMag > p.maxDispM) {
                const gSc = p.maxDispM / gEqMag;
                gEqX *= gSc; gEqY *= gSc; gEqZ *= gSc;
            }

            // Clamp forcing equilibrium to physiological soft-tissue travel limit
            const eqMag = Math.hypot(eqX, eqY, eqZ);
            if (eqMag > p.maxDispM) {
                const sc = p.maxDispM / eqMag;
                eqX *= sc; eqY *= sc; eqZ *= sc;
            }

            let [ux, vx] = stepDampedOscillator1D(this.oscU[o3],     this.oscV[o3],     eqX, p.wn, p.zeta, h);
            let [uy, vy] = stepDampedOscillator1D(this.oscU[o3 + 1], this.oscV[o3 + 1], eqY, p.wn, p.zeta, h);
            let [uz, vz] = stepDampedOscillator1D(this.oscU[o3 + 2], this.oscV[o3 + 2], eqZ, p.wn, p.zeta, h);

            // Radial physiological amplitude clamp (strictly dissipative — removes only outward radial velocity)
            const uMag = Math.hypot(ux, uy, uz);
            if (uMag > p.maxDispM) {
                const invM = 1.0 / uMag;
                const nx = ux * invM, ny = uy * invM, nz = uz * invM;
                ux = nx * p.maxDispM;
                uy = ny * p.maxDispM;
                uz = nz * p.maxDispM;
                const vRad = vx * nx + vy * ny + vz * nz;
                if (vRad > 0) {
                    vx -= vRad * nx;
                    vy -= vRad * ny;
                    vz -= vRad * nz;
                }
            }

            this.oscU[o3]     = ux;
            this.oscU[o3 + 1] = uy;
            this.oscU[o3 + 2] = uz;
            this.oscV[o3]     = vx;
            this.oscV[o3 + 1] = vy;
            this.oscV[o3 + 2] = vz;

            // Mechanical energy relative to current gravity equilibrium (strictly decays passively!)
            const dxG = ux - gEqX, dyG = uy - gEqY, dzG = uz - gEqZ;
            const ke = 0.5 * p.massKg * (vx * vx + vy * vy + vz * vz);
            const pe = 0.5 * p.k * (dxG * dxG + dyG * dyG + dzG * dzG);
            totalOscEnergyJ += ke + pe;

            const zBase = this.includeStaticGravitySag ? 0.0 : this.oscRestEqZ[d];
            oscDispMm[o3]     = ux * 1000.0;
            oscDispMm[o3 + 1] = uy * 1000.0;
            oscDispMm[o3 + 2] = (uz - zBase) * 1000.0;
        }
        this.oscillatorEnergyJ = totalOscEnergyJ;

        // =====================================================================
        // 4. ASSEMBLE EXTERNAL + AUTOMATIC SELF-CONTACT WRENCHES
        // =====================================================================
        const tm = this.tissueMap;
        const H = tm.bodyHeightMm;
        const minZ = tm.minZMm;
        const torsoCx = tm.torsoCenterMm[0];
        const torsoCy = tm.torsoCenterMm[1];
        const legCY = tm.legCenterYNorm * H;
        const armCY = tm.armCenterYNorm * H;

        const allContacts = [];
        const selfContacts = [];

        if (Array.isArray(contactWrenches)) {
            for (let i = 0; i < contactWrenches.length; i++) {
                const w = contactWrenches[i];
                if (!w || !(w.forceN > 0)) continue;
                let px, py, pz;
                if (w.pointLocalMm && w.pointLocalMm.length >= 3) {
                    px = w.pointLocalMm[0];
                    py = w.pointLocalMm[1];
                    pz = w.pointLocalMm[2];
                } else if (w.pointWorldMm && w.pointWorldMm.length >= 3) {
                    const rel = qRotVec(
                        qInv,
                        w.pointWorldMm[0] - rootPosWorldMm[0],
                        w.pointWorldMm[1] - rootPosWorldMm[1],
                        w.pointWorldMm[2] - rootPosWorldMm[2]
                    );
                    px = rel[0]; py = rel[1]; pz = rel[2];
                } else {
                    continue;
                }
                const nl = w.normalLocal ?? [0, 0, 1];
                const nLen = Math.hypot(nl[0], nl[1], nl[2]) || 1;
                const radiusMm = Math.max(15.0, finite(w.radiusMm) ? w.radiusMm : 85.0);
                allContacts.push({
                    px, py, pz,
                    nx: nl[0] / nLen,
                    ny: nl[1] / nLen,
                    nz: nl[2] / nLen,
                    forceN: w.forceN,
                    radiusMm,
                    kind: w.kind ?? 'object',
                    regionFilter: w.kind==='plantar' ? 5 : -1,
                    surfaceRadiusMm: w.surfaceRadiusMm,
                });
            }
        }

        // Field 6A: Automatic Thigh–Calf Self-Contact in Deep Squat (kneeFlex > 1.9 rad)
        const legBulkScale = clamp(0.65 * this.spec.musclePcsa.legs + 0.35 * (0.6 + this.spec.adiposeDepots.limbs), 0.55, 1.85);
        for (let sIdx = 0; sIdx < 2; sIdx++) {
            const kneeF = sIdx === 0 ? pa.kneeFlexL : pa.kneeFlexR;
            if (kneeF > 1.9) {
                const sideSign = sIdx === 0 ? 1 : -1;
                const sqRatio = smoothstep(1.9, 2.55, kneeF);
                const selfForceN = 280.0 * sqRatio * legBulkScale;
                const sideY = torsoCy + sideSign * legCY;
                const backX = torsoCx - 0.5 * tm.torsoDepthMm * 0.72;

                // Equal-and-opposite pair: posterior distal thigh <-> posterior proximal calf
                const thighPatch = {
                    px: backX,
                    py: sideY,
                    pz: minZ + 0.345 * H,
                    nx: 1.0, ny: 0.0, nz: 0.0, // pushes anterior (inward into posterior thigh)
                    forceN: selfForceN,
                    radiusMm: 78.0 * (H / 1730.0),
                    kind: 'self_thigh_calf',
                    side: sIdx === 0 ? 'l' : 'r',
                    targetPart: 'posterior_thigh',
                    regionFilter: 3, // thigh
                };
                const calfPatch = {
                    px: backX,
                    py: sideY,
                    pz: minZ + 0.205 * H,
                    nx: 1.0, ny: 0.0, nz: 0.0, // pushes anterior (inward into posterior calf)
                    forceN: selfForceN,
                    radiusMm: 68.0 * (H / 1730.0),
                    kind: 'self_thigh_calf',
                    side: sIdx === 0 ? 'l' : 'r',
                    targetPart: 'posterior_calf',
                    regionFilter: 4, // shin
                };
                allContacts.push(thighPatch, calfPatch);
                selfContacts.push(thighPatch, calfPatch);
            }
        }

        // Field 6B: Automatic Arm–Torso Adduction Self-Contact
        for (let sIdx = 0; sIdx < 2; sIdx++) {
            const shAbd = sIdx === 0 ? pa.shoulderAbductL : pa.shoulderAbductR;
            if (shAbd < -0.05) {
                const sideSign = sIdx === 0 ? 1 : -1;
                const addRatio = smoothstep(-0.05, -0.35, shAbd);
                const selfForceN = 120.0 * addRatio;
                const contactY = torsoCy + sideSign * (0.5 * (armCY + 0.082 * H));
                const contactZ = minZ + 0.70 * H;

                const torsoPatch = {
                    px: torsoCx,
                    py: contactY,
                    pz: contactZ,
                    nx: 0.0, ny: -sideSign, nz: 0.0, // pushes medially into lateral torso
                    forceN: selfForceN,
                    radiusMm: 60.0 * (H / 1730.0),
                    kind: 'self_arm_torso',
                    side: sIdx === 0 ? 'l' : 'r',
                    targetPart: 'lateral_torso',
                    regionFilter: 0, // torso
                };
                const armPatch = {
                    px: torsoCx,
                    py: contactY,
                    pz: contactZ,
                    nx: 0.0, ny: sideSign, nz: 0.0, // pushes laterally into medial upper arm
                    forceN: selfForceN,
                    radiusMm: 55.0 * (H / 1730.0),
                    kind: 'self_arm_torso',
                    side: sIdx === 0 ? 'l' : 'r',
                    targetPart: 'medial_arm',
                    regionFilter: 2, // arm
                };
                allContacts.push(torsoPatch, armPatch);
                selfContacts.push(torsoPatch, armPatch);
            }
        }
        this.lastActiveSelfContacts = selfContacts;

        // Precompute Hertz contact constants for each active patch
        const nC = allContacts.length;
        const bands = this._contactBands, bandId = this._contactBand;
        const invHeight = bands.length/H;
        for (const band of bands) band.length=0;
        if(!this._patchBuffer || this._patchBuffer.cPx.length<nC){
            const capacity = Math.max(8,nC*2);
            this._patchBuffer = {
                cPx: new Float64Array(capacity),
                cPy: new Float64Array(capacity),
                cPz: new Float64Array(capacity),
                cNx: new Float64Array(capacity),
                cNy: new Float64Array(capacity),
                cNz: new Float64Array(capacity),
                cR: new Float64Array(capacity),
                cInvR: new Float64Array(capacity),
                cMaxR2: new Float64Array(capacity),
                cDeltaMax: new Float64Array(capacity),
                cBulgeAmp: new Float64Array(capacity),
                cP0Kpa: new Float64Array(capacity),
                cPMeanKpa: new Float64Array(capacity),
                cRegFilter: new Int8Array(capacity),
                cCurvature: new Float64Array(capacity),
            };
        }
        const {cPx,cPy,cPz,cNx,cNy,cNz,cR,cInvR,cMaxR2,cDeltaMax,
            cBulgeAmp,cP0Kpa,cPMeanKpa,cRegFilter,cCurvature}=this._patchBuffer;

        for (let ci = 0; ci < nC; ci++) {
            const w = allContacts[ci];
            const R = w.radiusMm;
            const rM = R * 0.001;
            const areaM2 = PI * rM * rM;
            const pMeanKpa = (w.forceN / Math.max(1e-5, areaM2)) * 0.001;
            const p0Kpa = 1.5 * pMeanKpa;
            // Hertzian nonlinear indentation depth (mm) calibrated to human adipose/muscle compliance (~18-24 kPa)
            const deltaMax = w.kind==='plantar' ? plantarCompressionMm(w.forceN) :
                clamp(R * 0.25 * Math.pow(p0Kpa / 16.0, 0.68), 0.0, 26.0);
            cCurvature[ci]=w.surfaceRadiusMm>0 && finite(w.surfaceRadiusMm)?w.surfaceRadiusMm:0;
            // Keep the original summation order. The exact spherical
            // distance and region checks below still decide every contact.
            const lo=clamp(Math.floor((w.pz-2.25*R-minZ)*invHeight),0,bands.length-1);
            const hi=clamp(Math.floor((w.pz+2.25*R-minZ)*invHeight),0,bands.length-1);
            for(let bin=lo;bin<=hi;bin++)bands[bin].push(ci);
            // Volume-conserving Poisson annular bulge amplitude calibrated so V_bulge ~ V_indent (within <15%!)
            const bulgeAmp = 0.42 * deltaMax;

            cPx[ci] = w.px; cPy[ci] = w.py; cPz[ci] = w.pz;
            cNx[ci] = w.nx; cNy[ci] = w.ny; cNz[ci] = w.nz;
            cR[ci] = R;
            cInvR[ci] = 1.0 / R;
            cMaxR2[ci] = (2.25 * R) * (2.25 * R);
            cDeltaMax[ci] = deltaMax;
            cBulgeAmp[ci] = bulgeAmp;
            cP0Kpa[ci] = p0Kpa;
            cPMeanKpa[ci] = pMeanKpa;
            cRegFilter[ci] = w.regionFilter;
        }

        // =====================================================================
        // 5. HOT O(N_welded) PER-VERTEX COUPLED SOLVE LOOP
        // =====================================================================
        const N = this.weldedCount;
        const localPos = tm.localPos;
        const localNrm = tm.localNrm;
        const normCoords = tm.normCoords;
        const regionTag = tm.regionTag;

        const wBone = tm.layers.bone;
        const mGroup = tm.muscleGroupId;
        const mSide  = tm.muscleSide;
        const mRestT = tm.muscleRestThicknessMm;
        const mBelly = tm.muscleBellyWeight;
        const fiberDir = tm.fiberDir;

        const tId   = tm.tendonId;
        const tW    = tm.tendonWeight;
        const pW    = tm.paratenonWeight;
        const tSide = tm.tendonSide;

        const oscId = tm.oscillatorDepotId;
        const oscW  = tm.oscillatorWeight;

        const fatMm = tm.adiposeThicknessMm;
        const compArr = tm.compliance;
        const slideMob = tm.skinSlideMobility;
        const baseOpt = tm.opticalChannels;

        const outDisp = this.dispLocalMm;
        const outMusc = this.muscleRadialMm;
        const outTend = this.tendonRidgeMm;
        const outInd  = this.contactIndentMm;
        const outP    = this.contactPressureKpa;
        const outEry  = this.erythemaField;
        const outStr  = this.compressionStrain;
        const outSld  = this.skinSlideLocalMm;
        const outOpt  = this.dynamicOpticalChannels;

        const stScale = H / 1730.0;

        // Precompute scalar joint fold/slide factors outside the vertex loop
        const shElL = pa.shoulderElevL;
        const shElR = pa.shoulderElevR;
        const elbL  = pa.elbowFlexL;
        const elbR  = pa.elbowFlexR;
        const hipL  = pa.hipFlexL;
        const hipR  = pa.hipFlexR;
        const kneeL = pa.kneeFlexL;
        const kneeR = pa.kneeFlexR;
        // Rib expansion precedes abdominal excursion. A missing respiratory
        // signal leaves the reference shape unchanged, including in replay.
        const depth = clamp(finite(respiration?.depth) ? respiration.depth : 0, 0, 1);
        const phase = finite(respiration?.phase) ? respiration.phase : 0;
        const rib = stScale * depth * Math.sin(phase);
        const belly = stScale * depth * Math.sin(phase - 0.23);
        const latB  = pa.spineLatBend;
        const spFlx = pa.spineFlex;

        for (let wi = 0; wi < N; wi++) {
            const o3 = 3 * wi;
            const o4 = 4 * wi;

            const px = localPos[o3];
            const py = localPos[o3 + 1];
            const pz = localPos[o3 + 2];
            const nx = localNrm[o3];
            const ny = localNrm[o3 + 1];
            const nz = localNrm[o3 + 2];

            const lyNorm   = normCoords[o4 + 1];
            const zn       = normCoords[o4 + 2];
            const sideSign = normCoords[o4 + 3]; // +1 = left, -1 = right
            const ay       = lyNorm < 0 ? -lyNorm : lyNorm;
            const boneW    = wBone[wi];

            let dx = 0, dy = 0, dz = 0;

            // -----------------------------------------------------------------
            // Field 1: Volume-Preserving Anisotropic Muscle Contraction & Stretch
            // -----------------------------------------------------------------
            let mRad = 0;
            const mg = mGroup[wi];
            if (mg >= 0) {
                const sIdx = mSide[wi] >= 0 ? 0 : 1; // 0 = left, 1 = right
                const radScale = compRadial[mg * 2 + sIdx];
                const axStrain = compAxial[mg * 2 + sIdx];
                // Incompressible muscle pushes overlying fat outward, mildly buffered by very thick fat
                const fatBuffer = 0.84 + 0.16 / (1.0 + 0.025 * fatMm[wi]);
                mRad = radScale * mRestT[wi] * fatBuffer * (1.0 - 0.85 * boneW);
                dx += nx * mRad;
                dy += ny * mRad;
                dz += nz * mRad;

                // Anisotropic tangential fiber shift (e.g. overhead reach shifts pec superiorly / elongates lat)
                const axShiftMm = axStrain * 6.5 * mBelly[wi] * stScale * (1.0 - boneW);
                dx += fiberDir[o3]     * axShiftMm;
                dy += fiberDir[o3 + 1] * axShiftMm;
                dz += fiberDir[o3 + 2] * axShiftMm;
            }
            outMusc[wi] = mRad;

            // -----------------------------------------------------------------
            // Field 2: Passive & Active Tendon Tension & Prominence
            // -----------------------------------------------------------------
            let tRidge = 0;
            const ti = tId[wi];
            if (ti >= 0) {
                const sIdx = tSide[wi] >= 0 ? 0 : 1;
                const tens = tendT[ti * 2 + sIdx];
                if (tens > 0.01) {
                    const tw = tW[wi];
                    const pw = pW[wi];
                    // Loaded tendons protrude 1.5..4.5 mm along cord while paratenon grooves deepen!
                    const cordMm = tw > 0 ? (1.5 + 3.0 * clamp(tens, 0, 1.0)) * smoothstep(0.05, 0.35, tens) * tw : 0;
                    const grooveMm = pw > 0 ? -1.1 * clamp(tens, 0, 1.0) * pw : 0;
                    tRidge = (cordMm + grooveMm) * stScale * (1.0 - 0.65 * boneW);
                    dx += nx * tRidge;
                    dy += ny * tRidge;
                    dz += nz * tRidge;
                }
            }
            outTend[wi] = tRidge;

            // -----------------------------------------------------------------
            // Field 3: Gravitational Displacement & Inertial Tissue Oscillation
            // -----------------------------------------------------------------
            const oid = oscId[wi];
            if (oid >= 0) {
                const ow = oscW[wi];
                const oo = 3 * oid;
                dx += oscDispMm[oo]     * ow;
                dy += oscDispMm[oo + 1] * ow;
                dz += oscDispMm[oo + 2] * ow;
            }

            // -----------------------------------------------------------------
            // Field 4 & 6: Contact Indentation + Poisson Lateral Bulge + Erythema
            // -----------------------------------------------------------------
            let totInd = 0;
            let totPress = 0;
            let totEry = 0;

            if (nC > 0) {
                const cVert = compArr[wi];
                const rTag = regionTag[wi];

                const nearby=bands[bandId[wi]];
                for (let j = 0; j < nearby.length; j++) {
                    const ci=nearby[j];
                    const rf = cRegFilter[ci];
                    if (rf >= 0 && rf !== rTag) continue;

                    const rx = px - cPx[ci];
                    const ry = py - cPy[ci];
                    const rz = pz - cPz[ci];
                    const dist2 = rx * rx + ry * ry + rz * rz;
                    if (dist2 > cMaxR2[ci]) continue;

                    const cnx = cNx[ci], cny = cNy[ci], cnz = cNz[ci];
                    const R = cR[ci];
                    const invR = cInvR[ci];

                    // Signed distance along contact inward normal
                    let sDist = rx * cnx + ry * cny + rz * cnz;
                    if (sDist < -0.75 * R || sDist > 1.55 * R) continue;

                    // Tangential offset in contact plane
                    const tx = rx - sDist * cnx;
                    const ty = ry - sDist * cny;
                    const tz = rz - sDist * cnz;
                    const rad = Math.hypot(tx, ty, tz);
                    // For a sphere the surface falls away from its tangent
                    // plane by the sagitta. No contact past its silhouette.
                    const curvatureRadius=cCurvature[ci];
                    if(curvatureRadius>0){
                        if(rad>=curvatureRadius)continue;
                        sDist+=curvatureRadius-Math.sqrt(curvatureRadius*curvatureRadius-rad*rad);
                    }
                    const rho = rad * invR;
                    if (rho > 2.10) continue;

                    const nDotC = nx * cnx + ny * cny + nz * cnz;
                    const facing = smoothstep(-0.08, 0.42, -nDotC);
                    const planeProx = smoothstep(-0.75, -0.15, sDist * invR) * smoothstep(1.45, 0.45, sDist * invR);

                    // 4A. Hertzian inward contact indentation + plane flush clamp
                    if (rho < 1.0 && facing > 0.01) {
                        const oneMinusR2 = 1.0 - rho * rho;
                        const sqrtTerm = Math.sqrt(oneMinusR2);
                        const hertz = oneMinusR2 * sqrtTerm;
                        const softMask = cVert * (1.0 - 0.92 * boneW);

                        let indent = cDeltaMax[ci] * softMask * facing * hertz * planeProx;
                        // Flush-to-contact-plane clamp if vertex sits behind contact plane on compliant zone
                        if (rf!==5 && sDist < 0 && softMask > 0.08) {
                            const flushNeed = (-sDist) * facing * (1.0 - rho * rho) * (0.4 + 0.6 * softMask);
                            if (flushNeed > indent) indent = Math.min(flushNeed, 26.0 * softMask);
                        }

                        dx += cnx * indent;
                        dy += cny * indent;
                        dz += cnz * indent;
                        totInd -= indent; // negative = inward indentation

                        const pKpa = cP0Kpa[ci] * sqrtTerm * facing * planeProx;
                        totPress += pKpa;
                        // Capillary blanching under central pressure (> 3.5 kPa ~ 26 mmHg)
                        if (pKpa > 3.5) {
                            totEry -= clamp((pKpa - 3.5) / 18.0, 0, 0.85);
                        }
                    }

                    // 4B. Incompressible Poisson lateral annular bulge around contact perimeter
                    if (rho > 0.45 && rho < 2.05 && rad > 1e-4) {
                        const invRad = 1.0 / rad;
                        const erx = tx * invRad;
                        const ery = ty * invRad;
                        const erz = tz * invRad;
                        const latFace = nx * erx + ny * ery + nz * erz;
                        if (latFace > -0.10) {
                            const dRho = (rho - 1.08) / 0.36;
                            const bell = Math.exp(-0.5 * dRho * dRho);
                            const axialEnv = smoothstep(-0.45, 0.05, sDist * invR) * smoothstep(1.45, 0.55, sDist * invR);
                            const latWeight = 0.35 + 0.65 * clamp(latFace, 0, 1);
                            const bulgeSoft = (0.30 + 0.70 * cVert) * (1.0 - 0.88 * boneW);
                            const bulge = cBulgeAmp[ci] * bell * axialEnv * latWeight * bulgeSoft;

                            dx += erx * bulge;
                            dy += ery * bulge;
                            dz += erz * bulge;
                            totInd += bulge; // positive = outward Poisson bulge

                            // Reactive hyperemia / redness halo around contact rim
                            if (rho > 0.80 && rho < 1.55) {
                                const rimD = (rho - 1.12) / 0.22;
                                totEry += clamp(cPMeanKpa[ci] / 20.0, 0, 0.55) * Math.exp(-0.5 * rimD * rimD) * axialEnv;
                            }
                        }
                    }
                }
            }
            outInd[wi] = totInd;
            outP[wi]   = totPress;
            outEry[wi] = clamp(totEry, -0.85, 0.65);

            // -----------------------------------------------------------------
            // Field 5: Tangential Fascia Skin Sliding & Compression Folds / Stretch
            // -----------------------------------------------------------------
            let sldX = 0, sldY = 0, sldZ = 0;
            let cStrain = 0;
            const mob = slideMob[wi];

            const shEl = sideSign > 0 ? shElL : shElR;
            const elbF = sideSign > 0 ? elbL  : elbR;
            const hipF = sideSign > 0 ? hipL  : hipR;
            const knF  = sideSign > 0 ? kneeL : kneeR;

            // Scapular skin sliding & axillary fold during shoulder elevation/adduction
            if (zn > 0.68 && zn < 0.84) {
                if (shEl > 0.15 && nx < 0.1 && ay > 0.025 && ay < 0.105) {
                    const env = smoothstep(0.15, 2.0, shEl) * gauss(zn, 0.755, 0.045) * mob;
                    sldY += sideSign * 6.5 * env * stScale;
                    sldZ += 9.5 * env * stScale;
                    cStrain -= 0.25 * env; // stretched posterior/inferior shoulder skin
                }
                if (ay > 0.070 && ay < 0.115 && zn > 0.725 && zn < 0.780) {
                    // Axillary compression fold when arm is low/adducted
                    const axEnv = gauss(zn, 0.752, 0.016) * gauss(ay, 0.090, 0.018);
                    cStrain += 0.45 * smoothstep(1.2, 0.05, shEl) * axEnv;
                }
            }
            // Waist lateral bend compression fold (concave side) vs taut stretch (convex side)
            if (zn > 0.54 && zn < 0.66 && ay > 0.040 && ay < 0.105 && Math.abs(latB) > 0.04) {
                const waistEnv = gauss(zn, 0.595, 0.036) * smoothstep(0.040, 0.072, ay);
                // latB > 0 bends right (-Y side compressed, +Y side stretched)
                const bendSign = -sideSign * latB;
                cStrain += clamp(bendSign * 1.6, -0.75, 0.85) * waistEnv;
                sldZ += clamp(-bendSign * 8.0, -7.0, 7.0) * waistEnv * mob * stScale;
            }
            // Spine flexion infra-abdominal fold
            if (zn > 0.52 && zn < 0.62 && nx > 0.2 && spFlx > 0.10) {
                cStrain += 0.65 * smoothstep(0.10, 0.75, spFlx) * gauss(zn, 0.560, 0.028) * gauss(ay, 0, 0.065);
            }
            // Inguinal / groin fold on hip flexion
            if (zn > 0.48 && zn < 0.56 && hipF > 0.25 && nx > 0.15) {
                const ingEnv = gauss(zn, 0.520, 0.022) * smoothstep(0.015, 0.065, ay);
                cStrain += 0.80 * smoothstep(0.25, 1.55, hipF) * ingEnv;
            }
            // Elbow cubital compression crease (anterior) vs olecranon stretch & skin slide (posterior)
            if (regionTag[wi] === 2 && zn > 0.595 && zn < 0.665 && elbF > 0.25) {
                const elEnv = gauss(zn, 0.628, 0.020);
                const ef = smoothstep(0.25, 1.85, elbF);
                if (nx > 0.15) {
                    cStrain += 0.75 * ef * elEnv * nx;
                } else if (nx < -0.15) {
                    cStrain -= 0.55 * ef * elEnv * (-nx);
                    sldZ -= 6.0 * ef * elEnv * mob * stScale;
                }
            }
            // Knee popliteal compression crease (posterior) vs patellar stretch & skin slide (anterior)
            if ((regionTag[wi] === 3 || regionTag[wi] === 4) && zn > 0.250 && zn < 0.320 && knF > 0.25) {
                const knEnv = gauss(zn, 0.285, 0.020);
                const kf = smoothstep(0.25, 2.00, knF);
                if (nx < -0.15) {
                    cStrain += 0.85 * kf * knEnv * (-nx);
                } else if (nx > 0.15) {
                    cStrain -= 0.65 * kf * knEnv * nx;
                    sldZ -= 7.5 * kf * knEnv * mob * stScale;
                }
            }

            // Project skin slide strictly into surface tangent plane
            if (sldX !== 0 || sldY !== 0 || sldZ !== 0) {
                const sDotN = sldX * nx + sldY * ny + sldZ * nz;
                sldX -= sDotN * nx;
                sldY -= sDotN * ny;
                sldZ -= sDotN * nz;
                dx += sldX;
                dy += sldY;
                dz += sldZ;
            }
            outSld[o3]     = sldX;
            outSld[o3 + 1] = sldY;
            outSld[o3 + 2] = sldZ;

            cStrain = clamp(cStrain, -1.0, 1.0);
            outStr[wi] = cStrain;

            // Compression fold inward crease relief
            if (cStrain > 0.05) {
                const creaseMm = -2.6 * cStrain * (0.35 + 0.65 * compArr[wi]) * (1.0 - boneW) * stScale;
                dx += nx * creaseMm;
                dy += ny * creaseMm;
                dz += nz * creaseMm;
            }

            if (depth && regionTag[wi] === 0 && zn > 0.5 && zn < 0.85) {
                const thorax = rib * gauss(zn, 0.716, 0.047);
                const abdomen = belly * gauss(zn, 0.61, 0.048);
                const anterior = smoothstep(-0.02, 0.055, (px - torsoCx) / H);
                dx += anterior * (5.5 * thorax + 7.0 * abdomen);
                dy += (py - torsoCy) / H * (36 * thorax + 19 * abdomen);
                dz += (0.4 + 0.6 * anterior) * 2.6 * thorax;
            }
            // Commit total body-local 3D displacement (mm)
            outDisp[o3]     = dx;
            outDisp[o3 + 1] = dy;
            outDisp[o3 + 2] = dz;

            // Update live optical channels (pressure blanching/hyperemia + tension specular sheen)
            outOpt[o4 + 0] = baseOpt[o4 + 0];
            outOpt[o4 + 1] = clamp(baseOpt[o4 + 1] + 0.06 * cStrain, 0.14, 0.92);
            outOpt[o4 + 2] = clamp(baseOpt[o4 + 2] + outEry[wi] * 0.45, 0.0, 1.0);
            outOpt[o4 + 3] = clamp(baseOpt[o4 + 3] - 0.04 * Math.max(0, cStrain), -0.30, 0.25);
        }

        this.timeSec += h;
        this.stepCount += 1;

        return {
            timeSec: this.timeSec,
            stepCount: this.stepCount,
            dispLocalMm: this.dispLocalMm,
            muscleRadialMm: this.muscleRadialMm,
            tendonRidgeMm: this.tendonRidgeMm,
            contactIndentMm: this.contactIndentMm,
            contactPressureKpa: this.contactPressureKpa,
            erythemaField: this.erythemaField,
            compressionStrain: this.compressionStrain,
            skinSlideLocalMm: this.skinSlideLocalMm,
            opticalChannels: this.dynamicOpticalChannels,
            oscillatorEnergyJ: this.oscillatorEnergyJ,
            oscillatorDispMm: new Float32Array(this._oscDispMm),
            activeSelfContacts: this.lastActiveSelfContacts,
            activations: this.liveActivations,
            fiberLengths: this.liveFiberLengths,
        };
    }

    /**
     * Apply the solver's latest watertight welded displacement field (`dispLocalMm`)
     * to an unindexed mesh position buffer `inPosMm` -> `outPosMm`.
     */
    applyToMesh(inPosMm, outPosMm = null) {
        const out = outPosMm ?? new Float32Array(inPosMm.length);
        const { nVerts, v2w } = this.tissueMap.weld;
        const d = this.dispLocalMm;
        for (let i = 0; i < nVerts; i++) {
            const wi = 3 * v2w[i];
            const o = 3 * i;
            out[o]     = inPosMm[o]     + d[wi];
            out[o + 1] = inPosMm[o + 1] + d[wi + 1];
            out[o + 2] = inPosMm[o + 2] + d[wi + 2];
        }
        return out;
    }

    /** Return a plain-JSON deterministic snapshot for `.load()` parity. */
    save() {
        return {
            version: 1,
            timeSec: this.timeSec,
            stepCount: this.stepCount,
            includeStaticGravitySag: this.includeStaticGravitySag,
            oscillatorEnergyJ: this.oscillatorEnergyJ,
            oscU: Array.from(this.oscU),
            oscV: Array.from(this.oscV),
            liveActivations: Array.from(this.liveActivations),
            liveFiberLengths: Array.from(this.liveFiberLengths),
            spec: {
                preset: this.spec.preset,
                skeletal: { ...this.spec.skeletal },
                musclePcsa: { ...this.spec.musclePcsa },
                adiposeDepots: { ...this.spec.adiposeDepots },
                tissue: { ...this.spec.tissue },
            },
        };
    }

    /** Restore exact bit-identical solver state from `save()`. */
    load(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') {
            throw new Error('SoftTissueBodySolver.load: invalid snapshot');
        }
        this.timeSec = snapshot.timeSec ?? 0;
        this.stepCount = snapshot.stepCount ?? 0;
        if (typeof snapshot.includeStaticGravitySag === 'boolean') {
            this.includeStaticGravitySag = snapshot.includeStaticGravitySag;
        }
        this.oscillatorEnergyJ = snapshot.oscillatorEnergyJ ?? 0;
        if (snapshot.oscU) this.oscU.set(snapshot.oscU);
        if (snapshot.oscV) this.oscV.set(snapshot.oscV);
        if (snapshot.liveActivations) this.liveActivations.set(snapshot.liveActivations);
        if (snapshot.liveFiberLengths) this.liveFiberLengths.set(snapshot.liveFiberLengths);
        if (snapshot.spec) {
            this.spec = createParametricAnatomySpec(snapshot.spec);
        }
        return this;
    }
}

// F(d) = k0*d + a*d³. Its tangent stiffness rises from 32 to 212 N/mm
// at d=10.3 mm, using barefoot walking measurements (PMID 24504425).
// A modelling prior for plantar contacts, including the forefoot. It does
// not account for shoe construction, strain rate or hysteresis.
export function plantarCompressionMm(forceN) {
    if(!(forceN>0))return 0;
    const k=32,a=(212-k)/(3*10.3**2);
    let d=Math.min(forceN/k,Math.cbrt(forceN/a));
    for(let i=0;i<6;i++)d-=(k*d+a*d**3-forceN)/(k+3*a*d*d);
    return Math.min(13,d);
}

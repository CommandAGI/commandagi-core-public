/**
 * Multiscale Structural Elastodynamics & Bidirectionally Coupled Actuator Vibration Engine
 * (`M q̈ + C q̇ + K q = F`) for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM, zero external npm dependencies, deterministic, strict SI units
 * (m, kg, s, N, Pa, N·m, rad/s, Hz, A).
 *
 * Physics:
 *   1. Structural modal decomposition derived from real beam/plate geometry + `MATERIALS`
 *      (`youngsModulus`, `density`, `poissonRatio`, `lossFactor`):
 *        M_k q̈_k + C_k q̇_k + K_k q_k = F_k(t)
 *      with natural frequencies ω_k = sqrt(K_k / M_k), modal damping C_k = 2 ζ_k sqrt(K_k M_k),
 *      and baffled acoustic radiation efficiency σ_k(ω_k).
 *   2. Exact closed-form exponential (Duhamel) integration with adaptive harmonic sub-stepping:
 *      unconditionally stable at any frequency/timestep, machine-precision free ring-down
 *      frequency ω_d = ω_n sqrt(1 - ζ^2) and monotonic exp(-ζ ω_n t) decay.
 *   3. Coupled actuator excitation (servo / harmonic-drive / planetary):
 *      - Gear-mesh harmonic force at f_mesh = N_teeth * |ω_motor| / (2π), load- & speed-dependent
 *      - Electromagnetic cogging / commutation ripple at 2 p |ω_motor| / (2π) + current ripple
 *      - Backlash flank impact impulse on velocity sign reversal proportional to backlashRad & |Δτ|
 *   4. Passive parent/child inter-link vibrational energy propagation (`parentId`, `couplingGain`).
 *   5. Bidirectional mechanical feedback (`endEffectorPerturbation`) and binaural acoustic
 *      radiation (`renderActuatorAudio`), with exact 0.0 output when idle/unpowered.
 */

import { MATERIALS } from './physical-mechanics.js';
import { beamModes, plateModes } from './modal-acoustics.js';
import {
    solveGeneralizedEigenmodes,
    buildTetMeshMatrices,
    buildBeamMeshMatrices,
    GeneralizedModalElastodynamics,
} from './multiphysics-coupling.js';

const TAU = Math.PI * 2;
const AIR_DENSITY = 1.204; // kg/m^3 at 20 C, 1 atm
const SPEED_OF_SOUND = 343.0; // m/s at 20 C

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function sub3(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot3(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a, b) {
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
}

function norm3(a) {
    const len = Math.hypot(a[0], a[1], a[2]);
    if (len < 1e-12) return [0, 1, 0];
    return [a[0] / len, a[1] / len, a[2] / len];
}

// ============================================================================
// Authoritative Engineering Material Normalization & Alias Map
// ============================================================================

/**
 * Clean normalized alias map from industry/CAD material grade strings to canonical
 * keys in `MATERIALS` (`physical-mechanics.js`).
 */
export const MATERIAL_ALIASES = Object.freeze({
    // Steels
    s235: 'steel_s235',
    s235jr: 'steel_s235',
    s355: 'steel_s235',
    steel: 'steel_s235',
    mild_steel: 'steel_s235',
    carbon_steel: 'steel_s235',
    stainless_steel: 'steel_s235',
    stainless: 'steel_s235',
    ss304: 'steel_s235',
    '304': 'steel_s235',
    '304_stainless': 'steel_s235',
    '316l': 'steel_s235',
    aisi_1018: 'steel_s235',
    aisi_4140: 'steel_s235',
    '4140': 'steel_s235',
    music_wire_steel: 'steel_s235',
    iron: 'steel_s235',
    cast_iron: 'steel_s235',

    // Aluminum alloys
    aluminum: 'aluminum_6061',
    aluminium: 'aluminum_6061',
    '6061': 'aluminum_6061',
    '6061_t6': 'aluminum_6061',
    al6061: 'aluminum_6061',
    al_6061: 'aluminum_6061',
    '7075': 'aluminum_6061',
    '7075_t6': 'aluminum_6061',
    '5052': 'aluminum_6061',
    al5052: 'aluminum_6061',
    anodized_aluminum: 'aluminum_6061',

    // Brass & Copper
    brass: 'brass_c360',
    c360: 'brass_c360',
    c260: 'brass_c360',
    brass_c260: 'brass_c360',
    bronze: 'brass_c360',
    copper: 'copper',
    cu: 'copper',
    c110: 'copper',
    ofhc_copper: 'copper',

    // Woods
    oak: 'oak_wood',
    oak_european: 'oak_wood',
    wood: 'oak_wood',
    hardwood: 'oak_wood',
    maple: 'oak_wood',
    hard_maple: 'oak_wood',
    walnut: 'oak_wood',
    birch: 'oak_wood',
    plywood: 'oak_wood',
    mdf: 'oak_wood',
    spruce: 'sitka_spruce',
    sitka: 'sitka_spruce',
    pine: 'sitka_spruce',
    softwood: 'sitka_spruce',

    // Engineering polymers
    pbt: 'pbt_plastic',
    pbt_polymer: 'pbt_plastic',
    pom: 'pbt_plastic',
    acetal: 'pbt_plastic',
    delrin: 'pbt_plastic',
    nylon: 'pbt_plastic',
    pa6: 'pbt_plastic',
    pa66: 'pbt_plastic',
    mylar: 'pbt_plastic',
    mylar_film: 'pbt_plastic',

    abs: 'abs_plastic',
    abs_polymer: 'abs_plastic',
    pc: 'abs_plastic',
    polycarbonate: 'abs_plastic',
    pc_abs: 'abs_plastic',
    pla: 'abs_plastic',
    petg: 'abs_plastic',
    plastic: 'abs_plastic',
    polymer: 'abs_plastic',
    acrylic: 'abs_plastic',
    pmma: 'abs_plastic',
    hdpe: 'abs_plastic',
    pp: 'abs_plastic',
    polypropylene: 'abs_plastic',
    pvc: 'abs_plastic',
    fr4: 'abs_plastic',
    pcb: 'abs_plastic',

    ptfe: 'ptfe',
    teflon: 'ptfe',

    // Elastomers & soft materials
    silicone: 'silicone_fingertip',
    silicone_rubber: 'silicone_fingertip',
    tpu: 'silicone_fingertip',
    elastomer: 'silicone_fingertip',
    rubber: 'rubber_eraser',
    neoprene: 'rubber_eraser',
    epdm: 'rubber_eraser',
    nitrile: 'rubber_eraser',
    felt: 'piano_felt',

    // Paper, textiles, glass, graphite
    paper: 'bond_paper',
    bond: 'bond_paper',
    cardstock: 'bond_paper',
    cardboard: 'bond_paper',
    cloth: 'wool_cloth',
    wool: 'wool_cloth',
    fabric: 'wool_cloth',
    canvas: 'wool_cloth',
    cotton: 'wool_cloth',
    linen: 'wool_cloth',
    glass: 'borosilicate_glass',
    borosilicate: 'borosilicate_glass',
    pyrex: 'borosilicate_glass',
    soda_lime: 'borosilicate_glass',
    glass_soda_lime: 'borosilicate_glass',
    quartz: 'borosilicate_glass',
    ceramic: 'borosilicate_glass',
    porcelain: 'borosilicate_glass',
    ceramic_porcelain: 'borosilicate_glass',
    graphite: 'graphite_hb',
    hb: 'graphite_hb',
    '2b': 'graphite_2b',
    carbon_fiber: 'graphite_hb',
});

function normalizeMaterialToken(raw) {
    return String(raw)
        .trim()
        .toLowerCase()
        .replace(/[\s\-\/]+/g, '_')
        .replace(/[^a-z0-9_]/g, '')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
}

/**
 * Resolve an engineering material specification (canonical key, grade alias string,
 * or explicit properties object) to `{ key, props, matched }` without regex guessing.
 *
 * Returns `null` if no authoritative engineering material could be resolved.
 */
export function resolveMaterialSpec(spec) {
    if (spec === null || spec === undefined) return null;

    if (typeof spec === 'string') {
        const trimmed = spec.trim();
        if (!trimmed) return null;
        if (Object.prototype.hasOwnProperty.call(MATERIALS, trimmed)) {
            return { key: trimmed, props: MATERIALS[trimmed], source: 'explicit' };
        }
        const norm = normalizeMaterialToken(trimmed);
        if (!norm) return null;
        if (Object.prototype.hasOwnProperty.call(MATERIALS, norm)) {
            return { key: norm, props: MATERIALS[norm], source: 'explicit' };
        }
        if (Object.prototype.hasOwnProperty.call(MATERIAL_ALIASES, norm)) {
            const mapped = MATERIAL_ALIASES[norm];
            return { key: mapped, props: MATERIALS[mapped], source: 'alias' };
        }
        return null;
    }

    if (typeof spec === 'object') {
        // Explicit physical properties object (e.g. custom engineering material)
        if (
            typeof spec.density === 'number' && spec.density > 0 &&
            typeof spec.youngsModulus === 'number' && spec.youngsModulus > 0
        ) {
            return {
                key: typeof spec.key === 'string' ? spec.key : (typeof spec.id === 'string' ? spec.id : 'custom'),
                props: {
                    density: spec.density,
                    youngsModulus: spec.youngsModulus,
                    poissonRatio: typeof spec.poissonRatio === 'number' ? spec.poissonRatio : 0.3,
                    lossFactor: typeof spec.lossFactor === 'number' ? spec.lossFactor : 0.005,
                },
                source: 'explicit',
            };
        }
        // Structured descriptor carrying a material key/grade string (ignore pure PBR shader objects)
        const candidate = spec.key ?? spec.grade ?? spec.id ?? spec.material ?? spec.name;
        if (typeof candidate === 'string') {
            return resolveMaterialSpec(candidate);
        }
    }

    return null;
}

// ============================================================================
// Modal Mode-Axis Basis & Radiation Efficiency Helpers
// ============================================================================

const DEFAULT_MODE_AXES = Object.freeze([
    [0, 0, 1],
    [0, 1, 0],
    [1, 0, 0],
    [0, Math.SQRT1_2, Math.SQRT1_2],
    [Math.SQRT1_2, 0, Math.SQRT1_2],
    [Math.SQRT1_2, Math.SQRT1_2, 0],
]);

/**
 * Physically grounded radiation efficiency sigma(f) of a finite vibrating structure
 * based on critical coincidence frequency f_c = (c^2 / (2*pi)) * sqrt(rho * h / D).
 */
function computeRadiationEfficiency(freqHz, critFreqHz, surfaceAreaM2, modeIndex) {
    const f = Math.max(1.0, freqHz);
    const fc = Math.max(10.0, critFreqHz);
    const wavelength = SPEED_OF_SOUND / f;
    const ka2 = (2.0 * Math.max(1e-4, surfaceAreaM2)) / (wavelength * wavelength);
    const subCritical = (f / fc) * (ka2 / (1.0 + ka2)) + 0.06 * Math.sqrt(Math.min(1.0, f / fc));
    const oddBoost = (modeIndex & 1) === 0 ? 1.0 : 0.72;
    return clamp(subCritical * oddBoost, 0.015, 1.0);
}

/**
 * Exact closed-form exponential step for a single damped modal oscillator:
 *   M q̈ + C q̇ + K q = F  (constant F over substep h)
 *
 * Unconditionally stable for all h > 0 and all omega_n > 0.
 * Exact machine-precision frequency omega_d = omega_n * sqrt(1 - zeta^2) and
 * envelope decay exp(-zeta * omega_n * h) for free ring-down (F = 0).
 */
function stepExactModalOscillator(mode, forceN, h) {
    const M = mode.M;
    const K = mode.K;
    const C = mode.C;
    const wn = mode.omega;
    const zeta = mode.zeta;
    const qEq = forceN / K;

    const u0 = mode.q - qEq;
    const v0 = mode.v;

    if (u0 === 0 && v0 === 0 && forceN === 0) {
        mode.a = 0;
        return;
    }

    let u1;
    let v1;

    if (zeta < 0.999999) {
        const alpha = zeta * wn;
        const wd = mode.omegaD;
        const decay = Math.exp(-alpha * h);
        const theta = wd * h;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        const alphaOverWd = alpha / wd;

        u1 = decay * (u0 * (c + alphaOverWd * s) + v0 * (s / wd));
        v1 = decay * (-u0 * ((wn * wn) / wd) * s + v0 * (c - alphaOverWd * s));
    } else if (zeta <= 1.000001) {
        // Critically damped
        const decay = Math.exp(-wn * h);
        const c1 = u0;
        const c2 = v0 + wn * u0;
        u1 = decay * (c1 + c2 * h);
        v1 = decay * (c2 - wn * (c1 + c2 * h));
    } else {
        // Overdamped
        const disc = wn * Math.sqrt(zeta * zeta - 1.0);
        const r1 = -zeta * wn + disc;
        const r2 = -zeta * wn - disc;
        const c1 = (v0 - r2 * u0) / (r1 - r2);
        const c2 = u0 - c1;
        const e1 = Math.exp(r1 * h);
        const e2 = Math.exp(r2 * h);
        u1 = c1 * e1 + c2 * e2;
        v1 = c1 * r1 * e1 + c2 * r2 * e2;
    }

    const q1 = qEq + u1;
    mode.q = q1;
    mode.v = v1;
    mode.a = (forceN - C * v1 - K * q1) / M;
}

/**
 * Smooth C1 soft limiter: exact unity linear gain for |x| <= 0.80, smoothly saturates < 0.98.
 */
function softLimit(x) {
    const ax = Math.abs(x);
    if (ax <= 0.8) return x;
    const knee = 0.18;
    const clipped = 0.8 + knee * Math.tanh((ax - 0.8) / knee);
    return x >= 0 ? clipped : -clipped;
}

// ============================================================================
// StructuralVibrationEngine
// ============================================================================

export class StructuralVibrationEngine {
    constructor(options = {}) {
        this.sampleRate = options.sampleRate ?? 48000;
        this.seed = options.seed ?? 1337;
        this.radiationScale = options.radiationScale ?? 1.0;
        this.time = 0.0;

        /** @type {Map<string, object>} */
        this.structures = new Map();
        /** @type {Map<string, object>} */
        this.actuators = new Map();
    }

    /**
     * Register an elastic physical structure (robot arm link, gantry beam, chassis plate).
     * Derives modal mass M_k, stiffness K_k, damping C_k, and radiation efficiency sigma_k(omega)
     * directly from physical geometry + `MATERIALS`.
     */
    registerStructure(id, config = {}) {
        if (!id || typeof id !== 'string') {
            throw new Error('registerStructure requires a non-empty string id');
        }

        const {
            material = 'aluminum_6061',
            lengthM = 0.35,
            widthM = 0.06,
            thicknessM = 0.03,
            massKg = null,
            nModes = 6,
            position = [0, 0, 0],
            parentId = null,
            couplingGain = 0.25,
            geometry = 'beam',
            boundary = geometry === 'plate' ? 'simply_supported' : 'cantilever',
            dampingMultiplier = 1.0,
            modeAxes = null,
        } = config;

        if (!(lengthM > 0 && widthM > 0 && thicknessM > 0)) {
            throw new Error(`Structure "${id}" requires positive lengthM, widthM, and thicknessM`);
        }

        const resolvedMat = resolveMaterialSpec(material);
        if (!resolvedMat) {
            throw new Error(
                `Structure "${id}" has unknown material "${String(material)}". ` +
                `Use a key in MATERIALS (${Object.keys(MATERIALS).join(', ')}) or a known grade alias.`
            );
        }

        const matProps = resolvedMat.props;
        const volume = lengthM * widthM * thicknessM;
        const computedMassKg = massKg !== null && massKg !== undefined && massKg > 0
            ? Number(massKg)
            : matProps.density * volume;
        const effectiveDensity = computedMassKg / volume;

        const E = matProps.youngsModulus;
        const nu = matProps.poissonRatio ?? 0.3;
        const lossFactor = Math.max(1e-5, (matProps.lossFactor ?? 0.003) * Math.max(1e-3, dampingMultiplier));

        // Critical coincidence frequency for acoustic radiation efficiency
        const D = (E * Math.pow(thicknessM, 3)) / (12.0 * (1.0 - nu * nu));
        const arealMass = effectiveDensity * thicknessM;
        const critFreqHz = ((SPEED_OF_SOUND * SPEED_OF_SOUND) / TAU) * Math.sqrt(arealMass / Math.max(1e-18, D));
        const surfaceAreaM2 = geometry === 'plate'
            ? lengthM * widthM
            : 2.0 * lengthM * (widthM + thicknessM);

        let rawModes;
        if (geometry === 'plate') {
            const gridDim = Math.max(2, Math.ceil(Math.sqrt(nModes)) + 1);
            rawModes = plateModes({
                length: lengthM,
                width: widthM,
                thickness: thicknessM,
                density: effectiveDensity,
                youngsModulus: E,
                poissonRatio: nu,
                lossFactor,
                maxM: gridDim,
                maxN: gridDim,
                boundary,
            }).slice(0, nModes);
        } else {
            // Euler-Bernoulli beam: derive bending modes from real cross-section A, I
            const area = widthM * thicknessM;
            const inertia = (widthM * Math.pow(thicknessM, 3)) / 12.0;
            rawModes = beamModes({
                length: lengthM,
                area,
                inertia,
                density: effectiveDensity,
                youngsModulus: E,
                lossFactor,
                nModes,
                boundary,
            });
        }

        const modes = rawModes.map((m, idx) => {
            const M = Math.max(1e-6, m.effectiveMass);
            const omega = m.omega ?? (TAU * m.freq);
            const K = M * omega * omega;
            const zeta = clamp(m.dampingRatio ?? (0.5 * lossFactor), 1e-6, 0.999);
            const C = 2.0 * zeta * Math.sqrt(K * M);
            const omegaD = omega * Math.sqrt(Math.max(1e-9, 1.0 - zeta * zeta));
            const radiationEfficiency = computeRadiationEfficiency(m.freq, critFreqHz, surfaceAreaM2, idx);

            const rawAxis = Array.isArray(modeAxes?.[idx])
                ? modeAxes[idx]
                : DEFAULT_MODE_AXES[idx % DEFAULT_MODE_AXES.length];
            const axis = norm3(rawAxis);

            // Participation factor: fundamental bends most strongly under base/joint excitation
            const participation = 1.0 / Math.pow(idx + 1, 0.55);
            const tipPhi = 1.0;

            return {
                index: idx,
                label: m.label ?? `mode(${idx})`,
                M,
                C,
                K,
                freq: omega / TAU,
                omega,
                omegaD,
                zeta,
                decayRate: zeta * omega,
                radiationEfficiency,
                participation,
                tipPhi,
                axis,
                q: 0.0,
                v: 0.0,
                a: 0.0,
                // Continuous audio-rate synthesis states (decoupled from physics step)
                audioPhase: 0.0,
                audioEnv: 0.0,
            };
        });

        const structure = {
            id,
            spec: {
                material: resolvedMat.key,
                materialProps: { ...matProps },
                lengthM,
                widthM,
                thicknessM,
                massKg: computedMassKg,
                nModes: modes.length,
                geometry,
                boundary,
                dampingMultiplier,
                parentId: parentId ?? null,
                couplingGain: clamp(Number(couplingGain) || 0, 0, 0.95),
            },
            position: [Number(position[0]) || 0, Number(position[1]) || 0, Number(position[2]) || 0],
            parentId: parentId ?? null,
            couplingGain: clamp(Number(couplingGain) || 0, 0, 0.95),
            surfaceAreaM2,
            critFreqHz,
            modes,
            lastActuatorFreqHz: 0.0,
        };

        this.structures.set(id, structure);
        return structure;
    }

    /**
     * Register an arbitrary elastic 3D tetrahedral mesh or 1D Euler-Bernoulli beam mesh
     * using exact generalized FEM modal extraction (`K phi_i = omega_i^2 M phi_i`).
     *
     * Integrates directly alongside existing analytical structures: participates in
     * `stepStructures`, `stepActuators`, `exciteStructure`, `exciteMeshNode`,
     * `endEffectorPerturbation`, `renderActuatorAudio`, and `ModalAcousticEngine` export.
     */
    registerGeneralizedMeshStructure(id, spec = {}) {
        if (!id || typeof id !== 'string') {
            throw new Error('registerGeneralizedMeshStructure requires a non-empty string id');
        }

        const {
            material = 'steel_s235',
            meshType = (spec.vertices && spec.tets) ? 'tet' : (spec.K && spec.M ? 'matrices' : 'beam'),
            vertices = null,
            tets = null,
            fixedVertexIndices = [],
            fixedDofs = null,
            massLumping = false,
            lengthM = spec.length ?? 0.35,
            widthM = spec.width ?? 0.06,
            thicknessM = spec.height ?? 0.03,
            segments = 10,
            boundary = 'cantilever',
            K: customK = null,
            M: customM = null,
            freeDofs: customFreeDofs = null,
            totalDofs: customTotalDofs = null,
            dofsPerNode: customDofsPerNode = null,
            nModes = spec.numModes ?? 6,
            dampingAlpha = 0.0,
            dampingBeta = 0.0,
            modalDampingRatio = null,
            dampingMultiplier = 1.0,
            position = [0, 0, 0],
            parentId = null,
            couplingGain = 0.25,
            senseNodeIndex = null,
            exciteNodeIndex = null,
            bendingAxis = [0, 0, 1],
            surfaceAreaM2: explicitSurfaceAreaM2 = null,
            integrator = 'exact_exponential',
        } = spec;

        const resolvedMat = resolveMaterialSpec(material);
        const matProps = resolvedMat
            ? resolvedMat.props
            : {
                youngsModulus: spec.youngsModulus ?? MATERIALS.steel_s235.youngsModulus,
                poissonRatio: spec.poissonRatio ?? MATERIALS.steel_s235.poissonRatio,
                density: spec.density ?? MATERIALS.steel_s235.density,
                lossFactor: spec.lossFactor ?? MATERIALS.steel_s235.lossFactor,
            };

        const E = typeof spec.youngsModulus === 'number' && spec.youngsModulus > 0
            ? spec.youngsModulus
            : matProps.youngsModulus;
        const nu = typeof spec.poissonRatio === 'number'
            ? spec.poissonRatio
            : (matProps.poissonRatio ?? 0.3);
        const rho = typeof spec.density === 'number' && spec.density > 0
            ? spec.density
            : matProps.density;
        const lossFactor = Math.max(
            1e-5,
            ((typeof spec.lossFactor === 'number' ? spec.lossFactor : (matProps.lossFactor ?? 0.003))) *
            Math.max(1e-3, dampingMultiplier)
        );

        let fem;
        if (meshType === 'matrices' || (customK && customM)) {
            const nFree = customK.length;
            const dpn = customDofsPerNode ?? 3;
            fem = {
                K: customK,
                M: customM,
                freeDofs: customFreeDofs ? Int32Array.from(customFreeDofs) : Int32Array.from({ length: nFree }, (_, i) => i),
                totalDofs: customTotalDofs ?? nFree,
                nFree,
                nVertices: Math.ceil((customTotalDofs ?? nFree) / dpn),
                dofsPerNode: dpn,
                totalVolume: lengthM * widthM * thicknessM,
                totalMass: rho * lengthM * widthM * thicknessM,
            };
        } else if (meshType === 'tet') {
            fem = buildTetMeshMatrices({
                vertices,
                tets,
                youngsModulus: E,
                poissonRatio: nu,
                density: rho,
                fixedVertexIndices,
                fixedDofs,
                massLumping,
            });
        } else {
            fem = buildBeamMeshMatrices({
                length: lengthM,
                width: widthM,
                height: thicknessM,
                segments,
                youngsModulus: E,
                density: rho,
                boundary,
            });
        }

        const useRayleigh = (dampingAlpha > 0 || dampingBeta > 0) && modalDampingRatio === null;
        const effModalDamping = useRayleigh
            ? null
            : (modalDampingRatio !== null ? modalDampingRatio : 0.5 * lossFactor);

        const eig = solveGeneralizedEigenmodes({
            K: fem.K,
            M: fem.M,
            numModes: Math.min(nModes, fem.nFree),
            dampingAlpha: useRayleigh ? dampingAlpha : 0.0,
            dampingBeta: useRayleigh ? dampingBeta : 0.0,
            modalDampingRatio: effModalDamping,
            skipRigidBodyModes: true,
        });

        const nNodes = fem.nVertices ?? fem.nNodes ?? Math.max(1, Math.floor(fem.totalDofs / fem.dofsPerNode));
        const defaultNode = Math.max(0, nNodes - 1);
        const sNode = senseNodeIndex !== null && senseNodeIndex !== undefined
            ? clamp(senseNodeIndex | 0, 0, nNodes - 1)
            : defaultNode;
        const eNode = exciteNodeIndex !== null && exciteNodeIndex !== undefined
            ? clamp(exciteNodeIndex | 0, 0, nNodes - 1)
            : sNode;

        // Build global DOF -> free DOF inverse map for fast nodal mode-shape extraction
        const globalToFree = new Int32Array(fem.totalDofs).fill(-1);
        for (let j = 0; j < fem.freeDofs.length; j++) {
            globalToFree[fem.freeDofs[j]] = j;
        }

        const charThick = Math.max(1e-4, Math.min(thicknessM, widthM));
        const D = (E * Math.pow(charThick, 3)) / (12.0 * (1.0 - nu * nu));
        const arealMass = rho * charThick;
        const critFreqHz = ((SPEED_OF_SOUND * SPEED_OF_SOUND) / TAU) * Math.sqrt(arealMass / Math.max(1e-18, D));
        const surfaceAreaM2 = explicitSurfaceAreaM2 !== null && explicitSurfaceAreaM2 > 0
            ? Number(explicitSurfaceAreaM2)
            : (meshType === 'tet'
                ? Math.max(1e-4, 6.0 * Math.pow(Math.max(1e-9, fem.totalVolume), 2 / 3))
                : 2.0 * lengthM * (widthM + thicknessM));

        const bendDir = norm3(bendingAxis);
        const radEffArr = new Float64Array(eig.nModes);

        const modes = [];
        for (let k = 0; k < eig.nModes; k++) {
            const omega = eig.omegas[k];
            const freq = eig.frequenciesHz[k];
            const zeta = clamp(eig.dampingRatios[k], 0.0, 0.999);
            // M-orthonormalized generalized coordinates: M_k = 1, K_k = omega_k^2, C_k = 2 zeta_k omega_k
            const M = 1.0;
            const K = omega * omega;
            const C = 2.0 * zeta * omega;
            const omegaD = omega * Math.sqrt(Math.max(1e-9, 1.0 - zeta * zeta));
            const radiationEfficiency = computeRadiationEfficiency(freq, critFreqHz, surfaceAreaM2, k);
            radEffArr[k] = radiationEfficiency;

            const phi = eig.modeShapes[k];
            let phiSqSum = 0.0;
            for (let j = 0; j < phi.length; j++) phiSqSum += phi[j] * phi[j];
            const surfacePhi = phi.length > 0 ? Math.sqrt(phiSqSum / phi.length) : 1.0;

            let tipPhi;
            let axis;
            let participation;

            if (fem.dofsPerNode === 3) {
                const sb = 3 * sNode;
                const sx = globalToFree[sb] >= 0 ? phi[globalToFree[sb]] : 0.0;
                const sy = globalToFree[sb + 1] >= 0 ? phi[globalToFree[sb + 1]] : 0.0;
                const sz = globalToFree[sb + 2] >= 0 ? phi[globalToFree[sb + 2]] : 0.0;
                const sNorm = Math.hypot(sx, sy, sz);
                tipPhi = sNorm > 1e-12 ? sNorm : surfacePhi;
                axis = sNorm > 1e-12 ? [sx / sNorm, sy / sNorm, sz / sNorm] : DEFAULT_MODE_AXES[k % DEFAULT_MODE_AXES.length];

                const eb = 3 * eNode;
                const ex = globalToFree[eb] >= 0 ? phi[globalToFree[eb]] : 0.0;
                const ey = globalToFree[eb + 1] >= 0 ? phi[globalToFree[eb + 1]] : 0.0;
                const ez = globalToFree[eb + 2] >= 0 ? phi[globalToFree[eb + 2]] : 0.0;
                const eNorm = Math.hypot(ex, ey, ez);
                participation = eNorm > 1e-12 ? eNorm : surfacePhi;
            } else {
                const swIdx = globalToFree[2 * sNode];
                const sw = swIdx >= 0 ? phi[swIdx] : 0.0;
                tipPhi = Math.abs(sw) > 1e-12 ? Math.abs(sw) : surfacePhi;
                const sign = sw < 0 ? -1.0 : 1.0;
                axis = [bendDir[0] * sign, bendDir[1] * sign, bendDir[2] * sign];

                const ewIdx = globalToFree[2 * eNode];
                const ew = ewIdx >= 0 ? Math.abs(phi[ewIdx]) : 0.0;
                participation = ew > 1e-12 ? ew : surfacePhi;
            }

            modes.push({
                index: k,
                label: `fem_${meshType}(${k})`,
                M,
                C,
                K,
                freq,
                omega,
                omegaD,
                zeta,
                decayRate: zeta * omega,
                radiationEfficiency,
                participation,
                tipPhi,
                surfacePhi,
                axis,
                q: 0.0,
                v: 0.0,
                a: 0.0,
                audioPhase: 0.0,
                audioEnv: 0.0,
            });
        }

        const femModel = new GeneralizedModalElastodynamics({
            omegas: eig.omegas,
            modeShapes: eig.modeShapes,
            dampingRatios: eig.dampingRatios,
            freeDofs: fem.freeDofs,
            totalDofs: fem.totalDofs,
            dofsPerNode: fem.dofsPerNode,
            integrator,
            radiationEfficiency: radEffArr,
            surfaceAreaM2,
        });

        const structure = {
            id,
            kind: 'generalized_fem',
            spec: {
                kind: 'generalized_fem',
                meshType,
                material: resolvedMat ? resolvedMat.key : 'custom',
                materialProps: { youngsModulus: E, poissonRatio: nu, density: rho, lossFactor },
                lengthM,
                widthM,
                thicknessM,
                segments,
                boundary,
                massKg: fem.totalMass,
                totalVolume: fem.totalVolume,
                nModes: modes.length,
                dofsPerNode: fem.dofsPerNode,
                nFree: fem.nFree,
                totalDofs: fem.totalDofs,
                senseNodeIndex: sNode,
                exciteNodeIndex: eNode,
                bendingAxis: [...bendDir],
                dampingAlpha,
                dampingBeta,
                modalDampingRatio,
                dampingMultiplier,
                integrator,
                parentId: parentId ?? null,
                couplingGain: clamp(Number(couplingGain) || 0, 0, 0.95),
                // Preserve mesh geometry for deterministic save/load when provided
                vertices: meshType === 'tet' ? vertices : null,
                tets: meshType === 'tet' ? tets : null,
                fixedVertexIndices: meshType === 'tet' ? Array.from(fixedVertexIndices ?? []) : null,
                massLumping: Boolean(massLumping),
            },
            position: [Number(position[0]) || 0, Number(position[1]) || 0, Number(position[2]) || 0],
            parentId: parentId ?? null,
            couplingGain: clamp(Number(couplingGain) || 0, 0, 0.95),
            surfaceAreaM2,
            critFreqHz,
            modes,
            femModel,
            femEigenmodes: eig,
            globalToFree,
            lastActuatorFreqHz: 0.0,
        };

        this.structures.set(id, structure);
        return structure;
    }

    _syncFemModel(structure) {
        if (!structure?.femModel) return;
        const model = structure.femModel;
        for (let k = 0; k < structure.modes.length && k < model.nModes; k++) {
            model.q[k] = structure.modes[k].q;
            model.qDot[k] = structure.modes[k].v;
            model.qDDot[k] = structure.modes[k].a;
        }
        model.time = this.time;
    }

    /**
     * Apply a localized nodal impulse (3D vector `[Jx, Jy, Jz]` for tet meshes or scalar `J`
     * for beam meshes) directly to node `nodeIndex` of a generalized FEM structure via exact
     * modal projection `delta qDot_k = phi_k(nodeIndex) . J`.
     */
    exciteMeshNode(structureId, nodeIndex, impulse, { durationS = 0 } = {}) {
        const s = this.structures.get(structureId);
        if (!s || !s.femModel) return;

        const dpn = s.femModel.dofsPerNode;
        const fullImpulse = new Float64Array(s.femModel.totalDofs);
        const base = (nodeIndex | 0) * dpn;

        if (Array.isArray(impulse) || ArrayBuffer.isView(impulse)) {
            for (let c = 0; c < dpn && c < impulse.length; c++) {
                if (base + c >= 0 && base + c < fullImpulse.length) {
                    fullImpulse[base + c] = Number(impulse[c]) || 0.0;
                }
            }
        } else if (Number.isFinite(impulse)) {
            if (base >= 0 && base < fullImpulse.length) {
                fullImpulse[base] = Number(impulse);
            }
        }

        const modalImp = s.femModel.projectToModal(fullImpulse);
        const cutoffHz = durationS > 0 ? 0.45 / durationS : Infinity;

        for (let k = 0; k < s.modes.length; k++) {
            const m = s.modes[k];
            const lpf = Number.isFinite(cutoffHz)
                ? 1.0 / (1.0 + (m.freq / cutoffHz) * (m.freq / cutoffHz))
                : 1.0;
            m.v += (modalImp[k] * lpf) / m.M;
            m.a = (-m.C * m.v - m.K * m.q) / m.M;
        }
        this._syncFemModel(s);
    }

    /**
     * Read full physical nodal displacement, velocity, acceleration, energy, and acoustic
     * radiation state for a generalized FEM structure.
     */
    getMeshNodalState(structureId) {
        const s = this.structures.get(structureId);
        if (!s || !s.femModel) return null;
        this._syncFemModel(s);
        return {
            displacement: s.femModel.getDisplacement(true),
            velocity: s.femModel.getVelocity(true),
            acceleration: s.femModel.getAcceleration(true),
            senseNode: s.femModel.getNodeState(s.spec.senseNodeIndex),
            energy: s.femModel.getEnergy(),
            acousticRadiation: s.femModel.getAcousticRadiation(),
        };
    }

    /**
     * Export extracted modes of any registered structure (analytical or generalized FEM)
     * in `ModalAcousticEngine.registerBody`-compatible descriptor format.
     */
    exportModalAcousticModes(structureId) {
        const s = this.structures.get(structureId);
        if (!s) return [];
        const totalMass = s.spec?.massKg ?? 1.0;
        return s.modes.map((m, idx) => {
            const effMass = s.kind === 'generalized_fem'
                ? Math.max(1e-6, 1.0 / Math.max(1e-12, (m.surfacePhi ?? 1.0) * (m.surfacePhi ?? 1.0)))
                : m.M;
            return {
                kind: s.kind === 'generalized_fem' ? 'fem_modal' : (s.spec?.geometry ?? 'beam'),
                index: idx,
                label: m.label,
                freq: m.freq,
                omega: m.omega,
                dampingRatio: m.zeta,
                decayRate: m.decayRate,
                effectiveMass: Math.min(effMass, Math.max(totalMass * 10, effMass)),
                gain: m.radiationEfficiency / Math.sqrt(idx + 1),
                radiationEfficiency: m.radiationEfficiency,
                modeShape: () => 1.0,
                modeShapeNormalized: () => 1.0,
            };
        });
    }

    /**
     * Register a physical servo / harmonic-drive actuator coupled to a structural link.
     */
    registerActuator(id, config = {}) {
        if (!id || typeof id !== 'string') {
            throw new Error('registerActuator requires a non-empty string id');
        }

        const {
            structureId,
            gearRatio = 80,
            gearTeeth = 24,
            polePairs = 7,
            pwmCarrierHz = 16000,
            ratedTorqueNm = 40,
            backlashRad = 0.0008,
            position = null,
            forceArmM = 0.05,
        } = config;

        if (!structureId || !this.structures.has(structureId)) {
            throw new Error(`registerActuator("${id}") references unknown structureId "${structureId}"`);
        }

        const structure = this.structures.get(structureId);
        const pos = position
            ? [Number(position[0]) || 0, Number(position[1]) || 0, Number(position[2]) || 0]
            : [...structure.position];

        const actuator = {
            id,
            structureId,
            gearRatio: Math.max(1e-3, Number(gearRatio)),
            gearTeeth: Math.max(1, Number(gearTeeth)),
            polePairs: Math.max(1, Number(polePairs)),
            pwmCarrierHz: Math.max(100, Number(pwmCarrierHz)),
            ratedTorqueNm: Math.max(1e-3, Number(ratedTorqueNm)),
            backlashRad: Math.max(0, Number(backlashRad)),
            forceArmM: Math.max(0.005, Number(forceArmM)),
            position: pos,

            // Live physics states
            torqueNm: 0.0,
            velocityRadS: 0.0,
            currentA: 0.0,
            prevTorqueNm: 0.0,
            prevVelocityRadS: 0.0,
            hasStepped: false,

            // Mechanical forcing phases (integrated inside physics substeps)
            phaseMesh: 0.0,
            phaseCog: 0.0,
            phaseHold: 0.0,

            // Live acoustic target parameters (set by stepActuators, read by renderActuatorAudio)
            fMesh: 0.0,
            fCog: 0.0,
            fHold: 0.0,
            targetMeshAmp: 0.0,
            targetCogAmp: 0.0,
            targetHoldAmp: 0.0,
            targetPwmAmp: 0.0,

            // Continuous audio-rate oscillator & envelope states
            audioPhaseMesh: 0.0,
            audioPhaseCog: 0.0,
            audioPhaseHold: 0.0,
            audioPhasePwm: 0.0,
            envMesh: 0.0,
            envCog: 0.0,
            envHold: 0.0,
            envPwm: 0.0,
            backlashTransient: 0.0,
            backlashPhase: 0.0,
        };

        this.actuators.set(id, actuator);
        return actuator;
    }

    /**
     * Directly set a mode's displacement q (m) and velocity v (m/s).
     * Useful for analytical modal verification and boundary condition initialization.
     */
    setModalState(structureId, modeIndex, q = 0.0, v = 0.0) {
        const s = this.structures.get(structureId);
        if (!s || modeIndex < 0 || modeIndex >= s.modes.length) return;
        const m = s.modes[modeIndex];
        m.q = Number(q) || 0;
        m.v = Number(v) || 0;
        m.a = (-m.C * m.v - m.K * m.q) / m.M;
        this._syncFemModel(s);
    }

    /**
     * Apply a physical mechanical impulse J (N·s) to a registered structure,
     * exciting its elastic modes proportionally to participation / modeIndex.
     * Optional `durationS > 0` applies Hertzian contact-pulse spectral rolloff
     * `1 / (1 + (f_k / f_cut)^2)` with `f_cut = 0.45 / durationS`.
     */
    exciteStructure(structureId, impulseNs, { modeIndex = null, direction = null, durationS = 0 } = {}) {
        const s = this.structures.get(structureId);
        if (!s || !Number.isFinite(impulseNs) || impulseNs === 0) return;

        const dir = Array.isArray(direction) ? norm3(direction) : null;
        const cutoffHz = durationS > 0 ? 0.45 / durationS : Infinity;
        for (let k = 0; k < s.modes.length; k++) {
            if (modeIndex !== null && k !== modeIndex) continue;
            const m = s.modes[k];
            const dirProj = dir ? Math.abs(dot3(m.axis, dir)) : 1.0;
            const w = modeIndex !== null ? 1.0 : m.participation * dirProj;
            const lpf = Number.isFinite(cutoffHz)
                ? 1.0 / (1.0 + (m.freq / cutoffHz) * (m.freq / cutoffHz))
                : 1.0;
            m.v += (impulseNs * w * lpf) / m.M;
            m.a = (-m.C * m.v - m.K * m.q) / m.M;
        }
        this._syncFemModel(s);
    }

    /**
     * Advance all registered structures freely (or with optional external modal forces)
     * by `dt` seconds using exact exponential integration and passive inter-link coupling.
     */
    stepStructures(dt, externalForcesByStructure = null) {
        if (!(dt > 0) || !Number.isFinite(dt)) return;

        const structs = Array.from(this.structures.values());
        if (structs.length === 0) {
            this.time += dt;
            return;
        }

        // Check if any parent-child coupling exists to decide whether sub-stepping is needed
        let hasCoupling = false;
        let maxOmega = 0;
        for (let i = 0; i < structs.length; i++) {
            const s = structs[i];
            if (s.parentId && this.structures.has(s.parentId) && s.couplingGain > 0) {
                hasCoupling = true;
            }
            for (let k = 0; k < s.modes.length; k++) {
                if (s.modes[k].omega > maxOmega) maxOmega = s.modes[k].omega;
            }
        }

        const nSub = hasCoupling
            ? clamp(Math.ceil((dt * maxOmega) / (Math.PI * 2) * 8), 1, 64)
            : 1;
        const h = dt / nSub;

        for (let sub = 0; sub < nSub; sub++) {
            this._stepAllStructuresOnce(structs, h, externalForcesByStructure, hasCoupling);
        }
        this.time += dt;
    }

    _stepAllStructuresOnce(structs, h, externalForcesByStructure, hasCoupling) {
        // Precompute passive inter-link interface forces if coupling is present.
        // Interface damping force F_if = c_if * (v_parent - v_child) is strictly passive:
        //   P_if = F_if · (v_child - v_parent) = -c_if * ||v_parent - v_child||^2 <= 0.
        let couplingForces = null;
        if (hasCoupling) {
            couplingForces = new Map();
            const vel3 = new Map();
            for (let i = 0; i < structs.length; i++) {
                const s = structs[i];
                let vx = 0, vy = 0, vz = 0;
                for (let k = 0; k < s.modes.length; k++) {
                    const m = s.modes[k];
                    const mv = m.tipPhi * m.v;
                    vx += mv * m.axis[0];
                    vy += mv * m.axis[1];
                    vz += mv * m.axis[2];
                }
                vel3.set(s.id, [vx, vy, vz]);
                couplingForces.set(s.id, [0, 0, 0]);
            }

            for (let i = 0; i < structs.length; i++) {
                const child = structs[i];
                if (!child.parentId || !(child.couplingGain > 0)) continue;
                const parent = this.structures.get(child.parentId);
                if (!parent) continue;

                const g = child.couplingGain;
                const vp = vel3.get(parent.id);
                const vc = vel3.get(child.id);
                const dvx = vp[0] - vc[0];
                const dvy = vp[1] - vc[1];
                const dvz = vp[2] - vc[2];
                if (dvx === 0 && dvy === 0 && dvz === 0) continue;

                // Characteristic mechanical impedance Z = sqrt(K_0 * M_0)
                const zp = parent.modes.length > 0 ? Math.sqrt(parent.modes[0].K * parent.modes[0].M) : 0;
                const zc = child.modes.length > 0 ? Math.sqrt(child.modes[0].K * child.modes[0].M) : 0;
                const cIf = g * 0.12 * Math.min(zp, zc);

                const fx = cIf * dvx;
                const fy = cIf * dvy;
                const fz = cIf * dvz;

                const fc = couplingForces.get(child.id);
                fc[0] += fx;
                fc[1] += fy;
                fc[2] += fz;

                const fp = couplingForces.get(parent.id);
                fp[0] -= fx;
                fp[1] -= fy;
                fp[2] -= fz;
            }
        }

        for (let i = 0; i < structs.length; i++) {
            const s = structs[i];
            const extArr = externalForcesByStructure ? externalForcesByStructure.get(s.id) : null;
            const cplVec = couplingForces ? couplingForces.get(s.id) : null;

            for (let k = 0; k < s.modes.length; k++) {
                const m = s.modes[k];
                let fTotal = extArr ? (extArr[k] ?? 0.0) : 0.0;
                if (cplVec) {
                    const fCpl = (cplVec[0] * m.axis[0] + cplVec[1] * m.axis[1] + cplVec[2] * m.axis[2]) * m.participation;
                    fTotal += fCpl;
                }
                stepExactModalOscillator(m, fTotal, h);
            }
            if (s.femModel) this._syncFemModel(s);
        }
    }

    /**
     * Step all coupled actuators and structural modal ODEs by `dt` seconds given real
     * simulated actuator states `{ id, torqueNm, velocityRadS, currentA, position }`.
     *
     * @param {Array<object>|Map<string,object>|Record<string,object>} actuatorStates
     * @param {number} dt Timestep in seconds
     */
    stepActuators(actuatorStates, dt) {
        if (!(dt > 0) || !Number.isFinite(dt)) return;

        // Normalize incoming actuatorStates into a lookup map
        const stateById = new Map();
        if (Array.isArray(actuatorStates)) {
            for (let i = 0; i < actuatorStates.length; i++) {
                const st = actuatorStates[i];
                if (st && typeof st.id === 'string') stateById.set(st.id, st);
            }
        } else if (actuatorStates instanceof Map) {
            for (const [id, st] of actuatorStates.entries()) {
                stateById.set(id, st);
            }
        } else if (actuatorStates && typeof actuatorStates === 'object') {
            for (const [id, st] of Object.entries(actuatorStates)) {
                stateById.set(id, st);
            }
        }

        // 1. Update actuator states, detect backlash reversals, and prepare excitation parameters
        const activeActuators = [];
        let maxExcitationFreqHz = 0.0;

        for (const act of this.actuators.values()) {
            const st = stateById.get(act.id);
            const torqueNm = st && Number.isFinite(st.torqueNm) ? Number(st.torqueNm) : 0.0;
            const velocityRadS = st && Number.isFinite(st.velocityRadS) ? Number(st.velocityRadS) : 0.0;
            const nominalKt = act.ratedTorqueNm / 10.0; // ~10 A at rated torque
            const currentA = st && Number.isFinite(st.currentA)
                ? Number(st.currentA)
                : (torqueNm === 0 ? 0.0 : torqueNm / nominalKt);

            if (st && Array.isArray(st.position) && st.position.length >= 3) {
                act.position = [Number(st.position[0]) || 0, Number(st.position[1]) || 0, Number(st.position[2]) || 0];
            }

            const prevVel = act.velocityRadS;
            const prevTorque = act.torqueNm;
            const wasStepped = act.hasStepped;

            act.prevVelocityRadS = prevVel;
            act.prevTorqueNm = prevTorque;
            act.torqueNm = torqueNm;
            act.velocityRadS = velocityRadS;
            act.currentA = currentA;
            act.hasStepped = true;

            const absTorque = Math.abs(torqueNm);
            const absVel = Math.abs(velocityRadS);
            const absCurrent = Math.abs(currentA);

            // Exact idle check: unpowered & motionless -> exact 0 excitation and 0 sound
            if (absTorque === 0 && absVel === 0 && absCurrent === 0) {
                act.fMesh = 0.0;
                act.fCog = 0.0;
                act.fHold = 0.0;
                act.targetMeshAmp = 0.0;
                act.targetCogAmp = 0.0;
                act.targetHoldAmp = 0.0;
                act.targetPwmAmp = 0.0;
                continue;
            }

            const omegaMotor = act.gearRatio * absVel;
            const fMesh = (act.gearTeeth * omegaMotor) / TAU;
            const fCog = (2.0 * act.polePairs * omegaMotor) / TAU;
            const fHold = absVel < 1e-4 ? 120.0 : 0.0;

            const torqueNorm = absTorque / act.ratedTorqueNm;
            const currentNorm = absCurrent / 10.0;
            const staticToothForceN = absTorque / act.forceArmM;
            const ratedToothForceN = act.ratedTorqueNm / act.forceArmM;

            // 1a. Gear-mesh dynamic force amplitude (loaded gears vibrate & whine louder as |tau| and |omega| rise)
            // Typical precision harmonic/planetary transmission error: ~1.5% of static tooth load
            let meshForceN = 0.0;
            let targetMeshAmp = 0.0;
            if (absVel > 1e-6) {
                const speedScale = 0.35 + 0.65 * Math.min(2.5, absVel / 1.0);
                meshForceN = (0.015 * staticToothForceN + 0.0015 * ratedToothForceN) * speedScale;
                const loadAcoustic = 0.14 + 0.86 * Math.min(2.0, torqueNorm);
                const speedAcoustic = (absVel / (absVel + 0.18)) * (0.65 + 0.35 * Math.min(2.5, absVel));
                targetMeshAmp = 0.09 * loadAcoustic * speedAcoustic;
            }

            // 1b. Electromagnetic cogging / commutation torque ripple (~0.5% of static tooth load)
            let cogForceN = 0.0;
            let targetCogAmp = 0.0;
            if (absVel > 1e-6) {
                const speedScale = 0.35 + 0.65 * Math.min(2.5, absVel / 1.0);
                cogForceN = (0.005 * staticToothForceN + 0.0025 * ratedToothForceN * currentNorm) * speedScale;
                const loadAcoustic = 0.12 + 0.88 * Math.min(2.0, 0.7 * torqueNorm + 0.3 * currentNorm);
                const speedAcoustic = absVel / (absVel + 0.15);
                targetCogAmp = 0.028 * loadAcoustic * speedAcoustic;
            }

            // 1c. Static holding current-loop ripple (when torque > 0 while velocity == 0)
            let holdForceN = 0.0;
            let targetHoldAmp = 0.0;
            if (absVel <= 1e-6 && (absTorque > 0 || absCurrent > 0)) {
                holdForceN = 0.0025 * (staticToothForceN + 0.3 * ratedToothForceN * currentNorm);
                targetHoldAmp = 0.015 * Math.min(2.0, 0.7 * torqueNorm + 0.3 * currentNorm);
            }

            // 1d. High-frequency PWM inverter whine proportional to motor current
            const targetPwmAmp = absCurrent > 0
                ? 0.004 * Math.min(2.0, currentNorm)
                : 0.0;

            // 1e. Bearing / backlash impact impulse on velocity sign reversal (Hertzian tooth contact ~1.5 ms)
            if (wasStepped && act.backlashRad > 0) {
                const reversed = (prevVel > 1e-4 && velocityRadS < -1e-4) ||
                    (prevVel < -1e-4 && velocityRadS > 1e-4);
                if (reversed) {
                    const deltaTorque = Math.abs(torqueNm - prevTorque);
                    const deltaVel = Math.abs(velocityRadS - prevVel);
                    const backlashScale = clamp(act.backlashRad / 0.0008, 0.1, 10.0);
                    const impulseNs = backlashScale * (
                        0.03 * ((deltaTorque + 0.5 * absTorque) / act.forceArmM) * Math.min(dt, 0.02) +
                        0.008 * deltaVel
                    );
                    if (impulseNs > 0) {
                        this.exciteStructure(act.structureId, impulseNs, { durationS: 0.0015 });
                        act.backlashTransient = Math.min(
                            0.25,
                            act.backlashTransient + 0.035 * backlashScale * (0.3 + Math.min(2.0, (deltaTorque + absTorque) / act.ratedTorqueNm))
                        );
                    }
                }
            }

            act.fMesh = fMesh;
            act.fCog = fCog;
            act.fHold = fHold;
            act.targetMeshAmp = targetMeshAmp;
            act.targetCogAmp = targetCogAmp;
            act.targetHoldAmp = targetHoldAmp;
            act.targetPwmAmp = targetPwmAmp;

            const mechFreq = Math.max(fMesh * 2.0, fCog, fHold);
            if (mechFreq > maxExcitationFreqHz) maxExcitationFreqHz = mechFreq;

            activeActuators.push({
                act,
                fMesh,
                fCog,
                fHold,
                meshForceN,
                cogForceN,
                holdForceN,
            });

            const struct = this.structures.get(act.structureId);
            if (struct && fMesh > 0) {
                struct.lastActuatorFreqHz = fMesh;
            }
        }

        // 2. Sub-step coupled modal elastodynamics so harmonic forcing is Nyquist-resolved
        const structs = Array.from(this.structures.values());
        let hasCoupling = false;
        for (let i = 0; i < structs.length; i++) {
            const s = structs[i];
            if (s.parentId && this.structures.has(s.parentId) && s.couplingGain > 0) {
                hasCoupling = true;
                break;
            }
        }

        const effectiveMaxFreq = Math.min(maxExcitationFreqHz, 4000.0);
        const nSub = activeActuators.length > 0
            ? clamp(Math.ceil(dt * Math.max(effectiveMaxFreq, 60.0) * 16.0), 1, 256)
            : (hasCoupling ? 8 : 1);
        const h = dt / nSub;

        // Pre-build parent/children adjacency for kinematic force transmission
        const childrenByParent = new Map();
        for (let i = 0; i < structs.length; i++) {
            const s = structs[i];
            if (s.parentId && this.structures.has(s.parentId)) {
                let list = childrenByParent.get(s.parentId);
                if (!list) {
                    list = [];
                    childrenByParent.set(s.parentId, list);
                }
                list.push(s);
            }
        }

        const modalForces = new Map();
        for (let i = 0; i < structs.length; i++) {
            modalForces.set(structs[i].id, new Float64Array(structs[i].modes.length));
        }

        const addForceToStructure = (structId, scalarForce) => {
            if (scalarForce === 0) return;
            const s = this.structures.get(structId);
            if (!s) return;
            const arr = modalForces.get(structId);
            for (let k = 0; k < s.modes.length; k++) {
                arr[k] += scalarForce * s.modes[k].participation;
            }
        };

        for (let sub = 0; sub < nSub; sub++) {
            // Zero modal force accumulators
            for (const arr of modalForces.values()) arr.fill(0.0);

            // Evaluate continuous harmonic actuator forces at midpoint of substep
            for (let i = 0; i < activeActuators.length; i++) {
                const item = activeActuators[i];
                const act = item.act;

                const dPhaseMesh = TAU * item.fMesh * h;
                const dPhaseCog = TAU * item.fCog * h;
                const dPhaseHold = TAU * item.fHold * h;

                const pMeshMid = act.phaseMesh + 0.5 * dPhaseMesh;
                const pCogMid = act.phaseCog + 0.5 * dPhaseCog;
                const pHoldMid = act.phaseHold + 0.5 * dPhaseHold;

                let fAct = 0.0;
                if (item.meshForceN > 0) {
                    fAct += item.meshForceN * (
                        Math.sin(pMeshMid) +
                        0.30 * Math.sin(2.0 * pMeshMid) +
                        0.10 * Math.sin(3.0 * pMeshMid)
                    );
                }
                if (item.cogForceN > 0) {
                    fAct += item.cogForceN * Math.sin(pCogMid);
                }
                if (item.holdForceN > 0) {
                    fAct += item.holdForceN * Math.sin(pHoldMid);
                }

                act.phaseMesh = (act.phaseMesh + dPhaseMesh) % TAU;
                act.phaseCog = (act.phaseCog + dPhaseCog) % TAU;
                act.phaseHold = (act.phaseHold + dPhaseHold) % TAU;

                // Apply excitation to host structure
                addForceToStructure(act.structureId, fAct);

                // Propagate dynamic reaction / base excitation to immediate parent & children
                const host = this.structures.get(act.structureId);
                if (host) {
                    if (host.parentId && host.couplingGain > 0) {
                        addForceToStructure(host.parentId, fAct * host.couplingGain);
                    }
                    const children = childrenByParent.get(host.id);
                    if (children) {
                        for (let c = 0; c < children.length; c++) {
                            const ch = children[c];
                            if (ch.couplingGain > 0) {
                                addForceToStructure(ch.id, fAct * ch.couplingGain);
                            }
                        }
                    }
                }
            }

            this._stepAllStructuresOnce(structs, h, modalForces, hasCoupling);
        }

        this.time += dt;
    }

    /**
     * Bidirectional mechanical feedback: compute live 3D end-effector structural
     * displacement, velocity, acceleration, phase-invariant RMS displacement (µm),
     * and dominant vibrational frequency directly from modal coordinates (q_k, q̇_k, q̈_k).
     */
    endEffectorPerturbation(structureId) {
        const s = this.structures.get(structureId);
        if (!s) {
            return {
                deltaPosM: [0, 0, 0],
                deltaVelMps: [0, 0, 0],
                accelMps2: [0, 0, 0],
                rmsDispUm: 0.0,
                peakFreqHz: 0.0,
            };
        }

        let dx = 0, dy = 0, dz = 0;
        let vx = 0, vy = 0, vz = 0;
        let ax = 0, ay = 0, az = 0;
        let rmsSqSum = 0.0;
        let peakEnergy = 0.0;
        let peakFreqHz = 0.0;

        for (let k = 0; k < s.modes.length; k++) {
            const m = s.modes[k];
            const phi = m.tipPhi;
            const q = m.q;
            const v = m.v;
            const a = m.a;

            if (q === 0 && v === 0 && a === 0) continue;

            const pq = phi * q;
            const pv = phi * v;
            const pa = phi * a;

            dx += pq * m.axis[0];
            dy += pq * m.axis[1];
            dz += pq * m.axis[2];

            vx += pv * m.axis[0];
            vy += pv * m.axis[1];
            vz += pv * m.axis[2];

            ax += pa * m.axis[0];
            ay += pa * m.axis[1];
            az += pa * m.axis[2];

            // Phase-invariant modal RMS displacement: A_k^2 / 2 = 0.5 * (q^2 + (v / omega)^2)
            const vOverW = v / m.omega;
            rmsSqSum += 0.5 * phi * phi * (q * q + vOverW * vOverW);

            // Total modal mechanical energy E_k = 0.5 * K * q^2 + 0.5 * M * v^2
            const energy = 0.5 * (m.K * q * q + m.M * v * v);
            if (energy > peakEnergy) {
                peakEnergy = energy;
                peakFreqHz = m.freq;
            }
        }

        return {
            deltaPosM: [dx, dy, dz],
            deltaVelMps: [vx, vy, vz],
            accelMps2: [ax, ay, az],
            rmsDispUm: Math.sqrt(rmsSqSum) * 1e6,
            peakFreqHz: peakEnergy > 0 ? peakFreqHz : 0.0,
        };
    }

    _resolveListener(headEars) {
        const defaultPos = [0, 0, 1.5];
        const defaultFwd = [0, 1, 0];
        const defaultUp = [0, 0, 1];
        const earSpacing = headEars?.earSpacing ?? 0.17;

        let position = defaultPos;
        let forward = defaultFwd;
        let up = defaultUp;
        let right;

        if (headEars) {
            const leftEar = headEars.leftEar ?? headEars.left;
            const rightEar = headEars.rightEar ?? headEars.right;
            if (Array.isArray(leftEar) && Array.isArray(rightEar)) {
                position = [
                    0.5 * (leftEar[0] + rightEar[0]),
                    0.5 * (leftEar[1] + rightEar[1]),
                    0.5 * (leftEar[2] + rightEar[2]),
                ];
                right = headEars.right_dir ? norm3(headEars.right_dir) : norm3(sub3(rightEar, leftEar));
                up = headEars.up ? norm3(headEars.up) : defaultUp;
                forward = headEars.forward ? norm3(headEars.forward) : norm3(cross3(up, right));
            } else {
                position = headEars.position ?? headEars.head_pos ?? defaultPos;
                forward = norm3(headEars.forward ?? defaultFwd);
                up = norm3(headEars.up ?? defaultUp);
                right = headEars.right_dir ? norm3(headEars.right_dir) : norm3(cross3(forward, up));
            }
        } else {
            right = norm3(cross3(forward, up));
        }

        return {
            position,
            forward,
            up,
            right,
            headRadius: earSpacing * 0.5,
        };
    }

    _spatialGains(sourcePos, listener) {
        const delta = sub3(sourcePos, listener.position);
        const dist = Math.hypot(delta[0], delta[1], delta[2]);
        const dir = dist > 1e-6 ? [delta[0] / dist, delta[1] / dist, delta[2] / dist] : listener.forward;

        // Inverse-distance attenuation regularized at 0.15 m
        const distGain = 1.0 / Math.max(0.15, dist);
        const sinAz = clamp(dot3(dir, listener.right), -1.0, 1.0);

        const earDistL = Math.max(0.1, dist + listener.headRadius * sinAz);
        const earDistR = Math.max(0.1, dist - listener.headRadius * sinAz);
        const ildL = dist > 1e-6 ? dist / earDistL : 1.0;
        const ildR = dist > 1e-6 ? dist / earDistR : 1.0;

        // Smooth equal-power binaural pan (unity when centered: sinAz = 0 -> gainL = gainR = 1.0)
        const pan = 0.5 * (sinAz + 1.0);
        const panL = Math.cos(pan * Math.PI * 0.5) * Math.SQRT2 * 0.65 + 0.35;
        const panR = Math.sin(pan * Math.PI * 0.5) * Math.SQRT2 * 0.65 + 0.35;

        return {
            gainL: distGain * ildL * panL,
            gainR: distGain * ildR * panR,
        };
    }

    /**
     * Synthesize stereo/mono physical acoustic radiation from live actuator harmonics
     * (gear-mesh whine, cogging ripple, PWM carrier, backlash impacts) + coupled structural
     * modal velocities q̇_k(t) with smooth amplitude envelopes, distance attenuation, and
     * binaural panning.
     *
     * Strictly returns exact 0.0 RMS when all actuators & structures are idle/unpowered.
     *
     * @param {number} nSamples
     * @param {number} [sampleRate]
     * @param {object|null} [headEars]
     * @returns {{ left: Float32Array, right: Float32Array, mono: Float32Array }}
     */
    renderActuatorAudio(nSamples, sampleRate = this.sampleRate, headEars = null) {
        const left = new Float32Array(nSamples);
        const right = new Float32Array(nSamples);
        const mono = new Float32Array(nSamples);
        if (!(nSamples > 0)) return { left, right, mono };

        const fs = Math.max(1000, Number(sampleRate) || this.sampleRate);
        const dtSamp = 1.0 / fs;
        const nyquistGuard = 0.46 * fs;
        const envAlpha = 1.0 - Math.exp(-dtSamp / 0.0025); // 2.5 ms smooth click-free envelope
        const backlashDecay = Math.exp(-dtSamp / 0.014); // 14 ms metallic backlash click decay
        const listener = this._resolveListener(headEars);
        const radScale = this.radiationScale;

        let anySound = false;

        // 1. Actuator electromagnetic & gear-mesh acoustic radiation
        for (const act of this.actuators.values()) {
            const active =
                act.targetMeshAmp > 0 || act.envMesh > 1e-10 ||
                act.targetCogAmp > 0 || act.envCog > 1e-10 ||
                act.targetHoldAmp > 0 || act.envHold > 1e-10 ||
                act.targetPwmAmp > 0 || act.envPwm > 1e-10 ||
                act.backlashTransient > 1e-10;

            if (!active) {
                act.envMesh = 0.0;
                act.envCog = 0.0;
                act.envHold = 0.0;
                act.envPwm = 0.0;
                act.backlashTransient = 0.0;
                continue;
            }

            anySound = true;
            const { gainL, gainR } = this._spatialGains(act.position, listener);
            const gL = gainL * radScale;
            const gR = gainR * radScale;

            const host = this.structures.get(act.structureId);
            const clickFreq = host && host.modes.length > 0
                ? clamp(host.modes[0].freq * 2.2, 350.0, nyquistGuard)
                : 950.0;

            const fMesh = act.fMesh;
            const fCog = act.fCog;
            const fHold = act.fHold;
            const fPwm = act.pwmCarrierHz;

            const dMesh = (fMesh > 0 && fMesh < nyquistGuard) ? (TAU * fMesh * dtSamp) : 0.0;
            const useMesh2 = (2.0 * fMesh) < nyquistGuard;
            const useMesh3 = (3.0 * fMesh) < nyquistGuard;
            const dCog = (fCog > 0 && fCog < nyquistGuard) ? (TAU * fCog * dtSamp) : 0.0;
            const dHold = (fHold > 0 && fHold < nyquistGuard) ? (TAU * fHold * dtSamp) : 0.0;
            const dPwm = (fPwm > 0 && fPwm < nyquistGuard) ? (TAU * fPwm * dtSamp) : 0.0;
            const dClick = TAU * clickFreq * dtSamp;

            // Acoustic radiation efficiency coupling from host structural housing
            const hostRadBoost = host && host.modes.length > 0
                ? (0.65 + 0.35 * computeRadiationEfficiency(Math.max(fMesh, 100), host.critFreqHz, host.surfaceAreaM2, 0))
                : 1.0;

            let pMesh = act.audioPhaseMesh;
            let pCog = act.audioPhaseCog;
            let pHold = act.audioPhaseHold;
            let pPwm = act.audioPhasePwm;
            let pClick = act.backlashPhase;

            let eMesh = act.envMesh;
            let eCog = act.envCog;
            let eHold = act.envHold;
            let ePwm = act.envPwm;
            let bTrans = act.backlashTransient;

            const tMesh = act.targetMeshAmp * hostRadBoost;
            const tCog = act.targetCogAmp * hostRadBoost;
            const tHold = act.targetHoldAmp * hostRadBoost;
            const tPwm = act.targetPwmAmp;

            for (let n = 0; n < nSamples; n++) {
                eMesh += (tMesh - eMesh) * envAlpha;
                eCog += (tCog - eCog) * envAlpha;
                eHold += (tHold - eHold) * envAlpha;
                ePwm += (tPwm - ePwm) * envAlpha;

                let sample = 0.0;

                if (dMesh > 0 && eMesh > 1e-12) {
                    let meshWave = Math.sin(pMesh);
                    if (useMesh2) meshWave += 0.28 * Math.sin(2.0 * pMesh);
                    if (useMesh3) meshWave += 0.10 * Math.sin(3.0 * pMesh);
                    sample += eMesh * meshWave;
                    pMesh += dMesh;
                    if (pMesh >= TAU) pMesh -= TAU;
                }

                if (dCog > 0 && eCog > 1e-12) {
                    sample += eCog * Math.sin(pCog);
                    pCog += dCog;
                    if (pCog >= TAU) pCog -= TAU;
                }

                if (dHold > 0 && eHold > 1e-12) {
                    sample += eHold * (Math.sin(pHold) + 0.35 * Math.sin(2.0 * pHold));
                    pHold += dHold;
                    if (pHold >= TAU) pHold -= TAU;
                }

                if (dPwm > 0 && ePwm > 1e-12) {
                    sample += ePwm * Math.sin(pPwm);
                    pPwm += dPwm;
                    if (pPwm >= TAU) pPwm -= TAU;
                }

                if (bTrans > 1e-10) {
                    sample += bTrans * Math.sin(pClick);
                    bTrans *= backlashDecay;
                    pClick += dClick;
                    if (pClick >= TAU) pClick -= TAU;
                }

                left[n] += sample * gL;
                right[n] += sample * gR;
            }

            act.audioPhaseMesh = pMesh;
            act.audioPhaseCog = pCog;
            act.audioPhaseHold = pHold;
            act.audioPhasePwm = pPwm;
            act.backlashPhase = pClick;

            act.envMesh = (tMesh === 0 && eMesh < 1e-9) ? 0.0 : eMesh;
            act.envCog = (tCog === 0 && eCog < 1e-9) ? 0.0 : eCog;
            act.envHold = (tHold === 0 && eHold < 1e-9) ? 0.0 : eHold;
            act.envPwm = (tPwm === 0 && ePwm < 1e-9) ? 0.0 : ePwm;
            act.backlashTransient = bTrans < 1e-9 ? 0.0 : bTrans;
        }

        // 2. Coupled structural modal surface velocity acoustic radiation (sigma_k * sqrt(A) * q̇_k)
        for (const s of this.structures.values()) {
            let structHasEnergy = false;
            for (let k = 0; k < s.modes.length; k++) {
                const m = s.modes[k];
                if (m.q !== 0 || m.v !== 0 || m.audioEnv > 1e-10) {
                    structHasEnergy = true;
                    break;
                }
            }
            if (!structHasEnergy) continue;

            anySound = true;
            const { gainL, gainR } = this._spatialGains(s.position, listener);
            const gL = gainL * radScale;
            const gR = gainR * radScale;
            const areaScale = Math.sqrt(Math.max(1e-4, s.surfaceAreaM2));
            // Physical acoustic impedance scaling: p_rad ~ rho_air * c * sigma * v * sqrt(A) / (4*pi*r)
            const acousticCoeff = (AIR_DENSITY * SPEED_OF_SOUND / (4.0 * Math.PI)) * 0.004 * areaScale;

            for (let k = 0; k < s.modes.length; k++) {
                const m = s.modes[k];
                if (m.freq >= nyquistGuard) continue;

                const velAmp = (m.surfacePhi ?? 1.0) * Math.hypot(m.v, m.omega * m.q);
                const targetAmp = acousticCoeff * m.radiationEfficiency * velAmp;
                if (targetAmp <= 1e-12 && m.audioEnv <= 1e-12) {
                    m.audioEnv = 0.0;
                    continue;
                }

                const dPhase = m.omegaD * dtSamp;
                let phase = m.audioPhase;
                let env = m.audioEnv;

                for (let n = 0; n < nSamples; n++) {
                    env += (targetAmp - env) * envAlpha;
                    const sig = env * Math.sin(phase);
                    left[n] += sig * gL;
                    right[n] += sig * gR;
                    phase += dPhase;
                    if (phase >= TAU) phase -= TAU;
                }

                m.audioPhase = phase;
                m.audioEnv = (targetAmp === 0 && env < 1e-10) ? 0.0 : env;
            }
        }

        if (!anySound) {
            return { left, right, mono };
        }

        for (let n = 0; n < nSamples; n++) {
            const sL = softLimit(left[n]);
            const sR = softLimit(right[n]);
            left[n] = sL;
            right[n] = sR;
            mono[n] = 0.5 * (sL + sR);
        }

        return { left, right, mono };
    }

    /**
     * Plain-data JSON-serializable snapshot for deterministic checkpoint/restore.
     */
    save() {
        const structures = [];
        for (const s of this.structures.values()) {
            structures.push({
                id: s.id,
                spec: { ...s.spec, materialProps: { ...s.spec.materialProps } },
                position: [...s.position],
                lastActuatorFreqHz: s.lastActuatorFreqHz,
                modes: s.modes.map(m => ({
                    q: m.q,
                    v: m.v,
                    a: m.a,
                    audioPhase: m.audioPhase,
                    audioEnv: m.audioEnv,
                })),
            });
        }

        const actuators = [];
        for (const a of this.actuators.values()) {
            actuators.push({
                id: a.id,
                structureId: a.structureId,
                gearRatio: a.gearRatio,
                gearTeeth: a.gearTeeth,
                polePairs: a.polePairs,
                pwmCarrierHz: a.pwmCarrierHz,
                ratedTorqueNm: a.ratedTorqueNm,
                backlashRad: a.backlashRad,
                forceArmM: a.forceArmM,
                position: [...a.position],
                torqueNm: a.torqueNm,
                velocityRadS: a.velocityRadS,
                currentA: a.currentA,
                prevTorqueNm: a.prevTorqueNm,
                prevVelocityRadS: a.prevVelocityRadS,
                hasStepped: a.hasStepped,
                phaseMesh: a.phaseMesh,
                phaseCog: a.phaseCog,
                phaseHold: a.phaseHold,
                fMesh: a.fMesh,
                fCog: a.fCog,
                fHold: a.fHold,
                targetMeshAmp: a.targetMeshAmp,
                targetCogAmp: a.targetCogAmp,
                targetHoldAmp: a.targetHoldAmp,
                targetPwmAmp: a.targetPwmAmp,
                audioPhaseMesh: a.audioPhaseMesh,
                audioPhaseCog: a.audioPhaseCog,
                audioPhaseHold: a.audioPhaseHold,
                audioPhasePwm: a.audioPhasePwm,
                envMesh: a.envMesh,
                envCog: a.envCog,
                envHold: a.envHold,
                envPwm: a.envPwm,
                backlashTransient: a.backlashTransient,
                backlashPhase: a.backlashPhase,
            });
        }

        return {
            version: 1,
            sampleRate: this.sampleRate,
            seed: this.seed,
            radiationScale: this.radiationScale,
            time: this.time,
            structures,
            actuators,
        };
    }

    /**
     * Restore exact engine state from a plain-data snapshot created by `.save()`.
     */
    load(state) {
        if (!state || typeof state !== 'object') {
            throw new Error('StructuralVibrationEngine.load requires a valid snapshot object');
        }

        this.sampleRate = state.sampleRate ?? this.sampleRate;
        this.seed = state.seed ?? this.seed;
        this.radiationScale = state.radiationScale ?? this.radiationScale;
        this.time = Number(state.time) || 0.0;

        this.structures.clear();
        this.actuators.clear();

        for (const sSnap of (state.structures ?? [])) {
            const matArg = Object.prototype.hasOwnProperty.call(MATERIALS, sSnap.spec.material)
                ? sSnap.spec.material
                : { key: sSnap.spec.material, ...sSnap.spec.materialProps };

            let s;
            if (sSnap.spec.kind === 'generalized_fem') {
                s = this.registerGeneralizedMeshStructure(sSnap.id, {
                    material: matArg,
                    meshType: sSnap.spec.meshType,
                    vertices: sSnap.spec.vertices,
                    tets: sSnap.spec.tets,
                    fixedVertexIndices: sSnap.spec.fixedVertexIndices ?? [],
                    massLumping: Boolean(sSnap.spec.massLumping),
                    lengthM: sSnap.spec.lengthM,
                    widthM: sSnap.spec.widthM,
                    thicknessM: sSnap.spec.thicknessM,
                    segments: sSnap.spec.segments,
                    boundary: sSnap.spec.boundary,
                    nModes: sSnap.spec.nModes,
                    position: sSnap.position,
                    parentId: sSnap.spec.parentId,
                    couplingGain: sSnap.spec.couplingGain,
                    senseNodeIndex: sSnap.spec.senseNodeIndex,
                    exciteNodeIndex: sSnap.spec.exciteNodeIndex,
                    bendingAxis: sSnap.spec.bendingAxis,
                    dampingAlpha: sSnap.spec.dampingAlpha,
                    dampingBeta: sSnap.spec.dampingBeta,
                    modalDampingRatio: sSnap.spec.modalDampingRatio,
                    dampingMultiplier: sSnap.spec.dampingMultiplier,
                    integrator: sSnap.spec.integrator,
                });
            } else {
                s = this.registerStructure(sSnap.id, {
                    material: matArg,
                    lengthM: sSnap.spec.lengthM,
                    widthM: sSnap.spec.widthM,
                    thicknessM: sSnap.spec.thicknessM,
                    massKg: sSnap.spec.massKg,
                    nModes: sSnap.spec.nModes,
                    position: sSnap.position,
                    parentId: sSnap.spec.parentId,
                    couplingGain: sSnap.spec.couplingGain,
                    geometry: sSnap.spec.geometry,
                    boundary: sSnap.spec.boundary,
                    dampingMultiplier: sSnap.spec.dampingMultiplier,
                });
            }
            s.lastActuatorFreqHz = Number(sSnap.lastActuatorFreqHz) || 0.0;
            for (let k = 0; k < s.modes.length && k < (sSnap.modes?.length ?? 0); k++) {
                const ms = sSnap.modes[k];
                s.modes[k].q = Number(ms.q) || 0.0;
                s.modes[k].v = Number(ms.v) || 0.0;
                s.modes[k].a = Number(ms.a) || 0.0;
                s.modes[k].audioPhase = Number(ms.audioPhase) || 0.0;
                s.modes[k].audioEnv = Number(ms.audioEnv) || 0.0;
            }
            if (s.femModel) this._syncFemModel(s);
        }

        for (const aSnap of (state.actuators ?? [])) {
            const a = this.registerActuator(aSnap.id, {
                structureId: aSnap.structureId,
                gearRatio: aSnap.gearRatio,
                gearTeeth: aSnap.gearTeeth,
                polePairs: aSnap.polePairs,
                pwmCarrierHz: aSnap.pwmCarrierHz,
                ratedTorqueNm: aSnap.ratedTorqueNm,
                backlashRad: aSnap.backlashRad,
                forceArmM: aSnap.forceArmM,
                position: aSnap.position,
            });
            a.torqueNm = Number(aSnap.torqueNm) || 0.0;
            a.velocityRadS = Number(aSnap.velocityRadS) || 0.0;
            a.currentA = Number(aSnap.currentA) || 0.0;
            a.prevTorqueNm = Number(aSnap.prevTorqueNm) || 0.0;
            a.prevVelocityRadS = Number(aSnap.prevVelocityRadS) || 0.0;
            a.hasStepped = Boolean(aSnap.hasStepped);
            a.phaseMesh = Number(aSnap.phaseMesh) || 0.0;
            a.phaseCog = Number(aSnap.phaseCog) || 0.0;
            a.phaseHold = Number(aSnap.phaseHold) || 0.0;
            a.fMesh = Number(aSnap.fMesh) || 0.0;
            a.fCog = Number(aSnap.fCog) || 0.0;
            a.fHold = Number(aSnap.fHold) || 0.0;
            a.targetMeshAmp = Number(aSnap.targetMeshAmp) || 0.0;
            a.targetCogAmp = Number(aSnap.targetCogAmp) || 0.0;
            a.targetHoldAmp = Number(aSnap.targetHoldAmp) || 0.0;
            a.targetPwmAmp = Number(aSnap.targetPwmAmp) || 0.0;
            a.audioPhaseMesh = Number(aSnap.audioPhaseMesh) || 0.0;
            a.audioPhaseCog = Number(aSnap.audioPhaseCog) || 0.0;
            a.audioPhaseHold = Number(aSnap.audioPhaseHold) || 0.0;
            a.audioPhasePwm = Number(aSnap.audioPhasePwm) || 0.0;
            a.envMesh = Number(aSnap.envMesh) || 0.0;
            a.envCog = Number(aSnap.envCog) || 0.0;
            a.envHold = Number(aSnap.envHold) || 0.0;
            a.envPwm = Number(aSnap.envPwm) || 0.0;
            a.backlashTransient = Number(aSnap.backlashTransient) || 0.0;
            a.backlashPhase = Number(aSnap.backlashPhase) || 0.0;
        }
    }
}

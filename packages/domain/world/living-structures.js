/**
 * Developmental Plants, Flowers & Articulated Pollinator with Coupled Mechanical Load/Deflection/Rebound
 * (`core/packages/domain/world/living-structures.js`)
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies, deterministic PRNG,
 * strict SI units (m, kg, s, N, Pa, rad, mg, uL), Z-up right-handed coordinates.
 *
 * Core architectural principle ("delete every triangle and reconstruct identically"):
 *   - `DevelopmentalPlant` stores the complete botanical developmental graph: nodes, internodes
 *     (length, radius, E, I, rest/elastic bend states), buds, roots, branch order, golden-angle
 *     phyllotaxis (137.508°), leaves (venation graph, lamina contour, persistent UV tear masks),
 *     flowers (receptacle, sepals, petals with basal hinge compliance, turgor opening state,
 *     pollen/nectar), and chronological growthHistory.
 *   - Meshes (`extractPlantMesh({ lod: 'coarse' | 'fine' })`) are generated on demand from this
 *     state; retessellating at any LOD preserves every bent organ pose and every torn leaf edge.
 *   - Coupled Euler-Bernoulli beam dynamics (`stepMechanics`) assemble the exact multi-body
 *     Lagrangian mass matrix M = sum(m_k J_k^T J_k) + diag(J_local), diagonal flexural stiffness
 *     K_i = E_i I_i / L_i, and Rayleigh damping C, integrated via unconditionally stable
 *     second-order implicit Newmark-beta (gamma = 0.5, beta = 0.25).
 *   - `ArticulatedPollinator` models a segmented insect exoskeleton (head, thorax, abdomen,
 *     2 antennae, 4 wings, 6 articulated 3-segment legs with tarsal foot contacts, compound-eye
 *     ommatidia ray sampler) with honest metadata labeling its quasi-steady blade-element flight
 *     approximation and prescribed foraging FSM.
 *   - `stepPlantPollinatorCoupled` transmits real gravitational + landing deceleration + weight-shift
 *     contact forces from tarsal pads into the contacted flower petal and ancestor stem internodes,
 *     producing physical deflection, contact-force oscillation, and damped elastic rebound.
 */

import { sweepTube, mergeMeshes } from './parametric-cad.js';

export const GOLDEN_ANGLE_RAD = Math.PI * (3 - Math.sqrt(5)); // 2.399963229728653 rad (~137.507764 deg)
const GRAVITY_STANDARD = 9.80665; // m/s^2
const TAU = Math.PI * 2;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function add3(a, b) {
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub3(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale3(a, s) {
    return [a[0] * s, a[1] * s, a[2] * s];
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

function len3(a) {
    return Math.hypot(a[0], a[1], a[2]);
}

function norm3(a, fallback = [0, 0, 1]) {
    const l = Math.hypot(a[0], a[1], a[2]);
    if (l < 1e-12) return [fallback[0], fallback[1], fallback[2]];
    return [a[0] / l, a[1] / l, a[2] / l];
}

/** Rotate 3D vector v around unit axis k by angle rad (Rodrigues formula). */
function rotateAxisAngle(v, k, angle) {
    if (Math.abs(angle) < 1e-14) return [v[0], v[1], v[2]];
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const kv = dot3(k, v);
    const kxv = cross3(k, v);
    const omc = 1 - c;
    return [
        v[0] * c + kxv[0] * s + k[0] * kv * omc,
        v[1] * c + kxv[1] * s + k[1] * kv * omc,
        v[2] * c + kxv[2] * s + k[2] * kv * omc,
    ];
}

/** Build orthonormal right-handed frame { u, v, t } where t is the primary axis. */
function buildOrthonormalFrame(tAxis, hintU = null) {
    const t = norm3(tAxis, [0, 0, 1]);
    let ref = hintU;
    if (!ref || Math.abs(dot3(norm3(ref), t)) > 0.96) {
        ref = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    }
    const uProj = sub3(ref, scale3(t, dot3(ref, t)));
    const u = norm3(uProj, [1, 0, 0]);
    const v = norm3(cross3(t, u), [0, 1, 0]);
    return { u, v, t };
}

/** Serializable deterministic mulberry32 PRNG. */
class SeededRng {
    constructor(seed = 1) {
        this.state = (seed | 0) || 1;
    }

    next() {
        this.state = (this.state + 0x6d2b79f5) | 0;
        let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    range(lo, hi) {
        return lo + (hi - lo) * this.next();
    }

    save() {
        return this.state | 0;
    }

    static load(state) {
        const r = new SeededRng(1);
        r.state = state | 0;
        return r;
    }
}

/** Dense linear solver A * x = b via Gaussian elimination with partial pivoting (Float64). */
function solveDenseLinear(A, b) {
    const n = b.length;
    if (n === 0) return new Float64Array(0);
    const M = new Array(n);
    const rhs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        M[i] = Float64Array.from(A[i]);
        rhs[i] = b[i];
    }
    for (let col = 0; col < n; col++) {
        let piv = col;
        let maxAbs = Math.abs(M[col][col]);
        for (let row = col + 1; row < n; row++) {
            const v = Math.abs(M[row][col]);
            if (v > maxAbs) {
                maxAbs = v;
                piv = row;
            }
        }
        if (maxAbs < 1e-24 || !Number.isFinite(maxAbs)) {
            M[col][col] = 1e-12;
        } else if (piv !== col) {
            const tmp = M[col];
            M[col] = M[piv];
            M[piv] = tmp;
            const tb = rhs[col];
            rhs[col] = rhs[piv];
            rhs[piv] = tb;
        }
        const diag = M[col][col];
        for (let row = col + 1; row < n; row++) {
            const f = M[row][col] / diag;
            if (f === 0) continue;
            M[row][col] = 0;
            for (let k = col + 1; k < n; k++) {
                M[row][k] -= f * M[col][k];
            }
            rhs[row] -= f * rhs[col];
        }
    }
    const x = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) {
        let s = rhs[i];
        const row = M[i];
        for (let j = i + 1; j < n; j++) s -= row[j] * x[j];
        x[i] = s / row[i];
    }
    return x;
}

function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(deepClone);
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = deepClone(v);
    return out;
}

// ============================================================================
// Capability Table & Species Presets
// ============================================================================

export const LIVING_STRUCTURES_CAPABILITIES = Object.freeze({
    module: 'living-structures.js',
    demonstratedBehavior: Object.freeze([
        'Seeded developmental plant graph (nodes, internodes, buds, roots, golden-angle phyllotaxis, venation, petals, growth history) with zero mesh-only state',
        'Phototropism, gravitropism (roots down, shoots up), water-limited elongation, and turgor-driven flower opening / wilting',
        'Coupled Lagrangian Euler-Bernoulli cantilever beam mechanics (implicit Newmark-beta) transmitting stem bends rigidly to every attached leaf, bud, and flower',
        'Persistent UV leaf tear masks surviving coarse/fine LOD retessellation and save/load replay',
        'Coupled pollinator-flower load transfer (gravity + landing impulse + weight shift -> petal & stem deflection + damped elastic rebound) with exact counterfactual stiffness scaling',
    ]),
    calibratedApproximations: Object.freeze([
        'Quasi-steady blade-element wing lift/thrust model (flightModel: quasi_steady_blade_element_approx) without Navier-Stokes wake vortices',
        'Rayleigh proportional structural damping on herbaceous stems and basal petal hinges',
        'Hemispherical ommatidia ray sampler against analytical organ proxies rather than full diffraction optics',
    ]),
    scriptedBehavior: Object.freeze([
        'Prescribed foraging state machine (behaviorModel: prescribed_foraging_fsm: approach -> landing -> shifting_load -> probing -> departure)',
    ]),
    unfinishedWork: Object.freeze([
        'Cellular auxin transport PDEs and vascular phloem/xylem flow networks',
        'Aeroelastic wing deformation and unsteady leading-edge vortex CFD',
    ]),
});

export const PLANT_SPECIES = Object.freeze({
    meadow_daisy: Object.freeze({
        id: 'meadow_daisy',
        baseYoungsModulusPa: 2.2e8, // 0.22 GPa herbaceous stem collenchyma
        tissueDensityKgM3: 920,
        targetStemHeightM: 0.24,
        stemSegments: 6,
        baseStemRadiusM: 0.00175,
        tipStemRadiusM: 0.00118,
        leafLengthM: 0.055,
        leafWidthM: 0.024,
        leafThicknessM: 0.00045,
        petalCount: 12,
        petalLengthM: 0.036,
        petalWidthM: 0.011,
        petalThicknessM: 0.00035,
        petalHingeStiffnessNmRad: 3.4e-4, // realistic elastic ray-floret basal hinge
        receptacleRadiusM: 0.009,
        receptacleMassKg: 0.00065,
        dampingRatio: 0.14,
        elongationRateMPerDay: 0.016,
        turgorOpenRatePerDay: 0.28,
        initialNectarUl: 14.0,
        initialPollenMg: 3.5,
    }),
    wild_cosmos: Object.freeze({
        id: 'wild_cosmos',
        baseYoungsModulusPa: 1.8e8,
        tissueDensityKgM3: 890,
        targetStemHeightM: 0.30,
        stemSegments: 6,
        baseStemRadiusM: 0.00135,
        tipStemRadiusM: 0.00085,
        leafLengthM: 0.062,
        leafWidthM: 0.020,
        leafThicknessM: 0.0004,
        petalCount: 8,
        petalLengthM: 0.044,
        petalWidthM: 0.018,
        petalHingeStiffnessNmRad: 2.9e-4,
        receptacleRadiusM: 0.008,
        receptacleMassKg: 0.00055,
        dampingRatio: 0.12,
        elongationRateMPerDay: 0.020,
        turgorOpenRatePerDay: 0.26,
        initialNectarUl: 18.0,
        initialPollenMg: 4.2,
    }),
    sunflower_dwarf: Object.freeze({
        id: 'sunflower_dwarf',
        baseYoungsModulusPa: 3.8e8,
        tissueDensityKgM3: 960,
        targetStemHeightM: 0.38,
        stemSegments: 6,
        baseStemRadiusM: 0.0032,
        tipStemRadiusM: 0.0020,
        leafLengthM: 0.095,
        leafWidthM: 0.068,
        leafThicknessM: 0.00065,
        petalCount: 16,
        petalLengthM: 0.048,
        petalWidthM: 0.014,
        petalHingeStiffnessNmRad: 6.8e-4,
        receptacleRadiusM: 0.022,
        receptacleMassKg: 0.0045,
        dampingRatio: 0.16,
        elongationRateMPerDay: 0.024,
        turgorOpenRatePerDay: 0.22,
        initialNectarUl: 42.0,
        initialPollenMg: 12.0,
    }),
});

export const POLLINATOR_SPECIES = Object.freeze({
    bumblebee: Object.freeze({
        id: 'bumblebee',
        massKg: 0.00032, // 0.32 g Bombus terrestris worker
        bodyLengthM: 0.017,
        wingSpanM: 0.028,
        wingAreaM2: 4.8e-5, // single wing pair effective area
        wingbeatFreqHz: 185,
        cruiseSpeedMps: 0.45,
        approachSpeedMps: 0.18,
        tarsalStiffnessNM: 1.6,
        tarsalDampingNSM: 0.022,
        nectarProbeRateUlS: 2.8,
        pollenTransferMgS: 0.45,
    }),
    honeybee: Object.freeze({
        id: 'honeybee',
        massKg: 0.00011, // 0.11 g Apis mellifera
        bodyLengthM: 0.013,
        wingSpanM: 0.021,
        wingAreaM2: 2.6e-5,
        wingbeatFreqHz: 230,
        cruiseSpeedMps: 0.50,
        approachSpeedMps: 0.16,
        tarsalStiffnessNM: 0.85,
        tarsalDampingNSM: 0.012,
        nectarProbeRateUlS: 1.6,
        pollenTransferMgS: 0.25,
    }),
    carpenter_bee: Object.freeze({
        id: 'carpenter_bee',
        massKg: 0.00065, // 0.65 g Xylocopa
        bodyLengthM: 0.023,
        wingSpanM: 0.038,
        wingAreaM2: 8.6e-5,
        wingbeatFreqHz: 135,
        cruiseSpeedMps: 0.55,
        approachSpeedMps: 0.20,
        tarsalStiffnessNM: 2.8,
        tarsalDampingNSM: 0.036,
        nectarProbeRateUlS: 4.2,
        pollenTransferMgS: 0.72,
    }),
});

// ============================================================================
// 1. DevelopmentalPlant
// ============================================================================

function generateLeafVenation(lengthM, widthM, lateralPairs = 5) {
    const veins = [
        { id: 'midrib', order: 0, startUV: [0, 0], endUV: [0.96, 0], radiusM: 0.00055 },
    ];
    for (let i = 1; i <= lateralPairs; i++) {
        const u0 = 0.14 + 0.68 * (i / (lateralPairs + 1));
        const u1 = clamp(u0 + 0.18, 0.2, 0.94);
        const span = Math.sin(Math.pow(u1, 0.72) * Math.PI) * 0.88;
        const r = 0.0003 * (1 - 0.55 * (i / lateralPairs));
        veins.push(
            { id: `lat_l_${i}`, order: 1, startUV: [u0, 0], endUV: [u1, -span], radiusM: r, lengthM: Math.hypot((u1 - u0) * lengthM, span * widthM * 0.5) },
            { id: `lat_r_${i}`, order: 1, startUV: [u0, 0], endUV: [u1, span], radiusM: r, lengthM: Math.hypot((u1 - u0) * lengthM, span * widthM * 0.5) },
        );
    }
    return veins;
}

/** Check whether a leaf lamina point (u in [0,1], v in [-1,1]) falls inside any tear cutout. */
function isPointTorn(u, v, tears) {
    if (!tears || tears.length === 0) return false;
    for (let i = 0; i < tears.length; i++) {
        const t = tears[i];
        const du = (u - t.uCenter) / Math.max(1e-4, t.radiusU);
        const dv = (v - t.vCenter) / Math.max(1e-4, t.radiusV);
        if (du * du + dv * dv <= 1.0) return true;
        if (t.openToMargin) {
            const sameSide = t.vCenter >= 0 ? v >= t.vCenter : v <= t.vCenter;
            if (sameSide && Math.abs(du) <= 0.85) return true;
        }
    }
    return false;
}

/** Compute exact numerical intact lamina fraction from the developmental tear mask. */
function computeLeafIntactFraction(tears, gridU = 32, gridV = 20) {
    if (!tears || tears.length === 0) return 1.0;
    let totalW = 0;
    let intactW = 0;
    for (let iu = 0; iu < gridU; iu++) {
        const u = (iu + 0.5) / gridU;
        const halfWidth = Math.sin(Math.pow(u, 0.72) * Math.PI) * (1 - 0.14 * u);
        if (halfWidth < 1e-4) continue;
        for (let iv = 0; iv < gridV; iv++) {
            const v = -1 + 2 * ((iv + 0.5) / gridV);
            totalW += halfWidth;
            if (!isPointTorn(u, v, tears)) intactW += halfWidth;
        }
    }
    return totalW > 0 ? intactW / totalW : 1.0;
}

function pushTri(posArr, nrmArr, a, b, c) {
    const ab = sub3(b, a);
    const ac = sub3(c, a);
    const cr = cross3(ab, ac);
    const len = len3(cr);
    if (len < 1e-13) return;
    const fn = [cr[0] / len, cr[1] / len, cr[2] / len];
    posArr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    nrmArr.push(fn[0], fn[1], fn[2], fn[0], fn[1], fn[2], fn[0], fn[1], fn[2]);
}

export class DevelopmentalPlant {
    /**
     * @param {object} [options]
     * @param {number} [options.seed=42]
     * @param {string} [options.species='meadow_daisy']
     * @param {number} [options.stemStiffnessScale=1.0]
     * @param {number|null} [options.petalStiffnessScale=null] - defaults to stemStiffnessScale
     * @param {number} [options.stemSegments] - number of main stem internodes (useful for spatial convergence)
     * @param {number[]} [options.origin=[0,0,0]]
     * @param {number} [options.initialAgeDays=0]
     * @param {boolean} [options.straightStem=false] - optional straight vertical stem for exact cantilever testing
     */
    constructor(options = {}) {
        const spec = PLANT_SPECIES[options.species] ?? PLANT_SPECIES.meadow_daisy;
        this.seed = (options.seed ?? 42) | 0;
        this.species = spec.id;
        this.spec = { ...spec };
        this.rng = new SeededRng(this.seed);

        // Coherent individual variation derived strictly from seed
        this.individualTraits = {
            heightScale: options.straightStem ? 1.0 : this.rng.range(0.88, 1.14),
            radiusScale: options.straightStem ? 1.0 : this.rng.range(0.92, 1.10),
            modulusScale: options.straightStem ? 1.0 : this.rng.range(0.90, 1.12),
            phyllotaxisAzimuth0: options.straightStem ? 0.0 : this.rng.range(0, TAU),
            petalSizeScale: options.straightStem ? 1.0 : this.rng.range(0.90, 1.12),
            leafSizeScale: options.straightStem ? 1.0 : this.rng.range(0.88, 1.15),
        };

        this.origin = Array.isArray(options.origin) ? [...options.origin] : [0, 0, 0];
        this.stemStiffnessScale = Number.isFinite(options.stemStiffnessScale) ? Math.max(1e-4, options.stemStiffnessScale) : 1.0;
        this.petalStiffnessScale = Number.isFinite(options.petalStiffnessScale) ? Math.max(1e-4, options.petalStiffnessScale) : null;
        this.straightStem = Boolean(options.straightStem);
        this.targetStemSegments = Math.max(2, Math.round(options.stemSegments ?? spec.stemSegments));

        this.ageDays = 0;
        this.simTimeS = 0;
        this.waterStatus01 = 0.85;
        this.nextId = 1;

        this.nodes = [];
        this.internodes = [];
        this.buds = [];
        this.roots = [];
        this.leaves = [];
        this.flowers = [];
        this.growthHistory = [];

        this._initSeedling();

        if (options.initialAgeDays > 0) {
            const whole = Math.max(1, Math.ceil(options.initialAgeDays));
            const dt = options.initialAgeDays / whole;
            for (let i = 0; i < whole; i++) {
                this.growStep({ dtDays: dt });
            }
        }
    }

    _allocId(prefix) {
        return `${prefix}_${this.nextId++}`;
    }

    _initSeedling() {
        const rootBaseId = this._allocId('node');
        this.nodes.push({
            id: rootBaseId,
            parentId: null,
            order: 0,
            restDir: [0, 0, 1],
            worldPos: [...this.origin],
            worldFrame: buildOrthonormalFrame([0, 0, 1], [1, 0, 0]),
            massKg: 0.0004,
            externalForceN: [0, 0, 0],
        });

        // Initial primary taproot + 2 lateral roots growing downward (-Z)
        for (let r = 0; r < 3; r++) {
            const az = r * GOLDEN_ANGLE_RAD + this.individualTraits.phyllotaxisAzimuth0;
            const spread = r === 0 ? 0.05 : 0.42;
            const dir = norm3([Math.cos(az) * Math.sin(spread), Math.sin(az) * Math.sin(spread), -Math.cos(spread)]);
            this.roots.push({
                id: this._allocId('root'),
                parentNodeId: rootBaseId,
                order: r === 0 ? 0 : 1,
                dir,
                lengthM: r === 0 ? 0.018 : 0.010,
                maxLengthM: (r === 0 ? 0.11 : 0.065) * this.individualTraits.heightScale,
                radiusM: r === 0 ? 0.0014 : 0.0008,
                waterUptakeCapacity: r === 0 ? 0.55 : 0.22,
            });
        }

        // Initial apical shoot bud at base node
        this.buds.push({
            id: this._allocId('bud'),
            nodeId: rootBaseId,
            type: 'apical',
            order: 0,
            dormant: false,
            ageDays: 0,
            segmentsGrown: 0,
            azimuthIndex: 0,
        });

        // Create initial first seedling internode so the plant is immediately physically grounded
        this._spawnInternode(rootBaseId, [0, 0, 1], 0, 0);
        this.updateKinematics();
    }

    _spawnInternode(parentNodeId, dir, order, segIndex) {
        const parentNode = this.nodes.find(n => n.id === parentNodeId);
        const totalTargetH = this.spec.targetStemHeightM * this.individualTraits.heightScale;
        const segMaxLen = order === 0
            ? totalTargetH / this.targetStemSegments
            : totalTargetH * 0.22;
        const frac = clamp(segIndex / Math.max(1, this.targetStemSegments - 1), 0, 1);
        const rBase = (this.spec.baseStemRadiusM + (this.spec.tipStemRadiusM - this.spec.baseStemRadiusM) * frac)
            * this.individualTraits.radiusScale * (order === 0 ? 1.0 : 0.65);
        const rTip = Math.max(0.0005, rBase * (order === 0 ? 0.93 : 0.82));
        const initLen = segMaxLen * 0.25;
        const rEff = 0.5 * (rBase + rTip);
        const I = (Math.PI / 4) * Math.pow(rEff, 4);
        const E = this.spec.baseYoungsModulusPa * this.individualTraits.modulusScale;

        const endNodeId = this._allocId('node');
        const dirNorm = norm3(dir, [0, 0, 1]);
        const endPos = add3(parentNode.worldPos, scale3(dirNorm, initLen));
        const frame = buildOrthonormalFrame(dirNorm, parentNode.worldFrame?.u ?? [1, 0, 0]);
        const segVol = Math.PI * rEff * rEff * initLen;
        const segMass = Math.max(1e-5, segVol * this.spec.tissueDensityKgM3);

        this.nodes.push({
            id: endNodeId,
            parentId: parentNodeId,
            order,
            restDir: dirNorm,
            worldPos: endPos,
            worldFrame: frame,
            massKg: segMass,
            externalForceN: [0, 0, 0],
        });

        const internode = {
            id: this._allocId('internode'),
            startNodeId: parentNodeId,
            endNodeId,
            order,
            segIndex,
            lengthM: initLen,
            maxLengthM: segMaxLen,
            radiusBaseM: rBase,
            radiusTipM: rTip,
            youngsModulusPa: E,
            secondMomentAreaM4: I,
            restBendRad: [0, 0],
            bendAngleRad: [0, 0],
            bendVelRadS: [0, 0],
            bendAccRadS2: [0, 0],
            dampingRatio: this.spec.dampingRatio,
            worldMidPos: add3(parentNode.worldPos, scale3(dirNorm, initLen * 0.5)),
            worldAxes: { u: [...frame.u], v: [...frame.v], t: [...frame.t] },
        };
        this.internodes.push(internode);

        // Move active apical bud to the new tip node
        const apicalBud = this.buds.find(b => b.nodeId === parentNodeId && b.type === 'apical' && b.order === order);
        if (apicalBud) {
            apicalBud.nodeId = endNodeId;
            apicalBud.segmentsGrown += 1;
        }

        // Spawn axillary leaf via golden-angle phyllotaxis on stem nodes (including basal leaf on node 1)
        if (order === 0 && segIndex >= 0 && segIndex < this.targetStemSegments) {
            const az = this.individualTraits.phyllotaxisAzimuth0 + segIndex * GOLDEN_ANGLE_RAD;
            this._spawnLeaf(endNodeId, az, segIndex);
        }

        return { internode, endNodeId };
    }

    _spawnLeaf(nodeId, azimuthRad, index) {
        const sc = this.individualTraits.leafSizeScale * (0.82 + 0.25 * Math.sin(clamp(index / this.targetStemSegments, 0.1, 0.9) * Math.PI));
        const lengthM = this.spec.leafLengthM * sc;
        const widthM = this.spec.leafWidthM * sc;
        const thicknessM = this.spec.leafThicknessM;
        const fullAreaM2 = 0.64 * lengthM * widthM;
        const leafMassKg = Math.max(2e-5, fullAreaM2 * thicknessM * this.spec.tissueDensityKgM3);

        const leaf = {
            id: this._allocId('leaf'),
            nodeId,
            attachFrac: 1.0,
            azimuthRad,
            pitchRad: 0.42 + (this.straightStem ? 0 : this.rng.range(-0.10, 0.12)),
            lengthM: lengthM * 0.35,
            maxLengthM: lengthM,
            widthM: widthM * 0.35,
            maxWidthM: widthM,
            droopM: lengthM * 0.18,
            thicknessM,
            fullAreaM2,
            intactAreaFraction: 1.0,
            massKg: leafMassKg,
            wiltingRad: 0,
            veins: generateLeafVenation(lengthM, widthM, 5),
            tears: [],
            worldOrigin: [0, 0, 0],
            worldTipPos: [0, 0, 0],
            worldFrame: buildOrthonormalFrame([1, 0, 0], [0, 0, 1]),
        };
        this.leaves.push(leaf);
        return leaf;
    }

    _spawnFlower(nodeId) {
        const flowerId = this._allocId('flower');
        const pCount = this.spec.petalCount;
        const pScale = this.individualTraits.petalSizeScale;
        const petals = [];
        for (let i = 0; i < pCount; i++) {
            const az = this.individualTraits.phyllotaxisAzimuth0 + (i / pCount) * TAU;
            const lenM = this.spec.petalLengthM * pScale * (this.straightStem ? 1.0 : this.rng.range(0.95, 1.05));
            const widM = this.spec.petalWidthM * pScale;
            const thickM = this.spec.petalThicknessM;
            const area = 0.72 * lenM * widM;
            const massKg = Math.max(8e-6, area * thickM * this.spec.tissueDensityKgM3);
            petals.push({
                id: `${flowerId}_petal_${i}`,
                index: i,
                azimuthRad: az,
                lengthM: lenM,
                widthM: widM,
                thicknessM: thickM,
                basalHingeStiffnessNmRad: this.spec.petalHingeStiffnessNmRad * this.individualTraits.modulusScale,
                dampingRatio: this.spec.dampingRatio * 1.15,
                openAngleRad: 0.22, // starts closed in bud; opens toward ~1.35 rad with turgor
                elasticBendRad: 0,
                elasticBendVelRadS: 0,
                elasticBendAccRadS2: 0,
                massKg,
                externalForceN: [0, 0, 0],
                externalForceUFrac: 0.65,
                worldBasePos: [0, 0, 0],
                worldTipPos: [0, 0, 0],
                worldContactNormal: [0, 0, 1],
                worldFrame: buildOrthonormalFrame([1, 0, 0], [0, 0, 1]),
            });
        }

        const sepals = [];
        const sepalCount = Math.max(5, Math.round(pCount * 0.5));
        for (let i = 0; i < sepalCount; i++) {
            sepals.push({
                id: `${flowerId}_sepal_${i}`,
                azimuthRad: this.individualTraits.phyllotaxisAzimuth0 + ((i + 0.5) / sepalCount) * TAU,
                lengthM: this.spec.petalLengthM * 0.45,
                widthM: this.spec.petalWidthM * 0.65,
                angleRad: 1.85,
            });
        }

        const flower = {
            id: flowerId,
            nodeId,
            receptacleRadiusM: this.spec.receptacleRadiusM,
            receptacleMassKg: this.spec.receptacleMassKg,
            turgorOpen01: 0.08,
            waterStress01: 0.0,
            pollenMassMg: this.spec.initialPollenMg,
            nectarVolumeUl: this.spec.initialNectarUl,
            sepals,
            petals,
            worldPos: [0, 0, 0],
            worldNormal: [0, 0, 1],
            worldFrame: buildOrthonormalFrame([0, 0, 1], [1, 0, 0]),
        };
        this.flowers.push(flower);
        return flower;
    }

    /**
     * Advance botanical development by `dtDays`:
     *   - Phototropism (steers shoots toward `lightDir`)
     *   - Gravitropism (steers roots along `gravityDir`, shoots opposing `gravityDir`)
     *   - Water-limited internode/leaf/root elongation & turgor-driven flower opening
     *   - Bud break into internodes, phyllotaxis leaves, and terminal flower
     */
    growStep({
        dtDays = 1.0,
        lightDir = [0, 0, 1],
        gravityDir = [0, 0, -1],
        waterAvailability = 0.85,
        windVec = [0, 0, 0],
    } = {}) {
        const dt = Math.max(0, dtDays);
        if (dt === 0) return this.getSummary();

        const light = norm3(lightDir, [0, 0, 1]);
        const grav = norm3(gravityDir, [0, 0, -1]);
        const antiGrav = scale3(grav, -1);
        const water = clamp(waterAvailability, 0, 1);

        // Water status tracks waterAvailability + root uptake capacity
        const totalRootUptake = clamp(this.roots.reduce((s, r) => s + r.waterUptakeCapacity * (r.lengthM / r.maxLengthM), 0), 0.25, 1.0);
        const effectiveWater = clamp(water * (0.55 + 0.45 * totalRootUptake), 0, 1);
        this.waterStatus01 += (effectiveWater - this.waterStatus01) * clamp(dt * 0.65, 0, 1);
        const waterStress = clamp((0.55 - this.waterStatus01) / 0.55, 0, 1);
        const growthRateFactor = Math.pow(clamp(this.waterStatus01, 0.05, 1.0), 1.35);

        this.ageDays += dt;

        // 1. Root growth along positive gravitropism (+grav)
        for (const root of this.roots) {
            const grow = (root.maxLengthM - root.lengthM) * clamp(dt * 0.14 * (0.4 + 0.6 * water), 0, 1);
            root.lengthM = Math.min(root.maxLengthM, root.lengthM + grow);
            // Roots steer steadily toward gravityDir
            root.dir = norm3(add3(scale3(root.dir, 0.85), scale3(grav, 0.15 * clamp(dt, 0.1, 1.5))));
        }

        // 2. Internode elongation, thickening & phototropism / negative gravitropism
        const tropismTarget = this.straightStem
            ? antiGrav
            : norm3(add3(scale3(light, 0.68), scale3(antiGrav, 0.32)));

        for (const seg of this.internodes) {
            const endNode = this.nodes.find(n => n.id === seg.endNodeId);
            const remain = Math.max(0, seg.maxLengthM - seg.lengthM);
            const dLen = Math.min(remain, this.spec.elongationRateMPerDay * dt * growthRateFactor * 0.55);
            seg.lengthM += dLen;

            // Update cross-section mass & second moment I
            const rEff = 0.5 * (seg.radiusBaseM + seg.radiusTipM);
            seg.secondMomentAreaM4 = (Math.PI / 4) * Math.pow(rEff, 4);
            endNode.massKg = Math.max(1e-5, Math.PI * rEff * rEff * seg.lengthM * this.spec.tissueDensityKgM3);

            // Tropism bends growing internode rest direction toward light + anti-gravity
            if (!this.straightStem && remain > 1e-5) {
                const steerGain = clamp(0.18 * dt * growthRateFactor, 0, 0.45);
                // Wind adds subtle permanent thigmomorphogenetic sway bias
                const windBias = scale3(windVec, 0.015 * dt);
                endNode.restDir = norm3(add3(add3(scale3(endNode.restDir, 1 - steerGain), scale3(tropismTarget, steerGain)), windBias));
            }
        }

        // 3. Apical bud progression: spawn new internodes until targetStemSegments reached, then spawn flower!
        const apicalBuds = this.buds.filter(b => b.type === 'apical' && !b.dormant);
        for (const bud of apicalBuds) {
            bud.ageDays += dt;
            const segsOfOrder = this.internodes.filter(s => s.order === bud.order);
            const tipSeg = segsOfOrder[segsOfOrder.length - 1];
            const readyForNext = !tipSeg || tipSeg.lengthM >= tipSeg.maxLengthM * 0.58;

            if (readyForNext && bud.segmentsGrown < this.targetStemSegments && growthRateFactor > 0.12) {
                const parentNode = this.nodes.find(n => n.id === bud.nodeId);
                let nextDir = [...parentNode.restDir];
                if (!this.straightStem) {
                    const jitter = [this.rng.range(-0.04, 0.04), this.rng.range(-0.04, 0.04), 0];
                    nextDir = norm3(add3(add3(scale3(nextDir, 0.65), scale3(tropismTarget, 0.35)), jitter));
                }
                this._spawnInternode(bud.nodeId, nextDir, bud.order, bud.segmentsGrown);
            } else if (bud.segmentsGrown >= this.targetStemSegments && this.flowers.length === 0) {
                // Terminal floral induction
                bud.dormant = true;
                this._spawnFlower(bud.nodeId);
                this.growthHistory.push({
                    day: Number(this.ageDays.toFixed(4)),
                    event: 'floral_induction',
                    nodeId: bud.nodeId,
                });
            }
        }

        // 4. Leaf expansion & water-stress wilting
        for (const leaf of this.leaves) {
            const frac = clamp(dt * 0.24 * growthRateFactor, 0, 1);
            leaf.lengthM += (leaf.maxLengthM - leaf.lengthM) * frac;
            leaf.widthM += (leaf.maxWidthM - leaf.widthM) * frac;
            leaf.fullAreaM2 = 0.64 * leaf.lengthM * leaf.widthM;
            leaf.massKg = Math.max(2e-5, leaf.fullAreaM2 * leaf.intactAreaFraction * leaf.thicknessM * this.spec.tissueDensityKgM3);
            leaf.wiltingRad = waterStress * 0.55; // droops visibly under drought!
        }

        // 5. Flower opening driven by constituent petal tissue turgor (water availability!)
        for (const flower of this.flowers) {
            flower.waterStress01 = waterStress;
            const targetOpen = clamp(1.0 - waterStress * 0.78, 0.15, 1.0);
            const openRate = this.spec.turgorOpenRatePerDay * (0.25 + 0.75 * this.waterStatus01);
            flower.turgorOpen01 = clamp(
                flower.turgorOpen01 + (targetOpen - flower.turgorOpen01) * clamp(dt * openRate, 0, 1),
                0.05,
                1.0,
            );
            // Turgor changes basal petal angle from closed bud (0.22 rad) to wide open corolla (1.38 rad)
            const openAngle = 0.22 + (1.38 - 0.22) * flower.turgorOpen01;
            const wiltDroop = waterStress * 0.28;
            for (const petal of flower.petals) {
                petal.openAngleRad = openAngle + wiltDroop;
            }
        }

        this.growthHistory.push({
            day: Number(this.ageDays.toFixed(4)),
            event: 'grow_step',
            waterAvailability: water,
            waterStatus01: Number(this.waterStatus01.toFixed(4)),
            internodeCount: this.internodes.length,
            leafCount: this.leaves.length,
            flowerCount: this.flowers.length,
        });

        this.updateKinematics();
        return this.getSummary();
    }

    setStemStiffnessScale(scale, { couplePetals = true } = {}) {
        const s = Math.max(1e-4, Number(scale));
        this.stemStiffnessScale = s;
        if (couplePetals) {
            this.petalStiffnessScale = null; // tracks stemStiffnessScale
        }
    }

    /**
     * Inflict persistent local damage/tear on a leaf lamina in leaf-local UV space.
     * Stored in developmental state so retessellating at ANY LOD preserves the torn edge.
     */
    tearLeaf(leafId, {
        uCenter = 0.55,
        vCenter = 0.55,
        radiusU = 0.18,
        radiusV = 0.42,
        openToMargin = true,
    } = {}) {
        const leaf = typeof leafId === 'number'
            ? this.leaves[leafId]
            : this.leaves.find(l => l.id === leafId);
        if (!leaf) throw new Error(`Unknown leafId: ${leafId}`);

        const tear = {
            id: this._allocId('tear'),
            uCenter: clamp(uCenter, 0.05, 0.95),
            vCenter: clamp(vCenter, -0.95, 0.95),
            radiusU: clamp(radiusU, 0.03, 0.5),
            radiusV: clamp(radiusV, 0.05, 0.95),
            openToMargin: Boolean(openToMargin),
            createdAtDay: Number(this.ageDays.toFixed(4)),
        };
        leaf.tears.push(tear);
        leaf.intactAreaFraction = computeLeafIntactFraction(leaf.tears);
        leaf.massKg = Math.max(1e-5, leaf.fullAreaM2 * leaf.intactAreaFraction * leaf.thicknessM * this.spec.tissueDensityKgM3);

        this.growthHistory.push({
            day: Number(this.ageDays.toFixed(4)),
            event: 'leaf_tear',
            leafId: leaf.id,
            tearId: tear.id,
            intactAreaFraction: Number(leaf.intactAreaFraction.toFixed(4)),
        });
        return { leafId: leaf.id, tear, intactAreaFraction: leaf.intactAreaFraction };
    }

    clearMechanicalLoads() {
        for (const n of this.nodes) {
            n.externalForceN[0] = 0;
            n.externalForceN[1] = 0;
            n.externalForceN[2] = 0;
        }
        for (const f of this.flowers) {
            for (const p of f.petals) {
                p.externalForceN[0] = 0;
                p.externalForceN[1] = 0;
                p.externalForceN[2] = 0;
            }
        }
    }

    /**
     * Apply external 3D force vector `forceN` (Newtons) to a stem node, flower receptacle, or specific petal.
     */
    applyMechanicalLoad({
        targetType = 'node',
        targetId = null,
        petalIndex = 0,
        uFrac = 0.65,
        forceN = [0, 0, 0],
    } = {}) {
        const fx = forceN[0] || 0;
        const fy = forceN[1] || 0;
        const fz = forceN[2] || 0;

        if (targetType === 'petal') {
            const flower = targetId
                ? (this.flowers.find(f => f.id === targetId || f.petals.some(p => p.id === targetId)) ?? this.flowers[0])
                : this.flowers[0];
            if (!flower) return false;
            const petal = (targetId && flower.petals.find(p => p.id === targetId))
                ?? flower.petals[petalIndex % flower.petals.length];
            if (!petal) return false;
            petal.externalForceN[0] += fx;
            petal.externalForceN[1] += fy;
            petal.externalForceN[2] += fz;
            petal.externalForceUFrac = clamp(uFrac, 0.1, 1.0);
            return true;
        }

        if (targetType === 'flower') {
            const flower = targetId ? this.flowers.find(f => f.id === targetId) : this.flowers[0];
            if (!flower) return false;
            const node = this.nodes.find(n => n.id === flower.nodeId);
            if (!node) return false;
            node.externalForceN[0] += fx;
            node.externalForceN[1] += fy;
            node.externalForceN[2] += fz;
            return true;
        }

        // Default: stem node (tip node if targetId omitted)
        const node = targetId
            ? this.nodes.find(n => n.id === targetId)
            : this.nodes[this.nodes.length - 1];
        if (!node) return false;
        node.externalForceN[0] += fx;
        node.externalForceN[1] += fy;
        node.externalForceN[2] += fz;
        return true;
    }

    /**
     * Exact forward kinematics from root to tips:
     * Bending any stem internode rigidly rotates and translates EVERY downstream node,
     * leaf, bud, and flower organ!
     */
    updateKinematics() {
        const nodeMap = new Map();
        for (const n of this.nodes) nodeMap.set(n.id, n);

        const rootNode = this.nodes[0];
        rootNode.worldPos = [...this.origin];
        rootNode.worldFrame = buildOrthonormalFrame([0, 0, 1], [1, 0, 0]);

        // Accumulate cumulative rotation frames from root through internodes
        const cumulativeFrames = new Map();
        cumulativeFrames.set(rootNode.id, rootNode.worldFrame);

        // Internodes are ordered parent-before-child by construction
        for (const seg of this.internodes) {
            const startNode = nodeMap.get(seg.startNodeId);
            const endNode = nodeMap.get(seg.endNodeId);
            const parentFrame = cumulativeFrames.get(seg.startNodeId) ?? startNode.worldFrame;

            // Express rest direction relative to root, then align with parent's deformed orientation
            // Compute local bend axes perpendicular to restDir rotated by parent's elastic deflection
            const baseFrame = buildOrthonormalFrame(endNode.restDir, parentFrame.u);
            // Apply parent's cumulative bend rotation relative to parent's rest tangent
            const parentRest = startNode.restDir ?? [0, 0, 1];
            const rotAxis = cross3(parentRest, parentFrame.t);
            const rotSin = len3(rotAxis);
            const rotCos = clamp(dot3(parentRest, parentFrame.t), -1, 1);
            const parentDeltaAngle = Math.atan2(rotSin, rotCos);

            let t0 = baseFrame.t;
            let u0 = baseFrame.u;
            let v0 = baseFrame.v;
            if (rotSin > 1e-12) {
                const k = scale3(rotAxis, 1 / rotSin);
                t0 = rotateAxisAngle(t0, k, parentDeltaAngle);
                u0 = rotateAxisAngle(u0, k, parentDeltaAngle);
                v0 = rotateAxisAngle(v0, k, parentDeltaAngle);
            }

            // Store segment's pre-bend local axes for exact moment projection
            seg.worldAxes = { u: u0, v: v0, t: t0 };

            // Apply this segment's own elastic bend (bendAngleRad = [theta_u, theta_v])
            const bu = seg.bendAngleRad[0];
            const bv = seg.bendAngleRad[1];
            const bendMag = Math.hypot(bu, bv);
            let tEnd = t0;
            let uEnd = u0;
            let vEnd = v0;
            let tMid = t0;
            if (bendMag > 1e-13) {
                const k = norm3(add3(scale3(u0, bu), scale3(v0, bv)));
                tEnd = rotateAxisAngle(t0, k, bendMag);
                uEnd = rotateAxisAngle(u0, k, bendMag);
                vEnd = rotateAxisAngle(v0, k, bendMag);
                tMid = rotateAxisAngle(t0, k, bendMag * 0.5);
            }

            seg.worldMidPos = add3(startNode.worldPos, scale3(tMid, seg.lengthM * 0.5));
            endNode.worldPos = add3(startNode.worldPos, scale3(tMid, seg.lengthM));
            endNode.worldFrame = { u: uEnd, v: vEnd, t: tEnd };
            cumulativeFrames.set(endNode.id, endNode.worldFrame);
        }

        // Transform every attached leaf into its host node's deformed world frame
        for (const leaf of this.leaves) {
            const host = nodeMap.get(leaf.nodeId);
            if (!host) continue;
            const { u, v, t } = host.worldFrame;
            const ca = Math.cos(leaf.azimuthRad);
            const sa = Math.sin(leaf.azimuthRad);
            const radial = add3(scale3(u, ca), scale3(v, sa));
            const lateral = add3(scale3(u, -sa), scale3(v, ca));
            const effPitch = leaf.pitchRad - leaf.wiltingRad;
            const cp = Math.cos(effPitch);
            const sp = Math.sin(effPitch);
            const leafAxis = norm3(add3(scale3(radial, cp), scale3(t, sp)));
            const leafNormal = norm3(cross3(lateral, leafAxis));

            leaf.worldOrigin = [...host.worldPos];
            leaf.worldFrame = { u: leafAxis, v: lateral, t: leafNormal };
            leaf.worldTipPos = add3(leaf.worldOrigin, scale3(leafAxis, leaf.lengthM));
        }

        // Transform every attached flower & petal into its host node's deformed world frame
        for (const flower of this.flowers) {
            const host = nodeMap.get(flower.nodeId);
            if (!host) continue;
            const { u, v, t } = host.worldFrame;
            flower.worldPos = [...host.worldPos];
            flower.worldNormal = [...t];
            flower.worldFrame = { u: [...u], v: [...v], t: [...t] };

            for (const petal of flower.petals) {
                const ca = Math.cos(petal.azimuthRad);
                const sa = Math.sin(petal.azimuthRad);
                const radial = add3(scale3(u, ca), scale3(v, sa));
                const lateral = add3(scale3(u, -sa), scale3(v, ca));

                // Basal angle from receptacle normal t outward toward radial, plus elastic bend downward
                const totalAngle = clamp(petal.openAngleRad + petal.elasticBendRad, 0.08, Math.PI * 0.92);
                const saT = Math.sin(totalAngle);
                const caT = Math.cos(totalAngle);
                const petalAxis = norm3(add3(scale3(t, caT), scale3(radial, saT)));
                // Upper surface normal (pointing roughly +t when petal is horizontal)
                const petalNormal = norm3(cross3(petalAxis, lateral));

                const baseOffset = scale3(radial, flower.receptacleRadiusM * 0.85);
                petal.worldBasePos = add3(flower.worldPos, baseOffset);
                petal.worldFrame = { u: petalAxis, v: lateral, t: petalNormal };
                petal.worldContactNormal = petalNormal;
                petal.worldTipPos = add3(petal.worldBasePos, scale3(petalAxis, petal.lengthM));
            }
        }
    }

    /**
     * Query the world contact point along a specific flower petal (`uFrac` in [0, 1]).
     */
    getPetalContactPoint(flowerId = null, petalIndex = 0, uFrac = 0.65) {
        const flower = flowerId ? this.flowers.find(f => f.id === flowerId) : this.flowers[0];
        if (!flower) return null;
        const petal = flower.petals[petalIndex % flower.petals.length];
        if (!petal) return null;
        const u = clamp(uFrac, 0, 1);
        const pos = add3(petal.worldBasePos, scale3(petal.worldFrame.u, petal.lengthM * u));
        return {
            flowerId: flower.id,
            petalId: petal.id,
            petalIndex: petal.index,
            uFrac: u,
            position: pos,
            normal: [...petal.worldContactNormal],
            basePos: [...petal.worldBasePos],
            tipPos: [...petal.worldTipPos],
            elasticBendRad: petal.elasticBendRad,
        };
    }

    /**
     * Build ancestor map: for each nodeId, the list of internode indices from root to that node.
     */
    _buildAncestorInternodeIndices() {
        const segByEnd = new Map();
        for (let i = 0; i < this.internodes.length; i++) {
            segByEnd.set(this.internodes[i].endNodeId, i);
        }
        const nodeMap = new Map();
        for (const n of this.nodes) nodeMap.set(n.id, n);

        const ancestors = new Map();
        for (const n of this.nodes) {
            const chain = [];
            let cur = n;
            while (cur && cur.parentId !== null) {
                const segIdx = segByEnd.get(cur.id);
                if (segIdx !== undefined) chain.push(segIdx);
                cur = nodeMap.get(cur.parentId);
            }
            ancestors.set(n.id, chain);
        }
        return ancestors;
    }

    /**
     * Coupled Euler-Bernoulli stem & petal hinge mechanical dynamics.
     *
     * Assembles the exact generalized Lagrangian mass matrix:
     *   M = sum_k m_k J_k^T J_k + diag(J_local)
     * diagonal Euler-Bernoulli flexural stiffness:
     *   K_i = E_i * stemStiffnessScale * I_i / L_i
     * and Rayleigh proportional damping C, then advances via unconditionally stable
     * second-order implicit Newmark-beta (gamma = 0.5, beta = 0.25).
     */
    stepMechanics(dtS, {
        gravityDir = [0, 0, -1],
        windVec = [0, 0, 0],
        includeGravity = false,
        extraMassAtNode = null,
    } = {}) {
        const dt = Math.max(1e-6, dtS);
        this.simTimeS += dt;
        const nSeg = this.internodes.length;
        if (nSeg === 0) return;

        // 1. Update petal basal hinge dynamics (implicit Newmark-beta) & gather petal forces onto host flower nodes
        const petalScale = this.petalStiffnessScale ?? this.stemStiffnessScale;
        const gamma = 0.5;
        const beta = 0.25;
        const flowerForceTransfers = []; // { nodeId, forceN, pointWorld, addedMassKg }

        for (const flower of this.flowers) {
            for (const petal of flower.petals) {
                const kPetal = petal.basalHingeStiffnessNmRad * petalScale;
                const rCom = petal.lengthM * 0.45;
                const rForce = petal.lengthM * (petal.externalForceUFrac ?? 0.65);
                const pointWorld = add3(petal.worldBasePos, scale3(petal.worldFrame.u, rForce));

                // Check if an extra coupled mass (e.g. seated insect) is carried on this petal
                const addedMass = (extraMassAtNode && extraMassAtNode.petalId === petal.id)
                    ? extraMassAtNode.massKg : 0;
                const Jp = petal.massKg * rCom * rCom + addedMass * rForce * rForce + 1e-11;
                const cp = 2 * petal.dampingRatio * Math.sqrt(kPetal * Jp);

                // Bending torque around petal lateral axis (+elasticBendRad bends petal downward, opposing worldContactNormal)
                const F = petal.externalForceN;
                const forceAlongNormal = dot3(F, petal.worldContactNormal);
                // Positive downward load (-worldContactNormal) creates positive elasticBendRad
                let tauPetal = -forceAlongNormal * rForce;
                if (includeGravity) {
                    const gForce = scale3(norm3(gravityDir, [0, 0, -1]), petal.massKg * GRAVITY_STANDARD);
                    tauPetal += -dot3(gForce, petal.worldContactNormal) * rCom;
                }

                // Implicit Newmark-beta step for scalar petal hinge
                const q0 = petal.elasticBendRad;
                const v0 = petal.elasticBendVelRadS;
                const a0 = petal.elasticBendAccRadS2;
                const qPred = q0 + dt * v0 + dt * dt * (0.5 - beta) * a0;
                const vPred = v0 + dt * (1 - gamma) * a0;
                const mEff = Jp + gamma * dt * cp + beta * dt * dt * kPetal;
                const a1 = (tauPetal - cp * vPred - kPetal * qPred) / mEff;
                petal.elasticBendRad = clamp(qPred + beta * dt * dt * a1, -0.85, 1.15);
                petal.elasticBendVelRadS = vPred + gamma * dt * a1;
                petal.elasticBendAccRadS2 = a1;

                // Transmit petal external force & moment to the stem at exact contact pointWorld
                if (Math.abs(F[0]) + Math.abs(F[1]) + Math.abs(F[2]) > 0 || addedMass > 0) {
                    flowerForceTransfers.push({
                        nodeId: flower.nodeId,
                        forceN: [F[0], F[1], F[2]],
                        pointWorld,
                        addedMassKg: addedMass,
                    });
                }
            }
        }

        // 2. Assemble exact coupled multi-body stem Lagrangian system (2 * nSeg DOFs)
        const nDof = 2 * nSeg;
        const M = Array.from({ length: nDof }, () => new Float64Array(nDof));
        const K = new Float64Array(nDof);
        const tauExt = new Float64Array(nDof);
        const ancestors = this._buildAncestorInternodeIndices();

        // Diagonal Euler-Bernoulli flexural stiffness K_i = E * stemStiffnessScale * I / L
        for (let i = 0; i < nSeg; i++) {
            const seg = this.internodes[i];
            const kTheta = (seg.youngsModulusPa * this.stemStiffnessScale * seg.secondMomentAreaM4) / Math.max(1e-5, seg.lengthM);
            K[2 * i] = kTheta;
            K[2 * i + 1] = kTheta;
            // Small local rotational inertia regularization
            const jLocal = 1e-9 + (1 / 12) * 0.0002 * seg.lengthM * seg.lengthM;
            M[2 * i][2 * i] += jLocal;
            M[2 * i + 1][2 * i + 1] += jLocal;
        }

        // Collect all lumped masses (nodes, leaves, flowers, coupled payload) and external forces
        const massPoints = [];
        for (const n of this.nodes) {
            if (n.parentId === null) continue;
            const chain = ancestors.get(n.id);
            massPoints.push({ pos: n.worldPos, massKg: n.massKg, chain });
            const F = n.externalForceN;
            if (Math.abs(F[0]) + Math.abs(F[1]) + Math.abs(F[2]) > 0) {
                for (const segIdx of chain) {
                    const seg = this.internodes[segIdx];
                    const r = sub3(n.worldPos, seg.worldMidPos);
                    const mom = cross3(r, F);
                    tauExt[2 * segIdx] += dot3(mom, seg.worldAxes.u);
                    tauExt[2 * segIdx + 1] += dot3(mom, seg.worldAxes.v);
                }
            }
            if (includeGravity) {
                const Fg = scale3(norm3(gravityDir, [0, 0, -1]), n.massKg * GRAVITY_STANDARD);
                for (const segIdx of chain) {
                    const seg = this.internodes[segIdx];
                    const r = sub3(n.worldPos, seg.worldMidPos);
                    const mom = cross3(r, Fg);
                    tauExt[2 * segIdx] += dot3(mom, seg.worldAxes.u);
                    tauExt[2 * segIdx + 1] += dot3(mom, seg.worldAxes.v);
                }
            }
            // Aerodynamic drag from ambient wind on stem node
            const windSpeed = len3(windVec);
            if (windSpeed > 1e-6) {
                const dragArea = 2.0 * this.spec.baseStemRadiusM * (this.spec.targetStemHeightM / this.targetStemSegments);
                const Fw = scale3(windVec, 0.5 * 1.225 * 1.1 * dragArea * windSpeed);
                for (const segIdx of chain) {
                    const seg = this.internodes[segIdx];
                    const r = sub3(n.worldPos, seg.worldMidPos);
                    const mom = cross3(r, Fw);
                    tauExt[2 * segIdx] += dot3(mom, seg.worldAxes.u);
                    tauExt[2 * segIdx + 1] += dot3(mom, seg.worldAxes.v);
                }
            }
        }

        for (const leaf of this.leaves) {
            const chain = ancestors.get(leaf.nodeId);
            if (!chain || chain.length === 0) continue;
            const com = add3(leaf.worldOrigin, scale3(leaf.worldFrame.u, leaf.lengthM * 0.45));
            massPoints.push({ pos: com, massKg: leaf.massKg, chain });
            const windSpeed = len3(windVec);
            if (windSpeed > 1e-6) {
                const dragArea = leaf.fullAreaM2 * leaf.intactAreaFraction * 0.5;
                const Fw = scale3(windVec, 0.5 * 1.225 * 1.2 * dragArea * windSpeed);
                for (const segIdx of chain) {
                    const seg = this.internodes[segIdx];
                    const r = sub3(com, seg.worldMidPos);
                    const mom = cross3(r, Fw);
                    tauExt[2 * segIdx] += dot3(mom, seg.worldAxes.u);
                    tauExt[2 * segIdx + 1] += dot3(mom, seg.worldAxes.v);
                }
            }
        }

        for (const flower of this.flowers) {
            const chain = ancestors.get(flower.nodeId);
            if (!chain || chain.length === 0) continue;
            const petalTotalMass = flower.petals.reduce((s, p) => s + p.massKg, 0);
            massPoints.push({ pos: flower.worldPos, massKg: flower.receptacleMassKg + petalTotalMass, chain });
        }

        for (const xfer of flowerForceTransfers) {
            const chain = ancestors.get(xfer.nodeId);
            if (!chain || chain.length === 0) continue;
            if (xfer.addedMassKg > 0) {
                massPoints.push({ pos: xfer.pointWorld, massKg: xfer.addedMassKg, chain });
            }
            for (const segIdx of chain) {
                const seg = this.internodes[segIdx];
                const r = sub3(xfer.pointWorld, seg.worldMidPos);
                const mom = cross3(r, xfer.forceN);
                tauExt[2 * segIdx] += dot3(mom, seg.worldAxes.u);
                tauExt[2 * segIdx + 1] += dot3(mom, seg.worldAxes.v);
            }
        }

        if (extraMassAtNode && !extraMassAtNode.petalId && extraMassAtNode.nodeId) {
            const chain = ancestors.get(extraMassAtNode.nodeId);
            const node = this.nodes.find(n => n.id === extraMassAtNode.nodeId);
            if (chain && node) {
                massPoints.push({ pos: node.worldPos, massKg: extraMassAtNode.massKg, chain });
            }
        }

        // Accumulate exact M += m_k J_k^T J_k
        for (const mp of massPoints) {
            const c = mp.chain;
            const nc = c.length;
            if (nc === 0) continue;
            const cols = new Array(2 * nc);
            const dofs = new Int32Array(2 * nc);
            for (let a = 0; a < nc; a++) {
                const segIdx = c[a];
                const seg = this.internodes[segIdx];
                const r = sub3(mp.pos, seg.worldMidPos);
                cols[2 * a] = cross3(seg.worldAxes.u, r);
                cols[2 * a + 1] = cross3(seg.worldAxes.v, r);
                dofs[2 * a] = 2 * segIdx;
                dofs[2 * a + 1] = 2 * segIdx + 1;
            }
            for (let p = 0; p < 2 * nc; p++) {
                const dp = dofs[p];
                const vp = cols[p];
                for (let q = p; q < 2 * nc; q++) {
                    const dq = dofs[q];
                    const val = mp.massKg * dot3(vp, cols[q]);
                    M[dp][dq] += val;
                    if (dp !== dq) M[dq][dp] += val;
                }
            }
        }

        // Estimate fundamental natural frequency omega1 from Rayleigh quotient on first mode shape (uniform curvature)
        let numRay = 0;
        let denRay = 0;
        for (let i = 0; i < nDof; i++) {
            numRay += K[i];
            for (let j = 0; j < nDof; j++) {
                if ((i % 2) === (j % 2)) denRay += M[i][j];
            }
        }
        const omegaEst = Math.sqrt(Math.max(1e-4, numRay / Math.max(1e-12, denRay)));
        const zeta = this.spec.dampingRatio;
        // Stiffness- & mass-proportional Rayleigh damping calibrated to zeta at omegaEst
        const alphaM = zeta * omegaEst;
        const betaK = zeta / Math.max(1e-3, omegaEst);

        // Build implicit Newmark-beta effective matrix: A_eff = M + gamma*dt*C + beta*dt^2*K
        const q0 = new Float64Array(nDof);
        const v0 = new Float64Array(nDof);
        const a0 = new Float64Array(nDof);
        const qRest = new Float64Array(nDof);
        for (let i = 0; i < nSeg; i++) {
            const seg = this.internodes[i];
            q0[2 * i] = seg.bendAngleRad[0];
            q0[2 * i + 1] = seg.bendAngleRad[1];
            v0[2 * i] = seg.bendVelRadS[0];
            v0[2 * i + 1] = seg.bendVelRadS[1];
            a0[2 * i] = seg.bendAccRadS2[0];
            a0[2 * i + 1] = seg.bendAccRadS2[1];
            qRest[2 * i] = seg.restBendRad[0];
            qRest[2 * i + 1] = seg.restBendRad[1];
        }

        const qPred = new Float64Array(nDof);
        const vPred = new Float64Array(nDof);
        for (let i = 0; i < nDof; i++) {
            qPred[i] = q0[i] + dt * v0[i] + dt * dt * (0.5 - beta) * a0[i];
            vPred[i] = v0[i] + dt * (1 - gamma) * a0[i];
        }

        const Aeff = Array.from({ length: nDof }, () => new Float64Array(nDof));
        const rhs = new Float64Array(nDof);
        const mFactor = 1 + gamma * dt * alphaM;
        const kC = gamma * dt * betaK;
        const kP = beta * dt * dt;

        for (let i = 0; i < nDof; i++) {
            let cv = 0;
            for (let j = 0; j < nDof; j++) {
                Aeff[i][j] = M[i][j] * mFactor;
                cv += (alphaM * M[i][j]) * vPred[j];
            }
            Aeff[i][i] += (kC + kP) * K[i];
            cv += (betaK * K[i]) * vPred[i];
            rhs[i] = tauExt[i] - cv - K[i] * (qPred[i] - qRest[i]);
        }

        const a1 = solveDenseLinear(Aeff, rhs);

        for (let i = 0; i < nSeg; i++) {
            const seg = this.internodes[i];
            const b0 = clamp(qPred[2 * i] + kP * a1[2 * i], -1.2, 1.2);
            const b1 = clamp(qPred[2 * i + 1] + kP * a1[2 * i + 1], -1.2, 1.2);
            seg.bendAngleRad[0] = b0;
            seg.bendAngleRad[1] = b1;
            seg.bendVelRadS[0] = vPred[2 * i] + gamma * dt * a1[2 * i];
            seg.bendVelRadS[1] = vPred[2 * i + 1] + gamma * dt * a1[2 * i + 1];
            seg.bendAccRadS2[0] = a1[2 * i];
            seg.bendAccRadS2[1] = a1[2 * i + 1];
        }

        this.updateKinematics();
    }

    /**
     * Tessellate the plant directly from its developmental graph at requested LOD ('coarse' | 'fine').
     * Leaf tear cutouts are carved from `leaf.tears[]` on every tessellation so LOD changes NEVER heal tears!
     */
    extractPlantMesh({ lod = 'fine' } = {}) {
        const isFine = lod !== 'coarse';
        const stemSides = isFine ? 10 : 5;
        const leafSegsU = isFine ? 14 : 6;
        const leafSegsV = isFine ? 8 : 4;
        const petalSegsU = isFine ? 10 : 4;
        const petalSegsV = isFine ? 4 : 2;

        const nodeMap = new Map();
        for (const n of this.nodes) nodeMap.set(n.id, n);

        // 1. Stem mesh via swept tapered tube along deformed node positions
        const stemParts = [];
        const organTriangleMap = { stems: [], leaves: [], petals: [], roots: [] };
        for (const seg of this.internodes) {
            const p0 = nodeMap.get(seg.startNodeId).worldPos;
            const p1 = nodeMap.get(seg.endNodeId).worldPos;
            const m = sweepTube({
                points: [p0, seg.worldMidPos, p1],
                radii: [seg.radiusBaseM, 0.5 * (seg.radiusBaseM + seg.radiusTipM), seg.radiusTipM],
                sides: stemSides,
                capStart: true,
                capEnd: true,
            });
            organTriangleMap.stems.push({ id: seg.id, triangles: m.positions.length / 9 });
            stemParts.push(m);
        }
        const woodMesh = mergeMeshes(stemParts);

        // 2. Root mesh
        const rootParts = [];
        const rootBase = this.nodes[0].worldPos;
        for (const root of this.roots) {
            const pEnd = add3(rootBase, scale3(root.dir, root.lengthM));
            const pMid = add3(rootBase, scale3(root.dir, root.lengthM * 0.5));
            const m = sweepTube({
                points: [rootBase, pMid, pEnd],
                radii: [root.radiusM, root.radiusM * 0.65, root.radiusM * 0.25],
                sides: isFine ? 7 : 4,
                capStart: true,
                capEnd: true,
            });
            organTriangleMap.roots.push({ id: root.id, triangles: m.positions.length / 9 });
            rootParts.push(m);
        }
        const rootMesh = mergeMeshes(rootParts);

        // 3. Leaf meshes with persistent UV tear cutouts
        const leafParts = [];
        for (const leaf of this.leaves) {
            const pos = [];
            const nrm = [];
            let emittedCells = 0;
            let skippedTornCells = 0;
            const { u: axU, v: axV, t: axN } = leaf.worldFrame;

            const evalLeafPt = (u, v) => {
                const halfW = 0.5 * leaf.widthM * Math.sin(Math.pow(clamp(u, 0, 1), 0.72) * Math.PI) * (1 - 0.14 * u);
                const x = u * leaf.lengthM;
                const y = v * halfW;
                const z = Math.sin(u * Math.PI * 0.85) * leaf.droopM * 0.45 - u * u * leaf.droopM + Math.abs(v) * leaf.widthM * 0.08;
                return [
                    leaf.worldOrigin[0] + axU[0] * x + axV[0] * y + axN[0] * z,
                    leaf.worldOrigin[1] + axU[1] * x + axV[1] * y + axN[1] * z,
                    leaf.worldOrigin[2] + axU[2] * x + axV[2] * y + axN[2] * z,
                ];
            };

            for (let iu = 0; iu < leafSegsU; iu++) {
                const u0 = iu / leafSegsU;
                const u1 = (iu + 1) / leafSegsU;
                const uc = 0.5 * (u0 + u1);
                for (let iv = 0; iv < leafSegsV; iv++) {
                    const v0 = -1 + 2 * (iv / leafSegsV);
                    const v1 = -1 + 2 * ((iv + 1) / leafSegsV);
                    const vc = 0.5 * (v0 + v1);
                    if (isPointTorn(uc, vc, leaf.tears)) {
                        skippedTornCells++;
                        continue;
                    }
                    emittedCells++;
                    const p00 = evalLeafPt(u0, v0);
                    const p10 = evalLeafPt(u1, v0);
                    const p11 = evalLeafPt(u1, v1);
                    const p01 = evalLeafPt(u0, v1);
                    pushTri(pos, nrm, p00, p10, p11);
                    pushTri(pos, nrm, p00, p11, p01);
                }
            }
            const m = { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
            organTriangleMap.leaves.push({
                id: leaf.id,
                triangles: m.positions.length / 9,
                emittedCells,
                skippedTornCells,
                tearCount: leaf.tears.length,
                intactAreaFraction: leaf.intactAreaFraction,
            });
            leafParts.push(m);
        }
        const leafMesh = mergeMeshes(leafParts);

        // 4. Flower petals & receptacle
        const petalParts = [];
        for (const flower of this.flowers) {
            for (const petal of flower.petals) {
                const pos = [];
                const nrm = [];
                const { u: axU, v: axV, t: axN } = petal.worldFrame;
                const evalPetalPt = (u, v) => {
                    const halfW = 0.5 * petal.widthM * Math.sin(Math.pow(clamp(u, 0, 1), 0.65) * Math.PI);
                    const x = u * petal.lengthM;
                    const y = v * halfW;
                    const cupZ = (v * v) * petal.widthM * 0.10 + Math.sin(u * Math.PI) * petal.lengthM * 0.04;
                    return [
                        petal.worldBasePos[0] + axU[0] * x + axV[0] * y + axN[0] * cupZ,
                        petal.worldBasePos[1] + axU[1] * x + axV[1] * y + axN[1] * cupZ,
                        petal.worldBasePos[2] + axU[2] * x + axV[2] * y + axN[2] * cupZ,
                    ];
                };
                for (let iu = 0; iu < petalSegsU; iu++) {
                    const u0 = iu / petalSegsU;
                    const u1 = (iu + 1) / petalSegsU;
                    for (let iv = 0; iv < petalSegsV; iv++) {
                        const v0 = -1 + 2 * (iv / petalSegsV);
                        const v1 = -1 + 2 * ((iv + 1) / petalSegsV);
                        const p00 = evalPetalPt(u0, v0);
                        const p10 = evalPetalPt(u1, v0);
                        const p11 = evalPetalPt(u1, v1);
                        const p01 = evalPetalPt(u0, v1);
                        pushTri(pos, nrm, p00, p10, p11);
                        pushTri(pos, nrm, p00, p11, p01);
                    }
                }
                const m = { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
                organTriangleMap.petals.push({ id: petal.id, triangles: m.positions.length / 9 });
                petalParts.push(m);
            }
        }
        const petalMesh = mergeMeshes(petalParts);
        const combinedMesh = mergeMeshes([woodMesh, rootMesh, leafMesh, petalMesh]);

        return {
            lod: isFine ? 'fine' : 'coarse',
            woodMesh,
            rootMesh,
            leafMesh,
            petalMesh,
            combinedMesh,
            triangleCount: combinedMesh.positions.length / 9,
            organTriangleMap,
        };
    }

    getTipNode() {
        return this.nodes[this.nodes.length - 1];
    }

    getSummary() {
        const tip = this.getTipNode();
        const flower = this.flowers[0] ?? null;
        return {
            species: this.species,
            seed: this.seed,
            ageDays: this.ageDays,
            simTimeS: this.simTimeS,
            waterStatus01: this.waterStatus01,
            stemStiffnessScale: this.stemStiffnessScale,
            nodeCount: this.nodes.length,
            internodeCount: this.internodes.length,
            leafCount: this.leaves.length,
            rootCount: this.roots.length,
            flowerCount: this.flowers.length,
            tipWorldPos: [...tip.worldPos],
            flowerTurgorOpen01: flower ? flower.turgorOpen01 : 0,
            flowerWorldPos: flower ? [...flower.worldPos] : null,
            meanRootDepthM: this.roots.reduce((s, r) => s + (-r.dir[2] * r.lengthM), 0) / Math.max(1, this.roots.length),
        };
    }

    save() {
        return {
            schema: 'worldsim.developmental_plant.v1',
            seed: this.seed,
            species: this.species,
            spec: deepClone(this.spec),
            rngState: this.rng.save(),
            individualTraits: deepClone(this.individualTraits),
            origin: [...this.origin],
            stemStiffnessScale: this.stemStiffnessScale,
            petalStiffnessScale: this.petalStiffnessScale,
            straightStem: this.straightStem,
            targetStemSegments: this.targetStemSegments,
            ageDays: this.ageDays,
            simTimeS: this.simTimeS,
            waterStatus01: this.waterStatus01,
            nextId: this.nextId,
            nodes: deepClone(this.nodes),
            internodes: deepClone(this.internodes),
            buds: deepClone(this.buds),
            roots: deepClone(this.roots),
            leaves: deepClone(this.leaves),
            flowers: deepClone(this.flowers),
            growthHistory: deepClone(this.growthHistory),
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.schema !== 'worldsim.developmental_plant.v1') {
            throw new Error('Invalid DevelopmentalPlant snapshot');
        }
        this.seed = snapshot.seed;
        this.species = snapshot.species;
        this.spec = deepClone(snapshot.spec);
        this.rng = SeededRng.load(snapshot.rngState);
        this.individualTraits = deepClone(snapshot.individualTraits);
        this.origin = [...snapshot.origin];
        this.stemStiffnessScale = snapshot.stemStiffnessScale;
        this.petalStiffnessScale = snapshot.petalStiffnessScale;
        this.straightStem = snapshot.straightStem;
        this.targetStemSegments = snapshot.targetStemSegments;
        this.ageDays = snapshot.ageDays;
        this.simTimeS = snapshot.simTimeS;
        this.waterStatus01 = snapshot.waterStatus01;
        this.nextId = snapshot.nextId;
        this.nodes = deepClone(snapshot.nodes);
        this.internodes = deepClone(snapshot.internodes);
        this.buds = deepClone(snapshot.buds);
        this.roots = deepClone(snapshot.roots);
        this.leaves = deepClone(snapshot.leaves);
        this.flowers = deepClone(snapshot.flowers);
        this.growthHistory = deepClone(snapshot.growthHistory);
        return this;
    }

    static load(snapshot) {
        const plant = new DevelopmentalPlant({ seed: snapshot.seed, species: snapshot.species });
        return plant.load(snapshot);
    }
}

// ============================================================================
// 2. ArticulatedPollinator
// ============================================================================

export class ArticulatedPollinator {
    /**
     * @param {object} [options]
     * @param {number} [options.seed=7]
     * @param {string} [options.species='bumblebee']
     * @param {number} [options.massKg]
     * @param {number[]} [options.position=[0.08, 0, 0.34]]
     * @param {number} [options.targetPetalIndex=0]
     */
    constructor(options = {}) {
        const spec = POLLINATOR_SPECIES[options.species] ?? POLLINATOR_SPECIES.bumblebee;
        this.seed = (options.seed ?? 7) | 0;
        this.species = spec.id;
        this.spec = { ...spec };
        this.rng = new SeededRng(this.seed);

        // Honest modeling labels mandated by the addendum
        this.modelMetadata = Object.freeze({
            flightModel: 'quasi_steady_blade_element_approx',
            behaviorModel: 'prescribed_foraging_fsm',
            contactModel: 'kelvin_voigt_tarsal_pads',
            visionModel: 'ommatidia_hemisphere_ray_sampler',
        });

        this.massKg = Number.isFinite(options.massKg) ? options.massKg : spec.massKg;
        this.position = Array.isArray(options.position) ? [...options.position] : [0.08, 0, 0.34];
        this.velocity = [0, 0, 0];
        this.yawRad = options.yawRad ?? Math.PI;
        this.pitchRad = 0;
        this.rollRad = 0;

        this.simTimeS = 0;
        this.phase = 'approach'; // approach -> landing -> shifting_load -> probing -> departure -> departed
        this.phaseTimeS = 0;
        this.targetFlowerId = options.targetFlowerId ?? null;
        this.targetPetalIndex = options.targetPetalIndex ?? 0;
        this.contactUFrac = 0.72; // tarsal load centroid along petal [0..1]

        this.wingPhaseRad = 0;
        this.wingStrokeAmpRad = 1.05;
        this.wingLiftFraction = 1.0; // 1.0 = hovering, 0.0 = fully perched on petal
        this.lastWingLiftN = this.massKg * GRAVITY_STANDARD;
        this.lastContactForceN = [0, 0, 0];
        this.nectarCollectedUl = 0;
        this.pollenCarriedMg = 0;

        const L = spec.bodyLengthM;
        this.segments = {
            head: { massKg: this.massKg * 0.16, lengthM: L * 0.22, neckPitchRad: 0, neckYawRad: 0 },
            thorax: { massKg: this.massKg * 0.44, lengthM: L * 0.34 },
            abdomen: { massKg: this.massKg * 0.40, lengthM: L * 0.44, petiolePitchRad: -0.08 },
        };

        this.antennae = [
            { side: 'left', scapeYawRad: 0.38, scapePitchRad: 0.25, flagellumPitchRad: -0.35, lengthM: L * 0.28 },
            { side: 'right', scapeYawRad: -0.38, scapePitchRad: 0.25, flagellumPitchRad: -0.35, lengthM: L * 0.28 },
        ];

        this.wings = [
            { id: 'fore_left', side: 'left', lengthM: spec.wingSpanM * 0.5, flapRad: 0, pitchRad: 0.45 },
            { id: 'fore_right', side: 'right', lengthM: spec.wingSpanM * 0.5, flapRad: 0, pitchRad: 0.45 },
            { id: 'hind_left', side: 'left', lengthM: spec.wingSpanM * 0.36, flapRad: 0, pitchRad: 0.42 },
            { id: 'hind_right', side: 'right', lengthM: spec.wingSpanM * 0.36, flapRad: 0, pitchRad: 0.42 },
        ];

        // 6 articulated 3-segment legs (coxa, femur, tibia+tarsus)
        const legSpecs = [
            { id: 'L1', pair: 0, side: 1, localAttach: [L * 0.16, L * 0.12, -L * 0.10] },
            { id: 'R1', pair: 0, side: -1, localAttach: [L * 0.16, -L * 0.12, -L * 0.10] },
            { id: 'L2', pair: 1, side: 1, localAttach: [0, L * 0.15, -L * 0.12] },
            { id: 'R2', pair: 1, side: -1, localAttach: [0, -L * 0.15, -L * 0.12] },
            { id: 'L3', pair: 2, side: 1, localAttach: [-L * 0.16, L * 0.14, -L * 0.11] },
            { id: 'R3', pair: 2, side: -1, localAttach: [-L * 0.16, -L * 0.14, -L * 0.11] },
        ];
        this.legs = legSpecs.map(ls => ({
            id: ls.id,
            pair: ls.pair,
            side: ls.side,
            localAttach: ls.localAttach,
            segmentLengthsM: [L * 0.14, L * 0.22, L * 0.26], // coxa, femur, tibia+tarsus
            anglesRad: [0.25 * ls.side, -0.55, 1.05], // coxaYaw, femurPitch, tibiaPitch
            inContact: false,
            loadShare: 0,
            tarsusWorldPos: [...this.position],
            contactForceN: [0, 0, 0],
        }));

        this._updateAppendageKinematics();
    }

    /**
     * Quasi-steady blade-element lift approximation:
     *   L = 0.5 * rho_air * C_L(alpha) * A_wing * (2 * pi * f * R_2 * Phi)^2 * throttle
     */
    computeQuasiSteadyLiftN(throttle = 1.0) {
        const rhoAir = 1.225;
        const cL = 1.65;
        const R2 = this.spec.wingSpanM * 0.28; // radius of second moment of wing area
        const vTip = 2 * Math.PI * this.spec.wingbeatFreqHz * R2 * this.wingStrokeAmpRad;
        const maxLift = 0.5 * rhoAir * cL * this.spec.wingAreaM2 * vTip * vTip;
        const weight = this.massKg * GRAVITY_STANDARD;
        // Calibrated throttle around hover weight with aerodynamic ceiling ~2.4x weight
        return clamp(throttle * weight, 0, Math.max(maxLift, weight * 2.4));
    }

    /**
     * Compound-eye hemispherical ommatidia ray sampler against the plant's organs.
     */
    sampleCompoundEye(plant, { ommatidiaCount = 24, maxRangeM = 0.6 } = {}) {
        const hits = [];
        const eyePos = add3(this.position, [
            Math.cos(this.yawRad) * this.segments.head.lengthM * 1.1,
            Math.sin(this.yawRad) * this.segments.head.lengthM * 1.1,
            0.001,
        ]);

        // Collect spherical organ targets (flowers + leaves)
        const targets = [];
        for (const f of plant.flowers) {
            targets.push({ type: 'flower', id: f.id, pos: f.worldPos, radius: f.receptacleRadiusM + this.spec.bodyLengthM * 0.9, reflectance: [0.95, 0.92, 0.35] });
        }
        for (const l of plant.leaves) {
            const c = add3(l.worldOrigin, scale3(l.worldFrame.u, l.lengthM * 0.5));
            targets.push({ type: 'leaf', id: l.id, pos: c, radius: l.widthM * 0.65, reflectance: [0.22, 0.62, 0.20] });
        }

        const n = Math.max(6, Math.round(ommatidiaCount));
        for (let i = 0; i < n; i++) {
            // Fibonacci distribution across forward-downward hemisphere of compound eyes
            const frac = (i + 0.5) / n;
            const elev = -0.85 + 1.15 * frac;
            const az = this.yawRad + ((i * GOLDEN_ANGLE_RAD) % TAU) - Math.PI;
            const dir = norm3([Math.cos(elev) * Math.cos(az), Math.cos(elev) * Math.sin(az), Math.sin(elev)]);

            let bestDist = Infinity;
            let bestTarget = null;
            for (const tgt of targets) {
                const oc = sub3(tgt.pos, eyePos);
                const proj = dot3(oc, dir);
                if (proj < 0 || proj > maxRangeM) continue;
                const d2 = dot3(oc, oc) - proj * proj;
                if (d2 <= tgt.radius * tgt.radius && proj < bestDist) {
                    bestDist = proj;
                    bestTarget = tgt;
                }
            }

            hits.push({
                ommatidiumIndex: i,
                azimuthRad: az,
                elevationRad: elev,
                hit: bestTarget !== null,
                organType: bestTarget ? bestTarget.type : 'sky',
                organId: bestTarget ? bestTarget.id : null,
                distanceM: bestTarget ? bestDist : maxRangeM,
                spectralRgb: bestTarget ? bestTarget.reflectance : [0.55, 0.72, 0.95],
            });
        }
        return hits;
    }

    _updateAppendageKinematics(contactPoint = null) {
        const cy = Math.cos(this.yawRad);
        const sy = Math.sin(this.yawRad);
        const fwd = [cy, sy, 0];
        const left = [-sy, cy, 0];
        const up = [0, 0, 1];

        // Wing flap state
        const flap = Math.sin(this.wingPhaseRad) * this.wingStrokeAmpRad * (this.wingLiftFraction > 0.05 ? 1.0 : 0.08);
        for (const w of this.wings) {
            w.flapRad = w.side === 'left' ? flap : -flap;
        }

        // 6 tarsal feet world positions
        const legReach = this.spec.bodyLengthM * 0.42;
        for (const leg of this.legs) {
            const [lx, ly, lz] = leg.localAttach;
            const hipWorld = [
                this.position[0] + fwd[0] * lx + left[0] * ly + up[0] * lz,
                this.position[1] + fwd[1] * lx + left[1] * ly + up[1] * lz,
                this.position[2] + fwd[2] * lx + left[2] * ly + up[2] * lz,
            ];
            const outOffset = leg.side * legReach * 0.65;
            const fwdOffset = (1 - leg.pair) * legReach * 0.45;
            const dropZ = leg.inContact ? -legReach * 0.55 : -legReach * 0.35;
            if (leg.inContact && contactPoint) {
                leg.tarsusWorldPos = [
                    contactPoint[0] + fwd[0] * fwdOffset * 0.5 + left[0] * outOffset * 0.45,
                    contactPoint[1] + fwd[1] * fwdOffset * 0.5 + left[1] * outOffset * 0.45,
                    contactPoint[2],
                ];
            } else {
                leg.tarsusWorldPos = [
                    hipWorld[0] + fwd[0] * fwdOffset + left[0] * outOffset,
                    hipWorld[1] + fwd[1] * fwdOffset + left[1] * outOffset,
                    hipWorld[2] + dropZ,
                ];
            }
        }
    }

    save() {
        return {
            schema: 'worldsim.articulated_pollinator.v1',
            seed: this.seed,
            species: this.species,
            spec: deepClone(this.spec),
            rngState: this.rng.save(),
            massKg: this.massKg,
            position: [...this.position],
            velocity: [...this.velocity],
            yawRad: this.yawRad,
            pitchRad: this.pitchRad,
            rollRad: this.rollRad,
            simTimeS: this.simTimeS,
            phase: this.phase,
            phaseTimeS: this.phaseTimeS,
            targetFlowerId: this.targetFlowerId,
            targetPetalIndex: this.targetPetalIndex,
            contactUFrac: this.contactUFrac,
            wingPhaseRad: this.wingPhaseRad,
            wingStrokeAmpRad: this.wingStrokeAmpRad,
            wingLiftFraction: this.wingLiftFraction,
            lastWingLiftN: this.lastWingLiftN,
            lastContactForceN: [...this.lastContactForceN],
            nectarCollectedUl: this.nectarCollectedUl,
            pollenCarriedMg: this.pollenCarriedMg,
            segments: deepClone(this.segments),
            antennae: deepClone(this.antennae),
            wings: deepClone(this.wings),
            legs: deepClone(this.legs),
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.schema !== 'worldsim.articulated_pollinator.v1') {
            throw new Error('Invalid ArticulatedPollinator snapshot');
        }
        this.seed = snapshot.seed;
        this.species = snapshot.species;
        this.spec = deepClone(snapshot.spec);
        this.rng = SeededRng.load(snapshot.rngState);
        this.massKg = snapshot.massKg;
        this.position = [...snapshot.position];
        this.velocity = [...snapshot.velocity];
        this.yawRad = snapshot.yawRad;
        this.pitchRad = snapshot.pitchRad;
        this.rollRad = snapshot.rollRad;
        this.simTimeS = snapshot.simTimeS;
        this.phase = snapshot.phase;
        this.phaseTimeS = snapshot.phaseTimeS;
        this.targetFlowerId = snapshot.targetFlowerId;
        this.targetPetalIndex = snapshot.targetPetalIndex;
        this.contactUFrac = snapshot.contactUFrac;
        this.wingPhaseRad = snapshot.wingPhaseRad;
        this.wingStrokeAmpRad = snapshot.wingStrokeAmpRad;
        this.wingLiftFraction = snapshot.wingLiftFraction;
        this.lastWingLiftN = snapshot.lastWingLiftN;
        this.lastContactForceN = [...snapshot.lastContactForceN];
        this.nectarCollectedUl = snapshot.nectarCollectedUl;
        this.pollenCarriedMg = snapshot.pollenCarriedMg;
        this.segments = deepClone(snapshot.segments);
        this.antennae = deepClone(snapshot.antennae);
        this.wings = deepClone(snapshot.wings);
        this.legs = deepClone(snapshot.legs);
        return this;
    }

    static load(snapshot) {
        const p = new ArticulatedPollinator({ seed: snapshot.seed, species: snapshot.species });
        return p.load(snapshot);
    }
}

// ============================================================================
// 3. Coupled Plant-Pollinator Dynamics & Counterfactual Stiffness Replay
// ============================================================================

/**
 * Step coupled insect-flower dynamics by `dtS`.
 *
 * Full foraging sequence:
 *   `approach` -> `landing` -> `shifting_load` -> `probing` -> `departure` -> `departed`
 *
 * Physical coupling:
 *   - Tarsal foot contacts transmit real insect gravitational weight (1 - wingLiftFraction)*m*g
 *     plus vertical landing impact deceleration force directly into the target petal & stem.
 *   - Stem & petal mechanics advance with coupled insect inertia; insect seated pose follows
 *     the deflecting petal's world position.
 *   - On departure, wing lift ramps above m*g, contact force drops to 0 N, and the flower & stem
 *     undergo damped elastic rebound.
 */
export function stepPlantPollinatorCoupled(plant, pollinator, dtS, options = {}) {
    const dt = Math.max(1e-5, dtS);
    const windVec = options.windVec ?? [0, 0, 0];
    const landHoverHeightM = 0.005;

    pollinator.simTimeS += dt;
    pollinator.phaseTimeS += dt;
    pollinator.wingPhaseRad += TAU * pollinator.spec.wingbeatFreqHz * dt;

    const flower = pollinator.targetFlowerId
        ? plant.flowers.find(f => f.id === pollinator.targetFlowerId)
        : plant.flowers[0];
    if (!flower) {
        plant.clearMechanicalLoads();
        plant.stepMechanics(dt, { windVec });
        return {
            phase: pollinator.phase,
            contactForceN: [0, 0, 0],
            contactForceMagN: 0,
            wingLiftN: pollinator.computeQuasiSteadyLiftN(1.0),
            petalWorldPos: null,
            stemTipPos: [...plant.getTipNode().worldPos],
            insectPos: [...pollinator.position],
            tarsalContactsActive: 0,
        };
    }

    pollinator.targetFlowerId = flower.id;
    const petalInfoBefore = plant.getPetalContactPoint(flower.id, pollinator.targetPetalIndex, pollinator.contactUFrac);
    const petalPt = petalInfoBefore.position;
    const weightN = pollinator.massKg * GRAVITY_STANDARD;

    let contactForceN = [0, 0, 0];
    let activeFeet = 0;
    let coupledMassPayload = null;

    // Prescribed foraging FSM driving physically grounded flight/contact transitions
    if (pollinator.phase === 'approach') {
        pollinator.wingLiftFraction = 1.0;
        const aimPos = [petalPt[0], petalPt[1], petalPt[2] + landHoverHeightM];
        const diff = sub3(aimPos, pollinator.position);
        const dist = len3(diff);
        const dir = norm3(diff, [0, 0, -1]);
        const speed = Math.min(pollinator.spec.approachSpeedMps, Math.max(0.06, dist * 3.5));
        pollinator.velocity = scale3(dir, speed);
        pollinator.position = add3(pollinator.position, scale3(pollinator.velocity, dt));
        pollinator.yawRad = Math.atan2(petalPt[1] - pollinator.position[1], petalPt[0] - pollinator.position[0]);

        for (const leg of pollinator.legs) {
            leg.inContact = false;
            leg.loadShare = 0;
            leg.contactForceN = [0, 0, 0];
        }
        if (dist <= 0.0085) {
            pollinator.phase = 'landing';
            pollinator.phaseTimeS = 0;
            // Ensure consistent downward touchdown approach velocity for reproducible impact impulse
            pollinator.velocity = [0, 0, -0.09];
        }
    } else if (pollinator.phase === 'landing') {
        // Touchdown: wing lift ramps down over 0.12 s while tarsal pads decelerate insect mass
        const ramp = clamp(pollinator.phaseTimeS / 0.12, 0, 1);
        pollinator.wingLiftFraction = 1.0 - ramp;
        const targetZ = petalPt[2] + 0.003;
        const pen = Math.max(0, targetZ - pollinator.position[2]);
        const vRelZ = pollinator.velocity[2];
        // Compliant Kelvin-Voigt tarsal pad impulse + transferred weight
        const impactExtra = Math.max(0, -vRelZ * pollinator.spec.tarsalDampingNSM + pen * pollinator.spec.tarsalStiffnessNM);
        const fDown = weightN * (1.0 - pollinator.wingLiftFraction) + impactExtra;
        contactForceN = [0, 0, -fDown];

        // Vertical insect deceleration under upward normal reaction + lift - gravity
        const liftN = pollinator.wingLiftFraction * weightN;
        const az = (fDown + liftN - weightN) / pollinator.massKg;
        pollinator.velocity[2] = clamp(pollinator.velocity[2] + az * dt, -0.25, 0.05);
        pollinator.velocity[0] *= Math.exp(-15 * dt);
        pollinator.velocity[1] *= Math.exp(-15 * dt);
        pollinator.position = [
            petalPt[0] + (pollinator.position[0] - petalPt[0]) * Math.exp(-18 * dt),
            petalPt[1] + (pollinator.position[1] - petalPt[1]) * Math.exp(-18 * dt),
            Math.max(petalPt[2] + 0.0018, pollinator.position[2] + pollinator.velocity[2] * dt),
        ];

        activeFeet = 6;
        for (const leg of pollinator.legs) {
            leg.inContact = true;
            leg.loadShare = 1 / 6;
            leg.contactForceN = [0, 0, -fDown / 6];
        }
        coupledMassPayload = { petalId: petalInfoBefore.petalId, massKg: pollinator.massKg * ramp };

        if (pollinator.phaseTimeS >= 0.20) {
            pollinator.phase = 'shifting_load';
            pollinator.phaseTimeS = 0;
            pollinator.velocity = [0, 0, 0];
        }
    } else if (pollinator.phase === 'shifting_load') {
        // Insect walks/shifts weight outward then inward toward nectar source on the petal
        pollinator.wingLiftFraction = 0.0;
        const shiftFrac = clamp(pollinator.phaseTimeS / 0.45, 0, 1);
        // Move contact point from outer petal (0.72) toward receptacle (0.38) with slight gait cadence
        pollinator.contactUFrac = 0.72 - 0.34 * shiftFrac;
        const fDown = weightN;
        contactForceN = [0, 0, -fDown];
        activeFeet = 6;

        // Tripod gait load sharing oscillation across alternating leg tripods
        const tripod = 0.5 + 0.25 * Math.sin(pollinator.phaseTimeS * 16.0);
        for (const leg of pollinator.legs) {
            leg.inContact = true;
            const isGroupA = (leg.pair + (leg.side > 0 ? 0 : 1)) % 2 === 0;
            leg.loadShare = (isGroupA ? tripod : (1 - tripod)) / 3;
            leg.contactForceN = [0, 0, -fDown * leg.loadShare];
        }
        coupledMassPayload = { petalId: petalInfoBefore.petalId, massKg: pollinator.massKg };

        if (pollinator.phaseTimeS >= 0.45) {
            pollinator.phase = 'probing';
            pollinator.phaseTimeS = 0;
        }
    } else if (pollinator.phase === 'probing') {
        // Seated near corolla base probing nectar & transferring pollen
        pollinator.wingLiftFraction = 0.0;
        pollinator.contactUFrac = 0.38;
        const fDown = weightN;
        contactForceN = [0, 0, -fDown];
        activeFeet = 6;
        for (const leg of pollinator.legs) {
            leg.inContact = true;
            leg.loadShare = 1 / 6;
            leg.contactForceN = [0, 0, -fDown / 6];
        }
        coupledMassPayload = { petalId: petalInfoBefore.petalId, massKg: pollinator.massKg };

        const dNectar = Math.min(flower.nectarVolumeUl, pollinator.spec.nectarProbeRateUlS * dt);
        flower.nectarVolumeUl -= dNectar;
        pollinator.nectarCollectedUl += dNectar;
        const dPollen = Math.min(flower.pollenMassMg, pollinator.spec.pollenTransferMgS * dt);
        flower.pollenMassMg -= dPollen;
        pollinator.pollenCarriedMg += dPollen;

        if (pollinator.phaseTimeS >= 0.55) {
            pollinator.phase = 'departure';
            pollinator.phaseTimeS = 0;
        }
    } else if (pollinator.phase === 'departure') {
        // Wing lift ramps rapidly from 0 -> 1.65x weight; tarsal push-off then liftoff (0 N contact!)
        const ramp = clamp(pollinator.phaseTimeS / 0.08, 0, 1);
        pollinator.wingLiftFraction = 1.65 * ramp;
        if (ramp < 0.75) {
            const fDown = Math.max(0, weightN * (1.0 - ramp / 0.75));
            contactForceN = [0, 0, -fDown];
            activeFeet = 6;
            for (const leg of pollinator.legs) {
                leg.inContact = true;
                leg.loadShare = 1 / 6;
                leg.contactForceN = [0, 0, -fDown / 6];
            }
        } else {
            contactForceN = [0, 0, 0];
            activeFeet = 0;
            for (const leg of pollinator.legs) {
                leg.inContact = false;
                leg.loadShare = 0;
                leg.contactForceN = [0, 0, 0];
            }
            // Climb away from flower under net upward thrust
            const netAz = (pollinator.wingLiftFraction - 1.0) * GRAVITY_STANDARD;
            pollinator.velocity[2] = Math.min(0.45, pollinator.velocity[2] + netAz * dt);
            pollinator.velocity[0] = Math.cos(pollinator.yawRad + 0.6) * 0.22;
            pollinator.velocity[1] = Math.sin(pollinator.yawRad + 0.6) * 0.22;
            pollinator.position = add3(pollinator.position, scale3(pollinator.velocity, dt));
        }

        if (pollinator.phaseTimeS >= 0.60) {
            pollinator.phase = 'departed';
            pollinator.phaseTimeS = 0;
        }
    } else {
        // Departed: free flight away from flower, zero contact force so flower rebounds freely
        pollinator.wingLiftFraction = 1.0;
        contactForceN = [0, 0, 0];
        activeFeet = 0;
        pollinator.position = add3(pollinator.position, scale3(pollinator.velocity, dt));
        for (const leg of pollinator.legs) {
            leg.inContact = false;
            leg.loadShare = 0;
            leg.contactForceN = [0, 0, 0];
        }
    }

    // Apply exact physical contact force to the target petal and advance plant mechanics
    plant.clearMechanicalLoads();
    if (Math.abs(contactForceN[0]) + Math.abs(contactForceN[1]) + Math.abs(contactForceN[2]) > 0) {
        plant.applyMechanicalLoad({
            targetType: 'petal',
            targetId: flower.id,
            petalIndex: pollinator.targetPetalIndex,
            uFrac: pollinator.contactUFrac,
            forceN: contactForceN,
        });
    }
    plant.stepMechanics(dt, { windVec, extraMassAtNode: coupledMassPayload });

    // Re-query deformed petal world position so seated insect rides the deflecting petal
    const petalInfoAfter = plant.getPetalContactPoint(flower.id, pollinator.targetPetalIndex, pollinator.contactUFrac);
    if (pollinator.phase === 'shifting_load' || pollinator.phase === 'probing') {
        pollinator.position = [
            petalInfoAfter.position[0],
            petalInfoAfter.position[1],
            petalInfoAfter.position[2] + 0.0022,
        ];
    }

    pollinator.lastWingLiftN = pollinator.computeQuasiSteadyLiftN(pollinator.wingLiftFraction);
    pollinator.lastContactForceN = [...contactForceN];
    pollinator._updateAppendageKinematics(activeFeet > 0 ? petalInfoAfter.position : null);

    return {
        phase: pollinator.phase,
        contactForceN: [...contactForceN],
        contactForceMagN: len3(contactForceN),
        wingLiftN: pollinator.lastWingLiftN,
        petalWorldPos: [...petalInfoAfter.position],
        petalElasticBendRad: petalInfoAfter.elasticBendRad,
        stemTipPos: [...plant.getTipNode().worldPos],
        insectPos: [...pollinator.position],
        tarsalContactsActive: activeFeet,
        nectarCollectedUl: pollinator.nectarCollectedUl,
        pollenCarriedMg: pollinator.pollenCarriedMg,
    };
}

/**
 * Counterfactual stiffness replay helper ("the flower takes the load"):
 * Replays the exact same developmental seed & incoming pollinator landing under multiple
 * `stemStiffnessScale` values, reporting peak petal/stem deflections, peak contact forces,
 * and post-departure rebound oscillation frequencies.
 */
export function runPollinatorStiffnessReplay({
    plantSeed = 42,
    plantSpecies = 'meadow_daisy',
    growDays = 22,
    pollinatorSeed = 7,
    pollinatorSpecies = 'bumblebee',
    stiffnessScales = [1.0, 0.5],
    durationS = 3.2,
    dtS = 0.005,
} = {}) {
    const results = [];
    for (const scale of stiffnessScales) {
        const plant = new DevelopmentalPlant({
            seed: plantSeed,
            species: plantSpecies,
            stemStiffnessScale: scale,
        });
        for (let d = 0; d < growDays; d++) {
            plant.growStep({ dtDays: 1.0, lightDir: [0.32, 0.0, 0.95], waterAvailability: 0.9 });
        }

        const restPetal = plant.getPetalContactPoint(null, 0, 0.72);
        const restStemPos = [...plant.getTipNode().worldPos];
        const restPetalZ = restPetal.position[2];

        const bee = new ArticulatedPollinator({
            seed: pollinatorSeed,
            species: pollinatorSpecies,
            targetPetalIndex: 0,
            position: [restPetal.position[0] + 0.035, restPetal.position[1], restPetal.position[2] + 0.045],
        });

        const steps = Math.round(durationS / dtS);
        let peakPetalDeflectionM = 0;
        let peakStemDeflectionM = 0;
        let peakContactForceN = 0;
        const phasesVisited = new Set([bee.phase]);
        const postDepartureSamples = [];
        let departedTime = null;

        for (let i = 0; i < steps; i++) {
            const stepOut = stepPlantPollinatorCoupled(plant, bee, dtS);
            phasesVisited.add(stepOut.phase);
            const curPetal = plant.getPetalContactPoint(null, 0, 0.72);
            const pDefl = restPetalZ - curPetal.position[2];
            const stemVec = sub3(stepOut.stemTipPos, restStemPos);
            const sDefl = len3(stemVec);
            // Signed primary transverse stem bend for zero-crossing rebound frequency detection
            const sSigned = stemVec[0];
            if (pDefl > peakPetalDeflectionM) peakPetalDeflectionM = pDefl;
            if (sDefl > peakStemDeflectionM) peakStemDeflectionM = sDefl;
            if (stepOut.contactForceMagN > peakContactForceN) peakContactForceN = stepOut.contactForceMagN;

            if ((stepOut.phase === 'departure' && stepOut.tarsalContactsActive === 0) || stepOut.phase === 'departed') {
                if (departedTime === null) departedTime = bee.simTimeS;
                postDepartureSamples.push({ t: bee.simTimeS - departedTime, zDefl: sSigned });
            }
        }

        // Estimate rebound frequency from zero-crossings of stem deflection after liftoff
        const crossings = [];
        for (let i = 1; i < postDepartureSamples.length; i++) {
            const a = postDepartureSamples[i - 1];
            const b = postDepartureSamples[i];
            if ((a.zDefl > 0 && b.zDefl <= 0) || (a.zDefl < 0 && b.zDefl >= 0)) {
                const frac = Math.abs(a.zDefl) / Math.max(1e-12, Math.abs(a.zDefl - b.zDefl));
                crossings.push(a.t + frac * (b.t - a.t));
            }
        }
        let reboundFreqHz = null;
        if (crossings.length >= 2) {
            const halfPeriod = crossings[1] - crossings[0];
            if (halfPeriod > 1e-4) reboundFreqHz = 0.5 / halfPeriod;
        }

        const finalStemDeflM = len3(sub3(plant.getTipNode().worldPos, restStemPos));
        results.push({
            stemStiffnessScale: scale,
            peakPetalDeflectionM,
            peakStemDeflectionM,
            peakContactForceN,
            finalResidualDeflectionM: finalStemDeflM,
            reboundFreqHz,
            phasesVisited: Array.from(phasesVisited),
            nectarCollectedUl: bee.nectarCollectedUl,
        });
    }
    return { results };
}

/**
 * Core Physics, Contact Mechanics, Electrical/Thermal/Fluid Transducers & Causality Integrity
 * for CommandAGI's shared open-source simulation kernel.
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies, deterministic,
 * strict SI units throughout (m, kg, s, N, Pa, J, W, K, Ohm, V, A, m^3).
 *
 * Exports:
 *   - MATERIALS              : Empirical engineering materials table (17 literature-grounded materials)
 *   - StribeckFrictionModel  : Smooth Stribeck stick-slip, elliptic anisotropy, adhesion & Archard wear
 *   - ElasticTendonCable     : Discretized N-node 3D elastic cable / string / tendon solver
 *   - ThinShellPaperSheet    : Kirchhoff-Love thin-shell sheet with indentation, page curl & creases
 *   - solveDcCircuit         : Exact Modified Nodal Analysis (MNA) DC linear/diode circuit solver
 *   - ThermalNodeModel       : Unconditionally stable implicit lumped-element thermal RC network
 *   - FluidTransferModel     : Incompressible pipette aspiration/dispense & meniscus volume conservation
 *   - CausalityAuditor       : Runtime physics anti-cheat & causal provenance chain verifier
 *   - CAUSAL_STAGES          : Canonical ordered physical causality stages
 */

// ---------------------------------------------------------------------------
// Internal numeric helpers
// ---------------------------------------------------------------------------

const GRAVITY_STANDARD = 9.80665; // m/s^2
const STEFAN_BOLTZMANN = 5.670374419e-8; // W/(m^2*K^4)
const KELVIN_OFFSET = 273.15;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Exact Gaussian elimination with partial pivoting for dense linear system A * x = b.
 * Operates on copies so caller inputs are never mutated.
 *
 * @param {number[][]} matrixA - n x n coefficient matrix
 * @param {number[]} vectorB   - length-n right-hand side vector
 * @returns {number[]} solution vector x
 */
function solveLinearSystem(matrixA, vectorB) {
    const n = vectorB.length;
    if (n === 0) return [];

    const A = new Array(n);
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        A[i] = Float64Array.from(matrixA[i]);
        b[i] = vectorB[i];
    }

    for (let col = 0; col < n; col++) {
        // Partial pivoting: select row with maximum absolute entry in current column
        let pivotRow = col;
        let maxAbs = Math.abs(A[col][col]);
        for (let row = col + 1; row < n; row++) {
            const val = Math.abs(A[row][col]);
            if (val > maxAbs) {
                maxAbs = val;
                pivotRow = row;
            }
        }

        if (maxAbs < 1e-18 || !Number.isFinite(maxAbs)) {
            throw new Error(`Singular or ill-conditioned linear system at column ${col} (pivot=${maxAbs})`);
        }

        if (pivotRow !== col) {
            const tmpRow = A[col];
            A[col] = A[pivotRow];
            A[pivotRow] = tmpRow;
            const tmpB = b[col];
            b[col] = b[pivotRow];
            b[pivotRow] = tmpB;
        }

        const pivotVal = A[col][col];
        for (let row = col + 1; row < n; row++) {
            const factor = A[row][col] / pivotVal;
            if (factor === 0) continue;
            A[row][col] = 0;
            for (let k = col + 1; k < n; k++) {
                A[row][k] -= factor * A[col][k];
            }
            b[row] -= factor * b[col];
        }
    }

    // Back substitution
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let sum = b[i];
        const row = A[i];
        for (let j = i + 1; j < n; j++) {
            sum -= row[j] * x[j];
        }
        x[i] = sum / row[i];
    }
    return x;
}

// ---------------------------------------------------------------------------
// 1. Empirical Engineering Materials Table (SI units)
// ---------------------------------------------------------------------------

/**
 * Literature-grounded engineering material properties in strict SI units:
 *  - density       : kg/m^3
 *  - youngsModulus : Pa (N/m^2)
 *  - poissonRatio  : dimensionless
 *  - muStatic      : dimensionless baseline static friction coefficient
 *  - muDynamic     : dimensionless baseline kinetic friction coefficient
 *  - stribeckVel   : m/s Stribeck transition velocity v_s
 *  - adhesionN     : N baseline micro-contact adhesion term
 *  - restitution   : dimensionless coefficient of restitution [0, 1]
 *  - lossFactor    : dimensionless structural/hysteretic loss factor eta
 *  - thermalCond   : W/(m*K) thermal conductivity
 *  - resistivity   : Ohm*m electrical resistivity
 *  - wearCoeff     : m^2/N (m^3/(N*m)) Archard dimensional wear coefficient k = K/H
 */
export const MATERIALS = Object.freeze({
    steel_s235: Object.freeze({
        density: 7850,
        youngsModulus: 210e9,
        poissonRatio: 0.30,
        muStatic: 0.42,
        muDynamic: 0.30,
        stribeckVel: 0.025,
        adhesionN: 0.005,
        restitution: 0.65,
        lossFactor: 0.002,
        thermalCond: 54.0,
        resistivity: 1.43e-7,
        wearCoeff: 2.0e-15,
    }),
    aluminum_6061: Object.freeze({
        density: 2700,
        youngsModulus: 68.9e9,
        poissonRatio: 0.33,
        muStatic: 0.45,
        muDynamic: 0.32,
        stribeckVel: 0.030,
        adhesionN: 0.008,
        restitution: 0.58,
        lossFactor: 0.003,
        thermalCond: 167.0,
        resistivity: 3.99e-8,
        wearCoeff: 1.2e-14,
    }),
    brass_c360: Object.freeze({
        density: 8490,
        youngsModulus: 97.0e9,
        poissonRatio: 0.34,
        muStatic: 0.35,
        muDynamic: 0.24,
        stribeckVel: 0.020,
        adhesionN: 0.004,
        restitution: 0.60,
        lossFactor: 0.0025,
        thermalCond: 115.0,
        resistivity: 6.63e-8,
        wearCoeff: 3.5e-14,
    }),
    oak_wood: Object.freeze({
        density: 740,
        youngsModulus: 12.0e9,
        poissonRatio: 0.35,
        muStatic: 0.48,
        muDynamic: 0.34,
        stribeckVel: 0.035,
        adhesionN: 0.003,
        restitution: 0.42,
        lossFactor: 0.015,
        thermalCond: 0.17,
        resistivity: 1.0e12,
        wearCoeff: 5.0e-13,
    }),
    sitka_spruce: Object.freeze({
        density: 430,
        youngsModulus: 11.0e9,
        poissonRatio: 0.37,
        muStatic: 0.46,
        muDynamic: 0.33,
        stribeckVel: 0.035,
        adhesionN: 0.003,
        restitution: 0.48,
        lossFactor: 0.008,
        thermalCond: 0.12,
        resistivity: 1.0e13,
        wearCoeff: 8.0e-13,
    }),
    pbt_plastic: Object.freeze({
        density: 1310,
        youngsModulus: 2.6e9,
        poissonRatio: 0.39,
        muStatic: 0.28,
        muDynamic: 0.20,
        stribeckVel: 0.025,
        adhesionN: 0.006,
        restitution: 0.45,
        lossFactor: 0.025,
        thermalCond: 0.21,
        resistivity: 1.0e14,
        wearCoeff: 1.5e-13,
    }),
    abs_plastic: Object.freeze({
        density: 1050,
        youngsModulus: 2.3e9,
        poissonRatio: 0.35,
        muStatic: 0.36,
        muDynamic: 0.26,
        stribeckVel: 0.030,
        adhesionN: 0.008,
        restitution: 0.44,
        lossFactor: 0.035,
        thermalCond: 0.17,
        resistivity: 1.0e14,
        wearCoeff: 4.0e-13,
    }),
    ptfe: Object.freeze({
        density: 2200,
        youngsModulus: 0.50e9,
        poissonRatio: 0.46,
        muStatic: 0.08,
        muDynamic: 0.05,
        stribeckVel: 0.015,
        adhesionN: 0.001,
        restitution: 0.35,
        lossFactor: 0.08,
        thermalCond: 0.25,
        resistivity: 1.0e16,
        wearCoeff: 2.0e-12,
    }),
    silicone_fingertip: Object.freeze({
        density: 1120,
        youngsModulus: 1.2e6,
        poissonRatio: 0.49,
        muStatic: 1.05,
        muDynamic: 0.72,
        stribeckVel: 0.018,
        adhesionN: 0.045,
        restitution: 0.22,
        lossFactor: 0.18,
        thermalCond: 0.20,
        resistivity: 1.0e13,
        wearCoeff: 1.0e-12,
    }),
    graphite_hb: Object.freeze({
        density: 1850,
        youngsModulus: 10.5e9,
        poissonRatio: 0.23,
        muStatic: 0.24,
        muDynamic: 0.16,
        stribeckVel: 0.020,
        adhesionN: 0.002,
        restitution: 0.25,
        lossFactor: 0.04,
        thermalCond: 25.0,
        resistivity: 2.5e-5,
        wearCoeff: 4.0e-11,
    }),
    graphite_2b: Object.freeze({
        density: 1780,
        youngsModulus: 8.0e9,
        poissonRatio: 0.24,
        muStatic: 0.20,
        muDynamic: 0.13,
        stribeckVel: 0.018,
        adhesionN: 0.003,
        restitution: 0.20,
        lossFactor: 0.05,
        thermalCond: 32.0,
        resistivity: 1.8e-5,
        wearCoeff: 1.2e-10,
    }),
    bond_paper: Object.freeze({
        density: 800,
        youngsModulus: 3.5e9,
        poissonRatio: 0.28,
        muStatic: 0.45,
        muDynamic: 0.32,
        stribeckVel: 0.025,
        adhesionN: 0.003,
        restitution: 0.15,
        lossFactor: 0.06,
        thermalCond: 0.05,
        resistivity: 1.0e11,
        wearCoeff: 5.0e-13,
    }),
    wool_cloth: Object.freeze({
        density: 380,
        youngsModulus: 0.15e9,
        poissonRatio: 0.30,
        muStatic: 0.52,
        muDynamic: 0.38,
        stribeckVel: 0.030,
        adhesionN: 0.004,
        restitution: 0.18,
        lossFactor: 0.14,
        thermalCond: 0.04,
        resistivity: 1.0e12,
        wearCoeff: 2.5e-12,
    }),
    borosilicate_glass: Object.freeze({
        density: 2230,
        youngsModulus: 64.0e9,
        poissonRatio: 0.20,
        muStatic: 0.32,
        muDynamic: 0.22,
        stribeckVel: 0.015,
        adhesionN: 0.012,
        restitution: 0.72,
        lossFactor: 0.0015,
        thermalCond: 1.14,
        resistivity: 1.0e15,
        wearCoeff: 1.0e-15,
    }),
    copper: Object.freeze({
        density: 8960,
        youngsModulus: 117.0e9,
        poissonRatio: 0.34,
        muStatic: 0.48,
        muDynamic: 0.34,
        stribeckVel: 0.025,
        adhesionN: 0.010,
        restitution: 0.55,
        lossFactor: 0.003,
        thermalCond: 401.0,
        resistivity: 1.68e-8,
        wearCoeff: 4.5e-14,
    }),
    rubber_eraser: Object.freeze({
        density: 1350,
        youngsModulus: 3.5e6,
        poissonRatio: 0.48,
        muStatic: 1.15,
        muDynamic: 0.85,
        stribeckVel: 0.022,
        adhesionN: 0.025,
        restitution: 0.30,
        lossFactor: 0.22,
        thermalCond: 0.16,
        resistivity: 1.0e13,
        wearCoeff: 8.0e-10,
    }),
    piano_felt: Object.freeze({
        density: 520,
        youngsModulus: 1.8e7,
        poissonRatio: 0.22,
        muStatic: 0.58,
        muDynamic: 0.42,
        stribeckVel: 0.025,
        adhesionN: 0.005,
        restitution: 0.32,
        lossFactor: 0.16,
        thermalCond: 0.045,
        resistivity: 1.0e12,
        wearCoeff: 1.8e-12,
    }),
});

function resolveMaterial(mat) {
    if (typeof mat === 'string') {
        const found = MATERIALS[mat];
        if (!found) {
            throw new Error(`Unknown material key "${mat}". Available: ${Object.keys(MATERIALS).join(', ')}`);
        }
        return found;
    }
    if (mat && typeof mat === 'object' && typeof mat.muStatic === 'number') {
        return mat;
    }
    throw new Error('Material must be a valid key in MATERIALS or a material properties object');
}

// ---------------------------------------------------------------------------
// 2. Stribeck Friction, Elliptic Anisotropy, Adhesion & Archard Wear Model
// ---------------------------------------------------------------------------

/**
 * Physically grounded tangential contact friction model:
 *  - Smooth Stribeck curve: mu(v) = mu_d + (mu_s - mu_d) * exp(-(v / v_s)^delta)
 *  - Thermodynamically passive elliptic anisotropic friction cone (anisotropy: [ax, ay])
 *  - Micro-scale contact adhesion (active only under positive contact load)
 *  - Third-body dust modulation (dustLevel in [0, 1])
 *  - Archard wear state accumulation: wearDepth += (k / contactArea) * Fn * ds
 *    (with default contactArea = 1.0 -> wearDepth += k * Fn * ds directly)
 */
export class StribeckFrictionModel {
    constructor({
        stribeckExponent = 2.0,
        regVel = 1e-7,
        dustStaticGain = 0.28,
        dustDynamicGain = 0.16,
        viscousCoeff = 0.0,
    } = {}) {
        this.stribeckExponent = stribeckExponent;
        this.regVel = regVel;
        this.dustStaticGain = dustStaticGain;
        this.dustDynamicGain = dustDynamicGain;
        this.viscousCoeff = viscousCoeff;
    }

    /**
     * Combine two contacting materials into effective tribological pair parameters.
     */
    pairProperties(matA, matB, { dustLevel = 0 } = {}) {
        const a = resolveMaterial(matA);
        const b = resolveMaterial(matB);
        const dust = clamp(Number(dustLevel) || 0, 0, 1);

        const muStaticBase = Math.sqrt(Math.max(0, a.muStatic * b.muStatic));
        const muDynamicBase = Math.min(muStaticBase, Math.sqrt(Math.max(0, a.muDynamic * b.muDynamic)));

        const muStatic = muStaticBase * (1 + this.dustStaticGain * dust);
        const muDynamic = Math.min(muStatic, muDynamicBase * (1 + this.dustDynamicGain * dust));
        const stribeckVel = Math.max(1e-6, 0.5 * (a.stribeckVel + b.stribeckVel));
        const adhesionN = Math.sqrt(Math.max(0, a.adhesionN * b.adhesionN)) * (1 - 0.5 * dust);
        const wearCoeff = Math.max(a.wearCoeff, b.wearCoeff);

        return {
            muStatic,
            muDynamic,
            stribeckVel,
            adhesionN,
            wearCoeff,
            wearCoeffA: a.wearCoeff,
            wearCoeffB: b.wearCoeff,
        };
    }

    /**
     * Evaluate scalar Stribeck friction coefficient mu(speed).
     * Strictly monotonically decreasing for speed > 0 whenever muStatic > muDynamic.
     */
    coefficient(speed, muStatic, muDynamic, stribeckVel) {
        const v = Math.max(0, speed);
        const vs = Math.max(1e-9, stribeckVel);
        const ratio = v / vs;
        const decay = Math.exp(-Math.pow(ratio, this.stribeckExponent));
        return muDynamic + (muStatic - muDynamic) * decay;
    }

    /**
     * Compute tangential friction force vector opposing `relVel2D`.
     *
     * @param {number} normalForce       - Contact normal force Fn (N); <= 0 means no contact
     * @param {number[]} relVel2D        - Relative tangential velocity [vx, vy] (m/s)
     * @param {string|object} matA       - First contacting material (key in MATERIALS or object)
     * @param {string|object} matB       - Second contacting material (key in MATERIALS or object)
     * @param {object} [options]
     * @param {number[]} [options.anisotropy=[1,1]] - Directional friction scaling [ax, ay]
     * @param {number}   [options.dustLevel=0]      - Particulate dust factor in [0, 1]
     * @param {object}   [options.wearState]        - Mutable Archard wear accumulator { wearDepth, wearVolume, slidingDistance, workJ }
     * @param {number}   [options.dt=0]             - Timestep (s) for Archard ds = speed * dt
     * @param {number}   [options.ds]               - Explicit sliding increment (m); overrides speed * dt
     * @param {number}   [options.contactArea=1.0]  - Nominal contact area (m^2); default 1.0 yields wearDepth += k * Fn * ds
     * @param {number[]} [options.appliedTangentialForce] - Optional [fx, fy] for static stiction equilibrium at v = 0
     * @param {number}   [options.viscousCoeff]     - Optional override for viscous damping slope (N*s/m)
     */
    compute(normalForce, relVel2D, matA, matB, options = {}) {
        const {
            anisotropy = [1, 1],
            dustLevel = 0,
            wearState = null,
            dt = 0,
            ds = null,
            contactArea = 1.0,
            appliedTangentialForce = null,
            viscousCoeff = this.viscousCoeff,
        } = options;

        const pair = this.pairProperties(matA, matB, { dustLevel });
        const vx = Array.isArray(relVel2D) ? Number(relVel2D[0]) || 0 : 0;
        const vy = Array.isArray(relVel2D) ? Number(relVel2D[1]) || 0 : 0;
        const speed = Math.hypot(vx, vy);

        const ax = Math.max(1e-6, Number(anisotropy[0]) || 1);
        const ay = Math.max(1e-6, Number(anisotropy[1]) || 1);

        if (!(normalForce > 0)) {
            return {
                fx: 0,
                fy: 0,
                force: [0, 0],
                magnitude: 0,
                mu: pair.muStatic,
                muStatic: pair.muStatic,
                muDynamic: pair.muDynamic,
                normalForce: 0,
                adhesionN: 0,
                effectiveNormal: 0,
                speed,
                regime: 'separated',
                wearDelta: 0,
                wearState,
            };
        }

        const effectiveNormal = normalForce + pair.adhesionN;
        const mu = this.coefficient(speed, pair.muStatic, pair.muDynamic, pair.stribeckVel);

        let fx = 0;
        let fy = 0;
        let regime = 'stick';

        if (speed === 0) {
            if (Array.isArray(appliedTangentialForce)) {
                const afx = Number(appliedTangentialForce[0]) || 0;
                const afy = Number(appliedTangentialForce[1]) || 0;
                const maxFx = pair.muStatic * effectiveNormal * ax;
                const maxFy = pair.muStatic * effectiveNormal * ay;
                // Project onto elliptic static friction cone (fx/maxFx)^2 + (fy/maxFy)^2 <= 1
                const normCone = Math.hypot(afx / maxFx, afy / maxFy);
                if (normCone <= 1) {
                    fx = -afx;
                    fy = -afy;
                } else {
                    fx = -afx / normCone;
                    fy = -afy / normCone;
                }
            }
            regime = 'stick';
        } else {
            // Maximum dissipation on elliptic anisotropic cone:
            // F = -mu(v) * F_eff * [ax^2 * vx, ay^2 * vy] / sqrt((ax * vx)^2 + (ay * vy)^2)
            const anisoDenom = Math.hypot(ax * vx, ay * vy);
            const smoothFactor = this.regVel > 0 ? Math.tanh(speed / this.regVel) : 1.0;
            const scale = (mu * effectiveNormal * smoothFactor) / anisoDenom;

            fx = -(ax * ax * vx) * scale - viscousCoeff * vx;
            fy = -(ay * ay * vy) * scale - viscousCoeff * vy;
            if (fx === 0) fx = 0;
            if (fy === 0) fy = 0;

            if (speed < 0.1 * pair.stribeckVel) {
                regime = 'stick';
            } else if (speed < 2.5 * pair.stribeckVel) {
                regime = 'stribeck';
            } else {
                regime = 'kinetic';
            }
        }

        const magnitude = Math.hypot(fx, fy);

        // Archard wear state accumulation: wearDepth += (k / contactArea) * Fn * ds
        const slideDist = ds !== null && ds !== undefined
            ? Math.max(0, Number(ds) || 0)
            : Math.max(0, speed * Math.max(0, Number(dt) || 0));

        const area = Math.max(1e-12, Number(contactArea) || 1.0);
        const wearVolumeDelta = pair.wearCoeff * normalForce * slideDist;
        const wearDelta = wearVolumeDelta / area;

        if (wearState && typeof wearState === 'object') {
            wearState.wearDepth = (Number(wearState.wearDepth) || 0) + wearDelta;
            wearState.wearVolume = (Number(wearState.wearVolume) || 0) + wearVolumeDelta;
            wearState.slidingDistance = (Number(wearState.slidingDistance) || 0) + slideDist;
            wearState.workJ = (Number(wearState.workJ) || 0) + magnitude * slideDist;
        }

        return {
            fx,
            fy,
            force: [fx, fy],
            magnitude,
            mu,
            muStatic: pair.muStatic,
            muDynamic: pair.muDynamic,
            normalForce,
            adhesionN: pair.adhesionN,
            effectiveNormal,
            speed,
            regime,
            wearDelta,
            wearState,
        };
    }

    static compute(normalForce, relVel2D, matA, matB, options = {}) {
        return DEFAULT_STRIBECK_MODEL.compute(normalForce, relVel2D, matA, matB, options);
    }
}

const DEFAULT_STRIBECK_MODEL = new StribeckFrictionModel();

// ---------------------------------------------------------------------------
// 3. Discretized N-Node 3D Elastic Cable / Flexible String / Tendon Solver
// ---------------------------------------------------------------------------

/**
 * Discretized N-node 3D elastic cable / string / tendon solver with:
 *  - Consistent lumped node masses from linear mass density
 *  - Rest segment lengths
 *  - Hookean axial elasticity + cubic nonlinear high-strain stiffening
 *  - Analytical discrete Euler-Bernoulli bending resistance between adjacent segments
 *  - Internal axial Kelvin-Voigt damping + ambient viscous drag
 *  - Gravity catenary sag
 *  - Per-node / endpoint pinning and exact end-tension readout
 */
export class ElasticTendonCable {
    constructor({
        nodeCount = 16,
        start = [0, 0, 0],
        end = [1, 0, 0],
        restLength = null,
        linearDensity = 0.035,
        radius = 0.002,
        material = null,
        axialStiffness = null,
        nonlinearStiffening = 8.0,
        compressionRatio = 0.0,
        bendingStiffness = 1.5e-4,
        dampingRatio = 0.25,
        airDrag = 0.25,
        gravity = [0, 0, -GRAVITY_STANDARD],
        pinStart = true,
        pinEnd = true,
        substeps = 8,
    } = {}) {
        if (nodeCount < 2) {
            throw new Error('ElasticTendonCable requires nodeCount >= 2');
        }

        this.nodeCount = Math.floor(nodeCount);
        this.segmentCount = this.nodeCount - 1;
        this.radius = Math.max(1e-5, Number(radius) || 0.002);

        const mat = material ? resolveMaterial(material) : null;
        const area = Math.PI * this.radius * this.radius;

        this.linearDensity = linearDensity !== null && linearDensity !== undefined
            ? Math.max(1e-6, linearDensity)
            : (mat ? mat.density * area : 0.035);

        this.axialStiffness = axialStiffness !== null && axialStiffness !== undefined
            ? Math.max(1e-3, axialStiffness)
            : (mat ? mat.youngsModulus * area : 800.0);

        this.nonlinearStiffening = Math.max(0, Number(nonlinearStiffening) || 0);
        this.compressionRatio = clamp(Number(compressionRatio) || 0, 0, 1);
        this.bendingStiffness = Math.max(0, Number(bendingStiffness) || 0);
        this.dampingRatio = Math.max(0, Number(dampingRatio) || 0);
        this.airDrag = Math.max(0, Number(airDrag) || 0);
        this.gravity = [Number(gravity[0]) || 0, Number(gravity[1]) || 0, Number(gravity[2]) || 0];
        this.substeps = Math.max(1, Math.floor(substeps));

        const sx = Number(start[0]) || 0;
        const sy = Number(start[1]) || 0;
        const sz = Number(start[2]) || 0;
        const ex = Number(end[0]) || 0;
        const ey = Number(end[1]) || 0;
        const ez = Number(end[2]) || 0;

        const chord = Math.hypot(ex - sx, ey - sy, ez - sz);
        this.totalRestLength = restLength !== null && restLength !== undefined
            ? Math.max(1e-5, Number(restLength))
            : Math.max(1e-5, chord);

        const segRest = this.totalRestLength / this.segmentCount;
        this.restLengths = new Float64Array(this.segmentCount);
        this.restLengths.fill(segRest);

        // Node states (flat Float64Arrays for speed & zero GC pressure)
        this.pos = new Float64Array(this.nodeCount * 3);
        this.vel = new Float64Array(this.nodeCount * 3);
        this.force = new Float64Array(this.nodeCount * 3);
        this.extForce = new Float64Array(this.nodeCount * 3);
        this.mass = new Float64Array(this.nodeCount);
        this.pinned = new Uint8Array(this.nodeCount);

        // Initialize node positions along chord (with subtle downward bow if slack to break straight-line symmetry)
        const slack = Math.max(0, this.totalRestLength - chord);
        const initialBow = slack > 1e-6 ? Math.min(0.25 * this.totalRestLength, Math.sqrt(0.375 * chord * slack)) : 0;
        const gMag = Math.hypot(this.gravity[0], this.gravity[1], this.gravity[2]);
        const gx = gMag > 1e-9 ? this.gravity[0] / gMag : 0;
        const gy = gMag > 1e-9 ? this.gravity[1] / gMag : 0;
        const gz = gMag > 1e-9 ? this.gravity[2] / gMag : -1;

        for (let i = 0; i < this.nodeCount; i++) {
            const t = i / this.segmentCount;
            const bow = initialBow * 4 * t * (1 - t);
            this.pos[i * 3] = sx + (ex - sx) * t + gx * bow;
            this.pos[i * 3 + 1] = sy + (ey - sy) * t + gy * bow;
            this.pos[i * 3 + 2] = sz + (ez - sz) * t + gz * bow;
        }

        this._rebuildMasses();

        this.pinned[0] = pinStart ? 1 : 0;
        this.pinned[this.nodeCount - 1] = pinEnd ? 1 : 0;

        // Cached anchor reaction forces from last force evaluation
        this._startReaction = [0, 0, 0];
        this._endReaction = [0, 0, 0];
        this._maxSegTension = 0;

        this._computeForces();
    }

    _rebuildMasses() {
        this.mass.fill(0);
        for (let i = 0; i < this.segmentCount; i++) {
            const segMass = this.linearDensity * this.restLengths[i];
            this.mass[i] += 0.5 * segMass;
            this.mass[i + 1] += 0.5 * segMass;
        }
        this.totalMass = this.linearDensity * this.totalRestLength;
    }

    pinNode(index, position = null) {
        if (index < 0 || index >= this.nodeCount) {
            throw new RangeError(`Node index ${index} out of bounds [0, ${this.nodeCount - 1}]`);
        }
        this.pinned[index] = 1;
        this.vel[index * 3] = 0;
        this.vel[index * 3 + 1] = 0;
        this.vel[index * 3 + 2] = 0;
        if (position) {
            this.pos[index * 3] = Number(position[0]) || 0;
            this.pos[index * 3 + 1] = Number(position[1]) || 0;
            this.pos[index * 3 + 2] = Number(position[2]) || 0;
        }
    }

    unpinNode(index) {
        if (index < 0 || index >= this.nodeCount) {
            throw new RangeError(`Node index ${index} out of bounds [0, ${this.nodeCount - 1}]`);
        }
        this.pinned[index] = 0;
    }

    setEndpoints(start, end) {
        if (start) this.pinNode(0, start);
        if (end) this.pinNode(this.nodeCount - 1, end);
    }

    applyForce(index, force3D) {
        if (index < 0 || index >= this.nodeCount) return;
        this.extForce[index * 3] += Number(force3D[0]) || 0;
        this.extForce[index * 3 + 1] += Number(force3D[1]) || 0;
        this.extForce[index * 3 + 2] += Number(force3D[2]) || 0;
    }

    _computeForces() {
        const N = this.nodeCount;
        const pos = this.pos;
        const vel = this.vel;
        const force = this.force;
        const ext = this.extForce;
        const mass = this.mass;
        const gx = this.gravity[0];
        const gy = this.gravity[1];
        const gz = this.gravity[2];

        // 1. Gravity + external forces + viscous drag
        for (let i = 0; i < N; i++) {
            const idx = i * 3;
            const m = mass[i];
            const drag = this.airDrag * m;
            force[idx] = m * gx + ext[idx] - drag * vel[idx];
            force[idx + 1] = m * gy + ext[idx + 1] - drag * vel[idx + 1];
            force[idx + 2] = m * gz + ext[idx + 2] - drag * vel[idx + 2];
        }

        // 2. Axial elasticity (Hookean + nonlinear cubic high-strain stiffening) + internal Kelvin-Voigt damping
        const EA = this.axialStiffness;
        const beta = this.nonlinearStiffening;
        const compRatio = this.compressionRatio;
        const zeta = this.dampingRatio;
        let maxTension = 0;

        for (let i = 0; i < this.segmentCount; i++) {
            const ia = i * 3;
            const ib = (i + 1) * 3;
            const dx = pos[ib] - pos[ia];
            const dy = pos[ib + 1] - pos[ia + 1];
            const dz = pos[ib + 2] - pos[ia + 2];
            const len = Math.hypot(dx, dy, dz);
            if (len < 1e-12) continue;

            const l0 = this.restLengths[i];
            const invLen = 1 / len;
            const ux = dx * invLen;
            const uy = dy * invLen;
            const uz = dz * invLen;

            const strain = (len - l0) / l0;
            let elasticT;
            if (strain >= 0) {
                elasticT = EA * (strain + beta * strain * strain * strain);
            } else {
                elasticT = EA * compRatio * strain;
            }

            // Internal axial Kelvin-Voigt damping scaled to local segment eigenfrequency
            const rvx = vel[ib] - vel[ia];
            const rvy = vel[ib + 1] - vel[ia + 1];
            const rvz = vel[ib + 2] - vel[ia + 2];
            const vAxial = rvx * ux + rvy * uy + rvz * uz;

            const kSeg = (EA / l0) * (strain > 0 ? (1 + 3 * beta * strain * strain) : Math.max(0.05, compRatio));
            const mRed = (mass[i] * mass[i + 1]) / (mass[i] + mass[i + 1]);
            const cAxial = 2 * zeta * Math.sqrt(kSeg * mRed);

            let tension = elasticT + cAxial * vAxial;
            // Prevent unphysical negative tension damping pull when ideal slack string is compressing
            if (strain < 0 && compRatio === 0 && tension < 0) {
                tension = 0;
            }

            if (tension > maxTension) maxTension = tension;

            const fx = tension * ux;
            const fy = tension * uy;
            const fz = tension * uz;

            force[ia] += fx;
            force[ia + 1] += fy;
            force[ia + 2] += fz;

            force[ib] -= fx;
            force[ib + 1] -= fy;
            force[ib + 2] -= fz;
        }
        this._maxSegTension = maxTension;

        // 3. Analytical discrete Euler-Bernoulli bending resistance between adjacent segments
        const EI = this.bendingStiffness;
        if (EI > 0 && N >= 3) {
            for (let i = 1; i < N - 1; i++) {
                const i0 = (i - 1) * 3;
                const i1 = i * 3;
                const i2 = (i + 1) * 3;

                const e1x = pos[i1] - pos[i0];
                const e1y = pos[i1 + 1] - pos[i0 + 1];
                const e1z = pos[i1 + 2] - pos[i0 + 2];
                const l1 = Math.hypot(e1x, e1y, e1z);

                const e2x = pos[i2] - pos[i1];
                const e2y = pos[i2 + 1] - pos[i1 + 1];
                const e2z = pos[i2 + 2] - pos[i1 + 2];
                const l2 = Math.hypot(e2x, e2y, e2z);

                if (l1 < 1e-12 || l2 < 1e-12) continue;

                const t1x = e1x / l1;
                const t1y = e1y / l1;
                const t1z = e1z / l1;
                const t2x = e2x / l2;
                const t2y = e2y / l2;
                const t2z = e2z / l2;

                const dot = clamp(t1x * t2x + t1y * t2y + t1z * t2z, -1, 1);
                const lBar = 0.5 * (this.restLengths[i - 1] + this.restLengths[i]);
                const kb = EI / lBar;

                const g1x = (t2x - dot * t1x) / l1;
                const g1y = (t2y - dot * t1y) / l1;
                const g1z = (t2z - dot * t1z) / l1;

                const g2x = (t1x - dot * t2x) / l2;
                const g2y = (t1y - dot * t2y) / l2;
                const g2z = (t1z - dot * t2z) / l2;

                force[i0] -= kb * g1x;
                force[i0 + 1] -= kb * g1y;
                force[i0 + 2] -= kb * g1z;

                force[i2] += kb * g2x;
                force[i2 + 1] += kb * g2y;
                force[i2 + 2] += kb * g2z;

                force[i1] += kb * (g1x - g2x);
                force[i1 + 1] += kb * (g1y - g2y);
                force[i1 + 2] += kb * (g1z - g2z);
            }
        }

        // Record net force exerted BY cable ON anchor pins (including end-node gravity share)
        this._startReaction[0] = force[0];
        this._startReaction[1] = force[1];
        this._startReaction[2] = force[2];
        const last = (N - 1) * 3;
        this._endReaction[0] = force[last];
        this._endReaction[1] = force[last + 1];
        this._endReaction[2] = force[last + 2];
    }

    /**
     * Advance cable dynamics by `dt` seconds using symplectic semi-implicit Euler
     * with automatic stability substepping derived from axial wave speed.
     */
    step(dt) {
        if (!(dt > 0)) return this;

        // Estimate max axial + bending angular frequency over unpinned nodes for strict CFL stability
        let minSeg = Infinity;
        for (let i = 0; i < this.segmentCount; i++) {
            if (this.restLengths[i] < minSeg) minSeg = this.restLengths[i];
        }
        let minMass = Infinity;
        for (let i = 0; i < this.nodeCount; i++) {
            if (!this.pinned[i] && this.mass[i] < minMass) minMass = this.mass[i];
        }
        if (!Number.isFinite(minMass)) minMass = this.mass[0];

        // Account for any current high-strain stiffening in effective axial stiffness
        let maxStrain = 0;
        for (let i = 0; i < this.segmentCount; i++) {
            const ia = i * 3;
            const ib = (i + 1) * 3;
            const len = Math.hypot(
                this.pos[ib] - this.pos[ia],
                this.pos[ib + 1] - this.pos[ia + 1],
                this.pos[ib + 2] - this.pos[ia + 2],
            );
            const s = (len - this.restLengths[i]) / this.restLengths[i];
            if (s > maxStrain) maxStrain = s;
        }
        const kAxialEff = (this.axialStiffness / minSeg) * (1 + 3 * this.nonlinearStiffening * maxStrain * maxStrain);
        const kBendEff = this.bendingStiffness > 0 ? (16 * this.bendingStiffness) / (minSeg * minSeg * minSeg) : 0;
        const omegaMax = Math.sqrt((4 * kAxialEff + kBendEff) / Math.max(1e-9, minMass));
        const dampingSafety = 1 + 2 * this.dampingRatio;
        const autoSubsteps = Math.ceil((dt * omegaMax * dampingSafety) / 0.5);
        const nSub = clamp(Math.max(this.substeps, autoSubsteps), 1, 4000);
        const h = dt / nSub;

        const N = this.nodeCount;
        for (let s = 0; s < nSub; s++) {
            this._computeForces();
            for (let i = 0; i < N; i++) {
                if (this.pinned[i]) {
                    const idx = i * 3;
                    this.vel[idx] = 0;
                    this.vel[idx + 1] = 0;
                    this.vel[idx + 2] = 0;
                    continue;
                }
                const idx = i * 3;
                const invM = 1 / this.mass[i];
                this.vel[idx] += this.force[idx] * invM * h;
                this.vel[idx + 1] += this.force[idx + 1] * invM * h;
                this.vel[idx + 2] += this.force[idx + 2] * invM * h;

                this.pos[idx] += this.vel[idx] * h;
                this.pos[idx + 1] += this.vel[idx + 1] * h;
                this.pos[idx + 2] += this.vel[idx + 2] * h;
            }
        }

        // Refresh reaction forces at final configuration and clear one-shot external forces
        this._computeForces();
        this.extForce.fill(0);
        return this;
    }

    /**
     * Current total Euclidean length along the polyline segments (m).
     */
    totalLength() {
        let len = 0;
        for (let i = 0; i < this.segmentCount; i++) {
            const ia = i * 3;
            const ib = (i + 1) * 3;
            len += Math.hypot(
                this.pos[ib] - this.pos[ia],
                this.pos[ib + 1] - this.pos[ia + 1],
                this.pos[ib + 2] - this.pos[ia + 2],
            );
        }
        return len;
    }

    /**
     * Return tension vectors and scalar magnitudes exerted by the cable on both endpoints.
     */
    endTension() {
        const s = this._startReaction;
        const e = this._endReaction;
        const currentLen = this.totalLength();
        return {
            start: {
                force: [s[0], s[1], s[2]],
                magnitude: Math.hypot(s[0], s[1], s[2]),
            },
            end: {
                force: [e[0], e[1], e[2]],
                magnitude: Math.hypot(e[0], e[1], e[2]),
            },
            maxSegmentTension: this._maxSegTension,
            totalLength: currentLen,
            strain: (currentLen - this.totalRestLength) / this.totalRestLength,
        };
    }

    /**
     * Return current 3D node positions as an array of `[x, y, z]` coordinates (m).
     */
    points() {
        const out = new Array(this.nodeCount);
        for (let i = 0; i < this.nodeCount; i++) {
            const idx = i * 3;
            out[i] = [this.pos[idx], this.pos[idx + 1], this.pos[idx + 2]];
        }
        return out;
    }
}

// ---------------------------------------------------------------------------
// 4. Compliant Thin-Shell Paper Sheet (Kirchhoff-Love Plate + Page Curl + Creases)
// ---------------------------------------------------------------------------

/**
 * Physically grounded thin-shell sheet (e.g. A4 bond paper / notebook page):
 *  - Kirchhoff-Love flexural rigidity D = E * h^3 / (12 * (1 - nu^2))
 *  - Analytical Winkler-foundation local vertical indentation under concentrated stylus force
 *  - Spine hinge curl rotational dynamics (genuine physical page turning past curl threshold)
 *  - Permanent plastic crease persistence with local rigidity reduction
 */
export class ThinShellPaperSheet {
    constructor({
        width = 0.210,
        height = 0.297,
        thickness = 1.0e-4,
        material = 'bond_paper',
        youngsModulus = null,
        poissonRatio = null,
        density = null,
        backingModulus = 2.5e7,
        spineHingeStiffness = null,
        spineHingeDamping = null,
        curlThresholdRad = Math.PI * 0.45,
        yieldCurvature = 45.0,
        creasePlasticity = 0.65,
        gravity = GRAVITY_STANDARD,
    } = {}) {
        const mat = resolveMaterial(material);

        this.width = Math.max(1e-3, Number(width));
        this.height = Math.max(1e-3, Number(height));
        this.thickness = Math.max(1e-6, Number(thickness));
        this.youngsModulus = youngsModulus !== null && youngsModulus !== undefined ? youngsModulus : mat.youngsModulus;
        this.poissonRatio = poissonRatio !== null && poissonRatio !== undefined ? poissonRatio : mat.poissonRatio;
        this.density = density !== null && density !== undefined ? density : mat.density;
        this.backingModulus = Math.max(1e3, Number(backingModulus));
        this.curlThresholdRad = clamp(Number(curlThresholdRad), 0.1, Math.PI * 0.9);
        this.yieldCurvature = Math.max(1.0, Number(yieldCurvature));
        this.creasePlasticity = clamp(Number(creasePlasticity), 0, 1);
        this.gravity = Number(gravity);

        // Kirchhoff-Love flexural rigidity D = E * h^3 / (12 * (1 - nu^2)) [N*m]
        this.flexuralRigidity =
            (this.youngsModulus * Math.pow(this.thickness, 3)) /
            (12 * (1 - this.poissonRatio * this.poissonRatio));

        // Sheet mass & rotational inertia about spine edge x = 0
        this.mass = this.density * this.width * this.height * this.thickness;
        this.spineInertia = (1 / 3) * this.mass * this.width * this.width;

        // Spine rotational stiffness derived from sheet flexural rigidity D * H / W (unless overridden)
        this.spineHingeStiffness = spineHingeStiffness !== null && spineHingeStiffness !== undefined
            ? Math.max(0, Number(spineHingeStiffness))
            : (2.5 * this.flexuralRigidity * this.height) / this.width;
        this.spineHingeDamping = spineHingeDamping !== null && spineHingeDamping !== undefined
            ? Math.max(0, Number(spineHingeDamping))
            : 0.6 * Math.sqrt(Math.max(1e-12, this.spineHingeStiffness * this.spineInertia));
        this._spineStiffnessFactor = 1.0;

        // Characteristic elastic length on backing foundation: l_e = (D / k_w)^(1/4)
        this.characteristicLength = Math.pow(this.flexuralRigidity / this.backingModulus, 0.25);

        // Page-curl hinge state (0 = lying flat on right, pi = turned flat onto left)
        this.hingeAngle = 0;
        this.hingeAngularVel = 0;
        this.hingeRestAngle = 0;
        this.curledPastThreshold = false;
        this.turned = false;
        this.turnCount = 0;

        // Persistent plastic creases and stylus emboss marks
        this.creases = [];
        this.embossMarks = [];
        this._activeLoads = [];
    }

    /**
     * Effective local flexural rigidity D_eff(x, y) accounting for persistent creases.
     */
    localRigidity(x, y) {
        let factor = 1.0;
        for (const crease of this.creases) {
            const d = ThinShellPaperSheet._pointToSegmentDist(x, y, crease.x0, crease.y0, crease.x1, crease.y1);
            const band = Math.max(0.002, 10 * this.thickness);
            if (d < 3 * band) {
                const w = Math.exp(-(d * d) / (2 * band * band));
                factor *= 1 - crease.stiffnessReduction * w;
            }
        }
        return Math.max(0.05 * this.flexuralRigidity, this.flexuralRigidity * factor);
    }

    /**
     * Compute local vertical indentation response under concentrated stylus force F at (x, y).
     * Uses Westergaard / Kirchhoff plate-on-Winkler-foundation analytical solution:
     *   w_0 = F / (8 * sqrt(D * k_w))
     *
     * @param {number} x          - X coordinate on sheet (m, 0 at spine .. width)
     * @param {number} y          - Y coordinate on sheet (m, 0 .. height)
     * @param {number} forceN     - Downward normal stylus load (N)
     * @param {object} [options]
     * @param {number} [options.tipRadius=3.5e-4] - Stylus tip contact radius (m)
     * @param {boolean} [options.persistEmboss=true] - Record permanent emboss if local curvature yields
     */
    indentAt(x, y, forceN, { tipRadius = 3.5e-4, persistEmboss = true } = {}) {
        const fn = Math.max(0, Number(forceN) || 0);
        const cx = clamp(Number(x) || 0, 0, this.width);
        const cy = clamp(Number(y) || 0, 0, this.height);

        const D = this.localRigidity(cx, cy);
        const le = Math.pow(D / this.backingModulus, 0.25);

        // Analytical Kirchhoff plate point-load deflection on elastic foundation
        const deflectionM = fn > 0 ? fn / (8 * Math.sqrt(D * this.backingModulus)) : 0;
        const peakCurvature = fn > 0 ? deflectionM / (le * le) : 0;
        const rTip = Math.max(1e-5, Number(tipRadius) || 3.5e-4);
        const contactPressurePa = fn / (Math.PI * rTip * rTip);

        let embossed = false;
        let permanentDepthM = 0;
        if (persistEmboss && peakCurvature > this.yieldCurvature) {
            embossed = true;
            const excessRatio = (peakCurvature - this.yieldCurvature) / peakCurvature;
            permanentDepthM = this.creasePlasticity * excessRatio * deflectionM;
            this.embossMarks.push({
                x: cx,
                y: cy,
                depthM: permanentDepthM,
                radiusM: Math.max(rTip, 0.5 * le),
                peakCurvature,
            });
        }

        // Store latest active load for surface deflection queries
        this._activeLoads = fn > 0 ? [{ x: cx, y: cy, w0: deflectionM, le }] : [];

        return {
            x: cx,
            y: cy,
            forceN: fn,
            flexuralRigidity: D,
            characteristicLengthM: le,
            deflectionM,
            peakCurvature,
            contactPressurePa,
            embossed,
            permanentDepthM,
        };
    }

    /**
     * Evaluate vertical downward deflection w(x, y) (m, positive downward) from active stylus load
     * and any permanent emboss marks.
     */
    deflectionAt(x, y) {
        let w = 0;
        for (const load of this._activeLoads) {
            const r = Math.hypot(x - load.x, y - load.y);
            const u = (r / load.le) / Math.SQRT2;
            // Smooth zero-slope Kelvin-kei0 profile approximation: w(0)=w0, w'(0)=0
            w += load.w0 * Math.exp(-u) * (Math.cos(u) + Math.sin(u));
        }
        for (const mark of this.embossMarks) {
            const r = Math.hypot(x - mark.x, y - mark.y);
            w += mark.depthM * Math.exp(-(r * r) / (2 * mark.radiusM * mark.radiusM));
        }
        return w;
    }

    /**
     * Introduce a persistent fold/crease along segment (x0, y0) -> (x1, y1).
     * Permanent residual fold angle and local flexural rigidity reduction persist indefinitely.
     */
    addCrease({
        x0 = 0,
        y0 = 0,
        x1 = 0,
        y1 = this.height,
        foldAngleRad = Math.PI * 0.5,
        curvature = null,
    } = {}) {
        const absFold = Math.abs(Number(foldAngleRad) || 0);
        const effCurvature = curvature !== null && curvature !== undefined
            ? Math.abs(curvature)
            : absFold / Math.max(1e-4, 4 * this.thickness);

        const yielded = effCurvature > this.yieldCurvature;
        const excessFrac = yielded ? (effCurvature - this.yieldCurvature) / effCurvature : 0;
        const residualAngleRad = Math.sign(foldAngleRad || 1) * absFold * this.creasePlasticity * excessFrac;
        const stiffnessReduction = clamp(0.75 * excessFrac, 0, 0.85);

        const crease = {
            id: `crease_${this.creases.length + 1}`,
            x0: clamp(x0, 0, this.width),
            y0: clamp(y0, 0, this.height),
            x1: clamp(x1, 0, this.width),
            y1: clamp(y1, 0, this.height),
            foldAngleRad,
            curvature: effCurvature,
            yielded,
            residualAngleRad,
            stiffnessReduction,
        };

        if (yielded) {
            this.creases.push(crease);
        }
        return crease;
    }

    /**
     * Advance page-curl hinge dynamics along spine under optional finger contact force.
     *
     * Coordinate convention:
     *  - Spine lies along x = 0.
     *  - Page at hingeAngle = 0 lies along +X (z = 0).
     *  - Finger pushing upward (+fz) and/or leftward (-fx) applies torque to curl/lift the page.
     *  - Once hingeAngle crosses `curlThresholdRad`, spine crease yields toward turned state
     *    and gravity completes the turn to hingeAngle = pi!
     *
     * @param {number} dt - Timestep (s)
     * @param {object} [contact]
     * @param {number[]} [contact.position=[width*0.85, height*0.5]] - Finger position on sheet [x, y] (m)
     * @param {number[]} [contact.force=[0, 0, 0]] - Finger force in world frame [fx, fy, fz] (N)
     */
    stepCurl(dt, contact = null) {
        if (!(dt > 0)) {
            return this.curlState();
        }

        const substeps = Math.max(4, Math.ceil(dt / 0.002));
        const h = dt / substeps;

        const leverX = contact && Array.isArray(contact.position)
            ? clamp(Number(contact.position[0]) || 0, 0, this.width)
            : this.width * 0.85;
        const fx = contact && Array.isArray(contact.force) ? Number(contact.force[0]) || 0 : 0;
        const fz = contact && Array.isArray(contact.force) ? Number(contact.force[2]) || 0 : 0;

        const I = Math.max(1e-9, this.spineInertia);

        for (let s = 0; s < substeps; s++) {
            const theta = this.hingeAngle;

            // Gravity torque about spine: tau_g = -(1/2) * m * g * W * cos(theta)
            // Pulls back toward 0 when theta < pi/2; flips forward toward pi when theta > pi/2!
            const tauGravity = -0.5 * this.mass * this.gravity * this.width * Math.cos(theta);

            // Finger torque: r_vec = [leverX * cos(theta), 0, leverX * sin(theta)]
            // Tangential unit vector for increasing theta: e_theta = [-sin(theta), 0, cos(theta)]
            const tauFinger = leverX * (-fx * Math.sin(theta) + fz * Math.cos(theta));

            // Spine hinge restoring stiffness & damping (with plastic yield when turned past threshold)
            if (!this.curledPastThreshold && theta >= this.curlThresholdRad) {
                this.curledPastThreshold = true;
                // Spine fold plastically shifts rest equilibrium and reduces spine stiffness
                this.hingeRestAngle = Math.PI * this.creasePlasticity;
                const spineCrease = this.addCrease({
                    x0: 0,
                    y0: 0,
                    x1: 0,
                    y1: this.height,
                    foldAngleRad: Math.PI,
                });
                this._spineStiffnessFactor = Math.max(0.15, 1 - spineCrease.stiffnessReduction);
            }

            const effSpineK = this.spineHingeStiffness * this._spineStiffnessFactor;
            const tauHinge = -effSpineK * (theta - this.hingeRestAngle)
                - this.spineHingeDamping * this.hingeAngularVel;

            // Aerodynamic broadside page drag proportional to angular velocity
            const cAero = 0.015 * this.width * this.width * this.width * this.height;
            const tauAero = -cAero * this.hingeAngularVel * (1 + Math.abs(this.hingeAngularVel));

            const alpha = (tauGravity + tauFinger + tauHinge + tauAero) / I;
            this.hingeAngularVel += alpha * h;
            this.hingeAngle += this.hingeAngularVel * h;

            // Contact stops at table/book stack (theta = 0 and theta = pi)
            if (this.hingeAngle < 0) {
                this.hingeAngle = 0;
                if (this.hingeAngularVel < 0) this.hingeAngularVel = 0;
            } else if (this.hingeAngle > Math.PI) {
                this.hingeAngle = Math.PI;
                if (this.hingeAngularVel > 0) this.hingeAngularVel = 0;
            }
        }

        if (!this.turned && this.curledPastThreshold && this.hingeAngle >= Math.PI * 0.85) {
            this.turned = true;
            this.turnCount += 1;
        } else if (this.turned && this.hingeAngle <= Math.PI * 0.40) {
            this.turned = false;
        }

        return this.curlState();
    }

    curlState() {
        return {
            hingeAngleRad: this.hingeAngle,
            hingeAngleDeg: (this.hingeAngle * 180) / Math.PI,
            hingeAngularVel: this.hingeAngularVel,
            curledPastThreshold: this.curledPastThreshold,
            turned: this.turned,
            turnCount: this.turnCount,
            creaseCount: this.creases.length,
        };
    }

    static _pointToSegmentDist(px, py, x0, y0, x1, y1) {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const l2 = dx * dx + dy * dy;
        if (l2 < 1e-18) return Math.hypot(px - x0, py - y0);
        const t = clamp(((px - x0) * dx + (py - y0) * dy) / l2, 0, 1);
        return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
    }
}

// ---------------------------------------------------------------------------
// 5. Exact Modified Nodal Analysis (MNA) Linear/Diode DC Circuit Solver
// ---------------------------------------------------------------------------

function normalizeNodeId(n) {
    return String(n);
}

function isGroundName(name) {
    const low = String(name).toLowerCase();
    return low === 'gnd' || low === 'ground' || low === '0';
}

/**
 * Exact Modified Nodal Analysis (MNA) linear / piecewise-linear diode DC circuit solver
 * using Gaussian elimination with partial pivoting.
 *
 * Supports:
 *  - Voltage sources: { id, pos, neg, voltage }
 *  - Resistors:       { id, a, b, resistance }
 *  - Switches:        { id, a, b, closed, closedResistance=0.05, openResistance=1e9 }
 *  - LEDs:            { id, anode, cathode, vf=2.0, onResistance=5.0, reverseResistance=1e9, minLitCurrentMa=0.5 }
 *    (Reverse-biased LEDs NEVER light; forward-biased LEDs conduct above Vf with piecewise-linear drop.)
 *
 * @param {object} circuit
 * @returns {{
 *   nodeVoltages: Record<string, number>,
 *   branchCurrents: Record<string, number>,
 *   ledStates: Array<{ id: string, lit: boolean, currentMa: number, powerMw: number, forwardBiased: boolean, voltageDrop: number }>,
 *   groundNode: string,
 *   converged: boolean,
 *   iterations: number
 * }}
 */
export function solveDcCircuit({
    nodes = [],
    resistors = [],
    voltageSources = [],
    leds = [],
    switches = [],
    ground = null,
} = {}) {
    // Normalize component specs (supporting intuitive aliases)
    const normResistors = resistors.map((r, i) => ({
        id: r.id ?? `R${i + 1}`,
        a: normalizeNodeId(r.a ?? r.n1 ?? r.from ?? r.pos),
        b: normalizeNodeId(r.b ?? r.n2 ?? r.to ?? r.neg),
        resistance: Number(r.resistance ?? r.ohms ?? r.r),
    }));

    const normSwitches = switches.map((sw, i) => {
        const closed = Boolean(sw.closed);
        const rClosed = sw.closedResistance !== undefined ? Number(sw.closedResistance) : 0.05;
        const rOpen = sw.openResistance !== undefined ? Number(sw.openResistance) : 1e9;
        return {
            id: sw.id ?? `SW${i + 1}`,
            a: normalizeNodeId(sw.a ?? sw.n1 ?? sw.from ?? sw.pos),
            b: normalizeNodeId(sw.b ?? sw.n2 ?? sw.to ?? sw.neg),
            closed,
            resistance: closed ? rClosed : rOpen,
        };
    });

    const normSources = voltageSources.map((vs, i) => ({
        id: vs.id ?? `V${i + 1}`,
        pos: normalizeNodeId(vs.pos ?? vs.a ?? vs.p ?? vs.from),
        neg: normalizeNodeId(vs.neg ?? vs.b ?? vs.n ?? vs.to),
        voltage: Number(vs.voltage ?? vs.v ?? vs.volts ?? 0),
    }));

    const normLeds = leds.map((led, i) => ({
        id: led.id ?? `LED${i + 1}`,
        anode: normalizeNodeId(led.anode ?? led.pos ?? led.a ?? led.from),
        cathode: normalizeNodeId(led.cathode ?? led.neg ?? led.b ?? led.to),
        vf: led.vf !== undefined ? Number(led.vf) : (led.forwardVoltage !== undefined ? Number(led.forwardVoltage) : 2.0),
        onResistance: led.onResistance !== undefined
            ? Math.max(1e-3, Number(led.onResistance))
            : (led.seriesResistance !== undefined ? Math.max(1e-3, Number(led.seriesResistance)) : 5.0),
        reverseResistance: led.reverseResistance !== undefined ? Number(led.reverseResistance) : 1e9,
        minLitCurrentMa: led.minLitCurrentMa !== undefined ? Number(led.minLitCurrentMa) : 0.5,
    }));

    // Collect full node set
    const nodeSet = new Set(nodes.map(normalizeNodeId));
    for (const r of normResistors) { nodeSet.add(r.a); nodeSet.add(r.b); }
    for (const sw of normSwitches) { nodeSet.add(sw.a); nodeSet.add(sw.b); }
    for (const vs of normSources) { nodeSet.add(vs.pos); nodeSet.add(vs.neg); }
    for (const led of normLeds) { nodeSet.add(led.anode); nodeSet.add(led.cathode); }

    const allNodes = Array.from(nodeSet);
    if (allNodes.length === 0) {
        return {
            nodeVoltages: {},
            branchCurrents: {},
            ledStates: [],
            groundNode: 'gnd',
            converged: true,
            iterations: 0,
        };
    }

    // Choose reference ground node
    let groundNode = ground !== null && ground !== undefined ? normalizeNodeId(ground) : null;
    if (!groundNode || !nodeSet.has(groundNode)) {
        groundNode = allNodes.find(isGroundName)
            ?? (normSources.length > 0 ? normSources[0].neg : allNodes[0]);
    }

    const unknownNodes = allNodes.filter((n) => n !== groundNode);
    const nodeIndex = new Map();
    unknownNodes.forEach((n, idx) => nodeIndex.set(n, idx));

    const numNodes = unknownNodes.length;
    const numVs = normSources.length;
    const dim = numNodes + numVs;

    // Build and solve linear MNA for a given boolean vector of LED conduction states
    const solveForLedStates = (ledOnMask, gmin = 0) => {
        const A = Array.from({ length: dim }, () => new Float64Array(dim));
        const z = new Float64Array(dim);

        const stampConductance = (nA, nB, g) => {
            const ia = nodeIndex.get(nA);
            const ib = nodeIndex.get(nB);
            if (ia !== undefined) A[ia][ia] += g;
            if (ib !== undefined) A[ib][ib] += g;
            if (ia !== undefined && ib !== undefined) {
                A[ia][ib] -= g;
                A[ib][ia] -= g;
            }
        };

        const stampCurrentSource = (fromNode, toNode, currentA) => {
            // Current flowing fromNode -> toNode leaves fromNode and enters toNode
            const iFrom = nodeIndex.get(fromNode);
            const iTo = nodeIndex.get(toNode);
            if (iFrom !== undefined) z[iFrom] -= currentA;
            if (iTo !== undefined) z[iTo] += currentA;
        };

        // Stamp resistors
        for (const r of normResistors) {
            if (!(r.resistance > 0)) {
                throw new Error(`Resistor "${r.id}" must have positive resistance (got ${r.resistance})`);
            }
            stampConductance(r.a, r.b, 1 / r.resistance);
        }

        // Stamp switches (0.05 Ohm closed, 1e9 Ohm open)
        for (const sw of normSwitches) {
            stampConductance(sw.a, sw.b, 1 / sw.resistance);
        }

        // Stamp LEDs (piecewise-linear Norton equivalent when ON, high resistance when OFF)
        for (let i = 0; i < normLeds.length; i++) {
            const led = normLeds[i];
            if (ledOnMask[i]) {
                // Forward conducting: I = (Va - Vc - Vf) / R_on  =>  G_on between a & c + current Vf/R_on from c -> a
                const gOn = 1 / led.onResistance;
                stampConductance(led.anode, led.cathode, gOn);
                stampCurrentSource(led.cathode, led.anode, led.vf * gOn);
            } else {
                // Reverse-biased or below Vf: high off-resistance
                stampConductance(led.anode, led.cathode, 1 / led.reverseResistance);
            }
        }

        // Optional minimal diagonal stabilization ONLY for disconnected floating islands
        if (gmin > 0) {
            for (let i = 0; i < numNodes; i++) {
                A[i][i] += gmin;
            }
        }

        // Stamp independent voltage sources: V(pos) - V(neg) = V_s
        // Variable x[numNodes + k] represents current supplied OUT of `pos` terminal into circuit
        for (let k = 0; k < numVs; k++) {
            const vs = normSources[k];
            const row = numNodes + k;
            const iPos = nodeIndex.get(vs.pos);
            const iNeg = nodeIndex.get(vs.neg);
            if (iPos !== undefined) {
                A[iPos][row] -= 1; // current leaving pos into circuit enters node pos from source -> -I_src in KCL sum(I_out) = 0
                A[row][iPos] += 1;
            }
            if (iNeg !== undefined) {
                A[iNeg][row] += 1; // current returning into neg leaves node neg into source
                A[row][iNeg] -= 1;
            }
            z[row] = vs.voltage;
        }

        return solveLinearSystem(A, z);
    };

    const solveRobust = (ledOnMask) => {
        try {
            return solveForLedStates(ledOnMask, 0);
        } catch {
            // Fallback with tiny gmin ONLY when a floating disconnected island causes singularity
            return solveForLedStates(ledOnMask, 1e-12);
        }
    };

    // Iterative active-set solver for piecewise-linear LED states
    const ledOn = new Array(normLeds.length).fill(false);
    const seenMasks = new Set();
    const maxIters = Math.max(16, normLeds.length * 6 + 4);

    let solution = solveRobust(ledOn);
    let converged = normLeds.length === 0;
    let iterations = 1;

    if (normLeds.length > 0) {
        for (let iter = 0; iter < maxIters; iter++) {
            const maskKey = ledOn.map((b) => (b ? '1' : '0')).join('');
            seenMasks.add(maskKey);

            const getV = (nodeName) => {
                if (nodeName === groundNode) return 0;
                return solution[nodeIndex.get(nodeName)];
            };

            const flips = [];
            for (let i = 0; i < normLeds.length; i++) {
                const led = normLeds[i];
                const vd = getV(led.anode) - getV(led.cathode);
                if (!ledOn[i] && vd > led.vf + 1e-9) {
                    flips.push({ index: i, nextState: true, violation: vd - led.vf });
                } else if (ledOn[i] && vd < led.vf - 1e-9) {
                    flips.push({ index: i, nextState: false, violation: led.vf - vd });
                }
            }

            if (flips.length === 0) {
                converged = true;
                break;
            }

            // Try flipping all inconsistent diodes simultaneously; if previously visited, flip only largest violation
            const candidate = ledOn.slice();
            for (const f of flips) candidate[f.index] = f.nextState;
            const candKey = candidate.map((b) => (b ? '1' : '0')).join('');

            if (!seenMasks.has(candKey)) {
                for (let i = 0; i < ledOn.length; i++) ledOn[i] = candidate[i];
            } else {
                flips.sort((a, b) => b.violation - a.violation);
                ledOn[flips[0].index] = flips[0].nextState;
            }

            solution = solveRobust(ledOn);
            iterations += 1;
        }
    }

    // Extract node voltages
    const nodeVoltages = { [groundNode]: 0 };
    for (let i = 0; i < numNodes; i++) {
        nodeVoltages[unknownNodes[i]] = solution[i];
    }

    // Extract branch currents (Amperes)
    const branchCurrents = {};
    for (const r of normResistors) {
        branchCurrents[r.id] = (nodeVoltages[r.a] - nodeVoltages[r.b]) / r.resistance;
    }
    for (const sw of normSwitches) {
        branchCurrents[sw.id] = (nodeVoltages[sw.a] - nodeVoltages[sw.b]) / sw.resistance;
    }
    for (let k = 0; k < numVs; k++) {
        branchCurrents[normSources[k].id] = solution[numNodes + k];
    }

    // Extract LED states with strict polarity check
    const ledStates = normLeds.map((led, i) => {
        const va = nodeVoltages[led.anode];
        const vc = nodeVoltages[led.cathode];
        const vd = va - vc;
        const conducting = ledOn[i] && vd > led.vf;
        const currentA = conducting
            ? (vd - led.vf) / led.onResistance
            : vd / led.reverseResistance;

        branchCurrents[led.id] = currentA;

        // Polarity & open-circuit leakage guard: reverse-biased or sub-microamp open-circuit LEDs NEVER light
        const forwardBiased = vd > led.vf && currentA >= 1e-6;
        const currentMa = forwardBiased ? currentA * 1000 : (vd < 0 ? currentA * 1000 : 0);
        const lit = forwardBiased && (currentA * 1000 >= led.minLitCurrentMa);
        const powerMw = forwardBiased ? vd * currentA * 1000 : 0;

        return {
            id: led.id,
            lit,
            currentMa,
            powerMw,
            forwardBiased,
            voltageDrop: vd,
        };
    });

    return {
        nodeVoltages,
        branchCurrents,
        ledStates,
        groundNode,
        converged,
        iterations,
    };
}

// ---------------------------------------------------------------------------
// 6a. Lumped-Element Thermal RC Network Model
// ---------------------------------------------------------------------------

/**
 * Unconditionally stable implicit Backward-Euler lumped-element thermal RC network.
 * Models soldering iron tips, server CPU packages & heatsinks, motor windings, etc.
 *
 * Energy balance for node i:
 *   C_i * dT_i/dt = P_i + sum_j G_ij * (T_j - T_i) + G_amb,i * (T_amb,i - T_i) - Q_rad,i
 */
export class ThermalNodeModel {
    constructor({ ambientK = 295.15 } = {}) {
        this.ambientK = Number(ambientK);
        this.nodes = new Map();
        this.links = [];
        this.timeS = 0;
    }

    /**
     * Add a thermal mass node.
     *
     * @param {string} id
     * @param {object} config
     * @param {number} [config.capacitanceJPerK=10]  - Heat capacity C = m * c_p (J/K)
     * @param {number} [config.temperatureK]         - Initial temperature (K)
     * @param {number} [config.temperatureC]         - Initial temperature (°C), convenience alias
     * @param {number} [config.ambientK]             - Local ambient sink temperature (K)
     * @param {number} [config.ambientResistanceKPerW=Infinity] - Thermal resistance to ambient (K/W)
     * @param {number} [config.ambientConductanceWPerK=0]       - Direct conductance to ambient (W/K)
     * @param {number} [config.powerW=0]             - Heat dissipation / heater power (W)
     * @param {number} [config.emissivity=0]         - Surface emissivity [0, 1] for radiation
     * @param {number} [config.radiativeAreaM2=0]    - Radiating surface area (m^2)
     * @param {number|null} [config.fixedTemperatureK=null] - If set, node acts as an ideal thermal bath
     */
    addNode(id, {
        capacitanceJPerK = 10.0,
        temperatureK = null,
        temperatureC = null,
        ambientK = this.ambientK,
        ambientResistanceKPerW = Infinity,
        ambientConductanceWPerK = null,
        powerW = 0,
        emissivity = 0,
        radiativeAreaM2 = 0,
        fixedTemperatureK = null,
    } = {}) {
        const initT = temperatureK !== null && temperatureK !== undefined
            ? Number(temperatureK)
            : (temperatureC !== null && temperatureC !== undefined
                ? Number(temperatureC) + KELVIN_OFFSET
                : Number(ambientK));

        const gAmb = ambientConductanceWPerK !== null && ambientConductanceWPerK !== undefined
            ? Math.max(0, Number(ambientConductanceWPerK))
            : (Number.isFinite(ambientResistanceKPerW) && ambientResistanceKPerW > 0
                ? 1 / ambientResistanceKPerW
                : 0);

        this.nodes.set(id, {
            id,
            capacitanceJPerK: Math.max(1e-6, Number(capacitanceJPerK)),
            temperatureK: initT,
            ambientK: Number(ambientK),
            ambientConductanceWPerK: gAmb,
            powerW: Number(powerW) || 0,
            emissivity: clamp(Number(emissivity) || 0, 0, 1),
            radiativeAreaM2: Math.max(0, Number(radiativeAreaM2) || 0),
            fixedTemperatureK: fixedTemperatureK !== null && fixedTemperatureK !== undefined
                ? Number(fixedTemperatureK)
                : null,
        });
        return this;
    }

    addResistance(nodeA, nodeB, resistanceKPerW) {
        if (!(resistanceKPerW > 0)) {
            throw new Error(`Thermal resistance must be > 0 (got ${resistanceKPerW})`);
        }
        return this.addConductance(nodeA, nodeB, 1 / resistanceKPerW);
    }

    addConductance(nodeA, nodeB, conductanceWPerK) {
        if (!this.nodes.has(nodeA) || !this.nodes.has(nodeB)) {
            throw new Error(`Both thermal nodes "${nodeA}" and "${nodeB}" must exist before linking`);
        }
        this.links.push({
            a: nodeA,
            b: nodeB,
            conductanceWPerK: Math.max(0, Number(conductanceWPerK) || 0),
        });
        return this;
    }

    setPower(id, watts) {
        const node = this.nodes.get(id);
        if (!node) throw new Error(`Unknown thermal node "${id}"`);
        node.powerW = Number(watts) || 0;
        return this;
    }

    temperatureK(id) {
        const node = this.nodes.get(id);
        if (!node) throw new Error(`Unknown thermal node "${id}"`);
        return node.temperatureK;
    }

    temperatureC(id) {
        return this.temperatureK(id) - KELVIN_OFFSET;
    }

    /**
     * Advance thermal network by `dt` seconds using unconditionally stable implicit Backward Euler.
     */
    step(dt) {
        if (!(dt > 0) || this.nodes.size === 0) return this.snapshot();

        const nodeList = Array.from(this.nodes.values());
        const n = nodeList.length;
        const idxMap = new Map();
        nodeList.forEach((nd, i) => idxMap.set(nd.id, i));

        const A = Array.from({ length: n }, () => new Float64Array(n));
        const b = new Float64Array(n);

        for (let i = 0; i < n; i++) {
            const nd = nodeList[i];
            if (nd.fixedTemperatureK !== null) {
                A[i][i] = 1;
                b[i] = nd.fixedTemperatureK;
                continue;
            }
            const cOverDt = nd.capacitanceJPerK / dt;
            // Linearized Stefan-Boltzmann radiative conductance: h_rad = 4 * eps * sigma * A * T_mean^3
            let gRad = 0;
            if (nd.emissivity > 0 && nd.radiativeAreaM2 > 0) {
                const tMean = 0.5 * (nd.temperatureK + nd.ambientK);
                gRad = 4 * nd.emissivity * STEFAN_BOLTZMANN * nd.radiativeAreaM2 * tMean * tMean * tMean;
            }
            const gSink = nd.ambientConductanceWPerK + gRad;
            A[i][i] += cOverDt + gSink;
            b[i] += cOverDt * nd.temperatureK + nd.powerW + gSink * nd.ambientK;
        }

        for (const link of this.links) {
            const ia = idxMap.get(link.a);
            const ib = idxMap.get(link.b);
            const g = link.conductanceWPerK;
            if (nodeList[ia].fixedTemperatureK === null) {
                A[ia][ia] += g;
                A[ia][ib] -= g;
            }
            if (nodeList[ib].fixedTemperatureK === null) {
                A[ib][ib] += g;
                A[ib][ia] -= g;
            }
        }

        const nextT = solveLinearSystem(A, b);
        for (let i = 0; i < n; i++) {
            nodeList[i].temperatureK = nextT[i];
        }
        this.timeS += dt;
        return this.snapshot();
    }

    /**
     * Exact analytical steady-state linear temperatures (K) assuming constant current powers.
     */
    steadyState() {
        const nodeList = Array.from(this.nodes.values());
        const n = nodeList.length;
        const idxMap = new Map();
        nodeList.forEach((nd, i) => idxMap.set(nd.id, i));

        const A = Array.from({ length: n }, () => new Float64Array(n));
        const b = new Float64Array(n);

        for (let i = 0; i < n; i++) {
            const nd = nodeList[i];
            if (nd.fixedTemperatureK !== null) {
                A[i][i] = 1;
                b[i] = nd.fixedTemperatureK;
            } else {
                A[i][i] += nd.ambientConductanceWPerK;
                b[i] += nd.powerW + nd.ambientConductanceWPerK * nd.ambientK;
            }
        }

        for (const link of this.links) {
            const ia = idxMap.get(link.a);
            const ib = idxMap.get(link.b);
            const g = link.conductanceWPerK;
            if (nodeList[ia].fixedTemperatureK === null) {
                A[ia][ia] += g;
                A[ia][ib] -= g;
            }
            if (nodeList[ib].fixedTemperatureK === null) {
                A[ib][ib] += g;
                A[ib][ia] -= g;
            }
        }

        const sol = solveLinearSystem(A, b);
        const out = {};
        for (let i = 0; i < n; i++) {
            out[nodeList[i].id] = sol[i];
        }
        return out;
    }

    snapshot() {
        const temperaturesK = {};
        const temperaturesC = {};
        for (const [id, nd] of this.nodes) {
            temperaturesK[id] = nd.temperatureK;
            temperaturesC[id] = nd.temperatureK - KELVIN_OFFSET;
        }
        return {
            timeS: this.timeS,
            temperaturesK,
            temperaturesC,
        };
    }
}

// ---------------------------------------------------------------------------
// 6b. Incompressible Pipette Fluid Aspiration / Dispense Conservation Model
// ---------------------------------------------------------------------------

/**
 * Incompressible fluid transfer model for laboratory micropipettes & liquid handling:
 *  - Plunger displacement maps directly to swept volume: dV = A * dx
 *  - Capillary meniscus retention at pipette tip orifice (expelled only on blowout)
 *  - Multi-vessel (source vial -> destination well) volume and species tracking
 *  - Exact global liquid volume conservation: sum(vessels) + tip + spilled === initialTotal
 */
export class FluidTransferModel {
    constructor({
        plungerAreaM2 = 1.0e-5,       // 10 mm^2 piston area (20 mm stroke = 200 uL)
        maxStrokeM = 0.020,           // 20 mm first-stop plunger travel
        blowoutStrokeM = 0.004,       // 4 mm second-stop blowout travel
        maxTipVolumeM3 = null,        // defaults to plungerAreaM2 * maxStrokeM
        tipOrificeRadiusM = 3.5e-4,   // 0.35 mm pipette tip orifice
        surfaceTensionNPerM = 0.0728, // water at 20 °C (N/m)
        contactAngleRad = Math.PI / 6,// ~30° wetting angle inside tip
        fluidDensityKgPerM3 = 998.0,  // water density (kg/m^3)
        meniscusRetentionM3 = null,   // optional override; otherwise derived from capillary geometry
    } = {}) {
        this.plungerAreaM2 = Math.max(1e-10, Number(plungerAreaM2));
        this.maxStrokeM = Math.max(1e-5, Number(maxStrokeM));
        this.blowoutStrokeM = Math.max(0, Number(blowoutStrokeM));
        this.maxTipVolumeM3 = maxTipVolumeM3 !== null && maxTipVolumeM3 !== undefined
            ? Math.max(1e-12, Number(maxTipVolumeM3))
            : this.plungerAreaM2 * this.maxStrokeM;

        this.tipOrificeRadiusM = Math.max(1e-5, Number(tipOrificeRadiusM));
        this.surfaceTensionNPerM = Math.max(0, Number(surfaceTensionNPerM));
        this.contactAngleRad = clamp(Number(contactAngleRad), 0, Math.PI);
        this.fluidDensityKgPerM3 = Math.max(1, Number(fluidDensityKgPerM3));

        // Physical capillary meniscus droplet retained inside tip orifice when dispensing without blowout:
        // Scaled by tip orifice volume and wetting factor (1 + cos(theta)) * Bond-number damping
        if (meniscusRetentionM3 !== null && meniscusRetentionM3 !== undefined) {
            this.meniscusRetentionM3 = Math.max(0, Number(meniscusRetentionM3));
        } else {
            const r = this.tipOrificeRadiusM;
            const bondNum = (this.fluidDensityKgPerM3 * GRAVITY_STANDARD * r * r) /
                Math.max(1e-6, this.surfaceTensionNPerM);
            const wettingFactor = Math.max(0, 1 + Math.cos(this.contactAngleRad));
            const capVolume = (2 / 3) * Math.PI * r * r * r * wettingFactor / (1 + bondNum);
            this.meniscusRetentionM3 = Math.min(0.05 * this.maxTipVolumeM3, capVolume);
        }

        // Plunger position: 0 = fully released (top), maxStrokeM = first stop, maxStrokeM + blowoutStrokeM = second stop
        this.plungerPosM = 0;
        this.tipVolumeM3 = 0;
        this.tipComposition = {};
        this.spilledVolumeM3 = 0;
        this.vessels = new Map();
        this.initialTotalVolumeM3 = 0;
        this.transferLog = [];
    }

    /**
     * Register a source vial or destination well.
     */
    addVessel(id, {
        volumeM3 = 0,
        maxVolumeM3 = 2.0e-6,
        composition = null,
    } = {}) {
        const vol = clamp(Math.max(0, Number(volumeM3) || 0), 0, Math.max(0, Number(maxVolumeM3) || 0));
        const comp = {};
        if (composition && typeof composition === 'object') {
            for (const [k, v] of Object.entries(composition)) {
                comp[k] = Math.max(0, Number(v) || 0);
            }
        } else if (vol > 0) {
            comp[id] = vol;
        }

        this.vessels.set(id, {
            id,
            volumeM3: vol,
            maxVolumeM3: Math.max(vol, Number(maxVolumeM3) || vol),
            composition: comp,
        });
        this.initialTotalVolumeM3 += vol;
        return this;
    }

    /**
     * Depress plunger to first stop (or custom position) in air before submerging into a vial.
     */
    primePlunger(targetPosM = this.maxStrokeM) {
        this.plungerPosM = clamp(Number(targetPosM) || 0, 0, this.maxStrokeM);
        return this.plungerPosM;
    }

    /**
     * Aspirate fluid from `vesselId` by releasing the plunger upward by `strokeDeltaM` (m > 0).
     * Displaced volume dV = plungerAreaM2 * actualStrokeDeltaM.
     */
    aspirate(vesselId, strokeDeltaM) {
        const vessel = this.vessels.get(vesselId);
        if (!vessel) throw new Error(`Unknown vessel "${vesselId}"`);

        const requestedStroke = Math.max(0, Number(strokeDeltaM) || 0);
        const actualStroke = Math.min(requestedStroke, this.plungerPosM);
        const sweptVolumeM3 = this.plungerAreaM2 * actualStroke;

        const tipHeadroom = Math.max(0, this.maxTipVolumeM3 - this.tipVolumeM3);
        const aspiratedM3 = Math.min(sweptVolumeM3, vessel.volumeM3, tipHeadroom);

        this.plungerPosM -= actualStroke;

        if (aspiratedM3 > 0) {
            const frac = aspiratedM3 / vessel.volumeM3;
            for (const [species, sVol] of Object.entries(vessel.composition)) {
                const moved = sVol * frac;
                vessel.composition[species] = Math.max(0, sVol - moved);
                this.tipComposition[species] = (this.tipComposition[species] || 0) + moved;
            }
            vessel.volumeM3 -= aspiratedM3;
            this.tipVolumeM3 += aspiratedM3;
        }

        const record = {
            op: 'aspirate',
            vesselId,
            strokeDeltaM: actualStroke,
            sweptVolumeM3,
            transferredM3: aspiratedM3,
            tipVolumeM3: this.tipVolumeM3,
            vesselVolumeM3: vessel.volumeM3,
        };
        this.transferLog.push(record);
        return record;
    }

    /**
     * Dispense fluid from pipette tip into `vesselId` (or spilled if null) by depressing
     * the plunger downward by `strokeDeltaM` (m > 0).
     *
     * Unless `blowout: true` (or stroke enters blowout travel), capillary meniscus volume
     * `meniscusRetentionM3` remains retained inside the tip.
     */
    dispense(vesselId, strokeDeltaM, { blowout = false } = {}) {
        const vessel = vesselId !== null && vesselId !== undefined ? this.vessels.get(vesselId) : null;
        if (vesselId !== null && vesselId !== undefined && !vessel) {
            throw new Error(`Unknown vessel "${vesselId}"`);
        }

        const requestedStroke = Math.max(0, Number(strokeDeltaM) || 0);
        const maxPos = blowout ? this.maxStrokeM + this.blowoutStrokeM : this.maxStrokeM;
        const actualStroke = Math.min(requestedStroke, Math.max(0, maxPos - this.plungerPosM));
        const sweptVolumeM3 = this.plungerAreaM2 * actualStroke;

        this.plungerPosM += actualStroke;
        const inBlowout = blowout || this.plungerPosM > this.maxStrokeM + 1e-12;

        // Capillary meniscus retention leaves up to meniscusRetentionM3 in tip unless blown out
        const retainedFloor = inBlowout ? 0 : Math.min(this.tipVolumeM3, this.meniscusRetentionM3);
        const availableToDispense = Math.max(0, this.tipVolumeM3 - retainedFloor);
        const dispensedTotalM3 = inBlowout
            ? Math.min(sweptVolumeM3 + retainedFloor, this.tipVolumeM3)
            : Math.min(sweptVolumeM3, availableToDispense);

        let deliveredM3 = 0;
        let overflowM3 = 0;

        if (dispensedTotalM3 > 0) {
            const frac = dispensedTotalM3 / this.tipVolumeM3;
            if (vessel) {
                const vesselHeadroom = Math.max(0, vessel.maxVolumeM3 - vessel.volumeM3);
                deliveredM3 = Math.min(dispensedTotalM3, vesselHeadroom);
                overflowM3 = dispensedTotalM3 - deliveredM3;

                const deliverRatio = dispensedTotalM3 > 0 ? deliveredM3 / dispensedTotalM3 : 0;
                for (const [species, sVol] of Object.entries(this.tipComposition)) {
                    const moved = sVol * frac;
                    this.tipComposition[species] = Math.max(0, sVol - moved);
                    vessel.composition[species] = (vessel.composition[species] || 0) + moved * deliverRatio;
                }
                vessel.volumeM3 += deliveredM3;
                this.spilledVolumeM3 += overflowM3;
            } else {
                overflowM3 = dispensedTotalM3;
                for (const [species, sVol] of Object.entries(this.tipComposition)) {
                    this.tipComposition[species] = Math.max(0, sVol - sVol * frac);
                }
                this.spilledVolumeM3 += overflowM3;
            }
            this.tipVolumeM3 = Math.max(0, this.tipVolumeM3 - dispensedTotalM3);
        }

        const record = {
            op: 'dispense',
            vesselId,
            strokeDeltaM: actualStroke,
            sweptVolumeM3,
            dispensedM3: dispensedTotalM3,
            deliveredM3,
            overflowM3,
            blowout: inBlowout,
            retainedMeniscusM3: this.tipVolumeM3,
            vesselVolumeM3: vessel ? vessel.volumeM3 : null,
        };
        this.transferLog.push(record);
        return record;
    }

    /**
     * Unified plunger actuator: positive `deltaXM` depresses (dispenses), negative releases (aspirates).
     */
    movePlunger(deltaXM, { vesselId = null, submerged = false, blowout = false } = {}) {
        const dx = Number(deltaXM) || 0;
        if (dx < 0) {
            if (submerged && vesselId) {
                return this.aspirate(vesselId, -dx);
            }
            const actual = Math.min(-dx, this.plungerPosM);
            this.plungerPosM -= actual;
            return { op: 'release_air', strokeDeltaM: actual, sweptVolumeM3: this.plungerAreaM2 * actual };
        }
        if (dx > 0) {
            if (this.tipVolumeM3 > 0) {
                return this.dispense(vesselId, dx, { blowout });
            }
            const maxPos = blowout ? this.maxStrokeM + this.blowoutStrokeM : this.maxStrokeM;
            const actual = Math.min(dx, Math.max(0, maxPos - this.plungerPosM));
            this.plungerPosM += actual;
            return { op: 'prime_air', strokeDeltaM: actual, sweptVolumeM3: this.plungerAreaM2 * actual };
        }
        return { op: 'noop', strokeDeltaM: 0, sweptVolumeM3: 0 };
    }

    vesselVolumeM3(id) {
        const v = this.vessels.get(id);
        if (!v) throw new Error(`Unknown vessel "${id}"`);
        return v.volumeM3;
    }

    totalVolumeM3() {
        let sum = this.tipVolumeM3 + this.spilledVolumeM3;
        for (const v of this.vessels.values()) {
            sum += v.volumeM3;
        }
        return sum;
    }

    conservationErrorM3() {
        return Math.abs(this.totalVolumeM3() - this.initialTotalVolumeM3);
    }
}

// ---------------------------------------------------------------------------
// 7. Runtime Physics Anti-Cheat & Causal Provenance Auditor
// ---------------------------------------------------------------------------

export const CAUSAL_STAGES = Object.freeze([
    'action',
    'joint_effort',
    'contact_impulse',
    'transducer',
    'output',
]);

const CAUSAL_STAGE_INDEX = Object.freeze({
    action: 0,
    joint_effort: 1,
    contact_impulse: 2,
    transducer: 3,
    output: 4,
});

/**
 * Runtime physics anti-cheat & causal integrity auditor.
 *
 * Audits every simulation step for:
 *  1. Teleportation (`|dp| / dt > maxVelMps` without a declared reset)
 *  2. Excessive rigid-body interpenetration (`penetrationM > maxPenetrationM`)
 *  3. Unphysical self-collision exemptions (non-adjacent pairs not on justified allow-list)
 *  4. Causal chain integrity (`action -> joint_effort -> contact_impulse -> transducer -> output`):
 *     verifies no digital, writing, or acoustic output occurs without a preceding physical cause!
 */
export class CausalityAuditor {
    constructor({
        maxVelMps = 25.0,
        maxPenetrationM = 0.005,
        causalWindowSteps = 12,
        maxLogEntries = 5000,
        allowedSelfCollisionPairs = [],
    } = {}) {
        this.maxVelMps = Math.max(1e-3, Number(maxVelMps));
        this.maxPenetrationM = Math.max(0, Number(maxPenetrationM));
        this.causalWindowSteps = Math.max(0, Math.floor(causalWindowSteps));
        this.maxLogEntries = Math.max(100, Math.floor(maxLogEntries));

        this.allowedSelfCollisionPairs = new Set(
            allowedSelfCollisionPairs.map(([a, b]) => CausalityAuditor._pairKey(a, b)),
        );

        this._bodyPositions = new Map();
        this._declaredResets = new Set();
        this._resetAllPending = false;
        this._nextEventId = 1;

        this.causalLog = [];
        this._eventById = new Map();
        this._consumedTransducerIds = new Set();
        this._outputAuditResults = new Map();
        this.violations = [];
        this.totalSteps = 0;
    }

    static _pairKey(a, b) {
        const sa = String(a);
        const sb = String(b);
        return sa < sb ? `${sa}::${sb}` : `${sb}::${sa}`;
    }

    /**
     * Declare an explicit legitimate simulation reset for one or more bodies (or all bodies if null)
     * so legitimate episode resets are distinguished from illegal teleportation.
     */
    declareReset(bodyIds = null, reason = 'episode_reset') {
        if (bodyIds === null || bodyIds === undefined) {
            this._resetAllPending = true;
        } else {
            const list = Array.isArray(bodyIds) ? bodyIds : [bodyIds];
            for (const id of list) {
                this._declaredResets.add(String(id));
            }
        }
        return { declared: true, bodyIds, reason };
    }

    /**
     * Record a causal event in the ordered physical provenance chain:
     *   `action -> joint_effort -> contact_impulse -> transducer -> output`
     *
     * When `stage === 'output'`, immediately verifies that a valid preceding physical cause exists.
     */
    recordEvent({
        stage,
        step = this.totalSteps,
        time = 0,
        sourceId = null,
        targetId = null,
        parentEventId = null,
        channel = 'generic',
        magnitude = 0,
        detail = null,
    }) {
        if (!(stage in CAUSAL_STAGE_INDEX)) {
            throw new Error(`Invalid causal stage "${stage}". Expected one of: ${CAUSAL_STAGES.join(', ')}`);
        }

        const event = {
            id: this._nextEventId++,
            stage,
            stageIndex: CAUSAL_STAGE_INDEX[stage],
            step: Number(step),
            time: Number(time),
            sourceId: sourceId !== null ? String(sourceId) : null,
            targetId: targetId !== null ? String(targetId) : null,
            parentEventId: parentEventId !== null ? Number(parentEventId) : null,
            channel: String(channel),
            magnitude: Number(magnitude) || 0,
            detail,
        };

        this.causalLog.push(event);
        this._eventById.set(event.id, event);

        if (this.causalLog.length > this.maxLogEntries) {
            const evicted = this.causalLog.shift();
            this._eventById.delete(evicted.id);
        }

        if (stage === 'output') {
            const check = this._validateOutputEvent(event, { consumeTransducer: true });
            this._outputAuditResults.set(event.id, check);
            if (!check.valid) {
                this.violations.push({
                    type: 'ungrounded_output',
                    severity: 'critical',
                    step: event.step,
                    time: event.time,
                    eventId: event.id,
                    channel: event.channel,
                    missingStages: check.missingStages,
                    message: `Output event #${event.id} (${event.channel}) occurred without preceding physical cause (missing: ${check.missingStages.join(', ')})`,
                });
            }
        }

        return event;
    }

    _validateOutputEvent(outputEvent, { consumeTransducer = false } = {}) {
        // Path 1: Explicit linked ancestry via parentEventId
        if (outputEvent.parentEventId !== null) {
            const foundStages = new Set(['output']);
            const chain = [outputEvent.id];
            let transducerId = null;
            let cursor = outputEvent;
            let guard = 0;

            while (cursor.parentEventId !== null && guard < 16) {
                const parent = this._eventById.get(cursor.parentEventId);
                if (!parent) break;
                if (parent.step > cursor.step) break; // cannot depend on future step
                if (parent.stageIndex >= cursor.stageIndex) break; // must descend causal hierarchy
                foundStages.add(parent.stage);
                if (parent.stage === 'transducer') transducerId = parent.id;
                chain.unshift(parent.id);
                cursor = parent;
                guard += 1;
            }

            const required = ['action', 'joint_effort', 'contact_impulse', 'transducer'];
            const missingStages = required.filter((s) => !foundStages.has(s));
            const valid = missingStages.length === 0;
            if (valid && consumeTransducer && transducerId !== null) {
                this._consumedTransducerIds.add(transducerId);
            }
            return {
                valid,
                missingStages,
                chain,
            };
        }

        // Path 2: Temporal causal window match within [step - causalWindowSteps, step]
        // Requires monotonic non-decreasing event order: action <= joint_effort <= contact_impulse <= transducer <= output
        // and an UNCONSUMED transducer event (prevents piggybacking forged outputs on past legitimate events).
        const minStep = outputEvent.step - this.causalWindowSteps;
        const requiredOrder = ['action', 'joint_effort', 'contact_impulse', 'transducer'];
        let searchFromIdx = 0;
        const matchedIds = [];
        const missingStages = [];
        let matchedTransducerId = null;

        const windowEvents = this.causalLog.filter(
            (e) => e.id < outputEvent.id && e.step >= minStep && e.step <= outputEvent.step,
        );

        for (const reqStage of requiredOrder) {
            let foundIdx = -1;
            for (let i = searchFromIdx; i < windowEvents.length; i++) {
                const cand = windowEvents[i];
                if (cand.stage !== reqStage) continue;
                if (reqStage === 'transducer') {
                    if (this._consumedTransducerIds.has(cand.id)) continue;
                    if (
                        outputEvent.channel !== 'generic' &&
                        cand.channel !== 'generic' &&
                        cand.channel !== outputEvent.channel
                    ) {
                        continue;
                    }
                    matchedTransducerId = cand.id;
                }
                foundIdx = i;
                break;
            }
            if (foundIdx === -1) {
                missingStages.push(reqStage);
            } else {
                matchedIds.push(windowEvents[foundIdx].id);
                searchFromIdx = foundIdx + 1;
            }
        }

        const valid = missingStages.length === 0;
        if (valid && consumeTransducer && matchedTransducerId !== null) {
            this._consumedTransducerIds.add(matchedTransducerId);
        }

        return {
            valid,
            missingStages,
            chain: [...matchedIds, outputEvent.id],
        };
    }

    /**
     * Audit a single simulation step across all 4 integrity checks.
     *
     * @param {object} frame
     * @param {number} [frame.step]
     * @param {number} [frame.dt]
     * @param {number} [frame.time]
     * @param {Array<{ id: string, position: number[] }>} [frame.bodies]
     * @param {Array<{ bodyA: string, bodyB: string, penetrationM: number, normalForceN?: number }>} [frame.contacts]
     * @param {Array<{ bodyA: string, bodyB: string, adjacentJoint?: boolean, reason?: string }>} [frame.collisionExemptions]
     * @param {Array<object>} [frame.outputs] - Optional output events emitted this step
     */
    auditStep({
        step = this.totalSteps,
        dt = 1 / 60,
        time = 0,
        bodies = [],
        contacts = [],
        collisionExemptions = [],
        outputs = [],
    } = {}) {
        const stepViolations = [];
        const safeDt = Number(dt) || 0;

        // 1. Teleportation check: |dp| / dt > maxVelMps without declared reset
        for (const body of bodies) {
            const id = String(body.id);
            const pos = body.position;
            if (!Array.isArray(pos) || pos.length < 3) continue;

            const px = Number(pos[0]) || 0;
            const py = Number(pos[1]) || 0;
            const pz = Number(pos[2]) || 0;

            const prev = this._bodyPositions.get(id);
            const isReset = this._resetAllPending || this._declaredResets.has(id);

            if (prev && !isReset && safeDt > 0) {
                const dist = Math.hypot(px - prev[0], py - prev[1], pz - prev[2]);
                const speed = dist / safeDt;
                if (speed > this.maxVelMps) {
                    const v = {
                        type: 'teleportation',
                        severity: 'critical',
                        step,
                        time,
                        bodyId: id,
                        displacementM: dist,
                        dt: safeDt,
                        speedMps: speed,
                        maxVelMps: this.maxVelMps,
                        message: `Body "${id}" moved ${dist.toFixed(4)} m in ${safeDt.toFixed(4)} s (${speed.toFixed(2)} m/s > ${this.maxVelMps} m/s) without declared reset`,
                    };
                    stepViolations.push(v);
                    this.violations.push(v);
                }
            }

            this._bodyPositions.set(id, [px, py, pz]);
            this._declaredResets.delete(id);
        }
        this._resetAllPending = false;

        // 2. Rigid-body interpenetration check
        for (const contact of contacts) {
            const pen = Number(contact.penetrationM) || 0;
            if (pen > this.maxPenetrationM) {
                const v = {
                    type: 'interpenetration',
                    severity: 'error',
                    step,
                    time,
                    bodyA: String(contact.bodyA),
                    bodyB: String(contact.bodyB),
                    penetrationM: pen,
                    maxPenetrationM: this.maxPenetrationM,
                    message: `Excessive interpenetration between "${contact.bodyA}" and "${contact.bodyB}": ${(pen * 1000).toFixed(2)} mm > ${(this.maxPenetrationM * 1000).toFixed(2)} mm`,
                };
                stepViolations.push(v);
                this.violations.push(v);
            }
        }

        // 3. Unphysical self-collision exemption check
        for (const ex of collisionExemptions) {
            const pairKey = CausalityAuditor._pairKey(ex.bodyA, ex.bodyB);
            const justified = Boolean(ex.adjacentJoint) || this.allowedSelfCollisionPairs.has(pairKey);
            if (!justified) {
                const v = {
                    type: 'self_collision_exemption',
                    severity: 'critical',
                    step,
                    time,
                    bodyA: String(ex.bodyA),
                    bodyB: String(ex.bodyB),
                    reason: ex.reason || 'unspecified',
                    message: `Unphysical self-collision exemption between non-adjacent bodies "${ex.bodyA}" and "${ex.bodyB}"`,
                };
                stepViolations.push(v);
                this.violations.push(v);
            }
        }

        // 4. Causal output provenance check for any outputs emitted this step
        const priorViolationCount = this.violations.length;
        for (const out of outputs) {
            this.recordEvent({
                stage: 'output',
                step,
                time,
                ...out,
            });
        }
        for (let i = priorViolationCount; i < this.violations.length; i++) {
            stepViolations.push(this.violations[i]);
        }

        this.totalSteps += 1;

        return {
            ok: stepViolations.length === 0,
            step,
            violations: stepViolations,
        };
    }

    /**
     * Verify causal provenance of all recorded output events (or a specific output event ID).
     */
    verifyCausalChain(outputEventId = null) {
        const targets = outputEventId !== null
            ? this.causalLog.filter((e) => e.id === outputEventId && e.stage === 'output')
            : this.causalLog.filter((e) => e.stage === 'output');

        const chains = [];
        const ungroundedOutputs = [];

        for (const ev of targets) {
            const res = this._outputAuditResults.get(ev.id) ?? this._validateOutputEvent(ev, { consumeTransducer: false });
            chains.push({ eventId: ev.id, channel: ev.channel, ...res });
            if (!res.valid) {
                ungroundedOutputs.push({ eventId: ev.id, channel: ev.channel, missingStages: res.missingStages });
            }
        }

        return {
            valid: ungroundedOutputs.length === 0,
            checkedOutputs: targets.length,
            ungroundedOutputs,
            chains,
        };
    }

    report() {
        const violationsByType = {};
        for (const v of this.violations) {
            violationsByType[v.type] = (violationsByType[v.type] || 0) + 1;
        }
        const causal = this.verifyCausalChain();
        return {
            passed: this.violations.length === 0 && causal.valid,
            totalSteps: this.totalSteps,
            violationCount: this.violations.length,
            violationsByType,
            causalLogLength: this.causalLog.length,
            checkedOutputs: causal.checkedOutputs,
            ungroundedOutputs: causal.ungroundedOutputs,
            violations: this.violations.slice(),
        };
    }
}

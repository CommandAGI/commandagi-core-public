/**
 * Vibrational Dynamics & Physically Grounded Modal Acoustics Kernel
 * for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM, zero external npm dependencies, deterministic, SI units.
 *
 * Exports:
 *   1. Analytical & Reduced-Order Structural Modal Solvers (derived from geometry + material physics):
 *      - `plateModes`            — Kirchhoff-Love rectangular plates (simply supported, clamped, free)
 *      - `beamModes`             — Euler-Bernoulli bending beams (cantilever, simply_supported, clamped_clamped, free_free, clamped_pinned)
 *      - `stringModes`           — Stiff musical strings with Mersenne's law, Fletcher inharmonicity,
 *                                  strike-point weighting, hammer-felt contact LPF & frequency-dependent damping
 *      - `membraneModes`         — Circular drumheads with exact Bessel J_m zeros & mode shapes
 *      - `cavityHelmholtzModes`  — Helmholtz resonator + enclosure standing-wave acoustic cavity modes
 *   2. `CoupledPianoAcousticModel`:
 *      - Physically scaled acoustic piano (MIDI 21..108 or configurable subset)
 *      - Nonlinear velocity-dependent hammer-felt hardness (brighter forte vs warm piano)
 *      - Per-string damper state + global sustain pedal (with half-pedaling support)
 *      - True passive Weinreich bridge-coupled sympathetic string resonance across undamped strings
 *      - Coupled Sitka-spruce soundboard modal filter (`plateModes`) + Cremer high-frequency mobility
 *   3. `ModalAcousticEngine`:
 *      - Unified unconditionally stable exact-rotation modal resonator-bank synthesizer
 *      - Impulse excitation (`exciteImpulse`) with modal shape & contact-duration spectral shaping
 *      - Unified continuous Stribeck stick-slip + spatial-asperity friction (`exciteFriction`)
 *      - Spatial propagation (inverse-distance, occlusion/diffraction LPF, image-source early reflections,
 *        Sabine-calibrated Schroeder stereo reverb, Woodworth spherical ITD, Brown-Duda head-shadowing HRTF)
 *      - Microphone realism (omni/cardioid/supercardioid/figure8 pickup, capsule EQ, self-noise, tanh soft clip)
 *      - `renderBlock(nSamples, headEars)` -> `{ left: Float32Array, right: Float32Array }`
 */

const TAU = Math.PI * 2;
const AIR_DENSITY = 1.204; // kg/m^3 at 20 C, 1 atm
const SPEED_OF_SOUND = 343.0; // m/s at 20 C

// ============================================================================
// Deterministic PRNG & Physical Material Presets (SI Units)
// ============================================================================

export function makeRng(seed = 1) {
    let s = (seed | 0) || 1;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function nextGaussian(rng) {
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = rng();
    v = rng();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(TAU * v);
}

/**
 * Physical material properties in SI units:
 *   density (kg/m^3), youngsModulus (Pa), poissonRatio (-), lossFactor (eta, -)
 */
export const MATERIALS = Object.freeze({
    SITKA_SPRUCE: Object.freeze({
        density: 420,
        youngsModulus: 11.5e9,
        poissonRatio: 0.37,
        lossFactor: 0.014,
    }),
    HARD_MAPLE: Object.freeze({
        density: 705,
        youngsModulus: 12.6e9,
        poissonRatio: 0.42,
        lossFactor: 0.012,
    }),
    MUSIC_WIRE_STEEL: Object.freeze({
        density: 7850,
        youngsModulus: 205e9,
        poissonRatio: 0.29,
        lossFactor: 0.0008,
    }),
    ALUMINUM_6061: Object.freeze({
        density: 2700,
        youngsModulus: 68.9e9,
        poissonRatio: 0.33,
        lossFactor: 0.0012,
    }),
    BRASS_C260: Object.freeze({
        density: 8530,
        youngsModulus: 110e9,
        poissonRatio: 0.34,
        lossFactor: 0.0015,
    }),
    GLASS_SODA_LIME: Object.freeze({
        density: 2500,
        youngsModulus: 70e9,
        poissonRatio: 0.22,
        lossFactor: 0.002,
    }),
    CERAMIC_PORCELAIN: Object.freeze({
        density: 2400,
        youngsModulus: 65e9,
        poissonRatio: 0.24,
        lossFactor: 0.003,
    }),
    ABS_POLYMER: Object.freeze({
        density: 1050,
        youngsModulus: 2.3e9,
        poissonRatio: 0.35,
        lossFactor: 0.035,
    }),
    PBT_POLYMER: Object.freeze({
        density: 1310,
        youngsModulus: 2.6e9,
        poissonRatio: 0.37,
        lossFactor: 0.028,
    }),
    MYLAR_FILM: Object.freeze({
        density: 1390,
        youngsModulus: 3.8e9,
        poissonRatio: 0.38,
        lossFactor: 0.004,
    }),
});

// ============================================================================
// Mathematical Helpers (Bessel J_m, Beam Eigenvalues, Vector Math, Biquads)
// ============================================================================

/**
 * Bessel function of the first kind J_m(x) for integer m >= 0, x >= 0.
 * Uses convergent power series for moderate x and Hankel asymptotic expansion for large x.
 */
function besselJ(m, x) {
    if (x === 0) return m === 0 ? 1.0 : 0.0;
    const ax = Math.abs(x);
    if (ax < 20) {
        const half = ax * 0.5;
        let factM = 1.0;
        for (let i = 2; i <= m; i++) factM *= i;
        let term = Math.pow(half, m) / factM;
        let sum = term;
        const negHalfSq = -half * half;
        for (let k = 1; k <= 40; k++) {
            term *= negHalfSq / (k * (k + m));
            sum += term;
            if (Math.abs(term) < 1e-15 * (Math.abs(sum) + 1e-30)) break;
        }
        return x < 0 && (m & 1) ? -sum : sum;
    }
    const chi = ax - (0.5 * m + 0.25) * Math.PI;
    const mu = 4 * m * m;
    const inv8x = 1.0 / (8.0 * ax);
    const p = 1.0 - ((mu - 1) * (mu - 9) * 0.5) * inv8x * inv8x;
    const q = (mu - 1) * inv8x;
    const val = Math.sqrt(2.0 / (Math.PI * ax)) * (p * Math.cos(chi) - q * Math.sin(chi));
    return x < 0 && (m & 1) ? -val : val;
}

/**
 * Exact roots of cos(z)cosh(z) = -1 (cantilever) and cos(z)cosh(z) = +1 (clamped-clamped / free-free),
 * plus tan(z) = tanh(z) (clamped-pinned).
 */
const CANTILEVER_ROOTS = [
    1.8751040687119611,
    4.6940911329741745,
    7.8547574382376126,
    10.995540734875467,
    14.13716839104647,
];

const CLAMPED_CLAMPED_ROOTS = [
    4.730040744862704,
    7.853204624095838,
    10.995607838001671,
    14.137165491257464,
    17.27875965739948,
];

const CLAMPED_PINNED_ROOTS = [
    3.9266023120479187,
    7.068582745628732,
    10.21017612281303,
    13.351768777754094,
    16.49336143134641,
];

function beamBetaL(boundary, n) {
    // n is 1-based mode index
    if (boundary === 'simply_supported' || boundary === 'pinned_pinned') {
        return n * Math.PI;
    }
    if (boundary === 'cantilever' || boundary === 'clamped_free') {
        if (n <= CANTILEVER_ROOTS.length) return CANTILEVER_ROOTS[n - 1];
        // Refine asymptotic root (n - 0.5) * pi with Newton-Raphson on cos(z) + 1/cosh(z) = 0
        let z = (n - 0.5) * Math.PI;
        for (let iter = 0; iter < 5; iter++) {
            const eNeg = Math.exp(-z);
            const sech = (2 * eNeg) / (1 + eNeg * eNeg);
            const tanh = (1 - eNeg * eNeg) / (1 + eNeg * eNeg);
            const f = Math.cos(z) + sech;
            const df = -Math.sin(z) - sech * tanh;
            z -= f / df;
        }
        return z;
    }
    if (boundary === 'clamped_clamped' || boundary === 'free_free') {
        if (n <= CLAMPED_CLAMPED_ROOTS.length) return CLAMPED_CLAMPED_ROOTS[n - 1];
        let z = (n + 0.5) * Math.PI;
        for (let iter = 0; iter < 5; iter++) {
            const eNeg = Math.exp(-z);
            const sech = (2 * eNeg) / (1 + eNeg * eNeg);
            const tanh = (1 - eNeg * eNeg) / (1 + eNeg * eNeg);
            const f = Math.cos(z) - sech;
            const df = -Math.sin(z) + sech * tanh;
            z -= f / df;
        }
        return z;
    }
    if (boundary === 'clamped_pinned') {
        if (n <= CLAMPED_PINNED_ROOTS.length) return CLAMPED_PINNED_ROOTS[n - 1];
        return (n + 0.25) * Math.PI;
    }
    throw new Error(`Unsupported beam boundary condition: ${boundary}`);
}

/**
 * Exact ascending zeros alpha_{m,n} of Bessel functions J_m(x) = 0 for circular membrane modes.
 */
const BESSEL_MEMBRANE_ZEROS = [
    { m: 0, n: 1, alpha: 2.4048255576957728 },
    { m: 1, n: 1, alpha: 3.8317059702075123 },
    { m: 2, n: 1, alpha: 5.1356223018406826 },
    { m: 0, n: 2, alpha: 5.5200781102863106 },
    { m: 3, n: 1, alpha: 6.3801618959239835 },
    { m: 1, n: 2, alpha: 7.0155866698156188 },
    { m: 4, n: 1, alpha: 7.588342434503804 },
    { m: 2, n: 2, alpha: 8.417244140399864 },
    { m: 0, n: 3, alpha: 8.653727912911013 },
    { m: 5, n: 1, alpha: 8.771483815959954 },
    { m: 3, n: 2, alpha: 9.76102312998167 },
    { m: 6, n: 1, alpha: 9.936109524217684 },
    { m: 1, n: 3, alpha: 10.173468135062722 },
    { m: 4, n: 2, alpha: 11.064709488501172 },
    { m: 7, n: 1, alpha: 11.086370019245084 },
    { m: 2, n: 3, alpha: 11.619841172149059 },
    { m: 0, n: 4, alpha: 11.791534439014281 },
    { m: 8, n: 1, alpha: 12.225092264004655 },
    { m: 5, n: 2, alpha: 12.338604197466942 },
    { m: 3, n: 3, alpha: 13.015200721698434 },
];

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
// 1. Analytical & Reduced-Order Structural Modal Solvers
// ============================================================================

/**
 * Analytical Kirchhoff-Love rectangular plate bending modes.
 *
 * Flexural rigidity:
 *   D = E * h^3 / (12 * (1 - nu^2))
 *
 * Simply supported (exact Navier solution):
 *   f_{mn} = (pi / 2) * sqrt(D / (rho * h)) * (m^2 / L^2 + n^2 / W^2)
 *   phi_{mn}(x, y) = sin(m * pi * x / L) * sin(n * pi * y / W)
 *
 * Also supports 'clamped' (CCCC) and 'free' (FFFF) via Warburton's Rayleigh-Ritz factors.
 *
 * @param {object} params
 * @returns {Array<object>} Sorted modal descriptors (with `.flexuralRigidity` metadata)
 */
export function plateModes({
    length,
    width,
    thickness,
    density,
    youngsModulus,
    poissonRatio = 0.3,
    lossFactor = 0.005,
    maxM = 4,
    maxN = 4,
    boundary = 'simply_supported',
    airRadiationDamping = false,
}) {
    if (!(length > 0 && width > 0 && thickness > 0 && density > 0 && youngsModulus > 0)) {
        throw new Error('plateModes requires positive length, width, thickness, density, and youngsModulus');
    }

    const D = (youngsModulus * Math.pow(thickness, 3)) / (12.0 * (1.0 - poissonRatio * poissonRatio));
    const arealMass = density * thickness;
    const totalMass = arealMass * length * width;
    const waveFactor = (Math.PI * 0.5) * Math.sqrt(D / arealMass);
    const critFreq = (SPEED_OF_SOUND * SPEED_OF_SOUND / TAU) * Math.sqrt(arealMass / D);

    const modes = [];
    const invL2 = 1.0 / (length * length);
    const invW2 = 1.0 / (width * width);
    const invL4 = invL2 * invL2;
    const invW4 = invW2 * invW2;

    const startIdx = boundary === 'free' ? 0 : 1;

    for (let m = startIdx; m <= maxM; m++) {
        for (let n = startIdx; n <= maxN; n++) {
            // Skip rigid-body modes for free plate: (0,0), (1,0), (0,1)
            if (boundary === 'free' && m + n <= 1) continue;

            let freq;
            let modeShape;
            let modeShapeNormalized;

            if (boundary === 'simply_supported') {
                freq = waveFactor * (m * m * invL2 + n * n * invW2);
                const kX = (m * Math.PI) / length;
                const kY = (n * Math.PI) / width;
                modeShape = (x, y) => Math.sin(kX * x) * Math.sin(kY * y);
                modeShapeNormalized = (u, v) => Math.sin(m * Math.PI * u) * Math.sin(n * Math.PI * v);
            } else if (boundary === 'clamped') {
                // Warburton (1954) Rayleigh-Ritz analytical factors for CCCC plate
                const gx = m === 1 ? 1.506 : m + 0.5;
                const gy = n === 1 ? 1.506 : n + 0.5;
                const hx = m === 1 ? 1.248 : (m + 0.5) * (m + 0.5) * (1.0 - 2.0 / ((m + 0.5) * Math.PI));
                const hy = n === 1 ? 1.248 : (n + 0.5) * (n + 0.5) * (1.0 - 2.0 / ((n + 0.5) * Math.PI));
                freq = waveFactor * Math.sqrt(
                    Math.pow(gx, 4) * invL4 + Math.pow(gy, 4) * invW4 + 2.0 * hx * hy * invL2 * invW2
                );
                const kX = (m * Math.PI) / length;
                const kY = (n * Math.PI) / width;
                modeShape = (x, y) => {
                    const sx = Math.sin((Math.PI * x) / length);
                    const sy = Math.sin((Math.PI * y) / width);
                    return sx * sx * sy * sy * Math.sin(kX * x) * Math.sin(kY * y);
                };
                modeShapeNormalized = (u, v) => {
                    const sx = Math.sin(Math.PI * u);
                    const sy = Math.sin(Math.PI * v);
                    return sx * sx * sy * sy * Math.sin(m * Math.PI * u) * Math.sin(n * Math.PI * v);
                };
            } else if (boundary === 'free') {
                // Warburton (1954) factors for FFFF plate
                const gx = m <= 1 ? 0 : m === 2 ? 1.506 : m - 0.5;
                const gy = n <= 1 ? 0 : n === 2 ? 1.506 : n - 0.5;
                const jx = m === 0 ? 0 : m === 1 ? 1.216 : (m - 0.5) * (m - 0.5) * (1.0 + 6.0 / ((m - 0.5) * Math.PI));
                const jy = n === 0 ? 0 : n === 1 ? 1.216 : (n - 0.5) * (n - 0.5) * (1.0 + 6.0 / ((n - 0.5) * Math.PI));
                const hx = m <= 1 ? 0 : m === 2 ? 1.248 : (m - 0.5) * (m - 0.5) * (1.0 - 2.0 / ((m - 0.5) * Math.PI));
                const hy = n <= 1 ? 0 : n === 2 ? 1.248 : (n - 0.5) * (n - 0.5) * (1.0 - 2.0 / ((n - 0.5) * Math.PI));
                const crossTerm = 2.0 * (poissonRatio * hx * hy + (1.0 - poissonRatio) * jx * jy) * invL2 * invW2;
                freq = waveFactor * Math.sqrt(Math.max(1e-12, Math.pow(gx, 4) * invL4 + Math.pow(gy, 4) * invW4 + crossTerm));
                const kX = (m * Math.PI) / length;
                const kY = (n * Math.PI) / width;
                modeShape = (x, y) => Math.cos(kX * x) * Math.cos(kY * y);
                modeShapeNormalized = (u, v) => Math.cos(m * Math.PI * u) * Math.cos(n * Math.PI * v);
            } else {
                throw new Error(`Unsupported plate boundary condition: ${boundary}`);
            }

            const omega = TAU * freq;
            let dampingRatio = lossFactor * 0.5;
            if (airRadiationDamping) {
                const radEff = Math.min(1.0, (freq / critFreq) * (freq / critFreq));
                dampingRatio += (AIR_DENSITY * SPEED_OF_SOUND * radEff) / (omega * arealMass);
            }
            const decayRate = dampingRatio * omega;
            // Modal effective mass for normalized sinusoidal plate mode = M_total / 4
            const effectiveMass = 0.25 * totalMass;
            // Odd-odd modes have net volume displacement and radiate stronger low-frequency sound
            const oddFactor = ((m & 1) && (n & 1)) ? 1.0 : 0.45;
            const radiationEfficiency = Math.min(1.0, 0.25 + 0.75 * Math.min(1.0, freq / critFreq)) * oddFactor;

            modes.push({
                kind: 'plate',
                boundary,
                m,
                n,
                label: `plate(${m},${n})`,
                freq,
                omega,
                dampingRatio,
                decayRate,
                effectiveMass,
                gain: radiationEfficiency / Math.sqrt(Math.max(1, m * n)),
                radiationEfficiency,
                flexuralRigidity: D,
                modeShape,
                modeShapeNormalized,
            });
        }
    }

    modes.sort((a, b) => a.freq - b.freq);
    Object.defineProperty(modes, 'flexuralRigidity', { value: D, enumerable: false });
    Object.defineProperty(modes, 'totalMass', { value: totalMass, enumerable: false });
    Object.defineProperty(modes, 'criticalFreq', { value: critFreq, enumerable: false });
    return modes;
}

/**
 * Analytical Euler-Bernoulli beam bending modes.
 *
 *   f_n = ((beta_n * L)^2 / (2 * pi * L^2)) * sqrt((E * I) / (rho * A))
 *
 * Cantilever (clamped-free): beta_n * L = [1.8751, 4.6941, 7.8548, 10.9955, ...]
 *
 * @param {object} params
 * @returns {Array<object>} Sorted modal descriptors
 */
export function beamModes({
    length,
    area,
    inertia,
    density,
    youngsModulus,
    lossFactor = 0.003,
    nModes = 6,
    boundary = 'cantilever',
}) {
    if (!(length > 0 && area > 0 && inertia > 0 && density > 0 && youngsModulus > 0)) {
        throw new Error('beamModes requires positive length, area, inertia, density, and youngsModulus');
    }

    const totalMass = density * area * length;
    const prefactor = Math.sqrt((youngsModulus * inertia) / (density * area)) / (TAU * length * length);
    const modes = [];

    for (let n = 1; n <= nModes; n++) {
        const bL = beamBetaL(boundary, n);
        const freq = bL * bL * prefactor;
        const omega = TAU * freq;
        const dampingRatio = lossFactor * 0.5;
        const decayRate = dampingRatio * omega;

        let modeShape;
        let modeShapeNormalized;
        let effectiveMass;

        if (boundary === 'simply_supported' || boundary === 'pinned_pinned') {
            modeShape = x => Math.sin((bL * x) / length);
            modeShapeNormalized = u => Math.sin(bL * u);
            effectiveMass = 0.5 * totalMass;
        } else if (boundary === 'cantilever' || boundary === 'clamped_free') {
            // Numerically overflow-safe exact cantilever eigenfunction normalized to |phi(L)| = 1
            const eNegL = Math.exp(-bL);
            const eNeg2L = eNegL * eNegL;
            const cosL = Math.cos(bL);
            const sinL = Math.sin(bL);
            const denom = 1.0 + eNeg2L + 2.0 * eNegL * cosL;
            const sigma = (1.0 - eNeg2L - 2.0 * eNegL * sinL) / denom;
            const cPos = (eNegL + cosL + sinL) / denom; // multiplies e^{-bL*(1-u)}
            const cNeg = (1.0 + eNegL * (cosL - sinL)) / denom; // multiplies e^{-bL*u}
            const evalNorm = u => {
                const uu = clamp(u, 0, 1);
                const z = bL * uu;
                const expPart = cPos * Math.exp(-bL * (1.0 - uu)) + cNeg * Math.exp(-z);
                const trigPart = -Math.cos(z) + sigma * Math.sin(z);
                // Divide by 2 because at u=1, |cosh(bL)-cos(bL)-sigma*(sinh(bL)-sin(bL))| = 2
                return 0.5 * (expPart + trigPart);
            };
            modeShapeNormalized = evalNorm;
            modeShape = x => evalNorm(x / length);
            // Tip-normalized modal mass of uniform cantilever beam is exact M_total / 4
            effectiveMass = 0.25 * totalMass;
        } else if (boundary === 'clamped_clamped' || boundary === 'free_free') {
            const eNegL = Math.exp(-bL);
            const eNeg2L = eNegL * eNegL;
            const cosL = Math.cos(bL);
            const sinL = Math.sin(bL);
            const denom = 1.0 + eNeg2L - 2.0 * eNegL * cosL;
            const sigma = (1.0 - eNeg2L + 2.0 * eNegL * sinL) / denom;
            const cPos = (eNegL - cosL - sinL) / denom;
            const cNeg = (1.0 - eNegL * (cosL - sinL)) / denom;
            const sign = boundary === 'free_free' ? 1.0 : -1.0;
            const evalNorm = u => {
                const uu = clamp(u, 0, 1);
                const z = bL * uu;
                const expPart = cPos * Math.exp(-bL * (1.0 - uu)) + cNeg * Math.exp(-z);
                const trigPart = sign * (Math.cos(z) - sigma * Math.sin(z));
                return 0.5 * (expPart + trigPart);
            };
            modeShapeNormalized = evalNorm;
            modeShape = x => evalNorm(x / length);
            effectiveMass = 0.25 * totalMass;
        } else {
            // clamped_pinned
            modeShapeNormalized = u => Math.sin(bL * u) - Math.sin(bL) * u;
            modeShape = x => modeShapeNormalized(x / length);
            effectiveMass = 0.4 * totalMass;
        }

        modes.push({
            kind: 'beam',
            boundary,
            n,
            betaL: bL,
            label: `beam(${boundary},${n})`,
            freq,
            omega,
            dampingRatio,
            decayRate,
            effectiveMass,
            gain: 1.0 / Math.pow(n, 0.7),
            modeShape,
            modeShapeNormalized,
        });
    }

    Object.defineProperty(modes, 'totalMass', { value: totalMass, enumerable: false });
    return modes;
}

/**
 * Analytical stiff musical string modes (piano / guitar / violin).
 *
 * - Mersenne's law fundamental:
 *     f_1 = (1 / (2 * L)) * sqrt(T / mu)
 * - Fletcher stiff-string inharmonicity:
 *     f_n = n * f_1 * sqrt(1 + B * n^2)
 * - Strike-point spectral weighting:
 *     W_strike(n) = |sin(n * pi * strikePosRatio)|
 * - Hammer-felt contact-time low-pass rolloff:
 *     harder strike (larger hammerHardness) -> shorter contact time tau_c -> brighter upper harmonics!
 * - Frequency-dependent damping (hysteretic + air viscosity + high-frequency viscoelastic bending).
 *
 * @param {object} params
 * @returns {Array<object>} Modal partials 1..nModes
 */
export function stringModes({
    length,
    tension,
    linearDensity,
    stiffnessB = 0.00018,
    strikePosRatio = 0.125,
    hammerHardness = 1.0,
    lossFactor = 0.0008,
    nModes = 16,
}) {
    if (!(length > 0 && tension > 0 && linearDensity > 0)) {
        throw new Error('stringModes requires positive length, tension, and linearDensity');
    }

    // Exact Mersenne's law fundamental
    const f1 = (0.5 / length) * Math.sqrt(tension / linearDensity);
    const totalMass = linearDensity * length;
    const effectiveMass = 0.5 * totalMass;

    // Physically grounded hammer-felt contact duration tau_c (seconds):
    // Typical piano contact time scales ~ 0.22 / f1 (clamped to [0.25 ms, 3.2 ms]) at nominal hardness,
    // shortening as hammerHardness increases (nonlinear Hertzian felt stiffening).
    // For a half-sine contact force pulse, the -3 dB corner frequency is f_cut = 0.62 / tau_c.
    const hardness = Math.max(0.05, hammerHardness);
    const baseContactTime = clamp(0.22 / f1, 0.00025, 0.0032);
    const contactTime = baseContactTime / Math.pow(hardness, 0.95);
    const hammerCutoffHz = 0.62 / contactTime;

    const modes = [];
    for (let n = 1; n <= nModes; n++) {
        // Exact Fletcher inharmonicity formula
        const inharmFactor = Math.sqrt(1.0 + stiffnessB * n * n);
        const freq = n * f1 * inharmFactor;
        const omega = TAU * freq;

        // Strike-point spectral weighting: |sin(n * pi * x_h / L)|
        const strikeWeight = Math.abs(Math.sin(n * Math.PI * strikePosRatio));

        // Hammer-felt contact-time low-pass rolloff (2nd-order smooth contact pulse spectrum)
        const ratio = freq / hammerCutoffHz;
        const hammerFilter = 1.0 / (1.0 + ratio * ratio);

        // Combined excitation amplitude weight (bridge force weighting)
        const gain = strikeWeight * hammerFilter;

        // Frequency-dependent string damping:
        //   - Internal hysteretic / bridge termination loss: lossFactor / 2
        //   - Viscous air drag: ~0.12 s^-1 constant decay rate
        //   - Viscoelastic bending loss in stiff wire: rises with (freq / 2500)^2
        const airDecayRate = 0.12;
        const bendingLoss = lossFactor * 0.35 * (freq / 2500.0) * (freq / 2500.0);
        const dampingRatio = (lossFactor * 0.5) + (airDecayRate / omega) + (bendingLoss * 0.5);
        const decayRate = dampingRatio * omega;

        const kN = (n * Math.PI) / length;
        const modeShape = x => Math.sin(kN * x);
        const modeShapeNormalized = u => Math.sin(n * Math.PI * u);

        modes.push({
            kind: 'string',
            n,
            partial: n,
            label: `string(${n})`,
            freq,
            omega,
            fundamentalFreq: f1,
            stiffnessB,
            inharmonicityRatio: inharmFactor,
            strikeWeight,
            hammerFilter,
            contactTime,
            dampingRatio,
            decayRate,
            effectiveMass,
            gain,
            modeShape,
            modeShapeNormalized,
        });
    }

    Object.defineProperty(modes, 'fundamentalFreq', { value: f1, enumerable: false });
    Object.defineProperty(modes, 'stiffnessB', { value: stiffnessB, enumerable: false });
    Object.defineProperty(modes, 'contactTime', { value: contactTime, enumerable: false });
    Object.defineProperty(modes, 'hammerCutoffHz', { value: hammerCutoffHz, enumerable: false });
    Object.defineProperty(modes, 'totalMass', { value: totalMass, enumerable: false });
    return modes;
}

/**
 * Analytical circular drumhead membrane modes using exact Bessel J_m zeros.
 *
 *   f_{mn} = (alpha_{mn} / (2 * pi * R)) * sqrt(T / sigma)
 *   phi_{mn}(r, theta) = J_m(alpha_{mn} * r / R) * cos(m * theta)
 *
 * @param {object} params
 * @returns {Array<object>} Sorted modal descriptors
 */
export function membraneModes({
    radius,
    tension,
    arealDensity,
    lossFactor = 0.004,
    nModes = 8,
}) {
    if (!(radius > 0 && tension > 0 && arealDensity > 0)) {
        throw new Error('membraneModes requires positive radius, tension, and arealDensity');
    }

    const waveSpeed = Math.sqrt(tension / arealDensity);
    const totalMass = Math.PI * radius * radius * arealDensity;
    const count = Math.min(nModes, BESSEL_MEMBRANE_ZEROS.length);
    const modes = [];

    for (let i = 0; i < count; i++) {
        const { m, n, alpha } = BESSEL_MEMBRANE_ZEROS[i];
        const freq = (alpha / (TAU * radius)) * waveSpeed;
        const omega = TAU * freq;

        // Air-loaded circular membrane damping rises gently with frequency
        const dampingRatio = lossFactor * 0.5 * (1.0 + 0.15 * (alpha / BESSEL_MEMBRANE_ZEROS[0].alpha - 1.0));
        const decayRate = dampingRatio * omega;

        // Bessel orthogonality integral: int_0^R r J_m^2(alpha r / R) dr = (R^2 / 2) J_{m+1}^2(alpha)
        const jNext = besselJ(m + 1, alpha);
        const angularFactor = m === 0 ? 1.0 : 0.5;
        const effectiveMass = Math.max(0.05 * totalMass, totalMass * angularFactor * jNext * jNext);

        const modeShape = (r, theta = 0) => {
            const rho = clamp(r / radius, 0, 1);
            return besselJ(m, alpha * rho) * Math.cos(m * theta);
        };
        const modeShapeNormalized = (u, theta = 0) => besselJ(m, alpha * clamp(u, 0, 1)) * Math.cos(m * theta);

        // Axisymmetric (m = 0) modes displace net air volume and radiate more efficiently
        const gain = (m === 0 ? 1.0 : 0.65) / Math.sqrt(alpha / BESSEL_MEMBRANE_ZEROS[0].alpha);

        modes.push({
            kind: 'membrane',
            m,
            n,
            alpha,
            label: `membrane(${m},${n})`,
            freq,
            omega,
            dampingRatio,
            decayRate,
            effectiveMass,
            gain,
            modeShape,
            modeShapeNormalized,
        });
    }

    Object.defineProperty(modes, 'waveSpeed', { value: waveSpeed, enumerable: false });
    Object.defineProperty(modes, 'totalMass', { value: totalMass, enumerable: false });
    return modes;
}

/**
 * Analytical acoustic cavity modes: Helmholtz resonance + lowest enclosure standing-wave modes.
 *
 * Helmholtz frequency:
 *   f_H = (c / (2 * pi)) * sqrt(A / (V * L_eff))
 *   where L_eff = neckLength + endCorrectionFactor * sqrt(A / pi)
 *
 * Standing-wave cavity modes:
 *   f_{mnp} = (c / 2) * sqrt((m / Lx)^2 + (n / Ly)^2 + (p / Lz)^2)
 *
 * @param {object} params
 * @returns {Array<object>} Sorted cavity modes (mode 0 is Helmholtz resonance)
 */
export function cavityHelmholtzModes({
    volume,
    neckArea,
    neckLength,
    speedOfSound = SPEED_OF_SOUND,
    lossFactor = 0.018,
    endCorrection = 'flanged',
    dimensions = null,
    nModes = 6,
}) {
    if (!(volume > 0 && neckArea > 0 && neckLength >= 0 && speedOfSound > 0)) {
        throw new Error('cavityHelmholtzModes requires positive volume, neckArea, speedOfSound, and non-negative neckLength');
    }

    const neckRadius = Math.sqrt(neckArea / Math.PI);
    let endCorrCoeff = 0;
    if (typeof endCorrection === 'number') {
        endCorrCoeff = endCorrection;
    } else if (endCorrection === 'flanged') {
        endCorrCoeff = 16.0 / (3.0 * Math.PI); // ~1.69765 (both ends flanged)
    } else if (endCorrection === 'unflanged') {
        endCorrCoeff = 2.0 * 0.6133; // ~1.2266
    } else if (endCorrection === 'half_flanged') {
        endCorrCoeff = 8.0 / (3.0 * Math.PI) + 0.6133; // ~1.4621
    } else if (endCorrection === 'none') {
        endCorrCoeff = 0.0;
    }

    const effectiveLength = Math.max(1e-6, neckLength + endCorrCoeff * neckRadius);
    const fH = (speedOfSound / TAU) * Math.sqrt(neckArea / (volume * effectiveLength));
    const omegaH = TAU * fH;

    // Radiation resistance + viscothermal neck loss
    const radDamping = (omegaH * neckArea) / (4.0 * Math.PI * speedOfSound * effectiveLength);
    const dampingH = lossFactor * 0.5 + radDamping;
    const effectiveMassH = AIR_DENSITY * neckArea * effectiveLength;

    const helmholtzMode = {
        kind: 'helmholtz',
        m: 0,
        n: 0,
        p: 0,
        label: 'cavity(helmholtz)',
        freq: fH,
        omega: omegaH,
        effectiveLength,
        neckRadius,
        dampingRatio: dampingH,
        decayRate: dampingH * omegaH,
        effectiveMass: effectiveMassH,
        gain: 1.0,
        modeShape: () => 1.0,
        modeShapeNormalized: () => 1.0,
    };

    // Derive enclosure box dimensions matching exact volume if not explicitly supplied
    let lx;
    let ly;
    let lz;
    if (Array.isArray(dimensions) && dimensions.length === 3) {
        [lx, ly, lz] = dimensions;
    } else {
        // Golden-ratio-like acoustic enclosure proportions (1.6 : 1.0 : 0.625 -> product = 1.0)
        const s = Math.cbrt(volume);
        lx = 1.6 * s;
        ly = 1.0 * s;
        lz = 0.625 * s;
    }

    const standing = [];
    const maxIdx = 3;
    for (let m = 0; m <= maxIdx; m++) {
        for (let n = 0; n <= maxIdx; n++) {
            for (let p = 0; p <= maxIdx; p++) {
                if (m === 0 && n === 0 && p === 0) continue;
                const freq = 0.5 * speedOfSound * Math.sqrt(
                    (m / lx) * (m / lx) + (n / ly) * (n / ly) + (p / lz) * (p / lz)
                );
                const omega = TAU * freq;
                const dampingRatio = lossFactor * 0.5 * (1.0 + 0.08 * (m + n + p));
                const decayRate = dampingRatio * omega;
                const airMass = AIR_DENSITY * volume;
                const normFactor = (m > 0 ? 0.5 : 1.0) * (n > 0 ? 0.5 : 1.0) * (p > 0 ? 0.5 : 1.0);
                standing.push({
                    kind: 'standing_wave',
                    m,
                    n,
                    p,
                    label: `cavity(${m},${n},${p})`,
                    freq,
                    omega,
                    dampingRatio,
                    decayRate,
                    effectiveMass: airMass * normFactor,
                    gain: 0.55 / Math.sqrt(m * m + n * n + p * p),
                    modeShape: (x = 0, y = 0, z = 0) =>
                        Math.cos((m * Math.PI * x) / lx) *
                        Math.cos((n * Math.PI * y) / ly) *
                        Math.cos((p * Math.PI * z) / lz),
                    modeShapeNormalized: (u = 0, v = 0, w = 0) =>
                        Math.cos(m * Math.PI * u) * Math.cos(n * Math.PI * v) * Math.cos(p * Math.PI * w),
                });
            }
        }
    }

    standing.sort((a, b) => a.freq - b.freq);
    const modes = [helmholtzMode, ...standing.slice(0, Math.max(0, nModes - 1))];
    modes.sort((a, b) => a.freq - b.freq);

    Object.defineProperty(modes, 'helmholtzFreq', { value: fH, enumerable: false });
    Object.defineProperty(modes, 'effectiveNeckLength', { value: effectiveLength, enumerable: false });
    Object.defineProperty(modes, 'dimensions', { value: [lx, ly, lz], enumerable: false });
    return modes;
}

// ============================================================================
// 2. CoupledPianoAcousticModel
// ============================================================================

export function midiToFreq(midi, a4Hz = 440.0) {
    return a4Hz * Math.pow(2.0, (midi - 69) / 12.0);
}

/**
 * Physical concert-grand string scaling for MIDI note 21 (A0) .. 108 (C8).
 * Derives physical length, tension, linear mass density, Fletcher stiffness B,
 * strike point ratio, and unison string count.
 */
export function pianoStringSpec(midi, a4Hz = 440.0) {
    const f0 = midiToFreq(midi, a4Hz);
    const tNorm = clamp((midi - 21) / 87.0, 0, 1);

    // Physical concert grand speaking length: ~2.02 m at A0 (21) down to ~0.052 m at C8 (108)
    const length = 2.02 * Math.pow(0.052 / 2.02, Math.pow(tNorm, 0.88));

    // String tension: ~920 N in copper-wound bass, ~750 N mid, ~640 N top treble
    const tension = 920.0 - 280.0 * Math.pow(tNorm, 0.7);

    // Exact linear mass density from Mersenne's law: f0 = (1 / (2L)) * sqrt(T / mu)
    const linearDensity = tension / (4.0 * length * length * f0 * f0);

    // Concert grand Fletcher inharmonicity B:
    // ~0.00035 at A0, minimum ~0.00016 near C4 (60), rising sharply in top treble to ~0.011 at C8
    const bassTerm = 0.00028 * Math.exp(-Math.max(0, midi - 21) / 11.0);
    const trebleTerm = 0.00014 * Math.pow(2.0, Math.max(0, midi - 56) / 8.2);
    const stiffnessB = 0.00009 + bassTerm + trebleTerm;

    // Strike ratio ~1/8 across most of compass, moving slightly closer to 1/10 in high treble
    const strikePosRatio = midi <= 76 ? 0.125 : 0.125 - 0.025 * clamp((midi - 76) / 32.0, 0, 1);

    // Unison count: 1 wound bass string (21..32), 2 tenor (33..40), 3 treble (41..108)
    const unisonCount = midi <= 32 ? 1 : midi <= 40 ? 2 : 3;

    // Loss factor: slightly lower in bass/mid, higher in short treble wire
    const lossFactor = 0.00055 + 0.00055 * tNorm * tNorm;

    return {
        midi,
        fundamentalFreq: f0,
        length,
        tension,
        linearDensity,
        stiffnessB,
        strikePosRatio,
        unisonCount,
        lossFactor,
    };
}

/**
 * Physically grounded coupled acoustic piano model:
 *   - MIDI 21..108 (or configurable subset, e.g. 37 / 61 / 88 keys)
 *   - Velocity-dependent nonlinear hammer-felt hardness (brighter forte vs warm piano)
 *   - Per-key dampers + global sustain pedal
 *   - True Weinreich passive bridge-coupled sympathetic resonance across undamped strings
 *     whenever harmonic partials satisfy |f_{k,m} - f_{j,n}| / f_{j,n} < sympatheticTolerance (0.015)
 *   - Coupled Sitka-spruce soundboard modal filter derived from `plateModes`
 */
export class CoupledPianoAcousticModel {
    constructor(options = {}) {
        this.sampleRate = options.sampleRate ?? 48000;
        this.minMidi = options.minMidi ?? 21;
        this.maxMidi = options.maxMidi ?? 108;
        this.nPartials = options.nPartials ?? 12;
        this.a4Hz = options.a4Hz ?? 440.0;
        this.sympatheticTolerance = options.sympatheticTolerance ?? 0.015;
        this.sympatheticCouplingGain = options.sympatheticCouplingGain ?? 4.5;
        this.upperUndampedMidi = options.upperUndampedMidi ?? 89;
        this.damperDecayRate = options.damperDecayRate ?? 42.0; // s^-1 felt damper absorption
        this.soundboardWet = options.soundboardWet ?? 0.65;

        this.sustainPedal = 0.0; // 0 = up, 1 = fully depressed (supports half-pedaling)
        this.dt = 1.0 / this.sampleRate;

        // 1. Sitka-spruce grand piano soundboard derived from exact Kirchhoff-Love plateModes
        const sbConfig = options.soundboard ?? {};
        this.soundboardModes = plateModes({
            length: sbConfig.length ?? 1.48,
            width: sbConfig.width ?? 1.12,
            thickness: sbConfig.thickness ?? 0.009,
            density: sbConfig.density ?? MATERIALS.SITKA_SPRUCE.density,
            youngsModulus: sbConfig.youngsModulus ?? MATERIALS.SITKA_SPRUCE.youngsModulus,
            poissonRatio: sbConfig.poissonRatio ?? MATERIALS.SITKA_SPRUCE.poissonRatio,
            lossFactor: sbConfig.lossFactor ?? 0.022,
            maxM: sbConfig.maxM ?? 5,
            maxN: sbConfig.maxN ?? 5,
            boundary: sbConfig.boundary ?? 'simply_supported',
            airRadiationDamping: true,
        });

        // Precompute soundboard discrete-time rotation-decay resonator bank
        const nyquistGuard = 0.47 * this.sampleRate;
        this._sbResonators = [];
        for (const mode of this.soundboardModes) {
            if (mode.freq >= nyquistGuard) continue;
            const wd = mode.omega * Math.sqrt(Math.max(1e-6, 1.0 - mode.dampingRatio * mode.dampingRatio));
            const r = Math.exp(-mode.decayRate * this.dt);
            const c = Math.cos(wd * this.dt);
            const s = Math.sin(wd * this.dt);
            // Bridge coupling position near ~42% length, ~48% width on spruce belly
            const bridgePhi = mode.modeShapeNormalized(0.42, 0.48);
            this._sbResonators.push({
                freq: mode.freq,
                omega: wd,
                rc: r * c,
                rs: r * s,
                driveGain: (bridgePhi * mode.gain * this.dt) / Math.max(0.05, mode.effectiveMass),
                radGain: mode.radiationEfficiency * 18.0,
                x: 0.0,
                v: 0.0,
            });
        }

        // 2. Initialize physical strings for MIDI range [minMidi..maxMidi]
        this.strings = new Map();
        this._stringList = [];
        for (let midi = this.minMidi; midi <= this.maxMidi; midi++) {
            const spec = pianoStringSpec(midi, this.a4Hz);
            const baseModes = stringModes({
                length: spec.length,
                tension: spec.tension,
                linearDensity: spec.linearDensity,
                stiffnessB: spec.stiffnessB,
                strikePosRatio: spec.strikePosRatio,
                hammerHardness: 1.0,
                lossFactor: spec.lossFactor,
                nModes: this.nPartials,
            });

            const partials = [];
            for (let i = 0; i < baseModes.length; i++) {
                const m = baseModes[i];
                if (m.freq >= nyquistGuard) continue;
                const wd = m.omega * Math.sqrt(Math.max(1e-6, 1.0 - m.dampingRatio * m.dampingRatio));
                const cosStep = Math.cos(wd * this.dt);
                const sinStep = Math.sin(wd * this.dt);
                const rFree = Math.exp(-m.decayRate * this.dt);
                const rDamped = Math.exp(-(m.decayRate + this.damperDecayRate) * this.dt);

                // Soundboard admittance at this partial's frequency (smoothly shapes bridge transfer)
                const sbAdmittance = this._evalSoundboardAdmittance(m.freq);

                partials.push({
                    partial: m.partial,
                    freq: m.freq,
                    omega: wd,
                    strikeWeight: m.strikeWeight,
                    decayRateFree: m.decayRate,
                    decayRateDamped: m.decayRate + this.damperDecayRate,
                    cosStep,
                    sinStep,
                    rFree,
                    rDamped,
                    effectiveMass: m.effectiveMass,
                    sbAdmittance,
                    // Normalized resonator state (x, v_tilde)
                    x: 0.0,
                    v: 0.0,
                });
            }

            const str = {
                midi,
                spec,
                hasDamper: midi < this.upperUndampedMidi,
                damperRaised: false,
                active: false,
                lastStrikeVelocity: 0.0,
                lastHammerHardness: 1.0,
                partials,
                sympatheticLinks: [],
            };
            this.strings.set(midi, str);
            this._stringList.push(str);
        }

        // 3. Precompute sparse harmonic sympathetic coupling graph across all string pairs (k != j)
        this._buildSympatheticGraph();
    }

    _evalSoundboardAdmittance(freq) {
        // Sum Lorentzian modal admittances of the Sitka-spruce plate + asymptotic Cremer mobility
        let sum = 0.35;
        for (let i = 0; i < this.soundboardModes.length; i++) {
            const m = this.soundboardModes[i];
            const bw = Math.max(8.0, m.freq * m.dampingRatio * 2.0);
            const df = freq - m.freq;
            sum += (0.3 * m.radiationEfficiency) / (1.0 + (df * df) / (bw * bw));
        }
        return clamp(sum, 0.3, 2.2);
    }

    _buildSympatheticGraph() {
        const tol = this.sympatheticTolerance;
        const bw = tol * 0.32;
        const list = this._stringList;

        for (let a = 0; a < list.length; a++) {
            const src = list[a];
            const srcPartials = src.partials;
            for (let b = 0; b < list.length; b++) {
                if (a === b) continue;
                const dst = list[b];
                const dstPartials = dst.partials;

                for (let pi = 0; pi < srcPartials.length; pi++) {
                    const sp = srcPartials[pi];
                    for (let pj = 0; pj < dstPartials.length; pj++) {
                        const dp = dstPartials[pj];
                        const relDetuning = Math.abs(sp.freq - dp.freq) / dp.freq;
                        if (relDetuning < tol) {
                            // Resonant Lorentzian coupling through the Sitka-spruce soundboard bridge
                            const resonance = 1.0 / (1.0 + (relDetuning / bw) * (relDetuning / bw));
                            const harmonicWeight = 1.0 / Math.sqrt(sp.partial * dp.partial);
                            const bridgeGain = this.sympatheticCouplingGain * resonance * harmonicWeight *
                                Math.sqrt(sp.sbAdmittance * dp.sbAdmittance);

                            src.sympatheticLinks.push({
                                sourcePartialIdx: pi,
                                sourcePartial: sp.partial,
                                sourceFreq: sp.freq,
                                target: dst,
                                targetMidi: dst.midi,
                                targetPartialIdx: pj,
                                targetPartial: dp.partial,
                                targetFreq: dp.freq,
                                relDetuning,
                                couplingRate: bridgeGain,
                            });
                        }
                    }
                }
            }
        }
    }

    /**
     * Returns whether a string is currently undamped (free to vibrate & resonate sympathetically).
     */
    isStringUndamped(midi) {
        const str = this.strings.get(midi);
        if (!str) return false;
        if (!str.hasDamper) return true;
        return str.damperRaised || this.sustainPedal > 0.05;
    }

    /**
     * Set global sustain pedal (boolean or 0..1 float for half-pedaling).
     */
    setSustainPedal(down) {
        this.sustainPedal = typeof down === 'boolean' ? (down ? 1.0 : 0.0) : clamp(down, 0, 1);
    }

    /**
     * Raise or lower an individual string's damper (e.g. silently depressing a key to allow sympathetic resonance).
     */
    setDamper(midi, raised) {
        const str = this.strings.get(midi);
        if (!str) return;
        str.damperRaised = Boolean(raised);
    }

    /**
     * Release a key (lowers its individual damper; string continues ringing if sustain pedal is held).
     */
    releaseKey(midi) {
        this.setDamper(midi, false);
    }

    /**
     * Strike a piano key with normalized velocity (0..1) or physical hammer velocity (velocityMps).
     * Harder strikes compress the nonlinear felt hammer more tightly -> shorter contact time ->
     * brighter upper-harmonic energy spectrum!
     *
     * @param {number} midi
     * @param {number} velocity Normalized velocity in (0, 1]
     * @param {object} [opts]
     */
    strikeKey(midi, velocity = 0.7, opts = {}) {
        const str = this.strings.get(midi);
        if (!str) return null;

        // Convert physical m/s if supplied, otherwise normalized [0..1]
        const vNorm = typeof opts.velocityMps === 'number'
            ? clamp(opts.velocityMps / 4.5, 0.01, 1.5)
            : clamp(velocity, 0.01, 1.5);

        const raiseDamper = opts.raiseDamper !== undefined ? Boolean(opts.raiseDamper) : true;
        if (raiseDamper) str.damperRaised = true;

        // Nonlinear Hertzian hammer-felt stiffening:
        // Soft (piano, v=0.2) -> low hardness (~0.32) -> long contact time -> warm fundamental
        // Hard (forte, v=0.95) -> high hardness (~2.85) -> short contact time -> bright upper harmonics
        const hammerHardness = 0.22 + 2.75 * Math.pow(vNorm, 1.35);

        // Compute exact physical modal weighting from stringModes with this strike's hammerHardness
        const strikeModes = stringModes({
            length: str.spec.length,
            tension: str.spec.tension,
            linearDensity: str.spec.linearDensity,
            stiffnessB: str.spec.stiffnessB,
            strikePosRatio: opts.strikePosRatio ?? str.spec.strikePosRatio,
            hammerHardness,
            lossFactor: str.spec.lossFactor,
            nModes: this.nPartials,
        });

        // Physical hammer momentum scales with velocity; bass strings have higher inertia
        const velocityScale = Math.pow(vNorm, 1.15) * (0.28 + 0.06 * str.spec.unisonCount);
        str.lastStrikeVelocity = vNorm;
        str.lastHammerHardness = hammerHardness;
        str.active = true;

        const injected = [];
        for (let i = 0; i < str.partials.length; i++) {
            const p = str.partials[i];
            const sm = strikeModes[i];
            if (!sm) continue;
            const amp = velocityScale * sm.gain * Math.sqrt(p.sbAdmittance);
            p.v += amp;
            injected.push({
                partial: p.partial,
                freq: p.freq,
                amplitude: amp,
                strikeWeight: sm.strikeWeight,
                hammerFilter: sm.hammerFilter,
            });
        }

        return {
            midi,
            velocity: vNorm,
            hammerHardness,
            contactTime: strikeModes.contactTime,
            hammerCutoffHz: strikeModes.hammerCutoffHz,
            partials: injected,
        };
    }

    /**
     * Returns instantaneous vibrational energy of string `midi` across all partials.
     */
    getStringEnergy(midi) {
        const str = this.strings.get(midi);
        if (!str) return 0;
        let energy = 0;
        for (let i = 0; i < str.partials.length; i++) {
            const p = str.partials[i];
            energy += 0.5 * (p.x * p.x + p.v * p.v);
        }
        return energy;
    }

    /**
     * Returns per-partial amplitude and energy breakdown for string `midi`.
     */
    getStringPartialAmplitudes(midi) {
        const str = this.strings.get(midi);
        if (!str) return [];
        return str.partials.map(p => {
            const amp = Math.hypot(p.x, p.v);
            return {
                partial: p.partial,
                freq: p.freq,
                amplitude: amp,
                energy: 0.5 * amp * amp,
            };
        });
    }

    /**
     * Returns precomputed sympathetic harmonic couplings originating from `midi`.
     */
    getSympatheticPairs(midi) {
        const str = this.strings.get(midi);
        if (!str) return [];
        return str.sympatheticLinks.map(link => ({
            sourceMidi: midi,
            targetMidi: link.targetMidi,
            sourcePartial: link.sourcePartial,
            targetPartial: link.targetPartial,
            sourceFreq: link.sourceFreq,
            targetFreq: link.targetFreq,
            relDetuning: link.relDetuning,
            couplingRate: link.couplingRate,
        }));
    }

    /**
     * Returns the Sitka-spruce soundboard `plateModes` array.
     */
    getSoundboardModes() {
        return this.soundboardModes;
    }

    /**
     * Reset all string and soundboard vibrational states to silence.
     */
    reset() {
        for (let i = 0; i < this._stringList.length; i++) {
            const str = this._stringList[i];
            str.active = false;
            str.damperRaised = false;
            for (let j = 0; j < str.partials.length; j++) {
                str.partials[j].x = 0;
                str.partials[j].v = 0;
            }
        }
        for (let i = 0; i < this._sbResonators.length; i++) {
            this._sbResonators[i].x = 0;
            this._sbResonators[i].v = 0;
        }
        this.sustainPedal = 0.0;
    }

    /**
     * Render `nSamples` of physically coupled piano audio (strings + sympathetic bridge coupling +
     * Sitka-spruce soundboard modal filter).
     *
     * @param {number} nSamples
     * @returns {Float32Array}
     */
    renderBlock(nSamples) {
        const out = new Float32Array(nSamples);
        const dt = this.dt;
        const list = this._stringList;
        const sbRes = this._sbResonators;
        const sbWet = this.soundboardWet;
        const sbDry = 1.0 - sbWet;
        const pedal = this.sustainPedal;

        // Gather currently active strings
        const activeStrings = [];
        for (let i = 0; i < list.length; i++) {
            if (list[i].active) activeStrings.push(list[i]);
        }

        // Include any undamped target strings reachable by sympathetic coupling from active strings
        const coupledSet = new Set(activeStrings);
        for (let i = 0; i < activeStrings.length; i++) {
            const src = activeStrings[i];
            const links = src.sympatheticLinks;
            for (let k = 0; k < links.length; k++) {
                const dst = links[k].target;
                const dstUndamped = !dst.hasDamper || dst.damperRaised || pedal > 0.05;
                if (dstUndamped && !coupledSet.has(dst)) {
                    dst.active = true;
                    coupledSet.add(dst);
                    activeStrings.push(dst);
                }
            }
        }

        const nActive = activeStrings.length;
        const nSb = sbRes.length;

        // Precompute per-string effective decay factor & damper state for this block
        const stringUndamped = new Uint8Array(nActive);
        const damperWeight = new Float32Array(nActive);
        for (let i = 0; i < nActive; i++) {
            const s = activeStrings[i];
            const free = !s.hasDamper || s.damperRaised;
            const undampedAmt = free ? 1.0 : pedal;
            stringUndamped[i] = undampedAmt > 0.05 ? 1 : 0;
            damperWeight[i] = 1.0 - undampedAmt;
        }

        for (let n = 0; n < nSamples; n++) {
            let bridgeForce = 0.0;

            // 1. Passive Weinreich bridge-coupled sympathetic transfer between undamped strings
            for (let i = 0; i < nActive; i++) {
                const src = activeStrings[i];
                const links = src.sympatheticLinks;
                const nLinks = links.length;
                for (let k = 0; k < nLinks; k++) {
                    const link = links[k];
                    const dst = link.target;
                    const dstFree = !dst.hasDamper || dst.damperRaised || pedal > 0.05;
                    if (!dstFree) continue;

                    const sp = src.partials[link.sourcePartialIdx];
                    const dp = dst.partials[link.targetPartialIdx];
                    const undampScale = (!dst.hasDamper || dst.damperRaised) ? 1.0 : pedal;
                    // Strictly passive symmetric Weinreich resistive bridge coupling:
                    // delta = alpha * (v_src - v_dst) guarantees strict Lyapunov passivity
                    const alpha = Math.min(0.05, link.couplingRate * undampScale * dt);
                    dp.v += alpha * (sp.v - dp.v);
                }
            }

            // 2. Advance every active string's exact-rotation modal resonators
            for (let i = 0; i < nActive; i++) {
                const str = activeStrings[i];
                const damp = damperWeight[i];
                const partials = str.partials;
                const nP = partials.length;

                for (let j = 0; j < nP; j++) {
                    const p = partials[j];
                    const r = damp <= 1e-6
                        ? p.rFree
                        : damp >= 1.0 - 1e-6
                            ? p.rDamped
                            : Math.exp(-(p.decayRateFree + damp * this.damperDecayRate) * dt);
                    const rc = r * p.cosStep;
                    const rs = r * p.sinStep;
                    const xNew = rc * p.x + rs * p.v;
                    const vNew = -rs * p.x + rc * p.v;
                    p.x = xNew;
                    p.v = vNew;
                    bridgeForce += vNew;
                }
            }

            // 3. Drive coupled Sitka-spruce soundboard modal filter + Cremer high-frequency plate mobility
            let sbSignal = 0.0;
            for (let b = 0; b < nSb; b++) {
                const m = sbRes[b];
                const xNew = m.rc * m.x + m.rs * m.v;
                const vNew = -m.rs * m.x + m.rc * m.v + bridgeForce * m.driveGain;
                m.x = xNew;
                m.v = vNew;
                sbSignal += vNew * m.radGain;
            }

            out[n] = sbDry * bridgeForce + sbWet * sbSignal;
        }

        // Sleep silent strings to keep CPU near zero when idle
        for (let i = 0; i < nActive; i++) {
            const str = activeStrings[i];
            let energy = 0;
            for (let j = 0; j < str.partials.length; j++) {
                const p = str.partials[j];
                energy += p.x * p.x + p.v * p.v;
            }
            if (energy < 1e-24) {
                str.active = false;
                for (let j = 0; j < str.partials.length; j++) {
                    str.partials[j].x = 0;
                    str.partials[j].v = 0;
                }
            }
        }

        return out;
    }
}

// ============================================================================
// 3. ModalAcousticEngine (Unified Real-Time Synthesizer + Spatial + Mic)
// ============================================================================

class FractionalDelayLine {
    constructor(maxSamples) {
        this.size = Math.max(8, 1 << Math.ceil(Math.log2(maxSamples + 4)));
        this.mask = this.size - 1;
        this.buf = new Float32Array(this.size);
        this.writeIdx = 0;
    }

    push(sample) {
        this.buf[this.writeIdx] = sample;
        this.writeIdx = (this.writeIdx + 1) & this.mask;
    }

    read(delaySamples) {
        const d = clamp(delaySamples, 0, this.size - 2);
        const readPos = this.writeIdx - 1 - d;
        const i0 = Math.floor(readPos);
        const frac = readPos - i0;
        const idx0 = i0 & this.mask;
        const idx1 = (i0 + 1) & this.mask;
        return this.buf[idx0] * (1.0 - frac) + this.buf[idx1] * frac;
    }
}

/**
 * 2nd-order Biquad filter (Audio EQ Cookbook) for microphone frequency response & occlusion.
 */
class BiquadFilter {
    constructor() {
        this.b0 = 1;
        this.b1 = 0;
        this.b2 = 0;
        this.a1 = 0;
        this.a2 = 0;
        this.z1 = 0;
        this.z2 = 0;
    }

    setHighPass(sampleRate, freqHz, q = 0.7071) {
        const w0 = TAU * clamp(freqHz, 5, 0.45 * sampleRate) / sampleRate;
        const cosW = Math.cos(w0);
        const alpha = Math.sin(w0) / (2 * q);
        const a0 = 1 + alpha;
        this.b0 = (1 + cosW) * 0.5 / a0;
        this.b1 = -(1 + cosW) / a0;
        this.b2 = (1 + cosW) * 0.5 / a0;
        this.a1 = (-2 * cosW) / a0;
        this.a2 = (1 - alpha) / a0;
    }

    setLowPass(sampleRate, freqHz, q = 0.7071) {
        const w0 = TAU * clamp(freqHz, 20, 0.47 * sampleRate) / sampleRate;
        const cosW = Math.cos(w0);
        const alpha = Math.sin(w0) / (2 * q);
        const a0 = 1 + alpha;
        this.b0 = (1 - cosW) * 0.5 / a0;
        this.b1 = (1 - cosW) / a0;
        this.b2 = (1 - cosW) * 0.5 / a0;
        this.a1 = (-2 * cosW) / a0;
        this.a2 = (1 - alpha) / a0;
    }

    setPeaking(sampleRate, freqHz, gainDb, q = 1.2) {
        const A = Math.pow(10, gainDb / 40.0);
        const w0 = TAU * clamp(freqHz, 20, 0.45 * sampleRate) / sampleRate;
        const cosW = Math.cos(w0);
        const alpha = Math.sin(w0) / (2 * q);
        const a0 = 1 + alpha / A;
        this.b0 = (1 + alpha * A) / a0;
        this.b1 = (-2 * cosW) / a0;
        this.b2 = (1 - alpha * A) / a0;
        this.a1 = (-2 * cosW) / a0;
        this.a2 = (1 - alpha / A) / a0;
    }

    process(x) {
        const y = this.b0 * x + this.z1;
        this.z1 = this.b1 * x - this.a1 * y + this.z2;
        this.z2 = this.b2 * x - this.a2 * y;
        return y;
    }
}

/**
 * Brown & Duda (1998) spherical-head HRTF shadowing 1st-order shelving filter:
 *   H(s) = (alpha * s / w0 + 1) / (s / w0 + 1),  w0 = 2 * c / a_head
 * Discretized via exact bilinear (Tustin) transform.
 */
class HeadShadowFilter {
    constructor(sampleRate, headRadius = 0.085) {
        this.sampleRate = sampleRate;
        this.w0 = (2.0 * SPEED_OF_SOUND) / Math.max(0.03, headRadius);
        this.k = 2.0 * sampleRate / this.w0;
        this.x1 = 0.0;
        this.y1 = 0.0;
        this.b0 = 1.0;
        this.b1 = 0.0;
        this.a1 = 0.0;
    }

    setIncidenceCos(cosAngle) {
        // cosAngle = +1 directly facing ear (ipsilateral), -1 opposite side (contralateral)
        // alpha ranges from 0.12 (contralateral, ~-18 dB HF shadow) to 1.88 (ipsilateral pressure boost)
        const alphaMin = 0.12;
        const alpha = (1.0 + alphaMin * 0.5) + (1.0 - alphaMin * 0.5) * clamp(cosAngle, -1, 1);
        const k = this.k;
        const invDen = 1.0 / (k + 1.0);
        this.b0 = (alpha * k + 1.0) * invDen;
        this.b1 = (1.0 - alpha * k) * invDen;
        this.a1 = (1.0 - k) * invDen;
    }

    process(x) {
        const y = this.b0 * x + this.b1 * this.x1 - this.a1 * this.y1;
        this.x1 = x;
        this.y1 = y;
        return y;
    }
}

/**
 * Sabine-calibrated Schroeder Stereo Reverb (4 parallel LP-damped combs + 2 cascaded all-pass diffusers).
 */
class SchroederReverb {
    constructor(sampleRate, roomDimensions = [5.5, 4.2, 2.8], absorption = 0.28) {
        this.sampleRate = sampleRate;
        const [lx, ly, lz] = roomDimensions;
        const volume = Math.max(4.0, lx * ly * lz);
        const area = Math.max(12.0, 2.0 * (lx * ly + ly * lz + lz * lx));
        const alpha = clamp(absorption, 0.05, 0.95);
        // Sabine reverberation time RT60 = 0.161 * V / (S * alpha)
        this.rt60 = clamp((0.161 * volume) / (area * alpha), 0.12, 3.5);
        // Mean free path l_bar = 4V / S -> base delay scaling
        const mfpSec = (4.0 * volume) / (area * SPEED_OF_SOUND);
        const scale = clamp(mfpSec / 0.014, 0.55, 2.2);

        // Mutually prime comb delay lengths (in seconds) for left and right stereo decorrelation
        const combSecL = [0.0297, 0.0371, 0.0411, 0.0437].map(t => t * scale);
        const combSecR = [0.0307, 0.0383, 0.0421, 0.0449].map(t => t * scale);
        const apSecL = [0.0051, 0.0017];
        const apSecR = [0.0053, 0.0019];

        this.combsL = combSecL.map(t => this._makeComb(t, this.rt60));
        this.combsR = combSecR.map(t => this._makeComb(t, this.rt60));
        this.allpassL = apSecL.map(t => this._makeAllpass(t, 0.65));
        this.allpassR = apSecR.map(t => this._makeAllpass(t, 0.65));
    }

    _makeComb(delaySec, rt60) {
        const len = Math.max(16, Math.round(delaySec * this.sampleRate));
        // g = 10^(-3 * delaySec / RT60)
        const feedback = clamp(Math.pow(10.0, (-3.0 * delaySec) / rt60), 0.05, 0.94);
        return {
            buf: new Float32Array(len),
            idx: 0,
            len,
            feedback,
            damp: 0.32, // HF air/wall damping inside comb loop
            lpState: 0.0,
        };
    }

    _makeAllpass(delaySec, gain) {
        const len = Math.max(8, Math.round(delaySec * this.sampleRate));
        return {
            buf: new Float32Array(len),
            idx: 0,
            len,
            gain,
        };
    }

    _stepChannel(input, combs, allpasses) {
        let sum = 0.0;
        for (let i = 0; i < combs.length; i++) {
            const c = combs[i];
            const delayed = c.buf[c.idx];
            c.lpState = delayed * (1.0 - c.damp) + c.lpState * c.damp;
            c.buf[c.idx] = input + c.lpState * c.feedback;
            c.idx = (c.idx + 1) % c.len;
            sum += delayed;
        }
        let y = sum * 0.25;
        for (let i = 0; i < allpasses.length; i++) {
            const a = allpasses[i];
            const delayed = a.buf[a.idx];
            const v = y + delayed * a.gain;
            a.buf[a.idx] = v;
            a.idx = (a.idx + 1) % a.len;
            y = delayed - v * a.gain;
        }
        return y;
    }

    process(inL, inR) {
        const outL = this._stepChannel(inL, this.combsL, this.allpassL);
        const outR = this._stepChannel(inR, this.combsR, this.allpassR);
        return [outL, outR];
    }
}

/**
 * Unified Real-Time Physically Grounded Modal Acoustic Engine.
 *
 * Features:
 *   - Unconditionally stable exact-rotation modal resonator banks per physical body
 *   - Impulse excitation (`exciteImpulse`) with contact-location mode-shape weighting & contact-time LPF
 *   - Continuous LuGre/Stribeck stick-slip + spatial-asperity friction (`exciteFriction`)
 *   - Direct attachment of custom acoustic models (such as `CoupledPianoAcousticModel`)
 *   - Spatial propagation: inverse-distance attenuation, occlusion/diffraction LPF,
 *     6-wall image-source early reflections, Sabine Schroeder stereo reverb tail,
 *     Woodworth spherical-head ITD, Brown-Duda contralateral head-shadowing HRTF
 *   - Microphone realism: polar pickup pattern, capsule frequency response EQ,
 *     deterministic Gaussian self-noise floor, smooth `tanh` preamp soft clipping
 */
export class ModalAcousticEngine {
    constructor(options = {}) {
        this.sampleRate = options.sampleRate ?? 48000;
        this.dt = 1.0 / this.sampleRate;
        this.seed = options.seed ?? 1337;
        this.rng = makeRng(this.seed);

        // Room acoustics
        this.roomDimensions = options.roomDimensions ?? [5.5, 4.2, 2.8];
        this.roomAbsorption = options.roomAbsorption ?? 0.28;
        this.reverbWet = options.reverbWet ?? 0.2;
        this.earlyReflectionsGain = options.earlyReflectionsGain ?? 0.35;
        this.reverb = new SchroederReverb(this.sampleRate, this.roomDimensions, this.roomAbsorption);

        // Registered physical bodies & attached acoustic sources
        this.bodies = new Map();

        // Microphone configuration
        this.microphone = {
            pattern: 'omni', // 'omni' | 'cardioid' | 'supercardioid' | 'figure8'
            highPassHz: 38,
            presenceHz: 4500,
            presenceDb: 1.5,
            lowPassHz: 17500,
            bypassFreqResponse: false,
            selfNoiseDb: -86, // dBFS RMS
            clipLimit: 0.98,
            gain: 1.0,
        };

        this._micFiltersL = [new BiquadFilter(), new BiquadFilter(), new BiquadFilter()];
        this._micFiltersR = [new BiquadFilter(), new BiquadFilter(), new BiquadFilter()];
        this.setMicrophone(options.microphone ?? {});
    }

    setMicrophone(config = {}) {
        Object.assign(this.microphone, config);
        const m = this.microphone;
        for (const pair of [this._micFiltersL, this._micFiltersR]) {
            pair[0].setHighPass(this.sampleRate, m.highPassHz, 0.7071);
            pair[1].setPeaking(this.sampleRate, m.presenceHz, m.presenceDb, 1.1);
            pair[2].setLowPass(this.sampleRate, m.lowPassHz, 0.7071);
        }
    }

    /**
     * Register a rigid/elastic body with its analytical modal decomposition.
     *
     * @param {string} bodyId
     * @param {object} config { modes, position, radiationGain, occlusion, dimensions, source }
     */
    registerBody(bodyId, config = {}) {
        const nyquistGuard = 0.47 * this.sampleRate;
        const rawModes = config.modes ?? [];
        const resonators = [];

        for (let i = 0; i < rawModes.length; i++) {
            const m = rawModes[i];
            if (!(m.freq > 0) || m.freq >= nyquistGuard) continue;
            const omega = m.omega ?? (TAU * m.freq);
            const zeta = clamp(m.dampingRatio ?? 0.005, 1e-6, 0.99);
            const wd = omega * Math.sqrt(Math.max(1e-6, 1.0 - zeta * zeta));
            const decayRate = m.decayRate ?? (zeta * omega);
            const r = Math.exp(-decayRate * this.dt);
            const c = Math.cos(wd * this.dt);
            const s = Math.sin(wd * this.dt);

            resonators.push({
                freq: m.freq,
                omega: wd,
                rc: r * c,
                rs: r * s,
                effectiveMass: Math.max(1e-5, m.effectiveMass ?? 0.1),
                gain: m.gain ?? 1.0,
                modeShape: m.modeShape ?? null,
                modeShapeNormalized: m.modeShapeNormalized ?? null,
                x: 0.0,
                v: 0.0,
            });
        }

        const headRadius = 0.085;
        const body = {
            id: bodyId,
            position: config.position ? [...config.position] : [0, 1.0, 1.2],
            radiationGain: config.radiationGain ?? 1.0,
            occlusion: clamp(config.occlusion ?? 0.0, 0.0, 1.0),
            dimensions: config.dimensions ?? null,
            source: config.source ?? null, // Optional custom generator (e.g. CoupledPianoAcousticModel)
            resonators,
            active: Boolean(config.source),
            // Continuous LuGre/Stribeck + spatial-asperity friction state
            friction: {
                active: false,
                normalForce: 0.0,
                slipSpeed: 0.0,
                roughness: 0.3,
                muStatic: 0.55,
                muDynamic: 0.32,
                stribeckSpeed: 0.08,
                bristleStiffness: 6500.0,
                bristleZ: 0.0,
                slideDistance: 0.0,
                lastAsperityCell: -1,
                asperityPrev: 0.0,
                asperityNext: 0.0,
                contactPos: null,
                rng: makeRng((this.seed ^ (this.bodies.size + 1) * 2654435761) >>> 0),
                remainingSamples: Infinity,
            },
            // Per-body spatial & binaural state
            occFilter: new BiquadFilter(),
            delayL: new FractionalDelayLine(Math.ceil(0.004 * this.sampleRate)),
            delayR: new FractionalDelayLine(Math.ceil(0.004 * this.sampleRate)),
            earlyBuf: new FractionalDelayLine(Math.ceil(0.12 * this.sampleRate)),
            shadowL: new HeadShadowFilter(this.sampleRate, headRadius),
            shadowR: new HeadShadowFilter(this.sampleRate, headRadius),
            lastOccCutoff: -1,
        };
        body.occFilter.setLowPass(this.sampleRate, 18000, 0.7071);

        this.bodies.set(bodyId, body);
        return body;
    }

    setBodyPosition(bodyId, position) {
        const body = this.bodies.get(bodyId);
        if (body) body.position = [...position];
    }

    setBodyOcclusion(bodyId, occlusion) {
        const body = this.bodies.get(bodyId);
        if (body) body.occlusion = clamp(occlusion, 0, 1);
    }

    _evalModeShape(res, contactPos) {
        if (contactPos === null || contactPos === undefined) {
            return res.gain;
        }
        if (typeof contactPos === 'number') {
            if (res.modeShapeNormalized) return res.modeShapeNormalized(contactPos);
            if (res.modeShape) return res.modeShape(contactPos);
            return res.gain;
        }
        if (Array.isArray(contactPos)) {
            const fn = res.modeShape ?? res.modeShapeNormalized;
            if (!fn) return res.gain;
            if (contactPos.length === 1) return fn(contactPos[0]);
            if (contactPos.length === 2) return fn(contactPos[0], contactPos[1]);
            return fn(contactPos[0], contactPos[1], contactPos[2]);
        }
        return res.gain;
    }

    /**
     * Excite a registered body with a physical mechanical impulse.
     *
     * @param {string} bodyId
     * @param {number} forceN Peak contact force in Newtons
     * @param {number|Array<number>|null} [contactPos] Contact coordinates (in modeShape domain)
     * @param {number} [durationS=0.001] Contact pulse duration in seconds (controls HF rolloff)
     */
    exciteImpulse(bodyId, forceN, contactPos = null, durationS = 0.001) {
        const body = this.bodies.get(bodyId);
        if (!body || !(forceN > 0)) return;

        const dur = Math.max(1e-5, durationS);
        // Half-sine impulse integral: J = (2 / pi) * F_peak * duration
        const impulseNs = (2.0 / Math.PI) * forceN * dur;
        // Contact-time low-pass cutoff (harder/shorter tap -> higher cutoff -> crisper transients)
        const cutoffHz = 0.45 / dur;

        const resonators = body.resonators;
        for (let i = 0; i < resonators.length; i++) {
            const r = resonators[i];
            const phi = this._evalModeShape(r, contactPos);
            const ratio = r.freq / cutoffHz;
            const contactFilter = 1.0 / (1.0 + ratio * ratio);
            // Modal velocity jump dv = (J * phi / M_eff) * contactFilter
            const dv = (impulseNs * phi * contactFilter) / r.effectiveMass;
            // Normalized resonator state v_tilde = v / omega_d (radiated acoustic velocity scales with v)
            r.v += dv * r.gain;
        }
        body.active = true;
    }

    /**
     * Unified continuous friction / stick-slip excitation primitive.
     * Physically models pencil-on-paper scratch, violin bow slip, mouse-on-cloth glide,
     * and dusty keystem rub via Stribeck stick-slip + spatially indexed micro-asperities!
     *
     * @param {string} bodyId
     * @param {number} normalForce Normal contact force in Newtons
     * @param {number} slipSpeed Relative sliding speed in m/s
     * @param {number} [roughness=0.3] Dimensionless surface roughness in [0, 1]
     * @param {object} [opts] Optional { contactPos, muStatic, muDynamic, stribeckSpeed, durationS }
     */
    exciteFriction(bodyId, normalForce, slipSpeed, roughness = 0.3, opts = {}) {
        const body = this.bodies.get(bodyId);
        if (!body) return;

        const fr = body.friction;
        const fn = Math.max(0, normalForce);
        const speed = Math.abs(slipSpeed);
        fr.normalForce = fn;
        fr.slipSpeed = speed;
        fr.roughness = clamp(roughness, 0.0, 1.5);
        if (opts.contactPos !== undefined) fr.contactPos = opts.contactPos;
        if (opts.muStatic !== undefined) fr.muStatic = opts.muStatic;
        if (opts.muDynamic !== undefined) fr.muDynamic = opts.muDynamic;
        if (opts.stribeckSpeed !== undefined) fr.stribeckSpeed = Math.max(1e-4, opts.stribeckSpeed);
        fr.remainingSamples = typeof opts.durationS === 'number'
            ? Math.max(0, Math.round(opts.durationS * this.sampleRate))
            : Infinity;

        fr.active = fn > 1e-6 && speed > 1e-5;
        if (fr.active) body.active = true;
    }

    _stepBodyFriction(body, surfaceVel) {
        const fr = body.friction;
        if (!fr.active) return 0.0;
        if (fr.remainingSamples <= 0) {
            fr.active = false;
            return 0.0;
        }
        if (Number.isFinite(fr.remainingSamples)) fr.remainingSamples--;

        const dt = this.dt;
        const vRel = fr.slipSpeed - surfaceVel;
        const absV = Math.abs(vRel);

        // 1. Stribeck velocity-weakening friction coefficient:
        //    mu(v) = mu_d + (mu_s - mu_d) * exp(-(v / v_s)^2)
        const vRatio = absV / fr.stribeckSpeed;
        const muEff = fr.muDynamic + (fr.muStatic - fr.muDynamic) * Math.exp(-vRatio * vRatio);
        const fMaxStatic = fr.muStatic * fr.normalForce;
        const fDynamic = muEff * fr.normalForce;

        // 2. Elasto-plastic bristle deflection (LuGre-style stick-slip)
        fr.bristleZ += vRel * dt;
        let fStickSlip = fr.bristleStiffness * fr.bristleZ;
        if (Math.abs(fStickSlip) > fMaxStatic) {
            // Slip snap! Bristle relaxes abruptly toward kinetic friction level, injecting stick-slip pulse
            const sign = fStickSlip >= 0 ? 1.0 : -1.0;
            fStickSlip = sign * fDynamic;
            fr.bristleZ = (sign * fDynamic * 0.72) / fr.bristleStiffness;
        }

        // 3. Spatial micro-asperity force modulation (distance-indexed -> realistic speed-to-pitch scaling!)
        // Asperity correlation length scales with roughness (fine cloth ~0.15 mm, coarse paper ~0.45 mm)
        const asperityPitch = 0.00012 + 0.00038 * (1.0 - clamp(fr.roughness, 0, 1));
        fr.slideDistance += fr.slipSpeed * dt;
        const cellFloat = fr.slideDistance / asperityPitch;
        const cell = Math.floor(cellFloat);
        const frac = cellFloat - cell;

        if (cell !== fr.lastAsperityCell) {
            if (cell === fr.lastAsperityCell + 1) {
                fr.asperityPrev = fr.asperityNext;
            } else {
                fr.asperityPrev = nextGaussian(fr.rng);
            }
            fr.asperityNext = nextGaussian(fr.rng);
            fr.lastAsperityCell = cell;
        }
        // Smoothstep interpolation across micro-asperity grain
        const smooth = frac * frac * (3.0 - 2.0 * frac);
        const asperity = fr.asperityPrev * (1.0 - smooth) + fr.asperityNext * smooth;
        // High-frequency grit spikes for coarse/dusty contacts
        const grit = fr.roughness > 0.25 ? (fr.rng() - 0.5) * fr.roughness * 0.65 : 0.0;

        const fAsperity = fr.muDynamic * fr.normalForce * fr.roughness * (0.65 * asperity + grit);
        // AC-coupled dynamic friction variation (DC steady drag does not radiate sound; fluctuations do)
        return (fStickSlip - fDynamic) + fAsperity;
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
            if (Array.isArray(headEars.leftEar) && Array.isArray(headEars.rightEar)) {
                const l = headEars.leftEar;
                const r = headEars.rightEar;
                position = [0.5 * (l[0] + r[0]), 0.5 * (l[1] + r[1]), 0.5 * (l[2] + r[2])];
                right = norm3(sub3(r, l));
                up = headEars.up ? norm3(headEars.up) : defaultUp;
                forward = headEars.forward ? norm3(headEars.forward) : norm3(cross3(up, right));
            } else {
                position = headEars.position ?? defaultPos;
                forward = norm3(headEars.forward ?? defaultFwd);
                up = norm3(headEars.up ?? defaultUp);
                right = norm3(cross3(forward, up));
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

    _evalMicPolarGain(dirToSource, forward) {
        const cosTheta = clamp(dot3(dirToSource, forward), -1.0, 1.0);
        const pat = this.microphone.pattern;
        if (pat === 'omni') return 1.0;
        if (pat === 'cardioid') return 0.5 + 0.5 * cosTheta;
        if (pat === 'supercardioid') return Math.abs(0.37 + 0.63 * cosTheta);
        if (pat === 'figure8' || pat === 'bidirectional') return Math.abs(cosTheta);
        if (typeof pat === 'number') return Math.abs((1.0 - pat) + pat * cosTheta);
        return 1.0;
    }

    /**
     * Render `nSamples` of binaural stereo audio for all active bodies and sources.
     *
     * @param {number} nSamples
     * @param {object} [headEars] Listener pose `{ position, forward, up, earSpacing }` or `{ leftEar, rightEar, forward, up }`
     * @returns {{ left: Float32Array, right: Float32Array }}
     */
    renderBlock(nSamples, headEars = null) {
        const left = new Float32Array(nSamples);
        const right = new Float32Array(nSamples);
        const revInL = new Float32Array(nSamples);
        const revInR = new Float32Array(nSamples);

        const listener = this._resolveListener(headEars);
        const [roomLx, roomLy, roomLz] = this.roomDimensions;
        const wallRefl = 1.0 - clamp(this.roomAbsorption, 0.05, 0.95);
        const erGain = this.earlyReflectionsGain * wallRefl;

        // 1. Synthesize each body and spatialize into direct + early reflections + reverb send
        for (const body of this.bodies.values()) {
            if (!body.active && !body.source) continue;

            // Compute source-to-listener spatial acoustics
            const delta = sub3(body.position, listener.position);
            const dist = Math.hypot(delta[0], delta[1], delta[2]);
            const dir = dist > 1e-6 ? [delta[0] / dist, delta[1] / dist, delta[2] / dist] : listener.forward;

            // Inverse-distance attenuation (regularized at near-field 0.15 m, unity at 1.0 m)
            const distGain = 1.0 / Math.max(0.15, dist);

            // Microphone polar directional pickup
            const micPolar = this._evalMicPolarGain(dir, listener.forward);

            // Occlusion / diffraction LPF & attenuation
            const occ = body.occlusion;
            const occGain = 1.0 - 0.68 * occ;
            // Air absorption + occlusion diffraction cutoff
            const targetCutoff = clamp(18500.0 * Math.pow(0.022, occ) * Math.exp(-0.04 * dist), 280.0, 19000.0);
            if (Math.abs(targetCutoff - body.lastOccCutoff) > 25.0) {
                body.occFilter.setLowPass(this.sampleRate, targetCutoff, 0.7071);
                body.lastOccCutoff = targetCutoff;
            }

            // Woodworth spherical-head ITD: tau = (a / c) * (theta + sin(theta))
            const sinAz = clamp(dot3(dir, listener.right), -1.0, 1.0);
            const az = Math.asin(sinAz);
            const itdSec = (listener.headRadius / SPEED_OF_SOUND) * (az + sinAz);
            const itdSamples = itdSec * this.sampleRate;
            const delayLSamp = Math.max(0.0, itdSamples); // source on right -> left ear delayed
            const delayRSamp = Math.max(0.0, -itdSamples); // source on left -> right ear delayed

            // Brown & Duda contralateral head-shadowing HRTF filters
            body.shadowR.setIncidenceCos(sinAz);
            body.shadowL.setIncidenceCos(-sinAz);

            // Broadband ILD factor (subtle low-mid ear-distance difference)
            const earDistL = Math.max(0.1, dist + listener.headRadius * sinAz);
            const earDistR = Math.max(0.1, dist - listener.headRadius * sinAz);
            const ildL = dist / earDistL;
            const ildR = dist / earDistR;

            const totalGain = body.radiationGain * distGain * occGain * micPolar;

            // Precompute 6 first-order image-source early reflection delays & stereo weights
            const erDelays = [
                Math.max(0.002, (2.0 * Math.max(0.3, roomLx * 0.5 - Math.abs(body.position[0]))) / SPEED_OF_SOUND),
                Math.max(0.003, (2.0 * Math.max(0.3, roomLx * 0.5 + Math.abs(body.position[0]))) / SPEED_OF_SOUND),
                Math.max(0.003, (2.0 * Math.max(0.3, roomLy * 0.5 - Math.abs(body.position[1]))) / SPEED_OF_SOUND),
                Math.max(0.004, (2.0 * Math.max(0.3, roomLy * 0.5 + Math.abs(body.position[1]))) / SPEED_OF_SOUND),
                Math.max(0.002, (2.0 * Math.max(0.2, body.position[2])) / SPEED_OF_SOUND),
                Math.max(0.004, (2.0 * Math.max(0.3, roomLz - body.position[2])) / SPEED_OF_SOUND),
            ];
            const erTapSamples = erDelays.map(t => t * this.sampleRate);
            const erTapGains = erDelays.map(t => erGain / (1.0 + t * SPEED_OF_SOUND));

            // Generate raw mono source block for this body
            let customBlock = null;
            if (body.source && typeof body.source.renderBlock === 'function') {
                customBlock = body.source.renderBlock(nSamples);
            }

            const resonators = body.resonators;
            const nRes = resonators.length;
            const hasFriction = body.friction.active;
            const frContact = body.friction.contactPos;

            // Pre-evaluate friction modal coupling once per block
            let frWeights = null;
            if (hasFriction && nRes > 0) {
                frWeights = new Float32Array(nRes);
                for (let r = 0; r < nRes; r++) {
                    frWeights[r] = this._evalModeShape(resonators[r], frContact) * resonators[r].gain / resonators[r].effectiveMass;
                }
            }

            let blockEnergy = 0.0;

            for (let n = 0; n < nSamples; n++) {
                let raw = customBlock ? customBlock[n] : 0.0;

                if (nRes > 0) {
                    let surfaceVel = 0.0;
                    if (hasFriction) {
                        for (let r = 0; r < nRes; r++) surfaceVel += resonators[r].v;
                    }
                    const fFric = hasFriction ? this._stepBodyFriction(body, surfaceVel * 0.05) : 0.0;

                    for (let r = 0; r < nRes; r++) {
                        const m = resonators[r];
                        const drive = hasFriction ? fFric * frWeights[r] * this.dt : 0.0;
                        const xNew = m.rc * m.x + m.rs * m.v;
                        const vNew = -m.rs * m.x + m.rc * m.v + drive;
                        m.x = xNew;
                        m.v = vNew;
                        raw += vNew;
                    }
                    if (hasFriction) {
                        // Direct micro-slip acoustic radiation from the localized Hertzian contact patch
                        // (captures paper/cloth/keystem surface texture even on high-mass substrates like desks)
                        raw += fFric * 0.012 * (0.25 + 0.75 * body.friction.roughness);
                    }
                }

                blockEnergy += raw * raw;

                // Apply occlusion/diffraction LPF and distance/polar gain
                const filtered = body.occFilter.process(raw) * totalGain;

                // Push to per-ear fractional ITD delay lines
                body.delayL.push(filtered);
                body.delayR.push(filtered);

                const earL = body.shadowL.process(body.delayL.read(delayLSamp)) * ildL;
                const earR = body.shadowR.process(body.delayR.read(delayRSamp)) * ildR;

                left[n] += earL;
                right[n] += earR;

                // Feed per-body image-source early reflections & late reverb bus
                const erFeed = raw * body.radiationGain * occGain * micPolar * 0.35;
                body.earlyBuf.push(erFeed);

                let erL = 0.0;
                let erR = 0.0;
                for (let t = 0; t < 6; t++) {
                    const tap = body.earlyBuf.read(erTapSamples[t]) * erTapGains[t];
                    // Alternate subtle stereo spread across opposing room walls
                    if ((t & 1) === 0) {
                        erL += tap * 0.72;
                        erR += tap * 0.48;
                    } else {
                        erL += tap * 0.48;
                        erR += tap * 0.72;
                    }
                }
                left[n] += erL;
                right[n] += erR;

                revInL[n] += (earL + erL) * 0.5;
                revInR[n] += (earR + erR) * 0.5;
            }

            // Sleep silent modal bodies (when no active friction and no custom source)
            if (!body.source && !body.friction.active && blockEnergy < 1e-24) {
                let resEnergy = 0;
                for (let r = 0; r < nRes; r++) {
                    resEnergy += resonators[r].x * resonators[r].x + resonators[r].v * resonators[r].v;
                }
                if (resEnergy < 1e-24) {
                    body.active = false;
                    for (let r = 0; r < nRes; r++) {
                        resonators[r].x = 0;
                        resonators[r].v = 0;
                    }
                }
            }
        }

        // 2. Schroeder stereo reverb tail + Microphone capsule realism (EQ, self-noise, tanh soft clip)
        const wet = this.reverbWet;
        const mic = this.microphone;
        const noiseAmp = Number.isFinite(mic.selfNoiseDb) ? Math.pow(10.0, mic.selfNoiseDb / 20.0) : 0.0;
        const clipLimit = Math.max(0.05, mic.clipLimit);
        const invClip = 1.0 / clipLimit;
        const micGain = mic.gain;
        const useEq = !mic.bypassFreqResponse;
        const fL = this._micFiltersL;
        const fR = this._micFiltersR;

        for (let n = 0; n < nSamples; n++) {
            let sL = left[n];
            let sR = right[n];

            if (wet > 1e-6) {
                const [rL, rR] = this.reverb.process(revInL[n], revInR[n]);
                sL += rL * wet;
                sR += rR * wet;
            }

            if (useEq) {
                sL = fL[2].process(fL[1].process(fL[0].process(sL)));
                sR = fR[2].process(fR[1].process(fR[0].process(sR)));
            }

            if (noiseAmp > 0) {
                sL += nextGaussian(this.rng) * noiseAmp;
                sR += nextGaussian(this.rng) * noiseAmp;
            }

            // Smooth analog preamp tanh soft clipping (unity small-signal gain, saturates cleanly < clipLimit)
            sL = clipLimit * Math.tanh(sL * micGain * invClip);
            sR = clipLimit * Math.tanh(sR * micGain * invClip);

            left[n] = sL;
            right[n] = sR;
        }

        return { left, right };
    }
}

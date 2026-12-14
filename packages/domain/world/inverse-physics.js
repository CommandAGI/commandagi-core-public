/**
 * Inverse Multiphysics Engine: Forward-Mode AD, Identifiability Analysis,
 * Bounded Multi-Strategy Optimizers, Bayesian MCMC / EKI & Independent Evaluation
 * for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies,
 * deterministic (seeded PRNG), strict SI units, Node >=22 & browser compatible.
 *
 * Exports:
 *   - DualNumber / DualMath / forwardAD  : Exact forward-mode automatic differentiation for smooth constitutive models
 *   - selectOptimizerForDynamics         : Explicit dynamics-aware optimizer selector (never assumes Rapier is differentiable)
 *   - symmetricEigen / solveLinearSystem : Deterministic dense linear algebra & Jacobi eigensolver
 *   - analyzeIdentifiability             : Fisher Information, posterior covariance, correlation, degeneracy detection
 *   - makeSeededRng                      : Deterministic PRNG + Gaussian sampler
 *   - InversePhysicsEngine               : Snapshot-safe / rollout-isolated engine with 7 bounded optimizers & batch eval
 *   - IndependentEvaluator               : SHA-256 leakage-refusing evaluator separating recovery vs held-out predictive error
 */

import { IDENTIFIABILITY_STATUS, PhysicalParameterRegistry } from './parameter-registry.js';
import { sha256Hex } from './observation-residuals.js';

const TAU = Math.PI * 2;

function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// 1. Deterministic Seeded PRNG
// ---------------------------------------------------------------------------

/**
 * Deterministic Mulberry32 PRNG with Box-Muller Gaussian helper.
 */
export function makeSeededRng(seed = 1) {
    let s = (seed | 0) || 1;
    const next = () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let spare = null;
    next.gaussian = () => {
        if (spare !== null) {
            const v = spare;
            spare = null;
            return v;
        }
        let u = 0;
        while (u <= 1e-12) u = next();
        const v = next();
        const r = Math.sqrt(-2.0 * Math.log(u));
        spare = r * Math.sin(TAU * v);
        return r * Math.cos(TAU * v);
    };
    return next;
}

// ---------------------------------------------------------------------------
// 2. Forward-Mode Automatic Differentiation (DualNumber + forwardAD)
// ---------------------------------------------------------------------------

export class DualNumber {
    constructor(val, deriv = 0.0) {
        this.val = Number(val);
        this.deriv = Number(deriv);
    }

    static from(x) {
        return x instanceof DualNumber ? x : new DualNumber(x, 0.0);
    }

    add(other) {
        const b = DualNumber.from(other);
        return new DualNumber(this.val + b.val, this.deriv + b.deriv);
    }

    sub(other) {
        const b = DualNumber.from(other);
        return new DualNumber(this.val - b.val, this.deriv - b.deriv);
    }

    mul(other) {
        const b = DualNumber.from(other);
        return new DualNumber(this.val * b.val, this.deriv * b.val + this.val * b.deriv);
    }

    div(other) {
        const b = DualNumber.from(other);
        return new DualNumber(
            this.val / b.val,
            (this.deriv * b.val - this.val * b.deriv) / (b.val * b.val)
        );
    }

    neg() {
        return new DualNumber(-this.val, -this.deriv);
    }

    pow(exp) {
        if (exp instanceof DualNumber) {
            // d(u^v) = u^v * (v' ln(u) + v u'/u)
            const v = Math.pow(this.val, exp.val);
            const dv = v * (exp.deriv * Math.log(Math.max(1e-300, this.val)) + (exp.val * this.deriv) / this.val);
            return new DualNumber(v, dv);
        }
        const p = Number(exp);
        if (p === 0) return new DualNumber(1.0, 0.0);
        if (p === 1) return new DualNumber(this.val, this.deriv);
        return new DualNumber(Math.pow(this.val, p), p * Math.pow(this.val, p - 1) * this.deriv);
    }

    sqrt() {
        const s = Math.sqrt(this.val);
        return new DualNumber(s, s > 0 ? this.deriv / (2.0 * s) : 0.0);
    }

    exp() {
        const e = Math.exp(this.val);
        return new DualNumber(e, e * this.deriv);
    }

    log() {
        return new DualNumber(Math.log(this.val), this.deriv / this.val);
    }

    sin() {
        return new DualNumber(Math.sin(this.val), Math.cos(this.val) * this.deriv);
    }

    cos() {
        return new DualNumber(Math.cos(this.val), -Math.sin(this.val) * this.deriv);
    }

    tan() {
        const c = Math.cos(this.val);
        return new DualNumber(Math.tan(this.val), this.deriv / (c * c));
    }

    tanh() {
        const t = Math.tanh(this.val);
        return new DualNumber(t, (1.0 - t * t) * this.deriv);
    }

    abs() {
        const s = this.val > 0 ? 1 : this.val < 0 ? -1 : 0;
        return new DualNumber(Math.abs(this.val), s * this.deriv);
    }

    valueOf() {
        return this.val;
    }
}

export const DualMath = Object.freeze({
    dual: (v, d = 0) => new DualNumber(v, d),
    add: (a, b) => DualNumber.from(a).add(b),
    sub: (a, b) => DualNumber.from(a).sub(b),
    mul: (a, b) => DualNumber.from(a).mul(b),
    div: (a, b) => DualNumber.from(a).div(b),
    neg: a => DualNumber.from(a).neg(),
    pow: (a, b) => DualNumber.from(a).pow(b),
    sqrt: a => DualNumber.from(a).sqrt(),
    exp: a => DualNumber.from(a).exp(),
    log: a => DualNumber.from(a).log(),
    sin: a => DualNumber.from(a).sin(),
    cos: a => DualNumber.from(a).cos(),
    tan: a => DualNumber.from(a).tan(),
    tanh: a => DualNumber.from(a).tanh(),
    abs: a => DualNumber.from(a).abs(),
    max: (a, b) => {
        const da = DualNumber.from(a);
        const db = DualNumber.from(b);
        return da.val >= db.val ? da : db;
    },
    min: (a, b) => {
        const da = DualNumber.from(a);
        const db = DualNumber.from(b);
        return da.val <= db.val ? da : db;
    },
});

/**
 * Exact forward-mode automatic differentiation for smooth closed-form constitutive models.
 *
 * Supports:
 *  - Scalar input `x: number`: returns `{ value, derivative, autodiffSupported: true }` (or vector output)
 *  - Vector input `x: number[]`:
 *      - scalar output -> `{ value, gradient, autodiffSupported: true }`
 *      - vector output -> `{ value, jacobian, autodiffSupported: true }` (m x n matrix)
 */
export function forwardAD(fn, x) {
    if (typeof fn !== 'function') {
        throw new Error('forwardAD expects a function fn');
    }

    if (typeof x === 'number') {
        const out = fn(new DualNumber(x, 1.0));
        if (Array.isArray(out)) {
            return {
                value: out.map(o => (o instanceof DualNumber ? o.val : Number(o))),
                derivative: out.map(o => (o instanceof DualNumber ? o.deriv : 0.0)),
                autodiffSupported: true,
            };
        }
        const d = DualNumber.from(out);
        return { value: d.val, derivative: d.deriv, autodiffSupported: true };
    }

    if (!Array.isArray(x) && !ArrayBuffer.isView(x)) {
        throw new Error('forwardAD expects x to be a number or numeric array');
    }

    const n = x.length;
    let value = null;
    let isVectorOut = false;
    let gradient = null;
    let jacobian = null;

    for (let j = 0; j < n; j++) {
        const dualVec = new Array(n);
        for (let i = 0; i < n; i++) {
            dualVec[i] = new DualNumber(x[i], i === j ? 1.0 : 0.0);
        }
        const out = fn(dualVec);
        if (j === 0) {
            if (Array.isArray(out)) {
                isVectorOut = true;
                const m = out.length;
                value = new Array(m);
                jacobian = Array.from({ length: m }, () => new Array(n).fill(0));
                for (let r = 0; r < m; r++) {
                    const dr = DualNumber.from(out[r]);
                    value[r] = dr.val;
                    jacobian[r][0] = dr.deriv;
                }
            } else {
                const d = DualNumber.from(out);
                value = d.val;
                gradient = new Array(n).fill(0);
                gradient[0] = d.deriv;
            }
        } else if (isVectorOut) {
            for (let r = 0; r < out.length; r++) {
                jacobian[r][j] = DualNumber.from(out[r]).deriv;
            }
        } else {
            gradient[j] = DualNumber.from(out).deriv;
        }
    }

    return isVectorOut
        ? { value, jacobian, autodiffSupported: true }
        : { value, gradient, autodiffSupported: true };
}

// ---------------------------------------------------------------------------
// 3. Dynamics-Aware Optimizer Selection (Never Assumes Rapier Is Differentiable)
// ---------------------------------------------------------------------------

/**
 * Explicitly selects the appropriate inverse-physics optimizer strategy based on
 * physical dynamics characteristics. Never assumes Rapier or discontinuous contact
 * dynamics are differentiable.
 */
export function selectOptimizerForDynamics({
    hasDiscontinuousContact = false,
    smoothConstitutive = false,
    autodiffSupported = false,
    hasMultiFidelity = false,
    paramCount = 1,
    needUncertainty = false,
    multimodalLandscape = false,
} = {}) {
    const effectiveAutodiff = Boolean(autodiffSupported && smoothConstitutive && !hasDiscontinuousContact);

    if (needUncertainty) {
        const useEki = hasDiscontinuousContact || paramCount > 10;
        return {
            optimizer: useEki ? 'ensemble_kalman' : 'bayesian_mcmc',
            jacobianMode: effectiveAutodiff ? 'forward_ad' : (useEki ? 'derivative_free' : 'central_fd'),
            autodiffSupported: effectiveAutodiff,
            fallbackOptimizers: useEki ? ['bayesian_mcmc', 'cma_es'] : ['ensemble_kalman', 'bounded_lm'],
            rationale: useEki
                ? 'Derivative-free Ensemble Kalman Inversion selected for posterior uncertainty under discontinuous or higher-dimensional dynamics.'
                : 'Laplace-initialized Metropolis-Hastings MCMC selected for calibrated posterior sampling.',
        };
    }

    if (hasMultiFidelity) {
        const coarseMethod = (hasDiscontinuousContact || !smoothConstitutive || multimodalLandscape)
            ? (paramCount <= 4 && !multimodalLandscape ? 'nelder_mead' : 'cma_es')
            : 'bounded_lm';
        const fineMethod = (hasDiscontinuousContact || !smoothConstitutive) ? 'nelder_mead' : 'bounded_lm';
        return {
            optimizer: 'coarse_to_fine',
            coarseOptimizer: coarseMethod,
            fineOptimizer: fineMethod,
            jacobianMode: effectiveAutodiff ? 'forward_ad' : (fineMethod === 'bounded_lm' ? 'central_fd' : 'derivative_free'),
            autodiffSupported: effectiveAutodiff,
            fallbackOptimizers: ['cma_es', 'multi_start'],
            rationale: `Multi-fidelity coarse-to-fine pipeline (${coarseMethod} -> ${fineMethod}) selected without assuming black-box rigid-body differentiability.`,
        };
    }

    if (hasDiscontinuousContact || !smoothConstitutive) {
        if (multimodalLandscape && paramCount <= 6) {
            return {
                optimizer: 'cma_es',
                jacobianMode: 'derivative_free',
                autodiffSupported: false,
                fallbackOptimizers: ['multi_start', 'nelder_mead', 'ensemble_kalman'],
                rationale: 'Seeded CMA-ES selected for non-smooth, discontinuous contact or multimodal objective (Rapier/black-box contact is not differentiable).',
            };
        }
        const opt = paramCount <= 4 && !multimodalLandscape ? 'nelder_mead' : 'cma_es';
        return {
            optimizer: opt,
            jacobianMode: 'derivative_free',
            autodiffSupported: false,
            fallbackOptimizers: opt === 'nelder_mead' ? ['cma_es', 'multi_start'] : ['nelder_mead', 'ensemble_kalman'],
            rationale: `${opt} selected for discontinuous contact / non-smooth dynamics; autodiff explicitly disabled.`,
        };
    }

    if (multimodalLandscape) {
        return {
            optimizer: 'multi_start',
            localOptimizer: 'bounded_lm',
            jacobianMode: effectiveAutodiff ? 'forward_ad' : 'central_fd',
            autodiffSupported: effectiveAutodiff,
            fallbackOptimizers: ['cma_es', 'bounded_lm'],
            rationale: 'Latin-Hypercube multi-start with bounded Levenberg-Marquardt selected for smooth multimodal landscape.',
        };
    }

    return {
        optimizer: 'bounded_lm',
        jacobianMode: effectiveAutodiff ? 'forward_ad' : 'central_fd',
        autodiffSupported: effectiveAutodiff,
        fallbackOptimizers: ['multi_start', 'nelder_mead'],
        rationale: effectiveAutodiff
            ? 'Bounded Levenberg-Marquardt with exact forward-mode AD selected for smooth constitutive model.'
            : 'Bounded Levenberg-Marquardt with central finite-difference Jacobian selected for smooth black-box model.',
    };
}

// ---------------------------------------------------------------------------
// 4. Dense Linear Algebra & Jacobi Symmetric Eigendecomposition
// ---------------------------------------------------------------------------

/**
 * Dense Gaussian elimination with partial pivoting for A x = b (never mutates inputs).
 */
export function solveLinearSystem(matrixA, vectorB) {
    const n = vectorB.length;
    if (n === 0) return [];
    const A = new Array(n);
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        A[i] = Float64Array.from(matrixA[i]);
        b[i] = vectorB[i];
    }

    for (let col = 0; col < n; col++) {
        let pivotRow = col;
        let maxAbs = Math.abs(A[col][col]);
        for (let row = col + 1; row < n; row++) {
            const val = Math.abs(A[row][col]);
            if (val > maxAbs) {
                maxAbs = val;
                pivotRow = row;
            }
        }
        if (maxAbs < 1e-15 || !Number.isFinite(maxAbs)) {
            throw new Error(`Singular linear system at column ${col} (pivot=${maxAbs})`);
        }
        if (pivotRow !== col) {
            const tmpR = A[col]; A[col] = A[pivotRow]; A[pivotRow] = tmpR;
            const tmpB = b[col]; b[col] = b[pivotRow]; b[pivotRow] = tmpB;
        }
        const pivot = A[col][col];
        for (let row = col + 1; row < n; row++) {
            const factor = A[row][col] / pivot;
            if (factor === 0) continue;
            A[row][col] = 0;
            for (let k = col + 1; k < n; k++) {
                A[row][k] -= factor * A[col][k];
            }
            b[row] -= factor * b[col];
        }
    }

    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let sum = b[i];
        for (let j = i + 1; j < n; j++) sum -= A[i][j] * x[j];
        x[i] = sum / A[i][i];
    }
    return x;
}

/**
 * Classical cyclic Jacobi eigendecomposition for a real symmetric n x n matrix A.
 * Returns eigenvalues sorted descending and matching orthonormal eigenvectors (column vectors).
 */
export function symmetricEigen(matrixA, { maxSweeps = 100, tol = 1e-13 } = {}) {
    const n = matrixA.length;
    if (n === 0) return { eigenvalues: [], eigenvectors: [] };

    const A = Array.from({ length: n }, (_, i) => {
        const row = new Float64Array(n);
        for (let j = 0; j < n; j++) {
            row[j] = 0.5 * (matrixA[i][j] + matrixA[j][i]);
        }
        return row;
    });

    const V = Array.from({ length: n }, (_, i) => {
        const row = new Float64Array(n);
        row[i] = 1.0;
        return row;
    });

    for (let sweep = 0; sweep < maxSweeps; sweep++) {
        let maxOff = 0.0;
        for (let p = 0; p < n - 1; p++) {
            for (let q = p + 1; q < n; q++) {
                const apq = Math.abs(A[p][q]);
                if (apq > maxOff) maxOff = apq;
            }
        }
        if (maxOff <= tol) break;

        for (let p = 0; p < n - 1; p++) {
            for (let q = p + 1; q < n; q++) {
                const apq = A[p][q];
                if (Math.abs(apq) <= tol * 0.1) continue;
                const app = A[p][p];
                const aqq = A[q][q];
                const tau = (aqq - app) / (2.0 * apq);
                const t = tau >= 0
                    ? 1.0 / (tau + Math.sqrt(1.0 + tau * tau))
                    : -1.0 / (-tau + Math.sqrt(1.0 + tau * tau));
                const c = 1.0 / Math.sqrt(1.0 + t * t);
                const s = t * c;

                A[p][p] = app - t * apq;
                A[q][q] = aqq + t * apq;
                A[p][q] = 0.0;
                A[q][p] = 0.0;

                for (let k = 0; k < n; k++) {
                    if (k === p || k === q) continue;
                    const akp = A[k][p];
                    const akq = A[k][q];
                    A[k][p] = A[p][k] = c * akp - s * akq;
                    A[k][q] = A[q][k] = s * akp + c * akq;
                }
                for (let k = 0; k < n; k++) {
                    const vkp = V[k][p];
                    const vkq = V[k][q];
                    V[k][p] = c * vkp - s * vkq;
                    V[k][q] = s * vkp + c * vkq;
                }
            }
        }
    }

    const pairs = Array.from({ length: n }, (_, i) => ({
        val: A[i][i],
        vec: Array.from({ length: n }, (__, r) => V[r][i]),
    }));
    pairs.sort((a, b) => b.val - a.val);

    return {
        eigenvalues: pairs.map(p => p.val),
        eigenvectors: pairs.map(p => p.vec),
    };
}

/**
 * Regularized symmetric matrix inverse via eigendecomposition (returns exact inverse when invertible,
 * or ridge-regularized inverse if near-singular).
 */
function invertSymmetric(H, ridge = 1e-12) {
    const n = H.length;
    const { eigenvalues, eigenvectors } = symmetricEigen(H);
    const maxEig = eigenvalues.length ? Math.max(0, eigenvalues[0]) : 0;
    const minValid = Math.max(ridge, maxEig * 1e-14);
    let regularized = false;

    const inv = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let k = 0; k < n; k++) {
        let lam = eigenvalues[k];
        if (lam < minValid) {
            lam = minValid;
            regularized = true;
        }
        const invLam = 1.0 / lam;
        const v = eigenvectors[k];
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                inv[i][j] += invLam * v[i] * v[j];
            }
        }
    }
    return { inverse: inv, eigenvalues, eigenvectors, regularized };
}

/**
 * Cholesky decomposition L (A = L L^T) with automatic minimal diagonal jitter if needed.
 */
function choleskyFactor(A) {
    const n = A.length;
    let jitter = 0.0;
    for (let attempt = 0; attempt < 8; attempt++) {
        const L = Array.from({ length: n }, () => new Array(n).fill(0));
        let ok = true;
        for (let i = 0; i < n; i++) {
            for (let j = 0; j <= i; j++) {
                let sum = 0.5 * (A[i][j] + A[j][i]) + (i === j ? jitter : 0);
                for (let k = 0; k < j; k++) sum -= L[i][k] * L[j][k];
                if (i === j) {
                    if (!(sum > 0)) {
                        ok = false;
                        break;
                    }
                    L[i][j] = Math.sqrt(sum);
                } else {
                    L[i][j] = sum / L[j][j];
                }
            }
            if (!ok) break;
        }
        if (ok) return L;
        jitter = jitter === 0 ? 1e-10 : jitter * 10;
    }
    // Fallback via eigendecomposition sqrt
    const { eigenvalues, eigenvectors } = symmetricEigen(A);
    const out = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let k = 0; k < n; k++) {
        const s = Math.sqrt(Math.max(1e-12, eigenvalues[k]));
        const v = eigenvectors[k];
        for (let i = 0; i < n; i++) out[i][k] = v[i] * s;
    }
    return out;
}

// ---------------------------------------------------------------------------
// 5. Practical Identifiability & Fisher Information Analysis
// ---------------------------------------------------------------------------

/**
 * Analyze local / practical parameter identifiability from a residual Jacobian J (m x p):
 *   - Fisher Information Matrix F = J^T W J
 *   - Posterior precision H = F + Sigma_0^{-1}
 *   - Posterior covariance Sigma = H^{-1}
 *   - Eigenvalues / eigenvectors of F, condition number, correlation matrix
 *   - Degenerate / collinear direction detection & per-parameter identifiability status
 */
export function analyzeIdentifiability({
    jacobian,
    weights = null,
    priorPrecisions = null,
    paramIds = null,
    conditionThreshold = 1e6,
    weaklyIdentifiedThreshold = 1e-3,
} = {}) {
    if (!Array.isArray(jacobian) || jacobian.length === 0 || !Array.isArray(jacobian[0])) {
        throw new Error('analyzeIdentifiability requires a non-empty m x p Jacobian matrix');
    }
    const m = jacobian.length;
    const p = jacobian[0].length;
    const ids = paramIds ?? Array.from({ length: p }, (_, i) => `p${i}`);
    if (ids.length !== p) {
        throw new Error(`analyzeIdentifiability: paramIds length (${ids.length}) !== Jacobian columns (${p})`);
    }

    // 1. Fisher Information Matrix F = J^T W J
    const fisher = Array.from({ length: p }, () => new Array(p).fill(0));
    for (let r = 0; r < m; r++) {
        const w = weights ? Number(weights[r]) : 1.0;
        const row = jacobian[r];
        for (let i = 0; i < p; i++) {
            const ji = row[i];
            if (ji === 0) continue;
            const wji = w * ji;
            for (let j = i; j < p; j++) {
                fisher[i][j] += wji * row[j];
            }
        }
    }
    for (let i = 0; i < p; i++) {
        for (let j = 0; j < i; j++) {
            fisher[i][j] = fisher[j][i];
        }
    }

    // 2. Eigendecomposition of raw Fisher matrix F (uncontaminated by prior ridge)
    const { eigenvalues, eigenvectors } = symmetricEigen(fisher);
    const maxEig = eigenvalues.length ? Math.max(0, eigenvalues[0]) : 0;
    const minEig = eigenvalues.length ? eigenvalues[eigenvalues.length - 1] : 0;
    const epsZero = Math.max(1e-12, maxEig * 1e-14);
    const conditionNumber = maxEig <= epsZero
        ? Infinity
        : (minEig <= epsZero ? Infinity : maxEig / minEig);

    // 3. Detect degenerate / collinear directions in F
    const degCutoff = Math.max(1e-12, maxEig / conditionThreshold);
    const degenerateDirections = [];
    let numericalRank = 0;

    for (let k = 0; k < p; k++) {
        const eig = eigenvalues[k];
        const relEig = maxEig > 0 ? eig / maxEig : 0;
        if (eig <= degCutoff) {
            const vec = eigenvectors[k];
            const involvedParams = [];
            for (let i = 0; i < p; i++) {
                if (Math.abs(vec[i]) > 0.15) {
                    involvedParams.push({ id: ids[i], loading: vec[i] });
                }
            }
            degenerateDirections.push({
                index: k,
                eigenvalue: eig,
                relativeEigenvalue: relEig,
                eigenvector: vec,
                involvedParams,
            });
        } else {
            numericalRank++;
        }
    }

    // 4. Posterior precision H = F + Sigma_0^{-1} & covariance Sigma = H^{-1}
    const posteriorPrecision = fisher.map(r => [...r]);
    if (priorPrecisions) {
        if (Array.isArray(priorPrecisions[0])) {
            for (let i = 0; i < p; i++) {
                for (let j = 0; j < p; j++) {
                    posteriorPrecision[i][j] += priorPrecisions[i][j];
                }
            }
        } else {
            for (let i = 0; i < p; i++) {
                posteriorPrecision[i][i] += Math.max(0, Number(priorPrecisions[i]) || 0);
            }
        }
    }

    const invRes = invertSymmetric(posteriorPrecision, 1e-12);
    const covariance = invRes.inverse;
    const std = Array.from({ length: p }, (_, i) => Math.sqrt(Math.max(0, covariance[i][i])));

    // 5. Correlation matrix rho_{ij} = Sigma_{ij} / sqrt(Sigma_{ii} Sigma_{jj})
    const correlation = Array.from({ length: p }, (_, i) =>
        Array.from({ length: p }, (__, j) => {
            if (i === j) return 1.0;
            const denom = std[i] * std[j];
            if (denom <= 1e-18) return 0.0;
            return clamp(covariance[i][j] / denom, -1.0, 1.0);
        })
    );

    // Also compute scale-invariant normalized Fisher (correlation-like) to catch collinearity
    // across parameters with wildly different SI units!
    const diagF = Array.from({ length: p }, (_, i) => Math.max(0, fisher[i][i]));
    const normFisher = Array.from({ length: p }, (_, i) =>
        Array.from({ length: p }, (__, j) => {
            const d = Math.sqrt(diagF[i] * diagF[j]);
            return d > 1e-15 ? fisher[i][j] / d : 0.0;
        })
    );
    const normEig = symmetricEigen(normFisher);
    const normalizedConditionNumber = normEig.eigenvalues[0] > 1e-12
        ? (normEig.eigenvalues[p - 1] <= 1e-12 ? Infinity : normEig.eigenvalues[0] / normEig.eigenvalues[p - 1])
        : Infinity;

    // Include normalized-Fisher degenerate directions if scale difference hid collinearity in raw F
    const normDegCutoff = 1.0 / conditionThreshold;
    const normDegenerateMask = new Array(p).fill(false);
    for (let k = 0; k < p; k++) {
        if (normEig.eigenvalues[k] <= normDegCutoff) {
            const v = normEig.eigenvectors[k];
            for (let i = 0; i < p; i++) {
                if (Math.abs(v[i]) > 0.2) normDegenerateMask[i] = true;
            }
            if (degenerateDirections.length === 0) {
                const involvedParams = [];
                for (let i = 0; i < p; i++) {
                    if (Math.abs(v[i]) > 0.15) involvedParams.push({ id: ids[i], loading: v[i] });
                }
                degenerateDirections.push({
                    index: k,
                    eigenvalue: normEig.eigenvalues[k],
                    relativeEigenvalue: normEig.eigenvalues[k] / Math.max(1e-15, normEig.eigenvalues[0]),
                    eigenvector: v,
                    involvedParams,
                    scaleNormalized: true,
                });
            }
        }
    }

    // 6. Per-parameter identifiability classification
    const perParameter = {};
    const statusByParam = {};

    for (let i = 0; i < p; i++) {
        const id = ids[i];
        const fisherDiag = diagF[i];
        let maxAbsCorr = 0;
        for (let j = 0; j < p; j++) {
            if (i !== j) maxAbsCorr = Math.max(maxAbsCorr, Math.abs(correlation[i][j]));
        }

        const inRawDegenerate = degenerateDirections.some(
            d => !d.scaleNormalized && Math.abs(d.eigenvector[i]) > 0.2
        );
        const inDegenerate = inRawDegenerate || normDegenerateMask[i];

        // Effective minimum normalized eigenvalue weight for parameter i
        let weakestNormEig = 1.0;
        for (let k = 0; k < p; k++) {
            if (Math.abs(normEig.eigenvectors[k][i]) > 0.2) {
                weakestNormEig = Math.min(weakestNormEig, normEig.eigenvalues[k]);
            }
        }

        let status;
        if (fisherDiag <= 1e-12) {
            status = IDENTIFIABILITY_STATUS.UNIDENTIFIED;
        } else if (inDegenerate) {
            status = IDENTIFIABILITY_STATUS.DEGENERATE;
        } else if (weakestNormEig < weaklyIdentifiedThreshold || maxAbsCorr > 0.99) {
            status = IDENTIFIABILITY_STATUS.WEAKLY_IDENTIFIED;
        } else {
            status = IDENTIFIABILITY_STATUS.IDENTIFIED;
        }

        statusByParam[id] = status;
        perParameter[id] = {
            id,
            status,
            fisherDiagonal: fisherDiag,
            std: std[i],
            maxAbsCorrelation: maxAbsCorr,
            weakestNormalizedEigenvalue: weakestNormEig,
        };
    }

    return {
        paramIds: [...ids],
        fisherInformation: fisher,
        posteriorPrecision,
        covariance,
        std,
        correlation,
        eigenvalues,
        eigenvectors,
        normalizedEigenvalues: normEig.eigenvalues,
        conditionNumber,
        normalizedConditionNumber,
        numericalRank,
        isFullRank: numericalRank === p && degenerateDirections.length === 0,
        degenerateDirections,
        statusByParam,
        perParameter,
        regularizedInverse: invRes.regularized,
    };
}

// ---------------------------------------------------------------------------
// 6. InversePhysicsEngine
// ---------------------------------------------------------------------------

function normalizeBounds(bounds) {
    if (!Array.isArray(bounds) || bounds.length === 0) {
        throw new Error('bounds must be a non-empty array of [min, max] pairs');
    }
    const lower = new Array(bounds.length);
    const upper = new Array(bounds.length);
    for (let i = 0; i < bounds.length; i++) {
        const pair = bounds[i];
        if (!Array.isArray(pair) || pair.length !== 2 || !isFiniteNum(pair[0]) || !isFiniteNum(pair[1]) || pair[0] > pair[1]) {
            throw new Error(`Invalid bounds at index ${i}`);
        }
        lower[i] = pair[0];
        upper[i] = pair[1];
    }
    return { lower, upper };
}

function clampVec(vec, lower, upper) {
    const out = new Array(vec.length);
    for (let i = 0; i < vec.length; i++) {
        out[i] = clamp(vec[i], lower[i], upper[i]);
    }
    return out;
}

function toUnit(vec, lower, upper) {
    const out = new Array(vec.length);
    for (let i = 0; i < vec.length; i++) {
        const span = upper[i] - lower[i];
        out[i] = span > 0 ? clamp((vec[i] - lower[i]) / span, 0, 1) : 0.5;
    }
    return out;
}

function fromUnit(u, lower, upper) {
    const out = new Array(u.length);
    for (let i = 0; i < u.length; i++) {
        const span = upper[i] - lower[i];
        out[i] = span > 0 ? lower[i] + clamp(u[i], 0, 1) * span : lower[i];
    }
    return out;
}

function reflectUnit(v) {
    let x = v;
    while (x < 0 || x > 1) {
        if (x < 0) x = -x;
        if (x > 1) x = 2 - x;
    }
    return clamp(x, 0, 1);
}

function vecToMap(vec, paramIds) {
    const out = {};
    for (let i = 0; i < paramIds.length; i++) out[paramIds[i]] = vec[i];
    return out;
}

function quantileSorted(sorted, q) {
    if (sorted.length === 0) return NaN;
    const pos = clamp(q, 0, 1) * (sorted.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    const t = pos - lo;
    return sorted[lo] * (1 - t) + sorted[hi] * t;
}

export class InversePhysicsEngine {
    /**
     * @param {object} [options]
     * @param {PhysicalParameterRegistry|null} [options.registry]
     * @param {object|null} [options.snapshotAdapter] - Optional `{ snapshotOf, loadSnapshot, engine, createEngine? }`
     * @param {number} [options.seed=42]
     */
    constructor({ registry = null, snapshotAdapter = null, seed = 42 } = {}) {
        this.registry = registry;
        this.snapshotAdapter = snapshotAdapter;
        this.seed = seed;
    }

    /**
     * Verify authoritative simulation state integrity via canonical SHA-256 fingerprint comparison.
     */
    verifyStateIntegrity(stateOrSnapshotBefore, stateOrSnapshotAfter) {
        const hashBefore = sha256Hex(stateOrSnapshotBefore);
        const hashAfter = sha256Hex(stateOrSnapshotAfter);
        return {
            intact: hashBefore === hashAfter,
            hashBefore,
            hashAfter,
        };
    }

    /**
     * Throw if authoritative simulation state was mutated / contaminated during candidate evaluation.
     */
    assertStateIntegrity(stateOrSnapshotBefore, stateOrSnapshotAfter, label = 'authoritative simulation state') {
        const check = this.verifyStateIntegrity(stateOrSnapshotBefore, stateOrSnapshotAfter);
        if (!check.intact) {
            throw new Error(
                `State integrity violation on ${label}: hash before (${check.hashBefore.slice(0, 12)}) !== hash after (${check.hashAfter.slice(0, 12)})`
            );
        }
        return check;
    }

    /**
     * Run a candidate evaluation isolated via snapshot rollback (when snapshotAdapter is configured)
     * or pure rollout factory, guaranteeing zero contamination of authoritative state.
     */
    runIsolatedEvaluation(evalFn, candidate, snapshotAdapter = this.snapshotAdapter) {
        if (!snapshotAdapter) {
            return evalFn(candidate);
        }
        const { snapshotOf, loadSnapshot, engine, createEngine } = snapshotAdapter;
        const baselineSnap = snapshotOf(engine);
        const baselineHash = sha256Hex(baselineSnap);

        if (typeof createEngine === 'function') {
            // Fresh isolated engine loaded from baseline snapshot (matches sim-snapshot.js contract)
            const fresh = createEngine();
            loadSnapshot(fresh, baselineSnap);
            const result = evalFn(candidate, fresh);
            const afterHash = sha256Hex(snapshotOf(engine));
            if (afterHash !== baselineHash) {
                throw new Error('Authoritative engine state was contaminated during isolated rollout');
            }
            return result;
        }

        // In-place snapshot/restore adapter
        try {
            return evalFn(candidate, engine);
        } finally {
            loadSnapshot(engine, baselineSnap);
            const afterHash = sha256Hex(snapshotOf(engine));
            if (afterHash !== baselineHash) {
                throw new Error('Snapshot rollback failed to restore exact authoritative engine state');
            }
        }
    }

    /**
     * Batched deterministic candidate evaluation.
     */
    evaluateBatch(candidates, evalFn, { snapshotAdapter = this.snapshotAdapter } = {}) {
        if (!Array.isArray(candidates)) {
            throw new Error('evaluateBatch expects an array of candidates');
        }
        const results = new Array(candidates.length);
        let bestIndex = -1;
        let bestLoss = Infinity;

        for (let i = 0; i < candidates.length; i++) {
            const raw = this.runIsolatedEvaluation(evalFn, candidates[i], snapshotAdapter);
            const loss = typeof raw === 'number'
                ? raw
                : (raw && isFiniteNum(raw.totalLoss) ? raw.totalLoss : (raw && isFiniteNum(raw.loss) ? raw.loss : Infinity));
            results[i] = { candidate: candidates[i], loss, detail: raw };
            if (loss < bestLoss) {
                bestLoss = loss;
                bestIndex = i;
            }
        }

        return {
            results,
            bestIndex,
            best: bestIndex >= 0 ? results[bestIndex] : null,
            evaluationCount: candidates.length,
        };
    }

    _resolveProblemSetup({ paramIds = null, initial = null, bounds = null }) {
        let ids = paramIds;
        let bMat = bounds;
        let init = initial;

        if (this.registry) {
            ids = ids ?? this.registry.ids();
            bMat = bMat ?? this.registry.boundsMatrix(ids);
            init = init ?? this.registry.packVector(ids);
        }
        if (!bMat) throw new Error('bounds (or a configured registry) is required');
        const { lower, upper } = normalizeBounds(bMat);
        const dim = lower.length;
        ids = ids ?? Array.from({ length: dim }, (_, i) => `p${i}`);
        init = init ? clampVec(init, lower, upper) : lower.map((l, i) => 0.5 * (l + upper[i]));
        return { ids, lower, upper, init, dim };
    }

    _wrapScalarEval(objectiveFn, ids) {
        return vec => {
            const raw = this.runIsolatedEvaluation(
                v => objectiveFn(v, vecToMap(v, ids)),
                vec,
                this.snapshotAdapter
            );
            if (typeof raw === 'number') return { loss: raw, residualVector: null, raw };
            if (raw && typeof raw === 'object') {
                const loss = isFiniteNum(raw.totalLoss) ? raw.totalLoss
                    : (isFiniteNum(raw.loss) ? raw.loss
                        : (Array.isArray(raw.residualVector)
                            ? 0.5 * raw.residualVector.reduce((a, r) => a + r * r, 0)
                            : Infinity));
                return { loss, residualVector: raw.residualVector ?? null, raw };
            }
            return { loss: Infinity, residualVector: null, raw };
        };
    }

    /**
     * Dispatch to any supported optimizer method.
     */
    solve(config) {
        const method = config?.method ?? 'bounded_lm';
        switch (method) {
            case 'bounded_lm': return this.runBoundedLM(config);
            case 'nelder_mead': return this.runNelderMead(config);
            case 'cma_es': return this.runCmaEs(config);
            case 'coarse_to_fine': return this.runCoarseToFine(config);
            case 'multi_start': return this.runMultiStart(config);
            case 'bayesian_mcmc': return this.runBayesianMCMC(config);
            case 'ensemble_kalman': return this.runEnsembleKalman(config);
            default:
                throw new Error(`Unknown optimizer method "${method}"`);
        }
    }

    // -----------------------------------------------------------------------
    // Optimizer 1: Bounded Levenberg-Marquardt (`bounded_lm`)
    // -----------------------------------------------------------------------

    runBoundedLM({
        residualFn = null,
        objectiveFn = null,
        autodiffResidualFn = null,
        paramIds = null,
        initial = null,
        bounds = null,
        maxIterations = 80,
        gradTol = 1e-8,
        stepTol = 1e-8,
        lossTol = 1e-12,
        lambdaInit = 1e-2,
        fdStep = 1e-5,
    }) {
        const { ids, lower, upper, init, dim } = this._resolveProblemSetup({ paramIds, initial, bounds });
        const evalRes = vec => {
            if (residualFn) {
                const r = this.runIsolatedEvaluation(v => residualFn(v, vecToMap(v, ids)), vec, this.snapshotAdapter);
                let s = 0;
                for (let i = 0; i < r.length; i++) s += r[i] * r[i];
                return { r: Array.from(r), loss: 0.5 * s };
            }
            if (objectiveFn) {
                const out = this.runIsolatedEvaluation(v => objectiveFn(v, vecToMap(v, ids)), vec, this.snapshotAdapter);
                if (out && Array.isArray(out.residualVector)) {
                    let s = 0;
                    for (let i = 0; i < out.residualVector.length; i++) s += out.residualVector[i] * out.residualVector[i];
                    return { r: out.residualVector, loss: isFiniteNum(out.totalLoss) ? out.totalLoss : 0.5 * s };
                }
                const scalar = typeof out === 'number' ? out : out.totalLoss;
                return { r: [Math.sqrt(2 * Math.max(0, scalar))], loss: scalar };
            }
            if (autodiffResidualFn) {
                const ad = forwardAD(autodiffResidualFn, vec);
                const r = Array.isArray(ad.value) ? ad.value : [ad.value];
                let s = 0;
                for (let i = 0; i < r.length; i++) s += r[i] * r[i];
                return { r, loss: 0.5 * s };
            }
            throw new Error('bounded_lm requires residualFn, objectiveFn, or autodiffResidualFn');
        };

        let x = [...init];
        let evaluations = 0;
        const evalCounted = v => { evaluations++; return evalRes(v); };

        let cur = evalCounted(x);
        let lambda = lambdaInit;
        let converged = false;
        let lastJacobian = null;
        const history = [{ iteration: 0, loss: cur.loss }];

        const computeJacobian = (xVec, rCur) => {
            if (autodiffResidualFn) {
                evaluations++;
                const ad = forwardAD(autodiffResidualFn, xVec);
                if (Array.isArray(ad.jacobian)) return ad.jacobian;
                return [ad.gradient];
            }
            const m = rCur.length;
            const J = Array.from({ length: m }, () => new Array(dim).fill(0));
            for (let j = 0; j < dim; j++) {
                const span = upper[j] - lower[j];
                if (span <= 0) continue;
                const h = Math.min(0.25 * span, Math.max(1e-7, fdStep * Math.max(1.0, Math.abs(xVec[j]))));
                const canPlus = xVec[j] + h <= upper[j];
                const canMinus = xVec[j] - h >= lower[j];

                if (canPlus && canMinus) {
                    const xp = [...xVec]; xp[j] += h;
                    const xm = [...xVec]; xm[j] -= h;
                    const rp = evalCounted(xp).r;
                    const rm = evalCounted(xm).r;
                    const inv2h = 0.5 / h;
                    for (let i = 0; i < m; i++) J[i][j] = (rp[i] - rm[i]) * inv2h;
                } else if (canPlus) {
                    const xp = [...xVec]; xp[j] += h;
                    const rp = evalCounted(xp).r;
                    const invh = 1.0 / h;
                    for (let i = 0; i < m; i++) J[i][j] = (rp[i] - rCur[i]) * invh;
                } else if (canMinus) {
                    const xm = [...xVec]; xm[j] -= h;
                    const rm = evalCounted(xm).r;
                    const invh = 1.0 / h;
                    for (let i = 0; i < m; i++) J[i][j] = (rCur[i] - rm[i]) * invh;
                }
            }
            return J;
        };

        let iter = 0;
        for (; iter < maxIterations; iter++) {
            const J = computeJacobian(x, cur.r);
            lastJacobian = J;
            const m = cur.r.length;

            // Scale columns by parameter box span so wildly varying SI units remain well-conditioned
            const scales = lower.map((l, j) => {
                const sp = upper[j] - l;
                return sp > 1e-12 ? sp : 1.0;
            });

            // Build scaled JtJ and Jtr
            const JtJ = Array.from({ length: dim }, () => new Array(dim).fill(0));
            const Jtr = new Array(dim).fill(0);
            for (let r = 0; r < m; r++) {
                const row = J[r];
                const rv = cur.r[r];
                for (let i = 0; i < dim; i++) {
                    const ji = row[i] * scales[i];
                    Jtr[i] += ji * rv;
                    for (let j = i; j < dim; j++) {
                        JtJ[i][j] += ji * row[j] * scales[j];
                    }
                }
            }
            for (let i = 0; i < dim; i++) {
                for (let j = 0; j < i; j++) JtJ[i][j] = JtJ[j][i];
            }

            let gradNorm = 0;
            for (let i = 0; i < dim; i++) gradNorm = Math.max(gradNorm, Math.abs(Jtr[i]));
            if (gradNorm < gradTol || cur.loss < lossTol) {
                converged = true;
                break;
            }

            let accepted = false;
            for (let attempt = 0; attempt < 10; attempt++) {
                const A = JtJ.map((row, i) => row.map((v, j) => i === j ? v + lambda * Math.max(1.0, v) : v));
                const rhs = Jtr.map(v => -v);
                let stepScaled;
                try {
                    stepScaled = solveLinearSystem(A, rhs);
                } catch {
                    lambda = Math.min(1e10, lambda * 10);
                    continue;
                }

                const trial = new Array(dim);
                let maxRelStep = 0;
                for (let i = 0; i < dim; i++) {
                    const delta = stepScaled[i] * scales[i];
                    trial[i] = clamp(x[i] + delta, lower[i], upper[i]);
                    maxRelStep = Math.max(maxRelStep, Math.abs(trial[i] - x[i]) / scales[i]);
                }

                const trialRes = evalCounted(trial);
                if (trialRes.loss < cur.loss) {
                    const improvement = cur.loss - trialRes.loss;
                    x = trial;
                    cur = trialRes;
                    lambda = Math.max(1e-10, lambda * 0.3);
                    accepted = true;
                    history.push({ iteration: iter + 1, loss: cur.loss });
                    if (maxRelStep < stepTol || improvement < lossTol * (1 + cur.loss)) {
                        converged = true;
                    }
                    break;
                }
                lambda = Math.min(1e10, lambda * 5.0);
            }

            if (converged || !accepted) break;
        }

        // Compute final Jacobian at optimum for identifiability / Laplace analysis
        if (lastJacobian === null) {
            lastJacobian = computeJacobian(x, cur.r);
        }

        return {
            method: 'bounded_lm',
            autodiffSupported: Boolean(autodiffResidualFn),
            bestVector: x,
            bestParams: vecToMap(x, ids),
            bestLoss: cur.loss,
            residuals: cur.r,
            jacobian: lastJacobian,
            iterations: iter,
            evaluations,
            converged,
            history,
        };
    }

    // -----------------------------------------------------------------------
    // Optimizer 2: Bounded Nelder-Mead Simplex (`nelder_mead`)
    // -----------------------------------------------------------------------

    runNelderMead({
        objectiveFn,
        paramIds = null,
        initial = null,
        bounds = null,
        maxIterations = 300,
        stepFraction = 0.15,
        tol = 1e-8,
    }) {
        if (typeof objectiveFn !== 'function') {
            throw new Error('nelder_mead requires objectiveFn');
        }
        const { ids, lower, upper, init, dim } = this._resolveProblemSetup({ paramIds, initial, bounds });
        const evalFn = this._wrapScalarEval(objectiveFn, ids);
        let evaluations = 0;

        const evalUnit = u => {
            const uClamped = u.map(v => clamp(v, 0, 1));
            const phys = fromUnit(uClamped, lower, upper);
            evaluations++;
            const { loss } = evalFn(phys);
            return { u: uClamped, phys, loss };
        };

        const u0 = toUnit(init, lower, upper);
        const simplex = [evalUnit(u0)];
        for (let i = 0; i < dim; i++) {
            const ui = [...u0];
            const dir = ui[i] + stepFraction <= 1.0 ? stepFraction : -stepFraction;
            ui[i] = clamp(ui[i] + dir, 0, 1);
            if (Math.abs(ui[i] - u0[i]) < 1e-6) ui[i] = clamp(u0[i] === 0 ? 0.1 : 0.9, 0, 1);
            simplex.push(evalUnit(ui));
        }

        const alpha = 1.0;
        const gamma = 2.0;
        const rho = 0.5;
        const sigma = 0.5;
        let converged = false;
        let iter = 0;

        for (; iter < maxIterations; iter++) {
            simplex.sort((a, b) => a.loss - b.loss);
            const spread = simplex[dim].loss - simplex[0].loss;
            let maxCoordDist = 0;
            for (let k = 1; k <= dim; k++) {
                for (let j = 0; j < dim; j++) {
                    maxCoordDist = Math.max(maxCoordDist, Math.abs(simplex[k].u[j] - simplex[0].u[j]));
                }
            }
            if (spread < tol && maxCoordDist < tol) {
                converged = true;
                break;
            }

            // Centroid of best dim vertices
            const centroid = new Array(dim).fill(0);
            for (let k = 0; k < dim; k++) {
                for (let j = 0; j < dim; j++) centroid[j] += simplex[k].u[j];
            }
            for (let j = 0; j < dim; j++) centroid[j] /= dim;

            const worst = simplex[dim];
            // Reflection
            const ur = centroid.map((c, j) => clamp(c + alpha * (c - worst.u[j]), 0, 1));
            const xr = evalUnit(ur);

            if (xr.loss < simplex[0].loss) {
                // Expansion
                const ue = centroid.map((c, j) => clamp(c + gamma * (xr.u[j] - c), 0, 1));
                const xe = evalUnit(ue);
                simplex[dim] = xe.loss < xr.loss ? xe : xr;
            } else if (xr.loss < simplex[dim - 1].loss) {
                simplex[dim] = xr;
            } else {
                // Contraction (outside or inside)
                const outside = xr.loss < worst.loss;
                const ref = outside ? xr.u : worst.u;
                const uc = centroid.map((c, j) => clamp(c + rho * (ref[j] - c), 0, 1));
                const xc = evalUnit(uc);
                if (xc.loss < (outside ? xr.loss : worst.loss)) {
                    simplex[dim] = xc;
                } else {
                    // Shrink toward best
                    const bestU = simplex[0].u;
                    for (let k = 1; k <= dim; k++) {
                        const us = bestU.map((b, j) => clamp(b + sigma * (simplex[k].u[j] - b), 0, 1));
                        simplex[k] = evalUnit(us);
                    }
                }
            }
        }

        simplex.sort((a, b) => a.loss - b.loss);
        const best = simplex[0];

        return {
            method: 'nelder_mead',
            autodiffSupported: false,
            bestVector: best.phys,
            bestParams: vecToMap(best.phys, ids),
            bestLoss: best.loss,
            iterations: iter,
            evaluations,
            converged,
        };
    }

    // -----------------------------------------------------------------------
    // Optimizer 3: Seeded CMA-ES (`cma_es`)
    // -----------------------------------------------------------------------

    runCmaEs({
        objectiveFn,
        paramIds = null,
        initial = null,
        bounds = null,
        seed = this.seed,
        sigma0 = 0.25,
        populationSize = null,
        maxGenerations = 120,
        tol = 1e-8,
        diagonal = null,
    }) {
        if (typeof objectiveFn !== 'function') {
            throw new Error('cma_es requires objectiveFn');
        }
        const { ids, lower, upper, init, dim } = this._resolveProblemSetup({ paramIds, initial, bounds });
        const evalFn = this._wrapScalarEval(objectiveFn, ids);
        const rng = makeSeededRng(seed);
        const useDiagonal = diagonal !== null ? Boolean(diagonal) : dim > 20;

        const lambda = populationSize ?? Math.max(8, 4 + Math.floor(3 * Math.log(dim + 1)));
        const mu = Math.max(2, Math.floor(lambda / 2));

        // Recombination weights
        const rawW = Array.from({ length: mu }, (_, i) => Math.log(mu + 0.5) - Math.log(i + 1));
        const sumW = rawW.reduce((a, b) => a + b, 0);
        const weights = rawW.map(w => w / sumW);
        const muEff = 1.0 / weights.reduce((a, w) => a + w * w, 0);

        // Strategy parameters
        const cs = (muEff + 2) / (dim + muEff + 5);
        const ds = 1 + 2 * Math.max(0, Math.sqrt((muEff - 1) / (dim + 1)) - 1) + cs;
        const cc = (4 + muEff / dim) / (dim + 4 + 2 * muEff / dim);
        const c1 = 2 / ((dim + 1.3) * (dim + 1.3) + muEff);
        const cmu = Math.min(1 - c1, 2 * (muEff - 2 + 1 / muEff) / ((dim + 2) * (dim + 2) + muEff));
        const chiN = Math.sqrt(dim) * (1 - 1 / (4 * dim) + 1 / (21 * dim * dim));

        let mean = toUnit(init, lower, upper);
        let sigma = sigma0;
        const ps = new Array(dim).fill(0);
        const pc = new Array(dim).fill(0);
        let C = Array.from({ length: dim }, (_, i) => Array.from({ length: dim }, (__, j) => (i === j ? 1.0 : 0.0)));
        let diagC = new Array(dim).fill(1.0);

        let evaluations = 0;
        let bestPhys = [...init];
        let bestLoss = evalFn(bestPhys).loss;
        evaluations++;
        let converged = false;
        let gen = 0;

        for (; gen < maxGenerations; gen++) {
            let B = null;
            let D = null;
            if (!useDiagonal) {
                const eig = symmetricEigen(C);
                D = eig.eigenvalues.map(v => Math.sqrt(Math.max(1e-14, v)));
                B = eig.eigenvectors; // B[k] is k-th eigenvector
            } else {
                D = diagC.map(v => Math.sqrt(Math.max(1e-14, v)));
            }

            const pop = new Array(lambda);
            for (let k = 0; k < lambda; k++) {
                const z = Array.from({ length: dim }, () => rng.gaussian());
                const y = new Array(dim).fill(0);
                if (!useDiagonal) {
                    for (let c = 0; c < dim; c++) {
                        const dz = D[c] * z[c];
                        const vec = B[c];
                        for (let i = 0; i < dim; i++) y[i] += vec[i] * dz;
                    }
                } else {
                    for (let i = 0; i < dim; i++) y[i] = D[i] * z[i];
                }
                const u = mean.map((m, i) => reflectUnit(m + sigma * y[i]));
                const phys = fromUnit(u, lower, upper);
                const { loss } = evalFn(phys);
                evaluations++;
                if (loss < bestLoss) {
                    bestLoss = loss;
                    bestPhys = phys;
                }
                pop[k] = { u, y: u.map((ui, i) => (ui - mean[i]) / Math.max(1e-12, sigma)), phys, loss };
            }

            pop.sort((a, b) => a.loss - b.loss);

            // Recombine mean
            const prevMean = [...mean];
            mean = new Array(dim).fill(0);
            for (let k = 0; k < mu; k++) {
                for (let i = 0; i < dim; i++) mean[i] += weights[k] * pop[k].u[i];
            }
            const yw = mean.map((m, i) => (m - prevMean[i]) / Math.max(1e-12, sigma));

            // C^{-1/2} * yw
            const invSqrtCyw = new Array(dim).fill(0);
            if (!useDiagonal) {
                for (let c = 0; c < dim; c++) {
                    const vec = B[c];
                    let dot = 0;
                    for (let i = 0; i < dim; i++) dot += vec[i] * yw[i];
                    const coeff = dot / Math.max(1e-12, D[c]);
                    for (let i = 0; i < dim; i++) invSqrtCyw[i] += vec[i] * coeff;
                }
            } else {
                for (let i = 0; i < dim; i++) invSqrtCyw[i] = yw[i] / Math.max(1e-12, D[i]);
            }

            // Update evolution paths
            const csFactor = Math.sqrt(cs * (2 - cs) * muEff);
            let psNormSq = 0;
            for (let i = 0; i < dim; i++) {
                ps[i] = (1 - cs) * ps[i] + csFactor * invSqrtCyw[i];
                psNormSq += ps[i] * ps[i];
            }
            const psNorm = Math.sqrt(psNormSq);
            const hsig = psNorm / Math.sqrt(1 - Math.pow(1 - cs, 2 * (gen + 1))) < (1.4 + 2 / (dim + 1)) * chiN ? 1 : 0;

            const ccFactor = Math.sqrt(cc * (2 - cc) * muEff);
            for (let i = 0; i < dim; i++) {
                pc[i] = (1 - cc) * pc[i] + hsig * ccFactor * yw[i];
            }

            // Update covariance matrix
            const oldFactor = 1 - c1 - cmu + (1 - hsig) * c1 * cc * (2 - cc);
            if (!useDiagonal) {
                for (let i = 0; i < dim; i++) {
                    for (let j = i; j < dim; j++) {
                        let rankMu = 0;
                        for (let k = 0; k < mu; k++) {
                            rankMu += weights[k] * pop[k].y[i] * pop[k].y[j];
                        }
                        const val = oldFactor * C[i][j] + c1 * pc[i] * pc[j] + cmu * rankMu;
                        C[i][j] = C[j][i] = val;
                    }
                }
            } else {
                for (let i = 0; i < dim; i++) {
                    let rankMu = 0;
                    for (let k = 0; k < mu; k++) rankMu += weights[k] * pop[k].y[i] * pop[k].y[i];
                    diagC[i] = Math.max(1e-12, oldFactor * diagC[i] + c1 * pc[i] * pc[i] + cmu * rankMu);
                }
            }

            // Step-size adaptation
            sigma *= Math.exp((cs / ds) * (psNorm / chiN - 1));
            sigma = clamp(sigma, 1e-8, 0.8);

            const spread = pop[lambda - 1].loss - pop[0].loss;
            if (sigma < tol && spread < tol) {
                converged = true;
                break;
            }
        }

        return {
            method: 'cma_es',
            autodiffSupported: false,
            seed,
            bestVector: bestPhys,
            bestParams: vecToMap(bestPhys, ids),
            bestLoss,
            generations: gen,
            evaluations,
            converged,
        };
    }

    // -----------------------------------------------------------------------
    // Optimizer 4: Two-Tier Multi-Fidelity (`coarse_to_fine`)
    // -----------------------------------------------------------------------

    runCoarseToFine({
        coarseObjectiveFn,
        fineObjectiveFn,
        fineResidualFn = null,
        coarseMethod = 'cma_es',
        fineMethod = 'bounded_lm',
        coarseOptions = {},
        fineOptions = {},
        paramIds = null,
        initial = null,
        bounds = null,
        seed = this.seed,
    }) {
        if (typeof coarseObjectiveFn !== 'function') {
            throw new Error('coarse_to_fine requires coarseObjectiveFn');
        }
        if (typeof fineObjectiveFn !== 'function' && typeof fineResidualFn !== 'function') {
            throw new Error('coarse_to_fine requires fineObjectiveFn or fineResidualFn');
        }
        const setup = this._resolveProblemSetup({ paramIds, initial, bounds });
        const boundsPairs = setup.lower.map((l, i) => [l, setup.upper[i]]);

        const coarseResult = this.solve({
            method: coarseMethod,
            objectiveFn: coarseObjectiveFn,
            paramIds: setup.ids,
            initial: setup.init,
            bounds: boundsPairs,
            seed,
            ...coarseOptions,
        });

        const fineResult = this.solve({
            method: fineMethod,
            objectiveFn: fineObjectiveFn,
            residualFn: fineResidualFn,
            paramIds: setup.ids,
            initial: coarseResult.bestVector,
            bounds: boundsPairs,
            seed: seed + 1009,
            ...fineOptions,
        });

        return {
            method: 'coarse_to_fine',
            coarseMethod,
            fineMethod,
            bestVector: fineResult.bestVector,
            bestParams: fineResult.bestParams,
            bestLoss: fineResult.bestLoss,
            coarseResult,
            fineResult,
            evaluations: (coarseResult.evaluations ?? 0) + (fineResult.evaluations ?? 0),
            stageSummary: {
                coarseLoss: coarseResult.bestLoss,
                coarseEvaluations: coarseResult.evaluations ?? 0,
                fineLoss: fineResult.bestLoss,
                fineEvaluations: fineResult.evaluations ?? 0,
            },
        };
    }

    // -----------------------------------------------------------------------
    // Optimizer 5: Seeded Latin-Hypercube Multi-Start (`multi_start`)
    // -----------------------------------------------------------------------

    runMultiStart({
        objectiveFn = null,
        residualFn = null,
        localMethod = null,
        localOptions = {},
        paramIds = null,
        bounds = null,
        numStarts = 8,
        seed = this.seed,
        modeMergeTol = 0.05,
    }) {
        const setup = this._resolveProblemSetup({ paramIds, bounds });
        const boundsPairs = setup.lower.map((l, i) => [l, setup.upper[i]]);
        const rng = makeSeededRng(seed);
        const dim = setup.dim;
        const n = Math.max(2, Math.floor(numStarts));
        const method = localMethod ?? (residualFn ? 'bounded_lm' : 'nelder_mead');

        // Stratified Latin-Hypercube Sampling in [0, 1]^dim
        const perms = Array.from({ length: dim }, () => {
            const arr = Array.from({ length: n }, (_, i) => i);
            for (let i = n - 1; i > 0; i--) {
                const j = Math.floor(rng() * (i + 1));
                const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
            }
            return arr;
        });

        const starts = [];
        let totalEvaluations = 0;

        for (let s = 0; s < n; s++) {
            const u = Array.from({ length: dim }, (_, d) => (perms[d][s] + rng()) / n);
            const initVec = fromUnit(u, setup.lower, setup.upper);
            const res = this.solve({
                method,
                objectiveFn,
                residualFn,
                paramIds: setup.ids,
                initial: initVec,
                bounds: boundsPairs,
                seed: seed + s * 31,
                ...localOptions,
            });
            totalEvaluations += res.evaluations ?? 0;
            starts.push({
                startIndex: s,
                initialVector: initVec,
                bestVector: res.bestVector,
                bestParams: res.bestParams,
                bestLoss: res.bestLoss,
                evaluations: res.evaluations ?? 0,
                converged: Boolean(res.converged),
            });
        }

        starts.sort((a, b) => a.bestLoss - b.bestLoss);

        // Cluster distinct local modes in normalized box coordinates
        const modes = [];
        for (const st of starts) {
            const u = toUnit(st.bestVector, setup.lower, setup.upper);
            let matched = null;
            for (const mode of modes) {
                let d2 = 0;
                for (let j = 0; j < dim; j++) {
                    const diff = u[j] - mode._u[j];
                    d2 += diff * diff;
                }
                if (Math.sqrt(d2 / dim) <= modeMergeTol) {
                    matched = mode;
                    break;
                }
            }
            if (matched) {
                matched.count++;
                matched.memberIndices.push(st.startIndex);
            } else {
                modes.push({
                    bestVector: st.bestVector,
                    bestParams: st.bestParams,
                    bestLoss: st.bestLoss,
                    count: 1,
                    memberIndices: [st.startIndex],
                    _u: u,
                });
            }
        }
        const cleanModes = modes.map(({ _u, ...m }) => m);
        const best = starts[0];

        return {
            method: 'multi_start',
            localMethod: method,
            seed,
            bestVector: best.bestVector,
            bestParams: best.bestParams,
            bestLoss: best.bestLoss,
            modes: cleanModes,
            starts,
            evaluations: totalEvaluations,
        };
    }

    // -----------------------------------------------------------------------
    // Optimizer 6: Laplace-Initialized Random-Walk Metropolis-Hastings (`bayesian_mcmc`)
    // -----------------------------------------------------------------------

    runBayesianMCMC({
        logPosteriorFn = null,
        objectiveFn = null,
        residualFn = null,
        paramIds = null,
        initial = null,
        mapVector = null,
        bounds = null,
        priorPrecisions = null,
        numSamples = 600,
        burnIn = 200,
        thin = 1,
        proposalScale = 1.0,
        seed = this.seed,
    }) {
        const setup = this._resolveProblemSetup({ paramIds, initial, bounds });
        const { ids, lower, upper, dim } = setup;
        const boundsPairs = lower.map((l, i) => [l, upper[i]]);
        const rng = makeSeededRng(seed);
        let evaluations = 0;

        // Log-posterior = -negativeLogPosterior
        const evalLogPost = vec => {
            for (let i = 0; i < dim; i++) {
                if (vec[i] < lower[i] || vec[i] > upper[i]) return -Infinity;
            }
            evaluations++;
            const thetaMap = vecToMap(vec, ids);
            if (logPosteriorFn) {
                return Number(this.runIsolatedEvaluation(v => logPosteriorFn(v, thetaMap), vec, this.snapshotAdapter));
            }
            let negLogPost = 0;
            if (residualFn) {
                const r = this.runIsolatedEvaluation(v => residualFn(v, thetaMap), vec, this.snapshotAdapter);
                let s = 0;
                for (let i = 0; i < r.length; i++) s += r[i] * r[i];
                negLogPost = 0.5 * s;
                if (this.registry) {
                    negLogPost += this.registry.priorLogPenalty(thetaMap, ids);
                }
            } else if (objectiveFn) {
                const raw = this.runIsolatedEvaluation(v => objectiveFn(v, thetaMap), vec, this.snapshotAdapter);
                negLogPost = typeof raw === 'number' ? raw : raw.totalLoss;
            } else {
                throw new Error('bayesian_mcmc requires logPosteriorFn, objectiveFn, or residualFn');
            }
            return -negLogPost;
        };

        // 1. Locate MAP estimate for Laplace covariance initialization
        let xMap = mapVector ? clampVec(mapVector, lower, upper) : null;
        let mapJacobian = null;
        if (!xMap) {
            if (residualFn) {
                const lm = this.runBoundedLM({
                    residualFn,
                    paramIds: ids,
                    initial: setup.init,
                    bounds: boundsPairs,
                    maxIterations: 60,
                });
                xMap = lm.bestVector;
                mapJacobian = lm.jacobian;
                evaluations += lm.evaluations;
            } else {
                const negFn = v => -evalLogPost(v);
                const nm = this.runNelderMead({
                    objectiveFn: negFn,
                    paramIds: ids,
                    initial: setup.init,
                    bounds: boundsPairs,
                    maxIterations: 200,
                });
                xMap = nm.bestVector;
            }
        }

        // 2. Laplace covariance Sigma_L = H^{-1}
        let laplaceCovariance;
        const priorPrec = priorPrecisions ?? (this.registry ? this.registry.priorPrecisions(ids, vecToMap(xMap, ids)) : new Array(dim).fill(0));

        if (mapJacobian) {
            const idRep = analyzeIdentifiability({
                jacobian: mapJacobian,
                priorPrecisions: priorPrec,
                paramIds: ids,
            });
            laplaceCovariance = idRep.covariance;
        } else {
            // Finite-difference Hessian of -logPosterior at xMap
            const H = Array.from({ length: dim }, () => new Array(dim).fill(0));
            const lp0 = evalLogPost(xMap);
            const hVec = lower.map((l, i) => Math.max(1e-5, 1e-3 * (upper[i] - l)));
            for (let i = 0; i < dim; i++) {
                const h = hVec[i];
                const xp = [...xMap]; xp[i] = clamp(xMap[i] + h, lower[i], upper[i]);
                const xm = [...xMap]; xm[i] = clamp(xMap[i] - h, lower[i], upper[i]);
                const dxp = xp[i] - xMap[i];
                const dxm = xMap[i] - xm[i];
                if (dxp > 0 && dxm > 0) {
                    const lpp = evalLogPost(xp);
                    const lpm = evalLogPost(xm);
                    const d2 = (2.0 * (dxm * lpp + dxp * lpm - (dxp + dxm) * lp0)) / (dxp * dxm * (dxp + dxm));
                    H[i][i] = Math.max(1e-6, -d2 + (priorPrec[i] || 0));
                } else {
                    const span = Math.max(1e-6, upper[i] - lower[i]);
                    H[i][i] = 100.0 / (span * span);
                }
            }
            laplaceCovariance = invertSymmetric(H, 1e-8).inverse;
        }

        // Clamp proposal covariance to reasonable box-scale envelope
        const scaledCov = laplaceCovariance.map((row, i) =>
            row.map((v, j) => {
                const maxVarI = Math.pow(0.25 * Math.max(1e-6, upper[i] - lower[i]), 2);
                const maxVarJ = Math.pow(0.25 * Math.max(1e-6, upper[j] - lower[j]), 2);
                const scale = Math.pow((2.38 / Math.sqrt(Math.max(1, dim))) * proposalScale, 2);
                const cap = Math.sqrt(maxVarI * maxVarJ);
                return clamp(v * scale, -cap, cap);
            })
        );
        const L = choleskyFactor(scaledCov);

        // 3. Random-Walk Metropolis-Hastings sampling
        let current = [...xMap];
        let currentLogP = evalLogPost(current);
        const totalSteps = burnIn + numSamples * thin;
        const samples = [];
        let accepted = 0;
        let bestVec = [...current];
        let bestLogP = currentLogP;

        for (let step = 0; step < totalSteps; step++) {
            const z = Array.from({ length: dim }, () => rng.gaussian());
            const proposal = new Array(dim);
            let inBounds = true;
            for (let i = 0; i < dim; i++) {
                let delta = 0;
                for (let j = 0; j <= i; j++) delta += L[i][j] * z[j];
                const v = current[i] + delta;
                if (v < lower[i] || v > upper[i]) {
                    inBounds = false;
                    break;
                }
                proposal[i] = v;
            }

            if (inBounds) {
                const propLogP = evalLogPost(proposal);
                const logAlpha = propLogP - currentLogP;
                if (Number.isFinite(propLogP) && (logAlpha >= 0 || Math.log(Math.max(1e-300, rng())) < logAlpha)) {
                    current = proposal;
                    currentLogP = propLogP;
                    accepted++;
                    if (currentLogP > bestLogP) {
                        bestLogP = currentLogP;
                        bestVec = [...current];
                    }
                }
            }

            if (step >= burnIn && (step - burnIn) % thin === 0) {
                samples.push([...current]);
            }
        }

        // 4. Posterior summary statistics
        const nS = samples.length;
        const mean = new Array(dim).fill(0);
        for (let s = 0; s < nS; s++) {
            for (let i = 0; i < dim; i++) mean[i] += samples[s][i];
        }
        for (let i = 0; i < dim; i++) mean[i] /= Math.max(1, nS);

        const covariance = Array.from({ length: dim }, () => new Array(dim).fill(0));
        for (let s = 0; s < nS; s++) {
            for (let i = 0; i < dim; i++) {
                const di = samples[s][i] - mean[i];
                for (let j = i; j < dim; j++) {
                    covariance[i][j] += di * (samples[s][j] - mean[j]);
                }
            }
        }
        const denom = Math.max(1, nS - 1);
        for (let i = 0; i < dim; i++) {
            for (let j = i; j < dim; j++) {
                covariance[i][j] /= denom;
                covariance[j][i] = covariance[i][j];
            }
        }
        const std = Array.from({ length: dim }, (_, i) => Math.sqrt(Math.max(0, covariance[i][i])));

        const credibleIntervals95 = {};
        for (let i = 0; i < dim; i++) {
            const col = samples.map(s => s[i]).sort((a, b) => a - b);
            credibleIntervals95[ids[i]] = [quantileSorted(col, 0.025), quantileSorted(col, 0.975)];
        }

        return {
            method: 'bayesian_mcmc',
            seed,
            paramIds: [...ids],
            mapVector: xMap,
            bestVector: bestVec,
            bestParams: vecToMap(bestVec, ids),
            bestLoss: -bestLogP,
            mean,
            meanParams: vecToMap(mean, ids),
            std,
            stdParams: vecToMap(std, ids),
            covariance,
            laplaceCovariance,
            credibleIntervals95,
            samples,
            acceptanceRate: accepted / Math.max(1, totalSteps),
            evaluations,
        };
    }

    // -----------------------------------------------------------------------
    // Optimizer 7: Ensemble Kalman Inversion (`ensemble_kalman`)
    // -----------------------------------------------------------------------

    runEnsembleKalman({
        residualFn = null,
        forwardFn = null,
        obsVector = null,
        obsSigma = 1.0,
        paramIds = null,
        initial = null,
        bounds = null,
        ensembleSize = null,
        maxIterations = 25,
        initSpread = 0.25,
        inflationAlpha = null,
        perturbObservations = true,
        seed = this.seed,
    }) {
        if (typeof residualFn !== 'function' && typeof forwardFn !== 'function') {
            throw new Error('ensemble_kalman requires residualFn or forwardFn (+ obsVector)');
        }
        const setup = this._resolveProblemSetup({ paramIds, initial, bounds });
        const { ids, lower, upper, init, dim } = setup;
        const rng = makeSeededRng(seed);
        const J = ensembleSize ?? Math.max(24, 6 * dim + 10);

        const evalNormResidual = vec => {
            const thetaMap = vecToMap(vec, ids);
            if (residualFn) {
                return Array.from(residualFn(vec, thetaMap));
            }
            const pred = Array.from(forwardFn(vec, thetaMap));
            const m = Math.min(pred.length, obsVector.length);
            const r = new Array(m);
            for (let i = 0; i < m; i++) {
                const sig = Array.isArray(obsSigma) ? obsSigma[i] : obsSigma;
                r[i] = (pred[i] - obsVector[i]) / Math.max(1e-12, sig);
            }
            return r;
        };

        // Initialize ensemble around `init` in bounded domain
        const uInit = toUnit(init, lower, upper);
        let ensemble = Array.from({ length: J }, (_, j) => {
            if (j === 0) return [...init];
            const u = uInit.map(ui => clamp(ui + initSpread * rng.gaussian(), 0, 1));
            return fromUnit(u, lower, upper);
        });

        let evaluations = 0;
        let bestVector = [...init];
        let bestLoss = Infinity;
        const alpha = inflationAlpha ?? Math.max(1.0, maxIterations * 0.25);

        for (let iter = 0; iter < maxIterations; iter++) {
            const batch = this.evaluateBatch(ensemble, vec => {
                const r = evalNormResidual(vec);
                let s = 0;
                for (let i = 0; i < r.length; i++) s += r[i] * r[i];
                return { totalLoss: 0.5 * s, r };
            });
            evaluations += batch.evaluationCount;

            if (batch.best && batch.best.loss < bestLoss) {
                bestLoss = batch.best.loss;
                bestVector = [...batch.best.candidate];
            }

            const G = batch.results.map(res => res.detail.r);
            const m = G[0].length;

            // Ensemble means
            const meanTheta = new Array(dim).fill(0);
            const meanG = new Array(m).fill(0);
            for (let j = 0; j < J; j++) {
                for (let i = 0; i < dim; i++) meanTheta[i] += ensemble[j][i];
                for (let k = 0; k < m; k++) meanG[k] += G[j][k];
            }
            for (let i = 0; i < dim; i++) meanTheta[i] /= J;
            for (let k = 0; k < m; k++) meanG[k] /= J;

            // Centered anomaly matrices: A_theta (dim x J), A_g (m x J)
            const aTheta = Array.from({ length: dim }, (_, i) =>
                Array.from({ length: J }, (__, j) => ensemble[j][i] - meanTheta[i])
            );
            const aG = Array.from({ length: m }, (_, k) =>
                Array.from({ length: J }, (__, j) => G[j][k] - meanG[k])
            );

            // Exact Woodbury dual formulation in J x J ensemble space:
            // deltaTheta_j = A_theta * (A_g^T A_g + (J - 1) * alpha * I_J)^{-1} * A_g^T * e_j
            // where target residual is 0 so innovation e_j = eps_j - G_j
            const reg = (J - 1) * alpha;
            const gram = Array.from({ length: J }, () => new Array(J).fill(0));
            for (let a = 0; a < J; a++) {
                for (let b = a; b < J; b++) {
                    let s = 0;
                    for (let k = 0; k < m; k++) s += aG[k][a] * aG[k][b];
                    gram[a][b] = gram[b][a] = s + (a === b ? reg : 0);
                }
            }

            // Generate zero-mean perturbed observation noise per ensemble member
            const eps = Array.from({ length: J }, () =>
                perturbObservations
                    ? Array.from({ length: m }, () => Math.sqrt(alpha) * rng.gaussian())
                    : new Array(m).fill(0)
            );
            if (perturbObservations) {
                for (let k = 0; k < m; k++) {
                    let muEps = 0;
                    for (let j = 0; j < J; j++) muEps += eps[j][k];
                    muEps /= J;
                    for (let j = 0; j < J; j++) eps[j][k] -= muEps;
                }
            }

            const nextEnsemble = new Array(J);
            for (let j = 0; j < J; j++) {
                // rhs = A_g^T * (eps_j - G_j)
                const rhs = new Array(J).fill(0);
                for (let a = 0; a < J; a++) {
                    let s = 0;
                    for (let k = 0; k < m; k++) s += aG[k][a] * (eps[j][k] - G[j][k]);
                    rhs[a] = s;
                }
                const w = solveLinearSystem(gram, rhs);
                const updated = new Array(dim);
                for (let i = 0; i < dim; i++) {
                    let delta = 0;
                    for (let a = 0; a < J; a++) delta += aTheta[i][a] * w[a];
                    updated[i] = clamp(ensemble[j][i] + delta, lower[i], upper[i]);
                }
                nextEnsemble[j] = updated;
            }
            ensemble = nextEnsemble;
        }

        // Final ensemble statistics & evaluation of ensemble mean
        const ensembleMean = new Array(dim).fill(0);
        for (let j = 0; j < J; j++) {
            for (let i = 0; i < dim; i++) ensembleMean[i] += ensemble[j][i];
        }
        for (let i = 0; i < dim; i++) ensembleMean[i] /= J;

        const meanRes = evalNormResidual(ensembleMean);
        evaluations++;
        let meanLoss = 0;
        for (let i = 0; i < meanRes.length; i++) meanLoss += 0.5 * meanRes[i] * meanRes[i];
        if (meanLoss < bestLoss) {
            bestLoss = meanLoss;
            bestVector = [...ensembleMean];
        }

        const ensembleCovariance = Array.from({ length: dim }, () => new Array(dim).fill(0));
        for (let j = 0; j < J; j++) {
            for (let i = 0; i < dim; i++) {
                const di = ensemble[j][i] - ensembleMean[i];
                for (let k = i; k < dim; k++) {
                    ensembleCovariance[i][k] += di * (ensemble[j][k] - ensembleMean[k]);
                }
            }
        }
        for (let i = 0; i < dim; i++) {
            for (let k = i; k < dim; k++) {
                ensembleCovariance[i][k] /= Math.max(1, J - 1);
                ensembleCovariance[k][i] = ensembleCovariance[i][k];
            }
        }
        const ensembleStd = Array.from({ length: dim }, (_, i) => Math.sqrt(Math.max(0, ensembleCovariance[i][i])));

        return {
            method: 'ensemble_kalman',
            autodiffSupported: false,
            seed,
            paramIds: [...ids],
            bestVector,
            bestParams: vecToMap(bestVector, ids),
            bestLoss,
            ensembleMean,
            ensembleMeanParams: vecToMap(ensembleMean, ids),
            ensembleStd,
            ensembleCovariance,
            ensemble,
            iterations: maxIterations,
            evaluations,
        };
    }
}

// ---------------------------------------------------------------------------
// 7. IndependentEvaluator (Zero Self-Referential Leakage)
// ---------------------------------------------------------------------------

function fingerprintCase(caseSpec) {
    // Canonical SHA-256 over the full physical scenario definition (excitations, initial conditions,
    // contact locations, and observation trajectories)
    return sha256Hex({
        excitation: caseSpec.excitation ?? null,
        initialConditions: caseSpec.initialConditions ?? null,
        contactLocations: caseSpec.contactLocations ?? null,
        observations: caseSpec.observations ?? null,
        trajectory: caseSpec.trajectory ?? null,
    });
}

export class IndependentEvaluator {
    constructor({ trainingCases = [], registry = null } = {}) {
        this.registry = registry;
        this._trainingFingerprints = new Map();
        for (const tc of trainingCases) {
            this.registerTrainingCase(tc);
        }
    }

    registerTrainingCase(caseSpec) {
        if (!caseSpec || typeof caseSpec !== 'object') {
            throw new Error('registerTrainingCase expects a case specification object');
        }
        const fp = caseSpec.fingerprint ?? fingerprintCase(caseSpec);
        const id = caseSpec.id ?? `train_${this._trainingFingerprints.size}`;
        this._trainingFingerprints.set(fp, id);
        return fp;
    }

    get trainingFingerprints() {
        return new Set(this._trainingFingerprints.keys());
    }

    /**
     * Evaluate estimated parameters strictly on unseen validation cases.
     *
     * REFUSES self-referential evaluation (throws Error) if ANY validation case shares
     * a SHA-256 fingerprint with ANY registered training trajectory/excitation.
     *
     * Separately reports:
     *   - parameterRecoveryError (ONLY when synthetic groundTruthParams supplied, tagged 'synthetic_recovery')
     *   - heldOutPredictiveError (across unseen validation cases)
     *   - identifiabilityReport
     *   - negativeResults & failureFlags
     */
    evaluate({
        estimatedParams,
        validationCases,
        forwardModel,
        objectiveFactory,
        groundTruthParams = null,
        posteriorStd = null,
        identifiabilityReport = null,
        predictiveErrorThreshold = null,
        recoveryRelErrorThreshold = null,
    }) {
        if (!estimatedParams || typeof estimatedParams !== 'object') {
            throw new Error('IndependentEvaluator.evaluate requires estimatedParams');
        }
        if (!Array.isArray(validationCases) || validationCases.length === 0) {
            throw new Error('IndependentEvaluator.evaluate requires a non-empty validationCases array');
        }
        if (typeof forwardModel !== 'function' || typeof objectiveFactory !== 'function') {
            throw new Error('IndependentEvaluator.evaluate requires forwardModel and objectiveFactory functions');
        }

        // 1. Strict anti-leakage guard via SHA-256 fingerprinting
        const validationFingerprints = [];
        for (let i = 0; i < validationCases.length; i++) {
            const vc = validationCases[i];
            const vcId = vc.id ?? `val_${i}`;
            const fp = vc.fingerprint ?? fingerprintCase(vc);
            if (this._trainingFingerprints.has(fp)) {
                const matchedTrainId = this._trainingFingerprints.get(fp);
                throw new Error(
                    `Self-referential evaluation refused: validation case "${vcId}" matches training case "${matchedTrainId}" (SHA-256: ${fp})`
                );
            }
            validationFingerprints.push({ id: vcId, fingerprint: fp });
        }

        const negativeResults = [];
        const failureFlags = [];

        // 2. Parameter recovery error (ONLY for synthetic ground-truth benchmarks)
        let parameterRecoveryError = null;
        const evaluationKind = groundTruthParams ? 'synthetic_recovery' : 'held_out_predictive';

        if (groundTruthParams && typeof groundTruthParams === 'object') {
            const perParameter = {};
            let sqAbs = 0;
            let sqRel = 0;
            let maxRel = 0;
            let count = 0;
            let coveredCount = 0;
            let covChecked = 0;

            for (const [k, truth] of Object.entries(groundTruthParams)) {
                if (!isFiniteNum(truth) || !isFiniteNum(estimatedParams[k])) continue;
                const est = estimatedParams[k];
                const absErr = Math.abs(est - truth);
                const relErr = absErr / Math.max(1e-12, Math.abs(truth));
                sqAbs += absErr * absErr;
                sqRel += relErr * relErr;
                if (relErr > maxRel) maxRel = relErr;
                count++;

                let within2Sigma = null;
                if (posteriorStd && isFiniteNum(posteriorStd[k])) {
                    within2Sigma = absErr <= 2.0 * posteriorStd[k];
                    covChecked++;
                    if (within2Sigma) coveredCount++;
                    if (!within2Sigma) {
                        negativeResults.push({
                            kind: 'posterior_miscalibration',
                            parameter: k,
                            message: `Ground truth for "${k}" (${truth}) lies outside estimated +/-2 sigma (${est} +/- ${2 * posteriorStd[k]}).`,
                        });
                    }
                }

                perParameter[k] = { truth, estimated: est, absError: absErr, relError: relErr, within2Sigma };
            }

            const rmse = count > 0 ? Math.sqrt(sqAbs / count) : 0;
            const relRmse = count > 0 ? Math.sqrt(sqRel / count) : 0;
            parameterRecoveryError = {
                evaluationKind: 'synthetic_recovery',
                rmse,
                relativeRmse: relRmse,
                maxRelativeError: maxRel,
                coverage2Sigma: covChecked > 0 ? coveredCount / covChecked : null,
                perParameter,
            };

            if (recoveryRelErrorThreshold !== null && maxRel > recoveryRelErrorThreshold) {
                failureFlags.push('parameter_recovery_threshold_exceeded');
                negativeResults.push({
                    kind: 'poor_parameter_recovery',
                    maxRelativeError: maxRel,
                    threshold: recoveryRelErrorThreshold,
                    message: `Max relative parameter recovery error (${maxRel.toExponential(3)}) exceeded threshold (${recoveryRelErrorThreshold}).`,
                });
            }
        }

        // 3. Held-out predictive error across unseen excitations / ICs / contact locations
        const perCase = [];
        let lossSum = 0;
        let maxLoss = 0;
        let nonFiniteCount = 0;

        for (let i = 0; i < validationCases.length; i++) {
            const vc = validationCases[i];
            const vcId = vc.id ?? `val_${i}`;
            const simOut = forwardModel(estimatedParams, vc);
            const obj = objectiveFactory(vc);
            const res = typeof obj === 'function' ? obj(simOut, estimatedParams) : obj.evaluate(simOut, estimatedParams);
            const loss = isFiniteNum(res.totalLoss) ? res.totalLoss : (isFiniteNum(res.weightedLoss) ? res.weightedLoss : NaN);

            if (!Number.isFinite(loss)) {
                nonFiniteCount++;
                failureFlags.push(`non_finite_validation_rollout:${vcId}`);
                negativeResults.push({
                    kind: 'divergent_validation_rollout',
                    caseId: vcId,
                    message: `Validation case "${vcId}" produced non-finite predictive loss.`,
                });
            } else {
                lossSum += loss;
                if (loss > maxLoss) maxLoss = loss;
            }

            perCase.push({
                id: vcId,
                fingerprint: validationFingerprints[i].fingerprint,
                loss,
                dataLoss: res.dataLoss ?? loss,
                byModality: res.byModality ?? null,
                breakdown: res.breakdown ?? null,
            });
        }

        const validCount = validationCases.length - nonFiniteCount;
        const meanLoss = validCount > 0 ? lossSum / validCount : Infinity;

        if (predictiveErrorThreshold !== null && meanLoss > predictiveErrorThreshold) {
            failureFlags.push('held_out_predictive_threshold_exceeded');
            negativeResults.push({
                kind: 'high_held_out_predictive_error',
                meanLoss,
                maxLoss,
                threshold: predictiveErrorThreshold,
                message: `Held-out mean predictive loss (${meanLoss.toExponential(3)}) exceeded threshold (${predictiveErrorThreshold}).`,
            });
        }

        // 4. Surface identifiability negative results explicitly
        if (identifiabilityReport) {
            if (!identifiabilityReport.isFullRank || (identifiabilityReport.degenerateDirections?.length ?? 0) > 0) {
                failureFlags.push('non_identifiable_or_degenerate_parameters');
                negativeResults.push({
                    kind: 'identifiability_degeneracy',
                    conditionNumber: identifiabilityReport.conditionNumber,
                    degenerateDirections: identifiabilityReport.degenerateDirections,
                    statusByParam: identifiabilityReport.statusByParam,
                    message: `Identifiability analysis detected ${identifiabilityReport.degenerateDirections.length} degenerate direction(s).`,
                });
            }
        }

        return {
            evaluationKind,
            passed: failureFlags.length === 0,
            trainingCaseCount: this._trainingFingerprints.size,
            validationCaseCount: validationCases.length,
            parameterRecoveryError,
            heldOutPredictiveError: {
                meanLoss,
                maxLoss,
                nonFiniteCount,
                perCase,
            },
            identifiabilityReport,
            negativeResults,
            failureFlags,
        };
    }
}

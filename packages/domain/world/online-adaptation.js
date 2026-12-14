/**
 * Real-Time Online Recursive State & Parameter Filtering for CommandAGI
 * (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies,
 * deterministic (seeded serializable PRNG), strict SI units, Node >=22 & browser compatible.
 *
 * Exports:
 *   - OnlineUKFAdapter    : Augmented Unscented Kalman Filter (Merwe scaled sigma points,
 *                           Cholesky square-root propagation, Joseph-form SPD covariance update
 *                           with eigenvalue flooring, exact bounds clamping, and chi-square NIS
 *                           regime-shift adaptive Q_theta / covariance rejuvenation)
 *   - OnlineEnKFAdapter   : Ensemble Kalman Filter with zero-mean perturbed observations,
 *                           multiplicative covariance inflation, exact bounds projection,
 *                           deterministic seeded PRNG, and adaptive NIS regime-shift inflation
 *   - chiSquareThreshold  : Exact / Wilson-Hilferty chi-square upper quantile for NIS gating
 */

const TAU = Math.PI * 2;
const Z_95 = 1.959963984540054;

function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

// ============================================================================
// 1. Deterministic Serializable PRNG (Mulberry32 + Box-Muller)
// ============================================================================

class SerializableRng {
    constructor(seed = 42) {
        this._state = (seed | 0) || 1;
        this._spare = null;
    }

    next() {
        this._state = (this._state + 0x6d2b79f5) | 0;
        let t = Math.imul(this._state ^ (this._state >>> 15), 1 | this._state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    gaussian() {
        if (this._spare !== null) {
            const v = this._spare;
            this._spare = null;
            return v;
        }
        let u = 0.0;
        while (u <= 1e-12) u = this.next();
        const v = this.next();
        const r = Math.sqrt(-2.0 * Math.log(u));
        this._spare = r * Math.sin(TAU * v);
        return r * Math.cos(TAU * v);
    }

    save() {
        return { state: this._state, spare: this._spare };
    }

    load(snap) {
        if (!snap || typeof snap !== 'object') return;
        this._state = (snap.state | 0) || 1;
        this._spare = snap.spare === null || snap.spare === undefined ? null : Number(snap.spare);
    }
}

// ============================================================================
// 2. Chi-Square Upper Quantile (NIS Regime-Shift Gating)
// ============================================================================

/**
 * Acklam rational approximation for standard normal inverse CDF Phi^{-1}(p).
 */
function normalQuantile(p) {
    const pp = clamp(p, 1e-12, 1 - 1e-12);
    const a = [
        -3.969683028665376e1,
        2.209460984245205e2,
        -2.759285104469687e2,
        1.383577518672690e2,
        -3.066479806614716e1,
        2.506628277459239e0,
    ];
    const b = [
        -5.447609879822406e1,
        1.615858368580409e2,
        -1.556989798598866e2,
        6.680131188771972e1,
        -1.328068155288572e1,
    ];
    const c = [
        -7.784894002430293e-3,
        -3.223964580411365e-1,
        -2.400758277161838e0,
        -2.549732539343734e0,
        4.374664141464968e0,
        2.938163982698783e0,
    ];
    const d = [
        7.784695709041462e-3,
        3.224671290700398e-1,
        2.445134137142996e0,
        3.754408661907416e0,
    ];

    const pLow = 0.02425;
    const pHigh = 1.0 - pLow;
    let q;
    let r;

    if (pp < pLow) {
        q = Math.sqrt(-2.0 * Math.log(pp));
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
            ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0);
    }
    if (pp <= pHigh) {
        q = pp - 0.5;
        r = q * q;
        return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
            (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0);
    }
    q = Math.sqrt(-2.0 * Math.log(1.0 - pp));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0);
}

/**
 * Chi-square upper quantile threshold for Normalized Innovation Squared (NIS) testing.
 * Exact for df = 1, 2; Wilson-Hilferty cube-root approximation for df >= 3.
 *
 * @param {number} df - Measurement degrees of freedom (>= 1)
 * @param {number} [confidence=0.995] - Confidence level in (0.5, 1)
 * @returns {number}
 */
export function chiSquareThreshold(df, confidence = 0.995) {
    const k = Math.max(1, Math.floor(df));
    const p = clamp(Number(confidence) || 0.995, 0.5, 0.999999);
    if (k === 1) {
        const z = normalQuantile(0.5 * (1.0 + p));
        return z * z;
    }
    if (k === 2) {
        return -2.0 * Math.log(1.0 - p);
    }
    const z = normalQuantile(p);
    const term = 1.0 - 2.0 / (9.0 * k) + z * Math.sqrt(2.0 / (9.0 * k));
    return k * Math.pow(Math.max(1e-6, term), 3);
}

// ============================================================================
// 3. Dense Symmetric Linear Algebra, Eigenvalue Flooring & Cholesky
// ============================================================================

function makeZeroMat(rows, cols = rows) {
    const M = new Array(rows);
    for (let i = 0; i < rows; i++) M[i] = new Float64Array(cols);
    return M;
}

function cloneMat(A) {
    const n = A.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = Float64Array.from(A[i]);
    return out;
}

function symmetrizeInPlace(A) {
    const n = A.length;
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const avg = 0.5 * (A[i][j] + A[j][i]);
            A[i][j] = avg;
            A[j][i] = avg;
        }
    }
    return A;
}

function normalizeCovMatrix(input, dim, defaultDiag) {
    const M = makeZeroMat(dim, dim);
    if (input === null || input === undefined) {
        for (let i = 0; i < dim; i++) {
            M[i][i] = Array.isArray(defaultDiag) || ArrayBuffer.isView(defaultDiag)
                ? Number(defaultDiag[i])
                : Number(defaultDiag);
        }
        return M;
    }
    if (typeof input === 'number') {
        const v = Math.max(0.0, input);
        for (let i = 0; i < dim; i++) M[i][i] = v;
        return M;
    }
    if (Array.isArray(input) && input.length === dim && (Array.isArray(input[0]) || ArrayBuffer.isView(input[0]))) {
        for (let i = 0; i < dim; i++) {
            for (let j = 0; j < dim; j++) {
                M[i][j] = Number(input[i][j]) || 0.0;
            }
        }
        return symmetrizeInPlace(M);
    }
    if ((Array.isArray(input) || ArrayBuffer.isView(input)) && input.length === dim) {
        for (let i = 0; i < dim; i++) {
            M[i][i] = Math.max(0.0, Number(input[i]) || 0.0);
        }
        return M;
    }
    throw new Error(`Invalid covariance specification for dimension ${dim}`);
}

/**
 * Cyclic Jacobi symmetric eigendecomposition (eigenvalues + orthonormal eigenvectors).
 */
function symmetricEigenJacobi(matrixA, maxSweeps = 60, tol = 1e-13) {
    const n = matrixA.length;
    const A = makeZeroMat(n, n);
    const V = makeZeroMat(n, n);
    for (let i = 0; i < n; i++) {
        V[i][i] = 1.0;
        for (let j = 0; j < n; j++) {
            A[i][j] = 0.5 * (matrixA[i][j] + matrixA[j][i]);
        }
    }

    for (let sweep = 0; sweep < maxSweeps; sweep++) {
        let maxOff = 0.0;
        let diagNorm = 0.0;
        for (let i = 0; i < n; i++) {
            diagNorm += A[i][i] * A[i][i];
            for (let j = i + 1; j < n; j++) {
                const a = Math.abs(A[i][j]);
                if (a > maxOff) maxOff = a;
            }
        }
        const scale = Math.max(1e-30, Math.sqrt(diagNorm));
        if (maxOff <= tol * scale) break;

        for (let p = 0; p < n - 1; p++) {
            for (let q = p + 1; q < n; q++) {
                const apq = A[p][q];
                if (Math.abs(apq) <= 1e-15 * scale) continue;
                const app = A[p][p];
                const aqq = A[q][q];
                const tau = (aqq - app) / (2.0 * apq);
                const t = tau >= 0.0
                    ? 1.0 / (tau + Math.hypot(1.0, tau))
                    : -1.0 / (-tau + Math.hypot(1.0, tau));
                const c = 1.0 / Math.hypot(1.0, t);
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

    const eigenvalues = new Float64Array(n);
    for (let i = 0; i < n; i++) eigenvalues[i] = A[i][i];
    return { eigenvalues, eigenvectors: V };
}

/**
 * Project a symmetric matrix onto the strict SPD cone via eigenvalue flooring.
 * Guarantees lambda_min(P) >= minEigenvalue > 0 so Cholesky never fails.
 */
function ensureSPD(A, minEigenvalue = 1e-9) {
    const n = A.length;
    const { eigenvalues, eigenvectors } = symmetricEigenJacobi(A);
    let minRaw = Infinity;
    let needsFix = false;

    for (let i = 0; i < n; i++) {
        const ev = eigenvalues[i];
        if (!Number.isFinite(ev) || ev < minEigenvalue) {
            needsFix = true;
        }
        if (ev < minRaw) minRaw = ev;
    }

    if (!needsFix) {
        const sym = symmetrizeInPlace(cloneMat(A));
        return { matrix: sym, minEigenvalue: minRaw, floored: false };
    }

    const out = makeZeroMat(n, n);
    let minAfter = Infinity;
    for (let k = 0; k < n; k++) {
        const lam = Number.isFinite(eigenvalues[k]) ? Math.max(minEigenvalue, eigenvalues[k]) : minEigenvalue;
        if (lam < minAfter) minAfter = lam;
        for (let i = 0; i < n; i++) {
            const vki = eigenvectors[i][k] * lam;
            for (let j = i; j < n; j++) {
                out[i][j] += vki * eigenvectors[j][k];
            }
        }
    }
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < i; j++) out[i][j] = out[j][i];
    }
    return { matrix: out, minEigenvalue: minAfter, floored: true };
}

/**
 * Lower-triangular Cholesky L (A = L L^T) with automatic SPD eigenvalue-flooring fallback.
 */
function choleskyLowerSafe(A, minEigenvalue = 1e-10) {
    const n = A.length;
    const tryChol = (M) => {
        const L = makeZeroMat(n, n);
        for (let i = 0; i < n; i++) {
            for (let j = 0; j <= i; j++) {
                let sum = 0.5 * (M[i][j] + M[j][i]);
                for (let k = 0; k < j; k++) sum -= L[i][k] * L[j][k];
                if (i === j) {
                    if (!(sum > minEigenvalue * 0.1) || !Number.isFinite(sum)) return null;
                    L[i][i] = Math.sqrt(sum);
                } else {
                    L[i][j] = sum / L[j][j];
                }
            }
        }
        return L;
    };

    const direct = tryChol(A);
    if (direct) return direct;

    const { matrix: spd } = ensureSPD(A, Math.max(minEigenvalue, 1e-10));
    const fixed = tryChol(spd);
    if (fixed) return fixed;

    // Ultimate diagonal-jitter fallback
    const jittered = cloneMat(spd);
    for (let i = 0; i < n; i++) jittered[i][i] += Math.max(minEigenvalue * 10, 1e-8);
    return tryChol(jittered);
}

/**
 * Solve L L^T x = b given lower-triangular Cholesky factor L.
 */
function solveCholeskyVec(L, b) {
    const n = L.length;
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        let sum = b[i];
        for (let k = 0; k < i; k++) sum -= L[i][k] * y[k];
        y[i] = sum / L[i][i];
    }
    const x = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) {
        let sum = y[i];
        for (let k = i + 1; k < n; k++) sum -= L[k][i] * x[k];
        x[i] = sum / L[i][i];
    }
    return x;
}

/**
 * Solve (L L^T) X = B for matrix B (n x m), returning X (n x m).
 */
function solveCholeskyMat(L, B) {
    const n = L.length;
    const m = B[0].length;
    const X = makeZeroMat(n, m);
    const col = new Float64Array(n);
    for (let j = 0; j < m; j++) {
        for (let i = 0; i < n; i++) col[i] = B[i][j];
        const sol = solveCholeskyVec(L, col);
        for (let i = 0; i < n; i++) X[i][j] = sol[i];
    }
    return X;
}

function matMul(A, B) {
    const m = A.length;
    const kDim = B.length;
    const n = B[0].length;
    const C = makeZeroMat(m, n);
    for (let i = 0; i < m; i++) {
        const Ai = A[i];
        const Ci = C[i];
        for (let k = 0; k < kDim; k++) {
            const aik = Ai[k];
            if (aik === 0.0) continue;
            const Bk = B[k];
            for (let j = 0; j < n; j++) {
                Ci[j] += aik * Bk[j];
            }
        }
    }
    return C;
}

function matMulTransposeRight(A, B) {
    // A (m x k) * B^T (k x n) where B is (n x k)
    const m = A.length;
    const n = B.length;
    const kDim = A[0].length;
    const C = makeZeroMat(m, n);
    for (let i = 0; i < m; i++) {
        const Ai = A[i];
        for (let j = 0; j < n; j++) {
            const Bj = B[j];
            let s = 0.0;
            for (let k = 0; k < kDim; k++) s += Ai[k] * Bj[k];
            C[i][j] = s;
        }
    }
    return C;
}

function matTranspose(A) {
    const m = A.length;
    const n = A[0].length;
    const T = makeZeroMat(n, m);
    for (let i = 0; i < m; i++) {
        for (let j = 0; j < n; j++) T[j][i] = A[i][j];
    }
    return T;
}

function normalizeParamConfig(paramIds, initialParams, paramBounds) {
    let ids;
    if (Array.isArray(paramIds) && paramIds.length > 0) {
        ids = paramIds.map(String);
    } else if (initialParams && !Array.isArray(initialParams) && !ArrayBuffer.isView(initialParams)) {
        ids = Object.keys(initialParams);
    } else if (Array.isArray(initialParams) || ArrayBuffer.isView(initialParams)) {
        ids = Array.from({ length: initialParams.length }, (_, i) => `theta_${i}`);
    } else {
        throw new Error('Online adapter requires paramIds or initialParams');
    }

    const nP = ids.length;
    const theta0 = new Float64Array(nP);
    if (Array.isArray(initialParams) || ArrayBuffer.isView(initialParams)) {
        if (initialParams.length !== nP) {
            throw new Error(`initialParams length (${initialParams.length}) !== paramIds length (${nP})`);
        }
        for (let i = 0; i < nP; i++) theta0[i] = Number(initialParams[i]);
    } else if (initialParams && typeof initialParams === 'object') {
        for (let i = 0; i < nP; i++) {
            const v = Number(initialParams[ids[i]]);
            if (!isFiniteNum(v)) throw new Error(`Missing or non-finite initial parameter "${ids[i]}"`);
            theta0[i] = v;
        }
    } else {
        throw new Error('Online adapter requires initialParams');
    }

    const lower = new Float64Array(nP);
    const upper = new Float64Array(nP);
    if (Array.isArray(paramBounds)) {
        if (paramBounds.length !== nP) {
            throw new Error(`paramBounds length (${paramBounds.length}) !== paramIds length (${nP})`);
        }
        for (let i = 0; i < nP; i++) {
            const pair = paramBounds[i];
            if (!Array.isArray(pair) || pair.length !== 2 || !isFiniteNum(pair[0]) || !isFiniteNum(pair[1]) || pair[0] > pair[1]) {
                throw new Error(`Invalid paramBounds for "${ids[i]}"`);
            }
            lower[i] = pair[0];
            upper[i] = pair[1];
        }
    } else if (paramBounds && typeof paramBounds === 'object') {
        for (let i = 0; i < nP; i++) {
            const pair = paramBounds[ids[i]];
            if (!Array.isArray(pair) || pair.length !== 2 || !isFiniteNum(pair[0]) || !isFiniteNum(pair[1]) || pair[0] > pair[1]) {
                throw new Error(`Invalid paramBounds for "${ids[i]}"`);
            }
            lower[i] = pair[0];
            upper[i] = pair[1];
        }
    } else {
        for (let i = 0; i < nP; i++) {
            lower[i] = -Infinity;
            upper[i] = Infinity;
        }
    }

    for (let i = 0; i < nP; i++) {
        theta0[i] = clamp(theta0[i], lower[i], upper[i]);
    }

    return { ids, nP, theta0, lower, upper };
}

function makeParamMap(ids, vec, offset = 0) {
    const out = {};
    for (let i = 0; i < ids.length; i++) out[ids[i]] = vec[offset + i];
    return out;
}

// ============================================================================
// 4. OnlineUKFAdapter — Augmented Unscented Kalman Filter
// ============================================================================

/**
 * Real-time Augmented Unscented Kalman Filter (UKF) on z_k = [x_k; theta_k].
 *
 * Features:
 *  - Scaled Merwe sigma points (alpha, beta, kappa) with Cholesky square-root propagation
 *  - Joseph-form symmetric positive-definite covariance update + eigenvalue flooring
 *  - Exact parameter bounds clamping on sigma points and posterior state
 *  - Chi-square Normalized Innovation Squared (NIS) detector for sudden regime shifts
 *    (e.g. payload mass pickup) with adaptive Q_theta scaling and covariance rejuvenation
 *  - Sliding-window history and full deterministic save()/load() snapshots
 */
export class OnlineUKFAdapter {
    constructor(config = {}) {
        const {
            stateDim = null,
            paramIds = null,
            initialState,
            initialParams,
            paramBounds = null,
            stateBounds = null,
            initialStateCov = null,
            initialParamCov = null,
            processNoiseState = null,
            processNoiseParam = null,
            measurementNoise = null,
            transitionFn,
            observationFn,
            paramTransitionFn = null,
            alpha = 0.25,
            beta = 2.0,
            kappa = 0.0,
            minEigenvalue = 1e-9,
            nisConfidence = 0.995,
            nisThreshold = null,
            adaptiveQEnabled = true,
            adaptiveQMaxScale = 250.0,
            adaptiveQDecay = 0.85,
            regimeRejuvenationFraction = 0.18,
            scaleQWithDt = false,
            windowSize = 200,
            defaultDt = 0.02,
        } = config;

        if (!initialState || (!Array.isArray(initialState) && !ArrayBuffer.isView(initialState))) {
            throw new Error('OnlineUKFAdapter requires initialState numeric array');
        }
        if (typeof transitionFn !== 'function') {
            throw new Error('OnlineUKFAdapter requires transitionFn(state, params, u, dt, paramMap)');
        }
        if (typeof observationFn !== 'function') {
            throw new Error('OnlineUKFAdapter requires observationFn(state, params, u, dt, paramMap)');
        }

        const nX = stateDim !== null ? (stateDim | 0) : initialState.length;
        if (nX <= 0 || initialState.length !== nX) {
            throw new Error(`OnlineUKFAdapter stateDim mismatch (${nX} vs ${initialState.length})`);
        }

        const pCfg = normalizeParamConfig(paramIds, initialParams, paramBounds);

        this.stateDim = nX;
        this.paramDim = pCfg.nP;
        this.augDim = nX + pCfg.nP;
        this.paramIds = pCfg.ids;
        this.paramLower = pCfg.lower;
        this.paramUpper = pCfg.upper;
        this.stateBounds = stateBounds ? stateBounds.map(b => [Number(b[0]), Number(b[1])]) : null;

        this.transitionFn = transitionFn;
        this.observationFn = observationFn;
        this.paramTransitionFn = typeof paramTransitionFn === 'function' ? paramTransitionFn : null;

        this.alpha = Math.max(1e-3, Math.min(1.0, Number(alpha) || 0.25));
        this.beta = Number.isFinite(beta) ? Number(beta) : 2.0;
        this.kappa = Number.isFinite(kappa) ? Number(kappa) : 0.0;
        this.minEigenvalue = Math.max(1e-14, Number(minEigenvalue) || 1e-9);

        this.nisConfidence = clamp(Number(nisConfidence) || 0.995, 0.5, 0.999999);
        this.nisThresholdOverride = isFiniteNum(nisThreshold) ? Number(nisThreshold) : null;
        this.adaptiveQEnabled = Boolean(adaptiveQEnabled);
        this.adaptiveQMaxScale = Math.max(1.0, Number(adaptiveQMaxScale) || 250.0);
        this.adaptiveQDecay = clamp(Number(adaptiveQDecay) || 0.85, 0.1, 0.995);
        this.regimeRejuvenationFraction = clamp(Number(regimeRejuvenationFraction) || 0.18, 0.01, 0.5);
        this.scaleQWithDt = Boolean(scaleQWithDt);
        this.windowSize = Math.max(1, Math.floor(windowSize));
        this.defaultDt = Math.max(1e-6, Number(defaultDt) || 0.02);
        this.defaultR = measurementNoise;

        // Augmented state z = [x; theta]
        this.z = new Float64Array(this.augDim);
        for (let i = 0; i < nX; i++) this.z[i] = Number(initialState[i]);
        for (let i = 0; i < this.paramDim; i++) this.z[nX + i] = pCfg.theta0[i];
        this._clampAugmentedInPlace(this.z);

        // Default parameter initial variance & process noise based on parameter bounds span
        const defaultParamInitVar = new Float64Array(this.paramDim);
        const defaultParamQDiag = new Float64Array(this.paramDim);
        for (let i = 0; i < this.paramDim; i++) {
            const span = Number.isFinite(this.paramUpper[i] - this.paramLower[i])
                ? Math.max(1e-3, this.paramUpper[i] - this.paramLower[i])
                : Math.max(1.0, Math.abs(pCfg.theta0[i]));
            defaultParamInitVar[i] = Math.pow(0.2 * span, 2);
            defaultParamQDiag[i] = Math.pow(1e-3 * span, 2);
        }

        const P0x = normalizeCovMatrix(initialStateCov, nX, 1e-2);
        const P0p = normalizeCovMatrix(initialParamCov, this.paramDim, defaultParamInitVar);
        const P0 = makeZeroMat(this.augDim, this.augDim);
        for (let i = 0; i < nX; i++) {
            for (let j = 0; j < nX; j++) P0[i][j] = P0x[i][j];
        }
        for (let i = 0; i < this.paramDim; i++) {
            for (let j = 0; j < this.paramDim; j++) P0[nX + i][nX + j] = P0p[i][j];
        }
        this.P = ensureSPD(P0, this.minEigenvalue).matrix;

        this.Qx = normalizeCovMatrix(processNoiseState, nX, 1e-4);
        this.QthetaBase = normalizeCovMatrix(processNoiseParam, this.paramDim, defaultParamQDiag);

        // Precompute Merwe scaled sigma-point weights
        const L = this.augDim;
        const lambda = this.alpha * this.alpha * (L + this.kappa) - L;
        this._gamma = Math.sqrt(Math.max(1e-9, L + lambda));
        this._wm = new Float64Array(2 * L + 1);
        this._wc = new Float64Array(2 * L + 1);
        this._wm[0] = lambda / (L + lambda);
        this._wc[0] = lambda / (L + lambda) + (1.0 - this.alpha * this.alpha + this.beta);
        const wTail = 0.5 / (L + lambda);
        for (let i = 1; i <= 2 * L; i++) {
            this._wm[i] = wTail;
            this._wc[i] = wTail;
        }

        // Runtime tracking metrics & adaptive regime state
        this.time = 0.0;
        this.stepCount = 0;
        this._lastU = null;
        this._lastDt = this.defaultDt;
        this._qThetaScale = 1.0;
        this._lastNis = 0.0;
        this._lastNisThreshold = chiSquareThreshold(1, this.nisConfidence);
        this._rollingNis = 0.0;
        this._regimeShiftCount = 0;
        this._regimeShiftActive = false;
        this._minEigenvalueSeen = this.minEigenvalue;
        this._history = [];
    }

    _clampAugmentedInPlace(vec) {
        if (this.stateBounds) {
            for (let i = 0; i < this.stateDim; i++) {
                const b = this.stateBounds[i];
                if (b) vec[i] = clamp(vec[i], b[0], b[1]);
            }
        }
        for (let i = 0; i < this.paramDim; i++) {
            vec[this.stateDim + i] = clamp(vec[this.stateDim + i], this.paramLower[i], this.paramUpper[i]);
        }
        return vec;
    }

    _generateSigmaPoints(mean, cov) {
        const L = this.augDim;
        const S = choleskyLowerSafe(cov, this.minEigenvalue);
        const pts = new Array(2 * L + 1);

        const p0 = Float64Array.from(mean);
        this._clampAugmentedInPlace(p0);
        pts[0] = p0;

        for (let j = 0; j < L; j++) {
            const pPlus = new Float64Array(L);
            const pMinus = new Float64Array(L);
            for (let i = 0; i < L; i++) {
                const step = this._gamma * S[i][j];
                pPlus[i] = mean[i] + step;
                pMinus[i] = mean[i] - step;
            }
            this._clampAugmentedInPlace(pPlus);
            this._clampAugmentedInPlace(pMinus);
            pts[1 + j] = pPlus;
            pts[1 + L + j] = pMinus;
        }
        return pts;
    }

    _buildEffectiveQ(dt) {
        const L = this.augDim;
        const Q = makeZeroMat(L, L);
        const dtScale = this.scaleQWithDt ? dt : 1.0;
        for (let i = 0; i < this.stateDim; i++) {
            for (let j = 0; j < this.stateDim; j++) {
                Q[i][j] = this.Qx[i][j] * dtScale;
            }
        }
        const qScale = this._qThetaScale * dtScale;
        for (let i = 0; i < this.paramDim; i++) {
            for (let j = 0; j < this.paramDim; j++) {
                Q[this.stateDim + i][this.stateDim + j] = this.QthetaBase[i][j] * qScale;
            }
        }
        return Q;
    }

    /**
     * Time-update (prediction) step propagating augmented sigma points through transitionFn.
     */
    predict(u = null, dt = this.defaultDt) {
        if (!(dt > 0.0) || !Number.isFinite(dt)) {
            throw new Error(`OnlineUKFAdapter.predict requires positive finite dt (got ${dt})`);
        }
        const L = this.augDim;
        const nX = this.stateDim;
        const nP = this.paramDim;
        const sigmas = this._generateSigmaPoints(this.z, this.P);
        const prop = new Array(sigmas.length);

        for (let s = 0; s < sigmas.length; s++) {
            const zS = sigmas[s];
            const xS = zS.subarray(0, nX);
            const thS = zS.subarray(nX, L);
            const pMap = makeParamMap(this.paramIds, zS, nX);
            const xNext = this.transitionFn(xS, thS, u, dt, pMap);
            const thNext = this.paramTransitionFn
                ? this.paramTransitionFn(thS, xS, u, dt, pMap)
                : thS;

            const zNext = new Float64Array(L);
            for (let i = 0; i < nX; i++) zNext[i] = Number(xNext[i]);
            for (let i = 0; i < nP; i++) zNext[nX + i] = Number(thNext[i]);
            this._clampAugmentedInPlace(zNext);
            prop[s] = zNext;
        }

        // Predicted mean
        const zPred = new Float64Array(L);
        for (let s = 0; s < prop.length; s++) {
            const w = this._wm[s];
            const ps = prop[s];
            for (let i = 0; i < L; i++) zPred[i] += w * ps[i];
        }
        this._clampAugmentedInPlace(zPred);

        // Predicted covariance + adaptive process noise Q
        const Ppred = this._buildEffectiveQ(dt);
        for (let s = 0; s < prop.length; s++) {
            const w = this._wc[s];
            const ps = prop[s];
            for (let i = 0; i < L; i++) {
                const di = ps[i] - zPred[i];
                const wdi = w * di;
                for (let j = i; j < L; j++) {
                    Ppred[i][j] += wdi * (ps[j] - zPred[j]);
                }
            }
        }
        for (let i = 0; i < L; i++) {
            for (let j = 0; j < i; j++) Ppred[i][j] = Ppred[j][i];
        }

        const spdRes = ensureSPD(Ppred, this.minEigenvalue);
        this.z = zPred;
        this.P = spdRes.matrix;
        this.time += dt;
        this._lastU = u;
        this._lastDt = dt;

        return {
            time: this.time,
            state: Array.from(this.z.subarray(0, nX)),
            params: Array.from(this.z.subarray(nX, L)),
            paramMap: makeParamMap(this.paramIds, this.z, nX),
            covariance: cloneMat(this.P),
            minEigenvalue: spdRes.minEigenvalue,
        };
    }

    _evalObservationMoments(zMean, Pmat, Rmat, u, dt) {
        const L = this.augDim;
        const nX = this.stateDim;
        const sigmas = this._generateSigmaPoints(zMean, Pmat);
        const yPts = new Array(sigmas.length);
        let nY = 0;

        for (let s = 0; s < sigmas.length; s++) {
            const zS = sigmas[s];
            const xS = zS.subarray(0, nX);
            const thS = zS.subarray(nX, L);
            const pMap = makeParamMap(this.paramIds, zS, nX);
            const rawY = this.observationFn(xS, thS, u, dt, pMap);
            const yVec = typeof rawY === 'number' ? Float64Array.from([rawY]) : Float64Array.from(rawY);
            if (s === 0) nY = yVec.length;
            yPts[s] = yVec;
        }

        const yMean = new Float64Array(nY);
        for (let s = 0; s < yPts.length; s++) {
            const w = this._wm[s];
            const ys = yPts[s];
            for (let i = 0; i < nY; i++) yMean[i] += w * ys[i];
        }

        const Sy = cloneMat(Rmat);
        const Pzy = makeZeroMat(L, nY);
        for (let s = 0; s < yPts.length; s++) {
            const w = this._wc[s];
            const zs = sigmas[s];
            const ys = yPts[s];
            for (let i = 0; i < nY; i++) {
                const dyi = ys[i] - yMean[i];
                const wdyi = w * dyi;
                for (let j = i; j < nY; j++) {
                    Sy[i][j] += wdyi * (ys[j] - yMean[j]);
                }
            }
            for (let i = 0; i < L; i++) {
                const dzi = zs[i] - zMean[i];
                const wdzi = w * dzi;
                for (let j = 0; j < nY; j++) {
                    Pzy[i][j] += wdzi * (ys[j] - yMean[j]);
                }
            }
        }
        for (let i = 0; i < nY; i++) {
            for (let j = 0; j < i; j++) Sy[i][j] = Sy[j][i];
        }
        const spdSy = ensureSPD(Sy, Math.max(this.minEigenvalue, 1e-12));
        return { nY, yMean, Sy: spdSy.matrix, Pzy };
    }

    /**
     * Measurement update step with chi-square NIS regime-shift detection,
     * adaptive Q_theta / covariance rejuvenation, and Joseph-form SPD covariance update.
     */
    update(yObs, R = this.defaultR, u = this._lastU, dt = this._lastDt) {
        const yVec = typeof yObs === 'number' ? Float64Array.from([yObs]) : Float64Array.from(yObs);
        const nY = yVec.length;
        if (nY === 0) throw new Error('OnlineUKFAdapter.update requires non-empty observation vector');

        const Rmat = ensureSPD(normalizeCovMatrix(R, nY, 1e-4), Math.max(this.minEigenvalue, 1e-12)).matrix;
        const L = this.augDim;
        const nX = this.stateDim;
        const nP = this.paramDim;

        // 1. Evaluate prior observation moments & raw innovation NIS
        let moments = this._evalObservationMoments(this.z, this.P, Rmat, u, dt);
        const innovRaw = new Float64Array(nY);
        for (let i = 0; i < nY; i++) innovRaw[i] = yVec[i] - moments.yMean[i];

        const LsRaw = choleskyLowerSafe(moments.Sy, this.minEigenvalue);
        const sInvNu = solveCholeskyVec(LsRaw, innovRaw);
        let nis = 0.0;
        for (let i = 0; i < nY; i++) nis += innovRaw[i] * sInvNu[i];
        nis = Math.max(0.0, nis);

        const threshold = this.nisThresholdOverride ?? chiSquareThreshold(nY, this.nisConfidence);
        let regimeShiftDetected = false;

        // 2. Chi-square NIS regime-shift detector & adaptive Q_theta / covariance rejuvenation
        if (this.adaptiveQEnabled) {
            if (nis > threshold) {
                regimeShiftDetected = true;
                this._regimeShiftCount += 1;
                this._regimeShiftActive = true;
                const excess = nis / Math.max(1e-9, threshold);
                const nextScale = Math.max(
                    this._qThetaScale * 2.5,
                    Math.min(this.adaptiveQMaxScale, excess * 8.0)
                );
                this._qThetaScale = Math.min(this.adaptiveQMaxScale, nextScale);

                // Rejuvenate parameter covariance block P_{theta,theta} so gain opens immediately
                const Prejuv = cloneMat(this.P);
                const boostFactor = clamp(Math.sqrt(excess), 1.5, 6.0);
                for (let i = 0; i < nP; i++) {
                    const idx = nX + i;
                    const span = Number.isFinite(this.paramUpper[i] - this.paramLower[i])
                        ? Math.max(1e-3, this.paramUpper[i] - this.paramLower[i])
                        : Math.max(1.0, Math.abs(this.z[idx]));
                    const targetVar = Math.pow(this.regimeRejuvenationFraction * span, 2);
                    const addVar = Math.min(
                        targetVar,
                        Math.max(this.QthetaBase[i][i] * this._qThetaScale, targetVar * (boostFactor / 6.0))
                    );
                    Prejuv[idx][idx] = Math.min(Math.pow(0.35 * span, 2), Prejuv[idx][idx] + addVar);
                }
                this.P = ensureSPD(Prejuv, this.minEigenvalue).matrix;
                moments = this._evalObservationMoments(this.z, this.P, Rmat, u, dt);
            } else {
                this._qThetaScale = Math.max(1.0, 1.0 + (this._qThetaScale - 1.0) * this.adaptiveQDecay);
                if (this._qThetaScale <= 1.05) this._regimeShiftActive = false;
            }
        }

        const innov = new Float64Array(nY);
        for (let i = 0; i < nY; i++) innov[i] = yVec[i] - moments.yMean[i];

        // 3. Kalman gain K = P_zy * S_y^{-1}  <=>  S_y * K^T = P_zy^T
        const Ls = choleskyLowerSafe(moments.Sy, this.minEigenvalue);
        const PzyT = matTranspose(moments.Pzy);
        const KT = solveCholeskyMat(Ls, PzyT);
        const K = matTranspose(KT); // L x nY

        // 4. Posterior mean update + exact bounds clamping
        const zPost = Float64Array.from(this.z);
        for (let i = 0; i < L; i++) {
            let delta = 0.0;
            for (let j = 0; j < nY; j++) delta += K[i][j] * innov[j];
            zPost[i] += delta;
        }
        this._clampAugmentedInPlace(zPost);

        // 5. True Joseph-form SPD covariance update via statistical linearization:
        //    H_eff = P_zy^T * (P^-)^{-1},  R_lin = PSD(S_y - R - H_eff P^- H_eff^T)
        //    P^+ = (I - K H_eff) P^- (I - K H_eff)^T + K (R + R_lin) K^T
        const Lp = choleskyLowerSafe(this.P, this.minEigenvalue);
        const HeffT = solveCholeskyMat(Lp, moments.Pzy); // L x nY
        const Heff = matTranspose(HeffT); // nY x L

        // H_eff * P^- * H_eff^T = H_eff * P_zy
        const HPHT = matMul(Heff, moments.Pzy);
        const RlinRaw = makeZeroMat(nY, nY);
        for (let i = 0; i < nY; i++) {
            for (let j = 0; j < nY; j++) {
                RlinRaw[i][j] = moments.Sy[i][j] - Rmat[i][j] - HPHT[i][j];
            }
        }
        const Rlin = ensureSPD(RlinRaw, 0.0).matrix;
        const Rtot = makeZeroMat(nY, nY);
        for (let i = 0; i < nY; i++) {
            for (let j = 0; j < nY; j++) Rtot[i][j] = Rmat[i][j] + Rlin[i][j];
        }

        const KH = matMul(K, Heff);
        const IminusKH = makeZeroMat(L, L);
        for (let i = 0; i < L; i++) {
            for (let j = 0; j < L; j++) {
                IminusKH[i][j] = (i === j ? 1.0 : 0.0) - KH[i][j];
            }
        }

        const term1 = matMulTransposeRight(matMul(IminusKH, this.P), IminusKH);
        const term2 = matMulTransposeRight(matMul(K, Rtot), K);
        const PpostRaw = makeZeroMat(L, L);
        for (let i = 0; i < L; i++) {
            for (let j = 0; j < L; j++) {
                PpostRaw[i][j] = term1[i][j] + term2[i][j];
            }
        }
        const spdPost = ensureSPD(PpostRaw, this.minEigenvalue);

        this.z = zPost;
        this.P = spdPost.matrix;
        this.stepCount += 1;
        this._lastNis = nis;
        this._lastNisThreshold = threshold;
        this._rollingNis = this.stepCount === 1 ? nis : 0.85 * this._rollingNis + 0.15 * nis;
        this._minEigenvalueSeen = Math.min(this._minEigenvalueSeen, spdPost.minEigenvalue);

        let innovNormSq = 0.0;
        for (let i = 0; i < nY; i++) innovNormSq += innovRaw[i] * innovRaw[i];

        const paramEst = this.getParameterEstimates();
        const entry = {
            step: this.stepCount,
            time: this.time,
            state: Array.from(this.z.subarray(0, nX)),
            params: [...paramEst.mean],
            paramMap: { ...paramEst.meanMap },
            paramStd: [...paramEst.std],
            nis,
            nisThreshold: threshold,
            regimeShiftDetected,
            qThetaScale: this._qThetaScale,
            innovationNorm: Math.sqrt(innovNormSq),
            minEigenvalue: spdPost.minEigenvalue,
        };
        this._history.push(entry);
        if (this._history.length > this.windowSize) {
            this._history.shift();
        }

        return {
            ...entry,
            innovation: Array.from(innovRaw),
            covariance: cloneMat(this.P),
        };
    }

    /**
     * Convenience real-time step: predict(u, dt) followed by update(yObs, R, u, dt).
     */
    step(u, yObs, dt = this.defaultDt, R = this.defaultR) {
        this.predict(u, dt);
        return this.update(yObs, R, u, dt);
    }

    /**
     * Return current parameter posterior summary (mean, std, 95% CI, innovation NIS).
     */
    getParameterEstimates() {
        const nX = this.stateDim;
        const nP = this.paramDim;
        const mean = new Array(nP);
        const std = new Array(nP);
        const ci95 = new Array(nP);
        const meanMap = {};
        const stdMap = {};
        const ci95Map = {};
        const perParameter = {};

        for (let i = 0; i < nP; i++) {
            const id = this.paramIds[i];
            const mu = this.z[nX + i];
            const s = Math.sqrt(Math.max(0.0, this.P[nX + i][nX + i]));
            const lo = clamp(mu - Z_95 * s, this.paramLower[i], this.paramUpper[i]);
            const hi = clamp(mu + Z_95 * s, this.paramLower[i], this.paramUpper[i]);
            mean[i] = mu;
            std[i] = s;
            ci95[i] = [lo, hi];
            meanMap[id] = mu;
            stdMap[id] = s;
            ci95Map[id] = [lo, hi];
            perParameter[id] = {
                id,
                mean: mu,
                std: s,
                ci95: [lo, hi],
                bounds: [this.paramLower[i], this.paramUpper[i]],
            };
        }

        return {
            paramIds: [...this.paramIds],
            mean,
            meanMap,
            std,
            stdMap,
            ci95,
            ci95Map,
            nis: this._lastNis,
            nisThreshold: this._lastNisThreshold,
            rollingNis: this._rollingNis,
            regimeShiftCount: this._regimeShiftCount,
            regimeShiftActive: this._regimeShiftActive,
            qThetaScale: this._qThetaScale,
            minEigenvalue: this._minEigenvalueSeen,
            perParameter,
        };
    }

    getStateEstimate() {
        const nX = this.stateDim;
        const stateCov = makeZeroMat(nX, nX);
        for (let i = 0; i < nX; i++) {
            for (let j = 0; j < nX; j++) stateCov[i][j] = this.P[i][j];
        }
        return {
            state: Array.from(this.z.subarray(0, nX)),
            covariance: stateCov,
            time: this.time,
            stepCount: this.stepCount,
        };
    }

    getHistory() {
        return this._history.map(h => ({
            ...h,
            state: [...h.state],
            params: [...h.params],
            paramMap: { ...h.paramMap },
            paramStd: [...h.paramStd],
        }));
    }

    save() {
        return {
            version: 1,
            type: 'OnlineUKFAdapter',
            stateDim: this.stateDim,
            paramDim: this.paramDim,
            paramIds: [...this.paramIds],
            z: Array.from(this.z),
            P: this.P.map(row => Array.from(row)),
            time: this.time,
            stepCount: this.stepCount,
            qThetaScale: this._qThetaScale,
            lastNis: this._lastNis,
            lastNisThreshold: this._lastNisThreshold,
            rollingNis: this._rollingNis,
            regimeShiftCount: this._regimeShiftCount,
            regimeShiftActive: this._regimeShiftActive,
            minEigenvalueSeen: this._minEigenvalueSeen,
            lastDt: this._lastDt,
            history: this.getHistory(),
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.type !== 'OnlineUKFAdapter') {
            throw new Error('OnlineUKFAdapter.load requires a valid OnlineUKFAdapter snapshot');
        }
        if (snapshot.stateDim !== this.stateDim || snapshot.paramDim !== this.paramDim) {
            throw new Error('OnlineUKFAdapter.load dimension mismatch');
        }
        this.z = Float64Array.from(snapshot.z);
        this._clampAugmentedInPlace(this.z);
        this.P = ensureSPD(snapshot.P.map(r => Float64Array.from(r)), this.minEigenvalue).matrix;
        this.time = Number(snapshot.time) || 0.0;
        this.stepCount = snapshot.stepCount | 0;
        this._qThetaScale = Math.max(1.0, Number(snapshot.qThetaScale) || 1.0);
        this._lastNis = Number(snapshot.lastNis) || 0.0;
        this._lastNisThreshold = Number(snapshot.lastNisThreshold) || this._lastNisThreshold;
        this._rollingNis = Number(snapshot.rollingNis) || 0.0;
        this._regimeShiftCount = snapshot.regimeShiftCount | 0;
        this._regimeShiftActive = Boolean(snapshot.regimeShiftActive);
        this._minEigenvalueSeen = Number(snapshot.minEigenvalueSeen) || this.minEigenvalue;
        this._lastDt = Number(snapshot.lastDt) || this.defaultDt;
        this._history = Array.isArray(snapshot.history)
            ? snapshot.history.slice(-this.windowSize).map(h => ({
                ...h,
                state: [...h.state],
                params: [...h.params],
                paramMap: { ...h.paramMap },
                paramStd: [...h.paramStd],
            }))
            : [];
    }
}

// ============================================================================
// 5. OnlineEnKFAdapter — Perturbed-Observation Ensemble Kalman Filter
// ============================================================================

/**
 * Real-time Ensemble Kalman Filter (EnKF) for high-dimensional or non-smooth /
 * discontinuous-contact online state and parameter adaptation.
 *
 * Features:
 *  - Deterministic seeded serializable PRNG
 *  - Zero-mean perturbed observations y_j = y_obs + eps_j, eps_j ~ N(0, R)
 *  - Multiplicative covariance inflation (typically 1.02 - 1.08)
 *  - Exact parameter bounds projection after forecast, inflation, and analysis
 *  - Adaptive inflation & bounded rejuvenation on chi-square NIS regime-change spike
 *  - Full deterministic save()/load() snapshots
 */
export class OnlineEnKFAdapter {
    constructor(config = {}) {
        const {
            stateDim = null,
            paramIds = null,
            initialState,
            initialParams,
            paramBounds = null,
            stateBounds = null,
            initialStateCov = null,
            initialParamCov = null,
            processNoiseState = null,
            processNoiseParam = null,
            measurementNoise = null,
            transitionFn,
            observationFn,
            paramTransitionFn = null,
            ensembleSize = 48,
            inflationFactor = 1.04,
            adaptiveInflationEnabled = true,
            adaptiveInflationMax = 1.5,
            adaptiveQMaxScale = 120.0,
            adaptiveQDecay = 0.85,
            regimeRejuvenationFraction = 0.15,
            perturbObservations = true,
            nisConfidence = 0.995,
            nisThreshold = null,
            scaleQWithDt = false,
            minEigenvalue = 1e-10,
            windowSize = 200,
            defaultDt = 0.02,
            seed = 42,
        } = config;

        if (!initialState || (!Array.isArray(initialState) && !ArrayBuffer.isView(initialState))) {
            throw new Error('OnlineEnKFAdapter requires initialState numeric array');
        }
        if (typeof transitionFn !== 'function') {
            throw new Error('OnlineEnKFAdapter requires transitionFn(state, params, u, dt, paramMap)');
        }
        if (typeof observationFn !== 'function') {
            throw new Error('OnlineEnKFAdapter requires observationFn(state, params, u, dt, paramMap)');
        }

        const nX = stateDim !== null ? (stateDim | 0) : initialState.length;
        if (nX <= 0 || initialState.length !== nX) {
            throw new Error(`OnlineEnKFAdapter stateDim mismatch (${nX} vs ${initialState.length})`);
        }

        const pCfg = normalizeParamConfig(paramIds, initialParams, paramBounds);

        this.stateDim = nX;
        this.paramDim = pCfg.nP;
        this.augDim = nX + pCfg.nP;
        this.paramIds = pCfg.ids;
        this.paramLower = pCfg.lower;
        this.paramUpper = pCfg.upper;
        this.stateBounds = stateBounds ? stateBounds.map(b => [Number(b[0]), Number(b[1])]) : null;

        this.transitionFn = transitionFn;
        this.observationFn = observationFn;
        this.paramTransitionFn = typeof paramTransitionFn === 'function' ? paramTransitionFn : null;

        this.ensembleSize = Math.max(8, Math.floor(ensembleSize));
        this.inflationFactor = Math.max(1.0, Number(inflationFactor) || 1.04);
        this.adaptiveInflationEnabled = Boolean(adaptiveInflationEnabled);
        this.adaptiveInflationMax = Math.max(this.inflationFactor, Number(adaptiveInflationMax) || 1.5);
        this.adaptiveQMaxScale = Math.max(1.0, Number(adaptiveQMaxScale) || 120.0);
        this.adaptiveQDecay = clamp(Number(adaptiveQDecay) || 0.85, 0.1, 0.995);
        this.regimeRejuvenationFraction = clamp(Number(regimeRejuvenationFraction) || 0.15, 0.01, 0.5);
        this.perturbObservations = Boolean(perturbObservations);
        this.nisConfidence = clamp(Number(nisConfidence) || 0.995, 0.5, 0.999999);
        this.nisThresholdOverride = isFiniteNum(nisThreshold) ? Number(nisThreshold) : null;
        this.scaleQWithDt = Boolean(scaleQWithDt);
        this.minEigenvalue = Math.max(1e-14, Number(minEigenvalue) || 1e-10);
        this.windowSize = Math.max(1, Math.floor(windowSize));
        this.defaultDt = Math.max(1e-6, Number(defaultDt) || 0.02);
        this.defaultR = measurementNoise;
        this.seed = seed | 0;

        this._rng = new SerializableRng(this.seed);

        const defaultParamInitVar = new Float64Array(this.paramDim);
        const defaultParamQDiag = new Float64Array(this.paramDim);
        for (let i = 0; i < this.paramDim; i++) {
            const span = Number.isFinite(this.paramUpper[i] - this.paramLower[i])
                ? Math.max(1e-3, this.paramUpper[i] - this.paramLower[i])
                : Math.max(1.0, Math.abs(pCfg.theta0[i]));
            defaultParamInitVar[i] = Math.pow(0.2 * span, 2);
            defaultParamQDiag[i] = Math.pow(1e-3 * span, 2);
        }

        const P0x = normalizeCovMatrix(initialStateCov, nX, 1e-2);
        const P0p = normalizeCovMatrix(initialParamCov, this.paramDim, defaultParamInitVar);
        const P0 = makeZeroMat(this.augDim, this.augDim);
        for (let i = 0; i < nX; i++) {
            for (let j = 0; j < nX; j++) P0[i][j] = P0x[i][j];
        }
        for (let i = 0; i < this.paramDim; i++) {
            for (let j = 0; j < this.paramDim; j++) P0[nX + i][nX + j] = P0p[i][j];
        }

        this.Qx = normalizeCovMatrix(processNoiseState, nX, 1e-4);
        this.QthetaBase = normalizeCovMatrix(processNoiseParam, this.paramDim, defaultParamQDiag);

        // Initialize deterministic zero-mean centered ensemble around [initialState; theta0]
        const z0 = new Float64Array(this.augDim);
        for (let i = 0; i < nX; i++) z0[i] = Number(initialState[i]);
        for (let i = 0; i < this.paramDim; i++) z0[nX + i] = pCfg.theta0[i];
        this._clampAugmentedInPlace(z0);

        const L0 = choleskyLowerSafe(P0, this.minEigenvalue);
        const N = this.ensembleSize;
        const rawDraws = Array.from({ length: N }, () => {
            const g = new Float64Array(this.augDim);
            for (let i = 0; i < this.augDim; i++) g[i] = this._rng.gaussian();
            return g;
        });
        // Center draws to eliminate initial sample mean bias
        for (let i = 0; i < this.augDim; i++) {
            let mu = 0.0;
            for (let j = 0; j < N; j++) mu += rawDraws[j][i];
            mu /= N;
            for (let j = 0; j < N; j++) rawDraws[j][i] -= mu;
        }

        this.ensemble = new Array(N);
        for (let j = 0; j < N; j++) {
            const member = Float64Array.from(z0);
            const g = rawDraws[j];
            for (let i = 0; i < this.augDim; i++) {
                let d = 0.0;
                for (let k = 0; k <= i; k++) d += L0[i][k] * g[k];
                member[i] += d;
            }
            this._clampAugmentedInPlace(member);
            this.ensemble[j] = member;
        }

        this.time = 0.0;
        this.stepCount = 0;
        this._lastU = null;
        this._lastDt = this.defaultDt;
        this._qThetaScale = 1.0;
        this._currentInflation = this.inflationFactor;
        this._lastNis = 0.0;
        this._lastNisThreshold = chiSquareThreshold(1, this.nisConfidence);
        this._rollingNis = 0.0;
        this._regimeShiftCount = 0;
        this._regimeShiftActive = false;
        this._history = [];
    }

    _clampAugmentedInPlace(vec) {
        if (this.stateBounds) {
            for (let i = 0; i < this.stateDim; i++) {
                const b = this.stateBounds[i];
                if (b) vec[i] = clamp(vec[i], b[0], b[1]);
            }
        }
        for (let i = 0; i < this.paramDim; i++) {
            vec[this.stateDim + i] = clamp(vec[this.stateDim + i], this.paramLower[i], this.paramUpper[i]);
        }
        return vec;
    }

    _computeEnsembleStats() {
        const N = this.ensembleSize;
        const L = this.augDim;
        const mean = new Float64Array(L);
        for (let j = 0; j < N; j++) {
            const m = this.ensemble[j];
            for (let i = 0; i < L; i++) mean[i] += m[i];
        }
        for (let i = 0; i < L; i++) mean[i] /= N;

        const cov = makeZeroMat(L, L);
        const invDenom = 1.0 / Math.max(1, N - 1);
        for (let j = 0; j < N; j++) {
            const m = this.ensemble[j];
            for (let i = 0; i < L; i++) {
                const di = m[i] - mean[i];
                for (let k = i; k < L; k++) {
                    cov[i][k] += di * (m[k] - mean[k]);
                }
            }
        }
        for (let i = 0; i < L; i++) {
            for (let k = i; k < L; k++) {
                cov[i][k] *= invDenom;
                cov[k][i] = cov[i][k];
            }
        }
        return { mean, cov };
    }

    _sampleCenteredNoise(covMat) {
        const dim = covMat.length;
        const N = this.ensembleSize;
        let maxDiag = 0.0;
        for (let i = 0; i < dim; i++) {
            if (covMat[i][i] > maxDiag) maxDiag = covMat[i][i];
        }
        if (maxDiag <= 0.0) {
            return Array.from({ length: N }, () => new Float64Array(dim));
        }

        const Lf = choleskyLowerSafe(covMat, Math.min(this.minEigenvalue, maxDiag * 1e-12));
        const draws = Array.from({ length: N }, () => {
            const g = new Float64Array(dim);
            for (let i = 0; i < dim; i++) g[i] = this._rng.gaussian();
            return g;
        });
        for (let i = 0; i < dim; i++) {
            let mu = 0.0;
            for (let j = 0; j < N; j++) mu += draws[j][i];
            mu /= N;
            for (let j = 0; j < N; j++) draws[j][i] -= mu;
        }
        return draws.map(g => {
            const out = new Float64Array(dim);
            for (let i = 0; i < dim; i++) {
                let s = 0.0;
                for (let k = 0; k <= i; k++) s += Lf[i][k] * g[k];
                out[i] = s;
            }
            return out;
        });
    }

    /**
     * Forecast step: propagate every ensemble member through transitionFn,
     * add zero-mean process noise, apply multiplicative covariance inflation,
     * and enforce exact bounds projection.
     */
    predict(u = null, dt = this.defaultDt) {
        if (!(dt > 0.0) || !Number.isFinite(dt)) {
            throw new Error(`OnlineEnKFAdapter.predict requires positive finite dt (got ${dt})`);
        }
        const N = this.ensembleSize;
        const L = this.augDim;
        const nX = this.stateDim;
        const nP = this.paramDim;
        const dtScale = this.scaleQWithDt ? dt : 1.0;

        const QxEff = makeZeroMat(nX, nX);
        for (let i = 0; i < nX; i++) {
            for (let j = 0; j < nX; j++) QxEff[i][j] = this.Qx[i][j] * dtScale;
        }
        const QpEff = makeZeroMat(nP, nP);
        const qScale = this._qThetaScale * dtScale;
        for (let i = 0; i < nP; i++) {
            for (let j = 0; j < nP; j++) QpEff[i][j] = this.QthetaBase[i][j] * qScale;
        }

        const noiseX = this._sampleCenteredNoise(QxEff);
        const noiseP = this._sampleCenteredNoise(QpEff);

        for (let j = 0; j < N; j++) {
            const zS = this.ensemble[j];
            const xS = zS.subarray(0, nX);
            const thS = zS.subarray(nX, L);
            const pMap = makeParamMap(this.paramIds, zS, nX);
            const xNext = this.transitionFn(xS, thS, u, dt, pMap);
            const thNext = this.paramTransitionFn
                ? this.paramTransitionFn(thS, xS, u, dt, pMap)
                : thS;

            const zNext = new Float64Array(L);
            for (let i = 0; i < nX; i++) zNext[i] = Number(xNext[i]) + noiseX[j][i];
            for (let i = 0; i < nP; i++) zNext[nX + i] = Number(thNext[i]) + noiseP[j][i];
            this._clampAugmentedInPlace(zNext);
            this.ensemble[j] = zNext;
        }

        // Multiplicative covariance inflation around forecast ensemble mean
        const mean = new Float64Array(L);
        for (let j = 0; j < N; j++) {
            for (let i = 0; i < L; i++) mean[i] += this.ensemble[j][i];
        }
        for (let i = 0; i < L; i++) mean[i] /= N;

        const inf = this._currentInflation;
        if (inf > 1.0) {
            for (let j = 0; j < N; j++) {
                const m = this.ensemble[j];
                for (let i = 0; i < L; i++) {
                    m[i] = mean[i] + inf * (m[i] - mean[i]);
                }
                this._clampAugmentedInPlace(m);
            }
        }

        this.time += dt;
        this._lastU = u;
        this._lastDt = dt;

        const stats = this._computeEnsembleStats();
        return {
            time: this.time,
            state: Array.from(stats.mean.subarray(0, nX)),
            params: Array.from(stats.mean.subarray(nX, L)),
            paramMap: makeParamMap(this.paramIds, stats.mean, nX),
            covariance: stats.cov,
        };
    }

    _evalEnsembleObs(Rmat, u, dt) {
        const N = this.ensembleSize;
        const L = this.augDim;
        const nX = this.stateDim;
        const yEns = new Array(N);
        let nY = 0;

        for (let j = 0; j < N; j++) {
            const zS = this.ensemble[j];
            const xS = zS.subarray(0, nX);
            const thS = zS.subarray(nX, L);
            const pMap = makeParamMap(this.paramIds, zS, nX);
            const rawY = this.observationFn(xS, thS, u, dt, pMap);
            const yVec = typeof rawY === 'number' ? Float64Array.from([rawY]) : Float64Array.from(rawY);
            if (j === 0) nY = yVec.length;
            yEns[j] = yVec;
        }

        const zMean = new Float64Array(L);
        const yMean = new Float64Array(nY);
        for (let j = 0; j < N; j++) {
            const zm = this.ensemble[j];
            const ym = yEns[j];
            for (let i = 0; i < L; i++) zMean[i] += zm[i];
            for (let i = 0; i < nY; i++) yMean[i] += ym[i];
        }
        for (let i = 0; i < L; i++) zMean[i] /= N;
        for (let i = 0; i < nY; i++) yMean[i] /= N;

        const invDenom = 1.0 / Math.max(1, N - 1);
        const Sy = cloneMat(Rmat);
        const Pzy = makeZeroMat(L, nY);
        for (let j = 0; j < N; j++) {
            const zm = this.ensemble[j];
            const ym = yEns[j];
            for (let i = 0; i < nY; i++) {
                const dyi = ym[i] - yMean[i];
                for (let k = i; k < nY; k++) {
                    Sy[i][k] += invDenom * dyi * (ym[k] - yMean[k]);
                }
            }
            for (let i = 0; i < L; i++) {
                const dzi = zm[i] - zMean[i];
                for (let k = 0; k < nY; k++) {
                    Pzy[i][k] += invDenom * dzi * (ym[k] - yMean[k]);
                }
            }
        }
        for (let i = 0; i < nY; i++) {
            for (let k = 0; k < i; k++) Sy[i][k] = Sy[k][i];
        }
        const spdSy = ensureSPD(Sy, Math.max(this.minEigenvalue, 1e-12));
        return { nY, yEns, yMean, zMean, Sy: spdSy.matrix, Pzy };
    }

    /**
     * Analysis step with perturbed observations, adaptive NIS regime-shift inflation,
     * and exact bounds projection on every ensemble member.
     */
    update(yObs, R = this.defaultR, u = this._lastU, dt = this._lastDt) {
        const yVec = typeof yObs === 'number' ? Float64Array.from([yObs]) : Float64Array.from(yObs);
        const nY = yVec.length;
        if (nY === 0) throw new Error('OnlineEnKFAdapter.update requires non-empty observation vector');

        const Rmat = ensureSPD(normalizeCovMatrix(R, nY, 1e-4), Math.max(this.minEigenvalue, 1e-12)).matrix;
        const N = this.ensembleSize;
        const L = this.augDim;
        const nX = this.stateDim;
        const nP = this.paramDim;

        let obs = this._evalEnsembleObs(Rmat, u, dt);
        const innovRaw = new Float64Array(nY);
        for (let i = 0; i < nY; i++) innovRaw[i] = yVec[i] - obs.yMean[i];

        const LsRaw = choleskyLowerSafe(obs.Sy, this.minEigenvalue);
        const sInvNu = solveCholeskyVec(LsRaw, innovRaw);
        let nis = 0.0;
        for (let i = 0; i < nY; i++) nis += innovRaw[i] * sInvNu[i];
        nis = Math.max(0.0, nis);

        const threshold = this.nisThresholdOverride ?? chiSquareThreshold(nY, this.nisConfidence);
        let regimeShiftDetected = false;

        if (this.adaptiveInflationEnabled) {
            if (nis > threshold) {
                regimeShiftDetected = true;
                this._regimeShiftCount += 1;
                this._regimeShiftActive = true;
                const excess = nis / Math.max(1e-9, threshold);
                this._qThetaScale = Math.min(
                    this.adaptiveQMaxScale,
                    Math.max(this._qThetaScale * 2.2, excess * 6.0)
                );
                this._currentInflation = Math.min(
                    this.adaptiveInflationMax,
                    Math.max(this.inflationFactor, 1.0 + (this.adaptiveInflationMax - 1.0) * Math.min(1.0, Math.sqrt(excess) / 3.0))
                );

                // Adaptive parameter ensemble spread rejuvenation around current mean
                const rejuvCov = makeZeroMat(nP, nP);
                const spreadScale = clamp(Math.sqrt(excess) / 4.0, 0.35, 1.0);
                for (let i = 0; i < nP; i++) {
                    const span = Number.isFinite(this.paramUpper[i] - this.paramLower[i])
                        ? Math.max(1e-3, this.paramUpper[i] - this.paramLower[i])
                        : Math.max(1.0, Math.abs(obs.zMean[nX + i]));
                    rejuvCov[i][i] = Math.pow(this.regimeRejuvenationFraction * spreadScale * span, 2);
                }
                const jitterP = this._sampleCenteredNoise(rejuvCov);
                for (let j = 0; j < N; j++) {
                    const m = this.ensemble[j];
                    for (let i = 0; i < nP; i++) {
                        const idx = nX + i;
                        m[idx] = obs.zMean[idx] + this._currentInflation * (m[idx] - obs.zMean[idx]) + jitterP[j][i];
                    }
                    this._clampAugmentedInPlace(m);
                }
                obs = this._evalEnsembleObs(Rmat, u, dt);
            } else {
                this._qThetaScale = Math.max(1.0, 1.0 + (this._qThetaScale - 1.0) * this.adaptiveQDecay);
                this._currentInflation = this.inflationFactor + (this._currentInflation - this.inflationFactor) * this.adaptiveQDecay;
                if (this._qThetaScale <= 1.05) this._regimeShiftActive = false;
            }
        }

        // Kalman gain K = P_zy * S_y^{-1}
        const Ls = choleskyLowerSafe(obs.Sy, this.minEigenvalue);
        const KT = solveCholeskyMat(Ls, matTranspose(obs.Pzy));
        const K = matTranspose(KT); // L x nY

        // Zero-mean perturbed observations
        const obsNoise = this.perturbObservations
            ? this._sampleCenteredNoise(Rmat)
            : Array.from({ length: N }, () => new Float64Array(nY));

        for (let j = 0; j < N; j++) {
            const m = this.ensemble[j];
            const ym = obs.yEns[j];
            const eps = obsNoise[j];
            for (let i = 0; i < L; i++) {
                let delta = 0.0;
                for (let k = 0; k < nY; k++) {
                    delta += K[i][k] * (yVec[k] + eps[k] - ym[k]);
                }
                m[i] += delta;
            }
            this._clampAugmentedInPlace(m);
        }

        this.stepCount += 1;
        this._lastNis = nis;
        this._lastNisThreshold = threshold;
        this._rollingNis = this.stepCount === 1 ? nis : 0.85 * this._rollingNis + 0.15 * nis;

        let innovNormSq = 0.0;
        for (let i = 0; i < nY; i++) innovNormSq += innovRaw[i] * innovRaw[i];

        const stats = this._computeEnsembleStats();
        const paramEst = this.getParameterEstimates(stats);
        const entry = {
            step: this.stepCount,
            time: this.time,
            state: Array.from(stats.mean.subarray(0, nX)),
            params: [...paramEst.mean],
            paramMap: { ...paramEst.meanMap },
            paramStd: [...paramEst.std],
            nis,
            nisThreshold: threshold,
            regimeShiftDetected,
            inflationFactor: this._currentInflation,
            qThetaScale: this._qThetaScale,
            innovationNorm: Math.sqrt(innovNormSq),
        };
        this._history.push(entry);
        if (this._history.length > this.windowSize) {
            this._history.shift();
        }

        return {
            ...entry,
            innovation: Array.from(innovRaw),
            covariance: stats.cov,
        };
    }

    /**
     * Real-time step: predict(u, dt) followed by update(yObs, R, u, dt).
     */
    step(u, yObs, dt = this.defaultDt, R = this.defaultR) {
        this.predict(u, dt);
        return this.update(yObs, R, u, dt);
    }

    getParameterEstimates(precomputedStats = null) {
        const stats = precomputedStats ?? this._computeEnsembleStats();
        const nX = this.stateDim;
        const nP = this.paramDim;
        const mean = new Array(nP);
        const std = new Array(nP);
        const ci95 = new Array(nP);
        const meanMap = {};
        const stdMap = {};
        const ci95Map = {};
        const perParameter = {};

        for (let i = 0; i < nP; i++) {
            const id = this.paramIds[i];
            const mu = stats.mean[nX + i];
            const s = Math.sqrt(Math.max(0.0, stats.cov[nX + i][nX + i]));
            const lo = clamp(mu - Z_95 * s, this.paramLower[i], this.paramUpper[i]);
            const hi = clamp(mu + Z_95 * s, this.paramLower[i], this.paramUpper[i]);
            mean[i] = mu;
            std[i] = s;
            ci95[i] = [lo, hi];
            meanMap[id] = mu;
            stdMap[id] = s;
            ci95Map[id] = [lo, hi];
            perParameter[id] = {
                id,
                mean: mu,
                std: s,
                ci95: [lo, hi],
                bounds: [this.paramLower[i], this.paramUpper[i]],
            };
        }

        return {
            paramIds: [...this.paramIds],
            mean,
            meanMap,
            std,
            stdMap,
            ci95,
            ci95Map,
            nis: this._lastNis,
            nisThreshold: this._lastNisThreshold,
            rollingNis: this._rollingNis,
            regimeShiftCount: this._regimeShiftCount,
            regimeShiftActive: this._regimeShiftActive,
            inflationFactor: this._currentInflation,
            qThetaScale: this._qThetaScale,
            perParameter,
        };
    }

    getStateEstimate() {
        const stats = this._computeEnsembleStats();
        const nX = this.stateDim;
        const stateCov = makeZeroMat(nX, nX);
        for (let i = 0; i < nX; i++) {
            for (let j = 0; j < nX; j++) stateCov[i][j] = stats.cov[i][j];
        }
        return {
            state: Array.from(stats.mean.subarray(0, nX)),
            covariance: stateCov,
            time: this.time,
            stepCount: this.stepCount,
        };
    }

    getHistory() {
        return this._history.map(h => ({
            ...h,
            state: [...h.state],
            params: [...h.params],
            paramMap: { ...h.paramMap },
            paramStd: [...h.paramStd],
        }));
    }

    save() {
        return {
            version: 1,
            type: 'OnlineEnKFAdapter',
            stateDim: this.stateDim,
            paramDim: this.paramDim,
            ensembleSize: this.ensembleSize,
            paramIds: [...this.paramIds],
            ensemble: this.ensemble.map(m => Array.from(m)),
            rng: this._rng.save(),
            time: this.time,
            stepCount: this.stepCount,
            qThetaScale: this._qThetaScale,
            currentInflation: this._currentInflation,
            lastNis: this._lastNis,
            lastNisThreshold: this._lastNisThreshold,
            rollingNis: this._rollingNis,
            regimeShiftCount: this._regimeShiftCount,
            regimeShiftActive: this._regimeShiftActive,
            lastDt: this._lastDt,
            history: this.getHistory(),
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.type !== 'OnlineEnKFAdapter') {
            throw new Error('OnlineEnKFAdapter.load requires a valid OnlineEnKFAdapter snapshot');
        }
        if (
            snapshot.stateDim !== this.stateDim ||
            snapshot.paramDim !== this.paramDim ||
            snapshot.ensembleSize !== this.ensembleSize
        ) {
            throw new Error('OnlineEnKFAdapter.load dimension or ensembleSize mismatch');
        }
        this.ensemble = snapshot.ensemble.map(m => {
            const arr = Float64Array.from(m);
            this._clampAugmentedInPlace(arr);
            return arr;
        });
        this._rng.load(snapshot.rng);
        this.time = Number(snapshot.time) || 0.0;
        this.stepCount = snapshot.stepCount | 0;
        this._qThetaScale = Math.max(1.0, Number(snapshot.qThetaScale) || 1.0);
        this._currentInflation = Math.max(1.0, Number(snapshot.currentInflation) || this.inflationFactor);
        this._lastNis = Number(snapshot.lastNis) || 0.0;
        this._lastNisThreshold = Number(snapshot.lastNisThreshold) || this._lastNisThreshold;
        this._rollingNis = Number(snapshot.rollingNis) || 0.0;
        this._regimeShiftCount = snapshot.regimeShiftCount | 0;
        this._regimeShiftActive = Boolean(snapshot.regimeShiftActive);
        this._lastDt = Number(snapshot.lastDt) || this.defaultDt;
        this._history = Array.isArray(snapshot.history)
            ? snapshot.history.slice(-this.windowSize).map(h => ({
                ...h,
                state: [...h.state],
                params: [...h.params],
                paramMap: { ...h.paramMap },
                paramStd: [...h.paramStd],
            }))
            : [];
    }
}

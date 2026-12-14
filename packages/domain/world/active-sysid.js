/**
 * Uncertainty-Conditioned Active System Identification (Section 6)
 * for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies,
 * compatible with Node >=22 and browsers, strict SI units throughout.
 *
 * Implements:
 *   - EXPERIMENT_FAMILIES            : Frozen catalog of the 8 mandated experiment families
 *   - EXECUTION_MODES                : Frozen list of execution modes ('simulated', 'recorded_import', 'physical_device')
 *   - EVIDENCE_KINDS                 : Frozen list of provenance tags ('synthetic_recovery', 'empirical_calibration')
 *   - computeFisherEIG               : Exact linearized Gaussian EIG + A-optimal variance reduction via Cholesky / Jacobi eigendecomposition
 *   - computeEnsembleEIG             : Ensemble predictive covariance mutual-information EIG
 *   - computeModelDisagreementEIG    : Multi-model Jensen-Shannon / predictive-disagreement EIG
 *   - computeStateActionCoverageBonus: RBF novelty score for poorly constrained operating regimes
 *   - proposeStandardExperiments     : Concrete parameterized protocol generator for all 8 families
 *   - ActiveSysIdPlanner             : Cost-normalized EIG experiment scorer & ranker
 *   - ExperimentExecutor             : Provenance-tagged executor with mandatory safety-envelope & authorization gate
 */

// ---------------------------------------------------------------------------
// 1. Canonical Catalogs & Enums
// ---------------------------------------------------------------------------

export const EXECUTION_MODES = Object.freeze([
    'simulated',
    'recorded_import',
    'physical_device',
]);

export const EVIDENCE_KINDS = Object.freeze([
    'synthetic_recovery',
    'empirical_calibration',
]);

export const EXPERIMENT_FAMILIES = Object.freeze({
    impact_modal_excitation: Object.freeze({
        id: 'impact_modal_excitation',
        name: 'Impact Modal Excitation',
        description: 'Vary impact location and velocity to excite structural eigenmodes, resonance frequencies, and modal damping.',
        targetParameters: Object.freeze(['modal_frequencies_hz', 'modal_damping_ratios', 'mode_shapes', 'structural_stiffness']),
        observables: Object.freeze(['acceleration_spectrum', 'acoustic_spectrum', 'ringdown_envelope']),
        defaultCostModel: Object.freeze({ timeS: 4.0, energyJ: 1.5, wearScore: 0.15, acquisitionCost: 1.0 }),
        safetyClass: 'impulse_contact',
    }),
    controlled_load_stiffness: Object.freeze({
        id: 'controlled_load_stiffness',
        name: 'Controlled Load Stiffness Disambiguation',
        description: 'Apply static/quasi-static deadweight loads and dynamic harmonic/step loads to disambiguate stiffness from mass.',
        targetParameters: Object.freeze(['stiffness_n_m', 'mass_kg', 'damping_ns_m', 'nonlinear_stiffening']),
        observables: Object.freeze(['static_deflection_m', 'applied_force_n', 'frequency_response']),
        defaultCostModel: Object.freeze({ timeS: 8.0, energyJ: 3.0, wearScore: 0.08, acquisitionCost: 1.2 }),
        safetyClass: 'quasi_static_load',
    }),
    stribeck_sliding_sweep: Object.freeze({
        id: 'stribeck_sliding_sweep',
        name: 'Stribeck Sliding Sweep',
        description: 'Multi-velocity and multi-normal-force sliding sweeps spanning stick, Stribeck transition, and kinetic regimes for mu_s, mu_k, and v_s.',
        targetParameters: Object.freeze(['mu_static', 'mu_kinetic', 'stribeck_velocity_ms', 'adhesion_n', 'viscous_coeff']),
        observables: Object.freeze(['tangential_force_n', 'normal_force_n', 'slip_velocity_ms']),
        defaultCostModel: Object.freeze({ timeS: 10.0, energyJ: 5.0, wearScore: 0.35, acquisitionCost: 1.5 }),
        safetyClass: 'sustained_sliding_contact',
    }),
    joint_excitation_chirp: Object.freeze({
        id: 'joint_excitation_chirp',
        name: 'Joint Excitation Chirp / Step / PRBS',
        description: 'Step, logarithmic chirp, and PRBS joint excitation profiles to identify actuator PD gains, latency, backlash, and structural vibration.',
        targetParameters: Object.freeze(['kp', 'kd', 'control_latency_s', 'backlash_rad', 'joint_inertia', 'joint_damping']),
        observables: Object.freeze(['joint_position_rad', 'joint_velocity_rads', 'motor_torque_nm']),
        defaultCostModel: Object.freeze({ timeS: 6.0, energyJ: 12.0, wearScore: 0.20, acquisitionCost: 1.3 }),
        safetyClass: 'active_actuator_motion',
    }),
    articulated_travel_sweep: Object.freeze({
        id: 'articulated_travel_sweep',
        name: 'Articulated Travel Sweep',
        description: 'Full-travel open/close sweeps for drawers and hinged doors at multiple velocities to separate rail/hinge Coulomb friction, viscous damping, and end-stop compliance.',
        targetParameters: Object.freeze(['rail_coulomb_friction', 'rail_viscous_damping', 'travel_limits', 'endstop_stiffness']),
        observables: Object.freeze(['pull_force_n', 'joint_displacement', 'joint_velocity']),
        defaultCostModel: Object.freeze({ timeS: 12.0, energyJ: 6.0, wearScore: 0.18, acquisitionCost: 1.4 }),
        safetyClass: 'articulated_manipulation',
    }),
    key_velocity_probe: Object.freeze({
        id: 'key_velocity_probe',
        name: 'Key Velocity Probe',
        description: 'Multi-velocity key press probing switch force-displacement profile, tactile peak, actuation travel, and release hysteresis.',
        targetParameters: Object.freeze(['actuation_force_n', 'actuation_travel_m', 'bottom_out_stiffness', 'hysteresis_m']),
        observables: Object.freeze(['vertical_force_n', 'plunger_displacement_m', 'electrical_switch_state']),
        defaultCostModel: Object.freeze({ timeS: 3.0, energyJ: 0.4, wearScore: 0.05, acquisitionCost: 0.8 }),
        safetyClass: 'precision_micro_contact',
    }),
    piano_strike_decay: Object.freeze({
        id: 'piano_strike_decay',
        name: 'Piano Strike & Decay Probe',
        description: 'Multi-velocity hammer strikes with sustain/release variations to identify modal decay rates, harmonic spectra, and sympathetic string coupling.',
        targetParameters: Object.freeze(['modal_decay_rates', 'harmonic_amplitudes', 'hammer_felt_stiffness', 'sympathetic_coupling']),
        observables: Object.freeze(['audio_waveform', 'key_velocity_ms', 'damper_state']),
        defaultCostModel: Object.freeze({ timeS: 7.0, energyJ: 1.0, wearScore: 0.06, acquisitionCost: 1.0 }),
        safetyClass: 'percussive_acoustic',
    }),
    multiview_camera_capture: Object.freeze({
        id: 'multiview_camera_capture',
        name: 'Multi-View Camera Capture',
        description: 'Acquire additional calibrated camera viewpoints to resolve occluded geometry, 6-DoF object pose, and collision proxy uncertainty.',
        targetParameters: Object.freeze(['object_pose_6dof', 'bounding_geometry', 'surface_normals', 'occlusion_extent']),
        observables: Object.freeze(['rgb_image', 'depth_map', 'camera_extrinsics']),
        defaultCostModel: Object.freeze({ timeS: 2.5, energyJ: 0.5, wearScore: 0.0, acquisitionCost: 0.6 }),
        safetyClass: 'non_contact_perception',
    }),
});

const EXECUTION_MODE_SET = new Set(EXECUTION_MODES);

// ---------------------------------------------------------------------------
// 2. Numerically Stable Dense Linear Algebra (arbitrary dimension d)
// ---------------------------------------------------------------------------

function isFiniteNumber(x) {
    return typeof x === 'number' && Number.isFinite(x);
}

function asMatrix2D(mat, name = 'matrix') {
    if (isFiniteNumber(mat)) return [[mat]];
    if (!Array.isArray(mat) || mat.length === 0) {
        throw new Error(`${name} must be a non-empty 2D array (or scalar)`);
    }
    if (!Array.isArray(mat[0])) {
        // Treat 1D vector as 1 x d row matrix
        if (!mat.every(isFiniteNumber)) {
            throw new Error(`${name} contains non-finite numbers`);
        }
        return [mat.slice()];
    }
    const cols = mat[0].length;
    if (cols === 0) throw new Error(`${name} has empty rows`);
    const out = new Array(mat.length);
    for (let i = 0; i < mat.length; i++) {
        const row = mat[i];
        if (!Array.isArray(row) || row.length !== cols) {
            throw new Error(`${name} row ${i} length mismatch (expected ${cols})`);
        }
        const copy = new Array(cols);
        for (let j = 0; j < cols; j++) {
            const v = row[j];
            if (!isFiniteNumber(v)) {
                throw new Error(`${name}[${i}][${j}] is not a finite number`);
            }
            copy[j] = v;
        }
        out[i] = copy;
    }
    return out;
}

function asCovarianceMatrix(cov, dim, name = 'covariance', { requirePositiveDefinite = false } = {}) {
    if (isFiniteNumber(cov)) {
        if (requirePositiveDefinite ? !(cov > 0) : !(cov >= 0)) {
            throw new Error(`${name} scalar must be ${requirePositiveDefinite ? '> 0' : '>= 0'}`);
        }
        const M = matZeros(dim, dim);
        for (let i = 0; i < dim; i++) M[i][i] = cov;
        return M;
    }
    if (Array.isArray(cov) && cov.length > 0 && !Array.isArray(cov[0])) {
        if (cov.length !== dim) {
            throw new Error(`${name} diagonal length ${cov.length} does not match expected dimension ${dim}`);
        }
        const M = matZeros(dim, dim);
        for (let i = 0; i < dim; i++) {
            const v = cov[i];
            if (!isFiniteNumber(v) || (requirePositiveDefinite ? !(v > 0) : !(v >= 0))) {
                throw new Error(`${name}[${i}] must be finite and ${requirePositiveDefinite ? '> 0' : '>= 0'}`);
            }
            M[i][i] = v;
        }
        return M;
    }
    const M = asMatrix2D(cov, name);
    if (M.length !== M[0].length) {
        throw new Error(`${name} must be square (got ${M.length}x${M[0].length})`);
    }
    if (dim !== undefined && M.length !== dim) {
        throw new Error(`${name} dimension ${M.length} does not match expected ${dim}`);
    }
    return matSymmetrize(M);
}

function matZeros(rows, cols) {
    const out = new Array(rows);
    for (let i = 0; i < rows; i++) out[i] = new Array(cols).fill(0);
    return out;
}

function matEye(n) {
    const I = matZeros(n, n);
    for (let i = 0; i < n; i++) I[i][i] = 1;
    return I;
}

function matSymmetrize(A) {
    const n = A.length;
    const S = matZeros(n, n);
    for (let i = 0; i < n; i++) {
        S[i][i] = A[i][i];
        for (let j = i + 1; j < n; j++) {
            const avg = 0.5 * (A[i][j] + A[j][i]);
            S[i][j] = avg;
            S[j][i] = avg;
        }
    }
    return S;
}

function matTranspose(A) {
    const r = A.length;
    const c = A[0].length;
    const T = matZeros(c, r);
    for (let i = 0; i < r; i++) {
        for (let j = 0; j < c; j++) {
            T[j][i] = A[i][j];
        }
    }
    return T;
}

function matMul(A, B) {
    const r = A.length;
    const kLen = A[0].length;
    const c = B[0].length;
    if (B.length !== kLen) {
        throw new Error(`Matrix multiplication dimension mismatch: (${r}x${kLen}) * (${B.length}x${c})`);
    }
    const C = matZeros(r, c);
    for (let i = 0; i < r; i++) {
        const Ai = A[i];
        const Ci = C[i];
        for (let k = 0; k < kLen; k++) {
            const aik = Ai[k];
            if (aik === 0) continue;
            const Bk = B[k];
            for (let j = 0; j < c; j++) {
                Ci[j] += aik * Bk[j];
            }
        }
    }
    return C;
}

function matAdd(A, B) {
    const r = A.length;
    const c = A[0].length;
    const C = matZeros(r, c);
    for (let i = 0; i < r; i++) {
        for (let j = 0; j < c; j++) {
            C[i][j] = A[i][j] + B[i][j];
        }
    }
    return C;
}

function matSub(A, B) {
    const r = A.length;
    const c = A[0].length;
    const C = matZeros(r, c);
    for (let i = 0; i < r; i++) {
        for (let j = 0; j < c; j++) {
            C[i][j] = A[i][j] - B[i][j];
        }
    }
    return C;
}

function matTrace(A) {
    let tr = 0;
    for (let i = 0; i < A.length; i++) tr += A[i][i];
    return tr;
}

function matVecMul(A, v) {
    const r = A.length;
    const c = A[0].length;
    const out = new Array(r).fill(0);
    for (let i = 0; i < r; i++) {
        let s = 0;
        const row = A[i];
        for (let j = 0; j < c; j++) s += row[j] * v[j];
        out[i] = s;
    }
    return out;
}

function vecDot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

/**
 * Cholesky decomposition A = L * L^T for symmetric positive-definite A.
 * Throws if A is not positive definite.
 */
function choleskyDecompose(A) {
    const n = A.length;
    const L = matZeros(n, n);
    for (let i = 0; i < n; i++) {
        for (let j = 0; j <= i; j++) {
            let sum = A[i][j];
            for (let k = 0; k < j; k++) {
                sum -= L[i][k] * L[j][k];
            }
            if (i === j) {
                if (!(sum > 0) || !Number.isFinite(sum)) {
                    throw new Error(`Matrix is not positive definite at pivot ${i} (val=${sum})`);
                }
                L[i][j] = Math.sqrt(sum);
            } else {
                L[i][j] = sum / L[j][j];
            }
        }
    }
    return L;
}

/**
 * Solve L * X = B for lower-triangular L and matrix B (n x m).
 */
function solveLowerTriangular(L, B) {
    const n = L.length;
    const m = B[0].length;
    const X = matZeros(n, m);
    for (let i = 0; i < n; i++) {
        const diag = L[i][i];
        for (let col = 0; col < m; col++) {
            let sum = B[i][col];
            for (let k = 0; k < i; k++) sum -= L[i][k] * X[k][col];
            X[i][col] = sum / diag;
        }
    }
    return X;
}

/**
 * Solve L^T * X = B for lower-triangular L and matrix B (n x m).
 */
function solveUpperTriangularTranspose(L, B) {
    const n = L.length;
    const m = B[0].length;
    const X = matZeros(n, m);
    for (let i = n - 1; i >= 0; i--) {
        const diag = L[i][i];
        for (let col = 0; col < m; col++) {
            let sum = B[i][col];
            for (let k = i + 1; k < n; k++) sum -= L[k][i] * X[k][col];
            X[i][col] = sum / diag;
        }
    }
    return X;
}

/**
 * Solve A * X = B given Cholesky factor L of A = L L^T.
 */
function choleskySolveMatrix(L, B) {
    const Y = solveLowerTriangular(L, B);
    return solveUpperTriangularTranspose(L, Y);
}

/**
 * Exact log(det(A)) from Cholesky factor L: 2 * sum_i log(L[i][i]).
 */
function choleskyLogDet(L) {
    let s = 0;
    for (let i = 0; i < L.length; i++) s += Math.log(L[i][i]);
    return 2 * s;
}

/**
 * Symmetric Jacobi eigendecomposition A = V * diag(eigenvalues) * V^T.
 * Returns eigenvalues sorted descending and matching orthonormal eigenvectors (as columns in V and rows in vectors).
 */
function symmetricEigen(A, maxSweeps = 100) {
    const n = A.length;
    if (n === 0) return { eigenvalues: [], eigenvectors: [] };
    if (n === 1) return { eigenvalues: [A[0][0]], eigenvectors: [[1]] };

    const D = matSymmetrize(A);
    const V = matEye(n);

    for (let sweep = 0; sweep < maxSweeps; sweep++) {
        let maxOff = 0;
        for (let p = 0; p < n; p++) {
            for (let q = p + 1; q < n; q++) {
                const apq = Math.abs(D[p][q]);
                if (apq > maxOff) maxOff = apq;
            }
        }
        if (maxOff <= 1e-14) break;

        for (let p = 0; p < n; p++) {
            for (let q = p + 1; q < n; q++) {
                const apq = D[p][q];
                if (Math.abs(apq) <= 1e-15) continue;
                const app = D[p][p];
                const aqq = D[q][q];
                const tau = (aqq - app) / (2 * apq);
                const t = tau >= 0
                    ? 1 / (tau + Math.sqrt(1 + tau * tau))
                    : -1 / (-tau + Math.sqrt(1 + tau * tau));
                const c = 1 / Math.sqrt(1 + t * t);
                const s = t * c;

                D[p][p] = app - t * apq;
                D[q][q] = aqq + t * apq;
                D[p][q] = 0;
                D[q][p] = 0;

                for (let k = 0; k < n; k++) {
                    if (k === p || k === q) continue;
                    const dkp = D[k][p];
                    const dkq = D[k][q];
                    D[k][p] = c * dkp - s * dkq;
                    D[p][k] = D[k][p];
                    D[k][q] = s * dkp + c * dkq;
                    D[q][k] = D[k][q];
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

    const pairs = new Array(n);
    for (let i = 0; i < n; i++) {
        const vec = new Array(n);
        for (let k = 0; k < n; k++) vec[k] = V[k][i];
        pairs[i] = { val: D[i][i], vec };
    }
    pairs.sort((a, b) => b.val - a.val);

    return {
        eigenvalues: pairs.map(p => p.val),
        eigenvectors: pairs.map(p => p.vec),
    };
}

// ---------------------------------------------------------------------------
// 3. Practical Expected Information Gain (EIG) Estimators
// ---------------------------------------------------------------------------

/**
 * Exact linearized Gaussian expected information gain:
 *   EIG(a) = 0.5 * log det(I + Sigma_post * J_a^T * R_a^{-1} * J_a)
 *          = 0.5 * log det(I_m + L_R^{-1} * J_a * Sigma_post * J_a^T * L_R^{-T})
 *
 * Also computes:
 *   - Fisher information matrix F_a = J_a^T * R_a^{-1} * J_a
 *   - Expected posterior covariance (Joseph-stabilized Kalman update)
 *   - A-optimal trace variance reduction Delta tr(Sigma)
 *   - Degenerate/principal uncertainty direction analysis
 *
 * @param {object} params
 * @param {number|number[]|number[][]} params.posteriorCov - Current posterior covariance Sigma_post (d x d)
 * @param {number|number[]|number[][]} params.jacobian     - Observation sensitivity J_a (m x d)
 * @param {number|number[]|number[][]} params.noiseCov     - Observation noise covariance R_a (m x m, diagonal array, or scalar variance)
 * @param {string[]} [params.parameterNames]               - Optional names for the d parameters
 */
export function computeFisherEIG({
    posteriorCov,
    jacobian,
    noiseCov,
    parameterNames = null,
} = {}) {
    const J = asMatrix2D(jacobian, 'jacobian');
    const m = J.length;
    const d = J[0].length;

    const Sigma = asCovarianceMatrix(posteriorCov, d, 'posteriorCov', { requirePositiveDefinite: false });
    const R = asCovarianceMatrix(noiseCov, m, 'noiseCov', { requirePositiveDefinite: true });

    // Validate Sigma is PSD via symmetric eigendecomposition (handles rank-deficient priors cleanly)
    const sigmaEig = symmetricEigen(Sigma);
    const minEig = sigmaEig.eigenvalues[sigmaEig.eigenvalues.length - 1];
    if (minEig < -1e-9 * Math.max(1, sigmaEig.eigenvalues[0])) {
        throw new Error(`posteriorCov is not positive semidefinite (min eigenvalue = ${minEig})`);
    }

    // Cholesky of R: R = L_R * L_R^T
    const LR = choleskyDecompose(R);

    // Compute whitened Jacobian W = L_R^{-1} * J (m x d)
    const W = solveLowerTriangular(LR, J);

    // Fisher information F_a = J^T * R^{-1} * J = W^T * W (d x d)
    const WT = matTranspose(W);
    const fisherInfo = matSymmetrize(matMul(WT, W));

    // Exact symmetric form for log det(I + Sigma * F_a):
    // Form S_obs = I_m + W * Sigma * W^T (m x m, strictly SPD with eigenvalues >= 1)
    const WSigma = matMul(W, Sigma);
    const WSigmaWT = matMul(WSigma, WT);
    const Sobs = matSymmetrize(matAdd(matEye(m), WSigmaWT));
    const LSobs = choleskyDecompose(Sobs);
    const eigNats = Math.max(0, 0.5 * choleskyLogDet(LSobs));

    // Expected posterior covariance via Joseph-stabilized Kalman update:
    // S = R + J * Sigma * J^T (m x m SPD)
    const JSigma = matMul(J, Sigma);
    const JT = matTranspose(J);
    const S = matSymmetrize(matAdd(R, matMul(JSigma, JT)));
    const LS = choleskyDecompose(S);

    // K^T = S^{-1} * (J * Sigma) => K = Sigma * J^T * S^{-1} (d x m)
    const KT = choleskySolveMatrix(LS, JSigma);
    const K = matTranspose(KT);

    // Joseph form: Sigma_exp = (I - K J) Sigma (I - K J)^T + K R K^T
    const IminusKJ = matSub(matEye(d), matMul(K, J));
    const term1 = matMul(matMul(IminusKJ, Sigma), matTranspose(IminusKJ));
    const term2 = matMul(matMul(K, R), KT);
    const expectedPosteriorCov = matSymmetrize(matAdd(term1, term2));

    const priorTrace = matTrace(Sigma);
    const expectedPosteriorTrace = matTrace(expectedPosteriorCov);
    const varianceReduction = Math.max(0, priorTrace - expectedPosteriorTrace);
    const relativeVarianceReduction = priorTrace > 0 ? varianceReduction / priorTrace : 0;

    // Targeted degenerate / principal uncertainty direction analysis
    const principalVec = sigmaEig.eigenvectors[0];
    const principalPriorVar = Math.max(0, sigmaEig.eigenvalues[0]);
    const principalPostVar = Math.max(0, vecDot(principalVec, matVecMul(expectedPosteriorCov, principalVec)));
    const principalFisher = Math.max(0, vecDot(principalVec, matVecMul(fisherInfo, principalVec)));
    const principalReduction = Math.max(0, principalPriorVar - principalPostVar);
    const principalRelativeReduction = principalPriorVar > 0 ? principalReduction / principalPriorVar : 0;

    const topComponents = principalVec
        .map((loading, idx) => ({
            index: idx,
            name: Array.isArray(parameterNames) && parameterNames[idx] ? parameterNames[idx] : `theta_${idx}`,
            loading,
            absLoading: Math.abs(loading),
        }))
        .sort((a, b) => b.absLoading - a.absLoading);

    return {
        eigNats,
        eigBits: eigNats / Math.LN2,
        fisherInfo,
        priorTrace,
        expectedPosteriorTrace,
        varianceReduction,
        relativeVarianceReduction,
        expectedPosteriorCov,
        priorEigenvalues: sigmaEig.eigenvalues,
        targetedDegenerateDirection: {
            direction: principalVec,
            priorVariance: principalPriorVar,
            expectedPosteriorVariance: principalPostVar,
            varianceReduction: principalReduction,
            relativeVarianceReduction: principalRelativeReduction,
            fisherInformationAlongDirection: principalFisher,
            dominantParameters: topComponents.slice(0, Math.min(3, d)),
        },
    };
}

/**
 * Ensemble mutual-information / variance-reduction EIG across posterior draws {theta^(k)}:
 *   EIG(a) = 0.5 * log det(I + R^{-1} * Cov_k[y_hat(a, theta^(k))])
 *
 * @param {object} params
 * @param {Array<number|number[]>} params.predictedOutputs - Ensemble predictions y_hat(a, theta^(k)), length K >= 2
 * @param {number|number[]} [params.noiseStd]              - Observation noise std dev (scalar or per-dim array)
 * @param {number|number[]|number[][]} [params.noiseCov]   - Explicit observation noise covariance R (overrides noiseStd)
 */
export function computeEnsembleEIG({
    predictedOutputs,
    noiseStd = null,
    noiseCov = null,
} = {}) {
    if (!Array.isArray(predictedOutputs) || predictedOutputs.length < 2) {
        throw new Error('computeEnsembleEIG requires at least 2 ensemble predictions');
    }

    const K = predictedOutputs.length;
    const vectors = predictedOutputs.map((y, idx) => {
        if (isFiniteNumber(y)) return [y];
        if (Array.isArray(y) && y.length > 0 && y.every(isFiniteNumber)) return y.slice();
        throw new Error(`predictedOutputs[${idx}] must be a finite number or non-empty numeric vector`);
    });

    const m = vectors[0].length;
    for (let k = 1; k < K; k++) {
        if (vectors[k].length !== m) {
            throw new Error(`predictedOutputs[${k}] length ${vectors[k].length} does not match ${m}`);
        }
    }

    const R = resolveNoiseCov({ noiseCov, noiseStd, dim: m });

    // Sample mean and unbiased sample covariance Cov_k[y_hat]
    const mean = new Array(m).fill(0);
    for (let k = 0; k < K; k++) {
        for (let j = 0; j < m; j++) mean[j] += vectors[k][j];
    }
    for (let j = 0; j < m; j++) mean[j] /= K;

    const cov = matZeros(m, m);
    const invDenom = 1 / (K - 1);
    for (let k = 0; k < K; k++) {
        for (let i = 0; i < m; i++) {
            const di = vectors[k][i] - mean[i];
            for (let j = i; j < m; j++) {
                cov[i][j] += di * (vectors[k][j] - mean[j]) * invDenom;
            }
        }
    }
    for (let i = 0; i < m; i++) {
        for (let j = 0; j < i; j++) cov[i][j] = cov[j][i];
    }

    // EIG = 0.5 * log det(I + L_R^{-1} * cov * L_R^{-T})
    const LR = choleskyDecompose(R);
    // Solve LR * Y = cov => Y = L_R^{-1} * cov, then solve LR * Z = Y^T => Z^T = L_R^{-1} * cov * L_R^{-T}
    const Y = solveLowerTriangular(LR, cov);
    const Z = solveLowerTriangular(LR, matTranspose(Y));
    const whitenedCov = matSymmetrize(matTranspose(Z));
    const M = matSymmetrize(matAdd(matEye(m), whitenedCov));
    const LM = choleskyDecompose(M);
    const eigNats = Math.max(0, 0.5 * choleskyLogDet(LM));

    const predictiveVarianceTrace = matTrace(cov);
    const noiseTrace = matTrace(R);

    return {
        eigNats,
        eigBits: eigNats / Math.LN2,
        predictiveMean: mean,
        predictiveCov: cov,
        predictiveVarianceTrace,
        signalToNoiseRatio: noiseTrace > 0 ? predictiveVarianceTrace / noiseTrace : 0,
        ensembleSize: K,
    };
}

function resolveNoiseCov({ noiseCov, noiseStd, dim }) {
    if (noiseCov !== null && noiseCov !== undefined) {
        return asCovarianceMatrix(noiseCov, dim, 'noiseCov', { requirePositiveDefinite: true });
    }
    if (noiseStd === null || noiseStd === undefined) {
        throw new Error('Either noiseStd or noiseCov must be provided');
    }
    if (isFiniteNumber(noiseStd)) {
        if (!(noiseStd > 0)) throw new Error('noiseStd must be positive');
        return asCovarianceMatrix(noiseStd * noiseStd, dim, 'noiseCov', { requirePositiveDefinite: true });
    }
    if (Array.isArray(noiseStd)) {
        if (noiseStd.length !== dim) {
            throw new Error(`noiseStd length ${noiseStd.length} does not match dimension ${dim}`);
        }
        const vars = noiseStd.map((s, i) => {
            if (!isFiniteNumber(s) || !(s > 0)) throw new Error(`noiseStd[${i}] must be positive`);
            return s * s;
        });
        return asCovarianceMatrix(vars, dim, 'noiseCov', { requirePositiveDefinite: true });
    }
    throw new Error('noiseStd must be a positive number or array of positive numbers');
}

// 9-point Gauss-Hermite nodes and weights for exact integration against standard normal N(0, 1):
// E[f(z)] = sum_i w_i * f(x_i) where z ~ N(0, 1)
const GH_NODES_9 = Object.freeze([
    -4.512745863399783, -3.205429002856470, -2.076847978677830, -1.023255663789132,
    0.0,
    1.023255663789132, 2.076847978677830, 3.205429002856470, 4.512745863399783,
]);
const GH_WEIGHTS_9 = Object.freeze([
    0.000043106526307, 0.007580709343122, 0.109139540076652, 0.348905675734321,
    0.406332908659196,
    0.348905675734321, 0.109139540076652, 0.007580709343122, 0.000043106526307,
]);

// Deterministic Halton / Box-Muller normal generator for multi-dimensional Gaussian-mixture JS integration
function halton(index, base) {
    let f = 1;
    let r = 0;
    let i = index;
    while (i > 0) {
        f /= base;
        r += f * (i % base);
        i = Math.floor(i / base);
    }
    return r;
}

const PRIMES = Object.freeze([2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71]);

function deterministicStandardNormals(dim, count) {
    const samples = new Array(count);
    const pairs = Math.ceil(dim / 2);
    for (let s = 0; s < count; s++) {
        const z = new Array(dim);
        for (let p = 0; p < pairs; p++) {
            const b1 = PRIMES[(2 * p) % PRIMES.length];
            const b2 = PRIMES[(2 * p + 1) % PRIMES.length];
            const u1 = Math.min(1 - 1e-12, Math.max(1e-12, halton(s + 1, b1)));
            const u2 = Math.min(1 - 1e-12, Math.max(1e-12, halton(s + 1, b2)));
            const rad = Math.sqrt(-2 * Math.log(u1));
            const theta = 2 * Math.PI * u2;
            z[2 * p] = rad * Math.cos(theta);
            if (2 * p + 1 < dim) z[2 * p + 1] = rad * Math.sin(theta);
        }
        samples[s] = z;
    }
    return samples;
}

function logGaussianDensity(y, mean, choleskyL, logDet) {
    const m = y.length;
    const diff = new Array(m);
    for (let i = 0; i < m; i++) diff[i] = [y[i] - mean[i]];
    const whitened = solveLowerTriangular(choleskyL, diff);
    let quad = 0;
    for (let i = 0; i < m; i++) quad += whitened[i][0] * whitened[i][0];
    return -0.5 * (m * Math.log(2 * Math.PI) + logDet + quad);
}

function logSumExp(values) {
    let maxV = -Infinity;
    for (let i = 0; i < values.length; i++) {
        if (values[i] > maxV) maxV = values[i];
    }
    if (!Number.isFinite(maxV)) return -Infinity;
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += Math.exp(values[i] - maxV);
    return maxV + Math.log(sum);
}

function normalizeModelPredictionEntry(entry, idx) {
    if (isFiniteNumber(entry)) {
        return { id: `model_${idx}`, mean: [entry], cov: null };
    }
    if (Array.isArray(entry) && entry.length > 0 && entry.every(isFiniteNumber)) {
        return { id: `model_${idx}`, mean: entry.slice(), cov: null };
    }
    if (entry && typeof entry === 'object') {
        const id = entry.id ?? entry.name ?? `model_${idx}`;
        if (Array.isArray(entry.predictions) && entry.predictions.length > 0) {
            const vecs = entry.predictions.map(v => (isFiniteNumber(v) ? [v] : v.slice()));
            const m = vecs[0].length;
            const mean = new Array(m).fill(0);
            for (const v of vecs) for (let j = 0; j < m; j++) mean[j] += v[j] / vecs.length;
            const cov = matZeros(m, m);
            if (vecs.length >= 2) {
                const inv = 1 / (vecs.length - 1);
                for (const v of vecs) {
                    for (let i = 0; i < m; i++) {
                        for (let j = i; j < m; j++) {
                            cov[i][j] += (v[i] - mean[i]) * (v[j] - mean[j]) * inv;
                        }
                    }
                }
                for (let i = 0; i < m; i++) for (let j = 0; j < i; j++) cov[i][j] = cov[j][i];
            }
            return { id, mean, cov };
        }
        if (entry.mean !== undefined) {
            const mean = isFiniteNumber(entry.mean) ? [entry.mean] : entry.mean.slice();
            const cov = entry.cov !== undefined && entry.cov !== null
                ? asCovarianceMatrix(entry.cov, mean.length, `modelPredictions[${idx}].cov`)
                : null;
            return { id, mean, cov };
        }
    }
    throw new Error(`Invalid modelPredictions[${idx}] entry`);
}

/**
 * Competing physical model structure disagreement EIG (Jensen-Shannon / mutual information I(M; y | a)).
 * Distinguishes competing physical laws (e.g. Coulomb vs Stribeck friction, linear vs nonlinear spring).
 *
 * @param {object} params
 * @param {Array<number|number[]|object>} params.modelPredictions - Predictions for L >= 2 models
 * @param {number[]} [params.modelPriors]                         - Prior probabilities summing to 1 (default uniform)
 * @param {number|number[]} [params.noiseStd]                     - Measurement noise std dev
 * @param {number|number[]|number[][]} [params.noiseCov]          - Measurement noise covariance R
 */
export function computeModelDisagreementEIG({
    modelPredictions,
    modelPriors = null,
    noiseStd = null,
    noiseCov = null,
} = {}) {
    if (!Array.isArray(modelPredictions) || modelPredictions.length < 2) {
        throw new Error('computeModelDisagreementEIG requires at least 2 competing models');
    }

    const L = modelPredictions.length;
    const models = modelPredictions.map((entry, idx) => normalizeModelPredictionEntry(entry, idx));
    const m = models[0].mean.length;
    for (let l = 1; l < L; l++) {
        if (models[l].mean.length !== m) {
            throw new Error(`Model ${models[l].id} prediction dimension ${models[l].mean.length} != ${m}`);
        }
    }

    // Normalize model priors
    let priors;
    if (modelPriors === null || modelPriors === undefined) {
        priors = new Array(L).fill(1 / L);
    } else {
        if (!Array.isArray(modelPriors) || modelPriors.length !== L) {
            throw new Error(`modelPriors must have length ${L}`);
        }
        const sum = modelPriors.reduce((a, b) => a + b, 0);
        if (!(sum > 0) || modelPriors.some(p => !isFiniteNumber(p) || p < 0)) {
            throw new Error('modelPriors must be non-negative finite numbers with positive sum');
        }
        priors = modelPriors.map(p => p / sum);
    }

    const R = resolveNoiseCov({ noiseCov, noiseStd, dim: m });

    // Per-model predictive Gaussian N(mu_l, Sigma_l + R)
    const components = models.map((mod, idx) => {
        const cov = mod.cov ? matSymmetrize(matAdd(mod.cov, R)) : R;
        const chol = choleskyDecompose(cov);
        const logDet = choleskyLogDet(chol);
        return {
            id: mod.id,
            prior: priors[idx],
            mean: mod.mean,
            cov,
            chol,
            logDet,
        };
    });

    // Mixture mean, between-model covariance B, average within-model covariance W, total T = B + W
    const mixtureMean = new Array(m).fill(0);
    for (const c of components) {
        for (let j = 0; j < m; j++) mixtureMean[j] += c.prior * c.mean[j];
    }

    const betweenModelCov = matZeros(m, m);
    const withinModelCov = matZeros(m, m);
    for (const c of components) {
        for (let i = 0; i < m; i++) {
            const di = c.mean[i] - mixtureMean[i];
            for (let j = 0; j < m; j++) {
                betweenModelCov[i][j] += c.prior * di * (c.mean[j] - mixtureMean[j]);
                withinModelCov[i][j] += c.prior * c.cov[i][j];
            }
        }
    }
    const totalCov = matSymmetrize(matAdd(betweenModelCov, withinModelCov));
    const totalChol = choleskyDecompose(totalCov);
    const totalLogDet = choleskyLogDet(totalChol);

    let avgLogDetWithin = 0;
    let maxEntropyNats = 0;
    for (const c of components) {
        avgLogDetWithin += c.prior * c.logDet;
        if (c.prior > 0) maxEntropyNats -= c.prior * Math.log(c.prior);
    }
    // Moment-matched Gaussian upper bound on mutual information:
    const momentDisagreementNats = Math.max(0, 0.5 * (totalLogDet - avgLogDetWithin));

    // Exact deterministic Jensen-Shannon / Mutual Information I(M; y | a) = sum_l pi_l E_{y~p_l}[log p_l(y) - log p_mix(y)]
    let jsDivergenceNats = 0;
    const normSamples = m === 1 ? null : deterministicStandardNormals(m, 64);

    for (let l = 0; l < L; l++) {
        const comp = components[l];
        if (comp.prior <= 0) continue;

        let klComponent = 0;
        if (m === 1) {
            const std = comp.chol[0][0];
            for (let q = 0; q < GH_NODES_9.length; q++) {
                const y = [comp.mean[0] + std * GH_NODES_9[q]];
                const logPl = logGaussianDensity(y, comp.mean, comp.chol, comp.logDet);
                const logTerms = [];
                for (let j = 0; j < L; j++) {
                    if (components[j].prior <= 0) continue;
                    logTerms.push(
                        Math.log(components[j].prior) +
                        logGaussianDensity(y, components[j].mean, components[j].chol, components[j].logDet),
                    );
                }
                const logPmix = logSumExp(logTerms);
                klComponent += GH_WEIGHTS_9[q] * (logPl - logPmix);
            }
        } else {
            const invN = 1 / normSamples.length;
            for (let s = 0; s < normSamples.length; s++) {
                const z = normSamples[s];
                const Lz = matVecMul(comp.chol, z);
                const y = new Array(m);
                for (let i = 0; i < m; i++) y[i] = comp.mean[i] + Lz[i];

                const logPl = logGaussianDensity(y, comp.mean, comp.chol, comp.logDet);
                const logTerms = [];
                for (let j = 0; j < L; j++) {
                    if (components[j].prior <= 0) continue;
                    logTerms.push(
                        Math.log(components[j].prior) +
                        logGaussianDensity(y, components[j].mean, components[j].chol, components[j].logDet),
                    );
                }
                const logPmix = logSumExp(logTerms);
                klComponent += invN * (logPl - logPmix);
            }
        }
        jsDivergenceNats += comp.prior * Math.max(0, klComponent);
    }
    jsDivergenceNats = Math.min(maxEntropyNats, Math.max(0, jsDivergenceNats));

    // Pairwise Mahalanobis separations between models under pooled predictive covariance
    const pairwiseMahalanobis = [];
    for (let i = 0; i < L; i++) {
        for (let j = i + 1; j < L; j++) {
            const pooled = matSymmetrize(
                matAdd(
                    components[i].cov.map(r => r.map(v => 0.5 * v)),
                    components[j].cov.map(r => r.map(v => 0.5 * v)),
                ),
            );
            const Lp = choleskyDecompose(pooled);
            const diff = components[i].mean.map((v, k) => [v - components[j].mean[k]]);
            const w = solveLowerTriangular(Lp, diff);
            let sq = 0;
            for (let k = 0; k < m; k++) sq += w[k][0] * w[k][0];
            pairwiseMahalanobis.push({
                modelA: components[i].id,
                modelB: components[j].id,
                mahalanobisDistance: Math.sqrt(sq),
            });
        }
    }

    return {
        eigNats: jsDivergenceNats,
        eigBits: jsDivergenceNats / Math.LN2,
        jsDivergenceNats,
        momentDisagreementNats,
        maxEntropyNats,
        betweenModelCov,
        withinModelCov,
        mixtureMean,
        pairwiseMahalanobis,
        modelIds: components.map(c => c.id),
        modelPriors: priors,
    };
}

/**
 * RBF kernel state-action coverage novelty bonus for poorly constrained operating regimes.
 * Returns a normalized novelty score in [0, 1] (0 when identical to an observed point,
 * approaching 1 in unexplored state-action regimes).
 *
 * @param {object} params
 * @param {number[]} params.candidateFeatures          - Candidate operating point feature vector
 * @param {Array<number[]>} [params.observedFeatures]  - Previously executed operating point features
 * @param {number|number[]} [params.lengthscale=1.0]   - RBF kernel lengthscale (scalar or per-dimension array)
 * @param {number} [params.ridge=1e-4]                 - Small GP nugget for numerical stability
 */
export function computeStateActionCoverageBonus({
    candidateFeatures,
    observedFeatures = [],
    lengthscale = 1.0,
    ridge = 1e-4,
} = {}) {
    if (!Array.isArray(candidateFeatures) || candidateFeatures.length === 0 || !candidateFeatures.every(isFiniteNumber)) {
        throw new Error('candidateFeatures must be a non-empty array of finite numbers');
    }
    const dim = candidateFeatures.length;
    const ls = isFiniteNumber(lengthscale)
        ? new Array(dim).fill(lengthscale)
        : (Array.isArray(lengthscale) && lengthscale.length === dim ? lengthscale.slice() : null);

    if (!ls || ls.some(v => !isFiniteNumber(v) || !(v > 0))) {
        throw new Error('lengthscale must be a positive number or positive array matching candidateFeatures length');
    }

    const obs = Array.isArray(observedFeatures) ? observedFeatures : [];
    if (obs.length === 0) {
        return {
            bonus: 1.0,
            noveltyScore: 1.0,
            gpVariance: 1.0,
            maxSimilarity: 0.0,
            minNormalizedDistance: Infinity,
            observedCount: 0,
        };
    }

    const rbf = (a, b) => {
        let sq = 0;
        for (let i = 0; i < dim; i++) {
            const z = (a[i] - b[i]) / ls[i];
            sq += z * z;
        }
        return { sq, k: Math.exp(-0.5 * sq) };
    };

    const kVec = new Array(obs.length);
    let maxSimilarity = 0;
    let minSq = Infinity;

    for (let i = 0; i < obs.length; i++) {
        const pt = obs[i];
        if (!Array.isArray(pt) || pt.length !== dim || !pt.every(isFiniteNumber)) {
            throw new Error(`observedFeatures[${i}] must be a finite numeric vector of length ${dim}`);
        }
        const { sq, k } = rbf(candidateFeatures, pt);
        kVec[i] = k;
        if (k > maxSimilarity) maxSimilarity = k;
        if (sq < minSq) minSq = sq;
    }

    const noveltyScore = Math.max(0, Math.min(1, 1 - maxSimilarity));
    let gpVariance = Math.max(0, Math.min(1, 1 - maxSimilarity * maxSimilarity));

    // Exact GP conditional variance 1 - k^T (K + ridge * I)^{-1} k for N <= 64
    if (obs.length <= 64) {
        const n = obs.length;
        const K = matZeros(n, n);
        for (let i = 0; i < n; i++) {
            K[i][i] = 1 + ridge;
            for (let j = i + 1; j < n; j++) {
                const { k } = rbf(obs[i], obs[j]);
                K[i][j] = k;
                K[j][i] = k;
            }
        }
        const LK = choleskyDecompose(K);
        const w = solveLowerTriangular(LK, kVec.map(v => [v]));
        let explained = 0;
        for (let i = 0; i < n; i++) explained += w[i][0] * w[i][0];
        gpVariance = Math.max(0, Math.min(1, 1 - explained));
    }

    return {
        bonus: gpVariance,
        noveltyScore,
        gpVariance,
        maxSimilarity,
        minNormalizedDistance: Math.sqrt(minSq),
        observedCount: obs.length,
    };
}

// ---------------------------------------------------------------------------
// 4. Standard Experiment Protocol Generator (All 8 Families)
// ---------------------------------------------------------------------------

function makeCost(base, overrides = {}) {
    const timeS = overrides.timeS ?? base.timeS;
    const energyJ = overrides.energyJ ?? base.energyJ;
    const wearScore = overrides.wearScore ?? base.wearScore;
    const acquisitionCost = overrides.acquisitionCost ?? base.acquisitionCost;
    const total = Number((timeS * 0.25 + energyJ * 0.05 + wearScore * 2.0 + acquisitionCost).toFixed(6));
    return { timeS, energyJ, wearScore, acquisitionCost, total };
}

/**
 * Generate concrete parameterized candidate experiment protocols for any of the 8 mandated families.
 *
 * @param {string} family - One of Object.keys(EXPERIMENT_FAMILIES)
 * @param {object} [context={}] - Target body/joint/scene context
 * @returns {Array<object>} Parameterized candidate experiment protocols
 */
export function proposeStandardExperiments(family, context = {}) {
    const spec = EXPERIMENT_FAMILIES[family];
    if (!spec) {
        throw new Error(
            `Unknown experiment family "${family}". Expected one of: ${Object.keys(EXPERIMENT_FAMILIES).join(', ')}`,
        );
    }

    const targetId = context.targetId ?? context.bodyId ?? context.jointId ?? 'target';
    const basePos = Array.isArray(context.targetPosition) && context.targetPosition.length === 3
        ? context.targetPosition.slice()
        : [0, 0, 0.5];

    switch (family) {
        case 'impact_modal_excitation': {
            const locations = context.impactOffsets ?? [
                { tag: 'center', offset: [0, 0, 0] },
                { tag: 'quarter_span', offset: [0.08, 0, 0] },
                { tag: 'edge', offset: [0.16, 0.05, 0] },
            ];
            const velocities = context.impactVelocitiesMs ?? [0.25, 0.65];
            const out = [];
            for (const loc of locations) {
                for (const v of velocities) {
                    const pos = [
                        basePos[0] + loc.offset[0],
                        basePos[1] + loc.offset[1],
                        basePos[2] + loc.offset[2],
                    ];
                    const peakForceN = Number((15 * v).toFixed(3));
                    out.push({
                        id: `${family}:${targetId}:${loc.tag}:v${v}`,
                        family,
                        label: `Impact ${targetId} at ${loc.tag} (${v} m/s)`,
                        targetId,
                        parameters: {
                            impactPoint: pos,
                            offsetTag: loc.tag,
                            impactVelocityMs: v,
                            hammerMassKg: context.hammerMassKg ?? 0.08,
                            recordDurationS: 1.5,
                            sampleRateHz: 16000,
                        },
                        features: [loc.offset[0], loc.offset[1], v],
                        safetyMetrics: { peakForceN, peakVelocityMs: v, targetPosition: pos },
                        cost: makeCost(spec.defaultCostModel, {
                            energyJ: 0.5 * (context.hammerMassKg ?? 0.08) * v * v + 0.5,
                            wearScore: 0.08 + 0.15 * v,
                        }),
                        description: `Strike ${targetId} at ${loc.tag} with ${v} m/s to excite structural eigenmodes.`,
                    });
                }
            }
            return out;
        }

        case 'controlled_load_stiffness': {
            const loadsN = context.loadLevelsN ?? [2.0, 8.0, 20.0];
            const modes = context.loadModes ?? [
                { mode: 'static_deadweight', freqHz: 0, durationS: 4.0 },
                { mode: 'quasi_static_ramp', freqHz: 0.25, durationS: 6.0 },
                { mode: 'dynamic_harmonic', freqHz: 4.0, durationS: 5.0 },
            ];
            const out = [];
            for (const mSpec of modes) {
                for (const loadN of loadsN) {
                    const peakVel = mSpec.freqHz > 0 ? Number((0.02 * mSpec.freqHz).toFixed(4)) : 0.005;
                    out.push({
                        id: `${family}:${targetId}:${mSpec.mode}:f${loadN}N`,
                        family,
                        label: `${mSpec.mode} load ${loadN} N on ${targetId}`,
                        targetId,
                        parameters: {
                            loadMode: mSpec.mode,
                            loadN,
                            frequencyHz: mSpec.freqHz,
                            durationS: mSpec.durationS,
                            direction: context.loadDirection ?? [0, 0, -1],
                        },
                        features: [loadN, mSpec.freqHz, mSpec.mode === 'static_deadweight' ? 0 : 1],
                        safetyMetrics: { peakForceN: loadN, peakVelocityMs: peakVel, targetPosition: basePos },
                        cost: makeCost(spec.defaultCostModel, {
                            timeS: mSpec.durationS + 2.0,
                            energyJ: 0.1 * loadN * (mSpec.freqHz + 1),
                            wearScore: 0.02 + 0.003 * loadN,
                        }),
                        description: `Apply ${mSpec.mode} load (${loadN} N, ${mSpec.freqHz} Hz) to separate stiffness from mass.`,
                    });
                }
            }
            return out;
        }

        case 'stribeck_sliding_sweep': {
            const velocities = context.slidingVelocitiesMs ?? [0.002, 0.015, 0.05, 0.2];
            const normalForces = context.normalForcesN ?? [2.0, 10.0];
            const out = [];
            for (const fn of normalForces) {
                for (const v of velocities) {
                    const strokeM = context.strokeM ?? 0.08;
                    const durationS = Math.max(0.5, Math.min(20, strokeM / Math.max(1e-4, v)));
                    out.push({
                        id: `${family}:${targetId}:fn${fn}:v${v}`,
                        family,
                        label: `Stribeck slide Fn=${fn} N, v=${v} m/s`,
                        targetId,
                        parameters: {
                            normalForceN: fn,
                            velocityMs: v,
                            strokeM,
                            durationS,
                            direction: context.slideDirection ?? [1, 0, 0],
                        },
                        features: [Math.log10(Math.max(1e-5, v)), fn, strokeM],
                        safetyMetrics: { peakForceN: fn * 1.5, peakVelocityMs: v, targetPosition: basePos },
                        cost: makeCost(spec.defaultCostModel, {
                            timeS: durationS + 2.0,
                            energyJ: fn * strokeM * 0.6 + 0.5,
                            wearScore: 0.05 + 0.02 * fn * strokeM,
                        }),
                        description: `Slide at ${v} m/s under ${fn} N normal load to resolve Stribeck friction curve.`,
                    });
                }
            }
            return out;
        }

        case 'joint_excitation_chirp': {
            const profiles = context.excitationProfiles ?? [
                { waveform: 'step', amplitude: 0.25, fStartHz: 0, fEndHz: 0, durationS: 3.0 },
                { waveform: 'chirp', amplitude: 0.20, fStartHz: 0.5, fEndHz: 15.0, durationS: 6.0 },
                { waveform: 'prbs', amplitude: 0.15, fStartHz: 1.0, fEndHz: 25.0, durationS: 5.0 },
            ];
            return profiles.map(p => {
                const peakVel = Number(Math.max(0.2, p.amplitude * Math.max(1, p.fEndHz) * 0.5).toFixed(3));
                const peakForceN = Number((12.0 * (1 + p.amplitude * 2)).toFixed(3));
                return {
                    id: `${family}:${targetId}:${p.waveform}`,
                    family,
                    label: `Joint ${p.waveform} excitation on ${targetId}`,
                    targetId,
                    parameters: {
                        jointId: targetId,
                        waveform: p.waveform,
                        amplitudeRad: p.amplitude,
                        fStartHz: p.fStartHz,
                        fEndHz: p.fEndHz,
                        durationS: p.durationS,
                    },
                    features: [p.amplitude, p.fStartHz, p.fEndHz],
                    safetyMetrics: { peakForceN, peakVelocityMs: peakVel, targetPosition: basePos },
                    cost: makeCost(spec.defaultCostModel, {
                        timeS: p.durationS + 1.5,
                        energyJ: 4.0 + p.durationS * p.amplitude * 6.0,
                        wearScore: 0.1 + 0.01 * p.fEndHz,
                    }),
                    description: `Excite joint ${targetId} with ${p.waveform} profile (${p.fStartHz}-${p.fEndHz} Hz) for actuator & backlash ID.`,
                };
            });
        }

        case 'articulated_travel_sweep': {
            const velocities = context.sweepVelocitiesMs ?? [0.02, 0.08, 0.22];
            const travelLimits = context.travelLimits ?? [0, 0.35];
            const span = Math.abs(travelLimits[1] - travelLimits[0]) || 0.35;
            return velocities.map(v => {
                const durationS = Number((2 * span / Math.max(1e-3, v)).toFixed(3));
                return {
                    id: `${family}:${targetId}:v${v}`,
                    family,
                    label: `Articulated sweep ${targetId} at ${v} m/s`,
                    targetId,
                    parameters: {
                        jointId: targetId,
                        jointType: context.jointType ?? 'prismatic',
                        travelLimits,
                        velocityMs: v,
                        cycles: context.cycles ?? 1,
                        durationS,
                    },
                    features: [v, span, context.jointType === 'revolute' ? 1 : 0],
                    safetyMetrics: { peakForceN: 25.0, peakVelocityMs: v, targetPosition: basePos },
                    cost: makeCost(spec.defaultCostModel, {
                        timeS: durationS + 2.0,
                        energyJ: 2.0 + 15.0 * span * (1 + v),
                        wearScore: 0.12 + 0.2 * v,
                    }),
                    description: `Sweep ${targetId} across [${travelLimits[0]}, ${travelLimits[1]}] at ${v} m/s to separate rail friction and viscous damping.`,
                };
            });
        }

        case 'key_velocity_probe': {
            const velocities = context.pressVelocitiesMs ?? [0.005, 0.03, 0.12];
            const maxTravelM = context.maxTravelM ?? 0.004;
            return velocities.map(v => ({
                id: `${family}:${targetId}:v${v}`,
                family,
                label: `Key press probe ${targetId} at ${v} m/s`,
                targetId,
                parameters: {
                    keyId: targetId,
                    pressVelocityMs: v,
                    maxTravelM,
                    holdDurationS: 0.25,
                    sampleRateHz: 2000,
                },
                features: [Math.log10(Math.max(1e-5, v)), maxTravelM],
                safetyMetrics: { peakForceN: 2.5, peakVelocityMs: v, targetPosition: basePos },
                cost: makeCost(spec.defaultCostModel, {
                    timeS: 1.5 + (2 * maxTravelM) / Math.max(1e-4, v),
                    energyJ: 0.1 + 0.5 * v,
                    wearScore: 0.02,
                }),
                description: `Press key ${targetId} at ${v} m/s to measure switch force-displacement curve and actuation travel.`,
            }));
        }

        case 'piano_strike_decay': {
            const velocities = context.strikeVelocitiesMs ?? [0.3, 0.8, 1.5];
            const sustainStates = context.sustainStates ?? [false, true];
            const out = [];
            for (const sustain of sustainStates) {
                for (const v of velocities) {
                    const durationS = sustain ? 5.0 : 2.5;
                    out.push({
                        id: `${family}:${targetId}:v${v}:${sustain ? 'sustain' : 'dry'}`,
                        family,
                        label: `Piano strike ${targetId} v=${v} m/s (${sustain ? 'sustain' : 'dry'})`,
                        targetId,
                        parameters: {
                            noteId: targetId,
                            strikeVelocityMs: v,
                            sustainPedal: sustain,
                            releaseDelayS: sustain ? 4.0 : 1.0,
                            recordDurationS: durationS,
                            sampleRateHz: 48000,
                        },
                        features: [v, sustain ? 1 : 0],
                        safetyMetrics: { peakForceN: Number((3.0 * v).toFixed(3)), peakVelocityMs: v, targetPosition: basePos },
                        cost: makeCost(spec.defaultCostModel, {
                            timeS: durationS + 1.0,
                            energyJ: 0.3 * v * v + 0.2,
                            wearScore: 0.03 + 0.02 * v,
                        }),
                        description: `Strike note ${targetId} at ${v} m/s (sustain=${sustain}) to identify modal decay and sympathetic coupling.`,
                    });
                }
            }
            return out;
        }

        case 'multiview_camera_capture': {
            const radius = context.orbitRadiusM ?? 0.9;
            const target = basePos;
            const azimuthsDeg = context.azimuthsDeg ?? [0, 60, 120, 180, 240, 300];
            const elevationDeg = context.elevationDeg ?? 28;
            const elevRad = (elevationDeg * Math.PI) / 180;
            return azimuthsDeg.map(azDeg => {
                const azRad = (azDeg * Math.PI) / 180;
                const camAt = [
                    Number((target[0] + radius * Math.cos(elevRad) * Math.cos(azRad)).toFixed(4)),
                    Number((target[1] + radius * Math.cos(elevRad) * Math.sin(azRad)).toFixed(4)),
                    Number((target[2] + radius * Math.sin(elevRad)).toFixed(4)),
                ];
                return {
                    id: `${family}:${targetId}:az${azDeg}_el${elevationDeg}`,
                    family,
                    label: `Camera view az=${azDeg} deg, el=${elevationDeg} deg`,
                    targetId,
                    parameters: {
                        at: camAt,
                        look_at: target,
                        azimuthDeg: azDeg,
                        elevationDeg,
                        radiusM: radius,
                        fov_deg: context.fovDeg ?? 55,
                    },
                    features: [Math.cos(azRad), Math.sin(azRad), Math.sin(elevRad)],
                    safetyMetrics: { peakForceN: 0, peakVelocityMs: 0.25, targetPosition: camAt },
                    cost: makeCost(spec.defaultCostModel, {
                        timeS: 2.0,
                        energyJ: 0.4,
                        wearScore: 0.0,
                        acquisitionCost: 0.5,
                    }),
                    description: `Capture calibrated RGB-D viewpoint at az=${azDeg} deg, el=${elevationDeg} deg to reduce geometric/pose uncertainty.`,
                };
            });
        }

        default:
            throw new Error(`Unhandled experiment family "${family}"`);
    }
}

// ---------------------------------------------------------------------------
// 5. ActiveSysIdPlanner
// ---------------------------------------------------------------------------

/**
 * Uncertainty-conditioned active system identification planner.
 * Evaluates candidate experiments via:
 *   a* = argmax_a  EIG(theta; y | a, D) / cost(a)
 * combining Fisher EIG, ensemble predictive EIG, multi-model disagreement EIG,
 * and RBF state-action coverage bonus.
 */
export class ActiveSysIdPlanner {
    constructor({
        fisherWeight = 1.0,
        ensembleWeight = 1.0,
        modelDisagreementWeight = 1.0,
        coverageWeight = 0.25,
        costWeights = { timeS: 0.25, energyJ: 0.05, wearScore: 2.0, acquisitionCost: 1.0 },
        minCost = 1e-6,
    } = {}) {
        this.fisherWeight = fisherWeight;
        this.ensembleWeight = ensembleWeight;
        this.modelDisagreementWeight = modelDisagreementWeight;
        this.coverageWeight = coverageWeight;
        this.costWeights = { ...costWeights };
        this.minCost = minCost;
    }

    evaluateCost(candidate, context = {}) {
        if (typeof context.costFn === 'function') {
            const c = context.costFn(candidate);
            if (!isFiniteNumber(c) || !(c > 0)) throw new Error('costFn must return a positive finite number');
            return { total: Math.max(this.minCost, c), breakdown: { custom: c } };
        }
        const raw = candidate?.cost;
        if (isFiniteNumber(raw)) {
            return { total: Math.max(this.minCost, raw), breakdown: { scalar: raw } };
        }
        if (raw && typeof raw === 'object') {
            if (isFiniteNumber(raw.total) && raw.total > 0) {
                return { total: Math.max(this.minCost, raw.total), breakdown: { ...raw } };
            }
            const timeS = isFiniteNumber(raw.timeS) ? raw.timeS : 0;
            const energyJ = isFiniteNumber(raw.energyJ) ? raw.energyJ : 0;
            const wearScore = isFiniteNumber(raw.wearScore) ? raw.wearScore : 0;
            const acquisitionCost = isFiniteNumber(raw.acquisitionCost) ? raw.acquisitionCost : 0;
            const total =
                timeS * (this.costWeights.timeS ?? 0.25) +
                energyJ * (this.costWeights.energyJ ?? 0.05) +
                wearScore * (this.costWeights.wearScore ?? 2.0) +
                acquisitionCost * (this.costWeights.acquisitionCost ?? 1.0);
            return {
                total: Math.max(this.minCost, total > 0 ? total : 1.0),
                breakdown: { timeS, energyJ, wearScore, acquisitionCost },
            };
        }
        const famCost = EXPERIMENT_FAMILIES[candidate?.family]?.defaultCostModel;
        if (famCost) {
            return this.evaluateCost({ cost: famCost }, {});
        }
        return { total: 1.0, breakdown: { default: 1.0 } };
    }

    evaluateCandidate(candidate, context = {}) {
        if (!candidate || typeof candidate !== 'object') {
            throw new Error('evaluateCandidate requires a candidate experiment object');
        }
        const costInfo = this.evaluateCost(candidate, context);

        // 1. Fisher EIG
        let fisher = null;
        const jacobian = candidate.jacobian ?? (typeof context.jacobianFn === 'function' ? context.jacobianFn(candidate) : null);
        const posteriorCov = candidate.posteriorCov ?? context.posteriorCov ?? null;
        const fisherNoiseCov = candidate.noiseCov ?? context.noiseCov ?? (
            (candidate.noiseStd ?? context.noiseStd) !== undefined
                ? resolveNoiseCov({
                    noiseCov: null,
                    noiseStd: candidate.noiseStd ?? context.noiseStd,
                    dim: jacobian ? asMatrix2D(jacobian, 'jacobian').length : 1,
                })
                : null
        );
        if (posteriorCov && jacobian && fisherNoiseCov) {
            fisher = computeFisherEIG({
                posteriorCov,
                jacobian,
                noiseCov: fisherNoiseCov,
                parameterNames: context.parameterNames ?? candidate.parameterNames ?? null,
            });
        }

        // 2. Ensemble EIG
        let ensemble = null;
        const predictedOutputs = candidate.predictedOutputs ?? (
            typeof context.ensembleForwardFn === 'function' && Array.isArray(context.ensemble)
                ? context.ensemble.map(theta => context.ensembleForwardFn(candidate, theta))
                : null
        );
        if (predictedOutputs && predictedOutputs.length >= 2) {
            ensemble = computeEnsembleEIG({
                predictedOutputs,
                noiseStd: candidate.noiseStd ?? context.noiseStd ?? null,
                noiseCov: candidate.noiseCov ?? context.noiseCov ?? null,
            });
        }

        // 3. Competing model disagreement EIG
        let modelDisagreement = null;
        const modelPredictions = candidate.modelPredictions ?? (
            Array.isArray(context.models) && context.models.length >= 2
                ? context.models.map(mod => ({
                    id: mod.id ?? mod.name,
                    mean: mod.predict(candidate),
                    cov: typeof mod.cov === 'function' ? mod.cov(candidate) : mod.cov,
                }))
                : null
        );
        if (modelPredictions && modelPredictions.length >= 2) {
            modelDisagreement = computeModelDisagreementEIG({
                modelPredictions,
                modelPriors: candidate.modelPriors ?? context.modelPriors ?? null,
                noiseStd: candidate.noiseStd ?? context.noiseStd ?? null,
                noiseCov: candidate.noiseCov ?? context.noiseCov ?? null,
            });
        }

        // 4. State-action coverage novelty bonus
        let coverage = null;
        const features = candidate.features ?? null;
        if (Array.isArray(features) && features.length > 0 && context.observedFeatures !== undefined) {
            coverage = computeStateActionCoverageBonus({
                candidateFeatures: features,
                observedFeatures: context.observedFeatures,
                lengthscale: context.coverageLengthscale ?? 1.0,
            });
        }

        const eigNats =
            (fisher ? this.fisherWeight * fisher.eigNats : 0) +
            (ensemble ? this.ensembleWeight * ensemble.eigNats : 0) +
            (modelDisagreement ? this.modelDisagreementWeight * modelDisagreement.eigNats : 0) +
            (coverage ? this.coverageWeight * coverage.bonus : 0);

        const eigPerCost = eigNats / costInfo.total;
        const varianceReduction = fisher ? fisher.varianceReduction : (ensemble ? ensemble.predictiveVarianceTrace : 0);
        const expectedPosteriorCov = fisher ? fisher.expectedPosteriorCov : null;
        const targetedDegenerateDirection = fisher ? fisher.targetedDegenerateDirection : null;

        const reasons = [];
        if (fisher) {
            const topParam = fisher.targetedDegenerateDirection.dominantParameters[0]?.name ?? 'theta_0';
            reasons.push(
                `Fisher EIG=${fisher.eigNats.toFixed(4)} nats (Delta tr(Sigma)=${fisher.varianceReduction.toFixed(4)}, ` +
                `${(fisher.targetedDegenerateDirection.relativeVarianceReduction * 100).toFixed(1)}% reduction along top uncertainty direction dominated by ${topParam})`,
            );
        }
        if (ensemble) {
            reasons.push(`Ensemble EIG=${ensemble.eigNats.toFixed(4)} nats (SNR=${ensemble.signalToNoiseRatio.toFixed(2)})`);
        }
        if (modelDisagreement) {
            reasons.push(
                `Model disagreement JS=${modelDisagreement.eigNats.toFixed(4)} nats ` +
                `across [${modelDisagreement.modelIds.join(' vs ')}]`,
            );
        }
        if (coverage) {
            reasons.push(`Coverage bonus=${coverage.bonus.toFixed(3)} (novelty=${coverage.noveltyScore.toFixed(3)})`);
        }
        if (reasons.length === 0) {
            reasons.push('Baseline protocol proposal (no uncertainty model supplied).');
        }

        return {
            candidateId: candidate.id ?? candidate.label ?? 'unnamed-experiment',
            family: candidate.family ?? 'custom',
            label: candidate.label ?? candidate.id ?? 'Experiment',
            candidate,
            eigNats,
            eigBits: eigNats / Math.LN2,
            cost: costInfo.total,
            costBreakdown: costInfo.breakdown,
            eigPerCost,
            varianceReduction,
            expectedPosteriorCov,
            targetedDegenerateDirection,
            components: {
                fisher,
                ensemble,
                modelDisagreement,
                coverage,
            },
            justification: `${reasons.join('; ')}; cost=${costInfo.total.toFixed(3)} => EIG/cost=${eigPerCost.toFixed(4)} nats/cost.`,
        };
    }

    rankCandidates(candidates, context = {}) {
        if (!Array.isArray(candidates) || candidates.length === 0) {
            throw new Error('rankCandidates requires a non-empty array of candidates');
        }
        const evaluated = candidates.map(c => this.evaluateCandidate(c, context));
        evaluated.sort((a, b) => {
            if (Math.abs(b.eigPerCost - a.eigPerCost) > 1e-12) return b.eigPerCost - a.eigPerCost;
            if (Math.abs(b.eigNats - a.eigNats) > 1e-12) return b.eigNats - a.eigNats;
            return String(a.candidateId).localeCompare(String(b.candidateId));
        });
        const ranked = evaluated.map((item, idx) => ({ rank: idx + 1, ...item }));
        return {
            best: ranked[0],
            ranked,
            summary: {
                candidateCount: ranked.length,
                bestCandidateId: ranked[0].candidateId,
                bestFamily: ranked[0].family,
                bestEigNats: ranked[0].eigNats,
                bestEigPerCost: ranked[0].eigPerCost,
            },
        };
    }

    planNextExperiment(candidates, context = {}) {
        return this.rankCandidates(candidates, context);
    }

    proposeAndRank(families, context = {}) {
        const list = Array.isArray(families) ? families : [families];
        const candidates = list.flatMap(fam => proposeStandardExperiments(fam, context));
        return this.rankCandidates(candidates, context);
    }
}

// ---------------------------------------------------------------------------
// 6. ExperimentExecutor (Provenance & Mandatory Physical Safety Gate)
// ---------------------------------------------------------------------------

function extractSafetyProfile(experiment) {
    const p = experiment?.parameters ?? {};
    const sm = experiment?.safetyMetrics ?? {};

    const forceCandidates = [
        sm.peakForceN,
        p.peakForceN,
        p.maxForceN,
        p.loadN,
        p.normalForceN,
        p.impactForceN,
    ].filter(isFiniteNumber);

    const velocityCandidates = [
        sm.peakVelocityMs,
        p.peakVelocityMs,
        p.maxVelocityMs,
        p.velocityMs,
        p.impactVelocityMs,
        p.pressVelocityMs,
        p.strikeVelocityMs,
    ].filter(isFiniteNumber);

    const positions = [];
    for (const candidatePos of [sm.targetPosition, p.targetPosition, p.impactPoint, p.at]) {
        if (Array.isArray(candidatePos) && candidatePos.length === 3 && candidatePos.every(isFiniteNumber)) {
            positions.push(candidatePos);
        }
    }
    if (Array.isArray(p.positions)) {
        for (const pos of p.positions) {
            if (Array.isArray(pos) && pos.length === 3 && pos.every(isFiniteNumber)) {
                positions.push(pos);
            }
        }
    }

    return {
        peakForceN: forceCandidates.length > 0 ? Math.max(...forceCandidates.map(Math.abs)) : 0,
        peakVelocityMs: velocityCandidates.length > 0 ? Math.max(...velocityCandidates.map(Math.abs)) : 0,
        positions,
    };
}

function validateSafetyEnvelopeAndAuthorization(experiment, authorization) {
    if (!authorization || typeof authorization !== 'object') {
        throw new Error(
            'Physical device execution refused: explicit authorization object { safetyEnvelope, authorizationToken, authorizedBy } is required',
        );
    }
    const { safetyEnvelope, authorizationToken, authorizedBy } = authorization;

    if (typeof authorizationToken !== 'string' || authorizationToken.trim().length === 0) {
        throw new Error('Physical device execution refused: non-empty authorizationToken is required');
    }
    if (typeof authorizedBy !== 'string' || authorizedBy.trim().length === 0) {
        throw new Error('Physical device execution refused: non-empty authorizedBy operator identity is required');
    }
    if (!safetyEnvelope || typeof safetyEnvelope !== 'object') {
        throw new Error('Physical device execution refused: explicit safetyEnvelope is required');
    }
    if (safetyEnvelope.emergencyStopVerified !== true) {
        throw new Error('Physical device execution refused: safetyEnvelope.emergencyStopVerified must be strictly true');
    }
    if (!isFiniteNumber(safetyEnvelope.maxForceN) || !(safetyEnvelope.maxForceN > 0)) {
        throw new Error('Physical device execution refused: safetyEnvelope.maxForceN must be a positive finite number');
    }
    if (!isFiniteNumber(safetyEnvelope.maxVelocityMs) || !(safetyEnvelope.maxVelocityMs > 0)) {
        throw new Error('Physical device execution refused: safetyEnvelope.maxVelocityMs must be a positive finite number');
    }

    const wb = safetyEnvelope.workspaceBounds;
    if (
        !wb || typeof wb !== 'object' ||
        !Array.isArray(wb.min) || wb.min.length !== 3 || !wb.min.every(isFiniteNumber) ||
        !Array.isArray(wb.max) || wb.max.length !== 3 || !wb.max.every(isFiniteNumber) ||
        wb.min.some((v, i) => !(v < wb.max[i]))
    ) {
        throw new Error(
            'Physical device execution refused: safetyEnvelope.workspaceBounds must specify valid { min: [x,y,z], max: [x,y,z] } with min < max',
        );
    }

    const profile = extractSafetyProfile(experiment);
    if (profile.peakForceN > safetyEnvelope.maxForceN) {
        throw new Error(
            `Physical device execution refused: experiment peak force ${profile.peakForceN} N exceeds safetyEnvelope.maxForceN (${safetyEnvelope.maxForceN} N)`,
        );
    }
    if (profile.peakVelocityMs > safetyEnvelope.maxVelocityMs) {
        throw new Error(
            `Physical device execution refused: experiment peak velocity ${profile.peakVelocityMs} m/s exceeds safetyEnvelope.maxVelocityMs (${safetyEnvelope.maxVelocityMs} m/s)`,
        );
    }
    for (const pos of profile.positions) {
        for (let axis = 0; axis < 3; axis++) {
            if (pos[axis] < wb.min[axis] || pos[axis] > wb.max[axis]) {
                throw new Error(
                    `Physical device execution refused: target position [${pos.join(', ')}] violates safetyEnvelope.workspaceBounds on axis ${axis} ([${wb.min[axis]}, ${wb.max[axis]}])`,
                );
            }
        }
    }

    return {
        verified: true,
        authorizedBy,
        emergencyStopVerified: true,
        checkedProfile: profile,
        envelope: {
            maxForceN: safetyEnvelope.maxForceN,
            maxVelocityMs: safetyEnvelope.maxVelocityMs,
            workspaceBounds: { min: wb.min.slice(), max: wb.max.slice() },
        },
    };
}

/**
 * Provenance-enforcing experiment executor across simulated, recorded-import, and physical-device modes.
 * Never allows synthetic simulation to masquerade as empirical calibration, and strictly refuses
 * unauthorized or out-of-envelope physical device execution.
 */
export class ExperimentExecutor {
    constructor({ runners = {} } = {}) {
        this.runners = { ...runners };
        this.history = [];
    }

    registerRunner(mode, runnerFn) {
        if (!EXECUTION_MODE_SET.has(mode)) {
            throw new Error(`Invalid execution mode "${mode}". Expected one of: ${EXECUTION_MODES.join(', ')}`);
        }
        if (typeof runnerFn !== 'function') {
            throw new TypeError(`Runner for mode "${mode}" must be a function`);
        }
        this.runners[mode] = runnerFn;
        return this;
    }

    execute({
        mode,
        experiment,
        authorization = null,
        recordedData = null,
        runner = null,
    } = {}) {
        if (!EXECUTION_MODE_SET.has(mode)) {
            throw new Error(`Invalid execution mode "${mode}". Expected one of: ${EXECUTION_MODES.join(', ')}`);
        }
        if (!experiment || typeof experiment !== 'object') {
            throw new Error('ExperimentExecutor.execute requires an experiment protocol object');
        }

        const timestamp = new Date().toISOString();
        const evidenceKind = mode === 'simulated' ? 'synthetic_recovery' : 'empirical_calibration';
        let safetyAudit = null;

        if (mode === 'physical_device') {
            try {
                safetyAudit = validateSafetyEnvelopeAndAuthorization(experiment, authorization);
            } catch (err) {
                this.history.push(Object.freeze({
                    timestamp,
                    mode,
                    evidenceKind,
                    experimentId: experiment.id ?? null,
                    status: 'refused',
                    reason: err.message,
                }));
                throw err;
            }
        }

        const activeRunner = typeof runner === 'function' ? runner : this.runners[mode];
        let payload;
        if (typeof activeRunner === 'function') {
            payload = activeRunner(experiment, { mode, evidenceKind, recordedData, safetyAudit });
        } else if (mode === 'recorded_import') {
            if (recordedData === null || recordedData === undefined) {
                throw new Error('recorded_import execution requires recordedData or a registered runner');
            }
            payload = { imported: true, data: recordedData };
        } else if (mode === 'simulated') {
            payload = {
                simulated: true,
                experimentId: experiment.id ?? null,
                parameters: experiment.parameters ?? {},
            };
        } else {
            payload = {
                dispatched: true,
                experimentId: experiment.id ?? null,
                parameters: experiment.parameters ?? {},
            };
        }

        const record = Object.freeze({
            timestamp,
            mode,
            evidenceKind,
            status: 'executed',
            experimentId: experiment.id ?? null,
            family: experiment.family ?? null,
            provenance: Object.freeze({
                mode,
                evidenceKind,
                isSynthetic: evidenceKind === 'synthetic_recovery',
                isEmpirical: evidenceKind === 'empirical_calibration',
                authorizedBy: safetyAudit?.authorizedBy ?? null,
                safetyVerified: mode === 'physical_device' ? Boolean(safetyAudit?.verified) : null,
            }),
            safetyAudit,
            result: payload,
        });

        this.history.push(record);
        return record;
    }

    getHistory() {
        return this.history.slice();
    }
}

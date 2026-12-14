/**
 * INVERSE-SIMULATION WORKBENCH (Section 12)
 * (`core/packages/runtime/adapters/inverse-workbench.js`)
 *
 * Pure ES module — compatible with Node >=22 and browsers, zero external npm dependencies.
 *
 * Extends CommandAGI's versioned scene documents, deterministic snapshots (`./sim-snapshot.js`),
 * and append-only hash-chained calibration run streams (`runStream`) to provide a full
 * programmatic and JSON-RPC-ready inverse-simulation calibration workbench:
 *
 *   1. importObservations(bundle, { format, metadata })
 *   2. inspectScene()
 *   3. selectParameters(paramIds)
 *   4. compareRollouts({ observed, simulated, residualEvaluator })
 *   5. runCalibration({ optimizer, observations, rolloutFn, independentValidation, fidelityProfile, seed })
 *   6. proposeMeasurements({ planner, candidateExperiments })
 *   7. approveParameterUpdate({ runId, approvedBy, note, paramIds })
 *   8. compareFidelityProfiles({ profiles, rolloutFactory, observations })
 *   9. replayCalibrationRun(runId)
 *  10. exportCalibratedWorld()
 *
 * Designed with clean duck-typed / dependency-injected interfaces so it works standalone and
 * composes seamlessly with `parameter-registry.js`, `observation-residuals.js`,
 * `inverse-physics.js`, `active-sysid.js`, and `real-to-sim.js`.
 */

import { snapshotOf, loadSnapshot, capture, restoreInto } from './sim-snapshot.js';
import { sha256Hex, canonicalJson } from '../../domain/world/digital-sysid.js';

// ============================================================================
// Constants & Utilities
// ============================================================================

export const DEFAULT_FIDELITY_PROFILES = Object.freeze({
    rl_fast: Object.freeze({
        id: 'rl_fast',
        dt: 0.02,
        substeps: 1,
        solverIterations: 4,
        tierRank: 1,
    }),
    standard: Object.freeze({
        id: 'standard',
        dt: 0.01,
        substeps: 2,
        solverIterations: 8,
        tierRank: 2,
    }),
    reference_audit: Object.freeze({
        id: 'reference_audit',
        dt: 0.002,
        substeps: 4,
        solverIterations: 16,
        tierRank: 3,
    }),
});

const LOG2 = Math.log(2);
const log2 = x => (x > 0 ? Math.log(x) / LOG2 : 0);
const clamp = (x, lo, hi) => (Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : lo);
const round6 = x => (Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : 0);
const round8 = x => (Number.isFinite(x) ? Math.round(x * 1e8) / 1e8 : 0);

function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (ArrayBuffer.isView(v)) return Array.from(v);
    if (Array.isArray(v)) return v.map(deepClone);
    if (v instanceof Map) return new Map([...v.entries()].map(([k, val]) => [deepClone(k), deepClone(val)]));
    if (v instanceof Set) return new Set([...v.values()].map(deepClone));
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = deepClone(val);
    return out;
}

function deepFreeze(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Object.isFrozen(v)) return v;
    Object.freeze(v);
    for (const key of Object.keys(v)) {
        deepFreeze(v[key]);
    }
    return v;
}

/** Deterministic Mulberry32 PRNG for reproducible calibration runs & replays. */
class StatefulRng {
    constructor(seed = 42) {
        this.state = (Number(seed) >>> 0) || 1;
    }

    next() {
        let t = (this.state = (this.state + 0x6D2B79F5) >>> 0);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    normal() {
        const u1 = Math.max(1e-12, this.next());
        const u2 = this.next();
        return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    }
}

function setByPath(obj, pathStr, value) {
    if (!obj || typeof obj !== 'object' || typeof pathStr !== 'string' || !pathStr) return false;
    const parts = pathStr.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        const p = parts[i];
        if (Array.isArray(cur)) {
            const idx = Number.isInteger(Number(p))
                ? Number(p)
                : cur.findIndex(item => item && item.id === p);
            if (idx < 0 || !cur[idx]) return false;
            cur = cur[idx];
        } else {
            if (cur[p] === undefined || cur[p] === null || typeof cur[p] !== 'object') {
                cur[p] = {};
            }
            cur = cur[p];
        }
    }
    const last = parts[parts.length - 1];
    if (Array.isArray(cur)) {
        const idx = Number.isInteger(Number(last))
            ? Number(last)
            : cur.findIndex(item => item && item.id === last);
        if (idx < 0) return false;
        cur[idx] = value;
    } else {
        cur[last] = value;
    }
    return true;
}

function nowMs() {
    if (typeof globalThis.performance?.now === 'function') {
        return globalThis.performance.now();
    }
    return Date.now();
}

// ============================================================================
// Pure-JS Dense Linear Algebra (Zero Dependencies)
// ============================================================================

function matMul(A, B) {
    const m = A.length;
    const k = B.length;
    const n = B[0]?.length ?? 0;
    const C = Array.from({ length: m }, () => new Array(n).fill(0));
    for (let i = 0; i < m; i++) {
        for (let t = 0; t < k; t++) {
            const a = A[i][t];
            if (a === 0) continue;
            for (let j = 0; j < n; j++) C[i][j] += a * B[t][j];
        }
    }
    return C;
}

function transpose(A) {
    const m = A.length;
    const n = A[0]?.length ?? 0;
    const T = Array.from({ length: n }, () => new Array(m).fill(0));
    for (let i = 0; i < m; i++) {
        for (let j = 0; j < n; j++) T[j][i] = A[i][j];
    }
    return T;
}

/** Solve A * x = b via Gaussian elimination with partial pivoting. */
function solveLinearSystem(A, b) {
    const n = b.length;
    if (n === 0) return [];
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
        let pivotRow = col;
        let maxAbs = Math.abs(M[col][col]);
        for (let r = col + 1; r < n; r++) {
            const a = Math.abs(M[r][col]);
            if (a > maxAbs) {
                maxAbs = a;
                pivotRow = r;
            }
        }
        if (maxAbs < 1e-14) {
            M[col][col] = 1e-12;
        } else if (pivotRow !== col) {
            const tmp = M[col];
            M[col] = M[pivotRow];
            M[pivotRow] = tmp;
        }
        const diag = M[col][col];
        for (let r = col + 1; r < n; r++) {
            const factor = M[r][col] / diag;
            if (factor === 0) continue;
            for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
        }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let sum = M[r][n];
        for (let c = r + 1; c < n; c++) sum -= M[r][c] * x[c];
        x[r] = sum / (Math.abs(M[r][r]) < 1e-14 ? 1e-12 : M[r][r]);
    }
    return x;
}

/** Invert an n x n matrix via Gauss-Jordan elimination with partial pivoting. */
function invertMatrix(A) {
    const n = A.length;
    if (n === 0) return [];
    const aug = A.map((row, i) => {
        const idRow = new Array(n).fill(0);
        idRow[i] = 1;
        return [...row, ...idRow];
    });
    for (let col = 0; col < n; col++) {
        let pivotRow = col;
        let maxAbs = Math.abs(aug[col][col]);
        for (let r = col + 1; r < n; r++) {
            const a = Math.abs(aug[r][col]);
            if (a > maxAbs) {
                maxAbs = a;
                pivotRow = r;
            }
        }
        if (pivotRow !== col) {
            const tmp = aug[col];
            aug[col] = aug[pivotRow];
            aug[pivotRow] = tmp;
        }
        let diag = aug[col][col];
        if (Math.abs(diag) < 1e-12) diag = diag >= 0 ? 1e-12 : -1e-12;
        for (let c = 0; c < 2 * n; c++) aug[col][c] /= diag;
        for (let r = 0; r < n; r++) {
            if (r === col) continue;
            const factor = aug[r][col];
            if (factor === 0) continue;
            for (let c = 0; c < 2 * n; c++) aug[r][c] -= factor * aug[col][c];
        }
    }
    return aug.map(row => row.slice(n));
}

/**
 * Symmetric Jacobi eigendecomposition: returns sorted eigenvalues (descending) and eigenvectors.
 */
function symmetricEigen(S, maxSweeps = 60) {
    const n = S.length;
    if (n === 0) return { eigenvalues: [], eigenvectors: [] };
    const A = S.map((row, i) => row.map((v, j) => 0.5 * (v + S[j][i])));
    const V = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => (i === j ? 1 : 0)));

    for (let sweep = 0; sweep < maxSweeps; sweep++) {
        let maxOff = 0;
        let p = 0;
        let q = 1;
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                const a = Math.abs(A[i][j]);
                if (a > maxOff) {
                    maxOff = a;
                    p = i;
                    q = j;
                }
            }
        }
        if (maxOff < 1e-12) break;

        const diff = A[q][q] - A[p][p];
        let t;
        if (Math.abs(A[p][q]) < Math.abs(diff) * 1e-36) {
            t = A[p][q] / diff;
        } else {
            const phi = diff / (2 * A[p][q]);
            t = 1 / (Math.abs(phi) + Math.sqrt(phi * phi + 1));
            if (phi < 0) t = -t;
        }
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;
        const tau = s / (1 + c);

        const apq = A[p][q];
        A[p][q] = 0;
        A[q][p] = 0;
        A[p][p] -= t * apq;
        A[q][q] += t * apq;

        for (let r = 0; r < n; r++) {
            if (r === p || r === q) continue;
            const arp = A[r][p];
            const arq = A[r][q];
            A[r][p] = arp - s * (arq + tau * arp);
            A[p][r] = A[r][p];
            A[r][q] = arq + s * (arp - tau * arq);
            A[q][r] = A[r][q];
        }
        for (let r = 0; r < n; r++) {
            const vrp = V[r][p];
            const vrq = V[r][q];
            V[r][p] = vrp - s * (vrq + tau * vrp);
            V[r][q] = vrq + s * (vrp - tau * vrq);
        }
    }

    const pairs = Array.from({ length: n }, (_, i) => ({
        val: A[i][i],
        vec: V.map(row => row[i]),
    })).sort((a, b) => b.val - a.val);

    return {
        eigenvalues: pairs.map(p => p.val),
        eigenvectors: pairs.map(p => p.vec),
    };
}

/**
 * Compute log2(det(I + A)) for a real matrix A = sigma^-2 * Sigma^{1/2} * (J^T J) * Sigma^{1/2}
 * via symmetric eigendecomposition (numerically stable for arbitrary dimension).
 */
function log2DetIdentityPlusSymmetric(M) {
    const { eigenvalues } = symmetricEigen(M);
    let sum = 0;
    for (const ev of eigenvalues) {
        sum += log2(1 + Math.max(0, ev));
    }
    return sum;
}

/** Symmetric positive semi-definite matrix square root via eigendecomposition. */
function symmetricSqrt(S) {
    const n = S.length;
    if (n === 0) return [];
    const { eigenvalues, eigenvectors } = symmetricEigen(S);
    const out = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let k = 0; k < n; k++) {
        const s = Math.sqrt(Math.max(0, eigenvalues[k]));
        const v = eigenvectors[k];
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                out[i][j] += s * v[i] * v[j];
            }
        }
    }
    return out;
}

// ============================================================================
// Spatiotemporal & Multi-Modality Residual Helpers
// ============================================================================

function normalizeFrames(data) {
    if (!data) return [];
    if (Array.isArray(data)) {
        return data.map((item, idx) => {
            if (typeof item === 'number') return { t: idx, values: [item] };
            if (Array.isArray(item)) return { t: idx, state: item.map(Number) };
            return { t: Number.isFinite(item?.t) ? item.t : idx, ...item };
        });
    }
    if (Array.isArray(data.frames)) return normalizeFrames(data.frames);
    if (Array.isArray(data.trajectory)) return normalizeFrames(data.trajectory);
    if (Array.isArray(data.samples)) return normalizeFrames(data.samples);
    return [];
}

function flattenNumericField(val) {
    if (typeof val === 'number' && Number.isFinite(val)) return [val];
    if (Array.isArray(val) || ArrayBuffer.isView(val)) {
        return Array.from(val, Number).filter(Number.isFinite);
    }
    if (val && typeof val === 'object') {
        const nums = [];
        for (const k of Object.keys(val).sort()) {
            const sub = flattenNumericField(val[k]);
            for (const x of sub) nums.push(x);
        }
        return nums;
    }
    return [];
}

function extractFrameModalities(frame) {
    const mods = {};
    for (const [k, v] of Object.entries(frame ?? {})) {
        if (k === 't' || k === 'step' || k === 'timestamp' || k === 'meta' || k === 'metadata') continue;
        const vec = flattenNumericField(v);
        if (vec.length > 0) mods[k] = vec;
    }
    return mods;
}

function defaultCompareRollouts(observed, simulated, { modalities = null } = {}) {
    const obsFrames = normalizeFrames(observed);
    const simFrames = normalizeFrames(simulated);
    const count = Math.min(obsFrames.length, simFrames.length);

    if (count === 0) {
        return {
            timeline: [],
            modalities: {},
            spatialSummary: { rmse: 0, maxError: 0, meanPositionError: 0 },
            temporalSummary: { stepCount: 0, durationS: 0, meanTimeDeltaS: 0, maxTimeDeltaS: 0 },
            summary: { rmse: 0, mae: 0, maxError: 0, r2: 1, stepCount: 0, durationS: 0 },
            residualVector: [],
        };
    }

    const modAcc = new Map();
    const timeline = [];
    const residualVector = [];
    let totalSqErr = 0;
    let totalAbsErr = 0;
    let totalCount = 0;
    let maxErr = 0;
    let obsSum = 0;
    let obsSqSum = 0;
    let timeDeltaSum = 0;
    let maxTimeDelta = 0;
    let posErrSum = 0;
    let posErrCount = 0;

    for (let i = 0; i < count; i++) {
        const ofr = obsFrames[i];
        const sfr = simFrames[i];
        const tObs = Number.isFinite(ofr.t) ? ofr.t : i;
        const tSim = Number.isFinite(sfr.t) ? sfr.t : i;
        const dtErr = Math.abs(tSim - tObs);
        timeDeltaSum += dtErr;
        if (dtErr > maxTimeDelta) maxTimeDelta = dtErr;

        const oMods = extractFrameModalities(ofr);
        const sMods = extractFrameModalities(sfr);
        const modNames = Array.isArray(modalities) && modalities.length > 0
            ? modalities.filter(m => m in oMods && m in sMods)
            : Object.keys(oMods).filter(m => m in sMods).sort();

        const stepModErrors = {};
        let stepSq = 0;
        let stepDims = 0;

        for (const mName of modNames) {
            const ov = oMods[mName];
            const sv = sMods[mName];
            const dLen = Math.min(ov.length, sv.length);
            if (dLen === 0) continue;

            let mSq = 0;
            let mAbs = 0;
            let mBias = 0;
            let mMax = 0;

            for (let d = 0; d < dLen; d++) {
                const err = sv[d] - ov[d];
                const absE = Math.abs(err);
                residualVector.push(err);
                mSq += err * err;
                mAbs += absE;
                mBias += err;
                if (absE > mMax) mMax = absE;
                if (absE > maxErr) maxErr = absE;

                totalSqErr += err * err;
                totalAbsErr += absE;
                totalCount += 1;
                obsSum += ov[d];
                obsSqSum += ov[d] * ov[d];
            }

            const l2 = Math.sqrt(mSq);
            stepModErrors[mName] = {
                l2: round6(l2),
                rmse: round6(Math.sqrt(mSq / dLen)),
                maxAbs: round6(mMax),
            };
            stepSq += mSq;
            stepDims += dLen;

            if (mName === 'position' || mName === 'pose' || mName === 'x') {
                posErrSum += l2;
                posErrCount += 1;
            }

            let acc = modAcc.get(mName);
            if (!acc) {
                acc = { sqSum: 0, absSum: 0, biasSum: 0, maxErr: 0, count: 0 };
                modAcc.set(mName, acc);
            }
            acc.sqSum += mSq;
            acc.absSum += mAbs;
            acc.biasSum += mBias;
            if (mMax > acc.maxErr) acc.maxErr = mMax;
            acc.count += dLen;
        }

        timeline.push({
            step: i,
            t: round6(tObs),
            timeDeltaS: round6(dtErr),
            l2Norm: round6(Math.sqrt(stepSq)),
            rmse: stepDims > 0 ? round6(Math.sqrt(stepSq / stepDims)) : 0,
            modalities: stepModErrors,
        });
    }

    const modalityBreakdown = {};
    for (const [mName, acc] of modAcc.entries()) {
        modalityBreakdown[mName] = {
            rmse: acc.count > 0 ? round6(Math.sqrt(acc.sqSum / acc.count)) : 0,
            mae: acc.count > 0 ? round6(acc.absSum / acc.count) : 0,
            bias: acc.count > 0 ? round6(acc.biasSum / acc.count) : 0,
            maxError: round6(acc.maxErr),
            sampleCount: acc.count,
        };
    }

    const rmse = totalCount > 0 ? Math.sqrt(totalSqErr / totalCount) : 0;
    const mae = totalCount > 0 ? totalAbsErr / totalCount : 0;
    const obsMean = totalCount > 0 ? obsSum / totalCount : 0;
    const ssTot = Math.max(0, obsSqSum - totalCount * obsMean * obsMean);
    const r2 = ssTot > 1e-12 ? 1 - totalSqErr / ssTot : (totalSqErr < 1e-12 ? 1 : 0);
    const durationS = count > 1
        ? Math.max(0, (obsFrames[count - 1].t ?? count - 1) - (obsFrames[0].t ?? 0))
        : 0;

    return {
        timeline,
        modalities: modalityBreakdown,
        spatialSummary: {
            rmse: round6(rmse),
            maxError: round6(maxErr),
            meanPositionError: posErrCount > 0 ? round6(posErrSum / posErrCount) : round6(rmse),
        },
        temporalSummary: {
            stepCount: count,
            durationS: round6(durationS),
            meanTimeDeltaS: round6(timeDeltaSum / count),
            maxTimeDeltaS: round6(maxTimeDelta),
        },
        summary: {
            rmse: round6(rmse),
            mae: round6(mae),
            maxError: round6(maxErr),
            r2: round6(r2),
            stepCount: count,
            durationS: round6(durationS),
        },
        residualVector,
    };
}

// ============================================================================
// Parameter Normalization (Standalone + Duck-Typed ParameterRegistry)
// ============================================================================

function normalizeParameterEntry(id, spec) {
    const value = Number(spec?.value ?? spec?.nominal ?? spec?.priorMean ?? 0);
    const priorMean = Number(spec?.priorMean ?? spec?.nominal ?? value);
    const priorStd = Math.max(1e-6, Number(spec?.priorStd ?? spec?.std ?? Math.max(0.1, Math.abs(priorMean) * 0.25)));
    const bounds = Array.isArray(spec?.bounds) && spec.bounds.length === 2
        ? [Number(spec.bounds[0]), Number(spec.bounds[1])]
        : [-Infinity, Infinity];
    return {
        id: String(spec?.id ?? id),
        value,
        priorMean,
        priorStd,
        posteriorMean: Number.isFinite(spec?.posteriorMean) ? Number(spec.posteriorMean) : null,
        posteriorStd: Number.isFinite(spec?.posteriorStd) ? Number(spec.posteriorStd) : null,
        bounds,
        unit: spec?.unit ?? '',
        provenance: spec?.provenance ?? 'prior',
        targetPath: spec?.targetPath ?? null,
        uncertain: spec?.uncertain !== false,
        metadata: deepClone(spec?.metadata ?? {}),
        approvalHistory: Array.isArray(spec?.approvalHistory) ? deepClone(spec.approvalHistory) : [],
    };
}

function normalizeParametersCollection(parameters, parameterRegistry = null) {
    const out = {};
    if (parameterRegistry) {
        const list = typeof parameterRegistry.list === 'function'
            ? parameterRegistry.list()
            : (typeof parameterRegistry.toJSON === 'function' ? parameterRegistry.toJSON() : []);
        if (Array.isArray(list)) {
            for (const item of list) {
                if (item?.id) out[item.id] = normalizeParameterEntry(item.id, item);
            }
        } else if (list && typeof list === 'object') {
            for (const [id, item] of Object.entries(list)) {
                out[id] = normalizeParameterEntry(id, item);
            }
        }
    }
    if (Array.isArray(parameters)) {
        for (const item of parameters) {
            if (item?.id) out[item.id] = normalizeParameterEntry(item.id, item);
        }
    } else if (parameters && typeof parameters === 'object') {
        for (const [id, item] of Object.entries(parameters)) {
            out[id] = typeof item === 'number'
                ? normalizeParameterEntry(id, { value: item })
                : normalizeParameterEntry(id, item);
        }
    }
    return out;
}

// ============================================================================
// InverseWorkbenchSession
// ============================================================================

export class InverseWorkbenchSession {
    constructor(options = {}) {
        const now = (options.clock ?? (() => new Date().toISOString()))();
        this._clock = options.clock ?? (() => new Date().toISOString());
        this._parameterRegistry = options.parameterRegistry ?? null;
        this._engine = options.engine ?? null;
        this._cloneEngine = options.cloneEngine ?? null;
        this._runSink = options.runSink ?? null;
        this._fidelityProfiles = {
            ...DEFAULT_FIDELITY_PROFILES,
            ...(options.fidelityProfiles ?? {}),
        };

        const rawDoc = options.sceneDocument ?? null;
        const scene = deepClone(rawDoc?.scene ?? options.scene ?? { bodies: [], joints: [], robots: [] });
        const params = normalizeParametersCollection(
            rawDoc?.parameters ?? options.parameters ?? {},
            this._parameterRegistry
        );

        this._doc = {
            schemaVersion: rawDoc?.schemaVersion ?? 'commandagi.scene-document.v1',
            sceneId: rawDoc?.sceneId ?? options.sceneId ?? `scene-${sha256Hex(canonicalJson(scene)).slice(0, 8)}`,
            revision: Number.isInteger(rawDoc?.revision) ? rawDoc.revision : 1,
            scene,
            parameters: params,
            provenance: {
                createdAt: rawDoc?.provenance?.createdAt ?? now,
                updatedAt: rawDoc?.provenance?.updatedAt ?? now,
                history: deepClone(rawDoc?.provenance?.history ?? []),
                metadata: deepClone(options.metadata ?? rawDoc?.provenance?.metadata ?? {}),
            },
        };
        this._refreshDocumentHashes();

        /** @type {Map<string, object>} */
        this._observationBundles = new Map();
        /** @type {Set<string>} */
        this._selectedParamIds = new Set(
            Object.values(this._doc.parameters).filter(p => p.uncertain).map(p => p.id)
        );
        /** @type {Array<object>} Append-only hash-chained calibration run stream */
        this._runStream = [];
        this._runStreamSeq = 0;
        /** @type {Map<string, object>} */
        this._calibrationRuns = new Map();
        /** @type {Map<string, object>} Internal deterministic replay recipes */
        this._replayRecipes = new Map();
        /** @type {Array<object>} */
        this._measurementProposals = [];
        this._nextIdSeq = 1;

        this._appendRunStream('workbench_opened', {
            sceneId: this._doc.sceneId,
            revision: this._doc.revision,
            sceneHash: this._doc.provenance.sceneHash,
            documentHash: this._doc.provenance.documentHash,
            parameterCount: Object.keys(this._doc.parameters).length,
        });
    }

    _nextId(prefix) {
        return `${prefix}-${String(this._nextIdSeq++).padStart(4, '0')}`;
    }

    _refreshDocumentHashes() {
        this._doc.provenance.sceneHash = sha256Hex(canonicalJson(this._doc.scene));
        this._doc.provenance.documentHash = this.computeAuthoritativeHash();
    }

    /**
     * Authoritative cryptographic digest covering revision, scene geometry/state, and parameters.
     */
    computeAuthoritativeHash() {
        return sha256Hex(canonicalJson({
            schemaVersion: this._doc.schemaVersion,
            sceneId: this._doc.sceneId,
            revision: this._doc.revision,
            scene: this._doc.scene,
            parameters: this._doc.parameters,
        }));
    }

    /**
     * Append an immutable hash-chained record to the calibration run stream.
     */
    _appendRunStream(event, payload = {}) {
        const seq = ++this._runStreamSeq;
        const prevHash = this._runStream.length > 0
            ? this._runStream[this._runStream.length - 1].entryHash
            : '0'.repeat(64);
        const recordCore = {
            seq,
            t: this._clock(),
            kind: 'workbench_event',
            event,
            prevHash,
            payload: deepClone(payload),
        };
        const entryHash = sha256Hex(canonicalJson(recordCore));
        const entry = deepFreeze({ ...recordCore, entryHash });
        this._runStream.push(entry);
        if (this._runSink && typeof this._runSink.append === 'function') {
            this._runSink.append(entry);
        }
        return entry;
    }

    /** Return an immutable copy of the append-only run stream. */
    getRunStream() {
        return this._runStream.slice();
    }

    /** Capture a deterministic snapshot of the workbench state (and optional live engine via sim-snapshot.js). */
    getSnapshot() {
        let engineSnapshot = null;
        if (this._engine) {
            try {
                engineSnapshot = snapshotOf(this._engine);
            } catch {
                engineSnapshot = capture(this._engine, 'workbench.engine');
            }
        }
        return {
            schemaVersion: 'commandagi.workbench-snapshot.v1',
            capturedAt: this._clock(),
            authoritativeHash: this.computeAuthoritativeHash(),
            sceneDocument: deepClone(this._doc),
            selectedParamIds: [...this._selectedParamIds],
            runStreamLength: this._runStream.length,
            lastRunStreamHash: this._runStream.at(-1)?.entryHash ?? null,
            engineSnapshot,
        };
    }

    /** Restore a live fresh engine from a snapshot via CommandAGI's sim-snapshot.js. */
    restoreEngineSnapshot(freshEngine, engineSnapshot) {
        if (!freshEngine || !engineSnapshot) {
            throw new TypeError('restoreEngineSnapshot requires a freshEngine and engineSnapshot');
        }
        if ('rapier' in engineSnapshot || 'step' in engineSnapshot) {
            loadSnapshot(freshEngine, engineSnapshot);
            return freshEngine;
        }
        return restoreInto(freshEngine, engineSnapshot);
    }

    // ========================================================================
    // 1. importObservations
    // ========================================================================

    /**
     * Freeze raw empirical observations with a SHA-256 digest and store inferred
     * annotations in a strictly separate container.
     */
    importObservations(bundle, { format = 'json', metadata = {}, bundleId = null, annotations = null } = {}) {
        if (bundle === null || bundle === undefined) {
            throw new TypeError('importObservations requires a non-null observation bundle');
        }
        const id = bundleId ?? this._nextId('obs');
        if (this._observationBundles.has(id)) {
            throw new Error(`Observation bundle "${id}" already exists; raw bundles are immutable`);
        }

        const rawFrozen = deepFreeze(deepClone(bundle));
        const digest = sha256Hex(canonicalJson(rawFrozen));
        const frames = normalizeFrames(rawFrozen);
        const importedAt = this._clock();

        const record = {
            bundleId: id,
            format,
            sha256: digest,
            importedAt,
            recordCount: frames.length,
            metadata: deepFreeze(deepClone(metadata)),
            raw: rawFrozen,
            annotations: {
                inferred: deepClone(annotations ?? {}),
                notes: [],
            },
        };
        this._observationBundles.set(id, record);

        this._appendRunStream('observations_imported', {
            bundleId: id,
            format,
            sha256: digest,
            recordCount: frames.length,
            metadata,
        });

        return {
            bundleId: record.bundleId,
            format: record.format,
            sha256: record.sha256,
            importedAt: record.importedAt,
            recordCount: record.recordCount,
            metadata: record.metadata,
            raw: record.raw,
            annotations: deepClone(record.annotations),
        };
    }

    /**
     * Attach separate inferred annotations to an imported bundle without mutating the frozen raw data.
     */
    annotateObservations(bundleId, annotation) {
        const rec = this._observationBundles.get(bundleId);
        if (!rec) throw new Error(`Unknown observation bundle "${bundleId}"`);
        if (annotation && typeof annotation === 'object') {
            rec.annotations.inferred = { ...rec.annotations.inferred, ...deepClone(annotation) };
        } else {
            rec.annotations.notes.push({ at: this._clock(), text: String(annotation) });
        }
        this._appendRunStream('observations_annotated', {
            bundleId,
            rawSha256: rec.sha256,
            annotationKeys: Object.keys(rec.annotations.inferred),
        });
        return deepClone(rec.annotations);
    }

    // ========================================================================
    // 2. inspectScene
    // ========================================================================

    /**
     * Inspect reconstructed scene graph, visual-vs-collision separation report,
     * separate inferred annotations, and parameter uncertainty summary.
     */
    inspectScene() {
        const scene = this._doc.scene ?? {};
        const bodies = Array.isArray(scene.bodies) ? scene.bodies : [];
        const joints = Array.isArray(scene.joints) ? scene.joints : [];
        const robots = Array.isArray(scene.robots) ? scene.robots : [];
        const sensors = Array.isArray(scene.sensors) ? scene.sensors : [];
        const zones = Array.isArray(scene.zones) ? scene.zones : [];

        // Visual-vs-collision separation audit
        let pairedSeparated = 0;
        let visualOnly = 0;
        let collisionOnly = 0;
        let sharedUnseparated = 0;
        const bodyReports = [];

        for (const b of bodies) {
            const hasVisual = Boolean(b.visual || b.visualMesh || b.appearance || b.renderShape);
            const hasCollision = Boolean(b.collision || b.collider || b.collisionShape || b.collisionPrimitives);
            const hasGenericShape = Boolean(b.shape && !hasVisual && !hasCollision);

            let status = 'none';
            if (hasVisual && hasCollision) {
                const sameRef = (b.visual && b.collision && canonicalJson(b.visual) === canonicalJson(b.collision))
                    && Boolean(b.visual.mesh && b.collision.mesh && b.visual.mesh === b.collision.mesh);
                if (sameRef) {
                    status = 'shared_unseparated';
                    sharedUnseparated += 1;
                } else {
                    status = 'separated';
                    pairedSeparated += 1;
                }
            } else if (hasVisual) {
                status = 'visual_only';
                visualOnly += 1;
            } else if (hasCollision) {
                status = 'collision_only';
                collisionOnly += 1;
            } else if (hasGenericShape) {
                status = 'shared_unseparated';
                sharedUnseparated += 1;
            }

            bodyReports.push({
                id: b.id ?? null,
                hasVisual,
                hasCollision,
                status,
            });
        }

        // Pending updates lookup
        const pendingByParam = new Map();
        for (const run of this._calibrationRuns.values()) {
            if (run.status !== 'pending_review') continue;
            for (const pid of run.paramIds) {
                pendingByParam.set(pid, {
                    runId: run.runId,
                    proposedMean: run.posterior.mean[pid],
                    proposedStd: run.posterior.std[pid],
                });
            }
        }

        const parameterSummary = Object.values(this._doc.parameters).map(p => {
            const activeStd = p.posteriorStd ?? p.priorStd;
            const uncertaintyRatio = p.priorStd > 0 ? round6(activeStd / p.priorStd) : 1.0;
            return {
                id: p.id,
                value: p.value,
                priorMean: p.priorMean,
                priorStd: p.priorStd,
                posteriorMean: p.posteriorMean,
                posteriorStd: p.posteriorStd,
                bounds: [...p.bounds],
                unit: p.unit,
                provenance: p.provenance,
                selected: this._selectedParamIds.has(p.id),
                uncertaintyRatio,
                pendingUpdate: pendingByParam.get(p.id) ?? null,
            };
        });

        const annotations = [...this._observationBundles.values()].map(b => ({
            bundleId: b.bundleId,
            rawSha256: b.sha256,
            format: b.format,
            recordCount: b.recordCount,
            inferredAnnotations: deepClone(b.annotations.inferred),
            notesCount: b.annotations.notes.length,
        }));

        return {
            documentMeta: {
                schemaVersion: this._doc.schemaVersion,
                sceneId: this._doc.sceneId,
                revision: this._doc.revision,
                sceneHash: this._doc.provenance.sceneHash,
                documentHash: this._doc.provenance.documentHash,
            },
            sceneGraph: {
                bodyCount: bodies.length,
                jointCount: joints.length,
                robotCount: robots.length,
                sensorCount: sensors.length,
                zoneCount: zones.length,
                bodyIds: bodies.map(b => b.id ?? null),
                jointIds: joints.map(j => j.id ?? null),
                robotIds: robots.map(r => r.id ?? null),
            },
            visualVsCollisionReport: {
                totalBodies: bodies.length,
                pairedSeparated,
                visualOnly,
                collisionOnly,
                sharedUnseparated,
                strictlySeparated: sharedUnseparated === 0,
                bodies: bodyReports,
            },
            annotations,
            parameterUncertaintySummary: {
                totalCount: parameterSummary.length,
                selectedCount: this._selectedParamIds.size,
                pendingApprovalCount: [...this._calibrationRuns.values()].filter(r => r.status === 'pending_review').length,
                parameters: parameterSummary,
            },
        };
    }

    // ========================================================================
    // 3. selectParameters
    // ========================================================================

    /**
     * Select the subset of uncertain parameters to target in upcoming calibration runs.
     */
    selectParameters(paramIds) {
        if (!Array.isArray(paramIds) || paramIds.length === 0) {
            throw new TypeError('selectParameters requires a non-empty array of parameter IDs');
        }
        const unknown = paramIds.filter(id => !(id in this._doc.parameters));
        if (unknown.length > 0) {
            throw new Error(`selectParameters: unknown parameter ID(s): ${unknown.join(', ')}`);
        }
        this._selectedParamIds = new Set(paramIds);
        const selected = [...this._selectedParamIds];
        this._appendRunStream('parameters_selected', { selectedParamIds: selected });
        return {
            selectedParamIds: selected,
            parameters: selected.map(id => deepClone(this._doc.parameters[id])),
        };
    }

    // ========================================================================
    // 4. compareRollouts
    // ========================================================================

    /**
     * Compute spatial & temporal residual timelines, per-modality breakdown, and summary statistics.
     */
    async compareRollouts({ observed, simulated, residualEvaluator = null, modalities = null }) {
        const obsData = typeof observed === 'string'
            ? this._observationBundles.get(observed)?.raw
            : (observed?.raw ?? observed);
        if (!obsData) throw new TypeError('compareRollouts requires observed data or a valid bundleId');
        if (!simulated) throw new TypeError('compareRollouts requires simulated rollout data');

        let result;
        if (residualEvaluator) {
            if (typeof residualEvaluator === 'function') {
                result = await residualEvaluator(obsData, simulated, { modalities });
            } else if (typeof residualEvaluator.evaluate === 'function') {
                result = await residualEvaluator.evaluate(obsData, simulated, { modalities });
            } else if (typeof residualEvaluator.computeResiduals === 'function') {
                result = await residualEvaluator.computeResiduals(obsData, simulated, { modalities });
            } else if (typeof residualEvaluator.compare === 'function') {
                result = await residualEvaluator.compare(obsData, simulated, { modalities });
            } else {
                throw new TypeError('residualEvaluator must be a function or expose evaluate/computeResiduals/compare');
            }
        } else {
            result = defaultCompareRollouts(obsData, simulated, { modalities });
        }

        const comparisonDigest = sha256Hex(canonicalJson({
            summary: result.summary ?? null,
            modalities: result.modalities ?? null,
            stepCount: result.timeline?.length ?? 0,
        }));

        this._appendRunStream('rollouts_compared', {
            comparisonDigest,
            summary: result.summary ?? null,
        });

        return {
            ...result,
            comparisonDigest,
        };
    }

    // ========================================================================
    // 5. runCalibration
    // ========================================================================

    _resolveObservationInput(observations) {
        if (typeof observations === 'string') {
            const rec = this._observationBundles.get(observations);
            if (!rec) throw new Error(`Unknown observation bundleId "${observations}"`);
            return { bundleId: rec.bundleId, raw: rec.raw, sha256: rec.sha256 };
        }
        if (observations && typeof observations === 'object' && observations.bundleId && this._observationBundles.has(observations.bundleId)) {
            const rec = this._observationBundles.get(observations.bundleId);
            return { bundleId: rec.bundleId, raw: rec.raw, sha256: rec.sha256 };
        }
        const frozen = deepFreeze(deepClone(observations));
        return { bundleId: null, raw: frozen, sha256: sha256Hex(canonicalJson(frozen)) };
    }

    _buildIsolatedSceneWithParams(baseScene, baseParams, paramOverrideMap) {
        const sceneClone = deepClone(baseScene);
        const paramValues = {};
        for (const [id, p] of Object.entries(baseParams)) {
            const val = id in paramOverrideMap ? paramOverrideMap[id] : p.value;
            paramValues[id] = val;
            if (p.targetPath) {
                setByPath(sceneClone, p.targetPath, val);
            }
        }
        return { scene: sceneClone, values: paramValues };
    }

    async _defaultOptimize({
        baseScene,
        baseParams,
        paramIds,
        observationsRaw,
        rolloutFn,
        fidelityProfile,
        seed,
        maxIterations,
        priorWeight,
        residualEvaluator,
    }) {
        const rng = new StatefulRng(seed);
        const pCount = paramIds.length;
        const specs = paramIds.map(id => baseParams[id]);
        const priorMean = specs.map(s => s.priorMean);
        const priorStd = specs.map(s => s.priorStd);
        const lo = specs.map(s => s.bounds[0]);
        const hi = specs.map(s => s.bounds[1]);

        let theta = specs.map((s, i) => clamp(s.value, lo[i], hi[i]));

        const evalResidualVec = async vec => {
            const overrides = {};
            for (let i = 0; i < pCount; i++) overrides[paramIds[i]] = vec[i];
            const { scene: isoScene, values } = this._buildIsolatedSceneWithParams(baseScene, baseParams, overrides);
            const simulated = await rolloutFn({
                scene: isoScene,
                params: overrides,
                values,
                fidelityProfile,
                seed,
            });
            const cmp = residualEvaluator
                ? (typeof residualEvaluator === 'function'
                    ? await residualEvaluator(observationsRaw, simulated)
                    : await (residualEvaluator.evaluate ?? residualEvaluator.computeResiduals)(observationsRaw, simulated))
                : defaultCompareRollouts(observationsRaw, simulated);
            const rVec = Array.isArray(cmp.residualVector) && cmp.residualVector.length > 0
                ? cmp.residualVector
                : [cmp.summary?.rmse ?? 0];
            return { rVec, cmp };
        };

        const computeLoss = (rVec, vec) => {
            let dataSq = 0;
            for (let i = 0; i < rVec.length; i++) dataSq += rVec[i] * rVec[i];
            let priorSq = 0;
            for (let i = 0; i < pCount; i++) {
                const z = (vec[i] - priorMean[i]) / priorStd[i];
                priorSq += priorWeight * z * z;
            }
            return 0.5 * (dataSq + priorSq);
        };

        const computeJacobian = async (vec, r0) => {
            const m = r0.length;
            const J = Array.from({ length: m }, () => new Array(pCount).fill(0));
            for (let j = 0; j < pCount; j++) {
                const eps = Math.max(1e-5, Math.abs(vec[j]) * 1e-4, priorStd[j] * 1e-4);
                const plus = vec.slice();
                const minus = vec.slice();
                plus[j] = clamp(vec[j] + eps, lo[j], hi[j]);
                minus[j] = clamp(vec[j] - eps, lo[j], hi[j]);
                const denom = plus[j] - minus[j];
                if (Math.abs(denom) < 1e-12) continue;
                const { rVec: rPlus } = await evalResidualVec(plus);
                const { rVec: rMinus } = await evalResidualVec(minus);
                for (let i = 0; i < m; i++) {
                    J[i][j] = (rPlus[i] - rMinus[i]) / denom;
                }
            }
            return J;
        };

        let { rVec: rCur } = await evalResidualVec(theta);
        let lossCur = computeLoss(rCur, theta);
        const initialLoss = lossCur;
        const lossHistory = [round8(lossCur)];
        let lambda = 1e-3;

        // Small deterministic tie-breaker read from rng so seed is bound into trajectory
        const seedTieBreak = 1 + 1e-12 * rng.next();

        for (let iter = 0; iter < maxIterations; iter++) {
            const J = await computeJacobian(theta, rCur);
            const JT = transpose(J);
            const H = matMul(JT, J);

            // Gradient g = J^T r + priorWeight * (theta - priorMean) / priorStd^2
            const g = new Array(pCount).fill(0);
            for (let i = 0; i < pCount; i++) {
                let s = 0;
                for (let k = 0; k < rCur.length; k++) s += JT[i][k] * rCur[k];
                const invVar = priorWeight / (priorStd[i] * priorStd[i]);
                g[i] = s + invVar * (theta[i] - priorMean[i]);
                H[i][i] += invVar;
            }

            const gradNorm = Math.sqrt(g.reduce((a, x) => a + x * x, 0));
            if (gradNorm < 1e-8) break;

            let accepted = false;
            for (let attempt = 0; attempt < 8; attempt++) {
                const A = H.map((row, i) => row.map((v, j) => (i === j ? v + lambda * Math.max(1, v) * seedTieBreak : v)));
                const negG = g.map(v => -v);
                const step = solveLinearSystem(A, negG);
                const cand = theta.map((v, i) => clamp(v + step[i], lo[i], hi[i]));
                const { rVec: rCand } = await evalResidualVec(cand);
                const lossCand = computeLoss(rCand, cand);

                if (lossCand < lossCur - 1e-12) {
                    theta = cand;
                    rCur = rCand;
                    lossCur = lossCand;
                    lambda = Math.max(1e-7, lambda * 0.35);
                    lossHistory.push(round8(lossCur));
                    accepted = true;
                    break;
                }
                lambda = Math.min(1e8, lambda * 5.0);
            }
            if (!accepted) break;
        }

        // Compute Laplace posterior covariance, correlation matrix, and identifiability report
        const JOpt = await computeJacobian(theta, rCur);
        const JTOpt = transpose(JOpt);
        const dataFisher = matMul(JTOpt, JOpt);
        const m = rCur.length;
        const dataSqErr = rCur.reduce((a, x) => a + x * x, 0);
        const sigma2Hat = Math.max(1e-6, dataSqErr / Math.max(1, m - pCount));

        const fullFisher = Array.from({ length: pCount }, (_, i) =>
            Array.from({ length: pCount }, (__, j) => {
                const priorTerm = i === j ? 1 / (priorStd[i] * priorStd[i]) : 0;
                return dataFisher[i][j] / sigma2Hat + priorTerm;
            })
        );

        const cov = invertMatrix(fullFisher);
        const postStd = cov.map((row, i) => Math.sqrt(Math.max(1e-12, row[i])));
        const corr = Array.from({ length: pCount }, (_, i) =>
            Array.from({ length: pCount }, (__, j) => {
                if (i === j) return 1;
                return round6(clamp(cov[i][j] / Math.max(1e-12, postStd[i] * postStd[j]), -1, 1));
            })
        );

        // Identifiability analysis via Jacobi eigendecomposition on dataFisher
        const { eigenvalues } = symmetricEigen(dataFisher);
        const maxEv = Math.max(0, eigenvalues[0] ?? 0);
        const minEv = Math.max(0, eigenvalues[eigenvalues.length - 1] ?? 0);
        const conditionNumber = maxEv > 1e-12 ? round6(maxEv / Math.max(1e-12, minEv)) : Infinity;
        const rankThreshold = Math.max(1e-8, maxEv * 1e-8);
        const numericalRank = eigenvalues.filter(ev => ev > rankThreshold).length;

        const perParameter = {};
        for (let i = 0; i < pCount; i++) {
            const id = paramIds[i];
            const contraction = postStd[i] / priorStd[i];
            const diagInfo = dataFisher[i][i];
            let status = 'identifiable';
            if (diagInfo <= 1e-8 || contraction > 0.98) {
                status = 'unidentifiable';
            } else if (contraction > 0.7 || (Number.isFinite(conditionNumber) && conditionNumber > 1e4)) {
                status = 'weakly_identifiable';
            }
            perParameter[id] = {
                status,
                fisherDiagonal: round6(diagInfo),
                priorStd: round6(priorStd[i]),
                posteriorStd: round6(postStd[i]),
                stdContractionRatio: round6(contraction),
            };
        }

        const stronglyCorrelatedPairs = [];
        for (let i = 0; i < pCount; i++) {
            for (let j = i + 1; j < pCount; j++) {
                if (Math.abs(corr[i][j]) >= 0.85) {
                    stronglyCorrelatedPairs.push({
                        pair: [paramIds[i], paramIds[j]],
                        correlation: corr[i][j],
                    });
                }
            }
        }

        const meanObj = {};
        const stdObj = {};
        for (let i = 0; i < pCount; i++) {
            meanObj[paramIds[i]] = round8(theta[i]);
            stdObj[paramIds[i]] = round8(postStd[i]);
        }

        return {
            posterior: {
                mean: meanObj,
                std: stdObj,
                covariance: cov.map(row => row.map(round8)),
                correlationMatrix: corr,
                paramOrder: [...paramIds],
            },
            identifiability: {
                fullRank: numericalRank === pCount,
                numericalRank,
                parameterCount: pCount,
                eigenvalues: eigenvalues.map(round6),
                conditionNumber: Number.isFinite(conditionNumber) ? conditionNumber : null,
                stronglyCorrelatedPairs,
                perParameter,
            },
            initialLoss: round8(initialLoss),
            finalLoss: round8(lossCur),
            lossHistory,
            residualNoiseStdEstimate: round6(Math.sqrt(sigma2Hat)),
        };
    }

    async _executeCalibrationCore({
        runId,
        baseScene,
        baseParams,
        paramIds,
        obsResolved,
        optimizer,
        rolloutFn,
        independentValidation,
        fidelityProfile,
        seed,
        maxIterations,
        priorWeight,
        residualEvaluator,
        metadata,
    }) {
        const profile = typeof fidelityProfile === 'string'
            ? (this._fidelityProfiles[fidelityProfile] ?? { id: fidelityProfile })
            : deepClone(fidelityProfile ?? DEFAULT_FIDELITY_PROFILES.standard);

        const priorSnapshot = {
            mean: Object.fromEntries(paramIds.map(id => [id, baseParams[id].value])),
            std: Object.fromEntries(paramIds.map(id => [id, baseParams[id].priorStd])),
        };

        let optResult;
        if (optimizer) {
            const ctx = {
                scene: deepClone(baseScene),
                parameters: Object.fromEntries(paramIds.map(id => [id, deepClone(baseParams[id])])),
                paramIds: [...paramIds],
                observations: obsResolved.raw,
                rolloutFn,
                fidelityProfile: profile,
                seed,
                maxIterations,
                priorWeight,
            };
            if (typeof optimizer === 'function') {
                optResult = await optimizer(ctx);
            } else if (typeof optimizer.optimize === 'function') {
                optResult = await optimizer.optimize(ctx);
            } else if (typeof optimizer.calibrate === 'function') {
                optResult = await optimizer.calibrate(ctx);
            } else if (typeof optimizer.run === 'function') {
                optResult = await optimizer.run(ctx);
            } else {
                throw new TypeError('optimizer must be a function or expose optimize/calibrate/run');
            }
        } else {
            if (typeof rolloutFn !== 'function') {
                throw new TypeError('runCalibration requires either a custom optimizer or a rolloutFn');
            }
            optResult = await this._defaultOptimize({
                baseScene,
                baseParams,
                paramIds,
                observationsRaw: obsResolved.raw,
                rolloutFn,
                fidelityProfile: profile,
                seed,
                maxIterations,
                priorWeight,
                residualEvaluator,
            });
        }

        // Normalize optimizer result structure
        const posteriorMean = optResult.posterior?.mean ?? optResult.mean ?? {};
        const posteriorStd = optResult.posterior?.std ?? optResult.std ?? Object.fromEntries(paramIds.map(id => [id, baseParams[id].priorStd]));
        const pCount = paramIds.length;
        const posteriorCov = optResult.posterior?.covariance
            ?? Array.from({ length: pCount }, (_, i) =>
                Array.from({ length: pCount }, (__, j) => (i === j ? (posteriorStd[paramIds[i]] ?? 1) ** 2 : 0))
            );
        const corrMatrix = optResult.posterior?.correlationMatrix
            ?? Array.from({ length: pCount }, (_, i) =>
                Array.from({ length: pCount }, (__, j) => (i === j ? 1 : 0))
            );

        // Optional independent held-out validation with strict SHA-256 anti-leakage check
        let validationReport = null;
        if (independentValidation) {
            if (typeof independentValidation === 'function') {
                validationReport = await independentValidation({
                    posteriorMean,
                    posteriorStd,
                    trainingObservationDigest: obsResolved.sha256,
                    fidelityProfile: profile,
                });
            } else {
                const valObsResolved = this._resolveObservationInput(independentValidation.observations ?? independentValidation);
                if (valObsResolved.sha256 === obsResolved.sha256) {
                    const err = new Error('Independent validation refused: held-out observation SHA-256 matches training observation digest');
                    err.code = 'DATA_LEAKAGE_OBSERVATION_REUSE';
                    throw err;
                }
                const valRolloutFn = independentValidation.rolloutFn ?? rolloutFn;
                if (typeof valRolloutFn === 'function') {
                    const { scene: priorScene, values: priorVals } = this._buildIsolatedSceneWithParams(baseScene, baseParams, priorSnapshot.mean);
                    const { scene: postScene, values: postVals } = this._buildIsolatedSceneWithParams(baseScene, baseParams, posteriorMean);
                    const priorSim = await valRolloutFn({ scene: priorScene, params: priorSnapshot.mean, values: priorVals, fidelityProfile: profile, seed });
                    const postSim = await valRolloutFn({ scene: postScene, params: posteriorMean, values: postVals, fidelityProfile: profile, seed });
                    const priorCmp = defaultCompareRollouts(valObsResolved.raw, priorSim);
                    const postCmp = defaultCompareRollouts(valObsResolved.raw, postSim);
                    const improvement = priorCmp.summary.rmse > 1e-12
                        ? round6((priorCmp.summary.rmse - postCmp.summary.rmse) / priorCmp.summary.rmse)
                        : 0;
                    validationReport = {
                        heldOutObservationDigest: valObsResolved.sha256,
                        trainingObservationDigest: obsResolved.sha256,
                        leakageChecked: true,
                        priorRmse: priorCmp.summary.rmse,
                        posteriorRmse: postCmp.summary.rmse,
                        posteriorMae: postCmp.summary.mae,
                        posteriorR2: postCmp.summary.r2,
                        relativeRmseImprovement: improvement,
                        passed: postCmp.summary.rmse <= priorCmp.summary.rmse,
                    };
                }
            }
        }

        const deterministicPayload = {
            seed,
            fidelityProfile: profile,
            paramIds: [...paramIds],
            observationDigest: obsResolved.sha256,
            prior: priorSnapshot,
            posterior: {
                mean: posteriorMean,
                std: posteriorStd,
                covariance: posteriorCov,
                correlationMatrix: corrMatrix,
                paramOrder: [...paramIds],
            },
            identifiability: optResult.identifiability ?? null,
            initialLoss: optResult.initialLoss ?? null,
            finalLoss: optResult.finalLoss ?? null,
            lossHistory: optResult.lossHistory ?? [],
            independentValidation: validationReport,
        };
        const runDigest = sha256Hex(canonicalJson(deterministicPayload));

        return {
            runId,
            status: 'pending_review',
            ...deterministicPayload,
            metadata: deepClone(metadata ?? {}),
            runDigest,
        };
    }

    /**
     * Execute a calibration optimization run inside an isolated snapshot/clone.
     * Verifies authoritative scene hash is strictly unchanged and records posterior,
     * identifiability report, and independent validation metrics into the immutable runStream.
     */
    async runCalibration({
        optimizer = null,
        observations,
        rolloutFn = null,
        independentValidation = null,
        fidelityProfile = 'standard',
        seed = 42,
        paramIds = null,
        maxIterations = 40,
        priorWeight = 0.01,
        residualEvaluator = null,
        metadata = {},
    }) {
        const activeParamIds = Array.isArray(paramIds) && paramIds.length > 0
            ? [...paramIds]
            : [...this._selectedParamIds];
        if (activeParamIds.length === 0) {
            throw new Error('runCalibration requires at least one selected parameter');
        }
        for (const id of activeParamIds) {
            if (!(id in this._doc.parameters)) {
                throw new Error(`runCalibration: unknown parameter "${id}"`);
            }
        }

        const obsResolved = this._resolveObservationInput(observations);
        const authoritativeHashBefore = this.computeAuthoritativeHash();
        const beforeEngineSnap = this._engine
            ? (() => { try { return snapshotOf(this._engine); } catch { return capture(this._engine, 'engine'); } })()
            : null;

        // Snapshot pre-run base scene and parameters for isolation AND exact future replay
        const baseSceneSnapshot = deepClone(this._doc.scene);
        const baseParamsSnapshot = deepClone(this._doc.parameters);
        const runId = this._nextId('cal');

        const core = await this._executeCalibrationCore({
            runId,
            baseScene: baseSceneSnapshot,
            baseParams: baseParamsSnapshot,
            paramIds: activeParamIds,
            obsResolved,
            optimizer,
            rolloutFn,
            independentValidation,
            fidelityProfile,
            seed,
            maxIterations,
            priorWeight,
            residualEvaluator,
            metadata,
        });

        const authoritativeHashAfter = this.computeAuthoritativeHash();
        if (authoritativeHashAfter !== authoritativeHashBefore) {
            throw new Error('Isolation violation: authoritative scene state mutated during runCalibration');
        }
        if (this._engine && beforeEngineSnap) {
            const afterEngineSnap = (() => { try { return snapshotOf(this._engine); } catch { return capture(this._engine, 'engine'); } })();
            if (sha256Hex(canonicalJson(afterEngineSnap)) !== sha256Hex(canonicalJson(beforeEngineSnap))) {
                throw new Error('Isolation violation: live engine state mutated during runCalibration');
            }
        }

        const record = {
            ...core,
            bundleId: obsResolved.bundleId,
            authoritativeHashBefore,
            authoritativeHashAfter,
            authoritativeUnchanged: true,
            createdAt: this._clock(),
            approval: null,
        };

        this._calibrationRuns.set(runId, record);
        this._replayRecipes.set(runId, {
            baseSceneSnapshot,
            baseParamsSnapshot,
            paramIds: activeParamIds,
            obsResolved,
            optimizer,
            rolloutFn,
            independentValidation,
            fidelityProfile,
            seed,
            maxIterations,
            priorWeight,
            residualEvaluator,
            metadata: deepClone(metadata),
        });

        this._appendRunStream('calibration_run_completed', {
            runId,
            status: record.status,
            seed,
            fidelityProfile: record.fidelityProfile.id ?? fidelityProfile,
            paramIds: activeParamIds,
            observationDigest: obsResolved.sha256,
            posteriorMean: record.posterior.mean,
            posteriorStd: record.posterior.std,
            finalLoss: record.finalLoss,
            identifiabilityRank: record.identifiability?.numericalRank ?? null,
            independentValidation: record.independentValidation,
            authoritativeHashBefore,
            authoritativeHashAfter,
            runDigest: record.runDigest,
        });

        return deepClone(record);
    }

    // ========================================================================
    // 6. proposeMeasurements
    // ========================================================================

    /**
     * Generate ranked active Expected Information Gain (EIG) measurement proposals
     * for human/operator review.
     */
    async proposeMeasurements({
        planner = null,
        candidateExperiments = [],
        budget = 5,
        runId = null,
        rolloutFn = null,
        noiseStd = 0.02,
    } = {}) {
        const sourceRun = runId
            ? this._calibrationRuns.get(runId)
            : [...this._calibrationRuns.values()].at(-1) ?? null;

        const paramIds = sourceRun
            ? [...sourceRun.paramIds]
            : [...this._selectedParamIds];
        const pCount = paramIds.length;

        const currentMean = {};
        for (const id of paramIds) {
            currentMean[id] = sourceRun?.posterior?.mean?.[id] ?? this._doc.parameters[id]?.value ?? 0;
        }
        const currentCov = sourceRun?.posterior?.covariance
            ?? Array.from({ length: pCount }, (_, i) =>
                Array.from({ length: pCount }, (__, j) => {
                    if (i !== j) return 0;
                    const s = this._doc.parameters[paramIds[i]]?.priorStd ?? 1;
                    return s * s;
                })
            );

        let proposals;
        if (planner) {
            const ctx = {
                scene: deepClone(this._doc.scene),
                paramIds,
                posteriorMean: currentMean,
                posteriorCovariance: currentCov,
                candidateExperiments,
                budget,
                noiseStd,
            };
            if (typeof planner === 'function') {
                proposals = await planner(ctx);
            } else if (typeof planner.propose === 'function') {
                proposals = await planner.propose(ctx);
            } else if (typeof planner.plan === 'function') {
                proposals = await planner.plan(ctx);
            } else if (typeof planner.selectExperiments === 'function') {
                proposals = await planner.selectExperiments(ctx);
            } else if (typeof planner.proposeMeasurements === 'function') {
                proposals = await planner.proposeMeasurements(ctx);
            } else {
                throw new TypeError('planner must be a function or expose propose/plan/selectExperiments/proposeMeasurements');
            }
            if (proposals && !Array.isArray(proposals) && Array.isArray(proposals.proposals)) {
                proposals = proposals.proposals;
            }
        } else {
            const sqrtSigma = symmetricSqrt(currentCov);
            const scored = [];

            for (let idx = 0; idx < candidateExperiments.length; idx++) {
                const exp = candidateExperiments[idx];
                const expId = exp.id ?? `exp-${idx + 1}`;
                const cost = Math.max(1e-6, Number(exp.cost ?? 1.0));
                const obsNoise = Math.max(1e-6, Number(exp.noiseStd ?? noiseStd));
                const invSigma2 = 1 / (obsNoise * obsNoise);

                let J = null;
                if (Array.isArray(exp.jacobian) && exp.jacobian.length > 0) {
                    J = Array.isArray(exp.jacobian[0]) ? exp.jacobian : [exp.jacobian];
                } else {
                    const fn = exp.rolloutFn ?? rolloutFn;
                    if (typeof fn === 'function' && pCount > 0) {
                        const evalOutput = async paramMap => {
                            const { scene: isoScene, values } = this._buildIsolatedSceneWithParams(
                                this._doc.scene,
                                this._doc.parameters,
                                paramMap
                            );
                            const out = await fn({
                                scene: isoScene,
                                params: paramMap,
                                values,
                                experiment: exp,
                            });
                            const frames = normalizeFrames(out);
                            if (frames.length > 0) {
                                const vec = [];
                                for (const f of frames) {
                                    const mods = extractFrameModalities(f);
                                    for (const k of Object.keys(mods).sort()) {
                                        for (const x of mods[k]) vec.push(x);
                                    }
                                }
                                return vec;
                            }
                            return flattenNumericField(out);
                        };
                        const y0 = await evalOutput(currentMean);
                        const m = y0.length;
                        J = Array.from({ length: m }, () => new Array(pCount).fill(0));
                        for (let j = 0; j < pCount; j++) {
                            const id = paramIds[j];
                            const stdJ = Math.sqrt(Math.max(1e-8, currentCov[j]?.[j] ?? 0.01));
                            const eps = Math.max(1e-5, Math.abs(currentMean[id]) * 1e-4, stdJ * 1e-3);
                            const pPlus = { ...currentMean, [id]: currentMean[id] + eps };
                            const pMinus = { ...currentMean, [id]: currentMean[id] - eps };
                            const yPlus = await evalOutput(pPlus);
                            const yMinus = await evalOutput(pMinus);
                            for (let r = 0; r < m; r++) {
                                J[r][j] = ((yPlus[r] ?? 0) - (yMinus[r] ?? 0)) / (2 * eps);
                            }
                        }
                    }
                }

                let eigBits = 0;
                if (J && J.length > 0 && pCount > 0) {
                    const JT = transpose(J);
                    const JTJ = matMul(JT, J);
                    const scaled = JTJ.map(row => row.map(v => v * invSigma2));
                    const M = matMul(matMul(sqrtSigma, scaled), sqrtSigma);
                    eigBits = 0.5 * log2DetIdentityPlusSymmetric(M);
                } else if (Number.isFinite(exp.expectedInformationGain)) {
                    eigBits = Number(exp.expectedInformationGain);
                }

                const eigPerCost = eigBits / cost;
                scored.push({
                    experimentId: expId,
                    label: exp.label ?? expId,
                    experiment: deepClone(exp),
                    expectedInformationGainBits: round6(eigBits),
                    cost: round6(cost),
                    eigPerCost: round6(eigPerCost),
                    rationale: eigBits > 0.5
                        ? 'high_d_optimal_information_gain'
                        : (eigBits > 0.05 ? 'moderate_posterior_contraction' : 'low_sensitivity_experiment'),
                });
            }

            scored.sort((a, b) => b.eigPerCost - a.eigPerCost || b.expectedInformationGainBits - a.expectedInformationGainBits);
            proposals = [];
            let spent = 0;
            for (const s of scored) {
                if (spent + s.cost <= budget + 1e-9) {
                    proposals.push({ rank: proposals.length + 1, ...s });
                    spent += s.cost;
                }
            }
        }

        const proposalBatch = {
            proposalId: this._nextId('prop'),
            sourceRunId: sourceRun?.runId ?? null,
            budget,
            createdAt: this._clock(),
            proposals,
        };
        this._measurementProposals.push(proposalBatch);

        this._appendRunStream('measurements_proposed', {
            proposalId: proposalBatch.proposalId,
            sourceRunId: proposalBatch.sourceRunId,
            proposalCount: proposals.length,
            topExperimentId: proposals[0]?.experimentId ?? null,
            topEigBits: proposals[0]?.expectedInformationGainBits ?? 0,
        });

        return deepClone(proposalBatch);
    }

    // ========================================================================
    // 7. approveParameterUpdate (Explicit Human / Operator Approval Gate)
    // ========================================================================

    /**
     * Explicit human/operator approval gate! Before approval, parameter updates remain in
     * `pending_review` and do NOT mutate the authoritative scene or exported world.
     * Approval records cryptographic provenance, bumps revision, and sets provenance to `'inferred'`.
     */
    approveParameterUpdate({ runId, approvedBy, note = '', paramIds = null, reject = false }) {
        if (!runId || !this._calibrationRuns.has(runId)) {
            throw new Error(`approveParameterUpdate: unknown calibration runId "${runId}"`);
        }
        if (typeof approvedBy !== 'string' || !approvedBy.trim()) {
            throw new TypeError('approveParameterUpdate requires a non-empty approvedBy principal (e.g. "person:alice")');
        }
        const run = this._calibrationRuns.get(runId);
        if (run.status !== 'pending_review') {
            throw new Error(`approveParameterUpdate: run "${runId}" is already in status "${run.status}"`);
        }

        const approvedAt = this._clock();

        if (reject) {
            const rejection = {
                approvalId: this._nextId('rej'),
                runId,
                decision: 'rejected',
                approvedBy: approvedBy.trim(),
                approvedAt,
                note: String(note ?? ''),
                authoritativeHash: this.computeAuthoritativeHash(),
                revision: this._doc.revision,
            };
            run.status = 'rejected';
            run.approval = rejection;
            this._appendRunStream('parameter_update_rejected', rejection);
            return deepClone(rejection);
        }

        const toApprove = Array.isArray(paramIds) && paramIds.length > 0
            ? paramIds.filter(id => run.paramIds.includes(id))
            : [...run.paramIds];
        if (toApprove.length === 0) {
            throw new Error(`approveParameterUpdate: none of the requested paramIds belong to run "${runId}"`);
        }

        const beforeHash = this.computeAuthoritativeHash();
        const appliedChanges = {};

        for (const id of toApprove) {
            const p = this._doc.parameters[id];
            if (!p) continue;
            const prevValue = p.value;
            const newMean = run.posterior.mean[id];
            const newStd = run.posterior.std[id];

            p.value = newMean;
            p.posteriorMean = newMean;
            p.posteriorStd = newStd;
            p.provenance = 'inferred';
            p.approvalHistory.push({
                sourceRunId: runId,
                approvedBy: approvedBy.trim(),
                approvedAt,
                note: String(note ?? ''),
                previousValue: prevValue,
                approvedValue: newMean,
                posteriorStd: newStd,
                observationDigest: run.observationDigest,
            });

            if (p.targetPath) {
                setByPath(this._doc.scene, p.targetPath, newMean);
            }
            if (this._parameterRegistry && typeof this._parameterRegistry.update === 'function') {
                this._parameterRegistry.update(id, {
                    value: newMean,
                    posteriorMean: newMean,
                    posteriorStd: newStd,
                    provenance: 'inferred',
                });
            }

            appliedChanges[id] = {
                previousValue: prevValue,
                newValue: newMean,
                posteriorStd: newStd,
                provenance: 'inferred',
            };
        }

        this._doc.revision += 1;
        this._doc.provenance.updatedAt = approvedAt;
        this._refreshDocumentHashes();
        const afterHash = this._doc.provenance.documentHash;

        const certCore = {
            approvalId: this._nextId('apr'),
            decision: 'approved',
            sourceRunId: runId,
            runId,
            approvedBy: approvedBy.trim(),
            approvedAt,
            note: String(note ?? ''),
            paramIds: toApprove,
            beforeHash,
            afterHash,
            revision: this._doc.revision,
            observationDigest: run.observationDigest,
            appliedChanges,
        };
        const certificateDigest = sha256Hex(canonicalJson(certCore));
        const certificate = { ...certCore, certificateDigest };

        run.status = 'approved';
        run.approval = certificate;
        this._doc.provenance.history.push(deepClone(certificate));

        this._appendRunStream('parameter_update_approved', certificate);
        return deepClone(certificate);
    }

    // ========================================================================
    // 8. compareFidelityProfiles
    // ========================================================================

    /**
     * Run matched trajectories across fidelity tiers (e.g. rl_fast, standard, reference_audit)
     * reporting throughput, numerical divergence, and calibration stability.
     */
    async compareFidelityProfiles({
        profiles = ['rl_fast', 'standard', 'reference_audit'],
        rolloutFactory,
        observations = null,
        referenceProfile = null,
        parameters = null,
    }) {
        if (typeof rolloutFactory !== 'function') {
            throw new TypeError('compareFidelityProfiles requires a rolloutFactory(profile, ctx) function');
        }
        if (!Array.isArray(profiles) || profiles.length === 0) {
            throw new TypeError('compareFidelityProfiles requires a non-empty profiles array');
        }

        const hashBefore = this.computeAuthoritativeHash();
        const obsResolved = observations ? this._resolveObservationInput(observations) : null;

        const resolvedProfiles = profiles.map(p =>
            typeof p === 'string'
                ? deepClone(this._fidelityProfiles[p] ?? { id: p, tierRank: 1 })
                : deepClone(p)
        );

        const paramMap = parameters
            ? deepClone(parameters)
            : Object.fromEntries(Object.entries(this._doc.parameters).map(([id, p]) => [id, p.value]));

        const executed = [];
        for (const prof of resolvedProfiles) {
            const { scene: isoScene, values } = this._buildIsolatedSceneWithParams(
                this._doc.scene,
                this._doc.parameters,
                paramMap
            );
            const t0 = nowMs();
            const rollout = await rolloutFactory(prof, {
                scene: isoScene,
                params: paramMap,
                values,
                profile: prof,
            });
            const durationMs = Math.max(0.001, nowMs() - t0);
            const frames = normalizeFrames(rollout);
            const steps = Math.max(1, frames.length);
            const stepsPerSecond = (steps / durationMs) * 1000;

            executed.push({
                profile: prof,
                rollout,
                frames,
                durationMs: round6(durationMs),
                stepCount: frames.length,
                stepsPerSecond: round6(stepsPerSecond),
            });
        }

        // Select highest-fidelity reference profile
        let refEntry = referenceProfile
            ? executed.find(e => e.profile.id === referenceProfile)
            : null;
        if (!refEntry) {
            refEntry = executed.reduce((best, cur) => {
                const bestRank = best.profile.tierRank ?? (1 / Math.max(1e-6, best.profile.dt ?? 0.01));
                const curRank = cur.profile.tierRank ?? (1 / Math.max(1e-6, cur.profile.dt ?? 0.01));
                return curRank >= bestRank ? cur : best;
            }, executed[0]);
        }

        const reports = [];
        let maxRmseAcrossTiers = 0;

        for (const e of executed) {
            const vsRef = defaultCompareRollouts(refEntry.frames, e.frames);
            const vsObs = obsResolved ? defaultCompareRollouts(obsResolved.raw, e.frames) : null;
            if (vsRef.summary.rmse > maxRmseAcrossTiers) maxRmseAcrossTiers = vsRef.summary.rmse;

            const lastRef = refEntry.frames.at(-1);
            const lastCur = e.frames.at(-1);
            const finalDiff = (lastRef && lastCur)
                ? defaultCompareRollouts([lastRef], [lastCur]).summary.rmse
                : 0;

            reports.push({
                profileId: e.profile.id,
                profile: e.profile,
                isReference: e.profile.id === refEntry.profile.id,
                durationMs: e.durationMs,
                stepCount: e.stepCount,
                stepsPerSecond: e.stepsPerSecond,
                relativeSpeedup: round6(refEntry.durationMs / Math.max(0.001, e.durationMs)),
                numericalDivergence: {
                    rmseVsReference: vsRef.summary.rmse,
                    maxErrorVsReference: vsRef.summary.maxError,
                    finalStateErrorVsReference: round6(finalDiff),
                },
                ...(vsObs ? { observationFit: vsObs.summary } : {}),
            });
        }

        // Calibration stability across fidelity tiers
        const obsRmses = reports.filter(r => r.observationFit).map(r => r.observationFit.rmse);
        const obsFitSpread = obsRmses.length > 1
            ? round6(Math.max(...obsRmses) - Math.min(...obsRmses))
            : 0;
        const stabilityScore = round6(1 / (1 + maxRmseAcrossTiers + obsFitSpread));

        if (this.computeAuthoritativeHash() !== hashBefore) {
            throw new Error('Isolation violation: authoritative scene mutated during compareFidelityProfiles');
        }

        const result = {
            referenceProfileId: refEntry.profile.id,
            profiles: reports,
            stabilityReport: {
                maxDivergenceRmse: round6(maxRmseAcrossTiers),
                observationFitSpread: obsFitSpread,
                calibrationStabilityScore: stabilityScore,
            },
        };
        result.comparisonDigest = sha256Hex(canonicalJson({
            referenceProfileId: result.referenceProfileId,
            divergences: reports.map(r => [r.profileId, r.numericalDivergence]),
            stabilityReport: result.stabilityReport,
        }));

        this._appendRunStream('fidelity_profiles_compared', {
            referenceProfileId: result.referenceProfileId,
            profileIds: reports.map(r => r.profileId),
            stabilityReport: result.stabilityReport,
            comparisonDigest: result.comparisonDigest,
        });

        return result;
    }

    // ========================================================================
    // 9. replayCalibrationRun
    // ========================================================================

    /**
     * Deterministically replay a recorded calibration run from its saved seed, config,
     * pre-run snapshot, and immutable observation SHA-256 fingerprint, asserting exact reproducibility.
     */
    async replayCalibrationRun(runId, { optimizer = null, rolloutFn = null } = {}) {
        const original = this._calibrationRuns.get(runId);
        const recipe = this._replayRecipes.get(runId);
        if (!original || !recipe) {
            throw new Error(`replayCalibrationRun: unknown calibration runId "${runId}"`);
        }

        // Verify immutable observation fingerprint integrity before replay
        const currentObsDigest = sha256Hex(canonicalJson(recipe.obsResolved.raw));
        if (currentObsDigest !== original.observationDigest) {
            throw new Error(`replayCalibrationRun: observation digest mismatch for run "${runId}"`);
        }

        const replayed = await this._executeCalibrationCore({
            runId: `${runId}-replay`,
            baseScene: deepClone(recipe.baseSceneSnapshot),
            baseParams: deepClone(recipe.baseParamsSnapshot),
            paramIds: [...recipe.paramIds],
            obsResolved: recipe.obsResolved,
            optimizer: optimizer ?? recipe.optimizer,
            rolloutFn: rolloutFn ?? recipe.rolloutFn,
            independentValidation: recipe.independentValidation,
            fidelityProfile: recipe.fidelityProfile,
            seed: recipe.seed,
            maxIterations: recipe.maxIterations,
            priorWeight: recipe.priorWeight,
            residualEvaluator: recipe.residualEvaluator,
            metadata: recipe.metadata,
        });

        let maxParameterDiff = 0;
        let maxStdDiff = 0;
        for (const id of original.paramIds) {
            const pDiff = Math.abs((original.posterior.mean[id] ?? 0) - (replayed.posterior.mean[id] ?? 0));
            const sDiff = Math.abs((original.posterior.std[id] ?? 0) - (replayed.posterior.std[id] ?? 0));
            if (pDiff > maxParameterDiff) maxParameterDiff = pDiff;
            if (sDiff > maxStdDiff) maxStdDiff = sDiff;
        }
        const lossDiff = Math.abs((original.finalLoss ?? 0) - (replayed.finalLoss ?? 0));
        const digestMatch = original.runDigest === replayed.runDigest;
        const reproducible = digestMatch && maxParameterDiff <= 1e-9 && maxStdDiff <= 1e-9 && lossDiff <= 1e-9;

        const replayReport = {
            runId,
            seed: original.seed,
            observationDigest: original.observationDigest,
            reproducible,
            digestMatch,
            maxParameterDiff: round8(maxParameterDiff),
            maxStdDiff: round8(maxStdDiff),
            lossDiff: round8(lossDiff),
            originalDigest: original.runDigest,
            replayedDigest: replayed.runDigest,
            replayedRun: replayed,
        };

        this._appendRunStream('calibration_run_replayed', {
            runId,
            reproducible,
            digestMatch,
            maxParameterDiff: replayReport.maxParameterDiff,
            maxStdDiff: replayReport.maxStdDiff,
            originalDigest: original.runDigest,
            replayedDigest: replayed.runDigest,
        });

        return replayReport;
    }

    // ========================================================================
    // 10. exportCalibratedWorld
    // ========================================================================

    /**
     * Export a self-contained, executable, versioned CommandAGI calibrated scene document
     * containing ONLY explicitly approved parameter updates, full calibration provenance,
     * uncertainty bounds (95% CI), and independent validation certificates.
     */
    exportCalibratedWorld({ includeRunStream = true, includeObservationsSummary = true } = {}) {
        const approvedRuns = [...this._calibrationRuns.values()].filter(r => r.status === 'approved');
        const pendingRunIds = [...this._calibrationRuns.values()]
            .filter(r => r.status === 'pending_review')
            .map(r => r.runId);

        const exportedParams = {};
        const executableValues = {};

        for (const [id, p] of Object.entries(this._doc.parameters)) {
            const activeStd = p.posteriorStd ?? p.priorStd;
            const ci95 = [
                round6(clamp(p.value - 1.96 * activeStd, p.bounds[0], p.bounds[1])),
                round6(clamp(p.value + 1.96 * activeStd, p.bounds[0], p.bounds[1])),
            ];
            exportedParams[id] = {
                id: p.id,
                value: p.value,
                unit: p.unit,
                provenance: p.provenance,
                prior: { mean: p.priorMean, std: p.priorStd },
                posterior: p.posteriorMean !== null
                    ? { mean: p.posteriorMean, std: p.posteriorStd }
                    : null,
                uncertaintyBounds: {
                    std: round6(activeStd),
                    ci95,
                    hardBounds: [...p.bounds],
                },
                targetPath: p.targetPath,
                approvalHistory: deepClone(p.approvalHistory),
            };
            executableValues[id] = p.value;
        }

        const validationCertificates = approvedRuns
            .filter(r => r.independentValidation)
            .map(r => ({
                sourceRunId: r.runId,
                observationDigest: r.observationDigest,
                approvalDigest: r.approval?.certificateDigest ?? null,
                metrics: deepClone(r.independentValidation),
            }));

        const independentValidationCertificate = {
            verified: validationCertificates.length > 0 && validationCertificates.every(v => v.metrics?.passed !== false),
            validatedApprovedRunCount: validationCertificates.length,
            certificates: validationCertificates,
            certificateDigest: sha256Hex(canonicalJson(validationCertificates)),
        };

        const docCore = {
            schemaVersion: 'commandagi.calibrated-world.v1',
            sceneId: this._doc.sceneId,
            revision: this._doc.revision,
            exportedAt: this._clock(),
            scene: deepClone(this._doc.scene),
            parameters: exportedParams,
            calibrationProvenance: {
                authoritativeHash: this.computeAuthoritativeHash(),
                sceneHash: this._doc.provenance.sceneHash,
                approvals: deepClone(this._doc.provenance.history),
                approvedRunIds: approvedRuns.map(r => r.runId),
                excludedPendingRunIds: pendingRunIds,
            },
            independentValidationCertificate,
            ...(includeObservationsSummary
                ? {
                    observationsSummary: [...this._observationBundles.values()].map(b => ({
                        bundleId: b.bundleId,
                        format: b.format,
                        sha256: b.sha256,
                        recordCount: b.recordCount,
                        importedAt: b.importedAt,
                    })),
                }
                : {}),
            ...(includeRunStream ? { runStream: this.getRunStream() } : {}),
            executable: {
                driver: 'sim',
                sceneId: this._doc.sceneId,
                revision: this._doc.revision,
                values: executableValues,
                sceneHash: this._doc.provenance.sceneHash,
            },
        };

        const exportDigest = sha256Hex(canonicalJson(docCore));
        docCore.executable.exportDigest = exportDigest;
        docCore.exportDigest = exportDigest;

        this._appendRunStream('calibrated_world_exported', {
            sceneId: this._doc.sceneId,
            revision: this._doc.revision,
            exportDigest,
            approvedRunCount: approvedRuns.length,
            excludedPendingRunCount: pendingRunIds.length,
        });

        return docCore;
    }

    // ========================================================================
    // JSON-RPC 2.0 Dispatcher
    // ========================================================================

    /**
     * JSON-RPC 2.0 request handler exposing all workbench workflow methods.
     */
    async handleRpc(request) {
        const id = request?.id ?? null;
        const method = request?.method;
        const params = request?.params ?? {};

        const dispatch = {
            importObservations: p => this.importObservations(p.bundle, p),
            annotateObservations: p => this.annotateObservations(p.bundleId, p.annotation),
            inspectScene: () => this.inspectScene(),
            selectParameters: p => this.selectParameters(p.paramIds ?? p),
            compareRollouts: p => this.compareRollouts(p),
            runCalibration: p => this.runCalibration(p),
            proposeMeasurements: p => this.proposeMeasurements(p),
            approveParameterUpdate: p => this.approveParameterUpdate(p),
            compareFidelityProfiles: p => this.compareFidelityProfiles(p),
            replayCalibrationRun: p => this.replayCalibrationRun(p.runId, p),
            exportCalibratedWorld: p => this.exportCalibratedWorld(p),
            getRunStream: () => this.getRunStream(),
            getSnapshot: () => this.getSnapshot(),
        };

        if (!method || !(method in dispatch)) {
            return {
                jsonrpc: '2.0',
                id,
                error: { code: -32601, message: `Method not found: ${String(method)}` },
            };
        }

        try {
            const result = await dispatch[method](params);
            return { jsonrpc: '2.0', id, result };
        } catch (err) {
            return {
                jsonrpc: '2.0',
                id,
                error: {
                    code: err?.code ?? -32000,
                    message: err?.message ?? String(err),
                },
            };
        }
    }
}

export function createInverseWorkbenchSession(options = {}) {
    return new InverseWorkbenchSession(options);
}

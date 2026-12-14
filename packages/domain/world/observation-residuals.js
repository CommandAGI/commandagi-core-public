/**
 * Multimodal Observation Store, Time-Series Alignment, Normalized Residuals &
 * Composite Inverse-Physics Objective for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies,
 * deterministic, strict SI units, Node >=22 & browser compatible (uses ./sha256.js).
 *
 * Exports:
 *   - MODALITIES                  : Frozen enum of 17 physical/digital sensing modalities
 *   - LOSS_KINDS                  : Frozen enum ('l2', 'huber', 'cauchy', 'tukey')
 *   - applyRobustLoss             : Returns { loss: rho(r), weight: psi(r)/r, derivative: psi(r) }
 *   - canonicalJson / sha256Hex   : Deterministic canonical SHA-256 content fingerprinting
 *   - ObservationStore            : Immutable raw observation repository (deep-frozen + SHA-256)
 *   - AnnotationLayer             : Strictly separated derived/annotated observation layer
 *   - alignTimeSeries             : Asynchronous resampling, clock offset/drift, occlusion & gap handling
 *   - fftRadix2 / computePowerSpectrum : Pure-JS radix-2 Cooley-Tukey FFT & dB spectrum helper
 *   - se3PoseResidual             : Exact SO(3) geodesic rotation + Euclidean translation residual
 *   - trajectoryResidual          : Aligned SE(3) or vector trajectory residual
 *   - reprojectionDepthResidual   : Pinhole camera pixel reprojection + depth residual with masking
 *   - silhouetteGeometryResidual  : Mask IoU + symmetric Chamfer distance residual
 *   - jointTrackingResidual       : Joint position (q), velocity (qd), and motor current (i) residual
 *   - contactEventResidual        : Bipartite matched contact time, position, impulse & count residual
 *   - spectralAcousticResidual    : Radix-2 FFT log-magnitude + peak frequency + exponential decay residual
 *   - discreteEventOrderResidual  : Levenshtein sequence edit distance + matched event timestamp residual
 *   - MultimodalObjective         : Dimensionally normalized composite objective + Gauss-Newton residual vector
 */

import { sha256Parts } from './sha256.js';

const TEXT_ENCODER = new TextEncoder();

// ---------------------------------------------------------------------------
// 1. Frozen Taxonomies & Helpers
// ---------------------------------------------------------------------------

export const MODALITIES = Object.freeze({
    RGB: 'rgb',
    DEPTH: 'depth',
    CAMERA_POSE: 'camera_pose',
    KEYPOINTS: 'keypoints',
    OBJECT_POSE: 'object_pose',
    SEGMENTATION: 'segmentation',
    JOINT_STATE: 'joint_state',
    MOTOR_CURRENT: 'motor_current',
    FORCE_TORQUE: 'force_torque',
    TACTILE: 'tactile',
    IMU: 'imu',
    CONTACT_EVENT: 'contact_event',
    AUDIO: 'audio',
    VIBRATION: 'vibration',
    THERMAL: 'thermal',
    ELECTRICAL: 'electrical',
    DIGITAL_EVENT: 'digital_event',
});

export const LOSS_KINDS = Object.freeze({
    L2: 'l2',
    HUBER: 'huber',
    CAUCHY: 'cauchy',
    TUKEY: 'tukey',
});

const MODALITY_SET = new Set(Object.values(MODALITIES));
const LOSS_KIND_SET = new Set(Object.values(LOSS_KINDS));

function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function assertPositive(v, name) {
    if (!isFiniteNum(v) || v <= 0) {
        throw new Error(`${name} must be a positive finite number (got ${v})`);
    }
    return v;
}

/**
 * Deterministic canonical JSON representation (sorted keys, typed arrays normalized to arrays).
 */
export function canonicalJson(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return JSON.stringify(String(value));
        return Object.is(value, -0) ? '0' : String(value);
    }
    if (typeof value === 'boolean' || typeof value === 'string') {
        return JSON.stringify(value);
    }
    if (ArrayBuffer.isView(value)) {
        const arr = Array.from(value);
        return `[${arr.map(canonicalJson).join(',')}]`;
    }
    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(',')}]`;
    }
    if (typeof value === 'object') {
        const keys = Object.keys(value).sort();
        const parts = [];
        for (const k of keys) {
            if (value[k] === undefined) continue;
            parts.push(`${JSON.stringify(k)}:${canonicalJson(value[k])}`);
        }
        return `{${parts.join(',')}}`;
    }
    return JSON.stringify(String(value));
}

/**
 * Compute pure-JS FIPS 180-4 SHA-256 hex digest of any structured value.
 */
export function sha256Hex(value) {
    const str = typeof value === 'string' ? value : canonicalJson(value);
    return sha256Parts().update(TEXT_ENCODER.encode(str)).hex();
}

/**
 * Deeply clone and freeze plain objects/arrays/TypedArrays so raw observations are immutable.
 */
function cloneAndFreeze(value) {
    if (value === null || typeof value !== 'object') return value;
    if (ArrayBuffer.isView(value)) {
        // TypedArray elements cannot be Object.freeze'd in JS; copy into a frozen plain array for raw immutability
        // or copy buffer. To guarantee strict immutability (mutations throw in strict mode), store frozen copy.
        const copy = Array.from(value);
        return Object.freeze(copy);
    }
    if (Array.isArray(value)) {
        const out = value.map(cloneAndFreeze);
        return Object.freeze(out);
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        out[k] = cloneAndFreeze(v);
    }
    return Object.freeze(out);
}

// ---------------------------------------------------------------------------
// 2. Robust M-Estimator Loss Functions
// ---------------------------------------------------------------------------

/**
 * Evaluate robust loss rho(r), IRLS weight w(r) = psi(r) / r, and derivative psi(r).
 * Normalized so near r = 0 all losses satisfy rho(r) ~ 0.5 * r^2 and weight(0) = 1.
 *
 * @param {number} r - Dimensionless normalized residual
 * @param {'l2'|'huber'|'cauchy'|'tukey'} [kind='l2']
 * @param {number} [delta=1.0] - Robust scale threshold (> 0)
 * @returns {{ loss: number, weight: number, derivative: number }}
 */
export function applyRobustLoss(r, kind = LOSS_KINDS.L2, delta = 1.0) {
    if (!LOSS_KIND_SET.has(kind)) {
        throw new Error(`Unknown loss kind "${kind}". Expected one of ${[...LOSS_KIND_SET].join(', ')}`);
    }
    if (!isFiniteNum(r)) {
        throw new Error(`applyRobustLoss expects a finite residual (got ${r})`);
    }
    assertPositive(delta, 'delta');

    const absR = Math.abs(r);

    if (kind === LOSS_KINDS.L2) {
        return { loss: 0.5 * r * r, weight: 1.0, derivative: r };
    }

    if (kind === LOSS_KINDS.HUBER) {
        if (absR <= delta) {
            return { loss: 0.5 * r * r, weight: 1.0, derivative: r };
        }
        const sign = r >= 0 ? 1 : -1;
        return {
            loss: delta * (absR - 0.5 * delta),
            weight: delta / absR,
            derivative: sign * delta,
        };
    }

    if (kind === LOSS_KINDS.CAUCHY) {
        const u = r / delta;
        const denom = 1.0 + u * u;
        const weight = 1.0 / denom;
        return {
            loss: 0.5 * delta * delta * Math.log(denom),
            weight,
            derivative: r * weight,
        };
    }

    // LOSS_KINDS.TUKEY (Tukey biweight)
    if (absR <= delta) {
        const u = r / delta;
        const t = 1.0 - u * u;
        const weight = t * t;
        return {
            loss: (delta * delta / 6.0) * (1.0 - t * t * t),
            weight,
            derivative: r * weight,
        };
    }
    return {
        loss: (delta * delta) / 6.0,
        weight: 0.0,
        derivative: 0.0,
    };
}

// ---------------------------------------------------------------------------
// 3. Immutable ObservationStore & Separate AnnotationLayer
// ---------------------------------------------------------------------------

/**
 * Strictly separated derived annotation layer (never overwrites or mutates raw observations).
 */
export class AnnotationLayer {
    constructor({
        id,
        streamId,
        modality,
        modelVersion,
        source,
        confidence,
        provenance,
        annotations = [],
        metadata = {},
    }) {
        if (typeof id !== 'string' || !id.trim()) {
            throw new Error('AnnotationLayer requires a non-empty id');
        }
        if (typeof streamId !== 'string' || !streamId.trim()) {
            throw new Error(`AnnotationLayer ${id}: streamId is required`);
        }
        if (!MODALITY_SET.has(modality)) {
            throw new Error(`AnnotationLayer ${id}: invalid modality "${modality}"`);
        }
        if (typeof modelVersion !== 'string' || !modelVersion.trim()) {
            throw new Error(`AnnotationLayer ${id}: modelVersion is required`);
        }
        if (typeof source !== 'string' || !source.trim()) {
            throw new Error(`AnnotationLayer ${id}: source is required`);
        }
        if (!isFiniteNum(confidence) || confidence < 0 || confidence > 1) {
            throw new Error(`AnnotationLayer ${id}: confidence must be in [0, 1]`);
        }
        if (typeof provenance !== 'string' || !provenance.trim()) {
            throw new Error(`AnnotationLayer ${id}: provenance is required`);
        }
        if (!Array.isArray(annotations)) {
            throw new Error(`AnnotationLayer ${id}: annotations must be an array`);
        }

        const frozenAnnotations = cloneAndFreeze(annotations);
        const frozenMeta = cloneAndFreeze(metadata);
        const fingerprint = sha256Hex({
            id,
            streamId,
            modality,
            modelVersion,
            source,
            confidence,
            provenance,
            annotations: frozenAnnotations,
            metadata: frozenMeta,
        });

        this.id = id;
        this.streamId = streamId;
        this.modality = modality;
        this.modelVersion = modelVersion;
        this.source = source;
        this.confidence = confidence;
        this.provenance = provenance;
        this.annotations = frozenAnnotations;
        this.metadata = frozenMeta;
        this.fingerprint = fingerprint;
        Object.freeze(this);
    }
}

/**
 * Immutable repository of raw physical observations with SHA-256 content fingerprinting
 * and strictly isolated annotation layers.
 */
export class ObservationStore {
    constructor(streams = []) {
        this._streams = new Map();
        this._annotations = new Map();
        for (const s of streams) {
            this.addStream(s);
        }
    }

    /**
     * Ingest and permanently freeze a raw observation stream.
     */
    addStream({
        id,
        modality,
        nominalSampleRateHz = null,
        sigma,
        samples = [],
        metadata = {},
    }) {
        if (typeof id !== 'string' || !id.trim()) {
            throw new Error('ObservationStore.addStream requires a non-empty stream id');
        }
        if (this._streams.has(id)) {
            throw new Error(`ObservationStore: stream "${id}" already exists (raw streams are immutable)`);
        }
        if (!MODALITY_SET.has(modality)) {
            throw new Error(`ObservationStore(${id}): invalid modality "${modality}"`);
        }
        if (nominalSampleRateHz !== null && (!isFiniteNum(nominalSampleRateHz) || nominalSampleRateHz <= 0)) {
            throw new Error(`ObservationStore(${id}): nominalSampleRateHz must be positive or null`);
        }
        if (sigma === undefined || sigma === null) {
            throw new Error(`ObservationStore(${id}): uncertainty sigma is required`);
        }
        if (typeof sigma === 'number') {
            assertPositive(sigma, `ObservationStore(${id}).sigma`);
        } else if (typeof sigma === 'object') {
            for (const [k, v] of Object.entries(sigma)) {
                assertPositive(v, `ObservationStore(${id}).sigma.${k}`);
            }
        } else {
            throw new Error(`ObservationStore(${id}): sigma must be a positive number or map of positive numbers`);
        }
        if (!Array.isArray(samples)) {
            throw new Error(`ObservationStore(${id}): samples must be an array`);
        }

        // Validate monotonic/finite timestamps on raw samples
        const normalizedSamples = samples.map((s, idx) => {
            if (!s || typeof s !== 'object' || !isFiniteNum(s.t)) {
                throw new Error(`ObservationStore(${id}): sample[${idx}] requires finite numeric timestamp t`);
            }
            const conf = s.confidence !== undefined ? Number(s.confidence) : 1.0;
            if (!isFiniteNum(conf) || conf < 0 || conf > 1) {
                throw new Error(`ObservationStore(${id}): sample[${idx}].confidence must be in [0, 1]`);
            }
            return {
                t: s.t,
                value: s.value,
                confidence: conf,
                occluded: Boolean(s.occluded),
                ...(s.mask !== undefined ? { mask: s.mask } : {}),
            };
        });

        const frozenSamples = cloneAndFreeze(normalizedSamples);
        const frozenSigma = cloneAndFreeze(sigma);
        const frozenMeta = cloneAndFreeze(metadata);
        const fingerprint = sha256Hex({
            id,
            modality,
            nominalSampleRateHz,
            sigma: frozenSigma,
            samples: frozenSamples,
            metadata: frozenMeta,
        });

        const stream = Object.freeze({
            id,
            modality,
            nominalSampleRateHz,
            sigma: frozenSigma,
            samples: frozenSamples,
            metadata: frozenMeta,
            fingerprint,
            immutable: true,
        });

        this._streams.set(id, stream);
        return stream;
    }

    getStream(id) {
        const s = this._streams.get(id);
        if (!s) throw new Error(`ObservationStore: unknown stream "${id}"`);
        return s;
    }

    hasStream(id) {
        return this._streams.has(id);
    }

    streamIds() {
        return [...this._streams.keys()];
    }

    /**
     * Attach a separate AnnotationLayer referencing an existing raw stream.
     * Never modifies the underlying raw stream.
     */
    addAnnotationLayer(layerOrConfig) {
        const layer = layerOrConfig instanceof AnnotationLayer
            ? layerOrConfig
            : new AnnotationLayer(layerOrConfig);
        if (!this._streams.has(layer.streamId)) {
            throw new Error(`ObservationStore: cannot attach AnnotationLayer "${layer.id}" to unknown stream "${layer.streamId}"`);
        }
        if (this._annotations.has(layer.id)) {
            throw new Error(`ObservationStore: AnnotationLayer "${layer.id}" already exists`);
        }
        this._annotations.set(layer.id, layer);
        return layer;
    }

    getAnnotationLayer(id) {
        const layer = this._annotations.get(id);
        if (!layer) throw new Error(`ObservationStore: unknown AnnotationLayer "${id}"`);
        return layer;
    }

    getAnnotationLayersForStream(streamId) {
        const out = [];
        for (const layer of this._annotations.values()) {
            if (layer.streamId === streamId) out.push(layer);
        }
        return out;
    }

    /**
     * SHA-256 content fingerprint of all raw observation streams (strictly independent of annotations).
     */
    contentFingerprint() {
        const entries = [...this._streams.keys()]
            .sort()
            .map(id => [id, this._streams.get(id).fingerprint]);
        return sha256Hex({ kind: 'observation_store_raw', streams: entries });
    }
}

// ---------------------------------------------------------------------------
// 4. Quaternion Math & Asynchronous Time-Series Alignment
// ---------------------------------------------------------------------------

function normalizeQuat(q) {
    const n = Math.hypot(q[0], q[1], q[2], q[3]);
    if (n < 1e-12) return [0, 0, 0, 1];
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

function slerpQuat(q0Raw, q1Raw, alpha) {
    const q0 = normalizeQuat(q0Raw);
    let q1 = normalizeQuat(q1Raw);
    let dot = q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3];
    if (dot < 0) {
        dot = -dot;
        q1 = [-q1[0], -q1[1], -q1[2], -q1[3]];
    }
    if (dot > 0.999999) {
        return normalizeQuat([
            q0[0] + alpha * (q1[0] - q0[0]),
            q0[1] + alpha * (q1[1] - q0[1]),
            q0[2] + alpha * (q1[2] - q0[2]),
            q0[3] + alpha * (q1[3] - q0[3]),
        ]);
    }
    const theta0 = Math.acos(Math.min(1, dot));
    const sinTheta0 = Math.sin(theta0);
    const s0 = Math.sin((1 - alpha) * theta0) / sinTheta0;
    const s1 = Math.sin(alpha * theta0) / sinTheta0;
    return normalizeQuat([
        s0 * q0[0] + s1 * q1[0],
        s0 * q0[1] + s1 * q1[1],
        s0 * q0[2] + s1 * q1[2],
        s0 * q0[3] + s1 * q1[3],
    ]);
}

function lerpValue(a, b, alpha) {
    if (isFiniteNum(a) && isFiniteNum(b)) {
        return a + alpha * (b - a);
    }
    if ((Array.isArray(a) || ArrayBuffer.isView(a)) && (Array.isArray(b) || ArrayBuffer.isView(b))) {
        const len = Math.min(a.length, b.length);
        const out = new Array(len);
        for (let i = 0; i < len; i++) {
            out[i] = lerpValue(a[i], b[i], alpha);
        }
        return out;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        const out = {};
        for (const k of Object.keys(a)) {
            if (!(k in b)) continue;
            if ((k === 'q' || k === 'quat' || k === 'rot') && Array.isArray(a[k]) && a[k].length === 4 && Array.isArray(b[k]) && b[k].length === 4) {
                out[k] = slerpQuat(a[k], b[k], alpha);
            } else {
                out[k] = lerpValue(a[k], b[k], alpha);
            }
        }
        return out;
    }
    return alpha < 0.5 ? a : b;
}

/**
 * Align asynchronous simulation and observation time series with clock offset & drift,
 * linear/SLERP interpolation, missing sample / maxGap filtering, and occlusion/confidence masks.
 *
 * Time transform: t_sim = (1 + clockDrift) * t_obs + clockOffset
 *
 * @param {Array<object>} simSeries - Array of samples with numeric `.t` and `.value` (or payload fields)
 * @param {Array<object>} obsSeries - Array of samples with numeric `.t`, optional `.occluded`, `.confidence`, `.mask`
 * @param {object} [options]
 * @returns {{ pairs: Array<object>, droppedCount: number, stats: object }}
 */
export function alignTimeSeries(
    simSeries,
    obsSeries,
    { clockOffset = 0, clockDrift = 0, maxGap = Infinity, minConfidence = 0 } = {}
) {
    if (!Array.isArray(simSeries) || !Array.isArray(obsSeries)) {
        throw new Error('alignTimeSeries expects simSeries and obsSeries arrays');
    }
    if (!isFiniteNum(clockOffset) || !isFiniteNum(clockDrift) || clockDrift <= -1) {
        throw new Error('alignTimeSeries requires finite clockOffset and clockDrift > -1');
    }

    const sim = simSeries
        .filter(s => s && isFiniteNum(s.t) && !s.missing)
        .slice()
        .sort((a, b) => a.t - b.t);

    const obs = obsSeries
        .filter(s => s && isFiniteNum(s.t))
        .slice()
        .sort((a, b) => a.t - b.t);

    const stats = {
        totalObs: obs.length,
        alignedCount: 0,
        occludedCount: 0,
        lowConfidenceCount: 0,
        missingCount: 0,
        outOfRangeCount: 0,
        gapExceededCount: 0,
    };

    if (sim.length === 0 || obs.length === 0) {
        return { pairs: [], droppedCount: obs.length, stats };
    }

    const extractPayload = sample => {
        if ('value' in sample) return sample.value;
        const { t: _t, confidence: _c, occluded: _o, mask: _m, missing: _ms, ...rest } = sample;
        return rest;
    };

    const pairs = [];
    let j = 0;

    for (let i = 0; i < obs.length; i++) {
        const o = obs[i];
        if (o.missing || (o.value === undefined && Object.keys(o).length <= 1)) {
            stats.missingCount++;
            continue;
        }
        if (o.occluded) {
            stats.occludedCount++;
            continue;
        }
        const confidence = o.confidence !== undefined ? Number(o.confidence) : 1.0;
        if (!isFiniteNum(confidence) || confidence < minConfidence) {
            stats.lowConfidenceCount++;
            continue;
        }

        const tSim = (1.0 + clockDrift) * o.t + clockOffset;

        // Check bounds with tiny floating-point tolerance
        const eps = 1e-12;
        if (tSim < sim[0].t - eps || tSim > sim[sim.length - 1].t + eps) {
            stats.outOfRangeCount++;
            continue;
        }

        // Advance bracketing index j so sim[j].t <= tSim <= sim[j + 1].t
        while (j + 1 < sim.length - 1 && sim[j + 1].t < tSim) {
            j++;
        }

        let simVal;
        if (sim.length === 1 || Math.abs(tSim - sim[j].t) <= eps) {
            simVal = extractPayload(sim[j]);
        } else if (j + 1 < sim.length && Math.abs(tSim - sim[j + 1].t) <= eps) {
            simVal = extractPayload(sim[j + 1]);
        } else {
            const s0 = sim[j];
            const s1 = sim[Math.min(j + 1, sim.length - 1)];
            const dt = s1.t - s0.t;
            if (dt > maxGap) {
                stats.gapExceededCount++;
                continue;
            }
            const alpha = dt > 0 ? (tSim - s0.t) / dt : 0;
            simVal = lerpValue(extractPayload(s0), extractPayload(s1), Math.max(0, Math.min(1, alpha)));
        }

        pairs.push({
            tObs: o.t,
            tSim,
            sim: simVal,
            obs: extractPayload(o),
            confidence,
            ...(o.mask !== undefined ? { mask: o.mask } : {}),
        });
        stats.alignedCount++;
    }

    return {
        pairs,
        droppedCount: obs.length - pairs.length,
        stats,
    };
}

// ---------------------------------------------------------------------------
// 5. Modality-Specific Normalized Residuals
// ---------------------------------------------------------------------------

function resolveSigma3(sigma, name) {
    if (Array.isArray(sigma)) {
        if (sigma.length !== 3) throw new Error(`${name} array must have length 3`);
        return sigma.map((v, i) => assertPositive(v, `${name}[${i}]`));
    }
    const s = assertPositive(sigma, name);
    return [s, s, s];
}

/**
 * Exact SE(3) pose residual with Euclidean translation error and exact SO(3) geodesic rotation angle:
 *   theta = 2 * arccos(min(1, |q_sim . q_obs|))
 */
export function se3PoseResidual(
    pSim,
    qSim,
    pObs,
    qObs,
    { sigmaPos = 0.01, sigmaRot = 0.05, lossKind = LOSS_KINDS.L2, delta = 1.0 } = {}
) {
    const sp = resolveSigma3(sigmaPos, 'sigmaPos');
    const sr = assertPositive(sigmaRot, 'sigmaRot');

    const dx = pSim[0] - pObs[0];
    const dy = pSim[1] - pObs[1];
    const dz = pSim[2] - pObs[2];
    const posErr = Math.hypot(dx, dy, dz);

    const q1 = normalizeQuat(qSim);
    const q2 = normalizeQuat(qObs);
    const absDot = Math.min(1.0, Math.abs(q1[0] * q2[0] + q1[1] * q2[1] + q1[2] * q2[2] + q1[3] * q2[3]));
    const geodesicRad = 2.0 * Math.acos(absDot);

    const rVec = [dx / sp[0], dy / sp[1], dz / sp[2], geodesicRad / sr];
    let weightedLoss = 0.0;
    let sumSq = 0.0;
    const weightedVec = new Array(4);
    for (let i = 0; i < 4; i++) {
        const res = applyRobustLoss(rVec[i], lossKind, delta);
        weightedLoss += res.loss;
        sumSq += rVec[i] * rVec[i];
        weightedVec[i] = rVec[i] * Math.sqrt(res.weight);
    }

    return {
        residual: Math.sqrt(sumSq),
        weightedLoss,
        count: 4,
        residualVector: weightedVec,
        breakdown: {
            positionErrorM: posErr,
            positionDeltaM: [dx, dy, dz],
            rotationErrorRad: geodesicRad,
            normalizedPos: Math.hypot(rVec[0], rVec[1], rVec[2]),
            normalizedRot: rVec[3],
        },
    };
}

/**
 * Trajectory residual over time-aligned SE(3) poses or vector/scalar state trajectories.
 */
export function trajectoryResidual(
    simTraj,
    obsTraj,
    {
        sigma = 1.0,
        sigmaPos = 0.01,
        sigmaRot = 0.05,
        clockOffset = 0,
        clockDrift = 0,
        maxGap = Infinity,
        minConfidence = 0,
        lossKind = LOSS_KINDS.L2,
        delta = 1.0,
    } = {}
) {
    const aligned = alignTimeSeries(simTraj, obsTraj, { clockOffset, clockDrift, maxGap, minConfidence });
    const residualVector = [];
    let weightedLoss = 0.0;
    let sumSq = 0.0;
    let count = 0;
    let posErrSum = 0.0;
    let rotErrSum = 0.0;
    let poseCount = 0;

    for (const pair of aligned.pairs) {
        const confWeight = Math.sqrt(Math.max(0, pair.confidence));
        const s = pair.sim;
        const o = pair.obs;

        if (s && o && typeof s === 'object' && Array.isArray(s.p) && Array.isArray(s.q) && Array.isArray(o.p) && Array.isArray(o.q)) {
            const pr = se3PoseResidual(s.p, s.q, o.p, o.q, { sigmaPos, sigmaRot, lossKind, delta });
            weightedLoss += pair.confidence * pr.weightedLoss;
            for (const rv of pr.residualVector) {
                const scaled = rv * confWeight;
                residualVector.push(scaled);
                sumSq += scaled * scaled;
            }
            count += pr.count;
            posErrSum += pr.breakdown.positionErrorM;
            rotErrSum += pr.breakdown.rotationErrorRad;
            poseCount++;
        } else if (isFiniteNum(s) && isFiniteNum(o)) {
            const sig = assertPositive(sigma, 'sigma');
            const r = (s - o) / sig;
            const rob = applyRobustLoss(r, lossKind, delta);
            weightedLoss += pair.confidence * rob.loss;
            const scaled = r * Math.sqrt(rob.weight) * confWeight;
            residualVector.push(scaled);
            sumSq += scaled * scaled;
            count++;
        } else if ((Array.isArray(s) || ArrayBuffer.isView(s)) && (Array.isArray(o) || ArrayBuffer.isView(o))) {
            const len = Math.min(s.length, o.length);
            for (let k = 0; k < len; k++) {
                if (pair.mask && !pair.mask[k]) continue;
                const sig = Array.isArray(sigma) ? assertPositive(sigma[k], `sigma[${k}]`) : assertPositive(sigma, 'sigma');
                const r = (s[k] - o[k]) / sig;
                const rob = applyRobustLoss(r, lossKind, delta);
                weightedLoss += pair.confidence * rob.loss;
                const scaled = r * Math.sqrt(rob.weight) * confWeight;
                residualVector.push(scaled);
                sumSq += scaled * scaled;
                count++;
            }
        }
    }

    return {
        residual: count > 0 ? Math.sqrt(sumSq / count) : 0.0,
        weightedLoss,
        count,
        residualVector,
        breakdown: {
            alignedSamples: aligned.pairs.length,
            droppedSamples: aligned.droppedCount,
            alignmentStats: aligned.stats,
            ...(poseCount > 0 ? {
                meanPositionErrorM: posErrSum / poseCount,
                meanRotationErrorRad: rotErrSum / poseCount,
            } : {}),
        },
    };
}

function projectPoint(pt, intrinsics) {
    if (pt && typeof pt === 'object' && !Array.isArray(pt) && isFiniteNum(pt.u) && isFiniteNum(pt.v)) {
        return { u: pt.u, v: pt.v, depth: isFiniteNum(pt.depth) ? pt.depth : (isFiniteNum(pt.d) ? pt.d : null) };
    }
    if (Array.isArray(pt) && pt.length === 3 && intrinsics) {
        const [X, Y, Z] = pt;
        if (!(Z > 1e-9)) return null;
        return {
            u: intrinsics.fx * (X / Z) + intrinsics.cx,
            v: intrinsics.fy * (Y / Z) + intrinsics.cy,
            depth: Z,
        };
    }
    if (Array.isArray(pt) && pt.length >= 2) {
        return { u: pt[0], v: pt[1], depth: pt.length >= 3 ? pt[2] : null };
    }
    return null;
}

/**
 * Reprojection + depth residual for keypoints / RGB-D observations.
 */
export function reprojectionDepthResidual(
    simPts,
    obsPts,
    { intrinsics = null, sigmaPx = 1.0, sigmaDepth = 0.01, mask = null, lossKind = LOSS_KINDS.L2, delta = 1.0 } = {}
) {
    const sPx = assertPositive(sigmaPx, 'sigmaPx');
    const sDepth = assertPositive(sigmaDepth, 'sigmaDepth');
    const n = Math.min(simPts.length, obsPts.length);

    const residualVector = [];
    let weightedLoss = 0.0;
    let sumSq = 0.0;
    let count = 0;
    let pxErrSum = 0.0;
    let pxCount = 0;
    let depthErrSum = 0.0;
    let depthCount = 0;
    let maskedOut = 0;

    for (let i = 0; i < n; i++) {
        if (mask && (!mask[i] || mask[i] <= 0)) {
            maskedOut++;
            continue;
        }
        const ps = projectPoint(simPts[i], intrinsics);
        const po = projectPoint(obsPts[i], intrinsics);
        if (!ps || !po) {
            maskedOut++;
            continue;
        }
        const du = ps.u - po.u;
        const dv = ps.v - po.v;
        const ru = du / sPx;
        const rv = dv / sPx;
        const lu = applyRobustLoss(ru, lossKind, delta);
        const lv = applyRobustLoss(rv, lossKind, delta);
        weightedLoss += lu.loss + lv.loss;
        residualVector.push(ru * Math.sqrt(lu.weight), rv * Math.sqrt(lv.weight));
        sumSq += ru * ru + rv * rv;
        count += 2;
        pxErrSum += Math.hypot(du, dv);
        pxCount++;

        if (isFiniteNum(ps.depth) && isFiniteNum(po.depth)) {
            const dd = ps.depth - po.depth;
            const rd = dd / sDepth;
            const ld = applyRobustLoss(rd, lossKind, delta);
            weightedLoss += ld.loss;
            residualVector.push(rd * Math.sqrt(ld.weight));
            sumSq += rd * rd;
            count++;
            depthErrSum += Math.abs(dd);
            depthCount++;
        }
    }

    return {
        residual: count > 0 ? Math.sqrt(sumSq / count) : 0.0,
        weightedLoss,
        count,
        residualVector,
        breakdown: {
            validPoints: pxCount,
            maskedOut,
            meanReprojectionErrorPx: pxCount > 0 ? pxErrSum / pxCount : 0,
            meanDepthErrorM: depthCount > 0 ? depthErrSum / depthCount : 0,
        },
    };
}

function symmetricChamferDistance(ptsA, ptsB) {
    if (!ptsA.length || !ptsB.length) return 0.0;
    const distSq = (a, b) => {
        let s = 0;
        const d = Math.min(a.length, b.length);
        for (let k = 0; k < d; k++) {
            const diff = a[k] - b[k];
            s += diff * diff;
        }
        return s;
    };
    const meanMin = (src, dst) => {
        let total = 0;
        for (let i = 0; i < src.length; i++) {
            let best = Infinity;
            for (let j = 0; j < dst.length; j++) {
                const d2 = distSq(src[i], dst[j]);
                if (d2 < best) best = d2;
            }
            total += Math.sqrt(best);
        }
        return total / src.length;
    };
    return 0.5 * (meanMin(ptsA, ptsB) + meanMin(ptsB, ptsA));
}

function flattenMask(m) {
    if (Array.isArray(m) && Array.isArray(m[0])) {
        const out = [];
        for (const row of m) {
            for (const v of row) out.push(v);
        }
        return out;
    }
    return Array.from(m);
}

function extractMaskBoundaryPoints(mask2D) {
    const rows = mask2D.length;
    const cols = mask2D[0]?.length ?? 0;
    const pts = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            if (!(mask2D[r][c] > 0.5)) continue;
            const isEdge =
                r === 0 || r === rows - 1 || c === 0 || c === cols - 1 ||
                !(mask2D[r - 1][c] > 0.5) || !(mask2D[r + 1][c] > 0.5) ||
                !(mask2D[r][c - 1] > 0.5) || !(mask2D[r][c + 1] > 0.5);
            if (isEdge) pts.push([c, r]);
        }
    }
    return pts;
}

/**
 * Silhouette / geometry residual combining Mask IoU and symmetric Chamfer distance.
 */
export function silhouetteGeometryResidual(
    simMaskOrPts,
    obsMaskOrPts,
    { sigmaIoU = 0.05, sigmaChamfer = 0.01, lossKind = LOSS_KINDS.L2, delta = 1.0 } = {}
) {
    const sIoU = assertPositive(sigmaIoU, 'sigmaIoU');
    const sChamfer = assertPositive(sigmaChamfer, 'sigmaChamfer');

    let simMask = null;
    let obsMask = null;
    let simPts = null;
    let obsPts = null;

    const isPointArray = x => Array.isArray(x) && x.length > 0 && Array.isArray(x[0]) && (x[0].length === 2 || x[0].length === 3) && x.every(p => Array.isArray(p) && p.length === x[0].length);
    const is2DMask = x => Array.isArray(x) && x.length > 0 && Array.isArray(x[0]) && !isPointArray(x);

    if (simMaskOrPts && typeof simMaskOrPts === 'object' && !Array.isArray(simMaskOrPts) && !ArrayBuffer.isView(simMaskOrPts)) {
        simMask = simMaskOrPts.mask ?? null;
        simPts = simMaskOrPts.points ?? null;
    } else if (isPointArray(simMaskOrPts) && isPointArray(obsMaskOrPts)) {
        simPts = simMaskOrPts;
    } else {
        simMask = simMaskOrPts;
    }

    if (obsMaskOrPts && typeof obsMaskOrPts === 'object' && !Array.isArray(obsMaskOrPts) && !ArrayBuffer.isView(obsMaskOrPts)) {
        obsMask = obsMaskOrPts.mask ?? null;
        obsPts = obsMaskOrPts.points ?? null;
    } else if (isPointArray(simMaskOrPts) && isPointArray(obsMaskOrPts)) {
        obsPts = obsMaskOrPts;
    } else {
        obsMask = obsMaskOrPts;
    }

    const residualVector = [];
    let weightedLoss = 0.0;
    let sumSq = 0.0;
    let count = 0;
    let iou = null;
    let chamfer = null;

    if (simMask && obsMask) {
        const a = flattenMask(simMask);
        const b = flattenMask(obsMask);
        const len = Math.min(a.length, b.length);
        let inter = 0;
        let union = 0;
        for (let i = 0; i < len; i++) {
            const va = a[i] > 0.5 ? 1 : 0;
            const vb = b[i] > 0.5 ? 1 : 0;
            if (va && vb) inter++;
            if (va || vb) union++;
        }
        iou = union > 0 ? inter / union : 1.0;
        const rIoU = (1.0 - iou) / sIoU;
        const lIoU = applyRobustLoss(rIoU, lossKind, delta);
        weightedLoss += lIoU.loss;
        residualVector.push(rIoU * Math.sqrt(lIoU.weight));
        sumSq += rIoU * rIoU;
        count++;

        // Automatically compute boundary Chamfer if 2D masks and explicit points not given
        if (!simPts && !obsPts && is2DMask(simMask) && is2DMask(obsMask)) {
            const bpA = extractMaskBoundaryPoints(simMask);
            const bpB = extractMaskBoundaryPoints(obsMask);
            if (bpA.length && bpB.length) {
                simPts = bpA;
                obsPts = bpB;
            }
        }
    }

    if (simPts && obsPts) {
        chamfer = symmetricChamferDistance(simPts, obsPts);
        const rCh = chamfer / sChamfer;
        const lCh = applyRobustLoss(rCh, lossKind, delta);
        weightedLoss += lCh.loss;
        residualVector.push(rCh * Math.sqrt(lCh.weight));
        sumSq += rCh * rCh;
        count++;
    }

    return {
        residual: count > 0 ? Math.sqrt(sumSq / count) : 0.0,
        weightedLoss,
        count,
        residualVector,
        breakdown: {
            iou,
            iouError: iou !== null ? 1.0 - iou : null,
            chamferDistance: chamfer,
        },
    };
}

function asVector(v) {
    if (v === undefined || v === null) return null;
    if (isFiniteNum(v)) return [v];
    if (Array.isArray(v) || ArrayBuffer.isView(v)) return Array.from(v);
    if (typeof v === 'object') {
        return Object.keys(v).sort().map(k => v[k]);
    }
    return null;
}

/**
 * Joint tracking residual over joint positions (q), velocities (qd), and motor currents (i / current).
 */
export function jointTrackingResidual(
    simJoints,
    obsJoints,
    {
        sigmaQ = 0.01,
        sigmaQd = 0.1,
        sigmaI = 0.2,
        clockOffset = 0,
        clockDrift = 0,
        maxGap = Infinity,
        minConfidence = 0,
        lossKind = LOSS_KINDS.L2,
        delta = 1.0,
    } = {}
) {
    const sQ = assertPositive(sigmaQ, 'sigmaQ');
    const sQd = assertPositive(sigmaQd, 'sigmaQd');
    const sI = assertPositive(sigmaI, 'sigmaI');

    let pairs;
    if (Array.isArray(simJoints) && Array.isArray(obsJoints) && simJoints[0] && isFiniteNum(simJoints[0].t)) {
        pairs = alignTimeSeries(simJoints, obsJoints, { clockOffset, clockDrift, maxGap, minConfidence }).pairs;
    } else if (Array.isArray(simJoints) && Array.isArray(obsJoints)) {
        const n = Math.min(simJoints.length, obsJoints.length);
        pairs = Array.from({ length: n }, (_, idx) => ({ sim: simJoints[idx], obs: obsJoints[idx], confidence: 1.0 }));
    } else {
        pairs = [{ sim: simJoints, obs: obsJoints, confidence: 1.0 }];
    }

    const residualVector = [];
    let weightedLoss = 0.0;
    let sumSq = 0.0;
    let count = 0;
    let qSq = 0, qN = 0;
    let qdSq = 0, qdN = 0;
    let iSq = 0, iN = 0;

    const accumField = (simArr, obsArr, sig, conf, track) => {
        if (!simArr || !obsArr) return;
        const len = Math.min(simArr.length, obsArr.length);
        const wConf = Math.sqrt(Math.max(0, conf));
        for (let k = 0; k < len; k++) {
            const diff = simArr[k] - obsArr[k];
            const r = diff / sig;
            const rob = applyRobustLoss(r, lossKind, delta);
            weightedLoss += conf * rob.loss;
            const scaled = r * Math.sqrt(rob.weight) * wConf;
            residualVector.push(scaled);
            sumSq += scaled * scaled;
            count++;
            track(diff * diff);
        }
    };

    for (const pair of pairs) {
        const s = pair.sim;
        const o = pair.obs;
        accumField(asVector(s.q), asVector(o.q), sQ, pair.confidence, d2 => { qSq += d2; qN++; });
        accumField(asVector(s.qd), asVector(o.qd), sQd, pair.confidence, d2 => { qdSq += d2; qdN++; });
        accumField(
            asVector(s.current ?? s.i),
            asVector(o.current ?? o.i),
            sI,
            pair.confidence,
            d2 => { iSq += d2; iN++; }
        );
    }

    return {
        residual: count > 0 ? Math.sqrt(sumSq / count) : 0.0,
        weightedLoss,
        count,
        residualVector,
        breakdown: {
            rmseQ: qN > 0 ? Math.sqrt(qSq / qN) : null,
            rmseQd: qdN > 0 ? Math.sqrt(qdSq / qdN) : null,
            rmseCurrent: iN > 0 ? Math.sqrt(iSq / iN) : null,
            samplesEvaluated: pairs.length,
        },
    };
}

/**
 * Contact event residual matching discrete impacts by time/type and evaluating normalized
 * timing, 3D contact position, impulse magnitude, and unmatched event penalties.
 */
export function contactEventResidual(
    simEvents,
    obsEvents,
    {
        sigmaTime = 0.01,
        sigmaPos = 0.01,
        sigmaImpulse = 0.5,
        unmatchedPenalty = 3.0,
        lossKind = LOSS_KINDS.HUBER,
        delta = 1.5,
    } = {}
) {
    const sT = assertPositive(sigmaTime, 'sigmaTime');
    const sP = assertPositive(sigmaPos, 'sigmaPos');
    const sJ = assertPositive(sigmaImpulse, 'sigmaImpulse');

    const sim = (simEvents ?? []).slice().sort((a, b) => a.t - b.t);
    const obs = (obsEvents ?? []).slice().sort((a, b) => a.t - b.t);

    // Greedy minimum-cost bipartite matching between observed and simulated contact events
    const usedSim = new Set();
    const matches = [];
    const candidates = [];

    for (let oi = 0; oi < obs.length; oi++) {
        for (let si = 0; si < sim.length; si++) {
            if (obs[oi].kind && sim[si].kind && obs[oi].kind !== sim[si].kind) continue;
            const dt = Math.abs(sim[si].t - obs[oi].t) / sT;
            let dp = 0;
            if (Array.isArray(sim[si].pos) && Array.isArray(obs[oi].pos)) {
                dp = Math.hypot(
                    sim[si].pos[0] - obs[oi].pos[0],
                    sim[si].pos[1] - obs[oi].pos[1],
                    sim[si].pos[2] - obs[oi].pos[2]
                ) / sP;
            }
            candidates.push({ oi, si, cost: dt + 0.5 * dp });
        }
    }
    candidates.sort((a, b) => a.cost - b.cost);

    const usedObs = new Set();
    for (const c of candidates) {
        if (usedObs.has(c.oi) || usedSim.has(c.si)) continue;
        usedObs.add(c.oi);
        usedSim.add(c.si);
        matches.push([sim[c.si], obs[c.oi]]);
    }

    const residualVector = [];
    let weightedLoss = 0.0;
    let sumSq = 0.0;
    let count = 0;
    let timeErrSum = 0;
    let posErrSum = 0, posCount = 0;
    let impErrSum = 0, impCount = 0;

    const pushR = r => {
        const rob = applyRobustLoss(r, lossKind, delta);
        weightedLoss += rob.loss;
        residualVector.push(r * Math.sqrt(rob.weight));
        sumSq += r * r;
        count++;
    };

    for (const [se, oe] of matches) {
        const dt = se.t - oe.t;
        pushR(dt / sT);
        timeErrSum += Math.abs(dt);

        if (Array.isArray(se.pos) && Array.isArray(oe.pos)) {
            const dx = se.pos[0] - oe.pos[0];
            const dy = se.pos[1] - oe.pos[1];
            const dz = se.pos[2] - oe.pos[2];
            pushR(dx / sP);
            pushR(dy / sP);
            pushR(dz / sP);
            posErrSum += Math.hypot(dx, dy, dz);
            posCount++;
        }
        if (isFiniteNum(se.impulse) && isFiniteNum(oe.impulse)) {
            const dj = se.impulse - oe.impulse;
            pushR(dj / sJ);
            impErrSum += Math.abs(dj);
            impCount++;
        }
    }

    const unmatchedCount = (obs.length - matches.length) + (sim.length - matches.length);
    for (let u = 0; u < unmatchedCount; u++) {
        pushR(unmatchedPenalty);
    }

    return {
        residual: count > 0 ? Math.sqrt(sumSq / count) : 0.0,
        weightedLoss,
        count,
        residualVector,
        breakdown: {
            matchedEvents: matches.length,
            unmatchedEvents: unmatchedCount,
            meanTimeErrorS: matches.length > 0 ? timeErrSum / matches.length : null,
            meanPositionErrorM: posCount > 0 ? posErrSum / posCount : null,
            meanImpulseErrorNs: impCount > 0 ? impErrSum / impCount : null,
        },
    };
}

// ---------------------------------------------------------------------------
// 6. Pure-JS Radix-2 FFT & Spectral / Acoustic Residual
// ---------------------------------------------------------------------------

/**
 * In-place iterative Cooley-Tukey radix-2 FFT.
 * `re` and `im` must have length N = 2^k.
 */
export function fftRadix2(re, im) {
    const n = re.length;
    if (n === 0 || (n & (n - 1)) !== 0) {
        throw new Error(`fftRadix2 requires power-of-2 length (got ${n})`);
    }
    // Bit-reversal permutation
    let j = 0;
    for (let i = 1; i < n; i++) {
        let bit = n >> 1;
        while (j & bit) {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if (i < j) {
            const tr = re[i]; re[i] = re[j]; re[j] = tr;
            const ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
    }
    // Butterfly stages
    for (let len = 2; len <= n; len <<= 1) {
        const halfLen = len >> 1;
        const ang = (-2.0 * Math.PI) / len;
        const wLenRe = Math.cos(ang);
        const wLenIm = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let wRe = 1.0;
            let wIm = 0.0;
            for (let k = 0; k < halfLen; k++) {
                const uRe = re[i + k];
                const uIm = im[i + k];
                const vRe = re[i + k + halfLen] * wRe - im[i + k + halfLen] * wIm;
                const vIm = re[i + k + halfLen] * wIm + im[i + k + halfLen] * wRe;
                re[i + k] = uRe + vRe;
                im[i + k] = uIm + vIm;
                re[i + k + halfLen] = uRe - vRe;
                im[i + k + halfLen] = uIm - vIm;
                const nextWRe = wRe * wLenRe - wIm * wLenIm;
                wIm = wRe * wLenIm + wIm * wLenRe;
                wRe = nextWRe;
            }
        }
    }
    return { re, im };
}

function nextPow2(n) {
    let p = 1;
    while (p < n) p <<= 1;
    return p;
}

/**
 * Compute Hann-windowed one-sided log-magnitude power spectrum (dB) + parabolic peaks + envelope decay rate.
 */
export function computePowerSpectrum(signal, sampleRate = 44100, { minFreqHz = 20, maxFreqHz = null, numPeaks = 3 } = {}) {
    const raw = Array.from(signal);
    const nRaw = raw.length;
    const nFft = Math.max(64, nextPow2(nRaw));
    const re = new Float64Array(nFft);
    const im = new Float64Array(nFft);

    // Hann window
    for (let i = 0; i < nRaw; i++) {
        const w = nRaw > 1 ? 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / (nRaw - 1))) : 1.0;
        re[i] = raw[i] * w;
    }

    fftRadix2(re, im);

    const nBins = (nFft >> 1) + 1;
    const freqs = new Float64Array(nBins);
    const mag = new Float64Array(nBins);
    const magDb = new Float64Array(nBins);
    const df = sampleRate / nFft;
    const floorVal = 1e-12;

    for (let k = 0; k < nBins; k++) {
        freqs[k] = k * df;
        const m = Math.hypot(re[k], im[k]) / Math.max(1, nRaw * 0.5);
        mag[k] = m;
        magDb[k] = 20.0 * Math.log10(Math.max(m, floorVal));
    }

    const hiHz = maxFreqHz ?? (0.5 * sampleRate);
    // Find local spectral maxima with quadratic (parabolic) sub-bin interpolation in dB
    const peakCandidates = [];
    for (let k = 1; k < nBins - 1; k++) {
        if (freqs[k] < minFreqHz || freqs[k] > hiHz) continue;
        if (magDb[k] > magDb[k - 1] && magDb[k] >= magDb[k + 1] && mag[k] > 1e-6) {
            const y0 = magDb[k - 1];
            const y1 = magDb[k];
            const y2 = magDb[k + 1];
            const denom = y0 - 2.0 * y1 + y2;
            const deltaBin = Math.abs(denom) > 1e-12 ? 0.5 * (y0 - y2) / denom : 0.0;
            const refinedFreq = (k + Math.max(-0.5, Math.min(0.5, deltaBin))) * df;
            peakCandidates.push({ freq: refinedFreq, magDb: y1, bin: k });
        }
    }
    peakCandidates.sort((a, b) => b.magDb - a.magDb);
    const peaks = peakCandidates.slice(0, numPeaks).sort((a, b) => a.freq - b.freq);

    // Estimate exponential amplitude decay rate alpha (s^-1) from sliding-window RMS envelope:
    // env(t) ~ A * exp(-alpha * t) => ln(env(t)) ~ ln(A) - alpha * t
    const decayRate = estimateExponentialDecay(raw, sampleRate);

    return { freqs, mag, magDb, peaks, decayRate, sampleRate, nFft };
}

function estimateExponentialDecay(samples, sampleRate) {
    const n = samples.length;
    if (n < 16) return 0.0;
    const nWindows = Math.min(24, Math.max(4, Math.floor(n / 16)));
    const winLen = Math.floor(n / nWindows);
    if (winLen < 2) return 0.0;

    const ts = [];
    const logs = [];
    let maxRms = 0;
    const rmsList = [];
    for (let w = 0; w < nWindows; w++) {
        let sumSq = 0;
        const start = w * winLen;
        for (let i = 0; i < winLen; i++) {
            const v = samples[start + i];
            sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / winLen);
        if (rms > maxRms) maxRms = rms;
        rmsList.push({ t: (start + 0.5 * winLen) / sampleRate, rms });
    }
    if (maxRms <= 1e-12) return 0.0;

    // Fit from peak envelope onward while amplitude remains above 2% of peak (above noise floor)
    let peakIdx = 0;
    for (let i = 1; i < rmsList.length; i++) {
        if (rmsList[i].rms > rmsList[peakIdx].rms) peakIdx = i;
    }
    for (let i = peakIdx; i < rmsList.length; i++) {
        if (rmsList[i].rms > 0.02 * maxRms) {
            ts.push(rmsList[i].t);
            logs.push(Math.log(rmsList[i].rms));
        }
    }
    if (ts.length < 2) return 0.0;

    // Ordinary least squares slope of ln(rms) vs t: decayRate = -slope
    let sumT = 0, sumY = 0;
    for (let i = 0; i < ts.length; i++) { sumT += ts[i]; sumY += logs[i]; }
    const meanT = sumT / ts.length;
    const meanY = sumY / ts.length;
    let num = 0, den = 0;
    for (let i = 0; i < ts.length; i++) {
        const dt = ts[i] - meanT;
        num += dt * (logs[i] - meanY);
        den += dt * dt;
    }
    if (den < 1e-15) return 0.0;
    return Math.max(0.0, -(num / den));
}

function normalizeAcousticInput(input, opts) {
    if (Array.isArray(input) || ArrayBuffer.isView(input)) {
        return computePowerSpectrum(input, opts.sampleRate, opts);
    }
    if (input && typeof input === 'object' && (input.samples || input.waveform)) {
        return computePowerSpectrum(input.samples ?? input.waveform, input.sampleRate ?? opts.sampleRate, opts);
    }
    if (input && typeof input === 'object' && input.magDb) {
        return {
            freqs: input.freqs ?? Array.from({ length: input.magDb.length }, (_, k) => k),
            magDb: input.magDb,
            peaks: input.peaks ?? [],
            decayRate: input.decayRate ?? null,
        };
    }
    throw new Error('spectralAcousticResidual expects waveform array/TypedArray or { freqs, magDb, peaks?, decayRate? }');
}

/**
 * Spectral acoustic & vibration residual combining:
 *   1. Log-magnitude spectrum (dB) error normalized by sigmaDb
 *   2. Dominant modal peak frequency errors normalized by sigmaFreqHz
 *   3. Exponential envelope decay/damping rate error normalized by sigmaDecay
 */
export function spectralAcousticResidual(
    simAudioOrSpec,
    obsAudioOrSpec,
    {
        sampleRate = 44100,
        sigmaFreqHz = 5.0,
        sigmaDb = 3.0,
        sigmaDecay = 0.5,
        minFreqHz = 20,
        maxFreqHz = null,
        numPeaks = 3,
        lossKind = LOSS_KINDS.L2,
        delta = 1.0,
    } = {}
) {
    const sFreq = assertPositive(sigmaFreqHz, 'sigmaFreqHz');
    const sDb = assertPositive(sigmaDb, 'sigmaDb');
    const sDecay = assertPositive(sigmaDecay, 'sigmaDecay');

    const opts = { sampleRate, minFreqHz, maxFreqHz, numPeaks };
    const simSpec = normalizeAcousticInput(simAudioOrSpec, opts);
    const obsSpec = normalizeAcousticInput(obsAudioOrSpec, opts);

    const residualVector = [];
    let weightedLoss = 0.0;
    let sumSq = 0.0;
    let count = 0;

    // 1. Band-limited log-magnitude (dB) spectrum residual
    const hiHz = maxFreqHz ?? (0.5 * sampleRate);
    const nBins = Math.min(simSpec.magDb.length, obsSpec.magDb.length);
    let dbSqSum = 0;
    let dbBins = 0;
    for (let k = 0; k < nBins; k++) {
        const f = simSpec.freqs[k];
        if (f < minFreqHz || f > hiHz) continue;
        // Skip bins where both signals are deep in the numerical noise floor
        if (simSpec.magDb[k] < -110 && obsSpec.magDb[k] < -110) continue;
        const diffDb = simSpec.magDb[k] - obsSpec.magDb[k];
        dbSqSum += diffDb * diffDb;
        dbBins++;
    }
    const spectralDbRms = dbBins > 0 ? Math.sqrt(dbSqSum / dbBins) : 0.0;
    {
        const rDb = spectralDbRms / sDb;
        const lDb = applyRobustLoss(rDb, lossKind, delta);
        weightedLoss += lDb.loss;
        residualVector.push(rDb * Math.sqrt(lDb.weight));
        sumSq += rDb * rDb;
        count++;
    }

    // 2. Peak frequency residuals
    const simPeaks = (simSpec.peaks ?? []).map(p => (typeof p === 'number' ? p : p.freq));
    const obsPeaks = (obsSpec.peaks ?? []).map(p => (typeof p === 'number' ? p : p.freq));
    const peakFreqErrorsHz = [];
    const nPeak = Math.min(simPeaks.length, obsPeaks.length);
    for (let i = 0; i < nPeak; i++) {
        const df = simPeaks[i] - obsPeaks[i];
        peakFreqErrorsHz.push(df);
        const rF = df / sFreq;
        const lF = applyRobustLoss(rF, lossKind, delta);
        weightedLoss += lF.loss;
        residualVector.push(rF * Math.sqrt(lF.weight));
        sumSq += rF * rF;
        count++;
    }

    // 3. Exponential decay rate residual
    let decayError = null;
    if (isFiniteNum(simSpec.decayRate) && isFiniteNum(obsSpec.decayRate)) {
        decayError = simSpec.decayRate - obsSpec.decayRate;
        const rDec = decayError / sDecay;
        const lDec = applyRobustLoss(rDec, lossKind, delta);
        weightedLoss += lDec.loss;
        residualVector.push(rDec * Math.sqrt(lDec.weight));
        sumSq += rDec * rDec;
        count++;
    }

    return {
        residual: count > 0 ? Math.sqrt(sumSq / count) : 0.0,
        weightedLoss,
        count,
        residualVector,
        breakdown: {
            spectralDbRms,
            dbBinsCompared: dbBins,
            simPeaksHz: simPeaks,
            obsPeaksHz: obsPeaks,
            peakFreqErrorsHz,
            simDecayRate: simSpec.decayRate,
            obsDecayRate: obsSpec.decayRate,
            decayError,
        },
    };
}

/**
 * Discrete event order + timestamp residual using exact Levenshtein edit distance
 * and LCS-matched event timestamp errors.
 */
export function discreteEventOrderResidual(
    simEvents,
    obsEvents,
    { sigmaTime = 0.05, orderWeight = 1.0, lossKind = LOSS_KINDS.L2, delta = 1.0 } = {}
) {
    const sT = assertPositive(sigmaTime, 'sigmaTime');
    const normalizeEv = e => (typeof e === 'string'
        ? { label: e, t: null }
        : { label: String(e.type ?? e.label ?? e.event ?? ''), t: isFiniteNum(e.t) ? e.t : null });

    const sim = (simEvents ?? []).map(normalizeEv);
    const obs = (obsEvents ?? []).map(normalizeEv);
    const m = sim.length;
    const n = obs.length;

    // Levenshtein edit distance DP
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = sim[i - 1].label === obs[j - 1].label ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    const editDistance = dp[m][n];
    const normalizedOrderError = editDistance / Math.max(1, n, m);

    // LCS alignment to match corresponding events for timestamp comparison
    const lcs = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            if (sim[i - 1].label === obs[j - 1].label) {
                lcs[i][j] = lcs[i - 1][j - 1] + 1;
            } else {
                lcs[i][j] = Math.max(lcs[i - 1][j], lcs[i][j - 1]);
            }
        }
    }
    const matchedPairs = [];
    let ci = m;
    let cj = n;
    while (ci > 0 && cj > 0) {
        if (sim[ci - 1].label === obs[cj - 1].label) {
            matchedPairs.push([sim[ci - 1], obs[cj - 1]]);
            ci--;
            cj--;
        } else if (lcs[ci - 1][cj] >= lcs[ci][cj - 1]) {
            ci--;
        } else {
            cj--;
        }
    }
    matchedPairs.reverse();

    const residualVector = [];
    let weightedLoss = 0.0;
    let sumSq = 0.0;
    let count = 0;

    // Order residual entry
    const rOrder = normalizedOrderError * orderWeight;
    const lOrder = applyRobustLoss(rOrder, lossKind, delta);
    weightedLoss += lOrder.loss;
    residualVector.push(rOrder * Math.sqrt(lOrder.weight));
    sumSq += rOrder * rOrder;
    count++;

    // Matched event timestamp errors
    let timeErrSum = 0;
    let timeCount = 0;
    for (const [se, oe] of matchedPairs) {
        if (isFiniteNum(se.t) && isFiniteNum(oe.t)) {
            const dt = se.t - oe.t;
            const rT = dt / sT;
            const lT = applyRobustLoss(rT, lossKind, delta);
            weightedLoss += lT.loss;
            residualVector.push(rT * Math.sqrt(lT.weight));
            sumSq += rT * rT;
            count++;
            timeErrSum += Math.abs(dt);
            timeCount++;
        }
    }

    return {
        residual: count > 0 ? Math.sqrt(sumSq / count) : 0.0,
        weightedLoss,
        count,
        residualVector,
        breakdown: {
            editDistance,
            normalizedOrderError,
            matchedCount: matchedPairs.length,
            meanTimeErrorS: timeCount > 0 ? timeErrSum / timeCount : null,
        },
    };
}

// ---------------------------------------------------------------------------
// 7. MultimodalObjective
// ---------------------------------------------------------------------------

/**
 * Composite normalized multimodal objective:
 *   L(theta) = sum_{m} w_m * L_m(H_m(x(theta)), y_m) + lambda * R(theta)
 *
 * Preserves per-modality breakdowns (zero unnormalized scalar collapse) and emits
 * a weighted residual vector suitable for Gauss-Newton / Levenberg-Marquardt.
 */
export class MultimodalObjective {
    constructor({
        terms = [],
        registry = null,
        priorLambda = 0.0,
        normalizeByCount = true,
    } = {}) {
        if (!Array.isArray(terms)) {
            throw new Error('MultimodalObjective requires terms array');
        }
        this.terms = terms.map((t, idx) => {
            const id = t.id ?? `${t.modality ?? 'term'}_${idx}`;
            const modality = t.modality;
            if (!MODALITY_SET.has(modality)) {
                throw new Error(`MultimodalObjective term "${id}": invalid modality "${modality}"`);
            }
            if (typeof t.evaluator !== 'function') {
                throw new Error(`MultimodalObjective term "${id}": evaluator function is required`);
            }
            const weight = t.weight !== undefined ? Number(t.weight) : 1.0;
            if (!isFiniteNum(weight) || weight < 0) {
                throw new Error(`MultimodalObjective term "${id}": weight must be non-negative`);
            }
            return { id, modality, weight, evaluator: t.evaluator };
        });
        this.registry = registry;
        this.priorLambda = Math.max(0, Number(priorLambda) || 0);
        this.normalizeByCount = Boolean(normalizeByCount);
    }

    /**
     * Evaluate composite objective, per-modality breakdown, and flat Gauss-Newton residual vector.
     */
    evaluate(simOutput, thetaMap = null, obsContext = null) {
        let dataLoss = 0.0;
        const byModality = {};
        const residualVector = [];

        for (const term of this.terms) {
            const res = term.evaluator(simOutput, obsContext);
            if (!res || !isFiniteNum(res.weightedLoss)) {
                throw new Error(`MultimodalObjective term "${term.id}" returned invalid residual result`);
            }
            const count = Math.max(1, Number(res.count) || 1);
            const denom = this.normalizeByCount ? count : 1.0;
            const termLoss = res.weightedLoss / denom;
            const contribution = term.weight * termLoss;
            dataLoss += contribution;

            const vecScale = Math.sqrt(term.weight / denom);
            if (Array.isArray(res.residualVector) && res.residualVector.length > 0) {
                for (let i = 0; i < res.residualVector.length; i++) {
                    residualVector.push(res.residualVector[i] * vecScale);
                }
            } else {
                residualVector.push(Math.sqrt(2.0 * Math.max(0, contribution)));
            }

            byModality[term.id] = {
                modality: term.modality,
                weight: term.weight,
                count: res.count ?? 0,
                rawResidual: res.residual,
                rawWeightedLoss: res.weightedLoss,
                normalizedLoss: termLoss,
                contribution,
                breakdown: res.breakdown ?? null,
            };
        }

        let priorPenalty = 0.0;
        let priorBreakdown = null;
        if (this.registry && this.priorLambda > 0 && thetaMap) {
            const pb = this.registry.priorLogPenaltyBreakdown(thetaMap);
            priorPenalty = this.priorLambda * pb.total;
            priorBreakdown = pb.perParameter;
            if (Number.isFinite(priorPenalty) && priorPenalty > 0) {
                const sqrtLam = Math.sqrt(2.0 * this.priorLambda);
                for (const pVal of Object.values(pb.perParameter)) {
                    if (isFiniteNum(pVal) && pVal > 0) {
                        residualVector.push(sqrtLam * Math.sqrt(pVal));
                    }
                }
            }
        }

        return {
            totalLoss: dataLoss + priorPenalty,
            dataLoss,
            priorPenalty,
            priorBreakdown,
            residualVector,
            byModality,
        };
    }
}

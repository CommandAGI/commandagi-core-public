import test from 'node:test';
import assert from 'node:assert/strict';

import {
    PROBLEM_TYPES,
    PROVENANCE_KINDS,
    IDENTIFIABILITY_STATUS,
    PARAMETER_GROUPS,
    PARAMETER_DOMAINS,
    ParameterSpec,
    PhysicalParameterRegistry,
    extractParametersFromScene,
    applyParametersToScene,
} from '../parameter-registry.js';

import {
    MODALITIES,
    LOSS_KINDS,
    applyRobustLoss,
    ObservationStore,
    AnnotationLayer,
    alignTimeSeries,
    fftRadix2,
    computePowerSpectrum,
    se3PoseResidual,
    trajectoryResidual,
    reprojectionDepthResidual,
    silhouetteGeometryResidual,
    jointTrackingResidual,
    contactEventResidual,
    spectralAcousticResidual,
    discreteEventOrderResidual,
    MultimodalObjective,
} from '../observation-residuals.js';

import {
    DualNumber,
    DualMath,
    forwardAD,
    selectOptimizerForDynamics,
    analyzeIdentifiability,
    makeSeededRng,
    InversePhysicsEngine,
    IndependentEvaluator,
} from '../inverse-physics.js';

import { StribeckFrictionModel } from '../physical-mechanics.js';
import { beamModes } from '../modal-acoustics.js';

// ===========================================================================
// 1. Parameter Registry Tests
// ===========================================================================

test('ParameterRegistry: enums, bounds, priors, provenance guard & unknown audit', () => {
    // Frozen taxonomies
    assert.equal(Object.isFrozen(PROBLEM_TYPES), true);
    assert.equal(Object.isFrozen(PROVENANCE_KINDS), true);
    assert.equal(Object.isFrozen(IDENTIFIABILITY_STATUS), true);
    assert.equal(Object.isFrozen(PARAMETER_DOMAINS), true);
    assert.equal(Object.values(PROBLEM_TYPES).length, 8);
    assert.equal(Object.values(PROVENANCE_KINDS).length, 6);
    assert.equal(Object.values(IDENTIFIABILITY_STATUS).length, 4);

    // Bounds enforcement
    assert.throws(() => new ParameterSpec({
        id: 'bodies.block.mass',
        domain: PARAMETER_DOMAINS.MASS_INERTIA,
        units: 'kg',
        value: 15.0,
        bounds: [0.1, 10.0],
    }), /outside bounds/);

    const reg = new PhysicalParameterRegistry([
        {
            id: 'bodies.drawer.mass',
            path: 'bodies.drawer.mass',
            domain: PARAMETER_DOMAINS.MASS_INERTIA,
            units: 'kg',
            value: null,
            bounds: [0.2, 10.0],
            provenance: PROVENANCE_KINDS.UNKNOWN,
            prior: { type: 'lognormal', mean: 2.0, std: 0.4 },
        },
        {
            id: 'materials.steel.muDynamic',
            path: 'materials.steel.muDynamic',
            domain: PARAMETER_DOMAINS.CONTACT_TRIBOLOGY,
            units: '1',
            value: 0.30,
            bounds: [0.05, 1.0],
            provenance: PROVENANCE_KINDS.MANUFACTURER_SPECIFIED,
            prior: { type: 'gaussian', mean: 0.30, std: 0.05 },
        },
        {
            id: 'sensors.imu.bias',
            path: 'sensors.imu.bias',
            domain: PARAMETER_DOMAINS.SENSOR_IMU,
            units: 'm/s^2',
            value: 0.01,
            bounds: [-0.5, 0.5],
            provenance: PROVENANCE_KINDS.ASSUMED,
            prior: { type: 'truncated_normal', mean: 0.0, std: 0.1, min: -0.5, max: 0.5 },
        },
    ]);

    // Auto-assigned sensor group psi vs physics theta
    assert.equal(reg.get('sensors.imu.bias').group, PARAMETER_GROUPS.PSI);
    assert.equal(reg.get('bodies.drawer.mass').group, PARAMETER_GROUPS.THETA);

    // Unknown parameter audit
    const audit = reg.auditUnknownParameters();
    assert.equal(audit.hasUnknowns, true);
    assert.deepEqual(audit.ids, ['bodies.drawer.mass']);

    // Provenance guard: NEVER silently upgrade 'unknown' to 'measured'
    assert.throws(() => {
        reg.setValue('bodies.drawer.mass', 2.5, { provenance: PROVENANCE_KINDS.MEASURED });
    }, /Provenance guard violation/);

    // Explicit upgrade requires allowMeasuredUpgrade + measurementSource
    assert.throws(() => {
        reg.updatePosterior({
            ids: ['bodies.drawer.mass'],
            mean: [2.4],
            provenance: PROVENANCE_KINDS.MEASURED,
        });
    }, /cannot assign provenance "measured"/);

    // Prior log-penalties (normalized, 0 at Gaussian mean, >0 away, Infinity outside truncated_normal)
    assert.ok(Math.abs(reg.get('materials.steel.muDynamic').priorLogPenalty(0.30)) < 1e-12);
    assert.ok(Math.abs(reg.get('materials.steel.muDynamic').priorLogPenalty(0.35) - 0.5) < 1e-12);
    assert.equal(reg.get('sensors.imu.bias').priorLogPenalty(0.8), Infinity);
    const pen = reg.priorLogPenalty({
        'bodies.drawer.mass': 2.0,
        'materials.steel.muDynamic': 0.35,
        'sensors.imu.bias': 0.1,
    });
    assert.ok(Number.isFinite(pen) && pen > 0.5);
});

test('ParameterRegistry: sharedGroup + instanceDelta overrides, pure scene cloning & JSON snapshot', () => {
    const baseScene = {
        name: 'drawer-bench',
        hz: 240,
        parameters: { rail_stiffness: { value: 120.0, min: 10, max: 500, unit: 'N/m' } },
        materials: {
            steel: { muStatic: 0.42, muDynamic: 0.30, density: 7850 },
        },
        bodies: [
            { id: 'drawer_a', shape: { type: 'box', hx: 0.2, hy: 0.2, hz: 0.1 }, at: [0, 0, 0.1], mass: 2.0, friction: 0.30 },
            { id: 'drawer_b', shape: { type: 'box', hx: 0.2, hy: 0.2, hz: 0.1 }, at: [1, 0, 0.1], mass: 2.0, friction: 0.30 },
        ],
        constraints: [
            { id: 'slider', type: 'prismatic', a: 'drawer_a', b: 'drawer_b', anchor_a: [0, 0, 0], anchor_b: [0, 0, 0], axis: [1, 0, 0], spring: { rest: 0, stiffness: 50, damping: 2 } },
        ],
        sensors: {
            imu: { kind: 'imu', bias: 0.02 },
        },
    };

    const extracted = extractParametersFromScene(baseScene);
    assert.equal(extracted.has('bodies.drawer_a.mass'), true);
    assert.equal(extracted.has('parameters.rail_stiffness'), true);
    assert.equal(extracted.has('constraints.slider.spring.stiffness'), true);
    assert.equal(extracted.has('sensors.imu.bias'), true);

    // Shared group + bounded instance delta
    const reg = new PhysicalParameterRegistry([
        {
            id: 'materials.steel.muDynamic',
            path: 'materials.steel.muDynamic',
            domain: PARAMETER_DOMAINS.CONTACT_TRIBOLOGY,
            units: '1',
            value: 0.30,
            bounds: [0.05, 0.90],
        },
        {
            id: 'bodies.drawer_a.friction',
            path: 'bodies.drawer_a.friction',
            domain: PARAMETER_DOMAINS.CONTACT_TRIBOLOGY,
            units: '1',
            value: 0.32,
            bounds: [0.05, 0.90],
            sharedGroup: 'materials.steel.muDynamic',
            instanceDelta: 0.02,
            deltaBounds: [-0.05, 0.05],
        },
        {
            id: 'bodies.drawer_b.friction',
            path: 'bodies.drawer_b.friction',
            domain: PARAMETER_DOMAINS.CONTACT_TRIBOLOGY,
            units: '1',
            value: 0.27,
            bounds: [0.05, 0.90],
            sharedGroup: 'materials.steel.muDynamic',
            instanceDelta: -0.03,
            deltaBounds: [-0.05, 0.05],
        },
    ]);

    // Delta bounds enforced strictly
    assert.throws(() => reg.setInstanceDelta('bodies.drawer_a.friction', 0.12), /outside deltaBounds/);

    // Updating shared group propagates to both instances preserving their deltas
    const clonedScene = applyParametersToScene(baseScene, {
        'materials.steel.muDynamic': 0.40,
        'parameters.rail_stiffness': 210.0,
    }, reg);

    assert.ok(Math.abs(clonedScene.materials.steel.muDynamic - 0.40) < 1e-12);
    assert.ok(Math.abs(clonedScene.bodies[0].friction - 0.42) < 1e-12);
    assert.ok(Math.abs(clonedScene.bodies[1].friction - 0.37) < 1e-12);
    assert.equal(clonedScene.parameters.rail_stiffness.value, 210.0);

    // Input scene MUST remain completely untouched!
    assert.equal(baseScene.materials.steel.muDynamic, 0.30);
    assert.equal(baseScene.bodies[0].friction, 0.30);
    assert.equal(baseScene.bodies[1].friction, 0.30);
    assert.equal(baseScene.parameters.rail_stiffness.value, 120.0);

    // Pack / unpack / boundsMatrix / updatePosterior / JSON roundtrip
    const ids = ['materials.steel.muDynamic', 'bodies.drawer_a.friction'];
    const packed = reg.packVector(ids);
    assert.deepEqual(packed, [0.30, 0.32]);
    assert.deepEqual(reg.boundsMatrix(ids), [[0.05, 0.90], [0.05, 0.90]]);
    const unpacked = reg.unpackVector([0.36, 0.39], ids);
    assert.equal(unpacked['materials.steel.muDynamic'], 0.36);

    reg.updatePosterior({
        ids: ['materials.steel.muDynamic'],
        mean: [0.35],
        covariance: [[0.0004]],
        identifiability: { statusByParam: { 'materials.steel.muDynamic': IDENTIFIABILITY_STATUS.IDENTIFIED } },
        calibrationRunId: 'cal_run_001',
    });
    assert.equal(reg.get('materials.steel.muDynamic').provenance, PROVENANCE_KINDS.INFERRED);
    assert.equal(reg.get('materials.steel.muDynamic').identifiabilityStatus, IDENTIFIABILITY_STATUS.IDENTIFIED);
    assert.ok(Math.abs(reg.get('materials.steel.muDynamic').uncertainty.std - 0.02) < 1e-12);
    assert.equal(reg.get('materials.steel.muDynamic').calibrationRunId, 'cal_run_001');

    const snapshot = JSON.parse(JSON.stringify(reg.toJSON()));
    const restored = PhysicalParameterRegistry.fromJSON(snapshot);
    assert.equal(restored.get('materials.steel.muDynamic').value, 0.35);
    assert.equal(restored.get('bodies.drawer_a.friction').instanceDelta, 0.02);
    assert.equal(restored.posteriorHistory.length, 1);
});

// ===========================================================================
// 2. Observation Store, Time Alignment & Modality Residuals Tests
// ===========================================================================

test('ObservationStore: strict raw immutability, SHA-256 fingerprinting & isolated AnnotationLayer', () => {
    assert.equal(Object.values(MODALITIES).length, 17);

    const store = new ObservationStore();
    const rawStream = store.addStream({
        id: 'cam0_pose',
        modality: MODALITIES.OBJECT_POSE,
        nominalSampleRateHz: 60,
        sigma: { pos: 0.005, rot: 0.02 },
        samples: [
            { t: 0.0, value: { p: [0, 0, 1], q: [0, 0, 0, 1] }, confidence: 0.99 },
            { t: 0.05, value: { p: [0.1, 0, 1], q: [0, 0, 0, 1] }, confidence: 0.95 },
        ],
    });

    assert.equal(Object.isFrozen(rawStream), true);
    assert.equal(Object.isFrozen(rawStream.samples), true);
    assert.equal(Object.isFrozen(rawStream.samples[0].value.p), true);
    assert.throws(() => { rawStream.samples[0].value.p[0] = 999; }, TypeError);
    assert.equal(rawStream.fingerprint.length, 64);

    const fpBefore = store.contentFingerprint();

    // Add derived AnnotationLayer without touching raw store fingerprint
    const layer = store.addAnnotationLayer({
        id: 'yolo_pose_v2',
        streamId: 'cam0_pose',
        modality: MODALITIES.KEYPOINTS,
        modelVersion: 'keypoint-net-2.1.0',
        source: 'offline_detector',
        confidence: 0.88,
        provenance: 'inferred_from_rgb',
        annotations: [{ t: 0.0, keypoints: [[320, 240]] }],
    });
    assert.equal(layer instanceof AnnotationLayer, true);
    assert.equal(Object.isFrozen(layer), true);
    assert.equal(store.contentFingerprint(), fpBefore);
    assert.equal(store.getAnnotationLayersForStream('cam0_pose').length, 1);
});

test('Robust losses & asynchronous clock-drift time-series alignment', () => {
    // Robust loss outlier downweighting
    const l2Out = applyRobustLoss(10.0, LOSS_KINDS.L2, 1.0);
    const hubOut = applyRobustLoss(10.0, LOSS_KINDS.HUBER, 1.0);
    const cauOut = applyRobustLoss(10.0, LOSS_KINDS.CAUCHY, 1.0);
    const tukOut = applyRobustLoss(10.0, LOSS_KINDS.TUKEY, 1.0);
    assert.equal(l2Out.weight, 1.0);
    assert.ok(hubOut.weight < 0.2 && hubOut.loss < l2Out.loss);
    assert.ok(cauOut.weight < 0.02 && cauOut.loss < hubOut.loss);
    assert.equal(tukOut.weight, 0.0);

    // Asynchronous time series with clockOffset = 0.02 s and clockDrift = 0.01 (1% drift)
    // True signal: x(t_sim) = 2 * t_sim + 1
    const simSeries = [];
    for (let i = 0; i <= 100; i++) {
        const t = i * 0.01;
        simSeries.push({ t, value: 2.0 * t + 1.0 });
    }
    const clockOffset = 0.02;
    const clockDrift = 0.01;
    const obsSeries = [
        { t: 0.1, value: 2.0 * (1.01 * 0.1 + 0.02) + 1.0, confidence: 1.0 },
        { t: 0.3, value: 2.0 * (1.01 * 0.3 + 0.02) + 1.0, confidence: 0.9 },
        { t: 0.5, value: 999.0, occluded: true, confidence: 1.0 }, // must be skipped!
        { t: 0.7, value: 2.0 * (1.01 * 0.7 + 0.02) + 1.0, confidence: 0.2 }, // low confidence
    ];

    const aligned = alignTimeSeries(simSeries, obsSeries, {
        clockOffset,
        clockDrift,
        minConfidence: 0.5,
    });
    assert.equal(aligned.pairs.length, 2);
    assert.equal(aligned.stats.occludedCount, 1);
    assert.equal(aligned.stats.lowConfidenceCount, 1);
    for (const p of aligned.pairs) {
        assert.ok(Math.abs(p.sim - p.obs) < 1e-12);
    }
});

test('Modality residuals: SE(3) geodesic, reprojection/depth, silhouette, joints, contact, FFT acoustic & discrete order', () => {
    // 1. Exact SE(3) geodesic angle & antipodal quaternion invariance
    const angle = Math.PI / 2;
    const qRotZ = [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
    const qRotZNeg = qRotZ.map(v => -v); // Antipodal same rotation!
    const qIdent = [0, 0, 0, 1];

    const se3Same = se3PoseResidual([1, 2, 3], qRotZ, [1, 2, 3], qRotZNeg, { sigmaPos: 0.01, sigmaRot: 0.05 });
    assert.ok(se3Same.breakdown.rotationErrorRad < 1e-12);
    assert.ok(se3Same.weightedLoss < 1e-12);

    const se3Quarter = se3PoseResidual([0.03, 0, 0], qRotZ, [0, 0, 0], qIdent, { sigmaPos: 0.01, sigmaRot: 0.05 });
    assert.ok(Math.abs(se3Quarter.breakdown.rotationErrorRad - Math.PI / 2) < 1e-12);
    assert.ok(Math.abs(se3Quarter.breakdown.positionErrorM - 0.03) < 1e-12);

    // 2. Trajectory residual
    const trajRes = trajectoryResidual(
        [{ t: 0, p: [0, 0, 0], q: qIdent }, { t: 1, p: [1, 0, 0], q: qRotZ }],
        [{ t: 0.5, p: [0.5, 0, 0], q: [0, 0, Math.sin(angle / 4), Math.cos(angle / 4)] }],
        { sigmaPos: 0.01, sigmaRot: 0.05 }
    );
    assert.ok(trajRes.weightedLoss < 1e-10);

    // 3. Reprojection + depth residual with occlusion mask
    const intrinsics = { fx: 500, fy: 500, cx: 320, cy: 240 };
    const repRes = reprojectionDepthResidual(
        [[0.2, 0.1, 2.0], [99, 99, 10]],
        [[0.2, 0.1, 2.0], [0, 0, 1]],
        { intrinsics, sigmaPx: 1.0, sigmaDepth: 0.01, mask: [1, 0] }
    );
    assert.equal(repRes.breakdown.validPoints, 1);
    assert.equal(repRes.breakdown.maskedOut, 1);
    assert.ok(repRes.weightedLoss < 1e-12);

    // 4. Silhouette IoU + symmetric Chamfer distance
    const silRes = silhouetteGeometryResidual(
        { mask: [1, 1, 0, 0], points: [[0, 0], [1, 0]] },
        { mask: [1, 1, 1, 0], points: [[0, 0], [1.1, 0]] },
        { sigmaIoU: 0.1, sigmaChamfer: 0.05 }
    );
    assert.ok(Math.abs(silRes.breakdown.iou - 2 / 3) < 1e-12);
    assert.ok(Math.abs(silRes.breakdown.chamferDistance - 0.05) < 1e-12);

    // 5. Joint tracking residual
    const jRes = jointTrackingResidual(
        [{ t: 0, q: [0.1, 0.2], qd: [0.5, -0.5], current: [1.0, 2.0] }],
        [{ t: 0, q: [0.11, 0.2], qd: [0.5, -0.5], current: [1.2, 2.0] }],
        { sigmaQ: 0.01, sigmaQd: 0.1, sigmaI: 0.2 }
    );
    assert.ok(jRes.breakdown.rmseQ > 0 && jRes.breakdown.rmseCurrent > 0);
    assert.ok(Math.abs(jRes.weightedLoss - 1.0) < 1e-12); // two 1-sigma errors => 0.5*1^2 + 0.5*1^2 = 1.0

    // 6. Contact event residual
    const cRes = contactEventResidual(
        [{ t: 0.505, pos: [0, 0, 0], impulse: 2.1, kind: 'impact' }],
        [{ t: 0.500, pos: [0, 0, 0], impulse: 2.0, kind: 'impact' }],
        { sigmaTime: 0.005, sigmaPos: 0.01, sigmaImpulse: 0.1 }
    );
    assert.equal(cRes.breakdown.matchedEvents, 1);
    assert.equal(cRes.breakdown.unmatchedEvents, 0);
    assert.ok(Math.abs(cRes.breakdown.meanTimeErrorS - 0.005) < 1e-12);

    // 7. Pure-JS Radix-2 FFT + spectral acoustic residual (peak frequency + exponential decay)
    const sampleRate = 8192;
    const N = 2048;
    const synthDampedSine = (freqHz, decayRate) => {
        const buf = new Float64Array(N);
        for (let i = 0; i < N; i++) {
            const t = i / sampleRate;
            buf[i] = Math.exp(-decayRate * t) * Math.sin(2 * Math.PI * freqHz * t);
        }
        return buf;
    };
    const obsAudio = synthDampedSine(440.0, 6.0);
    const simAudioClose = synthDampedSine(440.0, 6.0);
    const simAudioShifted = synthDampedSine(485.0, 14.0);

    const specObs = computePowerSpectrum(obsAudio, sampleRate, { minFreqHz: 50, maxFreqHz: 2000, numPeaks: 1 });
    assert.ok(Math.abs(specObs.peaks[0].freq - 440.0) < 1.0, `Expected ~440 Hz peak, got ${specObs.peaks[0].freq}`);
    assert.ok(Math.abs(specObs.decayRate - 6.0) < 0.5, `Expected ~6.0 s^-1 decay, got ${specObs.decayRate}`);

    const acExact = spectralAcousticResidual(simAudioClose, obsAudio, { sampleRate, sigmaFreqHz: 5, sigmaDb: 3, sigmaDecay: 0.5, numPeaks: 1 });
    const acShifted = spectralAcousticResidual(simAudioShifted, obsAudio, { sampleRate, sigmaFreqHz: 5, sigmaDb: 3, sigmaDecay: 0.5, numPeaks: 1 });
    assert.ok(acExact.weightedLoss < 1e-10);
    assert.ok(acShifted.weightedLoss > 50);
    assert.ok(Math.abs(acShifted.breakdown.peakFreqErrorsHz[0] - 45.0) < 2.0);
    assert.ok(acShifted.breakdown.decayError > 6.0);

    // 8. Discrete event order residual (Levenshtein + timestamps)
    const evOrder = discreteEventOrderResidual(
        [{ type: 'contact', t: 0.10 }, { type: 'slip', t: 0.25 }, { type: 'latch', t: 0.42 }],
        [{ type: 'contact', t: 0.10 }, { type: 'latch', t: 0.40 }],
        { sigmaTime: 0.02 }
    );
    assert.equal(evOrder.breakdown.editDistance, 1);
    assert.equal(evOrder.breakdown.matchedCount, 2);
    assert.ok(Math.abs(evOrder.breakdown.meanTimeErrorS - 0.01) < 1e-12);

    // 9. MultimodalObjective per-modality breakdown + prior regularization
    const reg = new PhysicalParameterRegistry([
        { id: 'k', domain: PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, units: 'N/m', value: 100, bounds: [10, 500], prior: { type: 'gaussian', mean: 100, std: 10 } },
    ]);
    const obj = new MultimodalObjective({
        registry: reg,
        priorLambda: 0.5,
        terms: [
            { id: 'pose', modality: MODALITIES.OBJECT_POSE, weight: 2.0, evaluator: () => se3Quarter },
            { id: 'audio', modality: MODALITIES.AUDIO, weight: 1.0, evaluator: () => acShifted },
        ],
    });
    const out = obj.evaluate({}, { k: 110 });
    assert.ok(out.byModality.pose && out.byModality.audio);
    assert.ok(Math.abs(out.priorPenalty - 0.25) < 1e-12);
    assert.ok(out.residualVector.length >= 6);
    assert.ok(Math.abs(out.totalLoss - (out.dataLoss + out.priorPenalty)) < 1e-12);
});

// ===========================================================================
// 3. Forward-Mode AD & Dynamics-Aware Optimizer Selection Tests
// ===========================================================================

test('forwardAD exactness vs analytical derivative & selectOptimizerForDynamics', () => {
    // Smooth Stribeck constitutive curve: mu(v; mu_s, mu_d, v_s) = mu_d + (mu_s - mu_d) * exp(-(v/v_s)^2)
    const v = 0.03;
    const stribeckDual = ([muS, muD, vS]) => {
        const ratio = DualMath.div(v, vS);
        const decay = DualMath.exp(DualMath.neg(DualMath.pow(ratio, 2)));
        return DualMath.add(muD, DualMath.mul(DualMath.sub(muS, muD), decay));
    };

    const muS0 = 0.45, muD0 = 0.28, vS0 = 0.025;
    const ad = forwardAD(stribeckDual, [muS0, muD0, vS0]);
    assert.equal(ad.autodiffSupported, true);

    // Analytical partial derivatives
    const r = v / vS0;
    const e = Math.exp(-r * r);
    const exactVal = muD0 + (muS0 - muD0) * e;
    const dMuS = e;
    const dMuD = 1 - e;
    const dVs = (muS0 - muD0) * e * (2 * v * v) / (vS0 * vS0 * vS0);

    assert.ok(Math.abs(ad.value - exactVal) < 1e-14);
    assert.ok(Math.abs(ad.gradient[0] - dMuS) < 1e-14);
    assert.ok(Math.abs(ad.gradient[1] - dMuD) < 1e-14);
    assert.ok(Math.abs(ad.gradient[2] - dVs) < 1e-13);

    // Vector Jacobian exactness
    const vecFn = ([a, b]) => [
        DualMath.add(DualMath.mul(a, DualMath.sin(b)), DualMath.pow(b, 2)),
        DualMath.exp(DualMath.mul(a, b)),
    ];
    const adVec = forwardAD(vecFn, [1.5, 0.7]);
    assert.ok(Math.abs(adVec.jacobian[0][0] - Math.sin(0.7)) < 1e-14);
    assert.ok(Math.abs(adVec.jacobian[0][1] - (1.5 * Math.cos(0.7) + 1.4)) < 1e-14);
    assert.ok(Math.abs(adVec.jacobian[1][0] - 0.7 * Math.exp(1.05)) < 1e-13);
    assert.ok(Math.abs(adVec.jacobian[1][1] - 1.5 * Math.exp(1.05)) < 1e-13);

    // Dynamics-aware optimizer selection (never assumes Rapier/discontinuous contact is differentiable!)
    const selContact = selectOptimizerForDynamics({
        hasDiscontinuousContact: true,
        smoothConstitutive: false,
        autodiffSupported: true, // even if caller naively passes true, discontinuous contact disables it!
        paramCount: 3,
    });
    assert.equal(selContact.autodiffSupported, false);
    assert.equal(selContact.jacobianMode, 'derivative_free');
    assert.equal(selContact.optimizer, 'nelder_mead');

    const selSmoothAD = selectOptimizerForDynamics({
        hasDiscontinuousContact: false,
        smoothConstitutive: true,
        autodiffSupported: true,
        paramCount: 4,
    });
    assert.equal(selSmoothAD.optimizer, 'bounded_lm');
    assert.equal(selSmoothAD.jacobianMode, 'forward_ad');
    assert.equal(selSmoothAD.autodiffSupported, true);

    const selMultiFid = selectOptimizerForDynamics({
        hasDiscontinuousContact: true,
        hasMultiFidelity: true,
        paramCount: 6,
    });
    assert.equal(selMultiFid.optimizer, 'coarse_to_fine');
});

// ===========================================================================
// 4. Identifiability & Degeneracy Breaking (Free Oscillation vs Static Load)
// ===========================================================================

test('analyzeIdentifiability: detects k/m degeneracy in free oscillation and breaks degeneracy with static load', () => {
    // Free harmonic oscillation: x(t) = x0 * cos(sqrt(k / m) * t)
    // Only the ratio k/m enters x(t), so individual k and m are strictly collinear/degenerate!
    const kTrue = 200.0; // N/m
    const mTrue = 2.0;   // kg
    const x0 = 0.1;      // m
    const sigmaX = 0.002;

    const times = Array.from({ length: 25 }, (_, i) => 0.04 * (i + 1));

    const freeOscDual = ([k, m]) => {
        const omega = DualMath.sqrt(DualMath.div(k, m));
        return times.map(t => DualMath.div(DualMath.mul(x0, DualMath.cos(DualMath.mul(omega, t))), sigmaX));
    };

    const adFree = forwardAD(freeOscDual, [kTrue, mTrue]);
    const idFree = analyzeIdentifiability({
        jacobian: adFree.jacobian,
        paramIds: ['k', 'm'],
        conditionThreshold: 1e6,
    });

    assert.equal(idFree.isFullRank, false);
    assert.equal(idFree.degenerateDirections.length, 1);
    assert.ok(idFree.conditionNumber > 1e8, `Expected huge condition number, got ${idFree.conditionNumber}`);
    assert.equal(idFree.statusByParam.k, IDENTIFIABILITY_STATUS.DEGENERATE);
    assert.equal(idFree.statusByParam.m, IDENTIFIABILITY_STATUS.DEGENERATE);

    // Null direction must be parallel to [k, m] (simultaneous scaling of k and m preserves k/m)
    const nullVec = idFree.degenerateDirections[0].eigenvector;
    const expectedRatio = kTrue / mTrue;
    assert.ok(Math.abs(Math.abs(nullVec[0] / nullVec[1]) - expectedRatio) < 1e-4);

    // Now add a known static load F_load = 20 N: static deflection x_eq = F_load / k
    // This depends ONLY on k and NOT on m, breaking the k/m degeneracy!
    const fLoad = 20.0;
    const sigmaEq = 0.001;
    const withStaticLoadDual = ([k, m]) => [
        ...freeOscDual([k, m]),
        DualMath.div(DualMath.div(fLoad, k), sigmaEq),
    ];

    const adLoaded = forwardAD(withStaticLoadDual, [kTrue, mTrue]);
    const idLoaded = analyzeIdentifiability({
        jacobian: adLoaded.jacobian,
        paramIds: ['k', 'm'],
        conditionThreshold: 1e6,
    });

    assert.equal(idLoaded.isFullRank, true);
    assert.equal(idLoaded.degenerateDirections.length, 0);
    assert.ok(idLoaded.normalizedConditionNumber < 100);
    assert.equal(idLoaded.statusByParam.k, IDENTIFIABILITY_STATUS.IDENTIFIED);
    assert.equal(idLoaded.statusByParam.m, IDENTIFIABILITY_STATUS.IDENTIFIED);
});

// ===========================================================================
// 5. All 7 Optimizers + Snapshot Integrity + Batch Evaluation Tests
// ===========================================================================

test('InversePhysicsEngine: snapshot rollback integrity, batch eval, bounded_lm (AD & FD), nelder_mead, cma_es, coarse_to_fine, multi_start, bayesian_mcmc & ensemble_kalman', () => {
    // --- A. Authoritative state isolation via snapshot rollback ---
    const mockEngine = { step: 5, state: { x: 1.25, v: -0.5 }, mutated: false };
    const snapshotAdapter = {
        engine: mockEngine,
        snapshotOf: e => ({ step: e.step, state: { ...e.state }, mutated: e.mutated }),
        loadSnapshot: (e, snap) => {
            e.step = snap.step;
            e.state = { ...snap.state };
            e.mutated = snap.mutated;
        },
    };
    const engWithSnap = new InversePhysicsEngine({ snapshotAdapter, seed: 7 });
    const beforeSnap = snapshotAdapter.snapshotOf(mockEngine);
    const batchOut = engWithSnap.evaluateBatch([[1], [2], [3]], (cand, e) => {
        e.step += 100;
        e.state.x = cand[0] * 10;
        e.mutated = true;
        return (cand[0] - 2) * (cand[0] - 2);
    });
    assert.equal(batchOut.bestIndex, 1);
    assert.equal(batchOut.evaluationCount, 3);
    const afterSnap = snapshotAdapter.snapshotOf(mockEngine);
    assert.equal(engWithSnap.assertStateIntegrity(beforeSnap, afterSnap).intact, true);
    assert.equal(mockEngine.step, 5);
    assert.equal(mockEngine.state.x, 1.25);

    const engine = new InversePhysicsEngine({ seed: 12345 });

    // --- B. bounded_lm with forwardAD on smooth damped modal oscillator ---
    // y(t) = exp(-zeta * omega * t) * cos(omega * sqrt(1 - zeta^2) * t)
    const omegaTrue = 18.5;
    const zetaTrue = 0.08;
    const tSamples = Array.from({ length: 40 }, (_, i) => i * 0.02);
    const sigmaY = 0.01;
    const yObs = tSamples.map(t => Math.exp(-zetaTrue * omegaTrue * t) * Math.cos(omegaTrue * Math.sqrt(1 - zetaTrue * zetaTrue) * t));

    const modalResidualAD = ([omega, zeta]) => {
        const omD = DualMath.mul(omega, DualMath.sqrt(DualMath.sub(1.0, DualMath.pow(zeta, 2))));
        return tSamples.map((t, idx) => {
            const env = DualMath.exp(DualMath.neg(DualMath.mul(DualMath.mul(zeta, omega), t)));
            const pred = DualMath.mul(env, DualMath.cos(DualMath.mul(omD, t)));
            return DualMath.div(DualMath.sub(pred, yObs[idx]), sigmaY);
        });
    };

    const lmAD = engine.runBoundedLM({
        autodiffResidualFn: modalResidualAD,
        paramIds: ['omega', 'zeta'],
        initial: [12.0, 0.25],
        bounds: [[5.0, 40.0], [0.005, 0.5]],
        maxIterations: 60,
    });
    assert.equal(lmAD.autodiffSupported, true);
    assert.ok(Math.abs(lmAD.bestParams.omega - omegaTrue) < 1e-4, `LM AD omega=${lmAD.bestParams.omega}`);
    assert.ok(Math.abs(lmAD.bestParams.zeta - zetaTrue) < 1e-4, `LM AD zeta=${lmAD.bestParams.zeta}`);

    // --- C. bounded_lm with central finite differences (black-box smooth ODE) ---
    const lmFD = engine.runBoundedLM({
        residualFn: ([omega, zeta]) => tSamples.map((t, idx) => {
            const pred = Math.exp(-zeta * omega * t) * Math.cos(omega * Math.sqrt(1 - zeta * zeta) * t);
            return (pred - yObs[idx]) / sigmaY;
        }),
        paramIds: ['omega', 'zeta'],
        initial: [13.0, 0.22],
        bounds: [[5.0, 40.0], [0.005, 0.5]],
    });
    assert.equal(lmFD.autodiffSupported, false);
    assert.ok(Math.abs(lmFD.bestParams.omega - omegaTrue) < 1e-3);
    assert.ok(Math.abs(lmFD.bestParams.zeta - zetaTrue) < 1e-3);

    // --- D. Discontinuous stick-slip Coulomb/Stribeck contact model for Nelder-Mead & CMA-ES ---
    // A 1 kg block pushed by a ramped force F(t) across a surface with Stribeck friction (muStatic, muDynamic)
    const stribeck = new StribeckFrictionModel();
    const simulateStickSlip = (muStatic, muDynamic, dt = 0.005) => {
        const matA = { muStatic, muDynamic, stribeckVel: 0.03, adhesionN: 0.0, wearCoeff: 0 };
        const matB = { muStatic, muDynamic, stribeckVel: 0.03, adhesionN: 0.0, wearCoeff: 0 };
        const mass = 1.0;
        const Fn = mass * 9.80665;
        let x = 0;
        let v = 0;
        const nSteps = Math.round(1.0 / dt);
        const stride = Math.max(1, Math.round(0.05 / dt));
        const trace = [];
        for (let s = 0; s < nSteps; s++) {
            const t = s * dt;
            const fApp = 7.0 * t; // ramps from 0 to 7 N -> breaks static friction around t ~ muStatic*9.81/7
            const fric = stribeck.compute(Fn, [v, 0], matA, matB, { appliedTangentialForce: [fApp, 0] });
            const fNet = fApp + fric.fx;
            let nextV = v + (fNet / mass) * dt;
            // Discontinuous stick clamp if crossing zero under static friction
            if (Math.abs(v) < 1e-5 && Math.abs(fApp) <= muStatic * Fn) {
                nextV = 0;
            } else if (v > 0 && nextV < 0) {
                nextV = 0;
            }
            v = nextV;
            x += v * dt;
            if (s % stride === 0) trace.push(x);
        }
        return trace;
    };

    const muSTrue = 0.48;
    const muDTrue = 0.24;
    const obsStickSlip = simulateStickSlip(muSTrue, muDTrue, 0.005);
    const stickSlipObj = ([muS, muD], dt = 0.005) => {
        const effMuS = Math.max(muS, muD);
        const pred = simulateStickSlip(effMuS, muD, dt);
        let loss = 0;
        for (let i = 0; i < obsStickSlip.length; i++) {
            const r = (pred[i] - obsStickSlip[i]) / 0.005;
            loss += 0.5 * r * r;
        }
        if (muS < muD) loss += 1e4 * (muD - muS) * (muD - muS);
        return loss;
    };

    const nmRes = engine.runNelderMead({
        objectiveFn: v => stickSlipObj(v, 0.005),
        paramIds: ['muStatic', 'muDynamic'],
        initial: [0.35, 0.15],
        bounds: [[0.10, 0.85], [0.05, 0.70]],
        maxIterations: 250,
    });
    assert.ok(Math.abs(nmRes.bestParams.muStatic - muSTrue) < 0.02, `NM muStatic=${nmRes.bestParams.muStatic}`);
    assert.ok(Math.abs(nmRes.bestParams.muDynamic - muDTrue) < 0.02, `NM muDynamic=${nmRes.bestParams.muDynamic}`);

    const cmaRes1 = engine.runCmaEs({
        objectiveFn: v => stickSlipObj(v, 0.005),
        paramIds: ['muStatic', 'muDynamic'],
        initial: [0.30, 0.35],
        bounds: [[0.10, 0.85], [0.05, 0.70]],
        seed: 77,
        maxGenerations: 60,
    });
    const cmaRes2 = engine.runCmaEs({
        objectiveFn: v => stickSlipObj(v, 0.005),
        paramIds: ['muStatic', 'muDynamic'],
        initial: [0.30, 0.35],
        bounds: [[0.10, 0.85], [0.05, 0.70]],
        seed: 77,
        maxGenerations: 60,
    });
    // Exact determinism with identical seed
    assert.deepEqual(cmaRes1.bestVector, cmaRes2.bestVector);
    assert.ok(Math.abs(cmaRes1.bestParams.muStatic - muSTrue) < 0.02, `CMA muStatic=${cmaRes1.bestParams.muStatic}`);
    assert.ok(Math.abs(cmaRes1.bestParams.muDynamic - muDTrue) < 0.02, `CMA muDynamic=${cmaRes1.bestParams.muDynamic}`);

    // --- E. Two-tier multi-fidelity coarse_to_fine ---
    const c2fRes = engine.runCoarseToFine({
        coarseObjectiveFn: v => stickSlipObj(v, 0.02), // 4x coarser timestep
        fineObjectiveFn: v => stickSlipObj(v, 0.005),  // high-fidelity timestep
        coarseMethod: 'cma_es',
        fineMethod: 'nelder_mead',
        coarseOptions: { maxGenerations: 25 },
        fineOptions: { maxIterations: 150, stepFraction: 0.05 },
        paramIds: ['muStatic', 'muDynamic'],
        initial: [0.65, 0.45],
        bounds: [[0.10, 0.85], [0.05, 0.70]],
        seed: 99,
    });
    assert.ok(Math.abs(c2fRes.bestParams.muStatic - muSTrue) < 0.02, `C2F muStatic=${c2fRes.bestParams.muStatic}`);
    assert.ok(Math.abs(c2fRes.bestParams.muDynamic - muDTrue) < 0.02, `C2F muDynamic=${c2fRes.bestParams.muDynamic}`);
    assert.ok(c2fRes.stageSummary.coarseEvaluations > 0 && c2fRes.stageSummary.fineEvaluations > 0);

    // --- F. Latin-Hypercube multi_start finding distinct local modes ---
    // Double-well objective with local minimum at x = 0.2 (loss = 0.5) and global minimum at x = 0.8 (loss = 0.0)
    const doubleWell = ([x]) => {
        const g1 = Math.exp(-35 * (x - 0.2) * (x - 0.2));
        const g2 = Math.exp(-35 * (x - 0.8) * (x - 0.8));
        return 1.5 - 1.0 * g1 - 1.5 * g2;
    };
    const msRes = engine.runMultiStart({
        objectiveFn: doubleWell,
        localMethod: 'nelder_mead',
        paramIds: ['x'],
        bounds: [[0.0, 1.0]],
        numStarts: 10,
        seed: 123,
    });
    assert.ok(msRes.modes.length >= 2, `Expected >=2 modes, found ${msRes.modes.length}`);
    assert.ok(Math.abs(msRes.bestParams.x - 0.8) < 1e-3, `Expected global opt 0.8, got ${msRes.bestParams.x}`);

    // --- G. Bayesian MCMC (Laplace init + Metropolis-Hastings posterior sampling) ---
    // Recover spring stiffness k & damping c from noisy impulse-response measurements
    const rngNoise = makeSeededRng(2026);
    const kTrue = 50.0;
    const cTrue = 1.5;
    const tGrid = Array.from({ length: 30 }, (_, i) => (i + 1) * 0.05);
    const obsSig = 0.02;
    const evalOsc = (k, c, t) => {
        const w0 = Math.sqrt(k);
        const z = c / (2 * w0);
        const wd = w0 * Math.sqrt(Math.max(1e-6, 1 - z * z));
        return Math.exp(-z * w0 * t) * Math.sin(wd * t);
    };
    const noisyObs = tGrid.map(t => evalOsc(kTrue, cTrue, t) + obsSig * rngNoise.gaussian());

    const mcmcReg = new PhysicalParameterRegistry([
        { id: 'k', domain: PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, units: 'N/m', value: 40, bounds: [10, 120], prior: { type: 'gaussian', mean: 50, std: 25 } },
        { id: 'c', domain: PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY, units: 'N*s/m', value: 2.5, bounds: [0.1, 8.0], prior: { type: 'gaussian', mean: 2.0, std: 2.0 } },
    ]);
    const mcmcEngine = new InversePhysicsEngine({ registry: mcmcReg, seed: 314 });
    const mcmcRes = mcmcEngine.runBayesianMCMC({
        residualFn: ([k, c]) => tGrid.map((t, i) => (evalOsc(k, c, t) - noisyObs[i]) / obsSig),
        paramIds: ['k', 'c'],
        numSamples: 600,
        burnIn: 250,
        seed: 314,
    });
    assert.equal(mcmcRes.samples.length, 600);
    assert.ok(mcmcRes.acceptanceRate > 0.1 && mcmcRes.acceptanceRate < 0.9, `Acceptance rate=${mcmcRes.acceptanceRate}`);
    assert.ok(Math.abs(mcmcRes.meanParams.k - kTrue) < 3.0, `MCMC k=${mcmcRes.meanParams.k}`);
    assert.ok(Math.abs(mcmcRes.meanParams.c - cTrue) < 0.3, `MCMC c=${mcmcRes.meanParams.c}`);
    // 95% credible intervals should cover ground truth
    const ciK = mcmcRes.credibleIntervals95.k;
    const ciC = mcmcRes.credibleIntervals95.c;
    assert.ok(ciK[0] <= kTrue + 1.0 && ciK[1] >= kTrue - 1.0, `CI k=[${ciK}]`);
    assert.ok(ciC[0] <= cTrue + 0.15 && ciC[1] >= cTrue - 0.15, `CI c=[${ciC}]`);

    // --- H. Ensemble Kalman Inversion (EKI) ---
    const ekiRes = mcmcEngine.runEnsembleKalman({
        residualFn: ([k, c]) => tGrid.map((t, i) => (evalOsc(k, c, t) - noisyObs[i]) / obsSig),
        paramIds: ['k', 'c'],
        initial: [35.0, 3.0],
        ensembleSize: 32,
        maxIterations: 20,
        seed: 555,
    });
    assert.ok(Math.abs(ekiRes.bestParams.k - kTrue) < 3.0, `EKI k=${ekiRes.bestParams.k}`);
    assert.ok(Math.abs(ekiRes.bestParams.c - cTrue) < 0.3, `EKI c=${ekiRes.bestParams.c}`);
    assert.equal(ekiRes.ensembleCovariance.length, 2);
});

// ===========================================================================
// 6. IndependentEvaluator Tests (Anti-Leakage & Recovery vs Held-Out Separation)
// ===========================================================================

test('IndependentEvaluator: strictly refuses training-set reuse & separates synthetic recovery vs held-out predictive error', () => {
    const trainCase = {
        id: 'train_drop_1',
        excitation: { forceN: 10, durationS: 0.5 },
        initialConditions: { x0: 0.0, v0: 0.0 },
        contactLocations: [[0, 0, 0]],
        observations: [0.0, 0.12, 0.25],
    };

    const heldOutCase = {
        id: 'val_unseen_ramp',
        excitation: { forceN: 18, durationS: 0.8 },
        initialConditions: { x0: 0.05, v0: -0.2 },
        contactLocations: [[0.5, 0.2, 0]],
        observations: [0.05, 0.20, 0.44],
    };

    const evaluator = new IndependentEvaluator({ trainingCases: [trainCase] });

    const forwardModel = (params, vc) => {
        const k = params.k;
        const scale = vc.excitation.forceN / k;
        return [
            vc.initialConditions.x0,
            vc.initialConditions.x0 + 0.5 * scale,
            vc.initialConditions.x0 + 1.3 * scale,
        ];
    };

    const objectiveFactory = vc => simOut => {
        let loss = 0;
        for (let i = 0; i < vc.observations.length; i++) {
            const r = (simOut[i] - vc.observations[i]) / 0.02;
            loss += 0.5 * r * r;
        }
        return { totalLoss: loss, dataLoss: loss };
    };

    // 1. MUST refuse self-referential evaluation when validation case shares training fingerprint!
    assert.throws(() => {
        evaluator.evaluate({
            estimatedParams: { k: 60 },
            validationCases: [{ ...trainCase, id: 'disguised_duplicate' }],
            forwardModel,
            objectiveFactory,
        });
    }, /Self-referential evaluation refused/);

    // 2. Clean held-out evaluation WITH synthetic ground truth (explicitly tagged 'synthetic_recovery')
    const synthReport = evaluator.evaluate({
        estimatedParams: { k: 59.5 },
        groundTruthParams: { k: 60.0 },
        posteriorStd: { k: 1.0 },
        validationCases: [heldOutCase],
        forwardModel,
        objectiveFactory,
        predictiveErrorThreshold: 5.0,
        recoveryRelErrorThreshold: 0.05,
    });
    assert.equal(synthReport.evaluationKind, 'synthetic_recovery');
    assert.equal(synthReport.parameterRecoveryError.evaluationKind, 'synthetic_recovery');
    assert.ok(synthReport.parameterRecoveryError.maxRelativeError < 0.01);
    assert.equal(synthReport.parameterRecoveryError.coverage2Sigma, 1.0);
    assert.equal(synthReport.heldOutPredictiveError.perCase.length, 1);
    assert.equal(synthReport.passed, true);

    // 3. Real-world held-out evaluation WITHOUT ground truth (parameterRecoveryError is null) + negative result flagging
    const degenerateReport = analyzeIdentifiability({
        jacobian: [[1, 1], [2, 2], [3, 3]],
        paramIds: ['a', 'b'],
    });
    const realReport = evaluator.evaluate({
        estimatedParams: { k: 20.0 }, // intentionally bad estimate to trigger predictive failure flag
        validationCases: [heldOutCase],
        forwardModel,
        objectiveFactory,
        identifiabilityReport: degenerateReport,
        predictiveErrorThreshold: 1.0,
    });
    assert.equal(realReport.evaluationKind, 'held_out_predictive');
    assert.equal(realReport.parameterRecoveryError, null);
    assert.equal(realReport.passed, false);
    assert.ok(realReport.failureFlags.includes('held_out_predictive_threshold_exceeded'));
    assert.ok(realReport.failureFlags.includes('non_identifiable_or_degenerate_parameters'));
    assert.ok(realReport.negativeResults.length >= 2);
});

// ===========================================================================
// 7. End-to-End Modal Acoustics + Edge-Case Coverage Tests
// ===========================================================================

test('End-to-end modal acoustics identification: recover Youngs modulus E and loss factor eta from cantilever beam audio', () => {
    const sampleRate = 8192;
    const nSamples = 2048;
    const geom = { length: 0.25, area: 1e-4, inertia: 8.333333e-10, density: 2700, nModes: 2, boundary: 'cantilever' };

    const synthesizeBeamAudio = (E, eta) => {
        const modes = beamModes({ ...geom, youngsModulus: E, lossFactor: eta });
        const buf = new Float64Array(nSamples);
        for (let i = 0; i < nSamples; i++) {
            const t = i / sampleRate;
            // Dominant fundamental cantilever mode
            const m0 = modes[0];
            buf[i] = Math.exp(-m0.decayRate * t) * Math.sin(2 * Math.PI * m0.freq * t);
        }
        return buf;
    };

    const trueE = 68.9e9; // Aluminum 6061 (Pa)
    const trueEta = 0.006;
    const obsAudio = synthesizeBeamAudio(trueE, trueEta);

    const reg = new PhysicalParameterRegistry([
        {
            id: 'materials.beam.youngsModulus',
            path: 'materials.beam.youngsModulus',
            domain: PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY,
            units: 'Pa',
            value: 52e9,
            bounds: [20e9, 120e9],
        },
        {
            id: 'materials.beam.lossFactor',
            path: 'materials.beam.lossFactor',
            domain: PARAMETER_DOMAINS.STRUCTURAL_ELASTICITY,
            units: '1',
            value: 0.015,
            bounds: [0.001, 0.05],
        },
    ]);

    const engine = new InversePhysicsEngine({ registry: reg, seed: 404 });
    const res = engine.solve({
        method: 'nelder_mead',
        objectiveFn: ([E, eta]) => {
            const simAudio = synthesizeBeamAudio(E, eta);
            return spectralAcousticResidual(simAudio, obsAudio, {
                sampleRate,
                sigmaFreqHz: 1.0,
                sigmaDb: 2.0,
                sigmaDecay: 0.2,
                minFreqHz: 30,
                maxFreqHz: 1500,
                numPeaks: 1,
            }).weightedLoss;
        },
        maxIterations: 200,
    });

    const relErrE = Math.abs(res.bestParams['materials.beam.youngsModulus'] - trueE) / trueE;
    const relErrEta = Math.abs(res.bestParams['materials.beam.lossFactor'] - trueEta) / trueEta;
    assert.ok(relErrE < 0.02, `Expected E within 2%, got relErr=${relErrE}`);
    assert.ok(relErrEta < 0.15, `Expected eta within 15%, got relErr=${relErrEta}`);
});

test('Edge cases: alignTimeSeries maxGap/missing, 180-deg SE(3) geodesic, 2D mask auto-Chamfer, fresh-engine snapshot isolation & contamination guard', () => {
    // 1. alignTimeSeries maxGap, missing & out-of-range
    const sim = [{ t: 0.0, value: 0 }, { t: 0.1, value: 1 }, { t: 0.6, value: 6 }];
    const obs = [
        { t: -0.1, value: 0 },        // out of range
        { t: 0.05, value: 0.5 },      // gap 0.1 <= 0.2 -> kept
        { t: 0.3, value: 3.0 },       // gap 0.5 > 0.2 -> dropped
        { t: 0.08, missing: true },   // missing -> dropped
    ];
    const aligned = alignTimeSeries(sim, obs, { maxGap: 0.2 });
    assert.equal(aligned.pairs.length, 1);
    assert.equal(aligned.stats.outOfRangeCount, 1);
    assert.equal(aligned.stats.gapExceededCount, 1);
    assert.equal(aligned.stats.missingCount, 1);

    // 2. Exact 180-degree SO(3) geodesic rotation
    const se3Pi = se3PoseResidual([0, 0, 0], [0, 0, 1, 0], [0, 0, 0], [0, 0, 0, 1], { sigmaPos: 0.01, sigmaRot: 0.1 });
    assert.ok(Math.abs(se3Pi.breakdown.rotationErrorRad - Math.PI) < 1e-12);

    // 3. 2D binary mask auto-boundary Chamfer + IoU
    const maskA = [
        [0, 0, 0, 0],
        [0, 1, 1, 0],
        [0, 1, 1, 0],
        [0, 0, 0, 0],
    ];
    const maskB = [
        [0, 0, 0, 0],
        [0, 0, 1, 1],
        [0, 0, 1, 1],
        [0, 0, 0, 0],
    ];
    const sil2D = silhouetteGeometryResidual(maskA, maskB, { sigmaIoU: 0.1, sigmaChamfer: 1.0 });
    assert.ok(Math.abs(sil2D.breakdown.iou - 2 / 6) < 1e-12);
    assert.ok(sil2D.breakdown.chamferDistance > 0 && sil2D.breakdown.chamferDistance <= 1.0);

    // 4. Fresh-engine snapshot isolation (sim-snapshot.js loadSnapshot contract) + contamination detection
    const authoritative = { steps: 10, energy: 42.0 };
    const engine = new InversePhysicsEngine({
        snapshotAdapter: {
            engine: authoritative,
            snapshotOf: e => ({ steps: e.steps, energy: e.energy }),
            createEngine: () => ({ steps: 0, energy: 0 }),
            loadSnapshot: (fresh, snap) => {
                if (fresh.steps !== 0) throw new Error('a snapshot loads into a fresh engine');
                fresh.steps = snap.steps;
                fresh.energy = snap.energy;
            },
        },
    });
    const out = engine.runIsolatedEvaluation((cand, fresh) => {
        fresh.steps += 50;
        fresh.energy = cand[0];
        return fresh.energy;
    }, [99.0]);
    assert.equal(out, 99.0);
    assert.equal(authoritative.steps, 10);
    assert.equal(authoritative.energy, 42.0);

    // Verify assertStateIntegrity throws if authoritative state was contaminated
    assert.throws(() => {
        engine.assertStateIntegrity({ steps: 10, energy: 42.0 }, { steps: 11, energy: 42.0 });
    }, /State integrity violation/);
});

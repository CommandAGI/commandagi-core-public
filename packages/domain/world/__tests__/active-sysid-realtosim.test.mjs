import test from 'node:test';
import assert from 'node:assert/strict';

import {
    EXPERIMENT_FAMILIES,
    EXECUTION_MODES,
    EVIDENCE_KINDS,
    computeFisherEIG,
    computeEnsembleEIG,
    computeModelDisagreementEIG,
    computeStateActionCoverageBonus,
    proposeStandardExperiments,
    ActiveSysIdPlanner,
    ExperimentExecutor,
} from '../active-sysid.js';

import {
    MCAP_MAGIC,
    MCAP_OPCODES,
    encodeMcapBuffer,
    parseMcapBuffer,
    importLeRobotEpisode,
    importTimestampedStream,
    PERCEPTION_STAGES,
    PerceptionRegistry,
    inferArticulationFromTrajectory,
    inferContactsFromTrajectory,
    inferMultiviewBounds,
    RealToSimPipeline,
} from '../real-to-sim.js';

import { validateSim } from '../sim.js';
import { StribeckFrictionModel } from '../physical-mechanics.js';
import { auditPhysicalIntegrity } from '../physical-integrity-audit.js';

// Deterministic PRNG for reproducible noisy pose tests
function makeSeededRng(seed = 1337) {
    let s = seed | 0;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function gaussianNoise(rng, std) {
    const u1 = Math.max(1e-12, rng());
    const u2 = rng();
    return std * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function axisAngleToQuat(axis, angle) {
    const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
    const ux = axis[0] / len, uy = axis[1] / len, uz = axis[2] / len;
    const s = Math.sin(angle * 0.5);
    return [ux * s, uy * s, uz * s, Math.cos(angle * 0.5)];
}

function quatMul(a, b) {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
}

function rotateVecByQuat(q, v) {
    const [qx, qy, qz, qw] = q;
    const [vx, vy, vz] = v;
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ];
}

// ===========================================================================
// SECTION 6 TESTS — ACTIVE SYSTEM IDENTIFICATION (`active-sysid.js`)
// ===========================================================================

test('EXPERIMENT_FAMILIES and EXECUTION_MODES expose all 8 mandated families and 3 modes', () => {
    const expectedFamilies = [
        'impact_modal_excitation',
        'controlled_load_stiffness',
        'stribeck_sliding_sweep',
        'joint_excitation_chirp',
        'articulated_travel_sweep',
        'key_velocity_probe',
        'piano_strike_decay',
        'multiview_camera_capture',
    ];
    assert.ok(Object.isFrozen(EXPERIMENT_FAMILIES));
    assert.deepEqual(Object.keys(EXPERIMENT_FAMILIES), expectedFamilies);
    assert.deepEqual(EXECUTION_MODES, ['simulated', 'recorded_import', 'physical_device']);
    assert.deepEqual(EVIDENCE_KINDS, ['synthetic_recovery', 'empirical_calibration']);

    for (const fam of expectedFamilies) {
        assert.ok(Object.isFrozen(EXPERIMENT_FAMILIES[fam]));
        const proposals = proposeStandardExperiments(fam, { targetId: 'specimen-a', targetPosition: [0.2, 0.1, 0.5] });
        assert.ok(Array.isArray(proposals) && proposals.length >= 2, `Expected >=2 proposals for ${fam}`);
        for (const p of proposals) {
            assert.equal(p.family, fam);
            assert.ok(p.cost.total > 0);
            assert.ok(Array.isArray(p.features) && p.features.length > 0);
        }
    }
});

test('computeFisherEIG matches analytical scalar and 2D matrix formulas exactly', () => {
    // 1. Scalar analytical formula: EIG = 0.5 * ln(1 + sigma_theta^2 * J^2 / sigma_y^2)
    const sigmaThetaSq = 4.0;
    const Jscalar = 3.0;
    const sigmaYSq = 0.5;
    const res1D = computeFisherEIG({
        posteriorCov: [[sigmaThetaSq]],
        jacobian: [[Jscalar]],
        noiseCov: [[sigmaYSq]],
    });
    const expectedEig1D = 0.5 * Math.log(1 + (sigmaThetaSq * Jscalar * Jscalar) / sigmaYSq);
    const expectedPostVar1D = 1 / (1 / sigmaThetaSq + (Jscalar * Jscalar) / sigmaYSq);
    assert.ok(Math.abs(res1D.eigNats - expectedEig1D) < 1e-12, `1D EIG mismatch: ${res1D.eigNats} vs ${expectedEig1D}`);
    assert.ok(Math.abs(res1D.expectedPosteriorCov[0][0] - expectedPostVar1D) < 1e-12);
    assert.ok(Math.abs(res1D.varianceReduction - (sigmaThetaSq - expectedPostVar1D)) < 1e-12);

    // 2. 2D analytical matrix formula: 0.5 * log det(I + Sigma * J^T * R^{-1} * J)
    const Sigma = [
        [2.0, 0.6],
        [0.6, 1.5],
    ];
    const J = [
        [1.0, 0.5],
        [-0.3, 1.2],
    ];
    const R = [
        [0.25, 0.0],
        [0.0, 0.4],
    ];
    const res2D = computeFisherEIG({
        posteriorCov: Sigma,
        jacobian: J,
        noiseCov: R,
        parameterNames: ['stiffness', 'damping'],
    });

    // Exact hand computation for 2x2: F = J^T R^{-1} J
    const invR0 = 1 / R[0][0];
    const invR1 = 1 / R[1][1];
    const F00 = J[0][0] * J[0][0] * invR0 + J[1][0] * J[1][0] * invR1;
    const F01 = J[0][0] * J[0][1] * invR0 + J[1][0] * J[1][1] * invR1;
    const F11 = J[0][1] * J[0][1] * invR0 + J[1][1] * J[1][1] * invR1;
    // M = I + Sigma * F
    const M00 = 1 + Sigma[0][0] * F00 + Sigma[0][1] * F01;
    const M01 = Sigma[0][0] * F01 + Sigma[0][1] * F11;
    const M10 = Sigma[1][0] * F00 + Sigma[1][1] * F01;
    const M11 = 1 + Sigma[1][0] * F01 + Sigma[1][1] * F11;
    const detM = M00 * M11 - M01 * M10;
    const expectedEig2D = 0.5 * Math.log(detM);

    assert.ok(Math.abs(res2D.eigNats - expectedEig2D) < 1e-12, `2D EIG mismatch: ${res2D.eigNats} vs ${expectedEig2D}`);
    assert.ok(res2D.varianceReduction > 0);
    assert.ok(res2D.expectedPosteriorTrace < res2D.priorTrace);
    assert.equal(res2D.targetedDegenerateDirection.dominantParameters[0].name, 'stiffness');
});

test('Fisher EIG & ActiveSysIdPlanner select static load over redundant oscillation when mass and stiffness are collinear', () => {
    // True operating point: m = 2.0 kg, k = 200.0 N/m => omega_0 = sqrt(k/m) = 10 rad/s.
    // Suppose prior measurements ONLY observed natural frequency omega_0 = sqrt(k/m),
    // leaving (m, k) strongly collinear along the ridge v_ridge = [1, 100] / norm (delta_k / delta_m = 100).
    const m0 = 2.0;
    const k0 = 200.0;
    const omega0 = Math.sqrt(k0 / m0); // 10 rad/s
    // Construct ridge & orthogonal unit vectors in normalized parameter space [m, k/100]
    // so both parameters are O(1) and collinearity is crystal clear:
    // theta = [m (kg), k_scaled = k / 100 (100 N/m)], so omega = 10 * sqrt(k_scaled / m)
    const invSqrt2 = Math.SQRT1_2;
    const vRidge = [invSqrt2, invSqrt2];       // along k_scaled = m (constant omega!)
    const vOrtho = [invSqrt2, -invSqrt2];      // across ridge (changes omega!)
    const varRidge = 2.0;                      // huge uncertainty along collinear ridge
    const varOrtho = 0.002;                    // already tightly constrained by prior oscillation test

    const posteriorCov = [
        [varRidge * vRidge[0] * vRidge[0] + varOrtho * vOrtho[0] * vOrtho[0],
            varRidge * vRidge[0] * vRidge[1] + varOrtho * vOrtho[0] * vOrtho[1]],
        [varRidge * vRidge[1] * vRidge[0] + varOrtho * vOrtho[1] * vOrtho[0],
            varRidge * vRidge[1] * vRidge[1] + varOrtho * vOrtho[1] * vOrtho[1]],
    ];

    // Candidate A: Redundant free-oscillation frequency test y = omega = 10 * sqrt(k_scaled / m)
    // d(omega)/d(m) = -omega / (2 m) = -2.5; d(omega)/d(k_scaled) = +omega / (2 k_scaled) = +2.5
    const jOsc = [[-omega0 / (2 * m0), omega0 / (2 * (k0 / 100))]];

    // Candidate B: Static controlled-load deflection test y = F / k = (F / 100) / k_scaled
    // d(y)/d(m) = 0; d(y)/d(k_scaled) = -(F / 100) / k_scaled^2
    const loadN = 40.0;
    const jStatic = [[0.0, -(loadN / 100) / ((k0 / 100) ** 2)]];

    const oscNoiseVar = 0.05 ** 2;     // 0.05 rad/s frequency measurement noise
    const staticNoiseVar = 0.002 ** 2; // 2 mm deflection measurement noise

    const eigOsc = computeFisherEIG({
        posteriorCov,
        jacobian: jOsc,
        noiseCov: [[oscNoiseVar]],
        parameterNames: ['mass_kg', 'stiffness_100nm'],
    });
    const eigStatic = computeFisherEIG({
        posteriorCov,
        jacobian: jStatic,
        noiseCov: [[staticNoiseVar]],
        parameterNames: ['mass_kg', 'stiffness_100nm'],
    });

    assert.ok(
        eigStatic.eigNats > eigOsc.eigNats * 2,
        `Static load EIG (${eigStatic.eigNats}) must dramatically exceed redundant oscillation EIG (${eigOsc.eigNats})`,
    );
    assert.ok(
        eigStatic.targetedDegenerateDirection.varianceReduction >
        eigOsc.targetedDegenerateDirection.varianceReduction * 10,
        'Static load must collapse variance along the collinear mass-stiffness ridge',
    );

    const planner = new ActiveSysIdPlanner();
    const plan = planner.planNextExperiment(
        [
            {
                id: 'redundant-oscillation',
                family: 'impact_modal_excitation',
                label: 'Redundant oscillation frequency probe',
                jacobian: jOsc,
                noiseCov: [[oscNoiseVar]],
                cost: { total: 1.5 },
            },
            {
                id: 'static-load-disambiguate',
                family: 'controlled_load_stiffness',
                label: 'Static controlled-load stiffness probe',
                jacobian: jStatic,
                noiseCov: [[staticNoiseVar]],
                cost: { total: 1.8 },
            },
        ],
        {
            posteriorCov,
            parameterNames: ['mass_kg', 'stiffness_100nm'],
        },
    );

    assert.equal(plan.best.candidateId, 'static-load-disambiguate');
    assert.ok(plan.best.eigPerCost > plan.ranked[1].eigPerCost);
    assert.ok(plan.best.justification.includes('Fisher EIG'));
});

test('computeEnsembleEIG and computeModelDisagreementEIG distinguish Coulomb vs Stribeck friction models', () => {
    const stribeckModel = new StribeckFrictionModel();
    const fn = 10.0;
    const muS = 0.48;
    const muK = 0.30;
    const vs = 0.025;

    // 1. Ensemble EIG across uncertain Stribeck parameters at transition velocity vs high velocity
    const ensemble = [
        { muS: 0.42, muK: 0.28, vs: 0.018 },
        { muS: 0.48, muK: 0.30, vs: 0.025 },
        { muS: 0.55, muK: 0.31, vs: 0.032 },
        { muS: 0.60, muK: 0.29, vs: 0.040 },
    ];
    const evalStribeck = (v, p) => fn * stribeckModel.coefficient(v, p.muS, p.muK, p.vs);

    const ensLowV = computeEnsembleEIG({
        predictedOutputs: ensemble.map(p => evalStribeck(0.01, p)),
        noiseStd: 0.08,
    });
    const ensHighV = computeEnsembleEIG({
        predictedOutputs: ensemble.map(p => evalStribeck(0.5, p)),
        noiseStd: 0.08,
    });
    assert.ok(ensLowV.eigNats > ensHighV.eigNats, 'Transition-regime velocity should yield higher ensemble EIG than pure kinetic regime');
    assert.ok(ensLowV.signalToNoiseRatio > ensHighV.signalToNoiseRatio);

    // 2. Model disagreement EIG: Coulomb (constant mu = muK) vs Stribeck (velocity-weakening)
    const predictCoulomb = v => fn * muK;
    const predictStribeck = v => fn * stribeckModel.coefficient(v, muS, muK, vs);

    const disTransition = computeModelDisagreementEIG({
        modelPredictions: [
            { id: 'coulomb', mean: [predictCoulomb(0.008)] },
            { id: 'stribeck', mean: [predictStribeck(0.008)] },
        ],
        modelPriors: [0.5, 0.5],
        noiseStd: 0.2,
    });

    const disHighSpeed = computeModelDisagreementEIG({
        modelPredictions: [
            { id: 'coulomb', mean: [predictCoulomb(0.5)] },
            { id: 'stribeck', mean: [predictStribeck(0.5)] },
        ],
        modelPriors: [0.5, 0.5],
        noiseStd: 0.2,
    });

    assert.ok(disTransition.eigNats > 0.5, `Expected strong JS disagreement at low speed, got ${disTransition.eigNats}`);
    assert.ok(disTransition.eigNats <= Math.LN2 + 1e-6);
    assert.ok(disHighSpeed.eigNats < 1e-4, `Expected near-zero disagreement at high speed, got ${disHighSpeed.eigNats}`);
    assert.ok(disTransition.pairwiseMahalanobis[0].mahalanobisDistance > 5.0);

    // Planner uses model disagreement to select the transition-speed sweep
    const planner = new ActiveSysIdPlanner();
    const ranked = planner.planNextExperiment(
        [
            { id: 'slide-fast', family: 'stribeck_sliding_sweep', parameters: { velocityMs: 0.5 }, cost: { total: 1.0 } },
            { id: 'slide-transition', family: 'stribeck_sliding_sweep', parameters: { velocityMs: 0.008 }, cost: { total: 1.0 } },
        ],
        {
            noiseStd: 0.2,
            models: [
                { id: 'coulomb', predict: c => [predictCoulomb(c.parameters.velocityMs)] },
                { id: 'stribeck', predict: c => [predictStribeck(c.parameters.velocityMs)] },
            ],
        },
    );
    assert.equal(ranked.best.candidateId, 'slide-transition');
});

test('computeStateActionCoverageBonus scores unexplored regimes higher than observed points', () => {
    const observed = [
        [0.0, 0.0],
        [0.2, 0.1],
    ];
    const emptyBonus = computeStateActionCoverageBonus({ candidateFeatures: [0, 0], observedFeatures: [], lengthscale: 0.5 });
    const nearBonus = computeStateActionCoverageBonus({ candidateFeatures: [0.02, 0.01], observedFeatures: observed, lengthscale: 0.5 });
    const farBonus = computeStateActionCoverageBonus({ candidateFeatures: [2.0, 2.0], observedFeatures: observed, lengthscale: 0.5 });

    assert.equal(emptyBonus.bonus, 1.0);
    assert.ok(nearBonus.bonus < 0.05);
    assert.ok(farBonus.bonus > 0.99);
    assert.ok(farBonus.noveltyScore > nearBonus.noveltyScore);
});

test('ExperimentExecutor enforces strict provenance tags and physical_device safety authorization gate', () => {
    const executor = new ExperimentExecutor();
    const safeExp = proposeStandardExperiments('controlled_load_stiffness', {
        targetId: 'beam-1',
        targetPosition: [0.3, 0.2, 0.6],
        loadLevelsN: [10.0],
    })[0];

    const validAuth = {
        authorizationToken: 'op-signed-token-9841',
        authorizedBy: 'lab-engineer-alice',
        safetyEnvelope: {
            maxForceN: 25.0,
            maxVelocityMs: 0.5,
            workspaceBounds: { min: [-1, -1, 0], max: [1, 1, 1.5] },
            emergencyStopVerified: true,
        },
    };

    // 1. Simulated execution -> synthetic_recovery
    const simRes = executor.execute({ mode: 'simulated', experiment: safeExp });
    assert.equal(simRes.evidenceKind, 'synthetic_recovery');
    assert.equal(simRes.provenance.isSynthetic, true);
    assert.equal(simRes.provenance.isEmpirical, false);

    // 2. Recorded import -> empirical_calibration
    const recRes = executor.execute({
        mode: 'recorded_import',
        experiment: safeExp,
        recordedData: { deflectionM: 0.0042 },
    });
    assert.equal(recRes.evidenceKind, 'empirical_calibration');
    assert.equal(recRes.provenance.isEmpirical, true);

    // 3. Physical device MUST REFUSE missing authorization
    assert.throws(
        () => executor.execute({ mode: 'physical_device', experiment: safeExp }),
        /refused/i,
    );

    // 4. Physical device MUST REFUSE when emergencyStopVerified is false
    assert.throws(
        () => executor.execute({
            mode: 'physical_device',
            experiment: safeExp,
            authorization: {
                ...validAuth,
                safetyEnvelope: { ...validAuth.safetyEnvelope, emergencyStopVerified: false },
            },
        }),
        /emergencyStopVerified/i,
    );

    // 5. Physical device MUST REFUSE when force exceeds maxForceN
    assert.throws(
        () => executor.execute({
            mode: 'physical_device',
            experiment: { ...safeExp, safetyMetrics: { ...safeExp.safetyMetrics, peakForceN: 80.0 } },
            authorization: validAuth,
        }),
        /peak force/i,
    );

    // 6. Physical device MUST REFUSE when velocity exceeds maxVelocityMs
    assert.throws(
        () => executor.execute({
            mode: 'physical_device',
            experiment: { ...safeExp, safetyMetrics: { ...safeExp.safetyMetrics, peakVelocityMs: 2.5 } },
            authorization: validAuth,
        }),
        /peak velocity/i,
    );

    // 7. Physical device MUST REFUSE when position is outside workspaceBounds
    assert.throws(
        () => executor.execute({
            mode: 'physical_device',
            experiment: { ...safeExp, safetyMetrics: { ...safeExp.safetyMetrics, targetPosition: [3.0, 0.2, 0.6] } },
            authorization: validAuth,
        }),
        /workspaceBounds/i,
    );

    // 8. Physical device SUCCEEDS with valid authorization + in-envelope parameters
    const physRes = executor.execute({
        mode: 'physical_device',
        experiment: safeExp,
        authorization: validAuth,
        runner: (exp, ctx) => ({ measuredForceN: exp.parameters.loadN, verifiedBy: ctx.safetyAudit.authorizedBy }),
    });
    assert.equal(physRes.evidenceKind, 'empirical_calibration');
    assert.equal(physRes.provenance.safetyVerified, true);
    assert.equal(physRes.provenance.authorizedBy, 'lab-engineer-alice');
    assert.equal(physRes.result.measuredForceN, 10.0);
});

// ===========================================================================
// SECTION 7 TESTS — REAL-TO-SIM RECONSTRUCTION (`real-to-sim.js`)
// ===========================================================================

test('encodeMcapBuffer and parseMcapBuffer round-trip MCAP v0 binary records with exact magic bytes', () => {
    const buf = encodeMcapBuffer({
        header: { profile: 'commandagi', library: 'commandagi-real-to-sim-test' },
        schemas: [
            {
                id: 1,
                name: 'commandagi.Pose6DoF',
                encoding: 'jsonschema',
                data: JSON.stringify({ type: 'object', properties: { p: { type: 'array' }, q: { type: 'array' } } }),
            },
            {
                id: 2,
                name: 'commandagi.RawForce',
                encoding: 'raw',
                data: new Uint8Array([0x01, 0x02, 0x03, 0x04]),
            },
        ],
        channels: [
            {
                id: 10,
                schemaId: 1,
                topic: '/tracking/drawer/pose',
                messageEncoding: 'json',
                metadata: { frame_id: 'world', hz: '100' },
            },
            {
                id: 20,
                schemaId: 2,
                topic: '/sensors/ft/raw',
                messageEncoding: 'raw',
                metadata: { unit: 'N' },
            },
        ],
        messages: [
            {
                channelId: 10,
                sequence: 0,
                logTime: 1_700_000_000_000_000_000n,
                publishTime: 1_700_000_000_000_000_000n,
                data: { p: [0.1, 0.2, 0.5], q: [0, 0, 0, 1] },
            },
            {
                channelId: 10,
                sequence: 1,
                logTime: 1_700_000_000_010_000_000n,
                publishTime: 1_700_000_000_010_000_000n,
                data: { p: [0.15, 0.2, 0.5], q: [0, 0, 0, 1] },
            },
            {
                channelId: 20,
                sequence: 0,
                logTime: 1_700_000_000_020_000_000n,
                publishTime: 1_700_000_000_020_000_000n,
                data: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
            },
        ],
        footer: { summaryStart: 0n, summaryOffsetStart: 0n, summaryCrc: 0 },
    });

    assert.ok(buf instanceof Uint8Array);
    // Exact 8-byte MCAP v0 header and footer magic: \x89MCAP0\r\n
    assert.deepEqual(Array.from(buf.slice(0, 8)), Array.from(MCAP_MAGIC));
    assert.deepEqual(Array.from(buf.slice(buf.length - 8)), Array.from(MCAP_MAGIC));
    // First record opcode after header magic is HEADER (0x01)
    assert.equal(buf[8], MCAP_OPCODES.HEADER);

    const parsed = parseMcapBuffer(buf);
    assert.equal(parsed.magicValid, true);
    assert.deepEqual(parsed.header, { profile: 'commandagi', library: 'commandagi-real-to-sim-test' });
    assert.equal(parsed.schemas.length, 2);
    assert.equal(parsed.schemas[0].name, 'commandagi.Pose6DoF');
    assert.deepEqual(Array.from(parsed.schemas[1].data), [0x01, 0x02, 0x03, 0x04]);

    assert.equal(parsed.channels.length, 2);
    assert.equal(parsed.channels[0].topic, '/tracking/drawer/pose');
    assert.deepEqual(parsed.channels[0].metadata, { frame_id: 'world', hz: '100' });

    assert.equal(parsed.messages.length, 3);
    assert.equal(parsed.messages[0].topic, '/tracking/drawer/pose');
    assert.equal(parsed.messages[0].logTime, 1_700_000_000_000_000_000n);
    assert.deepEqual(parsed.messages[1].decoded, { p: [0.15, 0.2, 0.5], q: [0, 0, 0, 1] });
    assert.deepEqual(Array.from(parsed.messages[2].data), [0xde, 0xad, 0xbe, 0xef]);
    assert.equal(parsed.footer.summaryCrc, 0);

    // Corrupted magic must throw
    const bad = buf.slice();
    bad[0] = 0x00;
    assert.throws(() => parseMcapBuffer(bad), /magic/i);
});

test('importLeRobotEpisode and importTimestampedStream normalize multi-rate streams with calibration and provenance', () => {
    const lerobotTabular = {
        episode_index: 7,
        task: 'open_cabinet_drawer',
        fps: 50,
        'observation.state': [
            [0.0, 0.1, 0.2],
            [0.05, 0.1, 0.2],
            [0.10, 0.1, 0.2],
        ],
        action: [
            [0.05, 0.0, 0.0],
            [0.05, 0.0, 0.0],
            [0.0, 0.0, 0.0],
        ],
        timestamp: [0.0, 0.02, 0.04],
        frame_index: [0, 1, 2],
        camera_frames: {
            wrist_rgb: ['frame_000.png', 'frame_001.png', 'frame_002.png'],
        },
    };

    const ep = importLeRobotEpisode(lerobotTabular, { sourceUri: 'file:///data/ep007.json' });
    assert.equal(ep.episodeIndex, 7);
    assert.equal(ep.task, 'open_cabinet_drawer');
    assert.equal(ep.frameCount, 3);
    assert.ok(Math.abs(ep.estimatedHz - 50) < 1e-6);
    assert.equal(ep.provenance.evidenceKind, 'empirical_calibration');
    assert.equal(ep.streams.state.sampleCount, 3);
    assert.equal(ep.streams.cameras.wrist_rgb.sampleCount, 3);
    assert.ok(Object.isFrozen(ep));
    assert.ok(Object.isFrozen(ep.streams.state.samples));

    // Timestamped CSV stream with clockOffset calibration
    const csv = [
        'timestamp,fx,fy,fz',
        '10.00,0.1,0.0,9.8',
        '10.01,1.2,0.0,9.8',
        '10.02,2.4,0.0,9.8',
    ].join('\n');

    const ftStream = importTimestampedStream(csv, {
        modality: 'force_torque',
        format: 'csv',
        sensorId: 'wrist-ft-0',
        calibration: {
            clockOffsetS: -10.0,
            extrinsics: { at: [0, 0, 0.08], rot: [0, 0, 0, 1] },
        },
    });
    assert.equal(ftStream.modality, 'force_torque');
    assert.equal(ftStream.sampleCount, 3);
    assert.ok(Math.abs(ftStream.samples[0].t - 0.0) < 1e-9);
    assert.ok(Math.abs(ftStream.samples[2].t - 0.02) < 1e-9);
    assert.ok(Math.abs(ftStream.meanHz - 100) < 1e-6);
    assert.equal(ftStream.samples[2].data.fx, 2.4);
});

test('inferArticulationFromTrajectory accurately recovers prismatic drawer and revolute cabinet door from noisy SE(3) poses', () => {
    const rng = makeSeededRng(2026);

    // 1. Prismatic drawer sliding 0.35 m along oblique unit axis u = normalize([0.6, 0.8, 0])
    const truePrismAxis = [0.6, 0.8, 0.0];
    const trueTravel = 0.35;
    const pStart = [0.2, -0.1, 0.72];
    const drawerPoses = [];
    const drawerTs = [];
    const Np = 60;
    for (let i = 0; i < Np; i++) {
        const s = (i / (Np - 1)) * trueTravel;
        const p = [
            pStart[0] + truePrismAxis[0] * s + gaussianNoise(rng, 0.0003),
            pStart[1] + truePrismAxis[1] * s + gaussianNoise(rng, 0.0003),
            pStart[2] + truePrismAxis[2] * s + gaussianNoise(rng, 0.0003),
        ];
        // Tiny orientation jitter (~0.001 rad)
        const qNoise = axisAngleToQuat([1, 0.5, -0.3], gaussianNoise(rng, 0.001));
        drawerPoses.push({ position: p, rotation: qNoise });
        drawerTs.push(i * 0.02);
    }

    const prismResult = inferArticulationFromTrajectory(drawerPoses, { timestamps: drawerTs });
    assert.equal(prismResult.type, 'prismatic');
    const prismAxisCos = Math.abs(
        prismResult.axis[0] * truePrismAxis[0] +
        prismResult.axis[1] * truePrismAxis[1] +
        prismResult.axis[2] * truePrismAxis[2],
    );
    const prismAxisAngleErr = Math.acos(Math.min(1, prismAxisCos));
    assert.ok(prismAxisAngleErr < 1e-3, `Prismatic axis error ${prismAxisAngleErr} >= 1e-3 rad`);
    assert.ok(Math.abs(prismResult.travel - trueTravel) < 1e-3, `Prismatic travel error ${Math.abs(prismResult.travel - trueTravel)} >= 1e-3 m`);
    assert.ok(prismResult.residualRmsM < 0.002);

    // 2. Revolute cabinet door hinged at pivot = [0.5, -0.3, 0.85] around axis = [0, 0, 1]
    // with body center offset by lever = [0.22, 0.0, 0.0] in local frame (so localAnchor = [-0.22, 0, 0])
    const trueRevAxis = [0, 0, 1];
    const truePivot = [0.5, -0.3, 0.85];
    const leverLocal = [0.22, 0.0, 0.0];
    const trueAngleSpan = (95 * Math.PI) / 180; // 95 deg
    const doorPoses = [];
    const doorTs = [];
    const Nr = 60;
    for (let i = 0; i < Nr; i++) {
        const theta = (i / (Nr - 1)) * trueAngleSpan;
        const qTrue = axisAngleToQuat(trueRevAxis, theta);
        const qJitter = axisAngleToQuat([0.3, -0.7, 0.5], gaussianNoise(rng, 0.002));
        const qObs = quatMul(qJitter, qTrue);
        const offsetWorld = rotateVecByQuat(qTrue, leverLocal);
        const pObs = [
            truePivot[0] + offsetWorld[0] + gaussianNoise(rng, 0.0005),
            truePivot[1] + offsetWorld[1] + gaussianNoise(rng, 0.0005),
            truePivot[2] + offsetWorld[2] + gaussianNoise(rng, 0.0005),
        ];
        doorPoses.push({ position: pObs, rotation: qObs });
        doorTs.push(i * 0.02);
    }

    const revResult = inferArticulationFromTrajectory(doorPoses, { timestamps: doorTs });
    assert.equal(revResult.type, 'revolute');

    const revAxisCos = Math.abs(
        revResult.axis[0] * trueRevAxis[0] +
        revResult.axis[1] * trueRevAxis[1] +
        revResult.axis[2] * trueRevAxis[2],
    );
    const revAxisErr = Math.acos(Math.min(1, revAxisCos));
    const pivotErr = Math.hypot(
        revResult.pivot[0] - truePivot[0],
        revResult.pivot[1] - truePivot[1],
        revResult.pivot[2] - truePivot[2],
    );
    const angleErr = Math.abs(revResult.angularSpanRad - trueAngleSpan);

    assert.ok(revAxisErr < 1e-2, `Revolute axis error ${revAxisErr} >= 1e-2 rad`);
    assert.ok(pivotErr < 1e-2, `Revolute pivot error ${pivotErr} >= 1e-2 m`);
    assert.ok(angleErr < 1e-2, `Revolute angle span error ${angleErr} >= 1e-2 rad`);

    // 3. Fixed stationary body
    const fixedPoses = Array.from({ length: 15 }, () => ({
        position: [1.0 + gaussianNoise(rng, 0.0002), 0.5 + gaussianNoise(rng, 0.0002), 0.4 + gaussianNoise(rng, 0.0002)],
        rotation: axisAngleToQuat([0, 0, 1], gaussianNoise(rng, 0.0005)),
    }));
    const fixedResult = inferArticulationFromTrajectory(fixedPoses);
    assert.equal(fixedResult.type, 'fixed');
});

test('inferContactsFromTrajectory, inferMultiviewBounds, and PerceptionRegistry 8-stage adapters work offline', () => {
    // Contact transitions: separated -> impact -> sticking -> sliding -> separated
    const blockTraj = [
        { t: 0.0, position: [0.0, 0.0, 0.20], velocity: [0, 0, -0.4] },
        { t: 0.1, position: [0.0, 0.0, 0.05], velocity: [0, 0, -0.4] }, // impact with groundZ=0 (radius 0.05)
        { t: 0.2, position: [0.0, 0.0, 0.05], velocity: [0, 0, 0.0] },  // sticking
        { t: 0.3, position: [0.05, 0.0, 0.05], velocity: [0.5, 0, 0] }, // sliding
        { t: 0.4, position: [0.10, 0.0, 0.18], velocity: [0.5, 0, 0.5] }, // separated
    ];
    const contactRes = inferContactsFromTrajectory(
        { block: blockTraj },
        { groundZ: 0, bodyRadii: { block: 0.05 }, proximityThreshold: 0.01, velocityThreshold: 0.05 },
    );
    assert.equal(contactRes.contactCount, 1);
    assert.deepEqual(contactRes.episodes[0].phases, ['impact', 'sticking', 'sliding']);
    assert.ok(contactRes.episodes[0].durationS > 0.19);

    // Multi-view bounds triangulation
    const mvSingle = inferMultiviewBounds([
        { cameraAt: [1, 0, 0.5], targetEstimate: [0, 0, 0.5], estimatedRadiusM: 0.1 },
    ]);
    const mvMulti = inferMultiviewBounds([
        { cameraAt: [1, 0, 0.5], targetEstimate: [0, 0, 0.5], estimatedRadiusM: 0.1 },
        { cameraAt: [0, 1, 0.5], targetEstimate: [0, 0, 0.5], estimatedRadiusM: 0.1 },
        { cameraAt: [-1, 0, 0.5], targetEstimate: [0, 0, 0.5], estimatedRadiusM: 0.1 },
    ]);
    assert.ok(mvMulti.geometricUncertaintyM < mvSingle.geometricUncertaintyM);
    assert.equal(mvMulti.localHullPoints.length, 8);

    // Pluggable registry covers all 8 stages and supports custom overrides
    const registry = new PerceptionRegistry();
    assert.equal(PERCEPTION_STAGES.length, 8);
    const listed = registry.list();
    for (const stage of PERCEPTION_STAGES) {
        assert.ok(listed[stage].active, `Stage ${stage} should have an active default adapter`);
    }
    registry.register('detection_segmentation', 'custom_detector', () => ({ provider: 'custom_detector', detections: [] }));
    registry.setActive('detection_segmentation', 'custom_detector');
    assert.equal(registry.run('detection_segmentation', {}).provider, 'custom_detector');
});

test('RealToSimPipeline reconstructs canonical CommandAGI scene with strict visual/collision separation and visualOnlyWarning for uncalibrated splats', () => {
    const pipeline = new RealToSimPipeline();

    // Build synthetic drawer trajectory (prismatic along +X)
    const drawerTrajectory = Array.from({ length: 25 }, (_, i) => ({
        t: i * 0.04,
        position: [0.3 + (i / 24) * 0.28, 0.0, 0.65],
        rotation: [0, 0, 0, 1],
    }));

    const mcapBuf = encodeMcapBuffer({
        header: { profile: 'commandagi', library: 'unit-test' },
        schemas: [{ id: 1, name: 'Pose', encoding: 'jsonschema', data: '{}' }],
        channels: [{ id: 1, schemaId: 1, topic: '/drawer/pose', messageEncoding: 'json', metadata: {} }],
        messages: [{ channelId: 1, sequence: 0, logTime: 1000n, data: { x: 0.3 } }],
    });

    const result = pipeline.reconstruct({
        sceneName: 'office-desk-reconstructed',
        mcapBuffer: mcapBuf,
        objects: [
            {
                id: 'cabinet-body',
                category: 'oak_wood_cabinet',
                bodyType: 'fixed',
                at: [0.0, 0.0, 0.4],
                collisionGeometry: { shape: { type: 'box', hx: 0.3, hy: 0.25, hz: 0.4 }, isValidated: true },
                visualGeometry: { kind: 'mesh', assetRef: 'meshes/cabinet.glb', mechanicallyValidated: true },
                materialId: 'oak_wood',
                materialProvenance: 'measured',
            },
            {
                id: 'top-drawer',
                category: 'wooden_drawer',
                parentId: 'cabinet-body',
                trajectory: drawerTrajectory,
                collisionGeometry: { shape: { type: 'box', hx: 0.25, hy: 0.20, hz: 0.07 }, isValidated: true },
                visualGeometry: { kind: 'mesh', assetRef: 'meshes/drawer.glb', mechanicallyValidated: false },
                materialId: 'oak_wood',
                materialProvenance: 'inferred',
            },
            {
                id: 'mug-splat-raw',
                category: 'ceramic_mug',
                bodyType: 'dynamic',
                at: [0.05, 0.1, 0.86],
                // Raw Gaussian splat passed WITHOUT explicit collision proxy or physical parameter calibration!
                visualGeometry: {
                    kind: 'gaussian_splat',
                    assetRef: 'splats/mug.ply',
                    splatCount: 45000,
                    bounds: { min: [-0.04, -0.04, -0.05], max: [0.04, 0.04, 0.05] },
                },
            },
        ],
    });

    // Verify all 9 stages exist
    const expectedStages = [
        'rawObservations',
        'calibratedTrajectories',
        'semanticGeometricReconstruction',
        'physicalSceneGraph',
        'executableCommandAgiScene',
        'inverseOptimizationHook',
        'uncertaintyAudit',
        'independentValidationHook',
        'activeAcquisitionProposals',
    ];
    assert.deepEqual(Object.keys(result.stages), expectedStages);

    // Canonical CommandAGI scene MUST pass strict `validateSim` and `auditPhysicalIntegrity`
    assert.doesNotThrow(() => validateSim(result.scene));
    const audit = auditPhysicalIntegrity({
        bodies: result.scene.bodies,
        constraints: result.scene.constraints,
        contacts: result.scene.contacts,
        requireAllMaterials: true,
    });
    assert.equal(audit.ok, true, `Physical integrity audit failed: ${JSON.stringify(audit.violations)}`);

    // Inferred prismatic joint connects cabinet-body -> top-drawer
    assert.equal(result.scene.constraints.length, 1);
    assert.equal(result.scene.constraints[0].type, 'prismatic');
    assert.equal(result.scene.constraints[0].a, 'cabinet-body');
    assert.equal(result.scene.constraints[0].b, 'top-drawer');

    // Strict visual vs collision vs semantics vs material separation
    const mug = result.objects.find(o => o.id === 'mug-splat-raw');
    assert.equal(mug.visualGeometry.kind, 'gaussian_splat');
    assert.equal(mug.visualGeometry.mechanicallyValidated, false);
    assert.equal(mug.collisionGeometry.shape.type, 'box');
    assert.equal(mug.collisionGeometry.isValidated, false);
    assert.equal(mug.materialMetadata.provenance, 'assumed');

    // Explicit visualCollisionIntegrityWarning & visualOnlyWarning emitted for raw uncalibrated Gaussian splat!
    assert.equal(result.visualOnlyWarning, true);
    assert.ok(Array.isArray(result.visualCollisionIntegrityWarning) && result.visualCollisionIntegrityWarning.length >= 1);
    const splatWarn = result.visualCollisionIntegrityWarning.find(w => w.bodyId === 'mug-splat-raw');
    assert.ok(splatWarn, 'Expected visualCollisionIntegrityWarning for mug-splat-raw');
    assert.match(splatWarn.message, /Gaussian splat/i);

    // Stage 9: Active SysID acquisition proposals generated and ranked
    assert.ok(result.activeAcquisitionProposals.ranked.length > 0);
    assert.ok(result.activeAcquisitionProposals.best.eigPerCost > 0);

    // Verify inverse optimization & independent validation hooks clear warnings when calibrated
    const calibratedPipeline = new RealToSimPipeline({
        inverseOptimizer: () => ({
            calibratedObjects: {
                'mug-splat-raw': {
                    materialProvenance: 'measured',
                    mechanicallyValidated: true,
                    collisionValidated: true,
                },
            },
        }),
        independentValidator: () => ({ passed: true, rmseM: 0.002 }),
    });
    const calRes = calibratedPipeline.reconstruct({
        sceneName: 'calibrated-mug-scene',
        objects: [
            {
                id: 'mug-splat-raw',
                category: 'ceramic_mug',
                bodyType: 'dynamic',
                at: [0.05, 0.1, 0.1],
                visualGeometry: {
                    kind: 'gaussian_splat',
                    assetRef: 'splats/mug.ply',
                    bounds: { min: [-0.04, -0.04, -0.05], max: [0.04, 0.04, 0.05] },
                },
            },
        ],
    });
    assert.equal(calRes.visualOnlyWarning, false);
    assert.equal(calRes.visualCollisionIntegrityWarning, null);
    assert.equal(calRes.stages.inverseOptimizationHook.executed, true);
    assert.equal(calRes.stages.independentValidationHook.validated, true);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    COUPLING_MODES,
    SUBSYSTEM_COUPLING_GRAPH,
    auditCouplingGraph,
    generateBoxTetMesh,
    buildTetMeshMatrices,
    buildBeamMeshMatrices,
    solveGeneralizedEigenmodes,
    GeneralizedModalElastodynamics,
    verifyModalPassivity,
} from '../multiphysics-coupling.js';

import { StructuralVibrationEngine } from '../structural-vibration.js';
import { ModalAcousticEngine } from '../modal-acoustics.js';

const TAU = Math.PI * 2;

function rms(buf) {
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return buf.length > 0 ? Math.sqrt(sum / buf.length) : 0;
}

function matVec(A, x) {
    const n = A.length;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        let s = 0;
        const row = A[i];
        for (let j = 0; j < n; j++) s += row[j] * x[j];
        out[i] = s;
    }
    return out;
}

function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

function norm2(a) {
    return Math.sqrt(dot(a, a));
}

// ============================================================================
// 1. Subsystem Coupling Graph & Audit Tests
// ============================================================================

test('COUPLING_MODES enum and SUBSYSTEM_COUPLING_GRAPH audit pass with 0 invalid edges', () => {
    assert.equal(Object.isFrozen(COUPLING_MODES), true);
    assert.deepEqual(Object.values(COUPLING_MODES).sort(), [
        'iteratively_converged',
        'monolithic',
        'one_way_observation',
        'staggered_bidirectional',
    ]);
    assert.equal(Object.isFrozen(SUBSYSTEM_COUPLING_GRAPH), true);
    assert.ok(SUBSYSTEM_COUPLING_GRAPH.length >= 8, 'Expected at least 8 real CommandAGI coupling edges');

    const audit = auditCouplingGraph(SUBSYSTEM_COUPLING_GRAPH);
    assert.equal(audit.valid, true, `Audit failed: ${JSON.stringify(audit.errors)}`);
    assert.equal(audit.invalidEdges.length, 0);
    assert.equal(audit.unverifiedBidirectionalEdges.length, 0);
    assert.equal(audit.unitViolations.length, 0);
    assert.equal(audit.passivityViolations.length, 0);
    assert.equal(audit.errors.length, 0);
    assert.equal(audit.edgeCount, SUBSYSTEM_COUPLING_GRAPH.length);
    assert.ok(audit.countsByMode[COUPLING_MODES.STAGGERED_BIDIRECTIONAL] >= 4);
    assert.ok(audit.countsByMode[COUPLING_MODES.ONE_WAY_OBSERVATION] >= 3);
    assert.ok(audit.countsByMode[COUPLING_MODES.MONOLITHIC] >= 1);
});

test('auditCouplingGraph flags unverified bidirectional edges, invalid SI units, and missing passivity', () => {
    const mutated = [
        {
            ...structuredClone(SUBSYSTEM_COUPLING_GRAPH[0]),
            id: 'unverified_bidir_test',
            verificationStatus: 'unverified',
        },
        {
            ...structuredClone(SUBSYSTEM_COUPLING_GRAPH[1]),
            id: 'bad_unit_test',
            exchangedQuantities: [
                { name: 'weird_dist', unit: 'furlongs', direction: 'forward' },
            ],
        },
        {
            ...structuredClone(SUBSYSTEM_COUPLING_GRAPH[2]),
            id: 'non_passive_bidir_test',
            passivityGuarantee: {
                guaranteed: false,
                mechanism: 'none',
                discreteBound: 'unbounded',
            },
        },
        {
            ...structuredClone(SUBSYSTEM_COUPLING_GRAPH[4]),
            id: 'self_loop_test',
            from: 'SameSubsystem',
            to: 'SameSubsystem',
        },
    ];

    const audit = auditCouplingGraph(mutated);
    assert.equal(audit.valid, false);
    assert.equal(audit.unverifiedBidirectionalEdges.length, 1);
    assert.equal(audit.unverifiedBidirectionalEdges[0].id, 'unverified_bidir_test');
    assert.equal(audit.unitViolations.length, 1);
    assert.equal(audit.unitViolations[0].unit, 'furlongs');
    assert.equal(audit.passivityViolations.length, 1);
    assert.equal(audit.passivityViolations[0].edgeId, 'non_passive_bidir_test');
    assert.equal(audit.invalidEdges.length, 4);
});

// ============================================================================
// 2. Analytical Euler-Bernoulli Cantilever & Simply-Supported Beam Convergence
// ============================================================================

test('Euler-Bernoulli steel cantilever FEM matches analytical modes 1, 2, 3 within < 0.5%', () => {
    const length = 0.5;
    const width = 0.04;
    const height = 0.01;
    const youngsModulus = 200e9; // Steel Pa
    const density = 7850; // kg/m^3
    const area = width * height;
    const inertia = (width * Math.pow(height, 3)) / 12.0;

    const beam = buildBeamMeshMatrices({
        length,
        width,
        height,
        segments: 12,
        youngsModulus,
        density,
        boundary: 'cantilever',
    });

    assert.ok(Math.abs(beam.totalMass - density * area * length) < 1e-12);
    assert.equal(beam.totalDofs, 26);
    assert.equal(beam.nFree, 24);

    const alpha = 1.2;
    const beta = 2e-6;
    const eig = solveGeneralizedEigenmodes({
        K: beam.K,
        M: beam.M,
        numModes: 6,
        dampingAlpha: alpha,
        dampingBeta: beta,
    });

    assert.equal(eig.converged, true);
    assert.ok(eig.orthogonalityErrorM < 1e-10, `M-orthogonality error too large: ${eig.orthogonalityErrorM}`);
    assert.ok(eig.eigenResidualMax < 1e-10, `Eigen-residual too large: ${eig.eigenResidualMax}`);

    // Exact analytical Euler-Bernoulli cantilever roots beta_n * L
    const exactBetaL = [1.87510407, 4.69409113, 7.85475744];
    const prefactor = Math.sqrt((youngsModulus * inertia) / (density * area)) / (TAU * length * length);

    for (let i = 0; i < 3; i++) {
        const fExact = exactBetaL[i] * exactBetaL[i] * prefactor;
        const fFem = eig.frequenciesHz[i];
        const relErr = Math.abs(fFem - fExact) / fExact;
        assert.ok(
            relErr < 0.005,
            `Cantilever mode ${i + 1} relErr ${(relErr * 100).toFixed(4)}% >= 0.5% (FEM=${fFem.toFixed(3)} Hz, exact=${fExact.toFixed(3)} Hz)`
        );

        // Verify Rayleigh damping formula zeta_i = 0.5 * (alpha / omega_i + beta * omega_i)
        const expectedZeta = 0.5 * (alpha / eig.omegas[i] + beta * eig.omegas[i]);
        assert.ok(Math.abs(eig.dampingRatios[i] - expectedZeta) < 1e-12);
    }

    // Simply-supported mode 1 analytical check (beta_1 * L = pi)
    const ssBeam = buildBeamMeshMatrices({
        length,
        width,
        height,
        segments: 10,
        youngsModulus,
        density,
        boundary: 'simply_supported',
    });
    const ssEig = solveGeneralizedEigenmodes({ K: ssBeam.K, M: ssBeam.M, numModes: 3 });
    const fExactSS1 = Math.PI * Math.PI * prefactor;
    const relErrSS1 = Math.abs(ssEig.frequenciesHz[0] - fExactSS1) / fExactSS1;
    assert.ok(relErrSS1 < 0.001, `Simply-supported mode 1 error ${(relErrSS1 * 100).toFixed(4)}%`);
});

// ============================================================================
// 3. 3D Tetrahedral FEM Validation (Volume, Mass, Orthogonality, Residuals, Physics)
// ============================================================================

test('3D tetrahedral FEM yields exact volume/mass, M-orthogonality < 1e-9, residual < 1e-9, and physical modes', () => {
    const length = 0.4;
    const width = 0.06;
    const height = 0.04;
    const E = 200e9;
    const nu = 0.3;
    const rho = 7850;

    const mesh = generateBoxTetMesh({ length, width, height, nx: 5, ny: 2, nz: 2 });
    const fem = buildTetMeshMatrices({
        vertices: mesh.vertices,
        tets: mesh.tets,
        youngsModulus: E,
        poissonRatio: nu,
        density: rho,
        fixedVertexIndices: mesh.fixedRootIndices,
    });

    const exactVol = length * width * height;
    const exactMass = rho * exactVol;
    assert.ok(
        Math.abs(fem.totalVolume - exactVol) / exactVol < 1e-12,
        `Volume mismatch: got ${fem.totalVolume}, expected ${exactVol}`
    );
    assert.ok(
        Math.abs(fem.totalMass - exactMass) / exactMass < 1e-12,
        `Mass mismatch: got ${fem.totalMass}, expected ${exactMass}`
    );

    const eig = solveGeneralizedEigenmodes({
        K: fem.K,
        M: fem.M,
        numModes: 8,
        modalDampingRatio: 0.002,
    });

    assert.equal(eig.converged, true);
    assert.ok(eig.orthogonalityErrorM < 1e-9, `orthogonalityErrorM=${eig.orthogonalityErrorM}`);
    assert.ok(eig.eigenResidualMax < 1e-9, `eigenResidualMax=${eig.eigenResidualMax}`);

    // Independently verify M-orthogonality and generalized eigen-residual directly on K and M
    for (let i = 0; i < eig.nModes; i++) {
        const phiI = eig.modeShapes[i];
        const MphiI = matVec(fem.M, phiI);
        const KphiI = matVec(fem.K, phiI);
        const lamI = eig.omegas[i] * eig.omegas[i];

        const resVec = new Float64Array(phiI.length);
        for (let r = 0; r < phiI.length; r++) resVec[r] = KphiI[r] - lamI * MphiI[r];
        const relRes = norm2(resVec) / (lamI * norm2(MphiI));
        assert.ok(relRes < 1e-9, `Independent eigen-residual mode ${i}: ${relRes}`);

        for (let j = 0; j < eig.nModes; j++) {
            const dotM = dot(eig.modeShapes[j], MphiI);
            const expected = i === j ? 1.0 : 0.0;
            assert.ok(Math.abs(dotM - expected) < 1e-9, `Phi^T M Phi [${j},${i}] = ${dotM}`);
        }
    }

    // Physical mode ordering: thinner z-bending mode (H=0.04) has lower frequency than wider y-bending (W=0.06)
    assert.ok(eig.frequenciesHz[0] > 150 && eig.frequenciesHz[0] < 500, `Mode 1 freq out of physical range: ${eig.frequenciesHz[0]} Hz`);
    assert.ok(eig.frequenciesHz[1] > eig.frequenciesHz[0] * 1.15, `Expected y-bending > z-bending: f1=${eig.frequenciesHz[0]}, f2=${eig.frequenciesHz[1]}`);

    // Pure 1D axial bar mode validation on 3D tet mesh (constrain y, z DOFs, nu = 0 -> exact 1D wave speed c = sqrt(E/rho))
    const axialMesh = generateBoxTetMesh({ length: 0.5, width: 0.05, height: 0.05, nx: 8, ny: 1, nz: 1 });
    const fixedDofs = [];
    for (let v = 0; v < axialMesh.vertices.length; v++) {
        if (axialMesh.fixedRootIndices.includes(v)) {
            fixedDofs.push(3 * v, 3 * v + 1, 3 * v + 2);
        } else {
            fixedDofs.push(3 * v + 1, 3 * v + 2); // pure longitudinal motion along x
        }
    }
    const axialFem = buildTetMeshMatrices({
        vertices: axialMesh.vertices,
        tets: axialMesh.tets,
        youngsModulus: E,
        poissonRatio: 0.0,
        density: rho,
        fixedDofs,
    });
    const axialEig = solveGeneralizedEigenmodes({ K: axialFem.K, M: axialFem.M, numModes: 3 });
    const fAxialExact = (1.0 / (4.0 * 0.5)) * Math.sqrt(E / rho);
    const axialErr = Math.abs(axialEig.frequenciesHz[0] - fAxialExact) / fAxialExact;
    assert.ok(
        axialErr < 0.01,
        `3D tet axial bar fundamental error ${(axialErr * 100).toFixed(3)}% (FEM=${axialEig.frequenciesHz[0].toFixed(2)} Hz, exact=${fAxialExact.toFixed(2)} Hz)`
    );

    // Lumped mass matrix option also solves cleanly and passes orthogonality
    const lumpedFem = buildTetMeshMatrices({
        vertices: axialMesh.vertices,
        tets: axialMesh.tets,
        youngsModulus: E,
        poissonRatio: 0.0,
        density: rho,
        fixedDofs,
        massLumping: true,
    });
    const lumpedEig = solveGeneralizedEigenmodes({ K: lumpedFem.K, M: lumpedFem.M, numModes: 3 });
    assert.ok(lumpedEig.orthogonalityErrorM < 1e-10);
    assert.ok(lumpedEig.eigenResidualMax < 1e-10);

    // Non-SPD mass matrix must be rejected
    assert.throws(() => {
        solveGeneralizedEigenmodes({
            K: [[2, 0], [0, 2]],
            M: [[1, 0], [0, -0.5]],
        });
    }, /not symmetric positive definite/i);
});

// ============================================================================
// 4. Discrete Passivity & Exact Energy Conservation
// ============================================================================

test('verifyModalPassivity proves exact energy conservation (< 1e-10) for undamped free oscillation', () => {
    const beam = buildBeamMeshMatrices({
        length: 0.4,
        width: 0.05,
        height: 0.02,
        segments: 8,
        youngsModulus: 68.9e9,
        density: 2700,
        boundary: 'cantilever',
    });
    const eig = solveGeneralizedEigenmodes({ K: beam.K, M: beam.M, numModes: 4, modalDampingRatio: 0.0 });

    for (const integrator of ['exact_exponential', 'newmark_trapezoidal']) {
        const model = new GeneralizedModalElastodynamics({
            omegas: eig.omegas,
            modeShapes: eig.modeShapes,
            dampingRatios: eig.dampingRatios,
            freeDofs: beam.freeDofs,
            totalDofs: beam.totalDofs,
            dofsPerNode: 2,
            integrator,
        });

        model.setModalState(0, 1e-3, 0.05);
        model.setModalState(1, -4e-4, 0.02);

        const report = verifyModalPassivity(model, {
            forceSchedule: null,
            dt: 1 / 240,
            steps: 300,
        });

        assert.equal(report.passed, true, `${integrator} failed undamped passivity: ${JSON.stringify(report.violations)}`);
        assert.ok(
            report.maxRelativeEnergyDrift < 1e-10,
            `${integrator} energy drift ${report.maxRelativeEnergyDrift} >= 1e-10`
        );
        assert.ok(report.maxViolationJ < 1e-12);
    }
});

test('verifyModalPassivity strictly satisfies E(k+1) - E(k) <= W_ext(k) under damped forced excitation', () => {
    const mesh = generateBoxTetMesh({ length: 0.3, width: 0.05, height: 0.03, nx: 4, ny: 1, nz: 1 });
    const fem = buildTetMeshMatrices({
        vertices: mesh.vertices,
        tets: mesh.tets,
        youngsModulus: 68.9e9,
        poissonRatio: 0.33,
        density: 2700,
        fixedVertexIndices: mesh.fixedRootIndices,
    });
    const eig = solveGeneralizedEigenmodes({
        K: fem.K,
        M: fem.M,
        numModes: 6,
        dampingAlpha: 2.0,
        dampingBeta: 5e-6,
    });

    const tipNode = mesh.tipIndices[0];
    const forceSchedule = (step, t) => {
        const F = new Float64Array(fem.totalDofs);
        if (step < 120) {
            F[3 * tipNode + 2] = 25.0 * Math.sin(TAU * 180.0 * t) + 10.0 * Math.cos(TAU * 540.0 * t);
            F[3 * tipNode + 1] = 12.0 * Math.sin(TAU * 310.0 * t);
        }
        return F;
    };

    for (const integrator of ['exact_exponential', 'newmark_trapezoidal']) {
        const model = new GeneralizedModalElastodynamics({
            omegas: eig.omegas,
            modeShapes: eig.modeShapes,
            dampingRatios: eig.dampingRatios,
            freeDofs: fem.freeDofs,
            totalDofs: fem.totalDofs,
            dofsPerNode: 3,
            integrator,
        });

        const report = verifyModalPassivity(model, {
            forceSchedule,
            dt: 1 / 480,
            steps: 240,
        });

        assert.equal(report.passed, true, `${integrator} violated passivity: ${JSON.stringify(report.violations[0])}`);
        assert.equal(report.violations.length, 0);
        assert.ok(report.totalDissipatedJ > 0, `${integrator} expected positive dissipation`);
        assert.ok(report.netEnergyBalanceErrorJ < 1e-12);

        // Verify contact compliance feedback obeys action-reaction & acoustic radiation is positive
        const fb = model.computeContactComplianceFeedback({
            nodeIndex: tipNode,
            targetDisplacement: [0, 0, 0],
            contactStiffness: 5e4,
            contactDamping: 5.0,
        });
        for (let c = 0; c < 3; c++) {
            assert.ok(Math.abs(fb.forceOnBody[c] + fb.forceOnMesh[c]) < 1e-12);
        }
        const rad = model.getAcousticRadiation();
        assert.ok(rad.radiatedPowerW > 0);
        assert.ok(rad.rmsSurfaceVelocityMps > 0);
    }
});

// ============================================================================
// 5. StructuralVibrationEngine Generalized Mesh Registration & Compatibility
// ============================================================================

test('StructuralVibrationEngine.registerGeneralizedMeshStructure drives vibration & audio without breaking analytical APIs', () => {
    const engine = new StructuralVibrationEngine({ sampleRate: 48000, seed: 42 });

    // Existing analytical structure (backward compatibility)
    const analytical = engine.registerStructure('arm_link_analytical', {
        material: 'aluminum_6061',
        lengthM: 0.35,
        widthM: 0.06,
        thicknessM: 0.03,
        nModes: 4,
        position: [0, 0, 0.5],
    });
    assert.equal(analytical.modes.length, 4);

    // Generalized 3D tetrahedral FEM structure
    const mesh = generateBoxTetMesh({ length: 0.35, width: 0.05, height: 0.03, nx: 4, ny: 1, nz: 1 });
    const tetStruct = engine.registerGeneralizedMeshStructure('fem_bracket_tet', {
        material: 'steel_s235',
        meshType: 'tet',
        vertices: mesh.vertices,
        tets: mesh.tets,
        fixedVertexIndices: mesh.fixedRootIndices,
        senseNodeIndex: mesh.tipIndices[0],
        exciteNodeIndex: mesh.tipIndices[0],
        nModes: 6,
        position: [0.3, 0, 0.5],
    });
    assert.equal(tetStruct.kind, 'generalized_fem');
    assert.equal(tetStruct.modes.length, 6);
    assert.ok(tetStruct.femEigenmodes.orthogonalityErrorM < 1e-9);

    // Generalized Euler-Bernoulli beam FEM structure
    const beamStruct = engine.registerGeneralizedMeshStructure('fem_arm_beam', {
        material: 'aluminum_6061',
        meshType: 'beam',
        lengthM: 0.35,
        widthM: 0.06,
        thicknessM: 0.03,
        segments: 10,
        boundary: 'cantilever',
        nModes: 4,
        position: [-0.3, 0, 0.5],
    });
    // FEM beam fundamental frequency matches analytical beam fundamental within < 0.2%
    const fRelDiff = Math.abs(beamStruct.modes[0].freq - analytical.modes[0].freq) / analytical.modes[0].freq;
    assert.ok(
        fRelDiff < 0.002,
        `FEM beam mode 1 (${beamStruct.modes[0].freq.toFixed(2)} Hz) should match analytical (${analytical.modes[0].freq.toFixed(2)} Hz)`
    );

    // Idle check: exact 0.0 RMS audio and 0.0 end-effector perturbation
    const idleAudio = engine.renderActuatorAudio(512, 48000);
    assert.equal(rms(idleAudio.mono), 0.0);
    assert.equal(engine.endEffectorPerturbation('fem_bracket_tet').rmsDispUm, 0.0);

    // Couple an actuator to the generalized tet structure + apply localized nodal impact
    engine.registerActuator('servo_fem', {
        structureId: 'fem_bracket_tet',
        gearRatio: 80,
        gearTeeth: 24,
        ratedTorqueNm: 40,
    });
    engine.exciteMeshNode('fem_bracket_tet', mesh.tipIndices[0], [0, 0, 0.15]);

    for (let i = 0; i < 20; i++) {
        engine.stepActuators([{ id: 'servo_fem', torqueNm: 18, velocityRadS: 1.5 }], 1 / 240);
    }

    const pert = engine.endEffectorPerturbation('fem_bracket_tet');
    assert.ok(pert.rmsDispUm > 0, 'Expected non-zero RMS displacement on excited FEM structure');
    assert.ok(pert.peakFreqHz > 0, 'Expected positive dominant frequency');
    assert.ok(Math.hypot(...pert.accelMps2) > 0, 'Expected non-zero IMU acceleration');

    const field = engine.getMeshNodalState('fem_bracket_tet');
    assert.ok(field.energy.totalJ > 0);
    assert.ok(field.acousticRadiation.radiatedPowerW > 0);
    assert.equal(field.displacement.length, mesh.vertices.length * 3);

    const activeAudio = engine.renderActuatorAudio(1024, 48000);
    assert.ok(rms(activeAudio.mono) > 1e-5, `Expected non-zero radiated audio, got RMS=${rms(activeAudio.mono)}`);

    // Export FEM modes into ModalAcousticEngine directly
    const acousticEngine = new ModalAcousticEngine({ sampleRate: 48000 });
    const acousticModes = engine.exportModalAcousticModes('fem_bracket_tet');
    assert.equal(acousticModes.length, 6);
    acousticEngine.registerBody('fem_bracket_tet', {
        modes: acousticModes,
        position: [0.3, 0, 0.5],
        radiationGain: 0.25,
    });
    acousticEngine.exciteImpulse('fem_bracket_tet', 2.0, null, 0.001);
    const modalBlock = acousticEngine.renderBlock(1024);
    assert.ok(rms(modalBlock.left) > 1e-5, 'Expected ModalAcousticEngine audio from exported FEM modes');

    // Deterministic save/load round-trip for mixed analytical + generalized FEM structures
    const snap = engine.save();
    const restored = new StructuralVibrationEngine({ sampleRate: 48000, seed: 42 });
    restored.load(snap);
    const pertRestored = restored.endEffectorPerturbation('fem_bracket_tet');
    assert.ok(Math.abs(pertRestored.rmsDispUm - pert.rmsDispUm) < 1e-10);
    assert.equal(restored.structures.get('fem_bracket_tet').kind, 'generalized_fem');
    assert.equal(restored.structures.get('arm_link_analytical').modes.length, 4);
});

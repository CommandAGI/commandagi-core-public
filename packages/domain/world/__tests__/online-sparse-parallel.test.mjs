import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    OnlineUKFAdapter,
    OnlineEnKFAdapter,
    chiSquareThreshold,
} from '../online-adaptation.js';

import {
    CsrMatrix,
    factorBandedLDLT,
    solveBandedLDLT,
    solveSparseLinearSystem,
    buildTetMeshMatrices,
    buildSparseTetMeshMatrices,
    generateBoxTetMesh,
    solveGeneralizedEigenmodes,
    solveSparseGeneralizedEigenmodes,
    GeneralizedModalElastodynamics,
    verifyModalPassivity,
} from '../multiphysics-coupling.js';

import { makeSeededRng } from '../inverse-physics.js';
import { ParallelInversePool } from '../../../runtime/adapters/parallel-inverse-pool.js';

// ============================================================================
// Helper: RK4 integrators for Online Adaptation benchmarks
// ============================================================================

function stepPayloadPlantRK4(x, m, u, dt, c = 1.6, k = 4.5) {
    const deriv = (s) => {
        const p = s[0];
        const v = s[1];
        const a = (u - c * v - k * p) / m;
        return [v, a];
    };
    const k1 = deriv(x);
    const k2 = deriv([x[0] + 0.5 * dt * k1[0], x[1] + 0.5 * dt * k1[1]]);
    const k3 = deriv([x[0] + 0.5 * dt * k2[0], x[1] + 0.5 * dt * k2[1]]);
    const k4 = deriv([x[0] + dt * k3[0], x[1] + dt * k3[1]]);
    return [
        x[0] + (dt / 6.0) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]),
        x[1] + (dt / 6.0) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]),
    ];
}

function instantStickSlipAccel(x, mu, u, { m = 2.0, normalForce = 22.0, cVisc = 0.6, vStick = 0.015 } = {}) {
    const v = x[1];
    const fMaxStatic = mu * normalForce;
    if (Math.abs(v) < vStick && Math.abs(u) <= fMaxStatic) {
        return 0.0;
    }
    const dir = v !== 0.0 ? Math.sign(v) : Math.sign(u);
    return (u - mu * normalForce * dir - cVisc * v) / m;
}

function stepStickSlipFrictionPlant(x, mu, u, dt, { m = 2.0, normalForce = 22.0, cVisc = 0.6, vStick = 0.015 } = {}) {
    let p = x[0];
    let v = x[1];
    const subSteps = 4;
    const h = dt / subSteps;

    for (let s = 0; s < subSteps; s++) {
        const fMaxStatic = mu * normalForce;
        if (Math.abs(v) < vStick && Math.abs(u) <= fMaxStatic) {
            v = 0.0;
        } else {
            const dir = v !== 0.0 ? Math.sign(v) : Math.sign(u);
            const fFric = mu * normalForce * dir;
            const a = (u - fFric - cVisc * v) / m;
            const vNext = v + h * a;
            // Catch zero-crossing stick event
            if (v !== 0.0 && Math.sign(vNext) !== Math.sign(v) && Math.abs(u) <= fMaxStatic) {
                v = 0.0;
            } else {
                v = vNext;
                p += h * v;
            }
        }
    }
    const state = [p, v];
    return { state, accel: instantStickSlipAccel(state, mu, u, { m, normalForce, cVisc, vStick }) };
}

// ============================================================================
// 1. OnlineUKFAdapter — Sudden Mid-Episode Payload Mass Pickup (1.0 -> 2.4 kg)
// ============================================================================

test('OnlineUKFAdapter detects mid-episode payload mass jump (1.0 -> 2.4 kg) via NIS and converges in < 1.0 s', () => {
    const dt = 0.02;
    const totalTime = 5.0;
    const jumpTime = 2.0;
    const steps = Math.round(totalTime / dt);
    const rng = makeSeededRng(101);

    const cDamp = 1.6;
    const kStiff = 4.5;
    const sigmaP = 0.002;
    const sigmaV = 0.012;
    const sigmaA = 0.12;
    const R = [sigmaP * sigmaP, sigmaV * sigmaV, sigmaA * sigmaA];

    const ukf = new OnlineUKFAdapter({
        stateDim: 2,
        paramIds: ['mass'],
        initialState: [0.0, 0.0],
        initialParams: { mass: 1.35 },
        paramBounds: { mass: [0.3, 6.0] },
        initialStateCov: [1e-3, 1e-3],
        initialParamCov: [0.6],
        processNoiseState: [1e-6, 1e-4],
        processNoiseParam: [1e-5],
        measurementNoise: R,
        transitionFn: (x, th, u, stepDt) => stepPayloadPlantRK4(x, th[0], u, stepDt, cDamp, kStiff),
        observationFn: (x, th, u) => {
            const a = (u - cDamp * x[1] - kStiff * x[0]) / th[0];
            return [x[0], x[1], a];
        },
        alpha: 0.25,
        beta: 2.0,
        kappa: 0.0,
        minEigenvalue: 1e-9,
        nisConfidence: 0.995,
        windowSize: 120,
        defaultDt: dt,
    });

    let trueState = [0.0, 0.0];
    let jumpDetectedTime = null;
    let peakJumpNis = 0.0;
    let convergenceTimeAfterJump = null;
    let preJumpErrSum = 0.0;
    let preJumpCount = 0;
    let minEigAllSteps = Infinity;
    let savedSnapshot = null;

    for (let k = 1; k <= steps; k++) {
        const t = k * dt;
        const trueMass = t < jumpTime ? 1.0 : 2.4;
        const u = 18.0 * Math.sin(2.5 * t) + 11.0 * Math.cos(5.3 * t) + 6.0 * Math.sin(1.1 * t);

        trueState = stepPayloadPlantRK4(trueState, trueMass, u, dt, cDamp, kStiff);
        const trueAccel = (u - cDamp * trueState[1] - kStiff * trueState[0]) / trueMass;

        const yObs = [
            trueState[0] + sigmaP * rng.gaussian(),
            trueState[1] + sigmaV * rng.gaussian(),
            trueAccel + sigmaA * rng.gaussian(),
        ];

        const res = ukf.step(u, yObs, dt, R);
        minEigAllSteps = Math.min(minEigAllSteps, res.minEigenvalue);

        assert.ok(res.params[0] >= 0.3 && res.params[0] <= 6.0, 'mass estimate must remain within bounds');

        if (t >= 1.0 && t < jumpTime) {
            preJumpErrSum += Math.abs(res.params[0] - 1.0);
            preJumpCount++;
        }

        if (t >= jumpTime && t <= jumpTime + 0.5) {
            if (res.nis > peakJumpNis) peakJumpNis = res.nis;
            if (res.regimeShiftDetected && jumpDetectedTime === null) {
                jumpDetectedTime = t - jumpTime;
            }
        }

        if (t >= jumpTime && convergenceTimeAfterJump === null && Math.abs(res.params[0] - 2.4) <= 0.12) {
            convergenceTimeAfterJump = t - jumpTime;
        }

        // Test save()/load() mid-episode at t = 3.0 s
        if (k === Math.round(3.0 / dt)) {
            savedSnapshot = ukf.save();
        }
    }

    const est = ukf.getParameterEstimates();
    const preJumpMae = preJumpErrSum / preJumpCount;
    const finalErr = Math.abs(est.meanMap.mass - 2.4);

    assert.ok(chiSquareThreshold(3, 0.995) > 12.0 && chiSquareThreshold(3, 0.995) < 14.0);
    assert.ok(preJumpMae < 0.05, `Expected pre-jump MAE < 0.05 kg, got ${preJumpMae}`);
    assert.ok(jumpDetectedTime !== null && jumpDetectedTime <= 0.1, `Expected NIS jump detection within 0.1 s, got ${jumpDetectedTime}`);
    assert.ok(peakJumpNis > est.nisThreshold * 3.0, `Expected strong NIS spike on payload jump, got ${peakJumpNis}`);
    assert.ok(
        convergenceTimeAfterJump !== null && convergenceTimeAfterJump < 1.0,
        `Expected convergence to 2.4 kg within < 1.0 s, got ${convergenceTimeAfterJump}`
    );
    assert.ok(finalErr < 0.06, `Expected final mass error < 0.06 kg, got ${finalErr}`);
    assert.ok(
        est.ci95Map.mass[0] <= 2.4 + 0.05 && est.ci95Map.mass[1] >= 2.4 - 0.05,
        `Expected 95% CI [${est.ci95Map.mass}] to cover 2.4 kg`
    );
    assert.ok(minEigAllSteps >= 1e-9, `Expected strict SPD covariance minEig >= 1e-9, got ${minEigAllSteps}`);
    assert.equal(ukf.getHistory().length, 120, 'Sliding-window history must respect windowSize');

    // Verify deterministic save()/load() round-trip
    const ukfRestored = new OnlineUKFAdapter({
        stateDim: 2,
        paramIds: ['mass'],
        initialState: [0.0, 0.0],
        initialParams: { mass: 1.0 },
        paramBounds: { mass: [0.3, 6.0] },
        measurementNoise: R,
        transitionFn: (x, th, u, stepDt) => stepPayloadPlantRK4(x, th[0], u, stepDt, cDamp, kStiff),
        observationFn: (x, th, u) => [x[0], x[1], (u - cDamp * x[1] - kStiff * x[0]) / th[0]],
    });
    ukfRestored.load(savedSnapshot);
    assert.deepEqual(ukfRestored.getParameterEstimates().mean, savedSnapshot.z.slice(2));
    assert.equal(ukfRestored.getStateEstimate().stepCount, savedSnapshot.stepCount);

    console.log(
        `[UKF Payload Jump] preJumpMAE=${preJumpMae.toFixed(4)} kg, detectDelay=${jumpDetectedTime.toFixed(3)} s, ` +
        `peakNIS=${peakJumpNis.toFixed(1)} (thresh=${est.nisThreshold.toFixed(2)}), ` +
        `convergeTime=${convergenceTimeAfterJump.toFixed(3)} s, finalEst=${est.meanMap.mass.toFixed(4)} kg ` +
        `(err=${finalErr.toFixed(4)} kg), minEig=${minEigAllSteps.toExponential(2)}`
    );
});

// ============================================================================
// 2. OnlineUKFAdapter & OnlineEnKFAdapter — Gradual Friction Drift + Stick-Slip
//    & EnKF Payload Jump + Deterministic Save/Load
// ============================================================================

test('OnlineUKFAdapter and OnlineEnKFAdapter track gradual friction drift (0.25 -> 0.52) across stick-slip contact and EnKF tracks payload jump in < 1.0 s', () => {
    const dt = 0.02;
    const totalTime = 6.0;
    const steps = Math.round(totalTime / dt);
    const rng = makeSeededRng(202);

    const plantOpts = { m: 2.0, normalForce: 22.0, cVisc: 0.6, vStick: 0.015 };
    const sigmaP = 0.002;
    const sigmaV = 0.01;
    const sigmaA = 0.14;
    const R = [sigmaP * sigmaP, sigmaV * sigmaV, sigmaA * sigmaA];

    const transitionFn = (x, th, u, stepDt) => stepStickSlipFrictionPlant(x, th[0], u, stepDt, plantOpts).state;
    const observationFn = (x, th, u) => [x[0], x[1], instantStickSlipAccel(x, th[0], u, plantOpts)];

    const ukf = new OnlineUKFAdapter({
        stateDim: 2,
        paramIds: ['mu'],
        initialState: [0.0, 0.0],
        initialParams: { mu: 0.25 },
        paramBounds: { mu: [0.05, 1.2] },
        initialStateCov: [1e-3, 1e-3],
        initialParamCov: [0.02],
        processNoiseState: [1e-6, 5e-4],
        processNoiseParam: [1.5e-4],
        measurementNoise: R,
        transitionFn,
        observationFn,
        defaultDt: dt,
    });

    const enkf = new OnlineEnKFAdapter({
        stateDim: 2,
        paramIds: ['mu'],
        initialState: [0.0, 0.0],
        initialParams: { mu: 0.25 },
        paramBounds: { mu: [0.05, 1.2] },
        initialStateCov: [1e-3, 1e-3],
        initialParamCov: [0.02],
        processNoiseState: [1e-6, 5e-4],
        processNoiseParam: [1.5e-4],
        measurementNoise: R,
        transitionFn,
        observationFn,
        ensembleSize: 48,
        inflationFactor: 1.04,
        seed: 77,
        defaultDt: dt,
    });

    let trueState = [0.0, 0.0];
    let ukfSqErr = 0.0;
    let enkfSqErr = 0.0;
    let evalCount = 0;

    for (let k = 1; k <= steps; k++) {
        const t = k * dt;
        const frac = t / totalTime;
        const trueMu = 0.25 + (0.52 - 0.25) * frac;
        const u = 19.0 * Math.sin(3.1 * t) + 8.0 * Math.cos(1.4 * t);

        const stepped = stepStickSlipFrictionPlant(trueState, trueMu, u, dt, plantOpts);
        trueState = stepped.state;

        const yObs = [
            trueState[0] + sigmaP * rng.gaussian(),
            trueState[1] + sigmaV * rng.gaussian(),
            stepped.accel + sigmaA * rng.gaussian(),
        ];

        const uRes = ukf.step(u, yObs, dt, R);
        const eRes = enkf.step(u, yObs, dt, R);

        // Verify exact bounds projection for every EnKF member
        for (let j = 0; j < enkf.ensemble.length; j++) {
            const muJ = enkf.ensemble[j][2];
            assert.ok(muJ >= 0.05 && muJ <= 1.2, `EnKF member ${j} violated bounds: ${muJ}`);
        }

        if (t >= 0.5) {
            ukfSqErr += (uRes.params[0] - trueMu) ** 2;
            enkfSqErr += (eRes.params[0] - trueMu) ** 2;
            evalCount++;
        }
    }

    const ukfRmse = Math.sqrt(ukfSqErr / evalCount);
    const enkfRmse = Math.sqrt(enkfSqErr / evalCount);
    const ukfFinal = ukf.getParameterEstimates().meanMap.mu;
    const enkfFinal = enkf.getParameterEstimates().meanMap.mu;

    assert.ok(ukfRmse < 0.04, `Expected UKF friction drift RMSE < 0.04, got ${ukfRmse}`);
    assert.ok(enkfRmse < 0.04, `Expected EnKF friction drift RMSE < 0.04, got ${enkfRmse}`);
    assert.ok(Math.abs(ukfFinal - 0.52) < 0.045, `Expected UKF final mu near 0.52, got ${ukfFinal}`);
    assert.ok(Math.abs(enkfFinal - 0.52) < 0.045, `Expected EnKF final mu near 0.52, got ${enkfFinal}`);

    // EnKF sudden payload jump (1.0 -> 2.4 kg at t = 2.0 s) + deterministic save/load
    const rng2 = makeSeededRng(303);
    const cDamp = 1.6, kStiff = 4.5;
    const Rmass = [0.002 ** 2, 0.012 ** 2, 0.12 ** 2];
    const makeEnkfMass = () => new OnlineEnKFAdapter({
        stateDim: 2,
        paramIds: ['mass'],
        initialState: [0.0, 0.0],
        initialParams: { mass: 1.25 },
        paramBounds: { mass: [0.3, 6.0] },
        initialStateCov: [1e-3, 1e-3],
        initialParamCov: [0.5],
        processNoiseState: [1e-6, 1e-4],
        processNoiseParam: [2e-5],
        measurementNoise: Rmass,
        transitionFn: (x, th, u, stepDt) => stepPayloadPlantRK4(x, th[0], u, stepDt, cDamp, kStiff),
        observationFn: (x, th, u) => [x[0], x[1], (u - cDamp * x[1] - kStiff * x[0]) / th[0]],
        ensembleSize: 48,
        inflationFactor: 1.04,
        seed: 55,
        defaultDt: dt,
    });

    const enkfMass = makeEnkfMass();
    let xMass = [0.0, 0.0];
    let enkfJumpDetect = null;
    let enkfConvTime = null;
    let enkfSnap = null;
    const replayObs = [];

    for (let k = 1; k <= 250; k++) {
        const t = k * dt;
        const mTrue = t < 2.0 ? 1.0 : 2.4;
        const u = 18.0 * Math.sin(2.5 * t) + 11.0 * Math.cos(5.3 * t) + 6.0 * Math.sin(1.1 * t);
        xMass = stepPayloadPlantRK4(xMass, mTrue, u, dt, cDamp, kStiff);
        const aTrue = (u - cDamp * xMass[1] - kStiff * xMass[0]) / mTrue;
        const yObs = [
            xMass[0] + 0.002 * rng2.gaussian(),
            xMass[1] + 0.012 * rng2.gaussian(),
            aTrue + 0.12 * rng2.gaussian(),
        ];
        const r = enkfMass.step(u, yObs, dt, Rmass);
        if (k === 180) enkfSnap = enkfMass.save();
        if (k > 180) replayObs.push({ u, yObs });
        if (t >= 2.0 && r.regimeShiftDetected && enkfJumpDetect === null) enkfJumpDetect = t - 2.0;
        if (t >= 2.0 && enkfConvTime === null && Math.abs(r.params[0] - 2.4) <= 0.14) enkfConvTime = t - 2.0;
    }

    const enkfMassEst = enkfMass.getParameterEstimates();
    assert.ok(enkfJumpDetect !== null && enkfJumpDetect <= 0.1, `EnKF failed to detect payload jump quickly (${enkfJumpDetect})`);
    assert.ok(enkfConvTime !== null && enkfConvTime < 1.0, `EnKF payload convergence >= 1.0 s (${enkfConvTime})`);
    assert.ok(Math.abs(enkfMassEst.meanMap.mass - 2.4) < 0.08, `EnKF final mass error too high: ${enkfMassEst.meanMap.mass}`);

    // Deterministic save()/load() continuation test for EnKF
    const enkfResumed = makeEnkfMass();
    enkfResumed.load(enkfSnap);
    for (const item of replayObs) {
        enkfResumed.step(item.u, item.yObs, dt, Rmass);
    }
    assert.ok(
        Math.abs(enkfResumed.getParameterEstimates().meanMap.mass - enkfMassEst.meanMap.mass) < 1e-12,
        'EnKF save()/load() must reproduce identical trajectory deterministically'
    );

    console.log(
        `[Friction Drift 0.25->0.52] UKF RMSE=${ukfRmse.toFixed(4)} (final=${ukfFinal.toFixed(4)}), ` +
        `EnKF RMSE=${enkfRmse.toFixed(4)} (final=${enkfFinal.toFixed(4)}) | ` +
        `[EnKF Payload Jump] detectDelay=${enkfJumpDetect.toFixed(3)} s, convergeTime=${enkfConvTime.toFixed(3)} s, ` +
        `finalEst=${enkfMassEst.meanMap.mass.toFixed(4)} kg`
    );
});

// ============================================================================
// 3. CsrMatrix, Sparse Linear Solvers & Exact Sparse vs Dense Tet FEM Agreement
// ============================================================================

test('CsrMatrix, solveSparseLinearSystem (LDL^T / SSOR-PCG / Jacobi-PCG) & solveSparseGeneralizedEigenmodes match dense solver to < 1e-6', () => {
    const mesh = generateBoxTetMesh({
        length: 0.25,
        width: 0.04,
        height: 0.02,
        nx: 4,
        ny: 2,
        nz: 2,
    });
    const E = 200e9;
    const nu = 0.3;
    const rho = 7850;

    const denseFem = buildTetMeshMatrices({
        vertices: mesh.vertices,
        tets: mesh.tets,
        youngsModulus: E,
        poissonRatio: nu,
        density: rho,
        fixedVertexIndices: mesh.fixedRootIndices,
    });
    const sparseFem = buildSparseTetMeshMatrices({
        vertices: mesh.vertices,
        tets: mesh.tets,
        youngsModulus: E,
        poissonRatio: nu,
        density: rho,
        fixedVertexIndices: mesh.fixedRootIndices,
    });

    assert.equal(sparseFem.nFree, denseFem.nFree);
    assert.ok(sparseFem.K instanceof CsrMatrix);
    assert.ok(sparseFem.M instanceof CsrMatrix);
    assert.ok(sparseFem.K.rowPtr instanceof Int32Array);
    assert.ok(sparseFem.K.colIdx instanceof Int32Array);
    assert.ok(sparseFem.K.values instanceof Float64Array);

    // Verify sparse vs dense matrix entries match to machine precision
    const KdFromSparse = sparseFem.K.toDense();
    const MdFromSparse = sparseFem.M.toDense();
    let maxDiffK = 0.0;
    let maxDiffM = 0.0;
    let maxK = 0.0;
    let maxM = 0.0;
    for (let i = 0; i < denseFem.nFree; i++) {
        for (let j = 0; j < denseFem.nFree; j++) {
            maxK = Math.max(maxK, Math.abs(denseFem.K[i][j]));
            maxM = Math.max(maxM, Math.abs(denseFem.M[i][j]));
            maxDiffK = Math.max(maxDiffK, Math.abs(denseFem.K[i][j] - KdFromSparse[i][j]));
            maxDiffM = Math.max(maxDiffM, Math.abs(denseFem.M[i][j] - MdFromSparse[i][j]));
        }
    }
    assert.ok(maxDiffK / maxK < 1e-13, `Sparse K vs dense K mismatch: ${maxDiffK / maxK}`);
    assert.ok(maxDiffM / maxM < 1e-13, `Sparse M vs dense M mismatch: ${maxDiffM / maxM}`);

    // Test CsrMatrix matvec, dot, and symmetrize
    const n = sparseFem.nFree;
    const xTest = Float64Array.from({ length: n }, (_, i) => Math.sin(0.37 * (i + 1)));
    const yTest = Float64Array.from({ length: n }, (_, i) => Math.cos(0.51 * (i + 1)));
    const kx = sparseFem.K.matvec(xTest);
    let dotCheck = 0.0;
    for (let i = 0; i < n; i++) dotCheck += yTest[i] * kx[i];
    const dotDirect = sparseFem.K.dot(yTest, xTest);
    assert.ok(Math.abs(dotCheck - dotDirect) / Math.max(1.0, Math.abs(dotCheck)) < 1e-13);

    const asym = CsrMatrix.fromTriplets(3, [0, 0, 1, 2], [0, 1, 1, 2], [4, 2, 5, 6]);
    const sym = asym.symmetrize();
    assert.equal(sym.toDense()[0][1], 1.0);
    assert.equal(sym.toDense()[1][0], 1.0);

    // Test solveSparseLinearSystem across banded LDL^T, SSOR-PCG, and Jacobi-PCG
    const rhs = Float64Array.from({ length: n }, (_, i) => (i % 3 === 2 ? 10.0 : -2.0 * Math.sin(i)));
    const solBand = solveSparseLinearSystem(sparseFem.K, rhs, { solver: 'banded_ldlt', tol: 1e-11 });
    const solSsor = solveSparseLinearSystem(sparseFem.K, rhs, { solver: 'pcg', preconditioner: 'ssor', tol: 1e-11 });
    const solJac = solveSparseLinearSystem(sparseFem.K, rhs, { solver: 'pcg', preconditioner: 'jacobi', tol: 1e-10 });

    assert.ok(solBand.converged && solBand.relativeResidual < 1e-11, `Banded LDL^T relRes=${solBand.relativeResidual}`);
    assert.ok(solSsor.converged && solSsor.relativeResidual < 1e-10, `SSOR-PCG relRes=${solSsor.relativeResidual}`);
    assert.ok(solJac.converged && solJac.relativeResidual < 1e-9, `Jacobi-PCG relRes=${solJac.relativeResidual}`);

    // Verify factorBandedLDLT & solveBandedLDLT direct reuse
    const fac = factorBandedLDLT(sparseFem.K);
    assert.ok(fac !== null);
    const xDirect = solveBandedLDLT(fac, rhs);
    let maxSolDiff = 0.0;
    let solNorm = 0.0;
    for (let i = 0; i < n; i++) {
        maxSolDiff = Math.max(maxSolDiff, Math.abs(solBand.x[i] - solSsor.x[i]), Math.abs(xDirect[i] - solBand.x[i]));
        solNorm = Math.max(solNorm, Math.abs(solBand.x[i]));
    }
    assert.ok(maxSolDiff / solNorm < 1e-8, `Banded vs PCG solution diff: ${maxSolDiff / solNorm}`);

    // Compare solveSparseGeneralizedEigenmodes vs dense solveGeneralizedEigenmodes
    const numModes = 6;
    const denseModes = solveGeneralizedEigenmodes({ K: denseFem.K, M: denseFem.M, numModes });
    const sparseModesAuto = solveSparseGeneralizedEigenmodes({
        K: sparseFem.K,
        M: sparseFem.M,
        numModes,
        maxKrylov: 36,
        tol: 1e-10,
        seed: 42,
    });
    const sparseModesPcg = solveSparseGeneralizedEigenmodes({
        K: sparseFem.K,
        M: sparseFem.M,
        numModes,
        maxKrylov: 36,
        tol: 1e-9,
        cgTol: 1e-12,
        linearSolver: 'pcg',
        preconditioner: 'ssor',
        seed: 42,
    });

    let maxRelFreqErrAuto = 0.0;
    let maxRelFreqErrPcg = 0.0;
    for (let k = 0; k < numModes; k++) {
        const ref = denseModes.frequenciesHz[k];
        const errAuto = Math.abs(sparseModesAuto.frequenciesHz[k] - ref) / ref;
        const errPcg = Math.abs(sparseModesPcg.frequenciesHz[k] - ref) / ref;
        if (errAuto > maxRelFreqErrAuto) maxRelFreqErrAuto = errAuto;
        if (errPcg > maxRelFreqErrPcg) maxRelFreqErrPcg = errPcg;
    }

    assert.ok(maxRelFreqErrAuto < 1e-6, `Sparse(auto) vs Dense freq rel error=${maxRelFreqErrAuto}`);
    assert.ok(maxRelFreqErrPcg < 1e-6, `Sparse(PCG) vs Dense freq rel error=${maxRelFreqErrPcg}`);
    assert.ok(sparseModesAuto.orthogonalityErrorM < 1e-10, `M-orthogonality=${sparseModesAuto.orthogonalityErrorM}`);
    assert.ok(sparseModesAuto.eigenResidualMax < 1e-8, `Eigen-residual=${sparseModesAuto.eigenResidualMax}`);

    // Also verify non-zero shift Shift-Invert Lanczos (shift near mode 2)
    const sigma = 0.5 * (denseModes.eigenvalues[1] + denseModes.eigenvalues[2]);
    const shiftedModes = solveSparseGeneralizedEigenmodes({
        K: sparseFem.K,
        M: sparseFem.M,
        numModes: 3,
        shift: sigma,
        maxKrylov: 28,
        tol: 1e-9,
        seed: 42,
    });
    assert.ok(shiftedModes.eigenResidualMax < 1e-7, `Shifted Lanczos residual=${shiftedModes.eigenResidualMax}`);
    assert.ok(shiftedModes.orthogonalityErrorM < 1e-10);
    // Modes 1 and 2 (0-indexed) should be recovered among the 3 modes closest to sigma
    const shiftedFreqs = Array.from(shiftedModes.frequenciesHz);
    const hasMode2 = shiftedFreqs.some(f => Math.abs(f - denseModes.frequenciesHz[1]) / denseModes.frequenciesHz[1] < 1e-6);
    const hasMode3 = shiftedFreqs.some(f => Math.abs(f - denseModes.frequenciesHz[2]) / denseModes.frequenciesHz[2] < 1e-6);
    assert.ok(hasMode2 && hasMode3, `Shifted Lanczos did not capture modes around shift: ${shiftedFreqs}`);

    console.log(
        `[Sparse vs Dense 108-DOF] maxFreqRelErr(banded)=${maxRelFreqErrAuto.toExponential(2)}, ` +
        `maxFreqRelErr(SSOR-PCG)=${maxRelFreqErrPcg.toExponential(2)}, ` +
        `M-ortho=${sparseModesAuto.orthogonalityErrorM.toExponential(2)}, ` +
        `res=${sparseModesAuto.eigenResidualMax.toExponential(2)}`
    );
});

// ============================================================================
// 4. Large 3D Tetrahedral Mesh (> 1,200 Free DOFs) Sparse Lanczos Benchmark
// ============================================================================

test('Sparse CSR FEM + Shift-Invert Lanczos solves > 1,200 free DOF 3D cantilever beam cleanly in seconds', () => {
    const length = 0.25;
    const width = 0.06;
    const height = 0.04;
    const E = 200e9;
    const nu = 0.3;
    const rho = 7850;

    // nx=14, ny=5, nz=5 -> 15*6*6 = 540 vertices; 36 fixed at root -> 504 free vertices = 1,512 free DOFs!
    const mesh = generateBoxTetMesh({ length, width, height, nx: 14, ny: 5, nz: 5 });

    const tAsm0 = performance.now();
    const sparseFem = buildSparseTetMeshMatrices({
        vertices: mesh.vertices,
        tets: mesh.tets,
        youngsModulus: E,
        poissonRatio: nu,
        density: rho,
        fixedVertexIndices: mesh.fixedRootIndices,
    });
    const asmMs = performance.now() - tAsm0;

    assert.equal(sparseFem.nFree, 1512, `Expected 1512 free DOFs, got ${sparseFem.nFree}`);
    assert.ok(sparseFem.nFree > 1200);
    // Verify genuine sparsity (nnz << n^2)
    const densityRatio = sparseFem.nnzK / (sparseFem.nFree * sparseFem.nFree);
    assert.ok(densityRatio < 0.05, `Expected sparse K density < 5%, got ${(densityRatio * 100).toFixed(2)}%`);

    const tSolve0 = performance.now();
    const modes = solveSparseGeneralizedEigenmodes({
        K: sparseFem.K,
        M: sparseFem.M,
        numModes: 6,
        shift: 0.0,
        maxKrylov: 48,
        tol: 1e-8,
        cgTol: 1e-11,
        seed: 42,
        modalDampingRatio: 0.01,
    });
    const solveMs = performance.now() - tSolve0;

    // Euler-Bernoulli analytical reference for 1st vertical (z) and lateral (y) bending modes
    const area = width * height;
    const Iz = (width * Math.pow(height, 3)) / 12.0; // bending in z (softer axis)
    const Iy = (height * Math.pow(width, 3)) / 12.0; // bending in y (stiffer axis)
    const beta1 = 1.8751040687;
    const f1zEB = (beta1 * beta1) / (2 * Math.PI * length * length) * Math.sqrt((E * Iz) / (rho * area));
    const f1yEB = (beta1 * beta1) / (2 * Math.PI * length * length) * Math.sqrt((E * Iy) / (rho * area));
    const f1AxialExact = (1.0 / (4.0 * length)) * Math.sqrt(E / rho);

    assert.equal(modes.nModes, 6);
    assert.ok(modes.converged, 'Sparse Lanczos must converge on 1,512-DOF cantilever');
    assert.ok(modes.orthogonalityErrorM < 1e-8, `M-orthogonality error ${modes.orthogonalityErrorM} >= 1e-8`);
    assert.ok(modes.eigenResidualMax < 1e-5, `Eigen-residual ${modes.eigenResidualMax} >= 1e-5`);
    assert.ok(solveMs < 10000, `Expected 1,512-DOF solve well under 10s, took ${solveMs} ms`);

    // Physical mode ordering: 1st z-bending < 1st y-bending < 2nd bending/torsion
    const f0 = modes.frequenciesHz[0];
    const f1 = modes.frequenciesHz[1];
    const f2 = modes.frequenciesHz[2];
    assert.ok(f0 > 0 && f0 < f1 && f1 < f2, `Expected ascending physical bending modes, got [${f0}, ${f1}, ${f2}]`);

    // Linear CST 3D elasticity with root Poisson clamping is ~10-18% stiffer than 1D thin-beam EB
    const relErrF0 = Math.abs(f0 - f1zEB) / f1zEB;
    const relErrF1 = Math.abs(f1 - f1yEB) / f1yEB;
    assert.ok(relErrF0 < 0.20, `1st z-bending (${f0.toFixed(2)} Hz) too far from EB (${f1zEB.toFixed(2)} Hz)`);
    assert.ok(relErrF1 < 0.20, `1st y-bending (${f1.toFixed(2)} Hz) too far from EB (${f1yEB.toFixed(2)} Hz)`);

    // Verify 1st axial mode on 1,512-DOF mesh matches exact 1D wave speed (1/(4L) * sqrt(E/rho))
    const axialFreqs = Array.from(modes.frequenciesHz);
    const closestAxial = axialFreqs.reduce((best, f) =>
        Math.abs(f - f1AxialExact) < Math.abs(best - f1AxialExact) ? f : best
    );
    const axialRelErr = Math.abs(closestAxial - f1AxialExact) / f1AxialExact;
    assert.ok(
        axialRelErr < 0.05,
        `Expected axial mode near ${f1AxialExact.toFixed(2)} Hz, closest=${closestAxial.toFixed(2)} Hz (err=${(axialRelErr * 100).toFixed(2)}%)`
    );

    // Pure 1D axial bar mode validation on a large sparse 3D tet mesh (nu = 0 -> exact wave speed c = sqrt(E/rho))
    const axialBarMesh = generateBoxTetMesh({ length: 0.5, width: 0.05, height: 0.05, nx: 40, ny: 3, nz: 3 });
    const axialFixedDofs = [];
    const rootSet = new Set(axialBarMesh.fixedRootIndices);
    for (let v = 0; v < axialBarMesh.vertices.length; v++) {
        if (rootSet.has(v)) {
            axialFixedDofs.push(3 * v, 3 * v + 1, 3 * v + 2);
        } else {
            axialFixedDofs.push(3 * v + 1, 3 * v + 2);
        }
    }
    const axialBarFem = buildSparseTetMeshMatrices({
        vertices: axialBarMesh.vertices,
        tets: axialBarMesh.tets,
        youngsModulus: E,
        poissonRatio: 0.0,
        density: rho,
        fixedDofs: axialFixedDofs,
    });
    const axialBarModes = solveSparseGeneralizedEigenmodes({
        K: axialBarFem.K,
        M: axialBarFem.M,
        numModes: 3,
        maxKrylov: 24,
        tol: 1e-10,
    });
    const fAxialBarExact = (1.0 / (4.0 * 0.5)) * Math.sqrt(E / rho);
    const axialBarErr = Math.abs(axialBarModes.frequenciesHz[0] - fAxialBarExact) / fAxialBarExact;
    assert.ok(
        axialBarErr < 0.002,
        `Sparse axial bar error ${(axialBarErr * 100).toFixed(4)}% (got ${axialBarModes.frequenciesHz[0].toFixed(2)} Hz, exact ${fAxialBarExact.toFixed(2)} Hz)`
    );
    assert.ok(axialBarModes.orthogonalityErrorM < 1e-10);
    assert.ok(axialBarModes.eigenResidualMax < 1e-8);

    // Plug directly into GeneralizedModalElastodynamics and verify passivity!
    const modal = new GeneralizedModalElastodynamics({
        omegas: modes.omegas,
        modeShapes: modes.modeShapes,
        dampingRatios: modes.dampingRatios,
        freeDofs: sparseFem.freeDofs,
        totalDofs: sparseFem.totalDofs,
        dofsPerNode: 3,
    });
    const tipForce = new Float64Array(sparseFem.totalDofs);
    for (const vIdx of mesh.tipIndices) tipForce[3 * vIdx + 2] = 2.0 / mesh.tipIndices.length;
    const passivity = verifyModalPassivity(modal, {
        forceSchedule: (step) => (step < 20 ? tipForce : null),
        dt: 1 / 240,
        steps: 120,
    });
    assert.ok(passivity.passed, 'Modal integration driven by sparse Lanczos modes must be strictly passive');

    console.log(
        `[Sparse 1,512-DOF Cantilever] asm=${asmMs.toFixed(1)} ms, solve=${solveMs.toFixed(1)} ms ` +
        `(solver=${modes.solverUsed}, krylovDim=${modes.krylovDim}, nnzK=${sparseFem.nnzK}, density=${(densityRatio * 100).toFixed(2)}%), ` +
        `f1z=${f0.toFixed(2)} Hz (EB=${f1zEB.toFixed(2)} Hz, err=${(relErrF0 * 100).toFixed(2)}%), ` +
        `f1y=${f1.toFixed(2)} Hz (EB=${f1yEB.toFixed(2)} Hz, err=${(relErrF1 * 100).toFixed(2)}%), ` +
        `fAxial=${closestAxial.toFixed(2)} Hz (exact=${f1AxialExact.toFixed(2)} Hz, err=${(axialRelErr * 100).toFixed(2)}%), ` +
        `M-ortho=${modes.orthogonalityErrorM.toExponential(2)}, maxRes=${modes.eigenResidualMax.toExponential(2)}`
    );
});

// ============================================================================
// 5. ParallelInversePool — Multi-Core worker_threads Batch, Multi-Start,
//    Parallel EKI & Graceful Fallback
// ============================================================================

test('ParallelInversePool executes worker_threads batches, multi-start, and parallel EKI with exact ordering, real speedup, and clean shutdown', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commandagi-parallel-pool-'));
    const workerModulePath = path.join(tmpDir, 'physics-worker.mjs');

    // Genuine CPU-bound nonlinear oscillator + Stribeck friction forward rollout worker
    const workerSource = `
function rolloutOscillator(params, ctx) {
    const [m, k, c] = params;
    const dt = ctx.dt ?? 0.002;
    const steps = ctx.steps ?? 3500;
    const sampleStride = ctx.sampleStride ?? 175;
    let x = 0.0;
    let v = 0.0;
    const samples = [];
    for (let s = 0; s < steps; s++) {
        const t = s * dt;
        const u = 14.0 * Math.sin(3.5 * t) + 9.0 * Math.cos(7.1 * t) + 5.0 * Math.sin(1.4 * t);
        const fNL = 2.0 * Math.tanh(4.0 * v);
        // RK2 midpoint
        const a1 = (u - c * v - k * x - fNL) / m;
        const xMid = x + 0.5 * dt * v;
        const vMid = v + 0.5 * dt * a1;
        const a2 = (u - c * vMid - k * xMid - 2.0 * Math.tanh(4.0 * vMid)) / m;
        x += dt * vMid;
        v += dt * a2;
        if ((s + 1) % sampleStride === 0) {
            samples.push(x, v);
        }
    }
    return samples;
}

export function evaluateCandidate(candidate, ctx, meta) {
    const pred = rolloutOscillator(candidate.params ?? candidate, ctx);
    const obs = ctx.obs;
    const sigma = ctx.sigma ?? 0.02;
    let loss = 0.0;
    const residual = new Array(pred.length);
    for (let i = 0; i < pred.length; i++) {
        const r = (pred[i] - obs[i]) / sigma;
        residual[i] = r;
        loss += 0.5 * r * r;
    }
    return {
        id: candidate.id ?? meta.index,
        index: meta.index,
        loss,
        residual,
        checksum: pred[pred.length - 1],
    };
}

export function runLocalOptimization(startVec, ctx) {
    const bounds = ctx.bounds;
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    const evalLoss = (p) => {
        const pred = rolloutOscillator(p, ctx);
        const obs = ctx.obs;
        let s = 0.0;
        for (let i = 0; i < pred.length; i++) {
            const d = (pred[i] - obs[i]) / (ctx.sigma ?? 0.02);
            s += 0.5 * d * d;
        }
        return s;
    };

    let best = startVec.map((v, i) => clamp(v, bounds[i][0], bounds[i][1]));
    let bestLoss = evalLoss(best);
    let step = bounds.map(b => 0.12 * (b[1] - b[0]));

    for (let iter = 0; iter < 36; iter++) {
        let improved = false;
        for (let d = 0; d < best.length; d++) {
            for (const dir of [-1, 1]) {
                const cand = [...best];
                cand[d] = clamp(cand[d] + dir * step[d], bounds[d][0], bounds[d][1]);
                const l = evalLoss(cand);
                if (l < bestLoss) {
                    bestLoss = l;
                    best = cand;
                    improved = true;
                }
            }
        }
        if (!improved) {
            for (let d = 0; d < step.length; d++) step[d] *= 0.5;
        }
    }
    return { bestVector: best, bestLoss };
}

export function evaluateEnsembleMember(vec, ctx) {
    const pred = rolloutOscillator(vec, ctx);
    const obs = ctx.obs;
    const sigma = ctx.sigma ?? 0.02;
    const residual = new Array(pred.length);
    for (let i = 0; i < pred.length; i++) {
        residual[i] = (pred[i] - obs[i]) / sigma;
    }
    return { residual };
}
`;
    fs.writeFileSync(workerModulePath, workerSource, 'utf8');

    const availCores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
    const numWorkers = Math.max(2, Math.min(availCores, 8));
    const pool = new ParallelInversePool({
        numWorkers,
        workerModulePath,
        exportName: 'evaluateCandidate',
    });

    try {
        // Generate ground-truth trajectory using sequential fallback
        const trueParams = [1.8, 24.0, 2.2];
        const ctxBase = { dt: 0.002, steps: 25000, sampleStride: 1250, sigma: 0.02 };
        const mod = await import(`file://${workerModulePath}`);
        // Generate noiseless reference observations by evaluating with zero obs
        const zeroCtx = { ...ctxBase, obs: new Array(40).fill(0) };
        const refRoll = mod.evaluateCandidate(trueParams, zeroCtx, { index: 0 });
        const obs = refRoll.residual.map(r => r * ctxBase.sigma);
        const sharedContext = { ...ctxBase, obs };

        // 1. Pre-warm workers and run parallel evaluateBatch (24 candidates)
        await pool.init({ workerModulePath, exportName: 'evaluateCandidate' });

        const candidates = Array.from({ length: 24 }, (_, i) => ({
            id: `cand_${i}`,
            params: [
                1.0 + 0.08 * i,
                16.0 + 0.7 * i,
                1.2 + 0.09 * i,
            ],
        }));

        const parallelBatch = await pool.evaluateBatch(candidates, sharedContext);
        assert.equal(parallelBatch.results.length, candidates.length);
        assert.equal(parallelBatch.mode, 'worker_threads');
        assert.ok(parallelBatch.workersUsed > 1, `Expected > 1 worker used, got ${parallelBatch.workersUsed}`);

        // Verify exact index-ordering and bit-exact agreement with sequential fallback
        const seqPool = new ParallelInversePool({
            numWorkers: 1,
            workerModulePath,
            exportName: 'evaluateCandidate',
        });
        const seqBatch = await seqPool.evaluateBatch(candidates.slice(0, 6), sharedContext);
        assert.equal(seqBatch.mode, 'sequential_fallback');
        assert.equal(seqBatch.workersUsed, 1);
        for (let i = 0; i < 6; i++) {
            assert.equal(parallelBatch.results[i].id, `cand_${i}`);
            assert.equal(parallelBatch.results[i].index, i);
            assert.equal(parallelBatch.results[i].loss, seqBatch.results[i].loss);
            assert.equal(parallelBatch.results[i].checksum, seqBatch.results[i].checksum);
        }
        await seqPool.close();

        // Check real multi-core speedup when >= 2 cores available
        if (availCores >= 2) {
            assert.ok(
                parallelBatch.speedup > 1.35,
                `Expected parallel batch speedup > 1.35x on ${availCores} cores, got ${parallelBatch.speedup.toFixed(2)}x`
            );
        }

        // 2. Test runParallelMultiStart (8 starts, lighter steps for fast test runtime)
        const optCtxBase = { dt: 0.002, steps: 3000, sampleStride: 150, sigma: 0.02 };
        const optZero = mod.evaluateCandidate(trueParams, { ...optCtxBase, obs: new Array(40).fill(0) }, { index: 0 });
        const optObs = optZero.residual.map(r => r * optCtxBase.sigma);
        const bounds = [[0.6, 4.0], [8.0, 45.0], [0.4, 6.0]];
        const optCtx = { ...optCtxBase, obs: optObs, bounds };

        const rng = makeSeededRng(404);
        const starts = Array.from({ length: 8 }, () => [
            bounds[0][0] + rng() * (bounds[0][1] - bounds[0][0]),
            bounds[1][0] + rng() * (bounds[1][1] - bounds[1][0]),
            bounds[2][0] + rng() * (bounds[2][1] - bounds[2][0]),
        ]);

        const msRes = await pool.runParallelMultiStart({
            starts,
            workerModulePath,
            exportName: 'runLocalOptimization',
            sharedContext: optCtx,
        });
        assert.equal(msRes.starts.length, 8);
        assert.equal(msRes.metrics.mode, 'worker_threads');
        assert.ok(msRes.bestLoss < 1.0, `Expected multi-start to find low-loss basin, got ${msRes.bestLoss}`);
        for (let d = 0; d < 3; d++) {
            const rel = Math.abs(msRes.bestVector[d] - trueParams[d]) / trueParams[d];
            assert.ok(rel < 0.05, `Multi-start param[${d}] rel error ${(rel * 100).toFixed(2)}% >= 5%`);
        }

        // 3. Test runParallelEnsembleKalman (24 members x 10 iterations)
        const rngEki = makeSeededRng(505);
        const initEnsemble = Array.from({ length: 24 }, () => [
            1.2 + 1.4 * rngEki(),
            16.0 + 18.0 * rngEki(),
            1.0 + 2.6 * rngEki(),
        ]);

        const ekiRes = await pool.runParallelEnsembleKalman({
            ensemble: initEnsemble,
            iterations: 10,
            workerModulePath,
            exportName: 'evaluateEnsembleMember',
            sharedContext: optCtx,
            bounds,
            inflationAlpha: 3.0,
            seed: 42,
        });
        assert.equal(ekiRes.iterations, 10);
        assert.equal(ekiRes.metrics.mode, 'worker_threads');
        assert.ok(ekiRes.bestLoss < 0.5, `Expected parallel EKI bestLoss < 0.5, got ${ekiRes.bestLoss}`);
        for (let d = 0; d < 3; d++) {
            const rel = Math.abs(ekiRes.ensembleMean[d] - trueParams[d]) / trueParams[d];
            assert.ok(rel < 0.05, `Parallel EKI param[${d}] rel error ${(rel * 100).toFixed(2)}% >= 5%`);
        }

        // 4. Test direct JS function closure sequential fallback
        const closureRes = await pool.evaluateBatch([1, 2, 3], { scale: 10 }, {
            evaluateFn: (cand, ctx) => cand * ctx.scale,
        });
        assert.deepEqual(closureRes.results, [10, 20, 30]);
        assert.equal(closureRes.mode, 'sequential_fallback');

        console.log(
            `[ParallelInversePool (${numWorkers} workers / ${availCores} cores)] ` +
            `batch24: wall=${parallelBatch.wallTimeMs.toFixed(1)} ms, serial=${parallelBatch.serialTimeMs.toFixed(1)} ms, ` +
            `speedup=${parallelBatch.speedup.toFixed(2)}x (workers=${parallelBatch.workersUsed}) | ` +
            `multiStart8: wall=${msRes.metrics.wallTimeMs.toFixed(1)} ms, speedup=${msRes.metrics.speedup.toFixed(2)}x, bestLoss=${msRes.bestLoss.toExponential(2)} | ` +
            `parallelEKI(24x10): wall=${ekiRes.metrics.wallTimeMs.toFixed(1)} ms, speedup=${ekiRes.metrics.speedup.toFixed(2)}x, ` +
            `mean=[${ekiRes.ensembleMean.map(v => v.toFixed(3)).join(', ')}] (truth=[${trueParams.join(', ')}])`
        );
    } finally {
        await pool.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

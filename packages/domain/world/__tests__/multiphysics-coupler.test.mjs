import test from 'node:test';
import assert from 'node:assert/strict';
import RAPIER from '@dimforge/rapier3d-compat';

import { SimEngine } from '../../../runtime/adapters/sim-engine.js';
import { snapshotOf, loadSnapshot } from '../../../runtime/adapters/sim-snapshot.js';
import {
    SOFT_TISSUE_MATERIALS,
    VolumetricSoftTissueBody,
    buildSoftTissuePad,
    computeElectromechanicalTorque,
    evaluateThermalFriction,
    evaluateAndradeViscosity,
    MultiphysicsCoupler,
} from '../multiphysics-coupler.js';
import {
    COUPLING_MODES,
    SUBSYSTEM_COUPLING_GRAPH,
    auditCouplingGraph,
    generateBoxTetMesh,
} from '../multiphysics-coupling.js';

let rapierReady = null;
async function getRapier() {
    if (!rapierReady) {
        rapierReady = (async () => {
            await RAPIER.init({});
            return RAPIER;
        })();
    }
    return rapierReady;
}

// ============================================================================
// 1. Volumetric Soft-Tissue Compression, Newton's 3rd Law & Muscle Stiffening
// ============================================================================

test('VolumetricSoftTissueBody on real SimEngine: indentation > 2 mm, F_support ~= mg, muscle stiffening, zero penetration blowup', async () => {
    const rapier = await getRapier();
    const indenterMass = 4.0; // kg (~4.8 kPa physiological sitting/pressing load)
    const g = 9.81;
    const expectedWeightN = indenterMass * g; // 39.24 N

    function makeTissueScene(muscleActivation) {
        return {
            name: `soft-tissue-act-${muscleActivation}`,
            hz: 60,
            gravity: [0, 0, -g],
            bodies: [
                {
                    // Fixed host bone / rigid platform: top face at z = 0.04 m
                    id: 'bone',
                    type: 'fixed',
                    at: [0, 0, 0.02],
                    shape: { type: 'box', hx: 0.12, hy: 0.12, hz: 0.02 },
                },
                {
                    // Weighted dynamic Rapier3D indenter: bottom starts at z = 0.081 m (1 mm above tissue top z = 0.080 m)
                    id: 'indenter',
                    type: 'dynamic',
                    at: [0, 0, 0.101],
                    mass: indenterMass,
                    linear_damping: 1.5,
                    angular_damping: 3.0,
                    shape: { type: 'box', hx: 0.045, hy: 0.045, hz: 0.02 },
                },
            ],
            multiphysics: {
                iterations: 3,
                softTissues: [
                    {
                        id: 'thigh_tissue',
                        parentBodyId: 'bone',
                        dimensions: [0.16, 0.16, 0.04], // z in [0.04, 0.08]
                        grid: [3, 3, 2],
                        offsetLocal: [0, 0, 0.04], // centered at bone.z + 0.04 = 0.06
                        anchorFace: 'bottom',
                        layers: [
                            { material: 'muscle', fraction: 0.65 },
                            { material: 'adipose', fraction: 0.25 },
                            { material: 'skin', fraction: 0.10 },
                        ],
                        muscleActivation,
                        contactRadius: 0.0015,
                        contactStiffness: 2.5e4,
                        contactDamping: 160.0,
                        substeps: 24,
                        thermalNodeId: 'tissue_heat',
                    },
                ],
                thermalNodes: [
                    { id: 'tissue_heat', capacitanceJPerK: 20.0, temperatureC: 37.0, ambientConductanceWPerK: 0.1 },
                ],
            },
        };
    }

    // Run relaxed muscle (a = 0.0) vs contracted muscle (a = 0.9) on real Rapier3D
    const engRelaxed = new SimEngine(makeTissueScene(0.0), { rapier });
    const engContracted = new SimEngine(makeTissueScene(0.9), { rapier });

    let avgSupportRelaxed = 0;
    let avgSupportContracted = 0;
    const settleSteps = 120; // 2.0 s
    const sampleWindow = 30;

    for (let s = 0; s < settleSteps; s++) {
        engRelaxed.step();
        engContracted.step();
        if (s >= settleSteps - sampleWindow) {
            const stR = engRelaxed.multiphysicsState().softTissues.thigh_tissue;
            const stC = engContracted.multiphysicsState().softTissues.thigh_tissue;
            avgSupportRelaxed += (stR.reactionsOnBodies.indenter?.[2] ?? 0) / sampleWindow;
            avgSupportContracted += (stC.reactionsOnBodies.indenter?.[2] ?? 0) / sampleWindow;
        }
    }

    const stR = engRelaxed.multiphysicsState().softTissues.thigh_tissue;
    const stC = engContracted.multiphysicsState().softTissues.thigh_tissue;
    const indPosR = engRelaxed.bodies.get('indenter').rb.translation();
    const indPosC = engContracted.bodies.get('indenter').rb.translation();

    // 1. Physical indentation > 2 mm under 19.62 N load
    assert.ok(
        stR.maxIndentationM > 0.002,
        `Expected relaxed soft-tissue indentation > 2 mm, got ${(stR.maxIndentationM * 1000).toFixed(3)} mm`
    );

    // 2. Real reaction force supports weight F_support ~= mg (within 8%)
    const relSupportErrR = Math.abs(avgSupportRelaxed - expectedWeightN) / expectedWeightN;
    const relSupportErrC = Math.abs(avgSupportContracted - expectedWeightN) / expectedWeightN;
    assert.ok(
        relSupportErrR < 0.08,
        `Relaxed soft-tissue support force ${avgSupportRelaxed.toFixed(3)} N should match mg=${expectedWeightN.toFixed(3)} N (err=${(relSupportErrR * 100).toFixed(2)}%)`
    );
    assert.ok(
        relSupportErrC < 0.08,
        `Contracted soft-tissue support force ${avgSupportContracted.toFixed(3)} N should match mg=${expectedWeightN.toFixed(3)} N (err=${(relSupportErrC * 100).toFixed(2)}%)`
    );

    // 3. Exact Newton's 3rd law: internal tet force sum == 0 & anchor bone takes downward load
    assert.ok(stR.netMomentumError < 1e-10, `Internal Newton 3rd-law error ${stR.netMomentumError}`);
    assert.ok(
        stR.reactionOnParent[2] < -0.5 * expectedWeightN,
        `Host bone should receive downward anchor reaction load, got Fz=${stR.reactionOnParent[2].toFixed(3)} N`
    );

    // 4. Muscle-activation stiffening: a = 0.9 compresses measurably LESS than a = 0.0
    assert.ok(
        stC.maxIndentationM < stR.maxIndentationM * 0.85,
        `Contracted muscle (a=0.9, ind=${(stC.maxIndentationM * 1000).toFixed(3)} mm) must compress measurably less than relaxed (a=0.0, ind=${(stR.maxIndentationM * 1000).toFixed(3)} mm)`
    );
    assert.ok(
        indPosC.z > indPosR.z + 0.0005,
        `Indenter on contracted muscle (z=${indPosC.z.toFixed(5)} m) must sit measurably higher than on relaxed muscle (z=${indPosR.z.toFixed(5)} m)`
    );

    // 5. Zero penetration blowup: indenter bottom stays strictly above bone top (z = 0.04 m)
    const indBottomR = indPosR.z - 0.02;
    assert.ok(indBottomR > 0.045 && indBottomR < 0.080, `Indenter bottom out of physical tissue bounds: ${indBottomR.toFixed(4)} m`);
    assert.ok(Number.isFinite(stR.elasticEnergyJ) && stR.elasticEnergyJ > 0);
    // Viscoelastic hysteresis heated the coupled thermal node
    assert.ok(engRelaxed.multiphysicsState().audit.dissipatedThermalJ > 0);
});

// ============================================================================
// 2. Bidirectional Structural Vibration <-> Rapier3D Mechanical Feedback
// ============================================================================

test('Bidirectional Rigid <-> Structural Vibration compliance alters real Rapier3D rebound velocity with 0 passivity violations', async () => {
    const rapier = await getRapier();

    function makeImpactScene(withVibration) {
        return {
            name: withVibration ? 'vibration-coupled-impact' : 'rigid-control-impact',
            hz: 240,
            gravity: [0, 0, -9.81],
            bodies: [
                {
                    // Elastic mount plate: top at z = 0.02 m
                    id: 'mount',
                    type: 'fixed',
                    at: [0, 0, 0.0],
                    restitution: 0.8,
                    friction: 0.2,
                    shape: { type: 'box', hx: 0.2, hy: 0.2, hz: 0.02 },
                },
                {
                    // Dynamic 1.0 kg striker dropped from 0.20 m above mount
                    id: 'striker',
                    type: 'dynamic',
                    at: [0, 0, 0.25],
                    mass: 1.0,
                    restitution: 0.8,
                    friction: 0.2,
                    shape: { type: 'sphere', r: 0.03 },
                },
            ],
            ...(withVibration ? {
                multiphysics: {
                    iterations: 3,
                    vibrationStructures: [
                        {
                            id: 'elastic_mount_beam',
                            hostBodyId: 'mount',
                            material: 'aluminum_6061',
                            geometry: 'beam',
                            lengthM: 0.35,
                            widthM: 0.06,
                            thicknessM: 0.015,
                            nModes: 6,
                            couplingGain: 1.0,
                            impedanceAlpha: 0.85,
                            substeps: 8,
                        },
                    ],
                },
            } : {}),
        };
    }

    const engRigid = new SimEngine(makeImpactScene(false), { rapier });
    const engCoupled = new SimEngine(makeImpactScene(true), { rapier });

    let peakReboundRigid = -Infinity;
    let peakReboundCoupled = -Infinity;
    let maxModalEnergyJ = 0;
    let totalFeedbackImpulseNS = 0;

    for (let s = 0; s < 120; s++) {
        engRigid.step();
        engCoupled.step();
        const vzR = engRigid.bodies.get('striker').rb.linvel().z;
        const vzC = engCoupled.bodies.get('striker').rb.linvel().z;
        if (vzR > peakReboundRigid) peakReboundRigid = vzR;
        if (vzC > peakReboundCoupled) peakReboundCoupled = vzC;

        const mp = engCoupled.multiphysicsState();
        const vs = mp.vibrationStructures.elastic_mount_beam;
        if (vs.modalEnergyJ > maxModalEnergyJ) maxModalEnergyJ = vs.modalEnergyJ;
        totalFeedbackImpulseNS += vs.feedbackImpulseNS;
    }

    const audit = engCoupled.multiphysicsState().audit;

    assert.ok(peakReboundRigid > 0.5, `Rigid control should rebound clearly, got vz=${peakReboundRigid.toFixed(4)} m/s`);
    const incidentPotentialJ = 1.0 * 9.81 * (0.25 - 0.05); // m * g * dropHeight (~1.962 J)
    assert.ok(
        maxModalEnergyJ > 1e-4 && maxModalEnergyJ <= incidentPotentialJ,
        `Impact must excite real passive modal energy in (0, mgh=${incidentPotentialJ.toFixed(3)} J], got ${maxModalEnergyJ.toFixed(4)} J`
    );
    assert.ok(totalFeedbackImpulseNS > 0.05, `Coupler must apply real compliance feedback impulse, got ${totalFeedbackImpulseNS.toFixed(4)} N*s`);
    // TRUE mechanical feedback: elastic mount absorbs energy into modal vibration, reducing real Rapier rebound speed!
    const reboundDiff = peakReboundRigid - peakReboundCoupled;
    assert.ok(
        reboundDiff > 0.05,
        `Bidirectional modal compliance must measurably reduce Rapier3D rebound speed: rigid=${peakReboundRigid.toFixed(4)} m/s vs coupled=${peakReboundCoupled.toFixed(4)} m/s (diff=${reboundDiff.toFixed(4)} m/s)`
    );
    // Strict discrete passivity guarantee: ZERO violations across all 120 * 8 = 960 substeps!
    assert.equal(audit.passivityViolations, 0, `Expected 0 passivity violations, got ${audit.passivityViolations}`);

    // Also verify generalized 3D FEM tet structure works inside SimEngine.step() with 0 passivity violations
    const tetMesh = generateBoxTetMesh({ length: 0.25, width: 0.05, height: 0.03, nx: 3, ny: 1, nz: 1 });
    const femScene = makeImpactScene(false);
    femScene.name = 'fem-vibration-impact';
    femScene.multiphysics = {
        vibrationStructures: [
            {
                id: 'fem_mount',
                hostBodyId: 'mount',
                fem: {
                    material: 'steel_s235',
                    meshType: 'tet',
                    vertices: tetMesh.vertices,
                    tets: tetMesh.tets,
                    fixedVertexIndices: tetMesh.fixedRootIndices,
                    nModes: 4,
                },
                couplingGain: 1.0,
                substeps: 8,
            },
        ],
    };
    const engFem = new SimEngine(femScene, { rapier });
    let femPeakE = 0;
    for (let s = 0; s < 100; s++) {
        engFem.step();
        const e = engFem.multiphysicsState().vibrationStructures.fem_mount.modalEnergyJ;
        if (e > femPeakE) femPeakE = e;
    }
    assert.ok(femPeakE > 0, `FEM mount should be excited by real Rapier impact, got ${femPeakE}`);
    assert.equal(engFem.multiphysicsState().audit.passivityViolations, 0);
});

// ============================================================================
// 3. Bidirectional Contact Friction <-> Thermal <-> Live Rapier Collider mu(T)
// ============================================================================

test('Bidirectional Friction <-> Thermal <-> Rapier collider mu(T) measurably alters sliding deceleration + viscosity + wear', async () => {
    const rapier = await getRapier();

    function makeSlidingScene(coupled) {
        return {
            name: coupled ? 'thermal-friction-coupled' : 'isothermal-control',
            hz: 120,
            gravity: [0, 0, -9.81],
            bodies: [
                {
                    id: 'track',
                    type: 'fixed',
                    at: [0, 0, -0.05],
                    friction: 0.6,
                    restitution: 0.0,
                    shape: { type: 'box', hx: 25.0, hy: 2.0, hz: 0.05 },
                },
                {
                    id: 'slider',
                    type: 'dynamic',
                    at: [0, 0, 0.05],
                    vel: [10.0, 0, 0],
                    mass: 5.0,
                    friction: 0.6,
                    restitution: 0.0,
                    shape: { type: 'box', hx: 0.1, hy: 0.1, hz: 0.05 },
                },
            ],
            ...(coupled ? {
                multiphysics: {
                    iterations: 4,
                    tolerance: 1e-8,
                    thermalFrictionCouplings: [
                        {
                            id: 'slider_pad',
                            bodyId: 'slider',
                            counterBodyId: 'track',
                            updateCounterBody: true, // updates track/slider interface friction mu(T) cleanly
                            capacitanceJPerK: 6.0,   // thin friction pad thermal mass (heats rapidly under high slip power)
                            temperatureC: 22.0,
                            ambientConductanceWPerK: 0.1,
                            mu0: 0.6,
                            muMin: 0.12,
                            tempModel: 'thermal_softening', // brake fade: higher T -> lower mu(T)
                            tempCoeffPerK: 0.035,
                            heatPartition: 0.8,
                            wearCoeff: 5e-12,
                            fluidViscosity: {
                                eta0: 0.10, // Pa*s lubricant at T0
                                activationEnergyJPerMol: 24000.0,
                                refTempK: 295.15,
                            },
                        },
                    ],
                },
            } : {}),
        };
    }

    const engIso = new SimEngine(makeSlidingScene(false), { rapier });
    const engTherm = new SimEngine(makeSlidingScene(true), { rapier });

    const etaInitial = engTherm.multiphysicsState().thermalFriction.slider_pad.etaLive;
    const tempInitialC = engTherm.multiphysicsState().thermalFriction.slider_pad.temperatureC;

    for (let s = 0; s < 180; s++) { // 1.5 seconds of high-speed sliding
        engIso.step();
        engTherm.step();
    }

    const tf = engTherm.multiphysicsState().thermalFriction.slider_pad;
    const posIso = engIso.bodies.get('slider').rb.translation();
    const posTherm = engTherm.bodies.get('slider').rb.translation();
    const velIso = engIso.bodies.get('slider').rb.linvel();
    const velTherm = engTherm.bodies.get('slider').rb.linvel();
    const liveColliderMu = engTherm.bodies.get('slider').rb.collider(0).friction();

    // 1. Real frictional sliding power heated the thermal node substantially
    const deltaTC = tf.temperatureC - tempInitialC;
    assert.ok(deltaTC > 15.0, `Expected significant frictional heating > 15 C, got dT=${deltaTC.toFixed(2)} C`);

    // 2. Live Rapier collider friction was dynamically updated to mu(T) < mu0
    assert.ok(tf.muLive < 0.45, `Expected brake-fade mu(T) < 0.45, got ${tf.muLive.toFixed(4)}`);
    assert.ok(Math.abs(liveColliderMu - tf.muLive) < 1e-5, `Live Rapier collider friction ${liveColliderMu} must match mu(T)=${tf.muLive}`);

    // 3. TRUE physical feedback: thermally faded slider decelerates LESS and travels FARTHER in Rapier3D!
    assert.ok(
        posTherm.x > posIso.x + 0.5,
        `Brake-fade slider (x=${posTherm.x.toFixed(3)} m, vx=${velTherm.x.toFixed(3)}) must slide measurably farther than isothermal control (x=${posIso.x.toFixed(3)} m, vx=${velIso.x.toFixed(3)})`
    );

    // 4. Andrade viscosity eta(T) strictly decreased with heating, and Archard wear accumulated > 0
    assert.ok(tf.etaLive < etaInitial * 0.7, `Andrade viscosity should drop on heating: init=${etaInitial}, final=${tf.etaLive}`);
    assert.ok(tf.wearVolumeM3 > 0, `Archard wear volume should accumulate > 0, got ${tf.wearVolumeM3}`);

    // Also verify elastomer_grip constitutive law rises toward optimal temperature then softens
    const muCold = evaluateThermalFriction(290, { mu0: 0.7, tempModel: 'elastomer_grip', refTempK: 290, optimalTempK: 330 });
    const muOpt = evaluateThermalFriction(330, { mu0: 0.7, tempModel: 'elastomer_grip', refTempK: 290, optimalTempK: 330 });
    const muHot = evaluateThermalFriction(420, { mu0: 0.7, tempModel: 'elastomer_grip', refTempK: 290, optimalTempK: 330 });
    assert.ok(muOpt > muCold && muHot < muOpt, `Elastomer grip curve violated: cold=${muCold}, opt=${muOpt}, hot=${muHot}`);
    assert.ok(evaluateAndradeViscosity(350, { eta0: 0.1 }) < evaluateAndradeViscosity(293.15, { eta0: 0.1 }));
});

// ============================================================================
// 4. Bidirectional Electromechanical Back-EMF, Exact Power Balance & Thermal R(T)
// ============================================================================

test('Electromechanical back-EMF obeys exact P_elec === P_mech + P_Joule (< 1e-12), speed droop, thermal R(T), and live SimEngine coupling', async () => {
    // 1. Exact power conservation across operating regimes
    const regimes = [
        { busVoltageV: 48, angularVelocityRadS: 0.0, requestedTorqueNm: null },    // stall
        { busVoltageV: 48, angularVelocityRadS: 15.0, requestedTorqueNm: null },   // mid-speed full bus
        { busVoltageV: 48, angularVelocityRadS: 35.0, requestedTorqueNm: null },   // near no-load
        { busVoltageV: 48, angularVelocityRadS: 10.0, requestedTorqueNm: 5.0 },    // torque-controlled
        { busVoltageV: 48, angularVelocityRadS: 50.0, requestedTorqueNm: -2.0 },   // regenerative braking
        { busVoltageV: 24, angularVelocityRadS: 5.0, requestedTorqueNm: 100.0 },   // bus-sagged & current-limited
    ];

    for (const r of regimes) {
        const res = computeElectromechanicalTorque({
            ...r,
            kt: 0.15,
            ke: 0.15,
            resistance0Ohm: 0.8,
            temperatureK: 313.15,
            maxCurrentA: 30.0,
            gearRatio: 4.0,
        });
        assert.ok(
            res.powerBalanceErrorW < 1e-12,
            `Power balance error ${res.powerBalanceErrorW} >= 1e-12 W for regime ${JSON.stringify(r)}`
        );
        assert.ok(res.powerJouleW >= 0);
    }

    // 2. Back-EMF high-speed torque droop & thermal copper resistance R(T) stall torque reduction
    const atStallCold = computeElectromechanicalTorque({
        busVoltageV: 48, angularVelocityRadS: 0.0, kt: 0.15, ke: 0.15, resistance0Ohm: 1.2, temperatureK: 293.15, maxCurrentA: 80, gearRatio: 4,
    });
    const atHighSpeedCold = computeElectromechanicalTorque({
        busVoltageV: 48, angularVelocityRadS: 50.0, kt: 0.15, ke: 0.15, resistance0Ohm: 1.2, temperatureK: 293.15, maxCurrentA: 80, gearRatio: 4,
    });
    const atStallHot = computeElectromechanicalTorque({
        busVoltageV: 48, angularVelocityRadS: 0.0, kt: 0.15, ke: 0.15, resistance0Ohm: 1.2, temperatureK: 393.15, maxCurrentA: 80, gearRatio: 4,
    });

    assert.ok(
        atHighSpeedCold.torqueNm < atStallCold.torqueNm * 0.5,
        `Back-EMF must droop high-speed torque: stall=${atStallCold.torqueNm.toFixed(3)} N*m vs fast=${atHighSpeedCold.torqueNm.toFixed(3)} N*m`
    );
    assert.ok(
        atStallHot.resistanceOhm > atStallCold.resistanceOhm * 1.35,
        `Copper R(T) must rise at +100 K: cold=${atStallCold.resistanceOhm.toFixed(3)}, hot=${atStallHot.resistanceOhm.toFixed(3)}`
    );
    assert.ok(
        atStallHot.stallTorqueNm < atStallCold.stallTorqueNm * 0.75,
        `Heated motor winding must reduce stall torque: cold=${atStallCold.stallTorqueNm.toFixed(3)} vs hot=${atStallHot.stallTorqueNm.toFixed(3)}`
    );

    // 3. Live bidirectional SimEngine revolute PD motor coupled to electromechanical back-EMF + thermal winding node
    const rapier = await getRapier();
    const motorScene = {
        name: 'em-coupled-motor',
        hz: 120,
        gravity: [0, 0, -9.81],
        bodies: [
            { id: 'stator', type: 'fixed', at: [0, 0, 1.0], shape: { type: 'box', hx: 0.05, hy: 0.05, hz: 0.05 } },
            { id: 'rotor', type: 'dynamic', at: [0, 0, 1.0], mass: 0.5, shape: { type: 'box', hx: 0.25, hy: 0.02, hz: 0.02 } },
        ],
        constraints: [
            {
                id: 'drive-joint',
                type: 'revolute',
                a: 'stator',
                b: 'rotor',
                anchor_a: [0, 0, 0],
                anchor_b: [0, 0, 0],
                axis: [0, 1, 0],
                motor: { pd: { q: 0, dq: 0, tau: 0, kp: 0, kd: 0 }, max: 50, max_speed: 200 },
            },
        ],
        multiphysics: {
            iterations: 2,
            electromechanicalJoints: [
                {
                    motorId: 'drive-joint',
                    busVoltageV: 24.0,
                    kt: 0.2,
                    ke: 0.2,
                    resistance0Ohm: 1.5,
                    maxCurrentA: 25.0,
                    gearRatio: 3.0,
                    thermalNodeId: 'winding_temp',
                    capacitanceJPerK: 4.0,
                    temperatureC: 25.0,
                    ambientConductanceWPerK: 0.05,
                },
            ],
        },
    };

    const eng = new SimEngine(motorScene, { rapier });
    // Command a strong constant torque request; back-EMF limits speed and Joule heating warms winding
    eng.apply({ verb: 'pd', set: { 'drive-joint': { tau: 25.0, kp: 0, kd: 0 } } });
    const t0 = eng.multiphysicsState().electromechanical['drive-joint'].temperatureC;
    for (let s = 0; s < 120; s++) eng.step();

    const emState = eng.multiphysicsState().electromechanical['drive-joint'];
    assert.ok(emState.lastResult !== null);
    assert.ok(emState.lastResult.powerBalanceErrorW < 1e-12);
    assert.ok(emState.temperatureC > t0 + 0.5, `Motor Joule heat must raise winding temp: t0=${t0}, final=${emState.temperatureC.toFixed(3)} C`);
    // Speed is bounded by back-EMF no-load speed (24 / (3 * 0.2) = 40 rad/s)
    const rotorW = Math.abs(eng.bodies.get('rotor').rb.angvel().y);
    assert.ok(rotorW > 5.0 && rotorW <= 40.5, `Rotor speed ${rotorW.toFixed(2)} rad/s should spin up and stay bounded by back-EMF no-load speed 40 rad/s`);
});

// ============================================================================
// 5. Iterative Gauss-Seidel Convergence & Bit-Exact snapshotOf / loadSnapshot
// ============================================================================

test('Gauss-Seidel residual decreases monotonically AND snapshotOf/loadSnapshot is bit-for-bit identical across all coupled domains', async () => {
    const rapier = await getRapier();

    const fullScene = {
        name: 'full-multiphysics-determinism',
        hz: 120,
        gravity: [0, 0, -9.81],
        bodies: [
            { id: 'bone', type: 'fixed', at: [0, 0, 0.02], shape: { type: 'box', hx: 0.15, hy: 0.15, hz: 0.02 } },
            { id: 'indenter', type: 'dynamic', at: [0, 0, 0.102], mass: 1.5, linear_damping: 1.0, shape: { type: 'box', hx: 0.04, hy: 0.04, hz: 0.02 } },
            { id: 'mount', type: 'fixed', at: [1.0, 0, 0.0], restitution: 0.75, shape: { type: 'box', hx: 0.2, hy: 0.2, hz: 0.02 } },
            { id: 'striker', type: 'dynamic', at: [1.0, 0, 0.12], mass: 0.8, restitution: 0.75, shape: { type: 'sphere', r: 0.03 } },
            { id: 'track', type: 'fixed', at: [-2.0, 0, -0.05], friction: 0.65, shape: { type: 'box', hx: 5.0, hy: 1.0, hz: 0.05 } },
            { id: 'slider', type: 'dynamic', at: [-2.0, 0, 0.05], vel: [6.0, 0, 0], mass: 3.0, friction: 0.65, shape: { type: 'box', hx: 0.08, hy: 0.08, hz: 0.05 } },
        ],
        multiphysics: {
            iterations: 6,
            tolerance: 1e-12, // run multiple iterations to observe monotonic contraction
            relaxation: 0.65,
            softTissues: [
                {
                    id: 'pad_a',
                    parentBodyId: 'bone',
                    dimensions: [0.14, 0.14, 0.04],
                    grid: [2, 2, 2],
                    offsetLocal: [0, 0, 0.04],
                    material: 'silicone_elastomer',
                    collideWith: ['indenter'],
                    substeps: 16,
                },
            ],
            vibrationStructures: [
                {
                    id: 'beam_a',
                    hostBodyId: 'mount',
                    contactBodyIds: ['striker'],
                    material: 'aluminum_6061',
                    lengthM: 0.3,
                    widthM: 0.05,
                    thicknessM: 0.015,
                    nModes: 4,
                    substeps: 6,
                },
            ],
            thermalFrictionCouplings: [
                {
                    id: 'tf_a',
                    bodyId: 'slider',
                    counterBodyId: 'track',
                    capacitanceJPerK: 4.0,
                    temperatureC: 22.0,
                    mu0: 0.65,
                    tempModel: 'thermal_softening',
                    tempCoeffPerK: 0.03,
                    heatPartition: 0.75,
                },
            ],
        },
    };

    const engA = new SimEngine(fullScene, { rapier });
    let sawMonotonicReduction = false;

    for (let s = 0; s < 35; s++) {
        engA.step();
        const res = engA.multiphysicsState().audit.iterationResiduals;
        if (res.length >= 3 && res[0] > 1e-9) {
            let mono = true;
            for (let k = 1; k < res.length; k++) {
                if (res[k] > res[k - 1] + 1e-12) {
                    mono = false;
                    break;
                }
            }
            if (mono && res[res.length - 1] < res[0]) {
                sawMonotonicReduction = true;
            }
        }
    }
    assert.ok(sawMonotonicReduction, 'Expected Gauss-Seidel iterations to reduce interface residual monotonically');

    // Capture full snapshot mid-run, continue engA for 25 steps, restore fresh engB from snapshot and step 25 steps
    const snap = snapshotOf(engA);
    assert.ok(snap.coupler !== null, 'snapshotOf must capture coupler state');

    for (let s = 0; s < 25; s++) engA.step();

    const engB = new SimEngine(fullScene, { rapier });
    loadSnapshot(engB, snap);
    for (let s = 0; s < 25; s++) engB.step();

    // Verify BIT-FOR-BIT identity across Rapier bodies, soft-tissue vertices, modal oscillators, thermal temperatures & audit!
    for (const bid of ['indenter', 'striker', 'slider']) {
        const pA = engA.bodies.get(bid).rb.translation();
        const pB = engB.bodies.get(bid).rb.translation();
        const vA = engA.bodies.get(bid).rb.linvel();
        const vB = engB.bodies.get(bid).rb.linvel();
        assert.deepEqual(pB, pA, `Body ${bid} translation mismatch after loadSnapshot`);
        assert.deepEqual(vB, vA, `Body ${bid} velocity mismatch after loadSnapshot`);
    }

    const stA = engA.multiphysicsState();
    const stB = engB.multiphysicsState();

    // Soft-tissue vertex arrays bit-for-bit identical
    assert.deepEqual(Array.from(stB.softTissues.pad_a.positions), Array.from(stA.softTissues.pad_a.positions));
    assert.equal(stB.softTissues.pad_a.elasticEnergyJ, stA.softTissues.pad_a.elasticEnergyJ);

    // Modal displacements & energy bit-for-bit identical
    assert.deepEqual(stB.vibrationStructures.beam_a.patchDispM, stA.vibrationStructures.beam_a.patchDispM);
    assert.equal(stB.vibrationStructures.beam_a.modalEnergyJ, stA.vibrationStructures.beam_a.modalEnergyJ);

    // Thermal node temperature & live friction bit-for-bit identical
    assert.equal(stB.thermalFriction.tf_a.temperatureK, stA.thermalFriction.tf_a.temperatureK);
    assert.equal(stB.thermalFriction.tf_a.muLive, stA.thermalFriction.tf_a.muLive);
    assert.equal(stB.audit.dissipatedThermalJ, stA.audit.dissipatedThermalJ);
    assert.equal(stB.audit.stepCount, stA.audit.stepCount);
    assert.equal(stB.audit.passivityViolations, 0);
});

// ============================================================================
// 6. Zero-Overhead Unused Fast Path & Coupling Graph Integrity
// ============================================================================

test('Unused scene has null coupler (zero step overhead), passes snapshot round-trip, and SUBSYSTEM_COUPLING_GRAPH audit is valid', async () => {
    const rapier = await getRapier();
    const plainScene = {
        name: 'plain-fast-scene',
        hz: 60,
        gravity: [0, 0, -9.81],
        bodies: [
            { id: 'floor', type: 'fixed', at: [0, 0, -0.05], shape: { type: 'box', hx: 2, hy: 2, hz: 0.05 } },
            { id: 'box', type: 'dynamic', at: [0, 0, 0.5], mass: 1.0, shape: { type: 'box', hx: 0.1, hy: 0.1, hz: 0.1 } },
        ],
    };
    const eng = new SimEngine(plainScene, { rapier });
    assert.equal(eng.coupler, null);
    assert.equal(eng.multiphysicsState(), null);
    for (let i = 0; i < 10; i++) eng.step();
    const snap = snapshotOf(eng);
    assert.equal(snap.coupler, null);
    const eng2 = new SimEngine(plainScene, { rapier });
    loadSnapshot(eng2, snap);
    assert.equal(eng2.coupler, null);
    eng.step();
    eng2.step();
    assert.deepEqual(eng2.bodies.get('box').rb.translation(), eng.bodies.get('box').rb.translation());

    // Authoritative coupling graph audit includes new iteratively_converged bidirectional edges
    const audit = auditCouplingGraph(SUBSYSTEM_COUPLING_GRAPH);
    assert.equal(audit.valid, true, `Coupling graph audit failed: ${JSON.stringify(audit.errors)}`);
    assert.ok(audit.countsByMode[COUPLING_MODES.ITERATIVELY_CONVERGED] >= 3);
    assert.ok(audit.countsByMode[COUPLING_MODES.STAGGERED_BIDIRECTIONAL] >= 4);
    assert.ok(audit.countsByMode[COUPLING_MODES.MONOLITHIC] >= 1);
    assert.ok(Object.isFrozen(SOFT_TISSUE_MATERIALS));
    assert.ok(VolumetricSoftTissueBody && buildSoftTissuePad && MultiphysicsCoupler);
});

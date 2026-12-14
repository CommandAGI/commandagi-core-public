/**
 * Comprehensive Physical, Conservation, Convergence, Replay & Counterfactual Test Suite
 * for Living Structures, Native Small Quadruped Animal, and Conserved Material-Transfer Benchmark.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    GOLDEN_ANGLE_RAD,
    PLANT_SPECIES,
    POLLINATOR_SPECIES,
    LIVING_STRUCTURES_CAPABILITIES,
    DevelopmentalPlant,
    ArticulatedPollinator,
    stepPlantPollinatorCoupled,
    runPollinatorStiffnessReplay,
} from '../living-structures.js';

import {
    QUADRUPED_SPECIES,
    QUADRUPED_MUSCLE_SPECS,
    QUADRUPED_CAPABILITIES,
    QuadrupedAnimal,
    stepQuadruped,
} from '../quadruped-animal.js';

import {
    SUBSTRATE_PRESETS,
    TOOL_PRESETS,
    MATERIAL_TRANSFER_CAPABILITIES,
    TransferToolState,
    MaterialTransferSurface,
    compareMaterialMechanisms,
} from '../material-transfer.js';

// ============================================================================
// PART 1: Developmental Plants, Flowers & Articulated Pollinator
// ============================================================================

test('LivingStructures: developmental graph, golden-angle phyllotaxis, phototropism, gravitropism & water-stress counterfactual', () => {
    assert.ok(Math.abs((GOLDEN_ANGLE_RAD * 180 / Math.PI) - 137.507764) < 1e-4);
    assert.ok(LIVING_STRUCTURES_CAPABILITIES.demonstratedBehavior.length >= 4);

    // 1. Well-watered plant under angled lateral light (+X, +Z)
    const wetPlant = new DevelopmentalPlant({ seed: 101, species: 'meadow_daisy' });
    for (let d = 0; d < 18; d++) {
        wetPlant.growStep({
            dtDays: 1.0,
            lightDir: [0.65, 0.0, 0.76],
            gravityDir: [0, 0, -1],
            waterAvailability: 0.92,
        });
    }

    // 2. Water-deprived counterfactual plant (same seed, drought stress)
    const dryPlant = new DevelopmentalPlant({ seed: 101, species: 'meadow_daisy' });
    for (let d = 0; d < 18; d++) {
        dryPlant.growStep({
            dtDays: 1.0,
            lightDir: [0.65, 0.0, 0.76],
            gravityDir: [0, 0, -1],
            waterAvailability: 0.18,
        });
    }

    // 3. Different individual seed shows coherent trait variation
    const siblingPlant = new DevelopmentalPlant({ seed: 202, species: 'meadow_daisy' });
    for (let d = 0; d < 18; d++) {
        siblingPlant.growStep({ dtDays: 1.0, lightDir: [0, 0, 1], waterAvailability: 0.92 });
    }

    const wetSum = wetPlant.getSummary();
    const drySum = dryPlant.getSummary();

    // Phototropism: shoot tip leans clearly toward +X light
    assert.ok(wetSum.tipWorldPos[0] > 0.03, `Expected phototropic +X lean, got ${wetSum.tipWorldPos[0]}`);
    // Gravitropism: all roots point downward (-Z)
    assert.ok(wetSum.meanRootDepthM > 0.04, `Expected downward roots, got ${wetSum.meanRootDepthM}`);
    for (const r of wetPlant.roots) {
        assert.ok(r.dir[2] < -0.5, `Root ${r.id} should grow downward along gravityDir`);
    }
    // Golden-angle phyllotaxis spacing between consecutive leaves
    assert.ok(wetPlant.leaves.length >= 4, 'Plant should grow multiple phyllotaxis leaves');
    const dAz = wetPlant.leaves[1].azimuthRad - wetPlant.leaves[0].azimuthRad;
    assert.ok(Math.abs(dAz - GOLDEN_ANGLE_RAD) < 1e-9, `Expected golden-angle leaf spacing, got ${dAz}`);

    // Water-stress counterfactual: drought reduces elongation, wilts leaves, and stalls flower turgor opening
    assert.ok(wetSum.tipWorldPos[2] > drySum.tipWorldPos[2] * 1.15,
        `Well-watered shoot (${wetSum.tipWorldPos[2].toFixed(3)}) must outgrow water-stressed (${drySum.tipWorldPos[2].toFixed(3)})`);
    assert.ok(wetPlant.flowers.length === 1 && wetSum.flowerTurgorOpen01 > 0.65,
        `Well-watered flower should open via turgor (${wetSum.flowerTurgorOpen01})`);
    assert.ok(drySum.flowerTurgorOpen01 < wetSum.flowerTurgorOpen01 * 0.6,
        `Water-deprived flower (${drySum.flowerTurgorOpen01}) must open significantly less than watered (${wetSum.flowerTurgorOpen01})`);
    assert.ok(dryPlant.leaves[0].wiltingRad > wetPlant.leaves[0].wiltingRad + 0.15,
        'Water-deprived leaves must visibly wilt');

    // Individual seed variation
    assert.notEqual(wetPlant.individualTraits.heightScale, siblingPlant.individualTraits.heightScale);
});

test('LivingStructures: Euler-Bernoulli stem beam coupling, organ rigid transport, exact 1/(EI) scaling, spatial & temporal convergence', () => {
    // Straight uniform-like cantilever plant for exact analytical Euler-Bernoulli verification
    const buildCantilever = (stemSegments, stiffnessScale = 1.0) => {
        const p = new DevelopmentalPlant({
            seed: 77,
            species: 'meadow_daisy',
            stemSegments,
            stemStiffnessScale: stiffnessScale,
            straightStem: true,
        });
        for (let d = 0; d < 42; d++) {
            p.growStep({ dtDays: 1.0, lightDir: [0, 0, 1], waterAvailability: 1.0 });
        }
        // Make uniform cross-section along stem for exact analytical comparison delta = F L^3 / (3 E I)
        const rUni = 0.0014;
        const Iuni = (Math.PI / 4) * Math.pow(rUni, 4);
        for (const seg of p.internodes) {
            seg.radiusBaseM = rUni;
            seg.radiusTipM = rUni;
            seg.secondMomentAreaM4 = Iuni;
        }
        p.updateKinematics();
        return p;
    };

    const forceX = 0.0006; // 0.6 mN small-angle transverse tip load for linear Euler-Bernoulli regime

    // 1. Spatial refinement convergence (N = 4, 8, 16) toward exact analytical delta = F L^3 / (3 E I)
    const segCounts = [4, 8, 16];
    const errors = [];
    let analyticDelta = 0;
    for (const nSeg of segCounts) {
        const p = buildCantilever(nSeg, 1.0);
        const L = p.internodes.reduce((s, seg) => s + seg.lengthM, 0);
        const EI = p.internodes[0].youngsModulusPa * p.stemStiffnessScale * p.internodes[0].secondMomentAreaM4;
        analyticDelta = (forceX * Math.pow(L, 3)) / (3 * EI);

        const tipId = p.getTipNode().id;
        for (let i = 0; i < 1200; i++) {
            p.clearMechanicalLoads();
            p.applyMechanicalLoad({ targetType: 'node', targetId: tipId, forceN: [forceX, 0, 0] });
            p.stepMechanics(0.01);
        }
        const simDelta = p.getTipNode().worldPos[0];
        const relErr = Math.abs(simDelta - analyticDelta) / analyticDelta;
        errors.push({ nSeg, simDelta, analyticDelta, relErr });
    }

    assert.ok(errors[2].relErr < 0.01, `N=16 cantilever deflection error too large: ${(errors[2].relErr * 100).toFixed(3)}%`);
    assert.ok(errors[1].relErr < errors[0].relErr && errors[2].relErr < errors[1].relErr,
        `Spatial refinement should converge monotonically: ${JSON.stringify(errors)}`);

    // 2. Exact inverse stiffness scaling (halving stemStiffnessScale doubles deflection) + attached organ movement
    const stiffPlant = buildCantilever(8, 1.0);
    const softPlant = buildCantilever(8, 0.5);
    const leaf0Before = [...stiffPlant.leaves[stiffPlant.leaves.length - 1].worldOrigin];
    const flowerBefore = [...stiffPlant.flowers[0].worldPos];
    const petalBefore = [...stiffPlant.flowers[0].petals[0].worldTipPos];

    for (let i = 0; i < 600; i++) {
        stiffPlant.clearMechanicalLoads();
        stiffPlant.applyMechanicalLoad({ targetType: 'node', targetId: stiffPlant.getTipNode().id, forceN: [forceX, 0, 0] });
        stiffPlant.stepMechanics(0.01);

        softPlant.clearMechanicalLoads();
        softPlant.applyMechanicalLoad({ targetType: 'node', targetId: softPlant.getTipNode().id, forceN: [forceX, 0, 0] });
        softPlant.stepMechanics(0.01);
    }

    const dStiff = stiffPlant.getTipNode().worldPos[0];
    const dSoft = softPlant.getTipNode().worldPos[0];
    const stiffnessRatio = dSoft / dStiff;
    assert.ok(Math.abs(stiffnessRatio - 2.0) < 0.03,
        `Halving EI must double cantilever deflection (got ratio ${stiffnessRatio.toFixed(4)})`);

    // Counterfactual: bending the stem MUST displace attached leaf, flower receptacle, AND petals rigidly!
    const leaf0After = stiffPlant.leaves[stiffPlant.leaves.length - 1].worldOrigin;
    const flowerAfter = stiffPlant.flowers[0].worldPos;
    const petalAfter = stiffPlant.flowers[0].petals[0].worldTipPos;
    assert.ok(leaf0After[0] - leaf0Before[0] > 0.002, 'Attached leaf must move with bent stem');
    assert.ok(Math.abs((flowerAfter[0] - flowerBefore[0]) - dStiff) < 1e-6, 'Attached flower must move rigidly with stem tip');
    assert.ok(petalAfter[0] - petalBefore[0] > dStiff * 0.9, 'Attached petal must move with bent flower/stem');

    // 3. Time-step refinement convergence (dt = 0.02, 0.01, 0.005, 0.0025 s)
    const runDynamicAtDt = (dtS) => {
        const p = buildCantilever(6, 1.0);
        const tipId = p.getTipNode().id;
        const steps = Math.round(0.40 / dtS);
        for (let i = 0; i < steps; i++) {
            p.clearMechanicalLoads();
            p.applyMechanicalLoad({ targetType: 'node', targetId: tipId, forceN: [0.002, 0, 0] });
            p.stepMechanics(dtS);
        }
        return p.getTipNode().worldPos[0];
    };
    const x02 = runDynamicAtDt(0.02);
    const x01 = runDynamicAtDt(0.01);
    const x005 = runDynamicAtDt(0.005);
    const x0025 = runDynamicAtDt(0.0025);
    const err02 = Math.abs(x02 - x0025);
    const err01 = Math.abs(x01 - x0025);
    const err005 = Math.abs(x005 - x0025);
    assert.ok(err01 < err02 && err005 < err01,
        `Newmark time-step refinement must converge: err(0.02)=${err02}, err(0.01)=${err01}, err(0.005)=${err005}`);
});

test('LivingStructures: leaf tear damage persists across coarse/fine LOD retessellation and save/load replay', () => {
    const plant = new DevelopmentalPlant({ seed: 55, species: 'meadow_daisy' });
    for (let d = 0; d < 16; d++) plant.growStep({ dtDays: 1.0, waterAvailability: 0.9 });

    const targetLeaf = plant.leaves[1];
    const fineBefore = plant.extractPlantMesh({ lod: 'fine' });
    const coarseBefore = plant.extractPlantMesh({ lod: 'coarse' });
    const leafFineBefore = fineBefore.organTriangleMap.leaves.find(l => l.id === targetLeaf.id);
    const leafCoarseBefore = coarseBefore.organTriangleMap.leaves.find(l => l.id === targetLeaf.id);

    assert.ok(fineBefore.triangleCount > coarseBefore.triangleCount * 2.0, 'Fine LOD must have significantly more triangles than coarse LOD');
    assert.equal(leafFineBefore.skippedTornCells, 0);
    assert.equal(leafCoarseBefore.skippedTornCells, 0);

    // Tear the leaf in developmental state
    const tearRes = plant.tearLeaf(targetLeaf.id, { uCenter: 0.55, vCenter: 0.50, radiusU: 0.22, radiusV: 0.45, openToMargin: true });
    assert.ok(tearRes.intactAreaFraction < 0.88, `Expected missing area from tear, got intact=${tearRes.intactAreaFraction}`);

    const fineAfter = plant.extractPlantMesh({ lod: 'fine' });
    const coarseAfter = plant.extractPlantMesh({ lod: 'coarse' });
    const leafFineAfter = fineAfter.organTriangleMap.leaves.find(l => l.id === targetLeaf.id);
    const leafCoarseAfter = coarseAfter.organTriangleMap.leaves.find(l => l.id === targetLeaf.id);

    // Retessellating at EITHER coarse or fine LOD MUST preserve the torn cutout (never heal!)
    assert.ok(leafFineAfter.skippedTornCells > 0 && leafFineAfter.triangles < leafFineBefore.triangles,
        'Fine LOD retessellation must carve out torn leaf triangles');
    assert.ok(leafCoarseAfter.skippedTornCells > 0 && leafCoarseAfter.triangles < leafCoarseBefore.triangles,
        'Coarse LOD retessellation must ALSO preserve torn leaf cutout without healing');

    // Delete all meshes and reconstruct identically from .save() / .load()
    const snap = plant.save();
    const restored = DevelopmentalPlant.load(snap);
    const restoredFine = restored.extractPlantMesh({ lod: 'fine' });
    assert.equal(restoredFine.triangleCount, fineAfter.triangleCount);
    assert.deepEqual(Array.from(restoredFine.combinedMesh.positions), Array.from(fineAfter.combinedMesh.positions));

    // Bit-exact future growth & mechanics after save/load
    plant.growStep({ dtDays: 2.0, lightDir: [0.3, 0.2, 0.9], waterAvailability: 0.8 });
    restored.growStep({ dtDays: 2.0, lightDir: [0.3, 0.2, 0.9], waterAvailability: 0.8 });
    assert.deepEqual(plant.save(), restored.save(), 'Post-load plant evolution must be bit-exact');
});

test('LivingStructures: ArticulatedPollinator foraging sequence, honest metadata, ommatidia sampling, coupled stiffness replay & bit-exact save/load', () => {
    const plant = new DevelopmentalPlant({ seed: 42, species: 'meadow_daisy' });
    for (let d = 0; d < 16; d++) plant.growStep({ dtDays: 1.0, lightDir: [0.22, 0, 0.97], waterAvailability: 0.9 });

    const restPetal = plant.getPetalContactPoint(null, 0, 0.72);
    const bee = new ArticulatedPollinator({
        seed: 7,
        species: 'bumblebee',
        position: [restPetal.position[0] + 0.035, restPetal.position[1], restPetal.position[2] + 0.045],
    });

    // Honest modeling labels mandated by addendum
    assert.equal(bee.modelMetadata.flightModel, 'quasi_steady_blade_element_approx');
    assert.equal(bee.modelMetadata.behaviorModel, 'prescribed_foraging_fsm');
    assert.equal(bee.legs.length, 6);
    assert.equal(bee.wings.length, 4);
    assert.equal(bee.antennae.length, 2);
    assert.ok(bee.computeQuasiSteadyLiftN(1.0) > 0);

    // Compound-eye ommatidia ray sampler detects the flower
    const eyeHits = bee.sampleCompoundEye(plant, { ommatidiaCount: 48 });
    assert.equal(eyeHits.length, 48);
    assert.ok(eyeHits.some(h => h.hit && (h.organType === 'flower' || h.organType === 'leaf')),
        'Compound-eye ommatidia sampler should detect plant organs');

    // Bit-exact save/load replay of coupled pollinator-plant simulation
    for (let i = 0; i < 60; i++) stepPlantPollinatorCoupled(plant, bee, 0.005);
    const pSnap = plant.save();
    const bSnap = bee.save();
    const plant2 = DevelopmentalPlant.load(pSnap);
    const bee2 = ArticulatedPollinator.load(bSnap);
    for (let i = 0; i < 120; i++) {
        stepPlantPollinatorCoupled(plant, bee, 0.005);
        stepPlantPollinatorCoupled(plant2, bee2, 0.005);
    }
    assert.deepEqual(plant.save(), plant2.save(), 'Coupled plant replay must be bit-exact after save/load');
    assert.deepEqual(bee.save(), bee2.save(), 'Coupled pollinator replay must be bit-exact after save/load');

    // Counterfactual stiffness replay ("the flower takes the load"): 1.0x vs 0.5x stem stiffness
    const replay = runPollinatorStiffnessReplay({
        plantSeed: 42,
        plantSpecies: 'meadow_daisy',
        growDays: 24,
        pollinatorSeed: 7,
        pollinatorSpecies: 'bumblebee',
        stiffnessScales: [1.0, 0.5],
        durationS: 3.4,
        dtS: 0.005,
    });
    const [nominal, soft] = replay.results;

    // Must traverse the full foraging sequence
    for (const expectedPhase of ['approach', 'landing', 'shifting_load', 'probing', 'departure', 'departed']) {
        assert.ok(nominal.phasesVisited.includes(expectedPhase), `Missing foraging phase: ${expectedPhase}`);
    }
    assert.ok(nominal.peakContactForceN > bee.massKg * 9.80665 * 0.95, 'Landing contact force must reflect full insect weight + impact');
    assert.ok(nominal.nectarCollectedUl > 0.5, 'Probing should extract flower nectar');

    // Halving stem stiffness must ~double peak petal & stem deflection under identical insect load
    const petalDeflRatio = soft.peakPetalDeflectionM / nominal.peakPetalDeflectionM;
    const stemDeflRatio = soft.peakStemDeflectionM / nominal.peakStemDeflectionM;
    assert.ok(petalDeflRatio > 1.75 && petalDeflRatio < 2.25,
        `Halved stiffness should ~double peak petal deflection (got ${petalDeflRatio.toFixed(3)}x: ${nominal.peakPetalDeflectionM.toFixed(5)} vs ${soft.peakPetalDeflectionM.toFixed(5)} m)`);
    assert.ok(stemDeflRatio > 1.75 && stemDeflRatio < 2.25,
        `Halved stiffness should ~double peak stem deflection (got ${stemDeflRatio.toFixed(3)}x)`);

    // Post-departure damped elastic rebound frequency scales as sqrt(EI) -> slower on soft stem!
    assert.ok(nominal.reboundFreqHz !== null && soft.reboundFreqHz !== null, 'Should measure rebound oscillation frequencies');
    const freqRatio = soft.reboundFreqHz / nominal.reboundFreqHz;
    assert.ok(freqRatio > 0.55 && freqRatio < 0.85,
        `Halved stiffness rebound frequency ratio should be ~sqrt(0.5)=0.707 (got ${freqRatio.toFixed(3)}: ${soft.reboundFreqHz.toFixed(2)} vs ${nominal.reboundFreqHz.toFixed(2)} Hz)`);

    // Damped rebound settles back toward rest after bee departs
    assert.ok(nominal.finalResidualDeflectionM < nominal.peakStemDeflectionM * 0.25,
        'Flower stem must rebound back toward rest after departure');
});

// ============================================================================
// PART 2: Native Small Quadruped Animal
// ============================================================================

test('QuadrupedAnimal: native morphology, 24 muscle groups, exact allometric scaling (0.25 m vs 0.50 m)', () => {
    assert.equal(QUADRUPED_MUSCLE_SPECS.length, 24);
    assert.ok(QUADRUPED_CAPABILITIES.demonstratedBehavior.length >= 4);

    const small = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: 0.25 });
    const large = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: 0.50 });

    assert.equal(Object.keys(small.muscles).length, 24);
    assert.equal(Object.keys(small.segments).length, 19);
    assert.ok(small.integument.guardHairLengthM > 0 && small.integument.skinThicknessMm > 0);

    // Exact segment mass conservation
    const sumSegSmall = Object.values(small.segments).reduce((s, seg) => s + seg.massKg, 0);
    assert.ok(Math.abs(sumSegSmall - small.totalMassKg) < 1e-12);

    // Exact coherent allometric scaling laws for 2x shoulder height:
    //   m ~ L^3 = 8x, I ~ L^5 = 32x, muscle PCSA & F_max ~ L^2 = 4x, peak torque ~ L^3 = 8x
    const massRatio = large.totalMassKg / small.totalMassKg;
    const inertiaRatio = large.torsoInertiaKgM2[1] / small.torsoInertiaKgM2[1];
    const forceRatio = large.muscles.quadriceps_femoris_l.peakForceN / small.muscles.quadriceps_femoris_l.peakForceN;
    const torqueRatio = large.muscles.quadriceps_femoris_l.basePeakTorqueNm / small.muscles.quadriceps_femoris_l.basePeakTorqueNm;

    assert.ok(Math.abs(massRatio - 8.0) < 1e-9, `Expected 8x mass scaling, got ${massRatio}`);
    assert.ok(Math.abs(inertiaRatio - 32.0) < 1e-9, `Expected 32x inertia scaling, got ${inertiaRatio}`);
    assert.ok(Math.abs(forceRatio - 4.0) < 1e-9, `Expected 4x PCSA force scaling, got ${forceRatio}`);
    assert.ok(Math.abs(torqueRatio - 8.0) < 1e-9, `Expected 8x peak torque scaling, got ${torqueRatio}`);
});

test('QuadrupedAnimal: quiet stance (sum Fz ~= mg), thoracic breathing, yaw turning, low-step climb, perturbation recovery & zero-torque collapse counterfactual', () => {
    // 1. Quiet stance & thoracic breathing
    const fox = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: 0.36 });
    let minCirc = Infinity, maxCirc = -Infinity;
    let grfSumRatio = 0;
    let avgSamples = 0;
    for (let i = 0; i < 300; i++) {
        const tel = stepQuadruped(fox, 0.01);
        if (tel.thoraxCircumferenceM < minCirc) minCirc = tel.thoraxCircumferenceM;
        if (tel.thoraxCircumferenceM > maxCirc) maxCirc = tel.thoraxCircumferenceM;
        if (i >= 150) {
            grfSumRatio += tel.grfZOverWeight;
            avgSamples++;
        }
    }
    const meanGrfRatio = grfSumRatio / avgSamples;
    assert.ok(Math.abs(meanGrfRatio - 1.0) < 0.02, `Expected steady stance sum(Fz)/mg ~= 1.0, got ${meanGrfRatio.toFixed(4)}`);
    assert.ok(!fox.collapsed, 'Standing quadruped must remain upright');
    assert.ok((maxCirc - minCirc) / fox.shoulderHeightM > 0.03,
        `Expected thoracic breathing expansion oscillation, got delta=${(maxCirc - minCirc).toFixed(4)} m`);

    // 2. Yaw turning with spine curvature & diagonal gait phasing
    const turnFox = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: 0.36 });
    let maxSpineYaw = 0;
    for (let i = 0; i < 200; i++) {
        const tel = stepQuadruped(turnFox, 0.01, { command: { forwardSpeedMps: 0.15, yawRateRadS: 0.9 } });
        if (Math.abs(tel.spineYawRad) > maxSpineYaw) maxSpineYaw = Math.abs(tel.spineYawRad);
    }
    assert.ok(turnFox.rpy[2] > 0.45, `Quadruped should turn smoothly in +yaw (got ${turnFox.rpy[2].toFixed(3)} rad)`);
    assert.ok(maxSpineYaw > 0.10, `Turning should flex spine laterally (got ${maxSpineYaw.toFixed(3)} rad)`);
    assert.ok(!turnFox.collapsed);

    // 3. Climbing a low step (stepHeight = 0.09 m at x = 0.32 m)
    const stepHeightM = 0.09;
    const stepTerrain = (x) => (x >= 0.32 ? stepHeightM : 0.0);
    const climbFox = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: 0.36, position: [-0.08, 0, 0.335] });
    const startComZ = climbFox.pos[2];
    for (let i = 0; i < 360; i++) {
        stepQuadruped(climbFox, 0.01, {
            terrainHeightFn: stepTerrain,
            command: { forwardSpeedMps: 0.32, stepClimbMode: true },
        });
    }
    // Settle into quiet stance atop the step
    for (let i = 0; i < 140; i++) {
        stepQuadruped(climbFox, 0.01, { terrainHeightFn: stepTerrain, command: { forwardSpeedMps: 0 } });
    }
    const climbTel = climbFox.getTelemetry(stepTerrain);
    assert.ok(climbFox.pos[0] > 0.55, `Quadruped should walk past step edge x=0.32 (got x=${climbFox.pos[0].toFixed(3)} m)`);
    assert.ok(climbFox.pos[2] > startComZ + stepHeightM * 0.72,
        `Quadruped COM should climb onto ${stepHeightM} m step (start=${startComZ.toFixed(3)}, end=${climbFox.pos[2].toFixed(3)})`);
    assert.ok(!climbTel.collapsed, 'Quadruped should stand stably atop the step');

    // 4. Lateral perturbation balance recovery vs ZERO-TORQUE collapse counterfactual!
    const activeFox = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: 0.36 });
    const passiveFox = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: 0.36 });
    let maxTailCounter = 0;
    for (let i = 0; i < 260; i++) {
        const pushY = (i >= 40 && i < 55) ? 24.0 : 0.0; // strong 24 N lateral shove (~3.6 N*s impulse) for 0.15 s
        const activeTel = stepQuadruped(activeFox, 0.01, { externalImpulseN: [0, pushY, 0], actuatorsEnabled: true });
        stepQuadruped(passiveFox, 0.01, { externalImpulseN: [0, pushY, 0], actuatorsEnabled: false });
        if (Math.abs(activeTel.tailYawRad) > maxTailCounter) maxTailCounter = Math.abs(activeTel.tailYawRad);
    }
    assert.ok(!activeFox.collapsed && Math.abs(activeFox.rpy[0]) < 0.18,
        `Active sensed-state controller must recover upright (roll=${activeFox.rpy[0].toFixed(3)}, z=${activeFox.pos[2].toFixed(3)})`);
    assert.ok(maxTailCounter > 0.15, `Tail should actively swing as counterbalance (got ${maxTailCounter.toFixed(3)} rad)`);
    assert.ok(passiveFox.collapsed && passiveFox.pos[2] < activeFox.pos[2] * 0.65,
        `Zero-torque counterfactual MUST collapse physically (passive z=${passiveFox.pos[2].toFixed(3)}, active z=${activeFox.pos[2].toFixed(3)})`);

    // 5. Bit-exact .save() / .load() replay, multi-size stance consistency (0.25 m vs 0.50 m), & dt refinement convergence
    const foxA = new QuadrupedAnimal({ species: 'domestic_cat', shoulderHeightM: 0.25 });
    for (let i = 0; i < 40; i++) stepQuadruped(foxA, 0.01, { command: { forwardSpeedMps: 0.2 } });
    const snap = foxA.save();
    const foxB = QuadrupedAnimal.load(snap);
    for (let i = 0; i < 80; i++) {
        stepQuadruped(foxA, 0.01, { command: { forwardSpeedMps: 0.2, yawRateRadS: 0.4 } });
        stepQuadruped(foxB, 0.01, { command: { forwardSpeedMps: 0.2, yawRateRadS: 0.4 } });
    }
    assert.deepEqual(foxA.save(), foxB.save(), 'Quadruped .save()/.load() replay must be bit-exact');

    // Multi-size allometric stance stability check across 0.25 m and 0.50 m shoulder heights
    for (const hM of [0.25, 0.50]) {
        const q = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: hM });
        let fzRatioSum = 0;
        for (let i = 0; i < 200; i++) {
            const tel = stepQuadruped(q, 0.01);
            if (i >= 120) fzRatioSum += tel.grfZOverWeight;
        }
        const avgRatio = fzRatioSum / 80;
        assert.ok(!q.collapsed && Math.abs(avgRatio - 1.0) < 0.03,
            `Allometric quadruped H=${hM}m should stand stably with sum(Fz)/mg ~= 1 (got ${avgRatio.toFixed(4)})`);
    }

    // Time-step refinement convergence under lateral impulse (dt = 0.02, 0.01, 0.005, 0.002 s)
    const runQuadAtDt = (dtS) => {
        const q = new QuadrupedAnimal({ species: 'red_fox', shoulderHeightM: 0.36 });
        const steps = Math.round(0.50 / dtS);
        for (let i = 0; i < steps; i++) {
            const t = i * dtS;
            const push = (t >= 0.10 && t < 0.20) ? 18.0 : 0.0;
            stepQuadruped(q, dtS, { externalImpulseN: [0, push, 0] });
        }
        return q.pos[1];
    };
    const y02 = runQuadAtDt(0.02);
    const y01 = runQuadAtDt(0.01);
    const y005 = runQuadAtDt(0.005);
    const y002 = runQuadAtDt(0.002);
    assert.ok(Math.abs(y005 - y002) < 0.002 && Math.abs(y01 - y002) < 0.005,
        `Quadruped dt refinement must converge tightly: dt=0.02(${y02.toFixed(5)}), 0.01(${y01.toFixed(5)}), 0.005(${y005.toFixed(5)}), 0.002(${y002.toFixed(5)})`);
});

// ============================================================================
// PART 3: Conserved Multi-Scale Material-Transfer Benchmark
// ============================================================================

test('MaterialTransfer: strict contact causality, exact mass conservation (<1e-9 ug), multi-pass saturation, pressure scaling & partial erasure', () => {
    assert.ok(MATERIAL_TRANSFER_CAPABILITIES.demonstratedBehavior.length >= 4);

    // 1. Zero-force / hover counterfactual: EXACTLY 0 ug transferred, 0 compression, 0 wear
    const hoverPaper = new MaterialTransferSurface({ mode: 'graphite_paper', substrate: 'bond_80gsm', cols: 60, rows: 30, seed: 11 });
    const hoverPencil = new TransferToolState('graphite_hb');
    const hoverRes = hoverPaper.applyToolStroke({
        tool: hoverPencil,
        fromM: [0.01, 0.015],
        toM: [0.05, 0.015],
        normalForceN: 1.5,
        clearanceM: 0.001, // 1 mm above paper
    });
    const lowForceRes = hoverPaper.applyToolStroke({
        tool: hoverPencil,
        fromM: [0.01, 0.015],
        toM: [0.05, 0.015],
        normalForceN: 0.02, // below minForceN = 0.12 N
        clearanceM: 0,
    });
    assert.equal(hoverRes.contactActive, false);
    assert.equal(hoverRes.graphiteTransferredUg, 0);
    assert.equal(lowForceRes.contactActive, false);
    assert.equal(lowForceRes.graphiteTransferredUg, 0);
    assert.equal(hoverPencil.cumulativeRemovedFromTipUg, 0);
    assert.equal(hoverPaper.getConservationLedger([hoverPencil]).maxCompressionUm, 0);

    // 2. Repeated passes nonlinear saturation curve (fiber valleys fill -> diminishing incremental mass)
    const paper = new MaterialTransferSurface({ mode: 'graphite_paper', substrate: 'bond_80gsm', cols: 60, rows: 30, seed: 42 });
    const pencil = new TransferToolState('graphite_2b');
    const passDeposits = [];
    for (let pass = 0; pass < 6; pass++) {
        const res = paper.applyToolStroke({
            tool: pencil,
            fromM: [0.01, 0.015],
            toM: [0.05, 0.015],
            normalForceN: 2.2,
            speedMps: 0.04,
        });
        passDeposits.push(res.graphiteTransferredUg);
    }
    assert.ok(passDeposits[0] > 0, 'First pass must deposit positive graphite mass');
    assert.ok(passDeposits[5] < passDeposits[0] * 0.85,
        `Repeated passes must saturate nonlinearly as fiber valleys fill (pass1=${passDeposits[0].toFixed(3)}, pass6=${passDeposits[5].toFixed(3)} ug)`);
    assert.ok(pencil.tipRadiusMm > pencil.initialTipRadiusMm, 'Pencil tip must broaden as graphite wears');
    assert.ok(pencil.tipLengthMm < pencil.initialTipLengthMm, 'Pencil tip must shorten as graphite wears');

    // 3. Pressure variation test: higher normal force increases BOTH graphite transfer & permanent fiber compression
    const lowP = new MaterialTransferSurface({ mode: 'graphite_paper', substrate: 'bond_80gsm', cols: 60, rows: 30, seed: 42 });
    const highP = new MaterialTransferSurface({ mode: 'graphite_paper', substrate: 'bond_80gsm', cols: 60, rows: 30, seed: 42 });
    const pLow = new TransferToolState('graphite_hb');
    const pHigh = new TransferToolState('graphite_hb');
    const rLow = lowP.applyToolStroke({ tool: pLow, fromM: [0.01, 0.015], toM: [0.05, 0.015], normalForceN: 0.6 });
    const rHigh = highP.applyToolStroke({ tool: pHigh, fromM: [0.01, 0.015], toM: [0.05, 0.015], normalForceN: 3.2 });
    assert.ok(rHigh.graphiteTransferredUg > rLow.graphiteTransferredUg * 2.5,
        'Higher normal pressure must transfer substantially more graphite');
    assert.ok(highP.getConservationLedger([pHigh]).maxCompressionUm > lowP.getConservationLedger([pLow]).maxCompressionUm + 0.5,
        'Higher normal pressure must indent paper fibers deeper');

    // 4. Partial erasure on right half of stroke [0.03..0.05 m]: leaves fiber groove & subtle valley ghost + exact conservation!
    const rightBefore = paper.inspectRegion({ xMinM: 0.032, xMaxM: 0.048, yMinM: 0.010, yMaxM: 0.020 });
    const eraser = new TransferToolState('rubber_eraser');
    for (let ep = 0; ep < 3; ep++) {
        paper.applyToolStroke({
            tool: eraser,
            fromM: [0.030, 0.015],
            toM: [0.052, 0.015],
            normalForceN: 3.5,
            speedMps: 0.04,
        });
    }
    const leftUntouched = paper.inspectRegion({ xMinM: 0.012, xMaxM: 0.026, yMinM: 0.010, yMaxM: 0.020 });
    const rightAfter = paper.inspectRegion({ xMinM: 0.032, xMaxM: 0.048, yMinM: 0.010, yMaxM: 0.020 });

    assert.ok(rightAfter.totalGraphiteUg < rightBefore.totalGraphiteUg * 0.45,
        `Eraser should remove most graphite on erased half (${rightAfter.totalGraphiteUg.toFixed(3)} vs ${rightBefore.totalGraphiteUg.toFixed(3)} ug)`);
    assert.ok(rightAfter.totalGraphiteUg > 0.01 * rightBefore.totalGraphiteUg,
        'Erasure must leave subtle residual valley ghost graphite (never magically revert to pristine blank paper)');
    assert.ok(rightAfter.maxCompressionUm >= rightBefore.maxCompressionUm - 1e-12 && rightAfter.maxCompressionUm > 0.5,
        'Erasure must NEVER heal permanent plastic fiber compression groove');
    assert.ok(leftUntouched.totalGraphiteUg > rightAfter.totalGraphiteUg * 2.0,
        'Untouched left half of stroke must remain dark');

    // EXACT mass conservation check (< 1e-9 ug residual!)
    const ledger = paper.getConservationLedger([pencil, eraser]);
    assert.ok(ledger.isConserved, `Graphite/eraser ledger failed conservation: ${JSON.stringify(ledger)}`);
    assert.ok(ledger.graphiteErrorUg < 1e-9, `Graphite mass conservation residual ${ledger.graphiteErrorUg} >= 1e-9 ug`);
    assert.ok(ledger.pencilToolErrorUg < 1e-9, `Pencil tip-to-surface residual ${ledger.pencilToolErrorUg} >= 1e-9 ug`);
    assert.ok(ledger.eraserRubberErrorUg < 1e-9, `Eraser rubber debris residual ${ledger.eraserRubberErrorUg} >= 1e-9 ug`);
    assert.ok(ledger.graphiteInEraserDebrisUg > 0 && ledger.eraserRubberDebrisUg > 0);
});

test('MaterialTransfer: industrial abrasive finishing Ra reduction (3.2 um -> ~0.4 um), swarf conservation, mechanism diff, refinement convergence & bit-exact save/load', () => {
    const metal = new MaterialTransferSurface({
        mode: 'abrasive_finishing',
        substrate: 'aluminum_6061_milled',
        widthM: 0.04,
        heightM: 0.02,
        cols: 48,
        rows: 24,
        seed: 77,
    });
    const pad = new TransferToolState('abrasive_p400_alox');

    // Hover counterfactual removes ZERO metal
    const hoverMetal = metal.applyToolStroke({
        tool: pad,
        fromM: [0.004, 0.01],
        toM: [0.036, 0.01],
        normalForceN: 20.0,
        clearanceM: 0.002,
    });
    assert.equal(hoverMetal.metalRemovedUg, 0);
    assert.equal(hoverMetal.abrasiveWearUg, 0);

    // Verify initial milled roughness is exactly 3.2 um
    assert.ok(Math.abs(metal.initialRaUm - 3.2) < 1e-6, `Expected initial Ra = 3.2 um, got ${metal.initialRaUm}`);

    // Multi-pass overlapping abrasive finishing raster across workpiece
    const yRows = [0.003, 0.007, 0.010, 0.013, 0.017];
    for (let cycle = 0; cycle < 10; cycle++) {
        for (const y of yRows) {
            metal.applyToolStroke({
                tool: pad,
                fromM: [0.002, y],
                toM: [0.038, y],
                normalForceN: 22.0,
                speedMps: 0.08,
            });
        }
    }

    const metalLedger = metal.getConservationLedger([pad]);
    // Ra drops dramatically from 3.2 um milled toward ~0.4 um lapped finish!
    assert.ok(metalLedger.surfaceRaUm < 0.85,
        `Expected abrasive finishing to reduce Ra from 3.2 um toward ~0.4 um, got ${metalLedger.surfaceRaUm.toFixed(3)} um`);
    assert.ok(metalLedger.swarfMetalMassUg > 0, 'Subtractive finishing must produce metal swarf');
    assert.ok(pad.gritSharpness01 < 1.0, 'Abrasive grit must dull gradually with work');
    assert.ok(metalLedger.metalSwarfErrorUg < 1e-9, `Metal swarf residual ${metalLedger.metalSwarfErrorUg} >= 1e-9 ug`);
    assert.ok(metalLedger.abrasiveToolErrorUg < 1e-9, `Abrasive wear residual ${metalLedger.abrasiveToolErrorUg} >= 1e-9 ug`);
    assert.ok(metalLedger.isConserved, 'Abrasive finishing must satisfy exact mass conservation');

    // Structured mechanism diff comparing graphite paper vs abrasive finishing
    const paper = new MaterialTransferSurface({ mode: 'graphite_paper', cols: 40, rows: 20, seed: 77 });
    const pencil = new TransferToolState('graphite_hb');
    paper.applyToolStroke({ tool: pencil, fromM: [0.01, 0.01], toM: [0.05, 0.01], normalForceN: 1.8 });
    const diff = compareMaterialMechanisms(paper, metal);
    assert.equal(diff.sharedConservationKernel.bothConserved, true);
    assert.ok(diff.mechanismDifferences.massFlowDirection.graphite_paper.includes('additive'));
    assert.ok(diff.mechanismDifferences.massFlowDirection.abrasive_finishing.includes('subtractive'));
    assert.ok(diff.quantitativeComparison.abrasive_finishing.raReductionFraction > 0.72);

    // Spatial grid refinement & substep convergence test on graphite transfer mass
    const runAtGrid = (cols, rows, substeps) => {
        const s = new MaterialTransferSurface({ mode: 'graphite_paper', cols, rows, widthM: 0.06, heightM: 0.03, seed: 5 });
        const t = new TransferToolState('graphite_hb');
        const r = s.applyToolStroke({
            tool: t,
            fromM: [0.01, 0.015],
            toM: [0.05, 0.015],
            normalForceN: 1.5,
            substeps,
        });
        return r.graphiteTransferredUg;
    };
    const mSub8 = runAtGrid(60, 30, 8);
    const mSub32 = runAtGrid(60, 30, 32);
    const mSub128 = runAtGrid(60, 30, 128);
    const mSub256 = runAtGrid(60, 30, 256);
    assert.ok(Math.abs(mSub128 - mSub256) < Math.abs(mSub32 - mSub256) && Math.abs(mSub32 - mSub256) < Math.abs(mSub8 - mSub256),
        `Substep refinement must converge: 8=${mSub8}, 32=${mSub32}, 128=${mSub128}, 256=${mSub256}`);

    const mGrid30 = runAtGrid(30, 15, 64);
    const mGrid60 = runAtGrid(60, 30, 64);
    const mGrid120 = runAtGrid(120, 60, 64);
    assert.ok(Math.abs(mGrid60 - mGrid120) / mGrid120 < 0.06,
        `Spatial refinement should converge stably: 30x15=${mGrid30.toFixed(4)}, 60x30=${mGrid60.toFixed(4)}, 120x60=${mGrid120.toFixed(4)}`);

    // Bit-exact .save() / .load() replay
    const mSnap = metal.save();
    const pSnap = pad.save();
    const metal2 = MaterialTransferSurface.load(mSnap);
    const pad2 = TransferToolState.load(pSnap);
    metal.applyToolStroke({ tool: pad, fromM: [0.005, 0.01], toM: [0.035, 0.01], normalForceN: 18.0 });
    metal2.applyToolStroke({ tool: pad2, fromM: [0.005, 0.01], toM: [0.035, 0.01], normalForceN: 18.0 });
    assert.deepEqual(metal.save(), metal2.save(), 'MaterialTransferSurface save/load replay must be bit-exact');
    assert.deepEqual(pad.save(), pad2.save(), 'TransferToolState save/load replay must be bit-exact');
});

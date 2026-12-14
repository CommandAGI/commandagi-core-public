import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    MACHINING_MATERIALS,
    MACHINING_CAPABILITY_TABLE,
    createCuttingToolSpec,
    createMachiningCenterSpec,
    buildMachiningCenterKinematics,
    solveMachineKinematics,
    MachiningWorkpieceField,
    applyCuttingLoadToVibration,
    inspectMachinedPart,
    ProductionLotTracker,
    LatheTurningWorkpiece,
    SheetMetalBendingState,
    AdditiveDepositionField,
    PressFitAssemblyModel,
} from '../machining-process.js';
import { StructuralVibrationEngine } from '../structural-vibration.js';

/**
 * Helper: generate standard zigzag raster pocket toolpath moves for a rectangular pocket
 * `[minX..maxX, minY..maxY]` cut down to `zFloor` with endmill radius `R`.
 */
function buildPocketMoves({
    minX, maxX, minY, maxY, zTop, zFloor, toolR, stepOver = toolR * 1.1,
    opId = 'OP_POCKET', fraction = 1.0, startFraction = 0.0,
}) {
    const cx0 = minX + toolR;
    const cx1 = maxX - toolR;
    const cy0 = minY + toolR;
    const cy1 = maxY - toolR;
    const spanY = Math.max(0, cy1 - cy0);
    const nLanes = Math.max(1, Math.ceil(spanY / stepOver)) + 1;

    const lanes = [];
    for (let i = 0; i < nLanes; i++) {
        const y = nLanes === 1 ? 0.5 * (cy0 + cy1) : cy0 + (spanY * i) / (nLanes - 1);
        lanes.push(y);
    }

    const iStart = Math.floor(startFraction * lanes.length);
    const iEnd = Math.min(lanes.length, Math.ceil(fraction * lanes.length));
    const moves = [];

    for (let i = iStart; i < iEnd; i++) {
        const y = lanes[i];
        const even = (i % 2) === 0;
        const xA = even ? cx0 : cx1;
        const xB = even ? cx1 : cx0;

        if (i === iStart) {
            // Plunge at lane start
            moves.push({ fromMm: [xA, y, zTop + 2], toMm: [xA, y, zFloor], opId, operation: 'pocket' });
        } else {
            const prevY = lanes[i - 1];
            moves.push({ fromMm: [xA, prevY, zFloor], toMm: [xA, y, zFloor], opId, operation: 'pocket' });
        }
        moves.push({ fromMm: [xA, y, zFloor], toMm: [xB, y, zFloor], opId, operation: 'pocket' });
    }
    return moves;
}

describe('Material-Processing Machine Tools & Adaptive Stock Engine', () => {
    it('Test 1: Inspectable VMC kinematics + mid-cut stop, inspect, save/load & multi-tool resume (never swaps CAD)', () => {
        // 1A. Inspectable 3-axis VMC spec & forward kinematics
        const vmc = createMachiningCenterSpec();
        assert.equal(vmc.baseCasting.material, 'gray_cast_iron');
        assert.equal(vmc.baseCasting.basis, 'reference');
        assert.ok(vmc.workOffsets.G54 && vmc.workOffsets.G59);
        assert.ok(vmc.fixture.keepOutBoxesWorkMm.length >= 3);

        const kin = buildMachiningCenterKinematics(vmc);
        assert.ok(kin.links.length >= 12);
        const inspMeshes = kin.buildInspectionMeshes({ sectionPlaneXMm: 0 });
        assert.ok(inspMeshes.baseCasting.positions.length > 0);

        const okPose = solveMachineKinematics(kin, {
            xMm: 0, yMm: 0, zMm: 140, spindleRpm: 6000, activeToolId: 'T1', doorOpen: false,
        });
        assert.equal(okPose.valid, true);
        assert.equal(okPose.travelLimits.inLimits, true);
        assert.equal(okPose.clearances.fixtureCollision, false);

        // Safety interlock: door open while spindle spinning triggers fault
        const doorFaultPose = solveMachineKinematics(kin, {
            xMm: 0, yMm: 0, zMm: 140, spindleRpm: 3000, activeToolId: 'T1', doorOpen: true,
        });
        assert.equal(doorFaultPose.valid, false);
        assert.equal(doorFaultPose.interlockFault, true);

        // Travel limit violation
        const oobPose = solveMachineKinematics(kin, { xMm: 400, yMm: 0, zMm: 100 });
        assert.equal(oobPose.travelLimits.inLimits, false);
        assert.ok(oobPose.faults.some(f => f.code === 'travel_limit_exceeded'));

        // 1B. THE KILLER TEST: Machine 50% of a 40x30x8 mm pocket, stop, inspect, save/load, resume + chamfer
        const wp = new MachiningWorkpieceField({
            sizeMm: [100, 80, 25],
            dexelPitchMm: 0.5,
            material: 'aluminum_6061',
            fixtureKeepOutBoxesMm: vmc.fixture.keepOutBoxesWorkMm,
        });

        const endmill = createCuttingToolSpec({
            id: 'T1', type: 'endmill', toolRadiusMm: 5.0, fluteLengthMm: 22, shankLengthMm: 28, fluteCount: 4,
        });
        const chamferTool = createCuttingToolSpec({
            id: 'T3', type: 'chamfer', toolRadiusMm: 5.0, fluteLengthMm: 6, shankLengthMm: 28, fluteCount: 4, chamferAngleDeg: 45, tipRadiusMm: 0.5,
        });

        // Pocket nominal bounds: X [20..60] (40mm), Y [20..50] (30mm), depth 8mm (zFloor=17), corner R=5mm
        // Half 1: sweep lanes covering Y [25..35] -> outer cut Y [20..40] (20mm of 30mm width!)
        const half1Moves = [
            { fromMm: [25, 25, 27], toMm: [25, 25, 17] },
            { fromMm: [25, 25, 17], toMm: [55, 25, 17] },
            { fromMm: [55, 25, 17], toMm: [55, 30, 17] },
            { fromMm: [55, 30, 17], toMm: [25, 30, 17] },
            { fromMm: [25, 30, 17], toMm: [25, 35, 17] },
            { fromMm: [25, 35, 17], toMm: [55, 35, 17] },
        ];
        for (const m of half1Moves) {
            wp.stepToolMove({ ...m, feedMmMin: 900, rpm: 8000, tool: endmill, opId: 'OP10_POCKET_H1', operation: 'pocket' });
        }

        // STOP MID-POCKET! Inspect stock directly:
        // Swept half-pocket is 40 mm x 20 mm with 5 mm rounded corners, depth 8 mm
        const exactHalfArea = (40 * 20) - (4 - Math.PI) * 5 * 5;
        const exactHalfRemoved = exactHalfArea * 8;
        const exactHalfRemaining = wp.initialVolumeMm3 - exactHalfRemoved;
        const actualHalfRemaining = wp.queryRemainingVolumeMm3();
        const halfRelErr = Math.abs(actualHalfRemaining - exactHalfRemaining) / exactHalfRemoved;

        assert.ok(
            halfRelErr < 0.015,
            `Mid-pocket swept volume error ${(halfRelErr * 100).toFixed(3)}% must be < 1.5%`,
        );

        // Cross-section at X=40 confirms machined half is at z=17mm while unmachined half is STILL raw z=25mm!
        const midSlice = wp.sectionSlice('x', 40);
        const machinedSample = midSlice.samples.find(s => Math.abs(s.coordMm - 30) < 0.5);
        const rawSample = midSlice.samples.find(s => Math.abs(s.coordMm - 46) < 0.5);
        assert.ok(Math.abs(machinedSample.topZMm - 17.0) < 1e-6, 'Machined half must be at floor z=17mm');
        assert.ok(Math.abs(rawSample.topZMm - 25.0) < 1e-6, 'Unmachined half must remain raw stock z=25mm');

        // Extracted live mesh volume matches dexel volume exactly (never a swapped nominal CAD mesh)
        const midMesh = wp.extractStockMesh({ lod: 'fine', units: 'm' });
        const meshVolMm3 = midMesh.massProperties.volume * 1e9;
        assert.ok(
            Math.abs(meshVolMm3 - actualHalfRemaining) / actualHalfRemaining < 1e-4,
            `Mid-cut mesh volume ${meshVolMm3.toFixed(1)} must match dexel volume ${actualHalfRemaining.toFixed(1)}`,
        );

        // Serialize mid-cut state through JSON and restore into a brand new instance
        const serialized = JSON.stringify(wp.save());
        const resumed = MachiningWorkpieceField.load(JSON.parse(serialized));
        assert.equal(resumed.queryRemainingVolumeMm3(), wp.queryRemainingVolumeMm3());

        // Resume remaining half of pocket (Y=40..45 -> outer cut reaches Y=50)
        const half2Moves = [
            { fromMm: [55, 35, 17], toMm: [55, 40, 17] },
            { fromMm: [55, 40, 17], toMm: [25, 40, 17] },
            { fromMm: [25, 40, 17], toMm: [25, 45, 17] },
            { fromMm: [25, 45, 17], toMm: [55, 45, 17] },
        ];
        for (const m of half2Moves) {
            resumed.stepToolMove({ ...m, feedMmMin: 900, rpm: 8000, tool: endmill, opId: 'OP20_POCKET_H2', operation: 'pocket' });
        }

        // Verify complete pocket volume vs analytical 40x30x8 mm rounded-corner pocket
        const exactFullRemoved = ((40 * 30) - (4 - Math.PI) * 5 * 5) * 8;
        const fullRemovedActual = resumed.initialVolumeMm3 - resumed.queryRemainingVolumeMm3();
        const fullRelErr = Math.abs(fullRemovedActual - exactFullRemoved) / exactFullRemoved;
        assert.ok(
            fullRelErr < 0.015,
            `Resumed full pocket volume error ${(fullRelErr * 100).toFixed(3)}% must be < 1.5%`,
        );

        // Switch to Tool 3 (45° chamfer mill) and chamfer the top rim of the pocket
        const volBeforeChamfer = resumed.queryRemainingVolumeMm3();
        const zChamferTip = 25 - 3.5; // engages top rim at r = 3.5mm -> 1.5mm chamfer bevel into top face
        const chamferPerimeter = [
            { fromMm: [22, 22, 27], toMm: [22, 22, zChamferTip] },
            { fromMm: [22, 22, zChamferTip], toMm: [58, 22, zChamferTip] },
            { fromMm: [58, 22, zChamferTip], toMm: [58, 48, zChamferTip] },
            { fromMm: [58, 48, zChamferTip], toMm: [22, 48, zChamferTip] },
            { fromMm: [22, 48, zChamferTip], toMm: [22, 22, zChamferTip] },
        ];
        for (const m of chamferPerimeter) {
            resumed.stepToolMove({ ...m, feedMmMin: 700, rpm: 9000, tool: chamferTool, opId: 'OP30_CHAMFER', operation: 'chamfer' });
        }
        assert.ok(resumed.queryRemainingVolumeMm3() < volBeforeChamfer - 50, 'Chamfer pass must remove rim material');

        // Verify provenance IDs from all 3 operations exist on the extracted final mesh
        const finalMesh = resumed.extractStockMesh({ lod: 'fine', units: 'm' });
        const opSet = new Set(finalMesh.faceOpIds);
        assert.ok(opSet.has('OP10_POCKET_H1'), 'Mesh must preserve OP10_POCKET_H1 provenance');
        assert.ok(opSet.has('OP20_POCKET_H2'), 'Mesh must preserve OP20_POCKET_H2 provenance');
        assert.ok(opSet.has('OP30_CHAMFER'), 'Mesh must preserve OP30_CHAMFER provenance');
    });

    it('Test 2: Air-cut counterfactual, Kienzle cutting physics, wear/thermal feedback, vibration, undercuts & detached offcuts', () => {
        const toolAl = createCuttingToolSpec({ id: 'T1_AL', toolRadiusMm: 5, fluteLengthMm: 20, fluteCount: 4 });
        const toolSt = createCuttingToolSpec({ id: 'T1_ST', toolRadiusMm: 5, fluteLengthMm: 20, fluteCount: 4 });

        const wpAl = new MachiningWorkpieceField({ sizeMm: [80, 60, 20], dexelPitchMm: 1.0, material: 'aluminum_6061', coolantOn: false });
        const wpSt = new MachiningWorkpieceField({ sizeMm: [80, 60, 20], dexelPitchMm: 1.0, material: 'steel_s235', coolantOn: false });

        // First plunge to depth, then cut a 40 mm slot
        wpAl.stepToolMove({ fromMm: [20, 30, 22], toMm: [20, 30, 15], feedMmMin: 400, rpm: 6000, tool: toolAl, opId: 'OP_PLUNGE', operation: 'slot' });
        const cutAl = wpAl.stepToolMove({ fromMm: [20, 30, 15], toMm: [60, 30, 15], feedMmMin: 600, rpm: 6000, tool: toolAl, opId: 'OP_SLOT', operation: 'slot' });

        wpSt.stepToolMove({ fromMm: [20, 30, 22], toMm: [20, 30, 15], feedMmMin: 400, rpm: 6000, tool: toolSt, opId: 'OP_PLUNGE', operation: 'slot' });
        const cutSt = wpSt.stepToolMove({ fromMm: [20, 30, 15], toMm: [60, 30, 15], feedMmMin: 600, rpm: 6000, tool: toolSt, opId: 'OP_SLOT', operation: 'slot' });

        assert.equal(cutAl.inAir, false);
        assert.ok(cutAl.removedVolumeMm3 > 1500);
        assert.ok(cutAl.cuttingForceN > 50);
        assert.ok(cutAl.spindleLoadPowerW > 50);
        assert.equal(cutAl.toothPassingFreqHz, (4 * 6000) / 60); // 400 Hz
        assert.ok(cutAl.chipsGenerated > 100);
        assert.ok(cutAl.wearIncrementMm > 0);
        assert.ok(cutAl.temperaturesC.toolTip > 22.0, 'Tool tip must heat up during active cutting');
        assert.ok(cutAl.temperaturesC.workpiece > 22.0, 'Workpiece must heat up during active cutting');

        // Exact torque-power consistency: P = tau * omega
        const omega = (2 * Math.PI * 6000) / 60;
        assert.ok(Math.abs(cutAl.spindleLoadPowerW - cutAl.spindleTorqueNm * omega) < 1e-6);

        // Steel has higher kc11 than Aluminum -> strictly higher cutting force & power
        assert.ok(cutSt.cuttingForceN > cutAl.cuttingForceN * 2.0, 'Steel cutting force must exceed aluminum');
        assert.ok(cutSt.spindleLoadPowerW > cutAl.spindleLoadPowerW * 2.0, 'Steel spindle power must exceed aluminum');

        // STRICT AIR-CUT COUNTERFACTUAL: run identical pass a second time through empty space!
        const airPass = wpAl.stepToolMove({
            fromMm: [20, 30, 15], toMm: [60, 30, 15], feedMmMin: 600, rpm: 6000, tool: toolAl, opId: 'OP_AIR_REPASS', operation: 'slot',
        });
        assert.equal(airPass.inAir, true);
        assert.equal(airPass.removedVolumeMm3, 0);
        assert.equal(airPass.cuttingForceN, 0);
        assert.equal(airPass.tangentialForceN, 0);
        assert.equal(airPass.radialForceN, 0);
        assert.equal(airPass.axialForceN, 0);
        assert.equal(airPass.spindleTorqueNm, 0);
        assert.equal(airPass.spindleLoadPowerW, 0);
        assert.equal(airPass.toothPassingFreqHz, 0);
        assert.equal(airPass.chipsGenerated, 0);
        assert.equal(airPass.wearIncrementMm, 0);
        assert.ok(airPass.temperaturesC.toolTip < cutAl.temperaturesC.toolTip, 'Tool tip cools during air pass');

        // StructuralVibrationEngine integration: cutting excites modes; air-cut adds zero excitation
        const vib = new StructuralVibrationEngine();
        vib.registerStructure('spindle_column', { material: 'steel_s235', lengthM: 0.4, widthM: 0.12, thicknessM: 0.12 });
        const vibCut = applyCuttingLoadToVibration(vib, 'spindle_column', cutAl, 0.02);
        assert.equal(vibCut.excited, true);
        assert.ok(vibCut.impulseNs > 0);
        const vibAir = applyCuttingLoadToVibration(vib, 'spindle_column', airPass, 0.02);
        assert.equal(vibAir.excited, false);
        assert.equal(vibAir.impulseNs, 0);

        // Wear feedback counterfactual: worn tool produces higher cutting force than fresh tool
        const wpFresh = new MachiningWorkpieceField({ sizeMm: [80, 60, 20], dexelPitchMm: 1.0, material: 'steel_s235' });
        const wpWorn = new MachiningWorkpieceField({ sizeMm: [80, 60, 20], dexelPitchMm: 1.0, material: 'steel_s235' });
        const freshTool = createCuttingToolSpec({ id: 'TF', toolRadiusMm: 5, fluteLengthMm: 20, flankWearMm: 0.0 });
        const wornTool = createCuttingToolSpec({ id: 'TW', toolRadiusMm: 5, fluteLengthMm: 20, flankWearMm: 0.25 });
        const fFresh = wpFresh.stepToolMove({ fromMm: [15, 30, 15], toMm: [55, 30, 15], feedMmMin: 500, rpm: 4000, tool: freshTool });
        const fWorn = wpWorn.stepToolMove({ fromMm: [15, 30, 15], toMm: [55, 30, 15], feedMmMin: 500, rpm: 4000, tool: wornTool });
        assert.ok(fWorn.cuttingForceN > fFresh.cuttingForceN * 1.4, 'Flank wear must feed back into elevated cutting force');

        // Undercut (T-slot internal void splitting Z-dexel into 2 intervals) + Re-entry detection
        const wpUndercut = new MachiningWorkpieceField({ sizeMm: [60, 60, 20], dexelPitchMm: 1.0, material: 'aluminum_6061' });
        const tSlot = createCuttingToolSpec({ id: 'T6', type: 't_slot', toolRadiusMm: 8, fluteLengthMm: 4, shankRadiusMm: 3, shankLengthMm: 25 });
        // Enter horizontally from side x=-4 -> x=30 at z=8 (flutes cut z in [8..12], leaving roof z in [12..20] and floor [0..8]!)
        const underRes = wpUndercut.stepToolMove({ fromMm: [-10, 30, 8], toMm: [30, 30, 8], feedMmMin: 400, rpm: 4000, tool: tSlot, opId: 'OP_TSLOT', operation: 't_slot' });
        assert.ok(underRes.reEntryEvents >= 1, 'Entry from outside stock must flag re-entry event');
        const intervals = wpUndercut.queryZIntervalsAt(15, 30);
        assert.equal(intervals.length, 2, 'T-slot undercut must split Z-dexel into 2 disjoint solid intervals');
        assert.equal(intervals[0].hi, 8);
        assert.equal(intervals[1].lo, 12);
        assert.equal(intervals[0].hiOpId, 'OP_TSLOT');
        assert.equal(intervals[1].loOpId, 'OP_TSLOT');

        // Detached offcut fragment detection: severing a billet cleanly in two
        const wpSever = new MachiningWorkpieceField({ sizeMm: [60, 40, 15], dexelPitchMm: 2.0, material: 'aluminum_6061' });
        const severMill = createCuttingToolSpec({ id: 'TS', toolRadiusMm: 4, fluteLengthMm: 20 });
        assert.equal(wpSever.detectDetachedFragments().componentCount, 1);
        wpSever.stepToolMove({ fromMm: [30, -5, -1], toMm: [30, 45, -1], feedMmMin: 500, rpm: 6000, tool: severMill, opId: 'OP_PART_OFF', operation: 'slot' });
        const frag = wpSever.detectDetachedFragments();
        assert.equal(frag.componentCount, 2, 'Full-depth parting slot must sever billet into 2 components');
        assert.equal(frag.detachedFragments.length, 1);
        assert.ok(frag.detachedFragments[0].volumeMm3 > 10000);
    });

    it('Test 3: Spatial (2.0 -> 1.0 -> 0.5 mm) & time-step refinement monotonic convergence vs analytical volume', () => {
        // 3A. Spatial convergence on a circular pocket / bore (R_pocket = 14.3 mm, depth = 8 mm)
        // Swept by an R = 5.3 mm endmill orbiting at r_orbit = 9.0 mm -> exact analytical removed volume = pi * 14.3^2 * 8
        const rTool = 5.3;
        const rOrbit = 9.0;
        const rTotal = rTool + rOrbit; // 14.3 mm
        const depth = 8.0;
        const exactVolSpatial = Math.PI * rTotal * rTotal * depth;
        const pitches = [2.0, 1.0, 0.5];
        const spatialErrors = [];

        const tool = createCuttingToolSpec({ id: 'T_CONV', toolRadiusMm: rTool, fluteLengthMm: 20 });
        const nOrbitSegs = 48;

        for (const pitch of pitches) {
            const wp = new MachiningWorkpieceField({ sizeMm: [60, 60, 20], dexelPitchMm: pitch, material: 'aluminum_6061' });
            const cx = 30.37, cy = 30.29; // non-grid-aligned center
            // Clear center + orbit ring to sweep exact disk of radius rTotal
            wp.stepToolMove({ fromMm: [cx, cy, 22], toMm: [cx, cy, 20 - depth], feedMmMin: 600, rpm: 6000, tool, dtS: 0.02 });
            for (const rad of [rOrbit * 0.45, rOrbit]) {
                let prev = [cx + rad, cy, 20 - depth];
                wp.stepToolMove({ fromMm: [cx, cy, 20 - depth], toMm: prev, feedMmMin: 600, rpm: 6000, tool, dtS: 0.02 });
                for (let k = 1; k <= nOrbitSegs; k++) {
                    const ang = (k / nOrbitSegs) * Math.PI * 2;
                    const next = [cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad, 20 - depth];
                    wp.stepToolMove({ fromMm: prev, toMm: next, feedMmMin: 600, rpm: 6000, tool, dtS: 0.02 });
                    prev = next;
                }
            }
            const removed = wp.initialVolumeMm3 - wp.queryRemainingVolumeMm3();
            const relErr = Math.abs(removed - exactVolSpatial) / exactVolSpatial;
            spatialErrors.push({ pitch, removed, exactVolSpatial, relErr });
        }

        assert.ok(
            spatialErrors[0].relErr > spatialErrors[1].relErr && spatialErrors[1].relErr > spatialErrors[2].relErr,
            `Spatial error must decrease monotonically: ${spatialErrors.map(e => `${e.pitch}mm=${(e.relErr * 100).toFixed(3)}%`).join(' > ')}`,
        );
        assert.ok(spatialErrors[2].relErr < 0.01, `0.5mm pitch error ${(spatialErrors[2].relErr * 100).toFixed(3)}% must be < 1%`);

        // 3B. Temporal convergence on a straight high-speed slot (L = 32 mm, R = 5 mm, depth = 8 mm, feed = 1200 mm/min = 20 mm/s)
        // Exact analytical swept capsule volume = (2 * R * L + pi * R^2) * depth
        const slotL = 32, slotR = 5, slotD = 8;
        const exactVolTime = (2 * slotR * slotL + Math.PI * slotR * slotR) * slotD;
        const slotTool = createCuttingToolSpec({ id: 'T_DT', toolRadiusMm: slotR, fluteLengthMm: 20 });
        const dtValues = [0.8, 0.4, 0.2, 0.1];
        const temporalErrors = [];

        for (const dtS of dtValues) {
            const wp = new MachiningWorkpieceField({ sizeMm: [70, 36, 20], dexelPitchMm: 0.25, material: 'aluminum_6061' });
            wp.stepToolMove({
                fromMm: [18, 18, 20 - slotD],
                toMm: [18 + slotL, 18, 20 - slotD],
                feedMmMin: 1200,
                rpm: 8000,
                tool: slotTool,
                dtS,
                opId: 'OP_DT_SLOT',
                operation: 'slot',
            });
            const removed = wp.initialVolumeMm3 - wp.queryRemainingVolumeMm3();
            const relErr = Math.abs(removed - exactVolTime) / exactVolTime;
            temporalErrors.push({ dtS, removed, exactVolTime, relErr });
        }

        for (let i = 0; i < temporalErrors.length - 1; i++) {
            assert.ok(
                temporalErrors[i].relErr > temporalErrors[i + 1].relErr,
                `Temporal error must decrease monotonically: ${temporalErrors.map(e => `dt=${e.dtS}s:${(e.relErr * 100).toFixed(3)}%`).join(' > ')}`,
            );
        }
        assert.ok(temporalErrors[temporalErrors.length - 1].relErr < 0.005);
    });

    it('Test 4: Shank/holder/fixture collision discrimination, +2.5mm X setup offset metrology rejection & lot schedule', () => {
        const vmc = createMachiningCenterSpec();
        const shortFluteTool = createCuttingToolSpec({
            id: 'T_SHORT', toolRadiusMm: 5, fluteLengthMm: 8, shankLengthMm: 10, shankRadiusMm: 5, holderRadiusMm: 22, holderLengthMm: 50,
        });

        // 4A. Shank interference & holder crash on excessive depth into 25mm billet
        const wpCrash = new MachiningWorkpieceField({
            sizeMm: [100, 80, 25],
            dexelPitchMm: 1.0,
            material: 'aluminum_6061',
            fixtureKeepOutBoxesMm: vmc.fixture.keepOutBoxesWorkMm,
        });

        // Plunge zTip = 14mm (vertical hole cleared by flutes), then feed laterally so shank [22..32] rubs uncut upper stock [22..25]!
        wpCrash.stepToolMove({
            fromMm: [40, 40, 27], toMm: [40, 40, 14], feedMmMin: 300, rpm: 6000, tool: shortFluteTool, opId: 'OP_PLUNGE_DEEP',
        });
        const shankRes = wpCrash.stepToolMove({
            fromMm: [40, 40, 14], toMm: [58, 40, 14], feedMmMin: 300, rpm: 6000, tool: shortFluteTool, opId: 'OP_DEEP_SHANK',
        });
        assert.ok(shankRes.faults.some(f => f.code === 'shank_interference'), 'Must detect non-cutting shank rub');

        // Plunge zTip = 4mm -> holder starts at 4 + 8 + 10 = 22mm (< 25mm stock top) -> fatal holder crash!
        const holderRes = wpCrash.stepToolMove({
            fromMm: [50, 40, 14], toMm: [50, 40, 4], feedMmMin: 300, rpm: 6000, tool: shortFluteTool, opId: 'OP_HOLDER_CRASH',
        });
        assert.ok(holderRes.faults.some(f => f.code === 'holder_crash' && f.fatal === true), 'Must detect fatal holder crash');

        // Move into fixed vise jaw (y > 80.5) -> fatal fixture collision!
        const fixRes = wpCrash.stepToolMove({
            fromMm: [50, 75, 18], toMm: [50, 90, 18], feedMmMin: 300, rpm: 6000, tool: shortFluteTool, opId: 'OP_VISE_CRASH',
        });
        assert.ok(
            fixRes.faults.some(f => f.code === 'fixture_collision' && f.fixtureId === 'vise_fixed_jaw'),
            'Must detect fixture/vise jaw collision',
        );

        // 4B. Nominal vs +2.5mm X setup-offset CNC program -> metrology rejection & ProductionLotTracker
        const nominalFeatures = [
            {
                id: 'MAIN_POCKET',
                type: 'pocket',
                minXMm: 20,
                maxXMm: 60,
                minYMm: 20,
                maxYMm: 50,
                floorZMm: 17,
                topZMm: 25,
                cornerRadiusMm: 5,
                toleranceMm: 0.8,
                positionToleranceMm: 0.8,
                depthToleranceMm: 0.3,
            },
        ];

        const runProgram = (wp) => {
            const mill = createCuttingToolSpec({ id: 'T1', toolRadiusMm: 5, fluteLengthMm: 22, shankLengthMm: 28 });
            const moves = buildPocketMoves({
                minX: 20, maxX: 60, minY: 20, maxY: 50, zTop: 25, zFloor: 17, toolR: 5, stepOver: 5, opId: 'OP10_MAIN_POCKET',
            });
            for (const m of moves) {
                wp.stepToolMove({ ...m, feedMmMin: 800, rpm: 7000, tool: mill });
            }
        };

        // Part 1: Nominal setup (datumOffsetMm = [0, 0, 0]) -> ACCEPTED
        const wpGood = new MachiningWorkpieceField({ sizeMm: [100, 80, 25], dexelPitchMm: 1.0, material: 'aluminum_6061', setupId: 'OP10_NOMINAL' });
        runProgram(wpGood);
        const inspGood = inspectMachinedPart(wpGood, nominalFeatures, { tolerancesMm: { default: 0.8, position: 0.8, depth: 0.3 } });
        assert.equal(inspGood.accepted, true, `Nominal part must be accepted (defects: ${JSON.stringify(inspGood.defects)})`);
        assert.equal(inspGood.disposition, 'accepted');

        // Part 2: Identical CNC program run after +2.5 mm X setup datum offset -> REJECTED with exact opId & setupId blame!
        const wpBad = new MachiningWorkpieceField({ sizeMm: [100, 80, 25], dexelPitchMm: 1.0, material: 'aluminum_6061', setupId: 'RAW' });
        wpBad.reclamp({ setupId: 'OP10_OFFSET_ERR', datumOffsetMm: [2.5, 0, 0], note: 'Operator mis-touched X datum by +2.5mm' });
        runProgram(wpBad);
        const inspBad = inspectMachinedPart(wpBad, nominalFeatures, { tolerancesMm: { default: 0.8, position: 0.8, depth: 0.3 } });

        assert.equal(inspBad.accepted, false, 'Part machined with +2.5mm X setup offset must be rejected');
        assert.equal(inspBad.disposition, 'scrap');
        const posDefect = inspBad.defects.find(d => d.kind === 'position_out_of_tolerance');
        assert.ok(posDefect, 'Must report position_out_of_tolerance defect');
        assert.ok(Math.abs(posDefect.offsetMm[0] - 2.5) < 0.6, `Measured X offset ${posDefect.offsetMm[0]} should match ~2.5mm`);
        assert.equal(posDefect.opId, 'OP10_MAIN_POCKET');
        assert.equal(posDefect.setupId, 'OP10_OFFSET_ERR');
        assert.ok(inspBad.deviationSummary.maxGougeMm > 4.0, 'Deviation map must capture exterior wall gouge');
        assert.ok(inspBad.sections.length >= 1);

        // Plug into operations ProductionLotTracker schedule
        const lot = new ProductionLotTracker({ lotId: 'LOT-CNC-42', targetAcceptedQty: 5, cycleTimeS: 120 });
        lot.recordInspection('PART-001', inspGood);
        const sched = lot.recordInspection('PART-002', inspBad);
        assert.equal(sched.acceptedQty, 1);
        assert.equal(sched.rejectedQty, 1);
        assert.equal(sched.scrapQty, 1);
        assert.equal(sched.yieldRate, 0.5);
        assert.equal(sched.remainingAcceptedNeeded, 4);
        assert.ok(sched.estimatedRemainingCycles >= 8, 'Schedule must expand remaining cycles when scrap lowers yield');
    });

    it('Test 5: Additional manufacturing process families (turning, sheet springback, additive deposition & machined-bore press-fit)', () => {
        // 5A. LatheTurningWorkpiece: OD turning + grooving + boring + strict volume conservation + air-cut counterfactual
        const lathe = new LatheTurningWorkpiece({ lengthMm: 100, outerRadiusMm: 25, dzMm: 0.5, material: 'steel_s235' });
        const odCut = lathe.stepTurningPass({ operation: 'od_turn', fromZMm: 40, toZMm: 100, targetRadiusMm: 20, feedMmRev: 0.2, rpm: 1000, opId: 'TURN_OD' });
        const expectedOdVol = Math.PI * (25 * 25 - 20 * 20) * 60;
        assert.ok(Math.abs(odCut.removedVolumeMm3 - expectedOdVol) < 1e-3);
        assert.ok(odCut.cuttingForceN > 100);
        assert.ok(odCut.spindlePowerW > 100);

        const grooveCut = lathe.stepTurningPass({ operation: 'groove', fromZMm: 50, toZMm: 55, targetRadiusMm: 16, feedMmRev: 0.1, rpm: 1000, opId: 'TURN_GRV' });
        assert.ok(grooveCut.removedVolumeMm3 > 1000);

        const boreCut = lathe.stepTurningPass({ operation: 'bore', fromZMm: 60, toZMm: 100, targetRadiusMm: 8, feedMmRev: 0.15, rpm: 1200, opId: 'TURN_BORE' });
        assert.ok(boreCut.removedVolumeMm3 > 5000);

        // Exact conservation: initial - cumulativeRemoved === remaining
        assert.ok(Math.abs((lathe.initialVolumeMm3 - lathe.cumulativeRemovedVolumeMm3) - lathe.queryRemainingVolumeMm3()) < 1e-6);

        // Air-cut counterfactual on lathe
        const latheAir = lathe.stepTurningPass({ operation: 'od_turn', fromZMm: 40, toZMm: 100, targetRadiusMm: 20, feedMmRev: 0.2, rpm: 1000, opId: 'TURN_AIR' });
        assert.equal(latheAir.inAir, true);
        assert.equal(latheAir.removedVolumeMm3, 0);
        assert.equal(latheAir.cuttingForceN, 0);
        assert.equal(latheAir.spindlePowerW, 0);
        assert.equal(latheAir.chipsGenerated, 0);

        const latheRestored = LatheTurningWorkpiece.load(JSON.parse(JSON.stringify(lathe.save())));
        assert.equal(latheRestored.queryRemainingVolumeMm3(), lathe.queryRemainingVolumeMm3());

        // 5B. SheetMetalBendingState: analytical elastic springback (high-strength steel > annealed aluminum)
        const sheetSteel = new SheetMetalBendingState({ lengthMm: 200, widthMm: 80, thicknessMm: 2.0, material: 'steel_4140' });
        const sheetAl = new SheetMetalBendingState({ lengthMm: 200, widthMm: 80, thicknessMm: 2.0, material: 'aluminum_annealed' });

        const bendSteel = sheetSteel.applyBend({ punchAngleDeg: 90, punchRadiusMm: 6.0, dieOpeningMm: 16.0, opId: 'BEND_ST' });
        const bendAl = sheetAl.applyBend({ punchAngleDeg: 90, punchRadiusMm: 6.0, dieOpeningMm: 16.0, opId: 'BEND_AL' });

        assert.ok(bendSteel.springbackDeg > 0 && bendAl.springbackDeg > 0);
        assert.ok(Math.abs((bendSteel.punchAngleDeg - bendSteel.springbackDeg) - bendSteel.finalAngleDeg) < 1e-9);
        assert.ok(
            bendSteel.springbackDeg > bendAl.springbackDeg * 2.0,
            `High-strength steel springback (${bendSteel.springbackDeg.toFixed(2)}°) must exceed annealed aluminum (${bendAl.springbackDeg.toFixed(2)}°)`,
        );
        assert.ok(bendSteel.bendForceN > bendAl.bendForceN * 5.0);

        // Purely elastic huge-radius bend springs back 100% to 0 deg plastic angle
        const elasticOnly = sheetSteel.applyBend({ punchAngleDeg: 5, punchRadiusMm: 800, opId: 'ELASTIC_ONLY' });
        assert.equal(elasticOnly.elasticOnly, true);
        assert.equal(elasticOnly.finalAngleDeg, 0);

        const sheetRestored = SheetMetalBendingState.load(JSON.parse(JSON.stringify(sheetSteel.save())));
        assert.equal(sheetRestored.bends.length, 2);

        // 5C. AdditiveDepositionField: persistent buildup, overhang check & zero-extrusion counterfactual
        const add = new AdditiveDepositionField({ sizeMm: [40, 40, 15], voxelSizeMm: 1.0, material: 'delrin' });
        const zeroExt = add.depositBead({ fromMm: [5, 10, 0.5], toMm: [30, 10, 0.5], extrusionRateMm3PerS: 0, beadWidthMm: 2.0, layerHeightMm: 1.0, opId: 'DRY_TRAVEL' });
        assert.equal(zeroExt.volumeAddedMm3, 0);
        assert.equal(zeroExt.voxelsAdded, 0);
        assert.equal(add.queryDepositedVolumeMm3(), 0);

        const layer1 = add.depositBead({ fromMm: [5, 10, 0.5], toMm: [30, 10, 0.5], extrusionRateMm3PerS: 12, beadWidthMm: 2.0, layerHeightMm: 1.0, opId: 'L1' });
        const layer2 = add.depositBead({ fromMm: [5, 10, 1.5], toMm: [30, 10, 1.5], extrusionRateMm3PerS: 12, beadWidthMm: 2.0, layerHeightMm: 1.0, opId: 'L2' });
        assert.ok(layer1.volumeAddedMm3 > 40);
        assert.ok(layer2.volumeAddedMm3 > 40);
        assert.equal(layer2.overhangWarning, false);
        assert.equal(add.queryHeightAtMm(15, 10), 2.0);

        // Unsupported floating overhang at z=4.5 -> triggers overhangWarning
        const overhang = add.depositBead({ fromMm: [5, 25, 4.5], toMm: [25, 25, 4.5], extrusionRateMm3PerS: 12, beadWidthMm: 2.0, layerHeightMm: 1.0, opId: 'OVERHANG' });
        assert.equal(overhang.overhangWarning, true);
        assert.ok(overhang.unsupportedVoxels > 0);

        const addRestored = AdditiveDepositionField.load(JSON.parse(JSON.stringify(add.save())));
        assert.equal(addRestored.queryDepositedVolumeMm3(), add.queryDepositedVolumeMm3());
        assert.equal(addRestored.queryHeightAtMm(15, 10), 2.0);

        // 5D. PressFitAssemblyModel driven by REAL machined bores!
        const pressModel = new PressFitAssemblyModel({
            shaftMaterial: 'steel_4140',
            hubMaterial: 'aluminum_6061',
            frictionCoeff: 0.15,
            pressMaxForceN: 20000,
            minRetentionForceN: 1000,
        });

        const makeBoredPart = (boreRadiusMm) => {
            const wp = new MachiningWorkpieceField({ sizeMm: [40, 40, 18], dexelPitchMm: 0.25, material: 'aluminum_6061' });
            const boringBar = createCuttingToolSpec({ id: 'T_BORE', type: 'boring_bar', toolRadiusMm: boreRadiusMm, fluteLengthMm: 25 });
            wp.stepToolMove({ fromMm: [20, 20, 20], toMm: [20, 20, -1], feedMmMin: 200, rpm: 2500, tool: boringBar, opId: 'OP_BORE', operation: 'bore' });
            return wp;
        };

        const boreFeature = { id: 'BEARING_BORE', type: 'bore', centerMm: [20, 20], diameterMm: 12.0, throughHole: true };

        // Nominal 12.00 mm bore with tight interference shaft (measured bore + 0.024 mm interference)
        const wpNomBore = makeBoredPart(6.0);
        const nomInsp = inspectMachinedPart(wpNomBore, [boreFeature]);
        const nomMeasDia = nomInsp.featureReports[0].measured.diameterMm;
        const shaftDiaMm = nomMeasDia + 0.024; // 24 micron interference fit

        const fitGood = pressModel.assembleFromMachinedBore(wpNomBore, boreFeature, { shaftDiameterMm: shaftDiaMm, hubOuterDiameterMm: 28, engagementLengthMm: 18 });
        assert.equal(fitGood.outcome, 'seated_retained');
        assert.equal(fitGood.accepted, true);
        assert.ok(fitGood.contactPressurePa > 10e6);
        assert.ok(fitGood.assemblyPressForceN > 1000 && fitGood.assemblyPressForceN < 20000);

        // Oversized machined bore (12.40 mm) with same shaft -> flips outcome to 'loose_slip'!
        const wpOverBore = makeBoredPart(6.2);
        const fitLoose = pressModel.assembleFromMachinedBore(wpOverBore, boreFeature, { shaftDiameterMm: shaftDiaMm, hubOuterDiameterMm: 28, engagementLengthMm: 18 });
        assert.equal(fitLoose.outcome, 'loose_slip');
        assert.equal(fitLoose.accepted, false);
        assert.equal(fitLoose.contactPressurePa, 0);
        assert.equal(fitLoose.assemblyPressForceN, 0);

        // Undersized machined bore (11.60 mm) with same shaft -> flips outcome to 'press_overload_reject'!
        const wpUnderBore = makeBoredPart(5.8);
        const fitOverload = pressModel.assembleFromMachinedBore(wpUnderBore, boreFeature, { shaftDiameterMm: shaftDiaMm, hubOuterDiameterMm: 28, engagementLengthMm: 18 });
        assert.equal(fitOverload.outcome, 'press_overload_reject');
        assert.equal(fitOverload.accepted, false);
        assert.ok(fitOverload.assemblyPressForceN > 20000 || fitOverload.hubVonMisesPa > MACHINING_MATERIALS.aluminum_6061.yieldStrengthPa);
    });

    it('Test 6: LOD invariance (coarse preserves pockets, through-holes & gouges) and bit-exact deterministic replay', () => {
        const runSequence = (wp, pauseAndReload = false) => {
            const mill = createCuttingToolSpec({ id: 'T1', toolRadiusMm: 4, fluteLengthMm: 22 });
            const drill = createCuttingToolSpec({ id: 'T4', type: 'drill', toolRadiusMm: 3, fluteLengthMm: 30 });

            // 1. Cut a pocket
            wp.stepToolMove({ fromMm: [18, 20, 27], toMm: [18, 20, 18], feedMmMin: 600, rpm: 7000, tool: mill, opId: 'OP_PKT', operation: 'pocket' });
            wp.stepToolMove({ fromMm: [18, 20, 18], toMm: [42, 20, 18], feedMmMin: 600, rpm: 7000, tool: mill, opId: 'OP_PKT', operation: 'pocket' });

            let activeWp = wp;
            if (pauseAndReload) {
                const snap = JSON.parse(JSON.stringify(wp.save()));
                activeWp = MachiningWorkpieceField.load(snap);
            }

            // 2. Drill a through-hole
            activeWp.stepToolMove({ fromMm: [65, 25, 27], toMm: [65, 25, -4], feedMmMin: 300, rpm: 4000, tool: drill, opId: 'OP_HOLE', operation: 'drill' });

            // 3. Create an intentional deep gouge inside the pocket (z = 10mm)
            activeWp.stepToolMove({ fromMm: [30, 20, 18], toMm: [30, 20, 10], feedMmMin: 400, rpm: 7000, tool: mill, opId: 'OP_GOUGE', operation: 'pocket' });
            return activeWp;
        };

        const wpA = runSequence(new MachiningWorkpieceField({ sizeMm: [80, 50, 25], dexelPitchMm: 1.0, material: 'aluminum_6061' }), false);
        const wpB = runSequence(new MachiningWorkpieceField({ sizeMm: [80, 50, 25], dexelPitchMm: 1.0, material: 'aluminum_6061' }), true);

        // Bit-exact deterministic replay across save/load boundary
        assert.equal(JSON.stringify(wpA.save()), JSON.stringify(wpB.save()), 'Save/load replay must match bit-for-bit');

        const fineA = wpA.extractStockMesh({ lod: 'fine', units: 'm' });
        const fineB = wpB.extractStockMesh({ lod: 'fine', units: 'm' });
        assert.equal(fineA.positions.length, fineB.positions.length);
        for (let i = 0; i < fineA.positions.length; i++) {
            assert.equal(fineA.positions[i], fineB.positions[i]);
        }

        // LOD invariance: coarse has strictly fewer triangles, yet preserves pocket, through-hole & gouge!
        const coarse = wpA.extractStockMesh({ lod: 'coarse', units: 'm' });
        assert.ok(coarse.triangleCount < fineA.triangleCount * 0.65, `Coarse (${coarse.triangleCount}) must reduce triangles vs fine (${fineA.triangleCount})`);

        // Provenance of pocket AND gouge survives coarse LOD retessellation
        const coarseOps = new Set(coarse.faceOpIds);
        assert.ok(coarseOps.has('OP_PKT'), 'Coarse LOD must preserve pocket feature provenance');
        assert.ok(coarseOps.has('OP_GOUGE'), 'Coarse LOD must NEVER heal over a machined gouge');

        // Verify gouge floor elevation (z = 0.010 m) is present in BOTH fine and coarse meshes around (0.030, 0.020)
        const minTopZNear = (mesh, cx, cy, r) => {
            let bestZ = Infinity;
            for (let i = 0; i < mesh.positions.length; i += 9) {
                // Only inspect upward-facing (+Z) floor triangles
                if (mesh.normals[i + 2] < 0.9) continue;
                const mx = (mesh.positions[i] + mesh.positions[i + 3] + mesh.positions[i + 6]) / 3;
                const my = (mesh.positions[i + 1] + mesh.positions[i + 4] + mesh.positions[i + 7]) / 3;
                const mz = mesh.positions[i + 2];
                if (Math.hypot(mx - cx, my - cy) <= r && mz < bestZ) bestZ = mz;
            }
            return bestZ;
        };

        const fineGougeZ = minTopZNear(fineA, 0.030, 0.020, 0.004);
        const coarseGougeZ = minTopZNear(coarse, 0.030, 0.020, 0.004);
        assert.ok(Math.abs(fineGougeZ - 0.010) < 1e-6);
        assert.ok(Math.abs(coarseGougeZ - 0.010) < 1e-6, `Coarse LOD must preserve exact gouge depth 10mm (got ${coarseGougeZ * 1000}mm)`);

        // Verify through-hole at (0.065, 0.025) remains open (no top surface at center) in coarse LOD
        const coarseHoleTop = minTopZNear(coarse, 0.065, 0.025, 0.0015);
        assert.equal(coarseHoleTop, Infinity, 'Coarse LOD must keep through-hole open');

        // Capability table integrity
        assert.ok(Array.isArray(MACHINING_CAPABILITY_TABLE) && MACHINING_CAPABILITY_TABLE.length >= 10);
    });
});

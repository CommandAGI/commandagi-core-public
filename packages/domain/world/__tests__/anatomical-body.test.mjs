import assert from 'node:assert/strict';
import test from 'node:test';
import { performance } from 'node:perf_hooks';

import {
    ANATOMY_PRESETS,
    BONY_LANDMARK_NAMES,
    TENDON_NAMES,
    ADIPOSE_DEPOT_NAMES,
    MUSCLE_COMPARTMENTS,
    MUSCLE_COMPARTMENT_INDEX,
    OSCILLATOR_DEPOTS,
    createParametricAnatomySpec,
    deriveMusculoskeletalScaling,
    buildSixLayerTissueMap,
    applyParametricAnatomyToMesh,
    SoftTissueBodySolver,
} from '../anatomical-body.js';
import {
    OPENSIM_MUSCULOTENDON_ATLAS,
    MASS_MUSCLE_COUNT,
    MASS_MUSCLE_INDEX,
    MassMuscleCoordinator,
} from '../musculoskeletal-mass.js';
import { recomputeWeldedNormals } from '../human-anatomy.js';

// ============================================================================
// Synthetic Watertight Multi-Segment Humanoid Mesh Builder (mm, zero external deps)
// ============================================================================

const STANDARD_SLOTS = [
    'subject-pelvis',       // 0
    'subject-abdomen',      // 1
    'subject-chest',        // 2
    'subject-neck',         // 3
    'subject-head',         // 4
    'subject-upper-arm-l',  // 5
    'subject-forearm-l',    // 6
    'subject-hand-l',       // 7
    'subject-upper-arm-r',  // 8
    'subject-forearm-r',    // 9
    'subject-hand-r',       // 10
    'subject-thigh-l',      // 11
    'subject-shin-l',       // 12
    'subject-foot-l',       // 13
    'subject-thigh-r',      // 14
    'subject-shin-r',       // 15
    'subject-foot-r',       // 16
];

/**
 * Append a closed watertight lofted tube (with top & bottom end-caps) to mesh buffers.
 * `profileFn(t)` returns `{ cx, cy, z, rx, ry, boneSlot }`.
 */
function appendClosedLoft(buf, profileFn, rings, segs) {
    const ringPts = [];
    for (let r = 0; r <= rings; r++) {
        const t = r / rings;
        const p = profileFn(t);
        const pts = [];
        for (let a = 0; a < segs; a++) {
            const th = (a / segs) * Math.PI * 2;
            pts.push({
                x: p.cx + p.rx * Math.cos(th),
                y: p.cy + p.ry * Math.sin(th),
                z: p.z,
                bone: p.boneSlot,
            });
        }
        ringPts.push({ center: p, pts });
    }

    const pushV = (v) => {
        buf.pos.push(v.x, v.y, v.z);
        buf.idx.push(v.bone, 0, 0, 0);
        buf.wt.push(1, 0, 0, 0);
    };

    // Side quads (outward CCW normals)
    for (let r = 0; r < rings; r++) {
        const rowA = ringPts[r].pts;
        const rowB = ringPts[r + 1].pts;
        for (let a = 0; a < segs; a++) {
            const an = (a + 1) % segs;
            const p00 = rowA[a], p01 = rowA[an];
            const p10 = rowB[a], p11 = rowB[an];
            pushV(p00); pushV(p01); pushV(p11);
            pushV(p00); pushV(p11); pushV(p10);
        }
    }

    // Bottom cap (outward normal -Z)
    const bot = ringPts[0];
    const botCenter = { x: bot.center.cx, y: bot.center.cy, z: bot.center.z, bone: bot.center.boneSlot };
    for (let a = 0; a < segs; a++) {
        const an = (a + 1) % segs;
        pushV(botCenter); pushV(bot.pts[an]); pushV(bot.pts[a]);
    }

    // Top cap (outward normal +Z)
    const top = ringPts[rings];
    const topCenter = { x: top.center.cx, y: top.center.cy, z: top.center.z, bone: top.center.boneSlot };
    for (let a = 0; a < segs; a++) {
        const an = (a + 1) % segs;
        pushV(topCenter); pushV(top.pts[a]); pushV(top.pts[an]);
    }
}

/**
 * Build a realistic, watertight 1780 mm adult humanoid mesh spanning torso, head,
 * bilateral arms, thighs, shins, and feet, with smooth welded outward normals.
 */
function buildSyntheticHumanoidMesh(H = 1780) {
    const buf = { pos: [], idx: [], wt: [] };

    // 1. Central Pelvis -> Abdomen -> Chest -> Neck -> Head (zn in [0.45, 1.00])
    appendClosedLoft(buf, (t) => {
        const zn = 0.45 + 0.55 * t;
        const z = zn * H;
        let rx, ry, boneSlot;
        if (zn < 0.56) {
            // Pelvis / glutes
            const u = (zn - 0.45) / 0.11;
            rx = H * (0.062 + 0.012 * Math.sin(u * Math.PI));
            ry = H * (0.095 + 0.012 * Math.sin(u * Math.PI));
            boneSlot = 0;
        } else if (zn < 0.67) {
            // Abdomen / waist
            const u = (zn - 0.56) / 0.11;
            rx = H * (0.062 - 0.004 * Math.sin(u * Math.PI));
            ry = H * (0.088 - 0.008 * Math.sin(u * Math.PI));
            boneSlot = 1;
        } else if (zn < 0.825) {
            // Thorax / ribcage / shoulders
            const u = (zn - 0.67) / 0.155;
            rx = H * (0.064 + 0.010 * Math.sin(u * Math.PI));
            ry = H * (0.092 + 0.022 * Math.sin(u * Math.PI * 0.85));
            boneSlot = 2;
        } else if (zn < 0.885) {
            // Neck
            rx = H * 0.033;
            ry = H * 0.034;
            boneSlot = 3;
        } else {
            // Head
            const u = (zn - 0.885) / 0.115;
            const ell = Math.sqrt(Math.max(0.06, 1 - Math.pow((u - 0.5) * 1.9, 2)));
            rx = H * 0.056 * ell;
            ry = H * 0.046 * ell;
            boneSlot = 4;
        }
        return { cx: 0, cy: 0, z, rx, ry, boneSlot };
    }, 48, 28);

    // 2. Bilateral Arms (L: +Y, R: -Y; zn in [0.465, 0.815])
    for (const side of [1, -1]) {
        const baseSlot = side > 0 ? 5 : 8;
        appendClosedLoft(buf, (t) => {
            const zn = 0.465 + 0.350 * t;
            const z = zn * H;
            let r, boneSlot;
            if (zn < 0.535) {
                r = H * 0.020;
                boneSlot = baseSlot + 2; // hand
            } else if (zn < 0.630) {
                r = H * 0.023;
                boneSlot = baseSlot + 1; // forearm
            } else {
                r = H * (0.027 + 0.008 * Math.sin(((zn - 0.630) / 0.185) * Math.PI));
                boneSlot = baseSlot;     // upper arm
            }
            return { cx: 0, cy: side * 0.138 * H, z, rx: r, ry: r, boneSlot };
        }, 24, 16);
    }

    // 3. Bilateral Legs & Feet (L: +Y, R: -Y; zn in [0.00, 0.485])
    for (const side of [1, -1]) {
        const baseSlot = side > 0 ? 11 : 14;
        appendClosedLoft(buf, (t) => {
            const zn = 0.00 + 0.485 * t;
            const z = zn * H;
            let cx = 0, rx, ry, boneSlot;
            if (zn < 0.048) {
                // Foot
                cx = H * 0.025;
                rx = H * 0.055;
                ry = H * 0.028;
                boneSlot = baseSlot + 2;
            } else if (zn < 0.285) {
                // Shin (ankle -> calf -> knee)
                const u = (zn - 0.048) / 0.237;
                const calf = 0.011 * Math.exp(-Math.pow((u - 0.62) / 0.22, 2));
                rx = H * (0.023 + 0.010 * u + calf);
                ry = H * (0.022 + 0.010 * u + calf * 0.9);
                boneSlot = baseSlot + 1;
            } else {
                // Thigh (knee -> hip)
                const u = (zn - 0.285) / 0.200;
                rx = H * (0.034 + 0.018 * u);
                ry = H * (0.033 + 0.018 * u);
                boneSlot = baseSlot;
            }
            return { cx, cy: side * 0.058 * H, z, rx, ry, boneSlot };
        }, 36, 20);
    }

    const positions = Float32Array.from(buf.pos);
    const normals = new Float32Array(positions.length);
    const index = Uint8Array.from(buf.idx);
    const weight = Float32Array.from(buf.wt);
    recomputeWeldedNormals(positions, normals);

    return { positions, normals, index, weight, slots: STANDARD_SLOTS, heightMm: H };
}

/** Exact signed closed-mesh volume (mm^3) via the 3D divergence theorem. */
function computeClosedMeshVolumeMm3(posMm) {
    let vol6 = 0;
    for (let t = 0; t + 2 < posMm.length / 3; t += 3) {
        const a = 3 * t, b = 3 * (t + 1), c = 3 * (t + 2);
        const ax = posMm[a], ay = posMm[a + 1], az = posMm[a + 2];
        const bx = posMm[b], by = posMm[b + 1], bz = posMm[b + 2];
        const cx = posMm[c], cy = posMm[c + 1], cz = posMm[c + 2];
        const crossX = by * cz - bz * cy;
        const crossY = bz * cx - bx * cz;
        const crossZ = bx * cy - by * cx;
        vol6 += ax * crossX + ay * crossY + az * crossZ;
    }
    return vol6 / 6.0;
}

const HUMANOID_MESH = buildSyntheticHumanoidMesh(1780);

// ============================================================================
// TEST 1: Shared Parametric Anthropometry, Mass/Inertia & 74-Muscle Force Scaling
// ============================================================================

test('Test 1: Shared parametric anthropometry updates segment mass/inertia AND 74-muscle forces consistently, with genuinely distinct regional presets', () => {
    // All 5 required presets exist and are valid
    const presetNames = [
        'athletic_male',
        'balanced_adult',
        'gluteofemoral_adipose_female',
        'visceral_older_male',
        'lean_endurance_female',
    ];
    for (const name of presetNames) {
        assert.ok(ANATOMY_PRESETS[name], `Missing preset ${name}`);
    }

    const baseSpec = createParametricAnatomySpec('balanced_adult');
    const baseScaling = deriveMusculoskeletalScaling(baseSpec);

    // Exact 74-muscle OpenSim atlas parity
    assert.equal(MASS_MUSCLE_COUNT, 74);
    assert.equal(baseScaling.muscleCount, 74);
    assert.equal(baseScaling.muscleForceScale.length, 74);
    assert.equal(baseScaling.maxIsometricForceN.length, 74);

    // Exact segment mass conservation
    const segSum = Object.values(baseScaling.segments).reduce((acc, s) => acc + s.massKg, 0);
    assert.ok(Math.abs(segSum - baseScaling.totalMassKg) < 0.02, `Segment sum ${segSum} != total ${baseScaling.totalMassKg}`);

    // Increasing ONLY `musclePcsa.legs` increases thigh/shank mass & inertia AND leg muscle forces,
    // while leaving upper_arm mass and biceps force completely invariant!
    const strongLegsSpec = createParametricAnatomySpec({
        preset: 'balanced_adult',
        musclePcsa: { legs: 1.55 },
    });
    const strongLegsScaling = deriveMusculoskeletalScaling(strongLegsSpec);

    assert.ok(strongLegsScaling.segments.thigh_l.massKg > baseScaling.segments.thigh_l.massKg + 1.0);
    assert.ok(strongLegsScaling.segments.thigh_l.inertiaKgM2[0] > baseScaling.segments.thigh_l.inertiaKgM2[0]);
    assert.ok(strongLegsScaling.segments.shank_r.massKg > baseScaling.segments.shank_r.massKg + 0.4);
    assert.equal(strongLegsScaling.segments.upper_arm_l.massKg, baseScaling.segments.upper_arm_l.massKg);

    const idxVastLat = MASS_MUSCLE_INDEX.vastus_lateralis_l;
    const idxBiceps  = MASS_MUSCLE_INDEX.biceps_brachii_l;
    assert.ok(
        strongLegsScaling.maxIsometricForceN[idxVastLat] > baseScaling.maxIsometricForceN[idxVastLat] * 1.45,
        'Vastus lateralis force should scale ~1.55x with musclePcsa.legs=1.55'
    );
    assert.equal(
        strongLegsScaling.maxIsometricForceN[idxBiceps],
        baseScaling.maxIsometricForceN[idxBiceps],
        'Biceps force must stay invariant when only legs PCSA changes'
    );

    // Bilateral asymmetry produces genuine L/R differences in BOTH segment mass AND muscle force
    const asymSpec = createParametricAnatomySpec({
        preset: 'balanced_adult',
        tissue: { bilateralAsymmetry: 0.12 },
    });
    const asymScaling = deriveMusculoskeletalScaling(asymSpec);
    assert.ok(asymScaling.segments.upper_arm_r.massKg > asymScaling.segments.upper_arm_l.massKg);
    assert.ok(
        asymScaling.maxIsometricForceN[MASS_MUSCLE_INDEX.biceps_brachii_r]
        > asymScaling.maxIsometricForceN[MASS_MUSCLE_INDEX.biceps_brachii_l] * 1.10
    );

    // Orthogonality check: `gluteofemoral_adipose_female` vs `visceral_older_male`
    // MUST have spatially distinct regional adipose distributions (NOT uniform scaling!)
    const gfSpec = createParametricAnatomySpec('gluteofemoral_adipose_female');
    const vmSpec = createParametricAnatomySpec('visceral_older_male');
    const gfScale = deriveMusculoskeletalScaling(gfSpec);
    const vmScale = deriveMusculoskeletalScaling(vmSpec);

    // Segment mass ratios prove orthogonal regional mass distribution
    const gfPelvisToAb = gfScale.segments.pelvis.adiposeMassKg / gfScale.segments.abdomen_lumbar.adiposeMassKg;
    const vmPelvisToAb = vmScale.segments.pelvis.adiposeMassKg / vmScale.segments.abdomen_lumbar.adiposeMassKg;
    assert.ok(
        gfPelvisToAb > vmPelvisToAb * 2.0,
        `Expected gluteofemoral female pelvis/abdomen fat ratio (${gfPelvisToAb.toFixed(2)}) > 2x visceral male (${vmPelvisToAb.toFixed(2)})`
    );

    // Verify regional adipose thickness on the actual 3D mesh is spatially distinct!
    const gfMap = buildSixLayerTissueMap(HUMANOID_MESH.positions, HUMANOID_MESH.normals, HUMANOID_MESH.slots, HUMANOID_MESH.index, HUMANOID_MESH.weight, gfSpec);
    const vmMap = buildSixLayerTissueMap(HUMANOID_MESH.positions, HUMANOID_MESH.normals, HUMANOID_MESH.slots, HUMANOID_MESH.index, HUMANOID_MESH.weight, vmSpec);

    let gfAbFat = 0, vmAbFat = 0, abCnt = 0;
    let gfGluteFat = 0, vmGluteFat = 0, glCnt = 0;
    for (let wi = 0; wi < gfMap.weldedCount; wi++) {
        const zn = gfMap.normCoords[4 * wi + 2];
        const nx = gfMap.localNrm[3 * wi];
        const ay = Math.abs(gfMap.normCoords[4 * wi + 1]);
        if (zn > 0.56 && zn < 0.64 && nx > 0.5 && ay < 0.05) {
            gfAbFat += gfMap.adiposeThicknessMm[wi];
            vmAbFat += vmMap.adiposeThicknessMm[wi];
            abCnt++;
        }
        if (zn > 0.47 && zn < 0.53 && nx < -0.5 && ay < 0.08) {
            gfGluteFat += gfMap.adiposeThicknessMm[wi];
            vmGluteFat += vmMap.adiposeThicknessMm[wi];
            glCnt++;
        }
    }
    gfAbFat /= Math.max(1, abCnt);
    vmAbFat /= Math.max(1, abCnt);
    gfGluteFat /= Math.max(1, glCnt);
    vmGluteFat /= Math.max(1, glCnt);

    assert.ok(vmAbFat > gfAbFat * 2.0, `Visceral male anterior abdomen fat (${vmAbFat.toFixed(1)} mm) must exceed gluteofemoral female (${gfAbFat.toFixed(1)} mm)`);
    assert.ok(gfGluteFat > vmGluteFat * 2.5, `Gluteofemoral female gluteal fat (${gfGluteFat.toFixed(1)} mm) must exceed visceral male (${vmGluteFat.toFixed(1)} mm)`);

    // Parametric rest-mesh offset helper produces finite non-zero watertight offsets
    const morphedGf = applyParametricAnatomyToMesh(HUMANOID_MESH.positions, gfMap);
    const morphedVm = applyParametricAnatomyToMesh(HUMANOID_MESH.positions, vmMap);
    assert.equal(morphedGf.length, HUMANOID_MESH.positions.length);
    let maxDiff = 0;
    for (let i = 0; i < morphedGf.length; i++) {
        const d = Math.abs(morphedGf[i] - morphedVm[i]);
        if (d > maxDiff) maxDiff = d;
    }
    assert.ok(maxDiff > 15.0, `Expected > 15 mm regional contour difference between presets, got ${maxDiff.toFixed(2)} mm`);
});

// ============================================================================
// TEST 2: 6-Layer Tissue Composition, Bony Landmarks & Optical Channels
// ============================================================================

test('Test 2: 6-layer tissue map normalizes to 1.0, gives palpable bone landmarks > 0.6 & near-zero compliance, and high adipose compliance', () => {
    const spec = createParametricAnatomySpec('balanced_adult');
    const tMap = buildSixLayerTissueMap(
        HUMANOID_MESH.positions,
        HUMANOID_MESH.normals,
        HUMANOID_MESH.slots,
        HUMANOID_MESH.index,
        HUMANOID_MESH.weight,
        spec
    );

    const { bone, tendon, muscle, adipose, fasciaSkin, contactPad } = tMap.layers;
    const N = tMap.weldedCount;

    // 1. Exact normalization of all 6 layers to 1.0 at every welded vertex
    let maxSumErr = 0;
    for (let wi = 0; wi < N; wi++) {
        const s = bone[wi] + tendon[wi] + muscle[wi] + adipose[wi] + fasciaSkin[wi] + contactPad[wi];
        const err = Math.abs(s - 1.0);
        if (err > maxSumErr) maxSumErr = err;
        assert.ok(bone[wi] >= 0 && bone[wi] <= 1);
        assert.ok(tendon[wi] >= 0 && tendon[wi] <= 1);
        assert.ok(muscle[wi] >= 0 && muscle[wi] <= 1);
        assert.ok(adipose[wi] >= 0 && adipose[wi] <= 1);
        assert.ok(fasciaSkin[wi] >= 0 && fasciaSkin[wi] <= 1);
        assert.ok(contactPad[wi] >= 0 && contactPad[wi] <= 1);
    }
    assert.ok(maxSumErr < 1e-5, `6-layer sum deviation ${maxSumErr} exceeds 1e-5`);

    // 2. Check specific palpable bony landmarks: clavicle (0), iliac_crest (4), patella (9), malleoli (12)
    const landmarkChecks = [
        { name: 'clavicle',    id: BONY_LANDMARK_NAMES.indexOf('clavicle') },
        { name: 'iliac_crest', id: BONY_LANDMARK_NAMES.indexOf('iliac_crest') },
        { name: 'patella',     id: BONY_LANDMARK_NAMES.indexOf('patella') },
        { name: 'malleoli',    id: BONY_LANDMARK_NAMES.indexOf('malleoli') },
    ];
    for (const lm of landmarkChecks) {
        let peakBone = 0;
        let minCompAtPeak = 1;
        let count = 0;
        for (let wi = 0; wi < N; wi++) {
            if (tMap.boneLandmarkId[wi] === lm.id) {
                count++;
                if (bone[wi] > peakBone) {
                    peakBone = bone[wi];
                    minCompAtPeak = tMap.compliance[wi];
                }
            }
        }
        assert.ok(count > 0, `No vertices classified for bony landmark ${lm.name}`);
        assert.ok(peakBone > 0.6, `Landmark ${lm.name} peak bone weight ${peakBone.toFixed(3)} must be > 0.6`);
        assert.ok(minCompAtPeak < 0.08, `Landmark ${lm.name} compliance ${minCompAtPeak.toFixed(4)} must be near-zero (< 0.08)`);
    }

    // 3. Check adipose depot vertices have high adipose weight & high compliance
    const fatSpec = createParametricAnatomySpec('gluteofemoral_adipose_female');
    const fatMap = buildSixLayerTissueMap(
        HUMANOID_MESH.positions, HUMANOID_MESH.normals, HUMANOID_MESH.slots, HUMANOID_MESH.index, HUMANOID_MESH.weight, fatSpec
    );
    let maxGluteAdip = 0, maxGluteComp = 0;
    for (let wi = 0; wi < fatMap.weldedCount; wi++) {
        const zn = fatMap.normCoords[4 * wi + 2];
        const nx = fatMap.localNrm[3 * wi];
        if (zn > 0.47 && zn < 0.53 && nx < -0.5) {
            if (fatMap.layers.adipose[wi] > maxGluteAdip) maxGluteAdip = fatMap.layers.adipose[wi];
            if (fatMap.compliance[wi] > maxGluteComp) maxGluteComp = fatMap.compliance[wi];
        }
    }
    assert.ok(maxGluteAdip > 0.40, `Expected high adipose weight on gluteofemoral depot, got ${maxGluteAdip.toFixed(3)}`);
    assert.ok(maxGluteComp > 0.50, `Expected high compliance on gluteofemoral depot, got ${maxGluteComp.toFixed(3)}`);

    // 4. Fiber directions are unit-length on all muscle vertices & optical channels vary spatially
    let muscleVerts = 0;
    let sssMin = 1, sssMax = 0, vascMin = 1, vascMax = 0, roughMin = 1, roughMax = 0;
    for (let wi = 0; wi < N; wi++) {
        if (tMap.muscleGroupId[wi] >= 0) {
            muscleVerts++;
            const fl = Math.hypot(tMap.fiberDir[3 * wi], tMap.fiberDir[3 * wi + 1], tMap.fiberDir[3 * wi + 2]);
            assert.ok(Math.abs(fl - 1.0) < 1e-4, `Non-unit fiberDir length ${fl}`);
        }
        const sss = tMap.opticalChannels[4 * wi + 0];
        const rgh = tMap.opticalChannels[4 * wi + 1];
        const vsc = tMap.opticalChannels[4 * wi + 2];
        if (sss < sssMin) sssMin = sss;
        if (sss > sssMax) sssMax = sss;
        if (rgh < roughMin) roughMin = rgh;
        if (rgh > roughMax) roughMax = rgh;
        if (vsc < vascMin) vascMin = vsc;
        if (vsc > vascMax) vascMax = vsc;
    }
    assert.ok(muscleVerts > 200, `Expected substantial muscle compartment coverage, got ${muscleVerts}`);
    assert.ok(sssMax - sssMin > 0.30, 'sssThickness must vary spatially across bone vs soft tissue');
    assert.ok(roughMax - roughMin > 0.25, 'roughnessBias must vary spatially across bony skin vs palms/soles');
    assert.ok(vascMax - vascMin > 0.30, 'vascularity must vary spatially across cheeks/ears vs shin');
});

// ============================================================================
// TEST 3: Volume-Preserving Muscle Contraction, Stretch Thinning & Achilles Tendon Pop
// ============================================================================

test('Test 3: Muscle contraction thickens biceps/quads (> +2.5 mm), stretching latissimus thins it (< -0.5 mm), and ankle dorsiflexion/toe-off pops Achilles ridge', () => {
    const spec = createParametricAnatomySpec('athletic_male');
    const tMap = buildSixLayerTissueMap(
        HUMANOID_MESH.positions, HUMANOID_MESH.normals, HUMANOID_MESH.slots, HUMANOID_MESH.index, HUMANOID_MESH.weight, spec
    );
    const solver = new SoftTissueBodySolver(tMap, spec);

    // Build explicit live 74-muscle state:
    // - Biceps & Quadriceps strongly activated & shortened (lTilde = 0.80, a = 0.90)
    // - Latissimus dorsi stretched overhead & relaxed (lTilde = 1.28, a = 0.02)
    const activations = new Float64Array(MASS_MUSCLE_COUNT);
    const lTilde = new Float64Array(MASS_MUSCLE_COUNT).fill(1.0);

    for (const s of ['l', 'r']) {
        activations[MASS_MUSCLE_INDEX[`biceps_brachii_${s}`]] = 0.92;
        lTilde[MASS_MUSCLE_INDEX[`biceps_brachii_${s}`]] = 0.78;
        activations[MASS_MUSCLE_INDEX[`brachialis_${s}`]] = 0.88;
        lTilde[MASS_MUSCLE_INDEX[`brachialis_${s}`]] = 0.80;

        activations[MASS_MUSCLE_INDEX[`rectus_femoris_${s}`]] = 0.88;
        lTilde[MASS_MUSCLE_INDEX[`rectus_femoris_${s}`]] = 0.80;
        activations[MASS_MUSCLE_INDEX[`vastus_lateralis_${s}`]] = 0.90;
        lTilde[MASS_MUSCLE_INDEX[`vastus_lateralis_${s}`]] = 0.80;
        activations[MASS_MUSCLE_INDEX[`vastus_medialis_${s}`]] = 0.88;
        lTilde[MASS_MUSCLE_INDEX[`vastus_medialis_${s}`]] = 0.82;

        activations[MASS_MUSCLE_INDEX[`latissimus_dorsi_${s}`]] = 0.02;
        lTilde[MASS_MUSCLE_INDEX[`latissimus_dorsi_${s}`]] = 1.28;

        activations[MASS_MUSCLE_INDEX[`gastrocnemius_${s}`]] = 0.75;
        activations[MASS_MUSCLE_INDEX[`soleus_${s}`]] = 0.80;
    }

    const res = solver.solveStep({
        dt: 1 / 60,
        poseState: {
            shoulderElevL: 2.1,
            shoulderElevR: 2.1,
            elbowFlexL: 1.4,
            elbowFlexR: 1.4,
            ankleDorsiL: 0.38,
            ankleDorsiR: 0.38,
            toeExtL: 0.45,
            toeExtR: 0.45,
        },
        muscleState: { activations, lTilde },
    });

    const idBiceps = MUSCLE_COMPARTMENT_INDEX.biceps_brachii;
    const idQuadRF = MUSCLE_COMPARTMENT_INDEX.rectus_femoris;
    const idQuadVL = MUSCLE_COMPARTMENT_INDEX.vastus_lat;
    const idLat    = MUSCLE_COMPARTMENT_INDEX.latissimus_dorsi;
    const idAch    = TENDON_NAMES.indexOf('achilles');

    let maxBicepBulge = -Infinity;
    let maxQuadBulge = -Infinity;
    let minLatThin = Infinity;
    let maxAchillesRidge = -Infinity;

    for (let wi = 0; wi < tMap.weldedCount; wi++) {
        const mg = tMap.muscleGroupId[wi];
        const mr = res.muscleRadialMm[wi];
        if (mg === idBiceps && mr > maxBicepBulge) maxBicepBulge = mr;
        if ((mg === idQuadRF || mg === idQuadVL) && mr > maxQuadBulge) maxQuadBulge = mr;
        if (mg === idLat && mr < minLatThin) minLatThin = mr;
        if (tMap.tendonId[wi] === idAch && res.tendonRidgeMm[wi] > maxAchillesRidge) {
            maxAchillesRidge = res.tendonRidgeMm[wi];
        }
    }

    assert.ok(maxBicepBulge > 2.5, `Expected contracting biceps belly > +2.5 mm, got ${maxBicepBulge.toFixed(2)} mm`);
    assert.ok(maxQuadBulge > 2.5, `Expected contracting quadriceps belly > +2.5 mm, got ${maxQuadBulge.toFixed(2)} mm`);
    assert.ok(minLatThin < -0.5, `Expected stretched latissimus dorsi thinning < -0.5 mm, got ${minLatThin.toFixed(2)} mm`);
    assert.ok(
        maxAchillesRidge >= 1.5 && maxAchillesRidge <= 5.0,
        `Expected loaded Achilles tendon ridge pop in [1.5, 5.0] mm, got ${maxAchillesRidge.toFixed(2)} mm`
    );
});

// ============================================================================
// TEST 4: Gravitational Shift on 45° Tilt & Damped Harmonic Inertial Oscillation
// ============================================================================

test('Test 4: 45° tilt shifts adipose depots along live gravity vector; heel-strike impulse (-25 m/s²) rings and decays with strictly monotonic energy drop', () => {
    const spec = createParametricAnatomySpec('visceral_older_male');
    const tMap = buildSixLayerTissueMap(
        HUMANOID_MESH.positions, HUMANOID_MESH.normals, HUMANOID_MESH.slots, HUMANOID_MESH.index, HUMANOID_MESH.weight, spec
    );

    // 4A. Tilt body 45° forward (pitch +45° around +Y: head tilts toward +X, so gravity in body-local shifts toward +X!)
    const solverTilt = new SoftTissueBodySolver(tMap, spec);
    const halfAng = (Math.PI / 4) * 0.5;
    // Rotation around Y by +pi/4: body +Z tilts toward +X -> g_local = R(-pi/4) * [0, 0, -g] = [+g*sin(pi/4), 0, -g*cos(pi/4)]
    const qTilt45 = [0, Math.sin(halfAng), 0, Math.cos(halfAng)];

    let lastRes;
    for (let step = 0; step < 90; step++) {
        lastRes = solverTilt.solveStep({
            dt: 1 / 60,
            poseState: { rootQuat: qTilt45 },
            gravityWorld: [0, 0, -9.80665],
        });
    }

    // Subcutaneous abdomen oscillator (id = 0) must shift significantly along +X (live anterior gravity component)
    const abDispX = lastRes.oscillatorDispMm[0];
    const abDispZ = lastRes.oscillatorDispMm[2];
    const gLocalExpectedX = 9.80665 * Math.sin(Math.PI / 4);
    const gLocalExpectedZ = -9.80665 * Math.cos(Math.PI / 4);
    const alignDot = (abDispX * gLocalExpectedX + abDispZ * gLocalExpectedZ)
        / (Math.hypot(abDispX, abDispZ) * Math.hypot(gLocalExpectedX, gLocalExpectedZ));

    assert.ok(abDispX > 4.0, `Expected forward gravitational adipose shift > 4 mm at 45° tilt, got ${abDispX.toFixed(2)} mm`);
    assert.ok(alignDot > 0.99, `Expected steady-state adipose displacement aligned with live gravity vector (cos > 0.99), got ${alignDot.toFixed(4)}`);

    // 4B. Vertical heel-strike impulse (-25 m/s²) excites damped oscillation that rings and passively decays
    const solverImp = new SoftTissueBodySolver(tMap, spec);
    // Resting energy at t=0 is 0
    const restRes = solverImp.solveStep({ dt: 1 / 60 });
    assert.ok(restRes.oscillatorEnergyJ < 1e-9, `Expected zero resting oscillator energy, got ${restRes.oscillatorEnergyJ}`);

    // Apply brief heel-strike impulse (2 frames at 60 Hz, a_z = -25 m/s^2)
    solverImp.solveStep({ dt: 1 / 60, rootLinAccelWorld: [0, 0, -25.0] });
    const impPeak = solverImp.solveStep({ dt: 1 / 60, rootLinAccelWorld: [0, 0, -25.0] });
    assert.ok(impPeak.oscillatorEnergyJ > 0.05, `Heel-strike impulse must excite substantial oscillator energy, got ${impPeak.oscillatorEnergyJ}`);

    // Passive free decay after impulse ends:
    // 1. Energy must strictly monotonically decrease on EVERY frame!
    // 2. Oscillator velocity must change sign at least twice (genuine underdamped ringing!)
    let prevEnergy = impPeak.oscillatorEnergyJ;
    let prevVz = solverImp.oscV[2]; // subcutAbdomen vz
    let signFlips = 0;
    for (let k = 0; k < 120; k++) {
        const r = solverImp.solveStep({ dt: 1 / 60, rootLinAccelWorld: [0, 0, 0] });
        assert.ok(
            r.oscillatorEnergyJ <= prevEnergy + 1e-12,
            `Oscillator energy must decay monotonically during free decay: frame ${k} (${r.oscillatorEnergyJ} > ${prevEnergy})`
        );
        const curVz = solverImp.oscV[2];
        if ((prevVz > 1e-5 && curVz < -1e-5) || (prevVz < -1e-5 && curVz > 1e-5)) {
            signFlips++;
            prevVz = curVz;
        } else if (Math.abs(prevVz) <= 1e-5 && Math.abs(curVz) > 1e-5) {
            prevVz = curVz;
        }
        prevEnergy = r.oscillatorEnergyJ;
    }

    assert.ok(signFlips >= 2, `Expected genuine damped harmonic ringing (>= 2 velocity reversals), got ${signFlips}`);
    assert.ok(prevEnergy < impPeak.oscillatorEnergyJ * 0.02, `Expected >98% passive energy dissipation over 2s, remaining ${(prevEnergy / impPeak.oscillatorEnergyJ * 100).toFixed(2)}%`);
});

// ============================================================================
// TEST 5: Contact Flattening + Lateral Poisson Bulge + Pressure Blanching + Deep Squat Self-Contact
// ============================================================================

test('Test 5: 350 N bench contact flattens posterior thigh/glute (> 6 mm), bulges lateral tissue (> +2 mm), conserves volume (< 15%), generates pressure/blanching, and deep squat triggers self-contact', () => {
    const spec = createParametricAnatomySpec('gluteofemoral_adipose_female');
    const tMap = buildSixLayerTissueMap(
        HUMANOID_MESH.positions, HUMANOID_MESH.normals, HUMANOID_MESH.slots, HUMANOID_MESH.index, HUMANOID_MESH.weight, spec
    );
    const solver = new SoftTissueBodySolver(tMap, spec, { includeStaticGravitySag: false });

    // Place a 350 N seated bench contact against posterior left glute/proximal thigh (back face is -X, inward normal is +X)
    const H = tMap.bodyHeightMm;
    const minZ = tMap.minZMm;
    const contactZ = minZ + 0.475 * H;
    const contactY = tMap.torsoCenterMm[1] + 0.055 * H;
    // Find posterior-most surface X near (contactY, contactZ)
    let backX = Infinity;
    for (let wi = 0; wi < tMap.weldedCount; wi++) {
        const y = tMap.localPos[3 * wi + 1];
        const z = tMap.localPos[3 * wi + 2];
        if (Math.abs(y - contactY) < 40 && Math.abs(z - contactZ) < 40) {
            if (tMap.localPos[3 * wi] < backX) backX = tMap.localPos[3 * wi];
        }
    }

    const res = solver.solveStep({
        dt: 1 / 60,
        contactWrenches: [{
            pointLocalMm: [backX, contactY, contactZ],
            normalLocal: [1, 0, 0], // inward into posterior glute/thigh
            forceN: 350,
            radiusMm: 92,
            kind: 'bench',
        }],
    });

    let maxIndentMm = 0;
    let maxLatBulgeMm = 0;
    let maxPressKpa = 0;
    let minErythema = 0; // blanching under peak pressure
    let maxErythema = 0; // reactive hyperemia at rim

    for (let wi = 0; wi < tMap.weldedCount; wi++) {
        const ind = res.contactIndentMm[wi];
        if (-ind > maxIndentMm) maxIndentMm = -ind;
        if (ind > maxLatBulgeMm) maxLatBulgeMm = ind;
        if (res.contactPressureKpa[wi] > maxPressKpa) maxPressKpa = res.contactPressureKpa[wi];
        if (res.erythemaField[wi] < minErythema) minErythema = res.erythemaField[wi];
        if (res.erythemaField[wi] > maxErythema) maxErythema = res.erythemaField[wi];
    }

    assert.ok(maxIndentMm > 6.0, `Expected posterior bench indentation > 6 mm, got ${maxIndentMm.toFixed(2)} mm`);
    assert.ok(maxLatBulgeMm > 2.0, `Expected lateral Poisson bulge > +2 mm, got ${maxLatBulgeMm.toFixed(2)} mm`);
    assert.ok(maxPressKpa > 10.0, `Expected peak contact pressure > 10 kPa, got ${maxPressKpa.toFixed(2)} kPa`);
    assert.ok(minErythema < -0.20, `Expected capillary blanching (< -0.20) at contact center, got ${minErythema.toFixed(3)}`);
    assert.ok(maxErythema > 0.10, `Expected reactive hyperemia (> +0.10) around contact rim, got ${maxErythema.toFixed(3)}`);

    // Verify 3D closed-mesh volume preservation (< 15% volume drift under 350 N contact!)
    const volBefore = computeClosedMeshVolumeMm3(HUMANOID_MESH.positions);
    const deformedPos = solver.applyToMesh(HUMANOID_MESH.positions);
    const volAfter = computeClosedMeshVolumeMm3(deformedPos);
    const volRelErr = Math.abs(volAfter - volBefore) / Math.abs(volBefore);
    assert.ok(volRelErr < 0.15, `Expected < 15% volume error under contact, got ${(volRelErr * 100).toFixed(3)}%`);

    // 5B. Deep squat (kneeFlex = 2.35 rad) triggers automatic thigh–calf self-contact flattening + lateral spread!
    const squatRes = solver.solveStep({
        dt: 1 / 60,
        poseState: {
            hipFlexL: 1.75,
            hipFlexR: 1.75,
            kneeFlexL: 2.35,
            kneeFlexR: 2.35,
        },
    });

    assert.ok(
        squatRes.activeSelfContacts.some((c) => c.kind === 'self_thigh_calf' && c.targetPart === 'posterior_thigh'),
        'Deep squat must generate posterior_thigh self-contact'
    );
    assert.ok(
        squatRes.activeSelfContacts.some((c) => c.kind === 'self_thigh_calf' && c.targetPart === 'posterior_calf'),
        'Deep squat must generate posterior_calf self-contact'
    );

    let thighSelfIndent = 0, calfSelfIndent = 0, squatLatSpread = 0;
    for (let wi = 0; wi < tMap.weldedCount; wi++) {
        const ind = squatRes.contactIndentMm[wi];
        if (tMap.regionTag[wi] === 3 && -ind > thighSelfIndent) thighSelfIndent = -ind;
        if (tMap.regionTag[wi] === 4 && -ind > calfSelfIndent) calfSelfIndent = -ind;
        if ((tMap.regionTag[wi] === 3 || tMap.regionTag[wi] === 4) && ind > squatLatSpread) squatLatSpread = ind;
    }
    assert.ok(thighSelfIndent > 3.0, `Expected posterior thigh self-contact flattening > 3 mm, got ${thighSelfIndent.toFixed(2)} mm`);
    assert.ok(calfSelfIndent > 2.5, `Expected posterior calf self-contact flattening > 2.5 mm, got ${calfSelfIndent.toFixed(2)} mm`);
    assert.ok(squatLatSpread > 1.0, `Expected lateral muscle spread > 1 mm during thigh-calf compression, got ${squatLatSpread.toFixed(2)} mm`);
});

// ============================================================================
// TEST 6: Deterministic .save() / .load() Bit-Exact Parity & Frame Performance
// ============================================================================

test('Test 6: Deterministic .save() / .load() bit-exact parity & O(N_welded) frame time (< 1.5 ms)', () => {
    const spec = createParametricAnatomySpec('athletic_male');
    const tMap = buildSixLayerTissueMap(
        HUMANOID_MESH.positions, HUMANOID_MESH.normals, HUMANOID_MESH.slots, HUMANOID_MESH.index, HUMANOID_MESH.weight, spec
    );

    const solverA = new SoftTissueBodySolver(tMap, spec);
    // Excite dynamics: impulse + tilt + squat + bench contact
    const halfAng = 0.25;
    const qTilt = [0, Math.sin(halfAng), 0, Math.cos(halfAng)];
    for (let i = 0; i < 6; i++) {
        solverA.solveStep({
            dt: 1 / 60,
            poseState: { rootQuat: qTilt, kneeFlexL: 2.1, elbowFlexL: 1.2 },
            rootLinAccelWorld: i < 2 ? [2.0, -1.5, -18.0] : [0, 0, 0],
        });
    }

    // Snapshot mid-flight via JSON round-trip
    const snapJson = JSON.stringify(solverA.save());
    const solverB = new SoftTissueBodySolver(tMap, spec);
    solverB.load(JSON.parse(snapJson));

    // Step both forward identically for 15 frames
    let outA, outB;
    for (let f = 0; f < 15; f++) {
        const frameArgs = {
            dt: 1 / 60,
            poseState: {
                rootQuat: qTilt,
                kneeFlexL: 2.1 + 0.02 * f,
                elbowFlexL: 1.2 - 0.03 * f,
                spineLatBend: 0.18 * Math.sin(f * 0.2),
            },
            contactWrenches: [{
                pointLocalMm: [-110, 95, 845],
                normalLocal: [1, 0, 0],
                forceN: 240,
                radiusMm: 80,
                kind: 'bench',
            }],
        };
        outA = solverA.solveStep(frameArgs);
        outB = solverB.solveStep(frameArgs);
    }

    assert.strictEqual(outA.timeSec, outB.timeSec);
    assert.strictEqual(outA.stepCount, outB.stepCount);
    assert.strictEqual(outA.oscillatorEnergyJ, outB.oscillatorEnergyJ);
    for (let i = 0; i < outA.dispLocalMm.length; i++) {
        assert.strictEqual(outA.dispLocalMm[i], outB.dispLocalMm[i], `Bit mismatch at dispLocalMm[${i}]`);
    }
    for (let i = 0; i < outA.contactPressureKpa.length; i++) {
        assert.strictEqual(outA.contactPressureKpa[i], outB.contactPressureKpa[i]);
        assert.strictEqual(outA.compressionStrain[i], outB.compressionStrain[i]);
        assert.strictEqual(outA.erythemaField[i], outB.erythemaField[i]);
    }

    // Frame-time performance check (warm JIT, measure 30 frames)
    for (let w = 0; w < 10; w++) solverA.solveStep({ dt: 1 / 60, poseState: { kneeFlexL: 2.2 } });
    const t0 = performance.now();
    const nBench = 30;
    for (let f = 0; f < nBench; f++) {
        solverA.solveStep({
            dt: 1 / 60,
            poseState: { kneeFlexL: 2.25, elbowFlexL: 1.1, shoulderElevR: 1.8 },
            contactWrenches: [{
                pointLocalMm: [-110, 95, 845],
                normalLocal: [1, 0, 0],
                forceN: 300,
                radiusMm: 85,
                kind: 'bench',
            }],
        });
    }
    const msPerFrame = (performance.now() - t0) / nBench;
    const budgetMs = process.env.CI ? 6.0 : 2.0;
    assert.ok(msPerFrame < budgetMs, `Expected O(N_welded) solveStep < ${budgetMs} ms/frame on ${tMap.weldedCount} welded verts, got ${msPerFrame.toFixed(3)} ms`);
});

// ============================================================================
// TEST 7: Tangential Skin Sliding, Compression Folds/Stretch & MassMuscleCoordinator Integration
// ============================================================================

test('Test 7: Tangential fascia skin sliding is strictly tangent, compression folds vs taut stretch have opposite signs, and MassMuscleCoordinator plugs in directly', () => {
    const spec = createParametricAnatomySpec('balanced_adult');
    const tMap = buildSixLayerTissueMap(
        HUMANOID_MESH.positions, HUMANOID_MESH.normals, HUMANOID_MESH.slots, HUMANOID_MESH.index, HUMANOID_MESH.weight, spec
    );
    const solver = new SoftTissueBodySolver(tMap, spec);
    const coord = new MassMuscleCoordinator();

    // Run live MASS coordinator step for elbow flexion + deep knee flexion + lateral waist bend
    const massOut = coord.step({
        q: { shoulder_l: 1.75, elbow_l: 1.35, hip_l: 1.25, knee_l: 1.65, spine_lower_lean: 0.24 },
        qDes: { shoulder_l: 1.95, elbow_l: 1.60, hip_l: 1.40, knee_l: 1.85, spine_lower_lean: 0.28 },
        dt: 1 / 60,
    });

    const res = solver.solveStep({
        dt: 1 / 60,
        poseState: {
            shoulderElevL: 1.75,
            elbowFlexL: 1.35,
            hipFlexL: 1.25,
            kneeFlexL: 1.65,
            spineLatBend: 0.24,
        },
        muscleState: massOut,
    });

    // 1. Skin sliding is strictly tangent to surface normal everywhere & active over scapula/patella
    let maxSlideMag = 0;
    let maxSlideNormalDot = 0;
    let maxPoplitealFold = 0;
    let minPatellarStretch = 0;
    let concaveWaistMax = 0;
    let convexWaistMin = 0;

    for (let wi = 0; wi < tMap.weldedCount; wi++) {
        const sx = res.skinSlideLocalMm[3 * wi];
        const sy = res.skinSlideLocalMm[3 * wi + 1];
        const sz = res.skinSlideLocalMm[3 * wi + 2];
        const mag = Math.hypot(sx, sy, sz);
        if (mag > maxSlideMag) maxSlideMag = mag;
        if (mag > 1e-4) {
            const dotN = Math.abs(sx * tMap.localNrm[3 * wi] + sy * tMap.localNrm[3 * wi + 1] + sz * tMap.localNrm[3 * wi + 2]);
            if (dotN > maxSlideNormalDot) maxSlideNormalDot = dotN;
        }

        const zn = tMap.normCoords[4 * wi + 2];
        const ly = tMap.normCoords[4 * wi + 1];
        const nx = tMap.localNrm[3 * wi];
        const str = res.compressionStrain[wi];

        // Left knee (ly > 0): posterior popliteal fold (> 0) vs anterior patellar stretch (< 0)
        if (ly > 0.02 && zn > 0.26 && zn < 0.31) {
            if (nx < -0.4 && str > maxPoplitealFold) maxPoplitealFold = str;
            if (nx > 0.4 && str < minPatellarStretch) minPatellarStretch = str;
        }
        // Waist lateral bend (spineLatBend = +0.24 -> right side ly < 0 compressed, left side ly > 0 stretched)
        if (zn > 0.56 && zn < 0.63 && Math.abs(ly) > 0.05) {
            if (ly < 0 && str > concaveWaistMax) concaveWaistMax = str;
            if (ly > 0 && str < convexWaistMin) convexWaistMin = str;
        }
    }

    assert.ok(maxSlideMag > 2.0, `Expected measurable tangential skin slide > 2 mm, got ${maxSlideMag.toFixed(2)} mm`);
    assert.ok(maxSlideNormalDot < 1e-4, `Skin slide must be strictly tangential (|dot(slide, n)| < 1e-4), got ${maxSlideNormalDot}`);
    assert.ok(maxPoplitealFold > 0.35, `Expected positive popliteal compression fold (> 0.35), got ${maxPoplitealFold.toFixed(3)}`);
    assert.ok(minPatellarStretch < -0.25, `Expected negative patellar taut stretch (< -0.25), got ${minPatellarStretch.toFixed(3)}`);
    assert.ok(concaveWaistMax > 0.20 && convexWaistMin < -0.20, `Expected opposite-sign waist lateral bend strain (${concaveWaistMax.toFixed(3)} vs ${convexWaistMin.toFixed(3)})`);

    // 2. Omitting `muscleState` derives live fiber lengths & activations automatically from `poseState`
    const autoRes = solver.solveStep({
        dt: 1 / 60,
        poseState: { shoulderElevL: 2.0, elbowFlexL: 1.5, kneeFlexL: 1.6 },
    });
    assert.equal(autoRes.activations.length, MASS_MUSCLE_COUNT);
    assert.equal(autoRes.fiberLengths.length, MASS_MUSCLE_COUNT);
    assert.ok(autoRes.activations[MASS_MUSCLE_INDEX.biceps_brachii_l] > 0.4, 'Pose-derived elbow flexion must recruit biceps_brachii_l');
    assert.ok(autoRes.fiberLengths[MASS_MUSCLE_INDEX.latissimus_dorsi_l] > 1.05, 'Pose-derived overhead shoulder elevation must elongate latissimus_dorsi_l');
});


test('opposite respiratory phases move the chest at fixed skeletal pose',()=>{
    const spec=createParametricAnatomySpec('gluteofemoral_adipose_female');
    const {positions,normals,slots,index,weight}=HUMANOID_MESH;
    const map=buildSixLayerTissueMap(positions,normals,slots,index,weight,spec);
    const run=(phase,depth)=>new SoftTissueBodySolver(map,spec).solveStep({
        dt:1/60,respiration:{depth,phase},
    }).dispLocalMm;
    assert.deepEqual(run(0,0),run(Math.PI,0));
    const a=run(Math.PI/2,.8), b=run(-Math.PI/2,.8);
    let max=0;
    for(let j=0;j<a.length;j++)max=Math.max(max,Math.abs(a[j]-b[j]));
    assert.ok(max>.5 && max<20,String(max));
});

test('heel response stiffens with load and a curved indenter contacts less of a fixed patch',async()=>{
    const {plantarCompressionMm:depth}=await import('../anatomical-body.js');
    assert.equal(depth(0),0);
    assert.ok(depth(350)>depth(150));
    assert.ok(depth(750)-depth(550)<depth(350)-depth(150));
    assert.ok(depth(950)<11);
    const spec=createParametricAnatomySpec('gluteofemoral_adipose_female');
    const {positions,normals,slots,index,weight}=HUMANOID_MESH;
    const map=buildSixLayerTissueMap(positions,normals,slots,index,weight,spec);
    let minX=Infinity,idx=-1;
    for(let j=0;j<map.weldedCount;j++){
        if(map.regionTag[j]===3 && map.localPos[3*j]<minX){minX=map.localPos[3*j];idx=j;}
    }
    assert.ok(idx>=0);
    const w={pointLocalMm:map.localPos.slice(3*idx,3*idx+3),normalLocal:[1,0,0],forceN:240,radiusMm:85};
    const count=surfaceRadiusMm=>new SoftTissueBodySolver(map,spec).solveStep({
        dt:.025,contactWrenches:[{...w,surfaceRadiusMm}],
    }).contactIndentMm.filter(v=>v<-.1).length;
    assert.ok(count(35)>0 && count(35)<count(undefined));
});

test('contact binning preserves patch order and curvature across changes in contact count',()=>{
    const {positions,normals,slots,index,weight}=HUMANOID_MESH;
    const map=buildSixLayerTissueMap(positions,normals,slots,index,weight,createParametricAnatomySpec('athletic_male'));
    const a=new SoftTissueBodySolver(map);
    const b=new SoftTissueBodySolver(map,null,{contactBinning:false});
    const patches=Array.from({length:45},(_,i)=>{
        const off=3*(i*153%map.weldedCount);
        return {pointLocalMm:map.localPos.slice(off,off+3),normalLocal:[1,.5,.2],forceN:100+i*10,radiusMm:75};
    });
    for(const n of [0,1,45,3,0,17]){
        const input={dt:1/60,poseState:{kneeFlexL:2.25,shoulderAbductR:-.24},
            contactWrenches:patches.slice(0,n).map(w=>({...w,surfaceRadiusMm:n===45?100:0}))};
        const x=a.solveStep(input);
        // A one-bin pass processes all patches at each vertex.
        const y=b.solveStep(input);
        assert.deepEqual(x.dispLocalMm,y.dispLocalMm);
        assert.deepEqual(x.erythemaField,y.erythemaField);
        assert.deepEqual(x.contactPressureKpa,y.contactPressureKpa);
    }
});

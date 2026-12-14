import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import {
    weldMeshVertices,
    recomputeWeldedNormals,
    diffuseSkinningWeights,
    applyAnatomicalRelief,
    computeDualQuaternionSkinning,
} from '../human-anatomy.js';
import { parseGLB } from '../geometry.js';
import { placeBodyRobots } from '../sim-bodies.js';
import { skinnedLook, poseSkinned } from '../sim-mesh.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEVICE_LOADER_PATH = path.resolve(__dirname, '../../../../../sim_host/device_loader.mjs');

/**
 * Helper: build a synthetic watertight cylinder mesh (unindexed triangle soup with a UV seam split!)
 * spanning z in [0, H] along Z, radius R, with a sharp 1-bone binary weight split at z = H/2.
 */
function buildSyntheticJointCylinder({ radius = 60, height = 400, rings = 24, segs = 24 } = {}) {
    const pos = [];
    const nrm = [];
    const idx = [];
    const wt = [];
    const col = [];

    const pt = (r, a) => {
        const z = (r / rings) * height;
        const th = (a / segs) * Math.PI * 2;
        const nx = Math.cos(th), ny = Math.sin(th);
        return { x: radius * nx, y: radius * ny, z, nx, ny, nz: 0, bone: r < rings / 2 ? 0 : 1 };
    };
    const pushVert = (p, seamShift = 0) => {
        pos.push(p.x, p.y, p.z);
        nrm.push(p.nx, p.ny, p.nz);
        idx.push(p.bone, 0, 0, 0);
        wt.push(1, 0, 0, 0);
        // Inject artificial UV-seam color step on seamShift vertices
        col.push(0.8 + seamShift, 0.65 + seamShift, 0.55 + seamShift);
    };

    for (let r = 0; r < rings; r++) {
        for (let a = 0; a < segs; a++) {
            const p00 = pt(r, a);
            const p10 = pt(r + 1, a);
            const p11 = pt(r + 1, a + 1);
            const p01 = pt(r, a + 1);
            const sA = a === 0 ? 0.06 : 0;
            const sB = a === segs - 1 ? -0.06 : 0;
            pushVert(p00, sA); pushVert(p10, sA); pushVert(p11, sB);
            pushVert(p00, sA); pushVert(p11, sB); pushVert(p01, sB);
        }
    }
    return {
        positions: Float32Array.from(pos),
        normals: Float32Array.from(nrm),
        index: Uint8Array.from(idx),
        weight: Float32Array.from(wt),
        colors: Float32Array.from(col),
        slots: ['subject-chest', 'subject-upper-arm-l'],
    };
}

/**
 * Reference naive Linear Blend Skinning (LBS) for quantitative comparison against DQS.
 */
function naiveLBS(restMm, restNormals, index, weight, boneQuats, boneTrans, startTransforms) {
    const qmat = ([x, y, z, w]) => [
        1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
        2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
        2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    ];
    const n = startTransforms.length;
    const M = new Float64Array(n * 12);
    for (let j = 0; j < n; j++) {
        const q = boneQuats[j], t = boneTrans[j], s0 = startTransforms[j];
        if (!q || !t || !s0) { M.set([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], j * 12); continue; }
        const R1 = qmat(q), R0 = qmat(s0.q);
        const R = [0, 1, 2].flatMap(r => [0, 1, 2].map(c => R1[3 * r] * R0[3 * c] + R1[3 * r + 1] * R0[3 * c + 1] + R1[3 * r + 2] * R0[3 * c + 2]));
        const p0 = s0.p.map(v => v * 1000), p = t.map(v => v * 1000);
        const tr = [0, 1, 2].map(r => p[r] - (R[3 * r] * p0[0] + R[3 * r + 1] * p0[1] + R[3 * r + 2] * p0[2]));
        M.set([...R, ...tr], j * 12);
    }
    const outP = new Float32Array(restMm.length);
    for (let i = 0, v = 0; v < restMm.length; i += 4, v += 3) {
        const x = restMm[v], y = restMm[v + 1], z = restMm[v + 2];
        let px = 0, py = 0, pz = 0;
        for (let k = 0; k < 4; k++) {
            const w = weight[i + k];
            if (!w) continue;
            const o = index[i + k] * 12;
            px += w * (M[o] * x + M[o + 1] * y + M[o + 2] * z + M[o + 9]);
            py += w * (M[o + 3] * x + M[o + 4] * y + M[o + 5] * z + M[o + 10]);
            pz += w * (M[o + 6] * x + M[o + 7] * y + M[o + 8] * z + M[o + 11]);
        }
        outP[v] = px; outP[v + 1] = py; outP[v + 2] = pz;
    }
    return outP;
}

function meshDeformationMetrics(restMm, posedMm) {
    let maxStretch = 0;
    let stretchGt3 = 0;
    let minAreaRatio = Infinity;
    let collapsedTris = 0;
    let totalTris = 0;
    for (let t = 0; t + 2 < restMm.length / 3; t += 3) {
        const o0 = 3 * t, o1 = 3 * (t + 1), o2 = 3 * (t + 2);
        const edge = (arr, a, b) => Math.hypot(arr[a] - arr[b], arr[a + 1] - arr[b + 1], arr[a + 2] - arr[b + 2]);
        const area = (arr) => {
            const e1x = arr[o1] - arr[o0], e1y = arr[o1 + 1] - arr[o0 + 1], e1z = arr[o1 + 2] - arr[o0 + 2];
            const e2x = arr[o2] - arr[o0], e2y = arr[o2 + 1] - arr[o0 + 1], e2z = arr[o2 + 2] - arr[o0 + 2];
            return 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
        };
        const aRest = area(restMm);
        if (aRest < 1e-2) continue;
        totalTris++;
        const aPosed = area(posedMm);
        const ar = aPosed / aRest;
        if (ar < minAreaRatio) minAreaRatio = ar;
        if (ar < 0.25) collapsedTris++;
        for (const [a, b] of [[o0, o1], [o1, o2], [o2, o0]]) {
            const er = edge(restMm, a, b);
            if (er < 5.0) continue; // ignore sub-5mm folded armpit micro-creases that naturally unfold overhead
            const ep = edge(posedMm, a, b);
            const ratio = ep / er;
            if (ratio > maxStretch) maxStretch = ratio;
            if (ratio > 3.0) stretchGt3++;
        }
    }
    return { maxStretch, stretchGt3, minAreaRatio, collapsedTris, totalTris };
}

test('diffuseSkinningWeights dramatically reduces rigid boundary jumps and stays normalized', () => {
    const cyl = buildSyntheticJointCylinder();
    const res = diffuseSkinningWeights(cyl.positions, cyl.index, cyl.weight, cyl.slots, {
        iterations: 12,
        lambda: 0.48,
    });
    assert.equal(res.maxAdjacentJumpBefore, 1.0, 'synthetic binary split starts with jump = 1.0');
    assert.ok(
        res.maxAdjacentJumpAfter < 0.30,
        `expected maxAdjacentJumpAfter < 0.30, got ${res.maxAdjacentJumpAfter.toFixed(4)}`
    );

    // Every vertex's top-4 weights must sum cleanly to 1.0 and coincident welded vertices must match identically
    const nV = cyl.positions.length / 3;
    for (let i = 0; i < nV; i++) {
        const sum = cyl.weight[4 * i] + cyl.weight[4 * i + 1] + cyl.weight[4 * i + 2] + cyl.weight[4 * i + 3];
        assert.ok(Math.abs(sum - 1.0) < 1e-4, `weights must sum to 1, got ${sum}`);
    }
    for (const list of res.weld.w2vLists) {
        const a = list[0];
        for (let k = 1; k < list.length; k++) {
            const b = list[k];
            for (let q = 0; q < 4; q++) {
                assert.equal(cyl.index[4 * a + q], cyl.index[4 * b + q]);
                assert.equal(cyl.weight[4 * a + q], cyl.weight[4 * b + q]);
            }
        }
    }
});

test('DQS preserves volume and avoids candy-wrapper collapse at 135° twist/bend far better than LBS', () => {
    const cyl = buildSyntheticJointCylinder({ radius: 60, height: 400, rings: 24, segs: 24 });
    diffuseSkinningWeights(cyl.positions, cyl.index, cyl.weight, cyl.slots, { iterations: 10, lambda: 0.48 });

    // Apply a 135° axial twist + 115° bend between bone 0 and bone 1!
    const halfTwist = (135 * Math.PI / 180) * 0.5;
    const qTwist = [0, 0, Math.sin(halfTwist), Math.cos(halfTwist)];
    const start = [
        { p: [0, 0, 0.1], q: [0, 0, 0, 1] },
        { p: [0, 0, 0.3], q: [0, 0, 0, 1] },
    ];
    const boneQuats = [[0, 0, 0, 1], qTwist];
    const boneTrans = [[0, 0, 0.1], [0, 0, 0.3]];

    const lbsPos = naiveLBS(cyl.positions, cyl.normals, cyl.index, cyl.weight, boneQuats, boneTrans, start);
    const dqsPos = new Float32Array(cyl.positions.length);
    const dqsNrm = new Float32Array(cyl.normals.length);
    computeDualQuaternionSkinning(
        cyl.positions, cyl.normals, cyl.index, cyl.weight,
        boneQuats, boneTrans, start, dqsPos, dqsNrm,
        { slots: cyl.slots, enablePoseAnatomy: false }
    );

    // Measure mid-cylinder cross-section radius at z = 200 mm (exact 50/50 blend plane!)
    const meanMidRadius = (arr) => {
        let s = 0, c = 0;
        for (let i = 0; i < cyl.positions.length / 3; i++) {
            if (Math.abs(cyl.positions[3 * i + 2] - 200) < 12) {
                s += Math.hypot(arr[3 * i], arr[3 * i + 1]);
                c++;
            }
        }
        return s / (c || 1);
    };
    const rRest = meanMidRadius(cyl.positions);
    const rLbs = meanMidRadius(lbsPos);
    const rDqs = meanMidRadius(dqsPos);

    assert.ok(rLbs < rRest * 0.55, `LBS should suffer severe candy-wrapper pinch (got ${rLbs.toFixed(1)} vs ${rRest.toFixed(1)})`);
    assert.ok(rDqs > rRest * 0.96, `DQS must preserve >=96% cylinder radius at 135° twist (got ${rDqs.toFixed(1)} vs ${rRest.toFixed(1)})`);

    // Normals produced by DQS must all be unit length
    for (let i = 0; i < dqsNrm.length; i += 3) {
        const l = Math.hypot(dqsNrm[i], dqsNrm[i + 1], dqsNrm[i + 2]);
        assert.ok(Math.abs(l - 1) < 1e-4, `DQS normal length must be 1, got ${l}`);
    }
});

// Integration tests against the real MakeHuman CC0 `human-avatar` GLB when available locally
const HUMAN_GLB = '/Users/jacob/Code/commandagi/working/home+user-commandagi+global/devices/human-avatar/assets/model.glb';

test('Real human-avatar: seam healing, anatomical relief, lean vs adipose differentiation, and 2.35 rad / 1.45 rad DQS', { skip: !existsSync(HUMAN_GLB) || !existsSync(DEVICE_LOADER_PATH) }, async () => {
    const { loadLocalCommandAGIDevice } = await import(DEVICE_LOADER_PATH);
    const loaded = loadLocalCommandAGIDevice('human-avatar');
    assert.ok(loaded, 'human-avatar device loaded');
    const glbBuf = readFileSync(HUMAN_GLB);
    const ab = glbBuf.buffer.slice(glbBuf.byteOffset, glbBuf.byteOffset + glbBuf.byteLength);
    const glbMeshes = parseGLB(ab, { scenes: 'all' });

    const buildAvatar = (look, joints = {}) => {
        const baseScene = {
            name: 'test-avatar',
            gravity: [0, 0, -9.81],
            dt: 1 / 240,
            bodies: [{ id: 'floor', type: 'fixed', shape: { type: 'box', hx: 4, hy: 4, hz: 0.02 }, at: [0, 0, -0.02] }],
            constraints: [],
            contacts: [],
            robots: [{ id: 'subject', device: 'human-avatar', at: [0, 0, 0], yaw: 0, look, joints }],
        };
        const placed = placeBodyRobots(baseScene, { 'human-avatar': loaded.definition });
        const person = { ...placed.people[0], look: { ...placed.people[0].look, outfit: '__unclothed__', footwear: '__unclothed__' } };
        const sk = skinnedLook(person, glbMeshes, placed.scene.bodies);
        return { placed, sk, skin: sk.meshes.find(m => m.name === 'skin') };
    };

    // 1. Lean athletic masculine body: verify zero UV-seam normal/color breaks + clear clavicle/costal/spine/iliac sculpting
    const lean = buildAvatar({ body: 'masculine', height_m: 1.78, muscle: 0.95, weight: 0.22, age: 0.28 });
    assert.ok(lean.skin.uvs && lean.skin.uvs.length > 0, 'skin mesh preserves UVs');
    assert.ok(lean.skin.pbr && lean.skin.pbr.normal, 'skin mesh carries embedded PBR normal map metadata');

    const weld = weldMeshVertices(lean.skin.rest, 0.15);
    let brokenSeamNormals = 0;
    let brokenSeamColors = 0;
    for (const list of weld.w2vLists) {
        if (list.length < 2) continue;
        const a = list[0];
        for (let k = 1; k < list.length; k++) {
            const b = list[k];
            const dot = lean.skin.restNormals[3 * a] * lean.skin.restNormals[3 * b]
                + lean.skin.restNormals[3 * a + 1] * lean.skin.restNormals[3 * b + 1]
                + lean.skin.restNormals[3 * a + 2] * lean.skin.restNormals[3 * b + 2];
            if (dot < 0.999) brokenSeamNormals++;
            const dc = Math.abs(lean.skin.colors[3 * a] - lean.skin.colors[3 * b])
                + Math.abs(lean.skin.colors[3 * a + 1] - lean.skin.colors[3 * b + 1])
                + Math.abs(lean.skin.colors[3 * a + 2] - lean.skin.colors[3 * b + 2]);
            if (dc > 1e-4) brokenSeamColors++;
        }
    }
    assert.equal(brokenSeamNormals, 0, 'all coincident UV-seam vertices must share identical smooth welded normals');
    assert.equal(brokenSeamColors, 0, 'all coincident UV-seam vertices must share healed continuous colors');

    // Measure adjacent weight jump across real human-avatar skin triangles (originally 0.608 -> must drop sharply!)
    const nSlots = lean.sk.slots.length;
    let maxAdjJump = 0;
    const wRow = (v) => {
        const r = new Float32Array(nSlots);
        for (let q = 0; q < 4; q++) r[lean.skin.index[4 * v + q]] += lean.skin.weight[4 * v + q];
        return r;
    };
    for (let t = 0; t + 2 < lean.skin.rest.length / 3; t += 3) {
        for (const [a, b] of [[t, t + 1], [t + 1, t + 2], [t + 2, t]]) {
            const wa = wRow(a), wb = wRow(b);
            let l1 = 0;
            for (let s = 0; s < nSlots; s++) l1 += Math.abs(wa[s] - wb[s]);
            const jump = 0.5 * l1;
            if (jump > maxAdjJump) maxAdjJump = jump;
        }
    }
    assert.ok(maxAdjJump < 0.25, `diffused human-avatar maxAdjacentWeightJump must be < 0.25 (was 0.608), got ${maxAdjJump.toFixed(4)}`);

    // 2. Verify measurable anatomical relief on clavicles, costal arch, spine furrow, and lean vs adipose lower-belly volume
    const adipose = buildAvatar({ body: 'masculine', height_m: 1.78, muscle: 0.20, weight: 0.90, age: 0.45 });
    const sampleRegionMeanX = (skin, zMinN, zMaxN, yMinMm, yMaxMm, front) => {
        let minZ = Infinity, maxZ = -Infinity;
        for (let i = 0; i < skin.rest.length / 3; i++) {
            const z = skin.rest[3 * i + 2];
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
        }
        const H = maxZ - minZ;
        let sx = 0, c = 0;
        for (let i = 0; i < skin.rest.length / 3; i++) {
            const x = skin.rest[3 * i], y = Math.abs(skin.rest[3 * i + 1]), zn = (skin.rest[3 * i + 2] - minZ) / H;
            if (zn >= zMinN && zn <= zMaxN && y >= yMinMm && y <= yMaxMm) {
                if ((front && x > 30) || (!front && x < -10)) { sx += x; c++; }
            }
        }
        return sx / (c || 1);
    };
    const leanLowerBellyX = sampleRegionMeanX(lean.skin, 0.54, 0.59, 0, 70, true);
    const adiposeLowerBellyX = sampleRegionMeanX(adipose.skin, 0.54, 0.59, 0, 70, true);
    assert.ok(
        adiposeLowerBellyX - leanLowerBellyX > 15,
        `adipose lower-abdomen projection must exceed lean by >15 mm (got ${(adiposeLowerBellyX - leanLowerBellyX).toFixed(1)} mm)`
    );

    // Check clavicle ridge relief: clavicle band protrudes forward relative to supraclavicular hollow directly above it
    const clavRidgeX = sampleRegionMeanX(lean.skin, 0.796, 0.812, 35, 110, true);
    const supraHollowX = sampleRegionMeanX(lean.skin, 0.818, 0.832, 35, 110, true);
    assert.ok(
        clavRidgeX > supraHollowX + 6,
        `clavicle ridge (${clavRidgeX.toFixed(1)} mm) must project ahead of supraclavicular hollow (${supraHollowX.toFixed(1)} mm)`
    );

    // Check posterior spine furrow: midline back (|y|<18 mm) is recessed relative to erector spinae columns (|y| 32..65 mm)
    const spineMidX = sampleRegionMeanX(lean.skin, 0.58, 0.72, 0, 18, false);
    const erectorX = sampleRegionMeanX(lean.skin, 0.58, 0.72, 32, 65, false);
    assert.ok(
        spineMidX > erectorX + 3,
        `vertebral furrow midline (${spineMidX.toFixed(1)} mm) must recess inward relative to erector spinae (${erectorX.toFixed(1)} mm)`
    );

    // 3. Extreme overhead arm reach (shoulder = 2.35 rad) & deep squat (hip = 1.05, knee = 1.45 rad):
    //    Verify AFTER (diffused weights + DQS + elastic dermis) beats BEFORE (raw MakeHuman weights + LBS)
    //    on edge tearing (`stretchGt3` & `maxStretch`) AND triangle collapse (`collapsedTris`)!
    const P = glbMeshes.find(m => m.person).person;
    const rawSkinItem = P.items.find(x => x.name === 'skin');
    const buildRawWeights = (sk, skin) => {
        const slotMap = new Map(sk.slots.map((id, i) => [id, i]));
        const segSlot = P.segments.map(s => slotMap.get(`subject-${s.replace(/_/g, '-')}`) ?? slotMap.get('subject-head'));
        const rawIdx = new Uint8Array(skin.index.length);
        const rawWt = new Float32Array(skin.weight.length);
        for (let t = 0; t < rawSkinItem.indices.length; t++) {
            const v = rawSkinItem.indices[t];
            const by = new Map();
            for (let j = 0; j < 3; j++) {
                const u = rawSkinItem.refs[3 * v + j], w = rawSkinItem.refWeights[3 * v + j];
                if (!w) continue;
                for (let s = 0; s < 4; s++) {
                    const ww = P.weights[4 * u + s];
                    if (ww) by.set(P.joints[4 * u + s], (by.get(P.joints[4 * u + s]) ?? 0) + ww * w);
                }
            }
            const kept = [...by].sort((a, b) => b[1] - a[1]).slice(0, 4);
            const tot = kept.reduce((a, [, w]) => a + w, 0) || 1;
            kept.forEach(([s, w], q) => { rawIdx[4 * t + q] = segSlot[s]; rawWt[4 * t + q] = w / tot; });
        }
        return { rawIdx, rawWt };
    };

    const reach = buildAvatar(
        { body: 'masculine', height_m: 1.78, muscle: 0.85, weight: 0.30 },
        { shoulder_l: 2.35, shoulder_r: 2.35, elbow_l: 0.45, elbow_r: 0.45, spine_upper: -0.15 }
    );
    const byIdR = new Map(reach.placed.scene.bodies.map(b => [b.id, b]));
    const boneQuatsR = reach.sk.slots.map(id => byIdR.get(id)?.rot ?? null);
    const boneTransR = reach.sk.slots.map(id => byIdR.get(id)?.at ?? null);
    const rawR = buildRawWeights(reach.sk, reach.skin);
    const lbsReachBefore = naiveLBS(reach.skin.rest, reach.skin.restNormals, rawR.rawIdx, rawR.rawWt, boneQuatsR, boneTransR, reach.sk.start);
    poseSkinned(reach.sk, id => { const b = byIdR.get(id); return b ? { p: b.at, q: b.rot } : null; });

    const beforeReachStats = meshDeformationMetrics(reach.skin.rest, lbsReachBefore);
    const afterReachStats = meshDeformationMetrics(reach.skin.rest, reach.skin.positions);
    assert.ok(
        afterReachStats.stretchGt3 < beforeReachStats.stretchGt3 * 0.5,
        `AFTER diffused DQS must slash >3x edge tearing by >50% at 2.35 rad (${afterReachStats.stretchGt3} vs ${beforeReachStats.stretchGt3})`
    );
    assert.ok(
        afterReachStats.maxStretch < beforeReachStats.maxStretch,
        `AFTER diffused DQS max edge stretch (${afterReachStats.maxStretch.toFixed(2)}) must beat BEFORE raw LBS (${beforeReachStats.maxStretch.toFixed(2)})`
    );
    assert.ok(
        afterReachStats.collapsedTris <= beforeReachStats.collapsedTris,
        `AFTER diffused DQS must not increase collapsed triangles at 2.35 rad (${afterReachStats.collapsedTris} vs ${beforeReachStats.collapsedTris})`
    );

    const squat = buildAvatar(
        { body: 'masculine', height_m: 1.78, muscle: 0.85, weight: 0.32 },
        { hip_l: 1.05, hip_r: 1.05, knee_l: 1.45, knee_r: 1.45, ankle_l: 0.35, ankle_r: 0.35, spine_lower: 0.25 }
    );
    const byIdS = new Map(squat.placed.scene.bodies.map(b => [b.id, b]));
    const boneQuatsS = squat.sk.slots.map(id => byIdS.get(id)?.rot ?? null);
    const boneTransS = squat.sk.slots.map(id => byIdS.get(id)?.at ?? null);
    const rawS = buildRawWeights(squat.sk, squat.skin);
    const lbsSquatBefore = naiveLBS(squat.skin.rest, squat.skin.restNormals, rawS.rawIdx, rawS.rawWt, boneQuatsS, boneTransS, squat.sk.start);
    poseSkinned(squat.sk, id => { const b = byIdS.get(id); return b ? { p: b.at, q: b.rot } : null; });

    const beforeSquatStats = meshDeformationMetrics(squat.skin.rest, lbsSquatBefore);
    const afterSquatStats = meshDeformationMetrics(squat.skin.rest, squat.skin.positions);
    assert.ok(
        afterSquatStats.collapsedTris <= beforeSquatStats.collapsedTris,
        `AFTER diffused DQS must preserve triangle area at 1.45 rad deep squat (${afterSquatStats.collapsedTris} vs ${beforeSquatStats.collapsedTris})`
    );
    assert.ok(
        afterSquatStats.maxStretch <= beforeSquatStats.maxStretch,
        `AFTER diffused DQS max edge stretch at deep squat (${afterSquatStats.maxStretch.toFixed(2)}) must beat BEFORE raw LBS (${beforeSquatStats.maxStretch.toFixed(2)})`
    );
});

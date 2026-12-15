import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseGLB } from '../geometry.js';
import { skinnedLook, poseSkinned } from '../sim-mesh.js';
import {
    CANONICAL_HUMAN_SEGMENTS,
    CHARACTER_BACKENDS,
    listCharacterBackends,
    detectCharacterBackend,
    retargetRigToCommandAGI,
    collapseSkinWeightsToSegments,
    mapFacialExpressionToMorphs,
    computeExpressionWrinkleWeights,
    classifyCharacterMaterial,
    buildUniversalSkinnedLook,
} from '../character-backends.js';
import {
    buildDigitalHumanMaterial,
    updateDigitalHumanWrinkles,
    upgradeCharbabyMaterials,
} from '../digital-human-materials.js';

/** Build a valid binary glTF 2.0 (.glb) buffer with skinned triangles, optional UVs, morph targets, animations, extras, and VRM extension. */
function makeRiggedCharacterGLB({
    generator = 'commandagi-test',
    joints,
    jointPositionsYUp = null,
    meshName = 'Body',
    materialName = 'BodyMat',
    charbabyExtra = null,
    docExtras = null,
    extensions = null,
    extensionsRequired = null,
    morphTargets = null,
    includeDummyAnimation = false,
    extraParts = [],
}) {
    const chunks = [];
    let byteLen = 0;
    const bufferViews = [];
    const accessors = [];

    const pushBuf = (typedArr, componentType, type, { minMax = false, normalized = false } = {}) => {
        const raw = new Uint8Array(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
        const pad = (4 - (byteLen % 4)) % 4;
        if (pad) {
            chunks.push(new Uint8Array(pad));
            byteLen += pad;
        }
        const offset = byteLen;
        chunks.push(raw);
        byteLen += raw.byteLength;
        const bvIdx = bufferViews.length;
        bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: raw.byteLength });
        const compCount = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
        const count = typedArr.length / compCount;
        const acc = { bufferView: bvIdx, componentType, count, type, ...(normalized ? { normalized: true } : {}) };
        if (minMax && type === 'VEC3') {
            const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
            for (let i = 0; i < typedArr.length; i += 3) {
                for (let d = 0; d < 3; d++) {
                    if (typedArr[i + d] < mn[d]) mn[d] = typedArr[i + d];
                    if (typedArr[i + d] > mx[d]) mx[d] = typedArr[i + d];
                }
            }
            acc.min = mn;
            acc.max = mx;
        }
        const accIdx = accessors.length;
        accessors.push(acc);
        return accIdx;
    };

    // Standing humanoid prism in glTF Y-up metres (height 1.75 m, feet at y=0, head at y=1.75, facing +Z)
    const nJoints = joints.length;
    const vertsPerJoint = 3;
    const totalVerts = nJoints * vertsPerJoint;
    const pos = new Float32Array(totalVerts * 3);
    const nrm = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);
    const useU16 = nJoints > 255;
    const jIdx = useU16 ? new Uint16Array(totalVerts * 4) : new Uint8Array(totalVerts * 4);
    const jWgt = new Float32Array(totalVerts * 4);

    for (let j = 0; j < nJoints; j++) {
        const jp = jointPositionsYUp?.[j] ?? [0, (j / Math.max(1, nJoints - 1)) * 1.75, 0];
        const baseV = j * vertsPerJoint;
        const triPts = [
            [jp[0] - 0.05, jp[1], jp[2] + 0.04],
            [jp[0] + 0.05, jp[1], jp[2] + 0.04],
            [jp[0], Math.min(1.75, jp[1] + 0.06), jp[2] + 0.05],
        ];
        for (let k = 0; k < 3; k++) {
            const vi = baseV + k;
            pos.set(triPts[k], vi * 3);
            nrm.set([0, 0, 1], vi * 3);
            uvs.set([k * 0.5, j / Math.max(1, nJoints)], vi * 2);
            jIdx[vi * 4] = j;
            jIdx[vi * 4 + 1] = Math.max(0, j - 1);
            jWgt[vi * 4] = 0.85;
            jWgt[vi * 4 + 1] = 0.15;
        }
    }

    const posAcc = pushBuf(pos, 5126, 'VEC3', { minMax: true });
    const nrmAcc = pushBuf(nrm, 5126, 'VEC3');
    const uvAcc = pushBuf(uvs, 5126, 'VEC2');
    const jAcc = pushBuf(jIdx, useU16 ? 5123 : 5121, 'VEC4');
    const wAcc = pushBuf(jWgt, 5126, 'VEC4');

    const targets = [];
    const targetNames = [];
    if (morphTargets) {
        for (const [name, dz] of Object.entries(morphTargets)) {
            const delta = new Float32Array(totalVerts * 3);
            // Apply visible delta to last 3 vertices (head region)
            for (let k = totalVerts - 3; k < totalVerts; k++) {
                delta[k * 3 + 1] = dz;
            }
            targets.push({ POSITION: pushBuf(delta, 5126, 'VEC3', { minMax: true }) });
            targetNames.push(name);
        }
    }

    const nodes = joints.map((name, i) => ({
        name,
        translation: jointPositionsYUp?.[i] ?? [0, (i / Math.max(1, nJoints - 1)) * 1.75, 0],
    }));
    const jointNodeIndices = joints.map((_, i) => i);

    const materials = [{
        name: materialName,
        pbrMetallicRoughness: { baseColorFactor: [0.78, 0.62, 0.54, 1], metallicFactor: 0, roughnessFactor: 0.52 },
        ...(charbabyExtra ? { extras: { charbaby: charbabyExtra } } : {}),
    }];
    const meshes = [{
        name: meshName,
        primitives: [{
            attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc, JOINTS_0: jAcc, WEIGHTS_0: wAcc },
            material: 0,
            ...(targets.length ? { targets } : {}),
        }],
        ...(targetNames.length ? { extras: { targetNames } } : {}),
    }];
    const meshNodeIndex = nodes.length;
    nodes.push({ name: meshName, mesh: 0, skin: 0 });
    const sceneNodes = [...jointNodeIndices, meshNodeIndex];

    for (const ep of extraParts) {
        const mIdx = materials.length;
        materials.push({
            name: ep.materialName,
            pbrMetallicRoughness: { baseColorFactor: [0.9, 0.9, 0.95, 1], metallicFactor: 0, roughnessFactor: 0.2 },
            ...(ep.charbabyExtra ? { extras: { charbaby: ep.charbabyExtra } } : {}),
        });
        const meshIdx = meshes.length;
        meshes.push({
            name: ep.meshName,
            primitives: [{
                attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc, JOINTS_0: jAcc, WEIGHTS_0: wAcc },
                material: mIdx,
            }],
        });
        const nIdx = nodes.length;
        nodes.push({ name: ep.meshName, mesh: meshIdx, skin: 0 });
        sceneNodes.push(nIdx);
    }

    const doc = {
        asset: { version: '2.0', generator },
        ...(docExtras ? { extras: docExtras } : {}),
        ...(extensions ? { extensions } : {}),
        ...(extensionsRequired ? { extensionsRequired } : {}),
        ...(includeDummyAnimation ? { animations: [{ name: 'Idle', channels: [], samplers: [] }] } : {}),
        scene: 0,
        scenes: [{ nodes: sceneNodes }],
        nodes,
        skins: [{ joints: jointNodeIndices }],
        meshes,
        materials,
        bufferViews,
        accessors,
        buffers: [{ byteLength: byteLen }],
    };

    const jsonBytes = new TextEncoder().encode(JSON.stringify(doc));
    const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
    const binPad = (4 - (byteLen % 4)) % 4;
    const totalLen = 12 + 8 + jsonBytes.byteLength + jsonPad + 8 + byteLen + binPad;
    const out = new Uint8Array(totalLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, totalLen, true);
    dv.setUint32(12, jsonBytes.byteLength + jsonPad, true);
    dv.setUint32(16, 0x4e4f534a, true);
    out.set(jsonBytes, 20);
    for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.byteLength + i] = 0x20;
    const binStart = 20 + jsonBytes.byteLength + jsonPad;
    dv.setUint32(binStart, byteLen + binPad, true);
    dv.setUint32(binStart + 4, 0x004e4942, true);
    let p = binStart + 8;
    for (const c of chunks) {
        out.set(c, p);
        p += c.byteLength;
    }
    return out.buffer;
}

function mockBodiesForPerson(unitId) {
    return CANONICAL_HUMAN_SEGMENTS.map((seg, i) => ({
        id: `${unitId}-${seg}`,
        at: [0, 0, i * 0.1],
        rot: [0, 0, 0, 1],
    }));
}

describe('Universal Multi-Backend Character & Human Rig Adapters', () => {
    it('exposes all 11 human/character backends with explicit licensing & provenance metadata', () => {
        const all = listCharacterBackends();
        assert.equal(all.length, 11);
        for (const id of ['makehuman_cc0', 'charbaby', 'mhr', 'anny', 'cc5', 'metahuman', 'vrm', 'mixamo', 'rigify', 'smplx', 'generic_glb']) {
            assert.ok(CHARACTER_BACKENDS[id], `missing backend ${id}`);
        }
        assert.equal(CHARACTER_BACKENDS.charbaby.commercialSafe, true);
        assert.equal(CHARACTER_BACKENDS.mhr.commercialSafe, true);
        assert.equal(CHARACTER_BACKENDS.smplx.commercialSafe, false);
        assert.equal(listCharacterBackends({ commercialSafeOnly: true }).some(b => b.id === 'smplx'), false);
    });

    const RIG_CASES = [
        {
            name: 'charbaby (MIT photo-to-3D + Digital Human Shaders v2 + ARKit-52)',
            expectedBackend: 'charbaby',
            glbOpts: {
                generator: 'charbaby-exporter 1.0',
                joints: [
                    'pelvis', 'spine_01', 'spine_02', 'neck_01', 'head',
                    'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
                    'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r',
                    'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r',
                ],
                meshName: 'charbaby_body',
                materialName: 'Skin_Head',
                charbabyExtra: { shader: 'skin', sss_strength: 0.42, oil_specular_strength: 0.18 },
                morphTargets: { jawOpen: -0.025, mouthSmileLeft: 0.015, browInnerUp: 0.012 },
                includeDummyAnimation: true,
                extraParts: [
                    { meshName: 'Cornea_L', materialName: 'Cornea', charbabyExtra: { shader: 'cornea' } },
                    { meshName: 'Iris_L', materialName: 'Iris', charbabyExtra: { shader: 'iris', iris_parallax_depth: 0.03 } },
                    { meshName: 'EyeOcc_L', materialName: 'EyeOcclusion', charbabyExtra: { shader: 'eye_occlusion' } },
                    { meshName: 'Tearline_L', materialName: 'Tearline', charbabyExtra: { shader: 'tearline' } },
                    { meshName: 'HairCards', materialName: 'Hair', charbabyExtra: { shader: 'hair_card', anisotropy_strength: 0.7 } },
                ],
            },
        },
        {
            name: 'Reallusion CC5 / CC4 (CC_Base_* rig + Std_* Digital Human materials)',
            expectedBackend: 'cc5',
            glbOpts: {
                generator: 'Reallusion Character Creator 5',
                joints: [
                    'CC_Base_Hip', 'CC_Base_Waist', 'CC_Base_Spine01', 'CC_Base_Spine02', 'CC_Base_NeckTwist01', 'CC_Base_Head',
                    'CC_Base_L_Clavicle', 'CC_Base_L_Upperarm', 'CC_Base_L_Forearm', 'CC_Base_L_Hand', 'CC_Base_L_Index1',
                    'CC_Base_R_Clavicle', 'CC_Base_R_Upperarm', 'CC_Base_R_Forearm', 'CC_Base_R_Hand', 'CC_Base_R_Thumb1',
                    'CC_Base_L_Thigh', 'CC_Base_L_Calf', 'CC_Base_L_Foot', 'CC_Base_L_ToeBase',
                    'CC_Base_R_Thigh', 'CC_Base_R_Calf', 'CC_Base_R_Foot', 'CC_Base_R_ToeBase',
                ],
                meshName: 'CC_Base_Body',
                materialName: 'Std_Skin_Head',
                morphTargets: { Jaw_Open: -0.02, Mouth_Smile_L: 0.015, Brow_Drop_L: -0.01 },
                extraParts: [
                    { meshName: 'CC_Base_Eye', materialName: 'Std_Eye_L' },
                    { meshName: 'CC_Base_Cornea', materialName: 'Std_Cornea_L' },
                    { meshName: 'CC_Base_TearLine', materialName: 'Std_Tearline_L' },
                ],
            },
        },
        {
            name: 'Unreal MetaHuman (>255 bones Uint16 stress test + UE5 5-spine + twist bones)',
            expectedBackend: 'metahuman',
            glbOpts: {
                generator: 'Unreal Engine MetaHuman Exporter',
                joints: [
                    'pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05', 'neck_01', 'neck_02', 'head',
                    'clavicle_l', 'upperarm_l', 'upperarm_twist_01_l', 'lowerarm_l', 'lowerarm_twist_01_l', 'hand_l', 'index_01_l',
                    'clavicle_r', 'upperarm_r', 'upperarm_twist_01_r', 'lowerarm_r', 'lowerarm_twist_01_r', 'hand_r', 'thumb_01_r',
                    'thigh_l', 'thigh_twist_01_l', 'calf_l', 'foot_l', 'ball_l',
                    'thigh_r', 'thigh_twist_01_r', 'calf_r', 'foot_r', 'ball_r',
                    // Pad with 240 facial RigLogic bones to exceed 255 bones and validate Uint16 JOINTS_0!
                    ...Array.from({ length: 240 }, (_, k) => `FACIAL_C_Jaw_${k}`),
                ],
                meshName: 'f_tal_nrw_body_lod0',
                materialName: 'MI_Head_Synthesized_Baked',
                morphTargets: { CTRL_expressions_jawOpen: -0.022, eyeBlinkLeft: -0.008 },
            },
        },
        {
            name: 'Meta Momentum Human Rig (MHR Apache-2.0)',
            expectedBackend: 'mhr',
            glbOpts: {
                generator: 'Meta Momentum Human Rig (MHR)',
                joints: [
                    'c_pelvis', 'c_spine0', 'c_spine1', 'c_spine2', 'c_neck', 'c_head',
                    'l_clavicle', 'l_uparm', 'l_lowarm', 'l_hand',
                    'r_clavicle', 'r_uparm', 'r_lowarm', 'r_hand',
                    'l_thigh', 'l_calf', 'l_foot', 'r_thigh', 'r_calf', 'r_foot',
                ],
                meshName: 'mhr_body_lod0',
                materialName: 'mhr_skin_mat',
                morphTargets: { jawOpen: -0.02 },
            },
        },
        {
            name: 'VRM 1.0 (VRMC_vrm humanoid extension with opaque Japanese/custom node names)',
            expectedBackend: 'vrm',
            glbOpts: {
                generator: 'UniVRM-1.0',
                joints: [
                    'J_Bip_C_Hips', 'J_Bip_C_Spine', 'J_Bip_C_Chest', 'J_Bip_C_Neck', 'J_Bip_C_Head',
                    'J_Bip_L_UpperArm', 'J_Bip_L_LowerArm', 'J_Bip_L_Hand',
                    'J_Bip_R_UpperArm', 'J_Bip_R_LowerArm', 'J_Bip_R_Hand',
                    'J_Bip_L_UpperLeg', 'J_Bip_L_LowerLeg', 'J_Bip_L_Foot',
                    'J_Bip_R_UpperLeg', 'J_Bip_R_LowerLeg', 'J_Bip_R_Foot',
                ],
                extensions: {
                    VRMC_vrm: {
                        specVersion: '1.0',
                        humanoid: {
                            humanBones: {
                                hips: { node: 0 }, spine: { node: 1 }, chest: { node: 2 }, neck: { node: 3 }, head: { node: 4 },
                                leftUpperArm: { node: 5 }, leftLowerArm: { node: 6 }, leftHand: { node: 7 },
                                rightUpperArm: { node: 8 }, rightLowerArm: { node: 9 }, rightHand: { node: 10 },
                                leftUpperLeg: { node: 11 }, leftLowerLeg: { node: 12 }, leftFoot: { node: 13 },
                                rightUpperLeg: { node: 14 }, rightLowerLeg: { node: 15 }, rightFoot: { node: 16 },
                            },
                        },
                    },
                },
                extensionsRequired: ['VRMC_vrm'],
                meshName: 'Body',
                materialName: 'N00_000_00_Body_00_SKIN',
                morphTargets: { aa: -0.018, happy: 0.012 },
            },
        },
        {
            name: 'Adobe Mixamo (mixamorig:* rig)',
            expectedBackend: 'mixamo',
            glbOpts: {
                generator: 'Mixamo',
                joints: [
                    'mixamorig:Hips', 'mixamorig:Spine', 'mixamorig:Spine1', 'mixamorig:Spine2', 'mixamorig:Neck', 'mixamorig:Head',
                    'mixamorig:LeftShoulder', 'mixamorig:LeftArm', 'mixamorig:LeftForeArm', 'mixamorig:LeftHand',
                    'mixamorig:RightShoulder', 'mixamorig:RightArm', 'mixamorig:RightForeArm', 'mixamorig:RightHand',
                    'mixamorig:LeftUpLeg', 'mixamorig:LeftLeg', 'mixamorig:LeftFoot',
                    'mixamorig:RightUpLeg', 'mixamorig:RightLeg', 'mixamorig:RightFoot',
                ],
                meshName: 'Ch36_Body',
                materialName: 'Ch36_Body_Skin',
            },
        },
        {
            name: 'Blender Rigify / MPFB2 / HumGen3D (DEF-* rig)',
            expectedBackend: 'rigify',
            glbOpts: {
                generator: 'Blender 5.0 glTF',
                joints: [
                    'DEF-pelvis', 'DEF-spine.001', 'DEF-spine.003', 'DEF-spine.004', 'DEF-spine.006',
                    'DEF-upper_arm.L', 'DEF-forearm.L', 'DEF-hand.L',
                    'DEF-upper_arm.R', 'DEF-forearm.R', 'DEF-hand.R',
                    'DEF-thigh.L', 'DEF-shin.L', 'DEF-foot.L',
                    'DEF-thigh.R', 'DEF-shin.R', 'DEF-foot.R',
                ],
                meshName: 'HG_Body',
                materialName: 'HG_Skin_Body',
            },
        },
        {
            name: 'SMPL-X / SKEL academic rig',
            expectedBackend: 'smplx',
            glbOpts: {
                generator: 'smplx-export',
                joints: [
                    'pelvis', 'left_hip', 'right_hip', 'spine1', 'left_knee', 'right_knee',
                    'spine2', 'left_ankle', 'right_ankle', 'spine3', 'left_foot', 'right_foot',
                    'neck', 'left_collar', 'right_collar', 'head',
                    'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist',
                ],
                meshName: 'smplx_body',
                materialName: 'smplx_skin',
            },
        },
    ];

    for (const tc of RIG_CASES) {
        it(`parses, detects, retargets (17/17), skins, morphs, and poses: ${tc.name}`, () => {
            const glb = makeRiggedCharacterGLB(tc.glbOpts);
            const meshes = parseGLB(glb, { scenes: 'all', includeCharacterData: true });
            assert.ok(meshes.length >= 1, 'parsed at least 1 mesh');
            assert.ok(meshes[0].uvs instanceof Float32Array, 'TEXCOORD_0 UVs extracted');

            const detected = detectCharacterBackend(meshes);
            assert.equal(detected.backend, tc.expectedBackend, `detected ${detected.backend}, expected ${tc.expectedBackend}`);
            assert.ok(detected.confidence >= 0.90, `high confidence: ${detected.confidence}`);

            const retarget = retargetRigToCommandAGI(meshes[0].skin.joints, {
                vrmHumanBones: meshes[0].characterMeta?.vrmHumanBones ?? null,
                jointWorldPositions: meshes[0].skin.jointWorldPositions ?? null,
            });
            assert.equal(retarget.coveredSegments.length, 17, `expected 17/17 canonical segments, got ${retarget.coveredSegments.length} (missing: ${CANONICAL_HUMAN_SEGMENTS.filter(s => !retarget.coveredSegments.includes(s)).join(', ')})`);

            const bodies = mockBodiesForPerson('agent1');
            const person = {
                id: 'agent1',
                definition: null,
                look: { height_m: 1.78, liveSoftTissue: true },
                at: [1.0, 2.0, 0.0],
                yaw: 0.25,
                carried: new Map(),
            };
            const look = skinnedLook(person, meshes, bodies);
            assert.ok(look, 'skinnedLook returned universal SkinnedLook');
            assert.equal(look.slots.length, 17);
            assert.equal(look.characterBackend.backend, tc.expectedBackend);

            // Grounding & target height check (feet at z = 0 mm, crown at ~1780 mm)
            const skinPart = look.meshes.find(m => m.name === 'skin');
            assert.ok(skinPart, 'primary skin mesh identified');
            assert.equal(skinPart.material.digitalHuman.shader, 'skin');
            let minZ = Infinity, maxZ = -Infinity;
            for (let i = 2; i < skinPart.rest.length; i += 3) {
                if (skinPart.rest[i] < minZ) minZ = skinPart.rest[i];
                if (skinPart.rest[i] > maxZ) maxZ = skinPart.rest[i];
            }
            assert.ok(Math.abs(minZ) < 1.0, `grounded at z=0 mm, got ${minZ}`);
            assert.ok(Math.abs((maxZ - minZ) - 1780) < 2.0, `scaled to 1780 mm, got ${maxZ - minZ}`);

            // Pose with moved head + live facial expression & verify non-NaN deformation + dynamic wrinkle weights
            const beforePos = new Float32Array(skinPart.positions);
            poseSkinned(
                look,
                (id) => {
                    const b = bodies.find(x => x.id === id);
                    if (!b) return null;
                    return id === 'agent1-head'
                        ? { p: [b.at[0], b.at[1], b.at[2] + 0.04], q: [0, 0, 0, 1] }
                        : { p: b.at, q: b.rot };
                },
                null,
                () => ({ jaw_open: 0.85, smile: 0.7, brow_down: 0.4, brow_up: 0.25 })
            );
            let maxMove = 0;
            for (let i = 0; i < skinPart.positions.length; i++) {
                assert.ok(Number.isFinite(skinPart.positions[i]), 'no NaN in posed vertices');
                maxMove = Math.max(maxMove, Math.abs(skinPart.positions[i] - beforePos[i]));
            }
            assert.ok(maxMove > 10, `head/morph pose must visibly move vertices (>10 mm), got ${maxMove.toFixed(2)} mm`);
            assert.deepEqual(look.wrinkleWeights, [0.4, 0.25, 0.7]);
        });
    }

    it('falls back cleanly to spatial height-zone retargeting for opaque Bone_00..Bone_16 rigs', () => {
        const joints = Array.from({ length: 17 }, (_, i) => `Bone_${String(i).padStart(2, '0')}`);
        // Y-up positions covering feet, shins, thighs, pelvis, torso, arms, neck, head
        const jointPositionsYUp = [
            [0, 0.92, 0],     // pelvis
            [0, 1.05, 0],     // abdomen
            [0, 1.32, 0],     // chest
            [0, 1.48, 0],     // neck
            [0, 1.68, 0],     // head
            [-0.22, 1.35, 0], // arm L
            [-0.36, 1.25, 0], // forearm L
            [-0.50, 1.15, 0], // hand L
            [0.22, 1.35, 0],  // arm R
            [0.36, 1.25, 0],  // forearm R
            [0.50, 1.15, 0],  // hand R
            [-0.10, 0.65, 0], // thigh L
            [-0.10, 0.30, 0], // shin L
            [-0.10, 0.04, 0], // foot L
            [0.10, 0.65, 0],  // thigh R
            [0.10, 0.30, 0],  // shin R
            [0.10, 0.04, 0],  // foot R
        ];
        const glb = makeRiggedCharacterGLB({ joints, jointPositionsYUp, meshName: 'GenericHuman', materialName: 'Skin' });
        const meshes = parseGLB(glb, { includeCharacterData: true });
        const detected = detectCharacterBackend(meshes);
        assert.equal(detected.backend, 'generic_glb');
        const retarget = retargetRigToCommandAGI(meshes[0].skin.joints, {
            jointWorldPositions: meshes[0].skin.jointWorldPositions,
        });
        assert.equal(retarget.mappedBySpatial, 17);
        assert.ok(retarget.coveredSegments.length >= 10, `spatial fallback covered ${retarget.coveredSegments.length} segments`);
    });

    it('classifies charbaby, CC5, and MetaHuman multi-layer eye/skin/hair materials & supports Three.js Digital Human Shaders v2', async () => {
        assert.equal(classifyCharacterMaterial({ name: 'Body', material: { name: 'Std_Skin_Head' } }, 'cc5').shader, 'skin');
        assert.equal(classifyCharacterMaterial({ name: 'Cornea', material: { name: 'Std_Cornea_L' } }, 'cc5').shader, 'cornea');
        assert.equal(classifyCharacterMaterial({ name: 'Eye', material: { name: 'Std_Eye_L' } }, 'cc5').shader, 'iris');
        assert.equal(classifyCharacterMaterial({ name: 'Occ', material: { name: 'Std_Eye_Occlusion_L' } }, 'cc5').shader, 'eye_occlusion');
        assert.equal(classifyCharacterMaterial({ name: 'Tear', material: { name: 'Std_Tearline_L' } }, 'cc5').shader, 'tearline');
        assert.equal(classifyCharacterMaterial({ name: 'Hair', material: { name: 'Hair_Cards_01' } }, 'metahuman').shader, 'hair_card');

        // Verify Digital Human Shaders v2 material builder & live wrinkle uniform updates with a minimal Three.js mock
        class Color {
            constructor(v = 0xffffff) { this.v = v; this.r = 1; this.g = 1; this.b = 1; }
            setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; }
            clone() { return Object.assign(new Color(), this); }
        }
        class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } clone() { return new Vector2(this.x, this.y); } }
        class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; } }
        class BaseMat {
            constructor(opts = {}) { Object.assign(this, opts); this.userData = {}; }
        }
        const MockThree = {
            Color, Vector2, Vector3,
            MeshPhysicalMaterial: BaseMat, MeshStandardMaterial: BaseMat, MeshBasicMaterial: BaseMat,
            FrontSide: 0, DoubleSide: 2, MultiplyBlending: 4, SRGBColorSpace: 'srgb', NoColorSpace: '', RepeatWrapping: 1000,
        };
        const skinMat = buildDigitalHumanMaterial(MockThree, { name: 'Skin' }, { shader: 'skin', sss_strength: 0.4 });
        assert.equal(typeof skinMat.onBeforeCompile, 'function');
        const fakeShader = {
            uniforms: {},
            fragmentShader: '#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <lights_physical_fragment>\n#include <lights_fragment_end>',
        };
        skinMat.onBeforeCompile(fakeShader);
        assert.ok(fakeShader.fragmentShader.includes('uSssFalloff'));
        assert.ok(fakeShader.fragmentShader.includes('uWrinkleWeights'));
        assert.equal(updateDigitalHumanWrinkles(skinMat, [0.5, 0.2, 0.9]), true);
        assert.equal(fakeShader.uniforms.uWrinkleWeights.value.z, 0.9);

        // Verify drop-in charbaby scene upgrade compatibility
        const fakeMesh = { isMesh: true, name: 'Head', material: { name: 'Skin', userData: { charbaby: { shader: 'skin' } } } };
        const fakeRoot = { traverse: (fn) => fn(fakeMesh) };
        const upgraded = await upgradeCharbabyMaterials(MockThree, fakeRoot, null);
        assert.equal(upgraded, 1);
        assert.equal(fakeMesh.material.userData.charbabyUpgraded, true);
    });
});
